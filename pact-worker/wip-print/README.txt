Sukhna WIP print program
========================
After the WIP robot (AWS) posts a "Receipts From Production - WIP" in PACT, this program prints ONE
slip for that challan. It runs on the office PC, in C:\pact-wip-print, and starts with Windows.

What it does
- Every 3 seconds it asks the dashboard for posted WIP challans whose print is pending.
- The dashboard checks the slip against what the robot posted (RFP number, quantity, batch, the
  challan reference in PACT's narration, lot and dates). If anything differs, nothing is printed and
  the WIP page shows "Print failed" with the reason.
- It sends the slip to the printer in WIP page > Print settings and tells the dashboard
  Printed or Print failed (reason).
- It never posts in PACT and never changes the PACT queue. Reprint on the WIP page only prints.

Printer (a setting, not in the code): WIP page > Print settings
- Printer address: the USB print bridge (Android app "USB Print Bridge" on the Landi C20DS, port 9100;
  on 2026-12-12 its Wi-Fi address was 192.168.1.119) or any network printer.
- or Windows printer name: a printer installed on this PC (used when filled).
- Printer type: Label printer (TSC, TSPL) or Receipt printer (80 mm, ESC/POS).
- WIP print ON / OFF. OFF = the WIP page prints from the browser as before.

Only one prints
- One copy per PC (run-wip-print.bat holds logs\run.lock).
- One PC at a time: a second PC waits on STANDBY until the first has been off for 90 seconds.
- A challan is printed once: its job goes Pending -> Printed. Only Reprint makes it Pending again.

Commands (PowerShell, in C:\pact-wip-print)
  node wip_print_agent.js --check       dashboard, print key, printer reachable? prints nothing
  node wip_print_agent.js --test-page   one TEST slip; nothing in PACT
  node wip_print_agent.js --test-page --ip 192.168.1.119 --format label     test before settings are saved
Log: logs\wip_print_agent.log
Stop: close the "Sukhna WIP print program" window. Remove from startup: delete the shortcut
"Sukhna WIP print program" in the Startup folder (Win+R, shell:startup).

Print key: the same FG_PRINT_AGENT_KEY as the FG print program. It is read from .env.local in this
folder or from C:\pact-fg-print\.env.local. The key must also be set in Vercel (it already is for FG).

If the bridge address changes (the Landi gets a new Wi-Fi address): give it a fixed address in the
router, or type the new one in WIP page > Print settings. No code change.

SLIP LOOK (owner 2026-12-14: same font and style as PACT's own slip)
  On the receipt printer the slip is printed as a picture in a normal font (Calibri), drawn on this PC by
  slip_picture.js + slip-picture.ps1 (both next to the print program) from the same checked values.
  If the picture cannot be drawn for any reason, the old text slip is printed instead: a slip is never
  lost because of the picture. Printing never posts anything in PACT.
  Old slip back at once, no restart: make an empty file named slip-text.txt next to the print program.
  Delete that file to get the picture slip again.
