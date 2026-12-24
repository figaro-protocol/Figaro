"use client";

/**
 * heldValues — at checkout, which values of an enum content field the chain
 * in use holds, read from the contracts a clause spec's
 * `block.checkout.heldValues` hint names (placement 1 of
 * `docs/OPEN_WORLD.md` § "Where a composed contract may stand": a contract
 * supplies the terms a party may choose before anyone signs).
 *
 * The readers, their open registry keyed by standard and the read of one hint
 * are the SDK's (`readHeldValues`, `registerHeldValuesReader`,
 * `sdk/src/heldValues.ts`). This file supplies the chain client and the
 * document fetch of this site, and folds the reads into what a checkout
 * offers, per hinted field:
 *   - the chain in use is not among the hint's chains: the hint says nothing
 *     about it, and every value is offered;
 *   - a reader standard nobody registered, a read that fails, or a read that
 *     resolves empty: no value;
 *   - otherwise: the values the reader found, in the spec's order.
 * A read in flight offers no value either.
 */

import { useChainId, usePublicClient } from "wagmi";
import { readHeldValues, type HeldValues, type HeldValuesContractRead } from "@figaro-protocol/sdk";
import { getClauseSpec, type ClauseSpecWithBlock } from "@/lib/shared/clauseSpecSource";
import { fetchCappedContent, resolveContentUri } from "@/lib/shared/ipfsService";
import { safeJsonFromResponse } from "@/lib/shared/safeJson";
import { presentValue, readNetwork } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";

/** One `block.checkout.heldValues` entry, as the spec loader parses it
 *  (`HeldValuesHint`, `frontend/lib/shared/clauseBlockBinding.ts`). */
type HeldValuesHint = NonNullable<ClauseSpecWithBlock["block"]>["checkout"]["heldValues"][string];

/** The fetch of a policy-style document: its JSON, or null. */
async function fetchJsonDocument(uri: string): Promise<unknown> {
    const url = resolveContentUri(uri);
    if (!url) return null;
    return safeJsonFromResponse(await fetchCappedContent(url));
}

/** The values a checkout offers for one field, from what was read. */
export function offeredValues(values: readonly string[], held: HeldValues | undefined): readonly string[] {
    if (held === "all") return values;
    if (held === undefined) return [];
    return values.filter((v) => held.includes(v));
}

const KEY_SEPARATOR = "\u0000";
const keyOf = (clauseKey: string, field: string) => `${clauseKey}${KEY_SEPARATOR}${field}`;

/** Every hinted field of `clauseKeys` whose hint names contracts on `chainId`. */
function hintedFields(clauseKeys: readonly string[], chainId: number): { key: string; hint: HeldValuesHint }[] {
    return [...new Set(clauseKeys)].sort().flatMap((clauseKey) =>
        Object.entries(getClauseSpec(clauseKey)?.block?.checkout.heldValues ?? {})
            .filter(([, hint]) => hint.contracts[String(chainId)] !== undefined)
            .map(([field, hint]) => ({ key: keyOf(clauseKey, field), hint })));
}

/**
 * The held values of every hinted field of `clauseKeys` on the chain in use.
 * `offered(clauseKey, field, values)` returns what a checkout offers: the
 * values themselves for a field with no hint or no contracts on this chain,
 * the filter's result once the read is in, and none while it is in flight.
 * `specsLoaded` holds the read until the specs that carry the hints are in.
 */
export function useHeldValues(clauseKeys: readonly string[], specsLoaded: boolean): {
    offered: (clauseKey: string, field: string, values: readonly string[]) => readonly string[];
} {
    const chainId = useChainId();
    const publicClient = usePublicClient();
    // The clause keys as one string, so the read reruns only when the set changes.
    const keysText = specsLoaded ? [...new Set(clauseKeys)].sort().join(KEY_SEPARATOR) : "";
    const keysOf = (text: string) => (text === "" ? [] : text.split(KEY_SEPARATOR));
    const hinted = hintedFields(keysOf(keysText), chainId);
    const requestKey = `${chainId}|${hinted.map((h) => h.key).join(",")}`;
    // A read that fails offers none of a hinted field's values, as one in
    // flight does: a value is offered only once the chain said it is held.
    const read = useNetworkRead(
        hinted.length > 0 ? [requestKey, keysText, chainId, !!publicClient] : null,
        () => readNetwork("held values", async () => {
            const readContract: HeldValuesContractRead = (args) => {
                if (!publicClient) return Promise.reject(new Error("no chain client"));
                return publicClient.readContract(args as Parameters<typeof publicClient.readContract>[0]);
            };
            return new Map(await Promise.all(
                hinted.map(async (h) => [h.key, await readHeldValues(h.hint, chainId, { readContract, fetchJson: fetchJsonDocument })] as const),
            ));
        }),
    );
    const held = presentValue(read);
    return {
        offered: (clauseKey, field, values) => {
            const hint = getClauseSpec(clauseKey)?.block?.checkout.heldValues[field];
            if (!hint || hint.contracts[String(chainId)] === undefined) return values;
            return offeredValues(values, held?.get(keyOf(clauseKey, field)));
        },
    };
}
