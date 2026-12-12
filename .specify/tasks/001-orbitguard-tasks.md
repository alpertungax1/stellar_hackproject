# OrbitGuard Implementation Tasks

- [x] Initialize GitHub Spec Kit constitution, specification, and `.gitignore`
- [x] Implement `contracts/price_guard` (`orbit-price-guard`) + unit/integration tests
- [x] Implement `contracts/pq_treasury` (`orbit-pq-treasury`) + ML-DSA-65, agent policy, and CAP-71 tests
- [x] Implement `contracts/muxed_clearinghouse` (`orbit-clearinghouse`) + CAP-84 `W...` and MPP channel tests
- [x] Run `cargo test --workspace` and `stellar contract build --out-dir public/wasm` (all WASMs < 128 KB)
- [x] Implement TypeScript SDK (`src/sdk/protocol30.ts`, `src/sdk/testnetRpc.ts`) and Express 5 MPP `402` server (`src/server/index.ts`)
- [x] Implement `scripts/deploy-and-verify-testnet.ts` and `deployments/testnet.sample.json`
- [x] Implement React 19 UI/UX Pro Max & Modern Web Guidance console (`index.html`, `src/web/*`)
- [x] Implement `tests/protocol30.test.ts`, `README.md`, and `AGENTS.md`
- [x] Run full local verification (`cargo test`, `stellar contract build`, `typecheck`, `vitest`, `vite build`, live HTTP smoke test) and stage Git locally before requesting push/deploy approval
