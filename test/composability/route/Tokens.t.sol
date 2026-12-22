// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";
import {MockReentrantToken} from "src/mocks/MockReentrantToken.sol";
import {MockERC20Blocklist} from "src/mocks/MockERC20Blocklist.sol";
import {MockERC20FeeOnTransfer} from "src/mocks/MockERC20FeeOnTransfer.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

abstract contract OneLeg is Base {
    address s1;
    address h1;

    function setUp() public override {
        super.setUp();
        _plainLeg(24, 100, 10);
        _create();
        (s1, h1) = (_who("s1"), _who("h1"));
    }

    function _toOrders() internal {
        _pledge(s1, 10, 1);
        _truck(h1, 0, 1);
        vm.warp(CLOSE);
        _state(1);
        vm.warp(OUTCOME);
        _place();
    }
}

/// The token calls back in the middle of a transfer.
contract ReentrancyTest is OneLeg {
    function _token() internal override returns (address) {
        return address(new MockReentrantToken());
    }

    function _armed(bytes memory data) internal {
        MockReentrantToken(address(token)).arm(address(rd), data);
    }

    function _refused(string memory what) internal view {
        MockReentrantToken t = MockReentrantToken(address(token));
        assertTrue(t.reentryAttempted(), what);
        assertTrue(t.reentryReverted(), what);
        assertEq(bytes4(t.reentryRevertData()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector, what);
    }

    function test_reentrancy() public {
        _armed(abi.encodeCall(rd.depositTruck, (id, 0, 1)));
        _pledge(s1, 10, 1);
        _refused("truck inside pledge");
        _armed(abi.encodeCall(rd.pledge, (id, 1, 1, _dataFor(1))));
        _truck(h1, 0, 1);
        _refused("pledge inside truck");
        _pledge(_who("s2"), 24, 1); // no place
        vm.warp(CLOSE);
        _state(1);
        vm.warp(OUTCOME);
        _place();

        _armed(abi.encodeCall(rd.claimPledge, (id, 1, ps[1])));
        rd.claimPledge(id, 1, ps[1]);
        _refused("claimPledge inside itself");
        _armed(abi.encodeCall(rd.claimTruck, (id, 0, 0)));
        rd.claimTruck(id, 0, 0);
        _refused("claimTruck inside itself");

        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(0);
        _armed(abi.encodeCall(rd.handInShipper, (id, 0, cs, b)));
        _signShipper(0);
        _refused("hand-in inside itself");
        _signHaulier(0, 0);
        uint256 snap = vm.snapshotState();
        _armed(abi.encodeCall(rd.commitProcess, (id, 0, cs, b, h)));
        assertTrue(_commit(0));
        _refused("commit inside itself");
        vm.revertToState(snap);

        // The token commits the order in the Core while this contract is about to: the whole call fails, and the order
        // can still be committed.
        MockReentrantToken(address(token)).arm(address(core), abi.encodeCall(core.commit, (cs[0], b[0], h[0])));
        vm.expectRevert(FigaroCore.ProcessAlreadyExists.selector);
        rd.commitProcess(id, 0, cs, b, h);
        vm.revertToState(snap);

        vm.warp(COMMIT + 1);
        _armed(abi.encodeCall(rd.claimOrder, (id, 0, 0, cs, true)));
        rd.claimOrder(id, 0, 0, cs, true);
        _refused("claimOrder inside itself");
        _claimAll();
        assertEq(_bal(address(rd)), 0);
    }
}

/// The token's issuer blocks a wallet between the signing and the commit.
contract BlocklistTest is OneLeg {
    function _token() internal override returns (address) {
        return address(new MockERC20Blocklist("B", "B"));
    }

    function test_blocked_haulier_stops_the_commit_without_paying_and_locks_only_its_own() public {
        _toOrders();
        _signAll(0);
        MockERC20Blocklist(address(token)).setBlocked(h1, true);
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(0);
        vm.expectRevert(abi.encodeWithSelector(MockERC20Blocklist.Blocked.selector, h1));
        rd.commitProcess(id, 0, cs, b, h);
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(s1), PURSE, "the shipper has its own back, and no payment");
        assertEq(_bal(address(rd)), PURSE - _bal(h1), "the haulier's waits");
        MockERC20Blocklist(address(token)).setBlocked(h1, false);
        _claimAll();
        assertEq(_bal(address(rd)), 0);
    }
}

contract FeeOnTransferTest is OneLeg {
    function _token() internal override returns (address) {
        return address(new MockERC20FeeOnTransfer("F", "F"));
    }

    function test_refused_at_the_deposit() public {
        bytes32[] memory d = _dataFor(1);
        vm.prank(s1);
        vm.expectRevert(abi.encodeWithSignature("FeeOnTransferDetected()"));
        rd.pledge(id, 1, 1, d);
    }
}

/// Creating a route, stating an outcome and placing call the token not at all: it emits nothing while they run.
/// The Certora rule `noOtherFunctionMovesAToken` holds this for `stateOutcome`; the prover reaches no completing
/// path of `createRoute` or `place` within its loop bound, so for those two this test is what holds it.
contract NoTokenCallTest is Base {
    function _noTokenLog() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].emitter != address(token), "the token was called");
        }
    }

    function test_create_state_and_place_call_no_token() public {
        _plainLeg(24, 100, 10);
        vm.recordLogs();
        _create();
        _noTokenLog();

        (address s1, address h1) = (_who("s1"), _who("h1"));
        _pledge(s1, 10, 1);
        _truck(h1, 0, 1);
        uint256 held = _bal(address(rd));
        uint256 supply = token.totalSupply();

        vm.warp(CLOSE);
        vm.recordLogs();
        _state(1);
        _noTokenLog();

        vm.warp(OUTCOME);
        vm.recordLogs();
        _place();
        _noTokenLog();

        assertEq(_bal(address(rd)), held, "the route holds what it held");
        assertEq(token.totalSupply(), supply, "no token made or burnt");
    }
}
