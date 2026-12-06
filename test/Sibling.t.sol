// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Base} from "./utils/Base.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {TachiQuantumVaultFactory} from "../src/TachiQuantumVaultFactory.sol";

/// D2b: the BadSibling branch of the Cell constructor (A2). The verifier pin is correct in every
/// case below; only the stateless sibling at its pinned address is missing or different.
contract SiblingPinTest is Base {
    function test_A2_constructorRejectsMissingSibling() public {
        vm.etch(SIBLING, "");
        assertEq(SIBLING.code.length, 0);
        vm.expectRevert(TachiQuantumCell.BadSibling.selector);
        new TachiQuantumCell(VERIFIER);
        vm.expectRevert(TachiQuantumCell.BadSibling.selector);
        new TachiQuantumVaultFactory(VERIFIER);
    }

    function test_A2_constructorRejectsWrongSiblingCode() public {
        vm.etch(SIBLING, hex"600160005260206000f3");
        assertTrue(SIBLING.code.length != 0);
        assertTrue(SIBLING.codehash != SIBLING_CODEHASH);
        vm.expectRevert(TachiQuantumCell.BadSibling.selector);
        new TachiQuantumCell(VERIFIER);
        vm.expectRevert(TachiQuantumCell.BadSibling.selector);
        new TachiQuantumVaultFactory(VERIFIER);
    }

    function test_A2_constructorAcceptsPinnedSibling() public {
        etchVerifier();
        TachiQuantumCell impl = new TachiQuantumCell(VERIFIER);
        assertEq(impl.VERIFIER(), VERIFIER);
    }
}
