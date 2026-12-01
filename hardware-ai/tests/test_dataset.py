import json

import pytest

from hardware_ai.dataset import DATA, MANIFEST, DatasetError, parse_document, transform, verify


@pytest.fixture
def raw():
    return (DATA / MANIFEST["filename"]).read_bytes()


def test_reviewed_snapshot(raw):
    _, rows, report = verify(raw)
    assert report["source_count"] == report["accepted_count"] == len(rows) == 126
    assert report["rejected_count"] == 0
    assert {key: value["accepted"] for key, value in report["categories"].items()} == MANIFEST["category_counts"]
    assert not report["duplicate_ids"]
    assert len(report["generic_gpu_ids"]) == 4
    assert report["categories"]["gpu"]["null_fields"] == {"length_mm": 4, "psu_min_w": 7}
    assert report["categories"]["motherboard"]["missing_fields"]["source"] == 1
    assert report == json.loads((DATA / "quality-report.json").read_text(encoding="utf-8"))


def test_unapproved_version_and_same_version_byte_changes_are_rejected(raw):
    changed = raw.replace(b'"2.3.0"', b'"2.4.0"', 1)
    with pytest.raises(DatasetError, match="Unexpected dataset version"):
        verify(changed)
    with pytest.raises(DatasetError, match="Unreviewed source checksum"):
        verify(raw + b"\n")


def test_shape_and_unknown_nested_fields_stop_processing(raw):
    doc = parse_document(raw)
    del doc["cpu"]
    with pytest.raises(DatasetError, match="Unexpected top-level"):
        parse_document(json.dumps(doc).encode())
    doc = parse_document(raw)
    doc["gpu"][0]["length_identity"]["new_field"] = "unexpected"
    with pytest.raises(DatasetError, match="Unexpected record fields"):
        transform(doc)


@pytest.mark.parametrize(("category", "field", "value"), [
    ("cpu", "cores", "eight"), ("gpu", "length_mm", -1), ("motherboard", "ram_slots", True),
    ("ram", "speed_mtps", 0), ("storage", "capacity_gb", "1 TB"), ("psu", "wattage_w", 0),
    ("case", "supports_form_factors", "ATX"),
])
def test_invalid_category_specs_are_reported(raw, category, field, value):
    doc = parse_document(raw)
    doc[category][0][field] = value
    _, report = transform(doc)
    assert report["accepted_count"] == 125
    rejection, = report["rejections"]
    assert rejection["category"] == category
    assert rejection["row"] == 1
    assert tuple(rejection["errors"][0]["loc"]) == (field,)


def test_duplicate_ids_and_bad_identity_are_accounted_for(raw):
    doc = parse_document(raw)
    duplicate_id = doc["cpu"][0]["id"]
    doc["gpu"][0]["id"] = duplicate_id
    doc["ram"][0]["id"] = "bad id!"
    _, report = transform(doc)
    assert report["accepted_count"] == 123
    assert report["rejected_count"] == 3
    assert report["duplicate_ids"] == [duplicate_id]


def test_normalization_keeps_raw_values_and_unknowns(raw):
    doc = parse_document(raw)
    doc["cpu"][0]["socket"] = " am-5 "
    doc["cpu"][0]["ram_type"] = "ddr-5"
    del doc["cpu"][0]["tdp_w"]
    doc["gpu"][0]["length_mm"] = None
    rows, report = transform(doc)
    cpu = rows[0]
    assert cpu["original_record"]["socket"] == " am-5 "
    assert cpu["specifications"]["socket"] == "AM5"
    assert cpu["specifications"]["ram_type"] == "DDR5"
    assert cpu["specifications"]["tdp_w"] is None
    assert report["categories"]["cpu"]["missing_fields"]["tdp_w"] == 1
    family = next(row for row in rows if row["generic_gpu_family"])
    assert family["specifications"]["length_mm"] is None

