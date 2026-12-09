// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {UsageCounter} from "src/rewards/UsageCounter.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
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

/// @notice Core stand-in that reports every order RESOLVED, under a fixed
///         domain, so `recordUse` itself runs symbolically: the counter reads
///         the Core's status and domain and nothing else of it.
contract MockResolvedCore {
    bytes32 public constant DOMAIN_SEPARATOR = keccak256("halmos-core-domain");

    function orderStatus(bytes32) external pure returns (uint8) {
        return 2;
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
        uint64 _seasoning,
        uint64 _genesis,
        uint64 _periodLength
    ) UsageCounter(_core, _members, _processDesigns, _batchVerifier, _seasoning, _genesis, _periodLength) {}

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
///           2  each seller of a process is one count of its process design,
///              and a seller of it in a later period adds nothing
///              (check_eachSellerOfAProcessIsOneCount);
///           3  a use counts the same on either route
///              (check_aUseCountsTheSameOnEitherRoute);
///           4  the period total is the sum of the tallies, one count at a
///              time (check_thePeriodTotalIsTheSumOfTheTallies);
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
contract HalmosUsageCounter is Test {
    bytes32 internal constant PROVENANCE_LEAF = keccak256("figaro-agreement-provenance");
    uint64 internal constant PERIOD = 1_000_000;

    struct Snapshot {
        uint256 tally;
        uint256 total;
    }

    /// @dev One counter per check, from an empty state: genesis 0, periods
    ///      of 1,000,000 seconds, no seasoning. The clock
    ///      is set inside period 0; a check that needs another instant warps
    ///      after the deploy.
    function _deploy() internal returns (UsageCounterHarness) {
        vm.warp(PERIOD - 1000);
        return new UsageCounterHarness(
            address(new MockResolvedCore()),
            address(new MockMemberSince()),
            address(new MockProcessDesignStake()),
            address(this),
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
        s.tally = counter.tallyOf(design, period);
        s.total = counter.totalTallyIn(period);
    }

    function _oneUse(bytes32 design, bytes32 processId, address seller)
        internal
        pure
        returns (UsageCounter.BatchUse[] memory uses)
    {
        uses = new UsageCounter.BatchUse[](1);
        uses[0] = UsageCounter.BatchUse(design, processId, seller);
    }

    bytes32 internal constant AGR = keccak256("an-agreement");

    /// @dev 0x-prefixed lowercase hex of a bytes32, as canonical JSON renders it.
    function _hex(bytes32 value) internal pure returns (bytes memory out) {
        bytes16 alphabet = 0x30313233343536373839616263646566;
        out = new bytes(66);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i = 0; i < 32; i++) {
            out[2 + i * 2] = alphabet[uint8(value[i]) >> 4];
            out[3 + i * 2] = alphabet[uint8(value[i]) & 0x0f];
        }
    }

    /// @dev A first order of its own process whose agreement is the one
    ///      provenance leaf naming `AGR` and `design`: a one-leaf tree, whose
    ///      root is the leaf and whose proof is empty.
    function _rootOrder(bytes32 design, address seller, uint256 salt)
        internal
        pure
        returns (CommitmentTypes.Commitment memory c)
    {
        bytes memory json =
            abi.encodePacked('{"agreementHash":"', _hex(AGR), '","processDesignHash":"', _hex(design), '"}');
        c.buyer = address(0xB0B);
        c.seller = seller;
        c.token = address(0x70CE);
        c.payment = 1;
        c.runningTotal = 1;
        c.checkoutHash = CommitmentTypes.clauseLeaf(PROVENANCE_LEAF, keccak256(json));
        c.salt = salt;
        c.commitDeadline = 1;
    }

    /// @dev The process id the counter derives for a first order.
    function _pidOf(UsageCounterHarness counter, CommitmentTypes.Commitment memory c) internal view returns (bytes32) {
        bytes32 domain = MockResolvedCore(address(counter.core())).DOMAIN_SEPARATOR();
        return keccak256(abi.encodePacked("\x19\x01", domain, CommitmentTypes.hashStruct(c)));
    }

    /// @dev One use of `design` by the first order of process `salt`: on the
    ///      direct route `recordUse` itself, with the provenance proof, on the
    ///      batch route a one-use batch for the same process. A refusal stands,
    ///      and leaves the state as it was. Returns whether the call succeeded
    ///      and the process id.
    function _tryCount(UsageCounterHarness counter, bytes32 design, uint256 salt, address seller, bool viaBatch)
        internal
        returns (bool ok, bytes32 processId)
    {
        CommitmentTypes.Commitment memory c = _rootOrder(design, seller, salt);
        processId = _pidOf(counter, c);
        if (viaBatch) {
            (ok,) = address(counter)
                .call(
                    abi.encodeCall(
                        UsageCounter.applyBatchAccrual, (0, PROVENANCE_LEAF, _oneUse(design, processId, seller))
                    )
                );
        } else {
            (ok,) = address(counter).call(abi.encodeCall(UsageCounter.recordUse, (c, AGR, design, new bytes32[](0))));
        }
    }

    // ── 0. Reachability: a property path counts ──────────────────────

    /// The paths the properties below assert over do reach a count. On a
    /// fresh counter every gate passes (live, seasoned stakes, the open
    /// period), so `recordUse` itself, with its provenance proof, must
    /// succeed and count once, and the same use by a batch must count once.
    /// A property whose every path reverted would hold vacuously; this one
    /// fails when the count is unreachable.
    function check_reach_aUseCountsOnEitherRoute(bytes32 design, address seller, uint256 salt, bool viaBatch) public {
        vm.assume(design != bytes32(0));
        UsageCounterHarness counter = _deploy();
        (bool ok, bytes32 processId) = _tryCount(counter, design, salt, seller, viaBatch);
        assertTrue(ok, "the call succeeds");
        assertTrue(counter.sellerCounted(processId, seller), "the seller is counted");
        assertEq(counter.tallyOf(design, 0), 1, "one count");
        assertEq(counter.totalTallyIn(0), 1, "one in the period");
    }

    // ── 1. Direct accrual is monotone ────────────────────────────────

    /// Two uses through `recordUse` itself. The first always counts on a
    /// fresh counter, and the second counts exactly when it is another
    /// (process, seller) pair; each call moves the tally and the period
    /// total by one when it succeeds and by nothing when it is refused.
    function check_directAccrualMonotone(bytes32 design, uint256 salt1, uint256 salt2, address seller1, address seller2)
        public
    {
        vm.assume(design != bytes32(0));
        UsageCounterHarness counter = _deploy();
        Snapshot memory s0 = _snapshot(counter, design, 0);

        (bool ok1, bytes32 pid1) = _tryCount(counter, design, salt1, seller1, false);
        Snapshot memory s1 = _snapshot(counter, design, 0);
        assertTrue(ok1, "the first use counts");
        assertEq(s1.tally, s0.tally + 1, "by one");
        assertEq(s1.total - s0.total, s1.tally - s0.tally, "the total moves with the tally");

        (bool ok2, bytes32 pid2) = _tryCount(counter, design, salt2, seller2, false);
        Snapshot memory s2 = _snapshot(counter, design, 0);
        bool samePair = pid1 == pid2 && seller1 == seller2;
        assertEq(ok2, !samePair, "the second counts exactly when it is another pair");
        assertEq(s2.tally, s1.tally + (ok2 ? 1 : 0), "one count at most, and only on success");
        assertEq(s2.total - s1.total, s2.tally - s1.tally, "the total moves with the tally");
    }

    // ── 2. Each seller of a process is one count ─────────────────────

    function check_eachSellerOfAProcessIsOneCount(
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
        assertEq(counter.tallyOf(design, 0), 2, "two sellers of one process are two counts");
        (bytes32 attributed, bool counted, uint8 inPeriod) = counter.processUse(processId);
        assertEq(attributed, design);
        assertTrue(counted);
        assertEq(inPeriod, 0);

        (bool ok,) = address(counter).call(abi.encodeCall(counter.accrue, (design, 1, processId, seller3)));
        assertFalse(ok, "a seller of a process used in an earlier period is refused");
        assertEq(counter.tallyOf(design, 1), 0);
    }

    // ── 3. A use counts the same on either route ─────────────────────

    /// The two counters are deployed alike, so a process has the same id on
    /// both. The first use counts on either route; then both counters hold
    /// the same tally, total and counted sellers whatever routes were taken.
    function check_aUseCountsTheSameOnEitherRoute(
        bytes32 design,
        uint256 salt1,
        uint256 salt2,
        address seller1,
        address seller2,
        bool firstViaBatch,
        bool secondViaBatch
    ) public {
        vm.assume(design != bytes32(0));
        UsageCounterHarness direct = _deploy();
        UsageCounterHarness mixed = _deploy();

        {
            (bool d1,) = _tryCount(direct, design, salt1, seller1, false);
            _tryCount(direct, design, salt2, seller2, false);
            (bool m1,) = _tryCount(mixed, design, salt1, seller1, firstViaBatch);
            _tryCount(mixed, design, salt2, seller2, secondViaBatch);
            assertTrue(d1 && m1, "the first use succeeds on either route");
        }
        bytes32 pid1 = _pidOf(direct, _rootOrder(design, seller1, salt1));
        bytes32 pid2 = _pidOf(direct, _rootOrder(design, seller2, salt2));
        assertTrue(direct.sellerCounted(pid1, seller1), "and counts");

        assertEq(mixed.tallyOf(design, 0), direct.tallyOf(design, 0), "the tally is route-blind");
        assertEq(mixed.totalTallyIn(0), direct.totalTallyIn(0), "the period total is route-blind");
        assertEq(mixed.sellerCounted(pid1, seller1), direct.sellerCounted(pid1, seller1));
        assertEq(mixed.sellerCounted(pid2, seller2), direct.sellerCounted(pid2, seller2));
    }

    // ── 4. The period total is the sum of the tallies ────────────────

    function check_thePeriodTotalIsTheSumOfTheTallies(
        bytes32 designA,
        bytes32 designB,
        address seller,
        uint256 salt,
        bool aViaBatch,
        bool bViaBatch
    ) public {
        vm.assume(designA != designB && designA != bytes32(0) && designB != bytes32(0));
        vm.assume(salt < type(uint256).max);
        UsageCounterHarness counter = _deploy();
        (bool okA,) = _tryCount(counter, designA, salt, seller, aViaBatch);
        (bool okB,) = _tryCount(counter, designB, salt + 1, seller, bViaBatch);
        assertTrue(okA && okB, "two processes under two designs: both calls succeed");
        assertEq(counter.tallyOf(designA, 0) + counter.tallyOf(designB, 0), 2, "and both count");
        assertEq(
            counter.totalTallyIn(0),
            counter.tallyOf(designA, 0) + counter.tallyOf(designB, 0),
            "the total is the sum of the tallies"
        );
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
        assertEq(counter.tallyOf(design, 1), 0, "recording in period 0 never touches period 1");
        assertEq(counter.totalTallyIn(1), 0);
    }

    // ── 7. One process design never touches another's ───────────────

    function check_crossProcessDesignIsolation(
        bytes32 designA,
        bytes32 designB,
        address seller,
        uint256 salt,
        bool viaBatch
    ) public {
        vm.assume(designA != designB && designA != bytes32(0) && designB != bytes32(0));
        UsageCounterHarness counter = _deploy();
        Snapshot memory before = _snapshot(counter, designB, 0);
        (bool ok,) = _tryCount(counter, designA, salt, seller, viaBatch);
        assertTrue(ok, "the use of A succeeds");
        assertEq(counter.tallyOf(designA, 0), 1, "and counts under A");
        Snapshot memory afterA = _snapshot(counter, designB, 0);
        assertEq(afterA.tally, before.tally);
        assertEq(
            afterA.total - before.total, counter.tallyOf(designA, 0), "the shared total moves by exactly A's count"
        );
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
            assertEq(counter.tallyOf(second, 0), 0, "another process design never counts the process");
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
            address(0xC0FFEE), address(members_), address(designs_), address(this), seasoning, 0, type(uint32).max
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
