# One-time install of the dashboard-controlled FG watcher on the Lightsail box (owner 2026-12-10:
# "give me a single PowerShell line to paste once on the Lightsail box through RDP ... after that, all
# updates should come from the dashboard Update robot button").
# Run in PowerShell on the box, signed in as the user that runs PACT. Safe to run again.
# It uses the robot's own updater (robot_admin.py): download from GitHub, run the robot tests, back up,
# install, check; any failure keeps the old code and the old watcher running.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
Set-Location C:\pact-fg
$py = 'C:\Program Files\Python312\python.exe'
$branch = 'feat/wip-daily-entry'
if (Test-Path update-branch.txt) { $branch = (Get-Content update-branch.txt -Raw).Trim() }
Write-Host "1/3 getting the updater from GitHub ($branch)..."
Invoke-WebRequest "https://raw.githubusercontent.com/Nutriobox/Sukhna-Foods-Operations-Dashboard/$branch/pact-worker/fg-desktop/robot_admin.py" -UseBasicParsing -OutFile robot_admin.py
Write-Host "2/3 downloading, testing and installing the robot (a few minutes)..."
& $py -c "import robot_admin as RA; print(RA.do_update(r'$py', print))" *> install-watcher.txt
Get-Content install-watcher.txt -Tail 6
$v = Get-Content VERSION.json -Raw -ErrorAction SilentlyContinue
$ok = $v -and ((& $py fg_watch.py --check 2>$null) -match '"ok": true')
if (-not $v -or -not $ok) { Write-Host 'NOT installed: the old watcher keeps running. Send the lines above to Claude.' -ForegroundColor Red; return }
Write-Host "3/3 restarting the watcher ($v)..."
Get-CimInstance Win32_Process -Filter "Name like 'python%'" | Where-Object { $_.CommandLine -like '*fg_watch.py*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep 3
schtasks /run /tn "PACT FG desktop watcher" | Out-Null
Start-Sleep 15
Get-Content fg-watch.log -Tail 3
Write-Host 'Done. Open the FG receipts page: the robot bar should show Online within a minute.' -ForegroundColor Green
