import json
import math

INPUT_FILE = "provincias_ign.geojson"
OUTPUT_FILE = "provincias.json"
SCALE = 25.0


def poly_area_and_centroid(ring):
    area = 0.0
    cx = 0.0
    cy = 0.0
    n = len(ring)
    for i in range(n - 1):
        x0, y0 = ring[i]
        x1, y1 = ring[i + 1]
        cross = x0 * y1 - x1 * y0
        area += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    area *= 0.5
    if abs(area) < 1e-12:
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        return 0.0, sum(xs) / len(xs), sum(ys) / len(ys)
    return abs(area), cx / (6.0 * area), cy / (6.0 * area)


def perp_dist(pt, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    if dx == 0 and dy == 0:
        return math.hypot(pt[0] - a[0], pt[1] - a[1])
    t = ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy)
    t = max(0.0, min(1.0, t))
    return math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy))


def douglas_peucker(pts, tol):
    if len(pts) <= 2:
        return pts
    max_d, idx = 0.0, 0
    for i in range(1, len(pts) - 1):
        d = perp_dist(pts[i], pts[0], pts[-1])
        if d > max_d:
            max_d, idx = d, i
    if max_d > tol:
        left = douglas_peucker(pts[: idx + 1], tol)
        right = douglas_peucker(pts[idx:], tol)
        return left[:-1] + right
    return [pts[0], pts[-1]]


with open(INPUT_FILE, "r", encoding="utf-8") as f:
    geojson = json.load(f)

provincias_out = []

for feature in geojson["features"]:
    nombre = feature["properties"].get("nombre", "Sin nombre")
    geom = feature["geometry"]

    if geom["type"] == "Polygon":
        rings = [geom["coordinates"][0]]
    elif geom["type"] == "MultiPolygon":
        rings = [poly[0] for poly in geom["coordinates"]]
    else:
        continue

    # Filtrar sector antártico (lat < -56) y quedarse con el polígono más grande
    candidates = []
    for ring in rings:
        area, cx, cy = poly_area_and_centroid(ring)
        candidates.append((area, cx, cy, ring))

    non_antarctic = [c for c in candidates if c[2] > -56.0]
    area, cx, cy, best_ring = max(non_antarctic or candidates, key=lambda c: c[0])

    xs = [p[0] for p in best_ring]
    ys = [p[1] for p in best_ring]
    diag = math.hypot(max(xs) - min(xs), max(ys) - min(ys))
    tol = diag * 0.02

    simp = douglas_peucker(best_ring, tol)
    if simp[0] == simp[-1]:
        simp = simp[:-1]

    cos_lat = math.cos(math.radians(cy))
    coords = [
        [round((lon - cx) * cos_lat * SCALE, 2), round(-(lat - cy) * SCALE, 2)]
        for lon, lat in simp
    ]

    provincias_out.append({"nombre": nombre, "vertices": coords})

provincias_out.sort(key=lambda p: p["nombre"])

with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
    json.dump(provincias_out, f, ensure_ascii=False, indent=2)

print(f"Listo: {len(provincias_out)} provincias guardadas en {OUTPUT_FILE}")
for p in provincias_out:
    print(f"  - {p['nombre']}: {len(p['vertices'])} vértices")