param(
  [string]$VmName = "LocalGrokbot-BotHost",
  [string]$VmRoot = "$env:LOCALAPPDATA\LocalGrokbot\vmware",
  [int]$MemoryMB = 4096,
  [int]$CpuCount = 2,
  [int]$DiskGB = 40
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Find-VmwareTool([string]$Name, [string[]]$Candidates) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($candidate in $Candidates) { if (Test-Path $candidate -PathType Leaf) { return $candidate } }
  return $null
}

$vmrun = Find-VmwareTool "vmrun.exe" @(
  "$env:ProgramFiles\VMware\VMware Workstation\vmrun.exe",
  "$env:ProgramFiles(x86)\VMware\VMware Workstation\vmrun.exe"
)
$diskTool = Find-VmwareTool "vmware-vdiskmanager.exe" @(
  "$env:ProgramFiles\VMware\VMware Workstation\vmware-vdiskmanager.exe",
  "$env:ProgramFiles(x86)\VMware\VMware Workstation\vmware-vdiskmanager.exe"
)
$gui = Find-VmwareTool "vmware.exe" @(
  "$env:ProgramFiles\VMware\VMware Workstation\vmware.exe",
  "$env:ProgramFiles(x86)\VMware\VMware Workstation\vmware.exe"
)
if (-not $vmrun -or -not $diskTool -or -not $gui) {
  throw "VMware Workstation Pro was not found. Install it first, then rerun this script. No VM or existing data was changed."
}
if ($MemoryMB -lt 3072 -or $MemoryMB -gt 8192) { throw "MemoryMB must be between 3072 and 8192 for this shared Bot host." }
if ($CpuCount -lt 2 -or $CpuCount -gt 4) { throw "CpuCount must be between 2 and 4." }
if ($DiskGB -lt 30 -or $DiskGB -gt 120) { throw "DiskGB must be between 30 and 120." }

New-Item -ItemType Directory -Force -Path $VmRoot | Out-Null
$vmx = Join-Path $VmRoot "$VmName.vmx"
$vmdk = Join-Path $VmRoot "$VmName.vmdk"
$iso = Join-Path $VmRoot "debian-13.8.0-amd64-netinst.iso"
if (Test-Path $vmx) {
  Write-Host "VM already exists: $vmx" -ForegroundColor Green
  Start-Process -FilePath $gui -ArgumentList @($vmx)
  exit 0
}
if (-not (Test-Path $iso)) {
  $isoUrl = "https://cloudfront.debian.net/debian-cd/current/amd64/iso-cd/debian-13.8.0-amd64-netinst.iso"
  Write-Host "Downloading the official Debian stable installer (about 760 MB)..."
  Invoke-WebRequest -Uri $isoUrl -OutFile $iso
}
Write-Host "Creating a $DiskGB GB virtual disk..."
& $diskTool -c -s "$($DiskGB)GB" -a lsilogic -t 1 $vmdk
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $vmdk)) { throw "VMware virtual disk creation failed (exit $LASTEXITCODE)." }

$vmxText = @"
.encoding = "UTF-8"
config.version = "8"
virtualHW.version = "19"
displayName = "$VmName"
guestOS = "debian12-64"
memsize = "$MemoryMB"
numvcpus = "$CpuCount"
cpuid.coresPerSocket = "1"
firmware = "efi"
uefi.secureBoot.enabled = "TRUE"
nvram = "$VmName.nvram"
mks.enable3d = "FALSE"
svga.vramSize = "134217728"
ethernet0.present = "TRUE"
ethernet0.connectionType = "nat"
ethernet0.virtualDev = "vmxnet3"
ethernet0.startConnected = "TRUE"
scsi0.present = "TRUE"
scsi0.virtualDev = "lsilogic"
scsi0:0.present = "TRUE"
scsi0:0.fileName = "$VmName.vmdk"
sata0.present = "TRUE"
sata0:1.present = "TRUE"
sata0:1.deviceType = "cdrom-image"
sata0:1.fileName = "$iso"
sata0:1.startConnected = "TRUE"
usb.present = "TRUE"
sound.present = "FALSE"
tools.syncTime = "TRUE"
"@
Set-Content -Path $vmx -Value $vmxText -Encoding UTF8
Write-Host ""
Write-Host "Created the shared Bot-host VM:" -ForegroundColor Green
Write-Host $vmx
Write-Host "Starting the Debian installer. Choose a standard system install; create a normal user named botadmin and remember its password."
Write-Host "Do not install a desktop environment yet; Grokbot will provision the lightweight XFCE/browser/VNC packages after the VM runtime integration is enabled."
Start-Process -FilePath $gui -ArgumentList @($vmx)
