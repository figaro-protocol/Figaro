// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {MockERC20} from "./MockERC20.sol";

/// @notice An ERC-20 with six decimals — the USDC unit. FigaroCore's
///         arithmetic never reads `decimals()`; this pins that. Foundry
///         tests only.
contract MockERC20SixDecimals is MockERC20 {
    constructor(string memory name_, string memory symbol_) MockERC20(name_, symbol_) {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }
}
