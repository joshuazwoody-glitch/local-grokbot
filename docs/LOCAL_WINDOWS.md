# Windows local mode

This branch adds a guided Windows setup for the original Orgo Teammates / Grokbot interface, using a local Ollama model instead of the paid xAI API.

## Quick install (no developer terminal commands)

1. Download the branch ZIP from [your local-grokbot fork](https://github.com/joshuazwoody-glitch/local-grokbot/archive/refs/heads/feature/local-windows-runtime.zip).
2. Extract the ZIP to a normal folder (do not run it from inside the ZIP preview).
3. Double-click **INSTALL LOCAL GROKBOT.bat**.
4. Wait for Node.js, Ollama, the Qwen model, dependencies, and the app build to finish.
5. Double-click **START LOCAL GROKBOT.bat** whenever you want to use it.
6. Double-click **STOP LOCAL GROKBOT.bat** to stop the local server.

The first setup needs internet to download software, dependencies, and the model. Windows may show normal installation or permission prompts. Only approve installations you are authorized to make; ask a parent or guardian if needed. Do not disable Windows security features.

## What works in this milestone

- The original web interface is served locally at http://localhost:8787.
- Ollama runs the Qwen 3 4B model locally through its OpenAI-compatible Responses API.
- The API server and SQLite data run on this PC.
- Local development sign-in is enabled only on loopback.
- xAI, Orgo, and Composio API keys are not required for local text chat.
- The setup checks for Node.js 22.22.3+ and Ollama 0.13.3+.
- Dependency installation uses npm 11's install-script policy. The reviewed esbuild scripts are allowed, while better-sqlite3's implicit source-build step is denied so its bundled native prebuild can be used without Visual Studio C++ Build Tools.
- The launcher checks that Ollama is responding and that the configured model is present, starts the app in the background, waits for the local health endpoint, then opens the browser.
- The launcher reuses an already-running local instance rather than starting a duplicate server.
- Server logs are written to `%LOCALAPPDATA%\LocalGrokbot\logs`.

## What is not local yet

This is not a complete offline clone yet. The original computer implementation still expects an Orgo Linux computer, so live desktop control, browser automation through the agent, and the noVNC viewer are unavailable in this local-only profile. Voice still uses xAI. Connected-app integrations still need Composio. Online search also needs internet access and an enabled provider.

The next engineering milestone is a local browser/desktop adapter, followed by local dictation, a proper signed Windows installer, and end-to-end tests. Do not treat the current batch files as a standalone installer package.

## Requirements

- Windows 10/11 (64-bit x64)
- Windows Package Manager (winget)
- Node.js 22.22.3 or newer
- Internet connection for first-time setup
- Several GB of free disk space for the Qwen model

## Manual troubleshooting

- If setup says Node.js is not on PATH, close and reopen Windows Terminal or restart Windows, then double-click the installer again.
- If Ollama fails to start, open Ollama from the Start menu, wait for it to finish starting, then double-click the installer again.
- If the model download fails, check your internet connection and run the installer again.
- If the app does not start, inspect `server-error.log` and `server.log` in `%LOCALAPPDATA%\LocalGrokbot\logs`.
- Keep the project folder in a location where your Windows account can write files.

## Security

- Keep `HOST=127.0.0.1`; do not expose this development server to your network.
- `DEV_LOGIN=1` is intended only for loopback development.
- Never upload or share your `.env` file; it contains your local session secret.
- The scripts do not disable Windows protections or request your API keys.
