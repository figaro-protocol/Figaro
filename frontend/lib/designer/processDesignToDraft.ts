/**
 * processDesignToDraft — hydrates a `DesignSnapshot` from a HYDRATED
 * process design (the process design pinned on the list of keys under the process design kind beside every agreement's
 * registered agreement, each verified). Powers the "Fork" button: a published
 * process design is read, this helper turns it into a localStorage draft under a
 * new slug, and the canvas opens at /processes/designer/edit?slug=<new-slug>.
 *
 * The process design carries structure (agreements + the topology parents in each
 * entry's own `follows`) and, per agreement, the registered agreement it binds —
 * no payment (payment is a runtime value). Each agreement is reconstructed
 * into a display Order with a synthetic agreement (built from its clauses +
 * topology parents) seeded into the store so the canvas resolves it by hash.
 * Each agreement keeps binding its registered agreement (`registeredByOrderId`)
 * — unless the caller names its key among `composeKeys`, in which case the
 * agreement's clauses are carried into `clausesByOrderId` for the designer to
 * compose anew (an imported agreement no registry binds yet).
 */

import {
    anchorRegisteredAgreement,
    isBytes32Hex,
    isPlainRecord,
    planProcessOrders,
    boundAgreement,
    type RegisteredAgreement,
    type Hex,
    type HydratedProcessDesign,
} from "@figaro-protocol/sdk";
import { ZERO_ADDRESS } from "@/lib/shared/evm";
import { processDesignHashOf, type ProcessDesign } from "@/lib/shared/processDesign";
import { fetchRegisteredAgreement, getProcessDesignRefusal, hydrateOrReject } from "@/lib/registries/useAgreementRegistry";
import { safeJsonParse } from "@/lib/shared/safeJson";
import type { ClauseFields } from "@/lib/shared/clauseFields";
import { extractErrorMessage } from "@/lib/shared/errors";
import type { DesignSnapshot } from "./syntheticDesignStore";
import { Order } from "@/lib/core/store";
import { buildSyntheticOrder, syntheticAddress } from "./syntheticProcess";

/** 1.0 — display-only payment; the process design itself carries none. */
const DISPLAY_PAYMENT = 1_000_000_000_000_000_000n;
const SYNTHETIC_PROCESS_ID = `0x${"00".repeat(32)}` as `0x${string}`;

/**
 * Reconstruct displayable orders from a process design: each process design order → a
 * synthetic agreement (from its clauses + topology parents) seeded into the store
 * so the canvas resolves it by hash. Used by the fork path and the read-only
 * `/view` resolver.
 */
export function processDesignToOrders(hydrated: HydratedProcessDesign): Order[] {
    // The process design is party-agnostic. For DISPLAY (fork / read-only /view) we
    // reconstruct synthetic parties — one shared synthetic buyer (rootBuyer) +
    // a distinct synthetic seller per order. Real parties bind at
    // adoption/checkout, never from the process design. The nodes come from the ONE
    // process design walk (`planProcessOrders` — commit order, local parent edges);
    // per-order build→hash→save→assemble is the shared `buildSyntheticOrder`.
    return planProcessOrders(hydrated).map((planned) =>
        buildSyntheticOrder({
            orderId: planned.nodeId as `0x${string}`,
            processId: SYNTHETIC_PROCESS_ID,
            buyer: syntheticAddress(0),
            seller: syntheticAddress(planned.index + 1),
            token: ZERO_ADDRESS,
            payment: DISPLAY_PAYMENT,
            salt: BigInt(planned.index + 1),
            clauseFields: planned.clauses as ClauseFields,
            follows: planned.parentLocalIds,
        }).order,
    );
}

export function processDesignToDraft(
    hydrated: HydratedProcessDesign,
    options: { slug: string; name?: string; composeKeys?: ReadonlySet<string> },
): DesignSnapshot {
    const { processDesign } = hydrated;
    const orders = processDesignToOrders(hydrated);
    const compose = (key: Hex) => options.composeKeys?.has(key.toLowerCase()) ?? false;
    const registeredByOrderId: Record<string, Hex> = {};
    const clausesByOrderId: Record<string, Record<string, Record<string, unknown>>> = {};
    for (const entry of processDesign.agreements) {
        if (compose(entry.agreementHash)) clausesByOrderId[entry.id] = { ...boundAgreement(hydrated, entry).clauses };
        else registeredByOrderId[entry.id] = entry.agreementHash;
    }
    return {
        slug: options.slug,
        name: options.name ?? "Forked process design",
        processId: SYNTHETIC_PROCESS_ID,
        nextOrderIndex: orders.length,
        nextSellerIndex: orders.length + 1,
        orders,
        clausesByOrderId,
        ...(Object.keys(registeredByOrderId).length > 0 ? { registeredByOrderId } : {}),
        // Process-design-scoped clauses travel as their own level — never smeared
        // onto an order (scope placement is verified at build/publish).
        ...(processDesign.processDesignClauses && Object.keys(processDesign.processDesignClauses).length > 0
            ? { processDesignClauses: processDesign.processDesignClauses }
            : {}),
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
}

/** Result of reading pasted composition JSON (the composition-assist import). */
export type ParsedProcessDesignResult =
    | { ok: true; processDesign: ProcessDesign; agreements: Record<string, unknown> }
    | { ok: false; error: string };

/**
 * Parse text pasted as a composition — the composition-assist import
 * surface, where the JSON comes from the designer's own agent rather than a
 * chain-anchored URI (so there is no processDesignHash to check integrity
 * against; soundness is the bar). Accepts the handoff shape
 * `{ processDesign, agreements }` (the process design and the agreements newly composed
 * for it, keyed by agreement hash) or a bare process design. Shape-checks the order
 * entries, then probes the composition through `processDesignHashOf` — the
 * same walk the registry key uses — so anything it cannot hash is rejected
 * here with a message instead of failing later at publish.
 */
export function parseProcessDesignJson(text: string): ParsedProcessDesignResult {
    const parsed = safeJsonParse<unknown>(text);
    if (parsed === null) return { ok: false, error: "Not valid JSON." };
    if (!isPlainRecord(parsed)) {
        return { ok: false, error: "A composition is a JSON object: `{ processDesign, agreements }`, or a process design with an `agreements` array." };
    }
    const bundle = parsed as { processDesign?: unknown; agreements?: unknown };
    const isBundle = typeof bundle.processDesign === "object" && bundle.processDesign !== null && !Array.isArray(bundle.agreements);
    const candidate = (isBundle ? bundle.processDesign : parsed) as { agreements?: unknown; processDesignClauses?: unknown };
    const agreementDocs = isBundle && typeof bundle.agreements === "object" && bundle.agreements !== null
        ? bundle.agreements as Record<string, unknown>
        : {};
    const entries = candidate.agreements;
    if (!Array.isArray(entries) || entries.length === 0) {
        return { ok: false, error: "A process design carries a non-empty `agreements` array — one agreement per order." };
    }
    for (const entry of entries) {
        const id = (entry as { id?: unknown } | null)?.id;
        const agreementHash = (entry as { agreementHash?: unknown } | null)?.agreementHash;
        const clauses = (entry as { clauses?: unknown } | null)?.clauses;
        if (typeof entry !== "object" || entry === null || typeof id !== "string" || !isBytes32Hex(agreementHash)
            || typeof clauses !== "object" || clauses === null || Array.isArray(clauses)) {
            return { ok: false, error: "Each agreement needs a string `id`, an `agreementHash` (the 32-byte key of a registered agreement) and a `clauses` object (the agreement's own fills)." };
        }
        const unkeyed = Object.keys(clauses).find((k) => !isBytes32Hex(k));
        if (unkeyed !== undefined) {
            return { ok: false, error: `Each clause is named by its clause key (the 32-byte hash of its pinned spec); "${unkeyed}" is not one.` };
        }
    }
    const processDesignClauses = candidate.processDesignClauses;
    if (processDesignClauses !== undefined && (typeof processDesignClauses !== "object" || processDesignClauses === null
        || Object.keys(processDesignClauses).some((k) => !isBytes32Hex(k)))) {
        return { ok: false, error: "`processDesignClauses` maps clause keys (the 32-byte hash of each pinned spec) to the designer's values." };
    }
    const processDesign = candidate as ProcessDesign;
    try {
        processDesignHashOf(processDesign);
    } catch (cause) {
        return { ok: false, error: `The composition does not hash: ${extractErrorMessage(cause, "malformed process design")}` };
    }
    return { ok: true, processDesign, agreements: agreementDocs };
}

/**
 * Hydrate a parsed import: each agreement's agreement is read from the
 * pasted documents (verified against its key) or, when the paste does not
 * carry it, from the list of keys under the agreement kind. Every pasted agreement comes back among
 * `composeKeys` — the agent's composition lands on the canvas as composition
 * (publish registers it unless a registry already binds its key); an order
 * entry the paste names only by key binds that registered agreement. An
 * `error` says an agreement's agreement is absent from both, or that the
 * network could not be read for one the paste names only by key.
 */
export async function hydrateImportedProcessDesign(
    parsed: Extract<ParsedProcessDesignResult, { ok: true }>,
): Promise<{ hydrated: HydratedProcessDesign; composeKeys: Set<string> } | { error: string }> {
    const pasted = new Map<string, RegisteredAgreement>();
    for (const [key, raw] of Object.entries(parsed.agreements)) {
        if (!isBytes32Hex(key)) continue;
        const doc = anchorRegisteredAgreement(raw, key);
        if (doc) pasted.set(key.toLowerCase(), doc);
    }
    const composeKeys = new Set<string>();
    let hydrated: HydratedProcessDesign | null;
    try {
        hydrated = await hydrateOrReject(parsed.processDesign, async (agreementHash) => {
            const key = agreementHash.toLowerCase();
            const local = pasted.get(key);
            if (local) {
                composeKeys.add(key);
                return local;
            }
            return fetchRegisteredAgreement(agreementHash);
        });
    } catch {
        return { error: "The network could not be read for an agreement the pasted composition names only by key, so it was not loaded." };
    }
    if (!hydrated) {
        const refusal = getProcessDesignRefusal(processDesignHashOf(parsed.processDesign));
        if (refusal) return { error: `The pasted composition was not loaded: ${refusal}.` };
        return { error: "An agreement binds an agreement that is neither in the pasted composition nor registered on this network's agreement registry." };
    }
    return { hydrated, composeKeys };
}
