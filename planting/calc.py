"""All the calculations of the planting calculator. Runs both on the computer and in the browser."""
import io
import json
import math
import platform
from functools import lru_cache

import numpy as np
import pandas as pd
import shapely
from shapely import Point, Polygon

LAYERS = ("tree", "shrub", "groundcover")
ROW = math.sqrt(3) / 2      # row distance in a triangular grid with spacing 1
MIN_SPACING = 0.05          # metres
MAX_SINGLE = 20_000
MAX_MIX = 2_000
MAX_CELLS = 50_000          # spots of the finest grid in the bounding box
MAX_CELLS_MIX = 6_000       # and in the zone itself
MAX_SCAN = 500              # up to this many plants, more than one layout is always tried
FEW = 0.6                   # a smaller share of the target gives a warning


def versions() -> dict[str, str]:
    return {
        "python": platform.python_version(),
        "shapely": shapely.__version__,
        "numpy": np.__version__,
        "pandas": pd.__version__,
    }


def load_plants(csv_text: str) -> pd.DataFrame:
    """Read the plant table. The spacing is the width of the grown plant, so neighbours just touch."""
    plants = pd.read_csv(io.StringIO(csv_text))
    if not plants["layer"].isin(LAYERS).all():
        raise ValueError("בטבלת הצמחים יש שכבה לא מוכרת.")
    if plants["id"].duplicated().any():
        raise ValueError("בטבלת הצמחים יש מזהה שמופיע פעמיים.")
    if plants["source_url"].isna().any():
        raise ValueError("בטבלת הצמחים יש צמח בלי קישור למקור.")
    if not (plants["width_m"] >= MIN_SPACING).all():
        raise ValueError("בטבלת הצמחים יש צמח בלי קוטר.")
    plants["spacing_m"] = plants["width_m"].astype(float)
    plants["spacing_type"] = "width"
    return plants.set_index("id")


def _inset(area, spacing):
    """Keep plants half a spacing from the edge; less in the parts that are too narrow for it."""
    distance = spacing / 2
    inner = area.buffer(-distance)
    allowed, rest = [inner], area.difference(inner.buffer(distance))
    narrow = False
    for _ in range(6):
        # Leftovers smaller than one plant's share of ground are only corners.
        parts = [p for p in shapely.get_parts(rest) if p.area > ROW * spacing ** 2]
        if not parts and not all(shape.is_empty for shape in allowed):
            break
        rest = shapely.union_all(parts) if parts else rest
        narrow = True
        near = rest.buffer(distance)      # joins the narrow part to its wide neighbour
        distance /= 2
        inner = area.buffer(-distance)
        allowed.append(inner.intersection(near))
        rest = rest.difference(inner.buffer(distance))
    inner = shapely.union_all(allowed)
    return (area if inner.is_empty else inner), narrow


def _inside(shape, xy):
    shape = shape.buffer(1e-9)
    shapely.prepare(shape)
    return shapely.intersects_xy(shape, xy[:, 0], xy[:, 1])


def _grid(shape, spacing, dx=0.0, dy=0.0):
    x0, y0, x1, y1 = shape.bounds
    row = spacing * ROW
    cols, rows = np.meshgrid(
        np.arange(-2, int((x1 - x0) / spacing) + 3),
        np.arange(-2, int((y1 - y0) / row) + 3),
    )
    x = x0 + dx + cols * spacing + (rows % 2) * spacing / 2
    y = y0 + dy + rows * row
    xy = np.column_stack([x.ravel(), y.ravel()])
    return xy[_inside(shape, xy)]


def _long_side(area):
    """Direction of the long side of the area, as a unit vector."""
    corners = shapely.get_coordinates(shapely.oriented_envelope(area))
    sides = np.diff(corners[:3], axis=0)
    side = max(sides, key=np.linalg.norm)
    return side / np.linalg.norm(side)


def _place_one(inner, spacing):
    """The fullest of several shifted grids, both level and in line with the long side."""
    steps = range(6)
    x, y = _long_side(inner)
    turn = np.array([[x, -y], [y, x]])
    best = np.empty((0, 2))
    for matrix in (np.eye(2), turn):
        shape = shapely.transform(inner, lambda xy: xy @ matrix)
        for i in steps:
            for j in steps:
                xy = _grid(shape, spacing, i * spacing / 6, j * spacing * ROW / 3)
                if len(xy) > len(best):
                    best = xy @ matrix.T
    return best


def _place_mix(area, spacing, target, lengthwise=False):
    """Scan bottom-up, or along the area; at each spot plant the species furthest behind its target."""
    finest = min(spacing.values())
    inner = {p: _inset(area, s)[0] for p, s in spacing.items()}
    # The edges are added because a thin inner part can fall between the spots of the grid.
    edges = [shapely.get_coordinates(shapely.segmentize(shape, finest / 6)) for shape in inner.values()]
    xy = np.vstack([_grid(_inset(area, finest)[0], finest / 6), *edges])
    if lengthwise:
        xy = xy[np.argsort(xy @ _long_side(area), kind="stable")]
    else:
        xy = xy[np.lexsort((xy[:, 0], np.round(xy[:, 1], 6)))]
    free = {p: _inside(inner[p], xy) for p in spacing}
    count = dict.fromkeys(spacing, 0)
    points, waiting, k = [], sorted(spacing, key=lambda p: -spacing[p]), 0
    someone_is_done = False
    while waiting:
        plant = min(waiting, key=lambda p: count[p] / target[p])
        ahead = np.flatnonzero(free[plant][k:])
        if not len(ahead):
            # No room left for this plant. The others stop at their targets, to keep the shares.
            someone_is_done = True
            waiting = [p for p in waiting if p != plant and count[p] < target[p]]
            continue
        k += ahead[0]
        x, y = xy[k]
        count[plant] += 1
        points.append((plant, float(x), float(y)))
        if someone_is_done and count[plant] >= target[plant]:
            waiting.remove(plant)
        distance = np.hypot(xy[:, 0] - x, xy[:, 1] - y)
        for p in spacing:
            free[p] &= distance >= (spacing[plant] + spacing[p]) / 2 - 1e-9
    return points


def _count(points, plants):
    return {p: sum(1 for q, _, _ in points if q == p) for p in plants}


@lru_cache(maxsize=128)
def _layout(area, mix):
    spacing = {p: s for p, _, s in mix}
    target = {p: max(1, round(pct / 100 * area.area / (ROW * s * s))) for p, pct, s in mix}
    single, total = len(mix) == 1, sum(target.values())
    cell = ROW * min(spacing.values()) ** 2
    if (total > (MAX_SINGLE if single else MAX_MIX) or area.envelope.area / cell > MAX_CELLS
            or not single and area.area / cell > MAX_CELLS_MIX):
        raise ValueError("יש יותר מדי צמחים בשטח. בדקו את קנה המידה ואת המרווחים, או חלקו את השטח.")

    def is_few(points):
        placed = _count(points, spacing)
        return any(placed[p] < FEW * target[p] and target[p] - placed[p] > 1 for p in spacing)

    layouts = []
    if single:
        plant, _, s = mix[0]
        layouts.append([(plant, float(x), float(y)) for x, y in _place_one(_inset(area, s)[0], s)])
    # Scanning is slow, so a large zone is scanned only when the grid leaves it rather empty.
    scan = total <= MAX_SCAN or single and total <= MAX_MIX and is_few(layouts[0])
    if not single or scan:
        layouts.append(_place_mix(area, spacing, target))
    if scan:
        # A straight grid does not follow a bent or split zone; a scan along it often does.
        layouts.append(_place_mix(area, spacing, target, lengthwise=True))

    def fullness(points):
        placed = _count(points, spacing)
        return min(placed[p] / target[p] for p in spacing), len(points)

    points = max(layouts, key=fullness)
    if not points:
        spot = area.representative_point()
        points = [(mix[0][0], spot.x, spot.y)]
    placed = _count(points, spacing)
    narrow = any(_inset(area, s)[1] for s in spacing.values())
    return {"points": points, "placed": placed, "target": target, "narrow": narrow, "few": is_few(points)}


def place(area, mix):
    """Lay out a mix of (plant, percent, spacing) in the area. Unchanged zones come from memory."""
    return _layout(area, tuple(mix))


def plants_json(plants_csv: str) -> str:
    """The plant table as a JSON list; an empty cell is null."""
    plants = load_plants(plants_csv).reset_index()
    return plants.to_json(orient="records", force_ascii=False)


def _positive(value):
    return isinstance(value, (int, float)) and value > 0


def _metres_per_pixel(scale):
    pixels = Point(scale["p1"]).distance(Point(scale["p2"]))
    if not (_positive(scale["metres"]) and pixels > 0):
        raise ValueError("קנה מידה לא תקין: סמנו שתי נקודות שונות והזינו מרחק גדול מאפס.")
    return scale["metres"] / pixels


def _polygon(points, factor):
    """The zone in metres, or None when the drawing is not a usable polygon."""
    if len(points) < 3:
        return None
    polygon = Polygon(np.array(points, dtype=float) * factor)
    return polygon if polygon.is_valid else None


def _mix(zone, plants):
    """Check the plant mix of a zone and return it as (plant, percent, spacing)."""
    mix, seen, total = [], set(), 0
    if zone["layer"] not in LAYERS:
        raise ValueError("שכבה לא מוכרת.")
    for item in zone["mix"]:
        plant, percent, spacing = item["plant"], item["percent"], item.get("spacing")
        if plant not in plants.index:
            raise ValueError("נבחר צמח שלא נמצא בטבלה.")
        name = plants.at[plant, "name_he"]
        if plant in seen:
            raise ValueError(f"הצמח {name} מופיע פעמיים באותו שטח.")
        if plants.at[plant, "layer"] != zone["layer"]:
            raise ValueError(f"הצמח {name} לא שייך לשכבה של השטח.")
        if not _positive(percent):
            raise ValueError(f"האחוז של {name} חייב להיות גדול מאפס.")
        if spacing is None:
            spacing = float(plants.at[plant, "spacing_m"])
        if not _positive(spacing) or spacing < MIN_SPACING:
            raise ValueError(f"המרווח של {name} חייב להיות לפחות {MIN_SPACING} מ׳.")
        seen.add(plant)
        total += percent
        mix.append((plant, percent, spacing))
    if not math.isclose(total, 100, abs_tol=0.1):
        raise ValueError("סכום האחוזים בשטח חייב להיות 100.")
    return mix


def calculate_json(project_json: str, plants_csv: str) -> str:
    """Lay out every zone of the project. A newer zone cuts older ones of its layer."""
    project = json.loads(project_json)
    plants = load_plants(plants_csv)
    factor = _metres_per_pixel(project["scale"])
    zones = project["zones"]
    shapes = [_polygon(z["points"], factor) for z in zones]
    results, planted = [], []
    for i, (zone, shape) in enumerate(zip(zones, shapes)):
        result = {"id": zone["id"], "name": zone["name"], "layer": zone["layer"],
                  "area_m2": 0, "narrow": False, "few": False, "error": None, "points": [], "rows": []}
        results.append(result)
        try:
            if shape is None:
                raise ValueError("השטח לא תקין: צריך לפחות 3 נקודות, "
                                 "והקווים לא יכולים להיות חוצים זה את זה או על קו אחד.")
            newer = [s for z, s in zip(zones[i + 1:], shapes[i + 1:])
                     if s is not None and z["layer"] == zone["layer"]]
            area = shape.difference(shapely.union_all(newer)) if newer else shape
            result["area_m2"] = round(area.area, 2)
            if newer and area.area < 1e-6:
                raise ValueError("השטח מכוסה כולו על ידי שטחים חדשים יותר באותה שכבה.")
            if not zone["mix"]:
                continue        # no plants yet, but it does cut older zones
            mix = _mix(zone, plants)
            layout = place(area, mix)
        except ValueError as error:
            result["error"] = str(error)
            continue
        result["narrow"], result["few"] = layout["narrow"], layout["few"]
        result["points"] = [{"plant": p, "x": x / factor, "y": y / factor}
                            for p, x, y in layout["points"]]
        edited = {item["plant"] for item in zone["mix"] if item.get("spacing") is not None}
        result["rows"] = [
            {"plant": p, "name_he": plants.at[p, "name_he"], "spacing": s,
             "spacing_type": "edited" if p in edited else plants.at[p, "spacing_type"],
             "placed": layout["placed"][p], "target": layout["target"][p]}
            for p, _, s in mix]
        planted += [p for p, _, _ in layout["points"]]
    return json.dumps({"zones": results, "totals": _totals(planted, plants), "total": len(planted)},
                      ensure_ascii=False, allow_nan=False)


def name_spot(points_json: str) -> str:
    """Where to write a zone's name: its centre, or its widest part when the centre is outside it."""
    shape = _polygon(json.loads(points_json), 1)
    if shape is None:
        return "null"
    spot = shape.centroid
    if not shape.contains(spot):
        spot = Point(shapely.maximum_inscribed_circle(shape).coords[0])
    return json.dumps([spot.x, spot.y])


def _totals(planted, plants):
    counts = pd.DataFrame({"plant": planted}, dtype=object).groupby("plant").size()
    table = counts.rename("count").to_frame().join(plants[["name_he", "name_lat"]])
    table = table.rename_axis("plant").reset_index().sort_values("name_he")
    return table[["plant", "name_he", "name_lat", "count"]].to_dict("records")


def quantities_csv(result_json: str) -> str:
    """The totals as CSV text; the leading BOM makes Excel read the Hebrew."""
    totals = json.loads(result_json)["totals"]
    table = pd.DataFrame(totals, columns=["name_he", "name_lat", "count"])
    table.columns = ["שם עברי", "שם לטיני", "כמות"]
    return "\ufeff" + table.to_csv(index=False, lineterminator="\r\n")
