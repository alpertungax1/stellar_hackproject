# OrbitGuard — Post-Quantum Bounded AI Treasury, Multi-Oracle Price Guard & CAP-84 `W`-Address MPP Clearinghouse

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

---

## Stellar Testnet Proofs & Explorer Links
- **Proof Manifest:** `deployments/testnet.json` (generated by `npm run testnet:deploy`; schema preview in [`deployments/testnet.sample.json`](./deployments/testnet.sample.json)).
- **Deployment Schedule:** Fresh Protocol 30 Testnet deployment and transaction hashes will be recorded here once the official **Stellar Hacks: Full Orbit** submission period opens (**December 14, 2026 19:00 UTC+3**).

---

## Honest Scope & Verification Notes
- **On-Chain Enforced:** `OrbitPriceGuard`, `OrbitPqTreasury` (`ML-DSA-65` host verification, `Ed25519` session caps, `CAP-71` delegation, `CAP-85` upgradeability, allowlists, freeze), and `OrbitClearinghouse` (`CAP-84` `W...` sub-accounts, `76-byte` `ORBIT_MPP_V1` channel settlement and expiry reclaim) are fully implemented and tested in Rust against `soroban-sdk 30.0.0`.
- **Off-Chain / Interactive Harness:** The web console's Policy Simulator, Price Guard stress-tester, and HTTP `402` Burst Console execute the exact TypeScript protocol primitives (`@noble/post-quantum` `ml_dsa65`, `StrKey.encodeMuxedContract`, `ORBIT_MPP_V1` Ed25519 commitments) against Express 5 routes while displaying live Testnet RPC telemetry and deployed proof records from `deployments/testnet.json`.
- **Mainnet Readiness:** Do not use unaudited custom account contracts for high-value mainnet funds without a formal security audit.

## License
Released under the [MIT License](./LICENSE).
