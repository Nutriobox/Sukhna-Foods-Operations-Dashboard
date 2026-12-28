# Sukhna usage report: installs the SERVER copy on the PACT server (pact-windows-ls).
# Run in PowerShell as Administrator, from the copied folder C:\SukhnaUsageReport\app:
#   powershell -ExecutionPolicy Bypass -File .\install-server.ps1
# What it does: npm install (Playwright only, no browser download: it uses Microsoft Edge), makes the state and
# secrets folders, writes the hidden starter and registers the Windows task "Sukhna Usage Report" (every 5 minutes
# and at sign-in, one copy at a time, restarts on failure). It does NOT touch PACT, the SukhnaWorker service, the
# biometric services or any Python script, and sending stays OFF until config.json says otherwise.
# Undo: Unregister-ScheduledTask -TaskName "Sukhna Usage Report" -Confirm:$false ; then delete C:\SukhnaUsageReport.
$ErrorActionPreference = 'Stop'
$root = 'C:\SukhnaUsageReport'; $app = Join-Path $root 'app'
if ((Resolve-Path $PSScriptRoot).Path -ne $app) { throw "Copy this folder to $app first (now in $PSScriptRoot)." }
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { foreach ($p in 'C:\node24\node.exe', 'C:\Program Files\nodejs\node.exe') { if (Test-Path $p) { $node = $p; break } } }
if (-not $node) { throw 'node.exe not found' }
$npm = Join-Path (Split-Path $node) 'npm.cmd'
Write-Host "node: $node  ($(& $node -v))"

New-Item -ItemType Directory -Force (Join-Path $root 'state'), (Join-Path $root 'secrets') | Out-Null
# secrets folder: Administrators and SYSTEM only
icacls (Join-Path $root 'secrets') /inheritance:r /grant:r 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' | Out-Null
if (-not (Test-Path (Join-Path $app 'config.json'))) { Copy-Item (Join-Path $app 'config.example.json') (Join-Path $app 'config.json') }

$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
Push-Location $app; try { & $npm install --omit=dev --no-audit --no-fund } finally { Pop-Location }
if (-not (Test-Path (Join-Path $app 'node_modules\playwright'))) { throw 'Playwright did not install' }

$vbs = Join-Path $root 'tick-hidden.vbs'
@"
On Error Resume Next
Set sh = CreateObject("WScript.Shell")
sh.Run """$node"" ""$app\run.js"" tick", 0, True
If Err.Number <> 0 Then
  Set fs = CreateObject("Scripting.FileSystemObject"): Set f = fs.OpenTextFile("$root\state\starter-error.txt", 8, True): f.WriteLine Now & " " & Err.Number & " " & Err.Description: f.Close
End If
WScript.Quit 0
"@ | Set-Content -Encoding ASCII $vbs

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B `"$vbs`""
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5)
$logon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
# Interactive: runs in the signed-in Administrator session (the PACT web login is remembered in that user's profile).
$who = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'Sukhna Usage Report' -Action $action -Trigger @($every, $logon) -Settings $set -Principal $who -Force | Out-Null
Write-Host 'Task "Sukhna Usage Report" registered (every 5 minutes + at sign-in).'
Write-Host 'Next: put the keys in C:\SukhnaUsageReport\secrets\report.env, then: node run.js status ; node pact-fetch.js login'
