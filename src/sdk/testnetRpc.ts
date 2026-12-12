import {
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
    const account = new (await import("@stellar/stellar-sdk")).Account(dummySource, "0");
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
