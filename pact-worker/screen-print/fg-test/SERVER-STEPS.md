# TE244-FG printer on the Lightsail server: steps

Goal: PACT prints one FG sticker to the printer **TE244-FG** on sukhna-dev-desktop-ls. That printer
does not print on paper. It saves the printer's own bytes (TSPL) as a file in
`C:\pact-screen-print\out\TE244-FG`. The file then goes to the Lenovo laptop and prints on its TE244.
It must look exactly like today's sticker.

Everything here is on the server, in the Remote Desktop tab. Do it while **no FG challan is running**.

## A. Pause the FG robot (so it does not use PACT while you test)

PowerShell on the server:

```powershell
Rename-Item C:\pact-fg\ARM_FG_DESKTOP ARM_FG_DESKTOP.off
```

The FG page robot bar should stop taking new challans. Turn it back on in step F.

## B. Install the TSC driver

1. In Chrome **on the server**, go to tscprinters.com > Support > Downloads > **TE244** > Windows driver
   (Seagull "TSC Windows driver"). Run the installer, choose **install printer drivers** only and
   **Cancel** when it asks to add a printer (we add it in step C). Or, if it insists, pick TE244 and
   port "FILE:" for now.
2. Check the driver name:

```powershell
Get-PrinterDriver | Where-Object Name -like '*TE244*' | Select-Object Name
```

   It is usually `TSC TE244`. Use that name in step C.

## C. Add the printer TE244-FG that saves to a file

```powershell
$port = 'C:\pact-screen-print\out\TE244-FG\fg-sticker.prn'
Add-PrinterPort -Name $port
Add-Printer -Name 'TE244-FG' -DriverName 'TSC TE244' -PortName $port
Get-Printer -Name 'TE244-FG' | Select-Object Name, DriverName, PortName
```

Each print **overwrites** `fg-sticker.prn` (good for the test).

**Do not make TE244-FG the default printer.** The FG robot prints its stickers to the default
printer, **Microsoft Print to PDF**. Check it is still the default:

```powershell
(Get-CimInstance Win32_Printer -Filter "Default=true").Name
```

It must say `Microsoft Print to PDF`.

## D. Set the label size

Control Panel > Devices and Printers > right-click **TE244-FG** > **Printing preferences** >
**Page Setup** > **New** stock: the size of the FG sticker roll (if not known: Width 4 in, Height 4 in,
Gap 3 mm, as today's FG sticker is the top-left 4 x 4 in of PACT's page). **OK**.

## E. Print one FG sticker from PACT to TE244-FG

1. In PACT: PRODUCTION > **FG Receipt from Production** > open a **posted** receipt with a small
   quantity (PACT makes one sticker per pack; Previous arrow to go back).
2. **Barcode** > Print Layout **FG Label** > **OK**.
3. In the Windows Print box choose **TE244-FG**. If it has "Pages", type `1`. **Print**.
4. Check the file:

```powershell
Get-Item C:\pact-screen-print\out\TE244-FG\fg-sticker.prn | Select-Object Length, LastWriteTime
```

5. Copy the file to the clipboard as text (the RDP tab carries the clipboard to the office PC):

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes('C:\pact-screen-print\out\TE244-FG\fg-sticker.prn')) | Set-Clipboard
```

   Then tell Claude: "copied". Claude writes it from the office PC to the Lenovo share as
   `fg-test\fg-sticker.prn` and you print it on the laptop with `raw-print.ps1`, like the test sticker.

## F. Put the FG robot back

1. Open PACT's Windows Print box once more and pick **Microsoft Print to PDF**, then Cancel
   (so PACT does not remember TE244-FG for the robot).
2. Check the default printer again (step C, last command) = `Microsoft Print to PDF`.
3. Turn the robot back on:

```powershell
Rename-Item C:\pact-fg\ARM_FG_DESKTOP.off ARM_FG_DESKTOP
```

4. Close PowerShell so **PACT is the front window**. Close the RDP tab (do not sign out).

## Undo everything on the server

```powershell
Remove-Printer -Name 'TE244-FG'
Remove-PrinterPort -Name 'C:\pact-screen-print\out\TE244-FG\fg-sticker.prn'
```
