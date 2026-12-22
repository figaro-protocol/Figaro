// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";

/// The whole life of a route on the real agreement reefer-carriage, against the real FigaroCore.
contract FlowTest is Base {
    address a;
    address b;
    address c;
    address d;
    address e;
    address late;
    address h1;
    address h2;
    address h3;
    address h4;
    address h5;

    string internal constant ORDER_FIXTURE = "test/fixtures/route-order-vectors.json";
    string recorded;
    uint256 recordedCount;

    function setUp() public override {
        super.setUp();
        _reeferLeg(24, 80e6, 15e6, "leg-0", "Rotterdam to Basel, TEU");
        _reeferLeg(24, 60e6, 10e6, "leg-1", "Basel to Milan, TEU");
        _create();
        (a, b, c, d, e) = (_who("a"), _who("b"), _who("c"), _who("d"), _who("e"));
        late = _who("late");
        (h1, h2, h3, h4, h5) = (_who("h1"), _who("h2"), _who("h3"), _who("h4"), _who("h5"));
    }

    function _enter() internal {
        _pledge(a, 10, 3);
        _pledge(b, 10, 3);
        _pledge(c, 8, 3); // places 20 to 27: across two trucks, cut at the same unit on both legs
        _pledge(d, 6, 1);
        _pledge(e, 12, 2);
        _pledge(late, 24, 3); // no room left: on no leg
        _truck(h1, 0, 20);
        _truck(h2, 0, 10); // needs 34 units: exactly there
        _truck(h3, 1, 20);
        _truck(h4, 1, 16);
        _truck(h5, 1, 1); // third truck of the leg: not needed
    }

    function test_whole_route() public {
        _enter();
        uint256[11] memory before;
        address[11] memory all = [a, b, c, d, e, late, h1, h2, h3, h4, h5];
        for (uint256 x; x < 11; ++x) {
            before[x] = PURSE; // the deposits were paid out of this
        }

        // The close. A worse outcome is stated first, and beaten.
        vm.warp(CLOSE);
        _state(_n(1, 1));
        (, uint256 loads, uint256 carried) = _standing();
        assertEq(loads, _n(20, 20));
        assertEq(carried, 40);
        _state(_n(2, 2));
        (, loads, carried) = _standing();
        assertEq(loads, _n(34, 40));
        assertEq(carried, 74);
        _refuse(_why(RouteDeposits.NotBetter.selector), _n(1, 1));

        vm.warp(OUTCOME);
        _place();
        assertEq(count[0], 2);
        assertEq(procs.length, 6);
        assertEq(count[32], 2); // the third pledge: two pieces of 4 units
        assertEq(count[33], 2);
        assertEq(count[80], 0);
        assertEq(_standingTakers(), _n(1, 1), "h4 asks 16 and comes before h5: exactly there");
        assertEq(ord[32][0].seller, h1);
        assertEq(ord[32][1].seller, h3);
        assertEq(ord[33][0].seller, h2);
        assertEq(ord[33][1].seller, h4);
        uint256 p0 = 80e6 + uint256(15e6) * 33 / 48;
        uint256 p1 = 60e6 + uint256(10e6) * 39 / 48;
        assertEq(rd.priceOf(id, 0), p0);
        assertEq(rd.priceOf(id, 1), p1);
        assertEq(ord[32][0].payment, 4 * p0);
        assertEq(ord[33][0].payment, 4 * p0);
        assertEq(ord[33][1].runningTotal, 4 * (p0 + p1));

        // Property 7: every order's fingerprint is the SDK's. The orders are held to a fixture here, and the fixture
        // to the SDK's `computeCheckoutHash` and sign gate in `sdk/tests/routeDepositsParity.test.ts`.
        for (uint256 x; x < procs.length; ++x) {
            _record(procs[x], p0, p1);
        }
        _compareWithFixture();
        for (uint256 x; x < procs.length; ++x) {
            _signAll(procs[x]);
        }
        vm.warp(SIGN);
        for (uint256 x; x < procs.length; ++x) {
            uint256 i = procs[x];
            assertTrue(_commit(i));
            for (uint256 o; o < count[i]; ++o) {
                assertEq(_orderStatus(i, o), 1);
            }
        }
        // Everything still here is a deposit of an entry without a place, and none of it is in an order.
        _claimAll();
        assertEq(_bal(address(rd)), 0, "tokens in, tokens out");

        // Each party has locked exactly the Core's bonds, no more.
        assertEq(before[0] - _bal(a), 2 * 10 * (p0 + p1));
        assertEq(_bal(late), PURSE);
        assertEq(_bal(h5), PURSE);

        for (uint256 x; x < procs.length; ++x) {
            _resolve(procs[x]);
        }
        assertEq(_bal(address(core)), 0);
        assertEq(_bal(a), PURSE - 10 * (p0 + p1));
        assertEq(_bal(c), PURSE - 8 * (p0 + p1));
        assertEq(_bal(h1), PURSE + 24 * p0);
        assertEq(_bal(h2), PURSE + 10 * p0);
        assertEq(_bal(h3), PURSE + 24 * p1);
        assertEq(_bal(h4), PURSE + 16 * p1);
        uint256 sum;
        for (uint256 x; x < 11; ++x) {
            sum += _bal(all[x]);
        }
        assertEq(sum, 11 * PURSE);
    }

    /// One process's orders, as the SDK needs them to build each agreement again: appended to `recorded`.
    function _record(uint256 i, uint256 p0, uint256 p1) internal {
        for (uint256 o; o < count[i]; ++o) {
            CommitmentTypes.Commitment memory x = ord[i][o];
            uint256 l = x.seller == h1 || x.seller == h2 ? 0 : 1;
            uint256 p = l == 0 ? p0 : p1;
            string memory follows = o == 0
                ? "[]"
                : string.concat(
                    '["',
                    vm.toString(CommitmentTypes.orderHashOf(_processId(i), CommitmentTypes.hashStruct(ord[i][o - 1]))),
                    '"]'
                );
            recorded = string.concat(
                recorded,
                ',\n  "o',
                vm.toString(recordedCount++),
                '": {"buyer": "',
                vm.toString(x.buyer),
                '", "seller": "',
                vm.toString(x.seller),
                '", "token": "',
                vm.toString(x.token)
            );
            recorded = string.concat(
                recorded,
                '", "itemId": "',
                route.legs[l].itemId,
                '", "name": "',
                route.legs[l].name,
                '", "units": "',
                vm.toString(x.payment / p),
                '", "price": "',
                vm.toString(p)
            );
            recorded = string.concat(
                recorded,
                '", "payment": "',
                vm.toString(x.payment),
                '", "runningTotal": "',
                vm.toString(x.runningTotal),
                '", "processId": "',
                vm.toString(x.processId),
                '", "salt": "',
                vm.toString(x.salt)
            );
            recorded = string.concat(
                recorded,
                '", "commitDeadline": "',
                vm.toString(x.commitDeadline),
                '", "checkoutHash": "',
                vm.toString(x.checkoutHash),
                '", "follows": ',
                follows,
                "}"
            );
        }
    }

    /// The orders this route made are the ones the fixture holds, byte for byte. `HARVEST_ROUTE_VECTORS=true` writes it
    /// again; `sdk/tests/routeDepositsParity.test.ts` then holds each order to the SDK's fingerprint and sign gate.
    function _compareWithFixture() internal {
        string memory json = string.concat('{\n  "orderCount": "', vm.toString(recordedCount), '"', recorded, "\n}\n");
        if (vm.envOr("HARVEST_ROUTE_VECTORS", false)) vm.writeFile(ORDER_FIXTURE, json);
        assertEq(keccak256(bytes(vm.readFile(ORDER_FIXTURE))), keccak256(bytes(json)), "the orders the fixture holds");
    }
}
