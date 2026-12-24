// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title MockReenteringReceiver — an account that calls back when it is paid ether
/// @notice TEST-ONLY. The ether-side twin of `MockReentrantToken`: an account
///         whose receive hook makes the calls it was armed with, from inside
///         the transfer that pays it, and keeps whether each succeeded and
///         its whole revert data. It lets the outer call finish, so a test
///         reads both. A revert alone proves nothing, so a test compares the
///         revert data with the one error it expects. A test acts as this
///         account with `vm.prank`.
contract MockReenteringReceiver {
    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    Call[] internal armed;

    /// @notice How many times the receive hook ran.
    uint256 public innerCalls;
    /// @notice Whether the armed call at each index succeeded, the last time the hook ran.
    bool[] public succeeded;
    /// @notice The whole revert data of the armed call at each index, empty when it succeeded.
    bytes[] public revertData;

    /// @notice Add a call the receive hook makes, after those armed before it:
    ///         `data` to `target`, carrying `value` out of what this account holds.
    function arm(address target, uint256 value, bytes calldata data) external {
        armed.push(Call(target, value, data));
        succeeded.push(false);
        revertData.push("");
    }

    receive() external payable {
        innerCalls++;
        for (uint256 i = 0; i < armed.length; i++) {
            (bool ok, bytes memory ret) = armed[i].target.call{value: armed[i].value}(armed[i].data);
            succeeded[i] = ok;
            revertData[i] = ok ? bytes("") : ret;
        }
    }
}
