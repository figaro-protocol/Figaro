// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Slots} from "./StorageWorked.t.sol";
import "./Base.sol";

/// What the contract stores for a route, word by word, and that each check a word served still refuses.
contract StorageTest is Slots {
    using CommitmentTypes for CommitmentTypes.Commitment;

    address s1;
    address h1;
    address h2;

    function setUp() public override {
        super.setUp();
        (s1, h1, h2) = (_who("s1"), _who("h1"), _who("h2"));
    }

    /// Two legs, trucks of 24 units, tops of 110 and 220.
    function _two() internal {
        _plainLeg(24, 100, 10);
        _plainLeg(24, 200, 20);
        _create();
    }

    /// One shipper with 10 units on both legs and one truck a leg: one process of two orders.
    function _simple() internal {
        _two();
        _pledge(s1, 10, 3);
        _truck(h1, 0, 1);
        _truck(h2, 1, 1);
        vm.warp(CLOSE);
        _state(_n(1, 1));
        vm.warp(OUTCOME);
    }

    function _slice(uint256 from, uint256 to) internal view returns (RouteDeposits.Pledge[] memory x) {
        x = new RouteDeposits.Pledge[](to - from);
        for (uint256 i = from; i < to; ++i) {
            x[i - from] = ps[i];
        }
    }

    function _refused(bytes4 why) internal {
        vm.expectRevert(why);
    }

    // ── The orders of a process: one hash ─────────────────────────

    function test_the_orders_of_a_process_take_one_word() public {
        _simple();
        _watch();
        _place();
        _note();
        assertEq(count[0], 2);
        // The units and the count of the pledges gone through, the process's word, and one word for its two orders.
        assertEq(_written(), 4);
        assertEq(rd.orders(id, 0), keccak256(abi.encodePacked(_hashes(0))));
    }

    /// An order changed, the orders in another order, an order missing: refused by each call that takes the list.
    function test_a_list_of_orders_passed_wrong_is_refused_by_every_call() public {
        _simple();
        _place();
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(0);
        CommitmentTypes.Commitment[][] memory wrong = new CommitmentTypes.Commitment[][](4);
        wrong[0] = _orders(0);
        wrong[0][0].payment += 1;
        wrong[1] = _orders(0);
        wrong[1][1].salt += 1; // the other order than the one claimed below
        wrong[2] = _orders(0);
        (wrong[2][0], wrong[2][1]) = (wrong[2][1], wrong[2][0]);
        wrong[3] = new CommitmentTypes.Commitment[](1);
        wrong[3][0] = cs[0];

        for (uint256 x; x < 4; ++x) {
            _refused(RouteDeposits.WrongOrder.selector);
            vm.prank(s1);
            rd.handInShipper(id, 0, wrong[x], b);
        }
        _signAll(0);
        for (uint256 x; x < 4; ++x) {
            _refused(RouteDeposits.WrongOrder.selector);
            rd.commitProcess(id, 0, wrong[x], b, h);
        }
        vm.warp(COMMIT + 1);
        for (uint256 x; x < 4; ++x) {
            _refused(RouteDeposits.WrongOrder.selector);
            rd.claimOrder(id, 0, 0, wrong[x], false);
            _refused(RouteDeposits.WrongOrder.selector);
            rd.claimOrder(id, 0, 0, wrong[x], true);
        }
        // The list as made is taken.
        uint256 had = _bal(s1);
        rd.claimOrder(id, 0, 0, cs, false);
        assertEq(_bal(s1), had + 2 * cs[0].payment);
    }

    /// The haulier of `c` signs it and hands it in as order `o` of process `p`. `refused`: the call fails as a wrong order.
    function _handIn(uint256 p, uint256 o, CommitmentTypes.Commitment memory c, bytes32[] memory hashes, bool refused)
        internal
    {
        RouteDeposits.Signed[] memory xs = new RouteDeposits.Signed[](1);
        xs[0] = RouteDeposits.Signed(p, o, c, _sig(c.seller, c), hashes);
        if (refused) vm.expectRevert(RouteDeposits.WrongOrder.selector);
        vm.prank(c.seller);
        rd.handInHaulier(id, xs);
    }

    /// A haulier passes its one order and the struct hashes of the process's orders. Each way of passing them wrong
    /// is refused, whatever the haulier signed.
    function test_a_hauliers_order_passed_wrong_is_refused() public {
        _two();
        _pledge(s1, 10, 3);
        _pledge(_who("s2"), 10, 3);
        _truck(h1, 0, 1);
        _truck(h2, 1, 1);
        vm.warp(CLOSE);
        _state(_n(1, 1));
        vm.warp(OUTCOME);
        _place();
        CommitmentTypes.Commitment memory c = ord[0][1];
        bytes32[] memory made = _hashes(0);

        // Another order, with the hashes as made.
        CommitmentTypes.Commitment memory other = ord[0][1];
        other.runningTotal -= 1;
        _handIn(0, 1, other, made, true);
        // Another order, with its own hash put in the list.
        bytes32[] memory hs = _hashes(0);
        hs[1] = other.hashStruct();
        _handIn(0, 1, other, hs, true);
        // The order as made, and the hash of the order beside it changed.
        hs = _hashes(0);
        hs[0] = keccak256("another first order");
        _handIn(0, 1, c, hs, true);
        // The order as made, in the other order's place.
        _handIn(0, 0, c, made, true);
        // A list that is short, one that is long, none.
        hs = new bytes32[](1);
        hs[0] = made[1];
        _handIn(0, 1, c, hs, true);
        hs = new bytes32[](3);
        (hs[0], hs[1], hs[2]) = (made[0], made[1], made[1]);
        _handIn(0, 1, c, hs, true);
        _handIn(0, 1, c, new bytes32[](0), true);
        // The order of another process, with that process's hashes.
        _handIn(0, 1, ord[16][1], _hashes(16), true);
        // An order beyond the process's last.
        _handIn(0, 2, c, made, true);

        assertEq(rd.flags(id, 0) >> 64 & 3, 0, "nothing was taken in");
        _handIn(0, 1, c, made, false);
        assertEq(rd.flags(id, 0) >> 64 & 3, 2, "the order as made is");
    }

    // ── A walk ────────────────────────────────────────────────────

    function test_a_walk_is_gone_once_its_outcome_stands() public {
        _two();
        for (uint256 i; i < 4; ++i) {
            _pledge(_new(), 5, 1);
        }
        _truck(h1, 0, 1);
        _truck(h2, 0, 1);
        vm.warp(CLOSE);
        _watch();
        rd.stateOutcome(id, 1, 0, 0, _slice(0, 2));
        _note();
        (uint256 loads, uint32 next) = rd.walks(id, 1);
        assertEq(loads, 10);
        assertEq(next, 2);
        assertEq(_written(), 2, "a walk in pages holds two words");

        // A last page that fails leaves the walk as it was.
        _refused(RouteDeposits.NotPossible.selector);
        rd.stateOutcome(id, 1, 7, 2, _slice(2, 4));
        (loads, next) = rd.walks(id, 1);
        assertEq(next, 2);

        rd.stateOutcome(id, 1, 0, 2, _slice(2, 4));
        _note();
        (loads, next) = rd.walks(id, 1);
        assertEq(loads, 0);
        assertEq(next, 0);
        assertEq(_left(), _written() - 2, "both words are gone");
        (uint256 n, uint256 standing, uint256 carried) = _standing();
        assertEq(n, 1);
        assertEq(standing, 20, "the pages gave what one call gives");
        assertEq(carried, 20);

        // Stated again it is the standing outcome, and is refused as before.
        _refused(RouteDeposits.NotBetter.selector);
        rd.stateOutcome(id, 1, 0, 0, ps);
        // A walk that has not ended is kept.
        rd.stateOutcome(id, 2, 1, 0, _slice(0, 3));
        (loads, next) = rd.walks(id, 2);
        assertEq(loads, 15);
        assertEq(next, 3);
        // Ended, it carries no more than the standing outcome, so the call fails and its walk stays.
        _refused(RouteDeposits.NotBetter.selector);
        rd.stateOutcome(id, 2, 1, 3, _slice(3, 4));
        (, next) = rd.walks(id, 2);
        assertEq(next, 3);
    }

    // ── A pledge without a place, claimed ─────────────────────────

    function test_claimed_pledges_share_one_word_and_none_is_paid_twice() public {
        _two();
        for (uint256 i; i < 3; ++i) {
            _pledge(_new(), 2, 3);
        }
        vm.warp(OUTCOME); // no outcome was stated: no pledge has a place
        _watch();
        for (uint256 i; i < 3; ++i) {
            uint256 had = _bal(ps[i].shipper);
            rd.claimPledge(id, i, ps[i]);
            _note();
            assertEq(_bal(ps[i].shipper), had + 2 * 330);
            assertEq(rd.flags(id, 16 * i), 0, "no word of its own");
        }
        assertEq(_written(), 1, "one word for the three");
        assertEq(uint256(vm.load(address(rd), slots[0])), 7, "one bit each");
        assertEq(_bal(address(rd)), 0);
        for (uint256 i; i < 3; ++i) {
            _refused(RouteDeposits.NothingToClaim.selector);
            rd.claimPledge(id, i, ps[i]);
        }
    }

    function test_pledge_256_is_marked_in_the_next_word() public {
        _two();
        for (uint256 i; i < 258; ++i) {
            _pledge(s1, 1, 1);
        }
        vm.warp(OUTCOME);
        _watch();
        rd.claimPledge(id, 255, ps[255]);
        _note();
        rd.claimPledge(id, 256, ps[256]);
        _note();
        rd.claimPledge(id, 0, ps[0]);
        _note();
        assertEq(_written(), 2);
        assertEq(_bal(address(rd)), 255 * 110);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 255, ps[255]);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 256, ps[256]);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 0, ps[0]);
        // The pledges beside them are not marked.
        rd.claimPledge(id, 1, ps[1]);
        rd.claimPledge(id, 254, ps[254]);
        rd.claimPledge(id, 257, ps[257]);
        assertEq(_bal(address(rd)), 252 * 110);
    }

    /// With an outcome: the pledge that is placed is never claimed, the one that is not is claimed once.
    function test_a_placed_pledge_is_not_claimed_and_the_one_beside_it_once() public {
        _two();
        _pledge(s1, 20, 1);
        _pledge(_who("s2"), 20, 1); // no room left for it
        _truck(h1, 0, 1);
        vm.warp(CLOSE);
        _state(1);
        vm.warp(OUTCOME);
        _place();
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 0, ps[0]);
        uint256 had = _bal(ps[1].shipper);
        rd.claimPledge(id, 1, ps[1]);
        assertEq(_bal(ps[1].shipper), had + 20 * 110);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 1, ps[1]);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 0, ps[0]);
    }

    // ── The sum of the legs' tops ─────────────────────────────────

    function test_a_route_is_created_in_three_words_and_one_a_leg() public {
        _watch();
        _two();
        _note();
        assertEq(_written(), 3 + 2);
        assertEq(rd.route(id).tops, 110 + 220);
    }

    /// The largest prices and the largest truck on 8 legs: the deposit is counted in a full word.
    function test_a_truck_deposit_at_the_largest_prices() public {
        for (uint256 l; l < 8; ++l) {
            _plainLeg(type(uint32).max, type(uint112).max, type(uint112).max);
        }
        _create();
        uint256 tops = 16 * uint256(type(uint112).max);
        assertEq(rd.route(id).tops, tops);
        uint256 deposit = uint256(type(uint32).max) * tops;
        token.mint(h1, deposit);
        uint256 had = _bal(h1);
        _truck(h1, 7, 1);
        assertEq(_bal(address(rd)), deposit);
        vm.warp(OUTCOME);
        rd.claimTruck(id, 7, 0);
        assertEq(_bal(h1), had);
    }

    // ── A truck's record ──────────────────────────────────────────

    function _truckIs(uint256 l, uint256 j, address haulier, bool claimed) internal view {
        (address a, uint32 least, bool c) = rd.trucks(id, l, j);
        assertEq(a, haulier);
        assertEq(c, claimed);
        if (haulier == address(0)) assertEq(least, 0);
    }

    function test_a_truck_with_no_outcome_leaves_nothing() public {
        _two();
        _truck(h1, 0, 1);
        vm.warp(OUTCOME);
        _truckIs(0, 0, h1, false);
        uint256 had = _bal(h1);
        rd.claimTruck(id, 0, 0);
        assertEq(_bal(h1), had + 24 * 330);
        _truckIs(0, 0, address(0), false);
        assertEq(vm.load(address(rd), _truckSlot(0, 0)), bytes32(0));
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);
        assertEq(_bal(address(rd)), 0);
    }

    /// `trucks` is the third of the contract's mappings.
    function _truckSlot(uint256 l, uint256 j) internal view returns (bytes32) {
        return keccak256(abi.encode(j, keccak256(abi.encode(l, keccak256(abi.encode(id, uint256(2)))))));
    }

    /// Claimed before the orders are made, a truck that runs keeps its record, marked: `place` still reads its haulier.
    /// Claimed after, its record goes. Either way it is claimed once.
    function test_a_truck_that_runs_keeps_its_record_until_the_orders_are_made() public {
        _simple();
        assertEq(uint256(vm.load(address(rd), _truckSlot(0, 0))) & type(uint160).max, uint160(h1), "the slot read");
        uint256 had = _bal(h1);
        rd.claimTruck(id, 0, 0);
        assertEq(_bal(h1), had + 14 * 330, "the units it does not carry");
        _truckIs(0, 0, h1, true);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);

        _place();
        assertEq(ord[0][0].seller, h1, "the order names its haulier");
        assertEq(ord[0][1].seller, h2);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);

        rd.claimTruck(id, 1, 0);
        _truckIs(1, 0, address(0), false);
        assertEq(vm.load(address(rd), _truckSlot(1, 0)), bytes32(0));
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 1, 0);

        _signAll(0);
        assertTrue(_commit(0));
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(rd)), 0, "tokens in, tokens out");
    }

    /// Two trucks on a leg where one runs. The first asks a full load and does not run: its record goes at its claim,
    /// before the orders are made. The second takes the load: its record stays for `place`.
    function test_a_spare_truck_goes_at_once_and_the_taker_stays() public {
        _two();
        _pledge(s1, 10, 1);
        _truck(h1, 0, 24);
        _truck(h2, 0, 1);
        vm.warp(CLOSE);
        _state(1);
        assertEq(_standingTakers(), 1);
        vm.warp(OUTCOME);
        uint256 had = _bal(h1);
        rd.claimTruck(id, 0, 0);
        assertEq(_bal(h1), had + 24 * 330, "all of it");
        _truckIs(0, 0, address(0), false);
        rd.claimTruck(id, 0, 1);
        _truckIs(0, 1, h2, true);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 1);

        _place();
        assertEq(ord[0][0].seller, h2);
        _signAll(0);
        assertTrue(_commit(0));
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(rd)), 0, "tokens in, tokens out");
    }
}
