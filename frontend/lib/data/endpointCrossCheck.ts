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
import type { Address } from "viem";
import {
    fetchEndpointLogAgreement,
    type EndpointClient,
    type EndpointLogAgreementReport,
    type EndpointLogAgreementVerdict,
} from "@figaro-protocol/sdk";

/** The cross-check over every emitter, or why it could not run. */
export type EmitterCrossCheck =
    | { verdict: EndpointLogAgreementVerdict; reports: Array<{ emitter: Address; report: EndpointLogAgreementReport }> }
    | { failure: string };

/**
 * Cross-check the logs of each emitter over `[fromBlock, toBlock]` between the
 * endpoints `clients` reach.
 * @public Waits for the explorer's status line, which runs it against a
 * second endpoint the user names on `/endpoints`.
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
            return { failure: `An endpoint did not answer for the logs of ${emitter}: ${err instanceof Error ? err.message : String(err)}` };
        }
    }
    const verdicts = reports.map((r) => r.report.verdict);
    const verdict: EndpointLogAgreementVerdict =
        clients.length < 2 ? "unchecked" : verdicts.includes("diverge") ? "diverge" : "agree";
    return { verdict, reports };
}
