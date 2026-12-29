// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {MembersRegistry} from "src/registries/MembersRegistry.sol";
import {MockReenteringReceiver} from "src/mocks/MockReenteringReceiver.sol";

/// @notice `MembersRegistry.withdraw` pays a pending stake once, even to a
///         member that calls back from inside the transfer. It clears
///         `pendingDeposit` and `releaseAt` before it sends the stake; these
///         tests hold that order. A second member's stake sits in the registry
///         throughout, as what a drain would take. `MembersRegistry` carries no
///         reentrancy guard; the cleared state is what refuses the inner call.
///         The control is the outer call: the same bytes, `withdraw()`, from
///         the same member, succeed and pay one stake, so the inner call differs
///         from it only in finding nothing pending, and its revert data is
///         `NothingPending()` and nothing else.
contract MemberWithdrawalReentrancyTest is Test {
    uint256 internal constant STAKE = 0.01 ether;
    uint256 internal constant COOLDOWN = 1 days;
    address internal other = makeAddr("other member");
    MembersRegistry internal registry;

    function setUp() public {
        registry = new MembersRegistry(STAKE, COOLDOWN);
        vm.deal(other, STAKE);
        vm.prank(other);
        registry.register{value: STAKE}("ipfs://other");
    }

    /// @dev A member whose receive hook calls the registry again from inside
    ///      the stake's transfer: `register` with the stake just received
    ///      first when `reenterRegister`, then `withdraw`, the last call it
    ///      is armed with. It is registered, its withdrawal is requested and
    ///      the cooldown waited out, so its next `withdraw` pays.
    function _pendingMember(bool reenterRegister) internal returns (MockReenteringReceiver member) {
        member = new MockReenteringReceiver();
        if (reenterRegister) {
            member.arm(address(registry), STAKE, abi.encodeCall(MembersRegistry.register, ("ipfs://member-again")));
        }
        member.arm(address(registry), 0, abi.encodeCall(MembersRegistry.withdraw, (address(member))));
        vm.deal(address(member), STAKE);
        vm.startPrank(address(member));
        registry.register{value: STAKE}("ipfs://member");
        registry.requestWithdrawal();
        vm.stopPrank();
        vm.warp(block.timestamp + COOLDOWN);
        assertEq(address(registry).balance, 2 * STAKE, "the registry holds both stakes");
    }

    /// A `withdraw` from inside the transfer finds nothing pending and is
    /// refused; the member holds one stake, the other member's stays, and a
    /// later `withdraw` is refused too.
    function test_aWithdrawFromInsideTheTransferIsRefusedAndPaysNothing() public {
        MockReenteringReceiver member = _pendingMember(false);

        vm.prank(address(member));
        registry.withdraw(address(member));

        assertEq(member.innerCalls(), 1, "the receive hook ran once");
        assertFalse(member.succeeded(0), "the withdraw from inside the transfer is refused");
        assertEq(
            member.revertData(0),
            abi.encodeWithSelector(MembersRegistry.NothingPending.selector),
            "refused as nothing pending, and for nothing else"
        );
        assertEq(address(member).balance, STAKE, "the member holds one stake");
        assertEq(address(registry).balance, STAKE, "the other member's stake stays in the registry");
        assertEq(registry.pendingDeposit(address(member)), 0, "nothing pending");
        assertEq(registry.releaseAt(address(member)), 0, "no release time");

        vm.prank(address(member));
        vm.expectRevert(MembersRegistry.NothingPending.selector);
        registry.withdraw(address(member));
    }

    /// A `register` from inside the transfer is a fresh registration paid
    /// with the stake just received, since `requestWithdrawal` already cleared
    /// the member's registration. It succeeds, and the `withdraw` after it
    /// finds nothing pending: the new stake is live, not pending. The registry
    /// holds the new stake beside the other member's, and the new stake comes
    /// back only through a new request and a new cooldown.
    function test_aRegisterFromInsideTheTransferIsAFreshStakeAndPaysNothingTwice() public {
        MockReenteringReceiver member = _pendingMember(true);

        vm.prank(address(member));
        registry.withdraw(address(member));

        assertEq(member.innerCalls(), 1, "the receive hook ran once");
        assertTrue(member.succeeded(0), "the registration from inside the transfer is taken");
        assertFalse(member.succeeded(1), "the withdraw after it is refused");
        assertEq(
            member.revertData(1),
            abi.encodeWithSelector(MembersRegistry.NothingPending.selector),
            "refused as nothing pending, and for nothing else"
        );
        assertTrue(registry.registered(address(member)), "the member is registered again");
        assertEq(address(member).balance, 0, "the stake received went into the new registration");
        assertEq(address(registry).balance, 2 * STAKE, "the registry holds the new stake and the other member's");
        assertEq(registry.pendingDeposit(address(member)), 0, "nothing pending");
        assertEq(registry.releaseAt(address(member)), 0, "no release time");

        vm.prank(address(member));
        registry.requestWithdrawal();
        vm.prank(address(member));
        // The warped time is read through the cheatcode: under the IR pipeline
        // `block.timestamp` may be read once for the whole test.
        vm.expectRevert(
            abi.encodeWithSelector(MembersRegistry.CooldownActive.selector, vm.getBlockTimestamp() + COOLDOWN)
        );
        registry.withdraw(address(member));
    }
}
