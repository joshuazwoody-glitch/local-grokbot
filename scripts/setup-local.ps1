$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

function Require-Command([string]$Name, [string]$InstallId) {
  if (Get-Command $Name -ErrorAction SilentlyContinue) { return }
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw "$Name is missing. Install it first, then rerun this setup."
  }
  $answer = Read-Host "$Name is missing. Install it with Windows Package Manager now? (Y/N)"
  if ($answer -notin @("Y", "y", "Yes", "yes")) { throw "Install $Name and rerun setup." }
  winget install --id $InstallId --exact --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0) { throw "Installing $Name failed. Install it manually and rerun setup." }
}

Require-Command "node" "OpenJS.NodeJS.LTS"
Require-Command "npm" "OpenJS.NodeJS.LTS"
Require-Command "ollama" "Ollama.Ollama"

$NodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($NodeMajor -lt 22) { throw "Node.js 22 or newer is required. Detected: $(node --version)" }

if (-not (Test-Path ".env")) {
  $Bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($Bytes)
  $Secret = [Convert]::ToHexString($Bytes).ToLowerInvariant()
  @"
MODEL_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434/v1
OLLAMA_MODEL=qwen3:4b
SESSION_SECRET=$Secret
DEV_LOGIN=1
HOST=127.0.0.1
PORT=8787
APP_URL=http://localhost:5173
SERVER_URL=http://localhost:8787
"@ | Set-Content -Encoding ascii ".env"
  Write-Host "Created local .env configuration."
} else {
  Write-Host "Keeping your existing .env file."
}

Write-Host "Checking Ollama..."
try { ollama list | Out-Null } catch { throw "Ollama is installed but not responding. Start Ollama and rerun setup." }

$Model = "qwen3:4b"
$EnvLines = Get-Content ".env"
$ConfiguredModel = ($EnvLines | Where-Object { $_ -match '^OLLAMA_MODEL=' } | Select-Object -First 1)
if ($ConfiguredModel) { $Model = $ConfiguredModel.Substring("OLLAMA_MODEL=".Length) }

Write-Host "Downloading local model $Model (this may take several minutes)..."
ollama pull $Model
if ($LASTEXITCODE -ne 0) { throw "Model download failed." }

Write-Host "Installing project dependencies..."
npm install
if ($LASTEXITCODE -ne 0) { throw "npm install failed." }

Write-Host "Building the original web interface and server..."
npm run build
if ($LASTEXITCODE -ne 0) { throw "Build failed. See the error above." }

Write-Host ""
Write-Host "Setup finished. Start the app with .\scripts\start-local.bat"
Write-Host "The local-only model is configured. Computer automation and voice are not enabled yet."
