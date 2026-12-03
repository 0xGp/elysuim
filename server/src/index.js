import http from "node:http";
import { createCache } from "./cache.js";
import { hypersyncConfigured } from "./hypersync.js";
import { buildWrap } from "./wrap.js";
import { getBoard, getStats, recordWrap } from "./store.js";

const PORT = Number(process.env.PORT || 3055);
const HOST = process.env.HOST || "127.0.0.1";
const DEMO_ADDRESS = (
  process.env.DEMO_ADDRESS || "0xae559c14C32451e1EaE1e279c84AdEb1A305837d"
).toLowerCase();

const cache = createCache({ ttlMs: Number(process.env.WRAP_CACHE_TTL_MS || 5 * 60_000) });
const inflight = new Map();
/** @type {Map<string, { stage: string, pct: number, detail: string, updatedAt: number }>} */
const progress = new Map();

function send(res, status, body) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": status === 200 ? "public, max-age=30" : "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(payload);
}

function parseAddress(pathname, prefix = "/api/wrap/") {
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  const m = rest.match(/^(0x[a-fA-F0-9]{40})(?:\/(progress|stream))?\/?$/);
  if (!m) return null;
  return { address: m[1], mode: m[2] || "json" };
}

function setProgress(address, update) {
  progress.set(address.toLowerCase(), {
    stage: update.stage || "scan",
    pct: Math.max(0, Math.min(100, Number(update.pct) || 0)),
    detail: update.detail || "",
    updatedAt: Date.now(),
  });
}

async function getWrap(address, { bypassCache = false, onProgress } = {}) {
  const key = address.toLowerCase();
  if (!bypassCache) {
    const cached = cache.get(key);
    if (cached) {
      recordWrap(cached);
      onProgress?.({ stage: "done", pct: 100, detail: "cached wrap" });
      return { ...cached, cached: true };
    }
  }

  if (inflight.has(key)) {
    // Attach progress listener if a scan is already running
    return inflight.get(key);
  }

  const job = buildWrap(key, {
    onProgress: (p) => {
      setProgress(key, p);
      onProgress?.(p);
    },
  })
    .then((wallet) => {
      cache.set(key, wallet);
      recordWrap(wallet);
      inflight.delete(key);
      setProgress(key, {
        stage: "done",
        pct: 100,
        detail: `${wallet.uniqueMemes} tokens · ${wallet.txCount} txs`,
      });
      return { ...wallet, cached: false };
    })
    .catch((err) => {
      inflight.delete(key);
      setProgress(key, {
        stage: "error",
        pct: 100,
        detail: err.message || "Wrap failed",
      });
      throw err;
    });

  inflight.set(key, job);
  return job;
}

function writeSse(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    send(res, 204, "");
    return;
  }

  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/api/health") {
    send(res, 200, {
      ok: true,
      cache: cache.stats(),
      inflight: inflight.size,
      stats: getStats(),
      demo: DEMO_ADDRESS,
      hypersync: hypersyncConfigured(),
      prefer: hypersyncConfigured() ? "hypersync" : "blockscout",
      prices: ["dexscreener", "geckoterminal"],
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/stats") {
    send(res, 200, { ok: true, ...getStats(), demo: DEMO_ADDRESS });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/board") {
    send(res, 200, { ok: true, lists: getBoard(10), stats: getStats() });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/demo") {
    try {
      const wallet = await getWrap(DEMO_ADDRESS);
      send(res, 200, { ok: true, wallet });
    } catch (err) {
      send(res, err.status || 502, { ok: false, error: err.message || "Demo wrap failed" });
    }
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/api/wrap/")) {
    const parsed = parseAddress(url.pathname);
    if (!parsed) {
      send(res, 400, { error: "Invalid address. Use /api/wrap/0x…" });
      return;
    }
    const { address, mode } = parsed;
    const bypassCache = url.searchParams.has("t") || url.searchParams.get("refresh") === "1";

    if (mode === "progress") {
      const p = progress.get(address.toLowerCase()) || {
        stage: "idle",
        pct: 0,
        detail: "waiting",
        updatedAt: 0,
      };
      send(res, 200, { ok: true, address: address.toLowerCase(), ...p, inflight: inflight.has(address.toLowerCase()) });
      return;
    }

    if (mode === "stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Access-Control-Allow-Origin": "*",
      });
      res.write(": connected\n\n");

      let closed = false;
      req.on("close", () => {
        closed = true;
      });

      try {
        setProgress(address, { stage: "start", pct: 1, detail: "Starting full history scan…" });
        writeSse(res, "progress", progress.get(address.toLowerCase()));

        const wallet = await getWrap(address, {
          bypassCache,
          onProgress: (p) => {
            if (closed) return;
            writeSse(res, "progress", {
              stage: p.stage,
              pct: p.pct,
              detail: p.detail,
              updatedAt: Date.now(),
            });
          },
        });
        if (!closed) {
          writeSse(res, "done", { ok: true, wallet });
        }
      } catch (err) {
        if (!closed) {
          writeSse(res, "error", {
            ok: false,
            error: err.message || "Wrap failed",
            status: err.status || 502,
          });
        }
      }
      if (!closed) res.end();
      return;
    }

    try {
      const wallet = await getWrap(address, { bypassCache });
      send(res, 200, { ok: true, wallet });
    } catch (err) {
      const status = err.status || 502;
      send(res, status, { ok: false, error: err.message || "Wrap failed" });
    }
    return;
  }

  send(res, 404, { error: "Not found" });
});

server.listen(PORT, HOST, () => {
  console.log(`elysium-wrapped-api listening on http://${HOST}:${PORT}`);
  // Warm demo wallet in background so landing/preview are live fast
  getWrap(DEMO_ADDRESS)
    .then((w) => console.log(`demo wrap ready · ${w.uniqueMemes} tokens · ${w.durationMs}ms`))
    .catch((err) => console.error("demo wrap failed:", err.message));
});
