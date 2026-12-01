[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$OutputPath,
    [int]$IntervalSeconds = 1
)

$ErrorActionPreference = 'Stop'
if ($IntervalSeconds -lt 1) { throw 'Sample interval must be at least one second.' }

$logicalProcessors = [Environment]::ProcessorCount
$previousCpu = @{}
$previousTime = [DateTime]::UtcNow
while ($true) {
    $hostStats = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'"
    $memory = Get-CimInstance Win32_OperatingSystem
    $gpu = (nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.free --format=csv,noheader,nounits |
        Select-Object -First 1) -split ','
    $ollama = @(Get-Process -Name 'ollama','ollama app','llama-server' -ErrorAction SilentlyContinue |
        Where-Object { $_.ProcessName -ne 'llama-server' -or $_.Path -match '\\Ollama\\' })
    $now = [DateTime]::UtcNow
    $elapsedSeconds = ($now - $previousTime).TotalSeconds
    $currentCpu = @{}
    $usedCpuSeconds = 0.0
    foreach ($process in $ollama) {
        $currentCpu[$process.Id] = $process.CPU
        if ($previousCpu.ContainsKey($process.Id)) {
            $usedCpuSeconds += [math]::Max(0, $process.CPU - $previousCpu[$process.Id])
        }
    }
    [pscustomobject]@{
        time_utc = $now.ToString('o')
        host_cpu_percent = $hostStats.PercentProcessorTime
        ollama_cpu_percent = [math]::Round(100 * $usedCpuSeconds / ($elapsedSeconds * $logicalProcessors), 1)
        host_ram_used_mib = [math]::Round(($memory.TotalVisibleMemorySize - $memory.FreePhysicalMemory) / 1KB)
        host_ram_available_mib = [math]::Round($memory.FreePhysicalMemory / 1KB)
        ollama_working_set_mib = [math]::Round(($ollama | Measure-Object WorkingSet64 -Sum).Sum / 1MB)
        gpu_percent = [int]$gpu[0]
        vram_used_mib = [int]$gpu[1]
        vram_available_mib = [int]$gpu[2]
    } | Export-Csv -LiteralPath $OutputPath -Append -NoTypeInformation
    $previousCpu = $currentCpu
    $previousTime = $now
    Start-Sleep -Seconds $IntervalSeconds
}
