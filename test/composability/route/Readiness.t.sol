// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";

/// Can anyone make an honest side that was ready count as missing?
contract ReadinessTest is Base {
    address h1;
    address h2;

    /// Two hauliers, one a leg, each in twelve processes, and shippers that approve the Core for exactly what they owe.
    function setUp() public override {
        super.setUp();
        _plainLeg(24, 101, 13);
        _plainLeg(24, 211, 211);
        _create();
        (h1, h2) = (_who("h1"), _who("h2"));
        for (uint256 i; i < 12; ++i) {
            _pledge(i < 6 ? _who("one shipper") : _new(), 2, 3);
        }
        _truck(h1, 0, 24);
        _truck(h2, 1, 24);
        vm.warp(CLOSE);
        _state(_n(1, 1));
        vm.warp(OUTCOME);
        _place();
        _exact();
        for (uint256 x; x < 12; ++x) {
            _signAll(16 * x);
        }
    }

    /// Each party's approval is the sum of its bonds on this route, not a token more.
    function _exact() internal {
        for (uint256 x; x < 12; ++x) {
            for (uint256 o; o < 2; ++o) {
                _approve(ord[16 * x][o].buyer);
                _approve(ord[16 * x][o].seller);
            }
        }
    }

    function _approve(address a) internal {
        uint256 sum;
        for (uint256 x; x < 12; ++x) {
            for (uint256 o; o < 2; ++o) {
                CommitmentTypes.Commitment memory c = ord[16 * x][o];
                if (c.buyer == a) sum += 2 * c.payment;
                if (c.seller == a) sum += 2 * c.runningTotal;
            }
        }
        vm.prank(a);
        token.approve(address(core), sum);
    }

    /// Any order of commits, any of the orders put in the Core directly by a stranger first: nobody is marked, every order is
    /// in the Core, and every approval is used up to the last token.
    function testFuzz_exact_approvals_hold_in_any_order(uint256 s) public {
        uint256[] memory turn = new uint256[](12);
        for (uint256 x; x < 12; ++x) {
            uint256 y = uint256(keccak256(abi.encode(s, x))) % (x + 1);
            turn[x] = turn[y];
            turn[y] = x;
        }
        vm.warp(SIGN);
        for (uint256 x; x < 12; ++x) {
            uint256 p = 16 * turn[x];
            uint256 how = uint256(keccak256(abi.encode(s, "how", x))) % 4;
            if (how == 1 || how == 2) _commitInCore(p, 0);
            if (how == 2) _commitInCore(p, 1);
            assertTrue(_commit(p), "nobody is marked");
        }
        assertEq(token.allowance(h1, address(core)), 0);
        assertEq(token.allowance(h2, address(core)), 0);
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(rd)), 0);
        for (uint256 x; x < 12; ++x) {
            assertEq(_orderStatus(16 * x, 1), 1);
        }
    }

    /// The other processes of a haulier break, by a shipper that withdraws. Its approval for the rest is not touched.
    function test_broken_processes_leave_the_others_ready() public {
        address bad = _who("one shipper");
        vm.prank(bad);
        token.approve(address(core), 0);
        vm.warp(SIGN);
        for (uint256 x; x < 12; ++x) {
            assertEq(_commit(16 * x), x >= 6);
        }
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(rd)), 0);
        uint256 lost;
        for (uint256 x; x < 6; ++x) {
            lost += ord[16 * x][1].runningTotal;
        }
        assertEq(PURSE - _bal(bad), lost);
    }

    /// THE WAY THAT WORKS. The haulier signed an order outside the route that is still open, and its approval covers the
    /// route only. The other side of that order puts it in the Core after signing ends: the approval is short, and the
    /// haulier, who had handed in everything, is marked, for good, and pays.
    function test_DUTY_approval_spent_by_another_order_the_haulier_signed() public {
        address x = _who("other side");
        CommitmentTypes.Commitment memory c = ord[0][1];
        (c.processId, c.buyer, c.payment, c.runningTotal) = (bytes32(0), x, 1, 1);
        (bytes memory b, bytes memory h) = (_sig(x, c), _sig(h2, c));
        vm.warp(SIGN);
        core.commit(c, b, h); // spends 2 of h2's approval
        for (uint256 y; y < 11; ++y) {
            assertTrue(_commit(16 * y));
        }
        assertFalse(_commit(16 * 11));
        vm.prank(h2);
        token.approve(address(core), type(uint256).max);
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory bs, bytes[] memory hs) = _process(16 * 11);
        vm.expectRevert(RouteDeposits.NotAllReady.selector);
        rd.commitProcess(id, 16 * 11, cs, bs, hs);
        vm.warp(COMMIT + 1);
        uint256 had = _bal(h2);
        _claim(16 * 11, 1, true);
        uint256 held = 2 * ord[16 * 11][1].runningTotal;
        uint256 deposit = 2 * (114 + 422);
        if (deposit > held) held = deposit;
        assertEq(_bal(h2) - had, held - ord[16 * 11][1].runningTotal, "pays the shipper and the first haulier");
    }

    /// An approval without limit, or one that counts every order it signed, is safe from that.
    function test_an_approval_that_covers_all_it_signed_is_safe() public {
        address x = _who("other side");
        vm.prank(h2);
        token.approve(address(core), type(uint256).max);
        CommitmentTypes.Commitment memory c = ord[0][1];
        (c.processId, c.buyer, c.payment, c.runningTotal) = (bytes32(0), x, 1, 1);
        core.commit(c, _sig(x, c), _sig(h2, c));
        for (uint256 y; y < 12; ++y) {
            assertTrue(_commit(16 * y));
        }
    }

    /// It changes its approval through zero, as some tokens ask, while a commit can be sent: after signing ends that is
    /// final, before it can be mended.
    function test_DUTY_approval_through_zero_after_signing_is_final() public {
        vm.prank(h1);
        token.approve(address(core), 0);
        assertFalse(_commit(0));
        vm.prank(h1);
        token.approve(address(core), type(uint256).max);
        _signHaulier(0, 0); // mended
        assertTrue(_commit(0));
        vm.warp(SIGN);
        vm.prank(h1);
        token.approve(address(core), 0);
        assertFalse(_commit(16));
        vm.prank(h1);
        token.approve(address(core), type(uint256).max);
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(16);
        vm.expectRevert(RouteDeposits.NotAllReady.selector);
        rd.commitProcess(id, 16, cs, b, h);
    }

    /// A stranger sees a haulier's list on its way in the last second, and hands in one of its orders first. The rest goes in.
    function test_one_order_handed_in_first_does_not_stop_the_list() public {
        route.nonce = 5;
        delete ps;
        delete datas;
        _createLater();
        for (uint256 i; i < 3; ++i) {
            _pledge(_who("one shipper"), 2, 1);
        }
        _truck(h1, 0, 1);
        vm.warp(route.closeAt);
        _state(1);
        vm.warp(route.outcomeEnd);
        _place();
        RouteDeposits.Signed[] memory all = new RouteDeposits.Signed[](3);
        RouteDeposits.Signed[] memory one = new RouteDeposits.Signed[](1);
        for (uint256 x; x < 3; ++x) {
            bytes32[] memory hs = new bytes32[](1); // one leg here, so one order a process
            hs[0] = CommitmentTypes.hashStruct(ord[16 * x][0]);
            all[x] = RouteDeposits.Signed(16 * x, 0, ord[16 * x][0], _sig(h1, ord[16 * x][0]), hs);
        }
        one[0] = all[1];
        rd.handInHaulier(id, one); // the deposit is more than the bond here, so it costs the stranger only gas
        vm.prank(h1);
        rd.handInHaulier(id, all);
        for (uint256 x; x < 3; ++x) {
            assertEq(rd.flags(id, 16 * x) >> 64 & 1, 1);
        }
    }

    function _createLater() internal {
        uint64 t = uint64(block.timestamp);
        (route.closeAt, route.outcomeEnd, route.signEnd, route.commitEnd) =
        (t + 1 days, t + 2 days, t + 3 days, t + 4 days);
        id = rd.createRoute(route);
    }

    /// An empty wallet is no fault: the bond comes from here.
    function test_wallets_emptied_by_direct_commits_do_not_matter() public {
        // A stranger puts all first orders in the Core from the wallets; what is left in the wallets is irrelevant to the
        // second orders, whose tokens are here.
        for (uint256 y; y < 12; ++y) {
            _commitInCore(16 * y, 0);
        }
        uint256 left = _bal(h2);
        vm.prank(h2);
        token.transfer(address(0xdead), left);
        for (uint256 y; y < 12; ++y) {
            assertTrue(_commit(16 * y));
        }
    }
}
