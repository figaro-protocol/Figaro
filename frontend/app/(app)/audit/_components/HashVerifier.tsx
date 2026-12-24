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
 *     PDF's hash appendix); the component searches a set of orders and their
 *     agreements and reports which event field / clause / leaf matches it.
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
import { useState, useMemo } from "react";
import {
    computeCheckoutHash,
    computeProvenanceLeaf,
    computeTopologyLeaf,
    computeClauseLeaf,
    verifyInclusionProof,
    type Agreement,
    type AgreementClause,
    type Hex,
} from "@figaro-protocol/sdk";
import { useWalletOrders } from "@/hooks/useProcessOrders";
import { useAgreementsOfOrders } from "@/hooks/useProcessAgreements";
import type { Order } from "@/lib/core/store";
import type { NetworkRead } from "@/lib/shared/networkRead";
import { extractErrorMessage } from "@/lib/shared/errors";
import { hexEqual, isBytes32Hex } from "@/lib/shared/evm";
import { plural } from "@/lib/shared/utils";
import { orderHashSourceLocation, processIdSourceLocation } from "@/lib/data/audit/hashAppendix";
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

function ErrorBox({ message }: { message: string }) {
    return (
        <div className="rounded border border-error/30 bg-error/10 p-4 text-xs text-error-fg" data-testid="verify-error">
            {message}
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

/** The agreement mode's reading of the pasted JSON: idle, an error, or the
 *  recomputed checkoutHash. */
function readAgreementJson(json: string) {
    if (!json.trim()) return { kind: "idle" as const };
    try {
        const parsed = JSON.parse(json) as Agreement;
        if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.clauses)) {
            return { kind: "error" as const, message: "Parsed JSON is not an Agreement (missing clauses array)." };
        }
        // A clause carries its `data`, or, in the public form that withholds
        // every private clause, its `dataHash`. Both give the same leaf, so
        // the root rebuilds from the public form as from the signed one.
        for (const s of parsed.clauses as AgreementClause[]) {
            if (!s || typeof s !== "object" || typeof s.clause !== "string") {
                return { kind: "error" as const, message: "Each clause must have a string `clause` field." };
            }
            const missing = missingDataMessage(s);
            if (missing) return { kind: "error" as const, message: missing };
        }
        const hash = computeCheckoutHash(parsed);
        return { kind: "ok" as const, hash };
    } catch (e) {
        return { kind: "error" as const, message: extractErrorMessage(e, "JSON parse failed.") };
    }
}

function AgreementMode() {
    const [json, setJson] = useState("");
    const [expected, setExpected] = useState("");

    const result = useMemo(() => readAgreementJson(json), [json]);

    return (
        <div className="space-y-4" data-testid="verify-agreement-mode">
            <p className="text-xs text-ink-body">
                Paste an `Agreement` JSON (the off-chain document referenced by `checkoutHash`).
                The recomputed merkle root is shown below — compare to the on-chain
                `OrderCommitted.checkoutHash` event field.
            </p>
            <label className="block text-xs font-semibold text-ink-body">
                Agreement JSON
                <Textarea
                    value={json}
                    onChange={(e) => setJson(e.target.value)}
                    rows={12}
                    placeholder='{"version":"a1","buyer":"0x...","seller":"0x...","clauses":[...]}'
                    data-testid="verify-agreement-input"
                    className="mt-1 font-mono text-xs"
                />
            </label>
            <label className="block text-xs font-semibold text-ink-body">
                Expected checkoutHash (optional)
                <Input
                    value={expected}
                    onChange={(e) => setExpected(e.target.value)}
                    placeholder="0x…"
                    data-testid="verify-agreement-expected"
                    className="mt-1 font-mono text-xs"
                />
            </label>
            {result.kind === "error" && <ErrorBox message={result.message} />}
            {result.kind === "ok" && (
                <HashResult computed={result.hash} expected={expected.trim()} label="Recomputed agreement merkle root" />
            )}
        </div>
    );
}

// ── Mode B — Clause leaf ──────────────────────────────────────────────────

/** The clause mode's reading of the pasted JSON: idle, an error, or the
 *  recomputed leaf. A clause carries its `data`, or only its `dataHash`, the
 *  rule the agreement mode keeps (`readAgreementJson`): both give the same
 *  leaf, so a party that holds only a clause's data hash checks it as one
 *  that holds the values. `computeClauseLeaf` refuses an entry that carries
 *  both, or a data hash beside a data-hash format, and its message is shown. */
function readClauseJson(json: string) {
    if (!json.trim()) return { kind: "idle" as const };
    try {
        const parsed = JSON.parse(json) as AgreementClause;
        if (!parsed || typeof parsed !== "object" || typeof parsed.clause !== "string") {
            return { kind: "error" as const, message: "Parsed JSON is not a single AgreementClause (missing a string `clause` field)." };
        }
        const missing = missingDataMessage(parsed);
        if (missing) return { kind: "error" as const, message: missing };
        return { kind: "ok" as const, hash: computeClauseLeaf(parsed) };
    } catch (e) {
        return { kind: "error" as const, message: extractErrorMessage(e, "JSON parse failed.") };
    }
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
    const [json, setJson] = useState("");
    const [expected, setExpected] = useState("");
    const [checkoutHash, setCheckoutHash] = useState("");
    const [proof, setProof] = useState("");

    const result = useMemo(() => readClauseJson(json), [json]);
    const inclusion = useMemo(
        () => readInclusion(result.kind === "ok" ? result.hash : undefined, checkoutHash, proof),
        [result, checkoutHash, proof],
    );

    return (
        <div className="space-y-4" data-testid="verify-clause-mode">
            <p className="text-xs text-ink-body">
                Paste a single `AgreementClause` JSON (one clause from an
                agreement), with its `data`, or with only its `dataHash` where
                that is what you hold: both give the same leaf. The recomputed
                leaf hash is shown below — compare to the clause&apos;s leaf in
                the audit-bundle hash appendix, or check it against the
                order&apos;s `checkoutHash` with the leaf&apos;s inclusion proof.
            </p>
            <label className="block text-xs font-semibold text-ink-body">
                Clause JSON
                <Textarea
                    value={json}
                    onChange={(e) => setJson(e.target.value)}
                    rows={8}
                    placeholder='{"clause":"0x<clause key>","data":{"<field>":"<value>"}} or {"clause":"0x<clause key>","dataHash":"0x…"}'
                    data-testid="verify-clause-input"
                    className="mt-1 font-mono text-xs"
                />
            </label>
            <label className="block text-xs font-semibold text-ink-body">
                Expected leaf hash (optional)
                <Input
                    value={expected}
                    onChange={(e) => setExpected(e.target.value)}
                    placeholder="0x…"
                    data-testid="verify-clause-expected"
                    className="mt-1 font-mono text-xs"
                />
            </label>
            {result.kind === "error" && <ErrorBox message={result.message} />}
            {result.kind === "ok" && (
                <HashResult computed={result.hash} expected={expected.trim()} label="Recomputed clause leaf hash" />
            )}
            <label className="block text-xs font-semibold text-ink-body">
                The order&apos;s checkoutHash (optional)
                <Input
                    value={checkoutHash}
                    onChange={(e) => setCheckoutHash(e.target.value)}
                    placeholder="0x…"
                    data-testid="verify-clause-checkout-hash"
                    className="mt-1 font-mono text-xs"
                />
            </label>
            <label className="block text-xs font-semibold text-ink-body">
                The leaf&apos;s inclusion proof: its sibling hashes, as a JSON array or one per line
                <Textarea
                    value={proof}
                    onChange={(e) => setProof(e.target.value)}
                    rows={4}
                    placeholder='["0x…","0x…"]'
                    data-testid="verify-clause-proof"
                    className="mt-1 font-mono text-xs"
                />
            </label>
            {inclusion.kind === "error" && <ErrorBox message={inclusion.message} />}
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
        </div>
    );
}

// ── Mode C — Hash search ───────────────────────────────────────────────────

interface HashHit {
    kind: "checkoutHash" | "clause-leaf" | "provenance-leaf" | "topology-leaf" | "orderHash" | "processId";
    label: string;
    location: string;
}

/** The search over every order the connected wallet is a party to. */
function WalletSearchMode() {
    return <SearchMode ordersRead={useWalletOrders()} scope="wallet" />;
}

/** The search over `ordersRead`. A read that failed or is in flight searches
 *  nothing and says no "no match" (see below). */
function SearchMode({ ordersRead, scope }: { ordersRead: NetworkRead<Order[]>; scope: "process" | "wallet" }) {
    const [hash, setHash] = useState("");
    const orders = useMemo(() => (ordersRead.status === "present" ? ordersRead.value : []), [ordersRead]);
    const agreements = useAgreementsOfOrders(orders);

    const hits = useMemo<HashHit[]>(() => {
        const target = hash.trim().toLowerCase();
        if (!target) return [];

        const found: HashHit[] = [];
        for (const order of orders) {
            if (hexEqual(order.orderHash, target)) {
                found.push({
                    kind: "orderHash",
                    label: `Order hash for buyer ${order.buyer} ↔ seller ${order.seller}`,
                    location: `${orderHashSourceLocation(order.path)} (state ${order.state})`,
                });
            }
            if (hexEqual(order.processId, target)) {
                found.push({
                    kind: "processId",
                    label: `Process id (root buyer: ${order.buyer})`,
                    location: processIdSourceLocation(order.path),
                });
            }
            if (hexEqual(order.checkoutHash, target)) {
                found.push({
                    kind: "checkoutHash",
                    label: `Agreement merkle root (order ${order.orderHash})`,
                    location: `OrderCommitted.checkoutHash event field`,
                });
            }
            // Walk each order's hydrated agreement and see if any clause leaf matches.
            const agreement = order.checkoutHash
                ? (agreements.get(order.checkoutHash) ?? null)
                : null;
            if (agreement) {
                for (const clauseEntry of agreement.clauses) {
                    if (hexEqual(computeClauseLeaf(clauseEntry), target)) {
                        found.push({
                            kind: "clause-leaf",
                            label: `Clause leaf — ${clauseEntry.clause}`,
                            location: `Merkle leaf under checkoutHash ${order.checkoutHash} (order ${order.orderHash})`,
                        });
                    }
                }
                // The agreement format's provenance leaf — a leaf of the same
                // tree, under the reserved key, never a clause.
                if (agreement.provenance !== undefined
                    && hexEqual(computeProvenanceLeaf(agreement.provenance.agreementHash, agreement.provenance.processDesignHash), target)) {
                    found.push({
                        kind: "provenance-leaf",
                        label: `Provenance leaf — agreement ${agreement.provenance.agreementHash} in process design ${agreement.provenance.processDesignHash}`,
                        location: `Merkle leaf under checkoutHash ${order.checkoutHash} (order ${order.orderHash})`,
                    });
                }
                // The agreement format's topology leaf — the orders this order
                // follows, in a leaf shape of its own, never a clause.
                if (agreement.follows !== undefined && hexEqual(computeTopologyLeaf(agreement.follows), target)) {
                    found.push({
                        kind: "topology-leaf",
                        label: `Topology leaf — the ${agreement.follows.length} order(s) this order follows`,
                        location: `Merkle leaf under checkoutHash ${order.checkoutHash} (order ${order.orderHash})`,
                    });
                }
            }
        }
        return found;
    }, [hash, orders, agreements]);

    return (
        <div className="space-y-4" data-testid="verify-search-mode">
            <p className="text-xs text-ink-body">
                Paste any hex hash from an audit bundle. The search walks the
                orders {scope === "process" ? "of this process" : "the connected wallet is a party to"} and
                their agreements, and reports what each match anchors to. Use this
                to chase a hash from the bundle PDF&apos;s hash appendix to its
                on-chain source.
            </p>
            <label className="block text-xs font-semibold text-ink-body">
                Hash to look up
                <Input
                    value={hash}
                    onChange={(e) => setHash(e.target.value)}
                    placeholder="0x…"
                    data-testid="verify-search-input"
                    className="mt-1 font-mono text-xs"
                />
            </label>
            {hash.trim() && ordersRead.status === "present" && hits.length === 0 && (
                <div className="rounded border border-default bg-subtle p-4 text-xs text-ink-body" data-testid="verify-search-no-hits">
                    No match in locally-loaded orders + agreements. Try modes A or B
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
                    {hits.map((hit, i) => (
                        <div
                            key={i}
                            className="rounded border border-success/30 bg-success/10 p-4 space-y-1"
                            data-testid={`verify-search-hit-${i}`}
                        >
                            <p className="text-[10px] font-semibold text-success-fg">{hit.kind}</p>
                            <p className="text-xs font-semibold text-ink-primary">{hit.label}</p>
                            <p className="text-[11px] text-ink-body">{hit.location}</p>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
