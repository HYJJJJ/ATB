@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  echo [ATB] Preview dependencies are missing. Run npm ci, npm ci --prefix modules/assistant, then node node_modules/electron/install.js in this folder.
  pause
  exit /b 1
)
echo [ATB] Starting the current ATB desktop.
node desktop\native-launch.cjs %*
if errorlevel 1 pause
