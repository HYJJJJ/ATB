@echo off
setlocal
cd /d "%~dp0"
node desktop\native-launch.cjs %*
if errorlevel 1 goto failed
exit /b 0
:failed
echo ATB native preview could not start. See the error above.
pause
exit /b 1
