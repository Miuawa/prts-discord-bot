@echo off
rem Stops the hidden PRTS Discord bot (the restart loop first, then bun bot.ts).
rem It asks the bot to shut down cleanly first, so another device can take over at once.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-bot.ps1"
echo PRTS bot stopped.
timeout /t 3 >nul
