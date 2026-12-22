// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {HalmosRouteDeposits} from "./HalmosRouteDeposits.t.sol";

/// The Halmos harness's ten properties, run by Foundry on drawn inputs: the same assertions, so a property
/// that Halmos proves on every input is also exercised on the compiled contract in the ordinary test run.
/// The inputs are drawn where a pledge or a truck succeeds, so each property reaches its assertions; the
/// refusals outside that range are Halmos's and the other route tests'.
contract RoutePropertiesTest is HalmosRouteDeposits {
    function _q(uint32 q) private pure returns (uint32) {
        return uint32(bound(q, 1, K0));
    }

    function _mask(uint8 mask) private pure returns (uint8) {
        return uint8(bound(mask, 1, 3));
    }

    function _l(uint256 l) private pure returns (uint256) {
        return bound(l, 0, 1);
    }

    function _least(uint32 least) private pure returns (uint32) {
        return uint32(bound(least, 1, K0));
    }

    function test_reach_aPledgeAndATruckSucceed() public {
        this.check_reach_aPledgeAndATruckSucceed();
    }

    function testFuzz_aPledgePullsItsLegsTops(uint32 q, uint8 mask) public {
        this.check_aPledgePullsItsLegsTops(_q(q), _mask(mask));
    }

    function testFuzz_aPledgeIsWithinItsLegs(uint32 q, uint8 mask) public {
        this.check_aPledgeIsWithinItsLegs(_q(q), _mask(mask));
    }

    function testFuzz_aTruckPullsEveryLegsTop(uint256 l, uint32 least) public {
        this.check_aTruckPullsEveryLegsTop(_l(l), _least(least));
    }

    function testFuzz_nothingEntersFromTheClose(uint64 time, uint32 q, uint8 mask, uint256 l, uint32 least) public {
        time = uint64(bound(time, CLOSE, type(uint64).max));
        this.check_nothingEntersFromTheClose(time, _q(q), _mask(mask), _l(l), _least(least));
    }

    function testFuzz_nothingLeavesBeforeTheOutcomeEnds(uint64 time, uint32 q, uint8 mask, uint256 l, uint32 least)
        public
    {
        time = uint64(bound(time, 0, OUTCOME_END - 1));
        this.check_nothingLeavesBeforeTheOutcomeEnds(time, _q(q), _mask(mask), _l(l), _least(least));
    }

    function testFuzz_aPledgeWithNoPlaceComesBackWhole(uint32 q, uint8 mask, address anyone) public {
        this.check_aPledgeWithNoPlaceComesBackWhole(_q(q), _mask(mask), anyone);
    }

    function testFuzz_aPledgePassedWrongIsRefused(uint32 q, uint8 mask, address shipper, uint32 q2, uint8 mask2)
        public
    {
        this.check_aPledgePassedWrongIsRefused(_q(q), _mask(mask), shipper, q2, mask2);
    }

    function testFuzz_aTruckThatDoesNotRunComesBackWhole(uint256 l, uint32 least, address anyone) public {
        this.check_aTruckThatDoesNotRunComesBackWhole(_l(l), _least(least), anyone);
    }

    function testFuzz_noTruckNoClaim(uint256 l, uint256 j, uint64 time) public {
        this.check_noTruckNoClaim(l, j, time);
    }

    /// Outside that range a pledge or a truck is refused, and each property that starts from one ends there.
    function test_a_refused_pledge_or_truck_ends_the_property() public {
        this.check_aPledgePullsItsLegsTops(0, 0);
        this.check_aPledgeIsWithinItsLegs(0, 0);
        this.check_aTruckPullsEveryLegsTop(2, 0);
        this.check_aPledgeWithNoPlaceComesBackWhole(0, 0, address(this));
        this.check_aPledgePassedWrongIsRefused(0, 0, address(this), 1, 1);
    }

    function test_a_refused_truck_ends_the_property() public {
        this.check_aTruckThatDoesNotRunComesBackWhole(2, 0, address(this));
    }
}
