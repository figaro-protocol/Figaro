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

This document states the seam and why it falls where it does. It does not enumerate
graphs. A graph is something a reader DERIVES from the data it can reach, so what
can be drawn changes as the list of keys' clause entries changes; a reader composing a clause
family this document never named draws its view the same way as any other. How an
agent performs that reading is `ecosystem-agents/figaro-analyst.md`.

---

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
reader reaches from the `Attestation` event's `contentRef`
(`frontend/lib/data/graphCorpus.ts`, `fetchWitnessContent`), or by disclosing the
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
confirms no guessed value: each capture draws its own 32-byte blinding value
through the SDK's entropy source (`freshBlindingHex`), and keeps it in the raw
capture. A tag's serial and a Bluetooth device id are published as
`keccak256` over that value and the identifier
(`blindedIdentifierFingerprint`), and the raw capture's hash covers the value
too (`toPublicEvidence` in `frontend/lib/shared/deviceEvidence.ts`). That hash
is `canonicalContentHash` of the raw capture: keccak256 over its JSON with the
keys sorted, so the same capture gives the same hash whatever order its keys
were written in. A capture made before commit `11978c5f0` was hashed as keccak256
of `JSON.stringify(raw)`, which follows the order of the keys, so a reader
recomputing it the canonical way gets another hash; no code verifies a capture
against its hash today, and a verifier written later names which of the two
hashes a capture carries, or refuses the older one by name. The holder
discloses the raw capture to a forum, which recomputes every fingerprint from
it. The capture's kind and time, its geohash cell and accuracy, and the
types of its NDEF records stay public, and two orders that share them can be
linked by them. Where the rule caps a public field's precision, the clause
validator holds the cap, never one frontend's taste and never the spec: the
SDK's `validateContent` (`sdk/src/clauses/validate.ts`, with the caps in
`sdk/src/clauses/grain.ts`) carries one table of caps, keyed by the field's
disposition and its standard. The spec declares no cap. It declares the standard and the
disposition, and a structural ceiling (`maxLength`): the field's `disposition`
(absent reads as public), and its format, static (`format`) or named by a
sibling (the value of the field `formatFromField` names, as the
`figaro-geolocation` spec in `clauses/` names its `geocodeStandard`). When that
format is one of the four standards in the table, the validator refuses
a value finer than its disposition's cap, and a value that is no code of the
standard. The public caps are neighborhood grade: a geohash of 6 characters, an
H3 cell of resolution 8, an S2 cell of level 13, an Open Location Code of
length 6. The private caps are 12 characters, resolution 15, level 30 and
length 15 (`docs/CLAUSES.md` § "Why the format has these limits" gives the equivalence). A standard outside the
table is bounded by `maxLength` only. The `figaro-geolocation` spec names only
the four in its `geocodeStandard` enum, so its public `origin` and
`destination` are capped under every standard it admits; a clause whose
standard is a free string accepts a standard the table does not hold
(`docs/DESIGN_DECISIONS.md`, the entry on the grain cap's firmness).
A member profile's location is the member's own publication, read as written:
the SDK's profile parser (`sdk/src/memberProfile.ts`, `parseLocation`) applies
no cap, so a profile already published stays readable, and the reference
profile form (`frontend/components/members/OnboardingProfileForm.tsx`,
`clampPublicGeohash`) clamps the geohash to 6 characters when a member writes one.
The sign gate (`assertAgreementSignable`) runs that validation, so a party whose
tool uses the SDK refuses to sign a finer value. The limit of the rule: the
chain holds a fingerprint, so two parties whose tools skip this validation can
commit a finer value, and every reader of the SDK then shows it as it is,
because no read path of committed content validates it. A commit and an
attestation carry a fingerprint on both paths, and neither the chain nor the
proof program reads the content behind it (`docs/DESIGN_DECISIONS.md` § 26).

## The fields the chain's events carry, and who reads them

The rule above, applied to the chain itself. Every event a trade causes is
listed here, field by field, from the ABIs the contracts compile to (`abi/*.json`):
the Core's four contracts (`CommitmentTypes` is a library and declares none) and
the designer-rewards counter `UsageCounter`, whose `ProcessAttributed` and
`UsageRecorded` a resolution causes. Each row says who reads the field and where in the code, and the grain the
chain carries it at. A reader cell names the code that reads the field; where the
only reader found is one of the order's own two parties, the cell says so; where no
code of ours reads the field, the cell says "no reader found" and names the
question the field answers for a stranger's reader, read from the contract that
emits it (`docs/DESIGN_DECISIONS.md` § 29). The
events `FigaroCore` and `FigaroBatchVerifier` share have the same fields and the
same readers, since a reader folds the two paths by address. `sdk/tests/abiParity.test.ts`
("data: every field an event carries has a row") fails when a compiled event gains,
loses, moves or retypes a field and this table does not move with it. The group "docs: a line
pointer written with its symbol lands on a line that holds the symbol" of the same file holds
each reader cell's pointer on the line of its symbol; no test checks that the line reads the field.

| Emitted by | Event | # | Field | Type | Who reads it, and where | Grain |
|---|---|---|---|---|---|---|
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 0 | `orderHash` | `bytes32 indexed` | Any reader of the public data joins an order's later events to it: resolution (`applyOrderResolved` `sdk/src/state.ts:195`), attestations (`filterByOrder` `sdk/src/derive/attestation.ts:37`) | A fingerprint: the order's EIP-712 digest |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 1 | `processId` | `bytes32 indexed` | Every co-seller and any reader groups a process's orders by it (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`) | A fingerprint: the root order's digest |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 2 | `buyer` | `address indexed` | Any reader of the public data: the resolution graph (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`) and the buyer-to-seller pairs (`marketShape` `sdk/src/derive/queries.ts:123`) | The wallet's address |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 3 | `seller` | `address` | The same readers (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`, `marketShape` `sdk/src/derive/queries.ts:123`); a co-seller sees the other sellers of its process | The wallet's address |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 4 | `token` | `address` | A forum's evidence file names the token the chain moved (`extractContract` `frontend/lib/data/audit/contractExtract.ts:113`); the resolution graph's denomination (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`) | The token's address |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 5 | `payment` | `uint256` | Any reader: the volume per denomination (`marketShape` `sdk/src/derive/queries.ts:123`) and the bonds locked (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`) | The exact amount, in the token's smallest unit |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 6 | `runningTotal` | `uint256` | Any reader derives each seller's bond from it (`projectResolutionGraph` `sdk/src/derive/graphs.ts:115`); a software agent of a party reads it to know a seller's bond (`sellerBond` `sdk/src/agent/proposer.ts:145`) | The exact amount |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 7 | `checkoutHash` | `bytes32` | A forum checks the agreement body against it (`buildHashAppendix` `frontend/lib/data/audit/hashAppendix.ts:120`) and looks the agreement up by it (`cleartextAgreement` `frontend/lib/data/audit/auditBundlePdf.ts:144`) | A fingerprint: the agreement's merkle root |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 8 | `salt` | `uint256` | Whoever rebuilds the signed commitment from events alone: the buyer's resolution (`orderToCommitment` `sdk/src/commitments.ts:300`, called by `orderToCommitment` `sdk/src/agent/proposer.ts:168`) and a forum's evidence file (`extractContract` `frontend/lib/data/audit/contractExtract.ts:113`) | A random 256-bit number (`generateSalt` `sdk/src/commitments.ts:338`), no party's data |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderCommitted` | 9 | `commitDeadline` | `uint256` | The same readers (`orderToCommitment` `sdk/src/commitments.ts:300`, `extractContract` `frontend/lib/data/audit/contractExtract.ts:113`) | A time in seconds |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderSeller` | 0 | `orderHash` | `bytes32 indexed` | A reader listing the orders a wallet sold, the seller itself among them (`getOrderCommittedBySeller` `frontend/lib/core/indexer.ts:317`) | A fingerprint, repeated from `OrderCommitted` |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderSeller` | 1 | `seller` | `address indexed` | The same reader (`getOrderCommittedBySeller` `frontend/lib/core/indexer.ts:317`) | The wallet's address, repeated from `OrderCommitted` so it can be indexed |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderResolved` | 0 | `orderHash` | `bytes32 indexed` | Any reader marks the order resolved (`applyOrderResolved` `sdk/src/state.ts:195`); a forum's timeline (`buildProcessTimeline` `frontend/lib/data/audit/processTimeline.ts:129`) | A fingerprint |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderResolved` | 1 | `processId` | `bytes32 indexed` | Only the order's own parties: a party purges its sealed-channel keys for the process (`useHandoffCleanup` `frontend/lib/data/handoff/useHandoffCleanup.ts:49`) | A fingerprint |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderResolved` | 2 | `sellerPayout` | `uint256` | Any reader of the resolution graph (`applyOrderResolved` `sdk/src/state.ts:195`); a forum's timeline (`buildProcessTimeline` `frontend/lib/data/audit/processTimeline.ts:129`) | The exact amount |
| `FigaroCore`, `FigaroBatchVerifier` | `OrderResolved` | 3 | `buyerPayout` | `uint256` | The same readers (`applyOrderResolved` `sdk/src/state.ts:195`, `buildProcessTimeline` `frontend/lib/data/audit/processTimeline.ts:129`) | The exact amount |
| `FigaroCore`, `FigaroBatchVerifier` | `ProcessResolved` | 0 | `processId` | `bytes32 indexed` | Any reader marks the process resolved (`applyProcessResolved` `sdk/src/state.ts:204`); a party waits on it after a batched resolution (`proveAndSettle` `sdk/src/relay/index.ts:117`) | A fingerprint |
| `FigaroCore`, `FigaroBatchVerifier` | `ProcessResolved` | 1 | `buyer` | `address indexed` | no reader found: decoded (`parseProcessResolvedLogs` `sdk/src/events.ts:103`) and never read. It answers a stranger's question: which processes did this wallet close as buyer? A filter on the indexed topic finds them without reading any order (`ProcessResolved` `src/core/kernel/FigaroCore.sol:290`) | The wallet's address, repeated from `OrderCommitted` |
| `FigaroCore`, `FigaroBatchVerifier` | `ProcessResolved` | 2 | `orderCount` | `uint256` | no reader found: decoded (`parseProcessResolvedLogs` `sdk/src/events.ts:103`) and never read. It answers a stranger's question: how many orders did this one call pay? A reader checks it against the `OrderResolved` events it holds (`ProcessResolved` `src/core/kernel/FigaroCore.sol:290`, `ProcessResolved` `src/core/verifier/FigaroBatchVerifier.sol:770`) | A count |
| `FigaroCore`, `FigaroBatchVerifier` | `EIP712DomainChanged` | — | — | — | no reader found: OpenZeppelin's `EIP712` declares the event and nothing in `src/` emits it. It answers the question ERC-5267 asks: did the signing domain change? The domain is fixed at construction, so the answer is never (`constructor` `src/core/kernel/FigaroCore.sol:100`) | No field |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 0 | `orderHash` | `bytes32 indexed` | Any reader groups attestations by order (`filterByOrder` `sdk/src/derive/attestation.ts:37`) | A fingerprint |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 1 | `processId` | `bytes32 indexed` | Any reader: attestations by process (`filterByProcess` `sdk/src/derive/attestation.ts:27`); the data explorer attributes a process to its process design when the counter has not (`attributeProcessDesigns`, `sdk/src/derive/attribution.ts`) | A fingerprint |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 2 | `attester` | `address indexed` | The data explorer counts distinct attesters per clause (`attesters` `frontend/lib/data/explorer.ts:366`); a forum's evidence file names the attester (`extractProcessLogs` `frontend/lib/data/audit/processLogsExtract.ts:87`) | The wallet's address |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 3 | `clauseId` | `bytes32` | Any reader groups attestations by clause (`extractOverlays` `sdk/src/derive/overlay.ts:104`); a forum's evidence file (`extractProcessLogs` `frontend/lib/data/audit/processLogsExtract.ts:87`) | A fingerprint: the clause key |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 4 | `stage` | `uint8` | Any reader decodes the content by the stage's shape (`extractOverlays` `sdk/src/derive/overlay.ts:104`); a forum's evidence file (`extractProcessLogs` `frontend/lib/data/audit/processLogsExtract.ts:87`) | A small number |
| `AttestationCoordinator`, `FigaroBatchVerifier` | `Attestation` | 5 | `contentRef` | `bytes32` | Any reader fetches the content by it (`fetchWitnessContent` `frontend/lib/data/graphCorpus.ts:399`) and checks the bytes against it (`anchorAttestationContent` `sdk/src/anchored.ts:192`) | A fingerprint: `keccak256` of the content; a private set's content carries its blinding value, a public set's carries none |
| `FigaroBatchVerifier` | `BatchOperations` | 0 | `batchId` | `uint64 indexed` | A relay rebuilding the batch path's state from the chain pairs the log with its `BatchSettled` (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`); the SDK's reader of the uses a batch left uncounted pairs it with the `BatchAccrualSkipped` of the same transaction and batch id (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:393`) | A counter |
| `FigaroBatchVerifier` | `BatchOperations` | 1 | `blockTimestamp` | `uint64` | The same relay replays the batch at that clock (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`) | A time in seconds |
| `FigaroBatchVerifier` | `BatchOperations` | 2 | `usagePeriod` | `uint8` | The SDK's reader of the uses a batch left uncounted returns it as the period its claims were applied under (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:393`) | A period number |
| `FigaroBatchVerifier` | `BatchOperations` | 3 | `provenanceLeaf` | `bytes32` | The same SDK reader returns it beside the period (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:393`) | A fixed key, the same for every batch |
| `FigaroBatchVerifier` | `BatchOperations` | 4 | `operations` | `bytes` | The same relay decodes and replays them (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`); the same SDK reader reads each usage claim whole from them (`usageClaimsOfOperationStream` `sdk/src/operationStream.ts:113`, called at `usageClaimsOfOperationStream` `sdk/src/rpgf/index.ts:433`) | Every commitment field, signature and fingerprint of the batch; no clause content (`sdk/tests/abiParity.test.ts`, "data: the chain holds a fingerprint") |
| `FigaroBatchVerifier` | `BatchSettled` | 0 | `batchId` | `uint64 indexed` | A party waiting on its batched resolution (`proveAndSettle` `sdk/src/relay/index.ts:117`); a rebuilding relay (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`) | A counter |
| `FigaroBatchVerifier` | `BatchSettled` | 1 | `prevStateRoot` | `bytes32 indexed` | A rebuilding relay checks the chain of roots (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`) | A fingerprint: a state root |
| `FigaroBatchVerifier` | `BatchSettled` | 2 | `newStateRoot` | `bytes32 indexed` | The same relay (`rebuild_from_chain` `prover/sequencer/src/rebuild.rs:42`) | A fingerprint: a state root |
| `FigaroBatchVerifier` | `BatchSettled` | 3 | `positionCount` | `uint256` | no reader found. It answers a stranger's question: how many net token positions did this batch move, each with at most one transfer? (`BatchSettled` `src/core/verifier/FigaroBatchVerifier.sol:491`) | A count |
| `FigaroBatchVerifier` | `BatchAccrualSkipped` | 0 | `batchId` | `uint64 indexed` | A party finding the uses a batch left uncounted, to send them again, reads the claims and uses from the `BatchOperations` log of the same transaction and batch id, on every call route (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:393`); the Sepolia monitor (`scripts/monitor-sepolia.mjs`) | A counter |
| `FigaroBatchVerifier` | `BatchAccrualSkipped` | 1 | `reason` | `bytes` | The same reader passes it on unread (`fetchSkippedBatchUses` `sdk/src/rpgf/index.ts:393`); the Sepolia monitor reports it (`scripts/monitor-sepolia.mjs`) | The counter's revert data |
| `UsageCounter` | `ProcessAttributed` | 0 | `processId` | `bytes32 indexed` | The SDK's attribution names the process design a process ran (`attributeProcessDesigns` `sdk/src/derive/attribution.ts:68`); the data explorer's graph reads it (`readCounterAttributions` `frontend/lib/data/graphCorpus.ts:299`) | A fingerprint |
| `UsageCounter` | `ProcessAttributed` | 1 | `processDesignHash` | `bytes32 indexed` | The same two readers (`attributeProcessDesigns` `sdk/src/derive/attribution.ts:68`, `readCounterAttributions` `frontend/lib/data/graphCorpus.ts:299`) | A fingerprint: the process design the first order's provenance leaf names |
| `UsageCounter` | `UsageRecorded` | 0 | `processDesignHash` | `bytes32 indexed` | A designer's reward accrual keys each count by process design (`computeUsageAccruals` `sdk/src/rpgf/index.ts:88`) | A fingerprint: a `processDesignHash` |
| `UsageCounter` | `UsageRecorded` | 1 | `period` | `uint8 indexed` | The same accrual (`computeUsageAccruals` `sdk/src/rpgf/index.ts:88`) | A period number |
| `UsageCounter` | `UsageRecorded` | 2 | `processId` | `bytes32 indexed` | The same accrual counts each seller of a process once, and keeps the process in one period (`computeUsageAccruals` `sdk/src/rpgf/index.ts:88`) | A fingerprint |
| `UsageCounter` | `UsageRecorded` | 3 | `seller` | `address` | The same accrual counts each seller of a process once (`computeUsageAccruals` `sdk/src/rpgf/index.ts:88`) | The wallet's address |
| `UsageCounter` | `UsageRecorded` | 4 | `tally` | `uint256` | no reader found: decoded (`fetchUsageRecords` `sdk/src/rpgf/index.ts:231`); the accrual counts it again from the events. It answers a stranger's question: how many (process, seller) pairs has this process design counted in the period, after this count? A designer reads its standing from its latest event alone, and a reader checks its own count against it without replaying the period (`UsageRecorded` `src/rewards/UsageCounter.sol:539`) | A count |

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
as digital value-added, delivered over the sealed channel.

The evidence file a party hands a forum names each part it does not contain,
with the reason given, and fills no gap with content it does not hold.

### A private fingerprint carries a blinding value

A private field is withheld from every public place, and only a fingerprint
of its set is published: the clause's data hash, under the `checkoutHash`,
in the attestation calls and in the usage claims, and a witness's
`contentRef` in the `Attestation` event. The spec is public too. A value with
few possibilities would then be confirmed by hashing each guess with the rest
of the set and comparing. So every set that declares a private field declares
one blinding field, and the fingerprint over the set includes its value: 32
random bytes (the published definition, `sdk/src/clauses/clause-spec.schema.json`,
`blinding`).

- **Who draws it.** The party that fills the set: the buyer at checkout for a
  committed clause, the attesting party for a private witness stage. Its
  tooling draws it once, fresh for each commitment or attestation, through the
  SDK's one entropy source (`withFreshBlinding`, `withClauseBlinding`,
  `prepareAttestationContent`, on `generateSalt`, which refuses to run without
  Web Crypto). In the SDK and the reference frontend no designer, catalog or
  profile value stands in for it. The SDK's fill of a committed set draws
  over every value its input carries, the party's own included
  (`withClauseBlinding`, `withAgreementBlinding`), since a seed carried into a
  second commitment would open a field disclosed from one to guesses in the
  other (§ "One field of a private clause, disclosed alone"); the reference
  checkout draws once per draft into a store of its own and draws over a
  value the fills carry (`withCheckoutBlinding`). The SDK's sign gate
  refuses a spec that names the field in a fills list, a design whose clause
  data carries a value for it, and an agreement that carries the design's
  value. A stranger's tools sign what they choose, and the contracts read no
  content: these hold where the SDK's fill and gate run.
- **Each draft draws its own.** The reference checkout draws once per draft
  and keeps the value while the draft is rebuilt. Each candidate of a
  dispatch race is drafted with values of its own, and the winner's are
  the ones signed. A new attempt after a failed one draws again, since an
  order the failed attempt signed may already be in a seller's hands. After
  a race, the new attempt keeps every value: the race fixed every salt and
  the deadline, so the attempt rebuilds the same orders, and the winner's
  countersignature still matches the raced order. A race reset ("Race
  again", "Try again") empties the store, so the next race's drafts share no
  private leaf with the structs the last race's candidates hold. Kept values
  stand only for the exact orders they were drawn for: they are bound to a
  fingerprint of everything the orders sign apart from the values themselves
  and the race (`signedInputsOf`, `seedsForSignedInputs` in
  `frontend/lib/checkout/checkoutBlinding.ts`), checked where values leave
  the page (`buildWalkParams` in `CheckoutView.tsx`). A changed fill, process
  design, quantity, price or token, by whatever path, empties the store and
  resets the race, so a value is never signed under a seed an earlier attempt
  signed with other values; a retry with nothing changed signs the same
  orders again.
- **A race candidate receives the public form.** A dispatch race or a request
  for quotes asks several candidates, and only one becomes the counterparty.
  So a draft whose agreement holds a private clause goes to each candidate in
  its public form (`candidateForm`, `startRace` in
  `sdk/src/agent/dispatchRace.ts`): the clause is withheld, and its
  fingerprint keeps the `checkoutHash`. The sign gate refuses a clause it
  cannot read, so a candidate checks what it can read
  (`validatePublicFormAgreement` in `sdk/src/projection.ts`) and answers
  unsigned that it is available, at the drafted price or at its own figure
  (`CommitmentPayload.available`). The buyer then sends the draft whole, its
  content and blinding value included, to the cheapest answer alone; that
  candidate passes the full gate and counter-signs. If it declines, or does
  not countersign within the race window in the reference checkout, the next
  answer is asked. A losing candidate never receives the content or the
  blinding value; it holds a fingerprint drawn under a value of its own draft.
  A draft with no private clause goes out whole and is countersigned in one
  step. The reference checkout relays the whole draft over the same channel
  as every payload (`relayCommitmentPayload`), so its confidentiality is that
  channel's.
- **It travels with the content.** It is a field of the set, so it is inside
  the committed `data` the counterparty receives in the commitment payload,
  inside the encoded bytes of a witness, and inside whatever a party discloses
  whole to a forum or sells to a buyer. A party that discloses one field of a
  committed clause hands over that field's own blinding value, derived from
  the set's, and never the set's value (§ "One field of a private clause,
  disclosed alone"). The evidence file a party builds lists each
  private clause's blinding value and the private witness content it holds,
  its own or received from the counterparty, says which, and names as missing
  each piece it does not hold. The evidence file a party pins in public for a
  forum (`RecoursePanel`, `forPublicPin` in
  `frontend/lib/data/audit/auditBundlePdf.ts`) carries each private clause and
  each private witness by its fingerprint only, and names the content as
  kept by its holder. Whoever holds the content reproduces the
  fingerprint from the content alone; a data buyer checks a disclosed leaf
  against the source process's `checkoutHash` as before, and before the sale
  cannot confirm a guess.
- **A public set carries none.** Public content is published, so a random
  value would hide nothing, and public fingerprints stay reproducible by
  anyone from what is published.

Four limits, stated plainly:

1. The party that fills the set draws the value, and both parties sign the
   clause. A careless or hostile filler weakens the other party's privacy in
   that clause: a predictable value lets anyone who can predict it confirm
   guesses again. The SDK's sign gate catches only a zero value, a value
   repeated inside one agreement and a value a design carries; a counterparty
   that distrusts the value refuses to sign.
2. The value proves nothing alone. A party that loses its own private content,
   blinding value included, cannot show what it signed or attested from the
   fingerprint, and cannot recover the value from it.
3. A private witness's content is never published. Its attester holds it,
   and the counterparty holds a copy only once its page has offered a key on
   the order, by asking for one or by sending its own filings. The
   reference frontend keeps it in the attester's browser storage
   (`localStorage`, `keepPrivateWitnessContent` in
   `frontend/lib/core/witnessContent.ts`), under the wallet that
   attested and the chain it attested on (point 4). The one submitter every
   filing goes through, the rail's attestations and the ceremony panels'
   evidence alike, writes it before the attestation is sent and refuses to
   send where the browser will not keep it (`submitAttestation` in
   `frontend/lib/core/useAttestationCoordinatorActions.ts`). It keeps the bytes only, one entry per attestation, and every reader
   decodes the values, blinding value included, from the bytes it has checked
   against the content reference. A party that clears its browser's storage
   loses it: the content is its own to keep, and its export (point 4) and the
   evidence file are how it carries it out. A filing that was kept and never landed stays on the
   device until the site's storage is cleared, and the copy holds the content
   and its blinding value; no page shows it, since no `Attestation` event
   names its place. The submitter removes the copy only where no transaction
   hash ever existed, when the simulation refuses the call or the wallet
   rejects it, since then the content was never referenced on the chain; a
   transaction that was sent and reverted, or whose outcome is unknown, keeps
   it, since the party may need it. A software agent keeps the `values` and `content` that
   `prepareAttestationContent` returns. The `figaro-content-handoff` clause
   declares its stage-1 set private (`clauses/figaro-content-handoff.json`),
   so the artifact's hash is published only inside a blinded fingerprint:
   one artifact delivered under two orders gives two fingerprints, and an
   outsider who guesses the artifact cannot confirm the guess. The sender
   draws the blinding value before the send and
   seals it in the encrypted delivery beside the artifact
   (`prepareCompletionEvidence` in `frontend/lib/data/handoff/contentDelivery.ts`),
   so the receiver rebuilds the content, recomputes the anchor and shows its
   verdict (`completionEvidenceAnchor`) once an `Attestation` by the sender
   holds that order, clause, stage and reference. The receiver then keeps the
   rebuilt content as a copy received from the sender
   (`keepVerifiedCompletionEvidence`), so its audit page and evidence file
   read it. A delivery under a stranger's clause whose stage-1 set is public
   carries no blinding value.

   The counterparty receives the private filings of an order by its own
   request, with both parties' order pages open
   (`frontend/lib/data/handoff/privateFilings.ts`, `PrivateFilingsPanel` on
   `/orders/view`). Its page counts a counterparty's filing as private once
   the clause's spec is read and declares the set private, never while the
   spec is unread. Its page offers its temporary public key, wallet-signed,
   and that key lives only in the requesting tab's session storage. The
   attester's page, with a key the counterparty offered present (by its
   request, or with its own send), seals every copy it kept for
   that order to that key and sends it on one click; nothing is sent
   unprompted. The receiver keeps an entry only when the entry names this
   order, its bytes hash to its content reference, and an `Attestation` by
   the sender holds that order, clause, stage and reference on either path;
   it reads again until the event appears. A kept copy is one entry of the
   same store as the attester's own copies, marked `received`; it never
   overwrites a copy the browser kept when filing, and it is never sent on.
   The order page, the comparison of filings, the audit page and the
   evidence file read it, and the evidence file says that the copy was
   received from the attester. One delivery carries at most 64 filings and
   128 KiB of content. The receiver refuses a sealed message longer than
   any delivery within that bound makes before it decrypts or parses it
   (`PRIVATE_FILINGS_MAX_BLOB_CHARS`), so the bound holds whatever size the
   transport lets through; a payload within that length but over the bound
   is refused once unsealed. A browser that duplicates a tab copies its
   session storage, the temporary key included: the duplicate's page shows
   the request as sent earlier and lets the party send it again, with the
   same key. What remains: a counterparty that never asks holds
   nothing, and a copy reaches only a tab that still holds the key it
   offered; the attester's evidence file is then the one route of that
   content to a forum.
4. The kept copy belongs to a wallet on a chain, not to the browser profile.
   Each entry is stored under the chain and the wallet that kept it (its
   own filing) or received it (a counterparty's copy), and every reader in
   the reference frontend reads only the entries of the wallet connected, on
   the chain the page shows (`WitnessHolder`, `useWitnessHolder`). With no
   wallet connected, no page reads a copy and the submitter keeps none, so
   it sends no private filing. The copy has no expiry: an open process has
   no timeout, and the content is evidence for as long as the process stays
   open. On `/orders/view`, where the process carries a private filing, the
   wallet exports its copies to a file of its own, imports such a file back
   into any browser (each entry checked again against its content reference,
   and only into the wallet and chain that exported it), and removes its
   copies from the browser (`KeptPrivateContentPanel`). What the scope does
   not do: the bytes sit in the browser profile's storage as written, so
   anyone who opens that storage directly, outside the pages, reads them. A
   party on a shared device exports its copies and removes them from the
   browser, or attests from a browser profile of its own that no one else
   opens. Two more stores of the reference frontend are kept the same way,
   under the chain and the wallet (`holderPrefix` in
   `frontend/lib/shared/holderStorage.ts`): the raw device captures behind
   a capture's public artifact (`frontend/lib/shared/deviceEvidence.ts`),
   which the export, the import and the removal carry with the copies, and
   the address of each agreement a wallet witnessed
   (`frontend/lib/core/agreementFetch.ts`), whose presence says the wallet
   took part in the order. A second wallet in the same browser reads neither.
   An entry kept under an earlier key that names no wallet is read as no
   one's, and stays in the browser until its storage is cleared.

   A party also keeps a copy of its own order's agreement with its private
   committed clauses. The agreement's public pin withholds each such clause
   and carries only its data hash, so without the copy the party could not
   show its own terms after the tab closes. The copy lives in the same
   browser storage as the witness copies, one entry per withheld clause,
   under the holder's prefix (the chain and the wallet) and a place of its own:
   `committed`, the agreement's `checkoutHash`, the clause key and the data
   hash the pin carries. The signing step every party goes through writes it
   before the wallet signs (`keepCommittedPrivateClauses`, called in
   `frontend/lib/checkout/orderCommitmentFlow.ts`), and it signs nothing
   where the browser refuses the write or no wallet is connected. It has
   two readers, both for that wallet alone (`readHeldAgreement`): the
   evidence file (`frontend/lib/data/audit/auditBundlePdf.ts`) and the
   audit view of the process
   (`frontend/app/(app)/audit/_components/ProcessClauseEvidence.tsx`),
   which shows the party its own terms beside a line that says this wallet
   holds them in this browser
   (`frontend/tests/components/AuditViewKeptPrivateTerms.test.tsx`). Each
   puts a clause back only where the entry hashes to the data hash the
   agreement carries. No public place reads it: a file pinned in public takes the
   agreement in its public form, and a file built for another wallet still
   names the clause as withheld
   (`frontend/tests/lib/privateTermsSurviveReload.test.tsx`). The copy has
   no expiry, and the export, the import and the removal of point 4 take
   these entries with the witness copies.

   The same storage keeps the party's own credential presentation for an
   order, kept when its attach panel makes it, before it leaves with the
   order (`keepOwnPresentations` in `frontend/lib/core/witnessContent.ts`),
   under the place `presentation`, the order's hash for the contract it was
   made for, the clause key and the stage. The tab's copy of a sent order is
   forgotten once the order is committed; this entry is not. The attestation
   rail offers it as the value of that stage's presentation field
   (`heldPresentationPresets`), and the party files it by its own act. The
   export, the import and the removal of point 4 take it too.

What the blinding value does not hide: that a clause, a private stage and a
field set were used; the spec's structure, since the spec is public; who
traded, when, and the clause key and stage of every attestation.

### One field of a private clause, disclosed alone

The holder of a private committed clause can hand a forum or a buyer of data
one field and keep the rest sealed. The format is owned by the published definition,
`sdk/src/clauses/clause-spec.schema.json`, and the reasoning by
`docs/DESIGN_DECISIONS.md` § 33; what follows is what it means for the data.

- **Who holds what.** The holder keeps the clause's whole data, the set's
  blinding value among it, as before. What it hands over for one field is
  that field's value, a blinding value derived for that field alone, the
  list of names the clause's data holds, and the sibling hashes on two paths
  (`discloseClauseField`). The recipient learns no other field's value and
  cannot derive the set's blinding value or a sibling's, provided keccak256
  behaves as a pseudorandom function keyed by the seed (the reasoning is
  `docs/DESIGN_DECISIONS.md` § 33). It does learn the tree's shape: which
  names are present, so how many fields there are and which optional ones
  are absent.
- **What the recipient can rely on.** The data hash commits to the list of
  present names and to every leaf's place, so a disclosure that verifies is
  the one value the entry holds for that name; no party, not even one that
  signed both sides of an order and built the tree by hand, can show two
  values for one name, or a field at a place its name does not hold. A name
  the spec never declares can still sit in such a hand-built tree: a
  recipient that passes the clause's spec to the check refuses it, and
  refuses a value the field's type refuses.
- **Who checks it, against what.** The recipient, against the `checkoutHash`
  the chain holds (`verifyClauseFieldInAgreement`), or against a clause data
  hash it already has, from the withheld public form or an attestation
  (`verifyClauseFieldDisclosure`). No contract takes part.
- **One seed per commitment.** A field's blinding value follows from the
  seed and the name, so a seed used in two orders gives the same value for
  the same field in both, and a value disclosed from one would let anyone
  confirm that field in the other by guessing. The SDK's fill therefore
  always draws a new seed; a tool that reuses one gives that protection up.
- **What stays as it was.** The public form still withholds the whole set.
  A public clause's fingerprint is still reproduced by anyone from its
  published content. A private witness is still disclosed whole, since a
  stage's `contentRef` did not change. An entry a party signed before this
  format carries no `dataHashFormat`, keeps its fingerprint and is disclosed
  whole with its one blinding value.

A field holding an object or an array is disclosed whole.

The voluntary data market around that capacity is Core-native and needs no
contract of its own: data products are catalog items; the disclosure regime for
a process's own data is the composable
`figaro-data-terms` clause (designer-set regime, buyer-committed choice over
their own half); the terms of a specific sale are the `figaro-data-license`
clause (scope, purpose, snapshot-vs-stream, redistribution-as-evidence, and
process-anchored provenance — disclosed leaves verify by merkle proof against
the source process's on-chain checkoutHash); delivery rides the sealed
content-handoff channel. The sustainable product is the evolving stream rather
than a snapshot. Nothing here changes the posture that the protocol itself
holds no user data to sell — the owner holds everything and chooses.

### What a sealed message's signature covers

Content sealed for the counterparty travels in a two-message exchange of
`@figaro-protocol/sdk/handoff`: the party that wants the content offers a
temporary public key (`ECDH_PUBKEY`), and the party that holds it answers
with its own temporary public key and the content sealed to the pair
(`ECDH_WRAPPED_KEY`). The exchange is the reference tooling's, above the
Core: no contract reads it, and another builder may carry sealed content
another way. The carrier proves nothing about who sent a message, so each
message carries its sender's wallet address, its time `ts`, and its sender's
signature.

The signature is over EIP-712 typed data, `HandoffMessage(string kind, string
ceremony, address sender, address recipient, uint64 ts, bytes32 bodyHash)`
(`handoffMessageTypedData` in `sdk/src/handoff/auth.ts`):

- **The domain is the order's own.** The chain, and the contract the order
  lives in: FigaroCore on the direct path, the batch verifier on the batch
  path. It is the domain both parties signed the order's commitment under
  (`buildDomain` in `sdk/src/commitments.ts`), so a signature made for one
  chain or one contract is void on another.
- **`kind`** is the message's type, so a signature on an offer is void on an
  answer with the same body.
- **`ceremony`** is the exchange's correlation id, the wire's `orderId`. The
  reference frontend uses the order hash, or the order hash with a suffix for
  each exchange of one order (`ceremony.ts` in `frontend/lib/data/handoff/`).
- **`sender` and `recipient`** are the two wallets of the order.
- **`ts`** is the sender's time in milliseconds, and serves as its counter.
- **`bodyHash`** is the keccak256 of the body: the public key, or the sealed
  blob.

The receiver checks each message in this order, and skips one that fails
(`verifyHandoffMessage` in `sdk/src/handoff/auth.ts`); a skipped message ends
nothing, and the receiver keeps listening:

1. The ceremony is the one it listens on (`wrong-ceremony`).
2. The claimed sender is the order's counterparty, read from the chain
   (`wrong-sender`).
3. The time is a whole number of milliseconds (`bad-time`), later than the
   last message of its kind the receiver accepted from that sender in that
   ceremony (`not-newer`).
4. The signature recovers to the sender over typed data the receiver rebuilds
   with its own address as recipient and its own reading of the order's chain
   and contract (`bad-signature`). A message signed for another recipient,
   chain, contract, kind, time or body fails here.

So of the messages a carrier delivers, in whatever order, the counterparty's
latest of each kind is the one that stands: an earlier answer shown again
after a correction is refused. The reference frontend keeps the last accepted
time of each kind for the life of a panel's subscription
(`acceptFromCounterparty` in `frontend/lib/data/handoff/useCeremonyChannel.ts`);
a reload starts with none, and the latest delivered message still wins.

What stays outside the signature, each the carrier's or the frontend's:

- Delivery. The reference frontend keeps the last 200 messages for a panel
  that opens later and never delivers one message twice (`replayBuffer`
  in `frontend/lib/data/handoff/xmtpChannel.ts`), so an inbox that sends more
  can keep a counterparty's message from that panel until a reload.
- Which carrier. The set of carriers is open. The reference frontend asks
  each transport registered under a role name whether it serves this wallet
  and this counterparty, and the first that does carries the ceremony
  (`getHandoffChannel` and `registerHandoffTransport` in
  `frontend/lib/data/handoff/channel.ts`). It registers two: the e2e
  harness's in-memory bus, and an XMTP direct message, which serves when the
  wallet can sign and both wallets already have an XMTP inbox. Another
  builder registers its own transport with no change to the code that
  chooses. A transport carries only the signed, wrapped messages of this
  section: it never sees the content.
- The channel that carries nothing. When no registered transport serves the
  pair, the answer is the links-only floor: every send refuses
  (`NoPushChannelError`) and nothing is sent (`createNullChannel` in
  `frontend/lib/data/handoff/nullChannel.ts`). The parties then pass the
  content by a link they copy.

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
   exchange. The signer refuses `personal_sign` always
   (`sdk/src/signer/daemon.ts`), and a typed signature passes its domain
   check, since the policy's `verifyingContracts` name FigaroCore and the
   batch verifier (`sdk/src/signer/policy.ts`). The gate then refuses every
   type it does not name (`evaluateTypedData` in `sdk/src/signer/gate.ts`),
   and `HandoffMessage` is not named. The gate stays as it is. The same
   refusal keeps such an agent from signing a reply key for a sealed order;
   the SDK's agent channels then seal the answer to the agent's own published
   sealing key, which its principal signs once outside the agent (§ "Sealing
   an order to a published key").

### Sealing an order to a published key

The order a party sends for signature holds the whole agreement, the private
sets and their blinding values among it. The SDK seals such a payload to the
recipient's public key before any carrier takes it (`sealToKey` and
`openSealed` in `sdk/src/handoff/ecdh.ts`). The sender draws a fresh temporary
keypair for each message, derives the secret with the same key agreement as
the exchange above under an HKDF label of its own (`figaro:sealed-message:v1`),
so no secret of one is a secret of the other, and encrypts under AES-256-GCM.
Only the temporary public key travels beside the sealed bytes, compressed, in
the one spelling the recipient accepts. Inside them are the format version, the
recipient's address, the recipient's public key as the sender read it, the
thread id the message travels on, the payload, and, when the sender wants a
sealed answer, a reply key with its sender's wallet signature. The recipient
refuses a message that names another address or another key, and one whose
sealed thread id is not the thread id it arrived on (`wrong-thread`). The
format version is 2 (`SEALED_MESSAGE_VERSION`). The plaintext is padded to a power-of-two length of
at least 1 KiB.

On a carrier the order is a `SEALED_COMMITMENT_PAYLOAD` message (`sealOrder`
and `openSealedOrder` in `sdk/src/handoff/sealedOrder.ts`): a thread id of 32
random bytes, the temporary public key and the sealed bytes. `sealOrder` draws
a random thread id unless its caller passes one, so the message itself names
no order. The reference frontend passes one in one case: a sealed answer to an
order that came unsealed, from another builder's sender, travels on that
order's hash (or a quote request's) as its thread id, since the sender of an
unsealed order awaits its answer there; that message names the order its
answer is to. A carrier that
knows which wallets wrote to each other, and when, can still join the message
to an `OrderCommitted` event between the same two wallets soon after. The
answer carries the same thread id. The thread id travels beside the sealed
bytes and is also sealed inside them, so the AES-GCM tag covers it: sealed
bytes moved onto another thread id are refused, and an old answer from the
same sender cannot be put on a new order's thread. A receiver refuses a message
longer than `MAX_SEALED_ORDER_MESSAGE_BYTES` before it parses, decodes or
decrypts it (`parseSealedOrderMessage`), and an opened order longer than
`MAX_COMMITMENT_PAYLOAD_BYTES`; the sender seals no order above that length. It refuses
an opened payload that is not an order (`not-an-order`), and an order that
names it as neither buyer nor seller (`not-a-party`).

Sealing proves nothing about the sender, since anyone can seal to a public
key. The recipient reads the sender from the commitment's signatures inside
the opened order. The reply key carries a signature of its own, because those
signatures do not cover it. It is EIP-712 `HandoffMessage` typed data
(`sealedReplyKeyTypedData` in `sdk/src/handoff/auth.ts`) under the domain of
the deployment the recipient reads the order on (`HandoffDeployment`), of kind
`SEALED_REPLY_KEY`. Its ceremony is the order hash, its
recipient is the wallet asked to answer, and its body is the reply key. The
recipient answers to a reply key only when that signature recovers to the
order's other party, as the commitment names it (`verifySealedReplyKey`).
`sealAnswer` refuses to seal an answer to any other key. The signed time `ts`
is not compared with anything: a reply key signed once stays good for that
order, that recipient and that deployment, so a carrier that delivers the
same sealed order again draws a second answer sealed to the same key. So whoever holds a
copy of a signed order, for one another builder's tool sent unsealed, can seal
it again but draws no answer: it cannot sign for the order's party. The sender
seals only to a published key its recipient's wallet signed, as the next
paragraphs state. A carrier still learns who wrote
to whom, when, and the size: at most 1 KiB, or else to within a factor of
two. It never learns the terms.

A member publishes its sealing key in its profile, as `handoffSealingKey`:
`{ scheme: "figaro:sealed-message:v1", publicKeyHex, signature }`, with the
key compressed, in unprefixed lowercase hex (`MemberSealingKey` in
`sdk/src/memberProfile.ts`). A key under that scheme in any other spelling, or
a signature that is not 65 bytes of 0x hex, fails the whole profile:
`parseMemberProfileDocument` throws, and `tryParseMemberProfileDocument`
returns null for the profile. The parser never rewrites a key, and leaves out
a key under a scheme it does not know.

The signature binds the key to the wallet. It is the wallet's EIP-712
signature over one `HandoffMessage` (`sealingKeyTypedData` in
`sdk/src/handoff/auth.ts`, the type of the reply key): `kind` is
`SEALING_KEY`, `ceremony` is the scheme, `sender` and `recipient` are both the
member, `ts` is 0, and `bodyHash` is the keccak-256 hash of the public key's
hex. Its domain is `{ name: "Figaro sealing key", version: "1", chainId }`
and names no contract, since one key serves orders on both paths.
`signedSealingKey` asks the wallet for it and checks that it recovers to the
member before it returns the field. `verifyPublishedSealingKey`, and
`profileSealingKey` over a profile, check it for a member and a chain: a key
whose signature does not recover to that member is `unbound`, a refusal of its
own, never a key. The check is made inside the SDK at the one place a key is
accepted for sealing: `prepareForCarrier`, and the agent channels'
`prepareOffer` and `answerOffer`. So a lying endpoint, a poisoned event cache
or a reader that serves another profile cannot have an order sealed to a key
the recipient did not sign, whatever the caller's reader does.

What the signature leaves open. It is ECDSA, recovered with no call to the
chain, so a wallet with code and no key of its own (a contract account) has no
key a sender accepts, and is sent nothing; the Core's `commit` needs an ECDSA
signature from each party anyway. A binding never expires and is never
revoked: a profile the member published before names a key the member once
signed, and a reader served that older profile seals to that older key. Only
reading the members registry's latest `MemberRegistered` or
`MemberProfileUpdated` event for the wallet, which only the wallet emits, and
checking an `ipfs://` profile's bytes against its CID, finds the latest key.
The reference frontend does both and reads no `https://` profile
(`createUriFetcher` in `frontend/lib/registries/uriFetcher.ts`).

A recipient with no public key cannot be sealed to, and is sent nothing:
`prepareForCarrier` throws `NoSealingKeyError` before any carrier holds the
order, and the recipient must publish its key first. A recipient whose key its
wallet did not sign is sent nothing either: `UnboundSealingKeyError`, a
subclass of `NoSealingKeyError` whose `reason` is `unsigned` or
`bad-signature`. No option sends an order
unsealed. An order carries its private sets and their blinding values, and
whether a field is private is its clause spec's `disposition`, never an act at
send time; so the whole order waits for the key. A recipient with a key is
always sealed to.

The SDK's agent channels carry the offer this way (`prepareOffer` and
`answerOffer` in `sdk/src/agent/sealedOffer.ts`, used by `HttpChannel`,
`A2aChannel`, `BitchatChannel` and their responders). Each side is handed a
`MemberProfileReader`, `(member) => profile | null`, and reads the other
party's key through it with `profileSealingKey`, which checks the wallet's
signature over the key for that party and the chain. The reader is the
caller's, and the signature check does not rest on it. It finds the latest
profile through the members registry's event for the wallet and checks the
bytes against the content address, as above. It
returns null only when the member publishes no profile, and throws when the
read reaches no answer, so a failed read is never taken for a profile with no
key. The SDK fetches no profile inside a channel, `https://` or otherwise. The
buyer's side runs in this order:

1. It reads the seller's sealing key. With none, it throws
   `NoSealingKeyError` before the carrier holds anything, whatever option the
   caller passes; with a key the seller's wallet did not sign, it throws
   `UnboundSealingKeyError`. A reader that throws stops the offer, with nothing sent, and
   so does a missing reader.
2. With a key, it draws a fresh reply keypair, and its wallet signs the reply
   key for this order and this seller (`signReplyKey`, over
   `sealedReplyKeyTypedData`). It draws a random thread id and seals the
   offer with the thread id and the reply key inside.
3. When it cannot sign, its answer comes sealed to its own published sealing
   key, which it opens with the private half it holds (`openingKeyHex`). It
   refuses to send a sealed offer when it holds neither key, since it could
   open no answer.
4. It opens the answer with the reply key or with its own key. It refuses an
   answer whose sealed thread id is not the one it arrived on
   (`wrong-thread`), an answer on another thread id than the offer's, one
   whose order names another seller, and any answer that is not sealed. Since the thread id is sealed inside, a carrier cannot put an old
   answer from the same seller on the new thread id. The caller still checks
   that the answer is the offer it sent (`verifyRaceReply`).

The seller's side runs in this order:

1. It refuses a message longer than `MAX_SEALED_ORDER_MESSAGE_BYTES` before
   it decodes or parses it. It opens a sealed offer with its own sealing key,
   and refuses one whose commitment names another wallet as its seller.
2. It picks where the answer goes before it runs its handler, so it signs
   nothing it could not deliver. The first of these that exists wins: the
   reply key the order's buyer signed; the buyer's own published sealing key,
   read through its own `MemberProfileReader` and taken only when the buyer's
   wallet signed it, on the chain the seller's `sealing` option names. This holds for an offer that
   came unsealed from another builder's sender too. No offer draws an
   unsealed answer, whatever option the caller passes.
3. With none of these, its result is `no-answer-key`, its handler does not
   run, and the HTTP responder answers `412`. So a party that seals a copy of
   a signed order again, with or without a reply key of its own, draws an
   answer sealed to the buyer, or no answer. A party that sends a copy
   unsealed draws an answer sealed to the buyer, or no answer.
4. Whoever holds a copy of the offer can deliver it again, and the seller's
   handler runs each time. The carrier learns its decision from the status:
   signed, declined, rejected or no key to answer to.
5. A rejection's reason stays with the seller, whether the offer came sealed
   or not: the carrier is told only "offer rejected", and the handler's own
   text never leaves the seller.

The carrier of an exchange sees two sealed messages, their thread id and
temporary keys, and what its own delivery needs: the endpoint's URL, or the
two Bitchat peer IDs. It sees neither party's address, the order hash nor any
term.

An agent behind the SDK's policy signer can open an order sealed to its own
key, which it holds in its own process, and check a reply key's signature and
answer to it: none of these asks its wallet to sign. It cannot sign a reply
key, since its gate refuses the `HandoffMessage` typed data (limit 4 above).
It asks for a sealed answer by publishing a sealing key in its own profile,
which it anchors with `updateProfile`, a transaction its owner's policy can
allow. The gate refuses to sign the key itself, for the same reason, and the
refusal stays: a binding never expires, so the principal signs it once with
the wallet's key held outside the agent (`signedSealingKey` over that holder's
`signTypedData`), and the agent publishes the signed field. A wallet client with no such gate may sign the reply key, and then
needs no published key to be answered sealed.

Whoever later takes a sealing key's private half reads every message sealed
to it that a carrier kept. The temporary keys of the exchange above are thrown
away; a sealing key is kept, so the longer one key serves, the more one loss
exposes. `openSealed` takes the private key as raw hex, held in the opener's
memory, so a sealing key is best a key of its own: the code does not refuse a
wallet's signing key, whose loss would also lose the wallet.

### The reference frontend's sealing

The reference frontend makes sealing keys on the members' Agents page
(`/members/edit/agents`, `components/members/MemberSealingKeyPanel.tsx`). It
draws a key of its own, never the wallet's, and keeps the private half in the
browser's kept-content store (`frontend/lib/core/witnessContent.ts`), for each
wallet and chain. The store keeps a set of keys, every one the wallet made or
imported, with one marked current (`keepSealingKey`, `heldSealingKeys`).
Making a key adds one to the set and marks it current; nothing is
overwritten, so a key made before still opens what was sealed to it. The page
publishes the current key's public half as `handoffSealingKey` through a
profile save, the member's own act, after one wallet prompt: the signature
over the key, the chain id and the wallet's address, which moves no tokens and
which the page explains beside the button. It compares the published key with the
current key and with the whole set, and says which holds: none kept or
published, kept and unpublished, the current key published, an older kept key
published while a newer one is current, a published key this browser does not
keep, with or without other keys kept here, and a published key the wallet
did not sign, which no party seals to. While the signature check runs it says
so, and states nothing else. It says that a cleared storage
with no export leaves the orders sealed to the kept keys unopened by anyone.

To make old orders unopenable, the member removes their key: the Agents page
removes one kept key at a time (`forgetSealingKey`), after a warning that the
orders sealed to it then open nowhere that lacks it, in this browser or any
other; when the profile publishes that key, the warning says so, since parties
go on sealing to it. The kept-content panel
(`components/runtime/KeptPrivateContentPanel.tsx`) exports every kept key with
the kept private terms, and which key is current, one chain per file
(`figaro-kept-witness-content/2`), so the file opens everything those keys
open. An import adds the file's keys that the browser lacks beside those it
keeps, and never refuses for a conflict. It marks none current and leaves the
current mark as it stood, since a file proves nothing of who made it: the
Agents page lists each kept key, and the member marks one current by its own
act. A file in the earlier format (`figaro-kept-witness-content/1`) carries
no key, and its other entries are read. When the browser keeps a key and
refuses to mark it current, the page says the key is kept and not current, and
publishes nothing. The panel's removal of everything it keeps removes every
key, after a warning that names them.

The same panel also exports the file encrypted (`lib/data/holdingsFile.ts`,
format `figaro-holdings/2`), so the holder can carry it through storage it does
not trust. The key is derived by HKDF-SHA256 from the wallet's signature over a
message used for nothing else, which names its purpose, the site's origin, the
chain and the wallet; the export is encrypted under it with AES-256-GCM. The
wallet is asked to sign twice, and a wallet whose two signatures differ is
refused, since it could not open the file again: it keeps the plaintext export.
An import opens an encrypted file with a key derived the same way, refuses a
file named for another wallet or chain before it decrypts, and then checks each
entry as it checks a plaintext file. No service holds the file, the key or the
signature. A page that obtains the same signature obtains the key, which is why
the message names the origin.

Under its count, the panel shows what the browser says of the storage that
holds these entries (`StorageStandingLine`, `readStorageStanding` and
`askStoragePersistence` in `lib/shared/storage.ts`). With at least one entry
kept, it asks the browser to keep the storage when it runs short of space
(`persist()`), then shows the browser's answer and the usage and quota it
reports (`estimate()`). Where the browser offers no such call, the line says so
and shows no value. The answer covers this browser only; the export is the copy
that leaves it.

A stranger's tool checks such a copy with `checkHoldings`
(`sdk/src/derive/holdings.ts`), against the public data it read: each report's
bytes against its `contentRef` and against an `Attestation` at its order, clause
and stage; each committed private clause against its data hash and against the
public form of its agreement, anchored to its `checkoutHash`; each raw capture
against the hash it names. An item that fails is listed with its reason and
never kept, and a copy made for another wallet or chain is refused whole.

A profile save whose chain update did not confirm leaves the key kept and
unpublished, and the page offers to publish it again; so does a wallet that
refuses to sign the key, and nothing is saved. With no profile loaded
for the wallet, no update is sent, and the page says so. A save whose update
confirmed and whose later step failed, the unpin of the files the new profile
replaces (`ProfileUpdatedStepFailedError` in
`frontend/lib/registries/useUpdateMemberProfile.ts`), leaves the key published,
and the page says what failed.

The current key also serves as the wallet's reply key over the coordination
channel: an order the wallet sends there is answered sealed to its own
published key when this browser keeps that key, current or older, or else to
the current key's public half, signed as a reply key through the one
`HandoffMessage` signer (`frontend/lib/data/handoff/useCeremonyChannel.ts`).
An offer to a seller's agent endpoint carries a reply key the SDK draws for
that offer alone (`prepareOffer`), signed through the same signer, unless the
buyer's profile publishes a key this browser keeps, whose private half then
opens the answer (`signsReplyKey`). The frontend signs every reply key under
FigaroCore's domain, whatever the order's path (`sealingDeployment`): a
`CommitmentPayload` carries no path, a draft carries no signature to read one
from, and the receiver checks the reply key under one deployment before it
opens the order (`openSealedOrder`), as a stranger's responder holding one
deployment does. An order that arrives sealed is opened with each kept key in
turn, since the sealed format names the recipient's key only inside the seal. Every send site seals
to the recipient's key, read through the checked profile read
(`frontend/lib/data/handoff/sealedOrders.ts`): the share panel
(`components/runtime/CommitmentSharePanel.tsx`), the unsent row of `/orders`,
checkout's order flow, the dispatch race over the relay and over an agent's
endpoint, and `/sign`'s answers. A read in flight shows a loading line. A
failed read, a read with no chain client included, sends nothing and offers a
second read; it is never taken for a profile with no key. A recipient that
publishes no key is named and sent nothing: the page says in one sentence that
it must publish its sealing key first, offers a second read, and offers no way
to send the order unsealed. A recipient whose published key its wallet did
not sign is sent nothing either, and the page says the key is not signed by
its wallet. `/sign` opens a sealed order with the kept keys,
opens a linked order again when the wallet or the chain changes, and says
when this browser keeps no key that opens it. A sealed order that reached
the wallet over its channel and was not opened is listed on `/sign` with the
reason: no kept key opens it, it was refused, the page names no FigaroCore
contract for the chain, the page knows no chain, or the opening failed; none
is dropped in silence. A sealed order the wallet itself sent is not listed:
the XMTP channel skips the messages of the wallet's own inbox, and the mock
channel hands over only the messages addressed to the wallet. So the sender
keeps its own copy of what it sent: after a send from the share panel, the
unsent row of `/orders`, checkout's order flow or `/sign`'s countersignature,
the tab keeps the signed payload in session storage, per wallet and chain
(`keepSentOrder`, `frontend/lib/checkout/signedUnsentOrders.ts`). Nothing in
it leaves the browser. `/orders` shows it as awaiting acceptance while its
signatures say it awaits the counterparty and its order is not on the chain,
and forgets it once the order is committed, once the counterparty's signed
answer reaches the inbox, or on Dismiss. The copy does not survive the tab:
another tab, another browser or a closed tab shows no row. An answer goes
to the reply key the buyer signed, else to the buyer's published key. With
neither, the answer is held and never sent unsealed, whatever form the order
came in, and the page says the buyer must publish its sealing key first. An
answer to an order that came unsealed travels on a random thread id, never the
order hash, so a carrier cannot link it to the order's later public event. The
page states the destination before anything is signed. On the buyer's side,
the race over the relay reads only a sealed answer.

An inbound sealed message carries no sender of its own: anyone can seal to a
public key. The frontend reads the counterparty from the opened order, and
checks the order's signatures as it checks an unsealed order's. An unsigned
race draft proves no sender: the sender is read only from a commitment's
signatures, and a draft has none.

One browser storage holds every wallet's kept keys, each under its own chain
and wallet, as it holds their kept private terms. No page shows one wallet's
keys to another wallet, but any wallet session in the same browser profile,
and anyone who can read that storage, reads them all. A shared browser
profile is a shared key store.

---

## Why the public side is public

The protocol's enforcement model (THEORY.md) requires economic pressure to
replace trust. Economic pressure requires **visibility**: agents must see
what work is available, where demand exists, which sellers are reliable,
and how processes interconnect.

Making these graphs public enables:

1. **Autonomous coordination** — AI agents and human members discover
   work through graph queries, not platform-mediated matching.
2. **Heat maps and demand prediction** — the geohash cells parties publish in
   attestation content, reached from each `Attestation` event's `contentRef`,
   reveal demand patterns without exposing individual transaction details; a
   cell committed only in an agreement body reaches only those who hold the body.
3. **Routing optimization** — Delivery agents optimize paths from the pickup
   and drop-off cells published in attestation content or disclosed to them by
   a party.
4. **Reputation derivation** — resolution history is computed from the Core's
   events alone (`OrderCommitted`, `OrderResolved`, `ProcessResolved`); on-time
   rates and disclosure compliance also need the attestation content each
   party published.
5. **Cross-institution interoperability** — every assembly consumes the same
   graphs for its own coordination logic, whatever it is for; the kinds are
   unbounded and no one of them is the reference case.

This is the "economic pheromones" model: coordination signals left by
participants that other agents learn from, without centralized orchestration.

---

## The design instrument — three forward-looking stress tests

The 600M's design constraints are not aesthetic preferences; they are DERIVED, and
this is the instrument they are derived with. The 600M exists to incentivize the permissionless creation of
the protocol-layer **public graphs** — the coordination commons agents and humans
(same level) learn from for free. Platforms' moat is privately holding
who-moves-what-where, reputation, and demand; make that a public good and the moat
dissolves. The Core is fixed and neutral — **it's what we and others put in the
protocol layer that makes the difference.** Every mechanism proposal is checked
against three forward-looking stress tests:

1. **Operate on a public flow-map** — the mechanism must work where no private
   flow-map exists, because it builds the public one.
2. **Operate post-apocalyptic** — no institutions: nothing in the path may require a
   committee, a registry authority, or a standing organization.
3. **Operate off-planet** — no Earth committee, no KYC oracle: identity-free,
   self-contained, no trusted third party.

These tests are the WORKING instrument, not decoration: they are what declined the
per-count charge routed to the DAO (inserts an institution into the identity-free
mechanical path — fails tests 2 and 3; see `DESIGN_DECISIONS.md` §17, "Recording costs
gas and nothing else"), and they are why the whole reward path is permissionless,
identity-free, and adjudication-free end to end. A future proposal that passes
benchmark reasoning but fails one of the three is wrong here.

## Why the flow-map gets built — the geo/coordination incentive under a uniform reward

This section is load-bearing: it explains why the geo/coordination clauses exist and
get written, when the reward is **no more for them than for any other term.**
The reward is UNIFORM (contract surface: `src/rewards/`): only a
process design earns, and its tally is its **real usage alone** — one count for each seller of each resolved process naming it — with
**no tag, no category, no weight multiplier.** A clause earns nothing from the designers'
reserve. Neutrality is achieved by the **stake, not by weighting.**

**The must-haves see value, not place.** Every Figaro order carries **topology**
(the chain — who comes before whom), a leaf the agreement format itself
carries (`Agreement.follows`, never a clause), and its
commitment says who pays whom, in what token, how much; a clause whose spec
marks priced lines (`block.checkout.pricedLines`, `sdk/src/clauses/clause-spec.schema.json`), where a
designer composes one, adds only the lines the payment buys, and nothing holds
their sum equal to the payment. The chain emits one part of the trade's economic skeleton
itself: each order's buyer, seller, token, payment and running total, in the
sequence the orders were committed (`OrderCommitted`), and each order's payouts
at resolution (`OrderResolved`). The sequence says which commit came before
which, and never that one order follows another. `FigaroCore` fixes no order
among sibling orders, and the reference checkout lets sibling sellers accept
in any order (`readFollowedOrders`, `frontend/lib/checkout/orderCommitmentFlow.ts`).
The other part, the edges of who follows whom, sits in each order's agreement
body, whose address no event carries (`frontend/lib/core/agreementFetch.ts`,
header). A reader names an edge between two orders only from an agreement it
holds whose leaves hash to that order's `checkoutHash`: `processEdges`
(`sdk/src/derive/queries.ts`) anchors each held agreement with
`anchorAgreement` (`sdk/src/anchored.ts`) and leaves every other order's edges
unknown (`docs/DESIGN_DECISIONS.md` § 32). A commit's position in the
sequence never stands in for an edge. A reader outside the trade holds no
agreement, so `/data/explore` names no edge between orders. A process may be
linked to a registered process design: by a `ProcessAttributed` of the design,
which the counter emits after proving the link, or else by a provenance
attestation of the order's buyer or its seller. Two attestations of one process
that name two designs leave it unattributed. The page then shows that design's own
edges between its entries, labeled as the design's, and matches no entry to
an order. The sign gate (`validateCommitmentAgreement`, `sdk/src/projection.ts`)
holds two things about them at each party's signature, from the agreement and
the design alone: an order names as many orders as its design entry follows
(`designIssues`), and a commitment that opens a process (`processId` zero)
names none (`topologyIssues`). Which orders they are needs the chain, since no
design carries an order hash, so it is the reader's to check. Together the two
give who paid whom, in what denomination, for how much, who the parties in the
value-added process are, and how value accumulates. That skeleton is complete
on its own.

**The counter-signer is the first reader of the edges, and checks them before
it signs.** The check sits with the party that reads the chain, never in the
pure sign gate: `followedOrderIssues` (`sdk/src/projection.ts`) takes the
counter-signer's own reads, and for the design entry the order instantiates
holds each edge, in the entry's order, to an order that the chain holds
(`OrderCommitted`, on either path), in the process the commitment joins, whose
agreement names the same assembly and the registered agreement of the entry
the design entry follows at that place. The agreement of a followed order is
content the counter-signer verifies, never a claim it trusts: the party that
built the edges relays each one's public form beside the order
(`CommitmentPayload.followed`; `publicForm` withholds a private clause and
keeps the merkle root), and the counter-signer takes it only when its root
equals the `checkoutHash` the chain holds for that order; a followed order
whose agreement it cannot read is refused. In the reference frontend the seller
runs it at accept (`acceptOrder` and `readFollowedOrders`,
`frontend/lib/checkout/orderCommitmentFlow.ts`), once the orders before its own
are committed, and `/sign` shows the same verdict. A race candidate
countersigns a draft before those orders exist, so the check does not run
there, and the buyer, which built the edges from its own walk, does not run
it.

The check knows a design entry only by the registered agreement it binds: an
order's provenance names an `agreementHash`, never an entry, so the entries an
order may instantiate are those that bind its agreement
(`candidates` `sdk/src/projection.ts:1129`), and a followed order sits at the place an entry
names when its agreement is the one that entry binds
(`parentEntry` `sdk/src/projection.ts:1151`). Two parentless entries that bind the same
agreement are therefore one entry to the check: an order that should follow
the first passes when it follows an order of the second, and the counter-signer
cannot tell which of the two the followed order fills. A designer who wants
each parentless entry told apart gives each its own registered agreement.

**What it cannot see is *where*.** The must-haves show *that* value was added and
*by whom* — never the **physical or virtual flow** of the work: where a pickup
happened, where a hand-off occurred, which zones a service covers, how goods and
signals actually moved. That flow-map is not derivable from payment and topology;
it must be *attested* by clauses that carry it — geolocation, proximity, hand-off.
It is the graph that geolocation and hand-off attestations would draw (§ "The
public side, and the rule that decides it" sets their grain), and nothing forces
it into existence.

**So the flow-map is built the same way everything is: by being used.** The protocol
gives no premium to the clauses that draw the map. It rewards every process design by the
same uniform rule, keyed to real usage. A process design whose buyers need to know where
value moved composes a geo/coordination clause, and it earns exactly when real, staked
sellers run it — the demand for the flow-map is the demand of the process designs that
need it, and the reward follows that demand rather than a hardcoded category judgment.
The map gets drawn because the commerce that needs it draws it. Whoever develops the
clause itself is funded, when it is, by the DAO's judgment (`docs/DAO.md`).

**Neutrality comes from the stake, not from the weight.** What keeps the uniform
reward honest is the two-sided **live ETH stake**, not a per-category multiplier.
A use counts only when its seller holds a live `MembersRegistry` stake that has stood the
seasoning time (`UsageCounter` reads `MembersRegistry.liveSince`, else `SellerNotStaked` or
`SellerNotSeasoned`) and its process design's registration has stood that time too; a
designer is rewarded only while it is itself a live member (`RpgfMinter.claim` reads
`MembersRegistry.registered` on the claimant, else `NotLiveMember`) and while the process
design's registration stake is un-withdrawn (`RpgfMinter._isDesigner` requires
`standing(..).depositWithdrawn == false`); withdraw and you forfeit future rewards.
The ETH stake is a **value loop**: every process pays its gas in the base chain's own
currency, the stake rises and falls with demand for that chain, and it stays
reclaimable by the wallet that placed it. That is why every registry stakes in ETH: **florin is the Schelling-point
REWARD, ETH is the ALIGNMENT.** Procedural neutrality (the same uniform rule for every
designer, no committee, no category) and Sybil-resistance now live in the *same*
mechanism — the stake — rather than being traded off against a non-flat weighting.

**What the stake does and does not do — state it this way, never stronger.** The stake
ALIGNS the honest majority; it does not DETER a determined Sybil, and the mechanism is
not "non-farmable". Appreciation accrues to anyone who stakes, a free-rider included.
What bounds farming, and what does not: every count's seller holds a LIVE, SEASONED
member stake, but one seller may be counted in many processes, so a stake prices an
identity, never a count. Each seller of a process counts once and a process is
attributed to one process design, so a registered key multiplies nothing. The withdrawal
cooldown makes each stake serve at most P/T identities per period. Every count costs its
submitter gas that is never returned, and the automatic EIP-1559 base-fee burn is the one
non-recoverable per-trade cost, scaling with fabricated volume and accruing to every
base-currency holder. A period's release is a fixed fraction of the reserve left and
reads no amount of use, so fabricated counts take a share of a release and never enlarge
it (`DESIGN_DECISIONS.md` § 48). No formula tells real use from fabricated use; the answer
to farming is that every count is public.

The rent-dissipation bound published as §7 of `/papers/substrate-broadening-rpgf` was
derived for the cube-root score with a floor of distinct sellers, which the counter no
longer has; it is not restated here for the tally. The florin has no protocol-set price, so the bound is stated per unit of
attacker capital, never as a profit threshold.
`RELEASE_READINESS.md` Task 3 carries the parameter values.

**The objective is a public, verifiable god's-eye view.** Aggregated over time,
these attestations form a heat-map of physical/virtual flows — demand clusters,
routes, service areas — every datum emitted by event, content-addressed,
its integrity independently verifiable. No operator owns it. What keeps each
attestation accurate is what a false one costs its signer, before resolution and
after it (§ "Truth boundaries", below).

**The payoff is the point.** Today the map of who-moves-what-where is the private
asset on which platform companies build their value capture: they sit between
participants because they alone hold the coordination data. When that same data is
a public good — open, verifiable, permissionlessly extended, and incentivized into
existence by the protocol's own token — the informational moat dissolves. The
platforms are not attacked; the basis of their capture simply stops being scarce.
That is what levels the field.

---

## Truth boundaries — what a row is worth

A label names the kind of guarantee, and never where a result was read.
`ReadScope` (`sdk/src/derive/scope.ts`) names that: the chain, the endpoint, the
block range, the contracts whose logs were read, and the endpoints' agreement on
that range where a second endpoint was read. `Unread` names each part a result
lacks, with its reason. `walletLedger` (`sdk/src/derive/ledger.ts`) carries both:
for one wallet, per token and per side, what it locked, paid, received, had
refunded and still has locked, read from the bonds the Core pulls and the
payouts each `OrderResolved` carries. An observed payout that differs from the
Core's arithmetic is listed, never corrected, and an order of a resolved process
whose `OrderResolved` was not read is listed as unread. Amounts in different
tokens are never summed. `projectFinancialStatements`
(`sdk/src/derive/statements.ts`) folds the same orders into a balance sheet and
an income statement per token, for one process, one seller or one wallet, with
the cash-flow log beside them; a reader passes only the orders it read. In the
browser, `crossCheckEmitters` (`frontend/lib/data/endpointCrossCheck.ts`) runs
the SDK's endpoint check over both order emitters for one pinned range, and
`compareWithSecondEndpoint` runs it against a second chain RPC the visitor names
on `/endpoints`. On `/data/explore` the line under the corpus names the range
this browser read (`coreReadScope`, `frontend/lib/core/indexer.ts`), the
comparison with that second endpoint, and, for a wallet, its ledger and its
statements with the orders they did not read; where the range is not known, the
page shows no figure.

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
read from a composed venue's own events — a swap pool, the multisender, a forum —
true per that contract's rules and outside the Core's guarantees. The venues' swap legs
beside the commits are the value flowing between denominations, read from the venue's
own events: a commit transaction's receipt carries the ERC-20 transfers of each party
that funded its bond through the coordinator (`readFundingLegs`,
`@figaro-protocol/sdk/derive`), and the value-flow graph draws each as an edge between
two denominations.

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
backed by the member stake and the wallet's resolution history. After resolution, which no one can reverse, an attestation or a signed clause
stays in the public data: its worth to whoever buys or analyses it, the evidence a forum
or court reads, and the signer's resolution history. The SDK carries the two tails once
(`TRUTH_BOUNDARY_GLOSS` in `sdk/src/derive/truth.ts`). What none of this reaches is
parties acting together, covered below.

A third party that relies on the corpus — a lender, an insurer, a court — reads the
boundary with the row. The chain enforced the bonds and the payment; every claim
about the world entered as a party's declaration or attestation, and parties acting together can
emit perfectly formed books for a trade whose service was never rendered. The data
proves what the Core enforced, never the world, and whoever builds a decision on
the books carries that boundary into the decision.

A surface that renders this data should keep the boundaries visibly apart rather
than blending them, so nobody mistakes a declaration for a guarantee. `/data/explore`
is the built example: one layer at a time, each with its boundary named, and the
layers themselves a census of what the corpus actually contains — never a menu the
frontend knows in advance.

The corpus links an order to the registered agreement and the process design it
instantiated through the counter's `ProcessAttributed`, where the process has one, or else
through one attestation: a party of the order, its buyer or its
seller, attests the agreement format's reserved provenance leaf (`docs-site/site/protocol/clauses.mdx`
§ "How a process design composes from registered agreements") while the process is open. That link is the
attesting party's declaration. The `Attestation`
event carries the clause key, the stage and the content reference; the
coordinator proves the leaf from the clause data hash and never ties the content
reference to it (`AttestationCoordinator._verifyInclusion`), so on the direct
path only the SDK's `provenanceLeafAttestation` (`sdk/src/agreement.ts`) makes
the content reference equal to the leaf's fingerprint. A reader checks the
declaration: the content reference decodes to an `agreementHash` and an
`processDesignHash` (`decodeProvenanceContent` `sdk/src/agreement.ts:172`) or equals the `provenanceContentRef`
of a registered pair it loaded (`attributeProcessDesigns` `sdk/src/derive/attribution.ts:68`, at `provenanceContentRef` `sdk/src/derive/attribution.ts:74`
and `provenanceContentRef` `sdk/src/derive/attribution.ts:95`, which `frontend/lib/data/graphCorpus.ts` calls); the
agreement's membership in the process design is a merkle proof against the process
design's root; and a reader who holds the agreement body that hashes to the order's
`checkoutHash` reads the same pair in its provenance leaf. A `ProcessAttributed` event for
that process shows that `UsageCounter` proved the first order's leaf under its
`checkoutHash`. A process without the attestation is counted
as unattributed.
