# MIP-0014 verification on Preview

Run on Midnight Preview (network id `preview`, node `2.1.101`, protocol version `2001100`) on 2026-12-15.
Every result below comes from real transactions on Preview, with proofs from a local proof server.
No `--skip-zk` build, mock or simulator was used as evidence.

- Toolchain: the [compatibility matrix](https://docs.midnight.network/relnotes/support-matrix) as of 2026-12-04: Compact 0.37.0 (language 0.29), `@midnight-ntwrk/compact-runtime` 0.22.0, Midnight.js 6.0.0 (`@midnightntwrk/midnight-js`), wallet SDK 2.0.1, `@midnightntwrk/ledger-v9` 1.0.2, Node 22.
- Proof server: Docker `midnightntwrk/proof-server:9.0.2`, local.
- Build: `npm ci`, `npm run compile` (with proving keys), `npm test` (7 tests passing).
- Scripts: [`scripts/verify.ts`](scripts/verify.ts) (`npm run verify`) and [`scripts/supply.ts`](scripts/supply.ts) (`npm run supply -- <issuer>`).

Transaction hashes are as reported by the Preview indexer (`https://indexer.preview.midnight.network/api/v4/graphql`).

## Wallets

Test-only wallets created for this run (seeds in a git-ignored `.env`). Wallet A pays every fee and was funded from the Preview faucet; B and C only receive tokens. E is owned by an ECDSA key: it uses C's seed with the ECDSA scheme, which derives a different `UserAddress`, and it holds no NIGHT or DUST.

| Wallet | `UserAddress` (hex) | Bech32m |
|---|---|---|
| A | `96328c66a1b87851c1347a7ae130a2bc0a9cbd1fc1ffd40ce3d1fd30cdfa555c` | `mn_addr_preview1jcegce4phpu9rsf50fawzv9zhs9fe0glc8lagr8r687npn0624wqfnftf8` |
| B | `c8c7b9b33aad1c20d667ecede05e926815f0b89686954a4ad9c698d71ab72a2b` | `mn_addr_preview1errmnve645wzp4n8ank7qh5jdq2lpwyks6255jkec6vdwx4h9g4sarxg0f` |
| C | `72949c2251e6dbfc7d0c8da5c92035eade5bbe77ebec5692ef14aed074ab7c2e` | `mn_addr_preview1w22fcgj3umdlclgv3kjujgp4at09h0nha0k9dyh0zjhdqa9t0shqkj5lwn` |
| E (ECDSA) | `057a249655dc885dc57423c61ed33cc3260f739a061c5b06b77b918bb2406dd7` | `mn_addr_preview1q4azf9j4mjy9m3t5y0rpa5eucvnq7uu6qcw9kp4h0wgchvjqdhts4g5h39` |
| Burn | `0000000000000000000000000000000000000000000000000000000000000000` | `mn_addr_preview1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqcrwedj` |

| Setup step (2026-11-25, reused by this run) | Transaction | Block |
|---|---|---|
| Faucet funding of A (5,000 tNIGHT) | `8f7e9acdf2f1df50a918205555e3d118c304a1f6c13ad6012504c4e8d809ea63` | |
| A's NIGHT registered for DUST | `cb9c90ed63d4b4d42ce32111aa55f0dfdf0eba76e25ffdd055bc09323331e550` | 261744 |

## Contracts and tokens

| Contract | Address | Domain | Color (MIP-0018 kind 2) |
|---|---|---|---|
| Fixed-supply issuer | `034c77ca10675b85b5a64f4298c818ca4e55e0ea8de1be80048940a0155b761b` | `pad(32, "mip-0014:example-fixed")` | `b52a8a6554acdfab5b673a4c2932666775fa6738596e15a829c5267564c9c0dd` |
| Mintable issuer | `25f0e25b4fc7f3c959e08a974ebdfb0b0469e264e57ed2df67c31a2204f3971c` | `pad(32, "mip-0014:example-mintable")` | `0c8f3a68673bc46384d4659bcf356578c64ec35ca6b2e5574994e7f6a0b5d419` |
| Token holder (test only, [`scripts/contracts/TokenHolder.compact`](scripts/contracts/TokenHolder.compact)) | `9f2b4ef526d09463cd5d2708adcbe68cac63553725b40e945a146eb685d5848c` | | |

## Transactions

| # | Step | Transaction | Block | Result |
|---|---|---|---|---|
| 1 | Deploy fixed-supply issuer (supply 1,000,000 to A) | `265d4d7b9be2b8fadb689e1875fbafe913919d7063a9c7a59674f26affcf17a8` | 549564 | |
| 2 | Fixed: freeze, right after deploy (replace authority with empty committee, threshold 1) | `03b14f00d9ef070980b2b88618a0d2bbe9b9195199744a910aa073b450345055` | 549567 | Indexer shows committee `[]`, threshold 1, counter 1 |
| 3 | Fixed: `publishMetadata()` | `fc71a7565b5e76b360a347492faca532202f4416c4b6031a27f5e2edd0b2b55e` | 549573 | One MIP-0018 `Misc` event (`mip-0018:token-metadata[v1]`), before the first mint |
| 4 | Fixed: `mintSupply()` | `9ef8dfafa8991043b659ad6a2199a27e8c10790b6e13cf1828b95dfce09c01dc` | 549577 | 1,000,000 of `b52a8a65…` to A |
| 5 | Fixed: maintenance update (insert verifier key `mintAgain`) signed by the former deployer key | not included | | Node rejected it: `1010: Invalid Transaction: Custom error: 134` = `MalformedError::KeyNotInCommittee` |
| 6 | Same update, unsigned | not included | | Node rejected it: `1010: Invalid Transaction: Custom error: 136` = `MalformedError::ThresholdMissed` |
| 7 | Deploy mintable issuer | `ae85118c3b7b6e7757f34f6947c0407bff47990fe48e49457ba19d92518f5e33` | 549581 | |
| 8 | Mintable: `publishMetadata()` | `1ba9e81b8751e9c00ceb7bbe97271334da628f3a4e198180132f95a1412ec2ae` | 549586 | One MIP-0018 `Misc` event, before the first mint |
| 9 | Mintable: `mint(A, 500)` | `1a6d42d455d19c2effc517feee6fed9bcbdd5de25f8e5ce8de33273f0b9d71ac` | 549590 | 500 of `0c8f3a68…` to A |
| 10 | Mintable: later `mint(B, 250)` | `b59a947030602dad1dd56a53b74fc331b1e95ef8c1667cbe9532a21e4458bf9d` | 549594 | 250 to B |
| 11 | Mintable: `mint(zero UserAddress, 1)` | not built | | `failed assert: mint to the zero address` |
| 12 | Mintable: second `publishMetadata()` | not built | | `failed assert: metadata already published` |
| 13 | Wallet-to-wallet transfer A → B, 100,000 `b52a8a65…` | `2679f9a051ec20f77a008fcad5f078d634c54d4b48940b8957bce2e5898c0fb3` | 549597 | `SUCCESS`, 0 contract actions |
| 14 | Multi-recipient transfer A → B 50,000 and A → C 25,000, one transaction | `18869cabf065a53f633904ec091c5aa9af8644c5089b9301f68e038433eb424f` | 549600 | `SUCCESS`, 0 contract actions |
| 15 | Transfer A → E (ECDSA-owned), 20,000 `b52a8a65…` | `8434c8d605f15e013a0021554f928e61c9df2c0a37cb4a2641304d1c32d014ce` | 549603 | `SUCCESS`, 0 contract actions |
| 16 | Transfer E → B, 5,000 `b52a8a65…`, signed by E with ECDSA; A adds only the DUST fee | `80c67bb2503769810e788b4f87aa62f6baf6e84d49ffa886a4f532bf8d406df9` | 549607 | `SUCCESS`, 0 contract actions |
| 17 | Deploy token holder contract | `e5bc84ff9bac4dc1c4950db06d794e3774772e71af35f03c671f8880a2b27f6b` | 549611 | |
| 18 | Transfer into a contract: A → holder, 30,000 `b52a8a65…` (`deposit`, `receiveUnshielded`) | `621ea21d600e55592c2bd4be86015e05258652f917f31867c74b97c4c58353d0` | 549614 | Holder's balance: 30,000 |
| 19 | Burn: A → all-zeroes `UserAddress`, 10,000 `b52a8a65…` | `2c4a3be7325ccd69c7b8be68fa9abfa082bb73b209d1f1165b32395dc62d922c` | 549617 | `SUCCESS`, 0 contract actions |
| 20 | Burn: A → all-zeroes `UserAddress`, 100 `0c8f3a68…` | `e38f1c55efe3da73753b86fa0e34de5459be966dcf6806d8effc7fb749e97e7a` | 549621 | `SUCCESS`, 0 contract actions |

Notes:

- **Frozen issuer (rows 5 and 6).** Midnight.js proved and balanced both updates, and the node refused them at submission, so they have no transaction hash. Error codes 134 and 136 map to ledger errors in midnight-node's `ledger/src/ledger_9/types.rs` (`KeyNotInCommittee => 134`, `ThresholdMissed => 136`). After both rejections the indexer still showed committee `[]`, threshold 1, counter 1. The freeze in row 2 went through the same submission path and succeeded. Midnight.js's `replaceAuthority` accepts only one new key, so the freeze and both updates are built directly with ledger-v9 `MaintenanceUpdate` and submitted with Midnight.js `submitTx`.
- **Order.** The fixed-supply issuer was frozen right after deploy (row 2), before its metadata and its `mintSupply()`. The MIP requires the freeze no later than the one-shot mint, and `mintSupply()` is open to anyone. Each issuer published its metadata before its first mint.
- **Rejected calls (rows 11 and 12).** Both fail when Midnight.js executes the circuit for the call, before proving. The in-circuit assert means no valid proof exists for that input, so no transaction can be built or submitted. `mintSupply()` uses the same zero-recipient check. The module records each domain it has published, so a second `publishMetadata()` for the same token fails.
- **Transfers and burns (rows 13 to 16, 19 and 20).** Each is built by the wallet SDK's `transferTransaction` from the color and the recipient `UserAddress` alone. The indexer reports no contract actions in each one, so the issuer was not involved.
- **ECDSA holder (rows 15 and 16).** E's wallet built and signed its spend with `payFees: false`; A's wallet then added only DUST with `balanceFinalizedTransaction(..., { tokenKindsToBalance: ['dust'] })`, the "fee provided by another party" path in the MIP. Decoding row 16 with ledger-v9 shows E's 20,000 input in segment 1 with an ECDSA signature, and A's DUST spend in segment 2.
- **Transfer into a contract (row 18).** A contract receives unshielded tokens only through a circuit that calls `receiveUnshielded`, so the test uses a one-circuit holder contract that is not part of the reference. A's wallet supplied the 30,000 input when balancing the call.

## Metadata as a wallet reads it

The module builds each payload in-circuit from the issuer's stored domain and the name, symbol and decimals written in the issuer. `verify.ts` does what a wallet would with a color: it reads the issuer's `Misc` events from the indexer, checks there is exactly one MIP-0018 event, checks that `tokenType(domainSep, issuer)` equals the color and that the kind is 2, and decodes the records.

| Color | name | symbol | decimals | standards |
|---|---|---|---|---|
| `b52a8a65…` (fixed) | MIP-0014 Fixed | MFIX | 0 | mip-0014 |
| `0c8f3a68…` (mintable) | MIP-0014 Mintable | MMNT | 0 | mip-0014 |

Both events were also accepted by the decoder of the MIP-0018 reference implementation ([midnight-experiments/mip-0018](https://github.com/midnight-experiments/mip-0018) `packages/codec` `decodePayload`, commit `3252703`), with the same values.

## Supply from public ledger data

`npm run supply -- <issuer>` gets:

- issued: the color's `unshieldedMints` effects in the issuer's own transactions (decoded with ledger-v9);
- burned: the color's outputs to the all-zeroes `UserAddress`;
- outstanding: issued minus burned.

`verify.ts` checks each figure against the transactions above. It also checks that outstanding supply equals the live (unspent) UTXOs of A, B, C and E plus the contract balances of the issuer and the token holder.

| Color | Issued | Burned | Outstanding | Live: A + B + C + E + issuer + holder contract |
|---|---|---|---|---|
| `b52a8a65…` (fixed) | 1,000,000 (row 4) | 10,000 (row 19) | 990,000 | 765,000 + 155,000 + 25,000 + 15,000 + 0 + 30,000 = 990,000 |
| `0c8f3a68…` (mintable) | 750 (rows 9, 10) | 100 (row 20) | 650 | 400 + 250 + 0 + 0 + 0 + 0 = 650 |

## Not covered by this run

These are MIP-0014 items outside the scope of this run:

- `totalMinted`, which these issuers don't expose (optional in the MIP);
- a Preprod run (the Implementation Plan names Preview and Preprod; the Acceptance Criteria need one of them);
- a Mainnet deployment.
