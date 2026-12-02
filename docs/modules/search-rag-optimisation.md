# Milestone 5.10 — Search and RAG optimisation

## Prerequisites and deployment

The global AI Assist drawer, saved conversations and working requirements, and the approved Laravel tool registry remain the entry points from Milestones 5.7–5.9. The primary `techops_dev` database reported PostgreSQL 18.7, pgvector 0.8.7, 126 catalogue rows, 18 knowledge chunks and both conversation tables. Its migration ledger contained `2026_12_01_000100_create_ai_conversation_tables` before work began. The primary database therefore required no migration. Benchmarks and write-path tests restored the existing local snapshot into a disposable PostgreSQL instance. The snapshot separately verified the same migration. The updated Python service passed its health check in the existing three-container development stack with Ollama GPU layers set to zero.

Native React, Laravel and Ollama remain the daily runtime outside Docker. The existing PostgreSQL, Redis and Python AI containers remain the Docker runtime. The benchmark uses the already available MiniLM revision and optionally makes a small native CPU-only call to the installed Qwen3 1.7B model.

## Request flow

```text
AI Assist
  ├── Search → Laravel permission and live offer checks
  │             → Python catalogue filters → keyword / MiniLM / hybrid RRF
  │             → Laravel attaches current prices and authorised availability
  ├── Technical → one reference, or ask which model
  │                → approved Laravel knowledge tool
  │                → scoped document retrieval and evidence coverage
  │                → Qwen selects extracts → deterministic validation
  │                → cited answers or source-only fallback
  └── Build intake → structured proposal → grounded requirement fields
                     → staff review → existing deterministic planner
```

### Product search

A model name embedded in a longer request can receive the existing exact-match priority. The match uses word boundaries and names that contain letters and digits. Exact matches and reciprocal rank fusion only rank already-eligible records. Laravel still computes eligible business offers using current prices, stock and access permissions. The exposed catalogue filters accept a source key and source version alongside existing category, manufacturer, socket and technical limits. Duplicate catalogue IDs from the upstream service appear once. MYR and decimal thousands such as RM 3.5k work in initial searches and price refinements.

### Technical guidance

The drawer uses the latest unambiguous named hardware reference and prefers an existing stable catalogue ID. A follow-up with multiple candidates asks which model. Retrieval uses the existing ranked evidence and can retrieve up to two additional keyword facets for a multi-part, exact-hardware question. Every facet retains the parent record and source filters. Unscoped questions keep the single retrieval pass. The document API supports explicit source key, publisher and version filters. The default uses the newest stored version per source key.

Evidence carries source, version and hardware scope. Identical passages with the same attribution are admitted once within the existing 7,000-character allowance. The generation layer verifies full quoted sentences and retrieved citation IDs. Direct socket questions and scoped multi-part questions require topical support. Conflicting express socket statements for the same hardware produce a source-only result. Questions that ask for a mandatory build compatibility decision are directed to the deterministic Compatibility Check workflow. Coverage checks establish literal and topical support. They do not establish all factual implications of the cited sentences.

### Requirements extraction

The review form still requires explicit confirmation. Structured extraction validates proposals and grounds budgets in MYR, capacities in decimal GB, hard stock requirements and clearly worded manufacturer choices. A numeric product ID can enter a retained or required list only when explicitly associated with that action. Unstated, unsupported and conflicting requirements remain for review. Existing partial updates preserve other confirmed fields.

### Redis experiment

Redis retains its application role. An in-process replay experiment measured how much MiniLM time an exact embedding cache might save using four repeated public benchmark strings. Neither arbitrary staff query text nor its embeddings enter a shared Redis cache. A future shared cache would require a scoped privacy design, TTL and keys that include the encoder revision and input normalisation version. A result cache would additionally need source and index revision and access scope. Live stock, prices and generated answers continue to be computed through their existing paths.

## Verification

Use the existing disposable test runner from the repository root. Pass the retained pre-change image ID to reproduce the baseline and a locally built candidate image ID for the updated version.

```powershell
./deploy/Test-LocalIntegration.ps1 -Archive <local-fixture-dump> -Benchmarks -AiImage <image-id>
./deploy/Test-LocalIntegration.ps1 -Archive <local-fixture-dump> -Benchmarks -PythonTests -AiImage <image-id>
```

The frozen product suite contains 16 development and 42 held-out queries. The frozen document suite contains 12 development and 42 held-out questions. The separate intake evaluation has two development and six held-out cases with a label-independent mock proposal. Existing labels were preserved.

## Before and after

Each retrieval timing is from a warm local Docker benchmark with 42 held-out inputs per mode. P@5 and Recall@5 use the frozen catalogue relevance labels. MRR is the existing evaluator's reciprocal rank across up to 20 returned items. The ranking metrics in the table were identical before and after.

| Product search | P@5 | Recall@5 | MRR | nDCG@5 | P50 before → after | P95 before → after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Keyword | 37.14% | 92.00% | 0.8810 | 0.9822 | 12.51 → 12.51 ms | 18.52 → 16.32 ms |
| Semantic | 37.14% | 92.00% | 0.9048 | 1.0000 | 26.21 → 21.99 ms | 44.90 → 28.06 ms |
| Hybrid | 37.14% | 92.00% | 0.9048 | 1.0000 | 29.09 → 26.61 ms | 39.51 → 33.98 ms |

Exact-at-1, eligible-filter accuracy and no-match accuracy remained at 100% across all three modes. A disposable PostgreSQL regression also checked an embedded exact model name and an excluded version in all three modes. The small exact-match change is useful for recognising that request form. It did not raise aggregate scores. In hybrid mode, Recall@5 stayed at 100% for the three ambiguous queries and six natural-language queries, 90% for the five technical queries and 36.46% for the four broad category queries. Hybrid medians for ambiguous and technical queries changed from 35.13 to 33.98 ms and 26.28 to 16.61 ms respectively. These small groups explain where the existing ranking still falls short. Keep keyword as the fast choice and retain hybrid as the normal mode with semantic and lexical signals. A separate cross-encoder or additional broad reranker was deferred because frozen ranking did not show a gap that justified the extra model and resource cost.

| Technical retrieval | Recall@6 before → after | MRR@6 before → after | P50 before → after | P95 before → after |
| --- | ---: | ---: | ---: | ---: |
| Keyword | 100% → 100% | 0.9394 → 0.9394 | 3.26 → 2.87 ms | 4.36 → 3.52 ms |
| Semantic | 96.97% → 96.97% | 0.9545 → 0.9545 | 20.20 → 17.66 ms | 31.45 → 21.86 ms |
| Hybrid | 100% → 100% | 1.0000 → 1.0000 | 25.63 → 18.05 ms | 62.21 → 21.22 ms |

Hybrid retained 41/42 exact-fact-and-section matches with the deterministic answer mock. The remaining miss was the two-product socket comparison (question 33). Held-out insufficient-evidence cases stayed 9/9, with zero source-only fallbacks for this particular unscoped benchmark. Accepted citations were retrieved verbatim, with zero unsupported verbatim claims by that definition. Expected-section citation precision moved from 58.21% to 59.09%. That metric counts additional cited sections as misses and is separate from a human judgment of support.

An initial universal topic check produced 31/42 correct mock answers and 11 source-only fallbacks. That version was rejected. The adopted check covers direct socket questions and scoped multi-part questions. The scoped decomposition path has separate tests for facet coverage, preserved filters and the three-call bound. Frozen document questions are unscoped and do not measure a decomposition uplift. Compatibility questions have a separate test for handoff without provider inference.

| Context, extraction and resources | Before | After |
| --- | ---: | ---: |
| Median serialized evidence size, held-out | 3,417.5 bytes | 3,417.5 bytes |
| Median retrieval plus mock generation, held-out | 27.36 ms | 18.29 ms |
| Mocked intake workflow accuracy, held-out | 3/6 | 6/6 |
| Extracted-field cases within that intake set | 1/4 | 4/4 |
| Catalogue benchmark peak process RSS | 559.7 MiB | 559.1 MiB |
| Knowledge benchmark peak process RSS | 561.3 MiB | 561.5 MiB |

Evidence size is a serialized byte proxy, not Qwen prompt tokens. Passage deduplication changes duplicate-containing fixtures, but the measured frozen set showed no median size reduction. Timing changes describe this local run and have no statistical significance estimate. The intake sample is small and includes two intentional fallback cases. Both preserved the expected manual review path.

The public-query embedding experiment observed 16 hits in 20 repeated requests and took 223.23 ms uncached versus 47.94 ms in a local replay with an exact cache. Four vectors represent 6,144 bytes as float32, excluding process memory overhead. Redis network latency, production hit rate and shared-cache invalidation were outside the measurement. No shared vector, retrieval, price, stock or answer cache was introduced.

Regression results were 165 Laravel and 99 React tests, a successful frontend build, 64 native Python tests, and all three PostgreSQL Python cases run separately in Docker. The disposable smoke suite also passed retrieval-only citations, price and inventory checks, draft replay, Redis invalidation and existing compatibility guardrails.

## Live CPU smoke

Ran two fixed requests with the existing Qwen3 1.7B model and `num_gpu=0`. The assistant returned the correct AM5 answer from one supplied evidence fixture in 7.85 seconds, with 228 input tokens and zero invalid references. Intake extracted all five expected fields in 4.88 seconds on its first attempt. `ollama ps` reported 100% CPU, a 4,096-token context and 1.9 GB reported model size. These are two smoke cases. A frozen live benchmark, live before-and-after prompt-token comparison and population-level 90% live accuracy target remain unverified. Run `python -m hardware_ai.evaluate_local_cpu_smoke` from `hardware-ai` to reproduce the smoke.

## Changed files

- Search and filters — `search.py`, `document_search.py`, `HardwareSearchController.php` and `HardwareSearch.tsx`.
- Technical assistant — `evidence_plan.py`, `rag_api.py`, `assistant.py`, `conversation-memory.ts`, `AiAssistDrawer.tsx` and `AssistantAnswer.tsx`.
- Requirements — `build_intake.py`.
- Verification — `evaluate_optimisations.py`, `evaluate_local_cpu_smoke.py`, `optimisation-evaluation.json`, `Test-LocalIntegration.ps1`, `optimisation.test.ts`, `test_build_intake.py`, `test_evidence_plan.py`, `test_knowledge.py`, `test_ollama.py`, `test_search_postgres.py`, and the Windows-safe pytest launch in `conftest.py`.
- Documentation — this report and the documentation index.
