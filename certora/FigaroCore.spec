// SPDX-License-Identifier: MIT
// Certora CVL specification for FigaroCore
//
// This spec verifies state-machine invariants at the Solidity level.
// All rules are parametric (quantified over every external method)
// so they hold for commit(), resolveProcess(), and any future function.
//
// Token conservation and resolution payouts are proved by Halmos
// symbolic execution (test/core/kernel/HalmosFigaroCore.t.sol) and by
// `FigaroCoreSums.spec` and `TokenOpsVerification.spec`.

methods {
    function orderStatus(bytes32) external returns (uint8) envfree;
    function processes(bytes32) external returns (address, address, uint256, uint256) envfree;
}

// Rule 2 below implies rule 1, so one claim stands twice in this file. Rule 1
// stays because docs/VERIFICATION_MAP.md and the double-commit argument below
// cite the weaker claim by its own name.

// ═══════════════════════════════════════════════════════════════════
// RULE 1: Order Status Never Decreases
//
// orderStatus can only move forward: 0 -> 1 -> 2.  Never backwards.
// ═══════════════════════════════════════════════════════════════════

rule orderStatusNeverDecreases(bytes32 orderHash, method f) {
    uint8 statusBefore = orderStatus(orderHash);

    env e;
    calldataarg args;
    f(e, args);

    uint8 statusAfter = orderStatus(orderHash);

    assert statusAfter >= statusBefore,
        "Order status must never decrease";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 2: Order Status Transitions Are Valid
//
// The only legal transitions are 0->1 (commit) and 1->2 (resolve).
// ═══════════════════════════════════════════════════════════════════

rule orderStatusTransitionsAreValid(bytes32 orderHash, method f) {
    uint8 statusBefore = orderStatus(orderHash);

    env e;
    calldataarg args;
    f(e, args);

    uint8 statusAfter = orderStatus(orderHash);

    assert (statusAfter == statusBefore) ||
           (statusBefore == 0 && statusAfter == 1) ||
           (statusBefore == 1 && statusAfter == 2),
        "Only valid transitions are 0->1 (commit) and 1->2 (resolve)";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 3: Active Order Count Rises Or Drops To Zero
//
// No function lowers an existing process's activeOrderCount except to
// zero (resolve).  Proved parametrically.  It does not say by how much a
// commit raises the count.
// ═══════════════════════════════════════════════════════════════════

rule activeCountRisesOrDropsToZero(bytes32 processId, method f) {
    address rootBuyer; address token; uint256 cumVal; uint256 countBefore;
    (rootBuyer, token, cumVal, countBefore) = processes(processId);

    require rootBuyer != 0;

    env e;
    calldataarg args;
    f(e, args);

    address rootBuyer2; address token2; uint256 cumVal2; uint256 countAfter;
    (rootBuyer2, token2, cumVal2, countAfter) = processes(processId);

    // After any function: count either stays, increases, or drops to 0 (resolve)
    assert countAfter >= countBefore || countAfter == 0,
        "Active count can only increase (commit) or drop to zero (resolve)";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 4: Buyer Dominance (parametric)
//
// If a non-buyer calls any function, the process state must not
// transition to resolved (activeOrderCount must not drop to 0).
// This is the parametric version of buyer dominance.
// ═══════════════════════════════════════════════════════════════════

rule onlyBuyerCanResolve(bytes32 processId, method f) {
    address rootBuyer; address token; uint256 cumVal; uint256 count;
    (rootBuyer, token, cumVal, count) = processes(processId);

    require rootBuyer != 0;
    require count > 0;

    env e;
    require e.msg.sender != rootBuyer;

    calldataarg args;
    f(e, args);

    address rootBuyer2; address token2; uint256 cumVal2; uint256 countAfter;
    (rootBuyer2, token2, cumVal2, countAfter) = processes(processId);

    // A non-buyer cannot zero the active count (i.e. cannot resolve)
    assert countAfter > 0,
        "Only the root buyer can resolve a process";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 5: No Double Commit
//
// A commit that succeeds returns an order hash whose status was 0 before
// the call: no order hash already committed or resolved is committed
// again.  With commitLeavesTheOrderCommitted (the returned order is
// committed afterwards) and orderStatusNeverDecreases (a status never
// returns to 0), each order hash is committed at most once.
// ═══════════════════════════════════════════════════════════════════

rule noDoubleCommit(bytes32 orderHash) {
    uint8 statusBefore = orderStatus(orderHash);

    env e;
    CommitmentTypes.Commitment c;
    bytes buyerSig;
    bytes sellerSig;

    bytes32 processId;
    bytes32 committedHash;
    processId, committedHash = commit(e, c, buyerSig, sellerSig);

    assert committedHash == orderHash => statusBefore == 0,
        "A successful commit never returns an order hash that was already committed or resolved";
}

// FigaroCoreSums.spec's three running-total rules (Property 1) imply this one;
// a change to how the running total moves changes both files. This one stays:
// it states the claim as one rule on FigaroCore itself, which
// docs/VERIFICATION_MAP.md cites by name.

// ═══════════════════════════════════════════════════════════════════
// RULE 6: Running Total Monotonicity
//
// The runningTotal of a process can only increase, never decrease.
// ═══════════════════════════════════════════════════════════════════

rule runningTotalMonotonic(bytes32 processId, method f) {
    address rootBuyer; address token; uint256 cumBefore; uint256 count;
    (rootBuyer, token, cumBefore, count) = processes(processId);

    // Process must already exist — new process creation is not a "decrease"
    require rootBuyer != 0;

    env e;
    calldataarg args;
    f(e, args);

    address rootBuyer2; address token2; uint256 cumAfter; uint256 count2;
    (rootBuyer2, token2, cumAfter, count2) = processes(processId);

    assert cumAfter >= cumBefore,
        "The running total must never decrease";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 7: Process Root Buyer Immutability
//
// Once a process is created, its rootBuyer address never changes.
// ═══════════════════════════════════════════════════════════════════

rule rootBuyerImmutable(bytes32 processId, method f) {
    address rootBuyerBefore; address token; uint256 cumVal; uint256 count;
    (rootBuyerBefore, token, cumVal, count) = processes(processId);

    require rootBuyerBefore != 0;

    env e;
    calldataarg args;
    f(e, args);

    address rootBuyerAfter; address token2; uint256 cumVal2; uint256 count2;
    (rootBuyerAfter, token2, cumVal2, count2) = processes(processId);

    assert rootBuyerAfter == rootBuyerBefore,
        "Root buyer of an existing process must never change";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 8: Process Token Immutability
//
// Once a process is created, its token never changes.
// ═══════════════════════════════════════════════════════════════════

rule tokenImmutable(bytes32 processId, method f) {
    address rootBuyer; address tokenBefore; uint256 cumVal; uint256 count;
    (rootBuyer, tokenBefore, cumVal, count) = processes(processId);

    require rootBuyer != 0;

    env e;
    calldataarg args;
    f(e, args);

    address rootBuyer2; address tokenAfter; uint256 cumVal2; uint256 count2;
    (rootBuyer2, tokenAfter, cumVal2, count2) = processes(processId);

    assert tokenAfter == tokenBefore,
        "The token of an existing process must never change";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 9: Commit Leaves The Order Committed
//
// A successful commit leaves the order hash it returns at status 1.
// With noDoubleCommit and orderStatusNeverDecreases, each order hash is
// committed at most once.
// ═══════════════════════════════════════════════════════════════════

rule commitLeavesTheOrderCommitted() {
    env e;
    CommitmentTypes.Commitment c;
    bytes buyerSig;
    bytes sellerSig;

    bytes32 processId;
    bytes32 orderHash;
    processId, orderHash = commit(e, c, buyerSig, sellerSig);

    assert orderStatus(orderHash) == 1,
        "commit must leave the new order committed";
}
