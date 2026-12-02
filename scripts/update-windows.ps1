param(
  [Parameter(Mandatory=$true)][string]$ProjectRoot,
  [Parameter(Mandatory=$true)][int]$WaitForPid,
  [Parameter(Mandatory=$true)][string]$LatestCommit,
  [Parameter(Mandatory=$true)][string]$StatePath
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($LatestCommit -notmatch '^[a-f0-9]{40}$') { throw 'Invalid GitHub commit.' }
$ProjectRoot = [IO.Path]::GetFullPath($ProjectRoot)
$localRoot = Join-Path $env:LOCALAPPDATA 'LocalGrokbot'
$updateRoot = Join-Path $localRoot 'updates'
$logRoot = Join-Path $localRoot 'logs'
New-Item -ItemType Directory -Force -Path $updateRoot,$logRoot | Out-Null
$logFile = Join-Path $logRoot 'update.log'
Start-Transcript -Path $logFile -Append | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$work = Join-Path $updateRoot "stage-$stamp"
$backup = Join-Path $updateRoot "backup-$stamp"
$oldModules = Join-Path $updateRoot "node_modules-$stamp"
$moduleMoved = $false
$sourceChanged = $false
$excludeDirs = @('.git','node_modules','data','.venv-whisper','.cache','logs','backups','updates')
$excludeFiles = @('.env')
function Invoke-Robocopy([string]$Source,[string]$Destination,[switch]$Purge) {
  $copyArgs = @($Source,$Destination,'/E','/R:2','/W:1','/NFL','/NDL','/NP')
  if ($Purge) { $copyArgs += '/PURGE' }
  $copyArgs += '/XD'
  foreach ($dir in $excludeDirs) { $copyArgs += $dir }
  $copyArgs += '/XF'
  foreach ($file in $excludeFiles) { $copyArgs += $file }
  & robocopy.exe @copyArgs | Out-Null
  if ($LASTEXITCODE -gt 7) { throw "File copy failed (robocopy exit $LASTEXITCODE)." }
}
try {
  Write-Host 'Waiting for the Local Grokbot server to close safely...'
  for ($i=0; $i -lt 90; $i++) {
    if (-not (Get-Process -Id $WaitForPid -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Seconds 1
  }
  if (Get-Process -Id $WaitForPid -ErrorAction SilentlyContinue) { throw 'The app server did not stop. No files were replaced.' }
  Start-Sleep -Seconds 2

  $zip = Join-Path $work 'source.zip'
  $extract = Join-Path $work 'extract'
  New-Item -ItemType Directory -Force -Path $work,$extract,$backup | Out-Null
  $archiveUrl = "https://github.com/joshuazwoody-glitch/local-grokbot/archive/$LatestCommit.zip"
  Write-Host "Downloading GitHub commit $LatestCommit..."
  Invoke-WebRequest -Uri $archiveUrl -OutFile $zip -Headers @{ 'User-Agent'='LocalGrokbot-Updater' } -TimeoutSec 180
  Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force
  $source = Get-ChildItem -LiteralPath $extract -Directory | Select-Object -First 1
  if (-not $source -or -not (Test-Path (Join-Path $source.FullName 'package-lock.json')) -or -not (Test-Path (Join-Path $source.FullName 'server'))) {
    throw 'The downloaded GitHub archive did not contain a valid Local Grokbot project.'
  }

  Write-Host 'Backing up application code (user data and settings remain in place)...'
  Invoke-Robocopy -Source $ProjectRoot -Destination $backup
  if (Test-Path (Join-Path $ProjectRoot 'node_modules')) {
    Move-Item -LiteralPath (Join-Path $ProjectRoot 'node_modules') -Destination $oldModules
    $moduleMoved = $true
  }
  Write-Host 'Installing the new application files...'
  $sourceChanged = $true
  Invoke-Robocopy -Source $source.FullName -Destination $ProjectRoot

  Write-Host 'Installing dependencies...'
  Push-Location $ProjectRoot
  try {
    & npx --yes npm@11 ci
    if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed (exit $LASTEXITCODE)." }
    Write-Host 'Building the updated app...'
    & npm run build
    if ($LASTEXITCODE -ne 0) { throw "The updated app build failed (exit $LASTEXITCODE)." }
  } finally { Pop-Location }

  Write-Host 'Installing or updating the Bot-owned WSL2 desktop runtime...'
  & (Join-Path $ProjectRoot 'scripts/setup-bot-pcs.ps1')
  if ($LASTEXITCODE -ne 0) { throw 'Bot-owned desktop setup failed.' }

  Write-Host 'Update installed. Starting Local Grokbot again...'
  & (Join-Path $ProjectRoot 'scripts/start-windows.ps1') -NoOpen
  if ($LASTEXITCODE -ne 0) { throw 'The updated server did not restart successfully.' }
  # Record the installed commit only after the launcher has confirmed HTTP readiness.
  $stateDir = Split-Path -Parent $StatePath
  New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
  @{ commit=$LatestCommit; updatedAt=(Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json | Set-Content -Encoding utf8 $StatePath
  if ($moduleMoved -and (Test-Path $oldModules)) { Remove-Item -LiteralPath $oldModules -Recurse -Force; $moduleMoved = $false }
  Write-Host 'Update completed successfully.'
} catch {
  Write-Error $_
  if ($sourceChanged -and (Test-Path $backup)) {
    Write-Warning 'Restoring the previous application code...'
    try { Invoke-Robocopy -Source $backup -Destination $ProjectRoot -Purge } catch { Write-Error "Code restore failed: $_" }
  }
  if ($moduleMoved -and (Test-Path $oldModules)) {
    if (Test-Path (Join-Path $ProjectRoot 'node_modules')) { Remove-Item -LiteralPath (Join-Path $ProjectRoot 'node_modules') -Recurse -Force }
    Move-Item -LiteralPath $oldModules -Destination (Join-Path $ProjectRoot 'node_modules')
  }
  try { & (Join-Path $ProjectRoot 'scripts/start-windows.ps1') -NoOpen } catch { Write-Error "Could not restart previous version: $_" }
  throw
} finally {
  Stop-Transcript | Out-Null
}
