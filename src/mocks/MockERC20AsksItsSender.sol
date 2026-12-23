// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

interface ISender {
    function sending(address to, uint256 value) external returns (bool);
}

/// @notice An ERC-20 that asks the account the tokens leave, when that account has code, and moves them only on an
///         answer of true. An account with no code is not asked. The SDK's token report reads it on a chain
///         (`sdk/tests/token-report-e2e.test.ts`). Tests only.
contract MockERC20AsksItsSender is ERC20 {
    error Refused(address from);

    constructor() ERC20("Asks", "ASK") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && from.code.length != 0 && !ISender(from).sending(to, value)) revert Refused(from);
        super._update(from, to, value);
    }
}
