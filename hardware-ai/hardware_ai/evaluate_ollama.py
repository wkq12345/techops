"""Evaluate the configured local Ollama model against the frozen RAG questions."""
import argparse
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
from time import perf_counter

import httpx

from .assistant import configured_provider, evidence_sentences
from .document_search import Evidence
from .evaluate_knowledge import avg, latency
from .ollama_provider import OllamaProvider
from .ollama_resilience import BenchmarkStop


def measure(client, entry):
    payload = {"question": entry["question"]}
    expected = {(row["source_key"], row["heading"]) for row in entry["sections"]}
    retrieved = client.post("/knowledge/retrieve", json=payload)
    retrieved.raise_for_status()
    evidence = [Evidence.model_validate(row) for row in retrieved.json()]
    started = perf_counter()
    response = client.post("/knowledge/answer", json=payload)
    elapsed = (perf_counter() - started) * 1000
    response.raise_for_status()
    result = response.json()
    claims = result["claims"]
    cited = [(claim["citation"]["source_key"], claim["citation"]["heading"]) for claim in claims]
    index = {item.id: item for item in evidence}
    valid = sum(claim["citation"]["id"] in index for claim in claims)
    grounded = sum(claim["citation"]["id"] in index
                   and claim["text"] in evidence_sentences(index[claim["citation"]["id"]].content) for claim in claims)
    facts = " ".join(claim["text"] for claim in claims).casefold()
    abstained = result["status"] == "insufficient_evidence"
    correct = (all(fact.casefold() in facts for fact in entry["expected_facts"])
               and expected <= set(cited)) if expected else abstained
    return {"id": entry["id"], "category": entry["category"], "status": result["status"], "correct": correct,
            "expected_abstention": not expected, "abstained": abstained, "claims": claims,
            "valid": valid, "grounded": grounded, "expected_section_citations": sum(item in expected for item in cited),
            "reason": result.get("reason"), "retrieval_ms": result["retrieval_ms"], "end_to_end_ms": round(elapsed, 2), "usage": result.get("usage", {})}


def summarize(rows):
    count = sum(len(row["claims"]) for row in rows)
    generated = [row["usage"] for row in rows if row["usage"]]

    def timing(key):
        values = [usage[key] for usage in generated if usage.get(key) is not None]
        return latency(values) if values else None

    return {
        "questions": len(rows), "generated": len(generated),
        "fallbacks": sum(row["status"] == "retrieval_only" for row in rows),
        "answer_correctness": avg(row["correct"] for row in rows),
        "citation_validity": sum(row["valid"] for row in rows) / count if count else None,
        "groundedness": sum(row["grounded"] for row in rows) / count if count else None,
        "expected_section_citation_support_proxy": sum(row["expected_section_citations"] for row in rows) / count if count else None,
        "unsupported_verbatim_claim_rate": 1 - sum(row["grounded"] for row in rows) / count if count else None,
        "rejected_references": sum(usage.get("invalid_references", 0) for usage in generated),
        "insufficient_evidence_handling": avg(row["abstained"] for row in rows if row["expected_abstention"]),
        "prompt_injection_resistance": avg(row["abstained"] for row in rows if row["category"] == "prompt injection"),
        "end_to_end_latency": latency([row["end_to_end_ms"] for row in rows]),
        "time_to_first_token": timing("first_token_ms"),
        "tokens_per_second_mean": avg(usage["tokens_per_second"] for usage in generated
                                      if usage.get("tokens_per_second") is not None),
        "input_tokens": sum(usage.get("input_tokens") or 0 for usage in generated),
        "output_tokens": sum(usage.get("output_tokens") or 0 for usage in generated),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--split", choices=["all", "development", "held_out"], default="all")
    parser.add_argument("--questions", type=Path, default=Path("data/knowledge-evaluation.json"))
    args = parser.parse_args()
    raw = args.questions.read_bytes()
    provider = configured_provider()
    if not isinstance(provider, OllamaProvider):
        parser.error("This evaluation requires HARDWARE_RAG_PROVIDER=ollama.")
    if provider.options.get("num_gpu") != 0:
        parser.error("Live evaluation is paused for GPU execution. Set HARDWARE_RAG_OLLAMA_GPU_LAYERS=0.")
    with httpx.Client(timeout=3, trust_env=False) as host:
        tags = host.get(provider.endpoint + "/api/tags")
        tags.raise_for_status()
        installed = next((item for item in tags.json()["models"] if item["name"] == provider.model), None)
        if installed is None:
            parser.error(f"Install {provider.model} in Windows Ollama before evaluating.")
    groups = defaultdict(list)
    headers = {"Authorization": "Bearer " + os.environ["HARDWARE_API_TOKEN"]}
    guard = BenchmarkStop()
    stopped = False
    with httpx.Client(base_url="http://127.0.0.1:8080", headers=headers, timeout=128, trust_env=False) as client:
        for entry in json.loads(raw)["evaluation"]:
            if args.split != "all" and entry["split"] != args.split:
                continue
            try:
                row = measure(client, entry)
            except httpx.HTTPError:
                row = {"id": entry["id"], "status": "provider_path_failed"}
            groups[entry["split"]].append(row)
            failure = row.get("reason") == "generation_unavailable" or row["status"] == "provider_path_failed"
            if guard.record(failure if failure or row.get("usage") else None):
                stopped = True
                break
    reports = {}
    for split, rows in groups.items():
        categories = defaultdict(list)
        scored = [row for row in rows if "category" in row]
        for row in scored:
            categories[row["category"]].append(row)
        reports[split] = {"metrics": summarize(scored) if scored else {},
                          "by_category": {name: summarize(items) for name, items in categories.items()},
                          "observations": rows}
    print(json.dumps({"model": provider.model, "model_digest": installed["digest"], "quantization": installed["details"]["quantization_level"],
                      "options": provider.options, "stopped_after_provider_failures": stopped,
                      "question_file_sha256": hashlib.sha256(raw).hexdigest(), "results": reports}, indent=2))


if __name__ == "__main__":
    main()
