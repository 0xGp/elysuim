# elysuim

Elysium Wrapped — Spotify-Wrapped-style on-chain year for Elysium wallets.

## Live

- Site: https://elysium.2-24-129-141.sslip.io/
- Data: BlockScout full history + DexScreener + GeckoTerminal ATH (no paid GMGN)

## Stack

- `index.html` — glassmorphism UI + sprinkle wrap animation
- `server/` — Node API (`/api/wrap/:address`)

## Run API locally

```bash
cd server
node src/index.js
```

## Wrap

Paste an Elysium `0x` address and tap **Wrap my year**. The scan starts from block 0 and streams progress while pricing the ledger.
