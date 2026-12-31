// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {AdminProbes} from "test/helpers/AdminProbes.sol";
import {MockEtherRejecter} from "src/mocks/MockEtherRejecter.sol";
import {TestConstants} from "test/helpers/TestConstants.sol";

/// @notice `KeyRegistry`: one list, one stake, one rule; an entry is found by
///         its kind and its key together. These tests hold the listing (the
///         exact stake, the first write, the permanent binding, the one-shot
///         withdrawal) and that a kind is an open namespace whose entries share
///         nothing with another kind's.
contract KeyRegistryTest is Test {
    KeyRegistry internal registry;

    address internal alice = TestConstants.ALICE;
    address internal bob = TestConstants.BOB;

    // Two kinds, named as any builder names one: the hash of a word.
    bytes32 internal constant KIND = TestConstants.KIND;
    bytes32 internal constant OTHER_KIND = keccak256("another kind");
    bytes32 internal constant KEY = keccak256("a-registered-key");
    string internal constant CONTENT_URI = "ipfs://QmKey";
    uint256 internal constant DEPOSIT = 0.001 ether;
    uint256 internal constant COOLDOWN = 28 days;

    function setUp() public {
        registry = new KeyRegistry(DEPOSIT, COOLDOWN);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
    }

    /// @dev `who` asks for the stake of its entry back, waits out the wait and
    ///      claims it to itself.
    function _reclaim(address who, bytes32 kind, bytes32 key) internal {
        vm.prank(who);
        registry.requestWithdrawal(kind, key);
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(who);
        registry.withdraw(kind, key, who);
    }

    // ── Registration ─────────────────────────────────────────────────────

    function test_register_storesTheRegistrantTheTimeAndTheURI() public {
        vm.warp(1_700_000_000);
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);

        (address registeredBy, uint64 registeredAt, bool withdrawn, string memory uri) = registry.bindings(KIND, KEY);
        assertEq(registeredBy, alice);
        assertEq(registeredAt, 1_700_000_000);
        assertFalse(withdrawn);
        assertEq(uri, CONTENT_URI);
        assertEq(address(registry).balance, DEPOSIT);
    }

    /// The kind is an indexed topic of the event, beside the key and the
    /// registrant, so a reader filters one kind's entries from the one stream.
    function test_register_emitsRegisteredWithTheKindIndexed() public {
        vm.recordLogs();
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics.length, 4, "the signature, the kind, the key and the registrant");
        assertEq(logs[0].topics[0], keccak256("Registered(bytes32,bytes32,address,string)"));
        assertEq(logs[0].topics[1], KIND, "the kind is the first indexed topic");
        assertEq(logs[0].topics[2], KEY);
        assertEq(logs[0].topics[3], bytes32(uint256(uint160(alice))));
        assertEq(abi.decode(logs[0].data, (string)), CONTENT_URI);
    }

    function test_register_revertsOnUnderpay() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.WrongDeposit.selector, DEPOSIT - 1, DEPOSIT));
        registry.register{value: DEPOSIT - 1}(KIND, KEY, CONTENT_URI);
    }

    function test_register_revertsOnOverpay() public {
        // No sweep function exists, so an excess would be stranded: refused.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.WrongDeposit.selector, DEPOSIT + 1, DEPOSIT));
        registry.register{value: DEPOSIT + 1}(KIND, KEY, CONTENT_URI);
    }

    function test_register_revertsOnZeroDeposit() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.WrongDeposit.selector, 0, DEPOSIT));
        registry.register(KIND, KEY, CONTENT_URI);
    }

    function test_register_aZeroStakeDeploymentTakesNoValue() public {
        KeyRegistry free = new KeyRegistry(0, 0);
        vm.prank(alice);
        free.register(KIND, KEY, CONTENT_URI);
        (address registeredBy,,,) = free.bindings(KIND, KEY);
        assertEq(registeredBy, alice);
    }

    function test_register_revertsOnZeroKind() public {
        vm.prank(alice);
        vm.expectRevert(KeyRegistry.ZeroKind.selector);
        registry.register{value: DEPOSIT}(bytes32(0), KEY, CONTENT_URI);
    }

    function test_register_revertsOnZeroKey() public {
        vm.prank(alice);
        vm.expectRevert(KeyRegistry.ZeroKey.selector);
        registry.register{value: DEPOSIT}(KIND, bytes32(0), CONTENT_URI);
    }

    function test_register_revertsOnEmptyContentURI() public {
        vm.prank(alice);
        vm.expectRevert(KeyRegistry.EmptyContentURI.selector);
        registry.register{value: DEPOSIT}(KIND, KEY, "");
    }

    function test_register_firstWriteWins() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, "ipfs://A");

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.AlreadyRegistered.selector, KIND, KEY));
        registry.register{value: DEPOSIT}(KIND, KEY, "ipfs://B");

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.AlreadyRegistered.selector, KIND, KEY));
        registry.register{value: DEPOSIT}(KIND, KEY, "ipfs://A");

        (address registeredBy,,, string memory uri) = registry.bindings(KIND, KEY);
        assertEq(registeredBy, alice);
        assertEq(uri, "ipfs://A");
    }

    function test_register_permissionless() public {
        bytes32 aliceKey = keccak256("alice-key");
        bytes32 bobKey = keccak256("bob-key");
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, aliceKey, "ipfs://A");
        vm.prank(bob);
        registry.register{value: DEPOSIT}(KIND, bobKey, "ipfs://B");

        (address byAlice,,,) = registry.bindings(KIND, aliceKey);
        (address byBob,,,) = registry.bindings(KIND, bobKey);
        assertEq(byAlice, alice);
        assertEq(byBob, bob);
        assertEq(address(registry).balance, DEPOSIT * 2);
    }

    /// Two documents that carry the same name are two keys and two entries:
    /// the name is inside the content, and the registry reads no content.
    function test_twoContentsWithOneNameAreTwoKeys() public {
        bytes32 a = keccak256(bytes('{"clauseId":"figaro-geolocation","version":2}'));
        bytes32 b = keccak256(bytes('{"clauseId":"figaro-geolocation","version":3}'));
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, a, "ipfs://geo/a");
        vm.prank(bob);
        registry.register{value: DEPOSIT}(KIND, b, "ipfs://geo/b");

        (address byA,,,) = registry.bindings(KIND, a);
        (address byB,,,) = registry.bindings(KIND, b);
        assertEq(byA, alice);
        assertEq(byB, bob);
    }

    /// The registry reserves no key but zero and checks no key against any
    /// format: the agreement format's provenance leaf key and the process
    /// design format's process clauses leaf key register like any other key.
    function testFuzz_register_acceptsAnyNonzeroKindAndKey(bytes32 kind, bytes32 key) public {
        vm.assume(kind != bytes32(0) && key != bytes32(0));
        vm.prank(alice);
        registry.register{value: DEPOSIT}(kind, key, CONTENT_URI);
        (address registeredBy,,,) = registry.bindings(kind, key);
        assertEq(registeredBy, alice);
    }

    function test_register_theFormatsLeafKeysAreNotReserved() public {
        bytes32 provenance = TestConstants.PROVENANCE_LEAF_KEY;
        bytes32 terms = keccak256("figaro-process-design-clauses");
        vm.startPrank(alice);
        registry.register{value: DEPOSIT}(KIND, provenance, CONTENT_URI);
        registry.register{value: DEPOSIT}(KIND, terms, CONTENT_URI);
        vm.stopPrank();
        (address p,,,) = registry.bindings(KIND, provenance);
        (address t,,,) = registry.bindings(KIND, terms);
        assertEq(p, alice);
        assertEq(t, alice);
    }

    function test_unregisteredEntryReadsAsZero() public view {
        (address registeredBy, uint64 registeredAt, bool withdrawn, string memory uri) = registry.bindings(KIND, KEY);
        assertEq(registeredBy, address(0));
        assertEq(registeredAt, 0);
        assertFalse(withdrawn);
        assertEq(bytes(uri).length, 0);
    }

    // ── Kinds: an open namespace whose entries share nothing ────────────

    /// A kind no tool of this project names registers like any other: the
    /// contract holds no list of kinds.
    function test_aKindNoToolNamesRegisters() public {
        bytes32 unseen = keccak256("a stranger's kind of listing, named for the first time");
        vm.prank(bob);
        registry.register{value: DEPOSIT}(unseen, KEY, CONTENT_URI);
        (address registeredBy,,,) = registry.bindings(unseen, KEY);
        assertEq(registeredBy, bob);
    }

    /// The same key registers once under each of two kinds: two entries, two
    /// registrants, two stakes, and a withdrawal under one kind leaves the
    /// other entry and its stake untouched.
    function test_oneKeyUnderTwoKindsIsTwoEntriesWithTwoStakes() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, "ipfs://as-a-kind");
        vm.prank(bob);
        registry.register{value: DEPOSIT}(OTHER_KIND, KEY, "ipfs://as-another-kind");
        assertEq(address(registry).balance, 2 * DEPOSIT, "two stakes held");

        _reclaim(alice, KIND, KEY);
        assertEq(address(registry).balance, DEPOSIT, "one stake returned");

        (address byOther,, bool otherWithdrawn, string memory otherUri) = registry.bindings(OTHER_KIND, KEY);
        assertEq(byOther, bob);
        assertFalse(otherWithdrawn, "the other kind's entry keeps its stake");
        assertEq(otherUri, "ipfs://as-another-kind");

        // Each entry is withdrawn by its own registrant, once.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.NotRegisteredBy.selector, alice, bob));
        registry.requestWithdrawal(OTHER_KIND, KEY);
        _reclaim(bob, OTHER_KIND, KEY);
        assertEq(address(registry).balance, 0);
    }

    /// A key taken under one kind stays free under another, and a key free
    /// under one kind reads as unregistered there whatever another kind holds.
    function testFuzz_aKindsEntryIsInvisibleUnderEveryOtherKind(bytes32 kind, bytes32 other, bytes32 key) public {
        vm.assume(kind != bytes32(0) && other != bytes32(0) && key != bytes32(0) && kind != other);
        vm.prank(alice);
        registry.register{value: DEPOSIT}(kind, key, CONTENT_URI);
        (address by, uint64 at,,) = registry.bindings(other, key);
        assertEq(by, address(0));
        assertEq(at, 0);
        vm.prank(bob);
        registry.register{value: DEPOSIT}(other, key, CONTENT_URI);
        (by,,,) = registry.bindings(other, key);
        assertEq(by, bob);
    }

    // ── Withdrawal ───────────────────────────────────────────────────────

    function test_withdrawal_returnsTheStakeAfterTheWaitAndKeepsTheBinding() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        (, uint64 registeredAt,,) = registry.bindings(KIND, KEY);

        uint256 before = alice.balance;
        _reclaim(alice, KIND, KEY);

        assertEq(alice.balance, before + DEPOSIT);
        assertEq(address(registry).balance, 0);
        assertEq(registry.releaseAt(KIND, KEY), 0, "the waiting word is cleared");
        (address by, uint64 at, bool withdrawn, string memory uri) = registry.bindings(KIND, KEY);
        assertEq(by, alice, "the registrant stays");
        assertEq(at, registeredAt, "the time stays");
        assertTrue(withdrawn);
        assertEq(uri, CONTENT_URI, "the URI stays");
    }

    /// The request withdraws the entry at once and moves no stake; the claim
    /// is refused until the last second of the wait has passed.
    function test_requestWithdrawal_marksTheEntryAtOnceAndHoldsTheStakeForTheWait() public {
        vm.warp(1_700_000_000);
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);

        uint256 unlockAt = block.timestamp + COOLDOWN;
        vm.expectEmit(true, true, true, true, address(registry));
        emit KeyRegistry.WithdrawalRequested(KIND, KEY, alice, DEPOSIT, unlockAt);
        vm.prank(alice);
        registry.requestWithdrawal(KIND, KEY);

        (,, bool withdrawn) = registry.standing(KIND, KEY);
        assertTrue(withdrawn, "withdrawn from the request on");
        assertEq(registry.releaseAt(KIND, KEY), unlockAt);
        assertEq(address(registry).balance, DEPOSIT, "the stake is still held");
        assertFalse(registry.withdrawable(KIND, KEY));

        vm.warp(unlockAt - 1);
        assertFalse(registry.withdrawable(KIND, KEY));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.CooldownActive.selector, unlockAt));
        registry.withdraw(KIND, KEY, alice);

        vm.warp(unlockAt);
        assertTrue(registry.withdrawable(KIND, KEY));
        vm.prank(alice);
        registry.withdraw(KIND, KEY, alice);
        assertEq(address(registry).balance, 0);
        assertFalse(registry.withdrawable(KIND, KEY), "nothing waits once it is paid");
    }

    function test_withdraw_emitsDepositWithdrawnWithItsRecipient() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        vm.prank(alice);
        registry.requestWithdrawal(KIND, KEY);
        vm.warp(block.timestamp + COOLDOWN);
        vm.expectEmit(true, true, true, true, address(registry));
        emit KeyRegistry.DepositWithdrawn(KIND, KEY, alice, bob, DEPOSIT);
        vm.prank(alice);
        registry.withdraw(KIND, KEY, bob);
    }

    function test_requestWithdrawal_onlyOnce() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        vm.prank(alice);
        registry.requestWithdrawal(KIND, KEY);

        vm.prank(alice);
        vm.expectRevert(KeyRegistry.AlreadyWithdrawn.selector);
        registry.requestWithdrawal(KIND, KEY);
    }

    function test_withdraw_paysOnce() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        vm.prank(bob);
        registry.register{value: DEPOSIT}(OTHER_KIND, KEY, CONTENT_URI);
        _reclaim(alice, KIND, KEY);

        // Bob's stake is still held; a second claim by alice must not take it.
        vm.prank(alice);
        vm.expectRevert(KeyRegistry.NothingPending.selector);
        registry.withdraw(KIND, KEY, alice);
        assertEq(address(registry).balance, DEPOSIT);
    }

    function test_withdraw_refusesAStakeNeverRequested() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        vm.prank(alice);
        vm.expectRevert(KeyRegistry.NothingPending.selector);
        registry.withdraw(KIND, KEY, alice);
    }

    function test_withdrawal_onlyTheRegistrant() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.NotRegisteredBy.selector, bob, alice));
        registry.requestWithdrawal(KIND, KEY);

        vm.prank(alice);
        registry.requestWithdrawal(KIND, KEY);
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.NotRegisteredBy.selector, bob, alice));
        registry.withdraw(KIND, KEY, bob);
    }

    function test_withdrawal_revertsOnAnUnknownEntry() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        // The key is taken under KIND; under OTHER_KIND it is no entry.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.NotRegistered.selector, OTHER_KIND, KEY));
        registry.requestWithdrawal(OTHER_KIND, KEY);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.NotRegistered.selector, OTHER_KIND, KEY));
        registry.withdraw(OTHER_KIND, KEY, alice);
    }

    function test_withdraw_refusesTheZeroRecipient() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        vm.prank(alice);
        registry.requestWithdrawal(KIND, KEY);
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(alice);
        vm.expectRevert(KeyRegistry.ZeroRecipient.selector);
        registry.withdraw(KIND, KEY, address(0));
        assertEq(address(registry).balance, DEPOSIT, "the stake stays claimable");
    }

    /// A registrant whose code refuses the native token: a claim to itself
    /// reverts whole and the stake stays claimable, and a claim to an address
    /// it names is paid. No stake is stranded by the registrant's own code.
    function test_aRegistrantThatRefusesTheNativeTokenClaimsToAnotherAddress() public {
        address rejecter = address(new MockEtherRejecter());
        vm.deal(rejecter, DEPOSIT);
        vm.prank(rejecter);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        vm.prank(rejecter);
        registry.requestWithdrawal(KIND, KEY);
        uint256 unlockAt = registry.releaseAt(KIND, KEY);
        vm.warp(unlockAt);

        vm.prank(rejecter);
        vm.expectRevert(KeyRegistry.TransferFailed.selector);
        registry.withdraw(KIND, KEY, rejecter);
        assertEq(registry.releaseAt(KIND, KEY), unlockAt, "the refused claim clears nothing");
        assertEq(address(registry).balance, DEPOSIT);

        uint256 before = bob.balance;
        vm.prank(rejecter);
        registry.withdraw(KIND, KEY, bob);
        assertEq(bob.balance, before + DEPOSIT);
        assertEq(address(registry).balance, 0);
    }

    /// The registry holds no function that takes the native token outside a
    /// registration, so a claim that names the registry itself is refused
    /// whole. The stake is not kept by the registry: it stays claimable.
    function test_withdraw_refusesTheRegistryItselfAsRecipient() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        vm.prank(alice);
        registry.requestWithdrawal(KIND, KEY);
        vm.warp(registry.releaseAt(KIND, KEY));

        vm.prank(alice);
        vm.expectRevert(KeyRegistry.TransferFailed.selector);
        registry.withdraw(KIND, KEY, address(registry));
        assertTrue(registry.withdrawable(KIND, KEY), "the refused claim leaves the stake claimable");

        uint256 held = alice.balance;
        vm.prank(alice);
        registry.withdraw(KIND, KEY, alice);
        assertEq(alice.balance - held, DEPOSIT);
    }

    /// A deployment with no wait, as the local chain's: the stake is claimed
    /// in the block of its request, through both calls.
    function test_aZeroWait_isClaimedInTheBlockOfItsRequest() public {
        KeyRegistry noWait = new KeyRegistry(DEPOSIT, 0);
        vm.startPrank(bob);
        noWait.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        uint256 held = bob.balance;
        noWait.requestWithdrawal(KIND, KEY);
        assertEq(noWait.releaseAt(KIND, KEY), block.timestamp, "the wait ends where it starts");
        noWait.withdraw(KIND, KEY, bob);
        vm.stopPrank();
        assertEq(bob.balance - held, DEPOSIT);
        assertEq(address(noWait).balance, 0);
    }

    /// Any stake and any wait the constructor takes without overflow: the
    /// claim is refused one second before the wait ends, where there is such
    /// a second, and paid in full at its end. Nothing stays in the registry.
    function testFuzz_anyStakeUnderAnyWait_isRefusedBeforeItsEndAndPaidAtIt(uint256 stake, uint256 wait) public {
        stake = bound(stake, 0, 1_000_000 ether);
        wait = bound(wait, 0, type(uint256).max - block.timestamp);
        KeyRegistry any = new KeyRegistry(stake, wait);
        vm.deal(bob, stake);

        vm.startPrank(bob);
        any.register{value: stake}(OTHER_KIND, KEY, CONTENT_URI);
        any.requestWithdrawal(OTHER_KIND, KEY);
        uint256 end = any.releaseAt(OTHER_KIND, KEY);
        if (wait > 0) {
            vm.warp(end - 1);
            vm.expectRevert(abi.encodeWithSelector(KeyRegistry.CooldownActive.selector, end));
            any.withdraw(OTHER_KIND, KEY, bob);
        }
        vm.warp(end);
        any.withdraw(OTHER_KIND, KEY, bob);
        vm.stopPrank();

        assertEq(bob.balance, stake, "the whole stake is back");
        assertEq(address(any).balance, 0, "the registry keeps none of it");
    }

    function test_aWithdrawnEntryCanNeverBeRegisteredAgain() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
        vm.prank(alice);
        registry.requestWithdrawal(KIND, KEY);

        // Refused from the request on, during the wait and after the claim.
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.AlreadyRegistered.selector, KIND, KEY));
        registry.register{value: DEPOSIT}(KIND, KEY, "ipfs://hijack");

        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(alice);
        registry.withdraw(KIND, KEY, alice);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.AlreadyRegistered.selector, KIND, KEY));
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);
    }

    /// A designer that changes its content registers the new key with a new
    /// stake; no stake moves from the old entry, which stays bound.
    function test_aChangedContentIsANewKeyWithItsOwnStake() public {
        bytes32 first = keccak256("v1");
        bytes32 second = keccak256("v2");
        vm.startPrank(alice);
        registry.register{value: DEPOSIT}(KIND, first, "ipfs://v1");
        registry.requestWithdrawal(KIND, first);
        registry.register{value: DEPOSIT}(KIND, second, "ipfs://v2");
        vm.stopPrank();
        // A new version holds two stakes for the length of the wait.
        assertEq(address(registry).balance, 2 * DEPOSIT, "both stakes held during the wait");
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(alice);
        registry.withdraw(KIND, first, alice);

        (,, bool firstWithdrawn,) = registry.bindings(KIND, first);
        (address secondBy,, bool secondWithdrawn,) = registry.bindings(KIND, second);
        assertTrue(firstWithdrawn);
        assertEq(secondBy, alice);
        assertFalse(secondWithdrawn);
        assertEq(address(registry).balance, DEPOSIT);
    }

    // ── The narrow read ──────────────────────────────────────────────────

    /// @dev Asserts that `standing` returns the first three fields of
    ///      `bindings` for one (kind, key).
    function _assertStandingAgreesWithBindings(bytes32 kind, bytes32 key) internal view {
        (address by, uint64 at, bool withdrawn,) = registry.bindings(kind, key);
        (address sBy, uint64 sAt, bool sWithdrawn) = registry.standing(kind, key);
        assertEq(sBy, by, "the registrant");
        assertEq(sAt, at, "the registration time");
        assertEq(sWithdrawn, withdrawn, "the withdrawn flag");
    }

    /// `standing` and `bindings` agree in every state an entry can be in:
    /// never registered, registered under this kind or under another only,
    /// and withdrawn, whatever the length of the content address.
    function testFuzz_standingAgreesWithBindingsInEveryState(
        bytes32 kind,
        bytes32 other,
        bytes32 key,
        uint64 at,
        uint16 uriLength
    ) public {
        vm.assume(kind != bytes32(0) && other != bytes32(0) && kind != other && key != bytes32(0));
        vm.assume(at != 0);
        string memory uri = string(new bytes(uint256(uriLength) + 1));

        _assertStandingAgreesWithBindings(kind, key);
        _assertStandingAgreesWithBindings(other, key);

        vm.warp(at);
        vm.prank(alice);
        registry.register{value: DEPOSIT}(kind, key, uri);
        _assertStandingAgreesWithBindings(kind, key);
        _assertStandingAgreesWithBindings(other, key);

        vm.prank(alice);
        registry.requestWithdrawal(kind, key);
        _assertStandingAgreesWithBindings(kind, key);
        _assertStandingAgreesWithBindings(other, key);
        (,, bool withdrawn) = registry.standing(kind, key);
        assertTrue(withdrawn, "the withdrawal is read");
    }

    // ── No other operation ───────────────────────────────────────────────

    function test_noOwnerNoPauseNoUpgradeNoOtherOperation() public {
        vm.prank(alice);
        registry.register{value: DEPOSIT}(KIND, KEY, CONTENT_URI);

        bytes[9] memory admin = AdminProbes.ownerPauseUpgrade(alice, address(this));
        bytes[6] memory entry = [
            abi.encodeWithSignature("deactivate(bytes32,bytes32)", KIND, KEY),
            abi.encodeWithSignature("transfer(bytes32,bytes32,address)", KIND, KEY, bob),
            abi.encodeWithSignature("moveStake(bytes32,bytes32,bytes32)", KIND, KEY, keccak256("successor")),
            abi.encodeWithSignature("remove(bytes32,bytes32)", KIND, KEY),
            abi.encodeWithSignature("addKind(bytes32)", OTHER_KIND),
            abi.encodeWithSignature("setMechanismClause(bytes32)", KEY)
        ];
        for (uint256 i = 0; i < admin.length + entry.length; i++) {
            vm.prank(alice);
            (bool ok,) = address(registry).call(i < admin.length ? admin[i] : entry[i - admin.length]);
            assertFalse(ok, "the registry answers a call it does not define");
        }
        (address registeredBy,, bool withdrawn,) = registry.bindings(KIND, KEY);
        assertEq(registeredBy, alice, "the entry stays registered");
        assertFalse(withdrawn, "and its stake stays live");
    }
}
