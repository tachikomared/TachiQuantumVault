// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity ^0.8.28;

/// @title IShrincsVerifierV4
/// @notice Our own re-declaration of the external ABI of Quip Network's deployed
/// SHRINCS256sKeccak V4 verifier (0xF2f9E6D692da41b089c3c261c41509669eEc5567 on
/// Base and Ethereum). Written from the ABI only, not copied from the AGPL
/// source. The ERC-7913 `verify` signature is the public EIP-7913 interface.
/// @dev key       = exactly 32 bytes: the SHRINCS publicKeyCommitment (any other length -> 0xffffffff).
///      hash      = caller digest; the verifier signs over
///                  keccak256(OP_TAG || uint32(1) || commitment || hash).
///      signature = abi.encode(PublicKey, Signature) for verify / verifyAndAttest,
///                  abi.encode(PublicKey, SPHINCSPlusC.Signature) for verifyStateless.
///      Returns 0x024ad318 on success, 0xffffffff on invalid; malformed envelopes and OOG REVERT.
///      Checked against hashsigs-solidity rev 0b8a74bc, contracts/SHRINCSVerifier.sol and
///      contracts/SHRINCS256sKeccak.sol (see REPORT.md, Step 0).
interface IShrincsVerifierV4 {
    /// @notice Stateful (one-time leaf) verification. Keeps no state.
    function verify(bytes calldata key, bytes32 hash, bytes calldata signature) external view returns (bytes4);

    /// @notice Stateless (SPHINCS+C) verification, delegated to the pinned sibling.
    function verifyStateless(bytes calldata key, bytes32 hash, bytes calldata signature)
        external
        view
        returns (bytes4);

    /// @notice Stateful verification that also writes a transient attestation. Not used by the vault.
    function verifyAndAttest(bytes calldata key, bytes32 hash, bytes calldata signature) external returns (bytes4);

    /// @notice Reads the transient attestation written by verifyAndAttest. Not used by the vault.
    function wasVerified(address account, bytes32 keyHash, bytes32 hash) external view returns (bool);

    /// @notice keccak256("quip.shrincs-verifier.v4")
    function VERSION_TAG() external view returns (bytes32);

    /// @notice keccak256("shrincs-256s-keccak")
    function PROFILE_TAG() external view returns (bytes32);
}

/// @notice ABI-compatible mirrors of the SHRINCS structs (SHRINCS.sol PublicKey / Signature).
library ShrincsTypes {
    struct PublicKey {
        bytes statefulPublicKey; // 68 bytes: pkSeed(32) || root(32) || maxSignatures(uint32 BE)
        bytes publicKeyCommitment; // 32 bytes
        bytes pkSeed; // 32 bytes (stateless half)
        bytes hypertreeRoot; // 32 bytes (stateless half)
    }

    struct Signature {
        bytes32 randomizer;
        uint32 counter; // WOTS-C grinding counter, NOT a leaf counter
        bytes32[] chains; // 64 entries
        bytes32[] authPath; // length == one-time leaf index (1..maxSignatures)
    }
}
