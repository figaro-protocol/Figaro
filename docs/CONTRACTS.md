# Smart Contracts — the inventory

Every contract in `src/`. Solidity 0.8.39, Foundry. The directory is the layer
map, one directory per layer — **Core** `src/core/{kernel,attestation,verifier}/`
(FigaroCore and its commitment types, the attestation coordinator, the batch verifier);
**registries** `src/registries/` (two contracts side by side: the list of keys, `KeyRegistry`, which holds clauses, agreements and process designs, and `MembersRegistry`);
**designer rewards** `src/rewards/` (the usage counter, the minter and the florin);
**composability** `src/composability/` (the swap coordinator) — plus `src/mocks/` and `src/echidna/`. The test tree and the sections
below mirror it; if they diverge, the filesystem is right.

**This file is the canonical inventory. A contract not listed here does not
exist in this repo.** Every contract is a permissionless primitive; none
belongs to an interface. Verification coverage per contract is derived in
`VERIFICATION_MAP.md`; commands, environment variables, and deploy scripts are
in `LOCAL_DEV.md`; the mechanism's derivation is in `THEORY.md`.

## The contract-edge graph

Every arrow is an immutable pointer fixed at construction (a read, unless
marked); parenthesized nodes are external canonical contracts, not this
repo's. Two structural facts: `FigaroCore` is the center and points at nothing,
and the two registries carry no edges among themselves — parallel anchors,
never nested.

```
AttestationCoordinator ──▶ FigaroCore ◀── WitnessSwapAndCommitCoordinator ──▶ (Permit2)
                               ▲                                          └──▶ (Uniswap router)
                               │
                          UsageCounter ──▶ MembersRegistry (liveSince)
                            ▲   ▲     └──▶ KeyRegistry (process design kind: registeredAt, stake)
                 hands uses │   │ reads accrual
                            │   │
          FigaroBatchVerifier   RpgfMinter ──▶ KeyRegistry (process design kind), MembersRegistry
              │                     │              (designer of record)
              ▼                     ▼
       (SP1 verifier)                  FlorinToken
                                       (registered minter at genesis, 600M cap)
```

- `FigaroCore` — no outbound edges: it reads no contract above it.
- `UsageCounter.applyBatchAccrual` is the verifier's one write edge and the
  counter's one privileged caller; everything else on the graph is a read.
- `FlorinToken` — no outbound edges: minters point at it, registered by the
  deployer at genesis before `renounceDeployerMint` closes the registry.
- Assembly→agreement, agreement→clause and seller→assembly relationships are
  off-chain (the pinned assembly and agreement documents, profile bindings) —
  deliberately absent from this graph. Process designs use agreements,
  agreements use clauses, and the list of keys knows nothing of what uses an
  entry. The rewards read the list under the process design kind only
  (`src/rewards/ProcessDesignKind.sol`), never a clause's or an agreement's entry.

## `src/core/` — the Core

The four contracts every trade runs on (`LEXICON.md` **Core**): `FigaroCore`,
`CommitmentTypes`, `AttestationCoordinator` and `FigaroBatchVerifier`. One
interface file sits beside them, `ISP1Verifier.sol`. An interface file is a
function signature and holds no code: it names what a Core contract calls on
an address outside the Core. All five files are in the audit's scope (`AUDITOR_HANDOVER.md` § "Scope").

### `src/core/kernel/` — `FigaroCore` and `CommitmentTypes`

**`src/core/kernel/FigaroCore.sol`** — Holds each bond on the direct path and resolves
a process when its buyer calls it.
- Two state-changing entry points: `commit(Commitment c, bytes buyerSig,
  bytes sellerSig)` and `resolveProcess(bytes32 processId, Commitment[]
  commitments)`.
- Two mappings: `processes` (`ProcessState{rootBuyer, token,
  runningTotal, activeOrderCount}`) and `orderStatus` (`uint8`: 0 unknown,
  1 committed, 2 resolved).
- `commit` verifies both EIP-712 signatures over `c`, then pulls `2 × payment`
  from the buyer and `2 × runningTotal` from the seller. A root
  order (`c.processId == 0`) opens a process; any other order extends one and
  must carry `c.buyer == process.rootBuyer` and `runningTotal`
  equal to the live accumulator plus `payment` (`RunningTotalMismatch`).
- `resolveProcess` requires `msg.sender == rootBuyer` (`NotProcessBuyer`) and
  the complete active-order list (`IncompleteOrderList`), then pays every order
  at once: seller `2 × runningTotal + payment`, buyer `payment`.
  Every deposited token leaves; `FigaroCore` never holds a withdrawable balance.
- Decentralized and permissionless: no admin, no pause, no upgrade, no timeout, no third entry point.
  `ReentrancyGuard` on both functions.

**`src/core/kernel/CommitmentTypes.sol`** — The `Commitment` struct and its EIP-712
hashing: `{processId, buyer, seller, token, payment, runningTotal,
checkoutHash, salt, commitDeadline}`. `salt` makes repeat orders hash distinctly;
`commitDeadline` bounds the window in which an unconsummated pair of signatures can
be committed (`DeadlineExpired`) — a signature cannot be revoked, so it ages
out; nothing expires after commit. `DESIGN_DECISIONS.md` §12 owns the
reasoning. It also holds the agreement format's one leaf, `clauseLeaf(key, dataHash)` = `keccak256(keccak256(key ‖ dataHash))`, which `AttestationCoordinator` and `UsageCounter` open every inclusion proof against; a process design's tree has its own leaf shape, with a domain, which no contract builds.

### `src/core/attestation/` — `AttestationCoordinator`

`AttestationCoordinator` has the coordinator shape (§ Coordinators).

**`src/core/attestation/AttestationCoordinator.sol`** — Zero-storage
attestation, merkle-only, bound to the signed `checkoutHash`. Two modes, and
a party attests for itself:
- `attestAsSeller(Commitment target, bytes32 clauseId, uint8 stage, bytes32
  clauseDataHash, bytes32[] proof, bytes32 contentRef)` — caller must equal
  `target.seller`: a seller attests about a clause of its own order.
- `attestAsBuyer(Commitment target, bytes32 clauseId, uint8 stage, bytes32
  clauseDataHash, bytes32[] proof, bytes32 contentRef)` — caller must equal
  `target.buyer`.

The call carries fingerprints, never preimages: `clauseDataHash =
keccak256(clauseData)`, `contentRef = keccak256(content)`; a private clause's
plaintext never touches the chain. For every call the coordinator verifies an
OpenZeppelin-style merkle inclusion proof of `leaf =
keccak256(keccak256(clauseId || clauseDataHash))` (double-hashed for leaf/node
domain separation) against `target.checkoutHash`, then emits
`Attestation(orderHash, processId, attester, clauseId, stage, contentRef)`.
`_requireKnownCommitment` checks the caller-supplied commitment against a
committed `orderHash` via `core.orderStatus`. It validates no content shape;
a clause not committed at signing cannot be attested (`InvalidInclusionProof`),
and a never-seen clause is attestable with zero per-clause on-chain code.

### `src/core/verifier/` — `FigaroBatchVerifier` and `ISP1Verifier`

The proof-based path that resolves batches of processes beside the direct
`FigaroCore` path. `SCALING_STRATEGY.md` owns the design; this is the surface.

**`src/core/verifier/FigaroBatchVerifier.sol`** — One external function,
`settleBatch(proof, publicValues, positions, events, usage, operations)`:
- refuses public values of any length but `PUBLIC_VALUES_LENGTH` (288 bytes,
  nine words) with `PublicValuesLengthMismatch`, before the proof is read;
- verifies an SP1 proof of a batch of `FigaroCore` operations (commits, resolutions,
  attestations, each proved by inclusion as the coordinator proves it, with
  no clause, spec or content read) against the immutable `programVKey`;
- checks state-root continuity and chain binding, and hash-verifies the
  calldata (positions, attestations, usage, and the operation
  stream) byte-for-byte against the Rust mirror's `compute_*_hash`; the
  operation stream (`prover/lib/src/operation_stream.rs`) is every commit and
  resolve the batch applied, whole, and every usage claim, bound to public
  value 8 (`OperationsHashMismatch`), so a batch cannot land without
  publishing, in its own transaction, what rebuilds the state behind its root;
- before any token moves, asks the buyer's account code about every resolve
  the stream carries in the wallet-code form (`0x04`, bytes the buyer's own code validates — the
  batched equivalent of a `resolveProcess` call made by code the buyer's
  wallet installed while it held its key): it derives the
  `ResolveProcess(processId, runningTotal)` digest under its own domain
  from the process and the listed payments, refuses a buyer with no code
  (`BuyerHasNoCode`), and calls `isValidSignature` (ERC-1271) with the bytes,
  reverting the whole batch on any answer word but the magic value's
  (`WalletCodeAuthorizationRefused`), since the proven root already holds the
  resolve and the entry cannot be dropped alone;
- asks the attesting party's account code about every attestation the stream
  carries in the wallet-code form (`0x05`), in the same walk: it derives the
  target's ids and the role's `AttestSeller` / `AttestBuyer` digest under its
  own domain, refuses a party with no code (`AttesterHasNoCode`), emits the
  coordinator's `Attestation` on the magic value, and reverts the whole batch
  on any other answer (`WalletCodeAttestationRefused`), so a batch that lands
  carries the `Attestation` of every `0x05` entry its stream publishes;
- reads no registry, as the coordinator reads none, so a new clause never
  touches the prover or this contract;
- reconciles net token positions (pulls net deposits, pushes net payouts;
  `FeeOnTransferDetected` guard), re-emits proven `Attestation` events (same
  topic as the coordinator's — indexers filter by address), emits the Core's own
  `OrderCommitted` / `OrderSeller` / `OrderResolved` /
  `ProcessResolved` for every commit and resolution the operation stream
  carries (ids derived under its own EIP-712 domain, `FigaroCore` v3 at its
  address, the one the batch's signatures were made under), logs the stream
  itself with the clock, usage period and provenance leaf its replay needs
  (`BatchOperations`, so the state behind any root is rebuilt from this
  contract's logs, however the call reached it), hands the batch's uses to
  `UsageCounter.applyBatchAccrual` (a refusal there is caught and logged as
  `BatchAccrualSkipped`, so the reward never unwinds the trade; a call starved
  of gas, left with less than a thirty-second of the gas it was given, reverts
  the whole batch with `AccrualStarvedOfGas`, which is sent again:
  `_applyAccrual` `src/core/verifier/FigaroBatchVerifier.sol:508`), and
  advances the state root.
- Immutable `verifier` / `verifierHash` / `programVKey` / `usageCounter`; no admin, no upgrade path — a program change is a fresh
  deploy. Not a florin minter. The constructor binds one routed SP1 verifier
  contract, never a gateway: it probes `VERIFIER_HASH()` and refuses a contract
  without one (`VerifierNotPinned`), so no route owner stands between a proven
  batch and its resolution. It also refuses a usage counter whose immutable
  `batchVerifier` is not this contract (`UsageCounterNotBoundToThis`), so a
  pair that would count no use cannot be deployed. The state root starts at `genesisRoot()`, the
  empty state's — zero, the state tree's root over no entries — computed by the contract and never
  supplied.

The two paths share no state: a batch-resolved process never acquires `FigaroCore`
status (`core.orderStatus` stays 0 for it), so every reader folds both
streams. The uses are the one thing that crosses: the guest proves each
claim — the order RESOLVED in the batch path's state and, for a process's first
order, the provenance leaf naming the process design committed in its
agreement — and gives one use per (process, seller), each naming the order's
seller and, for a use proved through the first order, the process design
(zero otherwise); a seventh public value (`usageAccrualHash`) commits the
period, the provenance leaf key and the uses (the count prefixed; each use
packed `processDesignHash(32) ‖ processId(32) ‖ seller(20)`, a span of
`41 + 84n` bytes for n uses), and `settleBatch` re-derives that hash from
calldata before handing the uses over. The counter's interface the verifier
declares is `IUsageCounter.BatchUse{bytes32 processDesignHash, bytes32
processId, address seller}` and `applyBatchAccrual(uint8, bytes32,
BatchUse[])`. The counter counts the uses into the same tally a direct call
feeds; what the proof cannot see — the open period, the attribution already
stored, the process design's and each seller's live and seasoned stakes, a
process already a use in an earlier period, a seller of a process already
counted — is checked there. A batch that credits no usage passes an empty array; that call is a
no-op, which lets trade keep resolving after the reward's last period closes.

**`src/core/verifier/ISP1Verifier.sol`** — the Succinct SP1 verifier ABI,
`verifyProof(programVKey, publicValues, proof)`, and `ISP1VerifierWithHash`, the
routed verifier's `VERIFIER_HASH()` the batch verifier pins at construction.

## `src/registries/` — the two registries

Two contracts: the list of keys (`KeyRegistry`) and the members registry
(`MembersRegistry`), side by side; neither references the other. Registering
publishes; it never qualifies — the Core gates nothing on registry state.
`MembersRegistry` is described after the designer rewards, below.

**`src/registries/KeyRegistry.sol`** — One list of content-addressed keys, in
one deployment, under one stake and one rule for every kind. This project's
tools list clauses, registered agreements and process designs in it; the
deployment record names it `keyRegistry`. The contract reads no other
(`test/registries/KeyRegistryTest.t.sol`, `test/registries/HalmosKeyRegistry.t.sol`).
- **An entry is found by its kind and its key together.** The kind is any 32
  bytes but zero: an open namespace. The contract holds no list of kinds and
  gives no kind a rule of its own. A key taken under one kind stays free under
  every other, so the same 32 bytes are two entries under two kinds, with two
  stakes and two withdrawals. The zero kind is refused (`ZeroKind`), as the
  zero key is: zero is what a caller sends when it set no kind, and an entry
  under it is found by no reader that names one.
- The kinds this project's tools use, each the hash of a plain string, are
  exported once by the SDK (`sdk/src/abis.ts`): `CLAUSE_KIND =
  keccak256("figaro:clause")`, `AGREEMENT_KIND = keccak256("figaro:agreement")`,
  `PROCESS_DESIGN_KIND = keccak256("figaro:process-design")`. Another builder
  may list under kinds of its own.
- What a key hashes is the kind's format, and a reader checks it, never the
  registry, which takes a kind, a key and a URI and reads none of them:
  - a clause: `clauseKey = keccak256` of the canonical bytes of the spec
    without its top-level `block` (the SDK's `computeClauseKey(spec)`). The key
    is the clause's identity and its content hash at once; `block` is
    presentation and stays outside it, and the spec's `clauseId` and `version`
    are words inside the document that nothing on chain reads. A reader parses
    the document at `contentURI`, drops `block`, canonicalizes and checks the
    hash (`anchorClauseSpec`). Two specs that carry one name are two clauses.
  - a registered agreement: `agreementHash` is the merkle root over one leaf
    per composed clause, `keccak256(keccak256(clauseKey ‖ keccak256(fills)))`
    (the SDK's `agreementHashOf(doc)`), value-free and with no topology
    (`ProcessDesignAgreement.follows`, `sdk/src/process.ts`); the editorial
    fields are excluded, a mismatch on recomputing is absence, and the key is
    never the runtime `checkoutHash`.
  - a process design: `processDesignHash` is a merkle root over the process
    design's agreements, built with the design tree's own leaf convention
    (`leaf = keccak256(keccak256(processLeafDomain ‖ key ‖ keccak256(bytes)))`,
    `processLeafDomain = keccak256("figaro-process-design-leaf")`, sorted-pair
    hashing; the agreement format's leaf has no domain, so the two trees never
    share a shape): one leaf per agreement `i`, keyed by its `agreementHash`,
    whose bytes are the canonical JSON `{"agreement":i,"clauses":{…},"follows":[…]}`;
    and one process clauses leaf, keyed by `keccak256("figaro-process-clauses")`, whose
    bytes are the canonical JSON of the design-scoped clauses, present only when
    any are composed. The agreements are ordered, so one registered agreement
    may sit in two positions; membership is a merkle proof, never a lookup.
    Editorial prose is excluded; identical compositions collapse to one
    binding. The human-readable slug is derived off-chain
    (`deriveProcessDesignSlug`).
- `register(bytes32 kind, bytes32 key, string contentURI)` — anyone, `payable`,
  requires exactly `registrationDeposit` (`WrongDeposit(provided, required)`;
  an overpayment reverts too, since there is no sweep); refuses the zero kind
  (`ZeroKind`), the zero key (`ZeroKey`), an empty URI (`EmptyContentURI`) and
  a (kind, key) already registered, by anyone, whether its stake is live or
  withdrawn (`AlreadyRegistered(kind, key)`); emits `Registered(kind, key,
  registeredBy, contentURI)` with the kind, the key and the registrant indexed.
  No key but zero is reserved.
- `withdrawDeposit(bytes32 kind, bytes32 key)` — the registrant only
  (`NotRegisteredBy`), once (`AlreadyWithdrawn`), no time lock; refuses an
  entry never registered (`NotRegistered(kind, key)`); flags the binding, then
  refunds the stake (`TransferFailed` if the refund is refused) and emits
  `DepositWithdrawn(kind, key, registeredBy, amount)`. The binding stays: what
  was committed under the key keeps resolving, and readers stop surfacing it
  for new compositions. No stake moves from one entry to another; a changed
  content is a new key under a new stake.
- State: `bindings: kind → key → Binding{registeredBy, registeredAt,
  depositWithdrawn, contentURI}`; `registeredAt == 0` is never registered.
  No admin, no pause, no upgrade, no transfer, no removal, no edge to any
  other contract. The contract validates no content; `CLAUSES.md` owns the
  validation model. Two functions change state: `register` and
  `withdrawDeposit`. Two read an entry: `bindings(kind, key)`, whole, and
  `standing(kind, key)`, its registrant, time and withdrawn flag without the
  content address, read from one storage slot whatever that address's length.
- Readers on chain: `UsageCounter` reads `standing(PROCESS_DESIGN_KIND, key)`
  — `registeredBy`, `registeredAt` and `depositWithdrawn` — at each count (a
  process design counts only while its stake is live and once it has been
  registered for the counter's seasoning time), and `RpgfMinter` reads
  `registeredBy` and `depositWithdrawn` under the same kind at each claim. The
  kind is one constant both state (`src/rewards/ProcessDesignKind.sol`;
  `UsageCounter.processDesignKind()` publishes it for the relay's pre-filter).
  So a key listed only under the clause or the agreement kind is, to the
  rewards, an unlisted key, and its registrant earns nothing from it: a clause
  or a registered agreement earns nothing from the designers' reserve, and its
  stake is its listing price. The list itself holds no rule about the time.
  Neither reads the content address, so the length a registrant lists does
  not change the gas of a count or a claim, and on the batch path cannot
  starve a batch's count (`RpgfIntegrationTest`
  `test_theContentAddressLengthDoesNotChangeTheGasOfACountOrAClaim`).
- Deployment: every full deploy script deploys it once, with one stake
  (`DeployBase._deployRegistries`); one of the thirteen fingerprinted addresses.
- The withdraw gate (commits == resolves) is advisory and off the chain: a
  registrant should not withdraw while processes that use the key are open,
  and the SDK derives that count from the events and the committed
  agreements a reader holds. The reference frontend reads only the agreements
  the connected wallet took part in, since an agreement's address is that
  wallet's own and no contract carries it: an open process it took no part in
  is named as unverified and does not count. It offers no reclaim while the
  count is above zero or cannot be read.
  `withdrawDeposit` checks none of it, because no contract carries the count:
  `FigaroCore` calls no registry and stores no composition.
- What the one list changed from the three registries it replaced, for a
  reader of an older deployment:
  - one contract and one address in place of three, and every call carries
    the kind: `register(kind, key, contentURI)`, `withdrawDeposit(kind, key)`,
    `bindings(kind, key)`;
  - one event name, `Registered(kind, key, registeredBy, contentURI)`, in
    place of `ClauseRegistered`, `AgreementRegistered` and
    `ProcessRegistered`; `DepositWithdrawn` carries the kind too;
  - one set of errors: `ZeroKind`, `ZeroKey`, `AlreadyRegistered(kind, key)`
    and `NotRegistered(kind, key)` in place of each kind's own;
  - clause entries store the registration time and the URI, as the other two
    kinds' did, and read through `bindings(kind, key)` or, without the
    content address, `standing(kind, key)`: the list has no `registered(key)`
    and no `depositOf(key)`;
  - the list reserves no key for any kind.
- Tests: `KeyRegistryTest`, `KeyWithdrawalReentrancyTest`, `HalmosKeyRegistry`
  (cross-kind isolation over every kind), `DeployWiringTest`,
  `RpgfIntegrationTest` (another kind's key is unlisted to the rewards).

The list returns a stake in one call, with no wait; there is nothing to take
but bytes, and a clause's or an agreement's stake is its listing price
(`DESIGN_DECISIONS.md` § 41).

## `src/rewards/` — designer rewards: usage accounting, the florin, the minter

### Usage accounting

**`src/rewards/UsageCounter.sol`** — Counts, on chain, the sellers each process
design served: one count for each seller of each resolved process naming it.
Only process designs are counted: no clause and no registered agreement has a
count here. The Core calls no contract (`FigaroCore.resolveProcess` transfers
tokens and names no counter) and contracts cannot read events, so on the
direct path a use is counted by a separate transaction, sent after the
resolve, that proves the order resolved. The buyer's wallet in this frontend
sends it right after the resolve confirms
(`frontend/lib/semantic/createCapabilityExecutors.ts`, through
`frontend/lib/rewards/useUsageRecorder.ts`), and the SDK's agent sends it with
`recordProcessUsage` (`sdk/src/agent/autonomous.ts`); anyone may send a missed
one. A resolve that no call follows leaves its process uncounted: each seller
stays countable in whichever period is open when a call is sent with its gates
met, unless its process already belongs to an earlier period, and is lost
once the last period has closed (`DESIGN_DECISIONS.md` § 20). On the batch path
the verifier hands the proof's uses to `applyBatchAccrual` in the batch's own
transaction. Nothing is posted, bonded, challenged, or adjudicated afterward.

Constructor `(core, members, processDesigns, batchVerifier, seasoning,
genesis, periodLength)`, every argument fixed at deploy; no setter
exists. `PERIOD_COUNT = 256`, so the period index is one byte.

One permissionless function and one proof-gated writer:
- `recordUse(order, agreementHash, processDesignHash, proof)` — proves the
  order is RESOLVED (`core.orderStatus == 2`, else `UnknownOrder` or
  `OrderNotResolved`). For a process's FIRST order, the one whose signed
  `processId` is zero, the caller passes the registered agreement and the
  process design its provenance leaf names, with the leaf's proof: the
  contract rebuilds the leaf's committed bytes,
  `{"agreementHash":"0x<lowercase>","processDesignHash":"0x<lowercase>"}`, from
  the two keys and proves that one leaf under `order.checkoutHash`
  (`InvalidInclusionProof`); a wrong key derives a leaf that is not in the
  tree. The leaf's key is the public constant `provenanceLeaf =
  keccak256("figaro-agreement-provenance")`, a constant of the agreement
  format registered nowhere. The call then attributes the process, once:
  `processUse[processId].processDesignHash` is written and
  `ProcessAttributed(processId, processDesignHash)` is emitted; a naming of
  another process design reverts `AttributedElsewhere`. A non-zero
  `processDesignHash` on any other order reverts `NotRootOrder`. For any other
  order, or a first order of a process already attributed, the caller passes
  zero and an empty proof, `agreementHash` is not read, and the call counts
  under the stored attribution (`ProcessNotAttributed` before there is one).
  The membership of the agreement in the process design's tree is not proved
  (`DESIGN_DECISIONS.md` § 47). The call then applies the gates below and
  counts the order's seller. A refused gate reverts with its reason, except
  when the same call attributed the process: the attribution stands and the
  call returns. Counting is opt-in and gas-paid by the caller. Any wallet may
  call; the first order's call needs the leaf's siblings, which the parties
  hold, and every later call needs only the public order.
- `applyBatchAccrual(period, claimedProvenanceLeaf, uses)` — callable
  only by `batchVerifier` (immutable). A proof-gated writer, not an admin: the
  caller has no discretion, only uses an immutable vkey committed
  (`DESIGN_DECISIONS.md` §15). Each use is `BatchUse{bytes32
  processDesignHash, bytes32 processId, address seller}` — one seller of a
  resolved batch-path process, one per (process, seller) in the batch, with
  the process design only on the use proved through the process's first order
  and zero otherwise. An empty call returns before `currentPeriod()` is
  consulted, so the reward's end never blocks the batch path. Otherwise the
  open period (`PeriodMismatch`; `AccrualNotOpen` before genesis,
  `AccrualClosed` after the last period) and the proved leaf key against
  `provenanceLeaf` (`ProvenanceLeafMismatch`) are checked for the call; then
  each use attributes its process when it names a process design, and meets
  the gates a direct call meets, and is skipped, never reverted, when it fails
  one, so the batch's resolution stands. A use naming another process design
  than the stored one, or naming none for a process not yet attributed, is
  skipped. A use skipped for a stake or its seasoning may be presented again;
  one skipped as counted, or for an earlier period's process, never counts. A
  use that passes is counted through `_count`, the one counting path the
  direct call takes. The guest emits the uses naming a process design first,
  so an attribution precedes its process's other sellers in one batch.

The gates (`_refusal`), read at the count from live chain state, on both
paths: the process design is registered, its stake not withdrawn and
registered at least `seasoning` seconds ago (`ProcessDesignNotLive`,
`ProcessDesignNotSeasoned`, read from the list of keys' `standing`); the seller
holds a live member stake that began at least `seasoning` seconds ago
(`SellerNotStaked`, `SellerNotSeasoned`, read from
`MembersRegistry.liveSince`); the process does not belong to an earlier
period, and this seller of this process is not already counted
(`AlreadyCounted`). Seasoning compares with `block.timestamp` at the count;
on the batch path that is the block of the batch's transaction
(`DESIGN_DECISIONS.md` § 46).

Per process design per period it keeps ONE tally, route-blind
(`tallyOf(processDesignHash, period)`): the number of (process, seller) pairs
counted under it in the period, one for each seller of each resolved process
that names it. A count lands in the period open when it is submitted.
Uniform: no tag, category, weight, payment or token term. The rule is stated
normatively in `sdk/src/rpgf/formula.json`.
- **One process, one process design:** `processUse(processId)` →
  `(processDesignHash, counted, period)`. The attribution is written once and
  never changes; the first seller counted gives the process its period; later
  sellers of that process each add one count while that period is open, and
  add nothing once a later one is (`DESIGN_DECISIONS.md` § 43).
- **No floor:** every counted seller is one count, from the first
  (`DESIGN_DECISIONS.md` § 16).
- **The same however split:** the same pairs give the same total however they
  are split among process designs.
- **Every count is public:** `UsageRecorded` carries the tally after it.
- **The meter earns nothing:** the provenance leaf is the format's
  attribution plumbing, never a registration (the rule:
  `DESIGNER_REWARDS.md` § "The boundary — the meter earns nothing"); no key is
  credited from it. The agreement format's topology leaf is no clause: its
  96-byte inner preimage opens under no clause key (`docs/CLAUSES.md` §
  "Every clause is a merkle leaf").
- **Periods by arithmetic:** period `p` runs from `genesis + p·periodLength`
  to the next boundary; `currentPeriod()`, `periodEnd(p)` and
  `periodClosed(p)` are arithmetic, and `periodCount()` is 256. A period's
  counts are final once it ends; `totalTallyIn(period)`, the sum of the
  period's tallies, rises by one on every count. The contract knows nothing about budgets or
  who is rewarded.
- **One tally, route-blind** (the rule: `DESIGNER_REWARDS.md` § "The meter is
  uniform"). Both routes count through `_count` into `tallyOf`, the same
  `processUse` attribution and the same `sellerCounted` set, and
  `RpgfMinter` reads `tallyOf` and `totalTallyIn`. Both routes emit
  `ProcessAttributed` once per process and `UsageRecorded(processDesignHash,
  period, processId, seller, tally)` once per counted seller, so an
  indexer folds one stream.
- **Idempotence is global:** a seller of a process counts once ever
  (`sellerCounted(processId, seller)`; a direct call that repeats it reverts
  `AlreadyCounted`, a batch skips it), in whichever period it is first counted
  and whichever route brought it, so a second order of one seller in one
  process adds nothing.
- Decentralized and permissionless: no admin, no pause. The measured gas anchor for
  `recordUse` and its regression ceiling live in
  `test/rewards/UsageCounterTest.t.sol` (`RECORD_USE_GAS`); every
  analysis quotes that one home.

### The florin

**`src/rewards/FlorinToken.sol`** — ERC-20 with EIP-2612 permit. `MAX_SUPPLY` of
one billion, enforced on every mint. A minter registry with
`totalRegisteredCap` (the sum of registered caps may not exceed
`MAX_SUPPLY`); the deployer registers capped minters, then
`renounceDeployerMint` closes the registry and emits `DeployerRenounced`. `mint` makes no external call and
carries no reentrancy guard. No deployer authority after
renounce, no upgrade, no parameter.

**`src/rewards/IFlorinMinter.sol`** — `mint(address, uint256)`, the one function
of `FlorinToken` a registered minter calls; `RpgfMinter` holds the token under
this interface.

Genesis: the deployer deploys `RpgfMinter`, registers it with a 600M cap,
registers itself as a one-shot minter with a 400M cap, mints 70M / 30M / 300M
to the founder, supporters, and DAO wallets, then renounces. `FLORIN_TOKEN.md`
owns the allocation and its reasoning. Nothing is minted on resolution.

### The minter

The 600M reserve, minted to the designers of record of process designs in
proportion to their process designs' counts: each process design claimed once
per closed period, 256 half-year periods, each period with counted use
releasing `1/32` of the florins still in the reserve, and a period with none
releasing nothing. `DESIGNER_REWARDS.md` owns the
schedule's reasoning and the boundary; `DATA_LAYER.md` owns what the stake
does and does not do.

**`src/rewards/RpgfMinter.sol`** — Constructor `(florin, counter, members,
processDesigns, reserve, divisor)`, every argument fixed at deploy; no setter
exists. It refuses a zero reserve (`ZeroReserve`) and a zero divisor
(`ZeroDivisor`); the deploy passes the 600M and 32 on every chain.
- **Finalization.** `finalize(upTo)`, which anyone may call, in chunks, writes
  every period not yet finalized up to `upTo`, in order, each only once closed
  (`PeriodStillAccruing`). It writes `alloc[p] = (reserve − released) /
  divisor` when `totalTallyIn(p)` is not zero, and zero when it is, and
  `total[p]`; adds `alloc[p]` to `released`; and emits
  `PeriodFinalized(periodId, alloc, totalTally, released)`. The release reads
  no amount of use. State: `released`, `finalizedThrough` (a count: periods
  below it are final), `alloc`, `total`, `minted`, `claimed`. Views:
  `reserve`, `divisor`, `periodCount()`, and `allocation(p)`, which returns a
  finalized period's stored figures and walks the same rule, writing nothing,
  for one not yet finalized (`DESIGN_DECISIONS.md` § 48).
- **The release, worked.** With the reserve at 600M and the divisor at 32, the
  first period that counts any use releases 18,750,000 florins, the next
  18,164,062.5, and each later one a thirty-second of what is left. A period
  that counts no use releases nothing, so the next period with use releases
  what it would have. Whether one seller or a million were counted in the
  period changes the shares, never the release. After 256 periods that each
  counted use, about 99.97% of the reserve is released and the rest never is.
  The figures are arithmetic; `test/rewards/RpgfMinterTest.t.sol` holds the rule
  (`test_eachReleaseIsAThirtySecondOfWhatIsLeft`,
  `test_anEmptyPeriodChangesNothing`, `testFuzz_theReleaseNeverDependsOnTheAmountOfUse`,
  `test_aFractionOfTheReserveIsNeverReleased`).
- **The claim.** `claim(periodId, designs)` requires
  `counter.periodClosed(periodId)` (`PeriodStillAccruing`), a non-empty list
  (`NoProcessDesigns`) and a claimant with a live `MembersRegistry` stake
  (`members.registered(msg.sender)`, else `NotLiveMember`), read before any
  process design; it finalizes up to its period, then mints
  `alloc[periodId] · tally / total[periodId]`, where `tally` sums the listed
  process designs not yet claimed in the period. Each process design is
  claimed once per period (`claimed[periodId][design]`), whichever call names
  it: a wallet may pass its process designs in one call or in several, and a
  list that names a claimed one again mints for the others; one whose
  unclaimed entries counted nothing reverts `NothingToClaim`. `claimable`
  quotes what `claim` would mint without a transaction, and quotes a non-member zero.
  Membership ends at the withdrawal request; a wallet that registers again
  may claim again.
- The list must be duplicate-free (`DuplicateProcessDesign`); with distinct
  entries `tally ≤ total` holds structurally.
- `_isDesigner(design, account)` requires the list of keys' `standing` to name
  the claimant as `registeredBy`, its stake not withdrawn, for every entry
  (`NotDesignerOfRecord`). This registration stake and the claimant's member
  stake are the designer side of the two-sided live-stake gate; the seller
  side is `UsageCounter`'s. Because the process design's stake is read here
  as well as when each use counts, withdrawing it forfeits every closed period
  of it not yet claimed: a designer claims before it withdraws its stake
  (`DESIGN_DECISIONS.md` § 41).
- No per-wallet cap. The reserve is enforced twice — `minted[p] <= alloc[p]`
  here (`MintAboveAllocation`, `DESIGN_DECISIONS.md` § 38) and the token's
  600M minter cap, which the deploy registers equal to the minter's reserve.
  The allocations sum to at most the reserve.
- Decentralized and permissionless: no pause, no sweep, no claim expiry; a
  finalized period's arithmetic is stable forever. The minter must exist at
  florin genesis because `registerMinter` precedes `renounceDeployerMint`.

`sdk/src/rpgf/` mirrors the counting and the minter's rule off-chain for display
and verification — recomputing what the chain holds, never posting an answer.
The 300M DAO treasury supports public goods by human decision; there is no match
round and no crowd mechanism.

## The members registry (`src/registries/`) and the swap coordinator (`src/composability/`)

`MembersRegistry` stands beside the list of keys, and neither reads the other (§ "`src/registries/` — the two registries").
`WitnessSwapAndCommitCoordinator` has the coordinator shape (§ Coordinators).

**`src/registries/MembersRegistry.sol`** — Permissionless member
registration under a stake. A member is a wallet that publishes a
profile — buyer, seller, or both; the profile is one document, split
between the identity envelope here and the item list behind `catalogURI`.
- `register(metadataURI)` — sets `liveSince[msg.sender]` to the block time,
  which is also the guard against a second registration, takes the stake,
  emits `MemberRegistered`.
- `updateProfile(metadataURI)` — caller-only replacement, no stake movement,
  emits `MemberProfileUpdated`.
- `requestWithdrawal()` — deletes `liveSince` at once (the member leaves
  view and may re-register), schedules the stake for release, emits
  `MemberWithdrawalRequested` — the signal discovery and erasure readers fold.
- `withdraw()` — refunds the stake once `withdrawalCooldown` has elapsed,
  emits `MemberWithdrawn`.
- State: `liveSince` (public: the block time the present stake began, zero
  when there is none), `pendingDeposit`, `releaseAt`. No active flag, no role
  field, no deactivate. `registered(member)` is `liveSince(member) != 0`.
  `UsageCounter` reads `liveSince` for the seller of each counted order, at
  the count, and counts the seller only once the stake has stood for its
  seasoning time; `RpgfMinter` reads `registered` for the claimant. The
  registry states the time and holds no rule about it.
- The cooldown is what prices an identity: without it one stake serves N
  identities in sequence; with it, sustaining N identities across a period `P`
  costs `stake · N · T / P`, and seasoning makes each new stake wait again
  before it counts. Leaving view and refunding are different moments by
  design.

**`src/composability/WitnessSwapAndCommitCoordinator.sol`** — Lets a
buyer and/or seller fund a bond from a token other than the process's
denomination, in the same transaction as `commit`. One external function,
`swapAndCommit(c, buyerSig, sellerSig, buyerFunding, sellerFunding)`: for each
enabled leg it pulls the party's input token through a Permit2 witness
signature (`permitWitnessTransferFrom`), forwards the swap calldata to the
immutable `router` (Uniswap SwapRouter02 — a venue that pulls by ERC-20
allowance; never the Universal Router), forwards the swapped denomination to
the party's own address, then calls `FigaroCore.commit`.
- `FigaroCore` pulls each bond from the named party and never checks
  `msg.sender`, so the coordinator supplies the party in place and never becomes
  a counterparty; the commitment stays bilaterally signed.
- Bond amounts derive from `c` (`2·payment`, `2·runningTotal`),
  never from calldata; a leg reverts `OutputBelowBond` if the swap yields less.
- The witness binds `{router, inputToken, maxInput, keccak256(swapData),
  commitmentHash, role}` into a `SwapWitness` the party signs
  (`swapWitness(inputToken, maxInput, swapData, commitmentHash, role)`
  recomputes it for off-chain signers; `commitmentHash` is
  `CommitmentTypes.hashStruct(c)`, `role` is `BUYER_ROLE` 0 or `SELLER_ROLE`
  1); substituting any of them fails Permit2's own signature check before a
  token moves, so no relayer can reroute the swap and capture the residual,
  and no caller can spend a leg on another commitment naming the party or in
  the other party's place.
- Immutable `figaroCore` / `permit2` / `router`; `ReentrancyGuard`; no admin,
  no pause. Alternative coordinators with other routers are valid
  compositions.
- Per-party prerequisites: an `approve(FigaroCore, …)` for the denomination
  covering the bonds `FigaroCore` pulls; an `approve(Permit2, …)` for the input
  token, one approval covering together the `maxInput`s of every swap made
  under it, since each swap pulls its own whole `maxInput`; and a per-commit
  Permit2 witness signature.

## Coordinators — the shape of a contract beside `FigaroCore`

Contracts that compose `FigaroCore` without becoming a party to it. Two here
have the shape: `AttestationCoordinator`, one of the Core's four, and
`WitnessSwapAndCommitCoordinator` in `src/composability/`. A new capability beside
`FigaroCore` is a NEW parallel contract composing its state — never an edit to
it, never a tenant inside an existing registry. The copyable shape:

1. **Bind through a minimal, immutable surface.** Declare only the `FigaroCore`
   functions you call and bind at construction: each coordinator declares its
   own local `interface IFigaroCore` naming exactly the surface it uses
   (`commit` in `WitnessSwapAndCommitCoordinator.sol`; `orderStatus` +
   `DOMAIN_SEPARATOR` in `AttestationCoordinator.sol`) and holds it
   `immutable`. The local-minimal interface is the pattern for external
   composers too: a third party composing the deployed `FigaroCore` cannot import
   this repo's files, only its ABI. (`CommitmentTypes` is the shared
   struct/hashing library both import.)
2. **Read `FigaroCore`'s state as the single source of truth; never re-implement
   its logic.** A coordinator may read (`orderStatus`, `DOMAIN_SEPARATOR`),
   call (`commit`), and — when it cannot import a constant from
   `FigaroCore` — mirror one with a comment pinning the source (the 2× bond
   multiplier in `WitnessSwapAndCommitCoordinator`). `FigaroCore` does the
   enforcing: the bond pull, the status transition, the atomic resolution. A
   contract that enforces bonding or resolution itself is re-implementing
   `FigaroCore`, not composing it.
3. **Hold no resolution-time discretion.** A coordinator carries setup or
   evidence legs (a swap before `commit`; a merkle-checked attestation), never a
   lever over a live process's resolution.
4. **The arrow points one way.** `FigaroCore` never knows the coordinator exists
   (its one mention of `AttestationCoordinator`, in the `DOMAIN_SEPARATOR` doc
   comment, is illustrative, not a dependency). Tenant names — Kleros, Uniswap,
   a lender — live at the edge: in the composing contract, in a clause's
   `block.design.composes`, in the UI dispatch. Never in `FigaroCore`, never in
   the SDK's protocol modules.

The test before building anything beside `FigaroCore`: *can this be a parallel
contract that reads `FigaroCore`'s state and lets it enforce?* If the answer
seems to be no, the proposal is adding a mechanism to `FigaroCore` — stop.

The five conditions a composed contract satisfies, what each preserves, and their
provenance: `OPEN_WORLD.md` § "The five conditions a composed contract satisfies".

## Test and mock contracts (`src/mocks/`, `src/echidna/`)

Never deployed to a public network. `LOCAL_DEV.md` owns which the devnet
deploy script wires and under which environment variable.

- `MockERC20.sol` — the devnet denomination; permissionless `mint(to, amount)`.
- `MockERC20FeeOnTransfer.sol` — fee-on-transfer ERC-20, Foundry tests only.
- `MockERC20NoReturn.sol` — `transfer`/`transferFrom`/`approve` return nothing
  (the USDT shape); Foundry tests only.
- `MockERC20Blocklist.sol` — an issuer blocklist on transfer (the USDC shape);
  Foundry tests only.
- `MockERC20Rebasing.sol` — shares scaled by an issuer-moved multiplier (the
  stETH shape); Foundry tests only.
- `MockERC20SixDecimals.sol` — `decimals() == 6`; Foundry tests only.
- `MockPermitToken.sol` — a second devnet ERC-20 (EIP-2612), the swap-funding
  input token.
- `MockWitnessPermit2.sol` — stand-in for Permit2's `permitWitnessTransferFrom`
  with real witness-signature verification (same digest as canonical Permit2;
  deadline and amount enforced).
- `MockTreasuryMultisig.sol` — stand-in for the DAO treasury's Safe
  (propose → threshold approvals → anyone executes; no one acts alone).
- `MockDisperse.sol` — mirrors the canonical public multisender's verified
  interface (`disperseEther`, `disperseToken`, `disperseTokenSimple`, every
  batch atomic).
- `MockSwapVenue.sol` — a swap venue at a settable rate, pulling its input by
  ERC-20 allowance like the production router; its `swap(...)` shape is a test
  stand-in, not the production interface.
- `MockSP1Verifier.sol` — accepts any proof unless `setRejectProofs(true)`, so the batch path runs end to end and a rejected proof is testable
  on a devnet without proving hardware.
- `MockERC1271Wallet.sol` — account code whose `isValidSignature` (ERC-1271)
  answers the magic value for the (digest, bytes) pairs a test approves; etched
  at a buyer's address, it stands in for code the buyer's EOA carries through
  an EIP-7702 delegation installed while it held its key (a commit recovers the
  buyer by ECDSA, so a contract wallet is never a buyer) for
  `FigaroBatchVerifier`'s wallet-code resolve and wallet-code attestation;
  `setBalanceCeiling` makes its answer depend on its own token balance,
  `setValidationGas` makes its validation spend a fixed amount of gas, and
  `setAnswerShape` answers in four bytes, with 64 KiB after the word, or not
  at all (every unit of gas burned). Foundry tests only.
- `MockDelegatingWallet.sol` — account code that DELEGATECALLs every call to an
  implementation and hands back its answer or its revert, as the proxy most
  smart wallets are; etched at a party's address over a `MockERC1271Wallet`
  implementation, it runs the validation one call frame below the account, so
  a validation that runs out of gas leaves the verifier more than the 1/64 a
  call starved in its own frame leaves (`FigaroBatchVerifierTest`'s
  starvation probe through a delegating wallet). Foundry tests only.
- `MockReentrantToken.sol` — a malicious ERC-20 that re-enters on transfer
  and keeps the inner call's whole revert data, with `replay` to send the
  same call outside any transfer as the control; proves the `nonReentrant`
  guards on `commit`, `resolveProcess`, `settleBatch` and `swapAndCommit`
  are what refuse a live attempt. Foundry tests only.
- `src/echidna/EchidnaFuzzer.sol`, `EchidnaFlorinToken.sol`, `EchidnaToken.sol`
  — the Echidna property targets.

## Composed, not owned

A deployment record (`deployments/<chainId>.json`) names the contracts the
deploy deployed and nothing else. A contract someone else deployed, and an
endpoint, is read from the chain or is the party's own choice. Such contracts
are an open set: no field is named for one.

**The swap coordinator's Permit2 and router.** `WitnessSwapAndCommitCoordinator`
holds both as immutables, and a reader asks the coordinator: `permit2()` and
`router()` (the SDK's `readSwapCoordinatorContracts`). The expectations file
(`deployments/<chainId>.expected.json`) states the two values, and
`scripts/check-deployment.mjs` reads them back from the coordinator. Anyone
may deploy another coordinator with another router. The commitment names
none: a party's signed Permit2 transfer binds the one its bond is paid through,
since the coordinator is Permit2's `spender`. The reference frontend builds a
party's leg against the coordinator the party names in its browser, else the
deployment record's (`frontend/lib/composability/swapCoordinatorSetting.ts`).

**The SP1 verifier.** `FigaroBatchVerifier` binds the routed verifier at
construction and refuses a gateway; its expectations file states the gateway
the verifier is read from.

**A contract that splits a payment.** Batch dispersal (one payment, many
recipients, one transaction) is a wallet splitting its own receipts after
resolution. It reads neither the Core nor any registry. The seller names the
contract it trusts, and the reference frontend keeps that address in the
browser (`frontend/lib/composability/payoutRoutingSetting.ts`). Which
interface the contract takes is read from the contract on the chain, by an
open set of readers (`registerPayoutSplitReader`,
`frontend/lib/composability/payoutRouting.ts`), never from a list of
addresses. The public Disperse deployment is one such contract; `MockDisperse.sol` mirrors its
interface; a devnet test deploys it alone (`deployPayoutRoutingStandIn`,
`scripts/devnet-payout-routing.sh`), and the devnet's deploy names none.

**A JSON-RPC endpoint.** The reader chooses its own. The site's build names
the endpoints it reads by (`NEXT_PUBLIC_RPC_URL_BY_CHAIN`), and a visitor may
set its own (`frontend/lib/shared/userEndpoints.ts`).

**The DAO's Safe.** On a public chain the deploy creates it through Safe's
own factory, at the address the expectations file's `treasurySafe` derives;
on the devnet `MockTreasuryMultisig.sol` stands in. The deployment record names it as
`daoTreasury`.

## What the protocol has no contract for

Clause content is validated off the chain against the spec: by a signer's
tool before signing, and by a reader against a disclosed content
(`CLAUSES.md`). Neither path validates content, on the chain or in the proof
program. Both bind hashes: the coordinator takes the `clauseDataHash`, the
inclusion proof and the `contentRef`, and a batched attestation carries
exactly those. There are
no per-clause validator contracts, and a never-seen clause is attestable and
batch-resolvable with zero per-clause code (`CLAUSES.md`). A use for designer
rewards is counted by a call made after its process resolves: on the direct
path a separate transaction to `UsageCounter` (`recordUse`, which refuses an
order the Core has not resolved), on the batch path `applyBatchAccrual`, which
`FigaroBatchVerifier` calls after the batch's resolutions. There is no posted
root, no reward bond, no challenge window, and no reward referee. Clause-tier arbitration
(`figaro-arbitration-<provider>` clauses, `block.design.composes.forumUrl`) is a
different object and is untouched. There is no factory, router, governance,
compliance, vesting, airdrop, or proxy contract; no protocol-level
admin surface; the florin votes on nothing.
