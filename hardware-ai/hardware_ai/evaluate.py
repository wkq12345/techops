"""Evaluate fixed catalogue judgments without mutating products or stock."""
from collections import defaultdict
import json
import math
from statistics import mean, median
from time import perf_counter

from sqlalchemy import text

from .dataset import DATA, MANIFEST, verify
from .embeddings import CpuEncoder, MODEL_REVISION, peak_rss_mib
from .search import SearchRequest, identity, retrieve

MODES = ("keyword", "semantic", "hybrid")


def eligible_in_catalogue(row, filters):
    if filters.get("category", row["category"]) != row["category"]:
        return False
    if filters.get("manufacturer", row["vendor"]).casefold() != row["vendor"].casefold():
        return False
    for key, spec in (("socket", "socket"), ("memory_type", "ram_type")):
        if key in filters and identity(row["specifications"].get(spec) or "") != identity(filters[key]):
            return False
    for spec in filters.get("specs", []):
        value = row["specifications"].get(spec["field"])
        if value is None or value < spec.get("minimum", -math.inf) or value > spec.get("maximum", math.inf):
            return False
    return True


def eligible_offers(fixtures, offers):
    if not offers:
        return None
    return {
        external_id for external_id, (price, in_stock) in fixtures.items()
        if offers.get("min_price", 0) <= price <= offers.get("max_price", math.inf)
        and in_stock == offers.get("in_stock", in_stock)
    }


def metrics(ids, relevant):
    hits = [external_id in relevant for external_id in ids]
    hits_at_five = hits[:5]
    dcg = sum(hit / math.log2(rank + 2) for rank, hit in enumerate(hits_at_five))
    ideal = sum(1 / math.log2(rank + 2) for rank in range(min(len(relevant), 5)))
    return {
        "precision_at_5": sum(hits_at_five) / 5,
        "recall_at_5": sum(hits_at_five) / len(relevant) if relevant else None,
        "mrr": next((1 / rank for rank, hit in enumerate(hits, 1) if hit), 0),
        "ndcg_at_5": dcg / ideal if ideal else None,
        "no_match_accuracy": int(not ids) if not relevant else None,
    }


def summarize(records):
    latencies = sorted(row["latency_ms"] for row in records)
    keys = ["precision_at_5", "recall_at_5", "mrr", "ndcg_at_5",
            "filter_accuracy", "exact_at_1", "no_match_accuracy"]
    result = {"queries": len(records), "median_ms": round(median(latencies), 2),
              "p95_ms": round(latencies[math.ceil(.95 * len(latencies)) - 1], 2)}
    for key in keys:
        values = [row[key] for row in records if row[key] is not None]
        result[key] = round(mean(values), 4) if values else None
    return result


def evaluate(engine, split):
    evaluation = json.loads((DATA / "search-evaluation.json").read_text(encoding="utf-8"))
    _, reviewed, _ = verify((DATA / MANIFEST["filename"]).read_bytes())
    known = {row["external_id"]: row for row in reviewed}
    with engine.connect() as connection:
        imported = dict(connection.execute(text("SELECT external_id, id FROM hardware_catalogue")).all())
    if set(imported) != set(known):
        raise ValueError("Evaluation requires exactly the approved catalogue without other releases.")
    if evaluation["release"] != MANIFEST["version"]:
        raise ValueError("Evaluation labels refer to a different release.")

    encoder = CpuEncoder()
    encoder.encode(["CPU processor"])  # Exclude cold start from retrieval timings.
    records = defaultdict(list)
    for query in evaluation["queries"]:
        if query["split"] != split:
            continue
        fixtures = eligible_offers(evaluation["offer_fixtures"], query["offers"])
        eligible = {key for key, row in known.items() if eligible_in_catalogue(row, query["filters"])
                    and (fixtures is None or key in fixtures)}
        relevant = eligible if query["relevant"] == "constraints" else set(query["relevant"])
        if not relevant <= eligible:
            raise ValueError(f"Judgments for {query['id']} contradict the dataset or its filters.")
        for mode in MODES:
            request = SearchRequest(
                query=query["query"], mode=mode, filters=query["filters"], limit=20,
                eligible_ids=None if fixtures is None else [imported[key] for key in sorted(fixtures)],
            )
            start = perf_counter()
            result = retrieve(engine, request, encoder)
            elapsed = (perf_counter() - start) * 1000
            ids = [row.external_id for row in result]
            records[mode].append({
                "query_id": query["id"], "kind": query["kind"], "query": query["query"],
                "latency_ms": elapsed, "filter_accuracy": int(all(key in eligible for key in ids)),
                "exact_at_1": int(bool(ids) and ids[0] in relevant) if query["kind"] in {"exact", "identifier"} else None,
                "top_five": ids[:5], "relevant_count": len(relevant), **metrics(ids, relevant),
            })

    report = {}
    for mode, rows in records.items():
        report[mode] = {
            "overall": summarize(rows),
            "by_query_category": {kind: summarize([row for row in rows if row["kind"] == kind])
                                  for kind in sorted({row["kind"] for row in rows})},
            "failures": [{"query_id": row["query_id"], "query": row["query"], "top_five": row["top_five"]}
                         for row in rows if (row["relevant_count"] and row["recall_at_5"] == 0)
                         or row["no_match_accuracy"] == 0],
        }
    return {"split": split, "catalogue_rows": len(known), "model_revision": MODEL_REVISION,
            "load_seconds": encoder.load_seconds, "peak_rss_mib": peak_rss_mib(), "results": report}

