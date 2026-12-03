/**
 * Build an Elysium Wrapped payload from explorer transfers.
 *
 * Buy / sell: meme ERC-20 ± quote (WHYPE / USDC / KNTQ) in the same tx.
 * Fumble: soldUsd × (athMc / exitMc − 1) using Dexscreener MC when available,
 * else peak implied price from the wallet's own sells.
 */

import {
  ADDR,
  QUOTES,
  fetchAccountPages,
  fetchHypeUsd,
} from "./explorer.js";
import { fetchWalletViaHypersync, hypersyncConfigured } from "./hypersync.js";
import { enrichMarketData } from "./prices.js";

const ZERO = "0x0000000000000000000000000000000000000000";

function shortAddr(a) {
  const s = a.toLowerCase();
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

function toAmount(value, decimals) {
  const d = Number(decimals || 18);
  try {
    const n = BigInt(value || "0");
    const base = 10n ** BigInt(d);
    const whole = n / base;
    const frac = n % base;
    return Number(whole) + Number(frac) / Number(base);
  } catch {
    return 0;
  }
}

function quoteToHype(ca, amount, hypeUsd) {
  if (ca === ADDR.whype) return amount;
  if (ca === ADDR.usdc) return hypeUsd > 0 ? amount / hypeUsd : 0;
  if (ca === ADDR.kntq) return amount; // treat 1 KNTQ ≈ 1 HYPE for wrap scoring
  return 0;
}

function pairLabel(ca) {
  if (ca === ADDR.whype) return "HYPE";
  if (ca === ADDR.usdc) return "USDC";
  if (ca === ADDR.kntq) return "KNTQ";
  return "HYPE";
}

/** General venue label — any Elysium swap / transfer, not a single router. */
function venueFor(hasQuoteSwap) {
  return hasQuoteSwap ? "Elysium" : "Transfer";
}

function pickPersona(wallet) {
  const { bridges, uniqueMemes, winRate, netHype, rugsEaten, swaps, activeHour } = wallet;
  if (bridges >= 20 && uniqueMemes >= 40) {
    return {
      name: "The Bridge Ape",
      line: "You ferried size HyperEVM → Elysium and traded whatever the tape threw at you.",
      icon: "🌉",
    };
  }
  if (rugsEaten >= 8 || (winRate < 35 && uniqueMemes >= 25)) {
    return {
      name: "Rug Connoisseur",
      line: "You tasted every chart. Some ran. Most taught expensive lessons.",
      icon: "☠️",
    };
  }
  if (netHype >= 50 && winRate >= 55) {
    return {
      name: "Tape Sniper",
      line: "Fast fills, green ledger, and just enough restraint to keep the bags light.",
      icon: "🎯",
    };
  }
  if (activeHour <= 5 || activeHour >= 22) {
    return {
      name: "Night Shift Degenerate",
      line: `Your peak hour was ${String(activeHour).padStart(2, "0")}:00 UTC. Sleep is for closed charts.`,
      icon: "🌙",
    };
  }
  if (swaps >= 100) {
    return {
      name: "Full-Time Degenerate",
      line: "You lived in the mempool. Tokens first. Thesis later.",
      icon: "🦍",
    };
  }
  return {
    name: "Elysium Tourist",
    line: "You showed up on-chain, touched a few coins, and left receipts.",
    icon: "🧭",
  };
}

function enrichAndSummarize(wallet) {
  const hypeUsd = Number(wallet.hypeUsd || 0);
  const coins = (wallet.coins || []).map((coin) => {
    const realized =
      coin.status === "open"
        ? coin.markPnlHype || 0
        : coin.soldHype - coin.boughtHype;
    let fumbled = 0;
    // Sold early vs later ATH
    if (coin.soldUsd > 0 && coin.exitMc > 0 && coin.athMc > coin.exitMc) {
      fumbled = coin.soldUsd * (coin.athMc / coin.exitMc - 1);
    } else if (
      // Never sold (rug / bag) — opportunity cost vs ATH from entry
      coin.boughtHype > 0 &&
      coin.soldHype <= 0 &&
      coin.entryMc > 0 &&
      coin.athMc > coin.entryMc
    ) {
      const boughtUsd = coin.boughtHype * hypeUsd;
      fumbled = boughtUsd * (coin.athMc / coin.entryMc - 1);
    }
    return {
      ...coin,
      realizedPnlHype: Math.round(realized * 100) / 100,
      fumbledUsd: Math.round(fumbled),
      bought: coin.boughtHype > 0,
      sold: coin.soldHype > 0,
      isWin: coin.status === "win",
      isLoss: coin.status === "loss" || coin.status === "rug",
      isFumble: fumbled > 500,
    };
  });

  const closed = coins.filter((c) => c.status !== "open");
  const wins = closed.filter((c) => c.realizedPnlHype > 0);
  const losses = closed.filter((c) => c.realizedPnlHype <= 0);
  const rugs = coins.filter((c) => c.status === "rug");
  const best = [...coins].sort((a, b) => b.realizedPnlHype - a.realizedPnlHype)[0];
  const worst = [...coins].sort((a, b) => a.realizedPnlHype - b.realizedPnlHype)[0];
  const biggestFumble = [...coins].sort((a, b) => b.fumbledUsd - a.fumbledUsd)[0];

  wallet.coins = coins;
  wallet.tokensTraded = coins;
  wallet.wins = wins.length;
  wallet.losses = losses.length;
  wallet.closedTrades = closed.length;
  wallet.winRate = closed.length ? Math.round((wins.length / closed.length) * 100) : 0;
  wallet.netHype = Math.round(coins.reduce((s, c) => s + c.realizedPnlHype, 0) * 100) / 100;
  wallet.fumbledUsd = coins.reduce((s, c) => s + c.fumbledUsd, 0);
  wallet.biggestFumble = biggestFumble || null;
  wallet.memesBought = coins.filter((c) => c.bought).length;
  wallet.memesSold = coins.filter((c) => c.sold).length;
  wallet.uniqueMemes = coins.length;
  wallet.rugsEaten = rugs.length;
  if (best) {
    wallet.bestToken = best.ticker.replace(/^\$/, "");
    wallet.bestPnl = best.realizedPnlHype;
  }
  if (worst) {
    wallet.worstToken = worst.ticker.replace(/^\$/, "");
    wallet.worstPnl = worst.realizedPnlHype;
  }
  return wallet;
}

function buildPnlPoints(coins) {
  const closed = coins
    .filter((c) => c.status !== "open")
    .sort((a, b) => (a.lastTs || 0) - (b.lastTs || 0));
  if (!closed.length) return [0, 0, 0, 0, 0, 0, 0, 0];
  let run = 0;
  const pts = [0];
  for (const c of closed) {
    run += c.soldHype - c.boughtHype;
    pts.push(Math.round(run * 10) / 10);
  }
  while (pts.length < 8) pts.push(pts[pts.length - 1]);
  if (pts.length > 12) {
    const step = (pts.length - 1) / 11;
    return Array.from({ length: 12 }, (_, i) => pts[Math.round(i * step)]);
  }
  return pts;
}

function report(onProgress, update) {
  try {
    onProgress?.(update);
  } catch (_) {
    /* ignore UI progress errors */
  }
}

export async function buildWrap(address, { onProgress } = {}) {
  const started = Date.now();
  const addr = address.toLowerCase();
  if (!/^0x[a-f0-9]{40}$/.test(addr)) {
    const err = new Error("Invalid EVM address");
    err.status = 400;
    throw err;
  }

  report(onProgress, {
    stage: "start",
    pct: 2,
    detail: "Full history from block 0…",
  });

  const hypeUsdPromise = fetchHypeUsd();
  let tokenTxs;
  let txList;
  let dataSource = "blockscout";

  // Prefer Envio HyperSync when ENVIO_API_TOKEN is set (much faster bulk history).
  if (hypersyncConfigured()) {
    try {
      report(onProgress, {
        stage: "hypersync",
        pct: 8,
        detail: "HyperSync bulk pull…",
      });
      const hs = await fetchWalletViaHypersync(addr);
      tokenTxs = hs.tokenTxs;
      txList = hs.txList;
      dataSource = "hypersync";
      report(onProgress, {
        stage: "hypersync",
        pct: 55,
        detail: `HyperSync · ${tokenTxs.length} transfers · ${txList.length} txs`,
      });
      // Fill missing symbols/decimals from a single BlockScout page when possible
      try {
        const sample = await fetchAccountPages("tokentx", addr, {
          maxPages: 20,
          onProgress: (p) =>
            report(onProgress, { ...p, pct: Math.min(62, 55 + (p.pct || 0) * 0.1) }),
        });
        const meta = new Map(
          sample.map((t) => [
            (t.contractAddress || "").toLowerCase(),
            {
              tokenSymbol: t.tokenSymbol,
              tokenName: t.tokenName,
              tokenDecimal: t.tokenDecimal,
            },
          ]),
        );
        for (const t of tokenTxs) {
          const m = meta.get(t.contractAddress);
          if (!m) continue;
          if (m.tokenSymbol) t.tokenSymbol = m.tokenSymbol;
          if (m.tokenName) t.tokenName = m.tokenName;
          if (m.tokenDecimal) t.tokenDecimal = m.tokenDecimal;
        }
      } catch (_) {
        /* symbols stay ??? — still usable for PnL via decimals=18 default */
      }
    } catch (err) {
      console.error("HyperSync failed, falling back to BlockScout:", err.message);
      tokenTxs = await fetchAccountPages("tokentx", addr, {
        onProgress,
        progressBase: 5,
        progressSpan: 30,
      });
      txList = await fetchAccountPages("txlist", addr, {
        onProgress,
        progressBase: 36,
        progressSpan: 28,
      });
      dataSource = "blockscout";
    }
  } else {
    // Sequential explorer pulls — BlockScout rate-limits concurrent account queries.
    tokenTxs = await fetchAccountPages("tokentx", addr, {
      onProgress,
      progressBase: 5,
      progressSpan: 30,
    });
    txList = await fetchAccountPages("txlist", addr, {
      onProgress,
      progressBase: 36,
      progressSpan: 28,
    });
  }
  const hypeUsd = await hypeUsdPromise;
  report(onProgress, {
    stage: "ledger",
    pct: 66,
    detail: `Pairing ${tokenTxs.length} transfers across ${txList.length} txs…`,
  });

  const txMeta = new Map();
  for (const tx of txList) {
    txMeta.set(tx.hash, tx);
  }

  const byHash = new Map();
  for (const t of tokenTxs) {
    const list = byHash.get(t.hash) || [];
    list.push(t);
    byHash.set(t.hash, list);
  }

  /** @type {Map<string, any>} */
  const ledgers = new Map();
  let swaps = 0;
  let bridges = 0;
  let bridgeIn = 0;
  let bridgeOut = 0;
  let bridgeVolHype = 0;
  const hourHist = new Array(24).fill(0);
  const pairCounts = { HYPE: 0, USDC: 0, KNTQ: 0 };
  let approvals = 0;
  let reverts = 0;
  let gasNative = 0;
  let fastestSec = null;
  let prevBuyTs = null;
  let buysFilled = 0;

  for (const tx of txList) {
    const ts = Number(tx.timeStamp || 0);
    if (ts) hourHist[Math.floor((ts % 86400) / 3600)] += 1;
    const gasUsed = Number(tx.gasUsed || 0);
    const gasPrice = Number(tx.gasPrice || 0);
    gasNative += (gasUsed * gasPrice) / 1e18;
    if (tx.isError === "1" || tx.txreceipt_status === "0") reverts += 1;
    const input = (tx.input || "").toLowerCase();
    if (input.startsWith("0x095ea7b3")) approvals += 1;
  }

  function ensureLedger(ca, sym, venue, pair, ts) {
    let g = ledgers.get(ca);
    if (!g) {
      g = {
        ca,
        ticker: sym.startsWith("$") ? sym : `$${sym}`,
        venue,
        pair,
        boughtHype: 0,
        soldHype: 0,
        soldUsd: 0,
        tokensIn: 0,
        tokensOut: 0,
        buyPrices: [],
        sellPrices: [],
        firstTs: ts,
        lastTs: ts,
        note: "",
      };
      ledgers.set(ca, g);
    }
    g.lastTs = Math.max(g.lastTs || 0, ts || 0);
    g.firstTs = Math.min(g.firstTs || ts || 0, ts || g.firstTs || 0);
    if (venue === "Elysium") g.venue = "Elysium";
    if (pair && pair !== "HYPE") g.pair = pair;
    return g;
  }

  function applyBuy(g, tokenAmt, buyH, ts) {
    g.tokensIn += tokenAmt;
    g.boughtHype += buyH;
    if (tokenAmt > 0 && buyH > 0) g.buyPrices.push(buyH / tokenAmt);
    if (prevBuyTs != null && ts > prevBuyTs) {
      const gap = ts - prevBuyTs;
      if (gap > 0 && (fastestSec == null || gap < fastestSec)) fastestSec = gap;
    }
    prevBuyTs = ts;
    if (buyH > 0) buysFilled += 1;
  }

  function applySell(g, tokenAmt, sellH) {
    g.tokensOut += tokenAmt;
    g.soldHype += sellH;
    g.soldUsd += sellH * hypeUsd;
    if (tokenAmt > 0 && sellH > 0) g.sellPrices.push(sellH / tokenAmt);
  }

  // Flatten transfers for secondary matching
  const memeEvents = [];
  const quoteOutEvents = [];
  const quoteInEvents = [];
  const attributed = new Set(); // `${hash}:${ca}:${dir}:${idx}`

  for (const [hash, transfers] of byHash) {
    const meta = txMeta.get(hash);
    const ts = Number(transfers[0]?.timeStamp || meta?.timeStamp || 0);
    const block = String(transfers[0]?.blockNumber || meta?.blockNumber || "");
    const memes = [];
    const quotes = [];

    transfers.forEach((t, idx) => {
      const ca = (t.contractAddress || "").toLowerCase();
      const amount = toAmount(t.value, t.tokenDecimal);
      const dir = (t.to || "").toLowerCase() === addr ? "IN" : "OUT";
      const row = {
        idx,
        hash,
        ca,
        sym: t.tokenSymbol || "???",
        amount,
        dir,
        from: (t.from || "").toLowerCase(),
        to: (t.to || "").toLowerCase(),
        ts: Number(t.timeStamp || ts),
        block: String(t.blockNumber || block),
      };
      if (QUOTES.has(ca)) {
        quotes.push(row);
        if (dir === "OUT") quoteOutEvents.push(row);
        else quoteInEvents.push(row);
        if (ca === ADDR.whype && (row.from === ZERO || row.to === ZERO)) {
          bridges += 1;
          bridgeVolHype += quoteToHype(ca, amount, hypeUsd);
          if (dir === "IN") bridgeIn += 1;
          else bridgeOut += 1;
        }
      } else {
        memes.push(row);
        memeEvents.push(row);
      }
    });

    if (!memes.length) continue;

    const quoteOut = quotes.filter((q) => q.dir === "OUT");
    const quoteIn = quotes.filter((q) => q.dir === "IN");
    let spentHype = quoteOut.reduce((s, q) => s + quoteToHype(q.ca, q.amount, hypeUsd), 0);
    let recvHype = quoteIn.reduce((s, q) => s + quoteToHype(q.ca, q.amount, hypeUsd), 0);
    const primaryQuote = quoteOut[0] || quoteIn[0];
    let pair = primaryQuote ? pairLabel(primaryQuote.ca) : "HYPE";

    // Native HYPE sent with the tx (common swap path)
    const nativeSent = toAmount(meta?.value || "0", 18);
    if (spentHype <= 0 && nativeSent > 0 && memes.some((m) => m.dir === "IN")) {
      spentHype = nativeSent;
      pair = "HYPE";
    }

    const hasQuoteSwap = spentHype > 0 || recvHype > 0 || nativeSent > 0;
    if (hasQuoteSwap) swaps += 1;
    if (pairCounts[pair] != null && (spentHype > 0 || recvHype > 0)) pairCounts[pair] += 1;

    const venue = venueFor(hasQuoteSwap);
    const ins = memes.filter((m) => m.dir === "IN");
    const outs = memes.filter((m) => m.dir === "OUT");

    for (const m of memes) {
      const g = ensureLedger(m.ca, m.sym, venue, pair, m.ts);
      if (m.dir === "IN") {
        const buyH = spentHype > 0 ? spentHype / (ins.length || 1) : 0;
        applyBuy(g, m.amount, buyH, m.ts);
        if (buyH > 0) attributed.add(`${m.hash}:${m.ca}:IN`);
      } else {
        const sellH = recvHype > 0 ? recvHype / (outs.length || 1) : 0;
        applySell(g, m.amount, sellH);
        if (sellH > 0) attributed.add(`${m.hash}:${m.ca}:OUT`);
      }
    }

    for (const q of quoteOut) attributed.add(`q:${q.hash}:${q.ca}:${q.idx}`);
    for (const q of quoteIn) attributed.add(`q:${q.hash}:${q.ca}:${q.idx}`);
  }

  // Secondary: same-block / ± window matching for leftover quote legs
  function greedyMatch(memes, quotes, dir) {
    const pendingMemes = memes
      .filter((m) => m.dir === dir && !attributed.has(`${m.hash}:${m.ca}:${dir}`))
      .sort((a, b) => a.ts - b.ts);
    const pendingQuotes = quotes
      .filter((q) => !attributed.has(`q:${q.hash}:${q.ca}:${q.idx}`))
      .sort((a, b) => a.ts - b.ts);
    const usedQ = new Set();

    for (const m of pendingMemes) {
      let best = -1;
      let bestScore = Infinity;
      for (let i = 0; i < pendingQuotes.length; i++) {
        if (usedQ.has(i)) continue;
        const q = pendingQuotes[i];
        const dt = Math.abs(q.ts - m.ts);
        if (dt > 12) continue;
        const sameBlock = q.block && m.block && q.block === m.block;
        const score = (sameBlock ? 0 : 100) + dt;
        if (score < bestScore) {
          bestScore = score;
          best = i;
        }
      }
      if (best < 0) continue;
      usedQ.add(best);
      const q = pendingQuotes[best];
      attributed.add(`q:${q.hash}:${q.ca}:${q.idx}`);
      attributed.add(`${m.hash}:${m.ca}:${dir}`);
      const hype = quoteToHype(q.ca, q.amount, hypeUsd);
      const pair = pairLabel(q.ca);
      if (pairCounts[pair] != null) pairCounts[pair] += 1;
      swaps += 1;
      const g = ensureLedger(m.ca, m.sym, venueFor(true), pair, m.ts);
      // tokens already counted in first pass — only add quote delta
      if (dir === "IN") {
        g.boughtHype += hype;
        if (m.amount > 0 && hype > 0) {
          g.buyPrices.push(hype / m.amount);
          buysFilled += 1;
        }
      } else {
        g.soldHype += hype;
        g.soldUsd += hype * hypeUsd;
        if (m.amount > 0 && hype > 0) g.sellPrices.push(hype / m.amount);
      }
    }
  }

  greedyMatch(memeEvents, quoteOutEvents, "IN");
  greedyMatch(memeEvents, quoteInEvents, "OUT");

  // Ensure every token touched has a ledger row even if unpaired (transfer / airdrop)
  for (const m of memeEvents) {
    ensureLedger(m.ca, m.sym, venueFor(false), "HYPE", m.ts);
  }

  // Market + ATH for top traded / open names (DexScreener + GeckoTerminal, free)
  const ranked = [...ledgers.values()].sort(
    (a, b) => b.boughtHype + b.soldHype - (a.boughtHype + a.soldHype),
  );
  report(onProgress, {
    stage: "prices",
    pct: 68,
    detail: "On-chain ledger built · fetching Elysium prices + ATH…",
  });
  const market = await enrichMarketData(
    ranked.slice(0, 60).map((c) => c.ca),
    { onProgress },
  );

  report(onProgress, {
    stage: "pnl",
    pct: 92,
    detail: "Computing wins, rugs, fumbles…",
  });

  const coins = [];
  for (const g of ranked) {
    const remaining = Math.max(0, g.tokensIn - g.tokensOut);
    const entryPrice =
      g.buyPrices.length > 0
        ? g.buyPrices.reduce((s, x) => s + x, 0) / g.buyPrices.length
        : 0;
    const exitPrice =
      g.sellPrices.length > 0
        ? g.sellPrices.reduce((s, x) => s + x, 0) / g.sellPrices.length
        : 0;
    const peakSell =
      g.sellPrices.length > 0 ? Math.max(...g.sellPrices) : exitPrice;
    const peakBuy =
      g.buyPrices.length > 0 ? Math.max(...g.buyPrices) : entryPrice;
    const peakPxHype = Math.max(peakSell || 0, peakBuy || 0, exitPrice || 0, entryPrice || 0);

    const mkt = market.get(g.ca);
    const currentMc = mkt?.marketCap || 0;
    const currentPxUsd = mkt?.priceUsd || 0;
    const currentPxHype = currentPxUsd > 0 && hypeUsd > 0 ? currentPxUsd / hypeUsd : 0;

    // Fallback relative scale when no DEX MC (still keeps fumble ratios sane)
    const scale = 1_000_000 * hypeUsd;
    let entryMc = entryPrice > 0 ? entryPrice * scale : null;
    let exitMc = exitPrice > 0 ? exitPrice * scale : null;
    let athMc = peakPxHype > 0 ? peakPxHype * scale : 0;

    if (currentMc > 0 && currentPxHype > 0) {
      if (exitPrice > 0) exitMc = currentMc * (exitPrice / currentPxHype);
      if (entryPrice > 0) entryMc = currentMc * (entryPrice / currentPxHype);
      // Wallet-observed ATH: scale peak trade price to current MC
      if (peakPxHype > 0) {
        athMc = Math.max(athMc, currentMc * (peakPxHype / currentPxHype));
      }
      athMc = Math.max(athMc, currentMc, exitMc || 0);
    } else if (currentMc > 0) {
      athMc = Math.max(currentMc, athMc);
      if (!exitMc) exitMc = currentMc;
    }

    // GeckoTerminal OHLCV high → ATH MC (best free chain ATH signal)
    if (mkt?.athMc > 0) {
      athMc = Math.max(athMc, mkt.athMc);
    } else if (mkt?.athUsd > 0 && currentPxUsd > 0 && currentMc > 0) {
      athMc = Math.max(athMc, currentMc * (mkt.athUsd / currentPxUsd));
    }

    const closed =
      remaining / Math.max(g.tokensIn, 1e-18) < 0.05 ||
      (g.soldHype > 0 && remaining < g.tokensIn * 0.05);
    const realized = g.soldHype - g.boughtHype;
    let status = "open";
    let markPnlHype = 0;
    if (!closed && g.boughtHype > 0) {
      status = "open";
      if (currentPxHype > 0 && remaining > 0) {
        markPnlHype = remaining * currentPxHype - (g.boughtHype - g.soldHype);
      }
    } else if (g.boughtHype > 0 && g.soldHype <= g.boughtHype * 0.2 && realized < 0) {
      status = "rug";
    } else if (realized > 0) {
      status = "win";
    } else if (g.boughtHype > 0 || g.soldHype > 0) {
      status = "loss";
    } else {
      continue;
    }

    // Skip dust / transfer-only noise
    if (g.boughtHype < 0.0001 && g.soldHype < 0.0001 && status !== "open") continue;
    if (g.boughtHype < 0.0001 && status === "open" && remaining <= 0) continue;

    coins.push({
      ticker: g.ticker,
      venue: g.venue,
      pair: g.pair,
      boughtHype: Math.round(g.boughtHype * 1000) / 1000,
      soldHype: Math.round(g.soldHype * 1000) / 1000,
      soldUsd: Math.round(g.soldUsd * 100) / 100,
      entryMc: entryMc ? Math.round(entryMc) : null,
      exitMc: status === "open" ? null : exitMc ? Math.round(exitMc) : null,
      athMc: athMc ? Math.round(athMc) : null,
      status,
      markPnlHype: Math.round(markPnlHype * 100) / 100,
      note: status === "open" ? "still holding" : g.venue,
      ca: g.ca,
      lastTs: g.lastTs,
      priceSource: mkt?.source || (athMc ? "wallet_peak" : null),
    });
  }

  // Prefer meaningful coins: has quote spend/receive
  coins.sort((a, b) => b.boughtHype + b.soldHype - (a.boughtHype + a.soldHype));

  let activeHour = 0;
  for (let h = 1; h < 24; h++) if (hourHist[h] > hourHist[activeHour]) activeHour = h;

  const protocols = [
    { name: "Swaps / trades", txs: swaps },
    { name: "Other contracts", txs: Math.max(0, txList.length - swaps - bridges) },
    { name: "HyperEVM ↔ Elysium Bridge", txs: bridges },
    { name: "Approvals", txs: approvals },
    { name: "Failed / reverted", txs: reverts },
  ].filter((p) => p.txs > 0);

  const wallet = {
    address: addr,
    short: shortAddr(addr),
    live: true,
    dataSource,
    priceSources: ["blockscout", "dexscreener", "geckoterminal"],
    scanMode: "full_history",
    startBlock: Number(process.env.WRAP_START_BLOCK || 0),
    hypeUsd,
    scannedAt: new Date().toISOString(),
    durationMs: 0,
    txCount: txList.length,
    tokenTransferCount: tokenTxs.length,
    txPercentile: Math.min(99, Math.round(Math.log10(txList.length + 1) * 40)),
    fastestSec: fastestSec != null ? Math.max(0.1, Math.round(fastestSec * 10) / 10) : 0.2,
    gasUsd: Math.round(gasNative * hypeUsd * 100) / 100,
    reverts,
    activeHour,
    bridges,
    bridgeIn,
    bridgeOut,
    bridgeVolHype: Math.round(bridgeVolHype * 10) / 10,
    swaps,
    ascendSwaps: swaps, // back-compat for older frontend
    launchesSniped: buysFilled,
    pairsUsed: pairCounts,
    protocols,
    coins,
    activity: {
      buys: coins.reduce((s, c) => s + (c.boughtHype > 0 ? 1 : 0), 0),
      sells: coins.reduce((s, c) => s + (c.soldHype > 0 ? 1 : 0), 0),
      dexSwaps: swaps,
      bridges,
      approvals,
      failedSnipes: reverts,
      houseStakes: 0,
    },
    pnlPoints: [],
    bestToken: "—",
    bestPnl: 0,
    worstToken: "—",
    worstPnl: 0,
    persona: null,
  };

  enrichAndSummarize(wallet);
  wallet.pnlPoints = buildPnlPoints(wallet.coins);
  wallet.persona = pickPersona(wallet);
  wallet.durationMs = Date.now() - started;

  // Trim internal fields from coins for payload size
  wallet.coins = wallet.coins.map(({ lastTs, ca, priceSource, ...rest }) => rest);
  if (wallet.biggestFumble) {
    const { lastTs, ca, priceSource, ...rest } = wallet.biggestFumble;
    wallet.biggestFumble = rest;
  }

  report(onProgress, {
    stage: "done",
    pct: 100,
    detail: `${wallet.uniqueMemes} tokens · ${wallet.txCount} txs · ${(wallet.durationMs / 1000).toFixed(1)}s`,
  });

  return wallet;
}
