# StarryNight - one-click local run for Windows
# Put this file in the "starrynight" folder (next to requirements.txt), then run in PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\run-windows.ps1
# First run installs everything (takes a while - torch is big). Later runs only add new packages, then start the servers.

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

function Need($cmd, $msg) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { Write-Host $msg -ForegroundColor Red; exit 1 }
}
function Check($what) {
  if ($LASTEXITCODE -ne 0) { Write-Host "$what failed (exit $LASTEXITCODE)" -ForegroundColor Red; exit 1 }
}

Need node "Node.js not found. Install Node 22 LTS from https://nodejs.org and reopen PowerShell."
Need py   "Python launcher not found. Install Python 3.11 from https://python.org (tick 'Add to PATH')."

# ---- Backend (Django) setup, once ----
$py = Join-Path $root ".venv\Scripts\python.exe"
if (-not (Test-Path $py)) {
  Write-Host "Creating Python 3.11 virtual env..." -ForegroundColor Cyan
  py -3.11 -m venv (Join-Path $root ".venv"); Check "Creating venv (is Python 3.11 installed?)"
  & $py -m pip install --upgrade pip; Check "pip upgrade"
}
# Every run: installs anything new in requirements.txt (quick when nothing changed).
& $py -m pip install -q -r (Join-Path $root "requirements.txt"); Check "pip install"

$env:CACHE_BACKEND = "locmem"
$env:WEBCAM_VIDEO_TASK_MODE = "thread"
Push-Location (Join-Path $root "backend")
& $py manage.py migrate; Check "Django migrate"
Pop-Location

# ---- Node packages, once ----
foreach ($d in "party", "web") {
  $dir = Join-Path $root $d
  if (-not (Test-Path (Join-Path $dir "node_modules"))) {
    Write-Host "npm install in $d..." -ForegroundColor Cyan
    Push-Location $dir; npm install; Check "npm install ($d)"; Pop-Location
  }
}

# ---- Start the three servers, each in its own window ----
$back  = Join-Path $root "backend"
$party = Join-Path $root "party"
$web   = Join-Path $root "web"
$common = @("-NoExit", "-ExecutionPolicy", "Bypass", "-Command")

Start-Process powershell -ArgumentList ($common + "`$host.UI.RawUI.WindowTitle='Django :8000'; `$env:CACHE_BACKEND='locmem'; `$env:WEBCAM_VIDEO_TASK_MODE='thread'; Set-Location '$back'; & '$py' manage.py runserver 127.0.0.1:8000")
Start-Process powershell -ArgumentList ($common + "`$host.UI.RawUI.WindowTitle='PartyKit :1999'; Set-Location '$party'; npm run dev")
Start-Process powershell -ArgumentList ($common + "`$host.UI.RawUI.WindowTitle='Next.js :3000'; Set-Location '$web'; npm run dev")

Write-Host "Starting... opening http://localhost:3000 in 20 seconds." -ForegroundColor Green
Start-Sleep -Seconds 20
Start-Process "http://localhost:3000"
