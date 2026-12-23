// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./SidesBase.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

interface IHolder {
    function received(address from) external;
}

/// A token that calls the account receiving it, when that account has code, and passes on a refusal it gives. An
/// account whose code has no answer is left alone.
contract CallsItsHolder is ERC20 {
    constructor() ERC20("H", "H") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (from == address(0) || to.code.length == 0) return;
        try IHolder(to).received(from) {}
        catch (bytes memory why) {
            if (why.length == 0) return;
            assembly {
                revert(add(why, 32), mload(why))
            }
        }
    }
}

/// Code an account carries (EIP-7702). From the end of signing to the end of commits it answers a transfer with the
/// route's own error, naming the haulier of order 1.
contract NamesAnother {
    function received(address) external view {
        if (block.timestamp >= 1_800_000_000 + 3 days && block.timestamp <= 1_800_000_000 + 4 days) {
            revert RouteDeposits.Unready(1, true);
        }
    }
}

/// The same, with an error of its own.
contract Refuses {
    error No();

    function received(address) external view {
        if (block.timestamp >= 1_800_000_000 + 3 days && block.timestamp <= 1_800_000_000 + 4 days) revert No();
    }
}

/// The same account code, lowering its own approval to the Core while the commit runs: to `left`, kept with the
/// Core's address in the account's own storage.
contract LowersItsApproval {
    address core;
    uint256 left;

    function received(address) external {
        if (block.timestamp >= 1_800_000_000 + 3 days && block.timestamp <= 1_800_000_000 + 4 days) {
            ERC20(msg.sender).approve(core, left);
        }
    }
}

/// A side is marked not ready only by what the chain says of it, whatever a failed commit says.
contract MarksTest is SidesBase {
    function _token() internal override returns (address) {
        return address(new CallsItsHolder());
    }

    function _commitFails(bytes memory why) internal {
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(0);
        vm.expectRevert(why);
        rd.commitProcess(id, 0, cs, b, h);
    }

    function test_a_party_that_names_another_marks_nobody() public {
        _simple();
        _signAll(0);
        vm.etch(s1, address(new NamesAnother()).code);
        vm.warp(SIGN);
        _commitFails(abi.encodeWithSelector(RouteDeposits.Unready.selector, 1, true));
        _end();
        assertEq(_change(h2), 0, "ready, and named by the shipper's code");
        assertEq(_change(h1), 0);
        assertEq(_change(s1), 0);
    }

    function test_a_party_that_is_short_and_names_another_is_marked_itself() public {
        _simple();
        _signAll(0);
        vm.etch(s1, address(new NamesAnother()).code);
        vm.warp(SIGN);
        vm.prank(h1);
        token.approve(address(core), 0);
        vm.expectEmit(address(rd));
        emit RouteDeposits.NotReady(id, 0, 0, true);
        assertFalse(_commit(0));
        _end();
        assertEq(_change(h1), -int256(10 * (p0 + p1)), "short, by its own doing");
        assertEq(_change(h2), int256(10 * p1), "ready, and named by the shipper's code");
        assertEq(_change(s1), int256(10 * p0));
    }

    function test_another_error_marks_nobody() public {
        _simple();
        _signAll(0);
        vm.etch(s1, address(new Refuses()).code);
        vm.warp(SIGN);
        _commitFails(abi.encodeWithSelector(Refuses.No.selector));
        _end();
        assertEq(_change(s1), 0);
        assertEq(_change(h1), 0);
        assertEq(_change(h2), 0);
    }

    function test_without_code_at_a_party_the_process_is_committed() public {
        _simple();
        _signAll(0);
        vm.warp(SIGN);
        assertTrue(_commit(0));
        assertEq(_orderStatus(0, 1), 1);
        _end();
    }

    /// One haulier on both legs, its approval one short of its two bonds: the first order would pass, the second not.
    function test_an_approval_short_for_a_hauliers_second_order_marks_it_there() public {
        _pledge(s1, 10, 3);
        _truck(h1, 0, 1);
        _truck(h1, 1, 1);
        _toOrders(_n(1, 1));
        _signAll(0);
        vm.warp(SIGN);
        vm.prank(h1);
        token.approve(address(core), 2 * 10 * p0 + 2 * 10 * (p0 + p1) - 1);
        vm.expectEmit(address(rd));
        emit RouteDeposits.NotReady(id, 0, 1, true);
        assertFalse(_commit(0));
        assertEq(_orderStatus(0, 0), 0);
        _end();
        assertEq(_change(h1), -int256(10 * p1));
        assertEq(_change(s1), int256(10 * p1));
    }

    /// Left open (`docs/DESIGN_DECISIONS.md` section 63, "A token that calls its holder"). The shipper's code lowers
    /// its approval inside the commit, to what the first order pulls: the second order then finds it short, the failed
    /// call undoes the lowering with everything else, and the chain shows nobody short. Nobody is marked and every
    /// side takes its own back, so the hauliers, who were ready, are not paid.
    function test_KNOWN_a_party_whose_code_undoes_its_own_approval_inside_the_commit_leaves_unmarked() public {
        _simple();
        _signAll(0);
        vm.etch(s1, address(new LowersItsApproval()).code);
        vm.store(s1, bytes32(uint256(0)), bytes32(uint256(uint160(address(core)))));
        vm.store(s1, bytes32(uint256(1)), bytes32(2 * 10 * p0));
        vm.warp(SIGN);
        _commitFails(abi.encodeWithSelector(RouteDeposits.Unready.selector, 1, false));
        assertEq(token.allowance(s1, address(core)), type(uint256).max, "the lowering is undone");
        _end();
        assertEq(_change(s1), 0);
        assertEq(_change(h1), 0);
        assertEq(_change(h2), 0);
    }
}
