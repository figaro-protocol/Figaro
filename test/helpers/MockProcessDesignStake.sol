// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Test double for the one registry `UsageCounter` reads besides the
///         members registry: the process registry's `bindings` shape. Every
///         key is LIVE by default and registered at time 1, so a counting test
///         need not register anything and a process design is seasoned once
///         the clock passes `1 + seasoning`. `kill(key)` makes a key read as
///         never registered; `setRegisteredAt(key, t)` moves its registration
///         time, to exercise seasoning. This keeps the counter's properties
///         apart from the registry's own mechanics, exactly as `batchVerifier`
///         is a plain address in the counter's suite.
/// @dev    It returns an empty content address. The real registry's
///         `bindings` read also copies the content address out of storage,
///         so a gas figure measured over this stand-in is a lower bound of
///         the figure over the real registry.
contract MockProcessDesignStake {
    /// @dev Keys that read as never registered.
    mapping(bytes32 => bool) public dead;
    /// @dev A registration time other than the default of 1.
    mapping(bytes32 => uint64) internal _registeredAt;

    address public constant STAKER = address(0x5742E);

    function kill(bytes32 processDesignHash) external {
        dead[processDesignHash] = true;
    }

    function setRegisteredAt(bytes32 processDesignHash, uint64 at) external {
        _registeredAt[processDesignHash] = at;
    }

    /// @dev `ProcessRegistry.bindings` shape.
    function bindings(bytes32 processDesignHash)
        external
        view
        returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn, string memory contentURI)
    {
        if (dead[processDesignHash]) return (address(0), 0, false, "");
        uint64 at = _registeredAt[processDesignHash];
        return (STAKER, at == 0 ? 1 : at, false, "");
    }
}
