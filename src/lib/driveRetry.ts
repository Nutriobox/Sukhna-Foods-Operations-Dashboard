/**
 * Which bill's copy goes to Google Drive next, by itself (owner 2026-12-26). Only the copy: PACT is never touched.
 * Pure. Test: node --test tests/drive-retry.test.mjs
 */
import type { Bill } from "./types";

export const DRIVE_DAYS = 7;                                  // older bills are saved with their own tick
export const WAIT_MIN = [0, 1, 2, 5, 15, 30, 60];             // minutes between the tries
export type Tries = Map<number, { n: number; at: number }>;

const posted = (b: Bill) => b.items.length > 0 && b.items.every((it) => it.uploaded);

/** Does this bill still need saving? Not there, only in the test folder, or there without its "posted" mark. */
export function needsDrive(b: Bill, now: number, qa: boolean): boolean {
  const added = Date.parse(b.addedAt || ""), f = b.items[0];
  if (!b.scanUrl || !f || !(now - added < DRIVE_DAYS * 864e5) || !/^\d{2}-\w{3}-\d{4}$/.test(b.dateFull || "")) return false;
  if (b.voided && !posted(b)) return false;                   // thrown away here
  return !f.driveUrl || (!!f.driveTest && !qa) || (posted(b) && !f.drivePosted);
}

/** The next one whose turn has come, oldest first. */
export function nextForDrive(bills: Bill[], tries: Tries, now: number, qa: boolean): Bill | undefined {
  return bills.filter((b) => {
    if (!needsDrive(b, now, qa)) return false;
    const t = tries.get(b.id);
    return !t || (t.n < 30 && now - t.at >= WAIT_MIN[Math.min(t.n, WAIT_MIN.length - 1)] * 60000);
  }).sort((a, b) => a.id - b.id)[0];
}
