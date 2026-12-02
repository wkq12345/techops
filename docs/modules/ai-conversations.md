# Milestone 5.8 — AI Assist conversations

Use **AI Assist → Conversation history** to reopen a saved chat or rename the active one. **New chat** starts a separate conversation when you send a turn. **Clear chat** asks before deleting the active conversation. The header displays the selected page context and the saved conversation title separately. Closing the drawer keeps the current chat. Signing out clears the browser session state.

## Existing implementation audit

Milestone 5.7 supplied the six-category drawer, a short in-memory history, structured result cards, AI intake and deterministic planning, stock-aware product search, compatibility checks and cited RAG. React opened API requests independently. Laravel already checked permissions and enforced sales reservations, pricing and draft validation. The Python service already had bounded Ollama inference, a 4096-token default, retrieval-only fallback, circuit breaking and an unchanged MiniLM encoder. PostgreSQL stored business data, catalogue mappings, vectors and knowledge sources. Redis backed existing local cache, locks and throttling. There was no saved-chat schema. The prior search, RAG and builder evaluation fixtures remain unchanged.

## Persistence and revision handling

- Migration `2026_12_01_000100_create_ai_conversation_tables.php` creates `ai_conversations` (owner, title, revision, timestamps and JSONB working state) and `ai_messages` (parent, turn UUID, JSONB payload and timestamps). An owner index supports the history list. The per-conversation UUID index prevents duplicate turn rows.
- Authenticated `/api/v1/ai-conversations` routes list, create, retrieve, rename and delete chats. POST `/{id}/messages` writes a turn. Every lookup includes the authenticated owner. Permission checks also apply to restricted turns when loading saved data.
- Laravel uses a short transaction and a row lock per append. Exact replays return the current revision, independent stale writes return 409, and the browser offers retry and explicit saved-chat recovery. Existing generation limits still apply. Messages use one record per user turn and its result or failure.
- The history view loads the latest 50 turns, with 20 conversations per history page. Confirmed requirements are stored independently from the recent-turn window. Each submission is capped at 1,200 characters and each persisted payload plus state at 96,000 bytes. Chat text is visible to the account that submitted it. Keep credentials and customer details out of prompts.

## Working context and authority

| Workflow | Follow-up behavior |
| --- | --- |
| PC Builder / Sales Build | Begin with existing structured intake. Follow-ups apply explicitly named budget, RAM, storage, VRAM, stock or manufacturer changes, including removal. Ambiguous requests prompt for clarification or manual editing. Confirm before running the existing planner again. Saved state retains requirements, part IDs and compatibility findings; sales tokens are excluded. |
| Product Search / Sales Search / Repair Search | Reuse the last query and retain unchanged filters for supported refinements. The first-two comparison uses stable catalogue IDs and displays specifications. Sales drafts require a fresh result and explicit approval. |
| Compatibility Check / Repair Compatibility | Reopen a validated configuration from the saved component set and use the same deterministic checker and replacement workflow. Rerun validation after editing components. |
| Technical Assistant / Repair Guidance | Reuse an authorized record ID, an unambiguous hardware ID from prior citations, or a bounded model reference extracted from recent user questions. Laravel resolves IDs, and the existing RAG pipeline retrieves fresh supporting evidence. Earlier answers remain display history. |

Initial intake uses at most 1,200 characters. Follow-up requirement edits and search refinements use deterministic parsing and consume zero Ollama context tokens. Technical context considers the last three eligible user questions, takes at most two recognized model names, and sends a question of at most 600 characters. The existing Python RAG uses six retrieved sections by default, a 7,000-character evidence-selection budget and the existing 4,096-token model context. Current page context is attached only for supported workflows. Search or build actions continue to use current business services. Restored search snapshots offer no direct add-to-order action. Existing Laravel stock, price, permission and compatibility validation applies at order submission. Chat actions do not write business transactions.

## Local enablement and verification

The migration was tested on disposable SQLite and PostgreSQL 18 with pgvector. The primary development database was left untouched. To enable saved chat history in a chosen local database, apply the existing Laravel migration workflow after confirming the target. The frontend reports a save error until the table migration is applied.

| Check | Result |
| --- | --- |
| Deterministic follow-up evaluation | Development 4/4. Held out 15/15 on the supplied synthetic fixture, including 60/60 unchanged held-out requirement fields. Three held-out ambiguous, injection or invalid-value cases asked for clarification. |
| Deterministic latency | Held-out parser P50 approximately 0.007 ms and P95 approximately 0.15 ms in one local run. These measurements exclude network, rendering, retrieval and inference. |
| Context selection | Regression tests bound a 73-entry synthetic history to its three latest eligible turns and exercise stable citation hardware selection and ambiguity handling. |
| Persistence and authorization | Ownership, listing, rename, deletion, duplicate retry, stale revision rejection, protected repair context and state validation passed. Disposable PostgreSQL verified both JSON columns as JSONB. |
| Provider and business safeguards | Existing disposable PostgreSQL workflows passed fresh stock filtering, deterministic compatibility, PC Builder fallback to manual review, Technical Assistant retrieval, and both real pgvector model cases. AI sale acceptance remained explicit. |
| Regression | 93 React tests and 159 Laravel tests passed. The production frontend build passed with the existing large-bundle warning. |
| Chrome | Saved, renamed, reloaded, refined and deleted a conversation through the actual frontend with mocked APIs. |

Run the evaluation with `pnpm test src/features/assistant/conversation-memory.test.ts --reporter=verbose` from `frontend`. Development and held-out cases are in `frontend/src/features/assistant/conversation-evaluation.json`. This small, project-authored fixture measures supported follow-up patterns. It does not establish general language accuracy. Provider-failure paths were verified in mocked and retrieval-only scenarios. No live multi-turn Ollama latency, token counts or population fallback rate were measured. Some arbitrary phrasing still needs explicit edits. History older than the latest 50 turns is stored but is not displayed. Saved compatibility follow-up carries mapped business products; catalogue-only selections must be selected again.

[Light screenshot](ai-conversation-screenshots/conversation-light.png) · [Dark screenshot](ai-conversation-screenshots/conversation-dark.png)

## Implementation paths

- Laravel: `backend/app/Http/Controllers/Api/V1/AiConversationController.php`, `TechnicalAssistantController.php`, `backend/app/Models/AiConversation.php`, `AiMessage.php`, and `backend/routes/api.php`.
- Frontend: `frontend/src/features/assistant/AiAssistDrawer.tsx`, `use-conversation.ts`, `conversation-api.ts`, `conversation-memory.ts`, `AssistantAnswer.tsx` and the existing PC Builder and compatibility components.
- Tests: `backend/tests/Feature/Operations/AiConversationTest.php`, `TechnicalAssistantTest.php`, `frontend/src/features/assistant/conversation-memory.test.ts`, `AiAssistDrawer.test.tsx`, and the browser and disposable integration runners under `deploy`.
