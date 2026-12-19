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
