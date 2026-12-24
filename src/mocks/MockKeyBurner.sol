// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {KeyRegistry} from "src/registries/KeyRegistry.sol";

/// @title MockKeyBurner — registers a key and withdraws its stake in one call (Foundry tests only)
/// @notice One transaction leaves the key registered under this contract and withdrawn, and the stake goes back
///         to the caller (`docs/DESIGN_DECISIONS.md` § 41).
contract MockKeyBurner {
    function burn(KeyRegistry registry, bytes32 kind, bytes32 key) external payable {
        registry.register{value: msg.value}(kind, key, "ipfs://burnt");
        registry.withdrawDeposit(kind, key);
        (bool ok,) = msg.sender.call{value: address(this).balance}("");
        require(ok, "refund");
    }

    receive() external payable {}
}
