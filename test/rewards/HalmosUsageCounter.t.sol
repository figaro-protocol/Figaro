// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "forge-std/Test.sol";
import {UsageCounter} from "src/rewards/UsageCounter.sol";
import {MockProcessDesignStake} from "test/helpers/MockProcessDesignStake.sol";

/// @notice Members registry stand-in whose stake times a check sets. A
///         member with no time set reads as staked since time 1.
/// @dev    The linkage between the counter and a live `MembersRegistry`
///         stake is proved in `HalmosMembersRegistry`; this file proves the
///         arithmetic and the gates on top of it.
contract MockMemberSince {
    mapping(address => uint64) internal _since;
    mapping(address => bool) internal _set;

    function setLiveSince(address member, uint64 since) external {
        _since[member] = since;
        _set[member] = true;
    }

    function liveSince(address member) external view returns (uint64) {
        return _set[member] ? _since[member] : 1;
    }
}

/// @notice Test-only subclass exposing the counter's shared internals.
/// @dev    `recordUse` reaches them only after a signed EIP-712 order and a
///         merkle proof, both out of reach symbolically. `accrue` is the
///         first order's path with the proof taken as passed: attribute, then
///         the gates, then the count, reverting with the gate's refusal.
///         The batch path is called as it is.
contract UsageCounterHarness is UsageCounter {
    constructor(
        address _core,
        address _members,
        address _processDesigns,
        address _batchVerifier,
        uint64 _minSellers,
        uint64 _seasoning,
        uint64 _genesis,
        uint64 _periodLength
    )
        UsageCounter(_core, _members, _processDesigns, _batchVerifier, _minSellers, _seasoning, _genesis, _periodLength)
    {}

    function accrue(bytes32 processDesignHash, uint8 period, bytes32 processId, address seller) external {
        (bytes32 design,) = _attribute(processId, processDesignHash);
        if (design != processDesignHash) revert AttributedElsewhere(processId, design);
        bytes memory refusal = _refusal(design, period, processId, seller);
        if (refusal.length != 0) {
            assembly {
                revert(add(refusal, 32), mload(refusal))
            }
        }
        _count(design, period, processId, seller);
    }
}

/// @title HalmosUsageCounter — the counter's arithmetic and gates, for all inputs
///
/// @notice Nine properties, symbolically:
///           1  direct accrual is monotone (check_directAccrualMonotone);
///           2  a process is one use of its process design, and a seller of
///              it in a later period adds nothing
///              (check_aProcessIsOneUseOfItsProcessDesign);
///           3  a use counts the same on either route
///              (check_aUseCountsTheSameOnEitherRoute);
///           4  `scoreOf` is the one tally (check_scoreOfIsTheOneTally);
///           5  periods are arithmetic from the genesis
///              (check_currentPeriod_isTheElapsedTimeOverThePeriodLength);
///           6  a batch claiming another period is refused and touches
///              nothing (check_wrongPeriodIsRejected_andOtherPeriodUntouched);
///           7  one process design's count never touches another's
///              (check_crossProcessDesignIsolation);
///           8  a process is attributed once and never again
///              (check_anAttributionIsWrittenOnceAndNeverChanges);
///           9  seasoning is read at the count, on both stakes
///              (check_seasoningReadAtTheCount).
///
/// @dev    `_score` runs a binary search whose trip count follows the
///         magnitude of `c · d² · 1e18`. No property here bounds it: `c` and
///         `d` are the counter's own, incremented by 0 or 1 per use, so two
///         or three uses keep them small. `icbrt` itself is fuzzed over the
///         whole uint256 domain in `UsageCounterTest`.
contract HalmosUsageCounter is Test {
    bytes32 internal constant PROVENANCE_LEAF = keccak256("figaro-agreement-provenance");
    uint64 internal constant PERIOD = 1_000_000;

    struct Snapshot {
        uint64 c;
        uint64 d;
        uint256 score;
        uint256 total;
    }

    /// @dev One counter per check, from an empty state: genesis 0, periods
    ///      of 1,000,000 seconds, no seasoning, the floor disabled. The clock
    ///      is set inside period 0; a check that needs another instant warps
    ///      after the deploy.
    function _deploy() internal returns (UsageCounterHarness) {
        vm.warp(PERIOD - 1000);
        return new UsageCounterHarness(
            address(0xC0FFEE),
            address(new MockMemberSince()),
            address(new MockProcessDesignStake()),
            address(this),
            1,
            0,
            0,
            PERIOD
        );
    }

    function _snapshot(UsageCounterHarness counter, bytes32 design, uint8 period)
        internal
        view
        returns (Snapshot memory s)
    {
        (s.c, s.d, s.score) = counter.accrualOf(design, period);
        s.total = counter.totalScoreIn(period);
    }

    function _oneUse(bytes32 design, bytes32 processId, address seller)
        internal
        pure
        returns (UsageCounter.BatchUse[] memory uses)
    {
        uses = new UsageCounter.BatchUse[](1);
        uses[0] = UsageCounter.BatchUse(design, processId, seller);
    }

    /// @dev One use of `design` by its first order's path or by a one-use
    ///      batch; a refusal stands, and leaves the state as it was.
    function _tryCount(UsageCounterHarness counter, bytes32 design, bytes32 processId, address seller, bool viaBatch)
        internal
        returns (bool ok)
    {
        if (viaBatch) {
            (ok,) = address(counter)
                .call(
                    abi.encodeCall(
                        UsageCounter.applyBatchAccrual, (0, PROVENANCE_LEAF, _oneUse(design, processId, seller))
                    )
                );
        } else {
            (ok,) = address(counter).call(abi.encodeCall(counter.accrue, (design, 0, processId, seller)));
        }
    }

    // ── 1. Direct accrual is monotone ────────────────────────────────

    function check_directAccrualMonotone(
        bytes32 design,
        uint8 period,
        bytes32 processId1,
        bytes32 processId2,
        address seller1,
        address seller2
    ) public {
        vm.assume(design != bytes32(0));
        UsageCounterHarness counter = _deploy();
        Snapshot memory s0 = _snapshot(counter, design, period);

        address(counter).call(abi.encodeCall(counter.accrue, (design, period, processId1, seller1)));
        Snapshot memory s1 = _snapshot(counter, design, period);
        assertGe(s1.c, s0.c);
        assertGe(s1.d, s0.d);
        assertGe(s1.score, s0.score);
        assertGe(s1.total, s0.total);

        address(counter).call(abi.encodeCall(counter.accrue, (design, period, processId2, seller2)));
        Snapshot memory s2 = _snapshot(counter, design, period);
        assertGe(s2.c, s1.c);
        assertGe(s2.d, s1.d);
        assertGe(s2.score, s1.score);
        assertGe(s2.total, s1.total);
    }

    // ── 2. A process is one use of its process design ────────────────

    function check_aProcessIsOneUseOfItsProcessDesign(
        bytes32 design,
        bytes32 processId,
        address seller1,
        address seller2,
        address seller3
    ) public {
        vm.assume(design != bytes32(0));
        vm.assume(seller1 != seller2);
        UsageCounterHarness counter = _deploy();

        counter.accrue(design, 0, processId, seller1);
        counter.accrue(design, 0, processId, seller2);
        (uint64 c, uint64 d,) = counter.accrualOf(design, 0);
        assertEq(c, 1, "one process is one use");
        assertEq(d, 2, "and both sellers are breadth");
        (bytes32 attributed, bool counted, uint8 inPeriod) = counter.processUse(processId);
        assertEq(attributed, design);
        assertTrue(counted);
        assertEq(inPeriod, 0);

        (bool ok,) = address(counter).call(abi.encodeCall(counter.accrue, (design, 1, processId, seller3)));
        assertFalse(ok, "a seller of a process used in an earlier period is refused");
        (c, d,) = counter.accrualOf(design, 1);
        assertEq(c, 0);
        assertEq(d, 0);
    }

    // ── 3. A use counts the same on either route ─────────────────────

    function check_aUseCountsTheSameOnEitherRoute(
        bytes32 design,
        bytes32 processId1,
        bytes32 processId2,
        address seller1,
        address seller2,
        bool firstViaBatch,
        bool secondViaBatch
    ) public {
        vm.assume(design != bytes32(0));
        UsageCounterHarness direct = _deploy();
        UsageCounterHarness mixed = _deploy();

        _tryCount(direct, design, processId1, seller1, false);
        _tryCount(direct, design, processId2, seller2, false);
        _tryCount(mixed, design, processId1, seller1, firstViaBatch);
        _tryCount(mixed, design, processId2, seller2, secondViaBatch);

        Snapshot memory d = _snapshot(direct, design, 0);
        Snapshot memory m = _snapshot(mixed, design, 0);
        assertEq(m.c, d.c, "c is route-blind");
        assertEq(m.d, d.d, "d is route-blind");
        assertEq(m.score, d.score, "the score is route-blind");
        assertEq(m.total, d.total, "the period total is route-blind");
        assertEq(mixed.sellerCounted(processId1, seller1), direct.sellerCounted(processId1, seller1));
        assertEq(mixed.sellerCounted(processId2, seller2), direct.sellerCounted(processId2, seller2));
        assertEq(mixed.sellerSeen(design, 0, seller1), direct.sellerSeen(design, 0, seller1));
        assertEq(mixed.sellerSeen(design, 0, seller2), direct.sellerSeen(design, 0, seller2));
    }

    // ── 4. One tally ─────────────────────────────────────────────────

    function check_scoreOfIsTheOneTally(bytes32 design, address seller, bytes32 processId, bool doDirect, bool doBatch)
        public
    {
        vm.assume(design != bytes32(0));
        UsageCounterHarness counter = _deploy();
        if (doDirect) _tryCount(counter, design, processId, seller, false);
        if (doBatch) _tryCount(counter, design, keccak256(abi.encode(processId)), seller, true);

        (,, uint256 score) = counter.accrualOf(design, 0);
        assertEq(counter.scoreOf(design, 0), score, "scoreOf reads the one tally");
        assertEq(counter.totalScoreIn(0), score, "the period total is that score");
    }

    // ── 5. Periods by arithmetic ─────────────────────────────────────

    /// Every instant lands in period `t / PERIOD` while that is below 256,
    /// and accrual is closed from there on.
    function check_currentPeriod_isTheElapsedTimeOverThePeriodLength(uint256 t) public {
        vm.assume(t <= 300 * uint256(PERIOD));
        UsageCounterHarness counter = _deploy();
        vm.warp(t);
        (bool ok, bytes memory ret) = address(counter).call(abi.encodeCall(counter.currentPeriod, ()));
        if (t < 256 * uint256(PERIOD)) {
            assertTrue(ok);
            assertEq(abi.decode(ret, (uint8)), t / PERIOD);
        } else {
            assertFalse(ok, "after the 256th period, accrual is closed");
        }
    }

    // ── 6. A batch claiming another period ───────────────────────────

    function check_wrongPeriodIsRejected_andOtherPeriodUntouched(bytes32 design, address seller) public {
        vm.assume(design != bytes32(0));
        UsageCounterHarness counter = _deploy();
        vm.warp(PERIOD - 1000);
        UsageCounter.BatchUse[] memory uses = _oneUse(design, keccak256("a-process"), seller);

        (bool wrongOk,) =
            address(counter).call(abi.encodeCall(UsageCounter.applyBatchAccrual, (1, PROVENANCE_LEAF, uses)));
        assertFalse(wrongOk, "a batch cannot land in a period the chain has not opened");
        (bytes32 attributed,,) = counter.processUse(keccak256("a-process"));
        assertEq(attributed, bytes32(0), "the refused batch attributed nothing");

        counter.applyBatchAccrual(0, PROVENANCE_LEAF, uses);
        (,, uint256 other) = counter.accrualOf(design, 1);
        assertEq(other, 0, "recording in period 0 never touches period 1");
    }

    // ── 7. One process design never touches another's ───────────────

    function check_crossProcessDesignIsolation(
        bytes32 designA,
        bytes32 designB,
        address seller,
        bytes32 processId,
        bool viaBatch
    ) public {
        vm.assume(designA != designB && designA != bytes32(0) && designB != bytes32(0));
        UsageCounterHarness counter = _deploy();
        Snapshot memory before = _snapshot(counter, designB, 0);
        _tryCount(counter, designA, processId, seller, viaBatch);
        Snapshot memory afterA = _snapshot(counter, designB, 0);
        (,, uint256 aScore) = counter.accrualOf(designA, 0);
        assertEq(afterA.c, before.c);
        assertEq(afterA.d, before.d);
        assertEq(afterA.score, before.score);
        assertEq(afterA.total - before.total, aScore, "the shared total moves by exactly A's score");
    }

    // ── 8. E-27: a process is attributed once ────────────────────────

    /// Two batch uses of one process, naming any two process designs (zero
    /// meaning "the stored attribution"): the process ends attributed to the
    /// first non-zero one, and the other process design counts nothing of it.
    function check_anAttributionIsWrittenOnceAndNeverChanges(
        bytes32 processId,
        bytes32 first,
        bytes32 second,
        address seller1,
        address seller2
    ) public {
        UsageCounterHarness counter = _deploy();
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _oneUse(first, processId, seller1));
        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _oneUse(second, processId, seller2));

        bytes32 expected = first != bytes32(0) ? first : second;
        (bytes32 attributed,,) = counter.processUse(processId);
        assertEq(attributed, expected, "the first naming fixes the process design");
        if (second != expected && second != bytes32(0)) {
            (uint64 c, uint64 d,) = counter.accrualOf(second, 0);
            assertEq(c, 0, "another process design never counts the process");
            assertEq(d, 0);
        }
    }

    // ── 9. E-26: seasoning is read at the count ──────────────────────

    /// A use counts exactly when the seller's stake is live and has stood
    /// for the seasoning time, and the process design has been registered
    /// for the seasoning time, both at the block's time.
    function check_seasoningReadAtTheCount(
        uint32 seasoning,
        uint32 sellerSince,
        uint32 designAt,
        uint32 t,
        bytes32 design,
        address seller
    ) public {
        vm.assume(design != bytes32(0));
        vm.assume(designAt != 0);
        MockMemberSince members_ = new MockMemberSince();
        MockProcessDesignStake designs_ = new MockProcessDesignStake();
        members_.setLiveSince(seller, sellerSince);
        designs_.setRegisteredAt(design, designAt);
        UsageCounterHarness counter = new UsageCounterHarness(
            address(0xC0FFEE), address(members_), address(designs_), address(this), 1, seasoning, 0, type(uint32).max
        );
        vm.warp(t);

        counter.applyBatchAccrual(0, PROVENANCE_LEAF, _oneUse(design, keccak256("a-process"), seller));
        bool counted = counter.sellerCounted(keccak256("a-process"), seller);
        bool sellerSeasoned = sellerSince != 0 && uint256(sellerSince) + seasoning <= t;
        bool designSeasoned = uint256(designAt) + seasoning <= t;
        assertEq(counted, sellerSeasoned && designSeasoned, "counted exactly when both stakes are seasoned");
        (bytes32 attributed,,) = counter.processUse(keccak256("a-process"));
        assertEq(attributed, design, "the process is attributed whatever the seasoning");
    }
}
