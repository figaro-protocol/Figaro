// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";

/// Any function at any time, by anyone, in any order; most of the time one that fits the hour.
contract Handler is Base {
    uint256 public made; // orders committed through the contract
    uint256 public marked; // commits that marked a side
    uint256 public missing; // orders that ended outside the Core

    constructor() {
        super.setUp();
        _plainLeg(4, 100, 100);
        _plainLeg(6, 50, 20);
        _create();
        for (uint256 x; x < 6; ++x) {
            _new();
        }
    }

    function setUp() public override {}

    function _person(uint256 s) internal returns (address) {
        return _who(string.concat("p", vm.toString(s % 6)));
    }

    function act(uint256 s) external {
        vm.warp(block.timestamp + s % 3 hours);
        s = uint256(keccak256(abi.encode(s)));
        uint256 hour = block.timestamp < CLOSE ? 0 : block.timestamp < OUTCOME ? 1 : block.timestamp < SIGN ? 2 : 3;
        uint256 what = s % 5 == 0 ? (s >> 8) % 11 : hour == 0 ? (s >> 8) % 2 : hour == 1 ? 2 : 3 + (s >> 8) % 8;
        s >>= 16;
        uint256 i = procs.length == 0 ? 0 : procs[(s >> 8) % procs.length];
        uint256 o = count[i] == 0 ? 0 : (s >> 16) % count[i];
        if (what == 0) _pledge(_person(s), uint32(1 + (s >> 8) % 4), uint8(1 + (s >> 16) % 3));
        if (what == 1) _truck(_person(s), s >> 8 & 1, uint32(1 + (s >> 16) % 2));
        if (what == 2) _state(_n((s >> 8) % 4, (s >> 16) % 4));
        if (what == 3 && procs.length == 0) _place();
        if (what == 4 || what == 10) {
            for (uint256 x; x < procs.length; ++x) {
                if ((s >> x) & 1 == 1) try this.sign(procs[x], s) {} catch {}
            }
        }
        if (what == 5 || what == 6) {
            for (uint256 x; x < procs.length; ++x) {
                try this.commit(procs[x]) {} catch {}
            }
        }
        if (what == 7) _commitInCore(i, o);
        if (what == 8) {
            vm.prank(_person(s));
            token.approve(address(core), (s >> 8) % 2 == 0 ? (s >> 16) % 5000 : type(uint256).max);
        }
        if (what == 9) {
            if (s & 1 == 0) _claim(i, o, s & 2 == 0);
            else if (s & 2 == 0) rd.claimPledge(id, i / 16, ps[i / 16]);
            else rd.claimTruck(id, s >> 3 & 1, (s >> 4) % 4);
        }
    }

    function commit(uint256 i) external {
        if (_commit(i)) made += count[i];
        else ++marked;
    }

    function sign(uint256 i, uint256 s) external {
        if (s >> 90 & 3 != 0) _signShipper(i);
        for (uint256 o; o < count[i]; ++o) {
            if (s >> (100 + o) & 7 != 0) _signHaulier(i, o);
        }
    }

    /// Whatever happened, everything can be claimed afterwards and nothing is left; and no token was made or lost.
    function finish() external {
        vm.warp(COMMIT + 1);
        (,, uint256 carried) = _standing();
        if (carried > 0) _place();
        _claimAll();
        for (uint256 x; x < procs.length; ++x) {
            for (uint256 o; o < count[procs[x]]; ++o) {
                if (_orderStatus(procs[x], o) == 0) ++missing;
            }
        }
        assertEq(_bal(address(rd)), 0, "tokens in, tokens out");
        uint256 sum = _bal(address(core));
        for (uint256 x; x < 6; ++x) {
            sum += _bal(_person(x));
        }
        assertEq(sum, 6 * PURSE);
    }

    /// No leg is oversold, whatever stands.
    function check() external view {
        (uint256 n, uint256 loads,) = _standing();
        assertLe(loads & type(uint32).max, (n & type(uint32).max) * 4);
        assertLe(loads >> 32, (n >> 32) * 6);
    }
}

contract InvariantTest is Test {
    Handler handler;

    function setUp() public {
        handler = new Handler();
        targetContract(address(handler));
        bytes4[] memory only = new bytes4[](1);
        only[0] = Handler.act.selector;
        targetSelector(FuzzSelector(address(handler), only));
    }

    function invariant_no_leg_oversold() public view {
        handler.check();
    }

    function afterInvariant() public {
        handler.finish();
        emit log_named_uint("orders committed", handler.made());
        emit log_named_uint("commits that marked a side", handler.marked());
        emit log_named_uint("orders outside the Core", handler.missing());
    }

    /// The same walk with fixed seeds, to show that it reaches the late phases.
    function test_walk_reaches_the_end() public {
        for (uint256 r; r < 12; ++r) {
            uint256 snap = vm.snapshotState();
            for (uint256 x; x < 150; ++x) {
                try handler.act(uint256(keccak256(abi.encode(r, x)))) {} catch {}
            }
            handler.finish();
            (uint256 a, uint256 b, uint256 c) = (handler.made(), handler.marked(), handler.missing());
            vm.revertToState(snap);
            emit log_named_string(
                "committed, marked, outside", string.concat(vm.toString(a), " ", vm.toString(b), " ", vm.toString(c))
            );
        }
    }
}
