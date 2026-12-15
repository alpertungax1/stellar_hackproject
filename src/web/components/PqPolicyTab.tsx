import { useState } from "react";
import { AlertTriangle, CheckCircle2, KeyRound, ShieldCheck, XCircle } from "lucide-react";

interface PqResult {
  algorithm: string;
  context: string;
  tampered: boolean;
  verified: boolean;
  payloadHex: string;
  publicKeyBytes: number;
  secretKeyBytes: number;
  signatureBytes: number;
  fingerprintSha256: string;
  publicKeyPreviewHex: string;
  signaturePreviewHex: string;
  comparison: {
    ed25519PublicKeyBytes: number;
    ed25519SignatureBytes: number;
    pqExpansionFactorSig: number;
  };
  timingsMs: {
    keygen: number;
    sign: number;
    verify: number;
  };
}

interface PolicyResult {
  allowed: boolean;
  code: string;
  tier: string;
  reason: string;
  usdValue: number;
}

export function PqPolicyTab({
  headingRef,
  liveReflectorXlmUsd = null,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  liveReflectorXlmUsd?: number | null;
}) {
  const unitPriceUsd = liveReflectorXlmUsd && liveReflectorXlmUsd > 0 ? liveReflectorXlmUsd : 0.42;
  const [pqResult, setPqResult] = useState<PqResult | null>(null);
  const [pqBusy, setPqBusy] = useState(false);

  const [signerTier, setSignerTier] = useState<"agent" | "pq_guardian">("agent");
  const [action, setAction] = useState("pay_muxed");
  const [amountTokens, setAmountTokens] = useState(15);
  const [merchantApproved, setMerchantApproved] = useState(true);
  const [treasuryFrozen, setTreasuryFrozen] = useState(false);
  const [circuitBreakerOpen, setCircuitBreakerOpen] = useState(false);
  const [policyResult, setPolicyResult] = useState<PolicyResult | null>(null);

  const runPqTest = async (tamperBit: boolean, contextOverride?: string) => {
    setPqBusy(true);
    try {
      const res = await fetch("/api/crypto/pq-verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tamperBit, contextOverride }),
      });
      setPqResult((await res.json()) as PqResult);
    } finally {
      setPqBusy(false);
    }
  };

  const runPolicySim = async (overrides?: Partial<Record<string, unknown>>) => {
    const payload = {
      signerTier,
      action,
      amountTokens,
      tokenPriceUsd: unitPriceUsd,
      merchantApproved,
      treasuryFrozen,
      circuitBreakerOpen,
      dailySpentUsd: 14,
      perTxCapUsd: 20,
      dailyCapUsd: 50,
      ...overrides,
    };
    const res = await fetch("/api/treasury/simulate-policy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    setPolicyResult((await res.json()) as PolicyResult);
  };

  return (
    <section aria-labelledby="pq-lab-heading">
      <h2 id="pq-lab-heading" ref={headingRef} tabIndex={-1} className="view-heading">
        <KeyRound size={20} color="#f59e0b" aria-hidden="true" />
        CAP-87 Post-Quantum (ML-DSA-65) &amp; Agent Policy Lab
      </h2>

      <div className="bento-grid">
        <div className="card col-6">
          <div className="card-label">
            <span>NIST FIPS 204 ML-DSA-65 Cryptographic Benchmark</span>
            <span className="badge badge-cyan">@noble/post-quantum 0.7.1</span>
          </div>
          <p className="kpi-meta" style={{ margin: 0 }}>
            Generates real <code>1,952-byte</code> public keys and <code>3,309-byte</code>{" "}
            signatures bound to context <code>orbitguard-pq:v1</code>, matching Protocol 30{" "}
            <code>env.crypto().ml_dsa_65_verify</code>.
          </p>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={pqBusy}
              onClick={() => runPqTest(false)}
            >
              <ShieldCheck size={16} aria-hidden="true" />
              Generate &amp; Verify ML-DSA-65
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={pqBusy}
              onClick={() => runPqTest(true)}
            >
              <AlertTriangle size={16} aria-hidden="true" />
              Inject 1-Bit Forgery Attack
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={pqBusy}
              onClick={() => runPqTest(false, "evil-domain-context")}
            >
              Test Wrong Context
            </button>
          </div>

          {pqResult && (
            <div className="card-subtle" style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong>{pqResult.algorithm}</strong>
                <span className={`badge ${pqResult.verified ? "badge-ok" : "badge-err"}`}>
                  {pqResult.verified ? "VERIFIED" : "REJECTED"}
                </span>
              </div>
              <div className="code-box">
                <div>Context: {pqResult.context}</div>
                <div>
                  Key Sizes: PK {pqResult.publicKeyBytes}B | SK {pqResult.secretKeyBytes}B | Sig{" "}
                  {pqResult.signatureBytes}B ({pqResult.comparison.pqExpansionFactorSig}x Ed25519)
                </div>
                <div>
                  Timings: keygen {pqResult.timingsMs.keygen}ms | sign {pqResult.timingsMs.sign}ms |
                  verify {pqResult.timingsMs.verify}ms
                </div>
                <div>PK SHA-256 Fingerprint: {pqResult.fingerprintSha256}</div>
                <div>Signature Prefix: {pqResult.signaturePreviewHex}...</div>
              </div>
            </div>
          )}
        </div>

        <div className="card col-6">
          <div className="card-label">
            <span>OrbitPqTreasury __check_auth Policy Simulator</span>
            <span className="badge badge-amber">Per-Tx $20 | Daily $50</span>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div className="field">
              <label htmlFor="signer-tier">Authorization Tier</label>
              <select
                id="signer-tier"
                className="select"
                value={signerTier}
                onChange={(e) => setSignerTier(e.target.value as "agent" | "pq_guardian")}
              >
                <option value="agent">Tier 2: Bounded AI Agent (Ed25519)</option>
                <option value="pq_guardian">Tier 1: Cold PQ Guardian (ML-DSA-65)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="tx-action">Invocation Action</label>
              <select
                id="tx-action"
                className="select"
                value={action}
                onChange={(e) => setAction(e.target.value)}
              >
                <option value="pay_muxed">pay_muxed (CAP-84 W-Address)</option>
                <option value="approve">SEP-41 approve() Exploit</option>
                <option value="admin_unfreeze">set_frozen(false) Admin Tamper</option>
                <option value="raw_router_transfer">Raw Transfer to Router</option>
              </select>
            </div>
          </div>

          <div className="field">
            <label htmlFor="xlm-amount">
              Spend Amount: <strong>{amountTokens} XLM</strong> (~$
              {(amountTokens * unitPriceUsd).toFixed(2)} USD at ${unitPriceUsd.toFixed(4)}/XLM)
            </label>
            <input
              id="xlm-amount"
              type="range"
              min={1}
              max={250}
              value={amountTokens}
              className="range-input"
              onChange={(e) => setAmountTokens(Number(e.target.value))}
            />
          </div>

          <div className="btn-row">
            <label className="pill" style={{ cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={merchantApproved}
                onChange={(e) => setMerchantApproved(e.target.checked)}
              />
              Merchant Allowlisted
            </label>
            <label className="pill" style={{ cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={treasuryFrozen}
                onChange={(e) => setTreasuryFrozen(e.target.checked)}
              />
              Treasury Frozen
            </label>
            <label className="pill" style={{ cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={circuitBreakerOpen}
                onChange={(e) => setCircuitBreakerOpen(e.target.checked)}
              />
              Oracle Breaker Open
            </label>
          </div>

          <div className="btn-row">
            <button type="button" className="btn btn-primary" onClick={() => runPolicySim()}>
              Evaluate __check_auth
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                const overCapTokens = Math.max(70, Math.ceil(29.4 / unitPriceUsd));
                setSignerTier("agent");
                setAction("pay_muxed");
                setAmountTokens(overCapTokens);
                setMerchantApproved(true);
                setTreasuryFrozen(false);
                setCircuitBreakerOpen(false);
                void runPolicySim({
                  signerTier: "agent",
                  action: "pay_muxed",
                  amountTokens: overCapTokens,
                  merchantApproved: true,
                  treasuryFrozen: false,
                  circuitBreakerOpen: false,
                });
              }}
            >
              Preset: Over-Cap Agent ($29.40+)
            </button>
          </div>

          {policyResult && (
            <div className="card-subtle">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
                  {policyResult.allowed ? (
                    <CheckCircle2 size={18} color="#10b981" aria-hidden="true" />
                  ) : (
                    <XCircle size={18} color="#ef4444" aria-hidden="true" />
                  )}
                  {policyResult.code}
                </span>
                <span className={`badge ${policyResult.allowed ? "badge-ok" : "badge-err"}`}>
                  ${policyResult.usdValue.toFixed(2)} USD
                </span>
              </div>
              <p className="kpi-meta" style={{ margin: "8px 0 0" }}>
                <strong>{policyResult.tier}:</strong> {policyResult.reason}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
