// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @notice The calls a contract with an owner, a pause or an upgrade path
///         answers. A test sends each to a contract that has none of the
///         three, and every one must fail.
library AdminProbes {
    /// @dev `account` is the address ownership would move to, `implementation`
    ///      the address an upgrade would name.
    function ownerPauseUpgrade(address account, address implementation) internal pure returns (bytes[9] memory) {
        return [
            abi.encodeWithSignature("owner()"),
            abi.encodeWithSignature("transferOwnership(address)", account),
            abi.encodeWithSignature("renounceOwnership()"),
            abi.encodeWithSignature("pause()"),
            abi.encodeWithSignature("unpause()"),
            abi.encodeWithSignature("paused()"),
            abi.encodeWithSignature("upgradeTo(address)", implementation),
            abi.encodeWithSignature("upgradeToAndCall(address,bytes)", implementation, bytes("")),
            abi.encodeWithSignature("setDeposit(uint256)", 0)
        ];
    }
}
