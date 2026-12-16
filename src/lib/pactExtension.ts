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
