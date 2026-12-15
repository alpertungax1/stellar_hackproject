import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

export const TESTNET_CONFIG = {
  rpcUrl: process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  passphrase: Networks.TESTNET,
  explorerBase: "https://stellar.expert/explorer/testnet",
  xlmSac: Asset.native().contractId(Networks.TESTNET),
  reflectorCexDex: "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63",
  redStoneMultiFeed: "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3",
  redStoneBtcFeed: "CA4ANRUJLWRNEY6JT46LP2O7YM2R7HJWYWWIQUPW3WQEYXTV7GHIPC3L",
  chainlinkProxy: "CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4",
} as const;

export interface LiveNetworkSnapshot {
  connected: boolean;
  rpcUrl: string;
  latestLedger: number | null;
  protocolVersion: number | null;
  reflectorXlmUsd: number | null;
  reflectorBtcUsd: number | null;
  fetchedAt: string;
  error?: string;
}

export async function fetchTestnetSnapshot(
  rpcUrl: string = TESTNET_CONFIG.rpcUrl,
): Promise<LiveNetworkSnapshot> {
  const server = new rpc.Server(rpcUrl);
  try {
    const [latest, versionInfo] = await Promise.all([
      server.getLatestLedger(),
      server.getVersionInfo(),
    ]);

    const [reflectorXlmUsd, reflectorBtcUsd] = await Promise.all([
      readReflectorPrice(server, "XLM"),
      readReflectorPrice(server, "BTC"),
    ]);

    return {
      connected: true,
      rpcUrl,
      latestLedger: latest.sequence,
      protocolVersion: versionInfo.protocolVersion,
      reflectorXlmUsd,
      reflectorBtcUsd,
      fetchedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      connected: false,
      rpcUrl,
      latestLedger: null,
      protocolVersion: null,
      reflectorXlmUsd: null,
      reflectorBtcUsd: null,
      fetchedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function readReflectorPrice(server: rpc.Server, symbol: string): Promise<number | null> {
  try {
    const dummySource = Keypair.random().publicKey();
    const account = new Account(dummySource, "0");
    const oracle = new Contract(TESTNET_CONFIG.reflectorCexDex);
    const assetVal = xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol("Other"),
      nativeToScVal(symbol, { type: "symbol" }),
    ]);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: TESTNET_CONFIG.passphrase,
    })
      .addOperation(oracle.call("lastprice", assetVal))
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      return null;
    }
    const native = scValToNative(sim.result.retval) as { price?: bigint } | null;
    if (!native || typeof native.price !== "bigint") {
      return null;
    }
    return Number(native.price) / 1e14;
  } catch {
    return null;
  }
}

export interface DeployedOnChainState {
  fetchedAt: string;
  treasury: {
    contractId: string;
    frozen: boolean;
    txCount: number;
    totalAgentSettledUsd: number;
    pqKeyFingerprintHex: string;
    priceGuard: string;
  } | null;
  clearinghouse: {
    contractId: string;
    receiptCount: number;
    channelCount: number;
    totalSettledXlm: number;
    subaccount402001: {
      label: string;
      merchant: string;
      balanceXlm: number;
    } | null;
  } | null;
  priceGuard: {
    contractId: string;
    asset: string;
    assetDecimals: number;
    circuitOpen: boolean;
    maxDeviationBps: number;
    maxStalenessSecs: number;
    minQuorum: number;
  } | null;
}

async function simulateReadOnly<T>(
  server: rpc.Server,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
): Promise<T | null> {
  try {
    const account = new Account(Keypair.random().publicKey(), "0");
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: TESTNET_CONFIG.passphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
      return null;
    }
    return scValToNative(sim.result.retval) as T;
  } catch {
    return null;
  }
}

export async function fetchDeployedOnChainState(
  contracts: {
    priceGuard?: string | null;
    pqTreasury?: string | null;
    clearinghouse?: string | null;
    xlmSac?: string | null;
  },
  rpcUrl: string = TESTNET_CONFIG.rpcUrl,
): Promise<DeployedOnChainState | null> {
  if (!contracts.pqTreasury && !contracts.clearinghouse && !contracts.priceGuard) {
    return null;
  }
  const server = new rpc.Server(rpcUrl);
  try {
    const [summary, stats, subBinding, policy] = await Promise.all([
      contracts.pqTreasury
        ? simulateReadOnly<{
            frozen: boolean;
            tx_count: bigint;
            total_agent_settled_usd_7d: bigint;
            pq_key_fingerprint: Uint8Array;
            price_guard: string;
          }>(server, contracts.pqTreasury, "get_summary")
        : Promise.resolve(null),
      contracts.clearinghouse
        ? simulateReadOnly<{
            receipt_count: bigint;
            channel_count: bigint;
            total_settled_units: bigint;
          }>(server, contracts.clearinghouse, "get_stats")
        : Promise.resolve(null),
      contracts.clearinghouse
        ? simulateReadOnly<{
            label: string;
            merchant: string;
          }>(server, contracts.clearinghouse, "get_subaccount_binding", [
            nativeToScVal(402001n, { type: "u64" }),
          ])
        : Promise.resolve(null),
      contracts.priceGuard
        ? simulateReadOnly<{
            asset_decimals: number;
            circuit_open: boolean;
            max_deviation_bps: number;
            max_staleness_secs: bigint;
            min_quorum: number;
          }>(server, contracts.priceGuard, "get_policy", [
            nativeToScVal("XLM", { type: "symbol" }),
          ])
        : Promise.resolve(null),
    ]);

    let subBalance: bigint | null = null;
    if (contracts.clearinghouse && subBinding?.merchant) {
      const sacId = contracts.xlmSac || TESTNET_CONFIG.xlmSac;
      subBalance = await simulateReadOnly<bigint>(
        server,
        contracts.clearinghouse,
        "get_subaccount_balance",
        [
          Address.fromString(subBinding.merchant).toScVal(),
          Address.fromString(sacId).toScVal(),
          nativeToScVal(402001n, { type: "u64" }),
        ],
      );
    }

    if (!summary && !stats && !policy) {
      return null;
    }

    return {
      fetchedAt: new Date().toISOString(),
      treasury:
        summary && contracts.pqTreasury
          ? {
              contractId: contracts.pqTreasury,
              frozen: Boolean(summary.frozen),
              txCount: Number(summary.tx_count),
              totalAgentSettledUsd: Number(summary.total_agent_settled_usd_7d) / 1e7,
              pqKeyFingerprintHex: Buffer.from(summary.pq_key_fingerprint).toString("hex"),
              priceGuard: summary.price_guard,
            }
          : null,
      clearinghouse:
        stats && contracts.clearinghouse
          ? {
              contractId: contracts.clearinghouse,
              receiptCount: Number(stats.receipt_count),
              channelCount: Number(stats.channel_count),
              totalSettledXlm: Number(stats.total_settled_units) / 1e7,
              subaccount402001: subBinding
                ? {
                    label: String(subBinding.label),
                    merchant: String(subBinding.merchant),
                    balanceXlm: typeof subBalance === "bigint" ? Number(subBalance) / 1e7 : 0,
                  }
                : null,
            }
          : null,
      priceGuard:
        policy && contracts.priceGuard
          ? {
              contractId: contracts.priceGuard,
              asset: "XLM",
              assetDecimals: Number(policy.asset_decimals),
              circuitOpen: Boolean(policy.circuit_open),
              maxDeviationBps: Number(policy.max_deviation_bps),
              maxStalenessSecs: Number(policy.max_staleness_secs),
              minQuorum: Number(policy.min_quorum),
            }
          : null,
    };
  } catch {
    return null;
  }
}

export async function invokeWithCustomAccountAuth(params: {
  server: rpc.Server;
  feePayer: Keypair;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  customSigners: Record<string, (payload32: Uint8Array) => xdr.ScVal>;
  edSigners?: Record<string, Keypair>;
  validLedgers?: number;
}): Promise<{
  hash: string;
  feeCharged: string;
  cpuInstructions: number;
  returnValue?: xdr.ScVal;
}> {
  const { server, feePayer, contractId, method, args, customSigners, edSigners = {} } = params;
  const contract = new Contract(contractId);
  const buildBase = async (auth?: xdr.SorobanAuthorizationEntry[]): Promise<Transaction> => {
    const source = await server.getAccount(feePayer.publicKey());
    const op = Operation.invokeContractFunction({
      contract: contract.contractId(),
      function: method,
      args,
      auth,
    });
    return new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: TESTNET_CONFIG.passphrase,
    })
      .addOperation(op)
      .setTimeout(120)
      .build();
  };

  const sim = await server.simulateTransaction(await buildBase());
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    const detail = rpc.Api.isSimulationError(sim) ? sim.error : "Simulation failed";
    throw new Error(`Simulation failed for ${method}: ${detail}`);
  }

  const latest = await server.getLatestLedger();
  const validUntil = latest.sequence + (params.validLedgers ?? 100);

  const signedAuth = await Promise.all(
    (sim.result.auth ?? []).map(async (entry) => {
      if (entry.credentials.type === "sorobanCredentialsSourceAccount") {
        return entry;
      }
      const addrStr = inspectAuthEntry(entry).address;
      if (!addrStr) {
        return entry;
      }

      if (customSigners[addrStr]) {
        const signerFn = customSigners[addrStr];
        return authorizeEntry(
          entry,
          async (_preimage, payload) => ({
            signatureScVal: signerFn(new Uint8Array(payload)),
          }),
          validUntil,
          TESTNET_CONFIG.passphrase,
        );
      }
      if (edSigners[addrStr]) {
        return authorizeEntry(
          entry,
          edSigners[addrStr],
          validUntil,
          TESTNET_CONFIG.passphrase,
        );
      }
      throw new Error(`Missing signer for auth address ${addrStr} in ${method}`);
    }),
  );

  const enforced = await server.simulateTransaction(
    await buildBase(signedAuth),
    undefined,
    "enforce",
  );
  if (!rpc.Api.isSimulationSuccess(enforced)) {
    const detail = rpc.Api.isSimulationError(enforced) ? enforced.error : "Enforce simulation failed";
    throw new Error(`Enforced simulation failed for ${method}: ${detail}`);
  }

  const tx = rpc.assembleTransaction(await buildBase(signedAuth), enforced).build();
  tx.sign(feePayer);

  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    throw new Error(`sendTransaction failed (${sent.status}) for ${method}`);
  }
  const polled = await server.pollTransaction(sent.hash, { attempts: 45 });
  if (polled.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction ${polled.status} (${sent.hash}) for ${method}`);
  }

  return {
    hash: sent.hash,
    feeCharged: polled.resultXdr.feeCharged.toString(),
    cpuInstructions: enforced.transactionData.build().resources.instructions,
    returnValue: polled.returnValue,
  };
}
