"""Run two fixed, local CPU inference cases with no database or external API."""
import json
from time import perf_counter

from .assistant import answer
from .build_intake import extract
from .document_search import Evidence
from .ollama_provider import OllamaProvider
from .ollama_resilience import OllamaResilience


def main():
    provider = OllamaProvider("http://127.0.0.1:11434", "qwen3:1.7b", gpu_layers=0,
                              output_tokens=128, timeout=30, resilience=OllamaResilience())
    # Public AMD specification reproduced as a small fixture to isolate generation.
    evidence = Evidence(id=1, source_key="amd-9600x-fixture", title="AMD Ryzen 5 9600X",
                        publisher="AMD", url="https://www.amd.com/en/products/processors/desktops/ryzen/9000-series/amd-ryzen-5-9600x.html",
                        version="fixture", heading="General Specifications", page=None,
                        content="The AMD Ryzen 5 9600X uses Socket AM5. This processor has 6 cores and 12 threads.",
                        related_hardware=[{"id": 1, "name": "Ryzen 5 9600X", "manufacturer": "AMD"}], score=1)
    start = perf_counter()
    result = answer("Which socket does the Ryzen 5 9600X use?", [evidence], provider)
    assistant = {"status": result["status"],
                 "correct": any("AM5" in claim["text"] and claim["citation"]["id"] == 1 for claim in result["claims"]),
                 "elapsed_ms": round((perf_counter() - start) * 1000, 2), "usage": result.get("usage")}
    start = perf_counter()
    result = extract("Gaming PC under RM 4000, all parts in stock, and 32 GB RAM.", provider)
    requirements = result.get("requirements", {})
    intake = {"status": result["status"], "attempts": result["attempts"],
              "correct": result["status"] == "review" and all(requirements.get(field) == value for field, value in {
                  "usage": "gaming", "max_budget": 4000, "currency": "MYR", "in_stock": True, "min_ram_gb": 32,
              }.items()), "elapsed_ms": round((perf_counter() - start) * 1000, 2)}
    print(json.dumps({"model": provider.model, "gpu_layers": provider.options["num_gpu"],
                      "assistant": assistant, "intake": intake}, indent=2))


if __name__ == "__main__":
    main()
