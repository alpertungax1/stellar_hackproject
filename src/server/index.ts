import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import express, { type Request, type Response } from "express";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  ED25519_SIZES,
  ML_DSA_65_SIZES,
  PQ_CONTEXT_STRING,
  buildMppCommitmentPayload,
  decodeMuxedContractW,
  encodeMuxedContractW,
  evaluatePriceGuardOffchain,
  flipBit,
  fromHex,
  generateMlDsa65Keypair,
  signMlDsa65,
  signMppCommitment,
  toHex,
  verifyMlDsa65,
  verifyMppCommitment,
} from "../sdk/protocol30.js";
import { TESTNET_CONFIG, fetchDeployedOnChainState, fetchTestnetSnapshot } from "../sdk/testnetRpc.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CANDIDATE_ROOT = path.resolve(__dirname, "../..");
const ROOT_DIR = fs.existsSync(path.join(CANDIDATE_ROOT, "package.json"))
  ? CANDIDATE_ROOT
  : process.cwd();
const PUBLIC_WASM_DIR = path.join(ROOT_DIR, "public", "wasm");
const DIST_DIR = path.join(ROOT_DIR, "dist");
const DEPLOYMENTS_PATH = path.join(ROOT_DIR, "deployments", "testnet.json");
const SAMPLE_DEPLOYMENTS_PATH = path.join(ROOT_DIR, "deployments", "testnet.sample.json");

const DEMO_CLEARINGHOUSE_ID = StrKey.encodeContract(Buffer.alloc(32, 0x42));
const PRICE_PER_CALL_STROOPS = 1_500_000n; // 0.15 XLM per AI intelligence call

export interface MppSessionRecord {
  channelId: string;
  clearinghouseId: string;
  subaccountId: string;
  destinationW: string;
  commitmentPublicKeyG: string;
  commitmentKeypair?: Keypair;
  depositStroops: bigint;
  highestCumulativeStroops: bigint;
  latestSignatureHex: string | null;
  callsServed: number;
  createdAt: string;
}

export interface WasmArtifactMeta {
  name: string;
  file: string;
  exists: boolean;
  bytes: number;
  sha256: string | null;
  within128KbLimit: boolean;
}

function readWasmArtifacts(): WasmArtifactMeta[] {
  const specs = [
    { name: "OrbitPriceGuard", file: "orbit_price_guard.wasm" },
    { name: "OrbitPqTreasury", file: "orbit_pq_treasury.wasm" },
    { name: "OrbitClearinghouse", file: "orbit_clearinghouse.wasm" },
  ];
  return specs.map((item) => {
    const fullPath = path.join(PUBLIC_WASM_DIR, item.file);
    if (!fs.existsSync(fullPath)) {
      return {
        name: item.name,
        file: item.file,
        exists: false,
        bytes: 0,
        sha256: null,
        within128KbLimit: false,
      };
    }
    const buf = fs.readFileSync(fullPath);
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    return {
      name: item.name,
      file: item.file,
      exists: true,
      bytes: buf.length,
      sha256,
      within128KbLimit: buf.length <= 131_072,
    };
  });
}

function readDeploymentJson(): Record<string, unknown> {
  const target = fs.existsSync(DEPLOYMENTS_PATH) ? DEPLOYMENTS_PATH : SAMPLE_DEPLOYMENTS_PATH;
  if (!fs.existsSync(target)) {
    return { status: "unconfigured", contracts: {}, transactions: [] };
  }
  return JSON.parse(fs.readFileSync(target, "utf8")) as Record<string, unknown>;
}

function parsePaymentAuthHeader(headerValue: string | undefined): {
  channelId?: string;
  cumulativeStroops?: string;
  signatureHex?: string;
} {
  if (!headerValue || !headerValue.startsWith("Payment ")) return {};
  const body = headerValue.slice("Payment ".length);
  const out: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    out[match[1]] = match[2];
  }
  return out;
}

export function createOrbitApp() {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  const sessions = new Map<string, MppSessionRecord>();
  let nextChannelNum = 101n;

  const activeDeployment = readDeploymentJson();
  const activeClearinghouseId =
    ((activeDeployment.contracts as Record<string, unknown> | undefined)?.clearinghouse as
      | string
      | null
      | undefined) ?? DEMO_CLEARINGHOUSE_ID;
  const defaultWAddress = encodeMuxedContractW(activeClearinghouseId, 402001n);

  app.get("/openapi.json", (_req: Request, res: Response) => {
    res.json({
      openapi: "3.1.0",
      info: {
        title: "OrbitGuard MPP Paid AI Intelligence API",
        version: "1.0.0",
        summary:
          "Facilitator-free Stellar Protocol 30 Machine Payments Protocol (MPP) streaming endpoint settling to CAP-84 W... muxed sub-accounts.",
      },
      paths: {
        "/api/mpp/intelligence": {
          post: {
            summary: "Query real-time Stellar RWA & Multi-Oracle risk intelligence",
            "x-payment-info": {
              protocol: "mpp",
              mode: "session",
              network: "stellar:testnet",
              offers: [
                {
                  method: "stellar-mpp-session",
                  currency: TESTNET_CONFIG.xlmSac,
                  amountStroops: PRICE_PER_CALL_STROOPS.toString(),
                  clearinghouse: activeClearinghouseId,
                  destinationMuxedW: defaultWAddress,
                  commitmentDomain: "ORBIT_MPP_V1",
                },
              ],
            },
            responses: {
              "200": { description: "Signed intelligence payload + cumulative settlement receipt" },
              "402": { description: "Payment Required (MPP Session challenge)" },
            },
          },
        },
      },
    });
  });

  app.get("/api/mpp/info", (_req: Request, res: Response) => {
    res.json({
      protocol: "mpp",
      network: "stellar:testnet",
      clearinghouseContract: activeClearinghouseId,
      defaultDestinationW: defaultWAddress,
      pricePerCallStroops: PRICE_PER_CALL_STROOPS.toString(),
      activeSessions: sessions.size,
      intents: {
        session: {
          enabled: true,
          commitmentFormat: "ORBIT_MPP_V1 || ScVal::Address(40B) || channelId(8B) || cumulative(16B) = 76B",
        },
      },
    });
  });

  app.get("/api/status", async (req: Request, res: Response) => {
    const skipRpc = req.query.offline === "1";
    const deployment = readDeploymentJson();
    const contracts = (deployment.contracts ?? {}) as {
      priceGuard?: string | null;
      pqTreasury?: string | null;
      clearinghouse?: string | null;
      xlmSac?: string | null;
    };
    const [testnet, onChainState] = skipRpc
      ? [null, null]
      : await Promise.all([fetchTestnetSnapshot(), fetchDeployedOnChainState(contracts)]);
    res.json({
      project: "OrbitGuard",
      protocolTarget: "Stellar Protocol 30 (Bell)",
      defaultDestinationW: defaultWAddress,
      clearinghouseContract: activeClearinghouseId,
      wasmArtifacts: readWasmArtifacts(),
      deployment,
      testnet,
      onChainState,
      cryptoSpecs: {
        mlDsa65: ML_DSA_65_SIZES,
        ed25519: ED25519_SIZES,
        pqContext: PQ_CONTEXT_STRING,
      },
    });
  });

  app.get("/api/onchain-state", async (_req: Request, res: Response) => {
    const deployment = readDeploymentJson();
    const contracts = (deployment.contracts ?? {}) as {
      priceGuard?: string | null;
      pqTreasury?: string | null;
      clearinghouse?: string | null;
      xlmSac?: string | null;
    };
    const proofs = (deployment.verificationProofs ?? {}) as {
      pqGuardianFingerprintSha256?: string;
    };
    const onChainState = await fetchDeployedOnChainState(contracts);
    const expectedFp = proofs.pqGuardianFingerprintSha256 ?? null;
    const actualFp = onChainState?.treasury?.pqKeyFingerprintHex ?? null;
    res.json({
      ok: Boolean(onChainState),
      fingerprintVerified: Boolean(expectedFp && actualFp && expectedFp === actualFp),
      onChainState,
    });
  });

  app.post("/api/crypto/pq-verify", (req: Request, res: Response) => {
    const {
      payloadHex,
      tamperBit = false,
      contextOverride,
    } = (req.body ?? {}) as {
      payloadHex?: string;
      tamperBit?: boolean;
      contextOverride?: string;
    };

    const payload = payloadHex
      ? fromHex(payloadHex)
      : Uint8Array.from(crypto.randomBytes(32));
    if (payload.length !== 32) {
      res.status(400).json({ error: "payloadHex must represent exactly 32 bytes" });
      return;
    }

    const t0 = performance.now();
    const kp = generateMlDsa65Keypair();
    const tKeygen = performance.now() - t0;

    const t1 = performance.now();
    const sig = signMlDsa65(payload, kp.secretKey);
    const tSign = performance.now() - t1;

    const candidateSig = tamperBit ? flipBit(sig, 100) : sig;
    const ctxBytes =
      typeof contextOverride === "string"
        ? new TextEncoder().encode(contextOverride)
        : undefined;

    const t2 = performance.now();
    const verified = verifyMlDsa65(candidateSig, payload, kp.publicKey, ctxBytes);
    const tVerify = performance.now() - t2;

    res.json({
      algorithm: "ML-DSA-65 (NIST FIPS 204 / Stellar CAP-87)",
      context: contextOverride ?? PQ_CONTEXT_STRING,
      tampered: Boolean(tamperBit),
      verified,
      payloadHex: toHex(payload),
      publicKeyBytes: kp.publicKey.length,
      secretKeyBytes: kp.secretKey.length,
      signatureBytes: candidateSig.length,
      fingerprintSha256: kp.fingerprintSha256,
      publicKeyPreviewHex: toHex(kp.publicKey.slice(0, 24)),
      signaturePreviewHex: toHex(candidateSig.slice(0, 24)),
      comparison: {
        ed25519PublicKeyBytes: ED25519_SIZES.publicKey,
        ed25519SignatureBytes: ED25519_SIZES.signature,
        pqExpansionFactorSig: Number((candidateSig.length / ED25519_SIZES.signature).toFixed(1)),
      },
      timingsMs: {
        keygen: Number(tKeygen.toFixed(2)),
        sign: Number(tSign.toFixed(2)),
        verify: Number(tVerify.toFixed(2)),
      },
    });
  });

  app.post("/api/crypto/muxed", (req: Request, res: Response) => {
    try {
      const { contractId, subaccountId, wAddress } = (req.body ?? {}) as {
        contractId?: string;
        subaccountId?: string;
        wAddress?: string;
      };

      if (wAddress && wAddress.trim().length > 0) {
        const decoded = decodeMuxedContractW(wAddress.trim());
        res.json({
          mode: "decode",
          wAddress: wAddress.trim(),
          contractId: decoded.contractId,
          subaccountId: decoded.subaccountId.toString(),
          strkeyPrefix: "W",
          cap: "CAP-84 (Protocol 30)",
        });
        return;
      }

      const targetContract = contractId?.trim() || activeClearinghouseId;
      const sub = BigInt(subaccountId ?? "402001");
      const encoded = encodeMuxedContractW(targetContract, sub);
      const roundtrip = decodeMuxedContractW(encoded);
      res.json({
        mode: "encode",
        wAddress: encoded,
        contractId: roundtrip.contractId,
        subaccountId: roundtrip.subaccountId.toString(),
        strkeyPrefix: "W",
        cap: "CAP-84 (Protocol 30)",
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/guard/evaluate", (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      asset?: string;
      readings?: Array<{
        sourceName: string;
        priceUsd: number;
        ageSeconds: number;
        enabled: boolean;
      }>;
      maxStalenessSecs?: number;
      maxDeviationBps?: number;
      minQuorum?: number;
      circuitOpen?: boolean;
      spendTokenAmount?: number;
    };

    const readings = body.readings ?? [
      { sourceName: "Reflector (SEP-40)", priceUsd: 0.42, ageSeconds: 12, enabled: true },
      { sourceName: "RedStone MultiFeed", priceUsd: 0.422, ageSeconds: 18, enabled: true },
      { sourceName: "Orbit Push Feeder", priceUsd: 0.418, ageSeconds: 8, enabled: true },
    ];

    const result = evaluatePriceGuardOffchain({
      readings,
      maxStalenessSecs: body.maxStalenessSecs ?? 600,
      maxDeviationBps: body.maxDeviationBps ?? 300,
      minQuorum: body.minQuorum ?? 2,
      circuitOpen: Boolean(body.circuitOpen),
    });

    const spendAmount = body.spendTokenAmount ?? 25;
    const usdSpend =
      result.status === "OK" && result.medianPriceUsd !== null
        ? Number((spendAmount * result.medianPriceUsd).toFixed(4))
        : null;

    res.json({
      asset: body.asset ?? "XLM",
      ...result,
      spendTokenAmount: spendAmount,
      quotedUsdValue: usdSpend,
    });
  });

  app.post("/api/treasury/simulate-policy", (req: Request, res: Response) => {
    const {
      signerTier = "agent",
      action = "pay_muxed",
      amountTokens = 15,
      tokenPriceUsd = 0.42,
      merchantApproved = true,
      treasuryFrozen = false,
      circuitBreakerOpen = false,
      dailySpentUsd = 12,
      perTxCapUsd = 20,
      dailyCapUsd = 50,
    } = (req.body ?? {}) as Record<string, unknown>;

    const usdValue = Number(amountTokens) * Number(tokenPriceUsd);
    const tier = String(signerTier);
    const act = String(action);

    if (tier === "pq_guardian") {
      res.json({
        allowed: true,
        code: "OK",
        tier: "Tier 1: ML-DSA-65 Cold Guardian (FIPS 204)",
        reason:
          "Post-quantum signature verified via Protocol 30 CAP-87 host function; sovereign policy & high-value transfers permitted.",
        usdValue: Number(usdValue.toFixed(4)),
      });
      return;
    }

    if (treasuryFrozen) {
      res.json({
        allowed: false,
        code: "TreasuryError::TreasuryFrozen (#2)",
        tier: "Tier 2: Bounded AI Agent (Ed25519)",
        reason: "Emergency freeze is active; only ML-DSA-65 Guardian can unfreeze.",
        usdValue: Number(usdValue.toFixed(4)),
      });
      return;
    }

    if (act === "admin_unfreeze" || act === "upsert_agent") {
      res.json({
        allowed: false,
        code: "TreasuryError::PqRequiredForAdmin (#3)",
        tier: "Tier 2: Bounded AI Agent (Ed25519)",
        reason: "Agent session keys cannot invoke OrbitPqTreasury self-governance functions.",
        usdValue: Number(usdValue.toFixed(4)),
      });
      return;
    }

    if (act === "approve" || act === "raw_router_transfer") {
      res.json({
        allowed: false,
        code: "TreasuryError::DisallowedFunction (#7)",
        tier: "Tier 2: Bounded AI Agent (Ed25519)",
        reason:
          act === "approve"
            ? "SEP-41 approve() allowance backdoors are strictly blocked inside __check_auth."
            : "Raw token transfer to router without paired pay_muxed/open_session context is blocked.",
        usdValue: Number(usdValue.toFixed(4)),
      });
      return;
    }

    if (!merchantApproved) {
      res.json({
        allowed: false,
        code: "TreasuryError::UnapprovedMerchant (#9)",
        tier: "Tier 2: Bounded AI Agent (Ed25519)",
        reason: "Destination or CAP-84 W... sub-account merchant is not on the allowlist.",
        usdValue: Number(usdValue.toFixed(4)),
      });
      return;
    }

    if (circuitBreakerOpen) {
      res.json({
        allowed: false,
        code: "TreasuryError::OracleValuationFailed (#13)",
        tier: "Tier 2: Bounded AI Agent (Ed25519)",
        reason: "OrbitPriceGuard circuit breaker is open; USD valuation aborted safely.",
        usdValue: Number(usdValue.toFixed(4)),
      });
      return;
    }

    if (usdValue > Number(perTxCapUsd)) {
      res.json({
        allowed: false,
        code: "TreasuryError::PerTxUsdLimitExceeded (#11)",
        tier: "Tier 2: Bounded AI Agent (Ed25519)",
        reason: `Transaction USD value ($${usdValue.toFixed(2)}) exceeds per-tx cap ($${Number(perTxCapUsd).toFixed(2)}).`,
        usdValue: Number(usdValue.toFixed(4)),
      });
      return;
    }

    if (Number(dailySpentUsd) + usdValue > Number(dailyCapUsd)) {
      res.json({
        allowed: false,
        code: "TreasuryError::DailyUsdLimitExceeded (#12)",
        tier: "Tier 2: Bounded AI Agent (Ed25519)",
        reason: `Cumulative daily spend ($${(Number(dailySpentUsd) + usdValue).toFixed(2)}) exceeds daily cap ($${Number(dailyCapUsd).toFixed(2)}).`,
        usdValue: Number(usdValue.toFixed(4)),
      });
      return;
    }

    res.json({
      allowed: true,
      code: "OK",
      tier: "Tier 2: Bounded AI Agent (Ed25519)",
      reason: `Authorized $${usdValue.toFixed(2)} USD spend to allowlisted CAP-84 W... destination within rolling budget.`,
      usdValue: Number(usdValue.toFixed(4)),
    });
  });

  app.post("/api/mpp/session/init", (req: Request, res: Response) => {
    const {
      subaccountId = "402001",
      depositStroops = "25000000",
      commitmentPublicKeyG,
    } = (req.body ?? {}) as {
      subaccountId?: string;
      depositStroops?: string;
      commitmentPublicKeyG?: string;
    };

    const channelId = (nextChannelNum++).toString();
    const sub = BigInt(subaccountId);
    const deposit = BigInt(depositStroops);
    const kp = commitmentPublicKeyG ? undefined : Keypair.random();
    const pubG = commitmentPublicKeyG ?? kp!.publicKey();
    const destinationW = encodeMuxedContractW(activeClearinghouseId, sub);

    const record: MppSessionRecord = {
      channelId,
      clearinghouseId: activeClearinghouseId,
      subaccountId: sub.toString(),
      destinationW,
      commitmentPublicKeyG: pubG,
      commitmentKeypair: kp,
      depositStroops: deposit,
      highestCumulativeStroops: 0n,
      latestSignatureHex: null,
      callsServed: 0,
      createdAt: new Date().toISOString(),
    };
    sessions.set(channelId, record);

    res.json({
      channelId,
      clearinghouseId: activeClearinghouseId,
      subaccountId: sub.toString(),
      destinationW,
      commitmentPublicKeyG: pubG,
      depositStroops: deposit.toString(),
      pricePerCallStroops: PRICE_PER_CALL_STROOPS.toString(),
    });
  });

  app.post("/api/mpp/intelligence", (req: Request, res: Response) => {
    const headerParsed = parsePaymentAuthHeader(req.header("authorization"));
    const body = (req.body ?? {}) as {
      channelId?: string;
      cumulativeStroops?: string;
      signatureHex?: string;
      query?: string;
    };

    const channelId = headerParsed.channelId ?? body.channelId;
    const cumulativeStr = headerParsed.cumulativeStroops ?? body.cumulativeStroops;
    const signatureHex = headerParsed.signatureHex ?? body.signatureHex;

    if (!channelId || !sessions.has(channelId)) {
      res
        .status(402)
        .set(
          "WWW-Authenticate",
          `Payment method="stellar-mpp-session", network="stellar:testnet", clearinghouse="${activeClearinghouseId}", destinationW="${defaultWAddress}", pricePerCallStroops="${PRICE_PER_CALL_STROOPS}"`,
        )
        .json({
          error: "Payment Required",
          protocol: "MPP",
          challenge: {
            method: "stellar-mpp-session",
            network: "stellar:testnet",
            clearinghouse: activeClearinghouseId,
            destinationW: defaultWAddress,
            pricePerCallStroops: PRICE_PER_CALL_STROOPS.toString(),
          },
        });
      return;
    }

    const session = sessions.get(channelId)!;
    const minRequired = session.highestCumulativeStroops + PRICE_PER_CALL_STROOPS;

    if (!cumulativeStr || !signatureHex) {
      res
        .status(402)
        .set(
          "WWW-Authenticate",
          `Payment method="stellar-mpp-session", network="stellar:testnet", channelId="${channelId}", clearinghouse="${session.clearinghouseId}", destinationW="${session.destinationW}", minCumulativeStroops="${minRequired}", commitmentKey="${session.commitmentPublicKeyG}"`,
        )
        .json({
          error: "Payment Required",
          protocol: "MPP",
          challenge: {
            channelId,
            clearinghouse: session.clearinghouseId,
            destinationW: session.destinationW,
            minCumulativeStroops: minRequired.toString(),
            pricePerCallStroops: PRICE_PER_CALL_STROOPS.toString(),
          },
        });
      return;
    }

    const cumulative = BigInt(cumulativeStr);
    if (cumulative < minRequired) {
      res.status(402).json({
        error: "Insufficient or non-monotonic cumulative commitment",
        minCumulativeStroops: minRequired.toString(),
        receivedStroops: cumulative.toString(),
      });
      return;
    }
    if (cumulative > session.depositStroops) {
      res.status(402).json({
        error: "Cumulative commitment exceeds channel escrow deposit",
        depositStroops: session.depositStroops.toString(),
      });
      return;
    }

    let sigBytes: Uint8Array;
    try {
      sigBytes = fromHex(signatureHex);
    } catch {
      res.status(402).json({ error: "Malformed signatureHex" });
      return;
    }

    const ok = verifyMppCommitment(
      session.clearinghouseId,
      BigInt(channelId),
      cumulative,
      session.commitmentPublicKeyG,
      sigBytes,
    );
    if (!ok) {
      res.status(402).json({
        error: "Invalid Ed25519 ORBIT_MPP_V1 commitment signature",
      });
      return;
    }

    session.highestCumulativeStroops = cumulative;
    session.latestSignatureHex = signatureHex;
    session.callsServed += 1;

    res.json({
      status: "SETTLED_OFFCHAIN",
      callNumber: session.callsServed,
      channelId,
      destinationW: session.destinationW,
      cumulativeStroops: cumulative.toString(),
      remainingEscrowStroops: (session.depositStroops - cumulative).toString(),
      intelligence: {
        query: body.query ?? "Stellar RWA & DeFi Treasury Risk Feed",
        xlmMedianUsd: 0.42,
        rwaTvlStatus: "Healthy ($5.0B+ tokenized treasuries active)",
        recommendedMaxAgentSpendBps: 250,
        generatedAt: new Date().toISOString(),
      },
    });
  });

  app.post("/api/mpp/simulate-burst", (req: Request, res: Response) => {
    const calls = Math.min(Math.max(Number((req.body ?? {}).calls ?? 8), 1), 25);
    const subaccountId = BigInt((req.body ?? {}).subaccountId ?? "402001");
    const channelId = nextChannelNum++;
    const depositStroops = PRICE_PER_CALL_STROOPS * BigInt(calls + 4);
    const kp = Keypair.random();
    const destinationW = encodeMuxedContractW(activeClearinghouseId, subaccountId);

    const record: MppSessionRecord = {
      channelId: channelId.toString(),
      clearinghouseId: activeClearinghouseId,
      subaccountId: subaccountId.toString(),
      destinationW,
      commitmentPublicKeyG: kp.publicKey(),
      commitmentKeypair: kp,
      depositStroops,
      highestCumulativeStroops: 0n,
      latestSignatureHex: null,
      callsServed: 0,
      createdAt: new Date().toISOString(),
    };
    sessions.set(record.channelId, record);

    const trace: Array<Record<string, unknown>> = [
      {
        step: 0,
        httpStatus: 402,
        phase: "Challenge",
        detail: `HTTP 402 Payment Required -> WWW-Authenticate: Payment channelId="${record.channelId}", destinationW="${destinationW}"`,
        cumulativeStroops: "0",
      },
    ];

    for (let i = 1; i <= calls; i++) {
      const cumulative = PRICE_PER_CALL_STROOPS * BigInt(i);
      const { payload, signature } = signMppCommitment(
        activeClearinghouseId,
        channelId,
        cumulative,
        kp,
      );
      const verified = verifyMppCommitment(
        activeClearinghouseId,
        channelId,
        cumulative,
        kp.publicKey(),
        signature,
      );
      if (!verified || payload.length !== 76) {
        throw new Error("Internal MPP commitment self-check failed");
      }
      record.highestCumulativeStroops = cumulative;
      record.latestSignatureHex = toHex(signature);
      record.callsServed = i;

      trace.push({
        step: i,
        httpStatus: 200,
        phase: "Off-Chain Commitment",
        detail: `Signed 76B ORBIT_MPP_V1 payload -> settled off-chain in 0 on-chain txs`,
        cumulativeStroops: cumulative.toString(),
        signaturePreview: toHex(signature.slice(0, 16)) + "...",
      });
    }

    const totalUsed = record.highestCumulativeStroops;
    const refundable = depositStroops - totalUsed;
    const finalPayload = buildMppCommitmentPayload(activeClearinghouseId, channelId, totalUsed);

    res.json({
      channelId: record.channelId,
      clearinghouseId: activeClearinghouseId,
      destinationW,
      commitmentPublicKeyG: kp.publicKey(),
      depositStroops: depositStroops.toString(),
      totalUsedStroops: totalUsed.toString(),
      refundOnCloseStroops: refundable.toString(),
      callsServed: calls,
      onChainTxsSaved: calls,
      finalCommitmentPayloadHex: toHex(finalPayload),
      finalCommitmentSigHex: record.latestSignatureHex,
      trace,
    });
  });

  if (fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR));
    app.get("/{*splat}", (req: Request, res: Response, next) => {
      if (req.path.startsWith("/api/") || req.path === "/openapi.json") {
        next();
        return;
      }
      res.sendFile(path.join(DIST_DIR, "index.html"));
    });
  }

  return app;
}

const isEntrypoint =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  const port = Number(process.env.PORT ?? 4173);
  const app = createOrbitApp();
  app.listen(port, () => {
    console.log(`OrbitGuard Protocol 30 Console & MPP 402 API listening on http://localhost:${port}`);
    console.log(`OpenAPI 3.1 MPP Discovery: http://localhost:${port}/openapi.json`);
  });
}
