# Hardware search milestone 2 report

Measured on 2026-11-26 using the local Docker Desktop Linux engine and the pinned
MiniLM CPU model. The native PostgreSQL listener on port 5432 and the original
Compose PostgreSQL volume remain separate from the evaluation stack.

## Local database and service validation

| Check | Result |
| --- | --- |
| Docker Desktop Linux engine | 29.9.3 |
| Native Windows PostgreSQL | 18.4 on port 5432 |
| Original Compose PostgreSQL | 17.11 on `techops_techops-postgres`. Returned to its previous stopped state after backup. |
| Backup | Custom-format PostgreSQL dump, 240,921 bytes, validated by reading its archive contents with pg_restore. SHA-256 `3c0a0689fb89fdfe20315d926fe522bead328d4a1aa60096a2aa7ce0e28aebb3`. |
| Isolated PostgreSQL | 17.12 with pgvector 0.8.7 on `techops-search_search-postgres`. |
| Laravel migrations | Standard migrations, including Milestone 1, and the opt-in search migration applied. |
| Import | 126 rows, zero rejections. CPU 30, GPU 25, motherboard 16, RAM 13, storage 15, PSU 12, case 15. Repeat returned `already_imported`. |
| Product mappings | Mapping table verified. Zero persisted mappings in the isolated workspace. |
| Connectivity | PostgreSQL and Python health checks passed. Nginx returned HTTP 200. An unauthenticated search returned 401. A temporary authenticated Laravel request returned the expected MiniLM hybrid result via the internal Python endpoint. |
| Embeddings | 126 vectors of dimension 384, generated in 8.543 seconds end to end. Cached-weight model construction took 0.220 seconds during indexing, excluding library imports. Peak process RSS was 646.2 MiB. Repeat skipped all 126 in 0.026 seconds. |

The backup is under `%LOCALAPPDATA%\TechOps\Backups` as
`techops-docker-20261125T165440Z-6345ae.dump`. The original container used the
same PostgreSQL major version before and after the backup. No AWS operation
was part of this run.

## Benchmark methodology

The fixed set contains **58 queries** with 16 development and 42 held-out.
Labels were authored from the checked-in v2.3.0 catalogue. Exact and identifier
cases name explicit IDs, ambiguous and natural requests have reviewed
interpretations, and category/specification cases use deterministic conditions
over the source data. Budget and stock use named synthetic fixtures inside the
evaluator. These judgments have not been independently reviewed by another
person. [Evaluation dataset](../../hardware-ai/data/search-evaluation.json)

Metrics are macro averages. Precision@5 uses a denominator of five. Recall@5
and nDCG@5 omit queries without relevant results. MRR uses the first relevant
rank within 20 and counts a missing hit as zero. Filter accuracy means every
returned row satisfied all constraints, including synthetic offer eligibility.
Latency measures warm retrieval, including query encoding where applicable and
PostgreSQL execution. It excludes HTTP, UI rendering and cold startup. The
full report includes per-category scores, latency and failure examples.
[Machine-readable benchmark](../../hardware-ai/data/search-benchmark.json)

| Split | Mode | Precision@5 | Recall@5 | MRR@20 | nDCG@5 | Median / p95 ms | Filter accuracy | Exact at 1 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Development | keyword | 0.313 | 0.761 | 0.760 | 0.857 | 12.34 / 23.80 | 100.0% | 100.0% |
| Development | semantic | 0.388 | 0.846 | 0.844 | 0.974 | 22.41 / 30.02 | 100.0% | 100.0% |
| Development | hybrid | 0.388 | 0.846 | 0.833 | 0.964 | 26.03 / 32.72 | 100.0% | 100.0% |
| Held out | keyword | 0.371 | 0.920 | 0.881 | 0.982 | 11.32 / 12.50 | 100.0% | 100.0% |
| Held out | semantic | 0.371 | 0.920 | 0.905 | 1.000 | 20.59 / 24.99 | 100.0% | 100.0% |
| Held out | hybrid | 0.371 | 0.920 | 0.905 | 1.000 | 25.02 / 28.00 | 100.0% | 100.0% |

### Held-out nDCG@5 by query category

| Query category | Queries | Keyword | Semantic | Hybrid |
| --- | ---: | ---: | ---: | ---: |
| ambiguous | 3 | 1.000 | 1.000 | 1.000 |
| availability | 4 | 1.000 | 1.000 | 1.000 |
| category | 4 | 1.000 | 1.000 | 1.000 |
| exact | 8 | 1.000 | 1.000 | 1.000 |
| identifier | 5 | 1.000 | 1.000 | 1.000 |
| natural | 6 | 0.949 | 1.000 | 1.000 |
| none | 3 | — | — | — |
| technical | 5 | 1.000 | 1.000 | 1.000 |
| typo | 4 | 0.908 | 1.000 | 1.000 |

Semantic and hybrid tied on held-out relevance. Keyword had the lowest median
and p95 latency. On the development set, keyword missed the intended result for
“Ryzen 7 9800XD3” and returned nothing for “graphic cards.” The semantic and
hybrid modes found relevant parts on both. All modes returned no results on the
labeled no-match cases in this run. The workload is small and narrowly
catalogue-grounded. These results do not establish that hybrid ranks better or
that the similarity threshold will generalize to customer queries.

## Verification and limits

- Python unit/regression suite passed 30 tests. Both opt-in PostgreSQL tests
  passed with the real model, including single-row regeneration on model
  revision change and exact/filtered retrieval in all three modes.
- Laravel passed 60 tests and 422 assertions.
- React passed 77 tests. The production build succeeded with a bundle-size
  warning.
- Existing business records were excluded from the isolated environment.
  Access is through opt-in local Compose rather than the EC2 deployment.
- Real offer matching requires explicit catalogue links. Currency and stock
  constraints read the live Laravel business tables for the current environment.
  Generic GPU families remain catalogue references.


## Milestone 2.5 rerun

### Business fixtures

The isolated database now has **70 synthetic products and unique mappings**,
ten per hardware category. **48** have stock, **22** are out of stock and **56**
catalogue records remain unmapped. The synthetic warehouse has **344 units**
across 48 initial inventory adjustments. Both synthetic supplier records use
the `SYN25-` prefix. Product prices range from RM225 to RM5,310. The second seed
created zero products and left mapping, supplier, adjustment and stock
totals unchanged.

### Business search verification

All eight scenarios passed through Laravel and the running Python service in
each retrieval mode, for 24 checks total. The smoke test checks every returned
row against the requested ranges and the PostgreSQL offer and stock values.

| Scenario | Verified outcome |
| --- | --- |
| AMD CPU, RM400–500 | Ryzen 5 9600X at RM450 |
| In-stock DDR5 | Seven eligible memory offers |
| GPU with at least 24 GB VRAM | Two results, both meet the bound |
| AM5 motherboard, up to RM600 | B650 Tomahawk WiFi at RM550 |
| Catalogue-only GPU | Exact RTX 5070 family result with null product, price and stock |
| Linked out-of-stock GPU | Exact RTX 5080 Founders Edition result marked out of stock |
| GPU, exactly 32 GB VRAM, in stock, up to RM5,500 | One eligible 32 GB offer at RM5,200 |
| In-stock GPU under RM50 | Empty results in all three modes |

Regression results were 61 Laravel tests and 424 assertions, 77 React tests,
30 Python tests and two real-model PostgreSQL tests. The opt-in PostgreSQL
tests were run separately from the Python suite.

### Benchmark after seeding

The same 58 queries run across their original splits of 16 development and 42
held-out queries. The evaluation file matches the recovered Milestone 2 Git
blob `b83bc3cefc6cacec7dcec45fc76484bf55fd5c2c`. The retrieval benchmark still
uses the frozen evaluation offer fixtures, so the new 70-offer seeder cannot
change the held-out judgments. The Laravel smoke suite tests the new persisted
offers separately.
[Evaluation queries](../../hardware-ai/data/search-evaluation.json)

| Split | Mode | Precision@5 | Recall@5 | MRR@20 | nDCG@5 | P50 / P95 ms | Exact at 1 | Hard-filter accuracy |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Development | keyword | 0.3125 | 0.7606 | 0.7604 | 0.8571 | 11.85 / 18.04 | 100% | 100% |
| Development | semantic | 0.3875 | 0.8463 | 0.8438 | 0.9736 | 23.85 / 30.79 | 100% | 100% |
| Development | hybrid | 0.3875 | 0.8463 | 0.8333 | 0.9643 | 26.08 / 28.62 | 100% | 100% |
| Held out | keyword | 0.3714 | 0.9200 | 0.8810 | 0.9822 | 11.99 / 13.04 | 100% | 100% |
| Held out | semantic | 0.3714 | 0.9200 | 0.9048 | 1.0000 | 21.95 / 26.81 | 100% | 100% |
| Held out | hybrid | 0.3714 | 0.9200 | 0.9048 | 1.0000 | 25.77 / 29.81 | 100% | 100% |

The full report includes all metrics by query category and split, plus the
failed query IDs. The held-out nDCG@5 by category matches the original
breakdown above. Semantic and hybrid tied on held-out relevance. Keyword
remained fastest, and the two development keyword misses were unchanged.
Broad category queries can have more than five relevant products, so their
recall@5 cannot reach 100%. The 100% hard-filter metric describes the returned
rows in this run. It does not imply all relevant matches were retrieved.
[Milestone 2.5 machine-readable benchmark](../../hardware-ai/data/search-benchmark-2.5.json)

### Resource use

| Measurement | Result |
| --- | ---: |
| Warm API container, one idle Docker sample after benchmark | 411.3 MiB |
| Laravel container, same sample | 35.96 MiB |
| PostgreSQL container, same sample | 52.59 MiB |
| Nginx container, same sample | 9.63 MiB |
| Development evaluator peak process RSS, all three modes in one process | 550.1 MiB |
| Held-out evaluator peak process RSS, all three modes in one process | 557.5 MiB |
| Cached model construction, development / held-out | 0.138 / 0.147 s |

The evaluator loads one CPU model, so peak RSS is shared across modes and is
not a per-mode measurement. Docker usage is a point-in-time container metric.
Retrieval P50 and P95 exclude Laravel, HTTP and browser rendering. These are
local measurements on a small catalogue.

### Remaining limits

The fixtures represent test offers. Suppliers are directory records and do not
imply a purchasing relationship. The labels were reviewed against the dataset
during implementation and still lack independent human adjudication. No further
model integration was added.

[Local setup and API](hardware-search.md) ·
[pgvector](https://github.com/pgvector/pgvector) ·
[TechFuelHQ PC Builder Parts Dataset (CC BY 4.0)](https://techfuelhq.com/tools/pc-builder/)

