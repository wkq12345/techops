# Milestone 5.6 implementation report

Milestone 5.6 connects the existing AI features to the isolated TechOps business workspace. The [integration audit and workflow guide](ai-workflow-integration.md) describes the architecture, entry points and permission checks.

## Verification

| Check | Result |
| --- | --- |
| Laravel regression suite | 150 passed, 768 assertions in disposable SQLite |
| React regression suite | 82 passed |
| Python regression suite | 59 passed. Three optional PostgreSQL tests were skipped in this run. |
| Chromium workflow exercise | Passed with intercepted API responses and synthetic data |
| Isolated Compose image builds | Frontend, Laravel and FastAPI built and started |
| Read-only checks using the isolated PostgreSQL database | Mapped catalogue pagination returned 25 rows. Hybrid Ryzen search returned 20 matches. The database retained 126 catalogue records, 70 mappings and 126 embeddings. |
| Authorization | Unauthenticated catalogue and AI status requests returned HTTP 401 through the proxy. Staff permission and administrator-only access were verified in Laravel tests. |
| Inference configuration | Ollama answered its version check. The AI service reported Qwen3 1.7B, zero GPU layers and one concurrent request. |

The browser run covered the shared product selector in purchasing, sales and manual PC Builder, AI build review and alternative selection, handoff into a sales draft, explicit creation, contextual assistance, catalogue mapping, provider fallback and access restrictions. The Laravel test separately exercised the actual sales transaction with test stock. Unconfirmed, changed, stale and replayed requests were rejected. A confirmed request created one order and an audit entry and reserved seven stock units. No payment was created.

## Screenshots

Screenshots show browser-rendered screens with synthetic API fixtures.

- [PC Builder in light mode](ai-workflow-screenshots/pc-builder-light.png)
- [PC Builder in dark mode](ai-workflow-screenshots/pc-builder-dark.png)
- [AI sales draft before approval](ai-workflow-screenshots/sales-draft.png)
- [Hardware Catalogue mapping](ai-workflow-screenshots/hardware-catalogue.png)
- [Product Technical Assistant fallback](ai-workflow-screenshots/product-technical-assistant.png)
- [Repair Technical Assistant fallback](ai-workflow-screenshots/repair-technical-assistant.png)

## Remaining limits

- Hybrid results use imported hardware and its product mappings. Conventional keyword search covers the rest of the business catalogue. Hardware filters reflect imported data.
- Drafts are held in the current workspace and expire after 30 minutes. Closing the draft or refreshing the browser requires generating another. Active drafts lock part identities and quantities for revalidation. Staff can return to the planner for a different configuration or start a manual order.
- Missing BIOS, cooler or exact-board evidence can still leave a configuration unverified. Staff must review the unresolved checks before approving the sale.
- Runtime status reports reachability and fallback state. Configuration changes still require the existing host or Compose settings. GPU inference remains paused.
- The isolated database currently holds zero user accounts. Browser sign-in was simulated. The read-only route checks used a test identity in the PHP process. To open the local UI with a real account, provision an isolated staff account using the [existing setup guide](hardware-search.md). The milestone added no user records.
- The build retains Vite's large-chunk warning. The frontend install reported seven dependency audit findings without package changes in this milestone.

The native Windows database, original Docker volumes, AWS resources, existing models and frozen evaluation datasets were preserved. The checks issued no paid calls or GPU inference. No production deployment or training jobs were started.
