@echo off
title Sukhna Stock Inward - label printer setup (one time)
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex ((Get-Content -LiteralPath '%~f0' -Raw) -replace '(?s)^.*?\r?\n#PSSTART\r?\n','')"
echo.
pause
exit /b
#PSSTART
# One-time label setup for a PC (owner 2026-12-18: "set up a robot for one time so it does all the settings").
# 1. asks which printer is the 50 x 50 mm label printer
# 2. adds a Windows paper size "Label 50x50mm" (50 mm x 50 mm) for it (asks for administrator approval)
# 3. optionally makes it the Windows default printer, so labels print at once with no print box
# 4. puts a "Sukhna Stock Inward" shortcut on the Desktop: Chrome with its own profile, pop-ups allowed for
#    the PACT window, and (if chosen in 3) printing straight to the label printer.
# Run it again any time to change the printer. Nothing else on the PC is changed.
$site = 'https://opsdashboard.sukhnafoods.com/'
Write-Host ''
Write-Host 'Sukhna Stock Inward: label printer setup' -ForegroundColor Green
Write-Host ''
$printers = @(Get-Printer | Where-Object { $_.Name -notmatch 'PDF|XPS|OneNote|Fax' } | Sort-Object Name)
if (-not $printers.Count) { Write-Host 'No printer is installed on this PC. Install the label printer first, then run this again.' -ForegroundColor Red; return }
$likely = 'TSC|TTP|TE2|Zebra|ZDesigner|Godex|TVS|Xprinter|XP-|Label|Argox|Citizen|Honeywell|SATO|Bixolon|Barcode|Postek|Gprinter'
$guess = -1
for ($i = 0; $i -lt $printers.Count; $i++) {
  $p = $printers[$i]; $mark = ''
  if ("$($p.Name) $($p.DriverName)" -match $likely) { $mark = '   <- looks like a label printer'; if ($guess -lt 0) { $guess = $i } }
  Write-Host ("  {0}. {1}{2}" -f ($i + 1), $p.Name, $mark)
}
Write-Host ''
$ask = 'Type the number of the 50 x 50 mm LABEL printer and press Enter'
if ($guess -ge 0) { $ask += " (Enter alone = $($guess + 1))" }
$in = Read-Host $ask
if (-not $in -and $guess -ge 0) { $in = $guess + 1 }
$n = 0
if (-not [int]::TryParse("$in", [ref]$n) -or $n -lt 1 -or $n -gt $printers.Count) { Write-Host 'Not a number from the list. Nothing was changed.' -ForegroundColor Red; return }
$name = $printers[$n - 1].Name
Write-Host "Label printer: $name"

# ---- 2. paper size 50 x 50 mm (needs administrator: Windows asks once) ----
$formPs = Join-Path $env:TEMP 'si-add-form.ps1'
$formOut = Join-Path $env:TEMP 'si-add-form.txt'
Remove-Item $formOut -ErrorAction SilentlyContinue
@'
param($printer, $out)
try {
Add-Type @"
using System; using System.Runtime.InteropServices;
public class SiForm {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct FORM_INFO_1 { public int Flags; public string pName; public int cx; public int cy; public int l; public int t; public int r; public int b; }
  [StructLayout(LayoutKind.Sequential)] public struct PRINTER_DEFAULTS { public IntPtr pDatatype; public IntPtr pDevMode; public int DesiredAccess; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool OpenPrinter(string n, out IntPtr h, ref PRINTER_DEFAULTS d);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool AddForm(IntPtr h, int level, ref FORM_INFO_1 f);
}
"@
  $d = New-Object SiForm+PRINTER_DEFAULTS; $d.DesiredAccess = 0xF000C
  $h = [IntPtr]::Zero
  if (-not [SiForm]::OpenPrinter($printer, [ref]$h, [ref]$d)) { throw "could not open the printer (error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))" }
  $f = New-Object SiForm+FORM_INFO_1; $f.Flags = 0; $f.pName = 'Label 50x50mm'; $f.cx = 50000; $f.cy = 50000; $f.l = 0; $f.t = 0; $f.r = 50000; $f.b = 50000
  $ok = [SiForm]::AddForm($h, 1, [ref]$f); $e = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  [void][SiForm]::ClosePrinter($h)
  if ($ok -or $e -eq 80) { 'OK' | Set-Content $out } else { "error $e" | Set-Content $out }
} catch { "$_" | Set-Content $out }
'@ | Set-Content -LiteralPath $formPs -Encoding UTF8
Write-Host 'Adding the paper size "Label 50x50mm". If Windows asks "Do you want to allow...", press Yes.'
try { Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$formPs`"", "`"$name`"", "`"$formOut`"") } catch { }
$res = ''; if (Test-Path $formOut) { $res = (Get-Content $formOut -Raw).Trim() }
if ($res -eq 'OK') { Write-Host '  Paper size "Label 50x50mm" (50 x 50 mm) is ready.' -ForegroundColor Green }
else { Write-Host "  Could not add the paper size ($res). Set 50 x 50 mm once by hand: Settings > Printers > $name > Printing preferences > stock / page size." -ForegroundColor Yellow }

# ---- 3. default printer ----
Write-Host ''
Write-Host 'Print labels at once, with no print box? For that this printer must be the Windows default printer.'
Write-Host '(Other programs on this PC will then also print to it unless another printer is picked.)'
$yn = Read-Host 'Make it the default printer and print without the print box? Y / N'
$kiosk = $yn -match '^\s*y'
if ($kiosk) {
  try { (New-Object -ComObject WScript.Network).SetDefaultPrinter($name); Write-Host "  $name is now the default printer." -ForegroundColor Green }
  catch { Write-Host "  Could not make it the default printer: $_" -ForegroundColor Yellow; $kiosk = $false }
}

# ---- 4. Desktop shortcut ----
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) { Write-Host 'Google Chrome was not found on this PC: no shortcut made.' -ForegroundColor Red; return }
$siProfile = Join-Path $env:LOCALAPPDATA 'SukhnaStockInward'
$chromeArgs = "--user-data-dir=`"$siProfile`" --no-first-run --no-default-browser-check --disable-popup-blocking"
if ($kiosk) { $chromeArgs += ' --kiosk-printing' }
$chromeArgs += " $site"
$lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Sukhna Stock Inward.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = $chrome; $s.Arguments = $chromeArgs; $s.WorkingDirectory = Split-Path $chrome; $s.Description = 'Sukhna Stock Inward (PACT posting and 50 x 50 labels)'; $s.Save()
Write-Host ''
Write-Host 'Done. Use the "Sukhna Stock Inward" icon on the Desktop for Stock Inward.' -ForegroundColor Green
Write-Host 'First time in that window: sign in to the dashboard, and log in to PACT once with Remember me ticked.'
if (-not $kiosk) { Write-Host 'On the first label: pick the label printer in the print box once. Chrome remembers it.' }
