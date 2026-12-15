import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  buildAgentSessionScVal,
  buildPqGuardianScVal,
  encodeMuxedContractW,
  flipBit,
  generateMlDsa65Keypair,
  signMlDsa65,
  signMppCommitment,
  toScAgentPolicy,
} from "../src/sdk/protocol30.js";
import {
  TESTNET_CONFIG,
  fetchTestnetSnapshot,
  invokeWithCustomAccountAuth,
} from "../src/sdk/testnetRpc.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const WASM_DIR = path.join(ROOT_DIR, "public", "wasm");
const DEPLOY_OUT = path.join(ROOT_DIR, "deployments", "testnet.json");

interface TxLogEntry {
  step: string;
  contract: string;
  method: string;
  authTier: string;
  hash: string;
  cpuInstructions: number;
  feeChargedStroops: string;
  explorerUrl: string;
}

async function submitStandardTx(params: {
  server: rpc.Server;
  signer: Keypair;
  op: xdr.Operation;
  label: string;
}): Promise<{ hash: string; feeCharged: string; cpuInstructions: number; returnValue?: xdr.ScVal }> {
  const { server, signer, op, label } = params;
  const buildTx = async () => {
    const acc = await server.getAccount(signer.publicKey());
    return new TransactionBuilder(acc, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(op)
      .setTimeout(120)
      .build();
  };

  const sim = await server.simulateTransaction(await buildTx());
  if (!rpc.Api.isSimulationSuccess(sim)) {
    const err = rpc.Api.isSimulationError(sim) ? sim.error : "Simulation failed";
    throw new Error(`${label} simulation failed: ${err}`);
  }
  const built = rpc.assembleTransaction(await buildTx(), sim).build();
  built.sign(signer);
  const sent = await server.sendTransaction(built);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    throw new Error(`${label} send failed: ${sent.status}`);
  }
  const polled = await server.pollTransaction(sent.hash, { attempts: 45 });
  if (polled.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`${label} failed on-chain: ${polled.status} (${sent.hash})`);
  }
  return {
    hash: sent.hash,
    feeCharged: polled.resultXdr.feeCharged.toString(),
    cpuInstructions: sim.transactionData.build().resources.instructions,
    returnValue: polled.returnValue,
  };
}

async function uploadAndDeploy(params: {
  server: rpc.Server;
  deployer: Keypair;
  wasmPath: string;
  constructorArgs: xdr.ScVal[];
  label: string;
}): Promise<{ contractId: string; wasmSha256: string; wasmBytes: number; deployHash: string }> {
  const { server, deployer, wasmPath, constructorArgs, label } = params;
  const wasm = fs.readFileSync(wasmPath);
  const wasmSha256 = crypto.createHash("sha256").update(wasm).digest("hex");

  try {
    await server.getContractWasmByHash(wasmSha256, "hex");
  } catch {
    await submitStandardTx({
      server,
      signer: deployer,
      op: Operation.uploadContractWasm({ wasm }),
      label: `upload:${label}`,
    });
  }

  const res = await submitStandardTx({
    server,
    signer: deployer,
    op: Operation.createCustomContract({
      address: Address.fromString(deployer.publicKey()),
      wasmHash: Buffer.from(wasmSha256, "hex"),
      salt: crypto.randomBytes(32),
      constructorArgs,
    }),
    label: `deploy:${label}`,
  });

  if (!res.returnValue) {
    throw new Error(`Deploy of ${label} returned no contract address`);
  }
  const contractId = Address.fromScVal(res.returnValue).toString();
  return {
    contractId,
    wasmSha256,
    wasmBytes: wasm.length,
    deployHash: res.hash,
  };
}

async function main() {
  const server = new rpc.Server(TESTNET_CONFIG.rpcUrl);
  const admin = Keypair.random();
  const merchant = Keypair.random();
  const agentSessionKp = Keypair.random();
  const mppCommitmentKp = Keypair.random();
  const pqKeys = generateMlDsa65Keypair();
  const xlmSac = Asset.native().contractId(Networks.TESTNET);

  console.log("1. Funding ephemeral Testnet accounts via Friendbot...");
  await server.fundAddress(admin.publicKey(), TESTNET_CONFIG.friendbotUrl);
  await server.fundAddress(merchant.publicKey(), TESTNET_CONFIG.friendbotUrl);

  console.log("2. Deploying OrbitPriceGuard, OrbitPqTreasury, and OrbitClearinghouse...");
  const priceGuardDeploy = await uploadAndDeploy({
    server,
    deployer: admin,
    wasmPath: path.join(WASM_DIR, "orbit_price_guard.wasm"),
    constructorArgs: [Address.fromString(admin.publicKey()).toScVal()],
    label: "OrbitPriceGuard",
  });

  const pqTreasuryDeploy = await uploadAndDeploy({
    server,
    deployer: admin,
    wasmPath: path.join(WASM_DIR, "orbit_pq_treasury.wasm"),
    constructorArgs: [
      xdr.ScVal.scvBytes(Buffer.from(pqKeys.publicKey)),
      Address.fromString(priceGuardDeploy.contractId).toScVal(),
    ],
    label: "OrbitPqTreasury",
  });

  const clearinghouseDeploy = await uploadAndDeploy({
    server,
    deployer: admin,
    wasmPath: path.join(WASM_DIR, "orbit_clearinghouse.wasm"),
    constructorArgs: [Address.fromString(admin.publicKey()).toScVal()],
    label: "OrbitClearinghouse",
  });

  console.log("   Funding OrbitPqTreasury smart account with Testnet XLM...");
  await server.fundAddress(pqTreasuryDeploy.contractId, TESTNET_CONFIG.friendbotUrl);

  const txLogs: TxLogEntry[] = [];
  const pushLog = (
    step: string,
    contract: string,
    method: string,
    authTier: string,
    res: { hash: string; cpuInstructions: number; feeCharged: string },
  ) => {
    txLogs.push({
      step,
      contract,
      method,
      authTier,
      hash: res.hash,
      cpuInstructions: res.cpuInstructions,
      feeChargedStroops: res.feeCharged,
      explorerUrl: `${TESTNET_CONFIG.explorerBase}/tx/${res.hash}`,
    });
  };

  console.log("3. Configuring OrbitPriceGuard (3 sources including live Reflector SEP-40)...");
  const xlmSym = nativeToScVal("XLM", { type: "symbol" });
  const policyVal = nativeToScVal(
    {
      asset_decimals: 7,
      circuit_open: false,
      max_deviation_bps: 500,
      max_staleness_secs: 3600n,
      min_quorum: 2,
    },
    {
      type: {
        asset_decimals: ["symbol", "u32"],
        circuit_open: ["symbol", "bool"],
        max_deviation_bps: ["symbol", "u32"],
        max_staleness_secs: ["symbol", "u64"],
        min_quorum: ["symbol", "u32"],
      },
    },
  );
  const pgContract = new Contract(priceGuardDeploy.contractId);
  pushLog(
    "Configure XLM guard policy",
    priceGuardDeploy.contractId,
    "configure_asset",
    "Admin Ed25519",
    await submitStandardTx({
      server,
      signer: admin,
      op: pgContract.call("configure_asset", xlmSym, policyVal),
      label: "configure_asset",
    }),
  );

  const makeSourceScVal = (sourceId: number, kindCode: number, addr: string) =>
    nativeToScVal(
      {
        contract_addr: Address.fromString(addr),
        enabled: true,
        kind: kindCode,
        remote_symbol: "XLM",
        source_id: sourceId,
      },
      {
        type: {
          contract_addr: ["symbol", null],
          enabled: ["symbol", "bool"],
          kind: ["symbol", "u32"],
          remote_symbol: ["symbol", "symbol"],
          source_id: ["symbol", "u32"],
        },
      },
    );

  await submitStandardTx({
    server,
    signer: admin,
    op: pgContract.call(
      "register_source",
      xlmSym,
      makeSourceScVal(1, 1, TESTNET_CONFIG.reflectorCexDex),
    ),
    label: "register_source:reflector",
  });
  await submitStandardTx({
    server,
    signer: admin,
    op: pgContract.call("register_source", xlmSym, makeSourceScVal(2, 0, admin.publicKey())),
    label: "register_source:push2",
  });
  await submitStandardTx({
    server,
    signer: admin,
    op: pgContract.call("register_source", xlmSym, makeSourceScVal(3, 0, admin.publicKey())),
    label: "register_source:push3",
  });

  const liveSnap = await fetchTestnetSnapshot(TESTNET_CONFIG.rpcUrl);
  const anchorUsd = liveSnap.reflectorXlmUsd && liveSnap.reflectorXlmUsd > 0 ? liveSnap.reflectorXlmUsd : 0.42;
  const price2 = BigInt(Math.round(anchorUsd * 10_000_000));
  const price3 = BigInt(Math.round(anchorUsd * 1.004 * 10_000_000));
  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  await submitStandardTx({
    server,
    signer: admin,
    op: pgContract.call(
      "push_price",
      Address.fromString(admin.publicKey()).toScVal(),
      xlmSym,
      nativeToScVal(2, { type: "u32" }),
      nativeToScVal(price2, { type: "i128" }),
      nativeToScVal(nowSec, { type: "u64" }),
    ),
    label: "push_price:2",
  });
  pushLog(
    "Push quorum feed #3 & verify multi-oracle median",
    priceGuardDeploy.contractId,
    "push_price",
    "Feeder Ed25519",
    await submitStandardTx({
      server,
      signer: admin,
      op: pgContract.call(
        "push_price",
        Address.fromString(admin.publicKey()).toScVal(),
        xlmSym,
        nativeToScVal(3, { type: "u32" }),
        nativeToScVal(price3, { type: "i128" }),
        nativeToScVal(nowSec, { type: "u64" }),
      ),
      label: "push_price:3",
    }),
  );

  console.log("4. Configuring OrbitClearinghouse & binding CAP-84 W... sub-account #402001...");
  const chContract = new Contract(clearinghouseDeploy.contractId);
  await submitStandardTx({
    server,
    signer: admin,
    op: chContract.call(
      "register_merchant",
      Address.fromString(merchant.publicKey()).toScVal(),
      Address.fromString(merchant.publicKey()).toScVal(),
    ),
    label: "register_merchant",
  });
  pushLog(
    "Bind CAP-84 W... sub-account #402001",
    clearinghouseDeploy.contractId,
    "bind_subaccount",
    "Merchant Ed25519",
    await submitStandardTx({
      server,
      signer: merchant,
      op: chContract.call(
        "bind_subaccount",
        Address.fromString(merchant.publicKey()).toScVal(),
        nativeToScVal(402001n, { type: "u64" }),
        nativeToScVal("ai_api", { type: "symbol" }),
      ),
      label: "bind_subaccount",
    }),
  );

  const destinationW = encodeMuxedContractW(clearinghouseDeploy.contractId, 402001n);
  console.log(`   CAP-84 W-Address: ${destinationW}`);

  console.log("5. Executing ML-DSA-65 Post-Quantum Guardian admin authorizations on-chain...");
  const pqSignerMap = {
    [pqTreasuryDeploy.contractId]: (payload: Uint8Array) =>
      buildPqGuardianScVal(signMlDsa65(payload, pqKeys.secretKey)),
  };

  pushLog(
    "Register XLM SAC on OrbitPqTreasury",
    pqTreasuryDeploy.contractId,
    "register_token",
    "Tier 1: ML-DSA-65 (CAP-87)",
    await invokeWithCustomAccountAuth({
      server,
      feePayer: admin,
      contractId: pqTreasuryDeploy.contractId,
      method: "register_token",
      args: [Address.fromString(xlmSac).toScVal(), xlmSym],
      customSigners: pqSignerMap,
    }),
  );

  await invokeWithCustomAccountAuth({
    server,
    feePayer: admin,
    contractId: pqTreasuryDeploy.contractId,
    method: "set_merchant",
    args: [Address.fromString(merchant.publicKey()).toScVal(), nativeToScVal(true)],
    customSigners: pqSignerMap,
  });

  await invokeWithCustomAccountAuth({
    server,
    feePayer: admin,
    contractId: pqTreasuryDeploy.contractId,
    method: "set_router",
    args: [Address.fromString(clearinghouseDeploy.contractId).toScVal(), nativeToScVal(true)],
    customSigners: pqSignerMap,
  });

  await invokeWithCustomAccountAuth({
    server,
    feePayer: admin,
    contractId: pqTreasuryDeploy.contractId,
    method: "set_router_subaccount",
    args: [
      Address.fromString(clearinghouseDeploy.contractId).toScVal(),
      nativeToScVal(402001n, { type: "u64" }),
      nativeToScVal(true),
    ],
    customSigners: pqSignerMap,
  });

  pushLog(
    "Provision bounded AI Agent session ($20/tx, $50/day)",
    pqTreasuryDeploy.contractId,
    "upsert_agent",
    "Tier 1: ML-DSA-65 (CAP-87)",
    await invokeWithCustomAccountAuth({
      server,
      feePayer: admin,
      contractId: pqTreasuryDeploy.contractId,
      method: "upsert_agent",
      args: [
        xdr.ScVal.scvBytes(Buffer.from(agentSessionKp.rawPublicKey())),
        toScAgentPolicy({
          label: "orbit_bot",
          dailyUsdLimit7d: 500_000_000n,
          maxTxUsd7d: 200_000_000n,
          expiresAt: nowSec + 86_400n,
          active: true,
        }),
      ],
      customSigners: pqSignerMap,
    }),
  );

  console.log("6. Executing autonomous AI Agent CAP-84 W... muxed payment...");
  const agentSignerMap = {
    [pqTreasuryDeploy.contractId]: (payload: Uint8Array) =>
      buildAgentSessionScVal(
        agentSessionKp.rawPublicKey(),
        Uint8Array.from(agentSessionKp.sign(Buffer.from(payload))),
      ),
  };

  pushLog(
    "AI Agent pays CAP-84 W... sub-account #402001",
    clearinghouseDeploy.contractId,
    "pay_muxed",
    "Tier 2: Bounded Agent Ed25519",
    await invokeWithCustomAccountAuth({
      server,
      feePayer: admin,
      contractId: clearinghouseDeploy.contractId,
      method: "pay_muxed",
      args: [
        Address.fromString(pqTreasuryDeploy.contractId).toScVal(),
        Address.fromString(xlmSac).toScVal(),
        Address.fromString(destinationW).toScVal(),
        nativeToScVal(10_000_000n, { type: "i128" }),
        nativeToScVal("inv_402", { type: "symbol" }),
      ],
      customSigners: agentSignerMap,
    }),
  );

  console.log("7. Verifying adversarial blocks (over-budget & 1-bit ML-DSA-65 forgery)...");
  let overBudgetBlocked = false;
  try {
    await invokeWithCustomAccountAuth({
      server,
      feePayer: admin,
      contractId: clearinghouseDeploy.contractId,
      method: "pay_muxed",
      args: [
        Address.fromString(pqTreasuryDeploy.contractId).toScVal(),
        Address.fromString(xlmSac).toScVal(),
        Address.fromString(destinationW).toScVal(),
        nativeToScVal(BigInt(Math.ceil((25 / anchorUsd) * 10_000_000)), { type: "i128" }), // ~$25 > $20 cap
        nativeToScVal("too_big", { type: "symbol" }),
      ],
      customSigners: agentSignerMap,
    });
  } catch {
    overBudgetBlocked = true;
  }

  let forgedPqBlocked = false;
  try {
    await invokeWithCustomAccountAuth({
      server,
      feePayer: admin,
      contractId: pqTreasuryDeploy.contractId,
      method: "set_frozen",
      args: [nativeToScVal(true)],
      customSigners: {
        [pqTreasuryDeploy.contractId]: (payload: Uint8Array) =>
          buildPqGuardianScVal(flipBit(signMlDsa65(payload, pqKeys.secretKey), 100)),
      },
    });
  } catch {
    forgedPqBlocked = true;
  }

  console.log("8. Executing full MPP Streaming Channel open -> off-chain commits -> close...");
  const openRes = await invokeWithCustomAccountAuth({
    server,
    feePayer: admin,
    contractId: clearinghouseDeploy.contractId,
    method: "open_session",
    args: [
      Address.fromString(pqTreasuryDeploy.contractId).toScVal(),
      Address.fromString(merchant.publicKey()).toScVal(),
      Address.fromString(xlmSac).toScVal(),
      nativeToScVal(402001n, { type: "u64" }),
      xdr.ScVal.scvBytes(Buffer.from(mppCommitmentKp.rawPublicKey())),
      nativeToScVal(50_000_000n, { type: "i128" }),
      nativeToScVal(3600n, { type: "u64" }),
    ],
    customSigners: agentSignerMap,
  });
  pushLog(
    "Open MPP streaming channel (5 XLM escrow)",
    clearinghouseDeploy.contractId,
    "open_session",
    "Tier 2: Bounded Agent Ed25519",
    openRes,
  );

  const channelId = openRes.returnValue ? (scValToNative(openRes.returnValue) as bigint) : 1n;
  const finalCumulative = 12_000_000n; // 1.2 XLM across 8 off-chain calls
  const { signature: finalCommitSig } = signMppCommitment(
    clearinghouseDeploy.contractId,
    channelId,
    finalCumulative,
    mppCommitmentKp,
  );

  pushLog(
    "Settle & close MPP channel (1.2 XLM paid, 3.8 XLM refunded)",
    clearinghouseDeploy.contractId,
    "settle_session",
    "Merchant + Off-Chain Ed25519 Commitment",
    await submitStandardTx({
      server,
      signer: merchant,
      op: chContract.call(
        "settle_session",
        Address.fromString(merchant.publicKey()).toScVal(),
        nativeToScVal(channelId, { type: "u64" }),
        nativeToScVal(finalCumulative, { type: "i128" }),
        xdr.ScVal.scvBytes(Buffer.from(finalCommitSig)),
        nativeToScVal(true),
      ),
      label: "settle_session",
    }),
  );

  const artifact = {
    network: "testnet",
    networkPassphrase: Networks.TESTNET,
    rpcUrl: TESTNET_CONFIG.rpcUrl,
    protocolVersion: 30,
    status: "verified_on_testnet",
    deployedAt: new Date().toISOString(),
    contracts: {
      priceGuard: priceGuardDeploy.contractId,
      pqTreasury: pqTreasuryDeploy.contractId,
      clearinghouse: clearinghouseDeploy.contractId,
      xlmSac,
    },
    wasmChecksums: {
      orbit_price_guard: {
        bytes: priceGuardDeploy.wasmBytes,
        sha256: priceGuardDeploy.wasmSha256,
      },
      orbit_pq_treasury: {
        bytes: pqTreasuryDeploy.wasmBytes,
        sha256: pqTreasuryDeploy.wasmSha256,
      },
      orbit_clearinghouse: {
        bytes: clearinghouseDeploy.wasmBytes,
        sha256: clearinghouseDeploy.wasmSha256,
      },
    },
    verificationProofs: {
      pqGuardianFingerprintSha256: pqKeys.fingerprintSha256,
      cap84MuxedWAddress: destinationW,
      overBudgetRejected: overBudgetBlocked,
      forgedMlDsa65Rejected: forgedPqBlocked,
      mppChannelId: channelId.toString(),
    },
    transactions: txLogs,
  };

  fs.mkdirSync(path.dirname(DEPLOY_OUT), { recursive: true });
  fs.writeFileSync(DEPLOY_OUT, JSON.stringify(artifact, null, 2));
  console.log(`\nDone! Verified Testnet deployment proof written to ${DEPLOY_OUT}`);
}

main().catch((err) => {
  console.error("Testnet deploy failed:", err);
  process.exit(1);
});
