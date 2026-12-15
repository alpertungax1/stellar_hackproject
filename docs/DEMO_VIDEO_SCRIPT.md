# OrbitGuard — 2.5-Minute Hackathon Demo Video Script

Target length: **2:30** (strictly under DoraHacks' 5-minute English limit).  
Goal: Directly prove all four judging rubric pillars (**Working Product 30 pts**, **Innovation 25 pts**, **Market Fit 25 pts**, **Code Quality 20 pts**).

---

## Recording Setup Checklist (Before Hitting Record)
- Resolution: **1080p** (OBS Studio or Windows Snipping Tool screen recorder).
- Terminal font size: **16pt** (`npm run demo` running on `http://localhost:4173` in Tab 1; keep a second clean terminal tab ready for `npm run testnet:verify`).
- Browser zoom: **125%** on `http://localhost:4173` so contract IDs, KPI cards, and transaction tables read crisply on compressed video.
- Pre-open a browser tab to Stellar Expert Testnet contract `CCIJLDYXVXYVZDADJJSRZYP2ML7FPTNUHCUZPC5RR46R5KSSTJLLLNEJ` so you can switch to it in 1 click.

---

## Shot-by-Shot Script & Voiceover

### 0:00 – 0:25 | Problem & Market Fit (25 pts)
- **On Screen:** Show the `OrbitGuard Command Center` Overview tab (`http://localhost:4173`).
- **Voiceover:**
  > "Hi judges, this is OrbitGuard, built natively for Stellar Protocol 30 ('Bell'). As autonomous AI agents move onto Stellar's tokenized treasuries and stablecoins, teams face three critical risks: classical cold admin keys remain vulnerable to quantum decryption, giving an agent raw keys allows prompt injection or `approve()` exploits to drain the treasury, and single-oracle price checks or per-customer escrow deployments don't scale. OrbitGuard solves all three on-chain across three compact Soroban contracts under 19 kilobytes each."

### 0:25 – 1:00 | Working Product & Live On-Chain Proofs (30 pts + Tie-Breaker)
- **On Screen:** Run `npm run testnet:verify` in the terminal (takes ~2 seconds), then click **Refresh Live RPC** and **Inspect Proofs** in the UI, and briefly show the live `OrbitPqTreasury` contract on Stellar Expert.
- **Voiceover:**
  > "First, let's verify our live Stellar Testnet state in two seconds with zero secrets using `npm run testnet:verify`. It checks that all three local WASM binaries match our deployed SHA-256 checksums byte-for-byte, and queries live Protocol 30 Testnet RPC across `OrbitPqTreasury`, `OrbitClearinghouse`, and `OrbitPriceGuard`. Here in the Command Center, live Testnet telemetry confirms `7` authorized transactions, `$0.72` settled USD volume, our verified `ML-DSA-65` public key fingerprint, and clickable Stellar Expert transaction hashes for every proof step."

### 1:00 – 1:35 | Innovation Part 1: CAP-87 `ML-DSA-65` & `__check_auth` Policy Lab (25 pts)
- **On Screen:** Click the **CAP-87 PQ & Agent Policy** tab. Click **Generate & Verify ML-DSA-65**, then **Inject 1-Bit Forgery Attack**. On the right panel, click **Preset: Over-Cap Agent ($29.40+)** and test `SEP-41 approve() Exploit`.
- **Voiceover:**
  > "In the CAP-87 Post-Quantum Lab, Tier 1 cold governance uses NIST FIPS 204 `ML-DSA-65` keys verified natively by Protocol 30's `ml_dsa_65_verify` host function. Watch how flipping a single bit in the 3,309-byte signature triggers immediate rejection. Meanwhile, Tier 2 AI agents get bounded `Ed25519` or `CAP-71` delegated sessions enforced directly inside Soroban `__check_auth`. Exceeding the `$20` per-transaction cap returns `PerTxUsdLimitExceeded`, and attempting a classic `approve()` allowance backdoor is hard-blocked with `DisallowedFunction`."

### 1:35 – 2:10 | Innovation Part 2: Multi-Oracle Guard, CAP-84 `W...` & MPP `402` Stream
- **On Screen:** Switch to **Multi-Oracle Price Guard** and click **Simulate Flash-Crash Outlier**. Then switch to **CAP-84 W-Address & MPP 402**, click **Encode W-Address**, and click **Run 8-Call AI Agent 402 Stream**.
- **Voiceover:**
  > "Agent USD limits are protected by `OrbitPriceGuard`, aggregating Reflector `SEP-40`, RedStone, and push feeds. If an oracle reports a flash-crash outlier, spread checks trip `DEVIATION_TRIPPED` and freeze agent spend automatically. For settlement, a single `OrbitClearinghouse` contract hosts `2^64` virtual CAP-84 `W...` sub-accounts. Running an 8-call HTTP `402` streaming burst signs 76-byte `ORBIT_MPP_V1` cumulative commitments off-chain, settling all 8 AI API calls in zero on-chain transactions until channel close."

### 2:10 – 2:30 | Code Quality & Close (20 pts)
- **On Screen:** Briefly show `/openapi.json` and terminal output showing `cargo test --workspace` (9/9 passing), `cargo clippy -- -D warnings` (0 warnings), and `npm test` (9/9 passing).
- **Voiceover:**
  > "Everything is open source with Spec Kit architecture docs, OpenAPI 3.1 MPP discovery, 9/9 Soroban Rust host tests, zero Clippy warnings, 9/9 Vitest integration tests, and automated GitHub Actions CI. Clone the repo, run `npm run testnet:verify` or `npm run demo`, and verify every byte yourself. Thanks for watching."
