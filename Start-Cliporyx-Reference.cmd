@echo off
setlocal
cd /d "%~dp0"
if not defined OSC_API_PORT set OSC_API_PORT=4010
powershell -NoProfile -Command "if (Get-NetTCPConnection -State Listen -LocalPort ([int]$env:OSC_API_PORT) -ErrorAction SilentlyContinue) { exit 1 }"
if errorlevel 1 (
 echo Cliporyx or another service is already listening. Close your existing Cliporyx server safely first, then retry.
 pause
 exit /b 1
)
set OSC_EDITING_DNA_V2=1
set OSC_REFERENCE_LAYOUT=1
call npm.cmd run build
if errorlevel 1 exit /b 1
call Start-Cliporyx.cmd
