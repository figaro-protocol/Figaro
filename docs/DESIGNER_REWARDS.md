# Designer Rewards — Design Document

The 600M florins reserved for the designers whose process designs the network
actually runs. This document owns the mechanism's reasoning: who earns, on what
meter, on what schedule, and what deliberately does not exist.

The contract surfaces — `UsageCounter`, `RpgfMinter`, their proof shapes and
revert reasons — are the NatSpec of `src/rewards/UsageCounter.sol` and
`src/rewards/RpgfMinter.sol`. The stake's
rationale and the honest Sybil bound are `docs/DATA_LAYER.md` § "What
the stake does and does not do". The academic form is
`/papers/substrate-broadening-rpgf`. The 600M's place in the supply is one row
of the allocation table in `docs/FLORIN_TOKEN.md`.

---

## Who earns

**Designers of record of process designs, and no one else.** A designer is the
wallet that first registered a process design in the list of keys under the process design kind, whether or
not it wrote it. Two things are true of it and of different objects: the
registration binding is permanent (first-write-wins, below), and the designer
earns as designer of record for as long as it holds a live stake against that
process design. The meter, the claim and the check of the designer of record
are all keyed by the `processDesignHash`. Every process design earns on the
same terms, from the same reserve, through the same call: there is no seniority
between them, and no distinction between a designer who registered one process
design and one who registered fifty.

**A clause and a registered agreement earn nothing from the reserve.** The list
of keys holds them under a stake, and the stake is each entry's listing price.
The designer rewards read the list of keys under the process design kind only,
so to them a clause or an agreement is an unlisted key
(`_refusal` `src/rewards/UsageCounter.sol:492`;
`_isDesigner` `src/rewards/RpgfMinter.sol:320`). The reason is
what one count is: a buyer buys one process, a process is one run of one
process design, and each of its sellers is one count of that design. A count
per clause or per agreement would turn one fabricated process into many counts, and the cheapest way to earn would be one more
registered key, never one more real process. The designer of a process design
chooses the clauses and agreements it composes, and earns when strangers run
it. Whoever develops clauses and agreements for others to compose is funded,
when it is, by the DAO's judgment (`docs/DAO.md`).

**Registering is the whole of the claim.** First-write-wins: whoever registers
a process design key under its wallet holds that registration for good, and the
binding is irreversible; what the stake decides is whether the registrant
earns on it. The key is the merkle root of the process design, so what is
registered is one exact design, never a name. Competing with a better process
design under one's own wallet is equally permissionless and equally welcome.

---

## The meter is uniform

**What a count is.** A resolved process is attributed to exactly one process
design: the one named by the provenance leaf of its first order. The first order is
the one whose signed `processId` field is zero, so that its order hash is the
process id; its buyer and its seller both signed the leaf as part of the
order's `checkoutHash`. The counter stores that attribution once, in
`processUse[processId]`, emits `ProcessAttributed(processId,
processDesignHash)`, and never changes it. Every other order of the process is
matched by its signed `processId` and carries no proof. A process that one
order names under one process design counts under no other.

A process design's tally in a period is the number of **sellers it served
there**: one count for each seller of each closed process that names it,
each seller live and seasoned (§ "Seasoning") at the count
(`UsageCounter.tallyOf`). A process of three sellers is three counts; one
seller in three processes is three counts. The same pairs of process and seller
give the same total however they are split among process designs. A seller of
a process is counted once ever (`UsageCounter.sellerCounted`), so a second
order of the same seller in the same process adds nothing. A count lands in the
period open when it is submitted, not when its process resolved. A process
belongs whole to the period in which its first seller was counted: a seller of
it first presented in a later period adds nothing (`docs/DESIGN_DECISIONS.md`
§ 43). Every count is a public event, `UsageRecorded`, carrying the tally after
it.

The tally is one and route-blind: a count is a count whichever way its process
reached the chain, through `FigaroCore` or in a proved batch, so each seller of
each process is counted once across both routes.

**There is no tag, category, weight, per-wallet cap, match round, or quadratic
component, and none may be added.** A per-design multiplier is a way of saying
some kinds of contribution are worth more than their use, which is a judgment
the mechanism exists to avoid making. The human-judgment layer is the DAO's
treasury (`docs/DAO.md`), governed separately for exactly that purpose.

**No formula tells real use from fabricated use, so no chosen number guards the
reserve.** A count costs its submitter gas that is never returned, and every
seller and process design it names must hold a live, seasoned stake. Beyond
that the meter does not try to price a fabrication. The reserve is guarded by
the release rule (§ "The schedule"), which reads no amount of use, and the
answer to farming is that every count is public: holders, the DAO's spending by
judgment, and what each holder does with what it reads.

---

## Counting follows the resolve

`UsageCounter.recordUse(order, agreementHash, processDesignHash, proof)` counts
one seller of one resolved process, permissionlessly, from facts the chain
already holds: the order is resolved (`FigaroCore.orderStatus == 2`) and, for a
first order, the provenance leaf naming the registered agreement and the
process design is merkle-committed under the order's `checkoutHash`. The
counter rebuilds the leaf's bytes from the two keys, so a wrong key on either
side derives a leaf that is not in the tree. For any other order, or a first
order whose process the counter already attributed, a zero
`processDesignHash` and no proof are passed, and the count runs under the stored
attribution. Anyone may call it; the proof is what is trusted, never the
caller.

The gates, each read from the chain's state when the count is made, in order: a period is open;
the process is attributed; the process design holds a live registration that has
stood the seasoning time; the seller's member stake is
live and has stood for the seasoning time; the process did not become a use in
some earlier period; this seller of this process is not already counted. A
refused gate reverts the call, except when the same call attributed the
process: then the attribution stands, the call returns without counting, and
the seller may be counted later with no proof.

On the direct path the count is a separate transaction, never part of the
resolve: `FigaroCore.resolveProcess` calls no contract. The buyer's wallet in
this frontend sends the calls right after its resolve confirms
(`frontend/lib/semantic/createCapabilityExecutors.ts`, through
`frontend/lib/rewards/useUsageRecorder.ts`), the first order first, and the
SDK's agent sends them with `recordProcessUsage`
(`sdk/src/agent/autonomous.ts`), which reports each seller not yet seasoned as
deferred, with the time from which it is countable. The attribution needs the
first order's leaf siblings, which only the parties hold; every later count
needs only the public order, so anyone may send it once the seller is
seasoned. Until someone sends a call, a resolved process stays uncounted.

A use in a proved batch reaches the counter through the verifier alone, in the
batch's own transaction. The proof program proves that each claim's order is
resolved and, for a first order, that its provenance leaf names the process
design; `applyBatchAccrual` then applies the same gates and the same count as
a direct call, and skips a use that fails one where the direct path reverts
(`recordUse` and `applyBatchAccrual`, `src/rewards/UsageCounter.sol`, are the two routes). A batch whose call
to the counter reverts whole still lands, with no use counted, and the
verifier emits `BatchAccrualSkipped` (`DESIGN_DECISIONS.md` § 19). The relay
keeps no claim once its batch lands. The verifier logs the batch's operation
stream in `BatchOperations` in the same transaction, on every call route, and
the stream carries each usage claim whole. So anyone, with the chain alone and
without the agreement, finds the batch's claims and uses with the SDK's
`fetchSkippedBatchUses` (which reads them with `usageClaimsOfOperationStream`),
sends the claims again with `SequencerClient.submitUsageClaim`, and a later
batch may prove them while a period is open: once the last period has closed
(`AccrualClosed`), no batch counts them. Nothing is posted, bonded,
challenged, or adjudicated, and there is no recurring cost to anyone.

The timing is forced, not chosen. **The chain cannot look backwards** — the
Core never calls the registries, and no contract can read an event.
Reconstructing usage after the fact is what would require the posting,
bonding, challenge, and forum apparatus this mechanism does without. So a use
is counted by a call that proves it from the chain's current state; a use left
uncounted waits on its seller's stake and its seasoning, and can never count
once the last period has closed.

Only the provenance leaf's two keys reach calldata, so a private clause's
plaintext never becomes public in the counting.

---

## Seasoning

A seller adds a count only if its member stake has stood
unbroken for the seasoning time at the count, and a process design counts only
once it has been registered for that time. The rule's value is the counter's
immutable `seasoning`, 90 days on every network (`script/DeployBase.s.sol`
`SEASONING`). Each registry holds a start time and no rule about it:
`MembersRegistry.liveSince(member)` is written by `register`, cleared by
`requestWithdrawal`, and written again by the next `register`;
the list of keys' `standing(PROCESS_DESIGN_KIND, processDesignHash).registeredAt` is set at
registration, and a process design key is never registered twice. The counter
compares them with `block.timestamp` at the count, on both paths: for a proved batch
the time is that of the block carrying it. Resolution time is not
read, because the chain stores none (`DESIGN_DECISIONS.md` § 20).

A fabricator must therefore stake its wallets and register its process design
in public that long before either earns, and honest designers can watch it
coming.
A use refused for seasoning is deferred, never lost: it may be counted later,
in the period open at that time, except when its process became a use in a
period before (`DESIGN_DECISIONS.md` § 43).

---

## The two-sided live stake

Both sides of a counted use must have something at stake, in the base chain's
own currency:

- **Seller side**: a use counts only for a seller whose members registry stake
  is live and seasoned at the count; each seller of a process is counted by
  itself. `UsageCounter` gates every use on it, on either route: a direct call
  reverts and a batch skips that one use, which may be presented again. A
  seller of a process is counted once, whichever route carried its trade.
- **Designer side**: the process design's stake is read at the count (live and
  seasoned) and again at the claim. At the claim the claimant holds a live
  members registry stake: `RpgfMinter.claim` refuses a non-member
  (`NotLiveMember`) before it reads any process design, and `claimable` quotes
  zero to a wallet that is not a member; a request to withdraw ends the membership, and a wallet
  that registers again may claim again. A claim names process designs, and
  `RpgfMinter._isDesigner` requires each to have been registered by the
  claimant in the list of keys under the process design kind, its stake not withdrawn.

The process design's stake is reclaimable in one call,
`withdrawDeposit(PROCESS_DESIGN_KIND, processDesignHash)`, by the wallet that registered it, with
no wait. Withdrawing ends the process design's earning and gives up each
closed period still unclaimed: the claim refuses a process design
whose stake is withdrawn, its share stays allocated, and nobody mints it.
Nothing restores it, because the key can never be registered again. So a
designer claims its closed periods first and withdraws its stake after. The
chain clears no binding, and every order already committed against the process
design still resolves. Whether a frontend hides a withdrawn process design from
new checkouts is that frontend's choice (`docs/DESIGN_DECISIONS.md` § 7).

What the stake does and does not do against Sybil attacks is stated at its
honest strength in `docs/DATA_LAYER.md`; it is not restated here.

---

## The schedule

**Half-year periods, by arithmetic.** Period `p` runs from `genesis + p·L` to
`genesis + (p+1)·L`, where `L` is half a year, for 256 periods; the period
index is one byte. A period's counts are final once it ends, and claims never
expire, so a closed period's arithmetic is stable forever.

**A fixed fraction of what is left.** Each period with counted use releases
`1/32` of the florins still in the reserve; a period with no counted use
releases nothing, and the reserve stays as it was. With `released` the sum of
every earlier period's allocation and `S(p)` the period's total tally
(`UsageCounter.totalTallyIn`),

    alloc(p) = (reserve − released) / divisor     when S(p) > 0
    alloc(p) = 0                                  when S(p) = 0

where `reserve` is the 600M the florin caps the minter at and `divisor` is 32,
both immutables of the minter fixed at deploy (`RpgfMinter.reserve()`,
`divisor()`; `script/DeployBase.s.sol` `RELEASE_DIVISOR`). The first period
with use releases 18,750,000 florins, and each later one a thirty-second of
what is left: the second 18,164,062.5, and after 256 periods with use about
99.97 percent of the reserve. The release depends only on the reserve left, never on how much
use the period counted: no budget table, no ceiling, no maximum release. The
allocations sum to at most the reserve, and the reserve is never released
whole.

**Why this rule.** It is simple, public, and the same however the counts are
split: two designs with the counts of one are paid what one would be. A thin
half-year, with few counts, pays its whole release to the few designs that
counted; that is accepted, since no rule that reads the amount of use can tell
a thin real period from a fabricated one.

**Finalized in order, then claimed.** A period's allocation depends on every
earlier one, so `RpgfMinter.finalize(upTo)` writes it once, in period order,
only for a closed period; anyone may call it, in chunks, and `claim` calls it
up to its own period. A claim mints `tally · alloc(p) / S(p)` for each named
process design not yet claimed in the period. Each process design is claimed
once per closed period, whenever its designer likes; claims never expire. A
designer can name its process designs in one call or spread them over several,
and naming an already claimed one again still mints for the others. Each call
floors its own share, so several calls can mint at most one unit less per
extra call than one would, and never more. The backstop is
`minted[p] <= alloc[p]`, and the florin's own cap on the minter is the second.

**What is never minted**: the share of a process design whose stake was
withdrawn before its claim, and the rounding of each claim, both allocated;
uses not counted when the last period closes; and the fraction of the reserve
still unreleased after period 255.

**Every deployment runs the real schedule**: a testnet is the full-dress
rehearsal for mainnet and rehearses mainnet's real timing, and the devnet runs
the same half-year periods and the same seasoning. An end-to-end run that
needs a seasoned stake or a closed period advances the chain's clock (the
rewards spec); the schedule is never shortened to be crossed.

---

## The boundary — the meter earns nothing

The meter is the agreement format's reserved provenance leaf, the link from an
order to the registered agreement and the process design it instantiated
(`docs-site/site/protocol/clauses.mdx` § "How a process design composes from registered
agreements"). It is no registration: its
key, `keccak256("figaro-agreement-provenance")`, is a constant of the format,
distinct from every clause key under keccak256's second-preimage resistance.
The format's other constant is the process clauses leaf key,
`keccak256("figaro-process-clauses")`. The list of keys refuses neither as a
registration: it takes any key under any kind, since a registry lists and never
admits. The SDK refuses both as a reserved format key, where a process design
names an agreement and where an agreement composes a clause
(`assertNotReservedKey` `sdk/src/process.ts:307`, called at `assertNotReservedKey` `sdk/src/process.ts:58` and
`assertNotReservedKey` `sdk/src/process.ts:318`). The line they draw is **terms versus
meter**.

A clause is a contract *term* the parties agree to, and a designer composes it
or leaves it out. The provenance leaf is not a term anyone agreed to. It is the
reward's own attribution plumbing, structurally singular, with no competing
runtime to exit to. It meters; it never earns. The process design's designer
earns through it; no key is credited from it. No contract proves that the
agreement the leaf names sits in that process design's tree: every tree is
public, so such a proof would only show that the declared bytes agree with
one another. Should a first order carry two provenance leaves, which the SDK never
writes, the one presented first attributes its process, once
(`DESIGN_DECISIONS.md` § 47). The topology leaf, the orders an order follows,
is the agreement format's own and no clause: no key opens it
(`docs-site/site/protocol/clauses.mdx` § "How an agreement composes from clauses").

---

## What does not exist

Each absence is deliberate, and each is load-bearing.

- **No posting, bonding, challenge, or forum.** Nothing about the reward is
  asserted and then contested; it is counted from chain facts by a call that
  proves them.
- **No match pool, crowd round, or quadratic funding.** Discretionary,
  human-judged funding is the DAO treasury's, at a different tier.
- **No count for a clause or a registered agreement**, and no per-design
  multiplier, tag, category, or weight.
- **No per-wallet cap, and no claim expiry.**
- **No admin, pause, sweep, setter or upgrade.** A finalized period cannot be
  reopened and its arithmetic cannot be revised.
- **No emission tied to resolution.** Florins are not minted per resolved
  process; the reserve is minted only through per-period claims.
