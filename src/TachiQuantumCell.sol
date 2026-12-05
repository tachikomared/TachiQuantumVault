// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IShrincsVerifierV4, ShrincsTypes} from "./interfaces/IShrincsVerifierV4.sol";

/// @title TachiQuantumCell
/// @notice EXPERIMENTAL, UNAUDITED. A per-user vault for ETH and ERC-20 tokens whose
/// withdrawals, key rotations and recoveries require a SHRINCS hash-based signature,
/// verified by Quip Network's immutable SHRINCS256sKeccak V4 verifier.
/// @dev Used only through EIP-1167 clones created by TachiQuantumVaultFactory.
/// No owner, no admin, no pause, no fee, no upgrade, no delegatecall, no selfdestruct,
/// no generic execute. msg.sender is never used for authorization except FACTORY in
/// `initialize`. See SPEC.md sections 3 and 4.
contract TachiQuantumCell is ReentrancyGuard {
    // ---------------------------------------------------------------------
    // Constants
    // ---------------------------------------------------------------------

    /// @notice Runtime codehash of the pinned SHRINCS256sKeccak V4 verifier.
    bytes32 public constant VERIFIER_CODEHASH = 0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426;
    /// @notice Stateless SPHINCSPlusC256sKeccak sibling the verifier delegates verifyStateless to.
    address public constant SIBLING = 0xe52707C5D76E2F7c3314cF3dcc340eB9BbAE3864;
    /// @notice Runtime codehash of the pinned sibling.
    bytes32 public constant SIBLING_CODEHASH = 0xe8d1cd0765874bac8238d6c8790c9916d0b2a332e5abe7fd50d8ecec48a71954;
    /// @notice Expected verifier PROFILE_TAG().
    bytes32 public constant PROFILE_TAG = keccak256("shrincs-256s-keccak");
    /// @notice Largest allowed maxSignatures for any installed stateful key.
    uint32 public constant MAX_BUDGET = 256;
    /// @notice Minimum gasleft() after verification, before effects.
    uint256 public constant PAYOUT_GAS_FLOOR = 200_000;
    /// @notice Largest minPayoutGas a withdrawal may bind (SPEC change Q1).
    uint256 public constant MAX_PAYOUT_GAS = 5_000_000;
    /// @notice Gas kept on top of the 63/64-adjusted minPayoutGas for the work between the
    /// gas check and the payout CALL (leaf and nonce writes, token code check, calldata
    /// encoding, cold account access, value transfer, new-account surcharge).
    uint256 public constant PAYOUT_GAS_OVERHEAD = 100_000;
    /// @notice Verifier return value for "valid".
    bytes4 public constant MAGIC = 0x024ad318;

    bytes32 public constant DOMAIN_TAG = keccak256("TachiQuantumVault.Cell.v1");
    bytes32 public constant WITHDRAW_TYPEHASH = keccak256(
        "Withdraw(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,address token,address to,uint256 amount,uint32 minPayoutGas,uint64 deadline)"
    );
    bytes32 public constant ROTATE_TYPEHASH = keccak256(
        "Rotate(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,bytes32 nextCommitment,uint64 deadline)"
    );
    bytes32 public constant RECOVER_TYPEHASH = keccak256(
        "Recover(bytes32 domain,bytes32 commitment,uint64 epoch,uint64 nonce,bytes32 nextCommitment,uint64 deadline)"
    );

    uint8 private constant _UNINITIALIZED = 0;
    uint8 private constant _ACTIVE = 1;
    uint8 private constant _LOCKED = 2; // the implementation contract itself

    // ---------------------------------------------------------------------
    // Immutables (live in the implementation bytecode, shared by clones)
    // ---------------------------------------------------------------------

    /// @notice The SHRINCS verifier this Cell calls.
    address public immutable VERIFIER;
    /// @notice The factory that deployed the implementation; the only address allowed to initialize.
    address public immutable FACTORY;

    // ---------------------------------------------------------------------
    // Storage (per clone)
    // ---------------------------------------------------------------------

    uint8 private _initState;
    bytes32 public commitment;
    bytes32 public statelessPkSeed;
    bytes32 public statelessRoot;
    uint32 public maxSignatures;
    uint64 public epoch;
    uint64 public nonce;
    uint64 public recoveryCount;
    /// @dev epoch => word (leaf >> 8) => bit (leaf & 0xff)
    mapping(uint64 => mapping(uint256 => uint256)) private _usedLeaf;
    /// @notice Every public seed this Cell has ever installed: the statefulPkSeed of every stateful
    /// key and the pkSeed of every stateless half, in one set (either role). Append-only.
    /// @dev Keyed on the seed alone, not on seed||root: the same seed with a different
    /// maxSignatures yields the same leaf secrets but a different root (SPEC v0.2, A1).
    mapping(bytes32 => bool) public seedSeen;

    // ---------------------------------------------------------------------
    // Events and errors
    // ---------------------------------------------------------------------

    event Withdrawn(address indexed token, address indexed to, uint256 amount, uint32 leaf, uint64 nonce);
    event WithdrawFailed(address indexed token, address indexed to, uint256 amount, uint32 leaf, uint64 nonce);
    event KeyRotated(bytes32 indexed oldCommitment, bytes32 indexed newCommitment, uint64 newEpoch);
    event Recovered(bytes32 indexed oldCommitment, bytes32 indexed newCommitment, uint64 newEpoch);

    error NotInitialized();
    error AlreadyInitialized();
    error NotFactory();
    error BadRecipient();
    error Expired();
    error BadLeaf();
    error LeafUsed();
    error InvalidSignature();
    error InsufficientGas();
    error BadPayoutGas();
    error BadKeyLength();
    error BadBudget();
    error SeedAlreadySeen();
    error BadVerifier();
    error BadSibling();

    // ---------------------------------------------------------------------
    // Constructor
    // ---------------------------------------------------------------------

    /// @notice Deploys the Cell implementation. Reverts unless `verifier` is the pinned
    /// SHRINCS256sKeccak V4 (code present, codehash and PROFILE_TAG match) and the pinned
    /// stateless sibling is present at SIBLING with SIBLING_CODEHASH.
    /// @dev Locks the implementation so it can never be initialized or used.
    /// @param verifier Address of the SHRINCS verifier.
    constructor(address verifier) {
        if (verifier.code.length == 0 || verifier.codehash != VERIFIER_CODEHASH) revert BadVerifier();
        if (IShrincsVerifierV4(verifier).PROFILE_TAG() != PROFILE_TAG) revert BadVerifier();
        if (SIBLING.code.length == 0 || SIBLING.codehash != SIBLING_CODEHASH) revert BadSibling();
        VERIFIER = verifier;
        FACTORY = msg.sender;
        _initState = _LOCKED;
    }

    // ---------------------------------------------------------------------
    // Initialization
    // ---------------------------------------------------------------------

    /// @notice Installs the first key bundle. Callable once, by FACTORY only.
    /// @param statefulPublicKey 68 bytes: pkSeed(32) || root(32) || maxSignatures(uint32 BE).
    /// @param pkSeed Stateless public seed.
    /// @param hypertreeRoot Stateless hypertree root.
    function initialize(bytes calldata statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot) external {
        if (msg.sender != FACTORY) revert NotFactory();
        if (_initState != _UNINITIALIZED) revert AlreadyInitialized();
        uint32 budget = _checkStatefulKey(statefulPublicKey);
        bytes32 statefulSeed = _statefulSeedOf(statefulPublicKey);
        if (statefulSeed == pkSeed) revert SeedAlreadySeen();

        _initState = _ACTIVE;
        seedSeen[statefulSeed] = true;
        seedSeen[pkSeed] = true;
        commitment = _commitmentOf(statefulPublicKey, pkSeed, hypertreeRoot);
        statelessPkSeed = pkSeed;
        statelessRoot = hypertreeRoot;
        maxSignatures = budget;
        epoch = 1;
        // nonce and recoveryCount start at 0
    }

    // ---------------------------------------------------------------------
    // Actions
    // ---------------------------------------------------------------------

    /// @notice Withdraws ETH (token == address(0)) or an ERC-20, authorized by a stateful
    /// signature of the current key over `withdrawDigest(token, to, amount, minPayoutGas, deadline)`.
    /// @dev Callable by anyone. Once the signature verifies and enough gas is left to forward at
    /// least `minPayoutGas` to the payout call, the leaf and nonce are consumed even if the
    /// payout fails (SPEC 4.1 step 7). A submitter can no longer starve the payout below the
    /// signed `minPayoutGas`: an under-gassed call reverts and consumes nothing.
    /// @param token ERC-20 address, or address(0) for ETH.
    /// @param to Recipient; not zero and not this Cell.
    /// @param amount Amount to send.
    /// @param minPayoutGas Signed minimum gas the payout call must receive;
    /// PAYOUT_GAS_FLOOR <= minPayoutGas <= MAX_PAYOUT_GAS.
    /// @param deadline Unix timestamp; must be non-zero and not in the past.
    /// @param pk Public key bundle of the current commitment.
    /// @param sig Stateful signature; its leaf is sig.authPath.length.
    /// @return paid True if the payout succeeded, false if it failed (signature still consumed).
    function withdraw(
        address token,
        address to,
        uint256 amount,
        uint32 minPayoutGas,
        uint64 deadline,
        ShrincsTypes.PublicKey calldata pk,
        ShrincsTypes.Signature calldata sig
    ) external nonReentrant returns (bool paid) {
        _requireInitialized();
        if (to == address(0) || to == address(this)) revert BadRecipient();
        if (minPayoutGas < PAYOUT_GAS_FLOOR || minPayoutGas > MAX_PAYOUT_GAS) revert BadPayoutGas();
        _checkDeadline(deadline);
        uint64 ep = epoch;
        uint32 leaf = _checkLeaf(ep, sig.authPath.length);

        _verifyStateful(_withdrawDigest(token, to, amount, minPayoutGas, deadline), pk, sig);
        // CALL forwards at most 63/64 of what is left, so ceil(minPayoutGas * 64 / 63) must be
        // available at the CALL; PAYOUT_GAS_OVERHEAD covers everything spent before it.
        if (gasleft() < uint256(minPayoutGas) + (uint256(minPayoutGas) + 62) / 63 + PAYOUT_GAS_OVERHEAD) {
            revert InsufficientGas();
        }

        // Effects
        _markLeaf(ep, leaf);
        uint64 n = nonce;
        nonce = n + 1;

        // Interaction: never reverts
        paid = token == address(0) ? _payEth(to, amount) : _payToken(token, to, amount);
        if (paid) emit Withdrawn(token, to, amount, leaf, n);
        else emit WithdrawFailed(token, to, amount, leaf, n);
    }

    /// @notice Rotates to a new stateful key; the stateless half is carried forward.
    /// Authorized by a stateful signature of the CURRENT key over the rotate digest.
    /// @param newStatefulPublicKey 68-byte stateful key, budget 1..MAX_BUDGET, whose statefulPkSeed
    /// this Cell has never installed in either role.
    /// @param deadline Unix timestamp; must be non-zero and not in the past.
    /// @param pk Public key bundle of the current commitment.
    /// @param sig Stateful signature by the current key.
    function rotateKey(
        bytes calldata newStatefulPublicKey,
        uint64 deadline,
        ShrincsTypes.PublicKey calldata pk,
        ShrincsTypes.Signature calldata sig
    ) external nonReentrant {
        _requireInitialized();
        _checkDeadline(deadline);
        uint32 newBudget = _checkStatefulKey(newStatefulPublicKey);
        bytes32 newStatefulSeed = _statefulSeedOf(newStatefulPublicKey);
        if (seedSeen[newStatefulSeed]) revert SeedAlreadySeen();

        uint64 ep = epoch;
        uint32 leaf = _checkLeaf(ep, sig.authPath.length);
        bytes32 oldCommitment = commitment;
        bytes32 nextCommitment = _commitmentOf(newStatefulPublicKey, statelessPkSeed, statelessRoot);
        _verifyStateful(_rotateDigest(nextCommitment, deadline), pk, sig);

        // Effects
        _markLeaf(ep, leaf);
        seedSeen[newStatefulSeed] = true;
        commitment = nextCommitment;
        maxSignatures = newBudget;
        epoch = ep + 1;
        nonce += 1;
        emit KeyRotated(oldCommitment, nextCommitment, ep + 1);
    }

    /// @notice Installs a completely fresh bundle (stateful and stateless halves).
    /// Authorized by a STATELESS signature of the current bundle over the recover digest.
    /// @dev Each stateless tree authorizes at most one recovery, because recovery replaces it.
    /// @param newStatefulPublicKey 68-byte stateful key, budget 1..MAX_BUDGET; its statefulPkSeed
    /// must never have been installed in this Cell, in either role.
    /// @param newPkSeed New stateless public seed; never installed before, in either role, and
    /// different from the new statefulPkSeed.
    /// @param newHypertreeRoot New stateless hypertree root.
    /// @param deadline Unix timestamp; must be non-zero and not in the past.
    /// @param statelessEnvelope abi.encode(PublicKey, SPHINCSPlusC.Signature), passed to the verifier as is.
    function recover(
        bytes calldata newStatefulPublicKey,
        bytes32 newPkSeed,
        bytes32 newHypertreeRoot,
        uint64 deadline,
        bytes calldata statelessEnvelope
    ) external nonReentrant {
        _requireInitialized();
        _checkDeadline(deadline);
        uint32 newBudget = _checkStatefulKey(newStatefulPublicKey);
        bytes32 newStatefulSeed = _statefulSeedOf(newStatefulPublicKey);
        if (seedSeen[newStatefulSeed] || seedSeen[newPkSeed] || newStatefulSeed == newPkSeed) {
            revert SeedAlreadySeen();
        }

        bytes32 oldCommitment = commitment;
        bytes32 nextCommitment = _commitmentOf(newStatefulPublicKey, newPkSeed, newHypertreeRoot);
        bytes32 digest = _recoverDigest(nextCommitment, deadline);
        if (
            IShrincsVerifierV4(VERIFIER).verifyStateless(abi.encodePacked(oldCommitment), digest, statelessEnvelope)
                != MAGIC
        ) revert InvalidSignature();

        // Effects
        seedSeen[newStatefulSeed] = true;
        seedSeen[newPkSeed] = true;
        commitment = nextCommitment;
        statelessPkSeed = newPkSeed;
        statelessRoot = newHypertreeRoot;
        maxSignatures = newBudget;
        uint64 newEpoch = epoch + 1;
        epoch = newEpoch;
        nonce += 1;
        recoveryCount += 1;
        emit Recovered(oldCommitment, nextCommitment, newEpoch);
    }

    /// @notice Accepts ETH from anyone.
    receive() external payable {}

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    /// @notice keccak256(abi.encode(DOMAIN_TAG, block.chainid, address(this))), computed at call time.
    function domainSeparator() external view returns (bytes32) {
        return _domain();
    }

    /// @notice Digest a stateful key must sign to authorize `withdraw` with these arguments now.
    function withdrawDigest(address token, address to, uint256 amount, uint32 minPayoutGas, uint64 deadline)
        external
        view
        returns (bytes32)
    {
        return _withdrawDigest(token, to, amount, minPayoutGas, deadline);
    }

    /// @notice Digest the current stateful key must sign to authorize `rotateKey` now.
    /// @dev Reverts BadKeyLength if `newStatefulPublicKey` is not 68 bytes.
    function rotateDigest(bytes calldata newStatefulPublicKey, uint64 deadline) external view returns (bytes32) {
        if (newStatefulPublicKey.length != 68) revert BadKeyLength();
        return _rotateDigest(_commitmentOf(newStatefulPublicKey, statelessPkSeed, statelessRoot), deadline);
    }

    /// @notice Digest the current stateless key must sign to authorize `recover` now.
    /// @dev Reverts BadKeyLength if `newStatefulPublicKey` is not 68 bytes.
    function recoverDigest(
        bytes calldata newStatefulPublicKey,
        bytes32 newPkSeed,
        bytes32 newHypertreeRoot,
        uint64 deadline
    ) external view returns (bytes32) {
        if (newStatefulPublicKey.length != 68) revert BadKeyLength();
        return _recoverDigest(_commitmentOf(newStatefulPublicKey, newPkSeed, newHypertreeRoot), deadline);
    }

    /// @notice Whether `leaf` has been consumed in `epoch_`.
    function isLeafUsed(uint64 epoch_, uint32 leaf) external view returns (bool) {
        return (_usedLeaf[epoch_][uint256(leaf) >> 8] >> (uint256(leaf) & 0xff)) & 1 == 1;
    }

    /// @notice Current key commitment, epoch, nonce, stateful budget and recovery count.
    function state()
        external
        view
        returns (bytes32 commitment_, uint64 epoch_, uint64 nonce_, uint32 maxSignatures_, uint64 recoveryCount_)
    {
        return (commitment, epoch, nonce, maxSignatures, recoveryCount);
    }

    // ---------------------------------------------------------------------
    // Internal
    // ---------------------------------------------------------------------

    function _requireInitialized() private view {
        if (_initState != _ACTIVE) revert NotInitialized();
    }

    function _checkDeadline(uint64 deadline) private view {
        // Deadline granularity is seconds; sequencer timestamp drift is irrelevant at that scale.
        // forge-lint: disable-next-line(block-timestamp)
        if (deadline == 0 || block.timestamp > deadline) revert Expired();
    }

    function _checkLeaf(uint64 ep, uint256 len) private view returns (uint32 leaf) {
        if (len == 0 || len > maxSignatures) revert BadLeaf();
        // casting to 'uint32' is safe because len <= maxSignatures <= MAX_BUDGET (256)
        // forge-lint: disable-next-line(unsafe-typecast)
        leaf = uint32(len);
        if ((_usedLeaf[ep][len >> 8] >> (len & 0xff)) & 1 == 1) revert LeafUsed();
    }

    function _markLeaf(uint64 ep, uint32 leaf) private {
        _usedLeaf[ep][uint256(leaf) >> 8] |= uint256(1) << (uint256(leaf) & 0xff);
    }

    function _checkStatefulKey(bytes calldata statefulPublicKey) private pure returns (uint32 budget) {
        if (statefulPublicKey.length != 68) revert BadKeyLength();
        budget = uint32(bytes4(statefulPublicKey[64:68]));
        if (budget == 0 || budget > MAX_BUDGET) revert BadBudget();
    }

    /// @dev statefulPkSeed = first 32 bytes of the 68-byte stateful key (length checked by caller).
    function _statefulSeedOf(bytes calldata statefulPublicKey) private pure returns (bytes32) {
        return bytes32(statefulPublicKey[0:32]);
    }

    function _commitmentOf(bytes calldata statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot)
        private
        pure
        returns (bytes32)
    {
        return keccak256(
            abi.encodePacked("shrincs-public-key/", "shrincs-256s-keccak", statefulPublicKey, pkSeed, hypertreeRoot)
        );
    }

    function _domain() private view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TAG, block.chainid, address(this)));
    }

    function _withdrawDigest(address token, address to, uint256 amount, uint32 minPayoutGas, uint64 deadline)
        private
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                WITHDRAW_TYPEHASH, _domain(), commitment, epoch, nonce, token, to, amount, minPayoutGas, deadline
            )
        );
    }

    function _rotateDigest(bytes32 nextCommitment, uint64 deadline) private view returns (bytes32) {
        return keccak256(abi.encode(ROTATE_TYPEHASH, _domain(), commitment, epoch, nonce, nextCommitment, deadline));
    }

    function _recoverDigest(bytes32 nextCommitment, uint64 deadline) private view returns (bytes32) {
        return keccak256(abi.encode(RECOVER_TYPEHASH, _domain(), commitment, epoch, nonce, nextCommitment, deadline));
    }

    /// @dev Re-encodes the typed structs canonically, so the leaf checked above is the leaf
    /// the verifier checks. Verifier reverts bubble up.
    function _verifyStateful(bytes32 digest, ShrincsTypes.PublicKey calldata pk, ShrincsTypes.Signature calldata sig)
        private
        view
    {
        if (IShrincsVerifierV4(VERIFIER).verify(abi.encodePacked(commitment), digest, abi.encode(pk, sig)) != MAGIC) {
            revert InvalidSignature();
        }
    }

    /// @dev Copies no returndata.
    function _payEth(address to, uint256 amount) private returns (bool ok) {
        assembly ("memory-safe") {
            ok := call(gas(), to, amount, 0, 0, 0, 0)
        }
    }

    /// @dev Success = call succeeded AND token has code AND returndata is empty or exactly
    /// a true word. Reads at most 32 bytes of returndata.
    function _payToken(address token, address to, uint256 amount) private returns (bool) {
        if (token.code.length == 0) return false;
        bytes memory data = abi.encodeWithSelector(0xa9059cbb, to, amount); // transfer(address,uint256)
        bool ok;
        uint256 size;
        uint256 word;
        assembly ("memory-safe") {
            mstore(0x00, 0)
            ok := call(gas(), token, 0, add(data, 0x20), mload(data), 0x00, 0x20)
            size := returndatasize()
            word := mload(0x00)
        }
        if (!ok) return false;
        if (size == 0) return true;
        return size >= 32 && word == 1;
    }
}
