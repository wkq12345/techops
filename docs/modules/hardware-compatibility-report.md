# Milestone 4 compatibility evaluation

Measured on 27 November 2026 in the isolated `techops-search` stack. The
catalogue contains 126 records and 70 mapped synthetic business products.
The options endpoint returned 126 reference choices and 70 mapped offers.

## Rule coverage

The table counts populated normalized fields. A populated field establishes
coverage of that input. A complete rule can still need a second component,
layout, firmware version, or another input.

| Category | Records / mapped | Fields with data |
| --- | ---: | --- |
| CPU | 30 / 10 | Socket, chipset lists, memory generation and power 30/30 each |
| Motherboard | 16 / 10 | Socket, chipset, memory generation, DIMM slots, RAM capacity, form factor and M.2 slot counts 16/16 each. Verified primary GPU slot details, NVMe slot lengths and SATA port count 1/16 each. Exact BIOS support 1/16, with two verified CPU pairs. |
| RAM | 13 / 10 | Memory generation, kit capacity and module count 13/13 each |
| GPU | 25 / 10 | PCIe generation and lanes 22/25, exact length and board power 21/25, exact-model PSU minimum 14/25, verified cable options and height/slot/cable-clearance requirements 1/25 each |
| Storage | 15 / 10 | Interface 15/15, M.2 length 13/15. The two remaining drives are SATA. |
| PSU | 12 / 10 | Wattage and form factor 12/12, verified GPU cable option 1/12 |
| Case | 15 / 10 | Board form factor list, maximum GPU length and cooler height 15/15 each. Alternate GPU-clearance layout recorded 2/15. Verified PSU form factor 1/15. GPU height, thickness limit and cable clearance 0/15 each. |
| Cooler | 0 / 0 | Available via business product attributes, outside the imported release. |

The most common verification gaps are installed BIOS, physical cable space,
cooler evidence and exact electrical slot topology. A maximum case length is
conditional on the documented hardware layout. Connector checks cover the
recorded cables and adapter paths, with the remaining cable rules unknown.
The power estimate covers approximate steady load and cannot guarantee transient
headroom or that a particular cooler will hold a target temperature.

## Synthetic and live evaluation

[The reproducible fixture dataset](../../backend/tests/Fixtures/hardware-compatibility.json)
defines 78 explicitly synthetic, labelled configurations with expected rule and
build results. The fixtures exercise decision boundaries and do not represent
builds that were assembled or certified. The live checks separately
use imported manufacturer-backed data and previously seeded business stock
and prices.

| Metric | Result |
| --- | ---: |
| Incompatibility detection | 23/23 |
| False-compatible rate on mandatory incompatibility cases | 0/23 |
| False-incompatible rate across expected non-incompatible cases | 0/55 |
| Unknown-data handling | 26/26 |
| Compatible / warning outcomes | 26/26 and 3/3 |
| Live replacements independently revalidated | 8/8 |
| Live replacements passing combined stock and budget filters | 4/4 |
| Live alternatives under RM1 total budget | 0 returned |
| Live validation P50 / P95 (10 requests) | 16.77 / 17.29 ms |
| Replacement request (one measurement) | 20.32 ms |

The integration run additionally verified published ASUS BIOS thresholds,
an MSI NVMe storage match, an underpowered PSU, a mapped out-of-stock GPU,
and a family GPU whose exact SKU remains unknown. A passing alternative can
still require manual verification. [Raw latency and per-field counts](hardware-compatibility-measurements.json)

## Reproduce

Run these commands from the TechOps checkout using an already initialized
isolated stack. The live test rolls back its temporary role, user and token.
Validation measurements include Laravel's request kernel and PostgreSQL,
excluding Nginx and browser latency. The sample is small and is suitable
for local regression comparison.

```powershell
.\deploy\Test-LocalIntegration.ps1 -Archive <path-to-local-development.dump>
```

## Regression results and Milestone 7 handoff

Laravel passed 144 tests with 686 assertions. React passed 81 tests and its
TypeScript/Vite build. Python passed 51 tests, including real PostgreSQL
coverage for search and RAG. All 24 live product-search checks passed.
Qwen3 1.7B remained selected, and the live Technical Assistant returned
a cited AM5 answer. The frozen search and RAG evaluation hashes matched
their earlier values. The original business databases and AWS were outside
the test scope.

For Milestone 7, the existing Qwen3 1.7B benchmark found 34/42 correct
held-out fact-and-source matches and 8/9 correct abstentions. It answered
one ambiguous question, returned incomplete comparisons in some cases,
and produced four invalid references that the server rejected. These
are automated scores against the frozen labels and still lack independent
human review. Compatibility findings come from the deterministic rules.
[Milestone 3.5 report](local-llm-report.md)

