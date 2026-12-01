# Hardware catalogue milestone 1 report

Acquired and validated on 2026-11-25. The canonical TechFuelHQ release identified
itself as **2.3.0**. The [manifest](../../hardware-ai/data/manifest.json) records
SHA-256 `4498895c4dd9e16360ece791f327dfd146eb41c9fa04f66eaeada490a6f45f5d`.

| Category | Source rows | Accepted | Rejected |
| --- | ---: | ---: | ---: |
| CPU | 30 | 30 | 0 |
| GPU | 25 | 25 | 0 |
| Motherboard | 16 | 16 | 0 |
| RAM | 13 | 13 | 0 |
| Storage | 15 | 15 | 0 |
| PSU | 12 | 12 | 0 |
| Case | 15 | 15 | 0 |
| **Total** | **126** | **126** | **0** |

## Quality findings

- No duplicate external IDs or invalid records in the reviewed snapshot.
- Four GPU family rows lack board-specific length. The normalized length is
  null and the explicit retail-product mapping command rejects those rows.
- Seven GPU rows have a null publisher PSU minimum. Twelve storage records omit
  rated endurance. One motherboard omits a structured source URL.
- The [machine-readable report](../../hardware-ai/data/quality-report.json)
  distinguishes missing keys from explicit nulls. Each rejected record carries
  its category, source row number, external ID when available and validation errors.
- Canonical category names follow the seven reviewed collections. Socket and RAM
  type names normalize case and separators. Measurements keep the published
  numeric values in fields with explicit units. Storage throughput fields rename
  the source's ambiguous `read_mbps` and `write_mbps` to MB/s names. The original
  fields remain available for audit.
  [Sample vendor specifications](https://documents.sandisk.com/content/dam/asset-library/en_us/assets/public/western-digital/product/internal-drives/wd-black-ssd/data-sheet-wd-black-sn850x-nvme-ssd.pdf)

## Verification

| Check | Result |
| --- | --- |
| Python pytest | 21 passed. Covers release/schema gates, per-category validation, omissions/nulls, duplicates, rollback, no-op import, explicit mapping and authenticated API response contracts. |
| Laravel regression | 57 passed, 406 assertions, SQLite in memory. |
| React regression | 75 passed across 10 test files. |
| Disposable PostgreSQL 18 | Laravel migrations applied. Initial import wrote one release and 126 catalogue rows using JSONB. Second import returned already_imported. Product, stock and sales counts stayed unchanged during import. Verified the authenticated API and confirmed that explicitly mapping a test product preserved its full row. |
| Docker Compose | Default and hardware profile configuration validated. Container build and startup remain unverified because the Docker Desktop Linux engine was unavailable. |

The PostgreSQL test instance ran on a separate local port and was stopped after
verification. Production AWS and databases were outside the test scope.

## Limits

The approved snapshot is a hardware reference. Retail product mapping requires
a human to review the exact brand/model. Hardware specifications do not establish
market prices, compatibility certification or inventory. Failed attempts appear
in command output and do not create committed import-history entries. There is
no staff catalogue UI or automatic linkage in this milestone.

[Service setup and API](hardware-catalogue.md) ·
[TechFuelHQ PC Builder Parts Dataset (CC BY 4.0)](https://techfuelhq.com/tools/pc-builder/)

