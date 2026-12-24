// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {MockERC20} from "./MockERC20.sol";

/// @notice An ERC-20 with an issuer blocklist — the USDC shape. A transfer
///         from or to a blocked wallet reverts, so a blocked party's payout
///         leg reverts the whole resolution it sits in. Foundry tests only.
contract MockERC20Blocklist is MockERC20 {
    mapping(address => bool) public blocked;

    error Blocked(address wallet);

    constructor(string memory name_, string memory symbol_) MockERC20(name_, symbol_) {}

    function setBlocked(address wallet, bool isBlocked) external {
        blocked[wallet] = isBlocked;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (blocked[from]) revert Blocked(from);
        if (blocked[to]) revert Blocked(to);
        super._update(from, to, value);
    }
}
