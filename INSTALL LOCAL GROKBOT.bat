@echo off
setlocal
cd /d "%~dp0"
echo Starting Local Grokbot setup...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-windows.ps1"
if errorlevel 1 (
  echo.
  echo Setup did not complete. Read the error above.
  pause
  exit /b 1
)
echo.
echo Setup completed. Double-click START LOCAL GROKBOT.bat to run it.
pause
