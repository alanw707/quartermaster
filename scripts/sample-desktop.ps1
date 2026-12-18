# Read counters only for the disposable desktop and its descendants. Never emit
# process command lines, profile paths, titles or machine identifiers.
param([Parameter(Mandatory)][int]$RootId)
$ErrorActionPreference = 'Stop'
$ids = [Collections.Generic.HashSet[int]]::new()
[void]$ids.Add($RootId)
$tree = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId
while ($true) {
    $count = $ids.Count
    foreach ($p in $tree) {
        if ($ids.Contains($p.ParentProcessId)) { [void]$ids.Add($p.ProcessId) }
    }
    if ($count -eq $ids.Count) { break }
}
$live = Get-Process -Id @($ids) -ErrorAction SilentlyContinue
if ($RootId -notin $live.Id) { throw 'Test window is gone' }
$sample = [ordered]@{
    processes = $live.Count
    privateBytes = ($live | Measure-Object PrivateMemorySize64 -Sum).Sum
    workingSet = ($live | Measure-Object WorkingSet64 -Sum).Sum
    cpuPercent = $null; gpuPeakEnginePercent = $null; dedicatedBytes = $null; sharedBytes = $null
}
try {
    $cpu = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $ids.Contains($_.IDProcess) }
    if ($cpu) { $sample.cpuPercent = [math]::Round(($cpu | Measure-Object PercentProcessorTime -Sum).Sum / [Environment]::ProcessorCount, 2) }
} catch {}
function gpuRows($class) {
    Get-CimInstance $class | Where-Object { $_.Name -match '^pid_(\d+)_' -and $ids.Contains([int]$Matches[1]) }
}
try {
    $mem = gpuRows Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory
    if ($mem) {
        $sample.dedicatedBytes = ($mem | Measure-Object DedicatedUsage -Sum).Sum
        $sample.sharedBytes = ($mem | Measure-Object SharedUsage -Sum).Sum
    }
} catch {}
try {
    $gpu = gpuRows Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine
    if ($gpu) { $sample.gpuPeakEnginePercent = ($gpu | Measure-Object UtilizationPercentage -Maximum).Maximum }
} catch {}
$sample | ConvertTo-Json -Compress
