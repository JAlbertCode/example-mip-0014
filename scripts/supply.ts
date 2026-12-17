// MIP-0014 supply report from public ledger data (Preview indexer). Starting at
// the issuer's mints, it follows each color's coins through every transaction
// that spends them and every contract that holds them, and counts:
//   issued      = the color's mint effects, in the segments that took effect
//   burned      = the color's outputs to the all-zeroes UserAddress, plus any
//                 surplus: what a transaction takes in of the color (coins it
//                 spends or mints, and contract balances it reduces) beyond what
//                 it puts out (new coins, and contract balances it increases)
//   outstanding = issued - burned
//   live        = the color's unspent outputs other than burns, plus contract balances
// Outstanding and live are counted separately, and match when the data is complete.
// Failed transactions are skipped, as wallets skip them. A partly failed transaction
// it follows, including any action of a contract that has held the color, stops the
// report, since the indexer doesn't say which segment an output is from; so does a
// contract with more actions than one indexer query returns (500).
//
//   npm run supply -- <issuer contract address>

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContractCall, rawTokenType, Transaction } from '@midnightntwrk/ledger-v9';
import { bech32, indexer } from './network.js';

export const BURN_ADDRESS = '00'.repeat(32);

export interface Supply {
  color: string;
  domain: string;
  issued: bigint;
  burned: bigint;
  surplus: bigint;
  outstanding: bigint;
  live: bigint;
  inContracts: Record<string, bigint>;
  mints: string[];
  burns: string[];
}

interface Output {
  owner: string;
  tokenType: string;
  value: string;
  spentAtTransaction: { hash: string; transactionResult?: { status: string } } | null;
}
interface Tx {
  hash: string;
  raw: string;
  transactionResult?: { status: string; segments: Array<{ id: number; success: boolean }> | null };
  unshieldedCreatedOutputs: Output[];
  unshieldedSpentOutputs: Output[];
  contractActions: Array<{ address: string }>;
}

const OUTPUT = 'owner tokenType value spentAtTransaction { hash ... on RegularTransaction { transactionResult { status } } }';
const transaction = async (hash: string): Promise<Tx> => {
  const { transactions } = await indexer<{ transactions: Tx[] }>(
    `query ($h: HexEncoded!) { transactions(offset: { hash: $h }) { hash raw
      ... on RegularTransaction { transactionResult { status segments { id success } } }
      unshieldedCreatedOutputs { ${OUTPUT} } unshieldedSpentOutputs { ${OUTPUT} } contractActions { address } } }`,
    { h: hash },
  );
  if (!transactions[0]) throw new Error(`transaction ${hash} not indexed`);
  return transactions[0];
};

/** A contract's maintenance authority and every action on it, oldest first, with its balances after each. */
export const issuerInfo = async (address: string) => {
  const { contract } = await indexer<{
    contract: {
      maintenanceAuthority: { committee: unknown[]; threshold: number; counter: number };
      actions: Array<{ transaction: { id: number; hash: string }; unshieldedBalances: Array<{ tokenType: string; amount: string }> }>;
    } | null;
  }>(
    `query ($a: HexEncoded!) { contract(address: $a) { maintenanceAuthority { committee { kind key } threshold counter }
      actions(limit: 500) { transaction { id hash } unshieldedBalances { tokenType amount } } } }`,
    { a: address },
  );
  if (!contract) throw new Error(`no contract at ${address}`);
  if (contract.actions.length >= 500) throw new Error(`${address}: 500 or more actions, more than one indexer query returns`);
  // The indexer lists actions newest first.
  const actions = [...contract.actions].reverse();
  if (actions.some((a, i) => i > 0 && a.transaction.id < actions[i - 1].transaction.id)) {
    throw new Error(`${address}: the indexer's actions are not in order`);
  }
  return { ...contract, actions };
};

/** A contract's balance of a color, as of its latest action. */
export const contractBalance = async (address: string, color: string): Promise<bigint> => {
  const { contractAction } = await indexer<{ contractAction: { unshieldedBalances: Array<{ tokenType: string; amount: string }> } | null }>(
    `query ($a: HexEncoded!) { contractAction(address: $a) { unshieldedBalances { tokenType amount } } }`,
    { a: address },
  );
  return BigInt(contractAction?.unshieldedBalances.find((b) => b.tokenType === color)?.amount ?? 0);
};

/** The issuer's unshielded mints in a transaction, by domain. A fallible transcript counts only if its segment succeeded. */
const mintsIn = (tx: Tx, issuer: string): Map<string, bigint> => {
  const mints = new Map<string, bigint>();
  const { status, segments } = tx.transactionResult ?? {};
  const succeeded = (segment: number) => status === 'SUCCESS' || (segments ?? []).some((s) => s.id === segment && s.success);
  const parsed = Transaction.deserialize('signature', 'proof', 'binding', Buffer.from(tx.raw, 'hex'));
  for (const [segment, intent] of parsed.intents ?? []) {
    for (const action of intent.actions) {
      if (!(action instanceof ContractCall) || action.address !== issuer) continue;
      for (const t of [action.guaranteedTranscript, succeeded(segment) ? action.fallibleTranscript : undefined]) {
        for (const [domain, amount] of t?.effects.unshieldedMints ?? []) mints.set(domain, (mints.get(domain) ?? 0n) + amount);
      }
    }
  }
  return mints;
};

const failed = (t: { transactionResult?: { status: string } } | null) => t?.transactionResult?.status === 'FAILURE';

/** Issued, burned and outstanding supply of every color `issuer` has minted. */
export const supplyReport = async (issuer: string): Promise<Supply[]> => {
  const burnOwner = bech32(BURN_ADDRESS);
  const txs = new Map<string, Promise<Tx>>();
  const tx = (hash: string): Promise<Tx> => {
    if (!txs.has(hash)) txs.set(hash, transaction(hash));
    return txs.get(hash)!;
  };

  // Issued, from the issuer's own transactions.
  const byColor = new Map<string, Supply>();
  const minted = new Map<string, Map<string, bigint>>(); // tx hash -> color -> amount
  for (const hash of new Set((await issuerInfo(issuer)).actions.map((a) => a.transaction.hash))) {
    const t = await tx(hash);
    if (failed(t)) continue;
    for (const [domain, amount] of mintsIn(t, issuer)) {
      const color = rawTokenType(Buffer.from(domain, 'hex'), issuer);
      const s = byColor.get(color) ?? {
        color,
        domain,
        issued: 0n,
        burned: 0n,
        surplus: 0n,
        outstanding: 0n,
        live: 0n,
        inContracts: {},
        mints: [],
        burns: [],
      };
      s.issued += amount;
      s.mints.push(hash);
      byColor.set(color, s);
      minted.set(hash, (minted.get(hash) ?? new Map<string, bigint>()).set(color, amount));
    }
  }

  for (const s of byColor.values()) {
    // Contracts that have held the color: each one's change in balance by transaction, and its balance now.
    const holders = new Map<string, { change: Map<string, bigint>; balance: bigint }>();
    const checked = new Set<string>();
    const seen = new Set<string>();
    const queue = [...s.mints];
    while (queue.length > 0) {
      const hash = queue.shift()!;
      if (seen.has(hash)) continue;
      seen.add(hash);
      const t = await tx(hash);
      if (failed(t)) continue;
      if (t.transactionResult?.status !== 'SUCCESS') {
        throw new Error(`${s.color}: transaction ${hash} partly failed; the indexer doesn't say which of its outputs took effect`);
      }
      for (const { address } of t.contractActions) {
        if (checked.has(address)) continue;
        checked.add(address);
        const { actions } = await issuerInfo(address);
        const balances = actions.map((a) => BigInt(a.unshieldedBalances.find((b) => b.tokenType === s.color)?.amount ?? 0));
        if (!balances.some((b) => b > 0n)) continue;
        const change = new Map<string, bigint>();
        actions.forEach((a, i) => {
          const h = a.transaction.hash;
          change.set(h, (change.get(h) ?? 0n) + balances[i] - (i > 0 ? balances[i - 1] : 0n));
          queue.push(h);
        });
        holders.set(address, { change, balance: balances[balances.length - 1] });
      }
      // What this transaction takes in of the color, less what it puts out.
      const ofColor = (outputs: Output[]) => outputs.filter((o) => o.tokenType === s.color);
      let flow = minted.get(hash)?.get(s.color) ?? 0n;
      for (const o of ofColor(t.unshieldedSpentOutputs)) flow += BigInt(o.value);
      for (const o of ofColor(t.unshieldedCreatedOutputs)) {
        flow -= BigInt(o.value);
        const spentBy = o.spentAtTransaction && !failed(o.spentAtTransaction) ? o.spentAtTransaction.hash : undefined;
        if (o.owner === burnOwner) {
          s.burned += BigInt(o.value);
          s.burns.push(hash);
        } else if (!spentBy) s.live += BigInt(o.value);
        if (spentBy) queue.push(spentBy);
      }
      for (const { change } of holders.values()) flow -= change.get(hash) ?? 0n;
      if (flow < 0n) throw new Error(`${s.color}: transaction ${hash} puts out more than it takes in; the data is incomplete`);
      s.surplus += flow;
    }
    for (const [address, { balance }] of holders) {
      if (balance > 0n) s.inContracts[address] = balance;
      s.live += balance;
    }
    s.burned += s.surplus;
    s.outstanding = s.issued - s.burned;
  }
  return [...byColor.values()];
};

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const issuer = process.argv[2];
  if (!issuer) throw new Error('usage: npm run supply -- <issuer contract address>');
  const { maintenanceAuthority } = await issuerInfo(issuer);
  const report = await supplyReport(issuer);
  for (const s of report) {
    if (s.outstanding !== s.live) throw new Error(`${s.color}: outstanding ${s.outstanding} but live ${s.live}; the data is incomplete`);
  }
  console.log(
    JSON.stringify(
      { issuer, maintenanceAuthority, supply: report },
      (_, v) => (typeof v === 'bigint' ? v.toString() : v),
      2,
    ),
  );
}
