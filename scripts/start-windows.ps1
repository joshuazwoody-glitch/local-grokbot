param([switch]$NoOpen)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

function Read-EnvValue([string]$Name, [string]$Default) {
  $line = Get-Content ".env" | Where-Object { $_ -match "^$([regex]::Escape($Name))=" } | Select-Object -Last 1
  if (-not $line) { return $Default }
  return $line.Substring($Name.Length + 1).Trim().Trim('"').Trim("'")
}

if (-not (Test-Path ".env")) { throw "No .env found. Run INSTALL LOCAL GROKBOT.bat first." }

$hostName = Read-EnvValue "HOST" "127.0.0.1"
if ($hostName -notin @("127.0.0.1", "localhost", "::1")) { throw "For safety, the local launcher only supports a loopback HOST. Set HOST=127.0.0.1 in .env." }
$port = [int](Read-EnvValue "PORT" "8787")
if ($port -lt 1 -or $port -gt 65535) { throw "Invalid PORT in .env." }
$connectHost = if ($hostName -eq "::1") { "[::1]" } elseif ($hostName -eq "localhost") { "localhost" } else { "127.0.0.1" }
$baseUrl = "http://${connectHost}:$port"
$provider = Read-EnvValue "MODEL_PROVIDER" "ollama"
$model = Read-EnvValue "OLLAMA_MODEL" "qwen3:4b"

if (-not (Test-Path "node_modules")) { throw "Dependencies are missing. Run INSTALL LOCAL GROKBOT.bat first." }
if (-not (Test-Path "server/dist/index.js")) { Write-Host "Building Local Grokbot..."; npm run build; if ($LASTEXITCODE -ne 0) { throw "Build failed with exit code $LASTEXITCODE." } }

if ($provider -eq "ollama") {
  if (-not (Get-Command "ollama" -ErrorAction SilentlyContinue)) { throw "Ollama is not installed. Run INSTALL LOCAL GROKBOT.bat first." }
  Write-Host "Checking the local Ollama service..."
  try { $tags = Invoke-RestMethod "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 }
  catch {
  Start-Process -FilePath "ollama" -ArgumentList "serve" -WindowStyle Hidden
  $tags = $null
  for ($i=0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 2
    try { $tags = Invoke-RestMethod "http://127.0.0.1:11434/api/tags" -TimeoutSec 3; break } catch {}
  }
  if (-not $tags) { throw "Ollama did not start. Open Ollama from the Start menu and try again." }
}
  if (-not ($tags.models | Where-Object { $_.name -eq $model -or $_.model -eq $model })) {
  Write-Host "Downloading missing model $model (this can take several minutes)..."
  ollama pull $model
  if ($LASTEXITCODE -ne 0) { throw "Could not download model $model. Check your connection and try again." }
}
}

$expectedRoot = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot "server")).TrimEnd([char[]]@([char]92, [char]47))
try {
  $health = Invoke-RestMethod "$baseUrl/api/health" -TimeoutSec 3
  if ($health.ok) {
    $runningRoot = [string]$health.instanceRoot
    $normalizedRunningRoot = if ($runningRoot) { [System.IO.Path]::GetFullPath($runningRoot).TrimEnd([char[]]@([char]92, [char]47)) } else { "" }
    if ($normalizedRunningRoot -ine $expectedRoot) {
      throw "Another Local Grokbot installation is already using port $port. This launcher will not connect to the other folder's data. Stop the old server first, or restart Windows if its old folder has already been deleted, then run START LOCAL GROKBOT.bat again."
    }
    Write-Host "This installation of Local Grokbot is already running."
    if (-not $NoOpen) { Start-Process $baseUrl }
    exit 0
  }
} catch {
  if ($_.Exception.Message -like "Another Local Grokbot installation*") { throw }
}

$logDir = Join-Path $env:LOCALAPPDATA "LocalGrokbot\logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stdout = Join-Path $logDir "server.log"
$stderr = Join-Path $logDir "server-error.log"
$pidFile = Join-Path $logDir "server.pid"
if (Test-Path $pidFile) { Remove-Item $pidFile -Force }

Write-Host "Starting Local Grokbot server..."
$server = Start-Process -FilePath "cmd.exe" -ArgumentList @("/d", "/s", "/c", "npm start") -WorkingDirectory $ProjectRoot -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
Set-Content -Path $pidFile -Value $server.Id -Encoding ascii

$ready = $false
$deadline = [DateTime]::UtcNow.AddSeconds(180)
$lastHealthError = ""
while ([DateTime]::UtcNow -lt $deadline) {
  try {
    $health = Invoke-RestMethod "$baseUrl/api/health" -TimeoutSec 3
    if ($health.ok) {
      $runningRoot = [string]$health.instanceRoot
      $normalizedRunningRoot = if ($runningRoot) { [System.IO.Path]::GetFullPath($runningRoot).TrimEnd([char[]]@([char]92, [char]47)) } else { "" }
      if ($normalizedRunningRoot -ine $expectedRoot) {
        throw "A different Local Grokbot installation answered on port $port (reported root: '$runningRoot'). Stop that server and retry."
      }
      $ready = $true
      break
    }
  } catch {
    if ($_.Exception.Message -like "A different Local Grokbot installation*") { throw }
    $lastHealthError = $_.Exception.Message
  }
  Start-Sleep -Seconds 2
}
if (-not $ready) {
  $detail = ""
  if (Test-Path $stderr) { $detail = (Get-Content $stderr -Tail 40 | Out-String) }
  if (Test-Path $stdout) { $detail += (Get-Content $stdout -Tail 40 | Out-String) }
  $processState = "unknown"
  try { $server.Refresh(); $processState = if ($server.HasExited) { "launcher process exited with code $($server.ExitCode)" } else { "launcher process is still running" } } catch {}
  throw ("Local Grokbot did not pass its HTTP health check within 180 seconds. $processState. Last health-check error: $lastHealthError. Logs: " + $logDir + [Environment]::NewLine + $detail)
}

Write-Host ""
Write-Host "Local Grokbot is running at $baseUrl" -ForegroundColor Green
Write-Host "Server logs: $logDir"
Write-Host "Use STOP LOCAL GROKBOT.bat to shut it down."
if (-not $NoOpen) { Start-Process $baseUrl }
