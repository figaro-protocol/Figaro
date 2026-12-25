// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Vm} from "forge-std/Vm.sol";
import {MockERC1271Wallet} from "src/mocks/MockERC1271Wallet.sol";

/// @notice Wallet code at a party's address, as the suites of the batch path
///         install it.
library WalletCode {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @dev Etch `MockERC1271Wallet` at `party` and have it validate
    ///      `authorization` for `digest`.
    function installWallet(address party, bytes32 digest, bytes memory authorization) internal {
        VM.etch(party, type(MockERC1271Wallet).runtimeCode);
        MockERC1271Wallet(party).approve(digest, authorization);
    }
}
