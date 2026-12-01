// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/core/attestation/AttestationCoordinator.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import "src/mocks/MockPermitToken.sol";
import {AgreementTestHelper} from "test/helpers/AgreementTestHelper.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title AttestationCoordinatorTest
/// @notice Tests for the rewritten zero-storage attestation coordinator.
///         Covers: seller/buyer attestation, unauthorized callers, a seller
///         attesting only on its own order, the undispatched resolver selector, unknown order,
///         contentRef emission, constructor zero address.
contract AttestationCoordinatorTest is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroCore core;
    AttestationCoordinator coordinator;
    KeyRegistry clauses;
    /// @dev The kind this project's tools list clauses under (`CLAUSE_KIND`, sdk/src/abis.ts).
    bytes32 constant CLAUSE_KIND = keccak256("figaro:clause");
    MockPermitToken token;

    uint256 constant BUYER_KEY = 0xB0B;
    uint256 constant SELLER1_KEY = 0x5E11;
    uint256 constant SELLER2_KEY = 0x5E12;

    address buyer;
    address seller1;
    address seller2;

    uint256 constant INITIAL_BALANCE = 10_000 ether;

    // Each clause key is keccak256 of a spec's pinned bytes — the registry's one
    // identity rule. The literals stand in for the canonical spec JSON; the
    // clauseId/version inside them are presentation nothing here reads.
    bytes32 constant LIFECYCLE_CLAUSE = keccak256('{"clauseId":"figaro-courier-process","version":1}');
    bytes32 constant EMISSIONS_CLAUSE = keccak256('{"clauseId":"figaro-emissions-iso-14064","version":1}');
    bytes32 constant PROXIMITY_CLAUSE = keccak256('{"clauseId":"figaro-proximity-proof","version":1}');
    bytes32 constant COMMERCE_CLAUSE = keccak256('{"clauseId":"figaro-commerce","version":1}');
    bytes32 constant MODALITIES_CLAUSE = keccak256('{"clauseId":"figaro-modalities","version":1}');

    /// @dev The clause-data/content FINGERPRINT for an empty clause — the coordinator
    ///      takes hashes, never preimages, so calldata never carries the plaintext.
    bytes32 constant EMPTY = keccak256("");

    function setUp() public {
        core = new FigaroCore();
        coordinator = new AttestationCoordinator(address(core));
        token = new MockPermitToken();

        buyer = vm.addr(BUYER_KEY);
        seller1 = vm.addr(SELLER1_KEY);
        seller2 = vm.addr(SELLER2_KEY);

        address[3] memory ppl = [buyer, seller1, seller2];
        for (uint256 i = 0; i < ppl.length; i++) {
            token.mint(ppl[i], INITIAL_BALANCE);
            vm.prank(ppl[i]);
            token.approve(address(core), type(uint256).max);
        }

        // ── The list of keys' clause entries: register all local-commerce clauses ──
        clauses = new KeyRegistry(0); // zero-deposit deploy keeps this suite focused on attestation
        string memory testUri = "ipfs://figaro-test-uri";
        clauses.register(CLAUSE_KIND, LIFECYCLE_CLAUSE, testUri);
        clauses.register(CLAUSE_KIND, EMISSIONS_CLAUSE, testUri);
        clauses.register(CLAUSE_KIND, PROXIMITY_CLAUSE, testUri);
        clauses.register(CLAUSE_KIND, COMMERCE_CLAUSE, testUri);
        clauses.register(CLAUSE_KIND, MODALITIES_CLAUSE, testUri);

        // There is no on-chain clause-content validation: the coordinator
        // merkle-binds each attestation to its signed agreement and content-hash-
        // binds the evidence. Any registered clause is attestable with no
        // per-clause on-chain code.
    }

    // ── Helpers ──────────────────────────────────────────────────────

    function _rootCommitment(uint256 payment, uint256 salt, bytes32 checkoutHash)
        internal
        view
        returns (CommitmentTypes.Commitment memory)
    {
        return CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller1,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: checkoutHash,
            salt: salt,
            commitDeadline: block.timestamp + 1 hours
        });
    }

    function _commitRoot(uint256 payment, uint256 salt, bytes32 checkoutHash)
        internal
        returns (bytes32 processId, bytes32 orderHash, CommitmentTypes.Commitment memory c)
    {
        c = _rootCommitment(payment, salt, checkoutHash);
        bytes memory buyerSig = SigningTestHelper.signCommitment(address(core), c, BUYER_KEY);
        bytes memory sellerSig = SigningTestHelper.signCommitment(address(core), c, SELLER1_KEY);
        (processId, orderHash) = core.commit(c, buyerSig, sellerSig);
    }

    function _commitSub(
        bytes32 processId,
        address seller,
        uint256 payment,
        uint256 expectedCum,
        uint256 sellerKey,
        uint256 salt,
        bytes32 checkoutHash
    ) internal returns (bytes32 orderHash, CommitmentTypes.Commitment memory c) {
        c = CommitmentTypes.Commitment({
            processId: processId,
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment,
            runningTotal: expectedCum,
            checkoutHash: checkoutHash,
            salt: salt,
            commitDeadline: block.timestamp + 1 hours
        });
        bytes memory buyerSig = SigningTestHelper.signCommitment(address(core), c, BUYER_KEY);
        bytes memory sellerSig = SigningTestHelper.signCommitment(address(core), c, sellerKey);
        (, orderHash) = core.commit(c, buyerSig, sellerSig);
    }

    /// @dev Shortcut: commit a root order whose agreement is a single clause
    ///      under `clauseId` with `clauseData`. The resulting commitment's
    ///      `checkoutHash` equals `leafFor(clauseId, clauseData)`, which is
    ///      a valid single-leaf merkle tree — attestations use `clauseData`
    ///      plus an empty proof.
    function _commitRootSingle(uint256 payment, uint256 salt, bytes32 clauseIdLocal, bytes memory clauseData)
        internal
        returns (bytes32 processId, bytes32 orderHash, CommitmentTypes.Commitment memory c)
    {
        return _commitRoot(payment, salt, AgreementTestHelper.singleClauseRoot(clauseIdLocal, clauseData));
    }

    /// @dev Shortcut: commit a sub-order whose agreement is a single clause.
    function _commitSubSingle(
        bytes32 processId,
        address seller,
        uint256 payment,
        uint256 expectedCum,
        uint256 sellerKey,
        uint256 salt,
        bytes32 clauseIdLocal,
        bytes memory clauseData
    ) internal returns (bytes32 orderHash, CommitmentTypes.Commitment memory c) {
        return _commitSub(
            processId,
            seller,
            payment,
            expectedCum,
            sellerKey,
            salt,
            AgreementTestHelper.singleClauseRoot(clauseIdLocal, clauseData)
        );
    }

    /// @dev Empty proof sentinel — single-leaf agreements have empty proof arrays.
    function _emptyProof() internal pure returns (bytes32[] memory) {
        return new bytes32[](0);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 1: Seller attests a lifecycle stage
    // ═══════════════════════════════════════════════════════════════

    function test_sellerAttestation_lifecycle() public {
        (bytes32 processId, bytes32 rootHash, CommitmentTypes.Commitment memory c) =
            _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, "");

        vm.recordLogs();
        vm.prank(seller1);
        coordinator.attestAsSeller(c, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), EMPTY);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bytes32 attSig = keccak256("Attestation(bytes32,bytes32,address,bytes32,uint8,bytes32)");
        bool found = false;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == attSig) {
                assertEq(logs[i].topics[1], rootHash, "indexed orderHash");
                assertEq(logs[i].topics[2], processId, "indexed processId");
                assertEq(logs[i].topics[3], bytes32(uint256(uint160(seller1))), "indexed attester");

                (bytes32 clauseId, uint8 stage, bytes32 contentRef) =
                    abi.decode(logs[i].data, (bytes32, uint8, bytes32));
                assertEq(clauseId, LIFECYCLE_CLAUSE, "clauseId");
                assertEq(stage, 1, "stage");
                assertEq(contentRef, keccak256(""), "contentRef is keccak256 of empty content");
                found = true;
            }
        }
        assertTrue(found, "Attestation event found");
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 2: Seller attests emissions disclosure (different clause)
    // ═══════════════════════════════════════════════════════════════

    function test_sellerAttestation_emissionsDisclosure() public {
        (bytes32 processId, bytes32 orderHash, CommitmentTypes.Commitment memory c) =
            _commitRootSingle(50 ether, 1, EMISSIONS_CLAUSE, "");

        bytes memory ipfsCidContent = "QmSomeIpfsCid";

        // All six fields: the order and process the Core assigned, the seller
        // as attester, the clause, the stage and the content reference.
        vm.expectEmit(true, true, true, true, address(coordinator));
        emit AttestationCoordinator.Attestation(
            orderHash, processId, seller1, EMISSIONS_CLAUSE, 2, keccak256(ipfsCidContent)
        );
        vm.prank(seller1);
        coordinator.attestAsSeller(c, EMISSIONS_CLAUSE, 2, EMPTY, _emptyProof(), keccak256(ipfsCidContent));
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 3: Buyer attests
    // ═══════════════════════════════════════════════════════════════

    function test_buyerAttestation() public {
        (bytes32 processId, bytes32 orderHash, CommitmentTypes.Commitment memory c) =
            _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, "");

        // All six fields, the buyer as attester. The content reference differs
        // from the clause data hash, so an event carrying the wrong one fails.
        bytes32 evidence = keccak256("the buyer's receipt");
        vm.expectEmit(true, true, true, true, address(coordinator));
        emit AttestationCoordinator.Attestation(orderHash, processId, buyer, LIFECYCLE_CLAUSE, 5, evidence);
        vm.prank(buyer);
        coordinator.attestAsBuyer(c, LIFECYCLE_CLAUSE, 5, EMPTY, _emptyProof(), evidence);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 4: Unauthorized seller reverts
    // ═══════════════════════════════════════════════════════════════

    function test_unauthorizedSeller_reverts() public {
        (,, CommitmentTypes.Commitment memory c) = _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, "");

        vm.prank(buyer); // buyer tries to attest as seller
        vm.expectRevert(AttestationCoordinator.NotAuthorized.selector);
        coordinator.attestAsSeller(c, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), EMPTY);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 5: Unauthorized buyer reverts
    // ═══════════════════════════════════════════════════════════════

    function test_unauthorizedBuyer_reverts() public {
        (,, CommitmentTypes.Commitment memory c) = _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, "");

        vm.prank(seller1); // seller tries to attest as buyer
        vm.expectRevert(AttestationCoordinator.NotAuthorized.selector);
        coordinator.attestAsBuyer(c, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), EMPTY);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 6: A seller attests only on its own order
    // ═══════════════════════════════════════════════════════════════

    /// @dev seller2 holds a committed sub-order in the process. It may attest
    ///      on that order, and the coordinator refuses its attestation on the
    ///      root order, whose seller is seller1: an attestation is a party's
    ///      own statement about its own obligation.
    function test_sellerCannotAttestAgainstAnotherSellersOrder() public {
        bytes32 agHash = AgreementTestHelper.singleClauseRoot(LIFECYCLE_CLAUSE, "");
        (bytes32 processId,, CommitmentTypes.Commitment memory rootC) = _commitRoot(10 ether, 1, agHash);
        (bytes32 subHash, CommitmentTypes.Commitment memory subC) =
            _commitSub(processId, seller2, 20 ether, 30 ether, SELLER2_KEY, 2, agHash);

        vm.prank(seller2);
        vm.expectRevert(AttestationCoordinator.NotAuthorized.selector);
        coordinator.attestAsSeller(rootC, LIFECYCLE_CLAUSE, 3, EMPTY, _emptyProof(), EMPTY);

        vm.expectEmit(true, true, true, true, address(coordinator));
        emit AttestationCoordinator.Attestation(subHash, processId, seller2, LIFECYCLE_CLAUSE, 3, EMPTY);
        vm.prank(seller2);
        coordinator.attestAsSeller(subC, LIFECYCLE_CLAUSE, 3, EMPTY, _emptyProof(), EMPTY);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 7: Selector 0x3ef7b1fb is not dispatched
    // ═══════════════════════════════════════════════════════════════

    /// @dev A party attests for itself. Selector `0x3ef7b1fb` (the former
    ///      `attestViaResolver(Commitment,bytes32,uint8,bytes32,bytes32[],bytes32)`)
    ///      is not dispatched against a committed order. The seller address is
    ///      mocked to answer `isAuthorized` true, so a coordinator that still
    ///      dispatched the selector would file the attestation and the call
    ///      would succeed: only an undispatched selector fails it.
    function test_attestViaResolver_selectorIsNotDispatched() public {
        (,, CommitmentTypes.Commitment memory c) = _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, "");

        vm.mockCall(
            seller1, abi.encodeWithSelector(bytes4(keccak256("isAuthorized(bytes32,address)"))), abi.encode(true)
        );
        vm.prank(seller2);
        (bool ok,) = address(coordinator)
            .call(
                abi.encodeWithSelector(bytes4(0x3ef7b1fb), c, LIFECYCLE_CLAUSE, uint8(3), EMPTY, _emptyProof(), EMPTY)
            );
        assertFalse(ok, "selector 0x3ef7b1fb is not dispatched");
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 9: Unknown order reverts (seller)
    // ═══════════════════════════════════════════════════════════════

    function test_unknownOrder_seller_reverts() public {
        // Craft a commitment that was never committed
        CommitmentTypes.Commitment memory fake = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller1,
            token: address(token),
            payment: 50 ether,
            runningTotal: 50 ether,
            checkoutHash: keccak256("fake"),
            salt: 999,
            commitDeadline: block.timestamp + 1 hours
        });

        vm.prank(seller1);
        vm.expectRevert(AttestationCoordinator.UnknownOrder.selector);
        coordinator.attestAsSeller(fake, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), EMPTY);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 10: Unknown order reverts (buyer)
    // ═══════════════════════════════════════════════════════════════

    function test_unknownOrder_buyer_reverts() public {
        // Craft a commitment that was never committed — _requireKnownCommitment
        // reverts UnknownOrder before the buyer role check runs.
        CommitmentTypes.Commitment memory fake = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller1,
            token: address(token),
            payment: 50 ether,
            runningTotal: 50 ether,
            checkoutHash: keccak256("fake-buyer"),
            salt: 998,
            commitDeadline: block.timestamp + 1 hours
        });

        vm.prank(buyer);
        vm.expectRevert(AttestationCoordinator.UnknownOrder.selector);
        coordinator.attestAsBuyer(fake, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), EMPTY);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 11: ContentRef is emitted correctly
    // ═══════════════════════════════════════════════════════════════

    function test_contentRef_emitted() public {
        (,, CommitmentTypes.Commitment memory c) = _commitRootSingle(50 ether, 1, EMISSIONS_CLAUSE, "");

        bytes memory ipfsContent = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
        bytes32 ipfsRef = keccak256(ipfsContent);

        vm.recordLogs();
        vm.prank(seller1);
        coordinator.attestAsSeller(c, EMISSIONS_CLAUSE, 1, EMPTY, _emptyProof(), ipfsRef);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bytes32 attSig = keccak256("Attestation(bytes32,bytes32,address,bytes32,uint8,bytes32)");
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == attSig) {
                (,, bytes32 contentRef) = abi.decode(logs[i].data, (bytes32, uint8, bytes32));
                assertEq(contentRef, ipfsRef, "content ref matches");
                return;
            }
        }
        fail("Attestation event not found");
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 12: Constructor rejects zero address
    // ═══════════════════════════════════════════════════════════════

    function test_constructor_zeroAddress_reverts() public {
        vm.expectRevert("ZeroAddress");
        new AttestationCoordinator(address(0));
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 13: Seller attestation on resolved order reverts
    // ═══════════════════════════════════════════════════════════════

    function test_sellerAttestation_resolvedOrder_reverts() public {
        (bytes32 processId,, CommitmentTypes.Commitment memory c) = _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, "");

        // Resolve the process
        CommitmentTypes.Commitment[] memory cs = new CommitmentTypes.Commitment[](1);
        cs[0] = c;
        vm.prank(buyer);
        core.resolveProcess(processId, cs);

        // The evidence window closes at resolve (orderStatus == 2)
        vm.prank(seller1);
        vm.expectRevert(AttestationCoordinator.OrderAlreadyResolved.selector);
        coordinator.attestAsSeller(c, LIFECYCLE_CLAUSE, 10, EMPTY, _emptyProof(), EMPTY);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 14: Buyer attestation on resolved order reverts
    // ═══════════════════════════════════════════════════════════════

    function test_buyerAttestation_resolvedOrder_reverts() public {
        (bytes32 processId,, CommitmentTypes.Commitment memory c) = _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, "");

        CommitmentTypes.Commitment[] memory cs = new CommitmentTypes.Commitment[](1);
        cs[0] = c;
        vm.prank(buyer);
        core.resolveProcess(processId, cs);

        vm.prank(buyer);
        vm.expectRevert(AttestationCoordinator.OrderAlreadyResolved.selector);
        coordinator.attestAsBuyer(c, LIFECYCLE_CLAUSE, 10, EMPTY, _emptyProof(), EMPTY);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 17: Buyer attestation from non-buyer on valid process reverts
    // ═══════════════════════════════════════════════════════════════

    function test_buyerAttestation_nonBuyer_validProcess_reverts() public {
        (,, CommitmentTypes.Commitment memory c) = _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, "");

        // seller1 tries to attest as buyer — they are not the commitment's buyer.
        vm.prank(seller1);
        vm.expectRevert(AttestationCoordinator.NotAuthorized.selector);
        coordinator.attestAsBuyer(c, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), EMPTY);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 18: Buyer attestation with unknown order hash on valid process reverts
    // ═══════════════════════════════════════════════════════════════

    function test_buyerAttestation_unknownOrderHash_reverts() public {
        // Buyer passes a commitment struct that was never committed; _requireKnownCommitment
        // reverts UnknownOrder. (Under the new symmetric design "wrong-order-in-valid-process"
        // becomes "uncommitted-commitment" — there is no separate processId/orderHash split.)
        _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, ""); // anchor a real process for good measure

        CommitmentTypes.Commitment memory fake = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller1,
            token: address(token),
            payment: 50 ether,
            runningTotal: 50 ether,
            checkoutHash: keccak256("nonexistent-order-in-process"),
            salt: 666,
            commitDeadline: block.timestamp + 1 hours
        });

        vm.prank(buyer);
        vm.expectRevert(AttestationCoordinator.UnknownOrder.selector);
        coordinator.attestAsBuyer(fake, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), EMPTY);
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 19: Buyer attestation authorizes purely on `msg.sender ==
    // target.buyer` — the symmetric design. A buyer trying to attest under a
    // commitment they did not buy simply triggers `NotAuthorized`; there is
    // no separate cross-process check because target is self-contained.
    // ═══════════════════════════════════════════════════════════════

    function test_buyerAttestation_crossProcess_reverts() public {
        // Anchor one process for `buyer`.
        _commitRootSingle(50 ether, 1, LIFECYCLE_CLAUSE, "");

        // A committed order in a different process with a different buyer address
        // (seller1 as buyer — irrelevant because the fake isn't committed here).
        address otherBuyer = seller1;
        CommitmentTypes.Commitment memory c2 = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: otherBuyer,
            seller: seller2,
            token: address(token),
            payment: 25 ether,
            runningTotal: 25 ether,
            checkoutHash: AgreementTestHelper.singleClauseRoot(LIFECYCLE_CLAUSE, ""),
            salt: 2,
            commitDeadline: block.timestamp + 1 hours
        });
        bytes memory bs = SigningTestHelper.signCommitment(address(core), c2, SELLER1_KEY); // seller1 acts as buyer here
        bytes memory ss = SigningTestHelper.signCommitment(address(core), c2, SELLER2_KEY);
        core.commit(c2, bs, ss);

        // `buyer` (from our setUp) is NOT c2.buyer, so the call must revert NotAuthorized.
        vm.prank(buyer);
        vm.expectRevert(AttestationCoordinator.NotAuthorized.selector);
        coordinator.attestAsBuyer(c2, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), EMPTY);
    }

    /// @dev A key the list of keys' clause entries holds: its binding carries a time.
    function _registered(bytes32 key) internal view returns (bool) {
        (, uint64 registeredAt,,) = clauses.bindings(CLAUSE_KIND, key);
        return registeredAt != 0;
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 20: Full local-commerce lifecycle with the list of keys' clause entries
    //
    // Verifies that all 5 delivery lifecycle stages can be attested
    // with properly registered clause IDs, and that the AttestationCoordinator
    // has been wired as the declaring mechanism for each attestation clause.
    //
    // Roles:
    //   seller1 = restaurant (stages 0–1, root order)
    //   seller2 = driver     (stages 2–4, its own sub-order)
    // ═══════════════════════════════════════════════════════════════

    function test_eatsFull_lifecycleWithClause() public {
        // ── Clause registry invariants ────────────────────────────
        assertTrue(_registered(LIFECYCLE_CLAUSE), "lifecycle clause registered");
        assertTrue(_registered(PROXIMITY_CLAUSE), "proximity clause registered");
        assertTrue(_registered(EMISSIONS_CLAUSE), "emissions clause registered");
        assertTrue(_registered(COMMERCE_CLAUSE), "commerce clause registered");
        assertTrue(_registered(MODALITIES_CLAUSE), "modalities clause registered");

        // ── Multi-clause agreement ───────────────────────────────
        // Both root and driver commitments use the same two-clause agreement:
        // one LIFECYCLE clause (empty) and one PROXIMITY clause (empty). The
        // merkle root is the checkoutHash both parties sign at commit time;
        // each attestation carries the other leaf as its inclusion proof.
        //
        // Scoped: lifecycleLeaf/proximityLeaf/leaves are only inputs to the
        // three values below and leave the stack once those are computed.
        bytes32 agreementRoot;
        bytes32[] memory proofLifecycle;
        bytes32[] memory proofProximity;
        {
            bytes32 lifecycleLeaf = AgreementTestHelper.leafFor(LIFECYCLE_CLAUSE, "");
            bytes32 proximityLeaf = AgreementTestHelper.leafFor(PROXIMITY_CLAUSE, "");
            bytes32[] memory leaves = new bytes32[](2);
            leaves[0] = lifecycleLeaf;
            leaves[1] = proximityLeaf;
            agreementRoot = AgreementTestHelper.rootFor(leaves);

            proofLifecycle = AgreementTestHelper.proofFor(leaves, 0);
            proofProximity = AgreementTestHelper.proofFor(leaves, 1);
        }

        // ── Process setup ─────────────────────────────────────────
        (bytes32 processId,, CommitmentTypes.Commitment memory rootC) = _commitRoot(50 ether, 10, agreementRoot);
        (bytes32 driverHash, CommitmentTypes.Commitment memory driverC) =
            _commitSub(processId, seller2, 10 ether, 60 ether, SELLER2_KEY, 11, agreementRoot);

        bytes32 attSig = keccak256("Attestation(bytes32,bytes32,address,bytes32,uint8,bytes32)");

        // ── Stage 0: PreparationStarted (restaurant) ─────────────
        vm.prank(seller1);
        coordinator.attestAsSeller(rootC, LIFECYCLE_CLAUSE, 0, EMPTY, proofLifecycle, EMPTY);

        // ── Stage 1: ReadyForPickup (restaurant) ──────────────────
        vm.prank(seller1);
        coordinator.attestAsSeller(rootC, LIFECYCLE_CLAUSE, 1, EMPTY, proofLifecycle, EMPTY);

        // ── Stage 2: CourierEnRoute (courier, on its own order) ───────
        vm.prank(seller2);
        coordinator.attestAsSeller(driverC, LIFECYCLE_CLAUSE, 2, EMPTY, proofLifecycle, EMPTY);

        // ── Stage 3: PickedUp (driver) + proximity proof (BLE) ────
        // Scoped: pickupProofContent leaves the stack once both calls below
        // (its only uses) have fired.
        {
            bytes memory pickupProofContent = "pickup-proximity-proof-band-2";
            vm.prank(seller2);
            coordinator.attestAsSeller(
                driverC, PROXIMITY_CLAUSE, 2, EMPTY, proofProximity, keccak256(pickupProofContent)
            );
            vm.prank(seller2);
            coordinator.attestAsSeller(
                driverC, LIFECYCLE_CLAUSE, 3, EMPTY, proofLifecycle, keccak256(pickupProofContent)
            );
        }

        // ── Stage 4: Delivered (driver) + proximity proof (NFC) ───
        // Scoped: deliveryProofContent is only an input to deliveryProofRef
        // (which stays live for the final assertions below) and leaves the
        // stack once that hash is computed.
        bytes32 deliveryProofRef;
        {
            bytes memory deliveryProofContent = "delivery-proximity-proof-band-3";
            deliveryProofRef = keccak256(deliveryProofContent);
        }
        vm.prank(seller2);
        coordinator.attestAsSeller(driverC, PROXIMITY_CLAUSE, 3, EMPTY, proofProximity, deliveryProofRef);

        vm.recordLogs();
        vm.prank(seller2);
        coordinator.attestAsSeller(driverC, LIFECYCLE_CLAUSE, 4, EMPTY, proofLifecycle, deliveryProofRef);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        // ── Verify final Delivered attestation event ───────────────
        bool found = false;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == attSig) {
                assertEq(logs[i].topics[1], driverHash, "orderHash");
                assertEq(logs[i].topics[2], bytes32(processId), "processId");
                assertEq(logs[i].topics[3], bytes32(uint256(uint160(seller2))), "driver as attester");
                (bytes32 clauseId, uint8 stage, bytes32 contentRef) =
                    abi.decode(logs[i].data, (bytes32, uint8, bytes32));
                assertEq(clauseId, LIFECYCLE_CLAUSE, "registered delivery lifecycle clause");
                assertEq(stage, 4, "stage Delivered");
                assertEq(contentRef, deliveryProofRef, "proximity proof ref");
                found = true;
            }
        }
        assertTrue(found, "Delivered attestation event emitted");
    }

    // ═══════════════════════════════════════════════════════════════
    // Merkle-inclusion gate + contentRef binding (the on-chain checks
    // that survive — there is no clause-content validator)
    // ═══════════════════════════════════════════════════════════════

    bytes32 constant UNUSED_CLAUSE = keccak256('{"clauseId":"figaro-never-registered","version":1}');

    /// @dev An attestation under a clause that is NOT a leaf of the signed
    ///      agreement fails the merkle inclusion check. This is the only
    ///      on-chain gate on which clause may be attested: a seller who signed
    ///      one contract cannot fire an attestation under a clause the buyer
    ///      never agreed to.
    function test_attestAsSeller_revertsOnClauseNotInAgreement() public {
        // Agreement is a single LIFECYCLE leaf; attesting under UNUSED_CLAUSE
        // (with an empty proof) cannot open against that root.
        (,, CommitmentTypes.Commitment memory c) = _commitRootSingle(1 ether, 1, LIFECYCLE_CLAUSE, "");
        vm.prank(seller1);
        vm.expectRevert(
            abi.encodeWithSelector(AttestationCoordinator.InvalidInclusionProof.selector, c.checkoutHash, UNUSED_CLAUSE)
        );
        coordinator.attestAsSeller(c, UNUSED_CLAUSE, 1, EMPTY, _emptyProof(), EMPTY);
    }

    /// @dev Same merkle gate from the buyer path: wrong clauseData (or wrong
    ///      clause) breaks inclusion.
    function test_attestAsBuyer_revertsOnClauseDataMismatch() public {
        (,, CommitmentTypes.Commitment memory c) = _commitRootSingle(1 ether, 2, LIFECYCLE_CLAUSE, "");
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(
                AttestationCoordinator.InvalidInclusionProof.selector, c.checkoutHash, LIFECYCLE_CLAUSE
            )
        );
        // Signed clauseData was "" — attesting with non-empty clauseData
        // recomputes a different leaf that won't open against the root.
        coordinator.attestAsBuyer(c, LIFECYCLE_CLAUSE, 1, keccak256("tampered"), _emptyProof(), EMPTY);
    }

    function test_contentRefIsKeccakOfContent() public {
        (,, CommitmentTypes.Commitment memory c) = _commitRootSingle(1 ether, 3, LIFECYCLE_CLAUSE, "");
        bytes memory content = "arbitrary-content-bytes";
        bytes32 expected = keccak256(content);

        bytes32 attSig = keccak256("Attestation(bytes32,bytes32,address,bytes32,uint8,bytes32)");
        vm.recordLogs();
        vm.prank(seller1);
        coordinator.attestAsSeller(c, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), keccak256(content));

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found = false;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == attSig) {
                (,, bytes32 contentRef) = abi.decode(logs[i].data, (bytes32, uint8, bytes32));
                assertEq(contentRef, expected, "contentRef = keccak256(content)");
                found = true;
            }
        }
        assertTrue(found, "Attestation event emitted");
    }

    // Fuzz companion to test_contentRefIsKeccakOfContent — universal coverage
    // over content bytes. Complements the Certora rule 7 / 8 / 9 proofs
    // (see certora/AttestationCoordinator.spec) for the invariants that
    // can't be expressed as pure AC-level CVL rules without a mock-validator
    // scene.
    function testFuzz_contentRefIsKeccakOfContent(bytes calldata content) public {
        (,, CommitmentTypes.Commitment memory c) = _commitRootSingle(1 ether, 4, LIFECYCLE_CLAUSE, "");
        bytes32 expected = keccak256(content);

        bytes32 attSig = keccak256("Attestation(bytes32,bytes32,address,bytes32,uint8,bytes32)");
        vm.recordLogs();
        vm.prank(seller1);
        coordinator.attestAsSeller(c, LIFECYCLE_CLAUSE, 1, EMPTY, _emptyProof(), keccak256(content));

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == attSig) {
                (,, bytes32 contentRef) = abi.decode(logs[i].data, (bytes32, uint8, bytes32));
                assertEq(contentRef, expected, "contentRef = keccak256(content) for any content");
                found = true;
            }
        }
        assertTrue(found, "Attestation event emitted");
    }
}
