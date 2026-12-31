// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {MockKeyBurner} from "src/mocks/MockKeyBurner.sol";
import {TestConstants} from "test/helpers/TestConstants.sol";

/// @notice Holds what `KeyRegistry`'s own words say of a front-runner that
///         registers a key and asks for its stake back in one transaction:
///         it cannot claim the stake in that transaction, the entry stays
///         registered and withdrawn so no one can register that (kind, key)
///         again, and the stake stays locked for the whole wait. Killing a
///         key costs that wait on a stake, never gas alone. A key already
///         registered cannot be taken this way.
contract KeyBurnInOneTransactionTest is Test {
    KeyRegistry internal registry;
    MockKeyBurner internal burner;

    address internal author = address(0xA11CE);
    address internal attacker = address(0xBAD);

    bytes32 internal constant KIND = TestConstants.KIND;
    bytes32 internal constant KEY = keccak256("the author's content");
    uint256 internal constant DEPOSIT = 0.05 ether;
    uint256 internal constant COOLDOWN = 28 days;

    function setUp() public {
        registry = new KeyRegistry(DEPOSIT, COOLDOWN);
        burner = new MockKeyBurner();
        vm.deal(author, 1 ether);
        vm.deal(attacker, 1 ether);
    }

    function test_aStakeCannotBeTakenBackInTheTransactionThatRegisters() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.CooldownActive.selector, block.timestamp + COOLDOWN));
        burner.burn{value: DEPOSIT}(registry, KIND, KEY);

        // The whole transaction reverted: the key is free and the author registers it.
        vm.prank(author);
        registry.register{value: DEPOSIT}(KIND, KEY, "ipfs://the-author");
        (address by,,) = registry.standing(KIND, KEY);
        assertEq(by, author);
    }

    function test_aKeyKilledAtOnceCostsItsStakeForTheWholeWait() public {
        vm.prank(attacker);
        burner.requestOnly{value: DEPOSIT}(registry, KIND, KEY);

        assertEq(attacker.balance, 1 ether - DEPOSIT, "the attacker's stake is locked");
        assertEq(address(registry).balance, DEPOSIT, "the registry holds it");
        (address registeredBy, uint64 registeredAt, bool depositWithdrawn) = registry.standing(KIND, KEY);
        assertEq(registeredBy, address(burner), "the entry stays, under the helper");
        assertGt(registeredAt, 0);
        assertTrue(depositWithdrawn, "withdrawn: no reader surfaces it");

        vm.prank(author);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.AlreadyRegistered.selector, KIND, KEY));
        registry.register{value: DEPOSIT}(KIND, KEY, "ipfs://the-author");

        // One second before the wait ends the stake is still locked.
        uint256 unlockAt = registry.releaseAt(KIND, KEY);
        vm.warp(unlockAt - 1);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.CooldownActive.selector, unlockAt));
        burner.claim(registry, KIND, KEY);

        vm.warp(unlockAt);
        vm.prank(attacker);
        burner.claim(registry, KIND, KEY);
        assertEq(attacker.balance, 1 ether, "the stake returns only after the wait");

        // The author's way out: a key of changed content registers.
        bytes32 changed = keccak256("the author's content, one byte changed");
        vm.prank(author);
        registry.register{value: DEPOSIT}(KIND, changed, "ipfs://the-author");
        (address by,, bool withdrawn) = registry.standing(KIND, changed);
        assertEq(by, author);
        assertFalse(withdrawn);
        assertEq(address(registry).balance, DEPOSIT, "the author's stake for the changed bytes is held");
    }

    function test_aKeyAlreadyRegistered_cannotBeBurnt() public {
        vm.prank(author);
        registry.register{value: DEPOSIT}(KIND, KEY, "ipfs://the-author");

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.AlreadyRegistered.selector, KIND, KEY));
        burner.burn{value: DEPOSIT}(registry, KIND, KEY);

        (address registeredBy,, bool depositWithdrawn) = registry.standing(KIND, KEY);
        assertEq(registeredBy, author);
        assertFalse(depositWithdrawn);
        assertEq(attacker.balance, 1 ether, "the reverted call moved nothing");
    }
}
