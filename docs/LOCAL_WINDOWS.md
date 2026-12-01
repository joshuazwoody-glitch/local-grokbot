# Windows local mode

This branch adds a first local-model setup path while preserving the existing web interface.

## What works in this milestone

- Ollama is used through its OpenAI-compatible Responses API.
- The default model is qwen3:4b, downloaded to the machine.
- The API server and SQLite data run locally.
- Local development sign-in is enabled only on loopback.
- xAI, Orgo, and Composio keys are not required to start the local chat profile.

## What is not local yet

The existing computer implementation in server/src/computer.ts and server/src/orgo.ts still expects an Orgo computer. Browser/desktop automation, the live VNC desktop, and tasks that invoke computer tools are therefore not available in this milestone. Voice still uses xAI. Connected-app integrations are disabled without Composio. This is not yet a complete offline clone.

The next engineering milestone is a local computer adapter (isolated local runtime, browser, desktop/VNC bridge, and lifecycle management), followed by a Windows desktop installer and end-to-end tests.

## Requirements

- Windows 10/11
- Windows Package Manager (winget)
- Node.js 22 or newer
- Ollama for Windows
- Several GB of free disk space for the model

## Setup

From the repository root, open PowerShell and run the following commands:

    Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
    .\scripts\setup-windows.ps1

The script installs Node.js LTS and Ollama with winget if missing, creates a loopback-only .env without overwriting an existing non-local .env, downloads qwen3:4b, installs dependencies, and builds the app.

Then launch with:

    .\scripts\start-windows.ps1

Open http://localhost:8787.

The first setup needs internet to download software, dependencies, and the model. Once downloaded, local text chat inference runs on the machine; web search and online services still require internet. Model speed depends on available RAM, GPU, and Ollama hardware support.

## Security notes

- Keep HOST=127.0.0.1; do not expose this development server to your network.
- DEV_LOGIN=1 is safe only for loopback development and is ignored by the server on non-local hosts.
- Never commit .env or its session secret.
- The execution-policy command above changes policy for the current process only.
- Package installation may trigger Windows permission prompts. Only approve installations you are authorized to make.
