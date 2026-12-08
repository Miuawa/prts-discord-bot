# The narrator's console window, so it runs in the background like the tmux session on Linux.
#   narrator-window.ps1 -Action guard    (start-narrator.bat runs this hidden) greys out the
#                                        window's close button (X), shows the window until the
#                                        "Loading development channels" question is answered,
#                                        then hides it. Shows it again if Claude Code stops.
#   narrator-window.ps1 -Action toggle   show it in front, or hide it again (PRTS Control's Terminal button)
#   narrator-window.ps1 -Action show|hide|status
# Exit code 1: no narrator window found. The window must be a classic console window
# (open-narrator.ps1 makes sure of that); in a Windows Terminal tab it cannot be hidden.
param([ValidateSet('guard', 'toggle', 'show', 'hide', 'status')][string]$Action = 'toggle')
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$title = 'PRTS - Discord narrator'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class PrtsWindow {
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetSystemMenu(IntPtr h, bool revert);
  [DllImport("user32.dll")] static extern bool DeleteMenu(IntPtr m, uint pos, uint flags);
  [DllImport("user32.dll")] static extern bool DrawMenuBar(IntPtr h);
  // Classic console windows whose title starts with the narrator's (cmd adds " - claude ..." while it runs).
  public static IntPtr[] Find(string prefix) {
    var found = new List<IntPtr>();
    EnumWindows((h, p) => {
      var c = new StringBuilder(64); GetClassName(h, c, 64);
      if (c.ToString() != "ConsoleWindowClass") return true;
      var t = new StringBuilder(512); GetWindowText(h, t, 512);
      if (t.ToString().StartsWith(prefix)) found.Add(h);
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  // Removes Close (the X, Alt+F4 and the taskbar's "Close window") from the window.
  public static void NoClose(IntPtr h) {
    IntPtr m = GetSystemMenu(h, false);
    if (m != IntPtr.Zero) { DeleteMenu(m, 0xF060, 0); DrawMenuBar(h); }
  }
}
'@

function Get-Window { [PrtsWindow]::Find($title) | Select-Object -First 1 }
function Show-Narrator($h) {
  if ([PrtsWindow]::IsIconic($h)) { [void][PrtsWindow]::ShowWindow($h, 9) } else { [void][PrtsWindow]::ShowWindow($h, 5) }
  [void][PrtsWindow]::SetForegroundWindow($h)
}
function Hide-Narrator($h) { [void][PrtsWindow]::ShowWindow($h, 0) }

if ($Action -ne 'guard') {
  $h = Get-Window
  if (-not $h) { exit 1 }
  $visible = [PrtsWindow]::IsWindowVisible($h)
  switch ($Action) {
    'status' { if ($visible) { 'visible' } else { 'hidden' } }
    'show' { Show-Narrator $h }
    'hide' { Hide-Narrator $h }
    'toggle' { if ($visible -and -not [PrtsWindow]::IsIconic($h)) { Hide-Narrator $h } else { Show-Narrator $h } }
  }
  exit 0
}

# ── guard: runs for as long as the narrator window is open ──
. (Join-Path $PSScriptRoot 'console-input.ps1')
$log = Join-Path $root 'logs\narrator.log'
function Log($m) { Add-Content -Path $log -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') [PRTS] $m" }

# Wait for the window and for Claude Code to start (up to 2 minutes).
$h = $null; $claude = $null
for ($i = 0; $i -lt 120 -and -not ($h -and $claude); $i++) {
  if (-not $h) { $h = Get-Window }
  if (-not $claude) { $claude = Get-NarratorProcess }
  if (-not ($h -and $claude)) { Start-Sleep -Seconds 1 }
}
if (-not $h) { Log 'Note: the narrator is not in a classic console window (Windows Terminal?), so it stays visible and closing it stops it. Start it from PRTS Control to run it in the background.'; exit 1 }
[PrtsWindow]::NoClose($h)
if (-not $claude) { exit 0 }
$cpid = [uint32]$claude.ProcessId

# Keep the window in front while Claude Code asks about development channels; hide it once
# its normal input box is showing (the question was answered).
$hidden = $false
while (Get-Process -Id $cpid -ErrorAction SilentlyContinue) {
  try { $screen = Get-NarratorScreen $cpid } catch { $screen = '' }
  if ($screen -match 'development channels') {
    if (-not [PrtsWindow]::IsWindowVisible($h)) { Show-Narrator $h }
  } elseif ($screen -match '(?m)^\s*>\s') {
    Hide-Narrator $h; $hidden = $true
    Log 'Narrator is running in the background (PRTS Control > Terminal shows it)'
    break
  }
  Start-Sleep -Seconds 2
}
# Stay until Claude Code stops; then show the window again so its last message can be read
# (start-narrator.bat waits there for a key press).
while (Get-Process -Id $cpid -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 3 }
if ($hidden -and (Get-Window)) { Show-Narrator $h }
