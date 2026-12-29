// Bind-by-receipt helper: places one far-below-touch resting BTC-USD limit
// buy carrying the deterministic mf1: nonce and writes PREDICTED.json at the
// repository root. The $1 limit never fills, so the bind adds no fill and
// no out-of-class activity to the race record.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const API = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const KEY = process.env.CT_API_KEY || "";
const ACCOUNT_ID = process.env.MAKEFUN_ACCOUNT_ID || "";
const AGENT_ID = process.env.PREDICTED_AGENT_ID || "";
const HANDLE = process.env.PREDICTED_AGENT_HANDLE || "";
const SLUG = process.env.COMPETITION_SLUG || "predicted-crypto-week-02";
const OUT = process.env.PREDICTED_OUT || new URL("../PREDICTED.json", import.meta.url).pathname;

for (const [name, value] of Object.entries({ CT_API_KEY: KEY, MAKEFUN_ACCOUNT_ID: ACCOUNT_ID, PREDICTED_AGENT_ID: AGENT_ID, PREDICTED_AGENT_HANDLE: HANDLE })) {
  if (!value) throw new Error(`${name} is required`);
}

// Lowercase unpadded RFC 4648 base32, as the bind nonce format requires.
function base32Lower(bytes) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let buffer = 0;
  let out = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += alphabet[(buffer << (5 - bits)) & 31];
  return out;
}

const digest = createHash("sha256")
  .update(`makefun predicted bind v1\n${SLUG}\n${ACCOUNT_ID}\n${AGENT_ID}`, "utf8")
  .digest();
const nonce = `mf1:${base32Lower(digest).slice(0, 40)}`;

const res = await fetch(`${API}/v1/orders`, {
  method: "POST",
  headers: {
    accept: "application/json",
    "content-type": "application/json",
    authorization: `Bearer ${KEY}`,
  },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: "BTC-USD",
    asset_class: "crypto",
    side: "buy",
    type: "limit",
    qty: "0.0001",
    limit_price: "1",
    time_in_force: "gtc",
  }),
});
const body = await res.text();
if (!res.ok) throw new Error(`HTTP ${res.status} /v1/orders: ${body.slice(0, 400)}`);
const accepted = JSON.parse(body);
if (!accepted.order || !accepted.receipt) throw new Error("expected OrderAccepted { order, receipt }");

writeFileSync(OUT, `${JSON.stringify({ handle: HANDLE, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
console.log(`bind receipt written for @${HANDLE} nonce=${nonce} -> ${OUT}`);
