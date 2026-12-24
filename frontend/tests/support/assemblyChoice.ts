/**
 * One registered process design as the assembly picker and the cards read it:
 * loaded, live, on the local network, with no image. A test names what it
 * looks at in `over` (the summary, the clauses, the image).
 */
import type { AssemblyChoice } from "@/lib/registries/assemblyChoices";

export function assemblyChoice(over: Partial<AssemblyChoice> = {}): AssemblyChoice {
    return {
        slug: "asm-9ffb1eb79755a9ab",
        registeredBy: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        processDesignHash: `0x${"ab".repeat(32)}` as `0x${string}`,
        contentURI: "ipfs://QmAssembly",
        blockNumber: 1n,
        networkTargets: ["local-anvil"],
        state: "loaded",
        name: "Point of sale",
        summary: null,
        image: null,
        agreementCount: 1,
        clauses: [],
        hydratedAssembly: null,
        stakeWithdrawn: false,
        ...over,
    } as AssemblyChoice;
}
