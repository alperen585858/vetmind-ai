# VetMind remote training helper. Runs ON the Windows GPU workstation; driven by ml/remote/gpu.sh.
# Everything lives under C:\vetmind-train, outside the auto-synced repository:
#   src\<commit>\   code snapshot of one exact commit (git archive of ml/)
#   envs\<name>\    venv with --system-site-packages (reuses the installed torch+CUDA)
#   data\           datasets
#   runs\<name>\    run.json, train.log, gpu-*.csv, checkpoints, exitcode.txt
# Windows PowerShell 5.1 compatible. ASCII only.
param(
    [Parameter(Position = 0)][string]$Cmd = "help",
    [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Rest = @()
)
$ErrorActionPreference = "Stop"
$Root = "C:\vetmind-train"
$BasePy = "C:\Program Files\Python311\python.exe"
foreach ($d in "bin", "envs", "src", "runs", "data") {
    New-Item -ItemType Directory -Force -Path (Join-Path $Root $d) | Out-Null
}

function Need([int]$i, [string]$what) {
    if ($Rest.Count -le $i -or -not $Rest[$i]) { throw "missing argument: $what" }
    return $Rest[$i]
}
function SafeName([string]$s) {
    if ($s -notmatch '^[A-Za-z0-9._-]+$') { throw "use letters, digits, . _ - only: $s" }
    return $s
}
function RunDir([string]$name) { return Join-Path $Root ("runs\" + (SafeName $name)) }
function ReadText([string]$p) { if (Test-Path $p) { return (Get-Content $p -Raw).Trim() } return "" }
function IsRunning([string]$rd) {
    if (Test-Path "$rd\exitcode.txt") { return $false }
    $procId = ReadText "$rd\wrapper.pid"
    if (-not $procId) { return $false }
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue
    return [bool]($p -and $p.CommandLine -like "*$rd\run.ps1*")
}
function State([string]$rd) {
    if (IsRunning $rd) { return "running" }
    $code = ReadText "$rd\exitcode.txt"
    if ($code -eq "0") { return "finished" }
    if ($code -eq "stopped") { return "stopped (continue with --resume)" }
    if ($code) { return "failed (exit $code)" }
    return "died (no exit code: machine restart or killed)"
}
function LastLine([string]$p) {
    if (-not (Test-Path $p)) { return "" }
    $l = Get-Content $p -Tail 1
    if ($l) { return "$l".Trim() } return ""
}

switch ($Cmd) {
    "check" {
        "host        : $env:COMPUTERNAME"
        & $BasePy -c "import sys, torch; print('python      :', sys.version.split()[0]); print('torch       :', torch.__version__, 'cuda', torch.version.cuda, 'available', torch.cuda.is_available()); print('gpu         :', torch.cuda.get_device_name(0) if torch.cuda.is_available() else '-')"
        & $BasePy -c "import importlib.util as u; print('base has    :', ' '.join(m for m in ['numpy', 'monai', 'SimpleITK'] if u.find_spec(m)) or '-')"
        nvidia-smi --query-gpu=name,driver_version,memory.total,memory.used,utilization.gpu,temperature.gpu --format=csv,noheader
        $c = Get-PSDrive C
        "disk C free : {0:N1} GB" -f ($c.Free / 1GB)
        "envs        : " + ((Get-ChildItem "$Root\envs" -Directory | ForEach-Object Name) -join ", ")
        "snapshots   : " + ((Get-ChildItem "$Root\src" -Directory | ForEach-Object { $_.Name.Substring(0, 10) }) -join ", ")
        "runs        : " + ((Get-ChildItem "$Root\runs" -Directory | ForEach-Object Name) -join ", ")
    }
    "snapshot" {
        $sha = Need 0 "commit"
        if ($sha -notmatch '^[0-9a-f]{40}$') { throw "full 40-char commit expected" }
        $dir = "$Root\src\$sha"; $tar = "$dir.tar"
        if (Test-Path "$dir\.complete") {
            Remove-Item $tar -ErrorAction SilentlyContinue
            "snapshot $($sha.Substring(0,10)) already present"; break
        }
        if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
        New-Item -ItemType Directory $dir | Out-Null
        tar.exe -xf $tar -C $dir
        if ($LASTEXITCODE) { throw "tar failed" }
        Remove-Item $tar
        Set-Content "$dir\COMMIT" $sha -Encoding ascii
        New-Item "$dir\.complete" -ItemType File | Out-Null
        "snapshot $($sha.Substring(0,10)) extracted to $dir"
    }
    "env" {
        $name = SafeName (Need 0 "env name"); $sha = Need 1 "commit"; $req = Need 2 "requirements path"
        $envDir = "$Root\envs\$name"; $py = "$envDir\Scripts\python.exe"
        if (-not (Test-Path $py)) {
            & $BasePy -m venv --system-site-packages $envDir
            if ($LASTEXITCODE) { throw "venv failed" }
            "created env $name (sees base torch)"
        }
        $reqPath = Join-Path "$Root\src\$sha" $req
        if (-not (Test-Path $reqPath)) { throw "not in snapshot: $req" }
        # Pin torch to the base install (CUDA build) so pip never swaps it for a CPU wheel from PyPI;
        # pip then picks package versions that work with it.
        $torchVer = (& $BasePy -c "import importlib.metadata as m; print(m.version('torch'))").Trim()
        Set-Content "$envDir\constraints.txt" "torch==$torchVer" -Encoding ascii
        $ErrorActionPreference = "Continue"  # pip warnings on stderr must not abort PowerShell 5.1
        & $py -m pip install --disable-pip-version-check --no-input -c "$envDir\constraints.txt" -r $reqPath 2>&1 |
            Where-Object { "$_" -notmatch '^Requirement already satisfied' }
        if ($LASTEXITCODE) { throw "pip install failed" }
        & $py -m pip freeze --disable-pip-version-check | Set-Content "$envDir\freeze.txt" -Encoding ascii
        & $py -c "import sys, torch, monai, numpy; print('env', sys.prefix); print('torch', torch.__version__, 'cuda ok', torch.cuda.is_available()); print('monai', monai.__version__, 'numpy', numpy.__version__)"
    }
    "start" {
        $name = SafeName (Need 0 "run name"); $sha = Need 1 "commit"; $envName = SafeName (Need 2 "env")
        $b64 = Need 3 "args"; $mode = if ($Rest.Count -gt 4) { $Rest[4] } else { "new" }
        $needGb = if ($Rest.Count -gt 5) { [double]$Rest[5] } else { 6 }
        $stopLlm = ($Rest.Count -gt 6) -and ($Rest[6] -eq "stop-llm")
        $rd = RunDir $name; $src = "$Root\src\$sha"; $py = "$Root\envs\$envName\Scripts\python.exe"
        if (-not (Test-Path "$src\.complete")) { throw "snapshot $sha missing" }
        if (-not (Test-Path $py)) { throw "env $envName missing: run gpu.sh env $envName first" }
        if (Test-Path $rd) {
            if ($mode -ne "resume") { throw "run $name exists; pick a new name or use --resume" }
            if (IsRunning $rd) { throw "run $name is still running" }
            $prev = Get-Content "$rd\run.json" -Raw | ConvertFrom-Json
            if ($prev.commit -ne $sha) { throw "run $name used commit $($prev.commit); resume must use the same commit" }
            $isNew = $false
        } else {
            New-Item -ItemType Directory $rd | Out-Null
            $isNew = $true
        }
        $argText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
        $argText = $argText.Replace("{run}", $rd).Replace("{data}", "$Root\data")
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        $info = [ordered]@{
            name = $name; commit = $sha; env = $envName; args = $argText; mode = $mode
            started = (Get-Date).ToString("o"); host = $env:COMPUTERNAME
        }
        $info | ConvertTo-Json | Set-Content "$rd\run.json" -Encoding ascii
        Add-Content "$rd\history.log" "$($info.started) $mode commit=$sha env=$envName args=$argText"
        $batchArgs = $argText.Replace("%", "%%")
        @(
            "@echo off",
            "cd /d $src",
            "set PYTHONPATH=$src",
            "set PYTHONUNBUFFERED=1",
            "set PYTHONDONTWRITEBYTECODE=1",
            "echo === $stamp $mode commit $sha >> $rd\train.log",
            "$py $batchArgs >> $rd\train.log 2>&1",
            "exit /b %ERRORLEVEL%"
        ) | Set-Content "$rd\run.cmd" -Encoding ascii
        # nvidia-smi -l -f buffers its file, so sample in a loop and append one line every 15 s.
        $q = "timestamp,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw"
        @(
            "Set-Content '$rd\gpu-$stamp.csv' '$q' -Encoding ascii",
            "while (`$true) { nvidia-smi.exe --query-gpu=$q --format=csv,noheader,nounits | Add-Content '$rd\gpu-$stamp.csv' -Encoding ascii; Start-Sleep 15 }"
        ) | Set-Content "$rd\monitor.ps1" -Encoding ascii
        @(
            "`$mon = Start-Process -FilePath powershell.exe -WindowStyle Hidden -PassThru -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '$rd\monitor.ps1')",
            "& cmd.exe /c $rd\run.cmd",
            "`$code = `$LASTEXITCODE",
            "Stop-Process -Id `$mon.Id -Force -ErrorAction SilentlyContinue",
            "Set-Content '$rd\exitcode.txt' `$code -Encoding ascii",
            "if (Test-Path '$rd\restart-llm') { Remove-Item '$rd\restart-llm'; & powershell.exe -NoProfile -ExecutionPolicy Bypass -File '$Root\bin\vmllm.ps1' start | Out-Null }"
        ) | Set-Content "$rd\run.ps1" -Encoding ascii
        # GPU memory guard: the private LLM servers (llama-server) share this GPU.
        $llmUp = [bool](Get-Process llama-server -ErrorAction SilentlyContinue)
        if ($stopLlm -and $llmUp) {
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$Root\bin\vmllm.ps1" stop | Out-Null
            Set-Content "$rd\restart-llm" "" -Encoding ascii
        }
        $freeMb = [int](nvidia-smi.exe --query-gpu=memory.free --format=csv,noheader,nounits)
        for ($i = 0; $stopLlm -and $llmUp -and $i -lt 15 -and $freeMb -lt $needGb * 1024; $i++) {
            Start-Sleep 1  # the driver frees the servers' memory shortly after they exit
            $freeMb = [int](nvidia-smi.exe --query-gpu=memory.free --format=csv,noheader,nounits)
        }
        if ($freeMb -lt $needGb * 1024) {
            if (Test-Path "$rd\restart-llm") {  # refused after all: give the GPU back to the LLM
                Remove-Item "$rd\restart-llm"
                & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$Root\bin\vmllm.ps1" start | Out-Null
            }
            if ($isNew) { Remove-Item -Recurse -Force $rd }
            $hint = if ($llmUp -and -not $stopLlm) { " The LLM servers hold GPU memory: add --stop-llm (restarted after the run) or lower --gpu-mem." } else { "" }
            throw ("only {0:N1} GB GPU memory free, the run asks for {1} GB.{2}" -f ($freeMb / 1024), $needGb, $hint)
        }
        Remove-Item "$rd\exitcode.txt" -ErrorAction SilentlyContinue
        # Win32_Process.Create starts the job outside the SSH session, so it keeps running after disconnect.
        $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File $rd\run.ps1"
            CurrentDirectory = $rd
        }
        if ($r.ReturnValue -ne 0) {
            if (Test-Path "$rd\restart-llm") {
                & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$Root\bin\vmllm.ps1" start | Out-Null
            }
            if ($isNew) { Remove-Item -Recurse -Force $rd }  # so the same name can be retried
            throw "process create failed: $($r.ReturnValue)"
        }
        Set-Content "$rd\wrapper.pid" $r.ProcessId -Encoding ascii
        "started $name (pid $($r.ProcessId)) commit $($sha.Substring(0,10)) env $envName"
        "  $py $argText"
    }
    "status" {
        $names = if ($Rest.Count) { @($Rest[0]) } else { Get-ChildItem "$Root\runs" -Directory | Sort-Object LastWriteTime | ForEach-Object Name }
        foreach ($n in $names) {
            $rd = RunDir $n
            if (-not (Test-Path "$rd\run.json")) { "$n : no such run"; continue }
            $info = Get-Content "$rd\run.json" -Raw | ConvertFrom-Json
            "== $n : $(State $rd)"
            "   commit  $($info.commit.Substring(0,10))  env $($info.env)  started $($info.started)"
            $epoch = LastLine "$rd\log.csv"
            if ($epoch) { "   log.csv $epoch" }
            "   log     " + (LastLine "$rd\train.log")
            $gpu = Get-ChildItem "$rd\gpu-*.csv" -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
            if ($gpu) { "   gpu     " + (LastLine $gpu.FullName) }
        }
    }
    "logs" {
        $rd = RunDir (Need 0 "run name"); $n = if ($Rest.Count -gt 1) { [int]$Rest[1] } else { 40 }
        Get-Content "$rd\train.log" -Tail $n
    }
    "gpu" {
        nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv
        nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv
    }
    "stop" {
        $rd = RunDir (Need 0 "run name")
        if (-not (IsRunning $rd)) { "not running: $(State $rd)"; break }
        $procId = ReadText "$rd\wrapper.pid"
        taskkill.exe /PID $procId /T /F | Out-Null
        Set-Content "$rd\exitcode.txt" "stopped" -Encoding ascii
        if (Test-Path "$rd\restart-llm") {
            Remove-Item "$rd\restart-llm"
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$Root\bin\vmllm.ps1" start | Out-Null
            "LLM servers started again."
        }
        "stopped (wrapper pid $procId and children). Continue later with --resume."
    }
    "files" {
        $rd = RunDir (Need 0 "run name")
        Get-ChildItem $rd -File | Sort-Object Name |
            ForEach-Object { "{0,10:N1} MB  {1:yyyy-MM-dd HH:mm}  {2}" -f ($_.Length / 1MB), $_.LastWriteTime, $_.Name }
    }
    "hash" {
        $rd = RunDir (Need 0 "run name")
        Get-ChildItem "$rd\*.pt" -File | Sort-Object Name |
            ForEach-Object { "{0} {1}" -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name }
    }
    default {
        "commands: check | snapshot SHA | env NAME SHA REQ | start NAME SHA ENV B64ARGS [resume] | status [NAME] | logs NAME [N] | gpu | stop NAME | files NAME | hash NAME"
    }
}
