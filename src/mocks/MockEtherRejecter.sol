// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title MockEtherRejecter — an account that refuses ether
/// @notice TEST-ONLY. It has no function, no `receive` and no `fallback`, so
///         every call to it reverts, a plain transfer of ether among them. A
///         test acts as this account with `vm.prank`, and so learns what a
///         contract does when the refund it owes this account is refused.
contract MockEtherRejecter {}
