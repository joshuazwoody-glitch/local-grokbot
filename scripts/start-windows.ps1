$ErrorActionPreference = "Stop"
if (-not (Test-Path ".env")) { throw "No .env found. Run .\scripts\setup-windows.ps1 first." }
$envText = Get-Content ".env" -Raw
if ($envText -notmatch "(?m)^MODEL_PROVIDER=ollama\s*$") { throw "This launcher requires MODEL_PROVIDER=ollama in .env." }
if (-not (Get-Command "ollama" -ErrorAction SilentlyContinue)) { throw "Ollama is not installed. Run setup-windows.ps1 first." }
try { Invoke-RestMethod "http://127.0.0.1:11434/api/tags" -TimeoutSec 3 | Out-Null }
catch { Start-Process -FilePath "ollama" -ArgumentList "serve" -WindowStyle Hidden; Start-Sleep -Seconds 3 }
if (-not (Test-Path "node_modules")) { throw "Dependencies are missing. Run setup-windows.ps1 first." }
if (-not (Test-Path "server/dist/index.js")) { npm run build }
Write-Host "Starting local Grokbot at http://localhost:8787" -ForegroundColor Cyan
Start-Process "http://localhost:8787"
npm start
