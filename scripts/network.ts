// Shared Preview plumbing for the scripts: the funding wallet, Midnight.js
// providers for the two issuers, and read-only indexer queries.
// Seeds come from the git-ignored .env and are never printed.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import { levelPrivateStateProvider } from '@midnightntwrk/midnight-js-level-private-state-provider';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { type FinalizedTransaction, ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
  type MidnightProviders,
} from '@midnightntwrk/midnight-js/types';
import {
  createKeystore,
  DustWallet,
  type FinalizedTx,
  InMemoryTransactionHistoryStorage,
  MidnightBech32m,
  mergeWalletEntries,
  ProtocolVersion,
  ShieldedWallet,
  Token,
  UnshieldedAddress,
  type UnshieldedKeystore,
  PublicKey as UnshieldedPublicKey,
  UnshieldedWallet,
  WalletEntrySchema,
  WalletFacade,
  WalletSeeds,
  WalletTransaction,
} from '@midnightntwrk/wallet-sdk';
import { Either } from 'effect';
import * as Rx from 'rxjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  // no .env: settings come from the shell
}

export const NETWORK = {
  networkId: 'preview',
  nodeWS: 'wss://rpc.preview.midnight.network',
  indexer: 'https://indexer.preview.midnight.network/api/v4/graphql',
  indexerWS: 'wss://indexer.preview.midnight.network/api/v4/graphql/ws',
  proofServer: process.env.PROOF_SERVER_URL ?? 'http://127.0.0.1:6300',
};

export const log = (message: string): void => {
  process.stderr.write(`  · ${message}\n`);
};

/**
 * Preview's indexer sometimes answers a read with "Internal Server Error" or
 * drops a websocket. Retry only those failures, and only on reads, so no
 * transaction is resubmitted. Every retry is logged.
 */
const TRANSIENT = ['Internal Server Error', 'indexer websocket error'];
const transient = (e: unknown): string | undefined => {
  for (let c = e as { message?: unknown; cause?: unknown } | undefined; c; c = c.cause as typeof c) {
    const found = TRANSIENT.find((t) => String(c?.message).includes(t));
    if (found) return found;
  }
};

const retrying = async <T>(what: string, read: () => Promise<T>, pending = read()): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await pending;
    } catch (e) {
      const reason = transient(e);
      if (attempt > 5 || !reason) throw e;
      log(`indexer: ${reason} on ${what}, retry ${attempt} of 5`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
      pending = read();
    }
  }
};

/** The Midnight.js indexer provider, with every promise-returning read retried as above. */
const withRetries = <T extends object>(provider: T): T =>
  new Proxy(provider, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result: unknown = value.apply(target, args);
        return result instanceof Promise ? retrying(String(key), () => value.apply(target, args), result) : result;
      };
    },
  });

const seedFrom = (name: string): Buffer => {
  const seed = process.env[name]?.trim();
  if (!seed || !/^[0-9a-fA-F]{64}$/.test(seed)) throw new Error(`${name} must be a 32-byte hex master seed`);
  return Buffer.from(seed, 'hex');
};

type Scheme = 'schnorr' | 'ecdsa';

/** Keystore for a seed in .env (account 0, index 0), signing with Schnorr or ECDSA. */
export const keystoreOf = (name: string, kind: Scheme = 'schnorr'): UnshieldedKeystore =>
  createKeystore({ kind, secret: WalletSeeds.fromMasterSeed(seedFrom(name)).unshielded }, NETWORK.networkId);

export const bech32 = (userAddressHex: string): string =>
  MidnightBech32m.encode(NETWORK.networkId, new UnshieldedAddress(Buffer.from(userAddressHex, 'hex'))).asString();

export interface WalletContext {
  wallet: WalletFacade;
  seeds: WalletSeeds;
  keystore: UnshieldedKeystore;
  forks: ProtocolVersion.ForkSchedule;
}

export const startWallet = async (seedName = 'WALLET_SEED', kind: Scheme = 'schnorr'): Promise<WalletContext> => {
  const configuration = WalletFacade.resolveConfiguration({
    networkId: NETWORK.networkId,
    costParameters: { feeBlocksMargin: 5 },
    relayURL: new URL(NETWORK.nodeWS),
    provers: { v9: { kind: 'server', url: new URL(NETWORK.proofServer) } },
    indexerClientConnection: { indexerHttpUrl: NETWORK.indexer, indexerWsUrl: NETWORK.indexerWS },
    txHistoryStorage: new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries),
  });
  const seeds = WalletSeeds.fromMasterSeed(seedFrom(seedName));
  const keystore = keystoreOf(seedName, kind);
  // The wallet's last synced state (coins, public keys and sync position; no secret keys), so a run
  // syncs only the blocks since the last one. Delete the file to sync from genesis, as after a network reset.
  const file = path.join(ROOT, 'scripts', '.state', NETWORK.networkId, 'wallets', `${keystore.getBech32Address().asString()}.json`);
  type Saved = { shielded: string; unshielded: string; dust: string };
  const init = (saved?: Saved) =>
    WalletFacade.init({
      configuration,
      shielded: (config) => (saved ? ShieldedWallet(config).restore(saved.shielded) : ShieldedWallet(config).startWithSeed(seeds.shielded)),
      unshielded: (config) =>
        saved
          ? UnshieldedWallet(config).restore(saved.unshielded)
          : UnshieldedWallet(config).startWithPublicKey(UnshieldedPublicKey.fromKeyStore(keystore)),
      dust: (config) => (saved ? DustWallet(config).restore(saved.dust) : DustWallet(config).startWithSeed(seeds.dust)),
    });
  let saved: Saved | undefined;
  let wallet: WalletFacade;
  try {
    saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
    wallet = await init(saved);
  } catch (e) {
    if (!existsSync(file)) throw e;
    log(`${path.basename(file)}: saved state unusable (${e}); syncing from genesis`);
    saved = undefined;
    wallet = await init();
  }
  await wallet.start(seeds);
  const started = Date.now();
  await wallet.waitForSyncedState();
  log(`${seedName} (${kind}) wallet synced in ${((Date.now() - started) / 1000).toFixed(0)} s${saved ? ' from its saved state' : ''}`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    `${file}.tmp`,
    JSON.stringify({
      shielded: await wallet.shielded.serializeState(),
      unshielded: await wallet.unshielded.serializeState(),
      dust: await wallet.dust.serializeState(),
    }),
  );
  renameSync(`${file}.tmp`, file);
  return { wallet, seeds, keystore, forks: configuration.forks };
};

/** Register the wallet's NIGHT for DUST generation, if needed, and wait for DUST. */
export const ensureDust = async ({ wallet, keystore }: WalletContext): Promise<void> => {
  const state = await wallet.waitForSyncedState();
  const unregistered = state.unshielded.availableCoins.filter(
    (c) => c.utxo.type === Token.night && !c.meta.registeredForDustGeneration,
  );
  if (unregistered.length > 0) {
    const { fee } = await wallet.estimateRegistration(unregistered);
    log(`registering ${unregistered.length} NIGHT UTXO(s) for DUST`);
    await wallet.waitForGeneratedDust(unregistered, fee);
    const recipe = await wallet.registerNightUtxosForDustGeneration(
      unregistered,
      keystore.getPublicKey(),
      keystore.signDataAsync,
    );
    log(`DUST registration: ${String(await wallet.submitTransaction(await wallet.finalizeRecipe(recipe)))}`);
  }
  await Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.filter((s) => s.isSynced && s.dust.balance(new Date()) > 0n),
      Rx.timeout({ first: 30 * 60_000, with: () => Rx.throwError(() => new Error('no DUST within 30 minutes')) }),
    ),
  );
};

/** Midnight.js providers for one compiled issuer in contracts/managed. */
export const makeProviders = <PCK extends string>(
  ctx: WalletContext,
  contract: string,
): MidnightProviders<PCK, string, undefined> => {
  const { wallet, seeds, keystore, forks } = ctx;
  const zswapKeys = ZswapSecretKeys.fromSeed(seeds.shielded);
  const unwrap = async (handle: FinalizedTx): Promise<FinalizedTransaction> => {
    const active = (await Rx.firstValueFrom(wallet.state())).activeProtocolVersion;
    return Either.getOrThrow(
      WalletTransaction.unwrapWithin<FinalizedTransaction>(handle, ProtocolVersion.epochOf(active, forks.v9)),
    );
  };
  const walletProvider = createLedger9WalletProvider({
    getCoinPublicKey: () => zswapKeys.coinPublicKey,
    getEncryptionPublicKey: () => zswapKeys.encryptionPublicKey,
    balanceTx: async (tx, ttl) => {
      const recipe = await wallet.balanceUnboundTransaction(wallet.adoptTransaction(tx.serialize(), 'Unbound'), {
        ttl: ttl ?? new Date(Date.now() + 30 * 60 * 1000),
      });
      return unwrap(await wallet.finalizeRecipe(await wallet.signRecipe(recipe, keystore.signDataAsync)));
    },
  });
  const midnightProvider = createLedger9MidnightProvider((tx) =>
    wallet.submitTransaction(wallet.adoptTransaction(tx.serialize(), 'Finalized')),
  );
  const zkConfigProvider = new NodeZkConfigProvider<PCK>(path.join(ROOT, 'contracts', 'managed', contract));
  return {
    privateStateProvider: levelPrivateStateProvider<string, undefined>({
      midnightDbName: path.join(ROOT, 'scripts', '.state', NETWORK.networkId, 'level-db'),
      privateStateStoreName: `${contract}-private-state`,
      signingKeyStoreName: `${contract}-signing-keys`,
      privateStoragePasswordProvider: () => 'local-test-store-Passw0rd!', // test wallet only
      accountId: Buffer.from(zswapKeys.coinPublicKey).toString('hex'),
    }),
    publicDataProvider: withRetries(indexerPublicDataProvider(NETWORK.indexer, NETWORK.indexerWS)),
    zkConfigProvider,
    proofProvider: httpClientProofProvider(NETWORK.proofServer, zkConfigProvider),
    walletProvider,
    midnightProvider,
    config: { networkId: NETWORK.networkId, ttlSeconds: 3600 },
  };
};

/** A read-only GraphQL query against the Preview indexer. */
export const indexer = <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> =>
  retrying('query', async () => {
    const res = await fetch(NETWORK.indexer, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await res.json()) as { data?: T; errors?: unknown };
    if (!body.data || body.errors) throw new Error(`indexer: ${JSON.stringify(body.errors)}`);
    return body.data;
  });

export interface Utxo {
  tokenType: string;
  value: string;
  createdAtTransaction: { hash: string };
  spent: boolean;
}

/**
 * Every unshielded UTXO ever created at a Bech32m address, from the indexer's
 * unshieldedTransactions subscription. The stream opens with a progress event
 * naming the address's latest transaction, then replays history up to it.
 * A failed transaction creates and spends nothing, so it is skipped, as wallets skip it.
 */
export const utxosAt = (address: string): Promise<Utxo[]> =>
  retrying('utxosAt', () => new Promise((resolve, reject) => {
    const ws = new WebSocket(NETWORK.indexerWS, 'graphql-transport-ws');
    const created = new Map<string, Utxo>();
    const spent = new Set<string>();
    const utxo = 'tokenType value intentHash outputIndex createdAtTransaction { hash }';
    let target: number | undefined;
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws.close();
      if (error) reject(error);
      else resolve([...created].map(([k, u]) => ({ ...u, spent: spent.has(k) })));
    };
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'connection_init' }));
      ws.send(
        JSON.stringify({
          id: '1',
          type: 'subscribe',
          payload: {
            query: `subscription ($a: UnshieldedAddress!) { unshieldedTransactions(address: $a) {
              ... on UnshieldedTransaction { transaction { id ... on RegularTransaction { transactionResult { status } } }
                createdUtxos { ${utxo} } spentUtxos { ${utxo} } }
              ... on UnshieldedTransactionsProgress { highestTransactionId } } }`,
            variables: { a: address },
          },
        }),
      );
    };
    ws.onmessage = (msg) => {
      const m = JSON.parse(String(msg.data));
      if (m.type === 'error' || (m.type === 'next' && !m.payload.data)) return finish(new Error(msg.data));
      if (m.type === 'complete') return finish(new Error('indexer websocket error: stream ended early'));
      if (m.type !== 'next') return;
      const ev = m.payload.data.unshieldedTransactions;
      if ('highestTransactionId' in ev) {
        target ??= ev.highestTransactionId ?? 0;
        if (!target) finish();
        return;
      }
      const key = (u: { intentHash: string; outputIndex: number }) => `${u.intentHash}:${u.outputIndex}`;
      if (ev.transaction.transactionResult?.status !== 'FAILURE') {
        for (const u of ev.createdUtxos) created.set(key(u), u);
        for (const u of ev.spentUtxos) spent.add(key(u));
      }
      if (target !== undefined && ev.transaction.id >= target) finish();
    };
    ws.onerror = () => finish(new Error('indexer websocket error'));
    ws.onclose = () => finish(new Error('indexer websocket error: closed early'));
    const timer = setTimeout(() => finish(new Error('indexer websocket error: no answer in 5 minutes')), 5 * 60_000);
  }));
