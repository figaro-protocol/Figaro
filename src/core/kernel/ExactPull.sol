// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title ExactPull — the pull of a bond, exact or refused
/// @custom:security-contact figarosecurity@gmail.com
/// @notice The one definition of how tokens enter `FigaroCore` and
///         `FigaroBatchVerifier`. Each inherits it, so each holds its own compiled
///         copy and pulls into its own balance: no state, no external function, no
///         call between the two.
abstract contract ExactPull {
    using SafeERC20 for IERC20;

    error FeeOnTransferDetected();

    /// @dev Pull exactly `amount` from `from`. Reverts unless this contract's
    ///      balance grows by exactly `amount`. A fee-on-transfer token is refused
    ///      as the bond comes in, and so is a share-based rebasing token whose transfer rounds
    ///      down (a stETH transfer can deliver a unit or two less). A rebase after the
    ///      pull happens outside this transfer and is not seen. A
    ///      downward rebase leaves the contract's pooled balance in that token
    ///      short, and the payout that runs it dry reverts on the transfer
    ///      out; an upward rebase strands the surplus, since nothing sweeps it.
    ///      The token is the parties' choice; a non-rebasing wrapper keeps the bond.
    function _pullExact(IERC20 token, address from, uint256 amount) internal {
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(from, address(this), amount);
        if (token.balanceOf(address(this)) - before != amount) {
            revert FeeOnTransferDetected();
        }
    }
}
