// Snow history for every map point (800 x 600, about 55 m), called by snowhist.mjs after the valley-wide filter.
// Weather per point: GeoSphere INCA analysis (1 km, hourly, built from the station network: captures cold valley floors,
// foehn, local precipitation and sunshine), brought to each point's height with the vertical temperature profile of our
// corrected forecast column. Sun and shade from the terrain (data/sun_MM.png), forest from data/forest.png, the snow physics
// is core.js's Y.snowStep, the same code the pages run. Snow measurements (sensors, climate stations) and Sentinel-2 scenes
// are put into the snow cover at the time they were made, so the result carries them forward physically.
import fs from 'node:fs'; import path from 'node:path'; import {readPNG, writePNG} from './png.mjs';

export async function runSnowMap({Y, D, c, T, iEnd, obs, series, root, out, satdir, days = 40}) {
  const HR = 3600, now = Date.now() / 1000, meta = JSON.parse(fs.readFileSync(path.join(root, 'data/terrain.json'), 'utf8'));
  const ter = readPNG(path.join(root, 'data/terrain.png')), R = ter.h, C = ter.w, N = R * C;
  const H = new Float32Array(N); for (let k = 0; k < N; k++) H[k] = (ter.data[4 * k] * 256 + ter.data[4 * k + 1]) / 4;
  const fo = new Float32Array(N); try { const f = readPNG(path.join(root, 'data/forest.png')); for (let k = 0; k < N; k++) fo[k] = f.data[4 * k] / 255 } catch (e) {}
  const lat = r => meta.lat1 - (r + .5) * (meta.lat1 - meta.lat0) / R, lon = q => meta.lon0 + (q + .5) * (meta.lon1 - meta.lon0) / C;
  const sunCache = {}, sunOf = m => { m = [10, 11, 12, 1, 2, 3, 4, 5].includes(m) ? m : (m >= 6 && m <= 9 ? (m < 8 ? 5 : 10) : m);
    if (!sunCache[m]) { const s = readPNG(path.join(root, `data/sun_${String(m).padStart(2, '0')}.png`)), rel = new Float32Array(N), svf = new Float32Array(N);
      for (let k = 0; k < N; k++) { rel[k] = s.data[4 * k + 1] / 100; svf[k] = s.data[4 * k + 2] / 255 } sunCache[m] = {rel, svf} } return sunCache[m] };

  // ---- INCA for the map area, in pieces of two days
  const t0 = Math.max(T[0], Math.floor((now - days * 86400) / HR) * HR), iso = t => new Date(t * 1000).toISOString().slice(0, 16);
  const P = ['T2M', 'RR', 'RH2M', 'GL', 'UU', 'VV'], times = [], cells = []; let data = null;
  for (let a = t0; a < now; a += 48 * HR) { const b = Math.min(now, a + 47 * HR);
    const j = await Y.getJSON(`https://dataset.api.hub.geosphere.at/v1/grid/historical/inca-v1-1h-1km?parameters=${P.join(',')}&start=${iso(a)}&end=${iso(b)}&bbox=47.66,14.52,48.0,15.18&output_format=geojson`, 3, {timeout: 120000});
    if (!cells.length) for (const f of j.features) cells.push({lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1]});
    const off = times.length; for (const ts of j.timestamps) times.push(Date.parse(ts) / 1000);
    const grown = {}; for (const p of P) { const old = data?.[p], arr = new Float32Array(times.length * cells.length).fill(NaN); if (old) arr.set(old); grown[p] = arr }
    data = grown; j.features.forEach((f, n) => { for (const p of P) { const v = f.properties.parameters[p].data; for (let h = 0; h < v.length; h++) if (v[h] != null) data[p][(off + h) * cells.length + n] = v[h] } }) }
  const nc = cells.length; console.log('INCA', times.length, 'hours,', nc, 'points');

  // ---- each map point: its 4 nearest INCA points (inverse distance), the INCA terrain height of those points
  const km = (a, b, c2, d) => Math.hypot((a - c2) * 111.2, (b - d) * 111.2 * Math.cos(47.83 * Math.PI / 180));
  const bucket = {}, bk = (la, lo) => Math.floor(la / 0.02) + ':' + Math.floor(lo / 0.02);
  cells.forEach((q, n) => (bucket[bk(q.lat, q.lon)] ??= []).push(n));
  const IDX = new Int32Array(N * 4), W = new Float32Array(N * 4), zc = new Float64Array(nc), zn = new Int32Array(nc);
  for (let r = 0; r < R; r++) for (let q = 0; q < C; q++) { const k = r * C + q, la = lat(r), lo = lon(q), cand = [];
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const n of bucket[(Math.floor(la / 0.02) + di) + ':' + (Math.floor(lo / 0.02) + dj)] || []) cand.push([km(la, lo, cells[n].lat, cells[n].lon), n]);
    cand.sort((a, b) => a[0] - b[0]); let sw = 0; for (let m = 0; m < 4; m++) { const [d, n] = cand[m]; const w = 1 / (d * d + 0.05); IDX[4 * k + m] = n; W[4 * k + m] = w; sw += w }
    for (let m = 0; m < 4; m++) W[4 * k + m] /= sw; zc[cand[0][1]] += H[k]; zn[cand[0][1]]++ }
  for (let n = 0; n < nc; n++) zc[n] = zn[n] ? zc[n] / zn[n] : NaN;
  for (let n = 0; n < nc; n++) if (isNaN(zc[n])) { let best = 1e9, z = 500; for (let k = 0; k < N; k += 37) { const d = km(cells[n].lat, cells[n].lon, lat(Math.floor(k / C)), lon(k % C)); if (d < best) { best = d; z = H[k] } } zc[n] = z }

  // ---- state per point
  const swe = new Float32Array(N), hs = new Float32Array(N), cc = new Float32Array(N), ts = new Float32Array(N).fill(2), age = new Float32Array(N).fill(10);
  const st = {swe: 0, hs: 0, cc: 0, ts: 0, age: 0}, A = {Ta: 0, sky: 0, ter: 0, turb: 0};
  const med = n => T.map((t, i) => Y.median(Y.MODELS.map(m => D.det[n + '_' + m.id]?.[i])));
  const soil18 = med('soil_temperature_18cm'), cloudM = med('cloud_cover');
  // observations: by hour; satellite scenes by overpass hour
  const obsAt = {}; for (const o of obs) (obsAt[Math.round(o.t / HR) * HR] ??= []).push(o);
  const sats = {}; try { for (const s of JSON.parse(fs.readFileSync(path.join(satdir, 'index.json'), 'utf8'))) { const f = path.join(satdir, s.day + '.png'); if (fs.existsSync(f)) sats[Math.round(s.t / HR) * HR] = {...s, f} } } catch (e) {}
  const nearPix = (la, lo, rad) => { const out = [], r0 = Math.round((meta.lat1 - la) / (meta.lat1 - meta.lat0) * R), q0 = Math.round((lo - meta.lon0) / (meta.lon1 - meta.lon0) * C), dr = Math.ceil(rad / 0.0556), dq = Math.ceil(rad / 0.0563);
    for (let r = Math.max(0, r0 - dr); r <= Math.min(R - 1, r0 + dr); r++) for (let q = Math.max(0, q0 - dq); q <= Math.min(C - 1, q0 + dq); q++) { const d = km(la, lo, lat(r), lon(q)); if (d <= rad) out.push([r * C + q, d]) } return out };
  const Tc = new Float32Array(nc), Tpc = new Float32Array(nc), Ac = new Array(nc), wf = new Float32Array(nc), dirC = new Float32Array(nc), difC = new Float32Array(nc);
  const TP = new Float32Array(300); let satUsed = 0, obsUsed = 0, inserted = 0, removed = 0;

  for (let h = 0; h < times.length; h++) { const t = times[h], ci = T.findIndex(x => Math.abs(x - t) < 1800); if (ci < 0 || t > T[iEnd]) continue;
    // vertical temperature profile of the corrected forecast column, every 10 m
    for (let j = 0; j < 300; j++) TP[j] = Y.tempAt(j * 10, ci) ?? (Y.tempAt(1000, ci) ?? 0) - 0.0065 * (j * 10 - 1000);
    const tp = z => { const f = Math.max(0, Math.min(298.99, z / 10)), j = Math.floor(f); return TP[j] + (TP[j + 1] - TP[j]) * (f - j) };
    // sun position for clear-sky radiation (middle of the map) -> split INCA global radiation into direct and diffuse
    const d = new Date(t * 1000), doy = Math.floor((t - Date.UTC(d.getUTCFullYear(), 0, 1) / 1000) / 86400) + 1, dec = 23.44 * Math.PI / 180 * Math.sin(2 * Math.PI * (284 + doy) / 365);
    const hrs = d.getUTCHours() + d.getUTCMinutes() / 60 - 0.5 + 14.85 / 15, w = (hrs - 12) * 15 * Math.PI / 180, phi = 47.83 * Math.PI / 180;
    const sinE = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(w), Ed = Math.asin(Math.max(-1, Math.min(1, sinE))) * 180 / Math.PI;
    const clr = sinE > 0.02 ? 1.1 * 1361 * Math.pow(0.7, Math.pow(1 / (sinE + 0.50572 * Math.pow(Ed + 6.07995, -1.6364)), 0.678)) * sinE : 0;
    for (let n = 0; n < nc; n++) { const b = h * nc + n; let Tn = data.T2M[b], RH = data.RH2M[b], GL = data.GL[b], U = Math.hypot(data.UU[b] || 0, data.VV[b] || 0);
      if (isNaN(Tn)) Tn = tp(zc[n]); if (isNaN(RH)) RH = 85; if (isNaN(GL)) GL = 0;
      const kt = clr > 20 ? Math.max(0, Math.min(1.2, GL / clr)) : null, cloud = kt == null ? (cloudM[ci] ?? 70) : Math.max(0, Math.min(100, (1 - kt / 0.75) * 100));
      const kd = kt == null ? 1 : kt <= 0.22 ? 1 - 0.09 * kt : kt <= 0.8 ? 0.9511 - 0.1604 * kt + 4.388 * kt ** 2 - 16.638 * kt ** 3 + 12.336 * kt ** 4 : 0.165;
      dirC[n] = GL * (1 - kd); difC[n] = GL * kd; Tc[n] = Tn; Tpc[n] = tp(zc[n]);
      wf[n] = Math.max(0.6, Math.min(3, 0.5 + 0.25 * U)); const a = Y.bandAir(Tn, RH, cloud); a.turb *= wf[n]; a.RH = RH; Ac[n] = a }
    const sun = sunOf(d.getUTCMonth() + 1), Td = (soil18[ci] ?? 2);
    for (let k = 0; k < N; k++) { const i4 = 4 * k; let Tb = 0, rr = 0, di = 0, df = 0;
      for (let m = 0; m < 4; m++) { const n = IDX[i4 + m], wt = W[i4 + m], b = h * nc + n; Tb += wt * (Tc[n] - Tpc[n]); const v = data.RR[b]; rr += wt * (isNaN(v) ? 0 : v); di += wt * dirC[n]; df += wt * difC[n] }
      const z = H[k], Ta = Tb + tp(z), n0 = IDX[i4], a0 = Ac[n0], dT = Ta - a0.Ta, fsn = rr > 0 ? Y.pSnow(Ta, a0.RH) : 0, fk = fo[k], sn = rr * fsn * (1 - 0.4 * fk), rn = rr * (1 - fsn);
      if (swe[k] === 0 && sn < 0.01) { ts[k] += (Ta - ts[k]) * 0.08; age[k] += 1 / 24; continue }
      A.Ta = Ta; A.sky = a0.sky * (1 + 4 * dT / (a0.Ta + 273.15)); A.ter = a0.ter * (1 + 4 * dT / (a0.Ta + 273.15)); A.turb = a0.turb + 4.6 * 1.7 * dT * wf[n0];
      st.swe = swe[k]; st.hs = hs[k]; st.cc = cc[k]; st.ts = ts[k]; st.age = age[k];
      Y.snowStep(st, A, sn, rn, di * sun.rel[k] + df * sun.svf[k], sun.svf[k], fk, Td - 0.0035 * (z - Y.ELEV));
      swe[k] = st.swe; hs[k] = st.hs; cc[k] = st.cc; ts[k] = st.ts; age[k] = st.age }

    // snow measurements: compare first (for the check table), then pull the snow near the station towards them
    for (const o of obsAt[t] || []) { if (o.lat == null) continue; const near = nearPix(o.lat, o.lon, 2.5), at = near.filter(([k, dd]) => dd < 0.35 && Math.abs(H[k] - o.z) < 60);
      const hm = at.length ? at.reduce((s2, [k]) => s2 + hs[k], 0) / at.length : null; const sx = series[o.name]; if (sx) { const j = sx.t.indexOf(o.t); if (j >= 0) (sx.map ??= [])[j] = hm == null ? null : Math.round(hm) }
      if (o.use !== 'fit' || hm == null) continue; obsUsed++;
      for (const [k, dd] of near) { const dz = Math.abs(H[k] - o.z); if (dz > 200) continue; const wgt = (1 - dd / 2.5) * (1 - dz / 200);
        if (hm >= 0.5) { const r = Math.max(0, Math.min(5, o.hs / hm)), f = 1 + wgt * (r - 1); swe[k] *= f; hs[k] *= f; cc[k] *= f; if (swe[k] < 0.05) { swe[k] = hs[k] = cc[k] = 0 } }
        else if (o.hs >= 1) { swe[k] += wgt * o.hs * 2.5; hs[k] += wgt * o.hs; age[k] = Math.min(age[k], 3) } } }
    // satellite scene of this hour: snow seen -> at least a thin cover; bare ground seen (outside forest) -> no snow
    const sat = sats[t]; if (sat) { const img = readPNG(sat.f).data; satUsed++;
      for (let k = 0; k < N; k++) { const cl = img[4 * k]; if (cl === 3 && swe[k] < 2.5) { swe[k] = Math.max(swe[k], 6); hs[k] = Math.max(hs[k], 2.5); age[k] = Math.min(age[k], 2); inserted++ }
        else if (cl === 2 && fo[k] < 0.5 && swe[k] > 0) { swe[k] = hs[k] = cc[k] = 0; removed++ } } } }
  console.log('snow map: observations used', obsUsed, '· satellite scenes', satUsed, '(points made white', inserted, ', made bare', removed, ')');

  // ---- outputs: the map state as a PNG, and a summary by height and exposure around Hollenstein for the forecast page
  const img = new Uint8Array(N * 4); for (let k = 0; k < N; k++) { const s10 = Math.min(65535, Math.round(swe[k] * 10)); img[4 * k] = s10 >> 8; img[4 * k + 1] = s10 & 255; img[4 * k + 2] = Math.min(255, Math.round(hs[k])); img[4 * k + 3] = Math.min(255, Math.round(age[k] * 8)) }
  writePNG(path.join(out, 'snowmap.png'), C, R, img);
  const sun = sunOf(new Date(T[iEnd] * 1000).getUTCMonth() + 1), B = Y.PB, E = Y.EXPS, groups = E.map(() => B.map(() => []));
  for (let r = 0; r < R; r++) for (let q = 0; q < C; q++) { const k = r * C + q; if (fo[k] >= 0.5 || km(Y.LAT, Y.LON, lat(r), lon(q)) > 6) continue; /* open land and meadows only: what 'white ground' means */ const b = Math.round((H[k] - B[0]) / 50); if (b < 0 || b >= B.length) continue;
    const [fn] = Y.sunFactor(H[k], 'north', T[iEnd]), [fO] = Y.sunFactor(H[k], 'open', T[iEnd]), [fs] = Y.sunFactor(H[k], 'south', T[iEnd]), rl = sun.rel[k], e = rl < (fn + fO) / 2 ? 1 : rl > (fO + fs) / 2 ? 2 : 0;
    groups[e][b].push(k) }
  const mdn = a => { const s2 = [...a].sort((x, y) => x - y); return s2[Math.floor(s2.length / 2)] };
  const local = groups.map(g => g.map(ks => ks.length < 15 ? null : {swe: +mdn(ks.map(k => swe[k])).toFixed(2), hs: +mdn(ks.map(k => hs[k])).toFixed(2), cc: +mdn(ks.map(k => cc[k])).toFixed(2), ts: +mdn(ks.map(k => ts[k])).toFixed(2), age: +mdn(ks.map(k => age[k])).toFixed(2)}));
  return {local, t: Math.min(T[iEnd], times.at(-1)), satScenes: satUsed, obsUsed} }
