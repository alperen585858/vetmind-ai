# Portable Ollama for the VetMind demo: vision models over Tailscale only. Not installed, no autostart.
# Start:  powershell -ExecutionPolicy RemoteSigned -File C:\vetmind-train\llm\ollama-serve.ps1
# Stop:   Stop-Process -Id (Get-Content C:\vetmind-train\llm\ollama.pid)
$r = 'C:\vetmind-train\llm'
$ip = (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias 'Tailscale*' | Select-Object -First 1).IPAddress
if (-not $ip) { throw 'Tailscale has no address; not started' }
if (Get-NetTCPConnection -State Listen -LocalPort 11434 -ErrorAction SilentlyContinue) { throw 'port 11434 is in use; not started' }
$env:OLLAMA_HOST = "${ip}:11434"
$env:OLLAMA_MODELS = "$r\ollama-models"
$env:OLLAMA_NO_CLOUD = '1'
$env:OLLAMA_CONTEXT_LENGTH = '16384'
$env:GGML_CUDA_DISABLE_FUSION = '1'  # ministral-3:14b crashes on this Pascal card without it (#523)
$p = Start-Process "$r\ollama\ollama.exe" serve -PassThru -WindowStyle Hidden -RedirectStandardError "$r\ollama-serve.log" -RedirectStandardOutput "$r\ollama-serve.out"
Set-Content "$r\ollama.pid" $p.Id
