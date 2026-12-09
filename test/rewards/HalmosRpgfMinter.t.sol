// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {RpgfMinter} from "src/rewards/RpgfMinter.sol";

/// @notice Test-only subclass exposing the release rule, which
///         `_finalizeThrough` applies to every period in order.
contract RpgfMinterHarness is RpgfMinter {
    constructor(uint256 reserve_, uint256 divisor_)
        RpgfMinter(address(1), address(1), address(1), address(1), reserve_, divisor_)
    {}

    function allocate(uint256 releasedSoFar, uint256 totalTally) external view returns (uint256) {
        return _allocate(releasedSoFar, totalTally);
    }
}

/// @title HalmosRpgfMinter — the release rule, for all inputs
///
/// @notice One property of the release `(reserve − released) / divisor`, or
///         zero for a period that counted no use, over every reserve, every
///         divisor of one or more, every amount already released up to the
///         reserve and every total tally: a release never exceeds what is left
///         of the reserve, so the sum released never passes the reserve; a
///         period with no use releases nothing; and the release is the same
///         for every total tally above zero, so it never depends on how much
///         use the period counted. The walk over 256 periods in order is held
///         by `RpgfMinterTest` (`testFuzz_allocationsNeverSumAboveTheReserve`,
///         `test_anEmptyPeriodChangesNothing`).
///         Halmos convention: `check_` prefix.
contract HalmosRpgfMinter is Test {
    function check_aReleaseNeverPassesTheReserveAndNeverReadsTheAmountOfUse(
        uint256 reserve,
        uint256 divisor,
        uint256 released,
        uint256 tallyA,
        uint256 tallyB
    ) public {
        vm.assume(reserve >= 1 && divisor >= 1 && released <= reserve);
        RpgfMinterHarness h = new RpgfMinterHarness(reserve, divisor);
        uint256 a = h.allocate(released, tallyA);
        assertLe(a, reserve - released, "never more than what is left");
        assertLe(released + a, reserve, "so the sum released stays within the reserve");
        if (tallyA == 0) assertEq(a, 0, "a period with no use releases nothing");
        if (tallyA != 0 && tallyB != 0) {
            assertEq(a, h.allocate(released, tallyB), "the same release whatever the amount of use");
        }
    }

    /// Reachability: the property above reads bounds only, which a release of
    /// zero would meet. On a path that succeeds, a period with use releases
    /// exactly a divisor-th of what is left: the bounds are met by the rule,
    /// not by a release that never happens.
    function check_reach_aPeriodWithUseReleasesTheRule(uint256 reserve, uint256 divisor, uint256 released) public {
        vm.assume(reserve >= 1 && divisor >= 1 && released <= reserve);
        RpgfMinterHarness h = new RpgfMinterHarness(reserve, divisor);
        (bool ok, bytes memory ret) = address(h).call(abi.encodeCall(RpgfMinterHarness.allocate, (released, 1)));
        assertTrue(ok, "the release is computed");
        assertEq(abi.decode(ret, (uint256)), (reserve - released) / divisor, "a divisor-th of what is left");
    }
}
