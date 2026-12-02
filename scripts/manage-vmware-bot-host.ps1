[CmdletBinding()]
param(
  [ValidateSet('Status','Start','Stop','Restart','Snapshot')]
  [string]$Action = 'Status',
  [string]$VmName = 'LocalGrokbot-BotHost',
  [string]$VmRoot = "$env:LOCALAPPDATA\LocalGrokbot\vmware",
  [string]$SnapshotName = ''
)
$ErrorActionPreference = 'Stop'

function Find-Vmrun {
  $command = Get-Command 'vmrun.exe' -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  $candidates = @(
    "$env:ProgramFiles\VMware\VMware Workstation\vmrun.exe",
    "$env:ProgramFiles(x86)\VMware\VMware Workstation\vmrun.exe"
  )
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
  }
  throw 'VMware vmrun.exe was not found. Install VMware Workstation Pro first.'
}

$vmrun = Find-Vmrun
$root = [IO.Path]::GetFullPath($VmRoot)
$vmx = [IO.Path]::GetFullPath((Join-Path $root "$VmName.vmx"))
if (-not $vmx.StartsWith($root.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'The VM path must remain inside the configured VMware storage folder.'
}
if (-not (Test-Path -LiteralPath $vmx -PathType Leaf)) {
  throw "VM configuration not found: $vmx. Create it with scripts/create-vmware-bot-host.ps1 first."
}

function Get-RunningVm {
  $output = & $vmrun -T ws list
  if ($LASTEXITCODE -ne 0) { throw "vmrun list failed (exit $LASTEXITCODE)." }
  return @($output | Select-Object -Skip 1 | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
}

function Wait-ForVm([bool]$ShouldRun, [int]$TimeoutSeconds = 60) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  do {
    $running = Get-RunningVm
    $found = $running -contains $vmx
    if ($found -eq $ShouldRun) { return }
    Start-Sleep -Seconds 2
  } while ((Get-Date) -lt $deadline)
  throw "Timed out waiting for VM state. Expected running=$ShouldRun."
}

$running = (Get-RunningVm) -contains $vmx
switch ($Action) {
  'Status' {
    if ($running) {
      Write-Host "VM is running: $VmName" -ForegroundColor Green
      & $vmrun -T ws getGuestIPAddress $vmx -wait
      if ($LASTEXITCODE -ne 0) { Write-Warning 'VM is running, but VMware Tools has not reported a guest IP yet.' }
    } else {
      Write-Host "VM is stopped: $VmName"
    }
  }
  'Start' {
    if ($running) { Write-Host "VM is already running: $VmName"; break }
    & $vmrun -T ws start $vmx nogui
    if ($LASTEXITCODE -ne 0) { throw "VM start failed (exit $LASTEXITCODE)." }
    Wait-ForVm $true
    Write-Host "VM started: $VmName" -ForegroundColor Green
  }
  'Stop' {
    if (-not $running) { Write-Host "VM is already stopped: $VmName"; break }
    & $vmrun -T ws stop $vmx soft
    if ($LASTEXITCODE -ne 0) { throw "Graceful VM shutdown failed (exit $LASTEXITCODE). The VM was not forcibly powered off." }
    Wait-ForVm $false
    Write-Host "VM shut down gracefully: $VmName" -ForegroundColor Green
  }
  'Restart' {
    if ($running) {
      & $vmrun -T ws stop $vmx soft
      if ($LASTEXITCODE -ne 0) { throw 'Graceful VM shutdown failed; restart aborted without forcing power off.' }
      Wait-ForVm $false
    }
    & $vmrun -T ws start $vmx nogui
    if ($LASTEXITCODE -ne 0) { throw "VM start failed (exit $LASTEXITCODE)." }
    Wait-ForVm $true
    Write-Host "VM restarted: $VmName" -ForegroundColor Green
  }
  'Snapshot' {
    if (-not $running) { throw 'Start the VM before creating a snapshot.' }
    if ([string]::IsNullOrWhiteSpace($SnapshotName)) { throw 'Provide -SnapshotName with a short descriptive name.' }
    if ($SnapshotName -notmatch '^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$') { throw 'SnapshotName may contain only letters, numbers, spaces, dots, underscores and hyphens (60 characters max).' }
    & $vmrun -T ws snapshot $vmx $SnapshotName
    if ($LASTEXITCODE -ne 0) { throw "Snapshot creation failed (exit $LASTEXITCODE)." }
    Write-Host "Snapshot created: $SnapshotName" -ForegroundColor Green
  }
}
