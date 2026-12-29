// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {KeyRegistry} from "src/registries/KeyRegistry.sol";

/// @title MockKeyBurner — registers a key and asks for its stake back in one call (Foundry tests only)
/// @notice One transaction leaves the key registered under this contract and withdrawn. `burn` then tries to
///         claim the stake in the same call, which the registry refuses while the wait runs; `claim` pays it to
///         the caller after the wait (`docs/DESIGN_DECISIONS.md` § 41).
contract MockKeyBurner {
    function burn(KeyRegistry registry, bytes32 kind, bytes32 key) external payable {
        registry.register{value: msg.value}(kind, key, "ipfs://burnt");
        registry.requestWithdrawal(kind, key);
        registry.withdraw(kind, key, msg.sender);
    }

    function requestOnly(KeyRegistry registry, bytes32 kind, bytes32 key) external payable {
        registry.register{value: msg.value}(kind, key, "ipfs://burnt");
        registry.requestWithdrawal(kind, key);
    }

    function claim(KeyRegistry registry, bytes32 kind, bytes32 key) external {
        registry.withdraw(kind, key, msg.sender);
    }

    receive() external payable {}
}
