# Figaro ecosystem agents

**Public agent prompts that act for a user's wallet on the permissionless network — never
on this repo.**

An agent is an actor (like the AI reading this). It works in different **capacities**.
Figaro is an open-world innovation with a steep comprehension cost — adopting it means
rewiring closed-world priors. These prompts are the answer: each teaches an agent one
capacity so it acts correctly on a **user's** behalf, and the newcomer needn't internalize
the whole model first.

> **Security limit:** an agent loop wired to a signer ingests
> attacker-authorable input at every step (a process design's title, a member's profile
> document, a clause spec, an offer envelope a counterparty relayed), so a
> prompt-injection payload hidden in any of it reaches something that can sign:
> prompt-injection → wallet theft. So a prompt-driven loop never holds a funded
> key itself. The key belongs outside the agent, in a separate signer that
> bounds what a compromised loop can authorize:
> the **policy signer** (`@figaro-protocol/sdk/signer`, which holds the key in a separate
> daemon behind an out-of-model gate: domain binding, selector allowlist, spend
> ceilings, simulation veto). Run `figaro-operator` ONLY through it (the
> operator's own § "The signer is your only pen"); that makes the key held outside the agent, the
> ceilings, and the veto STRUCTURAL. The quoted data channel
> (`ecosystem-agents/runtime/` — `figaro-fetch` frames every network read with
> provenance and a boundary nonce; fetch through it, never bare) and
> the sandbox wrapper (`figaro-run-sandboxed` — workspace-scoped writes,
> network only through a policy-driven egress proxy, secret paths unreadable
> by default, scrubbed environment; deny cases tested on macOS and, for the Linux container
> variant, in CI on demand) stand around the agent. Run the
> full shape — signer outside, agent inside the wrapper, reads framed — and
> the six runtime requirements (F1–F6, `figaro-operator` § "Security requirements on the
> execution runtime") are structural; run any piece bare and that piece
> falls back to BEHAVIORAL, the prompt asking where nothing outside it makes
> it. Even in the full shape, the signer's ceilings are what a compromised
> loop can still spend: set them, and the balance the key holds, to what you
> can afford to lose, and leave `figaro-operator`'s human-in-the-loop default
> on for every action no policy rule of yours covers.

## The four capacities

- **`figaro-operator`** — *operate* a buyer/seller wallet: propose every transaction on the
  owner's behalf (accept an order, resolve a process, originate a chain, attest), using
  `@figaro-protocol/sdk/agent`, which the policy signer signs within the owner's policy (HITL by
  default; refuse-all until a rule is set).
- **`figaro-clause-designer`** — write (or version) a clause: a spec → IPFS → a permissionless
  registration in the list of keys, under the clause kind and the user's wallet. No on-chain code.
- **`figaro-assembly-designer`** — compose a new process design, or **fork** an existing one, from
  registered agreements (registering a new `RegisteredAgreement` in the list of keys under the agreement kind only
  when none fits): a `ProcessDesign` → IPFS → a permissionless registration in the list of keys,
  under the process design kind and the user's wallet.
- **`figaro-analyst`** — *read and analyze* a market's public graphs (`@figaro-protocol/sdk/derive`):
  it holds no key and signs nothing; substance it was not given it BUYS as an ordinary
  data-market buyer, through the operator; and it sells **analyses**, never the data it
  bought.

All four are **prompts** (frontmatter + body). They drive `@figaro-protocol/sdk` (the SDK), act for
a user's key, and never touch this repo. The clauses, agreements and process designs a user writes belong to that user (a process
design's designer of record is paid a share of the order fee on the orders that run it); forks are first-class.

## Two things the chain does not hold

An agent's habit is to look for work on a board and for gaps in a graph. Neither is there,
and no amount of querying will produce them:

- **No pending order, no open job board.** An order exists only once both signatures have
  committed it: the SDK's `OrderState` is `Active` or `Resolved`, and nothing else. An offer
  awaiting acceptance lives on the coordination channel between the two parties, so work
  reaches a seller by being routed to it (`makeSellerOfferHandler`, or the race and RFQ
  handlers of `@figaro-protocol/sdk/agent`), never by the seller finding it on chain.
- **No unfilled edge.** The Core sees a flat chain of commits against a running total that
  only grows. Who works after whom is the agreement's topology leaf, `follows`, empty for a
  root, so the graph of a process is rebuilt off the chain from its agreements
  (`fetchCoreEvents`, then `reconstruct`; `FigaroContext.sync` does both), never queried
  from the Core.

What a wallet may do next is read off that rebuilt state (`proposeActions`), never off a
stored role.

## The seam — two worlds, do not blur them

Agents that build Figaro itself are the maintainer's and are not published here; the four
below are the public ones.

| World | Home | For | Touches the repo? |
|---|---|---|---|
| **Public ecosystem** — operate / write / fork / analyze (`figaro-operator`, `figaro-clause-designer`, `figaro-assembly-designer`, `figaro-analyst`) | **`ecosystem-agents/`** | **any user**, acting for their own wallet | **never** |

A public ecosystem agent that writes a repo file has crossed the line: it re-imposes the
permission barrier (repo access + a merge) the open world exists to remove.

## No UI to satisfy

Registration is the whole act. A UI surfaces clauses, agreements and process designs *from the
list of keys' events*, so registering makes each one discoverable everywhere that reads the list —
there is no frontend binding to meet. `block` is presentation: the clause key leaves it out,
and no fingerprint reads it. Eleven of its attributes are the reference tooling's rules for
collecting the data a party signs (`design.article`, `design.scope`, `design.fills`, and eight
`checkout` marks and fill lists — `figaro-clause-designer` § "The eleven
`block` hints the reference tooling collects by" is the owner of that list). Another tool
may collect the data differently; both parties sign one `checkoutHash`, which either
recomputes from the agreement alone. The core is invariant (unless forked); many
UIs compete — that is what permissionless and decentralized mean.

## The run that proves a stranger's wiring

Before you trust any of these prompts with a key, run the whole handshake yourself on
a local chain you own. The manual's
[Run a published composition](https://figaroprotocol.com/docs/building/run-a-published-composition/)
walks it from nothing to a resolved process: bring up the chain and an IPFS node, find
something on the network, originate, read the process back out of band, and resolve it.
Every step is a command; nothing in it is hosted by anyone. `sdk/README.md` § "Your first
commit" holds the SDK calls of the two loops, the resolve and the count of the use, and
`sdk/scripts/verify-origination.devnet.mjs` runs those calls on a local chain. It is the
same sequence `figaro-operator` runs, in a form you can watch.

## Three habits, stated once

Each prompt's own **Discipline** section closes with reminders specific to its capacity;
three habits recur across more than one of them, and belong here once rather than in
several separate voices — each prompt points back here instead of restating them:

- **Catch yourself mid-edit.** The moment you find yourself editing a file inside this
  repo — anything other than the user's own spec, process design, or workspace — the line
  between the user's work and the protocol's has blurred. Stop.
- **Traditional commercial and legal vocabulary imports assumptions Figaro's Core does
  not share.** INCO Terms, GAAP, insurance-policy clauses, regulatory accounting — verify
  each claim against an actual invariant before reusing its logic; some of it maps, some
  needs composition, and some does not transfer at all.
- **Chain time, never the host clock, for every deadline, cadence, or window.** The
  mechanic — `readChainTimestamp` + `computeDeadline`, and why a host clock is refused
  outright — is `sdk/README.md` § "The offer envelope" (under Agent Coordination); a host
  clock drifts from the chain it is describing, so nothing here reasons from one.

## Ending the work — the output block

`figaro-clause-designer` and `figaro-assembly-designer` each close on a "Step 6 — Output"
that prints a plain-text block naming what was produced and where it now lives
(the clause key, or each `agreementHash` and the `processDesignHash`; `contentURI`, the transaction, the registering wallet).
The convention is the same for both even though the fields differ: the block belongs to
the **user**, never to this repo — it is what they paste into their own notes, hand to
a counterparty, or check against later. `figaro-operator` registers only the wallet's own
member profile and reclaims stakes, and `figaro-analyst` registers nothing, so neither has an
equivalent step.

## Running the prompts outside Claude Code

These are prompt definitions. To run one in another runtime, parse the file and drop its body
into your agent loop as the system prompt — the same shape any Claude Code subagent uses. The
agent then drives `@figaro-protocol/sdk` for the wallet it holds.
