import type { Metadata } from "next";
import PactDaily from "@/components/PactDaily";
export const metadata: Metadata = { title: "Daily report · PACT to Tally" };
export default function Page() { return <PactDaily />; }
