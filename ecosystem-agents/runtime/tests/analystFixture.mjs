/**
 * The analyst's fixtures, shared by analyst.test.mjs, the live model test
 * (analyst.live.test.mjs) and syncCorpusBothPaths.test.mjs: the fixture
 * corpus and the stand-in contracts.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { keccak256 } from "viem";
import {
    projectProcessGraph, projectResolutionGraph, extractOverlays, projectValueFlow,
} from "@figaro-protocol/sdk/derive";

// ── Stand-in contracts ──────────────────────────────────────────────────────

export const CORE = "0x000000000000000000000000000000000000c0de";
export const VERIFIER = "0x000000000000000000000000000000000000ba7c";
export const { permit2: PERMIT2 } = JSON.parse(fs.readFileSync(
    path.resolve(import.meta.dirname, "../../../test/fixtures/trade-addresses.json"), "utf-8",
));
const ROUTER = "0x00000000000000000000000000000000000000a9";

/** What a call to `address` answers when `coordinator` is the one swap
 *  coordinator on the stand-in chain: it states its Permit2 and its router,
 *  and every other address reverts. */
export function coordinatorAnswer(coordinator, address, functionName) {
    if (String(address).toLowerCase() !== coordinator.toLowerCase()) throw new Error("execution reverted");
    return functionName === "permit2" ? PERMIT2 : ROUTER;
}

// ── A fixture corpus ────────────────────────────────────────────────────────
// Two orders in one process (a value-added chain), one resolved attestation.
// Built from the same event shapes fetchCoreEvents returns, so the projections
// under test are the shipped ones, not re-implementations.

/** A clause key no registry names — the agreement leaf needs a key, never a name. */
export const X_DEMO = `0x${"de".repeat(32)}`;
export const BUYER = "0x1111111111111111111111111111111111111111";
export const SELLER_A = "0x2222222222222222222222222222222222222222";
export const SELLER_B = "0x3333333333333333333333333333333333333333";
export const TOKEN = "0x4444444444444444444444444444444444444444";
export const PROCESS = `0x${"ab".repeat(32)}`;
export const ORDER_A = `0x${"01".repeat(32)}`;
const ORDER_B = `0x${"02".repeat(32)}`;
export const CLAUSE_KEY = `0x${"cc".repeat(32)}`;

const SUBSTANCE = "0xdeadbeef";
export const CONTENT_REF = keccak256(SUBSTANCE);

/** A corpus in the shape `syncCorpus` returns, its graphs the SDK's own
 *  projections of the events and attestations given. */
export function corpusOf({
    core, attestations = [], recovered = [], framedSubstance = new Map(),
    chainId = 31337, syncedToBlock = 99n, committedRoots = 0,
}) {
    const specs = { get: () => undefined, list: () => [] };
    const resolution = projectResolutionGraph(core);
    return {
        chainId,
        fromBlock: 0n,
        syncedToBlock,
        core,
        attestations,
        specs,
        specsLoaded: 0,
        specsSkipped: [],
        recovered,
        framedSubstance,
        substanceRecovered: framedSubstance.size,
        held: { byHash: new Map(), rejected: [], committedRoots },
        graphs: {
            process: projectProcessGraph(core),
            resolution,
            overlays: extractOverlays(recovered, specs),
            valueFlow: projectValueFlow(resolution, [], []),
        },
    };
}

/** `resolutionsRead` false leaves each order's own `OrderResolved` out of the read. */
export function fixtureCorpus({ recovered = true, resolutionsRead = true } = {}) {
    const committed = (orderHash, seller, payment, cumulative, blockNumber) => ({
        orderHash, processId: PROCESS, buyer: BUYER, seller, token: TOKEN,
        payment, runningTotal: cumulative, checkoutHash: `0x${"ee".repeat(32)}`,
        salt: 1n, commitDeadline: 9_999_999_999n, blockNumber,
    });
    const core = {
        orderCommitted: [
            committed(ORDER_A, SELLER_A, 100n, 100n, 10),
            committed(ORDER_B, SELLER_B, 50n, 150n, 11),
        ],
        orderResolved: !resolutionsRead ? [] : [
            { orderHash: ORDER_A, processId: PROCESS, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 20 },
            { orderHash: ORDER_B, processId: PROCESS, sellerPayout: 350n, buyerPayout: 50n, blockNumber: 20 },
        ],
        processResolved: [{ processId: PROCESS, orderCount: 2, blockNumber: 20 }],
        orderSeller: [],
    };
    const attestation = {
        orderHash: ORDER_A, processId: PROCESS, attester: SELLER_A, clauseId: CLAUSE_KEY,
        stage: 1, contentRef: CONTENT_REF, blockNumber: 15, transactionHash: null,
        universe: "direct",
    };
    return corpusOf({
        core,
        attestations: [attestation],
        recovered: [{ event: attestation, content: recovered ? SUBSTANCE : null }],
        framedSubstance: recovered
            ? new Map([[CONTENT_REF.toLowerCase(), `⟦FIGARO-DATA nonce…⟧\n${SUBSTANCE}\n⟦/FIGARO-DATA nonce…⟧`]])
            : new Map(),
        committedRoots: 1,
    });
}
