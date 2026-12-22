// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import "src/core/kernel/FigaroCore.sol";
import "src/composability/RouteDeposits.sol";
import "src/mocks/MockPermitToken.sol";

/// @title HalmosRouteDeposits — symbolic proofs of what a route's deposits pull and give back
/// @notice A route of two legs, fixed in `setUp`. Each property holds for every entry Halmos can
///         form: the units, the legs, the least load, the time. The steps after the close (the
///         outcome, the orders, the signing, the commit, the claims on an order) are not here: they
///         are the subject of the Foundry tests beside this file.
///         `pledge` walks the eight places a leg can have, so the loop bound is raised above Halmos's
///         default of 2: no path is cut.
/// @custom:halmos --loop 9
contract HalmosRouteDeposits is Test {
    RouteDeposits internal rd;
    MockPermitToken internal token;
    bytes32 internal id;

    address internal constant SHIPPER = address(0x5111);
    address internal constant HAULIER = address(0x7A01);

    uint32 internal constant K0 = 24;
    uint32 internal constant K1 = 30;
    uint112 internal constant START0 = 1000;
    uint112 internal constant RISE0 = 400;
    uint112 internal constant START1 = 700;
    uint112 internal constant RISE1 = 700;
    uint256 internal constant TOPS = uint256(START0) + RISE0 + START1 + RISE1;

    uint64 internal constant CLOSE = 1000;
    uint64 internal constant OUTCOME_END = 2000;

    function setUp() public {
        vm.warp(1);
        token = new MockPermitToken();
        rd = new RouteDeposits(address(new FigaroCore()));

        RouteDeposits.Leg[] memory legs = new RouteDeposits.Leg[](2);
        legs[0] = RouteDeposits.Leg(K0, START0, RISE0, "leg-0", "First leg, a unit", new bytes32[](0), new bytes32[](0));
        legs[1] =
            RouteDeposits.Leg(K1, START1, RISE1, "leg-1", "Second leg, a unit", new bytes32[](0), new bytes32[](0));
        id = rd.createRoute(RouteDeposits.Route(address(token), CLOSE, OUTCOME_END, 3000, 4000, bytes32(0), 0, legs));

        token.mint(SHIPPER, type(uint128).max);
        token.mint(HAULIER, type(uint128).max);
        vm.prank(SHIPPER);
        token.approve(address(rd), type(uint256).max);
        vm.prank(HAULIER);
        token.approve(address(rd), type(uint256).max);
    }

    function _top(uint8 mask) internal pure returns (uint256 top) {
        if (mask & 1 != 0) top += uint256(START0) + RISE0;
        if (mask & 2 != 0) top += uint256(START1) + RISE1;
    }

    function _pledge(uint32 q, uint8 mask) internal returns (bool ok) {
        vm.prank(SHIPPER);
        (ok,) = address(rd).call(abi.encodeCall(rd.pledge, (id, q, mask, new bytes32[](0))));
    }

    function _truck(uint256 l, uint32 least) internal returns (bool ok) {
        vm.prank(HAULIER);
        (ok,) = address(rd).call(abi.encodeCall(rd.depositTruck, (id, l, least)));
    }

    /// The other properties say what follows a pledge that succeeds. This one fails if none can.
    function check_reach_aPledgeAndATruckSucceed() public {
        assert(_pledge(K0, 3));
        assert(_truck(1, K1));
    }

    /// A pledge pulls its units times the highest price of each leg it uses, and nothing else moves.
    function check_aPledgePullsItsLegsTops(uint32 q, uint8 mask) public {
        uint256 shipperBefore = token.balanceOf(SHIPPER);
        uint256 heldBefore = token.balanceOf(address(rd));
        if (!_pledge(q, mask)) return;
        uint256 deposit = uint256(q) * _top(mask);
        assert(token.balanceOf(SHIPPER) == shipperBefore - deposit);
        assert(token.balanceOf(address(rd)) == heldBefore + deposit);
        assert(rd.route(id).pledges == 1);
    }

    /// No pledge is larger than a truck of a leg it uses, uses no leg, or uses a leg the route has not.
    function check_aPledgeIsWithinItsLegs(uint32 q, uint8 mask) public {
        if (!_pledge(q, mask)) return;
        assert(q != 0 && mask != 0 && mask < 4);
        assert(mask & 1 == 0 || q <= K0);
        assert(mask & 2 == 0 || q <= K1);
    }

    /// A truck pulls its units times the sum of every leg's highest price.
    function check_aTruckPullsEveryLegsTop(uint256 l, uint32 least) public {
        uint256 haulierBefore = token.balanceOf(HAULIER);
        uint256 heldBefore = token.balanceOf(address(rd));
        if (!_truck(l, least)) return;
        assert(l < 2);
        uint256 k = l == 0 ? K0 : K1;
        assert(least != 0 && least <= k);
        assert(token.balanceOf(HAULIER) == haulierBefore - k * TOPS);
        assert(token.balanceOf(address(rd)) == heldBefore + k * TOPS);
    }

    /// Nothing enters from the close on.
    function check_nothingEntersFromTheClose(uint64 time, uint32 q, uint8 mask, uint256 l, uint32 least) public {
        vm.assume(time >= CLOSE);
        vm.warp(time);
        assert(!_pledge(q, mask));
        assert(!_truck(l, least));
    }

    /// No deposit leaves before the time for stating outcomes has ended.
    function check_nothingLeavesBeforeTheOutcomeEnds(uint64 time, uint32 q, uint8 mask, uint256 l, uint32 least)
        public
    {
        bool pledged = _pledge(q, mask);
        bool deposited = _truck(l, least);
        vm.assume(time < OUTCOME_END);
        vm.warp(time);
        uint256 held = token.balanceOf(address(rd));
        if (pledged) {
            (bool ok,) = address(rd)
                .call(
                    abi.encodeCall(
                        rd.claimPledge,
                        (id, 0, RouteDeposits.Pledge(SHIPPER, q, mask, keccak256(abi.encodePacked(new bytes32[](0)))))
                    )
                );
            assert(!ok);
        }
        if (deposited) {
            (bool ok,) = address(rd).call(abi.encodeCall(rd.claimTruck, (id, l, 0)));
            assert(!ok);
        }
        assert(token.balanceOf(address(rd)) == held);
    }

    /// With no outcome stated, a pledge comes back whole, once, whoever asks. A truck's deposit is held
    /// beside it, so a second claim would have tokens to take.
    function check_aPledgeWithNoPlaceComesBackWhole(uint32 q, uint8 mask, address anyone) public {
        uint256 before = token.balanceOf(SHIPPER);
        assert(_truck(0, K0));
        uint256 others = token.balanceOf(address(rd));
        if (!_pledge(q, mask)) return;
        vm.warp(OUTCOME_END);
        RouteDeposits.Pledge memory p =
            RouteDeposits.Pledge(SHIPPER, q, mask, keccak256(abi.encodePacked(new bytes32[](0))));
        vm.prank(anyone);
        rd.claimPledge(id, 0, p);
        assert(token.balanceOf(SHIPPER) == before);
        assert(token.balanceOf(address(rd)) == others);
        vm.prank(anyone);
        (bool again,) = address(rd).call(abi.encodeCall(rd.claimPledge, (id, 0, p)));
        assert(!again);
    }

    /// A pledge passed again with another shipper, other units or other legs is refused.
    function check_aPledgePassedWrongIsRefused(uint32 q, uint8 mask, address shipper, uint32 q2, uint8 mask2) public {
        if (!_pledge(q, mask)) return;
        vm.assume(shipper != SHIPPER || q2 != q || mask2 != mask);
        vm.warp(OUTCOME_END);
        (bool ok,) = address(rd)
            .call(
                abi.encodeCall(
                    rd.claimPledge,
                    (id, 0, RouteDeposits.Pledge(shipper, q2, mask2, keccak256(abi.encodePacked(new bytes32[](0)))))
                )
            );
        assert(!ok);
    }

    /// With no outcome stated, a truck's deposit comes back whole, once, whoever asks. A pledge's deposit is
    /// held beside it, so a second claim would have tokens to take.
    function check_aTruckThatDoesNotRunComesBackWhole(uint256 l, uint32 least, address anyone) public {
        uint256 before = token.balanceOf(HAULIER);
        assert(_pledge(K0, 3));
        uint256 others = token.balanceOf(address(rd));
        if (!_truck(l, least)) return;
        vm.warp(OUTCOME_END);
        vm.prank(anyone);
        rd.claimTruck(id, l, 0);
        assert(token.balanceOf(HAULIER) == before);
        assert(token.balanceOf(address(rd)) == others);
        vm.prank(anyone);
        (bool again,) = address(rd).call(abi.encodeCall(rd.claimTruck, (id, l, 0)));
        assert(!again);
    }

    /// A truck nobody deposited gives nothing, and it is the route that refuses, not the token.
    function check_noTruckNoClaim(uint256 l, uint256 j, uint64 time) public {
        vm.warp(time);
        (bool ok, bytes memory why) = address(rd).call(abi.encodeCall(rd.claimTruck, (id, l, j)));
        assert(!ok);
        assert(bytes4(why) == RouteDeposits.WrongTime.selector || bytes4(why) == RouteDeposits.NothingToClaim.selector);
    }
}
