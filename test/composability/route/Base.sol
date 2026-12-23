// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {MockERC20} from "src/mocks/MockERC20.sol";
import {RouteDeposits} from "src/composability/RouteDeposits.sol";

/// What a client keeps off the chain (the entries, the orders, the signatures), and one helper for each step.
abstract contract Base is Test {
    using CommitmentTypes for CommitmentTypes.Commitment;

    FigaroCore core;
    MockERC20 token;
    RouteDeposits rd;

    RouteDeposits.Route route; // legs are pushed one by one
    bytes32 id;
    bytes32[] legData; // the data hashes a shipper gives for one leg

    RouteDeposits.Pledge[] ps;
    bytes32[][] datas;
    // By process: 16 times the pledge's number, plus the piece's.
    uint256[] procs;
    mapping(uint256 p => mapping(uint256 o => CommitmentTypes.Commitment)) ord;
    mapping(uint256 p => uint256) count;
    mapping(address => uint256) pk;
    uint256 people;

    uint256 constant T0 = 1_800_000_000;
    uint256 constant CLOSE = T0 + 1 days;
    uint256 constant OUTCOME = T0 + 2 days;
    uint256 constant SIGN = T0 + 3 days;
    uint256 constant COMMIT = T0 + 4 days;
    uint256 constant PURSE = 1e18;

    function _token() internal virtual returns (address) {
        return address(new MockERC20("Test", "TST"));
    }

    function setUp() public virtual {
        vm.warp(T0);
        core = new FigaroCore();
        token = MockERC20(_token());
        rd = new RouteDeposits(address(core));
    }

    // ── People ────────────────────────────────────────────────────

    function _who(string memory name) internal returns (address a) {
        uint256 key;
        (a, key) = makeAddrAndKey(name);
        if (pk[a] != 0) return a;
        pk[a] = key;
        token.mint(a, PURSE);
        vm.startPrank(a);
        token.approve(address(core), type(uint256).max);
        token.approve(address(rd), type(uint256).max);
        vm.stopPrank();
    }

    function _new() internal returns (address) {
        return _who(string.concat("p", vm.toString(people++)));
    }

    // ── The route ─────────────────────────────────────────────────

    /// The real agreement `reefer-carriage`: the leaves, keys and data hashes the SDK computes for it, from the fixture
    /// `sdk/tests/routeDepositsParity.test.ts` holds to the repository's clauses and agreement.
    function _reeferLeg(uint32 k, uint112 start, uint112 rise, string memory itemId, string memory name) internal {
        string memory json = vm.readFile("test/fixtures/route-agreement-vectors.json");
        route.commerceKey = vm.parseJsonBytes32(json, ".commerceKey");
        legData = vm.parseJsonBytes32Array(json, ".dataHashes");
        route.legs
            .push(
                RouteDeposits.Leg(
                    k,
                    start,
                    rise,
                    itemId,
                    name,
                    vm.parseJsonBytes32Array(json, ".fixedLeaves"),
                    vm.parseJsonBytes32Array(json, ".keys")
                )
            );
    }

    /// A leg with made-up leaves of the same number, for the tests that do not compare with the SDK.
    function _plainLeg(uint32 k, uint112 start, uint112 rise) internal {
        bytes32[] memory leaves = new bytes32[](6);
        for (uint256 x; x < 6; ++x) {
            leaves[x] = keccak256(abi.encode("leaf", x));
        }
        bytes32[] memory keys = new bytes32[](4);
        (keys[0], keys[1], keys[2], keys[3]) =
        (keccak256("cold"), keccak256("geo"), keccak256("law"), keccak256("forum"));
        delete legData;
        legData.push(keccak256("cold data"));
        legData.push(keccak256("geo data"));
        legData.push(keccak256("law data"));
        legData.push(keccak256("forum data"));
        route.commerceKey = keccak256("commerce");
        string memory n = vm.toString(route.legs.length);
        route.legs
            .push(
                RouteDeposits.Leg(
                    k, start, rise, string.concat("leg-", n), string.concat("Leg ", n, " TEU"), leaves, keys
                )
            );
    }

    function _create() internal {
        route.token = address(token);
        (route.closeAt, route.outcomeEnd) = (uint64(CLOSE), uint64(OUTCOME));
        (route.signEnd, route.commitEnd) = (uint64(SIGN), uint64(COMMIT));
        id = rd.createRoute(route);
    }

    // ── The steps ─────────────────────────────────────────────────

    function _pledge(address who, uint32 q, uint8 mask) internal returns (uint256 i) {
        bytes32[] memory d = _dataFor(mask);
        vm.prank(who);
        i = rd.pledge(id, q, mask, d);
        ps.push(RouteDeposits.Pledge(who, q, mask, keccak256(abi.encodePacked(d))));
        datas.push(d);
    }

    function _dataFor(uint8 mask) internal view returns (bytes32[] memory d) {
        uint256 n;
        for (uint256 l; l < 8; ++l) {
            n += mask >> l & 1;
        }
        d = new bytes32[](n * legData.length);
        for (uint256 x; x < d.length; ++x) {
            d[x] = legData[x % legData.length];
        }
    }

    function _truck(address who, uint256 l, uint32 least) internal returns (uint256) {
        vm.prank(who);
        return rd.depositTruck(id, l, least);
    }

    function _n(uint256 a, uint256 b) internal pure returns (uint256) {
        return a | b << 32;
    }

    function _state(uint256 n) internal {
        rd.stateOutcome(id, n, _takers(n), 0, ps);
    }

    /// The outcome is refused, for this reason.
    function _refuse(bytes memory why, uint256 n) internal {
        uint256 takers = _takers(n);
        vm.expectRevert(why);
        rd.stateOutcome(id, n, takers, 0, ps);
    }

    function _why(bytes4 e) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(e);
    }

    function _doesNotWork(uint256 l) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(RouteDeposits.DoesNotWork.selector, l);
    }

    /// The first truck of each leg that accepts the last load, found off the chain. The last truck deposited when none does.
    function _takers(uint256 n) internal view returns (uint256 takers) {
        uint256[8] memory load;
        for (uint256 i; i < ps.length; ++i) {
            bool room = true;
            for (uint256 l; l < route.legs.length; ++l) {
                if (ps[i].mask >> l & 1 == 1 && load[l] + ps[i].q > uint32(n >> (32 * l)) * route.legs[l].k) {
                    room = false;
                }
            }
            for (uint256 l; l < 8 && room; ++l) {
                if (ps[i].mask >> l & 1 == 1) load[l] += ps[i].q;
            }
        }
        for (uint256 l; l < route.legs.length; ++l) {
            uint256 nl = uint32(n >> (32 * l));
            uint256 there = _truckCount(l);
            if (nl == 0) continue;
            uint256 t = nl - 1;
            for (; t + 1 < there; ++t) {
                (, uint32 least,) = rd.trucks(id, l, t);
                if (load[l] >= (nl - 1) * uint256(route.legs[l].k) + least) break;
            }
            takers |= t << (32 * l);
        }
    }

    /// Make the orders, and read them from the events as a client would.
    function _place() internal {
        vm.recordLogs();
        rd.place(id, route, 0, ps, datas);
        _readOrders();
    }

    function _readOrders() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 x; x < logs.length; ++x) {
            if (logs[x].topics[0] != RouteDeposits.OrderMade.selector) continue;
            uint256 i = uint256(logs[x].topics[2]);
            if (count[i] == 0) procs.push(i);
            (uint256 o, CommitmentTypes.Commitment memory c) =
                abi.decode(logs[x].data, (uint256, CommitmentTypes.Commitment));
            ord[i][o] = c;
            if (o + 1 > count[i]) count[i] = o + 1;
        }
    }

    function _sig(address who, CommitmentTypes.Commitment memory c) internal view returns (bytes memory) {
        bytes32 digest = CommitmentTypes.rootProcessId(core.DOMAIN_SEPARATOR(), c.hashStruct());
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk[who], digest);
        return abi.encodePacked(r, s, v);
    }

    function _process(uint256 i)
        internal
        view
        returns (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h)
    {
        cs = new CommitmentTypes.Commitment[](count[i]);
        (b, h) = (new bytes[](count[i]), new bytes[](count[i]));
        for (uint256 o; o < cs.length; ++o) {
            cs[o] = ord[i][o];
            b[o] = _sig(cs[o].buyer, cs[o]);
            h[o] = _sig(cs[o].seller, cs[o]);
        }
    }

    function _signShipper(uint256 i) internal {
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b,) = _process(i);
        vm.prank(cs[0].buyer);
        rd.handInShipper(id, i, cs, b);
    }

    function _signHaulier(uint256 i, uint256 o) internal {
        RouteDeposits.Signed[] memory xs = new RouteDeposits.Signed[](1);
        CommitmentTypes.Commitment memory c = ord[i][o];
        xs[0] = RouteDeposits.Signed(i, o, c, _sig(c.seller, c), _hashes(i));
        vm.prank(c.seller);
        rd.handInHaulier(id, xs);
    }

    function _signAll(uint256 i) internal {
        _signShipper(i);
        for (uint256 o; o < count[i]; ++o) {
            _signHaulier(i, o);
        }
    }

    function _commit(uint256 i) internal returns (bool) {
        (CommitmentTypes.Commitment[] memory cs, bytes[] memory b, bytes[] memory h) = _process(i);
        return rd.commitProcess(id, i, cs, b, h);
    }

    /// Straight in the Core, by nobody in particular, bonded from the parties' own wallets.
    function _commitInCore(uint256 i, uint256 o) internal {
        CommitmentTypes.Commitment memory c = ord[i][o];
        core.commit(c, _sig(c.buyer, c), _sig(c.seller, c));
    }

    function _processId(uint256 i) internal view returns (bytes32) {
        return CommitmentTypes.rootProcessId(core.DOMAIN_SEPARATOR(), ord[i][0].hashStruct());
    }

    function _orderStatus(uint256 i, uint256 o) internal view returns (uint8) {
        return core.orderStatus(CommitmentTypes.orderHashOf(_processId(i), ord[i][o].hashStruct()));
    }

    function _resolve(uint256 i) internal {
        uint256 n; // the orders that are in the Core: the first ones
        while (n < count[i] && _orderStatus(i, n) == 1) ++n;
        CommitmentTypes.Commitment[] memory cs = new CommitmentTypes.Commitment[](n);
        for (uint256 o; o < n; ++o) {
            cs[o] = ord[i][o];
        }
        bytes32 processId = _processId(i);
        vm.prank(cs[0].buyer);
        core.resolveProcess(processId, cs);
    }

    function _claim(uint256 i, uint256 o, bool haulier) internal {
        rd.claimOrder(id, i, o, _orders(i), haulier);
    }

    function _orders(uint256 p) internal view returns (CommitmentTypes.Commitment[] memory cs) {
        cs = new CommitmentTypes.Commitment[](count[p]);
        for (uint256 o; o < cs.length; ++o) {
            cs[o] = ord[p][o];
        }
    }

    /// The struct hashes of the orders of process `p`, which a haulier passes with its own order.
    function _hashes(uint256 p) internal view returns (bytes32[] memory hs) {
        hs = new bytes32[](count[p]);
        for (uint256 o; o < hs.length; ++o) {
            hs[o] = ord[p][o].hashStruct();
        }
    }

    /// Everything anyone can still claim, called by a stranger; what is refused is refused.
    function _claimAll() internal {
        for (uint256 i; i < ps.length; ++i) {
            try rd.claimPledge(id, i, ps[i]) {} catch {}
        }
        for (uint256 x; x < procs.length; ++x) {
            CommitmentTypes.Commitment[] memory cs = _orders(procs[x]);
            for (uint256 o; o < cs.length; ++o) {
                try rd.claimOrder(id, procs[x], o, cs, false) {} catch {}
                try rd.claimOrder(id, procs[x], o, cs, true) {} catch {}
            }
        }
        for (uint256 l; l < route.legs.length; ++l) {
            for (uint256 j; j < _truckCount(l); ++j) {
                try rd.claimTruck(id, l, j) {} catch {}
            }
        }
    }

    function _truckCount(uint256 l) internal view returns (uint256) {
        return rd.route(id).trucks >> (32 * l) & type(uint32).max;
    }

    function _standing() internal view returns (uint256 n, uint256 loads, uint256 carried) {
        RouteDeposits.State memory s = rd.route(id);
        (n, loads, carried) = (s.n, s.loads, s.carried);
    }

    function _standingTakers() internal view returns (uint256 t) {
        t = rd.route(id).takers;
    }

    function _bal(address a) internal view returns (uint256) {
        return token.balanceOf(a);
    }
}
