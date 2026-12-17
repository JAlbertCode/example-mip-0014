// MIP-0014 deploy-and-verify on Preview: deploys both issuers and checks the
// MIP's integration behaviors against the live network. Prints every
// transaction hash and contract address as JSON on stdout.
//
//   npm run verify

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { deployContract, findDeployedContract, submitTx } from '@midnightntwrk/midnight-js/contracts';
import { CompiledContract, type Contract } from '@midnightntwrk/midnight-js/protocol/v9';
import { LedgerTransaction } from '@midnightntwrk/midnight-js/types';
import {
  ContractMaintenanceAuthority,
  ContractOperationVersionedVerifierKey,
  Intent,
  MaintenanceUpdate,
  ReplaceAuthority,
  type SigningKey,
  rawTokenType,
  type SingleUpdate,
  sampleSigningKey,
  signData,
  Transaction,
  UnshieldedOffer,
  VerifierKeyInsert,
} from '@midnightntwrk/ledger-v9';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { nodeZkConfigRegistry } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { UnshieldedAddress } from '@midnightntwrk/wallet-sdk';
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import * as Rx from 'rxjs';
import * as Fixed from '../contracts/managed/fixed-supply-unshielded-token/contract/index.js';
import * as Mintable from '../contracts/managed/mintable-unshielded-token/contract/index.js';
import * as Holder from '../contracts/managed/token-holder/contract/index.js';
import * as Reader from '../contracts/managed/token-reader/contract/index.js';
import {
  bech32,
  ensureDust,
  indexer,
  keystoreOf,
  log,
  makeProviders,
  NETWORK,
  ROOT,
  startWallet,
  utxosAt,
  type WalletContext,
} from './network.js';
import { BURN_ADDRESS, contractBalance, issuerInfo, supplyReport } from './supply.js';

const FIXED = 'fixed-supply-unshielded-token';
const MINTABLE = 'mintable-unshielded-token';
const HOLDER = 'token-holder';
const READER = 'token-reader';
const domainOf = (s: string) => {
  const b = new Uint8Array(32);
  b.set(new TextEncoder().encode(s));
  return b;
};
const FIXED_META = { domain: domainOf('mip-0014:example-fixed'), name: 'MIP-0014 Fixed', symbol: 'MFIX', decimals: 0 };
const MINTABLE_META = {
  domain: domainOf('mip-0014:example-mintable'),
  name: 'MIP-0014 Mintable',
  symbol: 'MMNT',
  decimals: 2,
};
const SUPPLY = 1_000_000n;
const user = (hex: string) => ({ is_left: false, left: { bytes: new Uint8Array(32) }, right: { bytes: Buffer.from(hex, 'hex') } });
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

const results: Record<string, unknown> = {};
const record = <T>(name: string, value: T): T => {
  results[name] = value;
  log(`${name}: ${JSON.stringify(value)}`);
  return value;
};
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`check failed: ${what}`);
  log(`ok: ${what}`);
};
/**
 * Records a call that must be rejected, and checks the reason: the innermost
 * cause, since Midnight.js wraps the node's error several levels deep.
 */
const rejected = async (name: string, reason: string, fn: () => Promise<unknown>): Promise<void> => {
  try {
    await fn();
  } catch (e) {
    let c = e as { cause?: unknown; message?: string };
    while (c.cause) c = c.cause as typeof c;
    check(String(record(name, String(c.message))).includes(reason), `${name} rejected: ${reason}`);
    return;
  }
  throw new Error(`${name}: expected a rejection, but it succeeded`);
};
type Called<T> = { public: { txHash: string; blockHeight: number }; private: { result: T } };
/** Calls an issuer's getters on chain, after its metadata and first mint, and checks what they return. */
const getters = async (
  name: string,
  tokenColor: () => Promise<Called<Uint8Array>>,
  getDecimals: () => Promise<Called<bigint>>,
  color: string,
  decimals: number,
) => {
  const c = await tokenColor();
  record(`${name}TokenColor`, { ...txOf(c), result: hex(c.private.result) });
  check(hex(c.private.result) === color, `${name} issuer: tokenColor() returns the minted color`);
  const d = await getDecimals();
  record(`${name}Decimals`, { ...txOf(d), result: Number(d.private.result) });
  check(d.private.result === BigInt(decimals), `${name} issuer: decimals() returns the decimals its metadata event carries (${decimals})`);
};
const rpc = async (method: string): Promise<unknown> => {
  const res = await fetch(NETWORK.nodeWS.replace('wss:', 'https:'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params: [] }),
  });
  return ((await res.json()) as { result: unknown }).result;
};
// Any version of MIP-0018's metadata event name counts toward a token's one event.
const METADATA_EVENT = Buffer.from('mip-0018:token-metadata[').toString('hex');
const txOf = (r: { public: { txHash: string; blockHeight: number } }) => ({
  txHash: r.public.txHash,
  block: r.public.blockHeight,
});

const authorityOf = async (address: string) => (await issuerInfo(address)).maintenanceAuthority;

/**
 * A maintenance update with the given signatures, built with ledger-v9 since Midnight.js's
 * replaceAuthority takes exactly one new key; proved, balanced and submitted through Midnight.js.
 */
const submitMaintenance = (
  providers: ReturnType<typeof makeProviders<string>>,
  address: string,
  updates: SingleUpdate[],
  counter: bigint,
  signers: SigningKey[],
) => {
  let update = new MaintenanceUpdate(address, updates, counter);
  signers.forEach((key, i) => {
    update = update.addSignature(BigInt(i), signData(key, update.dataToSign));
  });
  const intent = Intent.new(new Date(Date.now() + 30 * 60_000)).addMaintenanceUpdate(update);
  const tx = Transaction.fromParts(NETWORK.networkId, undefined, undefined, intent);
  return submitTx(providers, { unprovenTx: LedgerTransaction.seal('v9', 'Unproven', tx) });
};

/** A native transfer built from the color and recipient UserAddresses alone, signed by `holder`. */
const transferRecipe = (holder: WalletContext, color: string, outputs: Array<[string, bigint]>, payFees: boolean) =>
  holder.wallet
    .transferTransaction(
      [
        {
          type: 'unshielded',
          outputs: outputs.map(([to, amount]) => ({
            type: color,
            amount,
            receiverAddress: new UnshieldedAddress(Buffer.from(to, 'hex')),
          })),
        },
      ],
      { ttl: new Date(Date.now() + 30 * 60_000), payFees },
    )
    .then((recipe) => holder.wallet.signRecipe(recipe, holder.keystore.signDataAsync));

/** Waits until a wallet has synced enough coins of a color, such as change from its last transfer. */
const holding = (holder: WalletContext, color: string, amount: bigint) =>
  Rx.firstValueFrom(
    holder.wallet.state().pipe(
      Rx.filter(
        (s) =>
          s.unshielded.availableCoins.filter((c) => c.utxo.type === color).reduce((n, c) => n + c.utxo.value, 0n) >= amount,
      ),
      Rx.timeout({ first: 10 * 60_000, with: () => Rx.throwError(() => new Error(`wallet did not see ${amount} of ${color} within 10 minutes`)) }),
    ),
  );

/** A transfer from wallet A, which also pays the fee. */
const transfer = async (ctx: WalletContext, color: string, outputs: Array<[string, bigint]>) => {
  await holding(ctx, color, outputs.reduce((n, [, amount]) => n + amount, 0n));
  const signed = await transferRecipe(ctx, color, outputs, true);
  return confirmTransfer(String(await ctx.wallet.submitTransaction(await ctx.wallet.finalizeRecipe(signed))));
};

/** Waits for a transfer to be indexed and checks it succeeded without calling a contract. */
const confirmTransfer = async (id: string) => {
  type Tx = { hash: string; block: { height: number }; transactionResult: { status: string }; contractActions: unknown[] };
  for (let i = 0; i < 120; i++) {
    const [tx] = (
      await indexer<{ transactions: Tx[] }>(
        `query ($id: HexEncoded!) { transactions(offset: { identifier: $id }) { hash block { height }
          contractActions { __typename } ... on RegularTransaction { transactionResult { status } } } }`,
        { id },
      )
    ).transactions;
    if (tx) {
      check(tx.transactionResult.status === 'SUCCESS', `transfer ${tx.hash} succeeded`);
      check(tx.contractActions.length === 0, `transfer ${tx.hash} calls no contract`);
      return { txHash: tx.hash, block: tx.block.height };
    }
    await new Promise((r) => setTimeout(r, 5_000));
  }
  throw new Error(`transfer ${id} not indexed after 10 minutes`);
};

const main = async () => {
  // E holds tokens under an ECDSA key. It reuses C's seed with the other signature
  // scheme, which derives a different UserAddress; it never holds DUST.
  const [ctx, ecdsa] = await Promise.all([startWallet(), startWallet('RECIPIENT_SEED_2', 'ecdsa')]);
  const A = ctx.keystore.getAddress();
  const B = keystoreOf('RECIPIENT_SEED_1').getAddress();
  const C = keystoreOf('RECIPIENT_SEED_2').getAddress();
  const E = ecdsa.keystore.getAddress();
  record('wallets', { A, B, C, E });
  record('network', {
    node: await rpc('system_version'),
    runtimeSpecVersion: ((await rpc('state_getRuntimeVersion')) as { specVersion: number }).specVersion,
  });
  await ensureDust(ctx);

  const compiled = <K>(name: string, ctor: new (w: object) => K) =>
    CompiledContract.make<K & Contract.Any>(name, ctor as never).pipe(
      CompiledContract.withVacantWitnesses,
      CompiledContract.withCompiledFileAssets(path.join(ROOT, 'contracts', 'managed', name)),
    );
  const fixedCompiled = compiled(FIXED, Fixed.Contract<undefined>);
  const mintableCompiled = compiled(MINTABLE, Mintable.Contract<undefined>);
  const fixedProviders = makeProviders<Contract.ProvableCircuitId<Fixed.Contract<undefined>>>(ctx, FIXED);
  const mintableProviders = makeProviders<Contract.ProvableCircuitId<Mintable.Contract<undefined>>>(ctx, MINTABLE);

  // 1. Fixed-supply issuer: deploy, freeze, publish metadata, then its one-shot mint.
  //    Freeze right after deploy; the freeze must be its only maintenance update.
  const deployKey = sampleSigningKey('schnorr');
  const fixedDeploy = await deployContract(fixedProviders, {
    compiledContract: fixedCompiled,
    signingKey: deployKey,
    args: [FIXED_META.domain, user(A), SUPPLY],
  });
  const fixedAddress = fixedDeploy.deployTxData.public.contractAddress;
  record('fixedDeploy', { address: fixedAddress, ...txOf(fixedDeploy.deployTxData) });
  const fixed = await findDeployedContract(fixedProviders, { compiledContract: fixedCompiled, contractAddress: fixedAddress });
  const freeze = new ReplaceAuthority(new ContractMaintenanceAuthority([], 1, 1n));
  const frozen = await submitMaintenance(fixedProviders, fixedAddress, [freeze], 0n, [deployKey]);
  record('fixedFreeze', { txHash: frozen.txHash, block: frozen.blockHeight });
  const authority = record('fixedAuthorityAfterFreeze', await authorityOf(fixedAddress));
  check(authority.committee.length === 0 && authority.threshold === 1, 'fixed-supply issuer is frozen');
  const fixedPublish = record('fixedPublishMetadata', txOf(await fixed.callTx.publishMetadata()));
  const supplyMint = await fixed.callTx.mintSupply();
  const F = hex(supplyMint.private.result);
  record('fixedMintSupply', { ...txOf(supplyMint), color: F });
  await getters('fixed', () => fixed.callTx.tokenColor(), () => fixed.callTx.decimals(), F, FIXED_META.decimals);

  // 1b. Another contract reads the getters in-circuit: a test-only reader calls the fixed issuer's
  //     tokenColor() and decimals() and stores what they return. Its transaction proves all three calls.
  const readerCompiled = compiled(READER, Reader.Contract<undefined>);
  const readerProviders = {
    ...makeProviders<Contract.ProvableCircuitId<Reader.Contract<undefined>>>(ctx, READER),
    proofProvider: httpClientProofProvider(NETWORK.proofServer, await nodeZkConfigRegistry(path.join(ROOT, 'contracts', 'managed'))),
    contractModuleProvider: { resolve: (a: unknown) => (String(a) === fixedAddress ? async () => Fixed : undefined) },
  };
  const readerDeploy = await deployContract(readerProviders, { compiledContract: readerCompiled, args: [] });
  const readerAddress = readerDeploy.deployTxData.public.contractAddress;
  record('readerDeploy', { address: readerAddress, ...txOf(readerDeploy.deployTxData) });
  const reader = await findDeployedContract(readerProviders, { compiledContract: readerCompiled, contractAddress: readerAddress });
  const read = record('readerRead', txOf(await reader.callTx.read({ bytes: Buffer.from(fixedAddress, 'hex') })));
  const { transactions: [readTx] } = await indexer<{ transactions: Array<{ contractActions: Array<{ address: string; entryPoint: string }> }> }>(
    `query ($h: HexEncoded!) { transactions(offset: { hash: $h }) { contractActions { address ... on ContractCall { entryPoint } } } }`,
    { h: read.txHash },
  );
  const calls = record('readerReadCalls', readTx.contractActions.map((c) => `${c.address === fixedAddress ? 'fixed' : c.address === readerAddress ? 'reader' : c.address}.${c.entryPoint}`));
  check(['fixed.tokenColor', 'fixed.decimals', 'reader.read'].every((c) => calls.includes(c)) && calls.length === 3, 'one transaction calls reader.read, fixed.tokenColor and fixed.decimals');
  const readerState = await readerProviders.publicDataProvider.queryContractState(readerAddress);
  const stored = Reader.ledger(ContractState.deserialize(readerState!.contractState.serialize()).data);
  record('readerStored', { color: hex(stored.readColor), decimals: Number(stored.readDecimals) });
  check(hex(stored.readColor) === F && stored.readDecimals === BigInt(FIXED_META.decimals), 'the reader stored the fixed issuer\'s color and decimals, read in-circuit');

  // 2. The ledger rejects a maintenance update on the frozen issuer, signed or not.
  const vk = readFileSync(path.join(ROOT, 'contracts', 'managed', FIXED, 'keys', 'mintSupply.verifier'));
  const insert = [new VerifierKeyInsert('mintAgain', new ContractOperationVersionedVerifierKey('v4', vk))];
  // 134 and 136 are the ledger's errors for a signer outside the committee and for too few signatures.
  await rejected('frozenUpdateSigned', 'Custom error: 134', () => submitMaintenance(fixedProviders, fixedAddress, insert, 1n, [deployKey]));
  await rejected('frozenUpdateUnsigned', 'Custom error: 136', () => submitMaintenance(fixedProviders, fixedAddress, insert, 1n, []));
  check(JSON.stringify(await authorityOf(fixedAddress)) === JSON.stringify(authority), 'authority unchanged');
  const { contract: updates } = await indexer<{ contract: { actions: Array<{ transaction: { hash: string } }> } }>(
    `query ($a: HexEncoded!) { contract(address: $a) { actions(type: UPDATE) { transaction { hash } } } }`,
    { a: fixedAddress },
  );
  check(
    updates.actions.length === 1 && updates.actions[0].transaction.hash === frozen.txHash,
    'the freeze is the fixed-supply issuer\'s only maintenance update',
  );

  // 3. Mintable issuer: deploy, a rejected mint before metadata, publish metadata, mint, a later mint,
  //    a zero recipient, a zero amount, and a rejected second publish.
  const mintableDeploy = await deployContract(mintableProviders, {
    compiledContract: mintableCompiled,
    args: [MINTABLE_META.domain],
  });
  const mintableAddress = mintableDeploy.deployTxData.public.contractAddress;
  record('mintableDeploy', { address: mintableAddress, ...txOf(mintableDeploy.deployTxData) });
  const mintable = await findDeployedContract(mintableProviders, {
    compiledContract: mintableCompiled,
    contractAddress: mintableAddress,
  });
  await rejected('mintableMintBeforeMetadata', 'metadata not published', () => mintable.callTx.mint(user(A), 1n));
  const mintablePublish = record('mintablePublishMetadata', txOf(await mintable.callTx.publishMetadata()));
  const firstMint = await mintable.callTx.mint(user(A), 500n);
  const M = hex(firstMint.private.result);
  record('mintableMint', { ...txOf(firstMint), color: M });
  await getters('mintable', () => mintable.callTx.tokenColor(), () => mintable.callTx.decimals(), M, MINTABLE_META.decimals);
  record('mintableLaterMint', txOf(await mintable.callTx.mint(user(B), 250n)));
  await rejected('mintableZeroRecipient', 'mint to the zero address', () => mintable.callTx.mint(user(BURN_ADDRESS), 1n));
  await rejected('mintableZeroAmount', 'mint of zero', () => mintable.callTx.mint(user(A), 0n));
  await rejected('mintableRepublish', 'metadata already published', () => mintable.callTx.publishMetadata());

  // 4. Native transfers and burns: color and recipient UserAddress only, no issuer.
  record('transferAtoB', await transfer(ctx, F, [[B, 100_000n]]));
  record('multiTransfer', await transfer(ctx, F, [[B, 50_000n], [C, 25_000n]]));

  // 4a. Contract-free transfer by an ECDSA-owned UserAddress. E signs its own spend
  //     with ECDSA; A adds only the DUST fee, as another party may.
  record('transferAtoEcdsa', await transfer(ctx, F, [[E, 20_000n]]));
  await holding(ecdsa, F, 20_000n);
  const ecdsaSpend = await ecdsa.wallet.finalizeRecipe(await transferRecipe(ecdsa, F, [[B, 5_000n]], false));
  const withFee = await ctx.wallet.balanceFinalizedTransaction(ecdsaSpend, {
    ttl: new Date(Date.now() + 30 * 60_000),
    tokenKindsToBalance: ['dust'],
  });
  const ecdsaTransfer = record(
    'transferEcdsaToB',
    await confirmTransfer(String(await ctx.wallet.submitTransaction(await ctx.wallet.finalizeRecipe(withFee)))),
  );
  const { transactions: ecdsaTx } = await indexer<{ transactions: Array<{ raw: string }> }>(
    `query ($h: HexEncoded!) { transactions(offset: { hash: $h }) { raw } }`,
    { h: ecdsaTransfer.txHash },
  );
  const spends = [...(Transaction.deserialize('signature', 'proof', 'binding', Buffer.from(ecdsaTx[0].raw, 'hex')).intents?.values() ?? [])]
    .map((intent) => intent.guaranteedUnshieldedOffer)
    .filter((offer) => offer?.inputs.some((input) => input.type === F));
  check(
    spends.length === 1 &&
      spends[0]!.inputs.every((input) => input.owner.tag === 'ecdsa') &&
      spends[0]!.signatures.every((s) => s.instance === 'signature' && s.value.tag === 'ecdsa'),
    'E spent ECDSA-owned coins under an ECDSA signature',
  );

  // 4b. Transfer into a contract: A deposits into a test-only holder contract.
  const holderCompiled = compiled(HOLDER, Holder.Contract<undefined>);
  const holderProviders = makeProviders<Contract.ProvableCircuitId<Holder.Contract<undefined>>>(ctx, HOLDER);
  const holderDeploy = await deployContract(holderProviders, { compiledContract: holderCompiled, args: [] });
  const holderAddress = holderDeploy.deployTxData.public.contractAddress;
  record('holderDeploy', { address: holderAddress, ...txOf(holderDeploy.deployTxData) });
  const holder = await findDeployedContract(holderProviders, { compiledContract: holderCompiled, contractAddress: holderAddress });
  await holding(ctx, F, 30_000n);
  record('depositIntoContract', txOf(await holder.callTx.deposit(Buffer.from(F, 'hex'), 30_000n)));
  check((await contractBalance(holderAddress, F)) === 30_000n, `holder contract holds 30000 of ${F}`);

  // Burns: each raises burned supply, and lowers outstanding supply, by its amount.
  const supplyNow = async () =>
    new Map([...(await supplyReport(fixedAddress)), ...(await supplyReport(mintableAddress))].map((s) => [s.color, s]));
  const beforeBurns = await supplyNow();
  record('burnFixed', await transfer(ctx, F, [[BURN_ADDRESS, 10_000n]]));
  record('burnMintable', await transfer(ctx, M, [[BURN_ADDRESS, 100n]]));
  const afterBurns = await supplyNow();
  for (const [color, amount] of [[F, 10_000n], [M, 100n]] as const) {
    const [before, after] = [beforeBurns.get(color)!, afterBurns.get(color)!];
    check(
      after.burned - before.burned === amount &&
        before.outstanding - after.outstanding === amount &&
        before.live - after.live === amount,
      `${color}: burn of ${amount} raises burned and lowers outstanding and live by ${amount}`,
    );
  }

  // 4c. A transaction that leaves a surplus: A spends one coin of F and takes back
  //     SURPLUS less, with no change. Built with ledger-v9 directly, since wallets
  //     always add change; A's wallet balances only the DUST fee, and signs.
  const SURPLUS = 1_000n;
  await holding(ctx, F, 765_000n);
  const coin = (await Rx.firstValueFrom(ctx.wallet.state())).unshielded.availableCoins.find(
    (c) => c.utxo.type === F && c.utxo.value > SURPLUS,
  )!;
  const leaves = Intent.new(new Date(Date.now() + 30 * 60_000));
  leaves.guaranteedUnshieldedOffer = UnshieldedOffer.new(
    [{ value: coin.utxo.value, owner: ctx.keystore.getPublicKey(), type: F, intentHash: coin.utxo.intentHash, outputNo: coin.utxo.outputNo }],
    [{ value: coin.utxo.value - SURPLUS, owner: A, type: F }],
    [],
  );
  const surplusRecipe = await ctx.wallet.balanceUnprovenTransaction(
    ctx.wallet.adoptTransaction(Transaction.fromParts(NETWORK.networkId, undefined, undefined, leaves).serialize(), 'Unproven'),
    { ttl: new Date(Date.now() + 30 * 60_000), tokenKindsToBalance: ['dust'] },
  );
  const surplusSigned = await ctx.wallet.signRecipe(surplusRecipe, ctx.keystore.signDataAsync);
  record(
    'surplusFixed',
    await confirmTransfer(String(await ctx.wallet.submitTransaction(await ctx.wallet.finalizeRecipe(surplusSigned)))),
  );
  const afterSurplus = (await supplyNow()).get(F)!;
  check(
    afterSurplus.surplus === SURPLUS && afterSurplus.burned - afterBurns.get(F)!.burned === SURPLUS,
    `${F}: a surplus of ${SURPLUS} counts as burned`,
  );

  // 5. What a wallet does with a color: confirm it belongs to the issuer, then read
  //    the issuer's MIP-0018 event into a name, symbol and decimals.
  for (const [address, color, meta, publish] of [
    [fixedAddress, F, FIXED_META, fixedPublish],
    [mintableAddress, M, MINTABLE_META, mintablePublish],
  ] as const) {
    const { contractEvents } = await indexer<{
      contractEvents: Array<{ name: string; payload: string; transaction: { hash: string } }>;
    }>(
      `query ($a: HexEncoded!) { contractEvents(filter: { contractAddress: $a, types: [MISC] }) {
        ... on MiscContractEvent { name payload transaction { hash } } } }`,
      { a: address },
    );
    const metadata = contractEvents.filter((e) => e.name.startsWith(METADATA_EVENT));
    check(
      metadata.length === 1 && metadata[0].transaction.hash === publish.txHash,
      `${color}: one MIP-0018 metadata event, from the publishMetadata() transaction`,
    );
    const bytes = Buffer.from(metadata[0].payload, 'hex');
    const fields: Record<string, string> = {};
    const types: Record<string, number> = {};
    let at = 33;
    while (at < bytes.length && bytes[at] !== 0) {
      const key = bytes.subarray(at + 1, at + 1 + bytes[at]).toString();
      const type = bytes[at + 1 + bytes[at]];
      const value = bytes.subarray(at + 3 + bytes[at], at + 3 + bytes[at] + bytes[at + 2 + bytes[at]]);
      fields[key] = type === 2 ? String(value.reduceRight((n, b) => n * 256 + b, 0)) : value.toString();
      types[key] = type;
      at += 3 + bytes[at] + bytes[at + 2 + bytes[at]];
    }
    check(rawTokenType(bytes.subarray(0, 32), address) === color && bytes[32] === 2, `${color}: event is for this color, kind 2`);
    // MIP-0018 value types: 1 is a string, 2 an integer. Every record fits in the payload of at most
    // 256 bytes, and every byte after the last record is zero.
    check(
      JSON.stringify(types) === JSON.stringify({ name: 1, symbol: 1, decimals: 2, standards: 1 }) &&
        bytes.length <= 256 &&
        at <= bytes.length &&
        bytes.subarray(at).every((b) => b === 0),
      `${color}: records fit the payload, with MIP-0018's value types and zero padding`,
    );
    check(
      fields.name === meta.name &&
        fields.symbol === meta.symbol &&
        fields.decimals === String(meta.decimals) &&
        fields.standards === 'mip-0014',
      `${color}: wallet reads ${JSON.stringify(fields)}`,
    );
    record(`metadata ${meta.symbol}`, fields);
  }

  // 6. Supply, from public ledger data.
  const expected = {
    [F]: { issued: SUPPLY, burned: 11_000n, surplus: 1_000n, held: [764_000n, 155_000n, 25_000n, 15_000n], inContract: 30_000n },
    [M]: { issued: 750n, burned: 100n, surplus: 0n, held: [400n, 250n, 0n, 0n], inContract: 0n },
  };
  for (const [name, address] of [['fixed', fixedAddress], ['mintable', mintableAddress]]) {
    check((await supplyReport(address)).length === 1, `every unshielded mint by the ${name} issuer uses its one domain`);
  }
  const supply = [...(await supplyNow()).values()];
  for (const s of supply) {
    const e = expected[s.color];
    check(
      s.issued === e.issued && s.burned === e.burned && s.surplus === e.surplus,
      `${s.color}: issued ${s.issued}, burned ${s.burned}, of which surplus ${s.surplus}`,
    );
    check(s.outstanding === e.issued - e.burned && s.live === s.outstanding, `${s.color}: outstanding ${s.outstanding} = issued - burned = live`);
    const inContract = await contractBalance(holderAddress, s.color);
    check(inContract === e.inContract && (s.inContracts[holderAddress] ?? 0n) === inContract, `${s.color}: holder contract holds ${inContract}`);
    // The holders' own UTXOs, read by address, add up to the same live supply.
    let live = Object.values(s.inContracts).reduce((n, b) => n + b, 0n);
    for (const [i, holder] of [A, B, C, E].entries()) {
      const held = (await utxosAt(bech32(holder)))
        .filter((u) => u.tokenType === s.color && !u.spent)
        .reduce((sum, u) => sum + BigInt(u.value), 0n);
      check(held === e.held[i], `${s.color}: ${'ABCE'[i]} holds ${held}`);
      live += held;
    }
    check(live === s.outstanding, `${s.color}: holders' UTXOs + contract balances = outstanding (${live})`);
  }
  record('supply', JSON.parse(JSON.stringify(supply, (_, v) => (typeof v === 'bigint' ? v.toString() : v))));
  console.log(JSON.stringify(results, null, 2));
  await Promise.all([ctx.wallet.stop(), ecdsa.wallet.stop()]);
};

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
