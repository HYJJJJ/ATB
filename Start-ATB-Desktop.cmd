@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo [ATB] Please install Node.js 22 or newer, then run this script again.
  pause
  exit /b 1
)
node scripts\start-desktop.cjs %*
if errorlevel 1 goto failed
exit /b 0
:failed
pause
exit /b 1
