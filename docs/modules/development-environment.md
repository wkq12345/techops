# Local development

TechOps uses one React app, one Laravel app and the existing `techops-dev` Compose project. Open [TechOps](http://localhost:5173) in the browser.

| Runs on Windows | Port | Purpose |
| --- | --- | --- |
| Vite | 5173 | React and hot reload. Proxies API, Sanctum and health requests to Laravel. |
| Laravel | 8000 | Business API, authentication and the AI gateway. |
| Ollama | 11434 | Existing Qwen3 1.7B, configured for one request at a time and CPU-only inference. |
| Scheduler and queue worker | None | Optional Artisan processes. |

| Docker service | Loopback port | Storage |
| --- | --- | --- |
| PostgreSQL 18 with pgvector | 5434 | `techops-dev_primary-postgres`. AI uses `postgres:5432` inside Compose. |
| Redis 7.4 | 6379 | Ephemeral cache, throttle counters and locks. |
| Hardware AI | 18080 | Authenticated FastAPI, existing embedding model, and Ollama client. |

## First-time configuration

- Start Docker Desktop in Linux-container mode. Use Node from your normal shell and the project's pinned pnpm lockfile. Windows PHP needs PDO PostgreSQL and PhpRedis.
- On a fresh checkout, copy `.env.dev.example` to `.env.dev`, and `backend/.env.example` to `backend/.env`. Use distinct random hex values of at least 32 characters for `DEV_DB_PASSWORD` and `DEV_AI_TOKEN`. Set `DB_PASSWORD` and `HARDWARE_API_TOKEN` in Laravel to match. Keep the existing password when reusing an initialized volume.
- Run `composer install` and generate an app key with `php artisan key:generate` only if this is a fresh installation. Keep the original app key when reusing the current environment.
- For an empty volume, start PostgreSQL and Redis first with `docker @dev up -d --wait postgres redis`, using the PowerShell argument definition below. Then use the [restore helper](../../deploy/Restore-DevelopmentDatabase.ps1) with a verified primary dump, or run `php artisan migrate --seed` followed by `php artisan migrate --path=database/hardware-search` and follow the [catalogue](hardware-catalogue.md) and [assistant](technical-assistant.md) guides. Use a private development admin password.
- If Windows already uses Redis port 6379, use a free loopback port in both `DEV_REDIS_PORT` and Laravel's `REDIS_PORT`.

## Daily startup

From the repository root in PowerShell:

```powershell
$dev = @('--context','desktop-linux','compose','--env-file','.env.dev','-f','compose.dev.yml')
docker @dev up -d --wait
```

Use `--build` when Python code or its image changes. Start Ollama on Windows for generated answers and intake, or use `HARDWARE_RAG_PROVIDER=none` for source retrieval and manual intake. Keep `HARDWARE_RAG_OLLAMA_GPU_LAYERS=0` unless GPU execution is explicitly approved.

In separate terminals from the repository root:

```powershell
Set-Location backend
php artisan serve --host=127.0.0.1 --port=8000
```

```powershell
Set-Location frontend
pnpm install --frozen-lockfile
pnpm dev
```

Use `http://localhost:5173` consistently for Sanctum. Run `php artisan config:clear` and restart Laravel after changing cached environment settings. In separate terminals in `backend`, use `php artisan schedule:list`, then `php artisan schedule:work` or `php artisan queue:work database` when needed. Reminders run at 08:30 Malaysia time.

Stop the native processes with Ctrl+C. Run `docker @dev stop` to shut down the containers and retain the database. Current staff accounts use the passwords already stored in the primary database.

## Disposable integration tests and mapped products

Run from the repository root with a verified local development backup that includes hardware data and vectors:

```powershell
.\deploy\Test-LocalIntegration.ps1 -Archive <path-to-local-development.dump> -PythonTests
```

The runner restores the archive to in-memory PostgreSQL storage inside a private Docker network. It runs the existing guarded seeder twice to verify 70 mapped synthetic offers and idempotency, then tests business search, compatibility, RAG fallback, PC Builder and Redis. No port is published and no inference request leaves the test network. The runner removes its temporary containers and network on exit. The optional `-PythonTests` switch runs the real pgvector model tests. Run the SQLite and mocked Python coverage separately with `python -m pytest -q` from `hardware-ai` using the pinned test requirements and native PHP. For the UI workflow check with browser-intercepted fixture data, run [Test-AiBusinessWorkflows.py](../../deploy/Test-AiBusinessWorkflows.py) with local Vite running and a Chromium executable.

Use the Hardware Catalogue to review a part, then map a verified development product to the exact catalogue model. A mapped product needs current stock and selling price for the relevant business filters. The disposable suite demonstrates the full seven-category mapped workflow without importing synthetic offers into the daily database. Keep production separate from local dumps and fixtures.

[Redis development and learning roadmap](redis-development.md)

[Cutover inventory and verification results](development-consolidation-plan.md)
