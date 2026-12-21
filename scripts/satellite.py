"""Satellite observations of snow for the snow map (run by the GitHub job before scripts/snowhist.mjs).

Asks the Copernicus Data Space (Sentinel Hub API) for the Sentinel-2 scenes of the map area in the last 12 days and gets each day
already classified on the map grid (800 x 600, same as data/terrain.png): 0 = no data, 1 = cloud / cloud shadow / deep terrain
shadow (unusable), 2 = no snow, 3 = snow; G = snow fraction from NDSI x 200.
  DAYDIR/YYYY-MM-DD.png  one file per day; snowhist.mjs puts these into the snow map at the time of the overpass
  OUTDIR/satellite.json  list of scenes (day, overpass time, share of the area visible / seen as snow)
  OUTDIR/satellite.png   newest clear view per point (R = class, G = snow fraction x 200, B = age in days), shown in the map readout
Needs the GitHub secrets CDSE_CLIENT_ID and CDSE_CLIENT_SECRET (OAuth client of a free Copernicus Data Space account);
without them it does nothing. Usage: python scripts/satellite.py OUTDIR DAYDIR
"""
import json, os, sys, time, io, urllib.request, urllib.parse, datetime as dt
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
LAT0, LAT1, LON0, LON1, R, C = 47.68, 47.98, 14.55, 15.15, 600, 800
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


def main(out, daydir):
    out = Path(out); out.mkdir(parents=True, exist_ok=True); daydir = Path(daydir); daydir.mkdir(parents=True, exist_ok=True)
    cid, sec, mock = os.environ.get("CDSE_CLIENT_ID"), os.environ.get("CDSE_CLIENT_SECRET"), os.environ.get("SAT_MOCK")
    if not (cid and sec) and not mock:
        print("no CDSE_CLIENT_ID / CDSE_CLIENT_SECRET secrets: satellite step skipped"); return 0
    if mock:   # test mode: SAT_MOCK = folder with YYYY-MM-DD.png files in the same format as the API answer
        days = sorted(((p.stem, [(p.stem + "T10:00:00Z", 0)]) for p in Path(mock).glob("*.png")), reverse=True)
        get = lambda d: np.array(Image.open(Path(mock) / f"{d}.png").convert("RGB"))
    else:
        tok = token(cid, sec); days = scenes(tok); get = lambda d: fetch_day(tok, d)
    print("scenes:", [d for d, _ in days])
    comp = np.zeros((R, C, 3), dtype=np.uint8); used = []
    for day, items in days[:6]:
        img = get(day); cls = img[..., 0]
        t = int(dt.datetime.fromisoformat(sorted(items)[0][0].replace("Z", "+00:00")).timestamp())
        usable = float((cls >= 2).mean())
        used.append({"day": day, "t": t, "usable": round(usable, 3), "snow": round(float((cls == 3).mean()), 3)})
        if usable < 0.005:
            continue
        Image.fromarray(img, "RGB").save(daydir / f"{day}.png")
        age = (time.time() - t) / 86400
        newer = (comp[..., 0] < 2) & (cls >= 2)                 # newest clear view per point
        comp[newer, 0] = cls[newer]; comp[newer, 1] = img[newer, 1]; comp[newer, 2] = min(255, int(age))
    (out / "satellite.json").write_text(json.dumps({"made": int(time.time()), "scenes": used}, separators=(",", ":")))
    (daydir / "index.json").write_text(json.dumps(used))
    Image.fromarray(comp, "RGB").save(out / "satellite.png")
    print("scenes kept:", [(u["day"], u["usable"]) for u in used if u["usable"] >= 0.005])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "data", sys.argv[2] if len(sys.argv) > 2 else "/tmp/satdays"))
