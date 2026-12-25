# Sukhna usage report: reader of the Windows print log on a PC where people print from PACT.
#
# NOT INSTALLED ANYWHERE. It needs the owner's yes per PC, because one Windows setting must be switched on
# first (the "PrintService / Operational" log, which is off by default):
#     wevtutil sl Microsoft-Windows-PrintService/Operational /e:true      (run once, as administrator)
#
# What it does: reads event 307 ("document printed") of that log, which Windows writes for every job that
# goes through this PC's print queue, and appends one line per job to a file in -OutDir. It only READS
# Windows; it does not touch PACT, a printer, a driver, a queue or any Sukhna program.
#   - A job printed from PACT on this PC to a label printer shows up here.
#   - A sticker printed by an Android screen never passes through a Windows print queue, so it cannot show up here.
#   - The robots print on the AWS boxes; this reader is not put there, so robot stickers cannot show up here.
# Windows reports "pages" per job. For a label printer one page is normally one label, but that must be
# proven once with a real print before the report calls pages "stickers" (config: pactPrintPagesAreLabels).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File pact-print-collector.ps1 -OutDir <folder>
#   ... -SelfTest      checks the line format with made-up events; reads and writes nothing real

param(
  [string]$OutDir = (Join-Path $env:LOCALAPPDATA 'SukhnaUsageReport\pact-print'),
  [switch]$SelfTest
)
$ErrorActionPreference = 'Stop'
$LogName = 'Microsoft-Windows-PrintService/Operational'

function Convert-PrintEvent($pc, $recordId, $timeUtc, $props) {
  # event 307: 0 job id, 1 document, 2 user, 3 client PC, 4 printer, 5 port, 6 bytes, 7 pages
  [ordered]@{
    pc       = $pc
    record   = [long]$recordId
    time     = $timeUtc.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    printer  = [string]$props[4]
    document = [string]$props[1]
    user     = [string]$props[2]
    bytes    = [long]$props[6]
    pages    = [int]$props[7]
  }
}

if ($SelfTest) {
  $t = [datetime]::SpecifyKind([datetime]'2026-12-25 01:30:00', 'Utc')
  $e = Convert-PrintEvent 'TEST-PC' 42 $t @(7, 'PACT Label', 'store', '\\TEST-PC', 'TSC TE244', 'USB001', 20480, 24)
  $line = $e | ConvertTo-Json -Compress
  $back = $line | ConvertFrom-Json
  if ($back.pages -ne 24 -or $back.printer -ne 'TSC TE244' -or $back.record -ne 42 -or $back.time -ne '2026-12-25T01:30:00.000Z') { throw "self test failed: $line" }
  "self test OK: $line"
  exit 0
}

$pc = $env:COMPUTERNAME
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$markFile = Join-Path $OutDir "bookmark-$pc.txt"
$outFile = Join-Path $OutDir "events-$pc.jsonl"
$beatFile = Join-Path $OutDir "heartbeat-$pc.json"

$log = Get-WinEvent -ListLog $LogName
if (-not $log.IsEnabled) {
  # Without an administrator the job log cannot be switched on. Then Windows' own print counters are read
  # instead (jobs and pages printed per printer queue since the print service started; readable by anyone).
  # Every run adds what went up since the last run, stamped with the time of this run (so a job is placed
  # in the right report within one run, normally 5 minutes). A counter that went DOWN means the print
  # service restarted: then the new value itself is what was printed since.
  $countFile = Join-Path $OutDir "counters-$pc.json"
  $old = @{}
  if (Test-Path $countFile) { (Get-Content $countFile -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $old[$_.Name] = $_.Value } }
  $nowUtc = (Get-Date).ToUniversalTime()
  $new = @{}; $added = 0
  foreach ($q in @(Get-CimInstance Win32_PerfRawData_Spooler_PrintQueue | Where-Object { $_.Name -ne '_Total' })) {
    $new[$q.Name] = @{ jobs = [long]$q.TotalJobsPrinted; pages = [long]$q.TotalPagesPrinted }
    if (-not $old.ContainsKey($q.Name)) { continue }            # first sight of this queue: only the starting point
    $dj = [long]$q.TotalJobsPrinted - [long]$old[$q.Name].jobs
    $dp = [long]$q.TotalPagesPrinted - [long]$old[$q.Name].pages
    if ($dj -lt 0) { $dj = [long]$q.TotalJobsPrinted; $dp = [long]$q.TotalPagesPrinted }
    if ($dp -lt 0) { $dp = 0 }
    if ($dj -le 0) { continue }
    $row = [ordered]@{ pc = $pc; record = ('c' + $nowUtc.ToString('yyyyMMddHHmmss') + '-' + $q.Name); time = $nowUtc.ToString('yyyy-MM-ddTHH:mm:ss.fffZ'); printer = [string]$q.Name; document = ''; user = ''; bytes = 0; jobs = $dj; pages = $dp; source = 'counter' }
    Add-Content -Path $outFile -Value ($row | ConvertTo-Json -Compress) -Encoding utf8
    $added++
  }
  # the line is written first and the new starting point after it (a stop in between repeats nothing:
  # the repeated line carries the same record name only within the same second, so at worst it counts once more)
  Set-Content -Path $countFile -Value ($new | ConvertTo-Json -Compress) -Encoding ascii
  Set-Content -Path $beatFile -Value (@{ pc = $pc; at = $nowUtc.ToString('yyyy-MM-ddTHH:mm:ssZ'); lines = $added; source = 'counter' } | ConvertTo-Json -Compress) -Encoding ascii
  "print log is off on ${pc}: read Windows print counters, $added new line(s)"
  exit 0
}

$last = 0
if (Test-Path $markFile) { $last = [long](Get-Content $markFile -TotalCount 1) }
$events = @()
try { $events = @(Get-WinEvent -FilterHashtable @{ LogName = $LogName; Id = 307 } -ErrorAction Stop | Where-Object { $_.RecordId -gt $last } | Sort-Object RecordId) }
catch { if ($_.Exception.Message -notmatch 'No events were found') { throw } }

foreach ($ev in $events) {
  $vals = @($ev.Properties | ForEach-Object { $_.Value })
  $row = Convert-PrintEvent $pc $ev.RecordId $ev.TimeCreated.ToUniversalTime() $vals
  # the line is written first and the bookmark after it: a stop in between repeats a line, and the report
  # counts a repeated line (same PC + record number) once
  Add-Content -Path $outFile -Value ($row | ConvertTo-Json -Compress) -Encoding utf8
  Set-Content -Path $markFile -Value $ev.RecordId -Encoding ascii
}
# the heartbeat tells the report that this PC's log was really read (no heartbeat = Unavailable, never 0)
Set-Content -Path $beatFile -Value (@{ pc = $pc; at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); lines = $events.Count } | ConvertTo-Json -Compress) -Encoding ascii
"read $($events.Count) new print job(s) on $pc"
