@echo off
setlocal
cd /d "%~dp0"
set "ATB_DATA_DIR=%~dp0"
(
  node scripts\start-desktop.cjs --update-only
  node server/index.js --open-workbench
  if errorlevel 1 (
    pause
    exit /b 1
  )
  exit /b 0
)
