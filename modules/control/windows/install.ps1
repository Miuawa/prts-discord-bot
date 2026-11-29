# Installs PRTS Control for Windows: PyQt6, a Start menu entry and (unless
# -NoAutostart) a Startup entry, so the tray icon is there after you log in.
#   powershell -ExecutionPolicy Bypass -File modules\control\windows\install.ps1
#   ... -NoAutostart     Start menu entry only
#   ... -Uninstall       remove both entries (PyQt6 stays installed)
param([switch]$NoAutostart, [switch]$Uninstall)
# Not 'Stop': in Windows PowerShell 5.1 that turns any text a program writes to stderr into an error.
$ErrorActionPreference = 'Continue'
$script = Join-Path $PSScriptRoot 'prts_control.py'
$programs = [Environment]::GetFolderPath('Programs')
$startup = [Environment]::GetFolderPath('Startup')
$links = @((Join-Path $programs 'PRTS Control.lnk'), (Join-Path $startup 'PRTS Control.lnk'))

if ($Uninstall) {
  $links | ForEach-Object { Remove-Item $_ -ErrorAction SilentlyContinue }
  Write-Host 'PRTS Control entries removed.'
  exit 0
}

# Finds a working Python 3.10+: the py launcher (python.org installer or the Python Install
# Manager, both fine even from WindowsApps), python.exe on PATH, or the usual install folders.
# Each one is run once, so the Microsoft Store placeholder (which only opens the Store) is skipped.
function Test-Python([string]$exe, [string[]]$pre) {
  try {
    $out = & $exe @pre -c "import sys; print(sys.version_info >= (3, 10))" 2>$null
    return ($LASTEXITCODE -eq 0 -and "$out".Trim() -eq 'True')
  } catch { return $false }
}
$candidates = New-Object System.Collections.Generic.List[object]
foreach ($n in 'py.exe', 'python.exe', 'python3.exe') {
  foreach ($cmd in @(Get-Command $n -All -ErrorAction SilentlyContinue)) {
    $pre = if ($n -eq 'py.exe') { [string[]]@('-3') } else { [string[]]@() }
    $candidates.Add([pscustomobject]@{ Exe = $cmd.Source; Pre = $pre })
  }
}
foreach ($g in "$env:LOCALAPPDATA\Python\bin\python.exe", "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe", "$env:ProgramFiles\Python3*\python.exe") {
  foreach ($f in @(Get-Item $g -ErrorAction SilentlyContinue | Sort-Object FullName -Descending)) {
    $candidates.Add([pscustomobject]@{ Exe = $f.FullName; Pre = [string[]]@() })
  }
}
$py = $null; [string[]]$pyArgs = @()
foreach ($c in $candidates) {
  if (Test-Python $c.Exe $c.Pre) { $py = $c.Exe; $pyArgs = $c.Pre; break }
}
if (-not $py) {
  Write-Host 'Python 3.10 or newer was not found. Install it first, for example:'
  Write-Host '  winget install -e --id Python.Python.3.12'
  Write-Host 'then run this script again.'
  exit 1
}
Write-Host "Using Python: $py $pyArgs"
& $py @pyArgs -c "import PyQt6.QtWidgets" 2>$null
if ($LASTEXITCODE -ne 0) {
  Write-Host 'Installing PyQt6 for your user...'
  & $py @pyArgs -m pip install --user --quiet PyQt6
  & $py @pyArgs -c "import PyQt6.QtWidgets" 2>$null
  if ($LASTEXITCODE -ne 0) { Write-Host 'Could not install PyQt6 (see above).'; exit 1 }
}
# pythonw.exe runs it without a console window.
$pyw = & $py @pyArgs -c "import sys, pathlib; p = pathlib.Path(sys.executable).with_name('pythonw.exe'); print(p if p.exists() else sys.executable)"

# Optional logo (modules\control\linux\prts-logo.png, not shipped; see README): turned into an
# .ico for the Start menu and Startup entries, like the Linux app menu icon.
$logo = if ($env:PRTS_CONTROL_ICON) { $env:PRTS_CONTROL_ICON } else { Join-Path $PSScriptRoot '..\linux\prts-logo.png' }
$ico = Join-Path $env:APPDATA 'prts-control\prts-control.ico'
$icon = $null
if (Test-Path $logo) {
  New-Item -ItemType Directory -Force (Split-Path $ico) | Out-Null
  & $py @pyArgs -c "import sys; from PyQt6.QtGui import QImage; from PyQt6.QtCore import Qt; i = QImage(sys.argv[1]); sys.exit(0 if not i.isNull() and i.scaled(256, 256, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation).save(sys.argv[2], 'ICO') else 1)" $logo $ico 2>$null
  if ($LASTEXITCODE -eq 0) { $icon = $ico } else { Write-Host 'Could not make an icon from the logo; the shortcuts keep the Python icon.' }
}
$shell = New-Object -ComObject WScript.Shell
$targets = @($links[0])
if (-not $NoAutostart) { $targets += $links[1] } else { Remove-Item $links[1] -ErrorAction SilentlyContinue }
foreach ($l in $targets) {
  $s = $shell.CreateShortcut($l)
  $s.TargetPath = $pyw
  $s.Arguments = "`"$script`""
  $s.WorkingDirectory = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
  if ($icon) { $s.IconLocation = "$icon,0" }
  $s.Description = 'PRTS Control: switch the PRTS bot and narrator on and off'
  $s.Save()
}
Write-Host "PRTS Control installed. Open it from the Start menu$(if (-not $NoAutostart) { '; it also starts when you log in' })."
Start-Process $pyw -ArgumentList "`"$script`""
