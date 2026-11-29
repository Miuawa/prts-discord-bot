# Starts the optional local model (llama.cpp's llama-server) for the
# openai-compatible backend: the Windows twin of linux/systemd/llama-server.service.
# PRTS Control's "Local model" row runs it hidden; stop it with stop-llama.ps1.
# Point PRTS_BASE_URL / RP_BASE_URL at http://<host>:<port>/v1. Settings from the
# environment or the repo's .env (the same ones as on Linux):
#   LLAMA_MODEL   Hugging Face repo:quant passed to -hf (required)
#   LLAMA_HOST    bind address (default 127.0.0.1: only this PC)
#   LLAMA_PORT    port (default 8081)
#   LLAMA_ARGS    extra flags (default -c 32768 --parallel 1 -ngl 99)
#   LLAMA_SERVER  path to llama-server.exe (default: the one on PATH; winget install llama.cpp)
# Output goes to logs\llama.log. It restarts llama-server after a crash (like Restart=on-failure).
$ErrorActionPreference = 'Continue'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'llama.log'
function Log($m) { Add-Content -Path $log -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') [PRTS] $m" }

function Get-Setting($name, $default) {
  $v = [Environment]::GetEnvironmentVariable($name)
  if (-not $v -and (Test-Path "$root\.env")) {
    $line = Get-Content "$root\.env" | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -Last 1
    if ($line) { $v = ($line -replace "^\s*$name\s*=\s*", '').Trim().Trim('"').Trim("'") }
  }
  if ($v) { return $v } else { return $default }
}
$model = Get-Setting 'LLAMA_MODEL' ''
$bind = Get-Setting 'LLAMA_HOST' '127.0.0.1'
$port = Get-Setting 'LLAMA_PORT' '8081'
$extra = Get-Setting 'LLAMA_ARGS' '-c 32768 --parallel 1 -ngl 99'
$exe = Get-Setting 'LLAMA_SERVER' ''
if (-not $exe) { $exe = (Get-Command llama-server.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source }

Set-Content -Path $log -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') [PRTS] Local model launcher started"
if (-not $exe -or -not (Test-Path $exe)) { Log 'Error: llama-server.exe was not found. Install llama.cpp (winget install llama.cpp) or set LLAMA_SERVER in .env.'; exit 1 }
if (-not $model -or $model -like '<*') { Log 'Error: LLAMA_MODEL is not set in .env (a Hugging Face repo:quant, see .env.example).'; exit 1 }
if (Get-Process llama-server -ErrorAction SilentlyContinue) { Log 'llama-server is already running.'; exit 0 }

$stopFile = Join-Path $logDir 'llama.stop'
Remove-Item $stopFile -ErrorAction SilentlyContinue
while ($true) {
  # Over 10 MB: keep it as llama.old.log and start a fresh one (it can't be cut while llama-server runs).
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 10MB) { Move-Item -Force $log (Join-Path $logDir 'llama.old.log') }
  Log "Starting $exe -hf $model --host $bind --port $port $extra"
  # cmd.exe does the redirection, so llama-server's output lands in the log as plain text.
  & cmd.exe /c "`"$exe`" -hf $model --host $bind --port $port $extra >> `"$log`" 2>&1"
  $code = $LASTEXITCODE
  if (Test-Path $stopFile) { Remove-Item $stopFile -ErrorAction SilentlyContinue; Log 'Stopped.'; exit 0 }
  if ($code -eq 0) { Log 'llama-server exited.'; exit 0 }
  Log "Error: llama-server failed (code $code). Restarting in 15 seconds..."
  Start-Sleep -Seconds 15
}
