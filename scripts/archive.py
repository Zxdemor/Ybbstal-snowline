"""Archive forecasts and station data for the Ybbstal (training data for a later MOS).

Run by .github/workflows/archive.yml every 3 hours. Standard library only.
Usage: python scripts/archive.py OUTDIR
Writes OUTDIR/latest/mosmix.json (read by the web pages) and OUTDIR/archive/YYYY/MM/DD/HHMMZ/ with:
  mosmix.json.gz            DWD MOSMIX_L for Hollenstein/Königsberg (P0067, 1000 m) and Lunz (11170)
  openmeteo_points.json.gz  (every 6 h) 5 models (C-LAEF, ICON-D2, ICON-EU, ECMWF IFS, AIFS), hourly, at Hollenstein
                            village and the valley stations, incl. pressure-level profiles
  claef_grid.json.gz        (01 and 13 UTC) GeoSphere C-LAEF 1 km grid over the Ybbstal:
                            snowfall limit, precipitation, snowfall, 2 m temperature (rounded, compact)
  stations.geojson.gz       latest values of all Lower Austrian avalanche-service / GeoSphere stations
  smet/*.smet.gz            (01 UTC run only) last 7 days of 10-minute data for the valley stations
"""
import gzip, io, json, re, sys, time, urllib.request, zipfile, datetime as dt
from pathlib import Path

POINTS = [  # name, lat, lon, elevation
    ("Hollenstein village", 47.803, 14.772, 460),
    ("HOYB2 Hollenstein", 47.783453, 14.765252, 495),
    ("KOHO2 Koenigsberg", 47.78158, 14.79152, 1001),
    ("HOSO2 Hochkar Sportheim", 47.718, 14.9164, 1492),
    ("HOGE1 Hochkar Geischlaegerhaus", 47.7108, 14.9097, 1769),
    ("LUNZ1 Lunz", 47.8544, 15.0675, 612),
    ("WAID1 Waidhofen", 47.9456, 14.8097, 384),
]
SMET_IDS = ["HOYB2", "KOHO2", "HOSO2", "HOGE1", "LUNZ1", "WAID1"]
MODELS = "geosphere_seamless,icon_d2,icon_eu,ecmwf_ifs025,ecmwf_aifs025_single"
LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600]
BBOX = (47.66, 14.53, 48.00, 15.17)


def get(url, tries=4):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ybbstal-snowline-archive"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except Exception as e:
            if i == tries - 1:
                raise
            print("retry", url.split("?")[0], e)
            time.sleep(5 * (i + 1))


def put(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, (dict, list)):
        data = json.dumps(data, separators=(",", ":")).encode()
    path.write_bytes(data if path.suffix == ".gz" and data[:2] == b"\x1f\x8b" else gzip.compress(data, 9))
    print(f"{path}  {path.stat().st_size / 1024:.0f} KB")


MOS_IDS = {"P0067": "Hollenstein/Ybbs (Königsberg)", "11170": "Lunz"}
MOS_EL = ["TTT", "Td", "RR1c", "RRS1c", "wwP", "wwS", "wwL", "wwM", "FF", "N"]


def mosmix():
    out = {"stations": {}}
    for sid, name in MOS_IDS.items():
        kmz = get(f"https://opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/single_stations/{sid}/kml/MOSMIX_L_LATEST_{sid}.kmz")
        z = zipfile.ZipFile(io.BytesIO(kmz)); kml = z.read(z.namelist()[0]).decode("latin-1")
        out["issue"] = re.search(r"<dwd:IssueTime>(.*?)<", kml).group(1)
        steps = [int(dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()) for s in re.findall(r"<dwd:TimeStep>(.*?)<", kml)]
        lon, lat, el = map(float, re.search(r"<kml:coordinates>(.*?)<", kml).group(1).split(","))
        st = {"name": name, "lat": lat, "lon": lon, "z": el, "t": steps}
        for e in MOS_EL:
            m = re.search(r'elementName="' + e + r'">\s*<dwd:value>(.*?)</dwd:value>', kml, re.S)
            vals = m.group(1).split() if m else []
            conv = (lambda v: round(float(v) - 273.15, 2)) if e in ("TTT", "Td") else float
            st[e] = [None if v == "-" else conv(v) for v in vals]
        out["stations"][sid] = st
    return out


def main(out):
    now = dt.datetime.now(dt.timezone.utc)
    d = Path(out) / "archive" / now.strftime("%Y/%m/%d/%H%MZ")
    errors = []

    # 0) DWD MOSMIX, every run
    try:
        mos = mosmix()
        (Path(out) / "latest").mkdir(parents=True, exist_ok=True)
        (Path(out) / "latest" / "mosmix.json").write_text(json.dumps(mos, separators=(",", ":")))
        put(d / "mosmix.json.gz", mos)
    except Exception as e:
        errors.append(f"mosmix: {e}")

    # 1) Open-Meteo, all models, valley points
    v = ["temperature_2m", "relative_humidity_2m", "surface_pressure", "precipitation", "rain", "snowfall",
         "snowfall_height", "freezing_level_height", "wind_speed_10m", "wind_direction_10m", "cloud_cover"]
    for L in LEVELS:
        v += [f"temperature_{L}hPa", f"relative_humidity_{L}hPa", f"geopotential_height_{L}hPa"]
    try:
        if now.hour % 6 != 1:
            raise StopIteration
        url = ("https://api.open-meteo.com/v1/forecast?" +
               "latitude=" + ",".join(str(p[1]) for p in POINTS) +
               "&longitude=" + ",".join(str(p[2]) for p in POINTS) +
               "&elevation=" + ",".join(str(p[3]) for p in POINTS) +
               f"&forecast_days=4&timeformat=unixtime&models={MODELS}&hourly=" + ",".join(v))
        res = json.loads(get(url))
        put(d / "openmeteo_points.json.gz", {"fetched": now.isoformat(), "points": POINTS, "data": res})
    except StopIteration:
        pass
    except Exception as e:
        errors.append(f"open-meteo: {e}")

    # 2) C-LAEF grid (twice a day to keep the archive small)
    try:
        if now.hour not in (1, 13):
            raise StopIteration
        url = ("https://dataset.api.hub.geosphere.at/v1/grid/forecast/nwp-v2-1h-1km?parameters=snowlmt,tp,sf,2t"
               f"&bbox={BBOX[0]},{BBOX[1]},{BBOX[2]},{BBOX[3]}&output_format=geojson")
        j = json.loads(get(url))
        lats = sorted({round(f["geometry"]["coordinates"][1], 5) for f in j["features"]})
        lons = sorted({round(f["geometry"]["coordinates"][0], 5) for f in j["features"]})
        nt, ny, nx = len(j["timestamps"]), len(lats), len(lons)
        prec = {"snowlmt": 0, "tp": 1, "sf": 1, "2t": 1}
        arr = {k: [[[None] * nx for _ in range(ny)] for _ in range(nt)] for k in prec}
        iy, ix = {la: i for i, la in enumerate(lats)}, {lo: i for i, lo in enumerate(lons)}
        for f in j["features"]:
            y, x = iy[round(f["geometry"]["coordinates"][1], 5)], ix[round(f["geometry"]["coordinates"][0], 5)]
            for k, nd in prec.items():
                for t, val in enumerate(f["properties"]["parameters"][k]["data"]):
                    arr[k][t][y][x] = None if val is None else (round(val) if nd == 0 else round(val, nd))
        put(d / "claef_grid.json.gz", {"reference_time": j["reference_time"], "timestamps": j["timestamps"],
                                       "lats": lats, "lons": lons, "dims": "time,lat,lon",
                                       "units": {"snowlmt": "m", "tp": "mm", "sf": "kg m-2", "2t": "degC"},
                                       **arr})
    except StopIteration:
        pass
    except Exception as e:
        errors.append(f"c-laef grid: {e}")

    # 3) stations
    try:
        gj = get("https://lawinen.at/smet/noe/stations_noe.geojson")
        put(d / "stations.geojson.gz", gj)
        if now.hour == 1:
            for f in json.loads(gj)["features"]:
                p = f["properties"]
                if p.get("shortName") in SMET_IDS and p.get("dataURLs"):
                    put(d / "smet" / f"{p['shortName']}.smet.gz", get(p["dataURLs"][0]))
    except Exception as e:
        errors.append(f"stations: {e}")

    if errors:
        print("ERRORS:", *errors, sep="\n  ")
        (d / "errors.txt").parent.mkdir(parents=True, exist_ok=True)
        (d / "errors.txt").write_text("\n".join(errors))
    return 1 if len(errors) >= 3 else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "archive"))
