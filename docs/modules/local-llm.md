# Local LLM for the Technical Assistant

Milestone 3.5 runs Qwen3 through Windows Ollama. The isolated app defaults
to Qwen3 1.7B based on the [live hardware and quality comparison](local-llm-report.md). The isolated `techops-search`
Compose project sends requests to `http://host.docker.internal:11434` from
the Python service. Ollama listens on Windows loopback. The app continues
to accept questions through Laravel's existing authenticated API.

## Start the Windows runtime

Install the [official Windows release](https://docs.ollama.com/windows).
If Ollama is running in the system tray, quit it before starting the
local-only server below. Start the server in one PowerShell window.

```powershell
$env:OLLAMA_HOST = '127.0.0.1:11434'
$env:OLLAMA_NO_CLOUD = '1'
$env:OLLAMA_NUM_PARALLEL = '1'
$env:CUDA_VISIBLE_DEVICES = '-1'
$env:OLLAMA_VULKAN = '0'
$env:GGML_VK_VISIBLE_DEVICES = '-1'
$env:OLLAMA_MAX_LOADED_MODELS = '1'
$env:LLAMA_ARG_CACHE_RAM = '0'
ollama serve
```

In a second PowerShell window, pull the exact model tag and verify the local
server and its listener. The selected model download is about 1.4 GB.

```powershell
ollama pull qwen3:1.7b
ollama show qwen3:1.7b
Get-NetTCPConnection -LocalPort 11434 -State Listen |
    Select-Object LocalAddress, LocalPort
Invoke-RestMethod 'http://127.0.0.1:11434/api/version'
```

Docker Desktop can reach the loopback listener through its special host
address. Keep the listener on loopback and use no port publishing or firewall
exception for Ollama. Quit the tray app and use the commands above again after
a restart to apply the local-only process settings. Disabling the llama.cpp
RAM prompt cache reduces memory pressure on this 16 GB laptop. See the
[Ollama configuration guide](https://docs.ollama.com/faq).

## Start local development

Apply the existing [Technical Assistant database setup](technical-assistant.md)
once. Then run these commands from the TechOps checkout.

```powershell
$dev = @('--context','desktop-linux','compose','--env-file','.env.dev','-f','compose.dev.yml')
docker @dev up -d --build --wait
docker @dev exec -T hardware-ai python -c "import urllib.request; print(urllib.request.urlopen('http://host.docker.internal:11434/api/version',timeout=3).read().decode())"
```

Open [Technical Assistant](http://localhost:5173/technical-assistant) and ask
“What socket does the Ryzen 5 9600X use?” The response should cite AMD.

The development Compose file defaults to `HARDWARE_RAG_PROVIDER=ollama`.
Optional overrides live in the ignored `.env.dev`. The model defaults to
`qwen3:1.7b`, context to 4096, output ceiling to 512, temperature to 0.1 and
request deadline to 120 seconds for the Technical Assistant. PC Builder intake
has a 14-second total deadline. Thinking is off. `HARDWARE_RAG_OLLAMA_GPU_LAYERS=0`
is the default and sends `num_gpu: 0` with every TechOps inference request.
A positive integer requests that many GPU layers and `auto` leaves placement
to Ollama. Keep the current CPU settings until GPU inference is explicitly
approved. The Windows commands above also hide CUDA and Vulkan devices from the
Ollama process. The app does not use a paid provider unless the existing OpenAI
adapter is explicitly configured. Set the provider to `none` for retrieval only.

Both features share one inference slot. Requests may try twice within their
time budget. The backoff starts at 250 ms and doubles to 500 ms before the
circuit opens. Three consecutive failed upstream attempts open the circuit
for 60 seconds. The next eligible request is a single recovery probe. A valid
response resets the circuit. An unsuccessful probe restarts the cooldown.
Non-transient HTTP 4xx responses are counted but are not retried. The Technical
Assistant falls back to cited retrieval, and PC Builder falls back to manual
requirements review. The circuit state is in memory and shared by both routes
in the isolated service's single Python worker.

The assistant uses a longer Laravel-to-Python timeout for local inference. There is no change to product retrieval or business
data. Hybrid retrieves the same six sections. Qwen selects from numbered
complete evidence sentences through a typed JSON response. The server maps
those IDs back to the original citations and validates rendered text.
A selection with any unknown ID fails closed. No tool calls or business
actions are available to the model.

## November 28 incident

Windows Application Error events for `llama-server.exe` followed nearby
`nvlddmkm` events in the System log. This timing supports keeping GPU inference
paused while the underlying crash remains unresolved. After restarting the
loopback Ollama server with one inference slot and CUDA and Vulkan hidden, a
short API call with `num_gpu: 0` completed. `ollama ps` reported
`qwen3:1.7b` at `100% CPU`. This was a placement smoke test. The full live
benchmarks remained paused. No new matching NVIDIA events or runner crashes
appeared during the short post-restart observation window.

The Python suite passed 59 tests with the opt-in database cases skipped.
The read-only document and pgvector integration case passed separately
against the existing isolated database. The two embedding-pipeline cases
stayed out of the rerun to avoid writes to the existing database. The
database's catalogue, mapping and embedding counts were 126, 70 and 126.

## Verify CPU placement

Run one short request against the installed model, then inspect the processor
column. This only loads the existing model into memory.

```powershell
$body = @{
    model = 'qwen3:1.7b'
    prompt = 'Say OK.'
    stream = $false
    think = $false
    options = @{ num_gpu = 0; num_ctx = 2048; num_predict = 8 }
    keep_alive = '2m'
} | ConvertTo-Json -Depth 4
Invoke-RestMethod http://127.0.0.1:11434/api/generate -Method Post -Body $body -ContentType application/json -TimeoutSec 45
ollama ps
```

The expected processor is `100% CPU`. Continue routine development with the
mocked provider tests. Those tests exercise both inference paths, transient
failures, deadlines, the shared busy slot, breaker recovery and benchmark
stops without a live model.

## Evaluation and monitoring

```powershell
docker @dev exec -T hardware-ai python -m hardware_ai.evaluate_ollama
ollama ps
nvidia-smi
```

Both live evaluators require the CPU-only setting and stop after three
consecutive failed provider cases, retaining partial results and flagging the
stop in JSON. Intentional mocks, rule-based skips and busy responses do not
count as failures. The RAG evaluator uses the frozen 54 questions and reports
development and held-out metrics separately. The PC Builder evaluator skips the
native-tool phase if the intake phase reaches the failure cutoff. During a benchmark, run the Windows sampler in another terminal and
stop it with Ctrl+C.

```powershell
.\deploy\Measure-LocalOllama.ps1 -OutputPath "$env:TEMP\techops-ollama-resources.csv"
```

The supplier release page records Qwen3 4B as Apache-2.0 and Q4_K_M.
Check the full installed digest with the Windows `/api/tags` endpoint before
comparing runs. [Ollama Qwen3 4B distribution](https://ollama.com/library/qwen3:4b)
