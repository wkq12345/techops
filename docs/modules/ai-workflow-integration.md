# AI business workflow integration

Milestone 5.7 now places the AI entry points in the [global AI Assist drawer](global-ai-assistant.md).

## Milestone 5.6 repository audit

The isolated stack already has hardware search, a normalized catalogue, compatibility checks, a read-only build planner and the Technical Assistant. Products has a hardware-search dialog beside its conventional search. Sales, Purchasing and the manual PC Builder have separate product controls. Imported catalogue mappings are maintained by the importer and fixture seeder. The Technical Assistant accepts standalone questions, and the build planner does not have a handoff into a sales order form.

This integration reuses the Laravel search, compatibility, authorization and sales services. Catalogue mapping remains separate from business prices and quantities. The PC Builder and Sales Orders share the same assistant. Product and repair context is resolved in Laravel from authorized records. The isolated environment retains the CPU-only Ollama setup and uses mocked inference in automated tests.

## Where to start

- In **Products**, use the table search for names and SKUs or **Hardware search** for a description such as “AM5 processor for a gaming PC”. Brand, price and stock filters apply to business offers. Socket, memory type and numeric specification filters apply to imported data.
- In **Sales Orders**, **Purchase Orders**, and the manual **PC Builder**, keep using the conventional product picker or open **Search by description**. Catalogue references without an active, eligible business product have no selection button.
- In **Inventories → Hardware Catalogue**, search by model or manufacturer and filter by category or mapping status. Review specifications, provenance and verification dates. Authorized staff can link, replace, or unlink a product. Mapping changes are audited separately from business prices and stock.
- In **Services → PC Builder**, open **AI build assistant**. Edit and confirm requirements, review the recommendation or select a validated alternative, and inspect specifications, prices, stock and outstanding compatibility checks. You can fill in the form manually during an inference outage.
- In **Sales Orders**, open **AI-assisted sale** or transfer a reviewed candidate from PC Builder. Select the customer, warehouse, bin, and serial or IMEI where required. Confirm the draft before creating the order.
- In **Product details**, use **Ask about this product**. On a **Repair** ticket, use the book icon. Both use the existing Technical Assistant, including citations and retrieval-only fallback. Confirm repair findings independently.
- In **Administration → AI configuration**, administrators can see runtime reachability, model, concurrency and CPU/GPU placement. This page is read-only. Deployment operators control runtime settings in the isolated configuration. The status check contacts Ollama's version endpoint and consumes no generation slot. A reachable runtime can still fail during inference.

## Integration and permission boundaries

| Surface | Access and data |
| --- | --- |
| `POST /api/v1/hardware-search` | `products.view`. Checking stock additionally requires `inventory.view`. |
| `GET /api/v1/hardware-catalogue[/{id}]` | `products.view`. The record includes source and compatibility evidence. |
| `GET` and `PUT /api/v1/products/{id}/hardware-mapping` | `products.view` and `products.update`. Mutation compares the previous mapping ID to prevent overwrites from stale forms. |
| `POST /api/v1/pc-build-agent/plan` | `sales.create`, `products.view`, and `inventory.view`. Returns candidate configurations and short-lived draft tokens. |
| `POST /api/v1/sales-orders` with `ai_build_token` and `ai_build_confirmed` | `sales.create`, `products.view`, and `inventory.view`. Runs the original sales and audit transaction. |
| `POST /api/v1/technical-assistant` with optional `context` | `products.view`. Repair context additionally requires `repairs.view`. |
| `GET /api/v1/ai-status` | Administrators only through `users.manage`. |

Each transferable build has an encrypted 30-minute token bound to the staff account. It records the part identities, prices and compatibility verification. Purchased parts populate the sales form. Retained components participate only in compatibility. At submission, Laravel locks the referenced products and checks the exact part list, mappings, prices, compatibility and available quantities. The existing transaction reserves stock at the selected bins. Changes to parts or prices require a new preview. A known incompatibility stops submission. An incomplete check can proceed after review if it remains incomplete and has no known incompatibilities. The sales audit stores a draft identifier for replay prevention. The handoff creates no payment or invoice.

Product context includes the server-resolved model and exact catalogue ID when mapped. Repair context includes device type, brand and model. Customer data, serial numbers and repair notes stay outside the assistant request. The conversation does not update repair records.

See the [implementation report and screenshots](ai-workflow-integration-report.md).

## Reproduction

The Laravel workflow suite uses SQLite in memory and mocks the AI service. The browser test intercepts JSON APIs and uses synthetic records. It generates the screenshots without writing to a database. With the isolated frontend running and Playwright installed in a Python environment, run:

```powershell
python deploy/Test-AiBusinessWorkflows.py --chromium "C:/Program Files/Google/Chrome/Application/chrome.exe" --screenshots docs/modules/ai-workflow-screenshots
```

Keep the existing CPU-only settings and local Qwen3 1.7B model during this milestone. See the [Ollama runbook](local-llm.md).