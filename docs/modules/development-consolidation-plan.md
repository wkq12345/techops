# Local development consolidation decision

The [local development guide](development-environment.md) records the approved architecture and startup workflow.

The Windows-source development records were restored into the primary Docker database with the AI catalogue and vectors. Original Docker operational records and synthetic offers were experimental. The final plan keeps the primary volume and private backup, recreates the fixtures on demand, and removes the old projects. The native Windows PostgreSQL service remains outside the daily TechOps connection.

## Cutover results

- Primary archive: `backups/local-cleanup-20261130-000226/techops-dev.dump`. The archive listing, SHA-256 comparison and restore in disposable PostgreSQL passed.
- Retained PostgreSQL 18.7 and pgvector 0.8.7 in `techops-dev_primary-postgres`. TechFuelHQ 2.3.0 (CC BY 4.0) counts were 126 catalogue records, 126 hardware embeddings, 15 documents, 18 document chunks and 18 document embeddings. Category counts were CPU 30, GPU 25, motherboard 16, RAM 13, storage 15, PSU 12 and case 15.
- Daily containers are `techops-dev-postgres-1`, `techops-dev-redis-1` and `techops-dev-hardware-ai-1`. They use `techops-dev_default` and the images `pgvector/pgvector:0.8.7-pg18`, `redis:7.4-alpine` and `techops-dev-hardware-ai:latest`.
- Removed 12 containers across `techops`, `techops-search`, `techops-integration` and the old `techops-dev` backend. Also removed the three old project networks, three experimental PostgreSQL volumes, the old Redis anonymous volume, nine obsolete application image tags and the unused PG17 pgvector image. Shared deployment base images, Kubernetes and unrelated Docker resources stayed outside the cleanup.
- Removed `docker-compose.yml`, `compose.search.yml`, `.env.search`, `.env.search.example`, `deploy/Initialize-SearchEnvironment.ps1`, `deploy/nginx/technical-assistant.conf` and `frontend/.env.native`. Vite has one development command and uses the native Laravel proxy. No listener was present on either retired port after cleanup.

## Tests

| Check | Result |
| --- | --- |
| Laravel | 150 passed, 768 assertions using SQLite in memory, including authentication, permissions and sales workflow coverage. |
| React | 82 passed across 14 files. Production build passed with a bundle-size warning. A browser workflow check passed with intercepted APIs on native Vite. |
| Python | 59 passed on Windows. Three opt-in cases skipped in that run. Two real-model pgvector cases passed separately in Docker. |
| Disposable PostgreSQL workflows | Two fixture seeds created 70 and then zero products. Business search passed 24 mode/scenario combinations. Compatibility, RAG fallback and PC Builder preview passed. |
| Redis and jobs | Verified ping, cache hits, post-commit invalidation, rate limiting, exclusive locks, scheduler registration and a database-queue job. |
| Native routing and Ollama | Vite and Laravel health returned 200, Sanctum CSRF returned 204 and the guest account request returned 401. A live Technical Assistant query returned an AM5 answer. `ollama ps` reported 100% CPU. |

The primary database has zero product mappings. The 70 mapped fixtures are reproducible in the disposable runner. Use explicit catalogue mappings for local offers that should appear in the daily workspace. Actual staff credentials and reminder delivery were outside the automated checks.
