// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice The designer-of-record getter `RpgfMinter` reads: `KeyRegistry.standing(kind, key)`,
///         the list of keys, which the minter reads under the process design kind.
///         It answers from three plain mappings keyed by (kind, key) that the prover
///         leaves arbitrary, so `RpgfMinterAuthor.spec` proves `_isDesigner` for every
///         state of the list, entries of every kind included.
contract ProcessDesignRegistryMock {
    mapping(bytes32 => mapping(bytes32 => address)) public registeredByOf;
    mapping(bytes32 => mapping(bytes32 => uint64)) public registeredAtOf;
    mapping(bytes32 => mapping(bytes32 => bool)) public withdrawnOf;

    function standing(bytes32 kind, bytes32 key)
        external
        view
        returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn)
    {
        return (registeredByOf[kind][key], registeredAtOf[kind][key], withdrawnOf[kind][key]);
    }
}
