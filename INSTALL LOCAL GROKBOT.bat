@echo off
setlocal
cd /d "%~dp0"
echo Starting Local Grokbot setup...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-windows.ps1"
if errorlevel 3010 (
  echo.
  echo WSL2 is enabled. Restart Windows, then run this installer again to continue.
  pause
  exit /b 0
)
if errorlevel 1 (
  echo.
  echo Setup did not complete. Read the error above.
  pause
  exit /b 1
)
echo.
echo Setup completed. Double-click START LOCAL GROKBOT.bat to run it.
pause
