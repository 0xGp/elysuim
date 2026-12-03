/**
 * Free Elysium market data — DexScreener (live) + GeckoTerminal (OHLCV ATH).
 * No paid APIs (GMGN / Bitquery).
 */

const UA = process.env.WRAP_UA || "ElysiumWrapped/1.0 (+https://elysium.2-24-129-141.sslip.io)";
const GECKO = "https://api.geckoterminal.com/api/v2";
const DEX = "https://api.dexscreener.com";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url, { timeoutMs = 12_000 } = {}) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

/**
 * Live Elysium pairs from DexScreener (prefer chain=elysium).
 * Returns Map<ca, { marketCap, priceUsd, pairAddress, liquidityUsd }>
 */
export async function fetchDexCaps(tokenAddresses) {
  const unique = [...new Set(tokenAddresses.map((a) => a.toLowerCase()))].filter(Boolean);
  const caps = new Map();
  if (!unique.length) return caps;

  // Prefer chain-scoped endpoint — cleaner Elysium matches
  for (let i = 0; i < unique.length; i += 30) {
    const chunk = unique.slice(i, i + 30);
    try {
      const data = await fetchJson(`${DEX}/tokens/v1/elysium/${chunk.join(",")}`);
      const pairs = Array.isArray(data) ? data : data.pairs || [];
      for (const pair of pairs) {
        const base = (pair.baseToken?.address || "").toLowerCase();
        if (!base) continue;
        const mc = Number(pair.marketCap || pair.fdv || 0);
        const priceUsd = Number(pair.priceUsd || 0);
        const liq = Number(pair.liquidity?.usd || 0);
        const prev = caps.get(base);
        const score = liq + mc;
        if (!prev || score > prev.score) {
          caps.set(base, {
            marketCap: mc,
            priceUsd,
            pairAddress: pair.pairAddress || null,
            liquidityUsd: liq,
            score,
            source: "dexscreener",
          });
        }
      }
    } catch (_) {
      /* fall through to unscoped */
    }
    await sleep(80);
  }

  // Fill gaps via unscoped batch
  const missing = unique.filter((a) => !caps.has(a));
  for (let i = 0; i < missing.length; i += 30) {
    const chunk = missing.slice(i, i + 30);
    try {
      const data = await fetchJson(`${DEX}/latest/dex/tokens/${chunk.join(",")}`);
      for (const pair of data.pairs || []) {
        const base = (pair.baseToken?.address || "").toLowerCase();
        if (!base) continue;
        const mc = Number(pair.marketCap || pair.fdv || 0);
        const priceUsd = Number(pair.priceUsd || 0);
        const chain = pair.chainId || "";
        const prev = caps.get(base);
        const score = (chain === "elysium" ? 1e12 : 0) + mc;
        if (!prev || score > prev.score) {
          caps.set(base, {
            marketCap: mc,
            priceUsd,
            pairAddress: pair.pairAddress || null,
            liquidityUsd: Number(pair.liquidity?.usd || 0),
            score,
            source: "dexscreener",
          });
        }
      }
    } catch (_) {
      /* skip */
    }
    await sleep(80);
  }

  return caps;
}

/**
 * GeckoTerminal current prices for Elysium tokens (batch).
 */
export async function fetchGeckoLive(tokenAddresses) {
  const unique = [...new Set(tokenAddresses.map((a) => a.toLowerCase()))].filter(Boolean);
  const out = new Map();
  if (!unique.length) return out;

  for (let i = 0; i < unique.length; i += 30) {
    const chunk = unique.slice(i, i + 30);
    try {
      const data = await fetchJson(
        `${GECKO}/networks/elysium/tokens/multi/${chunk.join(",")}`,
        { timeoutMs: 15_000 },
      );
      for (const row of data.data || []) {
        const attrs = row.attributes || {};
        const ca = (attrs.address || row.id?.split("_").pop() || "").toLowerCase();
        if (!ca) continue;
        out.set(ca, {
          priceUsd: Number(attrs.price_usd || 0),
          marketCap: Number(attrs.market_cap_usd || attrs.fdv_usd || 0),
          fdv: Number(attrs.fdv_usd || 0),
          symbol: attrs.symbol || null,
          source: "geckoterminal",
        });
      }
    } catch (_) {
      /* soft-fail — DexScreener still covers live */
    }
    await sleep(700); // public GT ~10 req/min
  }
  return out;
}

/**
 * Approximate ATH USD price from GeckoTerminal daily OHLCV highs.
 * Rate-limited: only call for top tokens.
 */
export async function fetchGeckoAthPrices(tokenAddresses, { limit = 12, onProgress } = {}) {
  const unique = [...new Set(tokenAddresses.map((a) => a.toLowerCase()))]
    .filter(Boolean)
    .slice(0, limit);
  const ath = new Map();
  if (!unique.length) return ath;

  for (let i = 0; i < unique.length; i++) {
    const ca = unique[i];
    onProgress?.({
      stage: "ath",
      pct: 78 + Math.round((i / unique.length) * 12),
      detail: `ATH candles ${i + 1}/${unique.length}`,
      token: ca,
    });
    try {
      const pools = await fetchJson(
        `${GECKO}/networks/elysium/tokens/${ca}/pools?page=1`,
        { timeoutMs: 12_000 },
      );
      const pool = (pools.data || [])[0];
      const poolAddr = pool?.attributes?.address;
      if (!poolAddr) {
        await sleep(650);
        continue;
      }
      await sleep(650);
      const ohlcv = await fetchJson(
        `${GECKO}/networks/elysium/pools/${poolAddr}/ohlcv/day?aggregate=1&limit=1000&currency=usd`,
        { timeoutMs: 15_000 },
      );
      const rows = ohlcv?.data?.attributes?.ohlcv_list || [];
      // [timestamp, open, high, low, close, volume]
      const highs = rows.map((r) => Number(r?.[2] || 0)).filter((n) => n > 0);
      if (highs.length) {
        ath.set(ca, {
          athUsd: Math.max(...highs),
          candles: highs.length,
          pool: poolAddr,
          source: "geckoterminal_ohlcv",
        });
      }
    } catch (_) {
      /* skip token */
    }
    await sleep(700);
  }

  return ath;
}

/**
 * Merge live + ATH into one map used by wrap ledger.
 */
export async function enrichMarketData(tokenAddresses, { onProgress } = {}) {
  onProgress?.({ stage: "prices", pct: 70, detail: "DexScreener live prices…" });
  const dex = await fetchDexCaps(tokenAddresses);

  onProgress?.({ stage: "prices", pct: 74, detail: "GeckoTerminal live fill…" });
  let gecko = new Map();
  try {
    gecko = await fetchGeckoLive(tokenAddresses.slice(0, 60));
  } catch (_) {
    gecko = new Map();
  }

  const merged = new Map();
  for (const ca of tokenAddresses.map((a) => a.toLowerCase())) {
    const d = dex.get(ca);
    const g = gecko.get(ca);
    const priceUsd = d?.priceUsd || g?.priceUsd || 0;
    const marketCap = d?.marketCap || g?.marketCap || g?.fdv || 0;
    if (!priceUsd && !marketCap) continue;
    merged.set(ca, {
      priceUsd,
      marketCap,
      pairAddress: d?.pairAddress || null,
      source: d ? "dexscreener" : "geckoterminal",
    });
  }

  // ATH for top wallet tokens (public GT ~10 req/min — keep tight)
  const athTargets = tokenAddresses.map((a) => a.toLowerCase()).slice(0, 8);

  const ath = await fetchGeckoAthPrices(athTargets, {
    limit: 8,
    onProgress,
  });

  for (const [ca, info] of ath) {
    const row = merged.get(ca) || { priceUsd: 0, marketCap: 0, pairAddress: null, source: "geckoterminal" };
    row.athUsd = info.athUsd;
    row.athSource = info.source;
    row.athCandles = info.candles;
    if (row.priceUsd > 0 && row.marketCap > 0 && info.athUsd > 0) {
      row.athMc = row.marketCap * (info.athUsd / row.priceUsd);
    }
    merged.set(ca, row);
  }

  return merged;
}
