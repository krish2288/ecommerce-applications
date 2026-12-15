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
        $RuntimeDir = Resolve-QaPath -Path $env:BREVIK_QA_RUNTIME_DIR
    } else {
        $RuntimeDir = Join-Path $repoRoot 'tests\qa\.runtime\active'
    }
} else {
    $RuntimeDir = Resolve-QaPath -Path $RuntimeDir
}

$marker = Join-Path $RuntimeDir '.brevik-qa-marker'
$envPath = Join-Path $RuntimeDir 'qa-env.json'
$pidFile = Join-Path $RuntimeDir 'pids.json'
if (-not (Test-Path -LiteralPath $marker) -or -not (Test-Path -LiteralPath $envPath) -or -not (Test-Path -LiteralPath $pidFile)) {
    throw "QA_SESSION_INVALID: Missing .brevik-qa-marker, qa-env.json, or pids.json inside '$RuntimeDir'. Refusing unowned control action."
}

$envData = Get-Content -LiteralPath $envPath -Raw | ConvertFrom-Json
$mysqlPort = [int]$envData.mysqlPort
Assert-IsolatedQaMysqlPort -MysqlPort $mysqlPort

$hasKafkaProp = $null -ne $envData.PSObject.Properties['kafkaEnabled']
$sessionKafkaEnabled = if ($hasKafkaProp) { [bool]$envData.kafkaEnabled } else { $true }
if ($Target -eq 'kafka' -and (-not $sessionKafkaEnabled)) {
    throw "KAFKA_SKIPPED_IN_SESSION: Refusing '$Action' for 'kafka' because the active QA session in '$RuntimeDir' was started with Kafka disabled."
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

# Action -eq 'start' preserving existing QA databases, KRaft log directory, and session Kafka mode
$javaExe = Resolve-Java17

if ($Target -eq 'mysql') {
    Assert-PortsAvailable -Ports @($mysqlPort)
    $mysqlTools = Resolve-MySqlToolchain
    $mysqlArgList = New-QaMysqlServerArgs -BaseDir $mysqlTools.BaseDir -DataDir "$RuntimeDir\mysql-data" -Port $mysqlPort -LogErrorPath "$RuntimeDir\logs\mysql-server.log"
    $mysqlProc = Start-Process -FilePath $mysqlTools.Mysqld -ArgumentList $mysqlArgList -RedirectStandardOutput "$RuntimeDir\logs\mysql.stdout.log" -RedirectStandardError "$RuntimeDir\logs\mysql.stderr.log" -PassThru -WindowStyle Hidden
    Register-TrackedProcess -Registry $registry -RegistryPath $pidFile -Name 'mysql' -Process $mysqlProc -CommandMatch "$RuntimeDir\mysql-data" -Port $mysqlPort

    try {
        Wait-QaMysqlReady -MysqlExe $mysqlTools.Mysql -Port $mysqlPort -User ([string]$envData.dbUser) -Password ([string]$envData.dbPass) -Process $mysqlProc -TimeoutSeconds 35 | Out-Null
    } catch {
        $mysqlEntry = $registry | Where-Object { [string]$_.name -eq 'mysql' } | Select-Object -First 1
        if ($mysqlEntry) { Stop-TrackedProcessSafely -Entry $mysqlEntry | Out-Null }
        throw
    }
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
    $controllerPort = if ($null -ne $envData.PSObject.Properties['kafkaControllerPort'] -and [int]$envData.kafkaControllerPort -gt 0) {
        [int]$envData.kafkaControllerPort
    } else {
        [int]($kafkaPort + 1)
    }
    $quorumLine = Get-Content -LiteralPath $kraftConf | Where-Object { $_ -match '^\s*controller\.quorum\.voters\s*=\s*\d+@[^:]+:(\d+)' } | Select-Object -First 1
    if ($quorumLine -and $quorumLine -match ':(\d+)\s*$') {
        $controllerPort = [int]$Matches[1]
    }
    Assert-IsolatedQaMysqlPort -MysqlPort $mysqlPort -OtherPorts @($kafkaPort, $controllerPort)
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
        if ($kafkaProc.HasExited) {
            $kafkaEntry = $registry | Where-Object { [string]$_.name -eq 'kafka' } | Select-Object -First 1
            if ($kafkaEntry) { Stop-TrackedProcessSafely -Entry $kafkaEntry | Out-Null }
            throw "Restarted QA Kafka exited prematurely (see logs\kafka.err.log)."
        }
        $tcp = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq $kafkaPort }
        if ($tcp) { $ready = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) {
        $kafkaEntry = $registry | Where-Object { [string]$_.name -eq 'kafka' } | Select-Object -First 1
        if ($kafkaEntry) { Stop-TrackedProcessSafely -Entry $kafkaEntry | Out-Null }
        throw "Timed out waiting for restarted QA Kafka on port $kafkaPort."
    }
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
    -SpaPort ([int]$envData.spaPort) -NeedKafka $sessionKafkaEnabled

$jarFull = (Resolve-Path -LiteralPath (Join-Path $repoRoot $def.jar)).Path
$jvmArgs = @("-Xms32m", "-Xmx$($def.heap)", '-XX:+UseSerialGC', (Format-ProcessArg "-Dbrevik.qa.session=$RuntimeDir"), '-jar', (Format-ProcessArg $jarFull), '--spring.config.import=')
if ((-not $sessionKafkaEnabled) -and $def.ContainsKey('needsKafka')) {
    $jvmArgs += '--spring.kafka.listener.auto-startup=false'
}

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

try {
    Wait-HttpHealth -Url "http://127.0.0.1:$port/actuator/health" -TimeoutSeconds 90 -Name $Target -ProcessId $proc.Id -RequireActuatorUp | Out-Null

    $tcp3306 = @(Get-NetTCPConnection -RemotePort 3306 -ErrorAction SilentlyContinue | Where-Object { $_.OwningProcess -eq $proc.Id }).Count
    if ($tcp3306 -gt 0) {
        throw "ISOLATION_VIOLATION: Restarted QA service '$Target' opened connection to port 3306."
    }
} catch {
    $svcEntry = $registry | Where-Object { [string]$_.name -eq $Target } | Select-Object -First 1
    if ($svcEntry) { Stop-TrackedProcessSafely -Entry $svcEntry | Out-Null }
    throw
}

$msg = "QA_CONTROL_START target=$Target pid=$($proc.Id) port=$port"
if ($ResultFile) { Set-Content -LiteralPath $ResultFile -Value $msg -Encoding UTF8 }
Write-Output $msg
exit 0
