"use client";

/**
 * StageAttestationComparison — on the process view, whether the parties'
 * attestations under one stage agree, field by field, and which party filed
 * what.
 *
 * NAMES NO CLAUSE. A (clause, stage) takes part when the clause's own spec
 * declares that it binds the whole process design (`block.design.scope: "process-design"`, so every
 * party of the process signed it) and declares the stage a witness stage
 * (`spec.stages[N]`, so the filing carries content). Every filing is compared —
 * the latest per attester per order — and each row names its party and order. The comparison is
 * derived at read time (`lib/core/stageAttestationComparison`) from
 * the process's attestation log and the content each fingerprint resolves to
 * — the same read path the audit's clause evidence uses: `resolveHeldWitnessContent`
 * reads the copy this browser kept of a private filing (the copy is read for
 * the connected wallet on this chain, so none is read with no wallet
 * connected), else derives the keccak-CID from the event's `contentRef`; either way
 * it verifies the bytes hash back to it, and `decodeContentFromSpec` decodes
 * them through the stage's declared fields (`{ stage }`, the SDK's one rule). Content that does not resolve (another party's
 * private filing, withheld, erased) compares nothing. Content no gateway
 * answered for is said as a failed read and read again. Nothing is stored.
 */

import { useEffect, useMemo, useState } from "react";
import { ABSENT, FAILED, applyUntilCleanup, present, presentValue, readNetworkDocument, type NetworkRead } from "@/lib/shared/networkRead";
import { useContentRetry } from "@/lib/shared/useContentRetry";
import { decodeContentFromSpec, declaredStageFields } from "@figaro-protocol/sdk/clauses";
import type { RuntimeAttestation } from "@/lib/core/attestationIndexer";
import { attestationPathLabel } from "@/lib/core/attestationPath";
import { resolveHeldWitnessContent } from "@/lib/core/witnessContent";
import { useWitnessHolder } from "@/lib/core/useWitnessHolder";
import {
    compareStageContent,
    groupAttestationsByStage,
    type StageComparison,
} from "@/lib/core/stageAttestationComparison";
import { attestationIsWitness, clauseIsProcessDesignScoped, describeWitness, getClauseSpec } from "@/lib/shared/clauseSpecSource";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { truncateHex } from "@/lib/shared/formatHex";
import { clauseTitleOrKey } from "@/lib/shared/clauseTitleOrKey";

interface Props {
    attestations: readonly RuntimeAttestation[];
}

/** The content key: the same bytes decode differently under different field
 *  sets, so a decode is keyed by (clause, stage, fingerprint). */
const contentKey = (att: RuntimeAttestation) => `${att.clauseId.toLowerCase()}:${att.stage}:${att.contentRef.toLowerCase()}`;

/** Shorten every long hex token in a rendered value (hashes, wallets). */
const shortenHex = (value: string) =>
    value.replace(/0x[0-9a-fA-F]{16,}/gu, (hex) => truncateHex(hex, { head: 8, tail: 6 }));

/** True for a witness at a declared stage of a process-design-scoped clause —
 *  read from the clause's own spec (`attestationIsWitness`). */
function takesPart(clauseKey: string, stage: number): boolean {
    return clauseIsProcessDesignScoped(clauseKey) && attestationIsWitness(clauseKey, stage);
}

function verdictText(comparison: StageComparison, labelOf: (name: string) => string): string {
    switch (comparison.kind) {
        case "agree": return "agree";
        case "differ": return `differ on: ${comparison.fields.map(labelOf).join(", ")}`;
        case "one-party": return "one party only";
        case "unavailable": return "content not available";
    }
}

export function StageAttestationComparison({ attestations }: Props) {
    const { version: clauseSpecsVersion } = useClauseSpecs();
    // Whose kept copies this page reads: the wallet connected, on this chain.
    const holder = useWitnessHolder();

    const groups = useMemo(
        () => groupAttestationsByStage(attestations, takesPart),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [attestations, clauseSpecsVersion],
    );

    // Each content's read by its key: the decoded fields once read, absent once it is
    // known not to resolve, failed when no gateway answered; none while it is in flight.
    const [contents, setContents] = useState<Map<string, NetworkRead<Record<string, unknown>>>>(new Map());
    const attempt = useContentRetry([...contents.values()].includes(FAILED));
    useEffect(() => {
        const reading = async () => {
            const next = new Map<string, NetworkRead<Record<string, unknown>>>();
            await Promise.all(groups.flatMap((group) => group.filings).map(async (att) => {
                const key = contentKey(att);
                if (next.has(key)) return;
                next.set(key, ABSENT);
                const spec = getClauseSpec(att.clauseId);
                // The copy the holder kept of a private filing, else
                // the public pin; a filing neither holds shows nothing.
                if (!spec) return;
                const read = await readNetworkDocument("StageAttestationComparison", () => resolveHeldWitnessContent(holder, att));
                if (read.status !== "present") {
                    next.set(key, read);
                    return;
                }
                try {
                    next.set(key, present(decodeContentFromSpec(spec, read.value, { stage: att.stage })));
                } catch {
                    // Bytes that do not decode under the declared fields read as not available.
                }
            }));
            return next;
        };
        return applyUntilCleanup(reading(), setContents);
    }, [groups, holder, attempt]);

    if (groups.length === 0) return null;

    return (
        <section className="space-y-3" data-testid="stage-attestation-comparison">
            <p className="text-xs font-semibold text-ink-muted">Attestations compared</p>
            <p className="text-xs text-ink-body">
                Where a term every party signed has a stage each party attests, the filings are compared field by
                field. A match says the parties filed the same values; the chain fixes what each party attested and
                when, never that it is true.
            </p>
            {groups.map((group) => {
                const spec = getClauseSpec(group.clauseKey);
                const fields = (spec && declaredStageFields(spec, group.stage)) ?? [];
                const labelOf = (name: string) => fields.find((f) => f.name === name)?.label ?? name;
                const readOf = (att: RuntimeAttestation) => contents.get(contentKey(att)) ?? null;
                const contentOf = (att: RuntimeAttestation) => {
                    const read = readOf(att);
                    return read && presentValue(read);
                };
                const loaded = group.filings.every((att) => readOf(att) !== null);
                const unread = group.filings.some((att) => readOf(att)?.status === "failed");
                const comparison = loaded && !unread
                    ? compareStageContent(fields, group.filings.map((att) => ({ attester: att.attester, content: contentOf(att) })))
                    : null;
                const differing = new Set(comparison?.kind === "differ" ? comparison.fields : []);
                const groupId = `${group.clauseKey.toLowerCase()}-${group.stage}`;
                return (
                    <div
                        key={groupId}
                        className="rounded-tile border border-default bg-paper p-3 space-y-2"
                        data-testid={`stage-comparison-${groupId}`}
                    >
                        <div className="flex flex-wrap items-baseline gap-x-3">
                            <p className="text-sm font-semibold text-ink-primary">
                                {clauseTitleOrKey(group.clauseKey)}
                            </p>
                            <p className="text-xs text-ink-muted">stage {group.stage}</p>
                            <p
                                className={comparison?.kind === "differ" ? "text-sm font-medium text-warning-fg" : "text-sm font-medium text-ink-body"}
                                data-testid="stage-comparison-verdict"
                                data-verdict={comparison?.kind ?? (unread ? "unread" : "loading")}
                            >
                                {comparison ? verdictText(comparison, labelOf) : unread ? "content could not be read" : "reading content…"}
                            </p>
                        </div>
                        <ul className="space-y-2">
                            {group.filings.map((att) => {
                                const content = contentOf(att);
                                const failed = readOf(att)?.status === "failed";
                                const witness = content ? describeWitness(group.clauseKey, group.stage, content) : null;
                                return (
                                    <li
                                        key={`${att.attester.toLowerCase()}-${att.orderHash.toLowerCase()}`}
                                        data-testid={`stage-filing-${att.attester.toLowerCase()}-${att.orderHash.toLowerCase()}`}
                                    >
                                        <p className="text-xs text-ink-muted">
                                            <span className="font-mono text-ink-body" title={att.attester}>
                                                {truncateHex(att.attester)}
                                            </span>
                                            {" · order "}
                                            <span className="font-mono" title={att.orderHash}>
                                                {truncateHex(att.orderHash)}
                                            </span>
                                            {" · block "}{att.blockNumber}
                                            {" · "}
                                            <span title={attestationPathLabel(att.universe)} data-testid="stage-filing-path" data-universe={att.universe}>
                                                {att.universe} path
                                            </span>
                                        </p>
                                        {loaded && !content && (
                                            <p className="ml-4 text-xs text-ink-muted">
                                                {failed ? "No gateway answered for this content. It is read again." : "content not available"}
                                            </p>
                                        )}
                                        {witness && witness.fields.length > 0 && (
                                            <dl className="mt-1 ml-4 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-0.5 text-xs">
                                                {witness.fields.map((field) => (
                                                    <div key={field.name} className="contents" data-field={field.name}>
                                                        <dt className={differing.has(field.name) ? "text-warning-fg" : "text-ink-muted"}>
                                                            {field.label}
                                                        </dt>
                                                        <dd className="text-ink-body break-all">
                                                            {field.values.map(shortenHex).join(", ")}
                                                        </dd>
                                                    </div>
                                                ))}
                                            </dl>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                );
            })}
        </section>
    );
}
