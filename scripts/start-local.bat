@echo off
setlocal
cd /d "%~dp0.."
if not exist ".env" (
  echo Local setup has not been run yet.
  echo Run scripts\setup-local.ps1 first.
  pause
  exit /b 1
)
start "" http://127.0.0.1:8787
npm start
if errorlevel 1 (
  echo.
  echo The local Grokbot server stopped with an error.
  pause
)
