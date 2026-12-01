import asyncio
import json
import sys

import httpx
import pytest

from hardware_ai.assistant import answer
from hardware_ai.build_intake import extract
from hardware_ai import evaluate_build_agent, evaluate_ollama
from hardware_ai.evaluate_build_agent import native
from hardware_ai.ollama_provider import OllamaProvider
from hardware_ai.ollama_resilience import BenchmarkStop, OllamaFailure, OllamaResilience
from test_knowledge import evidence


def test_shared_breaker_threshold_backoff_and_single_recovery_probe(monkeypatch):
    now, delays, calls = [0], [], []

    async def sleep(delay):
        delays.append(delay)
        now[0] += delay

    resilience = OllamaResilience(clock=lambda: now[0], sleep=sleep)
    rag = OllamaProvider("http://localhost:11434", resilience=resilience)
    intake = OllamaProvider("http://localhost:11434", model="qwen3:1.7b", resilience=resilience)
    assert rag.options["num_gpu"] == intake.options["num_gpu"] == 0

    def server_error(url):
        calls.append(url)
        return httpx.Response(500, request=httpx.Request("POST", url))

    async def broken_chat(*_):
        server_error("http://localhost:11434/api/chat").raise_for_status()

    monkeypatch.setattr(rag, "_chat", broken_chat)
    assert answer("Which socket is supported?", [evidence()], rag)["status"] == "retrieval_only"
    result = extract("A gaming PC", intake, lambda url, **_: server_error(url))
    assert result["attempts"] == 1 and result["reason"] == "generation_unavailable"
    assert len(calls) == 3 and delays == [0.25, 0.5]

    assert extract("A gaming PC", intake, lambda *_a, **_k: pytest.fail("circuit must skip HTTP"))["attempts"] == 0
    now[0] += 60
    result = extract("A gaming PC", intake, lambda url, **_: server_error(url))
    assert result["attempts"] == 1 and len(calls) == 4

    async def healthy(*_):
        return "ok"

    now[0] += 60
    assert asyncio.run(resilience.run(healthy, 1)) == "ok"
    assert resilience.failures == 0


def test_retry_delay_grows_across_consecutive_failures():
    now, delays = [0], []

    async def sleep(delay):
        delays.append(delay)
        now[0] += delay

    resilience = OllamaResilience(clock=lambda: now[0], sleep=sleep)

    async def failed(*_):
        raise ValueError("broken payload")

    with pytest.raises(OllamaFailure) as first:
        asyncio.run(resilience.run(failed, 0.15))
    assert first.value.attempts == 1
    with pytest.raises(OllamaFailure) as second:
        asyncio.run(resilience.run(failed, 2))
    assert second.value.attempts == 2 and delays == [0.25, 0.5]


def test_busy_slot_does_not_count_as_provider_failure():
    resilience = OllamaResilience()
    provider = OllamaProvider("http://localhost:11434", resilience=resilience)
    with pytest.raises(OllamaFailure, match="busy"):
        assert resilience.slot.acquire(blocking=False)
        try:
            asyncio.run(resilience.run(None, 1))
        finally:
            resilience.slot.release()
    assert resilience.failures == 0
    assert provider.options["num_gpu"] == 0


def test_native_benchmark_stops_after_three_failures(monkeypatch):
    actual_client = httpx.AsyncClient
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(500)

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: actual_client(
        transport=httpx.MockTransport(handler), **kwargs))
    guard = BenchmarkStop()
    provider = OllamaProvider("http://localhost:11434", resilience=OllamaResilience())
    rows = native(provider, guard)
    assert len(rows) == 3 and all(row["error"] for row in rows)
    assert len(calls) == 3 and guard.stopped


def test_benchmark_guard_ignores_mocks_and_resets_on_success():
    guard = BenchmarkStop()
    assert not guard.record(True)
    assert not guard.record(None)
    assert not guard.record(True)
    assert not guard.record(False)
    assert not guard.record(True)
    assert not guard.record(True)
    assert guard.record(True)


def test_rag_benchmark_stops_after_three_mocked_http_failures(monkeypatch, tmp_path, capsys):
    questions = tmp_path / "questions.json"
    questions.write_text(json.dumps({"evaluation": [
        {"id": index, "split": "development", "question": "Which socket is supported?", "sections": []}
        for index in range(1, 6)
    ]}))
    actual_client = httpx.Client
    calls = []

    def handler(request):
        if request.url.path == "/api/tags":
            return httpx.Response(200, json={"models": [{
                "name": "qwen3:1.7b", "digest": "fixture", "details": {"quantization_level": "fixture"},
            }]})
        if request.url.path == "/knowledge/retrieve":
            return httpx.Response(200, json=[evidence().model_dump(mode="json")])
        calls.append(request.url.path)
        return httpx.Response(500)

    monkeypatch.setattr(httpx, "Client", lambda **kwargs: actual_client(transport=httpx.MockTransport(handler), **kwargs))
    monkeypatch.setattr(sys, "argv", ["benchmark", "--questions", str(questions)])
    monkeypatch.setenv("HARDWARE_API_TOKEN", "mock")
    monkeypatch.setattr(evaluate_ollama, "configured_provider",
                        lambda: OllamaProvider("http://localhost:11434", model="qwen3:1.7b"))
    evaluate_ollama.main()
    report = json.loads(capsys.readouterr().out)
    assert report["stopped_after_provider_failures"]
    assert calls == ["/knowledge/answer"] * 3
    assert len(report["results"]["development"]["observations"]) == 3


def test_build_benchmark_does_not_start_native_after_intake_fails(monkeypatch, tmp_path, capsys):
    dataset = tmp_path / "builds.json"
    dataset.write_text(json.dumps({"defaults": {}, "scenarios": [
        {"id": index, "category": "fixture", "split": "development", "request": "A gaming PC",
         "intake_only": True, "expected": "review"} for index in range(1, 6)
    ]}))
    actual_client = httpx.Client
    calls = []

    def handler(request):
        calls.append(request.url.path)
        return httpx.Response(500)

    monkeypatch.setattr(httpx, "Client", lambda **kwargs: actual_client(transport=httpx.MockTransport(handler), **kwargs))
    monkeypatch.setattr(sys, "argv", ["benchmark", "--dataset", str(dataset)])
    monkeypatch.setenv("HARDWARE_API_TOKEN", "mock")
    monkeypatch.setattr(evaluate_build_agent, "model",
                        lambda: OllamaProvider("http://localhost:11434", model="qwen3:1.7b"))
    evaluate_build_agent.main()
    report = json.loads(capsys.readouterr().out)
    assert report["stopped_after_provider_failures"]
    assert calls == ["/build-agent/intake"] * 3
    assert report["native_no_execution"]["cases"] == 0
    assert report["intake"]["held_out"]["latency"] is None
