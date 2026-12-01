"""Local document ingestion and retrieval against the Laravel-owned knowledge schema."""
import argparse
from dataclasses import dataclass
from datetime import date
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, HttpUrl
from sqlalchemy import text

from .dataset import SOURCE_KEY
from .embeddings import CpuEncoder, MODEL_ID, MODEL_REVISION, checksum, vector_literal
from .store import database_engine


class Section(BaseModel):
    heading: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=60_000)
    page: int | None = Field(default=None, gt=0)


class Source(BaseModel):
    key: str = Field(pattern=r"^[a-z0-9-]{1,80}$")
    title: str = Field(min_length=1, max_length=200)
    publisher: str = Field(min_length=1, max_length=100)
    url: HttpUrl
    version: str = Field(min_length=1, max_length=100)
    acquired_on: date
    usage_terms: str = Field(min_length=1, max_length=800)
    parts: list[str] = Field(min_length=1, max_length=30)
    sections: list[Section] = Field(default_factory=list, max_length=200)
    file: str | None = None
    sha256: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    raw_processing_approved: bool = False


@dataclass(frozen=True)
class Chunk:
    heading: str
    content: str
    page: int | None


def clean(value):
    return " ".join(value.split())


def extract(path: Path, snapshot: bytes) -> list[Section]:
    if path.suffix.lower() == ".pdf":
        from pypdf import PdfReader
        reader = PdfReader(BytesIO(snapshot), strict=True)
        if reader.is_encrypted or len(reader.pages) > 150:
            raise ValueError("Encrypted PDF or PDF page limit exceeded.")
        sections = [Section(heading=f"Page {i}", page=i, content=content)
                    for i, page in enumerate(reader.pages, 1)
                    if (content := clean(page.extract_text() or ""))]
        if not sections:
            raise ValueError("PDF has no extractable text; check for scanned pages.")
        if len(sections) != len(reader.pages):
            raise ValueError("PDF contains pages without extractable text; review scan or image-only pages.")
        return sections

    if path.suffix.lower() not in (".html", ".htm"):
        raise ValueError("Unsupported format; use PDF or HTML.")

    from bs4 import BeautifulSoup
    soup = BeautifulSoup(snapshot, "html.parser")
    for node in soup.select("script, style, nav, footer, header, aside, noscript, template"):
        node.decompose()
    body = soup.select_one("main, article") or soup.body or soup
    headings = "h1, h2, h3, h4, h5, h6"
    blocks = []
    title, lines = "Overview", []
    for node in body.select(f"{headings}, p, li, tr, dt, dd"):
        if node.name in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            if lines:
                blocks.append(Section(heading=title, content="\n".join(lines)))
            title, lines = clean(node.get_text(" ", strip=True))[:200] or "Overview", []
        elif not node.find_parent(["li", "tr"]):
            value = clean(node.get_text(" ", strip=True))
            if value:
                lines.append(value)
    if lines:
        blocks.append(Section(heading=title, content="\n".join(lines)))
    if not blocks:
        raise ValueError("HTML has no extractable article text.")
    return blocks


def source_content(source: Source, root: Path):
    if source.url.scheme != "https" or source.url.username or source.url.password:
        raise ValueError(f"{source.key}: source URLs must be HTTPS without credentials.")
    if source.file:
        if not source.raw_processing_approved or not source.sha256 or source.sections:
            raise ValueError(f"{source.key}: raw documents require permission and a pinned checksum.")
        path = (root / source.file).resolve()
        if not path.is_relative_to(root.resolve()) or path.stat().st_size > 8_000_000:
            raise ValueError(f"{source.key}: snapshot outside the source directory or above 8 MB.")
        snapshot = path.read_bytes()
        if hashlib.sha256(snapshot).hexdigest() != source.sha256:
            raise ValueError(f"{source.key}: source checksum mismatch.")
        return source.sha256, extract(path, snapshot)
    if not source.sections:
        raise ValueError(f"{source.key}: supply reviewed factual notes or an approved snapshot.")
    canonical = json.dumps([section.model_dump() for section in source.sections], sort_keys=True)
    digest = checksum(canonical)
    if source.sha256 != digest:
        raise ValueError(f"{source.key}: factual-note checksum mismatch.")
    return digest, source.sections


def chunk_sections(sections, tokenizer, size=180, overlap=24):
    if not 24 <= size <= 220 or not 0 <= overlap < size // 2:
        raise ValueError("Invalid chunk size or overlap.")
    seen = set()
    for section in sections:
        heading = clean(section.heading)
        content = clean(section.content)
        offsets = tokenizer(content, add_special_tokens=False, truncation=False, return_offsets_mapping=True)["offset_mapping"]
        for start in range(0, len(offsets), size - overlap):
            end = min(start + size, len(offsets))
            if end < len(offsets):
                boundary = next((i for i in range(end, max(start + size * 3 // 4, start + overlap), -1)
                                 if content[offsets[i - 1][1] - 1] in ".!?"), end)
                # Keep the next window's start covered even when shortening a chunk.
                if boundary >= start + size - overlap:
                    end = boundary
            chunk = clean(content[offsets[start][0]:offsets[end - 1][1]])
            digest = checksum(chunk.casefold())
            if digest not in seen:
                yield Chunk(heading, chunk, section.page)
                seen.add(digest)
            if end == len(offsets):
                break


def ingest(engine, encoder, manifest, size=180, overlap=24):
    if (engine.url.get_backend_name(), engine.url.host, engine.url.database) != ("postgresql", "postgres", "techops_search"):
        raise ValueError("Knowledge ingestion requires the isolated Docker database.")
    sources = [Source.model_validate(item) for item in json.loads(manifest.read_text(encoding="utf-8"))]
    if len({source.key for source in sources}) != len(sources):
        raise ValueError("Duplicate source keys in manifest.")
    tokenizer = encoder.load().tokenizer
    summary = {"documents": 0, "skipped": 0, "chunks": 0, "embeddings": 0, "issues": []}
    for source in sources:
        try:
            digest, sections = source_content(source, manifest.parent)
        except Exception as exc:
            summary["issues"].append({"source": source.key, "error": type(exc).__name__, "detail": str(exc)[:250]})
            continue
        chunks = list(chunk_sections(sections, tokenizer, size, overlap))
        if not chunks:
            summary["issues"].append({"source": source.key, "error": "No usable text"})
            continue
        content_digest = checksum(json.dumps([vars(chunk) for chunk in chunks], sort_keys=True))
        with engine.begin() as conn:
            conn.execute(text("SELECT pg_advisory_xact_lock(70470385)"))
            ids = conn.execute(text("""
                SELECT c.id, c.external_id FROM hardware_catalogue c
                JOIN hardware_data_sources s ON s.id = c.hardware_data_source_id
                WHERE s.source_key = :source AND c.external_id = ANY(:parts)
            """), {"source": SOURCE_KEY, "parts": source.parts}).all()
            if {row.external_id for row in ids} != set(source.parts):
                summary["issues"].append({"source": source.key, "error": "Unknown catalogue identifier"})
                continue
            existing = conn.execute(text("""
                SELECT id, content_checksum FROM hardware_documents
                WHERE source_key=:key AND version=:version AND source_checksum=:digest
            """), {"key": source.key, "version": source.version, "digest": digest}).one_or_none()
            if existing and existing.content_checksum.strip() != content_digest:
                raise ValueError(f"{source.key}: change the document revision before replacing chunk content.")
            if existing:
                summary["skipped"] += 1
                document_id = existing.id
            else:
                document_id = conn.execute(text("""
                    INSERT INTO hardware_documents
                      (source_key,title,publisher,source_url,version,source_checksum,content_checksum,acquired_on,usage_terms)
                    VALUES (:key,:title,:publisher,:url,:version,:digest,:content_digest,:acquired_on,:usage_terms)
                    RETURNING id
                """), {**source.model_dump(), "url": str(source.url), "digest": digest, "content_digest": content_digest}).scalar_one()
                conn.execute(text("""
                    INSERT INTO hardware_document_parts (document_id, hardware_catalogue_id)
                    VALUES (:document, :part)
                """), [{"document": document_id, "part": row.id} for row in ids])
                conn.execute(text("""
                    INSERT INTO hardware_document_chunks (document_id,position,heading,page,content,content_checksum)
                    VALUES (:document,:position,:heading,:page,:content,:digest)
                """), [{"document": document_id, "position": i, **vars(chunk), "digest": checksum(chunk.content.casefold())}
                       for i, chunk in enumerate(chunks, 1)])
                summary["documents"] += 1
                summary["chunks"] += len(chunks)
            pending = conn.execute(text("""
                SELECT c.id, c.content FROM hardware_document_chunks c
                WHERE c.document_id=:document AND NOT EXISTS (
                  SELECT 1 FROM hardware_document_embeddings e WHERE e.chunk_id=c.id AND e.model_id=:model AND e.model_revision=:revision
                ) ORDER BY c.position
            """), {"document": document_id, "model": MODEL_ID, "revision": MODEL_REVISION}).all()
            for offset in range(0, len(pending), 32):
                batch = pending[offset:offset + 32]
                vectors = encoder.encode([row.content for row in batch])
                conn.execute(text("""
                    INSERT INTO hardware_document_embeddings (chunk_id, model_id, model_revision, embedding)
                    VALUES (:id, :model, :revision, CAST(:vector AS vector))
                """), [{"id": row.id, "model": MODEL_ID, "revision": MODEL_REVISION, "vector": vector_literal(vector)}
                       for row, vector in zip(batch, vectors, strict=True)])
                summary["embeddings"] += len(batch)
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--size", type=int, default=180)
    parser.add_argument("--overlap", type=int, default=24)
    args = parser.parse_args()
    result = ingest(database_engine(), CpuEncoder(), args.manifest, args.size, args.overlap)
    print(json.dumps(result, indent=2))
    return int(bool(result["issues"]))


if __name__ == "__main__":
    raise SystemExit(main())
