"""Run this opt-in suite against the local Compose search database only."""
import os

import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url

from hardware_ai.embeddings import CpuEncoder, DIMENSIONS, generate_embeddings
from hardware_ai.search import SearchRequest, retrieve
from hardware_ai.store import database_engine

pytestmark = pytest.mark.skipif(os.getenv("HARDWARE_RUN_PG_INTEGRATION") != "1",
                               reason="requires the isolated Compose search database")


def test_real_model_and_exact_pgvector_search():
    url = make_url(os.environ["HARDWARE_DATABASE_URL"])
    assert (url.host, url.database, url.username) == ("postgres", "techops_search", "techops_search")
    engine = database_engine()
    encoder = CpuEncoder()
    try:
        assert len(encoder.encode(["GPU"])[0]) == DIMENSIONS
        assert encoder.load() is encoder.load()
        assert generate_embeddings(engine, encoder)["skipped"] == 126
        with engine.connect() as conn:
            assert conn.scalar(text("SELECT count(*) FROM hardware_embeddings WHERE vector_dims(embedding) = 384")) == 126
        for mode in ["keyword", "semantic", "hybrid"]:
            result = retrieve(engine, SearchRequest(query="Ryzen 5 9600X", mode=mode), encoder)
            assert result[0].external_id == "cpu-r5-9600x"
            phrased = retrieve(engine, SearchRequest(query="Show me the Ryzen 5 9600X CPU please", mode=mode,
                                                      filters={"source_key": "techfuelhq-pc-builder-parts", "source_version": "2.3.0"}), encoder)
            assert phrased[0].external_id == "cpu-r5-9600x" and phrased[0].exact_match
            assert not retrieve(engine, SearchRequest(query="Ryzen 5 9600X", mode=mode,
                                                       filters={"source_version": "0.0.0"}), encoder)
            assert retrieve(engine, SearchRequest(query="GPU", mode=mode, eligible_ids=[]), encoder) == []
            result = retrieve(engine, SearchRequest(
                query="GPU graphics card", mode=mode, filters={
                    "category": "gpu", "specs": [{"field": "vram_gb", "minimum": 24}]
                }), encoder)
            assert result and all(part.category == "gpu" and part.specifications["vram_gb"] >= 24 for part in result)
    finally:
        engine.dispose()


def test_pipeline_replaces_an_obsolete_revision():
    url = make_url(os.environ["HARDWARE_DATABASE_URL"])
    assert (url.host, url.database, url.username) == ("postgres", "techops_search", "techops_search")
    engine = database_engine()
    encoder = CpuEncoder()
    try:
        with engine.begin() as conn:
            target = conn.execute(text("""
                SELECT hardware_catalogue_id, model_revision FROM hardware_embeddings
                ORDER BY hardware_catalogue_id LIMIT 1
            """)).one()
            conn.execute(text("""
                UPDATE hardware_embeddings SET model_revision = 'isolated-test-revision'
                WHERE hardware_catalogue_id = :id
            """), {"id": target.hardware_catalogue_id})
        try:
            report = generate_embeddings(engine, encoder)
            assert (report["generated"], report["skipped"]) == (1, 125)
            assert generate_embeddings(engine, encoder)["generated"] == 0
        finally:
            with engine.begin() as conn:
                conn.execute(text("""
                    UPDATE hardware_embeddings SET model_revision = :revision
                    WHERE hardware_catalogue_id = :id AND model_revision = 'isolated-test-revision'
                """), {"id": target.hardware_catalogue_id, "revision": target.model_revision})
    finally:
        engine.dispose()

