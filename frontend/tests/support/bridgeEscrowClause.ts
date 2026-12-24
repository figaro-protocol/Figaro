/**
 * A stranger's clause, pinned: it composes a contract under an interface no
 * one in the repository has named, and asks for two composition inputs, one
 * required. `target` adds to the required input (a label).
 */
import { pinSpec } from "../lib/primeClauseSpecs";

export function bridgeEscrowClause(target: Record<string, unknown> = {}) {
    return pinSpec({
        clauseId: "zq-escrow-bridge-7",
        version: 1,
        title: "Bridge escrow",
        description: "A clause from outside the repository that composes a contract it names by interface.",
        fields: [],
        block: {
            design: { article: "zq-article", scope: "agreement", nestsUnder: null, fills: [], composes: { interface: "zq-bridge-escrow" } },
            checkout: {
                catalogueFills: [], profileFills: [],
                compositionFields: [
                    { name: "zqBridgeTarget", type: "string", required: true, ...target },
                    { name: "zqMemo", type: "string", required: false },
                ],
            },
            runtime: { interaction: null },
        },
    });
}
