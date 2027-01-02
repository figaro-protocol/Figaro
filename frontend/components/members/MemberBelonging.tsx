"use client";

/**
 * A wallet's belonging rosette: the tokens and the process designs it stands
 * in, read when the page is opened (`useMemberBelonging`) and stored nowhere.
 * It is drawn on a member's page (`MemberBelonging`) and, for any wallet, on
 * the data explorer's wallet layer (`WalletBelonging`). The figure draws the
 * rings; the two lists beside it carry the same facts in words, each token
 * linked to its market in the data explorer by token and each process design
 * to its market by process design.
 *
 * Three sources, each told apart: what the profile names, what the wallet
 * took part in among the orders this page read, and the balances this page
 * asked for. A source that failed, is still being read or had nothing to read
 * says so in its own line, and its facts are then missing from the lists,
 * never shown as "none". A wallet with no member profile is told so in the
 * profile's line, and its rings are what it took part in. The reading grants
 * and refuses nothing.
 */

import { useMemo, type ReactNode } from "react";
import Link from "@/components/shared/Link";
import { BelongingFigure, type BelongingDesignRing } from "@/components/figures/BelongingFigure";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import {
    designMarketHref,
    tokenMarketHref,
    useMemberBelonging,
    type BelongingDesign,
    type BelongingProfile,
    type BelongingToken,
    type MemberBelonging as Belonging,
} from "@/lib/data/memberBelonging";
import { useGraphCorpus, type GraphCorpus } from "@/lib/data/graphCorpus";
import { useRegisteredCatalogs } from "@/lib/registries/useRegisteredCatalogs";
import { hexEqual } from "@/lib/shared/evm";
import { BODY_LINK } from "@/components/shared/proseLink";
import { nameOrShortHex, truncateHex } from "@/lib/shared/formatHex";
import { mapRead, present } from "@/lib/shared/networkRead";
import { plural } from "@/lib/shared/utils";

/** How many tokens, and how many process designs, the rosette draws and
 *  lists. A wallet's set is unbounded; the window is stated in words. */
export const BELONGING_RING_CAP = 12;

const sides = (c: { ordersAsBuyer: number; ordersAsSeller: number }) =>
    `${plural(c.ordersAsBuyer, "order", "orders")} as buyer, ${c.ordersAsSeller} as seller`;

function tokenFacts(t: BelongingToken, belonging: Belonging, designLabel: (design: string) => string | undefined): string[] {
    const held = belonging.sources.holdings !== "present"
        ? "balance not read"
        : t.balance === null || t.balance === undefined
            ? "the token did not answer for a balance"
            : t.balance > 0n ? "holds some now" : "holds none now";
    const took = belonging.sources.participation !== "present"
        ? "orders not read"
        : t.tookPart === null
            ? "took part in no process in it that this page read"
            : `took part in ${plural(t.tookPart.processCount, "process", "processes")} in it (${sides(t.tookPart)})`;
    const gates = t.gates.map(designLabel).filter((l): l is string => l !== undefined);
    return [
        ...profileFact(belonging, t.named, "named"),
        held,
        took,
        ...(gates.length > 0 ? [`gates ${gates.join(", ")}`] : []),
    ];
}

function designFacts(d: BelongingDesign, belonging: Belonging, tokenLabel: (token: string) => string): string[] {
    const took = belonging.sources.participation !== "present"
        ? "orders not read"
        : d.tookPart === null
            ? "took part in no process under it that this page read"
            : `took part in ${plural(d.tookPart.processCount, "process", "processes")} under it (${sides(d.tookPart)})`;
    const gate = d.gate.kind === "gated"
        ? `token-gated in ${d.gate.tokens.map(tokenLabel).join(", ")}`
        : d.gate.kind === "ungated"
            ? "pins no token: each process takes its token at checkout"
            : "token gate not read";
    return [...profileFact(belonging, d.declared, "bound"), took, gate];
}

/** What the profile says of one token or process design. A wallet with no
 *  profile has no such fact: the profile's own line says there is none. */
function profileFact(belonging: Belonging, said: boolean, verb: "named" | "bound"): string[] {
    if (belonging.hasProfile === null) return ["profile not read"];
    if (!belonging.hasProfile) return [];
    return [said ? `${verb} in its profile` : `not ${verb} in its profile`];
}

/** One source's own line: what it read, or that it did not. */
function SourceLine({ state, what, testId, children }: { state: Belonging["sources"]["holdings"]; what: string; testId: string; children: ReactNode }) {
    if (state === "failed") return <NetworkReadFailedNotice what={what} testId={testId} />;
    return (
        <p className="text-xs text-ink-muted" data-testid={testId} data-source-state={state}>
            {state === "pending" && `Not read yet: ${what} are being read.`}
            {state === "absent" && `Not read: there was nothing to read ${what} from.`}
            {state === "present" && children}
        </p>
    );
}

/** The window of a capped list, in words; nothing when the whole set is shown. */
function windowNote(shown: number, total: number, noun: string, order: string): string {
    return shown < total ? ` ${shown} of ${total} ${noun} are drawn and listed, in ${order} order.` : "";
}

/** One of the rosette's two lists: each ring's label, its name as a link to
 *  the markets it is in, and what this page read of it. */
function BelongingList({ heading, testId, rows, note }: {
    heading: ReactNode;
    testId: string;
    rows: readonly { id: string; testId: string; label: string | undefined; href: string; name: string; facts: readonly string[] }[];
    note: string;
}) {
    return (
        <div>
            {heading}
            {rows.length === 0 ? <p className="text-ink-muted">None named.</p> : (
                <ul className="mt-1 space-y-1" data-testid={testId}>
                    {rows.map((row) => (
                        <li key={row.id} data-testid={row.testId}>
                            <span className="font-semibold">{row.label}</span>{" "}
                            <Link href={row.href} className={BODY_LINK} title={row.id}>{row.name}</Link>
                            : {row.facts.join("; ")}.
                        </li>
                    ))}
                </ul>
            )}
            <p className="text-ink-muted">{note}</p>
        </div>
    );
}

/**
 * The rosette and its lists. `heading` is the level of its own heading on the
 * page that draws it, the lists' headings one below; `children` is a line the
 * page adds under the introduction; `testId` names the section for the page
 * that draws it, a member's page unless the page says otherwise.
 */
export function MemberBelongingView({ belonging, heading: Heading = "h2", testId = "member-belonging", children }: { belonging: Belonging; heading?: "h2" | "h3"; testId?: string; children?: ReactNode }) {
    const ListHeading = Heading === "h2" ? "h3" : "h4";
    const tokens = belonging.tokens.slice(0, BELONGING_RING_CAP);
    const designs = belonging.designs.slice(0, BELONGING_RING_CAP);
    const tokenLabels = new Map(tokens.map((t, i) => [t.token, `T${i + 1}`]));
    const designLabels = new Map(designs.map((d, i) => [d.design, `D${i + 1}`]));
    const tokenName = (t: { token: string; symbol: string | null }) => nameOrShortHex(t.symbol, t.token);
    const tokenLabel = (token: string) => {
        const known = belonging.tokens.find((t) => t.token === token);
        return [tokenLabels.get(token), known ? tokenName(known) : truncateHex(token)].filter(Boolean).join(" ");
    };
    const designRings: BelongingDesignRing[] = designs.map((d) => {
        const host = d.gate.kind === "gated" ? tokens.findIndex((t) => d.gate.kind === "gated" && d.gate.tokens.includes(t.token)) : -1;
        return { label: designLabels.get(d.design) ?? "", within: host >= 0 ? host : null, gateUnread: d.gate.kind === "unread" };
    });
    const took = belonging.sources.participation === "present";
    const tookTokens = belonging.tokens.filter((t) => t.tookPart !== null).length;
    const tookDesigns = belonging.designs.filter((d) => d.tookPart !== null).length;
    const unattributed = belonging.unattributed?.processCount ?? 0;
    const held = belonging.tokens.filter((t) => typeof t.balance === "bigint" && t.balance > 0n).length;
    const namedCount = belonging.tokens.filter((t) => t.named).length;
    const boundCount = belonging.designs.filter((d) => d.declared).length;

    return (
        <section className="rounded-lg border border-default bg-paper p-5 space-y-4" data-testid={testId} aria-labelledby="member-belonging-heading">
            <div className="space-y-1">
                <Heading id="member-belonging-heading" className="text-sm font-semibold text-ink-primary">Belonging</Heading>
                <p className="text-xs text-ink-muted">
                    The tokens and the process designs this wallet stands in: a reading this page makes when it is opened, from the
                    wallet&apos;s profile, the orders this page read and the balances it asked for. It is stored nowhere, another
                    reader may draw it otherwise, and what this page did not read is unknown, not absent. A token here is an asset
                    the wallet holds or trades in, never money, and no line grants or refuses anything.
                </p>
                {children}
            </div>

            <div className="space-y-1" data-testid="belonging-sources">
                <SourceLine state={belonging.sources.profile} what="the member profiles" testId="belonging-source-profile">
                    {belonging.hasProfile
                        ? `Its profile names ${plural(namedCount, "token", "tokens")} and binds ${plural(boundCount, "process design", "process designs")} this page loaded as published.`
                        : "This wallet has no member profile among those this page read, so no profile names a token or binds a process design here. A profile no gateway answered with is not among them. The rings are what the wallet took part in, with the balances asked for."}
                </SourceLine>
                <SourceLine state={belonging.sources.participation} what="the orders this wallet took part in" testId="belonging-source-participation">
                    {took && tookTokens === 0
                        ? "This page read no order this wallet took part in. An order outside what it read is unknown."
                        : `In the orders this page read, it took part in ${plural(tookTokens, "token", "tokens")} and under ${plural(tookDesigns, "process design", "process designs")}.`}
                    {unattributed > 0 && ` ${plural(unattributed, "process", "processes")} of its own ${unattributed === 1 ? "has" : "have"} no process design this page could recover: counted under ${unattributed === 1 ? "its token" : "their tokens"}, and under no design.`}
                    {belonging.recovering && " Attested content is still being recovered, so a process may yet be placed under a process design."}
                </SourceLine>
                <SourceLine state={belonging.sources.holdings} what="the balances of the tokens named here" testId="belonging-source-holdings">
                    {belonging.balancesAsked === 0
                        ? "No token is named here, so no balance was asked for."
                        : `A balance was asked of the ${plural(belonging.balancesAsked, "token", "tokens")} listed here and of no other; ${held} of them answered with a balance above zero. This is not every token the wallet holds: this page does not scan the chain for that.`}
                </SourceLine>
            </div>

            {tokens.length + designs.length === 0 ? (
                <p className="text-sm text-ink-muted" data-testid="belonging-empty">
                    {belonging.sources.participation === "present"
                        ? "No token and no process design is named by what this page read, so no ring is drawn."
                        : `${belonging.hasProfile ? "The profile names no token and binds no process design" : belonging.hasProfile === false ? "The wallet has no member profile here" : "The profile was not read"}, and the orders were not read, so no ring is drawn. What the wallet took part in is not known here.`}
                </p>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
                    <BelongingFigure idPrefix="member-belonging" tokens={tokens.map((t) => ({ label: tokenLabels.get(t.token) ?? "" }))} designs={designRings} />
                    <div className="space-y-4 text-xs text-ink-body">
                        <BelongingList
                            heading={<ListHeading className="font-semibold text-ink-primary">Tokens: the heavy rings</ListHeading>}
                            testId="belonging-tokens"
                            rows={tokens.map((t) => ({
                                id: t.token, testId: `belonging-token-${t.token}`, label: tokenLabels.get(t.token),
                                href: tokenMarketHref(t.token), name: tokenName(t),
                                facts: tokenFacts(t, belonging, (d) => designLabels.get(d)),
                            }))}
                            note={windowNote(tokens.length, belonging.tokens.length, "tokens", "address")}
                        />
                        <BelongingList
                            heading={<ListHeading className="font-semibold text-ink-primary">Process designs: the light rings</ListHeading>}
                            testId="belonging-designs"
                            rows={designs.map((d) => ({
                                id: d.design, testId: `belonging-design-${d.design}`, label: designLabels.get(d.design),
                                href: designMarketHref(d.design), name: nameOrShortHex(d.name, d.design),
                                facts: designFacts(d, belonging, tokenLabel),
                            }))}
                            note={windowNote(designs.length, belonging.designs.length, "process designs", "hash")}
                        />
                    </div>
                </div>
            )}
        </section>
    );
}

/** The rosette on a member's page: the page holds the profile, and the
 *  explorer's corpus is read here. */
export function MemberBelonging({ wallet, profile }: { wallet: `0x${string}`; profile: BelongingProfile }) {
    const corpus = useGraphCorpus();
    const profileRead = useMemo(() => present(profile), [profile]);
    return <MemberBelongingView belonging={useMemberBelonging(wallet, profileRead, corpus)} />;
}

/**
 * The rosette on the data explorer's wallet layer, for any wallet. The orders
 * are the corpus the explorer has read, handed in and not read again. The
 * profile is the wallet's entry among the members as a member's page reads
 * them (`useRegisteredCatalogs`); a wallet with none there has no profile,
 * which is an answer, and its rosette is what it took part in.
 */
export function WalletBelonging({ wallet, corpus, children }: { wallet: `0x${string}`; corpus: GraphCorpus; children?: ReactNode }) {
    const { read: catalogs } = useRegisteredCatalogs();
    const profile = useMemo(
        () => mapRead(catalogs, (members): BelongingProfile | null => members.find((m) => hexEqual(m.address, wallet)) ?? null),
        [catalogs, wallet],
    );
    const corpusRead = useMemo(() => present(corpus), [corpus]);
    return (
        <MemberBelongingView heading="h3" testId="wallet-belonging" belonging={useMemberBelonging(wallet, profile, corpusRead)}>
            {children}
        </MemberBelongingView>
    );
}
