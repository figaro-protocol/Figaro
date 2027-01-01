"use client";

/**
 * HashVerifier — in-browser hash verification for the audit-bundle pipeline.
 *
 * Phase E of the financial-statements deliverable. Auditors / reviewers
 * paste content (an Agreement JSON, a single clause, or a raw hash) and
 * see what it anchors to:
 *
 *   • Mode A — Agreement: paste a full Agreement JSON, recompute its
 *     merkle root, optionally compare to an expected `checkoutHash`.
 *
 *   • Mode B — Clause: paste a single `AgreementClause` JSON, with its
 *     data or only its dataHash, recompute its leaf hash, optionally
 *     compare to an expected leaf, and check it against an order's
 *     checkoutHash by a pasted inclusion proof.
 *
 *   • Mode C — Search: paste any hex hash (e.g. from the audit-bundle
 *     PDF's hash appendix); the component looks it up among the hashes that
 *     appendix lists (`hashAnchorsOf`), over a set of orders, their agreements
 *     and their attestations, and reports what it anchors to.
 *     On `/audit/view?process=<processId>` the page hands it the orders of
 *     the process it read from the chain (`processOrders`), and the search
 *     needs no wallet. On `/audit`, with no process, it searches the orders
 *     the connected wallet is a party to.
 *
 * No server round-trip; all computation is client-side via the same
 * `computeCheckoutHash` / `computeClauseLeaf` SDK functions the protocol
 * uses internally — verifiability follows from using the canonical
 * functions, not a re-implementation.
 */
import { useState, useMemo, type ReactNode } from "react";
import { useChainId } from "wagmi";
import {
    computeCheckoutHash,
    computeClauseLeaf,
    verifyInclusionProof,
    type Agreement,
    type AgreementClause,
    type Hex,
} from "@figaro-protocol/sdk";
import { useWalletOrders } from "@/hooks/useProcessOrders";
import { useAgreementsOfOrders } from "@/hooks/useProcessAgreements";
import type { Order } from "@/lib/core/store";
import { getAllAttestationRecords } from "@/lib/core/attestationIndexer";
import { presentValue, readNetwork, type NetworkRead } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";
import { extractErrorMessage } from "@/lib/shared/errors";
import { hexEqual, isBytes32Hex } from "@/lib/shared/evm";
import { plural } from "@/lib/shared/utils";
import { hashAnchorsOf } from "@/lib/data/audit/hashAppendix";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Tabs } from "@/components/ui/Tabs";

type Mode = "agreement" | "clause" | "search";

const MODE_TABS = [
    { value: "agreement", label: "A. Agreement", testId: "verify-mode-agreement" },
    { value: "clause", label: "B. Clause", testId: "verify-mode-clause" },
    { value: "search", label: "C. Search", testId: "verify-mode-search" },
] as const;

/** `processOrders`: the read of one process's orders the page already made;
 *  given, the search covers that process, and no wallet is read. */
export function HashVerifier({ processOrders }: { processOrders?: NetworkRead<Order[]> } = {}) {
    const [mode, setMode] = useState<Mode>("agreement");

    return (
        <div className="space-y-6" data-testid="verify-page">
            <header className="space-y-2">
                <p className="text-xs font-semibold text-ink-muted">
                    Verification
                </p>
                <h2 className="text-xl font-bold text-ink-primary">Audit-bundle hash verifier</h2>
                <p className="text-sm text-ink-body max-w-2xl">
                    All computation is client-side via the same SDK
                    functions the protocol uses internally — verifiability
                    follows from using the canonical functions, not a
                    re-implementation.
                </p>
            </header>

            <Tabs
                label="Verification mode"
                listTestId="verify-mode-tabs"
                tabs={MODE_TABS}
                selected={mode}
                onSelect={setMode}
            >
                {mode === "agreement" && <AgreementMode />}
                {mode === "clause" && <ClauseMode />}
                {mode === "search" && (processOrders
                    ? <SearchMode ordersRead={processOrders} scope="process" />
                    : <WalletSearchMode />)}
            </Tabs>
        </div>
    );
}

// ── Result display ─────────────────────────────────────────────────────────

/** What a paste field says of itself, apart from its value. */
interface PasteFieldLabels {
    label: string;
    testId: string;
    rows?: number;
    placeholder?: string;
}

/** One labelled field a hash, a proof or a document is pasted into: a text
 *  area when it is given rows, else one line. */
function PasteField({ label, value, onChange, testId, rows, placeholder = "0x…" }: PasteFieldLabels & {
    value: string;
    onChange: (value: string) => void;
}) {
    const field = {
        value,
        placeholder,
        "data-testid": testId,
        className: "mt-1 font-mono text-xs",
    };
    return (
        <label className="block text-xs font-semibold text-ink-body">
            {label}
            {rows === undefined
                ? <Input {...field} onChange={(e) => onChange(e.target.value)} />
                : <Textarea {...field} rows={rows} onChange={(e) => onChange(e.target.value)} />}
        </label>
    );
}

function HashResult({ computed, expected, label }: {
    computed: string | undefined;
    expected: string;
    label: string;
}) {
    if (!computed) return null;
    const match = expected.length > 0 && hexEqual(computed, expected);
    return (
        <div
            className="rounded border border-default bg-subtle p-4 space-y-2"
            data-testid="verify-result"
        >
            <p className="text-[11px] font-semibold text-ink-muted">
                {label}
            </p>
            <p className="text-xs font-mono break-all" data-testid="verify-result-computed">{computed}</p>
            {expected.length > 0 && (
                <div
                    className={`text-xs font-semibold ${match ? "text-success-fg" : "text-error-fg"}`}
                    data-testid="verify-result-status"
                >
                    {match ? "✓ Matches expected hash" : "✗ Does not match expected hash"}
                </div>
            )}
        </div>
    );
}

// ── Mode A — Agreement ─────────────────────────────────────────────────────

/** Why a clause entry gives no leaf: it carries neither its `data` nor its
 *  `dataHash`. Null when it carries one. Both modes refuse such an entry with
 *  this one message. */
function missingDataMessage(c: AgreementClause): string | null {
    if ((c.data === null || typeof c.data !== "object") && typeof c.dataHash !== "string") {
        return `Clause "${c.clause}" has neither a data field nor a dataHash.`;
    }
    return null;
}

/** Why a pasted document gives no hash, as the page's own sentence. */
interface Refused { refused: string }

/** A mode's reading of the pasted JSON: idle, an error, or the hash
 *  `hashOf` recomputes from it. */
function readPastedJson<T>(json: string, hashOf: (parsed: T) => Hex | Refused) {
    if (!json.trim()) return { kind: "idle" as const };
    try {
        const read = hashOf(JSON.parse(json) as T);
        if (typeof read === "string") return { kind: "ok" as const, hash: read };
        return { kind: "error" as const, message: read.refused };
    } catch (e) {
        return { kind: "error" as const, message: extractErrorMessage(e, "JSON parse failed.") };
    }
}

/** The agreement mode's hash: the recomputed checkoutHash. */
function agreementHashOf(parsed: Agreement): Hex | Refused {
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.clauses)) {
        return { refused: "Parsed JSON is not an Agreement (missing clauses array)." };
    }
    // A clause carries its `data`, or, in the public form that withholds
    // every private clause, its `dataHash`. Both give the same leaf, so
    // the root rebuilds from the public form as from the signed one.
    for (const s of parsed.clauses as AgreementClause[]) {
        if (!s || typeof s !== "object" || typeof s.clause !== "string") {
            return { refused: "Each clause must have a string `clause` field." };
        }
        const missing = missingDataMessage(s);
        if (missing) return { refused: missing };
    }
    return computeCheckoutHash(parsed);
}

/** A mode that recomputes one hash from a pasted document: the document's
 *  field, the field of the hash it should give, and the recomputed hash or the
 *  refusal. `children` adds what the mode asks of the recomputed hash, which is
 *  undefined until the document gives one. */
function PastedDocumentMode<T>({ testId, intro, documentField, expectedField, hashOf, resultLabel, children }: {
    testId: string;
    intro: ReactNode;
    documentField: PasteFieldLabels;
    expectedField: PasteFieldLabels;
    hashOf: (parsed: T) => Hex | Refused;
    resultLabel: string;
    children?: (hash: Hex | undefined) => ReactNode;
}) {
    const [json, setJson] = useState("");
    const [expected, setExpected] = useState("");
    const result = useMemo(() => readPastedJson(json, hashOf), [json, hashOf]);

    return (
        <div className="space-y-4" data-testid={testId}>
            <p className="text-xs text-ink-body">{intro}</p>
            <PasteField {...documentField} value={json} onChange={setJson} />
            <PasteField {...expectedField} value={expected} onChange={setExpected} />
            {result.kind === "error" && <ErrorBox data-testid="verify-error">{result.message}</ErrorBox>}
            {result.kind === "ok" && (
                <HashResult computed={result.hash} expected={expected.trim()} label={resultLabel} />
            )}
            {children?.(result.kind === "ok" ? result.hash : undefined)}
        </div>
    );
}

function AgreementMode() {
    return (
        <PastedDocumentMode
            testId="verify-agreement-mode"
            intro={<>
                Paste an `Agreement` JSON (the off-chain document referenced by `checkoutHash`).
                The recomputed merkle root is shown below — compare to the on-chain
                `OrderCommitted.checkoutHash` event field.
            </>}
            documentField={{ label: "Agreement JSON", testId: "verify-agreement-input", rows: 12, placeholder: '{"version":"a1","buyer":"0x...","seller":"0x...","clauses":[...]}' }}
            expectedField={{ label: "Expected checkoutHash (optional)", testId: "verify-agreement-expected" }}
            hashOf={agreementHashOf}
            resultLabel="Recomputed agreement merkle root"
        />
    );
}

// ── Mode B — Clause leaf ──────────────────────────────────────────────────

/** The clause mode's hash: the recomputed leaf. A clause carries its `data`,
 *  or only its `dataHash`, the rule the agreement mode keeps
 *  (`agreementHashOf`): both give the same leaf, so a party that holds only a
 *  clause's data hash checks it as one that holds the values.
 *  `computeClauseLeaf` refuses an entry that carries both, or a data hash
 *  beside a data-hash format, and its message is shown. */
function clauseLeafOf(parsed: AgreementClause): Hex | Refused {
    if (!parsed || typeof parsed !== "object" || typeof parsed.clause !== "string") {
        return { refused: "Parsed JSON is not a single AgreementClause (missing a string `clause` field)." };
    }
    const missing = missingDataMessage(parsed);
    return missing ? { refused: missing } : computeClauseLeaf(parsed);
}

/** The pasted inclusion proof: a JSON array of 32-byte hex siblings, or the
 *  same hashes one per line or separated by commas. Empty is the proof of a
 *  one-leaf tree, whose root is its leaf. Null when an entry is not 32 bytes
 *  of hex. */
function readProof(text: string): Hex[] | null {
    const trimmed = text.trim();
    if (!trimmed) return [];
    let entries: unknown[];
    try {
        const parsed: unknown = trimmed.startsWith("[") ? JSON.parse(trimmed) : trimmed.split(/[\s,]+/);
        if (!Array.isArray(parsed)) return null;
        entries = parsed;
    } catch {
        return null;
    }
    return entries.every(isBytes32Hex) ? (entries as Hex[]) : null;
}

/** Whether the leaf is a leaf of the tree under `checkoutHash`, by the proof
 *  given: idle until a checkoutHash is entered. */
function readInclusion(leaf: string | undefined, checkoutHash: string, proofText: string) {
    if (!leaf || !checkoutHash.trim()) return { kind: "idle" as const };
    if (!isBytes32Hex(checkoutHash.trim())) {
        return { kind: "error" as const, message: "The checkoutHash is not 32 bytes of hex." };
    }
    const proof = readProof(proofText);
    if (!proof) {
        return { kind: "error" as const, message: "The proof is not a list of 32-byte hex hashes." };
    }
    return { kind: "ok" as const, included: verifyInclusionProof(checkoutHash.trim() as Hex, leaf as Hex, proof) };
}

function ClauseMode() {
    return (
        <PastedDocumentMode
            testId="verify-clause-mode"
            intro={<>
                Paste a single `AgreementClause` JSON (one clause from an
                agreement), with its `data`, or with only its `dataHash` where
                that is what you hold: both give the same leaf. The recomputed
                leaf hash is shown below — compare to the clause&apos;s leaf in
                the audit-bundle hash appendix, or check it against the
                order&apos;s `checkoutHash` with the leaf&apos;s inclusion proof.
            </>}
            documentField={{ label: "Clause JSON", testId: "verify-clause-input", rows: 8, placeholder: '{"clause":"0x<clause key>","data":{"<field>":"<value>"}} or {"clause":"0x<clause key>","dataHash":"0x…"}' }}
            expectedField={{ label: "Expected leaf hash (optional)", testId: "verify-clause-expected" }}
            hashOf={clauseLeafOf}
            resultLabel="Recomputed clause leaf hash"
        >
            {(leaf) => <InclusionCheck leaf={leaf} />}
        </PastedDocumentMode>
    );
}

/** The check of a recomputed leaf against an order's checkoutHash, by the
 *  inclusion proof pasted. */
function InclusionCheck({ leaf }: { leaf: Hex | undefined }) {
    const [checkoutHash, setCheckoutHash] = useState("");
    const [proof, setProof] = useState("");
    const inclusion = useMemo(() => readInclusion(leaf, checkoutHash, proof), [leaf, checkoutHash, proof]);

    return (
        <>
            <PasteField label="The order's checkoutHash (optional)" value={checkoutHash} onChange={setCheckoutHash} testId="verify-clause-checkout-hash" />
            <PasteField label="The leaf's inclusion proof: its sibling hashes, as a JSON array or one per line" value={proof} onChange={setProof} testId="verify-clause-proof" rows={4} placeholder='["0x…","0x…"]' />
            {inclusion.kind === "error" && <ErrorBox data-testid="verify-error">{inclusion.message}</ErrorBox>}
            {inclusion.kind === "ok" && (
                <div
                    className={`rounded border border-default bg-subtle p-4 text-xs font-semibold ${inclusion.included ? "text-success-fg" : "text-error-fg"}`}
                    data-testid="verify-clause-inclusion"
                >
                    {inclusion.included
                        ? "✓ This leaf is in the agreement under this checkoutHash, by the proof given"
                        : "✗ This leaf and proof do not rebuild this checkoutHash"}
                </div>
            )}
        </>
    );
}

// ── Mode C — Hash search ───────────────────────────────────────────────────

/** The search over every order the connected wallet is a party to. */
function WalletSearchMode() {
    return <SearchMode ordersRead={useWalletOrders()} scope="wallet" />;
}

/** The search over `ordersRead`. A read that failed or is in flight searches
 *  nothing and says no "no match" (see below). */
function SearchMode({ ordersRead, scope }: { ordersRead: NetworkRead<Order[]>; scope: "process" | "wallet" }) {
    const [hash, setHash] = useState("");
    const orders = useMemo(() => presentValue(ordersRead) ?? [], [ordersRead]);
    const agreements = useAgreementsOfOrders(orders);
    const chainId = useChainId();

    const attestationsRead = useNetworkRead(
        chainId ? [chainId] : null,
        () => readNetwork("HashVerifier.attestations", () => getAllAttestationRecords(chainId)),
    );

    // The same hashes the evidence file's appendix lists, one order at a time.
    const hits = useMemo(() => {
        const target = hash.trim();
        if (!target) return [];
        const attestations = presentValue(attestationsRead) ?? [];
        return orders.flatMap((order) =>
            hashAnchorsOf(order, agreements.get(order.checkoutHash ?? "") ?? null, attestations)
                .filter((anchor) => hexEqual(anchor.hash, target))
                .map((anchor) => ({ anchor, order })));
    }, [hash, orders, agreements, attestationsRead]);
    const failed = ordersRead.status === "failed" || attestationsRead.status === "failed";
    const searched = ordersRead.status === "present" && attestationsRead.status === "present";

    return (
        <div className="space-y-4" data-testid="verify-search-mode">
            <p className="text-xs text-ink-body">
                Paste any hex hash from an audit bundle. The search walks the
                orders {scope === "process" ? "of this process" : "the connected wallet is a party to"},
                their agreements and their attestations, and reports what each match anchors to. Use this
                to chase a hash from the bundle PDF&apos;s hash appendix to its
                on-chain source.
            </p>
            <PasteField label="Hash to look up" value={hash} onChange={setHash} testId="verify-search-input" />
            {hash.trim() && failed && hits.length === 0 && (
                <NetworkReadFailedNotice what="the orders and attestations to search" testId="verify-search-unread" />
            )}
            {hash.trim() && searched && hits.length === 0 && (
                <div className="rounded border border-default bg-subtle p-4 text-xs text-ink-body" data-testid="verify-search-no-hits">
                    No match in the orders, attestations and agreements this page read. Try modes A or B
                    with the hash&apos;s source content{scope === "wallet"
                        ? ", or open the relevant process audit first with the process-ID field above"
                        : ""}.
                </div>
            )}
            {hits.length > 0 && (
                <div className="space-y-2" data-testid="verify-search-results">
                    <p className="text-[11px] font-semibold text-ink-muted">
                        {plural(hits.length, "match", "matches")}
                    </p>
                    {hits.map(({ anchor, order }, i) => (
                        <div
                            key={i}
                            className="rounded border border-success/30 bg-success/10 p-4 space-y-1"
                            data-testid={`verify-search-hit-${i}`}
                        >
                            <p className="text-[10px] font-semibold text-success-fg">{anchor.kind}</p>
                            <p className="text-xs font-semibold text-ink-primary">{anchor.label}</p>
                            <p className="text-[11px] text-ink-body break-all">Order {order.orderHash}, buyer {order.buyer}, seller {order.seller}</p>
                            <p className="text-[11px] text-ink-body break-words">{anchor.sourceLocation}</p>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
