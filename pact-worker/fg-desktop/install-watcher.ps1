# One-time install of the dashboard-controlled PACT robot watcher (owner 2026-12-10: "give me a single
# PowerShell line to paste once on the Lightsail box through RDP ... after that, all updates should come
# from the dashboard Update robot button"; later: "a separate Windows user and robot for each module").
# Run in PowerShell on the box, signed in as the Windows user of that module (its PACT open). Safe to run again.
#   FG (default):                 powershell -ExecutionPolicy Bypass -File install-watcher.ps1
#   Secondary Packing / MR / WIP: powershell -ExecutionPolicy Bypass -File install-watcher.ps1 sp   (or mr, wip)
#   wip (2026-12-11, WIP-ROBOT-PLAN.md): installs with NO arm file and posts nothing until
#   wip_robot_settings.poster = 'aws' AND C:\pact-wip\ARM_WIP_DESKTOP exist (the office robot posts meanwhile).
# Folder: C:\pact-fg for FG, C:\pact-<module> for the others. Task: "PACT FG desktop watcher" for FG,
# "PACT <MODULE> desktop watcher" for the others, run as this Windows user at sign-in and every 10 min.
# It uses the robot's own updater (robot_admin.py): download from GitHub, run the robot tests, back up,
# install, check; any failure keeps the old code and the old watcher running.
param([string]$Module = '')
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$py = 'C:\Program Files\Python312\python.exe'
if (-not $Module) {
  $Module = 'fg'
  if (Test-Path C:\pact-fg\module.txt) { $Module = (Get-Content C:\pact-fg\module.txt -Raw).Trim().ToLower() }
}
$Module = $Module.ToLower()
if ($Module -notin @('fg', 'sp', 'mr', 'wip')) { Write-Host "Unknown module '$Module' (use fg, sp, mr or wip)" -ForegroundColor Red; return }
$dir = "C:\pact-$Module"
$task = if ($Module -eq 'fg') { 'PACT FG desktop watcher' } else { "PACT $($Module.ToUpper()) desktop watcher" }
New-Item -ItemType Directory -Force $dir | Out-Null
Set-Location $dir
Set-Content module.txt $Module
if (-not (Test-Path .env.local) -and (Test-Path C:\pact-fg\.env.local)) {
  Copy-Item C:\pact-fg\.env.local .env.local   # the dashboard connection; not shown
}
if (-not (Test-Path jobs_sync.py) -and (Test-Path C:\pact-fg\jobs_sync.py)) {
  Copy-Item C:\pact-fg\jobs_sync.py jobs_sync.py   # dashboard queue helper the watcher uses
}
if (-not (Test-Path .env.local)) { Write-Host "NOT installed: $dir\.env.local is missing (copy it from the FG folder)." -ForegroundColor Red; return }
$branch = 'feat/wip-daily-entry'
if (Test-Path update-branch.txt) { $branch = (Get-Content update-branch.txt -Raw).Trim() }
Write-Host "Module $Module, folder $dir, Windows user $env:USERNAME"
Write-Host "1/3 getting the updater from GitHub ($branch)..."
Invoke-WebRequest "https://raw.githubusercontent.com/Nutriobox/Sukhna-Foods-Operations-Dashboard/$branch/pact-worker/fg-desktop/robot_admin.py" -UseBasicParsing -OutFile robot_admin.py
Write-Host "2/3 downloading, testing and installing the robot (a few minutes)..."
& $py -c "import robot_admin as RA; print(RA.do_update(r'$py', print))" *> install-watcher.txt
Get-Content install-watcher.txt -Tail 6
$v = Get-Content VERSION.json -Raw -ErrorAction SilentlyContinue
$ok = $v -and ((& $py fg_watch.py --check 2>$null) -match '"ok": true')
if (-not $v -or -not $ok) { Write-Host 'NOT installed: the old watcher keeps running. Send the lines above to Claude.' -ForegroundColor Red; return }
schtasks /query /tn "$task" *> $null
if ($LASTEXITCODE -ne 0) {
  # this Windows user only, at its sign-in and every 10 minutes (a second copy exits by itself)
  $act = New-ScheduledTaskAction -Execute $py -Argument "`"$dir\fg_watch.py`"" -WorkingDirectory $dir
  $t1 = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $t2 = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 10)
  $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0 -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $task -Action $act -Trigger $t1, $t2 -Settings $set -User "$env:USERDOMAIN\$env:USERNAME" -RunLevel Limited | Out-Null
  Write-Host "task '$task' created for $env:USERNAME"
}
Write-Host "3/3 restarting the watcher ($v)..."
# only this module's watcher (its folder), never another module's
Get-CimInstance Win32_Process -Filter "Name like 'python%'" | Where-Object {
  $_.CommandLine -like '*fg_watch.py*' -and ($_.CommandLine -like "*$dir\*" -or ($Module -eq 'fg' -and $_.CommandLine -notlike '*C:\pact-*'))
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep 3
schtasks /run /tn "$task" | Out-Null
Start-Sleep 15
Get-Content fg-watch.log -Tail 3
Write-Host "Done. The $Module robot bar on the dashboard should show Online within a minute." -ForegroundColor Green
