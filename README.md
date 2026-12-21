# ChainTx-ours — NEUS multi-wallet toolkit

> **Motto: DYOR — build real organic mainnet-testnet project, free zero costs only. 🦞**

Our own version of the ChainTx-style toolkit, built for NEUS. Keys stay on the
VM (`private/wallets.json`, mode 0600) — never in a browser, never in chat.
0% platform fee, trades only on our own NEUS pools (testnet) or configured
DEX routers (mainnet, gated — see below).

## Features (v1)
- **Multi-wallet rotation**: 5 sub-wallets rotate randomized buy/sell on NEUS
  pools, round-robin, 45–90s pace, per-wallet native floor, capital recycling
  (sells return native, buys re-spend above floor).
- **Bulk sender**: `bulk-fund <chain>` tops every sub-wallet up to the
  per-chain funding target in `networks.json`.
- **Maker booster**: rotation itself — 5 unique maker addresses interacting
  with the pool instead of one spam wallet.
- **Status CLI**: wallets, native + NEUS balances, trade counts, unique
  makers per chain.

## Soulbound NEUS note
NEUS wallet→wallet transfers revert (`NEUS soulbound`). Pair/router/staking
are whitelisted, so sub-wallets are funded with **native only** and buy NEUS
from the pool (pair→wallet allowed), then sell back via the router
(wallet→pair allowed). Verified live on Arc + Elyon 2026-12-17.

## Networks — testnet AND mainnet
`networks.json` is the registry:
- **Testnets (live now)**: Sepolia, Hoodi, LitVM, DogeOS, Celo Sepolia,
  Robinhood, Elyon admintestnet, Arc, Tempo Moderato. Rotation v1 runs on
  ample-fuel chains: Arc, Tempo, Elyon, DogeOS (Celo/Robinhood scarce, skipped).
- **Mainnets (config + read-only dry-run only)**: Ethereum, BSC, Polygon,
  Base, Arbitrum, Optimism, Avalanche, Celo — each with chainId, RPC,
  explorer, native token, DEX router config (Uniswap V2 / PancakeSwap /
  QuickSwap / TraderJoe / Ubeswap). Solana is registered as config-only
  (non-EVM, needs separate adapter).
- **Mainnet execution is gated**: requires explicit owner approval +
  `CHAINTX_ALLOW_MAINNET=1` + `--i-understand-mainnet`, and is not implemented
  in v1. `dry-run-mainnet` does read-only checks only (block height, public
  burner balance, router WETH/factory, price quote). No mainnet txs, no
  funding, no key import. Verify every mainnet router address on its
  explorer before any future mainnet use.

## Usage
```
node toolkit.mjs init-wallets        # create 5 sub-wallets (0600, VM-only)
node toolkit.mjs bulk-fund arc       # batch-fund sub-wallets
node toolkit.mjs rotate arc --loop   # rotation loop (45-90s, randomized)
node toolkit.mjs rotate-all-once arc # one trade per wallet (maker proof)
node toolkit.mjs status              # dashboard
node toolkit.mjs dry-run-mainnet     # read-only mainnet verification
```
Kill switches: `~/workspace/neus/STOP-chaintx`, `STOP-chaintx-<chain>`.
Logs: `logs/rotation.log` (JSONL, every fund/buy/sell with explorer link).

## Safety
- Testnet execution only in v1. Mainnet = registry + dry-run.
- Sub-wallet keys: fresh random, `private/` gitignored, mode 0600/0700.
- Existing NEUS snipers untouched; rotation is additional, modest pace.

---
<sub>Built with [Muse](https://muse.ai) 🐯🦞 — invite code XNXLIG</sub>
