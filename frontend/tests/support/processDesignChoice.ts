/**
 * One registered process design as the process design picker and the cards read it:
 * loaded, live, on the local network, with no image. A test names what it
 * looks at in `over` (the summary, the clauses, the image).
 */
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";
import type { ProcessDesignChoice } from "@/lib/registries/processDesignChoices";

/** A loaded design's document in the least a reader of its shape takes: the
 *  entries, each an order of the one agreement `agreementHash`, with no clause. */
export function loadedDesign(agreementHash: `0x${string}`, entries: readonly { id: string; follows?: readonly string[] }[], name?: string): HydratedProcessDesign {
    return {
        processDesign: { ...(name === undefined ? {} : { name }), agreements: entries.map((entry) => ({ ...entry, agreementHash, clauses: {} })) },
        agreements: { [agreementHash]: { clauses: {} } },
    } as unknown as HydratedProcessDesign;
}

export function processDesignChoice(over: Partial<ProcessDesignChoice> = {}): ProcessDesignChoice {
    return {
        slug: "process-design-9ffb1eb79755a9ab",
        registeredBy: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        processDesignHash: `0x${"ab".repeat(32)}` as `0x${string}`,
        contentURI: "ipfs://QmProcessDesign",
        blockNumber: 1n,
        networkTargets: ["local-anvil"],
        state: "loaded",
        name: "Point of sale",
        summary: null,
        image: null,
        agreementCount: 1,
        clauses: [],
        hydratedProcessDesign: null,
        stakeWithdrawn: false,
        ...over,
    } as ProcessDesignChoice;
}

/** The process designs read, answered with none. One object across renders, as the hook keeps it. */
export const NO_PROCESS_DESIGNS = { read: { status: "present" as const, value: [] as ProcessDesignChoice[] }, refetch: () => undefined };

/** The process designs read, answered with the one design `over` names. */
export const loadedChoices = (over: Partial<ProcessDesignChoice>) => ({
    read: { status: "present" as const, value: [processDesignChoice(over)] },
    refetch: () => undefined,
});
