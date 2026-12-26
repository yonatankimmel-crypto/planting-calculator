import calc


def test_versions_come_from_the_libraries():
    v = calc.versions()
    assert set(v) == {"python", "shapely", "numpy", "pandas"}
    assert v["shapely"] == "2.1.2"
