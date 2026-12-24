// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title MockForwarder — a contract that forwards a call (Foundry tests only)
/// @notice Stands in for anything that passes a call on with itself as `msg.sender`: a multisig, a batching relay,
///         or, etched at an account's address, the code an EIP-7702 delegation installs. It hands back the
///         target's answer or its revert data unchanged.
contract MockForwarder {
    function forward(address target, bytes calldata data) external returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return ret;
    }
}
