"use client";

/**
 * AgreementReview — the ONE human-readable rendering of a commitment's
 * agreement terms, shared by every surface that asks a party to review
 * before signing or committing.
 *
 * The wallet prompt shows every field of the commitment, among them the
 * 32-byte checkoutHash, which is only a fingerprint of the agreement; this
 * component renders the terms that hash to it — parties, payment, line
 * items, consent documents, every clause — next to the hash itself, so
 * the reviewer can verify "the hash I'm about to bind to corresponds to
 * the agreement in front of me."
 *
 * Consumers: the pre-sign/pre-commit confirm gate (`AgreementPreviewModal`
 * via `CommitmentSignPreviewProvider`) and the `/sign` counter-party page.
 * Rendering here is identity-blind — clauses are read through their specs' own declarations — the
 * priced-lines mark (`block.checkout.pricedLines`) and `block.design.article` — never by
 * clause name, so a never-seen third-party clause gets the same surface.
 */

import { formatToken } from "@/lib/shared/utils";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import { calculateBonds, pricedLinesSum, readPricedLines, type Commitment, type Agreement, type AgreementClause } from "@figaro-protocol/sdk";
import { ZERO_BYTES32 } from "@figaro-protocol/sdk";
import { formatBlockTimestamp } from "@/lib/shared/formatTimestamp";
import { describeClause, getClauseSpec, specSource } from "@/lib/shared/clauseSpecSource";
import { resolveContentUri } from "@/lib/shared/ipfsService";

interface Props {
    commitment: Commitment;
    agreement: Agreement | null;
}

function formatPayment(payment: bigint, decimals: number): string {
    // Display only — the bytes signed are the bigint exactly. Decimals are the
    // token's on-chain `decimals()` (read on the connected chain), NOT an
    // 18-default: this is the verify-before-sign surface, so a wrong magnitude
    // here defeats the modal's whole purpose for a non-18-decimal token.
    try {
        return formatToken(payment, decimals);
    } catch {
        return payment.toString();
    }
}

/** The priced lines the agreement commits, as the review shows them, and
 *  their sum. Read through each clause spec's priced-lines mark
 *  (`block.checkout.pricedLines`, `readPricedLines`), never by a field name,
 *  so a stranger's clause with its own field names gets the same table. Every
 *  marked clause is flattened (not just the first): the table is a
 *  readability layer, and the exhaustive JSON dump below is what guarantees
 *  nothing signed is hidden. `sum` is Σ quantity × unit price over every
 *  line, null when there is no line or any line cannot be read. */
export function pricedLineItems(agreement: Agreement | null): {
    lines: Array<{ itemId: string | undefined; name: string; quantity: string; unitPrice: string }>;
    sum: bigint | null;
} {
    if (!agreement) return { lines: [], sum: null };
    const read = readPricedLines(agreement.clauses, specSource()).flatMap((c) => c.lines);
    return {
        lines: read.map((line) => ({
            itemId: line.itemId,
            name: line.name ?? "(unnamed item)",
            quantity: line.quantity?.toString() ?? "?",
            unitPrice: line.unitPrice?.toString() ?? "?",
        })),
        sum: read.length > 0 ? pricedLinesSum(read) ?? null : null,
    };
}

/**
 * EVERY clause, dumped in full as canonical JSON — the exhaustive rendering
 * that closes the "sign what you didn't see" gap. The pretty line-item table
 * and the consent-terms block are additive readability layers ON TOP of this;
 * this dump is the guarantee that no designer-controlled key (an extra field on
 * a commerce clause, a second clause marking priced lines) can suppress
 * merkle-committed content from the review. Do NOT filter by clause shape:
 * the whole `clauseEntry.data` is bound into `checkoutHash`
 * (`getClauseDataBytes` hashes every key), so the whole `clauseEntry.data` is
 * shown.
 */
export function fullDumpClauses(agreement: Agreement | null): AgreementClause[] {
    if (!agreement) return [];
    return agreement.clauses;
}

/** What the dump says of a clause whose content is WITHHELD — a leaf carrying
 *  a `dataHash` and no `data`: the signer binds a leaf it cannot read, and the
 *  review says so in words beside the hash, never an empty box. Null for a
 *  clause with content. */
export function withheldLeafNotice(clauseEntry: AgreementClause): string | null {
    if (clauseEntry.data !== undefined) return null;
    return `Content withheld by the party that wrote it — you sign the fingerprint ${clauseEntry.dataHash ?? "(none)"} without reading what it stands for.`;
}

/** Clauses whose clause declares the `consent` ARTICLE — the spec's own
 *  classification, never a clause name; a never-seen consent-article clause
 *  gets the same notice. */
function consentClauses(agreement: Agreement | null): AgreementClause[] {
    if (!agreement) return [];
    return agreement.clauses.filter((s) => getClauseSpec(s.clause)?.block?.design.article === "consent");
}

/** A described value token, linkified when it is a fetchable locator so the
 *  signer can READ the affixed document before signing. */
function ConsentValueToken({ token }: { token: string }) {
    const href = token.startsWith("ipfs://") ? resolveContentUri(token) : null;
    if (!href) return <>{token}</>;
    return (
        <a href={href} target="_blank" rel="noreferrer" className="underline text-ink-primary">
            {token}
        </a>
    );
}

export function AgreementReview({ commitment, agreement }: Props) {
    const { decimals } = useTokenDecimals(commitment.token as `0x${string}` | undefined);
    // A figure is shown only once the token's decimals are READ: until then
    // the raw integer stands alone, never a magnitude formatted on a default.
    const figure = (amount: bigint) => decimals !== undefined ? formatPayment(amount, decimals) : "(token decimals loading)";
    const isRoot = commitment.processId === ZERO_BYTES32;
    const bonds = calculateBonds(commitment.runningTotal, commitment.payment);
    const { lines: lineItems, sum: linesSum } = pricedLineItems(agreement);
    const dumpedClauses = fullDumpClauses(agreement);
    const consented = consentClauses(agreement);
    const hasAgreement = agreement !== null;

    return (
        <div className="space-y-5 text-sm" data-testid="agreement-review">
            {!hasAgreement && (
                <div className="rounded border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-fg">
                    ⚠ The full agreement document isn&apos;t available locally. Verify the
                    <code className="font-mono mx-1">checkoutHash</code> below against the source you trust
                    before continuing.
                </div>
            )}

            {/* Parties */}
            <section>
                <h3 className="text-xs font-semibold text-ink-muted mb-2">Parties</h3>
                <dl className="grid grid-cols-[80px_1fr] gap-y-1 text-sm">
                    <dt className="text-ink-muted">Buyer</dt>
                    <dd className="font-mono text-xs text-ink-primary break-all" data-testid="preview-buyer">{commitment.buyer}</dd>
                    <dt className="text-ink-muted">Seller</dt>
                    <dd className="font-mono text-xs text-ink-primary break-all" data-testid="preview-seller">{commitment.seller}</dd>
                </dl>
            </section>

            {/* Payment */}
            <section>
                <h3 className="text-xs font-semibold text-ink-muted mb-2">Payment</h3>
                <dl className="grid grid-cols-[80px_1fr] gap-y-1 text-sm">
                    <dt className="text-ink-muted">Token</dt>
                    <dd className="font-mono text-xs text-ink-primary break-all" data-testid="preview-token">{commitment.token}</dd>
                    <dt className="text-ink-muted">Amount</dt>
                    <dd className="text-ink-primary" data-testid="preview-payment">
                        {figure(commitment.payment)} <span className="text-ink-muted text-xs">(raw: {commitment.payment.toString()})</span>
                    </dd>
                    {lineItems.length > 0 && (
                        <>
                            <dt className="text-ink-muted">Line items</dt>
                            <dd className="text-ink-primary" data-testid="preview-line-items-sum">
                                {linesSum === null ? (
                                    <>The sum of the line items cannot be read: a line&apos;s quantity or unit price is not a whole number.</>
                                ) : (
                                    <>
                                        {figure(linesSum)} <span className="text-ink-muted text-xs">(raw: {linesSum.toString()} — the sum of quantity × unit price)</span>
                                    </>
                                )}
                                <span className="block text-ink-muted text-xs" data-testid="preview-line-items-not-held-equal">
                                    Nothing holds the line items equal to the amount: the amount is what the commitment signs and what moves.
                                    {linesSum !== null && linesSum !== commitment.payment && " Here the two differ."}
                                </span>
                            </dd>
                        </>
                    )}
                    <dt className="text-ink-muted">Deadline</dt>
                    <dd className="text-ink-primary">
                        {formatBlockTimestamp(commitment.commitDeadline)} <span className="text-ink-muted text-xs">(unix {commitment.commitDeadline.toString()})</span>
                    </dd>
                </dl>
            </section>

            {/* The process and the bonds — every field of the signed struct the
                sections above do not show, so the one shared gate shows them all */}
            <section>
                <h3 className="text-xs font-semibold text-ink-muted mb-2">Process and bonds</h3>
                <dl className="grid grid-cols-[80px_1fr] gap-y-1 text-sm">
                    <dt className="text-ink-muted">Process</dt>
                    <dd className="font-mono text-xs text-ink-primary break-all" data-testid="preview-process">
                        {isRoot ? "a new process — this is its root order" : commitment.processId}
                    </dd>
                    <dt className="text-ink-muted">Running total</dt>
                    <dd className="text-ink-primary" data-testid="preview-cumulative">
                        {figure(commitment.runningTotal)} <span className="text-ink-muted text-xs">(raw: {commitment.runningTotal.toString()} — the sum of the payments of the process through this order)</span>
                    </dd>
                    <dt className="text-ink-muted">Buyer bond</dt>
                    <dd className="text-ink-primary" data-testid="preview-buyer-bond">
                        {figure(bonds.buyerBond)} <span className="text-ink-muted text-xs">(raw: {bonds.buyerBond.toString()} — twice the payment, locked at commit)</span>
                    </dd>
                    <dt className="text-ink-muted">Seller bond</dt>
                    <dd className="text-ink-primary" data-testid="preview-seller-bond">
                        {figure(bonds.sellerBond)} <span className="text-ink-muted text-xs">(raw: {bonds.sellerBond.toString()} — twice the running total, locked at commit)</span>
                    </dd>
                    <dt className="text-ink-muted">Salt</dt>
                    <dd className="font-mono text-xs text-ink-muted break-all" data-testid="preview-salt">{commitment.salt.toString()}</dd>
                </dl>
            </section>

            {/* Commerce / line items */}
            {lineItems.length > 0 && (
                <section>
                    <h3 className="text-xs font-semibold text-ink-muted mb-2">Line items</h3>
                    <ul className="border border-default rounded divide-y divide-default text-sm" data-testid="preview-line-items">
                        {lineItems.map((item, i) => (
                            <li key={i} className="px-3 py-2 flex justify-between">
                                <span className="text-ink-primary">{item.name}</span>
                                <span className="text-ink-body font-mono text-xs">×{item.quantity} @ {/^\d+$/.test(item.unitPrice)
                                    ? <>{figure(BigInt(item.unitPrice))} <span className="text-ink-muted">(raw: {item.unitPrice})</span></>
                                    : item.unitPrice}</span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {/* Consent terms — the /faq framing, verbatim register:
                consent is an AGREEMENT concern (the assembly composes a
                consent clause and affixes its documents to the trade);
                the signature over the checkoutHash IS the recorded
                acceptance — no separate ceremony, no checkbox. */}
            {consented.length > 0 && (
                <section data-testid="preview-consent-terms">
                    <h3 className="text-xs font-semibold text-ink-muted mb-2">Consent terms</h3>
                    <div className="rounded border border-default bg-subtle px-3 py-2 space-y-2 text-xs text-ink-body">
                        <p>
                            This agreement composes a consent clause and affixes its
                            documents to the trade. Your signature over the commitment, which
                            carries the <code className="font-mono">checkoutHash</code>,
                            cryptographically binds your acceptance of each document listed below — consent as
                            an agreement term, the pattern the European Data Protection Board
                            recommends for blockchains (Guidelines 02/2025): the documents stay
                            off-chain; the chain keeps only fingerprints.
                        </p>
                        <ul className="space-y-1" data-testid="preview-consent-documents">
                            {consented.flatMap((clauseEntry) =>
                                describeClause(clauseEntry.clause, clauseEntry.data as Record<string, unknown>).fields.flatMap((field) =>
                                    field.values.map((line, i) => (
                                        <li key={`${clauseEntry.clause}-${field.name}-${i}`} className="font-mono break-all text-ink-primary">
                                            {line.split(" · ").map((token, j) => (
                                                <span key={j}>
                                                    {j > 0 && <span className="text-ink-faint"> · </span>}
                                                    <ConsentValueToken token={token} />
                                                </span>
                                            ))}
                                        </li>
                                    ))))}
                        </ul>
                    </div>
                </section>
            )}

            {/* Every agreement clauseEntry, dumped in full — the exhaustive view
                that makes the readability layers above safe: no committed key
                can be hidden from what the signer binds. */}
            {dumpedClauses.length > 0 && (
                <section>
                    <h3 className="text-xs font-semibold text-ink-muted mb-2">Clauses</h3>
                    <ul className="space-y-2 text-xs" data-testid="preview-clauses">
                        {dumpedClauses.map((clauseEntry) => (
                            <li key={clauseEntry.clause} className="border border-default rounded px-3 py-2">
                                <p className="font-mono text-ink-muted mb-1">{clauseEntry.clause}</p>
                                {clauseEntry.data !== undefined && describeClause(clauseEntry.clause, clauseEntry.data as Record<string, unknown>).blinded && (
                                    <p className="text-ink-muted mb-1" data-testid={`preview-clause-blinding-${clauseEntry.clause}`}>
                                        This private clause carries a blinding value: a random value drawn for this order, so that no one can confirm its terms by guessing them against the fingerprint. It is not a term.
                                    </p>
                                )}
                                {withheldLeafNotice(clauseEntry) ? (
                                    <p className="text-warning-fg break-words" data-testid={`preview-clause-withheld-${clauseEntry.clause}`}>
                                        {withheldLeafNotice(clauseEntry)}
                                    </p>
                                ) : (
                                    <pre className="text-ink-primary whitespace-pre-wrap break-words">
                                        {JSON.stringify(clauseEntry.data, null, 2)}
                                    </pre>
                                )}
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {/* Provenance — the registered agreement this order instantiates and
                the assembly's assembly root, both committed under the
                checkoutHash as the provenance leaf. */}
            {agreement?.provenance && (
                <section data-testid="preview-provenance">
                    <h3 className="text-xs font-semibold text-ink-muted mb-2">Provenance</h3>
                    <dl className="grid grid-cols-[140px_1fr] gap-y-1 text-xs">
                        <dt className="text-ink-muted">Agreement hash</dt>
                        <dd className="font-mono text-ink-primary break-all" data-testid="preview-provenance-agreement-hash">
                            {agreement.provenance.agreementHash}
                        </dd>
                        <dt className="text-ink-muted">Process design root</dt>
                        <dd className="font-mono text-ink-primary break-all" data-testid="preview-provenance-assembly-hash">
                            {agreement.provenance.processDesignHash}
                        </dd>
                    </dl>
                </section>
            )}

            {/* The orders this order follows — the topology leaf, written by
                checkout from the assembly entry and committed under the
                checkoutHash beside the provenance. An empty list says the
                order follows none; an absent leaf renders nothing, since an
                absent leaf is not an empty list. */}
            {agreement?.follows !== undefined && (
                <section data-testid="preview-follows">
                    <h3 className="text-xs font-semibold text-ink-muted mb-2">Follows</h3>
                    {agreement.follows.length === 0 ? (
                        <p className="text-xs text-ink-primary" data-testid="preview-follows-none">
                            This order follows no other order.
                        </p>
                    ) : (
                        <ul className="space-y-1 text-xs">
                            {agreement.follows.map((orderHash) => (
                                <li key={orderHash} className="font-mono text-ink-primary break-all" data-testid="preview-follows-edge">
                                    {orderHash}
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            )}

            {/* Hash */}
            <section className="border-t border-default pt-4">
                <h3 className="text-xs font-semibold text-ink-muted mb-2">
                    checkoutHash (signed value)
                </h3>
                <p className="font-mono text-xs text-ink-primary break-all bg-subtle border border-default rounded p-2" data-testid="preview-checkout-hash">
                    {commitment.checkoutHash}
                </p>
                <p className="text-xs text-ink-muted mt-1">
                    This is the fingerprint of the agreement above, one field of the commitment the signatures cover. Proceed only if it matches the agreement above.
                </p>
            </section>
        </div>
    );
}
