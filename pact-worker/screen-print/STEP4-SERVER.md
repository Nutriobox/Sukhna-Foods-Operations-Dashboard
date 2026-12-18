# Step 4 on the AWS robot box: PACT prints the sticker to a driver printer (owner 2026-12-18)

"Driver saves a file: exact bytes PACT would print." The robot already makes `fg-label.pdf` for the office
print program; with step 4 it ALSO prints the challan's sticker to a driver printer whose port is a file:

| FG page choice | PACT layout | Driver printer | File (its port) |
|---|---|---|---|
| Big   | FG Label      | `TE244-FG-BIG`   | `C:\pact-screen-print\out\TE244-FG-BIG\fg-sticker.prn` |
| Small | Sticker_Small | `TE244-FG-SMALL` | `C:\pact-screen-print\out\TE244-FG-SMALL\fg-sticker.prn` |

`screen_out_watch.py` (already running on the box) sends every new file in any `out\<printer>` folder, unchanged,
to the screen; the office relay puts it in the Lenovo inbox. Step 4 is OFF until `C:\pact-fg\screen-printers.json`
exists, so installing the robot update changes nothing by itself.

## A. Two driver printers (Administrator PowerShell on the box; robot can keep running)

```powershell
foreach ($n in 'TE244-FG-BIG','TE244-FG-SMALL') { $f = "C:\pact-screen-print\out\$n"; New-Item -ItemType Directory -Force $f | Out-Null; Add-PrinterPort -Name "$f\fg-sticker.prn" -ErrorAction SilentlyContinue; Add-Printer -Name $n -DriverName 'TSC TE244' -PortName "$f\fg-sticker.prn" -ErrorAction SilentlyContinue }
Get-Printer -Name 'TE244-FG-*' | Select-Object Name, DriverName, PortName
```

Then set each one's label stock (Control Panel > Devices and Printers > right-click > Printing Preferences > Stock):
- `TE244-FG-BIG`: the 4 x 4 in (100 x 100 mm) stock ("FG 4x4").
- `TE244-FG-SMALL`: the small stock, 3.94 x 1.97 in (100 x 50 mm, 2 labels across).
Do NOT make either one the default printer: the default stays **Microsoft Print to PDF**.

## B. Watcher update (watches every printer folder)

```powershell
@'
import sys, urllib.request as u
sys.path.insert(0, r'C:\pact-fg')
import jobs_sync as js
r = u.Request(js.SB_URL + '/storage/v1/object/fg-robot/_screen-print/tools/screen_out_watch.py', headers={'apikey': js.SB_KEY, 'Authorization': 'Bearer ' + js.SB_KEY})
d = u.urlopen(r, timeout=60).read(); open(r'C:\pact-screen-print\screen_out_watch.py', 'wb').write(d); print('downloaded', len(d))
'@ | Set-Content -Encoding ascii $env:TEMP\dl.py
$env:JOBS_SYNC_ENV='C:\pact-fg\.env.local'; & 'C:\Program Files\Python312\python.exe' $env:TEMP\dl.py
Get-CimInstance Win32_Process -Filter "name='python.exe'" | Where-Object CommandLine -like '*screen_out_watch*' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep 15; Get-Content C:\pact-screen-print\watch.log -Tail 2
```
The last line must list `TE244-FG-BIG` and `TE244-FG-SMALL`.

## C. Robot update + no-post test (owner's OK; then the dashboard)

1. Claude merges `feat/fg-robot-driver-print` into `feat/wip-daily-entry`; owner presses **Update robot** on the FG page.
2. Claude writes `_robot/fg/explore-target.json` = `{"doc": "8895", "layout": "FG Label", "printer": "TE244-FG-BIG", "file": "C:\\pact-screen-print\\out\\TE244-FG-BIG\\fg-sticker.prn"}`;
   owner presses **Explore PACT**. The robot opens posted receipt 8895, Barcode, FG Label, prints to TE244-FG-BIG
   (nothing posted). The file goes to the Lenovo; the big roll must be loaded. Same again with Sticker_Small /
   TE244-FG-SMALL on the small roll.

## D. Switch step 4 on (after both prints look right)

```powershell
@'
{"big":   {"printer": "TE244-FG-BIG",   "layout": "FG Label",      "file": "C:\\pact-screen-print\\out\\TE244-FG-BIG\\fg-sticker.prn"},
 "small": {"printer": "TE244-FG-SMALL", "layout": "Sticker_Small", "file": "C:\\pact-screen-print\\out\\TE244-FG-SMALL\\fg-sticker.prn"}}
'@ | Set-Content -Encoding ascii C:\pact-fg\screen-printers.json
```
At the same time Claude sets `PDF_ROUTE=off` in the office relay (`C:\pact-screen-print-agent\screen-print.env`), so the
Lenovo gets only PACT's own file, never two copies. Undo: delete `screen-printers.json` and set `PDF_ROUTE=on`.
