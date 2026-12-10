"""Build data/sections.json: cross-section lines for map.html.
A: along the Ybbs valley floor (Waidhofen - Hollenstein - Göstling - Lunz), traced as the
   lowest-elevation path on the terrain grid. B: straight line across the valley at Hollenstein."""
import json, heapq, math, numpy as np
from PIL import Image
m = json.load(open("data/terrain.json")); a = np.array(Image.open("data/terrain.png")).astype(int)
H = (a[..., 0] * 256 + a[..., 1]) / 4
R, C = H.shape; dlat = (m["lat1"] - m["lat0"]) / R; dlon = (m["lon1"] - m["lon0"]) / C
rc = lambda lat, lon: (int((m["lat1"] - lat) / dlat), int((lon - m["lon0"]) / dlon))
ll = lambda r, c: (m["lat1"] - (r + .5) * dlat, m["lon0"] + (c + .5) * dlon)
def path(p, q):
    s, t = rc(*p), rc(*q); dist = {s: 0}; prev = {}; pq = [(0, s)]
    while pq:
        d, u = heapq.heappop(pq)
        if u == t: break
        if d > dist[u]: continue
        for dr in (-1, 0, 1):
            for dc in (-1, 0, 1):
                if not dr and not dc: continue
                v = (u[0] + dr, u[1] + dc)
                if not (0 <= v[0] < R and 0 <= v[1] < C): continue
                w = math.hypot(dr, dc) * (1 + ((H[v] - 330) / 40) ** 2)
                if d + w < dist.get(v, 1e18): dist[v] = d + w; prev[v] = u; heapq.heappush(pq, (d + w, v))
    out = [t]
    while out[-1] != s: out.append(prev[out[-1]])
    return out[::-1]
legs = [(47.9600, 14.7730), (47.8030, 14.7720), (47.8060, 14.9350), (47.8610, 15.0300)]
cells = []
for p, q in zip(legs, legs[1:]): cells += path(p, q)[(1 if cells else 0):]
pts = [ll(*c) for c in cells]
def resample(pts, step_km):
    km = lambda a, b: math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * math.cos(math.radians(47.8)))
    cum = [0]; [cum.append(cum[-1] + km(pts[i - 1], pts[i])) for i in range(1, len(pts))]
    out, j = [], 0
    for k in range(int(cum[-1] / step_km) + 1):
        x = k * step_km
        while j < len(cum) - 2 and cum[j + 1] < x: j += 1
        f = (x - cum[j]) / max(1e-9, cum[j + 1] - cum[j]); f = min(1, max(0, f))
        out.append([round(pts[j][0] + f * (pts[j + 1][0] - pts[j][0]), 5), round(pts[j][1] + f * (pts[j + 1][1] - pts[j][1]), 5), round(x, 3)])
    return out
A = resample(pts, 0.1)
B0, B1 = (47.8330, 14.7300), (47.7700, 14.8150)
B = resample([(B0[0] + (B1[0] - B0[0]) * i / 400, B0[1] + (B1[1] - B0[1]) * i / 400) for i in range(401)], 0.05)
labA = [["Waidhofen", 47.96, 14.773], ["Opponitz", 47.882, 14.817], ["Hollenstein", 47.803, 14.772], ["Göstling", 47.806, 14.935], ["Lunz", 47.861, 15.03]]
labB = [["Hollenstein", 47.803, 14.772], ["Königsberg", 47.7816, 14.7915]]
def lab(line, labs):
    res = []
    for n, la, lo in labs:
        i = min(range(len(line)), key=lambda i: (line[i][0] - la) ** 2 + ((line[i][1] - lo) * .67) ** 2); res.append([n, line[i][2]])
    return res
json.dump({"A": {"name": "Along the Ybbs: Waidhofen – Hollenstein – Göstling – Lunz", "pts": A, "labels": lab(A, labA)},
           "B": {"name": "Across the valley at Hollenstein (NW → Königsberg)", "pts": B, "labels": lab(B, labB)}}, open("data/sections.json", "w"))
print(len(A), A[-1][2], "km;", len(B), B[-1][2], "km")
print("A elev along path min/max", min(H[rc(p[0],p[1])] for p in A), max(H[rc(p[0],p[1])] for p in A))
