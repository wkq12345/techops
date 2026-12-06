"""Keyword, semantic and hybrid retrieval for technical documents."""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl
from sqlalchemy import text

from .embeddings import MODEL_ID, MODEL_REVISION, vector_literal


class DocumentQuery(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    question: str = Field(min_length=3, max_length=600)
    mode: Literal["keyword", "semantic", "hybrid"] = "hybrid"
    limit: int = Field(default=6, ge=1, le=12)
    manufacturer: str | None = Field(default=None, min_length=1, max_length=80)
    category: Literal["cpu", "gpu", "motherboard", "ram", "storage", "psu", "case"] | None = None
    source_key: str | None = Field(default=None, min_length=1, max_length=80)
    publisher: str | None = Field(default=None, min_length=1, max_length=80)
    version: str | None = Field(default=None, min_length=1, max_length=40)
    hardware_id: int | None = Field(default=None, gt=0)


class Evidence(BaseModel):
    id: int
    source_key: str
    title: str
    publisher: str
    url: HttpUrl
    version: str
    heading: str
    page: int | None
    content: str
    related_hardware: list[dict]
    score: float


SQL = """
WITH matched AS (
  SELECT d.*, jsonb_agg(jsonb_build_object('id', p.id, 'name', p.model, 'manufacturer', p.vendor)
                       ORDER BY p.id) AS related_hardware
  FROM hardware_documents d
  JOIN hardware_document_parts l ON l.document_id=d.id
  JOIN hardware_catalogue p ON p.id=l.hardware_catalogue_id
  WHERE (cast(:source_key AS text) IS NULL OR d.source_key=:source_key)
    AND (cast(:publisher AS text) IS NULL OR lower(d.publisher)=lower(:publisher))
    AND (cast(:version AS text) IS NULL OR d.version=:version)
    AND d.id = (SELECT max(latest.id) FROM hardware_documents latest
                WHERE latest.source_key=d.source_key
                AND (cast(:version AS text) IS NULL OR latest.version=:version))
    AND (cast(:manufacturer AS text) IS NULL OR lower(p.vendor)=lower(:manufacturer))
    AND (cast(:category AS text) IS NULL OR p.category=:category)
    AND (cast(:hardware_id AS bigint) IS NULL OR p.id=:hardware_id)
  GROUP BY d.id
), scored AS (
  SELECT c.id, d.source_key, d.title, d.publisher, d.source_url AS url, d.version,
         c.heading, c.page, c.content, d.related_hardware, c.content_checksum,
         ts_rank_cd(c.search_terms, q.terms) AS lexical,
         1 - (e.embedding <=> cast(:vector AS vector)) AS cosine
  FROM matched d
  JOIN hardware_document_chunks c ON c.document_id=d.id
  LEFT JOIN hardware_document_embeddings e
    ON e.chunk_id=c.id AND e.model_id=:model AND e.model_revision=:revision
  CROSS JOIN (SELECT websearch_to_tsquery('english', :words) AS terms) q
)
SELECT id, source_key, title, publisher, url, version, heading, page, content,
       related_hardware, content_checksum, lexical, cosine
FROM scored
WHERE lexical > 0 OR cosine >= :threshold
"""


def keyword_query(question):
    import re

    stop = {"what", "which", "how", "is", "the", "does", "have", "can", "and", "with", "for", "use",
            "its", "of", "a", "to", "on", "in", "it", "do", "or", "tell", "me", "about", "are", "by",
            "any", "list", "get", "would", "be", "than", "between", "per", "spec", "specification"}
    terms = dict.fromkeys(word for word in re.findall(r"[^\W_]+", question.lower()) if word not in stop)
    return " OR ".join(list(terms)[:40])


def retrieve_documents(engine, query: DocumentQuery, encoder, threshold=0.40):
    vector = None if query.mode == "keyword" else vector_literal(encoder.encode([query.question])[0])
    with engine.connect() as conn:
        conn.execute(text("SET LOCAL statement_timeout = '3s'"))
        rows = conn.execute(text(SQL), {
            **query.model_dump(), "words": keyword_query(query.question), "vector": vector,
            "model": MODEL_ID, "revision": MODEL_REVISION, "threshold": threshold,
        }).mappings().all()
    lexical = sorted((row for row in rows if row["lexical"] > 0), key=lambda row: (-row["lexical"], row["id"]))
    semantic = sorted((row for row in rows if row["cosine"] is not None and row["cosine"] >= threshold),
                      key=lambda row: (-row["cosine"], row["id"]))
    if query.mode == "hybrid":
        scores = {}
        for ranking in [lexical, semantic]:
            for rank, row in enumerate(ranking[:40], 1):
                scores[row["id"]] = scores.get(row["id"], 0) + 1 / (12 + rank)
        ranked = sorted((row for row in rows if row["id"] in scores), key=lambda row: (-scores[row["id"]], row["id"]))
    else:
        ranked = lexical if query.mode == "keyword" else semantic
        key = "lexical" if query.mode == "keyword" else "cosine"
        scores = {row["id"]: row[key] for row in ranked}
    selected = {}
    for row in ranked:
        if row["content_checksum"] not in selected:
            selected[row["content_checksum"]] = Evidence(**row, score=scores[row["id"]])
        if len(selected) == query.limit:
            break
    return list(selected.values())
