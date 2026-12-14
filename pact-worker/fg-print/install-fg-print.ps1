# Sukhna FG print program - installer for the print PC (owner 2026-12-12: office mini PC).
# Run in PowerShell on the mini PC:
#   powershell -ExecutionPolicy Bypass -File install-fg-print.ps1
# It installs Node.js and Python if missing (winget), puts the program in C:\pact-fg-print,
# makes the Python part for PACT's sticker PDF, adds the Windows startup shortcut, and opens
# .env.local in Notepad for YOU to paste the print key. It prints nothing and posts nothing.
$ErrorActionPreference = 'Stop'
$dir = 'C:\pact-fg-print'
$raw = 'https://raw.githubusercontent.com/Nutriobox/Sukhna-Foods-Operations-Dashboard/main/pact-worker/fg-print/'

function Have($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') }

Write-Host '1/6 Node.js' -ForegroundColor Cyan
if (-not (Have node)) { winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements; Refresh-Path }
node --version

Write-Host '2/6 Python' -ForegroundColor Cyan
$py = $null
foreach ($c in 'py','python') { if (Have $c) { try { & $c --version *> $null; if ($LASTEXITCODE -eq 0) { $py = $c; break } } catch {} } }
if (-not $py) { winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements; Refresh-Path; $py = 'py' }
& $py --version

Write-Host "3/6 Program files -> $dir" -ForegroundColor Cyan
New-Item -ItemType Directory -Force $dir, "$dir\logs" | Out-Null
foreach ($f in 'fg_print_agent.js','pdf2tspl.py','raw-print.ps1','run-fg-print.bat','README.txt') {
  Invoke-WebRequest -UseBasicParsing ($raw + $f) -OutFile (Join-Path $dir $f)
}
# the picture slip (same files as the WIP print program; without them the old text slip is printed)
foreach ($f in 'slip_picture.js','slip-picture.ps1') {
  Invoke-WebRequest -UseBasicParsing ($raw + '../wip-print/' + $f) -OutFile (Join-Path $dir $f)
}
# GitHub serves LF line ends; cmd.exe needs CRLF in a .bat (labels / goto)
$bat = Join-Path $dir 'run-fg-print.bat'
Set-Content -Encoding ascii $bat (Get-Content $bat)

Write-Host '4/6 Python part for PACT sticker PDFs (pypdfium2, pillow)' -ForegroundColor Cyan
if (-not (Test-Path "$dir\pyenv\Scripts\python.exe")) { & $py -m venv "$dir\pyenv" }
& "$dir\pyenv\Scripts\python.exe" -m pip install -q --upgrade pypdfium2 pillow

Write-Host '5/6 Start with Windows' -ForegroundColor Cyan
$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Sukhna FG print program.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = "$dir\run-fg-print.bat"; $s.WorkingDirectory = $dir; $s.WindowStyle = 7; $s.Save()
Write-Host "  $lnk"

Write-Host '6/6 Print key' -ForegroundColor Cyan
if (-not (Test-Path "$dir\.env.local")) { Set-Content -Encoding ascii "$dir\.env.local" 'FG_PRINT_AGENT_KEY=' }
Write-Host '  Notepad opens .env.local: paste the key after FG_PRINT_AGENT_KEY= (same text as in Vercel), save, close.'
Start-Process notepad "$dir\.env.local" -Wait

Write-Host ''
Write-Host 'Check (prints nothing):' -ForegroundColor Cyan
Push-Location $dir; node fg_print_agent.js --check; Pop-Location
Write-Host ''
Write-Host 'Next: test page   ->  cd C:\pact-fg-print ; node fg_print_agent.js --test-page'
Write-Host 'Then start it     ->  double-click C:\pact-fg-print\run-fg-print.bat (or restart the mini PC)'
