from pathlib import Path

import pytest
from shapely import Point, Polygon, box

import calc

CSV = (Path(__file__).parent.parent / "data" / "plants.csv").read_text(encoding="utf-8-sig")
SQUARE = box(0, 0, 10, 10)


def test_versions_come_from_the_libraries():
    v = calc.versions()
    assert set(v) == {"python", "shapely", "numpy", "pandas"}
    assert v["shapely"] == "2.1.2"


def test_plants_table():
    p = calc.load_plants(CSV)
    assert len(p) == 25
    assert p.loc["pistacia-lentiscus", "spacing_m"] == 2
    assert p.loc["salvia-fruticosa", "spacing_m"] == 1.0
    assert p.loc["salvia-fruticosa", "spacing_type"] == "estimate"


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
