// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/core/kernel/CommitmentTypes.sol";
import "src/core/attestation/AttestationCoordinator.sol";
import "src/mocks/MockReentrantToken.sol";
import {SigningTestHelper} from "test/helpers/SigningTestHelper.sol";

/// @title ResolutionWindowAgent — the buyer's wallet code, called back by the bond token
/// @notice Etched at the buyer's address, as code an EIP-7702 delegation
///         installs. `MockReentrantToken` calls `act` before each token
///         movement of a resolution; `act` re-arms the token, so it runs once
///         per transfer, up to `maxCallbacks`. On each call it reads every
///         order's status in `FigaroCore` and attests on every order as the
///         buyer through `AttestationCoordinator`, and keeps each answer. The
///         storage is the buyer's own: set it with `configure` after the etch.
contract ResolutionWindowAgent {
    /// @dev What one callback saw of one order. A zero selector is a call
    ///      that succeeded; any other is the first four bytes it reverted with.
    struct Seen {
        uint8 status;
        bytes4 attest;
    }

    MockReentrantToken public token;
    FigaroCore public core;
    AttestationCoordinator public coordinator;
    bytes32 public clauseId;
    bytes32 public clauseDataHash;
    uint256 public maxCallbacks;
    uint256 public callbacks;
    CommitmentTypes.Commitment[] internal orders;
    bytes32[] internal orderHashes;
    /// @notice callback index => order index => what that callback saw.
    mapping(uint256 => mapping(uint256 => Seen)) public seen;
    /// @notice callback index => each seller's balance at that callback.
    mapping(uint256 => mapping(uint256 => uint256)) public sellerBalance;

    function configure(
        MockReentrantToken token_,
        FigaroCore core_,
        AttestationCoordinator coordinator_,
        bytes32 clauseId_,
        bytes32 clauseDataHash_,
        uint256 maxCallbacks_
    ) external {
        (token, core, coordinator) = (token_, core_, coordinator_);
        (clauseId, clauseDataHash, maxCallbacks) = (clauseId_, clauseDataHash_, maxCallbacks_);
    }

    function addOrder(CommitmentTypes.Commitment calldata c, bytes32 orderHash) external {
        orders.push(c);
        orderHashes.push(orderHash);
    }

    function act() external {
        uint256 k = callbacks++;
        bytes32[] memory proof = new bytes32[](0);
        for (uint256 i = 0; i < orders.length; i++) {
            CommitmentTypes.Commitment memory c = orders[i];
            Seen storage s = seen[k][i];
            s.status = core.orderStatus(orderHashes[i]);
            sellerBalance[k][i] = token.balanceOf(c.seller);
            try coordinator.attestAsBuyer(c, clauseId, 1, clauseDataHash, proof, keccak256(abi.encode(k, i))) {}
            catch (bytes memory reason) {
                s.attest = _selector(reason);
            }
        }
        if (callbacks < maxCallbacks) token.arm(address(this), abi.encodeCall(this.act, ()));
    }

    function _selector(bytes memory reason) internal pure returns (bytes4) {
        // A revert with no data still reads as a refusal, never as success.
        return reason.length >= 4 ? bytes4(reason) : bytes4(0xffffffff);
    }
}

/// @title ResolutionWindowReadersTest — the outside reader of `orderStatus` inside a resolution
/// @notice `FigaroCore.resolveProcess` sends an order's two payouts before it
///         sets the order's status to 2 (`docs/DESIGN_DECISIONS.md`, the entry
///         on `resolveProcess` paying before it marks). The entry holds that
///         each reader of the status is safe in that window. `FigaroCore`'s own
///         readers are held by `ReentrancyAdversarialTest`. This suite holds
///         the one outside it: a bond token whose every transfer calls back
///         into the buyer's wallet code, which attests through
///         `AttestationCoordinator` on every order of the process being
///         resolved.
///
///         What the entry says, each asserted here:
///         1. The coordinator accepts an attestation on an order at status 1,
///            including one whose seller payout has already left; it refuses
///            an order at status 2. The attestation is emitted before that
///            order's `OrderResolved`, and the resolution pays as it would
///            without it.
///         2. When the resolution reverts, the attestations made inside it
///            revert with it.
contract ResolutionWindowReadersTest is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroCore internal core;
    AttestationCoordinator internal coordinator;
    MockReentrantToken internal token;

    uint256 internal constant BUYER_KEY = 0xB0B;
    uint256[3] internal sellerKeys = [uint256(0x5E11), 0x5E12, 0x5E13];
    address internal buyer;
    address[3] internal sellers;

    /// @dev Every order's agreement is one leaf, of one clause. The buyer
    ///      attests on it.
    bytes32 internal constant CLAUSE = keccak256("resolution-window-clause");
    bytes32 internal constant CLAUSE_DATA_HASH = keccak256("resolution-window-clause-content");

    bytes4 internal constant OK = bytes4(0);

    function setUp() public {
        buyer = vm.addr(BUYER_KEY);
        token = new MockReentrantToken();
        core = new FigaroCore();
        coordinator = new AttestationCoordinator(address(core));

        token.mint(buyer, 100_000 ether);
        vm.prank(buyer);
        token.approve(address(core), type(uint256).max);
        for (uint256 i = 0; i < sellers.length; i++) {
            sellers[i] = vm.addr(sellerKeys[i]);
            token.mint(sellers[i], 100_000 ether);
            vm.prank(sellers[i]);
            token.approve(address(core), type(uint256).max);
        }

        // The buyer's wallet carries code; its key still signs.
        vm.etch(buyer, address(new ResolutionWindowAgent()).code);
        _agent().configure(token, core, coordinator, CLAUSE, CLAUSE_DATA_HASH, 0);
    }

    function _agent() internal view returns (ResolutionWindowAgent) {
        return ResolutionWindowAgent(buyer);
    }

    // ── A process of n orders, each carrying the one leaf ───────────────

    /// Orders of 10, 20 and 30 ether, one per seller, each extending the
    /// running total; every order's agreement is the one clause leaf, so
    /// its inclusion proof is empty.
    function _openProcess(uint256 n)
        internal
        returns (bytes32 pid, CommitmentTypes.Commitment[] memory o, bytes32[] memory h)
    {
        o = new CommitmentTypes.Commitment[](n);
        h = new bytes32[](n);
        uint256 runningTotal;
        for (uint256 i = 0; i < n; i++) {
            uint256 payment = (i + 1) * 10 ether;
            runningTotal += payment;
            o[i] = CommitmentTypes.Commitment({
                processId: pid,
                buyer: buyer,
                seller: sellers[i],
                token: address(token),
                payment: payment,
                runningTotal: runningTotal,
                checkoutHash: CommitmentTypes.clauseLeaf(CLAUSE, CLAUSE_DATA_HASH),
                salt: i + 1,
                commitDeadline: block.timestamp + 1 hours
            });
            bytes32 digest = SigningTestHelper.typedDataHash(core.DOMAIN_SEPARATOR(), o[i].hashStruct());
            bytes32 processId;
            (processId, h[i]) = core.commit(
                o[i], SigningTestHelper.sign(BUYER_KEY, digest), SigningTestHelper.sign(sellerKeys[i], digest)
            );
            if (i == 0) pid = processId;
            _agent().addOrder(o[i], h[i]);
        }
    }

    function _arm(uint256 maxCallbacks) internal {
        _agent().configure(token, core, coordinator, CLAUSE, CLAUSE_DATA_HASH, maxCallbacks);
        token.arm(buyer, abi.encodeCall(ResolutionWindowAgent.act, ()));
    }

    function _seen(uint256 k, uint256 i) internal view returns (uint8 status, bytes4 attest) {
        return _agent().seen(k, i);
    }

    function _expectSeen(uint256 k, uint256 i, uint8 status, bytes4 attest) internal view {
        (uint8 s, bytes4 a) = _seen(k, i);
        string memory at = string.concat("callback ", vm.toString(k), ", order ", vm.toString(i));
        assertEq(s, status, string.concat(at, ": status"));
        assertEq(a, attest, string.concat(at, ": the coordinator's answer"));
    }

    // ═══════════════════════════════════════════════════════════════
    // The reader, called back from every transfer of a resolution
    // ═══════════════════════════════════════════════════════════════

    function test_theReaderInsideAResolutionsTransfers_readsWhatTheEntrySays() public {
        (bytes32 pid, CommitmentTypes.Commitment[] memory o, bytes32[] memory h) = _openProcess(2);

        uint256[4] memory before = [
            token.balanceOf(buyer),
            token.balanceOf(sellers[0]),
            token.balanceOf(sellers[1]),
            token.balanceOf(address(core))
        ];

        _arm(4);
        vm.recordLogs();
        vm.prank(buyer);
        core.resolveProcess(pid, o);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        _expectCallbacks(before[1]);
        _expectOutcome(pid, h, before);
        _expectWindowClosed(o);
        _expectEventSequence(logs, h, pid);
    }

    /// Four transfers, four callbacks: order 0's seller then buyer payout,
    /// then order 1's. Each callback runs before its own transfer.
    function _expectCallbacks(uint256 seller0Before) internal view {
        assertEq(_agent().callbacks(), 4, "one callback per transfer");
        bytes4 resolved = AttestationCoordinator.OrderAlreadyResolved.selector;
        // Callback 0, before order 0's seller payout: both orders open.
        _expectSeen(0, 0, 1, OK);
        _expectSeen(0, 1, 1, OK);
        // Callback 1, before order 0's buyer payout. Order 0's seller payout
        // has left (2 × 10 + 10), its status still reads 1, and the
        // coordinator accepts an attestation on it.
        assertEq(_agent().sellerBalance(1, 0) - seller0Before, 30 ether, "order 0's seller payout has left");
        _expectSeen(1, 0, 1, OK);
        _expectSeen(1, 1, 1, OK);
        // Callback 2, before order 1's seller payout: order 0 is finished.
        // The coordinator refuses it.
        _expectSeen(2, 0, 2, resolved);
        _expectSeen(2, 1, 1, OK);
        // Callback 3, before order 1's buyer payout: as callback 2.
        _expectSeen(3, 0, 2, resolved);
        _expectSeen(3, 1, 1, OK);
    }

    /// The resolution's outcome is the one with no callback.
    function _expectOutcome(bytes32 pid, bytes32[] memory h, uint256[4] memory before) internal view {
        assertEq(token.balanceOf(sellers[0]) - before[1], 30 ether, "seller 0: 2 x 10 + 10, once");
        assertEq(token.balanceOf(sellers[1]) - before[2], 80 ether, "seller 1: 2 x 30 + 20, once");
        assertEq(token.balanceOf(buyer) - before[0], 30 ether, "buyer: 10 + 20, once");
        assertEq(before[3] - token.balanceOf(address(core)), before[3], "FigaroCore holds nothing after");
        assertEq(core.orderStatus(h[0]), 2, "order 0 resolved");
        assertEq(core.orderStatus(h[1]), 2, "order 1 resolved");
        (,,, uint256 open) = core.processes(pid);
        assertEq(open, 0, "no open order");
    }

    /// The window has closed: no attestation on either order.
    function _expectWindowClosed(CommitmentTypes.Commitment[] memory o) internal {
        for (uint256 i = 0; i < 2; i++) {
            vm.prank(buyer);
            vm.expectRevert(AttestationCoordinator.OrderAlreadyResolved.selector);
            coordinator.attestAsBuyer(o[i], CLAUSE, 1, CLAUSE_DATA_HASH, new bytes32[](0), bytes32(0));
        }
    }

    /// Every attestation on an order is emitted before that order's
    /// `OrderResolved`; `ProcessResolved` is last.
    function _expectEventSequence(Vm.Log[] memory logs, bytes32[] memory h, bytes32 pid) internal view {
        bytes32 attestation = AttestationCoordinator.Attestation.selector;
        bytes32 orderResolved = OrderEvents.OrderResolved.selector;
        uint256[2] memory resolvedAt = [type(uint256).max, type(uint256).max];
        uint256[2] memory attestations;
        for (uint256 j = 0; j < logs.length; j++) {
            Vm.Log memory l = logs[j];
            if (l.emitter == address(core) && l.topics[0] == orderResolved) {
                resolvedAt[l.topics[1] == h[0] ? 0 : 1] = j;
            } else if (l.emitter == address(coordinator) && l.topics[0] == attestation) {
                uint256 i = l.topics[1] == h[0] ? 0 : 1;
                assertEq(l.topics[1], h[i], "an attestation names an order of the process");
                assertEq(resolvedAt[i], type(uint256).max, "an attestation precedes its order's OrderResolved");
                attestations[i]++;
            }
        }
        assertEq(attestations[0], 2, "order 0: attested at callbacks 0 and 1");
        assertEq(attestations[1], 4, "order 1: attested at every callback");
        assertLt(resolvedAt[0], resolvedAt[1], "order 0's OrderResolved precedes order 1's");
        Vm.Log memory last = logs[logs.length - 1];
        assertEq(last.topics[0], OrderEvents.ProcessResolved.selector, "ProcessResolved is last");
        assertEq(last.topics[1], pid, "ProcessResolved names the process");
    }

    // ═══════════════════════════════════════════════════════════════
    // A resolution that reverts takes the callbacks' work with it
    // ═══════════════════════════════════════════════════════════════

    /// A three-order process resolved with order 0 listed again in the last
    /// place: orders 0 and 1 are paid and marked, their four transfers call
    /// back (an attestation on every open order each time), then order 0's
    /// second listing reverts the call.
    function test_aResolutionThatReverts_takesTheCallbacksAttestationsWithIt() public {
        (bytes32 pid, CommitmentTypes.Commitment[] memory o, bytes32[] memory h) = _openProcess(3);
        CommitmentTypes.Commitment[] memory list = new CommitmentTypes.Commitment[](3);
        (list[0], list[1], list[2]) = (o[0], o[1], o[0]);

        uint256[5] memory before = [
            token.balanceOf(buyer),
            token.balanceOf(sellers[0]),
            token.balanceOf(sellers[1]),
            token.balanceOf(sellers[2]),
            token.balanceOf(address(core))
        ];

        _arm(4);
        vm.recordLogs();
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(FigaroCore.OrderNotCommitted.selector, h[0]));
        core.resolveProcess(pid, list);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        // The callbacks ran inside the reverted call: their writes are gone.
        assertEq(_agent().callbacks(), 0, "the callbacks' writes reverted");
        (uint8 status,) = _seen(2, 0);
        assertEq(status, 0, "nothing the callbacks kept remains");
        // The callbacks did attest inside the call: `recordLogs` keeps each
        // log as it is emitted, a reverted frame's included. Callbacks 0 and
        // 1 attest on all three orders, 2 and 3 on orders 1 and 2. A receipt
        // carries none of them, since the transaction reverted; the state
        // above shows what was undone.
        uint256 attestations;
        for (uint256 j = 0; j < logs.length; j++) {
            if (logs[j].emitter == address(coordinator)) attestations++;
        }
        assertEq(attestations, 10, "the callbacks attested inside the reverted call");
        // And the resolution itself: every order open, no token moved.
        for (uint256 i = 0; i < 3; i++) {
            assertEq(core.orderStatus(h[i]), 1, "every order still committed");
        }
        assertEq(token.balanceOf(buyer), before[0], "buyer unchanged");
        assertEq(token.balanceOf(sellers[0]), before[1], "seller 0 unchanged");
        assertEq(token.balanceOf(sellers[1]), before[2], "seller 1 unchanged");
        assertEq(token.balanceOf(sellers[2]), before[3], "seller 2 unchanged");
        assertEq(token.balanceOf(address(core)), before[4], "FigaroCore unchanged");

        // The process is as it was: the true list resolves, the token still
        // armed (its arming was undone with the call).
        vm.prank(buyer);
        core.resolveProcess(pid, o);
        for (uint256 i = 0; i < 3; i++) {
            assertEq(core.orderStatus(h[i]), 2, "every order resolved");
        }
    }
}
