// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";
import {MockReenteringReceiver} from "src/mocks/MockReenteringReceiver.sol";

/// @notice The one-call stake withdrawal of `KeyRegistry` pays a stake once,
///         even to a registrant that calls back from inside the transfer: the
///         withdrawn flag is set before the transfer. A second registrant's
///         stake sits in the registry throughout, as what a drain would take.
///         `KeyRegistry` carries no reentrancy guard; the flag is what refuses
///         the inner call. The control is the outer call: the same bytes,
///         `withdrawDeposit(KIND, key)`, from the same registrant, succeed and
///         pay one stake, so the inner call differs from it only in finding the
///         flag set, and its revert data is `AlreadyWithdrawn()` and nothing else.
contract KeyWithdrawalReentrancyTest is Test {
    uint256 internal constant STAKE = 0.01 ether;
    bytes32 internal constant KIND = keccak256("a kind");
    bytes32 internal constant KEY = keccak256("reentering registrant's key");
    bytes32 internal constant OTHER_KEY = keccak256("another registrant's key");
    address internal other = makeAddr("other registrant");

    KeyRegistry internal registry;

    function setUp() public {
        registry = new KeyRegistry(STAKE);
    }

    function test_aWithdrawalFromInsideTheTransferIsRefused() public {
        vm.deal(other, STAKE);
        vm.prank(other);
        registry.register{value: STAKE}(KIND, OTHER_KEY, "ipfs://other");

        // A registrant whose receive hook calls `withdrawDeposit` again, from
        // inside the stake's transfer.
        MockReenteringReceiver attacker = new MockReenteringReceiver();
        attacker.arm(address(registry), 0, abi.encodeCall(KeyRegistry.withdrawDeposit, (KIND, KEY)));
        vm.deal(address(attacker), STAKE);
        vm.prank(address(attacker));
        registry.register{value: STAKE}(KIND, KEY, "ipfs://spec");
        assertEq(address(registry).balance, 2 * STAKE, "the registry holds both stakes");

        vm.prank(address(attacker));
        registry.withdrawDeposit(KIND, KEY);

        assertEq(attacker.innerCalls(), 1, "the receive hook ran once");
        assertFalse(attacker.succeeded(0), "the call from inside the transfer is refused");
        assertEq(
            attacker.revertData(0),
            abi.encodeWithSelector(KeyRegistry.AlreadyWithdrawn.selector),
            "refused as already withdrawn, and for nothing else"
        );
        assertEq(address(attacker).balance, STAKE, "the registrant holds one stake");
        assertEq(address(registry).balance, STAKE, "the other registrant's stake stays in the registry");

        vm.prank(address(attacker));
        vm.expectRevert(KeyRegistry.AlreadyWithdrawn.selector);
        registry.withdrawDeposit(KIND, KEY);
    }
}
