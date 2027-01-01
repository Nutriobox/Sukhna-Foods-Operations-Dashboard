// Talks to the "Sukhna PACT Poster" Chrome extension (chrome-extension/ in this repo).
// The extension marks the page with <html data-sukhna-pact="<version>"> and posts
// the Stock Inward into PACT web in a Chrome tab on this PC, reporting each step.

export const EXTENSION_ZIP = "/extension/sukhna-pact-extension.zip";

export type PactStockInwardItem = {
  code: string;          // PACT product code, e.g. RM0049 (picked by code, never by name)
  name: string;          // PACT product name, read back after the code is picked
  unitLevel: "L1" | "L2" | "L3";
  unit: string;          // unit name at that level, e.g. "Kg"
  qty: number;           // quantity in that unit (PACT "Approve Qty")
  baseQty: number;       // quantity in the base (L1) unit (PACT "Base Qty" and batch qty)
  mfgDate: string;       // DD/MM/YYYY
  expDate?: string;      // DD/MM/YYYY; PACT fills it from the product's shelf life when left out
  pack?: { level: string; unit: string; size: number };   // PrintUnitsLevel, Packing Units and PackingSize changed by hand; left out: PACT's default
};
export type PactStockInwardJob = {
  jobId: string;
  dryRun: boolean;
  dedupeKey: string;     // supplier code | bill no — the extension refuses a second post on the same PC
  bill: {
    company: string;
    supplier: string;
    supplierCode?: string;
    billNo: string;
    billDate: string;     // DD/MM/YYYY
    deliveryDate?: string;
    narration?: string;
    items: PactStockInwardItem[];
  };
};
export type PactStatus = {
  jobId: string;
  state: "queued" | "running" | "login" | "stepdone" | "done" | "failed";
  message: string;
  docNo?: string;
  docNoConfirmed?: boolean;   // false when PACT did not show the saved number (docNo is then only the form's next number)
  posted?: boolean;
  dryRun?: boolean;
  duplicate?: boolean;
  summary?: string[];
  log?: string[];
};

export function pactExtensionVersion(): string {
  if (typeof document === "undefined") return "";
  return document.documentElement.dataset.sukhnaPact || "";
}

/** Sends the job to the extension; resolves with the final status (done / failed). */
export function postStockInward(job: PactStockInwardJob, onStatus: (s: PactStatus) => void, timeoutMs = 6 * 60 * 1000): Promise<PactStatus> {
  return new Promise((resolve) => {
    if (!pactExtensionVersion()) {
      const s: PactStatus = { jobId: job.jobId, state: "failed", message: "The Sukhna PACT Poster extension is not installed in this Chrome." };
      onStatus(s); resolve(s); return;
    }
    let finished = false;
    const finish = (s: PactStatus) => { if (finished) return; finished = true; window.removeEventListener("message", onMsg); clearTimeout(timer); resolve(s); };
    const onMsg = (ev: MessageEvent) => {
      const d = ev.data;
      if (ev.source !== window || !d || d.sukhnaPactReply !== "status" || d.jobId !== job.jobId) return;
      const s = d as PactStatus;
      onStatus(s);
      if (s.state === "done" || s.state === "failed") finish(s);
    };
    const timer = setTimeout(() => {
      const s: PactStatus = { jobId: job.jobId, state: "failed", message: "No answer from PACT for 6 minutes. Check the PACT tab before trying again." };
      onStatus(s); finish(s);
    }, timeoutMs);
    window.addEventListener("message", onMsg);
    window.postMessage({ sukhnaPact: "post", job }, "*");
  });
}

/** "2026-12-16" -> "16/12/2026" */
export const isoToDMY = (v: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v || ""); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; };
/** "16-Dec-2026" (bill.dateFull) -> "16/12/2026" */
export const dateFullToDMY = (v: string) => {
  const M = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const m = /^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{4})$/.exec((v || "").trim());
  if (!m) return "";
  const mi = M.indexOf(m[2].toLowerCase());
  return mi < 0 ? "" : `${m[1].padStart(2, "0")}/${String(mi + 1).padStart(2, "0")}/${m[3]}`;
};

/** PACT Stock Inward voucher number saved on a bill ("26-27/2851" from the form -> "STI-26-27/2851"). "" when none. */
export const billVoucher = (items: { pactDocNo?: string }[]): string => {
  const raw = (items.find((it) => it.pactDocNo)?.pactDocNo || "").trim();
  if (!raw) return "";
  return /^\d{2}-\d{2}\/\d+$/.test(raw) ? `STI-${raw}` : raw;
};

// ---------------------------------------------------------------- PACT helper on THIS PC (owner 2026-12-16)
// "Post to PACT must open Chrome on the same PC, no server, no other system, no extension."
// pact-worker/run-si-helper.bat runs `node si_agent.js --local` on this PC; it listens on 127.0.0.1:8791
// only. This page sends it the bill; the helper opens the Stock Inward Chrome window on this PC, posts
// in PACT web and presses Save & Barcode (PACT prints the labels on this PC's label printer).
export const LOCAL_HELPER = "http://127.0.0.1:8791";
export const HELPER_ZIP = "/extension/sukhna-pact-helper.zip";
export type LocalResult = { ok?: boolean; posted?: boolean; unsure?: boolean /* Save was pressed but PACT did not confirm: it may be saved */; labelsOnly?: boolean; docNo?: string; docNoConfirmed?: boolean; packs?: string; packWrong?: string; qtys?: string /* quantities read back from the saved voucher */; qtyWrong?: string; verified?: boolean /* the voucher was opened again in PACT and is this bill */; verifyWhy?: string; expectedNo?: string; error?: string; labels?: string; labelUrl?: string; labelVia?: string; labelTo?: string; labelCount?: number; batches?: { line: number; batch: string; mfg: string; exp: string }[]; log?: string[] };

/** { host } when the helper answers on this PC, else null. */
export async function localHelper(): Promise<{ host: string; running: number } | null> {
  try {
    const r = await fetch(`${LOCAL_HELPER}/ping`, { cache: "no-store", signal: AbortSignal.timeout(2500) });
    const d = await r.json();
    return d && d.ok ? { host: d.host, running: d.running || 0 } : null;
  } catch { return null; }
}

/** Runs a Stock Inward post (or job.mode "labels" reprint) through the helper on this PC. */
export async function runLocal(job: object, onStep: (s: string) => void, timeoutMs = 8 * 60 * 1000): Promise<LocalResult> {
  let id = 0;
  try {
    const r = await (await fetch(`${LOCAL_HELPER}/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ job }) })).json();
    if (!r.ok) return { ok: false, error: r.error || "the PACT helper refused the bill" };
    id = r.id;
  } catch { return { ok: false, error: "the PACT helper on this PC did not answer" }; }
  const until = Date.now() + timeoutMs;
  let misses = 0;
  while (Date.now() < until) {
    await new Promise((res) => setTimeout(res, 1000));
    try {
      const d = await (await fetch(`${LOCAL_HELPER}/job/${id}`, { cache: "no-store" })).json();
      misses = 0;
      if (d.step) onStep(d.step);
      if (d.state === "done" || d.state === "failed") return { ...(d.result || {}), ok: d.state === "done" && !!(d.result && d.result.ok) };
    } catch {
      if (++misses > 20) return { ok: false, error: "the PACT helper window was closed while posting: check PACT before trying again" };
    }
  }
  return { ok: false, error: "no answer from PACT for 8 minutes: check PACT before trying again" };
}

export type PactSiLine = { code: string; name: string; level: string; unit: string; qty: number; baseQty: number; baseUnit: string; batch: string; mfg: string; exp: string; packUnit: string; labels: number; value: number };
export type PactSiVoucher = { docNo: string; docDate: string; supplier: string; billNo: string; billDate: string; deliveryDate: string; value: number; labels: number; lines: PactSiLine[] };
export type PactSiList = { ok: boolean; error?: string; range?: string; rows?: number; vouchers?: PactSiVoucher[] };

/** Reads every Stock Inward voucher from PACT (its "List Of Stock Inward Reports Detailed") through the helper on this PC. */
export async function fetchPactStockInward(onStep: (s: string) => void, from = ""): Promise<PactSiList> {
  let id = 0;
  try {
    const r = await (await fetch(`${LOCAL_HELPER}/list${from ? `?from=${encodeURIComponent(from)}` : ""}`, { method: "POST" })).json();
    if (!r.ok) return { ok: false, error: r.error || "the PACT helper refused" };
    id = r.id;
  } catch { return { ok: false, error: "helper" }; }
  const until = Date.now() + 5 * 60 * 1000;
  let misses = 0;
  while (Date.now() < until) {
    await new Promise((res) => setTimeout(res, 1000));
    try {
      const d = await (await fetch(`${LOCAL_HELPER}/job/${id}`, { cache: "no-store" })).json();
      misses = 0;
      if (d.step) onStep(d.step);
      if (d.state === "done") return d.result as PactSiList;
      if (d.state === "failed") return { ok: false, error: (d.result && d.result.error) || "PACT stopped" };
    } catch { if (++misses > 20) return { ok: false, error: "the PACT helper window was closed" }; }
  }
  return { ok: false, error: "PACT did not answer within 5 minutes" };
}
