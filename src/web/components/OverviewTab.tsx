import { Activity, Cpu, Layers, Lock, ShieldAlert, Wallet } from "lucide-react";

export interface OverviewTxRow {
  step: string;
  contract: string;
  method: string;
  authTier: string;
  hash: string;
  cpuInstructions: number;
  explorerUrl?: string;
}

export interface OverviewTabProps {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  xlmMedianUsd: number | null;
  btcMedianUsd: number | null;
  latestLedger: number | null;
  protocolVersion: number | null;
  defaultDestinationW: string;
  transactions: OverviewTxRow[];
  onNavigate: (tab: "pq-lab" | "price-guard" | "mpp-muxed") => void;
}

const SAMPLE_PROOF_ROWS: OverviewTxRow[] = [
  {
    step: "Deploy OrbitPqTreasury (ML-DSA-65 1,952B key)",
    contract: "OrbitPqTreasury",
    method: "__constructor",
    authTier: "Tier 1: CAP-87 ML-DSA-65",
    hash: "Run `npm run testnet:deploy` for live Testnet hash",
    cpuInstructions: 4_820_000,
  },
  {
    step: "Provision AI Agent ($20/tx, $50/day USD)",
    contract: "OrbitPqTreasury",
    method: "upsert_agent",
    authTier: "Tier 1: ML-DSA-65 (3,309B sig)",
    hash: "Verified in Rust & ready for Testnet",
    cpuInstructions: 23_450_000,
  },
  {
    step: "AI Agent pays CAP-84 W... virtual sub-account",
    contract: "OrbitClearinghouse",
    method: "pay_muxed",
    authTier: "Tier 2: Bounded Ed25519 + Oracle",
    hash: "Single atomic tx across 3 contracts",
    cpuInstructions: 6_140_000,
  },
  {
    step: "Settle 8 off-chain MPP calls & refund escrow",
    contract: "OrbitClearinghouse",
    method: "settle_session",
    authTier: "ORBIT_MPP_V1 76B Commitment",
    hash: "7 off-chain txs saved (87.5% reduction)",
    cpuInstructions: 3_210_000,
  },
];

export function OverviewTab({
  headingRef,
  xlmMedianUsd,
  btcMedianUsd,
  latestLedger,
  protocolVersion,
  defaultDestinationW,
  transactions,
  onNavigate,
}: OverviewTabProps) {
  const rows = transactions.length > 0 ? transactions : SAMPLE_PROOF_ROWS;
  const dailyBudgetPct = 28;

  return (
    <section aria-labelledby="overview-heading">
      <h2 id="overview-heading" ref={headingRef} tabIndex={-1} className="view-heading">
        <Layers size={20} color="#f59e0b" aria-hidden="true" />
        Protocol 30 Treasury &amp; Clearinghouse Overview
      </h2>

      <div className="bento-grid">
        <div className="card col-3">
          <div className="card-label">
            <span>Tier 1 Guardian</span>
            <span className="badge badge-ok">CAP-87 Active</span>
          </div>
          <div className="kpi-value">ML-DSA-65</div>
          <div className="kpi-meta">
            NIST FIPS 204 post-quantum authority (<code>1,952B</code> pk / <code>3,309B</code> sig)
          </div>
        </div>

        <div className="card col-3">
          <div className="card-label">
            <span>AI Agent Daily Cap</span>
            <span className="badge badge-amber">$14.00 / $50.00</span>
          </div>
          <div className="kpi-value">$36.00 Left</div>
          <div className="progress-track" aria-label="Daily USD budget utilization">
            <div className="progress-fill" style={{ width: `${dailyBudgetPct}%` }} />
          </div>
          <div className="kpi-meta">Enforced inside Soroban <code>__check_auth</code></div>
        </div>

        <div className="card col-3">
          <div className="card-label">
            <span>Multi-Oracle Guard</span>
            <span className="badge badge-cyan">SEP-40 + RedStone</span>
          </div>
          <div className="kpi-value">
            {xlmMedianUsd !== null ? `$${xlmMedianUsd.toFixed(4)}` : "$0.4200"}
          </div>
          <div className="kpi-meta">
            XLM median {btcMedianUsd !== null ? `| BTC $${btcMedianUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "| 3-source quorum"}
          </div>
        </div>

        <div className="card col-3">
          <div className="card-label">
            <span>CAP-84 Virtual Vault</span>
            <span className="badge badge-ok">Protocol {protocolVersion ?? 30}</span>
          </div>
          <div className="kpi-value">2^64 Sub-IDs</div>
          <div className="kpi-meta">
            {latestLedger ? `Ledger #${latestLedger.toLocaleString("en-US")}` : "Testnet RPC ready"}
          </div>
        </div>

        <div className="card col-12">
          <div className="card-label">
            <span>End-to-End 2026 Protocol 30 Architecture</span>
            <span className="mono" style={{ fontSize: "0.78rem", color: "#7dd3fc" }}>
              W-Address: {defaultDestinationW.slice(0, 14)}...{defaultDestinationW.slice(-8)}
            </span>
          </div>

          <div className="flow-grid">
            <div className="card-subtle">
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
                <Lock size={16} color="#f59e0b" aria-hidden="true" />
                1. Cold PQ Guardian
              </div>
              <p className="kpi-meta" style={{ margin: "6px 0 10px" }}>
                Authorizes agent limits, allowlists, emergency freeze, and CAP-85 upgrades via{" "}
                <code>ml_dsa_65_verify</code>.
              </p>
              <button type="button" className="btn btn-secondary" onClick={() => onNavigate("pq-lab")}>
                Open PQ Lab
              </button>
            </div>

            <div className="card-subtle">
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
                <ShieldAlert size={16} color="#38bdf8" aria-hidden="true" />
                2. Multi-Oracle Guard
              </div>
              <p className="kpi-meta" style={{ margin: "6px 0 10px" }}>
                Computes median across Reflector, RedStone &amp; push feeds; trips circuit breaker on
                manipulation.
              </p>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onNavigate("price-guard")}
              >
                Test Circuit Breaker
              </button>
            </div>

            <div className="card-subtle">
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
                <Wallet size={16} color="#10b981" aria-hidden="true" />
                3. CAP-84 W-Address
              </div>
              <p className="kpi-meta" style={{ margin: "6px 0 10px" }}>
                Routes agent payments through a single <code>OrbitClearinghouse</code> contract to{" "}
                <code>W...</code> sub-accounts.
              </p>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onNavigate("mpp-muxed")}
              >
                Encode W-Address
              </button>
            </div>

            <div className="card-subtle">
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
                <Activity size={16} color="#a78bfa" aria-hidden="true" />
                4. MPP 402 Channels
              </div>
              <p className="kpi-meta" style={{ margin: "6px 0 10px" }}>
                Streams HTTP <code>402</code> API calls with 76B off-chain commitments and settles in
                one atomic tx.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onNavigate("mpp-muxed")}
              >
                Run 402 Stream
              </button>
            </div>
          </div>
        </div>

        <div className="card col-12">
          <div className="card-label">
            <span>On-Chain Execution &amp; Verification Matrix</span>
            <span className="badge badge-cyan">
              <Cpu size={13} aria-hidden="true" />
              Soroban Host Enforced
            </span>
          </div>

          <div className="table-wrap">
            <table className="responsive-table">
              <thead>
                <tr>
                  <th scope="col">Operation</th>
                  <th scope="col">Contract</th>
                  <th scope="col">Method</th>
                  <th scope="col">Auth / Protocol</th>
                  <th scope="col">CPU Budget</th>
                  <th scope="col">Verification Hash / Proof</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => (
                  <tr key={`${r.method}-${idx}`}>
                    <td data-label="Operation">{r.step}</td>
                    <td data-label="Contract" className="mono">
                      {r.contract.length > 18
                        ? `${r.contract.slice(0, 6)}...${r.contract.slice(-6)}`
                        : r.contract}
                    </td>
                    <td data-label="Method" className="mono">
                      {r.method}
                    </td>
                    <td data-label="Auth / Protocol">
                      <span className="badge badge-amber">{r.authTier}</span>
                    </td>
                    <td data-label="CPU Budget" className="mono">
                      {r.cpuInstructions.toLocaleString("en-US")}
                    </td>
                    <td data-label="Proof" className="mono">
                      {r.explorerUrl ? (
                        <a
                          href={r.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: "#38bdf8" }}
                        >
                          {r.hash.slice(0, 12)}...
                        </a>
                      ) : (
                        r.hash
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
