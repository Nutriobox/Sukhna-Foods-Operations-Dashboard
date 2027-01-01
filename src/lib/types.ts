export type Item = {
  name: string;
  hsn: string;
  qty: number;
  uom: string;
  price: number | null; // null for lump-sum charges (no qty x price)
  net: number;
  taxRate: string;
  gst: number;
  gross: number;
  uploaded: boolean;
  pactProduct?: string; // product chosen in the Upload-to-PACT modal (overrides auto-match)
  pactUnit?: string;    // purchase unit chosen in the Upload-to-PACT modal (overrides auto-match); "" = pick the pack before posting
  pactCode?: string;    // PACT product code chosen with "Add bill" (names are not unique in PACT)
  pactQty?: number;     // quantity in pactUnit, counted by hand, when the bill gives only a weight
  qtyManual?: boolean;  // pactQty is a person's correction of the purchase quantity (src/lib/purchaseQty.ts)
  qtyWas?: number;      // the purchase quantity the bill came to before that
  qtyOk?: number;       // the corrected quantity whose effect on the rate a person confirmed
  autoPick?: boolean;   // product picked by the automatic check, not known from past purchases
  confirmed?: boolean;  // a person picked or confirmed the product (remembered for this supplier, see confirmedPicks.ts)
  pactSupplier?: string; // PACT supplier a person picked for this bill (kept on the first line)
  skip?: boolean;       // not a PACT item (a tool, a mug): the bill is posted without this line
  checksOff?: boolean;  // validation switched off for this bill by a person (kept on every line, see checksOff in validate.ts)
  billNoWas?: string;   // the bill number first read, when a person corrected it (kept on the first line)
  driveUrl?: string;    // the bill's copy in Google Drive (kept on the first line)
  drivePages?: number;    // pages of the Google Drive file it was picked from: every page can be a bill of its own
  driveLib?: boolean;     // the bill was picked from the Online Bill Library: its original is in Drive already, no second copy
  pactFailed?: string;    // why the last posting did not go through (kept on the first line, cleared when posted)
  drivePosted?: boolean; // that copy carries the "posted in PACT" mark
  pactSaving?: string;  // when Save was pressed in PACT for this bill and no answer is known yet (kept on the first line)
  driveTest?: boolean;  // that copy is in the test folder
  review?: boolean;     // read from a scan and not found in the purchase history: pick the product before posting
  mfg?: string;         // manufactured date (YYYY-MM-DD) entered with "Add bill"
  exp?: string;         // expiry date (YYYY-MM-DD) read from the bill
  mfgMonth?: boolean;   // the bill gives only the month of manufacture (mfg holds its first day; a person picks the day). false: a person gave the day
  expMonth?: boolean;   // the same for the expiry date (exp holds the last day of the month)
  mfgAsk?: string;      // the manufactured date was read but not surely (what is on the paper): a person confirms it before posting
  expAsk?: string;      // the same for the expiry date
  datesRead?: boolean;  // the dates were looked for on the photo (bills saved before 25/12/2026 are read once more)
  labelsAt?: string;    // when the stickers of this bill were sent to the printer (kept on the first line)
  labelsFail?: string;  // why they were not, after the last try
  datesRules?: number;  // 2: the photo was read again with the product beside a date counting more than its number (kept on the first line)
  skipFrom?: string;    // left out of PACT because a person left it out on this earlier bill
  datesFrom?: string;   // PACT voucher or bill copy the dates were taken from, or "receiving day"
  pactWith?: string;    // code of the product PACT books beside this one in the same quantity (a bowl's lid). "": a person left it out
  packs?: ({ l: string; s: number } | null)[];   // Packing Size / UOM changed by hand, one per batch row (src/lib/packing.ts)
  unitSet?: boolean;    // the unit was set to the pack this product is always bought in
  batches?: { mfg: string; exp: string; qty?: number; mfgMonth?: boolean; expMonth?: boolean }[];   // several manufactured dates read for this line (qty in the bill's unit); mfg/exp are the first
  pactDocNo?: string;
  pactBatch?: string;   // PACT batch number made at posting (for the 50 x 50 stickers)
  pactLines?: import("./postedLines").PostedLine[];   // this item as it is on the PACT voucher (unit, quantity, batch, dates): what the labels show
  pactBatches?: { batch: string; mfg: string; exp: string; qty?: number }[];   // all of them when the line was split into batches (pactBatch is the first)
  pactMfg?: string;     // DD/MM/YYYY
  pactExp?: string;     // DD/MM/YYYY   // PACT Stock Inward voucher this line was posted in
};

export type Charge = { label: string; amount: number; gst?: number }; // gst: tax on the charge, part of the bill's gstTotal

export type Bill = {
  id: number;
  vendor: string;
  vendorGst: string;
  invoice: string;
  date: string; // short e.g. "16 Jun"
  dateFull: string; // e.g. "16-Jun-2026"
  buyer: string;
  buyerGst: string;
  taxable: number;
  gstTotal: number;
  roundOff: number;
  grandTotal: number;
  otherCharges: Charge[];
  note?: string;
  scanUrl?: string;
  items: Item[];
  voided: boolean;
  addedAt?: string; // when it was added here (set by the database, never written back)
};

export type CheckStatus = "pass" | "fail" | "na";
export type CheckResult = { key: string; status: CheckStatus; label: string; detail: string };
export type Validation = { checks: CheckResult[]; status: "OK" | "ERROR" };
