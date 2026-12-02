"""PostgreSQL lexical and exact-vector retrieval for the hardware catalogue."""
from collections import defaultdict
import json
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy import text

from .embeddings import CATEGORY_LABELS, FIELDS, MODEL_ID, MODEL_REVISION, search_text, vector_literal

Mode = Literal["keyword", "semantic", "hybrid"]
Category = Literal["cpu", "gpu", "motherboard", "ram", "storage", "psu", "case"]
SearchTerm = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
NUMBER_FIELDS = {
    "cores", "threads", "boost_ghz", "tdp_w", "vram_gb", "tgp_w", "length_mm", "ram_slots",
    "ram_max_gb", "m2_slots", "capacity_gb", "speed_mtps", "cas_latency", "read_mb_per_second",
    "write_mb_per_second", "rated_endurance_tbw", "wattage_w", "pcie_5_connectors",
    "max_gpu_length_mm", "max_cpu_cooler_mm",
}
STOPWORDS = set("a an and are at by can find for from give how i in is me of on or show the to with".split())


class SpecRange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    field: str
    minimum: Annotated[float, Field(ge=0, allow_inf_nan=False)] | None = None
    maximum: Annotated[float, Field(ge=0, allow_inf_nan=False)] | None = None

    @model_validator(mode="after")
    def validate_bounds(self):
        if self.field not in NUMBER_FIELDS or (self.minimum is None and self.maximum is None):
            raise ValueError("Choose a supported numeric specification and at least one bound.")
        if self.minimum is not None and self.maximum is not None and self.minimum > self.maximum:
            raise ValueError("Minimum must not exceed maximum.")
        return self


class SearchFilters(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    category: Category | None = None
    manufacturer: Annotated[str, Field(min_length=1, max_length=80)] | None = None
    socket: Annotated[str, Field(min_length=1, max_length=32)] | None = None
    memory_type: Annotated[str, Field(min_length=1, max_length=32)] | None = None
    source_key: Annotated[str, Field(min_length=1, max_length=80)] | None = None
    source_version: Annotated[str, Field(min_length=1, max_length=40)] | None = None
    specs: list[SpecRange] = Field(default_factory=list, max_length=8)


class SearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: SearchTerm
    mode: Mode = "hybrid"
    limit: int = Field(default=20, ge=1, le=50)
    filters: SearchFilters = Field(default_factory=SearchFilters)
    # Only the authenticated Laravel caller supplies eligibility and SKU matches.
    eligible_ids: list[Annotated[int, Field(gt=0)]] | None = Field(default=None, max_length=100_000)
    exact_ids: list[Annotated[int, Field(gt=0)]] = Field(default_factory=list, max_length=10_000)


class SearchResult(BaseModel):
    hardware_catalogue_id: int
    external_id: str
    linked_product_id: int | None
    name: str
    manufacturer: str
    category: Category
    specifications: dict
    generic_gpu_family: bool
    score: float
    exact_match: bool
    mode: Mode
    source: dict


def identity(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", value.lower())


def keyword_terms(query: str) -> str:
    tokens = dict.fromkeys(token for token in re.findall(r"[a-z0-9]+", query.lower()) if token not in STOPWORDS)
    return " | ".join(tokens)


def rank_fusion(lexical: list[int], vector: list[int], k: int = 60) -> dict[int, float]:
    scores = defaultdict(float)
    for ranking in (lexical, vector):
        for rank, key in enumerate(ranking, 1):
            scores[key] += 1 / (k + rank)
    return dict(scores)


def candidate_query(request: SearchRequest, vector: str | None, *, model_phrases=True):
    filters = request.filters
    predicates = []
    params = {
        "exact": identity(request.query), "phrase": " " + " ".join(re.findall(r"[a-z0-9]+", request.query.lower())) + " ", "terms": keyword_terms(request.query) if request.mode != "semantic" else "",
        "query_vector": vector, "model": MODEL_ID, "revision": MODEL_REVISION,
        "eligible_ids": request.eligible_ids, "exact_ids": request.exact_ids,
        "text_fields": list(FIELDS), "category_labels": json.dumps(CATEGORY_LABELS),
    }
    if request.eligible_ids is not None:
        predicates.append("c.id = ANY(CAST(:eligible_ids AS bigint[]))")
    for field, expression in (
        ("category", "c.category"), ("manufacturer", "lower(c.vendor)"),
        ("source_key", "s.source_key"), ("source_version", "s.version"),
        ("socket", "c.specifications->>'socket'"), ("memory_type", "c.specifications->>'ram_type'"),
    ):
        value = getattr(filters, field)
        if value is not None:
            predicates.append(f"({expression}) = :{field}")
            params[field] = value if field == "category" else value.lower() if field == "manufacturer" else identity(value).upper() if field in {"socket", "memory_type"} else value
    for index, spec in enumerate(filters.specs):
        field_param = f"field_{index}"
        params[field_param] = spec.field
        value = f"CASE WHEN jsonb_typeof(c.specifications -> :{field_param}) = 'number' THEN CAST(c.specifications ->> :{field_param} AS numeric) END"
        for bound, operator in (("minimum", ">="), ("maximum", "<=")):
            amount = getattr(spec, bound)
            if amount is not None:
                name = f"{bound}_{index}"
                params[name] = amount
                predicates.append(f"({value}) {operator} :{name}")
    where = " AND ".join(predicates) if predicates else "true"
    vector_score = """CASE WHEN e.model_id = :model AND e.model_revision = :revision
        THEN 1 - (e.embedding <=> CAST(:query_vector AS vector)) END""" if vector is not None else "NULL"
    phrase_match = """
        OR (c.model ~ '[0-9]' AND c.model ~ '[A-Za-z]'
            AND length(c.model) >= 5
            AND strpos(:phrase, ' ' || trim(regexp_replace(lower(c.model), '[^a-z0-9]+', ' ', 'g')) || ' ') > 0)
    """ if model_phrases else ""
    # Only bound values contain client inputs. The clauses above select known fields
    # and fixed operators. A read-only transaction keeps all ranking inputs coherent.
    return text(f"""
        WITH eligible AS MATERIALIZED (
            SELECT c.*, s.version, s.source_key, s.source_url, s.license,
                   (SELECT min(m.product_id) FROM product_hardware_mappings m
                    WHERE m.hardware_catalogue_id = c.id) AS linked_product_id
            FROM hardware_catalogue c JOIN hardware_data_sources s ON s.id = c.hardware_data_source_id
            WHERE {where}
        )
        SELECT c.id, c.external_id, c.model, c.vendor, c.category, c.specifications,
               c.generic_gpu_family, c.linked_product_id, c.version, c.source_key, c.source_url, c.license,
               (
                   c.id = ANY(CAST(:exact_ids AS bigint[])) OR
                   (:exact <> '' AND :exact = ANY(ARRAY[
                       regexp_replace(lower(c.external_id), '[^a-z0-9]', '', 'g'),
                       regexp_replace(lower(c.model), '[^a-z0-9]', '', 'g'),
                       regexp_replace(lower(c.vendor || ' ' || c.model), '[^a-z0-9]', '', 'g'),
                       regexp_replace(lower(coalesce(c.specifications->'length_identity'->>'part_number','')), '[^a-z0-9]', '', 'g')
                   ]))
                   {phrase_match}
               ) AS exact_match,
               CASE WHEN :terms <> '' THEN ts_rank(
                   setweight(to_tsvector('simple', c.model || ' ' || c.vendor || ' ' || c.external_id),'A') ||
                   setweight(to_tsvector('simple', (CAST(:category_labels AS jsonb)->>c.category) || ' ' ||
                       coalesce((SELECT string_agg(replace(f.key,'_',' ') || ' ' || f.value,' ')
                           FROM jsonb_each_text(c.specifications) f
                           WHERE f.key = ANY(CAST(:text_fields AS text[]))),'') ),'B'),
                   to_tsquery('simple', :terms)) ELSE 0 END AS lexical_score,
               {vector_score} AS vector_score,
               e.search_text AS embedded_text
        FROM eligible c
        LEFT JOIN hardware_embeddings e ON e.hardware_catalogue_id = c.id
    """), params


def retrieve(engine, request: SearchRequest, encoder, *, model_phrases=True) -> list[SearchResult]:
    vector = vector_literal(encoder.encode([request.query])[0]) if request.mode != "keyword" else None
    statement, params = candidate_query(request, vector, model_phrases=model_phrases)
    with engine.begin() as connection:
        connection.execute(text("SET TRANSACTION READ ONLY"))
        connection.execute(text("SET LOCAL statement_timeout = '3000ms'"))
        rows = connection.execute(statement, params).mappings().all()
    exact = {row["id"] for row in rows if row["exact_match"]}
    lexical = {row["id"]: float(row["lexical_score"]) for row in rows if row["lexical_score"] > 0}
    semantic = {
        row["id"]: float(row["vector_score"]) for row in rows
        if row["vector_score"] is not None and row["vector_score"] >= 0.30
        and row["embedded_text"] == search_text(row)
    }
    def sorted_ids(scores):
        return sorted(scores, key=lambda row_id: (-scores[row_id], row_id))

    if request.mode == "keyword":
        scores = lexical
    elif request.mode == "semantic":
        scores = semantic
    else:
        scores = rank_fusion(sorted_ids(lexical), sorted_ids(semantic))
    ranked = sorted((row for row in rows if row["id"] in scores or row["id"] in exact),
                    key=lambda row: (row["id"] not in exact, -scores.get(row["id"], 0), row["id"]))
    return [
        SearchResult(hardware_catalogue_id=row["id"], external_id=row["external_id"],
                     linked_product_id=row["linked_product_id"], name=row["model"], manufacturer=row["vendor"],
                     category=row["category"], specifications=row["specifications"],
                     generic_gpu_family=row["generic_gpu_family"], score=scores.get(row["id"], 0),
                     exact_match=row["exact_match"], mode=request.mode,
                     source={key: row[key] for key in ("source_key", "version", "source_url", "license")})
        for row in ranked[:request.limit]
    ]

