import json
from pathlib import Path

import pytest
from shapely import LineString, Point, Polygon, affinity, box

import calc

CSV = (Path(__file__).parent.parent / "data" / "plants.csv").read_text(encoding="utf-8-sig")
SQUARE = box(0, 0, 10, 10)


def test_versions_come_from_the_libraries():
    v = calc.versions()
    assert set(v) == {"python", "shapely", "numpy", "pandas"}
    assert v["shapely"] == "2.1.2"


def test_plants_table():
    p = calc.load_plants(CSV)
    assert len(p) == 169
    assert (p["spacing_m"] == p["width_m"]).all()
    assert p.loc["pistacia-lentiscus", "spacing_m"] == 3
    assert p.loc["pistacia-lentiscus", "source_spacing_m"] == 2


def test_every_plant_group_has_examples():
    counts = calc.load_plants(CSV)["group"].value_counts()
    assert len(counts) == 12 and counts.min() >= 3


def test_row_without_source_is_rejected():
    head, row = CSV.splitlines()[:2]
    cells = row.split(",")
    cells[11] = ""
    with pytest.raises(ValueError):
        calc.load_plants(head + "\n" + ",".join(cells))


def test_square_holds_23_plants_at_2m():
    r = calc.place(SQUARE, [("a", 100, 2)])
    assert r["placed"] == {"a": 23} and r["target"] == {"a": 29}
    assert r["narrow"] is False


def test_equal_mix_is_shared_equally():
    r = calc.place(SQUARE, [("a", 50, 2), ("b", 50, 2)])
    assert r["placed"] == {"a": 12, "b": 11}


def test_mix_keeps_shares_and_distances():
    ell = Polygon([(0, 0), (20, 0), (20, 6), (8, 6), (8, 15), (0, 15)])
    spacing = {"a": 2, "b": 1}
    r = calc.place(ell, [("a", 50, 2), ("b", 50, 1)])
    cover = {k: r["placed"][k] * spacing[k] ** 2 for k in spacing}
    assert cover["a"] / sum(cover.values()) == pytest.approx(0.5, abs=0.05)
    pts = r["points"]
    for i, (p, x, y) in enumerate(pts):
        assert ell.covers(Point(x, y))
        for q, u, v in pts[i + 1:]:
            assert Point(x, y).distance(Point(u, v)) >= (spacing[p] + spacing[q]) / 2 - 1e-6


def test_narrow_strip_still_gets_plants_and_a_warning():
    r = calc.place(box(0, 0, 10, 0.5), [("a", 100, 2)])
    assert r["placed"]["a"] == 5 and r["narrow"] is True


def test_huge_area_is_refused():
    with pytest.raises(ValueError, match="קנה המידה"):
        calc.place(box(0, 0, 5000, 5000), [("a", 100, 1)])


def zone(id, pts, plant="pistacia-lentiscus", layer="shrub", **mix):
    return {"id": id, "name": id, "layer": layer, "points": pts,
            "mix": [{"plant": plant, "percent": 100, "spacing": 2, **mix}]}


def sq(x0, x1):
    return [[x0, 0], [x1, 0], [x1, 100], [x0, 100]]


def run(*zones, metres=10):
    project = {"scale": {"p1": [0, 0], "p2": [100, 0], "metres": metres}, "zones": list(zones)}
    return json.loads(calc.calculate_json(json.dumps(project), CSV))


def test_scale_and_count():
    z = run(zone("a", sq(0, 100)))["zones"][0]
    assert z["area_m2"] == 100 and z["rows"][0]["placed"] == 23
    assert max(p["x"] for p in z["points"]) <= 90.001   # pixels, half a spacing from the edge


def test_newer_zone_cuts_older_in_same_layer():
    old, new = run(zone("old", sq(0, 100)), zone("new", sq(50, 150)))["zones"]
    assert (old["area_m2"], new["area_m2"]) == (50, 100)
    assert (old["rows"][0]["placed"], new["rows"][0]["placed"]) == (10, 23)


def test_different_layers_overlap():
    r = run(zone("a", sq(0, 100)), zone("b", sq(0, 100), "rosmarinus-prostrate", "groundcover"))
    assert [z["area_m2"] for z in r["zones"]] == [100, 100]


def test_bad_zone_reports_error_and_does_not_cut_others():
    bow = [[0, 0], [100, 100], [100, 0], [0, 100]]
    good, bad = run(zone("good", sq(0, 100)), zone("bad", bow))["zones"]
    assert good["area_m2"] == 100 and good["error"] is None
    assert "חוצים" in bad["error"] and bad["points"] == []


def test_fully_covered_zone():
    old, _ = run(zone("old", sq(0, 100)), zone("new", sq(0, 100)))["zones"]
    assert old["area_m2"] == 0 and "מכוסה" in old["error"]


def test_percentages_layer_and_spacing_are_checked():
    assert "100" in run(zone("a", sq(0, 100), percent=80))["zones"][0]["error"]
    assert "שכבה" in run(zone("a", sq(0, 100), layer="tree"))["zones"][0]["error"]
    assert "מרווח" in run(zone("a", sq(0, 100), spacing=0))["zones"][0]["error"]


def test_edited_spacing_is_marked():
    row = run(zone("a", sq(0, 100), spacing=1))["zones"][0]["rows"][0]
    assert row["spacing_type"] == "edited" and row["placed"] == 105


def test_scale_must_be_positive():
    with pytest.raises(ValueError, match="קנה מידה"):
        run(zone("a", sq(0, 100)), metres=0)


def test_csv_opens_in_excel_with_hebrew_totals():
    r = run(zone("a", sq(0, 100)), zone("b", sq(200, 300)))
    assert r["totals"][0]["count"] == 46
    text = calc.quantities_csv(json.dumps(r))
    assert text.startswith("\ufeffשם עברי,שם לטיני,כמות")
    assert "אלת המסטיק,Pistacia lentiscus,46" in text


def test_plants_json_list():
    items = json.loads(calc.plants_json(CSV))
    by_id = {p["id"]: p for p in items}
    assert len(items) == 169
    lentisk = by_id["pistacia-lentiscus"]
    assert lentisk["name_he"] == "אלת המסטיק"
    assert lentisk["spacing_m"] == 3.0 and lentisk["water_l_m2_year"] == 0
    sage = by_id["salvia-fruticosa"]
    assert sage["spacing_type"] == "width" and sage["spacing_m"] == 1.0
    assert by_id["gleditsia"]["water_l_m2_year"] is None


def test_same_plant_twice_in_a_zone_is_an_error():
    z = zone("a", sq(0, 100), percent=50)
    z["mix"] *= 2
    result = run(z)["zones"][0]
    assert "פעמיים" in result["error"] and result["points"] == [] and result["rows"] == []


def test_other_bad_zones_report_errors_and_totals_stay_empty():
    r = run(zone("line", [[0, 0], [100, 0]]),
            zone("plant", sq(0, 100), "no-such-plant"),
            zone("layer", sq(0, 100), layer="roof"),
            zone("zero", sq(0, 100), percent=0))
    assert all(z["error"] and z["points"] == [] and z["rows"] == [] for z in r["zones"])
    assert r["totals"] == []
    assert calc.quantities_csv(json.dumps(r)).strip() == "\ufeffשם עברי,שם לטיני,כמות"


def test_zone_with_wrong_mix_still_cuts():
    old, new = run(zone("old", sq(0, 100)), zone("new", sq(50, 150), percent=80))["zones"]
    assert old["area_m2"] == 50 and new["area_m2"] == 100 and new["error"]


def test_tiny_spacing_with_a_small_share_is_refused():
    with pytest.raises(ValueError, match="המרווחים"):
        calc.place(box(0, 0, 20, 20), [("a", 99, 2), ("b", 1, 0.05)])


@pytest.mark.parametrize("spacing", [1e-200, 0.01])
def test_spacing_close_to_zero_is_an_error_on_the_zone(spacing):
    square = [[0, 0], [100, 0], [100, 100], [0, 100]]
    project = {"scale": {"p1": [0, 0], "p2": [100, 0], "metres": 10}, "zones": [
        {"id": 1, "name": "", "layer": "shrub", "points": square,
         "mix": [{"plant": "pistacia-lentiscus", "percent": 100, "spacing": spacing}]}]}
    zone = json.loads(calc.calculate_json(json.dumps(project), CSV))["zones"][0]
    assert "מרווח" in zone["error"]
    assert zone["points"] == []


def test_a_wide_corner_does_not_empty_the_narrow_rest():
    # 20 m long and mostly narrower than the 6 m spacing, with one corner just wide enough
    area = Polygon([(0, 0), (20, 1), (20, 5.67), (10, 6), (0, 6.33)])
    r = calc.place(area, [("tree", 100, 6)])
    assert r["placed"]["tree"] >= 3
    assert r["narrow"]


def test_a_narrow_arm_is_planted_too():
    area = box(0, 0, 10, 10).union(box(10, 4, 30, 5.5))
    r = calc.place(area, [("a", 100, 2)])
    arm = [x for _, x, _ in r["points"] if x > 11]
    assert len(arm) >= 8
    assert r["narrow"]
    assert min(area.exterior.distance(Point(x, y)) for _, x, y in r["points"] if x < 9) > 0.99


def test_corners_do_not_count_as_narrow():
    assert not calc.place(SQUARE, [("a", 100, 2)])["narrow"]
    assert not calc.place(Polygon([(0, 0), (20, 0), (0, 12)]), [("a", 100, 1)])["narrow"]


@pytest.mark.parametrize("depth", [6.1, 7, 9])
def test_a_tilted_area_holds_as_many_as_a_straight_one(depth):
    area = box(0, 0, 20, depth)
    straight = calc.place(area, [("tree", 100, 6)])["placed"]["tree"]
    tilted = calc.place(affinity.rotate(area, 30), [("tree", 100, 6)])["placed"]["tree"]
    assert tilted >= straight


def test_a_bent_strip_is_planted_along_its_length():
    line = [(0, 0), (10, 0.7), (19, -1.3), (26, -4)]
    strip = Polygon(line + [(x, y - 2.2) for x, y in reversed(line)])
    assert calc.place(strip, [("a", 100, 2)])["placed"]["a"] >= 11


def test_a_zone_split_in_two_is_planted_on_both_sides():
    split = box(0, 0, 30, 2.2).union(box(0, 5.3, 30, 7.4))
    points = calc.place(split, [("a", 100, 2)])["points"]
    assert sum(y < 3 for _, _, y in points) >= 13
    assert sum(y > 5 for _, _, y in points) >= 13


def test_a_ring_is_planted_all_around():
    ring = Point(0, 0).buffer(8).difference(Point(0, 0).buffer(5.8))
    r = calc.place(ring, [("a", 100, 2)])
    assert r["placed"]["a"] >= 15


def test_far_fewer_than_the_target_gives_a_warning():
    r = calc.place(box(0, 0, 20, 9), [("tree", 100, 6)])
    assert r["target"]["tree"] == 6 and r["placed"]["tree"] == 3
    assert r["few"]


def test_a_plant_does_not_fill_the_place_of_another():
    r = calc.place(box(0, 0, 30, 3), [("big", 95, 2), ("small", 5, 1)])
    assert r["placed"]["small"] <= r["target"]["small"]
    assert r["placed"]["big"] >= 13


def test_a_narrow_mixed_hedge_is_filled_evenly():
    r = calc.place(box(0, 0, 20, 1), [("a", 50, 2), ("b", 50, 2)])
    assert sum(r["placed"].values()) >= 9
    assert abs(r["placed"]["a"] - r["placed"]["b"]) <= 1


def test_a_long_diagonal_strip_is_not_too_big():
    strip = affinity.rotate(box(0, 0, 115, 3), 45)
    assert sum(calc.place(strip, [("a", 50, 1), ("b", 50, 1)])["placed"].values()) > 200


def test_a_zone_without_plants_still_cuts_and_has_no_error():
    square = [[0, 0], [100, 0], [100, 100], [0, 100]]
    half = [[50, 0], [100, 0], [100, 100], [50, 100]]
    project = {"scale": {"p1": [0, 0], "p2": [100, 0], "metres": 10}, "zones": [
        {"id": 1, "name": "", "layer": "shrub", "points": square,
         "mix": [{"plant": "pistacia-lentiscus", "percent": 100, "spacing": 2}]},
        {"id": 2, "name": "", "layer": "shrub", "points": half, "mix": []}]}
    old, new = json.loads(calc.calculate_json(json.dumps(project), CSV))["zones"]
    assert old["area_m2"] == 50
    assert new["area_m2"] == 50 and new["error"] is None and new["points"] == []


def test_a_long_bent_strip_with_many_plants_is_filled():
    line = LineString([(i * 10.8, (i % 2) * 5.16) for i in range(24)])
    r = calc.place(line.buffer(0.275, cap_style="flat", join_style="mitre"), [("a", 100, 0.5)])
    assert r["target"]["a"] > 500
    assert not r["few"]


def test_a_roomy_square_has_no_warning():
    r = calc.place(SQUARE, [("a", 100, 2)])
    assert not r["narrow"] and not r["few"]


def test_the_name_of_a_bent_zone_is_inside_it():
    bent = [[0, 0], [20, 0], [20, 2], [2, 2], [2, 13], [0, 13]]
    x, y = json.loads(calc.name_spot(json.dumps(bent)))
    assert Polygon(bent).buffer(-0.9).contains(Point(x, y))


def test_the_name_of_a_simple_zone_is_in_its_centre():
    assert json.loads(calc.name_spot("[[0, 0], [10, 0], [10, 4], [0, 4]]")) == [5, 2]


def test_crossing_lines_have_no_name_spot():
    assert json.loads(calc.name_spot("[[0, 0], [10, 10], [10, 0], [0, 10]]")) is None
