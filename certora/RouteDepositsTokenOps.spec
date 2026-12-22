// SPDX-License-Identifier: MIT
// Certora CVL — where a route's tokens go (certora/token-ops.inventory, the three
// RouteDeposits entries: the two transfers of `_bond` and the one of `_pay`; its
// pulls are ExactPull._pullExact).
//
// Scene: RouteDeposits linked to the real FigaroCore and to one ERC-20 instance,
// which every route of a rule is required to name as its token: an ERC-20 call on
// any other address would be dispatched to the instance call by call, which no
// real token does.
//
// What the rules hold, function by function:
//   - what comes in comes from the caller, and the route gains exactly that
//     (pledge, depositTruck, handInShipper, handInHaulier);
//   - what goes out goes to the party the entry names, and the route loses exactly
//     that (claimPledge, claimTruck, claimOrder: `_pay`);
//   - a commit moves tokens only among the route, the order's two parties and the
//     Core, and makes none (commitProcess: `_bond`, then the Core's own pulls);
//   - stateOutcome moves no token (noOtherFunctionMovesAToken); createRoute and place
//     are held by a Foundry test, for the reason given at the rule.
// Amounts, who is owed what, and "tokens in, tokens out" over a whole route are
// the Foundry tests' and the TLA+ model's (docs/VERIFICATION_MAP.md § 16.6).

using MockERC20A as token;
using FigaroCore as figaroCore;

methods {
    function _.transfer(address, uint256) external => DISPATCHER(true);
    function _.transferFrom(address, address, uint256) external => DISPATCHER(true);
    function _.balanceOf(address) external => DISPATCHER(true);
    function _.allowance(address, address) external => DISPATCHER(true);
    function token.balanceOf(address) external returns (uint256) envfree;
    // SafeERC20 reaches the token through an assembly call, which names no function
    // the prover can read. The first run (job 9512759/d1c317db…) havoced each of
    // them, so every balance could change and eight rules failed on the scene, not
    // on the contract. Such a call resolves to the token's two transfers; any other
    // unresolved call (a wallet's signature check) changes no state.
    unresolved external in _._ => DISPATCH [
        MockERC20A.transfer(address, uint256),
        MockERC20A.transferFrom(address, address, uint256)
    ] default NONDET;
}

// The token adds to a receiver's balance unchecked, relying on its own rule that
// balances sum to at most the total supply (OpenZeppelin ERC20._update). The
// prover starts from any storage, where that sum can pass 2^256 and wrap, which
// the second run (job 9512759/08de9b3c…) showed on the three claims and the
// commit. Each such rule states the token's rule for the balances it reads.

/// The route `id` is denominated in the scene's token.
function inTheScenesToken(bytes32 id) {
    require currentContract.routes[id].token == token;
}

// ── What comes in comes from the caller ──────────────────────────────────────

rule aPledgeComesFromTheCaller(env e, bytes32 id, uint32 q, uint8 mask, bytes32[] dataHashes, address other) {
    inTheScenesToken(id);
    require e.msg.sender != currentContract;
    require other != currentContract && other != e.msg.sender;
    mathint routeBefore = token.balanceOf(currentContract);
    mathint callerBefore = token.balanceOf(e.msg.sender);
    mathint otherBefore = token.balanceOf(other);

    pledge(e, id, q, mask, dataHashes);

    mathint pulled = token.balanceOf(currentContract) - routeBefore;
    assert pulled >= 0, "a pledge takes nothing out of the route";
    assert callerBefore - token.balanceOf(e.msg.sender) == pulled, "the caller pays exactly what the route gains";
    assert token.balanceOf(other) == otherBefore, "nobody else's balance moves";
}

rule aTruckComesFromTheCaller(env e, bytes32 id, uint256 l, uint32 least, address other) {
    inTheScenesToken(id);
    require e.msg.sender != currentContract;
    require other != currentContract && other != e.msg.sender;
    mathint routeBefore = token.balanceOf(currentContract);
    mathint callerBefore = token.balanceOf(e.msg.sender);
    mathint otherBefore = token.balanceOf(other);

    depositTruck(e, id, l, least);

    mathint pulled = token.balanceOf(currentContract) - routeBefore;
    assert pulled >= 0, "a truck's deposit takes nothing out of the route";
    assert callerBefore - token.balanceOf(e.msg.sender) == pulled, "the caller pays exactly what the route gains";
    assert token.balanceOf(other) == otherBefore, "nobody else's balance moves";
}

rule aShippersHandInComesFromTheCaller(
    env e, bytes32 id, uint256 p, CommitmentTypes.Commitment[] cs, bytes[] sigs, address other
) {
    inTheScenesToken(id);
    require cs.length <= 2;
    require e.msg.sender != currentContract;
    require other != currentContract && other != e.msg.sender;
    mathint routeBefore = token.balanceOf(currentContract);
    mathint callerBefore = token.balanceOf(e.msg.sender);
    mathint otherBefore = token.balanceOf(other);

    handInShipper(e, id, p, cs, sigs);

    mathint pulled = token.balanceOf(currentContract) - routeBefore;
    assert pulled >= 0, "a hand-in takes nothing out of the route";
    assert callerBefore - token.balanceOf(e.msg.sender) == pulled, "the caller pays exactly what the route gains";
    assert token.balanceOf(other) == otherBefore, "nobody else's balance moves";
}

rule aHauliersHandInComesFromTheCaller(env e, bytes32 id, RouteDeposits.Signed[] xs, address other) {
    inTheScenesToken(id);
    require xs.length <= 2;
    require e.msg.sender != currentContract;
    require other != currentContract && other != e.msg.sender;
    mathint routeBefore = token.balanceOf(currentContract);
    mathint callerBefore = token.balanceOf(e.msg.sender);
    mathint otherBefore = token.balanceOf(other);

    handInHaulier(e, id, xs);

    mathint pulled = token.balanceOf(currentContract) - routeBefore;
    assert pulled >= 0, "a hand-in takes nothing out of the route";
    assert callerBefore - token.balanceOf(e.msg.sender) == pulled, "the caller pays exactly what the route gains";
    assert token.balanceOf(other) == otherBefore, "nobody else's balance moves";
}

// ── What goes out goes to the party the entry names (`_pay`) ─────────────────

rule aPledgesClaimPaysItsShipper(env e, bytes32 id, uint256 i, RouteDeposits.Pledge p, address other) {
    inTheScenesToken(id);
    require p.shipper != currentContract;
    require other != currentContract && other != p.shipper;
    mathint routeBefore = token.balanceOf(currentContract);
    mathint shipperBefore = token.balanceOf(p.shipper);
    mathint otherBefore = token.balanceOf(other);
    require routeBefore + shipperBefore <= max_uint256;

    claimPledge(e, id, i, p);

    mathint paid = routeBefore - token.balanceOf(currentContract);
    assert paid >= 0, "a claim brings nothing into the route";
    assert token.balanceOf(p.shipper) - shipperBefore == paid, "the shipper receives exactly what the route pays";
    assert token.balanceOf(other) == otherBefore, "nobody else's balance moves, the caller's included";
}

rule aTrucksClaimPaysItsHaulier(env e, bytes32 id, uint256 l, uint256 j, address other) {
    inTheScenesToken(id);
    address haulier = currentContract.trucks[id][l][j].haulier;
    require haulier != currentContract;
    require other != currentContract && other != haulier;
    mathint routeBefore = token.balanceOf(currentContract);
    mathint haulierBefore = token.balanceOf(haulier);
    mathint otherBefore = token.balanceOf(other);
    require routeBefore + haulierBefore <= max_uint256;

    claimTruck(e, id, l, j);

    mathint paid = routeBefore - token.balanceOf(currentContract);
    assert paid >= 0, "a claim brings nothing into the route";
    assert token.balanceOf(haulier) - haulierBefore == paid, "the haulier receives exactly what the route pays";
    assert token.balanceOf(other) == otherBefore, "nobody else's balance moves, the caller's included";
}

rule anOrdersClaimPaysItsSide(
    env e, bytes32 id, uint256 p, uint256 o, CommitmentTypes.Commitment[] cs, bool haulier, address other
) {
    inTheScenesToken(id);
    require cs.length <= 2 && o < cs.length;
    address side = haulier ? cs[o].seller : cs[o].buyer;
    require side != currentContract;
    require other != currentContract && other != side;
    mathint routeBefore = token.balanceOf(currentContract);
    mathint sideBefore = token.balanceOf(side);
    mathint otherBefore = token.balanceOf(other);
    require routeBefore + sideBefore <= max_uint256;

    claimOrder(e, id, p, o, cs, haulier);

    mathint paid = routeBefore - token.balanceOf(currentContract);
    assert paid >= 0, "a claim brings nothing into the route";
    assert token.balanceOf(side) - sideBefore == paid, "that side receives exactly what the route pays";
    assert token.balanceOf(other) == otherBefore, "nobody else's balance moves, the caller's included";
}

// ── A commit moves tokens only among the route, the two parties and the Core (`_bond`) ──

rule aCommitMovesTokensAmongTheRouteThePartiesAndTheCore(
    env e,
    bytes32 id,
    uint256 p,
    CommitmentTypes.Commitment[] cs,
    bytes[] shipperSigs,
    bytes[] haulierSigs,
    address other
) {
    inTheScenesToken(id);
    // One order: the process of one leg. The Foundry tests hold the longer ones.
    require cs.length == 1 && shipperSigs.length == 1 && haulierSigs.length == 1;
    require shipperSigs[0].length <= 65 && haulierSigs[0].length <= 65;
    address buyer = cs[0].buyer;
    address seller = cs[0].seller;
    require cs[0].token == token;
    require buyer != seller;
    require buyer != currentContract && buyer != figaroCore;
    require seller != currentContract && seller != figaroCore;
    require other != currentContract && other != figaroCore && other != buyer && other != seller;

    mathint routeBefore = token.balanceOf(currentContract);
    mathint coreBefore = token.balanceOf(figaroCore);
    mathint buyerBefore = token.balanceOf(buyer);
    mathint sellerBefore = token.balanceOf(seller);
    mathint otherBefore = token.balanceOf(other);
    require routeBefore + coreBefore + buyerBefore + sellerBefore <= max_uint256;

    commitProcess(e, id, p, cs, shipperSigs, haulierSigs);

    assert token.balanceOf(other) == otherBefore, "nobody else's balance moves, the caller's included";
    assert token.balanceOf(currentContract) <= routeBefore, "a commit brings nothing into the route";
    assert token.balanceOf(currentContract) + token.balanceOf(figaroCore) + token.balanceOf(buyer)
        + token.balanceOf(seller) == routeBefore + coreBefore + buyerBefore + sellerBefore,
        "no token is made or lost among the route, the Core and the two parties";
    assert token.balanceOf(figaroCore) >= coreBefore, "a commit takes nothing out of the Core";
}

// ── No other function moves a token ──────────────────────────────────────────

rule noOtherFunctionMovesAToken(env e, method f, calldataarg args, address holder)
    filtered {
        f -> !f.isView
            && f.contract == currentContract
            && f.selector != sig:pledge(bytes32, uint32, uint8, bytes32[]).selector
            && f.selector != sig:depositTruck(bytes32, uint256, uint32).selector
            && f.selector != sig:handInShipper(bytes32, uint256, CommitmentTypes.Commitment[], bytes[]).selector
            && f.selector != sig:handInHaulier(bytes32, RouteDeposits.Signed[]).selector
            && f.selector != sig:claimPledge(bytes32, uint256, RouteDeposits.Pledge).selector
            && f.selector != sig:claimTruck(bytes32, uint256, uint256).selector
            && f.selector != sig:claimOrder(bytes32, uint256, uint256, CommitmentTypes.Commitment[], bool).selector
            && f.selector != sig:commitProcess(bytes32, uint256, CommitmentTypes.Commitment[], bytes[], bytes[]).selector
            && f.selector != sig:commitAll(bytes32, uint256, CommitmentTypes.Commitment[], bytes[], bytes[]).selector
            // The prover reaches no completing path of these two within the loop bound (their route argument
            // is copied and hashed leg by leg, and `place` builds each order's leaves), so the rule would hold
            // for them vacuously: jobs 9512759/21cea807… at two iterations and 9512759/a3abd4eb… at three.
            // They are held by test/composability/route/Tokens.t.sol, NoTokenCallTest: the token emits nothing
            // while a route is created, an outcome stated and the orders placed.
            && f.selector != sig:createRoute(RouteDeposits.Route).selector
            && f.selector != sig:place(bytes32, RouteDeposits.Route, uint256, RouteDeposits.Pledge[], bytes32[][]).selector
    }
{
    mathint before = token.balanceOf(holder);

    f(e, args);

    assert token.balanceOf(holder) == before, "stateOutcome moves no token";
}

// `commitAll` answers only the route itself.
rule onlyTheRouteCallsCommitAll(
    env e, bytes32 id, uint256 p, CommitmentTypes.Commitment[] cs, bytes[] shipperSigs, bytes[] haulierSigs
) {
    require e.msg.sender != currentContract;

    commitAll@withrevert(e, id, p, cs, shipperSigs, haulierSigs);

    assert lastReverted, "commitAll refuses every caller but the route";
}
