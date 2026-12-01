# Hardware search

The Products workspace opens the Product Search category in the [global AI Assistant](global-ai-assistant.md). It accepts natural-language queries alongside the existing product
table search. Comparison mode runs keyword, semantic and hybrid retrieval with
the same query and filters and displays their top five results.

## Local setup

Start the [local development stack](development-environment.md) and sign in at [TechOps](http://localhost:5173). Hardware search and comparison are enabled in Vite's development configuration. Price and stock filters require a qualifying business product linked to a catalogue part. See the [catalogue mapping guide](hardware-catalogue.md).

For an intentionally empty AI schema, the catalogue guide explains ingestion. Build search embeddings from the repository root after the catalogue import:

~~~powershell
$dev = @('--context','desktop-linux','compose','--env-file','.env.dev','-f','compose.dev.yml')
docker @dev exec -T hardware-ai python -m hardware_ai embed
~~~

## Architecture

React posts to Laravel at `/api/v1/hardware-search`. Laravel validates the
request and applies Sanctum auth and `products.view`. Access to inventory
availability or stock filtering also requires `inventory.view`. Laravel reads
current mapped offers, selling prices and stock and passes the eligible
catalogue IDs to Python. Python applies the remaining structured filters in
PostgreSQL before ranking. Laravel validates the result shape and determines
which offer fields are returned.

The endpoint accepts `query`, optional `mode`, `limit` from 1 to 50 and
`filters`. Supported filters are category, manufacturer, socket, memory type,
numeric spec bounds, minimum/maximum selling price, in-stock flag, product
status and product type. Missing values are null. Rows with unknown numeric
specs or unknown availability fail their corresponding mandatory filters.

The internal FastAPI `POST /search` requires the Compose service token.
Its result includes catalogue ID, external ID, linked product ID where present,
model, category, manufacturer, specifications, score, mode and source metadata.
Prices and inventory responses come from Laravel. The application uses a
one-second connect timeout, eight-second HTTP timeout and a three-second SQL
statement timeout. When search is unavailable, the existing Products search
still works. The hardware modal and comparison are enabled by the flags in `frontend/.env.development`.

## Embeddings and ranking

The search image contains the Apache-2.0 MiniLM model with revision
`1110a243fdf4706b3f48f1d95db1a4f5529b4d41`. Sentence Transformers runs on CPU
with local safetensors weights and loads once per API process.
[Pinned all-MiniLM-L6-v2 model card](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/1110a243fdf4706b3f48f1d95db1a4f5529b4d41)

The text builder includes the catalogue name, manufacturer, category and
published specifications. TechFuelHQ calls its performance tiers editorial
estimates, so they are excluded from embedding input. Existing specs and
provenance are retained. Prices and quantities never enter the text.
[Publisher dataset documentation](https://techfuelhq.com/data/pc-part-prices-2026/)

The Laravel search migration declares one `vector(384)` row per hardware
record. The CLI skips records when text checksum, model and revision match. It
updates changed rows in one transaction. Keyword search uses weighted
PostgreSQL full-text search. Semantic mode uses exact cosine similarity with a
0.30 score threshold. Hybrid fuses both rankings with reciprocal rank fusion
and k=60. All three modes prioritize exact identifiers and model names after
filters. The scores use different scales across modes.

## Evaluation

### Milestone 2.5 business fixtures

Run the [disposable integration runner](development-environment.md#disposable-integration-tests-and-mapped-products) to restore the catalogue, seed mapped offers twice and verify live search.

The seeder requires local mode, explicit opt-in and the Docker PostgreSQL
identity `techops_search` at `postgres`. It creates ten offers in each category
using the imported v2.3.0 release. It skips GPU family references and records
without a source URL. Products use `SYN25-` SKUs and synthetic descriptions.
Two suppliers, one warehouse, a category tree and stock from normal inventory
adjustments are created for evaluation. Prices are synthetic MYR values and
stock quantities are synthetic units. No purchase orders or sales are created.

The seeder uses a transaction and an advisory lock. It adds initial stock only
for newly created fixture products. Repeats reuse products and mappings and
preserve subsequent edits to fixture stock and prices. An occupied fixture SKU
or conflicting mapping stops the transaction. Out-of-stock fixtures have no
positive stock balance. The smoke test exercises the actual Laravel-to-Python
search path with temporary staff credentials whose transaction is rolled back.

### Retrieval benchmark

```powershell
docker @dev exec -T hardware-ai python -m hardware_ai evaluate --split dev
docker @dev exec -T hardware-ai python -m hardware_ai evaluate --split held_out
```

The evaluator compares fixed catalogue judgments and separately named synthetic
offer fixtures. It does not insert offer data. The PostgreSQL integration tests
are opt-in through `HARDWARE_RUN_PG_INTEGRATION=1` and guard the database name and
host. The standalone Python tests use temporary SQLite fixtures.

[Verification and measured search results](hardware-search-report.md)

