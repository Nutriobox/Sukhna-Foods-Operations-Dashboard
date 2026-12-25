/**
 * The Stock Inward checks that can be switched off (owner 2026-12-24: "double click the profile photo, all validations
 * with an on/off switch; switched off, the validation does not work on bills"). One setting for every PC: table
 * `si_check_settings`, read and written through /api/si-checks. Test: tests/si-checks.test.mjs
 */
import type { CheckResult, Validation } from "./types";

export type SiCheck = { key: string; group: "Bill checks" | "Before posting to PACT"; name: string; what: string };
export const SI_CHECKS: SiCheck[] = [
  { key: "item", group: "Bill checks", name: "Item math", what: "Quantity × price must equal the amount on every line." },
  { key: "buyer", group: "Bill checks", name: "Buyer", what: "The bill must be made out to Allsure with our GSTIN." },
  { key: "totals", group: "Bill checks", name: "Totals", what: "Items + GST + round-off must equal the grand total." },
  { key: "gateNo", group: "Bill checks", name: "Gate No. stamp", what: "The Gate No. stamp must be on the scan." },
  { key: "storeChecked", group: "Bill checks", name: "Store Checked stamp", what: "The Store Checked stamp must be on the scan." },
  { key: "duplicate", group: "Before posting to PACT", name: "Same bill twice", what: "An emailed bill that looks like one already here needs a tick before posting." },
  { key: "inPact", group: "Before posting to PACT", name: "Already in PACT", what: "A bill that PACT seems to have already needs a tick before posting." },
  { key: "review", group: "Before posting to PACT", name: "Product not confirmed", what: "A product read from the scan and not known from past purchases must be picked or confirmed." },
  { key: "oddName", group: "Before posting to PACT", name: "Product name looks wrong", what: "A PACT product that shares no word with the bill's item must be confirmed." },
  { key: "expiry", group: "Before posting to PACT", name: "Expiry date", what: "The expiry date must be after the manufactured date." },
  { key: "supplier", group: "Before posting to PACT", name: "Supplier in PACT master", what: "A supplier that is not in the PACT master needs a tick before posting." },
];
/** PACT cannot take the bill without these, so they have no switch. */
export const SI_ALWAYS = ["Every item has a PACT product and purchase unit", "Every batch has a manufactured date", "Split batches add up to the purchase quantity"];

const KEYS = new Set(SI_CHECKS.map((c) => c.key));
export const cleanOff = (keys: unknown): string[] => (Array.isArray(keys) ? Array.from(new Set(keys.map(String).filter((k) => KEYS.has(k)))).sort() : []);

let off = new Set<string>();   // this browser's copy of the shared setting
export function setChecksOff(keys: unknown) { off = new Set(cleanOff(keys)); }
export const checkOn = (key: string) => !off.has(key);

type Stamp = { gateNo: boolean; storeChecked: boolean; verified?: boolean };
/** A stamp result as the checks see it: a stamp whose check is off counts as found. */
export function stampSeen<T extends Stamp>(s: T, on: (key: string) => boolean = checkOn): T {
  const gateNo = s.gateNo || !on("gateNo"), storeChecked = s.storeChecked || !on("storeChecked");
  return { ...s, gateNo, storeChecked, ...("verified" in s ? { verified: gateNo && storeChecked } : {}) };
}
export const stampsOn = (on: (key: string) => boolean = checkOn) => on("gateNo") || on("storeChecked");

/** The bill checks with the switches applied: a switched-off check is shown as such and never fails. */
export function withSwitches(checks: CheckResult[], on: (key: string) => boolean = checkOn): Validation {
  const list = checks.map((c): CheckResult => (on(c.key) ? c : { key: c.key, status: "na", label: `${SI_CHECKS.find((x) => x.key === c.key)?.name || c.key} — switched off`, detail: "This check is switched off in the validation settings." }));
  return { checks: list, status: list.some((c) => c.status === "fail") ? "ERROR" : "OK" };
}
