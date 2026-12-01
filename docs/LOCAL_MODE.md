# Local Windows mode

This fork is being adapted to run the original Orgo Teammates interface against a local Ollama model.

## Current milestone

- The agent uses Ollama's OpenAI-compatible, stateless Responses API at `http://127.0.0.1:11434/v1`.
- Conversation history remains in the app's local SQLite database.
- xAI-only web search and voice routes are disabled in local mode.
- Composio integrations are optional and are not loaded without a key.
- Orgo computer access is optional. Without an Orgo key, computer tools are hidden and the app tells the agent not to claim desktop access.
- The original React interface and app structure are retained.

**Important:** this is not yet a complete local computer-control build or a finished Windows installer. Local model chat is the first milestone. Local desktop/browser automation and a polished installer are still being developed.

## Requirements

- Windows 10/11, 64-bit
- Node.js 22 or newer
- Ollama for Windows
- Enough free disk space for the model download (the default Qwen3 4B model is several GB)

## Setup

1. Install Node.js 22+ and Ollama.
2. Open PowerShell in the repository folder.
3. Run `.scripts\setup-local.ps1`.
4. Run `.scripts\start-local.bat` or `npm start`.
5. Open `http://127.0.0.1:8787` if the browser does not open automatically.
6. Use the local development sign-in on localhost. Do not expose this server to your network; `DEV_LOGIN=1` is passwordless and intended only for loopback development.

The setup script creates a local `.env`, downloads the configured model, installs npm dependencies, and builds the app. It does not upload chats to xAI. Model downloads and ordinary website browsing still require internet access.

## Configuration

The generated `.env` uses:

- `MODEL_PROVIDER=ollama`
- `OLLAMA_BASE_URL=http://127.0.0.1:11434/v1`
- `OLLAMA_MODEL=qwen3:4b`
- `DEV_LOGIN=1`
- `HOST=127.0.0.1`

To use another locally installed model, change `OLLAMA_MODEL` to its exact Ollama model tag.

## Notes

Ollama implements a subset of the OpenAI API. The local Responses API supports stateless requests, streaming and function tools; it does not support stateful response IDs. The app therefore sends its stored conversation history on each request. See [Ollama's compatibility documentation](https://github.com/ollama/ollama/blob/main/docs/api/openai-compatibility.mdx).

The model runs on the PC, but the model's capability and speed depend heavily on system RAM, GPU memory, and supported acceleration. The default 4B model is a starting point for testing, not a promise of high-end reasoning or speed.
