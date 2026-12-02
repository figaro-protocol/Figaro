// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/mocks/MockPermitToken.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title FigaroCore_EventEmission — Slim events, no derivable data
/// @notice No buyerBond, sellerBond, or timestamp in events. No OrderParents.
contract FigaroCore_EventEmission is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroCore internal core;
    MockPermitToken internal token;

    uint256 internal constant BUYER_KEY = 0xB0B;
    uint256 internal constant SELLER1_KEY = 0x5E11;
    uint256 internal constant SELLER2_KEY = 0x5E12;

    address internal buyer;
    address internal seller1;
    address internal seller2;

    uint256 internal constant INITIAL_BALANCE = 100_000 ether;

    bytes32 internal constant COMMITTED_SIG =
        keccak256("OrderCommitted(bytes32,bytes32,address,address,address,uint256,uint256,bytes32,uint256,uint256)");
    bytes32 internal constant SELLER_SIG = keccak256("OrderSeller(bytes32,address)");
    bytes32 internal constant ORDER_RESOLVED_SIG = keccak256("OrderResolved(bytes32,bytes32,uint256,uint256)");
    bytes32 internal constant PROCESS_RESOLVED_SIG = keccak256("ProcessResolved(bytes32,address,uint256)");

    function setUp() public {
        buyer = vm.addr(BUYER_KEY);
        seller1 = vm.addr(SELLER1_KEY);
        seller2 = vm.addr(SELLER2_KEY);

        token = new MockPermitToken();
        core = new FigaroCore();

        address[3] memory ppl = [buyer, seller1, seller2];
        for (uint256 i = 0; i < ppl.length; i++) {
            token.mint(ppl[i], INITIAL_BALANCE);
            vm.prank(ppl[i]);
            token.approve(address(core), type(uint256).max);
        }
    }

    // ── Helpers ───────────────────────────────────────────────────

    function _commitRoot(uint256 payment, uint256 salt)
        internal
        returns (bytes32 processId, bytes32 orderHash, CommitmentTypes.Commitment memory c)
    {
        c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller1,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: keccak256("root-agreement"),
            salt: salt,
            commitDeadline: block.timestamp + 1 hours
        });
        (processId, orderHash) = core.commit(
            c,
            SigningTestHelper.signCommitment(address(core), c, BUYER_KEY),
            SigningTestHelper.signCommitment(address(core), c, SELLER1_KEY)
        );
    }

    function _commitSub(
        bytes32 processId,
        address seller,
        uint256 payment,
        uint256 expectedCum,
        uint256 sellerKey,
        uint256 salt
    ) internal returns (bytes32 orderHash, CommitmentTypes.Commitment memory c) {
        c = CommitmentTypes.Commitment({
            processId: processId,
            buyer: buyer,
            seller: seller,
            token: address(token),
            payment: payment,
            runningTotal: expectedCum,
            checkoutHash: keccak256(abi.encodePacked("sub-agreement-", salt)),
            salt: salt,
            commitDeadline: block.timestamp + 1 hours
        });
        (, orderHash) = core.commit(
            c,
            SigningTestHelper.signCommitment(address(core), c, BUYER_KEY),
            SigningTestHelper.signCommitment(address(core), c, sellerKey)
        );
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
        uint256 payment = 50 ether;
        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: bytes32(0),
            buyer: buyer,
            seller: seller1,
            token: address(token),
            payment: payment,
            runningTotal: payment,
            checkoutHash: keccak256("root-agreement"),
            salt: 1,
            commitDeadline: block.timestamp + 1 hours
        });

        vm.recordLogs();
        (bytes32 processId, bytes32 orderHash) = core.commit(
            c,
            SigningTestHelper.signCommitment(address(core), c, BUYER_KEY),
            SigningTestHelper.signCommitment(address(core), c, SELLER1_KEY)
        );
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
    // TEST 3: Resolution emits OrderResolved per order (no timestamp)
    // ═══════════════════════════════════════════════════════════════

    function test_resolution_emitsOrderResolvedPerOrder() public {
        uint256 rootPayment = 50 ether;
        (bytes32 processId, bytes32 rootHash, CommitmentTypes.Commitment memory rootC) = _commitRoot(rootPayment, 1);

        uint256 subPayment = 30 ether;
        uint256 expectedCum = rootPayment + subPayment;
        (bytes32 subHash, CommitmentTypes.Commitment memory subC) =
            _commitSub(processId, seller2, subPayment, expectedCum, SELLER2_KEY, 2);

        CommitmentTypes.Commitment[] memory commitments = new CommitmentTypes.Commitment[](2);
        commitments[0] = rootC;
        commitments[1] = subC;

        vm.recordLogs();
        vm.prank(buyer);
        core.resolveProcess(processId, commitments);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        uint256 resolvedCount = 0;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == ORDER_RESOLVED_SIG) {
                resolvedCount++;
                bytes32 emittedHash = logs[i].topics[1];
                bytes32 emittedProcess = logs[i].topics[2];
                assertEq(emittedProcess, processId, "processId");

                // Slim decode: sellerPayout, buyerPayout (no timestamp)
                (uint256 sellerPayout, uint256 buyerPayout) = abi.decode(logs[i].data, (uint256, uint256));

                if (emittedHash == rootHash) {
                    assertEq(sellerPayout, 150 ether, "root seller payout");
                    assertEq(buyerPayout, 50 ether, "root buyer payout");
                } else if (emittedHash == subHash) {
                    assertEq(sellerPayout, 190 ether, "sub seller payout");
                    assertEq(buyerPayout, 30 ether, "sub buyer payout");
                } else {
                    revert("unexpected order hash");
                }
            }
        }
        assertEq(resolvedCount, 2, "OrderResolved for each order");
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 4: Resolution emits ProcessResolved (no timestamp)
    // ═══════════════════════════════════════════════════════════════

    function test_resolution_emitsProcessResolved() public {
        (bytes32 processId,, CommitmentTypes.Commitment memory rootC) = _commitRoot(50 ether, 1);
        (, CommitmentTypes.Commitment memory subC) = _commitSub(processId, seller2, 20 ether, 70 ether, SELLER2_KEY, 2);

        CommitmentTypes.Commitment[] memory commitments = new CommitmentTypes.Commitment[](2);
        commitments[0] = rootC;
        commitments[1] = subC;

        vm.recordLogs();
        vm.prank(buyer);
        core.resolveProcess(processId, commitments);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bool found = false;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == PROCESS_RESOLVED_SIG) {
                assertEq(logs[i].topics[1], processId, "indexed processId");
                assertEq(logs[i].topics[2], bytes32(uint256(uint160(buyer))), "indexed buyer");

                // Slim decode: orderCount only (no timestamp)
                uint256 orderCount = abi.decode(logs[i].data, (uint256));
                assertEq(orderCount, 2, "orderCount");
                found = true;
                break;
            }
        }
        assertTrue(found, "ProcessResolved not emitted");
    }

    // ═══════════════════════════════════════════════════════════════
    // TEST 5: Sub-order emits OrderCommitted with cumulative value
    // ═══════════════════════════════════════════════════════════════

    function test_subOrder_emitsOrderCommittedWithRunningTotal() public {
        uint256 rootPayment = 50 ether;
        (bytes32 processId,,) = _commitRoot(rootPayment, 1);

        uint256 subPayment = 30 ether;
        uint256 expectedCum = rootPayment + subPayment;

        CommitmentTypes.Commitment memory sub = CommitmentTypes.Commitment({
            processId: processId,
            buyer: buyer,
            seller: seller2,
            token: address(token),
            payment: subPayment,
            runningTotal: expectedCum,
            checkoutHash: keccak256("sub-agreement"),
            salt: 2,
            commitDeadline: block.timestamp + 1 hours
        });

        vm.recordLogs();
        (, bytes32 subHash) = core.commit(
            sub,
            SigningTestHelper.signCommitment(address(core), sub, BUYER_KEY),
            SigningTestHelper.signCommitment(address(core), sub, SELLER2_KEY)
        );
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

        CommitmentTypes.Commitment memory subC = CommitmentTypes.Commitment({
            processId: processId,
            buyer: buyer,
            seller: seller2,
            token: address(token),
            payment: 25 ether,
            runningTotal: 65 ether,
            checkoutHash: keccak256("sub"),
            salt: 2,
            commitDeadline: block.timestamp + 1 hours
        });
        core.commit(
            subC,
            SigningTestHelper.signCommitment(address(core), subC, BUYER_KEY),
            SigningTestHelper.signCommitment(address(core), subC, SELLER2_KEY)
        );

        CommitmentTypes.Commitment[] memory commitments = new CommitmentTypes.Commitment[](2);
        commitments[0] = rootC;
        commitments[1] = subC;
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
