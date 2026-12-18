@echo off
title Sukhna Stock Inward - paper size for the label roll
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex ((Get-Content -LiteralPath '%~f0' -Raw) -replace '(?s)^.*?\r?\n#PSSTART\r?\n','')"
echo.
pause
exit /b
#PSSTART
# Adds the Windows paper size for one ROW of the label roll. Run once on each PC that prints labels.
#   50 x 50 mm stickers, 2 across: width = 50 + gap + 50 (103 mm with a 3 mm gap), height 50 mm
#   100 x 100 mm stickers, 1 across: 100 x 100 mm
# Nothing else on the PC is changed.
Write-Host ''
Write-Host 'Label printer paper size' -ForegroundColor Green
Write-Host ''
$printers = @(Get-Printer | Where-Object { $_.Name -notmatch 'PDF|XPS|OneNote|Fax' } | Sort-Object Name)
if (-not $printers.Count) { Write-Host 'No printer is installed on this PC.' -ForegroundColor Red; return }
for ($i = 0; $i -lt $printers.Count; $i++) { Write-Host ("  {0}. {1}" -f ($i + 1), $printers[$i].Name) }
Write-Host ''
$n = 0
if (-not [int]::TryParse((Read-Host 'Type the number of the LABEL printer and press Enter'), [ref]$n) -or $n -lt 1 -or $n -gt $printers.Count) { Write-Host 'Not a number from the list. Nothing was changed.' -ForegroundColor Red; return }
$name = $printers[$n - 1].Name
Write-Host ''
Write-Host '  1. 50 x 50 mm stickers, 2 across'
Write-Host '  2. 100 x 100 mm stickers, 1 across'
$roll = Read-Host 'Which roll is in this printer? 1 or 2 (Enter alone = 1)'
if ($roll -match '^\s*2') {
  $w = 100000; $h = 100000; $formName = 'Label 100x100mm'
} else {
  $gap = 3.0
  $g = Read-Host 'Gap between the two stickers in mm (measure it on the roll; Enter alone = 3)'
  if ($g) { [void][double]::TryParse($g, [ref]$gap) }
  $w = [int][math]::Round((100 + $gap) * 1000); $h = 50000; $formName = 'Label 2 x 50x50mm'
}
Write-Host ("Printer: {0}   paper: {1} x {2} mm" -f $name, ($w / 1000), ($h / 1000))

$formPs = Join-Path $env:TEMP 'si-add-form2.ps1'
$formOut = Join-Path $env:TEMP 'si-add-form2.txt'
Remove-Item $formOut -ErrorAction SilentlyContinue
@'
param($printer, $out, $formName, $w, $h)
try {
Add-Type @"
using System; using System.Runtime.InteropServices;
public class SiForm2 {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct FORM_INFO_1 { public int Flags; public string pName; public int cx; public int cy; public int l; public int t; public int r; public int b; }
  [StructLayout(LayoutKind.Sequential)] public struct PRINTER_DEFAULTS { public IntPtr pDatatype; public IntPtr pDevMode; public int DesiredAccess; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool OpenPrinter(string n, out IntPtr h, ref PRINTER_DEFAULTS d);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool AddForm(IntPtr h, int level, ref FORM_INFO_1 f);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool SetForm(IntPtr h, string name, int level, ref FORM_INFO_1 f);
}
"@
  $d = New-Object SiForm2+PRINTER_DEFAULTS; $d.DesiredAccess = 0xF000C
  $h = [IntPtr]::Zero
  if (-not [SiForm2]::OpenPrinter($printer, [ref]$h, [ref]$d)) { throw "could not open the printer (error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))" }
  $f = New-Object SiForm2+FORM_INFO_1; $f.Flags = 0; $f.pName = $formName; $f.cx = [int]$w; $f.cy = [int]$h; $f.l = 0; $f.t = 0; $f.r = [int]$w; $f.b = [int]$h
  $ok = [SiForm2]::AddForm($h, 1, [ref]$f); $e = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if (-not $ok -and $e -eq 80) { $ok = [SiForm2]::SetForm($h, $formName, 1, [ref]$f); $e = [Runtime.InteropServices.Marshal]::GetLastWin32Error() }
  [void][SiForm2]::ClosePrinter($h)
  if ($ok) { 'OK' | Set-Content $out } else { "error $e" | Set-Content $out }
} catch { "$_" | Set-Content $out }
'@ | Set-Content -LiteralPath $formPs -Encoding UTF8
Write-Host 'Adding the paper size. If Windows asks "Do you want to allow...", press Yes.'
try { Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$formPs`"", "`"$name`"", "`"$formOut`"", "`"$formName`"", "$w", "$h") } catch { }
$res = ''; if (Test-Path $formOut) { $res = (Get-Content $formOut -Raw).Trim() }
if ($res -eq 'OK') { Write-Host ("  Paper size `"{0}`" ({1} x {2} mm) is ready." -f $formName, ($w / 1000), ($h / 1000)) -ForegroundColor Green }
else { Write-Host "  Could not add the paper size ($res). Set it by hand: Settings > Printers > $name > Printing preferences > Page Setup > Stock." -ForegroundColor Yellow }
Write-Host ''
Write-Host 'Also check once in Printing preferences for this printer:'
Write-Host ("  Stock / page size  {0} x {1} mm   Orientation  Portrait (no rotation)   Gap between rows as on the roll" -f ($w / 1000), ($h / 1000))
