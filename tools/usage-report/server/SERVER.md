# Server copy (PACT server pact-windows-ls)

Owner 28 Dec 2026: the daily report runs on the PACT server, at 3:00 AM IST, for **3 AM to 3 AM**, with no Claude
and no laptop. Same counting and format as the office PC.

What is different from the office PC (all in `config.json`, see `config.example.json`):
- `pactHeadless: true`, `pactBrowserChannel: "msedge"`: PACT is read with **no browser window**, through Microsoft
  Edge, so nothing takes the screen from PACT desktop or a script on that server.
- `resourceCheck: true`: PACT is read only when free memory is at least `minFreeMemoryMB` (1200) and CPU is at most
  `maxCpuPercent` (80); otherwise it waits for the next pass (every 5 minutes), up to `waitForDataMinutes` (180).
- `catchUpDays: 2`: a day missed because the server was off is built once later (never frozen as Unavailable).
- Playwright and an unchanged copy of the dashboard's read-only PACT guard sit in this folder.

Install (once, by RDP, as Administrator, outside working hours):
1. `node server/make-bundle.js <folder>` on the office PC, copy the folder to `C:\SukhnaUsageReport\app` on the server.
2. `powershell -ExecutionPolicy Bypass -File C:\SukhnaUsageReport\app\install-server.ps1`
3. Create `C:\SukhnaUsageReport\secrets\report.env` with `SUPABASE_URL=`, `SUPABASE_SERVICE_KEY=`, `PACT_URL=`
   (typed by the owner; never in chat, never in the repo).
4. `node pact-fetch.js login`: an Edge window opens on PACT; the owner logs in once with Remember Me ticked.
5. Test: `node run.js usage-test <date> --preview` and compare with the office PC.
6. WhatsApp: set `send` to `{ "mode": "whatsapp-cloud", ... }` only after the Meta setup and a test to the owner's number.

Undo: `Unregister-ScheduledTask -TaskName "Sukhna Usage Report" -Confirm:$false`, then delete `C:\SukhnaUsageReport`.
