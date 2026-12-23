// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";
import {CallsItsHolder} from "./Marks.t.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// Two legs with trucks of 24 units and tops of 110 and 220, so a truck deposits 330 a unit; and what each test
/// ends with: every claim made, every process in the Core resolved, and no token left in either contract.
abstract contract Edges is Base {
    using CommitmentTypes for CommitmentTypes.Commitment;

    address s1;
    address s2;
    address h1;
    address h2;
    address h3;

    uint256 constant TOPS = 330;
    uint256 constant K = 24;

    function setUp() public virtual override {
        super.setUp();
        _plainLeg(24, 100, 10);
        _plainLeg(24, 200, 20);
        _create();
        (s1, s2) = (_who("s1"), _who("s2"));
        (h1, h2, h3) = (_who("h1"), _who("h2"), _who("h3"));
    }

    /// One shipper with 10 units on both legs and one truck a leg: one process of two orders, at 103 and 207 a unit.
    function _simple() internal {
        _pledge(s1, 10, 3);
        _truck(h1, 0, 1);
        _truck(h2, 1, 1);
        _toOutcome(_n(1, 1));
        _place();
    }

    function _toOutcome(uint256 n) internal {
        vm.warp(CLOSE);
        _state(n);
        vm.warp(OUTCOME);
    }

    function _slice(uint256 from, uint256 to) internal view returns (RouteDeposits.Pledge[] memory x) {
        x = new RouteDeposits.Pledge[](to - from);
        for (uint256 i = from; i < to; ++i) {
            x[i - from] = ps[i];
        }
    }

    /// The orders of the pledges `from` to `to - 1`, made in one call.
    function _placePage(uint256 from, uint256 to) internal {
        bytes32[][] memory d = new bytes32[][](to - from);
        for (uint256 i = from; i < to; ++i) {
            d[i - from] = datas[i];
        }
        vm.recordLogs();
        rd.place(id, route, from, _slice(from, to), d);
        _readOrders();
    }

    function _refused(bytes4 why) internal {
        vm.expectRevert(why);
    }

    function _change(address who) internal view returns (int256) {
        return int256(_bal(who)) - int256(PURSE);
    }

    /// `trucks` is the third of the contract's mappings.
    function _truckSlot(uint256 l, uint256 j) internal view returns (bytes32) {
        return keccak256(abi.encode(j, keccak256(abi.encode(l, keccak256(abi.encode(id, uint256(2)))))));
    }

    function _truckIs(uint256 l, uint256 j, address haulier, bool claimed) internal view {
        (address a,, bool c) = rd.trucks(id, l, j);
        assertEq(a, haulier, "the truck's haulier");
        assertEq(c, claimed, "the truck's mark");
        uint256 word = uint256(vm.load(address(rd), _truckSlot(l, j)));
        assertEq(address(uint160(word)), haulier, "the haulier in the slot");
        if (haulier == address(0)) assertEq(word, 0, "the slot is empty");
    }

    /// A claim of a truck: the haulier is paid `amount`, and the contract holds that much less.
    function _claimTruck(uint256 l, uint256 j, address haulier, uint256 amount) internal {
        (uint256 had, uint256 held) = (_bal(haulier), _bal(address(rd)));
        rd.claimTruck(id, l, j);
        assertEq(_bal(haulier), had + amount, "paid to the haulier");
        assertEq(_bal(address(rd)), held - amount, "and out of the contract");
    }

    /// A claim of a pledge without a place: the shipper is paid `amount`, and the contract holds that much less.
    function _claimPledge(uint256 i, uint256 amount) internal {
        (uint256 had, uint256 held) = (_bal(ps[i].shipper), _bal(address(rd)));
        rd.claimPledge(id, i, ps[i]);
        assertEq(_bal(ps[i].shipper), had + amount, "paid to the shipper");
        assertEq(_bal(address(rd)), held - amount, "and out of the contract");
    }

    /// Every claim left, by a stranger; then every process that reached the Core is resolved. No token stays in the
    /// route's contract or in the Core.
    function _finish() internal {
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(rd)), 0, "tokens in, tokens out");
        for (uint256 x; x < procs.length; ++x) {
            if (_orderStatus(procs[x], 0) == 1) _resolve(procs[x]);
        }
        assertEq(_bal(address(core)), 0, "nothing stays in the Core");
    }

    /// What five accounts end with: the payments of the orders that were committed, and nothing else.
    function _ends(int256 a, int256 b, int256 x, int256 y, int256 z) internal view {
        assertEq(_change(s1), a, "s1");
        assertEq(_change(s2), b, "s2");
        assertEq(_change(h1), x, "h1");
        assertEq(_change(h2), y, "h2");
        assertEq(_change(h3), z, "h3");
        assertEq(a + b + x + y + z, 0, "what one pays another receives");
    }
}

/// The cases of the stored words that no other test of the route reaches.
contract StorageEdgesTest is Edges {
    using CommitmentTypes for CommitmentTypes.Commitment;

    uint256 constant HAULIER_IN = 1 << 64;
    uint256 constant HAULIER_FAULT = 1 << 80;
    uint256 constant FUNDED = 1 << 96;

    // ── 1. One order twice in one hand-in ─────────────────────────

    function test_an_order_given_twice_in_one_hand_in_is_bonded_once() public {
        _simple();
        CommitmentTypes.Commitment memory c = ord[0][1];
        RouteDeposits.Signed[] memory xs = new RouteDeposits.Signed[](2);
        xs[0] = RouteDeposits.Signed(0, 1, c, _sig(h2, c), _hashes(0));
        xs[1] = xs[0];
        // Twice the running total, less the deposit behind the order: 2 * 3100 - 10 * 330.
        uint256 due = 2 * c.runningTotal - 10 * TOPS;
        assertEq(due, 2900);
        (uint256 had, uint256 held) = (_bal(h2), _bal(address(rd)));
        vm.recordLogs();
        vm.prank(h2);
        rd.handInHaulier(id, xs);
        assertEq(_bal(h2), had - due, "pulled once");
        assertEq(_bal(address(rd)), held + due, "and held once");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 taken;
        for (uint256 x; x < logs.length; ++x) {
            if (logs[x].topics[0] == RouteDeposits.HandedIn.selector) ++taken;
        }
        assertEq(taken, 1, "the second is passed over");
        assertEq(rd.flags(id, 0) / HAULIER_IN & 3, 2, "order 1 is in");

        _signShipper(0);
        _signHaulier(0, 0);
        assertTrue(_commit(0));
        _finish();
        _ends(-int256(c.runningTotal), 0, int256(ord[0][0].payment), int256(c.payment), 0);
    }

    // ── 2. A marked haulier hands in again ────────────────────────

    function test_a_marked_haulier_hands_in_again_with_the_list_and_the_mark_clears() public {
        _simple();
        _signAll(0);
        vm.prank(h2);
        token.approve(address(core), 0);
        assertFalse(_commit(0));
        assertEq(rd.flags(id, 0) / HAULIER_FAULT & 3, 2, "order 1's haulier is marked");

        CommitmentTypes.Commitment memory c = ord[0][1];
        RouteDeposits.Signed[] memory xs = new RouteDeposits.Signed[](1);
        xs[0] = RouteDeposits.Signed(0, 1, c, _sig(h2, c), _hashes(0));
        // Still without its approval: refused, and the mark stays.
        _refused(RouteDeposits.NoApproval.selector);
        vm.prank(h2);
        rd.handInHaulier(id, xs);
        vm.prank(h2);
        token.approve(address(core), type(uint256).max);
        // With a list that is not the process's: refused, and the mark stays.
        xs[0].hashes[0] = keccak256("another first order");
        _refused(RouteDeposits.WrongOrder.selector);
        vm.prank(h2);
        rd.handInHaulier(id, xs);
        assertEq(rd.flags(id, 0) / HAULIER_FAULT & 3, 2);

        xs[0].hashes = _hashes(0);
        (uint256 had, uint256 held) = (_bal(h2), _bal(address(rd)));
        vm.prank(h2);
        rd.handInHaulier(id, xs);
        assertEq(rd.flags(id, 0) / HAULIER_FAULT & 3, 0, "the mark is cleared");
        assertEq(rd.flags(id, 0) / HAULIER_IN & 3, 3, "both hauliers are in");
        assertEq(_bal(h2), had, "its tokens were already in");
        assertEq(_bal(address(rd)), held);

        assertTrue(_commit(0));
        _finish();
        _ends(-int256(c.runningTotal), 0, int256(ord[0][0].payment), int256(c.payment), 0);
    }

    // ── 3. A pledge claimed while the orders are made in pages ────

    function test_a_pledge_is_claimed_only_once_place_has_passed_it() public {
        address s3 = _who("s3");
        address s4 = _who("s4");
        _pledge(s1, 20, 1);
        _pledge(s2, 20, 1); // no room
        _pledge(s3, 4, 1);
        _pledge(s4, 5, 1); // no room
        _truck(h1, 0, 1);
        _toOutcome(1);
        uint256 held = _bal(address(rd));
        assertEq(held, 49 * 110 + K * TOPS);

        for (uint256 i; i < 4; ++i) {
            _refused(RouteDeposits.WrongTime.selector);
            rd.claimPledge(id, i, ps[i]);
        }
        _placePage(0, 1);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 0, ps[0]); // placed
        for (uint256 i = 1; i < 4; ++i) {
            _refused(RouteDeposits.WrongTime.selector);
            rd.claimPledge(id, i, ps[i]);
        }
        assertEq(_bal(address(rd)), held, "nothing was paid");

        _placePage(1, 2);
        _claimPledge(1, 20 * 110);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 1, ps[1]);
        _refused(RouteDeposits.WrongTime.selector);
        rd.claimPledge(id, 2, ps[2]);
        _refused(RouteDeposits.WrongTime.selector);
        rd.claimPledge(id, 3, ps[3]);

        _placePage(2, 4);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 2, ps[2]); // placed
        _claimPledge(3, 5 * 110);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 3, ps[3]);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 1, ps[1]);
        assertEq(_bal(address(rd)), held - 25 * 110);
        assertEq(_change(s2), 0);
        assertEq(_change(s4), 0);

        assertEq(procs.length, 2);
        _signAll(0);
        _signAll(32);
        assertTrue(_commit(0));
        assertTrue(_commit(32));
        _finish();
        uint256 p = rd.priceOf(id, 0);
        assertEq(p, 109);
        assertEq(_change(s3), -int256(4 * p));
        assertEq(_change(s4), 0);
        // Six accounts here: the third shipper's 4 units are the rest of what the haulier receives.
        assertEq(_change(s1), -int256(20 * p));
        assertEq(_change(s2), 0);
        assertEq(_change(h1), int256(24 * p));
        assertEq(_change(h2), 0);
        assertEq(_change(h3), 0);
    }

    // ── 4. A truck claimed between two pages of the orders ────────

    function test_a_truck_claimed_between_two_pages_stays_for_the_later_page() public {
        _pledge(s1, 10, 1);
        _pledge(s2, 10, 1);
        _truck(h1, 0, 1);
        _toOutcome(1);
        _placePage(0, 1);
        _claimTruck(0, 0, h1, 4 * TOPS); // the 4 units it does not carry
        _truckIs(0, 0, h1, true);
        assertEq(
            uint256(vm.load(address(rd), _truckSlot(0, 0))),
            uint256(uint160(h1)) | 1 << 160 | 1 << 192,
            "the haulier, what it asked, and the mark"
        );
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);

        _placePage(1, 2);
        assertEq(count[16], 1);
        assertEq(ord[16][0].seller, h1, "the later page names the haulier");
        assertEq(ord[0][0].seller, h1);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);
        _truckIs(0, 0, h1, true);

        _signAll(0);
        _signAll(16);
        assertTrue(_commit(0));
        assertTrue(_commit(16));
        _finish();
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);
        uint256 p = rd.priceOf(id, 0);
        _ends(-int256(10 * p), -int256(10 * p), int256(20 * p), 0, 0);
    }

    // ── 5. Two trucks run and a third takes the last load ─────────

    /// Three trucks on leg 0 and 34 units: the first is full, the second asks a full load and does not run, the third
    /// takes the 10 units left.
    function test_a_full_truck_is_paid_nothing_and_the_spare_one_at_the_last_place_all() public {
        _pledge(s1, 24, 1);
        _pledge(s2, 10, 1);
        _truck(h1, 0, 1);
        _truck(h2, 0, 24);
        _truck(h3, 0, 1);
        _toOutcome(2);
        assertEq(_standingTakers(), 2);
        (, uint256 loads,) = _standing();
        assertEq(loads, 34);

        // Before the orders are made. The full truck: nothing, and its record stays for `place`.
        _claimTruck(0, 0, h1, 0);
        _truckIs(0, 0, h1, true);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);
        // The spare truck at the last place, n - 1: all of it, and its record goes.
        _claimTruck(0, 1, h2, K * TOPS);
        _truckIs(0, 1, address(0), false);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 1);

        _place();
        assertEq(ord[0][0].seller, h1, "the full truck");
        assertEq(ord[16][0].seller, h3, "the taker");
        // After the orders are made. The taker: the 14 units it does not carry, and its record goes.
        _claimTruck(0, 2, h3, 14 * TOPS);
        _truckIs(0, 2, address(0), false);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 2);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);

        _signAll(0);
        _signAll(16);
        assertTrue(_commit(0));
        assertTrue(_commit(16));
        _finish();
        uint256 p = rd.priceOf(id, 0);
        assertEq(p, 106);
        _ends(-int256(24 * p), -int256(10 * p), int256(24 * p), 0, int256(10 * p));
    }

    /// The same full truck claimed after the orders are made: nothing again, and its record goes.
    function test_a_full_truck_claimed_after_the_orders_leaves_no_record() public {
        _pledge(s1, 24, 1);
        _pledge(s2, 10, 1);
        _truck(h1, 0, 1);
        _truck(h2, 0, 24);
        _truck(h3, 0, 1);
        _toOutcome(2);
        _place();
        _claimTruck(0, 0, h1, 0);
        _truckIs(0, 0, address(0), false);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);
        _finish(); // nobody signed: each takes its own back
        _ends(0, 0, 0, 0, 0);
    }

    // ── 6. The taker named again, lower ───────────────────────────

    function test_a_former_taker_is_paid_its_whole_deposit_once() public {
        _pledge(s1, 10, 1);
        _truck(h1, 0, 1);
        _truck(h2, 0, 1);
        vm.warp(CLOSE);
        rd.stateOutcome(id, 1, 1, 0, ps);
        assertEq(_standingTakers(), 1);
        rd.stateOutcome(id, 1, 0, 0, new RouteDeposits.Pledge[](0));
        assertEq(_standingTakers(), 0);
        _refused(RouteDeposits.NotBetter.selector);
        rd.stateOutcome(id, 1, 1, 0, new RouteDeposits.Pledge[](0)); // not back up
        vm.warp(OUTCOME);

        _claimTruck(0, 1, h2, K * TOPS);
        _truckIs(0, 1, address(0), false);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 1);
        assertEq(_change(h2), 0);

        _place();
        assertEq(ord[0][0].seller, h1);
        _claimTruck(0, 0, h1, 14 * TOPS);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 1);
        _signAll(0);
        assertTrue(_commit(0));
        _finish();
        uint256 p = rd.priceOf(id, 0);
        _ends(-int256(10 * p), 0, int256(10 * p), 0, 0);
    }

    // ── 7. A superseded outcome walked again ──────────────────────

    function test_a_superseded_outcome_walked_again_does_not_replace_the_standing_one() public {
        for (uint256 i; i < 6; ++i) {
            _pledge(i % 2 == 0 ? s1 : s2, 5, 1);
        }
        _truck(h1, 0, 1);
        _truck(h2, 0, 1);
        vm.warp(CLOSE);
        uint256 held = _bal(address(rd));
        assertEq(held, 30 * 110 + 2 * K * TOPS);

        rd.stateOutcome(id, 1, 0, 0, _slice(0, 3));
        rd.stateOutcome(id, 1, 0, 3, _slice(3, 6));
        (uint256 n, uint256 loads, uint256 carried) = _standing();
        assertEq(n, 1);
        assertEq(carried, 20);
        rd.stateOutcome(id, 2, 1, 0, ps);
        (n, loads, carried) = _standing();
        assertEq(n, 2);
        assertEq(loads, 30);
        assertEq(carried, 30);

        // The first outcome's walk is gone, so it starts at the first pledge again.
        (uint256 walked, uint32 next) = rd.walks(id, 1);
        assertEq(next, 0);
        _refused(RouteDeposits.WrongEntries.selector);
        rd.stateOutcome(id, 1, 0, 3, _slice(3, 6));
        // In one call.
        _refused(RouteDeposits.NotBetter.selector);
        rd.stateOutcome(id, 1, 0, 0, ps);
        // In pages: the pages before the last are kept, the last is refused.
        rd.stateOutcome(id, 1, 0, 0, _slice(0, 3));
        (walked, next) = rd.walks(id, 1);
        assertEq(walked, 15);
        assertEq(next, 3);
        (n, loads, carried) = _standing();
        assertEq(n, 2, "a walk under way changes nothing");
        _refused(RouteDeposits.NotBetter.selector);
        rd.stateOutcome(id, 1, 0, 3, _slice(3, 6));
        (walked, next) = rd.walks(id, 1);
        assertEq(next, 3, "the refused page leaves the walk");

        (n, loads, carried) = _standing();
        assertEq(n, 2);
        assertEq(loads, 30);
        assertEq(carried, 30);
        assertEq(_standingTakers(), 1);
        assertEq(_bal(address(rd)), held, "no token moved");

        vm.warp(OUTCOME);
        _place();
        assertEq(procs.length, 7, "six pledges placed with two trucks, one of them cut");
        _finish(); // nobody signed: each takes its own back
        _ends(0, 0, 0, 0, 0);
    }

    // ── 8. A process of one order ─────────────────────────────────

    function test_a_process_of_one_order_from_hand_in_to_claim() public {
        _pledge(s1, 10, 1);
        _truck(h1, 0, 1);
        _toOutcome(1);
        _place();
        assertEq(count[0], 1);
        assertEq(rd.flags(id, 0), 1, "one order, on leg 0");
        assertEq(rd.orders(id, 0), keccak256(abi.encodePacked(ord[0][0].hashStruct())));
        uint256 pay = ord[0][0].payment;
        assertEq(pay, 10 * 103);

        uint256 held = _bal(address(rd));
        _signShipper(0);
        assertEq(_bal(address(rd)), held + 2 * pay - 10 * 110, "the shipper's bond, less its deposit");
        held = _bal(address(rd));
        _signHaulier(0, 0);
        assertEq(_bal(address(rd)), held, "the haulier's deposit is more than its bond");
        assertTrue(_commit(0));
        assertEq(_orderStatus(0, 0), 1);
        assertEq(rd.flags(id, 0) / FUNDED & 1, 1);
        // The contract sent the shipper its bond and the haulier its deposit: only the truck's other units are left.
        assertEq(_bal(address(rd)), 14 * TOPS);
        assertEq(_bal(address(core)), 4 * pay);

        CommitmentTypes.Commitment[] memory cs = _orders(0);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimOrder(id, 0, 0, cs, false);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimOrder(id, 0, 0, cs, true);
        _refused(RouteDeposits.WrongOrder.selector);
        rd.claimOrder(id, 0, 1, cs, true);
        _claimTruck(0, 0, h1, 14 * TOPS);
        assertEq(_bal(address(rd)), 0);
        _finish();
        _ends(-int256(pay), 0, int256(pay), 0, 0);
    }

    // ── 9. The second piece of a cut pledge ───────────────────────

    /// 20 units, then 10: the second pledge is cut after 4 units, where the first truck ends. Its pieces are the
    /// processes 16 and 17.
    function _cut() internal {
        _pledge(s1, 20, 1);
        _pledge(s2, 10, 1);
        _truck(h1, 0, 1);
        _truck(h2, 0, 1);
        _toOutcome(2);
        _place();
    }

    function test_the_second_piece_of_a_cut_pledge_given_a_wrong_list_is_refused() public {
        _cut();
        uint256 p = rd.priceOf(id, 0);
        assertEq(procs.length, 3);
        assertEq(count[17], 1);
        assertEq(ord[16][0].seller, h1);
        assertEq(ord[16][0].payment, 4 * p);
        assertEq(ord[17][0].seller, h2);
        assertEq(ord[17][0].payment, 6 * p);
        assertEq(rd.orders(id, 17), keccak256(abi.encodePacked(_hashes(17))));

        (, bytes[] memory b, bytes[] memory h) = _process(17);
        CommitmentTypes.Commitment[][] memory wrong = new CommitmentTypes.Commitment[][](2);
        wrong[0] = _orders(16); // the pledge's other piece
        wrong[1] = _orders(17);
        wrong[1][0].payment += 1;

        for (uint256 x; x < 2; ++x) {
            _refused(RouteDeposits.WrongOrder.selector);
            vm.prank(s2);
            rd.handInShipper(id, 17, wrong[x], b);
        }
        _handInWrong(17, ord[17][0], _hashes(16)); // its own order, the other piece's list
        _handInWrong(17, ord[16][0], _hashes(16)); // the other piece's order and list
        _handInWrong(16, ord[17][0], _hashes(17));
        assertEq(rd.flags(id, 17), 1, "nothing was taken in");

        _signAll(17);
        for (uint256 x; x < 2; ++x) {
            _refused(RouteDeposits.WrongOrder.selector);
            rd.commitProcess(id, 17, wrong[x], b, h);
            _refused(RouteDeposits.WrongOrder.selector);
            rd.claimOrder(id, 17, 0, wrong[x], false);
            _refused(RouteDeposits.WrongOrder.selector);
            rd.claimOrder(id, 17, 0, wrong[x], true);
        }
        _refused(RouteDeposits.WrongOrder.selector);
        rd.claimOrder(id, 16, 0, _orders(17), false);

        _signAll(0);
        _signAll(16);
        assertTrue(_commit(0));
        assertTrue(_commit(16));
        assertTrue(_commit(17));
        _finish();
        _ends(-int256(20 * p), -int256(10 * p), int256(24 * p), int256(6 * p), 0);
    }

    function _handInWrong(uint256 p, CommitmentTypes.Commitment memory c, bytes32[] memory hashes) internal {
        RouteDeposits.Signed[] memory xs = new RouteDeposits.Signed[](1);
        xs[0] = RouteDeposits.Signed(p, 0, c, _sig(c.seller, c), hashes);
        _refused(RouteDeposits.WrongOrder.selector);
        vm.prank(c.seller);
        rd.handInHaulier(id, xs);
    }

    // ── 10. An order the two wallets committed in the Core ────────

    function test_an_order_committed_from_the_wallets_then_the_route_commits_the_rest() public {
        _simple();
        _signAll(0);
        (uint256 pay0, uint256 pay1) = (ord[0][0].payment, ord[0][1].payment);
        // The contract holds both sides of both orders, and the trucks' other units.
        assertEq(_bal(address(rd)), 2 * (pay0 + pay1) + 10 * TOPS + 2 * (pay0 + pay1) + 2 * 14 * TOPS);
        _commitInCore(0, 0);
        assertEq(_bal(address(core)), 4 * pay0, "bonded from the two wallets");
        assertTrue(_commit(0));
        assertEq(_orderStatus(0, 1), 1);
        assertEq(rd.flags(id, 0) / FUNDED & 3, 2, "the contract bonded the second order only");

        CommitmentTypes.Commitment[] memory cs = _orders(0);
        CommitmentTypes.Commitment[] memory wrong = _orders(0);
        wrong[1].salt += 1;
        _refused(RouteDeposits.WrongOrder.selector);
        rd.claimOrder(id, 0, 0, wrong, false);
        _refused(RouteDeposits.WrongOrder.selector);
        rd.claimOrder(id, 0, 0, wrong, true);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimOrder(id, 0, 1, cs, false);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimOrder(id, 0, 1, cs, true);

        // What was handed in for the first order goes back at once: it is in the Core, and both sides were ready.
        (uint256 hadS, uint256 hadH) = (_bal(s1), _bal(h1));
        rd.claimOrder(id, 0, 0, cs, false);
        assertEq(_bal(s1), hadS + 2 * pay0);
        rd.claimOrder(id, 0, 0, cs, true);
        assertEq(_bal(h1), hadH + 10 * TOPS, "its deposit, which is more than its bond");
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimOrder(id, 0, 0, cs, false);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimOrder(id, 0, 0, cs, true);
        _claimTruck(0, 0, h1, 14 * TOPS);
        _claimTruck(1, 0, h2, 14 * TOPS);
        assertEq(_bal(address(rd)), 0, "nothing is left, before the commits end");
        assertEq(_bal(address(core)), 4 * pay0 + 2 * pay1 + 2 * (pay0 + pay1));
        assertEq(_change(s1), -int256(2 * (pay0 + pay1)));
        assertEq(_change(h1), -int256(2 * pay0));
        assertEq(_change(h2), -int256(2 * (pay0 + pay1)));

        _finish();
        _ends(-int256(pay0 + pay1), 0, int256(pay0), int256(pay1), 0);
    }

    // ── 11. A truck on a leg that does not run ────────────────────

    function test_a_truck_on_a_leg_that_does_not_run_is_paid_all_while_another_leg_runs() public {
        _pledge(s1, 10, 1);
        _pledge(s2, 3, 2); // leg 1 does not run: no place
        _truck(h1, 0, 1);
        _truck(h2, 1, 1);
        _toOutcome(_n(1, 0));
        (uint256 n, uint256 loads,) = _standing();
        assertEq(n, 1);
        assertEq(loads, 10);
        assertEq(rd.priceOf(id, 1), 0);

        _claimTruck(1, 0, h2, K * TOPS);
        _truckIs(1, 0, address(0), false);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 1, 0);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 1, 1); // no such truck
        assertEq(_change(h2), 0);
        _truckIs(0, 0, h1, false);

        _place();
        assertEq(procs.length, 1);
        assertEq(count[0], 1);
        _claimPledge(1, 3 * 220);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimPledge(id, 1, ps[1]);
        _signAll(0);
        assertTrue(_commit(0));
        _finish();
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 1, 0);
        uint256 p = rd.priceOf(id, 0);
        _ends(-int256(10 * p), 0, int256(10 * p), 0, 0);
    }
}

/// Code an account carries (EIP-7702): at the first transfer it receives once armed, it makes the calls it was given
/// and keeps what each answered.
contract TriesAgain {
    address target;
    bytes[] calls;
    bool[] public ok;
    bytes[] public answers;

    function arm(address target_, bytes[] calldata calls_) external {
        target = target_;
        delete calls;
        for (uint256 x; x < calls_.length; ++x) {
            calls.push(calls_[x]);
        }
    }

    function received(address) external {
        bytes[] memory c = calls;
        if (c.length == 0) return;
        delete calls;
        for (uint256 x; x < c.length; ++x) {
            (bool s, bytes memory r) = target.call(c[x]);
            ok.push(s);
            answers.push(r);
        }
    }
}

/// The token calls the haulier while `claimTruck` pays it.
contract StorageEdgesCallbackTest is Edges {
    function _token() internal override returns (address) {
        return address(new CallsItsHolder());
    }

    // ── 12. The haulier is called while its truck is paid ─────────

    function test_a_haulier_called_inside_its_trucks_payment_is_paid_once() public {
        _pledge(s1, 10, 1);
        _truck(h1, 0, 1);
        _toOutcome(1);

        vm.etch(h1, address(new TriesAgain()).code);
        RouteDeposits.Route memory r = route;
        RouteDeposits.Pledge[] memory entries = ps;
        bytes32[][] memory d = datas;
        bytes[] memory calls = new bytes[](3);
        calls[0] = abi.encodeCall(rd.claimTruck, (id, 0, 0));
        calls[1] = abi.encodeCall(rd.place, (id, r, 0, entries, d));
        calls[2] = abi.encodeCall(rd.stateOutcome, (id, 1, 0, 0, entries));
        TriesAgain(h1).arm(address(rd), calls);

        (uint256 n, uint256 loads, uint256 carried) = _standing();
        vm.recordLogs();
        _claimTruck(0, 0, h1, 14 * TOPS); // paid once, and the contract holds that much less
        _readOrders();

        assertFalse(TriesAgain(h1).ok(0), "claimTruck inside itself");
        assertEq(bytes4(TriesAgain(h1).answers(0)), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        // `place` pays nobody and is open to anyone at this time: it makes the orders, as it does from outside.
        assertTrue(TriesAgain(h1).ok(1), "place inside claimTruck");
        assertFalse(TriesAgain(h1).ok(2), "stateOutcome inside claimTruck");
        assertEq(bytes4(TriesAgain(h1).answers(2)), RouteDeposits.WrongTime.selector);

        (uint256 n2, uint256 loads2, uint256 carried2) = _standing();
        assertEq(n2, n);
        assertEq(loads2, loads);
        assertEq(carried2, carried);
        // The record was marked before the payment, and the orders made inside it name the haulier.
        _truckIs(0, 0, h1, true);
        assertEq(rd.route(id).placed, 1);
        assertEq(count[0], 1);
        assertEq(ord[0][0].seller, h1);
        _refused(RouteDeposits.NothingToClaim.selector);
        rd.claimTruck(id, 0, 0);
        assertEq(_bal(address(rd)), 10 * 110 + 10 * TOPS, "the deposits behind the one order");

        _signAll(0);
        assertTrue(_commit(0));
        _finish();
        uint256 p = rd.priceOf(id, 0);
        _ends(-int256(10 * p), 0, int256(10 * p), 0, 0);
    }
}
