@echo off
rem Runs windows\backup.ps1 hidden for the "PRTS bot backup" scheduled task (through run-hidden.vbs).
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0backup.ps1" %*
