import math

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from hardware_ai.api import create_app
from hardware_ai.embeddings import DIMENSIONS, checksum, search_text, vector_literal
from hardware_ai.evaluate import metrics
from hardware_ai.search import SearchRequest, candidate_query, keyword_terms, rank_fusion


def test_text_and_checksum_ignore_business_and_unknown_fields():
    row = {"vendor": "AMD", "model": "Example", "category": "cpu",
           "specifications": {"socket": "AM5", "tdp_w": None, "performance_tier": "flagship"},
           "price": 300, "stock": 12}
    first = search_text(row)
    assert first == "Example. AMD. CPU processor. socket AM5"
    assert checksum(first) == checksum(search_text({**row, "price": 900, "stock": 0}))
    row["specifications"]["tdp_w"] = 65
    assert checksum(first) != checksum(search_text(row))


def test_vector_validation():
    vector = [1.0] * DIMENSIONS
    assert vector_literal(vector).count(",") == DIMENSIONS - 1
    for invalid in [vector[:-1], [0] * DIMENSIONS, vector[:-1] + [math.nan]]:
        with pytest.raises(ValueError, match="384-dimensional"):
            vector_literal(invalid)


@pytest.mark.parametrize("data", [
    {"query": "   "}, {"query": "AMD", "mode": "unknown"},
    {"query": "GPU", "filters": {"specs": [{"field": "price", "minimum": 100}]}},
    {"query": "GPU", "filters": {"specs": [{"field": "length_mm", "minimum": 300, "maximum": 250}]}},
])
def test_request_validation(data):
    with pytest.raises(ValidationError):
        SearchRequest.model_validate(data)


def test_filter_values_are_bound_and_ranking_is_fused():
    request = SearchRequest(query="Find AMD! AMD | GPU", filters={"manufacturer": "AMD O'Brand"},
                            eligible_ids=[], exact_ids=[42])
    statement, params = candidate_query(request, None)
    assert "AMD O'Brand" not in str(statement)
    assert params["manufacturer"] == "amd o'brand"
    assert params["eligible_ids"] == []
    assert keyword_terms(request.query) == "amd | gpu"
    scores = rank_fusion([2, 1], [3, 1])
    assert scores[1] > scores[2] == scores[3]


def test_evaluation_metric_definitions():
    report = metrics(["wrong", "yes"], {"yes", "other"})
    assert report["precision_at_5"] == .2
    assert report["recall_at_5"] == .5
    assert report["mrr"] == .5
    assert 0 < report["ndcg_at_5"] < .5
    assert metrics([], set())["no_match_accuracy"] == 1


def test_http_contract_auth_validation_and_failure(store, monkeypatch):
    token = "local-test-token-" * 3
    auth = {"Authorization": "Bearer " + token}

    def unavailable(*args):
        raise RuntimeError("unavailable")

    monkeypatch.setattr("hardware_ai.api.retrieve", unavailable)
    with TestClient(create_app(store.engine, token, search_enabled=True, encoder=object())) as client:
        assert client.post("/search", json={"query": "AMD"}).status_code == 401
        assert client.post("/search", json={"query": " "}, headers=auth).status_code == 422
        assert client.post("/search", json={"query": "AMD"}, headers=auth).status_code == 503

