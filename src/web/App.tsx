import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Activity, FileCheck2, KeyRound, Layers, Radio, Shield } from "lucide-react";
import { MppMuxedTab } from "./components/MppMuxedTab";
import { OverviewTab, type OverviewTxRow } from "./components/OverviewTab";
import { PqPolicyTab } from "./components/PqPolicyTab";
import { PriceGuardTab } from "./components/PriceGuardTab";
import { ProofDialog, type WasmArtifact } from "./components/ProofDialog";
import type { DeployedOnChainState } from "../sdk/testnetRpc";

type TabId = "overview" | "pq-lab" | "price-guard" | "mpp-muxed";

interface StatusPayload {
  project: string;
  protocolTarget: string;
  defaultDestinationW: string;
  clearinghouseContract: string;
  wasmArtifacts: WasmArtifact[];
  deployment: {
    status?: string;
    contracts?: Record<string, string | null | undefined>;
    verificationProofs?: {
      pqGuardianFingerprintSha256?: string;
    };
    transactions?: OverviewTxRow[];
  };
  onChainState?: DeployedOnChainState | null;
  testnet: {
    connected: boolean;
    latestLedger: number | null;
    protocolVersion: number | null;
    reflectorXlmUsd: number | null;
    reflectorBtcUsd: number | null;
  } | null;
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [refreshingOnChain, setRefreshingOnChain] = useState(false);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const proofDialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    fetch("/api/status")
      .then((res) => res.json())
      .then((data: StatusPayload) => setStatus(data))
      .catch(() => {
        // Keep clean initial UI state if offline
      });
  }, []);

  const refreshOnChainState = async () => {
    setRefreshingOnChain(true);
    try {
      const res = await fetch("/api/onchain-state");
      const data = (await res.json()) as { onChainState?: DeployedOnChainState | null };
      if (data.onChainState) {
        setStatus((prev) => (prev ? { ...prev, onChainState: data.onChainState } : prev));
      }
    } finally {
      setRefreshingOnChain(false);
    }
  };

  // Modern Web Guidance: Same-Document View Transition + mandatory focus routing
  const switchTab = (next: TabId) => {
    if (next === activeTab) return;
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => { finished: Promise<void> };
    };
    if (!doc.startViewTransition) {
      setActiveTab(next);
      requestAnimationFrame(() => headingRef.current?.focus());
      return;
    }
    const transition = doc.startViewTransition(() => {
      flushSync(() => {
        setActiveTab(next);
      });
    });
    transition.finished.finally(() => {
      headingRef.current?.focus();
    });
  };

  const wasmBuiltCount = status?.wasmArtifacts.filter((w) => w.exists).length ?? 0;
  const clearinghouseId =
    status?.clearinghouseContract ?? "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
  const defaultW = status?.defaultDestinationW ?? "W...";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <Shield size={24} />
          </div>
          <div>
            <h1>OrbitGuard Command Center</h1>
            <p className="brand-sub">
              Post-Quantum ML-DSA-65 Treasury, Multi-Oracle Price Guard &amp; CAP-84 MPP
              Clearinghouse
            </p>
          </div>
        </div>

        <div className="telemetry-strip">
          <span className={`pill ${status?.testnet?.connected ? "pill-ok" : "pill-warn"}`}>
            <Activity size={15} aria-hidden="true" />
            {status?.testnet?.connected
              ? `Testnet Protocol ${status.testnet.protocolVersion ?? 30} | #${status.testnet.latestLedger?.toLocaleString("en-US")}`
              : "Testnet RPC Connecting..."}
          </span>

          <span className="pill">
            WASMs: {wasmBuiltCount}/3 (&lt;128 KB)
          </span>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => proofDialogRef.current?.showModal()}
          >
            <FileCheck2 size={16} aria-hidden="true" />
            Inspect Proofs
          </button>
        </div>
      </header>

      <nav className="nav-bar" aria-label="OrbitGuard workspaces" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "overview"}
          className="nav-tab"
          onClick={() => switchTab("overview")}
        >
          <Layers size={16} aria-hidden="true" />
          Overview &amp; Proofs
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "pq-lab"}
          className="nav-tab"
          onClick={() => switchTab("pq-lab")}
        >
          <KeyRound size={16} aria-hidden="true" />
          CAP-87 PQ &amp; Agent Policy
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "price-guard"}
          className="nav-tab"
          onClick={() => switchTab("price-guard")}
        >
          <Activity size={16} aria-hidden="true" />
          Multi-Oracle Price Guard
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "mpp-muxed"}
          className="nav-tab"
          onClick={() => switchTab("mpp-muxed")}
        >
          <Radio size={16} aria-hidden="true" />
          CAP-84 W-Address &amp; MPP 402
        </button>
      </nav>

      <main className="view-panel">
        {activeTab === "overview" && (
          <OverviewTab
            headingRef={headingRef}
            xlmMedianUsd={status?.testnet?.reflectorXlmUsd ?? null}
            btcMedianUsd={status?.testnet?.reflectorBtcUsd ?? null}
            latestLedger={status?.testnet?.latestLedger ?? null}
            protocolVersion={status?.testnet?.protocolVersion ?? 30}
            defaultDestinationW={defaultW}
            transactions={status?.deployment?.transactions ?? []}
            onChainState={status?.onChainState ?? null}
            expectedPqFingerprint={
              status?.deployment?.verificationProofs?.pqGuardianFingerprintSha256 ?? null
            }
            onRefreshOnChain={refreshOnChainState}
            refreshingOnChain={refreshingOnChain}
            onNavigate={(tab) => switchTab(tab)}
          />
        )}

        {activeTab === "pq-lab" && (
          <PqPolicyTab
            headingRef={headingRef}
            liveReflectorXlmUsd={status?.testnet?.reflectorXlmUsd ?? null}
          />
        )}

        {activeTab === "price-guard" && (
          <PriceGuardTab
            headingRef={headingRef}
            liveReflectorXlmUsd={status?.testnet?.reflectorXlmUsd ?? null}
          />
        )}

        {activeTab === "mpp-muxed" && (
          <MppMuxedTab headingRef={headingRef} defaultContractId={clearinghouseId} />
        )}
      </main>

      <ProofDialog
        dialogRef={proofDialogRef}
        wasmArtifacts={status?.wasmArtifacts ?? []}
        deploymentStatus={status?.deployment?.status ?? "pending_live_deploy"}
        contracts={status?.deployment?.contracts ?? {}}
        defaultDestinationW={defaultW}
      />
    </div>
  );
}
