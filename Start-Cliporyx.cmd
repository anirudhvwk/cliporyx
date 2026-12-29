@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || goto :missing
if not exist "node_modules\typescript" goto :missing
if not exist "apps\studio\dist\index.html" goto :build
if exist "apps\api\dist\server.js" goto :launch
:build
call npm.cmd run build
if errorlevel 1 goto :failed
:launch
node scripts\launch.mjs
if errorlevel 1 goto :failed
exit /b 0
:missing
echo Install the workspace dependencies and Node.js 22.12 or newer before launching.
:failed
pause
exit /b 1
