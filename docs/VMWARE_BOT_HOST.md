# VMware Bot-host VM bootstrap

This is the first stage of the optional VMware desktop backend. It creates one shared Debian VM (not one full VM per Bot), with separate Linux accounts and desktop sessions planned for each Bot. WSL2 remains the working fallback until the VMware guest command and screen relay are integrated and tested.

## Requirements

- VMware Workstation Pro installed on Windows.
- At least 16 GB host RAM recommended for the current local app plus a 4 GB guest.
- Internet access for the official Debian netinst image.

## Create the VM

Run from the project folder in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\create-vmware-bot-host.ps1
```

The script checks for VMware's command-line tools before changing anything, creates a 4 GB RAM / 2 vCPU / 40 GB virtual machine by default, downloads Debian 13.8 netinst from the official Debian mirror, and opens the installer. The VM files live under `%LOCALAPPDATA%\LocalGrokbot\vmware`. You can override memory, CPU count, disk size, VM name, and storage folder with script parameters.

During Debian installation, use NAT networking, create a normal account named `botadmin`, and remember its password. Keep the VM private; do not expose VNC or SSH ports to the public internet. The guest must be installed before Grokbot can manage it.

## Important status

This script only creates and boots the VM installer. It does **not** yet switch the app's Bot desktop commands or VNC relay to VMware. The current app still uses the WSL2 backend. The next integration stage must securely configure guest access, provision per-Bot unprivileged accounts and persistent Chromium profiles, forward only loopback screen ports, and pass screenshot/control smoke tests before VMware can be selected as the default. Do not delete the WSL2 Debian distro while that work is underway.

## Resource defaults

The default guest allocation is 4096 MB RAM, 2 virtual CPUs, and a dynamically allocated 40 GB disk. Since model inference can run through the Gemini API, the VM does not need to host a local LLM. API usage may be subject to provider quotas or charges.
