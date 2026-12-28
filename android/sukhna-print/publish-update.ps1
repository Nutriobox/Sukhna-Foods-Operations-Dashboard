# Makes the two files that publish a Sukhna Print version to every screen:
#   <Out>\apps\sukhna-print\SukhnaPrint-<version>.apk  and  <Out>\apps\sukhna-print\latest.json
# Put that "apps" folder into the dashboard's "public" folder on main and deploy: each screen's app (1.3.0 or newer)
# reads latest.json within 30 minutes and installs the new version when the screen is quiet.
# -Only <screen ids> : only these screens take it (one screen first). Leave out = every screen.
# This script only writes files into -Out. It does not commit, push or deploy anything.
param([Parameter(Mandatory=$true)][string]$Out, [string[]]$Only = @())
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$apk  = "$here\build\SukhnaPrintAndroid.apk"
if (-not (Test-Path $apk)) { throw 'build the app first (build.ps1)' }
$bt = (Get-ChildItem "$env:LOCALAPPDATA\Android\Sdk\build-tools" | Sort-Object Name | Select-Object -Last 1).FullName
$b  = (& "$bt\aapt2.exe" dump badging $apk | Select-String "^package:").Line
if ($b -notmatch "versionCode='(\d+)' versionName='([^']+)'") { throw 'version not read' }
$code = [int]$Matches[1]; $name = $Matches[2]
$dir = Join-Path $Out 'apps\sukhna-print'
New-Item -ItemType Directory -Force $dir | Out-Null
$file = "SukhnaPrint-$name.apk"
Copy-Item $apk (Join-Path $dir $file) -Force
$m = [ordered]@{ versionCode = $code; versionName = $name; apk = "/apps/sukhna-print/$file"
                 size = (Get-Item $apk).Length; sha256 = (Get-FileHash $apk -Algorithm SHA256).Hash.ToLower() }
if ($Only.Count) { $m.only = @($Only) }
[IO.File]::WriteAllText((Join-Path $dir 'latest.json'), ($m | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
"written: $dir\$file and latest.json (version $name, code $code" + $(if ($Only.Count) { ", only for $($Only -join ', ')" } else { ", every screen" }) + ")"
