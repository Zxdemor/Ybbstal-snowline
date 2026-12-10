"""Build data/terrain.png: Ybbstal elevation grid for map.html.
Source: Copernicus GLO-30 DEM (tiles N47 E014, N47 E015). Run once:
  python scripts/make_terrain.py E014.tif E015.tif
Encoding: RGB PNG, height_m = (R*256 + G) / 4. Row 0 = north edge (LAT1)."""
import sys, json, numpy as np, rasterio
from rasterio.merge import merge
from PIL import Image
LAT0, LAT1, LON0, LON1 = 47.68, 47.98, 14.55, 15.15
DLAT, DLON = 0.0005, 0.00075
srcs = [rasterio.open(p) for p in sys.argv[1:]]
mosaic, tr = merge(srcs, bounds=(LON0 - .01, LAT0 - .01, LON1 + .01, LAT1 + .01))
z = mosaic[0].astype("float64")
rows, cols = round((LAT1 - LAT0) / DLAT), round((LON1 - LON0) / DLON)
lats = LAT1 - (np.arange(rows) + 0.5) * DLAT
lons = LON0 + (np.arange(cols) + 0.5) * DLON
inv = ~tr
c, r = inv * (np.tile(lons, rows), np.repeat(lats, cols))
r0, c0 = np.floor(r - .5).astype(int), np.floor(c - .5).astype(int)
fr, fc = (r - .5) - r0, (c - .5) - c0
def at(rr, cc): return z[np.clip(rr, 0, z.shape[0] - 1), np.clip(cc, 0, z.shape[1] - 1)]
h = (at(r0, c0) * (1 - fr) * (1 - fc) + at(r0, c0 + 1) * (1 - fr) * fc + at(r0 + 1, c0) * fr * (1 - fc) + at(r0 + 1, c0 + 1) * fr * fc)
h = np.clip(h, 0, 16000).reshape(rows, cols)
v = np.round(h * 4).astype(np.uint32)
rgb = np.stack([(v >> 8) & 255, v & 255, np.zeros_like(v)], -1).astype(np.uint8)
Image.fromarray(rgb, "RGB").save("data/terrain.png")
json.dump({"lat0": LAT0, "lat1": LAT1, "lon0": LON0, "lon1": LON1, "rows": rows, "cols": cols,
           "encoding": "height_m=(R*256+G)/4, row 0 north", "source": "Copernicus GLO-30 DEM (ESA, (c) DLR/Airbus), resampled to ~55 m"},
          open("data/terrain.json", "w"), indent=1)
print(rows, cols, h.min(), h.max())
