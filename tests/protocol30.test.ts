import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Address, Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  ED25519_SIZES,
  ML_DSA_65_SIZES,
  buildAgentSessionScVal,
  buildMppCommitmentPayload,
  buildPqGuardianScVal,
  decodeMuxedContractW,
  encodeMuxedContractW,
  evaluatePriceGuardOffchain,
  flipBit,
  generateMlDsa65Keypair,
  signMlDsa65,
  signMppCommitment,
  toHex,
  verifyMlDsa65,
  verifyMppCommitment,
} from "../src/sdk/protocol30.js";
import { createOrbitApp } from "../src/server/index.js";

describe("OrbitGuard Protocol 30 Cryptographic & Wire Primitives", () => {
  it("generates, signs, verifies ML-DSA-65 (FIPS 204) and rejects 1-bit forgery & wrong context", () => {
    const seed = new Uint8Array(32).fill(7);
    const kp = generateMlDsa65Keypair(seed);
    expect(kp.publicKey.length).toBe(ML_DSA_65_SIZES.publicKey); // 1952 bytes
    expect(kp.secretKey.length).toBe(ML_DSA_65_SIZES.secretKey); // 4032 bytes

    const payload = new Uint8Array(32).fill(0xab);
    const sig = signMlDsa65(payload, kp.secretKey);
    expect(sig.length).toBe(ML_DSA_65_SIZES.signature); // 3309 bytes
    expect(verifyMlDsa65(sig, payload, kp.publicKey)).toBe(true);

    const forged = flipBit(sig, 100);
    expect(verifyMlDsa65(forged, payload, kp.publicKey)).toBe(false);

    const wrongContext = new TextEncoder().encode("wrong-context");
    expect(verifyMlDsa65(sig, payload, kp.publicKey, wrongContext)).toBe(false);

    const scVal = buildPqGuardianScVal(sig);
    expect(scVal.type).toBe("scvVec");
  });

  it("encodes and decodes Protocol 30 CAP-84 W... muxed contract addresses across u64 bounds", () => {
    const contractId = StrKey.encodeContract(Buffer.alloc(32, 0x3a));
    for (const subId of [0n, 1n, 402001n, 9007199254740993n, 0xffffffffffffffffn]) {
      const wAddr = encodeMuxedContractW(contractId, subId);
      expect(wAddr.startsWith("W")).toBe(true);
      expect(StrKey.isValidMuxedContract(wAddr)).toBe(true);

      const decoded = decodeMuxedContractW(wAddr);
      expect(decoded.contractId).toBe(contractId);
      expect(decoded.subaccountId).toBe(subId);

      // Must parse cleanly into Soroban SC_ADDRESS_TYPE_MUXED_CONTRACT XDR
      const scAddress = Address.fromString(wAddr).toScAddress();
      expect(scAddress.type).toBe("scAddressTypeMuxedContract");
    }
  });

  it("builds deterministic 76-byte ORBIT_MPP_V1 commitment payloads and verifies Ed25519 signatures", () => {
    const clearinghouseId = StrKey.encodeContract(Buffer.alloc(32, 0x42));
    const channelId = 99n;
    const cumulative = 12_000_000n;
    const payload = buildMppCommitmentPayload(clearinghouseId, channelId, cumulative);

    expect(payload.length).toBe(76);
    expect(new TextDecoder().decode(payload.subarray(0, 12))).toBe("ORBIT_MPP_V1");

    const kp = Keypair.random();
    const { signature } = signMppCommitment(clearinghouseId, channelId, cumulative, kp);
    expect(signature.length).toBe(ED25519_SIZES.signature);
    expect(
      verifyMppCommitment(clearinghouseId, channelId, cumulative, kp.publicKey(), signature),
    ).toBe(true);
    expect(
      verifyMppCommitment(clearinghouseId, channelId, cumulative + 1n, kp.publicKey(), signature),
    ).toBe(false);

    const agentScVal = buildAgentSessionScVal(kp.rawPublicKey(), signature);
    expect(agentScVal.type).toBe("scvVec");
  });

  it("evaluates Multi-Oracle Median Price Guard & trips circuit breaker on flash-crash deviation", () => {
    const ok = evaluatePriceGuardOffchain({
      readings: [
        { sourceName: "Reflector", priceUsd: 0.42, ageSeconds: 10, enabled: true },
        { sourceName: "RedStone", priceUsd: 0.422, ageSeconds: 20, enabled: true },
        { sourceName: "Push", priceUsd: 0.418, ageSeconds: 5, enabled: true },
      ],
      maxStalenessSecs: 600,
      maxDeviationBps: 300,
      minQuorum: 2,
      circuitOpen: false,
    });
    expect(ok.status).toBe("OK");
    expect(ok.medianPriceUsd).toBeCloseTo(0.42, 6);

    const tripped = evaluatePriceGuardOffchain({
      readings: [
        { sourceName: "Reflector", priceUsd: 0.42, ageSeconds: 10, enabled: true },
        { sourceName: "RedStone", priceUsd: 0.422, ageSeconds: 20, enabled: true },
        { sourceName: "EvilPush", priceUsd: 0.25, ageSeconds: 5, enabled: true },
      ],
      maxStalenessSecs: 600,
      maxDeviationBps: 300,
      minQuorum: 2,
      circuitOpen: false,
    });
    expect(tripped.status).toBe("DEVIATION_TRIPPED");
  });
});

describe("OrbitGuard Express 5 MPP 402 & API Integration", () => {
  let server: Server;
  let baseUrl = "";

  beforeAll(async () => {
    const app = createOrbitApp();
    await new Promise<void>((resolve) => {
      server = createServer(app);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("serves OpenAPI 3.1 MPP discovery and enforces HTTP 402 -> cumulative Ed25519 settlement", async () => {
    const openapiRes = await fetch(`${baseUrl}/openapi.json`);
    expect(openapiRes.status).toBe(200);
    const openapi = (await openapiRes.json()) as {
      openapi: string;
      paths: Record<string, { post: { "x-payment-info": { protocol: string } } }>;
    };
    expect(openapi.openapi).toBe("3.1.0");
    expect(openapi.paths["/api/mpp/intelligence"].post["x-payment-info"].protocol).toBe("mpp");

    // 1. Unauthenticated request returns HTTP 402 Payment Required
    const unpaid = await fetch(`${baseUrl}/api/mpp/intelligence`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "XLM liquidity" }),
    });
    expect(unpaid.status).toBe(402);
    expect(unpaid.headers.get("www-authenticate")).toContain("Payment ");

    // 2. Initialize session with a client-owned Ed25519 commitment key
    const commitKp = Keypair.random();
    const initRes = await fetch(`${baseUrl}/api/mpp/session/init`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        subaccountId: "402001",
        depositStroops: "10000000",
        commitmentPublicKeyG: commitKp.publicKey(),
      }),
    });
    expect(initRes.status).toBe(200);
    const session = (await initRes.json()) as {
      channelId: string;
      clearinghouseId: string;
      destinationW: string;
      pricePerCallStroops: string;
    };
    expect(session.destinationW.startsWith("W")).toBe(true);

    // 3. Pay call #1 with cumulative 1_500_000 stroops
    const cum1 = BigInt(session.pricePerCallStroops);
    const sig1 = signMppCommitment(
      session.clearinghouseId,
      BigInt(session.channelId),
      cum1,
      commitKp,
    );
    const paid1 = await fetch(`${baseUrl}/api/mpp/intelligence`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Payment channelId="${session.channelId}", cumulativeStroops="${cum1}", signatureHex="${toHex(sig1.signature)}"`,
      },
      body: JSON.stringify({ query: "XLM liquidity" }),
    });
    expect(paid1.status).toBe(200);
    const paid1Json = (await paid1.json()) as { status: string; callNumber: number };
    expect(paid1Json.status).toBe("SETTLED_OFFCHAIN");
    expect(paid1Json.callNumber).toBe(1);

    // 4. Replaying the same cumulative signature is rejected with HTTP 402
    const replay = await fetch(`${baseUrl}/api/mpp/intelligence`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Payment channelId="${session.channelId}", cumulativeStroops="${cum1}", signatureHex="${toHex(sig1.signature)}"`,
      },
      body: JSON.stringify({ query: "replay" }),
    });
    expect(replay.status).toBe(402);

    // 5. Burst simulator works end-to-end
    const burst = await fetch(`${baseUrl}/api/mpp/simulate-burst`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ calls: 8 }),
    });
    expect(burst.status).toBe(200);
    const burstJson = (await burst.json()) as { callsServed: number; trace: unknown[] };
    expect(burstJson.callsServed).toBe(8);
    expect(burstJson.trace.length).toBe(9);
  });

  it("verifies PQ crypto, guard, and status endpoints cleanly", async () => {
    const pqOk = await fetch(`${baseUrl}/api/crypto/pq-verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tamperBit: false }),
    });
    expect(((await pqOk.json()) as { verified: boolean }).verified).toBe(true);

    const pqTamper = await fetch(`${baseUrl}/api/crypto/pq-verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tamperBit: true }),
    });
    expect(((await pqTamper.json()) as { verified: boolean }).verified).toBe(false);

    const statusRes = await fetch(`${baseUrl}/api/status?offline=1`);
    expect(statusRes.status).toBe(200);
  });

  it("verifies checked-in WASM binaries are < 128 KB and match deployments/testnet.json SHA-256 checksums", () => {
    const manifestPath = path.resolve(process.cwd(), "deployments", "testnet.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      wasmChecksums: Record<string, { bytes: number; sha256: string }>;
    };

    const artifacts = [
      { key: "orbit_price_guard", file: "orbit_price_guard.wasm" },
      { key: "orbit_pq_treasury", file: "orbit_pq_treasury.wasm" },
      { key: "orbit_clearinghouse", file: "orbit_clearinghouse.wasm" },
    ];

    for (const art of artifacts) {
      const buf = fs.readFileSync(path.resolve(process.cwd(), "public", "wasm", art.file));
      expect(buf.length).toBeLessThanOrEqual(131_072);
      const digest = crypto.createHash("sha256").update(buf).digest("hex");
      expect(digest).toBe(manifest.wasmChecksums[art.key].sha256);
    }
  });

  it("enforces all OrbitPqTreasury __check_auth policy tiers and adversarial blocks via /api/treasury/simulate-policy", async () => {
    const postSim = async (body: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/api/treasury/simulate-policy`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { allowed: boolean; code: string };
    };

    expect((await postSim({ signerTier: "pq_guardian", action: "admin_unfreeze" })).allowed).toBe(true);
    expect(
      (
        await postSim({
          signerTier: "agent",
          action: "pay_muxed",
          amountTokens: 15,
          tokenPriceUsd: 0.42,
          dailySpentUsd: 12,
          perTxCapUsd: 20,
          dailyCapUsd: 50,
          merchantApproved: true,
        })
      ).allowed,
    ).toBe(true);

    expect((await postSim({ signerTier: "agent", action: "approve" })).code).toBe(
      "TreasuryError::DisallowedFunction (#7)",
    );
    expect((await postSim({ signerTier: "agent", action: "admin_unfreeze" })).code).toBe(
      "TreasuryError::PqRequiredForAdmin (#3)",
    );
    expect((await postSim({ signerTier: "agent", treasuryFrozen: true })).code).toBe(
      "TreasuryError::TreasuryFrozen (#2)",
    );
    expect(
      (
        await postSim({
          signerTier: "agent",
          action: "pay_muxed",
          amountTokens: 70,
          tokenPriceUsd: 0.42,
          perTxCapUsd: 20,
        })
      ).code,
    ).toBe("TreasuryError::PerTxUsdLimitExceeded (#11)");
    expect(
      (
        await postSim({
          signerTier: "agent",
          action: "pay_muxed",
          amountTokens: 30,
          tokenPriceUsd: 0.42,
          dailySpentUsd: 45,
          perTxCapUsd: 20,
          dailyCapUsd: 50,
        })
      ).code,
    ).toBe("TreasuryError::DailyUsdLimitExceeded (#12)");
  });

  it("encodes, decodes, and rejects malformed CAP-84 W-addresses via /api/crypto/muxed", async () => {
    const encRes = await fetch(`${baseUrl}/api/crypto/muxed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subaccountId: "402001" }),
    });
    expect(encRes.status).toBe(200);
    const encJson = (await encRes.json()) as { mode: string; wAddress: string };
    expect(encJson.mode).toBe("encode");
    expect(encJson.wAddress.startsWith("W")).toBe(true);

    const decRes = await fetch(`${baseUrl}/api/crypto/muxed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wAddress: encJson.wAddress }),
    });
    expect(decRes.status).toBe(200);
    const decJson = (await decRes.json()) as { mode: string; subaccountId: string };
    expect(decJson.mode).toBe("decode");
    expect(decJson.subaccountId).toBe("402001");

    const badRes = await fetch(`${baseUrl}/api/crypto/muxed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wAddress: "BAD_ADDRESS" }),
    });
    expect(badRes.status).toBe(400);
    const badJson = (await badRes.json()) as { error?: string };
    expect(badJson.error).toBeTruthy();
  });
});
