# MIP-0014 reference implementation

Reference implementation of [MIP-0014: Native Unshielded Token Standard](https://github.com/midnightntwrk/midnight-improvement-proposals/blob/main/mips/mip-0014-native-unshielded-token.md).

The issuing contract mints and publishes metadata; holding, transfer and burning are native ledger operations that never touch it.

| File | Role |
|------|------|
| [`contracts/modules/NativeUnshieldedToken.compact`](contracts/modules/NativeUnshieldedToken.compact) | core module for one token: the domain and decimals, sealed at deploy; `_mint` (rejects a zero recipient or amount, and any mint before the token's metadata); `_publishMetadata`, which builds and emits the MIP-0018 event once; and the getters behind each issuer's `tokenColor()` and `decimals()` |
| [`contracts/FixedSupplyUnshieldedToken.compact`](contracts/FixedSupplyUnshieldedToken.compact) | fixed supply, minted once by `mintSupply()` after deploy |
| [`contracts/MintableUnshieldedToken.compact`](contracts/MintableUnshieldedToken.compact) | open `mint()`; restricting who may mint is out of scope for MIP-0014 |
| [`src/simulator.ts`](src/simulator.ts) | in-memory simulators used by the tests |
| [`scripts/verify.ts`](scripts/verify.ts) | deploys both issuers on Preview and runs the MIP integration tests that [VERIFICATION.md](VERIFICATION.md) lists, with what it doesn't cover |
| [`scripts/supply.ts`](scripts/supply.ts) | issued, burned and outstanding supply of an issuer's token from public ledger data, following its coins from its mints; it stops rather than guess on a partly failed transaction it follows, or a contract with 500 or more actions |
| [`scripts/contracts/TokenHolder.compact`](scripts/contracts/TokenHolder.compact) | test only: a contract that receives tokens, so the supply check in MIP-0014's Integration Tests covers tokens held by a contract |
| [`scripts/contracts/TokenReader.compact`](scripts/contracts/TokenReader.compact) | test only: a contract that calls an issuer's `tokenColor()` and `decimals()` and stores what they return, so `verify.ts` covers the getters called from another contract |

## Build and test

Needs Node 22 and the Compact CLI with toolchain 0.37.0 (`compact update 0.37.0`).

```bash
npm ci
npm run compile
npm test
```

Tested with the [compatibility matrix](https://docs.midnight.network/relnotes/support-matrix) as of 2026-12-04: Compact toolchain 0.37.0 (language 0.29.0), `@midnight-ntwrk/compact-runtime` 0.22.0, Midnight.js 6.0.0, and Node 22.

## Verifying on Preview

Needs Docker and a funded Preview wallet. Results of the recorded run are in [VERIFICATION.md](VERIFICATION.md). The first run syncs its wallets from genesis, which takes about 25 minutes on Preview; later runs resume from the wallet state saved in the git-ignored `scripts/.state/`. Delete `scripts/.state/preview/wallets/` after a Preview reset.

```bash
docker run -d -p 6300:6300 midnightntwrk/proof-server:9.0.2
# .env (git-ignored): WALLET_SEED, RECIPIENT_SEED_1, RECIPIENT_SEED_2 (32-byte hex), optional PROOF_SERVER_URL
npm run verify
npm run supply -- <issuer contract address>
```

## Deploying

- An issuer issues one token. Pass its domain to the constructor; the module seals it, and the compiler rejects any circuit that would change it. For another token, deploy another issuer.
- Set the token's decimals in the issuer's constructor, and its name and symbol in its `publishMetadata()`. The numbers in `<...>` are their byte lengths; the compiler rejects a wrong one. The module adds the domain, kind 2, the decimals and `standards = "mip-0014"`. Because the lengths are fixed at compile time, the names are set in source; an issuer that picks names at runtime, such as a bridge, needs its own payload builder. The module rejects an empty name or symbol and checks that the values fit the payload; keep them within MIP-0018's limits too: valid UTF-8, a name of 1–64 characters and a symbol of 1–12.
- Call `publishMetadata()` after deploy; a constructor cannot emit events. MIP-0014 requires a token's name, symbol, decimals and standards before its first coin, so minting fails until it has run. MIP-0014 allows one metadata event, so this call works once; a second call fails, and a mistake means a new token. Check the name, symbol and decimals on Preview before deploying for real.
- Each issuer exports MIP-0011's `tokenColor()` and `decimals()`, which MIP-0014 requires so other contracts can read them in-circuit. `decimals()` returns the decimals set in the constructor, the same value the metadata carries. MIP-0014 requires both to be callable from another contract. With Compact 0.37 that means a proven circuit that calls no witness: these read ledger state, so they are proven, while a getter that only returns a constant compiles without a proof. To make such a call with Midnight.js, give the caller's providers a `contractModuleProvider` that maps the issuer's address to its compiled module, and a proof provider built on `nodeZkConfigRegistry`, as `verify.ts` does for the test reader.
- The fixed-supply token mints once, and one call can mint at most 2^64 − 1 base units, so choose its supply and decimals to fit. Its recipient is sealed at deploy: use a wallet `UserAddress`, since a contract recipient would have to receive the mint in the same transaction, which a plain `mintSupply()` call doesn't arrange.
- For the fixed-supply token, replace the contract's maintenance authority with an empty committee and threshold 1 right after deploy, and make no other maintenance update: under MIP-0014, an issuer is fixed-supply only if it is frozen and its one maintenance update, if any, only replaced the authority. Deployment tooling adds an authority by default, and a threshold of 0 would let anyone update the contract.
- The mintable token keeps the deployer's maintenance authority, which can change any of its circuits, such as the mint rules, or add one that publishes new metadata or changes its decimals. Freeze it the same way if you don't want that.
- To burn, a holder sends coins to the all-zeroes `UserAddress`, MIP-0014's burn address, from their wallet. No contract call is involved.
- The name and symbol are compiled into `publishMetadata()`, so its verifier key differs for each token. To check a deployed issuer against this source, compile it with the token's name and symbol and the same compiler version, and compare every circuit's verifier key. Check its maintenance updates, which are public, and compare every field of the state it was deployed with, including its domain and decimals, against what the constructor produces: a deploy transaction carries its own state, which nothing proves.

## Current tooling gaps

These are workarounds for today's tooling, kept out of the contracts:

- Midnight.js always deploys a contract with a one-key maintenance authority, and its `replaceAuthority` takes a single key. So `scripts/verify.ts` freezes the fixed-supply issuer in a second transaction, built with ledger-v9 directly.

## License

Apache-2.0.
