// Snow history for the Ybbstal: runs the site's own snow model (core.js) through the past weeks and corrects it with
// snow measurements, the way the Swiss SLF does it: not by overwriting the snow, but by finding how much the models'
// snowfall and temperature were off (a "particle filter": many runs with different corrections, the ones that match the
// measurements survive). Writes OUTDIR/snowstate.json, which the forecast page and the map use as their starting point.
// Run by the GitHub job twice a day:  node scripts/snowhist.mjs /tmp/out/latest
import fs from 'node:fs'; import {runSnowMap} from './snowmap.mjs'; import path from 'node:path'; import vm from 'node:vm'; import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..'), out = process.argv[2] || 'data', satdir = process.argv[3] || '/tmp/satdays';
const mem = new Map();
Object.assign(globalThis, {window: globalThis, location: {hostname: 'job', pathname: '/'},
  localStorage: {getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k)}});
vm.runInThisContext(fs.readFileSync(path.join(root, 'core.js'), 'utf8'));
const Y = globalThis.YB, D = Y.D, HR = 3600;
const DAYS = 45, NP = 48;                     // weeks of history, number of runs in the filter
let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

// ---- data: models with weeks of past hours, avalanche-service stations with their season files, GeoSphere daily snow depths
Y.OPT.pastDays = DAYS; Y.OPT.stationFile = 1;
D.sun = JSON.parse(fs.readFileSync(path.join(root, 'data/sun_bands.json'), 'utf8'));
await Y.loadDet(); await Y.loadStations(); try { await Y.loadTawes() } catch (e) {}
Y.S.corr = 1; Y.compute();
const c = Y.C, T = c.times, now = Date.now() / 1000, iEnd = T.findLastIndex(t => t <= now);
console.log('hours', T.length, 'until', new Date(T[iEnd] * 1000).toISOString());

const KL = [ // GeoSphere climate stations: daily snow depth (cm). use: 'fit' = corrects the model, 'check' = only for checking it
  {id: 7110, name: 'Lunz am See', z: 612, lat: 47.8544, lon: 15.0675, use: 'fit'},
  {id: 7002, name: 'Weyer', z: 426, lat: 47.858, lon: 14.665, use: 'check'},
  {id: 7013, name: 'Waidhofen/Ybbs', z: 384, lat: 47.958, lon: 14.773, use: 'check'},
  {id: 10005, name: 'Mooslandl', z: 530, lat: 47.656, lon: 14.749, use: 'check'}];
try { const m = await Y.getJSON('https://dataset.api.hub.geosphere.at/v1/station/historical/klima-v2-1d/metadata', 2, {timeout: 60000});
  for (const k of KL) { const x = m.stations.find(q => +q.id === k.id); if (x) Object.assign(k, {lat: x.lat, lon: x.lon, z: Math.round(x.altitude)}) } } catch (e) {}
const day = t => new Date(t * 1000).toISOString().slice(0, 10), start = day(T[0]), end = day(now);
const obs = [];   // {t (06 UTC), z, hs (cm), name, use, lat, lon}
try { const j = await Y.getJSON(`https://dataset.api.hub.geosphere.at/v1/station/historical/klima-v2-1d?parameters=sh,sh_manu&station_ids=${KL.map(k => k.id).join(',')}&start=${start}&end=${end}`, 3, {timeout: 60000});
  for (const f of j.features) { const k = KL.find(x => x.id === +f.properties.station); if (!k) continue; const P = f.properties.parameters;
    j.timestamps.forEach((ts, n) => { let v = P.sh_manu?.data[n]; if (v == null) v = P.sh?.data[n]; if (v == null) return; if (v < 0) v = 0;   // -1 = no snow cover
      obs.push({t: Date.parse(ts) / 1000 + 6 * HR, z: k.z, hs: v, name: k.name, use: k.use, lat: k.lat, lon: k.lon}) }) } } catch (e) { console.log('climate stations failed', e.message) }
for (const id of ['KOHO2', 'NSCH2', 'HOSO2', 'OTLA2', 'PALF2']) { const s = D.hs?.[id], st = D.st.find(x => x.id === id); if (!s || !st) continue;
  for (let t = Math.ceil(T[0] / 86400) * 86400 + 6 * HR; t <= now; t += 86400) { const r = s.filter(x => Math.abs(x[0] - t) <= 1800); if (r.length) obs.push({t, z: st.z, hs: Y.median(r.map(x => x[1])) * 100, name: st.name, use: 'fit', lat: st.lat, lon: st.lon}) } }
console.log('observations', obs.length, [...new Set(obs.map(o => o.name))].join(', '));

// ---- the filter: each run has its own snowfall factor, temperature offset and melt factor
const B = Y.PB, nb = B.length, E = Y.EXPS, med = n => T.map((t, i) => Y.median(Y.MODELS.map(m => D.det[n + '_' + m.id]?.[i])));
const dir = med('direct_radiation'), dif = med('diffuse_radiation'), soil = med('soil_temperature_6cm'), soil18 = med('soil_temperature_18cm'), cloud = med('cloud_cover');
const AIR = B.map(z => T.map((t, i) => { const Ta = Y.tempAt(z, i) ?? 0, RH = c.Rm?.[i] ? Y.atZ(c.Rm[i], z) : 90; return Y.bandAir(Ta, RH, cloud[i] ?? 70) }));
const SF = E.map(e => B.map(z => Y.sunFactor(z, e, now)));
const fpz = (r, z) => z <= 700 ? r.fpv : z >= 1500 ? r.fpm : r.fpv * Math.pow(r.fpm / r.fpv, (z - 700) / 800);
const dTz = (r, z) => z <= 700 ? r.dTv : z >= 1200 ? r.dTm : r.dTv + (r.dTm - r.dTv) * (z - 700) / 500;
const newRun = () => ({fpv: Math.exp(0.3 * gauss()), fpm: Math.exp(0.35 * gauss()), dTv: 1.0 * gauss(), dTm: 1.0 * gauss(), km: Math.exp(0.3 * gauss()), w: 1,
  st: E.map(() => B.map(() => ({swe: 0, hs: 0, cc: 0, ts: 2, age: 10})))});
let runs = Array.from({length: NP}, newRun);
const step = (r, i) => { const P0 = c.prec[i] ?? 0;
  for (let e = 0; e < E.length; e++) for (let b = 0; b < nb; b++) { const z = B[b], st = r.st[e][b], A0 = AIR[b][i], d = dTz(r, z), P = P0 * fpz(r, z);
    const A = {Ta: A0.Ta + d, sky: A0.sky * (1 + 4 * d / (A0.Ta + 273.15)), ter: A0.ter * (1 + 4 * d / (A0.Ta + 273.15)), turb: (A0.turb + 4.6 * 1.7 * d) * r.km};
    if (st.swe === 0 && P === 0) { st.ts += ((soil[i] ?? A.Ta) - 0.0035 * (z - Y.ELEV) - st.ts) * 0.05; continue }
    const f = P > 0 ? Y.snowFrac(Math.max(B[0], z - d / 0.0065), i) : 0, sn = P * f, rn = P - sn, [fd, svf] = SF[e][b];
    Y.snowStep(st, A, sn, rn, (dir[i] ?? 0) * fd + (dif[i] ?? 0) * svf, svf, 0, (soil18[i] ?? 2) - 0.0035 * (z - Y.ELEV)) } };
const hsAt = (r, z) => { const f = Math.max(0, Math.min(nb - 1, (z - B[0]) / 50)), b = Math.floor(f), w = f - b, B2 = Math.min(nb - 1, b + 1); return (r.st[0][b].hs * (1 - w) + r.st[0][B2].hs * w) };
const series = {};   // per observation point: model mean at the observation times
const record = (o, val) => { const k = o.name; (series[k] ??= {name: o.name, z: o.z, use: o.use, lat: o.lat, lon: o.lon, t: [], obs: [], model: []}); series[k].t.push(o.t); series[k].obs.push(Math.round(o.hs)); series[k].model.push(Math.round(val)) };
const seen = new Set(), obsAt = {}; for (const o of obs) (obsAt[Math.round(o.t / HR) * HR] ??= []).push(o);
const neff = () => { const s = runs.reduce((a, r) => a + r.w, 0), s2 = runs.reduce((a, r) => a + r.w * r.w, 0); return s * s / s2 };
const snaps = [];   // daily snapshot of water in the snow per exposure and band at 10 UTC (Sentinel-2 passes around 10 UTC)
for (let i = 0; i <= iEnd; i++) { for (const r of runs) step(r, i);
  if (T[i] % 86400 === 10 * HR && T[i] > now - 13 * 86400) { const Wt = runs.reduce((a, r) => a + r.w, 0); snaps.push({t: T[i], swe: E.map((e, ei) => B.map((z, b) => +(runs.reduce((a, r) => a + r.w * r.st[ei][b].swe, 0) / Wt).toFixed(1)))}) }
  const os = obsAt[T[i]]; if (!os) continue;
  for (const o of os) { if (o.use !== 'fit' || seen.has(o.name)) continue; seen.add(o.name);
    for (const r of runs) { const m = hsAt(r, o.z); if (Math.abs(m - o.hs) < 3 + 0.15 * o.hs) continue;
      for (let b = 0; b < nb; b++) { const dz = Math.abs(B[b] - o.z); if (dz > 200) continue; const wgt = 1 - dz / 250;
        for (let e = 0; e < E.length; e++) { const st = r.st[e][b], ratio = m > 1 ? st.hs / m : (e === 2 ? 0.6 : e === 1 ? 1.2 : 1), target = st.hs + wgt * (o.hs * ratio - st.hs);
          if (target <= 0) { Object.assign(st, {swe: 0, hs: 0, cc: 0}); continue } const dens = st.hs > 0 ? st.swe / st.hs : 3; st.hs = target; st.swe = target * dens; st.age = Math.max(st.age, 3) } } } }
  const W = runs.reduce((a, r) => a + r.w, 0);
  for (const o of os) record(o, runs.reduce((a, r) => a + r.w * hsAt(r, o.z), 0) / W);       // what the model said before seeing the measurement
  for (const r of runs) for (const o of os) { if (o.use !== 'fit') continue; const sd = (3 + 0.15 * o.hs) * (1 + Y.kmBetween(Y.LAT, Y.LON, o.lat, o.lon) / 15), d = hsAt(r, o.z) - o.hs; r.w *= Math.exp(-0.5 * (d / sd) ** 2) }
  const S = runs.reduce((a, r) => a + r.w, 0); if (!(S > 0)) { runs.forEach(r => r.w = 1); continue } runs.forEach(r => r.w /= S);
  if (neff() < NP / 2) { // keep the runs that matched, with small new variations of their corrections
    const cum = []; let a = 0; for (const r of runs) cum.push(a += r.w);
    runs = Array.from({length: NP}, (_, k) => { const u = (k + rnd()) / NP, src = runs[Math.max(0, cum.findIndex(x => x >= u))];
      return {fpv: src.fpv * Math.exp(0.08 * gauss()), fpm: src.fpm * Math.exp(0.08 * gauss()), dTv: src.dTv + 0.2 * gauss(), dTm: src.dTm + 0.2 * gauss(), km: src.km * Math.exp(0.06 * gauss()), w: 1 / NP, st: JSON.parse(JSON.stringify(src.st))} }) } }

// ---- result: weighted mean state per height band and exposure, plus the corrections found
const W = runs.reduce((a, r) => a + r.w, 0), mean = f => runs.reduce((a, r) => a + r.w * f(r), 0) / W;
const state = E.map((e, ei) => B.map((z, b) => { const g = k => +mean(r => r.st[ei][b][k]).toFixed(2); return {swe: g('swe'), hs: g('hs'), cc: g('cc'), ts: g('ts'), age: g('age')} }));
// SNOWGRID at the check stations, for comparison
const checks = Object.values(series).filter(s => s.use === 'check');
try { const q = checks.map(s => `lat_lon=${s.lat},${s.lon}`).join('&');
  const j = await Y.getJSON(`https://dataset.api.hub.geosphere.at/v1/timeseries/historical/snowgrid_cl-v2-1d-1km?parameters=snow_depth&${q}&start=${start}&end=${end}`, 3, {timeout: 60000});
  checks.forEach((s, k) => { const dat = j.features[k].properties.parameters.snow_depth.data, ts = j.timestamps.map(x => Date.parse(x) / 1000);
    s.snowgrid = s.t.map(t => { const n = ts.findIndex(x => Math.abs(x + 6 * HR - t) < 13 * HR); return n >= 0 && dat[n] != null ? Math.round(dat[n] * 100) : null }) }) } catch (e) { console.log('snowgrid failed', e.message) }
const res = {t: T[iEnd], made: Math.round(now), bands: B, exps: E, state, snaps,
  corr: {snowfallValley: +mean(r => r.fpv).toFixed(2), snowfallMountain: +mean(r => r.fpm).toFixed(2), tempValley: +mean(r => r.dTv).toFixed(2), tempMountain: +mean(r => r.dTm).toFixed(2), melt: +mean(r => r.km).toFixed(2), runs: NP, used: Math.round(neff())},
  stations: Object.values(series).map(s => ({...s, t: s.t.slice(-21), obs: s.obs.slice(-21), model: s.model.slice(-21), snowgrid: s.snowgrid?.slice(-21)}))};
fs.mkdirSync(out, {recursive: true});
// snow history for every map point (INCA weather, terrain sun, measurements and satellite scenes put in when they were made)
try { const sm = await runSnowMap({Y, D, c, T, iEnd, obs, series, root, out, satdir}); res.local = sm.local; res.mapT = sm.t; res.mapSat = sm.satScenes;
  res.stations = Object.values(series).map(s => ({...s, t: s.t.slice(-21), obs: s.obs.slice(-21), model: s.model.slice(-21), map: s.map?.slice(-21), snowgrid: s.snowgrid?.slice(-21)})) } catch (e) { console.log('snow map failed:', e.message) }
fs.writeFileSync(path.join(out, 'snowstate.json'), JSON.stringify(res));
console.log('corrections', res.corr, 'open cover at', B.find((z, b) => state[0][b].swe >= 2.5));
