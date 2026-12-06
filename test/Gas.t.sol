// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {console2} from "forge-std/Test.sol";
import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {TachiQuantumVaultFactory} from "../src/TachiQuantumVaultFactory.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// Gas report (SPEC section 9). Execution gas is measured around the external call from the test
/// contract: it excludes the 21k base cost and calldata gas. Calldata gas is computed separately at
/// 16/4 gas per non-zero/zero byte. Before every measurement the Cell, the implementation, the
/// verifier, the sibling and the recipient are marked cold (vm.cool), so every row pays cold access,
/// as a real transaction would. Every withdraw row starts from an explicitly stated storage state.
contract GasReport is Base {
    function _cd(bytes memory data) internal pure returns (uint256 g) {
        for (uint256 i; i < data.length; i++) {
            g += data[i] == 0 ? 4 : 16;
        }
    }

    function _log(string memory what, uint256 exec, bytes memory data) internal pure {
        console2.log(
            string.concat(
                "GAS | ",
                what,
                " | exec ",
                vm.toString(exec),
                " | calldata bytes ",
                vm.toString(data.length),
                " | calldata gas ",
                vm.toString(_cd(data))
            )
        );
    }

    function _measure(address target, bytes memory data, address to) internal returns (uint256 used) {
        vm.cool(target);
        vm.cool(factory.implementation());
        vm.cool(VERIFIER);
        vm.cool(SIBLING);
        if (to != address(0)) vm.cool(to);
        uint256 g = gasleft();
        (bool ok,) = target.call(data);
        used = g - gasleft();
        assertTrue(ok, "measured call failed");
    }

    function test_gas_createCell() public {
        TQVTestLib.Key memory k = TQVTestLib.liteKey("tqv-gas-create", 256);
        bytes memory data =
            abi.encodeCall(TachiQuantumVaultFactory.createCell, (k.pk.statefulPublicKey, k.sk.pkSeed, k.sk.hypertreeRoot));
        uint256 used = _measure(address(factory), data, address(0));
        _log("createCell", used, data);
        assertEq(data.length, 228);
        assertLt(used, 240_000, "createCell bound");
    }

    /// Each leaf is measured from the SAME starting state, twice:
    ///  A: fresh Cell (nonce 0, every bitmap word zero)
    ///  B: after one earlier withdrawal at leaf 2 (nonce 1, bitmap word 0 non-zero, word 1 still zero)
    function test_gas_withdrawFromSameState() public {
        TQVTestLib.Key memory k = TQVTestLib.liteKey("tqv-gas-256", 256);
        TachiQuantumCell c = create(k);
        vm.deal(address(c), 1 ether);
        address to = address(uint160(uint256(keccak256("tqv-gas-recipient"))));
        vm.deal(to, 1); // existing account in every row: no new-account surcharge
        uint64 d = dl();
        uint32[3] memory leaves = [uint32(1), 128, 256];
        uint256 fresh = vm.snapshotState();

        ShrincsTypes.Signature[3] memory sA;
        for (uint256 i; i < 3; i++) {
            sA[i] = signW(c, k, leaves[i], address(0), to, 1, d);
        }
        ShrincsTypes.Signature memory s2 = signW(c, k, 2, address(0), to, 1, d);
        assertTrue(c.withdraw(address(0), to, 1, 200_000, d, k.pk, s2));
        ShrincsTypes.Signature[3] memory sB;
        for (uint256 i; i < 3; i++) {
            sB[i] = signW(c, k, leaves[i], address(0), to, 1, d); // signed at nonce 1
        }

        uint256[3] memory gA;
        uint256[3] memory gB;
        for (uint256 i; i < 3; i++) {
            vm.revertToState(fresh);
            bytes memory data = abi.encodeCall(TachiQuantumCell.withdraw, (address(0), to, 1, 200_000, d, k.pk, sA[i]));
            gA[i] = _measure(address(c), data, to);
            assertEq(data.length, 2916 + 32 * uint256(leaves[i]), "calldata size 2916 + 32*leaf");
            _log(string.concat("withdraw leaf ", vm.toString(leaves[i]), " | A fresh Cell"), gA[i], data);

            vm.revertToState(fresh);
            assertTrue(c.withdraw(address(0), to, 1, 200_000, d, k.pk, s2));
            data = abi.encodeCall(TachiQuantumCell.withdraw, (address(0), to, 1, 200_000, d, k.pk, sB[i]));
            gB[i] = _measure(address(c), data, to);
            _log(string.concat("withdraw leaf ", vm.toString(leaves[i]), " | B after one withdrawal"), gB[i], data);
        }
        // From the same state, cost grows with the leaf index.
        assertLt(gA[0], gA[1], "A: leaf 1 < leaf 128");
        assertLt(gA[1], gA[2], "A: leaf 128 < leaf 256");
        assertLt(gB[0], gB[1], "B: leaf 1 < leaf 128");
        assertLt(gB[1], gB[2], "B: leaf 128 < leaf 256");
        // State B skips the zero-to-non-zero writes of the nonce and of bitmap word 0.
        assertLt(gB[0], gA[0], "leaf 1 cheaper in B");
        assertLt(gB[1], gA[1], "leaf 128 cheaper in B");
        // Upper bounds (regression guard).
        assertLt(gA[0], 260_000, "bound A leaf 1");
        assertLt(gA[1], 280_000, "bound A leaf 128");
        assertLt(gA[2], 330_000, "bound A leaf 256");
        assertLt(gB[2], 330_000, "bound B leaf 256");
    }

    function test_gas_rotateKey() public {
        TQVTestLib.Key memory k = TQVTestLib.liteKey("tqv-gas-rot", 256);
        TachiQuantumCell c = create(k);
        uint64 d = dl();
        TQVTestLib.Key memory n = TQVTestLib.graft(TQVTestLib.liteKey("tqv-gas-next", 256), k);
        ShrincsTypes.Signature memory rs = signR(c, k, 2, n, d);
        bytes memory data = abi.encodeCall(TachiQuantumCell.rotateKey, (n.pk.statefulPublicKey, d, k.pk, rs));
        uint256 used = _measure(address(c), data, address(0));
        _log("rotateKey leaf 2 | fresh Cell", used, data);
        assertEq(data.length, 3012);
        // Bound raised in round 3: A1 adds one fresh seedSeen SSTORE (~22.1k) to rotateKey.
        assertLt(used, 260_000, "rotateKey bound");
    }

    function test_gas_recover() public {
        TQVTestLib.Key memory a = TQVTestLib.fullKey("tqv-gas-recover (TEST ONLY)", 4);
        TachiQuantumCell c = create(a);
        TQVTestLib.Key memory b = TQVTestLib.liteKey("tqv-gas-recover-b", 256);
        uint64 d = dl();
        bytes memory env =
            TQVTestLib.signStateless(a, c.recoverDigest(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d));
        bytes memory data =
            abi.encodeCall(TachiQuantumCell.recover, (b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d, env));
        uint256 used = _measure(address(c), data, address(0));
        _log("recover | fresh Cell", used, data);
        assertGt(data.length, 90_000);
        assertLt(used, 1_900_000, "recover bound");
    }
}
