"""Internal technical assistant routes using the shared service authentication."""
from time import monotonic

import httpx
from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError

from .assistant import answer, configured_provider
from .document_search import DocumentQuery, retrieve_documents
from .evidence_plan import facets, retrieve_for_answer
from .ollama_provider import OllamaProvider


def register(app, encoder):
    provider = configured_provider()

    @app.get("/inference/status")
    def inference_status():
        if not isinstance(provider, OllamaProvider):
            return {"status": "disabled"}
        state = provider.resilience
        if state.clock() < state.retry_at:
            status = "cooldown"
        elif state.slot.acquire(blocking=False):
            state.slot.release()
            try:
                with httpx.Client(timeout=1, trust_env=False) as client:
                    client.get(provider.endpoint + "/api/version").raise_for_status()
                status = "available"
            except httpx.HTTPError:
                status = "unavailable"
        else:
            status = "busy"
        return {"status": status, "provider": "ollama", "model": provider.model,
                "gpu_layers": provider.options.get("num_gpu"), "concurrency": 1}

    def retrieve(request):
        try:
            return retrieve_documents(app.state.store.engine, request, encoder)
        except (SQLAlchemyError, ValueError, RuntimeError) as exc:
            raise HTTPException(503, "Technical retrieval temporarily unavailable.") from exc

    @app.post("/knowledge/retrieve")
    def documents(request: DocumentQuery):
        return retrieve(request)

    @app.post("/knowledge/answer")
    def technical_answer(request: DocumentQuery):
        started = monotonic()
        evidence = retrieve_for_answer(request, retrieve)
        elapsed = round((monotonic() - started) * 1000, 2)
        required = facets(request.question) if request.hardware_id else []
        return {**answer(request.question, evidence, provider, required_topics=required), "retrieval_ms": elapsed}
