// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";

/// Whole routes made from a seed, checked against a model written apart from the contract, in plain arrays.
contract FuzzTest is Base {
    uint256 constant LEGS = 3;
    uint256 seed;
    uint256[LEGS] k;
    uint256[LEGS] start;
    uint256[LEGS] rise;
    address[][LEGS] hauliers;
    uint256[][LEGS] least;

    mapping(address => int256) want; // the change each party should see
    address[] parties;

    function _rand(uint256 n) internal returns (uint256) {
        seed = uint256(keccak256(abi.encode(seed)));
        return seed % n;
    }

    function _make(uint256 s) internal {
        seed = s;
        for (uint256 l; l < LEGS; ++l) {
            k[l] = 1 + _rand(8);
            start[l] = 1 + _rand(1000);
            rise[l] = _rand(start[l] + 1);
            _plainLeg(uint32(k[l]), uint112(start[l]), uint112(rise[l]));
        }
        _create();
        for (uint256 l; l < LEGS; ++l) {
            uint256 t = _rand(4);
            for (uint256 j; j < t; ++j) {
                address h = _new();
                parties.push(h);
                hauliers[l].push(h);
                least[l].push(1 + _rand(k[l]));
                _truck(h, l, uint32(least[l][j]));
            }
        }
        _morePledges(1 + _rand(9));
    }

    function _morePledges(uint256 many) internal {
        for (uint256 x; x < many; ++x) {
            uint8 mask = uint8(1 + _rand(7));
            uint256 most = 8;
            for (uint256 l; l < LEGS; ++l) {
                if (mask >> l & 1 == 1 && k[l] < most) most = k[l];
            }
            address p = _new();
            parties.push(p);
            _pledge(p, uint32(1 + _rand(most)), mask);
        }
    }

    // ── The model ─────────────────────────────────────────────────

    /// `RouteBest.fill`, and whether the outcome works.
    function _model(uint256[LEGS] memory n)
        internal
        view
        returns (bool works, uint256[LEGS] memory load, bool[] memory placed)
    {
        placed = new bool[](ps.length);
        for (uint256 i; i < ps.length; ++i) {
            bool room = true;
            for (uint256 l; l < LEGS; ++l) {
                if (ps[i].mask >> l & 1 == 1 && load[l] + ps[i].q > n[l] * k[l]) room = false;
            }
            placed[i] = room;
            for (uint256 l; l < LEGS && room; ++l) {
                if (ps[i].mask >> l & 1 == 1) load[l] += ps[i].q;
            }
        }
        works = true;
        for (uint256 l; l < LEGS; ++l) {
            if (n[l] > 0 && _taker(l, n[l], load[l]) == hauliers[l].length) works = false;
        }
    }

    /// `RouteWhole.taker`: the first truck from place n-1 on that accepts the last load; past the end when there is none.
    function _taker(uint256 l, uint256 n, uint256 load) internal view returns (uint256 t) {
        t = n - 1;
        while (t < hauliers[l].length && (load < (n - 1) * k[l] || least[l][t] > load - (n - 1) * k[l])) ++t;
    }

    function _pack(uint256[LEGS] memory x) internal pure returns (uint256) {
        return x[0] | x[1] << 32 | x[2] << 64;
    }

    /// Every outcome is stated, in order; the contract must agree with the model on each. Returns the best.
    function _stateAll() internal returns (uint256[LEGS] memory best, uint256 most) {
        uint256[LEGS] memory n;
        for (n[0] = 0; n[0] <= hauliers[0].length; ++n[0]) {
            for (n[1] = 0; n[1] <= hauliers[1].length; ++n[1]) {
                for (n[2] = 0; n[2] <= hauliers[2].length; ++n[2]) {
                    (bool works, uint256[LEGS] memory load,) = _model(n);
                    uint256 sum = load[0] + load[1] + load[2];
                    bool stands;
                    try rd.stateOutcome(id, _pack(n), _anyTakers(n), 0, ps) {} catch {}
                    (,, uint256 before) = _standing();
                    if (before > most) assertEq(before, sum, "a later taker may stand first");
                    try rd.stateOutcome(id, _pack(n), _takers(_pack(n)), 0, ps) {
                        stands = true;
                    } catch {}
                    if (before > most) stands = true; // stated with the right takers at once, or put right
                    assertEq(stands, works && sum > most, "the contract and the model agree");
                    if (stands) (best, most) = ([n[0], n[1], n[2]], sum);
                }
            }
        }
        (uint256 cn,, uint256 carried) = _standing();
        for (uint256 l; l < LEGS && most > 0; ++l) {
            (,, uint256 total) = _standing();
            (, uint256[LEGS] memory load,) = _model(best);
            uint256 t = _standingTakers() >> (32 * l) & type(uint32).max;
            assertEq(t, best[l] == 0 ? 0 : _taker(l, best[l], load[l]), "the first that accepts");
            assertGt(total, 0);
        }
        assertEq(cn, _pack(best));
        assertEq(carried, most);
    }

    /// Takers named at random, right or wrong.
    function _anyTakers(uint256[LEGS] memory n) internal returns (uint256 t) {
        for (uint256 l; l < LEGS; ++l) {
            if (n[l] > 0) t |= (n[l] - 1 + _rand(3)) << (32 * l);
        }
    }

    // ── Properties 1, 2, 5, 6, 8 and who is paid what ─────────────

    function testFuzz_whole_route(uint256 s) public {
        _make(s);
        vm.warp(CLOSE);
        (uint256[LEGS] memory n, uint256 most) = _stateAll();
        vm.warp(OUTCOME);
        if (most > 0) {
            _place();
            _checkPlaces(n);
            vm.warp(SIGN - 1);
            for (uint256 x; x < procs.length; ++x) {
                _play(procs[x]);
            }
        }
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(rd)), 0, "1: tokens in, tokens out");
        for (uint256 x; x < parties.length; ++x) {
            assertEq(
                int256(_bal(parties[x])) - int256(PURSE), want[parties[x]], "8: each party has what the rule gives"
            );
        }
    }

    /// Unit by unit: each unit of a pledge has its place on each leg, and a piece ends where any of its trucks does.
    function _checkPlaces(uint256[LEGS] memory n) internal view {
        (, uint256[LEGS] memory load, bool[] memory placed) = _model(n);
        uint256[LEGS] memory pos;
        uint256 seen;
        for (uint256 i; i < ps.length; ++i) {
            uint256 piece;
            uint256 from;
            for (uint256 u = 1; placed[i] && u <= ps[i].q; ++u) {
                bool cut = u == ps[i].q;
                for (uint256 l; l < LEGS; ++l) {
                    if (ps[i].mask >> l & 1 == 1 && (pos[l] + u) % k[l] == 0) cut = true;
                }
                if (!cut) continue;
                _checkPiece(i, 16 * i + piece++, u - from, [pos, load, n], from);
                ++seen;
                from = u;
            }
            for (uint256 l; l < LEGS && placed[i]; ++l) {
                if (ps[i].mask >> l & 1 == 1) pos[l] += ps[i].q;
            }
        }
        assertEq(procs.length, seen);
        for (uint256 l; l < LEGS; ++l) {
            assertEq(pos[l], load[l]);
            assertLe(load[l], n[l] * k[l], "2: no leg oversold");
        }
    }

    /// One piece: an order on each leg the pledge uses, on the truck its first unit falls in. `m`: the units before the
    /// pledge, the load and the trucks, each by leg.
    function _checkPiece(uint256 i, uint256 p, uint256 units, uint256[LEGS][3] memory m, uint256 from) internal view {
        uint256 o;
        uint256 running;
        for (uint256 l; l < LEGS; ++l) {
            if (ps[i].mask >> l & 1 == 0) continue;
            uint256 price = start[l] + rise[l] * (m[1][l] - 1) / (m[2][l] * k[l]);
            assertTrue(price >= start[l] && price <= start[l] + rise[l], "5: price within the curve");
            assertLe(start[l] + rise[l], 2 * price, "6: the deposit fits in the bond");
            uint256 truck = (m[0][l] + from) / k[l];
            if (truck == m[2][l] - 1) truck = _taker(l, m[2][l], m[1][l]);
            CommitmentTypes.Commitment memory c = ord[p][o++];
            running += units * price;
            assertEq(c.seller, hauliers[l][truck]);
            assertEq(c.buyer, ps[i].shipper);
            assertEq(c.payment, units * price, "5: one price");
            assertEq(c.runningTotal, running);
        }
        assertEq(count[p], o, "2: on all its legs or on none, one order a leg");
    }

    /// One process: who hands in, who withdraws its approval, who commits what, all from the seed.
    function _play(uint256 i) internal {
        uint256 n = count[i];
        bool shipper = _rand(4) != 0;
        bool[] memory haulier = new bool[](n);
        bool all = shipper;
        if (shipper) _signShipper(i);
        for (uint256 o; o < n; ++o) {
            haulier[o] = _rand(5) != 0;
            if (haulier[o]) _signHaulier(i, o);
        }
        uint256 inCore = _rand(4) == 0 ? 1 + _rand(n) : 0; // the first orders, committed directly
        for (uint256 o; o < inCore; ++o) {
            _commitInCore(i, o);
        }
        for (uint256 o = inCore; o < n; ++o) {
            all = all && haulier[o]; // one whose order is in the Core has nothing left to hand in
        }
        if (all && _rand(4) != 0) {
            address without = _rand(3) != 0 ? address(0) : _rand(2) == 0 ? ord[i][0].buyer : ord[i][_rand(n)].seller;
            if (without != address(0)) {
                vm.prank(without);
                token.approve(address(core), 0);
            }
            bool blamed;
            for (uint256 o = inCore; o < n; ++o) {
                if (ord[i][o].seller == without) (haulier[o], blamed) = (false, true);
                if (ord[i][o].buyer == without) (shipper, blamed) = (false, true);
            }
            assertEq(_commit(i), !blamed);
            if (!blamed) inCore = n;
            if (without != address(0)) {
                vm.prank(without);
                token.approve(address(core), type(uint256).max);
            }
        }
        // Section 5 of the spec.
        uint256 missing;
        uint256 owed;
        for (uint256 o; o < n; ++o) {
            if (!haulier[o]) ++missing;
            else if (o >= inCore) owed += ord[i][o].payment;
        }
        bool first = true;
        for (uint256 o; o < n; ++o) {
            CommitmentTypes.Commitment memory c = ord[i][o];
            assertEq(_orderStatus(i, o), o < inCore ? 1 : 0);
            int256 pay = o < inCore ? int256(0) : int256(c.payment);
            if (o < inCore) {
                want[c.buyer] -= int256(2 * c.payment);
                want[c.seller] -= int256(2 * c.runningTotal);
            }
            if (!shipper) {
                if (haulier[o]) (want[c.buyer], want[c.seller]) = (want[c.buyer] - pay, want[c.seller] + pay);
            } else if (haulier[o]) {
                if (missing > 0) want[c.seller] += pay;
            } else {
                want[c.buyer] += pay;
                want[c.seller] -= pay + int256(owed / missing + (first ? owed % missing : 0));
                first = false;
            }
        }
    }

    // ── Properties 3 and 4 ────────────────────────────────────────

    function testFuzz_later_pledges_change_no_earlier_place(uint256 s) public {
        _make(s);
        uint256 first = ps.length;
        uint256 snap = vm.snapshotState();
        vm.warp(CLOSE);
        (uint256[LEGS] memory n, uint256 most) = _stateAll();
        if (most == 0) return;
        vm.warp(OUTCOME);
        _place();
        Place[] memory places = _places(first, n);
        uint256[LEGS] memory price;
        for (uint256 l; l < LEGS; ++l) {
            price[l] = rd.priceOf(id, l);
        }
        vm.revertToState(snap);

        _morePledges(1 + s % 6);
        vm.warp(CLOSE);
        _state(_pack(n)); // 4: reverts if it no longer worked
        (,, uint256 carried) = _standing();
        assertGe(carried, most, "4: never fewer units");
        vm.warp(OUTCOME);
        _place();
        Place[] memory later = _places(first, n);
        assertEq(later.length, places.length);
        for (uint256 x; x < places.length; ++x) {
            assertEq(later[x].units, places[x].units, "3: the same pieces");
            // The last load can only move to a truck that came earlier: with more units, one of these accepts it.
            if (places[x].last) assertLe(later[x].truck, places[x].truck, "3: the taker, or an earlier one");
            else assertEq(later[x].truck, places[x].truck, "3: the same truck");
        }
        for (uint256 l; l < LEGS; ++l) {
            assertGe(rd.priceOf(id, l), price[l], "the price does change: it can only rise");
        }
    }

    struct Place {
        uint256 units;
        uint256 truck;
        bool last; // in the leg's last load
    }

    /// Units and truck of every order of the first pledges.
    function _places(uint256 first, uint256[LEGS] memory n) internal view returns (Place[] memory a) {
        a = new Place[](first * 9 * LEGS);
        for (uint256 z; z < a.length; ++z) {
            uint256 o = z % LEGS;
            uint256 p = 16 * (z / LEGS / 9) + z / LEGS % 9;
            if (o >= count[p]) continue;
            CommitmentTypes.Commitment memory c = ord[p][o];
            for (uint256 l; l < LEGS; ++l) {
                for (uint256 j; j < hauliers[l].length; ++j) {
                    if (hauliers[l][j] == c.seller) a[z] = Place(c.payment / rd.priceOf(id, l), j, j >= n[l] - 1);
                }
            }
        }
    }
}
