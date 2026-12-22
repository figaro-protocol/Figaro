// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";

/// Every way one process can end, on routes of one, two and three legs, looked at for every set of parties that one owner
/// may hold (`RouteWhole.breaking_costs`, `made_whole`).
///
/// Each party is ready, hands in nothing, or hands in and withdraws its approval. The first 0 to n orders are put in the Core
/// directly, before anyone tries the commit or in the last second there is, and the shipper resolves them at once or not.
contract OwnersTest is Base {
    uint256 constant READY = 0;
    uint256 constant ABSENT = 1;
    uint256 constant WITHDRAWN = 2;

    uint256 n; // orders, one a leg
    address[] who; // the hauliers by order, then the shipper
    uint256[] pay;
    uint256 seen; // endings looked at
    uint256 broken; // of these, with an order outside the Core

    function _route(uint256 legCount, bool oneAccount) internal {
        uint112[3] memory start = [uint112(101), 211, 57];
        uint112[3] memory rise = [uint112(13), 211, 0];
        for (uint256 l; l < legCount; ++l) {
            _plainLeg(7, start[l], rise[l]);
        }
        _create();
        address ship = _new();
        _pledge(ship, 5, uint8((1 << legCount) - 1));
        uint256 outcome;
        for (uint256 l; l < legCount; ++l) {
            // One account can be the shipper and the last haulier.
            who.push(oneAccount && l == legCount - 1 ? ship : _new());
            _truck(who[l], l, 1);
            outcome |= 1 << (32 * l);
        }
        who.push(ship);
        vm.warp(CLOSE);
        _state(outcome);
        vm.warp(OUTCOME);
        _place();
        n = legCount;
        for (uint256 o; o < n; ++o) {
            pay.push(ord[0][o].payment);
        }
    }

    function _search(uint256 legCount, bool oneAccount) internal {
        _search(legCount, oneAccount, 0, 1);
    }

    /// One part of the search: the sets of choices whose number leaves `part` when divided by `parts`. Three legs make
    /// 1,053 endings, more than one test's gas allows (2^30), so they are searched in three tests.
    function _search(uint256 legCount, bool oneAccount, uint256 part, uint256 parts) internal {
        _route(legCount, oneAccount);
        uint256 choices = 3 ** (n + 1);
        for (uint256 set = part; set < choices; set += parts) {
            uint256[] memory does = new uint256[](n + 1);
            for ((uint256 x, uint256 c) = (0, set); x <= n; (++x, c /= 3)) {
                does[x] = c % 3;
            }
            for (uint256 direct; direct <= n; ++direct) {
                for (uint256 how; how < (direct == 0 ? 1 : 4); ++how) {
                    uint256 snap = vm.snapshotState();
                    (int256[] memory got, uint256 inCore) = _end(does, direct, how & 1 == 1, how & 2 == 2);
                    vm.revertToState(snap);
                    // A shipper that resolves before its process is whole has broken it: that is no ready shipper.
                    uint256 was = does[n];
                    if (how & 2 == 2 && inCore < n) does[n] = WITHDRAWN;
                    _judge(does, got, inCore, oneAccount);
                    does[n] = was;
                    ++seen;
                    if (inCore < n) ++broken;
                }
            }
        }
        emit log_named_uint("endings", seen);
        emit log_named_uint("of these broken", broken);
    }

    /// Returns what each party gained from the route contract and the Core together, bonds that are still locked counted as its own.
    function _end(uint256[] memory does, uint256 direct, bool late, bool resolve)
        internal
        returns (int256[] memory got, uint256 inCore)
    {
        for (uint256 x; x <= n; ++x) {
            if (does[x] == ABSENT) continue;
            if (x == n) _signShipper(0);
            else _signHaulier(0, x);
        }
        _approvals(does, false);
        if (!late && direct > 0) _direct(does, direct, resolve);
        vm.warp(SIGN);
        try this.commit() {} catch {}
        if (late && direct > 0 && _orderStatus(0, n - 1) == 0) {
            vm.warp(COMMIT);
            _direct(does, direct, resolve);
        }
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(rd)), 0, "tokens in, tokens out");
        got = new int256[](n + 1);
        for (uint256 x; x <= n; ++x) {
            got[x] = int256(_bal(who[x])) - int256(PURSE);
        }
        for (uint256 o; o < n; ++o) {
            uint8 status = _orderStatus(0, o);
            if (status == 0) continue;
            ++inCore;
            // Taken out again: bonds, or the payment made when the shipper resolved.
            (int256 b, int256 h) = status == 1
                ? (int256(2 * pay[o]), int256(2 * ord[0][o].runningTotal))
                : (int256(pay[o]), -int256(pay[o]));
            got[n] += b;
            got[o] += h;
        }
        if (who[n - 1] == who[n]) {
            // One balance for two parties: it has been read twice, and each correction belongs to both.
            int256 one = int256(_bal(who[n])) - int256(PURSE);
            int256 both = got[n - 1] + got[n] - one;
            (got[n - 1], got[n]) = (int256(0), both);
        }
    }

    function _approvals(uint256[] memory does, bool all) internal {
        for (uint256 x; x <= n; ++x) {
            vm.prank(who[x]);
            token.approve(address(core), type(uint256).max);
        }
        for (uint256 x; x <= n && !all; ++x) {
            if (does[x] != WITHDRAWN) continue;
            vm.prank(who[x]);
            token.approve(address(core), 0);
        }
    }

    function _direct(uint256[] memory does, uint256 direct, bool resolve) internal {
        _approvals(does, true);
        for (uint256 o; o < direct; ++o) {
            _commitInCore(0, o);
        }
        if (resolve) _resolve(0);
        _approvals(does, false);
    }

    function commit() external {
        _commit(0);
    }

    function _judge(uint256[] memory does, int256[] memory got, uint256 inCore, bool oneAccount) internal view {
        if (inCore == n) {
            for (uint256 x; x <= n; ++x) {
                assertEq(got[x], 0, "all in the Core: this contract moves nothing between parties");
            }
            return;
        }
        for (uint256 mine; mine < 1 << (n + 1); ++mine) {
            if (oneAccount && (mine >> n & 1) != (mine >> (n - 1) & 1)) continue; // one account is one owner
            int256 owner;
            int256 owes;
            bool othersReady = true;
            for (uint256 x; x <= n; ++x) {
                if (mine >> x & 1 == 1) {
                    owner += got[x];
                    continue;
                }
                // One account has one approval and one balance, read as the shipper's.
                bool ready =
                    does[x] == READY && (!oneAccount || x < n - 1 || (does[n - 1] == READY && does[n] == READY));
                if (!ready) {
                    othersReady = false;
                    continue;
                }
                // Ready, and not the owner's.
                if (oneAccount && x >= n - 1) {
                    if (x == n) continue;
                    if (x >= inCore) {
                        assertGe(got[n], int256(pay[x]), "ready on both sides, and made whole");
                        owes += int256(pay[x]);
                    }
                } else if (x == n) {
                    assertGe(got[x], 0, "a ready shipper never pays");
                } else if (x < inCore) {
                    assertEq(got[x], 0, "in the Core: not paid here for it as well");
                } else {
                    assertGe(got[x], int256(pay[x]), "ready, and made whole");
                    owes += int256(pay[x]);
                }
            }
            if (othersReady) assertLe(owner, -owes, "breaking costs its owner every other haulier's payment");
        }
    }

    function test_one_leg() public {
        _search(1, false);
    }

    function test_two_legs() public {
        _search(2, false);
    }

    function test_three_legs_first_part() public {
        _search(3, false, 0, 3);
    }

    function test_three_legs_second_part() public {
        _search(3, false, 1, 3);
    }

    function test_three_legs_third_part() public {
        _search(3, false, 2, 3);
    }

    function test_one_account_ships_and_hauls_two_legs() public {
        _search(2, true);
    }

    function test_one_account_ships_and_hauls_three_legs_first_part() public {
        _search(3, true, 0, 3);
    }

    function test_one_account_ships_and_hauls_three_legs_second_part() public {
        _search(3, true, 1, 3);
    }

    function test_one_account_ships_and_hauls_three_legs_third_part() public {
        _search(3, true, 2, 3);
    }
}
