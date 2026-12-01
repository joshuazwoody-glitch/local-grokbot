$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Write-Host ""
Write-Host "Local Grokbot - Windows setup" -ForegroundColor Cyan
Write-Host "This installs Node.js, Ollama, Google Chrome, offline Whisper dictation, downloads local models, and builds the app."
Write-Host "No xAI, Orgo, or Composio API keys are required for local chat."

function Find-Command([string]$Name) { return [bool](Get-Command $Name -ErrorAction SilentlyContinue) }
function Find-Chrome {
  $candidates = @(
    "$env:PROGRAMFILES\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  )
  foreach ($candidate in $candidates) { if (Test-Path $candidate) { return $candidate } }
  return $null
}
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")
}
function Assert-NativeSuccess([string]$Task) {
  if ($LASTEXITCODE -ne 0) { throw "$Task failed with exit code $LASTEXITCODE." }
}
function Get-EnvSetting([string]$Content, [string]$Name, [string]$Default = "") {
  $pattern = '(?m)^[ \t]*' + [regex]::Escape($Name) + '[ \t]*=[ \t]*([^\r\n]*)[ \t]*$'
  $found = [regex]::Matches($Content, $pattern)
  if ($found.Count -eq 0) { return $Default }
  return $found[$found.Count - 1].Groups[1].Value.Trim().Trim('"').Trim("'")
}
function Assert-LoopbackUrl([string]$Name, [string]$Value) {
  try { $parsed = [uri]$Value } catch { throw "$Name must be a valid local http URL." }
  if (-not $parsed.IsAbsoluteUri) { throw "$Name must be an absolute local http URL." }
  $allowedHosts = @("localhost", "127.0.0.1", "::1")
  if ($parsed.Scheme -ne "http" -or $allowedHosts -notcontains $parsed.DnsSafeHost.ToLowerInvariant()) {
    throw "$Name must be an http://localhost, http://127.0.0.1, or http://[::1] URL for this local-only setup."
  }
}
if (-not (Find-Command "winget")) { throw "Windows Package Manager (winget) is required. Update App Installer from Microsoft Store, then retry." }
if (-not (Find-Command "node")) {
  Write-Host "Installing Node.js LTS..."
  winget install --exact --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Node.js installation"
  Refresh-Path
}
if (-not (Find-Command "node")) { throw "Node.js is not on PATH yet. Reopen Windows and run setup again." }
$nodeVersion = [version]((node -p "process.versions.node").Trim())
if ($nodeVersion -lt [version]"22.22.3") { throw "Node.js 22.22.3 or newer is required. Found: $(node --version). Update Node.js, then retry." }

if (-not (Find-Command "ollama")) {
  Write-Host "Installing Ollama..."
  winget install --exact --id Ollama.Ollama --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Ollama installation"
  Refresh-Path
}
if (-not (Find-Command "ollama")) { throw "Ollama is not on PATH yet. Reopen Windows and run setup again." }

if (-not (Find-Chrome)) {
  Write-Host "Installing Google Chrome for local browser automation..."
  winget install --exact --id Google.Chrome --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Google Chrome installation"
  Refresh-Path
}
if (-not (Find-Chrome)) { throw "Google Chrome was not found after installation. Install Chrome, then run setup again." }

if (-not (Find-Command "py")) {
  Write-Host "Installing Python 3.11 for offline dictation..."
  winget install --exact --id Python.Python.3.11 --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Python installation"
  Refresh-Path
}
if (-not (Find-Command "py")) { throw "Python Launcher (py) was not found. Install Python 3.11, then run setup again." }
py -3.11 --version
Assert-NativeSuccess "Python 3.11 check"
if (-not (Test-Path ".venv-whisper\Scripts\python.exe")) {
  Write-Host "Creating the private offline-dictation environment..."
  py -3.11 -m venv .venv-whisper
  Assert-NativeSuccess "Whisper virtual environment"
}
$whisperPython = Join-Path $PWD ".venv-whisper\Scripts\python.exe"
Write-Host "Installing offline Whisper speech recognition..."
& $whisperPython -m pip install --disable-pip-version-check --upgrade "faster-whisper==1.2.1" "av<19"
Assert-NativeSuccess "Offline Whisper installation"
Write-Host "Downloading the multilingual Whisper base model for offline dictation..."
& $whisperPython "scripts\local-whisper.py" --warmup
Assert-NativeSuccess "Offline Whisper model download"

$ollamaVersionText = (ollama --version 2>&1 | Out-String)
$versionMatch = [regex]::Match($ollamaVersionText, '[0-9]+\.[0-9]+\.[0-9]+')
if (-not $versionMatch.Success) { throw "Could not determine the Ollama version. Output: $ollamaVersionText" }
$ollamaVersion = [version]$versionMatch.Value
if ($ollamaVersion -lt [version]"0.13.3") {
  Write-Host "Updating Ollama to 0.13.3 or newer (required for the local Responses API)..."
  winget upgrade --exact --id Ollama.Ollama --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Ollama update"
  Refresh-Path
  $ollamaVersionText = (ollama --version 2>&1 | Out-String)
  $versionMatch = [regex]::Match($ollamaVersionText, '[0-9]+\.[0-9]+\.[0-9]+')
  if (-not $versionMatch.Success -or [version]$versionMatch.Value -lt [version]"0.13.3") {
    throw "Ollama 0.13.3 or newer is required. Update Ollama from its official Windows app, then run setup again."
  }
}

# Preserve existing settings; validate local-only requirements instead of silently rewriting .env.
if (Test-Path ".env") {
  $existing = Get-Content ".env" -Raw
  $provider = Get-EnvSetting $existing "MODEL_PROVIDER"
  if ($provider -ne "ollama") { throw "An existing .env was found, but MODEL_PROVIDER is not ollama. Setup will not overwrite it. Set MODEL_PROVIDER=ollama, then retry." }
  $configuredHost = Get-EnvSetting $existing "HOST" "127.0.0.1"
  if ($configuredHost -notin @("127.0.0.1", "localhost", "::1")) { throw "For safety, local mode requires HOST=127.0.0.1 (or localhost / ::1). Setup will not expose the server to your network." }
  $serverUrl = Get-EnvSetting $existing "SERVER_URL" "http://localhost:8787"
  $appUrl = Get-EnvSetting $existing "APP_URL" "http://localhost:8787"
  Assert-LoopbackUrl "SERVER_URL" $serverUrl
  Assert-LoopbackUrl "APP_URL" $appUrl
  $sessionSecret = Get-EnvSetting $existing "SESSION_SECRET"
  if ($sessionSecret.Length -lt 32) { throw "SESSION_SECRET is missing or too short in .env. Set it to a random secret of at least 32 characters, then retry." }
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
APP_URL=http://localhost:8787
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
$existingEnv = Get-Content ".env" -Raw
$ollamaModel = Get-EnvSetting $existingEnv "OLLAMA_MODEL" "qwen3:4b"
if ([string]::IsNullOrWhiteSpace($ollamaModel)) { throw "OLLAMA_MODEL is empty in .env. Set it to a valid Ollama model name, then retry." }
Write-Host "Downloading configured Ollama model: $ollamaModel (this may take a while)..."
ollama pull $ollamaModel
Assert-NativeSuccess "Model download ($ollamaModel)"
Write-Host "Installing project dependencies with npm 11 (the approved prebuilt SQLite binary is used; no C++ build tools are needed)..."
npx --yes npm@11 --version
Assert-NativeSuccess "npm 11 bootstrap"
npx --yes npm@11 ci
Assert-NativeSuccess "Dependency installation"
Write-Host "Building the app..."
npm run build
Assert-NativeSuccess "App build"

Write-Host ""
Write-Host "Setup complete. Double-click START LOCAL GROKBOT.bat to launch the app." -ForegroundColor Green
Write-Host "The app opens at http://localhost:8787."
Write-Host "This milestone supports local text chat and offline composer dictation. Realtime voice calls, computer control, and connected apps are not local yet."

  $matches = [regex]::Matches($Content, $pattern)
  if ($matches.Count -eq 0) { return $Default }
  return $matches[$matches.Count - 1].Groups[1].Value.Trim().Trim('"').Trim("'")
}
function Assert-LoopbackUrl([string]$Name, [string]$Value) {
  $parsed = $null
  if (-not [uri]::TryCreate($Value, [System.UriKind]::Absolute, [ref]$parsed) -or $parsed.Scheme -ne "http" -or $parsed.Host -notin @("localhost", "127.0.0.1", "::1")) {
    throw "$Name must be an http://localhost, http://127.0.0.1, or http://[::1] URL for this local-only setup."
  }
}

if (-not (Find-Command "winget")) { throw "Windows Package Manager (winget) is required. Update App Installer from Microsoft Store, then retry." }
if (-not (Find-Command "node")) {
  Write-Host "Installing Node.js LTS..."
  winget install --exact --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Node.js installation"
  Refresh-Path
}
if (-not (Find-Command "node")) { throw "Node.js is not on PATH yet. Reopen Windows and run setup again." }
$nodeVersion = [version]((node -p "process.versions.node").Trim())
if ($nodeVersion -lt [version]"22.22.3") { throw "Node.js 22.22.3 or newer is required. Found: $(node --version). Update Node.js, then retry." }

if (-not (Find-Command "ollama")) {
  Write-Host "Installing Ollama..."
  winget install --exact --id Ollama.Ollama --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Ollama installation"
  Refresh-Path
}
if (-not (Find-Command "ollama")) { throw "Ollama is not on PATH yet. Reopen Windows and run setup again." }

if (-not (Find-Chrome)) {
  Write-Host "Installing Google Chrome for local browser automation..."
  winget install --exact --id Google.Chrome --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Google Chrome installation"
  Refresh-Path
}
if (-not (Find-Chrome)) { throw "Google Chrome was not found after installation. Install Chrome, then run setup again." }

if (-not (Find-Command "py")) {
  Write-Host "Installing Python 3.11 for offline dictation..."
  winget install --exact --id Python.Python.3.11 --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Python installation"
  Refresh-Path
}
if (-not (Find-Command "py")) { throw "Python Launcher (py) was not found. Install Python 3.11, then run setup again." }
py -3.11 --version
Assert-NativeSuccess "Python 3.11 check"
if (-not (Test-Path ".venv-whisper\Scripts\python.exe")) {
  Write-Host "Creating the private offline-dictation environment..."
  py -3.11 -m venv .venv-whisper
  Assert-NativeSuccess "Whisper virtual environment"
}
$whisperPython = Join-Path $PWD ".venv-whisper\Scripts\python.exe"
Write-Host "Installing offline Whisper speech recognition..."
& $whisperPython -m pip install --disable-pip-version-check --upgrade "faster-whisper==1.2.1" "av<19"
Assert-NativeSuccess "Offline Whisper installation"
Write-Host "Downloading the multilingual Whisper base model for offline dictation..."
& $whisperPython "scripts\local-whisper.py" --warmup
Assert-NativeSuccess "Offline Whisper model download"

$ollamaVersionText = (ollama --version 2>&1 | Out-String)
$versionMatch = [regex]::Match($ollamaVersionText, '[0-9]+\.[0-9]+\.[0-9]+')
if (-not $versionMatch.Success) { throw "Could not determine the Ollama version. Output: $ollamaVersionText" }
$ollamaVersion = [version]$versionMatch.Value
if ($ollamaVersion -lt [version]"0.13.3") {
  Write-Host "Updating Ollama to 0.13.3 or newer (required for the local Responses API)..."
  winget upgrade --exact --id Ollama.Ollama --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Ollama update"
  Refresh-Path
  $ollamaVersionText = (ollama --version 2>&1 | Out-String)
  $versionMatch = [regex]::Match($ollamaVersionText, '[0-9]+\.[0-9]+\.[0-9]+')
  if (-not $versionMatch.Success -or [version]$versionMatch.Value -lt [version]"0.13.3") {
    throw "Ollama 0.13.3 or newer is required. Update Ollama from its official Windows app, then run setup again."
  }
}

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
APP_URL=http://localhost:8787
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
$ollamaModel = "qwen3:4b"
$existingEnv = Get-Content ".env" -Raw
$modelMatch = [regex]::Match($existingEnv, '(?m)^OLLAMA_MODEL=([^\r\n]+)')
if ($modelMatch.Success) {
  $ollamaModel = $modelMatch.Groups[1].Value.Trim().Trim('"').Trim("'")
}
if ([string]::IsNullOrWhiteSpace($ollamaModel)) { throw "OLLAMA_MODEL is empty in .env. Set it to a valid Ollama model name, then retry." }
Write-Host "Downloading configured Ollama model: $ollamaModel (this may take a while)..."
ollama pull $ollamaModel
Assert-NativeSuccess "Model download ($ollamaModel)"
Write-Host "Installing project dependencies with npm 11 (the approved prebuilt SQLite binary is used; no C++ build tools are needed)..."
npx --yes npm@11 --version
Assert-NativeSuccess "npm 11 bootstrap"
npx --yes npm@11 ci
Assert-NativeSuccess "Dependency installation"
Write-Host "Building the app..."
npm run build
Assert-NativeSuccess "App build"

Write-Host ""
Write-Host "Setup complete. Double-click START LOCAL GROKBOT.bat to launch the app." -ForegroundColor Green
Write-Host "The app opens at http://localhost:8787."
Write-Host "This milestone supports local text chat and offline composer dictation. Realtime voice calls, computer control, and connected apps are not local yet."
