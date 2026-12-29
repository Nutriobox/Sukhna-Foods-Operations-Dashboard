// node --test tests/sp-sticker-double.test.mjs   (Secondary: two stickers per carton)
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { doubleLabels, doubleOn, doubledPath, isSpCartonSticker } from "../src/lib/sp-sticker-double.ts";

const B = (s) => Uint8Array.from(Buffer.from(s, "latin1"));
const S = (u) => Buffer.from(u).toString("latin1");
const label = (i) => "SIZE 101.6 mm,100 mm\r\nGAP 3 mm,0 mm\r\nCLS\r\nBITMAP 1,1,2,1,1,\xff\x00PRINT 1,1\x01\r\nPRINT 1,1\r\n";

test("every Secondary carton sticker is doubled: first print and reprint, any size", () => {
  for (const ref of ["DASH-SP-948", "SSP-4651"]) for (const size of ["big", "small"]) assert.equal(isSpCartonSticker({ ref, size }), true, ref + size);
  for (const [ref, size] of [["DASH-SP-99004642030030", "big"], ["DASH-FG-934", "big"], ["FGRN-9299", "big"], ["FGRN-9378", "small"],
    ["DASH-WIP-951-SLIP", "slip"], ["DASH-SP-948-SLIP", "slip"], ["SSP-4651", "slip"], ["CALIBRATE", "big"], [null, "big"]]) {
    assert.equal(isSpCartonSticker({ ref, size }), false, String(ref));
  }
});

test("30 cartons -> 30 sticker pictures, each printed twice = 60", () => {
  const src = B(Array.from({ length: 30 }, (_, i) => label(i)).join(""));
  const r = doubleLabels(src);
  assert.equal(r.labels, 30);
  assert.equal(r.out.length, src.length);
  const t = S(r.out);
  assert.equal(t.split("\nPRINT 1,2\r\n").length - 1, 30);
  assert.equal(t.split("\nPRINT 1,1\r\n").length - 1, 0);
  assert.equal(t.split("PRINT 1,1\x01").length - 1, 30);   // the same letters inside a picture are not touched
  assert.equal(S(src).includes("PRINT 1,2"), false);        // the source is not changed
});

test("a job that is not understood is left alone", () => {
  assert.equal(doubleLabels(B("SIZE 100 mm,100 mm\r\nCLS\r\n")), null);
  assert.equal(doubleLabels(B("CLS\r\nPRINT 2,1\r\n")), null);
  assert.equal(doubleLabels(B("CLS\r\nPRINT 1,1\r\nCLS\r\nPRINT 1\r\n")), null);
  assert.equal(doubleLabels(new Uint8Array(0)), null);
});

test("switch and file name", () => {
  for (const v of [undefined, "", "on", "1"]) assert.equal(doubleOn(v), true);
  for (const v of ["off", "0", "no", "FALSE", " off "]) assert.equal(doubleOn(v), false);
  assert.equal(doubledPath("_print/jobs/d/DASH-SP-948-big-1.prn"), "_print/jobs/d/DASH-SP-948-big-1.x2.prn");
});

// The real /api/print-devices route, with a stand-in database and storage: what each screen is really handed.
const alias = registerHooks({ resolve(spec, ctx, next) {
  if (spec === "next/server") return next("next/server.js", ctx);
  if (/^\.\.?\/[^.]*$/.test(spec) && !/node_modules/.test(ctx.parentURL || "")) return next(spec + ".ts", ctx);
  return spec.startsWith("@/") ? next(new URL("../src/" + spec.slice(2) + ".ts", import.meta.url).href, ctx) : next(spec, ctx);
} });
process.env.SUPABASE_URL = "http://db.test"; process.env.SUPABASE_SERVICE_KEY = "k"; process.env.SUPABASE_SERVICE_ROLE_KEY = "k";

async function handOut(kind, printers, job, { readable = true } = {}) {
  const { GET } = await import("../src/app/api/print-devices/route.ts");
  const src = Array.from({ length: 16 }, () => label(0)).join("");
  const files = new Map([[job.file_path, B(src)]]), patches = [];
  const row = { id: 625, device_id: "d1", kind: "fg", entry_id: null, copies: 1, status: "queued", attempts: 0, bytes: src.length,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...job };
  const J = (v, status = 200) => new Response(JSON.stringify(v), { status });
  const old = globalThis.fetch;
  globalThis.fetch = async (url, o = {}) => {
    const u = decodeURIComponent(String(url)), m = o.method || "GET";
    if (u.includes("/storage/v1/object/sign/")) return J({ signedURL: "/signed/" + u.split("/fg-robot/")[1] });
    if (u.includes("/storage/v1/object/fg-robot/")) {
      const p = u.split("/fg-robot/")[1].split("?")[0];
      if (m === "POST") { files.set(p, new Uint8Array(o.body)); return J({}); }
      if (p === job.file_path && !readable) return J({}, 500);
      return files.has(p) ? new Response(files.get(p)) : J({ error: "not_found" }, 404);
    }
    if (m === "PATCH") { patches.push(u); return J([row]); }
    if (u.includes("print_devices")) return J([{ id: "d1", name: "x", kind, active: true, last_seen: row.created_at, printers, app_version: kind }]);
    if (u.includes("device_id=neq")) return J([]);
    if (u.includes("print_requests")) return J([row]);
    return J([]);
  };
  try {
    const d = await (await GET(new Request("http://x/api/print-devices?jobs=1", { headers: { "x-device-token": "t".repeat(40) } }))).json();
    const text = d.jobs[0] ? S(files.get(d.jobs[0].url.split("/signed/")[1])) : "";
    const n = (c) => text.split("\n" + c + "\r\n").length - 1;
    return { jobs: d.jobs, stickers: n("PRINT 1,1") + 2 * n("PRINT 1,2"), sameLength: text.length === src.length, patches };
  } finally { globalThis.fetch = old; }
}
const TSC = [{ name: "TSC TE244", connected: true, maker: "TSC", detail: "USB" }];

test("route: 16 cartons -> 32 stickers for first print and reprint; FG stays 16", async () => {
  for (const kind of ["android", "windows"]) {
    for (const ref of ["DASH-SP-1200", "SSP-4651"]) for (const size of ["big", "small"]) {
      const r = await handOut(kind, TSC, { ref, size, file_path: `_print/jobs/d1/${ref}-${size}-1.prn` });
      assert.equal(r.jobs.length, 1); assert.equal(r.stickers, 32, `${kind} ${ref} ${size}`); assert.equal(r.sameLength, true);
    }
    for (const [ref, size] of [["DASH-FG-934", "big"], ["FGRN-9378", "small"]]) {
      assert.equal((await handOut(kind, TSC, { ref, size, file_path: `_print/jobs/d1/${ref}-${size}-1.prn` })).stickers, 16, ref);
    }
  }
});

test("route: a job that cannot be read is asked again, never printed single; the off switch gives 16", async () => {
  const job = { ref: "SSP-4651", size: "big", file_path: "_print/jobs/d1/SSP-4651-big-1.prn" };
  const r = await handOut("android", TSC, job, { readable: false });
  assert.equal(r.jobs.length, 0); assert.equal(r.patches.length, 0);
  process.env.SP_STICKER_DOUBLE = "off";
  try { assert.equal((await handOut("android", TSC, job)).stickers, 16); } finally { delete process.env.SP_STICKER_DOUBLE; }
});
test.after(() => alias.deregister());
