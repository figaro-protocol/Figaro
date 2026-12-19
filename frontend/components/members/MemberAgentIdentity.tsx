"use client";

/**
 * MemberAgentIdentity — the READ surface for a member's declared agent service
 * endpoints, and the consumer of the did:web consistency-check hook.
 *
 * A member can publish a `did:web` identifier and any other service endpoint
 * (the agents onboarding step). This surfaces them to a browsing party
 * and, for the did:web, RESOLVES the DID Document and checks whether it names
 * the member's on-chain address on the current chain — the "discovery vs trust"
 * split the agent-identity model calls for: endpoints help a
 * counterparty FIND this member; the consistency check is a discovery signal,
 * NOT proof of control. Anyone can host a did:web document naming any wallet, so
 * the binding is attacker-forgeable and informs — never by itself justifies —
 * trust before bonding.
 *
 * Renders nothing when the member published no services (resolved-empty =
 * absence). did:web resolution is a live network fetch of the DID host, so the
 * badge reflects reachability: consistent / inconsistent / could-not-resolve.
 */

import { RELAY_SERVICE_KEY } from "@figaro-protocol/sdk";
import { useAgentServices } from "@/lib/registries/useMembersRegistry";
import { useDidConsistency } from "@/lib/agent/useDidWeb";

/** How the services most profiles name are written. */
const SERVICE_LABELS: Readonly<Record<string, string>> = { mcp: "MCP", a2a: "A2A", rest: "REST", ens: "ENS", [RELAY_SERVICE_KEY]: "Relay" };

export function MemberAgentIdentity({ sellerAddress }: { sellerAddress: `0x${string}` | undefined }) {
    const { data } = useAgentServices(sellerAddress);
    const services = data?.services;
    const did = services?.did;
    const { consistent, isLoading: checking, error } = useDidConsistency(did, sellerAddress);

    // Every service the profile names, by the member's own word for one this
    // page has no label for: the set is open. The did:web has its own line.
    const endpoints = Object.entries(services ?? {})
        .filter(([key, value]) => key !== "did" && value)
        .map(([key, value]): [string, string] => [SERVICE_LABELS[key] ?? key, value]);

    // Resolved-empty = absence: a member with no published agent services shows nothing.
    if (!did && endpoints.length === 0) return null;

    return (
        <div
            data-testid="seller-agent-identity"
            className="mt-4 rounded-xl border border-default bg-subtle p-4 space-y-2"
        >
            <p className="text-xs font-semibold text-ink-muted">Agent identity</p>

            {did && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <code className="text-xs text-ink-primary break-all">{did}</code>
                    {checking ? (
                        <span data-testid="did-status" className="text-xs text-ink-muted">
                            checking…
                        </span>
                    ) : consistent ? (
                        <span
                            data-testid="did-status"
                            data-consistent="true"
                            className="text-xs font-semibold text-success-fg"
                            title="This DID document names this wallet. It does not prove the wallet controls the DID — anyone can host a document naming any wallet."
                        >
                            ✓ consistent · DID names this wallet
                        </span>
                    ) : (
                        <span
                            data-testid="did-status"
                            data-consistent="false"
                            className="text-xs font-semibold text-warning-fg"
                            title={error ?? undefined}
                        >
                            {error ? "unconfirmed · could not resolve" : "inconsistent · DID does not name this wallet"}
                        </span>
                    )}
                </div>
            )}

            {endpoints.length > 0 && (
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-body">
                    {endpoints.map(([label, value]) => (
                        <li key={label}>
                            <span className="font-semibold text-ink-muted">{label}:</span>{" "}
                            <code className="break-all">{value}</code>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
