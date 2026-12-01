import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError

from hardware_ai.api import ImportStatus, PartDetails, PartPage, create_app
from hardware_ai.dataset import DatasetError

TOKEN = "test-only-token-" * 3
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def counts(store):
    with store.engine.connect() as connection:
        return tuple(connection.scalar(select(func.count()).select_from(table))
                     for table in (store.sources, store.catalogue, store.mappings))


def test_transactional_idempotent_import(store, release):
    assert store.import_release(*release)
    assert not store.import_release(*release)
    assert counts(store) == (1, 126, 0)
    doc, rows, report = release
    with pytest.raises(DatasetError, match="different checksum"):
        store.import_release(doc, rows, {**report, "sha256": "0" * 64})


def test_failed_catalogue_insert_rolls_back_source_and_rows(store, release):
    doc, rows, report = release
    with pytest.raises(IntegrityError):
        store.import_release(doc, [rows[0], rows[0]], report)
    assert counts(store) == (0, 0, 0)
    assert store.import_release(*release)


def test_explicit_mapping_leaves_the_business_product_unchanged(store, release):
    with store.engine.begin() as connection:
        connection.execute(text("""
            INSERT INTO products (id, sku, name, cost_price, selling_price)
            VALUES (1, 'M1-TEST', 'Test retail product', 50, 100)
        """))
        before = connection.execute(text("SELECT * FROM products WHERE id = 1")).one()
    store.import_release(*release)
    assert counts(store) == (1, 126, 0)
    assert store.map_product(1, "cpu-r5-9600x")
    assert not store.map_product(1, "cpu-r5-9600x")
    with pytest.raises(DatasetError, match="different hardware mapping"):
        store.map_product(1, "gpu-rtx-5080-fe")
    with pytest.raises(DatasetError, match="board-specific"):
        store.map_product(1, "gpu-rtx-5070")
    with pytest.raises(DatasetError, match="Check the product ID"):
        store.map_product(123456, "cpu-r5-9600x")
    with pytest.raises(DatasetError, match="absent"):
        store.map_product(1, "cpu-missing")
    assert counts(store) == (1, 126, 1)
    with store.engine.connect() as connection:
        assert before == connection.execute(text("SELECT * FROM products WHERE id = 1")).one()


@pytest.mark.parametrize("path", ["/health", "/catalogue", "/catalogue/1", "/imports"])
def test_endpoints_require_the_service_token(store, path):
    with TestClient(create_app(store.engine, TOKEN)) as client:
        assert client.get(path).status_code == 401
        assert client.get(path, headers={"Authorization": "Bearer wrong"}).status_code == 401


def test_health_details_filter_pagination_and_import_status(store, release):
    with TestClient(create_app(store.engine, TOKEN)) as client:
        client.headers.update(AUTH)
        assert client.get("/health").json() == {"status": "ok"}
        assert client.get("/imports").json() == []
        store.import_release(*release)
        status_response = client.get("/imports")
        assert status_response.status_code == 200
        entry, = status_response.json()
        status = ImportStatus.model_validate(entry)
        assert status.quality_report["accepted_count"] == 126
        response = client.get("/catalogue", params={"category": "gpu", "limit": 5, "offset": 4})
        assert response.status_code == 200
        page = PartPage.model_validate(response.json())
        assert len(page.items) == 5 and all(part.category == "gpu" for part in page.items)
        assert (page.limit, page.offset) == (5, 4)
        details = client.get(f"/catalogue/{page.items[0].id}")
        assert details.status_code == 200
        assert PartDetails.model_validate(details.json()).original_record["id"] == page.items[0].external_id
        assert client.get("/catalogue/999999").status_code == 404
        assert client.get("/catalogue?category=unknown").status_code == 422
        assert client.get("/catalogue?limit=101").status_code == 422
        assert client.get("/openapi.json").status_code == 404
        assert client.post("/catalogue", json={}).status_code == 405


def test_service_rejects_missing_or_weak_token(store):
    with pytest.raises(ValueError, match="HARDWARE_API_TOKEN"):
        create_app(store.engine, "")

