@echo off
title PRTS - Discord narrator
rem Starts the PRTS narrator (Claude Code with the PRTS channel) and, hidden in the
rem background, the Discord bot. Run it from anywhere; paths are relative to this file.
set "ROOT=%~dp0.."
cd /d "%ROOT%"
if not exist "%ROOT%\logs" mkdir "%ROOT%\logs"
rem The Discord bot runs hidden and keeps going even if this window closes.
rem If it is already running, the new copy notices and exits.
wscript.exe "%~dp0run-hidden.vbs" "%~dp0start-bot.bat"
set PRTS_LAUNCHER=1
rem Claude Code asks once per start to confirm "Loading development channels":
rem choose "I am using this for local development" (press Enter).
set CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1
if not defined PRTS_NARRATOR_MODEL set PRTS_NARRATOR_MODEL=sonnet
echo Starting the PRTS narrator (Claude Code).
echo After you answer the question below, this window hides itself and the narrator keeps
echo running in the background. PRTS Control's Terminal button shows it again.
echo.
rem The narrator's link to Discord: switch the "discord" MCP server back on if it was turned off.
bun "%ROOT%\tools\ensure-mcp.ts"
rem Removes this window's close button and hides it once Claude Code is ready (in a classic
rem console window; open-narrator.ps1 opens one). Runs outside this window's process tree.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"%~dp0narrator-window.ps1\" -Action guard'} | Out-Null"
rem logs\narrator.wanted tells narrator-watchdog.ps1 to reopen the narrator if it crashes.
echo started %date% %time% > "%ROOT%\logs\narrator.wanted"
rem logs\narrator.log: when the narrator started and stopped (PRTS Control shows it under Logs).
echo %date% %time% [PRTS] Narrator started (model %PRTS_NARRATOR_MODEL%) >> "%ROOT%\logs\narrator.log"
rem After a manual restart (fresh logs\restart-handoff.md), start with a first message so the
rem new session shows a recap of the previous chat right away.
set "FIRSTMSG="
powershell -NoProfile -Command "$f='%ROOT%\logs\restart-handoff.md'; if ((Test-Path $f) -and ((Get-Date)-(Get-Item $f).LastWriteTime).TotalMinutes -lt 15) { exit 1 }"
if errorlevel 1 set FIRSTMSG="Session restarted. Read logs/restart-handoff.md, rename it to restart-handoff.used.md, then post here a short recap of the previous chat: what was done and anything still open."
claude %FIRSTMSG% --model %PRTS_NARRATOR_MODEL% --dangerously-load-development-channels server:discord
set CODE=%errorlevel%
if %CODE%==0 (echo %date% %time% [PRTS] Narrator closed >> "%ROOT%\logs\narrator.log") else (echo %date% %time% [PRTS] Error: the narrator stopped with code %CODE% >> "%ROOT%\logs\narrator.log")
rem A clean exit (for example /exit) means it was closed on purpose, so the watchdog leaves it alone.
if %CODE%==0 del "%ROOT%\logs\narrator.wanted" >nul 2>&1
echo.
echo The narrator has stopped. Instant commands and music keep running in the background.
echo Press any key to close.
pause >nul
