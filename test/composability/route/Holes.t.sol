// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./SidesBase.sol";

/// The two holes of the first prototype, A and B, tried again, and the takers of the last load.
contract HolesTest is SidesBase {
    // ── One owner of several parties ──────────────────────────────

    /// Finding A of the first prototype, on one leg. The attacker's 24 units lie 23 on h1's truck and 1 on its own: these are
    /// two processes now, and leaving the one leaves the other as it is.
    function test_A_one_leg_the_other_truck_keeps_its_freight() public {
        address evilShipper = _who("evil shipper");
        address evilHaulier = _who("evil haulier");
        _truck(h1, 0, 24);
        _truck(evilHaulier, 0, 1);
        _pledge(s1, 1, 1);
        _pledge(evilShipper, 24, 1);
        _toOrders(_n(2, 0));
        assertEq(ord[16][0].payment, 23 * p0);
        assertEq(ord[17][0].payment, p0);
        for (uint256 x; x < 2; ++x) {
            _signAll(16 * x);
            assertTrue(_commit(16 * x));
        }
        _signShipper(17); // and not its truck
        _end();
        _resolve(0);
        _resolve(16);
        assertEq(_change(h1), int256(24 * p0), "a full truck, as it asked");
    }

    /// The same on two legs: it costs its owner the full payment of the other haulier (`RouteWhole.breaking_costs`).
    function test_A_two_legs_costs_the_other_hauliers_payment() public {
        address evilHaulier = _who("evil haulier");
        _pledge(s1, 10, 3); // s1 is the attacker's too
        _truck(h1, 0, 1);
        _truck(evilHaulier, 1, 1);
        _toOrders(_n(1, 1));
        _signShipper(0);
        _signHaulier(0, 0);
        _end();
        assertEq(_change(s1) + _change(evilHaulier), -int256(10 * p0));
        assertEq(_change(h1), int256(10 * p0));
    }

    /// The same owner puts its own first order into the Core in the last second there is, so that it is no longer missing
    /// and the second can no longer be committed. It was not ready, so it still pays the haulier that was.
    function test_own_order_put_into_the_core_in_the_last_second_still_pays() public {
        address evilHaulier = _who("evil haulier");
        _pledge(s1, 10, 3);
        _truck(evilHaulier, 0, 1);
        _truck(h2, 1, 1);
        _toOrders(_n(1, 1));
        _signShipper(0);
        _signHaulier(0, 1);
        vm.warp(COMMIT);
        _commitInCore(0, 0);
        _resolve(0);
        CommitmentTypes.Commitment[] memory cs = _orders(0);
        vm.expectRevert(RouteDeposits.WrongTime.selector);
        rd.claimOrder(id, 0, 0, cs, true); // not before it is known what it owes
        _end();
        assertEq(_change(h2), int256(10 * p1), "made whole");
        assertEq(_change(s1) + _change(evilHaulier), -int256(10 * p1));
    }

    /// With time left, the others need nothing more from a haulier whose order is in the Core, though it handed in nothing.
    function test_the_rest_is_committed_without_a_haulier_whose_order_is_in_the_core() public {
        _simple();
        _signShipper(0);
        _signHaulier(0, 1);
        _commitInCore(0, 0);
        assertTrue(_commit(0));
        _end();
        _resolve(0);
        assertEq(_change(h1), int256(10 * p0));
        assertEq(_change(h2), int256(10 * p1));
    }

    /// Two of three hauliers missing, and one payment that does not divide by two: the first missing one pays the rest.
    function test_remainder_of_the_shares() public {
        route.nonce = 7;
        _plainLeg(24, 57, 0);
        _create();
        address h3 = _who("h3");
        _pledge(s1, 1, 7); // prices 100, 200 and 57
        _truck(h1, 0, 1);
        _truck(h2, 1, 1);
        _truck(h3, 2, 1);
        _toOrders(1 | 1 << 32 | 1 << 64);
        _signShipper(0);
        _signHaulier(0, 2);
        _end();
        assertEq(_change(h3), 57);
        assertEq(_change(h1), -int256(100 + 28 + 1));
        assertEq(_change(h2), -int256(200 + 28));
        assertEq(_change(s1), 300);
    }

    // ── The last load ─────────────────────────────────────────────

    /// Finding B of the first prototype: a first truck asking a full load no longer closes the leg.
    function test_B_a_first_truck_asking_a_full_load_stops_nobody() public {
        address evil = _who("evil");
        _truck(evil, 0, 24);
        _truck(h1, 0, 1);
        _pledge(s1, 20, 1);
        vm.warp(CLOSE);
        vm.expectRevert(_doesNotWork(0));
        rd.stateOutcome(id, _n(1, 0), 0, 0, ps); // the first truck does not accept 20
        _state(_n(1, 0));
        assertEq(_standingTakers(), 1);
        vm.warp(OUTCOME);
        _place();
        assertEq(ord[0][0].seller, h1);
        _signAll(0);
        assertTrue(_commit(0));
        _end();
        assertEq(_change(evil), 0);
    }

    function test_takers_stated_wrongly() public {
        _truck(h2, 0, 24);
        _truck(h2, 0, 21);
        _truck(h1, 0, 20); // the first that accepts 20
        _truck(h1, 0, 1);
        _pledge(s1, 20, 1);
        vm.warp(CLOSE);
        vm.expectRevert(RouteDeposits.NotPossible.selector);
        rd.stateOutcome(id, 1, 4, 0, ps); // no such truck
        vm.expectRevert(RouteDeposits.NotPossible.selector);
        rd.stateOutcome(id, 1, _n(2, 1), 0, ps); // a taker on a leg that does not run
        vm.expectRevert(RouteDeposits.NotPossible.selector);
        rd.stateOutcome(id, 1, 2 | 1 << 64, 0, ps); // on a leg that is not there
        rd.stateOutcome(id, 1, 3, 0, ps); // accepts, but is not the first: stands for now
        RouteDeposits.Pledge[] memory none = new RouteDeposits.Pledge[](0);
        vm.expectRevert(_doesNotWork(0));
        rd.stateOutcome(id, 1, 1, 0, none); // earlier, does not accept
        rd.stateOutcome(id, 1, 2, 0, none); // the first that accepts, named without the pledges
        for (uint256 t = 2; t < 4; ++t) {
            vm.expectRevert(RouteDeposits.NotBetter.selector);
            rd.stateOutcome(id, 1, t, 0, none); // the same, and a later one
        }
        assertEq(_standingTakers(), 2);
        // Before place n-1: that truck runs full already.
        delete ps;
        _claimAll();
    }

    /// Earlier on one leg and later on the other is not better.
    function test_takers_on_two_legs_are_not_traded() public {
        for (uint256 l; l < 2; ++l) {
            _truck(h1, l, 1);
            _truck(h2, l, 1);
        }
        _pledge(s1, 10, 3);
        vm.warp(CLOSE);
        rd.stateOutcome(id, _n(1, 1), _n(1, 0), 0, ps);
        vm.expectRevert(RouteDeposits.NotBetter.selector);
        rd.stateOutcome(id, _n(1, 1), _n(0, 1), 0, ps);
        rd.stateOutcome(id, _n(1, 1), 0, 0, ps);
        assertEq(_standingTakers(), 0);
    }

    function test_taker_before_the_last_place_is_refused() public {
        _truck(h1, 0, 1);
        _truck(h2, 0, 1);
        _pledge(s1, 24, 1);
        _pledge(s1, 4, 1);
        vm.warp(CLOSE);
        vm.expectRevert(RouteDeposits.NotPossible.selector);
        rd.stateOutcome(id, 2, 0, 0, ps);
        _state(2);
        vm.warp(OUTCOME);
        _place();
        assertEq(ord[16][0].seller, h2);
        _end();
    }

    /// A better outcome kept back until the last second, with a later truck as its taker: nobody has time to name the first.
    /// Whoever states the outcome earlier prevents it; an earlier taker once named cannot be replaced by a later one.
    function test_DUTY_a_late_taker_stated_in_the_last_second_stands() public {
        address evil = _who("evil");
        _truck(h1, 0, 1);
        _truck(evil, 0, 1);
        _pledge(s1, 20, 1);
        vm.warp(OUTCOME - 1);
        uint256 snap = vm.snapshotState();
        rd.stateOutcome(id, 1, 1, 0, ps);
        vm.warp(OUTCOME);
        _place();
        assertEq(ord[0][0].seller, evil);
        vm.revertToState(snap);
        _state(1); // stated by h1 before
        vm.expectRevert(RouteDeposits.NotBetter.selector);
        rd.stateOutcome(id, 1, 1, 0, ps);
    }

    /// Many trucks that accept nothing in front: no one walks them on the chain, and the cost of the outcome does not grow.
    function test_spam_trucks_cost_the_others_nothing() public {
        address evil = _who("evil");
        for (uint256 x; x < 300; ++x) {
            _truck(evil, 0, 24);
        }
        _truck(h1, 0, 1);
        _pledge(s1, 20, 1);
        vm.warp(CLOSE);
        uint256 g = gasleft();
        rd.stateOutcome(id, 1, 300, 0, ps);
        g -= gasleft();
        assertLt(g, 150_000);
        vm.warp(OUTCOME);
        _place();
        assertEq(ord[0][0].seller, h1);
        _end();
    }
}
