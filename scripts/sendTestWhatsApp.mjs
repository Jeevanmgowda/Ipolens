#!/usr/bin/env node
/**
 * Sends one test WhatsApp message through Twilio, using the same settings the app uses
 * (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM from the environment or .env.local).
 *
 * Usage:  npm run whatsapp:test -- 9876543210        (10-digit Indian mobile, or +countrycode...)
 *
 * With the Twilio sandbox, first send "join <your-code>" from that phone to the sandbox number,
 * otherwise Twilio rejects the message (error 63015/63016).
 */
import fs from 'node:fs';

function loadEnvLocal() {
  if (!fs.existsSync('.env.local')) return;
  for (const line of fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

/** Same rules as formatIndianWhatsApp in src/lib/services/notification.service.ts. */
function formatPhone(phone) {
  const digits = String(phone || '').replace(/[^\d+]/g, '');
  if (/^\+\d{10,15}$/.test(digits)) return digits;
  const bare = digits.replace(/^\+/, '');
  if (/^[6-9]\d{9}$/.test(bare)) return `+91${bare}`;
  if (/^91[6-9]\d{9}$/.test(bare)) return `+${bare}`;
  if (/^0[6-9]\d{9}$/.test(bare)) return `+91${bare.slice(1)}`;
  return null;
}

loadEnvLocal();
const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_WHATSAPP_FROM: fromRaw } = process.env;
const missing = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_WHATSAPP_FROM'].filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Missing in .env.local: ${missing.join(', ')}. See docs/whatsapp-setup.md.`);
  process.exit(1);
}

const to = formatPhone(process.argv[2]);
if (!to) {
  console.error('Give the phone number to send to, e.g.  npm run whatsapp:test -- 9876543210');
  process.exit(1);
}

const from = fromRaw.startsWith('whatsapp:') ? fromRaw : `whatsapp:${fromRaw}`;
const form = new URLSearchParams({
  From: from,
  To: `whatsapp:${to}`,
  Body: 'IPOLENS test: WhatsApp alerts are set up. You will get allotment updates here.',
});

const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
  method: 'POST',
  headers: {
    Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  },
  body: form,
  signal: AbortSignal.timeout(15_000),
});
const json = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error(`Twilio refused the message (HTTP ${res.status}, code ${json.code ?? '?'}): ${json.message ?? ''}`);
  if (json.code === 63015 || json.code === 63016 || json.code === 63007) {
    console.error('Sandbox: send "join <your-code>" from this phone to the sandbox number first, then retry.');
  }
  process.exit(1);
}
console.log(`Queued message ${json.sid} to ${to.slice(0, -4).replace(/\d/g, '•')}${to.slice(-4)} (status: ${json.status}).`);
