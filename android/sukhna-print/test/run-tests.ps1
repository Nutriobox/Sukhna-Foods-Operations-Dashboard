# Runs the plain-Java checks of Sukhna Print (no Android needed): rules, how files are cut into stickers, and every
# stop / restart case of the print engine. Optional: -Files <real .prn job files> to check them as well.
param([string[]]$Files = @(), [int]$Kills = 0, [long]$Seed = 7)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$app  = Split-Path -Parent $here
$jdk  = 'C:\Program Files\Android\Android Studio\jbr\bin'
$out  = Join-Path $env:TEMP 'sukhna-print-tests'
Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $out | Out-Null
$pure = 'Rules','Units','Journal','Runner','Bridge','Updates' | ForEach-Object { "$app\src\com\sukhnafoods\print\$_.java" }
$tests = Get-ChildItem "$here" -Filter *.java | ForEach-Object FullName
& "$jdk\javac.exe" -nowarn -d $out @pure @tests
if ($LASTEXITCODE) { throw 'javac' }
$fail = 0
foreach ($t in 'RulesTest','UnitsTest','UpdatesTest','RunnerTest') {
  $args2 = @('-cp', $out, "com.sukhnafoods.print.$t")
  if ($t -eq 'UnitsTest') { $args2 += $Files }
  & "$jdk\java.exe" @args2
  if ($LASTEXITCODE) { $fail++ }
}
if ($Kills -gt 0) { & "$jdk\java.exe" -cp $out com.sukhnafoods.print.KillTest $Kills $Seed; if ($LASTEXITCODE) { $fail++ } }
if ($fail) { "$fail test group(s) FAILED"; exit 1 } else { 'all test groups passed' }
