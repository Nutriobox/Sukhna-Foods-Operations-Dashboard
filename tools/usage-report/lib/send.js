'use strict';
/**
 * Delivery of the finished report. Nothing is sent unless config.json says how and to whom.
 *   mode "off"             nothing is sent; the report is only written to the outbox folder (default)
 *   mode "whatsapp-cloud"  Meta's official WhatsApp Business Cloud API (the only WhatsApp road built in:
 *                          no unofficial WhatsApp Web automation). The access token is read from a file
 *                          outside the repo (send.tokenFile) and is never logged.
 * A send counts as delivered only when the API answers with a message id for every recipient.
 */
const fs = require('fs');

/** `done` = { recipient: message id } of an earlier, half-finished try: those recipients are skipped, so nobody gets it twice. */
async function sendWhatsAppCloud(send, text, fetchImpl, done, onSent) {
  const f = fetchImpl || fetch;
  const token = fs.readFileSync(send.tokenFile, 'utf8').trim();
  if (!token) throw new Error('WhatsApp token file is empty');
  const base = (send.apiBase || 'https://graph.facebook.com/v21.0').replace(/\/$/, '');
  const sent = done || {};
  if (!(send.to || []).length) throw new Error('no recipient in config (send.to)');
  for (const to of send.to || []) {
    const group = typeof to === 'object' && to.group;
    const who = group ? `group:${to.group}` : String(to);
    if (sent[who]) continue;
    const body = {
      messaging_product: 'whatsapp', recipient_type: group ? 'group' : 'individual', to: group ? to.group : String(to),
      type: 'text', text: { preview_url: false, body: text },
    };
    const r = await f(`${base}/${send.phoneNumberId}/messages`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(send.timeoutMs || 30000),
    });
    let j = null; try { j = await r.json(); } catch { /* not JSON */ }
    const id = j && j.messages && j.messages[0] && j.messages[0].id;
    if (!r.ok || !id) throw new Error(`WhatsApp did not accept the message (HTTP ${r.status}${j && j.error ? `: ${String(j.error.message).slice(0, 120)}` : ''})`);
    sent[who] = id;
    if (onSent) onSent(sent);
  }
  return sent;
}

/** -> { delivered: true, ids } | { delivered: false, held: true } (mode off). Throws when the send failed. */
async function deliver(cfg, text, fetchImpl, done, onSent) {
  const send = cfg.send || { mode: 'off' };
  if (send.mode === 'whatsapp-cloud') return { delivered: true, ids: await sendWhatsAppCloud(send, text, fetchImpl, done, onSent) };
  if (send.mode === 'off' || !send.mode) return { delivered: false, held: true };
  throw new Error(`unknown send.mode "${send.mode}"`);
}

module.exports = { deliver, sendWhatsAppCloud };
