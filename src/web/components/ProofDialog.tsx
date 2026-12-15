import React, { useEffect } from "react";
import { ShieldCheck, X } from "lucide-react";

export interface WasmArtifact {
  name: string;
  file: string;
  exists: boolean;
  bytes: number;
  sha256: string | null;
  within128KbLimit: boolean;
}

export interface ProofDialogProps {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
  wasmArtifacts: WasmArtifact[];
  deploymentStatus: string;
  contracts: Record<string, string | null | undefined>;
  defaultDestinationW: string;
}

export function ProofDialog({
  dialogRef,
  wasmArtifacts,
  deploymentStatus,
  contracts,
  defaultDestinationW,
}: ProofDialogProps) {
  // Mandatory fallback for browsers without native `closedby` attribute support
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if ("closedBy" in HTMLDialogElement.prototype) return;

    const handleClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) {
        dialog.close();
      }
    };
    dialog.addEventListener("click", handleClick);
    return () => dialog.removeEventListener("click", handleClick);
  }, [dialogRef]);

  return (
    <dialog
      ref={dialogRef}
      id="proofInspectorDialog"
      closedby="any"
      className="orbit-dialog"
      aria-labelledby="proof-dialog-title"
    >
      <div className="dialog-inner">
        <div className="dialog-header">
          <h2 id="proof-dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ShieldCheck size={20} color="#f59e0b" aria-hidden="true" />
            Protocol 30 Build &amp; Verification Proof
          </h2>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close proof inspector dialog"
          >
            <X size={16} aria-hidden="true" />
            Close
          </button>
        </div>

        <p className="kpi-meta" style={{ margin: 0 }}>
          Click outside this dialog or press <code>Esc</code> to dismiss. All WASM artifacts are
          compiled for <code>wasm32v1-none</code> against <code>soroban-sdk 30.0.0</code>.
        </p>

        <div className="card-subtle">
          <div className="card-label">
            <span>Compiled Soroban WASM Binaries (128 KB Limit)</span>
            <span className="badge badge-cyan">{deploymentStatus}</span>
          </div>
          <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
            {wasmArtifacts.map((w) => (
              <div key={w.file} className="code-box">
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <strong>{w.name}</strong>
                  <span>
                    {w.exists ? `${(w.bytes / 1024).toFixed(2)} KB` : "Not built"}
                    {w.within128KbLimit ? " (OK)" : ""}
                  </span>
                </div>
                <div style={{ color: "#94a3b8", marginTop: 4 }}>
                  sha256: {w.sha256 ?? "pending build"}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card-subtle">
          <div className="card-label">
            <span>Contract Addresses &amp; CAP-84 W-Address</span>
          </div>
          <div className="code-box" style={{ marginTop: 10 }}>
            <div>
              OrbitPriceGuard:{" "}
              {contracts.priceGuard ? (
                <a
                  href={`https://stellar.expert/explorer/testnet/contract/${contracts.priceGuard}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "#38bdf8" }}
                >
                  {contracts.priceGuard}
                </a>
              ) : (
                "Run npm run testnet:deploy"
              )}
            </div>
            <div>
              OrbitPqTreasury:{" "}
              {contracts.pqTreasury ? (
                <a
                  href={`https://stellar.expert/explorer/testnet/contract/${contracts.pqTreasury}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "#38bdf8" }}
                >
                  {contracts.pqTreasury}
                </a>
              ) : (
                "Run npm run testnet:deploy"
              )}
            </div>
            <div>
              OrbitClearinghouse:{" "}
              {contracts.clearinghouse ? (
                <a
                  href={`https://stellar.expert/explorer/testnet/contract/${contracts.clearinghouse}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "#38bdf8" }}
                >
                  {contracts.clearinghouse}
                </a>
              ) : (
                "Run npm run testnet:deploy"
              )}
            </div>
            <div>Default W-Address: {defaultDestinationW}</div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
