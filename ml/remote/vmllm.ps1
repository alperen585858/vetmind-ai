# VetMind private LLM server (llama.cpp llama-server) on the Windows GPU workstation.
# Driven by `ml/remote/gpu.sh llm ...`. Windows PowerShell 5.1, ASCII only.
#   C:\vetmind-train\llm\bin\<build>\   llama.cpp CUDA 12.4 build (works with driver 556.39, Pascal sm_61)
#   C:\vetmind-train\llm\models\        GGUF files, each verified against its published sha256
#   C:\vetmind-train\llm\server\        serve.ps1, <role>.conf, <role>.log  (role: chat | embed)
# Each server listens only on the Tailscale address; the firewall rule admits only 100.64.0.0/10.
param(
    [Parameter(Position = 0)][string]$Cmd = "help",
    [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Rest = @()
)
$ErrorActionPreference = "Stop"
$Root = "C:\vetmind-train\llm"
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
function Role([string]$r) { if ($r -notin "chat", "embed") { throw "role is chat or embed: $r" }; return $r }
function Roles() { if ($Rest.Count) { return @(Role $Rest[0]) } return @("chat", "embed") }
function TaskName([string]$role) { return "VetMind LLM $role" }
function ServerProcess([string]$role) {
    $port = (Conf $role).port
    if (-not $port) { return $null }
    return Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" |
        Where-Object { $_.CommandLine -match ('--port ' + $port + '( |$)') } | Select-Object -First 1
}
function Conf([string]$role) {
    $c = @{}
    if (Test-Path "$Root\server\$role.conf") {
        Get-Content "$Root\server\$role.conf" | ForEach-Object { $k, $v = $_ -split "=", 2; if ($k) { $c[$k] = $v } }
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
        $ErrorActionPreference = "Continue"  # the version banner goes to stderr; PowerShell 5.1 would abort
        & "$dir\llama-server.exe" --version 2>&1 | ForEach-Object { "$_" }
        if ($LASTEXITCODE) { throw "llama-server does not start: exit $LASTEXITCODE" }
    }
    "configure" {
        # ROLE chat|embed: writes <role>.conf, registers a startup task and a Tailscale-only firewall rule.
        $role = Role (Need 0 "role"); $build = SafeFile (Need 1 "build"); $model = SafeFile (Need 2 "model file")
        $ctx = [int](Need 3 "context"); $port = [int](Need 4 "port"); $alias = SafeFile (Need 5 "alias")
        if (-not (Test-Path "$Root\bin\$build\llama-server.exe")) { throw "build $build not installed" }
        if (-not (Test-Path "$Root\models\$model")) { throw "model $model not downloaded" }
        # chat: Qwen3 non-thinking (reasoning budget 0), sampling from the Qwen3 card, one slot so the
        # KV cache is exactly ctx tokens. embed: bge-m3 (CLS pooling, normalised), whole inputs in one batch.
        $flags = if ($role -eq "chat") {
            "-np 1 --jinja --reasoning-budget 0 --temp 0.7 --top-p 0.8 --top-k 20 --min-p 0"
        } else {
            "-np 1 --embedding --pooling cls -b $ctx -ub $ctx"
        }
        @("build=$build", "model=$model", "alias=$alias", "ctx=$ctx", "port=$port", "flags=$flags") |
            Set-Content "$Root\server\$role.conf" -Encoding ascii
        @(
            'param([string]$Role)',
            '$ErrorActionPreference = "Continue"',
            ('$root = "' + $Root + '"'),  # parentheses: a comma binds tighter than + and would split the line
            '$c = @{}; Get-Content "$root\server\$Role.conf" | ForEach-Object { $k, $v = $_ -split "=", 2; $c[$k] = $v }',
            '$log = "$root\server\$Role.log"',
            'while ($true) {',
            '    $ip = (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias "Tailscale" -ErrorAction SilentlyContinue).IPAddress',
            '    if (-not $ip) { Start-Sleep 5; continue }',
            '    Add-Content $log ("=== start " + (Get-Date).ToString("o") + " " + $c.model + " on " + $ip) -Encoding ascii',
            '    $exe = "$root\bin\" + $c.build + "\llama-server.exe"',
            '    $cmdArgs = "-m $root\models\" + $c.model + " -a " + $c.alias + " --host $ip --port " + $c.port + " -c " + $c.ctx + " -ngl 99 --metrics --no-webui " + $c.flags',
            '    & cmd.exe /c "$exe $cmdArgs >> $log 2>&1"',
            '    Add-Content $log ("=== exit " + $LASTEXITCODE + " " + (Get-Date).ToString("o")) -Encoding ascii',
            '    if (Test-Path "$root\server\$Role.stopped") { break }',
            '    Start-Sleep 10',
            '}'
        ) | Set-Content "$Root\server\serve.ps1" -Encoding ascii
        $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File $Root\server\serve.ps1 -Role $role"
        $trigger = New-ScheduledTaskTrigger -AtStartup
        # Not SYSTEM: every account of this shared machine may write to $Root.
        $principal = New-ScheduledTaskPrincipal -UserId "NT AUTHORITY\LOCAL SERVICE" -LogonType ServiceAccount -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName (TaskName $role) -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
        $rule = "VetMind LLM $role (Tailscale only)"
        Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
        New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $port -RemoteAddress "100.64.0.0/10" -Action Allow | Out-Null
        "configured $role : $model as '$alias', context $ctx, port $port (Tailscale only); starts at boot"
    }
    "start" {
        foreach ($role in (Roles)) {
            Remove-Item "$Root\server\$role.stopped" -ErrorAction SilentlyContinue
            Start-ScheduledTask -TaskName (TaskName $role)
            "started $role"
        }
    }
    "stop" {
        # Frees the GPU (e.g. for training). Stays stopped until `start` or the next boot.
        foreach ($role in (Roles)) {
            New-Item "$Root\server\$role.stopped" -ItemType File -Force | Out-Null
            Stop-ScheduledTask -TaskName (TaskName $role) -ErrorAction SilentlyContinue
            $p = ServerProcess $role
            if ($p) { taskkill.exe /PID $p.ProcessId /F | Out-Null }
            "stopped $role"
        }
    }
    "status" {
        $ip = TailscaleIp
        foreach ($role in "chat", "embed") {
            $c = Conf $role
            if (-not $c.port) { "$role : not configured"; continue }
            $t = Get-ScheduledTask -TaskName (TaskName $role) -ErrorAction SilentlyContinue
            $p = ServerProcess $role
            $h = "-"
            if ($p -and $ip) {
                try { $h = (Invoke-RestMethod "http://${ip}:$($c.port)/health" -TimeoutSec 5 | ConvertTo-Json -Compress) }
                catch { $h = "not ready" }
            }
            "{0,-5} : task {1}, {2}, health {3}" -f $role, $(if ($t) { $t.State } else { "-" }), $(if ($p) { "pid $($p.ProcessId)" } else { "not running" }), $h
            "        $($c.alias) ($($c.model)) on http://${ip}:$($c.port)/v1  ctx $($c.ctx)  build $($c.build)"
        }
        "gpu   : " + (nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader)
    }
    "log" {
        $role = Role (Need 0 "role"); $n = if ($Rest.Count -gt 1) { [int]$Rest[1] } else { 40 }
        Get-Content "$Root\server\$role.log" -Tail $n
    }
    default {
        "commands: download URL SHA FILE | downloads | install-bin BUILD ZIP SHA CUDARTZIP SHA | configure ROLE BUILD MODEL CTX PORT ALIAS | start [ROLE] | stop [ROLE] | status | log ROLE [N]"
    }
}
