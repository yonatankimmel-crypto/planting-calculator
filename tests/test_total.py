import json
from pathlib import Path

import calc

CSV = (Path(__file__).parent.parent / "data" / "plants.csv").read_text(encoding="utf-8-sig")


def test_total_counts_every_plant_on_the_plan():
    zone = {"id": 1, "name": "", "layer": "shrub", "points": [[0, 0], [100, 0], [100, 100], [0, 100]],
            "mix": [{"plant": "pistacia-lentiscus", "percent": 100, "spacing": 2}]}
    project = {"scale": {"p1": [0, 0], "p2": [100, 0], "metres": 10}, "zones": [zone]}
    result = json.loads(calc.calculate_json(json.dumps(project), CSV))
    assert result["total"] == sum(row["count"] for row in result["totals"]) == 23
