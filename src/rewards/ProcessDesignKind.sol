// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// The kind under which the designer rewards read a process design in the list
// of keys (`KeyRegistry`): `keccak256("figaro:process-design")`. `UsageCounter`
// and `RpgfMinter` read entries of this kind only, so a key listed under any
// other kind, a clause's or an agreement's among them, is to them an unlisted
// key and earns nothing. The list itself holds no list of kinds and gives this
// one no rule of its own; the rule is the rewards'. The SDK states the same
// bytes (`PROCESS_DESIGN_KIND`, `sdk/src/abis.ts`).
bytes32 constant PROCESS_DESIGN_KIND = keccak256("figaro:process-design");
