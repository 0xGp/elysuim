/**
 * Fast Elysium wallet history via Envio HyperSync.
 * Requires ENVIO_API_TOKEN (free at https://app.envio.dev/api-tokens).
 *
 * Endpoint: https://elysium.hypersync.xyz
 * Docs: https://docs.envio.dev/docs/HyperSync/hypersync-curl-examples
 */

const HYPERSYNC_URL = process.env.ELYSIUM_HYPERSYNC || "https://elysium.hypersync.xyz";
const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export function hypersyncConfigured() {
  return Boolean((process.env.ENVIO_API_TOKEN || "").trim());
}

function padTopicAddress(addr) {
  return `0x${addr.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;
}

async function query(body) {
  const token = (process.env.ENVIO_API_TOKEN || "").trim();
  if (!token) throw new Error("ENVIO_API_TOKEN not set");

  const res = await fetch(`${HYPERSYNC_URL}/query`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HyperSync ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

export async function getHeight() {
  const res = await fetch(`${HYPERSYNC_URL}/height`, {
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`HyperSync height ${res.status}`);
  const data = await res.json();
  return Number(data.height);
}

/**
 * Pull all ERC-20 transfers + txs for an address from block 0 (paginated).
 * Returns BlockScout-compatible-ish shapes for wrap.js.
 */
export async function fetchWalletViaHypersync(address) {
  const addr = address.toLowerCase();
  const topicAddr = padTopicAddress(addr);
  const height = await getHeight();

  const logs = [];
  const txByHash = new Map();
  const blockTs = new Map();

  let fromBlock = Number(process.env.WRAP_START_BLOCK || 0);
  let pages = 0;
  /** Safety only — full tip scan is the default. */
  const maxPages = Number(process.env.HYPERSYNC_MAX_PAGES || 2000);

  while (fromBlock <= height && pages < maxPages) {
    pages += 1;
    const body = {
      from_block: fromBlock,
      logs: [
        {
          topics: [[TRANSFER_TOPIC], [], [topicAddr]],
        },
        {
          topics: [[TRANSFER_TOPIC], [topicAddr], []],
        },
      ],
      transactions: [{ from: [addr] }, { to: [addr] }],
      field_selection: {
        block: ["number", "timestamp", "hash"],
        log: [
          "block_number",
          "log_index",
          "transaction_hash",
          "transaction_index",
          "data",
          "address",
          "topic0",
          "topic1",
          "topic2",
          "topic3",
        ],
        transaction: [
          "block_number",
          "transaction_index",
          "hash",
          "from",
          "to",
          "value",
          "input",
          "status",
          "gas_used",
          "effective_gas_price",
        ],
      },
    };

    const page = await query(body);
    for (const chunk of page.data || []) {
      for (const b of chunk.blocks || []) {
        if (b.number != null && b.timestamp != null) {
          blockTs.set(Number(b.number), Number(b.timestamp));
        }
      }
      for (const log of chunk.logs || []) logs.push(log);
      for (const tx of chunk.transactions || []) {
        if (tx.hash) txByHash.set(tx.hash.toLowerCase(), tx);
      }
    }

    const next = Number(page.next_block);
    if (!Number.isFinite(next) || next <= fromBlock || next > height) break;
    fromBlock = next;
  }

  const tokenTxs = logs
    .filter((l) => !l.topic3) // ERC-20 only (ERC-721 has topic3)
    .map((l) => {
      const from = topicToAddress(l.topic1);
      const to = topicToAddress(l.topic2);
      const value = BigInt(l.data || "0x0").toString();
      const blockNumber = String(l.block_number ?? "");
      const ts = blockTs.get(Number(l.block_number)) || 0;
      return {
        hash: (l.transaction_hash || "").toLowerCase(),
        contractAddress: (l.address || "").toLowerCase(),
        from,
        to,
        value,
        tokenDecimal: "18", // refined later via metadata when possible
        tokenSymbol: "???",
        tokenName: "",
        timeStamp: String(ts),
        blockNumber,
        gasUsed: "0",
        gasPrice: "0",
      };
    });

  const txList = [...txByHash.values()].map((tx) => ({
    hash: (tx.hash || "").toLowerCase(),
    from: (tx.from || "").toLowerCase(),
    to: (tx.to || "").toLowerCase(),
    value: BigInt(tx.value || "0x0").toString(),
    input: tx.input || "0x",
    timeStamp: String(blockTs.get(Number(tx.block_number)) || 0),
    blockNumber: String(tx.block_number ?? ""),
    gasUsed: String(tx.gas_used != null ? Number(tx.gas_used) : 0),
    gasPrice: String(tx.effective_gas_price != null ? Number(tx.effective_gas_price) : 0),
    isError: tx.status === 0 || tx.status === "0" ? "1" : "0",
    txreceipt_status: tx.status === 0 || tx.status === "0" ? "0" : "1",
    functionName: "",
  }));

  return {
    source: "hypersync",
    height,
    pages,
    tokenTxs,
    txList,
  };
}

function topicToAddress(topic) {
  if (!topic) return "0x0000000000000000000000000000000000000000";
  const hex = topic.replace(/^0x/, "").slice(-40);
  return `0x${hex.toLowerCase()}`;
}
