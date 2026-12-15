import { useEffect, useRef, useState } from "react";
import { Activity, AlertOctagon, ShieldCheck } from "lucide-react";

interface GuardEvalResponse {
  asset: string;
  status: "OK" | "CIRCUIT_OPEN" | "INSUFFICIENT_QUORUM" | "DEVIATION_TRIPPED";
  medianPriceUsd: number | null;
  minPriceUsd: number | null;
  maxPriceUsd: number | null;
  spreadBps: number | null;
  activeSources: number;
  acceptedSources: Array<{ sourceName: string; priceUsd: number; ageSeconds: number }>;
  rejectedSources: Array<{ sourceName: string; reason: string }>;
  spendTokenAmount: number;
  quotedUsdValue: number | null;
}

export function PriceGuardTab({
  headingRef,
  liveReflectorXlmUsd,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  liveReflectorXlmUsd: number | null;
}) {
  const basePrice = liveReflectorXlmUsd ?? 0.42;
  const userEditedRef = useRef(false);
  const [reflectorPrice, setReflectorPrice] = useState(Number(basePrice.toFixed(4)));
  const [redStonePrice, setRedStonePrice] = useState(Number((basePrice * 1.004).toFixed(4)));
  const [pushPrice, setPushPrice] = useState(Number((basePrice * 0.996).toFixed(4)));

  useEffect(() => {
    if (liveReflectorXlmUsd !== null && liveReflectorXlmUsd > 0 && !userEditedRef.current) {
      setReflectorPrice(Number(liveReflectorXlmUsd.toFixed(4)));
      setRedStonePrice(Number((liveReflectorXlmUsd * 1.004).toFixed(4)));
      setPushPrice(Number((liveReflectorXlmUsd * 0.996).toFixed(4)));
    }
  }, [liveReflectorXlmUsd]);
  const [pushAge, setPushAge] = useState(12);
  const [maxDeviationBps, setMaxDeviationBps] = useState(300);
  const [circuitOpen, setCircuitOpen] = useState(false);
  const [spendTokens, setSpendTokens] = useState(25);
  const [result, setResult] = useState<GuardEvalResponse | null>(null);

  const evaluate = async (overrides?: Partial<{
    reflectorPrice: number;
    redStonePrice: number;
    pushPrice: number;
    pushAge: number;
    circuitOpen: boolean;
  }>) => {
    const r1 = overrides?.reflectorPrice ?? reflectorPrice;
    const r2 = overrides?.redStonePrice ?? redStonePrice;
    const r3 = overrides?.pushPrice ?? pushPrice;
    const age3 = overrides?.pushAge ?? pushAge;
    const open = overrides?.circuitOpen ?? circuitOpen;

    const res = await fetch("/api/guard/evaluate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        asset: "XLM",
        maxStalenessSecs: 600,
        maxDeviationBps,
        minQuorum: 2,
        circuitOpen: open,
        spendTokenAmount: spendTokens,
        readings: [
          { sourceName: "Reflector (SEP-40)", priceUsd: r1, ageSeconds: 15, enabled: true },
          { sourceName: "RedStone MultiFeed", priceUsd: r2, ageSeconds: 22, enabled: true },
          { sourceName: "Orbit Push Feeder", priceUsd: r3, ageSeconds: age3, enabled: true },
        ],
      }),
    });
    setResult((await res.json()) as GuardEvalResponse);
  };

  return (
    <section aria-labelledby="price-guard-heading">
      <h2 id="price-guard-heading" ref={headingRef} tabIndex={-1} className="view-heading">
        <Activity size={20} color="#38bdf8" aria-hidden="true" />
        Multi-Oracle Median Price Guard &amp; Circuit Breaker
      </h2>

      <div className="bento-grid">
        <div className="card col-6">
          <div className="card-label">
            <span>Oracle Feed Inputs (7-Decimal USD Normalization)</span>
            <span className="badge badge-cyan">Min Quorum: 2 / 3</span>
          </div>

          <div className="field">
            <label htmlFor="reflector-price">Reflector (SEP-40) Price USD</label>
            <input
              id="reflector-price"
              className="input mono"
              type="number"
              step="0.001"
              value={reflectorPrice}
              onChange={(e) => {
                userEditedRef.current = true;
                setReflectorPrice(Number(e.target.value));
              }}
            />
          </div>

          <div className="field">
            <label htmlFor="redstone-price">RedStone MultiFeed Price USD</label>
            <input
              id="redstone-price"
              className="input mono"
              type="number"
              step="0.001"
              value={redStonePrice}
              onChange={(e) => {
                userEditedRef.current = true;
                setRedStonePrice(Number(e.target.value));
              }}
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div className="field">
              <label htmlFor="push-price">Orbit Push Feed USD</label>
              <input
                id="push-price"
                className="input mono"
                type="number"
                step="0.001"
                value={pushPrice}
                onChange={(e) => {
                  userEditedRef.current = true;
                  setPushPrice(Number(e.target.value));
                }}
              />
            </div>

            <div className="field">
              <label htmlFor="push-age">Push Feed Age (sec, max 600)</label>
              <input
                id="push-age"
                className="input mono"
                type="number"
                value={pushAge}
                onChange={(e) => setPushAge(Number(e.target.value))}
              />
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div className="field">
              <label htmlFor="max-dev">Max Spread (bps)</label>
              <input
                id="max-dev"
                className="input mono"
                type="number"
                value={maxDeviationBps}
                onChange={(e) => setMaxDeviationBps(Number(e.target.value))}
              />
            </div>

            <div className="field">
              <label htmlFor="spend-amt">Quote XLM Spend</label>
              <input
                id="spend-amt"
                className="input mono"
                type="number"
                value={spendTokens}
                onChange={(e) => setSpendTokens(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="btn-row">
            <button type="button" className="btn btn-primary" onClick={() => evaluate()}>
              <ShieldCheck size={16} aria-hidden="true" />
              Evaluate Median Guard
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                const outlier = Number((reflectorPrice * 0.65).toFixed(4));
                setPushPrice(outlier);
                setPushAge(12);
                setCircuitOpen(false);
                void evaluate({ pushPrice: outlier, pushAge: 12, circuitOpen: false });
              }}
            >
              <AlertOctagon size={16} aria-hidden="true" />
              Simulate Flash-Crash Outlier
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setPushAge(900);
                setCircuitOpen(false);
                void evaluate({ pushAge: 900, circuitOpen: false });
              }}
            >
              Simulate Stale Feed (Quorum 2/3)
            </button>
          </div>
        </div>

        <div className="card col-6">
          <div className="card-label">
            <span>Guard Evaluation Output</span>
            {result && (
              <span className={`badge ${result.status === "OK" ? "badge-ok" : "badge-err"}`}>
                {result.status}
              </span>
            )}
          </div>

          {!result ? (
            <p className="kpi-meta">
              Click <strong>Evaluate Median Guard</strong> or inject a flash-crash outlier to test
              how <code>OrbitPriceGuard</code> protects <code>OrbitPqTreasury</code> from
              oracle manipulation.
            </p>
          ) : (
            <>
              <div className="bento-grid" style={{ marginBottom: 0 }}>
                <div className="card-subtle col-6">
                  <div className="card-label">Median Price</div>
                  <div className="kpi-value">
                    {result.medianPriceUsd !== null ? `$${result.medianPriceUsd.toFixed(4)}` : "HALTED"}
                  </div>
                </div>
                <div className="card-subtle col-6">
                  <div className="card-label">Spread / Quote</div>
                  <div className="kpi-value">
                    {result.spreadBps !== null ? `${result.spreadBps} bps` : "N/A"}
                  </div>
                  <div className="kpi-meta">
                    {result.quotedUsdValue !== null
                      ? `${result.spendTokenAmount} XLM = $${result.quotedUsdValue.toFixed(2)} USD`
                      : "Agent treasury paused on guard fault"}
                  </div>
                </div>
              </div>

              <div className="code-box">
                <div>Active quorum sources: {result.activeSources}</div>
                {result.acceptedSources.map((s) => (
                  <div key={s.sourceName} style={{ color: "#6ee7b7" }}>
                    + {s.sourceName}: ${s.priceUsd.toFixed(4)} ({s.ageSeconds}s old)
                  </div>
                ))}
                {result.rejectedSources.map((s) => (
                  <div key={s.sourceName} style={{ color: "#fca5a5" }}>
                    - {s.sourceName}: {s.reason}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
