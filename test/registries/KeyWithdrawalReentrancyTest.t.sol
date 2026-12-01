// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {KeyRegistry} from "src/registries/KeyRegistry.sol";

/// @notice A registrant whose receive hook calls `withdrawDeposit` again,
///         from inside the stake's transfer. It records what the inner call
///         returned and lets the outer call finish, so the test reads both.
contract ReenteringRegistrant {
    KeyRegistry public immutable registry;
    bytes32 public constant KIND = keccak256("a kind");
    bytes32 public key;
    uint256 public innerCalls;
    bool public innerSucceeded;
    bytes public innerRevertData;

    constructor(KeyRegistry registry_) {
        registry = registry_;
    }

    function register(bytes32 key_) external payable {
        key = key_;
        registry.register{value: msg.value}(KIND, key_, "ipfs://spec");
    }

    function withdraw() external {
        registry.withdrawDeposit(KIND, key);
    }

    receive() external payable {
        innerCalls++;
        (bool ok, bytes memory ret) = address(registry).call(abi.encodeCall(KeyRegistry.withdrawDeposit, (KIND, key)));
        innerSucceeded = ok;
        if (!ok) innerRevertData = ret;
    }
}

/// @notice A rival that registers a key and withdraws its stake inside one
///         call, so one transaction leaves the key bound and withdrawn.
contract KeyBurner {
    function burn(KeyRegistry registry, bytes32 kind, bytes32 key) external payable {
        registry.register{value: msg.value}(kind, key, "ipfs://burn");
        registry.withdrawDeposit(kind, key);
    }

    receive() external payable {}
}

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

        ReenteringRegistrant attacker = new ReenteringRegistrant(registry);
        attacker.register{value: STAKE}(KEY);
        assertEq(address(registry).balance, 2 * STAKE, "the registry holds both stakes");

        attacker.withdraw();

        assertEq(attacker.innerCalls(), 1, "the receive hook ran once");
        assertFalse(attacker.innerSucceeded(), "the call from inside the transfer is refused");
        assertEq(
            attacker.innerRevertData(),
            abi.encodeWithSelector(KeyRegistry.AlreadyWithdrawn.selector),
            "refused as already withdrawn, and for nothing else"
        );
        assertEq(address(attacker).balance, STAKE, "the registrant holds one stake");
        assertEq(address(registry).balance, STAKE, "the other registrant's stake stays in the registry");

        vm.prank(address(attacker));
        vm.expectRevert(KeyRegistry.AlreadyWithdrawn.selector);
        registry.withdrawDeposit(KIND, KEY);
    }

    // ── A key burned for the price of gas (docs/DESIGN_DECISIONS.md § 41) ──

    /// A rival registers `KEY` and withdraws in one transaction: its stake
    /// comes back whole, the key stays bound for good and no one can register
    /// it again, and the designer escapes only by registering other bytes.
    function test_aKeyRegisteredAndWithdrawnInOneTransactionIsBurnedForEveryone() public {
        KeyBurner rival = new KeyBurner();
        vm.deal(address(this), 2 * STAKE);
        rival.burn{value: STAKE}(registry, KIND, KEY);
        assertEq(address(rival).balance, STAKE, "the rival ends with its stake back");
        assertEq(address(registry).balance, 0, "the registry holds nothing for the burned key");

        address designer = makeAddr("designer");
        vm.deal(designer, 2 * STAKE);
        vm.prank(designer);
        vm.expectRevert(abi.encodeWithSelector(KeyRegistry.AlreadyRegistered.selector, KIND, KEY));
        registry.register{value: STAKE}(KIND, KEY, "ipfs://designer");

        vm.prank(address(rival));
        vm.expectRevert(KeyRegistry.AlreadyWithdrawn.selector);
        registry.withdrawDeposit(KIND, KEY);

        vm.prank(designer);
        registry.register{value: STAKE}(KIND, OTHER_KEY, "ipfs://designer");
        assertEq(address(registry).balance, STAKE, "the designer's stake for the changed bytes is held");
    }
}
