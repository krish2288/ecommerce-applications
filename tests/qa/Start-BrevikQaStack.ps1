param(
    [string[]]$Services = @('user', 'catalog', 'inventory', 'order', 'payment', 'notification', 'gateway', 'spa'),
    [switch]$DbOnly,
    [switch]$SkipKafka,
    [switch]$SkipSpa,
    [switch]$BuildIfMissing,
    [switch]$CreateConcurrencySchemas,
    [int]$MysqlPort = 3307,
    [int]$KafkaPort = 19092,
    [int]$KafkaControllerPort = 19093,
    [int]$GatewayPort = 8080,
    [int]$SpaPort = 4200,
    [string]$RuntimeDir = '',
    [switch]$SimulateFailureAfterDbForTest
)

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib\QaCommon.psm1') -Force

$repoRoot = Get-BrevikRepoRoot
if (-not $RuntimeDir) {
    $RuntimeDir = Join-Path $repoRoot 'tests\qa\.runtime\active'
}
$markerFile = Join-Path $RuntimeDir '.brevik-qa-marker'
if (Test-Path -LiteralPath $RuntimeDir) {
    throw "ACTIVE_SESSION_EXISTS: '$RuntimeDir' already exists. Run tests\qa\Stop-BrevikQaStack.ps1 first."
}

$serviceDefs = @{
    user         = @{ port = 8081; tier = 1; heap = '112m'; jar = 'backend\user-service\target\user-service-1.0.0.jar'; schema = 'ecommerce_user_qa' }
    catalog      = @{ port = 8082; tier = 1; heap = '128m'; jar = 'backend\catalog-service\target\catalog-service-1.0.0.jar'; schema = 'ecommerce_catalog_qa' }
    inventory    = @{ port = 8083; tier = 1; heap = '144m'; jar = 'backend\inventory-service\target\inventory-service-1.0.0.jar'; schema = 'ecommerce_inventory_qa'; needsKafka = $true }
    notification = @{ port = 8086; tier = 1; heap = '128m'; jar = 'backend\notification-service\target\notification-service-1.0.0.jar'; schema = 'ecommerce_notification_qa'; needsKafka = $true }
    order        = @{ port = 8084; tier = 2; heap = '144m'; jar = 'backend\order-service\target\order-service-1.0.0.jar'; schema = 'ecommerce_order_qa'; needsKafka = $true }
    payment      = @{ port = 8085; tier = 2; heap = '144m'; jar = 'backend\payment-service\target\payment-service-1.0.0.jar'; schema = 'ecommerce_payment_qa'; needsKafka = $true }
    gateway      = @{ port = $GatewayPort; tier = 3; heap = '112m'; jar = 'backend\gateway-service\target\gateway-service-1.0.0.jar'; schema = $null }
}

$selected = if ($DbOnly) { @() } else {
    $norm = $Services | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ } | Select-Object -Unique
    if ($SkipSpa) { $norm = @($norm | Where-Object { $_ -ne 'spa' }) }
    $norm
}
$selectedBackend = @($selected | Where-Object { $_ -ne 'spa' })
$needSpa = ($selected -contains 'spa') -and (-not $DbOnly)

foreach ($svc in $selectedBackend) {
    if (-not $serviceDefs.ContainsKey($svc)) {
        throw "Unknown service '$svc'. Supported values: user, catalog, inventory, order, payment, notification, gateway, spa"
    }
}

$needKafka = (-not $DbOnly) -and (-not $SkipKafka) -and (@($selectedBackend | Where-Object { $serviceDefs[$_].ContainsKey('needsKafka') }).Count -gt 0)

# 1. Resolve prerequisites before touching ports or creating files
$mysqlTools = Resolve-MySqlToolchain
$javaExe = $null
$nodeToolchain = $null
if (-not $DbOnly) {
    $javaExe = Resolve-Java17
    if ($needSpa) { $nodeToolchain = Resolve-NodeToolchain }
    foreach ($svc in $selectedBackend) {
        $jarPath = Join-Path $repoRoot $serviceDefs[$svc].jar
        if (-not (Test-Path -LiteralPath $jarPath)) {
            if ($BuildIfMissing) {
                $mvnw = Join-Path $repoRoot 'backend\mvnw.cmd'
                $pom = Join-Path $repoRoot 'backend\pom.xml'
                Invoke-WithToolchainEnv -JavaExe $javaExe -ScriptBlock {
                    & $mvnw -f $pom package -DskipTests -T 2
                    if ($LASTEXITCODE -ne 0) { throw "Maven package failed while building missing JARs." }
                }
                break
            }
            throw "Missing packaged JAR '$jarPath'. Run Maven package or pass -BuildIfMissing."
        }
    }
    if ($needSpa) {
        $distIndex = Join-Path $repoRoot 'frontend\dist\brevik-frontend\browser\index.html'
        if (-not (Test-Path -LiteralPath $distIndex)) {
            if ($BuildIfMissing) {
                Push-Location (Join-Path $repoRoot 'frontend')
                try {
                    Invoke-WithToolchainEnv -NodeBinDir $nodeToolchain.BinDir -ScriptBlock {
                        & $nodeToolchain.NpmCmd run build
                        if ($LASTEXITCODE -ne 0) { throw "Angular production build failed." }
                    }
                } finally { Pop-Location }
            } else {
                throw "Missing compiled Angular bundle '$distIndex'. Run npm run build or pass -BuildIfMissing."
            }
        }
    }
}

$portsToCheck = New-Object System.Collections.Generic.List[int]
$portsToCheck.Add($MysqlPort) | Out-Null
if ($needKafka) {
    $portsToCheck.Add($KafkaPort) | Out-Null
    $portsToCheck.Add($KafkaControllerPort) | Out-Null
}
foreach ($svc in $selectedBackend) { $portsToCheck.Add([int]$serviceDefs[$svc].port) | Out-Null }
if ($needSpa) { $portsToCheck.Add($SpaPort) | Out-Null }

# 2. Fail safely on port conflicts without terminating unrelated processes
Assert-PortsAvailable -Ports ($portsToCheck.ToArray())

# 3. Create isolated QA runtime directory
New-Item -ItemType Directory -Path "$RuntimeDir\mysql-data", "$RuntimeDir\kafka-data", "$RuntimeDir\logs", "$RuntimeDir\conf" -Force | Out-Null
Set-Content -LiteralPath $markerFile -Value "brevik-qa-runtime`ncreated=$(Get-Date -Format o)" -Encoding UTF8

$pids = New-Object System.Collections.Generic.List[object]
$pidFile = Join-Path $RuntimeDir 'pids.json'
$envFile = Join-Path $RuntimeDir 'qa-env.json'

$dbUser = 'root'
$dbPass = New-RandomQaSecret -ByteLength 12 -AlphanumericOnly
$jwtSecret = New-RandomQaSecret -ByteLength 48
$internalSecret = New-RandomQaSecret -ByteLength 32

[pscustomobject]@{
    dbUser         = $dbUser
    dbPass         = $dbPass
    jwtSecret      = $jwtSecret
    internalSecret = $internalSecret
    mysqlPort      = $MysqlPort
    kafkaPort      = $KafkaPort
    gatewayPort    = $GatewayPort
    spaPort        = $SpaPort
} | ConvertTo-Json | Set-Content -LiteralPath $envFile -Encoding UTF8

try {
    # 4. Initialize and start isolated native MySQL 8
    $mysqlInitOut = Join-Path $RuntimeDir 'logs\mysql-init.log'
    $prevEapInit = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $mysqlTools.Mysqld --initialize-insecure "--basedir=$($mysqlTools.BaseDir)" "--datadir=$RuntimeDir\mysql-data" "--log-error=$mysqlInitOut" 2>&1 | Out-Null
        $initExit = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEapInit
    }
    if ($initExit -ne 0) { throw "Failed to initialize isolated MySQL data directory (see $mysqlInitOut)" }

    $mysqlArgList = @(
        (Format-ProcessArg "--basedir=$($mysqlTools.BaseDir)"),
        (Format-ProcessArg "--datadir=$RuntimeDir\mysql-data"),
        "--port=$MysqlPort",
        '--bind-address=127.0.0.1',
        '--innodb-buffer-pool-size=48M',
        '--mysqlx=0',
        (Format-ProcessArg "--log-error=$RuntimeDir\logs\mysql-server.log")
    )
    $mysqlProc = Start-Process -FilePath $mysqlTools.Mysqld -ArgumentList $mysqlArgList -PassThru -WindowStyle Hidden
    Register-TrackedProcess -Registry $pids -RegistryPath $pidFile -Name 'mysql' -Process $mysqlProc -CommandMatch "$RuntimeDir\mysql-data" -Port $MysqlPort

    $mysqlReady = $false
    $deadline = (Get-Date).AddSeconds(35)
    while ((Get-Date) -lt $deadline) {
        if ($mysqlProc.HasExited) { throw "Isolated mysqld exited unexpectedly (see logs\mysql-server.log)." }
        $rc = Invoke-MysqlTool -ExePath $mysqlTools.MysqlAdmin -Arguments @('--protocol=TCP', '--host=127.0.0.1', "--port=$MysqlPort", '-u', 'root', 'ping')
        if ($rc.ExitCode -eq 0) { $mysqlReady = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $mysqlReady) { throw "Timed out waiting for isolated MySQL on port $MysqlPort." }

    $schemaLines = New-Object System.Collections.Generic.List[string]
    $schemaLines.Add("ALTER USER 'root'@'localhost' IDENTIFIED BY '$dbPass';") | Out-Null
    $schemaLines.Add("CREATE USER IF NOT EXISTS 'root'@'127.0.0.1' IDENTIFIED BY '$dbPass';") | Out-Null
    $schemaLines.Add("GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION;") | Out-Null
    $schemaLines.Add("FLUSH PRIVILEGES;") | Out-Null
    foreach ($schema in @('ecommerce_user_qa', 'ecommerce_catalog_qa', 'ecommerce_inventory_qa', 'ecommerce_order_qa', 'ecommerce_payment_qa', 'ecommerce_notification_qa')) {
        $schemaLines.Add("CREATE DATABASE IF NOT EXISTS $schema;") | Out-Null
    }
    if ($CreateConcurrencySchemas) {
        foreach ($v2 in @('ecommerce_inventory_v2_qa', 'ecommerce_order_v2_qa', 'ecommerce_payment_v2_qa')) {
            $schemaLines.Add("CREATE DATABASE IF NOT EXISTS $v2;") | Out-Null
        }
    }
    $rcSql = Invoke-MysqlTool -ExePath $mysqlTools.Mysql -Arguments @('--protocol=TCP', '--host=127.0.0.1', "--port=$MysqlPort", '-u', 'root') -InputText ($schemaLines -join "`n")
    if ($rcSql.ExitCode -ne 0) { throw "Failed to provision isolated QA schemas on MySQL ${MysqlPort}: $($rcSql.Output)" }

    if ($SimulateFailureAfterDbForTest) {
        throw "SIMULATED_PARTIAL_STARTUP_FAILURE: intentional fault after MySQL startup."
    }

    if ($DbOnly) {
        Write-Output "QA_STACK_READY mode=DbOnly mysqlPort=$MysqlPort mysqlPid=$($mysqlProc.Id) runtimeDir=$RuntimeDir"
        exit 0
    }

    # 5. Start Apache Kafka 3.6.2 KRaft if required
    if ($needKafka) {
        $cpCache = Join-Path (Split-Path -Parent $RuntimeDir) 'kafka-cp-cache.txt'
        $kafkaCp = Resolve-KafkaClasspath -RepoRoot $repoRoot -CacheFile $cpCache -JavaExe $javaExe
        $kafkaDataPosix = ($RuntimeDir -replace '\\', '/') + '/kafka-data'
        $log4jPosix = ($RuntimeDir -replace '\\', '/') + '/conf/log4j.properties'
        $kraftConf = "$RuntimeDir\conf\kraft-server.properties"
        Set-Content -LiteralPath $kraftConf -Encoding ASCII -Value @"
process.roles=broker,controller
node.id=1
controller.quorum.voters=1@127.0.0.1:$KafkaControllerPort
listeners=PLAINTEXT://127.0.0.1:$KafkaPort,CONTROLLER://127.0.0.1:$KafkaControllerPort
inter.broker.listener.name=PLAINTEXT
advertised.listeners=PLAINTEXT://127.0.0.1:$KafkaPort
controller.listener.names=CONTROLLER
listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
num.network.threads=2
num.io.threads=2
log.dirs=$kafkaDataPosix
num.partitions=1
offsets.topic.replication.factor=1
transaction.state.log.replication.factor=1
transaction.state.log.min.isr=1
log.retention.hours=1
group.initial.rebalance.delay.ms=0
auto.create.topics.enable=true
log.cleaner.dedupe.buffer.size=16777216
"@
        Set-Content -LiteralPath "$RuntimeDir\conf\log4j.properties" -Encoding ASCII -Value @"
log4j.rootLogger=WARN, stdout
log4j.appender.stdout=org.apache.log4j.ConsoleAppender
log4j.appender.stdout.layout=org.apache.log4j.PatternLayout
log4j.appender.stdout.layout.ConversionPattern=[%d] %p %m%n
"@
        $clusterId = 'EKiKzqCTThedGj5-Aa_HhQ'
        & $javaExe -cp $kafkaCp "-Dlog4j.configuration=file:/$log4jPosix" kafka.tools.StorageTool format -t $clusterId -c $kraftConf | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Failed to format Apache Kafka KRaft storage." }

        $kafkaArgs = @(
            '-Xms128m', '-Xmx320m', '-XX:+UseSerialGC',
            (Format-ProcessArg "-Dlog4j.configuration=file:/$log4jPosix"),
            '-cp', (Format-ProcessArg $kafkaCp),
            'kafka.Kafka', (Format-ProcessArg $kraftConf)
        )
        $kafkaProc = Start-Process -FilePath $javaExe -ArgumentList $kafkaArgs -RedirectStandardOutput "$RuntimeDir\logs\kafka.out.log" -RedirectStandardError "$RuntimeDir\logs\kafka.err.log" -PassThru -WindowStyle Hidden
        Register-TrackedProcess -Registry $pids -RegistryPath $pidFile -Name 'kafka' -Process $kafkaProc -CommandMatch "$RuntimeDir\conf\kraft-server.properties" -Port $KafkaPort

        $kafkaReady = $false
        $kDeadline = (Get-Date).AddSeconds(35)
        while ((Get-Date) -lt $kDeadline) {
            if ($kafkaProc.HasExited) { throw "Kafka KRaft exited prematurely (see logs\kafka.err.log)." }
            $tcp = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq $KafkaPort }
            if ($tcp) { $kafkaReady = $true; break }
            Start-Sleep -Milliseconds 500
        }
        if (-not $kafkaReady) { throw "Timed out waiting for Kafka KRaft port $KafkaPort." }

        foreach ($topic in @('order-events', 'inventory-events', 'payment-events')) {
            $topicCreated = $false
            for ($attempt = 1; $attempt -le 5; $attempt++) {
                & $javaExe -cp $kafkaCp "-Dlog4j.configuration=file:/$log4jPosix" kafka.admin.TopicCommand --bootstrap-server "127.0.0.1:$KafkaPort" --create --if-not-exists --topic $topic --partitions 1 --replication-factor 1 | Out-Null
                if ($LASTEXITCODE -eq 0) { $topicCreated = $true; break }
                Start-Sleep -Seconds 1
            }
            if (-not $topicCreated) {
                throw "Failed to create required Kafka topic '$topic' on bootstrap 127.0.0.1:$KafkaPort."
            }
        }
    }

    # 6. Start selected Spring Boot services in dependency tiers
    $baseServiceEnv = @{
        MYSQL_HOST                         = '127.0.0.1'
        MYSQL_PORT                         = [string]$MysqlPort
        MYSQL_APP_USER                     = $dbUser
        MYSQL_APP_PASSWORD                 = $dbPass
        MYSQL_USER_DB                      = 'ecommerce_user_qa'
        MYSQL_CATALOG_DB                   = 'ecommerce_catalog_qa'
        MYSQL_INVENTORY_DB                 = 'ecommerce_inventory_qa'
        MYSQL_ORDER_DB                     = 'ecommerce_order_qa'
        MYSQL_PAYMENT_DB                   = 'ecommerce_payment_qa'
        MYSQL_NOTIFICATION_DB              = 'ecommerce_notification_qa'
        JWT_SECRET                         = $jwtSecret
        INTERNAL_SERVICE_SECRET            = $internalSecret
        KAFKA_BOOTSTRAP_SERVERS            = "127.0.0.1:$KafkaPort"
        OUTBOX_RETRY_DELAY_MS              = '1500'
        OUTBOX_SCHEDULING_ENABLED          = if ($needKafka) { 'true' } else { 'false' }
        PAYMENT_SIMULATED_GATEWAY_ENABLED  = 'true'
        PAYMENT_SIMULATED_DEFAULT_OUTCOME  = 'SUCCEEDED'
        NOTIFICATION_SIMULATED_ENABLED     = 'true'
        NOTIFICATION_SIMULATED_DEFAULT_OUTCOME = 'SENT'
        USER_SERVICE_URL                   = "http://127.0.0.1:$($serviceDefs.user.port)"
        CATALOG_SERVICE_URL                = "http://127.0.0.1:$($serviceDefs.catalog.port)"
        INVENTORY_SERVICE_URL              = "http://127.0.0.1:$($serviceDefs.inventory.port)"
        ORDER_SERVICE_URL                  = "http://127.0.0.1:$($serviceDefs.order.port)"
        PAYMENT_SERVICE_URL                = "http://127.0.0.1:$($serviceDefs.payment.port)"
        NOTIFICATION_SERVICE_URL           = "http://127.0.0.1:$($serviceDefs.notification.port)"
        USER_SERVICE_PORT                  = [string]$serviceDefs.user.port
        CATALOG_SERVICE_PORT               = [string]$serviceDefs.catalog.port
        INVENTORY_SERVICE_PORT             = [string]$serviceDefs.inventory.port
        ORDER_SERVICE_PORT                 = [string]$serviceDefs.order.port
        PAYMENT_SERVICE_PORT               = [string]$serviceDefs.payment.port
        NOTIFICATION_SERVICE_PORT          = [string]$serviceDefs.notification.port
        GATEWAY_SERVICE_PORT               = [string]$GatewayPort
        CORS_ALLOWED_ORIGINS               = "http://localhost:$SpaPort,http://127.0.0.1:$SpaPort"
        GATEWAY_DOCS_PUBLIC                = 'false'
    }

    $savedEnv = @{}
    foreach ($k in $baseServiceEnv.Keys) {
        $savedEnv[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
        [Environment]::SetEnvironmentVariable($k, $baseServiceEnv[$k], 'Process')
    }
    try {
        foreach ($tier in @(1, 2, 3)) {
            $tierSvcs = @($selectedBackend | Where-Object { $serviceDefs[$_].tier -eq $tier })
            $startedTier = @()
            foreach ($svc in $tierSvcs) {
                $def = $serviceDefs[$svc]
                $jarFull = (Resolve-Path -LiteralPath (Join-Path $repoRoot $def.jar)).Path
                $jvmArgs = @("-Xms32m", "-Xmx$($def.heap)", '-XX:+UseSerialGC', (Format-ProcessArg "-Dbrevik.qa.session=$RuntimeDir"), '-jar', (Format-ProcessArg $jarFull), '--spring.config.import=')
                if ((-not $needKafka) -and $def.ContainsKey('needsKafka')) {
                    $jvmArgs += '--spring.kafka.listener.auto-startup=false'
                }
                $proc = Start-Process -FilePath $javaExe -ArgumentList $jvmArgs -WorkingDirectory $RuntimeDir `
                    -RedirectStandardOutput "$RuntimeDir\logs\$svc.out.log" -RedirectStandardError "$RuntimeDir\logs\$svc.err.log" -PassThru -WindowStyle Hidden
                Register-TrackedProcess -Registry $pids -RegistryPath $pidFile -Name $svc -Process $proc -CommandMatch $RuntimeDir -Port ([int]$def.port)
                $startedTier += @{ name = $svc; pid = $proc.Id; port = [int]$def.port; schema = $def.schema }
            }
            foreach ($item in $startedTier) {
                Wait-HttpHealth -Url "http://127.0.0.1:$($item.port)/actuator/health" -TimeoutSeconds 90 -Name $item.name -ProcessId $item.pid -RequireActuatorUp | Out-Null
            }
        }
    } finally {
        foreach ($k in $savedEnv.Keys) {
            [Environment]::SetEnvironmentVariable($k, $savedEnv[$k], 'Process')
        }
    }

    # Verify Flyway migrations succeeded cleanly across all started DB-backed services
    foreach ($svc in $selectedBackend) {
        $schema = $serviceDefs[$svc].schema
        if ($schema) {
            $flywayRes = Invoke-MysqlTool -ExePath $mysqlTools.Mysql -Password $dbPass -Arguments @(
                '--protocol=TCP', '--host=127.0.0.1', "--port=$MysqlPort", '-u', $dbUser, '-N', '-B',
                '-e', "SELECT COUNT(*) FROM $schema.flyway_schema_history WHERE success = 0;"
            )
            if ($flywayRes.ExitCode -ne 0 -or ([int]$flywayRes.Output) -gt 0) {
                throw "Flyway verification failed for schema $schema"
            }
        }
    }

    # 7. Start compiled Angular SPA proxy
    if ($needSpa) {
        $proxyScript = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'spa-proxy.mjs')).Path
        $distDir = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'frontend\dist\brevik-frontend\browser')).Path
        $savedSpaEnv = @{
            BREVIK_SPA_PORT     = $env:BREVIK_SPA_PORT
            BREVIK_GATEWAY_PORT = $env:BREVIK_GATEWAY_PORT
            BREVIK_SPA_DIST     = $env:BREVIK_SPA_DIST
        }
        try {
            $env:BREVIK_SPA_PORT = [string]$SpaPort
            $env:BREVIK_GATEWAY_PORT = [string]$GatewayPort
            $env:BREVIK_SPA_DIST = $distDir
            $spaProc = Start-Process -FilePath $nodeToolchain.NodeExe -ArgumentList @((Format-ProcessArg $proxyScript), (Format-ProcessArg $RuntimeDir)) `
                -WorkingDirectory $RuntimeDir -RedirectStandardOutput "$RuntimeDir\logs\spa.out.log" -RedirectStandardError "$RuntimeDir\logs\spa.err.log" -PassThru -WindowStyle Hidden
            Register-TrackedProcess -Registry $pids -RegistryPath $pidFile -Name 'spa' -Process $spaProc -CommandMatch $proxyScript -Port $SpaPort
            Wait-HttpHealth -Url "http://127.0.0.1:$SpaPort/" -TimeoutSeconds 15 -Name 'spa' -ProcessId $spaProc.Id | Out-Null
        } finally {
            $env:BREVIK_SPA_PORT = $savedSpaEnv.BREVIK_SPA_PORT
            $env:BREVIK_GATEWAY_PORT = $savedSpaEnv.BREVIK_GATEWAY_PORT
            $env:BREVIK_SPA_DIST = $savedSpaEnv.BREVIK_SPA_DIST
        }
    }

    $tcp3306 = @(Get-NetTCPConnection -RemotePort 3306 -ErrorAction SilentlyContinue | Where-Object { $_.OwningProcess -in $pids.pid }).Count
    if ($tcp3306 -gt 0) {
        throw "ISOLATION_VIOLATION: Detected QA process socket connected to port 3306."
    }

    Write-Output "QA_STACK_READY mysqlPort=$MysqlPort kafkaNeeded=$needKafka gatewayPort=$GatewayPort spaPort=$SpaPort services=$($selectedBackend -join ',') runtimeDir=$RuntimeDir"
    exit 0
} catch {
    $errMsg = $_.Exception.Message
    $cleanupExit = 0
    try {
        & (Join-Path $PSScriptRoot 'Stop-BrevikQaStack.ps1') -RuntimeDir $RuntimeDir -PreserveLogsOnFailure
        $cleanupExit = $LASTEXITCODE
    } catch {
        $cleanupExit = 1
        Write-Warning "Partial cleanup warning: $($_.Exception.Message)"
    }
    if ($cleanupExit -ne 0) {
        Write-Error "QA_PARTIAL_CLEANUP_INCOMPLETE: Runtime directory retained at '$RuntimeDir' (exit $cleanupExit)." -ErrorAction Continue
    }
    Write-Error "QA_STARTUP_FAILED: $errMsg" -ErrorAction Continue
    exit 1
}
