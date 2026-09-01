# MIP-0014 — Native Unshielded Token (reference)

A working reference implementation of [MIP-0014: Native Unshielded Token Standard](https://github.com/midnightntwrk/midnight-improvement-proposals/blob/main/mips/mip-0014-native-unshielded-token.md).

A native unshielded token is a fungible asset that lives as unshielded UTXOs on the ledger, publicly valued and owned by a `UserAddress`. Its defining property is that the issuing contract is an *issuer, not a custodian*: it mints supply and describes itself, while holding, transfer, receipt, balance, and burning are native ledger operations that never touch the contract.

The core is deliberately unrestricted, and these examples keep it that way: `mint` has no access control, so anyone can call it. That is a valid configuration, not a gap. Permissionless issuance is the right primitive for a whole class of tokens, a shared gallery or guestbook anyone can contribute to, a public canvas where a mint places a tile, community faucets, open participation drops. When an issuer instead needs to restrict who may mint, that restriction is a separate authorization policy composed over the mint circuit. Authorization is out of scope for MIP-0014 and is expected to be its own proposal, which is exactly why it can be layered on rather than baked in.

## What the terms mean, in code

| Term | In this implementation |
|------|------------------------|
| "the contract mints, then steps out" | after `_mint`, transfers happen through native ledger operations (`sendUnshielded` / the wallet); the contract is not called again |
| "issuer, not custodian" | the contract keeps no balance map and never holds or moves a holder's coins |
| "bearer instrument" | a coin is an unshielded UTXO owned by a `UserAddress`, spent under a Schnorr signature |
| token identity | the color, `tokenType(domain, issuer)`; `name` and `symbol` are labels, never identity |

## The pieces

| File | Role |
|------|------|
| [`NativeUnshieldedToken`](contracts/modules/NativeUnshieldedToken.compact) | the primitive: `_mint`, `tokenColor`, metadata; no authorization of its own |
| [`FixedSupplyUnshieldedToken`](contracts/FixedSupplyUnshieldedToken.compact) | example: fixed supply, minted once at init, no post-deploy issuance |
| [`MintableUnshieldedToken`](contracts/MintableUnshieldedToken.compact) | example: permissionless mint-at-will (anyone can mint) |

The core is a module, so it needs a contract to compose it. The two examples show the range:

**Fixed supply** mints its whole supply once, via a one-shot `mintSupply()` run after deploy, then does nothing else. It needs no authorization, so it composes the core alone. It mints in `mintSupply()` rather than the constructor because `kernel.self()` is a zero placeholder during construction, which would color the coins wrong.

**Mintable** can mint after launch, with no gate, so anyone can call it. This is the permissionless end of the spectrum, and it is genuinely useful: open contribution tokens, faucets, public canvases. If a given token needs to limit who can mint, that is an authorization policy composed over the mint circuit, and the subject of a separate proposal.

## Build and test

```bash
npm run compile
npm ci && npm test
```

Requires the Compact toolchain (compiler 0.31.x) and Node 22+. `npm test` runs the unit suite against an in-memory simulator.

## Notes

- **Public by design.** Balances, transfers, and ownership are visible on-chain; this standard makes no privacy guarantee.
- **No post-issuance control.** Once minted, coins are unconditional bearer instruments: no freeze, pause, or clawback at this layer.
- **Identity is the color.** A wallet must recompute `tokenType(domain, issuer)` and reject metadata whose color does not match.
- **Burning is native.** To burn, a holder spends their UTXO to the all-zeroes `UserAddress` (a normal wallet transfer whose recipient is 32 zero bytes), which no key can sign for; the contract is not involved. There is no burn circuit and no stdlib burn-address primitive yet. Burned supply is read from the live UTXO set.
- **Authorization is out of scope, and open issuance is a real configuration.** These examples let anyone mint on purpose, which suits open-contribution and game-style tokens. Restricting who may mint is a separate policy composed over the mint circuit, expected to be its own proposal.

## License

Apache-2.0.
