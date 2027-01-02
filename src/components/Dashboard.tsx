"use client";

import React, { Fragment, startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Bill, Item } from "@/lib/types";
import { byHsnPrice, byHsnAlone, wrongKind, byPrice, usualPack, fromEarlier, fromLines, type Bought } from "@/lib/knownUnits";
import { expiryFor, provenByLife, type ShelfLife } from "@/lib/shelfLife";
import { billToReopen, refreshIfOutdated } from "@/lib/freshPage";
import { packForPact, packLabels, packsOf, withPacks, type PackText } from "@/lib/packing";
import DateInput from "@/components/DateInput";
import { afterReread, reread, addDates, expState, fromVoucher, isStamp, pairLines, stampDates, voucherDates, localDay, mfgState, readDates, rowQty, rowsToSave, sameLine, startBatches, type BatchRow, type DateState } from "@/lib/billDates";
import { isoDate } from "@/lib/purchaseInvoice";
import { validate, allUploaded, canUpload, billChecksOff, cleared, BUYER_GST, BUYER_NAME } from "@/lib/validate";
import type { BillHistory } from "@/lib/stockHistory";
import { nextForDrive, type Tries } from "@/lib/driveRetry";
import { confirmedCode, leftBefore, confirmedSupplier, exactProduct } from "@/lib/confirmedPicks";
import { hsnKey, BILL_NAMES, aliasOf, keyOf, shareWord, type LineMatch } from "@/lib/historyMatch";
import { billOfVoucher, billsWithoutVoucher, photoName, photoOf, photoPage, vouchersOfBill, PHOTO_DIR, type Found } from "@/lib/voucherBill";
import { PactSynced, checkPactNow, usePactPosts, usePactReportAt, useWatchPact } from "@/components/PactLive";
import { packed, withPosts } from "@/lib/pactLive";
import { batchFactor, isManual, qtyInUnit, qtyMoney, qtyToConfirm, savedDiffers, setQty } from "@/lib/purchaseQty";
import { linesOnItems, patchesFrom, postedRow, surelyThis, type PactVoucher, type PostedLine } from "@/lib/postedLines";
import { resolveLine, productByName, productByCode, activeByCode, isInactive, productCode, matchProduct, canonUnit, ALL_UNITS, CATALOG, setCatalog, fromLiveMaster, catalogVersion, idealWarehouse, candidates, type PactLine, type PactProduct } from "@/lib/pact";
import { chargeGstRate } from "@/lib/charges";
import { vendorGstin } from "@/lib/buyer";
import { sameInvoice, type LibEntry } from "@/lib/billLibrary";
import { repeatBill, sameBill } from "@/lib/sameBill";
import { convFactor, lineFactor, needsCount, pactPack, type LevelMap } from "@/lib/units";
import { inr, inrShort } from "@/lib/format";
import { supabase } from "@/lib/supabaseClient";
import { rowToBill, billToRow } from "@/lib/data";
import { DUPLICATE_NOTE, isEmailBill } from "@/lib/emailBill";
import { batchParts } from "@/lib/siBatches";
import { SI_CHECKS, SI_ALWAYS, setChecksOff, checkOn, stampSeen, stampsOn } from "@/lib/siChecks";
import { Icon } from "./icons";
import BillLibrary, { readRecords, vendorOf } from "./BillLibrary";
import { TileInfoButton } from "./TileInfo";
import OutletStockScan from "./OutletStockScan";
import { createPortal } from "react-dom";
import { noRate } from "@/lib/slip";
import PRICE_CHART from "@/lib/price-chart.json";
import { addPactSuppliers, matchSupplier, otherCompany, ALL_SUPPLIERS, PRINTED_NAME_BY_GST } from "@/lib/suppliers";
const normGstKey = (g: string) => String(g || "").replace(/\s+/g, "").toUpperCase();
import { openPactWindow, pactRemembered, setUpPact, runInPact, listInPact, LABEL_LAYOUTS, getLabelLayout, setLabelLayout, labelsLib, warmPact } from "@/lib/pactInPage";
import { billVoucher, isoToDMY, dateFullToDMY, postStockInward, pactExtensionVersion, EXTENSION_ZIP, type PactSiVoucher, type PactStockInwardJob, type PactStockInwardItem } from "@/lib/pactExtension";

type SalesOrder = { id: string; name: string; at: number; sheets: { name: string; rows: (string | number | null)[][] }[] };

const MC = ["#0ea5a3", "#6366f1", "#0284c7", "#d97706", "#e11d48", "#7c3aed", "#059669", "#db2777", "#0891b2", "#4f46e5"];
const initials = (n: string) =>
  (n.replace(/\b(pvt|ltd|private|limited|&|\.|-|enterprises|packaging|packagings|india|p)\b/gi, "").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || n.slice(0, 2).toUpperCase());

function billText(b: Bill): string {
  const v = validate(b);
  const L: string[] = [];
  L.push("=".repeat(57), "INVOICE — " + b.vendor, "=".repeat(57));
  L.push("Invoice Number : " + b.invoice);
  L.push("Invoice Date   : " + b.dateFull);
  L.push("Vendor GSTIN   : " + b.vendorGst);
  L.push("Billed To      : " + b.buyer + " · " + b.buyerGst, "");
  L.push("LINE ITEMS", "-".repeat(57));
  b.items.forEach((it, i) => {
    L.push("Item #" + (i + 1));
    L.push("  Item          : " + it.name);
    L.push("  HSN           : " + it.hsn);
    L.push("  Quantity      : " + it.qty + " " + it.uom);
    L.push("  Price         : " + (it.price ?? "—"));
    L.push("  Net Amount    : " + inr(it.net));
    L.push("  Tax Rate      : " + it.taxRate);
    L.push("  GST Amount    : " + inr(it.gst));
    L.push("  Gross Amount  : " + inr(it.gross), "");
  });
  L.push("Taxable Value  : " + inr(b.taxable));
  L.push("GST Amount     : " + inr(b.gstTotal));
  L.push("Round Off      : " + b.roundOff);
  L.push("Grand Total    : " + inr(b.grandTotal), "");
  L.push("VALIDATION (3 checks)", "-".repeat(57));
  v.checks.forEach((c) => L.push(`[${c.status === "pass" ? "OK " : c.status === "fail" ? "ERR" : "N/A"}] ${c.label} — ${c.detail}`));
  L.push("", "STATUS: " + (v.status === "OK" ? "OK" : "ERROR — needs review"));
  return L.join("\n");
}

export default function Dashboard({ initialBills, initialView = "home" }: { initialBills: Bill[]; initialView?: "home" | "outletscan" }) {
  const [bills, setBills] = useState<Bill[]>(initialBills);
  const billsRef = useRef<Bill[]>([]);
  billsRef.current = bills;
  const [filter, setFilter] = useState<"all" | "ok" | "err" | "up">("all");
  const [search, setSearch] = useState("");
  const [modalId, setModalId] = useState<number | null>(null);
  const [pactId, setPactId] = useState<number | null>(null);
  const [billsRead, setBillsRead] = useState(false);
  const openBill = useRef<number | null>(null);   // the bill open in the PACT, print or edit window: left alone meanwhile
  const [pmOpen, setPmOpen] = useState(false);
  const [smOpen, setSmOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);   // the bill open in the Edit window
  const openAdd = useRef<(m: "choose" | "upload" | "add") => void>(() => {});   // the Add bill windows, see AddBillFlow
  // Stock Inward Chrome extension (owner 2026-12-16): download + install steps, and whether this Chrome has it.
  // Stock Inward Chrome extension (owner 2026-12-16 17:08): when THIS Chrome has it, posting happens here
  // (new PACT window, Remember me, Save & Barcode, print here); otherwise the robot PC posts.
  const [extOpen, setExtOpen] = useState(false);
  const [extVer, setExtVer] = useState("");
  useEffect(() => { const t = setTimeout(() => setExtVer(pactExtensionVersion()), 400); return () => clearTimeout(t); }, []);
  const [pactListOpen, setPactListOpen] = useState(false);
  // Stock Inward pages (owner 2026-12-18): home (See all bills / Add bill) -> bills (PACT list, print) or
  // inbox (the bills entered here, as before). The heavy inbox is only drawn when it is opened.
  const [siPage, setSiPage] = useState<"home" | "bills" | "inbox">("home");
  const [labelSetupOpen, setLabelSetupOpen] = useState(false);
  const [flowOpen, setFlowOpen] = useState(false);
  const [soCreateOpen, setSoCreateOpen] = useState(false);
  const [priceOpen, setPriceOpen] = useState(false);
  const [exportedSO, setExportedSO] = useState<Set<string>>(new Set());
  const [priceVer, setPriceVer] = useState(0);
  const [printedIds, setPrintedIds] = useState<Set<number>>(new Set());
  const [printId, setPrintId] = useState<number | null>(null);
  const [view, setView] = useState<"home" | "stock" | "sales" | "salesorder" | "outletscan">(initialView);
  const [salesOrders, setSalesOrders] = useState<SalesOrder[]>([]);
  const [soActive, setSoActive] = useState<string | null>(null);
  const soInputRef = useRef<HTMLInputElement | null>(null);
  const persistSO = (list: SalesOrder[]) => { try { window.localStorage.setItem("sf_sales_orders", JSON.stringify(list)); } catch { /* ignore */ } };
  // A page opened before the last update refreshes itself when a bill is opened for PACT, and opens that bill again.
  useEffect(() => { const id = billToReopen(); if (id) { setView("stock"); setSiPage("inbox"); setPactId(id); } }, []);
  useEffect(() => { if (pactId != null) void refreshIfOutdated(pactId); }, [pactId]);
  // Deep link: open the app directly on the Sales Order screen (used by the
  // installed Android app / "Add to Home screen" — start_url is /?app=so).
  useEffect(() => {
    try {
      const a = (new URLSearchParams(window.location.search).get("app") || "").toLowerCase();
      if (a === "so" || a === "salesorder" || a === "sales-order") setView("salesorder");
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    try { const raw = window.localStorage.getItem("sf_so_exported"); if (raw) setExportedSO(new Set(JSON.parse(raw))); } catch { /* ignore */ }
    if (loadStoredPrices()) setPriceVer((v) => v + 1);
    try { const raw = window.localStorage.getItem("sf_sales_orders"); if (raw) { const c = dedupeSO(JSON.parse(raw) as SalesOrder[]); setSalesOrders(c); persistSO(c); setSoActive((a) => a ?? c[0]?.id ?? null); } } catch { /* ignore */ }
    if (!supabase) return;
    (async () => {
      try {
        const { data, error } = await supabase.from("sales_orders").select("id,name,created_at,sheets").order("created_at", { ascending: false });
        if (!error && data) {
          const list: SalesOrder[] = data.map((r: any) => ({ id: String(r.id), name: r.name, at: new Date(r.created_at).getTime(), sheets: (r.sheets as SalesOrder["sheets"]) || [] }));
          const dl = dedupeSO(list); setSalesOrders(dl); persistSO(dl); setSoActive((a) => a ?? dl[0]?.id ?? null);
        }
      } catch { /* table not set up yet */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function markExported(o: SalesOrder) {
    downloadOrderXlsx(o);
    setExportedSO((prev) => { const n = new Set(prev); n.add(o.id); try { window.localStorage.setItem("sf_so_exported", JSON.stringify(Array.from(n))); } catch { /* ignore */ } return n; });
    ping(`"${o.name}" exported — an Excel was downloaded. Upload it to PACT, then run Status check.`);
  }
  async function addSalesOrder(name: string, sheets: SalesOrder["sheets"]) {
    if (salesOrders.some((o) => (o.name || "").trim().toLowerCase() === name.trim().toLowerCase())) {
      ping(`A sales order named "${name}" is already added — duplicates aren't allowed.`);
      return;
    }
    const tmp: SalesOrder = { id: "local-" + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36), name, at: Date.now(), sheets };
    setSalesOrders((prev) => { const n = [tmp, ...prev]; persistSO(n); return n; });
    setSoActive(tmp.id);
    if (!supabase) return;
    try {
      const { data, error } = await supabase.from("sales_orders").insert({ name, sheets }).select("id,created_at").single();
      if (!error && data) {
        const rid = String((data as any).id);
        setSalesOrders((prev) => { const n = prev.map((o) => (o.id === tmp.id ? { ...o, id: rid, at: new Date((data as any).created_at).getTime() } : o)); persistSO(n); return n; });
        setSoActive(rid);
      } else {
        ping("Saved on this device. Run the one-time sales_orders table setup to sync to Supabase.");
      }
    } catch { ping("Saved on this device (Supabase sales_orders table not set up yet)."); }
  }
  async function removeSalesOrder(id: string) {
    setSalesOrders((prev) => { const next = prev.filter((x) => x.id !== id); persistSO(next); setSoActive((a) => (a === id ? (next[0]?.id ?? null) : a)); return next; });
    ping("Sales order removed.");
    if (supabase && /^\d+$/.test(id)) { try { await supabase.from("sales_orders").delete().eq("id", Number(id)); } catch { /* ignore */ } }
  }
  const [stampVer, setStampVer] = useState<Record<string, StampCheck & { status: "checking" | "done" }>>({});
  // Validation switches (owner 2026-12-24): double-click the profile photo. One setting for every PC, read again every minute.
  const [checksOff, setOff] = useState<string[]>([]);
  const [checksAt, setChecksAt] = useState<Record<string, string>>({});
  const [checksOpen, setChecksOpen] = useState(false);
  const applyOff = (keys: string[], at?: Record<string, string>) => { setChecksOff(keys); setOff((p) => (p.join() === keys.join() ? p : keys)); if (at) setChecksAt(at); };
  useEffect(() => {
    let live = true;
    const load = () => fetch("/api/si-checks", { cache: "no-store" }).then((x) => x.json()).then((d) => { if (live && d && d.ok) applyOff(d.off || [], d.changed); }).catch(() => {});
    load();
    const t = setInterval(load, 60000);
    return () => { live = false; clearInterval(t); };
  }, []);
  const [modalTab, setModalTab] = useState<"scan" | "data">("scan");
  const [toast, setToast] = useState<{ msg: string; show: boolean }>({ msg: "", show: false });
  // PACT's current product master replaces the copy bundled with the code (lib/pact.ts): when the page opens, and
  // again after "Sync product master from PACT". 0 = it could not be read, and the list in use stays.
  const [, setPmVer] = useState(0);
  const [pmSync, setPmSync] = useState(0);   // when the sync that is running began
  const [, pmTick] = useState(0);
  const loadMaster = async (fresh = false): Promise<number> => {
    try {
      const d = await (await fetch("/api/product-master" + (fresh ? "?fresh=1" : ""), { cache: "no-store" })).json();
      if (d && d.ok && d.source === "pact-live" && setCatalog(fromLiveMaster(d.products))) { setPmVer(catalogVersion()); return CATALOG.length; }
    } catch { /* the list in use stays */ }
    return 0;
  };
  useEffect(() => { loadMaster(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!pmSync) return; const t = setInterval(() => pmTick((x) => x + 1), 1000); return () => clearInterval(t); }, [pmSync]);

  // Pull live data from Supabase if configured; otherwise stay on seed data.
  useEffect(() => {
    if (!supabase) return;
    (async () => {
      const { data, error } = await supabase.from("bills").select("*").order("id", { ascending: false });
      if (!error && data && data.length) { setBills(data.map(rowToBill)); setBillsRead(true); }
    })();
    // Bills that arrive by email, and bills posted on another computer, show up without reloading the page.
    let busy = false;
    const look = async () => { if (busy || document.hidden) return; busy = true; try { await fetchNewBills(); } catch { /* next time */ } busy = false; };
    const t = window.setInterval(look, 15000);
    document.addEventListener("visibilitychange", look);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, []);

  // Adds bills saved since the page opened, and marks those posted on another computer meanwhile. Only a short list of numbers is read;
  // the whole bill only for these. Other bills on screen are left alone, so nothing being edited changes.
  async function fetchNewBills(): Promise<number | null> {
    if (!supabase) return null;
    const cut = () => AbortSignal.timeout(12000);
    const short = await supabase.from("bills").select("id,up:items->0->uploaded").order("id", { ascending: false }).limit(200).abortSignal(cut());
    if (short.error || !short.data) return null;
    const have = new Map(billsRef.current.map((b) => [b.id, b]));
    const want = (short.data as { id: number; up: unknown }[]).filter((r) => { const b = have.get(r.id); return !b || (r.up === true && !b.items[0]?.uploaded && openBill.current !== r.id); }).map((r) => r.id);
    if (!want.length) return 0;
    const { data, error } = await supabase.from("bills").select("*").in("id", want).order("id", { ascending: false }).abortSignal(cut());
    if (error || !data) return null;
    const read = data.map(rowToBill), fresh = read.filter((b) => !have.has(b.id)), posted = new Map(read.filter((b) => have.has(b.id) && allUploaded(b)).map((b) => [b.id, b]));
    if (read.length) setBills((prev) => [...fresh.filter((b) => !prev.some((p) => p.id === b.id)), ...prev.map((b) => posted.get(b.id) || b)]);
    return fresh.length;
  }
  async function refreshBills() {
    const n = await fetchNewBills();
    ping(n == null ? "Could not check for new bills." : n ? `${n} new bill${n > 1 ? "s" : ""}` : "No new bills");
  }

  function ping(msg: string, ms = 2300) {
    setToast({ msg, show: true });
    window.setTimeout(() => setToast((t) => (t.msg === msg ? { ...t, show: false } : t)), ms); // a newer message stays its own time
  }

  // Read an uploaded Sales Order spreadsheet (xlsx/xls/csv) fully in the browser
  // and show every column and row exactly as in the file.
  async function onSalesOrderFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const XLSX = await import("xlsx");
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array" });
      const sheets = wb.SheetNames.map((sn) => ({
        name: sn,
        rows: XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: "", raw: false, blankrows: false }) as (string | number | null)[][],
      }));
      await addSalesOrder(file.name, sheets);
      setView("sales");
      ping(`Sales order "${file.name}" saved — ${sheets[0]?.rows.length ?? 0} rows.`);
    } catch (err) {
      ping("Couldn't read that file — upload a valid Excel (.xlsx / .xls) or CSV.");
    } finally {
      e.target.value = "";
    }
  }

  // Manually add a bill to the dashboard (same shape as the seed bills), so it
  // lands in the Invoice Inbox and flows through verify -> Upload to PACT -> Print.
  async function addBill(nb: Bill) {
    setBills((prev) => [nb, ...prev]);
    setFilter("all"); setSearch("");   // a tab or search left on must not hide the new bill
    ping(`Bill added — ${nb.vendor} · ${nb.invoice}.`);
    if (!supabase) return;
    try {
      // insert, never overwrite: if the number was taken meanwhile (a bill by email, or someone else adding one),
      // this bill moves to the next free number.
      let id = nb.id;
      let { error } = await supabase.from("bills").insert(billToRow(nb));
      for (let i = 0; error?.code === "23505" && i < 5; i++) {
        const { data } = await supabase.from("bills").select("id").order("id", { ascending: false }).limit(1);
        id = (data?.[0]?.id ?? id) + 1;
        ({ error } = await supabase.from("bills").insert(billToRow({ ...nb, id })));
      }
      if (error) ping("Saved on this device only — database rejected it: " + error.message);
      else if (id !== nb.id) {
        setBills((prev) => prev.map((b) => (b.id === nb.id ? { ...b, id } : b)));
        setPactId((p) => (p === nb.id ? id : p));
      }
      if (!error) storeBillFile({ ...nb, id });
    } catch { ping("Added on this device (couldn't reach Supabase)."); }
  }

  /**
   * A bill from the Online Bill Library (owner 2026-12-28): added only after the database was asked whether it is there, and
   * the page changes only after the database has it. Two people at the same moment: the database takes a Drive file (and
   * page) once, index bills_library_scan_once. Returns what went wrong, or "".
   */
  async function addLibraryBill(nb: Bill): Promise<string> {
    if (!supabase) return "The database is not connected, so the bill was not added.";
    const there = "is in the dashboard already, so it was not added again.";
    let recs;
    try { recs = await readRecords(); } catch { return "The dashboard's records could not be checked, so the bill was not added. Check the internet and press it again."; }
    if (recs.some((x) => x.scanUrl && x.scanUrl === nb.scanUrl)) { fetchNewBills(); return `This file ${there}`; }
    const same = sameInvoice({ ...nb, id: -1 }, recs, vendorOf);
    if (same) { fetchNewBills(); return `Invoice ${same.invoice} of ${same.vendor} (${same.dateFull}) ${there}`; }
    let id = recs.reduce((m, x) => Math.max(m, x.id), 0) + 1;
    for (let i = 0; i < 6; i++) {
      let error: { code?: string; message?: string } | null;
      try { ({ error } = await supabase.from("bills").insert(billToRow({ ...nb, id }))); } catch (e) { error = { message: String(e) }; }
      if (!error) break;
      if (error.code === "23505" && /bills_library_scan_once/.test(error.message || "")) { fetchNewBills(); return "This bill is in the dashboard: it was added a moment ago, here or on another computer. It was not added a second time. Close this window to see it."; }
      if (error.code === "23505") {   // only the bill's running number was taken meanwhile
        const { data } = await supabase.from("bills").select("id").order("id", { ascending: false }).limit(1);
        id = (data?.[0]?.id ?? id) + 1;
        if (i === 5) return "The bill was not added: the database is busy. Press it again.";
        continue;
      }
      // No clear answer: it may be saved. Looked up, never simply sent again.
      try {
        let now: Awaited<ReturnType<typeof readRecords>> | null = null;
        for (let n = 0; !now && n < 4; n++) { if (n) await new Promise((z) => setTimeout(z, 1500)); now = await readRecords().catch(() => null); }
        if (!now) throw new Error("not known");
        const got = now.find((x) => x.scanUrl === nb.scanUrl);
        if (!got) return `The bill was not added${error.code ? ": " + error.message : " (no answer from the database)"}. Press it again.`;
        id = got.id; break;
      } catch { return "No answer from the database, so it is not known whether the bill was added. Go back to the library: it shows Added to Dashboard when it was."; }
    }
    const done = { ...nb, id };
    setBills((prev) => (prev.some((b) => b.id === id) ? prev : [done, ...prev]));
    setFilter("all"); setSearch("");
    ping(`Bill added — ${nb.vendor} · ${nb.invoice}.`);
    storeBillFile(done);
    return "";
  }

  // A copy of the added bill's scan in BILL_INVOICE_ROOT_LOCATION, and in Google Drive when that is set up: financial year / vendor / month / date_invoice.
  // Returns what went wrong in Google Drive, or "". done = the words the message starts with.
  async function storeBillFile(b: Bill, done = "Bill added.", quiet = false): Promise<string> {
    if (b.items[0]?.driveLib) return "";   // picked from the Online Bill Library: the original is in Google Drive already
    const d = /^(\d{2})-(\w{3})-(\d{4})$/.exec(b.dateFull || "");
    const month = d ? MONTHS.indexOf(d[2]) + 1 : 0;
    if (!b.scanUrl || !d || !month) return !b.scanUrl ? "This bill has no photo or PDF to save." : "The bill has no date, so its folder is not known. Correct it with Edit.";
    let r: { ok?: boolean; file?: string; error?: string; reason?: string; drive?: { ok: boolean; qa?: boolean; url?: string; error?: string } } = {};
    try {
      r = await (await fetch("/api/bill-file", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scanUrl: b.scanUrl, posted: b.items.length > 0 && b.items.every((it) => it.uploaded), vendor: b.vendor, invoice: b.invoice, date: `${d[3]}-${String(month).padStart(2, "0")}-${d[1]}` }) })).json();
    } catch { /* reported below */ }
    if (r.reason === "network") return "The Google Drive copy is saved by itself when the dashboard is open on the factory internet.";
    if (r.reason === "cloud") return "Google Drive is not set up on this website yet."; // it has no bills folder either
    // Only the Drive fields are written, on the bill as it is in the database now: another computer may have posted it meanwhile.
    if (r.drive?.ok) await patchFresh(b.id, { driveUrl: r.drive.url || "saved", driveTest: r.drive.qa || undefined, drivePosted: b.items.every((it) => it.uploaded) || undefined });
    const good = [r.ok && r.file ? r.file : "", r.drive?.ok ? (r.drive.qa ? "Google Drive, folder QA_TESTING_DATA (test data)" : "Google Drive") : ""].filter(Boolean).join(" and in ");
    const bad = [r.ok ? "" : "Not saved in the bills folder: " + (r.error || "no answer from the app."), r.drive && !r.drive.ok ? "Not saved in Google Drive: " + (r.drive.error || "no answer.") : ""].filter(Boolean).join(" ");
    if (!quiet) ping([done, good && `File saved: ${good}.`, bad].filter(Boolean).join(" "), bad ? 10000 : 6000);
    return r.drive ? (r.drive.ok ? "" : r.drive.error || "Google Drive did not answer.") : r.ok ? "Google Drive is not set up here." : r.error || "No answer from the app.";
  }

  // First-line fields written onto the bill as it is in the database now, not as this page last saw it.
  function patchFresh(id: number, patch: Partial<Item>) { const p = saves.current.then(() => patchNow(id, patch)); saves.current = p.catch(() => {}); return p; }
  async function patchNow(id: number, patch: Partial<Item>) {
    try {
      if (supabase) {
        const { data } = await supabase.from("bills").select("*").eq("id", id).maybeSingle();
        const items = data?.items as Item[] | undefined;
        if (data && items?.length) {
          const next = items.map((it, i) => (i ? it : { ...it, ...patch }));
          await supabase.from("bills").update({ items: next }).eq("id", id);
          setBills((prev) => prev.map((b) => (b.id === id ? rowToBill({ ...data, items: next }) : b)));
          return;
        }
      }
    } catch { /* kept on this page below */ }
    setBills((prev) => prev.map((b) => (b.id === id ? { ...b, items: b.items.map((it, i) => (i ? it : { ...it, ...patch })) } : b)));
  }

  /** Just before PACT saves: marks the bill as being saved, in one step in the database, so that only one computer (or tab) can do it.
   *  "" = go ahead. The mark stays until PACT's answer is known, also when the page is refreshed or the internet goes. */
  function claimPost(b: Bill, supplier: string, looked: boolean, cancelled: string[]): Promise<{ why: string; unsure?: boolean; held?: boolean }> {
    const p = saves.current.then(async () => {
      if (!supabase) return { why: "" };
      const cut = () => AbortSignal.timeout(15000), offline = "the bill could not be checked in the database just before saving, so nothing was posted. Check the internet and press it again";
      const { data, error } = await supabase.from("bills").select("*").eq("id", b.id).abortSignal(cut()).maybeSingle();
      const items = (data?.items as Item[] | null) || [], was = items[0]?.pactSaving, doc = items.find((it) => it.pactDocNo)?.pactDocNo;
      if (error || !data || !items.length) return { why: offline };
      if (data.voided || items.every((it) => it.uploaded)) return { why: `this bill was ${doc ? `posted as ${doc}` : "posted or voided"} on another computer meanwhile. Refresh the page` };
      if (was && !looked) return { why: "this bill is being saved in PACT from another computer or tab. Look in PACT for it first", unsure: true };
      const next = items.map((it, i) => (i ? it : { ...it, pactSaving: new Date().toISOString() }));
      const q = supabase.from("bills").update({ items: next }).eq("id", b.id);
      const r = await (was ? q.eq("items->0->>pactSaving", was) : q.is("items->0->>pactSaving", null)).select("id").abortSignal(cut());
      if (r.error) return { why: offline, held: true };   // it may have been written: taken back by the caller
      if (!r.data?.length) return { why: "this bill is being saved in PACT from another computer or tab. Look in PACT for it first", unsure: true };
      setBills((prev) => prev.map((x) => (x.id === b.id ? rowToBill({ ...data, items: next }) : x)));
      // Another copy of the same paper bill, posted or being saved meanwhile. Looked up after the mark, so two copies never pass together.
      const o = await supabase.from("bills").select("*").neq("id", b.id).order("id", { ascending: false }).limit(300).abortSignal(cut());
      if (o.error) return { why: offline, held: true };
      const me = { ...asCopy(b), supplier };
      for (const x of (o.data || []).map(rowToBill)) {
        if (!repeatBill(me, asCopy(x))) continue;
        const d = checkOn("inPact") ? x.items.find((it) => it.uploaded && it.pactDocNo && !cancelled.includes(it.pactDocNo))?.pactDocNo : "";
        if (d) return { why: `another copy of this bill is in PACT already as ${d}`, held: true };
        if (x.items[0]?.pactSaving && !x.items.every((it) => it.uploaded) && !looked) return { why: "another copy of this bill is being saved in PACT. Look in PACT for it first", unsure: true, held: true };
      }
      return { why: "", held: true };
    }).catch(() => ({ why: "the bill could not be checked in the database just before saving, so nothing was posted. Check the internet and press it again", held: true }));
    saves.current = p.then(() => {}, () => {});
    return p;
  }

  // Bills not in Google Drive yet are saved there by themselves, one at a time, and tried again later when that fails
  // (owner 2026-12-26). It never touches PACT. The Drive script gives the same file back when it is there already.
  const billsNow = useRef(bills); billsNow.current = bills;
  useEffect(() => {
    let on = true, busy = false, set: { drive: boolean; qa: boolean } | null = null;
    const tries: Tries = new Map();
    const turn = async () => {
      if (busy || !on || document.hidden) return;
      busy = true;
      try {
        if (!set) { const d = await (await fetch("/api/bill-file", { cache: "no-store" })).json(); set = { drive: !!d.drive, qa: !!d.qa }; }
        const b = set.drive ? nextForDrive(billsNow.current, tries, Date.now(), set.qa) : undefined;
        if (b) {
          const err = await storeBillFile(b, "", true);
          tries.set(b.id, { n: (tries.get(b.id)?.n || 0) + 1, at: Date.now() });
          if (err) console.warn("Google Drive, bill " + b.id + ": " + err);
        }
      } catch { /* next turn */ } finally { busy = false; }
    };
    const t = setInterval(turn, 15000);
    return () => { on = false; clearInterval(t); };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  // A bill corrected with Edit. Refused once anything of it is in PACT, also when that was done on another computer.
  // Returns what went wrong, or "".
  async function saveEdit(nb: Bill): Promise<string> {
    const old = bills.find((x) => x.id === nb.id);
    if (!old || !canEdit(old)) return "This bill is already posted or voided, so it can't be changed.";
    if (supabase) {
      try {
        const { data, error } = await supabase.from("bills").select("voided,items").eq("id", nb.id).maybeSingle();
        if (error) return "Not saved: " + error.message;
        if (data && (data.voided || (data.items as Item[] | null)?.some((it) => it.uploaded))) return "This bill was posted or voided on another computer meanwhile. Refresh the page.";
        const saved = await supabase.from("bills").update(billToRow(nb)).eq("id", nb.id).eq("voided", false).select("id");
        if (saved.error || !saved.data?.length) return "Not saved" + (saved.error ? ": " + saved.error.message : ". Refresh the page and try again.");
      } catch { return "Not saved: the database could not be reached. Try again."; }
    }
    setBills((prev) => prev.map((x) => (x.id === nb.id ? nb : x)));
    ping(`${nb.vendor} · ${nb.invoice}: changes saved.`);
    if (nb.scanUrl && (old.vendor !== nb.vendor || old.invoice !== nb.invoice || old.dateFull !== nb.dateFull)) storeBillFile(nb, "Changes saved."); // its folder or file name is another one now
    return "";
  }

  // A save that fails (no internet) is tried again with the bill as it is by then, so a posted bill never stays unmarked.
  // Saves go one after the other. A page left open since before the bill was posted on another computer
  // must not write its old copy over the "posted" mark, or the bill could be posted a second time (owner 2026-12-26).
  const saves = useRef<Promise<unknown>>(Promise.resolve());
  function persist(b: Bill, n = 0) { const p = saves.current.then(() => save(b, n)); saves.current = p.catch(() => {}); return p; }
  async function save(b: Bill, n: number) {
    if (!supabase) return;
    let bad = false;
    try {
      const { data } = await supabase.from("bills").select("*").eq("id", b.id).maybeSingle();
      const there = (data?.items as Item[] | undefined) || [];
      if (there.length && there.every((it) => it.uploaded) && !b.items.every((it) => it.uploaded)) {
        setBills((prev) => prev.map((x) => (x.id === b.id ? rowToBill(data) : x)));
        ping(`${b.vendor} · ${b.invoice} was already posted on another computer. This page now shows it as posted.`);
        return;
      }
      const keep = there[0]?.pactSaving && !b.items[0]?.pactSaving && !b.items.every((it) => it.uploaded);
      const nb = keep ? { ...b, items: b.items.map((it, i) => (i ? it : { ...it, pactSaving: there[0].pactSaving })) } : b;
      bad = !!(await supabase.from("bills").upsert(billToRow(nb))).error;
    } catch { bad = true; }
    if (bad && n < 6) setTimeout(() => persist(billsNow.current.find((x) => x.id === b.id) || b, n + 1), 3000 * (n + 1));
  }

  // The bill brought up to date for its labels (owner 2026-12-30): first as the database has it (it may have been posted on another
  // computer), then as PACT has it. What PACT says is kept on the bill for good. A bill PACT has although it was not marked here is
  // marked as posted, but only when it surely is that voucher (postedLines.ts). Nothing is written to PACT.
  async function syncPosted(id: number): Promise<PactLook> {
    const ask = (p: Record<string, string>) => fetch("/api/in-pact?" + new URLSearchParams(p), { cache: "no-store", signal: AbortSignal.timeout(20000) }).then((x) => x.json()).then((d) => (d?.ok ? (d.vouchers as PactVoucher[]) : null)).catch(() => null);
    const fresh = async (): Promise<Bill | undefined> => {
      if (supabase) { const { data } = await supabase.from("bills").select("*").eq("id", id).maybeSingle(); if (data) return rowToBill(data); }
      return billsNow.current.find((x) => x.id === id);
    };
    const p = saves.current.then(async () => {
      const b = await fresh();
      if (!b) return { voucher: null, read: false };
      setBills((prev) => prev.map((x) => (x.id === id ? b : x)));
      const doc = billVoucher(b.items);
      const got = await ask(doc ? { doc } : { vendor: pactSupplierOf(b), gst: b.vendorGst, invoice: b.invoice, date: isoDate(b.dateFull) });
      const taken = billsNow.current.filter((x) => x.id !== id).map((x) => billVoucher(x.items)).filter(Boolean);
      const v = !got ? null : doc ? got[0] || null : surelyThis(b.invoice, b.items, got, itemCode, []);
      if (v && !doc && taken.includes(v.docNo)) return { voucher: v, read: true, like: [v.docNo] };   // another copy of this bill was posted as it: its labels can be printed, this copy stays as it is
      if (!v) return { voucher: null, read: !!got, like: doc ? [] : (got || []).filter((x) => !x.gone).map((x) => x.docNo) };
      const patches = patchesFrom(b.items, v, itemCode);
      // The product, unit and quantity PACT has, on an item that had no product or unit of its own.
      b.items.forEach((it, i) => { const l = patches[i]?.pactLines, k = l && !unitSettled(it) ? fromLines(l, productByCode) : null; if (k && (!itemCode(it) || itemCode(it).toUpperCase() === k.code.toUpperCase())) patches[i] = { ...patches[i], ...knownPatch(it, k) }; });
      if (Object.keys(patches).length || !b.voided) {
        const now = (await fresh()) || b;   // what somebody changed while PACT's record was read stays
        const nb: Bill = { ...now, voided: true, items: now.items.map((it, i) => ({ ...it, ...patches[i], ...(i ? {} : { pactSaving: undefined, pactFailed: undefined }) })) };
        if (supabase) await supabase.from("bills").update({ items: nb.items, voided: true }).eq("id", id);
        setBills((prev) => prev.map((x) => (x.id === id ? nb : x)));
        if (!doc) ping(`${b.vendor} · ${b.invoice} is in PACT already as ${v.docNo}. It is now marked as posted here too.`);
      }
      return { voucher: v, read: true };
    }).catch(() => ({ voucher: null, read: false }));
    saves.current = p.then(() => {}, () => {});
    return p;
  }

  // What PACT posts is taken over by the bill it belongs to within seconds (owner 2027-01-01): an entry made in PACT itself marks the
  // bill as posted, a changed entry changes what is kept on it. Only the sure match of syncPosted; else the voucher is named on the row.
  useWatchPact();
  const posts = usePactPosts();
  openBill.current = pactId ?? printId ?? editId;
  const [inPactAs, setInPactAs] = useState<Record<number, string>>({});
  const postsNow = useRef(posts); postsNow.current = posts;
  const postDone = useRef(new Map<string, number>()), firstLook = useRef(true), looking = useRef(false);
  const [lookAgain, setLookAgain] = useState(0);
  useEffect(() => {
    if (!billsRead || !posts.length || looking.current) return;
    looking.current = true;
    (async () => {
      const first = firstLook.current; firstLook.current = false;
      let wait = false;
      for (const v of [...posts].reverse()) {   // the newest first
        if (postDone.current.get(v.docNo) === v.id) continue;
        const mine = billsNow.current.filter((b) => (allUploaded(b) ? !first && billVoucher(b.items) === v.docNo : !b.voided && !!billOfVoucher(v, [b], (x) => pactSupplierOf(x))));
        // A bill that is open, or being saved in PACT at this moment, is looked at a little later.
        const held = mine.some((b) => b.id === openBill.current || Date.now() - (Date.parse(b.items[0]?.pactSaving || "") || 0) < 3 * 60e3);
        if (held) { wait = true; continue; }
        let ok = true;
        for (const b of mine) { const r = await syncPosted(b.id); ok = ok && r.read; const like = r.like || []; if (like.length) setInPactAs((m) => ({ ...m, [b.id]: like.includes(m[b.id]) ? m[b.id] : like.includes(v.docNo) ? v.docNo : like[0] })); }
        if (ok) postDone.current.set(v.docNo, v.id); else wait = true;
      }
      looking.current = false;
      if (wait) setTimeout(() => setLookAgain((x) => x + 1), 10000);
      else if (posts !== postsNow.current) setLookAgain((x) => x + 1);   // something came in meanwhile
    })().catch(() => { looking.current = false; });
  }, [posts, billsRead, lookAgain]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Save the product/unit fix (chosen in the Upload-to-PACT modal) onto the item
  // so the Print popup and future re-opens reflect it, and it persists to Supabase.
  function patchItem(id: number, idx: number, patch: Partial<Item>) { patchItems(id, { [idx]: patch }); }
  // Several lines in one save: one save each could reach the database in another order.
  function patchItems(id: number, patches: Record<number, Partial<Item>>) {
    setBills((prev) =>
      prev.map((b) => {
        if (b.id !== id) return b;
        const items = b.items.map((it, i) => (patches[i] ? { ...it, ...patches[i] } : it));
        const nb: Bill = { ...b, items };
        persist(nb);
        return nb;
      })
    );
  }

  // Bill number corrected in the Upload to PACT window (owner 2026-12-25). The number first read stays on the first line.
  function setBillNo(id: number, invoice: string) {
    setBills((prev) =>
      prev.map((b) => {
        if (b.id !== id || b.voided || b.invoice === invoice || b.items.some((it) => it.uploaded)) return b;
        const was = b.items[0]?.billNoWas || b.invoice;
        const nb: Bill = { ...b, invoice, items: b.items.map((it, i) => (i ? it : { ...it, billNoWas: was === invoice ? undefined : was })) };
        persist(nb);
        return nb;
      })
    );
  }

  function uploadItem(id: number, idx: number) {
    setBills((prev) =>
      prev.map((b) => {
        if (b.id !== id) return b;
        if (!cleared(b) || b.voided || b.items[idx].uploaded) return b;
        const items = b.items.map((it, i) => (i === idx ? { ...it, uploaded: true } : it));
        const nb: Bill = { ...b, items, voided: items.every((x) => x.uploaded) ? true : b.voided };
        persist(nb);
        ping(nb.voided ? `${b.vendor} — all items uploaded, entry voided` : `${b.vendor} · item ${idx + 1} uploaded to Pact`);
        return nb;
      })
    );
  }

  function uploadAll(id: number) {
    const posted = bills.find((x) => x.id === id);
    // Saved in Drive now if it was not yet; its file there gets the green mark.
    if (posted?.scanUrl) storeBillFile({ ...posted, items: posted.items.map((it) => ({ ...it, uploaded: true })) }, `${posted.vendor} · ${posted.invoice} is in PACT.`);
    setBills((prev) =>
      prev.map((b) => {
        if (b.id !== id) return b;
        if (!cleared(b) || b.voided) return b;
        const nb: Bill = { ...b, items: b.items.map((it) => ({ ...it, uploaded: true })), voided: true };
        persist(nb);
        ping(`${b.vendor} · ${b.invoice} — all items uploaded to Pact, entry voided`);
        return nb;
      })
    );
  }

  // Validation On/Off for one bill (owner 2026-12-24). Off lets a bill whose checks do not match go to PACT.
  function setChecks(id: number, on: boolean) {
    setBills((prev) =>
      prev.map((b) => {
        if (b.id !== id || b.voided || allUploaded(b)) return b;
        const nb: Bill = { ...b, items: b.items.map((it) => ({ ...it, checksOff: on ? undefined : true })) };
        persist(nb);
        return nb;
      })
    );
    const b = bills.find((x) => x.id === id);
    if (b) ping(`${b.vendor} · ${b.invoice}: validation is ${on ? "On" : "Off"}`);
  }

  function voidBill(id: number) {
    setBills((prev) =>
      prev.map((b) => {
        if (b.id !== id || b.voided) return b;
        const nb: Bill = { ...b, voided: true };
        persist(nb);
        ping(`${b.vendor} · ${b.invoice} voided & frozen`);
        return nb;
      })
    );
  }

  // Swap a bill's photo for a new one (the bill was stamped after the first photo). The new photo must be of the
  // same bill. The old photo stays in storage. Returns what went wrong, or "".
  async function replaceScan(b: Bill, file: File): Promise<string> {
    if (!supabase) return "The database isn't connected, so the photo can't be saved.";
    try {
      const path = `bills/${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      const up = await supabase.storage.from("scans").upload(path, file, { contentType: file.type || undefined });
      if (up.error) return "The photo wasn't saved: " + up.error.message;
      const url = supabase.storage.from("scans").getPublicUrl(path).data.publicUrl;
      const j = await (await fetch("/api/extract-bill", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileUrl: url }) })).json().catch(() => null);
      if (!j?.ok) return "The new photo couldn't be read, so the old one is kept. Take a clear, straight photo and try again.";
      if (!sameBill(b, j.bill)) return `This looks like a different bill (${j.bill?.vendor || "vendor not read"}, invoice ${j.bill?.invoice || "not read"}). The old photo is kept.`;
      return await attachScan(b, url);
    } catch (e) { return "Couldn't add the photo: " + String(e).slice(0, 120); }
  }

  // Put an uploaded photo, already known to be of this bill, on the bill if it carries both stamps.
  async function attachScan(b: { id: number; vendor: string; invoice: string }, url: string): Promise<string> {
    if (!supabase) return "The database isn't connected, so the photo can't be saved.";
    try {
      const stamp = stampSeen(await fetchStamp(url));
      if (!stamp.ok) return "The stamps on the new photo couldn't be checked just now, so the old photo is kept. Try again in a minute.";
      if (!stamp.verified) return stamp.digital ? "This file is the supplier’s own PDF too, without stamps. Choose the photo or scan of the stamped paper." : `${missingStamps(stamp)} not found on the new photo either. The old photo is kept.`;
      const { data, error } = await supabase.from("bills").update({ scan_url: url }).eq("id", b.id).select("id");
      if (error || !data?.length) return "The new photo wasn't saved on the bill" + (error ? ": " + error.message : ".");
      setStampVer((m) => ({ ...m, [url]: { ...stamp, status: "done" } }));
      setBills((prev) => prev.map((x) => (x.id === b.id ? { ...x, scanUrl: url } : x)));
      ping(`${b.vendor} · ${b.invoice} — both stamps found on the new photo`);
      return "";
    } catch (e) { return "Couldn't add the photo: " + String(e).slice(0, 120); }
  }

  function downloadTxt(id: number) {
    const b = bills.find((x) => x.id === id);
    if (!b) return;
    const blob = new Blob([billText(b)], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = b.invoice.replace(/[^A-Za-z0-9]+/g, "_") + ".txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    ping("Downloaded " + a.download);
  }

  // derived
  const kpis = useMemo(() => {
    let ok = 0, err = 0, total = 0;
    bills.forEach((b) => {
      total += b.grandTotal;
      validate(b).status === "OK" ? ok++ : err++;
    });
    return { total: bills.length, ok, err, value: total, up: bills.filter(allUploaded).length };
  }, [bills, checksOff]);

  const q = search.toLowerCase();
  const visible = bills.filter((b) => {
    const st = validate(b).status;
    if (filter === "ok" && st !== "OK") return false;
    if (filter === "err" && st !== "ERROR") return false;
    if (filter === "up" && !allUploaded(b)) return false;
    if (q && !(b.vendor.toLowerCase().includes(q) || b.invoice.toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => b.id - a.id);

  // PACT robot queue status per bill (/api/si-inbox), for bills not yet uploaded. Refreshed every 15 s.
  const [siQ, setSiQ] = useState<Record<string, { status: string; pact_doc: string | null; note: string | null; created_at?: string }>>({});
  const siIds = useMemo(() => bills.filter((x) => !x.items.every((it) => it.uploaded)).map((x) => x.id).join(","), [bills]);
  const inboxOpen = view === "stock" && siPage === "inbox";
  // runs the stamp check when the list of shown bills really changes, not on every redraw
  const visibleKey = visible.map((b) => b.id + ":" + ((b as unknown as { scanUrl?: string }).scanUrl || "")).join(",");
  useEffect(() => {
    if (!siIds || !inboxOpen) return;
    let live = true;
    const load = () => fetch(`/api/si-inbox?ids=${siIds}`, { cache: "no-store" }).then((r) => r.json()).then((d) => { if (live && d && d.ok) setSiQ(d.items || {}); }).catch(() => {});
    load();
    const t = setInterval(load, 15000);
    return () => { live = false; clearInterval(t); };
  }, [siIds, inboxOpen]);

  // 5-check gate: run the stamp vision check only on bills that already pass the 3 offline checks.
  useEffect(() => {
    if (!inboxOpen) return;
    visible.forEach((b) => {
      const scan = (b as unknown as { scanUrl?: string }).scanUrl;
      if (!scan || b.voided || !stampsOn()) return;
      if (validate(b).status !== "OK") return;
      if (stampVer[scan]) return;
      setStampVer((m) => ({ ...m, [scan]: { status: "checking", ok: false, verified: false, gateNo: false, storeChecked: false } }));
      stampLane(() => fetchStamp(scan)).then((res) => setStampVer((m) => ({ ...m, [scan]: { ...res, status: "done" } })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxOpen, visibleKey, checksOff]); // eslint-disable-line react-hooks/exhaustive-deps

  // Overall status across all 5 checks (3 offline + Gate + Store Checked stamps).
  function fiveStatus(b: Bill): "OK" | "OFF" | "REVIEW" | "CHECKING" | "VOID" {
    if (b.voided) return "VOID";
    if (billChecksOff(b)) return "OFF";
    if (validate(b).status !== "OK") return "REVIEW";
    if (!stampsOn()) return "OK";   // both stamp checks are switched off
    const scan = (b as unknown as { scanUrl?: string }).scanUrl;
    if (!scan) return "REVIEW";
    const sv0 = stampVer[scan];
    if (!sv0 || sv0.status === "checking") return "CHECKING";
    const sv = stampSeen(sv0);
    // "Auto-check unavailable" (sv.ok === false — the vision call could not run)
    // is a transient hiccup, NOT a missing stamp: only a definitive "stamp absent"
    // (vision ran and did not find it) is a real review. Otherwise the 3 hard
    // checks already passed, so the bill is clear.
    return sv.ok && !sv.verified ? "REVIEW" : "OK";
  }

  const active = modalId != null ? bills.find((b) => b.id === modalId) || null : null;
  const pactActive = pactId != null ? bills.find((b) => b.id === pactId) || null : null;
  const printActive = printId != null ? bills.find((b) => b.id === printId) || null : null;

  if (view === "home") {
    return (
      <div className="app">
        <HomeScreen onOpen={setView} counts={{ bills: kpis.total, so: salesOrders.length }} />
        <div className={"toast" + (toast.show ? " show" : "")}><Icon n="check" size={16} /><span>{toast.msg}</span></div>
      </div>
    );
  }

  return (
    <div className="app">
      <div className="main">
        {/* Top bar */}
        <div className="topbar">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="brandlogo" src="/logo.png" alt="Sukhna Foods" />
          <button className="homebtn" onClick={() => { if (view === "stock" && siPage !== "home") setSiPage("home"); else if (view === "outletscan") window.location.assign("/"); else setView("home"); }}><Icon n="home" size={15} />{view === "stock" && siPage !== "home" ? "Back" : "Home"}</button>
          <span className="brand-div">{view === "sales" ? "Factory Sales Order" : view === "salesorder" ? "Factory + Outlet Scanning" : view === "outletscan" ? "Outlet Stock Receiving & Scanning" : "Stock Inward & Bill Uploader"}</span>
          {view === "stock" && siPage === "inbox" && (
            <div className="search">
              <Icon n="search" />
              <input placeholder="Search vendor or invoice number…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          )}
          <div className="spacer" />
          {view === "stock" && siPage !== "inbox" && <>
            <button className="pmbtn" onClick={() => setLabelSetupOpen(true)} title="One-time setup of the label printer on this PC"><Icon n="printer" size={14} />Label printer setup</button>
            {siPage === "bills" && <button className="pmbtn add" onClick={() => openAdd.current("choose")}><Icon n="plus" size={14} />Add bill</button>}
          </>}
          {view === "stock" && siPage === "inbox" && <>
            <button className="pmbtn guide" onClick={() => setFlowOpen(true)} title="Step-by-step: how the dashboard maps to PACT"><Icon n="file" size={14} />PACT flow guide</button>
            <button className="pmbtn" onClick={() => setPmOpen(true)}><Icon n="file" size={14} />View product master</button>
            <button className="pmbtn" onClick={() => setSmOpen(true)}><Icon n="mail" size={14} />View supplier master</button>
            <button className="pmbtn ghost" disabled={!!pmSync} onClick={async () => {
              if (pmSync) return;   // a second press queued a second PACT login, and the two logins tripped each other
              const t0 = Date.now();
              setPmSync(t0);
              try {
                ping("Syncing Product Master from PACT. It takes about a minute…", 6000);
                const baseline = await fetch("/api/costing/pm", { cache: "no-store" }).then(r => r.json()).then(j => j.synced_at || "").catch(() => "");
                const q = await fetch("/api/sync-costing?report=pm", { method: "POST" });
                const qj = await q.json().catch(() => ({}));
                if (!qj.ok) { ping("Could not queue sync: " + (qj.error || q.status), 8000); return; }
                // Poll /api/costing/pm until a copy newer than the one that was there before this press arrives
                const deadline = Date.now() + 240000;
                let why = "";
                while (Date.now() < deadline) {
                  await new Promise(r => setTimeout(r, 4000));
                  const j = await fetch("/api/costing/pm", { cache: "no-store" }).then(r => r.json()).catch(() => ({}));
                  if (j.synced_at && j.synced_at !== baseline) {
                    const secs = Math.round((Date.now() - t0) / 1000);
                    // The fresh master is read again (this also renews the server's copy) and put to use on this page.
                    const n = await loadMaster(true);
                    ping("Product Master synced from PACT (" + (n || j.row_count || "?") + " products, " + secs + "s)" + (n ? "" : ". Reload the page to use it."), 8000);
                    return;
                  }
                  if (j.last_attempt && j.last_attempt.status === "failed" && Date.parse(j.last_attempt.synced_at) > t0) why = String(j.last_attempt.error || "").split(" · ")[0].slice(0, 120);
                }
                ping(why ? "PACT did not give the product master: " + why + ". Try again in a minute." : "Sync queued but hasn’t finished yet — try again in a minute.", 10000);
              } catch (e) { ping("Sync failed: " + ((e as Error).message || "unknown"), 8000); }
              finally { setPmSync(0); }
            }}><Icon n="refresh" size={14} />{pmSync ? `Syncing… ${Math.floor((Date.now() - pmSync) / 60000)}:${String(Math.floor((Date.now() - pmSync) / 1000) % 60).padStart(2, "0")}` : "Sync product master from PACT"}</button>
            <button className="pmbtn" onClick={() => setPactListOpen(true)} title="Every Stock Inward voucher in PACT, with its lines, batches and a label reprint"><Icon n="inbox" size={14} />PACT Stock Inward</button>
            <button className="pmbtn" onClick={() => setLabelSetupOpen(true)} title="One-time setup of the 50 x 50 mm label printer on this PC"><Icon n="printer" size={14} />Label printer setup</button>
            <button className="pmbtn add" onClick={() => openAdd.current("add")} title="Type a bill in: party, products, quantity, unit level. No photo needed."><Icon n="plus" size={14} />Add Bill</button>
            <button className="pmbtn add" onClick={() => openAdd.current("upload")} title="Upload a photo or PDF of the bill"><Icon n="upload" size={14} />Bill Upload</button>
          </>}
          {view === "sales" && <>
            <button className="pmbtn so" onClick={() => soInputRef.current?.click()}><Icon n="upload" size={14} />Upload Sales Order</button>
            <button className="pmbtn add" onClick={() => setSoCreateOpen(true)}><Icon n="plus" size={14} />Create Sales Order</button>
            <button className="pmbtn" onClick={() => setPriceOpen(true)}><Icon n="rupee" size={14} />Price Chart</button>
          </>}
          <input ref={soInputRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: "none" }} onChange={onSalesOrderFile} />
          <div className="spacer" />
          <div className="mailpill"><Icon n="mail" size={15} /> mis@nutriobox.com</div>
          <PactSynced />
          {view === "stock" && <PactLogin />}
          <button className="iconbtn"><span className="badge">{kpis.err}</span><Icon n="bell" size={17} /></button>
          {view === "stock" && checksOff.length > 0 && <button className="chkoff" onClick={() => setChecksOpen(true)} title={"Switched off: " + SI_CHECKS.filter((c) => checksOff.includes(c.key)).map((c) => c.name).join(", ")}><Icon n="alert" size={13} />{checksOff.length} check{checksOff.length > 1 ? "s" : ""} off</button>}
          <div className="tb-av" title={`${BUYER_NAME} · double-click for the validation switches`} onDoubleClick={() => setChecksOpen(true)}>S</div>
        </div>

        {view === "salesorder"
          ? <SalesOrderScan />
          : view === "outletscan"
          ? <OutletStockScan />
          : view === "sales"
          ? <SalesPage key={"so" + priceVer} orders={salesOrders} onUpload={() => soInputRef.current?.click()} supaOk={!!supabase} exportedIds={exportedSO} onExport={markExported} />
          : siPage === "home"
          ? <SiHome pending={bills.filter((x) => !x.voided && !x.items.every((it) => it.uploaded)).length} onBills={() => setSiPage("bills")} onAdd={() => openAdd.current("choose")} onInbox={() => setSiPage("inbox")} />
          : siPage === "bills"
          ? <SiBills bills={bills} onOpen={openModal} />
          : (
        <div className="content">
          {/* KPIs */}
          <div className="kpis">
            <div className="kpi">
              <div className="top"><span className="lbl">Bills received</span><span className="ic ic-sky"><Icon n="inbox" size={17} /></span></div>
              <div className="val">{kpis.total}</div><div className="sub">this period</div>
            </div>
            <div className="kpi ok">
              <div className="top"><span className="lbl">Verified · OK</span><span className="ic ic-ok"><Icon n="checkCircle" size={17} /></span></div>
              <div className="val">{kpis.ok}</div><div className="sub">passed all 3 checks</div>
            </div>
            <div className="kpi err">
              <div className="top"><span className="lbl">Needs review</span><span className="ic ic-err"><Icon n="alert" size={17} /></span></div>
              <div className="val">{kpis.err}</div><div className="sub">a check failed</div>
            </div>
            <div className="kpi">
              <div className="top"><span className="lbl">Total Uploaded</span><span className="ic ic-brand"><Icon n="upload" size={17} /></span></div>
              <div className="val">{kpis.up}</div><div className="sub">of {kpis.total} bills to Pact</div>
            </div>
          </div>

          {/* Inbox */}
          <div className="panel">
            <div className="panelbar">
              <h2>Invoice Inbox</h2>
              <div className="tabs">
                {([["all", "All", kpis.total], ["ok", "Verified", kpis.ok], ["err", "Needs review", kpis.err], ["up", "Uploaded", kpis.up]] as const).map(([f, label, c]) => (
                  <button key={f} className={"tab" + (filter === f ? " active" : "")} onClick={() => setFilter(f as any)}>
                    {label} <span className="b">{c}</span>
                  </button>
                ))}
              </div>
              <div className="ghost" onClick={refreshBills}><Icon n="refresh" size={15} /> Refresh</div>
            </div>
            <div className="thead">
              <span className="c-date">Date</span>
              <span className="c-v">Vendor</span>
              <span className="c-inv">Invoice</span>
              <span className="c-items">Number of items</span>
              <span className="c-verify slim">Bill uploaded verification</span>
              <span className="c-amt">Amount</span>
              <span className="c-act">Actions</span>
            </div>
            <div id="list">
              {visible.length === 0 && <div className="empty">No bills in this view.</div>}
              {visible.map((b) => {
                const v = validate(b);
                const up = allUploaded(b);
                const upCount = b.items.filter((i) => i.uploaded).length;
                return (
                  <div key={b.id} className={"row" + (up ? " up" : b.voided ? " voided" : "")} onClick={(e) => { if (!(e.target as HTMLElement).closest("button")) openModal(b.id); }}>
                    <span className="c-date">{b.date}</span>
                    <span className="c-v">
                      <span className="mono" style={{ background: MC[(b.id - 1) % MC.length] }}>{initials(b.vendor)}</span>
                      <span className="vmeta">
                        <span className="vname">{b.vendor}</span>
                        {isEmailBill(b.scanUrl) && !up && !b.voided && <span className="vmail"><Icon n="mail" size={11} />{(b.note || "").startsWith(DUPLICATE_NOTE) ? "From email, possible duplicate" : "From email, check it"}</span>}
                        <span className="vsub">{b.items[0]?.name ?? "No line items"}{b.items.length > 1 ? ` · +${b.items.length - 1} more` : ""}</span>
                      </span>
                    </span>
                    <span className="c-inv">{b.invoice}
                      {(canEdit(b) || b.scanUrl) && <span style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
                        {canEdit(b) && <button className="mini" onClick={(e) => { e.stopPropagation(); setEditId(b.id); }} title="Correct the details of this bill"><Icon n="edit" size={11} />Edit</button>}
                        {b.scanUrl && <DriveTick b={b} save={(x) => storeBillFile(x, "")} small />}
                      </span>}
                    </span>
                    <span className="c-items"><span className="itcount">{b.items.length}</span></span>
                    <span className="c-verify slim">
                      {(() => {
                        const st = fiveStatus(b);
                        if (st === "OFF") return <span className="pill voff" title="Validation was switched off for this bill"><Icon n="shield" size={12} />Validation off</span>;
                        if (st === "VOID") return <span className="pill void"><Icon n="lock" size={12} />{up ? "Uploaded" : "Voided"}</span>;
                        if (st === "OK") return <span className="pill ok"><Icon n="check" size={12} />OK</span>;
                        if (st === "CHECKING") return <span className="pill chk"><Icon n="refresh" size={12} />Checking…</span>;
                        return <span className="pill err"><Icon n="alert" size={12} />Review</span>;
                      })()}
                    </span>
                    <span className="c-amt tnum">₹{inr(b.grandTotal)}</span>
                    <span className="c-act wide">
                      {up
                        ? <span className="upcol">
                            <button className="btn btn-done" onClick={(e) => { e.stopPropagation(); setPactId(b.id); }} title="View what was uploaded to PACT (read-only)"><Icon n="eye" size={14} />Uploaded to Pact · View</button>
                            <span className="upfrac">{billVoucher(b.items) ? <b title={`PACT Stock Inward voucher${b.items[0]?.labelsAt ? `. Stickers sent to the printer on ${clock(b.items[0].labelsAt)}` : b.items[0]?.labelsFail ? `. Stickers not printed: ${b.items[0].labelsFail}` : ""}`}>{billVoucher(b.items)}{!b.items[0]?.labelsAt && b.items[0]?.labelsFail ? <span style={{ color: "#b45309" }}> · not printed</span> : ""}</b> : `${upCount}/${b.items.length} items to Pact`}</span>
                          </span>
                        : b.voided
                          ? <button className="btn btn-done"><Icon n="ban" size={14} />Voided</button>
                          : <span className="upcol">
                              {(() => {
                                const st = fiveStatus(b);
                                if (st === "OK" || st === "OFF") return <button className="btn btn-primary" onClick={(e) => { e.stopPropagation(); setPactId(b.id); }}><Icon n="upload" size={14} />Upload to Pact</button>;
                                // "Add bill" entries have no scanned bill, so the two stamp checks cannot run. They stay
                                // marked Review, but can still be opened for PACT once the 3 arithmetic checks pass.
                                if (st === "REVIEW" && /^Added by hand/.test(b.note || "") && !(b as unknown as { scanUrl?: string }).scanUrl && validate(b).status === "OK")
                                  return <button className="btn btn-primary" onClick={(e) => { e.stopPropagation(); setPactId(b.id); }} title="Added by hand (no scanned bill): the Gate No. and Store Checked stamp checks were not run"><Icon n="upload" size={14} />Upload to Pact</button>;
                                return <button className="btn btn-primary" disabled title={st === "CHECKING" ? "Verifying bill stamps…" : "All 5 checks must pass before upload, or switch Validation off"}><Icon n="upload" size={14} />Upload to Pact</button>;
                              })()}
                              <span className="upfrac">{inPactAs[b.id] ? <b style={{ color: "#b45309" }} title="PACT has an entry of this supplier with this bill number. Open the bill and compare before posting">Check {inPactAs[b.id]} in PACT</b> : `${upCount}/${b.items.length} items to Pact`}</span>
                            </span>}
                      {(up || !b.voided) && (printedIds.has(b.id) || b.items[0]?.labelsAt
                        ? <button className="btn btn-printed" style={{ cursor: "pointer", paddingLeft: 9, paddingRight: 9 }} onClick={(e) => { e.stopPropagation(); setPrintId(b.id); }} title={`${b.items[0]?.labelsAt ? `Stickers sent to the printer on ${clock(b.items[0].labelsAt)}` : "Printed already"}. Click to print again, also on another printer`}><Icon n="printer" size={14} />Printed</button>
                        : <button className="btn btn-print" onClick={(e) => { e.stopPropagation(); setPrintId(b.id); }} title="Print PACT stickers"><Icon n="printer" size={14} />Print</button>)}
                      <button className="btn btn-ghost" onClick={(e) => { e.stopPropagation(); openModal(b.id); }}><Icon n="eye" size={14} />View</button>
                      <button className="btn btn-void" disabled={b.voided} onClick={(e) => { e.stopPropagation(); voidBill(b.id); }}><Icon n="ban" size={14} />Void</button>
                      <ValidationSwitch b={b} st={fiveStatus(b)} stamp={b.scanUrl ? stampVer[b.scanUrl] : undefined} set={setChecks} />
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="foot-note">
              <Icon n="alert" size={14} />
              Live console · validation runs offline (no AI, no internet) · {supabase ? "connected to Supabase" : "running on seed data — add Supabase keys to go live"}.
            </div>
          </div>
        </div>
        )}
      </div>

      {/* Modal */}
      {checksOpen && <ChecksPanel off={checksOff} at={checksAt} onApply={applyOff} onClose={() => setChecksOpen(false)} />}
      {active && <BillDetail b={active} tab={modalTab} setTab={setModalTab} onClose={() => setModalId(null)} uploadItem={uploadItem} openPact={(id) => { setModalId(null); setPactId(id); }} voidBill={voidBill} setChecks={setChecks} downloadTxt={downloadTxt} onEdit={(id) => { setModalId(null); setEditId(id); }} saveDrive={(x) => storeBillFile(x, "")} replaceScan={replaceScan} setBillNo={setBillNo} />}

      {/* PACT upload form */}
      {pactActive && <PactUpload b={pactActive} bills={bills} onSync={syncPosted} onClose={() => setPactId(null)} uploadItem={uploadItem} patchItem={patchItem} patchItems={patchItems} patchFresh={patchFresh} claimPost={claimPost} setBillNo={setBillNo} onConfirm={(labels) => {
        uploadAll(pactActive.id); setPactId(null);
        // The stickers of a bill just posted: printed = noted; not printed = its print window opens, so it is not missed (owner 2026-12-25).
        if (labels === "printed") setPrintedIds((prev) => new Set(prev).add(pactActive.id)); else if (labels === "failed") setPrintId(pactActive.id);
      }} />}

      {/* Product master list */}
      {/* Print labels popup */}
      {printActive && <PrintLabel key={printActive.id} b={printActive} onSync={syncPosted} onFix={(i, l) => patchItem(printActive.id, i, { pactCode: l.code, pactProduct: l.name, pactUnit: l.unit, pactLines: [l] })} printed={printedIds.has(printActive.id) || !!printActive.items[0]?.labelsAt} onClose={() => setPrintId(null)} onPrinted={(id) => { patchFresh(id, { labelsAt: new Date().toISOString(), labelsFail: undefined }); setPrintedIds((prev) => new Set(prev).add(id)); }} />}

      {pmOpen && <ProductMaster onClose={() => setPmOpen(false)} />}
      {smOpen && <SupplierMaster onClose={() => setSmOpen(false)} />}

      {/* Manual bill entry */}
      <OnScreenKeyboard />
      {labelSetupOpen && (
        <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) setLabelSetupOpen(false); }}>
          <div className="pmodal" style={{ maxWidth: 620 }}>
            <div className="phead">
              <span className="pbadge"><Icon n="printer" size={15} /></span>
              <div className="pttl"><h2>Label printer setup</h2><span className="sub">Once per PC. It does the printer settings for you.</span></div>
              <button className="mclose" onClick={() => setLabelSetupOpen(false)}><Icon n="x" size={16} /></button>
            </div>
            <div className="pbody" style={{ lineHeight: 1.7, fontSize: 14 }}>
              <p style={{ margin: "0 0 8px" }}>A web page cannot choose a printer or change printer settings, so this small setup file does it once on the PC:</p>
              <ol style={{ paddingLeft: 20, margin: "0 0 10px" }}>
                <li><a href="/extension/sukhna-label-setup.zip" download><b>Download the setup</b></a> and open the zip. If Windows shows a blue warning on a file, press More info → Run anyway.</li>
                <li>Double-click <b>add-label-paper.bat</b>. Type the number of the <b>label printer</b>, then the roll: <b>1</b> for 50 × 50 mm two across (paper 103 × 50 mm), <b>2</b> for 100 × 100 mm. Press <b>Yes</b> when Windows asks for permission.</li>
                <li>Optional: double-click <b>setup-label-printer.bat</b> for a Desktop icon that prints labels at once with no print box.</li>
                <li>In the web app press <b>Roll ⚙</b> (next to Label layout), pick the same roll, and <b>Print a test row</b>. Correct with Shift right / Shift down if needed.</li>
              </ol>
              <p style={{ margin: 0, color: "#667085" }}>Run it again any time to change the printer.</p>
            </div>
            <div className="pfoot" style={{ justifyContent: "flex-end" }}>
              <a className="btn btn-primary" style={{ padding: "10px 15px" }} href="/extension/sukhna-label-setup.zip" download><Icon n="download" size={14} />Download setup</a>
            </div>
          </div>
        </div>
      )}
      {pactListOpen && <PactSiListView bills={bills} onClose={() => setPactListOpen(false)} />}
      {editId != null && bills.some((x) => x.id === editId) && <BillEntry key={editId} edit={bills.find((x) => x.id === editId)} nextId={editId} onAttach={async () => ""} onClose={() => setEditId(null)} onSave={() => {}} onEdit={saveEdit}
        existing={inDashboardList(bills.filter((x) => x.id !== editId))} />}
      <AddBillFlow opener={openAdd} bills={bills} onSaveLibrary={addLibraryBill} onOpenBill={(id) => { setSiPage("inbox"); setEditId(id); }} onAttach={attachScan} onOpen={() => startTransition(() => setSiPage((p) => (p === "home" ? "inbox" : p)))} onInbox={() => setSiPage("inbox")} onSave={(nb, openPact) => { addBill(nb); if (openPact) setPactId(nb.id); }} />
      {flowOpen && <PactFlowDoc onClose={() => setFlowOpen(false)} />}

      {/* Manual sales order entry */}
      {soCreateOpen && <SalesOrderCreate nextDocNo={(() => { let mx = 0; salesOrders.forEach((o) => analyzeSO(o).docs.forEach((d) => { const n = parseInt(String(d).replace(/[^0-9]/g, ""), 10); if (isFinite(n) && n > mx) mx = n; })); return mx > 0 ? String(mx + 1) : ""; })()} onClose={() => setSoCreateOpen(false)} onSave={async (name, sheets) => { await addSalesOrder(name, sheets); setSoCreateOpen(false); }} />}

      {/* Sales price chart reference */}
      {priceOpen && <PriceChartModal onClose={() => setPriceOpen(false)} onUpdated={() => setPriceVer((v) => v + 1)} />}

      {/* Toast */}
      <div className={"toast" + (toast.show ? " show" : "")}><Icon n="check" size={16} /><span>{toast.msg}</span></div>
    </div>
  );

  function openModal(id: number) { setModalTab("scan"); setModalId(id); }
}

// The inbox checks the stamps of every open bill. Over plain http (the PC version) the browser sends only 6 requests at a
// time, so posting, the expiry dates and the label code waited behind ~90 of them: use 4 there. https has no such limit.
let stampBusy = 0;
const stampWaiting: (() => void)[] = [];
async function stampLane<T>(run: () => Promise<T>): Promise<T> {
  const lanes = window.location.protocol === "http:" ? 4 : Infinity;
  if (stampBusy >= lanes) await new Promise<void>((go) => stampWaiting.push(go));   // the one that ends hands its lane over
  else stampBusy++;
  try { return await run(); } finally { const next = stampWaiting.shift(); if (next) next(); else stampBusy--; }
}

const missingStamps = (s: { gateNo: boolean; storeChecked: boolean }) =>
  [!s.gateNo && "Gate No.", !s.storeChecked && "Store Checked"].filter(Boolean).join(" and ") + (s.gateNo || s.storeChecked ? " stamp" : " stamps");

/** What does not match on a bill, in words. */
function failedChecks(b: Bill, stamp?: { ok: boolean; verified: boolean; gateNo: boolean; storeChecked: boolean }): string[] {
  const l = validate(b).checks.filter((c) => c.status === "fail").map((c) => `${c.label}: ${c.detail}`);
  if (!stampsOn()) return l;
  if (stamp) stamp = stampSeen(stamp);
  if (!b.scanUrl) l.push("No bill photo, so the two stamps cannot be checked");
  else if (stamp && stamp.ok && !stamp.verified) l.push(`${missingStamps(stamp)} not found on the bill photo`);
  return l;
}

// Owner 2026-12-24: green Pass when every check matches, red Fail when one does not. Pressing it switches validation off / on.
function ValidationSwitch({ b, st, stamp, set, big }: { b: Bill; st: "OK" | "OFF" | "REVIEW" | "CHECKING" | "VOID"; stamp?: { ok: boolean; verified: boolean; gateNo: boolean; storeChecked: boolean }; set: (id: number, on: boolean) => void; big?: boolean }) {
  const off = billChecksOff(b);
  const word = off ? "Off" : st === "OK" ? "Pass" : st === "REVIEW" ? "Fail" : st === "CHECKING" ? "Wait" : "—";
  const bad = off || st !== "REVIEW" ? [] : failedChecks(b, stamp);
  const btn = <button type="button" role="switch" aria-checked={!off} aria-label={`Validation: ${word}`} className={"vbtn" + (off ? " off" : st === "REVIEW" ? " fail" : st === "OK" ? "" : " wait") + (big ? " big" : "")} disabled={b.voided || allUploaded(b) || !b.items.length}
    title={off ? "Validation is off: this bill can go to PACT without the checks. Press to switch it on again." : st === "REVIEW" ? `Validation failed:\n${bad.map((x) => "- " + x).join("\n")}\nPress to switch validation off for this bill.` : st === "CHECKING" ? "Still looking for the stamps on the bill photo" : "All checks match. Press to switch validation off for this bill."}
    onClick={(e) => {
      e.stopPropagation();
      if (off) { set(b.id, true); return; }
      const bad = failedChecks(b, stamp);
      if (bad.length && !window.confirm(`Switch validation off for ${b.vendor}, bill ${b.invoice}?\n\nThese do not match:\n${bad.map((x) => "- " + x).join("\n")}\n\nThe bill can then be uploaded to PACT as it is.`)) return;
      set(b.id, false);
    }}><i />{big ? `Validation ${word}` : word}</button>;
  return big ? btn : <span className="vbill">{btn}<span className="cap">Validation</span></span>;
}

// Validation switches (owner 2026-12-24): opened by a double-click on the profile photo. A switched-off check is
// skipped on every bill, on every PC (src/lib/siChecks.ts).
function ChecksPanel({ off, at, onApply, onClose }: { off: string[]; at: Record<string, string>; onApply: (off: string[], at?: Record<string, string>) => void; onClose: () => void }) {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  async function flip(key: string, on: boolean) {
    setBusy(key); setErr("");
    try {
      const d = await (await fetch("/api/si-checks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, on }) })).json();
      if (d.ok) onApply(d.off || [], d.changed); else setErr(d.error || "The switch could not be saved. Try again.");
    } catch { setErr("No connection. The switch was not changed."); }
    setBusy("");
  }
  const when = (key: string) => { const t = at[key] ? new Date(at[key]) : null; return t && !isNaN(t.getTime()) ? t.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : ""; };
  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal" style={{ maxWidth: 640 }}>
        <div className="phead">
          <span className="pbadge"><Icon n="shield" size={18} /></span>
          <div className="pttl"><h2>Stock Inward validations</h2><div className="sub">A switched-off check is skipped on every bill, on every PC.</div></div>
          <button className="mclose" onClick={onClose} aria-label="Close"><Icon n="x" size={16} /></button>
        </div>
        <div className="vsw-body">
          {off.length > 0 && <div className="vsw-warn"><Icon n="alert" size={15} />{off.length} check{off.length > 1 ? "s are" : " is"} off. Bills are not checked for {off.length > 1 ? "these" : "this"} until you switch {off.length > 1 ? "them" : "it"} on again.</div>}
          {err && <div className="vsw-warn" role="alert"><Icon n="alert" size={15} />{err}</div>}
          {(["Bill checks", "Before posting to PACT"] as const).map((g) => (
            <div key={g}>
              <h3 className="vsw-h">{g}</h3>
              {SI_CHECKS.filter((c) => c.group === g).map((c) => {
                const on = !off.includes(c.key);
                return (
                  <div key={c.key} className={"vsw-row" + (on ? "" : " off")}>
                    <div className="vsw-t"><b>{c.name}</b><span>{c.what}</span>{!on && when(c.key) && <i>Off since {when(c.key)}</i>}</div>
                    <button type="button" role="switch" aria-checked={on} aria-label={c.name} className={"vsw" + (on ? " on" : "")} disabled={!!busy} onClick={() => flip(c.key, !on)}><span />{busy === c.key ? "…" : on ? "On" : "Off"}</button>
                  </div>
                );
              })}
            </div>
          ))}
          <h3 className="vsw-h">Always on</h3>
          <p className="vsw-fix">PACT cannot take a bill without these: {SI_ALWAYS.join("; ").toLowerCase()}.</p>
        </div>
        <div className="pfoot"><span style={{ flex: 1 }} /><button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

/** The bill number in the bill window, with Edit until something of the bill is in PACT (owner 2026-12-25). */
function BillNoEdit({ b, setBillNo }: { b: Bill; setBillNo: (id: number, invoice: string) => void }) {
  const [v, setV] = useState<string | null>(null);
  const was = b.items[0]?.billNoWas || "";
  const save = () => { const n = (v || "").trim().replace(/\s+/g, " "); setV(null); if (keyOf(n) && n !== b.invoice) setBillNo(b.id, n); };
  return (
    <div className="v">
      {v === null
        ? <>{b.invoice || "—"} {!b.voided && !b.items.some((it) => it.uploaded) && <button className="mini" onClick={() => setV(b.invoice)} title="Correct the bill number to match the paper bill">Edit</button>}</>
        : <>
            <input autoFocus aria-label="Bill number" value={v} maxLength={60} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") { e.stopPropagation(); setV(null); } }} style={{ width: 210, maxWidth: "100%" }} />{" "}
            <button className="mini" disabled={!keyOf(v)} onClick={save}>Save</button>{" "}
            <button className="mini" onClick={() => setV(null)}>Cancel</button>
          </>}
      {was && was !== b.invoice && <div className="pfrom">from bill: {was}</div>}
    </div>
  );
}

function BillDetail({ b, tab, setTab, onClose, uploadItem, openPact, voidBill, setChecks, downloadTxt, onEdit, saveDrive, replaceScan, setBillNo }: { setBillNo: (id: number, invoice: string) => void; 
  setChecks: (id: number, on: boolean) => void;
  onEdit: (id: number) => void; saveDrive: (b: Bill) => Promise<string>;
  replaceScan: (b: Bill, file: File) => Promise<string>;
  b: Bill; tab: "scan" | "data"; setTab: (t: "scan" | "data") => void; onClose: () => void;
  uploadItem: (id: number, i: number) => void; openPact: (id: number) => void; voidBill: (id: number) => void; downloadTxt: (id: number) => void;
}) {
  const v = validate(b);
  const up = allUploaded(b);
  const upDone = b.items.filter((i) => i.uploaded).length;
  const scanUrl = (b as unknown as { scanUrl?: string }).scanUrl;
  const isPdf = /\.pdf([?#]|$)/i.test(scanUrl || "");
  const [scanBroken, setScanBroken] = useState(false);
  const [dstamp0, setDstamp] = useState<(StampCheck & { status: "checking" | "done" }) | null>(null);
  const dstamp = dstamp0 && stampSeen(dstamp0), noStamps = !stampsOn();   // a switched-off stamp check counts as found
  useEffect(() => {
    if (!scanUrl || b.voided) return; // run stamp detection regardless of the 3-check result
    setDstamp({ status: "checking", ok: false, verified: false, gateNo: false, storeChecked: false });
    fetchStamp(scanUrl).then((res) => setDstamp({ ...res, status: "done" }));
  }, [scanUrl, b]);
  const stampDone = noStamps || (!!dstamp && dstamp.status === "done");
  const stampAbsent = !noStamps && stampDone && dstamp!.ok && !dstamp!.verified;   // vision ran, a stamp is missing
  const stampMissing = stampAbsent ? missingStamps(dstamp!) : "";
  const failCount = v.checks.filter((c) => c.status === "fail").length + (stampAbsent ? (dstamp!.gateNo ? 0 : 1) + (dstamp!.storeChecked ? 0 : 1) : 0);
  const photoRef = useRef<HTMLInputElement>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoErr, setPhotoErr] = useState("");
  async function newPhoto(file?: File) {
    if (!file) return;
    setPhotoErr(""); setPhotoBusy(true);
    setPhotoErr(await replaceScan(b, file));
    setPhotoBusy(false);
  }
  const stampUnavailable = !noStamps && stampDone && !dstamp!.ok;                  // vision could not run (transient)
  // Cleared to push once the 3 hard checks pass and stamps are done AND not
  // definitively absent — a transient auto-check failure never blocks (the
  // operator verifies the scan manually in that case).
  const off = !b.voided && billChecksOff(b);
  const fiveOkLocal = off || (v.status === "OK" && stampDone && !stampAbsent);
  const offN = ["item", "buyer", "totals", "gateNo", "storeChecked"].filter((k) => !checkOn(k)).length;   // of the 5 checks, how many are switched off

  const itemUpBtn = (i: number) => {
    const it = b.items[i];
    if (it.skip) return <span className="up-dash">Left out of PACT</span>;
    if (it.uploaded) return <span className="up-done"><Icon n="check" size={12} />Uploaded</span>;
    if (b.voided) return <span className="up-dash">—</span>;
    if (!fiveOkLocal) return <button className="mini" disabled title="All 5 checks must pass (open Upload to PACT to verify or override the stamp)"><Icon n="upload" size={11} />Upload</button>;
    return <button className="mini" onClick={() => uploadItem(b.id, i)}><Icon n="upload" size={11} />Upload</button>;
  };

  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <div className="mhead">
          <span className="mono" style={{ background: MC[(b.id - 1) % MC.length] }}>{initials(b.vendor)}</span>
          <div><h2>{b.vendor}</h2><div className="sub">Invoice {b.invoice} · {b.dateFull} · GSTIN {b.vendorGst}</div></div>
          {b.voided
            ? <span className="pill void" style={{ marginLeft: "auto", fontSize: 11.5, padding: "5px 11px" }}><Icon n="lock" size={12} />{up ? "Uploaded" : "Voided"}</span>
            : off ? <span className="pill voff" style={{ marginLeft: "auto", fontSize: 11.5, padding: "5px 11px" }}><Icon n="shield" size={12} />Validation off</span>
            : <span className={"pill " + (v.status === "OK" && !stampAbsent ? "ok" : "err")} style={{ marginLeft: "auto", fontSize: 11.5, padding: "5px 11px" }}>{v.status === "OK" && !stampAbsent ? <><Icon n="check" size={12} />Verified</> : <><Icon n="alert" size={12} />Needs review</>}</span>}
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>

        <div className="mtabs">
          <button className={"mtab" + (tab === "scan" ? " active" : "")} onClick={() => setTab("scan")}><Icon n="image" size={15} />Scanned Bill</button>
          <button className={"mtab" + (tab === "data" ? " active" : "")} onClick={() => setTab("data")}><Icon n="file" size={15} />Extracted Data</button>
        </div>

        <div className="mbody">
          {tab === "scan" ? (
            <>
              <div className="scanwrap">
                {scanUrl && !scanBroken ? (
                  isPdf ? (
                    <iframe className="scanpdf" src={scanUrl} title={`Scanned bill — ${b.vendor}`} />
                  ) : (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img className="scanimg" src={scanUrl} alt={`Scanned bill — ${b.vendor}`} onError={() => setScanBroken(true)} />
                  )
                ) : (
                  <div className="scannone"><Icon n="image" size={30} /><span>No scanned bill on file for this invoice</span><small>The bill was added without an image. Everything else (line items, totals, checks) is still available on the Extracted Data tab.</small></div>
                )}
              </div>
              {scanUrl && !scanBroken && <div className="scancap"><Icon n="image" size={15} /><span>Original scanned bill · {b.vendor} · {b.invoice}</span></div>}
            </>
          ) : (
            <>
              <div className="facts">
                <div className="fact"><div className="k">Invoice Number</div><BillNoEdit b={b} setBillNo={setBillNo} /></div>
                <div className="fact"><div className="k">Invoice Date</div><div className="v">{b.dateFull}</div></div>
                <div className="fact"><div className="k">Vendor GSTIN</div><div className="v tnum">{b.vendorGst}</div></div>
                <div className="fact"><div className="k">Billed To</div><div className="v">{b.buyer} · {b.buyerGst}</div></div>
                <div className="fact"><div className="k">Google Drive</div><DriveTick key={b.id} b={b} save={saveDrive} /></div>
              </div>
              {b.note && <div className="noteban"><Icon n="alert" size={16} /><div>{b.note}</div></div>}
              <div className="tblhead"><span>Line items · upload to Pact item-by-item</span><span className="prog">{upDone}/{b.items.length} uploaded</span></div>
              <table className="items">
                <thead><tr><th>#</th><th>Item</th><th>HSN</th><th>Qty</th><th>UoM</th><th>Price</th><th>Net</th><th>Tax</th><th>GST</th><th>Gross</th><th>To Pact</th></tr></thead>
                <tbody>
                  {b.items.map((it, i) => (
                    <tr key={i}>
                      <td className="n">{i + 1}</td><td className="name">{it.name}</td><td>{it.hsn}</td>
                      <td className="n">{it.qty}</td><td>{it.uom}</td><td className="n">{it.price ?? "—"}</td>
                      <td className="n">{inr(it.net)}</td><td>{it.taxRate}</td><td className="n">{inr(it.gst)}</td><td className="n">{inr(it.gross)}</td>
                      <td className="up">{itemUpBtn(i)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="totgrid">
                <div className="tr"><span className="l">Taxable Value</span><span className="a tnum">₹{inr(b.taxable)}</span></div>
                <div className="tr"><span className="l">GST Amount</span><span className="a tnum">₹{inr(b.gstTotal)}</span></div>
                <div className="tr"><span className="l">Round Off</span><span className="a tnum">{b.roundOff}</span></div>
                {b.otherCharges && b.otherCharges.map((c, ci) => (
                  <div key={ci} className="tr"><span className="l">{c.label}</span><span className="a tnum">₹{inr(c.amount)}</span></div>
                ))}
                <div className="tr grand"><span className="l">Grand Total</span><span className="a tnum">₹{inr(b.grandTotal)}</span></div>
              </div>
              <div className="checks">
                <h3>Validation — 5 checks{off ? " (switched off for this bill)" : ""}</h3>
                {v.checks.map((c, i) => (
                  <div key={i} className={"chk " + c.status}>
                    <span className="ico"><Icon n={c.status === "pass" ? "check" : c.status === "fail" ? "x" : "dash"} size={13} /></span>
                    <div><div className="t">{c.label}</div><div className="d">{c.detail}</div></div>
                  </div>
                ))}
                {(["gateNo", "storeChecked"] as const).map((keyName) => {
                  const label = keyName === "gateNo" ? "Gate No. stamp" : "Store Checked stamp";
                  let cls = "na", icon = "dash", detail = "Auto-detecting on the scanned bill…";
                  if (!checkOn(keyName)) { cls = "na"; icon = "dash"; detail = "This check is switched off in the validation settings."; }
                  else if (!scanUrl) { cls = "na"; icon = "dash"; detail = "No scan on file to verify."; }
                  else if (!stampDone) { cls = "na"; icon = "refresh"; detail = "Auto-detecting the stamp on the scanned bill…"; }
                  else if (!dstamp!.ok) { cls = "na"; icon = "dash"; detail = "Auto-check unavailable — verify manually in Upload to PACT."; }
                  else { const okk = keyName === "gateNo" ? dstamp!.gateNo : dstamp!.storeChecked; cls = okk ? "pass" : "fail"; icon = okk ? "check" : "x"; detail = okk ? "Stamp detected on the scanned bill." : dstamp!.digital ? "This file is the supplier’s own computer PDF, not a scan of the stamped paper." : "Stamp not found on the scan — verify manually if it is actually stamped."; }
                  return (
                    <div key={keyName} className={"chk " + cls}>
                      <span className="ico"><Icon n={icon} size={13} /></span>
                      <div><div className="t">{label}{checkOn(keyName) ? "" : " — switched off"}</div><div className="d">{detail}</div></div>
                    </div>
                  );
                })}
              </div>
              <button className="btn btn-ghost" style={{ marginTop: 14 }} onClick={() => downloadTxt(b.id)}><Icon n="download" size={14} />Download extracted .txt</button>
            </>
          )}
        </div>

        <div className="mfoot" style={stampAbsent ? { flexWrap: "wrap", justifyContent: "flex-end" } : undefined}>
          <span style={stampAbsent ? { flexBasis: "100%" } : undefined} className={"status-big " + (b.voided || off ? "void" : v.status !== "OK" ? "err" : !stampDone ? "warn" : stampAbsent ? "err" : stampUnavailable ? "warn" : "ok")}>
            {b.voided ? <><Icon n="lock" size={17} />{up ? "Uploaded to Pact · frozen" : "Voided · frozen"}</> : off ? <><Icon n="shield" size={17} />Validation is off</> : v.status !== "OK" ? <><Icon n="alert" size={17} />{failCount} check{failCount === 1 ? "" : "s"} failed — review needed</> : !stampDone ? <><Icon n="shield" size={17} />Verifying bill stamps…</> : stampAbsent ? <><Icon n="alert" size={17} />{photoBusy ? "Checking the new photo…" : photoErr || (dstamp!.digital ? "This is the supplier’s own PDF, so it has no stamps. Add a photo or scan of the stamped paper bill here" : `${stampMissing} not found on the scan. Stamp the paper bill, then add its photo here`)}</> : stampUnavailable ? <><Icon n="shield" size={17} />3 checks passed · stamps couldn't be auto-checked — verify the scan, then upload</> : <><Icon n="shield" size={17} />{offN ? `${5 - offN} check${5 - offN === 1 ? "" : "s"} passed · ${offN} switched off` : "All 5 checks passed"}</>}
          </span>
          {stampAbsent && !b.voided && v.status === "OK" && <>
            <input ref={photoRef} type="file" accept="image/*,application/pdf,.pdf" hidden onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ""; newPhoto(x); }} />
            <button className="btn btn-ghost" style={{ padding: "10px 15px" }} disabled={photoBusy} onClick={() => photoRef.current?.click()}><Icon n="image" size={14} />{photoBusy ? "Checking…" : "Add stamped photo / PDF"}</button>
          </>}
          {canEdit(b) && <button className="btn btn-ghost" style={{ padding: "10px 15px" }} disabled={photoBusy} onClick={() => onEdit(b.id)}><Icon n="edit" size={14} />Edit</button>}
          <button className="btn btn-void" style={{ padding: "10px 15px" }} disabled={b.voided || photoBusy} onClick={() => voidBill(b.id)}><Icon n="ban" size={14} />Void</button>
          <ValidationSwitch b={b} st={b.voided ? "VOID" : off ? "OFF" : v.status !== "OK" || (!scanUrl && !noStamps) || stampAbsent ? "REVIEW" : !stampDone ? "CHECKING" : "OK"} stamp={stampDone ? dstamp! : undefined} set={setChecks} big />
          {b.voided
            ? <button className="btn btn-done" style={{ padding: "10px 15px" }}><Icon n="check" size={14} />{up ? "Uploaded" : "Voided"}</button>
            : !fiveOkLocal
              ? <button className="btn btn-primary" disabled style={{ padding: "10px 15px" }} title={stampAbsent ? stampMissing + " not found on the scan" : "All 5 checks must pass, or switch Validation off"}><Icon n="upload" size={14} />Upload all to Pact</button>
              : <button className="btn btn-primary" style={{ padding: "10px 15px" }} onClick={() => openPact(b.id)}><Icon n="upload" size={14} />Upload all to Pact</button>}
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

type Batch = BatchRow & { pk?: PackText /* Packing Size / UOM changed by hand */ };   // exp "" = worked out from past purchases (see expOf); expSet: a person typed or cleared it
const monthEnd = (ym: string) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).toISOString().slice(0, 10);   // "2026-06" -> 2026-06-30
const monthWord = (ym: string) => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
const DATE_WORD: Record<DateState, string> = { "": "", missing: "enter date", future: "in the future", before: "before mfg", expired: "expired" };

const fmtQty = (n: number) => Number(n.toFixed(3)).toLocaleString("en-IN");

// Session cache so re-opening the same bill does not re-run the (paid) vision call.
type StampResult = { gateNo: boolean; storeChecked: boolean; verified: boolean; digital?: boolean };
// Stamp check results are kept in this browser (owner 2026-12-18: the dashboard was slow because every
// open re-sent every bill photo to the AI check). A photo is checked once; its result is reused.
// v2: v1 could hold a "MIS ENTRY" stamp taken for Store Checked, so only its "not found" results are carried over.
const STAMP_KEY = "si-stamp-cache-v2";
const STAMP_CACHE: Record<string, StampResult> = (() => {
  try { return typeof window === "undefined" ? {} : JSON.parse(window.localStorage.getItem(STAMP_KEY) || "null")
    || Object.fromEntries(Object.entries(JSON.parse(window.localStorage.getItem("si-stamp-cache-v1") || "{}") as Record<string, StampResult>).filter(([, v]) => !v.storeChecked)); } catch { return {}; }
})();
const saveStampCache = () => {
  try {
    const keys = Object.keys(STAMP_CACHE);
    if (keys.length > 600) keys.slice(0, keys.length - 600).forEach((k) => delete STAMP_CACHE[k]);
    window.localStorage.setItem(STAMP_KEY, JSON.stringify(STAMP_CACHE));
  } catch { /* full: keep in memory */ }
};
// digital: the supplier's computer-made PDF, which cannot carry a stamp
type StampCheck = { ok: boolean; verified: boolean; gateNo: boolean; storeChecked: boolean; digital?: boolean; reason?: string };
const STAMP_INFLIGHT: Record<string, Promise<StampCheck>> = {};
// Shared stamp verifier — dedups in-flight calls and caches successful results
// so the inbox, the detail modal and the PACT modal never re-charge for the same scan.
async function fetchStamp(scan: string): Promise<StampCheck> {
  const c = STAMP_CACHE[scan];
  // A PDF with no stamp at all, checked before "digital" was known, is asked once more.
  const old = c && c.digital === undefined && !c.gateNo && !c.storeChecked && /\.pdf([?#]|$)/i.test(scan);
  if (c && !old) return { ok: true, verified: c.verified, gateNo: c.gateNo, storeChecked: c.storeChecked, digital: c.digital };
  if (STAMP_INFLIGHT[scan]) return STAMP_INFLIGHT[scan];
  const pr = (async (): Promise<StampCheck> => {
    try {
      const r = await fetch("/api/verify-stamp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ imageUrl: scan }) });
      const d = await r.json();
      if (d?.ok) {
        STAMP_CACHE[scan] = { gateNo: !!d.gateNo, storeChecked: !!d.storeChecked, verified: !!d.verified, digital: !!d.digital };
        saveStampCache();
        return { ok: true, verified: !!d.verified, gateNo: !!d.gateNo, storeChecked: !!d.storeChecked, digital: !!d.digital };
      }
      return { ok: false, verified: false, gateNo: false, storeChecked: false, reason: d?.reason };
    } catch {
      return { ok: false, verified: false, gateNo: false, storeChecked: false, reason: "error" };
    } finally {
      delete STAMP_INFLIGHT[scan];
    }
  })();
  STAMP_INFLIGHT[scan] = pr;
  return pr;
}

// Searchable, alphabetically-sorted dropdown that always opens DOWNWARD.
// Rendered into a body portal (position:fixed) so it is never clipped by the
// scrolling modal, unlike a native <select> whose direction the browser picks.
// `first` = the likeliest choices, shown at the top until something is typed. Without them the list starts with
// "1 Boiled Egg", and a stray click put that on a bill (owner 2026-12-24).
// The product list is long: it is sorted once, when a box on it is first opened (sorting in every box as a form
// appeared froze Add bill for half a second).
const byName = new Intl.Collator("en", { sensitivity: "base" }).compare;
const SORTED = new WeakMap<string[], string[]>();
const sortedOnce = (o: string[]) => { let s = SORTED.get(o); if (!s) { s = [...o].sort(byName); SORTED.set(o, s); } return s; };
let supCodes: Map<string, string> | null = null;
const supplierCode = (name: string) => { if (!supCodes) { supCodes = new Map(); for (const x of ALL_SUPPLIERS) if (!supCodes.has(x.name)) supCodes.set(x.name, x.code || ""); } return supCodes.get(name) || ""; };
function Combobox({ value, options, first, onChange, disabled, placeholder, codeFor }: { value: string; options: string[]; first?: string[]; onChange: (v: string) => void; disabled?: boolean; placeholder?: string; codeFor?: (o: string) => string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [rect, setRect] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH?: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  // Google-style: when typing, show only matches (name OR code), ranked so the
  // closest matches are at the top (starts-with > word-start > contains).
  const filtered = useMemo(() => {
    if (!open) return [];
    const sorted = sortedOnce(options);
    const t = q.trim().toLowerCase();
    if (!t) return first?.length ? [...first, ...sorted.filter((o) => !first.includes(o))] : sorted;
    const rank = (o: string) => {
      const name = o.toLowerCase();
      const code = (codeFor ? codeFor(o) : "").toLowerCase();
      if (name.startsWith(t) || (code && code.startsWith(t))) return 0;
      if (name.split(/[^a-z0-9]+/).some((w) => w && w.startsWith(t))) return 1; // word-start match (no dynamic RegExp)
      if (name.includes(t) || (code && code.includes(t))) return 2;
      return 99;
    };
    return sorted
      .map((o) => ({ o, r: rank(o) }))
      .filter((x) => x.r < 99)
      .sort((a, b) => a.r - b.r || byName(a.o, b.o))
      .map((x) => x.o);
  }, [open, options, q, codeFor, first]);
  // Opens below the box, or above it when the on-screen keyboard (or the screen edge) leaves too little room.
  const place = () => {
    const r = btnRef.current?.getBoundingClientRect(); if (!r) return;
    const k = (window as unknown as { __osk?: { top: number; bottom: number } }).__osk;
    const topLimit = (k ? k.top : 0) + 6, bottomLimit = (k ? k.bottom : window.innerHeight) - 6;
    const below = bottomLimit - (r.bottom + 4), above = r.top - 4 - topLimit;
    if (below >= 220 || below >= above) setRect({ left: r.left, top: r.bottom + 4, width: r.width, maxH: Math.max(120, Math.min(320, below)) });
    else setRect({ left: r.left, bottom: window.innerHeight - (r.top - 4), width: r.width, maxH: Math.max(120, Math.min(320, above)) });
  };
  const openIt = () => { if (disabled) return; place(); setQ(""); setOpen(true); };
  useEffect(() => {
    if (!open) return;
    // the on-screen keyboard (OnScreenKeyboard) types into this search box: tapping it must not close the list
    const onDoc = (e: MouseEvent) => { if ((e.target as Element)?.closest?.("[data-osk]")) return; if (!popRef.current?.contains(e.target as Node) && !btnRef.current?.contains(e.target as Node)) setOpen(false); };
    const onMove = () => place();
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => { document.removeEventListener("mousedown", onDoc); window.removeEventListener("scroll", onMove, true); window.removeEventListener("resize", onMove); };
  }, [open]);
  return (
    <>
      <button type="button" ref={btnRef} className={"psel cbx-val" + (disabled ? " disabled" : "")} disabled={disabled} onClick={() => (open ? setOpen(false) : openIt())}>
        <span className={value ? "cbx-txt" : "cbx-txt ph"}>{value ? (value + (codeFor && codeFor(value) ? ` (${codeFor(value)})` : "")) : (placeholder || "— select —")}</span>
        <span className="cbx-caret">▾</span>
      </button>
      {open && rect && createPortal(
        <div className="cbx-pop" ref={popRef} style={{ position: "fixed", left: rect.left, width: rect.width, ...(rect.bottom != null ? { bottom: rect.bottom } : { top: rect.top }), ...(rect.maxH ? { maxHeight: rect.maxH } : {}) }}>
          <div className="cbx-search"><Icon n="search" size={14} /><input autoFocus placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <div className="cbx-list">
            {filtered.length === 0 && <div className="cbx-empty">No matches</div>}
            {filtered.slice(0, 400).map((o, oi) => (
              <button type="button" key={o + "\u0000" + oi} className={"cbx-opt" + (o === value ? " sel" : "")} onClick={() => { onChange(o); setOpen(false); }}>{o}{codeFor && codeFor(o) ? <span className="cbx-code"> ({codeFor(o)})</span> : null}</button>
            ))}
            {filtered.length > 400 && <div className="cbx-empty">Showing first 400 — keep typing to narrow.</div>}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

/** The vouchers of the synced Stock Inward report, kept 5 minutes. Asked for on the Stock Inward home page already: in the
 *  inbox the stamp checks of all bills fill the browser's queue and this would wait behind them. null = not available. */
let siKept: { at: number; list: Promise<SiVoucher[] | null> } | null = null;
function siReport(): Promise<SiVoucher[] | null> {
  if (siKept && Date.now() - siKept.at < 5 * 60e3) return siKept.list;
  const list = fetch("/api/si-list?days=60", { priority: "high" } as RequestInit).then((r) => r.json()).then((d) => (d.ok ? (d.vouchers as SiVoucher[]) : null)).catch(() => null);
  siKept = { at: Date.now(), list };
  list.then((l) => { if (!l) siKept = null; });
  return list;
}

/** The PACT items whose name is like the name on the bill, best first. Finished goods (FG codes) are made here, hardly ever bought. */
const isMade = (name: string, code = productCode(name)) => /^FG/i.test(code);
const likeNames = (billName: string) => [...new Set(candidates(billName, 0.5, 40).map((c) => c.name))].filter((n) => shareWord(billName, n) && !isMade(n)).slice(0, 6);

// A line whose product is not in PACT's item list: nothing to convert until one is picked.
const NO_PRODUCT: PactProduct = { name: "", units: [], levels: {}, printLevel: null };
// The PACT unit of a bill line: the one saved on it, else worked out from the product's pack sizes, else the bill's own.
const unitFor = (it: Item, prod: PactProduct, own: string | null): string =>
  it.pactUnit || pactPack(prod, it.qty, it.uom, it.name)?.unit || (it.pactUnit === "" || !own ? "" : prod.units.find((u) => canonUnit(u) === canonUnit(own)) || "");

// The expiry read from the bill. Bills added before 24 Dec 2026 have it only in the note: used when it can only be this item's.
// The note has them in the order of the lines, so with several lines there must be one for each.
const noteExp = (b: Bill, i: number): string => { const exp = noteDate(b, i), day = isoDate(b.dateFull); return exp && !b.items[i].mfg && isStamp({ exp }, stampDates(b.note, day), day) ? "" : exp; };
const noteDate = (b: Bill, i: number): string => { if (b.items[i].exp === "") return ""; const all = Array.from((b.note || "").matchAll(/\bEXP: (\d{4}-\d{2}-\d{2})/g), (m) => m[1]); return all.length === b.items.length ? all[i] : ""; };

/** The PACT supplier of a bill: the one a person picked on it, else the one its GSTIN or name matches, else the printed name. */
const pactSupplierOf = (x: { vendor: string; vendorGst?: string; items?: { pactSupplier?: string }[] }) => x.items?.[0]?.pactSupplier || matchSupplier(x.vendorGst || "", x.vendor).supplier?.name || x.vendor;
const asCopy = (x: { vendor: string; vendorGst?: string; invoice: string; dateFull?: string; note?: string; items?: Item[] }) => ({ supplier: pactSupplierOf(x), invoice: x.invoice, dateFull: x.dateFull, note: x.note });
/** Was this bill posted or voided, or is it being saved in PACT, on another computer? Read from the database just before posting. */
async function postedElsewhere(id: number, looked: boolean): Promise<{ why: string; unsure?: boolean } | null> {
  if (!supabase) return null;
  try {
    const { data, error } = await supabase.from("bills").select("voided,items").eq("id", id).maybeSingle();
    if (error || !data) return { why: "Not posted: the bill could not be read from the database. Check the internet and press it again." };
    const items = (data.items as Item[] | null) || [], doc = items.find((it) => it.pactDocNo)?.pactDocNo;
    if (data.voided || (items.length > 0 && items.every((it) => it.uploaded))) return { why: `Not posted: this bill was already ${doc ? `posted as ${doc}` : "posted or voided"} on another computer. Refresh the page.` };
    if (items[0]?.pactSaving && !looked) return { why: "Not posted: this bill was being saved in PACT and no answer came. Look in PACT for it first.", unsure: true };
    return null;
  } catch { return { why: "Not posted: the bill could not be read from the database. Check the internet and press it again." }; }
}
const readingDates = new Set<number>();   // bills whose photo is being read again for the dates
/** "01 Jan, 02:13 pm" */
const clock = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
/** The purchase quantity being typed: taken over half a second after the last key, on Enter and on leaving the field. */
function QtyInput({ value, onSet, label, placeholder, title, disabled }: { value: string; onSet: (n: number | null) => void; label: string; placeholder: string; title: string; disabled: boolean }) {
  const [text, setText] = useState<string | null>(null), wait = useRef<ReturnType<typeof setTimeout>>(), last = useRef<string | null>(null);
  const set = useRef(onSet); set.current = onSet;
  const take = () => { clearTimeout(wait.current); const v = last.current; last.current = null; if (v != null && v.trim() !== value) set.current(Number(v) > 0 ? Number(v) : null); };
  const go = useRef(take); go.current = take;
  useEffect(() => () => go.current(), []);   // "Done" pressed while typing
  return <input type="number" min={0} step="any" className="pnuminp tnum" value={text ?? value} placeholder={placeholder} aria-label={label} title={title} disabled={disabled}
    onChange={(e) => { setText(e.target.value); last.current = e.target.value; clearTimeout(wait.current); wait.current = setTimeout(() => go.current(), 500); }}
    onKeyDown={(e) => { if (e.key === "Enter") take(); }} onBlur={() => { take(); setText(null); }} />;
}
/** Only on a computer where PACT keeps no login yet: log in once here, so that no posting stops for it (owner 2027-01-01). */
function PactLogin() {
  const [need, setNeed] = useState(false), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  useEffect(() => { const look = () => setNeed(pactRemembered() === false); look(); const t = setInterval(look, 5000); return () => clearInterval(t); }, []);
  if (!need) return null;
  return <button type="button" className="btn btn-ghost" disabled={busy} style={{ color: "#b45309", borderColor: "#fcd34d" }} title={msg || "PACT has no saved login in this browser, so posting a bill would stop at PACT's login page. Log in once here with Remember Me ticked. Each browser (Chrome, Edge) has its own."}
    onClick={async () => { setBusy(true); setMsg(""); const why = await setUpPact(); setBusy(false); setMsg(why); setNeed(pactRemembered() === false); }}><Icon n="alert" size={14} />{busy ? "Logging in…" : msg ? "PACT login not saved · try again" : "Log in to PACT once"}</button>;
}
function PactUpload({ b, bills, onSync, onClose, onConfirm, uploadItem, patchItem, patchItems, patchFresh, claimPost, setBillNo }: { claimPost: (b: Bill, supplier: string, looked: boolean, cancelled: string[]) => Promise<{ why: string; unsure?: boolean; held?: boolean }>; patchFresh: (id: number, patch: Partial<Item>) => Promise<unknown>; setBillNo: (id: number, invoice: string) => void; b: Bill; bills: Bill[]; onSync: (id: number) => Promise<PactLook>; onClose: () => void; onConfirm: (labels?: "printed" | "failed") => void; uploadItem: (id: number, i: number) => void; patchItem: (id: number, idx: number, patch: Partial<Item>) => void; patchItems: (id: number, patches: Record<number, Partial<Item>>) => void }) {
  const [vEdit, setVEdit] = useState<string | null>(null);   // PACT voucher correction (posted bills)
  const lines: PactLine[] = useMemo(() => b.items.map((it) => resolveLine(it)), [b]);
  const sup = useMemo(() => matchSupplier(b.vendorGst, b.vendor), [b]);
  const [ackNoSupplier, setAckNoSupplier] = useState(false);
  const duplicate = checkOn("duplicate") && (b.note || "").startsWith(DUPLICATE_NOTE) ? (b.note as string).split(" · ")[0] : "";
  const [ackDuplicate, setAckDuplicate] = useState(false);
  // Suppliers added in PACT after our list was exported are known from PACT's own vouchers.
  const [supVer, setSupVer] = useState(0);
  useEffect(() => { let on = true; siReport().then((l) => { if (l && addPactSuppliers(l.map((v) => v.supplier)) && on) setSupVer((x) => x + 1); }); return () => { on = false; }; }, []);
  // What a person picked wins, then the match, then what a person picked on an earlier bill with this name.
  const [pickedSupplier, setPickedSupplier] = useState<string>(b.items[0]?.pactSupplier || "");
  const selSupplierName = useMemo(() => pickedSupplier || matchSupplier(b.vendorGst, b.vendor).supplier?.name || confirmedSupplier(bills, b) || "", [pickedSupplier, b, bills, supVer]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pickSupplier = (name: string) => {
    if (name === selSupplierName && pickedSupplier) return;
    setPickedSupplier(name);
    setAckNoSupplier(false);
    if (name !== selSupplierName) { setInPact([]); setAckInPact(false); setPactAsked(""); }   // looked up again under the new supplier
    patchItem(b.id, 0, { pactSupplier: name });
  };
  const supplierNames = useMemo(() => ALL_SUPPLIERS.map((sp) => sp.name), [supVer]);   // eslint-disable-line react-hooks/exhaustive-deps
  const chosenSup = useMemo(() => ALL_SUPPLIERS.find((sp) => sp.name === selSupplierName) || null, [selSupplierName]);
  const allNames = useMemo(() => CATALOG.filter((p) => !isInactive(p)).map((p) => p.name), [catalogVersion()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const likes = useMemo(() => b.items.map((it) => likeNames(it.name)), [b]);
  // Is this bill in PACT already? Looked up in the synced Stock Inward report (up to an hour old).
  const [inPact, setInPact] = useState<SiVoucher[]>([]);
  const [ackInPact, setAckInPact] = useState(false);
  // Correcting the bill number: everything that was found under the old number is looked up again under the new one.
  const [noEdit, setNoEdit] = useState<string | null>(null);
  const noWas = b.items[0]?.billNoWas || "";
  const saveNo = () => {
    const v = (noEdit || "").trim().replace(/\s+/g, " ");
    setNoEdit(null);
    if (!v || v === b.invoice) return;
    setInPact([]); setAckInPact(false); setAckDuplicate(false); setPactAsked("");
    setBillNo(b.id, v);
  };
  // The number first read on the bill is in PACT: said, not blocked (owner 2026-12-25: a different number is posted).
  const [wasInPact, setWasInPact] = useState("");
  useEffect(() => {
    setWasInPact("");
    if (!noWas || keyOf(noWas) === keyOf(b.invoice)) return;
    let on = true;
    fetch("/api/in-pact?" + new URLSearchParams({ vendor: b.vendor, gst: b.vendorGst, invoice: noWas, date: isoDate(b.dateFull) }), { cache: "no-store" })
      .then((r) => r.json()).then((d) => { if (on && d?.ok) setWasInPact((d.vouchers as SiVoucher[]).slice(0, 2).map((v) => v.docNo).join(" and ")); }).catch(() => {});
    return () => { on = false; };
  }, [noWas, b.invoice, b.vendor, b.vendorGst, b.dateFull]);
  // Save was pressed for this bill but PACT did not confirm: it may be in PACT, so it is not posted again before somebody looked.
  const unsureKey = `si-unsure-${b.id}`;
  const [unsure, setUnsure] = useState(() => { try { return !!b.items[0]?.pactSaving || !!localStorage.getItem(unsureKey); } catch { return !!b.items[0]?.pactSaving; } });
  const [ackUnsure, setAckUnsure] = useState(false);
  const markUnsure = (v: boolean) => { setUnsure(v); setAckUnsure(false); try { if (v) localStorage.setItem(unsureKey, new Date().toISOString()); else localStorage.removeItem(unsureKey); } catch { /* ignore */ } };
  // The same paper bill, posted from this dashboard already (another copy of it in the inbox). Known at once, without waiting
  // for PACT's report, and not to be ticked away: it doubles the stock.
  const [cancelledThere, setCancelledThere] = useState<string[]>([]);   // vouchers a person says were cancelled in PACT, one by one
  const twin = useMemo(() => { const me = asCopy(b); return Array.from(new Set(bills.filter((x) => x.id !== b.id && repeatBill(me, asCopy(x))).flatMap((x) => x.items.filter((it) => it.uploaded && it.pactDocNo).map((it) => it.pactDocNo as string)))); }, [b, bills]);
  const twinDocs = twin.filter((d) => !cancelledThere.includes(d)), twinDoc = twinDocs[0] || "";
  const postedTwice = twinDocs.length > 0 && checkOn("inPact");
  const [pactAsked, setPactAsked] = useState<"" | "done" | "failed">("");
  useEffect(() => {
    if (b.voided || b.items.every((it) => it.uploaded)) return;
    if (!checkOn("inPact")) { setPactAsked("done"); return; }   // switched off in the validation settings
    let on = true;
    const late = setTimeout(() => { if (on) setPactAsked((a) => a || "failed"); }, 10000);   // never hold a bill back for long
    const add = (vs: SiVoucher[]) => setInPact((m) => {
      // One list has no dates (the hourly report): a voucher found in both keeps the copy that has them.
      const dated = (v?: SiVoucher) => !!v?.lines.some((l) => l.mfg), better = (x: SiVoucher) => { const v = vs.find((y) => y.docNo === x.docNo); return !dated(x) && dated(v) ? v! : x; };
      return [...m.map(better), ...vs.filter((v) => !m.some((x) => x.docNo === v.docNo))];
    });
    const recent = siReport().then((l) => { if (on && l) add(l.filter((v) => billOfVoucher(v, [b], (x) => selSupplierName || x.vendor))); return !!l; });
    // the report covers only the last weeks: older vouchers come from the purchase history
    const older = fetch("/api/in-pact?" + new URLSearchParams({ vendor: selSupplierName || b.vendor, gst: selSupplierName ? "" : b.vendorGst, invoice: b.invoice, date: isoDate(b.dateFull) }), { cache: "no-store" })
      .then((r) => r.json()).then((d) => { if (on && d?.ok) add(d.vouchers); return !!d?.ok; }).catch(() => false);
    Promise.all([recent, older]).then((ok) => { if (on) setPactAsked(ok.every(Boolean) ? "done" : "failed"); });
    return () => { on = false; clearTimeout(late); };
  }, [b, selSupplierName]);
  const [nameOk, setNameOk] = useState<Record<number, string>>({});   // odd product a person said is right
  const today = localDay();

  // Dates come from the bill, or are typed in: a date that was not read stays blank (owner 2026-12-25).
  const [batchRows, setBatches] = useState<Record<number, Batch[]>>(() =>
    Object.fromEntries(b.items.map((it, i) => [i, withPacks(startBatches(it, noteExp(b, i)), it.packs)])));
  const [editing, setEditing] = useState<Record<number, boolean>>({});
  const [selProduct, setSelProduct] = useState<Record<number, string>>(() =>
    Object.fromEntries(b.items.map((it, i) => [i, offInPact(it) ? "" : it.pactProduct || ((it.review || !it.uploaded) && !lines[i].confidence ? "" : lines[i].product)])));
  // Product for line i: the code picked with "Add bill" wins (PACT names are not unique),
  // as long as the line still shows that product.
  const prodFor = (i: number, billName: string) =>
    (b.items[i].pactCode && selProduct[i] === b.items[i].pactProduct ? productByCode(b.items[i].pactCode) : undefined)
    || productByName(selProduct[i]) || (selProduct[i] ? matchProduct(billName).product : NO_PRODUCT);
  const [selUnit, setSelUnit] = useState<Record<number, string>>(() =>
    Object.fromEntries(b.items.map((it, i) => [i, selProduct[i] ? unitFor(it, prodFor(i, lines[i].billName), lines[i].unit) : ""])));
  // Packing Size and UOM changed by hand stand on the batch row (pk) and are saved on the bill, apart from the dates: changing them says
  // nothing about the dates of the line.
  const packTyped = useRef(new Set<number>());
  const savePacks = useRef(() => {});
  const [pushing, setPushing] = useState(false);
  const [pushErr, setPushErr] = useState<string>(() => (b.items[0]?.pactFailed && b.items.some((it) => !it.uploaded) ? `Last try was not posted: ${b.items[0].pactFailed}` : ""));
  // The rows with their quantity in the purchase unit picked now.
  const batches: Record<number, Batch[]> = Object.fromEntries(b.items.map((it, i) => {
    // No product yet: the batches show the quantities read from the bill, in the bill's own unit.
    const f = selUnit[i] ? batchFactor(prodFor(i, lines[i].billName), it, selUnit[i]) : 1;
    return [i, (batchRows[i] || []).map((x) => ({ ...x, qty: rowQty(x, f) }))];
  }));

  // Dates typed here are kept on the bill at once, not only when it is posted (owner 2026-12-25).
  const typed = useRef(new Set<number>()), unsaved = useRef(new Set<number>());
  const touch = (i: number) => { typed.current.add(i); unsaved.current.add(i); };
  const saveRows = useRef(() => {});
  saveRows.current = () => {
    const out: Record<number, Partial<Item>> = {};
    unsaved.current.forEach((i) => { if (!b.items[i].uploaded && batchRows[i]?.length) out[i] = rowsToSave(batchRows[i], selUnit[i] ? batchFactor(prodFor(i, lines[i].billName), b.items[i], selUnit[i]) : null); });
    unsaved.current.clear();
    if (Object.keys(out).length) patchItems(b.id, out);
    savePacks.current();
  };
  useEffect(() => { if (!unsaved.current.size) return; const t = setTimeout(() => saveRows.current(), 900); return () => clearTimeout(t); }, [batchRows]);
  useEffect(() => () => saveRows.current(), []);
  savePacks.current = () => {
    const out: Record<number, Partial<Item>> = {};
    packTyped.current.forEach((i) => { const p = packsOf(batchRows[i] || []); if (!b.items[i].uploaded && JSON.stringify(p) !== JSON.stringify(b.items[i].packs)) out[i] = { packs: p }; });
    packTyped.current.clear();
    if (Object.keys(out).length) patchItems(b.id, out);
  };
  useEffect(() => { if (!packTyped.current.size) return; const t = setTimeout(() => savePacks.current(), 900); return () => clearTimeout(t); }, [batchRows]);
  useEffect(() => () => savePacks.current(), []);
  const setPack = (i: number, bi: number, pk: PackText) => { packTyped.current.add(i); setBatches((m) => ({ ...m, [i]: m[i].map((x, k) => (k === bi ? { ...x, pk } : x)) })); };
  // Dates that arrive while this window is open (read from the photo, or found in PACT) go into the lines nobody has changed.
  useEffect(() => { setBatches((m) => Object.fromEntries(b.items.map((it, i) => [i, !it.pactLines?.length && (typed.current.has(i) || it.uploaded) ? m[i] : withPacks<Batch>(startBatches(it, noteExp(b, i)), packTyped.current.has(i) ? null : it.packs).map((r, k) => (packTyped.current.has(i) ? { ...r, pk: m[i]?.[k]?.pk } : r))]))); }, [b.items]);   // eslint-disable-line react-hooks/exhaustive-deps

  // A bill saved without dates: its photo is read once more, and the dates go to the same lines.
  const open = !b.voided && !b.items.every((it) => it.uploaded);
  const lacks = (it: Item) => !it.uploaded && !it.skip && !it.batches && (!it.mfg || !it.exp);
  const [reading, setReading] = useState(() => readingDates.has(b.id));
  useEffect(() => {
    const [fileUrl, at] = (b.scanUrl || "").split("#page=");
    if (!open || !fileUrl || readingDates.has(b.id) || b.items.some((it) => it.datesRead) || !b.items.some(lacks)) return;
    readingDates.add(b.id); setReading(true);
    fetch("/api/extract-bill", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileUrl, page: Number(at) || 1 }) })
      .then((r) => r.json()).then((j) => {
        if (!j?.ok || !Array.isArray(j.bill?.items)) return;   // tried again the next time
        const at = sameBill(b, j.bill) ? sameLine(b.items, j.bill.items) : [];
        patchItems(b.id, Object.fromEntries(b.items.map((it, i) => [i, { ...(at[i] >= 0 && !it.uploaded && !typed.current.has(i) ? addDates(it, j.bill.items[at[i]]) : null), datesRead: true }])));
      }).catch(() => { /* the dates are typed in */ }).finally(() => { readingDates.delete(b.id); setReading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.id]);
  // This very bill in PACT (the same bill number, letter for letter): its voucher's dates are the verified ones (owner 2026-12-30). They
  // fill what is missing and answer what was asked. An "expiry" that is only the date of a stamp goes away first.
  useEffect(() => {
    if (!open) return;
    const day = isoDate(b.dateFull), stamps = stampDates(b.note, day), out: Record<number, Partial<Item>> = {};
    const mine = inPact.filter((v) => !v.gone && !!keyOf(b.invoice) && keyOf(v.billNo) === keyOf(b.invoice) && v.lines.some((l) => l.mfg));
    const sets = mine.map((v) => voucherDates(b.items.map((it) => ({ qty: it.qty, skip: it.skip, code: itemCode(it) })), v.lines));
    b.items.forEach((it, i) => {
      if (it.uploaded || it.skip || typed.current.has(i)) return;
      const wipe: Partial<Item> | null = isStamp(it, stamps, day) ? { exp: "", expAsk: undefined } : null;
      // Two vouchers of one bill number that say different things: a person decides.
      const got = sets.map((x) => x[i]).filter(Boolean), one = got.length && got.every((x) => JSON.stringify(x!.map((l) => [l.mfg, l.exp])) === JSON.stringify(got[0]!.map((l) => [l.mfg, l.exp]))) ? got[0] : null;
      const d = one ? fromVoucher({ ...it, ...wipe }, one, mine[sets.findIndex((x) => x[i] === one)].docNo) : null;
      if (wipe || d) out[i] = { ...wipe, ...d };
    });
    if (Object.keys(out).length) patchItems(b.id, out);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.id, b.items, inPact]);
  // The product and unit picked here follow the bill when they are filled in from PACT.
  const itemsWere = useRef(b.items);
  useEffect(() => {
    b.items.forEach((it, i) => { const w = itemsWere.current[i];
      if (it.pactProduct && it.pactProduct !== w?.pactProduct) setSelProduct((m) => ({ ...m, [i]: it.pactProduct! }));
      if (it.pactUnit !== undefined && (it.pactUnit !== w?.pactUnit || it.pactProduct !== w?.pactProduct)) setSelUnit((m) => ({ ...m, [i]: it.pactUnit! })); });
    itemsWere.current = b.items;
  }, [b.items]);
  // A product that is switched off in PACT, picked before that was checked, is taken off the line: the right one is looked for again (owner 2026-12-31).
  const offLines = b.items.map((it, i) => (offInPact(it) ? i : -1)).filter((i) => i >= 0).join(",");
  useEffect(() => {
    if (!open || !offLines) return;
    const at = offLines.split(",").map(Number);
    setSelProduct((m) => ({ ...m, ...Object.fromEntries(at.map((i) => [i, ""])) })); setSelUnit((m) => ({ ...m, ...Object.fromEntries(at.map((i) => [i, ""])) }));
    patchItems(b.id, Object.fromEntries(at.map((i) => [i, { pactProduct: undefined, pactCode: undefined, pactUnit: undefined, pactQty: undefined, qtyManual: undefined, qtyWas: undefined, qtyOk: undefined, confirmed: undefined, autoPick: undefined, review: true }])));
  }, [b.id, offLines]);   // eslint-disable-line react-hooks/exhaustive-deps
  // First of all: is this very bill in PACT already? Then it is shown as posted, with everything PACT has, and not posted again.
  const [looked, setLooked] = useState(!open);
  useEffect(() => { if (!open || !checkOn("inPact")) { setLooked(true); return; } let on = true; onSync(b.id).finally(() => { if (on) setLooked(true); }); return () => { on = false; }; }, [b.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Bills read before the product written beside a handwritten date counted more than its number: the photo is read once more (2027-01-01).
  useEffect(() => {
    const [fileUrl, at] = (b.scanUrl || "").split("#page=");
    if (!open || !looked || !fileUrl || readingDates.has(b.id) || (b.items[0]?.datesRules || 0) >= 2 || !reread(b.items)) return;
    readingDates.add(b.id); setReading(true);
    fetch("/api/extract-bill", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileUrl, page: Number(at) || 1 }) })
      .then((r) => r.json()).then((j) => {
        if (!j?.ok || !Array.isArray(j.bill?.items)) return;
        const now = sameBill(b, j.bill) ? sameLine(b.items, j.bill.items) : [];
        patchItems(b.id, Object.fromEntries(b.items.map((_, i) => [i, { ...(now[i] >= 0 && !typed.current.has(i) ? afterReread(b.items, i, j.bill.items[now[i]]) : null), ...(i ? {} : { datesRules: 2 }) }])));
      }).catch(() => { /* asked as before */ }).finally(() => { readingDates.delete(b.id); setReading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.id, looked]);
  // Products and units nobody has settled, from what PACT holds (knownUnits.ts). What is not known stays open for a person.
  const [bought, setBought] = useState<Bought[] | null>(null);
  useEffect(() => {
    if (!open || !looked || !pactAsked || b.items.every((it) => it.skip || it.uploaded || (unitSettled(it) && (it.unitSet || !bought)))) return;
    const own = inPact.filter((v) => !v.gone && !!keyOf(b.invoice) && keyOf(v.billNo) === keyOf(b.invoice)), pair = own.length === 1 ? pairLines(b.items.map((it) => ({ qty: it.qty, skip: it.skip, code: itemCode(it) })), own[0].lines).of : [];
    const out: Record<number, Partial<Item>> = {};
    b.items.forEach((it, i) => {
      if (it.skip || it.uploaded) return;
      // In single pieces, although PACT always buys it by the carton or bag: the same stock, and one label per pack instead of one per piece.
      if (unitSettled(it) && !it.unitSet && !it.qtyManual && bought) {
        const p = productByCode(itemCode(it))!, u = it.pactUnit || selUnit[i], f = u ? lineFactor(p, it, u) : null, pack = f != null ? usualPack(p, it.qty * f, u, bought.find((x) => x.code.toUpperCase() === itemCode(it).toUpperCase())?.unit) : null;
        if (pack && !typed.current.has(i) && !it.batches) { out[i] = { pactUnit: pack, pactQty: undefined, unitSet: true }; return; }
      }
      if (it.confirmed || it.qtyManual || unitSettled(it)) return;
      const v = pair[i] ? fromLines(pair[i]!, productByCode) : null, k = v || fromEarlier(bills, { id: b.id, vendor: b.vendor, vendorGst: b.vendorGst, dateFull: b.dateFull }, it, activeByCode, pactSupplierOf);
      const has = itemCode(it).toUpperCase();
      if (k && (!has || has === k.code.toUpperCase())) { const d = knownPatch(it, k); if (d.pactCode && (d.pactCode !== it.pactCode || d.pactUnit !== it.pactUnit || d.pactQty !== it.pactQty)) out[i] = { ...d, review: undefined, autoPick: true }; return; }
      // Sold to us by this supplier at exactly this price: offered, and approved by Confirm & Post like any suggestion.
      const one = !has && bought ? byHsnAlone(it, bought, activeByCode, (p) => pactPack(p as PactProduct, it.qty, it.uom, it.name)?.unit) : null;
      if (one) { out[i] = { ...knownPatch(it, one), review: undefined, autoPick: true }; return; }
      const gone = !has && it.skip === undefined ? leftBefore(bills, b, it.name, pactSupplierOf) : undefined;
      if (gone) { out[i] = { skip: true, skipFrom: gone }; return; }
      const m = !has && bought ? byPrice(it, bought, activeByCode) || byHsnPrice(it, bought, activeByCode) : null;
      if (m) out[i] = { ...knownPatch(it, m), review: true };
    });
    if (Object.keys(out).length) patchItems(b.id, out);
    // A suggestion that has only a word in common and was never bought from this supplier is no suggestion ("Coconut Milk Can" for "T20 MILK").
    if (bought) b.items.forEach((it, i) => { if (it.review && !itemCode(it) && !out[i] && selProduct[i] === lines[i].product && ((lines[i].confidence < 75 && !bought.some((x) => x.code.toUpperCase() === productCode(lines[i].product).toUpperCase())) || wrongKind(it.hsn, productCode(lines[i].product), bought))) { setSelProduct((x) => ({ ...x, [i]: "" })); setSelUnit((x) => ({ ...x, [i]: "" })); } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.items, looked, pactAsked, inPact, bought]);
  useEffect(() => {
    if (!open) return;
    let on = true;
    fetch("/api/vendor-products?" + new URLSearchParams({ vendor: selSupplierName || b.vendor, gst: selSupplierName ? "" : b.vendorGst })).then((x) => x.json()).then((d) => { if (on && d?.ok) setBought(d.products); }).catch(() => { /* picked by hand */ });
    return () => { on = false; };
  }, [b.id, selSupplierName]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Still no date: this very bill in PACT, or another copy of it here. Never another purchase of the product. A date equal
  // to or after the bill's own is left out: that is how a filled-in "today" looks.
  useEffect(() => {
    if (!open || reading) return;
    const day = isoDate(b.dateFull), me = asCopy(b), fits = (mfg?: string) => !!mfg && !!day && mfg < day;
    const copies = bills.filter((x) => x.id !== b.id && repeatBill(me, asCopy(x)));
    const out: Record<number, Partial<Item>> = {};
    b.items.forEach((it, i) => {
      if (!lacks(it) || it.mfg || typed.current.has(i)) return;
      const code = codeAt(i), once = !!code && b.items.filter((_, k) => codeAt(k) === code).length === 1;
      for (const v of once ? inPact : []) {
        const ls = v.lines.filter((l) => l.code.toUpperCase() === code);
        if (!ls.length || !ls.every((l) => fits(l.mfg))) continue;
        const d = addDates(it, readDates({ mfg: ls[0].mfg, exp: ls[0].exp, batches: ls.map((l) => ({ mfg: l.mfg, exp: l.exp })) }));
        if (d) { out[i] = { ...d, datesFrom: v.docNo }; return; }
      }
      for (const x of copies) {
        const k = sameLine([it], x.items)[0], from = x.items[k];
        const d = from && fits(from.mfg) ? addDates(it, from) : null;
        if (d) { out[i] = { ...d, datesFrom: `bill copy ${x.invoice}` }; return; }
      }
    });
    if (Object.keys(out).length) patchItems(b.id, out);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.id, b.items, inPact, reading]);

  const setBatch = (i: number, bi: number, patch: Partial<Batch>) => { touch(i);
    setBatches((m) => ({ ...m, [i]: m[i].map((x, k) => (k === bi ? { ...x, ...patch } : x)) })); };
  const split = (i: number) => {
    const cur = batches[i] || [];
    if (!cur.length) return;
    touch(i);
    const nid = Math.max(-1, ...cur.map((x) => x.id)) + 1;
    // New row inherits the source row's per-row packaging selections.
    if (cur.some((x) => x.pk)) packTyped.current.add(i);
    setBatches((m) => {
      const c = m[i];
      // First split (1 -> 2) zeroes the original row too, so all rows start at 0 for manual entry.
      const base = c.length === 1 ? c.map((x) => ({ ...x, qty: 0 as number | "", read: undefined })) : c;
      return { ...m, [i]: [...base, { ...c[c.length - 1], id: nid, qty: 0, read: undefined }] };
    });
  };
  const removeBatch = (i: number, bi: number) => { touch(i); if (batchRows[i]?.some((x) => x.pk)) packTyped.current.add(i); setBatches((m) => ({ ...m, [i]: m[i].filter((_, k) => k !== bi) })); };
  const pickProduct = (i: number, name: string) => {
    setSelProduct((s) => ({ ...s, [i]: name }));
    // Keep the code in step with the product, and a pick settles a line flagged for review. A quantity corrected by hand stays when its unit does.
    const it = b.items[i], keepQty = !!it.qtyManual && !!productByName(name)?.units.includes(it.pactUnit || "");
    patchItem(b.id, i, { pactProduct: name, pactCode: name === it.pactProduct && it.pactCode ? it.pactCode : productByName(name)?.code || undefined, review: undefined, autoPick: undefined, confirmed: true, pactQty: name === selProduct[i] || keepQty ? it.pactQty : undefined, ...(keepQty ? {} : { qtyManual: undefined, qtyWas: undefined, qtyOk: undefined }), skip: undefined });
    // The new product may not come in the old unit: work it out again.
    const np = productByName(name);
    if (np && !np.units.some((u) => canonUnit(u) === canonUnit(selUnit[i]))) {
      const u = pactPack(np, it.qty, it.uom, it.name)?.unit || "";
      setSelUnit((s) => ({ ...s, [i]: u }));
      patchItem(b.id, i, { pactUnit: u });
    }
    // Reset this item's per-row packaging so it re-derives from the new product.
    if (batchRows[i]?.some((x) => x.pk)) { packTyped.current.add(i); setBatches((m) => ({ ...m, [i]: m[i].map((x) => ({ ...x, pk: undefined })) })); }
  };

  // A line left for review whose wording is known by now (BILL_NAMES): settle it when the bill is opened.
  useEffect(() => {
    if (!looked || allUploaded(b) || b.voided) return;   // after the look into PACT, which reads the bill again and would undo it
    const mine = BILL_NAMES.filter((a) => keyOf(a.vendor) === keyOf(sup.supplier?.name || b.vendor));
    b.items.forEach((it, i) => {
      if (!it.review || it.pactProduct || it.uploaded || it.skip) return;
      const a = aliasOf(it.name, mine);
      const p = a && productByCode(a.code);
      if (!a || !p) {
        // Confirmed by a person on an earlier bill of this supplier, or exactly the name of one PACT item.
        const known = activeByCode(confirmedCode(bills, b, it.name, pactSupplierOf) || "") || exactProduct(CATALOG, it.name);
        if (!known) return;
        const unit = pactPack(known, it.qty, it.uom, it.name)?.unit || (known.name === selProduct[i] ? selUnit[i] : "") || "";
        setSelProduct((s) => ({ ...s, [i]: known.name })); setSelUnit((s) => ({ ...s, [i]: unit }));
        patchItem(b.id, i, { pactProduct: known.name, pactCode: known.code, ...(unit ? { pactUnit: unit } : {}), review: undefined });
        return;
      }
      const u = a.unit || pactPack(p, it.qty, it.uom, it.name)?.unit || "";
      setSelProduct((s) => ({ ...s, [i]: p.name })); setSelUnit((s) => ({ ...s, [i]: u }));
      patchItem(b.id, i, { pactProduct: p.name, pactCode: a.code, pactUnit: u, review: undefined, autoPick: true });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.id, looked, b.items]);

  // PACT books some goods as two products (a bowl and its lid): the second one goes with the first.
  useEffect(() => {
    if (!open) return;
    const mine = BILL_NAMES.filter((a) => a.with && keyOf(a.vendor) === keyOf(selSupplierName || b.vendor)), out: Record<number, Partial<Item>> = {};
    b.items.forEach((it, i) => { const a = it.uploaded || it.skip || it.pactWith !== undefined ? undefined : aliasOf(it.name, mine); if (a && a.code === itemCode(it).toUpperCase() && activeByCode(a.with)) out[i] = { pactWith: a.with }; });
    if (Object.keys(out).length) patchItems(b.id, out);
  }, [b.items, selSupplierName]);   // eslint-disable-line react-hooks/exhaustive-deps
  // This supplier's wording for this very product, checked against PACT's vouchers (BILL_NAMES): no question about the different name.
  const verified = (i: number) => aliasOf(b.items[i].name, BILL_NAMES.filter((a) => keyOf(a.vendor) === keyOf(selSupplierName || b.vendor)))?.code === itemCode(b.items[i]).toUpperCase();
  // A product was picked, but under this HSN code and price this supplier has only ever sold us another one: said, with one press to change it.
  const hsnSays = (i: number) => { const it = b.items[i], m = open && !it.skip && !it.uploaded && !!selProduct[i] && bought ? byHsnAlone(it, bought, activeByCode, (p) => pactPack(p as PactProduct, it.qty, it.uom, it.name)?.unit) : null, p = m ? productByCode(m.code) : undefined; return p && p.name !== selProduct[i] ? p.name : ""; };
  // Loose caps on the bill, and beside them a product that PACT counts with its lid, in the same number.
  const lidOf = (i: number) => (/\b(caps?|lids?)\b/i.test(b.items[i].name) ? b.items.findIndex((x, k) => k !== i && !x.skip && x.qty === b.items[i].qty && /\bwith (lid|cap)/i.test(selProduct[k] || "") && !/\b(caps?|lids?)\b/i.test(x.name)) : -1);
  const purchaseOf = (i: number) => isManual(b.items[i], selUnit[i] || "") ? b.items[i].pactQty! : b.items[i].qty * (lineFactor(prodFor(i, lines[i].billName), b.items[i], selUnit[i] || "") ?? 1);
  const withOf = (i: number) => (b.items[i].pactWith && !b.items[i].skip ? productByCode(b.items[i].pactWith) : undefined);

  // Lines whose number of packs still has to be counted: the bill gives only a weight.
  const uncounted = b.items.filter((it, i) => { const p = prodFor(i, lines[i].billName); return !it.skip && needsCount(p, it.uom, selUnit[i] || "", it.name) && lineFactor(p, it, selUnit[i]) == null; }).length;
  const left = b.items.filter((it) => it.skip), allLeft = left.length === b.items.length;   // lines not going to PACT
  const inMaster = (i: number) => prodFor(i, lines[i].billName).units.some((u) => canonUnit(u) === canonUnit(selUnit[i]));   // "Nos" is no unit of a product PACT weighs
  const unmatched = b.items.filter((it, i) => !it.skip && !it.uploaded && (!selUnit[i] || !inMaster(i))).length + uncounted;
  // Expiry date by itself (owner 2026-12-24): from the bill if it is printed there, else from the product's past purchases.
  const [life, setLife] = useState<Record<string, ShelfLife>>({});
  const codeAt = (i: number) => { const p = prodFor(i, lines[i].billName); return selProduct[i] ? String(p.code || "").toUpperCase() : ""; };
  const lifeCodes = Array.from(new Set(b.items.map((it, i) => (it.uploaded || it.skip ? "" : codeAt(i))).filter(Boolean))).sort().join(",");
  useEffect(() => {
    if (!lifeCodes) return;
    let on = true;
    fetch(`/api/shelf-life?codes=${encodeURIComponent(lifeCodes)}`).then((r) => r.json()).then((d) => { if (on && d?.ok) setLife((m) => ({ ...m, ...d.life })); }).catch(() => { /* left blank: PACT sets it */ });
    return () => { on = false; };
  }, [lifeCodes]);
  // PACT wants a manufactured date for packaging too (its batch box: mandatory), but bowls and pouches have none printed. PACT's own entries of
  // them carry the receiving day. That is offered with one press for all such lines, never filled in unasked (owner 2026-12-30, 2026-12-31).
  const recvDay = useMemo(() => { const day = isoDate(b.dateFull); return Array.from(stampDates(b.note, day)).filter((d) => d <= today && (!day || (d >= day && Date.parse(d) - Date.parse(day) <= 30 * 864e5))).sort().pop() || ""; }, [b.note, b.dateFull, today]);
  const undated = b.items.map((it, i) => i).filter((i) => { const it = b.items[i], p = prodFor(i, lines[i].billName), r = batchRows[i] || []; return open && !reading && !it.uploaded && !it.skip && !it.review && !!recvDay && r.length === 1 && !r[0].mfg && !r[0].month && !r[0].mfgAsk && (isPacking(p) || Number(hsnKey(it.hsn).slice(0, 2)) > 24) && !!life[codeAt(i)]?.received; });
  const useRecvDay = () => { const out: Record<number, Partial<Item>> = {}; undated.forEach((i) => { if (typed.current.has(i)) setBatch(i, 0, { mfg: recvDay }); else out[i] = { mfg: recvDay, mfgMonth: undefined, datesFrom: "receiving day" }; }); if (Object.keys(out).length) patchItems(b.id, out); };
  // Non-food goods have no date on the pack. PACT's own rule for them is the receiving day (the store's or gate's stamp on this bill): filled in
  // by itself for products whose PACT entries carry it (owner 2027-01-01, point 7). Food never gets a date this way.
  const undatedKey = undated.join(",");
  useEffect(() => {
    const at = undated.filter((i) => !typed.current.has(i));   // a date somebody took out stays out; the button is still there
    if (looked && pactAsked && at.length) patchItems(b.id, Object.fromEntries(at.map((i) => [i, { mfg: recvDay, mfgMonth: undefined, datesFrom: "receiving day" }])));
  }, [undatedKey, looked, pactAsked]);   // eslint-disable-line react-hooks/exhaustive-deps
  const expOf = (i: number, x: Batch) => x.exp || (x.expSet || x.expMonth || b.items[i].uploaded ? "" : expiryFor(life[codeAt(i)], x.mfg, today, x.mfg === recvDay ? recvDay : isoDate(b.dateFull)));
  // Handwritten dates that every reading copied alike, and that are as far apart as this product's always are, need no question.
  const plainAsk = (a?: string) => (a && !a.startsWith("handwritten") ? a : ""), proven = (i: number, x: Batch) => !plainAsk(x.mfgAsk) && !plainAsk(x.expAsk) && x.mfg <= today && provenByLife(life[codeAt(i)], x.mfg, x.exp);
  // A photo of the pack itself: its dates go into the first batch of the line that has none.
  const [packBusy, setPackBusy] = useState<Record<number, string>>({});
  const readPack = async (i: number, f: File) => {
    const say = (t: string) => setPackBusy((m) => ({ ...m, [i]: t }));
    say("Reading the pack…");
    try {
      const pic = await createImageBitmap(f), k = Math.min(1, 2200 / Math.max(pic.width, pic.height)), c = document.createElement("canvas");
      c.width = Math.round(pic.width * k); c.height = Math.round(pic.height * k); c.getContext("2d")!.drawImage(pic, 0, 0, c.width, c.height);
      const j = await (await fetch("/api/pack-dates", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image: c.toDataURL("image/jpeg", 0.88) }) })).json();
      if (!j.ok) return say(j.error || "The photo could not be read");
      const d = j.dates as { mfg: string; exp: string; mfgMonth?: boolean; expMonth?: boolean; mfgAsk?: string; expAsk?: string };
      if (!d.mfg && !d.exp) return say("No date found on this photo");
      const rows = batchRows[i] || [], at = Math.max(0, rows.findIndex((x) => !x.mfg));
      setBatch(i, at, { ...(d.mfg ? { mfg: d.mfgMonth ? "" : d.mfg, month: d.mfgMonth ? d.mfg.slice(0, 7) : undefined, mfgAsk: d.mfgAsk } : {}), ...(d.exp ? { exp: d.expMonth ? "" : d.exp, expMonth: d.expMonth ? d.exp.slice(0, 7) : undefined, expSet: true, expAsk: d.expAsk } : {}) });
      say(d.mfg && d.exp ? "" : d.mfg ? "Only the manufactured date is on this photo" : "Only the expiry date is on this photo");
    } catch { say("The photo could not be read"); }
  };
  // Lines with a date to correct, by line number. Expired goods are shown in red but can be booked in.
  const linesWith = (bad: (i: number, x: Batch) => boolean) => b.items.map((it, i) => (!it.skip && !it.uploaded && !!selProduct[i] && (batches[i] || []).some((x) => bad(i, x)) ? i + 1 : 0)).filter(Boolean);
  const mfgNeed = linesWith((_, x) => mfgState(x.mfg, today) === "missing"), mfgLate = linesWith((_, x) => mfgState(x.mfg, today) === "future");
  const expNeed = linesWith((i, x) => (!!x.expMonth || (checkOn("expiry") && !!x.mfg)) && !expOf(i, x)), expEarly = linesWith((i, x) => checkOn("expiry") && expState(expOf(i, x), x.mfg, today) === "before");
  const mfgDay = linesWith((_, x) => !x.mfg && !!x.month), mfgNone = mfgNeed.filter((n) => !mfgDay.includes(n));
  // Dates the readings of the photo do not agree on: nothing is posted or printed until a person has compared them (owner 2026-12-28).
  const dateAsk = linesWith((i, x) => !proven(i, x) && (!!x.mfgAsk && !!x.mfg) || (!!x.expAsk && !!expOf(i, x)));
  const datesOk = !mfgNeed.length && !mfgLate.length && !expNeed.length && !expEarly.length && !dateAsk.length;
  const nos = (l: number[]) => `item${l.length > 1 ? "s" : ""} ${l.join(", ")}`;
  const allUp = b.items.every((it) => it.uploaded);
  const qtyAllOK = b.items.every((itm, i2) => {
    const bs2 = batches[i2] || [];
    if (bs2.length <= 1 || itm.skip) return true;
    const q = lines[i2].qty;
    const prod2 = prodFor(i2, lines[i2].billName);
    const f2 = lineFactor(prod2, itm, selUnit[i2] || "");
    const dq = isManual(itm, selUnit[i2] || "") ? itm.pactQty! : q != null ? q * (f2 ?? 1) : null;
    const sum2 = bs2.reduce((a, x) => a + (typeof x.qty === "number" ? x.qty : 0), 0);
    return dq != null && Math.abs(sum2 - dq) < 0.0001;
  });
  const supplierOk = chosenSup != null || ackNoSupplier || !checkOn("supplier");
  const oddName = (i: number) => { const it = b.items[i], p = selProduct[i]; return checkOn("oddName") && !!p && !it.skip && !it.uploaded && nameOk[i] !== p && isMade(p, prodFor(i, lines[i].billName).code) && !shareWord(lines[i].billName, p); };
  const odd = b.items.filter((_, i) => oddName(i)).length;
  // A suggested product that fits the wording on the bill is approved by Confirm & Post itself, a first purchase too
  // (owner 2026-12-26). One with no word in common, or a weak fit, is confirmed or picked on its line first.
  const approvable = (i: number) => { const it = b.items[i], p = selProduct[i]; return !!it.review && !it.uploaded && !it.skip && !!p && !!productCode(p) && !!selUnit[i] && lines[i].confidence >= (bought?.some((x) => x.code.toUpperCase() === productCode(p).toUpperCase()) ? 50 : 75) && !wrongKind(it.hsn, productCode(p), bought || []) && shareWord(lines[i].billName, p) && !isMade(p, prodFor(i, lines[i].billName).code); };
  const toApprove = checkOn("review") ? b.items.map((_, i) => i).filter(approvable) : [];
  const toReview = odd + (checkOn("review") ? b.items.filter((it, i) => it.review && !it.uploaded && !it.skip && !approvable(i)).length : 0);
  // A corrected quantity changes the rate, because the amount of the bill stays: a person says once that this is right.
  const qtyAsk = b.items.map((it, i) => (!it.skip && !it.uploaded && qtyToConfirm(it, selUnit[i] || "") ? i + 1 : 0)).filter(Boolean);
  const canConfirm = looked && !qtyAsk.length && noEdit === null && !allLeft && !postedTwice && (!duplicate || ackDuplicate) && !!pactAsked && (!inPact.length || ackInPact) && (!unsure || ackUnsure) && toReview === 0 && unmatched === 0 && datesOk && !allUp && qtyAllOK && supplierOk;

  // A line without a product has one thing open, the product: its unit, dates and quantities follow from it.
  const noProd = b.items.map((it, i) => (!it.skip && !it.uploaded && !selProduct[i] ? i + 1 : 0)).filter(Boolean), noProdReview = checkOn("review") ? noProd.filter((n) => b.items[n - 1].review).length : 0;
  const noUnit = b.items.map((it, i) => { const p = prodFor(i, lines[i].billName); return !it.skip && !it.uploaded && !!selProduct[i] && (!selUnit[i] || !inMaster(i) || (needsCount(p, it.uom, selUnit[i], it.name) && lineFactor(p, it, selUnit[i]) == null)) ? i + 1 : 0; }).filter(Boolean);
  // Everything that still stops the posting, said at once (one at a time, the next reason only showed after the first was fixed).
  const todo = [
    noEdit !== null && "save the bill number first",
    postedTwice && `this bill is already in PACT as ${twinDocs.join(" and ")}`,
    noUnit.length > 0 && `pick the purchase unit of ${nos(noUnit)}`,
    noProd.length > 0 && `PACT has no product for ${nos(noProd)} (${noProd.map((n) => lines[n - 1].billName).join(", ")}): pick it, or press "Leave out of PACT"`,
    toReview - noProdReview > 0 && `confirm or pick the PACT product for ${toReview - noProdReview} item${toReview - noProdReview > 1 ? "s" : ""}`,
    mfgNone.length > 0 && `enter the manufactured date of ${nos(mfgNone)} (${reading ? "the photo is being read" : "not found on the bill"})`,
    mfgDay.length > 0 && `pick the day in the manufactured date of ${nos(mfgDay)} (the bill gives only the month)`,
    mfgLate.length > 0 && `the manufactured date of ${nos(mfgLate)} is in the future`,
    dateAsk.length > 0 && `compare the dates of ${nos(dateAsk)} with the paper bill: correct them or press "Date is right"`,
    expNeed.length > 0 && `enter the expiry date of ${nos(expNeed)}`,
    expEarly.length > 0 && `the expiry date of ${nos(expEarly)} must be after the manufactured date`,
    !qtyAllOK && "the batch quantities must add up to the purchase quantity",
    qtyAsk.length > 0 && `confirm the changed quantity of ${nos(qtyAsk)}: the rate changes with it`,
    !supplierOk && "pick the supplier",
    inPact.length > 0 && !ackInPact && "the bill looks to be in PACT already",
    duplicate && !ackDuplicate && "tick that this is a different delivery",
    unsure && !ackUnsure && "look in PACT first, the bill may be saved already",
  ].filter(Boolean) as string[];

  // Posting works like WIP (owner 2026-12-16): the bill goes into the PACT queue (/api/si-inbox) and
  // the Stock Inward robot on the PACT PC (pact-worker/si_agent.js, run-si-local.bat) posts it in the
  // PACT Chrome window, then marks the bill uploaded. No browser extension.
  const [pushSteps, setPushSteps] = useState<string[]>([]);
  const [pushDone, setPushDone] = useState<string>("");
  const pollRef = useRef(0);
  // Timer (owner 2026-12-16): how long since Confirm & Post was pressed.
  const [pushStart, setPushStart] = useState<number>(0);
  const [, setTick] = useState(0);
  useEffect(() => { if (!pushing) return; const t = setInterval(() => setTick((x) => x + 1), 1000); return () => clearInterval(t); }, [pushing]);
  const elapsed = (from: number) => { const s = Math.max(0, Math.round((Date.now() - from) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  useEffect(() => () => { pollRef.current = -1; }, []);

  // The batches of line i as PACT gets them: one PACT line each (that is how PACT holds several manufactured dates of one
  // product). Rows with the same dates are one batch.
  const pactRows = (i: number, whole: number) => {
    const bs = batches[i] || [];
    const out: { mfg: string; exp: string; qty: number; pk?: PackText }[] = [];
    bs.forEach((x) => {
      const mfg = isoToDMY(x.mfg || ""), exp = isoToDMY(expOf(i, x)), qty = bs.length > 1 ? Number(x.qty) || 0 : whole;
      const same = out.find((o) => o.mfg === mfg && o.exp === exp && o.pk?.l === x.pk?.l && o.pk?.s === x.pk?.s);
      if (same) same.qty += qty; else out.push({ mfg, exp, qty, pk: x.pk });
    });
    return out;
  };

  function buildJob(dryRun: boolean): PactStockInwardJob | string {
    const items: PactStockInwardItem[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (b.items[i].skip) continue;
      const l = lines[i];
      const prod = prodFor(i, l.billName);
      const code = prod.code || productCode(prod.name);
      if (!code) return `Line ${i + 1}: "${prod.name}" has no PACT product code.`;
      if (isInactive(prod)) return `Line ${i + 1}: ${prod.name} (${code}) is inactive in PACT. Pick the product in use.`;
      const unit = selUnit[i] || "";
      const l1u = prod.levels.L1 ? prod.levels.L1.u : (prod.units[0] || unit);
      const uf = lineFactor(prod, b.items[i], unit);
      if (uf == null && needsCount(prod, b.items[i].uom, unit, b.items[i].name)) return `Line ${i + 1}: enter how many ${unit} came. The bill gives only ${b.items[i].qty} ${b.items[i].uom}.`;
      const purchaseQty = isManual(b.items[i], unit) ? b.items[i].pactQty! : l.qty != null ? l.qty * (uf ?? 1) : 0;
      const packSize = convFactor(prod, unit, l1u);
      if (!(purchaseQty > 0)) return `Line ${i + 1}: quantity must be more than 0.`;
      // Post at the level of the unit chosen (L1 / L2 / L3); fall back to L1 (base) units.
      const lvl = (Object.keys(prod.levels) as ("L1" | "L2" | "L3")[]).find((k) => canonUnit(prod.levels[k]!.u) === canonUnit(unit));
      // A split line goes to PACT as one line per batch, each with its own dates and quantity (src/lib/siBatches.ts).
      const wrong = batchParts(purchaseQty, (batches[i] || []).map((x) => ({ qty: x.qty, mfg: x.mfg, exp: expOf(i, x) })));
      if (typeof wrong === "string") return `Line ${i + 1}: ${wrong}`;
      const parts = pactRows(i, purchaseQty);
      for (const { mfg, exp, qty, pk } of parts) {
        const pack = packForPact(pk, prod.levels);
        if (typeof pack === "string") return `Line ${i + 1}: ${pack}`;
        const baseQty = Math.round(qty * (packSize ?? 1) * 1000) / 1000;
        items.push(lvl
          ? { code, name: prod.name, unitLevel: lvl, unit: prod.levels[lvl]!.u, qty: Math.round(qty * 1000) / 1000, baseQty, mfgDate: mfg, ...(exp ? { expDate: exp } : {}), ...(pack ? { pack } : {}) }
          : { code, name: prod.name, unitLevel: "L1", unit: l1u, qty: baseQty, baseQty, mfgDate: mfg, ...(exp ? { expDate: exp } : {}), ...(pack ? { pack } : {}) });
      }
      const two = withOf(i);
      if (two) {
        if (!two.code || isInactive(two)) return `Line ${i + 1}: ${two.name} (${b.items[i].pactWith}) cannot be booked in PACT.`;
        const base = Math.round(purchaseQty * (packSize ?? 1) * 1000) / 1000, k = (Object.keys(two.levels) as ("L1" | "L2" | "L3")[]).find((x) => canonUnit(two.levels[x]!.u) === canonUnit(unit) && two.levels[x]!.s === (packSize ?? 1)) || "L1";
        for (const { mfg, exp, qty } of parts) {
          const bq = parts.length > 1 ? Math.round(qty * (packSize ?? 1) * 1000) / 1000 : base;
          items.push({ code: two.code, name: two.name, unitLevel: k, unit: two.levels[k]!.u, qty: Math.round((bq / (two.levels[k]!.s || 1)) * 1000) / 1000, baseQty: bq, mfgDate: mfg, ...(exp ? { expDate: exp } : {}) });
        }
      }
    }
    const supplier = chosenSup ? chosenSup.name : b.vendor;
    const billDate = dateFullToDMY(b.dateFull);
    if (!billDate) return "Bill date is missing or not readable.";
    if (!b.invoice) return "Bill number is missing.";
    return {
      jobId: `si-${b.id}-${Date.now()}`,
      dryRun,
      dedupeKey: `${chosenSup?.code || supplier}|${b.invoice}`.toUpperCase(),
      bill: {
        company: "Factory",
        supplier,
        supplierCode: chosenSup?.code || undefined,
        billNo: b.invoice,
        billDate,
        narration: `Sukhna Ops Dashboard bill #${b.id}`,
        items,
      },
    };
  }

  // After PACT confirms: keep each line's PACT batch on the bill. The labels are printed by PACT itself
  // (the robot reopens the voucher and presses Save & Barcode), not by this page.
  function afterPosted(why: string, doc: string, batches: { line: number; batch: string; mfg: string; exp: string; qty?: number }[] | null | undefined, labels: "printed" | "failed" | undefined, sent: PactStockInwardItem[], stay = false) {
    const byLine = new Map((batches || []).map((x) => [Number(x.line), x]));
    // Marked as posted at once and in one save: closing the page now must not leave it looking unposted.
    const patches: Record<number, Partial<Item>> = Object.fromEntries(b.items.map((_, i) => [i, { uploaded: true, ...(i ? {} : { pactSaving: undefined, pactFailed: undefined, ...(labels === "printed" ? { labelsAt: new Date().toISOString(), labelsFail: undefined } : labels ? { labelsFail: why || "PACT made no labels" } : {}) }) }]));
    try {
      let line = 0;   // PACT numbers only the lines it was given
      b.items.forEach((it, i) => { if (it.skip) return;
        const from = line;
        const xs = pactRows(i, 0).map(() => byLine.get(++line)).filter(Boolean) as { batch: string; mfg: string; exp: string; qty?: number }[], x = xs[0];
        patches[i] = { ...patches[i], ...(doc ? { pactDocNo: doc } : {}), ...(x ? { pactBatch: x.batch, pactMfg: x.mfg, pactExp: x.exp } : {}), ...(xs.length > 1 ? { pactBatches: xs.map(({ batch, mfg, exp, qty }) => ({ batch, mfg, exp, qty })) } : {}) };
        // The unit and quantity as posted stay on the bill for good: labels never ask for them again.
        const iso = (d?: string) => (d || "").replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1");
        const ls = sent.slice(from, line).map((j, k) => { const y = byLine.get(from + k + 1); return { code: j.code, name: j.name, unit: j.unit, qty: j.qty, base: j.baseQty, batch: y?.batch || "", mfg: iso(y?.mfg || j.mfgDate), exp: iso(y?.exp || j.expDate) }; });
        if (ls.length) patches[i].pactLines = ls;
        if (it.packs || packsOf(batchRows[i] || [])) patches[i].packs = packsOf(pactRows(i, 0));   // one per PACT line now
        if (withOf(i)) line += pactRows(i, 0).length;   // the second product's lines stand in the voucher, not on this item
      });
    } catch { /* ignore */ }
    patchItems(b.id, patches);
    if (!stay) setTimeout(() => onConfirm(labels), 3500);
  }

  async function doPush() {
    if (!canConfirm || pushing || pressed.current) return;
    pressed.current = true;   // a second click before the page is drawn again does nothing
    try { await post(); } finally { pressed.current = false; }
  }
  const pressed = useRef(false);
  async function post() {
    setPushErr(""); setPushDone(""); setPushSteps([]);
    const job = buildJob(false);
    if (typeof job === "string") { setPushErr(job); return; }
    if (!getLabelLayout()) { setPushErr("Choose the label layout first (the \"Label layout\" box)."); return; }
    if (LABEL_PRINTERS.list.length && labelPrinterMissing()) { setPushErr(labelPrinterMissing()); return; }   // a missing printer never holds a posting back
    setPushing(true);
    const t0 = Date.now(); setPushStart(t0);
    const say = (m: string) => setPushSteps((prev) => (prev[prev.length - 1] === m ? prev : [...prev.slice(-11), m]));
    // Post in THIS Chrome from the web app itself (owner 2026-12-16: "all settings in the web app only"):
    // PACT opens in its own window under this site's address and this page fills it (src/lib/pactInPage.ts).
    const w = openPactWindow("Posting the bill to PACT", undefined, true);   // the timer counts up from 0:00 until PACT has finished (owner 2026-12-25)
    if (!w) { setPushing(false); setPushErr("Chrome blocked the PACT window. Click the pop-up icon at the right of the address bar, choose \"Always allow pop-ups\" for this site, and press it again."); return; }
    // The bill as it is in the database now: posted, voided or being saved from another computer?
    const stop = await postedElsewhere(b.id, unsure && ackUnsure);
    if (stop) { try { w.close(); } catch { /* closed */ } setPushing(false); if (stop.unsure) markUnsure(true); setPushErr(stop.why); return; }
    // Pressing Confirm & Post approves the products suggested above; they are remembered for this supplier.
    if (toApprove.length) patchItems(b.id, Object.fromEntries(toApprove.map((i) => [i, { pactProduct: selProduct[i], pactCode: prodFor(i, lines[i].billName).code || productCode(selProduct[i]), review: undefined, autoPick: undefined, confirmed: true }])));
    // One press does it all (owner 2026-12-29): when PACT's form has passed every check, the bill is marked as being saved (on every
    // computer, until PACT's answer is known) and PACT saves by itself.
    let saving = false, other = false, askLook = false;
    const fin = await runInPact(w, job, say, async () => {
      // PACT's own lists once more: a voucher that came since this window was opened is shown and has to be answered by a person.
      if (checkOn("inPact")) {
        const get = (u: string) => fetch(u, { cache: "no-store", signal: AbortSignal.timeout(12000) }).then((r) => r.json()).then((d) => (d?.ok ? (d.vouchers as SiVoucher[]) : [])).catch(() => [] as SiVoucher[]);
        const [recent, older] = await Promise.all([get("/api/si-list?days=60"), get("/api/in-pact?" + new URLSearchParams({ vendor: selSupplierName || b.vendor, gst: selSupplierName ? "" : b.vendorGst, invoice: b.invoice, date: isoDate(b.dateFull) }))]);
        const fresh = [...recent.filter((v) => billOfVoucher(v, [b], (x) => selSupplierName || x.vendor)), ...older].filter((v) => !inPact.some((x) => x.docNo === v.docNo));
        if (fresh.length) {
          setInPact((m) => [...m, ...fresh.filter((v, i) => !m.some((x) => x.docNo === v.docNo) && fresh.findIndex((x) => x.docNo === v.docNo) === i)]); setAckInPact(false);
          return `this bill looks to be in PACT already as ${fresh[0].docNo}. Look at it in PACT first`;
        }
      }
      const c = await claimPost(b, job.bill.supplier, unsure && ackUnsure, cancelledThere);
      saving = !!c.held; other = !!c.why && !c.held; askLook = !!c.unsure;
      return c.why;
    });
    if (!fin.unsure && !(fin.ok && fin.posted) && !other) { if (saving || b.items[0]?.pactSaving) patchFresh(b.id, { pactSaving: undefined }); }   // another computer's mark is left alone
    setPushing(false);
    const took = elapsed(t0);
    if (fin.ok && fin.posted) {
      markUnsure(false);
      const sure = fin.docNoConfirmed !== false && !!fin.docNo;
      // The quantities PACT really saved: read back from the voucher, and from the message PACT itself sends within seconds of the save.
      let wrong = fin.qtyWrong || "", checked = !!fin.qtys;
      if (sure) {
        const seen = await fetch("/api/in-pact?" + new URLSearchParams({ doc: fin.docNo! }), { cache: "no-store", signal: AbortSignal.timeout(8000) }).then((r) => r.json()).then((d) => (d?.ok ? (d.vouchers?.[0] as SiVoucher | undefined) : undefined)).catch(() => undefined);
        if (seen?.lines.length) { const d = savedDiffers(job.bill.items, seen.lines); if (d) wrong = wrong || d; else checked = !wrong; }
      }
      // Posted, but PACT made no label file: only the stickers are tried once more, by voucher number. The bill is marked as posted first,
      // and nothing of the posting runs again. Not when a file was made (stickers may be out already) or a person has to correct something.
      const failed = () => (fin.labels || "").replace(/^not printed: ?/, "");
      if (sure && !wrong && !fin.packWrong && !fin.labelUrl && /^not printed: /.test(fin.labels || "") && !/layout/i.test(fin.labels || "") && pactRemembered() !== false) {
        afterPosted(failed(), fin.docNo!, fin.batches, "failed", job.bill.items, true);
        setPushing(true); setPushDone(`Posted in PACT as Stock Inward ${fin.docNo}. Printing its stickers once more…`);
        const again = openPactWindow("Printing labels · " + fin.docNo);
        if (again) {
          const r = await runInPact(again, { jobId: `lbl-${b.id}-${Date.now()}`, dryRun: false, mode: "labels", docNo: fin.docNo, bill: { billNo: job.bill.billNo, items: [{ code: job.bill.items[0].code }] } }, say);
          fin.labels = r.ok && r.labels === "printed" ? "printed" : "not printed: " + String(r.error || r.labels || "PACT stopped").replace(/^not printed: ?/, "").replace(/ \(nothing posted\)$/, "");
          fin.labelVia = r.labelVia; fin.labelTo = r.labelTo; fin.labelCount = r.labelCount;
        }
        setPushing(false);
      }
      const lab = fin.labels === "printed" ? (fin.labelVia === "bridge" ? ` ${fin.labelCount && fin.labelCount > 0 ? fin.labelCount + " labels" : "Labels"} sent to ${fin.labelTo || "the printer"}.` : " The label print box is open, set to your sticker roll: choose the label printer and press Print.") : fin.labels ? ` Labels NOT printed (${fin.labels.replace(/^not printed: ?/, "")}): the print window opens now.` : "";
      setPushDone(sure ? (fin.verified ? `Posted in PACT as Stock Inward ${fin.docNo} and checked there (took ${took}).${checked ? " Quantities checked." : ""}${fin.packs ? ` Packing size checked: ${fin.packs}.` : ""}${lab}` : `Posted in PACT as Stock Inward ${fin.docNo} (took ${took}). It could not be opened again to check it${fin.verifyWhy ? ` (${fin.verifyWhy})` : ""}: look at it in PACT.${lab}`) : `Posted in PACT in ${took}. PACT did not show the voucher number (form said ${fin.expectedNo || fin.docNo || "?"}); check PACT's Stock Inward list.${lab}`);
      if (wrong) setPushErr(`PACT saved another quantity in ${fin.docNo}: ${wrong}. Correct it in that voucher in PACT. Do not post the bill again.`);
      afterPosted(failed(), sure ? fin.docNo || "" : "", fin.batches, fin.labels === "printed" ? "printed" : sure ? "failed" : undefined, job.bill.items, !!wrong);
      return;
    }
    if (fin.unsure) { markUnsure(true); setPushErr(`PACT did not confirm this bill (after ${took}), so it may or may not be saved. ${fin.error || ""}. Search bill ${b.invoice} in PACT's Stock Inward list before you post it again.`); return; }
    setPushErr(`Not posted (after ${took}): ${fin.error || "PACT stopped"}`);
    if (askLook) markUnsure(true);
    if (!other) patchFresh(b.id, { pactFailed: String(fin.error || "PACT stopped").slice(0, 400) });   // shown as Failed in the Online Bill Library
  }

  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal full">
        <div className="phead">
          <span className="pbadge"><Icon n="upload" size={15} /></span>
          <div className="pttl">
            <h2>Upload to PACT</h2>
            <div className="sub">{lines.length} line item{lines.length > 1 ? "s" : ""} matched against PACT item master{billChecksOff(b) && !allUp ? " · Validation is off for this bill: compare it with the paper bill" : ""}</div>
          </div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>

        <div className="pmeta">
          <div className="pmi"><span className="pmk">Party name{chosenSup ? <span className="pedit"> · PACT master</span> : ackNoSupplier ? <span className="pedit" title="The name on the bill is given to PACT. PACT must have a supplier with this name."> · as on the bill</span> : <span className="ureview" title="Pick the PACT supplier this bill belongs to."><Icon n="alert" size={11} />select supplier</span>}</span>
            <Combobox value={selSupplierName} options={supplierNames} disabled={allUp} onChange={pickSupplier} placeholder="Search supplier…" />
            <span className="pfrom">from bill: {b.vendor}</span>
            {chosenSup && !allUp && otherCompany(chosenSup.gstin, b.vendorGst, sup.by === "name" && sup.score === 1 && sup.supplier?.name === chosenSup.name) && <span className="ureview" style={{ marginTop: 4 }} title={`GST on the bill: ${b.vendorGst}. GST of ${chosenSup.name} in PACT: ${chosenSup.gstin}.`}><Icon n="alert" size={11} />Not the supplier on this bill</span>}
          </div>
          <div className="pmi"><span className="pmk">Party GST</span><span className="pmv tnum">{chosenSup ? chosenSup.gstin : (b.vendorGst || "—")}</span></div>
          <div className="pmi"><span className="pmk">Bill number</span>
            {noEdit === null
              ? <span className="pmv">{b.invoice || "—"} {!allUp && !pushing && !pushDone && !b.items.some((it) => it.uploaded) && <button className="mini" onClick={() => setNoEdit(b.invoice)} title="Correct the bill number to match the paper bill">Edit</button>}</span>
              : <span className="pmv">
                  <input autoFocus aria-label="Bill number" value={noEdit} maxLength={60} onChange={(e) => setNoEdit(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveNo(); if (e.key === "Escape") { e.stopPropagation(); setNoEdit(null); } }} style={{ width: 150 }} />{" "}
                  <button className="mini" disabled={!keyOf(noEdit)} onClick={saveNo}>Save</button>{" "}
                  <button className="mini" onClick={() => setNoEdit(null)}>Cancel</button>
                </span>}
            {noWas && noWas !== b.invoice && <span className="pfrom">from bill: {noWas}</span>}
          </div>
          <div className="pmi"><span className="pmk">Bill date</span><span className="pmv">{b.dateFull}</span></div>
          <div className="pmi"><span className="pmk">Delivery date</span><span className="pmv">{(b as any).deliveryDate || "—"}</span></div>
          {allUp && (
            <div className="pmi"><span className="pmk">PACT voucher</span>
              {vEdit === null
                ? <span className="pmv">{billVoucher(b.items) || "—"} <button className="mini" onClick={() => setVEdit(billVoucher(b.items))} title="Correct the voucher number to match PACT">Edit</button></span>
                : <span className="pmv">
                    <input value={vEdit} onChange={(e) => setVEdit(e.target.value.toUpperCase())} placeholder="STI-26-27/2853" style={{ width: 140 }} />
                    <button className="mini" disabled={!/^STI-\d{2}-\d{2}\/\d+$/.test(vEdit.trim())}
                      onClick={() => { const v = vEdit.trim(); b.items.forEach((_, i) => patchItem(b.id, i, { pactDocNo: v })); setVEdit(null); }}>Save</button>
                    <button className="mini" onClick={() => setVEdit(null)}>Cancel</button>
                  </span>}
            </div>
          )}
        </div>


        <div className="pbody">
          {lines.map((l, i) => {
            const it = b.items[i];
            const done = it.uploaded;
            const ed = !!editing[i] && !done;
            const bs = batches[i] || [];
            const prod = prodFor(i, l.billName);
            const levelKeys = Object.keys(prod.levels);
            const l1Uom = prod.levels.L1 ? prod.levels.L1.u : (prod.units[0] || "—");
            const unit = selUnit[i] || "";
            const matched = !!unit, none = !selProduct[i], other = !none && !verified(i) && !shareWord(l.billName, selProduct[i]);
            const unitInMaster = !!unit && prod.units.some((u) => canonUnit(u) === canonUnit(unit));
            const factor = lineFactor(prod, it, unit);
            const count = needsCount(prod, it.uom, unit, it.name);
            const manual = isManual(it, unit), money = done ? null : qtyMoney(it, unit);
            const dispQty = manual ? it.pactQty! : l.qty != null && (factor != null || !count) ? l.qty * (factor ?? 1) : null;
            const packSize = convFactor(prod, unit, l1Uom);            // L1 base units per purchase unit
            const receiptQty = dispQty != null && (done || unitInMaster) ? dispQty * (packSize ?? 1) : null;  // Packing Size x Purchase Qty (L1)
            const effQty = dispQty;
            const dispRate = manual && it.net ? it.net / it.pactQty! : l.rate != null && (factor != null || !count) ? l.rate / (factor ?? 1) : null;
            const splitMode = bs.length > 1;
            const batchSum = bs.reduce((a, x) => a + (typeof x.qty === "number" ? x.qty : 0), 0);
            const qtyOK = !splitMode || (effQty != null && Math.abs(batchSum - effQty) < 0.0001);
            const prodOpts = allNames; // always search the full PACT product master
            if (it.skip) return (
              <div key={i} className="pcard left">
                <div className="pcard-top">
                  <span className="pnum">{i + 1}</span>
                  <div className="pprod">
                    <div className="pname">{l.billName}<span className="pmatch">Left out of PACT</span></div>
                    <div className="pfrom">{fmtQty(it.qty)} {it.uom} · ₹{inr(it.gross)} with GST. {it.skipFrom ? `Left out as on bill ${it.skipFrom}. ` : ""}It stays on the bill here, but is not posted to PACT.</div>
                  </div>
                </div>
                {!done && <div className="pcard-foot"><button className="pmini" disabled={pushing} onClick={() => patchItem(b.id, i, { skip: false, skipFrom: undefined })}>Put back</button></div>}
              </div>
            );
            return (
              <div key={i} className={"pcard" + (matched ? "" : " err") + (done ? " done" : "")}>
                <div className="pcard-top">
                  <span className="pnum">{i + 1}</span>
                  <div className="pprod">
                    <div className="pname">{selProduct[i] || l.billName}
                      {done
                        ? <span className="pmatch ok"><Icon n="check" size={11} />Uploaded to PACT{billVoucher([b.items[i]]) ? ` · ${billVoucher([b.items[i]])}` : ""}</span>
                        : none
                          ? <span className="pmatch bad"><Icon n="alert" size={11} />{it.review ? "Pick the PACT product below" : <>Not in PACT&rsquo;s item list</>}</span>
                        : matched
                          ? approvable(i)
                            ? <span className="pmatch warn" title="Not in past purchases, but the name fits. Confirm & Post in PACT approves it, and it is remembered for this supplier."><Icon n="alert" size={11} />Suggested product. Confirm &amp; Post approves it, or pick another below</span>
                            : b.items[i].review
                            ? <span className="pmatch bad"><Icon n="alert" size={11} />Best guess{bought?.some((x) => x.code.toUpperCase() === codeAt(i)) ? "" : ", not bought before"}. Confirm or pick the product below</span>
                            : other
                            ? oddName(i) ? <span className="pmatch bad"><Icon n="alert" size={11} />Wrong product?</span> : <span className="pmatch warn" title="The PACT name and the name on the bill have no word in common"><Icon n="alert" size={11} />Different name from the bill, please check</span>
                            : <span className="pmatch ok"><Icon n="check" size={11} />{b.items[i].autoPick ? "Picked automatically, please check" : "PACT match"}{!b.items[i].autoPick && l.confidence && selProduct[i] === l.product ? ` · ${l.confidence}%` : ""}</span>
                          : <span className="pmatch bad"><Icon n="alert" size={11} />Unit not matched</span>}
                    </div>
                    <div className="pfrom">from bill: {l.billName}</div>
                  </div>
                </div>

                {/* Product line — purchase fields */}
                <div className="pgrid">
                  <div className="pf"><span className="pk">Product Name{ed ? <span className="pedit"> · full master</span> : ""}</span>
                    <Combobox value={selProduct[i]} options={prodOpts} first={likes[i]} disabled={done} onChange={(v) => pickProduct(i, v)} placeholder="Search product or code…" codeFor={productCode} />
                  </div>
                  <div className="pf"><span className="pk">Purchase Unit{unit && !unitInMaster ? <span className="ureview" title="This unit is not one of the product's PACT units (e.g. Gms / Kg / Bags). Click Edit to pick a PACT unit."><Icon n="alert" size={11} />review</span> : ""}</span>
                    {ed
                      ? <select className={"psel" + (unit && !unitInMaster ? " warn" : "")} value={unit} onChange={(e) => { const v = e.target.value; setSelUnit((s) => ({ ...s, [i]: v })); patchItem(b.id, i, it.qtyManual ? qtyInUnit(prod, it, v) : { pactUnit: v, pactQty: undefined }); }}>
                          <option value="">— select —</option>
                          {prod.units.map((u) => <option key={u} value={u}>{u}</option>)}
                        </select>
                      : unit
                        ? <span className="pv">{unit}</span>
                        : none ? <span className="pv">—</span> : <span className="pv bad"><Icon n="alert" size={11} />Not matched</span>}
                  </div>
                  <div className="pf"><span className="pk">Purchase Quantity{manual ? <span className="pedit" title={it.qtyWas ? `Changed by hand. The bill came to ${fmtQty(it.qtyWas)} ${unit}` : "Entered by hand"}> · Manual</span> : factor != null && factor !== 1 ? <span className="pedit"> · {it.uom}→{unit}</span> : ""}</span>{!done && !none && !!unit && (ed || count)
                    ? <QtyInput key={unit + selProduct[i]} value={dispQty != null ? String(Math.round(dispQty * 1000) / 1000) : ""} disabled={pushing} placeholder={`How many ${unit}?`} label={`How many ${unit} came`} title={`On the bill: ${fmtQty(it.qty)} ${it.uom}. Empty: back to the bill's quantity`} onSet={(n) => patchItem(b.id, i, setQty(prod, it, unit, n, manual ? null : dispQty))} />
                    : dispQty != null ? <span className="pv tnum">{fmtQty(dispQty)}</span> : none ? <span className="pv">—</span> : <span className="pv bad">Requires unit</span>}</div>
                  <div className="pf"><span className="pk">Receipt Quantity{packSize != null && packSize !== 1 ? <span className="pedit"> · {fmtQty(packSize)}×qty (L1)</span> : <span className="pedit"> · L1</span>}</span>{receiptQty != null ? <span className="pv tnum">{fmtQty(receiptQty)} {l1Uom}</span> : none ? <span className="pv">—</span> : <span className="pv bad">Requires unit</span>}</div>
                  <div className="pf"><span className="pk">Purchase Rate</span><span className="pv tnum">{dispRate != null ? "₹" + inr(dispRate) : noRate(it) ? "Not on bill" : "—"}</span></div>
                  <div className="pf"><span className="pk">GST Rate</span><span className="pv">{it.taxRate || "—"}</span></div>
                  <div className="pf"><span className="pk">GST Amount</span><span className="pv tnum">{it.gst != null ? "₹" + inr(it.gst) : "—"}</span></div>
                </div>

                {/* Manufacturing batches: made and expiry date side by side (owner 2026-12-24) */}
                {withOf(i) && matched && <div className="pedit" style={{ margin: "2px 0 8px", fontSize: 12 }}>PACT also books {fmtQty(purchaseOf(i))} {unit} {withOf(i)!.name} ({withOf(i)!.code}) for this line, as on the earlier bills of this supplier. {!done && <button type="button" className="pmini" style={{ padding: "1px 7px", fontSize: 11 }} disabled={pushing} onClick={() => patchItem(b.id, i, { pactWith: "" })}>Without it</button>}</div>}
                <div className="pbatchbar">
                  <span className="pbl">Manufacturing batch{bs.length > 1 ? "es" : ""}</span>
                  <button className="psplit" disabled={done || !matched} onClick={() => split(i)} title={matched ? "Duplicate this batch row" : "Pick a purchase unit first"}><Icon n="copy" size={12} />Split</button>
                  {!done && !it.skip && <label className="psplit" style={{ marginLeft: 8, cursor: "pointer" }} title="Take or choose a photo of the pack: its manufactured and expiry date are read into this item"><Icon n="image" size={12} />Pack photo<input type="file" accept="image/*" hidden disabled={packBusy[i] === "Reading the pack…"} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) readPack(i, f); }} /></label>}
                  {undated.includes(i) && <button type="button" className="psplit" style={{ marginLeft: 8 }} disabled={pushing} title={`PACT needs a manufactured date for packaging too. Its earlier entries of this product carry the receiving day. Fills ${undated.length === 1 ? "this item" : `items ${undated.map((k) => k + 1).join(", ")}`}; the expiry follows from the shelf life of the earlier entries.`} onClick={useRecvDay}><Icon n="check" size={12} />No date on the pack: use receiving day {recvDay.split("-").reverse().join("/")}{undated.length > 1 ? ` for items ${undated.map((k) => k + 1).join(", ")}` : ""}</button>}
                  {packBusy[i] && <span className="pedit" style={{ marginLeft: 8 }}>{packBusy[i]}</span>}
                </div>
                {bs.map((bt, bi) => {
                  const qtyEditable = splitMode && !done;
                  const rLevel = bt.pk && prod.levels[bt.pk.l] ? bt.pk.l : (prod.printLevel && prod.levels[prod.printLevel] ? prod.printLevel : (levelKeys[0] || ""));
                  const rLvl = prod.levels[rLevel];
                  const rPrintUom = rLvl ? rLvl.u : "—";
                  const rPackNum = rLvl && rLvl.s != null ? String(rLvl.s) : "—";
                  const rPackVal = bt.pk ? (bt.pk.s || "—") : rPackNum;
                  const exp = expOf(i, bt), ms = done || (none && !bt.mfg) ? "" : mfgState(bt.mfg, today), es0 = done || (!bt.mfg && !exp && !bt.expMonth) ? "" : expState(exp, bt.mfg, today), es = es0 === "expired" && /^STI-/.test(it.datesFrom || "") ? "" : es0, calc = !done && !bt.exp && !!exp;
                  const mfgWord = ms !== "missing" ? "" : bt.month ? `${monthWord(bt.month)}: pick the day` : reading ? "reading the photo" : "", expWord = es === "missing" && bt.expMonth ? `${monthWord(bt.expMonth)}: pick the day` : "";
                  const fromPact = !done && !ms && !typed.current.has(i) && /^STI-/.test(it.datesFrom || "") ? it.datesFrom! : "";
                  const mfgHint = done || ms || fromPact ? "" : it.datesFrom && !typed.current.has(i) ? `from ${it.datesFrom}, check` : bt.mfg && bt.mfg === it.mfg && bt.mfg === isoDate(b.dateFull) ? "same as bill date, check" : "";
                  const sure = proven(i, bt), mAsk = !done && !sure && bt.mfgAsk && !(ms && bt.mfg) ? bt.mfgAsk : "", eAsk = !done && !sure && bt.expAsk && exp && !es ? bt.expAsk : "";
                  // In words: Chrome in US English shows 11 December as 12/11/2026.
                  const askMark = (word: string, iso: string, ok: Partial<Batch>) => <><span className="ureview bad" title="The photo is not clear here. Compare the date with the paper bill or the pack."><Icon n="alert" size={11} />{`${+iso.slice(8)} ${monthWord(iso)}? ${word}`}</span> <button type="button" className="pmini" style={{ padding: "1px 7px", fontSize: 11 }} disabled={pushing} onClick={() => setBatch(i, bi, ok)}>Date is right</button></>;
                  return (
                    <div className="pbatch6" key={bt.id}>
                      <div className="pf"><span className="pk">Manufactured Date{mAsk && bt.mfg ? askMark(mAsk, bt.mfg, { mfgAsk: undefined }) : ms ? <span className="ureview bad"><Icon n="alert" size={11} />{mfgWord || (mAsk && ms === "missing" ? mAsk : DATE_WORD[ms])}</span> : mfgHint ? <span className="ureview"><Icon n="alert" size={11} />{mfgHint}</span> : fromPact ? <span className="pedit" style={{ whiteSpace: "nowrap" }}> · from {fromPact}</span> : ""}</span>
                        <DateInput className={"pdate" + (ms || mAsk ? " need" : mfgHint ? " calc" : "")} aria-label="Manufactured Date" aria-invalid={!!ms} value={bt.mfg} min={bt.month ? bt.month + "-01" : undefined} max={bt.month ? [monthEnd(bt.month), today].sort()[0] : today} disabled={done} title={ms === "missing" ? "No manufactured date was found on the bill. Enter the one on the pack." : undefined} onChange={(e) => setBatch(i, bi, { mfg: e.target.value, month: undefined, mfgAsk: undefined })} />
                      </div>
                      <div className="pf"><span className="pk">Expiry Date{eAsk ? askMark(eAsk, exp, { expAsk: undefined }) : es ? <span className="ureview bad"><Icon n="alert" size={11} />{expWord || DATE_WORD[es]}</span> : calc ? <span className="pedit" style={{ whiteSpace: "nowrap" }}> · calculated, check pack</span> : ""}</span>
                        <DateInput className={"pdate" + (es || eAsk ? " need" : calc ? " calc" : "")} aria-label="Expiry Date" aria-invalid={!!es} value={exp} min={bt.expMonth ? bt.expMonth + "-01" : undefined} max={bt.expMonth ? monthEnd(bt.expMonth) : undefined} disabled={done} title={calc ? "Worked out from the shelf life of this product in past purchases. Compare it with the pack and correct it if it differs." : es === "missing" ? "Not found on the bill, and past purchases do not agree on a shelf life. Enter the date on the pack." : undefined} onChange={(e) => setBatch(i, bi, { exp: e.target.value, expSet: true, expMonth: undefined, expAsk: undefined })} />
                      </div>
                      <div className="pf"><span className="pk">Quantity / Mfg Date</span>
                        {qtyEditable
                          ? <input type="number" min={0} className="pnuminp tnum" value={bt.qty} onChange={(e) => setBatch(i, bi, { qty: e.target.value === "" ? "" : Number(e.target.value), read: undefined })} />
                          : <span className="pv tnum">{splitMode ? bt.qty : fmtQty(effQty ?? 0)}</span>}
                      </div>
                      <div className="pf"><span className="pk">UOM</span>{unit || none ? <span className="pv">{unit || it.uom || "—"}</span> : <span className="pv bad"><Icon n="alert" size={11} />—</span>}</div>
                      <div className="pf"><span className="pk">Packaging size UOM{ed ? <span className="pedit"> · level</span> : ""}</span>
                        {ed
                          ? <select className="psel" value={rLevel} onChange={(e) => { const v = e.target.value, n = prod.levels[v]; setPack(i, bi, { l: v, s: n && n.s != null ? String(n.s) : "" }); }}>
                              {levelKeys.map((k) => <option key={k} value={k}>{k} · {prod.levels[k].u}</option>)}
                            </select>
                          : <span className="pv">{rPrintUom}</span>}
                      </div>
                      <div className="pf"><span className="pk">Packing size{ed ? <span className="pedit"> · manual</span> : ""}</span>
                        {ed
                          ? <input type="number" min={0} className="pnuminp tnum" value={bt.pk ? bt.pk.s : rPackNum} onChange={(e) => setPack(i, bi, { l: rLevel, s: e.target.value })} />
                          : <span className="pv tnum">{rPackVal}</span>}
                      </div>
                      <div className="pf"><span className="pk">L1 UOM</span><span className="pv">{l1Uom}</span></div>
                      <div className="pf pbrm">{splitMode && !done && <button className="pxbtn" title="Remove this batch" onClick={() => removeBatch(i, bi)}><Icon n="x" size={12} /></button>}</div>
                    </div>
                  );
                })}
                {splitMode && !qtyOK && <div className="perr"><Icon n="alert" size={14} />Batch quantities add up to {fmtQty(batchSum)} {unit}, but purchase quantity is {fmtQty(effQty ?? 0)} {unit}. They must match before upload.</div>}

                {none && lidOf(i) >= 0 && <div className="perr"><Icon n="alert" size={14} />PACT has no item for loose caps. Item {lidOf(i) + 1} is &ldquo;{selProduct[lidOf(i)]}&rdquo; and has the same quantity ({fmtQty(it.qty)}), so its lid is counted there. If these are those lids, press &ldquo;Leave out of PACT&rdquo;; otherwise pick the product.</div>}
                {none && lidOf(i) < 0 && <div className="perr"><Icon n="alert" size={14} />PACT has no item like &ldquo;{l.billName}&rdquo; ({it.qty} {it.uom} on the bill). If it is there under another name, pick it in Product Name; otherwise add it in PACT first, or press &ldquo;Leave out of PACT&rdquo; to post the bill without it.</div>}
                {!done && other && (oddName(i) || likes[i].length > 0) && <div className="perr" style={{ flexWrap: "wrap" }}><Icon n="alert" size={14} />
                  <span>The bill says &ldquo;{l.billName}&rdquo;, but the chosen product is &ldquo;{selProduct[i]}&rdquo;{isMade(selProduct[i], prod.code) ? ", which is made here and not usually bought" : ""}.</span>
                  {likes[i].slice(0, 2).map((n) => <button key={n} type="button" className="pmini" disabled={pushing} onClick={() => pickProduct(i, n)}>Use {n}</button>)}
                  {oddName(i) && <button type="button" className="pmini" disabled={pushing} onClick={() => setNameOk((m) => ({ ...m, [i]: selProduct[i] }))}>{selProduct[i]} is right</button>}
                </div>}
                {hsnSays(i) && <div className="perr" style={{ flexWrap: "wrap" }}><Icon n="alert" size={14} />
                  <span>HSN {it.hsn} at this price has always been &ldquo;{hsnSays(i)}&rdquo; in PACT for this supplier, but &ldquo;{selProduct[i]}&rdquo; is chosen. Check the pack.</span>
                  <button type="button" className="pmini" disabled={pushing} onClick={() => pickProduct(i, hsnSays(i))}>Use {hsnSays(i)}</button>
                </div>}
                {money && <div className="perr" style={{ flexWrap: "wrap", ...(qtyAsk.includes(i + 1) ? {} : { background: "#f0fdf4", color: "#166534", borderColor: "#bbf7d0" }) }}><Icon n={qtyAsk.includes(i + 1) ? "alert" : "check"} size={14} />
                  <span>Quantity changed by hand from {fmtQty(money.was)} to {fmtQty(it.pactQty!)} {unit}. The bill amount stays ₹{inr(it.net)}, so the rate goes from ₹{money.rateWas < 1 ? Number(money.rateWas.toPrecision(3)) : inr(money.rateWas)} to ₹{money.rateNow < 1 ? Number(money.rateNow.toPrecision(3)) : inr(money.rateNow)} per {unit}. At the old rate it would be ₹{inr(money.atOldRate)} (₹{inr(Math.abs(money.diff))} {money.diff > 0 ? "more" : "less"} than the bill).</span>
                  {qtyAsk.includes(i + 1) && <button type="button" className="pmini" disabled={pushing} onClick={() => patchItem(b.id, i, { qtyOk: it.pactQty })}>Quantity is right</button>}
                  <button type="button" className="pmini" disabled={pushing} onClick={() => patchItem(b.id, i, setQty(prod, it, unit, null, null))}>Back to {fmtQty(money.was)}</button>
                </div>}
                {!matched && !none && !oddName(i) && <div className="perr"><Icon n="alert" size={14} />No purchase unit matched for "{b.items[i].uom}" — click Edit to pick one from the master. Upload is blocked until then.</div>}

                {/* Per-item action — Edit (centred) */}
                <div className="pcard-foot center">
                  {!done && it.review && !none && !approvable(i) && <button className="pmini" disabled={pushing} title={`The bill says "${l.billName}". Confirm that it is ${selProduct[i]} in PACT. It is remembered for this supplier.`} onClick={() => pickProduct(i, selProduct[i])}><Icon n="check" size={12} />{selProduct[i]} is right</button>}
                  {!done && (none || other || it.review) && <button className="pmini" disabled={pushing} title="Post the bill without this item" onClick={() => patchItem(b.id, i, { skip: true })}>Leave out of PACT</button>}
                  <button className="pmini" disabled={done} onClick={() => setEditing((s) => ({ ...s, [i]: !s[i] }))}><Icon n="edit" size={12} />{editing[i] ? "Done" : "Edit"}</button>
                  {done && <span className="up-done"><Icon n="check" size={12} />Uploaded</span>}
                </div>
              </div>
            );
          })}

          <div className="pchg">
            <span className="pchg-h">Cumulative charges</span>
            {b.otherCharges && b.otherCharges.length
              ? <>{b.otherCharges.map((c, ci) => <span key={ci} className="pchg-i">{c.label}<b>₹{inr(c.amount)}</b></span>)}<span className="pchg-i tot">Total<b>₹{inr(b.otherCharges.reduce((a, c) => a + c.amount, 0))}</b></span></>
              : <span className="pchg-none">No additional charges on this bill</span>}
          </div>
        </div>

        <div className="pfoot">
          <span className={"pstatus " + (allLeft || (postedTwice && !allUp) || unmatched > 0 || toReview > 0 || !qtyAllOK || qtyAsk.length > 0 || (((inPact.length > 0 && !ackInPact) || (unsure && !ackUnsure)) && !allUp) ? "bad" : allUp ? "ok" : !datesOk ? "bad" : !supplierOk ? "warn" : "ok")}>
            {allLeft
              ? <><Icon n="alert" size={16} />Every item is left out, so there is nothing to post</>
              : !allUp && postedTwice
              ? <><Icon n="alert" size={16} />Already posted in PACT as {twinDocs.join(" and ")}. Posting it again would double the stock, so it is blocked. Void this copy.</>
              : !allUp && todo.length > 1
              ? <><Icon n="alert" size={16} />{todo.length} things to fix before posting: {todo.map((x, k) => `${k + 1}) ${x}`).join("; ")}</>
              : unmatched > 0
              ? <><Icon n="alert" size={16} />{todo[0] ? todo[0][0].toUpperCase() + todo[0].slice(1) : `${unmatched} item${unmatched > 1 ? "s" : ""} not matched — upload blocked`}</>
              : toReview > 0
              ? <><Icon n="alert" size={16} />{todo[0] ? todo[0][0].toUpperCase() + todo[0].slice(1) : "Confirm or pick the PACT product"}</>
              : allUp
                ? <><Icon n="check" size={16} />Uploaded to PACT{billVoucher(b.items) ? ` · ${billVoucher(b.items)}` : ""}</>
                : !datesOk
                  ? <><Icon n="alert" size={16} />{todo[0] ? todo[0][0].toUpperCase() + todo[0].slice(1) : ""}</>
                  : qtyAllOK && qtyAsk.length
                    ? <><Icon n="alert" size={16} />{todo[0] ? todo[0][0].toUpperCase() + todo[0].slice(1) : ""}</>
                  : !qtyAllOK
                    ? <><Icon n="alert" size={16} />Split quantities must equal the purchase quantity</>
                    : !pactAsked
                      ? <><Icon n="refresh" size={16} />Checking if this bill is in PACT already…</>
                    : unsure && !ackUnsure && !allUp
                    ? <><Icon n="alert" size={16} />Look in PACT first: this bill may be saved already</>
                    : inPact.length > 0 && !ackInPact
                      ? <><Icon n="alert" size={16} />This bill looks to be in PACT already — upload blocked</>
                    : !supplierOk
                      ? <><Icon n="alert" size={16} />Supplier not in PACT master — confirm below to push</>
                      : <><Icon n="shield" size={16} />{left.length ? `Ready to push without ${left.length} item${left.length > 1 ? "s" : ""} (₹${inr(left.reduce((a, x) => a + x.gross, 0))} not posted)` : toApprove.length ? `Ready to push. Confirm & Post approves: ${toApprove.map((i) => `${lines[i].billName} = ${selProduct[i]} (${productCode(selProduct[i])})`).join("; ")}` : "All items matched · ready to push"}</>}
          </span>
          {postedTwice && !allUp && !pushing && (
            <button type="button" className="pmini" title="Only when that voucher was cancelled or deleted in PACT"
              onClick={() => { if (window.confirm(`Was voucher ${twinDoc} cancelled or deleted in PACT?\n\nPress OK only after you looked in PACT. If it is still there, posting this bill again counts the same stock twice.`)) setCancelledThere((l) => [...l, twinDoc]); }}>{twinDoc} was cancelled in PACT</button>
          )}
          {duplicate && !allUp && (
            <label className="pstatus warn" style={{ maxWidth: 470, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" checked={ackDuplicate} onChange={(e) => setAckDuplicate(e.target.checked)} />
              <Icon n="alert" size={16} />{duplicate}. Tick only if this is a different delivery.
            </label>
          )}
          {pactAsked === "failed" && !inPact.length && !allUp && !pushDone && <span className="pstatus warn" style={{ maxWidth: 420 }}><Icon n="alert" size={16} />Could not check if this bill is in PACT already. Look in PACT first.</span>}
          {inPact.length > 0 && !allUp && !pushDone && !postedTwice && (
            <label className="pstatus bad" style={{ maxWidth: 520, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" checked={ackInPact} onChange={(e) => setAckInPact(e.target.checked)} />
              <Icon n="alert" size={16} /><span>Already in PACT? {inPact.slice(0, 2).map((v) => `${v.docNo} of ${v.date.split("-").reverse().join("/")}: ${v.lines.slice(0, 3).map((x) => `${x.name} ${fmtQty(x.uom && x.qty != null ? x.qty : x.baseQty)} ${x.uom || "base"}`).join(", ")}${v.lines.length > 3 ? ` +${v.lines.length - 3} more` : ""}`).join(" · ")}. Tick only if this is different stock.</span>
            </label>
          )}
          {wasInPact && !inPact.length && !allUp && !pushDone && (
            <span className="pstatus warn" style={{ maxWidth: 470 }}><Icon n="alert" size={16} />Bill {noWas}, the number first read here, is in PACT as {wasInPact}. Post only if {b.invoice} is a different delivery.</span>
          )}
          {unsure && !allUp && !pushing && !pushDone && (
            <label className="pstatus bad" style={{ maxWidth: 420, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" checked={ackUnsure} onChange={(e) => setAckUnsure(e.target.checked)} />
              <span>The last posting was not confirmed. Tick only after you looked in PACT and bill {b.invoice} is not there.</span>
            </label>
          )}
          {!chosenSup && checkOn("supplier") && (
            <label className="pstatus warn" style={{ maxWidth: 470, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" checked={ackNoSupplier} onChange={(e) => setAckNoSupplier(e.target.checked)} />
              <Icon n="alert" size={16} />Supplier not in your PACT master — add it in PACT, or tick to push anyway.
            </label>
          )}
          {(pushing || pushSteps.length > 0) && (
            <span className="pstatus" style={{ maxWidth: 460, flexDirection: "column", alignItems: "flex-start", gap: 2, fontSize: 12 }} title={pushSteps.join("\n")}>
              <b>PACT{pushing && pushStart ? ` · ${elapsed(pushStart)}` : ""}</b>
              <span>{pushSteps[pushSteps.length - 1] || "Sending…"}</span>
            </span>
          )}
          {pushDone && <span className="pstatus ok" style={{ maxWidth: 420 }}><Icon n="checkCircle" size={16} />{pushDone}</span>}
          {pushErr && <span className="pstatus bad" style={{ maxWidth: 420 }}><Icon n="alert" size={16} />{pushErr}</span>}
          <LabelLayoutSelect />
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>{pushing ? "Close" : "Cancel"}</button>
          <button className="btn btn-primary" style={{ padding: "10px 15px" }} disabled={!canConfirm || pushing}
            title={allUp ? "This bill is in PACT. It cannot be posted a second time." : canConfirm ? "Fills the bill in PACT, checks it, saves it by itself, and opens its labels for printing" : (todo.length ? "Not yet: " + todo.join("; ") : "Every item must have a purchase unit and a manufactured date")}
            onClick={() => doPush()}>
            <Icon n={allUp ? "check" : "upload"} size={14} />{pushing ? "Posting in PACT…" : allUp ? `Already posted${billVoucher(b.items) ? " · " + billVoucher(b.items) : ""}` : postedTwice ? "Already in PACT" : "Confirm & Post in PACT"}
          </button>
        </div>
      </div>
    </div>
  );
}

// Labels for one bill line (shared by the Print labels window and the 50 x 50 sticker print):
// No. of labels = ceil(total material in L1 / packing size of the product's print level).
function labelRowFor(it: Item) {
    const l = resolveLine(it);
    // Use the product / purchase unit the user fixed in the Upload-to-PACT modal
    // (saved on the item), falling back to the auto-match.
    const prod = (it.pactCode ? productByCode(it.pactCode) : null) || (it.pactProduct ? productByName(it.pactProduct) : null) || productByName(l.product) || matchProduct(l.billName).product;
    const levelKeys = Object.keys(prod.levels);
    const level = prod.printLevel && prod.levels[prod.printLevel] ? prod.printLevel : (levelKeys[0] || "");
    const lvl = prod.levels[level];
    const pkgUom = lvl ? lvl.u : "";
    const packYnum = lvl && lvl.s != null ? lvl.s : null;
    const l1 = prod.levels.L1 ? prod.levels.L1.u : (prod.units[0] || "");
    // A row is printable only when its Purchase Unit is an actual PACT master unit
    // (same REVIEW test as the modal). If in review the whole row is blanked out.
    const unit = unitFor(it, prod, l.unit) || l.unit;
    const masterUnit = unit ? prod.units.find((u) => canonUnit(u) === canonUnit(unit)) : undefined;
    // Blank the row ONLY when the purchase unit isn't a PACT master unit — the exact
    // same REVIEW test the Upload-to-PACT modal uses (no extra conversion conditions).
    const ok = !!masterUnit && packYnum != null && packYnum > 0 && !(needsCount(prod, it.uom, masterUnit, it.name) && lineFactor(prod, it, masterUnit) == null);
    // Purchase qty in the chosen unit (mirror the modal: fall back to x1 when the bill
    // unit can't be converted, e.g. Pcs -> Pkt).
    const qtyInUnit = ok ? isManual(it, masterUnit as string) ? it.pactQty! : it.qty * (lineFactor(prod, it, masterUnit as string) ?? 1) : null;
    // Size (in L1 base) of the chosen purchase unit, from its packaging level.
    const unitLvl = masterUnit ? Object.values(prod.levels).find((L) => canonUnit(L.u) === canonUnit(masterUnit as string)) : undefined;
    const unitS = unitLvl && unitLvl.s != null ? unitLvl.s : null;
    const convToL1 = masterUnit ? convFactor(prod, it.uom, l1) : null;
    // X = total material in L1 = qty-in-unit x unit-size (or bill qty x bill->L1).
    const totalL1 = ok
      ? (qtyInUnit != null && unitS != null ? qtyInUnit * unitS : (convToL1 != null ? it.qty * convToL1 : null))
      : null;
    // Y = packing size; No. of labels = ceil(X / Y). Falls back to 1 label per purchase
    // unit when the L1 material can't be derived, so a matched row is never blank.
    const labels = ok
      ? (totalL1 != null && packYnum ? Math.ceil(totalL1 / (packYnum as number)) : Math.ceil(qtyInUnit as number))
      : null;
    const purchaseQty = ok ? qtyInUnit : null;
    // Packing Size / UOM changed by hand for this bill: its labels follow it (src/lib/packing.ts).
    const perRow = (it.batches || []).length > 1 ? it.batches!.map((x) => Number(x.qty) || 0) : [it.qty], rowSum = perRow.reduce((a, x) => a + x, 0);
    const own = ok && totalL1 != null ? packLabels(perRow.map((q) => (rowSum > 0 ? (totalL1 * q) / rowSum : 0)), it.packs, lvl, prod.levels) : null;
    if (own) return { product: prod.name, ok, purchaseUnit: masterUnit as string, purchaseQty, pkgUom: own.uom, pkgSize: own.size, l1, labels: own.labels };
    return { product: prod.name, ok, purchaseUnit: ok ? (masterUnit as string) : "", purchaseQty, pkgUom, pkgSize: packYnum != null ? String(packYnum) : "", l1, labels };
}

/** Packaging, by the product's own category or warehouse in PACT's product master. */
const isPacking = (p: PactProduct) => /pack(ing|aging) material/i.test(p.group || "") || /^packaging area$/i.test((p.idealWarehouse || "").trim());
/** A line still to be posted whose product is switched off in PACT. */
// Or filled in before the matching was corrected: made here (FG) and no word in common ("10 Inch Whole Wheat Tortilla" for a cornstarch spoon).
const offInPact = (it: Item) => !it.uploaded && !it.confirmed && !!it.pactProduct && isMade(it.pactProduct, it.pactCode) && !shareWord(it.name, it.pactProduct) || !it.uploaded && isInactive(it.pactCode ? productByCode(it.pactCode) || { name: it.pactProduct } : { name: it.pactProduct });
/** Has the line a PACT product, and a unit its quantity can be turned into? */
const unitSettled = (it: Item) => { const p = productByCode(itemCode(it)), u = it.pactUnit || (p && pactPack(p, it.qty, it.uom, it.name)?.unit) || ""; return !!p && !!u && p.units.some((x) => canonUnit(x) === canonUnit(u)) && !(needsCount(p, it.uom, u, it.name) && lineFactor(p, it, u) == null); };
/** Product, unit and quantity known from PACT, as they are kept on the item. */
function knownPatch(it: Item, k: { code: string; unit?: string; qty?: number }): Partial<Item> {
  const p = productByCode(k.code);
  if (!p) return {};
  const unit = k.unit || pactPack(p, it.qty, it.uom, it.name)?.unit || "";
  return { pactProduct: p.name, pactCode: p.code, pactUnit: unit, pactQty: k.unit && k.qty && canonUnit(it.uom) !== canonUnit(unit) && convFactor(p, it.uom, unit) == null ? k.qty : undefined };
}
/** What PACT's record says of a bill. `like` = vouchers with this bill number that are not surely this bill, or belong to another copy of it. */
type PactLook = { voucher: PactVoucher | null; read: boolean; like?: string[] };
/** The PACT code of a bill line: the one saved on it, else the one of the product picked on it. */
const itemCode = (it: { pactCode?: string; pactProduct?: string }) => it.pactCode || (it.pactProduct ? productByName(it.pactProduct)?.code || "" : "");

function PrintLabel({ b: bill, printed, onSync, onFix, onClose, onPrinted }: { b: Bill; onSync: (id: number) => Promise<PactLook>; onFix: (item: number, l: PostedLine) => void; printed?: boolean; onClose: () => void; onPrinted: (id: number) => void }) {
  const b = useMemo(() => ({ ...bill, items: bill.items.filter((it) => !it.skip) }), [bill]);   // no labels for lines left out of PACT
  // A bill in PACT shows what its voucher says (owner 2026-12-30): kept on the bill since posting, and read from PACT's own record each
  // time this window opens, so a voucher changed in PACT is right here too. Only a bill not in PACT yet is worked out from the paper.
  const [pact, setPact] = useState<PactLook | null>(null);   // null = being read
  useEffect(() => { let on = true; onSync(bill.id).then((x) => { if (on) setPact(x); }); return () => { on = false; }; }, [bill.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const doc = billVoucher(b.items) || pact?.voucher?.docNo || "", inPact = !!doc || b.items.every((it) => it.uploaded);
  const v = pact?.voucher || null;
  const on = useMemo(() => (v ? linesOnItems(b.items, v.lines, itemCode) : { of: b.items.map((it) => (it.pactLines?.length ? it.pactLines : null)), extra: [] as PostedLine[] }), [b, v]);
  const rows = useMemo(() => [...b.items.map((it, i) => { const l = on.of[i]; return l ? postedRow(l, productByCode(l[0].code), it.packs) : { ...labelRowFor(it), ...(v ? { ok: false } : {}) }; }), ...on.extra.map((l) => postedRow([l], productByCode(l.code)))], [b, on, v]);
  const lost = inPact && v ? b.items.map((_, i) => i).filter((i) => !on.of[i]) : [];   // on the bill, not on the voucher
  // Print labels (owner 2026-12-16): PACT prints its own labels. Ask the Stock Inward robot to load this
  // voucher in PACT and press Save & Barcode; show how it went.
  const [lblMsg, setLblMsg] = useState("");
  const [lblBusy, setLblBusy] = useState(false);
  async function askPactLabels() {
    if (!doc) { setLblMsg("No PACT voucher number on this bill."); return; }
    if (!getLabelLayout()) { setLblMsg("Choose the label layout first (the \"Label layout\" box)."); return; }
    if (labelPrinterMissing()) { setLblMsg(labelPrinterMissing()); return; }
    const w = openPactWindow("Printing labels · " + doc);
    if (!w) { setLblMsg("Chrome blocked the PACT window. Click the pop-up icon at the right of the address bar, choose \"Always allow pop-ups\" for this site, and press it again."); return; }
    setLblBusy(true); setLblMsg("Opening PACT in this Chrome…");
    const t0 = Date.now();
    const first = v?.lines[0]?.code || on.of.find(Boolean)?.[0].code || b.items.find((it) => it.pactCode)?.pactCode;
    const r = await runInPact(w, { jobId: `lbl-${b.id}-${t0}`, dryRun: false, mode: "labels", docNo: doc, bill: { billNo: v?.billNo || b.invoice, items: first ? [{ code: first }] : [] } },
      (st) => setLblMsg(`${st} (${Math.round((Date.now() - t0) / 1000)} s)`));
    setLblBusy(false);
    if (r.ok && r.labels === "printed") { setLblMsg(r.labelVia === "bridge" ? `${r.labelCount && r.labelCount > 0 ? r.labelCount + " labels" : "Labels"} sent to ${r.labelTo || "the printer"} (${Math.round((Date.now() - t0) / 1000)} s). Nothing came out? Choose the other printer and press Print again.` : `Labels ready for your sticker roll: choose the label printer and press Print (${Math.round((Date.now() - t0) / 1000)} s).`); onPrinted(b.id); }
    else setLblMsg("Labels not printed: " + String(r.error || r.labels || "PACT stopped").replace(/^not printed: ?/, ""));
  }
  // Stickers carry the PACT batch number, so a bill must be in PACT first.
  const reading = !pact && !doc, notInPact = !reading && !doc;
  const anyReview = !inPact && rows.some((r) => !r.ok);
  const [typedCounts, setCounts] = useState<Record<number, number | "">>({});
  const counts: Record<number, number | ""> = Object.fromEntries(rows.map((r, i) => [i, i in typedCounts ? typedCounts[i] : r.ok ? (r.labels as number) : ""]));
  const open = b.items.filter((_, i) => !rows[i].ok);
  const status: { bad?: boolean; text: string } = reading ? { text: "Looking this bill up in PACT…" }
    : lost.length ? { bad: true, text: `${lost.map((i) => b.items[i].name).join(", ")}: not on PACT voucher ${doc}. ${on.extra.length ? "Pick its PACT line in the table." : `The voucher has ${v!.lines.length} line${v!.lines.length === 1 ? "" : "s"}, all shown here.`} The other labels can be printed.` }
    : doc && rows.some((r) => !r.ok) ? { text: pact ? `${doc} is in PACT. Its details could not be read just now; PACT still prints its labels.` : `Reading ${doc} from PACT's record…` }
    : !doc && pact?.like?.length ? { bad: true, text: `PACT already has this bill number as ${pact.like.join(", ")}. Do not post it again. If that is this bill, print its labels from PACT Stock Inward, Reprint labels.` }
    : notInPact && inPact ? { bad: true, text: "This bill is in PACT, but its PACT voucher number was not recorded here, so labels cannot be printed from this page. Use PACT Stock Inward, Reprint labels." }
    : notInPact ? { bad: true, text: (pact?.read ? "Not in PACT yet: post this bill in PACT first. " : "PACT's record could not be read now, and this bill is not marked as posted here. ") + (anyReview ? `Upload to PACT will ask for the purchase unit of ${open.map((it) => `${it.pactProduct || it.name} (bill: ${fmtQty(it.qty)} ${it.uom})`).join(", ")}.` : "The labels carry the PACT batch number.") }
    : { text: "" };
  const totalLabels = rows.reduce((a, _r, i) => a + (typeof counts[i] === "number" ? (counts[i] as number) : 0), 0);
  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal" style={{ maxWidth: 960 }}>
        <div className="phead">
          <span className="pbadge" style={{ background: "#3b82f6", boxShadow: "0 6px 16px rgba(59,130,246,.4)" }}><Icon n="printer" size={15} /></span>
          <div className="pttl">
            <h2>Print PACT labels</h2>
            <div className="sub">{b.vendor} · Invoice {b.invoice} · {b.items.length} product{b.items.length > 1 ? "s" : ""}</div>
          </div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        <div className="pbody">
          <table className="lbltbl">
            <thead><tr><th className="div">Product Name</th><th>Purchase Unit</th><th className="div">Purchase Qty</th><th>Packaging Size UOM</th><th>Packaging Size</th><th className="div">L1 UOM</th><th>No. of Labels</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                r.ok
                  ? <tr key={i}>
                      <td className="nm div">{r.product}</td>
                      <td>{r.purchaseUnit}</td>
                      <td className="tnum div">{fmtQty(r.purchaseQty as number)}</td>
                      <td>{r.pkgUom}</td>
                      <td className="tnum">{r.pkgSize}</td>
                      <td className="div">{r.l1}</td>
                      <td><input type="number" min={0} className="pnuminp tnum" style={{ width: 84 }} value={counts[i]} onChange={(e) => setCounts((c) => ({ ...c, [i]: e.target.value === "" ? "" : Number(e.target.value) }))} /></td>
                    </tr>
                  : <tr key={i} className="lblrev">
                      <td className="nm div">{r.product || b.items[i]?.name} {!inPact ? <span className="ureview"><Icon n="alert" size={10} />unit in review</span> : lost.includes(i) && <span className="ureview"><Icon n="alert" size={10} />not on the voucher</span>}
                        {lost.includes(i) && on.extra.length > 0 && <select value="" style={{ marginLeft: 8 }} title="Which line of the PACT voucher is this? Saved on this bill; nothing is posted again" onChange={(e) => { const l = on.extra[Number(e.target.value)]; if (l) onFix(bill.items.indexOf(b.items[i]), l); }}><option value="">Its line in PACT…</option>{on.extra.map((l, k) => <option key={k} value={k}>{l.name} · {fmtQty(l.qty)} {l.unit}{l.batch ? " · " + l.batch : ""}</option>)}</select>}</td>
                      <td></td><td className="div"></td><td></td><td className="tnum"></td><td className="div"></td><td></td>
                    </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="pfoot">
          <LabelLayoutSelect />
          {lblMsg && <span className="pstatus" style={{ maxWidth: 360 }}><Icon n="printer" size={16} />{lblMsg}</span>}
          <span className={"pstatus " + (status.bad ? "bad" : "ok")}>{status.text ? <><Icon n={status.bad ? "alert" : "printer"} size={16} />{status.text}</> : <><Icon n={printed ? "check" : "printer"} size={16} />{printed ? "Already printed · " : ""}{totalLabels} label{totalLabels === 1 ? "" : "s"} across {b.items.length} product{b.items.length > 1 ? "s" : ""}</>}</span>
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button>
          {printed
            ? <button className="btn btn-print" style={{ padding: "10px 15px" }} disabled={!doc || lblBusy} title="Already printed: PACT prints them again" onClick={() => { if (!lblBusy) askPactLabels(); }}><Icon n="printer" size={14} />{lblBusy ? "Printing…" : "Print again"}</button>
            : <button className="btn btn-print" style={{ padding: "10px 15px" }} disabled={!doc || lblBusy} title={!doc ? "Post this bill in PACT first" : "PACT prints the labels on its label printer (Save & Barcode on this voucher)"} onClick={() => { if (doc && !lblBusy) askPactLabels(); }}><Icon n="printer" size={14} />{lblBusy ? "Printing…" : "Print labels"}</button>}
        </div>
      </div>
    </div>
  );
}

// ---- Batchwise report (real-time PACT inventory) types & parser ----
type SoBatch = {
  batchNumber: string; warehouse: string; unit: string;
  available: number; rate: string; exp: string; mfg: string; expTs: number; name: string;
};
type SoIndex = Record<string, SoBatch[]>;

function soParseDmy(s: string): number {
  const m = /(\d{1,2})[\/\-]([A-Za-z]{3,})[\/\-](\d{2,4})/.exec(s || "");
  if (!m) return 8.64e15;
  const mon = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2].slice(0, 3).toLowerCase());
  if (mon < 0) return 8.64e15;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return new Date(y, mon, Number(m[1])).getTime();
}

// Parse a PACT "BatchWise Stock Analysis" export (HTML table saved as .xls).
function soParseReport(html: string): { idx: SoIndex; products: number; batches: number } {
  const idx: SoIndex = {};
  let batches = 0;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tables = Array.from(doc.querySelectorAll("table"));
  let best: HTMLTableElement | null = null; let bestRows = 0;
  for (const tb of tables) { const n = tb.querySelectorAll("tr").length; if (n > bestRows) { bestRows = n; best = tb as HTMLTableElement; } }
  if (!best) return { idx, products: 0, batches: 0 };
  const trs = Array.from(best.querySelectorAll("tr"));
  let hi = -1; let cols: string[] = [];
  for (let i = 0; i < trs.length; i++) {
    const cells = Array.from(trs[i].querySelectorAll("th,td")).map((c) => (c.textContent || "").trim());
    if (cells.some((c) => /product\s*code/i.test(c))) { hi = i; cols = cells; break; }
  }
  if (hi < 0) return { idx, products: 0, batches: 0 };
  const col = (re: RegExp) => cols.findIndex((c) => re.test(c));
  const cCode = col(/product\s*code/i), cName = col(/product\s*name/i), cBatch = col(/batch/i),
    cWh = col(/warehouse/i), cUnit = col(/unit/i), cQty = col(/quantity/i), cRate = col(/^\s*rate/i),
    cExp = col(/exp/i), cMfg = col(/mfg/i);
  for (let i = hi + 1; i < trs.length; i++) {
    const cells = Array.from(trs[i].querySelectorAll("td")).map((c) => (c.textContent || "").trim());
    const code = (cells[cCode] || "").trim();
    if (!/^[A-Za-z]{2}\d/.test(code)) continue;
    const qty = parseFloat((cells[cQty] || "0").replace(/,/g, "")) || 0;
    const exp = cells[cExp] || "—";
    const b: SoBatch = {
      batchNumber: cells[cBatch] || "—",
      warehouse: cells[cWh] || "—",
      unit: cells[cUnit] || "—",
      available: qty,
      rate: (cells[cRate] || "").trim(),
      exp,
      mfg: cells[cMfg] || "—",
      expTs: soParseDmy(exp),
      name: cells[cName] || "",
    };
    (idx[code] = idx[code] || []).push(b);
    batches++;
  }
  const now = Date.now();
  for (const k in idx) idx[k].sort((a, z) => {
    // Non-expired first (FEFO), expired batches sink to the bottom.
    const ae = a.expTs < now ? 1 : 0, ze = z.expTs < now ? 1 : 0;
    return ae - ze || a.expTs - z.expTs;
  });
  return { idx, products: Object.keys(idx).length, batches };
}

// Build the same batch index from already-parsed snapshot rows
// ({ code, name, batch, warehouse, unit, qty, rate, exp, mfg }) fetched from
// Supabase (public.inventory_snapshots.data).
function soIndexFromRows(rows: Array<Record<string, unknown>>): { idx: SoIndex; products: number; batches: number } {
  const idx: SoIndex = {};
  let batches = 0;
  for (const r of rows || []) {
    const code = String(r.code || "").trim();
    if (!code) continue;
    const exp = String(r.exp || "—");
    const b: SoBatch = {
      batchNumber: String(r.batch || "—"), warehouse: String(r.warehouse || "—"),
      unit: String(r.unit || "—"), available: Number(r.qty) || 0, rate: String(r.rate || ""),
      exp, mfg: String(r.mfg || "—"), expTs: soParseDmy(exp), name: String(r.name || ""),
    };
    (idx[code] = idx[code] || []).push(b);
    batches++;
  }
  const now = Date.now();
  for (const k in idx) idx[k].sort((a, z) => { const ae = a.expTs < now ? 1 : 0, ze = z.expTs < now ? 1 : 0; return ae - ze || a.expTs - z.expTs; });
  return { idx, products: Object.keys(idx).length, batches };
}

function SalesOrderScan({ onClose }: { onClose?: () => void }) {
  type OrderLine = {
    id: number; productCode: string; productName: string; hsn: string; warehouse: string;
    salesUnitLevel: string; unit: string; quantity: number; unitPrice: string; salesRate: string;
    gstTaxType: string; batchNumber: string; mfgDate: string; expiryDate: string;
  };

  const DASH = "—";
  const COLS = [
    "Product code", "Product name", "GST HSN", "Warehouse", "Sales unit level",
    "Unit", "Quantity", "Unit price", "Sales rate", "GST tax type",
    "Batch number", "Manufacture date", "Expiry date",
  ];

  // Parse a GS1-128 barcode into fields; fall back to a plain product code / name.
  const parseScan = (raw: string) => {
    const s = (raw || "").trim();
    const out: { code?: string; batch?: string; mfg?: string; exp?: string; qty?: number } = {};
    if (!s) return out;
    const ymd = (d: string) => (d && d.length === 6 ? "20" + d.slice(0, 2) + "-" + d.slice(2, 4) + "-" + d.slice(4, 6) : "");
    const GS = String.fromCharCode(29);
    const looksGs1 = /^(01)\d{14}/.test(s) || s.indexOf(GS) >= 0;
    if (looksGs1) {
      for (let seg of s.split(GS)) {
        while (seg.length) {
          if (seg.startsWith("01") && seg.length >= 16) { out.code = seg.slice(2, 16); seg = seg.slice(16); }
          else if (seg.startsWith("11") && seg.length >= 8) { out.mfg = ymd(seg.slice(2, 8)); seg = seg.slice(8); }
          else if (seg.startsWith("17") && seg.length >= 8) { out.exp = ymd(seg.slice(2, 8)); seg = seg.slice(8); }
          else if (seg.startsWith("10")) { out.batch = seg.slice(2); seg = ""; }
          else if (seg.startsWith("30") || seg.startsWith("37")) { out.qty = parseInt(seg.slice(2), 10) || undefined; seg = ""; }
          else { break; }
        }
      }
    } else {
      out.code = s;
    }
    return out;
  };

  const [order, setOrder] = useState<OrderLine[]>([]);
  const [scan, setScan] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showInv, setShowInv] = useState(false);
  const [invQuery, setInvQuery] = useState("");
  const [note, setNote] = useState("");
  const [inv, setInv] = useState<SoIndex>({});
  const [invMeta, setInvMeta] = useState<{ file: string; products: number; batches: number } | null>(null);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nf = (n: number) => n.toLocaleString("en-IN");

  useEffect(() => { inputRef.current?.focus(); if (!invMeta && supabase) fetchLatest(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Shared order (lives in Supabase via /api/order; polled so scans from the
  // Android app appear here live, and vice-versa) ----
  const orderApi = async (method: string, body?: unknown, qs = "") => {
    const r = await fetch("/api/order" + qs, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json().catch(() => ({} as { ok?: boolean; lines?: OrderLine[] }));
  };
  const fetchOrder = async () => {
    try { const j = await orderApi("GET"); if (j.ok && Array.isArray(j.lines)) setOrder(j.lines); } catch { /* offline / not deployed yet */ }
  };
  useEffect(() => {
    fetchOrder();
    const iv = setInterval(fetchOrder, 3000);
    return () => clearInterval(iv);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onImport = (file: File) => {
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const { idx, products, batches } = soParseReport(String(rd.result || ""));
        if (!products) { setNote("Could not read any batches from that file. Export the BatchWise Stock Analysis from PACT (Excel) and import that .xls."); return; }
        setInv(idx);
        setInvMeta({ file: file.name, products, batches });
        setNote("");
      } catch {
        setNote("That file could not be parsed. Please import the BatchWise Stock Analysis .xls exported from PACT.");
      }
    };
    rd.readAsText(file);
  };

  const fmtSynced = (iso: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    const mins = Math.round((Date.now() - d.getTime()) / 60000);
    if (mins <= 0) return "just now";
    if (mins === 1) return "1 min ago";
    if (mins < 60) return mins + " min ago";
    return d.toLocaleString("en-IN");
  };

  // Load the latest PACT inventory snapshot from Supabase.
  const fetchLatest = async () => {
    if (!supabase) { setNote("Live inventory isn't configured for this dashboard yet — import the exported .xls instead."); return; }
    setNote("Loading latest inventory from PACT…");
    try {
      const { data, error } = await supabase.from("inventory_snapshots")
        .select("synced_at,products,batches,data").eq("status", "ok")
        .order("synced_at", { ascending: false }).limit(1).maybeSingle();
      if (error || !data) { setNote("No inventory snapshot yet. Click Sync now from PACT (or import a file)."); return; }
      const { idx, products, batches } = soIndexFromRows((data.data as Array<Record<string, unknown>>) || []);
      setInv(idx); setInvMeta({ file: "PACT live sync", products, batches }); setSyncedAt(data.synced_at); setNote("");
    } catch { setNote("Could not load inventory from Supabase."); }
  };

  // Trigger a fresh PACT export (GitHub Actions), then poll for the new snapshot.
  const syncNow = async () => {
    setSyncing(true);
    setNote("Sync requested — pulling the batchwise report from PACT (about 1–2 min). It will refresh here automatically.");
    try {
      const r = await fetch("/api/sync-inventory", { method: "POST" });
      const j = await r.json().catch(() => ({} as { ok?: boolean; error?: string }));
      if (!r.ok || !j.ok) { setNote("Couldn't start the sync: " + (j.error || r.status) + ". Check GH_DISPATCH_TOKEN / GH_REPO on the server."); setSyncing(false); return; }
      const from = syncedAt;
      let tries = 0;
      const iv = setInterval(async () => {
        tries++;
        if (!supabase) { setSyncing(false); clearInterval(iv); return; }
        const { data } = await supabase.from("inventory_snapshots")
          .select("synced_at,products,batches,data").eq("status", "ok")
          .order("synced_at", { ascending: false }).limit(1).maybeSingle();
        if (data && data.synced_at !== from) {
          const { idx, products, batches } = soIndexFromRows((data.data as Array<Record<string, unknown>>) || []);
          setInv(idx); setInvMeta({ file: "PACT live sync", products, batches }); setSyncedAt(data.synced_at);
          setNote(""); setSyncing(false); clearInterval(iv);
        } else if (tries > 50) { setSyncing(false); setNote("Sync is taking longer than usual — click Fetch latest inventory in a moment."); clearInterval(iv); }
      }, 3000);
    } catch { setSyncing(false); setNote("Sync trigger failed."); }
  };

  const onScan = async (raw: string) => {
    const p = parseScan(raw);
    const key = (p.code || "").trim();
    if (!key) return;
    if (!invMeta) { setNote("No inventory loaded yet — click Sync inventory from PACT (or Load last synced), then scan again."); return; }
    const prod = CATALOG.find((x) => (x.code || "").toLowerCase() === key.toLowerCase())
      || CATALOG.find((x) => x.name.toLowerCase().includes(key.toLowerCase()));
    const pcode = prod ? (prod.code || key) : key;
    const batches = inv[pcode] || inv[key] || [];
    const found = batches.length > 0;
    const level = (prod && prod.printLevel) || "L1";
    let sel = 0;
    if (p.batch && found) { const j = batches.findIndex((b) => b.batchNumber === p.batch); if (j >= 0) sel = j; }
    const b = batches[sel];
    const name = (prod && prod.name) || (found && batches[0].name) || ("Unknown item (" + key + ")");
    const addQty = p.qty && p.qty > 0 ? p.qty : 1;
    setScan("");
    await orderApi("POST", {
      productCode: pcode, productName: name, hsn: DASH, warehouse: b ? b.warehouse : DASH,
      salesUnitLevel: level, unit: b ? b.unit : DASH, quantity: addQty, unitPrice: b ? b.rate : DASH,
      salesRate: DASH, gstTaxType: "GST", batchNumber: b ? b.batchNumber : "", mfgDate: b ? b.mfg : DASH,
      expiryDate: b ? b.exp : DASH, source: "web",
    });
    fetchOrder();
  };

  const setQty = async (id: number, q: number) => {
    setOrder((prev) => prev.map((l) => l.id === id ? { ...l, quantity: q } : l));
    await orderApi("PATCH", { id, quantity: q });
  };
  const setBatch = async (line: OrderLine, batchNumber: string) => {
    const b = (inv[line.productCode] || []).find((x) => x.batchNumber === batchNumber);
    setOrder((prev) => prev.map((l) => l.id === line.id
      ? { ...l, batchNumber, ...(b ? { warehouse: b.warehouse, unit: b.unit, unitPrice: b.rate, mfgDate: b.mfg, expiryDate: b.exp } : {}) }
      : l));
    await orderApi("PATCH", { id: line.id, batchNumber, ...(b ? { warehouse: b.warehouse, unit: b.unit, unitPrice: b.rate, mfgDate: b.mfg, expiryDate: b.exp } : {}) });
  };
  const removeLine = async (id: number) => {
    setOrder((prev) => prev.filter((l) => l.id !== id));
    await orderApi("DELETE", undefined, "?id=" + id);
  };
  const clearOrder = async () => {
    if (!order.length) return;
    setOrder([]);
    await orderApi("DELETE", undefined, "?all=1");
  };

  const totalQty = order.reduce((a, l) => a + (Number(l.quantity) || 0), 0);

  const invList = useMemo(() => {
    const out: Array<{ code: string } & SoBatch> = [];
    for (const code in inv) for (const b of inv[code]) out.push({ code, ...b });
    return out;
  }, [inv]);
  const invFiltered = useMemo(() => {
    const q = invQuery.trim().toLowerCase();
    if (!q) return invList;
    return invList.filter((r) => r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || r.batchNumber.toLowerCase().includes(q) || r.warehouse.toLowerCase().includes(q));
  }, [invList, invQuery]);

  return (
    <div className="content soscan">
      <div className="soscan-head">
        <div>
          <h2>Factory + Outlet Scanning</h2>
          <p>Sync live PACT stock, then scan food-item barcodes (Honeywell). This order is <b>shared live</b> with the scanner app — scans on either show here instantly.</p>
        </div>
        {onClose && <button className="btn btn-ghost" onClick={onClose}>&larr; Back</button>}
      </div>

      <div className="soscan-bar">
        <input ref={fileRef} type="file" accept=".xls,.xlsx,.html,.htm" style={{ display: "none" }}
          onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) onImport(f); e.currentTarget.value = ""; }} />
        <button className="btn btn-primary" onClick={syncNow} disabled={syncing}><Icon n="refresh" size={15} />{syncing ? "Syncing from PACT…" : "Sync inventory from PACT"}</button>
        <button className="btn btn-ghost" onClick={fetchLatest}>Load last synced</button>
        <button className="btn btn-ghost" onClick={() => setShowInv(true)} disabled={!invMeta} title={invMeta ? "View the full synced inventory" : "Sync inventory first"}><Icon n="eye" size={15} />View inventory</button>
        <button className="btn btn-ghost" onClick={() => fileRef.current?.click()}>Import file</button>
        {invMeta && <span className="so-invchip"><Icon n="check" size={13} />Live inventory: <b>{nf(invMeta.products)}</b> products · <b>{nf(invMeta.batches)}</b> batches{syncedAt ? <span className="so-invfile">synced {fmtSynced(syncedAt)}</span> : <span className="so-invfile">{invMeta.file}</span>}</span>}
      </div>

      <div className="soscan-bar">
        <div className="scanbox">
          <Icon n="search" size={16} />
          <input ref={inputRef} value={scan} placeholder="Scan a barcode, or type a product code / name, then press Enter…"
            onChange={(e) => setScan(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") onScan(scan); }} />
          <button className="btn btn-ghost" style={{ padding: "8px 14px" }} onClick={() => onScan(scan)}>Add</button>
        </div>
        <div className="keybox" title="Only needed for Honeywell's cloud SDK; keyboard-wedge scanning works without it.">
          <Icon n="lock" size={14} />
          <input value={apiKey} placeholder="Honeywell API key (optional — cloud SDK)" onChange={(e) => setApiKey(e.target.value)} />
        </div>
      </div>

      {note && <div className="soscan-note"><Icon n="alert" size={15} /><span>{note}</span></div>}

      <div className="so-gridwrap">
        <table className="so-grid">
          <thead>
            <tr>
              <th className="so-rownum">#</th>
              {COLS.map((c) => <th key={c}>{c}</th>)}
              <th aria-label="Remove"></th>
            </tr>
          </thead>
          <tbody>
            {order.map((l, i) => {
              const batches = inv[l.productCode] || [];
              const selBatch = batches.find((b) => b.batchNumber === l.batchNumber);
              const avail = selBatch ? selBatch.available : null;
              const over = avail != null && l.quantity > avail;
              const unknown = /^Unknown item/.test(l.productName || "");
              return (
                <tr key={l.id} className={unknown ? "so-unknown" : ""}>
                  <td className="so-rownum">{i + 1}</td>
                  <td className="so-mono">{l.productCode}</td>
                  <td className="so-name">{l.productName}</td>
                  <td>{l.hsn || DASH}</td>
                  {(() => { const ideal = idealWarehouse(l.productCode, l.productName);
                    const match = !ideal || (l.warehouse || "").trim().toLowerCase() === ideal.toLowerCase();
                    return <td style={ideal && l.warehouse ? { color: match ? "#15803d" : "#dc2626", fontWeight: 600 } : undefined}
                      title={ideal && !match ? ("Ideal warehouse: " + ideal) : undefined}>{l.warehouse || DASH}</td>; })()}
                  <td>{l.salesUnitLevel || DASH}</td>
                  <td>{l.unit || DASH}</td>
                  <td className="so-num">
                    <input className={"so-qtyin" + (over ? " over" : "")} type="number" min={0} value={l.quantity}
                      onChange={(e) => setQty(l.id, parseFloat(e.target.value) || 0)} />
                    {avail != null && <span className="so-avail">of {nf(avail)}</span>}
                  </td>
                  <td className="so-num">{l.unitPrice || DASH}</td>
                  <td className="so-num">{l.salesRate || DASH}</td>
                  <td>{l.gstTaxType || DASH}</td>
                  <td>
                    {batches.length
                      ? <select className="so-batchsel" value={l.batchNumber} onChange={(e) => setBatch(l, e.target.value)}>
                          {(() => { const ideal = idealWarehouse(l.productCode, l.productName);
                            return batches.map((bt, j) => { const ok = !ideal || (bt.warehouse || "").trim().toLowerCase() === ideal.toLowerCase();
                              return <option key={bt.batchNumber + j} value={bt.batchNumber}>{(ok ? "" : "⚠ ") + bt.batchNumber} · {bt.warehouse} · {nf(bt.available)} · exp {bt.exp}</option>; }); })()}
                        </select>
                      : <span className="so-mono">{l.batchNumber || <span className="so-nostock">No stock in report</span>}</span>}
                  </td>
                  <td>{l.mfgDate || DASH}</td>
                  <td>{l.expiryDate || DASH}</td>
                  <td><button className="so-del" title="Remove line" onClick={() => removeLine(l.id)}>&times;</button></td>
                </tr>
              );
            })}
            {!order.length && (
              <tr><td className="so-empty" colSpan={COLS.length + 2}>{invMeta ? "Scan a barcode to add the first line." : "Sync the inventory, then scan a barcode."}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="soscan-foot">
        <span className="soscan-total">Lines: <b>{order.length}</b></span>
        <span className="soscan-total">Total quantity: <b>{nf(totalQty)}</b></span>
        {order.length > 0 && <button className="btn btn-ghost" style={{ marginLeft: "auto" }} onClick={clearOrder}>Clear order</button>}
      </div>

      {showInv && (
        <div className="inv-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowInv(false); }}>
          <div className="inv-panel">
            <div className="inv-head">
              <div><h3>Live inventory</h3><span className="inv-sub">{nf(invMeta ? invMeta.products : 0)} products · {nf(invMeta ? invMeta.batches : 0)} batches{syncedAt ? " · synced " + fmtSynced(syncedAt) : ""}</span></div>
              <button className="so-close" onClick={() => setShowInv(false)}><Icon n="x" size={18} /></button>
            </div>
            <div className="inv-searchbar">
              <Icon n="search" size={15} />
              <input autoFocus value={invQuery} placeholder="Search product code, name, batch or warehouse…" onChange={(e) => setInvQuery(e.target.value)} />
              <span className="inv-count">{nf(invFiltered.length)} rows</span>
            </div>
            <div className="inv-gridwrap">
              <table className="so-grid">
                <thead><tr><th className="so-rownum">#</th><th>Product code</th><th>Product name</th><th>Batch number</th><th>Warehouse</th><th>Ideal WH</th><th>Unit</th><th>Quantity</th><th>Unit price</th><th>Manufacture date</th><th>Expiry date</th></tr></thead>
                <tbody>
                  {invFiltered.slice(0, 2000).map((r, i) => (
                    <tr key={r.code + r.batchNumber + i}>
                      <td className="so-rownum">{i + 1}</td>
                      <td className="so-mono">{r.code}</td>
                      <td className="so-name">{r.name}</td>
                      <td className="so-mono">{r.batchNumber}</td>
                      {(() => {
                        const ideal = idealWarehouse(r.code, r.name);
                        const match = !ideal || (r.warehouse || "").trim().toLowerCase() === ideal.toLowerCase();
                        return (<>
                          <td style={ideal ? { color: match ? "#15803d" : "#dc2626", fontWeight: 600 } : undefined}>{r.warehouse}</td>
                          <td style={{ color: "#166534" }}>{ideal || "—"}</td>
                        </>);
                      })()}
                      <td>{r.unit}</td>
                      <td className="so-num">{nf(r.available)}</td>
                      <td className="so-num">{r.rate}</td>
                      <td>{r.mfg}</td>
                      <td>{r.exp}</td>
                    </tr>
                  ))}
                  {!invFiltered.length && <tr><td className="so-empty" colSpan={11}>No matching stock.</td></tr>}
                </tbody>
              </table>
              {invFiltered.length > 2000 && <div className="inv-more">Showing first 2,000 of {nf(invFiltered.length)} — refine your search to narrow.</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Inline SVG icons for the landing-page tiles.  Chosen to match each tool's
// actual work (receipt for bills, clipboard for order creation, truck for
// dispatch, barcode bars for the scanner, rising bar chart for costing,
// stacked boxes for inventory, person + ₹ for salary).  Rendered as plain
// SVG — the global CSS at .tile-ic svg sets stroke:currentColor, width,
// height and stroke-width, so each path/circle inherits the tile's hue.
const TileSvg = {
  bill: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M5 3h11a2 2 0 0 1 2 2v16l-2.5-1.5L13 21l-2.5-1.5L8 21l-2.5-1.5L3 21V5a2 2 0 0 1 2-2z"/>
      <path d="M8 9h7"/><path d="M8 12h7"/><path d="M8 15h3"/>
    </svg>
  ),
  clipboard: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M9 2h6a1 1 0 0 1 1 1v2H8V3a1 1 0 0 1 1-1z"/>
      <path d="M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2"/>
      <path d="M9 11h6"/><path d="M9 15h6"/><path d="M9 19h3"/>
    </svg>
  ),
  truck: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M1 7h13v10H1z"/>
      <path d="M14 10h4l3 3v4h-7"/>
      <circle cx="6" cy="18" r="2"/>
      <circle cx="17.5" cy="18" r="2"/>
    </svg>
  ),
  barcode: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M3 5v14"/>
      <path d="M6 5v14" strokeWidth={2.5}/>
      <path d="M9 5v14"/>
      <path d="M12 5v14" strokeWidth={2.5}/>
      <path d="M15 5v14"/>
      <path d="M18 5v14" strokeWidth={2.5}/>
      <path d="M21 5v14"/>
    </svg>
  ),
  chart: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M3 21h18"/><path d="M6 17v-5"/><path d="M10 17V9"/>
      <path d="M14 17v-7"/><path d="M18 17V5"/>
    </svg>
  ),
  boxes: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M12 2l9 5v10l-9 5-9-5V7l9-5z"/>
      <path d="M3 7l9 5 9-5"/>
      <path d="M12 12v10"/>
    </svg>
  ),
  salary: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <circle cx="9" cy="7" r="3.5"/>
      <path d="M2 21c0-3.9 3.1-7 7-7s7 3.1 7 7"/>
      <path d="M15 7h5"/><path d="M15 10h5"/>
      <path d="M15.5 7c0 2.5 2 3.5 4 3.5l-3 3.5"/>
    </svg>
  ),
  transfer: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M4 8h15"/><path d="M15 4l4 4-4 4"/>
      <path d="M20 16H5"/><path d="M9 12l-4 4 4 4"/>
    </svg>
  ),
  arrow: (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M5 12h14M13 6l6 6-6 6"/>
    </svg>
  ),
};

function HomeScreen({ onOpen, counts }: { onOpen: (v: "stock" | "sales" | "salesorder") => void; counts: { bills: number; so: number } }) {
  return (
    <div className="home">
      <div className="home-head">
        <div className="home-logo" aria-label="Sukhna Foods">
          <span className="logo-main">Sukhna</span>
          <span className="logo-sub">Foods</span>
        </div>
        <h1>Sukhna Foods Operations</h1>
        <p>Choose what you&rsquo;d like to work on.</p>
      </div>
      <div className="tiles">
        <button className="tile stock" onClick={() => onOpen("stock")}>
          <span className="tile-band" />
          <TileInfoButton k="stock" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.bill}</span>
            <span className="tile-ttl">Stock Inward &amp; Bill Uploader</span>
            <span className="tile-sub">Review incoming bills, verify entries, print PACT labels and push stock inward.</span>
            <span className="tile-meta">{counts.bills} bill{counts.bills === 1 ? "" : "s"} in inbox</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </button>
        <button className="tile sales" onClick={() => onOpen("sales")}>
          <span className="tile-band" />
          <TileInfoButton k="sales" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.clipboard}</span>
            <span className="tile-ttl">Factory Sales Order</span>
            <span className="tile-sub">Upload a sales order, view it full-screen in a table, and save it to your database.</span>
            <span className="tile-meta">{counts.so} sales order{counts.so === 1 ? "" : "s"} saved</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </button>
        <a className="tile dispatch" href="/outlet-dispatch/index.html">
          <span className="tile-band" />
          <TileInfoButton k="dispatch" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.truck}</span>
            <span className="tile-ttl">Outlet Order Creation</span>
            <span className="tile-sub">Build the day&rsquo;s outlet dispatch challans and the PACT ERP upload from the order sheets. Fully manual.</span>
            <span className="tile-meta">Manual · opens the dispatch app</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <button className="tile salesorder" onClick={() => onOpen("salesorder")}>
          <span className="tile-band" />
          <TileInfoButton k="salesorder" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.barcode}</span>
            <span className="tile-ttl">Factory + Outlet Scanning</span>
            <span className="tile-sub">Scan food-item barcodes (Honeywell) against live PACT inventory — batch, warehouse, quantity, price &amp; expiry per line.</span>
            <span className="tile-meta">Barcode scan · live inventory</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </button>
        <a className="tile salesorder" href="/outlet-stock-receiving">
          <span className="tile-band" />
          <TileInfoButton k="outletscan" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.barcode}</span>
            <span className="tile-ttl">Outlet Stock Receiving &amp; Scanning</span>
            <span className="tile-sub">Scan food-item barcodes (Honeywell) against live PACT inventory — batch, warehouse, quantity, price &amp; expiry per line.</span>
            <span className="tile-meta">Barcode scan · live inventory</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <a className="tile costing" href="/costing/index.html">
          <span className="tile-band" />
          <TileInfoButton k="costing" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.chart}</span>
            <span className="tile-ttl">Factory Costing Dashboard</span>
            <span className="tile-sub">Rates, ideal BOM costing, and actual batch costing built from PACT reports.</span>
            <span className="tile-meta">Sync PACT reports</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <a className="tile consumption" href="/outlet-consumption/index.html">
          <span className="tile-band" />
          <TileInfoButton k="consumption" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.boxes}</span>
            <span className="tile-ttl">Outlet Consumption</span>
            <span className="tile-sub">PACT Product Master &mdash; browse, search and sync the single Product Master every tool reads from.</span>
            <span className="tile-meta">Shared PACT product master</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <a className="tile salary" href="/salary/index.html">
          <span className="tile-band" />
          <TileInfoButton k="salary" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.salary}</span>
            <span className="tile-ttl">Salary Structure</span>
            <span className="tile-sub">Allsure salary structure &mdash; build take-home pay for an employee or import last month&rsquo;s register, generate slips, and keep every change saved in the shared cloud database.</span>
            <span className="tile-meta">Protected · cloud-saved · PF &amp; ESIC aware</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <a className="tile closing" href="/closing-stock/index.html">
          <span className="tile-band" />
          <TileInfoButton k="closing" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.boxes}</span>
            <span className="tile-ttl">Closing Stock</span>
            <span className="tile-sub">Batch-wise closing stock from PACT with physical count, excess / shortage valuation and the PACT posting sheet.</span>
            <span className="tile-meta">Stock count · PACT sync</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <a className="tile pmr" href="/pmr/index.html">
          <span className="tile-band" />
          <TileInfoButton k="pmr" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.clipboard}</span>
            <span className="tile-ttl">Sukhna PMR</span>
            <span className="tile-sub">Plan a production day &mdash; Jobs and batch Production Material Requests &mdash; and track what the PACT robot posted. Same as the Sukhna PMR phone app.</span>
            <span className="tile-meta">Jobs &amp; PMRs · posts to PACT</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <a className="tile wip" href="/wip/index.html">
          <span className="tile-band" />
          <TileInfoButton k="wip" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.boxes}</span>
            <span className="tile-ttl">Sukhna Production Tracking</span>
            <span className="tile-sub">Record Receipt From Production (WIP) and FG Receipt from Production against a Job, and let the PACT robot post them. Scaffold &mdash; fields pending a supervised walkthrough.</span>
            <span className="tile-meta">WIP &amp; FG receipts · posts to PACT</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <a className="tile dispatch" href="/sales-register">
          <span className="tile-band" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.clipboard}</span>
            <span className="tile-ttl">Sales Order Register</span>
            <span className="tile-sub">Every B2B Factory Sales Order &mdash; posted and non-posted &mdash; with ordered, delivered and pending quantities and status, filterable and exportable.</span>
            <span className="tile-meta">Full register · pending &amp; dispatched</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
<a className="tile dispatch" href="/dispatch-report">
          <span className="tile-band" />
          <TileInfoButton k="dispatchReport" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.chart}</span>
            <span className="tile-ttl">Dispatch Report</span>
            <span className="tile-sub">Every dispatch in one place &mdash; B2B factory sales invoices, outlet stock-outward and inventory-order scans &mdash; filterable and exportable.</span>
            <span className="tile-meta">All sources · filter &amp; export</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <a className="tile lab" href="/lab/index.html">
          <span className="tile-band" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.clipboard}</span>
            <span className="tile-ttl">Lab</span>
            <span className="tile-sub">QC test register &mdash; enter lab readings for each RM / FG, checked against the ideal values, with pass / fail and saved reports.</span>
            <span className="tile-meta">Date-wise register · shared with the Sukhna Ops app</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
        <a className="tile pacttally" href="/pact-to-tally">
          <span className="tile-band" />
          <TileInfoButton k="pactToTally" />
          <span className="tile-body">
            <span className="tile-ic">{TileSvg.transfer}</span>
            <span className="tile-ttl">PACT to Tally</span>
            <span className="tile-sub">Fetch sales data from PACT ERP, review and validate transactions, and transfer them to TallyPrime.</span>
            <span className="tile-meta">PACT ERP → TallyPrime Gold</span>
            <span className="tile-go">Open {TileSvg.arrow}</span>
          </span>
        </a>
      </div>
    </div>
  );
}

type PriceRow = { code: string; name: string; customer: string; unit: string; rate: number | null; wef: string };
let PRICES: PriceRow[] = PRICE_CHART as PriceRow[];
// Worked out again when the product master is replaced by PACT's current one.
let CAT_LEVELS = new Map<string, (typeof CATALOG)[number]["levels"]>(), CAT_LEVELS_OF = -1;
function productLevels(name: string) {
  if (CAT_LEVELS_OF !== catalogVersion()) { CAT_LEVELS_OF = catalogVersion(); CAT_LEVELS = new Map(); for (const c of CATALOG) { if (c.levels && Object.keys(c.levels).length) CAT_LEVELS.set(c.name.trim().toLowerCase(), c.levels); } }
  return CAT_LEVELS.get((name || "").trim().toLowerCase()) || null;
}
function unitConversion(name: string, unit: string): number | null {
  const lv = productLevels(name); if (!lv) return null;
  const u = (unit || "").trim().toLowerCase();
  for (const k of ["L1", "L2", "L3"] as const) { const e = lv[k]; if (e && String(e.u).trim().toLowerCase() === u) return Number(e.s); }
  return null;
}
let PRICE_NAME_SET = new Set(PRICES.map((p) => p.name.trim().toLowerCase()).filter(Boolean));
const inPriceChart = (name: string) => PRICE_NAME_SET.has((name || "").trim().toLowerCase());
function rebuildPriceIndex() { PRICE_NAME_SET = new Set(PRICES.map((p) => p.name.trim().toLowerCase()).filter(Boolean)); }
function setActivePrices(rows: PriceRow[]) { PRICES = rows; rebuildPriceIndex(); }
function parsePriceRows(rows: (string | number | null)[][]): PriceRow[] {
  const hi = rows.findIndex((r) => r && r.some((c) => String(c ?? "").trim().toLowerCase() === "product code"));
  const hdr = (hi >= 0 ? rows[hi] : rows[0] || []).map((c) => String(c ?? "").toLowerCase().trim());
  const col = (res: RegExp[]) => { for (let i = 0; i < hdr.length; i++) if (res.some((r) => r.test(hdr[i]))) return i; return -1; };
  const ci = { code: col([/product code/, /^code$/]), name: col([/product name/, /^product$/, /^name$/]), customer: col([/customer/]), unit: col([/unit name/, /^unit$/, /uom/]), rate: col([/sales rate/, /^rate$/, /price/]), wef: col([/w\.?e\.?f/, /effective/]) };
  const out: PriceRow[] = [];
  for (const r of rows.slice((hi >= 0 ? hi : 0) + 1)) {
    if (!r) continue;
    const g = (i: number) => (i >= 0 && i < r.length ? r[i] : null);
    const name = String(g(ci.name) ?? "").trim(); const code = String(g(ci.code) ?? "").trim();
    if (!name && !code) continue;
    const rr = g(ci.rate); const rate = rr != null && String(rr).trim() !== "" ? parseFloat(String(rr).replace(/,/g, "")) : NaN;
    out.push({ code, name, customer: String(g(ci.customer) ?? "").trim(), unit: String(g(ci.unit) ?? "").trim(), rate: isFinite(rate) ? rate : null, wef: String(g(ci.wef) ?? "").trim() });
  }
  return out;
}
function loadStoredPrices(): boolean { try { const raw = window.localStorage.getItem("sf_price_chart"); if (raw) { const r = JSON.parse(raw); if (Array.isArray(r) && r.length) { setActivePrices(r as PriceRow[]); return true; } } } catch { /* ignore */ } return false; }
const wefNum = (w: string) => { const m = (w || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); if (!m) return 0; const d = +m[1], mo = +m[2]; const yy = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return yy * 10000 + mo * 100 + d; };
function lookupRate(name: string, unit: string, customer?: string): PriceRow | null {
  const n = (name || "").trim().toLowerCase(); const u = (unit || "").trim().toLowerCase();
  if (!n) return null;
  let cands = PRICES.filter((p) => p.rate != null && p.name.trim().toLowerCase() === n && (!u || p.unit.trim().toLowerCase() === u));
  if (!cands.length && u) cands = PRICES.filter((p) => p.rate != null && p.name.trim().toLowerCase() === n);
  if (!cands.length) return null;
  const c = (customer || "").trim().toLowerCase();
  const scored = cands.map((p) => ({ p, cm: c && p.customer && (p.customer.toLowerCase().includes(c) || c.includes(p.customer.toLowerCase().split("-")[0].trim())) ? 1 : 0, w: wefNum(p.wef) }));
  scored.sort((x, y) => (y.cm - x.cm) || (y.w - x.w));
  return scored[0].p;
}

function PriceChartModal({ onClose, onUpdated }: { onClose: () => void; onUpdated?: () => void }) {
  const [q, setQ] = useState("");
  const [ver, setVer] = useState(0);
  const fileRef = useRef<HTMLInputElement | null>(null);
  async function onPriceFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; if (!f) { return; }
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
      const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: false, blankrows: false }) as (string | number | null)[][];
      const rows = parsePriceRows(aoa);
      if (!rows.length) { window.alert("Couldn't read any price rows. Make sure the file has Product Code / Product Name / Customer / Unit Name / Sales Rate columns."); return; }
      setActivePrices(rows);
      try { window.localStorage.setItem("sf_price_chart", JSON.stringify(rows)); } catch { /* ignore */ }
      setVer((v) => v + 1); onUpdated?.();
    } catch { window.alert("Couldn't read that file — upload a valid Excel (.xlsx / .xls) or CSV."); } finally { e.target.value = ""; }
  }
  const ql = q.trim().toLowerCase();
  const rows = ql ? PRICES.filter((p) => (p.name + " " + p.code + " " + p.customer + " " + p.unit).toLowerCase().includes(ql)) : PRICES;
  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal">
        <div className="phead">
          <span className="pbadge" style={{ background: "#0284c7", boxShadow: "0 6px 16px rgba(2,132,199,.35)" }}><Icon n="rupee" size={15} /></span>
          <div className="pttl">
            <h2>Sales Price Chart</h2>
            <div className="sub" data-v={ver}>{PRICES.length.toLocaleString("en-IN")} rates · reference for sales order creation</div>
          </div>
          <button className="pmbtn add" style={{ marginRight: 8 }} onClick={() => fileRef.current?.click()}><Icon n="upload" size={14} />Update price chart</button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: "none" }} onChange={onPriceFile} />
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        <div className="pmsearch">
          <Icon n="search" size={15} />
          <input placeholder="Search product, code, customer or unit…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <span className="pmcount">{rows.length === PRICES.length ? PRICES.length : `${rows.length} of ${PRICES.length}`} shown</span>
        </div>
        <div className="pmbody">
          <table className="pmtable">
            <thead><tr><th>#</th><th>Code</th><th>Product Name</th><th>Customer Name</th><th>Unit</th><th>Rate</th><th>L1</th><th>L2</th><th>L3</th><th>W.E.F.</th></tr></thead>
            <tbody>
              {rows.map((p, i) => (
                <tr key={p.code + p.unit + p.customer + i}>
                  <td className="n">{i + 1}</td>
                  <td>{p.code || "—"}</td>
                  <td className="nm">{p.name}</td>
                  <td>{p.customer || "—"}</td>
                  <td>{p.unit || "—"}</td>
                  <td className="lv" style={{ textAlign: "right", fontWeight: 700 }}>{p.rate != null ? inr(p.rate) : "—"}</td>
                  {(() => { const lv = productLevels(p.name); const cell = (k: "L1" | "L2" | "L3") => lv && lv[k] ? `${lv[k]!.u} ×${lv[k]!.s}` : "—"; return (<><td className="lv">{cell("L1")}</td><td className="lv">{cell("L2")}</td><td className="lv">{cell("L3")}</td></>); })()}
                  <td>{p.wef || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="pfoot">
          <span className="pstatus ok"><Icon n="shield" size={16} />Read-only reference · used to auto-fill Unit Price when creating an order</span>
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

async function downloadOrderXlsx(o: SalesOrder) {
  try {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    (o.sheets.length ? o.sheets : [{ name: "Sheet1", rows: [] as (string | number | null)[][] }]).forEach((sh, i) => {
      const ws = XLSX.utils.aoa_to_sheet((sh.rows || []) as (string | number | null)[][]);
      XLSX.utils.book_append_sheet(wb, ws, (sh.name || `Sheet${i + 1}`).slice(0, 31));
    });
    const base = (o.name || "sales_order").replace(/\.(xlsx|xls|csv)$/i, "").replace(/[^a-zA-Z0-9._-]+/g, "_") || "sales_order";
    XLSX.writeFile(wb, base + ".xlsx");
  } catch { /* ignore */ }
}

const SO_HEADERS = ["DOC DATE", "PREFIX", "DOC NO", "CUSTOMER NAME", "PRODUCT NAME", "SALES UNITS", "SALES QTY", "UNITS", "QTY", "UNIT PRICE", "VALUE", "TAX", "IMPORT_STATUS", "IMPORT_MESSAGE"];
type SoLine = { product: string; salesUnits: string; salesQty: string; units: string; qty: string; unitPrice: string; value: string; tax: string };
const soBlankLine = (): SoLine => ({ product: "", salesUnits: "Container", salesQty: "", units: "Gms", qty: "", unitPrice: "", value: "", tax: "" });

function dedupeSO(list: SalesOrder[]): SalesOrder[] {
  const seen = new Set<string>(); const out: SalesOrder[] = [];
  for (const o of list) { const k = (o.name || "").trim().toLowerCase(); if (seen.has(k)) continue; seen.add(k); out.push(o); }
  return out;
}

const SO_BASE_UNIT = /^(gms?|grams?|kg|kgs|ml|ltr|l|litres?|liters?)$/i;
function soCustomers(): string[] { return Array.from(new Set(PRICES.map((p) => p.customer).filter(Boolean))).sort(); }
function soProducts(customer: string): string[] { const c = customer.trim().toLowerCase(); return Array.from(new Set(PRICES.filter((p) => p.customer.trim().toLowerCase() === c).map((p) => p.name))).sort(); }
function soPriceInfo(customer: string, product: string): { salesUnit: string; baseUnit: string; unitPrice: number | null } {
  const c = customer.trim().toLowerCase(), n = product.trim().toLowerCase();
  const rows = PRICES.filter((p) => p.customer.trim().toLowerCase() === c && p.name.trim().toLowerCase() === n && p.rate != null);
  if (!rows.length) return { salesUnit: "", baseUnit: "", unitPrice: null };
  const sales = rows.filter((r) => !SO_BASE_UNIT.test(r.unit.trim())).sort((a, b) => wefNum(b.wef) - wefNum(a.wef));
  const base = rows.filter((r) => SO_BASE_UNIT.test(r.unit.trim())).sort((a, b) => wefNum(b.wef) - wefNum(a.wef));
  const su = sales[0] || base[0]; const bu = base[0] || sales[0];
  return { salesUnit: su ? su.unit : "", baseUnit: bu ? bu.unit : "", unitPrice: su && su.rate != null ? su.rate : bu && bu.rate != null ? bu.rate : null };
}
function soPackSize(name: string): number | null {
  const m = name.match(/\(([^)]*)\)\s*$/) || name.match(/\(([^)]*)\)/);
  if (!m) return null;
  const parts = m[1].split("/").map((s) => s.trim());
  const num = (s: string) => { const x = s.match(/([\d.]+)/); return x ? parseFloat(x[1]) : null; };
  if (parts.length >= 2) { const a = num(parts[0]), b = num(parts[1]); if (/pcs|pack|piece|pc\b/i.test(parts[1])) return a != null && b != null ? a * b : null; return b; }
  return num(parts[0]);
}

function SalesOrderCreate({ nextDocNo, onClose, onSave }: { nextDocNo: string; onClose: () => void; onSave: (name: string, sheets: SalesOrder["sheets"]) => void }) {
  const [docDate, setDocDate] = useState("");
  const [prefix, setPrefix] = useState("26-27/");
  const [docNo, setDocNo] = useState(nextDocNo);
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<SoLine[]>([soBlankLine()]);
  const [err, setErr] = useState("");
  const customers = useMemo(() => soCustomers(), []);
  const products = useMemo(() => (customer ? soProducts(customer) : []), [customer]);
  const onCustomer = (v: string) => { setCustomer(v); setLines([soBlankLine()]); };
  const onProduct = (i: number, product: string) => {
    const info = soPriceInfo(customer, product);
    const ps = unitConversion(product, info.salesUnit) ?? soPackSize(product);
    setLines((prev) => prev.map((l, j) => {
      if (j !== i) return l;
      const sq = parseFloat(l.salesQty);
      const lv = productLevels(product);
      const l1u = lv && lv.L1 ? String(lv.L1.u) : (info.baseUnit || l.units);
      const nl: SoLine = { ...l, product, salesUnits: info.salesUnit || l.salesUnits, units: l1u };
      if (ps != null && isFinite(sq)) nl.qty = String(Math.round(sq * ps * 100) / 100);
      return nl;
    }));
  };
  const onSalesQty = (i: number, v: string) => {
    setLines((prev) => prev.map((l, j) => {
      if (j !== i) return l;
      const sq = parseFloat(v); const ps = unitConversion(l.product, l.salesUnits) ?? soPackSize(l.product);
      const nl: SoLine = { ...l, salesQty: v };
      if (ps != null && isFinite(sq)) nl.qty = String(Math.round(sq * ps * 100) / 100);
      return nl;
    }));
  };
  const setField = (i: number, key: keyof SoLine, v: string) => setLines((prev) => prev.map((l, j) => (j === i ? { ...l, [key]: v } : l)));
  const addLine = () => setLines((prev) => [...prev, soBlankLine()]);
  const delLine = (i: number) => setLines((prev) => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev));
  const fmtDate = (iso: string) => { if (!iso) return ""; const d = new Date(iso + "T00:00:00"); if (isNaN(d.getTime())) return iso; return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`; };
  const lineCount = lines.filter((l) => l.product.trim()).length;
  function build(): (string | number | null)[][] {
    const dd = fmtDate(docDate);
    const rows = lines.filter((l) => l.product.trim()).map((l) => [dd, prefix.trim(), docNo.trim(), customer.trim(), l.product.trim(), l.salesUnits.trim(), l.salesQty.trim(), l.units.trim(), l.qty.trim(), l.unitPrice.trim(), l.value.trim(), l.tax.trim(), "", ""]);
    return [SO_HEADERS, ...rows];
  }
  function submit() {
    if (!customer.trim()) { setErr("Select a customer."); return; }
    if (!docNo.trim()) { setErr("Enter a Doc No."); return; }
    if (!lineCount) { setErr("Add at least one product."); return; }
    setErr("");
    onSave(("Manual SO " + (prefix.trim() + docNo.trim())).trim(), [{ name: "Sales Order", rows: build() }]);
  }
  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal" style={{ maxWidth: 1160 }}>
        <div className="phead">
          <span className="pbadge" style={{ background: "#0284c7", boxShadow: "0 6px 16px rgba(2,132,199,.35)" }}><Icon n="plus" size={15} /></span>
          <div className="pttl">
            <h2>Create a sales order</h2>
            <div className="sub">Pick a customer, then its products. Sales Units, Units (L1) and Converted Qty fill automatically; Unit Price, Value &amp; Tax are left blank and locked.</div>
          </div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        <div className="pbody">
          <div className="beform">
            <div className="besec">Order details (single document)</div>
            <div className="begrid">
              <label className="befield"><span>Doc Date</span><input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} /></label>
              <label className="befield"><span>Prefix</span><input value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="e.g. 26-27/" /></label>
              <label className="befield"><span>Doc No <small style={{ color: "var(--faint)", fontWeight: 600 }}>(auto · editable)</small></span><input value={docNo} onChange={(e) => setDocNo(e.target.value)} placeholder="e.g. 69" /></label>
              <label className="befield full"><span>Customer Name</span>
                <select value={customer} onChange={(e) => onCustomer(e.target.value)}>
                  <option value="">Select customer…</option>
                  {customers.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
            </div>

            <div className="besec">Products{customer ? "" : " — pick a customer first"}</div>
            <div className="beitems">
              <div className="soih">
                <span>Product Name</span><span>Sales Units</span><span>Sales Qty</span><span>Units</span><span>Converted Qty</span><span>Unit Price</span><span>Value</span><span>Tax</span><span></span>
              </div>
              {lines.map((l, i) => (
                <div className="soir" key={i}>
                  <select value={l.product} onChange={(e) => onProduct(i, e.target.value)} disabled={!customer}>
                    <option value="">{customer ? "Select product…" : "Pick customer first"}</option>
                    {products.map((pn) => <option key={pn} value={pn}>{pn}</option>)}
                  </select>
                  <input value={l.salesUnits} onChange={(e) => setField(i, "salesUnits", e.target.value)} placeholder="Container" />
                  <input value={l.salesQty} onChange={(e) => onSalesQty(i, e.target.value)} inputMode="decimal" placeholder="0" />
                  <input value={l.units} onChange={(e) => setField(i, "units", e.target.value)} placeholder="Gms" />
                  <input value={l.qty} onChange={(e) => setField(i, "qty", e.target.value)} inputMode="decimal" placeholder="0" />
                  <input className="frozen" value={l.unitPrice} readOnly tabIndex={-1} placeholder="—" title="From price chart (locked)" />
                  <input className="frozen" value={l.value} readOnly tabIndex={-1} placeholder="—" title="Sales Qty × Unit Price (locked)" />
                  <input className="frozen" value={l.tax} readOnly tabIndex={-1} placeholder="—" title="Locked" />
                  <button className="bex" title="Remove line" onClick={() => delLine(i)} disabled={lines.length === 1}><Icon n="x" size={13} /></button>
                </div>
              ))}
              <button className="beadd" onClick={addLine} disabled={!customer}><Icon n="plus" size={13} />Add product line</button>
            </div>
          </div>
        </div>
        <div className="pfoot">
          <span className="pstatus ok"><Icon n="file" size={16} />{lineCount} product{lineCount === 1 ? "" : "s"} · Doc {prefix.trim()}{docNo.trim() || "—"}{customer ? " · " + customer : ""}</span>
          {err && <span className="pstatus err" style={{ marginLeft: 8 }}><Icon n="alert" size={16} />{err}</span>}
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ padding: "10px 15px" }} onClick={submit}><Icon n="plus" size={14} />Create sales order</button>
        </div>
      </div>
    </div>
  );
}

function soCol(headers: (string | number | null)[], res: RegExp[]): number {
  for (let i = 0; i < headers.length; i++) {
    const h = String(headers[i] ?? "").toLowerCase().replace(/[_\s]+/g, " ").trim();
    if (res.some((r) => r.test(h))) return i;
  }
  return -1;
}
function analyzeSO(o: SalesOrder) {
  const sheet = o.sheets[0] || { name: "", rows: [] };
  const headers = sheet.rows[0] || [];
  const body = sheet.rows.slice(1).filter((r) => r.some((c) => String(c ?? "").trim() !== ""));
  const cDate = soCol(headers, [/doc ?date/, /^date$/, /order date/]);
  const cDoc = soCol(headers, [/doc ?(no|number|num)/, /document no/]);
  const cCust = soCol(headers, [/customer/, /party/, /consignee/, /buyer/]);
  const cProduct = soCol(headers, [/product/, /item name/, /^item$/]);
  const cStatus = soCol(headers, [/import ?status/, /^status$/]);
  const cMsg = soCol(headers, [/import ?message/, /message/, /remark/, /reason/]);
  const vAt = (r: (string | number | null)[], c: number) => (c >= 0 ? String(r[c] ?? "").trim() : "");
  const uniq = (c: number) => Array.from(new Set(body.map((r) => vAt(r, c)).filter(Boolean)));
  const docs = uniq(cDoc);
  const custs = uniq(cCust);
  const statuses = body.map((r) => vAt(r, cStatus)).filter(Boolean);
  const passN = statuses.filter((s) => /pass|success|imported|ok/i.test(s)).length;
  const dateTxt = cDate >= 0 && body[0] ? vAt(body[0], cDate) : "";
  return { headers, body, cDate, cDoc, cCust, cProduct, cStatus, cMsg, docs, custs, statuses, passN, dateTxt, vAt };
}

function ordersByDoc(a: ReturnType<typeof analyzeSO>) {
  const map = new Map<string, { docNo: string; customer: string; lines: number; statuses: string[] }>();
  a.body.forEach((r) => {
    const doc = a.vAt(r, a.cDoc) || "—";
    const cust = a.vAt(r, a.cCust);
    const st = a.vAt(r, a.cStatus);
    let g = map.get(doc);
    if (!g) { g = { docNo: doc, customer: cust, lines: 0, statuses: [] }; map.set(doc, g); }
    g.lines++; if (!g.customer && cust) g.customer = cust; if (st) g.statuses.push(st);
  });
  return Array.from(map.values()).map((g) => ({ ...g, passN: g.statuses.filter((x) => /pass|success|imported|ok/i.test(x)).length }));
}

function SalesOrderDetail({ order, exported }: { order: SalesOrder; exported: boolean }) {
  const a = analyzeSO(order);
  const docs = ordersByDoc(a);
  return (
    <div className="sodetail-wrap">
      <table className="sodetail">
        <thead><tr><th>Doc No</th><th>Customer Name</th><th>Import Status</th></tr></thead>
        <tbody>
          {docs.map((d, di) => {
            const cls = d.statuses.length === 0 ? "pending" : d.statuses.some((x) => !/pass|success|imported|ok/i.test(x)) ? "fail" : "ok";
            return (
              <tr key={di}>
                <td className="dn">{d.docNo}</td>
                <td>{d.customer || "—"}</td>
                <td>{cls === "ok" ? <span className="pill ok"><Icon n="check" size={11} />Imported</span> : cls === "fail" ? <span className="pill err"><Icon n="alert" size={11} />Failed</span> : exported ? <span className="pill mut"><Icon n="upload" size={11} />Awaiting import</span> : <span className="pill mut">Not exported</span>}</td>
              </tr>
            );
          })}
          {!docs.length && <tr><td colSpan={3} className="pmmore" style={{ textAlign: "center" }}>No documents in this order.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function SalesPage({ orders, onUpload, supaOk, exportedIds, onExport }: { orders: SalesOrder[]; onUpload: () => void; supaOk: boolean; exportedIds: Set<string>; onExport: (o: SalesOrder) => void }) {
  const [viewId, setViewId] = useState<string | null>(null);
  const [statusId, setStatusId] = useState<string | null>(null);
  const fmtDate = (t: number) => { try { return new Date(t).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }); } catch { return ""; } };
  if (orders.length === 0) {
    return (
      <div className="content salespage">
        <div className="sonone big">
          <Icon n="file" size={44} />
          <span>No sales orders yet</span>
          <small>Upload a sales order Excel or CSV. Each file appears here as a row you can View or run a Status check on, and it&rsquo;s saved to your database{supaOk ? "" : " (running on local storage until Supabase is connected)"}.</small>
          <button className="btn btn-print" style={{ padding: "11px 18px", marginTop: 4 }} onClick={onUpload}><Icon n="upload" size={15} />Upload Sales Order</button>
        </div>
      </div>
    );
  }
  const viewOrder = orders.find((o) => o.id === viewId) || null;
  const statusOrder = orders.find((o) => o.id === statusId) || null;
  return (
    <div className="content salespage">
      <div className="panel">
        <div className="panelbar">
          <h2>Sales Orders</h2>
          <div className="ghost" style={{ marginLeft: "auto", cursor: "default" }}>{orders.length} order file{orders.length === 1 ? "" : "s"}{supaOk ? " · saved to database" : ""}</div>
        </div>
        <div className="thead">
          <span className="c-date">Date</span>
          <span className="c-v">Sales order</span>
          <span className="c-inv">Doc No</span>
          <span className="c-items">Line items</span>
          <span className="c-verify">Import status</span>
          <span className="c-act">Actions</span>
        </div>
        <div id="list">
          {orders.map((o, oi) => {
            const a = analyzeSO(o);
            const cust = a.custs.length <= 1 ? (a.custs[0] || `${a.body.length} rows`) : `${a.custs.length} customers`;
            const docTxt = a.docs.length === 1 ? a.docs[0] : a.docs.length === 0 ? "—" : `${a.docs.length} docs`;
            const dgArr = ordersByDoc(a);
            const dgOk = dgArr.filter((d) => d.statuses.length && !d.statuses.some((x) => !/pass|success|imported|ok/i.test(x))).length;
            const dgAny = dgArr.some((d) => d.statuses.length);
            const prodNames = Array.from(new Set(a.body.map((r) => a.vAt(r, a.cProduct)).filter(Boolean)));
            const unmatched = prodNames.filter((pn) => !inPriceChart(pn)).length;
            return (
              <div key={o.id} className="soblock">
                <div className="row" style={{ cursor: "default" }}>
                <span className="c-date">{a.dateTxt || fmtDate(o.at)}</span>
                <span className="c-v">
                  <span className="mono" style={{ background: MC[oi % MC.length] }}>{initials(a.custs[0] || o.name)}</span>
                  <span className="vmeta">
                    <span className="vname">{o.name}</span>
                    <span className="vsub">{cust}</span>
                    {unmatched > 0 && <span className="sowarn"><Icon n="alert" size={11} />{unmatched} product{unmatched === 1 ? "" : "s"} not in price chart</span>}
                  </span>
                </span>
                <span className="c-inv">{docTxt}</span>
                <span className="c-items"><span className="itcount">{a.body.length}</span></span>
                <span className="c-verify">
                  {!dgAny
                    ? (exportedIds.has(o.id) ? <span className="pill mut"><Icon n="upload" size={12} />Awaiting import</span> : <span className="pill mut">Not exported</span>)
                    : dgOk === dgArr.length
                      ? <span className="pill ok"><Icon n="check" size={12} />Imported {dgOk}/{dgArr.length}</span>
                      : <span className="pill err"><Icon n="alert" size={12} />{dgOk}/{dgArr.length} imported</span>}
                </span>
                <span className="c-act">
                  <button className="btn btn-primary" title="Create the Excel and export this order to PACT" onClick={() => onExport(o)}><Icon n="upload" size={14} />Export to PACT</button>
                  <button className="btn btn-ghost" title="Download this order as Excel (FSALES format)" onClick={() => downloadOrderXlsx(o)}><Icon n="download" size={14} />Excel</button>
                  <button className="btn btn-ghost" onClick={() => setViewId(o.id)}><Icon n="eye" size={14} />View</button>
                  <button className={"btn " + (exportedIds.has(o.id) ? "btn-primary" : "btn-ghost")} disabled={!exportedIds.has(o.id)} title={exportedIds.has(o.id) ? "Check PACT import status" : "Export to PACT first to enable"} onClick={() => { if (exportedIds.has(o.id)) setStatusId(o.id); }}><Icon n="checkCircle" size={14} />Status check</button>
                </span>
                </div>
                <SalesOrderDetail order={o} exported={exportedIds.has(o.id)} />
              </div>
            );
          })}
        </div>
      </div>
      {viewOrder && <SalesOrderView order={viewOrder} onClose={() => setViewId(null)} />}
      {statusOrder && <SalesOrderStatus order={statusOrder} onClose={() => setStatusId(null)} />}
    </div>
  );
}

function SalesOrderView({ order, onClose }: { order: SalesOrder; onClose: () => void }) {
  const [si, setSi] = useState(0);
  const sheet = order.sheets[si] || order.sheets[0] || { name: "", rows: [] };
  const headers = sheet.rows[0] || [];
  const body = sheet.rows.slice(1);
  const cols = Math.max(headers.length, ...body.map((r) => r.length), 1);
  const idx = Array.from({ length: cols }, (_, i) => i);
  const prodCol = soCol(headers, [/product/, /item name/, /^item$/]);
  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal" style={{ maxWidth: 1200 }}>
        <div className="phead">
          <span className="pbadge" style={{ background: "#16a34a", boxShadow: "0 6px 16px rgba(22,163,74,.35)" }}><Icon n="file" size={15} /></span>
          <div className="pttl"><h2>{order.name}</h2><div className="sub">{body.length} row{body.length === 1 ? "" : "s"} · {headers.length} column{headers.length === 1 ? "" : "s"}</div></div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        {order.sheets.length > 1 && (
          <div className="sotabs" style={{ padding: "10px 20px 0" }}>
            {order.sheets.map((sh, i) => <button key={i} className={"tab" + (i === si ? " active" : "")} onClick={() => setSi(i)}>{sh.name || `Sheet ${i + 1}`}</button>)}
          </div>
        )}
        <div className="pbody">
          <div className="sowrap full">
            <table className="lbltbl sotbl">
              <thead><tr><th className="sonum">#</th>{idx.map((c) => <th key={c}>{String(headers[c] ?? "")}</th>)}</tr></thead>
              <tbody>{body.map((r, ri) => <tr key={ri}><td className="sonum">{ri + 1}</td>{idx.map((c) => { const v = String(r[c] ?? ""); const bad = c === prodCol && v.trim() !== "" && !inPriceChart(v); return <td key={c} className={bad ? "nomatch" : ""} title={bad ? "Not found in price chart" : undefined}>{v}</td>; })}</tr>)}</tbody>
            </table>
            {!body.length && <div className="pmmore">No data rows found in this sheet.</div>}
          </div>
        </div>
        <div className="pfoot"><button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

function SalesOrderStatus({ order, onClose }: { order: SalesOrder; onClose: () => void }) {
  const a = analyzeSO(order);
  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal" style={{ maxWidth: 960 }}>
        <div className="phead">
          <span className="pbadge" style={{ background: "#0284c7", boxShadow: "0 6px 16px rgba(2,132,199,.35)" }}><Icon n="checkCircle" size={15} /></span>
          <div className="pttl"><h2>Import status — {order.name}</h2><div className="sub">{a.passN}/{a.statuses.length || a.body.length} line{(a.statuses.length || a.body.length) === 1 ? "" : "s"} passed{a.docs.length ? (a.docs.length === 1 ? ` · Doc ${a.docs[0]}` : ` · ${a.docs.length} docs`) : ""}</div></div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        <div className="pbody">
          <div className="sowrap full">
            <table className="lbltbl sotbl">
              <thead><tr><th className="sonum">#</th><th>Doc No</th><th>Customer</th><th>Product</th><th>Import status</th><th>Message</th></tr></thead>
              <tbody>
                {a.body.map((r, ri) => {
                  const st = a.vAt(r, a.cStatus);
                  const ok = /pass|success|imported|ok/i.test(st);
                  return (
                    <tr key={ri}>
                      <td className="sonum">{ri + 1}</td>
                      <td>{a.vAt(r, a.cDoc) || "—"}</td>
                      <td>{a.vAt(r, a.cCust) || "—"}</td>
                      <td>{a.vAt(r, a.cProduct) || "—"}</td>
                      <td>{st ? <span className={"pill " + (ok ? "ok" : "err")}>{ok ? <Icon n="check" size={12} /> : <Icon n="alert" size={12} />}{st}</span> : <span className="pill mut">Pending</span>}</td>
                      <td>{a.vAt(r, a.cMsg) || "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!a.body.length && <div className="pmmore">No data rows found.</div>}
          </div>
        </div>
        <div className="pfoot">
          <span className="pstatus ok"><Icon n="file" size={16} />Status read from the uploaded file</span>
          <button className="btn btn-primary" disabled title="Live PACT import check will be wired next"><Icon n="download" size={14} />Re-check from PACT</button>
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

type DraftItem = { src?: Item; name: string; hsn: string; qty: string; uom: string; price: string; rate: string; mfg: string; exp?: string; mfgMonth?: boolean; expMonth?: boolean; datesRead?: boolean; mfgAsk?: string; expAsk?: string; batches?: Item["batches"]; net?: string; match?: LineMatch; pactCode?: string; pactUnit?: string; count?: string };
// The PACT unit and quantity of a scanned line: the unit picked by hand, else worked out from the pack sizes.
// The unit to count in when the bill gives only a weight: the one picked, else the product's single piece.
function countUnit(it: { name?: string; uom: string; pactUnit?: string }, prod: { levels: LevelMap }) {
  const unit = it.pactUnit || prod.levels.L1?.u || "";
  if (!it.pactUnit && /^(gm|gram|g|kg|ml|l|ltr)s?$/i.test(unit) && !/^(gm|gram|g|kg|ml|l|ltr)s?\.?$/i.test(it.uom.trim())) return ""; // pieces of unknown size: pick the pack first, nobody counts grams
  return needsCount(prod, it.uom, unit, it.name) ? unit : "";
}
function draftPack(it: { name?: string; qty: string; uom: string; pactUnit?: string; count?: string }, prod: { levels: LevelMap }) {
  const qty = parseFlexNum(it.qty), counted = countUnit(it, prod);
  if (counted) return parseFlexNum(it.count) > 0 ? { unit: counted, qty: parseFlexNum(it.count) } : null;
  if (!it.pactUnit) return pactPack(prod, qty, it.uom, it.name);
  return { unit: it.pactUnit, qty: qty * (lineFactor(prod, { name: it.name, qty, uom: it.uom }, it.pactUnit) ?? 1) };
}
const sizeText = (n: number, base: string) => { const b = canonUnit(base); return n >= 1000 && (b === "gm" || b === "ml") ? `${fmtQty(n / 1000)} ${b === "gm" ? "Kg" : "Ltr"}` : `${fmtQty(n)} ${base}`; };
type DraftCharge = { label: string; amount: string; rate?: string };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NUM: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

function parseFlexNum(v: unknown): number {
  if (typeof v === "number") return isFinite(v) ? v : 0;
  const s = String(v ?? "").replace(/\(\s*-\s*\)/g, "-").replace(/[₹,\s%]/g, "").replace(/^rs\.?/i, "");
  const n = parseFloat(s);
  return isFinite(n) ? n : 0;
}

function parseFlexDate(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  const exp = (y: string) => (y.length === 4 ? y : String(parseInt(y, 10) < 70 ? 2000 + parseInt(y, 10) : 1900 + parseInt(y, 10)));
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) return `${exp(m[3])}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[\s/-]+([A-Za-z]{3,9})[\s,/-]+(\d{2,4})$/);
  if (m && MONTH_NUM[m[2].slice(0, 3).toLowerCase()]) return `${exp(m[3])}-${MONTH_NUM[m[2].slice(0, 3).toLowerCase()]}-${m[1].padStart(2, "0")}`;
  return "";
}

// The uploaded or emailed file itself, above the fields read from it. Shown from the browser's own copy, so it is there while the bill is still being read.
// A file for /api/extract-bill, with large photos made smaller.
async function fileToPayload(file: File): Promise<{ fileBase64: string; mimeType: string }> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ""));
    fr.onerror = () => reject(fr.error || new Error("read_failed"));
    fr.readAsDataURL(file);
  });
  if (!file.type.startsWith("image/") || file.size < 1_800_000) {
    return { fileBase64: rawUrl, mimeType: file.type || "image/jpeg" };
  }
  // Shrink large phone photos client-side so base64 stays well below the API body limit.
  return await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 2000;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      const ctx = c.getContext("2d");
      if (!ctx) { resolve({ fileBase64: rawUrl, mimeType: file.type }); return; }
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve({ fileBase64: c.toDataURL("image/jpeg", 0.85), mimeType: "image/jpeg" });
    };
    img.onerror = () => resolve({ fileBase64: rawUrl, mimeType: file.type });
    img.src = rawUrl;
  });
}

function BillPreview({ file, page, startOpen }: { file: File; page: number; startOpen?: boolean }) {
  // Beside the form there is room to show the bill at once; on a small screen it waits for a click.
  const [view, setView] = useState<"closed" | "open" | "max">(() => (startOpen || window.innerWidth >= 1100 ? "open" : "closed"));
  const max = view === "max";
  const [zoom, setZoom] = useState(false);
  const [turn, setTurn] = useState(0);
  const [url, setUrl] = useState("");
  const [broken, setBroken] = useState(false);
  const pdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  useEffect(() => { setTurn(0); setZoom(false); }, [file]);
  useEffect(() => {
    if (!max) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setView("open"); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [max]);
  useEffect(() => {
    let on = true, made = "";
    const show = (b: Blob) => { if (on) { made = URL.createObjectURL(b); setBroken(false); setUrl(made); } };
    if (pdf || !turn) show(pdf && file.type !== "application/pdf" ? new Blob([file], { type: "application/pdf" }) : file);
    else (async () => {
      const im = await createImageBitmap(file), c = document.createElement("canvas"), side = turn % 180 !== 0;
      c.width = side ? im.height : im.width; c.height = side ? im.width : im.height;
      const x = c.getContext("2d");
      if (!x) return;
      x.translate(c.width / 2, c.height / 2); x.rotate((turn * Math.PI) / 180); x.drawImage(im, -im.width / 2, -im.height / 2);
      im.close();
      c.toBlob((b) => { if (b) show(b); }, "image/jpeg", 0.9);
    })().catch(() => { if (on) setBroken(true); });
    return () => { on = false; if (made) URL.revokeObjectURL(made); };
  }, [file, turn, pdf]);
  const src = url && pdf ? url + "#page=" + page + "&view=FitH&navpanes=0" : url;
  const box = (
    <div className={"bepv" + (max ? " max" : "") + (view === "closed" ? " closed" : "")}>
      <div className="bepv-h">
        <Icon n={pdf ? "file" : "image"} size={15} /><span className="bepv-n">{file.name}</span>
        {view !== "closed" && !pdf && <button type="button" className="beadd" onClick={() => setTurn((d) => (d + 90) % 360)}><Icon n="refresh" size={13} />Turn</button>}
        {!max && <button type="button" className="beadd" onClick={() => setView(view === "closed" ? "open" : "closed")}><Icon n="eye" size={14} />{view === "closed" ? "Preview" : "Hide preview"}</button>}
        <button type="button" className="beadd bepv-x" title={max ? "Minimise" : "Maximise"} aria-label={max ? "Minimise preview" : "Maximise preview"} onClick={() => setView(max ? "open" : "max")}><Icon n={max ? "minimize" : "maximize"} size={16} /></button>
      </div>
      {view !== "closed" && src && (broken
        ? <div className="mailbox-e">This file can&rsquo;t be shown here.</div>
        : pdf
          ? <iframe key={src} className="bepv-f" src={src} title={"Preview of " + file.name} />
          /* eslint-disable-next-line @next/next/no-img-element */
          : <div className={"bepv-f" + (zoom ? " zoom" : "")}><img src={src} alt={"Preview of " + file.name} title={zoom ? "Click to see the whole photo" : "Click to zoom in"} onClick={() => setZoom(!zoom)} onError={() => setBroken(true)} /></div>)}
    </div>
  );
  // The popup behind it scrolls and blurs, which would trap a full-screen box inside it.
  return max ? createPortal(box, document.body) : box;
}

type InDashboard = { id: number; vendor: string; vendorGst?: string; invoice: string; dateFull?: string; note?: string; open: boolean };
const inDashboardList = (bills: Bill[]): InDashboard[] => bills.filter((x) => !x.voided || x.items.some((it) => it.uploaded)).map((x) => ({ id: x.id, vendor: x.vendor, vendorGst: x.vendorGst, invoice: x.invoice, dateFull: x.dateFull, note: x.note, open: !x.voided && !x.items.some((it) => it.uploaded) }));
/** Bill details may be corrected until something of the bill is in PACT. */
const canEdit = (b: Bill) => !b.voided && !b.items.some((it) => it.uploaded);
const isoDay = (full: string) => { const m = /^(\d{2})-(\w{3})-(\d{4})$/.exec(full || ""); return m && MONTH_NUM[m[2].toLowerCase()] ? `${m[3]}-${MONTH_NUM[m[2].toLowerCase()]}-${m[1]}` : ""; };
const draftOf = (it: Item): DraftItem => ({ src: it, name: it.name, hsn: it.hsn || "", qty: String(it.qty), uom: it.uom, price: it.price == null ? "" : String(it.price), net: it.price == null ? String(it.net) : undefined, rate: String(parseFlexNum(it.taxRate)), mfg: it.mfg || "", exp: it.exp, mfgMonth: it.mfgMonth, expMonth: it.expMonth, datesRead: it.datesRead, mfgAsk: it.mfgAsk, expAsk: it.expAsk, batches: it.batches });
/** An edited line keeps what was chosen for it (PACT product, pack, dates) as long as that still fits. */
function keepChoices(now: Item, was: Item): Item {
  const x: Item = { ...was, ...now };
  const pick = () => { x.review = was.review || !!was.pactCode || !!was.pactProduct || undefined; x.pactCode = x.pactProduct = x.autoPick = x.confirmed = x.skip = undefined; };
  const other = now.name !== was.name;
  if (other) pick();
  if (other || now.uom !== was.uom) x.pactUnit = undefined;
  if (other || now.uom !== was.uom || now.qty !== was.qty) { x.pactQty = x.qtyManual = x.qtyWas = x.qtyOk = undefined; x.batches = x.batches?.map((k) => ({ ...k, qty: undefined })); }
  if (now.net !== was.net) x.qtyOk = undefined;
  x.mfgAsk = now.mfgAsk;   // answered in the form: not asked again
  if (now.mfg !== was.mfg) { x.mfg = now.mfg; x.datesFrom = undefined; if (x.exp && x.mfg && x.exp <= x.mfg) x.exp = x.expMonth = undefined; }
  return x;
}
/** The tick for a bill's copy in Google Drive: ticked = it is there; ticking it saves it there now. */
function DriveTick({ b, save, small }: { small?: boolean; b: Bill; save: (b: Bill) => Promise<string> }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const url = b.items[0]?.driveUrl, test = b.items[0]?.driveTest;
  const go = async () => { setErr(""); setBusy(true); setErr(await save(b)); setBusy(false); };
  if (small) return ( // in the list
    <label onClick={(e) => e.stopPropagation()} title={err || (url ? "A copy of this bill is in Google Drive" + (test ? ", in the test folder" : "") : "Tick to save this bill in Google Drive")}
      style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, fontWeight: 600, whiteSpace: "nowrap", color: url ? "#067647" : busy ? "#667085" : "#b42318", cursor: url || busy ? "default" : "pointer" }}>
      <input type="checkbox" checked={!!url || busy} disabled={busy} readOnly={!!url} onChange={() => { if (!url) go(); }} style={{ accentColor: "#067647", margin: 0, ...(url || busy ? {} : { outline: "1.5px solid #d92d20", outlineOffset: -1, borderRadius: 2 }) }} />{busy ? "Saving…" : url ? "Drive" : err ? "Not saved" : "Not in Drive"}
    </label>
  );
  return (
    <div className="v">
      <label style={{ display: "inline-flex", alignItems: "center", gap: 7, cursor: url || busy || !b.scanUrl ? "default" : "pointer" }}>
        <input type="checkbox" checked={!!url || busy} disabled={!!url || busy || !b.scanUrl} onChange={go} />
        {busy ? "Saving…" : url ? <>{/^https:/.test(url) ? <a href={url} target="_blank" rel="noreferrer">Saved</a> : "Saved"}{test ? <> (test folder) <button className="mini" onClick={go} title="After test mode is switched off, this puts the bill in the real folder">Save again</button></> : ""}</> : b.scanUrl ? "Tick to save it there" : "No photo or PDF"}
      </label>
      {err && <div className="pfrom" style={{ color: "#b42318" }}>{err}</div>}
    </div>
  );
}
// Owner 2026-12-24 ("Add bill takes too much time"): these windows keep their own state, so opening or closing one does
// not draw the bill list (130+ rows) again. The list is drawn behind the form a moment after it opens (owner
// 2026-12-25: "show the bills"), so the form itself still opens at once.
function AddBillFlow({ opener, bills, onAttach, onOpen, onInbox, onSave, onSaveLibrary, onOpenBill }: { onSaveLibrary: (b: Bill) => Promise<string>; onOpenBill: (id: number) => void; opener: React.MutableRefObject<(m: "choose" | "upload" | "add") => void>; bills: Bill[]; onAttach: (b: InDashboard, url: string) => Promise<string>; onOpen: () => void; onInbox: () => void; onSave: (b: Bill, openPact?: boolean) => void }) {
  const [choice, setChoice] = useState(false);
  const [mode, setMode] = useState<false | "upload" | "add">(false);
  const changed = useRef(false);
  useEffect(() => { opener.current = (m) => { changed.current = false; if (m === "choose") setChoice(true); else setMode(m); }; }, [opener]);
  const close = () => { setMode(false); if (changed.current) onInbox(); };
  const showList = useRef(onOpen); showList.current = onOpen;
  useEffect(() => { if (!mode) return; const t = setTimeout(() => showList.current(), 250); return () => clearTimeout(t); }, [mode]);
  return (
    <>
      {choice && (
        <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) setChoice(false); }}>
          <div className="pmodal" style={{ maxWidth: 560 }}>
            <div className="phead">
              <span className="pbadge"><Icon n="plus" size={15} /></span>
              <div className="pttl"><h2>Add bill</h2><span className="sub">How do you want to enter it?</span></div>
              <button className="mclose" onClick={() => setChoice(false)}><Icon n="x" size={16} /></button>
            </div>
            <div className="pbody" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, padding: 20 }}>
              <button className="sicard" onClick={() => { setChoice(false); setMode("upload"); }}>
                <span className="sicard-ic"><Icon n="upload" size={22} /></span><b>Photo of the bill</b><span>Upload a photo or PDF. The items are read from it.</span>
              </button>
              <button className="sicard" onClick={() => { setChoice(false); setMode("add"); }}>
                <span className="sicard-ic"><Icon n="file" size={22} /></span><b>Add manually</b><span>Type the party, products, quantity and dates.</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {mode && <BillEntry startMode={mode === "add" ? "add" : "pdf"} nextId={(bills.reduce((m, b) => Math.max(m, b.id), 0) || 0) + 1}
        onAttach={(b, url) => { changed.current = true; return onAttach(b, url); }}
        existing={inDashboardList(bills)}
        onSaveLibrary={async (b) => { const problem = await onSaveLibrary(b); if (!problem) changed.current = true; return problem; }} library={bills} onOpenBill={(id) => { setMode(false); onOpenBill(id); }} onClose={close}
        onSave={(nb, openPact, keepOpen) => { changed.current = true; onSave(nb, openPact); if (!keepOpen) close(); }} />}
    </>
  );
}

function BillEntry({ edit, onEdit, nextId, onClose, onSave, onAttach, existing = [], library = [], onOpenBill, onSaveLibrary, startMode = "pdf" }: { onSaveLibrary?: (b: Bill) => Promise<string>; library?: Bill[]; onOpenBill?: (id: number) => void; edit?: Bill; onEdit?: (b: Bill) => Promise<string>; onAttach: (b: InDashboard, url: string) => Promise<string>; startMode?: "pdf" | "add"; nextId: number; onClose: () => void; onSave: (b: Bill, openPact?: boolean, keepOpen?: boolean) => void; existing?: InDashboard[] }) {
  const [vendor, setVendor] = useState(edit?.vendor || "");
  const [vendorGst, setVendorGst] = useState(edit?.vendorGst || "");
  const [invoice, setInvoice] = useState(edit?.invoice || "");
  const [dateStr, setDateStr] = useState(edit ? isoDay(edit.dateFull) : "");
  const [buyer, setBuyer] = useState(edit ? edit.buyer : BUYER_NAME);
  const [buyerGst, setBuyerGst] = useState(edit ? edit.buyerGst : BUYER_GST);
  const [roundOff, setRoundOff] = useState(String(edit?.roundOff ?? 0));
  const [note, setNote] = useState(edit?.note || "");
  const [items, setItems] = useState<DraftItem[]>(edit?.items.length ? edit.items.map(draftOf) : [{ name: "", hsn: "", qty: "1", uom: "Nos", price: "", rate: "5", mfg: "" }]);
  const [charges, setCharges] = useState<DraftCharge[]>((edit?.otherCharges || []).map((c) => ({ label: c.label, amount: String(c.amount), rate: c.gst && c.amount ? String(+(c.gst / c.amount * 100).toFixed(4)) : "0" })));
  const [printedTotals, setPrintedTotals] = useState<{ taxable: number | null; gstTotal: number | null; grandTotal: number | null } | null>(() => {
    // a saved total its own lines do not add up to: say so, as when the bill was first read
    if (!edit) return null;
    const sum = edit.items.reduce((t, it) => t + it.gross, 0) + (edit.otherCharges || []).reduce((t, c) => t + c.amount + (c.gst || 0), 0) + edit.roundOff;
    return Math.abs(sum - edit.grandTotal) > 1 ? { taxable: null, gstTotal: null, grandTotal: edit.grandTotal } : null;
  });
  const locked = !!edit && !canEdit(edit);   // posted or voided: shown as saved, nothing can be changed (opened from the Online Bill Library)
  const [err, setErr] = useState("");
  const [mode, setMode] = useState<"pdf" | "manual" | "add" | "library">(edit ? "manual" : startMode);
  const [scanUrl, setScanUrl] = useState(edit?.scanUrl || "");
  const [scanName, setScanName] = useState("");
  const [scanFile, setScanFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => { // Edit: the bill's photo beside the form
    const u = edit?.scanUrl;
    if (!u) return;
    let on = true;
    fetch(u.split("#")[0]).then((r) => (r.ok ? r.blob() : null)).then((f) => { if (on && f) setScanFile(new File([f], u.split("#")[0].split("/").pop() || "bill", { type: f.type })); }).catch(() => {});
    return () => { on = false; };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  // The file in Google Drive this bill was picked from (Online Bill Library): it is not saved there a second time.
  const [fromDrive, setFromDrive] = useState("");
  const [fromLibrary, setFromLibrary] = useState(false);
  // Stamps on the uploaded photo, checked as soon as the bill is read (the result is reused by the inbox).
  const [scanStamp, setScanStamp] = useState<(StampCheck & { url: string }) | null>(null);
  const [attaching, setAttaching] = useState(false);
  useEffect(() => {
    if (busy || !scanUrl) return;
    let on = true;
    fetchStamp(scanUrl).then((x) => { if (on) setScanStamp({ ...x, url: scanUrl }); });
    return () => { on = false; };
  }, [busy, scanUrl]);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // One PDF often holds several bills, one per page: the form reads and adds them page by page.
  const [scanRead, setScanRead] = useState(false);
  const [scanBody, setScanBody] = useState<Record<string, string> | null>(null);
  const [scanPage, setScanPage] = useState(() => Number(/#page=(\d+)/.exec(edit?.scanUrl || "")?.[1]) || 1);
  const [scanPages, setScanPages] = useState(1);
  const [addedPages, setAddedPages] = useState<number[]>([]);
  // PACT vouchers that already hold this invoice (from the purchase history)
  const [posted, setPosted] = useState<{ docNo: string; date: string }[]>([]);
  const [postedSame, setPostedSame] = useState(false); // found by products and quantities, not by invoice number
  const pactByLabel = useMemo(() => new Map(CATALOG.filter((p) => p.code && !isInactive(p) && Object.keys(p.levels).length).map((p) => [`${p.name} [${p.code}]`, p])), [catalogVersion()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pactLabels = useMemo(() => Array.from(pactByLabel.keys()), [pactByLabel]);

  async function onScan(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) await handleScan(file);
    if (fileRef.current) fileRef.current.value = "";
  }
  // lib: a bill picked from the library. Its scan in the dashboard is used again; a file only in Drive is kept once, under its Drive id.
  async function handleScan(file: File, lib?: LibEntry) {
    setFromDrive(lib?.fileId && !lib.test ? lib.fileId : ""); setFromLibrary(!!lib);
    setErr(""); setBusy(true); setScanName(file.name); setScanFile(file);
    if (scanRead) { applyExtract({}); setScanRead(false); } // the previous file's bill must not stay on screen
    setScanUrl(""); setScanBody(null); setScanPage(1); setScanPages(1); setAddedPages([]);
    try {
      let extractBody: Record<string, string> | null = null;
      let storageNote = "";
      if (lib?.scanUrl && !lib.scanUrl.includes("#")) {
        setScanUrl(lib.scanUrl);
        extractBody = { fileUrl: lib.scanUrl };
      } else if (supabase) {
        const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
        const path = lib?.fileId ? `bills/drive_${lib.fileId}.${lib.ext.toLowerCase()}` : `bills/${Date.now()}_${safe}`;
        const up = await supabase.storage.from("scans").upload(path, file, { upsert: true, contentType: file.type || undefined });
        if (up.error) {
          storageNote = "Scan wasn't saved to Supabase (" + up.error.message + "), ";
        } else {
          const url = supabase.storage.from("scans").getPublicUrl(path).data.publicUrl;
          setScanUrl(url);
          extractBody = { fileUrl: url };
        }
      } else {
        storageNote = "Supabase isn't connected so the scan won't be saved to storage, ";
      }
      if (!extractBody) extractBody = await fileToPayload(file);
      setScanBody(extractBody);
      await readScan(extractBody, 1, storageNote);
    } catch (e2) {
      setErr("Upload failed: " + String(e2).slice(0, 140));
    } finally {
      setBusy(false);
    }
  }
  async function readScan(extractBody: Record<string, string>, page: number, storageNote = "") {
    setErr(""); setBusy(true); setScanPage(page);
    if (scanRead) applyExtract({}); // never leave the previous bill's details on this page
    setScanRead(false);
    try {
      const r = await fetch("/api/extract-bill", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...extractBody, page }) });
      const j = await r.json().catch(() => null);
      if (j?.pages > 1) {
        setScanPages(j.pages);
        if (extractBody.fileUrl) setScanUrl(extractBody.fileUrl + "#page=" + page);
      }
      if (!j || !j.ok) {
        const outOfCredit = j?.reason === "vision_error" && /402|429|quota|credit|RESOURCE_EXHAUSTED|prepayment/i.test(String(j?.detail || ""));
        const detail = j?.detail ? " (" + String(j.detail).slice(0, 160) + ")" : "";
        setErr(j?.reason === "not_configured"
          ? storageNote + "AI reading isn't set up yet (add DEEPSEEK_API_KEY in .env.local). Fill the fields below and Add."
          : outOfCredit
            ? storageNote + "AI reading is out of credit. Top up the DeepSeek account (platform.deepseek.com) to auto-fill from photos. Fill the fields below and Add."
            : storageNote + "Couldn't read the scan automatically" + detail + ". Fill the fields below and Add.");
        setBusy(false); return;
      }
      applyExtract(j.bill, j.history);
      setScanRead(true);
      const doubts: string[] = Array.isArray(j.warnings) ? j.warnings : [];
      if (doubts.length) setErr("Check against the paper bill: " + doubts.join("; ") + "." + (storageNote ? " " + storageNote + "but the details were extracted." : ""));
      else if (storageNote) setErr(storageNote + "but the bill details were extracted — review and Add.");
    } catch (e2) {
      setErr("Couldn't read the scan: " + String(e2).slice(0, 140));
    } finally {
      setBusy(false);
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function applyExtract(x: any, history?: BillHistory | null) {
    if (!x) return;
    setPosted(history?.posted || []); setPostedSame(!!history?.sameLines);
    // Reset fields from any previous scan so stale values never leak across bills.
    setVendor(""); setVendorGst(""); setInvoice(""); setDateStr("");
    setBuyer(BUYER_NAME); setBuyerGst(BUYER_GST);
    setRoundOff("0"); setCharges([]); setNote(""); setPrintedTotals(null);

    // Prefer the PACT supplier master: a GSTIN match (or close name match) gives the exact, correctly spelled name.
    const sup = matchSupplier(String(x.vendorGst || ""), String(x.vendor || "")).supplier;
    if (sup) {
      setVendor(PRINTED_NAME_BY_GST[normGstKey(sup.gstin)] || sup.name);
      setVendorGst(vendorGstin(String(x.vendorGst || ""), sup.gstin));
    } else {
      if (x.vendor) setVendor(String(x.vendor));
      if (x.vendorGst) setVendorGst(String(x.vendorGst));
    }
    if (x.invoice) setInvoice(String(x.invoice));
    const parsedDate = parseFlexDate(x.invoiceDate);
    if (parsedDate) setDateStr(parsedDate);
    if (x.buyer) setBuyer(String(x.buyer));
    if (x.buyerGst) setBuyerGst(String(x.buyerGst));
    if (x.roundOff != null && x.roundOff !== "") setRoundOff(String(parseFlexNum(x.roundOff)));
    if (x.note) setNote(String(x.note));
    if (x.taxable != null || x.gstTotal != null || x.grandTotal != null) {
      setPrintedTotals({
        taxable: x.taxable != null && x.taxable !== "" ? parseFlexNum(x.taxable) : null,
        gstTotal: x.gstTotal != null && x.gstTotal !== "" ? parseFlexNum(x.gstTotal) : null,
        grandTotal: x.grandTotal != null && x.grandTotal !== "" ? parseFlexNum(x.grandTotal) : null,
      });
    }
    if (Array.isArray(x.items) && x.items.length) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      setItems(x.items.map((it: any, i: number) => ({
        match: history?.items?.[i],
        pactCode: history?.items?.[i]?.code,
        pactUnit: history?.items?.[i]?.pack,
        name: String(it.name ?? ""),
        hsn: String(it.hsn || history?.items?.[i]?.hsn || ""), // the bill's own HSN wins; history fills a blank
        qty: String(it.qty ?? 1),
        uom: String(history?.items?.[i]?.unit || (it.uom ?? "Nos")),
        price: it.price == null || it.price === "" ? "" : String(parseFlexNum(it.price)),
        rate: it.rate == null || it.rate === "" ? String(history?.items?.[i]?.gst ?? "") : String(parseFlexNum(it.rate)),
        mfg: parseFlexDate(it.mfg),
        exp: parseFlexDate(it.exp) || undefined,
        mfgMonth: it.mfgMonth || undefined, expMonth: it.expMonth || undefined, datesRead: true, mfgAsk: it.mfgAsk || undefined, expAsk: it.expAsk || undefined, batches: it.batches,
        net: it.net == null || it.net === "" ? undefined : String(parseFlexNum(it.net)),
      })));
    } else {
      setItems([{ name: "", hsn: "", qty: "1", uom: "Nos", price: "", rate: "", mfg: "" }]);
    }
    if (Array.isArray(x.otherCharges) && x.otherCharges.length) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const list = x.otherCharges.map((c: any) => ({ label: String(c.label ?? ""), amount: String(parseFlexNum(c.amount)) }));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const lines = (x.items || []).reduce((s: number, it: any, i: number) => {
        const net = it.price == null || it.price === "" ? parseFlexNum(it.net) : parseFlexNum(it.qty ?? 1) * parseFlexNum(it.price);
        return s + net * (1 + (it.rate == null || it.rate === "" ? history?.items?.[i]?.gst || 0 : parseFlexNum(it.rate)) / 100);
      }, 0);
      const extra = list.reduce((s: number, c: DraftCharge) => s + parseFlexNum(c.amount), 0);
      const rate = x.grandTotal == null || x.grandTotal === "" ? 0 : chargeGstRate(extra, parseFlexNum(x.grandTotal) - lines - extra - parseFlexNum(x.roundOff));
      setCharges(list.map((c: DraftCharge) => ({ ...c, rate: String(rate) })));
    }
  }

  const num = (v: string) => parseFlexNum(v);
  const line = (it: DraftItem) => {
    const o = it.src; // an untouched line keeps the amounts read from the bill
    if (o && num(it.qty) === o.qty && it.price === (o.price == null ? "" : String(o.price)) && num(it.rate) === parseFlexNum(o.taxRate)) return { net: o.net, gst: o.gst, gross: o.gross };
    const net = it.price === "" && it.net !== undefined ? num(it.net) : num(it.qty) * num(it.price);
    const gst = net * num(it.rate) / 100;
    return { net, gst, gross: net + gst };
  };
  const taxable = items.reduce((s, it) => s + line(it).net, 0);
  const chargeGst = (c: DraftCharge) => num(c.amount) * num(c.rate || "0") / 100;
  const gstTotal = items.reduce((s, it) => s + line(it).gst, 0) + charges.reduce((s, c) => s + chargeGst(c), 0);
  const chargeTotal = charges.reduce((s, c) => s + num(c.amount), 0);
  const grandTotal = taxable + gstTotal + num(roundOff) + chargeTotal;
  const totalMismatch = printedTotals && printedTotals.grandTotal != null && Math.abs(grandTotal - printedTotals.grandTotal) > 1
    ? `Printed bill total ₹${inr(printedTotals.grandTotal)} ≠ calculated ₹${inr(grandTotal)}`
    : printedTotals && printedTotals.taxable != null && Math.abs(taxable - printedTotals.taxable) > 1 && Math.abs(taxable + chargeTotal - printedTotals.taxable) > 1
      ? `Printed taxable ₹${inr(printedTotals.taxable)} ≠ calculated ₹${inr(taxable)}`
      : printedTotals && printedTotals.gstTotal != null && Math.abs(gstTotal - printedTotals.gstTotal) > 1
        ? `Printed GST ₹${inr(printedTotals.gstTotal)} ≠ calculated ₹${inr(gstTotal)}`
        : "";

  const setItem = (i: number, patch: Partial<DraftItem>) => setItems((prev) => prev.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const addItem = () => setItems((prev) => [...prev, { name: "", hsn: "", qty: "1", uom: "Nos", price: "", rate: "5", mfg: "" }]);
  const delItem = (i: number) => setItems((prev) => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev));
  const setCharge = (i: number, patch: Partial<DraftCharge>) => setCharges((prev) => prev.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  // Edit: what was already chosen stays on its line, and what is kept on the first line stays on the first line.
  const keep = (list: Item[]): Item[] => {
    if (!edit) return list;
    const f = edit.items[0], was = f?.billNoWas || edit.invoice;
    const all = list.map((x, i) => ({ ...(items[i].src ? keepChoices({ ...x, mfg: x.mfg }, items[i].src!) : x), checksOff: f?.checksOff, billNoWas: undefined, driveUrl: undefined, driveTest: undefined, drivePosted: undefined, driveLib: undefined, pactSaving: undefined, pactFailed: undefined }));
    return all.map((x, i) => (i ? x : { ...x, billNoWas: was !== invoice.trim() ? was : undefined, driveUrl: f?.driveUrl, driveTest: f?.driveTest, drivePosted: f?.drivePosted, driveLib: f?.driveLib, pactSaving: f?.pactSaving }));
  };
  function build(): Bill {
    const d = dateStr ? new Date(dateStr + "T00:00:00") : null;
    const dd = d ? String(d.getDate()).padStart(2, "0") : "";
    const mon = d ? MONTHS[d.getMonth()] : "";
    const yr = d ? d.getFullYear() : "";
    return {
      id: nextId,
      vendor: vendor.trim(),
      vendorGst: vendorGst.trim(),
      invoice: invoice.trim(),
      date: d ? `${Number(dd)} ${mon}` : "",
      dateFull: d ? `${dd}-${mon}-${yr}` : "",
      buyer: buyer.trim(),
      buyerGst: buyerGst.trim(),
      taxable: Math.round(taxable * 100) / 100,
      gstTotal: Math.round(gstTotal * 100) / 100,
      roundOff: num(roundOff),
      grandTotal: Math.round(grandTotal * 100) / 100,
      otherCharges: charges.filter((c) => c.label.trim() || num(c.amount)).map((c) => ({ label: c.label.trim(), amount: num(c.amount), ...(chargeGst(c) ? { gst: Math.round(chargeGst(c) * 100) / 100 } : {}) })),
      note: note.trim() || undefined,
      scanUrl: scanUrl || undefined,
      items: keep(items.map((it) => { const l = line(it); return { name: it.name.trim(), hsn: it.hsn.trim(), qty: num(it.qty), uom: it.uom.trim() || "Nos", price: it.price === "" ? null : num(it.price), net: Math.round(l.net * 100) / 100, taxRate: `${num(it.rate)}%`, gst: Math.round(l.gst * 100) / 100, gross: Math.round(l.gross * 100) / 100, uploaded: false, ...(it.mfg ? { mfg: it.mfg } : {}), ...(it.exp ? { exp: it.exp } : {}), ...(it.mfgMonth != null ? { mfgMonth: it.mfgMonth } : {}), ...(it.expMonth ? { expMonth: true } : {}), ...(it.datesRead ? { datesRead: true } : {}), ...(it.mfgAsk ? { mfgAsk: it.mfgAsk } : {}), ...(it.expAsk ? { expAsk: it.expAsk } : {}), ...(it.batches ? { batches: it.batches } : {}), ...(it.pactCode && productByCode(it.pactCode) ? { pactCode: it.pactCode, pactProduct: productByCode(it.pactCode)!.name, pactUnit: draftPack(it, productByCode(it.pactCode)!)?.unit ?? "", ...(countUnit(it, productByCode(it.pactCode)!) && num(it.count || "") > 0 ? { pactQty: num(it.count || "") } : {}), ...(it.match?.auto && it.pactCode === it.match.code ? { autoPick: true } : {}) } : it.match ? { review: true } : {}) }; })),
      voided: false,
    };
  }

  /** A bill picked from Google Drive says so on its first line: its original is there already. */
  const picked = (b: Bill): Bill => (!fromLibrary || !b.items.length ? b : { ...b, items: b.items.map((x, i) => (i ? x : { ...x, ...(scanPages > 1 ? { drivePages: scanPages } : {}), ...(fromDrive ? { driveUrl: `https://drive.google.com/file/d/${fromDrive}/view`, driveLib: true, drivePosted: true } : {}) })) });
  const preview = build();
  const check = validate(preview);
  const sameText = (p?: string, q?: string) => !!p?.trim() && p.trim().toLowerCase() === q?.trim().toLowerCase();
  const me = asCopy(preview), blank0 = !vendor.trim() || !invoice.trim();
  const same = existing.filter((x) => (sameText(x.invoice, invoice) && (sameText(x.vendorGst, vendorGst) || sameText(x.vendor, vendor))) || (!blank0 && repeatBill(me, asCopy(x)))).sort((p, q) => q.id - p.id);
  const inDashboard = same.length > 0;
  const target = edit ? undefined : same.find((x) => x.open); // the entry a stamped photo can go on
  const stamp = scanStamp && scanStamp.url === scanUrl ? stampSeen(scanStamp) : null;
  const noStamp = stamp?.ok && !stamp.verified ? missingStamps(stamp) : "";
  async function attach() {
    if (!target) return;
    setErr(""); setAttaching(true);
    const problem = await onAttach(target, scanUrl);
    setAttaching(false);
    if (problem) setErr(problem); else onClose();
  }
  const blank = !vendor.trim() || !invoice.trim() || !items.some((it) => it.name.trim());
  const toReview = items.filter((it) => it.match && !it.pactCode).length;
  const pageAdded = scanPages > 1 && addedPages.includes(scanPage);
  const pageList = Array.from({ length: scanPages }, (_, i) => i + 1);
  const nextPage = scanPages > 1 ? pageList.find((p) => p > scanPage && !addedPages.includes(p)) ?? pageList.find((p) => p !== scanPage && !addedPages.includes(p)) : undefined;
  if (mode === "add") return <AddBill nextId={nextId} existing={existing} onClose={onClose} onSave={onSave} onUpload={() => setMode("pdf")} />;

  function submit() {
    if (locked) return;
    if (!vendor.trim()) { setErr("Enter the vendor name."); return; }
    if (!invoice.trim()) { setErr("Enter the invoice number."); return; }
    if (!dateStr) { setErr("Pick the invoice date."); return; }
    if (!items.some((it) => it.name.trim())) { setErr("Add at least one line item with a product name."); return; }
    setErr("");
    if (edit && onEdit) {
      setSaving(true);
      onEdit(build()).then((problem) => { setSaving(false); if (problem) setErr(problem); else onClose(); });
      return;
    }
    if (fromLibrary && onSaveLibrary) {   // back in the library afterwards, where the bill now says "Added to Dashboard"
      if (saving) return;
      if (!scanUrl) { setErr("The scan could not be saved, so the bill was not added. Pick it from the library again."); return; }
      setSaving(true);
      onSaveLibrary(picked(build())).then((problem) => {
        setSaving(false);
        if (problem) { setErr(problem); return; }
        if (nextPage && scanBody) { setAddedPages((p) => [...p, scanPage]); readScan(scanBody, nextPage); return; }
        applyExtract({}); setScanRead(false); setScanFile(null); setScanUrl(""); setScanName(""); setScanBody(null); setScanPage(1); setScanPages(1); setAddedPages([]); setFromDrive(""); setFromLibrary(false); setMode("library");
      });
      return;
    }
    if (nextPage && scanBody) {
      onSave(picked(build()), false, true);
      setAddedPages((p) => [...p, scanPage]);
      readScan(scanBody, nextPage);
      return;
    }
    onSave(picked(build()));
  }

  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget && !edit && !busy && !scanFile && !vendor && !invoice && !items.some((it) => it.name)) onClose(); }}>
      <div className={"pmodal" + (scanFile && mode !== "library" ? " beside" : "")} style={scanFile && mode !== "library" ? undefined : { maxWidth: 1180 }}>
        <div className="phead">
          <span className="pbadge" style={{ background: "#0284c7", boxShadow: "0 6px 16px rgba(2,132,199,.35)" }}><Icon n="upload" size={15} /></span>
          <div className="pttl">
            <h2>{locked ? "Bill details" : edit ? "Edit bill" : "Add a bill"}</h2>
            <div className="sub">{locked ? `This bill is ${billVoucher(edit!.items) ? "already in PACT as " + billVoucher(edit!.items) : edit!.items.some((it) => it.uploaded) ? "marked as posted" : "voided"}, so it can be looked at here but not changed or posted again.` : edit ? "Correct what does not match the paper bill, then save. Nothing is sent to PACT from here." : <>Enter a bill manually — it joins the Invoice Inbox and runs the same 3 checks &amp; Upload-to-PACT flow.</>}</div>
          </div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        <div className="pbody">
          {scanFile && mode !== "library" && <BillPreview file={scanFile} page={scanPage} />}
          <div className="bedata">
          {!edit && <div className="bemodes">
            <button className={"bemode" + (mode === "pdf" || mode === "library" ? " active" : "")} onClick={() => setMode("pdf")}><Icon n="upload" size={14} />Upload Bill (PDF / Image)</button>
            <button className="bemode" onClick={() => setMode("add")}><Icon n="plus" size={14} />Add Bill Manually</button>
           </div>}
          {mode === "library" && <div className="bedrop lib">
            <div className="bl-back"><b style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><Icon n="folder" size={17} />Online Bill Library</b><button type="button" className="btn btn-ghost" onClick={() => setMode("pdf")}><Icon n="upload" size={13} />Upload a file instead</button></div>
            <BillLibrary bills={library} disabled={busy} onPick={(file, e) => { setMode("pdf"); handleScan(file, e); }} onOpenBill={(id) => onOpenBill?.(id)} /></div>}
          {mode !== "library" && <>
          {mode === "pdf" && (
            <div className={"bedrop" + (busy ? " busy" : "") + (scanUrl && !busy ? " done" : "")} onClick={() => { if (!busy) fileRef.current?.click(); }}>
              <input ref={fileRef} type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" style={{ display: "none" }} onChange={onScan} />
              {busy ? (
                <><span className="bespin" /><b>Reading {scanName}…</b><small>Uploading the scan and extracting the bill with AI — this can take a few seconds.</small></>
              ) : scanUrl ? (
                <><Icon n="checkCircle" size={26} /><b>Scan attached{scanName ? " · " + scanName : ""}</b><small>{scanRead ? "The fields below were auto-filled — review & edit them, then Add." : "The bill could not be read automatically — fill in the fields below."} Click here to replace the scan.</small></>
              ) : (
                <><Icon n="upload" size={26} /><b>Click to upload the scanned bill</b><small>PDF, JPG or PNG. It&rsquo;s read automatically, saved with the bill, and runs the same checks.</small></>
              )}
              {!busy && !edit && <button type="button" className="btn btn-ghost bedrop-lib" onClick={(e) => { e.stopPropagation(); setMode("library"); }}><Icon n="folder" size={14} />Online Bill Library</button>}
            </div>
          )}
          {mode !== "manual" && scanPages > 1 && scanBody && (
            <div style={{ margin: "14px 0 4px" }}>
              <div style={{ fontSize: 13, marginBottom: 8 }}><b>This PDF has {scanPages} pages.</b> Each page is read as a separate bill: check it, add it, and the next page opens.</div>
              <div className="bemodes" style={{ flexWrap: "wrap", marginBottom: 0 }}>
                {pageList.map((p) => (
                  <button key={p} className={"bemode" + (p === scanPage ? " active" : "")} disabled={busy} onClick={() => readScan(scanBody, p)}>{addedPages.includes(p) && <Icon n="check" size={13} />}Page {p}{addedPages.includes(p) ? " added" : ""}</button>
                ))}
              </div>
            </div>
          )}
          {!busy && inDashboard && (
            <div className="behist review" style={{ margin: "14px 0 0" }}><Icon n="alert" size={14} /><span className="behist-t">Invoice {invoice} from this vendor is already in this dashboard{target && scanUrl ? stamp?.verified ? ". This photo has both stamps, so you can put it on that bill instead of adding the bill again." : noStamp ? `. This photo can't replace the one there: ${noStamp} not found on it.` : "." : ". Adding it again makes a second entry."}</span>
              {target && stamp?.verified && <button className="btn btn-primary" style={{ padding: "7px 12px" }} disabled={attaching} onClick={attach}><Icon n="image" size={14} />{attaching ? "Saving…" : "Use this photo on the existing bill"}</button>}</div>
          )}
          {!busy && scanUrl && scanRead && (
            <div className={"behist" + (stamp?.verified ? "" : " review")} style={{ margin: "14px 0 0" }}><Icon n={stamp?.verified ? "checkCircle" : stamp ? "alert" : "refresh"} size={14} /><span className="behist-t">{!stamp ? "Checking the stamps on this photo…"
              : !stamp.ok ? "The stamps couldn't be checked just now. Look at the photo yourself."
              : stamp.verified ? "Both stamps found: Gate No. and Store Checked."
              : stamp.digital ? "This is the supplier’s own computer PDF, so it has no stamps. You can add the bill now; to post it to PACT, a photo or scan of the stamped paper is needed."
              : `${noStamp} not found on this photo${stamp.gateNo ? " (Gate No. stamp found)" : stamp.storeChecked ? " (Store Checked stamp found)" : ""}. The bill can't be posted to PACT until the paper is stamped and photographed again.`}</span></div>
          )}
          {posted.length > 0 && (
            <div className="behist review" style={{ margin: "14px 0 0" }}><Icon n="alert" size={14} /><span className="behist-t">{postedSame ? "A voucher with the same products and quantities is already in PACT, under a different bill number: " : `Invoice ${invoice} from this vendor is already in PACT: `}{posted.slice(0, 4).map((p) => p.docNo + (p.date ? " (" + p.date.split("-").reverse().join("/") + ")" : "")).join(", ")}{posted.length > 4 ? ` and ${posted.length - 4} more` : ""}. Adding it again may post it twice.</span>
              {nextPage && !pageAdded && scanBody && <button className="btn btn-ghost" style={{ padding: "7px 12px" }} disabled={busy} onClick={() => readScan(scanBody, nextPage)}>Skip to page {nextPage}</button>}</div>
          )}
          <fieldset disabled={locked} className="belock">
          <div className="beform">
            <div className="besec">Bill details</div>
            <div className="begrid">
              <label className="befield"><span>Vendor name</span><input value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="e.g. Wonder Packagings" /></label>
              <label className="befield"><span>Vendor GSTIN</span><input value={vendorGst} onChange={(e) => setVendorGst(e.target.value)} placeholder="e.g. 09AABC...1ZL" /></label>
              <label className="befield"><span>Invoice number</span><input value={invoice} onChange={(e) => setInvoice(e.target.value)} placeholder="e.g. GST-454/2026-27" /></label>
              <label className="befield"><span>Invoice date{/^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? " · " + new Date(dateStr + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) : ""}</span><DateInput value={dateStr} onChange={(e) => setDateStr(e.target.value)} /></label>
              <label className="befield"><span>Billed to (buyer)</span><input value={buyer} onChange={(e) => setBuyer(e.target.value)} /></label>
              <label className="befield"><span>Buyer GSTIN</span><input value={buyerGst} onChange={(e) => setBuyerGst(e.target.value)} /></label>
            </div>

            <div className="besec">Line items</div>
            <div className="beitems">
              <div className="beih" style={{ gridTemplateColumns: "minmax(0,1.9fr) .75fr .6fr .75fr .75fr .55fr 1.15fr .75fr 32px" }}>
                <span style={{ textAlign: "left" }}>Product name</span><span style={{ textAlign: "left" }}>HSN</span><span style={{ textAlign: "right" }}>Qty</span><span style={{ textAlign: "left" }}>Unit</span><span style={{ textAlign: "right" }}>Price</span><span style={{ textAlign: "right" }}>GST %</span><span style={{ textAlign: "left" }}>Mfg date</span><span style={{ textAlign: "right" }}>Net</span><span></span>
              </div>
              {items.map((it, i) => {
                const l = line(it);
                const pick = it.pactCode ? productByCode(it.pactCode) : undefined;
                const pack = pick ? draftPack(it, pick) : null;
                const counting = pick ? countUnit(it, pick) : "";
                const packLevel = pack && pick ? Object.values(pick.levels).find((x) => x.u === pack.unit) : undefined;
                return (
                  <React.Fragment key={i}>
                  <div className="beir" style={{ gridTemplateColumns: "minmax(0,1.9fr) .75fr .6fr .75fr .75fr .55fr 1.15fr .75fr 32px" }}>
                    <input value={it.name} onChange={(e) => setItem(i, { name: e.target.value })} placeholder="Product name" list="be-products" style={{ boxSizing: "border-box" }} />
                    <input value={it.hsn} onChange={(e) => setItem(i, { hsn: e.target.value })} placeholder="HSN" style={{ boxSizing: "border-box" }} />
                    <input value={it.qty} onChange={(e) => setItem(i, { qty: e.target.value })} inputMode="decimal" style={{ boxSizing: "border-box", textAlign: "right" }} />
                    <input value={it.uom} onChange={(e) => setItem(i, { uom: e.target.value })} list="be-units" style={{ boxSizing: "border-box" }} />
                    <input value={it.price} onChange={(e) => setItem(i, { price: e.target.value })} inputMode="decimal" placeholder="0.00" style={{ boxSizing: "border-box", textAlign: "right" }} />
                    <input value={it.rate} onChange={(e) => setItem(i, { rate: e.target.value })} inputMode="decimal" placeholder="%" style={{ boxSizing: "border-box", textAlign: "right" }} />
                    {it.batches
                      ? <span title={it.batches.map((x) => `${x.mfg || "?"} to ${x.exp || "?"}${x.qty ? `, ${x.qty} ${it.uom}` : ""}`).join("\n")} style={{ fontSize: 12, fontWeight: 700, alignSelf: "center" }}>{it.batches.length} batches read</span>
                      : <DateInput value={it.mfgMonth ? "" : it.mfg} title={it.mfgMonth ? `The bill gives only ${monthWord(it.mfg.slice(0, 7))}: pick the day` : it.mfgAsk ? `Not clear on the photo (${it.mfgAsk}): compare with the paper bill` : undefined} onChange={(e) => setItem(i, { mfg: e.target.value, mfgMonth: false, mfgAsk: undefined })} style={{ boxSizing: "border-box", ...(it.mfgAsk ? { borderColor: "#d92d20" } : {}) }} />}
                    <span className="benet">{inr(l.net)}</span>
                    <button className="bex" title="Remove line" onClick={() => delItem(i)} disabled={items.length === 1}><Icon n="x" size={13} /></button>
                  </div>
                  {it.match && (
                    <div className={"behist" + (pick ? "" : " review")}>
                      <Icon n={pick ? "checkCircle" : "alert"} size={14} />
                      <span className="behist-t">
                        {!pick
                          ? "No sure match in past purchases. Pick the PACT product:"
                          : it.pactCode !== it.match.code
                            ? "PACT product, picked by you:"
                            : it.match.auto ? "PACT product, picked automatically (new wording for this vendor, please check):" : !it.match.times ? "PACT product, no earlier purchase on record:" : `PACT product, bought ${it.match.times} time${it.match.times === 1 ? "" : "s"} ${it.match.fromVendor ? "from this vendor" : "from other vendors"}${it.match.last ? ", last on " + it.match.last.split("-").reverse().join("/") : ""}:`}
                      </span>
                      <div className="behist-p"><Combobox value={pick ? `${pick.name} [${pick.code}]` : ""} options={pactLabels} onChange={(v) => setItem(i, { pactCode: pactByLabel.get(v)?.code || undefined, pactUnit: undefined, count: undefined })} placeholder="Search product or code…" /></div>
                      {pick && (
                        <span className={"behist-q" + (pack ? "" : " ask")}>
                          {counting ? <>The bill gives only {it.qty} {it.uom.replace(/\.$/, "")}. How many {counting} came? <input value={it.count || ""} onChange={(e) => setItem(i, { count: e.target.value })} inputMode="decimal" placeholder="Count" aria-label={`How many ${counting} came`} /></>
                            : pack ? <>Quantity in PACT: <b>{fmtQty(pack.qty)}</b></> : <>Which pack is &ldquo;{it.uom}&rdquo;?</>}
                          <select value={counting || pack?.unit || ""} onChange={(e) => setItem(i, { pactUnit: e.target.value || undefined })} aria-label="PACT unit">
                            {!pack && !counting && <option value="">Pick the pack</option>}
                            {Object.values(pick.levels).map((x) => <option key={x.u} value={x.u}>{x.u}</option>)}
                          </select>
                          {pack && packLevel?.s != null && pick.levels.L1 && packLevel.s > 1 && <>of {sizeText(packLevel.s, pick.levels.L1.u)} = <b>{sizeText(pack.qty * packLevel.s, pick.levels.L1.u)}</b></>}
                          {pack && pack.qty > 0 && canonUnit(pack.unit) !== canonUnit(it.uom) && parseFlexNum(it.price) > 0 && <> · ₹{inr(parseFlexNum(it.price) * parseFlexNum(it.qty) / pack.qty)} per {pack.unit}</>}
                        </span>
                      )}
                      {!pick && it.match.suggestions.filter((s) => productByCode(s.code)).slice(0, 3).map((s) => (
                        <button type="button" key={s.code} className="behist-s" title={s.code} onClick={() => setItem(i, { pactCode: s.code, pactUnit: undefined, count: undefined })}>{s.name}</button>
                      ))}
                    </div>
                  )}
                  </React.Fragment>
                );
              })}
              <datalist id="be-units">{ALL_UNITS.map((u) => <option key={u} value={u} />)}</datalist>
              <datalist id="be-products">{CATALOG.slice(0, 400).map((p) => <option key={p.name} value={p.name} />)}</datalist>
              <button className="beadd" onClick={addItem}><Icon n="plus" size={13} />Add line item</button>
            </div>

            {charges.length > 0 && (
              <>
                <div className="besec">Other charges</div>
                <div className="beitems">
                  {charges.map((c, i) => (
                    <div className="becr" key={i}>
                      <input value={c.label} onChange={(e) => setCharge(i, { label: e.target.value })} placeholder="e.g. Freight" />
                      <input value={c.amount} onChange={(e) => setCharge(i, { amount: e.target.value })} inputMode="decimal" placeholder="0.00" aria-label="Amount before GST" />
                      <label className="becg">GST %<input value={c.rate ?? "0"} onChange={(e) => setCharge(i, { rate: e.target.value })} inputMode="decimal" /></label>
                      <button className="bex" title="Remove charge" onClick={() => setCharges((prev) => prev.filter((_, j) => j !== i))}><Icon n="x" size={13} /></button>
                    </div>
                  ))}
                </div>
              </>
            )}

            <div className="betotals">
              <button className="beadd ghost" onClick={() => setCharges((prev) => [...prev, { label: "", amount: "" }])}><Icon n="plus" size={13} />Add other charge</button>
              <div className="spacer" />
              <label className="befield sm"><span>Round off</span><input value={roundOff} onChange={(e) => setRoundOff(e.target.value)} inputMode="decimal" /></label>
              <div className="besum">
                <div><span>Taxable</span><b>{inr(taxable)}</b></div>
                <div><span>GST</span><b>{inr(gstTotal)}</b></div>
                <div className="gt"><span>Grand total</span><b>{inr(grandTotal)}</b></div>
              </div>
            </div>

            <label className="befield full"><span>Note (optional)</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything to flag for review" /></label>
          </div>
          </fieldset>
          </>}
          </div>
        </div>
        {mode !== "library" && <div className="pfoot" style={{ flexWrap: "wrap", gap: 10 }}>
          {locked ? <span className="pstatus ok"><Icon n="lock" size={16} />{billVoucher(edit!.items) ? `In PACT as ${billVoucher(edit!.items)}. ` : ""}This bill is protected: it cannot be entered or posted a second time</span> : <span className={"pstatus " + (check.status === "OK" && !totalMismatch && !blank && !noStamp ? "ok" : "err")}>
            <Icon n={check.status === "OK" && !totalMismatch && !blank && !noStamp ? "checkCircle" : "alert"} size={16} />
            {blank
              ? busy ? "Reading the bill…" : "Not checked yet — fill in the vendor, invoice number and items"
              : totalMismatch
              ? "Check bill totals — " + totalMismatch
              : check.status === "OK"
                ? noStamp ? `Details are correct, but the ${noStamp} ${noStamp.endsWith("stamps") ? "are" : "is"} missing — will show as Needs review` : "Passes all 3 checks — will show as Verified"
                : chargeTotal && Math.abs(preview.taxable + preview.gstTotal + preview.roundOff + chargeTotal - preview.grandTotal) <= 1 && check.checks.every((c) => c.status !== "fail" || c.key === "totals")
                ? `Totals match the bill. Will show as Needs review because of ₹${inr(chargeTotal)} other charges, which need approval`
                : "Will show as Needs review — " + (check.checks.find((c) => c.status === "fail")?.label || "check the totals")}
          </span>}
          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>{locked ? "Close" : "Cancel"}</button>
            {!locked && <button className="btn btn-primary" style={{ padding: "10px 15px" }} onClick={submit} disabled={busy || saving || pageAdded}><Icon n={edit ? "check" : "plus"} size={14} />{edit ? (saving ? "Saving…" : "Save changes") : saving ? "Adding…" : pageAdded ? "This page is already added" : nextPage ? `Add & read page ${nextPage}` : "Add bill to dashboard"}</button>}
          </div>
          {!busy && !locked && toReview > 0 && <div className="pstatus err" style={{ flexBasis: "100%", marginTop: 2 }}><Icon n="alert" size={16} />{toReview} product{toReview > 1 ? "s" : ""} could not be matched automatically. Pick {toReview > 1 ? "them" : "it"} above, or add the bill now and pick later; it can&rsquo;t be posted to PACT until then.</div>}
          {err && <div className="pstatus err" style={{ flexBasis: "100%", marginTop: 2 }}><Icon n="alert" size={16} />{err}</div>}
        </div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// "Add bill": type a bill straight from PACT's own masters. Party, product and
// unit come from the PACT supplier / product master, so nothing has to be
// matched later; the bill joins the inbox and opens Upload to PACT ready to post.
type AddRow = { product: string; level: string; qty: string; price: string; rate: string; mfg: string };
function AddBill({ nextId, existing, onClose, onSave, onUpload }: { nextId: number; existing: InDashboard[]; onClose: () => void; onSave: (b: Bill, openPact?: boolean) => void; onUpload: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [sup, setSup] = useState("");
  const [billNo, setBillNo] = useState("");
  const [billDate, setBillDate] = useState(today);
  const [rows, setRows] = useState<AddRow[]>([{ product: "", level: "", qty: "", price: "", rate: "5", mfg: today }]);
  const [tried, setTried] = useState(false);
  const supNames = useMemo(() => ALL_SUPPLIERS.map((x) => x.name), []);
  // label "Name [CODE]": PACT names repeat (e.g. three "Quinoa"), codes do not
  const prodByLabel = useMemo(() => new Map(CATALOG.filter((p) => p.code && !isInactive(p) && Object.keys(p.levels).length).map((p) => [`${p.name} [${p.code}]`, p])), [catalogVersion()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const prodLabels = useMemo(() => Array.from(prodByLabel.keys()), [prodByLabel]);
  const supRec = ALL_SUPPLIERS.find((x) => x.name === sup) || null;
  const num = (v: string) => { const n = parseFloat(v); return isFinite(n) ? n : NaN; };
  const setRow = (i: number, patch: Partial<AddRow>) => setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const rowInfo = rows.map((r) => {
    const prod = r.product ? prodByLabel.get(r.product) : undefined;
    const levels = prod ? (Object.keys(prod.levels).sort() as string[]) : [];
    const lv = prod && r.level ? prod.levels[r.level] : undefined;
    const qty = num(r.qty);
    const base = lv && isFinite(qty) && lv.s ? qty * lv.s : NaN;
    const errs: string[] = [];
    if (!prod) errs.push("pick a product from the PACT list");
    else if (!prod.code) errs.push("product has no PACT code");
    if (prod && !lv) errs.push("pick the unit level");
    if (!(qty > 0)) errs.push("quantity must be more than 0");
    if (!r.mfg) errs.push("manufactured date needed");
    else if (r.mfg > today) errs.push("manufactured date is in the future");
    if (r.price !== "" && !(num(r.price) >= 0)) errs.push("price is not a number");
    return { prod, levels, lv, qty, base, errs };
  });
  const headErrs: string[] = [];
  if (!supRec) headErrs.push("Pick the party from the PACT supplier list.");
  if (!billNo.trim()) headErrs.push("Enter the bill number.");
  if (!billDate) headErrs.push("Pick the bill date.");
  else if (billDate > today) headErrs.push("Bill date is in the future.");
  const dup = supRec && billNo.trim() && existing.some((x) => repeatBill({ supplier: supRec.name, invoice: billNo }, asCopy(x)));
  if (dup) headErrs.push("This party already has a bill with this number in the inbox.");
  const seen = new Set<string>();
  // Owner 2026-12-16: the same product may be on several lines when the unit level or the manufactured
  // date differs (each line is its own PACT line + batch). Only an exact repeat is refused.
  rows.forEach((r, i) => { const k = r.product + "|" + r.level + "|" + r.mfg; if (r.product && r.level && seen.has(k)) rowInfo[i].errs.push("same product, unit level and manufactured date twice — merge the quantities into one line"); seen.add(k); });
  const ok = headErrs.length === 0 && rowInfo.every((x) => x.errs.length === 0) && rows.length > 0;

  function build(): Bill {
    const d = new Date(billDate + "T00:00:00");
    const dd = String(d.getDate()).padStart(2, "0"), mon = MONTHS[d.getMonth()];
    const items: Item[] = rows.map((r, i) => {
      const inf = rowInfo[i];
      const price = r.price === "" ? null : num(r.price);
      const net = price == null ? 0 : Math.round(inf.qty * price * 100) / 100;
      const gst = Math.round(net * (num(r.rate) || 0)) / 100;
      const pr = inf.prod!;
      return { name: pr.name, hsn: "", qty: inf.qty, uom: inf.lv!.u, price, net, taxRate: `${num(r.rate) || 0}%`, gst, gross: Math.round((net + gst) * 100) / 100, uploaded: false, pactProduct: pr.name, pactCode: pr.code || undefined, pactUnit: inf.lv!.u, mfg: r.mfg };
    });
    const taxable = Math.round(items.reduce((a, x) => a + x.net, 0) * 100) / 100;
    const gstTotal = Math.round(items.reduce((a, x) => a + x.gst, 0) * 100) / 100;
    return {
      id: nextId, vendor: supRec!.name, vendorGst: supRec!.gstin || "", invoice: billNo.trim(),
      date: `${Number(dd)} ${mon}`, dateFull: `${dd}-${mon}-${d.getFullYear()}`,
      buyer: BUYER_NAME, buyerGst: BUYER_GST, taxable, gstTotal, roundOff: 0,
      grandTotal: Math.round((taxable + gstTotal) * 100) / 100, otherCharges: [], note: "Added by hand (Add bill)", items, voided: false,
    };
  }
  const save = (openPact: boolean) => { setTried(true); if (!ok) return; onSave(build(), openPact); };

  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal" style={{ maxWidth: 1180 }}>
        <div className="phead">
          <span className="pbadge" style={{ background: "#0284c7", boxShadow: "0 6px 16px rgba(2,132,199,.35)" }}><Icon n="plus" size={15} /></span>
          <div className="pttl">
            <h2>Add a bill</h2>
            <div className="sub">Party and products come straight from PACT&rsquo;s masters. The bill joins the Invoice Inbox and opens Upload to PACT, ready to post.</div>
          </div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        <div className="pbody">
          <div className="bemodes">
            <button className="bemode" onClick={onUpload}><Icon n="upload" size={14} />Upload Bill (PDF / Image)</button>
            <button className="bemode active"><Icon n="plus" size={14} />Add Bill Manually</button>
          </div>
          <div className="beform">
            <div className="besec">Bill details</div>
            <div className="begrid">
              <label className="befield"><span>Party name (PACT supplier)</span><Combobox value={sup} options={supNames} onChange={setSup} placeholder="Search supplier…" codeFor={supplierCode} /></label>
              <label className="befield"><span>Party GSTIN</span><input value={supRec?.gstin || ""} readOnly placeholder="from the PACT master" /></label>
              <label className="befield"><span>Bill number</span><input value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="e.g. SSF/2026/118" /></label>
              <label className="befield"><span>Bill date</span><DateInput value={billDate} max={today} onChange={(e) => setBillDate(e.target.value)} /></label>
            </div>

            <div className="besec">Items</div>
            <div className="beitems">
              <div className="beih" style={{ gridTemplateColumns: "minmax(0,2.6fr) .8fr .8fr 1fr .8fr .6fr 1fr 34px" }}>
                <span>Product (PACT)</span><span>Unit level</span><span>Qty</span><span>Base qty</span><span>Price / unit</span><span>GST %</span><span>Mfg date</span><span></span>
              </div>
              {rows.map((r, i) => {
                const inf = rowInfo[i];
                const l1 = inf.prod?.levels.L1?.u || "";
                return (
                  <div key={i}>
                    <div className="beir" style={{ gridTemplateColumns: "minmax(0,2.6fr) .8fr .8fr 1fr .8fr .6fr 1fr 34px" }}>
                      <Combobox value={r.product} options={prodLabels} placeholder="Search product or code…"
                        onChange={(v) => { const p2 = prodByLabel.get(v); const lv = p2 ? (p2.printLevel && p2.levels[p2.printLevel] ? p2.printLevel : Object.keys(p2.levels).sort()[0]) : ""; setRow(i, { product: v, level: lv || "" }); }} />
                      <select value={r.level} onChange={(e) => setRow(i, { level: e.target.value })} disabled={!inf.prod} style={{ border: "1px solid var(--border)", borderRadius: 9, padding: "9px 6px", fontSize: 13 }}>
                        <option value="">—</option>
                        {inf.levels.map((k) => <option key={k} value={k}>{k} · {inf.prod!.levels[k].u}</option>)}
                      </select>
                      <input value={r.qty} onChange={(e) => setRow(i, { qty: e.target.value })} inputMode="decimal" placeholder="0" />
                      <span className="benet" title="Quantity in the base (L1) unit, as PACT stores it">{isFinite(inf.base) ? `${Math.round(inf.base * 1000) / 1000} ${l1}` : "—"}</span>
                      <input value={r.price} onChange={(e) => setRow(i, { price: e.target.value })} inputMode="decimal" placeholder="optional" />
                      <input value={r.rate} onChange={(e) => setRow(i, { rate: e.target.value })} inputMode="decimal" />
                      <DateInput value={r.mfg} max={today} onChange={(e) => setRow(i, { mfg: e.target.value })} />
                      <button className="bex" title="Remove line" onClick={() => setRows((prev) => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev))} disabled={rows.length === 1}><Icon n="x" size={13} /></button>
                    </div>
                    {tried && inf.errs.length > 0 && <div style={{ color: "#b91c1c", fontSize: 11.5, margin: "2px 4px 6px" }}>Line {i + 1}: {inf.errs.join(" · ")}</div>}
                  </div>
                );
              })}
              <button className="beadd" onClick={() => setRows((prev) => [...prev, { product: "", level: "", qty: "", price: "", rate: "5", mfg: today }])}><Icon n="plus" size={13} />Add item</button>
            </div>
          </div>
        </div>
        <div className="pfoot">
          {tried && headErrs.length > 0 && <span className="pstatus bad" style={{ maxWidth: 480 }}><Icon n="alert" size={16} />{headErrs.join(" ")}</span>}
          {(!tried || ok) && <span className={"pstatus " + (ok ? "ok" : "")}><Icon n={ok ? "checkCircle" : "alert"} size={16} />{ok ? "All checks pass — ready for PACT" : "Fill the party, bill and every item"}</span>}
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Cancel</button>
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={() => save(false)}>Save to inbox</button>
          <button className="btn btn-primary" style={{ padding: "10px 15px" }} onClick={() => save(true)}><Icon n="upload" size={14} />Save &amp; open Upload to PACT</button>
        </div>
      </div>
    </div>
  );
}

const FLOW_ARCH: string[] = [
  "1) A supplier bill arrives and AI reads it into line items, which land in the Invoice Inbox (stored in our database).",
  "2) You open Upload to PACT, confirm the party, products, units, quantities and manufactured dates, then click Confirm & Push.",
  "3) Within about 2 seconds the Stock Inward robot on the PACT PC (run-si-local.bat, like the WIP robot) opens a new PACT Chrome window for this bill. Several bills post at the same time, each in its own window.",
  "4) In that tab it opens Flows > Stock Inward and fills the supplier, bill and every line (product by code, unit level, quantity, batch) exactly as a person would. You can watch it.",
  "5) It presses Post once, waits for PACT to confirm, and marks the bill Uploaded with the STI voucher number (or shows PACT's own error message, with Retry).",
];

const FLOW_STEPS: { n: number; dash: { t: string; d: string }; pact: { t: string; d: string }; how: string; notes: string[] }[] = [
  {
    n: 1,
    dash: { t: "Bill lands in the Invoice Inbox", d: "The supplier bill is read by AI into structured line items and appears in the inbox. Three checks run — receiving stamp, buyer GST, and totals — and it shows OK or Needs review." },
    pact: { t: "(nothing yet)", d: "PACT is not touched until you push." },
    how: "How it works: the bill image is sent to a vision-AI endpoint (/api/extract-bill) that returns the line items as JSON, and a second endpoint (/api/verify-stamp) checks the stamp. The result is saved in the bills table in Supabase (our database).",
    notes: [
      "Only bills marked OK can be pushed to PACT.",
      "If extraction failed (AI busy), the bill shows an error — re-upload or retry.",
    ],
  },
  {
    n: 2,
    dash: { t: 'Click "Upload to Pact"', d: "Opens the Upload-to-PACT panel with each line item already matched against the PACT item master (product list)." },
    pact: { t: "(preparing)", d: "Nothing is posted yet — this is the review screen where you confirm everything before it goes to PACT." },
    how: "How it works: matching happens inside the browser against pact-catalog.json — a copy of the PACT product master (2,176 products, each with its PACT code). No PACT connection is made at this stage.",
    notes: [
      'A frozen "Uploaded to Pact · View" button means the bill was already pushed (read-only).',
      "To redo an already-pushed bill, it must be unlocked first.",
    ],
  },
  {
    n: 3,
    dash: { t: "Party Name (supplier)", d: 'Auto-matched from the PACT supplier master — GSTIN first, then name. The "· PACT master" tag confirms it is the master name, not the bill wording. Fix it with the search dropdown if wrong.' },
    pact: { t: "Vendor field (#100)", d: "Playwright types the first few letters of the supplier, waits for PACT's type-ahead dropdown to appear, and clicks the matching supplier." },
    how: "How it works: Playwright targets the vendor input by its id (#100) and types character-by-character using pressSequentially(). Real key events are required because PACT is an Angular app whose dropdown only appears in response to keydown/input events — a plain paste or .fill() sets the text without firing them, so no dropdown shows. Playwright then scores each suggestion in .List__dropdown--suggestions by word overlap and clicks the best match.",
    notes: [
      "The supplier must exist in PACT's ledger, or it fails with \"vendor not matched\".",
      "Matching ignores suffixes like Pvt/Ltd and punctuation, so small spelling differences still match.",
    ],
  },
  {
    n: 4,
    dash: { t: "Product Name", d: 'Each line is the PACT master product, shown with its code, e.g. "1 Kg LD Pouch (270×200)mm (RM0388)". You can search by name OR code.' },
    pact: { t: "Product Name grid cell", d: "Playwright opens the Product Name cell in the item grid, types the product CODE, and picks the matching product." },
    how: "How it works: the grid is a SlickGrid. Playwright clicks the Product Name cell (found via its column marker aria-describedby$=\"ProductName\") to open its inline editor, then types the code (e.g. RM0388) with real keystrokes. We use the CODE, not the name, because product names contain the × sign and brackets that break PACT's text lookup — the code is unique and plain, so it matches every time.",
    notes: [
      "Sending the code avoids the × / bracket problem entirely.",
      "If a product ever fails, it means that code is missing from the PACT item master.",
    ],
  },
  {
    n: 5,
    dash: { t: "Unit & quantities", d: "Pick the Purchase Unit. Purchase Quantity is read-only; Receipt Quantity = Packing Size × Purchase Qty, and everything is pushed at level L1 (the base unit)." },
    pact: { t: "Unit level + Approve Qty", d: "Playwright sets Purchase Unit Level = L1 from the row's dropdown, then types the Approve Qty equal to the Receipt Qty into the numeric cell and commits it." },
    how: "How it works: the unit-level cell holds a native <select>, so Playwright uses selectOption('L1'). The quantity cell opens a text editor (input.PactTextBoxEditor); Playwright fills it and presses Enter to commit. Approve Qty MUST equal Receipt Qty, otherwise PACT records the line as 0.",
    notes: [
      "All quantities are sent at the L1 (base) level to keep PACT consistent.",
    ],
  },
  {
    n: 6,
    dash: { t: "Manufactured date / batch", d: "Set the Manufactured Date for each batch (use Split if one line has multiple batches)." },
    pact: { t: '"Generate Batch Numbers" box', d: "Playwright presses Enter on Approve Qty, then Enter on Base Qty — that keystroke opens the batch box. It sets the Manufactured Date, clicks Save & Add, selects the created batch, sets its quantity, then Save." },
    how: "How it works: the batch box is opened by the Enter key inside the grid (there is no button for it) — that is why the exact key sequence matters. The date uses PACT's calendar widget (app-pactextradatepicker); rather than typing (which is fussy about format and spaces), Playwright opens the calendar and clicks the day number. Expiry and quantity auto-fill inside PACT; we only supply the manufactured date.",
    notes: [
      "Expiry is auto-calculated by PACT — we never type it.",
      "The batch box only opens once a product is actually selected in the row.",
    ],
  },
  {
    n: 7,
    dash: { t: 'Click "Confirm & Post in PACT"', d: "A PACT window opens in this Chrome, the bill is posted there and PACT prints the labels (Save & Barcode). Nothing to install; log in to PACT once with Remember me. The bill is marked Uploaded with its STI number." },
    pact: { t: "Login → Stock Inward → Post", d: 'Playwright logs in (button labelled "Select"), opens Flows → Stock Inward, sets the location (Factory), fills vendor, bill no and bill date, adds the products and batches, then clicks Post.' },
    how: "How it works: the dashboard puts the bill in the si_pact_queue table (/api/si-inbox). The Stock Inward robot (pact-worker/si_agent.js, loop run-si-local.bat) opens a tab in the PACT Chrome window with the remembered PACT login and runs pact-filler.js inside that page: supplier picked by exact name and checked against its code, product picked by PACT code and its name read back, unit level, Approve Qty, then the Generate Batch Numbers box (manufactured date; PACT fills expiry). Any PACT Error! box stops the run with PACT's own message.",
    notes: [
      "A Voucher Prefix / Location popup asks for the location = Factory first.",
      "The old Goods Gate Entry step was removed — this is Stock-Inward only.",
    ],
  },
  {
    n: 8,
    dash: { t: "Result on the dashboard", d: 'The bill flips to "Uploaded to Pact" and its items are marked uploaded.' },
    pact: { t: "Voucher shows Posted", d: 'The Stock Inward voucher shows the green "Posted" badge in PACT.' },
    how: "How it works: before declaring success, the script reads PACT's screen and confirms the word Posted is present. It then writes status (done/failed) plus the full step-by-step log back into the pact_jobs table, so any failure and its exact reason are visible from the database — no need to open GitHub.",
    notes: [
      "The step log names the exact step that failed, which makes fixing fast.",
    ],
  },
];

const FLOW_GOTCHAS: string[] = [
  "Real keystrokes, not paste: PACT's dropdowns only appear on real key events, so Playwright types character-by-character instead of pasting.",
  "Match products by CODE: names contain × and brackets that break PACT's search; the code (e.g. RM0388) is unique and plain, so it always matches.",
  "Dates via the calendar: PACT's date field is fussy about format and spaces, so Playwright opens the calendar and clicks the day instead of typing.",
  "The batch box opens on Enter: Approve Qty → Enter → Enter on Base Qty. There is no button for it, so the key sequence is exact by design.",
  "Approve Qty must equal Receipt Qty, or PACT records the line as 0.",
  "Two different actions: double-click _pushx.bat to DEPLOY code changes; the dashboard Confirm & Push TRIGGERS the actual PACT posting.",
  'GitHub shows "done" but nothing in PACT? Open the step log for that job (stored in the database) — it names the exact step that failed.',
  "Timeouts: the background job caps at 25 minutes and each single click fails after 20 seconds, so it never hangs silently.",
  "Vendor / product not found is almost always a master-data gap in PACT (add it there and retry), not a dashboard bug.",
];

function PactFlowDoc({ onClose }: { onClose: () => void }) {
  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal flowmodal">
        <div className="phead">
          <span className="pbadge"><Icon n="file" size={15} /></span>
          <div className="pttl">
            <h2>PACT Flow Guide</h2>
            <div className="sub">How the dashboard and PACT work together — the steps, and the logic behind each one — for anyone on the team.</div>
          </div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        <div className="flowbody">
          <div className="flowintro">
            <h3><Icon n="shield" size={15} /> How the whole thing works (in plain words)</h3>
            <ol>
              {FLOW_ARCH.map((a, i) => <li key={i}>{a}</li>)}
            </ol>
            <p className="flowintro-note">Everything below shows each dashboard step, the matching PACT step that <b>Playwright</b> (the automation) performs, and a &ldquo;How it works&rdquo; note explaining the logic behind that click.</p>
          </div>
          <div className="flowcols-head">
            <span className="fch dash"><Icon n="file" size={14} /> On the dashboard</span>
            <span className="fch pact"><Icon n="upload" size={14} /> In PACT — what Playwright does</span>
          </div>
          {FLOW_STEPS.map((st) => (
            <div className="flowrow" key={st.n}>
              <span className="flownum">{st.n}</span>
              <div className="flowpair">
                <div className="flowcell dash">
                  <div className="fct">{st.dash.t}</div>
                  <div className="fcd">{st.dash.d}</div>
                </div>
                <div className="flowarrow"><Icon n="arrowRight" size={16} /></div>
                <div className="flowcell pact">
                  <div className="fct">{st.pact.t}</div>
                  <div className="fcd">{st.pact.d}</div>
                </div>
              </div>
              <div className="flowhow"><Icon n="file" size={13} /><span>{st.how}</span></div>
              {st.notes.length > 0 && (
                <ul className="flownotes">
                  {st.notes.map((nt, i) => <li key={i}>{nt}</li>)}
                </ul>
              )}
            </div>
          ))}
          <div className="flowgotchas">
            <h3><Icon n="alert" size={15} /> Gotchas &amp; troubleshooting</h3>
            <ul>
              {FLOW_GOTCHAS.map((g, i) => <li key={i}>{g}</li>)}
            </ul>
          </div>
        </div>
        <div className="pfoot">
          <span className="pstatus ok"><Icon n="shield" size={16} />Living document — kept in sync with the Playwright automation</span>
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

function SupplierMaster({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("");
  const ql = q.trim().toLowerCase();
  const all = ALL_SUPPLIERS;
  const rows = useMemo(() => {
    if (!ql) return all;
    return all.filter((s) => (s.name + " " + s.gstin + " " + s.city + " " + s.code).toLowerCase().includes(ql));
  }, [ql, all]);
  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal">
        <div className="phead">
          <span className="pbadge"><Icon n="mail" size={15} /></span>
          <div className="pttl">
            <h2>PACT Supplier Master</h2>
            <div className="sub">{all.length.toLocaleString("en-IN")} suppliers · bills are matched against this (GST first, then name)</div>
          </div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        <div className="pmsearch">
          <Icon n="search" size={15} />
          <input placeholder="Search name, GSTIN or city…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <span className="pmcount">{rows.length === all.length ? all.length : `${rows.length} of ${all.length}`} shown</span>
        </div>
        <div className="pmbody">
          <table className="pmtable">
            <thead><tr><th>#</th><th>Supplier Name</th><th>GSTIN</th><th>City</th><th>Phone</th><th>Email</th></tr></thead>
            <tbody>
              {rows.map((s, i) => (
                <tr key={s.code + i}>
                  <td className="n">{i + 1}</td>
                  <td className="nm">{s.name}</td>
                  <td className="lv">{s.gstin || "—"}</td>
                  <td>{s.city || "—"}</td>
                  <td>{s.phone || "—"}</td>
                  <td>{s.email || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <div className="pmmore">No suppliers match that search.</div>}
        </div>
        <div className="pfoot">
          <span className="pstatus ok"><Icon n="shield" size={16} />Read-only · from your PACT supplier ledger export</span>
          <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// Checkbox that also supports an indeterminate ("some selected") state.
function TriCheck({ state, onChange, title }: { state: "all" | "some" | "none"; onChange: () => void; title?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = state === "some"; }, [state]);
  return <input ref={ref} type="checkbox" className="pmchk" checked={state === "all"} onChange={onChange} title={title} onClick={(e) => e.stopPropagation()} />;
}

// A single product row, memoised so ticking one checkbox never re-renders the
// whole (2k-row) list — only the row whose `checked` actually changed.
const PMRow = React.memo(function PMRow({ p, idx, checked, onToggle }: { p: (typeof CATALOG)[number]; idx: number; checked: boolean; onToggle: (code: string) => void }) {
  const code = p.code || p.name;
  const lvl = (["L1", "L2", "L3"] as const).filter((k) => p.levels[k]).map((k) => `${k}:${p.levels[k].u}${p.levels[k].s != null ? ` (${p.levels[k].s})` : ""}`).join("  ");
  return (
    <tr className={checked ? "pmrow pmsel" : "pmrow"} onClick={() => onToggle(code)}>
      <td className="pmchkc"><input type="checkbox" className="pmchk" checked={checked} onChange={() => onToggle(code)} onClick={(e) => e.stopPropagation()} /></td>
      <td className="n">{idx}</td>
      <td className="nm">{p.name}<span className="pmcode"> · {p.code || "—"}</span></td>
      <td>{p.units.join(", ") || "—"}</td>
      <td>{p.printLevel || "—"}</td>
      <td className="lv">{lvl || "—"}</td>
    </tr>
  );
});

const PM_GROUP_ORDER = ["Finished Goods", "Work In Progress", "Semi Process", "Raw Material", "Packing Materials"];
const PM_UNCAT = "Uncategorised";
const pmCsv = (s: string | number) => `"${String(s == null ? "" : s).replace(/"/g, '""')}"`;

function ProductMaster({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("");
  const ql = q.trim().toLowerCase();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set()); // groups start collapsed (fast first paint)
  const [view, setView] = useState<"list" | "inv">("list");

  // live-inventory sync state
  const [inv, setInv] = useState<SoIndex>({});
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [note, setNote] = useState("");
  // Local working edits to batch qty / rate, keyed `${code}|${batchIndex}`.
  const [edits, setEdits] = useState<Record<string, { qty: number; rate: string }>>({});
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  const codeOf = (p: (typeof CATALOG)[number]) => (p.code || p.name);
  const groupOf = (p: (typeof CATALOG)[number]) => ((p.group && String(p.group).trim()) || PM_UNCAT);
  const nf = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-IN");

  const filtered = useMemo(() =>
    ql ? CATALOG.filter((p) => p.name.toLowerCase().includes(ql) || String(p.code || "").toLowerCase().includes(ql) || groupOf(p).toLowerCase().includes(ql)) : CATALOG.slice(),
    [ql, catalogVersion()]); // eslint-disable-line react-hooks/exhaustive-deps

  // Group the filtered rows, ordered by the production flow (Uncategorised last).
  const groups = useMemo(() => {
    const m = new Map<string, (typeof CATALOG)[number][]>();
    for (const p of filtered) { const g = groupOf(p); const arr = m.get(g) || []; if (!m.has(g)) m.set(g, arr); arr.push(p); }
    const names = Array.from(m.keys()).sort((a, b) => {
      const aa = a === PM_UNCAT, ba = b === PM_UNCAT;
      if (aa !== ba) return aa ? 1 : -1;
      const ai = PM_GROUP_ORDER.indexOf(a), bi = PM_GROUP_ORDER.indexOf(b);
      if (ai !== bi) return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
      return a.localeCompare(b);
    });
    return names.map((name) => ({ name, items: m.get(name)! }));
  }, [filtered]); // eslint-disable-line react-hooks/exhaustive-deps

  const searching = ql.length > 0;

  // ---- selection ----
  const selCount = sel.size;
  const allCodes = useMemo(() => filtered.map((p) => p.code || p.name), [filtered]);
  const countIn = (items: (typeof CATALOG)[number][]) => { let n = 0; for (const p of items) if (sel.has(codeOf(p))) n++; return n; };
  const stateOf = (items: (typeof CATALOG)[number][]): "all" | "some" | "none" => {
    if (!items.length) return "none"; const n = countIn(items); return n === 0 ? "none" : n === items.length ? "all" : "some";
  };
  const allState: "all" | "some" | "none" = (() => {
    if (!allCodes.length) return "none"; let n = 0; for (const c of allCodes) if (sel.has(c)) n++;
    return n === 0 ? "none" : n === allCodes.length ? "all" : "some";
  })();
  const onToggle = useCallback((code: string) => setSel((s) => { const n = new Set(s); if (n.has(code)) n.delete(code); else n.add(code); return n; }), []);
  const toggleGroup = (items: (typeof CATALOG)[number][]) => setSel((s) => {
    const n = new Set(s); const codes = items.map((p) => p.code || p.name); const every = codes.every((c) => n.has(c));
    for (const c of codes) { if (every) n.delete(c); else n.add(c); } return n;
  });
  const toggleAll = () => setSel((s) => {
    const n = new Set(s); const every = allCodes.every((c) => n.has(c));
    for (const c of allCodes) { if (every) n.delete(c); else n.add(c); } return n;
  });
  const clearSel = () => setSel(new Set());
  const toggleExpand = (name: string) => setExpanded((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });

  // ---- inventory sync ----
  const fmtSynced = (iso: string | null) => {
    if (!iso) return ""; const d = new Date(iso); const mins = Math.round((Date.now() - d.getTime()) / 60000);
    if (mins <= 0) return "just now"; if (mins === 1) return "1 min ago"; if (mins < 60) return mins + " min ago";
    return d.toLocaleString("en-IN");
  };
  const loadLatest = async (): Promise<string | null> => {
    if (!supabase) { setNote("Live inventory isn't configured for this dashboard yet."); return null; }
    const { data, error } = await supabase.from("inventory_snapshots")
      .select("synced_at,products,batches,data").eq("status", "ok")
      .order("synced_at", { ascending: false }).limit(1).maybeSingle();
    if (error || !data) return null;
    const { idx } = soIndexFromRows((data.data as Array<Record<string, unknown>>) || []);
    setInv(idx); setSyncedAt(data.synced_at as string); return data.synced_at as string;
  };
  const syncInventory = async () => {
    if (!selCount) return;
    setView("inv"); setSyncing(true);
    setNote("Pulling the latest stock for the selected items from PACT (about 1–2 min). Showing the last synced figures meanwhile.");
    const before = await loadLatest();
    try {
      const r = await fetch("/api/sync-inventory", { method: "POST" });
      const j = await r.json().catch(() => ({} as { ok?: boolean; error?: string }));
      if (!r.ok || !j.ok) { setNote("Couldn't start a fresh sync" + (j.error ? ": " + j.error : "") + ". Showing the last synced inventory."); setSyncing(false); return; }
      let tries = 0;
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = setInterval(async () => {
        tries++;
        const at = await loadLatest();
        if (at && at !== before) { setNote(""); setSyncing(false); if (pollRef.current) clearInterval(pollRef.current); }
        else if (tries > 50) { setNote("Sync is taking longer than usual — close and reopen the list to refresh."); setSyncing(false); if (pollRef.current) clearInterval(pollRef.current); }
      }, 3000);
    } catch { setNote("Sync trigger failed — showing the last synced inventory."); setSyncing(false); }
  };

  const selectedProducts = useMemo(() => CATALOG.filter((p) => sel.has(p.code || p.name)),[sel, catalogVersion()]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Real-time refresh: when a sync fires anywhere (same browser or another
  // device), /public/js/sync-refresh.js dispatches an 'ops-sync-update' event
  // on window with the list of changed reports. Pull a fresh inventory
  // snapshot the moment someone else's "Sync inventory from PACT" lands.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { changed?: string[] } | undefined;
      const changed = detail?.changed;
      if (changed && changed.includes("inventory")) {
        loadLatest();
      }
    };
    window.addEventListener("ops-sync-update", handler);
    return () => window.removeEventListener("ops-sync-update", handler);
    // loadLatest only closes over stable module-level `supabase` + stable
    // setState setters, so re-registration isn't needed between renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- editable working copy of the synced stock ----
  const ekey = (p: (typeof CATALOG)[number], bi: number) => codeOf(p) + "|" + bi;
  const getQty = (p: (typeof CATALOG)[number], bi: number, b: SoBatch) => { const e = edits[ekey(p, bi)]; return e ? e.qty : b.available; };
  const getRate = (p: (typeof CATALOG)[number], bi: number, b: SoBatch) => { const e = edits[ekey(p, bi)]; return e ? e.rate : b.rate; };
  const setQty = (p: (typeof CATALOG)[number], bi: number, b: SoBatch, v: string) =>
    setEdits((s) => ({ ...s, [ekey(p, bi)]: { qty: parseFloat(v) || 0, rate: (s[ekey(p, bi)]?.rate ?? b.rate) } }));
  const setRate = (p: (typeof CATALOG)[number], bi: number, b: SoBatch, v: string) =>
    setEdits((s) => ({ ...s, [ekey(p, bi)]: { qty: (s[ekey(p, bi)]?.qty ?? b.available), rate: v } }));
  const editCount = Object.keys(edits).length;
  const resetEdits = () => setEdits({});

  const exportCsv = () => {
    const head = ["Product code", "Product name", "Group", "Warehouse", "Batch", "Quantity", "Unit", "Rate", "Mfg", "Expiry", "Edited"];
    const lines = [head.join(",")];
    for (const p of selectedProducts) {
      const batches = inv[codeOf(p)] || inv[p.code || ""] || [];
      if (!batches.length) { lines.push([pmCsv(p.code || ""), pmCsv(p.name), pmCsv(groupOf(p)), "", "", "", "", "", "", "", ""].join(",")); continue; }
      batches.forEach((b, bi) => {
        const edited = !!edits[ekey(p, bi)];
        lines.push([pmCsv(p.code || ""), pmCsv(p.name), pmCsv(groupOf(p)), pmCsv(b.warehouse), pmCsv(b.batchNumber), getQty(p, bi, b), pmCsv(b.unit), pmCsv(getRate(p, bi, b)), pmCsv(b.mfg), pmCsv(b.exp), edited ? "yes" : ""].join(","));
      });
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob); const a = document.createElement("a");
    a.href = url; a.download = "selected-inventory.csv"; a.click(); URL.revokeObjectURL(url);
  };

  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal">
        <div className="phead">
          <span className="pbadge"><Icon n="file" size={15} /></span>
          <div className="pttl">
            <h2>PACT Product Master</h2>
            <div className="sub">{CATALOG.length.toLocaleString("en-IN")} products · grouped by PACT category · tick items or groups to sync stock</div>
          </div>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>

        {view === "inv" ? (
          <>
            <div className="pmsearch">
              <button className="pmbtn ghost" onClick={() => setView("list")}>← Back to selection</button>
              <span className="pmcount">{selectedProducts.length} item{selectedProducts.length === 1 ? "" : "s"} · {syncedAt ? "synced " + fmtSynced(syncedAt) : "no snapshot yet"}{syncing ? " · refreshing…" : ""}{editCount ? ` · ${editCount} edited` : ""}</span>
              <button className="pmbtn" disabled={syncing} onClick={syncInventory}><Icon n="refresh" size={14} /><span>{syncing ? "Syncing…" : "Sync again"}</span></button>
            </div>
            {note && <div className="pmnote">{note}</div>}
            <div className="pmnote info">Edit a batch&apos;s quantity or rate below to adjust it. These stay a local working copy — they are not written back to PACT yet. Use Export CSV to take them out.</div>
            <div className="pmbody">
              <table className="pmtable invtable">
                <thead><tr><th>Product</th><th>Warehouse</th><th>Batch</th><th>Quantity</th><th>Rate</th><th>Mfg</th><th>Expiry</th></tr></thead>
                <tbody>
                  {selectedProducts.map((p) => {
                    const batches = inv[codeOf(p)] || inv[p.code || ""] || [];
                    if (!batches.length) return (
                      <tr key={"np_" + codeOf(p)}><td className="nm">{p.name}<span className="pmcode"> · {p.code || "—"}</span></td><td className="dim" colSpan={6}>No stock in the latest PACT inventory</td></tr>
                    );
                    const tot = batches.reduce((a, b, bi) => a + (getQty(p, bi, b) || 0), 0);
                    return batches.map((b, bi) => (
                      <tr key={codeOf(p) + "_" + bi}>
                        {bi === 0 ? <td className="nm" rowSpan={batches.length}>{p.name}<span className="pmcode"> · {p.code || "—"}</span><div className="pmtot">{nf(tot)} {batches[0].unit} total</div></td> : null}
                        <td>{b.warehouse}</td>
                        <td>{b.batchNumber}</td>
                        <td className="lv"><input className={"pmqty" + (edits[ekey(p, bi)] ? " edited" : "")} inputMode="decimal" value={String(getQty(p, bi, b))} onChange={(e) => setQty(p, bi, b, e.target.value)} /> {b.unit}</td>
                        <td className="lv"><input className={"pmrate" + (edits[ekey(p, bi)] ? " edited" : "")} value={getRate(p, bi, b)} onChange={(e) => setRate(p, bi, b, e.target.value)} /></td>
                        <td className="lv">{b.mfg}</td>
                        <td className="lv">{b.exp}</td>
                      </tr>
                    ));
                  })}
                </tbody>
              </table>
            </div>
            <div className="pfoot">
              <span className="pstatus ok"><Icon n="shield" size={16} />Live stock for {selectedProducts.length} selected item{selectedProducts.length === 1 ? "" : "s"}{editCount ? ` · ${editCount} edit${editCount === 1 ? "" : "s"}` : ""}</span>
              {editCount ? <button className="pmlink" onClick={resetEdits}>reset edits</button> : null}
              <button className="pmbtn ghost" onClick={exportCsv}><Icon n="download" size={14} /><span>Export CSV</span></button>
              <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button>
            </div>
          </>
        ) : (
          <>
            <div className="pmsearch">
              <Icon n="search" size={15} />
              <input placeholder="Search product, code or category…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
              <span className="pmcount">{filtered.length === CATALOG.length ? CATALOG.length : `${filtered.length} of ${CATALOG.length}`} shown</span>
            </div>
            <div className="pmbody">
              <table className="pmtable pmselect">
                <thead><tr>
                  <th className="pmchkc"><TriCheck state={allState} onChange={toggleAll} title="Select all shown" /></th>
                  <th>#</th><th>Product Name</th><th>Purchase Units</th><th>Print level</th><th>Packaging levels</th>
                </tr></thead>
                <tbody>
                  {groups.flatMap((grp) => {
                    const open = searching || expanded.has(grp.name);
                    const nSel = countIn(grp.items);
                    const header = (
                      <tr className="pmgrp" key={"g_" + grp.name} onClick={() => toggleExpand(grp.name)}>
                        <td className="pmchkc"><TriCheck state={stateOf(grp.items)} onChange={() => toggleGroup(grp.items)} title={"Select all in " + grp.name} /></td>
                        <td colSpan={5}>
                          <span className={"pmchev" + (open ? " open" : "")}>▸</span>
                          <span className="pmgname">{grp.name}</span>
                          <span className="pmgcount">{grp.items.length} item{grp.items.length === 1 ? "" : "s"}{nSel ? ` · ${nSel} selected` : ""}</span>
                          {!open && <span className="pmghint">tap to open</span>}
                        </td>
                      </tr>
                    );
                    if (!open) return [header];
                    const rows = grp.items.map((p, j) => (
                      <PMRow key={(p.code || p.name) + "_" + j} p={p} idx={j + 1} checked={sel.has(p.code || p.name)} onToggle={onToggle} />
                    ));
                    return [header, ...rows];
                  })}
                </tbody>
              </table>
            </div>
            <div className="pfoot">
              {selCount > 0
                ? <span className="pstatus ok"><Icon n="shield" size={16} />{selCount} selected <button className="pmlink" onClick={clearSel}>clear</button></span>
                : <span className="pstatus"><Icon n="shield" size={16} />Open a group, tick items (or a whole group), then sync their stock</span>}
              <button className="pmbtn so" disabled={!selCount} onClick={syncInventory}><Icon n="refresh" size={14} /><span>Sync inventory{selCount ? ` (${selCount})` : ""}</span></button>
              <button className="btn btn-ghost" style={{ padding: "10px 15px" }} onClick={onClose}>Close</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}


/* On-screen keyboard (owner 2026-12-16: "for touch screens, when you tap a search box the keyboard
   opens"). Appears only after a TOUCH tap on a text / number box inside a Stock Inward window
   (Add bill, Upload to PACT, the party / product search lists). Mouse and keyboard users never see it.
   Windows' own touch keyboard is kept away (inputMode "none") so only this one shows. */
function OnScreenKeyboard() {
  const [target, setTarget] = useState<HTMLInputElement | null>(null);
  const [shift, setShift] = useState(false);
  const [dock, setDock] = useState<"bottom" | "top">("bottom");
  const boxRef = useRef<HTMLDivElement | null>(null);
  // While open: the Stock Inward window uses only the screen above (or below) the keyboard and can be
  // scrolled there, the typed-in box is kept in view, and dropdown lists open where they fit.
  useEffect(() => {
    const root = document.documentElement;
    const w = window as unknown as { __osk?: { top: number; bottom: number } };
    if (!target) { root.classList.remove("osk-open"); root.style.removeProperty("--osk-top"); root.style.removeProperty("--osk-bottom"); delete w.__osk; window.dispatchEvent(new Event("resize")); return; }
    const apply = () => {
      const h = boxRef.current ? boxRef.current.getBoundingClientRect().height : 280;
      root.classList.add("osk-open");
      root.style.setProperty("--osk-top", dock === "top" ? `${h}px` : "0px");
      root.style.setProperty("--osk-bottom", dock === "bottom" ? `${h}px` : "0px");
      w.__osk = dock === "top" ? { top: h, bottom: window.innerHeight } : { top: 0, bottom: window.innerHeight - h };
      window.dispatchEvent(new Event("resize"));   // dropdown lists re-place themselves
      try { target.scrollIntoView({ block: "center", behavior: "smooth" }); } catch { /* old browser */ }
    };
    const t = setTimeout(apply, 30);
    return () => clearTimeout(t);
  }, [target, dock]);
  const lastPointer = useRef<string>("mouse");
  useEffect(() => {
    const onPtr = (e: PointerEvent) => { lastPointer.current = e.pointerType || "mouse"; };
    const usable = (el: EventTarget | null): el is HTMLInputElement =>
      el instanceof HTMLInputElement && ["text", "search", "number", "tel", ""].includes(el.type) && !el.readOnly && !el.disabled
      && !!el.closest(".pmodal, .cbx-pop, .overlay");
    const onFocus = (e: FocusEvent) => {
      if (!usable(e.target)) return;
      if (lastPointer.current !== "touch" && !window.matchMedia("(pointer: coarse)").matches) return;
      const el = e.target as HTMLInputElement;
      el.inputMode = "none";
      setTarget(el);
    };
    const onBlurCheck = () => setTimeout(() => {
      const a = document.activeElement;
      if (!usable(a)) setTarget((t) => (t && document.body.contains(t) && document.activeElement === t ? t : null));
    }, 150);
    document.addEventListener("pointerdown", onPtr, true);
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("focusout", onBlurCheck, true);
    return () => { document.removeEventListener("pointerdown", onPtr, true); document.removeEventListener("focusin", onFocus, true); document.removeEventListener("focusout", onBlurCheck, true); };
  }, []);
  if (!target || !document.body.contains(target)) return null;
  const numeric = target.type === "number";
  const put = (v: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(target, v);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const press = (k: string) => {
    const v = target.value || "";
    if (k === "⌫") put(v.slice(0, -1));
    else if (k === "Clear") put("");
    else if (k === "Done") { target.blur(); setTarget(null); }
    else if (k === "Shift") setShift((x) => !x);
    else if (k === "Move") setDock((d) => (d === "bottom" ? "top" : "bottom"));
    else if (k === "Space") put(v + " ");
    else { put(v + (shift ? k.toUpperCase() : k)); if (shift) setShift(false); }
    target.focus();
  };
  const rows = numeric
    ? [["7", "8", "9"], ["4", "5", "6"], ["1", "2", "3"], [".", "0", "⌫"], ["Move", "Clear", "Done"]]
    : [["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"], ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"], ["a", "s", "d", "f", "g", "h", "j", "k", "l", "/"],
       ["Shift", "z", "x", "c", "v", "b", "n", "m", "-", "⌫"], ["Move", "Clear", "Space", ".", "Done"]];
  return createPortal(
    <div data-osk="1" ref={boxRef} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}
      style={{ position: "fixed", left: 0, right: 0, ...(dock === "bottom" ? { bottom: 0 } : { top: 0 }), zIndex: 100000, background: "#1f2937", padding: "8px 8px 12px", boxShadow: "0 -6px 24px rgba(0,0,0,.25)", touchAction: "manipulation" }}>
      <div style={{ maxWidth: numeric ? 360 : 980, margin: "0 auto", display: "flex", flexDirection: "column", gap: 6 }}>
        {rows.map((r, i) => (
          <div key={i} style={{ display: "flex", gap: 6 }}>
            {r.map((k) => (
              <button key={k} type="button" onClick={() => press(k)}
                style={{ flex: k === "Space" ? 4 : k === "Done" || k === "Clear" || k === "Shift" || k === "Move" ? 1.6 : 1, height: 48, borderRadius: 8, border: 0, fontSize: 20, fontWeight: 600,
                         background: k === "Done" ? "#1E8E5A" : k === "Shift" && shift ? "#3b82f6" : "#374151", color: "#fff" }}>
                {k === "Space" ? "space" : k === "Move" ? (dock === "bottom" ? "↑ Move up" : "↓ Move down") : k.length === 1 && shift ? k.toUpperCase() : k}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>,
    document.body
  );
}


/* ---- 50 x 50 mm Stock Inward stickers (owner 2026-12-16) ----
   Printed by THIS page in the user's own Chrome with window.print(), exactly like the WIP page prints its
   slip: no extension, any laptop. Chrome keeps the printer you chose last time (pick the sticker printer
   once, paper 50 x 50 mm, margins None). One sticker per pack: product, PACT code, PACT batch number as a
   Code 128 barcode, Mfg / Exp, pack size, party and the STI voucher. */
const C128 = ["212222","222122","222221","121223","121322","131222","122213","122312","132212","221213","221312","231212","112232","122132","122231","113222","123122","123221","223211","221132","221231","213212","223112","312131","311222","321122","321221","312212","322112","322211","212123","212321","232121","111323","131123","131321","112313","132113","132311","211313","231113","231311","112133","112331","132131","113123","113321","133121","313121","211331","231131","213113","213311","213131","311123","311321","331121","312113","312311","332111","314111","221411","431111","111224","111422","121124","121421","141122","141221","112214","112412","122114","122411","142112","142211","241211","221114","413111","241112","134111","111242","121142","121241","114212","124112","124211","411212","421112","421211","212141","214121","412121","111143","111341","131141","114113","114311","411113","411311","113141","114131","311141","411131","211412","211214","211232","2331112"];
function code128Svg(text: string, heightMm = 9): string {
  const vals: number[] = [104];   // Start B
  for (const ch of text) { const c = ch.charCodeAt(0); vals.push(c >= 32 && c <= 126 ? c - 32 : 0); }
  let sum = vals[0]; for (let i = 1; i < vals.length; i++) sum += vals[i] * i;
  vals.push(sum % 103); vals.push(106);
  const pattern = vals.map((v) => C128[v]).join("");
  let x = 10, rects = "";   // 10-module quiet zone
  for (let i = 0; i < pattern.length; i++) { const w = +pattern[i]; if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${w}" height="10"/>`; x += w; }
  const total = x + 10;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} 10" preserveAspectRatio="none" style="width:46mm;height:${heightMm}mm;display:block">${rects}</svg>`;
}
function printSiStickers(b: Bill, counts: number[], after?: () => void) {
  const esc = (t: unknown) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
  const pages: string[] = [];
  b.items.forEach((it, i) => {
    const n = Math.max(0, Math.min(500, Math.floor(counts[i] || 0)));
    if (!n) return;
    const r = labelRowFor(it);
    const code = it.pactCode || (productByName(it.pactProduct || "")?.code ?? "");
    const batch = it.pactBatch || "";
    const pack = r.pkgSize && r.pkgUom ? `${r.pkgUom}` : "";
    for (let k = 1; k <= n; k++) pages.push(
      `<div class="sis">` +
      `<div class="sis-n">${esc(r.product)}</div>` +
      `<div class="sis-r"><b>${esc(code)}</b><span>${k}/${n}</span></div>` +
      (batch ? code128Svg(batch, 14) + `<div class="sis-b">${esc(batch)}</div>` : `<div class="sis-b">batch: not posted yet</div>`) +
      `<div class="sis-r"><span>Mfg ${esc(it.pactMfg || "")}</span><span>Exp ${esc(it.pactExp || "")}</span></div>` +
      `<div class="sis-r"><span>${esc(pack)}</span><span>${esc(it.pactDocNo || "")}</span></div>` +
      `<div class="sis-p">${esc(b.vendor)} · ${esc(b.invoice)}</div>` +
      `</div>`);
  });
  if (!pages.length) { if (after) after(); return; }
  const css = document.createElement("style");
  css.id = "siStickerCss";
  css.textContent = `@page{size:50mm 50mm;margin:0}
    #siStickers{display:none}
    @media print{body.sismode>*:not(#siStickers){display:none!important}body.sismode #siStickers{display:block}
      html,body{margin:0;padding:0;background:#fff}
      .sis{width:50mm;height:50mm;box-sizing:border-box;padding:2mm 2mm 1.5mm;page-break-after:always;break-after:page;overflow:hidden;font-family:Arial,Helvetica,sans-serif;color:#000;display:flex;flex-direction:column;justify-content:space-between}
      .sis:last-child{page-break-after:auto;break-after:auto}
      .sis-n{font-size:9.5pt;font-weight:700;line-height:1.12;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
      .sis-r{display:flex;justify-content:space-between;font-size:8pt;line-height:1.2}
      .sis-b{font-size:9pt;font-weight:700;text-align:center;letter-spacing:.2px}
      .sis-p{font-size:7pt;line-height:1.1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}}`;
  document.head.appendChild(css);
  let el = document.getElementById("siStickers");
  if (!el) { el = document.createElement("div"); el.id = "siStickers"; document.body.appendChild(el); }
  el.innerHTML = pages.join("");
  document.body.classList.add("sismode");
  let fired = false;
  const done = () => { if (fired) return; fired = true; document.body.classList.remove("sismode"); window.removeEventListener("afterprint", done); css.remove(); if (el) el.innerHTML = ""; if (after) after(); };
  window.addEventListener("afterprint", done);
  window.print();   // Chrome: blocks until the print dialog closes, then afterprint fires
  setTimeout(done, 1500);
}


// ---------------------------------------------------------------- PACT Stock Inward list (owner 2026-12-16)
// "Fetch all Stock Inward from PACT, see all bills entered in PACT, with a reprint sticker option."
// Read in a PACT window of this Chrome (PACT's own "List Of Stock Inward Reports Detailed"); the last
// list is kept in this browser so it opens at once. Reprint = PACT's own Save & Barcode on that voucher.
const SI_LIST_KEY = "si-pact-list-v1";
function PactSiListView({ bills, onClose }: { bills: Bill[]; onClose: () => void }) {
  const [data, setData] = useState<{ at: number; range: string; vouchers: PactSiVoucher[] } | null>(() => {
    try { const v = localStorage.getItem(SI_LIST_KEY); return v ? JSON.parse(v) : null; } catch { return null; }
  });
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("");
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [sup, setSup] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [lbl, setLbl] = useState<Record<string, string>>({});
  const [lblBusy, setLblBusy] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const t0 = useRef(0);
  const [, tick] = useState(0);
  useEffect(() => { if (!busy) return; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, [busy]);

  async function refresh() {
    const w = openPactWindow("Reading bills from PACT");
    if (!w) { setErr("Chrome blocked the PACT window. Click the pop-up icon at the right of the address bar, choose \"Always allow pop-ups\" for this site, and press it again."); return; }
    setErr(""); setBusy(true); t0.current = Date.now(); setStep("Opening PACT in this Chrome…");
    const r = await listInPact(w, setStep);
    setBusy(false);
    if (!r.ok || !r.vouchers) { setErr("Could not read PACT: " + (r.error || "no answer")); return; }
    const d = { at: Date.now(), range: r.range || "", vouchers: r.vouchers };
    setData(d); setPage(0);
    try { localStorage.setItem(SI_LIST_KEY, JSON.stringify(d)); } catch { /* too big for this browser: keep in memory */ }
  }

  async function reprint(v: PactSiVoucher) {
    if (lblBusy) return;
    if (!getLabelLayout()) { setLbl((m) => ({ ...m, [v.docNo]: "Not printed: choose the label layout at the top first" })); return; }
    if (labelPrinterMissing()) { setLbl((m) => ({ ...m, [v.docNo]: "Not printed: " + labelPrinterMissing() })); return; }
    const w = openPactWindow("Printing labels · " + v.docNo);
    if (!w) { setLbl((m) => ({ ...m, [v.docNo]: "Not printed: Chrome blocked the PACT window (allow pop-ups for this site)" })); return; }
    setLblBusy(v.docNo); const s0 = Date.now();
    setLbl((m) => ({ ...m, [v.docNo]: "Opening PACT in this Chrome…" }));
    const r = await runInPact(w, { jobId: `lbl-${v.docNo}-${s0}`, dryRun: false, mode: "labels", docNo: v.docNo, bill: { billNo: v.billNo, items: v.lines[0] ? [{ code: v.lines[0].code }] : [] } },
      (st) => setLbl((m) => ({ ...m, [v.docNo]: `${st} (${Math.round((Date.now() - s0) / 1000)} s)` })));
    setLblBusy(null);
    setLbl((m) => ({ ...m, [v.docNo]: r.ok && r.labels === "printed" ? `Labels ready for your sticker roll: choose the label printer and press Print (${Math.round((Date.now() - s0) / 1000)} s)` : "Not printed: " + (r.error || r.labels || "PACT stopped") }));
  }

  const dmyNum = (d: string) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || ""); return m ? Number(m[3] + m[2] + m[1]) : 0; };
  const isoNum = (d: string) => (d ? Number(d.replace(/-/g, "")) : 0);
  const inDash = useMemo(() => {
    const m = new Map<string, Bill>();
    bills.forEach((b) => { const v = billVoucher(b.items); if (v) m.set(v, b); });
    return m;
  }, [bills]);
  const all = data ? data.vouchers : [];
  const suppliers = useMemo(() => [...new Set(all.map((v) => v.supplier))].sort(), [all]);
  const ql = q.trim().toLowerCase();
  const list = all.filter((v) => {
    if (sup && v.supplier !== sup) return false;
    const dn = dmyNum(v.docDate);
    if (from && dn < isoNum(from)) return false;
    if (to && dn > isoNum(to)) return false;
    if (ql && !(v.docNo.toLowerCase().includes(ql) || (v.supplier || "").toLowerCase().includes(ql) || String(v.billNo || "").toLowerCase().includes(ql)
      || v.lines.some((l) => (l.code || "").toLowerCase().includes(ql) || (l.name || "").toLowerCase().includes(ql) || (l.batch || "").toLowerCase().includes(ql)))) return false;
    return true;
  });
  const totValue = list.reduce((a, v) => a + v.value, 0);
  const totLabels = list.reduce((a, v) => a + v.labels, 0);
  const PER = 50;
  const pages = Math.max(1, Math.ceil(list.length / PER));
  const shown = list.slice(page * PER, page * PER + PER);
  const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
  const ago = data ? Math.round((Date.now() - data.at) / 60000) : 0;
  const th: React.CSSProperties = { textAlign: "left", padding: "9px 10px", fontSize: 12, color: "#475467", fontWeight: 600, borderBottom: "1px solid #eaecf0", background: "#f9fafb", position: "sticky", top: 0, zIndex: 1 };
  const td: React.CSSProperties = { padding: "9px 10px", fontSize: 13, borderBottom: "1px solid #f2f4f7", verticalAlign: "top" };

  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal" style={{ maxWidth: 1240, width: "96vw", height: "92vh", display: "flex", flexDirection: "column" }}>
        <div className="phead">
          <span className="pbadge"><Icon n="inbox" size={15} /></span>
          <div className="pttl"><h2>Stock Inward in PACT</h2>
            <span className="sub">{data ? `${all.length.toLocaleString("en-IN")} vouchers · ${data.range} · read from PACT ${ago < 1 ? "just now" : ago < 60 ? `${ago} min ago` : new Date(data.at).toLocaleString("en-IN")}` : "Reading PACT…"}</span></div>
          <button className="pmbtn" style={{ marginLeft: "auto", marginRight: 8 }} disabled={busy} onClick={refresh}><Icon n="refresh" size={14} />{busy ? `Reading PACT… ${Math.round((Date.now() - t0.current) / 1000)} s` : "Refresh from PACT"}</button>
          <button className="mclose" onClick={onClose}><Icon n="x" size={16} /></button>
        </div>
        <div style={{ padding: "12px 20px 0", display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
          {[["Vouchers", list.length.toLocaleString("en-IN")], ["Suppliers", String(new Set(list.map((v) => v.supplier)).size)], ["Value", inr(totValue)], ["Labels (PACT)", totLabels.toLocaleString("en-IN")]].map(([k, v]) => (
            <div key={k} style={{ border: "1px solid #eaecf0", borderRadius: 10, padding: "10px 14px" }}>
              <div style={{ fontSize: 12, color: "#667085" }}>{k}</div><div style={{ fontSize: 20, fontWeight: 700, color: "#101828" }}>{v}</div>
            </div>))}
        </div>
        <div style={{ padding: "12px 20px", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder="Search voucher, bill no, supplier, product, batch…" style={{ flex: "1 1 280px", padding: "8px 10px", border: "1px solid #d0d5dd", borderRadius: 8 }} />
          <select value={sup} onChange={(e) => { setSup(e.target.value); setPage(0); }} style={{ padding: "8px 10px", border: "1px solid #d0d5dd", borderRadius: 8, maxWidth: 260 }}>
            <option value="">All suppliers</option>{suppliers.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
          <LabelLayoutSelect />
          <label style={{ fontSize: 13, color: "#475467" }}>From <input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0); }} style={{ padding: 6, border: "1px solid #d0d5dd", borderRadius: 8 }} /></label>
          <label style={{ fontSize: 13, color: "#475467" }}>To <input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(0); }} style={{ padding: 6, border: "1px solid #d0d5dd", borderRadius: 8 }} /></label>
          {(q || sup || from || to) && <button className="mini" onClick={() => { setQ(""); setSup(""); setFrom(""); setTo(""); setPage(0); }}>Clear</button>}
        </div>
        {(busy || err) && <div style={{ margin: "0 20px 10px", padding: "8px 12px", borderRadius: 8, fontSize: 13, background: err ? "#fef3f2" : "#f0f9ff", color: err ? "#b42318" : "#026aa2" }}>{err || step}</div>}
        <div style={{ flex: 1, overflow: "auto", margin: "0 20px", border: "1px solid #eaecf0", borderRadius: 10 }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>
              <th style={th}>Voucher</th><th style={th}>Date</th><th style={th}>Supplier</th><th style={th}>Bill no</th><th style={th}>Bill date</th>
              <th style={{ ...th, textAlign: "right" }}>Lines</th><th style={{ ...th, textAlign: "right" }}>Value</th><th style={{ ...th, textAlign: "right" }}>Labels</th><th style={th}>Dashboard</th><th style={th}></th>
            </tr></thead>
            <tbody>
              {shown.map((v) => {
                const isOpen = open === v.docNo;
                const d = inDash.get(v.docNo);
                return (
                  <Fragment key={v.docNo}>
                    <tr style={{ cursor: "pointer", background: isOpen ? "#f5faf5" : undefined, userSelect: "none" }} title="Double-click to see the items" onDoubleClick={() => setOpen(isOpen ? null : v.docNo)}>
                      <td style={{ ...td, fontWeight: 600, color: "#1E4221", whiteSpace: "nowrap" }}>{isOpen ? "▾ " : "▸ "}{v.docNo}</td>
                      <td style={{ ...td, whiteSpace: "nowrap" }}>{v.docDate}</td>
                      <td style={td}>{v.supplier}</td>
                      <td style={td}>{v.billNo}</td>
                      <td style={{ ...td, whiteSpace: "nowrap" }}>{v.billDate}</td>
                      <td style={{ ...td, textAlign: "right" }}>{v.lines.length}</td>
                      <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap" }}>{inr(v.value)}</td>
                      <td style={{ ...td, textAlign: "right" }}>{v.labels || "—"}</td>
                      <td style={td}>{d ? <span style={{ color: "#067647", fontSize: 12 }}>✓ bill {d.invoice}</span> : <span style={{ color: "#98a2b3", fontSize: 12 }}>PACT only</span>}</td>
                      <td style={{ ...td, whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                        <button className="btn btn-print" style={{ padding: "6px 10px", fontSize: 12 }} disabled={!!lblBusy} onClick={() => reprint(v)} title="PACT opens this voucher and presses Save & Barcode: the labels print on this PC's label printer">
                          <Icon n="printer" size={13} />{lblBusy === v.docNo ? "Printing…" : "Reprint labels"}</button>
                        {lbl[v.docNo] && <div style={{ fontSize: 11, marginTop: 4, maxWidth: 220, whiteSpace: "normal", color: /^Not|not running/.test(lbl[v.docNo]) ? "#b42318" : /Labels ready/.test(lbl[v.docNo]) ? "#067647" : "#475467" }}>{lbl[v.docNo]}</div>}
                      </td>
                    </tr>
                    {isOpen && <tr><td colSpan={10} style={{ padding: "4px 14px 14px", background: "#fcfdfc", borderBottom: "1px solid #eaecf0" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse" }}>
                        <thead><tr>{["Code", "Product", "Qty", "Base qty", "Batch", "Mfg", "Exp", "Labels", "Value"].map((h) => <th key={h} style={{ ...th, position: "static", background: "transparent", fontSize: 11 }}>{h}</th>)}</tr></thead>
                        <tbody>{v.lines.map((l, i) => (
                          <tr key={i}>
                            <td style={{ ...td, fontSize: 12 }}>{l.code}</td><td style={{ ...td, fontSize: 12 }}>{l.name}</td>
                            <td style={{ ...td, fontSize: 12, whiteSpace: "nowrap" }}>{l.qty} {l.unit} <span style={{ color: "#98a2b3" }}>{l.level}</span></td>
                            <td style={{ ...td, fontSize: 12, whiteSpace: "nowrap" }}>{l.baseQty} {l.baseUnit}</td>
                            <td style={{ ...td, fontSize: 12 }}>{l.batch || "—"}</td><td style={{ ...td, fontSize: 12 }}>{l.mfg}</td><td style={{ ...td, fontSize: 12 }}>{l.exp}</td>
                            <td style={{ ...td, fontSize: 12 }}>{l.labels || "—"}{l.packUnit && l.packUnit !== "-" ? ` × ${l.packUnit}` : ""}</td>
                            <td style={{ ...td, fontSize: 12, whiteSpace: "nowrap" }}>{inr(l.value)}</td>
                          </tr>))}</tbody>
                      </table>
                    </td></tr>}
                  </Fragment>
                );
              })}
              {!shown.length && <tr><td colSpan={10} style={{ ...td, textAlign: "center", color: "#667085", padding: 30 }}>{busy ? "Reading PACT…" : data ? "No voucher matches." : "Press Refresh from PACT."}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="pfoot" style={{ justifyContent: "space-between" }}>
          <span style={{ fontSize: 13, color: "#667085" }}>{list.length ? `${page * PER + 1}–${Math.min(list.length, page * PER + PER)} of ${list.length.toLocaleString("en-IN")}` : ""}</span>
          <span style={{ display: "flex", gap: 8 }}>
            <button className="mini" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>← Previous</button>
            <button className="mini" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>Next →</button>
          </span>
        </div>
      </div>
    </div>
  );
}


// Label layout (owner 2026-12-18): same choices as PACT's Actions > Barcode > Print Layout. The one
// picked here is picked in PACT before OK. Remembered in this Chrome.
function LabelLayoutSelect() {
  const [v, setV] = useState("");
  useEffect(() => { setV(getLabelLayout()); }, []);
  return (
    <label style={{ fontSize: 13, color: "#475467", display: "inline-flex", alignItems: "center", gap: 6 }} title="PACT > Actions > Barcode > Print Layout">
      Label layout
      <select value={v} onChange={(e) => { setV(e.target.value); setLabelLayout(e.target.value); }} style={{ padding: "7px 8px", border: "1px solid " + (v ? "#d0d5dd" : "#f04438"), borderRadius: 8 }}>
        <option value="">Choose…</option>
        {LABEL_LAYOUTS.map((x) => <option key={x} value={x}>{x}</option>)}
      </select>
      <StickerRollButton />
      <LabelPrinterSelect />
    </label>
  );
}

// Which label printer of the screen the labels go to (owner 2026-12-25): only the ones plugged into its USB now, read
// again every 10 s. One = taken by itself; two or more = a person picks, because only a person sees which roll is in which.
type LabelPrinters = { list: { serial: string; name: string; model: string }[]; chosen: string; ask: boolean; online?: boolean; screen?: string };
let LABEL_PRINTERS: LabelPrinters = { list: [], chosen: "", ask: false };
/** "" = go on; else what to do before printing. Said before PACT is opened, not a minute later. */
const labelPrinterMissing = () => {
  const c = LABEL_PRINTERS;
  return !c.ask || c.chosen ? "" : c.list.length ? "Choose the printer first (the \"Printer\" box)." : c.online ? `No label printer is plugged into ${c.screen} by USB. Plug it in, switch it on, and wait a minute.` : `${c.screen} is not answering. Open the Sukhna Print app on that screen.`;
};
function LabelPrinterSelect() {
  const [c, setC] = useState<LabelPrinters>(LABEL_PRINTERS);
  useEffect(() => {
    let live = true, busy = false;
    const read = () => { if (busy || document.hidden) return; busy = true; labelsLib().then((L) => L.printerChoices()).then((x) => { LABEL_PRINTERS = x; if (live) setC(x); }).catch(() => {}).finally(() => { busy = false; }); };
    read();
    const t = setInterval(read, 10000);
    window.addEventListener("si-label-sheet", read);
    return () => { live = false; clearInterval(t); window.removeEventListener("si-label-sheet", read); };
  }, []);
  if (!c.ask) return null;
  if (!c.list.length) return <span style={{ color: "#b42318", fontWeight: 600 }}>{c.online ? `No USB printer on ${c.screen}` : `${c.screen} is offline`}</span>;
  if (c.list.length === 1) return <span title={`Plugged into ${c.screen} by USB`} style={{ color: "#027a48", fontWeight: 600 }}>{c.list[0].name} ({c.list[0].model}) · USB</span>;
  return (
    <select aria-label="Label printer" title={`Label printers plugged into ${c.screen} by USB now`} value={c.chosen}
      onChange={(e) => { const v = e.target.value; LABEL_PRINTERS = { ...c, chosen: v }; setC(LABEL_PRINTERS); labelsLib().then((L) => L.savePrinter(v)); }}
      style={{ padding: "7px 8px", border: "1px solid " + (c.chosen ? "#d0d5dd" : "#f04438"), borderRadius: 8 }}>
      <option value="">Printer…</option>
      {c.list.map((p) => <option key={p.serial} value={p.serial}>{p.name} ({p.model}) · USB connected</option>)}
    </select>
  );
}

// Sticker roll (owner 2026-12-18): 50 x 50 mm two across, or 100 x 100 mm. One settings box for the whole
// site (/pact-labels.js), saved in this Chrome.
function StickerRollButton() {
  const [txt, setTxt] = useState("");
  useEffect(() => {
    let live = true;
    const read = () => labelsLib().then((L) => { if (live) setTxt(L.sheetText()); }).catch(() => {});
    read();
    window.addEventListener("si-label-sheet", read);
    return () => { live = false; window.removeEventListener("si-label-sheet", read); };
  }, []);
  return <button type="button" className="mini" title="Sticker size, how many across, gap and fine shift; print a test row" onClick={(e) => { e.preventDefault(); labelsLib().then((L) => L.openSheetSettings()); }}>Roll: {txt || "…"} ⚙</button>;
}


// ---------------------------------------------------------------- Stock Inward home (owner 2026-12-18)
// First page: two keys. "See all bills" = the vouchers in PACT (with print). "Add bill" = photo or manual.
function SiHome({ pending, onBills, onAdd, onInbox }: { pending: number; onBills: () => void; onAdd: () => void; onInbox: () => void }) {
  useEffect(() => { siReport(); }, []);
  useEffect(() => { labelsLib().catch(() => {}); }, []);   // also before the stamp checks: a posting, and its Cancel, wait for this file
  // Screens: start the kept PACT now (hidden, logs in by itself) so Print labels does not wait for PACT to load.
  useEffect(() => { let n = 0; const t = setInterval(() => { if ((window as any).SukhnaPactPanel || ++n > 20) { clearInterval(t); warmPact(); } }, 500); return () => clearInterval(t); }, []);
  return (
    <div className="content" style={{ maxWidth: 980, margin: "0 auto", paddingTop: 36 }}>
      <h1 style={{ fontSize: 26, margin: "0 0 4px", color: "#101828" }}>Purchases &amp; GRN</h1>
      <p style={{ margin: "0 0 26px", color: "#667085" }}>Stock Inward: bills received at the factory, posted in PACT, with their labels.</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 18 }}>
        <button className="sicard big" onClick={onBills}>
          <span className="sicard-ic"><Icon n="inbox" size={26} /></span><b>See all bills</b>
          <span>Every Stock Inward in PACT for the last 15 days. Search a voucher and print its labels.</span>
        </button>
        <button className="sicard big" onClick={onAdd}>
          <span className="sicard-ic"><Icon n="plus" size={26} /></span><b>Add bill</b>
          <span>From a photo of the bill, or typed in manually. Posted in PACT from here.</span>
        </button>
      </div>
      <button className="mini" style={{ marginTop: 22 }} onClick={onInbox}>Bills entered here{pending ? ` · ${pending} waiting to post` : ""} →</button>
    </div>
  );
}

// "See all bills": Stock Inward vouchers from PACT's "List Of Stock Inward Reports Detailed" (the synced
// copy the Rate dashboard uses, /api/si-list), last 15 days, shown at once. Print = open PACT in this
// Chrome, SEARCH that voucher number, check it is the one on screen, then Barcode with the chosen layout.
type SiVoucher = { gone?: boolean; key?: string /* "bill-12": a bill of this dashboard, not a voucher */; docNo: string; date: string; supplier: string; billNo: string; value: number; lines: { code: string; name: string; uom?: string; qty?: number; baseQty: number; rate: number; value: number; batch?: string; labels?: number | null; mfg?: string; exp?: string; pack?: string }[] };
const SI_BILLS_KEY = "si-bills-v1";
// Preview of a voucher (owner 2026-12-24): the scanned bill on the left, what is in PACT on the right.
// `own` = a bill of this dashboard with no voucher in the list: everything shown is from the bill itself.
function VoucherPreview({ v, found, photo, own, onPhoto, onClose }: { v: SiVoucher; found: Found<Bill> | null; photo: string; own?: Bill; onPhoto: (f: File) => Promise<string>; onClose: () => void }) {
  const url = photo || found?.bill.scanUrl || "";
  const fromBill = !photo && found ? found : null;   // the picture (if any) comes from a bill in this dashboard
  const postedAs = fromBill && !fromBill.sure ? fromBill.bill.items.find((i) => i.pactDocNo)?.pactDocNo : "";
  const pick = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [perr, setPerr] = useState("");
  const add = async (f?: File | null) => {
    if (!f || saving) return;
    setPerr("");
    if (!/^image\/(jpeg|png|webp)$|^application\/pdf$/.test(f.type)) { setPerr("Choose a photo (JPG, PNG) or a PDF."); return; }
    setSaving(true);
    setPerr(await onPhoto(f));
    setSaving(false);
  };
  const [file, setFile] = useState<File | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFile(null); setFailed(false);
    if (!url) return;
    let on = true;
    fetch(url.split("#")[0]).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.blob(); })
      .then((b) => { if (on) setFile(new File([b], decodeURIComponent(url.split(/[?#]/)[0].split("/").pop() || "bill"), { type: b.type })); })
      .catch(() => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [url]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".bepv.max")) onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const money = (n: number) => "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const info: [string, string][] = own ? [["Supplier", v.supplier], ["Bill no", own.invoice], ["Bill date", own.dateFull], ["Total with GST", money(own.grandTotal)], ["PACT", v.docNo]]
    : [["Supplier", v.supplier], ["Bill no in PACT", v.billNo || "—"], ["PACT date", v.date.split("-").reverse().join("/")], ["Value in PACT", money(v.value)],
    ...(found ? [["Bill no on the bill", found.bill.invoice], ["Bill date", found.bill.dateFull], ["Bill total with GST", money(found.bill.grandTotal)]] as [string, string][] : [])];
  return (
    <div className="overlay show" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pmodal beside look" role="dialog" aria-label={"Bill of " + v.docNo}>
        <div className="phead">
          <span className="pbadge"><Icon n="eye" size={15} /></span>
          <div className="pttl"><h2>{own ? `${v.supplier} · ${own.invoice}` : v.docNo}</h2></div>
          <input ref={pick} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden onChange={(e) => { add(e.target.files?.[0]); e.target.value = ""; }} />
          {url && !own && !fromBill?.sure && <button className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: 12 }} disabled={saving} onClick={() => pick.current?.click()}><Icon n="image" size={13} />{saving ? "Saving…" : "Change photo / PDF"}</button>}
          <button className="mclose" onClick={onClose} aria-label="Close"><Icon n="x" size={16} /></button>
        </div>
        <div className="pbody">
          {!url && own && <div className="nopic" style={{ cursor: "default" }}><Icon n="image" size={34} /><b>No picture of this bill</b><small>It was added without a photo.</small></div>}
          {!url && !own && <button type="button" className="nopic" disabled={saving} onClick={() => pick.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files?.[0]); }}>
            <Icon n="image" size={34} /><b>{saving ? "Saving the picture…" : "Add photo / PDF of this bill"}</b>
            <small>No picture of this bill is saved yet. Click here or drop the file. After that, Preview shows it to everyone.</small>
          </button>}
          {url && (file ? <BillPreview file={file} page={Number(/#page=(\d+)/.exec(url)?.[1] || 1)} startOpen />
            : <div className="bepv"><div className="mailbox-e">{failed ? "The scan could not be loaded. Check the internet connection and open it again." : "Loading the bill…"}</div></div>)}
          <div className="bedata">
            {perr && <div className="perr" style={{ marginTop: 0 }}><Icon n="alert" size={14} />{perr}</div>}
            {url && fromBill && !fromBill.sure && <div className="perr" style={{ marginTop: 0, background: "#fff7ed", color: "#b45309", borderColor: "#fed7aa" }}><Icon n="alert" size={14} />Found by supplier and bill number. Check that it is the same bill.{postedAs ? ` It was also posted as ${postedAs}.` : ""}</div>}
            <div className="pmeta" style={{ borderRadius: 12, border: "1px solid var(--border)" }}>{info.map(([k, x]) => <div className="pmi" key={k}><span className="pmk">{k}</span><span className="pmv">{x}</span></div>)}</div>
            <div style={{ overflowX: "auto" }}><table className="lbltbl">
              <thead><tr><th>{own ? "Item on the bill" : "Item in PACT"}</th><th>Qty</th><th>Unit</th><th>Batch</th><th>Labels</th><th>Value</th></tr></thead>
              <tbody>{v.lines.map((l, i) => <tr key={i}><td className="nm">{l.name}</td><td className="tnum">{fmtQty(l.uom && l.qty != null ? l.qty : l.baseQty)}</td><td>{l.uom || "base"}</td><td>{l.batch || "—"}</td><td className="tnum">{l.labels ?? "—"}</td><td className="tnum">{money(l.value)}</td></tr>)}</tbody>
            </table></div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The bill's photo in the list; with the mouse on it the whole bill shows large, no click (owner 2026-12-24). The storage makes the smaller copies. */
function BillThumb({ url, onOpen }: { url: string; onOpen: () => void }) {
  const [bad, setBad] = useState(false);
  const file = url.split("#")[0], pdf = /\.pdf$/i.test(file);
  const copy = (w: number, q: number) => file.includes("/storage/v1/object/public/") ? file.replace("/storage/v1/object/public/", "/storage/v1/render/image/public/") + `?width=${w}&height=${Math.round(w * 1.4)}&resize=contain&quality=${q}` : file;
  const small = copy(240, 60);
  const [left, setLeft] = useState(0);   // left edge of the small photo while the large one shows beside it
  const [pdfUrl, setPdfUrl] = useState("");
  const wait = useRef<ReturnType<typeof setTimeout>>();
  const hide = () => { clearTimeout(wait.current); setLeft(0); };
  useEffect(() => () => clearTimeout(wait.current), []);
  useEffect(() => {
    if (!left) return;
    const off = () => setLeft(0);
    window.addEventListener("scroll", off, true);
    return () => window.removeEventListener("scroll", off, true);
  }, [left]);
  useEffect(() => {
    if (!left || !pdf) return;
    let on = true, made = "";
    fetch(file).then((r) => (r.ok ? r.blob() : Promise.reject())).then((b) => { if (on) { made = URL.createObjectURL(new Blob([b], { type: "application/pdf" })); setPdfUrl(made); } }).catch(() => { if (on) setBad(true); });
    return () => { on = false; setPdfUrl(""); if (made) URL.revokeObjectURL(made); };
  }, [left, pdf, file]);
  const page = /#page=(\d+)/.exec(url)?.[1] || "1";
  return (<>
    {left > 0 && !(bad && !pdf) && createPortal(
      <div className="bigbill" style={{ position: "fixed", top: 12, bottom: 12, right: window.innerWidth - left + 12, width: Math.min(760, left - 24), zIndex: 90, pointerEvents: "none", background: "#fff", border: "1px solid #d0d5dd", borderRadius: 12, boxShadow: "0 18px 50px rgba(16,24,40,.35)", padding: 8, display: "grid", placeItems: "center", fontSize: 13, color: "#667085" }}>
        {pdf ? (pdfUrl ? <iframe src={`${pdfUrl}#page=${page}&view=Fit&toolbar=0&navpanes=0`} title="The bill" style={{ width: "100%", height: "100%", border: 0 }} /> : bad ? "The bill could not be loaded." : "Loading the bill…")
          /* the small copy fills the space until the large one is there */
          : <div role="img" aria-label="The bill, large" style={{ width: "100%", height: "100%", background: `url("${copy(1200, 75)}") center/contain no-repeat, url("${small}") center/contain no-repeat` }} />}
      </div>, document.body)}
    <button type="button" onClick={() => { hide(); onOpen(); }} onPointerEnter={(e) => { if (e.pointerType !== "mouse") return; const x = e.currentTarget.getBoundingClientRect().left; if (x > 300) wait.current = setTimeout(() => setLeft(x), 150); }} onPointerLeave={hide} aria-label="See the picture of the bill" style={{ width: 96, height: 124, flex: "none", padding: 0, border: "1px solid #d0d5dd", borderRadius: 8, background: "#f2f4f7", overflow: "hidden", cursor: "zoom-in", display: "grid", placeItems: "center", fontSize: 11, fontWeight: 700, color: "#b42318" }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {pdf ? "PDF" : bad ? <Icon n="image" size={18} /> : <img src={small} alt="" loading="lazy" onError={() => setBad(true)} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top" }} />}
    </button>
  </>);
}

type ManyRow = { id: string; file: File; page: number; state: "reading" | "saved" | "choose" | "had" | "failed"; text: string; docNo?: string; first?: string[] };

/** Many bill photos / PDFs at once: each page is read and put on its voucher; what is not certain is chosen by a person. */
function ManyPictures({ vouchers, hasPic, onPhoto, onClose, files }: { vouchers: SiVoucher[]; hasPic: (docNo: string) => boolean; onPhoto: (docNo: string, f: File, page: number) => Promise<string>; onClose: () => void; files: File[] }) {
  const [rows, setRows] = useState<ManyRow[]>([]);
  const [busy, setBusy] = useState(true);
  const put = (r: ManyRow) => setRows((l) => (l.some((x) => x.id === r.id) ? l.map((x) => (x.id === r.id ? r : x)) : [...l, r]));
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const given = new Set<string>();   // vouchers that got a picture in this run
    const readPage = async (file: File, at: number, page: number, body: object): Promise<number> => {
      const row = { id: at + "-" + page, file, page };
      put({ ...row, state: "reading", text: "Reading…" });
      try {
        const j = await (await fetch("/api/extract-bill", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, page }) })).json();
        const x = j.bill, pages = Number(j.pages) || 1;
        if (!j.ok || !(x?.vendor || x?.invoice)) { put({ ...row, state: "choose", text: "Could not be read" }); return pages; }
        const name = pactSupplierOf({ ...x, vendor: x.vendor || "" });
        const m = vouchersOfBill({ vendor: x.vendor || "", invoice: x.invoice || "", date: x.invoiceDate || "", totals: [Number(x.taxable) || 0, Number(x.grandTotal) || 0] }, vouchers, name);
        const says = `${name || "Supplier not read"} · bill ${x.invoice || "not read"}`;
        if (m.sure.length !== 1) { put({ ...row, state: "choose", text: says, first: [...m.sure, ...m.likely].map((v) => v.docNo) }); return pages; }
        const docNo = m.sure[0].docNo;
        if (hasPic(docNo) || given.has(docNo)) { put({ ...row, state: "had", text: says, docNo }); return pages; }
        given.add(docNo);
        const bad = await onPhoto(docNo, file, page);
        if (bad) given.delete(docNo);
        put(bad ? { ...row, state: "failed", text: bad } : { ...row, state: "saved", text: says, docNo });
        return pages;
      } catch { put({ ...row, state: "choose", text: "Could not be read" }); return 1; }
    };
    const one = async (file: File, at: number) => {
      const fail = (text: string) => put({ id: at + "-1", file, page: 1, state: "failed", text });
      if (!/^image\/(jpeg|png|webp)$|^application\/pdf$/.test(file.type)) return fail("Not a photo (JPG, PNG) or PDF");
      if (file.type === "application/pdf" && file.size > 3_000_000) return fail("PDF larger than 3 MB: open Preview of its voucher and add it there");
      const body = await fileToPayload(file);
      const pages = await readPage(file, at, 1, body);
      for (let p = 2; p <= Math.min(pages, 30); p++) await readPage(file, at, p, body);
    };
    const queue = files.map((f, i) => [f, i] as const);
    const work = async () => { for (let q = queue.shift(); q; q = queue.shift()) await one(q[0], q[1]).catch(() => {}); };
    Promise.all([work(), work()]).then(() => setBusy(false));
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const choose = async (r: ManyRow, docNo: string) => {
    if (!docNo) return;
    put({ ...r, state: "reading", text: "Saving…" });
    const bad = await onPhoto(docNo, r.file, r.page);
    put(bad ? { ...r, text: bad } : { ...r, state: "saved", docNo });
  };
  const label = (v: SiVoucher) => `${v.docNo} · ${v.supplier} · ${v.billNo || "no bill no"} · ${inr(v.value)}`;
  const n = (s: ManyRow["state"]) => rows.filter((r) => r.state === s).length;
  const look = { reading: ["#475467", ""], saved: ["#067647", "Saved on "], choose: ["#b45309", ""], had: ["#475467", "Already has a picture: "], failed: ["#b42318", "Not saved"] } as const;
  return (
    <div className="overlay show">
      <div className="pmodal" role="dialog" aria-label="Add bill pictures" style={{ maxWidth: 980 }}>
        <div className="phead">
          <span className="pbadge"><Icon n="image" size={15} /></span>
          <div className="pttl"><h2>Add bill pictures</h2><div className="sub">{busy ? "Reading the bills. Please keep this window open." : `${n("saved")} saved${n("choose") ? ` · ${n("choose")} need you to choose the voucher` : ""}${n("had") ? ` · ${n("had")} already had a picture` : ""}${n("failed") ? ` · ${n("failed")} not saved` : ""}`}</div></div>
          <button className="mclose" onClick={onClose} disabled={busy} aria-label="Close"><Icon n="x" size={16} /></button>
        </div>
        <div className="pbody">
          <table className="lbltbl" style={{ width: "100%" }}>
            <thead><tr><th>File</th><th>Bill</th><th>Voucher</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td className="nm" style={{ maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.file.name}>{r.file.name}{r.page > 1 ? ` · page ${r.page}` : ""}</td>
                <td>{r.text}</td>
                <td style={{ color: look[r.state][0] }}>{r.state === "choose"
                  ? <select value="" onChange={(e) => choose(r, e.target.value)} aria-label={"Voucher for " + r.file.name} style={{ padding: "6px 8px", border: "1px solid #d0d5dd", borderRadius: 8, fontSize: 12, maxWidth: 380 }}>
                      <option value="">Choose the voucher…</option>
                      {!!r.first?.length && <optgroup label="Probably">{vouchers.filter((v) => r.first!.includes(v.docNo)).map((v) => <option key={v.docNo} value={v.docNo}>{label(v)}</option>)}</optgroup>}
                      <optgroup label="All vouchers in the list">{vouchers.filter((v) => !r.first?.includes(v.docNo)).map((v) => <option key={v.docNo} value={v.docNo}>{label(v)}</option>)}</optgroup>
                    </select>
                  : <>{look[r.state][1]}{r.docNo || ""}</>}</td>
              </tr>))}</tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function SiBills({ bills, onOpen }: { bills: Bill[]; onOpen: (id: number) => void }) {
  // Screens: start the kept PACT now (hidden, logs in by itself) so Print labels does not wait for PACT to load.
  useEffect(() => { let n = 0; const t = setInterval(() => { if ((window as any).SukhnaPactPanel || ++n > 20) { clearInterval(t); warmPact(); } }, 500); return () => clearInterval(t); }, []);
  const [read, setRead] = useState<{ synced_at: string; from: string; to: string; vouchers: SiVoucher[] } | null>(() => {
    try { const v = sessionStorage.getItem(SI_BILLS_KEY); return v ? JSON.parse(v) : null; } catch { return null; }
  });
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [sup, setSup] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Record<string, string>>({});
  const [lay, setLay] = useState<Record<string, string>>({});   // label layout chosen on a voucher (else the one at the top)
  const load = useCallback(async () => {
    setLoading(true); setErr("");
    try {
      const d = await (await fetch("/api/si-list?days=15", { cache: "no-store" })).json();
      if (!d.ok) setErr(d.error === "no_snapshot" ? "The Stock Inward report has not been synced from PACT yet." : "Could not load the Stock Inward list (" + (d.error || "error") + ").");
      else { setRead(d); try { sessionStorage.setItem(SI_BILLS_KEY, JSON.stringify(d)); } catch { /* too big */ } }
    } catch { setErr("Could not load the Stock Inward list. Check the internet connection."); }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);
  // PACT's hourly report was read again: cancelled vouchers go, and its own label counts come.
  const reportAt = usePactReportAt(), asked = useRef("");
  useEffect(() => {
    if (!reportAt || !read || Date.parse(reportAt) <= Date.parse(read.synced_at) || asked.current === reportAt) return;
    asked.current = reportAt;
    const t = setTimeout(load, 61000);   // the server keeps its copy for a minute
    return () => clearTimeout(t);
  }, [reportAt, read, load]);

  async function print(v: SiVoucher) {
    if (busy) return;
    const layout = lay[v.docNo] || getLabelLayout();
    if (!layout) { setNote((m) => ({ ...m, [v.docNo]: "Choose the label layout on this voucher first" })); return; }
    if (labelPrinterMissing()) { setNote((m) => ({ ...m, [v.docNo]: labelPrinterMissing() })); return; }
    const w = openPactWindow("Printing labels · " + v.docNo);
    if (!w) { setNote((m) => ({ ...m, [v.docNo]: "Chrome blocked the PACT window: allow pop-ups for this site" })); return; }
    setBusy(v.docNo); const t0 = Date.now();
    const say = (st: string) => setNote((m) => ({ ...m, [v.docNo]: `${st} (${Math.round((Date.now() - t0) / 1000)} s)` }));
    say("Opening PACT…");
    const r = await runInPact(w, { jobId: `lbl-${v.docNo}-${t0}`, dryRun: false, mode: "labels", labelLayout: layout, docNo: v.docNo, bill: { billNo: v.billNo || "", supplier: v.supplier, items: v.lines[0] ? [{ code: v.lines[0].code }] : [] } }, say);
    setBusy(null);
    const took = (r as any).took ? ` (${(r as any).took})` : "";
    setNote((m) => ({ ...m, [v.docNo]: r.ok && r.labels === "printed" ? (r.labelVia === "bridge" ? `Labels sent to ${r.labelTo || "the printer"}` + took : "Labels ready: choose the label printer and press Print") : "Not printed: " + (r.error || r.labels || "PACT stopped") }));
  }

  // The report as it was read, brought up to date with every entry PACT posted since (within seconds).
  const posts = usePactPosts();
  const data = useMemo(() => {
    if (!read) return null;
    const docs = new Map(bills.filter((b) => billVoucher(b.items)).map((b) => [billVoucher(b.items), b]));
    const vouchers = withPosts(read as Parameters<typeof withPosts>[0], posts).map((v) => ({ ...v, lines: v.lines.map((l) => {
      const prod = productByCode(l.code);
      if (!prod || !(l.baseQty > 0)) return l;
      let own: NonNullable<Item["packs"]> | undefined;   // a packing size changed on the bill when it was posted from here
      for (const it of docs.get(v.docNo)?.items || []) { const k = (it.pactLines || []).findIndex((x) => x.code === l.code && (!l.batch || x.batch === l.batch)); if (k >= 0 && it.packs?.some(Boolean)) own = [it.packs[k] ?? (it.packs.length === 1 ? it.packs[0] : null)]; }
      return packed(l, postedRow([{ code: l.code, name: l.name, unit: l.uom || "", qty: l.qty || 0, base: l.baseQty, batch: l.batch || "", mfg: "", exp: "" }], prod, own));
    }) }));
    const to = vouchers.length && vouchers[0].date > read.to ? vouchers[0].date : read.to;
    return { ...read, to, vouchers: vouchers as SiVoucher[] };
  }, [read, posts, bills]);
  const [look, setLook] = useState<SiVoucher | null>(null);   // voucher shown by Preview
  const closeLook = useCallback(() => setLook(null), []);
  const all = data ? data.vouchers : [];
  const names = useMemo(() => new Map(bills.map((b) => [b.id, pactSupplierOf(b)])), [bills]);
  // Only what is in PACT is listed (owner 2026-12-24); bills not posted yet are in the Invoice Inbox. A bill posted from
  // here that the PACT report does not have (posted since the last sync, or older than the report) gets a row of its own.
  const own = useMemo(() => {
    const m = new Map<string, { bill: Bill }>(), rows: SiVoucher[] = [];
    if (!data) return { m, rows };
    const day = (ms: number) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);   // India time
    for (const b of billsWithoutVoucher(data.vouchers, bills, (x) => names.get(x.id) || x.vendor)) {
      const doc = billVoucher(b.items);
      if (!doc || !b.items.some((i) => i.uploaded)) continue;   // the voucher number is the proof that PACT has it
      const key = "bill-" + b.id;
      m.set(key, { bill: b });
      const at = Date.parse(b.addedAt || "") || Date.now();
      rows.push({ docNo: doc,
        key, date: day(at), supplier: names.get(b.id) || b.vendor, billNo: b.invoice, value: b.grandTotal,
        lines: b.items.map((i) => ({ code: i.pactCode || "", name: i.name, uom: i.uom, qty: i.qty, baseQty: i.qty, rate: i.price || 0, value: i.net, batch: i.pactBatch, labels: null })) });
    }
    rows.sort((a, b) => b.date.localeCompare(a.date) || Number(b.key!.slice(5)) - Number(a.key!.slice(5)));
    return { m, rows };
  }, [data, bills, names]);
  const rows = useMemo(() => [...own.rows, ...(data?.vouchers || [])].sort((a, b) => b.date.localeCompare(a.date)), [own, data]);
  const found = useMemo(() => {
    return new Map((data?.vouchers || []).map((v) => [v.docNo, billOfVoucher(v, bills, (b) => names.get(b.id) || b.vendor)]));
  }, [data, bills, names]);
  const [many, setMany] = useState<File[] | null>(null);   // files chosen with "Add bill pictures"
  const manyRef = useRef<HTMLInputElement>(null);
  const [photos, setPhotos] = useState<string[]>([]);   // file names of the pictures added in Preview
  useEffect(() => {
    supabase?.storage.from("scans").list(PHOTO_DIR, { limit: 1000, sortBy: { column: "created_at", order: "desc" } }).then(({ data: l }) => { if (l) setPhotos((p) => [...new Set([...p, ...l.map((x) => x.name)])]); });
  }, []);
  const photoUrl = (docNo: string) => { const n = photoOf(docNo, photos); return n && supabase ? supabase.storage.from("scans").getPublicUrl(PHOTO_DIR + "/" + n).data.publicUrl + (photoPage(n) > 1 ? "#page=" + photoPage(n) : "") : ""; };
  const addPhoto = async (docNo: string, f: File, page = 1): Promise<string> => {
    if (!supabase) return "The database isn't connected, so the picture can't be saved.";
    const name = photoName(docNo, f.name, Date.now(), page);
    try {
      const { error } = await supabase.storage.from("scans").upload(PHOTO_DIR + "/" + name, f, { contentType: f.type });
      if (error) return "The picture was not saved: " + error.message;
    } catch (e) { return "The picture was not saved: " + String(e).slice(0, 120); }
    setPhotos((p) => [...p, name]);
    return "";
  };
  const picOf = (v: SiVoucher) => (v.key ? own.m.get(v.key)?.bill.scanUrl : photoUrl(v.docNo) || found.get(v.docNo)?.bill.scanUrl) || "";
  const [show, setShow] = useState<"" | "yes" | "no">("");
  const suppliers = useMemo(() => [...new Set(rows.map((v) => v.supplier))].sort(), [rows]);
  const list = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return rows.filter((v) => (!sup || v.supplier === sup) && (!ql || v.docNo.toLowerCase().includes(ql) || v.supplier.toLowerCase().includes(ql) || v.billNo.toLowerCase().includes(ql)
      || v.lines.some((l) => l.code.toLowerCase().includes(ql) || l.name.toLowerCase().includes(ql))));
  }, [rows, q, sup]);
  const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
  const inPact = list.filter((v) => !v.key);
  const dmy = (d: string) => (/^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : d);
  const today = all.length ? all[0].date : "";
  const kp: [string, string][] = [["Vouchers in PACT", String(inPact.length)], ["Suppliers", String(new Set(list.map((v) => v.supplier)).size)], ["Value in PACT", inr(inPact.reduce((a, v) => a + v.value, 0))], ["Latest day in PACT", String(inPact.filter((v) => v.date === today).length)]];
  const th: React.CSSProperties = { textAlign: "left", padding: "10px 12px", fontSize: 12, color: "#475467", fontWeight: 600, borderBottom: "1px solid #eaecf0", background: "#f9fafb", position: "sticky", top: 0, zIndex: 1 };
  const td: React.CSSProperties = { padding: "10px 12px", fontSize: 13, borderBottom: "1px solid #f2f4f7", verticalAlign: "top" };
  const tdm: React.CSSProperties = { ...td, verticalAlign: "middle" };
  const fits = (v: SiVoucher, s: string) => (s ? !!picOf(v) === (s === "yes") : true);
  const shown = list.filter((v) => fits(v, show));
  const opt = (s: string, t: string) => <option value={s}>{t} ({list.filter((v) => fits(v, s)).length})</option>;
  return (
    <div className="content">
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <h1 style={{ fontSize: 22, margin: 0, color: "#101828" }}>All bills</h1>
        <span style={{ color: "#667085", fontSize: 13 }}>{data ? `Double-click a bill for its items · ${dmy(data.from)} to ${dmy(data.to)} · ` : loading ? "Loading…" : ""}{data && <span title={`New and changed entries come from PACT by themselves. PACT's full report was last read ${new Date(data.synced_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}: it takes cancelled vouchers off the list.`}><PactSynced plain /></span>}</span>
        <span style={{ flex: 1 }} />
        <input ref={manyRef} type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf" hidden onChange={(e) => { const l = [...(e.target.files || [])]; e.target.value = ""; if (l.length) setMany(l); }} />
        <button className="btn btn-print" style={{ padding: "7px 13px", fontSize: 13 }} disabled={!data} onClick={() => manyRef.current?.click()} title="Choose many photos or PDFs of bills: each one is put on its own voucher"><Icon n="image" size={14} />Add bill pictures</button>
        <button className="mini" disabled={loading} onClick={() => { void checkPactNow(); load(); }}>{loading ? "Loading…" : "Reload"}</button>
      </div>
      {many && <ManyPictures files={many} vouchers={all} hasPic={(d) => !!(photoUrl(d) || found.get(d)?.bill.scanUrl)} onPhoto={addPhoto} onClose={() => setMany(null)} />}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 14 }}>
        {kp.map(([k, v]) => <div key={k} style={{ background: "#fff", border: "1px solid #eaecf0", borderRadius: 12, padding: "12px 16px" }}><div style={{ fontSize: 12, color: "#667085" }}>{k}</div><div style={{ fontSize: 22, fontWeight: 700, color: "#101828" }}>{v}</div></div>)}
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search voucher, supplier, bill no or product…" style={{ flex: "1 1 300px", padding: "9px 12px", border: "1px solid #d0d5dd", borderRadius: 8 }} />
        <select value={sup} onChange={(e) => setSup(e.target.value)} style={{ padding: "9px 10px", border: "1px solid #d0d5dd", borderRadius: 8, maxWidth: 260 }}>
          <option value="">All suppliers</option>{suppliers.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <select value={show} onChange={(e) => setShow(e.target.value as typeof show)} aria-label="Which bills" style={{ padding: "9px 10px", border: "1px solid #d0d5dd", borderRadius: 8 }}>
          {opt("", "All bills")}{opt("yes", "With picture")}{opt("no", "No picture yet")}
        </select>
        <LabelLayoutSelect />
      </div>
      {err && <div style={{ marginBottom: 10, padding: "8px 12px", borderRadius: 8, fontSize: 13, background: "#fef3f2", color: "#b42318" }}>{err}</div>}
      <div style={{ background: "#fff", border: "1px solid #eaecf0", borderRadius: 12, overflow: "auto", maxHeight: "calc(100vh - 330px)" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <colgroup>{[12, 9, 17, 12, 5, 6, 9, 18, 12].map((w, k) => <col key={k} style={{ width: w + "%" }} />)}</colgroup>
          <thead><tr><th style={th}>Voucher</th><th style={th}>Date</th><th style={th}>Supplier</th><th style={th}>Bill no</th><th style={{ ...th, textAlign: "right" }}>Items</th><th style={{ ...th, textAlign: "right" }}>Labels</th><th style={{ ...th, textAlign: "right" }}>Value</th><th style={{ ...th, paddingLeft: 28 }}>Bill picture</th><th style={th}>Print</th></tr></thead>
          <tbody>
            {shown.slice(0, 400).map((v) => {
              const id = v.key || v.docNo, isOpen = open === id, n = v.key ? "" : note[v.docNo], pic = picOf(v), mine = v.key ? own.m.get(v.key) : undefined;
              return (
                <Fragment key={id}>
                  <tr style={{ cursor: "pointer", background: isOpen ? "#f5faf5" : undefined, userSelect: "none" }} title="Double-click to see the items" onDoubleClick={() => setOpen(isOpen ? null : id)}>
                    <td style={{ ...tdm, fontWeight: 600, color: "#1E4221", whiteSpace: "nowrap" }}>{isOpen ? "▾ " : "▸ "}{v.docNo}</td>
                    <td style={{ ...tdm, whiteSpace: "nowrap" }}>{dmy(v.date)}{mine && <div style={{ fontSize: 11, color: "#667085" }}>posted from here</div>}</td>
                    <td style={tdm}>{v.supplier}</td>
                    <td style={tdm}>{v.billNo || <span style={{ color: "#98a2b3" }}>—</span>}</td>
                    <td style={{ ...tdm, textAlign: "right" }}>{v.lines.length}</td>
                    <td style={{ ...tdm, textAlign: "right" }}>{v.lines.some((l) => l.labels != null) ? v.lines.reduce((a, l) => a + (l.labels || 0), 0) : <span style={{ color: "#98a2b3" }}>—</span>}</td>
                    <td style={{ ...tdm, textAlign: "right", whiteSpace: "nowrap" }}>{inr(v.value)}{mine && <div style={{ fontSize: 11, color: "#667085" }}>with GST</div>}</td>
                    <td title="" style={{ ...tdm, whiteSpace: "nowrap", paddingLeft: 28 }} onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                      {pic ? <BillThumb key={pic} url={pic} onOpen={() => setLook(v)} /> : <div style={{ width: 96, height: 56, flex: "none", boxSizing: "border-box", border: "1px dashed #d0d5dd", borderRadius: 8, background: "#f9fafb", color: "#667085", fontSize: 11, display: "flex", alignItems: "center", justifyContent: "center" }}>No picture yet</div>}
                      <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-start" }}>
                      <button className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: 12 }} onClick={() => setLook(v)} title={pic ? "See the picture of the bill" : "No picture yet"}><Icon n="eye" size={13} />Preview</button>
                      {pic && <span style={{ fontSize: 11, color: "#067647" }}>Picture saved</span>}
                      </div>
                      </div>
                    </td>
                    <td title="" style={{ ...tdm, whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                      {mine ? <button className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: 12 }} onClick={() => onOpen(mine.bill.id)} title="Open this bill: its picture and data"><Icon n="file" size={13} />Open bill</button> : <div style={{ display: "inline-flex", flexDirection: "column", gap: 6 }}>
                        <button className="btn btn-print" style={{ padding: "6px 12px", fontSize: 12 }} disabled={!!busy} onClick={() => print(v)} title="Opens PACT, searches this voucher and prints its labels (Actions > Barcode)"><Icon n="printer" size={13} />{busy === v.docNo ? "Printing…" : "Print labels"}</button>
                      <select value={lay[v.docNo] || ""} onChange={(e) => setLay((m) => ({ ...m, [v.docNo]: e.target.value }))} title="Label layout for this voucher" style={{ padding: "5px 6px", border: "1px solid #d0d5dd", borderRadius: 8, fontSize: 12, width: "100%" }}>
                        <option value="">{getLabelLayout() || "Layout…"}</option>
                        {LABEL_LAYOUTS.map((x) => <option key={x} value={x}>{x}</option>)}
                      </select>
                      </div>}
                      {n && <div style={{ fontSize: 11, marginTop: 4, maxWidth: 240, whiteSpace: "normal", color: /^Not|blocked|Choose/.test(n) ? "#b42318" : /Labels (ready|sent)/.test(n) ? "#067647" : "#475467" }}>{n}</div>}
                    </td>
                  </tr>
                  {isOpen && <tr><td colSpan={9} style={{ padding: "2px 16px 14px", background: "#fcfdfc", borderBottom: "1px solid #eaecf0" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                      <thead><tr>{["Item", "UOM", "Qty", "Packing size", "Batch", "Mfg", "Expiry", "Labels to print"].map((h, k) => <th key={h} style={{ ...th, position: "static", background: "transparent", fontSize: 11, textAlign: k === 2 || k === 7 ? "right" : "left" }}>{h}</th>)}</tr></thead>
                      <tbody>
                      {v.lines.map((l, i) => <tr key={i}>
                        <td style={{ ...td, fontSize: 13 }}><b style={{ fontWeight: 600, color: "#101828" }}>{l.name}</b><div style={{ fontSize: 11, color: "#98a2b3" }}>{l.code}</div></td>
                        <td style={{ ...td, fontSize: 13 }}>{l.uom || <span style={{ color: "#98a2b3" }}>—</span>}</td>
                        <td style={{ ...td, fontSize: 13, textAlign: "right", whiteSpace: "nowrap" }}>{l.qty != null && l.uom ? l.qty.toLocaleString("en-IN") : `${l.baseQty.toLocaleString("en-IN")} base`}</td>
                        <td style={{ ...td, fontSize: 12, color: "#475467", whiteSpace: "nowrap" }}>{l.pack || "—"}</td>
                        <td style={{ ...td, fontSize: 12, color: "#475467" }}>{l.batch || "—"}</td>
                        <td style={{ ...td, fontSize: 12, color: "#475467", whiteSpace: "nowrap" }}>{l.mfg ? dmy(l.mfg) : "—"}</td>
                        <td style={{ ...td, fontSize: 12, color: "#475467", whiteSpace: "nowrap" }}>{l.exp ? dmy(l.exp) : "—"}</td>
                        <td style={{ ...td, fontSize: 13, textAlign: "right", fontWeight: 600 }}>{l.labels != null ? l.labels.toLocaleString("en-IN") : <span style={{ color: "#98a2b3", fontWeight: 400 }}>—</span>}</td>
                      </tr>)}
                      {v.lines.some((l) => l.labels != null) && <tr><td colSpan={7} style={{ ...td, fontSize: 12, color: "#475467", textAlign: "right" }}>Total labels</td><td style={{ ...td, fontSize: 13, textAlign: "right", fontWeight: 700 }}>{v.lines.reduce((a, l) => a + (l.labels || 0), 0).toLocaleString("en-IN")}</td></tr>}
                    </tbody></table>
                  </td></tr>}
                </Fragment>
              );
            })}
            {!shown.length && <tr><td colSpan={9} style={{ ...td, textAlign: "center", color: "#667085", padding: 30 }}>{loading ? "Loading…" : data ? "No bill matches." : ""}</td></tr>}
          </tbody>
        </table>
      </div>
      {shown.length > 400 && <p style={{ color: "#667085", fontSize: 12 }}>Showing the first 400 of {shown.length}. Search to narrow it down.</p>}
      {look && <VoucherPreview v={look} own={look.key ? own.m.get(look.key)?.bill : undefined} found={look.key ? null : found.get(look.docNo) || null} photo={look.key ? picOf(look) : photoUrl(look.docNo)} onPhoto={(f) => addPhoto(look.docNo, f)} onClose={closeLook} />}
    </div>
  );
}
