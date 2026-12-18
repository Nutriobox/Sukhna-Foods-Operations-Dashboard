# One-time install of "PACT FG autostart" on the AWS robot box (owner 2026-12-18). Run in PowerShell, signed in
# by RDP as the FG robot's Windows user (Administrator). Safe to run again. It does NOT run the start-up now and
# does not touch the robot, PACT or any password:
#   * downloads pact_autostart.py into C:\pact-autostart
#   * makes the scheduled task "PACT FG autostart": at this user's sign-in, start PACT and log it in from
#     Windows Credential Manager (target PACT-FG-robot), the robot paused until PACT is logged in.
# Undo: Unregister-ScheduledTask -TaskName 'PACT FG autostart' -Confirm:$false
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$py = 'C:\Program Files\Python312\python.exe'
$dir = 'C:\pact-autostart'
$branch = 'feat/pact-autostart'
New-Item -ItemType Directory -Force $dir | Out-Null
Invoke-WebRequest "https://raw.githubusercontent.com/Nutriobox/Sukhna-Foods-Operations-Dashboard/$branch/pact-worker/fg-desktop/pact_autostart.py" -UseBasicParsing -OutFile "$dir\pact_autostart.py"
& $py -c "import ast,sys; ast.parse(open(r'$dir\pact_autostart.py',encoding='utf-8').read()); import win32cred, pywinauto; print('script OK')"
$act = New-ScheduledTaskAction -Execute $py -Argument "`"$dir\pact_autostart.py`" --boot" -WorkingDirectory $dir
$trg = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'PACT FG autostart' -Action $act -Trigger $trg -Settings $set -User "$env:USERDOMAIN\$env:USERNAME" -RunLevel Highest -Force | Out-Null
Write-Host "Task 'PACT FG autostart' ready for $env:USERDOMAIN\$env:USERNAME (runs at sign-in). Nothing was started now." -ForegroundColor Green
if (cmdkey /list:PACT-FG-robot | Select-String 'PACT-FG-robot') { Write-Host 'PACT login found in Credential Manager.' -ForegroundColor Green }
else { Write-Host 'PACT login NOT stored yet: run the cmdkey step.' -ForegroundColor Yellow }
