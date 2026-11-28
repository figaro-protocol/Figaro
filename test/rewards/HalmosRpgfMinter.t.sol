// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "forge-std/Test.sol";
import {RpgfMinter} from "src/rewards/RpgfMinter.sol";

/// @notice The one counter read the minter's constructor makes.
contract PeriodCountOnly {
    function periodCount() external pure returns (uint256) {
        return 256;
    }
}

/// @notice Test-only subclass exposing the ceiling's step, which
///         `_nextCeiling` applies to every period with a score.
contract RpgfMinterHarness is RpgfMinter {
    constructor(address counter_, uint256[] memory amounts)
        RpgfMinter(address(1), counter_, address(1), address(1), amounts, 1, 1)
    {}

    function stepCeiling(uint256 present, uint256 realized) external pure returns (uint256) {
        return _stepCeiling(present, realized);
    }
}

/// @title HalmosRpgfMinter — the ceiling's step, for all inputs
///
/// @notice One property of the step `max(r / 2, min(r, realized))`, kept at
///         one or above, over every present ceiling `r >= 1` and every
///         realized rate: the next ceiling never rises, never falls below
///         half the present one, never reaches zero, and equals the present
///         one when the period paid at least the present ceiling per unit.
///         The realized rate is `alloc / S`, a quotient of two symbolic
///         values that the solver cannot bound in time (a run with it timed
///         out at 600 s), so it enters here as its own symbolic input; the
///         quotient and the branch for `S = 0` are held by `RpgfMinterTest`
///         (`test_theCeilingFallsToTheRealizedRateWhenAPeriodShares`,
///         `test_anEmptyPeriodLeavesTheCeilingUnchanged`, `testFuzz_carryConserves`).
///         Halmos convention: `check_` prefix.
contract HalmosRpgfMinter is Test {
    function check_theCeilingNeverRisesNorFallsPastHalfNorReachesZero(uint256 present, uint256 realized) public {
        vm.assume(present >= 1);
        uint256[] memory amounts = new uint256[](1);
        amounts[0] = 1;
        RpgfMinterHarness h = new RpgfMinterHarness(address(new PeriodCountOnly()), amounts);
        uint256 next = h.stepCeiling(present, realized);
        assertLe(next, present, "never rises");
        assertGe(next, present / 2, "never falls below half, rounded down");
        assertGe(next, 1, "never reaches zero");
        if (realized >= present) assertEq(next, present, "unchanged while the ceiling binds");
        if (realized <= present && realized >= present / 2 && realized >= 1) {
            assertEq(next, realized, "the realized rate, within one step");
        }
    }
}
