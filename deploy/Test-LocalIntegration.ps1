[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Archive,
    [switch]$PythonTests,
    [switch]$Benchmarks,
    [string]$AiImage
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$archivePath = (Resolve-Path -LiteralPath $Archive).Path
$network = "techops-dev-test-$([guid]::NewGuid().ToString('N'))"
$postgres = "$network-postgres"
$redis = "$network-redis"
$hardware = "$network-ai"
$postgresImage = 'pgvector/pgvector:0.8.7-pg18'
if (-not $AiImage) { $AiImage = 'techops-dev-hardware-ai' }
$createdContainers = @()
$database = 'techops_search'
$password = [guid]::NewGuid().ToString('N')
$token = [guid]::NewGuid().ToString('N')
$appKey = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($token))

function Invoke-LocalDocker {
    & docker --context desktop-linux @args
    if ($LASTEXITCODE -ne 0) { throw "Docker failed during $($args[0]) with exit code $LASTEXITCODE." }
}

$backendImage = Invoke-LocalDocker build --quiet (Join-Path $root 'backend')
if ($PythonTests) {
    $pythonImage = Invoke-LocalDocker build --quiet --target rag-test (Join-Path $root 'hardware-ai')
}
$commonAi = @('--env', "HARDWARE_DATABASE_URL=postgresql+psycopg://$($database):$password@postgres:5432/$database",
    '--env', "HARDWARE_API_TOKEN=$token", '--env', 'HARDWARE_SEARCH_ENABLED=1',
    '--env', 'HARDWARE_RAG_ENABLED=1', '--env', 'HARDWARE_BUILD_AGENT_ENABLED=1', '--env', 'HARDWARE_RAG_PROVIDER=none')
$php = @('run', '--rm', '--network', $network,
    '--env', 'APP_ENV=local', '--env', "APP_KEY=base64:$appKey",
    '--env', 'DB_CONNECTION=pgsql', '--env', 'DB_HOST=postgres', '--env', "DB_DATABASE=$database",
    '--env', "DB_USERNAME=$database", '--env', "DB_PASSWORD=$password",
    '--env', "HARDWARE_API_TOKEN=$token", '--env', 'HARDWARE_API_URL=http://hardware-ai:8080',
    '--env', 'HARDWARE_RAG_ENABLED=1', '--env', 'HARDWARE_BUILD_AGENT_ENABLED=1',
    '--env', 'HARDWARE_COMPATIBILITY_ENABLED=1', '--env', 'TECHOPS_SEARCH_FIXTURES=1',
    '--env', 'MAIL_MAILER=log', '--env', 'REDIS_HOST=redis', '--env', 'CACHE_STORE=redis',
    '--env', 'OPERATIONS_CACHE_STORE=redis', '--env', 'SESSION_DRIVER=database',
    '--env', 'QUEUE_CONNECTION=database', $backendImage, 'php')

Invoke-LocalDocker network create --internal $network | Out-Null
try {
    $postgresOptions = @('--tmpfs', '/var/lib/postgresql', '--env', "POSTGRES_DB=$database",
        '--env', "POSTGRES_USER=$database", '--env', "POSTGRES_PASSWORD=$password")
    Invoke-LocalDocker run -d --name $postgres --network $network --network-alias postgres @postgresOptions $postgresImage | Out-Null
    $createdContainers += $postgres
    $ready = $false
    for ($i = 0; $i -lt 30; $i++) {
        & docker --context desktop-linux exec $postgres pg_isready -h 127.0.0.1 -U $database -d $database | Out-Null
        if ($LASTEXITCODE -eq 0) { $ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'Disposable PostgreSQL did not become ready.' }

    Invoke-LocalDocker cp $archivePath "$($postgres):/tmp/fixture.dump"
    Invoke-LocalDocker exec $postgres pg_restore --single-transaction --exit-on-error --no-owner --no-privileges -U $database -d $database /tmp/fixture.dump
    Invoke-LocalDocker run -d --name $redis --network $network --network-alias redis --tmpfs /data redis:7.4-alpine | Out-Null
    $createdContainers += $redis
    Invoke-LocalDocker run -d --name $hardware --network $network --network-alias hardware-ai @commonAi $aiImage | Out-Null
    $createdContainers += $hardware

    $probe = "import os,time,urllib.request as u; r=u.Request('http://127.0.0.1:8080/health',headers={'Authorization':'Bearer '+os.environ['HARDWARE_API_TOKEN']}); exec('for attempt in range(35):\n try:\n  u.urlopen(r,timeout=3).close()\n  break\n except OSError:\n  time.sleep(1)\nelse:\n raise SystemExit(1)')"
    Invoke-LocalDocker exec $hardware python -c $probe

    Invoke-LocalDocker @php artisan migrate --force --path=database/migrations/2026_12_01_000100_create_ai_conversation_tables.php
    Invoke-LocalDocker @php artisan db:seed --class=SearchInventorySeeder --no-interaction
    Invoke-LocalDocker @php artisan db:seed --class=SearchInventorySeeder --no-interaction
    foreach ($test in 'SearchInventorySmoke', 'HardwareCompatibilitySmoke', 'TechnicalAssistantSmoke', 'PcBuildAgentSmoke', 'LocalRedisSmoke') {
        Invoke-LocalDocker @php "tests/$test.php"
    }
    if ($Benchmarks) {
        foreach ($split in 'dev', 'held_out') {
            Invoke-LocalDocker exec $hardware python -m hardware_ai evaluate --split $split
        }
        Invoke-LocalDocker exec $hardware python -m hardware_ai.evaluate_knowledge
        Invoke-LocalDocker cp (Join-Path $root 'hardware-ai/hardware_ai/evaluate_optimisations.py') "$($hardware):/tmp/techops-optimisation-evaluation.py"
        Invoke-LocalDocker cp (Join-Path $root 'hardware-ai/data/optimisation-evaluation.json') "$($hardware):/tmp/techops-optimisation-evaluation.json"
        Invoke-LocalDocker exec -e PYTHONPATH=/app $hardware python /tmp/techops-optimisation-evaluation.py
    }
    if ($PythonTests) {
        $mount = "type=bind,source=$(Join-Path $root 'hardware-ai/tests'),target=/app/tests,readonly"
        Invoke-LocalDocker run --rm --network $network @commonAi --env HARDWARE_RUN_PG_INTEGRATION=1 --env TECHOPS_RAG_POSTGRES_TEST=1 --mount $mount $pythonImage python -m pytest -q -p no:cacheprovider /app/tests/test_search_postgres.py /app/tests/test_knowledge.py::test_real_document_embeddings_and_hard_filters
    }
} finally {
    foreach ($container in $createdContainers) {
        & docker --context desktop-linux rm -f -v $container | Out-Null
        if ($LASTEXITCODE -ne 0) { Write-Warning "Could not remove disposable container $container." }
    }
    & docker --context desktop-linux network rm $network | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Warning "Could not remove disposable network $network." }
}
