import type { Metadata } from "next";
import PactInvoice from "@/components/PactInvoice";

/** One PACT record on its own page: details, checks, posting history, PDF and print (owner 2026-12-30). */
export const metadata: Metadata = { title: "Invoice · PACT to Tally" };
export default function Page() { return <PactInvoice />; }
