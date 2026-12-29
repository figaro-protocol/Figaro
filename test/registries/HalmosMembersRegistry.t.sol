// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";

/// @title HalmosMembersRegistry — the state machine the Sybil bound rests on
///
/// @notice The Sybil price is an ECONOMIC claim: sustaining `N` fabricated
///         identities across a span of time `P` costs `deposit · N · T / P`,
///         where `T` is the withdrawal cooldown. That claim is provable on
///         paper, but it is only *about this contract* if the contract actually
///         behaves the way the model assumes. These are those assumptions,
///         proved symbolically — for ALL inputs and orderings, not for the
///         paths a concrete test happened to walk.
///
///         Three properties, each load-bearing for a different term:
///
///           P1  no deposit is strandable      — the deposit is a STAKE, not a
///                                               fee; if it could be trapped the
///                                               "cost" would be a transfer.
///           P2  re-registration while pending — THE anti-recycling property.
///               costs a SECOND deposit          Without it one deposit serves
///                                               N identities in sequence, the
///                                               `N` term vanishes, and
///                                               N identities cost one deposit.
///           P3  de-surfacing is immediate      — the `T / P` term. Standing
///               and does not self-heal           must end at REQUEST time, not
///                                               at claim time, or the attacker
///                                               gets the cooldown for free.
///
///         Halmos convention: `check_` prefix, not `test_`.
///
/// @dev    WHAT THIS DOES NOT PROVE: the economic bound itself. No amount of
///         state-machine verification says the deposit is big ENOUGH — that is
///         the bound of `docs/DESIGN_DECISIONS.md` § 14, not a property of the
///         machine. This proves the machine § 14 describes is the machine that
///         shipped. Keep the two claims apart; conflating them is how a
///         mechanism ends up "formally verified" and still farmable.
contract HalmosMembersRegistry is Test {
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);

    // ── P1: no deposit is strandable ────────────────────────────────

    /// The registry holds at least what it owes. Solvency is what makes the
    /// deposit a stake rather than a fee: every wei booked to `pendingDeposit`
    /// is present to be claimed, for any deposit size and any cooldown.
    function check_solvency_holdsWhateverTwoMembersDo(
        uint96 deposit,
        uint32 cooldown,
        bool aliceRequests,
        bool bobRequests,
        bool aliceWithdraws
    ) public {
        MembersRegistry r = new MembersRegistry(deposit, cooldown);
        vm.deal(ALICE, uint256(deposit) * 2 + 1 ether);
        vm.deal(BOB, uint256(deposit) * 2 + 1 ether);

        vm.prank(ALICE);
        r.register{value: deposit}("ipfs://a");
        vm.prank(BOB);
        r.register{value: deposit}("ipfs://b");

        if (aliceRequests) {
            vm.prank(ALICE);
            r.requestWithdrawal();
        }
        if (bobRequests) {
            vm.prank(BOB);
            r.requestWithdrawal();
        }
        if (aliceWithdraws && aliceRequests) {
            vm.warp(r.releaseAt(ALICE));
            vm.prank(ALICE);
            r.withdraw(ALICE);
        }

        assertGe(
            address(r).balance,
            r.pendingDeposit(ALICE) + r.pendingDeposit(BOB),
            "the registry must hold everything it owes"
        );
    }

    /// A pending deposit is claimable the moment its cooldown elapses, and the
    /// claim pays exactly what was booked — no rounding, no residue, no path
    /// where the ETH is owed but unreachable.
    function check_pendingIsAlwaysClaimableInFull(uint96 deposit, uint32 cooldown) public {
        MembersRegistry r = new MembersRegistry(deposit, cooldown);
        vm.deal(ALICE, uint256(deposit) + 1 ether);

        vm.prank(ALICE);
        r.register{value: deposit}("ipfs://a");
        vm.prank(ALICE);
        r.requestWithdrawal();

        uint256 owed = r.pendingDeposit(ALICE);
        uint256 before = ALICE.balance;

        vm.warp(r.releaseAt(ALICE));
        assertTrue(r.withdrawable(ALICE), "the chain says it is claimable");
        vm.prank(ALICE);
        r.withdraw(ALICE);

        assertEq(ALICE.balance, before + owed, "paid in full");
        assertEq(r.pendingDeposit(ALICE), 0, "and the debt is cleared");
    }

    // ── Reachability ─────────────────────────────────────────────────

    /// Halmos counts a path that reverts as no counterexample, so a property
    /// whose withdrawal always reverted would hold vacuously. The same
    /// register, request and withdraw the properties send, by low-level
    /// calls: each must succeed, and the withdrawal must pay the deposit.
    /// This fails when the withdrawal is unreachable.
    function check_reach_aWithdrawalSucceedsOnceItsCooldownElapses(uint96 deposit, uint32 cooldown) public {
        MembersRegistry r = new MembersRegistry(deposit, cooldown);
        vm.deal(ALICE, uint256(deposit) + 1 ether);

        vm.prank(ALICE);
        (bool registered,) = address(r).call{value: deposit}(abi.encodeCall(MembersRegistry.register, ("ipfs://a")));
        assertTrue(registered, "the registration succeeds");
        vm.prank(ALICE);
        (bool requested,) = address(r).call(abi.encodeCall(MembersRegistry.requestWithdrawal, ()));
        assertTrue(requested, "the request succeeds");

        vm.warp(r.releaseAt(ALICE));
        uint256 before = ALICE.balance;
        vm.prank(ALICE);
        (bool withdrawn,) = address(r).call(abi.encodeCall(MembersRegistry.withdraw, (ALICE)));
        assertTrue(withdrawn, "the withdrawal succeeds");
        assertEq(ALICE.balance, before + deposit, "and pays the deposit");
    }

    // ── P2: THE anti-recycling property ─────────────────────────────

    /// Re-registering while a withdrawal is pending costs a SECOND deposit —
    /// the locked ETH cannot fund it.
    ///
    /// This is the property the whole `deposit · N · T / P` bound stands on.
    /// If the pending balance could be re-used, an attacker would cycle ONE
    /// deposit through N identities: register, trade, request, re-register as
    /// someone new. N identities would cost one deposit, and the deposit would
    /// price nothing at all.
    function check_reRegisteringWhilePendingCostsASecondDeposit(uint96 deposit, uint32 cooldown) public {
        vm.assume(deposit > 0);
        MembersRegistry r = new MembersRegistry(deposit, cooldown);
        vm.deal(ALICE, uint256(deposit) * 2);

        vm.prank(ALICE);
        r.register{value: deposit}("ipfs://a");
        vm.prank(ALICE);
        r.requestWithdrawal();

        uint256 lockedBefore = r.pendingDeposit(ALICE);
        uint256 heldBefore = address(r).balance;

        // The member is free to re-surface immediately — but pays again.
        vm.prank(ALICE);
        r.register{value: deposit}("ipfs://a-again");

        assertEq(address(r).balance, heldBefore + deposit, "the second registration is funded with NEW capital");
        assertEq(r.pendingDeposit(ALICE), lockedBefore, "the locked deposit is untouched");
        assertTrue(r.registered(ALICE), "and the member is surfaced again");
    }

    /// The same thing stated as the attacker would try it: re-registering
    /// without sending value fails. There is no path from "I have ETH locked
    /// here" to "therefore I am registered".
    function check_cannotReRegisterOutOfTheLockedDeposit(uint96 deposit, uint32 cooldown) public {
        vm.assume(deposit > 0);
        MembersRegistry r = new MembersRegistry(deposit, cooldown);
        vm.deal(ALICE, uint256(deposit));

        vm.prank(ALICE);
        r.register{value: deposit}("ipfs://a");
        vm.prank(ALICE);
        r.requestWithdrawal();

        // Low-level, because Halmos does not model `expectRevert`: the
        // assertion is on the call's own success flag.
        vm.prank(ALICE);
        (bool ok,) = address(r).call{value: 0}(abi.encodeCall(MembersRegistry.register, ("ipfs://free-ride")));
        assertFalse(ok, "locked ETH can never fund a fresh registration");
    }

    // ── P3: de-surfacing is immediate, and does not self-heal ───────

    /// `registered()` goes false at REQUEST time — while the ETH is still
    /// locked — and claiming does not turn it back on. The gap between request
    /// and claim is the cooldown the economic model charges for; if the
    /// member's standing survived into it, the attacker would keep it
    /// throughout and `T` would drop out of the bound.
    function check_registrationEndsAtRequestAndDoesNotComeBack(uint96 deposit, uint32 cooldown) public {
        MembersRegistry r = new MembersRegistry(deposit, cooldown);
        vm.deal(ALICE, uint256(deposit) + 1 ether);

        vm.prank(ALICE);
        r.register{value: deposit}("ipfs://a");
        assertTrue(r.registered(ALICE));

        vm.prank(ALICE);
        r.requestWithdrawal();
        assertFalse(r.registered(ALICE), "de-surfaced at REQUEST, not at claim");

        vm.warp(r.releaseAt(ALICE));
        vm.prank(ALICE);
        r.withdraw(ALICE);
        assertFalse(r.registered(ALICE), "and claiming does not re-register anyone");
    }

    /// `liveSince` is the stake's own start, for every deposit, cooldown and
    /// pair of instants: set to the block time at `register`, zero exactly
    /// when the member is not registered, cleared at the request and set
    /// anew by a second registration. A reader that asks how long a stake has
    /// stood can then never be given an earlier stake's time.
    function check_liveSinceIsTheStakesOwnStart(uint96 deposit, uint32 cooldown, uint32 t0, uint32 gap) public {
        vm.assume(t0 > 0);
        vm.assume(uint256(t0) + uint256(gap) <= type(uint32).max);
        MembersRegistry r = new MembersRegistry(deposit, cooldown);
        vm.deal(ALICE, 2 * uint256(deposit) + 1 ether);
        assertEq(r.liveSince(ALICE), 0);
        assertEq(r.registered(ALICE), r.liveSince(ALICE) != 0);

        vm.warp(t0);
        vm.prank(ALICE);
        r.register{value: deposit}("ipfs://a");
        assertEq(r.liveSince(ALICE), t0, "set at register");
        assertEq(r.registered(ALICE), r.liveSince(ALICE) != 0);

        vm.warp(uint256(t0) + gap);
        vm.prank(ALICE);
        r.requestWithdrawal();
        assertEq(r.liveSince(ALICE), 0, "cleared at the request");
        assertEq(r.registered(ALICE), r.liveSince(ALICE) != 0);

        vm.prank(ALICE);
        r.register{value: deposit}("ipfs://a");
        assertEq(r.liveSince(ALICE), uint256(t0) + gap, "a second stake starts at its own time");
    }

    /// The cooldown cannot be short-circuited: before `releaseAt` the claim
    /// reverts, for every deposit and every cooldown and every instant in
    /// between. (`cooldown > 0` because a zero cooldown is claimable in the
    /// same block by construction — a deliberate degenerate case, covered
    /// concretely in `MembersRegistryTest`.)
    function check_theCooldownCannotBeSkipped(uint96 deposit, uint32 cooldown, uint32 elapsed) public {
        vm.assume(cooldown > 0);
        vm.assume(elapsed < cooldown);
        MembersRegistry r = new MembersRegistry(deposit, cooldown);
        vm.deal(ALICE, uint256(deposit) + 1 ether);

        vm.prank(ALICE);
        r.register{value: deposit}("ipfs://a");
        vm.prank(ALICE);
        r.requestWithdrawal();

        vm.warp(block.timestamp + elapsed);

        assertFalse(r.withdrawable(ALICE), "the chain refuses early");
        vm.prank(ALICE);
        (bool ok,) = address(r).call(abi.encodeCall(MembersRegistry.withdraw, (ALICE)));
        assertFalse(ok, "and the claim itself reverts, for every instant before releaseAt");
    }

    // ── The stake goes to the address the member names ───────────────

    function check_theStakeIsPaidToTheNamedAddressAndNoOther(uint96 stake, uint32 cooldown) public {
        MembersRegistry r = new MembersRegistry(stake, cooldown);
        vm.deal(ALICE, uint256(stake) + 1 ether);

        vm.prank(ALICE);
        r.register{value: stake}("ipfs://a");
        vm.prank(ALICE);
        r.requestWithdrawal();
        vm.warp(r.releaseAt(ALICE));

        uint256 aliceBefore = ALICE.balance;
        uint256 bobBefore = BOB.balance;
        vm.prank(ALICE);
        r.withdraw(BOB);

        assertEq(BOB.balance, bobBefore + stake, "the named address receives the whole stake");
        assertEq(ALICE.balance, aliceBefore, "the caller receives nothing of it");
        assertEq(address(r).balance, 0, "and nothing is left in the registry");
    }
}
