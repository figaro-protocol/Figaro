// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";

/// Run with FOUNDRY_PROFILE=gas, so that each call is a transaction (`isolate`). Prints the table of REPORT.md.
contract GasTest is Base {
    uint256 constant TX_CAP = 1 << 24; // EIP-7825

    function _gas() internal returns (uint256) {
        return vm.lastCallGas().gasTotalUsed;
    }

    function _row(string memory what, uint256 gas) internal {
        emit log_named_uint(what, gas);
    }

    function test_gas_1_leg_5() public {
        _run(1, 5, false);
    }

    function test_gas_1_leg_20() public {
        _run(1, 20, false);
    }

    function test_gas_1_leg_50() public {
        _run(1, 50, false);
    }

    function test_gas_2_legs_5() public {
        _run(2, 5, false);
    }

    function test_gas_2_legs_20() public {
        _run(2, 20, false);
    }

    function test_gas_2_legs_50() public {
        _run(2, 50, false);
    }

    /// The trucks of the two legs end at different units, so pledges are cut twice as often.
    function test_gas_2_legs_50_apart() public {
        _run(2, 50, true);
    }

    /// Pledges of 5 units, each on every leg, trucks of 24. `apart`: 12 units first, on the second leg only.
    function _run(uint256 legCount, uint256 many, bool apart) internal {
        for (uint256 l; l < legCount; ++l) {
            _plainLeg(24, 80e6, 15e6);
        }
        _create();
        _row("create the route", _gas());
        uint8 mask = uint8((1 << legCount) - 1);
        if (apart) _pledge(_new(), 12, 2);
        for (uint256 i; i < many; ++i) {
            _pledge(_new(), 5, mask);
            if (i == 2) _row("pledge", _gas());
        }
        uint256 n = (many * 5 + 23) / 24;
        uint256 n1 = (many * 5 + (apart ? 12 : 0) + 23) / 24;
        uint256 outcome;
        for (uint256 l; l < legCount; ++l) {
            uint256 nl = l == 0 ? n : n1;
            for (uint256 j; j < nl; ++j) {
                _truck(_new(), l, 1);
            }
            outcome |= nl << (32 * l);
        }
        _row("truck", _gas());
        vm.warp(CLOSE);
        _state(outcome);
        _row("outcome, all pledges", _gas());
        vm.warp(OUTCOME);
        _place();
        uint256 place = _gas();
        _row("place, all pledges", place);

        uint256 total;
        uint256 orderCount;
        for (uint256 x; x < procs.length; ++x) {
            uint256 i = procs[x];
            _signShipper(i);
            uint256 a = _gas();
            uint256 b;
            for (uint256 o; o < count[i]; ++o) {
                _signHaulier(i, o);
                b = _gas();
                total += b;
            }
            assertTrue(_commit(i));
            uint256 c = _gas();
            total += a + c;
            orderCount += count[i];
            if (x == 1) {
                _row("shipper signs a process", a);
                _row("haulier signs one order", b);
                _row("commit a process", c);
            }
        }
        _row("processes", procs.length);
        _row("orders", orderCount);
        _row("signing and commit, all processes", total);
        rd.claimTruck(id, 0, n - 1);
        _row("claim a truck's rest", _gas());
        _claimAll();
        assertEq(_bal(address(rd)), 0);
    }

    /// A haulier signs a whole truck at once, and an order that failed is claimed.
    function test_gas_haulier_signs_a_truck() public {
        _plainLeg(24, 80e6, 15e6);
        _create();
        for (uint256 i; i < 6; ++i) {
            _pledge(_new(), 4, 1);
        }
        _truck(_new(), 0, 1);
        vm.warp(CLOSE);
        _state(1);
        vm.warp(OUTCOME);
        _place();
        RouteDeposits.Signed[] memory xs = new RouteDeposits.Signed[](6);
        for (uint256 i; i < 6; ++i) {
            xs[i] = RouteDeposits.Signed(
                16 * i, 0, ord[16 * i][0], _sig(ord[16 * i][0].seller, ord[16 * i][0]), _hashes(16 * i)
            );
        }
        vm.prank(ord[0][0].seller);
        rd.handInHaulier(id, xs);
        _row("haulier signs 6 orders at once", _gas());
        vm.warp(COMMIT + 1);
        rd.claimOrder(id, 0, 0, _orders(0), true);
        _row("claim an order's side", _gas());
    }

    /// Pledges that find no place: what they cost their maker, and everyone after the close.
    function test_gas_pledges_without_a_place() public {
        _plainLeg(24, 80e6, 15e6);
        _plainLeg(24, 80e6, 15e6);
        _create();
        address spammer = _new();
        _pledge(_new(), 24, 1);
        _truck(_new(), 0, 1);
        uint256 spent;
        for (uint256 i; i < 400; ++i) {
            _pledge(spammer, 1, 3); // the second leg has no truck
            spent += _gas();
        }
        _row("400 pledges without a place, their maker's gas", spent);
        vm.warp(CLOSE);
        _state(1);
        _row("outcome over 401 pledges", _gas());
        vm.warp(OUTCOME);
        for (uint256 i = 1; i < 401; ++i) {
            datas[i] = new bytes32[](0); // not read when there is no place
        }
        _place();
        _row("place over 401 pledges, one placed", _gas());
        rd.claimPledge(id, 5, ps[5]);
        _row("claim a pledge without a place", _gas());
    }

    /// The Core alone, for comparison: a root order between two parties, straight from their wallets.
    function test_gas_the_core_alone() public {
        _plainLeg(24, 80e6, 15e6);
        _create();
        _pledge(_new(), 5, 1);
        _truck(_new(), 0, 1);
        vm.warp(CLOSE);
        _state(1);
        vm.warp(OUTCOME);
        _place();
        _commitInCore(0, 0);
        _row("FigaroCore.commit, a root order", _gas());
        _row("its refund", uint256(uint64(vm.lastCallGas().gasRefunded)));
    }

    /// The most orders a process can have, 8, and the most pieces a pledge can have, 9.
    function test_gas_largest_process() public {
        for (uint256 l; l < 8; ++l) {
            _plainLeg(24, 80e6, 15e6);
        }
        _create();
        uint256 n;
        for (uint256 l; l < 8; ++l) {
            _pledge(_new(), uint32(1 + 2 * l), uint8(1 << l)); // the trucks of the legs end at 8 different units
            _truck(_new(), l, 1);
            _truck(_new(), l, 1);
            n |= 2 << (32 * l);
        }
        _pledge(_new(), 24, 255);
        vm.warp(CLOSE);
        _state(n);
        vm.warp(OUTCOME);
        RouteDeposits.Pledge[] memory one = new RouteDeposits.Pledge[](8);
        bytes32[][] memory d = new bytes32[][](8);
        for (uint256 x; x < 8; ++x) {
            (one[x], d[x]) = (ps[x], datas[x]);
        }
        rd.place(id, route, 0, one, d);
        one = new RouteDeposits.Pledge[](1);
        d = new bytes32[][](1);
        (one[0], d[0]) = (ps[8], datas[8]);
        vm.recordLogs();
        rd.place(id, route, 8, one, d);
        _row("place one pledge of 9 pieces, 72 orders", _gas());
        assertLt(_gas(), TX_CAP);
        _readOrders();
        assertEq(procs.length, 9);
        assertEq(count[128], 8);
        _signAll(128);
        assertTrue(_commit(128));
        _row("commit 8 orders", _gas());
        assertLt(_gas(), TX_CAP);
    }
}
