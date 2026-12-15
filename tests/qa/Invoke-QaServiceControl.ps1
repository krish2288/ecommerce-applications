param(
    [Parameter(Mandatory)]
    [ValidateSet('stop', 'start')]
    [string]$Action,
    [Parameter(Mandatory)]
    [ValidateSet('catalog', 'inventory', 'order', 'payment', 'notification', 'kafka', 'mysql')]
    [string]$Target,
    [string]$RuntimeDir = '',
    [string]$ResultFile = ''
)

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib\QaCommon.psm1') -Force

$repoRoot = Get-BrevikRepoRoot
if (-not $RuntimeDir) {
    if ($env:BREVIK_QA_RUNTIME_DIR) {
        $RuntimeDir = $env:BREVIK_QA_RUNTIME_DIR
    } else {
        $RuntimeDir = Join-Path $repoRoot 'tests\qa\.runtime\active'
    }
}

$marker = Join-Path $RuntimeDir '.brevik-qa-marker'
$envPath = Join-Path $RuntimeDir 'qa-env.json'
$pidFile = Join-Path $RuntimeDir 'pids.json'
if (-not (Test-Path -LiteralPath $marker) -or -not (Test-Path -LiteralPath $envPath) -or -not (Test-Path -LiteralPath $pidFile)) {
    throw "QA_SESSION_INVALID: Missing .brevik-qa-marker, qa-env.json, or pids.json inside '$RuntimeDir'. Refusing unowned control action."
}

$envData = Get-Content -LiteralPath $envPath -Raw | ConvertFrom-Json
$mysqlPort = [int]$envData.mysqlPort
if ($mysqlPort -le 0 -or $mysqlPort -eq 3306) {
    throw "ISOLATION_VIOLATION: Invalid isolated MySQL port '$($envData.mysqlPort)' in qa-env.json."
}

$rawPids = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
$registry = New-Object System.Collections.Generic.List[object]
foreach ($item in @($rawPids)) {
    if ($null -ne $item) { $registry.Add($item) | Out-Null }
}

$serviceDefs = Get-BrevikQaServiceDefs -GatewayPort ([int]$envData.gatewayPort)

if ($Action -eq 'stop') {
    $entry = $registry | Where-Object { [string]$_.name -eq $Target } | Select-Object -First 1
    if (-not $entry) {
        throw "TARGET_NOT_TRACKED: No active PID registry entry for '$Target' inside '$RuntimeDir'."
    }
    $mysqlCfg = $null
    if ($Target -eq 'mysql') {
        $mysqlTools = Resolve-MySqlToolchain
        $mysqlCfg = @{
            MysqlAdmin = $mysqlTools.MysqlAdmin
            User       = [string]$envData.dbUser
            Pass       = [string]$envData.dbPass
        }
    }
    $status = Stop-TrackedProcessSafely -Entry $entry -MysqlConfig $mysqlCfg
    if ($status -notin @('ALREADY_EXITED', 'STOPPED_GRACEFUL', 'STOPPED_FORCE')) {
        throw "UNSAFE_STOP_STATUS: Stopping '$Target' returned '$status' (fail-closed)."
    }
    if ([int]$entry.port -gt 0) {
        $lingering = Wait-PortReleased -Port ([int]$entry.port) -TimeoutMs 3000
        if ($lingering) {
            throw "PORT_STILL_LISTENING: Port $($entry.port) remained open (PID $($lingering.OwningProcess)) after stopping '$Target'."
        }
    }
    $msg = "QA_CONTROL_STOP target=$Target status=$status port=$($entry.port)"
    if ($ResultFile) { Set-Content -LiteralPath $ResultFile -Value $msg -Encoding UTF8 }
    Write-Output $msg
    exit 0
}

# Action -eq 'start' preserving existing QA databases and KRaft log directory
$javaExe = Resolve-Java17

if ($Target -eq 'mysql') {
    Assert-PortsAvailable -Ports @($mysqlPort)
    $mysqlTools = Resolve-MySqlToolchain
    $mysqlArgList = @(
        (Format-ProcessArg "--basedir=$($mysqlTools.BaseDir)"),
        (Format-ProcessArg "--datadir=$RuntimeDir\mysql-data"),
        "--port=$mysqlPort",
        '--bind-address=127.0.0.1',
        '--innodb-buffer-pool-size=48M',
        '--mysqlx=0',
        (Format-ProcessArg "--log-error=$RuntimeDir\logs\mysql-server.log")
    )
    $mysqlProc = Start-Process -FilePath $mysqlTools.Mysqld -ArgumentList $mysqlArgList -PassThru -WindowStyle Hidden
    Register-TrackedProcess -Registry $registry -RegistryPath $pidFile -Name 'mysql' -Process $mysqlProc -CommandMatch "$RuntimeDir\mysql-data" -Port $mysqlPort

    $ready = $false
    $deadline = (Get-Date).AddSeconds(35)
    while ((Get-Date) -lt $deadline) {
        if ($mysqlProc.HasExited) { throw "Restarted QA mysqld exited prematurely." }
        $rc = Invoke-MysqlTool -ExePath $mysqlTools.MysqlAdmin -Password ([string]$envData.dbPass) -Arguments @(
            '--protocol=TCP', '--host=127.0.0.1', "--port=$mysqlPort", "-u$($envData.dbUser)", 'ping'
        )
        if ($rc.ExitCode -eq 0) { $ready = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) { throw "Timed out waiting for restarted QA mysqld on port $mysqlPort." }
    $msg = "QA_CONTROL_START target=mysql pid=$($mysqlProc.Id) port=$mysqlPort"
    if ($ResultFile) { Set-Content -LiteralPath $ResultFile -Value $msg -Encoding UTF8 }
    Write-Output $msg
    exit 0
}

if ($Target -eq 'kafka') {
    $kafkaPort = [int]$envData.kafkaPort
    $cpCache = Join-Path (Split-Path -Parent $RuntimeDir) 'kafka-cp-cache.txt'
    $kafkaCp = Resolve-KafkaClasspath -RepoRoot $repoRoot -CacheFile $cpCache -JavaExe $javaExe
    $log4jPosix = ($RuntimeDir -replace '\\', '/') + '/conf/log4j.properties'
    $kraftConf = "$RuntimeDir\conf\kraft-server.properties"
    if (-not (Test-Path -LiteralPath $kraftConf)) {
        throw "Missing preserved KRaft config '$kraftConf'."
    }
    $controllerPort = [int]($kafkaPort + 1)
    $quorumLine = Get-Content -LiteralPath $kraftConf | Where-Object { $_ -match '^\s*controller\.quorum\.voters\s*=\s*\d+@[^:]+:(\d+)' } | Select-Object -First 1
    if ($quorumLine -and $quorumLine -match ':(\d+)\s*$') {
        $controllerPort = [int]$Matches[1]
    }
    Assert-PortsAvailable -Ports @($kafkaPort, $controllerPort)
    $kafkaArgs = @(
        '-Xms128m', '-Xmx320m', '-XX:+UseSerialGC',
        (Format-ProcessArg "-Dlog4j.configuration=file:/$log4jPosix"),
        '-cp', (Format-ProcessArg $kafkaCp),
        'kafka.Kafka', (Format-ProcessArg $kraftConf)
    )
    $kafkaProc = Start-Process -FilePath $javaExe -ArgumentList $kafkaArgs -RedirectStandardOutput "$RuntimeDir\logs\kafka.out.log" -RedirectStandardError "$RuntimeDir\logs\kafka.err.log" -PassThru -WindowStyle Hidden
    Register-TrackedProcess -Registry $registry -RegistryPath $pidFile -Name 'kafka' -Process $kafkaProc -CommandMatch $kraftConf -Port $kafkaPort

    $ready = $false
    $deadline = (Get-Date).AddSeconds(35)
    while ((Get-Date) -lt $deadline) {
        if ($kafkaProc.HasExited) { throw "Restarted QA Kafka exited prematurely (see logs\kafka.err.log)." }
        $tcp = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq $kafkaPort }
        if ($tcp) { $ready = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) { throw "Timed out waiting for restarted QA Kafka on port $kafkaPort." }
    $msg = "QA_CONTROL_START target=kafka pid=$($kafkaProc.Id) port=$kafkaPort"
    if ($ResultFile) { Set-Content -LiteralPath $ResultFile -Value $msg -Encoding UTF8 }
    Write-Output $msg
    exit 0
}

$def = $serviceDefs[$Target]
if (-not $def) { throw "Unsupported service target '$Target'." }
$port = [int]$def.port
Assert-PortsAvailable -Ports @($port)

$svcEnv = Get-BrevikQaServiceEnv -ServiceDefs $serviceDefs -MysqlPort $mysqlPort `
    -DbUser ([string]$envData.dbUser) -DbPass ([string]$envData.dbPass) `
    -JwtSecret ([string]$envData.jwtSecret) -InternalSecret ([string]$envData.internalSecret) `
    -KafkaPort ([int]$envData.kafkaPort) -GatewayPort ([int]$envData.gatewayPort) `
    -SpaPort ([int]$envData.spaPort) -NeedKafka $true

$jarFull = (Resolve-Path -LiteralPath (Join-Path $repoRoot $def.jar)).Path
$jvmArgs = @("-Xms32m", "-Xmx$($def.heap)", '-XX:+UseSerialGC', (Format-ProcessArg "-Dbrevik.qa.session=$RuntimeDir"), '-jar', (Format-ProcessArg $jarFull), '--spring.config.import=')

$savedEnv = @{}
foreach ($k in $svcEnv.Keys) {
    $savedEnv[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
    [Environment]::SetEnvironmentVariable($k, $svcEnv[$k], 'Process')
}
try {
    $proc = Start-Process -FilePath $javaExe -ArgumentList $jvmArgs -WorkingDirectory $RuntimeDir `
        -RedirectStandardOutput "$RuntimeDir\logs\$Target.out.log" -RedirectStandardError "$RuntimeDir\logs\$Target.err.log" -PassThru -WindowStyle Hidden
    Register-TrackedProcess -Registry $registry -RegistryPath $pidFile -Name $Target -Process $proc -CommandMatch $RuntimeDir -Port $port
} finally {
    foreach ($k in $savedEnv.Keys) {
        [Environment]::SetEnvironmentVariable($k, $savedEnv[$k], 'Process')
    }
}

Wait-HttpHealth -Url "http://127.0.0.1:$port/actuator/health" -TimeoutSeconds 90 -Name $Target -ProcessId $proc.Id -RequireActuatorUp | Out-Null

$tcp3306 = @(Get-NetTCPConnection -RemotePort 3306 -ErrorAction SilentlyContinue | Where-Object { $_.OwningProcess -eq $proc.Id }).Count
if ($tcp3306 -gt 0) {
    throw "ISOLATION_VIOLATION: Restarted QA service '$Target' opened connection to port 3306."
}

$msg = "QA_CONTROL_START target=$Target pid=$($proc.Id) port=$port"
if ($ResultFile) { Set-Content -LiteralPath $ResultFile -Value $msg -Encoding UTF8 }
Write-Output $msg
exit 0
