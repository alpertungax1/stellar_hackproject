# OrbitGuard Protocol 30 Constitution

Canonical copy lives at `.specify/memory/constitution.md` per GitHub Spec Kit layout. Both files are kept aligned for agent and reviewer clarity.

- **Protocol Target:** Stellar Protocol 30 ("Bell") — `soroban-sdk = "30.0.0"`, `stellar-cli 30.0.1`, `@stellar/stellar-sdk ^17.5.0`, `@noble/post-quantum 0.7.1`.
- **Contracts:** `orbit-price-guard`, `orbit-pq-treasury`, `orbit-clearinghouse` (all `< 128 KB` WASM, `#![no_std]`, `__constructor`, `#[contracterror]`, `#[contractevent]`, explicit TTL bumps).
- **Security:** Dual-tier authority (`ML-DSA-65` Cold Guardian vs bounded `Ed25519` AI Agent session keys & CAP-71 `delegate_auth`), multi-oracle median + spread circuit breaker, zero secret keys committed.
- **Frontend:** UI/UX Pro Max dark fintech palette + Modern Web Guidance (`light-dismiss-a-dialog`, `same-document-transitions`, `responsive-table`).
