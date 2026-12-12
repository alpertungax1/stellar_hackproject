# AGENTS.md — OrbitGuard Agent & Judge Guide

## Project Summary
OrbitGuard is a Stellar Protocol 30 ("Bell") smart-account, oracle-guard, and CAP-84 MPP clearinghouse workspace consisting of:
- Three `#![no_std]` Soroban Rust smart contracts (`soroban-sdk = "30.0.0"`) under `contracts/`
- A TypeScript Protocol 30 SDK under `src/sdk/`
- An Express 5 + HTTP `402` MPP backend under `src/server/`
- A React 19 + Vite frontend under `src/web/`
- Automated Testnet deployment & proof script under `scripts/deploy-and-verify-testnet.ts`

## Quick Verification Commands
1. `cargo test --workspace` — runs all Rust unit & Soroban host integration tests (including FIPS 204 `ml-dsa` and `CAP-71` `AddressWithDelegates`).
2. `stellar contract build --out-dir public/wasm` — compiles optimized `< 128 KB` WASM binaries for `wasm32v1-none`.
3. `npm install && npm run typecheck && npm test` — runs TypeScript strict checks and Vitest cryptographic + Express HTTP `402` integration tests.
4. `npm run demo` — builds the frontend and starts the unified server at `http://localhost:4173`.
5. `npm run testnet:deploy` — deploys all 3 contracts to Stellar Testnet (`Test SDF Network ; September 2015`) and outputs verified Contract IDs and Transaction Hashes to `deployments/testnet.json`.

## Environment Notes (Windows)
- If running behind a local proxy CA on Windows, set `CARGO_HTTP_CAINFO=$env:SSL_CERT_FILE` and `CARGO_HTTP_CHECK_REVOKE=false` when running `cargo` or `stellar contract build`.
- Never commit `.env`, `.orbitguard-keys.json`, or any raw `S...` secret seeds.
