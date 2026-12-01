// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PROCESS_DESIGN_KIND} from "src/rewards/ProcessDesignKind.sol";

/// @notice Test double for the one registry `UsageCounter` reads besides the
///         members registry: the `standing` shape of the process designs' `KeyRegistry`. Every
///         key is LIVE by default and registered at time 1, so a counting test
///         need not register anything and a process design is seasoned once
///         the clock passes `1 + seasoning`. `kill(key)` makes a key read as
///         never registered; `withdraw(key)` makes it read as registered with
///         its stake withdrawn; `setRegisteredAt(key, t)` moves its registration
///         time, to exercise seasoning. This keeps the counter's properties
///         apart from the registry's own mechanics, exactly as `batchVerifier`
///         is a plain address in the counter's suite.
/// @dev    The real registry's `standing` reads one storage slot and no
///         content address; this stand-in reads two mappings, so a gas figure
///         measured over it is close to, not equal to, the figure over the
///         real registry.
contract MockProcessDesignStake {
    /// @dev Keys that read as never registered.
    mapping(bytes32 => bool) public dead;
    /// @dev A registration time other than the default of 1.
    mapping(bytes32 => uint64) internal _registeredAt;

    address public constant STAKER = address(0x5742E);

    /// @dev Keys whose stake was withdrawn: still registered, by the same
    ///      registrant at the same time, with `depositWithdrawn` true, as
    ///      `KeyRegistry.standing` answers after `withdrawDeposit`.
    mapping(bytes32 => bool) public withdrawn;

    function kill(bytes32 processDesignHash) external {
        dead[processDesignHash] = true;
    }

    /// @dev Make a key read as registered with its stake withdrawn.
    function withdraw(bytes32 processDesignHash) external {
        withdrawn[processDesignHash] = true;
    }

    function setRegisteredAt(bytes32 processDesignHash, uint64 at) external {
        _registeredAt[processDesignHash] = at;
    }

    /// @dev `KeyRegistry.standing` shape. Every key is live under the process
    ///      design kind and unlisted under every other kind.
    function standing(bytes32 kind, bytes32 processDesignHash)
        external
        view
        returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn)
    {
        if (kind != PROCESS_DESIGN_KIND || dead[processDesignHash]) return (address(0), 0, false);
        uint64 at = _registeredAt[processDesignHash];
        return (STAKER, at == 0 ? 1 : at, withdrawn[processDesignHash]);
    }
}
