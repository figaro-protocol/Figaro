# The Data Layer

Every process leaves a trail: what was committed, what was attested, what was
resolved. That trail is **data**, and a seam runs through it. The chain's events are
public, free to anyone who reads the chain, and deliberately so: each order's parties,
token, amounts and `checkoutHash`, each resolution's payouts, and each attestation's
clause, stage and content fingerprint. From that fingerprint a stranger reaches the
attestation content its attester pinned. The agreement body behind a `checkoutHash`
is reached by a URI the chain never carries, so a stranger reads it only where a
party publishes it. The private detail belongs to the parties, who keep it sealed or
sell it on their own terms.

This document states what the data gives the parties, then the seam and why it falls
where it does. It does not enumerate
graphs: a reader derives a graph from the data it can reach, so what can be drawn
changes as the clauses in the list of keys change. How an agent performs that
reading is `ecosystem-agents/figaro-analyst.md`. The builder's account of the same
data (what to check content with, how to publish it, the sealing key's format) is
the public manual's page `docs-site/site/protocol/data.mdx`.

---

## What the data gives the parties

With this data a party answers its accountant, its auditor, a regulator or a court,
and the process depends on none of them. Each row below is derived when it is read, from
what the parties signed, paid and attested. Nothing is written up a second time, so
two readers of the same data derive the same books.

| What a party gets | Derived from | Where in the code |
|---|---|---|
| An invoice from each seller, on the core of EN 16931-1:2017 | The seller's orders and the priced lines both parties signed | `frontend/lib/data/audit/documentLayouts.ts` |
| Financial statements, kept apart for each token: a seller's balance sheet, income statement and cash flow, and the process's own balance sheet and cash flow | The commitment and resolution events alone | `projectAllFinancialStatements`, `sdk/src/derive/statements.ts` |
| The figures a tax return starts from: each counterparty, amount, token and time | The same events | `sdk/src/derive/statements.ts`, `frontend/lib/data/audit/processTimeline.ts` |
| A split of what a seller was paid, for instance a share it sets aside for tax | The seller's own transfer after resolution, through a contract it names | `frontend/lib/composability/payoutRouting.ts` |
| The audit trail: every commitment, attestation and resolution in order, with its time, its transaction and its path | The events of both paths | `frontend/lib/data/audit/processTimeline.ts`, the page `/audit/view` |
| The evidence a forum reads: the same timeline on a page it can embed, and a file with the agreement, the attestations and every fingerprint with how to recompute it | The events and the content the party holds | the page `/evidence-display`; `frontend/lib/data/audit/auditBundle.ts`, `hashAppendix.ts` |
| A check that both parties signed the commitment | On the direct path, the signatures in the commit transaction; on the batch path, the proof the verifier accepted, whose program checks both | `frontend/lib/data/audit/signatureVerdicts.ts`, the page `/audit/view` |
| What a law, a standard or a regulation asks for | A clause that names it, which the parties sign, and the attestations made under it | `clauses/`: emissions under a named accounting method (`figaro-emissions.json`), dangerous goods, delivery terms, the applicable law |
| Privacy | Fingerprints on the chain, private fields sealed to the counterparty | § "The public side, and the rule that decides it" |
| An income | A sale of content its buyer checks against the fingerprint | § "The sealed side is the owner's asset" |

A requirement with no clause yet is met the same way: anyone writes a clause that names
it, registers it, and the parties sign it.

Two limits. The invoice carries the core alone: the tax number, the rate and the
category depend on the jurisdiction, and a clause written for that jurisdiction supplies
them. An attestation shows what a party attested, never that it is true
(§ "Truth boundaries — what a row is worth").

## The public side, and the rule that decides it

**A datum is a committed public field iff the mechanism needs it beyond the
two order endpoints** — bond and payment verification, document derivation
(invoice, bill of lading), or read-time and dispute verification — **and it is
committed at no finer grain than that need requires** (a neighborhood geohash
cell, never a door; a keccak hash, never the plaintext). **A datum only the
counterparty operationally needs** (door-grade address, addressee name, floor,
instructions) **travels the per-order channel** (`@figaro-protocol/sdk/handoff`),
**with a wallet-signed hash anchor on-chain for tamper evidence** — revealed to
a dispute forum by the party who holds it, verifiable against the anchor, and
crypto-shreddable until then.

A committed public field is committed in the clear in the agreement body, never
sealed: whoever holds the body reads it and checks it against `checkoutHash`. The
chain carries only that hash, and the body's URI travels in the order's payload,
never in an event (`frontend/lib/core/agreementFetch.ts`). A stranger reaches a
public field only where a party publishes it: in attestation content, which a
reader reaches from the `Attestation` event's `contentRef`, or by disclosing the
body.

**The rule sorts each datum by who needs it, so no party lacks a datum its
trade needs.** A datum the mechanism needs is public; a datum the
counterparty needs travels sealed to the counterparty. A sealed field is
privacy against outsiders, never a datum kept from a party to the order.

Evidence follows the same pattern: the public artifact carries the coarsest
mechanism-sufficient grain (the geohash cell, blinded fingerprints of device
identifiers) plus the hash of the raw capture; full fidelity stays party-held
for dispute-time revelation. Raw coordinates and stable device identifiers
never land on a public artifact. A public fingerprint links no two orders and
confirms no guessed value, because each capture draws its own blinding value
and the published fingerprints cover it (`frontend/lib/shared/deviceEvidence.ts`).
The holder discloses the raw capture to a forum, which recomputes every
fingerprint from it. The capture's kind and time, its geohash cell and accuracy,
and the types of its NDEF records stay public, and two orders that share them
can be linked by them.

Where the rule caps a public field's precision, the clause validator holds the
cap, never one frontend's taste and never the spec: the spec declares the field's
standard and disposition, and the SDK's validator carries the caps
(`sdk/src/clauses/grain.ts`; `docs/CLAUSES.md` § "Why the format has these limits"
states them and their limits). The limit of the rule: the chain holds a
fingerprint, so two parties whose tools skip this validation can commit a finer
value, and every reader of the SDK then shows it as it is, because no read path
of committed content validates it. A commit and an attestation carry a
fingerprint on both paths, and neither the chain nor the proof program reads the
content behind it (`docs/DESIGN_DECISIONS.md` § 26).

## The fields the chain's events carry, and who reads them

The rule above, applied to the chain itself. Each row is one field of an event a
trade causes, from the ABIs the contracts compile to (`abi/*.json`): the Core's
contracts that declare events and the designer-rewards counter `UsageCounter`,
whose events a resolution causes. Each row says who reads the field, and the
grain the chain carries it at. Where no code of ours reads a field, the cell says
"no reader found" and names the question the field answers for a stranger's reader
(`docs/DESIGN_DECISIONS.md` § 29). The events `FigaroCore` and
`FigaroBatchVerifier` share have the same fields and the same readers, since a
reader folds the two paths by address. `sdk/tests/abiParity.test.ts` holds the
table against the compiled events and each pointer on the line of its symbol.

| Emitted by | Event | # | Field | Type | Who reads it, and where | Grain |
|---|---|---|---|---|---|---|
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 0 | `orderHash` | `bytes32 indexed` | Any reader of the public data joins an order's later events to it: resolution (`applyOrderResolved` `sdk/src/state.ts:197`), attestations (`filterByOrder` `sdk/src/derive/attestation.ts:37`) | A fingerprint: the hash of the `processId` and the commitment's struct hash |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 1 | `processId` | `bytes32 indexed` | Every co-seller and any reader groups a process's orders by it (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`) | A fingerprint: the root order's digest |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 2 | `buyer` | `address indexed` | Any reader of the public data: the resolution graph (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`) and the buyer-to-seller pairs (`marketShape` `sdk/src/derive/queries.ts:123`) | The wallet's address |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 3 | `seller` | `address` | The same readers (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`, `marketShape` `sdk/src/derive/queries.ts:123`); a co-seller sees the other sellers of its process | The wallet's address |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 4 | `token` | `address` | A forum's evidence file names the token the chain moved (`extractContract` `frontend/lib/data/audit/contractExtract.ts:113`); the resolution graph's denomination (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`) | The token's address |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 5 | `payment` | `uint256` | Any reader: the volume per denomination (`marketShape` `sdk/src/derive/queries.ts:123`) and the bonds locked (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`) | The exact amount, in the token's smallest unit |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 6 | `runningTotal` | `uint256` | Any reader derives each seller's bond from it (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`); a software agent of a party reads it to know a seller's bond (`sellerBond` `sdk/src/agent/proposer.ts:144`) | The exact amount |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 7 | `checkoutHash` | `bytes32` | A forum checks the agreement body against it (`buildHashAppendix` `frontend/lib/data/audit/hashAppendix.ts:121`) and looks the agreement up by it (`cleartextAgreement` `frontend/lib/data/audit/auditBundlePdf.ts:144`) | A fingerprint: the agreement's merkle root |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 8 | `salt` | `uint256` | Whoever rebuilds the signed commitment from events alone: the buyer's resolution (`orderToCommitment` `sdk/src/commitments.ts:306`, called by `orderToCommitment` `sdk/src/agent/proposer.ts:166`) and a forum's evidence file (`extractContract` `frontend/lib/data/audit/contractExtract.ts:113`) | A random 256-bit number (`generateSalt` `sdk/src/commitments.ts:344`), no party's data |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 9 | `commitDeadline` | `uint256` | The same readers (`orderToCommitment` `sdk/src/commitments.ts:306`, `extractContract` `frontend/lib/data/audit/contractExtract.ts:113`) | A time in seconds |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderSeller` | 0 | `orderHash` | `bytes32 indexed` | A reader listing the orders a wallet sold, the seller itself among them (`getOrderCommittedBySeller` `frontend/lib/core/indexer.ts:317`) | A fingerprint, repeated from `OrderCommitted` |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderSeller` | 1 | `seller` | `address indexed` | The same reader (`getOrderCommittedBySeller` `frontend/lib/core/indexer.ts:317`) | The wallet's address, repeated from `OrderCommitted` so it can be indexed |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderResolved` | 0 | `orderHash` | `bytes32 indexed` | Any reader marks the order resolved (`applyOrderResolved` `sdk/src/state.ts:197`); a forum's timeline (`buildProcessTimeline` `frontend/lib/data/audit/processTimeline.ts:129`) | A fingerprint |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderResolved` | 1 | `processId` | `bytes32 indexed` | Only the order's own parties: a party purges its sealed-channel keys for the process (`useHandoffCleanup` `frontend/lib/data/handoff/useHandoffCleanup.ts:49`) | A fingerprint |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderResolved` | 2 | `sellerPayout` | `uint256` | Any reader of the resolution graph (`applyOrderResolved` `sdk/src/state.ts:197`); a forum's timeline (`buildProcessTimeline` `frontend/lib/data/audit/processTimeline.ts:129`) | The exact amount |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderResolved` | 3 | `buyerPayout` | `uint256` | The same readers (`applyOrderResolved` `sdk/src/state.ts:197`, `buildProcessTimeline` `frontend/lib/data/audit/processTimeline.ts:129`) | The exact amount |
| `FigaroCore`, `FigaroBatchVerifier` | `ProcessResolved` | 0 | `processId` | `bytes32 indexed` | Any reader marks the process resolved (`applyProcessResolved` `sdk/src/state.ts:206`); a party waits on it after a batched resolution (`proveAndSettle` `sdk/src/relay/index.ts:116`) | A fingerprint |
| `FigaroCore`, `FigaroBatchVerifier` | `ProcessResolved` | 1 | `buyer` | `address indexed` | no reader found: decoded (`parseProcessResolvedLogs` `sdk/src/events.ts:104`) and never read. It answers a stranger's question: which processes did this wallet close as buyer? A filter on the indexed topic finds them without reading any order (`ProcessResolved` `src/core/kernel/FigaroCore.sol:310`) | The wallet's address, repeated from `OrderCommitted` |
| `FigaroCore`, `FigaroBatchVerifier` | `ProcessResolved` | 2 | `orderCount` | `uint256` | no reader found: decoded (`parseProcessResolvedLogs` `sdk/src/events.ts:104`) and never read. It answers a stranger's question: how many orders did this one call pay? A reader checks it against the `OrderResolved` events it holds (`ProcessResolved` `src/core/kernel/FigaroCore.sol:310`, `ProcessResolved` `src/core/verifier/FigaroBatchVerifier.sol:834`) | A count |
| `FigaroCore`, `FigaroBatchVerifier` | `EIP712DomainChanged` | — | — | — | no reader found: OpenZeppelin's `EIP712` declares the event and nothing in `src/` emits it. It answers the question ERC-5267 asks: did the signing domain change? The domain is fixed at construction, so the answer is never (`constructor` `src/core/kernel/FigaroCore.sol:119`) | No field |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 0 | `orderHash` | `bytes32 indexed` | Any reader groups attestations by order (`filterByOrder` `sdk/src/derive/attestation.ts:37`) | A fingerprint |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 1 | `processId` | `bytes32 indexed` | Any reader: attestations by process (`filterByProcess` `sdk/src/derive/attestation.ts:27`); the data explorer attributes a process to its process design when the counter has not (`attributeProcessDesigns`, `sdk/src/derive/attribution.ts`) | A fingerprint |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 2 | `attester` | `address indexed` | The data explorer counts distinct attesters per clause (`attesters` `frontend/lib/data/explorer.ts:367`); a forum's evidence file names the attester (`extractProcessLogs` `frontend/lib/data/audit/processLogsExtract.ts:88`) | The wallet's address |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 3 | `clauseId` | `bytes32` | Any reader groups attestations by clause (`extractOverlays` `sdk/src/derive/overlay.ts:104`); a forum's evidence file (`extractProcessLogs` `frontend/lib/data/audit/processLogsExtract.ts:88`) | A fingerprint: the clause key |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 4 | `stage` | `uint8` | Any reader decodes the content by the stage's shape (`extractOverlays` `sdk/src/derive/overlay.ts:104`); a forum's evidence file (`extractProcessLogs` `frontend/lib/data/audit/processLogsExtract.ts:88`) | A small number |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 5 | `contentRef` | `bytes32` | Any reader fetches the content by it (`fetchWitnessContent` `frontend/lib/data/graphCorpus.ts:399`) and checks the bytes against it (`anchorAttestationContent` `sdk/src/anchored.ts:192`) | A fingerprint: `keccak256` of the content; a private set's content carries its blinding value, a public set's carries none |
| `FigaroBatchVerifier` | `BatchOperations` | 0 | `batchId` | `uint64 indexed` | A relay rebuilding the batch path's state from the chain pairs the log with its `BatchSettled` (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`); the SDK's reader of the uses a batch left uncounted pairs it with the `BatchAccrualSkipped` of the same transaction and batch id (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:387`) | A counter |
| `FigaroBatchVerifier` | `BatchOperations` | 1 | `blockTimestamp` | `uint64` | The same relay replays the batch at that clock (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`) | A time in seconds |
| `FigaroBatchVerifier` | `BatchOperations` | 2 | `usagePeriod` | `uint8` | The SDK's reader of the uses a batch left uncounted returns it as the period its claims were applied under (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:387`) | A period number |
| `FigaroBatchVerifier` | `BatchOperations` | 3 | `provenanceLeaf` | `bytes32` | The same SDK reader returns it beside the period (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:387`) | A fixed key, the same for every batch |
| `FigaroBatchVerifier` | `BatchOperations` | 4 | `operations` | `bytes` | The same relay decodes and replays them (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`); the same SDK reader reads each usage claim whole from them (`usageClaimsOfOperationStream` `sdk/src/operationStream.ts:113`, called at `usageClaimsOfOperationStream` `sdk/src/rpgf/index.ts:427`) | Every commit, resolve, usage claim and wallet-code attestation of the batch, with its signatures and fingerprints. An attestation a party signed is in the `Attestation` events instead, without its signature. No clause content (`sdk/tests/abiParity.test.ts`, "data: the chain holds a fingerprint") |
| `FigaroBatchVerifier` | `BatchSettled` | 0 | `batchId` | `uint64 indexed` | A party waiting on its batched resolution (`proveAndSettle` `sdk/src/relay/index.ts:116`); a rebuilding relay (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`) | A counter |
| `FigaroBatchVerifier` | `BatchSettled` | 1 | `prevStateRoot` | `bytes32 indexed` | A rebuilding relay checks the chain of roots (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`) | A fingerprint: a state root |
| `FigaroBatchVerifier` | `BatchSettled` | 2 | `newStateRoot` | `bytes32 indexed` | The same relay (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`) | A fingerprint: a state root |
| `FigaroBatchVerifier` | `BatchSettled` | 3 | `positionCount` | `uint256` | `scripts/propose-gas-constants.mjs` prints it beside the relay's gas plan. It answers a stranger's question: how many net token positions did this batch move, each with at most one transfer? (`BatchSettled` `src/core/verifier/FigaroBatchVerifier.sol:543`) | A count |
| `FigaroBatchVerifier` | `BatchAccrualSkipped` | 0 | `batchId` | `uint64 indexed` | A party finding the uses a batch left uncounted, to send them again, reads the claims and uses from the `BatchOperations` log of the same transaction and batch id, on every call route (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:387`); the Sepolia monitor (`scripts/monitor-sepolia.mjs`) | A counter |
| `FigaroBatchVerifier` | `BatchAccrualSkipped` | 1 | `reason` | `bytes` | The same reader passes it on unread (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:387`); the Sepolia monitor reports it (`scripts/monitor-sepolia.mjs`) | The counter's revert data |
| `UsageCounter` | `ProcessAttributed` | 0 | `processId` | `bytes32 indexed` | The SDK's attribution names the process design a process ran (`attributeProcessDesigns` `sdk/src/derive/attribution.ts:68`); the data explorer's graph reads it (`readCounterAttributions` `frontend/lib/data/graphCorpus.ts:299`) | A fingerprint |
| `UsageCounter` | `ProcessAttributed` | 1 | `processDesignHash` | `bytes32 indexed` | The same two readers (`attributeProcessDesigns` `sdk/src/derive/attribution.ts:68`, `readCounterAttributions` `frontend/lib/data/graphCorpus.ts:299`) | A fingerprint: the process design the first order's provenance leaf names |
| `UsageCounter` | `UsageRecorded` | 0 | `processDesignHash` | `bytes32 indexed` | A designer's reward accrual keys each count by process design (`computeUsageAccruals` `sdk/src/rpgf/index.ts:87`) | A fingerprint: a `processDesignHash` |
| `UsageCounter` | `UsageRecorded` | 1 | `period` | `uint8 indexed` | The same accrual (`computeUsageAccruals` `sdk/src/rpgf/index.ts:87`) | A period number |
| `UsageCounter` | `UsageRecorded` | 2 | `processId` | `bytes32 indexed` | The same accrual counts each seller of a process once, and keeps the process in one period (`computeUsageAccruals` `sdk/src/rpgf/index.ts:87`) | A fingerprint |
| `UsageCounter` | `UsageRecorded` | 3 | `seller` | `address` | The same accrual counts each seller of a process once (`computeUsageAccruals` `sdk/src/rpgf/index.ts:87`) | The wallet's address |
| `UsageCounter` | `UsageRecorded` | 4 | `tally` | `uint256` | no reader found: decoded (`fetchUsageRecords` `sdk/src/rpgf/index.ts:225`); the accrual counts it again from the events. It answers a stranger's question: how many (process, seller) pairs has this process design counted in the period, after this count? A designer reads its standing from its latest event alone, and a reader checks its own count against it without replaying the period (`UsageRecorded` `src/rewards/UsageCounter.sol:563`) | A count |

`UsageRecorded` carries one running figure, the tally; the counter keeps no score.

## The sealed side is the owner's asset

The split above generalizes: everything the chain anchors is a fingerprint, and
the content behind the fingerprint — agreement bodies, evidence bundles, the
books a process leaves behind — stays with the wallets that produced it,
disclosed only by the owner's choice. The public graphs (§ "Why the public side is public") are
the free public good; the private content is each owner's own asset. Because a
data sale is an ordinary trade, an owner who chooses to sell access to their
private data can already do so through the same bonded commitment as any other
sale — the content-handoff clause family names datasets and access credentials
as digital value-added, delivered over the sealed channel. The terms of a
process's own disclosure are a clause the designer composes
(`clauses/figaro-data-terms.json`), and the protocol itself holds no user data to
sell. The paper "Self-Authenticating Data Sales" (`/papers/self-authenticating-data-sales`)
argues the sale.

The evidence file a party hands a forum names each part it does not contain,
with the reason given, and fills no gap with content it does not hold.

### A private fingerprint carries a blinding value

A private field is withheld from every public place, and only a fingerprint
of its set is published. The spec is public too, so a value with few
possibilities would be confirmed by hashing each guess with the rest of the set
and comparing. So every set that declares a private field declares one blinding
field of 32 random bytes, and the fingerprint over the set includes it
(`sdk/src/clauses/clause-spec.schema.json`, `blinding`; the reasoning is
`docs/DESIGN_DECISIONS.md` § 33). The party that fills the set draws it, fresh
for each commitment or attestation. It travels with the content, so whoever
receives or is disclosed the content can reproduce the fingerprint. A public
set carries none: public content is published, so a random value would hide
nothing and would make public fingerprints unreproducible.

A race asks several candidates, and only one becomes the counterparty. So a
private clause's content and its blinding value go to the counterparty alone:
each candidate receives the draft in its public form, and a losing candidate
holds only a fingerprint (`candidateForm`, `sdk/src/agent/dispatchRace.ts`).

Limits, stated plainly:

1. The party that fills the set draws the value, and both parties sign the
   clause. A careless or hostile filler weakens the other party's privacy in
   that clause: a predictable value lets anyone who can predict it confirm
   guesses again. The SDK's sign gate catches only a zero value, a value
   repeated inside one agreement and a value a design carries; a counterparty
   that distrusts the value refuses to sign.
2. The value proves nothing alone. A party that loses its own private content,
   blinding value included, cannot show what it signed or attested from the
   fingerprint, and cannot recover the value from it.
3. A private witness's content is never published. Its attester holds it, and
   the counterparty holds a copy only if it asks for one; otherwise the
   attester's evidence file is the one route of that content to a forum. The
   reference frontend's kept copy, its scope and its export are stated in the
   headers of `frontend/lib/core/witnessContent.ts` and
   `frontend/lib/data/handoff/privateFilings.ts`.
4. A kept copy has no expiry, since an open process has no timeout and the
   content is evidence for as long as the process stays open. The bytes sit in
   the browser profile's storage as written, so anyone who opens that storage
   directly reads them: on a shared device a party exports its copies and
   removes them from the browser.

What the blinding value does not hide: that a clause, a private stage and a
field set were used; the spec's structure, since the spec is public; who
traded, when, and the clause key and stage of every attestation.

### One field of a private clause, disclosed alone

The holder of a private committed clause can hand a forum or a buyer of data
one field and keep the rest sealed. The format is owned by
`sdk/src/clauses/clause-spec.schema.json`, and the reasoning by
`docs/DESIGN_DECISIONS.md` § 33. What it means for the data:

- The recipient learns that field's value and the tree's shape (which names are
  present), and no other field's value; it cannot derive the set's blinding
  value or a sibling's, provided keccak256 behaves as a pseudorandom function
  keyed by the seed.
- The recipient checks the field itself, against the `checkoutHash` the chain
  holds or a clause data hash it already has. No contract takes part.
- A field's blinding value follows from the set's seed and the field's name, so
  a seed used in two orders would let a field disclosed from one be confirmed in
  the other by guessing. One seed serves one commitment; a tool that reuses one
  gives that protection up.
- A private witness is disclosed whole, and a field holding an object or an
  array is disclosed whole.

### What a sealed message's signature covers

Content sealed for the counterparty travels in a two-message exchange of
`@figaro-protocol/sdk/handoff`, each message signed by its sender under the
order's own EIP-712 domain (`sdk/src/handoff/auth.ts`). The exchange is the
reference tooling's, above the Core: no contract reads it, and another builder may
carry sealed content another way. The carrier proves nothing about who sent a
message, which is why each message is signed; a transport carries only signed,
wrapped messages and never sees the content (`frontend/lib/data/handoff/`).
The XMTP channel keeps the history a panel opened later replays per sending
inbox, so a flood from another inbox cannot push the counterparty's message
out of it (`createXmtpChannel`, `frontend/tests/lib/xmtpReplayFlood.test.ts`).
On the links-only floor every send refuses, so no panel reads a send that
carried nothing as delivered (`createNullChannel`,
`frontend/tests/components/CeremonyPanelOnTheFloor.test.tsx`).

Four limits, stated plainly:

1. A party that signs a message a hostile page built has signed it. The
   wallet shows the ceremony, the recipient, the chain and the contract
   before it signs; a page that made the temporary key itself and obtains the
   party's signature over it reads what the counterparty seals to that key.
   No check of the receiver tells such a message from a real one.
2. The time is the sender's own clock, and the receiver does not compare it
   with its own. A sender that signed while its clock ran ahead, and then set
   it right, has its later messages refused in that ceremony until its clock
   passes the time it signed before.
3. Both parties must read the same path for the order. A receiver that reads
   the other contract refuses every message, and the exchange waits until its
   reading is right.
4. An agent behind the SDK's policy signer cannot take part in this
   exchange: the signer's gate signs only the types it names
   (`evaluateTypedData` in `sdk/src/signer/gate.ts`), and `HandoffMessage` is
   not one. The gate stays as it is. Such an agent is answered sealed to its
   own published sealing key, which its principal signs once outside the agent
   (§ "Sealing an order to a published key").

### Sealing an order to a published key

The order a party sends for signature holds the whole agreement, the private
sets and their blinding values among it. So the SDK seals it to the recipient's
published sealing key before any carrier takes it, and sends nothing unsealed:
whether a field is private is its clause spec's `disposition`, never an act at
send time, so the whole order waits for the key. A recipient with no key, or with
a key its wallet did not sign, is sent nothing. The code is `sdk/src/handoff/`;
the key's format is the public manual's `docs-site/site/protocol/data.mdx`.

What sealing does not do:

- It proves nothing about the sender, since anyone can seal to a public key. The
  recipient reads the sender from the commitment's signatures inside the opened
  order.
- A key's binding to its wallet never expires and is never revoked. A reader
  served an older profile seals to an older key; only the member's latest
  registry event, with the profile's bytes checked against their content
  address, finds the latest key.
- It does not reach back. A message sealed to a key of the first scheme
  (`figaro:sealed-message:v1`, secp256k1 alone) and copied by a carrier opens to
  a quantum computer, if one is built. Keys are now made under a second scheme
  that is made to hold against one (`sdk/src/handoff/sealingKey.ts`); a sender
  uses the scheme of the key the member published, so a member leaves the first
  by publishing a new key.
- A carrier still learns who wrote to whom, when, and the size to within a
  factor of two. It never learns the terms.

**Key hygiene.** Whoever later takes a sealing key's private half reads every
message sealed to it that a carrier kept. The temporary keys of the exchange
above are thrown away; a sealing key is kept, so the longer one key serves, the
more one loss exposes. A sealing key is best a key of its own: the code does not
refuse a wallet's signing key, whose loss would also lose the wallet. One browser
storage holds every wallet's kept keys in the reference frontend, each under its
own chain and wallet; no page shows one wallet's keys to another, but anyone who
can read that storage reads them all. A shared browser profile is a shared key
store.

---

## Why the public side is public

Economic pressure replaces trust (`docs/THEORY.md`), and economic pressure needs
visibility: who traded with whom, what was attested, how processes interconnect.
So the graphs are public, and anyone derives them from the events with no
platform in the middle. A wallet's resolution history is computed from the Core's
events alone, and the protocol keeps no score. The argument for the public map is
the paper "The Graph Layer" (`/papers/the-graph-layer`); what public terms do to
competition is "The Visibility of Coordination" (`/papers/visibility-of-coordination`).

## The design instrument — three stress tests

The reward's design constraints are derived with this instrument. Every mechanism
proposal is checked against three tests:

1. **Operate on a public flow-map** — the mechanism must work where no private
   flow-map exists, because it builds the public one.
2. **Operate post-apocalyptic** — no institutions: nothing in the path may require a
   committee, a registry authority, or a standing organization.
3. **Operate off-planet** — no Earth committee, no KYC oracle: identity-free,
   self-contained, no trusted third party.

These tests declined the per-count charge routed to the DAO, which inserts an
institution into the identity-free path and fails tests 2 and 3
(`docs/DESIGN_DECISIONS.md` § 17), and they are why the whole reward path is
permissionless, identity-free and adjudication-free end to end. A proposal that
fails one of the three is wrong here.

## Why the flow-map gets built under a uniform reward

The reward is uniform: only a process design earns, by its count of sellers served,
with no tag, category or weight (`docs/DESIGNER_REWARDS.md` § "The meter is
uniform"). The payments and the topology show *that* value was added and *by
whom*, never *where* the work moved. That flow-map must be attested by clauses that
carry it (geolocation, proximity, hand-off), and nothing forces it into existence.
So it is built by use: a process design whose buyers need to know where value moved
composes such a clause, and earns when real, staked sellers run it. Whoever develops
the clause itself is funded, when it is, by the DAO's judgment (`docs/DAO.md`).

**The counter-signer is the first reader of the edges, and checks them before
it signs.** The check sits with the party that reads the chain, never in the
pure sign gate (`followedOrderIssues`, `sdk/src/projection.ts`): the agreement of a
followed order is content the counter-signer verifies against the `checkoutHash`
the chain holds, never a claim it trusts, and a followed order whose agreement it
cannot read is refused. A reader names an edge only from an agreement it holds
(`docs/DESIGN_DECISIONS.md` § 32). The check knows a design entry only by the
registered agreement it binds, so two parentless entries that bind the same
agreement are one entry to it; a designer who wants them told apart gives each
its own registered agreement.

## What the stake does and does not do

**Neutrality comes from the stake, not from the weight.** What keeps the uniform
reward honest is the two-sided live stake, in the chain's own currency, not a
per-category multiplier. A use counts only when its seller holds a live, seasoned
`MembersRegistry` stake and its process design's registration has stood the same
time; a designer is rewarded only while it is itself a live member and its process
design's stake is not withdrawn (`docs/DESIGNER_REWARDS.md` § "The two-sided live
stake"). The stake stays reclaimable by the wallet that placed it. The florin is
the reward; the stake is the alignment. Procedural neutrality (the same rule for
every designer, no committee, no category) and the price of an identity then live
in the same mechanism.

State it this way, never stronger. The stake ALIGNS the honest majority; it does
not DETER a determined Sybil, and the mechanism is not "non-farmable". One seller
may be counted in many processes, so a stake prices an identity, never a count.
Each seller of a process counts once and a process is attributed to one process
design, so a registered key multiplies nothing. The withdrawal wait makes each
stake serve a bounded number of identities per period. Every count costs its
submitter gas that is never returned. A period's release is a fixed fraction of
the reserve left and reads no amount of use, so fabricated counts take a share of
a release and never enlarge it (`docs/DESIGN_DECISIONS.md` § 48). No formula tells
real use from fabricated use; the answer to farming is that every count is public.
The paper "Substrate-Broadening Retroactive Public-Goods Funding"
(`/papers/substrate-broadening-rpgf`) treats the reward.

---

## Truth boundaries — what a row is worth

A label names the kind of guarantee, and never where a result was read; the scope
a result was read from is the SDK's `ReadScope` (`sdk/src/derive/scope.ts`).

A reader that folds everything into one surface has lost the only distinction that
matters: what backs each row. There are four boundaries, and they are a closed set
because they describe how a fact came to exist, not what it is about — the SDK owns
the labels and the one-line gloss for each (`TruthBoundary` and
`TRUTH_BOUNDARY_GLOSS`, `sdk/src/derive/truth.ts`), and a projection picks from
them rather than coining its own.

Briefly: **protocol-enforced** rows are economically backed by the Core, bonds
locked at commit and payouts at resolution. **Institution-declared** rows are what a
runtime encoded and the protocol never validated. **Protocol-derived** rows are
anchored on chain, with the content behind the fingerprint living off it:
referential integrity, never substantive accuracy. **Composition-derived** rows are
read from a composed venue's own events — a swap pool, a contract that splits a
payment, a forum — true per that contract's rules and outside the Core's guarantees.

**What stands behind a declaration or an attestation.** An institution-declared row is
a declaration: a clause both parties signed into the agreement at commit, which the
chain never validates. An attestation behind a protocol-derived row is a party's
representation about the process while it is open, signed and bound to its order,
which the chain checks for binding and never for truth. What stands behind a seller's
attestation is the buyer's decision: a buyer who finds it false before resolving can
withhold resolution, which keeps the seller's bond locked, and its own, and pays
nobody, until it is put right; the co-sellers, whose own payment waits on the same
resolution, have their own reason to press. That reach has three edges. A buyer's own
attestation meets no such pressure, since the buyer resolves at will. A clause of the
agreement is a term both parties signed, so there is nothing to put right; what stands
behind it is that both signed it. A member's profile is a statement outside any process,
backed by the member stake and the wallet's resolution history. After resolution, which
no one can reverse, an attestation or a signed clause stays in the public data: its
worth to whoever buys or analyses it, the evidence a forum or court reads, and the
signer's resolution history.

A third party that relies on the corpus — a lender, an insurer, a court — reads the
boundary with the row. The chain enforced the bonds and the payment; every claim
about the world entered as a party's declaration or attestation, and parties acting together can
emit perfectly formed books for a trade whose service was never rendered. The data
proves what the Core enforced, never the world, and whoever builds a decision on
the books carries that boundary into the decision.

A surface that renders this data keeps the boundaries visibly apart rather than
blending them, so nobody mistakes a declaration for a guarantee. `/data/explore`
is the built example: one layer at a time, each with its boundary named, and the
layers themselves a census of what the corpus contains, never a menu the frontend
knows in advance.

The link from an order to the process design it ran is the counter's
`ProcessAttributed`, where the process has one, or else a provenance attestation
by the order's buyer or seller. That attestation is the attesting party's
declaration, and a reader checks it (`attributeProcessDesigns`,
`sdk/src/derive/attribution.ts`). Two attestations of one process that name two
designs leave it unattributed, and so does none.
