$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Distro = 'Debian'
Write-Host ''
Write-Host 'Installing Bot-owned Linux desktops (WSL2 + XFCE + Chromium + TigerVNC)...' -ForegroundColor Cyan
$wslCommand = Get-Command wsl.exe -ErrorAction SilentlyContinue
if (-not $wslCommand) {
  throw 'WSL2 is required for Bot-owned desktops. Open PowerShell as Administrator and run: wsl --install --no-launch. Restart Windows if prompted, then rerun INSTALL LOCAL GROKBOT.bat.'
}
$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$wslStatusOutput = (& wsl.exe --status 2>&1 | Out-String)
$wslStatusExitCode = $LASTEXITCODE
$ErrorActionPreference = $previousErrorActionPreference
if ($wslStatusExitCode -ne 0 -or $wslStatusOutput -match 'Windows Subsystem for Linux is not installed') {
  throw 'WSL2 is not installed or not ready. Open PowerShell as Administrator and run: wsl --install --no-launch. Restart Windows if prompted, then rerun INSTALL LOCAL GROKBOT.bat.'
}
try { & wsl.exe --set-default-version 2 | Out-Null } catch { throw 'WSL2 could not be enabled. Enable CPU virtualization in BIOS/UEFI, install WSL with: wsl --install, restart Windows, and rerun setup.' }
$distros = @(& wsl.exe --list --quiet 2>$null | ForEach-Object { ($_ -replace "\x00", '').Trim() } | Where-Object { $_ })
if ($distros -notcontains $Distro) {
  Write-Host 'Installing the Debian WSL2 environment. This is a one-time download...'
  Write-Host 'Installing the Debian WSL2 environment. This is a one-time download...' -ForegroundColor Cyan
  $installOutput = ''
  $installExitCode = 1
  $downloadAttempts = @(
    @{ Label = 'Microsoft Store delivery'; Args = @('--install', '--distribution', $Distro, '--no-launch') },
    @{ Label = 'direct web download'; Args = @('--install', '--distribution', $Distro, '--no-launch', '--web-download') },
    @{ Label = 'direct web download retry'; Args = @('--install', '--distribution', $Distro, '--no-launch', '--web-download') }
  )
  foreach ($attempt in $downloadAttempts) {
    Write-Host "Trying Debian installation using $($attempt.Label)..."
    $ErrorActionPreference = 'Continue'
    $wslArgs = $attempt.Args
    $installOutput = (& wsl.exe @wslArgs 2>&1 | Out-String)
    $installExitCode = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($installExitCode -eq 0) { break }
    Write-Warning "Debian download attempt failed (exit code $installExitCode)."
    if ($installOutput) { Write-Host $installOutput }
    Start-Sleep -Seconds 4
    $distros = @(& wsl.exe --list --quiet 2>$null | ForEach-Object { ($_ -replace "\x00", '').Trim() } | Where-Object { $_ })
    if ($distros -contains $Distro) { $installExitCode = 0; break }
  }
  if ($installExitCode -ne 0) {
    throw "Windows could not download Debian after trying the Store and direct web-download methods. This is a network connection reset, not a Grokbot error. Check VPN/proxy/firewall or try another network, then rerun the installer. Last WSL output: $installOutput"
  }
  if ($installOutput -match 'Changes will not be effective until the system is rebooted|restart.*required|reboot.*required') {
    Write-Host ''
    Write-Host 'Windows needs one more restart to finish registering Debian in WSL2.' -ForegroundColor Yellow
    Write-Host 'Restart your PC, then run INSTALL LOCAL GROKBOT.bat again. Setup will resume.'
    exit 3010
  }
  Start-Sleep -Seconds 3
  $distros = @(& wsl.exe --list --quiet 2>$null | ForEach-Object { ($_ -replace "\x00", '').Trim() } | Where-Object { $_ })
  if ($distros -notcontains $Distro) {
    Write-Host 'Debian has been downloaded. Opening its first-run setup so Windows can register it...'
    $debianApp = Get-Command 'debian.exe' -ErrorAction SilentlyContinue
    if ($debianApp) { Start-Process -FilePath $debianApp.Source }
    Write-Host 'If Debian asks you to create a Linux username and password, complete that one-time setup, close its window, then rerun INSTALL LOCAL GROKBOT.bat.'
    exit 3010
  }
}
Write-Host 'Checking the Debian WSL version...'
$verboseDistroOutput = (& wsl.exe --list --verbose 2>&1 | Out-String) -replace "\x00", ''
if ($LASTEXITCODE -ne 0) {
  throw "Could not query WSL distributions. Run 'wsl --update' in Administrator PowerShell, restart Windows, and retry. WSL output: $verboseDistroOutput"
}
$distroVersion = $null
foreach ($line in ($verboseDistroOutput -split "\r?\n")) {
  if ($line -match "^\s*\*?\s*$([regex]::Escape($Distro))\s+\S+\s+([12])\s*$") {
    $distroVersion = [int]$Matches[1]
    break
  }
}
if ($null -eq $distroVersion) {
  throw "Debian is installed but its WSL version could not be determined. Run 'wsl --list --verbose' and check that Debian appears, then retry. WSL output: $verboseDistroOutput"
}
if ($distroVersion -eq 2) {
  Write-Host 'Debian is already running as WSL2. Skipping conversion.' -ForegroundColor Green
} else {
  Write-Host 'Converting Debian from WSL1 to WSL2...'
  $ErrorActionPreference = 'Continue'
  $conversionOutput = (& wsl.exe --set-version $Distro 2 2>&1 | Out-String)
  $conversionExitCode = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($conversionExitCode -ne 0) {
    throw "Could not convert Debian to WSL2. Update WSL with 'wsl --update', ensure CPU virtualization and the Windows Virtual Machine Platform feature are enabled, restart Windows, and retry. WSL output: $conversionOutput"
  }
}
$linuxSetup = @'
set -e
export DEBIAN_FRONTEND=noninteractive
if ! command -v tigervncserver >/dev/null || ! command -v tigervncpasswd >/dev/null || ! command -v websockify >/dev/null || ! command -v startxfce4 >/dev/null || ! command -v chromium >/dev/null || ! command -v xdotool >/dev/null || ! command -v scrot >/dev/null; then
  apt-get update
  apt-get install -y --no-install-recommends xfce4 xfce4-terminal thunar dbus-x11 tigervnc-standalone-server tigervnc-common tigervnc-tools websockify chromium procps iproute2 xdotool scrot ca-certificates fonts-liberation
fi
install -d -m 755 /etc
before_config="$(sha256sum /etc/wsl.conf 2>/dev/null | cut -d ' ' -f1 || true)"
python3 - <<'PY'
import configparser
from pathlib import Path
path = Path('/etc/wsl.conf')
config = configparser.ConfigParser()
config.optionxform = str
config.read(path)
for section in ('automount', 'interop'):
    if not config.has_section(section):
        config.add_section(section)
config.set('automount', 'enabled', 'false')
config.set('interop', 'enabled', 'false')
config.set('interop', 'appendWindowsPath', 'false')
with path.open('w', encoding='utf-8') as handle:
    config.write(handle)
PY
after_config="$(sha256sum /etc/wsl.conf | cut -d ' ' -f1)"
if [ "$before_config" != "$after_config" ]; then
  echo LOCAL_GROKBOT_WSL_CONFIG_CHANGED
fi
command -v tigervncserver
command -v tigervncpasswd
command -v websockify
command -v startxfce4
command -v chromium
command -v xdotool
command -v scrot
'@
Write-Host 'Installing the Linux desktop, browser, and private screen relay. This may take several minutes on first setup...'
$setupLog = Join-Path $env:TEMP 'local-grokbot-wsl-setup.log'
& wsl.exe -d $Distro -u root -- bash -lc $linuxSetup | Tee-Object -FilePath $setupLog
if ($LASTEXITCODE -ne 0) { throw 'Linux desktop installation failed. Check the WSL output above, then rerun INSTALL LOCAL GROKBOT.bat.' }
$setupOutput = Get-Content $setupLog -Raw
if ($setupOutput -match 'LOCAL_GROKBOT_WSL_CONFIG_CHANGED') {
  Write-Host 'Applying the WSL security settings by restarting the Debian distro...'
  & wsl.exe --terminate $Distro 2>$null | Out-Null
}
$projectRoot = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $projectRoot '.env'
if (Test-Path $envPath) {
  $envLines = @((Get-Content $envPath -Raw) -split "\r?\n")
  $hasEnabled = $false
  $hasDistro = $false
  for ($i = 0; $i -lt $envLines.Count; $i++) {
    if ($envLines[$i] -match '^LOCAL_DESKTOP_ENABLED=') { $envLines[$i] = 'LOCAL_DESKTOP_ENABLED=1'; $hasEnabled = $true }
    if ($envLines[$i] -match '^LOCAL_DESKTOP_DISTRO=') { $envLines[$i] = 'LOCAL_DESKTOP_DISTRO=Debian'; $hasDistro = $true }
  }
  if (-not $hasEnabled) { $envLines += 'LOCAL_DESKTOP_ENABLED=1' }
  if (-not $hasDistro) { $envLines += 'LOCAL_DESKTOP_DISTRO=Debian' }
  $envText = [string]::Join([Environment]::NewLine, $envLines)
  [System.IO.File]::WriteAllText($envPath, $envText, [System.Text.UTF8Encoding]::new($false))
} else { throw 'The .env file is missing. Run the main Windows installer first.' }
Write-Host 'Bot-owned desktop runtime installed. Each Bot will receive its own Linux account, desktop session, and persistent home directory.' -ForegroundColor Green