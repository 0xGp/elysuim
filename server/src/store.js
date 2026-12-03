/**
 * Persist wrap summaries for live stats + speed board.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.WRAP_DATA_DIR || path.join(__dirname, "..", "data");
const STORE_PATH = path.join(DATA_DIR, "wraps.json");

function emptyStore() {
  return { walletsWrapped: 0, wraps: {}, updatedAt: null };
}

function load() {
  try {
    if (!fs.existsSync(STORE_PATH)) return emptyStore();
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
    return {
      walletsWrapped: Number(raw.walletsWrapped) || 0,
      wraps: raw.wraps && typeof raw.wraps === "object" ? raw.wraps : {},
      updatedAt: raw.updatedAt || null,
    };
  } catch {
    return emptyStore();
  }
}

function save(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${STORE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, STORE_PATH);
}

function shortAddr(a) {
  const s = (a || "").toLowerCase();
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

function fmtUsd(n) {
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${Math.round(n || 0)}`;
}

function summarize(wallet) {
  const fumble = wallet.biggestFumble;
  return {
    address: wallet.address,
    short: wallet.short || shortAddr(wallet.address),
    netHype: wallet.netHype || 0,
    winRate: wallet.winRate || 0,
    uniqueMemes: wallet.uniqueMemes || 0,
    fumbledUsd: wallet.fumbledUsd || 0,
    rugsEaten: wallet.rugsEaten || 0,
    swaps: wallet.swaps || wallet.ascendSwaps || 0,
    txCount: wallet.txCount || 0,
    persona: wallet.persona?.name || null,
    bestToken: wallet.bestToken || null,
    bestPnl: wallet.bestPnl || 0,
    worstToken: wallet.worstToken || null,
    biggestFumbleTicker: fumble?.ticker || null,
    biggestFumbleUsd: fumble?.fumbledUsd || 0,
    scannedAt: wallet.scannedAt || new Date().toISOString(),
  };
}

let store = load();

export function recordWrap(wallet) {
  if (!wallet?.address) return;
  const key = wallet.address.toLowerCase();
  const isNew = !store.wraps[key];
  store.wraps[key] = summarize(wallet);
  if (isNew) store.walletsWrapped += 1;
  store.updatedAt = new Date().toISOString();
  save(store);
}

export function getStats() {
  return {
    walletsWrapped: store.walletsWrapped,
    uniqueTracked: Object.keys(store.wraps).length,
    updatedAt: store.updatedAt,
  };
}

export function getBoard(limit = 10) {
  const rows = Object.values(store.wraps);
  const top = (arr, mapFn) =>
    arr.slice(0, limit).map(mapFn);

  const byFumble = [...rows].sort((a, b) => b.fumbledUsd - a.fumbledUsd);
  const byWorst = [...rows].sort((a, b) => a.netHype - b.netHype);
  const byBest = [...rows].sort((a, b) => b.netHype - a.netHype);
  const byAped = [...rows].sort((a, b) => b.uniqueMemes - a.uniqueMemes);

  return {
    fumbles: top(byFumble, (w) => ({
      addr: w.short,
      desc: w.biggestFumbleTicker
        ? `${w.biggestFumbleTicker} left on table`
        : `fumbled ${fmtUsd(w.fumbledUsd)} across ${w.uniqueMemes} coins`,
      val: fmtUsd(w.fumbledUsd),
      address: w.address,
    })),
    worst: top(byWorst, (w) => ({
      addr: w.short,
      desc: `net ${w.netHype} HYPE · ${w.rugsEaten} rugs · ${w.winRate}% win`,
      val: `${w.netHype >= 0 ? "+" : ""}${w.netHype}`,
      address: w.address,
    })),
    best: top(byBest, (w) => ({
      addr: w.short,
      desc: `net ${w.netHype >= 0 ? "+" : ""}${w.netHype} HYPE · ${w.uniqueMemes} coins · ${w.persona || "trader"}`,
      val: `${w.netHype >= 0 ? "+" : ""}${w.netHype}`,
      address: w.address,
    })),
    aped: top(byAped, (w) => ({
      addr: w.short,
      desc: `${w.uniqueMemes} unique tokens touched · ${w.swaps} swaps`,
      val: String(w.uniqueMemes),
      address: w.address,
    })),
  };
}
