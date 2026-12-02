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
function Test-IsAdministrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Start-ElevatedSetup {
  Write-Host "Windows needs administrator permission to enable WSL2. Approve the Windows prompt to continue..." -ForegroundColor Yellow
  $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  $process = Start-Process -FilePath "powershell.exe" -ArgumentList $arguments -Verb RunAs -Wait -PassThru
  exit $process.ExitCode
}
$configuredProvider = "ollama"
if (Test-Path ".env") {
  $envContent = Get-Content ".env" -Raw
  $configuredProvider = Get-EnvSetting $envContent "MODEL_PROVIDER" "ollama"
  if ([string]::IsNullOrWhiteSpace($configuredProvider)) {
    # A blank MODEL_PROVIDER commonly comes from an unfilled .env.example.
    # Default to the already-supported local provider, preserving every other setting.
    $configuredProvider = "ollama"
    $lines = $envContent -split "\r?\n"
    $providerLineFound = $false
    for ($lineIndex = 0; $lineIndex -lt $lines.Count; $lineIndex++) {
      if ($lines[$lineIndex] -match '^[ \t]*MODEL_PROVIDER[ \t]*=') {
        $lines[$lineIndex] = 'MODEL_PROVIDER=ollama'
        $providerLineFound = $true
      }
    }
    if (-not $providerLineFound) { $lines += 'MODEL_PROVIDER=ollama' }
    Set-Content -Path ".env" -Value ($lines -join [Environment]::NewLine) -Encoding ascii
    Write-Host "MODEL_PROVIDER was blank; defaulted it to ollama in .env. You can change providers later in Local Grokbot settings." -ForegroundColor Yellow
  }
}
$wslCommand = Get-Command "wsl.exe" -ErrorAction SilentlyContinue
if (-not $wslCommand) {
  throw "This Windows installation does not provide wsl.exe. Update Windows to a supported Windows 10/11 version, then run this installer again."
}
$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$wslStatusOutput = (& wsl.exe --status 2>&1 | Out-String)
$wslStatusExitCode = $LASTEXITCODE
$ErrorActionPreference = $previousErrorActionPreference
$wslReady = ($wslStatusExitCode -eq 0 -and $wslStatusOutput -notmatch "Windows Subsystem for Linux is not installed")
if (-not $wslReady) {
  if (-not (Test-IsAdministrator)) { Start-ElevatedSetup }
  Write-Host "WSL2 is not installed yet. Enabling the Windows WSL components automatically..." -ForegroundColor Yellow
  $ErrorActionPreference = "Continue"
  & wsl.exe --install --no-launch
  $installExitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousErrorActionPreference
  if ($installExitCode -ne 0) {
    throw "Windows could not enable WSL2 (exit code $installExitCode). Install pending Windows updates, restart, and run INSTALL LOCAL GROKBOT.bat again. If this repeats, check that CPU virtualization is enabled."
  }
  Write-Host ""
  Write-Host "WSL2 was enabled successfully. Windows must restart before setup can continue." -ForegroundColor Green
  Write-Host "Restart your PC, then double-click INSTALL LOCAL GROKBOT.bat again. Your setup will resume."
  exit 3010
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

if ($configuredProvider -eq "ollama") {
  if (-not (Find-Command "ollama")) {
    Write-Host "Installing Ollama..."
    winget install --exact --id Ollama.Ollama --accept-package-agreements --accept-source-agreements
    Assert-NativeSuccess "Ollama installation"
    Refresh-Path
  }
  if (-not (Find-Command "ollama")) { throw "Ollama is not on PATH yet. Reopen Windows and run setup again." }
}

if (-not (Find-Chrome)) {
  Write-Host "Installing Google Chrome for local browser automation..."
  winget install --exact --id Google.Chrome --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Google Chrome installation"
  Refresh-Path
}
if (-not (Find-Chrome)) { throw "Google Chrome was not found after installation. Install Chrome, then run setup again." }

# Resolve the interpreter itself; the Windows py launcher may not enumerate a winget-installed runtime.
function Find-Python311 {
  $candidates = @(
    "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe",
    "$env:ProgramFiles\Python311\python.exe",
    ([Environment]::GetFolderPath("ProgramFilesX86") + "\Python311\python.exe"),
    "C:\Python311\python.exe"
  )
  foreach ($registryPath in @(
    "HKCU:\Software\Python\PythonCore\3.11\InstallPath",
    "HKLM:\Software\Python\PythonCore\3.11\InstallPath",
    "HKLM:\Software\WOW6432Node\Python\PythonCore\3.11\InstallPath"
  )) {
    if (Test-Path $registryPath) {
      $installPath = (Get-Item -Path $registryPath -ErrorAction SilentlyContinue).GetValue("")
      if ($installPath) { $candidates += (Join-Path $installPath "python.exe") }
    }
  }
  $pythonCommand = Get-Command "python.exe" -ErrorAction SilentlyContinue
  if ($pythonCommand -and $pythonCommand.Source -notlike "*\WindowsApps\*") { $candidates += $pythonCommand.Source }
  foreach ($candidate in ($candidates | Select-Object -Unique)) {
    if (-not (Test-Path $candidate)) { continue }
    $versionOutput = & $candidate --version 2>&1
    if ($LASTEXITCODE -eq 0 -and ($versionOutput | Out-String) -match 'Python 3\.11\.') { return $candidate }
  }
  return $null
}

$python311 = Find-Python311
if (-not $python311) {
  Write-Host "Installing Python 3.11 for offline dictation..."
  winget install --exact --id Python.Python.3.11 --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Python installation"
  Refresh-Path
  $python311 = Find-Python311
}
if (-not $python311) {
  throw "Python 3.11 was installed or reported by winget, but its executable could not be located. Close this window, reopen PowerShell, and run INSTALL LOCAL GROKBOT.bat again. If it still fails, install Python 3.11 from python.org and retry."
}
Write-Host "Using Python 3.11 at $python311"
if (-not (Test-Path ".venv-whisper\Scripts\python.exe")) {
  Write-Host "Creating the private offline-dictation environment..."
  & $python311 -m venv .venv-whisper
  Assert-NativeSuccess "Whisper virtual environment"
}
$whisperPython = Join-Path $PWD ".venv-whisper\Scripts\python.exe"
Write-Host "Installing offline Whisper speech recognition..."
& $whisperPython -m pip install --disable-pip-version-check --upgrade "faster-whisper==1.2.1" "av<19"
Assert-NativeSuccess "Offline Whisper installation"
Write-Host "Downloading the multilingual Whisper base model for offline dictation..."
# Hugging Face downloads can be interrupted on slower or filtered connections.
# Give metadata and file transfers more time, and retry while preserving the partial HF cache.
$env:HF_HUB_ETAG_TIMEOUT = "30"
$env:HF_HUB_DOWNLOAD_TIMEOUT = "180"
$whisperReady = $false
$whisperDelays = @(5, 10, 20, 30, 45)
for ($attempt = 0; $attempt -le $whisperDelays.Count; $attempt++) {
  if ($attempt -gt 0) {
    $delay = $whisperDelays[$attempt - 1]
    Write-Host "Whisper model download retry $attempt/$($whisperDelays.Count) in $delay seconds..."
    Start-Sleep -Seconds $delay
  }
  & $whisperPython "scripts\local-whisper.py" --warmup
  if ($LASTEXITCODE -eq 0) { $whisperReady = $true; break }
  Write-Warning "Whisper model download attempt $($attempt + 1) failed. The next attempt will reuse any cached download data."
}
if (-not $whisperReady) {
  throw "Whisper model download failed after $($whisperDelays.Count + 1) attempts. Check that huggingface.co is reachable, then rerun INSTALL LOCAL GROKBOT.bat. Existing downloaded model files will be reused."
}

if ($configuredProvider -eq "ollama") {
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
  Write-Host "Ollama CLI found: $ollamaVersionText" -ForegroundColor Green
}

# Preserve existing settings; validate local-only requirements instead of silently rewriting .env.
if (Test-Path ".env") {
  $existing = Get-Content ".env" -Raw
  $provider = Get-EnvSetting $existing "MODEL_PROVIDER"
  if ([string]::IsNullOrWhiteSpace($provider)) { throw "MODEL_PROVIDER is empty in .env. Set it to your selected provider and retry." }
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
  $configuredProvider = "ollama"
}

if ($configuredProvider -eq "ollama") {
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
} else {
  Write-Host "Using configured cloud provider '$configuredProvider'; skipping Ollama installation, startup, and model download."
}
Write-Host "Installing project dependencies with npm 11 (the approved prebuilt SQLite binary is used; no C++ build tools are needed)..."
npx --yes npm@11 --version
Assert-NativeSuccess "npm 11 bootstrap"

# Windows can temporarily lock native .node files (commonly by Defender/indexing or
# a leftover Node process). Retry npm ci rather than failing the entire first-run setup.
$dependenciesReady = $false
$dependencyDelays = @(5, 12, 25)
for ($attempt = 0; $attempt -le $dependencyDelays.Count; $attempt++) {
  if ($attempt -gt 0) {
    $delay = $dependencyDelays[$attempt - 1]
    Write-Warning "Dependency installation was blocked. Retrying in $delay seconds (attempt $($attempt + 1)/$($dependencyDelays.Count + 1))..."
    Start-Sleep -Seconds $delay
  }
  npx --yes npm@11 ci --no-audit --no-fund
  if ($LASTEXITCODE -eq 0) { $dependenciesReady = $true; break }
  Write-Warning "npm ci failed with exit code $LASTEXITCODE."
}
if (-not $dependenciesReady) {
  throw "Dependency installation is being blocked by Windows (often a locked native SQLite file or antivirus scan). Close any running Local Grokbot/Node processes, wait for Windows Security to finish scanning this folder, then run INSTALL LOCAL GROKBOT.bat again. npm will reuse its download cache."
}
Write-Host "Building the app..."
npm run build
Assert-NativeSuccess "App build"

Write-Host ""
Write-Host "Installing the Bot-owned Linux desktop runtime..."
& (Join-Path $PSScriptRoot "setup-bot-pcs.ps1")
if ($LASTEXITCODE -ne 0) { throw "Bot desktop installation failed." }

Write-Host "Setup complete. Double-click START LOCAL GROKBOT.bat to launch the app." -ForegroundColor Green
Write-Host "The app opens at http://localhost:8787."
Write-Host "Each Bot now receives a persistent Linux desktop session, private home directory, Chromium browser, and watch/take-control screen."

    if ([regex]::IsMatch($envContent, $providerPattern)) {
      $envContent = [regex]::Replace($envContent, $providerPattern, 'MODEL_PROVIDER=ollama')
    } else {
      $envContent = $envContent.TrimEnd() + [Environment]::NewLine + 'MODEL_PROVIDER=ollama' + [Environment]::NewLine
    }
    Set-Content -Path ".env" -Value $envContent -Encoding ascii -NoNewline
    Write-Host "MODEL_PROVIDER was blank; defaulted it to ollama in .env. You can change providers later in Local Grokbot settings." -ForegroundColor Yellow
  }
}

$wslCommand = Get-Command "wsl.exe" -ErrorAction SilentlyContinue
if (-not $wslCommand) {
  throw "This Windows installation does not provide wsl.exe. Update Windows to a supported Windows 10/11 version, then run this installer again."
}
$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$wslStatusOutput = (& wsl.exe --status 2>&1 | Out-String)
$wslStatusExitCode = $LASTEXITCODE
$ErrorActionPreference = $previousErrorActionPreference
$wslReady = ($wslStatusExitCode -eq 0 -and $wslStatusOutput -notmatch "Windows Subsystem for Linux is not installed")
if (-not $wslReady) {
  if (-not (Test-IsAdministrator)) { Start-ElevatedSetup }
  Write-Host "WSL2 is not installed yet. Enabling the Windows WSL components automatically..." -ForegroundColor Yellow
  $ErrorActionPreference = "Continue"
  & wsl.exe --install --no-launch
  $installExitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousErrorActionPreference
  if ($installExitCode -ne 0) {
    throw "Windows could not enable WSL2 (exit code $installExitCode). Install pending Windows updates, restart, and run INSTALL LOCAL GROKBOT.bat again. If this repeats, check that CPU virtualization is enabled."
  }
  Write-Host ""
  Write-Host "WSL2 was enabled successfully. Windows must restart before setup can continue." -ForegroundColor Green
  Write-Host "Restart your PC, then double-click INSTALL LOCAL GROKBOT.bat again. Your setup will resume."
  exit 3010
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

if ($configuredProvider -eq "ollama") {
  if (-not (Find-Command "ollama")) {
    Write-Host "Installing Ollama..."
    winget install --exact --id Ollama.Ollama --accept-package-agreements --accept-source-agreements
    Assert-NativeSuccess "Ollama installation"
    Refresh-Path
  }
  if (-not (Find-Command "ollama")) { throw "Ollama is not on PATH yet. Reopen Windows and run setup again." }
}

if (-not (Find-Chrome)) {
  Write-Host "Installing Google Chrome for local browser automation..."
  winget install --exact --id Google.Chrome --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Google Chrome installation"
  Refresh-Path
}
if (-not (Find-Chrome)) { throw "Google Chrome was not found after installation. Install Chrome, then run setup again." }

# Resolve the interpreter itself; the Windows py launcher may not enumerate a winget-installed runtime.
function Find-Python311 {
  $candidates = @(
    "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe",
    "$env:ProgramFiles\Python311\python.exe",
    ([Environment]::GetFolderPath("ProgramFilesX86") + "\Python311\python.exe"),
    "C:\Python311\python.exe"
  )
  foreach ($registryPath in @(
    "HKCU:\Software\Python\PythonCore\3.11\InstallPath",
    "HKLM:\Software\Python\PythonCore\3.11\InstallPath",
    "HKLM:\Software\WOW6432Node\Python\PythonCore\3.11\InstallPath"
  )) {
    if (Test-Path $registryPath) {
      $installPath = (Get-Item -Path $registryPath -ErrorAction SilentlyContinue).GetValue("")
      if ($installPath) { $candidates += (Join-Path $installPath "python.exe") }
    }
  }
  $pythonCommand = Get-Command "python.exe" -ErrorAction SilentlyContinue
  if ($pythonCommand -and $pythonCommand.Source -notlike "*\WindowsApps\*") { $candidates += $pythonCommand.Source }
  foreach ($candidate in ($candidates | Select-Object -Unique)) {
    if (-not (Test-Path $candidate)) { continue }
    $versionOutput = & $candidate --version 2>&1
    if ($LASTEXITCODE -eq 0 -and ($versionOutput | Out-String) -match 'Python 3\.11\.') { return $candidate }
  }
  return $null
}

$python311 = Find-Python311
if (-not $python311) {
  Write-Host "Installing Python 3.11 for offline dictation..."
  winget install --exact --id Python.Python.3.11 --accept-package-agreements --accept-source-agreements
  Assert-NativeSuccess "Python installation"
  Refresh-Path
  $python311 = Find-Python311
}
if (-not $python311) {
  throw "Python 3.11 was installed or reported by winget, but its executable could not be located. Close this window, reopen PowerShell, and run INSTALL LOCAL GROKBOT.bat again. If it still fails, install Python 3.11 from python.org and retry."
}
Write-Host "Using Python 3.11 at $python311"
if (-not (Test-Path ".venv-whisper\Scripts\python.exe")) {
  Write-Host "Creating the private offline-dictation environment..."
  & $python311 -m venv .venv-whisper
  Assert-NativeSuccess "Whisper virtual environment"
}
$whisperPython = Join-Path $PWD ".venv-whisper\Scripts\python.exe"
Write-Host "Installing offline Whisper speech recognition..."
& $whisperPython -m pip install --disable-pip-version-check --upgrade "faster-whisper==1.2.1" "av<19"
Assert-NativeSuccess "Offline Whisper installation"
Write-Host "Downloading the multilingual Whisper base model for offline dictation..."
# Hugging Face downloads can be interrupted on slower or filtered connections.
# Give metadata and file transfers more time, and retry while preserving the partial HF cache.
$env:HF_HUB_ETAG_TIMEOUT = "30"
$env:HF_HUB_DOWNLOAD_TIMEOUT = "180"
$whisperReady = $false
$whisperDelays = @(5, 10, 20, 30, 45)
for ($attempt = 0; $attempt -le $whisperDelays.Count; $attempt++) {
  if ($attempt -gt 0) {
    $delay = $whisperDelays[$attempt - 1]
    Write-Host "Whisper model download retry $attempt/$($whisperDelays.Count) in $delay seconds..."
    Start-Sleep -Seconds $delay
  }
  & $whisperPython "scripts\local-whisper.py" --warmup
  if ($LASTEXITCODE -eq 0) { $whisperReady = $true; break }
  Write-Warning "Whisper model download attempt $($attempt + 1) failed. The next attempt will reuse any cached download data."
}
if (-not $whisperReady) {
  throw "Whisper model download failed after $($whisperDelays.Count + 1) attempts. Check that huggingface.co is reachable, then rerun INSTALL LOCAL GROKBOT.bat. Existing downloaded model files will be reused."
}

if ($configuredProvider -eq "ollama") {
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
  Write-Host "Ollama CLI found: $ollamaVersionText" -ForegroundColor Green
}

# Preserve existing settings; validate local-only requirements instead of silently rewriting .env.
if (Test-Path ".env") {
  $existing = Get-Content ".env" -Raw
  $provider = Get-EnvSetting $existing "MODEL_PROVIDER"
  if ([string]::IsNullOrWhiteSpace($provider)) { throw "MODEL_PROVIDER is empty in .env. Set it to your selected provider and retry." }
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
  $configuredProvider = "ollama"
}

if ($configuredProvider -eq "ollama") {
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
} else {
  Write-Host "Using configured cloud provider '$configuredProvider'; skipping Ollama installation, startup, and model download."
}
Write-Host "Installing project dependencies with npm 11 (the approved prebuilt SQLite binary is used; no C++ build tools are needed)..."
npx --yes npm@11 --version
Assert-NativeSuccess "npm 11 bootstrap"

# Windows can temporarily lock native .node files (commonly by Defender/indexing or
# a leftover Node process). Retry npm ci rather than failing the entire first-run setup.
$dependenciesReady = $false
$dependencyDelays = @(5, 12, 25)
for ($attempt = 0; $attempt -le $dependencyDelays.Count; $attempt++) {
  if ($attempt -gt 0) {
    $delay = $dependencyDelays[$attempt - 1]
    Write-Warning "Dependency installation was blocked. Retrying in $delay seconds (attempt $($attempt + 1)/$($dependencyDelays.Count + 1))..."
    Start-Sleep -Seconds $delay
  }
  npx --yes npm@11 ci --no-audit --no-fund
  if ($LASTEXITCODE -eq 0) { $dependenciesReady = $true; break }
  Write-Warning "npm ci failed with exit code $LASTEXITCODE."
}
if (-not $dependenciesReady) {
  throw "Dependency installation is being blocked by Windows (often a locked native SQLite file or antivirus scan). Close any running Local Grokbot/Node processes, wait for Windows Security to finish scanning this folder, then run INSTALL LOCAL GROKBOT.bat again. npm will reuse its download cache."
}
Write-Host "Building the app..."
npm run build
Assert-NativeSuccess "App build"

Write-Host ""
Write-Host "Installing the Bot-owned Linux desktop runtime..."
& (Join-Path $PSScriptRoot "setup-bot-pcs.ps1")
if ($LASTEXITCODE -ne 0) { throw "Bot desktop installation failed." }

Write-Host "Setup complete. Double-click START LOCAL GROKBOT.bat to launch the app." -ForegroundColor Green
Write-Host "The app opens at http://localhost:8787."
Write-Host "Each Bot now receives a persistent Linux desktop session, private home directory, Chromium browser, and watch/take-control screen."
