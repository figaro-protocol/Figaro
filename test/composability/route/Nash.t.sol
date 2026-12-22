// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";
import {FigaroCore as Core} from "src/core/kernel/FigaroCore.sol";

/// The Nash equilibria the contract must keep (`route-spec.md`, first section), with real balances from the start of
/// signing to the last claim, against the payoffs of `RouteWhole.lean` (hauliers) and `RouteSigning.lean` (shipper) with c, g, w and u at 0: those are values
/// from outside the contract.
contract NashTest is Base {
    // ── The proofs ────────────────────────────────────────────────

    /// `RouteWhole.haulier`; `rest` is its share of what the ready hauliers are paid.
    function _haulier(int256 p, int256 rest, bool me, bool s) internal pure returns (int256) {
        if (me) return p;
        return s ? -p - rest : int256(0);
    }

    function _shipper(int256[] memory p, bool[] memory h, bool me) internal pure returns (int256 x) {
        bool all = true;
        for (uint256 i; i < p.length; ++i) {
            all = all && h[i];
        }
        for (uint256 i; i < p.length; ++i) {
            if (me) x += all ? -p[i] : h[i] ? int256(0) : p[i];
            else x -= h[i] ? p[i] : int256(0);
        }
    }

    // ── 1. Signing ────────────────────────────────────────────────

    address ship;
    address[] haul; // by order
    int256[] pay; // by order

    function test_signing_one_haulier() public {
        _plainLeg(24, 100, 10);
        _create();
        ship = _new();
        _pledge(ship, 10, 1);
        _truck(_new(), 0, 1);
        _allCombinations(1);
    }

    /// Three legs, three different payments.
    function test_signing_three_hauliers() public {
        _plainLeg(24, 101, 10);
        _plainLeg(24, 200, 31);
        _plainLeg(24, 57, 23);
        _create();
        ship = _new();
        _pledge(ship, 7, 7);
        _truck(_new(), 0, 1);
        _truck(_new(), 1, 1);
        _truck(_new(), 2, 1);
        _allCombinations(1 | 1 << 32 | 1 << 64);
    }

    /// Where the contract and the spec's word "ready" part: a side that handed in and withdrew its approval is only found
    /// out by a commit, and no commit is tried while another side is missing. It is paid as a ready side. It never does
    /// better than a side that is ready, and pays as soon as all the others are.
    function test_DIFFERS_withdrawn_approval_is_not_seen_while_another_side_is_missing() public {
        _plainLeg(24, 100, 10);
        _create();
        ship = _new();
        address h = _new();
        _pledge(ship, 10, 1);
        _truck(h, 0, 1);
        vm.warp(CLOSE);
        _state(1);
        vm.warp(OUTCOME);
        _place();
        int256 p = int256(ord[0][0].payment);
        _signShipper(0);
        vm.prank(ship);
        token.approve(address(core), 0);
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(int256(_bal(ship)) - int256(PURSE), p); // the proof, neither ready: 0
        assertEq(int256(_bal(h)) - int256(PURSE), -p); // the proof, neither ready: 0
    }

    function _allCombinations(uint256 outcome) internal {
        vm.warp(CLOSE);
        _state(outcome);
        vm.warp(OUTCOME);
        _place();
        uint256 i = 0; // the process looked at
        uint256 n = count[i];
        for (uint256 o; o < n; ++o) {
            haul.push(ord[i][o].seller);
            pay.push(int256(ord[i][o].payment));
        }
        // way 0: a side that is not ready hands nothing in. way 1: it hands in and withdraws its approval to the Core.
        for (uint256 way; way < 2; ++way) {
            int256[][] memory got = new int256[][](1 << (n + 1)); // by combination: the hauliers, then the shipper
            for (uint256 set; set < got.length; ++set) {
                uint256 snap = vm.snapshotState();
                got[set] = _play(i, n, set, way);
                vm.revertToState(snap);
                _matchProof(n, set, got[set]);
            }
            // Each party alone switches its choice.
            for (uint256 set; set < got.length; ++set) {
                bool all = set == got.length - 1;
                for (uint256 x; x <= n; ++x) {
                    if (set >> x & 1 == 0) continue;
                    int256 ready = got[set][x];
                    int256 not = got[set ^ (1 << x)][x];
                    // Before counting the order's own payment, which only a committed process moves.
                    if (all) ready += x == n ? _sum() : -pay[x];
                    assertLe(not, ready, "not ready never pays more than ready");
                }
            }
        }
    }

    function _sum() internal view returns (int256 s) {
        for (uint256 o; o < pay.length; ++o) {
            s += pay[o];
        }
    }

    function _matchProof(uint256 n, uint256 set, int256[] memory got) internal view {
        bool[] memory h = new bool[](n);
        bool s = set >> n & 1 == 1;
        for (uint256 o; o < n; ++o) {
            h[o] = set >> o & 1 == 1;
        }
        (int256 missing, int256 owed) = (0, 0);
        for (uint256 o; o < n; ++o) {
            if (h[o]) owed += pay[o];
            else ++missing;
        }
        bool first = true;
        for (uint256 o; o < n; ++o) {
            int256 rest;
            if (!h[o]) {
                rest = owed / missing + (first ? owed % missing : int256(0));
                first = false;
            }
            assertEq(got[o], _haulier(pay[o], rest, h[o], s), "haulier, as in RouteWhole.lean");
        }
        assertEq(got[n], _shipper(pay, h, s), "shipper, as in RouteSigning.lean");
    }

    /// Bits 0 to n-1 of `set`: the hauliers that are ready; bit n: the shipper. Returns each party's balance at the end
    /// less its balance when signing starts, less the deposit it had here by then.
    function _play(uint256 i, uint256 n, uint256 set, uint256 way) internal returns (int256[] memory got) {
        got = new int256[](n + 1);
        for (uint256 x; x <= n; ++x) {
            address who = x == n ? ship : haul[x];
            got[x] = -int256(_bal(who)) - int256(_depositOf(i, x, n));
            if (way == 1 || set >> x & 1 == 1) {
                if (x == n) _signShipper(i);
                else _signHaulier(i, x);
            }
            if (way == 1 && set >> x & 1 == 0) {
                vm.prank(who);
                token.approve(address(core), 0);
            }
        }
        vm.warp(SIGN);
        try this.commit(i) {} catch {}
        bool all = set == (1 << (n + 1)) - 1;
        for (uint256 o; o < n; ++o) {
            assertEq(_orderStatus(i, o), all ? 1 : 0);
        }
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(rd)), 0);
        if (all) _resolve(i);
        for (uint256 x; x <= n; ++x) {
            got[x] += int256(_bal(x == n ? ship : haul[x]));
        }
    }

    function commit(uint256 i) external {
        _commit(i);
    }

    function _depositOf(uint256 i, uint256 x, uint256 n) internal view returns (uint256 d) {
        for (uint256 l; l < route.legs.length; ++l) {
            uint256 top = uint256(route.legs[l].start) + route.legs[l].rise;
            if (x == n) {
                if (ps[i].mask >> l & 1 == 1) d += ps[i].q * top;
                continue;
            }
            for (uint256 j; j < _truckCount(l); ++j) {
                (address h,,) = rd.trucks(id, l, j);
                if (h == haul[x]) d += route.legs[l].k * _tops();
            }
        }
    }

    function _tops() internal view returns (uint256 t) {
        for (uint256 l; l < route.legs.length; ++l) {
            t += uint256(route.legs[l].start) + route.legs[l].rise;
        }
    }

    // ── 2. The Core's two, untouched ──────────────────────────────

    /// Two pledges in three processes committed, one that is not, an entry without a place, trucks with room left. Then the same claims
    /// with the buyers resolving first, and with every process left open.
    function test_core_is_untouched() public {
        _plainLeg(24, 100, 10);
        _plainLeg(24, 200, 30);
        _create();
        _pledge(_new(), 20, 3);
        _pledge(_new(), 10, 3);
        _pledge(_new(), 5, 1);
        _pledge(_new(), 24, 2); // no place
        for (uint256 l; l < 2; ++l) {
            _truck(_new(), l, 1);
            _truck(_new(), l, 1);
        }
        vm.warp(CLOSE);
        _state(_n(2, 2));
        vm.warp(OUTCOME);
        _place();
        assertEq(procs.length, 4); // the second pledge in two pieces
        uint256[3] memory good = [uint256(0), 16, 17];

        // The same orders in the Core, without the route contract.
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < 3; ++i) {
            for (uint256 o; o < 2; ++o) {
                _commitInCore(good[i], o);
            }
        }
        bytes32 without = _resolveAll();
        vm.revertToState(snap);

        for (uint256 i; i < 3; ++i) {
            _signAll(good[i]);
        }
        _signHaulier(32, 0); // the shipper of the third does not sign
        vm.warp(SIGN);
        for (uint256 i; i < 3; ++i) {
            assertTrue(_commit(good[i]));
        }
        uint256 held = _bal(address(rd));
        assertGt(held, 0);

        snap = vm.snapshotState();
        (bytes32 open, uint256 left) = _claims();
        assertEq(left, 0);
        vm.revertToState(snap);

        assertEq(_resolveAll(), without, "the Core pays as it does without this contract");
        assertEq(_bal(address(rd)), held, "resolving moves nothing here");
        (bytes32 resolved, uint256 left2) = _claims();
        assertEq(resolved, open, "every amount owed is the same");
        assertEq(left2, 0);
    }

    /// The Core's payouts, order by order, as its events give them, and what left its balance.
    function _resolveAll() internal returns (bytes32 h) {
        uint256 before = _bal(address(core));
        vm.recordLogs();
        _resolve(0);
        _resolve(16);
        _resolve(17);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 seen;
        for (uint256 x; x < logs.length; ++x) {
            if (logs[x].emitter == address(core) || logs[x].emitter == address(token)) {
                h = keccak256(abi.encode(h, logs[x].topics, logs[x].data));
                if (logs[x].topics[0] == Core.OrderResolved.selector) ++seen;
            }
        }
        assertEq(seen, 6);
        h = keccak256(abi.encode(h, before - _bal(address(core))));
    }

    function _claims() internal returns (bytes32 h, uint256 left) {
        vm.warp(COMMIT + 1);
        vm.recordLogs();
        _claimAll();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 seen;
        for (uint256 x; x < logs.length; ++x) {
            if (logs[x].topics[0] != RouteDeposits.Paid.selector) continue;
            h = keccak256(abi.encode(h, logs[x].topics, logs[x].data));
            ++seen;
        }
        assertGe(seen, 4);
        left = _bal(address(rd));
    }
}
