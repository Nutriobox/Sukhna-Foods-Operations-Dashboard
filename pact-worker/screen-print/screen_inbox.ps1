# Screen inbox printer (Lenovo test screen, owner 2026-12-17 "make it automatic now").
# Prints every *.prn that lands in C:\pact-screen-print\inbox on the USB TE244, oldest first, one at a
# time, with raw-print.ps1 (a label counts as printed only when the printer takes the job), then moves it
# to inbox\done (printed) or inbox\failed (not printed: never retried by itself; move it back to retry).
# One copy only (a Windows lock). Log: C:\pact-screen-print\inbox\screen_inbox.log
param([string]$Printer = 'TSC TE244', [string]$Root = 'C:\pact-screen-print')
$ErrorActionPreference = 'Continue'
$inbox = Join-Path $Root 'inbox'
$done = Join-Path $inbox 'done'; $failed = Join-Path $inbox 'failed'
New-Item -ItemType Directory -Force $inbox, $done, $failed | Out-Null
$logf = Join-Path $inbox 'screen_inbox.log'
function Write-Log($m) { $l = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $m; $l; Add-Content -Path $logf -Value $l }

$created = $false
$lock = New-Object System.Threading.Mutex($true, 'Global\SukhnaScreenInbox', [ref]$created)
if (-not $created) { Write-Log 'another screen inbox printer is already running: this one stops'; exit 1 }

$raw = Join-Path $Root 'raw-print.ps1'
Write-Log "screen inbox printer start: printer '$Printer', inbox $inbox"
while ($true) {
  Get-ChildItem $inbox -Filter *.prn -File | Sort-Object LastWriteTime | ForEach-Object {
    $f = $_
    $out = & powershell -NoProfile -ExecutionPolicy Bypass -File $raw -Printer $Printer -File $f.FullName 2>&1 | Out-String
    $out = $out.Trim()
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    if ($out -match '^OK') {
      Move-Item $f.FullName (Join-Path $done "$stamp-$($f.Name)") -Force
      Write-Log "printed $($f.Name) ($out)"
    } else {
      Move-Item $f.FullName (Join-Path $failed "$stamp-$($f.Name)") -Force
      Write-Log "NOT printed $($f.Name): $out"
    }
  }
  Start-Sleep -Seconds 3
}
