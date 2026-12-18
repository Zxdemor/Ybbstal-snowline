"""Satellite correction of the snow model (run by the GitHub job after scripts/snowhist.mjs).

1. Asks the Copernicus Data Space (Sentinel Hub API) which Sentinel-2 scenes of the map area exist in the last 12 days.
2. For each day (newest first, at most 6) gets the scene already classified on the map grid (800 x 600, same as data/terrain.png):
   0 = no data, 1 = cloud / cloud shadow / dark terrain shadow (unusable), 2 = no snow, 3 = snow; plus a snow fraction from NDSI.
3. For every block of 20 x 20 map points (about 1 km) compares the satellite with the snow model on that day
   (daily snapshot in snowstate.json, per height band and exposure) and finds how far the model's snow line has to be
   moved up or down there to match. Under forest only "snow seen" counts (bare ground under trees is not visible).
4. Writes OUTDIR/satellite.json (the shift field, read by the pages) and OUTDIR/satellite.png (what the satellite saw,
   newest clear view per point: R = class, G = snow fraction x 200, B = age in days).

Needs the GitHub secrets CDSE_CLIENT_ID and CDSE_CLIENT_SECRET (an OAuth client of a free Copernicus Data Space account).
Without them it does nothing. Usage: python scripts/satellite.py OUTDIR
"""
import json, os, sys, time, io, urllib.request, urllib.parse, datetime as dt
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
LAT0, LAT1, LON0, LON1, R, C, BLK = 47.68, 47.98, 14.55, 15.15, 600, 800, 20
TOKEN_URL = "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token"
API = "https://sh.dataspace.copernicus.eu/api/v1"
EVAL = """//VERSION=3
function setup(){return {input:[{bands:["B03","B04","B11","SCL","dataMask"]}],output:{bands:3,sampleType:"UINT8"}}}
function evaluatePixel(s){
  if(!s.dataMask) return [0,0,0];
  var scl=s.SCL;
  // 0 no data, 1 saturated, 2 dark area / terrain shadow, 3 cloud shadow, 8-10 clouds and cirrus: not usable
  if(scl==0||scl==1||scl==2||scl==3||scl==8||scl==9||scl==10) return [1,0,0];
  var ndsi=(s.B03-s.B11)/(s.B03+s.B11+1e-6), f=Math.max(0,Math.min(1,1.45*ndsi-0.01));
  var snow=(scl==11)||(ndsi>0.42&&s.B03>0.12&&s.B04>0.1);
  return [snow?3:2, Math.round(f*200), 0];
}"""


def post(url, data, headers, tries=3):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (401, 403) or k == tries - 1:
                raise RuntimeError(f"{url}: HTTP {e.code} {e.read()[:300]!r}")
        except Exception:
            if k == tries - 1:
                raise
        time.sleep(5 * (k + 1))


def token(cid, sec):
    d = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": cid, "client_secret": sec}).encode()
    return json.loads(post(TOKEN_URL, d, {"Content-Type": "application/x-www-form-urlencoded"}))["access_token"]


def scenes(tok, days=12):
    end = dt.datetime.now(dt.timezone.utc)
    body = {"collections": ["sentinel-2-l2a"], "bbox": [LON0, LAT0, LON1, LAT1], "limit": 100,
            "datetime": f"{(end - dt.timedelta(days=days)).strftime('%Y-%m-%dT%H:%M:%SZ')}/{end.strftime('%Y-%m-%dT%H:%M:%SZ')}"}
    j = json.loads(post(f"{API}/catalog/1.0.0/search", json.dumps(body).encode(), {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}))
    by = {}
    for f in j.get("features", []):
        t = f["properties"]["datetime"]; d = t[:10]
        by.setdefault(d, []).append((t, f["properties"].get("eo:cloud_cover", 100)))
    return sorted(by.items(), reverse=True)


def fetch_day(tok, day):
    body = {"input": {"bounds": {"bbox": [LON0, LAT0, LON1, LAT1], "properties": {"crs": "http://www.opengis.net/def/crs/OGC/1.3/CRS84"}},
                      "data": [{"type": "sentinel-2-l2a", "dataFilter": {"timeRange": {"from": f"{day}T00:00:00Z", "to": f"{day}T23:59:59Z"}, "mosaickingOrder": "leastCC"}}]},
            "output": {"width": C, "height": R, "responses": [{"identifier": "default", "format": {"type": "image/png"}}]},
            "evalscript": EVAL}
    png = post(f"{API}/process", json.dumps(body).encode(), {"Authorization": f"Bearer {tok}", "Content-Type": "application/json", "Accept": "image/png"})
    return np.array(Image.open(io.BytesIO(png)).convert("RGB"))


def terrain():
    a = np.array(Image.open(ROOT / "data/terrain.png").convert("RGB")).astype(np.float32)
    H = (a[..., 0] * 256 + a[..., 1]) / 4
    m = dt.datetime.now(dt.timezone.utc).month; m = m if m in (10, 11, 12, 1, 2, 3, 4, 5) else (5 if m < 8 else 10)
    sun = np.array(Image.open(ROOT / f"data/sun_{m:02d}.png").convert("RGB")).astype(np.float32)
    rel = sun[..., 1] / 100
    try:
        forest = np.array(Image.open(ROOT / "data/forest.png").convert("L")).astype(np.float32) / 255
    except Exception:
        forest = np.zeros_like(H)
    bands = json.loads((ROOT / "data/sun_bands.json").read_text())
    return H, rel, forest, bands, m


def model_snow(snap, bands_z, H, rel, sunb, month, dz):
    """True where the model has a closed cover (>= 2.5 mm water) on that day, with the snow line moved by dz metres."""
    z = H - dz
    B = np.asarray(bands_z, dtype=np.float32)
    f = np.clip((z - B[0]) / (B[1] - B[0]), 0, len(B) - 1)
    b0 = np.floor(f).astype(int); b1 = np.minimum(b0 + 1, len(B) - 1); w = f - b0
    swe = [np.asarray(snap["swe"][e], dtype=np.float32) for e in range(3)]
    at = lambda e: swe[e][b0] * (1 - w) + swe[e][b1] * w
    # exposure: interpolate between north (no sun), open and south by the point's direct sun factor
    fb = sunb["bands"]; key = str(month)
    def fac(kind):
        rows = sunb[kind][key]; vals = np.array([r[0] if r else np.nan for r in rows], dtype=np.float32)
        vals = np.where(np.isnan(vals), np.nanmean(vals), vals)
        return np.interp(z, fb, vals)
    fn, fo, fs = fac("north"), fac("open"), fac("south")
    sw_open, sw_n, sw_s = at(0), at(1), at(2)
    t1 = np.clip((rel - fn) / np.maximum(0.05, fo - fn), 0, 1); t2 = np.clip((rel - fo) / np.maximum(0.05, fs - fo), 0, 1)
    sw = np.where(rel <= fo, sw_n * (1 - t1) + sw_open * t1, sw_open * (1 - t2) + sw_s * t2)
    return sw >= 2.5


def shift_field(cls, snap, H, rel, forest, sunb, month):
    """Per block: the snow-line shift (m) that makes the model agree best with the satellite, and how many points decided it."""
    rows, cols = R // BLK, C // BLK
    dzs = np.arange(-500, 525, 25)
    seen = (cls == 3) | ((cls == 2) & (forest < 0.5))          # bare ground is only trusted outside forest
    sat_snow = cls == 3
    miss = np.zeros((len(dzs), R, C), dtype=np.uint8)
    for k, d in enumerate(dzs):
        miss[k] = seen & (model_snow(snap, snap_bands, H, rel, sunb, month, d) != sat_snow)
    out_dz = np.full((rows, cols), np.nan, dtype=np.float32); out_n = np.zeros((rows, cols), dtype=np.int32)
    for i in range(rows):
        for j in range(cols):
            sl = (slice(i * BLK, (i + 1) * BLK), slice(j * BLK, (j + 1) * BLK))
            n = int(seen[sl].sum())
            if n < 60:
                continue
            err = miss[(slice(None),) + sl].reshape(len(dzs), -1).sum(1)
            best = err.min()
            # among equally good shifts take the one closest to no change (a block that is all white only says "edge is lower")
            cand = dzs[err <= best + max(1, 0.004 * n)]
            out_dz[i, j] = cand[np.argmin(np.abs(cand))]
            out_n[i, j] = n
    return out_dz, out_n


def main(out):
    out = Path(out); out.mkdir(parents=True, exist_ok=True)
    cid, sec, mock = os.environ.get("CDSE_CLIENT_ID"), os.environ.get("CDSE_CLIENT_SECRET"), os.environ.get("SAT_MOCK")
    if not (cid and sec) and not mock:
        print("no CDSE_CLIENT_ID / CDSE_CLIENT_SECRET secrets: satellite step skipped"); return 0
    state = json.loads((out / "snowstate.json").read_text())
    global snap_bands; snap_bands = state["bands"]
    snaps = {dt.datetime.fromtimestamp(s["t"], dt.timezone.utc).strftime("%Y-%m-%d"): s for s in state.get("snaps", [])}
    H, rel, forest, sunb, month = terrain()
    if mock:   # test mode: SAT_MOCK = folder with YYYY-MM-DD.png files in the same format as the API answer
        days = sorted(((p.stem, [(p.stem + "T10:00:00Z", 0)]) for p in Path(mock).glob("*.png")), reverse=True)
        get = lambda d: np.array(Image.open(Path(mock) / f"{d}.png").convert("RGB"))
    else:
        tok = token(cid, sec); days = scenes(tok); get = lambda d: fetch_day(tok, d)
    print("scenes:", [d for d, _ in days])
    rows, cols = R // BLK, C // BLK
    comp = np.zeros((R, C, 3), dtype=np.uint8); g_dz = np.full((rows, cols), np.nan, np.float32); g_n = np.zeros((rows, cols), np.int32); g_t = np.zeros((rows, cols), np.int64)
    used = []
    for day, items in days[:6]:
        img = get(day); cls = img[..., 0]
        t = int(dt.datetime.fromisoformat(sorted(items)[0][0].replace("Z", "+00:00")).timestamp())
        usable = (cls >= 2).mean()
        used.append({"day": day, "usable": round(float(usable), 3), "snow": round(float((cls == 3).mean()), 3)})
        if usable < 0.02:
            continue
        age = (time.time() - t) / 86400
        newer = (comp[..., 0] < 2) & (cls >= 2)                 # newest clear view per point
        comp[newer, 0] = cls[newer]; comp[newer, 1] = img[newer, 1]; comp[newer, 2] = min(255, int(age))
        snap = snaps.get(day)
        if not snap:
            continue
        dz, n = shift_field(cls, snap, H, rel, forest, sunb, month)
        take = ~np.isnan(dz) & np.isnan(g_dz)                    # newest day wins per block
        g_dz[take] = dz[take]; g_n[take] = n[take]; g_t[take] = t
    # fill gaps a little from neighbours (one block), so a single clear block doesn't stand alone
    res = {"made": int(time.time()), "scenes": used,
           "grid": {"rows": rows, "cols": cols, "lat0": LAT0, "lat1": LAT1, "lon0": LON0, "lon1": LON1,
                    "dz": [None if np.isnan(v) else int(v) for v in g_dz.ravel()], "n": [int(v) for v in g_n.ravel()], "t": [int(v) for v in g_t.ravel()]}}
    (out / "satellite.json").write_text(json.dumps(res, separators=(",", ":")))
    Image.fromarray(comp, "RGB").save(out / "satellite.png")
    ok = ~np.isnan(g_dz)
    print("blocks with a correction:", int(ok.sum()), "of", rows * cols, " mean shift", float(np.nanmean(g_dz)) if ok.any() else None)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "data"))
