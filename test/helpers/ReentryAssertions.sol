// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {MockReentrantToken} from "src/mocks/MockReentrantToken.sol";

/// @notice What a re-entry test reads from `MockReentrantToken` after the
///         outer call.
abstract contract ReentryAssertions is Test {
    /// @dev The token sent its armed call from inside a transfer, and the call
    ///      reverted with the guard's own error and no other data. Any other
    ///      cause of a revert fails the comparison.
    function _assertRefusedByTheGuard(MockReentrantToken token) internal view {
        assertTrue(token.reentryAttempted(), "the token must have attempted re-entry");
        assertTrue(token.reentryReverted(), "the call from inside the transfer reverted");
        assertEq(
            token.reentryRevertData(),
            abi.encodeWithSelector(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector),
            "it reverted with the guard's own error, and nothing else"
        );
    }
}
