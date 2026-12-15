Set-StrictMode -Version Latest

function Format-ProcessArg {
    param([Parameter(Mandatory)][string]$Value)
    if ($Value -match '[\s"]') {
        return '"' + ($Value -replace '"', '\"') + '"'
    }
    return $Value
}

function Get-BrevikRepoRoot {
    $root = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
    if (-not (Test-Path (Join-Path $root 'backend\pom.xml'))) {
        throw "Unable to locate BREVIK repository root from $PSScriptRoot"
    }
    return (Resolve-Path $root).Path
}

function Resolve-Java17 {
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:BREVIK_JAVA_EXE) { $candidates.Add($env:BREVIK_JAVA_EXE) }
    if ($env:JAVA_HOME) { $candidates.Add((Join-Path $env:JAVA_HOME 'bin\java.exe')) }
    foreach ($root in @('D:\dev-tools\java', 'C:\Program Files\Java', 'C:\Program Files\Eclipse Adoptium', 'C:\Program Files\Microsoft')) {
        if (Test-Path $root) {
            Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue |
                Sort-Object Name -Descending |
                ForEach-Object { $candidates.Add((Join-Path $_.FullName 'bin\java.exe')) }
        }
    }
    $cmd = Get-Command java.exe -ErrorAction SilentlyContinue
    if ($cmd) { $candidates.Add($cmd.Source) }

    $fallback = $null
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        foreach ($exe in ($candidates | Select-Object -Unique)) {
            if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { continue }
            $verOut = (& $exe -version 2>&1 | ForEach-Object { $_.ToString() }) -join ' '
            if ($verOut -match 'version "(\d+)') {
                $major = [int]$Matches[1]
                $resolved = (Resolve-Path -LiteralPath $exe).Path
                if ($major -eq 17) { return $resolved }
                if ($major -gt 17 -and -not $fallback) { $fallback = $resolved }
            }
        }
    } finally {
        $ErrorActionPreference = $prevEap
    }
    if ($fallback) { return $fallback }
    throw "Java 17+ executable not found. Set BREVIK_JAVA_EXE or JAVA_HOME."
}

function Resolve-NodeToolchain {
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:BREVIK_NODE_EXE) { $candidates.Add($env:BREVIK_NODE_EXE) }
    foreach ($root in @('D:\dev-tools\node', 'C:\Program Files\nodejs')) {
        if (Test-Path (Join-Path $root 'node.exe')) {
            $candidates.Add((Join-Path $root 'node.exe'))
        }
        if (Test-Path $root) {
            Get-ChildItem -Path $root -Directory -Filter 'node-*' -ErrorAction SilentlyContinue |
                Sort-Object Name -Descending |
                ForEach-Object { $candidates.Add((Join-Path $_.FullName 'node.exe')) }
        }
    }
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { $candidates.Add($cmd.Source) }

    $prevEapNode = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        foreach ($exe in ($candidates | Select-Object -Unique)) {
            if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { continue }
            $rawVer = (& $exe -v 2>$null | ForEach-Object { $_.ToString() }) -join ' '
            if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($rawVer)) { continue }
            $verText = $rawVer.Trim()
            if ($verText -match '^v(\d+)\.(\d+)') {
                $major = [int]$Matches[1]; $minor = [int]$Matches[2]
                if ($major -ge 24 -or ($major -eq 22 -and $minor -ge 22)) {
                    $dir = Split-Path -Parent (Resolve-Path -LiteralPath $exe).Path
                    $npmCmd = Join-Path $dir 'npm.cmd'
                    if (-not (Test-Path -LiteralPath $npmCmd)) {
                        throw "Found node at $exe but sibling npm.cmd is missing."
                    }
                    return [pscustomobject]@{
                        NodeExe = (Resolve-Path -LiteralPath $exe).Path
                        NpmCmd  = $npmCmd
                        BinDir  = $dir
                        Version = $verText
                    }
                }
            }
        }
    } finally {
        $ErrorActionPreference = $prevEapNode
    }
    throw "Node.js v22.22+ / v24+ executable not found. Set BREVIK_NODE_EXE or add portable Node to PATH."
}

function Resolve-MySqlToolchain {
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:BREVIK_MYSQL_BIN) { $candidates.Add($env:BREVIK_MYSQL_BIN) }
    $mysqldCmd = Get-Command mysqld.exe -ErrorAction SilentlyContinue
    if ($mysqldCmd) { $candidates.Add((Split-Path -Parent $mysqldCmd.Source)) }
    foreach ($base in @('C:\Program Files\MySQL', 'D:\dev-tools\mysql')) {
        if (Test-Path $base) {
            Get-ChildItem -Path $base -Directory -ErrorAction SilentlyContinue |
                Sort-Object Name -Descending |
                ForEach-Object { $candidates.Add((Join-Path $_.FullName 'bin')) }
        }
    }

    foreach ($bin in ($candidates | Select-Object -Unique)) {
        if (-not $bin) { continue }
        $mysqld = Join-Path $bin 'mysqld.exe'
        $mysql = Join-Path $bin 'mysql.exe'
        $mysqladmin = Join-Path $bin 'mysqladmin.exe'
        if ((Test-Path -LiteralPath $mysqld) -and (Test-Path -LiteralPath $mysql) -and (Test-Path -LiteralPath $mysqladmin)) {
            return [pscustomobject]@{
                BinDir     = (Resolve-Path -LiteralPath $bin).Path
                BaseDir    = Split-Path -Parent (Resolve-Path -LiteralPath $bin).Path
                Mysqld     = $mysqld
                Mysql      = $mysql
                MysqlAdmin = $mysqladmin
            }
        }
    }
    throw "MySQL 8.0 Server binaries (mysqld.exe, mysql.exe, mysqladmin.exe) not found. Set BREVIK_MYSQL_BIN."
}

function Invoke-WithToolchainEnv {
    param(
        [string]$JavaExe = '',
        [string]$NodeBinDir = '',
        [Parameter(Mandatory)][scriptblock]$ScriptBlock
    )
    $prevJavaHome = $env:JAVA_HOME
    $prevPath = $env:PATH
    $extraBins = New-Object System.Collections.Generic.List[string]
    if ($JavaExe) {
        $javaHome = Split-Path -Parent (Split-Path -Parent $JavaExe)
        $env:JAVA_HOME = $javaHome
        $extraBins.Add((Join-Path $javaHome 'bin')) | Out-Null
    }
    if ($NodeBinDir) {
        $extraBins.Add($NodeBinDir) | Out-Null
    }
    if ($extraBins.Count -gt 0) {
        $env:PATH = (($extraBins -join ';') + ";$prevPath")
    }
    try {
        & $ScriptBlock
    } finally {
        $env:JAVA_HOME = $prevJavaHome
        $env:PATH = $prevPath
    }
}

function Resolve-KafkaClasspath {
    param(
        [Parameter(Mandatory)][string]$RepoRoot,
        [Parameter(Mandatory)][string]$CacheFile,
        [string]$JavaExe = ''
    )
    if (Test-Path -LiteralPath $CacheFile) {
        $cached = (Get-Content -LiteralPath $CacheFile -Raw).Trim()
        if ($cached -match 'kafka-clients-3\.6\.' -and $cached -match 'kafka_2\.13-3\.6\.') {
            return $cached
        }
    }
    if (-not $JavaExe) { $JavaExe = Resolve-Java17 }
    $cpTemp = "$CacheFile.build"
    $mvnw = Join-Path $RepoRoot 'backend\mvnw.cmd'
    $pom = Join-Path $RepoRoot 'backend\pom.xml'
    Invoke-WithToolchainEnv -JavaExe $JavaExe -ScriptBlock {
        & $mvnw -f $pom -pl order-service -q dependency:build-classpath "-Dmdep.outputFile=$cpTemp" -DincludeScope=test
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $cpTemp)) {
            throw "Failed to resolve Apache Kafka KRaft classpath from Maven order-service test dependencies."
        }
    }
    $cp = (Get-Content -LiteralPath $cpTemp -Raw).Trim()
    Remove-Item -LiteralPath $cpTemp -Force -ErrorAction SilentlyContinue
    if ($cp -notmatch 'kafka_2\.13') {
        throw "Resolved classpath does not contain Apache Kafka server JARs."
    }
    Set-Content -LiteralPath $CacheFile -Value $cp -Encoding UTF8 -NoNewline
    return $cp
}

function Assert-IsolatedQaMysqlPort {
    param(
        [Parameter(Mandatory)][int]$MysqlPort,
        [int[]]$OtherPorts = @()
    )
    if ($MysqlPort -eq 3306 -or $MysqlPort -lt 1024 -or $MysqlPort -gt 65535) {
        throw "ISOLATION_VIOLATION: Refusing MySQL port $MysqlPort. QA stack must never target development MySQL (3306) and must use an unprivileged port (1024-65535)."
    }
    foreach ($p in $OtherPorts) {
        if ($p -eq 3306) {
            throw "ISOLATION_VIOLATION: Refusing QA service port 3306 (reserved for development MySQL)."
        }
        if ($p -gt 0 -and ($p -lt 1024 -or $p -gt 65535)) {
            throw "INVALID_PORT: QA service port $p must be between 1024 and 65535."
        }
    }
}

function Resolve-QaPath {
    param(
        [Parameter(Mandatory)][string]$Path,
        [string]$BasePath = (Get-Location).Path
    )
    if ([System.IO.Path]::IsPathRooted($Path)) {
        return [System.IO.Path]::GetFullPath($Path)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $BasePath $Path))
}

function New-QaMysqlServerArgs {
    param(
        [Parameter(Mandatory)][string]$BaseDir,
        [Parameter(Mandatory)][string]$DataDir,
        [Parameter(Mandatory)][int]$Port,
        [Parameter(Mandatory)][string]$LogErrorPath
    )
    return @(
        '--no-defaults',
        (Format-ProcessArg "--basedir=$BaseDir"),
        (Format-ProcessArg "--datadir=$DataDir"),
        "--port=$Port",
        '--bind-address=127.0.0.1',
        '--innodb-buffer-pool-size=48M',
        '--mysqlx=0',
        (Format-ProcessArg "--log-error=$LogErrorPath")
    )
}

function Assert-PortsAvailable {
    param([Parameter(Mandatory)][int[]]$Ports)
    $occupied = @()
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $Ports -contains $_.LocalPort })
    foreach ($l in $listeners) {
        $proc = Get-Process -Id $l.OwningProcess -ErrorAction SilentlyContinue
        $pname = if ($proc) { $proc.ProcessName } else { 'unknown' }
        $occupied += "port $($l.LocalPort) (PID $($l.OwningProcess), $pname)"
    }
    if ($occupied.Count -gt 0) {
        $unique = ($occupied | Select-Object -Unique) -join '; '
        throw "PORT_CONFLICT: Refusing to start QA stack because required ports are already occupied: $unique. Stop the owning service or choose unused ports; existing unrelated processes are never terminated automatically."
    }
}

function Wait-QaMysqlReady {
    param(
        [Parameter(Mandatory)][string]$MysqlExe,
        [Parameter(Mandatory)][int]$Port,
        [Parameter(Mandatory)][string]$User,
        [string]$Password = '',
        [System.Diagnostics.Process]$Process = $null,
        [int]$TimeoutSeconds = 35
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ($true) {
        $remainingMs = [int][Math]::Ceiling(($deadline - (Get-Date)).TotalMilliseconds)
        if ($remainingMs -le 0) { break }
        if ($Process -and $Process.HasExited) {
            throw "Isolated mysqld (PID $($Process.Id)) exited unexpectedly before database readiness."
        }
        $perCallBudget = [Math]::Max(500, [Math]::Min(3000, $remainingMs))
        $rc = Invoke-MysqlTool -ExePath $MysqlExe -Password $Password -TimeoutMs $perCallBudget -Arguments @(
            '--no-defaults', '--protocol=TCP', '--host=127.0.0.1', "--port=$Port", '--connect-timeout=2',
            '-u', $User, '-N', '-B', '-e', 'SELECT /*+ MAX_EXECUTION_TIME(2000) */ 1;'
        )
        if ($rc.ExitCode -eq 0 -and $rc.Output.Trim() -eq '1') {
            return $true
        }
        if ((Get-Date) -ge $deadline) { break }
        Start-Sleep -Milliseconds 500
    }
    throw "Timed out waiting for authenticated MySQL readiness (SELECT 1) on port $Port."
}

function Register-TrackedProcess {
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.List[object]]$Registry,
        [Parameter(Mandatory)][string]$RegistryPath,
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][System.Diagnostics.Process]$Process,
        [Parameter(Mandatory)][string]$CommandMatch,
        [int]$Port = 0,
        [switch]$SimulateFailureForTest
    )
    $startTicks = 0L
    try { $startTicks = $Process.StartTime.ToUniversalTime().Ticks } catch { }
    $entry = [pscustomobject]@{
        name              = $Name
        pid               = [int]$Process.Id
        processName       = $Process.ProcessName
        startTimeUtcTicks = $startTicks
        commandMatch      = $CommandMatch
        port              = $Port
    }
    try {
        if ($SimulateFailureForTest) {
            throw "SIMULATED_REGISTRY_WRITE_FAILURE: injected fault while saving '$Name' to $RegistryPath"
        }
        $idx = -1
        for ($i = 0; $i -lt $Registry.Count; $i++) {
            if ([string]$Registry[$i].name -eq $Name) { $idx = $i; break }
        }
        if ($idx -ge 0) {
            $Registry[$idx] = $entry
        } else {
            $Registry.Add($entry) | Out-Null
        }
        $tmpPath = "$RegistryPath.tmp.$PID"
        $Registry | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $tmpPath -Encoding UTF8
        Move-Item -LiteralPath $tmpPath -Destination $RegistryPath -Force
    } catch {
        $regErr = $_.Exception.Message
        $rollbackStatus = Stop-TrackedProcessSafely -Entry $entry
        if ($rollbackStatus -notin @('ALREADY_EXITED', 'STOPPED_GRACEFUL', 'STOPPED_FORCE')) {
            throw "PROCESS_REGISTRATION_AND_ROLLBACK_FAILED ($Name, PID $($Process.Id)): registration='$regErr'; rollback='$rollbackStatus'"
        }
        throw "PROCESS_REGISTRATION_FAILED ($Name, PID $($Process.Id), rolled back '$rollbackStatus'): $regErr"
    }
}

function Get-BrevikQaServiceDefs {
    param([int]$GatewayPort = 8080)
    return @{
        user         = @{ port = 8081; tier = 1; heap = '112m'; jar = 'backend\user-service\target\user-service-1.0.0.jar'; schema = 'ecommerce_user_qa' }
        catalog      = @{ port = 8082; tier = 1; heap = '128m'; jar = 'backend\catalog-service\target\catalog-service-1.0.0.jar'; schema = 'ecommerce_catalog_qa' }
        inventory    = @{ port = 8083; tier = 1; heap = '144m'; jar = 'backend\inventory-service\target\inventory-service-1.0.0.jar'; schema = 'ecommerce_inventory_qa'; needsKafka = $true }
        notification = @{ port = 8086; tier = 1; heap = '128m'; jar = 'backend\notification-service\target\notification-service-1.0.0.jar'; schema = 'ecommerce_notification_qa'; needsKafka = $true }
        order        = @{ port = 8084; tier = 2; heap = '144m'; jar = 'backend\order-service\target\order-service-1.0.0.jar'; schema = 'ecommerce_order_qa'; needsKafka = $true }
        payment      = @{ port = 8085; tier = 2; heap = '144m'; jar = 'backend\payment-service\target\payment-service-1.0.0.jar'; schema = 'ecommerce_payment_qa'; needsKafka = $true }
        gateway      = @{ port = $GatewayPort; tier = 3; heap = '112m'; jar = 'backend\gateway-service\target\gateway-service-1.0.0.jar'; schema = $null }
    }
}

function Get-BrevikQaServiceEnv {
    param(
        [Parameter(Mandatory)][hashtable]$ServiceDefs,
        [Parameter(Mandatory)][int]$MysqlPort,
        [Parameter(Mandatory)][string]$DbUser,
        [Parameter(Mandatory)][string]$DbPass,
        [Parameter(Mandatory)][string]$JwtSecret,
        [Parameter(Mandatory)][string]$InternalSecret,
        [Parameter(Mandatory)][int]$KafkaPort,
        [Parameter(Mandatory)][int]$GatewayPort,
        [Parameter(Mandatory)][int]$SpaPort,
        [bool]$NeedKafka = $true
    )
    return @{
        MYSQL_HOST                           = '127.0.0.1'
        MYSQL_PORT                           = [string]$MysqlPort
        MYSQL_APP_USER                       = $DbUser
        MYSQL_APP_PASSWORD                   = $DbPass
        MYSQL_USER_DB                        = 'ecommerce_user_qa'
        MYSQL_CATALOG_DB                     = 'ecommerce_catalog_qa'
        MYSQL_INVENTORY_DB                   = 'ecommerce_inventory_qa'
        MYSQL_ORDER_DB                       = 'ecommerce_order_qa'
        MYSQL_PAYMENT_DB                     = 'ecommerce_payment_qa'
        MYSQL_NOTIFICATION_DB                = 'ecommerce_notification_qa'
        JWT_SECRET                           = $JwtSecret
        INTERNAL_SERVICE_SECRET              = $InternalSecret
        KAFKA_BOOTSTRAP_SERVERS              = "127.0.0.1:$KafkaPort"
        OUTBOX_RETRY_DELAY_MS                = '1500'
        OUTBOX_SCHEDULING_ENABLED            = if ($NeedKafka) { 'true' } else { 'false' }
        PAYMENT_SIMULATED_GATEWAY_ENABLED    = 'true'
        PAYMENT_SIMULATED_DEFAULT_OUTCOME    = 'SUCCEEDED'
        NOTIFICATION_SIMULATED_ENABLED       = 'true'
        NOTIFICATION_SIMULATED_DEFAULT_OUTCOME = 'SENT'
        USER_SERVICE_URL                     = "http://127.0.0.1:$($ServiceDefs.user.port)"
        CATALOG_SERVICE_URL                  = "http://127.0.0.1:$($ServiceDefs.catalog.port)"
        INVENTORY_SERVICE_URL                = "http://127.0.0.1:$($ServiceDefs.inventory.port)"
        ORDER_SERVICE_URL                    = "http://127.0.0.1:$($ServiceDefs.order.port)"
        PAYMENT_SERVICE_URL                  = "http://127.0.0.1:$($ServiceDefs.payment.port)"
        NOTIFICATION_SERVICE_URL             = "http://127.0.0.1:$($ServiceDefs.notification.port)"
        USER_SERVICE_PORT                    = [string]$ServiceDefs.user.port
        CATALOG_SERVICE_PORT                 = [string]$ServiceDefs.catalog.port
        INVENTORY_SERVICE_PORT               = [string]$ServiceDefs.inventory.port
        ORDER_SERVICE_PORT                   = [string]$ServiceDefs.order.port
        PAYMENT_SERVICE_PORT                 = [string]$ServiceDefs.payment.port
        NOTIFICATION_SERVICE_PORT            = [string]$ServiceDefs.notification.port
        GATEWAY_SERVICE_PORT                 = [string]$GatewayPort
        CORS_ALLOWED_ORIGINS                 = "http://localhost:$SpaPort,http://127.0.0.1:$SpaPort"
        GATEWAY_DOCS_PUBLIC                  = 'false'
    }
}

function Invoke-MysqlTool {
    param(
        [Parameter(Mandatory)][string]$ExePath,
        [Parameter(Mandatory)][string[]]$Arguments,
        [string]$Password = '',
        [string]$InputText = $null,
        [int]$TimeoutMs = 0
    )
    $prevPwd = $env:MYSQL_PWD
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $hasInput = -not [string]::IsNullOrEmpty($InputText)
    try {
        if ($Password) { $env:MYSQL_PWD = $Password } else { Remove-Item Env:MYSQL_PWD -ErrorAction SilentlyContinue }
        if ($TimeoutMs -gt 0 -and (-not $hasInput)) {
            $psi = [System.Diagnostics.ProcessStartInfo]::new()
            $psi.FileName = $ExePath
            $psi.Arguments = (@($Arguments | ForEach-Object { Format-ProcessArg $_ }) -join ' ')
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $true
            $proc = [System.Diagnostics.Process]::Start($psi)
            try {
                $outTask = $proc.StandardOutput.ReadToEndAsync()
                $errTask = $proc.StandardError.ReadToEndAsync()
                if (-not $proc.WaitForExit($TimeoutMs)) {
                    try { $proc.Kill() } catch { }
                    try { $proc.WaitForExit(2000) | Out-Null } catch { }
                    return [pscustomobject]@{
                        ExitCode = 124
                        Output   = "MYSQL_TOOL_TIMEOUT_AFTER_${TimeoutMs}MS"
                    }
                }
                [void][System.Threading.Tasks.Task]::WaitAll(@($outTask, $errTask), 2000)
                $combined = @($outTask.Result, $errTask.Result) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
                return [pscustomobject]@{
                    ExitCode = [int]$proc.ExitCode
                    Output   = ($combined -join "`n").Trim()
                }
            } finally {
                $proc.Dispose()
            }
        }
        $out = if ($hasInput) {
            @($InputText | & $ExePath @Arguments 2>&1)
        } else {
            @(& $ExePath @Arguments 2>&1)
        }
        $code = $LASTEXITCODE
        return [pscustomobject]@{
            ExitCode = [int]$code
            Output   = (($out | ForEach-Object { $_.ToString() }) -join "`n").Trim()
        }
    } finally {
        $ErrorActionPreference = $prevEap
        if ($null -ne $prevPwd) { $env:MYSQL_PWD = $prevPwd } else { Remove-Item Env:MYSQL_PWD -ErrorAction SilentlyContinue }
    }
}

function Get-VerifiedQaMysqlWorkers {
    param([Parameter(Mandatory)]$Entry)
    $port = [int]$Entry.port
    if ($Entry.name -ne 'mysql' -or $port -le 0 -or $port -eq 3306 -or -not $Entry.commandMatch) {
        return @()
    }
    $guardianPid = [int]$Entry.pid
    $expectedTicks = [long]$Entry.startTimeUtcTicks
    if ($expectedTicks -le 0) {
        return @()
    }
    $cims = @(Get-CimInstance Win32_Process -Filter "Name = 'mysqld.exe'" -ErrorAction SilentlyContinue)
    $matched = New-Object System.Collections.Generic.List[object]
    foreach ($c in $cims) {
        $pidVal = [int]$c.ProcessId
        if ($pidVal -eq $guardianPid) { continue }
        $cmd = [string]$c.CommandLine
        if (-not $cmd) { continue }
        # Require 4-factor ownership: parent guardian PID + start time + literal QA datadir + exact QA port (never 3306)
        if ([int]$c.ParentProcessId -ne $guardianPid) { continue }
        if (($cmd.IndexOf([string]$Entry.commandMatch, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) -or ($cmd -notmatch "--port=$port(?:\s|$)") -or ($cmd -match '--port=3306(?:\s|$)')) {
            continue
        }
        try {
            $p = Get-Process -Id $pidVal -ErrorAction Stop
            if ($p.ProcessName -ne 'mysqld') { continue }
            $actualTicks = $p.StartTime.ToUniversalTime().Ticks
            if ($actualTicks -lt ($expectedTicks - 50000000L)) { continue }
            $matched.Add($p) | Out-Null
        } catch {
            continue
        }
    }
    return $matched.ToArray()
}

function Wait-PortReleased {
    param(
        [int]$Port,
        [int]$TimeoutMs = 2000
    )
    if ($Port -le 0) { return $null }
    $deadline = (Get-Date).AddMilliseconds($TimeoutMs)
    while ($true) {
        $listener = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { [int]$_.LocalPort -eq $Port } | Select-Object -First 1)
        if ($listener.Count -eq 0) { return $null }
        if ((Get-Date) -ge $deadline) { return $listener[0] }
        Start-Sleep -Milliseconds 100
    }
}

function Stop-TrackedProcessSafely {
    param(
        [Parameter(Mandatory)]$Entry,
        [hashtable]$MysqlConfig = $null
    )
    $targetPid = [int]$Entry.pid
    $port = [int]$Entry.port
    $proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
    $pidReused = $false

    if ($proc) {
        if ($Entry.startTimeUtcTicks -gt 0) {
            try {
                $actualTicks = $proc.StartTime.ToUniversalTime().Ticks
                if ([Math]::Abs($actualTicks - [long]$Entry.startTimeUtcTicks) -gt 50000000L) {
                    $pidReused = $true
                    $proc = $null
                }
            } catch {
                return "SKIPPED_PID_UNVERIFIED"
            }
        }
        if ($proc) {
            try {
                $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $targetPid" -ErrorAction SilentlyContinue
                if (-not $cim -or -not $cim.CommandLine -or ($cim.CommandLine.IndexOf([string]$Entry.commandMatch, [System.StringComparison]::OrdinalIgnoreCase) -lt 0)) {
                    return "SKIPPED_COMMAND_MISMATCH"
                }
            } catch {
                return "SKIPPED_CIM_UNVERIFIED"
            }
        }
    }

    $workers = @(Get-VerifiedQaMysqlWorkers -Entry $Entry)
    $targetsToStop = New-Object System.Collections.Generic.List[object]
    if ($proc) { $targetsToStop.Add($proc) | Out-Null }
    foreach ($w in $workers) { $targetsToStop.Add($w) | Out-Null }

    if ($targetsToStop.Count -eq 0) {
        $lingering = Wait-PortReleased -Port $port -TimeoutMs 500
        if ($lingering) {
            return "STOP_ERROR: port $port still listening (PID $($lingering.OwningProcess)) after tracked PID $targetPid exited"
        }
        return $(if ($pidReused) { "SKIPPED_PID_REUSED" } else { "ALREADY_EXITED" })
    }

    if ($Entry.name -eq 'mysql' -and $MysqlConfig -and (Test-Path -LiteralPath $MysqlConfig.MysqlAdmin)) {
        try {
            Invoke-MysqlTool -ExePath $MysqlConfig.MysqlAdmin -Password $MysqlConfig.Pass -Arguments @(
                '--no-defaults', '--protocol=TCP', '--host=127.0.0.1', "--port=$port", "-u$($MysqlConfig.User)", 'shutdown'
            ) 2>$null | Out-Null
            $allGraceful = $true
            foreach ($t in $targetsToStop) {
                $t.WaitForExit(10000) | Out-Null
                if (-not $t.HasExited) { $allGraceful = $false }
            }
            if ($allGraceful) {
                $lingering = Wait-PortReleased -Port $port -TimeoutMs 2000
                if (-not $lingering) { return "STOPPED_GRACEFUL" }
            }
        } catch { }
    }

    foreach ($t in $targetsToStop) {
        if ($t.HasExited) { continue }
        try {
            Stop-Process -Id $t.Id -Force -ErrorAction Stop
            $t.WaitForExit(8000) | Out-Null
            if (-not $t.HasExited) {
                return "STOP_ERROR: process $($t.Id) did not exit within timeout"
            }
        } catch {
            return "STOP_ERROR: $($_.Exception.Message)"
        }
    }

    $lingering = Wait-PortReleased -Port $port -TimeoutMs 2000
    if ($lingering) {
        return "STOP_ERROR: port $port still listening (PID $($lingering.OwningProcess))"
    }
    return "STOPPED_FORCE"
}

function New-RandomQaSecret {
    param([int]$ByteLength = 32, [switch]$AlphanumericOnly)
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] $ByteLength
    $rng.GetBytes($bytes)
    $raw = [Convert]::ToBase64String($bytes)
    if ($AlphanumericOnly) {
        return ($raw -replace '[^a-zA-Z0-9]', 'Q')
    }
    return $raw
}

function Wait-HttpHealth {
    param(
        [Parameter(Mandatory)][string]$Url,
        [Parameter(Mandatory)][int]$TimeoutSeconds,
        [Parameter(Mandatory)][string]$Name,
        [int]$ProcessId = 0,
        [switch]$RequireActuatorUp
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if ($ProcessId -gt 0) {
            $p = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
            if (-not $p -or $p.HasExited) {
                throw "Process '$Name' (PID $ProcessId) exited prematurely before becoming ready."
            }
        }
        try {
            $resp = Invoke-WebRequest -Uri $Url -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
            if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) {
                if ($RequireActuatorUp) {
                    $text = if ($resp.Content -is [byte[]]) {
                        [System.Text.Encoding]::UTF8.GetString($resp.Content)
                    } else {
                        [string]$resp.Content
                    }
                    $json = $text | ConvertFrom-Json
                    if ($json.status -eq 'UP') { return $true }
                } else {
                    return $true
                }
            }
        } catch { }
        Start-Sleep -Milliseconds 600
    }
    throw "Timed out waiting ${TimeoutSeconds}s for '$Name' readiness at $Url"
}

Export-ModuleMember -Function *
