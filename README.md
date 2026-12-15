# OrbitGuard — Post-Quantum Bounded AI Treasury, Multi-Oracle Price Guard & CAP-84 `W`-Address MPP Clearinghouse

[![OrbitGuard CI](https://github.com/alpertungax1/stellar_hackproject/actions/workflows/ci.yml/badge.svg)](https://github.com/alpertungax1/stellar_hackproject/actions/workflows/ci.yml)

**Live Production Demo:** https://orbitguard-protocol30.vercel.app (Web Console + Express 5 MPP `402` API + Live Testnet RPC)
**Demo Video (3m43s Walkthrough):** https://youtu.be/AliYd_JeT8M

Built for **Stellar Hacks: Full Orbit** targeting **Stellar Protocol 30 ("Bell")**.

OrbitGuard solves the three biggest operational risks facing autonomous AI agents and institutional treasuries on Stellar's $5B+ RWA and stablecoin economy:
1. **Long-Term Key Sovereignty (`CAP-87` Post-Quantum Hybrid Smart Account):** Cold treasury governance is secured on-chain by **NIST FIPS 204 `ML-DSA-65`** (`1,952-byte` public key, `3,309-byte` signature) verified natively via Protocol 30's `env.crypto().ml_dsa_65_verify`.
2. **Bounded Autonomous Agent Execution (`__check_auth` Policy Engine + `CAP-71`):** AI agents hold short-lived `Ed25519` session keys (or `CAP-71` `delegate_auth` signers) strictly bounded inside Soroban `__check_auth` by allowlisted merchants/routers, per-transaction USD caps, rolling UTC daily USD caps, emergency freeze checks, and explicit blocks on `approve()` allowance backdoors and self-admin escalation.
3. **Oracle Manipulation Immunity (`OrbitPriceGuard`) & Zero-Deploy Virtual Sub-Accounts (`CAP-84` `W...` + MPP `402`):** Agent USD spend limits are priced via a multi-oracle median aggregator (Reflector `SEP-40`, RedStone `MultiFeed`, and push feeds) with a spread circuit breaker, and settled through a single `OrbitClearinghouse` contract using Protocol 30 **`W...` muxed contract addresses** and **76-byte `ORBIT_MPP_V1` streaming payment channels**.

---

## Architecture

```text
  Tier 1: Cold PQ Guardian (ML-DSA-65, 3309B sig) ──► Governance, Freeze, Limits, CAP-85 Upgrade
                                │
                                ▼
  Tier 2: AI Agent (Ed25519 / CAP-71 Delegate) ──► [ OrbitPqTreasury::__check_auth ]
                                                        │
                        ┌───────────────────────────────┴───────────────────────────────┐
                        ▼ (USD Valuation & Circuit Breaker)                             ▼ (CAP-84 W... & MPP Channels)
             [ OrbitPriceGuard ]                                            [ OrbitClearinghouse ]
      Reflector SEP-40 + RedStone + Push                            W... Sub-Accounts + ORBIT_MPP_V1 76B Channels
```

### Workspace Layout
- `contracts/price_guard/` (`orbit-price-guard`): Multi-oracle median + staleness + spread circuit breaker (`I256` USD math).
- `contracts/pq_treasury/` (`orbit-pq-treasury`): Protocol 30 `CustomAccountInterface` hybrid `ML-DSA-65` + bounded `Ed25519` + `CAP-71` smart account.
- `contracts/muxed_clearinghouse/` (`orbit-clearinghouse`): Protocol 30 CAP-84 `MuxedAddress` (`W...`) virtual sub-account vault + MPP one-way streaming channels.
- `src/sdk/protocol30.ts` & `src/sdk/testnetRpc.ts`: TypeScript Protocol 30 SDK (`@noble/post-quantum@0.7.1`, `@stellar/stellar-sdk@^17.5.0`).
- `src/server/index.ts`: Express 5 backend serving OpenAPI 3.1 MPP discovery (`/openapi.json`), HTTP `402 Payment Required` intelligence endpoint (`/api/mpp/intelligence`), burst simulator, and production React UI.
- `src/web/`: Dark Fintech Command Center built with React 19, native `<dialog closedby="any">`, `document.startViewTransition`, and semantic responsive tables.
- `scripts/deploy-and-verify-testnet.ts`: Automated Stellar Testnet deployer & end-to-end verification script writing proofs to `deployments/testnet.json`.

---

## How to Run

### 0. Live Hosted Demo (No Install Required)
- Web Console: https://orbitguard-protocol30.vercel.app
- OpenAPI 3.1 MPP Discovery: https://orbitguard-protocol30.vercel.app/openapi.json
- Live On-Chain Testnet State: https://orbitguard-protocol30.vercel.app/api/onchain-state
- Demo Video (3m43s Walkthrough): https://youtu.be/AliYd_JeT8M

### Prerequisites
- **Node.js** `>= 22.12.0`
- **Rust** (`>= 1.91.0` with `wasm32v1-none` target) & **Stellar CLI** `>= 30.0.1` (only needed if rebuilding `.wasm` files from source; prebuilt optimized `.wasm` artifacts are checked into `public/wasm/`).

### 1. One-Command Local Demo (API + MPP 402 + Web Console)
```bash
npm install
npm run demo
```
Then open:
- Web Console: `http://localhost:4173`
- OpenAPI 3.1 MPP Discovery: `http://localhost:4173/openapi.json`
- Live Protocol 30 & Testnet RPC Status: `http://localhost:4173/api/status`

### 2. Full Verification Suite (Rust Contracts + TypeScript + Vitest + Vite Build)
```bash
npm run verify
```
Or verify the **live deployed Stellar Testnet contracts & WASM SHA-256 checksums** in 2 seconds with zero secrets and zero Rust installation required:
```bash
npm run testnet:verify
```
Or individually:
```bash
cargo test --workspace
stellar contract build --out-dir public/wasm
npm run typecheck
npm test
npm run build:web
```

### Environment Variables (Zero Secrets Required)
All defaults work out of the box with no `.env` file and no secret keys. To override defaults, copy [`.env.example`](./.env.example):

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4173` | Express 5 API + Web Console port (`npm run demo`) |
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban Protocol 30 RPC endpoint for live telemetry and Testnet deployment |

> **Security:** Never commit `.env`, `.orbitguard-keys.json`, or raw Stellar `S...` secret seeds. `npm run testnet:deploy` creates ephemeral Friendbot-funded Testnet accounts automatically.

### 3. Deploy & Verify End-to-End on Stellar Testnet (Protocol 30)
```bash
npm run testnet:deploy
```
This script generates ephemeral Testnet identities, funds them via Friendbot (no secrets stored in Git), deploys all 3 contracts, configures `OrbitPriceGuard`, binds a CAP-84 `W...` sub-account on `OrbitClearinghouse`, executes real on-chain `ML-DSA-65` guardian transactions, executes an autonomous AI agent `W...` payment, proves adversarial rejections, settles an MPP streaming channel, and writes verifiable Contract IDs and Transaction Hashes to `deployments/testnet.json`.

### 4. Cloud / Container Deployment (Vercel or Docker) & Demo Script
- **Vercel:** Preconfigured via [`vercel.json`](./vercel.json) and [`api/index.ts`](./api/index.ts) (bundles `dist/`, `deployments/`, and `public/wasm/`).
- **Docker (Railway / Fly.io / Local Container):**
  ```bash
  docker build -t orbitguard .
  docker run -p 4173:4173 orbitguard
  ```
- **2.5-Minute Judge Demo Video Script:** See [`docs/DEMO_VIDEO_SCRIPT.md`](./docs/DEMO_VIDEO_SCRIPT.md).

---

## Stellar Testnet Proofs & Explorer Links
- **Status:** `verified_on_testnet` on **Stellar Testnet (`Test SDF Network ; September 2015`, Protocol 30 "Bell")**
- **Deployed At:** `2026-12-15T14:12:22.247Z`
- **Full Machine-Readable Proof Manifest:** [`deployments/testnet.json`](./deployments/testnet.json)
- **CAP-84 `W...` Sub-Account (`#402001`):** `WA6O7KXCEKBI3S5TZFQ3Q45W3DJWEBKVXA3JJRNT4KSLP4TFPTLRSAAAAAAAABRCKFCL4`
- **Adversarial On-Chain Proofs:** `overBudgetRejected: true`, `forgedMlDsa65Rejected: true` (1-bit flipped `ML-DSA-65` signature rejected by Soroban host)

### Deployed Contracts (Stellar Expert)
| Contract | Contract ID | WASM Size | Explorer |
| --- | --- | --- | --- |
| `OrbitPriceGuard` | `CBSZUI52WOAJQBJ44TVPGFLR37JHP223NLFOUMBHEW5UK7X53L36IH23` | `14,058 B` | [View Contract](https://stellar.expert/explorer/testnet/contract/CBSZUI52WOAJQBJ44TVPGFLR37JHP223NLFOUMBHEW5UK7X53L36IH23) |
| `OrbitPqTreasury` | `CCIJLDYXVXYVZDADJJSRZYP2ML7FPTNUHCUZPC5RR46R5KSSTJLLLNEJ` | `18,271 B` | [View Contract](https://stellar.expert/explorer/testnet/contract/CCIJLDYXVXYVZDADJJSRZYP2ML7FPTNUHCUZPC5RR46R5KSSTJLLLNEJ) |
| `OrbitClearinghouse` | `CA6O7KXCEKBI3S5TZFQ3Q45W3DJWEBKVXA3JJRNT4KSLP4TFPTLRTNW3` | `15,886 B` | [View Contract](https://stellar.expert/explorer/testnet/contract/CA6O7KXCEKBI3S5TZFQ3Q45W3DJWEBKVXA3JJRNT4KSLP4TFPTLRTNW3) |

### Verified End-to-End Transactions
| Step | Method | Auth Tier | CPU Instructions | Tx Proof |
| --- | --- | --- | --- | --- |
| Configure XLM guard policy | `configure_asset` | Admin Ed25519 | `714,537` | [`7cfd1cdc...744d9a`](https://stellar.expert/explorer/testnet/tx/7cfd1cdc89552b53c653d8c7039701218af1e6cfcbd92c0cb354275cb7744d9a) |
| Push quorum feed #3 & verify median | `push_price` | Feeder Ed25519 | `705,215` | [`9643b2fc...39f419`](https://stellar.expert/explorer/testnet/tx/9643b2fcfea5a1de350c19bfc2bf47b092524287137cfb2c8f9be823ea39f419) |
| Bind CAP-84 `W...` sub-account `#402001` | `bind_subaccount` | Merchant Ed25519 | `703,380` | [`5c08010b...3e6b19`](https://stellar.expert/explorer/testnet/tx/5c08010b9a70763ebd575cf9ca3026c11f6a1d6ce208e5776f39ca89ad3e6b19) |
| Register XLM SAC on `OrbitPqTreasury` | `register_token` | Tier 1: `ML-DSA-65` (`CAP-87`) | `4,224,809` | [`d72c847f...639944`](https://stellar.expert/explorer/testnet/tx/d72c847fb0d4b662c9b920d41fecf93878c4f7007271a9d73a5e8ccedc639944) |
| Provision bounded AI Agent session (`$20/tx`, `$50/day`) | `upsert_agent` | Tier 1: `ML-DSA-65` (`CAP-87`) | `4,333,637` | [`bf0e9ba9...853d42`](https://stellar.expert/explorer/testnet/tx/bf0e9ba935833890ba26fd87d9fe5b519f8ab607b76c26193acd490975853d42) |
| AI Agent pays CAP-84 `W...` sub-account `#402001` | `pay_muxed` | Tier 2: Bounded Agent Ed25519 | `6,014,148` | [`a0b0851a...7436ce`](https://stellar.expert/explorer/testnet/tx/a0b0851a24bdfefab9ef1f310eb090a5d4d9a56ef868f0bc9a78d810ea7436ce) |
| Open MPP streaming channel (`5 XLM` escrow) | `open_session` | Tier 2: Bounded Agent Ed25519 | `5,923,038` | [`2b35e38f...5e61ce1`](https://stellar.expert/explorer/testnet/tx/2b35e38f9f6b55d9a4052734095fe16e7a0b4c4f7b3b9e66aa03bd3365e61ce1) |
| Settle & close MPP channel (`1.2 XLM` paid, `3.8 XLM` refunded) | `settle_session` | Merchant + `ORBIT_MPP_V1` Ed25519 | `2,073,980` | [`cecc20a4...cfbc3f`](https://stellar.expert/explorer/testnet/tx/cecc20a4cb7719de7b0368a400a6ca06630cde450279f262b0acde1c5bcfbc3f) |

---

## Honest Scope & Verification Notes
- **On-Chain Enforced:** `OrbitPriceGuard`, `OrbitPqTreasury` (`ML-DSA-65` host verification, `Ed25519` session caps, `CAP-71` delegation, `CAP-85` upgradeability, allowlists, freeze), and `OrbitClearinghouse` (`CAP-84` `W...` sub-accounts, `76-byte` `ORBIT_MPP_V1` channel settlement and expiry reclaim) are fully implemented and tested in Rust against `soroban-sdk 30.0.0`.
- **Off-Chain / Interactive Harness:** The web console's Policy Simulator, Price Guard stress-tester, and HTTP `402` Burst Console execute the exact TypeScript protocol primitives (`@noble/post-quantum` `ml_dsa65`, `StrKey.encodeMuxedContract`, `ORBIT_MPP_V1` Ed25519 commitments) against Express 5 routes while displaying live Testnet RPC telemetry and deployed proof records from `deployments/testnet.json`.
- **Mainnet Readiness:** Do not use unaudited custom account contracts for high-value mainnet funds without a formal security audit.

## License
Released under the [MIT License](./LICENSE).
