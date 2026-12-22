// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "./Base.sol";

/// One shipper, two hauliers, two legs, and the steps up to the orders.
abstract contract SidesBase is Base {
    address s1;
    address h1;
    address h2;
    uint256 p0;
    uint256 p1;

    /// One shipper with 10 units on both legs, one truck on each. Prices 100 + 10*9/24 and 200 + 20*9/24.
    function setUp() public override {
        super.setUp();
        _plainLeg(24, 100, 10);
        _plainLeg(24, 200, 20);
        _create();
        (s1, h1, h2) = (_who("s1"), _who("h1"), _who("h2"));
    }

    function _simple() internal {
        _pledge(s1, 10, 3);
        _truck(h1, 0, 1);
        _truck(h2, 1, 1);
        _toOrders(_n(1, 1));
    }

    function _toOrders(uint256 n) internal {
        vm.warp(CLOSE);
        _state(n);
        vm.warp(OUTCOME);
        _place();
        (p0, p1) = (rd.priceOf(id, 0), rd.priceOf(id, 1));
    }

    function _end() internal {
        vm.warp(COMMIT + 1);
        _claimAll();
        assertEq(_bal(address(rd)), 0, "tokens in, tokens out");
    }

    function _change(address who) internal view returns (int256) {
        return int256(_bal(who)) - int256(PURSE);
    }
}
