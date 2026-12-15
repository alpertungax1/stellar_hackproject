import { useEffect, useState } from "react";
import { ArrowRightLeft, Play, Radio } from "lucide-react";

interface MuxedResp {
  mode: string;
  wAddress: string;
  contractId: string;
  subaccountId: string;
  strkeyPrefix: string;
  cap: string;
  error?: string;
}

interface BurstResp {
  channelId: string;
  clearinghouseId: string;
  destinationW: string;
  commitmentPublicKeyG: string;
  depositStroops: string;
  totalUsedStroops: string;
  refundOnCloseStroops: string;
  callsServed: number;
  onChainTxsSaved: number;
  finalCommitmentPayloadHex: string;
  finalCommitmentSigHex: string;
  trace: Array<{
    step: number;
    httpStatus: number;
    phase: string;
    detail: string;
    cumulativeStroops: string;
    signaturePreview?: string;
  }>;
}

export function MppMuxedTab({
  headingRef,
  defaultContractId,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  defaultContractId: string;
}) {
  const [contractId, setContractId] = useState(defaultContractId);
  const [subaccountId, setSubaccountId] = useState("402001");

  useEffect(() => {
    if (
      defaultContractId &&
      contractId === "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
    ) {
      setContractId(defaultContractId);
    }
  }, [defaultContractId, contractId]);
  const [decodeInput, setDecodeInput] = useState("");
  const [muxedResult, setMuxedResult] = useState<MuxedResp | null>(null);
  const [muxedError, setMuxedError] = useState<string | null>(null);

  const [burstCalls, setBurstCalls] = useState(8);
  const [burstResult, setBurstResult] = useState<BurstResp | null>(null);
  const [burstBusy, setBurstBusy] = useState(false);

  const encodeW = async () => {
    setMuxedError(null);
    const res = await fetch("/api/crypto/muxed", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contractId, subaccountId }),
    });
    const data = (await res.json()) as MuxedResp;
    if (!res.ok) {
      setMuxedError(data.error ?? "Encoding failed");
      return;
    }
    setMuxedResult(data);
    setDecodeInput(data.wAddress);
  };

  const decodeW = async () => {
    setMuxedError(null);
    const res = await fetch("/api/crypto/muxed", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wAddress: decodeInput }),
    });
    const data = (await res.json()) as MuxedResp;
    if (!res.ok) {
      setMuxedError(data.error ?? "Decoding failed");
      return;
    }
    setMuxedResult(data);
  };

  const runBurst = async () => {
    setBurstBusy(true);
    try {
      const res = await fetch("/api/mpp/simulate-burst", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ calls: burstCalls, subaccountId }),
      });
      setBurstResult((await res.json()) as BurstResp);
    } finally {
      setBurstBusy(false);
    }
  };

  return (
    <section aria-labelledby="mpp-muxed-heading">
      <h2 id="mpp-muxed-heading" ref={headingRef} tabIndex={-1} className="view-heading">
        <Radio size={20} color="#10b981" aria-hidden="true" />
        CAP-84 W-Address Studio &amp; MPP 402 Streaming Console
      </h2>

      <div className="bento-grid">
        <div className="card col-5">
          <div className="card-label">
            <span>CAP-84 Muxed Contract Address (W...)</span>
            <span className="badge badge-ok">Protocol 30</span>
          </div>
          <p className="kpi-meta" style={{ margin: 0 }}>
            Combines a 32-byte <code>C...</code> clearinghouse contract ID with a 64-bit virtual
            sub-account ID into a single Stellar <code>W...</code> strkey.
          </p>

          <div className="field">
            <label htmlFor="muxed-contract">Clearinghouse Contract ID (C...)</label>
            <input
              id="muxed-contract"
              className="input mono"
              value={contractId}
              onChange={(e) => setContractId(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="muxed-subid">Virtual Sub-Account / Invoice ID (u64)</label>
            <input
              id="muxed-subid"
              className="input mono"
              value={subaccountId}
              onChange={(e) => setSubaccountId(e.target.value)}
            />
          </div>

          <div className="btn-row">
            <button type="button" className="btn btn-primary" onClick={encodeW}>
              <ArrowRightLeft size={16} aria-hidden="true" />
              Encode W-Address
            </button>
          </div>

          <div className="field">
            <label htmlFor="muxed-decode">Inspect / Decode W-Address</label>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                id="muxed-decode"
                className="input mono"
                style={{ flex: 1 }}
                placeholder="W..."
                value={decodeInput}
                onChange={(e) => setDecodeInput(e.target.value)}
              />
              <button type="button" className="btn btn-secondary" onClick={decodeW}>
                Decode
              </button>
            </div>
          </div>

          {muxedError && <span className="badge badge-err">{muxedError}</span>}
          {muxedResult && (
            <div className="code-box">
              <div>W-Address: {muxedResult.wAddress}</div>
              <div>Contract: {muxedResult.contractId}</div>
              <div>Sub-Account ID: #{muxedResult.subaccountId}</div>
            </div>
          )}
        </div>

        <div className="card col-7">
          <div className="card-label">
            <span>Live HTTP 402 MPP Streaming Channel Simulator</span>
            <span className="badge badge-amber">76B ORBIT_MPP_V1</span>
          </div>
          <p className="kpi-meta" style={{ margin: 0 }}>
            Executes real HTTP <code>402 Payment Required</code> challenge/credential rounds against{" "}
            <code>/api/mpp/simulate-burst</code> using cumulative off-chain Ed25519 commitments.
          </p>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "end", gap: 12 }}>
            <div className="field" style={{ minWidth: 160 }}>
              <label htmlFor="burst-calls">API Calls in Session</label>
              <input
                id="burst-calls"
                className="input mono"
                type="number"
                min={1}
                max={25}
                value={burstCalls}
                onChange={(e) => setBurstCalls(Number(e.target.value))}
              />
            </div>

            <button type="button" className="btn btn-primary" disabled={burstBusy} onClick={runBurst}>
              <Play size={16} aria-hidden="true" />
              Run {burstCalls}-Call AI Agent 402 Stream
            </button>
          </div>

          {burstResult && (
            <>
              <div className="code-box">
                <div>
                  Channel #{burstResult.channelId} | W-Dest: {burstResult.destinationW}
                </div>
                <div>
                  Total Settled: {(Number(burstResult.totalUsedStroops) / 1e7).toFixed(2)} XLM |
                  Refundable Escrow: {(Number(burstResult.refundOnCloseStroops) / 1e7).toFixed(2)}{" "}
                  XLM | On-Chain Txs Saved: {burstResult.onChainTxsSaved}
                </div>
                <div>Final 76B Payload: {burstResult.finalCommitmentPayloadHex.slice(0, 48)}...</div>
              </div>

              <div className="table-wrap" style={{ maxHeight: 280 }}>
                <table className="responsive-table">
                  <thead>
                    <tr>
                      <th scope="col">Step</th>
                      <th scope="col">HTTP</th>
                      <th scope="col">Phase</th>
                      <th scope="col">Cumulative</th>
                      <th scope="col">Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {burstResult.trace.map((row) => (
                      <tr key={row.step}>
                        <td data-label="Step" className="mono">
                          #{row.step}
                        </td>
                        <td data-label="HTTP">
                          <span
                            className={`badge ${row.httpStatus === 200 ? "badge-ok" : "badge-amber"}`}
                          >
                            {row.httpStatus}
                          </span>
                        </td>
                        <td data-label="Phase">{row.phase}</td>
                        <td data-label="Cumulative" className="mono">
                          {(Number(row.cumulativeStroops) / 1e7).toFixed(2)} XLM
                        </td>
                        <td data-label="Detail" className="mono" style={{ fontSize: "0.78rem" }}>
                          {row.detail}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
