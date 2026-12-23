# Job + PMR in PACT web: what the screens need (read-only study, 2026-12-19)

Owner asked (2026-12-19) for the PMR dashboard to post through PACT in Chrome instead of the AWS desktop robot,
and to update the dashboard job by job. Nothing was saved or posted during this study; drafts were discarded.

## Jobs (Home > Production Process > Jobs > Add)
Quick form (`.modal-content`): `#Name`, `#ccAlpha50` Job Size, Status select, Group (read-only here),
`#ccAlpha49` Production Date (dd/mm/yyyy), buttons `Save`, `Details`.
Details page adds: BatchSeqNo select, `#Code` (blank = PACT numbers it, e.g. A003791), `#IsGroup` Group list,
`#AliasName`, `#CCNID35` ProductionLinkDoc, `#ProductID` Finished Product, Units select (BOM).
Groups are one per date under "Production Order": "19-12-2026" (staff) and "09-12-2026 Created by AI" (robot test).
Robot-made job A003791: Name "Created by AI - <docName>", Job Size 1, group "09-12-2026 Created by AI", no link doc.
Staff-made job A004084: Name "... 18-12-2026 Batch - 1", ProductionLinkDoc = same name (made by another PACT flow).

## Production Material Request (Home > Production Process)
Header: `#DocDate`, `#TxtVoucherNo`, `#dcCCNID11` Productionorder (type the job CODE, pick the suggestion; PACT then
fills `#dcAlpha17` Production Date and `#dcAlpha18` JOB Size), `#dcCCNID34` Batch Allocation ("Batch 1"...),
`#dcAlpha19` Actual Job Size, `#dcAlpha20` Executed, `#dcAlpha21` Balance. Buttons: New, Post, Delete, Post & Print.
PACT asks with window.confirm ("Do you want New Document?", "Do you want to discard changes?"): a robot must
answer these (the frame's window.confirm) or the page stops.
Grid (SlickGrid, same editors as Stock Inward): l1 Stages, l2 Item Group, l3 Product Code, l4 Product Name,
l5 Units, l6 Qty, l7 RemarkWastage, l8 UnitPrice, l9 Value, l10 Remarks, l11 Warehouse, l12 Ref No, l13 BOM,
l14 ProductionLinkRef, l15 Job Qty, l16 Wastage, l17 Usage Qty, l18 ItemCode.
Typing a line works: Stage ("Stage 1") -> BOM (type the BOM code, e.g. B000210) -> Product Code -> Qty.
PACT fills item group, units, price, warehouse, ProductionLinkRef and Job Qty by itself. About 6 s a line.

## OPEN POINT: wastage
Posted PMRs (robot's 10701, staff's 11280) show RemarkWastage / Wastage (e.g. Onion 17) and Usage Qty = Qty less
wastage, and Ref No = the job. In a web draft these stay 0 / blank whatever is typed (the cells reset: formula
fields), also with BOM, job, Batch Allocation and Actual Job Size all set. Either PACT fills them when the
document is posted, or the desktop program does it and the web does not. Only one real posting can tell.
Do not switch the dashboard to Chrome posting before this is checked on one real PMR.

## Link pane (not usable for robot jobs)
Link > Jobs > tick a job > Link opens "Link Info" (BOM, stages, quantity, wastage, Add Rows): PACT explodes the BOM
there, with wastage. It lists only jobs that carry a ProductionLinkDoc (staff flow); robot-made jobs have none.

## Speed (owner target 2026-12-19: one PMR in 40 s)
- Typing lines (Stage, BOM, Product, Qty): ~6 s a line with safe waits; a 14-line PMR ~90 s. Too slow.
- Link pane (Pending List > tick job > Link > Select All Stages > tick all > Ok): all BOM lines in ~9 s
  (measured on draft, PIZZA BASE 26-06-2026 Batch - 2, 12 lines). Only lists jobs that have a ProductionLinkDoc
  and a pending balance; robot-made jobs have no link doc, so the robot's job must be made the way staff jobs are.
- PACT's save is one call (document.SetTempInvDocument, VoucherGenerator.SaveInventoryDocument) with the whole
  document; its body can only be captured from a real save. With it, a PMR would take a few seconds.

## Real test 2026-12-19 (owner approved): job A004095 + PMR-26-27/11294, Chilli Lime Vinaigrette (500 Gms), 1 batch
Job: Jobs > open the latest staff job of the same BOM (A004087) > Details > Clone > change Name, Alias, Production
Date > clear ProductionLinkDoc > Save (new code A004095). Then Edit > ProductionLinkDoc = the job itself > Save.
The cloned Output tab carries BOM B000196 Stage 2 (FG, Pkt) + Stage 1 (WIP, Gms). A job typed from scratch
does NOT save: PACT's JobsOutputViewModel.GetXML crashes on Remarks/Status (undefined) - use Clone.
PMR: New > Link (opens Search of jobs) > pick the job > OK > Link Info > Select All Stages > tick all > Ok.
All 21 BOM lines with Ref No / ProductionLinkRef = the job in ~18 s. Then Batch Allocation (pick "Batch 1"),
Actual Job Size 1, Post (~4 s). Posted lines = staff PMR-26-27/11286 for the same product, line for line.
Gotcha: typing Actual Job Size + Tab left a stray grid row (row 22: only ProductionLinkRef + Job Qty) and Post
said "Product not selected at row no.22"; clear that row (or fill the header before Link).
BOM B000196 has no wastage, so wastage on Link is still unproven on a BOM that has some.

## Full test 2026-12-22 (owner asked: 21-12 data, folder "21-12-26 TEST CHECK CREATED BY AI") - what changed and why
- Job is made on Add (folder row selected in the Jobs tree > Add > Details), NOT by Clone any more:
  - Clone keeps the old job's Output Size; Link loads material for the OUTPUT size, not Job Size.
  - A saved job cannot change folder: Move answers "Auto Code Enabled. Cannot move to Other Group" (not shown on screen).
  - A typed job DOES save if every Output cell is filled: BOM (by code), Stage, Product, Size, UOM, Unit=BOM, Remarks, Status.
  - Never type in Group on the Add page: PACT drops its auto number and saves "004209" instead of "A004209".
  - Unit list shows "unit | base unit": match the first column only.
  - Output Size keeps whole numbers only on the web (0.6 -> 1; Job Size keeps 0.6), so part batches use the next whole number.
- PMR: Link gives the whole job, or the balance once material is issued. Each line is set to plan (BOM x batch) and every
  material is compared with the plan before Post; any difference stops it. Wastage on Link works (Aloo Tikki 13/5/24 %).
- PACT does not refuse a second PMR for the same batch. The number is saved as "unconfirmed PMR-..." before Post is pressed,
  and a continued run asks instead of posting again.
- Secondary pack jobs are sized in cartons with one PMR, as staff do.
- Plan logic compared with 296 staff PMRs of 17-22 Dec: 269 the same; the rest were hand edits or two BOMs with one name.

## Production tab – Job Batch Allocation (2026-12-22)
- Source: PACT BI > List of Reports > "Job Batch Allocation - Report", read by `window.sukhnaAllocation({date})` in `/extension/pact-pmr.js` in the operator's own Chrome. Double-click on a date folder ticks its jobs ("CLEAR SELECTION (n)"); a second double-click unticks. The rows come from the `Report/ReportDataSet` reply (`Tables[0]`, 14 columns in fixed order).
- Every folder whose name starts with the date is read (incl. "... Created by AI"). No folder = `data:null`. About 13 s per date.
- Stored by `/api/job-allocation` in `costing_snapshots` as report `ja:YYYY-MM-DD` and `ja:folders` (latest copy only). Tools sign-in needed to read and write.
- `/pmr/production.js`: one batch = one job + batch name (several PMRs are added up). Batch size = the PMR/BOM ratio most materials agree on (`factorOf`). Used = Qty x (1 - wastage/100). Orange = PMR is not BOM x batch. Jobs named "Created by AI - TEST" are left out. Excel: Production Schedule, Consolidated RM, then one RM sheet per product.
- Checked: 21-12 and 18-12 against Process Flow, 1,887 of 1,899 lines equal; the 12 others are one Pesto Sauce job kept in another date folder.

## Real posting of #67 on a second, slower Chrome (2026-12-22, owner: "full fledged test") - 5 faults found and fixed
Posted for real: jobs A004227-A004230 in "23-12-2026 Created by AI", PMR-26-27/11476 and 11478-11507 (31). PACT's Job Batch
Allocation report afterwards: 31 of 31 PMRs equal to the plan, each on its own batch.
- List boxes (Output BOM / Stage / Product / Unit, Batch Allocation): PACT shows the list it already had at once and draws it
  again when the server answers. A click on the first drawing is lost: the Output product was not kept, so its unit list stayed
  empty ("unit Pcs / Pkt is not in the list" - this, not a frozen page, stopped the owner's own run). Now: click only when the
  entry has stayed the same for 0.5 s (`settled`), then leave the box and read the cell; empty = pick again (`pickCell`).
- Continued run: the "is this job already in PACT" search stays in the Jobs search box, the tree stays empty and Reset does not
  clear it ("timed out waiting for the Jobs folders"). Now the box is emptied and searched before Reset. Folder wait 60 s.
- SlickGrid draws 0.2-0.8 s after a scroll on that computer; reading 80 ms after the scroll saw old rows (a 17-line PMR read
  as 9 / 14 / 17). `scrollGrid` waits until every row place of the shown part has its row. Used by every reader.
- A read while PACT recalculates can still miss a line: `readLinesUntil` reads again (max 4) before a check fails. Nothing is
  posted unless one full read equals the plan.
- PACT's batch names are not all "Batch N": 13 is "Batch 13.", also "21." and "batch =23". Batch is now matched by its number
  in the name column (`batchNoOf`).
Speed there: job ~30 s, PMR 35-60 s (17 lines).

## Scrap / Excess voucher from Closing Stock (23-12-2026, `sukhnaVoucher` in public/extension/pact-pmr.js)
Screens: Flows > "PRODXVAR SCRAP DAMAGE EXPIRY" (voucher SDE-26-27/n) and Flows > "Excess of Stock" (EXS-AF/26-27/n; it first
asks "Voucher Prefix" > Location). Found by posting real vouchers that day (SDE-26-27/1228, 1229; EXS-AF/26-27/1987, 1988):
- Actions > Import only loads the sheet into the OPEN voucher (a second import adds lines). It does not post, and there is no
  saved mapping: every column is mapped by hand in the box each time (the robot does it; Batch No goes to the last entry,
  BatchNumber, as the owner asked). Doc prefix / Doc no of the sheet have no field: PACT numbers the voucher.
- The import does not give the lines a batch, whichever field Batch No is mapped to: Post says "Batch Number not defined for
  some products at row 1". The batch is set per line in PACT's "Generate Batch Numbers" box, which opens when the line's
  quantity is confirmed (type it again, Tab).
  - Scrap: the box lists what PACT can issue from that warehouse, one row per batch + receipt voucher with BalQty; type the
    quantity on the row, "Added: Batch Numbers x of y" must be full, Save. Batches that expired more than about six months
    before the voucher date are not listed at all, although BatchWise StockAnalysis still shows them (23-12: nothing before
    30-06-2026), and BalQty is not always the report's figure.
  - Excess: line 1 of the box has a list (a plain select) of the product's batches; choose the batch, Tab, type the
    quantity, Save. A batch that is not in the list cannot be given a number here (PACT would make its own, "121").
- Damage Type / Batch Allocation: the import looks the names up but a newly opened voucher does not show them, and Post says
  "Select Damage Type * at Extra Fields". The robot picks them from PACT's lists after the import (same for Credit on Excess).
- Scrap takes PACT's own rate. Excess is posted at nil rate and value: the sheet has always carried 0 and the import maps
  no rate.
- Post answers in Document/SetTempInvDocument: "Saved as SDE-26-27/1229 [Posted]" with VoucherNo. New asks with confirm().
- A line PACT cannot take is left out: the robot starts a clean voucher, imports the sheet again without it, posts the rest
  and gives the reason back. Speed: 2 lines about 20 s, 3 lines with one refused about 50 s.
The page (public/closing-stock) builds the sheet with its own Excel code and marks each line with the PACT voucher number.

## PMR page without the Costing app, and where a PMR's time goes (23-12-2026)
Owner: "it take so much time to post jobs also why it need costing dashbord ... sync report via chrome - i dont want to
dependent on costing app". Until then the page took its product list from the Costing dashboard's copy
(/api/costing/bom: AWS robot + the Costing e-mail sign-in) and the Production tab took stores from /api/costing/pf.
- `sukhnaBom()` reads BI > List of Reports > "Stage Wise BOM With Wastage Summary" (filter page, OK, about 16 s for
  18,379 lines / 1,266 BOMs) and builds the same columns with the same sums as scripts/sync-costing-bom.js. Checked that
  day against the Costing copy: all 18,380 rows identical. A short answer (under 2,000 lines or 200 BOMs) is refused.
- The page keeps the list in the browser (IndexedDB `sukhna_pmr` > `kv` > `bom_v1`), reads it again by itself when there
  is none or it is older than 20 h, and "Sync from PACT" reads it on demand. No server copy: every Chrome keeps its own.
- Stores on the Production tab are learnt from the Job Batch Allocation rows (P.learnWh, localStorage
  `sukhna_pmr_wh_v1`). /api/job-allocation (the tab's own saved reports) still sits behind the tools e-mail sign-in.
- List of Reports: with the same search still on the list, the row was found before PACT had redrawn and the
  double-click opened the report one row down ("Stage Wise BOM With Wastage"). openReport now waits for PACT's answer,
  takes the row again, and checks the title of the tab that opened (a wrong one is closed, up to 3 tries).
Where the time of one PMR goes (dry runs on the owner's PC, 24 lines, 62.8 s before Post until that day):
  PACT's own Link: 7 s to open Link Info + 15 s to load the lines; the batch quantity: 0.5 s a line, of which 0.38 s is
  PACT working the line out inside the Tab key (measured key by key: not a wait of ours); stray-line clean-up 3.5 s.
  Taken out: 80 ms polling (now 40), New on an already blank form, the 1.5 s job-list wait, fixed pauses in the
  clean-up, three extra passes over the grid. Now 46-47 s (24 lines), 32 s (13 lines); a job is about 28 s.
Tried and not used: Clone of a posted PMR (keeps the lines, loses "Ref No", the job link); "Remaining Qty" in Link Info
(does not scale the lines); typing all quantities without waiting (no gain: the time is inside PACT's Tab handler).
