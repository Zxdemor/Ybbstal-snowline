/* Shared data loading and physics for index.html and map.html.
   Precipitation phase: Jennings et al. (2018), p(snow) = 1/(1+exp(-10.04 + 1.41*T + 0.09*RH)).
   Melting cooling: heavy precipitation melting in the valley air cools it towards 0 °C; ventilation by wind
   removes the cold air again. Station correction: model temperature bias vs. valley stations, last 6 h. */
(() => {
const Y = window.YB = {};
Y.LAT = 47.803; Y.LON = 14.772; Y.ELEV = 460; const HR = 3600;
Y.MODELS = [
  {id:'geosphere_seamless', name:'C-LAEF', c:'--m1', maxLead:60},
  {id:'icon_d2', name:'ICON-D2', c:'--m2', maxLead:48},
  {id:'icon_eu', name:'ICON-EU', c:'--m3', maxLead:120},
  {id:'ecmwf_ifs025', name:'ECMWF IFS', c:'--m4', maxLead:240},
  {id:'ecmwf_aifs025_single', name:'ECMWF AIFS', c:'--m5', maxLead:240}];
Y.LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600];
Y.CORR = ['HOYB2', 'KOHO2', 'HOSO2', 'HOGE1', 'LUNZ1', 'PALF2', 'TAMI1', 'GRBU1', 'HOEB1', 'ZINO1'];
Y.EXTRA = {stm: ['PALF2', 'TAMI1', 'GRBU1', 'HOEB1', 'ZINO1']}; // stations from other provinces' avalanche services
Y.SNOWST = ['KOHO2', 'HOSO2', 'OTLA2', 'NSCH2', 'PALF2'];
Y.HIDE = ['LABE2']; // Lackenhof Bergstation: no humidity, temperature does not fit its neighbours
Y.ZG = []; for (let z = 250; z <= 4300; z += 25) Y.ZG.push(z);

/* settings shared by both pages */
const KEY = 'ybbs.settings2';
Y.S = Object.assign({cool: 0.5, corr: 1, villageSnow: 0, q: 0.7, useEco: 1, useWU: 1}, (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {} } catch (e) { return {} } })());
Y.saveS = () => { try { localStorage.setItem(KEY, JSON.stringify(Y.S)) } catch (e) {} };
Y.store = { get(k, d) { try { const v = localStorage.getItem('ybbs.' + k); return v ? JSON.parse(v) : d } catch (e) { return d } }, set(k, v) { try { localStorage.setItem('ybbs.' + k, JSON.stringify(v)) } catch (e) {} } };

Y.esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
Y.fmtT = new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/Vienna', weekday:'short', hour:'2-digit', minute:'2-digit'});
Y.fmtD = new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/Vienna', weekday:'short', day:'numeric', month:'short'});
Y.fmtH = new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/Vienna', hour:'2-digit', hourCycle:'h23'});
Y.dayKey = t => new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/Vienna'}).format(new Date(t * 1000));
Y.localOff = t => ((+Y.fmtH.format(new Date(t * 1000)) - new Date(t * 1000).getUTCHours() + 24) % 24) * 3600;
Y.alignLocal = (t, h = 6) => { const o = Y.localOff(t), s = h * 3600; return Math.ceil((t + o) / s) * s - o };
Y.median = a => { const s = a.filter(v => v != null && isFinite(v)).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 };
Y.quant = (a, q) => { const s = a.filter(v => v != null && isFinite(v)).sort((x, y) => x - y); if (!s.length) return null; const i = (s.length - 1) * q, l = Math.floor(i); return s[l] + (s[Math.min(l + 1, s.length - 1)] - s[l]) * (i - l) };

/* fetch JSON with a timeout and retries; optional cache in local storage (fresh for maxAge s, used stale if the source fails) */
const host = u => u.split('/')[2];
Y.getJSON = async function getJSON(u, n = 3, o = {}) {
  const key = o.cache ? 'ybbs.cache.' + o.cache : null; let cached = null;
  if (key) { try { cached = JSON.parse(localStorage.getItem(key)) } catch (e) {} if (cached && Date.now() / 1000 - cached.t < (o.maxAge ?? 900)) return cached.d }
  let last;
  for (let k = 0; k < n; k++) {
    try { const r = await fetch(u, {signal: AbortSignal.timeout(o.timeout ?? 25000)});
      if (r.status === 429) { last = new Error(`${host(u)} says too many requests (free limit for your connection); try again in a few minutes`); break }
      if (!r.ok) throw new Error(r.status + ' from ' + host(u));
      const d = await r.json(); if (key) { try { localStorage.setItem(key, JSON.stringify({t: Date.now() / 1000, d})) } catch (e) {} } return d }
    catch (e) { last = e.name === 'TimeoutError' ? new Error(host(u) + ' did not answer in time') : e; if (k < n - 1) await new Promise(r => setTimeout(r, 1500)) } }
  if (cached) { Y.stale = (Y.stale || new Set()).add(host(u)); return cached.d }
  throw last };
Y.loadSmet = async url => { const r = await fetch(url, {signal: AbortSignal.timeout(15000)}); if (!r.ok) throw new Error(r.status);
  const txt = await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).text();
  let f = [], nod = -999, d = false; const rows = [];
  for (const ln of txt.split('\n')) { const l = ln.trim(); if (!l) continue; if (l === '[DATA]') { d = true; continue }
    if (!d) { const m = l.match(/^(\w+)\s*=\s*(.*)$/); if (m) { if (m[1] === 'fields') f = m[2].trim().split(/\s+/); if (m[1] === 'nodata') nod = +m[2] } continue }
    const p = l.split(/\s+/); const o = {t: Date.parse(p[0]) / 1000}; f.forEach((k, i) => { if (i) { const v = +p[i]; o[k] = (v === nod || isNaN(v)) ? null : v } }); rows.push(o) }
  return rows };

/* snow depth glitches: drop-outs to zero, spikes and failure bursts (median over +-3 h, needs values on both sides);
   at the end of the series only drop-outs are removed, so real heavy snowfall is never cut off */
Y.cleanHS = sr => { const n = sr.length, v = sr.map(x => x[1]), keep = new Array(n).fill(true), W = 18;
  for (let i = 0; i < n; i++) { const L = [], R = []; for (let j = Math.max(0, i - W); j < i; j++) L.push(v[j]); for (let j = i + 1; j <= Math.min(n - 1, i + W); j++) R.push(v[j]);
    const w = [...L, ...R].sort((a, b) => a - b); if (w.length < 4) continue; const med = w[w.length >> 1];
    if (v[i] <= 0.02 && med > 0.1) { keep[i] = false; continue }                       // drop-out to zero
    if (med > 0.1 && v[i] < 0.5 * med) { keep[i] = false; continue }                    // sudden loss of half the snow and back
    // spike: far from both the hour before and the hour after, while those two agree (a real rise or fall has them differ)
    const l = L.slice(-6).sort((a, b) => a - b), r = R.slice(0, 6).sort((a, b) => a - b);
    if (l.length >= 3 && r.length >= 3) { const lm = l[l.length >> 1], rm = r[r.length >> 1];
      if (Math.abs(lm - rm) < 0.06 && Math.abs(v[i] - lm) > 0.08 && Math.abs(v[i] - rm) > 0.08) keep[i] = false } }
  return sr.filter((x, i) => keep[i] && x[1] >= 0) };

/* physics */
Y.esat = T => 6.112 * Math.exp(17.67 * T / (T + 243.5));
Y.pOfZ = z => 1013.25 * Math.pow(1 - 2.25577e-5 * z, 5.25588);
Y.wetbulb = (T, RH, p) => { if (T == null || RH == null) return null; const e = Math.min(RH, 100) / 100 * Y.esat(T); let lo = T - 40, hi = T;
  for (let i = 0; i < 36; i++) { const m = (lo + hi) / 2; if (Y.esat(m) - 0.00066 * (1 + 0.00115 * m) * p * (T - m) - e > 0) hi = m; else lo = m } return (lo + hi) / 2 };
Y.pSnow = (T, RH) => 1 / (1 + Math.exp(-10.04 + 1.41 * T + 0.09 * Math.min(100, Math.max(0, RH))));
Y.profileFrom = (get, i, z0) => { const pts = []; const T2 = get('temperature_2m')?.[i], R2 = get('relative_humidity_2m')?.[i];
  if (T2 != null && R2 != null) pts.push({z: z0, T: T2, RH: R2});
  for (const L of Y.LEVELS) { const z = get('geopotential_height_' + L + 'hPa')?.[i], T = get('temperature_' + L + 'hPa')?.[i], R = get('relative_humidity_' + L + 'hPa')?.[i];
    if (z != null && T != null && R != null && z > z0 + 40) pts.push({z, T, RH: R}) }
  pts.sort((a, b) => a.z - b.z); return pts.length >= 2 ? pts : null };
Y.interpAt = (p, z) => { if (z <= p[0].z) return {T: p[0].T + 0.0065 * (p[0].z - z), RH: p[0].RH};
  for (let i = 1; i < p.length; i++) if (z <= p[i].z) { const a = p[i - 1], b = p[i], w = (z - a.z) / (b.z - a.z); return {T: a.T + (b.T - a.T) * w, RH: a.RH + (b.RH - a.RH) * w} }
  return {T: p.at(-1).T - 0.0065 * (z - p.at(-1).z), RH: p.at(-1).RH} }; // above the last point: standard lapse rate, never a constant warm layer
/* station bias as a function of height: interpolated between the stations' own errors */
Y.biasFn = pts => !pts || !pts.length ? null : z => { if (z <= pts[0].z) return pts[0].b; for (let k = 1; k < pts.length; k++) if (z <= pts[k].z) { const a = pts[k - 1], b = pts[k]; return a.b + (b.b - a.b) * (z - a.z) / (b.z - a.z) } return pts.at(-1).b };
/* column on the height grid: corrected temperature, humidity, p(snow) */
Y.column = (pts, bf, w, cool) => { const n = Y.ZG.length, T = new Float32Array(n), RH = new Float32Array(n), P = new Float32Array(n);
  for (let k = 0; k < n; k++) { const v = Y.interpAt(pts, Y.ZG[k]); T[k] = v.T - (bf && w ? w * bf(Y.ZG[k]) : 0); RH[k] = v.RH }
  if (cool > 0) { let top = -1; for (let k = n - 1; k >= 0; k--) if (T[k] > 0) { top = k; break }
    for (let k = 0; k <= top; k++) if (T[k] > 0) T[k] = Math.max(0, T[k] - cool) }
  for (let k = 0; k < n; k++) P[k] = Y.pSnow(T[k], RH[k]);
  return Y.melt({T, RH, P}) };
/* Melting on the way down (after Bourgouin 2000): precipitation starts as snow at the top and collects melting energy
   in every layer warmer than 0 °C (wet-bulb, since falling precipitation cools dry air towards it): below 5.6 J/kg it stays
   snow, above 13.2 J/kg it is fully melted. Melted precipitation falling into a deep enough cold layer refreezes to ice
   pellets, otherwise it arrives as freezing rain. The snow chance at each height is the lower of the surface relation
   (Jennings) and the unmelted fraction, so a warm layer above cold valley air now prevents snow below it. */
Y.melt = col => { const {T, RH, P} = col, n = T.length, L = new Float32Array(n), IP = new Uint8Array(n);
  let PA = 0, NA = 0, liq = 0, ice = false;
  for (let k = n - 1; k >= 0; k--) { const t = T[k];
    if (t > 0) { const tw = Y.wetbulb(t, RH[k], Y.pOfZ(Y.ZG[k])); if (tw > 0) { PA += 9.81 * tw / (tw + 273.15) * 25; NA = 0; ice = false } }
    else if (liq > 0) { NA += 9.81 * (-t) / (t + 273.15) * 25; if (NA > 50 + 0.66 * PA) ice = true }
    liq = Math.max(0, Math.min(1, (PA - 5.6) / 7.6)); L[k] = liq; IP[k] = ice && liq > 0 ? 1 : 0;
    P[k] = IP[k] ? 0 : Math.min(P[k], 1 - liq) }
  return {...col, L, IP} };
/* T and RH from scattered points (stations, then models above them) on the height grid, with melting */
Y.profileCol = pts => { const s = [...pts].sort((a, b) => a.z - b.z), n = Y.ZG.length, T = new Float32Array(n), RH = new Float32Array(n), P = new Float32Array(n);
  for (let k = 0; k < n; k++) { const v = Y.interpAt(s, Y.ZG[k]); T[k] = v.T; RH[k] = v.RH; P[k] = Y.pSnow(v.T, v.RH) }
  return Y.melt({T, RH, P}) };
/* height where p(snow) falls below q, scanning down from the top */
Y.levelOf = (P, q) => { const n = P.length; if (P[n - 1] < q) return {z: Y.ZG[n - 1], above: true};
  for (let k = n - 2; k >= 0; k--) if (P[k] < q) { const w = (q - P[k]) / (P[k + 1] - P[k] || 1); return {z: Y.ZG[k] + w * (Y.ZG[k + 1] - Y.ZG[k])} }
  return {z: Y.ZG[0], below: true} };
Y.atZ = (A, z) => { const f = (z - Y.ZG[0]) / 25, k = Math.max(0, Math.min(Y.ZG.length - 2, Math.floor(f))), w = Math.max(0, Math.min(1, f - k)); return A[k] * (1 - w) + A[k + 1] * w };
/* zero-degree line from a temperature column */
Y.zeroLine = T => { for (let k = T.length - 2; k >= 0; k--) if (T[k] > 0 && T[k + 1] <= 0) return Y.ZG[k] + T[k] / (T[k] - T[k + 1]) * 25; return T[0] <= 0 ? null : Y.ZG.at(-1) };

/* data */
const D = Y.D = {};
const PLV = []; for (const L of Y.LEVELS) PLV.push('temperature_' + L + 'hPa', 'relative_humidity_' + L + 'hPa', 'geopotential_height_' + L + 'hPa');
Y.PLV = PLV;
Y.OPT = {pastDays: 1, stationFile: 0};   // the GitHub snow-history job asks for weeks of past data and the stations' season files
Y.loadDet = async () => { const v = ['temperature_2m', 'relative_humidity_2m', 'precipitation', 'snowfall_height', 'wind_speed_850hPa', 'soil_temperature_6cm', 'soil_temperature_18cm', 'cloud_cover', 'direct_radiation', 'diffuse_radiation', ...PLV];
  D.det = (await Y.getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${Y.LAT}&longitude=${Y.LON}&elevation=${Y.ELEV}&past_days=${Y.OPT.pastDays}&forecast_days=4&timeformat=unixtime&wind_speed_unit=ms&models=${Y.MODELS.map(m => m.id).join(',')}&hourly=${v.join(',')}`, 3, Y.OPT.pastDays > 1 ? {timeout: 120000} : {cache: 'det', maxAge: 900})).hourly };
Y.loadStations = async () => { const gj = await Y.getJSON('https://lawinen.at/smet/noe/stations_noe.geojson', 2, {timeout: 15000});
  for (const reg in Y.EXTRA) { try { const g2 = await Y.getJSON(`https://lawinen.at/smet/${reg}/stations_${reg}.geojson`, 2, {timeout: 15000}); gj.features.push(...g2.features.filter(f => Y.EXTRA[reg].includes(f.properties.shortName))) } catch (e) {} }
  gj.features = gj.features.filter(f => !Y.HIDE.includes(f.properties.shortName));
  D.st = gj.features.map(f => { const [lon, lat, z] = f.geometry.coordinates, p = f.properties; return {id: p.shortName, name: p.name, lat, lon, z, p, url: (p.dataURLs || [])[Y.OPT.stationFile] || (p.dataURLs || [])[0],
    d: Math.hypot((lat - Y.LAT) * 111, (lon - Y.LON) * 111 * Math.cos(Y.LAT * Math.PI / 180))} });
  const sel = D.st.filter(s => (Y.CORR.includes(s.id) || Y.SNOWST.includes(s.id)) && s.url);
  const ser = await Promise.all(sel.map(s => Y.loadSmet(s.url).then(r => [s, r]).catch(() => [s, []])));
  const H = {}, HS = {}, HS24 = {};
  for (const [s, rows] of ser) { HS[s.id] = Y.cleanHS(rows.filter(r => r.HS != null && !(r.TA != null && r.TA < 238)).map(r => [r.t, r.HS])); // HS at times of the -40 °C sensor faults is not trusted either
    const sr = HS[s.id]; if (sr.length) { const last = sr.at(-1), old = sr.find(x => x[0] >= last[0] - 24 * HR); if (old && last[0] - old[0] > 20 * HR) HS24[s.id] = {hs: last[1], d: last[1] - old[1], t: last[0]} }
    if (!Y.CORR.includes(s.id)) continue;
    for (const r of rows) { if (r.t % HR || r.TA == null || r.RH == null) continue; (H[r.t] ??= {})[s.id] = {z: s.z, T: r.TA - 273.15, RH: r.RH * 100} } }
  D.obs = H; D.hs = HS; D.hs24 = HS24 };
/* GeoSphere TAWES stations not in the avalanche-service feed (Weyer), shown for comparison */
Y.TAWES = [{id: '11341', name: 'Weyer (TAWES)'}, {id: '11170', name: 'Lunz', lawis: 'LUNZ1'}, {id: '11071', name: 'Waidhofen/Ybbs', lawis: 'WAID1'}];
Y.loadTawes = async () => { const j = await Y.getJSON(`https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min?station_ids=${Y.TAWES.map(s => s.id).join(',')}&parameters=TL,RF,SCHNEE`, 2, {timeout: 15000});
  const meta = await Y.getJSON('https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min/metadata', 2, {timeout: 15000, cache: 'tawesmeta', maxAge: 86400 * 7});
  // 10-minute history of the last 14 h: hourly values for the correction (Lunz) and the comparison stations
  try { const enc = d => d.toISOString().slice(0, 16), h = await Y.getJSON(`https://dataset.api.hub.geosphere.at/v1/station/historical/tawes-v1-10min?station_ids=${Y.TAWES.map(s => s.id).join(',')}&parameters=TL,RF&start=${enc(new Date(Date.now() - 14 * 3600e3))}&end=${enc(new Date())}`, 2, {timeout: 20000});
    const ts = h.timestamps.map(x => Date.parse(x) / 1000); D.tawesHist = {};
    for (const f of h.features) { const id = String(f.properties.station), P = f.properties.parameters, o = D.tawesHist[id] = {};
      ts.forEach((t, i) => { if (t % 3600 === 0 && P.TL.data[i] != null && P.RF.data[i] != null) o[t] = {T: P.TL.data[i], RH: P.RF.data[i]} }) } } catch (e) { D.tawesHist = null }
  D.tawes = j.features.map(f => { const id = String(f.properties.station), m = meta.stations.find(x => String(x.id) === id), P = f.properties.parameters, v = k => P[k]?.data?.[0];
    const cfg = Y.TAWES.find(x => x.id === id) || {};
    return {id: 'T' + id, lawis: cfg.lawis, name: cfg.name || m?.name, lat: m?.lat, lon: m?.lon, z: m?.altitude, tawes: true,
      d: m ? Math.hypot((m.lat - Y.LAT) * 111, (m.lon - Y.LON) * 111 * Math.cos(Y.LAT * Math.PI / 180)) : 99,
      p: {TA: v('TL') != null ? v('TL') + 273.15 : null, RH: v('RF') != null ? v('RF') / 100 : null, HS: v('SCHNEE') != null ? v('SCHNEE') / 100 : null, date: j.timestamps[0]}} }) };
/* your Ecowitt stations: current values and the last ~14 h (keys stay in this browser) */
Y.loadEco = async () => { const list = Y.store.get('ecowitt', []), enc = encodeURIComponent;
  const f = d => new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'}).format(d);
  D.eco = await Promise.all(list.map(async (e, i) => { const base = `application_key=${enc(e.app)}&api_key=${enc(e.api)}&mac=${enc(e.mac)}`, out = {...e, idx: i};
    try { const j = await Y.getJSON(`https://api.ecowitt.net/api/v3/device/real_time?${base}&call_back=all&temp_unitid=1`, 1, {timeout: 15000});
      if (j.code !== 0) return {...out, err: j.msg || 'error'}; const o = j.data.outdoor; Object.assign(out, {T: +o.temperature.value, RH: +o.humidity.value, t: +o.temperature.time});
      // every other temperature sensor on this station (e.g. soil probes on extra channels), for the soil settings
      out.temps = {}; for (const k in j.data) { const v = j.data[k]?.temperature?.value ?? j.data[k]?.soiltemp?.value ?? j.data[k]?.soil_temperature?.value; if (k !== 'outdoor' && k !== 'indoor' && v != null && v !== '' && isFinite(+v)) out.temps[k] = +v } }
    catch (err) { return {...out, err: err.message} }
    try { const j = await Y.getJSON(`https://api.ecowitt.net/api/v3/device/history?${base}&start_date=${enc(f(new Date(Date.now() - 14 * 3600e3)))}&end_date=${enc(f(new Date()))}&cycle_type=5min&call_back=outdoor.temperature,outdoor.humidity&temp_unitid=1`, 1, {timeout: 20000});
      const tl = j.data?.outdoor?.temperature?.list, hl = j.data?.outdoor?.humidity?.list;
      if (j.code === 0 && tl && hl) { out.hist = {}; for (const k in tl) { const t = +k, hr = Math.round(t / 3600) * 3600; if (Math.abs(t - hr) > 300 || hl[k] == null) continue; out.hist[hr] = {T: +tl[k], RH: +hl[k]} } }
      else out.histErr = j.msg || 'no history' }
    catch (err) { out.histErr = err.message }
    return out })) };
/* Weather Underground: only the stations you picked (list 'wusel'); needs your own WU API key, kept in this browser */
const wuKey = () => Y.store.get('wukey', ''), enc = encodeURIComponent;
Y.findWU = async () => { const key = wuKey(); if (!key) throw new Error('no WU key saved');
  // WU returns only the nearest few stations per point, so search around several places along the valley
  const pts = [[Y.LAT, Y.LON], [47.882, 14.817], [47.840, 14.860], [47.806, 14.935], [47.861, 15.030]], seen = new Map();
  for (const [la, lo] of pts) { try { const near = await Y.getJSON(`https://api.weather.com/v3/location/near?geocode=${la},${lo}&product=pws&format=json&apiKey=${enc(key)}`, 1, {timeout: 15000});
    const L = near.location || {}; (L.stationId || []).forEach((id, i) => { if (!seen.has(id)) seen.set(id, {id, qc: L.qcStatus?.[i]}) }) } catch (e) { if (!seen.size && la === Y.LAT) throw e } }
  return Y.wuDetails([...seen.values()]) };
/* current reading, coordinates and terrain height for a list of WU stations */
Y.wuDetails = async c => { const key = wuKey();
  const out = await Promise.all(c.map(async x => { try { const j = await Y.getJSON(`https://api.weather.com/v2/pws/observations/current?stationId=${enc(x.id)}&format=json&units=m&apiKey=${enc(key)}`, 1, {timeout: 15000});
    const o = j.observations?.[0]; if (!o) return {...x, err: 'no current data'};
    return {...x, name: o.neighborhood, zr: o.metric?.elev, T: o.metric?.temp, lat: o.lat, lon: o.lon, d: Math.hypot((o.lat - Y.LAT) * 111, (o.lon - Y.LON) * 111 * Math.cos(Y.LAT * Math.PI / 180))} } catch (e) { return {...x, err: e.message} } }));
  // terrain height at the reported coordinates: the stations' own height values are often wrong
  const wc = out.filter(x => x.lat != null && x.lon != null);
  if (wc.length) try { const e = await Y.getJSON(`https://api.open-meteo.com/v1/elevation?latitude=${wc.map(x => x.lat).join(',')}&longitude=${wc.map(x => x.lon).join(',')}`, 2, {timeout: 15000}); wc.forEach((x, i) => x.zt = e.elevation?.[i]) } catch (e) {}
  return out };
Y.loadWU = async () => { const key = wuKey(), sel = Y.store.get('wusel', []); D.wu = []; if (!key || !sel.length) return;
  D.wu = await Promise.all(sel.map(async s => { const out = {...s, wu: true};
    try { const j = await Y.getJSON(`https://api.weather.com/v2/pws/observations/current?stationId=${enc(s.id)}&format=json&units=m&apiKey=${enc(key)}`, 1, {timeout: 15000});
      const o = j.observations?.[0]; if (!o) return {...out, err: 'no data'}; Object.assign(out, {name: o.neighborhood || s.name || s.id, z: s.z ?? o.metric?.elev, T: o.metric?.temp, RH: o.humidity, t: o.epoch}) }
    catch (e) { return {...out, err: e.message} }
    try { const j = await Y.getJSON(`https://api.weather.com/v2/pws/observations/hourly/7day?stationId=${enc(s.id)}&format=json&units=m&apiKey=${enc(key)}`, 1, {timeout: 15000});
      out.hist = {}; for (const o of j.observations || []) { const hr = Math.round(o.epoch / 3600) * 3600; if (Math.abs(o.epoch - hr) <= 900 && o.metric?.tempAvg != null && o.humidityAvg != null) out.hist[hr] = {T: o.metric.tempAvg, RH: o.humidityAvg} } }
    catch (e) { out.histErr = e.message }
    return out })) };

/* put Ecowitt history into the hourly observations used for the measured snowline and the correction */
const mergeEco = () => { if (!D.obs) return; for (const t in D.obs) for (const k in D.obs[t]) if (k.startsWith('ECO') || k.startsWith('WU:')) delete D.obs[t][k];
  // Lunz from TAWES: same station, but updated every 10 minutes instead of about hourly
  const lz = D.tawesHist?.['11170']; if (lz) for (const t in lz) if (D.obs[t]?.LUNZ1 || +t > Date.now() / 1000 - 3 * 3600) (D.obs[t] ??= {}).LUNZ1 = {z: 612, ...lz[t], src: 'TAWES'};
  if (Y.S.useEco) for (const e of D.eco || []) { if (!e.hist || !(+e.alt > 0)) continue; for (const t in e.hist) (D.obs[t] ??= {})['ECO' + e.idx] = {z: +e.alt, pws: true, ...e.hist[t]} }
  if (Y.S.useWU) for (const w of D.wu || []) { if (!w.hist || !(w.z > 0)) continue; for (const t in w.hist) (D.obs[t] ??= {})['WU:' + w.id] = {z: w.z, pws: true, ...w.hist[t]} } };
/* quality control: plausible range, no spikes in time, and not absurdly far from the (uncorrected) models at that height.
   Valley cold pools can be 5-8 K colder than the models, so the model check only removes clearly broken values. */
Y.QC = {range: [-40, 40], spike: 6, model: 14, modelPWS: 10, cap: 8};
Y.qcValue = (o, mT) => { if (o.T == null || o.RH == null || isNaN(o.T) || isNaN(o.RH)) return 'missing';
  if (o.T < Y.QC.range[0] || o.T > Y.QC.range[1]) return `temperature ${o.T.toFixed(1)} °C out of range`;
  if (o.RH < 5 || o.RH > 105) return `humidity ${Math.round(o.RH)} % out of range`;
  if (mT != null && Math.abs(o.T - mT) > (o.pws ? Y.QC.modelPWS : Y.QC.model)) return `${o.T.toFixed(1)} °C is ${Math.abs(o.T - mT).toFixed(0)} K away from the models`;
  return null };

/* files the GitHub job writes to the 'archive' branch (latest/...) */
Y.archiveURLs = f => { const h = location.hostname, m = h.match(/^([^.]+)\.github\.io$/), repo = location.pathname.split('/').filter(Boolean)[0], u = [];
  if (m && repo) u.push(`https://raw.githubusercontent.com/${m[1]}/${repo}/archive/latest/${f}`); if (h === 'localhost' || h === '127.0.0.1') u.push('data/' + f); return u };
Y.loadSnowState = async () => { D.snow = null; for (const u of Y.archiveURLs('snowstate.json')) { try { const j = await Y.getJSON(u, 1, {timeout: 15000, cache: 'snowstate', maxAge: 1800});
    if (j && j.state && Date.now() / 1000 - j.t < 48 * 3600) { D.snow = j; return j } } catch (e) {} } return null };
/* MOSMIX copy written by the GitHub job to the 'archive' branch */
Y.loadMos = async () => { const h = location.hostname, m = h.match(/^([^.]+)\.github\.io$/), repo = location.pathname.split('/').filter(Boolean)[0];
  const urls = []; if (m && repo) urls.push(`https://raw.githubusercontent.com/${m[1]}/${repo}/archive/latest/mosmix.json`); if (location.hostname === 'localhost') urls.push('data/mosmix.json');
  for (const u of urls) { try { D.mos = await Y.getJSON(u, 1, {timeout: 15000}); return } catch (e) {} } };
Y.loadNowcast = async () => { const j = await Y.getJSON(`https://dataset.api.hub.geosphere.at/v1/timeseries/forecast/nowcast-v1-15min-1km?lat_lon=${Y.LAT},${Y.LON}&parameters=rr,t2m,rh2m,pt,ff&output_format=geojson`);
  const P = j.features[0].properties.parameters, t = j.timestamps.map(s => Date.parse(s) / 1000); let prev = 0;
  D.nc = t.map((ts, i) => { const c = P.rr.data[i] ?? prev, rr = Math.max(0, c - prev); prev = c; return {t: ts, rr, T: P.t2m.data[i], RH: P.rh2m.data[i], pt: P.pt.data[i], ff: P.ff.data[i]} });
  D.ncRef = j.reference_time };

/* Measured snowline: the stations form the profile; above the highest one the (station-corrected) model median continues it,
   so that a warm layer higher up is still taken into account. The snowline is where the chance of snow crosses the threshold
   between two stations; if it lies above the highest station, the model part gives an estimate (marked est). */
Y.measured = (stations, i) => { const st = stations.filter(o => o.z > 0 && o.T != null && o.RH != null).sort((a, b) => a.z - b.z); if (st.length < 3) return null;
  const Q = Y.S.q || 0.5, top = st.at(-1).z, pts = st.map(o => ({z: o.z, T: o.T, RH: o.RH})), C = Y.C_partial;
  if (C?.Tm?.[i]) for (let z = Math.ceil((top + 100) / 100) * 100; z <= Y.ZG.at(-1); z += 100) pts.push({z, T: Y.atZ(C.Tm[i], z), RH: Y.atZ(C.Rm[i], z)});
  const col = Y.profileCol(pts), p = st.map(o => Y.atZ(col.P, o.z));
  if (p.at(-1) < Q) { const e = Y.levelOf(col.P, Q); return {z: top, above: true, est: e.z > top ? e.z : null, col} }
  for (let k = st.length - 2; k >= 0; k--) if (p[k] < Q) return {z: st[k].z + (Q - p[k]) / ((p[k + 1] - p[k]) || 1) * (st[k + 1].z - st[k].z), col};
  return {z: st[0].z, below: true, col} };

/* terrain sun factors per height band (data/sun_bands.json, made by scripts/make_sun.py) */
Y.loadSun = async () => { try { D.sun = await Y.getJSON('data/sun_bands.json', 2, {timeout: 15000}) } catch (e) { D.sun = null } };
Y.sunMonth = (t = Date.now() / 1000) => { const m = new Date(t * 1000).getUTCMonth() + 1; return [10, 11, 12, 1, 2, 3, 4, 5].includes(m) ? m : (m >= 6 && m <= 9 ? (m < 8 ? 5 : 10) : m) };
/* [direct factor, sky view] for a height and exposure: relative to an open flat point without horizon */
Y.sunFactor = (z, exp, t) => { const S = D.sun; if (!S) return exp === 'north' ? [0, 0.95] : exp === 'south' ? [2, 0.95] : [0.8, 0.95];
  const rows = S[exp][Y.sunMonth(t)], b = S.bands, f = Math.max(0, Math.min(b.length - 1, (z - b[0]) / (b[1] - b[0]))), k = Math.floor(f), w = f - k;
  const pick = j => rows[Math.max(0, Math.min(b.length - 1, j))] || rows.find(Boolean); const A = pick(k), B = pick(k + 1) || A;
  return [A[1] * (1 - w) + B[1] * w, A[2] * (1 - w) + B[2] * w] };

/* Snow pack per height band and exposure, hour by hour from now: snowfall and rain (corrected forecast with melting physics),
   melting by warm ground (heat of the top ~5 cm of soil), by air above 0 °C, by rain, and by the sun (model radiation x terrain
   sun factor x (1 - albedo)). Gives three lines: snowfall line (precipitation turns to snow), accumulation line (where it is
   turning white right now) and snow cover line (lowest height with a closed cover, >= 1 mm water ~ 1 cm snow). */
Y.dewpoint = (T, RH) => { const g = Math.log(Math.max(1, RH) / 100) + 17.62 * T / (243.12 + T); return 243.12 * g / (17.62 - g) };
Y.PB = []; for (let z = 300; z <= 2000; z += 50) Y.PB.push(z);
Y.EXPS = ['open', 'north', 'south'];
/* Places for reports and observations (height = valley floor there; "other" lets you give your own) */
Y.PLACES = [
  {id: 'village', name: 'Hollenstein village', lat: 47.803, lon: 14.772, z: 460},
  {id: 'waldesruh', name: 'Hotel Waldesruh webcam (Göstling–Lunz)', lat: 47.81819, lon: 14.97733, z: 560},
  {id: 'goestling', name: 'Göstling', lat: 47.806, lon: 14.935, z: 530},
  {id: 'lunz', name: 'Lunz am See', lat: 47.861, lon: 15.031, z: 600},
  {id: 'opponitz', name: 'Opponitz', lat: 47.882, lon: 14.817, z: 410},
  {id: 'ybbsitz', name: 'Ybbsitz', lat: 47.948, lon: 14.894, z: 410},
  {id: 'waidhofen', name: 'Waidhofen', lat: 47.960, lon: 14.773, z: 360},
  {id: 'stgeorgen', name: 'St. Georgen am Reith', lat: 47.840, lon: 14.860, z: 640}];
Y.placeOf = o => { if (o.place === 'Hollenstein village') return Y.PLACES[0]; const p = Y.PLACES.find(x => x.name === o.place || x.id === o.place_id);
  if (p) return {...p, z: o.height_m !== '' && o.height_m != null && +o.height_m > 0 ? +o.height_m : p.z};
  if (+o.lat && +o.lon) return {lat: +o.lat, lon: +o.lon, z: +o.height_m || null, name: o.place};
  return +o.height_m ? {...Y.PLACES[0], z: +o.height_m, name: o.place} : null };   // other place without coordinates: near the village
Y.kmBetween = (a, b, c, d) => Math.hypot((a - c) * 111.2, (b - d) * 111.2 * Math.cos(47.83 * Math.PI / 180));

/* Snow on the ground now. Two parts:
   1) depth above the snow edge from the snow sensors (Königsberg, Neuhaus, Hochkar, Palfau, Lackenhof),
   2) the snow edge itself, which is not only a matter of height: every observation (your reports, webcam reports,
      TAWES snow depth at Lunz, sensors reporting 0) says "snow here at this height" or "bare here", and these are
      spread over the map, strongest nearby and fading out over ~10 km. Sunny slopes start with a higher edge, shady ones lower. */
Y.snowInit = () => {
  const now = Date.now() / 1000, recent = o => now - Date.parse(o.time_utc) / 1000 < 36 * 3600, prof = [], obs = [];
  for (const id of ['OTLA2', 'KOHO2', 'NSCH2', 'HOSO2', 'PALF2']) { const s = D.hs?.[id], st = (D.st || []).find(x => x.id === id);
    if (!(s && s.length && st && now - s.at(-1)[0] < 6 * 3600)) continue; const hs = s.at(-1)[1] * 100;
    if (hs >= 1) prof.push({z: st.z, hs}); obs.push({lat: st.lat, lon: st.lon, z: st.z, snow: hs >= 1 ? 'closed' : 'none', src: st.name}) }
  prof.sort((a, b) => a.z - b.z);
  for (const t of D.tawes || []) if (t.p?.HS != null && t.lat != null) obs.push({lat: t.lat, lon: t.lon, z: t.z, snow: t.p.HS >= 0.01 ? 'closed' : 'none', src: t.name + ' (TAWES)'});
  for (const sx of D.snow?.stations || []) { const n = sx.t.length - 1; if (n < 0 || now - sx.t[n] > 3 * 86400 || sx.lat == null || obs.some(o => Y.kmBetween(o.lat, o.lon, sx.lat, sx.lon) < 0.5)) continue;
    obs.push({lat: sx.lat, lon: sx.lon, z: sx.z, snow: sx.obs[n] >= 1 ? 'closed' : 'none', src: `${sx.name} (${sx.obs[n]} cm, ${new Date(sx.t[n] * 1000).toISOString().slice(5, 10)})`}) }
  const reps = (Y.store.get('obslog', []) || []).filter(recent).slice(-30);
  let villageRep = false;
  for (const o of reps) { const p = Y.placeOf(o); if (!p || !p.z) continue; if (p.id === 'village') villageRep = true;
    const tr = Date.parse(o.time_utc) / 1000;
    if (o.ground) obs.push({lat: p.lat, lon: p.lon, z: p.z, snow: o.ground, depth: o.depth_cm, src: 'report ' + (p.name || ''), t: tr});
    if (o.slope_snow_m !== '' && o.slope_snow_m != null && +o.slope_snow_m > 0) obs.push({lat: p.lat, lon: p.lon, edge: +o.slope_snow_m, src: 'report slopes ' + (p.name || ''), t: tr}) }
  if (!villageRep && Y.S.villageSnow > 0) obs.push({lat: Y.LAT, lon: Y.LON, z: Y.ELEV, snow: 'closed', depth: Y.S.villageSnow, src: 'setting'});
  // default edge where nothing is known: halfway between the village floor and the lowest sensor with snow
  const zs1 = prof.length ? prof[0].z : 1000, E0 = prof.length ? (Y.ELEV + zs1) / 2 : 2500;
  // each observation -> an edge height there (later observations of the same place win because they come last with equal weight... keep the newest)
  const pts = []; for (const o of obs) { let E;
    if (o.edge != null) E = o.edge; else if (o.snow === 'patchy') E = o.z; else if (o.snow === 'closed') E = Math.min(E0, o.z - 50); else E = Math.max(E0, o.z + 50);
    const same = pts.findIndex(q => Y.kmBetween(q.lat, q.lon, o.lat, o.lon) < 0.5 && (q.edge != null) === (o.edge != null)); const r = {...o, E};
    if (same >= 0) pts[same] = r; else pts.push(r) }
  // edge where it is seen directly (reports of the edge, patchy snow) spreads out as a value; "snow here" / "bare here" are limits:
  // the edge must be below a place with snow and above a bare place, enforced fully at the place and fading out over ~5–10 km
  const vals = pts.filter(q => q.edge != null || q.snow === 'patchy'), lims = pts.filter(q => !(q.edge != null || q.snow === 'patchy'));
  const base = (lat, lon) => { let sw = 0.05, sd = 0; for (const q of vals) { const d = Y.kmBetween(lat, lon, q.lat, q.lon), w = 1 / (1 + (d / 5) ** 2); sw += w; sd += w * (q.E - E0) } let E = E0 + sd / sw;
    for (const q of lims) { const w = 1 / (1 + (Y.kmBetween(lat, lon, q.lat, q.lon) / 4) ** 2); if (q.snow === 'none') { if (E < q.z + 50) E += w * (q.z + 50 - E) } else if (E > q.z - 50) E -= w * (E - (q.z - 50)) }
    return E };
  const delta = (lat, lon) => base(lat, lon) - E0;
  // depth at height z for a local edge E: ramp from 0 at the edge to the sensor profile
  const depth = (z, E) => { if (z < E || !prof.length) return 0; const zz = Math.max(z, prof[0].z), above = prof.find(q => q.z >= zz), below = prof.filter(q => q.z <= zz).at(-1);
    const full = !above ? prof.at(-1).hs : !below || below === above ? above.hs : below.hs + (above.hs - below.hs) * (zz - below.z) / (above.z - below.z);
    const top = Math.max(E + 150, prof[0].z); return Math.max(1, full * Math.min(1, (z - E) / (top - E))) };   // thin near the edge, full depth 150 m above it (or at the lowest sensor)
  // sunny slopes lose snow first: edge raised by up to 300 m on south slopes, lowered by up to 150 m in shade (rel = direct sun relative to flat land)
  // (relative to open flat land this month, so that a reported edge means the edge on ordinary open slopes)
  const relOpen = Y.sunFactor(1000, 'open')[0] || 1, expShift = rel => Math.max(-150, Math.min(300, 220 * (rel - relOpen)));
  // snow history from the GitHub job: per height band and exposure, the full snow state (depth, water, cold content, soil, age)
  let stateAt = null, E0s = null; const SS = D.snow;
  if (SS) { const bands = SS.bands, ex = SS.exps;
    const S0 = (e, b) => SS.local?.[e]?.[b] || SS.state[e][b];   // map-wide history around Hollenstein, else the valley-wide one
    const one = (z, e) => { const f = Math.max(0, Math.min(bands.length - 1, (z - bands[0]) / (bands[1] - bands[0]))), b = Math.floor(f), w = f - b, B2 = Math.min(bands.length - 1, b + 1), A = S0(e, b), Bq = S0(e, B2);
      const o = {}; for (const k in A) o[k] = A[k] * (1 - w) + Bq[k] * w; return o };
    const mix = (a, b, w) => { const o = {}; for (const k in a) o[k] = a[k] * (1 - w) + b[k] * w; return o };
    E0s = bands.find((z, b) => S0(0, b).swe >= 2.5) ?? 2500;
    // the history's edge on open land replaces the halfway rule; reports and readings newer than it shift it locally
    const fresh = pts, dl = (lat, lon) => { const sat = Y.satShift(lat, lon); if (!fresh.length) return sat; let sw = 1, sd = 0;   // the model itself counts like one observation
      for (const q of fresh) { const d = Y.kmBetween(lat, lon, q.lat, q.lon), w = 4 / (1 + (d / 4) ** 2), Eq = E0s + Y.satShift(q.lat, q.lon); let E = q.E;   // 80 % at the place itself, ~10 % at 10 km
        if (q.edge == null && q.snow !== 'patchy') { if (q.snow === 'none' && Eq >= q.z + 50) continue; if (q.snow !== 'none' && Eq <= q.z - 50) continue; E = q.snow === 'none' ? q.z + 50 : q.z - 50 }
        sw += w; sd += w * (E - Eq) } return sat + sd / sw };
    // by exposure: e = 'open' | 'north' | 'south', or a number = direct sun relative to flat land (map points)
    stateAt = (z, e, lat = Y.LAT, lon = Y.LON) => { const zz = z - dl(lat, lon);
      if (typeof e === 'string') return one(zz, ex.indexOf(e));
      const [fn] = Y.sunFactor(zz, 'north'), [fo] = Y.sunFactor(zz, 'open'), [fs] = Y.sunFactor(zz, 'south');
      return e <= fo ? mix(one(zz, 1), one(zz, 0), Math.max(0, Math.min(1, (e - fn) / Math.max(0.05, fo - fn)))) : mix(one(zz, 0), one(zz, 2), Math.max(0, Math.min(1, (e - fo) / Math.max(0.05, fs - fo)))) };
    stateAt.shift = dl }
  return Y.SI = {E0, pts, delta, depth, expShift, stateAt, E0s, t: SS?.t, edgeAt: (lat, lon, rel = 1) => E0 + delta(lat, lon) + expShift(rel)} };

/* Local temperature differences for the map: how much each valley or slope station differs right now from the corrected
   Hollenstein profile at its height. They count near the station (fading over ~3 km and ~250 m of height) and fade out in
   the forecast within a few hours. This keeps e.g. Waidhofen cold while the foehn has reached the rest of the valley. */
Y.residField = () => { const c = Y.C, now = Date.now() / 1000, i0 = c.times.findLastIndex(t => t <= now); if (i0 < 0) return null; const pts = [];
  for (const st of D.st || []) { if (st.lat == null) continue; let o = null; for (let t = Math.floor(now / HR) * HR; t >= now - 2 * HR; t -= HR) { o = D.obsQ?.[t]?.[st.id]; if (o) break }
    if (!o || o.T == null) continue; const m = Y.tempAt(st.z, i0); if (m != null) pts.push({lat: st.lat, lon: st.lon, z: st.z, r: o.T - m, name: st.name}) }
  for (const t of D.tawes || []) { if (t.lat == null) continue; let Tt = t.p?.TA != null ? t.p.TA - 273.15 : null, it = i0;
    if (Tt == null) { const hst = D.tawesHist?.[t.id.replace(/^T/, '')]; const tl = hst ? Object.keys(hst).map(Number).filter(x => x >= now - 3 * HR).sort((a, b) => b - a)[0] : null;   // last valid hour
      if (tl != null) { Tt = hst[tl].T; it = c.times.findIndex(x => x >= tl) } }
    if (Tt == null || it < 0) continue; const m = Y.tempAt(t.z, it); if (m != null && !pts.some(q => Math.abs(q.lat - t.lat) < 0.005 && Math.abs(q.lon - t.lon) < 0.005)) pts.push({lat: t.lat, lon: t.lon, z: t.z, r: Tt - m, name: t.name}) }
  for (const q of pts) q.r = Math.max(-8, Math.min(8, q.r));
  const at = (lat, lon, z, hoursAhead = 0) => { let sw = 0.3, s = 0; for (const q of pts) { const d = Y.kmBetween(lat, lon, q.lat, q.lon), w = 1 / (1 + (d / 3) ** 2) * Math.exp(-Math.abs(z - q.z) / 250); sw += w; s += w * q.r }
    return s / sw * Math.pow(0.5, Math.max(0, hoursAhead) / 4) };
  return Y.RF = {pts, at} };

/* corrections learned by the snow history (1 when there is none): snowfall factor by height, melt factor */
Y.histCorr = z => { const k = D.snow?.corr; if (!k) return {fp: 1, km: 1}; const fv = k.snowfallValley ?? 1, fm = k.snowfallMountain ?? 1;
  return {fp: z <= 700 ? fv : z >= 1500 ? fm : fv * Math.pow(fm / fv, (z - 700) / 800), km: k.melt ?? 1} };

/* satellite correction made by the GitHub job (latest/satellite.json): per ~1 km block, how far the model's snow line had to move
   to match the latest clear Sentinel-2 image; it counts less as the image gets older (half after about a week) */
Y.loadSat = async () => { D.sat = null; for (const u of Y.archiveURLs('satellite.json')) { try { const j = await Y.getJSON(u, 1, {timeout: 15000, cache: 'satellite', maxAge: 1800});
    if (j && j.grid && Date.now() / 1000 - j.made < 20 * 86400) { D.sat = j; return j } } catch (e) {} } return null };
Y.satShift = (lat, lon) => { const g = D.sat?.grid; if (!g) return 0; const now = Date.now() / 1000;
  const fi = (g.lat1 - lat) / (g.lat1 - g.lat0) * g.rows - 0.5, fj = (lon - g.lon0) / (g.lon1 - g.lon0) * g.cols - 0.5; if (fi < -1 || fj < -1 || fi > g.rows || fj > g.cols) return 0;
  let s = 0, ws = 0; for (const [di, dj] of [[0, 0], [0, 1], [1, 0], [1, 1]]) { const i = Math.max(0, Math.min(g.rows - 1, Math.floor(fi) + di)), j = Math.max(0, Math.min(g.cols - 1, Math.floor(fj) + dj)), k = i * g.cols + j;
    const w = (1 - Math.abs(fi - (Math.floor(fi) + di))) * (1 - Math.abs(fj - (Math.floor(fj) + dj))); if (w <= 0 || g.dz[k] == null) continue;
    const age = (now - g.t[k]) / 86400, conf = g.n[k] / (g.n[k] + 40) * Math.pow(0.5, age / 7); s += w * conf * g.dz[k]; ws += w }
  return ws ? s / ws : 0 };

/* your own soil sensors (Ecowitt channels chosen in the settings) */
Y.soilObs = () => { const m = Y.store.get('soilmap', null); if (!m) return null; const e = (D.eco || [])[m.i]; if (!e || !e.temps) return null;
  const a = e.temps[m.k5], b = e.temps[m.k15]; return a == null && b == null ? null : {t5: a ?? b, t15: b ?? a, t: e.t} };

/* Energy balance of the snow for one hour, W/m2 -> mm of melt; same code for the forecast page and the map.
   Sky long-wave from air temperature, humidity and cloud (Brutsaert); slopes see part terrain (at air temperature) instead of sky.
   Turbulent heat: sensible plus condensation/evaporation, 4.6 W/m2 per K of (T + 0.7 x dew point).
   Snow surface at 0 °C when melting; energy deficits build up "cold content" that must be paid back before melting starts. */
const SB = 5.67e-8, Lf = 334000;
Y.bandAir = (Ta, RH, cloud) => { const T = Ta + 273.15, e = RH / 100 * 6.112 * Math.exp(17.62 * Ta / (243.12 + Ta)), ec = 1.24 * Math.pow(e / T, 1 / 7), c = Math.max(0, Math.min(1, cloud / 100)),
  eps = ec + (1 - ec) * 0.95 * c * c, sT4 = SB * T ** 4, Td = Y.dewpoint(Ta, RH); return {Ta, sky: eps * sT4, ter: sT4, turb: 4.6 * (Ta + 0.7 * Td)} };
Y.snowStep = (st, A, sn, rn, swIn, svf, fo, Tdeep) => {
  // st: {swe, cc, ts, age, hs}; A: bandAir(); sn, rn: snow and rain (mm); swIn: sun reaching this point (W/m2); fo: forest share; Tdeep: soil at ~15 cm
  const Cg = 1.0e5; if (sn >= 0.5) st.age = 0; else st.age += 1 / 24;
  let w = st.swe + sn, melt = 0;
  if (sn > 0) { st.cc += sn * 2100 * Math.max(0, -A.Ta) / Lf; st.hs += sn * (1 + Math.min(0.4, Math.max(0, -A.Ta) * 0.07)) }
  if (w > 0) {
    if (st.ts > 0) { const mg = Math.min(w, Cg * st.ts / Lf); melt += mg; st.ts -= mg * Lf / Cg }            // warm top soil melts the first snow from below
    const alb0 = 0.5 + 0.35 * Math.exp(-st.age / 3), alb = 0.2 + (alb0 - 0.2) * Math.min(1, w / 15);    // thin snow is patchy and darker
    const lwIn = (1 - fo) * (svf * A.sky + (1 - svf) * A.ter) + fo * A.ter;                               // forest canopy radiates like the air
    const G = 0.8 * Math.max(0, Tdeep ?? 1) / 0.15;                                                        // heat from deeper soil
    const Q = (1 - alb) * swIn * (1 - 0.7 * fo) + lwIn - 315.6 + A.turb * (1 - 0.5 * fo) + G + (A.Ta > 0 ? rn * 4.18 * A.Ta / 3.6 : 0);
    let E = Q * 3600 / Lf;                                                                                  // mm of melt-equivalent
    if (E < 0) st.cc = Math.min(st.cc - E, w * 0.06); else { const pay = Math.min(st.cc, E); st.cc -= pay; melt += E - pay }
  } else { st.ts += (A.Ta - st.ts) * 0.08; st.cc = 0 }
  const w1 = Math.max(0, w - melt), melted = w - w1;
  if (w > 0) st.hs *= 1 - melted / w; st.hs *= 1 - (0.0008 + 0.003 * Math.exp(-st.age / 1.5)); st.swe = w1; st.hs = Math.max(st.hs, w1 / 4); if (w1 <= 0) { st.hs = 0; st.cc = 0 }
  return melted };

Y.PB = []; for (let z = 300; z <= 2000; z += 50) Y.PB.push(z);
Y.EXPS = ['open', 'north', 'south'];
Y.pack = (hours = 72) => {
  const c = Y.C, h = D.det, T = c.times, i0 = T.findIndex(t => t >= c.now); if (i0 < 0) return null;
  const med = n => T.map((t, i) => Y.median(Y.MODELS.map(m => h[n + '_' + m.id]?.[i])));
  const dir = med('direct_radiation'), dif = med('diffuse_radiation'), soil = med('soil_temperature_6cm'), soil18 = med('soil_temperature_18cm'), cloud = med('cloud_cover');
  const SI = Y.snowInit(), dV = SI.delta(Y.LAT, Y.LON), nb = Y.PB.length, nE = Y.EXPS.length, nT = Math.min(hours, T.length - i0);
  const tmean = z => { const v = []; for (let i = Math.max(0, i0 - 24); i < i0; i++) { const x = Y.tempAt(z, i); if (x != null) v.push(x) } return v.length ? v.reduce((a, b) => a + b) / v.length : Y.tempAt(z, i0) };
  // soil: model values, shifted to your sensors when you have them
  const so = Y.soilObs(), m6 = soil[i0] ?? soil.find(x => x != null) ?? 2, m18 = soil18[i0] ?? soil18.find(x => x != null) ?? m6;
  const off6 = so ? so.t5 - m6 : 0, off18 = so ? so.t15 - m18 : 0, t460 = tmean(Y.ELEV);
  const out = {times: T.slice(i0, i0 + nT), swe: [], hs: [], gain: [], accum: [], cover: {}, edge: {}, soil: {m6, m18, obs: so}};
  // air at each band and hour, computed once
  const AIR = Y.PB.map(z => out.times.map((t, k) => { const i = i0 + k, Ta = Y.tempAt(z, i) ?? 0, RH = c.Rm?.[i] ? Y.atZ(c.Rm[i], z) : 90, A = Y.bandAir(Ta, RH, cloud[i] ?? 70); A.turb *= Y.histCorr(z).km; return A }));
  for (let e = 0; e < nE; e++) { const exp = Y.EXPS[e]; out.swe[e] = []; out.hs[e] = []; out.gain[e] = [];
    const [fd0] = Y.sunFactor(1000, exp, c.now); out.edge[exp] = SI.stateAt ? null : SI.E0 + dV + SI.expShift(fd0);
    for (let b = 0; b < nb; b++) { const z = Y.PB[b], [fd, svf] = Y.sunFactor(z, exp, c.now), E = SI.E0 + dV + SI.expShift(fd), hs = SI.depth(z, E);
      const dz = (tmean(z) ?? t460) - t460, Tdeep = m18 + off18 + 0.6 * dz; let st = {swe: hs * 2.5, hs, cc: hs * 2.5 * 0.01, ts: m6 + off6 + 0.6 * dz, age: 3};
      if (SI.stateAt) { st = SI.stateAt(z, exp); if (so) st.ts += off6 * 0.5;
        for (let i = Math.max(0, T.findIndex(t => t > SI.t)); i >= 0 && i < i0; i++) { const P = c.prec[i] ?? 0, f = Y.snowFrac(z, i), Ta = Y.tempAt(z, i) ?? 0, RH = c.Rm?.[i] ? Y.atZ(c.Rm[i], z) : 90;
          Y.snowStep(st, Y.bandAir(Ta, RH, cloud[i] ?? 70), P * f, P * (1 - f), (dir[i] ?? 0) * fd + (dif[i] ?? 0) * svf, svf, 0, Tdeep) } }
      const S = [], H = [], G = [];
      const HC = Y.histCorr(z);
      if (e === 0) (out.st0 ??= [])[b] = {...st};   // starting state on open land, for forecasts that start from a measurement
      for (let k = 0; k < nT; k++) { const i = i0 + k, P = (c.prec[i] ?? 0) * HC.fp, f = Y.snowFrac(z, i), sn = P * f, rn = P - sn;
        const melted = Y.snowStep(st, AIR[b][k], sn, rn, (dir[i] ?? 0) * fd + (dif[i] ?? 0) * svf, svf, 0, Tdeep);
        G.push(sn >= 0.1 && f >= 0.5 && melted < sn); S.push(st.swe); H.push(st.hs) }
      out.swe[e].push(S); out.hs[e].push(H); out.gain[e].push(G) } }
  const line = (e, k, thr, needSnow) => { let low = null; for (let b = nb - 1; b >= 0; b--) { const ok = out.swe[e][b][k] >= thr && (!needSnow || out.gain[e][b][k]); if (!ok) break; low = Y.PB[b] } return low };
  for (let e = 0; e < nE; e++) out.cover[Y.EXPS[e]] = out.times.map((t, k) => line(e, k, 2.5, false));
  if (SI.stateAt) for (const e of Y.EXPS) out.edge[e] = out.cover[e][0] ?? 2000;
  out.hist = SI.stateAt ? {t: SI.t, corr: D.snow.corr} : null;
  out.accum = out.times.map((t, k) => line(0, k, 0.5, true));
  // forecast for one point that starts from a measured snow depth (cm): same weather, physics and corrections as the open-land band,
  // with the band's snow density, cold content, soil and snow age at that height
  out.fromMeasured = (z, hsMeas) => { const b = Math.max(0, Math.min(nb - 1, Math.round((z - Y.PB[0]) / 50))), s0 = out.st0?.[b]; if (!s0) return null;
    const dens = s0.hs > 1 ? s0.swe / s0.hs : 3, st = {...s0, hs: hsMeas, swe: hsMeas * dens, cc: s0.swe > 0 ? s0.cc * hsMeas * dens / s0.swe : hsMeas * dens * 0.01}, HC = Y.histCorr(z), [fd, svf] = Y.sunFactor(z, 'open', c.now), res = [];
    for (let k = 0; k < nT; k++) { const i = i0 + k, P = (c.prec[i] ?? 0) * HC.fp, f = Y.snowFrac(z, i);
      Y.snowStep(st, AIR[b][k], P * f, P * (1 - f), (dir[i] ?? 0) * fd + (dif[i] ?? 0) * svf, svf, 0, m18 + off18 + 0.6 * ((tmean(z) ?? t460) - t460)); res.push(st.hs) }
    return res };
  out.at = (exp, z, k) => { const e = Y.EXPS.indexOf(exp), f = Math.max(0, Math.min(nb - 1, (z - Y.PB[0]) / 50)), b = Math.floor(f), w = f - b, B = Math.min(nb - 1, b + 1);
    return {swe: out.swe[e][b][k] * (1 - w) + out.swe[e][B][k] * w, hs: out.hs[e][b][k] * (1 - w) + out.hs[e][B][k] * w} };
  Y.PK = out; return out };

/* main computation */
Y.compute = () => {
  mergeEco(); const h = D.det, T = h.time, now = Date.now() / 1000, S = Y.S, nZ = Y.ZG.length, Q = S.q || 0.5;
  const profs = Y.MODELS.map(m => { const get = n => h[n + '_' + m.id]; return T.map((t, i) => (t - now) / 3600 > m.maxLead ? null : Y.profileFrom(get, i, Y.ELEV)) });
  Y.rawT = (i, z) => Y.median(profs.map(p => p[i] ? Y.interpAt(p[i], z).T : null));
  // quality control of all hourly observations
  const obsQ = {}, qc = D.qc = {}; const idxOf = {}; T.forEach((t, i) => idxOf[t] = i);
  for (const t in D.obs || {}) { const i = idxOf[t]; for (const id in D.obs[t]) { const o = D.obs[t][id];
    let why = Y.qcValue(o, i != null ? Y.rawT(i, o.z) : null);
    if (why && /away from the models/.test(why)) { const mate = Object.entries(D.obs[t]).find(([id2, o2]) => id2 !== id && !o2.pws && o2.T != null && Math.abs(o2.z - o.z) < 300 && Math.abs(o2.T - o.T) < 3);
      if (mate) why = null }
    if (!why) { const a = D.obs[+t - HR]?.[id], b = D.obs[+t + HR]?.[id]; if (a && b && Math.abs(o.T - (a.T + b.T) / 2) > Y.QC.spike && Math.abs(a.T - b.T) < Y.QC.spike / 2) why = 'sudden jump' }
    const q = qc[id] ??= {ok: 0, bad: 0, why: null}; if (why) { q.bad++; q.why = why } else { q.ok++; (obsQ[t] ??= {})[id] = o } } }
  // a sensor that failed more than 20 % of its values in the last 24 h is not trusted at all
  const since = now - 24 * HR, cnt = {};
  for (const t in D.obs || {}) if (+t >= since) for (const id in D.obs[t]) { const c = cnt[id] ??= {n: 0, ok: 0}; c.n++; if (obsQ[t]?.[id]) c.ok++ }
  for (const id in cnt) { const c = cnt[id]; if (c.n >= 6 && c.ok / c.n < 0.8) { qc[id].station = `unreliable sensor: ${Math.round(100 - 100 * c.ok / c.n)} % of values faulty in the last 24 h`; for (const t in obsQ) delete obsQ[t][id] } }
  D.obsQ = obsQ;
  const res = Y.MODELS.map((m, mi) => { const get = n => h[n + '_' + m.id]; const prof = profs[mi];
    // model minus measured temperature at each station height, per hour
    const diffs = T.map((t, i) => { if (t > now || !prof[i]) return null; const ob = obsQ[t]; if (!ob) return null;
      return Object.entries(ob).map(([id, o]) => ({id, z: o.z, d: Y.interpAt(prof[i], o.z).T - o.T})) });
    // melting cooling: 0.46 K per mm of precipitation (600 m layer), removed by wind on a time scale of 15 km / wind at 850 hPa
    let C = 0; const cool = T.map((t, i) => { const pr = get('precipitation')?.[i] ?? 0, U = Math.max(1, get('wind_speed_850hPa')?.[i] ?? 5), tau = Math.max(0.3, Math.min(10, 15000 / (U * 3600)));
      C = Math.min(4, C * Math.exp(-1 / tau) + 0.46 * S.cool * pr); return C });
    // bias and mean cooling over a 6-hour window of past hours (t1..t2); per station, then interpolated by height
    const win = (t1, t2) => { const acc = {}; let cs = 0, cn = 0; T.forEach((t, i) => { if (t < t1 || t > t2) return; const wt = Math.exp(-(t2 - t) / (1.5 * HR)); cs += wt * cool[i]; cn += wt; if (!diffs[i]) return;
        for (const x of diffs[i]) { const a = acc[x.id] ??= {z: x.z, s: 0, w: 0, n: 0}; a.s += wt * x.d; a.w += wt; a.n++ } });
      const cap = Y.QC.cap, pts = Object.values(acc).map(a => ({id: a.id, z: a.z, b: Math.max(-cap, Math.min(cap, a.s / a.w)), n: a.n})).sort((a, b) => a.z - b.z);
      return {pts, at: Y.biasFn(pts), n: pts.reduce((x, p) => x + p.n, 0), cbar: cn ? cs / cn : 0} };
    // latest offset of each station (its newest reading within 2 h of t): the analysis of past hours and the start of the forecast use this,
    // the 6-hour window above only tells whether the offset is stable
    const latest = t => { const acc = {}; T.forEach((tt, i) => { if (tt < t - 2 * HR || tt > t || !diffs[i]) return; for (const x of diffs[i]) { const a = acc[x.id]; if (!a || tt > a.t) acc[x.id] = {z: x.z, b: x.d, t: tt} } });
      const cap = Y.QC.cap, pts = Object.values(acc).map(a => ({z: a.z, b: Math.max(-cap, Math.min(cap, a.b)), n: 1})).sort((a, b) => a.z - b.z);
      const ci = T.findIndex(tt => tt >= t); return {pts, at: Y.biasFn(pts), n: pts.length, cbar: ci >= 0 ? cool[ci] : 0} };
    const bNow = latest(now);
    // when the stations' offset is changing fast (foehn setting in or ending, a cold pool forming), it won't last: fade it out faster
    const bOld = win(now - 6 * HR, now - 3 * HR), zs = bNow.pts.map(q => q.z), chg = zs.length && bOld.at ? Math.max(...zs.map(z => Math.abs(bNow.at(z) - bOld.at(z)))) : 0;
    const half = chg > 2.5 ? 4 : 12;
    const cols = [], z50 = [], z20 = [], z80 = [], fz = [], coolEff = [];
    T.forEach((t, i) => { const P = prof[i]; if (!P) { cols.push(null); z50.push(null); z20.push(null); z80.push(null); fz.push(false); coolEff.push(null); return }
      // past hours: correction from the 6 hours before that hour (as it would have been known then); future: from the last 6 hours, fading out
      const past = t <= now, b = past ? latest(t) : bNow, use = S.corr && b.n;
      const w = use ? (past ? 1 : Math.pow(0.5, (t - now) / 3600 / half)) : 0;
      // the station correction already contains the cooling of its window: add only what changed since then
      const ce = use ? Math.max(0, cool[i] - w * b.cbar) : cool[i]; coolEff.push(ce);
      const col = Y.column(P, b.at, w, ce); cols.push(col);
      z50.push(Y.levelOf(col.P, Q)); z20.push(Y.levelOf(col.P, 0.2)); z80.push(Y.levelOf(col.P, 0.8));
      const k0 = Math.round((Y.ELEV - Y.ZG[0]) / 25); fz.push(col.T[k0] <= 0 && col.L[k0] > 0.5 ? (col.IP[k0] ? 'ip' : 'fz') : false) });
    return {...m, b: bNow, cool: coolEff, cols, z50, z20, z80, fz} });
  const n = T.length, cons = [], c20 = [], c80 = [], Pm = [], Tm = [], Rm = [], prec = [], fzc = [], coolm = [];
  for (let i = 0; i < n; i++) { const act = res.filter(m => m.cols[i]);
    cons.push(Y.median(act.map(m => m.z50[i].z))); c20.push(Y.median(act.map(m => m.z20[i].z))); c80.push(Y.median(act.map(m => m.z80[i].z)));
    prec.push(Y.median(act.map(m => h['precipitation_' + m.id]?.[i]))); { const f = act.filter(m => m.fz[i] === 'fz').length, ip = act.filter(m => m.fz[i] === 'ip').length; fzc.push(f + ip >= 2 && (prec.at(-1) ?? 0) >= 0.1 ? (f >= ip ? 'fz' : 'ip') : false) } // only when precipitation is expected coolm.push(Y.median(act.map(m => m.cool[i])));
    if (!act.length) { Pm.push(null); Tm.push(null); Rm.push(null); continue }
    const P = new Float32Array(nZ), TT = new Float32Array(nZ), RR = new Float32Array(nZ);
    for (let k = 0; k < nZ; k++) { P[k] = Y.median(act.map(m => m.cols[i].P[k])); TT[k] = Y.median(act.map(m => m.cols[i].T[k])); RR[k] = Y.median(act.map(m => m.cols[i].RH[k])) } Pm.push(P); Tm.push(TT); Rm.push(RR) }
  Y.C_partial = {Tm, Rm};
  // measured snowline: stations, continued by the models above the highest one, with melting
  const obs = T.map((t, i) => { const ob = D.obsQ?.[t]; if (!ob || t > now) return null; const r = Y.measured(Object.values(ob), i); if (r) r.dry = (prec[i] ?? 0) < 0.1; return r });
  Y.C = {times: T, now, res, cons, c20, c80, Pm, Tm, Rm, prec, fz: fzc, cool: coolm, obs};
  return Y.C };
Y.snowFrac = (h, i) => { const P = Y.C.Pm[i]; return P ? Y.atZ(P, h) : 0 };
Y.tempAt = (h, i) => { const T = Y.C.Tm[i]; return T ? Y.atZ(T, h) : null };
/* corrected model median temperature and humidity at height h for any time (linear between hours) */
Y.stateAt = (h, t) => { const c = Y.C, T = c.times; let i = T.findIndex(x => x >= t); if (i <= 0) i = Math.max(1, i < 0 ? T.length - 1 : 1);
  const a = i - 1, w = Math.max(0, Math.min(1, (t - T[a]) / (T[i] - T[a]))); if (!c.Tm[a] || !c.Tm[i]) return null;
  return {T: Y.atZ(c.Tm[a], h) * (1 - w) + Y.atZ(c.Tm[i], h) * w, RH: Y.atZ(c.Rm[a], h) * (1 - w) + Y.atZ(c.Rm[i], h) * w} };
Y.typeOf = f => f >= 0.8 ? 'S' : f <= 0.2 ? 'R' : 'M';
})();
