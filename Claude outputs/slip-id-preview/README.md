# Unique Slip ID + QR code: preview (1 Jan 2027)

Preview only. Nothing here is live, nothing was changed on the office PC, the screens, the robots or the live database.

| File | What it is |
| --- | --- |
| `wip-slip-preview.png` | WIP slip with the Slip ID line and QR code. Drawn by the real slip drawer (`pact-worker/wip-print/slip_picture.js` + `slip-picture.ps1`), sample values. |
| `fg-slip-preview.png` | FG slip with the Slip ID line and QR code. Drawn from the real printer bytes (`slipEscPos(slipLines(...))`) by a small printer simulator, sample values. The fonts of the simulator are not the printer's; the top company line is the same bytes as today's slip. |
| `fg-slip-history-preview.png` / `.html` | FG job card > Slip History with the new first column, drawn by the page's own code, sample rows. |

Both QR codes were decoded from these pictures by a program: `WIP-20270101-000001` and `FG-20270101-000001`, exactly the printed IDs.
Scan them with a phone to check by hand.
