import type { Metadata } from "next";
import PactInvoice from "@/components/PactInvoice";

/** One PACT record as its document only, with PDF and print (owner 2026-12-31). */
export const metadata: Metadata = { title: "Document · PACT to Tally" };
export default function Page() { return <PactInvoice />; }
