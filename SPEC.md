# TachiQuantumVault: specification v0.2

Status: v0.1 written 2026-12-04; v0.2 2026-12-06 (round 3), first implemented on branch round3; the deployed code is tag `v0.2.0-rc1` (Base mainnet, 2026-12-07, see DEPLOYMENTS.md). Unaudited.

**Changes in v0.2** (owner decisions; everything else is unchanged from v0.1):

- Q1: `withdraw` signs `minPayoutGas`; bounds `PAYOUT_GAS_FLOOR..MAX_PAYOUT_GAS`; gas check before effects counts the 63/64 rule plus `PAYOUT_GAS_OVERHEAD` (sections 3.1, 4.0, 4.1).
- A1: the tree registry is replaced by a seed registry `seedSeen` over stateful `statefulPkSeed` and stateless `pkSeed`, in either role. Error `TreeAlreadySeen` is renamed `SeedAlreadySeen` (sections 3.1, 4.2-4.5, 5, 9).
- A2: the Cell constructor also checks the stateless sibling's address and codehash (`BadSibling`).
- Q9: floor 200,000, cap 5,000,000, overhead 100,000 kept.

- Q2 (approved 2026-12-05): `recover` rejects a new bundle whose stateful seed equals its new stateless `pkSeed` (`SeedAlreadySeen`, mirrors `initialize`); `rotateDigest` / `recoverDigest` revert `BadKeyLength` for a stateful key that is not 68 bytes.
- Q3 (approved 2026-12-05): `Withdrawn` / `WithdrawFailed` carry the nonce that was consumed (the signed value, before the increment).
- Q4 (approved 2026-12-05): the factory reverts `CellAlreadyExists` when the Cell for a commitment is already deployed.
- Approved 2026-12-06 after review: ERC-20 non-empty returndata shorter than 32 bytes counts as a failed payout (section 4.1).
- Approved 2026-12-06 after review: the initialization guard is a 3-state flag: uninitialized, active, locked (section 3.1).
Licence of this repo: AGPL-3.0-or-later.

**Honest scope.** The vault makes *moving the assets* require a post-quantum (hash-based) signature. It protects against a compromised wallet key (classical or quantum). It does **not** make Base, its sequencer, its bridge, or the tokens themselves post-quantum. Everything here is experimental and unaudited, and must be labelled that way in the README, the UI and every announcement. Never write "quantum-proof", "unhackable" or "audited".

---

## 1. What we are building

- One **Cell** per user: a small contract with its own address that holds ETH and ERC-20 tokens.
- A Cell is controlled only by a SHRINCS hash-based key (stateful one-time leaves plus a stateless recovery half). No ECDSA key controls a Cell. Any address may submit a signed action and pay the gas.
- A **Factory** deploys Cells as EIP-1167 minimal clones at a deterministic address derived from the user's first key commitment. Funds can be sent to that address before the Cell exists.
- Signature verification is delegated to Quip Network's already-deployed, immutable verifier. We call it; we do not copy its code into our contracts.

No owner, no admin, no pause, no fees, no upgrade path, no `delegatecall`, no `selfdestruct`, no generic `execute`.

## 2. External dependency: the verifier

| Item | Value |
|---|---|
| Verifier (SHRINCS256sKeccak V4), Base and Ethereum | `0xF2f9E6D692da41b089c3c261c41509669eEc5567` |
| Its runtime codehash | `0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426` |
| Stateless sibling it calls (SPHINCSPlusC256sKeccak) | `0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864` |
| Sibling runtime codehash | `0xe8d1cd0765874bac8238d6c8790c9916d0b2a332e5abe7fd50d8ecec48a71954` |
| Magic return value for "valid" | `0x024ad318` |
| `PROFILE_TAG()` | `keccak256("shrincs-256s-keccak")` |
| Source | `github.com/QuipNetwork/hashsigs-solidity` at `0b8a74bc63e727bc2fdbb492c94879a6b3b5f8b8` (AGPL-3.0-or-later) |

Interface (in this repository: `src/interfaces/IShrincsVerifierV4.sol`):

```solidity
function verify(bytes calldata key, bytes32 hash, bytes calldata signature) external view returns (bytes4);
function verifyStateless(bytes calldata key, bytes32 hash, bytes calldata signature) external view returns (bytes4);
```

Facts the design relies on (all from the reconnaissance brief handed over with this specification, which is not part of this repository; **re-verify each one against the source and on a Base fork before relying on it**):

1. `key` is exactly the 32-byte public-key commitment.
2. The verifier signs over `keccak256(abi.encodePacked(OP_TAG, uint32(1), commitment, hash))`. It adds **no** chain id, contract address or nonce. We must put those into `hash`.
3. It keeps **no state**. The same signature verifies forever. All replay and one-time-leaf protection is our job.
4. Stateful envelope = `abi.encode(PublicKey, Signature)`. The one-time leaf index is `signature.authPath.length`, in `1..maxSignatures`.
5. Stateless envelope = `abi.encode(PublicKey, SPHINCSPlusC.Signature)`, about 91.7 KB, about 1.66M gas plus calldata.
6. Invalid signature returns `0xffffffff`; a malformed envelope or out-of-gas **reverts**.
7. Stateful envelope size is `2752 + 32 * leaf` bytes, and verification cost grows with the leaf index.
8. It is not yet confirmed from our side that the verifier and the sibling have code on Base mainnet. Quip's own docs disagree with each other. This is the first thing to check (section 9, test F1). Update after implementation: the fork tests and the deployment checks in DEPLOYMENTS.md confirmed code at both addresses, with the pinned codehashes.

Key commitment (verify against `SHRINCS.sol` and the fixture):

```
commitment = keccak256(abi.encodePacked(
    "shrincs-public-key/", "shrincs-256s-keccak",
    statefulPublicKey,   // 68 bytes = statefulPkSeed(32) || statefulRoot(32) || maxSignatures(uint32, big-endian)
    pkSeed,              // 32 bytes, stateless half
    hypertreeRoot        // 32 bytes, stateless half
))
```

Tree identifiers (used for the "never reinstall" registry):

```
statefulTreeId  = keccak256(statefulPublicKey[0:64])              // seed || root, maxSignatures excluded
statelessTreeId = keccak256(abi.encodePacked(pkSeed, hypertreeRoot))
```

## 3. Contracts

### 3.1 `TachiQuantumCell` (implementation, used through clones)

Immutables (live in the implementation's bytecode, visible to clones):

- `VERIFIER` (address): constructor argument.
- `FACTORY` (address): `msg.sender` of the constructor.

Constructor must revert unless:

- `VERIFIER.code.length > 0` and `VERIFIER.codehash == 0xe9319929…8426` (constant in our code),
- `IShrincsVerifierV4(VERIFIER).PROFILE_TAG() == keccak256("shrincs-256s-keccak")`,
- (v0.2) `SIBLING.code.length > 0` and `SIBLING.codehash == 0xe8d1cd07…1954`, with `SIBLING = 0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864` (constants in our code); otherwise revert `BadSibling`.

The constructor also locks the implementation itself so it can never be initialized. (v0.2) The guard is one 3-state flag: `UNINITIALIZED` (a fresh clone), `ACTIVE` (after `initialize`), `LOCKED` (the implementation, set in its constructor). `initialize` requires `UNINITIALIZED`; every action requires `ACTIVE`, so the implementation can neither be initialized nor used.

Constants:

- `MAX_BUDGET = 256`: largest allowed `maxSignatures` for any installed stateful key.
- `PAYOUT_GAS_FLOOR = 200_000`: smallest allowed signed `minPayoutGas` (see 4.1).
- `MAX_PAYOUT_GAS = 5_000_000`: largest allowed signed `minPayoutGas`.
- `PAYOUT_GAS_OVERHEAD = 100_000`: gas reserved for everything between the gas check and the payout call.
- `MAGIC = 0x024ad318`.

Storage (per Cell):

| Name | Type | Meaning |
|---|---|---|
| `commitment` | `bytes32` | current key commitment |
| `statelessPkSeed`, `statelessRoot` | `bytes32` | stateless half of the current bundle |
| `maxSignatures` | `uint32` | budget of the current stateful key |
| `epoch` | `uint64` | key generation, starts at 1, +1 on every rotate or recover |
| `nonce` | `uint64` | action counter, starts at 0, +1 on every consumed signature |
| `recoveryCount` | `uint64` | number of successful `recover` calls |
| `usedLeaf` | `mapping(uint64 epoch => mapping(uint256 word => uint256 bits))` | one-time-leaf bitmap |
| `seedSeen` | `mapping(bytes32 seed => bool)` | every stateful `statefulPkSeed` and every stateless `pkSeed` this Cell has ever installed, in either role; append-only |

Functions:

```solidity
function initialize(bytes calldata statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot) external; // FACTORY only, once

function withdraw(
    address token,            // address(0) = ETH
    address to,
    uint256 amount,
    uint32 minPayoutGas,      // v0.2: signed; PAYOUT_GAS_FLOOR..MAX_PAYOUT_GAS
    uint64 deadline,
    ShrincsTypes.PublicKey calldata pk,
    ShrincsTypes.Signature calldata sig
) external returns (bool paid);

function rotateKey(
    bytes calldata newStatefulPublicKey,   // 68 bytes
    uint64 deadline,
    ShrincsTypes.PublicKey calldata pk,
    ShrincsTypes.Signature calldata sig
) external;

function recover(
    bytes calldata newStatefulPublicKey,   // 68 bytes
    bytes32 newPkSeed,
    bytes32 newHypertreeRoot,
    uint64 deadline,
    bytes calldata statelessEnvelope       // abi.encode(PublicKey, SPHINCSPlusC.Signature)
) external;

receive() external payable;

// views
function domainSeparator() external view returns (bytes32);
function withdrawDigest(address token, address to, uint256 amount, uint32 minPayoutGas, uint64 deadline) external view returns (bytes32);
// (v0.2) rotateDigest and recoverDigest revert BadKeyLength if the new stateful key is not 68 bytes.
function rotateDigest(bytes calldata newStatefulPublicKey, uint64 deadline) external view returns (bytes32);
function recoverDigest(bytes calldata newStatefulPublicKey, bytes32 newPkSeed, bytes32 newHypertreeRoot, uint64 deadline) external view returns (bytes32);
function isLeafUsed(uint64 epoch_, uint32 leaf) external view returns (bool);
function state() external view returns (bytes32 commitment_, uint64 epoch_, uint64 nonce_, uint32 maxSignatures_, uint64 recoveryCount_);
```

All three state-changing actions are `nonReentrant` and may be called by anyone.

### 3.2 `TachiQuantumVaultFactory`

```solidity
constructor(address verifier);   // deploys the Cell implementation: new TachiQuantumCell(verifier)
function implementation() external view returns (address);
function commitmentOf(bytes calldata statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot) external pure returns (bytes32);
function predictCell(bytes32 commitment) external view returns (address);
function createCell(bytes calldata statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot) external returns (address cell);
```

- `createCell` computes the commitment, deploys an EIP-1167 clone with `CREATE2` and `salt = commitment`, then calls `initialize`. It reverts if the Cell already exists.
- Anyone may call it. Front-running is harmless: every initialization parameter is fixed by the commitment.
- No storage besides the implementation address. No owner.

## 4. Behaviour

### 4.0 Digests

```
DOMAIN_TAG = keccak256("TachiQuantumVault.Cell.v1")
domain     = keccak256(abi.encode(DOMAIN_TAG, block.chainid, address(this)))     // computed at call time, never cached

WITHDRAW_TYPEHASH = keccak256("Withdraw(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,address token,address to,uint256 amount,uint32 minPayoutGas,uint64 deadline)")
ROTATE_TYPEHASH   = keccak256("Rotate(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,bytes32 nextCommitment,uint64 deadline)")
RECOVER_TYPEHASH  = keccak256("Recover(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,bytes32 nextCommitment,uint64 deadline)")

digest = keccak256(abi.encode(TYPEHASH, domain, commitment, epoch, nonce, ...fields))
```

`commitment`, `epoch` and `nonce` are the Cell's current values. `nextCommitment` is computed on-chain from the supplied new key parts (for `rotateKey`: new stateful key plus the stored stateless half).

### 4.1 `withdraw`: exact order

1. Reentrancy guard. Revert if not initialized.
2. Revert `BadRecipient` if `to == address(0)` or `to == address(this)`; revert `BadPayoutGas` if `minPayoutGas < PAYOUT_GAS_FLOOR` or `minPayoutGas > MAX_PAYOUT_GAS`; revert `Expired` if `deadline == 0` or `block.timestamp > deadline`.
3. `leaf = sig.authPath.length`. Revert if `leaf == 0`, `leaf > maxSignatures`, or the bit for `(epoch, leaf)` is set.
4. Compute the withdraw digest. Call `VERIFIER.verify(abi.encodePacked(commitment), digest, abi.encode(pk, sig))`. Revert `InvalidSignature` unless it returns `MAGIC`. Let verifier reverts bubble up.
5. Revert `InsufficientGas` if `gasleft() < minPayoutGas + ceil(minPayoutGas / 63) + PAYOUT_GAS_OVERHEAD`, so that the payout call can be forwarded at least `minPayoutGas` under the 63/64 rule.
6. **Effects:** set the leaf bit, `nonce += 1`.
7. **Interaction:** pay out. **A failed payout does not revert.** Emit `Withdrawn` and return `true` on success, or emit `WithdrawFailed` and return `false` on failure. Either way the leaf and nonce stay consumed.

Payout rules:

- ETH: `to.call{value: amount}("")`.
- ERC-20: low-level `call` of `transfer(to, amount)`. Success means: the call succeeded, **and** `token.code.length > 0`, **and** returndata is empty, or is at least 32 bytes and its first word equals 1 (`true`). (v0.2) Non-empty returndata shorter than 32 bytes, `false`, or any other first word counts as failure.
- Never copy unbounded returndata (read at most 32 bytes).

Why step 7 does not revert: a signature that reaches the chain is public. If the transaction reverted after verification, the leaf would stay unused on-chain while its signature is public, and a client that later signs a *different* message at that leaf weakens the one-time signature (Oak audit finding #23 against Quip's own SDK). With this rule, a valid signature that lands always burns its leaf.

Why step 5 exists: without it, a third party who sees the signature could submit it with just enough gas to verify but not to pay out, burning the leaf without paying. Because `minPayoutGas` is signed, the submitter cannot push the payout below the value the signer chose: an under-gassed submission reverts as a whole and nothing is consumed; resubmitting the same signature is safe. Residual: if the signer chooses a `minPayoutGas` lower than the recipient or token needs, the payout can still fail with the leaf consumed. Clients must sign a value that covers the recipient (smart wallets) and the token.

Why typed `pk`/`sig` parameters and re-encoding with `abi.encode`: the verifier's own decoder accepts several byte encodings of one signature. Taking typed structs and re-encoding them canonically guarantees that the leaf we mark is the leaf the verifier checks. **Never key anything on the raw envelope bytes or their hash.**

### 4.2 `rotateKey`

Authorized by a stateful signature of the **current** key over the rotate digest.

1. Guard, initialized, deadline checks as in 4.1.
2. `newStatefulPublicKey.length == 68`; its `maxSignatures` in `1..MAX_BUDGET`; `seedSeen[statefulPkSeed(new)] == false`, else `SeedAlreadySeen`. Checking the seed, not the tree id, also catches the same seed with a different `maxSignatures` (same leaf secrets, different root).
3. Leaf checks, digest, `verify`, as in 4.1 steps 3 and 4.
4. Effects: set the leaf bit (old epoch); `seedSeen[newStatefulPkSeed] = true`; `commitment = nextCommitment`; `maxSignatures = new budget`; `epoch += 1`; `nonce += 1`.
5. Emit `KeyRotated(oldCommitment, newCommitment, newEpoch)`.

The stateless half is carried forward unchanged.

### 4.3 `recover`

Authorized by a **stateless** signature of the current bundle over the recover digest. This is the path for a lost device, lost leaf bookkeeping or an exhausted budget.

1. Guard, initialized, deadline checks.
2. New stateful key: 68 bytes, budget in `1..MAX_BUDGET`, `seedSeen[statefulPkSeed(new)] == false`.
3. New stateless half: `seedSeen[newPkSeed] == false`, and `newPkSeed != statefulPkSeed(new)`; otherwise `SeedAlreadySeen`. It differs from the current one because the current one was registered at install.
4. Compute `nextCommitment` and the recover digest. Call `VERIFIER.verifyStateless(abi.encodePacked(commitment), digest, statelessEnvelope)`. Require `MAGIC`.
5. Effects: register both new seeds; install the new bundle (`commitment`, `statelessPkSeed`, `statelessRoot`, `maxSignatures`); `epoch += 1`; `nonce += 1`; `recoveryCount += 1`.
6. Emit `Recovered(oldCommitment, newCommitment, newEpoch)`.

Each stateless tree authorizes at most one recovery, because recovery always replaces it.

### 4.4 `initialize`

- Only `FACTORY`, only once.
- `statefulPublicKey.length == 68`, budget in `1..MAX_BUDGET`.
- Register both seeds in `seedSeen` (revert `SeedAlreadySeen` if `statefulPkSeed == pkSeed`).
- Set `commitment`, stateless half, `maxSignatures`, `epoch = 1`, `nonce = 0`.

### 4.5 Events and errors

Events: `CellCreated(address cell, bytes32 commitment)` (factory), `Withdrawn(address token, address to, uint256 amount, uint32 leaf, uint64 nonce)`, `WithdrawFailed(address token, address to, uint256 amount, uint32 leaf, uint64 nonce)`, `KeyRotated`, `Recovered`. (v0.2) In `Withdrawn` / `WithdrawFailed`, `nonce` is the nonce consumed by that withdrawal (the signed value, before the increment).

Custom errors: `NotInitialized`, `AlreadyInitialized`, `NotFactory`, `BadRecipient`, `Expired`, `BadLeaf`, `LeafUsed`, `InvalidSignature`, `InsufficientGas`, `BadPayoutGas`, `BadKeyLength`, `BadBudget`, `SeedAlreadySeen`, `BadVerifier`, `BadSibling`. Factory: `CellAlreadyExists` (v0.2).

## 5. Invariants (each needs at least one test)

1. Within an epoch, a leaf is accepted at most once.
2. `nonce` only increases, by exactly 1 per consumed signature.
3. A signature is valid only for one chain id, one Cell address, one commitment, one epoch and one nonce.
4. A seed (stateful `statefulPkSeed` or stateless `pkSeed`) that was ever installed in a Cell can never be installed in that Cell again, in either role, with any root or budget (Oak finding #9).
5. No installed stateful key has a budget above `MAX_BUDGET` (Oak finding #24).
6. After a valid `withdraw` signature lands, its leaf is consumed whether or not the payout succeeded.
7. Nothing except a valid signed action changes `commitment`, `epoch`, `nonce`, the bitmap or the registry.
8. There is no code path with `delegatecall`, `selfdestruct`, or a call to an arbitrary target with arbitrary data.
9. The Cell never holds an ECDSA authority: `msg.sender` is never used for authorization (except `FACTORY` in `initialize`).

## 6. Known limits (must be in README and THREAT_MODEL)

- Unaudited code. The verifier we call was audited by Oak Security (report dated 2026-09-24), but its repository still describes itself as not production-ready, and our own contracts are new.
- The network is not post-quantum: Base's sequencer, bridge and Ethereum's consensus use classical cryptography. If those are broken, the vault does not help.
- The gas payer is an ordinary account. It cannot steal, but a sequencer or relayer can censor.
- Losing the seed phrase means losing the assets. There is no backdoor.
- ERC-721 and ERC-1155 are not supported in v1. NFTs sent to a Cell cannot be withdrawn.
- Fee-on-transfer and rebasing tokens work only as far as a plain `transfer` works for them.
- Tokens that can blacklist or pause may refuse the transfer; the signature is then consumed and the user signs again.
- One key must never be used on two chains or two factories (Oak finding #8). The contract cannot enforce this; the client must derive keys per chain and per factory (section 8).
- Signing two different messages at the same leaf weakens the key. The client must reserve a leaf durably before signing (section 8).

## 7. Out of scope for v1

Website, NFT support, batching, fees, gas sponsorship, account-abstraction integration, multi-chain deployment, any token launch.

## 8. Client rules (needed for test tooling now, for the website later)

- Signer: `@quip.network/hashsigs-wasm` 0.2.1, subpath `/256s-keccak` (AGPL-3.0-or-later). `keygen(seed32, maxSignatures)` is deterministic. `signAtLeaf(digest, keys, leaf)` returns the stateful envelope and applies the verifier's own binding. Use `signAtLeaf`, never the auto-advancing `sign`.
- Budget: 256 per stateful key. Rotate when leaf 255 has been used, keeping the last leaf for the rotation itself.
- Leaf reservation: before signing, durably record `(commitment, epoch, leaf)` as used. Never sign a different message at a reserved leaf, including after a failed or expired transaction. The on-chain bitmap is only a lower bound.
- With no local reservation record (new device), the safe default is `recover` to a fresh bundle, then continue from leaf 1.
- Key derivation must fold in the chain id and the factory address, the stateful key index (`epoch - 1` if keys are derived sequentially) and the stateless index (`recoveryCount`), so that the phrase plus on-chain state is enough to rebuild the current key. The exact derivation path is an open item: propose one in `QUESTIONS.md`. It must allow a bundle whose stateful half and stateless half come from different indices (Quip's SDK calls this a grafted bundle, `deriveKeyPair` in `ethereum-sdk/src/v1/shrincs/shrincsSigner.ts`).
- Always check that the derived commitment equals the on-chain `commitment` before signing.

## 9. Test plan (acceptance criteria)

Use Foundry. For signatures in tests use the in-Solidity test signers from hashsigs-solidity (`test/helpers/SHRINCSTestSigner.sol`, `SHRINCSStatelessVectorSigner.sol`), or `ffi`/fixtures generated with the wasm signer. Remember that the raw message a low-level signer takes is the verifier's bound hash from section 2, fact 2, not our digest.

Unit and integration (local verifier deployed from source; etch the sibling's code at its pinned address for stateless tests):

- U1 withdraw ERC-20 and ETH happy path; state and events correct.
- U2 replay of the same signature fails.
- U3 a second, different message at an already-used leaf fails with `LeafUsed`.
- U4 changing any of token, to, amount, deadline invalidates the signature.
- U5 a signature for Cell A fails on Cell B; a signature fails after `vm.chainId` changes.
- U6 expired deadline, zero deadline, zero recipient, self recipient revert.
- U7 leaf 0 and leaf above budget revert.
- U8 `createCell` with budget above 256 or with a 67/69-byte stateful key reverts.
- U9 rotate: new key works, old key and old signatures fail, bitmap starts fresh.
- U10 rotating back to any previously installed seed reverts (`SeedAlreadySeen`), including with a different `maxSignatures`, and an old stateful seed offered as a new stateless half, in `rotateKey` and `recover`.
- U11 recover: installs a fresh bundle; replaying the same recovery fails; reusing an old stateless tree fails; old stateful signatures fail.
- U12 tokens: reverting token, token returning `false`, token with no return value (USDT style), fee-on-transfer token, non-contract token address, returndata bomb. Check `paid`, events, and that the leaf is consumed in every case.
- U13 reentrancy from a malicious ETH recipient and from a malicious token is blocked.
- U14 gas floor: a call with too little gas reverts as a whole and consumes nothing; the same signature then succeeds with enough gas.
- U15 factory: predicted address equals deployed address; second `createCell` reverts; wrong key parts give a different address; funds sent before creation are withdrawable after.
- U16 constructor rejects a verifier with the wrong codehash or wrong profile tag.
- U17 the implementation contract cannot be initialized or used directly.
- U18 fuzz: amounts, recipients, leaf order (leaves may be used in any order).
- U19 invariant tests for section 5, items 1, 2, 4 and 7.

Fork tests against Base mainnet:

- F1 verifier and sibling have code; both codehashes equal the pins; `PROFILE_TAG` matches. **If this fails, stop and report. Do not substitute another verifier.**
- F2 full flow on the fork: create Cell, fund, withdraw, rotate, recover.

Reports:

- Gas for `createCell`, `withdraw` at leaves 1, 128 and 256, `rotateKey`, `recover`, with calldata sizes.
- Coverage. Target: every branch of the Cell.
- Static analysis (Slither or equivalent) output, with each finding answered.
