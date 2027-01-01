/**
 * @figaro-protocol/sdk/agent — Action Proposer
 *
 * Analyzes process state and proposes valid next actions.
 * Pure function — no side effects, no signing, no submission.
 *
 * Each ProposedAction includes:
 *   - Type and human-readable description
 *   - Pre-validated parameters
 *   - Resolution math (the payouts a resolve produces)
 *
 * The agent (human or autonomous) decides which to execute.
 */

import type { Hex, Address, Process, Commitment, ResolutionBreakdown } from "../types.js";
import type { RegisteredProcessDesign } from "../registries/types.js";
import { OrderState } from "../types.js";
import { calculateBonds, calculateResolution } from "../bonds.js";
import { orderToCommitment, ZERO_PROCESS_ID } from "../commitments.js";
import type { ResolutionUniverse } from "../events.js";

// ── Action types ────────────────────────────────────────────────────────────

export type ActionType =
    | "initiate-process"
    | "resolve-process"
    | "attest-as-seller"
    | "attest-as-buyer";

export interface BaseAction {
    type: ActionType;
    /** Human/LLM-readable description of what this action does. */
    description: string;
    /** Process this action operates on. */
    processId: Hex;
    /** The path the process runs on (`Process.path`), copied from the
     *  process the action was proposed for. `executeAction` sends an action
     *  on the batch path to a relay, never to `FigaroCore` or the
     *  attestation coordinator, which do not know a batched process. Absent,
     *  the action goes to the direct path, as it always has. */
    path?: ResolutionUniverse;
    /** The batch verifier that holds the process (`Process.batchVerifier`):
     *  `executeAction` signs a batch-path action for it. Absent, the
     *  deployment's live verifier. */
    batchVerifier?: Address;
}

export interface InitiateProcessAction extends BaseAction {
    type: "initiate-process";
    /** The buyer that would originate — the agent's own address. */
    buyer: Address;
    /** The discovered process design being instantiated. Identity IS the hash. */
    processDesignHash: Hex;
    /** Pointer to the process design document; the agent hydrates it (off-SDK) to
     *  build the agreement(s) the parties sign. */
    contentURI: string;
    /** Author-of-record of the process design (its registry `registeredBy`). */
    registeredBy: Address;
}

export interface ResolveProcessAction extends BaseAction {
    type: "resolve-process";
    /** The buyer address that must call resolveProcess. */
    caller: Address;
    /**
     * Commitment structs for all active orders.
     * Must be supplied for resolveProcess (FigaroCore re-derives hashes).
     */
    commitments: Commitment[];
    /** Per-order resolution breakdown. */
    settlements: Array<{
        orderHash: Hex;
        seller: Address;
        resolution: ResolutionBreakdown;
    }>;
    /** Total payout to buyer across all orders. */
    totalBuyerPayout: bigint;
    /** Total payout to all sellers across all orders. */
    totalSellerPayout: bigint;
}

export interface AttestAction extends BaseAction {
    type: "attest-as-seller" | "attest-as-buyer";
    /** The address that should submit the attestation. */
    attester: Address;
    /** Orders this address can attest against. */
    orderHashes: Hex[];
    /**
     * clauseId for the attestation. The proposer does not choose one — an
     * attestation names a specific clause committed in the target's signed
     * agreement, and only the agent (which holds the hydrated agreement) knows
     * which. It is supplied at execution time via `ActionExecutionInputs`; a
     * clauseId absent from the target's agreement makes the coordinator's
     * inclusion-proof gate reject the call.
     */
    clauseId?: Hex;
    /** Optional stage; the executor reads `inputs.attestation.stage`. */
    stage?: number;
    /** Optional content. The executor does not read it and has no default: the
     *  caller passes `contentRef` in `inputs.attestation` — `keccak256(content)`,
     *  or the clause's own fingerprint to RE-ASSERT the committed clause. */
    content?: Hex;
}

export type ProposedAction =
    | InitiateProcessAction
    | ResolveProcessAction
    | AttestAction;

// ── Proposer ────────────────────────────────────────────────────────────────

/**
 * Analyze a process and propose all valid actions for the given address.
 *
 * `resolveProcess` requires the original Commitment structs. `Order` carries
 * every Commitment field, so the proposer reconstructs them here (via
 * `orderToCommitment`) — no separate supply needed. A ROOT order's rebuilt
 * commitment still carries the DERIVED processId; the executor restores the
 * signed `processId = 0` at submission (it needs chain context the proposer,
 * being pure, does not have).
 *
 * @param process   The process to analyze.
 * @param myAddress The address we're proposing for.
 * @returns         Array of valid actions, ordered by priority.
 */
export function proposeActions(process: Process, myAddress: Address): ProposedAction[] {
    const actions: ProposedAction[] = [];
    // Each action carries its process's path. On the batch path the
    // executor can do what it does on the direct path, a resolve and an
    // attestation, through a relay: the same actions are proposed, and the
    // executor sends each one where it can land.
    const onPath = {
        ...(process.path ? { path: process.path } : {}),
        ...(process.batchVerifier ? { batchVerifier: process.batchVerifier } : {}),
    };
    const lc = myAddress.toLowerCase();
    const isBuyer = process.rootBuyer.toLowerCase() === lc;

    const activeOrders = [...process.orders.values()].filter(
        (o) => o.state === OrderState.Active,
    );

    const mySellerOrders = [...process.orders.values()].filter(
        (o) => o.seller.toLowerCase() === lc,
    );

    // ── Buyer actions ───────────────────────────────────────────────────

    if (isBuyer && activeOrders.length > 0 && !process.resolved) {
        // 1. Resolve process (highest priority buyer action)
        const settlements = activeOrders.map((o) => {
            const { sellerBond, buyerBond } = calculateBonds(o.runningTotal, o.payment);
            const resolution = calculateResolution(o.payment, sellerBond, buyerBond);
            return { orderHash: o.orderHash, seller: o.seller, resolution };
        });

        const totalBuyerPayout = settlements.reduce(
            (sum, s) => sum + s.resolution.buyerPayout, 0n,
        );
        const totalSellerPayout = settlements.reduce(
            (sum, s) => sum + s.resolution.sellerPayout, 0n,
        );

        actions.push({
            ...onPath,
            type: "resolve-process",
            description: `Resolve process with ${activeOrders.length} active order(s). ` +
                `You receive ${totalBuyerPayout} back; sellers receive ${totalSellerPayout} total.` +
                (process.path === "batch" ? " The process is on the batch path: the resolve goes through a relay." : ""),
            processId: process.processId,
            caller: process.rootBuyer,
            // Reconstructed from the active orders; the executor restores each
            // root's signed processId=0 before submitting.
            commitments: activeOrders.map(orderToCommitment),
            settlements,
            totalBuyerPayout,
            totalSellerPayout,
        });

        // NO runtime compose verb: composition is the DESIGNER's act — the
        // buyer selects a process design and originates from it
        // (`originateChain`), never extends a live process ad hoc. Never add
        // a "commit-sub-order" arm here — a runtime compose verb is an
        // authority violation.

        // 2. Attest as buyer
        actions.push({
            ...onPath,
            type: "attest-as-buyer",
            description: `Submit an attestation for ${activeOrders.length} order(s) as the buyer.`,
            processId: process.processId,
            attester: myAddress,
            orderHashes: activeOrders.map((o) => o.orderHash),
        });
    }

    // ── Seller actions ──────────────────────────────────────────────────

    if (mySellerOrders.length > 0) {
        const activeSellerOrders = mySellerOrders.filter(
            (o) => o.state === OrderState.Active,
        );

        if (activeSellerOrders.length > 0) {
            // Attest as seller
            actions.push({
                ...onPath,
                type: "attest-as-seller",
                description: `Submit an attestation for ${activeSellerOrders.length} order(s) as the seller.`,
                processId: process.processId,
                attester: myAddress,
                orderHashes: activeSellerOrders.map((o) => o.orderHash),
            });
        }
    }

    return actions;
}

/**
 * Propose origination actions from the discovered process design catalog — the
 * cold-start "act" verb. `proposeActions` reasons about processes the agent is
 * already IN; this reasons about processes it could START, one per live-staked
 * process design. Pure over discovery output (`FigaroContext.getProcessDesigns()`).
 *
 * These are OPPORTUNITIES, not executable-from-nothing: originating a process
 * is a two-party commit, so executing one still needs the counterparty's
 * signature (gathered off-SDK via a coordination channel) supplied at execution.
 *
 * @param processDesigns The live process designs to consider (typically all discovered).
 * @param myAddress  The prospective buyer — the agent's own address.
 */
export function proposeInitiations(
    processDesigns: RegisteredProcessDesign[],
    myAddress: Address,
): InitiateProcessAction[] {
    return processDesigns.map((a) => ({
        type: "initiate-process",
        description:
            `Initiate a new process from process design ${a.processDesignHash}. ` +
            `You would be the root buyer; sellers co-sign from the process design's roles.`,
        // No process exists yet — FigaroCore derives the id at root commit.
        processId: ZERO_PROCESS_ID,
        buyer: myAddress,
        processDesignHash: a.processDesignHash,
        contentURI: a.contentURI,
        registeredBy: a.registeredBy,
    }));
}

/**
 * Filter proposed actions by type.
 */
export function filterActions<T extends ActionType>(
    actions: ProposedAction[],
    type: T,
): Extract<ProposedAction, { type: T }>[] {
    return actions.filter((a) => a.type === type) as Extract<ProposedAction, { type: T }>[];
}
