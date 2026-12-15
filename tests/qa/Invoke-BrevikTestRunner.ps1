param(
    [ValidateSet('backend-unit', 'backend-mysql', 'frontend-unit', 'frontend-build', 'smoke', 'e2e', 'recovery', 'security', 'all')]
    [string]$Mode = 'all',
    [switch]$SkipPackaging,
    [int]$MysqlPort = 3307,
    [int]$KafkaPort = 19092,
    [int]$KafkaControllerPort = 19093,
    [int]$GatewayPort = 8080,
    [int]$SpaPort = 4200,
    [string]$ReportDir = ''
)

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib\QaCommon.psm1') -Force

Assert-IsolatedQaMysqlPort -MysqlPort $MysqlPort -OtherPorts @($KafkaPort, $KafkaControllerPort, $GatewayPort, $SpaPort)

$repoRoot = Get-BrevikRepoRoot
$runnerRuntimeDir = Join-Path $repoRoot 'tests\qa\.runtime\runner-active'
$lockPath = Join-Path $repoRoot 'tests\qa\.runtime\runner-active.json'
$lockToken = [guid]::NewGuid().ToString('N')
$lockAcquired = $false

function Test-QaRunnerLockAlive {
    param([Parameter(Mandatory)]$LockData)
    $ownerPid = 0
    try { $ownerPid = [int]$LockData.pid } catch { return $false }
    if ($ownerPid -le 0) { return $false }
    $proc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
    if (-not $proc -or $proc.HasExited) { return $false }
    if ($LockData.startTimeUtcTicks -and [long]$LockData.startTimeUtcTicks -gt 0) {
        try {
            $actualTicks = $proc.StartTime.ToUniversalTime().Ticks
            return ([Math]::Abs($actualTicks - [long]$LockData.startTimeUtcTicks) -le 50000000L)
        } catch { return $true }
    }
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerPid" -ErrorAction SilentlyContinue
    if ($cim -and $cim.CommandLine) {
        return ($cim.CommandLine.IndexOf('Invoke-BrevikTestRunner', [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
    }
    return $true
}

function Invoke-WithQaRunnerMutex {
    param([Parameter(Mandatory)][scriptblock]$ScriptBlock)
    $mutex = [System.Threading.Mutex]::new($false, 'Local\BrevikQaRunnerLock')
    $owned = $false
    try {
        try {
            $owned = $mutex.WaitOne(5000)
        } catch [System.Threading.AbandonedMutexException] {
            $owned = $true
        }
        if (-not $owned) {
            throw "RUNNER_LOCK_CONTENTION: Timed out waiting for QA runner mutex."
        }
        & $ScriptBlock
    } finally {
        if ($owned) {
            try { $mutex.ReleaseMutex() } catch { }
        }
        $mutex.Dispose()
    }
}

New-Item -ItemType Directory -Path (Split-Path -Parent $lockPath) -Force | Out-Null
Invoke-WithQaRunnerMutex {
    if (Test-Path -LiteralPath $lockPath) {
        $existing = $null
        try {
            $rawLock = Get-Content -LiteralPath $lockPath -Raw -ErrorAction Stop
            if ([string]::IsNullOrWhiteSpace($rawLock)) {
                throw "Empty lock file '$lockPath'."
            }
            $existing = $rawLock | ConvertFrom-Json -ErrorAction Stop
        } catch {
            throw "RUNNER_ACTIVE_CONFLICT: Existing lock file '$lockPath' is unreadable or locked ($($_.Exception.Message)). Refusing to reclaim unverified lock."
        }
        if (-not $existing) {
            throw "RUNNER_ACTIVE_CONFLICT: Existing lock file '$lockPath' could not be validated. Refusing to reclaim unverified lock."
        }
        if (Test-QaRunnerLockAlive -LockData $existing) {
            throw "RUNNER_ACTIVE_CONFLICT: Another QA test runner (PID $($existing.pid), mode '$($existing.mode)') owns '$lockPath'. Wait for it to finish before launching another runner."
        }
        if (Test-Path -LiteralPath $runnerRuntimeDir) {
            & (Join-Path $PSScriptRoot 'Stop-BrevikQaStack.ps1') -RuntimeDir $runnerRuntimeDir -PreserveLogsOnFailure | Out-Null
            if ($LASTEXITCODE -ne 0) {
                throw "RUNNER_STALE_SESSION_CLEANUP_FAILED: Stale lock existed alongside active/uncleaned '$runnerRuntimeDir' (exit $LASTEXITCODE)."
            }
        }
        Remove-Item -LiteralPath $lockPath -Force -ErrorAction Stop
    }

    $selfProc = Get-Process -Id $PID
    $lockPayload = [ordered]@{
        pid               = $PID
        startTimeUtcTicks = $selfProc.StartTime.ToUniversalTime().Ticks
        mode              = $Mode
        startedAt         = (Get-Date).ToString('o')
        runtimeDir        = $runnerRuntimeDir
        token             = $lockToken
    } | ConvertTo-Json -Depth 3
    $fs = [System.IO.File]::Open($lockPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($lockPayload)
        $fs.Write($bytes, 0, $bytes.Length)
    } finally {
        $fs.Dispose()
    }
    $script:lockAcquired = $true
}
$lockAcquired = $script:lockAcquired

try {
if (-not $ReportDir) {
    $ReportDir = Join-Path $repoRoot 'tests\qa\.runtime\reports'
} elseif (-not [System.IO.Path]::IsPathRooted($ReportDir)) {
    $ReportDir = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $ReportDir))
}
New-Item -ItemType Directory -Path $ReportDir -Force | Out-Null

$javaExe = Resolve-Java17
$nodeToolchain = Resolve-NodeToolchain
$mvnw = Join-Path $repoRoot 'backend\mvnw.cmd'
$pom = Join-Path $repoRoot 'backend\pom.xml'
$frontendDir = Join-Path $repoRoot 'frontend'

function Get-GitInfoSafe {
    param([Parameter(Mandatory)][string[]]$GitArgs)
    $prevEapGit = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $raw = & git -C $repoRoot @GitArgs 2>$null
        if ($LASTEXITCODE -ne 0 -or $null -eq $raw) { return '' }
        return ([string]($raw | Out-String)).Trim()
    } catch {
        return ''
    } finally {
        $ErrorActionPreference = $prevEapGit
    }
}

$gitBranchRaw = Get-GitInfoSafe -GitArgs @('branch', '--show-current')
$gitBranch = if ([string]::IsNullOrWhiteSpace($gitBranchRaw)) { '(detached)' } else { $gitBranchRaw }
$gitHeadRaw = Get-GitInfoSafe -GitArgs @('rev-parse', '--short', 'HEAD')
$gitHead = if ([string]::IsNullOrWhiteSpace($gitHeadRaw)) { '(unknown)' } else { $gitHeadRaw }
$gitStatusRaw = Get-GitInfoSafe -GitArgs @('status', '--short')
$gitDirty = if ([string]::IsNullOrWhiteSpace($gitStatusRaw)) { 0 } else { @($gitStatusRaw -split "`r?`n" | Where-Object { $_ }).Count }

$runRecord = [ordered]@{
    timestamp      = (Get-Date).ToString('o')
    mode           = $Mode
    gitBranch      = $gitBranch
    gitHead        = $gitHead
    gitDirtyCount  = $gitDirty
    overallStatus  = 'RUNNING'
    commands       = New-Object System.Collections.Generic.List[string]
    backendUnit    = $null
    backendMysql   = $null
    frontendUnit   = $null
    frontendBuild  = $null
    smoke          = $null
    e2e            = $null
    recovery       = $null
    security       = $null
    cleanupStatus  = 'NOT_NEEDED'
    failureMessage = $null
}

$script:AllowedBackendModules = @('user-service', 'catalog-service', 'inventory-service', 'order-service', 'payment-service', 'notification-service', 'gateway-service')

function Clear-SurefireReports {
    param(
        [Parameter(Mandatory)][string[]]$Modules,
        [switch]$ConcurrencyOnly
    )
    foreach ($mod in $Modules) {
        if ($script:AllowedBackendModules -notcontains $mod) {
            throw "Invalid backend module name '$mod' for Surefire report cleanup."
        }
        $dir = Join-Path $repoRoot "backend\$mod\target\surefire-reports"
        if (-not (Test-Path -LiteralPath $dir)) { continue }
        $targets = @(Get-ChildItem -LiteralPath $dir -File -Filter 'TEST-*.xml' -ErrorAction SilentlyContinue | Where-Object {
            if ($ConcurrencyOnly) { $_.Name -match 'MySqlConcurrencyTest' } else { $_.Name -notmatch 'MySqlConcurrencyTest' }
        })
        foreach ($tf in $targets) {
            Remove-Item -LiteralPath $tf.FullName -Force -ErrorAction Stop
        }
    }
}

function Get-SurefireSummary {
    param(
        [Parameter(Mandatory)][string[]]$Modules,
        [switch]$ConcurrencyOnly
    )
    $perModule = New-Object System.Collections.Generic.List[object]
    $totTests = 0; $totErr = 0; $totFail = 0; $totSkip = 0
    foreach ($mod in $Modules) {
        $dir = Join-Path $repoRoot "backend\$mod\target\surefire-reports"
        $xmlFiles = @(Get-ChildItem -LiteralPath $dir -File -Filter 'TEST-*.xml' -ErrorAction SilentlyContinue | Where-Object {
            if ($ConcurrencyOnly) { $_.Name -match 'MySqlConcurrencyTest' } else { $_.Name -notmatch 'MySqlConcurrencyTest' }
        })
        if ($xmlFiles.Count -lt 1) {
            throw "Missing Surefire XML reports for module '$mod' (ConcurrencyOnly=$ConcurrencyOnly) under '$dir'."
        }
        $t = 0; $e = 0; $f = 0; $s = 0
        foreach ($xf in $xmlFiles) {
            [xml]$doc = Get-Content -LiteralPath $xf.FullName -ErrorAction Stop
            if ($null -eq $doc.testsuite -or $null -eq $doc.testsuite.tests) {
                throw "Malformed Surefire XML '$($xf.FullName)' missing testsuite count attributes."
            }
            $t += [int]$doc.testsuite.tests
            $e += [int]$doc.testsuite.errors
            $f += [int]$doc.testsuite.failures
            $s += [int]$doc.testsuite.skipped
        }
        $perModule.Add([pscustomobject]@{ module = $mod; tests = $t; errors = $e; failures = $f; skipped = $s }) | Out-Null
        $totTests += $t; $totErr += $e; $totFail += $f; $totSkip += $s
    }
    return [pscustomobject]@{
        tests = $totTests; errors = $totErr; failures = $totFail; skipped = $totSkip; modules = $perModule
    }
}

$needBackendUnit = $Mode -in @('backend-unit', 'all')
$needBackendMysql = $Mode -in @('backend-mysql', 'all')
$needFrontendUnit = $Mode -in @('frontend-unit', 'all')
$needFrontendBuild = $Mode -in @('frontend-build', 'all')
$needSmoke = $Mode -in @('smoke', 'all')
$needE2e = $Mode -eq 'e2e'
$needRecovery = $Mode -eq 'recovery'
$needSecurity = $Mode -eq 'security'

$overallSw = [System.Diagnostics.Stopwatch]::StartNew()

function Invoke-QaRunnerCleanup {
    param(
        [Parameter(Mandatory)][string]$StageLabel,
        [Parameter(Mandatory)][string]$DoneStatus,
        [Parameter(Mandatory)][bool]$PreserveLogs,
        [Parameter(Mandatory)][bool]$StagePassed
    )
    & (Join-Path $PSScriptRoot 'Stop-BrevikQaStack.ps1') -RuntimeDir $runnerRuntimeDir -PreserveLogsOnFailure:$PreserveLogs | Out-Null
    $stopExit = $LASTEXITCODE
    if ($stopExit -ne 0) {
        $runRecord.cleanupStatus = "CLEANUP_FAILED_EXIT_$stopExit"
        if ($StagePassed) { throw "$StageLabel cleanup failed after stage completion (exit $stopExit)." }
    } else {
        $runRecord.cleanupStatus = $DoneStatus
    }
}

try {
    # 1. Standard Backend Tests (+ Packaging)
    if ($needBackendUnit) {
        $stdMods = @('user-service', 'catalog-service', 'inventory-service', 'order-service', 'payment-service', 'notification-service', 'gateway-service')
        Clear-SurefireReports -Modules $stdMods
        $mvnGoal = if ($SkipPackaging) { 'test' } else { 'package' }
        $runRecord.commands.Add("backend\mvnw.cmd -f backend\pom.xml $mvnGoal") | Out-Null
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        Invoke-WithToolchainEnv -JavaExe $javaExe -ScriptBlock {
            & $mvnw -f $pom $mvnGoal
            if ($LASTEXITCODE -ne 0) { throw "Maven $mvnGoal failed with exit code $LASTEXITCODE" }
        }
        $sw.Stop()
        $sum = Get-SurefireSummary -Modules $stdMods
        if ($sum.tests -lt 1 -or $sum.errors -gt 0 -or $sum.failures -gt 0 -or $sum.skipped -gt 0) {
            throw "Standard backend validation gate failed: tests=$($sum.tests) errors=$($sum.errors) failures=$($sum.failures) skipped=$($sum.skipped)"
        }
        $runRecord.backendUnit = [ordered]@{
            status = 'PASS'; durationSeconds = [math]::Round($sw.Elapsed.TotalSeconds, 2)
            packaged = (-not $SkipPackaging); tests = $sum.tests; errors = $sum.errors; failures = $sum.failures; skipped = $sum.skipped
            modules = $sum.modules
        }
    }

    # 2. Isolated Real MySQL Concurrency Tests
    if ($needBackendMysql) {
        $concMods = @('catalog-service', 'inventory-service', 'order-service', 'payment-service')
        Clear-SurefireReports -Modules $concMods -ConcurrencyOnly
        $runRecord.commands.Add("Start-BrevikQaStack.ps1 -DbOnly -CreateConcurrencySchemas -MysqlPort $MysqlPort") | Out-Null
        $runRecord.commands.Add("backend\mvnw.cmd -f backend\pom.xml -pl $($concMods -join ',') test -Dgroups=mysql-concurrency -Dtest.excluded.groups=") | Out-Null
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        try {
            & (Join-Path $PSScriptRoot 'Start-BrevikQaStack.ps1') -DbOnly -CreateConcurrencySchemas -MysqlPort $MysqlPort -RuntimeDir $runnerRuntimeDir
            if ($LASTEXITCODE -ne 0) { throw "Failed to start isolated MySQL $MysqlPort for concurrency suite." }

            $envJson = Get-Content -LiteralPath (Join-Path $runnerRuntimeDir 'qa-env.json') -Raw | ConvertFrom-Json
            Invoke-WithToolchainEnv -JavaExe $javaExe -ScriptBlock {
                & $mvnw -f $pom -pl ($concMods -join ',') test -Dgroups=mysql-concurrency '-Dtest.excluded.groups=' `
                    '-Dqa.mysql.host=127.0.0.1' "-Dqa.mysql.port=$MysqlPort" "-Dqa.mysql.user=$($envJson.dbUser)" "-Dqa.mysql.password=$($envJson.dbPass)"
                if ($LASTEXITCODE -ne 0) { throw "MySQL concurrency suite failed with exit code $LASTEXITCODE" }
            }

            $sum = Get-SurefireSummary -Modules $concMods -ConcurrencyOnly
            if ($sum.tests -lt 1 -or $sum.errors -gt 0 -or $sum.failures -gt 0 -or $sum.skipped -gt 0) {
                throw "MySQL concurrency gate failed: tests=$($sum.tests) errors=$($sum.errors) failures=$($sum.failures) skipped=$($sum.skipped)"
            }
            $sw.Stop()
            $runRecord.backendMysql = [ordered]@{
                status = 'PASS'; durationSeconds = [math]::Round($sw.Elapsed.TotalSeconds, 2)
                tests = $sum.tests; errors = $sum.errors; failures = $sum.failures; skipped = $sum.skipped
                modules = $sum.modules
            }
        } finally {
            Invoke-QaRunnerCleanup -StageLabel 'Isolated MySQL' -DoneStatus 'STOPPED_AFTER_MYSQL' `
                -PreserveLogs:($null -eq $runRecord.backendMysql) -StagePassed:($null -ne $runRecord.backendMysql)
        }
    }

    # 3. Frontend Vitest Unit Suite
    if ($needFrontendUnit) {
        $vitestJson = Join-Path $ReportDir 'vitest-results.json'
        Remove-Item -LiteralPath $vitestJson -Force -ErrorAction SilentlyContinue
        $runRecord.commands.Add("frontend: npm.cmd test -- --reporters=default --reporters=json --output-file=$vitestJson --watch=false") | Out-Null
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $prevPath = $env:PATH
        Push-Location $frontendDir
        try {
            $env:PATH = "$($nodeToolchain.BinDir);$prevPath"
            & $nodeToolchain.NpmCmd test -- --reporters=default --reporters=json "--output-file=$vitestJson" --watch=false
            if ($LASTEXITCODE -ne 0) { throw "Frontend Vitest suite failed with exit code $LASTEXITCODE" }
        } finally {
            $env:PATH = $prevPath
            Pop-Location
        }
        $sw.Stop()
        if (-not (Test-Path -LiteralPath $vitestJson)) { throw "Vitest JSON report not generated at $vitestJson" }
        $vData = Get-Content -LiteralPath $vitestJson -Raw | ConvertFrom-Json
        $vPassed = [int]$vData.numPassedTests; $vFailed = [int]$vData.numFailedTests; $vPending = [int]$vData.numPendingTests
        $vTotal = [int]$vData.numTotalTests; $vSuites = @($vData.testResults).Count
        if ($vTotal -lt 1 -or $vFailed -gt 0 -or $vPending -gt 0 -or -not $vData.success) {
            throw "Frontend test gate failed: total=$vTotal passed=$vPassed failed=$vFailed skipped=$vPending"
        }
        $runRecord.frontendUnit = [ordered]@{
            status = 'PASS'; durationSeconds = [math]::Round($sw.Elapsed.TotalSeconds, 2)
            files = $vSuites; tests = $vTotal; passed = $vPassed; failed = $vFailed; skipped = $vPending
        }
    }

    # 4. Frontend Production Build
    if ($needFrontendBuild) {
        $runRecord.commands.Add('frontend: npm.cmd run build') | Out-Null
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $prevPath = $env:PATH
        $prevEapBuild = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        Push-Location $frontendDir
        try {
            $env:PATH = "$($nodeToolchain.BinDir);$prevPath"
            $buildOut = & $nodeToolchain.NpmCmd run build 2>&1
            if ($LASTEXITCODE -ne 0) { throw "Angular build failed: $($buildOut | Out-String)" }
        } finally {
            $ErrorActionPreference = $prevEapBuild
            $env:PATH = $prevPath
            Pop-Location
        }
        $sw.Stop()
        $initialMatch = ($buildOut | Out-String) -match 'Initial total\s*\|\s*([^|]+)\|\s*([^\r\n]+)'
        $runRecord.frontendBuild = [ordered]@{
            status = 'PASS'; durationSeconds = [math]::Round($sw.Elapsed.TotalSeconds, 2)
            initialRaw = if ($initialMatch) { $Matches[1].Trim() } else { 'built' }
            initialTransfer = if ($initialMatch) { $Matches[2].Trim() } else { 'built' }
        }
    }

    # 5. Live Full-Stack Integration Smoke Test
    if ($needSmoke) {
        $runRecord.commands.Add("Start-BrevikQaStack.ps1 (all services) + node tests\qa\smoke-check.mjs") | Out-Null
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        try {
            & (Join-Path $PSScriptRoot 'Start-BrevikQaStack.ps1') `
                -MysqlPort $MysqlPort -KafkaPort $KafkaPort -KafkaControllerPort $KafkaControllerPort `
                -GatewayPort $GatewayPort -SpaPort $SpaPort -RuntimeDir $runnerRuntimeDir -BuildIfMissing
            if ($LASTEXITCODE -ne 0) { throw "Failed to start QA stack for smoke test." }

            # Register & promote an ephemeral synthetic smoke Admin safely without exposing password in reports
            $envJson = Get-Content -LiteralPath (Join-Path $runnerRuntimeDir 'qa-env.json') -Raw | ConvertFrom-Json
            $mysqlTools = Resolve-MySqlToolchain
            $smokeAdminEmail = "smoke.admin.$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())@brevik.test"
            $smokeAdminPass = "Smoke!" + (New-RandomQaSecret -ByteLength 8 -AlphanumericOnly) + "9"
            $regResp = Invoke-RestMethod -Uri "http://127.0.0.1:$SpaPort/api/auth/register" -Method Post -ContentType 'application/json' -TimeoutSec 15 -Body (@{
                firstName = 'Smoke'; lastName = 'Admin'; email = $smokeAdminEmail; password = $smokeAdminPass
            } | ConvertTo-Json)
            $smokeAdminId = [int]$regResp.data.userId
            if ($smokeAdminId -le 0) { throw "Unexpected smoke admin registration userId ($smokeAdminId)." }
            $prom = Invoke-MysqlTool -ExePath $mysqlTools.Mysql -Password $envJson.dbPass -Arguments @(
                '--no-defaults', '--protocol=TCP', '--host=127.0.0.1', "--port=$MysqlPort", '-u', $envJson.dbUser,
                '-e', "UPDATE ecommerce_user_qa.users SET role = 'ADMIN' WHERE id = $smokeAdminId;"
            )
            if ($prom.ExitCode -ne 0) { throw "Failed to promote smoke admin in isolated QA MySQL." }
            $loginResp = Invoke-RestMethod -Uri "http://127.0.0.1:$SpaPort/api/auth/login" -Method Post -ContentType 'application/json' -TimeoutSec 15 -Body (@{
                email = $smokeAdminEmail; password = $smokeAdminPass
            } | ConvertTo-Json)
            if ([string]$loginResp.data.role -ne 'ADMIN') { throw "Smoke admin promotion verification failed (role=$($loginResp.data.role))." }
            $smokeToken = [string]$loginResp.data.token
            if ([string]::IsNullOrWhiteSpace($smokeToken)) { throw "Smoke admin login response missing JWT token." }

            $prevSpa = $env:BREVIK_SPA_PORT; $prevTok = $env:BREVIK_SMOKE_ADMIN_TOKEN
            $prevEapSmoke = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            try {
                $env:BREVIK_SPA_PORT = [string]$SpaPort
                $env:BREVIK_SMOKE_ADMIN_TOKEN = $smokeToken
                $smokeOut = & $nodeToolchain.NodeExe (Join-Path $PSScriptRoot 'smoke-check.mjs') 2>&1
                if ($LASTEXITCODE -ne 0) { throw "Smoke checks failed: $($smokeOut | Out-String)" }
            } finally {
                $ErrorActionPreference = $prevEapSmoke
                $env:BREVIK_SPA_PORT = $prevSpa
                $env:BREVIK_SMOKE_ADMIN_TOKEN = $prevTok
            }
            $smokeParsed = ($smokeOut | Out-String) | ConvertFrom-Json
            if ([int]$smokeParsed.total -lt 6 -or [int]$smokeParsed.failed -gt 0) {
                throw "Smoke check completeness failed: passed=$($smokeParsed.passed) failed=$($smokeParsed.failed) total=$($smokeParsed.total)"
            }
            $sw.Stop()
            $runRecord.smoke = [ordered]@{
                status = 'PASS'; durationSeconds = [math]::Round($sw.Elapsed.TotalSeconds, 2)
                passed = $smokeParsed.passed; failed = $smokeParsed.failed; total = $smokeParsed.total; checks = $smokeParsed.checks
            }
        } finally {
            Invoke-QaRunnerCleanup -StageLabel 'QA stack' -DoneStatus 'STOPPED_AFTER_SMOKE' `
                -PreserveLogs:($null -eq $runRecord.smoke) -StagePassed:($null -ne $runRecord.smoke)
        }
    }

    # 6. Permanent Playwright Cross-Service Suites (-Mode e2e | -Mode recovery | -Mode security)
    if ($needE2e -or $needRecovery -or $needSecurity) {
        $suiteKey = if ($needRecovery) { 'recovery' } elseif ($needSecurity) { 'security' } else { 'e2e' }
        $doneStatus = if ($needRecovery) { 'STOPPED_AFTER_RECOVERY' } elseif ($needSecurity) { 'STOPPED_AFTER_SECURITY' } else { 'STOPPED_AFTER_E2E' }
        $e2eDir = Join-Path $repoRoot 'tests\e2e'
        $pwPkg = Join-Path $e2eDir 'node_modules\@playwright\test\package.json'
        if (-not (Test-Path -LiteralPath $pwPkg)) {
            throw "Missing @playwright/test in '$e2eDir'. Run 'npm.cmd install --ignore-scripts' inside tests\e2e first."
        }
        $pwJson = Join-Path $ReportDir "$suiteKey-results.json"
        Remove-Item -LiteralPath $pwJson -Force -ErrorAction SilentlyContinue
        $runRecord.commands.Add("Start-BrevikQaStack.ps1 (all services) + tests\e2e ($suiteKey): npx.cmd playwright test") | Out-Null
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        try {
            & (Join-Path $PSScriptRoot 'Start-BrevikQaStack.ps1') `
                -MysqlPort $MysqlPort -KafkaPort $KafkaPort -KafkaControllerPort $KafkaControllerPort `
                -GatewayPort $GatewayPort -SpaPort $SpaPort -RuntimeDir $runnerRuntimeDir -BuildIfMissing
            if ($LASTEXITCODE -ne 0) { throw "Failed to start QA stack for $suiteKey suite." }

            $prevSpa = $env:BREVIK_SPA_PORT
            $prevRt = $env:BREVIK_QA_RUNTIME_DIR
            $prevJson = $env:BREVIK_E2E_JSON
            $prevSuite = $env:BREVIK_PW_SUITE
            $npxCmd = Join-Path $nodeToolchain.BinDir 'npx.cmd'
            $pwBox = @{ exitCode = 1 }
            Push-Location $e2eDir
            try {
                $env:BREVIK_SPA_PORT = [string]$SpaPort
                $env:BREVIK_QA_RUNTIME_DIR = $runnerRuntimeDir
                $env:BREVIK_E2E_JSON = $pwJson
                $env:BREVIK_PW_SUITE = $suiteKey
                Invoke-WithToolchainEnv -NodeBinDir $nodeToolchain.BinDir -ScriptBlock {
                    & $npxCmd playwright test
                    $pwBox.exitCode = $LASTEXITCODE
                }
            } finally {
                $env:BREVIK_SPA_PORT = $prevSpa
                $env:BREVIK_QA_RUNTIME_DIR = $prevRt
                $env:BREVIK_E2E_JSON = $prevJson
                $env:BREVIK_PW_SUITE = $prevSuite
                Pop-Location
            }
            $pwExit = [int]$pwBox.exitCode
            if (-not (Test-Path -LiteralPath $pwJson)) {
                throw "Playwright JSON report not generated at $pwJson (exit $pwExit)"
            }
            $pwData = Get-Content -LiteralPath $pwJson -Raw | ConvertFrom-Json
            $pwStats = $pwData.stats
            $pPassed = [int]$pwStats.expected
            $pFailed = [int]$pwStats.unexpected
            $pSkipped = [int]$pwStats.skipped
            $pFlaky = [int]$pwStats.flaky
            $pTotal = $pPassed + $pFailed + $pSkipped + $pFlaky
            if ($pwExit -ne 0 -or $pTotal -lt 1 -or $pPassed -lt 1 -or $pFailed -gt 0 -or $pSkipped -gt 0 -or $pFlaky -gt 0) {
                throw "Playwright $suiteKey gate failed: exit=$pwExit total=$pTotal passed=$pPassed failed=$pFailed skipped=$pSkipped flaky=$pFlaky"
            }
            $sw.Stop()
            $runRecord[$suiteKey] = [ordered]@{
                status = 'PASS'; durationSeconds = [math]::Round($sw.Elapsed.TotalSeconds, 2)
                passed = $pPassed; failed = $pFailed; skipped = $pSkipped; flaky = $pFlaky; total = $pTotal
            }
        } finally {
            Invoke-QaRunnerCleanup -StageLabel "QA $suiteKey stack" -DoneStatus $doneStatus `
                -PreserveLogs:($null -eq $runRecord[$suiteKey]) -StagePassed:($null -ne $runRecord[$suiteKey])
        }
    }

    $runRecord.overallStatus = 'PASS'
} catch {
    $runRecord.overallStatus = 'FAIL'
    $runRecord.failureMessage = $_.Exception.Message
} finally {
    $overallSw.Stop()
    $runRecord['totalDurationSeconds'] = [math]::Round($overallSw.Elapsed.TotalSeconds, 2)

    $jsonPath = Join-Path $ReportDir 'latest-summary.json'
    $mdPath = Join-Path $ReportDir 'latest-report.md'
    $runRecord | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $jsonPath -Encoding UTF8

    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("# BREVIK Automated QA Runner Report") | Out-Null
    $lines.Add("- **Timestamp:** $($runRecord.timestamp)") | Out-Null
    $lines.Add("- **Mode:** ``$($runRecord.mode)`` | **Result:** **$($runRecord.overallStatus)** ($($runRecord.totalDurationSeconds)s)") | Out-Null
    $lines.Add("- **Git:** branch ``$($runRecord.gitBranch)`` @ ``$($runRecord.gitHead)`` (dirty tracked/untracked count: $($runRecord.gitDirtyCount))") | Out-Null
    $lines.Add("- **Cleanup:** ``$($runRecord.cleanupStatus)``") | Out-Null
    if ($runRecord.backendUnit) {
        $b = $runRecord.backendUnit
        $lines.Add("- **Backend Unit & Package:** $($b.status) ($($b.tests) tests, $($b.errors) errors, $($b.failures) failures, $($b.skipped) skipped, $($b.durationSeconds)s)") | Out-Null
    }
    if ($runRecord.backendMysql) {
        $m = $runRecord.backendMysql
        $lines.Add("- **Backend Real MySQL Concurrency:** $($m.status) ($($m.tests) tests, $($m.errors) errors, $($m.failures) failures, $($m.skipped) skipped, $($m.durationSeconds)s)") | Out-Null
    }
    if ($runRecord.frontendUnit) {
        $fu = $runRecord.frontendUnit
        $lines.Add("- **Frontend Vitest:** $($fu.status) ($($fu.passed)/$($fu.tests) tests across $($fu.files) files, $($fu.skipped) skipped, $($fu.durationSeconds)s)") | Out-Null
    }
    if ($runRecord.frontendBuild) {
        $fb = $runRecord.frontendBuild
        $lines.Add("- **Frontend Angular Build:** $($fb.status) (initial $($fb.initialRaw) / transfer $($fb.initialTransfer), $($fb.durationSeconds)s)") | Out-Null
    }
    if ($runRecord.smoke) {
        $sm = $runRecord.smoke
        $lines.Add("- **Integration Smoke:** $($sm.status) ($($sm.passed)/$($sm.total) checks, $($sm.durationSeconds)s)") | Out-Null
    }
    if ($runRecord.e2e) {
        $ee = $runRecord.e2e
        $lines.Add("- **Playwright Cross-Service E2E:** $($ee.status) ($($ee.passed)/$($ee.total) scenarios, $($ee.skipped) skipped, $($ee.flaky) flaky, $($ee.durationSeconds)s)") | Out-Null
    }
    if ($runRecord.recovery) {
        $rc = $runRecord.recovery
        $lines.Add("- **Failure & Recovery Suite:** $($rc.status) ($($rc.passed)/$($rc.total) scenarios, $($rc.skipped) skipped, $($rc.flaky) flaky, $($rc.durationSeconds)s)") | Out-Null
    }
    if ($runRecord.security) {
        $sc = $runRecord.security
        $lines.Add("- **Security & Financial Safety Suite:** $($sc.status) ($($sc.passed)/$($sc.total) scenarios, $($sc.skipped) skipped, $($sc.flaky) flaky, $($sc.durationSeconds)s)") | Out-Null
    }
    if ($runRecord.failureMessage) {
        $lines.Add("- **Failure Detail:** $($runRecord.failureMessage)") | Out-Null
    }
    Set-Content -LiteralPath $mdPath -Value ($lines -join "`n") -Encoding UTF8

    Write-Output "QA_RUNNER_STATUS=$($runRecord.overallStatus) MODE=$($runRecord.mode) DURATION=$($runRecord.totalDurationSeconds)s"
    Write-Output "QA_SUMMARY_JSON=$jsonPath"
    Write-Output "QA_REPORT_MD=$mdPath"
}

if ($runRecord.overallStatus -ne 'PASS') {
    Write-Error $runRecord.failureMessage
    exit 1
}
exit 0
} finally {
    if ($lockAcquired) {
        try {
            Invoke-WithQaRunnerMutex {
                if (Test-Path -LiteralPath $lockPath) {
                    $curLock = Get-Content -LiteralPath $lockPath -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
                    if ($curLock -and [string]$curLock.token -eq $lockToken) {
                        Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
                    }
                }
            }
        } catch { }
    }
}
