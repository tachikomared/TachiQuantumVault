// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {TachiQuantumCell} from "./TachiQuantumCell.sol";

/// @title TachiQuantumVaultFactory
/// @notice EXPERIMENTAL, UNAUDITED. Deploys TachiQuantumCell EIP-1167 clones at a
/// deterministic address derived from the user's first key commitment.
/// @dev No owner. No storage: the implementation address is an immutable.
contract TachiQuantumVaultFactory {
    /// @notice The locked Cell implementation all clones point to.
    address public immutable implementation;

    event CellCreated(address indexed cell, bytes32 indexed commitment);

    /// @notice Thrown when a Cell for this commitment already exists.
    error CellAlreadyExists();

    /// @notice Deploys the Cell implementation, which checks the verifier pin.
    /// @param verifier The pinned SHRINCS256sKeccak V4 verifier.
    constructor(address verifier) {
        implementation = address(new TachiQuantumCell(verifier));
    }

    /// @notice SHRINCS 256s-keccak public key commitment of the given parts.
    /// @dev Does not validate lengths; createCell / initialize do.
    function commitmentOf(bytes calldata statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot)
        public
        pure
        returns (bytes32)
    {
        return keccak256(
            abi.encodePacked("shrincs-public-key/", "shrincs-256s-keccak", statefulPublicKey, pkSeed, hypertreeRoot)
        );
    }

    /// @notice Address at which the Cell for `commitment` lives (or will live).
    function predictCell(bytes32 commitment) public view returns (address) {
        return Clones.predictDeterministicAddress(implementation, commitment, address(this));
    }

    /// @notice Deploys and initializes the Cell for these key parts. Callable by anyone;
    /// every initialization parameter is fixed by the commitment (the CREATE2 salt).
    /// @return cell The new Cell address.
    function createCell(bytes calldata statefulPublicKey, bytes32 pkSeed, bytes32 hypertreeRoot)
        external
        returns (address cell)
    {
        bytes32 commitment = commitmentOf(statefulPublicKey, pkSeed, hypertreeRoot);
        if (predictCell(commitment).code.length != 0) revert CellAlreadyExists();
        cell = Clones.cloneDeterministic(implementation, commitment);
        TachiQuantumCell(payable(cell)).initialize(statefulPublicKey, pkSeed, hypertreeRoot);
        emit CellCreated(cell, commitment);
    }
}
