// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

import {SHRINCS} from "hashsigs/SHRINCS.sol";
import {SPHINCSPlusC} from "hashsigs/SPHINCSPlusC.sol";
import {SHRINCSTestSigner} from "hashsigs-test/helpers/SHRINCSTestSigner.sol";
import {SHRINCSStatelessVectorSigner} from "hashsigs-test/helpers/SHRINCSStatelessVectorSigner.sol";
import {SHRINCSStatelessVectorSigningFacade} from "hashsigs-test/helpers/SHRINCSStatelessVectorSigningFacade.sol";
import {ShrincsTypes} from "../../src/interfaces/IShrincsVerifierV4.sol";

/// Staged in-Solidity stateless (SPHINCS+C) signer from hashsigs-solidity test helpers.
contract StatelessSigner is SHRINCSStatelessVectorSigner {}

/// TEST ONLY. Key and signature helpers built on Quip's in-Solidity test signers.
/// All seeds here are public test labels. Never use for real funds.
library TQVTestLib {
    struct Key {
        SHRINCS.SigningKey sk;
        ShrincsTypes.PublicKey pk;
        bytes32 commitment;
    }

    function commitmentOf(bytes memory spk, bytes32 pkSeed, bytes32 root) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("shrincs-public-key/", "shrincs-256s-keccak", spk, pkSeed, root));
    }

    /// Real stateful half (signable), FAKE stateless half (random words, not a hypertree).
    /// Enough for every stateful path: the verifier's stateful check only hashes the
    /// stateless half into the commitment. Cannot sign `recover`.
    function liteKey(bytes memory label, uint32 budget) internal view returns (Key memory k) {
        k.sk.statefulSkSeed = keccak256(abi.encodePacked("tqv-sk", label));
        k.sk.statefulPrfSeed = keccak256(abi.encodePacked("tqv-prf", label));
        k.sk.statefulPkSeed = keccak256(abi.encodePacked("tqv-spk", label));
        k.sk.maxStatefulSignatures = budget;
        k.sk.nextStatefulLeafIndex = 1;
        k.sk.statefulRoot = SHRINCSTestSigner.statefulSubtreeRoot(k.sk.statefulSkSeed, k.sk.statefulPkSeed, 1, budget);
        k.sk.pkSeed = keccak256(abi.encodePacked("tqv-pk", label));
        k.sk.hypertreeRoot = keccak256(abi.encodePacked("tqv-ht", label));
        return finish(k);
    }

    /// Full SHRINCS keygen (real stateless hypertree). Slow; use only where `recover` is signed.
    function fullKey(bytes memory label, uint32 budget) internal view returns (Key memory k) {
        (SHRINCS.SigningKey memory sk,, bool ok) = SHRINCSTestSigner.keygen(label, budget);
        require(ok, "keygen");
        k.sk = sk;
        return finish(k);
    }

    function finish(Key memory k) internal pure returns (Key memory) {
        bytes memory spk = abi.encodePacked(k.sk.statefulPkSeed, k.sk.statefulRoot, k.sk.maxStatefulSignatures);
        k.commitment = commitmentOf(spk, k.sk.pkSeed, k.sk.hypertreeRoot);
        k.pk = ShrincsTypes.PublicKey(
            spk, abi.encodePacked(k.commitment), abi.encodePacked(k.sk.pkSeed), abi.encodePacked(k.sk.hypertreeRoot)
        );
        return k;
    }

    /// Bundle with the stateful half of `a` and the stateless half of `b` (what rotateKey installs).
    function graft(Key memory a, Key memory b) internal pure returns (Key memory k) {
        k.sk = abi.decode(abi.encode(a.sk), (SHRINCS.SigningKey));
        k.sk.statelessSkSeed = b.sk.statelessSkSeed;
        k.sk.statelessPrfSeed = b.sk.statelessPrfSeed;
        k.sk.pkSeed = b.sk.pkSeed;
        k.sk.hypertreeRoot = b.sk.hypertreeRoot;
        return finish(k);
    }

    function statefulTreeId(Key memory k) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(k.sk.statefulPkSeed, k.sk.statefulRoot));
    }

    function statelessTreeId(Key memory k) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(k.sk.pkSeed, k.sk.hypertreeRoot));
    }

    /// Stateful signature at `leaf` over the CELL digest; the verifier binding is applied by the signer helper.
    function sign(Key memory k, uint32 leaf, bytes32 digest) internal view returns (ShrincsTypes.Signature memory) {
        SHRINCS.PublicKey memory spk = abi.decode(abi.encode(k.pk), (SHRINCS.PublicKey));
        (SHRINCS.Signature memory sig, bool ok) = SHRINCSTestSigner.signStatefulAdapterAtLeaf(k.sk, spk, leaf, digest);
        require(ok, "sign");
        return abi.decode(abi.encode(sig), (ShrincsTypes.Signature));
    }

    /// Stateless envelope abi.encode(PublicKey, SPHINCSPlusC.Signature) over the CELL digest.
    function signStateless(Key memory k, bytes32 digest) internal returns (bytes memory) {
        StatelessSigner signer = new StatelessSigner();
        SHRINCS.PublicKey memory spk = abi.decode(abi.encode(k.pk), (SHRINCS.PublicKey));
        bytes32 raw = SHRINCS.statelessRawMessageHash(k.commitment, digest);
        (bytes32 sid, bool ok) = signer.beginSession(k.sk, spk, abi.encodePacked(raw));
        require(ok, "beginSession");
        (SHRINCS.PublicKey memory p, SPHINCSPlusC.Signature memory sig, bool ok2) =
            SHRINCSStatelessVectorSigningFacade.completeSession(signer, sid);
        require(ok2, "completeSession");
        return abi.encode(p, sig);
    }
}
