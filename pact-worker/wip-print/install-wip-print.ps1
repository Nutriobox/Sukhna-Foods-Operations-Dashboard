# Sukhna WIP print program - installer for the print PC (owner 2026-12-12: the office PC).
#   powershell -ExecutionPolicy Bypass -File install-wip-print.ps1 [-From <folder with the files>]
# Puts the program in C:\pact-wip-print and adds the Windows startup shortcut. Needs Node.js (already
# on the office PC). It prints nothing, posts nothing and never shows or copies the print key:
# the program reads FG_PRINT_AGENT_KEY from C:\pact-wip-print\.env.local or, when that is absent,
# from the FG print program's C:\pact-fg-print\.env.local.
param([string]$From = '')
$ErrorActionPreference = 'Stop'
$dir = 'C:\pact-wip-print'
$raw = 'https://raw.githubusercontent.com/Nutriobox/Sukhna-Foods-Operations-Dashboard/main/pact-worker/wip-print/'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js is not installed: install Node.js LTS first (winget install OpenJS.NodeJS.LTS)' }

Write-Host "1/3 Program files -> $dir" -ForegroundColor Cyan
New-Item -ItemType Directory -Force $dir, "$dir\logs" | Out-Null
foreach ($f in 'wip_print_agent.js','slip_picture.js','slip-picture.ps1','raw-print.ps1','run-wip-print.bat','README.txt') {
  if ($From) { Copy-Item -Force (Join-Path $From $f) (Join-Path $dir $f) }
  else { Invoke-WebRequest -UseBasicParsing ($raw + $f) -OutFile (Join-Path $dir $f) }
}
# cmd.exe needs CRLF in a .bat (labels / goto)
$bat = Join-Path $dir 'run-wip-print.bat'
Set-Content -Encoding ascii $bat (Get-Content $bat)

Write-Host '2/3 Start with Windows' -ForegroundColor Cyan
$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Sukhna WIP print program.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = $bat; $s.WorkingDirectory = $dir; $s.WindowStyle = 7; $s.Save()
Write-Host "  $lnk"

Write-Host '3/3 Check (prints nothing)' -ForegroundColor Cyan
if (-not ((Test-Path "$dir\.env.local") -or (Test-Path 'C:\pact-fg-print\.env.local'))) {
  Write-Host '  No print key file yet: put FG_PRINT_AGENT_KEY=<same text as in Vercel> in C:\pact-wip-print\.env.local' -ForegroundColor Yellow
} else { Push-Location $dir; node wip_print_agent.js --check; Pop-Location }
Write-Host ''
Write-Host 'Test page  ->  cd C:\pact-wip-print ; node wip_print_agent.js --test-page'
Write-Host 'Start it   ->  double-click C:\pact-wip-print\run-wip-print.bat (or restart the PC)'
