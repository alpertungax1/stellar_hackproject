# OrbitGuard Protocol 30 Constitution

## 1. Non-Negotiable Platform & Version Targets
- **Stellar Protocol:** Protocol 30 ("Bell") on Testnet and Mainnet.
- **Smart Contract SDK:** `soroban-sdk = "30.0.0"` (`#![no_std]` strictly required; compile to `wasm32v1-none` via `stellar contract build` v30.0.1+).
- **JavaScript / TypeScript SDK:** `@stellar/stellar-sdk` `^17.5.0` (Node `>=22.12.0`, ESM `"type": "module"`).
- **Post-Quantum Cryptography:** `@noble/post-quantum` `0.7.1` (`ml_dsa65` NIST FIPS 204) in TypeScript; `ml-dsa` `0.1.2` (`dev-dependencies` only) in Rust tests; host verification via Protocol 30 CAP-87 `env.crypto().ml_dsa_65_verify`.

## 2. Smart Contract Engineering Guardrails
- **Atomic Initialization:** Every contract uses `__constructor(...)`; no unguarded `initialize()` entrypoints.
- **Bounded & Typed State:** All errors use `#[contracterror]` (`#[repr(u32)]`) without renumbering. All state mutations emit `#[contractevent]` structs and explicitly extend storage TTLs (`instance()` and `persistent()`).
- **Safe Arithmetic:** Use checked math or `I256` intermediate math for token-to-USD conversions (`PRICE_SCALE = 10_000_000`). Reject negative or zero spend/deposit amounts.
- **Authorization & Anti-Bypass:** `OrbitPqTreasury::__check_auth` rejects `CreateContractHostFn`, `approve`/`burn`, self-governance calls (`c.contract == current_contract_address()`), unallowlisted merchants/routers, and raw router token transfers lacking a paired verified `pay_muxed`/`open_session` invocation.
- **WASM Size Budget:** Every compiled `.wasm` artifact in `public/wasm/` must remain strictly under `128 KB` (`131,072` bytes).

## 3. Security & Secret Hygiene
- Never commit private seeds, `.orbitguard-keys.json`, or `.env` files to Git.
- Never deploy or push to remote repositories without explicit operator confirmation.

## 4. Web Platform & UI/UX Standards
- Dark Fintech Command Center (`#0F172A` canvas, `#161E2E` cards, `#F59E0B` Amber Gold, `#38BDF8` Stellar Cyan, `#10B981` Emerald, `#EF4444` Crimson) with `Inter` + `Fira Code`, WCAG AA `>= 4.5:1` contrast, and `>= 44x44px` interactive controls.
- Mandatory Modern Web Guidance baseline compliance: native `<dialog closedby="any">` with bounding-rect click fallback, `document.startViewTransition` with focus routing (`tabIndex={-1}`) and `prefers-reduced-motion: reduce`, and semantic `responsive-table` with sticky headers and mobile `data-label` stacked cards.

**Version**: 1.0.0 | **Ratified**: 2026-12-12 | **Target**: Stellar Hacks Full Orbit
