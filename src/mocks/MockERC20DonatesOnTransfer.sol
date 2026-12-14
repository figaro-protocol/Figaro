// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice ERC20 whose `transferFrom` delivers the amount and then mints one
///         wei more to the recipient, as a token whose transfer hook donates
///         would. The recipient's balance grows by more than the amount pulled.
contract MockERC20DonatesOnTransfer is ERC20 {
    /// @notice When set, only a transfer from this wallet donates.
    address public donatesOnlyFrom;

    constructor(string memory name, string memory symbol) ERC20(name, symbol) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setDonatesOnlyFrom(address from) external {
        donatesOnlyFrom = from;
    }

    /// @dev The ordinary transfer, then a donation of one wei to `to`.
    function transferFrom(address from, address to, uint256 amount) public virtual override returns (bool) {
        bool ok = super.transferFrom(from, to, amount);
        if (donatesOnlyFrom == address(0) || donatesOnlyFrom == from) _mint(to, 1);
        return ok;
    }
}
