# Hardware catalogue

Stage 1 adds a FastAPI service and a repeatable import of a reviewed TechFuelHQ
snapshot. PostgreSQL stores the catalogue alongside the existing Laravel
business schema. The React UI and Laravel compatibility checks continue to use
their existing data paths.

## Data flow

```text
Publisher JSON -> checksum and version gate -> Pydantic validation and normalization
                                         |-> Pandas quality report
                                         |-> SQLAlchemy transaction -> PostgreSQL hardware tables
Internal service client -> authenticated FastAPI -> catalogue and import history
Local operator -> explicit product mapping -> mapping table
```

Laravel migrations own the schema. The ingestion command reads a local snapshot
and writes a source release plus its accepted rows atomically. The HTTP service
provides authenticated reads. Imports and mapping are operator CLI commands.

| Table | Purpose |
| --- | --- |
| hardware_data_sources | Source key, version, checksum, licence, dates, upstream metadata, quality report and successful import time |
| hardware_catalogue | Unique external ID within one source release, canonical category, vendor/model, normalized JSONB specifications and original JSONB |
| product_hardware_mappings | Explicit association for an existing products.id, with at most one catalogue row per product |

The source key and version identify one release. A repeated checksum is a no-op
and a conflicting checksum fails. A failed row insertion rolls back the source
and its records. The database foreign key verifies that a mapped product exists.
Deleting a product through existing workflows removes its mapping via the
foreign key. An operator can repeat an identical mapping, and a different
mapping for the same product produces an error.

Existing product categories, SKUs, cost/selling prices, product attribute values,
inventory balances, serialized units and transactions stay in their original
tables. Import writes only to the source/catalogue tables. Mapping writes only
to the association table. There is no automatic connection based on names,
categories or guessed SKU values.

## Local setup

The existing development database already contains the approved release. For an empty schema, follow the [local development guide](development-environment.md) to configure PostgreSQL and Laravel, then run the Laravel migrations. From the repository root, start hardware AI and validate and import the pinned snapshot:

~~~powershell
$dev = @('--context','desktop-linux','compose','--env-file','.env.dev','-f','compose.dev.yml')
docker @dev up -d --build --wait hardware-ai
docker @dev exec -T hardware-ai python -m hardware_ai validate
docker @dev exec -T hardware-ai python -m hardware_ai import
~~~

The container health check calls the authenticated API. The import reports committed releases and exits nonzero on failure.

To associate a reviewed part with an existing product, use its actual product
   ID and the exact external ID. The following uses product ID 123 as an example.

   ```powershell
   docker @dev exec hardware-ai python -m hardware_ai map-product 123 cpu-r5-9600x
   ```

   Confirm the SKU and manufacturer specification first. The CLI rejects GPU
   families without a board identity and prevents silently replacing a mapping.

## Authenticated API

Call `http://hardware-ai:8080` from a Compose container and supply
`Authorization: Bearer <HARDWARE_API_TOKEN>`. The token identifies a trusted
internal caller, independently of staff Laravel sessions. Keep it out of browser
code, logs and URLs.

| Request | Response |
| --- | --- |
| GET /health | Database liveness, 503 if unavailable after service start |
| GET /catalogue?category=gpu&limit=20&offset=0 | Ordered page of part summaries, optionally filtered by one of seven categories |
| GET /catalogue/{id} | Part detail, normalized specifications and original record |
| GET /imports | Committed release history with checksums, timestamps and quality reports |

Catalogue details use the internal numeric ID returned by the list. Limit defaults
to 50 and accepts values from 1 to 100. Missing or invalid token returns 401.
Unknown IDs return 404. Validation errors such as unsupported categories return
422.

Example from the service container using its configured token:

```powershell
docker @dev exec hardware-ai python -c "import os,urllib.request as u; r=u.Request('http://127.0.0.1:8080/catalogue?category=gpu&limit=2',headers={'Authorization':'Bearer '+os.environ['HARDWARE_API_TOKEN']}); print(u.urlopen(r,timeout=5).read().decode())"
```

## Snapshot and verification

The [manifest](../../hardware-ai/data/manifest.json) records acquisition date,
source URL, licence, category counts and SHA-256. The
[original JSON](../../hardware-ai/data/pc-builder-parts-2.3.0.json) retains the
publisher's byte sequence. Git line-ending conversion is disabled for this file.

From `hardware-ai`, use Python 3.14 in an isolated virtual environment and
install `requirements-dev.txt`. DB/API pytest fixtures use the repo's Laravel
CLI, installed Composer dependencies and temporary SQLite files. The tests abort
fixture setup if Laravel config is cached.

```powershell
python -m pip install -r requirements-dev.txt
python -m hardware_ai validate
python -m pytest
python -m hardware_ai acquire "$env:TEMP/techfuel-2.3.0-confirmed.json"
```

Acquisition verifies the canonical URL's actual version, category distribution,
checksum and schema before creating the requested snapshot. Choose a new output
filename for each acquisition. Future versions and same-version byte changes
need review and a new approved manifest before they can reach PostgreSQL.

## Attribution

[TechFuelHQ PC Builder Parts Dataset (CC BY 4.0)](https://techfuelhq.com/tools/pc-builder/).
The repository preserves the source bytes and creates a separate normalized
derivative for TechOps. See the [publisher documentation](https://techfuelhq.com/data/pc-part-prices-2026/)
and [licence](https://creativecommons.org/licenses/by/4.0/).

See the [Milestone 1 report](hardware-catalogue-report.md) for counts, quality
findings and test evidence.

