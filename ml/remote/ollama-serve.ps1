# Portable Ollama for the VetMind demo: vision models over Tailscale only. Runs on the Windows GPU
# workstation as C:\vetmind-train\llm\ollama-serve.ps1. Windows PowerShell 5.1, ASCII only.
#   install    startup task (SYSTEM): the server starts with the machine and again after a crash
#   start      start it now
#   stop       stop it and free the card, until `start` or the next boot
#   status     task, process, address, models in memory
#   uninstall  stop it and remove the startup task
#   run        what the task runs; do not call it yourself
# powershell -ExecutionPolicy RemoteSigned -File C:\vetmind-train\llm\ollama-serve.ps1 status
param([Parameter(Position = 0)][ValidateSet('install', 'start', 'stop', 'status', 'uninstall', 'run')][string]$Cmd = 'status')
$ErrorActionPreference = 'Stop'
$r = 'C:\vetmind-train\llm'
$task = 'VetMind Ollama vision'
$exe = "$r\ollama\ollama.exe"
$stopped = "$r\ollama.stopped"
$log = "$r\ollama-serve.log"

function TailscaleIp() {
    return (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias 'Tailscale*' -ErrorAction SilentlyContinue |
        Select-Object -First 1).IPAddress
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

switch ($Cmd) {
    'install' {
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File $r\ollama-serve.ps1 run"
        $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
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
        'process: ' + $(if (@(Ours).Count) { 'pid ' + ((Ours | ForEach-Object { $_.ProcessId }) -join ', ') } else { 'not running' })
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
