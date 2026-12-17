# VetMind private LLM server (llama.cpp llama-server) on the Windows GPU workstation.
# Driven by `ml/remote/gpu.sh llm ...`. Windows PowerShell 5.1, ASCII only.
#   C:\vetmind-train\llm\bin\<build>\   llama.cpp CUDA 12.4 build (works with driver 556.39, Pascal sm_61)
#   C:\vetmind-train\llm\models\        GGUF files, each verified against its published sha256
#   C:\vetmind-train\llm\server\        serve.ps1, server.conf, server.log
# The server listens only on the Tailscale address; the firewall rule admits only 100.64.0.0/10.
param(
    [Parameter(Position = 0)][string]$Cmd = "help",
    [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Rest = @()
)
$ErrorActionPreference = "Stop"
$Root = "C:\vetmind-train\llm"
$Task = "VetMind LLM"
$Rule = "VetMind LLM (Tailscale only)"
foreach ($d in "bin", "models", "server", "downloads") { New-Item -ItemType Directory -Force -Path "$Root\$d" | Out-Null }

function Need([int]$i, [string]$what) {
    if ($Rest.Count -le $i -or -not $Rest[$i]) { throw "missing argument: $what" }
    return $Rest[$i]
}
function SafeFile([string]$s) {
    if ($s -notmatch '^[A-Za-z0-9._-]+$') { throw "bad file name: $s" }
    return $s
}
function Sha([string]$p) { return (Get-FileHash $p -Algorithm SHA256).Hash.ToLower() }
function Conf() {
    $c = @{}
    if (Test-Path "$Root\server\server.conf") {
        Get-Content "$Root\server\server.conf" | ForEach-Object { $k, $v = $_ -split "=", 2; if ($k) { $c[$k] = $v } }
    }
    return $c
}
function TailscaleIp() {
    return (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias "Tailscale" -ErrorAction SilentlyContinue).IPAddress
}

switch ($Cmd) {
    "download" {
        # Detached, resumable download that verifies the sha256 at the end; survives SSH disconnects.
        $url = Need 0 "url"; $sha = (Need 1 "sha256").ToLower(); $file = SafeFile (Need 2 "file name")
        $dest = "$Root\models\$file"
        if ((Test-Path $dest) -and ((Sha $dest) -eq $sha)) { "already present and verified: $file"; break }
        $part = "$Root\downloads\$file.part"; $log = "$Root\downloads\$file.log"
        @(
            "Set-Content '$log' ('start ' + (Get-Date).ToString('o')) -Encoding ascii",
            "& curl.exe -L --fail --retry 20 --retry-delay 10 -C - -s -S -o '$part' '$url' 2>&1 | Add-Content '$log' -Encoding ascii",
            "if (`$LASTEXITCODE) { Add-Content '$log' ('curl failed ' + `$LASTEXITCODE) -Encoding ascii; exit 1 }",
            "`$got = (Get-FileHash '$part' -Algorithm SHA256).Hash.ToLower()",
            "if (`$got -ne '$sha') { Add-Content '$log' ('sha256 MISMATCH ' + `$got) -Encoding ascii; Remove-Item '$part'; exit 1 }",
            "Move-Item -Force '$part' '$dest'",
            "Add-Content '$log' ('done sha256 ok ' + (Get-Date).ToString('o')) -Encoding ascii"
        ) | Set-Content "$Root\downloads\$file.ps1" -Encoding ascii
        $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Root\downloads\$file.ps1"
        }
        if ($r.ReturnValue -ne 0) { throw "process create failed: $($r.ReturnValue)" }
        "downloading $file (pid $($r.ProcessId)); check with: gpu.sh llm downloads"
    }
    "downloads" {
        Get-ChildItem "$Root\downloads\*.log" -ErrorAction SilentlyContinue | ForEach-Object {
            $name = $_.BaseName; $part = "$Root\downloads\$name.part"
            $size = if (Test-Path $part) { "{0:N2} GiB so far" -f ((Get-Item $part).Length / 1GB) } else { "" }
            "{0}: {1} {2}" -f $name, ((Get-Content $_.FullName -Tail 1) -as [string]).Trim(), $size
        }
        Get-ChildItem "$Root\models" -File | ForEach-Object { "model {0} {1:N2} GiB" -f $_.Name, ($_.Length / 1GB) }
    }
    "install-bin" {
        # Zips were copied to downloads\ by gpu.sh; verify, then extract into bin\<build>.
        $build = SafeFile (Need 0 "build"); $zipA = SafeFile (Need 1 "zip"); $shaA = (Need 2 "sha").ToLower()
        $zipB = SafeFile (Need 3 "cudart zip"); $shaB = (Need 4 "sha").ToLower()
        foreach ($p in @(@($zipA, $shaA), @($zipB, $shaB))) {
            $got = Sha "$Root\downloads\$($p[0])"
            if ($got -ne $p[1]) { throw "sha256 mismatch for $($p[0]): $got" }
            "sha256 ok $($p[0])"
        }
        $dir = "$Root\bin\$build"
        if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
        New-Item -ItemType Directory $dir | Out-Null
        foreach ($z in $zipA, $zipB) {
            tar.exe -xf "$Root\downloads\$z" -C $dir
            if ($LASTEXITCODE) { throw "extract failed: $z" }
            Remove-Item "$Root\downloads\$z"
        }
        & "$dir\llama-server.exe" --version 2>&1 | ForEach-Object { "$_" }
    }
    "configure" {
        # Writes server.conf + serve.ps1, registers the startup task (SYSTEM) and the firewall rule.
        $build = SafeFile (Need 0 "build"); $model = SafeFile (Need 1 "model file")
        $ctx = [int](Need 2 "context"); $port = [int](Need 3 "port")
        if (-not (Test-Path "$Root\bin\$build\llama-server.exe")) { throw "build $build not installed" }
        if (-not (Test-Path "$Root\models\$model")) { throw "model $model not downloaded" }
        $alias = ($model -replace '\.gguf$', '').ToLower()
        @("build=$build", "model=$model", "alias=$alias", "ctx=$ctx", "port=$port") | Set-Content "$Root\server\server.conf" -Encoding ascii
        @(
            '$ErrorActionPreference = "Continue"',
            '$root = "' + $Root + '"',
            '$c = @{}; Get-Content "$root\server\server.conf" | ForEach-Object { $k, $v = $_ -split "=", 2; $c[$k] = $v }',
            'while ($true) {',
            '    $ip = (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias "Tailscale" -ErrorAction SilentlyContinue).IPAddress',
            '    if (-not $ip) { Start-Sleep 5; continue }',
            '    Add-Content "$root\server\server.log" ("=== start " + (Get-Date).ToString("o") + " " + $c.model + " on " + $ip) -Encoding ascii',
            '    # Qwen3 non-thinking: reasoning budget 0. One slot, so the KV cache stays at ctx tokens.',
            '    $exe = "$root\bin\" + $c.build + "\llama-server.exe"',
            '    $cmdArgs = "-m $root\models\" + $c.model + " -a " + $c.alias + " --host $ip --port " + $c.port + " -c " + $c.ctx + " -np 1 -ngl 99 --jinja --reasoning-budget 0 --temp 0.7 --top-p 0.8 --top-k 20 --min-p 0 --metrics --no-webui"',
            '    & cmd.exe /c "$exe $cmdArgs >> $root\server\server.log 2>&1"',
            '    Add-Content "$root\server\server.log" ("=== exit " + $LASTEXITCODE + " " + (Get-Date).ToString("o")) -Encoding ascii',
            '    if (Test-Path "$root\server\stopped") { break }',
            '    Start-Sleep 10',
            '}'
        ) | Set-Content "$Root\server\serve.ps1" -Encoding ascii
        $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File $Root\server\serve.ps1"
        $trigger = New-ScheduledTaskTrigger -AtStartup
        $principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $Task -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
        Get-NetFirewallRule -DisplayName $Rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
        New-NetFirewallRule -DisplayName $Rule -Direction Inbound -Protocol TCP -LocalPort $port -RemoteAddress "100.64.0.0/10" -Action Allow | Out-Null
        "configured: $model, context $ctx, port $port (Tailscale only); task '$Task' starts at boot"
    }
    "start" {
        Remove-Item "$Root\server\stopped" -ErrorAction SilentlyContinue
        Start-ScheduledTask -TaskName $Task
        "started task '$Task'"
    }
    "stop" {
        # Frees the GPU (e.g. for training). Stays stopped until `start` or the next boot.
        New-Item "$Root\server\stopped" -ItemType File -Force | Out-Null
        Stop-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue
        Get-Process llama-server -ErrorAction SilentlyContinue | Stop-Process -Force
        "stopped"
    }
    "status" {
        $c = Conf
        $t = Get-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue
        "task     : " + $(if ($t) { $t.State } else { "not configured" })
        "config   : model=$($c.model) alias=$($c.alias) ctx=$($c.ctx) port=$($c.port) build=$($c.build)"
        $p = Get-Process llama-server -ErrorAction SilentlyContinue
        "process  : " + $(if ($p) { "pid $($p.Id), $([int]($p.WorkingSet64 / 1MB)) MB RAM" } else { "not running" })
        $ip = TailscaleIp
        if ($p -and $ip -and $c.port) {
            try { "health   : " + (Invoke-RestMethod "http://${ip}:$($c.port)/health" -TimeoutSec 5 | ConvertTo-Json -Compress) }
            catch { "health   : not ready ($($_.Exception.Message))" }
        }
        "gpu      : " + (nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader)
        if (Test-Path "$Root\server\server.log") { Get-Content "$Root\server\server.log" -Tail 3 }
    }
    "log" {
        $n = if ($Rest.Count) { [int]$Rest[0] } else { 40 }
        Get-Content "$Root\server\server.log" -Tail $n
    }
    default {
        "commands: download URL SHA FILE | downloads | install-bin BUILD ZIP SHA CUDARTZIP SHA | configure BUILD MODEL CTX PORT | start | stop | status | log [N]"
    }
}
