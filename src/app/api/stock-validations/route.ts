// GET/POST /api/stock-validations — the Stock Issue validation rules, shared by every device.
// The master app POSTs them; the scanning handsets GET them on screen open. One fixed row.
// Drop at src/app/api/stock-validations/route.ts.
export const dynamic = "force-dynamic";

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;

const CORS = {
  "content-type": "application/json",
  "access-control-allow-origin": "*",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type",
    },
  });
}

function sb(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
}

// The defaults must match the app's ValidationConfig, so a missing row behaves like a fresh app.
const DEFAULTS = { masterOn: true, enforceFifo: true, blockNearExpiry: true, nearExpiryDays: 1 };

export async function GET() {
  try {
    const r = await sb("stock_validation_config?id=eq.1&select=*");
    if (!r.ok) return json({ ok: false, error: `supabase ${r.status}` }, 502);
    const rows = await r.json();
    const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
    if (!row) return json({ ok: true, ...DEFAULTS, updatedAt: null, updatedBy: null });
    return json({
      ok: true,
      masterOn: row.master_on,
      enforceFifo: row.enforce_fifo,
      blockNearExpiry: row.block_near_expiry,
      nearExpiryDays: row.near_expiry_days,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by ?? null,
    });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 500);
  }
}

export async function POST(req: Request) {
  try {
    const b = (await req.json()) as Partial<typeof DEFAULTS> & { updatedBy?: string };
    const row = {
      id: 1,
      master_on: b.masterOn ?? DEFAULTS.masterOn,
      enforce_fifo: b.enforceFifo ?? DEFAULTS.enforceFifo,
      block_near_expiry: b.blockNearExpiry ?? DEFAULTS.blockNearExpiry,
      // A margin of 0 is legitimate ("expires today is fine"), so only clamp the nonsense.
      near_expiry_days: Math.max(0, Math.min(365, Number(b.nearExpiryDays ?? DEFAULTS.nearExpiryDays))),
      updated_by: b.updatedBy ?? "app",
      updated_at: new Date().toISOString(),
    };
    const res = await sb("stock_validation_config", {
      method: "POST",
      headers: { prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(row),
    });
    if (!res.ok) return json({ ok: false, error: `supabase ${res.status}: ${await res.text()}` }, 502);
    return json({ ok: true, updatedAt: row.updated_at });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 500);
  }
}
