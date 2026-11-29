# Stops the PRTS Discord bot cleanly: asks the bot to shut down through the bridge
# (so it frees the terminal registry in Discord and another device can
# start at once), then stops whatever is left. Used by stop-bot.bat, restart-bot.ps1
# and PRTS Control.
$stateDir = if ($env:DISCORD_STATE_DIR) { $env:DISCORD_STATE_DIR } else { Join-Path $env:USERPROFILE '.claude\channels\discord' }
$port = if ($env:PRTS_BRIDGE_PORT) { $env:PRTS_BRIDGE_PORT } else { 47823 }
# The restart loop first, so it does not start the bot again.
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*start-bot.bat*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
$bots = { Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'bun*' -and $_.CommandLine -like '*bot.ts*' } }
if (& $bots) {
  try {
    $key = (Get-Content (Join-Path $stateDir 'bridge.key') -Raw).Trim()
    Invoke-WebRequest -UseBasicParsing -Method Post -TimeoutSec 5 -Uri "http://127.0.0.1:$port/shutdown?key=$key" | Out-Null
    for ($i = 0; $i -lt 16 -and (& $bots); $i++) { Start-Sleep -Milliseconds 500 }
  } catch {}
  # Still running (old version, or it hung): stop it the hard way.
  & $bots | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
}
