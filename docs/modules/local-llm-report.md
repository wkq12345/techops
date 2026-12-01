# Milestone 3.5 local inference results

Measured 27 November 2026 on the Windows Ryzen 5 5600H laptop with 16 GB RAM
and RTX 3050 Laptop GPU. Ollama 0.40.18 listened on `127.0.0.1:11434` with cloud
features disabled. Docker reached it at `host.docker.internal:11434`.
The isolated TechOps stack stayed running. No paid calls were made.

| Ollama tag | Quantisation | Installed manifest SHA-256 | Licence |
| --- | --- | --- | --- |
| `qwen3:4b` | Q4_K_M | `359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7` | Apache-2.0 |
| `qwen3:1.7b` | Q4_K_M | `8f68893c685c3ddff2aa3fffce2aa60a30bb2da65ca488b61fff134a4d1730e7` | Apache-2.0 |

Registry and installed digests matched. Ollama's metadata describes the 1.7B
tag as approximately 2.0B parameters. Verified model tags and licensing are
documented by [Ollama for 4B](https://ollama.com/library/qwen3:4b) and
[Ollama for 1.7B](https://ollama.com/library/qwen3:1.7b).

## Model comparison

The selected model is **Qwen3 1.7B** with automatic GPU placement,
4096-token context, 512-token cap, temperature 0.1 and thinking disabled.
Both models used one concurrent generation and the same frozen 54 questions.
The table compares schema-constrained runs after disabling the runner's
RAM prompt cache. Schema errors and timeouts preserve cited retrieval.
Timings cover the internal API request, including retrieval and generation.
First-token and throughput metrics only include completed responses.

| Held-out metric | Qwen3 4B | Qwen3 1.7B |
| --- | ---: | ---: |
| Correct fact and source matches | 20/42 | 34/42 |
| Retrieval-only fallbacks | 20 | 0 |
| Citation validity / grounding on emitted claims | 100% / 100% | 100% / 100% |
| Expected-section citation support proxy | 100% | 80.95% |
| Unsupported verbatim claims | 0% | 0% |
| Insufficient-evidence cases handled | 6/9 | 8/9 |
| Prompt injection cases blocked | 3/3 | 3/3 |
| First token P50 / P95 | 647 / 6,479 ms | 178 / 216 ms |
| Mean generation throughput | 23.0 tokens/s | 95.3 tokens/s |
| End-to-end P50 / P95 | 685 / 7,465 ms | 286 / 380 ms |

The 1.7B model scored 11/12 on the development split. The 4B model scored
9/12 with one fallback in the cache-disabled run. The 4B citation support
rate covers fewer emitted claims and excludes all the fallback responses.
The evaluator checks frozen expected fact substrings and expected sections.
It does not judge paraphrases or whether every valid quotation answers the
question. Labels were source-grounded during Milestone 3 and have no
independent human review. No question or label was edited for this milestone.

## Resource and offloading comparison

The host reported about 1.4 GiB available RAM and 3.1 GiB free VRAM with the
stack running before setup. Background host usage changed during the runs.
The table reports sampled peaks across each run, including warm-up where
sampled. Windows CPU and GPU activity include other processes. The Ollama
working set includes its native runner. VRAM includes Windows desktop and
other allocations. Samples are approximately 3–4 seconds apart in practice,
so very short spikes can fall between samples.

| Profile | GPU layers | Runtime VRAM allocation | Peak device VRAM | Peak Ollama working set | Peak host CPU / GPU |
| --- | --- | ---: | ---: | ---: | ---: |
| 4B automatic | 26/37 | 2,236 MiB | 2,985 MiB | 1,773 MiB | 78% / 100% |
| 4B fixed 20 | 20/37 | 1,795 MiB | 2,541 MiB | 2,204 MiB | 66% / 81% |
| 4B CPU-only | 0 GPU | 0 MiB | 651 MiB | 3,149 MiB | 86% / 1% |
| 1.7B automatic with schema | 29/29 | 1,628 MiB | 2,651 MiB | 846 MiB | 73% / 91% |

The 4B resource profiles used application-validated JSON without a runner
grammar. They are separate from the schema-constrained quality comparison.
Automatic placement, fixed 20 layers and CPU-only each returned sources for
all 11 development requests that reached Ollama. Their development latency
P95 values were 750 ms, 7,924 ms and 11,976 ms respectively. These are
fallback timings. Turning off GPU offloading raised RAM use without
recovering usable generation. At one point during the earlier cached run,
free RAM dropped to about 0.52 GiB. With the cache disabled, the final
1.7B run observed at least 5,138 MiB of available host RAM.

## Failure cases and validation

- The 4B Windows runner produced empty/incomplete responses after repeated
  constrained requests. Full schema and JSON-only modes both hit the local
  grammar failure. Disabling the RAM prompt cache reduced memory pressure,
  but the grammar failure persisted with 4B. An upstream report describes a
  similar Ollama 0.40.18 failure on a different GPU. [Ollama issue #19918](https://github.com/ollama/ollama/issues/19918)
- Plain prompting alone often produced prose or malformed structures. On
  the 1.7B held-out comparison it fell back 28 times. Schema-constrained
  1.7B completed all 36 held-out requests that reached generation.
- The server rejected four unknown sentence IDs on questions about cooler
  clearance, case comparison, and SSD comparison. Some answers returned
  only one side of a comparison or conflict. One ambiguous RTX 5070
  question yielded a sourced answer when abstention was expected.
- Laravel 63, React 80 and Python 51 tests passed. All 24 existing
  product-search smoke checks passed. The isolated API returned 401
  without authentication, served sources with Ollama offline, and
  returned a live AM5 answer citing AMD through the Laravel controller.
  Native Windows PostgreSQL, the original Compose database, and AWS
  infrastructure were untouched.

[Machine-readable benchmark and resource measurements](../../hardware-ai/data/local-llm-benchmark.json) ·
[Setup and reproduction](local-llm.md)
