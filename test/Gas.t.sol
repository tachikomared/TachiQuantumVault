// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {console2} from "forge-std/Test.sol";
import {Base} from "./utils/Base.sol";
import {TQVTestLib} from "./utils/TQVTestLib.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {TachiQuantumVaultFactory} from "../src/TachiQuantumVaultFactory.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// Gas report for SPEC section 9. Execution gas is measured around the external call
/// (excludes the 21k base and calldata). Calldata gas is computed at 16/4 per non-zero/zero byte.
contract GasReport is Base {
    function _cd(bytes memory data) internal pure returns (uint256 g) {
        for (uint256 i; i < data.length; i++) {
            g += data[i] == 0 ? 4 : 16;
        }
    }

    function _log(string memory what, uint256 exec, bytes memory data) internal pure {
        console2.log(string.concat("GAS | ", what, " | exec ", vm.toString(exec), " | calldata bytes ", vm.toString(data.length), " | calldata gas ", vm.toString(_cd(data))));
    }

    function test_gas_createWithdrawRotate() public {
        TQVTestLib.Key memory k = TQVTestLib.liteKey("tqv-gas-256", 256);
        bytes memory data = abi.encodeCall(TachiQuantumVaultFactory.createCell, (k.pk.statefulPublicKey, k.sk.pkSeed, k.sk.hypertreeRoot));
        uint256 g = gasleft();
        (bool ok, bytes memory ret) = address(factory).call(data);
        uint256 used = g - gasleft();
        assertTrue(ok);
        _log("createCell", used, data);
        TachiQuantumCell c = TachiQuantumCell(payable(abi.decode(ret, (address))));
        vm.deal(address(c), 1 ether);
        uint64 d = dl();
        uint32[3] memory leaves = [uint32(1), 128, 256];
        for (uint256 i; i < 3; i++) {
            ShrincsTypes.Signature memory s = signW(c, k, leaves[i], address(0), alice, 1, d);
            data = abi.encodeCall(TachiQuantumCell.withdraw, (address(0), alice, 1, 200_000, d, k.pk, s));
            g = gasleft();
            (ok,) = address(c).call(data);
            used = g - gasleft();
            assertTrue(ok);
            _log(string.concat("withdraw ETH leaf ", vm.toString(leaves[i])), used, data);
        }
        TQVTestLib.Key memory n = TQVTestLib.graft(TQVTestLib.liteKey("tqv-gas-next", 256), k);
        ShrincsTypes.Signature memory rs = signR(c, k, 2, n, d);
        data = abi.encodeCall(TachiQuantumCell.rotateKey, (n.pk.statefulPublicKey, d, k.pk, rs));
        g = gasleft();
        (ok,) = address(c).call(data);
        used = g - gasleft();
        assertTrue(ok);
        _log("rotateKey leaf 2", used, data);
    }

    function test_gas_recover() public {
        TQVTestLib.Key memory a = TQVTestLib.fullKey("tqv-gas-recover (TEST ONLY)", 4);
        TachiQuantumCell c = create(a);
        TQVTestLib.Key memory b = TQVTestLib.liteKey("tqv-gas-recover-b", 256);
        uint64 d = dl();
        bytes memory env = TQVTestLib.signStateless(a, c.recoverDigest(b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d));
        bytes memory data = abi.encodeCall(TachiQuantumCell.recover, (b.pk.statefulPublicKey, b.sk.pkSeed, b.sk.hypertreeRoot, d, env));
        uint256 g = gasleft();
        (bool ok,) = address(c).call(data);
        uint256 used = g - gasleft();
        assertTrue(ok);
        _log("recover", used, data);
    }
}
