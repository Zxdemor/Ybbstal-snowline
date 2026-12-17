"""Build data/forest.png: share of tree cover per terrain cell (same grid as data/terrain.png), from ESA WorldCover 2021 (10 m, CC BY 4.0).
Gray PNG, value = tree-cover fraction x 255. Run: python scripts/make_forest.py"""
import numpy as np, rasterio, os
from rasterio.windows import from_bounds
from PIL import Image
LAT0, LAT1, LON0, LON1, R, C = 47.68, 47.98, 14.55, 15.15, 600, 800
tiles = ["N45E012", "N45E015"]
F = np.zeros((R, C)); N = np.zeros((R, C))
for t in tiles:
    url = f"/vsicurl/https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{t}_Map.tif"
    with rasterio.open(url) as src:
        b = src.bounds; w = from_bounds(max(LON0, b.left), LAT0, min(LON1, b.right), LAT1, src.transform)
        a = src.read(1, window=w); tr = src.window_transform(w)
        rows, cols = np.indices(a.shape); xs = tr.c + (cols + .5) * tr.a; ys = tr.f + (rows + .5) * tr.e
        ri = ((LAT1 - ys) / (LAT1 - LAT0) * R).astype(int); ci = ((xs - LON0) / (LON1 - LON0) * C).astype(int)
        ok = (ri >= 0) & (ri < R) & (ci >= 0) & (ci < C)
        np.add.at(F, (ri[ok], ci[ok]), (a[ok] == 10)); np.add.at(N, (ri[ok], ci[ok]), 1)
frac = np.where(N > 0, F / np.maximum(N, 1), 0)
Image.fromarray((frac * 255).round().astype(np.uint8), "L").save("data/forest.png")
print("cells covered", (N > 0).mean().round(3), "mean tree cover", frac.mean().round(3))
