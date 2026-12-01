$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Write-Host ""
Write-Host "Local Grokbot - Windows setup" -ForegroundColor Cyan
Write-Host "This installs Node.js and Ollama, downloads a local model, and builds the app."
Write-Host "No xAI, Orgo, or Composio API keys are required for local chat."
function Find-Command([string]$Name) { return [bool](Get-Command $Name -ErrorAction SilentlyContinue) }
if (-not (Find-Command "winget")) { throw "Windows Package Manager (winget) is required. Update App Installer from Microsoft Store, then retry." }
if (-not (Find-Command "node")) {
  Write-Host "Installing Node.js LTS..."
  winget install --exact --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  $env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")
}
if (-not (Find-Command "node")) { throw "Node.js is not on PATH yet. Reopen PowerShell and run setup again." }
$nodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($nodeMajor -lt 22) { throw "Node.js 22 or newer is required. Found: $(node --version)" }
if (-not (Find-Command "ollama")) {
  Write-Host "Installing Ollama..."
  winget install --exact --id Ollama.Ollama --accept-package-agreements --accept-source-agreements
  $env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")
}
if (-not (Find-Command "ollama")) { throw "Ollama is not on PATH yet. Reopen PowerShell and run setup again." }
if (Test-Path ".env") {
  $existing = Get-Content ".env" -Raw
  if ($existing -notmatch "(?m)^MODEL_PROVIDER=ollama\s*$") { throw "An existing .env was found. Setup will not overwrite it. Back it up or move it, then retry." }
} else {
  $secretBytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($secretBytes) } finally { $rng.Dispose() }
  $secret = ([BitConverter]::ToString($secretBytes)).Replace("-", "").ToLowerInvariant()
  @"
MODEL_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434/v1
OLLAMA_MODEL=qwen3:4b
HOST=127.0.0.1
PORT=8787
APP_URL=http://localhost:5173
SERVER_URL=http://localhost:8787
SESSION_SECRET=$secret
DEV_LOGIN=1
"@ | Set-Content -Encoding ascii ".env"
}
Write-Host "Starting Ollama (if needed)..."
try { Invoke-RestMethod "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 | Out-Null }
catch {
  Start-Process -FilePath "ollama" -ArgumentList "serve" -WindowStyle Hidden
  $ready = $false
  for ($i=0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 2
    try { Invoke-RestMethod "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 | Out-Null; $ready = $true; break } catch {}
  }
  if (-not $ready) { throw "Ollama did not start. Open Ollama from the Start menu and retry." }
}
Write-Host "Downloading qwen3:4b..."
ollama pull qwen3:4b
Write-Host "Installing project dependencies..."
npm ci
Write-Host "Building the app..."
npm run build
Write-Host ""
Write-Host "Setup complete. Run .\scripts\start-windows.ps1 to launch the app."
Write-Host "Open http://localhost:8787 in your browser."
Write-Host "This milestone supports local model chat; local computer control is not implemented yet."
