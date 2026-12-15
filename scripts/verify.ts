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
  VerifierKeyInsert,
} from '@midnightntwrk/ledger-v9';
import { UnshieldedAddress } from '@midnightntwrk/wallet-sdk';
import * as Rx from 'rxjs';
import * as Fixed from '../contracts/managed/fixed-supply-unshielded-token/contract/index.js';
import * as Mintable from '../contracts/managed/mintable-unshielded-token/contract/index.js';
import * as Holder from '../contracts/managed/token-holder/contract/index.js';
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
import { BURN_ADDRESS, contractBalance, supplyReport } from './supply.js';

const FIXED = 'fixed-supply-unshielded-token';
const MINTABLE = 'mintable-unshielded-token';
const HOLDER = 'token-holder';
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
  decimals: 0,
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
/** The innermost cause of a rejection; Midnight.js wraps the node's error several levels deep. */
const rejection = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
  } catch (e) {
    let c = e as { cause?: unknown; message?: string };
    while (c.cause) c = c.cause as typeof c;
    return String(c.message);
  }
  throw new Error('expected a rejection, but it succeeded');
};
const txOf = (r: { public: { txHash: string; blockHeight: number } }) => ({
  txHash: r.public.txHash,
  block: r.public.blockHeight,
});

const authorityOf = async (address: string) =>
  (
    await indexer<{ contract: { maintenanceAuthority: { committee: unknown[]; threshold: number; counter: number } } }>(
      `query ($a: HexEncoded!) { contract(address: $a) { maintenanceAuthority { committee { kind key } threshold counter } } }`,
      { a: address },
    )
  ).contract.maintenanceAuthority;

/** A maintenance update with the given signatures, proved, balanced and submitted through Midnight.js. */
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
  //    Freeze first: mintSupply() is open to anyone.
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
  record('fixedPublishMetadata', txOf(await fixed.callTx.publishMetadata()));
  const supplyMint = await fixed.callTx.mintSupply();
  const F = hex(supplyMint.private.result);
  record('fixedMintSupply', { ...txOf(supplyMint), color: F });

  // 2. The ledger rejects a maintenance update on the frozen issuer, signed or not.
  const vk = readFileSync(path.join(ROOT, 'contracts', 'managed', FIXED, 'keys', 'mintSupply.verifier'));
  const insert = [new VerifierKeyInsert('mintAgain', new ContractOperationVersionedVerifierKey('v4', vk))];
  record('frozenUpdateSigned', await rejection(() => submitMaintenance(fixedProviders, fixedAddress, insert, 1n, [deployKey])));
  record('frozenUpdateUnsigned', await rejection(() => submitMaintenance(fixedProviders, fixedAddress, insert, 1n, [])));
  check(JSON.stringify(await authorityOf(fixedAddress)) === JSON.stringify(authority), 'authority unchanged');

  // 3. Mintable issuer: deploy, publish metadata, mint, a later mint, a zero recipient, and a rejected second publish.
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
  record('mintablePublishMetadata', txOf(await mintable.callTx.publishMetadata()));
  const firstMint = await mintable.callTx.mint(user(A), 500n);
  const M = hex(firstMint.private.result);
  record('mintableMint', { ...txOf(firstMint), color: M });
  record('mintableLaterMint', txOf(await mintable.callTx.mint(user(B), 250n)));
  record('mintableZeroRecipient', await rejection(() => mintable.callTx.mint(user(BURN_ADDRESS), 1n)));
  record('mintableRepublish', await rejection(() => mintable.callTx.publishMetadata()));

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
  record(
    'transferEcdsaToB',
    await confirmTransfer(String(await ctx.wallet.submitTransaction(await ctx.wallet.finalizeRecipe(withFee)))),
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

  record('burnFixed', await transfer(ctx, F, [[BURN_ADDRESS, 10_000n]]));
  record('burnMintable', await transfer(ctx, M, [[BURN_ADDRESS, 100n]]));

  // 5. What a wallet does with a color: confirm it belongs to the issuer, then read
  //    the issuer's MIP-0018 event into a name, symbol and decimals.
  for (const [address, color, meta] of [
    [fixedAddress, F, FIXED_META],
    [mintableAddress, M, MINTABLE_META],
  ] as const) {
    const { contractEvents } = await indexer<{ contractEvents: Array<{ payload: string }> }>(
      `query ($a: HexEncoded!) { contractEvents(filter: { contractAddress: $a, types: [MISC] }) {
        ... on MiscContractEvent { payload } } }`,
      { a: address },
    );
    check(contractEvents.length === 1, `${color}: one MIP-0018 metadata event`);
    const bytes = Buffer.from(contractEvents[0].payload, 'hex');
    const fields: Record<string, string> = {};
    for (let at = 33; at < bytes.length && bytes[at] !== 0; ) {
      const key = bytes.subarray(at + 1, at + 1 + bytes[at]).toString();
      const type = bytes[at + 1 + bytes[at]];
      const value = bytes.subarray(at + 3 + bytes[at], at + 3 + bytes[at] + bytes[at + 2 + bytes[at]]);
      fields[key] = type === 2 ? String(value.reduceRight((n, b) => n * 256 + b, 0)) : value.toString();
      at += 3 + bytes[at] + value.length;
    }
    check(rawTokenType(bytes.subarray(0, 32), address) === color && bytes[32] === 2, `${color}: event is for this color, kind 2`);
    check(
      fields.name === meta.name && fields.symbol === meta.symbol && fields.decimals === String(meta.decimals),
      `${color}: wallet reads ${JSON.stringify(fields)}`,
    );
    record(`metadata ${meta.symbol}`, fields);
  }

  // 6. Supply, from public ledger data.
  const expected = {
    [F]: { issued: SUPPLY, burned: 10_000n, held: [765_000n, 155_000n, 25_000n, 15_000n], inContract: 30_000n },
    [M]: { issued: 750n, burned: 100n, held: [400n, 250n, 0n, 0n], inContract: 0n },
  };
  const supply = [...(await supplyReport(fixedAddress)), ...(await supplyReport(mintableAddress))];
  for (const s of supply) {
    const e = expected[s.color];
    check(s.issued === e.issued && s.burned === e.burned, `${s.color}: issued ${s.issued}, burned ${s.burned}`);
    check(s.outstanding === e.issued - e.burned, `${s.color}: outstanding ${s.outstanding} = issued - burned`);
    const inContract = await contractBalance(holderAddress, s.color);
    check(inContract === e.inContract, `${s.color}: holder contract holds ${inContract}`);
    let live = s.heldByIssuer + inContract;
    for (const [i, holder] of [A, B, C, E].entries()) {
      const held = (await utxosAt(bech32(holder)))
        .filter((u) => u.tokenType === s.color && !u.spent)
        .reduce((sum, u) => sum + BigInt(u.value), 0n);
      check(held === e.held[i], `${s.color}: ${'ABCE'[i]} holds ${held}`);
      live += held;
    }
    check(live === s.outstanding, `${s.color}: live UTXOs + contract balances = outstanding (${live})`);
  }
  record('supply', supply.map((s) => ({ ...s, issued: `${s.issued}`, burned: `${s.burned}`, outstanding: `${s.outstanding}`, heldByIssuer: `${s.heldByIssuer}` })));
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
