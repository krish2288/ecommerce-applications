param(
    [string]$RuntimeDir = '',
    [switch]$PreserveLogsOnFailure,
    [switch]$KeepLogs
)

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib\QaCommon.psm1') -Force

$repoRoot = Get-BrevikRepoRoot
if (-not $RuntimeDir) {
    $RuntimeDir = Join-Path $repoRoot 'tests\qa\.runtime\active'
} else {
    $RuntimeDir = Resolve-QaPath -Path $RuntimeDir
}

if (-not (Test-Path -LiteralPath $RuntimeDir)) {
    Write-Output "QA_SHUTDOWN=NO_ACTIVE_SESSION ($RuntimeDir not present)"
    exit 0
}

$marker = Join-Path $RuntimeDir '.brevik-qa-marker'
if (-not (Test-Path -LiteralPath $marker)) {
    throw "Refusing to remove '$RuntimeDir': missing .brevik-qa-marker verification file."
}

$mysqlCfg = $null
$envPath = Join-Path $RuntimeDir 'qa-env.json'
if (Test-Path -LiteralPath $envPath) {
    try {
        $envData = Get-Content -LiteralPath $envPath -Raw | ConvertFrom-Json
        $mysqlTools = Resolve-MySqlToolchain
        $mysqlCfg = @{
            MysqlAdmin = $mysqlTools.MysqlAdmin
            User       = [string]$envData.dbUser
            Pass       = [string]$envData.dbPass
        }
    } catch { }
}

$safeStopStatuses = @('ALREADY_EXITED', 'STOPPED_GRACEFUL', 'STOPPED_FORCE', 'SKIPPED_PID_REUSED')
$unsafeStops = New-Object System.Collections.Generic.List[string]
$stopResults = New-Object System.Collections.Generic.List[string]
$pidFile = Join-Path $RuntimeDir 'pids.json'
if (Test-Path -LiteralPath $pidFile) {
    $rawPids = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
    $entries = @($rawPids)
    # Stop dependents in strict reverse startup order (SPA -> Gateway -> Services -> Kafka -> MySQL)
    [array]::Reverse($entries)
    foreach ($entry in $entries) {
        $status = Stop-TrackedProcessSafely -Entry $entry -MysqlConfig $mysqlCfg
        $stopResults.Add("$($entry.name)[$($entry.pid)]=$status") | Out-Null
        if ($safeStopStatuses -notcontains $status) {
            $unsafeStops.Add("$($entry.name)[$($entry.pid)]=$status") | Out-Null
        }
    }
}

if ($unsafeStops.Count -gt 0) {
    Write-Output ("QA_SHUTDOWN=INCOMPLETE; UNSAFE=" + ($unsafeStops -join ', ') + "; ALL=" + ($stopResults -join ', '))
    Write-Error ("Refusing to delete '$RuntimeDir' because tracked processes could not be verified stopped: " + ($unsafeStops -join ', ')) -ErrorAction Continue
    exit 1
}

$preservedPath = $null
$logsDir = Join-Path $RuntimeDir 'logs'
if (($PreserveLogsOnFailure -or $KeepLogs) -and (Test-Path -LiteralPath $logsDir)) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $preservedPath = Join-Path (Split-Path -Parent $RuntimeDir) "preserved-logs-$stamp"
    Copy-Item -Path $logsDir -Destination $preservedPath -Recurse -Force
}

Remove-Item -LiteralPath $RuntimeDir -Recurse -Force
Write-Output ("QA_SHUTDOWN=OK; PROCESSES=" + ($stopResults -join ', '))
if ($preservedPath) {
    Write-Output "QA_PRESERVED_LOGS=$preservedPath"
}
exit 0
