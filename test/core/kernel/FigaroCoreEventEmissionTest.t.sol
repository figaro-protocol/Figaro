// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/mocks/MockPermitToken.sol";
import {FigaroCoreFixture} from "test/helpers/FigaroCoreFixture.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title FigaroCore_EventEmission — Slim events, no derivable data
/// @notice No buyerBond, sellerBond, or timestamp in events. No OrderParents.
contract FigaroCore_EventEmission is FigaroCoreFixture {
    using CommitmentTypes for CommitmentTypes.Commitment;

    bytes32 internal constant COMMITTED_SIG =
        keccak256("OrderCommitted(bytes32,bytes32,address,address,address,uint256,uint256,bytes32,uint256,uint256)");
    bytes32 internal constant SELLER_SIG = keccak256("OrderSeller(bytes32,address)");
    bytes32 internal constant ORDER_RESOLVED_SIG = keccak256("OrderResolved(bytes32,bytes32,uint256,uint256)");
    bytes32 internal constant PROCESS_RESOLVED_SIG = keccak256("ProcessResolved(bytes32,address,uint256)");

    function setUp() public {
        _deployCoreAndFundParties();
    }

    /// @dev Decode the seven data words of `OrderCommitted` and assert each
    ///      against the signed commitment `c`. Then rebuild the commitment the
    ///      way a reader does, from the event alone (its buyer topic and its
    ///      seven words, under the process id the parties signed), and require
    ///      that it hashes to the order hash the event carries: a reader that
    ///      rebuilds from the event holds the commitment the Core accepted,
    ///      which `resolveProcess` and the attestation coordinator need.
    function _assertCommittedData(Vm.Log memory log, CommitmentTypes.Commitment memory c) internal pure {
        (
            address seller_,
            address token_,
            uint256 payment_,
            uint256 runningTotal_,
            bytes32 checkoutHash_,
            uint256 salt_,
            uint256 commitDeadline_
        ) = abi.decode(log.data, (address, address, uint256, uint256, bytes32, uint256, uint256));

        assertEq(seller_, c.seller, "seller");
        assertEq(token_, c.token, "token");
        assertEq(payment_, c.payment, "payment");
        assertEq(runningTotal_, c.runningTotal, "runningTotal");
        assertEq(checkoutHash_, c.checkoutHash, "checkoutHash");
        assertEq(salt_, c.salt, "salt");
        assertEq(commitDeadline_, c.commitDeadline, "commitDeadline");

        CommitmentTypes.Commitment memory rebuilt = CommitmentTypes.Commitment({
            processId: c.processId,
            buyer: address(uint160(uint256(log.topics[3]))),
            seller: seller_,
            token: token_,
            payment: payment_,
            runningTotal: runningTotal_,
            checkoutHash: checkoutHash_,
            salt: salt_,
            commitDeadline: commitDeadline_
        });
        assertEq(
            keccak256(abi.encodePacked(log.topics[2], CommitmentTypes.hashStruct(rebuilt))),
            log.topics[1],
            "the commitment rebuilt from the event hashes to the event's order hash"
        );
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 1: Root order emits slim OrderCommitted
    // ═══════════════════════════════════════════════════════════════

    function test_rootOrder_emitsOrderCommitted() public {
        CommitmentTypes.Commitment memory c = _rootCommitment(50 ether, 1);

        vm.recordLogs();
        (bytes32 processId, bytes32 orderHash) = _commitSigned(c, SELLER1_KEY);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bool found = false;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == COMMITTED_SIG) {
                assertEq(logs[i].topics[1], orderHash, "indexed orderHash");
                assertEq(logs[i].topics[2], processId, "indexed processId");
                assertEq(logs[i].topics[3], bytes32(uint256(uint160(buyer))), "indexed buyer");
                _assertCommittedData(logs[i], c);
                found = true;
                break;
            }
        }
        assertTrue(found, "OrderCommitted not emitted");
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 2: Root order emits OrderSeller
    // ═══════════════════════════════════════════════════════════════

    function test_rootOrder_emitsOrderSeller() public {
        vm.recordLogs();
        (, bytes32 orderHash,) = _commitRoot(50 ether, 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bool found = false;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == SELLER_SIG) {
                assertEq(logs[i].topics[1], orderHash, "indexed orderHash");
                assertEq(logs[i].topics[2], bytes32(uint256(uint160(seller1))), "indexed seller");
                found = true;
                break;
            }
        }
        assertTrue(found, "OrderSeller not emitted");
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 5: Sub-order emits OrderCommitted with cumulative value
    // ═══════════════════════════════════════════════════════════════

    function test_subOrder_emitsOrderCommittedWithRunningTotal() public {
        uint256 rootPayment = 50 ether;
        (bytes32 processId,,) = _commitRoot(rootPayment, 1);

        uint256 subPayment = 30 ether;
        CommitmentTypes.Commitment memory sub =
            _subCommitment(processId, seller2, subPayment, rootPayment + subPayment, 2);

        vm.recordLogs();
        (, bytes32 subHash) = _commitSigned(sub, SELLER2_KEY);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bool found = false;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == COMMITTED_SIG) {
                assertEq(logs[i].topics[1], subHash, "indexed orderHash");
                assertEq(logs[i].topics[2], processId, "indexed processId");
                _assertCommittedData(logs[i], sub);
                found = true;
                break;
            }
        }
        assertTrue(found, "OrderCommitted not emitted for sub-order");
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 6: Full lifecycle event timeline
    // ═══════════════════════════════════════════════════════════════

    function test_fullLifecycle_eventTimeline() public {
        vm.recordLogs();

        (bytes32 processId,, CommitmentTypes.Commitment memory rootC) = _commitRoot(40 ether, 1);

        (, CommitmentTypes.Commitment memory subC) = _commitSub(processId, seller2, 25 ether, 65 ether, SELLER2_KEY, 2);

        CommitmentTypes.Commitment[] memory commitments = SigningTestHelper.listOf(rootC, subC);
        vm.prank(buyer);
        core.resolveProcess(processId, commitments);

        Vm.Log[] memory logs = vm.getRecordedLogs();

        uint256 commitCount;
        uint256 sellerCount;
        uint256 coreLogs;
        uint256 resolvedCount;
        uint256 procResolvedCount;

        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(core)) continue;
            coreLogs++;
            bytes32 sig = logs[i].topics[0];
            if (sig == COMMITTED_SIG) commitCount++;
            else if (sig == SELLER_SIG) sellerCount++;
            else if (sig == ORDER_RESOLVED_SIG) resolvedCount++;
            else if (sig == PROCESS_RESOLVED_SIG) procResolvedCount++;
        }

        // No OrderParents — topology is not a FigaroCore concern
        assertEq(commitCount, 2, "2 OrderCommitted (root + sub)");
        assertEq(sellerCount, 2, "2 OrderSeller (root + sub)");
        assertEq(resolvedCount, 2, "2 OrderResolved (root + sub)");
        assertEq(procResolvedCount, 1, "1 ProcessResolved");
        // The Core emits these four events and no other: every log it emits is counted above.
        assertEq(coreLogs, 7, "the Core emits nothing beside its four events");
    }
}
