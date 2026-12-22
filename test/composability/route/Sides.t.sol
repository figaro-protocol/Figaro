// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./SidesBase.sol";

/// Who is paid what when a side is not ready, and every way tried to escape paying, to take the other side's
/// deposit, or to stop a close. `test_KNOWN_...` and `test_DUTY_...` show what a party has to look after itself.
contract SidesTest is SidesBase {
    // ── One not ready, neither ready ──────────────────────────────

    function test_shipper_not_ready_pays_each_ready_haulier() public {
        _simple();
        _signHaulier(0, 0);
        _signHaulier(0, 1);
        _end();
        assertEq(_change(h1), int256(10 * p0));
        assertEq(_change(h2), int256(10 * p1));
        assertEq(_change(s1), -int256(10 * (p0 + p1)));
    }

    function test_haulier_not_ready_pays_the_shipper_and_the_other_haulier() public {
        _simple();
        _signShipper(0);
        _signHaulier(0, 0);
        vm.warp(SIGN);
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(0);
        vm.expectRevert(RouteDeposits.NotAllReady.selector);
        rd.commitProcess(id, 0, cs, b, h);
        _end();
        assertEq(_change(s1), int256(10 * p1));
        assertEq(_change(h2), -int256(10 * (p0 + p1)));
        assertEq(_change(h1), int256(10 * p0));
        assertEq(_orderStatus(0, 0), 0);
    }

    function test_neither_ready_takes_its_own_back() public {
        _simple();
        _end();
        assertEq(_change(s1), 0);
        assertEq(_change(h1), 0);
        assertEq(_change(h2), 0);
    }

    function test_not_signing_never_pays_more_than_signing() public {
        // The four cases of a side's readiness against the other's, one leg.
        for (uint256 x; x < 4; ++x) {
            uint256 snap = vm.snapshotState();
            _pledge(s1, 10, 1);
            _truck(h1, 0, 1);
            _toOrders(_n(1, 0));
            (bool s, bool h) = (x & 1 == 1, x & 2 == 2);
            if (s) _signShipper(0);
            if (h) _signHaulier(0, 0);
            vm.warp(COMMIT + 1); // nobody commits, even with both ready
            _claimAll();
            int256 pay = int256(10 * p0);
            assertEq(_change(s1), s == h ? int256(0) : s ? pay : -pay);
            assertEq(_change(h1), s == h ? int256(0) : h ? pay : -pay);
            assertEq(_bal(address(rd)), 0);
            vm.revertToState(snap);
            delete ps;
            delete datas;
            delete procs;
            count[0] = 0;
        }
    }

    // ── Approval to the Core ──────────────────────────────────────

    function test_approval_withdrawn_before_the_commit_costs_the_payment() public {
        _simple();
        _signAll(0);
        vm.warp(SIGN);
        vm.prank(h2);
        token.approve(address(core), 0);
        assertFalse(_commit(0));
        assertEq(_orderStatus(0, 0), 0, "the first order is undone with the second");
        // Approving again after the end of signing does not help.
        vm.prank(h2);
        token.approve(address(core), type(uint256).max);
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(0);
        vm.expectRevert(RouteDeposits.NotAllReady.selector);
        rd.commitProcess(id, 0, cs, b, h);
        _end();
        assertEq(_change(s1), int256(10 * p1));
        assertEq(_change(h2), -int256(10 * (p0 + p1)));
        assertEq(_change(h1), int256(10 * p0));
    }

    function test_shipper_withdraws_its_approval() public {
        _simple();
        _signAll(0);
        vm.prank(s1);
        token.approve(address(core), 2 * 10 * p0); // enough for the first order only
        assertFalse(_commit(0));
        _end();
        assertEq(_change(s1), -int256(10 * (p0 + p1)));
        assertEq(_change(h1), int256(10 * p0));
        assertEq(_change(h2), int256(10 * p1));
    }

    function test_approval_can_be_mended_until_signing_ends() public {
        _simple();
        _signAll(0);
        vm.prank(h2);
        token.approve(address(core), 0);
        assertFalse(_commit(0));
        vm.prank(h2);
        token.approve(address(core), type(uint256).max);
        uint256 had = _bal(h2);
        _signHaulier(0, 1);
        assertEq(_bal(h2), had, "its tokens were already in");
        assertTrue(_commit(0));
        _end();
    }

    function test_both_withdraw_and_neither_pays() public {
        _pledge(s1, 10, 1);
        _truck(h1, 0, 1);
        _toOrders(_n(1, 0));
        _signAll(0);
        vm.prank(s1);
        token.approve(address(core), 0);
        vm.prank(h1);
        token.approve(address(core), 0);
        assertFalse(_commit(0));
        _end();
        assertEq(_change(s1), 0);
        assertEq(_change(h1), 0);
    }

    /// One haulier on both legs whose approval covers each order alone but not the two together.
    function test_approval_short_for_two_orders_of_one_haulier() public {
        _pledge(s1, 10, 3);
        _truck(h1, 0, 1);
        _truck(h1, 1, 1);
        _toOrders(_n(1, 1));
        _signAll(0);
        vm.prank(h1);
        token.approve(address(core), 2 * 10 * (p0 + p1));
        assertFalse(_commit(0));
        _end();
        assertEq(_change(h1), -int256(10 * p1), "found on its second order");
        assertEq(_change(s1), int256(10 * p1));
    }

    function test_same_account_ships_and_hauls() public {
        _pledge(h1, 10, 1);
        _truck(h1, 0, 1);
        _toOrders(_n(1, 0));
        _signAll(0);
        vm.prank(h1);
        token.approve(address(core), 2 * 10 * p0); // half of the two bonds
        assertFalse(_commit(0));
        vm.prank(h1);
        token.approve(address(core), 4 * 10 * p0);
        _signShipper(0);
        assertTrue(_commit(0));
        _end();
    }

    // ── Escapes at the last moment ────────────────────────────────

    /// Handing in on the last second leaves the others a whole window to commit.
    function test_last_second_hand_in_is_no_escape() public {
        _simple();
        _signShipper(0);
        _signHaulier(0, 0);
        vm.warp(SIGN - 1);
        _signHaulier(0, 1);
        vm.warp(COMMIT);
        assertTrue(_commit(0));
        _end();
    }

    function test_nothing_is_taken_in_after_signing_ends() public {
        _simple();
        vm.warp(SIGN);
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b,) = _process(0);
        vm.expectRevert(RouteDeposits.WrongTime.selector);
        rd.handInShipper(id, 0, cs, b);
    }

    function test_all_ready_and_never_committed_gives_all_back() public {
        _simple();
        _signAll(0);
        vm.warp(COMMIT + 1);
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(0);
        vm.expectRevert(RouteDeposits.WrongTime.selector);
        rd.commitProcess(id, 0, cs, b, h);
        _end();
        assertEq(_change(s1), 0);
        assertEq(_change(h1), 0);
        assertEq(_change(h2), 0);
    }

    // ── Orders committed in the Core by someone else ──────────────

    function test_committed_directly_by_a_stranger() public {
        _simple();
        _signAll(0);
        _commitInCore(0, 0);
        _commitInCore(0, 1);
        _claim(0, 0, true); // at once
        _end();
        _resolve(0);
        assertEq(_change(s1), -int256(10 * (p0 + p1)));
        assertEq(_change(h1), int256(10 * p0));
        assertEq(_change(h2), int256(10 * p1));
    }

    function test_first_order_committed_directly_does_not_stop_the_rest() public {
        _simple();
        _signAll(0);
        _commitInCore(0, 0);
        assertTrue(_commit(0));
        assertEq(_orderStatus(0, 1), 1);
        _end();
        _resolve(0);
        assertEq(_change(h2), int256(10 * p1));
    }

    /// A signature handed in is public. With tokens and approval in the wallets, anyone can commit the first leg in
    /// the Core although the second leg's haulier never signed. The order counts as committed, so the missing haulier
    /// does not pay the first one for it, and does pay the shipper for the leg that is missing.
    function test_KNOWN_first_leg_committed_without_the_second() public {
        _simple();
        _signShipper(0);
        _signHaulier(0, 0);
        vm.warp(SIGN);
        _commitInCore(0, 0);
        _end();
        assertEq(_orderStatus(0, 0), 1);
        assertEq(_orderStatus(0, 1), 0);
        assertEq(_change(h2), -int256(10 * p1), "nothing for an order in the Core");
        assertEq(_change(h1), -int256(2 * 10 * p0), "its bond, and no payment beside it");
        _resolve(0);
        // The shipper pays for the first leg and is paid for the missing one.
        assertEq(_change(s1), int256(10 * p1) - int256(10 * p0));
        assertEq(_change(h1), int256(10 * p0));
    }

    /// The shipper's way out of it: withdraw the approval once a haulier is known to be missing. It costs nothing.
    function test_shipper_can_prevent_it_by_withdrawing_its_approval() public {
        _simple();
        _signShipper(0);
        _signHaulier(0, 0);
        vm.warp(SIGN);
        vm.prank(s1);
        token.approve(address(core), 0);
        CommitmentTypes.Commitment memory c = ord[0][0];
        (bytes memory b, bytes memory h) = (_sig(s1, c), _sig(h1, c));
        vm.expectRevert();
        core.commit(c, b, h);
        _end();
        assertEq(_change(s1), int256(10 * p1), "still paid for the missing leg");
        assertEq(_change(h1), int256(10 * p0));
    }

    /// The shipper commits the first order itself and resolves at once, so that the second can never be committed.
    function test_shipper_resolves_early_to_escape_and_pays() public {
        _simple();
        _signAll(0);
        _commitInCore(0, 0);
        CommitmentTypes.Commitment[] memory one = new CommitmentTypes.Commitment[](1);
        one[0] = ord[0][0];
        bytes32 processId = _processId(0);
        vm.prank(s1);
        core.resolveProcess(processId, one);
        assertFalse(_commit(0));
        _end();
        assertEq(_change(h2), int256(10 * p1), "paid as if the shipper had not signed");
        assertEq(_change(s1), -int256(10 * (p0 + p1)));
    }

    /// Or adds an order of its own to the process, so that the running total no longer fits.
    function test_shipper_adds_a_foreign_order_to_escape_and_pays() public {
        _simple();
        _signAll(0);
        _commitInCore(0, 0);
        address friend = _who("friend");
        CommitmentTypes.Commitment memory x = ord[0][1];
        (x.seller, x.payment, x.runningTotal) = (friend, 1, ord[0][0].runningTotal + 1);
        core.commit(x, _sig(s1, x), _sig(friend, x));
        assertFalse(_commit(0));
        _end();
        assertEq(_change(h2), int256(10 * p1));
    }

    /// Nobody makes the orders until the shipper does, in the last second, and signs in the same moment. The haulier could have
    /// made them itself at any time from the end of the outcomes; one that waited pays.
    function test_DUTY_orders_made_in_the_last_second_cost_a_haulier_that_waited() public {
        _pledge(s1, 10, 1);
        _truck(h1, 0, 1);
        vm.warp(CLOSE);
        _state(_n(1, 0));
        vm.warp(SIGN - 1);
        _place();
        p0 = rd.priceOf(id, 0);
        _signShipper(0);
        _end();
        assertEq(_change(s1), int256(10 * p0));
        assertEq(_change(h1), -int256(10 * p0));
    }

    // ── Outcomes ──────────────────────────────────────────────────

    function test_griefing_outcomes() public {
        _pledge(s1, 10, 3);
        _pledge(s1, 10, 1);
        _pledge(s1, 10, 1);
        _truck(h1, 0, 5);
        _truck(h1, 0, 6);
        _truck(h2, 1, 20);
        _refuse(_why(RouteDeposits.WrongTime.selector), _n(1, 0));
        vm.warp(CLOSE);
        _refuse(_doesNotWork(1), _n(1, 1)); // the second leg has 10 of the 20 asked for
        _refuse(_why(RouteDeposits.NotPossible.selector), _n(3, 0)); // more trucks than there are
        _refuse(_why(RouteDeposits.NotPossible.selector), 1 << 64); // a leg that is not there
        _refuse(_why(RouteDeposits.NotBetter.selector), 0);
        // Pledges changed, reordered or left out.
        RouteDeposits.Pledge[] memory x = ps;
        x[1].q = 9;
        vm.expectRevert(RouteDeposits.WrongEntries.selector);
        rd.stateOutcome(id, _n(1, 0), 0, 0, x);
        (x[0], x[1]) = (ps[1], ps[0]);
        vm.expectRevert(RouteDeposits.WrongEntries.selector);
        rd.stateOutcome(id, _n(1, 0), 0, 0, x);
        x = new RouteDeposits.Pledge[](0);
        rd.stateOutcome(id, _n(1, 0), 0, 0, x); // nothing passed, nothing stands
        (uint256 n,,) = _standing();
        assertEq(n, 0);
        // A leg with 1 truck: the first pledge needs both legs and is nowhere, 20 units stand.
        _refuse(_doesNotWork(0), _n(2, 0));
        _state(_n(1, 0));
        (, uint256 loads, uint256 carried) = _standing();
        assertEq(loads, _n(20, 0));
        assertEq(carried, 20);
        _refuse(_why(RouteDeposits.NotBetter.selector), _n(1, 0));
        vm.warp(OUTCOME);
        _refuse(_why(RouteDeposits.WrongTime.selector), _n(1, 0));
        _place();
        _end();
    }

    /// In several calls, with a stranger moving the work on in between.
    function test_outcome_and_orders_in_pages() public {
        for (uint256 x; x < 6; ++x) {
            _pledge(s1, 4, 3);
        }
        _truck(h1, 0, 1);
        _truck(h2, 1, 1);
        vm.warp(CLOSE);
        rd.stateOutcome(id, _n(1, 1), 0, 0, _slice(0, 3));
        (, uint256 loads, uint256 carried) = _standing();
        assertEq(carried, 0, "half an outcome does not stand");
        vm.prank(_who("stranger"));
        rd.stateOutcome(id, _n(1, 1), 0, 3, _slice(3, 4));
        rd.stateOutcome(id, _n(1, 1), 0, 3, _slice(3, 6)); // passes one that is done
        (, loads, carried) = _standing();
        assertEq(loads, _n(24, 24));
        vm.warp(OUTCOME);
        vm.recordLogs();
        bytes32[][] memory d = new bytes32[][](2);
        (d[0], d[1]) = (datas[0], datas[1]);
        rd.place(id, route, 0, _slice(0, 2), d);
        vm.expectRevert(RouteDeposits.WrongTime.selector);
        rd.claimPledge(id, 3, ps[3]); // not known yet
        vm.expectRevert(RouteDeposits.WrongEntries.selector);
        rd.place(id, route, 3, _slice(3, 5), d); // leaves a gap
        rd.place(id, route, 0, ps, datas);
        _readOrders();
        for (uint256 i; i < 6; ++i) {
            assertEq(count[16 * i], 2);
            _signAll(16 * i);
            assertTrue(_commit(16 * i));
        }
        _end();
    }

    function _slice(uint256 from, uint256 to) internal view returns (RouteDeposits.Pledge[] memory x) {
        x = new RouteDeposits.Pledge[](to - from);
        for (uint256 y; y < x.length; ++y) {
            x[y] = ps[from + y];
        }
    }

    function test_no_outcome_gives_all_back() public {
        _pledge(s1, 10, 3);
        _truck(h1, 0, 24);
        vm.warp(OUTCOME);
        _claimAll(); // no need to wait or to place
        assertEq(_bal(address(rd)), 0);
        assertEq(_change(s1), 0);
        assertEq(_change(h1), 0);
    }

    // ── A stranger, and wrong calls ───────────────────────────────

    function test_stranger_calls_everything() public {
        address z = _who("stranger");
        _simple();
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(0);
        vm.startPrank(z);
        // Its own signature under another's order.
        bytes[] memory bad = new bytes[](2);
        (bad[0], bad[1]) = (_sigOf(z, cs[0]), _sigOf(z, cs[1]));
        vm.expectRevert(RouteDeposits.WrongSignature.selector);
        rd.handInShipper(id, 0, cs, bad);
        // An order that is not the route's.
        cs[0].payment += 1;
        vm.expectRevert(RouteDeposits.WrongOrder.selector);
        rd.handInShipper(id, 0, cs, b);
        cs[0].payment -= 1;
        vm.expectRevert(RouteDeposits.NotAllReady.selector);
        rd.commitProcess(id, 0, cs, b, h);
        vm.expectRevert(RouteDeposits.NotPossible.selector);
        rd.commitAll(id, 0, cs, b, h);
        vm.expectRevert(RouteDeposits.WrongTime.selector);
        rd.claimOrder(id, 0, 0, cs, false);
        vm.expectRevert(RouteDeposits.WrongOrder.selector);
        rd.claimOrder(id, 0, 2, cs, false);
        vm.expectRevert(RouteDeposits.WrongOrder.selector);
        rd.claimOrder(id, 0, 0, new CommitmentTypes.Commitment[](2), false);
        vm.expectRevert(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 0, ps[0]);
        vm.expectRevert(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 7);
        vm.expectRevert(RouteDeposits.WrongTime.selector);
        rd.pledge(id, 1, 1, _dataFor(1));
        vm.expectRevert(RouteDeposits.WrongTime.selector);
        rd.depositTruck(id, 0, 1);
        vm.expectRevert(RouteDeposits.BadRoute.selector);
        rd.createRoute(route);
        // A signature the party gave it: it may hand that in, with its own tokens, and gains nothing.
        rd.handInShipper(id, 0, cs, b);
        vm.expectRevert(RouteDeposits.AlreadyDone.selector);
        rd.handInShipper(id, 0, cs, b);
        // The part of the truck no order uses goes to the haulier.
        uint256 had = _bal(h1);
        rd.claimTruck(id, 0, 0);
        assertEq(_bal(h1) - had, 14 * 330);
        vm.expectRevert(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);
        vm.stopPrank();
        _end();
        assertLt(_bal(z), PURSE);
    }

    function _sigOf(address who, CommitmentTypes.Commitment memory c) internal view returns (bytes memory) {
        return _sig(who, c);
    }

    function test_wrong_entries_are_refused() public {
        bytes32[] memory d = _dataFor(1);
        vm.startPrank(s1);
        vm.expectRevert(RouteDeposits.BadEntry.selector);
        rd.pledge(id, 0, 1, d); // no units
        vm.expectRevert(RouteDeposits.BadEntry.selector);
        rd.pledge(id, 25, 1, d); // more than a truck
        vm.expectRevert(RouteDeposits.BadEntry.selector);
        rd.pledge(id, 1, 0, d); // no leg
        vm.expectRevert(RouteDeposits.BadEntry.selector);
        rd.pledge(id, 1, 4, d); // a leg that is not there
        vm.expectRevert(RouteDeposits.BadEntry.selector);
        rd.pledge(id, 1, 3, d); // data for one leg of two: would stop `place` for everyone
        vm.expectRevert(RouteDeposits.BadEntry.selector);
        rd.depositTruck(id, 0, 0);
        vm.expectRevert(RouteDeposits.BadEntry.selector);
        rd.depositTruck(id, 0, 25);
        vm.stopPrank();
    }

    function test_nothing_is_paid_twice() public {
        _simple();
        _signShipper(0);
        vm.warp(COMMIT + 1);
        _claim(0, 0, false);
        CommitmentTypes.Commitment[] memory cs = _orders(0);
        vm.expectRevert(RouteDeposits.NothingToClaim.selector);
        rd.claimOrder(id, 0, 0, cs, false);
        _end();
    }

    /// Bad signatures passed to the commit fail the call and mark nobody.
    function test_bad_signatures_in_the_commit_mark_nobody() public {
        _simple();
        _signAll(0);
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(0);
        vm.expectRevert(FigaroCore.InvalidBuyerSignature.selector);
        rd.commitProcess(id, 0, cs, h, h);
        // Too little gas for the inner call marks nobody either.
        for (uint256 g = 60_000; g < 900_000; g += 20_000) {
            try rd.commitProcess{gas: g}(id, 0, cs, b, h) returns (bool done) {
                assertTrue(done, "a caller that is short of gas marked a side not ready");
                break;
            } catch {}
        }
        _end();
        assertEq(_orderStatus(0, 1), 1);
    }

    /// Property 9: no holder of a Core role. The contract has no signature, bonds nothing and cannot resolve.
    function test_holds_no_core_bond_and_never_resolves() public {
        _simple();
        _signAll(0);
        assertTrue(_commit(0));
        uint256 inCore = _bal(address(core));
        assertEq(inCore, 2 * (10 * (p0 + p1)) + 2 * 10 * p0 + 2 * 10 * (p0 + p1));
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(core)), inCore, "claims move nothing in the Core");
        assertEq(_bal(address(rd)), 0, "and nothing here waits for the resolution");
        CommitmentTypes.Commitment[] memory cs = new CommitmentTypes.Commitment[](2);
        (cs[0], cs[1]) = (ord[0][0], ord[0][1]);
        bytes32 processId = _processId(0);
        vm.prank(address(rd));
        vm.expectRevert(FigaroCore.NotProcessBuyer.selector);
        core.resolveProcess(processId, cs);
    }

    /// Two routes in one token do not touch each other's deposits.
    function test_two_routes_in_one_contract() public {
        _pledge(s1, 10, 3);
        bytes32 first = id;
        RouteDeposits.Pledge memory p = ps[0];
        route.nonce = 1;
        _create();
        assertTrue(id != first);
        _pledge(s1, 5, 3);
        vm.warp(OUTCOME);
        vm.expectRevert(RouteDeposits.WrongEntries.selector);
        rd.claimPledge(id, 0, p);
        rd.claimPledge(first, 0, p);
        assertEq(_bal(address(rd)), 5 * 330);
    }

    /// The names go into the line item's JSON.
    function test_route_with_a_name_that_breaks_the_line_item_is_refused() public {
        route.nonce = 1;
        route.legs[0].name = 'x","quantity":1,"y":"';
        vm.expectRevert(RouteDeposits.BadRoute.selector);
        this.create();
    }

    function create() external {
        rd.createRoute(route);
    }

    /// An order reaches the Core from the two wallets, a stranger has the shipper's deposit for it paid back, and only
    /// then the shipper hands in. Nothing is pulled for that order: no claim could give it back.
    function test_hand_in_after_an_order_went_to_the_core_and_was_claimed() public {
        _simple();
        _commitInCore(0, 0);
        _claim(0, 0, false);
        _signShipper(0);
        _signHaulier(0, 1);
        assertTrue(_commit(0));
        _end();
    }

    /// The same without the early claim: the hand-in pulls for every order, and the claim gives the first one's back.
    function test_hand_in_after_an_order_went_to_the_core_unclaimed() public {
        _simple();
        _commitInCore(0, 0);
        _signShipper(0);
        _signHaulier(0, 1);
        assertTrue(_commit(0));
        _end();
    }

    /// The same with the claim after the hand-in: it pays what was handed in for that order, at once.
    function test_claim_after_the_hand_in_of_an_order_that_went_to_the_core() public {
        _simple();
        _commitInCore(0, 0);
        _signShipper(0);
        uint256 had = _bal(s1);
        _claim(0, 0, false);
        assertEq(_bal(s1) - had, 2 * ord[0][0].payment);
        _signHaulier(0, 1);
        assertTrue(_commit(0));
        _end();
    }
}
