#!/usr/bin/env node
/**
 * Create or reset a login for the Factory Costing / Salary Structure tools.
 *
 *   SUPABASE_URL=https://lezcgmnmcpgbecqtuqsg.supabase.co \
 *   SUPABASE_SERVICE_KEY=... \
 *   node scripts/add-dashboard-user.mjs <username> <email> "<Display name>"
 *
 * The password is typed at the prompt (not echoed) and is never sent anywhere
 * except as a scrypt hash into dashboard_users. Running it again for an
 * existing username resets that person's password.
 *
 * Username: 3-32 characters, lower case letters, digits, dot, dash or underscore.
 */

import { randomBytes, scryptSync } from "node:crypto";
import readline from "node:readline";

const [, , rawUser, email, ...nameParts] = process.argv;
const username = String(rawUser || "").trim().toLowerCase();
const displayName = nameParts.join(" ").trim() || username;

if (!/^[a-z0-9._-]{3,32}$/.test(username) || !email || !email.includes("@")) {
  console.error('Usage: node scripts/add-dashboard-user.mjs <username> <email> "<Display name>"');
  process.exit(1);
}

const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const key = process.env.SUPABASE_SERVICE_KEY || "";
if (!url || !key) {
  console.error("Set SUPABASE_URL and SUPABASE_SERVICE_KEY first.");
  process.exit(1);
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(prompt)) rl.output.write(s); };
    rl.question(prompt, (answer) => { rl.close(); process.stdout.write("\n"); resolve(answer); });
  });
}

const pw1 = await askHidden("Password: ");
if (pw1.length < 10) {
  console.error("Use at least 10 characters.");
  process.exit(1);
}
const pw2 = await askHidden("Type it again: ");
if (pw1 !== pw2) {
  console.error("Passwords did not match. Nothing was saved.");
  process.exit(1);
}

const salt = randomBytes(16).toString("hex");
const hash = scryptSync(pw1, salt, 64).toString("hex");

const r = await fetch(`${url}/rest/v1/dashboard_users?on_conflict=username`, {
  method: "POST",
  headers: {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Prefer: "resolution=merge-duplicates,return=minimal",
  },
  body: JSON.stringify({
    username,
    display_name: displayName,
    email,
    password_salt: salt,
    password_hash: hash,
    is_active: true,
  }),
});

if (!r.ok) {
  console.error(`Save failed: ${r.status} ${await r.text().catch(() => "")}`.slice(0, 300));
  process.exit(1);
}
console.log(`Saved login "${username}" for ${displayName} <${email}>. Codes will be emailed to that address.`);
