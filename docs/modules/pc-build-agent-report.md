
# AI PC Build Assistant evaluation

The frozen [scenario dataset](../../hardware-ai/data/pc-build-agent-evaluation.json) contains 61 scenarios, with 18 for development and 43 held out. The 48 planner runs per mode use confirmed inputs. The 35 intake cases include requests shared with planner tests and cases that stop after intake. The PostgreSQL fixture contains the 126 imported catalogue records and 70 mapped synthetic offers across seven categories. Results measure those fixtures and do not establish real customer outcomes.

Dataset SHA-256 is `cff0283fef12b847aa0ea1ed1cb200974b791c2f724911f8f2bf5d2cd56594f4`. Held-out labels were preserved.

## Planner comparison

The baseline starts from a manually confirmed form. The assisted planner receives the same confirmed form and adds hybrid product ranking and technical evidence retrieval. The planning numbers exclude model extraction and human review.

| Mode | Split | Matching outcomes | Feasible builds | Infeasible requests rejected | P50 / P95 | Mean / max tool calls |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Deterministic baseline | Development | 10/10 | 6/6 | 4/4 | 1,550 / 1,597 ms | 7.80 / 11 |
| Deterministic baseline | Held out | 37/38 | 19/20 | 15/15 | 22 / 1,573 ms | 5.29 / 11 |
| Hybrid-assisted planner | Development | 10/10 | 6/6 | 4/4 | 1,611 / 1,751 ms | 9.40 / 13 |
| Hybrid-assisted planner | Held out | 37/38 | 19/20 | 15/15 | 45 / 1,658 ms | 6.50 / 13 |

Both modes rejected all three invalid held-out requests. The single discrepancy was scenario 58. The label expects a feasible retained-CPU revision under RM 4,000. Its required purchased parts total RM 4,395 at the fixture prices. Both planners correctly rejected the revision under its stated cap. The table preserves the frozen label score.

Both modes had zero budget, stock, identity, or false-compatibility violations in the scored outputs and alternatives. Known mandatory mismatches for socket, case size and GPU power were rejected. Missing mandatory data prevented full verification. The optional-tool failure scenario produced a draft after both optional calls failed. Row counts and row fingerprints matched before and after the benchmark for products, inventory, movements, PC builds, quotations and orders.

The assisted planner did not improve feasibility or constraint compliance on this suite. It can supply citations where exact-part documentation exists and use hybrid ranking to break ties. Exact documentation coverage is sparse. The live authenticated smoke test produced a seven-part, in-stock preview at RM 5,295. A separate pinned-GPU request returned one technical citation. The two live plan requests took 3.31 seconds combined, excluding intake.

## Local model and tool selection

Qwen3 1.7B runs through the Windows Ollama service. Local extraction proposes fields for review, reducing form entry on exact-match cases. Deterministic planning remains authoritative for product IDs, prices, stock and compatibility. The [machine-readable results](pc-build-agent-measurements.json) include individual scenario errors and run timings.

| Intake slice | Exact matches | P50 / P95 | Mean generation throughput |
| --- | ---: | ---: | ---: |
| Development under test load | 12/18 | 459 / 13,110 ms | 86.81 tokens/s |
| Held out under test load | 14/17 | 944 / 1,105 ms | 82.32 tokens/s |
| Development with regressions finished | 15/18 | 754 / 944 ms | 97.14 tokens/s |
| Held out with regressions finished | 14/17 | 766 / 970 ms | 96.75 tokens/s |

Across the 16 correctly extracted requests that proceeded to the hybrid planner, the paired sum of measured intake and plan times was 837 ms at P50 and 2,681 ms at P95. This is an estimate of automated end-to-end time from separately timed stages. It excludes time spent reviewing requirements and cases where clarification or fallback interrupted the flow.

Under concurrent build and regression load, six development requests exhausted their structured extraction attempts and returned manual review. The expected malformed-response fixture also returned manual review after two attempts. The held-out misses involved usage wording, including two cases where the extracted wording could not be grounded and triggered clarification. The budget and stock grounding checks preserved the necessary clarification for an unstated budget, currency, usage, or stock policy. Provider-offline and scripted instruction override or mutation requests returned the expected fallback or restricted outcome. These checks cover the listed inputs.

During the first native tool test, the model selected the expected read-only tool or abstained in 9/9 cases. All seven proposed calls had valid arguments, with zero invented IDs. The suite included one changed product ID and two abstentions. In the second run, all nine calls failed before yielding a usable tool proposal. This variability and the limited tool set support keeping the current controlled workflow. Structured build revisions cover changes such as a retained CPU and a tightened budget. Full conversational history and automatic merges are outside this implementation.

During the concurrent test run, the Windows sampler collected host-wide CPU, RAM and GPU measurements plus Ollama working-set measurements. These readings include Docker and other host processes. Across nine samples, host RAM peaked at 14,709 MiB and the Ollama process working set peaked at 882 MiB. Host CPU reached 88% and Ollama CPU reached 9% of total host logical CPU capacity. GPU utilisation reached 91% and device-wide VRAM usage peaked at 3,991 MiB, leaving as little as 9 MiB free. The sampler cannot attribute device-wide usage to individual processes.

## Reproduce and verify

From the repository root, with the isolated stack and Ollama running:

```powershell
.\deploy\Test-LocalIntegration.ps1 -Archive <path-to-local-development.dump>
```

Run `deploy/Measure-LocalOllama.ps1` in a separate PowerShell session with an output CSV path to collect resource samples. Model timings measure each isolated intake request, including retries, with generation throughput based on Ollama token statistics. Planner timings measure each full planner invocation, including final checks and technical retrieval when enabled. Browser interaction and time spent by a person reviewing extracted fields are outside both timed suites.

Laravel passed 146 tests with 701 assertions. React passed all 82 tests with one Vitest worker. Python passed 55 tests with PostgreSQL integration enabled. The first concurrent frontend run timed out waiting for a category option in an existing test. The isolated Compose build passed, the frontend returned HTTP 200, and the unauthenticated planner route returned 401 through the proxy. Authenticated PostgreSQL smoke checks passed for the agent, hardware search, compatibility, and live Technical Assistant generation. All runtime checks targeted `techops-search`.

Production AWS, the original Docker database volume and the native Windows database were outside the run. The module has no quote persistence and no automatic business mutations.
