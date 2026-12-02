"""Compare context and structured intake without sending requests to Ollama."""
import json
from collections import Counter
from pathlib import Path
import re
from statistics import median
from time import perf_counter

import httpx

from hardware_ai.assistant import answer, evidence_context
from hardware_ai.build_intake import Requirements, extract
from hardware_ai.document_search import DocumentQuery, retrieve_documents
from hardware_ai.embeddings import MODEL_ID, MODEL_REVISION, CpuEncoder, peak_rss_mib
from hardware_ai.evaluate_knowledge import KeywordSelectionMock
from hardware_ai.ollama_provider import OllamaProvider
from hardware_ai.ollama_resilience import OllamaResilience
from hardware_ai.store import database_engine

try:
    from hardware_ai.evidence_plan import retrieve_for_answer
except ModuleNotFoundError as exc:
    if exc.name != "hardware_ai.evidence_plan":
        raise

    def retrieve_for_answer(query, retrieve):
        return retrieve(query)


def evaluate_intake(entries):
    reports = []
    for row in entries:
        raw = row["request"]
        usage = re.search(r"\b(gaming|workstation|local AI development|gaming and streaming)\b", raw, re.I)
        proposal = Requirements(usage=usage[1] if usage else None)
        provider = OllamaProvider("http://127.0.0.1:11434", "qwen3:1.7b", resilience=OllamaResilience())

        def sender(url, **kwargs):
            content = "invalid" if row.get("mock") == "malformed" else proposal.model_dump_json()
            return httpx.Response(200, json={"message": {"content": content}}, request=httpx.Request("POST", url))

        before = perf_counter()
        result = extract(raw, None if row.get("mock") == "offline" else provider, sender)
        actual = result.get("requirements", {})
        misses = [key for key, expected in row.get("fields", {}).items() if actual.get(key) != expected]
        reports.append({"id": row["id"], "split": row["split"], "status": result["status"],
                        "correct": not misses and result["status"] == row["status"], "mismatched_fields": misses,
                        "ms": round((perf_counter() - before) * 1000, 2)})
    return reports


def evaluate_context(engine, encoder, entries):
    observations = []
    for row in entries:
        start = perf_counter()
        query = DocumentQuery(question=row["question"], limit=6)
        evidence = retrieve_for_answer(query, lambda request: retrieve_documents(engine, request, encoder))
        context = evidence_context(evidence)
        context_bytes = len(json.dumps([item.model_dump(mode="json") for item in context], ensure_ascii=False).encode())
        response = answer(query.question, evidence, KeywordSelectionMock())
        citations = [(claim["citation"]["source_key"], claim["citation"]["heading"]) for claim in response["claims"]]
        expected = {(item["source_key"], item["heading"]) for item in row["sections"]}
        text = " ".join(claim["text"] for claim in response["claims"]).casefold()
        observations.append({"status": response["status"], "context_bytes": context_bytes,
                             "ms": (perf_counter() - start) * 1000,
                             "correct": all(fact.casefold() in text for fact in row["expected_facts"]) and expected <= set(citations)
                             if expected else not text})
    return {"questions": len(observations), "median_context_bytes": median(row["context_bytes"] for row in observations),
            "median_total_ms": round(median(row["ms"] for row in observations), 2),
            "mock_status": dict(Counter(row["status"] for row in observations)),
            "mock_correct": sum(row["correct"] for row in observations)}


def embedding_replay(encoder):
    # Public benchmark queries only. Retain no user text, results or live business facts.
    queries = ["Ryzen 5 9600X", "B650 TOMAHAWK DDR5", "RTX 5080", "Samsung 990 PRO"] * 5

    def run(cache_enabled):
        cache, hits, samples = {}, 0, []
        for query in queries:
            key = (MODEL_ID, MODEL_REVISION, query)
            start = perf_counter()
            if key in cache:
                hits += 1
            else:
                vector = encoder.encode([query])[0]
                if cache_enabled:
                    cache[key] = vector
            samples.append((perf_counter() - start) * 1000)
        return {"hits": hits, "calls": len(samples), "median_ms": round(median(samples), 4),
                "total_ms": round(sum(samples), 2), "raw_float32_bytes": sum(len(value) * 4 for value in cache.values())}

    return {"uncached": run(False), "in_process_replay_only": run(True)}


def main():
    here = Path("/app/data")
    entries = json.loads((here / "knowledge-evaluation.json").read_text(encoding="utf-8"))["evaluation"]
    intake_cases = json.loads(Path("/tmp/techops-optimisation-evaluation.json").read_text(encoding="utf-8"))["intake"]
    encoder = CpuEncoder()
    encoder.encode(["warm catalogue"])
    engine = database_engine()
    try:
        results = {"context": {split: evaluate_context(engine, encoder, [row for row in entries if row["split"] == split])
                               for split in ("development", "held_out")},
                   "intake": evaluate_intake(intake_cases), "embedding_replay": embedding_replay(encoder),
                   "peak_rss_mib": peak_rss_mib()}
    finally:
        engine.dispose()
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
