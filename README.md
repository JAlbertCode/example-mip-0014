# MIP-0014 reference implementation

Reference implementation of [MIP-0014: Native Unshielded Token Standard](https://github.com/midnightntwrk/midnight-improvement-proposals/blob/main/mips/mip-0014-native-unshielded-token.md).

The issuing contract mints and publishes metadata; holding, transfer and burning are native ledger operations that never touch it.

| File | Role |
|------|------|
| [`contracts/modules/NativeUnshieldedToken.compact`](contracts/modules/NativeUnshieldedToken.compact) | core module: `_mint` (rejects a zero recipient) and `_publishMetadata`, which builds and emits the MIP-0018 event once per token |
| [`contracts/FixedSupplyUnshieldedToken.compact`](contracts/FixedSupplyUnshieldedToken.compact) | fixed supply, minted once by `mintSupply()` after deploy |
| [`contracts/MintableUnshieldedToken.compact`](contracts/MintableUnshieldedToken.compact) | open `mint()`; restricting who may mint is out of scope for MIP-0014 |
| [`src/simulator.ts`](src/simulator.ts) | in-memory simulators used by the tests |
| [`scripts/verify.ts`](scripts/verify.ts) | deploys both issuers on Preview and checks the MIP's integration behaviors |
| [`scripts/supply.ts`](scripts/supply.ts) | issued, burned and outstanding supply of an issuer's colors from public ledger data |
| [`scripts/contracts/TokenHolder.compact`](scripts/contracts/TokenHolder.compact) | test only: a contract that receives tokens, so the supply check in MIP-0014's Integration Tests covers tokens held by a contract |

## Build and test

```bash
npm ci
npm run compile
npm test
```

Tested with the [compatibility matrix](https://docs.midnight.network/relnotes/support-matrix) as of 2026-12-04: Compact toolchain 0.37.0 (language 0.29.0), `@midnight-ntwrk/compact-runtime` 0.22.0, Midnight.js 6.0.0, and Node 22.

## Verifying on Preview

Needs Docker and a funded Preview wallet. Results of the recorded run are in [VERIFICATION.md](VERIFICATION.md).

```bash
docker run -d -p 6300:6300 midnightntwrk/proof-server:9.0.2
# .env (git-ignored): WALLET_SEED, RECIPIENT_SEED_1, RECIPIENT_SEED_2 (32-byte hex), optional PROOF_SERVER_URL
npm run verify
npm run supply -- <issuer contract address>
```

## Deploying

- Set the token's name, symbol and decimals in the issuer's `publishMetadata()`. The numbers in `<...>` are their byte lengths; the compiler rejects a wrong one. The module adds the domain, kind 2 and `standards = "mip-0014"`.
- Call `publishMetadata()` after deploy and before the first mint; a constructor cannot emit events. It works once; a second call fails. Metadata is optional in MIP-0014, but without it a wallet shows the color as hex.
- For the fixed-supply token, replace the contract's maintenance authority with an empty committee and threshold 1 right after deploy. MIP-0014 requires this no later than `mintSupply()`, and `mintSupply()` is open to anyone, so someone else could call it before you freeze. Deployment tooling adds an authority by default, and a threshold of 0 would let anyone update the contract.
- The mintable token keeps the deployer's maintenance authority, which can change any of its circuits, including the metadata. Freeze it the same way if you don't want that.
- To burn, a holder sends coins to the all-zeroes `UserAddress` from their wallet. No contract call is involved.

## Current tooling gaps

These are workarounds for today's tooling, kept out of the contracts:

- Wallets can't discover and call contract circuits yet, so metadata is a MIP-0018 event rather than `name()`/`symbol()`/`decimals()` getters. The MIP still allows getters to be added later.
- The standard library has no burn-address constant; the scripts use the all-zeroes `UserAddress`.
- Midnight.js always deploys a contract with a one-key maintenance authority, and its `replaceAuthority` takes a single key. So `scripts/verify.ts` freezes the fixed-supply issuer in a second transaction, built with ledger-v9 directly.

## License

Apache-2.0.
