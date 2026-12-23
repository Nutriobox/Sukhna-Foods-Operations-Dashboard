import { clearCookie } from "@/lib/invoice-auth";
import { json } from "@/lib/wip-entries";
export const dynamic = "force-dynamic";
export async function POST() {
  const res = json({ ok: true });
  res.headers.set("set-cookie", clearCookie());
  return res;
}
