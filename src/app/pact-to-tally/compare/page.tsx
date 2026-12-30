import type { Metadata } from "next";
import PactCompareAll from "@/components/PactCompareAll";

/** The comparison of PACT with the accountants' own vouchers. Moved off the main page on 2026-12-30 (owner); nothing was deleted. */
export const metadata: Metadata = { title: "PACT and Tally compared" };
export default function Page() { return <PactCompareAll />; }
