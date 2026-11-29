# Stops the local model started by start-llama.ps1 (its restart loop first, then llama-server).
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
Set-Content -Path (Join-Path $logDir 'llama.stop') -Value 'stop'
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*start-llama.ps1*' -and $_.ProcessId -ne $PID } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-Process llama-server -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Add-Content -Path (Join-Path $logDir 'llama.log') -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') [PRTS] Stopped."
Remove-Item (Join-Path $logDir 'llama.stop') -ErrorAction SilentlyContinue
