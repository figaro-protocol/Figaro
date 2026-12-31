// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {VmSafe} from "forge-std/Vm.sol";

/// @notice The accounts anvil derives from its default mnemonic, by index.
///         The devnet scripts mint test tokens to them.
library AnvilAccounts {
    /// @dev Anvil's default mnemonic.
    string internal constant DEFAULT_MNEMONIC = "test test test test test test test test test test test junk";

    /// @dev anvil[0..19], derived by `vm`, the caller's cheatcodes.
    function first20(VmSafe vm) internal pure returns (address[20] memory accounts) {
        for (uint32 i = 0; i < 20; i++) {
            accounts[i] = vm.addr(vm.deriveKey(DEFAULT_MNEMONIC, i));
        }
    }
}
