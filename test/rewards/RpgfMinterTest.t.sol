// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {RpgfMinter} from "src/rewards/RpgfMinter.sol";
import {FlorinToken} from "src/rewards/FlorinToken.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {PROCESS_DESIGN_KIND} from "src/rewards/ProcessDesignKind.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";

/// @notice Stand-in for UsageCounter so the release and the shares can be
///         exercised directly, including shapes a real counter would take
///         many resolved processes to reach. The counter's own counting is
///         proven in UsageCounterTest.
contract StubCounter {
    mapping(uint8 => bool) public closed;
    mapping(uint8 => uint256) public totalTallyIn;
    mapping(bytes32 => mapping(uint8 => uint256)) public tallyOf;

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

    function setTally(bytes32 processDesign, uint8 period, uint256 t) external {
        totalTallyIn[period] = totalTallyIn[period] + t - tallyOf[processDesign][period];
        tallyOf[processDesign][period] = t;
    }

    function periodClosed(uint8 period) external view returns (bool) {
        return closed[period];
    }

    /// @dev HOSTILE override: `totalTallyIn` out of step with the tallies, the
    ///      shape a faulty counter would present. With consistent data the
    ///      minter's backstop is unreachable, so only this stub reaches it.
    function forceTotal(uint8 period, uint256 v) external {
        totalTallyIn[period] = v;
    }
}

/// @notice RpgfMinter — each half-year with counted use releases 1/32 of the
///         florins still in the designers' reserve, a half-year with none
///         releases nothing, and a period's release is shared among process
///         designs in proportion to their tallies. Every test here is a
///         property of that rule or of who may claim.
contract RpgfMinterTest is Test {
    RpgfMinter minter;
    StubCounter counter;
    FlorinToken florin;
    KeyRegistry designs;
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

    /// @dev The designers' reserve and the divisor the deploy passes.
    uint256 constant RESERVE = 600_000_000 ether;
    uint256 constant DIVISOR = 32;
    /// @dev What the first period with use releases: 18,750,000 florins.
    uint256 constant FIRST = RESERVE / DIVISOR;

    /// @dev A minter over a florin of its own, registered at the reserve.
    function _newMinter(uint256 reserve, uint256 divisor) internal returns (RpgfMinter m) {
        florin = new FlorinToken();
        m = new RpgfMinter(address(florin), address(counter), address(members), address(designs), reserve, divisor);
        florin.registerMinter(address(m), reserve);
    }

    function setUp() public {
        counter = new StubCounter();
        designs = new KeyRegistry(0);
        members = new MembersRegistry(0, 0);

        vm.prank(alice);
        designs.register(PROCESS_DESIGN_KIND, A, "ipfs://a");
        vm.prank(bob);
        designs.register(PROCESS_DESIGN_KIND, B, "ipfs://b");
        vm.prank(carol);
        designs.register(PROCESS_DESIGN_KIND, C, "ipfs://c");
        vm.prank(eve);
        designs.register(PROCESS_DESIGN_KIND, E, "ipfs://e");

        address[3] memory ds = [alice, bob, carol];
        for (uint256 i = 0; i < ds.length; ++i) {
            vm.prank(ds[i]);
            members.register("ipfs://member");
        }

        minter = _newMinter(RESERVE, DIVISOR);
    }

    function _one(bytes32 k) internal pure returns (bytes32[] memory a) {
        a = new bytes32[](1);
        a[0] = k;
    }

    function _two(bytes32 x, bytes32 y) internal pure returns (bytes32[] memory a) {
        a = new bytes32[](2);
        (a[0], a[1]) = (x, y);
    }

    // ── Rule 1: the release ─────────────────────────────────────────

    function test_theFirstPeriodWithUseReleasesAThirtySecondOfTheReserve() public {
        counter.setTally(A, 0, 1);
        counter.setClosed(0, true);
        minter.finalize(0);
        assertEq(minter.alloc(0), FIRST, "600M / 32");
        assertEq(FIRST, 18_750_000 ether);
        assertEq(minter.released(), FIRST);
    }

    /// Each period with use releases a thirty-second of what is left.
    function test_eachReleaseIsAThirtySecondOfWhatIsLeft() public {
        for (uint256 p = 0; p < 3; ++p) {
            counter.setTally(A, uint8(p), 1);
        }
        counter.closeThrough(2);
        minter.finalize(2);
        uint256 left = RESERVE;
        for (uint256 p = 0; p < 3; ++p) {
            assertEq(minter.alloc(uint8(p)), left / DIVISOR);
            left -= left / DIVISOR;
        }
        assertEq(minter.released(), RESERVE - left);
    }

    /// A period with no counted use releases nothing and leaves the reserve
    /// where it was: the next period with use releases what it would have.
    function test_anEmptyPeriodChangesNothing() public {
        counter.setTally(A, 1, 7);
        counter.closeThrough(1);
        minter.finalize(1);
        assertEq(minter.alloc(0), 0, "period 0 counted no use");
        assertEq(minter.alloc(1), FIRST, "period 1 releases what period 0 would have");
        assertEq(minter.released(), FIRST);
    }

    /// The release depends only on the reserve left, never on how much use
    /// the period counted: one count or a billion release the same.
    function testFuzz_theReleaseNeverDependsOnTheAmountOfUse(uint64 small, uint64 large) public {
        uint256 s = bound(small, 1, type(uint64).max);
        uint256 l = bound(large, 1, type(uint64).max);
        uint256 snap = vm.snapshotState();
        counter.setTally(A, 0, s);
        counter.setClosed(0, true);
        minter.finalize(0);
        uint256 withSmall = minter.alloc(0);

        vm.revertToState(snap);
        counter.setTally(A, 0, l);
        counter.setTally(B, 0, l);
        counter.setClosed(0, true);
        minter.finalize(0);
        assertEq(minter.alloc(0), withSmall, "the same release");
    }

    /// Over every period, whatever the use, the allocations never sum above
    /// the reserve.
    function testFuzz_allocationsNeverSumAboveTheReserve(uint256 seed, uint256 divisor) public {
        divisor = bound(divisor, 1, 64);
        RpgfMinter m = _newMinter(RESERVE, divisor);
        for (uint256 p = 0; p < 256; ++p) {
            if (uint256(keccak256(abi.encode(seed, p))) % 3 != 0) counter.setTally(A, uint8(p), p + 1);
        }
        counter.closeThrough(255);
        m.finalize(255);
        uint256 sum;
        for (uint256 p = 0; p < 256; ++p) {
            sum += m.alloc(uint8(p));
        }
        assertEq(sum, m.released(), "released is the sum of the allocations");
        assertLe(sum, RESERVE, "never above the reserve");
    }

    /// `_finalizeThrough` narrows its loop counter with `uint8(q)`. The loop
    /// bound, `q <= upTo` with `upTo` a `uint8`, is what keeps the cast from
    /// truncating; this test holds what the cast is for: from any first
    /// period to any last, each period is finalized once, in order, under its
    /// own number and with its own total tally, period 255 included.
    function testFuzz_finalizeWritesEachPeriodUnderItsOwnNumber(uint8 from, uint8 upTo) public {
        for (uint256 p = 0; p < 256; ++p) {
            counter.setTally(A, uint8(p), p + 1);
        }
        counter.closeThrough(255);
        if (from > 0) minter.finalize(from - 1);

        vm.recordLogs();
        minter.finalize(upTo);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        uint256 expected = upTo >= from ? uint256(upTo) - from + 1 : 0;
        assertEq(logs.length, expected, "one event for each period not yet final, and no other");
        for (uint256 i = 0; i < logs.length; ++i) {
            assertEq(logs[i].topics[0], RpgfMinter.PeriodFinalized.selector, "the event is PeriodFinalized");
            assertEq(uint256(logs[i].topics[1]), uint256(from) + i, "under its own number, in order");
            (, uint256 totalTally,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
            assertEq(totalTally, uint256(from) + i + 1, "with its own period's total tally");
        }
        uint256 through = upTo >= from ? uint256(upTo) + 1 : uint256(from);
        assertEq(minter.finalizedThrough(), through, "finalized through the last period asked, never back");
        for (uint256 p = 0; p < through; ++p) {
            assertEq(minter.total(uint8(p)), p + 1, "each stored total is its own period's");
        }
    }

    /// `allocation` narrows its loop counter with `uint8(q)` under the same
    /// bound. This test holds what the cast is for: the quote of any period
    /// not yet final is what finalizing through it then stores for it. A
    /// third of the periods count no use, so the zero branch is quoted too.
    function testFuzz_allocationQuotesWhatFinalizeStores(uint8 from, uint8 p) public {
        vm.assume(p >= from);
        for (uint256 q = 0; q < 256; ++q) {
            if (q % 3 != 0) counter.setTally(A, uint8(q), q + 1);
        }
        counter.closeThrough(255);
        if (from > 0) minter.finalize(from - 1);

        (uint256 allocated, uint256 totalTally) = minter.allocation(p);
        assertEq(totalTally, uint256(p) % 3 != 0 ? uint256(p) + 1 : 0, "the quote reads its own period's total tally");
        if (totalTally == 0) assertEq(allocated, 0, "a period with no use is quoted nothing");
        minter.finalize(p);
        assertEq(minter.alloc(p), allocated, "the quote is the allocation finalize stores");
        assertEq(minter.total(p), totalTally, "and the total tally it stores");
    }

    /// With every period counting use, the reserve is never released whole:
    /// a fraction stays unreleased after the last period.
    function test_aFractionOfTheReserveIsNeverReleased() public {
        for (uint256 p = 0; p < 256; ++p) {
            counter.setTally(A, uint8(p), 1);
        }
        counter.closeThrough(255);
        minter.finalize(255);
        assertLt(minter.released(), RESERVE, "never the whole reserve");
        assertGt(minter.released(), (RESERVE * 99) / 100, "most of it, after 256 periods of use");
    }

    // ── Rule 4: shares in proportion to the tallies ─────────────────

    function test_paysEachProcessDesignItsShareOfTheRelease() public {
        counter.setTally(A, 0, 100);
        counter.setTally(B, 0, 50);
        counter.setTally(C, 0, 850);
        counter.setClosed(0, true);

        vm.prank(alice);
        minter.claim(0, _one(A));
        assertEq(florin.balanceOf(alice), (FIRST * 100) / 1000);
        vm.prank(bob);
        minter.claim(0, _one(B));
        assertEq(florin.balanceOf(bob), (FIRST * 50) / 1000);
    }

    /// Every field of `PeriodFinalized` and `Claimed`, which the SDK reads
    /// (`sdk/src/rpgf/index.ts`): the period, the allocation, the period's
    /// total tally and the running sum released; the period, the claimant,
    /// the amount and the tally the amount was shared on.
    function test_finalizeAndClaimEmitEveryField() public {
        counter.setTally(A, 0, 100);
        counter.setTally(B, 0, 50);
        counter.setTally(A, 1, 7);
        counter.closeThrough(1);
        uint256 second = (RESERVE - FIRST) / DIVISOR;

        // A claim of period 0 finalizes it first, then pays alice's share.
        vm.expectEmit(true, false, false, true, address(minter));
        emit RpgfMinter.PeriodFinalized(0, FIRST, 150, FIRST);
        vm.expectEmit(true, true, false, true, address(minter));
        emit RpgfMinter.Claimed(0, alice, (FIRST * 100) / 150, 100);
        vm.prank(alice);
        minter.claim(0, _one(A));

        vm.expectEmit(true, true, false, true, address(minter));
        emit RpgfMinter.Claimed(0, bob, (FIRST * 50) / 150, 50);
        vm.prank(bob);
        minter.claim(0, _one(B));

        vm.expectEmit(true, false, false, true, address(minter));
        emit RpgfMinter.PeriodFinalized(1, second, 7, FIRST + second);
        minter.finalize(1);

        vm.expectEmit(true, true, false, true, address(minter));
        emit RpgfMinter.Claimed(1, alice, second, 7);
        vm.prank(alice);
        minter.claim(1, _one(A));
    }

    function test_aSoleDesignerTakesTheWholeRelease() public {
        counter.setTally(C, 0, 3);
        counter.setClosed(0, true);
        vm.prank(carol);
        minter.claim(0, _one(C));
        assertEq(florin.balanceOf(carol), FIRST);
    }

    /// Two process designs' shares sum to the allocation, less rounding.
    function testFuzz_twoSharesSumToTheAllocationLessRounding(uint64 ta, uint64 tb) public {
        uint256 a = bound(ta, 1, type(uint64).max);
        uint256 b = bound(tb, 1, type(uint64).max);
        counter.setTally(A, 0, a);
        counter.setTally(B, 0, b);
        counter.setClosed(0, true);
        vm.prank(alice);
        minter.claim(0, _one(A));
        vm.prank(bob);
        minter.claim(0, _one(B));
        uint256 paid = florin.balanceOf(alice) + florin.balanceOf(bob);
        assertLe(paid, minter.alloc(0), "never above the allocation");
        assertGe(paid + 2, minter.alloc(0), "at most one wei of rounding per share");
    }

    /// Splitting the same counts across two process designs of one designer
    /// pays the same total, less rounding.
    function testFuzz_splittingTheSameCountsPaysTheSame(uint64 total, uint64 cut, uint64 other) public {
        uint256 t = bound(total, 2, type(uint64).max);
        uint256 x = bound(cut, 1, t - 1);
        uint256 o = bound(other, 1, type(uint64).max);
        bytes32 a2 = keccak256("process-design-a2");
        vm.prank(alice);
        designs.register(PROCESS_DESIGN_KIND, a2, "ipfs://a2");

        uint256 snap = vm.snapshotState();
        counter.setTally(A, 0, t);
        counter.setTally(B, 0, o);
        counter.setClosed(0, true);
        uint256 whole = minter.claimable(0, alice, _one(A));

        vm.revertToState(snap);
        counter.setTally(A, 0, x);
        counter.setTally(a2, 0, t - x);
        counter.setTally(B, 0, o);
        counter.setClosed(0, true);
        uint256 split = minter.claimable(0, alice, _two(A, a2));
        assertEq(split, whole, "one claim of both pays what one design would");
        uint256 apart = minter.claimable(0, alice, _one(A)) + minter.claimable(0, alice, _one(a2));
        assertLe(apart, whole, "claimed apart, never more");
        assertGe(apart + 1, whole, "and at most one wei less");
    }

    function test_severalProcessDesignsSumInOneClaim() public {
        bytes32 a2 = keccak256("process-design-a2");
        vm.prank(alice);
        designs.register(PROCESS_DESIGN_KIND, a2, "ipfs://a2");
        counter.setTally(A, 0, 50);
        counter.setTally(a2, 0, 50);
        counter.setTally(B, 0, 900);
        counter.setClosed(0, true);
        vm.prank(alice);
        minter.claim(0, _two(A, a2));
        assertEq(florin.balanceOf(alice), (FIRST * 100) / 1000);
    }

    function test_revertsWhileThePeriodIsStillAccruing() public {
        counter.setTally(A, 0, 100);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.PeriodStillAccruing.selector, uint8(0)));
        minter.claim(0, _one(A));
    }

    /// The open period is refused first, before the list or the claimant is
    /// read: an empty list, or a claimant with no member stake, on a period
    /// still accruing is told the period is open, not that its list or its
    /// stake is wrong.
    function test_anOpenPeriodIsRefusedBeforeTheListOrTheClaimant() public {
        counter.setTally(A, 0, 100);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.PeriodStillAccruing.selector, uint8(0)));
        minter.claim(0, new bytes32[](0));
        vm.prank(eve);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.PeriodStillAccruing.selector, uint8(0)));
        minter.claim(0, _one(E));
    }

    /// Once a period is finalized, `allocation` and `claimable` read what was
    /// written for it, never a recomputation: the stored release and total
    /// tally, and a quote equal to the claim, also after a later period is
    /// finalized past it.
    function test_aFinalizedPeriodReadsBackWhatWasWritten() public {
        counter.setTally(A, 0, 300);
        counter.setTally(B, 0, 700);
        counter.setTally(A, 1, 1);
        counter.closeThrough(1);
        minter.finalize(1);
        assertEq(minter.finalizedThrough(), 2, "both periods finalized");

        (uint256 allocated, uint256 totalTally) = minter.allocation(0);
        assertEq(allocated, FIRST, "period 0's stored release");
        assertEq(totalTally, 1000, "period 0's stored total tally");
        (allocated, totalTally) = minter.allocation(1);
        assertEq(allocated, (RESERVE - FIRST) / DIVISOR, "period 1's stored release");
        assertEq(totalTally, 1, "period 1's stored total tally");

        uint256 quote = minter.claimable(0, alice, _one(A));
        assertEq(quote, (FIRST * 300) / 1000, "the quote of a finalized period");
        vm.prank(alice);
        minter.claim(0, _one(A));
        assertEq(florin.balanceOf(alice), quote, "equals the claim");
    }

    /// A period that counted no use quotes zero for any list, without
    /// reading the list: a list naming another designer's process design
    /// is not judged, and the claim is refused as having nothing to claim.
    function test_aPeriodWithNoUseQuotesZeroForAnyList() public {
        counter.setClosed(0, true);
        assertEq(minter.claimable(0, alice, _one(B)), 0, "zero, the list unread");
        assertEq(minter.claimable(0, alice, _two(A, A)), 0, "zero, the duplicate unread");
        vm.prank(alice);
        vm.expectRevert(RpgfMinter.NothingToClaim.selector);
        minter.claim(0, _one(B));
    }

    /// A claim of an earlier period after a later one, and a finalization
    /// of either again, change nothing of what the later one wrote.
    function test_aClaimOfAnEarlierPeriodAfterALaterOneChangesNothing() public {
        counter.setTally(A, 0, 1);
        counter.setTally(B, 1, 1);
        counter.closeThrough(1);
        vm.prank(bob);
        minter.claim(1, _one(B));
        uint256 released1 = minter.released();
        uint256 a0 = minter.alloc(0);
        uint256 a1 = minter.alloc(1);

        vm.prank(alice);
        minter.claim(0, _one(A));
        minter.finalize(1);
        minter.finalize(0);

        assertEq(minter.finalizedThrough(), 2, "never moves back");
        assertEq(minter.released(), released1, "the reserve left stands");
        assertEq(minter.alloc(0), a0);
        assertEq(minter.alloc(1), a1, "period 1 is not finalized a second time");
        assertLe(minter.minted(1), minter.alloc(1));
    }

    /// Splitting one designer's process designs across several claims never
    /// mints more than one claim of the whole list.
    function testFuzz_splitClaimsNeverMintMoreThanOne(uint64 sa, uint64 sb, uint64 sc, uint64 other, bool pairFirst)
        public
    {
        bytes32[3] memory ds = [keccak256("alice-1"), keccak256("alice-2"), keccak256("alice-3")];
        uint64[3] memory tallies = [sa, sb, sc];
        for (uint256 i = 0; i < 3; ++i) {
            vm.prank(alice);
            designs.register(PROCESS_DESIGN_KIND, ds[i], "ipfs://alice");
            counter.setTally(ds[i], 0, tallies[i]);
        }
        counter.setTally(B, 0, other);
        counter.setClosed(0, true);
        bytes32[] memory whole = new bytes32[](3);
        (whole[0], whole[1], whole[2]) = (ds[0], ds[1], ds[2]);
        uint256 oneClaim = minter.claimable(0, alice, whole);
        // A draw where the whole list claims nothing holds the bound at 0 <= 0
        // and tests no split, so it is discarded.
        vm.assume(oneClaim > 0);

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
    /// the same work in chunks of 64, every period with use so every store is
    /// a fresh slot. A late claim is never starved: anyone may finalize in
    /// chunks first.
    function test_Gas_finalizingAll256Periods() public {
        for (uint256 p = 0; p < 256; ++p) {
            counter.setTally(A, uint8(p), 1e12);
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
        counter.setTally(A, 0, 1);
        counter.setTally(A, 1, 1);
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
        counter.setTally(A, 0, 999);
        minter.finalize(1);
        assertEq(minter.alloc(0), a0, "a finalized allocation is written once");
    }

    /// `claimable` quotes what a claim would mint, before anything is
    /// finalized, walking the release of every earlier period.
    function test_claimableMatchesTheClaim() public {
        counter.setTally(A, 0, 300);
        counter.setTally(B, 0, 700);
        counter.setTally(A, 1, 1);
        counter.closeThrough(1);
        uint256 quote = minter.claimable(1, alice, _one(A));
        assertEq(minter.finalizedThrough(), 0, "a quote finalizes nothing");
        vm.prank(alice);
        minter.claim(1, _one(A));
        assertEq(florin.balanceOf(alice), quote);
        assertEq(quote, (RESERVE - FIRST) / DIVISOR, "period 1 releases a thirty-second of what period 0 left");
    }

    function test_theRuleReadsBack() public view {
        assertEq(minter.reserve(), RESERVE);
        assertEq(minter.divisor(), DIVISOR);
        assertEq(minter.periodCount(), 256);
        assertEq(minter.released(), 0);
        (uint256 cap,) = florin.minters(address(minter));
        assertEq(cap, minter.reserve(), "the florin caps this minter at the reserve");
    }

    // ── The backstop ────────────────────────────────────────────────

    /// The real counter's totals keep every claim inside its period's
    /// allocation, so only a stub that reports a total below a design's own
    /// tally reaches the backstop. It refuses the over-mint.
    function test_backstopTheRealCounterCannotReach_refusesOverMintOnStubbedInconsistentData() public {
        counter.setTally(A, 0, 100);
        counter.forceTotal(0, 10);
        counter.setClosed(0, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.MintAboveAllocation.selector, 0));
        minter.claim(0, _one(A));
        assertEq(minter.minted(0), 0);
    }

    function test_mintedTracksThePeriodSpend() public {
        counter.setTally(A, 0, 100);
        counter.setTally(B, 0, 300);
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
        counter.setTally(A, 0, 100);
        counter.setClosed(0, true);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotDesignerOfRecord.selector, A, bob));
        minter.claim(0, _one(A));
    }

    function test_revertsOnAnUnregisteredProcessDesign() public {
        bytes32 unknown = keccak256("never-registered");
        counter.setTally(unknown, 0, 100);
        counter.setClosed(0, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotDesignerOfRecord.selector, unknown, alice));
        minter.claim(0, _one(unknown));
    }

    /// A designer that withdrew its process design's stake before claiming
    /// forfeits the period: the share stays allocated and is never minted.
    function test_aWithdrawnStakeForfeitsTheReward() public {
        counter.setTally(A, 0, 100);
        counter.setClosed(0, true);
        vm.prank(alice);
        designs.withdrawDeposit(PROCESS_DESIGN_KIND, A);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotDesignerOfRecord.selector, A, alice));
        minter.claim(0, _one(A));
    }

    // ── Rule 5: claimed whenever, once per process design per period ─

    function test_aClaimNeverExpires() public {
        counter.setTally(A, 0, 1);
        for (uint256 p = 1; p < 256; ++p) {
            counter.setTally(B, uint8(p), 1);
        }
        counter.closeThrough(255);
        minter.finalize(255);
        vm.prank(alice);
        minter.claim(0, _one(A));
        assertEq(florin.balanceOf(alice), FIRST, "period 0, claimed after the last period");
    }

    function test_claimsOncePerProcessDesignPerPeriod() public {
        counter.setTally(A, 0, 100);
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
        designs.register(PROCESS_DESIGN_KIND, a2, "ipfs://a2");
        counter.setTally(A, 0, 100);
        counter.setTally(a2, 0, 300);
        counter.setClosed(0, true);
        vm.prank(alice);
        minter.claim(0, _one(A));
        uint256 first = florin.balanceOf(alice);
        vm.prank(alice);
        minter.claim(0, _two(A, a2));
        assertEq(florin.balanceOf(alice) - first, (FIRST * 300) / 400);
    }

    function test_aDuplicateCannotInflateTheShare() public {
        counter.setTally(A, 0, 100);
        counter.setTally(B, 0, 100);
        counter.setClosed(0, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.DuplicateProcessDesign.selector, A));
        minter.claim(0, _two(A, A));
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.DuplicateProcessDesign.selector, A));
        minter.claimable(0, alice, _two(A, A));
    }

    function test_revertsWhenThePeriodCountedNoUse() public {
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
        counter.setTally(A, 0, 100);
        counter.setTally(A, 1, 100);
        counter.closeThrough(1);
        vm.prank(alice);
        minter.claim(0, _one(A));
        vm.prank(alice);
        minter.claim(1, _one(A));
        assertEq(florin.balanceOf(alice), FIRST + (RESERVE - FIRST) / DIVISOR);
    }

    // ── The designer's member stake ─────────────────────────────────

    function test_revertsWhenTheDesignerIsNotALiveMember() public {
        counter.setTally(E, 0, 100);
        counter.setClosed(0, true);
        vm.prank(eve);
        vm.expectRevert(abi.encodeWithSelector(RpgfMinter.NotLiveMember.selector, eve));
        minter.claim(0, _one(E));
    }

    function test_claimableQuotesZeroForANonMember() public {
        counter.setTally(E, 0, 100);
        counter.setClosed(0, true);
        assertEq(minter.claimable(0, eve, _one(E)), 0);
        vm.prank(eve);
        members.register("ipfs://eve");
        assertEq(minter.claimable(0, eve, _one(E)), FIRST);
    }

    function test_aDesignerWhoRestoresItsMemberStakeIsPaid() public {
        counter.setTally(A, 0, 100);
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
        assertEq(florin.balanceOf(alice), FIRST);
    }

    // ── The constructor ─────────────────────────────────────────────

    function test_constructor_rejectsZeroAddresses() public {
        address f = address(florin);
        address c = address(counter);
        address m = address(members);
        address d = address(designs);
        vm.expectRevert(RpgfMinter.ZeroAddress.selector);
        new RpgfMinter(address(0), c, m, d, RESERVE, DIVISOR);
        vm.expectRevert(RpgfMinter.ZeroAddress.selector);
        new RpgfMinter(f, address(0), m, d, RESERVE, DIVISOR);
        vm.expectRevert(RpgfMinter.ZeroAddress.selector);
        new RpgfMinter(f, c, address(0), d, RESERVE, DIVISOR);
        vm.expectRevert(RpgfMinter.ZeroAddress.selector);
        new RpgfMinter(f, c, m, address(0), RESERVE, DIVISOR);
    }

    function test_constructor_rejectsAZeroReserveOrDivisor() public {
        address f = address(florin);
        address c = address(counter);
        address m = address(members);
        address d = address(designs);
        vm.expectRevert(RpgfMinter.ZeroReserve.selector);
        new RpgfMinter(f, c, m, d, 0, DIVISOR);
        vm.expectRevert(RpgfMinter.ZeroDivisor.selector);
        new RpgfMinter(f, c, m, d, RESERVE, 0);
    }
}
