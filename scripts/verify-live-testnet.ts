import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchDeployedOnChainState, fetchTestnetSnapshot } from "../src/sdk/testnetRpc.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const WASM_DIR = path.join(ROOT_DIR, "public", "wasm");
const DEPLOYMENT_PATH = path.join(ROOT_DIR, "deployments", "testnet.json");

interface DeploymentManifest {
  contracts: {
    priceGuard: string;
    pqTreasury: string;
    clearinghouse: string;
    xlmSac: string;
  };
  wasmChecksums: Record<string, { bytes: number; sha256: string }>;
  verificationProofs: {
    pqGuardianFingerprintSha256: string;
    cap84MuxedWAddress: string;
    overBudgetRejected: boolean;
    forgedMlDsa65Rejected: boolean;
    mppChannelId: string;
  };
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function main() {
  console.log("1. Verifying local WASM binaries against deployments/testnet.json SHA-256 checksums...");
  assert(fs.existsSync(DEPLOYMENT_PATH), "Missing deployments/testnet.json");
  const manifest = JSON.parse(fs.readFileSync(DEPLOYMENT_PATH, "utf8")) as DeploymentManifest;

  const wasmMap = [
    { key: "orbit_price_guard", file: "orbit_price_guard.wasm" },
    { key: "orbit_pq_treasury", file: "orbit_pq_treasury.wasm" },
    { key: "orbit_clearinghouse", file: "orbit_clearinghouse.wasm" },
  ];

  for (const item of wasmMap) {
    const fullPath = path.join(WASM_DIR, item.file);
    assert(fs.existsSync(fullPath), `Missing WASM artifact: ${item.file}`);
    const bytes = fs.readFileSync(fullPath);
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const expected = manifest.wasmChecksums[item.key];
    assert(bytes.length <= 131_072, `${item.file} exceeds 128 KB limit (${bytes.length} B)`);
    assert(expected && expected.sha256 === sha256, `SHA-256 mismatch for ${item.file}`);
    console.log(`   OK  ${item.file} (${bytes.length} B, sha256=${sha256.slice(0, 12)}...)`);
  }

  console.log("2. Querying live Stellar Protocol 30 Testnet RPC & deployed contracts (read-only)...");
  const [snap, state] = await Promise.all([
    fetchTestnetSnapshot(),
    fetchDeployedOnChainState(manifest.contracts),
  ]);

  assert(snap.connected, `Testnet RPC unreachable: ${snap.error ?? "unknown error"}`);
  assert(
    (snap.protocolVersion ?? 0) >= 30,
    `Expected Protocol >= 30, got ${snap.protocolVersion}`,
  );
  assert(state !== null, "Failed to query deployed contract state from Soroban RPC");
  assert(state.treasury !== null, "OrbitPqTreasury get_summary() returned null");
  assert(
    state.treasury.pqKeyFingerprintHex === manifest.verificationProofs.pqGuardianFingerprintSha256,
    "On-chain ML-DSA-65 public key fingerprint mismatch",
  );
  assert(state.treasury.txCount >= 7, `Expected treasury.txCount >= 7, got ${state.treasury.txCount}`);
  assert(state.clearinghouse !== null, "OrbitClearinghouse get_stats() returned null");
  assert(
    state.clearinghouse.channelCount >= 1 && state.clearinghouse.receiptCount >= 1,
    "Expected clearinghouse channelCount >= 1 and receiptCount >= 1",
  );
  assert(state.priceGuard !== null, "OrbitPriceGuard get_policy('XLM') returned null");
  assert(
    state.priceGuard.minQuorum === 2,
    `Expected PriceGuard minQuorum === 2, got ${state.priceGuard.minQuorum}`,
  );

  console.log(`   OK  Testnet Ledger #${snap.latestLedger} (Protocol ${snap.protocolVersion})`);
  console.log(
    `   OK  OrbitPqTreasury: txCount=${state.treasury.txCount}, settled=$${state.treasury.totalAgentSettledUsd.toFixed(2)}, pqFp=${state.treasury.pqKeyFingerprintHex.slice(0, 12)}...`,
  );
  console.log(
    `   OK  OrbitClearinghouse: receipts=${state.clearinghouse.receiptCount}, channels=${state.clearinghouse.channelCount}, volume=${state.clearinghouse.totalSettledXlm.toFixed(2)} XLM`,
  );
  console.log(
    `   OK  OrbitPriceGuard: minQuorum=${state.priceGuard.minQuorum}, maxDeviationBps=${state.priceGuard.maxDeviationBps}, circuitOpen=${state.priceGuard.circuitOpen}`,
  );
  console.log("\nAll live Testnet contract proofs and WASM checksums verified cleanly.");
}

main().catch((err) => {
  console.error("Testnet verification failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
