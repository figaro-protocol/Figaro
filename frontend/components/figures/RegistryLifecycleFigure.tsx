import type { BaseFigureProps } from "@/components/figures/BaseFigureProps";
import { ArrowMarker } from "@/components/figures/ArrowMarker";
import { FigureFrame } from "@/components/figures/FigureFrame";
import { TextLines } from "@/components/figures/TextLines";

export type RegistryLifecycleFigureProps = BaseFigureProps;

/**
 * What a withdrawal leaves behind, by registry family — two small state
 * machines side by side, because the difference between them is the whole
 * answer.
 *
 * EVERY STATE AND EDGE verified against the contracts, not against prose:
 *
 * `src/registries/MembersRegistry.sol`
 *  - `register(metadataURI) payable` requires `msg.value == registrationDeposit`
 *    EXACTLY (`WrongStake`), sets the dedup guard, emits
 *    `MemberRegistered`. A second call reverts `AlreadyRegistered`.
 *  - `updateProfile(metadataURI)` is a self-loop on the live state, callable
 *    only while registered, and changes no stake.
 *  - `requestWithdrawal()` DELETES the dedup guard immediately — `registered()`
 *    reads false from that block, which is the de-surfacing signal readers
 *    fold — while `pendingDeposit` accrues and `releaseAt = block.timestamp +
 *    withdrawalCooldown`.
 *  - `withdraw()` reverts `CooldownActive(releaseAt)` before that timestamp and
 *    otherwise returns the stake, in the native token. `withdrawable(member)` is a VIEW, so the chain
 *    answers "may I claim yet", never a client clock.
 *  - Re-registration is available from the moment of the request (the guard is
 *    already cleared) and costs a SECOND deposit; the first stays locked for
 *    its cooldown. That is the anti-rage-quit property the contract's own
 *    comment names — without it, one deposit is recyclable across identities.
 *
 * `src/registries/KeyRegistry.sol` (the clause, agreement and process design
 * kinds: one contract, one entry per kind and key)
 *  - `register(...)` takes the exact deposit (`WrongDeposit`), keeps
 *    `registeredBy`, and is first-write-wins: `AlreadyRegistered(key)`.
 *    First-write-wins is anti-DISPLACEMENT: a clause key is `keccak256` of the
 *    canonical spec without `block`, so there is nothing to squat but bytes — a
 *    lookalike spec of the same name is another key. What the registry
 *    guarantees is that a binding, once made, cannot be rebound. (A process design
 *    key is the process design hash of its pinned document, so both families key
 *    by a hash of what was pinned and neither has a caller-chosen name. They
 *    differ in what the hash covers — a clause spec without its `block`, the
 *    composition subset of a process design document — and that is why this
 *    panel's subheading names each family's key on its own line.)
 *  - The withdraw gate lives at the PROTOCOL SURFACE, not in the contract:
 *    "SDK/frontend refuse while commits > resolves", because the count of orders
 *    still in flight is the indexer's and "FigaroCore carries no composition
 *    provenance, so there is no on-chain hardening of this gate."
 *  - `requestWithdrawal(key)` is callable ONLY by the recorded `registeredBy`
 *    (`NotRegisteredBy`), exactly once (`AlreadyWithdrawn`). It withdraws the
 *    entry at once; the stake is paid by a second call, `withdraw`, after
 *    the registry's `withdrawalCooldown`.
 *  - The binding is NOT cleared by either call: `bindings[key]` keeps its
 *    registrant, time and URI, and only `depositWithdrawn` flips, so orders
 *    already committed still resolve
 *    while readers de-surface the entry for NEW compositions.
 *
 * Prose counterpart: /terms/faq § "Can someone hijack your registration or clause?"
 * — this figure is drawn beside it and states the same thing as a shape.
 */

interface State {
    label: string;
    note: string;
    /** The state a reader surfaces. */
    live?: boolean;
}

interface Machine {
    heading: string;
    /** One entry per rendered line — the two ID-keyed registries key by
     *  different things, and collapsing that into one line loses the
     *  distinction the panel is about. */
    subheading: readonly string[];
    states: readonly State[];
    /** Edge labels, one fewer than the states. */
    edges: readonly { call: string; note: string }[];
    /** An edge that does NOT exist, drawn under the last state. */
    nonTransition?: readonly string[];
    /** The closing fact, one entry per rendered line. */
    closing: readonly string[];
}

const MEMBER: Machine = {
    heading: "A participant",
    subheading: ["MembersRegistry — keyed to a wallet"],
    states: [
        { label: "unregistered", note: "invisible to discovery" },
        { label: "live", note: "registered(wallet) == true", live: true },
        { label: "withdrawal requested", note: "de-surfaced; stake still locked" },
        { label: "withdrawn", note: "stake back in the wallet" },
    ],
    edges: [
        { call: "register()", note: "msg.value == registrationDeposit" },
        { call: "requestWithdrawal()", note: "de-surfaces in the same block" },
        { call: "withdraw()", note: "after withdrawalCooldown, not before" },
    ],
    closing: [
        "Re-registering is open from the moment of the",
        "request — and costs a SECOND deposit while the",
        "first stays locked. One deposit never walks",
        "two identities.",
        "",
        "While live, updateProfile() rewrites the",
        "profile URI and moves no deposit.",
    ],
};

const CLAUSE: Machine = {
    heading: "A clause, agreement or process design",
    subheading: [
        "The list of keys, clause kind — hash of the spec without block",
        "The list of keys, agreement kind — root of its composed clauses",
        "The list of keys, process design kind — hash of the pinned composition",
    ],
    states: [
        { label: "unregistered", note: "nothing anchored under the key" },
        { label: "live", note: "surfaced for new compositions", live: true },
        { label: "stake withdrawn", note: "de-surfaced for NEW compositions" },
    ],
    edges: [
        { call: "register(key, contentURI)", note: "first-write-wins, exact deposit" },
        { call: "requestWithdrawal(key)", note: "registeredBy only, once; stake paid after the cooldown" },
    ],
    nonTransition: [
        "no way back, and none needed: the key",
        "reverts AlreadyRegistered forever, so a",
        "registered binding cannot be displaced.",
    ],
    closing: [
        "The binding is never cleared: the key stays",
        "registered, so orders already committed",
        "against it still resolve.",
        "",
        "Two calls — and the protocol surface refuses",
        "while commits outnumber resolves. That count",
        "lives in the indexer; FigaroCore carries",
        "no composition provenance to harden the gate.",
    ],
};

const MACHINES: readonly Machine[] = [MEMBER, CLAUSE];

const COL_X = [12, 206];
const COL_W = 182;
const STATE_H = 30;
const EDGE_H = 28;
const SUB_LEADING = 9;
const SUB_TOP = 32;
/** The header rule clears the taller of the two subheadings, and the first
 *  state box clears the rule — so a family needing two lines to say what it
 *  keys by gets them without overlapping anything. */
const SUB_LINES = Math.max(...MACHINES.map((m) => m.subheading.length));
const HEADER_RULE_Y = SUB_TOP + (SUB_LINES - 1) * SUB_LEADING + 10;
const STATES_TOP = HEADER_RULE_Y + 16;

export function RegistryLifecycleFigure({
    idPrefix = "registry-lifecycle",
    className,
    svgProps,
}: RegistryLifecycleFigureProps) {
    const arrowId = `${idPrefix}-arrow`;

    const rowY = (i: number) => STATES_TOP + i * (STATE_H + EDGE_H);
    const tallest = Math.max(...MACHINES.map((m) => m.states.length));
    const machineBottom = rowY(tallest - 1) + STATE_H;
    const closingTop = machineBottom + 24;
    const closingLines = Math.max(...MACHINES.map((m) => m.closing.length));
    const viewHeight = closingTop + closingLines * 10 + 10;

    return (
        <FigureFrame
            idPrefix={idPrefix}
            className={className}
            svgProps={svgProps}
            viewBox={`0 0 400 ${viewHeight}`}
            wide
            title="What a withdrawal leaves behind, by registry family"
            desc={
                <>
                    Two state machines. A participant registration moves from
                    unregistered to live on an exact stake, updates its own
                    profile while live, de-surfaces the instant a withdrawal is
                    requested, and returns the stake only after a cooldown
                    fixed at deployment; re-registering is open immediately and
                    costs a second stake while the first stays locked. A
                    clause, keyed by the hash of its spec without its block, an agreement,
                    keyed by the merkle root over its composed clauses, or a
                    process design, keyed by the hash of its pinned document, moves from
                    unregistered to live on the same kind of stake, and its
                    designer withdraws that stake in two calls: a request, and
                    the payment after a cooldown fixed at deployment, though
                    the reference page refuses the request while commits
                    outnumber resolves. That request de-surfaces the entry for
                    new compositions but never clears the binding, so orders
                    already committed against it still resolve.
                </>
            }
            caption={
                <>
                    Both families price entry the same way &mdash; a reclaimable
                    deposit, set per deployment. What differs is what leaving clears:
                    a participant is a live identity, a clause, an agreement or a
                    process design is a permanent published entry.
                </>
            }
        >
                <defs>
                    <ArrowMarker id={arrowId} />
                </defs>

                {MACHINES.map((machine, m) => {
                    const x = COL_X[m];
                    const lastStateBottom = rowY(machine.states.length - 1) + STATE_H;
                    return (
                        <g key={machine.heading}>
                            <text x={x} y="20" fontSize="10.5" fontWeight="600" className="fill-ink-heading">
                                {machine.heading}
                            </text>
                            <TextLines lines={machine.subheading} x={x} y={SUB_TOP} leading={SUB_LEADING} fontSize="7.5" className="fill-ink-muted" />
                            <line
                                x1={x}
                                y1={HEADER_RULE_Y}
                                x2={x + COL_W}
                                y2={HEADER_RULE_Y}
                                className="stroke-default"
                                strokeWidth="1"
                            />

                            {machine.states.map((state, i) => {
                                const y = rowY(i);
                                return (
                                    <g key={state.label}>
                                        <rect
                                            x={x}
                                            y={y}
                                            width={COL_W}
                                            height={STATE_H}
                                            rx="7"
                                            className={state.live ? "fill-subtle stroke-default-strong" : "fill-paper stroke-default"}
                                            strokeWidth={state.live ? "2" : "1"}
                                        />
                                        <text x={x + 10} y={y + 13} fontSize="8.5" fontWeight="600" className="fill-ink-heading">
                                            {state.label}
                                        </text>
                                        <text x={x + 10} y={y + 24} fontSize="7" className="fill-ink-muted">
                                            {state.note}
                                        </text>
                                    </g>
                                );
                            })}

                            {machine.edges.map((edge, i) => {
                                const from = rowY(i) + STATE_H;
                                const to = rowY(i + 1);
                                return (
                                    <g key={edge.call}>
                                        <line
                                            x1={x + 16}
                                            y1={from + 2}
                                            x2={x + 16}
                                            y2={to - 3}
                                            className="stroke-ink-muted"
                                            strokeWidth="1.25"
                                            markerEnd={`url(#${arrowId})`}
                                        />
                                        <text x={x + 23} y={from + 12} fontSize="7.5" className="fill-ink-primary font-mono">
                                            {edge.call}
                                        </text>
                                        <text x={x + 23} y={from + 22} fontSize="7" className="fill-ink-muted">
                                            {edge.note}
                                        </text>
                                    </g>
                                );
                            })}

                            {machine.nonTransition && (
                                <g>
                                    <g transform={`translate(${x + 16}, ${lastStateBottom + 12})`}>
                                        <circle r="6" className="fill-paper stroke-ink-faint" strokeWidth="1.25" />
                                        <line x1="-4" y1="4" x2="4" y2="-4" className="stroke-ink-faint" strokeWidth="1.25" />
                                    </g>
                                    <TextLines lines={machine.nonTransition} x={x + 27} y={lastStateBottom + 9} leading={9} fontSize="7" className="fill-ink-muted" />
                                </g>
                            )}

                            <line
                                x1={x}
                                y1={closingTop - 12}
                                x2={x + COL_W}
                                y2={closingTop - 12}
                                className="stroke-default"
                                strokeWidth="1"
                            />
                            <TextLines lines={machine.closing} x={x} y={closingTop} leading={10} fontSize="7.5" className="fill-ink-body" />
                        </g>
                    );
                })}
        </FigureFrame>
    );
}
