"""All the calculations of the planting calculator. Runs both on the computer and in the browser."""
import io
import math
import platform

import numpy as np
import pandas as pd
import shapely

LAYERS = ("tree", "shrub", "groundcover")
ROW = math.sqrt(3) / 2      # row distance in a triangular grid with spacing 1
MAX_SINGLE = 20_000
MAX_MIX = 2_000


def versions() -> dict[str, str]:
    return {
        "python": platform.python_version(),
        "shapely": shapely.__version__,
        "numpy": np.__version__,
        "pandas": pd.__version__,
    }


def load_plants(csv_text: str) -> pd.DataFrame:
    """Read the plant table. A missing spacing is estimated from the plant width."""
    plants = pd.read_csv(io.StringIO(csv_text))
    if not plants["layer"].isin(LAYERS).all():
        raise ValueError("בטבלת הצמחים יש שכבה לא מוכרת.")
    if plants["id"].duplicated().any():
        raise ValueError("בטבלת הצמחים יש מזהה שמופיע פעמיים.")
    if plants["source_url"].isna().any():
        raise ValueError("בטבלת הצמחים יש צמח בלי קישור למקור.")
    missing = plants["spacing_m"].isna()
    plants.loc[missing, "spacing_m"] = plants.loc[missing, "width_m"]
    plants.loc[missing, "spacing_type"] = "estimate"
    return plants.set_index("id")


def _inset(area, spacing):
    """Keep plants half a spacing from the edge; less when the area is too narrow."""
    distance = spacing / 2
    inner = area.buffer(-distance)
    narrow = inner.is_empty
    for _ in range(6):
        if not inner.is_empty:
            break
        distance /= 2
        inner = area.buffer(-distance)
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


def _place_one(inner, spacing):
    steps = range(6)
    grids = [_grid(inner, spacing, i * spacing / 6, j * spacing * ROW / 3)
             for i in steps for j in steps]
    return max(grids, key=len)


def _place_mix(area, spacing, target):
    """Scan bottom-up; at each spot plant the species furthest behind its target."""
    finest = min(spacing.values())
    xy = _grid(_inset(area, finest)[0], finest / 6)
    xy = xy[np.lexsort((xy[:, 0], np.round(xy[:, 1], 6)))]
    free = {p: _inside(_inset(area, s)[0], xy) for p, s in spacing.items()}
    count = dict.fromkeys(spacing, 0)
    points, waiting, k = [], sorted(spacing, key=lambda p: -spacing[p]), 0
    while waiting:
        plant = min(waiting, key=lambda p: count[p] / target[p])
        ahead = np.flatnonzero(free[plant][k:])
        if not len(ahead):
            waiting.remove(plant)
            continue
        k += ahead[0]
        x, y = xy[k]
        count[plant] += 1
        points.append((plant, float(x), float(y)))
        distance = np.hypot(xy[:, 0] - x, xy[:, 1] - y)
        for p in spacing:
            free[p] &= distance >= (spacing[plant] + spacing[p]) / 2 - 1e-9
    return points


def place(area, mix):
    spacing = {p: s for p, _, s in mix}
    target = {p: max(1, round(pct / 100 * area.area / (ROW * s * s))) for p, pct, s in mix}
    if sum(target.values()) > (MAX_SINGLE if len(mix) == 1 else MAX_MIX):
        raise ValueError("יש יותר מדי צמחים בשטח. בדוק את קנה המידה או חלק את הפוליגון.")
    narrow = any(_inset(area, s)[1] for s in spacing.values())
    if len(mix) == 1:
        plant, _, s = mix[0]
        points = [(plant, float(x), float(y)) for x, y in _place_one(_inset(area, s)[0], s)]
    else:
        points = _place_mix(area, spacing, target)
    if not points:
        spot = area.representative_point()
        points, narrow = [(mix[0][0], spot.x, spot.y)], True
    placed = {p: sum(1 for q, _, _ in points if q == p) for p in spacing}
    return {"points": points, "placed": placed, "target": target, "narrow": narrow}
