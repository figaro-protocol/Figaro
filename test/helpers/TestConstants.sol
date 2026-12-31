// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @notice The values more than one suite names: the keys that sign as the
///         parties, two registrants, a kind, the names the project hashes and
///         the vector files two suites read. `Eip712ParityTest` types its own
///         keys: they are the ones the SDK's vector was signed with. The Halmos
///         and the Echidna harnesses type theirs.
library TestConstants {
    uint256 internal constant BUYER_KEY = 0xB0B;
    uint256 internal constant SELLER1_KEY = 0x5E11;
    uint256 internal constant SELLER2_KEY = 0x5E12;
    uint256 internal constant SELLER3_KEY = 0x5E13;

    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);

    /// @dev A kind of key, named as any builder names one: the hash of a word.
    bytes32 internal constant KIND = keccak256("a kind");
    /// @dev The kind the clauses are listed under.
    bytes32 internal constant CLAUSE_KIND = keccak256("figaro:clause");
    /// @dev The agreement format's reserved key for its provenance leaf.
    bytes32 internal constant PROVENANCE_LEAF_KEY = keccak256("figaro-agreement-provenance");

    string internal constant MERKLE_VECTORS = "test/fixtures/merkle-vectors.json";
    string internal constant OPERATION_STREAM_VECTORS = "test/fixtures/operation-stream-vectors.json";
}
