# Designer Rewards — Design Document

The 600M florins reserved for the designers whose process designs the network
actually runs. This document holds the reasons: why the reward counts what it
counts, when it counts it, and why each rule it lacks is absent.

Where the rest is held:

- What each call does, its gates in order and its reverts: the NatSpec of
  `src/rewards/UsageCounter.sol` and `src/rewards/RpgfMinter.sol`.
- Each rule that looks like a defect, with its tests: `docs/DESIGN_DECISIONS.md`
  § 16 (no floor), § 17 (no charge), § 18 (the process design's stake), § 19
  (the batch path), § 20 and § 20a (the member stake), § 41 (a withdrawn
  stake), § 43 (the count and its period), § 46 (seasoning), § 47 (the
  attribution), § 48 (the release).
- What the stake does and does not do against fabricated identities:
  `docs/DATA_LAYER.md` § "What the stake does and does not do".
- The 600M's place in the supply: `docs/FLORIN_TOKEN.md` § "Allocation
  (canonical, 1B total)".
- The argument in full: the paper at `/papers/substrate-broadening-rpgf`.

---

## Who earns

**Designers of record of process designs, and no one else.** A
designer of record is the wallet that first registered a process design in the
list of keys under the process design kind, whether or not it wrote it
(`KeyRegistry.register`; `PROCESS_DESIGN_KIND`,
`src/rewards/ProcessDesignKind.sol`). It earns while its stake on that process
design is live. Every process design earns on the same terms, from the same
reserve, through the same call, with no seniority and no difference between a
designer of one process design and a designer of fifty.

**A clause and a registered agreement earn nothing from the reserve.** The list
of keys holds them under a stake, which is their listing price. The rewards
read the list of keys under the process design kind only, so a clause or an
agreement is to them an unlisted key (`UsageCounter._refusal`,
`RpgfMinter._isDesigner`). The reason is what one count is. A buyer buys one
process, a process is one run of one process design, and each of its sellers
is one count of that design. A count for each clause or agreement would turn
one fabricated process into many counts. The cheapest way to earn would then
be one more registered key, never one more real process. The designer of a
process design chooses the clauses and agreements it composes, and earns when
strangers run it. A writer of clauses and agreements for others may be paid by
the DAO, at its signers' judgment (`docs/DAO.md`).

**Registering is the whole of the claim.** The first wallet to register a key
holds that registration for good (`AlreadyRegistered`,
`src/registries/KeyRegistry.sol`); the stake decides only whether it earns. The
key is the merkle root of the process design, so what is registered is one
exact design, never a name. A better process design under another wallet is
registered on the same terms.

---

## The meter is uniform

**What a count is.** A resolved process is attributed to one process design:
the one its first order's provenance leaf names, which the buyer and that
order's seller both signed (§ 47 of `docs/DESIGN_DECISIONS.md`). Each seller of
the process is one count of that design, once ever, on either path. The process
belongs whole to the period in which its first seller was counted (§ 43). The
tally reads nothing else: no payment, no token, no number of distinct sellers.
Splitting one design into two moves no count and changes no total.

**There is no tag, category, weight, per-wallet cap, match round, or quadratic
component, and none may be added.** A multiplier for some designs says that
some kinds of contribution are worth more than their use. That is a judgment
the mechanism exists to avoid making. The human judgment sits in the DAO's
treasury (`docs/DAO.md`), which spends apart from the meter.

**No formula tells real use from fabricated use.** A designer that controls the
buyer and staked seller wallets can close a process through which nothing
passed, and each seller counts as a real one. No contract sees whether value
passed off the chain. So no number chosen in advance guards the reserve, and
the meter does not try to price a fabrication. A fabrication has costs and
nothing prevents it. Each count costs its sender gas it never recovers. Its
seller and its process design must each hold a live stake that has stood the
seasoning time, in public, and the first order must carry the provenance leaf
that the buyer and that order's seller signed: that prices an identity and
stops nothing. The release rule (§ "The schedule") reads no amount of use. In a
half-year that has other counted use, a fabricated count only takes a share of
a release whose size it cannot change. In a half-year with no other counted
use, it triggers that half-year's release, which would otherwise be zero
(`RpgfMinter._allocate`). What answers a fabrication is public: each count is
an event (`UsageRecorded`), holders price the florin knowing what was counted,
and the DAO spends by its signers' judgment (§ 48; `docs/DAO.md`).

**What a fabricated count earns is florins, and a florin is an asset, never
treated as currency.** The protocol gives the florin no required use: no
contract asks for it, and a process in another token adds no demand for it. A
process design may fix the florin as its token, and every process of that
design then bonds in florins (`docs/FLORIN_TOKEN.md` § "What a designer may do
with it"). What follows is the project's reading, a judgment that no contract
and no theorem gives, and no mechanism of the protocol. A florin's worth is
read in a fiat currency, where it appreciates or depreciates with the economy
of those who hold and use it; an amount of florins on the chain is worth
nothing by itself. A florin is worth what strangers who choose to hold and use
it give for it, and the project expects that to come from real trade that runs
in florins. Florins that reach a wallet with no reason to hold them weigh on the
florin's worth in fiat. A florin minted against a fabricated count is such a
florin: a designer that fabricates counts collects a larger share of a token it
is weighing on, and the weight falls on every holder, its own florins among
them. A reward is worth something only through the real trade that runs in
florins and the people who choose to hold them. This states no price and no
outcome: a fabricator that sells first passes the weight on to the holders who
buy, and what answers it is the public counts above.

---

## Counting follows the resolve

**The chain cannot look backwards.** `FigaroCore` calls no registry and no
rewards contract, and no contract can read an event. A use that was not counted
from the chain's present state could only be rebuilt later by trusting
someone's claim about the past, which would need posting, bonding, challenge and
a forum. So a use is counted by a call that proves it from what the chain holds
at the count: the order's resolved status, the stakes, and for a first order the
provenance leaf under its `checkoutHash`. The caller is never trusted.

**The two paths, and who submits.**

1. Direct path: `UsageCounter.recordUse`, one call for each seller, in a
   transaction apart from the resolve. Any wallet may send it. The first order's
   call needs the leaf's merkle siblings, which only the parties hold; every
   later call needs only the public order. A refused gate reverts, except when
   the same call attributed the process: the attribution stands and the call
   returns (§ 47).
2. Batch path: `UsageCounter.applyBatchAccrual`, called only by the batch
   verifier inside `settleBatch`, with the uses the proof committed. A use that
   fails a gate is skipped, since a revert would undo the batch's trades. When
   the counter refuses the call whole (no period open, a period boundary crossed
   in flight, a wrong provenance leaf key), the batch lands with no use counted
   and the verifier emits `BatchAccrualSkipped`. When the call is starved of gas,
   the whole batch reverts (`AccrualStarvedOfGas`,
   `FigaroBatchVerifier._applyAccrual`), so no gas limit can land a batch with
   its uses dropped (§ 19).

A use left uncounted waits. A later call may count it in the period open at
that time, provided no seller of its process was counted in an earlier period,
and no call can once the last period has closed (`AccrualClosed`). The batch's operation stream,
logged in `BatchOperations` in the same transaction, carries each usage claim
whole. So anyone can recover a skipped batch's claims from the chain alone and
send them again (`fetchSkippedBatchUses`, `sdk/src/rpgf/index.ts`;
`SequencerClient.submitUsageClaim`).

The reference tooling sends the counts right after the resolve confirms: the
frontend through `frontend/lib/rewards/useUsageRecorder.ts`, the SDK's agent
through `recordProcessUsage` (`sdk/src/agent/autonomous.ts`), which reports
each seller not yet seasoned as deferred. Another builder's tool that sends none
leaves its designers uncounted until someone does.

Only the provenance leaf's two keys reach calldata, so a private clause's
content never becomes public in the counting.

---

## Seasoning

A seller counts only once its member stake has stood unbroken for the seasoning
time, and a process design only once it has been registered that long, both
read at the count (`UsageCounter.seasoning`, 90 days,
`script/DeployBase.s.sol` `SEASONING`). Without it a wallet could stake a moment
before its count, after reading how large the period's total already is. With
it, every wallet and process design a fabricator needs must sit in public
under stake for three months before it earns, where other designers can watch
it. The rule is the counter's; the registries only keep the time each stake
began (`MembersRegistry.liveSince`; `KeyRegistry.standing`) and admit no one. A use refused for seasoning is deferred: it counts in the
period open once its stakes have seasoned. One case is never counted. A process
belongs whole to the period of its first counted seller, so a second seller
that seasons after that period has ended is never counted for that process
(`AlreadyCounted`, `UsageCounter._refusal`; `docs/DESIGN_DECISIONS.md` § 43, § 46).

---

## The two-sided live stake

Both sides of a counted use have something at stake, in the chain's own
currency:

- **Seller side**: each counted seller holds a live, seasoned members registry
  stake at the count, on either path (`UsageCounter._refusal`).
- **Designer side**: the process design's stake is read at the count (live and
  seasoned) and again at the claim. At the claim the claimant holds a live
members registry stake: `RpgfMinter.claim` refuses a non-member
  (`NotLiveMember`), and a request to withdraw ends that membership at once
  (`MembersRegistry.requestWithdrawal`). Each process design a claim names must
  have been registered by the claimant, its stake not withdrawn
  (`RpgfMinter._isDesigner`).

Why the designer's stake is read at the claim as well as the count: read only
at the count, a stake could be taken back the moment the period's counting
ended, and the designer would still claim its share, so the stake would cover
the counting and not the claim (§ 41). `KeyRegistry.withdrawDeposit` hands the
stake back at once, with no wait, and with it the designer gives up every
closed period it has not claimed. The key can never be registered again, so nothing restores
it. A designer claims first and withdraws after. The chain clears no binding,
and every order already committed under the process design still resolves.
Whether a frontend hides a withdrawn process design is that frontend's choice
(§ 7).

Why the member stake is read at the claim and not across the period: the claim
is the one moment the designer acts (§ 20a).

---

## The schedule

**Half-year periods, by arithmetic.** Period `p` runs from `genesis + p·L` to
`genesis + (p+1)·L`, where `L` is half a year, for 256 periods; the period
index is one byte. A count lands in the period open when it is submitted. A
period's counts are final once it ends, and claims never expire, so a closed
period's arithmetic never moves.

**A fixed fraction of what is left.** Each period with counted use releases
`1/32` of the florins still in the reserve; a period with no counted use
releases nothing. With `released` the sum of every earlier period's allocation
and `S(p)` the period's total tally (`UsageCounter.totalTallyIn`),

    alloc(p) = (reserve − released) / divisor     when S(p) > 0
    alloc(p) = 0                                  when S(p) = 0

where `reserve` is 600M and `divisor` is 32, immutables of the minter
(`RpgfMinter._allocate`; `script/DeployBase.s.sol` `RPGF_ALLOC`,
`RELEASE_DIVISOR`). The first period with use releases 18,750,000 florins and
the second 18,164,062.5. After 256 periods with use about 99.97 percent of the
reserve is released, and never the whole.

**Why this rule.** It reads no amount of use, so no budget, ceiling or maximum
release states a price for a count that nobody can know at deploy. A user can
state it in one line, and dividing counts among more designs pays no more than
keeping them in one. A thin half-year pays its whole
release to the few designs that counted. That is accepted, since no rule that
reads the amount of use can tell a thin real period from a fabricated one
(§ 48).

**Finalized in order, then claimed.** Each period's allocation depends on every
earlier one, so `RpgfMinter.finalize` writes it once, in period order, only for
a closed period; anyone may call it, and `claim` calls it up to its period. A
claim mints `tally · alloc(p) / S(p)`, rounded down, for each named process
design not yet claimed in the period. The reserve is held twice:
`minted[p] <= alloc[p]` in the minter, and the florin's cap on the minter
(`FlorinToken.mint`).

**What is never minted**: the share of a process design whose stake was
withdrawn before its claim, and the rounding of each claim, both allocated;
uses not counted when the last period closes; and the fraction of the reserve
still unreleased after period 255.

---

## The boundary — the meter earns nothing

The meter is the agreement format's reserved provenance leaf: the link from an
order to the registered agreement and the process design it instantiated
(`UsageCounter.provenanceLeaf`, `keccak256("figaro-agreement-provenance")`;
`docs-site/site/protocol/clauses.mdx` § "How a process design composes from
registered agreements"). It is no registration. Its key is a constant of the
format, distinct from every clause key under keccak256's second-preimage
resistance, and so is the process clauses leaf key,
`keccak256("figaro-process-clauses")`. The list of keys refuses neither, since
a registry lists and never admits. The SDK refuses both as a reserved key
wherever a process design names an agreement or an agreement composes a clause
(`assertNotReservedKey`, `sdk/src/process.ts`). The line they draw is **terms
versus meter**.

A clause is a term the parties agree to, and a designer composes it or leaves
it out. The provenance leaf is no term: it is the reward's attribution, one per
order, with nothing to compete with. It meters and never earns; the process
design's designer earns through it. No contract proves that the agreement the
leaf names sits in that process design's tree: every tree is public, so such a
proof would only show that the declared bytes agree with one another (§ 47).
The topology leaf, the orders an order follows, is the agreement format's own
and no clause: no key opens it (`docs-site/site/protocol/clauses.mdx` § "How an
agreement composes from clauses").

---

## What does not exist

Each absence is deliberate.

- **No posting, bonding, challenge, or forum.** Nothing about the reward is
  asserted and then contested; it is counted from the chain's state by a call
  that proves it.
- **No match pool, crowd round, or quadratic funding.** Funding by human
  judgment is the DAO treasury's.
- **No count for a clause or a registered agreement.**
- **No claim expiry.**
- **No admin, pause, sweep, setter or upgrade.** A finalized period cannot be
  reopened and its arithmetic cannot be revised.
- **No emission tied to resolution.** Florins are minted only by claims over
  closed periods, never when a process resolves.
