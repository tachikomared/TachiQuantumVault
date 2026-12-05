// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {Base} from "./utils/Base.sol";
import {IShrincsVerifierV4, ShrincsTypes} from "../src/interfaces/IShrincsVerifierV4.sol";

/// Facts from SPEC section 2, checked against the etched production verifier and the
/// wasm-generated fixture (reference/fixture.json, public test seed, budget 16).
contract VerifierFactsTest is Base {
    bytes4 constant OK = 0x024ad318;
    bytes4 constant BAD = 0xffffffff;

    function test_fact_commitmentFormulaMatchesFixture() public view {
        string memory j = vm.readFile("test/fixtures/fixture.json");
        bytes memory env = vm.parseJsonBytes(j, ".envelopeLeaf1");
        (ShrincsTypes.PublicKey memory pk, ShrincsTypes.Signature memory s) =
            abi.decode(env, (ShrincsTypes.PublicKey, ShrincsTypes.Signature));
        bytes32 key = vm.parseJsonBytes32(j, ".key");
        assertEq(
            factory.commitmentOf(pk.statefulPublicKey, bytes32(pk.pkSeed), bytes32(pk.hypertreeRoot)), key, "commitment"
        );
        assertEq(s.authPath.length, 1);
        // canonical re-encoding (what the Cell sends) still verifies
        bytes32 digest = vm.parseJsonBytes32(j, ".digest");
        assertEq(IShrincsVerifierV4(VERIFIER).verify(abi.encodePacked(key), digest, abi.encode(pk, s)), OK);
    }

    function test_fact_wasmStatelessEnvelopeVerifiesInSolidity() public view {
        string memory j = vm.readFile("test/fixtures/fixture.json");
        bytes32 key = vm.parseJsonBytes32(j, ".key");
        bytes32 digest = vm.parseJsonBytes32(j, ".digest");
        bytes memory env = vm.parseJsonBytes(j, ".statelessEnvelope");
        assertEq(IShrincsVerifierV4(VERIFIER).verifyStateless(abi.encodePacked(key), digest, env), OK);
        assertEq(IShrincsVerifierV4(VERIFIER).verifyStateless(abi.encodePacked(key), digest ^ bytes32(uint256(1)), env), BAD);
    }

    function test_fact_verifierIsStatelessAndBindsCommitment() public view {
        string memory j = vm.readFile("test/fixtures/fixture.json");
        bytes32 key = vm.parseJsonBytes32(j, ".key");
        bytes32 digest = vm.parseJsonBytes32(j, ".digest");
        bytes memory env = vm.parseJsonBytes(j, ".envelopeLeafMax");
        IShrincsVerifierV4 v = IShrincsVerifierV4(VERIFIER);
        assertEq(v.verify(abi.encodePacked(key), digest, env), OK);
        assertEq(v.verify(abi.encodePacked(key), digest, env), OK); // same signature verifies again
        assertEq(v.verify(abi.encodePacked(keccak256(abi.encode(key))), digest, env), BAD);
        assertEq(v.PROFILE_TAG(), keccak256("shrincs-256s-keccak"));
        assertEq(v.VERSION_TAG(), keccak256("quip.shrincs-verifier.v4"));
        assertEq(env.length, 2752 + 32 * 16, "envelope size 2752 + 32*leaf");
    }
}
