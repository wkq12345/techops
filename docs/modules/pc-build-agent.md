
# AI PC Build Assistant

Open **PC Builder → AI build assistant** in the local TechOps workspace at `http://localhost:5173`. Sign in with an account that can create PC builds and view products and stock. Enter the customer's usage, maximum budget in RM, whether every purchased part must be in stock, and any minimum specifications. For example, enter “Gaming PC under RM 6500. Purchased components must be in stock. At least 32 GB RAM.”

Review every extracted field. Use the form to correct quantities in GB, identify required or retained business products, or enter manufacturer requirements and preferences. Confirm the requirements before generating a preview. Editing a field invalidates the confirmation and preview. To revise a request in natural language, provide the complete revised request. The assistant has no conversation history. Manual PC Builder remains available from the same page.

Use the [global AI Assist drawer](global-ai-assistant.md) to select PC Builder from any permitted page.

## Local setup and access

Start the [standard local development stack](development-environment.md) with the existing Windows Ollama model. In the daily database, use exact mappings for eligible development products. To verify a populated build and sales workflow, use the disposable fixture runner in the same guide.

Laravel and FastAPI enable `HARDWARE_BUILD_AGENT_ENABLED`, and Vite enables `VITE_PC_BUILD_AGENT` in development. Laravel requires `APP_ENV=local`. Python uses the internal bearer token and reaches Ollama through `host.docker.internal:11434`. The service falls back to manual requirements review if inference fails.

## API

Both Laravel routes require Sanctum and the `sales.create`, `products.view`, and `inventory.view` permissions. The isolated runtime uses a process lock to allow one request at a time and returns HTTP 429 when busy. The routes also declare Laravel's per-user throttle. Disabled access returns 404. Invalid requests return 422.

| Endpoint | Request | Successful response under `data` |
| --- | --- | --- |
| `POST /api/v1/pc-build-agent/intake` | `request` with 3–1,200 characters | `review`, `clarification`, `manual_review`, or `restricted`, with questions, attempts, available structured requirements and tool summaries |
| `POST /api/v1/pc-build-agent/plan` | `confirmed: true` and `requirements` | `candidate` with a preview and alternatives, or `infeasible`, `search_limit`, or `recheck_failed` with an explanation |

The requirements object contains `max_budget`, `currency` (MYR), `usage` and `in_stock`. It accepts optional `min_ram_gb`, `min_storage_gb`, `min_vram_gb`, `required_ids`, `retained_ids`, `manufacturers` (entries with `category`, `name` and `required`) and `preferences`. For a known product, select it in the review form or explicitly reference its business product ID. The plan rejects invalid mappings, conflicting IDs, and more than one pinned part in a category.

## Architecture and controls

FastAPI validates Ollama output with Pydantic and checks key requirements against the source text. Intake permits at most two model attempts within roughly 14 seconds. It shares one local inference slot and the Ollama circuit breaker with the Technical Assistant. See [local inference controls](local-llm.md) for CPU settings, retries and fallback. A user confirms all fields before Laravel starts planning.

Laravel controls all tools. The workflow reads eligible mapped products and stock, optionally ranks those results with existing hybrid catalogue search, and then searches CPU, GPU, motherboard, RAM, storage, PSU and case combinations. It prunes over-budget combinations and known incompatibilities. The solver stops after 12,000 nodes or 1.5 seconds, and a truncated unsuccessful search reports `search_limit`. When ranking candidates, it prefers fewer unresolved mandatory checks, then more matching manufacturer preferences, then lower price, then better hybrid ranking. Free-text preferences appear for review. The workflow uses explicit manufacturer preferences for ranking.

Laravel rechecks up to three candidates against current prices, stock, and the compatibility engine. It may retrieve up to two technical references tied to the selected GPU from the existing knowledge base. Technical references support the preview independently of the compatibility decision. Optional Python lookups have short timeouts and a deterministic fallback. Fixed tools log the tool name, outcome and elapsed time. Model output cannot invoke tools, access SQL, choose a network destination, or create business records.

## Quotation preview and verification

Each line shows the mapped business product, quantity, stock status and current unit price. Retained parts participate in compatibility without contributing to purchase price or requiring stock. The subtotal is before tax and excludes shipping. Availability is a snapshot across locations. It creates no reservations, quotations or orders. Any future persistence must require a separate approved operation, verify permissions on the server, and recheck prices and inventory.

The seven supported categories omit CPU coolers. The compatibility engine reports unknown checks for missing evidence such as exact BIOS support, cooler fit and GPU cable clearance. An unknown mandatory check prevents full verification. An eligible candidate can therefore include checks the operator must resolve before purchase.

See the [evaluation report](pc-build-agent-report.md) for benchmark results and limitations.
