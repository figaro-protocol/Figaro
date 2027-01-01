// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {AttestationCoordinator} from "src/core/attestation/AttestationCoordinator.sol";
import {IAttestationEvents} from "src/core/attestation/IAttestationEvents.sol";
import {AgreementTestHelper} from "test/helpers/AgreementTestHelper.sol";
import {FigaroCoreFixture} from "test/helpers/FigaroCoreFixture.sol";
import {TestConstants} from "test/helpers/TestConstants.sol";

/// @notice An agreement's topology leaf does not open as a clause leaf.
///
///         The topology leaf is `keccak256(keccak256(TOPOLOGY_LEAF_DOMAIN ‖ uint256(n) ‖ dataHash))`,
///         a 96-byte inner preimage, where the clause leaf the coordinator
///         rebuilds, `CommitmentTypes.clauseLeaf`, hashes a 64-byte one
///         (`docs/DESIGN_DECISIONS.md` § 31; `computeTopologyLeaf`,
///         `sdk/src/agreement.ts`). This file builds an agreement root over
///         one clause leaf and one topology leaf, in the SDK's bytes (pinned to
///         the SDK's vector in `test/fixtures/merkle-vectors.json`), and hands
///         the coordinator the topology leaf's own inclusion proof.
///
///         What it proves: `AttestationCoordinator` refuses an attestation, by
///         buyer or seller, that names the topology leaf's position under the
///         topology domain as its clause key, or under a fuzzed key, with a
///         fuzzed `clauseDataHash`; the clause leaf of the same order opens
///         there, so the refusal is the leaf's shape and nothing else.
///
///         What it does not prove: a fuzz test samples the inputs; it shows no
///         sampled (key, hash) pair opens the leaf, not that none exists. That
///         none exists rests on keccak256 being collision resistant across the
///         two preimage lengths. The batch path's proof program is not run here.
contract TopologyLeafNeverOpensTest is FigaroCoreFixture {
    using CommitmentTypes for CommitmentTypes.Commitment;

    /// @dev The SDK's `TOPOLOGY_LEAF_DOMAIN`. No contract holds it.
    bytes32 internal constant TOPOLOGY_LEAF_DOMAIN = keccak256("figaro-agreement-topology");

    bytes32 internal constant CLAUSE_KEY = keccak256('{"clauseId":"a-clause","version":1}');
    bytes internal constant CLAUSE_DATA = hex"c0ffee";
    /// @dev `0x1cbaf93c…45ab`, the edge the SDK's one-edge vector follows.
    bytes32 internal constant FOLLOWED = keccak256("an order this order follows");

    AttestationCoordinator internal coordinator;

    bytes32[] internal leaves;
    bytes32 internal topologyLeaf;
    bytes32 internal root;
    bytes32[] internal topologyProof;
    bytes32[] internal clauseProof;
    CommitmentTypes.Commitment internal order;
    bytes32 internal processId;
    bytes32 internal orderHash;

    /// @dev The topology leaf as the SDK builds it: the canonical JSON
    ///      `{"follows":["0x<64 lowercase hex>",…]}`, its keccak256 as the data
    ///      hash, and the edge count as a 32-byte word between it and the domain.
    function _topologyLeaf(bytes32[] memory follows) internal pure returns (bytes32) {
        bytes memory json = '{"follows":[';
        for (uint256 i = 0; i < follows.length; i++) {
            json = abi.encodePacked(json, i == 0 ? "" : ",", '"', vm.toString(follows[i]), '"');
        }
        json = abi.encodePacked(json, "]}");
        return
            keccak256(bytes.concat(keccak256(abi.encodePacked(TOPOLOGY_LEAF_DOMAIN, follows.length, keccak256(json)))));
    }

    function setUp() public {
        _deployCoreAndFundParties();
        coordinator = new AttestationCoordinator(address(core));

        bytes32[] memory follows = new bytes32[](1);
        follows[0] = FOLLOWED;
        topologyLeaf = _topologyLeaf(follows);
        leaves.push(AgreementTestHelper.leafFor(CLAUSE_KEY, CLAUSE_DATA));
        leaves.push(topologyLeaf);
        root = AgreementTestHelper.rootFor(leaves);
        clauseProof = AgreementTestHelper.proofFor(leaves, 0);
        topologyProof = AgreementTestHelper.proofFor(leaves, 1);

        order = _rootCommitment(10 ether, 1);
        order.checkoutHash = root;
        (processId, orderHash) = _commitSigned(order, SELLER1_KEY);
    }

    /// @dev The SDK's topology leaf for a root order (`follows: []`), read from
    ///      the vector `one-clause-a-topology-and-a-design` in
    ///      `test/fixtures/merkle-vectors.json`.
    function _sdkEmptyTopologyLeaf() internal view returns (bytes32) {
        string memory json = vm.readFile(TestConstants.MERKLE_VECTORS);
        assertEq(
            vm.parseJsonString(json, ".agreements[2].label"),
            "one-clause-a-topology-and-a-design",
            "the fixture's third agreement is the topology vector"
        );
        assertEq(vm.parseJsonString(json, ".agreements[2].topology.clauseData"), '{"follows":[]}', "no edge");
        return vm.parseJsonBytes32(json, ".agreements[2].topology.leaf");
    }

    /// @dev The SDK's `computeTopologyLeaf([FOLLOWED])`, the leaf this file's
    ///      tree holds: the one-edge vector the SDK writes into
    ///      `test/fixtures/merkle-vectors.json`, checked to follow this file's edge.
    function _sdkOneEdgeTopologyLeaf() internal view returns (bytes32) {
        string memory json = vm.readFile(TestConstants.MERKLE_VECTORS);
        assertEq(vm.parseJsonString(json, ".topologyVectors[0].label"), "one-edge", "the fixture's one-edge vector");
        bytes32[] memory follows = vm.parseJsonBytes32Array(json, ".topologyVectors[0].follows");
        assertEq(follows.length, 1, "one edge");
        assertEq(follows[0], FOLLOWED, "the vector follows this file's edge");
        return vm.parseJsonBytes32(json, ".topologyVectors[0].leaf");
    }

    function _expectCoordinatorRefuses(bytes32 clauseId, bytes32 clauseDataHash) internal {
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AttestationCoordinator.InvalidInclusionProof.selector, root, clauseId));
        coordinator.attestAsBuyer(order, clauseId, 0, clauseDataHash, topologyProof, clauseDataHash);
        vm.prank(seller1);
        vm.expectRevert(abi.encodeWithSelector(AttestationCoordinator.InvalidInclusionProof.selector, root, clauseId));
        coordinator.attestAsSeller(order, clauseId, 1, clauseDataHash, topologyProof, clauseDataHash);
    }

    /// The Solidity leaf here is the SDK's: with no edge and with one edge it
    /// equals what the SDK's `computeTopologyLeaf` returns, and the tree holds
    /// it beside the clause leaf.
    function test_theTopologyLeafIsTheSdksAndIsALeafOfTheRoot() public view {
        assertEq(_topologyLeaf(new bytes32[](0)), _sdkEmptyTopologyLeaf(), "the SDK's empty topology leaf");
        assertEq(topologyLeaf, _sdkOneEdgeTopologyLeaf(), "the SDK's one-edge topology leaf");
        assertEq(topologyProof.length, 1, "the topology leaf's proof is its sibling");
        assertEq(AgreementTestHelper.rootFor(leaves), order.checkoutHash, "the order signs this root");
    }

    /// The same order's clause leaf opens in the coordinator: the order is
    /// known and open, and the proof is the tree's.
    function test_theClauseLeafOfTheSameOrderOpensInTheCoordinator() public {
        vm.expectEmit(true, true, true, true, address(coordinator));
        emit IAttestationEvents.Attestation(orderHash, processId, buyer, CLAUSE_KEY, 0, bytes32(0));
        vm.prank(buyer);
        coordinator.attestAsBuyer(order, CLAUSE_KEY, 0, keccak256(CLAUSE_DATA), clauseProof, bytes32(0));
    }

    /// Under the topology domain as the clause key, no sampled data hash
    /// opens the topology leaf in the coordinator, for buyer or seller.
    function testFuzz_theCoordinatorRefusesTheTopologyLeafUnderItsDomain(bytes32 clauseDataHash) public {
        _expectCoordinatorRefuses(TOPOLOGY_LEAF_DOMAIN, clauseDataHash);
    }

    /// Under any sampled clause key and data hash, the topology leaf's proof
    /// opens nothing in the coordinator.
    function testFuzz_theCoordinatorRefusesTheTopologyLeafUnderAnyKey(bytes32 clauseId, bytes32 clauseDataHash) public {
        _expectCoordinatorRefuses(clauseId, clauseDataHash);
    }
}
