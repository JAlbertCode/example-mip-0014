// MIP-0014 supply report from public ledger data (Preview indexer):
//   issued      = the color's mint effects in the issuer's transactions
//   burned      = the color's outputs to the all-zeroes UserAddress
//   outstanding = issued - burned
// Also shows the issuer's own balance of the color and its maintenance authority.
//
//   npm run supply -- <issuer contract address>

import { ContractCall, rawTokenType, Transaction } from '@midnightntwrk/ledger-v9';
import { bech32, indexer, utxosAt } from './network.js';

export const BURN_ADDRESS = '00'.repeat(32);

export interface Supply {
  color: string;
  domain: string;
  issued: bigint;
  burned: bigint;
  outstanding: bigint;
  heldByIssuer: bigint;
  mints: string[];
  burns: string[];
}

interface ContractInfo {
  contract: {
    maintenanceAuthority: { committee: unknown[]; threshold: number; counter: number };
    actions: Array<{
      transaction: { hash: string; raw: string; transactionResult?: { status: string } };
    }>;
  } | null;
}

export const issuerInfo = async (issuer: string) => {
  const { contract } = await indexer<ContractInfo>(
    `query ($a: HexEncoded!) { contract(address: $a) {
      maintenanceAuthority { committee { kind key } threshold counter }
      actions { transaction { hash raw ... on RegularTransaction { transactionResult { status } } } }
    } }`,
    { a: issuer },
  );
  if (!contract) throw new Error(`no contract at ${issuer}`);
  return contract;
};

/** A contract's balance of a color, as of its latest action. */
export const contractBalance = async (address: string, color: string): Promise<bigint> => {
  const { contractAction } = await indexer<{ contractAction: { unshieldedBalances: Array<{ tokenType: string; amount: string }> } | null }>(
    `query ($a: HexEncoded!) { contractAction(address: $a) { unshieldedBalances { tokenType amount } } }`,
    { a: address },
  );
  return BigInt(contractAction?.unshieldedBalances.find((b) => b.tokenType === color)?.amount ?? 0);
};

/** Issued, burned and outstanding supply of every color `issuer` has minted. */
export const supplyReport = async (issuer: string): Promise<Supply[]> => {
  const contract = await issuerInfo(issuer);
  const byColor = new Map<string, Supply>();
  const seen = new Set<string>();
  for (const { transaction: tx } of contract.actions) {
    if (seen.has(tx.hash)) continue;
    seen.add(tx.hash);
    const status = tx.transactionResult?.status;
    if (status === 'FAILURE') continue;
    const parsed = Transaction.deserialize('signature', 'proof', 'binding', Buffer.from(tx.raw, 'hex'));
    for (const intent of parsed.intents?.values() ?? []) {
      for (const action of intent.actions) {
        if (!(action instanceof ContractCall) || action.address !== issuer) continue;
        const transcripts = [action.guaranteedTranscript, status === 'SUCCESS' ? action.fallibleTranscript : undefined];
        for (const t of transcripts) {
          for (const [domain, amount] of t?.effects.unshieldedMints ?? []) {
            const color = rawTokenType(Buffer.from(domain, 'hex'), issuer);
            const s = byColor.get(color) ?? {
              color,
              domain,
              issued: 0n,
              burned: 0n,
              outstanding: 0n,
              heldByIssuer: 0n,
              mints: [],
              burns: [],
            };
            s.issued += amount;
            s.mints.push(tx.hash);
            byColor.set(color, s);
          }
        }
      }
    }
  }
  const burnOutputs = await utxosAt(bech32(BURN_ADDRESS));
  for (const s of byColor.values()) {
    for (const u of burnOutputs.filter((o) => o.tokenType === s.color)) {
      s.burned += BigInt(u.value);
      s.burns.push(u.createdAtTransaction.hash);
    }
    s.outstanding = s.issued - s.burned;
    s.heldByIssuer = await contractBalance(issuer, s.color);
  }
  return [...byColor.values()];
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const issuer = process.argv[2];
  if (!issuer) throw new Error('usage: npm run supply -- <issuer contract address>');
  const { maintenanceAuthority } = await issuerInfo(issuer);
  const report = await supplyReport(issuer);
  console.log(
    JSON.stringify(
      { issuer, maintenanceAuthority, supply: report },
      (_, v) => (typeof v === 'bigint' ? v.toString() : v),
      2,
    ),
  );
}
