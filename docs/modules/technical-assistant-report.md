# Milestone 3 implementation and benchmark

Measured on 2026-11-26 in the isolated `techops-search` Docker project with
PostgreSQL 17 and pgvector 0.8.7. PostgreSQL and FastAPI stayed internal.
The frontend answered at the local loopback address and the API returned 401
for an unauthenticated request.

## Ingestion and data integrity

| Check | Result |
| --- | --- |
| Manufacturer sources represented | 15 across seven hardware categories |
| Indexed sections / document vectors | 18 / 18 |
| Re-import | 15 skipped, zero new documents, chunks or vectors |
| Existing catalogue parts / product vectors / explicit mappings | 126 / 126 / 70 |

Publisher assets were excluded because redistribution rights were unverified.
The indexed content consists of factual notes with publisher URLs, source
section and page where applicable; SHA-256 covers the indexed notes.
Restricted sources, unmatched models and original copyrighted files
are documented in the [setup and architecture guide](technical-assistant.md).

Actual tokenization compared 160/20, 180/24 and 220/28 token/window-overlap
settings. They generated identical indexed text, each producing 18 chunks.
The longest chunk was 90 tokens. This collection cannot distinguish between
those settings, so the evaluator measured retrieval once over the identical
evidence. PDF/HTML parsing was exercised with synthetic document fixtures.

## Retrieval and simulated generation

The evaluation has 54 manually source-grounded questions, separated into
12 development and 42 held-out questions. Labels have no independent human
review. Held-out Recall@6 is mean source-section recall for supported queries,
and MRR@6 uses the first expected section. The benchmark ran the real
pinned CPU embedding model and used the same corpus and limits for all modes.
Latency measures retrieval inside the Python container and excludes Laravel,
Nginx, browser overhead and any paid model calls.

| Mode | Held-out Recall@6 | MRR@6 | Retrieval P50 / P95 | Mock fact and section accuracy | Mock insufficient-evidence accuracy |
| --- | ---: | ---: | ---: | ---: | ---: |
| Keyword | 100.00% | 0.9394 | 2.93 / 3.27 ms | 97.62% | 100% |
| Semantic | 96.97% | 0.9545 | 18.95 / 21.70 ms | 95.24% | 100% |
| Hybrid | 100.00% | 1.0000 | 18.54 / 21.61 ms | 97.62% | 100% |

Hybrid ranked an expected section first for all 33 held-out supported
questions. Keyword was substantially faster and returned the same expected
sections within six results. No ranking changes were made to product search.

Generation used a deterministic lexical quote-selection mock with no access
to expected facts or relevance labels. It exercised the answer and citation
pipeline. Among emitted answers, all verbatim claims passed evidence-ID and
text validation and zero claims lacked a matching retrieved sentence. The
fraction of distinct cited sections appearing in expected sections was
58.21% for keyword, 63.33% for semantic, and 58.21% for hybrid. The section
metric counts extra sources as misses even when they provide useful context.
Verbatim grounding does not measure whether the selected sentence adequately
answers the question. No live LLM quality, latency, token usage or citation
support was measured.

- Held-out question 33 asked why the MSI board's M.2_2 slot was unavailable
  with the Ryzen 8500. Every mode retrieved the correct section, but the mock
  did not consistently select the sentence containing the CPU exception.
- Semantic search missed the G.SKILL mixed-kit guidance on held-out question
  36. Keyword and hybrid included the relevant section.
- On development question 7, the keyword and hybrid candidate sets let the
  mock quote unrelated material about an invented CPU. Semantic abstained.
  The lexical match threshold and excerpt validation cannot guarantee
  intent or entity disambiguation.
- The AMD Store and product specification list different memory maxima for
  the 9600X. The evaluation checks whether both versions surface and whether
  compatibility-guarantee requests abstain. No compatibility rules changed.
- These results are for a small curated corpus. Coverage of firmware,
  board revisions, installations and user-specific diagnostics is limited.

[Evaluation questions and expected sections](../../hardware-ai/data/knowledge-evaluation.json) ·
[Per-category metrics, failures and development results](../../hardware-ai/data/knowledge-benchmark.json)

## Regression results

- Laravel in disposable SQLite: 63 tests passed, 430 assertions.
- React in disposable Docker: 80 tests passed. The frontend image also passed its TypeScript and Vite build.
- Python in Docker: 45 tests passed, including three real-model PostgreSQL tests and mocked provider timeout, retry, citation and authentication cases.
- Authenticated Laravel-to-FastAPI smoke checks confirmed sourced retrieval and abstention for an instruction-override request. All 24 existing search smoke checks passed across keyword, semantic and hybrid modes.
- The earlier product-search evaluation file retained its original Git object hash. The Windows and original Compose databases and AWS deployment were outside the test scope.

## Resources and cost

| Measure | Observed |
| --- | ---: |
| Benchmark process peak RSS | 562.6 MiB |
| Cached embedding model construction | 0.159 seconds |
| Warm Python service memory sample | 397 MiB |
| PostgreSQL / Laravel / Nginx in same sample | 54.69 / 36.05 / 10.30 MiB |
| Hybrid mock generation P50 / P95 | 0.32 / 0.43 ms |
| Provider calls / provider tokens / billed cost | 0 / 0 / USD 0 |

Mock latency excludes actual generation. Online cost estimates use actual
provider input and output token counts and the configured model's per-million
token rates. Generation remained disabled during verification.

To reproduce the evaluation after indexing the manifest, run
`docker @search exec -T hardware-ai python -m hardware_ai.evaluate_knowledge`
using the Compose arguments from the [setup guide](technical-assistant.md).
