// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FigaroCore} from "src/core/kernel/FigaroCore.sol";
import {CommitmentTypes} from "src/core/kernel/CommitmentTypes.sol";
import {EchidnaToken} from "./EchidnaToken.sol";

// ── HEVM cheatcodes (Echidna 2.0+ / Foundry) ────────────────────────

interface IHevm {
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 privateKey) external pure returns (address);
    function prank(address msgSender) external;
}

// ── Test token with owner-controlled approvals ───────────────────────

/// @dev Actors here are EOAs (private keys for EIP-712 signing). The
///      harness sets allowances via approveFor() at deploy time.
contract EchidnaApproveToken is EchidnaToken {
    constructor(address owner) EchidnaToken(owner) {}

    function approveFor(address owner_, address spender, uint256 amount) external onlyOwner {
        _approve(owner_, spender, amount);
    }
}

// ── Echidna Fuzzer ───────────────────────────────────────────────────

/// @title EchidnaFuzzer — Property-based fuzzing for FigaroCore
/// @notice Fuzz-tests FigaroCore via HEVM-signed commitments.
///
///         The properties are the `echidna_*` functions below, each stated
///         at its declaration. Those declarations are the one list:
///         `echidna.yaml`, `scripts/test-echidna.sh` and
///         `scripts/test-medusa.sh` repeat the names for a reader, and
///         `EchidnaHarnessesLiveTest` holds each of the three to them.
contract EchidnaFuzzer {
    using CommitmentTypes for CommitmentTypes.Commitment;

    IHevm private constant hevm = IHevm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    uint256 private constant MAX_PAYMENT = 10_000 ether;
    uint256 private constant MAX_MINT = 1_000_000 ether;
    uint256 private constant MAX_TRACKED_ORDERS = 128;
    uint256 private constant MAX_TRACKED_PROCESSES = 32;

    // Known test private keys (HEVM-derived addresses)
    uint256 private constant BUYER_KEY = 0xB0001;
    uint256 private constant BUYER2_KEY = 0xB0002;
    uint256 private constant SELLER1_KEY = 0xA0001;
    uint256 private constant SELLER2_KEY = 0xA0002;
    uint256 private constant SELLER3_KEY = 0xA0003;

    FigaroCore public immutable core;
    EchidnaApproveToken public immutable token;

    address public immutable buyer;
    address public immutable buyer2;
    address[3] public sellers;
    uint256[3] private sellerKeys;

    uint256 public immutable initialTokenSupply;

    // ── Tracking state ──────────────────────────────────────────

    struct TrackedOrder {
        bytes32 orderHash;
        bytes32 processId;
        CommitmentTypes.Commitment commitment;
    }

    TrackedOrder[] private trackedOrders;
    bytes32[] private processIds;

    /// @dev Highest observed orderStatus per order. Must be monotonically
    ///      non-decreasing: 0 → 1 → 2.
    mapping(bytes32 => uint8) private maxObservedStatus;

    uint256 private saltCounter;

    /// @dev Negative-test violation flags.
    bool private buyerDominanceViolated;
    bool private atomicResolutionViolated;

    /// @dev The bonds the Core must hold: added at each commit that landed,
    ///      removed at each resolve that landed.
    uint256 private ghostBonds;
    /// @dev Set when a call the Core must accept reverted.
    bool private validCallRefused;

    // ── Constructor ─────────────────────────────────────────────

    constructor() {
        core = new FigaroCore();
        token = new EchidnaApproveToken(address(this));

        buyer = hevm.addr(BUYER_KEY);
        buyer2 = hevm.addr(BUYER2_KEY);
        sellerKeys = [SELLER1_KEY, SELLER2_KEY, SELLER3_KEY];
        sellers[0] = hevm.addr(SELLER1_KEY);
        sellers[1] = hevm.addr(SELLER2_KEY);
        sellers[2] = hevm.addr(SELLER3_KEY);

        // Fund all participants and approve the core
        uint256 perActor = 100_000_000 ether;
        token.mint(buyer, perActor);
        token.approveFor(buyer, address(core), type(uint256).max);

        token.mint(buyer2, perActor);
        token.approveFor(buyer2, address(core), type(uint256).max);

        for (uint256 i = 0; i < 3; i++) {
            token.mint(sellers[i], perActor);
            token.approveFor(sellers[i], address(core), type(uint256).max);
        }

        initialTokenSupply = token.totalSupply();
    }

    // ═════════════════════════════════════════════════════════════
    // ACTIONS (fuzzed by Echidna)
    // ═════════════════════════════════════════════════════════════

    /// @notice Replenish buyer funds.
    function action_mint_buyer(uint256 amount) external {
        token.mint(buyer, _bound(amount, 0, MAX_MINT));
    }

    /// @notice Replenish buyer2 funds.
    function action_mint_buyer2(uint256 amount) external {
        token.mint(buyer2, _bound(amount, 0, MAX_MINT));
    }

    /// @notice Replenish seller funds.
    function action_mint_seller(uint8 sellerIdx, uint256 amount) external {
        token.mint(sellers[sellerIdx % 3], _bound(amount, 0, MAX_MINT));
    }

    /// @notice Create a new root order with buyer2 (cross-buyer coverage).
    function action_commitRoot_buyer2(uint8 sellerIdx, uint256 payment) external {
        if (_tracksNoMore(1)) return;
        _commitRootBy(buyer2, BUYER2_KEY, "fuzz-b2", sellerIdx % 3, _bound(payment, 1, MAX_PAYMENT));
    }

    /// @notice Create a new root order (new process).
    function action_commitRoot(uint8 sellerIdx, uint256 payment) external {
        if (_tracksNoMore(1)) return;
        _commitRootBy(buyer, BUYER_KEY, "fuzz", sellerIdx % 3, _bound(payment, 1, MAX_PAYMENT));
    }

    /// @notice Add a sub-order to an existing process.
    function action_commitSub(uint8 processIdx, uint8 sellerIdx, uint256 payment) external {
        if (processIds.length == 0) return;
        if (trackedOrders.length >= MAX_TRACKED_ORDERS) return;
        _commitSubBy(
            processIds[processIdx % processIds.length], "fuzz-sub", sellerIdx % 3, _bound(payment, 1, MAX_PAYMENT)
        );
    }

    /// @notice Create a root + sub-order in one action, guaranteeing
    ///         a process with activeOrderCount >= 2.
    function action_commitRootAndSub(uint256 payment1, uint256 payment2) external {
        if (_tracksNoMore(2)) return;
        bytes32 processId = _commitRootBy(buyer, BUYER_KEY, "fuzz-multi", 0, _bound(payment1, 1, MAX_PAYMENT / 2));
        if (processId == bytes32(0)) return;
        // Same process, different seller.
        _commitSubBy(processId, "fuzz-multi-sub", 1, _bound(payment2, 1, MAX_PAYMENT / 2));
    }

    /// @dev Whether the harness tracks too much to take `orders` more orders
    ///      in a new process.
    function _tracksNoMore(uint256 orders) internal view returns (bool) {
        return trackedOrders.length + orders > MAX_TRACKED_ORDERS || processIds.length >= MAX_TRACKED_PROCESSES;
    }

    /// @dev A new root order of `rootBuyer` paying `p`, signed with
    ///      `buyerKey` and by seller `sIdx`, whose agreement is named after
    ///      `tag`. Returns the process id, zero when the commit did not land.
    function _commitRootBy(address rootBuyer, uint256 buyerKey, string memory tag, uint256 sIdx, uint256 p)
        internal
        returns (bytes32)
    {
        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: bytes32(0), // root order
            buyer: rootBuyer,
            seller: sellers[sIdx],
            token: address(token),
            payment: p,
            runningTotal: p, // root: cumVal == payment
            checkoutHash: keccak256(abi.encodePacked(tag, saltCounter)),
            salt: ++saltCounter,
            commitDeadline: block.timestamp + 1 hours
        });
        return _commit(c, buyerKey, sellerKeys[sIdx], _canBond(c));
    }

    /// @dev A sub-order of `processId` paying `p`, the first buyer's with
    ///      seller `sIdx`, signed for the running total the Core holds plus
    ///      `p`, whose agreement is named after `tag`.
    function _commitSubBy(bytes32 processId, string memory tag, uint256 sIdx, uint256 p) internal {
        // Read current accumulator to build a valid commitment
        (,, uint256 currentCum,) = core.processes(processId);

        CommitmentTypes.Commitment memory c = CommitmentTypes.Commitment({
            processId: processId, // sub-order: non-zero processId
            buyer: buyer,
            seller: sellers[sIdx],
            token: address(token),
            payment: p,
            runningTotal: currentCum + p,
            checkoutHash: keccak256(abi.encodePacked(tag, saltCounter)),
            salt: ++saltCounter,
            commitDeadline: block.timestamp + 1 hours
        });
        _commit(c, BUYER_KEY, sellerKeys[sIdx], _subAdmissible(processId, c));
    }

    /// @dev Send `c` signed with both keys. A commit that lands is tracked,
    ///      with its status and its bonds; one the Core refuses though it is
    ///      `admissible` sets `validCallRefused`. Returns the order's process
    ///      id, zero when the commit did not land.
    function _commit(CommitmentTypes.Commitment memory c, uint256 buyerKey, uint256 sellerKey, bool admissible)
        internal
        returns (bytes32)
    {
        bytes32 digest = _digest(c.hashStruct());
        try core.commit(c, _sign(buyerKey, digest), _sign(sellerKey, digest)) returns (
            bytes32 processId, bytes32 orderHash
        ) {
            if (c.processId == bytes32(0)) processIds.push(processId);
            trackedOrders.push(TrackedOrder({orderHash: orderHash, processId: processId, commitment: c}));
            _updateStatus(orderHash);
            _landed(c);
            return processId;
        } catch {
            if (admissible) validCallRefused = true;
            return bytes32(0);
        }
    }

    /// @dev The process a resolve action draws: its id, its root buyer and
    ///      its open orders. The list is empty, and the action does nothing,
    ///      when no process is tracked, when fewer than `atLeast` orders are
    ///      open, or when the tracked orders are not the open ones.
    function _openProcess(uint8 processIdx, uint256 atLeast)
        internal
        view
        returns (bytes32 processId, address rootBuyer, CommitmentTypes.Commitment[] memory open)
    {
        if (processIds.length == 0) return (processId, rootBuyer, open);
        processId = processIds[processIdx % processIds.length];
        uint256 activeCount;
        (rootBuyer,,, activeCount) = core.processes(processId);
        if (activeCount < atLeast || rootBuyer == address(0)) return (processId, rootBuyer, open);
        open = _collectActive(processId, activeCount);
    }

    /// @notice Resolve a process (buyer dominance — prank as the process root buyer).
    function action_resolve(uint8 processIdx) external {
        (bytes32 processId, address rootBuyer, CommitmentTypes.Commitment[] memory commitments) =
            _openProcess(processIdx, 1);
        if (commitments.length == 0) return;

        hevm.prank(rootBuyer);
        try core.resolveProcess(processId, commitments) {
            // Update status for all resolved orders
            for (uint256 i = 0; i < trackedOrders.length; i++) {
                if (trackedOrders[i].processId == processId) {
                    _updateStatus(trackedOrders[i].orderHash);
                }
            }
            for (uint256 i = 0; i < commitments.length; i++) {
                ghostBonds -= 2 * commitments[i].payment + 2 * commitments[i].runningTotal;
            }
        } catch {
            // The buyer's own call on the full list of open orders: nothing
            // in the Core may refuse it.
            validCallRefused = true;
        }
    }

    // ═════════════════════════════════════════════════════════════
    // NEGATIVE TESTS (set violation flag if guard bypassed)
    // ═════════════════════════════════════════════════════════════

    /// @notice Non-buyer cannot resolve (buyer dominance).
    function action_resolve_wrong_sender(uint8 sellerIdx, uint8 processIdx) external {
        (bytes32 processId, address rootBuyer, CommitmentTypes.Commitment[] memory commitments) =
            _openProcess(processIdx, 1);
        if (commitments.length == 0) return;

        address wrongSender = sellers[sellerIdx % 3];
        if (wrongSender == rootBuyer) return;

        hevm.prank(wrongSender);
        try core.resolveProcess(processId, commitments) {
            buyerDominanceViolated = true; // Should never reach here
        } catch {}
    }

    /// @notice Incomplete commitment list must revert (atomic resolution).
    function action_resolve_incomplete(uint8 processIdx) external {
        // Need >= 2 to drop one
        (bytes32 processId, address rootBuyer, CommitmentTypes.Commitment[] memory full) = _openProcess(processIdx, 2);
        if (full.length == 0) return;

        // Drop the last element
        CommitmentTypes.Commitment[] memory incomplete = new CommitmentTypes.Commitment[](full.length - 1);
        for (uint256 i = 0; i < incomplete.length; i++) {
            incomplete[i] = full[i];
        }

        hevm.prank(rootBuyer);
        try core.resolveProcess(processId, incomplete) {
            atomicResolutionViolated = true; // Should never reach here
        } catch {}
    }

    // ═════════════════════════════════════════════════════════════
    // PROPERTIES (checked by Echidna after each test sequence)
    // ═════════════════════════════════════════════════════════════

    /// @notice Solvency: core holds enough tokens to cover all outstanding
    ///         bonds. buyerBond = 2 × payment, sellerBond = 2 × cumVal.
    function echidna_solvency() external view returns (bool) {
        uint256 expectedBonds = 0;
        for (uint256 i = 0; i < trackedOrders.length; i++) {
            bytes32 h = trackedOrders[i].orderHash;
            if (core.orderStatus(h) == 1) {
                // committed (active)
                CommitmentTypes.Commitment memory c = trackedOrders[i].commitment;
                expectedBonds += 2 * c.payment; // buyer bond
                expectedBonds += 2 * c.runningTotal; // seller bond
            }
        }
        return token.balanceOf(address(core)) >= expectedBonds;
    }

    /// @notice Active count consistency: stored activeOrderCount matches
    ///         the actual count of committed orders for each tracked process.
    function echidna_active_count_consistent() external view returns (bool) {
        for (uint256 p = 0; p < processIds.length; p++) {
            bytes32 pid = processIds[p];
            uint256 counted = 0;
            for (uint256 i = 0; i < trackedOrders.length; i++) {
                if (trackedOrders[i].processId == pid && core.orderStatus(trackedOrders[i].orderHash) == 1) {
                    counted++;
                }
            }
            (,,, uint256 stored) = core.processes(pid);
            if (stored != counted) return false;
        }
        return true;
    }

    /// @notice Cumulative value accounting: process accumulator equals
    ///         the sum of all order payments in that process (active + resolved).
    function echidna_cumulative_accounting() external view returns (bool) {
        for (uint256 p = 0; p < processIds.length; p++) {
            bytes32 pid = processIds[p];
            uint256 sumPayments = 0;
            for (uint256 i = 0; i < trackedOrders.length; i++) {
                if (trackedOrders[i].processId == pid) {
                    uint8 status = core.orderStatus(trackedOrders[i].orderHash);
                    if (status >= 1) {
                        // committed or resolved
                        sumPayments += trackedOrders[i].commitment.payment;
                    }
                }
            }
            (,, uint256 storedCum,) = core.processes(pid);
            if (storedCum != sumPayments) return false;
        }
        return true;
    }

    /// @notice State monotonicity: orderStatus can only move forward
    ///         (0 → 1 → 2), never backwards. Catches storage collision
    ///         or resurrection bugs.
    function echidna_state_monotonicity() external view returns (bool) {
        for (uint256 i = 0; i < trackedOrders.length; i++) {
            bytes32 h = trackedOrders[i].orderHash;
            uint8 current = core.orderStatus(h);
            if (current < maxObservedStatus[h]) return false;
        }
        return true;
    }

    /// @notice Token conservation, as a property of the Core: the Core holds
    ///         exactly the bonds of the orders it accepted and has not paid
    ///         out (a ghost the actions keep: 2·payment + 2·runningTotal in at
    ///         each commit that landed, the same out at each resolve), no more
    ///         and no less. The ERC-20 alone does not give this: a Core that
    ///         pulled or paid any other amount fails it.
    function echidna_token_conservation() external view returns (bool) {
        return token.balanceOf(address(core)) == ghostBonds;
    }

    /// @notice A call the Core must accept was accepted: a commit both
    ///         parties signed and can bond (onto an open process, for a
    ///         sub-order), or the buyer's resolve with every open order. The
    ///         actions catch every revert, so without this a Core that
    ///         refused everything would satisfy every other property.
    function echidna_valid_calls_land() external view returns (bool) {
        return !validCallRefused;
    }

    /// @notice Buyer dominance: non-buyer resolve must always revert.
    function echidna_buyer_dominance() external view returns (bool) {
        return !buyerDominanceViolated;
    }

    /// @notice Atomic resolution: incomplete commitment list must always revert.
    function echidna_atomic_resolution() external view returns (bool) {
        return !atomicResolutionViolated;
    }

    // ═════════════════════════════════════════════════════════════
    // INTERNALS
    // ═════════════════════════════════════════════════════════════

    /// @dev Compute EIP-712 digest from struct hash, under the domain the Core
    ///      itself reports, so a harness whose domain had drifted from the
    ///      Core's would sign nothing the Core accepts (and
    ///      `EchidnaHarnessesLiveTest` would fail).
    function _digest(bytes32 structHash) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", core.DOMAIN_SEPARATOR(), structHash));
    }

    /// @dev Sign a digest with a known private key via HEVM.
    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = hevm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _bound(uint256 x, uint256 min, uint256 max) internal pure returns (uint256) {
        if (max < min) return min;
        if (x < min) return min;
        if (x > max) return max;
        return x;
    }

    /// @dev Whether both parties of `c` hold their bonds: the buyer twice the
    ///      payment, the seller twice the running total (or both together when
    ///      one wallet is both).
    function _canBond(CommitmentTypes.Commitment memory c) internal view returns (bool) {
        uint256 buyerBond = 2 * c.payment;
        uint256 sellerBond = 2 * c.runningTotal;
        if (c.buyer == c.seller) return token.balanceOf(c.buyer) >= buyerBond + sellerBond;
        return token.balanceOf(c.buyer) >= buyerBond && token.balanceOf(c.seller) >= sellerBond;
    }

    /// @dev A sub-order the Core must accept: onto an open process of the
    ///      same buyer (a process of buyer2's refuses another buyer's
    ///      sub-order, as it must), with both bonds held.
    function _subAdmissible(bytes32 processId, CommitmentTypes.Commitment memory c) internal view returns (bool) {
        (address rootBuyer,,, uint256 open) = core.processes(processId);
        return open != 0 && rootBuyer == c.buyer && _canBond(c);
    }

    /// @dev Add a landed commitment's two bonds to the ghost.
    function _landed(CommitmentTypes.Commitment memory c) internal {
        ghostBonds += 2 * c.payment + 2 * c.runningTotal;
    }

    /// @dev Record the highest observed status for an order.
    function _updateStatus(bytes32 h) internal {
        uint8 current = core.orderStatus(h);
        if (current > maxObservedStatus[h]) {
            maxObservedStatus[h] = current;
        }
    }

    /// @dev Collect all active (committed) commitments for a process.
    ///      Returns the Commitment structs needed by resolveProcess().
    function _collectActive(bytes32 processId, uint256 required)
        internal
        view
        returns (CommitmentTypes.Commitment[] memory)
    {
        CommitmentTypes.Commitment[] memory result = new CommitmentTypes.Commitment[](required);
        uint256 j = 0;
        for (uint256 i = 0; i < trackedOrders.length; i++) {
            if (trackedOrders[i].processId == processId && core.orderStatus(trackedOrders[i].orderHash) == 1) {
                if (j >= required) return new CommitmentTypes.Commitment[](0);
                result[j++] = trackedOrders[i].commitment;
            }
        }
        if (j != required) return new CommitmentTypes.Commitment[](0);
        return result;
    }
}
