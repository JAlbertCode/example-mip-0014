# MIP-0014 verification on Preview

Run on Midnight Preview (network id `preview`, node `2.1.300-7de85eaf`, runtime spec version `2001100`) on 2026-12-16.
Every transaction below is real and on Preview, with proofs from a local proof server; the rejected calls (rows 12 and 18 to 20) failed when their circuits ran against the issuers' Preview state, so no transaction could be built.
No `--skip-zk` build, mock or simulator was used as evidence.

- Toolchain: the [compatibility matrix](https://docs.midnight.network/relnotes/support-matrix) as of 2026-12-04: Compact 0.37.0 (language 0.29), `@midnight-ntwrk/compact-runtime` 0.22.0, Midnight.js 6.0.0 (`@midnightntwrk/midnight-js`), wallet SDK 2.0.1, `@midnightntwrk/ledger-v9` 1.0.2, Node 22.
- Proof server: Docker `midnightntwrk/proof-server:9.0.2`, local.
- Build: `npm ci`, `npm run compile` (compiler pinned to 0.37.0, with proving keys; a rebuild gives byte-identical verifier keys), `npm test` (17 tests passing).
- Scripts: [`scripts/verify.ts`](scripts/verify.ts) (`npm run verify`) and [`scripts/supply.ts`](scripts/supply.ts) (`npm run supply -- <issuer>`).

Transaction hashes are as reported by the Preview indexer (`https://indexer.preview.midnight.network/api/v4/graphql`). Any of them can be looked up on a Preview explorer such as <https://preview.midnightexplorer.com/>.

## Wallets

Test-only wallets created for these verification runs on 2026-11-25 (seeds in a git-ignored `.env`). Wallet A pays every fee and was funded from the Preview faucet; B and C only receive tokens. E is owned by an ECDSA key: it uses C's seed with the ECDSA scheme, which derives a different `UserAddress`, and it holds no NIGHT or DUST.

| Wallet | `UserAddress` (hex) | Bech32m |
|---|---|---|
| A | `96328c66a1b87851c1347a7ae130a2bc0a9cbd1fc1ffd40ce3d1fd30cdfa555c` | `mn_addr_preview1jcegce4phpu9rsf50fawzv9zhs9fe0glc8lagr8r687npn0624wqfnftf8` |
| B | `c8c7b9b33aad1c20d667ecede05e926815f0b89686954a4ad9c698d71ab72a2b` | `mn_addr_preview1errmnve645wzp4n8ank7qh5jdq2lpwyks6255jkec6vdwx4h9g4sarxg0f` |
| C | `72949c2251e6dbfc7d0c8da5c92035eade5bbe77ebec5692ef14aed074ab7c2e` | `mn_addr_preview1w22fcgj3umdlclgv3kjujgp4at09h0nha0k9dyh0zjhdqa9t0shqkj5lwn` |
| E (ECDSA) | `057a249655dc885dc57423c61ed33cc3260f739a061c5b06b77b918bb2406dd7` | `mn_addr_preview1q4azf9j4mjy9m3t5y0rpa5eucvnq7uu6qcw9kp4h0wgchvjqdhts4g5h39` |
| Burn | `0000000000000000000000000000000000000000000000000000000000000000` | `mn_addr_preview1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqcrwedj` |

| Setup step (2026-11-25, reused by this run) | Transaction | Block |
|---|---|---|
| Faucet funding of A (5,000 tNIGHT) | `8f7e9acdf2f1df50a918205555e3d118c304a1f6c13ad6012504c4e8d809ea63` | 261681 |
| A's NIGHT registered for DUST | `cb9c90ed63d4b4d42ce32111aa55f0dfdf0eba76e25ffdd055bc09323331e550` | 261744 |

## Contracts and tokens

| Contract | Address | Domain | Color (MIP-0018 kind 2) |
|---|---|---|---|
| Fixed-supply issuer | `ce24a068068105650b129ebe09fca6e5b7c7bba541dd044d0a359c39f78ba46e` | `pad(32, "mip-0014:example-fixed")` | `d03e4e60d290eb15597415b90445e353e0afe4b08ba9ae73d7bb158dae81163b` |
| Mintable issuer | `a5828f0c8991d43048d487dfd5b2614cff83686a69d96549853fc34061bd29ee` | `pad(32, "mip-0014:example-mintable")` | `9ba034ee375d37b099cc62077a4cf882cb9caf0a144247cf1d9a8a4d84bfc60a` |
| Token reader (test only, [`scripts/contracts/TokenReader.compact`](scripts/contracts/TokenReader.compact)) | `bdf695d376f042abc529c9757e6aa96cda95da5f87a66b774e4e91a0928688ff` | | |
| Token holder (test only, [`scripts/contracts/TokenHolder.compact`](scripts/contracts/TokenHolder.compact)) | `1923bb2232e4b5578926305aa2e407904da18cfc5c9133e68a5cf2451b6506be` | | |

## Transactions

| # | Step | Transaction | Block | Result |
|---|---|---|---|---|
| 1 | Deploy fixed-supply issuer (supply 1,000,000 to A) | `ef9aaaab672a257e0728631b11e4908b23dd29ca6c638be59363b18c30310755` | 575580 | |
| 2 | Fixed: freeze, right after deploy (replace authority with empty committee, threshold 1) | `e154a9ee002888e112e167ef095a2efe24a02a32a13d180e1d1a1714defb60ce` | 575583 | Indexer shows committee `[]`, threshold 1, counter 1 |
| 3 | Fixed: `publishMetadata()` | `b34447adb4bc090788244711c7c509efcf114f685aba02079354df649c421a17` | 575590 | One MIP-0018 `Misc` event (`mip-0018:token-metadata[v1]`), before the first mint |
| 4 | Fixed: `mintSupply()` | `0577f49d0bb28e778f7b902586d9d2e7011b2890bdfe2cf80c3aa148bd66ca0e` | 575594 | 1,000,000 of `d03e4e60…` to A |
| 5 | Fixed: `tokenColor()` | `c26b8b6d1cf59e50d7877b6ef676acac4f9661dbc766c8c7e1002be514555f53` | 575597 | Returned `d03e4e60…`, the color minted in row 4 |
| 6 | Fixed: `decimals()` | `234387fb190b378ba44cb46c939ccecbded147bca55588b3d7170d36f376a635` | 575600 | Returned 0, the decimals in its metadata event |
| 7 | Deploy token reader contract | `2c7ad4977fa2fcfe8657167e6e727ab5fa1e588f093015101ee003bb898aa5f3` | 575603 | |
| 8 | Reader: `read(fixed issuer)`, which calls the issuer's `tokenColor()` and `decimals()` in-circuit | `7acc10204b9b38a78a5dcaca0261a24ee3c0b4a503e34ed528121ed553498cf5` | 575607 | One transaction calling `read`, `tokenColor` and `decimals`; the reader stored `d03e4e60…` and 0 |
| 9 | Fixed: maintenance update (insert verifier key `mintAgain`) signed by the former deployer key | not included | | Node rejected it: `1010: Invalid Transaction: Custom error: 134` = `MalformedError::KeyNotInCommittee` |
| 10 | Same update, unsigned | not included | | Node rejected it: `1010: Invalid Transaction: Custom error: 136` = `MalformedError::ThresholdMissed` |
| 11 | Deploy mintable issuer | `3d0706c2a25b140cd4a585f2c9472ae33aa5182e1f1e29a93606ddd8304f707d` | 575611 | |
| 12 | Mintable: `mint(A, 1)` before its metadata | not built | | `failed assert: metadata not published` |
| 13 | Mintable: `publishMetadata()` | `3258d181a6e9717b3007bb77370778b6785567e80c92bd84179893b8876c871b` | 575619 | One MIP-0018 `Misc` event, before the first mint |
| 14 | Mintable: `mint(A, 500)` | `0306eb50e4d41cdb786b91078dad979201aa477cced6b31652c0f950ab0d79ae` | 575623 | 500 of `9ba034ee…` to A |
| 15 | Mintable: `tokenColor()` | `85edebc8f2d5a8306ab51636308ee65be4a28a8bf9979bfbaaf44e392a08c493` | 575627 | Returned `9ba034ee…`, the color minted in row 14 |
| 16 | Mintable: `decimals()` | `fd53870f20d56630ba0c642bbbf713677d310e43ef3a22f93d240b8d4d22e9c3` | 575630 | Returned 2, the decimals in its metadata event |
| 17 | Mintable: later `mint(B, 250)` | `8a529d298e1cc507383acaeb7ce51352a7d0f3a62d25b22014311e9f31745325` | 575634 | 250 to B |
| 18 | Mintable: `mint(zero UserAddress, 1)` | not built | | `failed assert: mint to the zero address` |
| 19 | Mintable: `mint(A, 0)` | not built | | `failed assert: mint of zero` |
| 20 | Mintable: second `publishMetadata()` | not built | | `failed assert: metadata already published` |
| 21 | Wallet-to-wallet transfer A → B, 100,000 `d03e4e60…` | `21dedba3cca27553f91f1ff9fa5168bab6d728423175377690cacf982f44986f` | 575637 | `SUCCESS`, 0 contract actions |
| 22 | Multi-recipient transfer A → B 50,000 and A → C 25,000, one transaction | `5b585fbd9bdfce86009cff98aa867374cb67f28b2ac82176d66e5d73c031c571` | 575640 | `SUCCESS`, 0 contract actions |
| 23 | Transfer A → E (ECDSA-owned), 20,000 `d03e4e60…` | `5c3280fad80027b9c2b629c81a86745211c8d97cd4c6a652747c516988d2f998` | 575643 | `SUCCESS`, 0 contract actions |
| 24 | Transfer E → B, 5,000 `d03e4e60…`, signed by E with ECDSA; A adds only the DUST fee | `becb45b518b7b4978ceffda35e4e7d3ad839e31a63932daaa1628a8e6d9eccf7` | 575646 | `SUCCESS`, 0 contract actions |
| 25 | Deploy token holder contract | `ecc38334f11fdf10ad50524cc19d76364224c477e9dd76d69e4a7c0b31e176b9` | 575655 | |
| 26 | Transfer into a contract: A → holder, 30,000 `d03e4e60…` (`deposit`, `receiveUnshielded`) | `6f1d22ee55ddf963dd16c01b357c963175b1f461dbc17687a0b781e4ed91e4ab` | 575658 | Holder's balance: 30,000 |
| 27 | Burn: A → all-zeroes `UserAddress`, 10,000 `d03e4e60…` | `8b428332edb24ead2763ca67d91e44c2009ff62c0ac44b2ca51889d15a3ba51e` | 575661 | `SUCCESS`, 0 contract actions; burned +10,000, outstanding and live −10,000 |
| 28 | Burn: A → all-zeroes `UserAddress`, 100 `9ba034ee…` | `ee60af083fa5ad7e9cc5f4a2600388eb1f72101bd9471a40204ed96beac77f46` | 575664 | `SUCCESS`, 0 contract actions; burned +100, outstanding and live −100 |
| 29 | Surplus: A spends a 765,000 `d03e4e60…` coin and takes back 764,000, with no other output of the color | `3789a4811dba38652a8db86548858d213a5f8db6839f90be57a987ce21f30c96` | 575668 | `SUCCESS`, 0 contract actions; surplus 1,000, burned +1,000 |

Notes:

- **Frozen issuer (rows 9 and 10).** Midnight.js proved and balanced both updates, and the node refused them at submission, so they have no transaction hash. Error codes 134 and 136 map to ledger errors in midnight-node's `ledger/src/ledger_9/types.rs` (`KeyNotInCommittee => 134`, `ThresholdMissed => 136`). After both rejections the indexer still showed committee `[]`, threshold 1, counter 1. The freeze in row 2 went through the same submission path and succeeded.
- **Order.** The fixed-supply issuer was frozen right after deploy (row 2), before its metadata and its `mintSupply()`. `verify.ts` checks that the indexer lists it as the issuer's only maintenance update, so the issuer is fixed-supply as MIP-0014 defines it; the updates in rows 9 and 10 were rejected. Each issuer published its metadata before its first mint.
- **Rejected calls (rows 12 and 18 to 20).** Each fails when Midnight.js executes the circuit for the call, before proving. The in-circuit assert means no valid proof exists for that input, so no transaction can be built or submitted. `mintSupply()` goes through the same `_mint` checks. The module records whether the token's metadata is published, so a mint fails until it is, and a second `publishMetadata()` fails.
- **Getters (rows 5, 6, 15 and 16).** Each is a call transaction, proved and accepted on Preview. The value is what Midnight.js computed running the circuit against the issuer's Preview state, and `verify.ts` checks it: `tokenColor()` against the color minted, `decimals()` against the decimals in the metadata event.
- **Getters called from another contract (rows 7 and 8).** A test-only reader contract, not part of the reference, declares the two getters as a contract type and calls both on the issuer it is given, storing what they return. Midnight.js ran the issuer's circuits through a module provider that maps the issuer's address to its compiled module, and the proof server proved all three calls with keys found by `nodeZkConfigRegistry`. The indexer lists the three calls in row 8, and a separate decode with ledger-v9 shows them in one intent. `verify.ts` reads the reader's state from Preview and checks that it holds the issuer's color and decimals. The issuer was already frozen.
- **Transfers and burns (rows 21 to 24, 27 and 28).** Each is built by the wallet SDK's `transferTransaction` from the color and the recipient `UserAddress` alone. The indexer reports no contract actions in each one, so the issuer was not involved. For each burn, `verify.ts` reads supply before and after and checks that burned rose and outstanding and live fell by the amount burned.
- **ECDSA holder (rows 23 and 24).** E's wallet built and signed its spend with `payFees: false`; A's wallet then added only DUST with `balanceFinalizedTransaction(..., { tokenKindsToBalance: ['dust'] })`, the "fee provided by another party" path in the MIP. `verify.ts` decodes row 24 with ledger-v9 and checks that every input of the color is ECDSA-owned and every signature ECDSA. A separate decode with ledger-v9, outside `verify.ts`, shows E's 20,000 input in segment 1, owned by an ECDSA key and signed with ECDSA (secp256k1), with outputs of 5,000 to B and 15,000 back to E, and A's DUST spend alone in segment 2.
- **Transfer into a contract (row 26).** A contract receives unshielded tokens only through a circuit that calls `receiveUnshielded`, so the test uses a one-circuit holder contract that is not part of the reference. A separate decode shows A's wallet balanced the call by spending one 805,000 coin and taking 775,000 back as change.
- **Surplus (row 29).** Wallets always add change, so `verify.ts` builds this one with ledger-v9 directly, and A's wallet balances only the DUST fee and signs. A separate decode with ledger-v9 shows a 765,000 input and a 764,000 output to A in segment 1 and A's DUST spend alone in segment 2. The ledger accepted the 1,000 left over, and no output or contract balance holds it.
- **Earlier runs the same day** are not used: one stopped when this machine's disk filled, one stalled on a wallet that stopped syncing, one was stopped by hand because it tested an earlier version of the getters, and one passed before rows 7 and 8 were added. This run's wallets resumed from saved wallet state (see the README) instead of syncing from genesis. Preview's indexer sometimes answers a read with "Internal Server Error" or drops a websocket, so the scripts retry those failures on reads only, never on a submission, and log each retry. This run needed none. The DUST wallet's own indexer websocket closed twice after row 24, and the wallet SDK reconnected on its own.

## Metadata as a wallet reads it

The module builds each payload in-circuit from the issuer's sealed domain and decimals and the name and symbol written in the issuer. `verify.ts` does what a wallet would with a color: it reads the issuer's `Misc` events from the indexer, checks there is exactly one MIP-0018 event and that it came from the issuer's `publishMetadata()` transaction, checks that `tokenType(domainSep, issuer)` equals the color and that the kind is 2, and decodes the records and checks each against the issuer's values, its MIP-0018 value type, that it fits in the payload, and the zero padding after the last record.

| Color | name | symbol | decimals | standards |
|---|---|---|---|---|
| `d03e4e60…` (fixed) | MIP-0014 Fixed | MFIX | 0 | mip-0014 |
| `9ba034ee…` (mintable) | MIP-0014 Mintable | MMNT | 2 | mip-0014 |

## Supply from public ledger data

`npm run supply -- <issuer>` follows each color's coins from its mints:

- issued: the color's `unshieldedMints` effects (decoded with ledger-v9), counting a fallible transcript only if its segment succeeded;
- burned: the color's outputs to the all-zeroes `UserAddress`, plus any surplus: what a transaction takes in of the color (coins it spends or mints, and contract balances it reduces) beyond what it puts out (new coins, and contract balances it increases);
- outstanding: issued minus burned;
- live: the color's unspent outputs other than burn outputs, plus its balances in contracts.

The script stops rather than guess if a transaction it follows partly failed, including any action of a contract that has held the color, or if a contract has 500 or more actions, more than one indexer query returns; neither happened here. `verify.ts` checks that every unshielded mint by each issuer uses its one domain, checks each figure against the transactions above, checks that outstanding equals live, and checks that the live UTXOs of A, B, C and E (read separately from the indexer) plus the holder contract's balance add up to outstanding.

| Color | Issued | Burned | Outstanding | Live: A + B + C + E + holder contract |
|---|---|---|---|---|
| `d03e4e60…` (fixed) | 1,000,000 (row 4) | 11,000: 10,000 (row 27) + 1,000 surplus (row 29) | 989,000 | 764,000 + 155,000 + 25,000 + 15,000 + 30,000 = 989,000 |
| `9ba034ee…` (mintable) | 750 (rows 14, 17) | 100 (row 28) | 650 | 400 + 250 + 0 + 0 + 0 = 650 |

## Not covered by this run

These are MIP-0014 items outside the scope of this run:

- a transaction whose fallible segment mints or burns and fails;
- the Wallets and indexers integration test, which needs an independent wallet and indexer;
- transfers, a transfer into a contract and a surplus of the mintable token's color: they ran on the fixed-supply token's color only;
- a Mainnet deployment.
