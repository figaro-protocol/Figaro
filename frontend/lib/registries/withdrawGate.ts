"use client";

/**
 * withdrawGate — the ADVISORY, off-chain half of the K4 commits==resolves gate.
 *
 * A clause's, a process design's or a registered agreement's designer of record
 * must not reclaim their registration stake while trades COMPOSED FROM it are
 * still in flight. The whole join lives in `@figaro-protocol/sdk/derive`
 * (`deriveInFlightOrders` + `deriveClauseWithdrawGate` /
 * `deriveProcessDesignWithdrawGate` / `deriveAgreementWithdrawGate`, the last two
 * attributing an order by its verified agreement's decoded provenance
 * `{ agreementHash, processDesignHash }`) — this hook does
 * ONLY the I/O the SDK deliberately does not: read the order events through
 * the indexer (`getCoreEvents`, every order emitter, cached and chunked), then
 * fetch each in-flight order's pinned agreement from IPFS. It never re-derives
 * the count.
 *
 * The join is derived at read time, never stored: in-flight orders come from
 * the reconstructed topology; each order's agreement (hash-verified) names the
 * clauses it composes. An order this wallet never witnessed resolves to a null
 * agreement (no witnessed URI — bodies are PARTY-PRIVATE) — the SDK gate
 * counts that as unverified and SURFACES it as a caveat, never a block:
 * blocking on unverifiable foreign trades would dead-lock every designer's
 * withdraw — and nothing on-chain locks the stake on unrevealed trades anyway
 * (FigaroCore holds no composition provenance, so this gate has no on-chain
 * enforcement). Only VERIFIED in-flight
 * trades block (`canWithdraw === (inFlightCount === 0)`). A chain-read
 * failure, or a failed read of a body this wallet DID witness, is different —
 * the state is genuinely unknown — so the gate is `absent` and a surface
 * offers no reclaim affordance at all.
 */

import { useEffect, useMemo, useState } from "react";
import { PENDING, readNetwork, applyUntilCleanup, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import {
    deriveInFlightOrders,
    deriveClauseWithdrawGate,
    deriveProcessDesignWithdrawGate,
    deriveAgreementWithdrawGate,
    type InFlightAgreement,
    type WithdrawGate,
} from "@figaro-protocol/sdk/derive";
import { activeChain } from "@/lib/shared/chains";
import { CONTRACTS } from "@/lib/core/contracts";
import { getCoreEvents } from "@/lib/core/indexer";
import { fetchAgreement, witnessedAgreementUri } from "@/lib/core/agreementFetch";
import { useWitnessHolder } from "@/lib/core/useWitnessHolder";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { AGREEMENT_KIND, CLAUSE_KIND, PROCESS_DESIGN_KIND } from "@/lib/registries/contracts";
import { isAddressHex } from "@/lib/shared/evm";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";

export type WithdrawClauseOrProcessDesign =
    | { kind: "clause"; clauseKey: `0x${string}` }
    | { kind: "process-design"; processDesignHash: `0x${string}` }
    | { kind: "agreement"; agreementHash: `0x${string}` };

/** Where a registration stands in the list of keys, by its family's target. */
export function registrationOf(target: WithdrawClauseOrProcessDesign): { kind: `0x${string}`; key: `0x${string}`; noun: "clause" | "agreement" | "process design" } {
    switch (target.kind) {
        case "clause": return { kind: CLAUSE_KIND, key: target.clauseKey, noun: "clause" };
        case "process-design": return { kind: PROCESS_DESIGN_KIND, key: target.processDesignHash, noun: "process design" };
        case "agreement": return { kind: AGREEMENT_KIND, key: target.agreementHash, noun: "agreement" };
    }
}

/** Read every in-flight order off-chain, then resolve each to its committed
 *  agreement (best-effort — an order `holder` never witnessed has no URI and
 *  resolves to null, which the SDK gate counts as unverified: surfaced, never
 *  blocking). */
async function resolveInFlightAgreements(holder: WitnessHolder | null): Promise<InFlightAgreement[]> {
    // Both resolution paths: the verifier emits the Core's own order and
    // process events for every batched commit and resolution, so an in-flight
    // batched order gates a withdrawal exactly as a direct one does. The
    // derivation is the SDK's; only the chain read is here, through the
    // indexer's cached reader, chunked under a provider's block-range cap.
    // The gate is compared with a second reading and fails on a
    // disagreement: the chain never checks this gate again, and a reclaim it
    // opened on a dropped `OrderCommitted` would forfeit the design's counts,
    // and its key could never be registered again.
    const { events } = await getCoreEvents(activeChain.id);
    const refs = deriveInFlightOrders(events);
    return Promise.all(
        refs.map(async (ref) => {
            // An order this wallet never witnessed has no URI and makes no
            // read: it is unverified (the SDK gate's caveat, never a block).
            if (!witnessedAgreementUri(holder, ref.checkoutHash)) return { processId: ref.processId, agreement: null };
            // A witnessed order whose body failed to read is UNKNOWN state —
            // the whole gate is absent, never "unverified" (which would enable
            // the reclaim on a failed read).
            const read = await fetchAgreement(ref.checkoutHash, null, { holder });
            if (read.status !== "present") throw new Error(`agreement ${ref.checkoutHash} unreadable`);
            return { processId: ref.processId, agreement: read.value };
        }),
    );
}

/**
 * The withdraw gate for one clause, process design or agreement, as a
 * `NetworkRead`: `pending` while reading (and for a null target), `absent`
 * when the chain or a witnessed body could not be read — the surface then
 * renders no reclaim affordance — and `present` once derived. Only VERIFIED
 * in-flight trades block (`gate.canWithdraw === (gate.inFlightCount === 0)`);
 * `gate.unverifiedCount > 0` is a caveat via `withdrawUnverifiedCaveat`.
 */
// lint-allow-duplicate-symbol: the hook that derives the SDK's WithdrawGate from the chain and IPFS
export function useWithdrawGate(clauseOrProcess: WithdrawClauseOrProcessDesign | null): {
    gate: NetworkRead<WithdrawGate>;
} {
    const [gate, setGate] = useState<NetworkRead<WithdrawGate>>(PENDING);
    // The wallet whose witnessed agreements are read, by its own key: a new
    // holder reads again.
    const holder = useWitnessHolder();
    const holderKey = holder ? `${holder.chainId}:${holder.address.toLowerCase()}` : null;

    // A stable identity for the clause or process design so the effect re-runs only
    // when the target changes (a process design is identified by its process design hash).
    const clauseOrProcessDesignKey = useMemo(() => {
        if (!clauseOrProcess) return null;
        const { kind, key } = registrationOf(clauseOrProcess);
        return `${kind}:${key}`;
    }, [clauseOrProcess]);

    // A new target reads as pending from the render it changes in
    // (`useDepsChanged`); the effect reads the chain only.
    const targetChanged = useDepsChanged([clauseOrProcessDesignKey, holderKey]);
    if (targetChanged) setGate(PENDING);
    // A disagreement found after the gate opened reads it again, and the
    // read fails, so no reclaim stays offered on rows put in doubt.
    const disagreed = useHistoryDisagreements();

    useEffect(() => {
        const core = CONTRACTS.core;
        if (!clauseOrProcess || !isAddressHex(core)) return;
        return applyUntilCleanup(readNetwork("useWithdrawGate", async () => {
            const agreements = await resolveInFlightAgreements(holder);
            return clauseOrProcess.kind === "clause"
                ? deriveClauseWithdrawGate(clauseOrProcess.clauseKey, agreements)
                : clauseOrProcess.kind === "process-design"
                    ? deriveProcessDesignWithdrawGate(clauseOrProcess.processDesignHash, agreements)
                    : deriveAgreementWithdrawGate(clauseOrProcess.agreementHash, agreements);
        }), setGate);
        // clauseOrProcessDesignKey and holderKey capture the meaningful identity;
        // clauseOrProcess and holder are read fresh in the closure from the
        // same render that produced the keys.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clauseOrProcessDesignKey, holderKey, disagreed]);

    return { gate };
}

/** The events the gate reads, and the line a surface shows beside a gate
 *  that failed because the two services disagree on them
 *  (`HistoryDisagreementNotice`). */
export const WITHDRAW_GATE_EVENTS = ["OrderCommitted", "OrderResolved", "ProcessResolved"] as const;
export const WITHDRAW_GATE_UNDECIDED = "Whether this stake can be reclaimed could not be decided, so no reclaim is offered.";

/** Whether the reclaim affordance may be enabled: the gate is read and no
 *  VERIFIED in-flight trade composes the registration. */
export function withdrawGateOpen(gate: NetworkRead<WithdrawGate>): boolean {
    return gate.status === "present" && gate.value.inFlightCount === 0;
}

/** Human-readable reason a stake can't be reclaimed yet, or null when it can
 *  (or when the gate is absent or failed — a surface shows no affordance for it, so no
 *  reason either). Only VERIFIED in-flight trades block (`inFlightCount > 0`);
 *  unverified trades are a caveat (`withdrawUnverifiedCaveat`), not a reason. */
export function withdrawBlockedReason(gate: NetworkRead<WithdrawGate>): string | null {
    if (gate.status === "pending") return "Checking for in-flight trades composed from this registration…";
    if (gate.status === "absent" || gate.status === "failed" || gate.value.canWithdraw) return null;
    const n = gate.value.inFlightCount;
    return `Cannot reclaim the stake yet: ${n} in-flight trade${n === 1 ? "" : "s"} still compose${n === 1 ? "s" : ""} this registration. The stake frees once every composed trade has resolved.`;
}

/** Informational caveat when unverifiable in-flight trades exist, or null.
 *  Never blocks: agreement bodies are party-private, so a reader cannot check
 *  a stranger's trade — and on-chain enforcement (the inclusion-proof model,
 *  arriving with the prover) doesn't lock the stake on unrevealed trades
 *  either. Rendered alongside an ENABLED reclaim affordance. */
export function withdrawUnverifiedCaveat(gate: NetworkRead<WithdrawGate>): string | null {
    if (gate.status !== "present" || gate.value.unverifiedCount === 0) return null;
    const n = gate.value.unverifiedCount;
    return `${n} in-flight trade${n === 1 ? "" : "s"} could not be checked — agreement terms are party-private, so trades this wallet is not a party to are unverifiable here. They do not block the reclaim: no contract ties a stake to an open trade.`;
}
