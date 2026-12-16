FG print program (owner 2026-12-11; mini PC 2026-12-12).
After the FG robot (Lightsail box) posts a receipt in PACT, the print PC prints PACT's own stickers
(FG Label PDF the robot saves) and then the slip, to the printers set on the dashboard
(FG page > Print settings: sticker printer IP, slip printer IP).

Install on a print PC (mini PC)
  powershell -ExecutionPolicy Bypass -File install-fg-print.ps1
  then:  cd C:\pact-fg-print ; node fg_print_agent.js --check        (prints nothing)
         node fg_print_agent.js --test-page                         (1 TEST sticker + 1 TEST slip)
         double-click run-fg-print.bat, or restart the PC (Startup shortcut)

Only one PC prints. The PC whose program asks for jobs keeps the job list; a second PC's program
waits on STANDBY and takes over only after the first has been off for 90 seconds. Nothing prints twice.

What it does
  After the FG robot posts a receipt in PACT, it prints ONE set per challan, in this order:
    1. the product stickers, 4 x 4 in, on the pre-printed "PRIMARY STICKER" stock:
       Batch no, Date of Manufacturing (= challan date), Date of Expiry (+364 days), Net Weight, QR code.
       Count = the "Stickers" box on the FG page (typed before Submit & Print), or the challan qty.
    2. the receipt slip, 80 mm, PACT voucher layout: FGRN, product, batch, lot, qty, UOM,
       MIS / Production sign-off lines.
  Values are checked against what the robot posted (qty, batch, lot date = challan date, product,
  UOM, net weight). A mismatch is never printed: the dashboard shows "Print failed" + the reason.
  Printing never posts in PACT and never changes the PACT queue. Reprint on the dashboard prints
  the same set again.

Files
  fg_print_agent.js        the program (node fg_print_agent.js); polls the dashboard every 3 s
  raw-print.ps1            sends a job RAW to a Windows printer (copy of ..\tsc-raw.ps1)
  test_fg_print_agent.js   node --test test_fg_print_agent.js
  Layouts and checks live on the dashboard (src/lib/fg-print.ts), the same ones the PDF Preview uses.

To install later (when the owner says so)
  1. Supabase SQL editor: run sql/fg_print_jobs.sql.
  2. Vercel env: FG_PRINT_AGENT_KEY = a long random text (16+ characters); redeploy.
  3. FG page > Print settings: sticker printer (Windows name or IP), slip printer (name or IP),
     sticker position offsets, net weights for names without "(... Gms)".
  4. On the print PC: copy this folder, .env.local with FG_PRINT_AGENT_KEY=<same text>
     (DASHBOARD_URL optional), start: node fg_print_agent.js
  5. The old office print program (print_relay.js) also auto-prints FG slips: start it with
     FG_AUTO_PRINT=0 so the slip is not printed twice. The FG page's own slip print after
     Submit & Print stays as it is until the owner decides.
  6. Preview the PDFs on the FG page, print one set, compare with a real sticker, adjust offsets.

SLIP LOOK (owner 2026-12-14: same font and style as PACT's own slip)
  On the receipt printer the slip is printed as a picture in a normal font (Calibri), drawn on this PC by
  slip_picture.js + slip-picture.ps1 (both next to the print program) from the same checked values.
  If the picture cannot be drawn for any reason, the old text slip is printed instead: a slip is never
  lost because of the picture. Printing never posts anything in PACT.
  Old slip back at once, no restart: make an empty file named slip-text.txt next to the print program.
  Delete that file to get the picture slip again.
