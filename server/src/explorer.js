/**
 * Elysium BlockScout helpers.
 * Full-history scan from block 0 — correctness over speed.
 */

const EXPLORER = process.env.ELYSIUM_EXPLORER || "https://elysium.kinetiq.xyz/api";
const UA = process.env.WRAP_UA || "ElysiumWrapped/1.0 (+https://elysium.2-24-129-141.sslip.io)";
const PAGE_SIZE = Number(process.env.WRAP_PAGE_SIZE || 100);
/** Hard cap only as a safety valve — default covers huge traders. */
const MAX_PAGES = Number(process.env.WRAP_MAX_PAGES || 500);
const START_BLOCK = Number(process.env.WRAP_START_BLOCK || 0);

export const ADDR = {
  whype: "0xba876237b0f021a6c6d852d6c26e107997cc5e81",
  usdc: "0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65",
  kntq: "0xe45a355d9e9cad2ad85f2d03e3ee3102a036acf0",
};

export const QUOTES = new Set([ADDR.whype, ADDR.usdc, ADDR.kntq]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url, { retries = 8, timeoutMs = 45_000 } = {}) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, Accept: "application/json" },
        signal: ctrl.signal,
      });
      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        await sleep(400 * (i + 1) * (i + 1));
        continue;
      }
      if (data && typeof data.result === "string") {
        lastErr = new Error(data.result);
        if (/too many calls|rate|max rate/i.test(data.result) || data.message === "NOTOK") {
          await sleep(900 * (i + 1));
          continue;
        }
        throw lastErr;
      }
      return data;
    } catch (err) {
      lastErr = err;
      await sleep(400 * (i + 1));
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr;
}

/**
 * Fetch full account history from startblock → tip.
 * Sequential pages (no parallel) so rate-limits never look like "end of history".
 */
export async function fetchAccountPages(
  action,
  address,
  { maxPages = MAX_PAGES, onProgress, progressBase = 5, progressSpan = 40 } = {},
) {
  const addr = address.toLowerCase();
  const all = [];
  let emptyStreak = 0;

  for (let page = 1; page <= maxPages; page++) {
    const url =
      `${EXPLORER}?module=account&action=${action}` +
      `&address=${addr}` +
      `&startblock=${START_BLOCK}` +
      `&endblock=99999999` +
      `&page=${page}&offset=${PAGE_SIZE}&sort=asc`;

    let rows;
    try {
      const data = await fetchJson(url);
      rows = Array.isArray(data?.result) ? data.result : [];
    } catch (err) {
      // One hard retry after a longer pause before giving up on this page
      await sleep(1500);
      const data = await fetchJson(url, { retries: 6 });
      rows = Array.isArray(data?.result) ? data.result : [];
      if (!rows.length && page === 1) throw err;
    }

    if (!rows.length) {
      emptyStreak += 1;
      // Require two empty pages in a row before stopping (guards flaky rate-limit empties)
      if (emptyStreak >= 2 || page === 1) break;
      await sleep(800);
      continue;
    }
    emptyStreak = 0;
    all.push(...rows);

    const pct = Math.min(
      progressBase + progressSpan - 1,
      progressBase + Math.round((page / Math.max(8, Math.min(page + 4, 40))) * progressSpan),
    );
    onProgress?.({
      stage: action === "tokentx" ? "transfers" : "txs",
      pct,
      detail: `${action} page ${page} · ${all.length.toLocaleString()} rows`,
      page,
      rows: all.length,
    });

    if (rows.length < PAGE_SIZE) break;
    await sleep(180);
  }

  return all;
}

export async function fetchHypeUsd() {
  try {
    const res = await fetch("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA },
      body: JSON.stringify({ type: "allMids" }),
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) {
      const mids = await res.json();
      const px = Number(mids?.HYPE);
      if (Number.isFinite(px) && px > 0) return px;
    }
  } catch (_) {
    /* ignore */
  }
  return Number(process.env.HYPE_USD_FALLBACK || 65);
}

