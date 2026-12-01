$ErrorActionPreference = "Stop"
$logDir = Join-Path $env:LOCALAPPDATA "LocalGrokbot\logs"
$pidFile = Join-Path $logDir "server.pid"
if (-not (Test-Path $pidFile)) {
  Write-Host "No Local Grokbot server process is recorded."
  exit 0
}
$serverPid = 0
if (-not [int]::TryParse((Get-Content $pidFile -Raw).Trim(), [ref]$serverPid) -or $serverPid -le 0) {
  Remove-Item $pidFile -Force
  throw "The saved server process ID is invalid. The PID file was cleared."
}
$processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $serverPid" -ErrorAction SilentlyContinue
if (-not $processInfo) {
  Remove-Item $pidFile -Force
  Write-Host "Local Grokbot is already stopped."
  exit 0
}
if ($processInfo.Name -ne "cmd.exe" -or $processInfo.CommandLine -notmatch "npm start") {
  throw "The saved process ID no longer belongs to the Local Grokbot launcher. Refusing to stop an unrelated process. Remove $pidFile after checking the running app."
}
& taskkill.exe /PID $serverPid /T /F | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Windows could not stop the Local Grokbot process tree (exit $LASTEXITCODE)." }
Remove-Item $pidFile -Force
Write-Host "Local Grokbot has been stopped." -ForegroundColor Green
