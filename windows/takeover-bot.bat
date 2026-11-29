@echo off
rem Starts PRTS on this device even if it is running on another one: the other
rem copy hands over at its next check-in (within a minute) and stops.
rem Without this, a second copy asks in your Discord DMs which one should run.
set "ROOT=%~dp0.."
if not exist "%ROOT%\logs" mkdir "%ROOT%\logs"
rem A copy waiting here for an answer in Discord would block the new start: stop it first.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-bot.ps1"
echo takeover > "%ROOT%\logs\takeover.once"
wscript.exe "%~dp0run-hidden.vbs" "%~dp0start-bot.bat"
echo Taking over. PRTS starts here within about a minute; see logs\bot.log.
timeout /t 5 >nul
