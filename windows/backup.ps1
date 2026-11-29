# Nightly backup of the PRTS bot's settings and saved data on Windows (the
# Windows twin of linux/backup.sh). PRTS Control's Backups row runs it ("Back up
# now") and its Nightly box schedules it (task "PRTS bot backup", 03:30).
#
#   powershell -ExecutionPolicy Bypass -File windows\backup.ps1          write one backup now
#   powershell -ExecutionPolicy Bypass -File windows\backup.ps1 -List    list the backups
#   ... -Install     back up every night at 03:30, or at the next start if the PC was off then
#                    (scheduled task "PRTS bot backup", like prts-backup.timer; PRTS Control's Nightly box)
#   ... -Uninstall   remove that task (the backups stay)
#
# What goes in (only what exists): <repo>\.env, <repo>\cache\ (not the game data
# tables, which download again), the Discord state folder (%USERPROFILE%\.claude\
# channels\discord: token .env, access.json, bridge.key; not inbox\) and
# %APPDATA%\prts-control\. Not included: the code (it is in git), node_modules,
# logs, data\ and the roleplay kit (modules\roleplay has its own backup).
# The zips hold your bot token: they stay in your user folder, never in git.
# Settings (environment or .env): PRTS_BACKUP_DIR (default %USERPROFILE%\PRTS-backups\bot),
# PRTS_BACKUP_KEEP (default 7), PRTS_BACKUP_EXTRA (more files or folders, separated by ;).
# The result goes to %LOCALAPPDATA%\prts\backup.json for PRTS Control, and a
# line to logs\backup.log.
# Restore: stop the bot (windows\stop-bot.bat), unzip, and copy each folder in the zip
# back: repo\ -> the repo folder, discord-state\ -> the Discord state folder,
# prts-control\ -> %APPDATA%\prts-control.
param([switch]$List, [switch]$Install, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$task = 'PRTS bot backup'

if ($Install) {
  # Runs hidden through run-hidden.vbs (no console flash), and catches up after the PC was off (StartWhenAvailable).
  $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$PSScriptRoot\run-hidden.vbs`" `"$PSScriptRoot\backup.bat`"" -WorkingDirectory $root
  $trigger = New-ScheduledTaskTrigger -Daily -At '03:30'
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Force `
    -Description 'PRTS bot: nightly backup of settings and saved data (windows\backup.ps1)' | Out-Null
  Write-Output "Nightly backup on: scheduled task '$task', every night at 03:30."
  exit 0
}
if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output "Nightly backup off (task '$task' removed). The backups stay."
  exit 0
}

function Get-Setting($name, $default) {
  $v = [Environment]::GetEnvironmentVariable($name)
  if (-not $v -and (Test-Path "$root\.env")) {
    $line = Get-Content "$root\.env" | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -Last 1
    if ($line) { $v = ($line -replace "^\s*$name\s*=\s*", '').Trim().Trim('"').Trim("'") }
  }
  if ($v) { return [Environment]::ExpandEnvironmentVariables($v.Replace('~', $env:USERPROFILE)) } else { return $default }
}
$dest = Get-Setting 'PRTS_BACKUP_DIR' (Join-Path $env:USERPROFILE 'PRTS-backups\bot')
$keep = [int](Get-Setting 'PRTS_BACKUP_KEEP' '7')
$extra = Get-Setting 'PRTS_BACKUP_EXTRA' ''
$stateDir = Get-Setting 'DISCORD_STATE_DIR' (Join-Path $env:USERPROFILE '.claude\channels\discord')
$statusDir = Join-Path $env:LOCALAPPDATA 'prts'
$status = Join-Path $statusDir 'backup.json'
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force $statusDir, $logDir | Out-Null

if ($List) {
  $files = Get-ChildItem $dest -Filter 'prts-bot-*.zip' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
  if (-not $files) { Write-Output "No backups in $dest yet."; exit 0 }
  $files | ForEach-Object { Write-Output ("{0}  {1:N1} MB" -f $_.FullName, ($_.Length / 1MB)) }
  exit 0
}

function Write-Status($ok, $file, $size, $err) {
  $count = @(Get-ChildItem $dest -Filter 'prts-bot-*.zip' -ErrorAction SilentlyContinue).Count
  $o = [ordered]@{ time = (Get-Date -Format 'yyyy-MM-ddTHH:mm:sszzz'); ok = $ok; file = $file; size = $size; kept = $count; dir = $dest; error = $err }
  ($o | ConvertTo-Json -Compress) | Set-Content -Encoding UTF8 "$status.tmp"
  Move-Item -Force "$status.tmp" $status
  Add-Content -Path (Join-Path $logDir 'backup.log') -Value ("{0} backup {1}{2}" -f $o.time, $(if ($ok) { "written: $file" } else { 'FAILED: ' }), $err)
}

$stage = Join-Path ([IO.Path]::GetTempPath()) ("prts-backup-" + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Force $dest | Out-Null
  New-Item -ItemType Directory -Force $stage | Out-Null
  $copied = 0
  function Add-Item($src, $name, [string[]]$skip) {
    if (-not (Test-Path $src)) { return }
    $to = Join-Path $stage $name
    if (Test-Path $src -PathType Leaf) {
      New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
      Copy-Item $src $to -Force
    } else {
      Get-ChildItem $src -Recurse -File -Force | Where-Object {
        $r = $_.FullName.Substring($src.Length).TrimStart('\')
        -not ($skip | Where-Object { $r -like $_ })
      } | ForEach-Object {
        $r = $_.FullName.Substring($src.Length).TrimStart('\')
        $t = Join-Path $to $r
        New-Item -ItemType Directory -Force (Split-Path $t) | Out-Null
        Copy-Item $_.FullName $t -Force
      }
    }
    $script:copied++
  }
  Add-Item "$root\.env" 'repo\.env'
  Add-Item "$root\cache" 'repo\cache' @('arkdata.json', 'arkplus.json', '*.tmp', '__pycache__*')
  Add-Item $stateDir 'discord-state' @('inbox\*', '*.tmp')
  Add-Item (Join-Path $env:APPDATA 'prts-control') 'prts-control'
  $i = 0
  foreach ($p in ($extra -split ';' | Where-Object { $_.Trim() })) { $i++; Add-Item $p.Trim() ("extra$i\" + (Split-Path $p.Trim() -Leaf)) }
  if ($copied -eq 0) { throw "nothing to back up (no .env, cache\ or $stateDir)" }

  $zip = Join-Path $dest ("prts-bot-{0:yyyy-MM-dd_HHmmss}.zip" -f (Get-Date))
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath "$zip.part.zip" -CompressionLevel Optimal -Force
  Move-Item -Force "$zip.part.zip" $zip
  Get-ChildItem $dest -Filter 'prts-bot-*.zip' | Sort-Object LastWriteTime -Descending | Select-Object -Skip $keep | Remove-Item -Force
  $size = (Get-Item $zip).Length
  Write-Status $true $zip $size ''
  Write-Output ("Backup written: {0} ({1:N1} MB), keeping the newest {2}." -f $zip, ($size / 1MB), $keep)
} catch {
  Write-Status $false '' 0 "$($_.Exception.Message)"
  Write-Error "Backup failed: $($_.Exception.Message)"
  exit 1
} finally {
  Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
}
