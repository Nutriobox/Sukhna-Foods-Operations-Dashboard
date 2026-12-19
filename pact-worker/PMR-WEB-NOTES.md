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
