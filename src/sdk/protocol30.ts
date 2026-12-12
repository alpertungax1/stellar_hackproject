import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { randomBytes } from "@noble/post-quantum/utils.js";
import { Address, Keypair, StrKey, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk";

export const PQ_CONTEXT_STRING = "orbitguard-pq:v1";
export const PQ_CONTEXT_BYTES = new TextEncoder().encode(PQ_CONTEXT_STRING);

export const ML_DSA_65_SIZES = {
  publicKey: 1952,
  secretKey: 4032,
  signature: 3309,
  seed: 32,
} as const;

export const ED25519_SIZES = {
  publicKey: 32,
  secretKey: 32,
  signature: 64,
} as const;

export const PRICE_SCALE = 10_000_000n;

export interface MlDsa65Keypair {
  seed: Uint8Array;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  fingerprintSha256: string;
}

export interface OracleReadingInput {
  sourceName: string;
  priceUsd: number;
  ageSeconds: number;
  enabled: boolean;
}

export interface PriceGuardEvalResult {
  status: "OK" | "CIRCUIT_OPEN" | "INSUFFICIENT_QUORUM" | "DEVIATION_TRIPPED";
  medianPriceUsd: number | null;
  minPriceUsd: number | null;
  maxPriceUsd: number | null;
  spreadBps: number | null;
  activeSources: number;
  acceptedSources: Array<{ sourceName: string; priceUsd: number; ageSeconds: number }>;
  rejectedSources: Array<{ sourceName: string; reason: string }>;
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new Error("Invalid hex string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function flipBit(bytes: Uint8Array, byteIndex = 100): Uint8Array {
  if (bytes.length === 0) throw new Error("Cannot flip bit on empty buffer");
  const copy = bytes.slice();
  const idx = byteIndex % copy.length;
  copy[idx] ^= 0x01;
  return copy;
}

export function generateMlDsa65Keypair(seed?: Uint8Array): MlDsa65Keypair {
  const s = seed ? seed.slice() : randomBytes(32);
  if (s.length !== 32) {
    throw new Error("ML-DSA-65 seed must be exactly 32 bytes");
  }
  const { publicKey, secretKey } = ml_dsa65.keygen(s);
  const fp = hash(Buffer.from(publicKey));
  return {
    seed: s,
    publicKey,
    secretKey,
    fingerprintSha256: toHex(fp),
  };
}

export function signMlDsa65(
  payload32: Uint8Array,
  secretKey: Uint8Array,
  context: Uint8Array = PQ_CONTEXT_BYTES,
): Uint8Array {
  if (secretKey.length !== ML_DSA_65_SIZES.secretKey) {
    throw new Error(`Expected ${ML_DSA_65_SIZES.secretKey}-byte ML-DSA-65 secret key`);
  }
  return ml_dsa65.sign(payload32, secretKey, { context });
}

export function verifyMlDsa65(
  signature: Uint8Array,
  payload32: Uint8Array,
  publicKey: Uint8Array,
  context: Uint8Array = PQ_CONTEXT_BYTES,
): boolean {
  if (
    signature.length !== ML_DSA_65_SIZES.signature ||
    publicKey.length !== ML_DSA_65_SIZES.publicKey
  ) {
    return false;
  }
  try {
    return ml_dsa65.verify(signature, payload32, publicKey, { context });
  } catch {
    return false;
  }
}

export function buildPqGuardianScVal(signature3309: Uint8Array): xdr.ScVal {
  if (signature3309.length !== ML_DSA_65_SIZES.signature) {
    throw new Error(`ML-DSA-65 signature must be ${ML_DSA_65_SIZES.signature} bytes`);
  }
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("PqGuardian"),
    xdr.ScVal.scvBytes(Buffer.from(signature3309)),
  ]);
}

export function buildAgentSessionScVal(
  agentPubKey32: Uint8Array,
  edSignature64: Uint8Array,
): xdr.ScVal {
  if (agentPubKey32.length !== 32 || edSignature64.length !== 64) {
    throw new Error("Agent session requires 32-byte pubkey and 64-byte Ed25519 signature");
  }
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("AgentSession"),
    xdr.ScVal.scvBytes(Buffer.from(agentPubKey32)),
    xdr.ScVal.scvBytes(Buffer.from(edSignature64)),
  ]);
}

export function buildDelegatedPolicyScVal(): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("DelegatedPolicy")]);
}

export function encodeMuxedContractW(contractId: string, subaccountId: bigint): string {
  if (!StrKey.isValidContract(contractId)) {
    throw new Error(`Invalid Stellar C... contract address: ${contractId}`);
  }
  if (subaccountId < 0n || subaccountId > 0xffffffffffffffffn) {
    throw new Error("subaccountId must fit in unsigned 64-bit integer");
  }
  const contractBytes = StrKey.decodeContract(contractId);
  const combined = new Uint8Array(40);
  combined.set(contractBytes, 0);
  new DataView(combined.buffer).setBigUint64(32, subaccountId, false);
  return StrKey.encodeMuxedContract(combined);
}

export function decodeMuxedContractW(wAddress: string): {
  contractId: string;
  subaccountId: bigint;
} {
  if (!StrKey.isValidMuxedContract(wAddress)) {
    throw new Error(`Invalid Protocol 30 W... muxed contract address: ${wAddress}`);
  }
  const raw = StrKey.decodeMuxedContract(wAddress);
  if (raw.length !== 40) {
    throw new Error(`Unexpected decoded muxed contract length: ${raw.length}`);
  }
  const contractId = StrKey.encodeContract(raw.subarray(0, 32));
  const subaccountId = new DataView(raw.buffer, raw.byteOffset + 32, 8).getBigUint64(0, false);
  return { contractId, subaccountId };
}

export function buildMppCommitmentPayload(
  clearinghouseId: string,
  channelId: bigint,
  cumulativeAmount: bigint,
): Uint8Array {
  if (!StrKey.isValidContract(clearinghouseId)) {
    throw new Error(`Invalid clearinghouse contract ID: ${clearinghouseId}`);
  }
  if (channelId < 0n || channelId > 0xffffffffffffffffn) {
    throw new Error("channelId must be u64");
  }
  if (cumulativeAmount < 0n) {
    throw new Error("cumulativeAmount must be non-negative");
  }

  const prefix = new TextEncoder().encode("ORBIT_MPP_V1"); // 12 bytes
  const scValXdr = Address.fromString(clearinghouseId).toScVal().toXDR(); // 40 bytes (ScVal::Address)
  if (prefix.length !== 12 || scValXdr.length !== 40) {
    throw new Error("Unexpected prefix or ScVal::Address XDR size");
  }

  const out = new Uint8Array(76);
  out.set(prefix, 0);
  out.set(scValXdr, 12);

  const view = new DataView(out.buffer);
  view.setBigUint64(52, channelId, false);
  view.setBigUint64(60, BigInt.asUintN(64, cumulativeAmount >> 64n), false);
  view.setBigUint64(68, BigInt.asUintN(64, cumulativeAmount), false);
  return out;
}

export function signMppCommitment(
  clearinghouseId: string,
  channelId: bigint,
  cumulativeAmount: bigint,
  commitmentKeypair: Keypair,
): { payload: Uint8Array; signature: Uint8Array } {
  const payload = buildMppCommitmentPayload(clearinghouseId, channelId, cumulativeAmount);
  const signature = Uint8Array.from(commitmentKeypair.sign(Buffer.from(payload)));
  return { payload, signature };
}

export function verifyMppCommitment(
  clearinghouseId: string,
  channelId: bigint,
  cumulativeAmount: bigint,
  commitmentPublicKeyG: string,
  signature: Uint8Array,
): boolean {
  if (!StrKey.isValidEd25519PublicKey(commitmentPublicKeyG) || signature.length !== 64) {
    return false;
  }
  try {
    const payload = buildMppCommitmentPayload(clearinghouseId, channelId, cumulativeAmount);
    const kp = Keypair.fromPublicKey(commitmentPublicKeyG);
    return kp.verify(Buffer.from(payload), Buffer.from(signature));
  } catch {
    return false;
  }
}

export function toScAgentPolicy(params: {
  label: string;
  dailyUsdLimit7d: bigint;
  maxTxUsd7d: bigint;
  expiresAt: bigint;
  active: boolean;
}): xdr.ScVal {
  return nativeToScVal(
    {
      active: params.active,
      daily_usd_limit_7d: params.dailyUsdLimit7d,
      expires_at: params.expiresAt,
      label: params.label,
      max_tx_usd_7d: params.maxTxUsd7d,
    },
    {
      type: {
        active: ["symbol", "bool"],
        daily_usd_limit_7d: ["symbol", "i128"],
        expires_at: ["symbol", "u64"],
        label: ["symbol", "symbol"],
        max_tx_usd_7d: ["symbol", "i128"],
      },
    },
  );
}

export function evaluatePriceGuardOffchain(params: {
  readings: OracleReadingInput[];
  maxStalenessSecs: number;
  maxDeviationBps: number;
  minQuorum: number;
  circuitOpen: boolean;
}): PriceGuardEvalResult {
  if (params.circuitOpen) {
    return {
      status: "CIRCUIT_OPEN",
      medianPriceUsd: null,
      minPriceUsd: null,
      maxPriceUsd: null,
      spreadBps: null,
      activeSources: 0,
      acceptedSources: [],
      rejectedSources: params.readings.map((r) => ({
        sourceName: r.sourceName,
        reason: "Manual emergency circuit breaker active",
      })),
    };
  }

  const accepted: Array<{ sourceName: string; priceUsd: number; ageSeconds: number }> = [];
  const rejected: Array<{ sourceName: string; reason: string }> = [];

  for (const r of params.readings) {
    if (!r.enabled) {
      rejected.push({ sourceName: r.sourceName, reason: "Disabled" });
      continue;
    }
    if (!Number.isFinite(r.priceUsd) || r.priceUsd <= 0) {
      rejected.push({ sourceName: r.sourceName, reason: "Non-positive price" });
      continue;
    }
    if (r.ageSeconds > params.maxStalenessSecs) {
      rejected.push({
        sourceName: r.sourceName,
        reason: `Stale (${r.ageSeconds}s > ${params.maxStalenessSecs}s)`,
      });
      continue;
    }
    accepted.push({ sourceName: r.sourceName, priceUsd: r.priceUsd, ageSeconds: r.ageSeconds });
  }

  if (accepted.length < params.minQuorum || accepted.length === 0) {
    return {
      status: "INSUFFICIENT_QUORUM",
      medianPriceUsd: null,
      minPriceUsd: null,
      maxPriceUsd: null,
      spreadBps: null,
      activeSources: accepted.length,
      acceptedSources: accepted,
      rejectedSources: rejected,
    };
  }

  const sorted = [...accepted].sort((a, b) => a.priceUsd - b.priceUsd);
  const minPriceUsd = sorted[0].priceUsd;
  const maxPriceUsd = sorted[sorted.length - 1].priceUsd;
  const mid = Math.floor(sorted.length / 2);
  const medianPriceUsd =
    sorted.length % 2 === 1
      ? sorted[mid].priceUsd
      : (sorted[mid - 1].priceUsd + sorted[mid].priceUsd) / 2;

  const spreadBps = Math.round(((maxPriceUsd - minPriceUsd) * 10_000) / medianPriceUsd);
  if (spreadBps > params.maxDeviationBps) {
    return {
      status: "DEVIATION_TRIPPED",
      medianPriceUsd,
      minPriceUsd,
      maxPriceUsd,
      spreadBps,
      activeSources: accepted.length,
      acceptedSources: accepted,
      rejectedSources: rejected,
    };
  }

  return {
    status: "OK",
    medianPriceUsd,
    minPriceUsd,
    maxPriceUsd,
    spreadBps,
    activeSources: accepted.length,
    acceptedSources: accepted,
    rejectedSources: rejected,
  };
}
