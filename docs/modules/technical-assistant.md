# Technical Assistant

## Local setup

Use the [standard local development stack](development-environment.md). The retained database already contains the indexed knowledge base. For a fresh installation, apply the hardware migrations from the backend and index the source manifest from the repository root:

~~~powershell
$dev = @('--context','desktop-linux','compose','--env-file','.env.dev','-f','compose.dev.yml')
docker @dev exec -T hardware-ai python -m hardware_ai.knowledge data/knowledge-manifest.json
~~~

Open [Technical Assistant](http://localhost:5173/technical-assistant) or choose **Technical Assistant** in the global **AI Assist** drawer with the `products.view` permission. Saved conversations can use a previous cited hardware ID or a recent user-supplied model reference for follow-ups. See [conversation context](ai-conversations.md).

Daily development uses [Windows Ollama](local-llm.md). Set `HARDWARE_RAG_PROVIDER=none` in the private Compose configuration and recreate the AI service to use retrieval only. The existing OpenAI adapter is available to other explicitly configured runtimes.

## Request flow

```mermaid
flowchart TD
    UI[React Technical Assistant] --> Proxy[Local Nginx]
    Proxy --> Laravel[Laravel Sanctum and catalogue permission]
    Laravel --> Python[FastAPI service token]
    Python --> DB[(Knowledge tables and catalogue links)]
    Python --> Provider[Optional model selects cited sentences]
    Provider --> Validate[Verify evidence IDs and exact sentence text]
    Validate --> Python
```

The browser calls `POST /api/v1/technical-assistant` with a 3–600 character
`question`. Laravel uses its existing Sanctum session and checks the catalogue
permission, local feature flag and an eight-per-minute per-identity throttle.
FastAPI has no published host port. Its service-token-protected
`POST /knowledge/retrieve` and `POST /knowledge/answer` also accept `mode`,
`limit` (1–12), `manufacturer`, `category`, and the numeric `hardware_id`.
The UI uses hybrid retrieval with six candidates.

Keyword mode uses PostgreSQL full-text ranks. Semantic mode uses exact cosine
similarity with a 0.40 minimum. Hybrid applies reciprocal rank fusion. Filters
use verified catalogue relations before ranking. Identical normalized chunk
text is returned once. Document retrieval can be used without a generation
provider or user conversation history.

Answers return `answered`, `insufficient_evidence`, `retrieval_only` or
`provider_unavailable`. Every displayed answer sentence must match a complete
sentence in the response's retrieved context and reference that chunk. The
client renders source links and text using React escaping. Evidence sent to
the optional provider is capped at 7,000 characters. OpenAI generation has a
two-request concurrency cap per Python process, a 2-second connect timeout,
a 6-second HTTP read timeout, and at most one retry on selected transient
failures. `HARDWARE_RAG_MAX_OUTPUT_TOKENS` defaults to 550 and is clamped
to 100–800. The generation response reports actual model ID, token counts and
latency when available. Questions and evidence are not written to application logs.

The provider has no tools or write access. Retrieved text and user questions
are untrusted input. Common instruction-override strings are excluded from
generation, and explicit guarantee requests return insufficient evidence.
The LLM's choice of relevant quotes can still be wrong or incomplete.

## Document ingestion and provenance

The [source manifest](../../hardware-ai/data/knowledge-manifest.json) lists
15 official manufacturer URLs, their publisher, reviewed date, version or
snapshot label, usage decision, SHA-256, and verified catalogue external IDs.
These are independently worded factual notes with source sections and PDF
page numbers where verified. The checksum verifies the exact indexed notes
and their metadata, rather than a copy of the publisher file. Original
manufacturer pages and manuals are excluded because redistribution rights
were not verified. The original ASUS TUF B650-PLUS sources were omitted because
that exact model is absent from the imported catalogue. An unrelated Kingston
product and a restricted AMD document were excluded for the same relevance
and rights checks respectively.

For separately licensed material that may be indexed and shown to staff,
provide a local `file` relative to the manifest, its byte SHA-256, and documented
`usage_terms` including any provider-sharing permission. Explicitly set
`raw_processing_approved` after reviewing the terms. The CLI reads approved
local snapshots and does no outbound fetching. HTML extraction preserves
headings and table rows. PDF extraction preserves physical page numbers and
flags encrypted files, unreadable scans, malformed files and unsupported
formats. There is no OCR. Keep raw publisher files out of the repository and
Docker build context. When generation is enabled, the approved excerpts
also need to be eligible for sharing with the configured provider.

The PostgreSQL migration owns `hardware_documents`, `hardware_document_chunks`,
`hardware_document_parts` and `hardware_document_embeddings` in the isolated
database. The document embeddings reference the same pinned MiniLM revision
used by product search but occupy separate tables. Imports are transactional
per document, with an advisory lock to serialize concurrent writers. Repeated
imports reuse the exact source snapshot and model revision. To re-chunk that
snapshot, assign a new version. Retrieval uses the most recently ingested
version of each source key. Cross-publisher conflicts remain separate evidence.

Start with a 180-token window and 24-token overlap using the model tokenizer.
Sections are never combined across headings or pages. For this collection,
sections topped out at 90 tokens. See the measured evaluation before applying
these settings to longer material.
[Milestone 3 benchmark and resource report](technical-assistant-report.md)

## Troubleshooting

- For a missing menu item, check the isolated frontend image build flag and
  account's catalogue permission.
- For unavailable retrieval, check `docker @search ps`, `docker @search logs hardware-ai backend`
  and the knowledge migration/import output.
- For generation failures, check both model and credential configuration and
  provider limits. Retrieval-only mode works with both values empty.
- Run `docker @search stop` to stop the local stack while retaining its data.
