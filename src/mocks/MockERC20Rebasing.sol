// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {MockERC20} from "./MockERC20.sol";

/// @notice A rebasing ERC-20 — the stETH shape. Balances are shares scaled
///         by a multiplier the issuer moves with `rebase`; a transfer moves
///         the shares worth `amount` at the current multiplier. At a
///         multiplier of 1e18 every transfer is exact. Foundry tests only.
contract MockERC20Rebasing is MockERC20 {
    uint256 public multiplier = 1e18;
    uint256 public totalShares;
    mapping(address => uint256) public sharesOf;

    constructor() MockERC20("Rebasing", "RBS") {}

    function rebase(uint256 newMultiplier) external {
        multiplier = newMultiplier;
    }

    function totalSupply() public view override returns (uint256) {
        return totalShares * multiplier / 1e18;
    }

    function balanceOf(address who) public view override returns (uint256) {
        return sharesOf[who] * multiplier / 1e18;
    }

    /// @dev A mint comes from the zero address; the mock burns nothing.
    function _update(address from, address to, uint256 amount) internal override {
        uint256 shares = amount * 1e18 / multiplier;
        if (from == address(0)) {
            totalShares += shares;
        } else {
            require(sharesOf[from] >= shares, "RBS: balance");
            sharesOf[from] -= shares;
        }
        sharesOf[to] += shares;
        emit Transfer(from, to, amount);
    }
}
