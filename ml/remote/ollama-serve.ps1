# Portable Ollama for the VetMind demo: vision models over Tailscale only. Runs on the Windows GPU
# workstation. Windows PowerShell 5.1, ASCII only. Copy it to a folder only administrators can write to
# (the home folder) and run `install` there: it puts itself into C:\Program Files\VetMind. Never run a copy
# from C:\vetmind-train as administrator: every account of this shared machine may write to that folder.
# Run it as administrator (a session over SSH is one); only `status` works without.
#   install    copy itself, and a startup task: the server starts with the machine and again after a crash
#   start      start it now
#   stop       stop it and free the card, until `start` or the next boot
#   status     task, process, address, models in memory
#   uninstall  stop it and remove the startup task
#   run        what the task runs; do not call it yourself
# powershell -ExecutionPolicy RemoteSigned -File "C:\Program Files\VetMind\ollama-serve.ps1" status
param([Parameter(Position = 0)][ValidateSet('install', 'start', 'stop', 'status', 'uninstall', 'run')][string]$Cmd = 'status')
$ErrorActionPreference = 'Stop'
$r = 'C:\vetmind-train\llm'
$self = "$env:ProgramFiles\VetMind\ollama-serve.ps1"  # a normal account cannot change it
$task = 'VetMind Ollama vision'
$exe = "$r\ollama\ollama.exe"
$stopped = "$r\ollama.stopped"
$log = "$r\ollama-serve.log"

function TailscaleIp() {
    # Only 100.64.0.0/10: before it is connected the adapter can have a 169.254 address.
    return (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias 'Tailscale*' -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -match '^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.' } | Select-Object -First 1).IPAddress
}
# Only this Ollama and the model processes it started, by path: not an Ollama somebody installed.
function Ours() { Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$r\ollama\*" } }
function StopAll() {
    New-Item $stopped -ItemType File -Force | Out-Null
    Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    for ($i = 0; $i -lt 10 -and @(Ours).Count; $i++) {
        Ours | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep 1
    }
    if (@(Ours).Count) { throw 'Ollama is still running' }
}

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin -and $Cmd -notin 'status', 'run') { throw "run '$Cmd' as administrator" }

switch ($Cmd) {
    'install' {
        New-Item (Split-Path $self) -ItemType Directory -Force | Out-Null
        if ($PSCommandPath -ne $self) { Copy-Item $PSCommandPath $self -Force }
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$self`" run"
        # Not SYSTEM: ollama.exe is in $r, so whoever changes it there gets the rights of the task.
        $principal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCAL SERVICE' -LogonType ServiceAccount -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $task -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $settings -Force | Out-Null
        'installed: starts with the machine; start it now with: start'
    }
    'start' {
        if ((Get-ScheduledTask -TaskName $task).State -eq 'Running') { 'already running'; break }
        if (Get-NetTCPConnection -State Listen -LocalPort 11434 -ErrorAction SilentlyContinue) { throw 'port 11434 is in use; not started' }
        Start-ScheduledTask -TaskName $task
        'started'
    }
    'stop' { StopAll; 'stopped; ' + (nvidia-smi --query-gpu=memory.used --format=csv,noheader) + ' of the card in use' }
    'uninstall' {
        StopAll
        Unregister-ScheduledTask -TaskName $task -Confirm:$false
        'removed the startup task'
    }
    'status' {
        $t = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
        'task   : ' + $(if ($t) { $t.State } else { 'not installed' })
        'process: ' + $(if (@(Ours).Count) { 'pid ' + ((Ours | ForEach-Object { $_.ProcessId }) -join ', ') } elseif ($admin) { 'not running' } else { 'only an administrator can see it' })
        $ip = TailscaleIp
        try {
            $loaded = (Invoke-RestMethod "http://${ip}:11434/api/ps" -TimeoutSec 5).models
            "answer : http://${ip}:11434, in memory: " + $(if ($loaded) { ($loaded | ForEach-Object { $_.name }) -join ', ' } else { 'no model' })
        } catch { 'answer : none' }
        'gpu    : ' + (nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader)
    }
    'run' {
        $ErrorActionPreference = 'Continue'
        Remove-Item $stopped -ErrorAction SilentlyContinue
        $env:OLLAMA_MODELS = "$r\ollama-models"
        $env:OLLAMA_NO_CLOUD = '1'
        $env:OLLAMA_CONTEXT_LENGTH = '16384'
        $env:GGML_CUDA_DISABLE_FUSION = '1'  # ministral-3:14b crashes on this Pascal card without it (#523)
        while (-not (Test-Path $stopped)) {
            $ip = TailscaleIp
            if (-not $ip) { Start-Sleep 5; continue }  # after a boot Tailscale is up later; never listen elsewhere
            $env:OLLAMA_HOST = "${ip}:11434"
            if ((Test-Path $log) -and (Get-Item $log).Length -gt 20MB) { Move-Item $log "$log.old" -Force }
            Add-Content $log ('=== start ' + (Get-Date).ToString('o') + ' on ' + $ip) -Encoding ascii
            & cmd.exe /c "`"$exe`" serve >> `"$log`" 2>&1"
            Add-Content $log ('=== exit ' + $LASTEXITCODE + ' ' + (Get-Date).ToString('o')) -Encoding ascii
            Start-Sleep 10
        }
    }
}
