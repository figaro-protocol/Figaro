// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice The designer-of-record getter `RpgfMinter` reads: `ProcessRegistry.bindings`.
///         It answers from three plain mappings the prover leaves arbitrary, so
///         `RpgfMinterAuthor.spec` proves `_isDesigner` for every registry state.
///         The content URI is returned empty: `_isDesigner` does not read it.
contract ProcessDesignRegistryMock {
    mapping(bytes32 => address) public registeredByOf;
    mapping(bytes32 => uint64) public registeredAtOf;
    mapping(bytes32 => bool) public withdrawnOf;

    function bindings(bytes32 key)
        external
        view
        returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn, string memory contentURI)
    {
        return (registeredByOf[key], registeredAtOf[key], withdrawnOf[key], "");
    }
}
