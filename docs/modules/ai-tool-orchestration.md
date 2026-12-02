# AI tool orchestration

Milestone 5.9 uses the existing AI Assist drawer to select and run approved TechOps tools. Staff use the same assistant from Product Search, PC Builder, Compatibility Check, Technical Assistant, Sales Help and Repair Help.

## Prerequisite audit

Milestone 5.7 provides the global drawer, category permissions and page launch context. Milestone 5.8 adds owner-scoped conversations, versioned writes, confirmed requirements and stable configuration selections. Those features supply context for follow-ups. The 5.8 conversation migration is verified in disposable databases. A development database that has yet to run it needs the existing Laravel migrations for saved chats.

Laravel already enforces business search eligibility, resolves product and repair context, validates hardware combinations and checks prices and stock during build planning. Python supplies hardware retrieval, cited document retrieval and structured intake through the existing Qwen provider abstraction. Qwen can propose build requirements for review. Tool names and arguments are selected by application code. Existing 5.8 conversation cases and the PC Builder benchmarks remain in place.

## Architecture

```text
AI Assist drawer (React)
  current message + page context + confirmed requirements
       |
       +--- owner-scoped conversation endpoints -> PostgreSQL
       |
       +--- structured build intake -> existing Laravel/Python provider
       |
       +--- POST /api/v1/ai-tools/execute (Laravel)
                | Sanctum, permissions, schemas, rate limits and budgets
                |
                +--- Hardware search and technical guidance -> Python AI
                |       existing retrieval, provider and fallbacks -> Ollama
                |
                +--- Product facts, compatibility, build and draft preview
                        Laravel business checks -> PostgreSQL
                        rate counters -> configured Laravel cache
                        
Sales form -> explicit staff confirmation -> existing sales transaction
```

Primary development keeps native React, Laravel and Ollama, with PostgreSQL, Redis and the Python hardware AI service in the existing Docker project.

## API contract

Send a JSON object with a list of one to three calls. A call contains an approved `tool` and an `arguments` object. Example:

```json
{
  "calls": [
    {"tool": "get_prices", "arguments": {"product_ids": [12, 24]}},
    {"tool": "check_stock", "arguments": {"product_ids": [12, 24]}}
  ]
}
```

The response lists outcomes in request order under `data`. Each outcome includes `tool`, integer HTTP `status`, result `data` or null, `executed`, and `duration_ms`. One call returns its outcome status as the HTTP status. A validated batch returns HTTP 200 with individual outcomes, including partial failures. Invalid envelopes and missing permissions fail before execution. Nested validation in the business handlers can fail an individual call. Responses use `Cache-Control: no-store`.

| Tool | Accepted arguments | Result | Permissions beyond `products.view` | Effect / deadline |
| --- | --- | --- | --- | --- |
| `search_products` | `query` up to 300 characters, optional `mode` (keyword, semantic, hybrid), `limit` 1–20, existing hardware-search `filters`, optional `sort` (price_asc, price_desc, name) | Hardware hits with current eligible offers and specifications. Sort applies to returned matches. | `inventory.view` when requesting stock filtering | Read / 9 s |
| `get_product_details` | `product_ids` containing one positive ID | Product name, SKU, status, description and tracking type | — | Read / 3 s |
| `check_stock` | 1–8 unique `product_ids` | Live available quantity by product across active locations. Unknown if the product is untracked. | `inventory.view` | Read / 3 s |
| `get_prices` | 1–8 unique `product_ids` | Current MYR selling price per active product | — | Read / 3 s |
| `validate_compatibility` | `items` up to 24, optional `bios_version` and `scope` (build or relationships). An item selects one product or catalogue ID, quantity 1–24, optional category. | Status, verified flag, findings, items and pricing | `sales.create` | Read / 6 s |
| `generate_pc_build` | Existing planner `requirements` object and boolean `confirmed: true` | Planner status, actual steps, candidate and alternatives when available | `sales.create`, `inventory.view` | Preview / 21 s |
| `find_alternatives` | Compatibility selection, `replace_index`, optional `in_stock`, `max_budget`, `cheaper`, `min_vram_gb` and `manufacturers` | Up to eight engine-ranked replacement options. Cheaper GPU follow-ups require a verified candidate and a lower current unit price. | `sales.create`; `inventory.view` for stock filtering | Read / 8 s |
| `retrieve_knowledge` | `question` up to 600 characters, optional `context` with product or repair ID or optional `hardware_id` | Answer status, claims and HTTPS citations, or retrieval-only or insufficient-evidence result | `repairs.view` for repair context | Read / 132 s |
| `compare_products` | Exactly two distinct references in `parts`, each with `catalogue_id` and optional mapped `product_id` | Current names, categories and catalogue specs | — | Read / 3 s |
| `prepare_sales_draft` | Existing signed `sale_draft` and boolean `confirmed: true` | Revalidated signed preview and purchased product IDs and quantities | `sales.create`, `inventory.view` | Draft preparation / 8 s |

The registry enforces argument names and result shapes. Existing search, compatibility, build and technical handlers validate nested values. API consumers should handle 401, 403, 404, 413, 422, 429, 502, 503 and 504. The tool API never accepts a URL, SQL statement, executable command or handler name as an execution target.

## Routing and execution

The drawer uses the selected task and authorised context to decide between search, technical retrieval, compatibility, and structured build intake. Recognised follow-ups use earlier stable IDs or confirmed requirements. An ambiguous reference requests an explicit product, configuration or input. Build requirement edits require another review before planning. Search refinements carry prior hard filters forward.

Keyword, semantic and hybrid mode comparison runs three read calls in one request. Batches have a combined advertised budget of 27 seconds and execute sequentially. A tool that cannot fit is skipped. Preview and draft calls run individually after explicit confirmation. The existing planner handles bounded candidate generation, catalogue and inventory reads, compatibility checks and live price verification. The PostgreSQL adapter bounds individual statements at 2.5 seconds. Internal HTTP timeouts and the planner’s own search bound remain in effect. Request deadlines are checked between calls and when handlers return. PHP does not preempt a running handler. Cancelling in the browser stops waiting for a result.

The new endpoint applies a route limit and per-user limits for knowledge, build, compatibility and product calls. Existing manual endpoints retain their rate limits and feature flags. There are zero automatic orchestration retries. Provider retries, circuit breaker, concurrency lock and retrieval/manual fallbacks remain in the existing services.

Draft revalidation checks the owner, expiry, nonce, selected products, current mappings, compatibility, price and stock. Repeating a valid preview returns the same signed draft without a business write. Final submission still occurs in the existing Sales form, which validates locations, order confirmation and replay inside its existing workflow. Conversation storage strips preview tokens and restored chats require a fresh preview for hand-off.

## Reproduction and scope

Run the Laravel and React suites and the existing disposable Docker integration runner with its approved local snapshot. The browser workflow exercises AI Assist, completion labels, and staff-confirmed draft transfer using synthetic API fixtures. The screenshots show the tool result in [light mode](ai-tool-screenshots/tool-results-light.png) and [dark mode](ai-tool-screenshots/tool-results-dark.png).

The held-out routing sample is synthetic. It measures deterministic follow-up recognition, with independent tests for search refinement, confirmation, bounded execution and permission checks. It does not measure open-ended LLM intent or compare native Qwen tool calling. The cheapest-replacement path is deliberately conservative with retained items, incomplete checks, or a limited shortlist. It returns options for review. A new build is needed after reopening a chat if the signed preview is gone. Business totals and available inventory can still change until the normal Sales transaction revalidates them.

## Verification and evaluation

| Check | Result |
| --- | --- |
| Held-out deterministic routing | 20 of 20 expected labels in 0.65 ms total for the pure router, with four distinct development examples. Includes positive routing and intentional fall-through to the existing category or clarification. |
| Constraint preservation | Tested RAM revision retained the existing budget, VRAM and hard stock constraint. Stock refinement retained the budget and category. The disposable planner returned seven in-stock lines for RM 5,295 against a RM 6,500 cap. Candidate compatibility was explicitly unresolved. |
| Argument and permission checks | Four unsupported tool names rejected. Tests cover unknown fields, overlong batches, mixed preview batches, false confirmation, duplicate IDs, guest access, denied stock/repair access and unauthorised batch preflight. The permission test observed zero upstream calls. |
| Repeated drafts | Two valid preview calls returned the same data and created zero orders. The feature suite also rejects foreign tokens, changed price and lost stock. Normal Sales submission creates an order only after the explicit form action. |
| Partial failures | A two-call test kept the successful result, returned a safe 503 for the failing call and sent no retries. Knowledge calls hit the configured limit after eight upstream calls. |
| PostgreSQL timing | 10 sequential requests with price and stock tools for seven products each. All 10 completed, with 2.0 calls/request and 0/20 failures. P50 23.07 ms, P95 26.77 ms. Measured through Laravel’s HTTP kernel in the disposable test container. |
| PHP resource use | Peak allocator memory was 32 MiB for the smoke process, with no increase during the timed batch. This excludes Redis, browser, AI-service RAM and live LLM inference. |
| Regression coverage | Laravel 165 tests, React 96 tests and a successful frontend build. Python native run passed 59 and skipped 3. All 3 PostgreSQL integration tests passed separately in Docker, including CPU document retrieval. Browser workflows used synthetic API responses. |
| Disposable environments | PostgreSQL/pgvector, Redis, and Python integration passed. Fixture seeding produced 70 mapped development products and zero duplicate additions on the second run. Keyword, semantic and hybrid search passed eight filter scenarios each. |

The evaluation measures specific demonstrated routes and invariants. It does not establish an end-to-end completion rate across live open-ended requests or a native tool-calling baseline. The browser workflows use fixtures and therefore does not measure provider latency. Database statement limits are per statement, while overall tool limits rely on cooperative bounds and discarding late results.

## Modified file inventory

- Backend routing and implementation: `backend/routes/api.php`, `AiToolController.php`, `AiToolRegistry.php`, `AiConversationController.php`, and `TechnicalAssistantController.php`.
- React: `AiAssistDrawer.tsx`, `AssistantAnswer.tsx`, `conversation-memory.ts`, `tool-client.ts`, `tool-intent.ts`, `ai-assist.css`, `HardwareCompatibility.tsx`, and `PcBuildAgent.tsx`.
- Verification: `AiToolTest.php`, `AiBusinessWorkflowTest.php`, `PcBuildAgentSmoke.php`, `TechnicalAssistantSmoke.php`, `AiAssistDrawer.test.tsx`, `tool-intent.test.ts`, `tool-intent-evaluation.json`, `deploy/Test-AiBusinessWorkflows.py`, and `deploy/Test-LocalIntegration.ps1`.
- Documentation: this page, the documentation index and the light and dark tool-result screenshots.
