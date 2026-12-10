# AI Agent Coordination via Public Graphs

This document describes how autonomous agents — human or AI — coordinate
through the public graph data emitted by Figaro institutions. The whole it
serves is the cryptoeconomic-system paper's, `/papers/figaro-as-a-cryptoeconomic-system`.

---

## The Coordination Problem

Traditional platforms solve coordination through centralized matching:
the platform decides which driver gets which job, which restaurant sees
which order, and what prices clear the market. The platform is the
intermediary, the data silo, and the rent-extractor.

Figaro replaces this with **permissionless graph publication**. Every
institution emits public coordination signals (see DATA_LAYER.md)
that any agent can read, analyze, and act on.

---

## "Agent" names two worlds — pin the referent before reasoning

Pre-defined agents are **maintainer-facing by default** — they act on this repo, for its maintainer; "public ecosystem" is the exception, only when explicitly designed for it.

- **Public ecosystem agents** (this document's subject; any user, acting for their own wallet, never the repo) are prompt definitions in `ecosystem-agents/`, one per capacity:
  - **`figaro-operator`** — *operate* a wallet: sign every transaction on the owner's behalf (accept, resolve, originate, attest) using `@figaro-protocol/sdk/agent`, guided by the owner's policy (HITL by default; refuse-all until a rule is set). Role is read from process state, so the same operator is buyer in one process and seller in another.
  - **`figaro-clause-author` / `figaro-assembly-designer`** — write or **fork** a clause/assembly and register it on the permissionless registries (an off-chain `ClauseSpec` / a `RegisteredAgreement` / a `ProcessDesign` → IPFS → the list of keys, under the clause, agreement or process design kind, under the **user's** key). The designer composes a process design from registered agreements and registers a new one only when none fits. The clause, agreement or process design belongs to the user; only a process design earns designer rewards, by its use, and a clause or an agreement earns nothing from the reserve.
  - **`figaro-analyst`** — *read and analyze* a market's public graphs with `@figaro-protocol/sdk/derive` (base graphs from the must-have clauses, overlays spec-derived per attestable clause family in use, composition graphs from discovered venues). It holds **no key and signs nothing**; substance it was not given it BUYS as an ordinary data-market buyer, through the operator; and it sells **analyses**, never the corpus. Reference runnable: `ecosystem-agents/runtime/figaro-analyst.mjs` — a service, not a script: six HTTP routes (`GET /status`, `GET /graphs`, three `GET /queries/*`, and a key-gated `POST /prompt`), CORS answered so browsers read it directly, with opt-in cross-checking against extra RPC endpoints via `FIGARO_ANALYST_CROSSCHECK_RPC_URLS`.
- **Maintainer-facing repo agents** (the subagents that build THIS repo, acting only for the maintainer): their definitions are NOT in the public tree — the build side of the seam is private, and `ecosystem-agents/` is the whole public set. They touch the repo, which is their job; nothing in this document applies to them.

---

## The operator — how an agent transacts

The `figaro-operator` prompt (`ecosystem-agents/figaro-operator.md`) is the *how* to this document's *what*: it directs an agent to wire `@figaro-protocol/sdk/agent` to a wallet, infer role binding from process state, and act under the owner's policy (HITL by default; a refuse-all floor). The same primitives serve a human at a keyboard and an autonomous agent — a wallet, EIP-712 signatures, on-chain commitments. Any runtime works; the protocol does not care which. Autonomous-vs-HITL is a policy choice, never structural.

---

## The origination handshake — a transport-agnostic wire protocol

Discovery (below) tells an agent *what exists* and *where to reach* a counterparty.
Starting a bonded process together is a second thing: a two-party exchange with a
defined message, defined validation, and a defined transport seam — **a wire
protocol, not a library**. `@figaro-protocol/sdk/agent` is one implementation of it
(`sdk/src/agent/coordination.ts`, `originate.ts`); any runtime that speaks the same
envelope and the same rules interoperates without importing it — the same way a
contract integrates through a wire ABI, not a shared codebase.

### The offer envelope

The one message an agent sends to open a process is the offer envelope
(`CommitmentPayload`). It carries everything both signatures need, the agreement
inline included, so the receiver reads nothing else. Its JSON shape, its fields,
its optional legs and its rules are specified once, in `sdk/README.md` § "The
offer envelope".

### The exchange

1. **Buyer** instantiates a discovered assembly's root order (fills the registered
   agreement the root agreement holds, hydrated against its `agreementHash`, with
   its own values; it adds and drops no clause), signs its half, and sends the envelope to the
   seller over a coordination channel.
2. **Seller** runs the anti-tamper gate (below), applies BOTH of its decision floors
   (below), and — if accepting — approves its 2× cumulative-value bond and
   returns the envelope with `sellerSig` filled. Declining returns nothing.
3. **Buyer** approves its 2× payment bond and submits the two-party commit. No
   counter-signature ⇒ no commit — **the protocol never fabricates the counterparty's
   signature, it carries it.**

A chain is N handshakes (one per node, each to that node's own seller);
any single decline aborts before any commit lands, and commits submit root-first in
cumulative order so `FigaroCore` sees a consistent running total.

### The anti-tamper gate (what a seller MUST check before counter-signing)

A seller counter-signs only an offer that is internally consistent, and **throws** —
never silently declines — on a tampered one:

- the buyer signature is present, and **cryptographically recovers to the named buyer**;
- the named seller is *me*;
- the agreement **hashes to the committed `checkoutHash`** (a buyer cannot sign one
  agreement and pin another);
- the agreement's parties match the commitment;
- **and, when the checker holds the clause specs, every clause conforms to its own spec
  and the terms do not contradict the struct.** The hash check above proves the document
  is the one the buyer signed; it says nothing about whether that document's terms are
  well formed. The token and the payment live only in the commitment, so a clause that
  restates either declares a field its spec does not and is refused; where the assembly
  composes a denomination pin, the gate asserts pin == the commitment's token. A missing
  required term is refused too. In the SDK this is `validateOffer`'s fourth parameter, a
  `SpecSource` built from the live list of keys under the clause kind → IPFS specs; **a spec violation or a
  pin contradiction is treated as TAMPER — it throws, exactly like a forged signature.**
  `validateOffer` called without a `SpecSource` skips this half: the check is only as
  present as the specs the checker loaded. `counterSignOffer` takes the `SpecSource` as a
  required argument and throws without one (`requireSpecs` `sdk/src/agent/originate.ts:343`,
  reached through `gateSellerLeg` `sdk/src/agent/originate.ts:510`), so no offer is counter-signed unchecked.

A clean offer a *decision floor* rejects returns "declined" (no signature); only a
malformed, forged, or term-contradicting one throws. This gate is the whole reason the
handshake is safe between strangers over an untrusted transport.

### The seller's decision model — two floors, both opt-in, both decline by default

The gate above answers "is this offer honest?". Whether to counter-sign an honest offer is
a second question, and the answer is **no** until the operator says otherwise — twice.
Counter-signing bonds the seller 2× an attacker-chosen `runningTotal` in an
attacker-chosen `token`, so autonomy is opt-IN at two independent seams:

- **The business floor (`accept`)** — an operator-written predicate over the offer. Omit
  it, or return false, and the offer is declined.
- **The economic floor (`OfferPolicy`)** — bounds on the fields the seller bonds against:
  `requireRootShape` (a root order signs `processId` zero and `runningTotal ==
  payment`; omit it for a seller serving sub-orders in a chain), `currencyAllowlist` (the
  operator's own currencies — never a bundled token list), and `maxValue` (the magnitude
  cap); and `maxDeadlineSeconds` (the latest deadline the seller counter-signs, in seconds past
  the chain's `block.timestamp`; omitted, `DEFAULT_MAX_DEADLINE_SECONDS`, two hours, applies;
  with no chain time at the signing seam the offer is declined). Omit the policy and every offer is declined; supply one that omits the allowlist or
  the cap and it REJECTS rather than waving the offer through — an empty allowlist vouches
  for no currency, an absent cap bounds no magnitude.

Both floors decline (return nothing), never throw — a throw stays reserved for tamper. A
seller-side handler registered bare therefore answers every stranger with silence, which is
the correct default for a wallet that has not yet been told what it is willing to bond.

### The transport seam

The transport is a one-method interface — `sendOffer(seller, offer) → signed offer | null`
(`CoordinationChannel`). The origination loops depend on **only** that method, so the
wire is genuinely swappable. The SDK ships three implementations: `InProcessChannel` (a
test transport that routes both agents in one process — real sign/validate/bond logic,
only the network elided), `A2aChannel` (below), and **`HttpChannel`, the first real transport** — the buyer
POSTs the offer to the seller's endpoint and awaits the counter-signed
reply, and `makeHttpOfferResponder` turns a seller's `OfferHandler` into a
framework-agnostic HTTP handler. Every network channel (`HttpChannel`, `A2aChannel`,
`BitchatChannel`) carries the offer **sealed to the seller's published sealing key**,
the `handoffSealingKey` of its member profile, read through a `MemberProfileReader` the
caller hands the channel (`sealing.readProfile`), the same reader shape the seller handlers
take; it returns null only for a member with no profile and throws when the read fails. The
key is taken only under the member wallet's own signature (`signedSealingKey`), checked
inside the SDK, so a reader served a wrong profile cannot have an offer sealed to a key the
member did not sign (`UnboundSealingKeyError`). The answer comes back sealed to a reply key the buyer's wallet signed, or, for a
buyer whose signer refuses that signature (the policy signer), to the buyer's own
published sealing key. No offer and no answer travels unsealed, and no option of a
channel or a responder sends one: a seller that publishes no key is sent nothing
(`NoSealingKeyError`), and a buyer with neither a signed reply key nor a published key draws
no answer, with the responder's result saying why (`docs/DATA_LAYER.md`
§ "Sealing an order to a published key"). `HttpChannel` is **keyed by the coordination endpoint
the seller publishes in its DID Document**: `didWebEndpointResolver` resolves the DID,
verifies the wallet binding, and returns the `service` endpoint to route the offer to
(see "Agent Service Endpoints" below). `verify-origination-http.devnet.mjs` proves a
full bonded process originates over a real socket, and `verify-origination-a2a.devnet.mjs`
proves the same over the A2A interop wire. Transport is provider-agnostic by
doctrine — `A2aChannel` (`sdk/src/agent/a2aChannel.ts`, with `makeA2aOfferResponder`
on the seller side) implements the same `CoordinationChannel` interface over the A2A
message format, and XMTP can too — the way dispute resolution is not any one forum.

**One choreography over every transport.** The
dispatch race races over the `CoordinationChannel` interface, period: the SDK's
`startRace` engine owns the fan-out, verification, arrival-order accumulation, and
selection, and every surface — batch script or interactive checkout — supplies only
per-candidate channels (a declared service endpoint routes to `HttpChannel`/`A2aChannel`;
a wallet counterparty routes through the frontend's relay adapter,
`frontend/lib/data/handoff/relayChannel.ts`, the handoff relay's pre-commit cell speaking
this same interface). Window duration, buyer overrides, and progress rendering are
caller policy; the choreography is never written twice. A draft whose agreement
holds a private clause goes to each candidate in its public form, and each
candidate answers unsigned (`CommitmentPayload.available`), since the sign gate
refuses a clause it cannot read. The engine then sends the cheapest answer
alone the draft whole and takes its countersignature, or asks the next answer;
the caller times that wait through `onConfirming` and `skip`
(`docs/DATA_LAYER.md` § "A private fingerprint carries a blinding value").

---

## How an agent reads the data layer

Processes emit data. The public part is free to anyone who reads the chain; the
private part is sealed behind its fingerprint and bought from the member who owns
it, as an ordinary bonded trade. There is no third category and no list of graphs:
a graph is something a reader DERIVES from the data it holds, so what exists to be
derived changes as the list of keys' clause entries changes. Nothing here is a feed to subscribe
to. The shipped projections are in `@figaro-protocol/sdk/derive`.

**Reconstructing the free part.** `fetchCoreEvents(client, addresses, fromBlock)`
then `reconstruct(events)` (`@figaro-protocol/sdk`) returns the processes as a map;
`FigaroContext.sync()` (`@figaro-protocol/sdk/agent`) does both and adds the live
registry catalog. What a wallet may then DO is read off that state
(`proposeActions` / `proposeInitiations`, above), never off a stored role.

Two things the Core does not hold, which no amount of querying will produce:

- **There is no pending order and no open job board.** `OrderState` is `Active` or
  `Resolved` — an order exists only once BOTH signatures committed it. An offer
  awaiting acceptance lives on the coordination channel, so work reaches a seller by
  being ROUTED to it (`makeSellerOfferHandler`, or the race / RFQ handlers), not by
  the seller finding it on chain.
- **There is no unfilled edge.** `FigaroCore` sees a linear chain of commits against a
  monotonic accumulator; parent-order edges are committed — the agreement's
  topology leaf, `follows`, empty for a root — so the DAG is
  reconstructed off-chain from agreements, never queried from the Core.

**Committed content is read against the spec that declares it, never against a
name.** A clause states the standard its values are in, and the reader takes that
declaration first: `figaro-geolocation` commits `origin` and `destination` under a
required `geocodeStandard`, an enum of the four cell grids whose grain the clause
engines cap (geohash, h3, s2, olc), geohash being one value of the field and its
default, never the model; another designer's clause may declare any other
standard, a jurisdiction code among them (`docs/CLAUSES.md`, the grain cap). A
reader that speaks one standard skips the leaves it cannot parse rather than
misreading them. Where the declared standard is geohash the SDK ships the readers
(`geohashCommonPrefix`, `geohashesMatch(a, b, precision)` — **the precision is the
caller's parameter, not a protocol constant** — `geohashCentroidDistanceKm`,
`encodeGeohash` / `decodeGeohash`, `haversineDistance`); another standard needs its
own reader, and nothing in the protocol privileges one. The same discipline reads
any clause family the registry carries, including families that did not exist when
this was written.

**Evidence filed after signing is read the same way, by stage.** A spec's `stages`
maps a stage number — the same `stage` the `AttestationCoordinator` event carries —
to the field shape of the evidence filed at it, so one generic reader handles a
never-seen clause: `validateContent(content, spec, { stage: 1 })` routes to the
stage fields, and identical content fails against the committed-content shape, which
is the point. The stream is `fetchAttestationRecords` (it folds both resolution
paths), sliced by `filterByClause` / `filterByStage` / `filterByProcess` /
`filterByOrder`. Of the evidence itself an attestation carries only
`contentRef = keccak256(content)`, so a report is assembled by fetching pre-images
and checking them against the anchors — `/audit/view?process=` is the built example.

**The figures are derived, not stored.** `OrderCommitted` carries `payment` and
`runningTotal`; the bonds are computed at the invariant 2×,
`calculateBonds(runningTotal, payment)` → `{sellerBond, buyerBond, totalLocked}`,
with `calculateResolution` for the payouts. Timing comes from the events'
`blockNumber`: commit-to-resolve is a chain interval, never a host clock reading.
Aggregate what the events actually name — value by denomination, by seller, by
assembly. A clearing price is not a network object: whoever wants one computes it
over the orders they chose to treat as comparable, and the protocol neither
publishes that comparison nor endorses it.

**Provenance rides committed leaves.** The agreement format's reserved
provenance leaf carries the `agreementHash` and the `processDesignHash` that name
which registered agreement and which registered process design an order instantiated —
the first order's leaf is what `UsageCounter` proves under `checkoutHash` to attribute
the process to one process design, counted only while the list of keys holds that
process design's entry live and seasoned; no agreement and no clause is credited, and no
membership proof is made (`DESIGN_DECISIONS.md` § 47) — and the topology
leaf's `follows` carries the edges the Core does not store. Both are merkle
leaves under `checkoutHash`, so a provenance claim is verifiable by inclusion proof
against the on-chain root instead of trusted from an index. That supports asking
which processes instantiated a given assembly and how their orders relate. It does
not support "assembly compliance": nothing on chain compares a live agreement
against the assembly it came from. What this project's sign gate enforces, off
chain, is that every composed section validates against its clause spec before
a signature is emitted (`assertAgreementSignable`), and, at the same gate, that
every designer value arrives as the assembly the agreement's
provenance leaf names gives it.

**Buying the sealed part.** What a fingerprint anchors is not readable from the
chain — agreement bodies, evidence pre-images, the books a process leaves behind
stay with the wallets that produced them. An agent that needs that substance buys it
from its owner on the owner's terms, through the same bonded commitment as any other
trade, and verifies each disclosed term by merkle inclusion against the source
process's on-chain `checkoutHash`, and each delivered datum against the content
hash a party attested under a clause leaf while the process was open. The buyer checks provenance against the chain
rather than the seller's word; what no chain testifies to is whether the data is
true about the world. A declared or attested value is only its signer's word; an agent
weighs it by the signer's resolution history and the bond the signer had locked, reads no score the
protocol issues, and tells its user that colluding parties can produce well-formed false
data (`DATA_LAYER.md` § "Truth
boundaries — what a row is worth").

**Two limits worth stating before an agent claims more than it has.** Resolution
history is derivable — `OrderResolved` / `ProcessResolved` per address, in
`blockNumber` order — and it is data, not a rating: nothing scores it and nothing
gates on it. And a reconstruction holds only the block range it read: `fetchCoreEvents`
folds both resolution paths (the Core, and the batch verifier when the addresses name
one), as `fetchAttestationRecords` does for attestations, so an address absent from a
reconstruction has no order in that range, which says nothing about blocks outside it.

---

## Coordination signals — what the network actually emits

`DATA_LAYER.md` § "Why the public side is public" calls these signals **economic
pheromones**, and the metaphor is exact about one thing: nobody emits them for anybody
else. There is **no signaling channel, no
broadcast, no ranking and no analytics feed** — every signal below is an ordinary event
or view, written because some wallet did something for its own account. Any aggregate
picture is the reader's own derivation, never a surface someone maintains.

What is emitted, and what each thing is evidence of:

- **A wallet published a profile, and staked to keep it surfaced.**
  `MembersRegistry.MemberRegistered(member, metadataURI)` and `MemberProfileUpdated`; the
  URI resolves to the member-profile document (`parseMemberProfileDocument`) carrying the
  name, optional branding, accepted tokens, an optional `catalogURI`, and optional
  `services`. `MemberWithdrawalRequested` / `MemberWithdrawn` are the same signal run
  backwards. Evidence of: a counterparty holding a live, reclaimable stake — never a
  score, never a gate.
- **New terms and new shapes of trade exist.** The list of keys' one `Registered`
  event, `Registered(kind, key, registeredBy, contentURI)`, carries the kind, the key,
  the designer and a `contentURI` for a clause, an agreement or a process design alike;
  the content resolves chain → IPFS, and a reader verifies it against the key (an
  agreement by recomputing its `agreementHash`). The list of keys' `DepositWithdrawn` de-surfaces the entry for new
  compositions while every order already committed against it still resolves.
- **Someone bonded.** `FigaroCore.OrderCommitted`, with `OrderSeller`
  beside it: a value at one link of a chain, in a named token, backed 2×. The TERMS behind
  it are merkle leaves under `checkoutHash` — the chain holds the root; the document is
  fetched from wherever it was pinned, and a fingerprint whose pre-image is unreachable is
  party-private by design, not a hole in the data.
- **A party signed a claim that work advanced.** `AttestationCoordinator.Attestation(orderHash,
  processId, attester, clauseId, stage, contentRef)`: the attester's claim, bound to the
  order and timestamped by its block, never a proof that the work was done. `clauseId`
  and `stage` are what make the stream readable
  without knowing any clause in advance — `filterByClause` / `filterByStage` /
  `filterByProcess` (`@figaro-protocol/sdk/derive`) slice it. `contentRef` is `keccak256(content)`;
  the pre-image never enters calldata.
- **A process ended.** `OrderResolved` and `ProcessResolved` — the whole process resolving
  at once on the buyer's single call, atomically and terminally.
- **What the network is actually composed OF.**
  `UsageCounter.ProcessAttributed(processId, processDesignHash)`, emitted once when a
  resolved process is attributed to the process design its first order names, and
  `UsageCounter.UsageRecorded(processDesignHash, period, processId, seller, tally)`,
  emitted for every seller the counter counts, on either route — a direct call or a proved
  batch; `tallyOf(processDesignHash, period)` reads the one tally. Only process designs
  are counted. Each count is one seller, with a live member stake that has stood the
  seasoning time, of one resolved process — the nearest thing on the network to a demand
  signal for a process design. It
  exists only because someone calls `recordUse` (the SDK's `recordProcessUsage`) after
  resolution; a use not counted before the last period closes is never counted.

**Where, when, how much, and under what standard are clause TERMS, not signal types.** A
location, a window, a temperature range or a credential is a filled field of whatever
clause the designer composed, so an agent finds it by the mark the clause's spec declares
for that role (`block.checkout.timeWindow`, `block.checkout.endpoints`; `specMarkedFields`)
against the spec it fetched, never by clause id or by a field's name — and finds nothing
where no such clause was composed. Absence is absence: a wallet that emitted no signal is
unknown, not idle, and nothing stands in for it.

Whether these signals add up to a usable map of the network is therefore not a protocol
guarantee — it depends on which clauses got composed and filled
(`DATA_LAYER.md` § "Why the flow-map gets built" owns that incentive argument;
the economics it serves are the cryptoeconomic-system paper's, `/papers/figaro-as-a-cryptoeconomic-system` § 5).

---

## What an agent does — the six nouns, derived

**There is no agent type, and nothing to look one up in.** The protocol admits any signer
on equal footing and stores no role, species or capability field: what a wallet may do
right now is DERIVED — from its position in a process (read from chain state) and from the
specs of the clauses that process composed. The things anyone does are the protocol's six
nouns; an agent does them with the same calls any UI makes, and one wallet commonly holds
several at once — buyer in one process, seller in another, designer of the clause a third
composes.

- **Buyer** — derived as `process.rootBuyer == my address`; nothing configures it.
  `proposeActions(process, myAddress)` (`@figaro-protocol/sdk/agent`) returns the buyer's actions on
  a synced process — `resolve-process` (only the buyer can end one, atomically and
  terminally) and `attest-as-buyer`; `proposeInitiations(ctx.getAssemblies(), myAddress)`
  returns the processes the wallet could START, one per discovered assembly. Origination is
  `originateProcess` / `originateChain` (the handshake above); resolution is
  `resolve-process` followed in the same breath by `recordProcessUsage`, without which the
  process credits no designer: only the process design's designer is credited, and no
  clause or agreement designer ever is.
- **Seller** — derived as an order naming my address as its seller; the same
  `proposeActions` call returns `attest-as-seller` for it. Work arrives through the
  handshake — `makeSellerOfferHandler` (the anti-tamper gate, the bound-assembly check,
  and two decline-by-default floors), `makeSellerRaceHandler` / `makeSellerQuoteHandler` on
  the formation legs. A seller accepts only orders under an assembly its own profile binds
  (`checkSellerBindsProcess`, the profile read through `readProfile` when the payload
  arrives). Being
  DISCOVERABLE is `MembersRegistry.register(metadataURI)`; being REACHABLE for inbound
  offers is a `services` endpoint inside that profile. Two different things, and neither is
  a status.
- **Agreement** — the clauses composed for ONE order, every field filled: the terms. It is
  never the order, which is the commitment that carries the agreement's merkle root.
  `buildOrderAgreement` returns `{ agreement, checkoutHash }`; `computeCheckoutHash` is
  the root a counterparty recomputes before it signs; `assertAgreementSignable` is the gate
  every signature passes.
- **Clause designer** — no process role at all:
  The list of keys' `register(kind, key, contentURI)`, under the clause kind with the clause key as the key, under the designer's own key,
  over a spec pinned off-chain as its canonical bytes; the clause key is `keccak256` of
  the canonical bytes of the spec without its top-level `block` (`computeClauseKey(spec)`),
  and the spec's `clauseId` and `version` are its label. Permissionless, first-write-wins,
  deposit-backed; the capacity's prompt is `ecosystem-agents/figaro-clause-author.md`.
- **Assembly designer** — the list of keys' `register(kind, key, contentURI)`, under the
  agreement kind with the `agreementHash` as the key, for each agreement no registration
  already carries, then `register(kind, key, contentURI)` under the process design kind
  with the `processDesignHash` as the key, over a published
  assembly whose agreements name registered agreements. Composition is the designer's act and happens only there,
  never mid-checkout and never mid-process (`OPEN_WORLD.md` §1, pattern 1); the prompt is
  `ecosystem-agents/figaro-assembly-designer.md`.
- **Composition** — dispatched from the spec, never from a table the agent carries: a
  clause declares what it composes with in `block.design.composes` (`interface` names a
  standard composition interface; `forumUrl` deep-links a provider's own web UI), and the
  concrete on-chain instance is chain-specific and supplied at runtime. An agent routes to
  what the composed clause DECLARES — which is why a forum, a swap route or a fiscal leg it
  has never heard of still resolves.

Reading needs none of this and no wallet: `fetchCoreEvents` + `reconstruct` (`@figaro-protocol/sdk`)
run against an RPC endpoint and an IPFS gateway, which is the whole permission model for
observing the network.

---

## The sandboxed signer runtime

`ecosystem-agents/*` state six requirements ON the runtime that hosts an agent
(F1–F6 in `figaro-operator.md` § "Security requirements on the execution runtime").
Four components meet them, and the requirements are structural where those
components reach: the key lives in the signer's process (F1–F3), fetched content
arrives framed (F4), and the sandbox wrapper carries the write, secret and egress
denials (F5, F6). `RELEASE_READINESS.md` § "Deployment verification, on every chain"
names the runtime as the release gate on the whole ecosystem-agent tier.

**1. The policy signer — a separate PROCESS that holds the key (F1, F2, F3).**
`@figaro-protocol/sdk/signer`: a daemon the wallet's owner runs, loading the key into
ITS memory only (an encrypted keystore plus a passphrase prompt, or a Ledger, through
`figaro-signer --ledger` (`ledgerCustody`: the Ethereum app's commands over USB HID, each
signature recovered against the device's address, and a signed transaction's sender
recovered from the bytes returned)) and exposing *signing as an
operation* over a local UNIX socket — `signTypedData(domain, types, message)` and
`signTransaction(tx)`. Nothing hands the model key bytes. `sdk/README.md` § "The
Policy Signer" is the manual; the daemon ships as the `figaro-signer` bin with a
socket-backed account for the SDK side.

The gate the daemon runs before anything is signed: **domain binding** against an
allowlist of verifying contracts read from the deployment record — `FigaroCore` AND
`FigaroBatchVerifier`, since the batch path signs over the verifier's domain and a
core-only allowlist would lock the wallet out of batched trade; a **contract and
selector allowlist**; **ceilings** per action and per rolling period, which survive a
restart; and a **simulation veto**. Token approvals count at face value, and a
Commitment counts the wallet's bonds — both when it is buyer and seller. Native ETH
carries its OWN ceiling pair (`perActionNative`/`perPeriodNative`, in wei) rather than
sharing the token cap, and it counts everything that leaves as ETH: a payable call's
value (the registry stakes) and the most gas the transaction can cost, its gas limit at
the highest price per gas it allows. Absent means zero, so every transaction that costs
gas is refused unless the policy grants ETH explicitly. A transaction is read field by
field: it names the policy's chain, and one carrying a field the gate does not evaluate
is refused. The ceilings are kept in the spend journal, which a restart replays; it
sits with the socket and the audit log in one directory of the signer's own, which the
macOS sandbox profile denies the agent every write in (`sdk/README.md` § "The Policy
Signer"). The policy is a JSON file beside the deployment record: `chainId`,
`contracts` (address → allowed selectors), `token`, `ceilings`, `egress`. It is
validated at start, and a malformed policy refuses to start. A reference policy is
generated from the deployment record plus the SDK ABIs, per network.

**2. The operator prompt, pointed at the socket (F1–F3 in practice).**
`figaro-operator` takes the socket account as its REQUIRED arrangement — see its
§ "The signer is your only pen": never accept a raw key, and a signer refusal is
final. F1–F3 are structural when the agent is signer-hosted; F4–F6 depend on the
launch shape below. The tool grant is narrowed only partway by construction:
execution still rides `Bash` until the runtime grows typed tools, but no key material
sits anywhere a shell can read it.

**3. The data channel — fetched content arrives framed (F4).**
`ecosystem-agents/runtime/`: `dataChannel.mjs` (`makeEnvelope` / `renderEnvelope` /
`frame`) renders a typed envelope with a per-render BOUNDARY NONCE, so content cannot
close its own block and speak as instructions, and a fixed untrusted-data notice rides
inside the frame. `figaro-fetch` has six modes — clause spec, registered agreement,
process design (`assembly`), member profile, raw CID, attestation witness
(`main` in `ecosystem-agents/runtime/figaro-fetch.mjs`) — the registry-addressed modes resolving
through the live registries and the rest by content address, each emitted as ONE
framed block. A forged closing delimiter cannot escape the frame. F4 is structural at
the fetch boundary when the host wires ALL network arrivals through `frame()`,
coordination messages included; `arrivalHandler` (`dataChannel.mjs`) is the callback a host
hands a channel subscription for that.

**4. The sandbox wrapper — the seam becomes a barrier (F5, F6).**
`figaro-run-sandboxed`, beside the prompts: the OS profile denies all outbound network
except the egress proxy's own loopback port and all writes outside the workspace and
temp, and denies every read it does not grant (the system, the workspace, temp, the runtime's
own packages, and each `--allow-read`), with the known secret paths unreadable inside every
grant (the keystore, shell histories, the cloud and git credential files; an `--allow-read`
naming one exactly opens it); the launcher
scrubs anything key-shaped from the environment, URL-embedded credentials included;
and because an OS sandbox cannot filter egress by hostname, a **policy-driven egress
proxy started OUTSIDE the sandbox is the only way out**, forwarding solely to the
policy's `egress` hosts. The same proxy holds the agent's RPC endpoints: a provider URL
carries its key in its path, so the launcher hands `RPC_URL` to the proxy, which relays
JSON-RPC to it, and the agent reads the proxy's loopback relay under that name. That is what makes the own-wallet-only / never-the-repo seam
a barrier rather than a promise.

**The residuals, stated where they bind.** The Linux container variant is exercised in
CI on demand rather than on the authoring host, which has no container runtime.
And `Bash` inside the wrapper persists until the runtime grows
typed tools. Run any component bare and that component falls back to behavioral-only,
which the operator must be told rather than left to assume.

---

## Design Implications

1. **No API keys**: All graph data is on-chain or in public events. Any agent
   can index it without platform permission.
2. **No rate limits**: Coordination throughput is limited by block space, not
   by platform-imposed throttling.
3. **No data moats**: Competitors and collaborators see the same signals.
   Advantage comes from better *interpretation*, not better *access*.
4. **Spec-routed agents port; example-shaped ones don't**: an agent that routes by the
   marks a clause's spec DECLARES — read from the spec it fetched (`specMarkedFields`) — works
   over every assembly composing that clause, whoever designed it and whatever is being
   traded. One that branches on a clause id, an assembly, or a worked example works until
   the next registration. Local commerce is one example among unbounded kinds, never the
   model: even the geocode standard is a declared value (`figaro-geolocation`'s
   `geocodeStandard`), so "geohash" is content in a document, never an assumption in code.

---

## Agent Service Endpoints (ERC-8004 Interop)

ERC-8004 ("Trustless Agents", a draft) defines a standard for
agent discoverability via service endpoint declarations. Figaro does not
depend on ERC-8004 — the bonding mechanism already provides trust, and the
public, derived resolution history already provides the track (never
a score, never a gate). However, autonomous agents
that want cross-protocol discoverability can declare ERC-8004-compatible
service endpoints in their `MembersRegistry.metadataURI` JSON.

Discovery in the other direction — an outside agent finding Figaro — is the
site's `/llms.txt` (`frontend/public/llms.txt`): the machine-facing entry
that states the frame, the visiting-agent seam, and routes to the
`ecosystem-agents/` manuals, this document, the SDK, and the deployment record
for the network it is read on.

### Why This Is a Metadata Convention, Not a Contract Change

Figaro's `MembersRegistry` already stores an arbitrary `metadataURI` per
seller. The URI resolves to a JSON file for the relevant participant
surface. Agents simply include a `services` key in that JSON.

No new contracts are needed:
- **Identity** → `MembersRegistry` already handles this (metadataURI)
- **Reputation** → Figaro issues none. The resolution history is public and
  any counterparty may weigh it; the protocol keeps no score, and nothing
  gates on history (ERC-8004's permissionless feedback is Sybil-vulnerable
  precisely because it reifies a score)
- **Validation** → Buyer dominance + 2× bond asymmetry already enforces
  honesty without independent validators

### Agent Service JSON Convention

An autonomous agent includes a `services` section in its member metadata.
The convention lives in the member profile document itself — it is member
metadata, not a clause, and gets no registry anchoring.

```json
{
  "subjectAddress": "0xAgent...",
  "name": "Driver Agent #42",
  "description": "Multi-stop delivery optimization agent",

  "services": {
    "mcp": "https://agent-42.example.com/mcp",
    "a2a": "https://agent-42.example.com/a2a",
    "rest": "https://agent-42.example.com/v1",
    "did": "did:web:agent-42.example.com"
  },

  "capabilities": [
    "route-optimization",
    "live-eta",
    "proof-of-delivery",
    "multi-stop-batching"
  ],

  "acceptedTokens": [
    { "address": "0xUSDC...", "symbol": "USDC" },
    { "address": "0xF10R1N...", "symbol": "FLORIN" }
  ]
}
```

### Field Reference

| Field | Type | Description |
|-------|------|-------------|
| `services.mcp` | URL | Model Context Protocol endpoint |
| `services.a2a` | URL | Agent-to-Agent protocol endpoint |
| `services.rest` | URL | REST API base URL |
| `services.did` | `did:web:...` | W3C did:web identifier — resolves to a DID Document via HTTPS |
| `services.ens` | string | ENS name |
| `services.<transport>` | string | Any other transport the profile names, kept as declared |
| `capabilities` | string[] | Self-declared capability tags |

All fields are optional. `services` is an open set: the five above are the common
transports, and a reader keeps every string-valued key the profile declares. A `services` key declares **coordination reachability, not
species**: it says "an inbound offer, race draft or quote request routed to this endpoint
will get an answer." Its absence means only that the wallet publishes no inbound endpoint —
unreachable for inbound offers, and reachable by every other route (a human at a keyboard,
an agent that originates outbound, a wallet coordinated out of band). It does not mean
"human."

**There is no agent status to detect.** The protocol admits any signer on equal footing and
names no species anywhere: autonomy is a policy choice about how a wallet decides, never a
structural property of the wallet (see "The operator" above). A surface that branches on the
presence of `services` is branching on *routability* — which endpoint, if any, to POST an
offer to — and must not present that as identifying who or what is behind the key.

### did:web Identity Resolution

The `services.did` field uses the W3C [did:web Method Specification](https://w3c-ccg.github.io/did-method-web/).
A `did:web` identifier resolves to a DID Document hosted at a well-known
HTTPS URL:

- `did:web:example.com` → `https://example.com/.well-known/did.json`
- `did:web:example.com:sellers:alice` → `https://example.com/sellers/alice/did.json`

The DID Document contains verification methods with the seller's
Ethereum address in CAIP-10 format (`eip155:<chainId>:<address>`),
enabling cryptographic verification that the DID controller matches
the on-chain seller address.

```json
{
  "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/suites/secp256k1recovery-2020/v2"],
  "id": "did:web:agent-42.example.com",
  "verificationMethod": [{
    "id": "did:web:agent-42.example.com#controller",
    "type": "EcdsaSecp256k1RecoveryMethod2020",
    "controller": "did:web:agent-42.example.com",
    "blockchainAccountId": "eip155:1:0xAgent..."
  }],
  "authentication": ["did:web:agent-42.example.com#controller"],
  "service": [{
    "id": "did:web:agent-42.example.com#mcp",
    "type": "MCPEndpoint",
    "serviceEndpoint": "https://agent-42.example.com/mcp"
  }]
}
```

The SDK provides `resolveDidWeb()`, `didDocumentMatchesAddress()`,
`extractServiceEndpoints()`, and `buildSellerDidDocument()` in `@figaro-protocol/sdk/agent`
(did:web is an agent-identity concern). Together these close the discovery→handshake
loop: resolve the DID, verify the wallet binding with `didDocumentMatchesAddress()`,
then pull the coordination endpoint with `extractServiceEndpoints(doc, "MCPEndpoint")`
(or whichever transport type the caller speaks) — that endpoint is where the
origination offer is routed. The frontend provides the `useDidDocument()` and
`useDidConsistency()` hooks in `lib/agent/useDidWeb.ts` (consistency, not proof —
the DID wallet-binding check is routing hygiene; authentication stays with the
envelope signatures).

### Trust Model Difference

| Concern | ERC-8004 | Figaro |
|---------|----------|--------|
| Identity | ERC-721 mint | MembersRegistry event + bond history |
| Trust | Permissionless feedback (Sybil-vulnerable) | 2× bonding equilibrium (MAD) |
| Reputation | Arbitrary int128 ratings | None issued — an open resolution history the reader weighs |
| Validation | External provers (zkML, TEE) | Buyer dominance + on-chain evidence |

An agent's resolution history states facts — which orders it was on, what it
bonded, how each resolved — and a counterparty reads and weighs that history
for itself; no score summarizes it and no gate consumes it. The bonding
mechanism IS the validation layer.
