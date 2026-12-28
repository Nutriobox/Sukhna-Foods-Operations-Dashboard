import type { Metadata } from "next";
import PactToTally from "@/components/PactToTally";

/** PACT to Tally: Sales invoices (owner 2026-12-28). Opens after the dashboard email sign-in, like Factory Costing. */
export const metadata: Metadata = { title: "PACT to Tally · Sukhna Foods Operations" };
export default function PactToTallyPage() { return <PactToTally />; }
