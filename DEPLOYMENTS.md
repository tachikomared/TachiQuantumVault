# Deployments

Research release v0.2, experimental and unaudited. Four rounds of specification-based review by the owner; no external audit.

## Base mainnet (chain id 8453)

| | |
|---|---|
| Source | tag `v0.2.0-rc1`, commit `8d48298d83876e7eae524d0dbcf99022f80daa28` |
| Script | `script/Deploy.s.sol` (checks chain id 8453 and the verifier and sibling codehashes before broadcasting) |
| Deployer | `0x0059C6474D9A8F476a2F980dA09Fa5DED8979773` (fresh EOA, held gas only) |
| Funding tx | `0x1964c01ce94ebab1fb325d921145639266849758954a74e24e2ac41996995383` (0.0003 ETH, block 67065754) |
| Deploy tx | `0x51ab518726c2d8c60f920a1c755ad346dd82eb922f9b557d47c3bf2a86259f30` |
| Block | 67065851 |
| Gas used | 2,123,564 |

### Contracts

| Contract | Address | Runtime codehash |
|---|---|---|
| TachiQuantumVaultFactory | `0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4` | `0x3a97a108e83517bc305303d106f91cf936b6a4dc2fdeae474faf3c58d876574c` |
| TachiQuantumCell (implementation) | `0x55d39a40571A260517049BFcBC6D9d3c45389009` | `0xeddf7216d4f4794b3105a2c6db572bada684fb5d7ae1ea1c61cddfd945febc9a` |

The implementation is created by the factory constructor (factory nonce 1). Both on-chain codehashes equal the codehashes computed from the local build of the tag with the immutables filled in (`evidence/deploy/post_checks_raw.txt`, `evidence/deploy/dryrun2_raw.txt`).

Pinned external contracts (unchanged, checked by the script and by the constructors):

| | Address | Codehash |
|---|---|---|
| Quip SHRINCS verifier | `0xF2f9E6D692da41b089c3c261c41509669eEc5567` | `0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426` |
| Sibling | `0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864` | `0xe8d1cd0765874bac8238d6c8790c9916d0b2a332e5abe7fd50d8ecec48a71954` |

### Compiler settings

solc `0.8.35+commit.47b9dedd`, EVM `cancun`, `viaIR: true`, optimizer enabled with 10000 runs, `bytecodeHash: none`, `appendCBOR: false`. Built with forge `1.7.1-dev` (official v1.7.1 alpine_arm64 release build, sha256 matched the release digest). Constructor argument for both contracts: the verifier address. Standard JSON inputs used for verification: `evidence/deploy/factory_standard_input.json`, `evidence/deploy/cell_standard_input.json`.

### Post-deploy checks (read-only, `evidence/deploy/post_checks_raw.txt`)

- `factory.implementation()` = `0x55d39a40571A260517049BFcBC6D9d3c45389009`, 7,764 bytes of code
- `implementation.VERIFIER()` = `0xF2f9E6D692da41b089c3c261c41509669eEc5567`
- `implementation.FACTORY()` = `0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4`
- `implementation.SIBLING()` = `0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864`
- `initialize` on the implementation reverts with `NotFactory()` (`0x32cc7236`)

### Source verification

- Factory: [Basescan](https://basescan.org/address/0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4#code), verified
- Implementation: [Basescan](https://basescan.org/address/0x55d39a40571A260517049BFcBC6D9d3c45389009#code), verified
- Blockscout submission returned HTTP 403 for both; not verified there.

### Smoke test (`evidence/deploy/smoke_raw.txt`, `tools/smoke-base.mjs`)

One-time BIP-39 phrase (not published), keys via derivation v2 refs `0:0:4` and `1:0:0`, signatures from `tools/sign.mjs`, secrets on stdin. Cell `0x7EdF81Aee82C88977C48bCe77109C172C7890322`, commitment `0xa0bd472fdf1a720025837bcca69a0be39615d92be8b16041d816f11c747574f8`.

| Step | Tx | Block | Gas used |
|---|---|---|---|
| createCell | `0x70a01b544d23e85a5a36d098e19af68451fc093f81eef768f85528799a33e0db` | 67066625 | 229,197 |
| 0.00001 ETH into the Cell | `0x968521499bc8de4d0f6893e682fcd0021797bd010a86f5fdd0d9d7a3229428fc` | 67066634 | 23,724 |
| withdraw 0.00001 ETH back, leaf 1, minPayoutGas 200000 | `0x91a6a54e3b9278e115a9a50f6007d80a41258affc4f09b1d7384600b8a7a63b6` | 67066644 | 277,772 |

The withdraw emitted `Withdrawn` (topic `0x48f301e8…3064`), the Cell balance went back to 0 and its nonce to 1. Gas figures are whole-transaction gasUsed, not comparable with the execution-gas table in REPORT.md.

### Raw logs in `evidence/deploy/`

`build_raw.txt`, `dryrun_raw.txt` (first deployer, abandoned, never funded), `dryrun2_raw.txt` (this deployer), `broadcast_raw.txt`, `broadcast_run-latest.json`, `post_checks_raw.txt`, `smoke_raw.txt`.

Note: the first planned deployer `0x654E2E9237e9122C231f602A67B440CF4842c6c7` lost its key in a sandbox reset before it was funded; it holds nothing and was never used.
