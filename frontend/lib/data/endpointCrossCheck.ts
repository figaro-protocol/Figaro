/**
 * endpointCrossCheck — whether two or more endpoints the user chose return the
 * same logs of the order emitters over one pinned block range, read in the
 * browser (`fetchEndpointLogAgreement`, the SDK's check, run once per
 * emitter). An endpoint can answer short and look complete; only a second
 * endpoint shows it. Every endpoint is the user's own: none is the project's.
 *
 * The answer is one verdict over every emitter: "diverge" when any emitter's
 * logs differ between endpoints, "agree" when every emitter's logs match on
 * two or more endpoints, "unchecked" below two endpoints. An endpoint that
 * fails to answer gives a failure and no verdict, since a failed read is a
 * different fact from a short one.
 */
import { extractErrorMessage } from "@/lib/shared/errors";
import type { Address, PublicClient } from "viem";
import {
    fetchEndpointLogAgreement,
    type EndpointClient,
    type EndpointLogAgreementReport,
    type EndpointLogAgreementVerdict,
} from "@figaro-protocol/sdk";
import type { ReadScope } from "@figaro-protocol/sdk/derive";

/** The cross-check over every emitter, or why it could not run. */
export type EmitterCrossCheck =
    | { verdict: EndpointLogAgreementVerdict; reports: Array<{ emitter: Address; report: EndpointLogAgreementReport }> }
    | { failure: string };

/**
 * Cross-check the logs of each emitter over `[fromBlock, toBlock]` between the
 * endpoints `clients` reach.
 */
export async function crossCheckEmitters(
    clients: EndpointClient[],
    emitters: readonly Address[],
    range: { fromBlock: bigint; toBlock: bigint },
): Promise<EmitterCrossCheck> {
    const reports: Array<{ emitter: Address; report: EndpointLogAgreementReport }> = [];
    for (const emitter of emitters) {
        try {
            reports.push({ emitter, report: await fetchEndpointLogAgreement(clients, { address: emitter, ...range }) });
        } catch (err) {
            return { failure: `An endpoint did not answer for the logs of ${emitter}: ${extractErrorMessage(err, String(err))}` };
        }
    }
    const verdicts = reports.map((r) => r.report.verdict);
    const verdict: EndpointLogAgreementVerdict =
        clients.length < 2 ? "unchecked" : verdicts.includes("diverge") ? "diverge" : "agree";
    return { verdict, reports };
}

/** What the comparison of the page's endpoint with a second one found. */
export type SecondEndpointComparison =
    | { state: "other-chain"; host: string; chainId: number }
    | { state: "compared"; host: string; check: EmitterCrossCheck };

/**
 * Compare the order emitters' logs the page read in `scope` with what a
 * second endpoint returns over the same blocks. The second endpoint must
 * serve the scope's chain: one that serves another is not compared, since
 * its logs could not be the same. Each endpoint is labeled by its host only.
 */
export async function compareWithSecondEndpoint(
    scope: ReadScope,
    page: PublicClient,
    second: { host: string; client: PublicClient },
): Promise<SecondEndpointComparison> {
    let chainId: number;
    try {
        chainId = await second.client.getChainId();
    } catch (err) {
        return { state: "compared", host: second.host, check: { failure: `${second.host} did not answer for its chain: ${extractErrorMessage(err, String(err))}` } };
    }
    if (chainId !== scope.chainId) return { state: "other-chain", host: second.host, chainId };
    const secondLabel = second.host === scope.endpoint ? `${second.host} (second)` : second.host;
    const check = await crossCheckEmitters(
        [{ endpoint: scope.endpoint, client: page }, { endpoint: secondLabel, client: second.client }],
        scope.contracts,
        { fromBlock: scope.fromBlock, toBlock: scope.toBlock },
    );
    return { state: "compared", host: second.host, check };
}
