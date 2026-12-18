# FG test: PACT print to file -> Lenovo laptop -> TE244

1. (done 2026-12-17) On the Lightsail server, folders `C:\pact-screen-print\out\TE244-FG` and
   `C:\pact-screen-print\screens\lenovo-laptop` exist.
2. On the server, add the driver printer **TE244-FG** (TSC TE244 driver, label size of the FG sticker),
   port = save to file in `C:\pact-screen-print\out\TE244-FG`.
3. In the PACT desktop app open a posted FG receipt > **Barcode** > Print Layout **FG Label** > OK >
   printer **TE244-FG** > copies 1.
4. Copy the file to `screens\lenovo-laptop`, bring it to the Lenovo laptop and send it raw to the
   TE244 on USB.
5. Pass = the sticker matches today's PACT FG sticker exactly (batch, Mfg, Expiry, net weight, QR).

## Results

| Date | Receipt | File | Printed on | Matches PACT? | Notes |
|---|---|---|---|---|---|
| 2026-12-17 | (none, plain TSPL test) | fg-test\test-sticker.prn, written from office PC 192.168.1.202 over \\192.168.1.171\screen-print | TSC TE244 on Lenovo USB, raw-print.ps1 | n/a | Printed OK (owner). Path office PC -> Lenovo share -> USB TE244 works. |
| 2026-12-17 | 26-27/8891 Spinach Corn Kebab (qty 155) | PACT Barcode > FG Label > printer TE244-FG (TSC TE244 driver, local port C:\pact-screen-print\out\TE244-FG\fg-sticker.prn, 10,093,625 bytes = 155 stickers); first sticker cut out (65,145 bytes, SIZE 101.6 x 152.4 mm), moved server -> Supabase fg-robot/_screen-print/ -> office PC -> Lenovo share | TSC TE244 on Lenovo USB | **Yes** (owner) | PACT print-to-file test PASSED. PACT sends 4x6 in even with stock 4x4 set. RDP clipboard does not carry text server -> office PC. |
| 2026-12-17 | same sticker (8891) | tools/fit_4x4.py -> fg-sticker-1-100mm.prn (picture moved up onto a 100 x 100 mm label) | TE244, small roll by mistake | n/a | Cut off: small roll is narrower. |
| 2026-12-17 | same sticker (8891) | tools/fit_small.py -> fg-sticker-1-2up.prn: PACT picture shrunk to ~44 x 44 mm, one on each label of the row, row SIZE 100 x 50 mm, GAP 3 mm | TE244, small roll (two 50 x 50 mm labels across, veg mark on each) | **Yes, both correct** (owner) | Owner chose the small roll for FG ("Shrink to small roll", "give 50 by 50"). One row = 2 stickers. |

## Label rolls (owner, 2026-12-17)

* Big: 100 x 100 mm, pre-printed green border + veg mark top right (July FG stickers used it).
* Small: 100 mm roll with **two 50 x 50 mm labels side by side**, each with a pre-printed veg mark.
  FG on the small roll = `tools/fit_small.py` (default 50 x 50, 2 across, top 3 mm, sides 3 mm).
