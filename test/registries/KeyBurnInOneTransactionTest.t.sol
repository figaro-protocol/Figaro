// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";

/// @notice Holds what `KeyRegistry`'s own words say of a front-runner that
///         registers and withdraws in one transaction: its stake returns at
///         once, the entry stays registered and withdrawn, and no one can
///         register that (kind, key) again. A key already registered cannot
///         be taken this way.
contract KeyBurner {
    function burn(KeyRegistry registry, bytes32 kind, bytes32 key) external payable {
        registry.register{value: msg.value}(kind, key, "ipfs://burnt");
        registry.withdrawDeposit(kind, key);
        (bool ok,) = msg.sender.call{value: address(this).balance}("");
        require(ok, "refund");
    }

    receive() external payable {}
}

contract KeyBurnInOneTransactionTest is Test {
    KeyRegistry internal registry;
    KeyBurner internal burner;

    address internal author = address(0xA11CE);
    address internal attacker = address(0xBAD);

    bytes32 internal constant KIND = keccak256("a kind");
    bytes32 internal constant KEY = keccak256("the author's content");
    uint256 internal constant DEPOSIT = 0.05 ether;

    function setUp() public {
        registry = new KeyRegistry(DEPOSIT);
        burner = new KeyBurner();
        vm.deal(author, 1 ether);
        vm.deal(attacker, 1 ether);
    }

    function test_registerAndWithdrawInOneTransaction_returnsTheStakeAndClosesTheKeyForGood() public {
        vm.prank(attacker);
        burner.burn{value: DEPOSIT}(registry, KIND, KEY);

        assertEq(attacker.balance, 1 ether, "the attacker holds its whole stake again");
        assertEq(address(registry).balance, 0, "the registry holds nothing");
        (address registeredBy, uint64 registeredAt, bool depositWithdrawn) = registry.standing(KIND, KEY);
        assertEq(registeredBy, address(burner), "the entry stays, under the helper");
        assertGt(registeredAt, 0);
        assertTrue(depositWithdrawn, "withdrawn: no reader surfaces it, and the rewards read it as not live");

        vm.prank(author);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.AlreadyRegistered.selector, KIND, KEY));
        registry.register{value: DEPOSIT}(KIND, KEY, "ipfs://the-author");

        // The author's way out: a key of changed content registers.
        bytes32 changed = keccak256("the author's content, one byte changed");
        vm.prank(author);
        registry.register{value: DEPOSIT}(KIND, changed, "ipfs://the-author");
        (address by,, bool withdrawn) = registry.standing(KIND, changed);
        assertEq(by, author);
        assertFalse(withdrawn);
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
