"""Build data/sun_MM.png: terrain sun and shade for map.html and the snow-pack model.
For every terrain point (same grid as data/terrain.png): horizon in 72 directions (up to ~20 km, from a wider DEM area),
then for the middle of each month October-May the daily sun hours and the clear-sky direct radiation on the slope
relative to an open, flat point. Encoding per month PNG: R = sun hours x 16, G = relative direct radiation x 100,
B = sky view factor x 255. Also writes data/sun_bands.json: medians per height band for open, north- and south-facing terrain.
Run: python scripts/make_sun.py E014.tif E015.tif   (needs gcc, numpy, rasterio, pillow)"""
import sys, os, json, subprocess, numpy as np, rasterio
from rasterio.merge import merge
from PIL import Image
LAT0, LAT1, LON0, LON1, DLAT, DLON = 47.68, 47.98, 14.55, 15.15, 0.0005, 0.00075
R, C = 600, 800
PR, PS, PW = 40, 260, 267                     # margin rows north / south, cols each side
ER, EC = R + PR + PS, C + 2 * PW
elat1, elon0 = LAT1 + PR * DLAT, LON0 - PW * DLON
srcs = [rasterio.open(p) for p in sys.argv[1:3]]
mosaic, tr = merge(srcs, bounds=(elon0 - .01, elat1 - ER * DLAT - .01, elon0 + EC * DLON + .01, min(48.0, elat1) ))
z = mosaic[0].astype("float64")
lats = elat1 - (np.arange(ER) + .5) * DLAT; lons = elon0 + (np.arange(EC) + .5) * DLON
c, r = (~tr) * (np.tile(lons, ER), np.repeat(lats, EC))
r0, c0 = np.floor(r - .5).astype(int), np.floor(c - .5).astype(int); fr, fc = (r - .5) - r0, (c - .5) - c0
at = lambda rr, cc: z[np.clip(rr, 0, z.shape[0] - 1), np.clip(cc, 0, z.shape[1] - 1)]
H = (at(r0, c0) * (1 - fr) * (1 - fc) + at(r0, c0 + 1) * (1 - fr) * fc + at(r0 + 1, c0) * fr * (1 - fc) + at(r0 + 1, c0 + 1) * fr * fc).reshape(ER, EC)
H = np.clip(H, 0, 5000).astype(np.float32)
work = os.environ.get("WORK", "/tmp/sunwork"); os.makedirs(work, exist_ok=True)
H.tofile(f"{work}/dem.f32")
dy = DLAT * 111200; dx = DLON * 111200 * np.cos(np.radians(47.83))
src = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sun.c")
subprocess.run(["gcc", "-O3", "-march=native", "-ffast-math", "-o", f"{work}/sun", src, "-lm"], check=True)
subprocess.run([f"{work}/sun", f"{work}/dem.f32", str(ER), str(EC), str(PR), str(PW), str(R), str(C), f"{dx:.4f}", f"{dy:.4f}", f"{work}/out.u8"], check=True)
out = np.fromfile(f"{work}/out.u8", dtype=np.uint8).reshape(9, R, C)   # 8 months x (sunh*16 | rel*100), packed below; last = svf
sunh = np.fromfile(f"{work}/sunh.u8", dtype=np.uint8).reshape(8, R, C); rel = np.fromfile(f"{work}/rel.u8", dtype=np.uint8).reshape(8, R, C); svf = out[8]
months = [10, 11, 12, 1, 2, 3, 4, 5]
os.makedirs("data", exist_ok=True)
for k, m in enumerate(months):
    Image.fromarray(np.stack([sunh[k], rel[k], svf], -1), "RGB").save(f"data/sun_{m:02d}.png")
# medians per height band for open (slope<10°), north (aspect 315-45, slope>15°) and south (135-225, slope>15°) terrain
Ht = H[PR:PR + R, PW:PW + C]
gy, gx = np.gradient(Ht.astype("float64"), dy, dx); slope = np.degrees(np.arctan(np.hypot(gx, gy)))
aspect = np.degrees(np.arctan2(-gx, gy)) % 360   # direction the slope faces (downhill), 0 = north; gy is the gradient along rows (southwards)
bands = list(range(300, 2001, 100)); res = {"bands": bands, "months": months, "open": {}, "north": {}, "south": {}}
cls = {"open": slope < 10, "north": (slope > 15) & ((aspect >= 315) | (aspect <= 45)), "south": (slope > 15) & (aspect >= 135) & (aspect <= 225)}
for name, mask in cls.items():
    for k, m in enumerate(months):
        rows = []
        for b in bands:
            sel = mask & (np.abs(Ht - b) <= 50)
            rows.append(None if sel.sum() < 30 else [round(float(np.median(sunh[k][sel])) / 16, 2), round(float(np.median(rel[k][sel])) / 100, 3), round(float(np.median(svf[sel])) / 255, 3)])
        res[name][m] = rows
json.dump(res, open("data/sun_bands.json", "w"), separators=(",", ":"))
print("done", {m: (float(np.median(sunh[k])) / 16) for k, m in enumerate(months)})
