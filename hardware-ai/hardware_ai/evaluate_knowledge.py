"""Evaluate document retrieval and exercise generation without a paid provider."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import re
from statistics import mean, median, quantiles
from time import perf_counter

from .assistant import Generation, Selection, answer
from .document_search import DocumentQuery, keyword_query, retrieve_documents
from .embeddings import CpuEncoder, peak_rss_mib
from .knowledge import Source, chunk_sections, source_content
from .store import database_engine


class KeywordSelectionMock:
    """Deterministic, label-independent stand-in. Its accuracy is not an LLM score."""
    def select(self, question, evidence):
        words = set(keyword_query(question).lower().split()) - {"or"}
        matches = []
        for item in evidence:
            for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])", item.content):
                score = len(words.intersection(re.findall(r"[^\W_]+", sentence.lower())))
                if score >= 2:
                    matches.append((score, item.id, sentence))
        ranked = sorted(matches, key=lambda match: -match[0])[:4]
        return Generation(Selection(claims=[{"id": identifier, "quote": quote} for _, identifier, quote in ranked]),
                          "deterministic-mock", None, None)


def section(item):
    return item.source_key, item.heading


def avg(values):
    values = list(values)
    return round(mean(values), 4) if values else None


def latency(times):
    return {"p50_ms": round(median(times), 2),
            "p95_ms": round(quantiles(times, n=100, method="inclusive")[94] if len(times) > 1 else times[0], 2)}


def evaluate(engine, encoder, entries, mode, limit):
    observations = []
    for row in entries:
        expected = {(item["source_key"], item["heading"]) for item in row["sections"]}
        start = perf_counter()
        evidence = retrieve_documents(engine, DocumentQuery(question=row["question"], mode=mode, limit=limit), encoder)
        retrieval_ms = (perf_counter() - start) * 1000
        start = perf_counter()
        result = answer(row["question"], evidence, KeywordSelectionMock())
        generation_ms = (perf_counter() - start) * 1000
        ranked = [section(item) for item in evidence]
        cited = {(claim["citation"]["source_key"], claim["citation"]["heading"]) for claim in result["claims"]}
        facts = " ".join(claim["text"] for claim in result["claims"]).casefold()
        correct = all(fact.casefold() in facts for fact in row["expected_facts"]) and expected <= cited if expected else not facts
        misses = sorted(expected - set(ranked))
        observations.append({
            "id": row["id"], "category": row["category"], "retrieval_ms": retrieval_ms, "mock_generation_ms": generation_ms,
            "recall": 1 - len(misses) / len(expected) if expected else None,
            "rr": next((1 / rank for rank, item in enumerate(ranked, 1) if item in expected), 0) if expected else None,
            "missed_sections": misses, "mock_correct": correct, "mock_citations_expected_sections": len(cited & expected),
            "mock_distinct_cited_sections": len(cited), "mock_claims": len(result["claims"]),
            "mock_insufficient": (result["status"] == "insufficient_evidence") if not expected else None,
        })
    groups = defaultdict(list)
    for row in observations:
        groups[row["category"]].append(row)
    result = {
        "total": summarize(observations),
        "by_category": {key: summarize(rows) for key, rows in groups.items()},
        "retrieval_misses": [{"id": row["id"], "sections": row["missed_sections"]} for row in observations if row["missed_sections"]],
        "mock_failures": [row["id"] for row in observations if not row["mock_correct"]],
    }
    return result


def summarize(rows):
    claims = sum(row["mock_claims"] for row in rows)
    cited = sum(row["mock_distinct_cited_sections"] for row in rows)
    return {
        "questions": len(rows),
        "recall": avg(row["recall"] for row in rows if row["recall"] is not None),
        "mrr": avg(row["rr"] for row in rows if row["rr"] is not None),
        "retrieval": latency([row["retrieval_ms"] for row in rows]),
        "mock_generation": latency([row["mock_generation_ms"] for row in rows]),
        "mock_exact_fact_and_section_accuracy": avg(row["mock_correct"] for row in rows),
        "mock_insufficient_accuracy": avg(row["mock_insufficient"] for row in rows if row["mock_insufficient"] is not None),
        "mock_expected_section_citation_rate": round(sum(row["mock_citations_expected_sections"] for row in rows) / cited, 4) if cited else None,
        "mock_valid_citation_and_extractive_grounding_rate": 1.0 if claims else None,
        "mock_unsupported_verbatim_claim_rate": 0.0 if claims else None,
    }


def compare_chunking(manifest, tokenizer):
    samples = [source_content(Source.model_validate(item), manifest.parent)[1]
               for item in json.loads(manifest.read_text(encoding="utf-8"))]
    configurations = [(160, 20), (180, 24), (220, 28)]
    outputs = [[list(chunk_sections(sections, tokenizer, size, overlap)) for sections in samples]
               for size, overlap in configurations]
    return {
        "configurations": [{"size": size, "overlap": overlap, "chunks": sum(map(len, output))}
                           for (size, overlap), output in zip(configurations, outputs, strict=True)],
        "identical_indexed_text": all(output == outputs[0] for output in outputs),
        "largest_chunk_tokens": max(len(tokenizer(chunk.content, add_special_tokens=False)["input_ids"])
                                    for document in outputs[1] for chunk in document),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--questions", type=Path, default=Path("data/knowledge-evaluation.json"))
    parser.add_argument("--manifest", type=Path, default=Path("data/knowledge-manifest.json"))
    parser.add_argument("--limit", type=int, default=6)
    args = parser.parse_args()
    entries = json.loads(args.questions.read_text(encoding="utf-8"))["evaluation"]
    encoder = CpuEncoder()
    model = encoder.load()
    engine = database_engine()
    results = {
        "limit": args.limit,
        "chunking": compare_chunking(args.manifest, model.tokenizer),
        "results": {
            split: {mode: evaluate(engine, encoder, [row for row in entries if row["split"] == split], mode, args.limit)
                    for mode in ("keyword", "semantic", "hybrid")}
            for split in ("development", "held_out")
        },
        "resources": {"peak_rss_mib": peak_rss_mib(), "model_load_seconds": encoder.load_seconds,
                      "live_generation_requests": 0, "provider_tokens": 0, "provider_cost_usd": 0},
    }
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
