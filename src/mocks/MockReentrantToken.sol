// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockReentrantToken — an ERC-20 that re-enters a target on transfer
/// @notice TEST-ONLY. A malicious token that attempts to re-enter a chosen
///         contract during `transfer`/`transferFrom`, the classic hook a
///         fee-on-transfer or ERC-777-style token gives an attacker. It exists
///         to prove that a contract's `nonReentrant` guard is what refuses a
///         call made from inside a token movement.
///
///         Arm it with `arm(target, data)`: the target contract and the exact
///         calldata to send (a `commit`, a `resolveProcess`, a `settleBatch`,
///         a `swapAndCommit`, or a call through a wallet's code). On the next
///         token movement the token calls the target and keeps whether the
///         inner call reverted and its whole revert data. A revert alone
///         proves nothing about a guard: a wrong argument, a missing approval
///         or an unknown process reverts too. So a test asserts the revert data
///         is the guard's own error, and calls `replay` first to show that the
///         same call, with the same bytes and from the same caller, succeeds
///         outside any token movement.
contract MockReentrantToken is ERC20 {
    /// @dev Which transfer hook re-enters, and with what calldata.
    address public reentryTarget;
    bytes public reentryCalldata;
    bool public armed;

    /// @notice Set true iff a re-entry attempt was made at all.
    bool public reentryAttempted;
    /// @notice Set true iff the re-entry attempt reverted, for any reason.
    bool public reentryReverted;
    /// @notice The inner call's whole revert data. A test compares it with the
    ///         guard's encoded error, so a revert for any other cause fails it.
    bytes public reentryRevertData;

    constructor() ERC20("Reentrant", "REENT") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @notice Arm the token to re-enter `target` with `data` on the NEXT
    ///         transfer/transferFrom, then disarm (single-shot, so the
    ///         re-entry itself doesn't recurse infinitely).
    function arm(address target, bytes calldata data) external {
        reentryTarget = target;
        reentryCalldata = data;
        armed = true;
        reentryAttempted = false;
        reentryReverted = false;
        reentryRevertData = "";
    }

    /// @notice The control: send the armed call now, from this token, outside
    ///         any token movement, and return what it returned. The token stays
    ///         disarmed while the call runs, so a token movement inside it does
    ///         not re-enter, and is re-armed afterwards. A test runs it under a
    ///         state snapshot and reverts to the snapshot after.
    function replay() external returns (bool ok, bytes memory ret) {
        bool wasArmed = armed;
        armed = false;
        (ok, ret) = reentryTarget.call(reentryCalldata);
        armed = wasArmed;
    }

    /// @dev The re-entry hook. Fires once, on the first token movement after
    ///      arming. Catches the inner revert so the OUTER call can still
    ///      complete, mirroring how a real attacker's token would swallow the
    ///      revert to avoid bricking its own transfer.
    function _attemptReentry() internal {
        if (!armed) return;
        armed = false; // single-shot: the inner call must not re-arm
        reentryAttempted = true;
        (bool ok, bytes memory ret) = reentryTarget.call(reentryCalldata);
        reentryReverted = !ok;
        if (!ok) reentryRevertData = ret;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        _attemptReentry();
        return super.transfer(to, value);
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        _attemptReentry();
        return super.transferFrom(from, to, value);
    }
}
