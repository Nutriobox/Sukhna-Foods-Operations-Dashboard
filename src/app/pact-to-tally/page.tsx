import type { Metadata } from "next";
import PactToTally from "@/components/PactToTally";

/** PACT to Tally: Sales invoices (owner 2026-12-28). Open page; approving for a live company needs the email sign-in. */
export const metadata: Metadata = { title: "PACT to Tally · Sukhna Foods Operations" };
export default function PactToTallyPage() { return <PactToTally />; }
