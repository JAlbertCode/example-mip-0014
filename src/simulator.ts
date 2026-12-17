// In-memory simulators for the two example issuers. They run the compiled
// circuits against an in-memory ledger: no proof server or network.

import {
  type ChargedState,
  type CircuitContext,
  type CircuitResults,
  type ContractState,
  type Effects,
  type LogEvent,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress,
} from '@midnight-ntwrk/compact-runtime';
import * as Fixed from '../contracts/managed/fixed-supply-unshielded-token/contract/index.js';
import * as Mintable from '../contracts/managed/mintable-unshielded-token/contract/index.js';

type PS = Record<string, never>;
const COIN_PK = '0'.repeat(64);

/** `Either<ContractAddress, UserAddress>` as the compiled contracts expect it. */
export type Recipient = { is_left: boolean; left: { bytes: Uint8Array }; right: { bytes: Uint8Array } };

export const toUser = (bytes: Uint8Array): Recipient => ({
  is_left: false,
  left: { bytes: new Uint8Array(32) },
  right: { bytes },
});

export const toContract = (bytes: Uint8Array): Recipient => ({
  is_left: true,
  left: { bytes },
  right: { bytes: new Uint8Array(32) },
});

/** Runs circuits one after another, carrying state forward and collecting events. */
class Runner {
  readonly events: LogEvent[] = [];
  lastEffects?: Effects;
  private state: ChargedState;

  constructor(readonly address: string, initial: ContractState) {
    this.state = initial.data;
  }

  async run<R>(circuitId: string, fn: (ctx: CircuitContext<PS>) => Promise<CircuitResults<PS, R>>): Promise<R> {
    const ctx = createCircuitContext<PS>({
      circuitId,
      contractAddress: this.address,
      coinPublicKeyOrZswapState: COIN_PK,
      contractState: this.state,
      privateState: {},
    });
    const { result, context } = await fn(ctx);
    this.state = context.queryContexts[this.address].state;
    this.lastEffects = context.queryContexts[this.address].effects;
    this.events.push(...context.events);
    return result;
  }
}

export const deployFixedSupply = async (
  domain: Uint8Array,
  recipient: Recipient,
  amount: bigint,
  address = sampleContractAddress(),
) => {
  const contract = new Fixed.Contract<PS>({});
  const init = await contract.initialState(createConstructorContext({}, COIN_PK), domain, recipient, amount);
  const r = new Runner(address, init.currentContractState);
  return {
    address,
    events: r.events,
    lastEffects: () => r.lastEffects,
    mintSupply: () => r.run('mintSupply', (ctx) => contract.impureCircuits.mintSupply(ctx)),
    publishMetadata: () => r.run('publishMetadata', (ctx) => contract.impureCircuits.publishMetadata(ctx)),
    tokenColor: () => r.run('tokenColor', (ctx) => contract.impureCircuits.tokenColor(ctx)),
    decimals: () => r.run('decimals', (ctx) => contract.impureCircuits.decimals(ctx)),
  };
};

export const deployMintable = async (domain: Uint8Array, address = sampleContractAddress()) => {
  const contract = new Mintable.Contract<PS>({});
  const init = await contract.initialState(createConstructorContext({}, COIN_PK), domain);
  const r = new Runner(address, init.currentContractState);
  return {
    address,
    events: r.events,
    lastEffects: () => r.lastEffects,
    mint: (recipient: Recipient, amount: bigint) =>
      r.run('mint', (ctx) => contract.impureCircuits.mint(ctx, recipient, amount)),
    publishMetadata: () => r.run('publishMetadata', (ctx) => contract.impureCircuits.publishMetadata(ctx)),
    tokenColor: () => r.run('tokenColor', (ctx) => contract.impureCircuits.tokenColor(ctx)),
    decimals: () => r.run('decimals', (ctx) => contract.impureCircuits.decimals(ctx)),
  };
};
