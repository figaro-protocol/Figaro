// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title IFlorinMinter
/// @dev DISCLAIMER: This interface is provided as-is, without warranty of any kind, express or implied. No liability is accepted for loss, damages, or bugs. Use at your own risk.
interface IFlorinMinter {
    /// @notice `FlorinToken.mint`: mint `amount` to `to`, within the caller's cap.
    /// @param to     The wallet that receives the florins.
    /// @param amount The amount minted, in florin-wei.
    function mint(address to, uint256 amount) external;
}
