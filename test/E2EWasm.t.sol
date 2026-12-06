// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Test, console2} from "forge-std/Test.sol";
import {TachiQuantumCell} from "../src/TachiQuantumCell.sol";
import {TachiQuantumVaultFactory} from "../src/TachiQuantumVaultFactory.sol";
import {ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// End to end on a Base fork with the REAL pinned verifier. Every seed, key and signature comes
/// from tools/sign.mjs (Quip wasm signer) through tools/ffi.sh; nothing from the Solidity test signers.
/// Seeds use derivation v2 (round 3, C2): BIP-39 test mnemonic -> HKDF-SHA512 over
/// (domain, chainId, factory, account, role, index, budget), done inside tools/ffi.sh.
/// C3: the test passes only key REFERENCES "role:index:budget" on argv; no seed ever appears on any argv.
/// Opt-in (needs FFI + network): TQV_E2E=true FOUNDRY_FFI=true BASE_RPC_URL=... forge test --match-contract E2EWasmForkTest
/// Skipped otherwise. No broadcast; nothing leaves the local fork.
contract E2EWasmForkTest is Test {
    address internal constant VERIFIER = 0xF2f9E6D692da41b089c3c261c41509669eEc5567;
    bytes32 internal constant VERIFIER_CODEHASH = 0xe9319929e0ec163221e849962606feead3e41865677b63a96662b2ecdad78426;
    uint32 internal constant B = 4;
    uint32 internal constant MPG = 200_000;

    TachiQuantumVaultFactory internal factory;
    TachiQuantumCell internal cell;
    address internal rcpt;
    uint64 internal d;

    struct K {
        bytes spk;
        bytes32 pkSeed;
        bytes32 root;
        bytes32 commitment;
    }

    function _run(string[] memory c) internal returns (bytes memory) {
        return vm.ffi(c);
    }

    /// Key reference "role:index:budget" (role 0 = stateful, budget 1..256; role 1 = stateless, budget 0).
    function _ref(uint256 role, uint256 index) internal pure returns (string memory) {
        return string.concat(vm.toString(role), ":", vm.toString(index), ":", role == 0 ? vm.toString(B) : "0");
    }

    function _head(uint256 n, string memory op, string memory s, string memory l, uint32 budget)
        internal
        view
        returns (string[] memory c)
    {
        c = new string[](n);
        c[0] = "tools/ffi.sh";
        c[1] = op;
        c[2] = vm.toString(block.chainid);
        c[3] = vm.toString(address(factory));
        c[4] = s;
        c[5] = l;
        c[6] = vm.toString(budget);
    }

    function _key(string memory s, string memory l, uint32 budget) internal returns (K memory k) {
        string[] memory c = _head(7, "key", s, l, budget);
        (k.spk, k.pkSeed, k.root, k.commitment) = abi.decode(_run(c), (bytes, bytes32, bytes32, bytes32));
    }

    function _sign(string memory s, string memory l, uint32 leaf, bytes32 digest)
        internal
        returns (ShrincsTypes.PublicKey memory pk, ShrincsTypes.Signature memory sig)
    {
        string[] memory c = _head(9, "sign", s, l, B);
        c[7] = vm.toString(leaf);
        c[8] = vm.toString(digest);
        (pk, sig) = abi.decode(_run(c), (ShrincsTypes.PublicKey, ShrincsTypes.Signature));
        assertEq(sig.authPath.length, leaf, "wasm leaf");
    }

    function _stateless(string memory s, string memory l, bytes32 digest) internal returns (bytes memory) {
        string[] memory c = _head(8, "stateless", s, l, B);
        c[7] = vm.toString(digest);
        return _run(c);
    }

    function _withdraw(string memory s, string memory l, uint32 leaf, uint256 amt) internal {
        bytes32 dg = cell.withdrawDigest(address(0), rcpt, amt, MPG, d);
        (ShrincsTypes.PublicKey memory pk, ShrincsTypes.Signature memory sig) = _sign(s, l, leaf, dg);
        uint256 before = rcpt.balance;
        assertTrue(cell.withdraw(address(0), rcpt, amt, MPG, d, pk, sig), "paid");
        assertEq(rcpt.balance - before, amt, "recipient received");
        // replay of the same wasm signature fails
        vm.expectRevert(TachiQuantumCell.LeafUsed.selector);
        cell.withdraw(address(0), rcpt, amt, MPG, d, pk, sig);
    }

    function test_E2E_wasmKeysAndSignaturesAgainstRealCell() public {
        vm.skip(!vm.envOr("TQV_E2E", false));
        vm.createSelectFork(vm.envString("BASE_RPC_URL"));
        assertEq(block.chainid, 8453);
        assertEq(VERIFIER.codehash, VERIFIER_CODEHASH, "pinned verifier on fork");
        factory = new TachiQuantumVaultFactory(VERIFIER);
        rcpt = address(uint160(uint256(keccak256(abi.encode("tqv e2e recipient", block.number)))));
        assertEq(rcpt.code.length, 0);
        d = uint64(block.timestamp + 1 hours);

        string memory s0 = _ref(0, 0);
        string memory s1 = _ref(0, 1);
        string memory s2 = _ref(0, 2);
        string memory l0 = _ref(1, 0);
        string memory l1 = _ref(1, 1);

        // grafting relies on the stateless half being a function of its seed only (not of the budget)
        K memory a4 = _key(l0, "none", 4);
        K memory a8 = _key(l0, "none", 8);
        assertEq(a4.pkSeed, a8.pkSeed, "stateless pkSeed independent of budget");
        assertEq(a4.root, a8.root, "stateless root independent of budget");
        // distinct references give distinct keys (derivation v2 separates role and index)
        assertTrue(_key(s0, l0, B).commitment != _key(s1, l0, B).commitment, "index separates");
        assertTrue(_key(l0, "none", 4).pkSeed != _key(s0, "none", 4).pkSeed, "role separates");

        // create: bundle (stateful idx 0, stateless idx 0), pre-funded predicted address
        K memory k0 = _key(s0, l0, B);
        address p = factory.predictCell(k0.commitment);
        vm.deal(p, 1 ether);
        cell = TachiQuantumCell(payable(factory.createCell(k0.spk, k0.pkSeed, k0.root)));
        assertEq(address(cell), p);
        assertEq(cell.commitment(), k0.commitment, "on-chain commitment == wasm commitment");

        _withdraw(s0, l0, 1, 0.25 ether);

        // rotate to MIXED bundle: stateful idx 1, stateless idx 0 carried
        K memory k1 = _key(s1, l0, B);
        (ShrincsTypes.PublicKey memory pk, ShrincsTypes.Signature memory sig) =
            _sign(s0, l0, 2, cell.rotateDigest(k1.spk, d));
        cell.rotateKey(k1.spk, d, pk, sig);
        assertEq(cell.commitment(), k1.commitment, "rotated to wasm mixed bundle (s1,l0)");
        _withdraw(s1, l0, 1, 0.1 ether);

        // recover with a wasm stateless signature from the carried half (under s1), installing (s2,l1)
        K memory k2 = _key(s2, l1, B);
        bytes memory env = _stateless(s1, l0, cell.recoverDigest(k2.spk, k2.pkSeed, k2.root, d));
        cell.recover(k2.spk, k2.pkSeed, k2.root, d, env);
        assertEq(cell.commitment(), k2.commitment, "recovered to (s2,l1)");
        _withdraw(s2, l1, 1, 0.05 ether);

        // Q6 rebuild rule: master seed + on-chain (epoch, recoveryCount) => current bundle
        (bytes32 cNow, uint64 ep, uint64 n, , uint64 rc) = cell.state();
        K memory rebuilt = _key(_ref(0, ep - 1), _ref(1, rc), B);
        assertEq(rebuilt.commitment, cNow, "rebuild from (epoch-1, recoveryCount)");
        assertEq(ep, 3);
        assertEq(rc, 1);
        assertEq(n, 5);
        assertEq(rcpt.balance, 0.4 ether);
        console2.log("E2E wasm: create, 3 withdrawals, rotate (mixed idx), recover, rebuild all OK; cell", address(cell));
    }
}
