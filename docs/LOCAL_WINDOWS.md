# Windows local mode

This branch adds a guided Windows setup for the original Orgo Teammates / Grokbot interface, using a local Ollama model instead of the paid xAI API.

## Quick install (no developer terminal commands)

1. Download the branch ZIP from [your local-grokbot fork](https://github.com/joshuazwoody-glitch/local-grokbot/archive/refs/heads/feature/local-windows-runtime.zip).
2. Extract the ZIP to a normal folder (do not run it from inside the ZIP preview).
3. Double-click **INSTALL LOCAL GROKBOT.bat**.
4. Wait for Node.js, Ollama, Google Chrome, Python, the configured Ollama and Whisper models, dependencies, and the app build. Setup also installs Debian in WSL2 with XFCE, Chromium, TigerVNC and desktop-control tools. The first run downloads several gigabytes and can take a while.
5. Double-click **START LOCAL GROKBOT.bat** whenever you want to use it.
6. Double-click **STOP LOCAL GROKBOT.bat** to stop the local server.

The first setup needs internet to download software, dependencies, and models. Once installed, local chat and composer dictation run on this PC without sending prompts or audio to xAI. Windows may show normal installation or permission prompts. Only approve installations you are authorized to make; ask a parent or guardian if needed. Do not disable Windows security features.

## What works in this milestone

- The original web interface is served locally at http://localhost:8787.
- Ollama runs the Qwen 3 4B model locally through its OpenAI-compatible Responses API.
- Composer microphone dictation records in the browser and transcribes with the local Whisper base model using faster-whisper on the PC.
- The Whisper model is multilingual and uses CPU int8 mode; no xAI speech-to-text key is required.
- The API server and SQLite data run on this PC.
- Local development sign-in is enabled only on loopback.
- xAI, Orgo, and Composio API keys are not required for local text chat or composer dictation.
- The setup checks for Node.js 22.22.3+ and Ollama 0.13.3+.
- Dependency installation uses npm 11's install-script policy. The reviewed esbuild scripts are allowed, while better-sqlite3's implicit source-build step is denied so its bundled native prebuild can be used without Visual Studio C++ Build Tools.
- The launcher checks that Ollama is responding and that the configured model is present, starts the app in the background, waits for the local health endpoint, then opens the browser.
- Every Bot gets its own persistent Linux desktop session in WSL2: a separate Linux account and home folder, XFCE desktop, Chromium profile, Downloads/Documents/Desktop folders, and its own screen/remote-control port.
- The Computer viewer streams the actual Linux desktop through an authenticated noVNC relay. Watch mode is view-only; Take control enables your mouse and keyboard.
- Bots can use their own PC too: screenshot, click, type, key presses, scrolling, dragging, opening Chromium, and running approved terminal commands as their own unprivileged Linux account (no sudo). Mutating Bot actions still use the existing approval policy.
- A built-in `web_search` tool queries DuckDuckGo's public HTML search endpoint and returns up to eight linked results; this needs an internet connection but no paid search API key.
- Bots can navigate to HTTP/HTTPS sites, inspect page text, and capture screenshots through the local Chrome DevTools connection.
- Browser navigation, opening Chrome, clicks, and text entry pause for user approval before they run; no browser actions are silently approved by default.
- The Bot can save approved deliverables (such as Markdown, text, CSV, or code files) locally under `%LOCALAPPDATA%\LocalGrokbot\files\<bot-id>`. Each file is limited to 2 MB; no Orgo computer or cloud Library is required.
- The launcher reuses an already-running local instance rather than starting a duplicate server.
- The Windows installer creates the Debian WSL2 distro and desktop packages once; Bot Linux users and their desktop/browser data are created lazily when each Bot first opens or uses its PC.
- If an existing `.env` is present, setup validates that it selects Ollama, keeps the server on loopback, uses local app/server URLs, and has a sufficiently long session secret; it refuses unsafe or incomplete configuration rather than silently overwriting it.
- The launcher supports the configured loopback host (`127.0.0.1`, `localhost`, or `::1`) when checking health and opening the app.
- Server logs are written to `%LOCALAPPDATA%\LocalGrokbot\logs`.

## Updating the Windows app

Open **Settings → General → App updates** and choose **Check for updates**. If GitHub has a newer commit on `feature/local-windows-runtime`, choose **Install update & restart**. The updater downloads that exact commit, backs up the current application code, replaces the app files, installs dependencies, builds the web and server apps, then starts the app again. The browser page reloads when the local health endpoint is available.

A short server restart is required; this is not a zero-downtime hot swap. The updater deliberately keeps `.env`, the `data` directory (SQLite conversations, Bots, memories, settings and connected-account records), the private Whisper environment, the WSL2 Debian distro (all Bot Linux accounts, desktops, Chromium profiles and home files), and the per-Bot Windows browser profiles/files under `%LOCALAPPDATA%\\LocalGrokbot`. It also runs the idempotent WSL2 desktop setup so the Bot PC runtime is installed or repaired during an in-app update. Before replacing code it stores a code backup under `%LOCALAPPDATA%\\LocalGrokbot\\updates`; the updater attempts to restore that code and the prior dependencies if installation or build fails. Review `%LOCALAPPDATA%\\LocalGrokbot\\logs\\update.log` if an update fails. Keep the app folder writable and do not close Windows while the update is running.

The updater currently supports the Windows local install and follows the public `feature/local-windows-runtime` branch. It requires internet access to reach GitHub. It does not update Ollama, Chrome, Python, or Windows itself.

## What is not local yet

Alarms and timers are software reminders, not guaranteed audible Windows alarms. They need the local server to be running; if Windows is asleep or the server is stopped, overdue reminders are delivered after the app starts again.

The Bot PCs are separate Linux user accounts and graphical sessions inside one Debian WSL2 distribution. Each Bot has a separate home directory, desktop session, Chromium profile and files. This is a practical lightweight workspace, not one full virtual machine per Bot: all Bot sessions share the WSL2 Linux kernel and distro, so it is not a strong security boundary against a compromised kernel or root-level process. Windows host drives and Windows executable interop are disabled inside the distro by setup. The Windows PC must be awake for local desktops to run.

Realtime voice calls and voice previews still use xAI and are disabled in local mode. Connected-app integrations still need Composio. Online search also needs internet access and an enabled provider.

The next engineering milestones are real Windows end-to-end testing of the WSL2 desktop relay and Bot automation, native Windows notifications and audible alarm support, stronger per-Bot VM isolation, a proper signed Windows installer, and end-to-end tests. See [the Grok Bot feature-parity audit](GROK_BOT_FEATURE_PARITY.md) for the full capability gap list. Do not treat the current batch files as a standalone installer package.

## Requirements

- Windows 10/11 (64-bit x64) with hardware virtualization enabled and WSL2 support
- Windows Package Manager (winget)
- Google Chrome (installed by setup)
- Node.js 22.22.3 or newer
- Python 3.11 (installed by the setup script)
- Internet connection for first-time setup
- Several GB of free disk space for the Qwen and Whisper models

## Manual troubleshooting

- If setup says Node.js is not on PATH, close and reopen Windows Terminal or restart Windows, then double-click the installer again.
- If Python setup fails, install Python 3.11 and ensure the Python Launcher (`py`) is available, then rerun setup.
- If WSL2 setup fails, run `wsl --update`, ensure CPU virtualization is enabled, restart Windows if requested, then rerun the installer. The first Debian desktop install downloads several hundred MB of Linux packages.
- If Ollama fails to start, open Ollama from the Start menu, wait for it to finish starting, then double-click the installer again.
- If either model download fails, check your internet connection and run the installer again.
- If dictation fails, rerun **INSTALL LOCAL GROKBOT.bat** so the private Whisper environment and model can be repaired.
- If the app does not start, inspect `server-error.log` and `server.log` in `%LOCALAPPDATA%\LocalGrokbot\logs`.
- Keep the project folder in a location where your Windows account can write files.

## Security

- Keep `HOST=127.0.0.1`; do not expose this development server to your network.
- `DEV_LOGIN=1` is intended only for loopback development.
- Never upload or share your `.env` file; it contains your local session secret.
- Dictation audio is sent only to the local server and processed with the downloaded local Whisper model in local mode.
- The scripts do not disable Windows protections or request your API keys.
