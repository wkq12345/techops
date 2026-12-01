"""Validation and normalization for the reviewed TechFuelHQ release."""
from collections import Counter
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
from typing import Annotated, Literal
from urllib.request import Request, urlopen

import pandas as pd
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

DATA = Path(__file__).resolve().parents[1] / "data"
MANIFEST = json.loads((DATA / "manifest.json").read_text(encoding="utf-8"))
CATEGORIES = tuple(MANIFEST["category_counts"])
SOURCE_KEY = "techfuelhq-pc-builder-parts"
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
ExternalId = Annotated[str, StringConstraints(max_length=120, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")]
Positive = Annotated[int, Field(gt=0)]
Nonnegative = Annotated[int, Field(ge=0)]
Measurement = Annotated[float, Field(gt=0, allow_inf_nan=False)]


class DatasetError(ValueError):
    """The source cannot be processed under this milestone's contract."""


class SpecModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class SourceCheck(SpecModel):
    date: str
    fields: list[Text]
    source: str | None = None


class BoardIdentity(SpecModel):
    kind: Literal["family-unspecified", "reference-board", "partner-board"]
    board: Text | None = None
    part_number: Text | None = None
    source: str | None = None


class Part(SpecModel):
    id: ExternalId
    vendor: Text
    model: Text
    use_cases: list[Text] | None = None
    notes: str | None = None
    last_verified: str | None = None
    source: str | None = None
    source_check: SourceCheck | None = None


class Cpu(Part):
    cores: Positive | None = None
    threads: Positive | None = None
    boost_ghz: Measurement | None = None
    tdp_w: Positive | None = None
    socket: Text | None = None
    ram_type: Text | None = None
    supported_chipsets: list[Text] | None = None
    performance_tier: Text | None = None


class Gpu(Part):
    vram_gb: Positive | None = None
    tgp_w: Positive | None = None
    length_mm: Measurement | None = None
    pcie: Text | None = None
    performance_tier: Text | None = None
    length_identity: BoardIdentity | None = None
    psu_min_w: Positive | None = None
    psu_min_vendor: Text | None = None
    psu_min_source: str | None = None
    psu_min_checked: str | None = None
    psu_min_note: str | None = None
    psu_min_note_source: str | None = None


class Motherboard(Part):
    socket: Text | None = None
    chipset: Text | None = None
    form_factor: Text | None = None
    ram_type: Text | None = None
    ram_slots: Positive | None = None
    ram_max_gb: Positive | None = None
    m2_slots: Nonnegative | None = None
    pcie_gen: Text | None = None
    model_identity: str | None = None


class Ram(Part):
    capacity_gb: Positive | None = None
    kit: Text | None = None
    speed_mtps: Positive | None = None
    cas_latency: Positive | None = None
    ram_type: Text | None = None


class Storage(Part):
    capacity_gb: Positive | None = None
    interface: Text | None = None
    form_factor: Text | None = None
    read_mbps: Positive | None = None
    write_mbps: Positive | None = None
    rated_endurance_tbw: Positive | None = None


class Psu(Part):
    wattage_w: Positive | None = None
    efficiency: Text | None = None
    form_factor: Text | None = None
    modular: Text | None = None
    pcie_5_connectors: Nonnegative | None = None


class GpuClearance(SpecModel):
    restricted_mm: Measurement
    restricted_layout: str
    maximum_layout: str
    check: str
    source: str
    installation_source: str | None = None


class Case(Part):
    form_factor: Text | None = None
    supports_form_factors: list[Text] | None = None
    max_gpu_length_mm: Measurement | None = None
    max_cpu_cooler_mm: Positive | None = None
    gpu_clearance: GpuClearance | None = None


SCHEMAS = {
    "cpu": Cpu,
    "gpu": Gpu,
    "motherboard": Motherboard,
    "ram": Ram,
    "storage": Storage,
    "psu": Psu,
    "case": Case,
}
IDENTITY = {"id", "vendor", "model"}
PROVENANCE = {"notes", "last_verified", "source", "source_check"}


def parse_document(raw: bytes) -> dict:
    def unique_keys(pairs):
        values = {}
        for key, value in pairs:
            if key in values:
                raise DatasetError(f"Duplicate JSON key: {key}")
            values[key] = value
        return values

    def reject_constant(value):
        raise DatasetError(f"Invalid JSON number: {value}")

    try:
        doc = json.loads(raw, object_pairs_hook=unique_keys, parse_constant=reject_constant)
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise DatasetError("Source is not valid UTF-encoded JSON.") from exc
    if not isinstance(doc, dict) or not isinstance(doc.get("_meta"), dict):
        raise DatasetError("Expected a dataset object with _meta.")
    meta = doc["_meta"]
    if meta.get("version") != MANIFEST["version"]:
        raise DatasetError(f"Unexpected dataset version {meta.get('version')!r}; expected {MANIFEST['version']}.")
    if meta.get("license") != MANIFEST["license"] or meta.get("license_url") != MANIFEST["license_url"]:
        raise DatasetError("Publisher licence metadata changed.")
    if set(doc) != {*CATEGORIES, "_meta", "performance_tiers"} or not isinstance(doc["performance_tiers"], dict):
        raise DatasetError("Unexpected top-level schema or category keys.")
    if any(not isinstance(doc[key], list) for key in CATEGORIES):
        raise DatasetError("Expected a record array for each category.")
    return doc


def normalized_specs(part: Part) -> dict:
    specs = part.model_dump(mode="json", exclude=IDENTITY | PROVENANCE)
    for key in ("socket", "ram_type", "chipset"):
        if specs.get(key) is not None:
            specs[key] = specs[key].upper().replace(" ", "").replace("-", "")
    if specs.get("supported_chipsets") is not None:
        specs["supported_chipsets"] = [name.upper().strip() for name in specs["supported_chipsets"]]
    # Publisher supplies numeric values in the units named by its fields.
    # Storage throughput is MB/s. The source calls those fields read_mbps/write_mbps.
    for key in ("read_mbps", "write_mbps"):
        if key in specs:
            specs[key.replace("_mbps", "_mb_per_second")] = specs.pop(key)
    return specs


def transform(doc: dict) -> tuple[list[dict], dict]:
    candidates = [(key, index, row) for key in CATEGORIES for index, row in enumerate(doc[key], start=1)]
    ids = Counter(row["id"] for _, _, row in candidates if isinstance(row, dict) and isinstance(row.get("id"), str))
    duplicates = sorted(external_id for external_id, count in ids.items() if count > 1)
    accepted, rejected = [], []
    quality = {}
    for category in CATEGORIES:
        schema = SCHEMAS[category]
        raw_rows = doc[category]
        # Use pandas for per-column profiling while retaining explicit null vs omitted keys.
        frame = pd.DataFrame([row if isinstance(row, dict) else {} for row in raw_rows],
                             columns=list(schema.model_fields), dtype=object)
        unknown = frame.isna().sum().to_dict()
        missing = {key: sum(not isinstance(row, dict) or key not in row for row in raw_rows) for key in unknown}
        quality[category] = {
            "source": len(raw_rows),
            "missing_fields": {key: count for key, count in missing.items() if count},
            "null_fields": {key: int(count) - missing[key] for key, count in unknown.items() if count > missing[key]},
        }

    for category, index, row in candidates:
        external_id = row.get("id") if isinstance(row, dict) else None
        try:
            part = SCHEMAS[category].model_validate(row)
        except ValidationError as exc:
            errors = exc.errors(include_url=False, include_context=False, include_input=False)
            if any(error["type"] == "extra_forbidden" for error in errors):
                raise DatasetError(f"Unexpected record fields in {category} row {index}: {errors}") from exc
            rejected.append({"category": category, "row": index, "external_id": external_id, "errors": errors})
            continue
        if ids[part.id] > 1:
            rejected.append({"category": category, "row": index, "external_id": part.id, "errors": ["duplicate external ID"]})
            continue
        generic = isinstance(part, Gpu) and (
            part.length_identity is None or part.length_identity.kind == "family-unspecified"
        )
        specs = normalized_specs(part)
        if generic:
            specs["length_mm"] = None
        accepted.append({
            "external_id": part.id, "category": category, "vendor": part.vendor,
            "model": part.model, "specifications": specs, "original_record": row, "generic_gpu_family": generic,
        })

    accepted_counts = Counter(row["category"] for row in accepted)
    for category, counts in quality.items():
        counts["accepted"] = accepted_counts[category]
        counts["rejected"] = counts["source"] - counts["accepted"]
    return accepted, {
        "version": MANIFEST["version"],
        "source_count": len(candidates), "accepted_count": len(accepted), "rejected_count": len(rejected),
        "categories": quality, "duplicate_ids": duplicates,
        "generic_gpu_ids": [row["external_id"] for row in accepted if row["generic_gpu_family"]],
        "rejections": rejected,
    }


def verify(raw: bytes) -> tuple[dict, list[dict], dict]:
    doc = parse_document(raw)
    counts = {key: len(doc[key]) for key in CATEGORIES}
    if counts != MANIFEST["category_counts"]:
        raise DatasetError(f"Unexpected category distribution: {counts}.")
    digest = sha256(raw).hexdigest()
    if digest != MANIFEST["sha256"]:
        raise DatasetError(f"Unreviewed source checksum {digest}; inspect the release before importing.")
    rows, report = transform(doc)
    return doc, rows, {**report, "sha256": digest, "acquired_on": MANIFEST["acquired_on"]}


def acquire(output: Path) -> dict:
    """Save a freshly fetched snapshot only if it matches the approved bytes."""
    request = Request(MANIFEST["source_url"], headers={
        "User-Agent": "TechOps-Hardware-Catalogue/1.0",
        "Accept": "application/json",
    })
    with urlopen(request, timeout=20) as response:
        raw = response.read(2_000_001)
    if len(raw) > 2_000_000:
        raise DatasetError("Source exceeds the dataset size limit.")
    _, _, report = verify(raw)
    with output.open("xb") as snapshot:
        snapshot.write(raw)
    return {**report, "verified_on": date.today().isoformat()}

