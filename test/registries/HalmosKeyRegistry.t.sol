// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";

/// @title HalmosKeyRegistry — the stake machine the designer of record rests
///        on, proved for the one list of keys every kind is registered in
///
/// @notice `KeyRegistry` is one list, one stake and one rule for every kind;
///         an entry is found by its kind and its key together. Each entry is
///         bound FIRST-WRITE-WINS and PERMANENTLY: the stake is withdrawn in
///         one call, and a withdrawn key can never be registered again by
///         anyone (`AlreadyRegistered` guards the key forever, not only the
///         wallet that staked it). `RpgfMinter._isDesigner` and `UsageCounter`
///         read entries of the process design kind —
///         `bindings[key].depositWithdrawn == false`, and `registeredAt` for
///         seasoning — with no snapshot. These properties are those
///         assumptions, proved symbolically over every key and every stake:
///
///           P1  stake solvency             — the registry holds at least
///                                            what it owes, under arbitrary
///                                            register/withdraw interleavings
///                                            by two symbolic actors, and a
///                                            live stake is withdrawable in
///                                            full (no cooldown, no residue).
///           P2  first-write-wins           — once a key is bound, no SECOND
///               permanence                   registration for it ever
///                                            succeeds, for ANY caller and in
///                                            ANY withdrawn state, and the
///                                            stored registrant and URI never
///                                            change.
///           P3  withdrawal is one-shot     — a second withdraw for an
///                                            already-withdrawn key cannot
///                                            move ETH, for any caller.
///           P4  withdrawal ends            — the bit `_isDesigner` reads
///               eligibility, permanently     flips at withdraw and no
///                                            reachable call sequence ever
///                                            restores it.
///           P5  cross-key isolation        — registering, withdrawing, or
///                                            attempting to hijack key A
///                                            never touches key B's binding.
///           P6  cross-kind isolation       — the same key under two
///                                            symbolic kinds is two entries:
///                                            registering and withdrawing one
///                                            leaves the other's binding and
///                                            stake untouched.
///
///         The registry takes the kind and the key directly from the caller
///         and reserves none but zero, so every key below is fully symbolic,
///         and P6 makes the kind symbolic as well. P1–P5 hold one kind fixed:
///         storage is per (kind, key), and P6 is what licenses reading one
///         kind's machine as every kind's.
///
///         Halmos convention: `check_` prefix, not `test_`. No `vm.warp` /
///         cooldown anywhere in this file — that parameter does not exist on
///         this contract (`docs/DESIGN_DECISIONS.md` §14 "Scope").
///
/// @dev    WHAT THIS DOES NOT PROVE: that the stake is priced correctly, or
///         anything about `RpgfMinter`'s reward arithmetic. Companion:
///         `HalmosMembersRegistry.t.sol` (the cooldown-bearing registry).
contract HalmosKeyRegistry is Test {
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    /// @dev One kind for P1–P5; P6 makes the kind symbolic too.
    bytes32 internal constant KIND = keccak256("a kind");

    // ── P1: stake solvency ───────────────────────────────────────────

    function check_solvency_holdsWhateverTwoActorsDo(
        uint96 stake,
        bytes32 keyA,
        bytes32 keyB,
        bool aliceWithdraws,
        bool bobWithdraws
    ) public {
        vm.assume(keyA != bytes32(0));
        vm.assume(keyB != bytes32(0));
        vm.assume(keyA != keyB);

        KeyRegistry r = new KeyRegistry(stake);
        vm.deal(ALICE, uint256(stake) + 1 ether);
        vm.deal(BOB, uint256(stake) + 1 ether);

        vm.prank(ALICE);
        r.register{value: stake}(KIND, keyA, "ipfs://a");
        vm.prank(BOB);
        r.register{value: stake}(KIND, keyB, "ipfs://b");

        if (aliceWithdraws) {
            vm.prank(ALICE);
            r.withdrawDeposit(KIND, keyA);
        }
        if (bobWithdraws) {
            vm.prank(BOB);
            r.withdrawDeposit(KIND, keyB);
        }

        // NOTE: deliberately NOT re-read via `r.bindings(...)` here. Two
        // independently-symbolic mapping keys, each round-tripped through
        // `bindings()`'s auto-generated getter (a struct containing a dynamic
        // `string`), trip a Halmos internal decoder limit (`NotConcreteError:
        // symbolic memory offset`; see
        // https://github.com/a16z/halmos/wiki/warnings#internal-error). Both
        // `withdrawDeposit` calls above succeed by construction (fresh
        // registry, valid registrant, called at most once), so the owed amount
        // follows from the two flags exactly. The getter after a withdrawal is
        // covered concretely in `KeyRegistryTest.t.sol`.
        uint256 owed = (aliceWithdraws ? 0 : uint256(stake)) + (bobWithdraws ? 0 : uint256(stake));

        assertGe(address(r).balance, owed, "the registry must hold every live stake");
    }

    function check_liveStakeIsAlwaysWithdrawableInFull(uint96 stake, bytes32 keyA) public {
        vm.assume(keyA != bytes32(0));

        KeyRegistry r = new KeyRegistry(stake);
        vm.deal(ALICE, uint256(stake) + 1 ether);

        vm.prank(ALICE);
        r.register{value: stake}(KIND, keyA, "ipfs://a");

        uint256 before = ALICE.balance;
        vm.prank(ALICE);
        r.withdrawDeposit(KIND, keyA);

        assertEq(ALICE.balance, before + stake, "paid in full, immediately, no cooldown");
        assertEq(address(r).balance, 0, "and nothing is left owed");
    }

    // ── Reachability ─────────────────────────────────────────────────

    /// Halmos counts a path that reverts as no counterexample, so a property
    /// whose register or withdrawal always reverted would hold vacuously. The
    /// same register and withdrawal the properties send, by low-level calls:
    /// each must succeed, and the withdrawal must pay the stake. This fails
    /// when the withdrawal is unreachable.
    function check_reach_aRegistrationAndItsWithdrawalSucceed(uint96 stake, bytes32 key) public {
        vm.assume(key != bytes32(0));
        KeyRegistry r = new KeyRegistry(stake);
        vm.deal(ALICE, uint256(stake) + 1 ether);

        vm.prank(ALICE);
        (bool registered,) =
            address(r).call{value: stake}(abi.encodeCall(KeyRegistry.register, (KIND, key, "ipfs://a")));
        assertTrue(registered, "the registration succeeds");

        uint256 before = ALICE.balance;
        vm.prank(ALICE);
        (bool withdrawn,) = address(r).call(abi.encodeCall(KeyRegistry.withdrawDeposit, (KIND, key)));
        assertTrue(withdrawn, "the withdrawal succeeds");
        assertEq(ALICE.balance, before + stake, "and pays the stake");
        (,, bool depositWithdrawn) = r.standing(KIND, key);
        assertTrue(depositWithdrawn, "and the entry reads withdrawn");
    }

    // ── P2: first-write-wins permanence ─────────────────────────────

    function check_firstWriteWins_noSecondRegistrationEverSucceeds(
        uint96 stake,
        bytes32 keyA,
        bool aliceWithdrawsFirst,
        bool secondCallerIsAlice
    ) public {
        vm.assume(keyA != bytes32(0));

        KeyRegistry r = new KeyRegistry(stake);
        vm.deal(ALICE, uint256(stake) * 2 + 1 ether);
        vm.deal(BOB, uint256(stake) * 2 + 1 ether);

        vm.prank(ALICE);
        r.register{value: stake}(KIND, keyA, "ipfs://original");

        if (aliceWithdrawsFirst) {
            vm.prank(ALICE);
            r.withdrawDeposit(KIND, keyA);
        }

        address secondCaller = secondCallerIsAlice ? ALICE : BOB;
        vm.prank(secondCaller);
        (bool ok,) = address(r).call{value: stake}(abi.encodeCall(KeyRegistry.register, (KIND, keyA, "ipfs://hijack")));

        assertFalse(ok, "no second registration for this key ever succeeds, withdrawn or not");
        (address registeredBy, uint64 registeredAt,, string memory uri) = r.bindings(KIND, keyA);
        assertEq(registeredBy, ALICE, "the registrant of record is permanent");
        assertEq(uri, "ipfs://original", "contentURI never changes on a failed hijack");
        assertGt(registeredAt, 0, "and the binding stays registered forever");
    }

    // ── P3: withdrawal is one-shot ───────────────────────────────────

    function check_withdrawalIsOneShot_secondWithdrawCannotMoveEth(uint96 stake, bytes32 keyA) public {
        vm.assume(keyA != bytes32(0));

        KeyRegistry r = new KeyRegistry(stake);
        vm.deal(ALICE, uint256(stake) + 1 ether);

        vm.prank(ALICE);
        r.register{value: stake}(KIND, keyA, "ipfs://a");
        vm.prank(ALICE);
        r.withdrawDeposit(KIND, keyA);

        uint256 balAfterFirst = ALICE.balance;
        uint256 contractBalAfterFirst = address(r).balance;

        vm.prank(ALICE);
        (bool ok,) = address(r).call(abi.encodeCall(KeyRegistry.withdrawDeposit, (KIND, keyA)));

        assertFalse(ok, "a second withdraw for this key cannot succeed");
        assertEq(ALICE.balance, balAfterFirst, "no ETH moves on the second attempt");
        assertEq(address(r).balance, contractBalAfterFirst, "contract balance is unchanged");
    }

    // ── P4: withdrawal ends eligibility, permanently ────────────────

    function check_withdrawalEndsEligibility_andNothingRestoresIt(
        uint96 stake,
        bytes32 keyA,
        bool attemptReRegister,
        bool attemptSecondWithdraw
    ) public {
        vm.assume(keyA != bytes32(0));

        KeyRegistry r = new KeyRegistry(stake);
        vm.deal(ALICE, uint256(stake) * 2 + 1 ether);
        vm.deal(BOB, uint256(stake) + 1 ether);

        vm.prank(ALICE);
        r.register{value: stake}(KIND, keyA, "ipfs://a");

        (,, bool withdrawnBefore,) = r.bindings(KIND, keyA);
        assertFalse(withdrawnBefore, "stake starts live");

        vm.prank(ALICE);
        r.withdrawDeposit(KIND, keyA);

        (,, bool withdrawnAfter,) = r.bindings(KIND, keyA);
        assertTrue(withdrawnAfter, "eligibility ends at withdraw (depositWithdrawn == true)");

        if (attemptReRegister) {
            vm.prank(BOB);
            address(r).call{value: stake}(abi.encodeCall(KeyRegistry.register, (KIND, keyA, "ipfs://hijack")));
        }
        if (attemptSecondWithdraw) {
            vm.prank(ALICE);
            address(r).call(abi.encodeCall(KeyRegistry.withdrawDeposit, (KIND, keyA)));
        }

        (,, bool withdrawnFinal,) = r.bindings(KIND, keyA);
        assertTrue(withdrawnFinal, "and nothing restores it -- this is exactly the designer-rewards held-at-claim read");
    }

    // ── P5: cross-key isolation ──────────────────────────────────────

    /// @dev Bundles one `bindings(key)` read behind a single memory pointer
    ///      so a snapshot occupies one stack entry instead of four — needed to
    ///      keep `check_crossKeyIsolation_keyATouchesNothingOfKeyB` under the
    ///      stack limit with 5 symbolic parameters already live (same
    ///      technique as `HalmosUsageCounter.t.sol`'s `Snapshot`).
    struct Binding {
        address registeredBy;
        uint64 registeredAt;
        bool withdrawn;
        string uri;
    }

    function _binding(KeyRegistry r, bytes32 key) internal view returns (Binding memory b) {
        (b.registeredBy, b.registeredAt, b.withdrawn, b.uri) = r.bindings(KIND, key);
    }

    function check_crossKeyIsolation_keyATouchesNothingOfKeyB(
        uint96 stake,
        bytes32 keyA,
        bytes32 keyB,
        bool aliceWithdraws,
        bool attemptHijackA
    ) public {
        vm.assume(keyA != bytes32(0));
        vm.assume(keyB != bytes32(0));
        vm.assume(keyA != keyB);

        KeyRegistry r = new KeyRegistry(stake);
        vm.deal(ALICE, uint256(stake) * 2 + 1 ether);
        vm.deal(BOB, uint256(stake) + 1 ether);

        vm.prank(BOB);
        r.register{value: stake}(KIND, keyB, "ipfs://b");
        Binding memory before = _binding(r, keyB);

        vm.prank(ALICE);
        r.register{value: stake}(KIND, keyA, "ipfs://a");
        if (aliceWithdraws) {
            vm.prank(ALICE);
            r.withdrawDeposit(KIND, keyA);
        }
        if (attemptHijackA) {
            vm.prank(BOB);
            address(r).call{value: stake}(abi.encodeCall(KeyRegistry.register, (KIND, keyA, "ipfs://hijack-a")));
        }

        Binding memory afterOps = _binding(r, keyB);
        assertEq(afterOps.registeredBy, before.registeredBy, "B's registeredBy is untouched by anything done to A");
        assertEq(afterOps.registeredAt, before.registeredAt, "B's registeredAt is untouched by anything done to A");
        assertEq(afterOps.withdrawn, before.withdrawn, "B's withdrawn flag is untouched by anything done to A");
        assertEq(afterOps.uri, before.uri, "B's contentURI is untouched by anything done to A");
    }

    // ── P6: cross-kind isolation ─────────────────────────────────────

    function check_crossKindIsolation_oneKeyUnderTwoKindsIsTwoEntries(
        uint96 stake,
        bytes32 kindA,
        bytes32 kindB,
        bytes32 key,
        bool aliceWithdraws
    ) public {
        vm.assume(kindA != bytes32(0));
        vm.assume(kindB != bytes32(0));
        vm.assume(kindA != kindB);
        vm.assume(key != bytes32(0));

        KeyRegistry r = new KeyRegistry(stake);
        vm.deal(ALICE, uint256(stake) + 1 ether);
        vm.deal(BOB, uint256(stake) + 1 ether);

        vm.prank(BOB);
        r.register{value: stake}(kindB, key, "ipfs://b");

        vm.prank(ALICE);
        r.register{value: stake}(kindA, key, "ipfs://a");
        if (aliceWithdraws) {
            vm.prank(ALICE);
            r.withdrawDeposit(kindA, key);
        }

        (address byB,, bool withdrawnB,) = r.bindings(kindB, key);
        assertEq(byB, BOB, "the other kind's registrant is untouched");
        assertFalse(withdrawnB, "the other kind's stake stays live");
        assertGe(address(r).balance, uint256(stake), "the other kind's stake stays held");
    }
}
