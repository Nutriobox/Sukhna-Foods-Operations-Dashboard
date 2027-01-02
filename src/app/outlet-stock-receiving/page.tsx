import Dashboard from "@/components/Dashboard";
import { seedBills } from "@/lib/data";

export const metadata = { title: "Outlet Stock Receiving & Scanning" };

// The dashboard's own frame (top bar, product master, PACT status) around OutletStockScan.
export default function Page() {
  return <Dashboard initialBills={seedBills} initialView="outletscan" />;
}
