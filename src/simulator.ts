// In-memory simulator for the mintable example issuer.
//
// Wraps the compiled contract with the raw `@midnight-ntwrk/compact-runtime`
// circuit-context machinery so tests read like plain method calls. No proof
// server or devnet is required; circuits run against an in-memory ledger.
//
// The mintable example is permissionless: `mint` has no access control, so anyone
// can call it. That is a valid configuration for open-contribution and game-style
// tokens; restricting issuance is a separate policy, out of scope for MIP-0014.
//
// There is no burn method: burning is a native wallet send to the all-zeroes
// `UserAddress`, not a contract circuit, so it is not exercised through the
// contract here.

import {
  type CircuitContext,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress,
} from '@midnight-ntwrk/compact-runtime';
import {
  Contract,
  type Ledger,
  ledger,
} from '../contracts/managed/mintable-unshielded-token/contract/index.js';
import type { Recipient } from './recipient.js';

// The mintable example declares no witnesses: it has no authorization.
type EmptyPrivateState = Record<string, never>;

export type SimulatorParams = {
  name: string;
  symbol: string;
  decimals: bigint;
  /** 32-byte domain separator; immutable once deployed. */
  domain: Uint8Array;
  contractAddress?: string;
  coinPublicKey?: string;
};

export class MintableUnshieldedTokenSimulator {
  readonly contractAddress: string;
  private readonly contract: Contract<EmptyPrivateState>;
  private context: CircuitContext<EmptyPrivateState>;

  constructor(params: SimulatorParams) {
    const coinPK = params.coinPublicKey ?? '0'.repeat(64);
    this.contractAddress = params.contractAddress ?? sampleContractAddress();
    // No witnesses: the mintable example uses no authorization.
    this.contract = new Contract<EmptyPrivateState>({});

    const init = this.contract.initialState(
      createConstructorContext({}, coinPK),
      params.name,
      params.symbol,
      params.decimals,
      params.domain,
    );

    this.context = createCircuitContext(
      this.contractAddress,
      init.currentZswapLocalState,
      init.currentContractState,
      init.currentPrivateState,
    );
  }

  getLedger(): Ledger {
    return ledger(this.context.currentQueryContext.state);
  }

  name(): string {
    return this.run((ctx) => this.contract.impureCircuits.name(ctx));
  }

  symbol(): string {
    return this.run((ctx) => this.contract.impureCircuits.symbol(ctx));
  }

  decimals(): bigint {
    return this.run((ctx) => this.contract.impureCircuits.decimals(ctx));
  }

  tokenColor(): Uint8Array {
    return this.run((ctx) => this.contract.impureCircuits.tokenColor(ctx));
  }

  mint(recipient: Recipient, amount: bigint): Uint8Array {
    return this.run((ctx) => this.contract.impureCircuits.mint(ctx, recipient, amount));
  }

  private run<R>(
    fn: (ctx: CircuitContext<EmptyPrivateState>) => {
      result: R;
      context: CircuitContext<EmptyPrivateState>;
    },
  ): R {
    const { result, context } = fn(this.context);
    this.context = context;
    return result;
  }
}
