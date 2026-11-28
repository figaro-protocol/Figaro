// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {RpgfMinter} from "src/rewards/RpgfMinter.sol";
import {FlorinToken} from "src/rewards/FlorinToken.sol";
import {ProcessRegistry} from "src/registries/ProcessRegistry.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";

/// @notice Stand-in for UsageCounter so payout arithmetic can be exercised
///         directly, including shapes a real accrual would take many resolved
///         processes to reach. The counter's own counting is proven in
///         UsageCounterTest.
contract StubCounter {
    mapping(uint8 => bool) public closed;
    mapping(uint8 => uint256) public totalScoreIn;
    mapping(bytes32 => mapping(uint8 => uint256)) internal _score;

    function periodCount() external pure returns (uint256) {
        return 256;
    }

    function setClosed(uint8 period, bool v) external {
        closed[period] = v;
    }

    /// @dev Closes every period up to and including `period`.
    function closeThrough(uint8 period) external {
        for (uint256 p = 0; p <= period; ++p) {
            closed[uint8(p)] = true;
        }
    }

    function setScore(bytes32 processDesign, uint8 period, uint256 s) external {
        totalScoreIn[period] = totalScoreIn[period] + s - _score[processDesign][period];
        _score[processDesign][period] = s;
    }

    function periodClosed(uint8 period) external view returns (bool) {
        return closed[period];
    }

    function scoreOf(bytes32 processDesign, uint8 period) external view returns (uint256) {
        return _score[processDesign][period];
    }

    /// @dev HOSTILE override: `totalScoreIn` out of step with the scores, the
    ///      shape a faulty accrual would present. With consistent data the
    ///      minter's backstop is unreachable, so only this stub reaches it.
    function forceTotal(uint8 period, uint256 v) external {
        totalScoreIn[period] = v;
    }
}

contract RpgfMinterTest is Test {
    RpgfMinter minter;
    StubCounter counter;
    FlorinToken florin;
    ProcessRegistry designs;
    MembersRegistry members;

    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address carol = address(0xCA401);
    /// A designer of record who is not a member.
    address eve = address(0xE5E);

    bytes32 constant A = keccak256("process-design-a");
    bytes32 constant B = keccak256("process-design-b");
    bytes32 constant C = keccak256("process-design-c");
    bytes32 constant E = keccak256("process-design-e");

    uint256 constant T0 = 45_000_000 ether;
    uint256 constant T1 = 60_000_000 ether;
    uint256 constant T2 = 82_500_000 ether;
    /// @dev An opening ceiling so high it never binds in these tests: the
    ///      payout is then the pro rata of the budget. The ceiling falls only
    ///      toward a realized rate, so it stays far above any test's need.
    uint256 constant NO_CEILING = type(uint128).max;
    /// @dev 10,000 florins per unit of score, in florin-wei per raw unit.
    uint256 constant R0 = 1e16;

    function _amounts() internal pure returns (uint256[] memory a) {
        a = new uint256[](3);
        (a[0], a[1], a[2]) = (T0, T1, T2);
    }

    /// @dev A minter over a florin of its own, so each test's minter is
    ///      the one registered at the 600M cap.
    function _newMinter(uint256[] memory amounts, uint256 openingCeiling, uint256 maxRelease)
        internal
        returns (RpgfMinter m)
    {
        florin = new FlorinToken();
        m = new RpgfMinter(
            address(florin), address(counter), address(members), address(designs), amounts, openingCeiling, maxRelease
        );
        florin.registerMinter(address(m), 600_000_000 ether);
    }

    function setUp() public {
        counter = new StubCounter();
        designs = new ProcessRegistry(0);
        members = new MembersRegistry(0, 0);

        vm.prank(alice);
        designs.registerProcess(A, "ipfs://a");
        vm.prank(bob);
        designs.registerProcess(B, "ipfs://b");
        vm.prank(carol);
        designs.registerProcess(C, "ipfs://c");
        vm.prank(eve);
        designs.registerProcess(E, "ipfs://e");

        address[3] memory ds = [alice, bob, carol];
        for (uint256 i = 0; i < ds.length; ++i) {
            vm.prank(ds[i]);
            members.register("ipfs://member");
        }

        minter = _newMinter(_amounts(), NO_CEILING, T2);
    }

    function _one(bytes32 k) internal pure returns (bytes32[] memory a) {
        a = new bytes32[](1);
        a[0] = k;
    }

    function _two(bytes32 x, bytes32 y) internal pure returns (bytes32[] memory a) {
        a = new bytes32[](2);
        (a[0], a[1]) = (x, y);
    }

    // ── Pro rata of the period's allocation ─────────────────────────

    function test_paysProRataOfTheClosedPeriod() public {
        counter.setScore(A, 0, 100);
        counter.setScore(B, 0, 50);
        counter.setScore(C, 0, 850);
        counter.setClosed(0, true);

        vm.prank(alice);
        minter.claim(0, _one(A));
        assertEq(florin.balanceOf(alice), (T0 * 100) / 1000);
        vm.prank(bob);
        minter.claim(0, _one(B));
        assertEq(florin.balanceOf(bob), (T0 * 50) / 1000);
    }

    function test_aSoleDesignerTakesTheWholeAllocation() public {
        counter.setScore(C, 0, 500);
        counter.setClosed(0, true);
        vm.prank(carol);
        minter.claim(0, _one(C));
        assertEq(florin.balanceOf(carol), T0);
    }

    function test_severalProcessDesignsSumInOneClaim() public {
        bytes32 a2 = keccak256("process-design-a2");
        vm.prank(alice);
        designs.registerProcess(a2, "ipfs://a2");
        counter.setScore(A, 0, 50);
        counter.setScore(a2, 0, 50);
        counter.setScore(B, 0, 900);
        counter.setClosed(0, true);
        vm.prank(alice);
        minter.claim(0, _two(A, a2));
        assertEq(florin.balanceOf(alice), (T0 * 100) / 1000);
    }

    function test_revertsWhileThePeriodIsStillAccruing() public {
        counter.setScore(A, 0, 100);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.PeriodStillAccruing.selector, uint8(0)));
        minter.claim(0, _one(A));
    }

    // ── E-28: the ceiling, the maximum release and the rollover ─────

    /// @dev Two budgets of 45M and a maximum release above both effective
    ///      budgets, so the maximum never binds.
    function _workedMinter() internal returns (RpgfMinter) {
        uint256[] memory amounts = new uint256[](2);
        (amounts[0], amounts[1]) = (45_000_000 ether, 45_000_000 ether);
        return _newMinter(amounts, R0, 100_000_000 ether);
    }

    /// The plan's worked number under the ceiling that sets itself, to the
    /// wei. Opening ceiling 10,000 florins per unit (1e16 florin-wei per raw
    /// unit, a raw score of 1e6 being one unit). Period 0: one process design
    /// at raw score 2,080,083 is paid 20,800.83 florins, 44,979,199.17 roll
    /// over, and the ceiling binds, so it is unchanged. Period 1: a total of
    /// 10,000 units asks 100M, above the effective budget of 89,979,199.17,
    /// so the budget is shared: the realized rate is 8,997.919917 florins per
    /// unit, above half the ceiling, and it is period 2's ceiling.
    function test_theWorkedNumber() public {
        RpgfMinter m = _workedMinter();
        counter.setScore(A, 0, 2_080_083);
        counter.setClosed(0, true);
        vm.prank(alice);
        m.claim(0, _one(A));
        assertEq(florin.balanceOf(alice), 20_800_830_000_000_000_000_000, "20,800.83 florins");
        assertEq(m.alloc(0), 20_800_830_000_000_000_000_000);
        assertEq(m.carry(), 44_979_199_170_000_000_000_000_000, "44,979,199.17 roll over");
        assertEq(m.ceiling(), R0, "the ceiling bound, so it is unchanged");

        counter.setScore(B, 1, 1e6);
        counter.setScore(C, 1, 1e10 - 1e6);
        counter.setClosed(1, true);
        vm.prank(bob);
        m.claim(1, _one(B));
        assertEq(m.alloc(1), 89_979_199_170_000_000_000_000_000, "the effective budget, whole");
        assertEq(m.carry(), 0, "nothing rolls on");
        assertEq(florin.balanceOf(bob), 8_997_919_917_000_000_000_000, "8,997.919917 florins for one unit");
        assertEq(m.ceiling(), 8_997_919_917_000_000, "period 2's ceiling: the realized rate");
    }

    /// While the ceiling binds, the realized rate is the ceiling and the
    /// ceiling is unchanged. The period's event carries the ceiling it used.
    function test_theCeilingIsUnchangedWhileItBinds() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        counter.setScore(A, 0, 1e9);
        counter.setClosed(0, true);
        vm.expectEmit(true, false, false, true, address(m));
        emit RpgfMinter.PeriodFinalized(0, 1e25, 1e9, T0 - 1e25, R0, R0);
        m.finalize(0);
        assertEq(m.alloc(0), 1e25, "score times ceiling");
        assertEq(m.ceiling(), R0);
    }

    /// A period that shares its budget lowers the ceiling to its realized
    /// rate.
    function test_theCeilingFallsToTheRealizedRateWhenAPeriodShares() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        counter.setScore(A, 0, 6e9);
        counter.setClosed(0, true);
        m.finalize(0);
        assertEq(m.alloc(0), T0, "6,000 units ask 60M; the budget is 45M");
        assertEq(m.ceiling(), 7.5e15, "45M over 6,000 units: 7,500 florins per unit");
    }

    /// One period never lowers the ceiling by more than half, however large
    /// its score.
    function test_theCeilingNeverFallsByMoreThanHalfInOneStep() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        counter.setScore(A, 0, 1e12);
        counter.setClosed(0, true);
        m.finalize(0);
        assertEq(m.ceiling(), R0 / 2, "the realized rate is 45 florins per unit; the ceiling stops at half");
    }

    /// A thin period after a busy one keeps the low ceiling: it never rises.
    function test_theCeilingNeverRises() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        counter.setScore(A, 0, 6e9);
        counter.setScore(A, 1, 1);
        counter.closeThrough(1);
        m.finalize(1);
        assertEq(m.ceiling(), 7.5e15, "the thin period paid its score times the ceiling, and kept it");
        assertEq(m.alloc(1), 7.5e15, "one raw unit at the lowered ceiling");
    }

    /// A period with no score leaves the ceiling as it was.
    function test_anEmptyPeriodLeavesTheCeilingUnchanged() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        counter.setScore(A, 0, 1e12);
        counter.closeThrough(1);
        m.finalize(1);
        assertEq(m.alloc(1), 0);
        assertEq(m.ceiling(), R0 / 2, "period 1 had no score");
    }

    /// The rule runs after the scheduled budgets too: a period past the
    /// schedule that shares what rolled into it lowers the ceiling.
    function test_theRuleRunsAfterTheScheduledPeriods() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        assertEq(m.amountOf(3), 0, "no budget of its own past the schedule");
        counter.setScore(A, 3, 1e10);
        counter.closeThrough(3);
        vm.prank(alice);
        m.claim(3, _one(A));
        assertEq(m.alloc(3), T2, "187.5M rolled in, cut to the 82.5M maximum, which 10,000 units ask past");
        assertEq(m.ceiling(), 8.25e15, "82.5M over 10,000 units");
    }

    /// A claim for an earlier period is paid by the ceiling that held in it,
    /// after a later period lowered the present ceiling.
    function test_aClaimForAnEarlierPeriodIsPaidByThatPeriodsCeiling() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        counter.setScore(A, 0, 1e6);
        counter.setScore(B, 1, 1e12);
        counter.closeThrough(1);
        vm.prank(bob);
        m.claim(1, _one(B));
        assertEq(m.ceiling(), R0 / 2, "period 1 lowered the ceiling");
        vm.prank(alice);
        m.claim(0, _one(A));
        assertEq(florin.balanceOf(alice), 1e6 * R0, "one unit at period 0's ceiling");
    }

    /// The ceiling never reaches zero, which would allocate nothing for good:
    /// a period that allocates less than one wei per raw unit holds it at one.
    function test_theCeilingNeverReachesZero() public {
        uint256[] memory amounts = new uint256[](1);
        amounts[0] = 1;
        RpgfMinter m = _newMinter(amounts, 1, T2);
        counter.setScore(A, 0, 10);
        counter.setScore(A, 1, 10);
        counter.closeThrough(1);
        m.finalize(1);
        assertEq(m.alloc(0), 1, "the one wei of budget");
        assertEq(m.ceiling(), 1, "a realized rate of zero leaves the ceiling at one");
    }

    /// No period releases more than the maximum: an effective budget above
    /// it pays the maximum and rolls the rest over.
    function test_theMaximumReleaseBinds() public {
        RpgfMinter m = _newMinter(_amounts(), NO_CEILING, 50_000_000 ether);
        counter.setScore(A, 0, 1);
        counter.closeThrough(1);
        vm.prank(alice);
        m.claim(0, _one(A));
        assertEq(florin.balanceOf(alice), T0, "45M is below the maximum");
        counter.setScore(A, 1, 1);
        vm.prank(alice);
        m.claim(1, _one(A));
        assertEq(m.alloc(1), 50_000_000 ether, "60M is cut to the maximum");
        assertEq(m.carry(), 10_000_000 ether, "and the rest rolls over");
    }

    /// A period with no score allocates nothing and rolls its whole budget.
    function test_anEmptyPeriodRollsItsWholeBudget() public {
        counter.setScore(A, 1, 1);
        counter.closeThrough(1);
        vm.prank(alice);
        minter.claim(1, _one(A));
        assertEq(minter.alloc(0), 0);
        assertEq(minter.alloc(1), T2, "60M plus the 45M rolled, cut to the maximum of 82.5M");
        assertEq(minter.carry(), T0 + T1 - T2);
        assertEq(florin.balanceOf(alice), T2);
    }

    /// A claim never pays more than score times its period's ceiling.
    function test_aClaimNeverPaysAboveScoreTimesTheCeiling() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        counter.setScore(A, 0, 3_000_000);
        counter.setScore(B, 0, 1_000_000);
        counter.setClosed(0, true);
        vm.prank(alice);
        m.claim(0, _one(A));
        assertEq(florin.balanceOf(alice), 3_000_000 * R0, "score times ceiling while the ceiling binds");
    }

    /// The conservation law and the ceiling's rule, fuzzed over four periods
    /// of any totals, shared periods among them: each period allocates and
    /// rolls over its own amount and what rolled in; no allocation exceeds
    /// the maximum or score times the period's ceiling; each claim pays at
    /// most score times that ceiling and the period mints at most its
    /// allocation; the ceiling never rises, never falls by more than half
    /// and never reaches zero; the allocations and the last carry sum to the
    /// budgets.
    function testFuzz_carryConserves(uint64 s0, uint64 s1, uint64 s2, uint64 s3, uint96 opening, uint96 maxRelease)
        public
    {
        opening = uint96(bound(opening, 1, 1e24));
        maxRelease = uint96(bound(maxRelease, 1, 100_000_000 ether));
        RpgfMinter m = _newMinter(_amounts(), opening, maxRelease);
        uint64[4] memory s = [s0, s1, s2, s3];
        for (uint256 p = 0; p < 4; ++p) {
            counter.setScore(A, uint8(p), s[p]);
        }
        counter.closeThrough(3);

        uint256 carryIn = 0;
        uint256 sumAlloc = 0;
        for (uint256 p = 0; p < 4; ++p) {
            uint256 r = m.ceiling();
            m.finalize(uint8(p));
            uint256 a = m.alloc(uint8(p));
            assertEq(a + m.carry(), m.amountOf(uint8(p)) + carryIn, "alloc + carry = amount + carry in");
            assertLe(a, maxRelease, "at most the maximum");
            assertLe(a, uint256(s[p]) * r, "at most score times the period's ceiling");
            assertEq(m.total(uint8(p)), s[p], "the total is stored as read");
            uint256 next = m.ceiling();
            assertLe(next, r, "the ceiling never rises");
            assertGe(next, r / 2, "nor falls by more than half");
            assertGe(next, 1, "nor reaches zero");
            if (a != 0) {
                uint256 before = florin.balanceOf(alice);
                vm.prank(alice);
                m.claim(uint8(p), _one(A));
                uint256 paid = florin.balanceOf(alice) - before;
                assertLe(paid, uint256(s[p]) * r, "a claim at most score times the period's ceiling");
                assertLe(m.minted(uint8(p)), a, "minted at most allocated");
            }
            carryIn = m.carry();
            sumAlloc += a;
        }
        assertEq(sumAlloc + m.carry(), T0 + T1 + T2, "nothing is created or lost");
    }

    /// The review's finding 1: a claim of an EARLIER period after a later
    /// one, and a finalization of either again, change nothing of what the
    /// later one wrote.
    function test_aClaimOfAnEarlierPeriodAfterALaterOneChangesNothing() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        counter.setScore(A, 0, 1e6);
        counter.setScore(B, 1, 1e12);
        counter.closeThrough(1);
        vm.prank(bob);
        m.claim(1, _one(B));
        uint256 carry1 = m.carry();
        uint256 a0 = m.alloc(0);
        uint256 a1 = m.alloc(1);
        uint256 r2 = m.ceiling();

        vm.prank(alice);
        m.claim(0, _one(A));
        m.finalize(1);
        m.finalize(0);

        assertEq(m.finalizedThrough(), 2, "never moves back");
        assertEq(m.carry(), carry1, "the carry out of period 1 stands");
        assertEq(m.alloc(0), a0);
        assertEq(m.alloc(1), a1, "period 1 is not finalized a second time");
        assertEq(m.ceiling(), r2, "nor is the present ceiling");
        assertLe(m.minted(1), m.alloc(1));
    }

    /// Splitting one designer's process designs across several claims never
    /// mints more than one claim of the whole list.
    function testFuzz_splitClaimsNeverMintMoreThanOne(uint64 sa, uint64 sb, uint64 sc, uint64 other, bool pairFirst)
        public
    {
        bytes32[3] memory ds = [keccak256("alice-1"), keccak256("alice-2"), keccak256("alice-3")];
        uint64[3] memory scores = [sa, sb, sc];
        for (uint256 i = 0; i < 3; ++i) {
            vm.prank(alice);
            designs.registerProcess(ds[i], "ipfs://alice");
            counter.setScore(ds[i], 0, scores[i]);
        }
        counter.setScore(B, 0, other);
        counter.setClosed(0, true);
        bytes32[] memory whole = new bytes32[](3);
        (whole[0], whole[1], whole[2]) = (ds[0], ds[1], ds[2]);
        uint256 oneClaim = minter.claimable(0, alice, whole);

        if (pairFirst) {
            _claimIfAny(_two(ds[0], ds[1]));
            _claimIfAny(_one(ds[2]));
        } else {
            for (uint256 i = 0; i < 3; ++i) {
                _claimIfAny(_one(ds[i]));
            }
        }
        assertLe(florin.balanceOf(alice), oneClaim, "split claims never mint more than one");
        assertLe(minter.minted(0), minter.alloc(0));
    }

    function _claimIfAny(bytes32[] memory list) internal {
        if (minter.claimable(0, alice, list) == 0) return;
        vm.prank(alice);
        minter.claim(0, list);
    }

    /// Finalizing all 256 periods: the gas of one call from nothing, and of
    /// the same work in chunks of 64, every period with a score so every
    /// store is a fresh slot. A late claim is never starved: anyone may
    /// finalize in chunks first.
    function test_Gas_finalizingAll256Periods() public {
        for (uint256 p = 0; p < 256; ++p) {
            counter.setScore(A, uint8(p), 1e12);
        }
        counter.closeThrough(255);
        uint256 snap = vm.snapshotState();

        uint256 before = gasleft();
        minter.finalize(255);
        uint256 whole = before - gasleft();
        emit log_named_uint("finalize_255_from_nothing_gas", whole);
        assertEq(minter.finalizedThrough(), 256);

        vm.revertToState(snap);
        uint256 largestChunk;
        for (uint256 upTo = 63; upTo < 256; upTo += 64) {
            before = gasleft();
            minter.finalize(uint8(upTo));
            uint256 used = before - gasleft();
            if (used > largestChunk) largestChunk = used;
        }
        emit log_named_uint("finalize_chunk_of_64_gas", largestChunk);
        assertEq(minter.finalizedThrough(), 256);
        assertLe(largestChunk, 10_000_000, "a chunk of 64 periods fits a block with room to spare");
    }

    /// Periods are finalized in order, each only once closed, by anyone.
    function test_finalizeRunsInOrderOnlyOverClosedPeriods() public {
        counter.setScore(A, 0, 1);
        counter.setScore(A, 1, 1);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.PeriodStillAccruing.selector, uint8(0)));
        minter.finalize(0);

        counter.setClosed(1, true);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.PeriodStillAccruing.selector, uint8(0)));
        minter.finalize(1);

        counter.setClosed(0, true);
        vm.prank(address(0xD00D));
        minter.finalize(1);
        assertEq(minter.finalizedThrough(), 2, "periods 0 and 1 are final");
        uint256 a0 = minter.alloc(0);
        counter.setScore(A, 0, 999);
        minter.finalize(1);
        assertEq(minter.alloc(0), a0, "a finalized allocation is written once");
    }

    /// `claimable` quotes what a claim would mint, before anything is finalized.
    function test_claimableMatchesTheClaim() public {
        counter.setScore(A, 0, 300);
        counter.setScore(B, 0, 700);
        counter.setScore(A, 1, 1);
        counter.closeThrough(1);
        uint256 quote = minter.claimable(1, alice, _one(A));
        assertEq(minter.finalizedThrough(), 0, "a quote finalizes nothing");
        vm.prank(alice);
        minter.claim(1, _one(A));
        assertEq(florin.balanceOf(alice), quote);
        assertEq(quote, T1, "period 0 allocated its whole 45M, so period 1 pays its own 60M");
    }

    /// `claimable` walks the ceiling's step for periods not yet finalized, so
    /// a quote for a later period is paid at the ceiling an earlier period left,
    /// and the claim then mints exactly the quote. Period 0's score asks 60M of
    /// a 45M budget, so it shares: the realized rate is 7.5e15, and period 1
    /// pays 7.5e21 for one unit where the opening ceiling would pay 1e22.
    function test_claimableWalksTheCeilingsStep() public {
        RpgfMinter m = _newMinter(_amounts(), R0, T2);
        counter.setScore(B, 0, 6e9);
        counter.setScore(A, 1, 1e6);
        counter.closeThrough(1);
        uint256 quote = m.claimable(1, alice, _one(A));
        assertEq(m.finalizedThrough(), 0, "a quote finalizes nothing");
        assertEq(quote, 7.5e21, "paid at the ceiling period 0 left, not the opening one");
        vm.prank(alice);
        m.claim(1, _one(A));
        assertEq(florin.balanceOf(alice), quote, "the claim mints the quote");
        assertEq(m.ceiling(), 7.5e15, "the ceiling period 1 was paid at");
    }

    // ── The backstop ────────────────────────────────────────────────

    /// The real counter's totals keep every claim inside its period's
    /// allocation, so only a stub that reports a total below a design's own
    /// score reaches the backstop. It refuses the over-mint.
    function test_backstopTheRealCounterCannotReach_refusesOverMintOnStubbedInconsistentData() public {
        counter.setScore(A, 0, 100);
        counter.forceTotal(0, 10);
        counter.setClosed(0, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.PeriodBudgetExceeded.selector, 0));
        minter.claim(0, _one(A));
        assertEq(minter.minted(0), 0);
    }

    function test_mintedTracksThePeriodSpend() public {
        counter.setScore(A, 0, 100);
        counter.setScore(B, 0, 300);
        counter.setClosed(0, true);
        vm.prank(alice);
        minter.claim(0, _one(A));
        vm.prank(bob);
        minter.claim(0, _one(B));
        assertEq(minter.minted(0), florin.balanceOf(alice) + florin.balanceOf(bob));
        assertLe(minter.minted(0), minter.alloc(0));
    }

    // ── The designer of record ──────────────────────────────────────

    function test_revertsWhenNotDesignerOfRecord() public {
        counter.setScore(A, 0, 100);
        counter.setClosed(0, true);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotDesignerOfRecord.selector, A, bob));
        minter.claim(0, _one(A));
    }

    function test_revertsOnAnUnregisteredProcessDesign() public {
        bytes32 unknown = keccak256("never-registered");
        counter.setScore(unknown, 0, 100);
        counter.setClosed(0, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotDesignerOfRecord.selector, unknown, alice));
        minter.claim(0, _one(unknown));
    }

    /// A designer that withdrew its process design's stake before claiming
    /// forfeits the period: the share stays allocated and is never minted.
    function test_aWithdrawnStakeForfeitsTheReward() public {
        counter.setScore(A, 0, 100);
        counter.setClosed(0, true);
        vm.prank(alice);
        designs.withdrawDeposit(A);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotDesignerOfRecord.selector, A, alice));
        minter.claim(0, _one(A));
    }

    // ── Claimed once per process design per period ──────────────────

    function test_claimsOncePerProcessDesignPerPeriod() public {
        counter.setScore(A, 0, 100);
        counter.setClosed(0, true);
        vm.prank(alice);
        minter.claim(0, _one(A));
        vm.prank(alice);
        vm.expectRevert(RpgfMinter.NothingToClaim.selector);
        minter.claim(0, _one(A));
    }

    function test_aListWithAClaimedDesignPaysOnlyTheUnclaimedOnes() public {
        bytes32 a2 = keccak256("process-design-a2");
        vm.prank(alice);
        designs.registerProcess(a2, "ipfs://a2");
        counter.setScore(A, 0, 100);
        counter.setScore(a2, 0, 300);
        counter.setClosed(0, true);
        vm.prank(alice);
        minter.claim(0, _one(A));
        uint256 first = florin.balanceOf(alice);
        vm.prank(alice);
        minter.claim(0, _two(A, a2));
        assertEq(florin.balanceOf(alice) - first, (T0 * 300) / 400);
    }

    function test_aDuplicateCannotInflateTheShare() public {
        counter.setScore(A, 0, 100);
        counter.setScore(B, 0, 100);
        counter.setClosed(0, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.DuplicateProcessDesign.selector, A));
        minter.claim(0, _two(A, A));
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.DuplicateProcessDesign.selector, A));
        minter.claimable(0, alice, _two(A, A));
    }

    function test_revertsWhenThePeriodHasNoScore() public {
        counter.setClosed(0, true);
        vm.prank(alice);
        vm.expectRevert(RpgfMinter.NothingToClaim.selector);
        minter.claim(0, _one(A));
    }

    function test_revertsOnAnEmptyList() public {
        counter.setClosed(0, true);
        vm.prank(alice);
        vm.expectRevert(RpgfMinter.NoProcessDesigns.selector);
        minter.claim(0, new bytes32[](0));
    }

    function test_periodsAreIndependent() public {
        counter.setScore(A, 0, 100);
        counter.setScore(A, 1, 100);
        counter.closeThrough(1);
        vm.prank(alice);
        minter.claim(0, _one(A));
        vm.prank(alice);
        minter.claim(1, _one(A));
        assertEq(florin.balanceOf(alice), T0 + T1);
    }

    // ── The designer's member stake ─────────────────────────────────

    function test_revertsWhenTheDesignerIsNotALiveMember() public {
        counter.setScore(E, 0, 100);
        counter.setClosed(0, true);
        vm.prank(eve);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotLiveMember.selector, eve));
        minter.claim(0, _one(E));
    }

    function test_claimableQuotesZeroForANonMember() public {
        counter.setScore(E, 0, 100);
        counter.setClosed(0, true);
        assertEq(minter.claimable(0, eve, _one(E)), 0);
        vm.prank(eve);
        members.register("ipfs://eve");
        assertEq(minter.claimable(0, eve, _one(E)), T0);
    }

    function test_aDesignerWhoRegistersAgainIsPaidAgain() public {
        counter.setScore(A, 0, 100);
        counter.setClosed(0, true);
        vm.prank(alice);
        members.requestWithdrawal();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotLiveMember.selector, alice));
        minter.claim(0, _one(A));
        vm.prank(alice);
        members.register("ipfs://alice-again");
        vm.prank(alice);
        minter.claim(0, _one(A));
        assertEq(florin.balanceOf(alice), T0);
    }

    // ── The constructor ─────────────────────────────────────────────

    function test_constructor_rejectsZeroAddresses() public {
        uint256[] memory a = _amounts();
        address f = address(florin);
        address c = address(counter);
        address m = address(members);
        address d = address(designs);
        vm.expectRevert(RpgfMinter.ZeroAddress.selector);
        new RpgfMinter(address(0), c, m, d, a, 1, T2);
        vm.expectRevert(RpgfMinter.ZeroAddress.selector);
        new RpgfMinter(f, address(0), m, d, a, 1, T2);
        vm.expectRevert(RpgfMinter.ZeroAddress.selector);
        new RpgfMinter(f, c, address(0), d, a, 1, T2);
        vm.expectRevert(RpgfMinter.ZeroAddress.selector);
        new RpgfMinter(f, c, m, address(0), a, 1, T2);
    }

    function test_constructor_rejectsAScheduleItCannotHold() public {
        address f = address(florin);
        address c = address(counter);
        address m = address(members);
        address d = address(designs);
        vm.expectRevert(RpgfMinter.NoScheduledPeriods.selector);
        new RpgfMinter(f, c, m, d, new uint256[](0), 1, T2);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.TooManyScheduledPeriods.selector, 257, 256));
        new RpgfMinter(f, c, m, d, new uint256[](257), 1, T2);
        vm.expectRevert(RpgfMinter.ZeroMaxRelease.selector);
        new RpgfMinter(f, c, m, d, _amounts(), 1, 0);
        vm.expectRevert(RpgfMinter.ZeroCeiling.selector);
        new RpgfMinter(f, c, m, d, _amounts(), 0, T2);
    }

    function test_theScheduleReadsBack() public view {
        assertEq(minter.scheduledPeriods(), 3);
        assertEq(minter.periodCount(), 256);
        assertEq(minter.amountOf(0), T0);
        assertEq(minter.amountOf(2), T2);
        assertEq(minter.amountOf(3), 0);
        assertEq(minter.maxRelease(), T2);
        assertEq(minter.openingCeiling(), NO_CEILING);
        assertEq(minter.ceiling(), NO_CEILING, "before any period is final, the ceiling is the opening one");
        assertEq(minter.CEILING_STEP_DIVISOR(), 2);
    }
}
