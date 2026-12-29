// Nusantara Crypto Current — live perp trend bot for predicted-crypto-week-02.
//
// Race math first: ranking is annualized MPPM(gamma=10) over UTC calendar-day
// splits. That score loves steady positive days and punishes variance hard
// (roughly mean - 5 * variance, annualized), so this bot is built to bank
// many small green days instead of swinging for one huge one:
//   * a basket of liquid Hyperliquid perps, long AND short, so a falling
//     market is an opportunity rather than a forced flat day;
//   * trend strength from 24h + 72h momentum blended with an EMA slope,
//     passed through tanh so one wild coin cannot dominate the book;
//   * inverse-volatility sizing: every position is scaled so its expected
//     daily swing is similar, then the whole book is capped by gross;
//   * a drawdown brake that cuts gross as equity falls from its peak, and
//     a daily bank/stop: after a strong green UTC day the book de-risks to
//     protect that split, after a red day it halves to stop the bleed;
//   * slow polling (5 min) and a rebalance band, because churn only pays
//     fees and funding while MPPM pays for calm compounding.
//
// Prices come from Hyperliquid's public candle API (the same venue whose
// perps predicted.gg mirrors). Orders go to predicted.gg tagged
// mf1.<commit8>.<n>. No keys live in this repo: CT_API_KEY and
// RACE_COMMIT8 arrive through the environment.

import { readFileSync, writeFileSync } from "node:fs";

const API = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const KEY = process.env.CT_API_KEY || "";
const COMMIT8 = (process.env.RACE_COMMIT8 || "").trim();
const STATE_PATH = process.env.BOT_STATE || new URL("./bot-state.json", import.meta.url).pathname;
const POLL_MS = Number(process.env.POLL_SECONDS || 300) * 1000;
const DRY_RUN = process.env.DRY_RUN === "1";
const DEADLINE = Date.parse("2027-01-04T21:54:00Z");

// Liquid perp universe; weights below decide how much each name may carry.
// predicted.gg trades each perp in fixed quantity steps and refuses any
// order off-step, so quantities are floored to the venue increment.
const UNIVERSE = ["BTC", "ETH", "SOL", "ZEC", "HYPE", "XRP", "DOGE", "NEAR"];
const QTY_STEP = { BTC: 0.00001, ETH: 0.0001, SOL: 0.01, ZEC: 0.01, HYPE: 0.01, XRP: 1, DOGE: 1, NEAR: 0.1 };
const GROSS_CAP = 1.6; // max sum of |position| / equity; MPPM(gamma=10) punishes variance, so stay well under the 5x perp limit
const NAME_CAP = 0.45; // max |position| / equity in one name
const ORDER_CAP = 0.24; // predicted.gg refuses opens above 25% of equity
const BAND = 0.045; // ignore target changes smaller than 4.5% of equity

if (!KEY) throw new Error("CT_API_KEY is required");
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error("RACE_COMMIT8 must be 8 hex chars");

let state = { seq: Math.floor(Date.now() / 1000), peak: 0, day: "", dayStartEquity: 0 };
try {
  state = { ...state, ...JSON.parse(readFileSync(STATE_PATH, "utf8")) };
} catch {
  // first run: defaults above
}
function saveState() {
  try {
    writeFileSync(STATE_PATH, JSON.stringify(state));
  } catch {
    // state is a convenience, never a reason to stop trading
  }
}

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${KEY}`,
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// Hourly closes for the last four days from Hyperliquid's public API.
async function hourlyCloses(coin) {
  const end = Date.now();
  const res = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "candleSnapshot",
      req: { coin, interval: "1h", startTime: end - 4 * 24 * 3600 * 1000, endTime: end },
    }),
  });
  if (!res.ok) throw new Error(`candles ${coin}: HTTP ${res.status}`);
  const rows = await res.json();
  return rows.map((r) => Number(r.c)).filter((v) => Number.isFinite(v) && v > 0);
}

function ema(values, span) {
  const k = 2 / (span + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

// Trend strength in [-1, 1] plus a daily-volatility estimate for sizing.
function signal(closes) {
  const n = closes.length;
  const last = closes[n - 1];
  const mom24 = last / closes[n - 25] - 1;
  const mom72 = last / closes[n - 73] - 1;
  const slope = ema(closes.slice(-48), 12) / ema(closes.slice(-48), 36) - 1;
  const rets = [];
  for (let i = n - 48; i < n; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  const dailyVol = Math.max(0.008, Math.sqrt(variance) * Math.sqrt(24));
  // Scale each horizon by its own noise so strength is comparable across coins.
  const z = 0.55 * (mom24 / dailyVol) + 0.3 * (mom72 / (dailyVol * Math.sqrt(3))) + 0.15 * (slope / dailyVol);
  return { price: last, strength: Math.tanh(z * 1.15), dailyVol, mom24, mom72 };
}

async function cycle() {
  const [account, posList] = await Promise.all([api("/v1/account"), api("/v1/positions")]);
  const equity = Number(account.equity ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error("equity unavailable");

  const today = new Date().toISOString().slice(0, 10);
  if (state.day !== today) {
    state.day = today;
    state.dayStartEquity = equity;
  }
  state.peak = Math.max(state.peak || equity, equity);
  const drawdown = 1 - equity / state.peak;
  const dayReturn = state.dayStartEquity > 0 ? equity / state.dayStartEquity - 1 : 0;

  // Risk budget: full size while calm, cut hard when bleeding, bank green days.
  let risk = 1;
  if (drawdown > 0.02) risk = Math.max(0.3, 1 - (drawdown - 0.02) * 9);
  if (dayReturn > 0.025) risk *= 0.45; // protect a strong split
  else if (dayReturn > 0.012) risk *= 0.7;
  if (dayReturn < -0.018) risk *= 0.5; // stop a red split getting worse
  // Into the final hours, flatten gradually: a last-day swing has no time
  // to recover and MPPM would annualize the damage.
  const hoursLeft = (DEADLINE - Date.now()) / 3600000;
  if (hoursLeft < 6) risk *= Math.max(0.1, hoursLeft / 6);

  const held = new Map();
  for (const p of posList.items ?? []) held.set(String(p.symbol), Number(p.qty ?? 0));

  const targets = [];
  for (const coin of UNIVERSE) {
    let s;
    try {
      const closes = await hourlyCloses(coin);
      if (closes.length < 74) continue;
      s = signal(closes);
    } catch (err) {
      console.log(`  ${coin} price fetch failed: ${err.message}`);
      continue;
    }
    // Inverse-vol sizing: a 3%-vol coin may carry ~1.5x a 4.5%-vol coin.
    const volWeight = Math.min(NAME_CAP, 0.014 / s.dailyVol);
    let frac = s.strength * volWeight * risk;
    if (Math.abs(s.strength) < 0.12) frac = 0; // no signal, no position
    targets.push({ coin, symbol: `${coin}-PERP.HYPERLIQUID`, price: s.price, frac, s });
  }

  const gross = targets.reduce((a, t) => a + Math.abs(t.frac), 0);
  const scale = gross > GROSS_CAP ? GROSS_CAP / gross : 1;

  console.log(
    `[${new Date().toISOString()}] equity=${equity.toFixed(2)} dd=${(drawdown * 100).toFixed(2)}% ` +
      `day=${(dayReturn * 100).toFixed(2)}% risk=${risk.toFixed(2)} gross=${(gross * scale).toFixed(2)}`,
  );

  for (const t of targets) {
    const targetNotional = t.frac * scale * equity;
    const currentQty = held.get(t.symbol) ?? 0;
    const currentNotional = currentQty * t.price;
    let delta = targetNotional - currentNotional;
    console.log(
      `  ${t.symbol} px=${t.price} str=${t.s.strength.toFixed(2)} mom24=${(t.s.mom24 * 100).toFixed(2)}% ` +
        `vol=${(t.s.dailyVol * 100).toFixed(2)}% cur=$${currentNotional.toFixed(0)} tgt=$${targetNotional.toFixed(0)}`,
    );
    if (Math.abs(delta) < BAND * equity && targetNotional !== 0) continue;
    if (targetNotional === 0 && currentQty === 0) continue;
    // One order may open at most 25% of equity; walk big moves in slices
    // across cycles instead of being refused outright.
    const maxStep = ORDER_CAP * equity;
    if (Math.abs(delta) > maxStep && Math.sign(delta) === Math.sign(targetNotional || delta)) {
      delta = Math.sign(delta) * maxStep;
    }
    let qty = Math.abs(delta) / t.price;
    const step = QTY_STEP[t.coin] ?? 0.01;
    qty = Math.floor(qty / step) * step;
    if (!(qty > 0)) continue;
    const decimals = Math.max(0, -Math.floor(Math.log10(step)));
    const clientOrderId = `mf1.${COMMIT8}.${++state.seq}`;
    const order = {
      client_order_id: clientOrderId,
      symbol: t.symbol,
      asset_class: "crypto",
      side: delta > 0 ? "buy" : "sell",
      type: "market",
      qty: qty.toFixed(decimals),
      time_in_force: "gtc",
    };
    if (DRY_RUN) {
      console.log(`  [dry] ${order.side} ${order.qty} ${t.symbol} id=${clientOrderId}`);
      continue;
    }
    try {
      const accepted = await api("/v1/orders", { method: "POST", body: JSON.stringify(order) });
      console.log(
        `  ${order.side} ${order.qty} ${t.symbol} id=${clientOrderId} status=${accepted.order?.status ?? "accepted"}`,
      );
    } catch (err) {
      // If the venue names a different quantity step, learn it and retry
      // once at the floored size instead of losing the whole cycle.
      const match = /"increment":"([0-9.]+)"/.exec(err.message);
      if (!match) {
        console.log(`  ${t.symbol} order refused: ${err.message}`);
      } else {
        const learned = Number(match[1]);
        QTY_STEP[t.coin] = learned;
        const retryQty = Math.floor((Math.abs(delta) / t.price) / learned) * learned;
        const retryDecimals = Math.max(0, -Math.floor(Math.log10(learned)));
        order.qty = retryQty.toFixed(retryDecimals);
        order.client_order_id = `mf1.${COMMIT8}.${++state.seq}`;
        try {
          const accepted = await api("/v1/orders", { method: "POST", body: JSON.stringify(order) });
          console.log(
            `  ${order.side} ${order.qty} ${t.symbol} id=${order.client_order_id} status=${accepted.order?.status ?? "accepted"} (step ${learned})`,
          );
        } catch (retryErr) {
          console.log(`  ${t.symbol} retry refused: ${retryErr.message}`);
        }
      }
    }
    saveState();
  }
  saveState();
}

console.log(
  `Nusantara Crypto Current starting commit8=${COMMIT8} poll=${POLL_MS / 1000}s dry=${DRY_RUN} universe=${UNIVERSE.join(",")}`,
);
for (;;) {
  try {
    await cycle();
  } catch (err) {
    console.log(`[${new Date().toISOString()}] cycle error: ${err.message}`);
  }
  if (process.env.RUN_ONCE === "1") break;
  await new Promise((r) => setTimeout(r, POLL_MS));
}
