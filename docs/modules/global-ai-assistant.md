# Milestone 5.7 — Global AI Assistant

Select **AI Assist** beside the theme toggle on an authenticated TechOps page. The drawer opens at 420 px on desktop. Drag its left edge, use the arrow keys on the resize handle, or use **Expand assistant** to adjust the width. On narrow screens it overlays the workspace. Launching it from a business dialog keeps the dialog and its form underneath the assistant. Press Escape or use **Close assistant** to return to the workspace.

## Workflows

| Category | Behavior |
| --- | --- |
| PC Builder | Sends a free-text request to the existing intake endpoint. Review and edit the extracted budget, usage, stock policy and component requirements before generating. The result shows existing prices, stock, budget remaining and findings. Apply the components to a new PC Build or open the existing sales draft. |
| Product Search | Uses the existing keyword, semantic and hybrid endpoint. The composer supports explicit filters and three-mode comparison in development. Mapped business products can be viewed or handed off. Catalogue-only entries remain references. |
| Compatibility Check | Calls the deterministic validation and alternatives endpoints for selected components. A current PC Build or generated preview can prefill those components. Findings are grouped by status. Applying a replacement requires another check and can prefill the manual PC Build form. |
| Technical Assistant | Shows generated claims with their citations, available source excerpts in retrieval-only mode, or an insufficient-evidence response. |
| Sales Help | Offers product search and build planning according to the account’s permissions. Transferred products or configurations populate the normal sales form. Laravel applies stock, price, permission and transaction checks at submission. |
| Repair Help | Offers cited guidance, replacement search and compatibility checks where the account has the corresponding permissions. Suggestions are reference material for the technician. |

The initial category follows the page, and the category selector preserves earlier results. Use **Search by description** in a product picker to apply a result to that specific draft line. Use **Ask about this product** or the repair row action to attach a record reference. Record context is sent only when a matching request is submitted. A technical request sends the record type and ID. The backend resolves the hardware context under existing access checks. Leave customer details out of prompts.

## Frontend architecture

- `AiAssistProvider` wraps the authenticated shell and keys the assistant by staff user ID. `AiAssistButton` uses the shared button component. The drawer owns the composer, category and task selection, conversation state, resize and request cancellation.
- Before Milestone 5.8, the session retained up to 20 turns in memory, including their structured cards and explicitly selected context. Switching tabs in the app, closing the drawer or changing categories preserves those turns. Sign-out, identity changes and page reloads clear them. **New chat** and **Clear chat** confirm before discarding an existing conversation.
- The assistant calls existing Laravel APIs. The compatibility form, product selector, PC Builder form and sales form retain their established validation. Neither the search result nor a generated configuration saves a business record by itself.
- A cancelled request stops the browser from awaiting its result. The current API has no server-side cancellation contract for active generation. Existing inference and endpoint timeouts continue to apply.
- Natural-language search extracts a limited set of supported filters. Use explicit controls for strict limits. Wi-Fi remains a ranking cue because the current search API has no validated wireless filter. A compatibility replacement can be applied to a manual PC Build. Regenerate the plan to obtain a fresh sales token for a different part list.

See the [Milestone 5.8 guide](ai-conversations.md) for saved history and follow-up behavior.

## Verification and screenshots

- React: 87 tests passed in 15 files. TypeScript and Vite build passed. Vite still reports the existing large-bundle warning.
- Chrome on native Vite with intercepted APIs and synthetic records. Verified contextual product picking in three forms, drawer resizing, history across navigation, sales confirmation, repair context, fallback, logout and narrow-screen overflow.
- Laravel: 150 passed with 768 assertions in SQLite memory. The disposable PostgreSQL runner recreated 70 mapped products, passed the stock-aware search, compatibility, RAG fallback and build planning checks, and passed both real pgvector tests.
- The native stack is unchanged. The primary development database was left outside the fixture run. Screenshots show the actual application with synthetic API responses. The brief’s mockup image was unavailable, so the drawer uses the existing TechOps design system.

[Light theme](ai-assist-screenshots/ai-assist-light.png) · [Dark theme](ai-assist-screenshots/ai-assist-dark.png) · [Sales draft](ai-assist-screenshots/sales-draft.png)


## File inventory

| Area | Files |
| --- | --- |
| Shell, navigation and legacy deep link | `frontend/src/App.tsx`, `components/layout/DashboardLayout.tsx`, `components/layout/navigation-config.ts`, `features/assistant/AssistantEntry.tsx` |
| Shared drawer | `features/assistant/AiAssistProvider.tsx`, `AiAssistButton.tsx`, `AiAssistDrawer.tsx`, `assistant-categories.ts`, `SearchControls.tsx`, `AssistantAnswer.tsx` and `ai-assist.css` |
| Workflow integration | `features/resources/ResourcePage.tsx`, `ProductDetails.tsx`, `CategoryProductPicker.tsx`, `HardwareSearch.tsx`, `HardwareCompatibility.tsx`, `PcBuildAgent.tsx`, `PcBuildCreateForm.tsx`, `SalesOrderCreateForm.tsx`, `PurchaseOrderCreateForm.tsx` and `styles/workspace.css` |
| Tests | `AiAssistDrawer.test.tsx`, `TechnicalAssistant.test.tsx`, `HardwareSearch.test.tsx`, `PcBuildAgent.test.tsx` and `deploy/Test-AiBusinessWorkflows.py` |
| Documentation | Module index, global assistant, hardware search, Technical Assistant, PC Build Agent and AI workflow guides, plus the screenshots above |

The standalone `TechnicalAssistant.tsx` component and its stylesheet were removed. The old inline PC Build assistant, Sales Help modal, Hardware Search modal, and embedded product and repair conversations now open the same drawer. Existing manual entry points stay in their original forms.
