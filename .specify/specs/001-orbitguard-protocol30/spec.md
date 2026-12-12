# Feature Specification: OrbitGuard Protocol 30

**Feature Branch**: `main` | **Status**: Approved Specification | **Protocol**: Stellar Protocol 30 ("Bell")

## Overview
OrbitGuard combines four Stellar Protocol 27–30 capabilities into an institutional post-quantum AI agent treasury and payment rail:
1. **`OrbitPriceGuard` (`contracts/price_guard`)**: Multi-oracle median aggregator across live SEP-40 Reflector, RedStone MultiFeed, and authorized push feeds with staleness filtering, minimum quorum enforcement, `I256` safe USD valuation (`7` decimals, `10_000_000 = $1.00`), and automatic spread circuit breaker (`PriceDeviationTooHigh`).
2. **`OrbitPqTreasury` (`contracts/pq_treasury`)**: Smart account implementing `CustomAccountInterface` (`__check_auth`) with Tier 1 NIST FIPS 204 `ML-DSA-65` Cold Guardian verification (`env.crypto().ml_dsa_65_verify`, `1952B` pk, `3309B` sig, domain context `orbitguard-pq:v1`) and Tier 2 bounded AI Agent `Ed25519` session keys + Protocol 27 `CAP-71` `delegate_auth` signers enforcing emergency freeze, expiry, allowlisted merchants/routers, CAP-84 `W...` sub-account resolution, per-tx USD caps, and rolling daily USD caps. Supports Protocol 28 `ContractExecutable::Wasm` upgrades (`CAP-85`).
3. **`OrbitClearinghouse` (`contracts/muxed_clearinghouse`)**: CAP-84 `MuxedAddress` (`W...`) virtual sub-account vault (`2^64` sub-accounts in one contract) + facilitator-free MPP one-way payment channels (`open_session`, `settle_session` with 76-byte `ORBIT_MPP_V1` cumulative `Ed25519` commitment verification, and `reclaim_expired`).
4. **Unified Full-Stack Console & MPP `402` API (`src/`)**: Express 5 server exposing OpenAPI 3.1 MPP discovery (`/openapi.json`), real HTTP `402 Payment Required` intelligence endpoints (`/api/mpp/intelligence`, `/api/mpp/simulate-burst`), live Testnet RPC telemetry, interactive React 19 Command Center, and automated Testnet deployment/proof runner (`scripts/deploy-and-verify-testnet.ts`).

## Key Security Invariants
- Agents cannot invoke `OrbitPqTreasury` admin functions (`PqRequiredForAdmin`), `CreateContractHostFn` (`UnsupportedAuthContext`), `approve`, or `burn` (`DisallowedFunction`).
- Agents cannot transfer tokens directly to an allowlisted router without a paired verified `pay_muxed` or `open_session` invocation in the same `auth_contexts` tree.
- Value debits against agent USD budgets are counted exactly once per `token.transfer` context to avoid double-counting on router flows.
- CAP-84 `W...` destinations targeting `OrbitClearinghouse` are authorized via `set_router_subaccount(router, subaccount_id, true)` on `OrbitPqTreasury` (respecting Soroban's no-reentrancy rule during `__check_auth`).
