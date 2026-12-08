# Opens start-narrator.bat in a classic console window (conhost), not a Windows Terminal tab,
# so narrator-window.ps1 can hide it and remove its close button: the narrator then runs in
# the background like the tmux session on Linux. Used by PRTS Control, the watchdog and the
# daily restart. Does nothing if the narrator is already open.
$root = Split-Path -Parent $PSScriptRoot
$bat = Join-Path $PSScriptRoot 'start-narrator.bat'
$open = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*start-narrator.bat*' }
if ($open) { exit 0 }
Start-Process -FilePath "$env:SystemRoot\System32\conhost.exe" -ArgumentList "cmd.exe /c `"`"$bat`"`"" -WorkingDirectory $root
