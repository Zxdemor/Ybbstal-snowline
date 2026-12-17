"""Build data/detail.png: fine relief (about 28 m) for zooming in on the map.
It holds only the detail finer than the 55 m terrain grid (a high-pass of the hillshade, 128 = no change),
laid over the map with the soft-light blend. Run: python scripts/make_detail.py E014.tif E015.tif"""
import sys, numpy as np, rasterio, cv2
from rasterio.merge import merge
LAT0, LAT1, LON0, LON1, R, C = 47.68, 47.98, 14.55, 15.15, 1200, 1600
srcs = [rasterio.open(p) for p in sys.argv[1:3]]
z, tr = merge(srcs, bounds=(LON0 - .01, LAT0 - .01, LON1 + .01, LAT1 + .01)); z = z[0].astype(np.float32)
lats = LAT1 - (np.arange(R) + .5) * (LAT1 - LAT0) / R; lons = LON0 + (np.arange(C) + .5) * (LON1 - LON0) / C
cx, ry = (~tr) * (lons, np.full(C, lats[0])); colf = (lons - tr.c) / tr.a - .5; rowf = (lats - tr.f) / tr.e - .5
mx, my = np.meshgrid(colf.astype(np.float32), rowf.astype(np.float32))
H = cv2.remap(z, mx, my, cv2.INTER_LINEAR)
dy = (LAT1 - LAT0) / R * 111200; dx = (LON1 - LON0) / C * 111200 * np.cos(np.radians(47.83))
gy, gx = np.gradient(H, dy, dx)  # gy along rows (south)
az, alt = np.radians(315), np.radians(40)
slope = np.arctan(np.hypot(gx, gy)); aspect = np.arctan2(-gx, gy)   # direction the slope faces
shade = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
hp = shade - cv2.GaussianBlur(shade, (0, 0), 1.6)                   # keep only detail finer than ~2 grid cells
img = np.clip(128 + hp * 420, 0, 255).astype(np.uint8)
cv2.imwrite("data/detail.png", img)
print("detail.png", img.shape, "std", float(img.std()))
