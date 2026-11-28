# Smart Contracts — the inventory

Every contract in `src/`. Solidity 0.8.26, Foundry. The directory is the layer
map, one directory per layer — **Core** `src/core/{kernel,attestation,verifier}/`
(FigaroCore and its commitment types, the attestation coordinator, the batch verifier);
**registries** `src/registries/` (the clause, agreement, assembly and members registries);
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
and the four registries carry no edges among themselves — parallel anchors,
never nested.

```
AttestationCoordinator ──▶ FigaroCore ◀── WitnessSwapAndCommitCoordinator ──▶ (Permit2)
                               ▲                                          └──▶ (Uniswap router)
                               │
                          UsageCounter ──▶ MembersRegistry (liveSince)
                            ▲   ▲     └──▶ ProcessRegistry (registeredAt, stake)
                 hands uses │   │ reads accrual
                            │   │
          FigaroBatchVerifier   RpgfMinter ──▶ ProcessRegistry, MembersRegistry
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
  agreements use clauses, and neither registry knows what uses it. No rewards
  contract reads `ClauseRegistry` or `AgreementRegistry`.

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
- Two mappings: `processes` (`ProcessState{rootBuyer, currency,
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
  `UsageCounter.applyBatchAccrual` (a whole-call revert there is caught and
  logged as `BatchAccrualSkipped`, so the reward never unwinds the trade), and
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

## `src/registries/` — the four registries

Four parallel anchors, each with its own identity scheme, event stream, and
withdrawal behavior; none references another. Registering publishes; it
never qualifies — the Core gates nothing on registry state. All four are here; `MembersRegistry` is described after the designer rewards, below.

**`src/registries/ClauseRegistry.sol`** — Permissionless clause
anchoring under a stake.
- Key: `clauseKey = keccak256` of the canonical bytes of the spec without its
  top-level `block` (the SDK's `computeClauseKey(spec)`). The key is the
  clause's identity and its content hash at once; `block` is presentation and
  stays outside it, and the spec's `clauseId` and `version` are words inside
  the document that nothing on chain reads. `contentURI` is where readers
  fetch the document, and a reader verifies it by parsing it, dropping
  `block`, canonicalizing and checking the hash against `clauseKey`
  (`anchorClauseSpec`). The registry itself takes a key and a URI and reads
  neither. Two specs that carry one name are two clauses.
- `registerClause(clauseKey, contentURI)` — first-write-wins on the key,
  immutable, `payable`, requires exactly `registrationDeposit`
  (`WrongDeposit`); refuses the zero key (`ZeroClauseKey`) and an empty URI
  (`EmptyContentURI`); emits `ClauseRegistered(clauseKey, contentURI,
  registeredBy)`.
- State: `registered[clauseKey]`, never cleared, and
  `depositOf[clauseKey] = {registeredBy, withdrawn}`. No contract of the Core
  and no rewards contract reads either: a clause earns nothing from the
  designers' reserve, and its stake is its listing price.
- `withdrawDeposit(clauseKey)` — the registering wallet only, once, no time lock;
  refunds the stake and emits `DepositWithdrawn`. The binding stays; readers
  remove the clause from view for new compositions, and orders already
  committed against it still resolve.
- Registration anchors a key and a locator only; the registry never sees the
  bytes and validates no content. `CLAUSES.md` owns the validation model.

**`src/registries/AgreementRegistry.sol`** — Permissionless agreement
anchoring under a stake: the registered agreement, the reusable unit a
designer composes an assembly from.
- Identity is the composition: `agreementHash` is the merkle root over one leaf
  per composed clause, `keccak256(keccak256(clauseKey ‖ keccak256(fills)))`
  under the agreement format's leaf convention (the SDK's `agreementHashOf(doc)`;
  a clause's membership is proved by `buildRegisteredClauseInclusionProof`), where
  `clauses` maps each clause key to
  the designer's fills for that clause — value-free and with no topology,
  because who follows whom is set by each assembly that places the agreement
  (`ProcessDesignAgreement.follows`, `sdk/src/assembly.ts`). The
  pinned document is the agreement (`RegisteredAgreement { name?,
  summary?, description?, clauses }`); the editorial fields are excluded from
  the key. A reader fetches the document from `contentURI`, parses it, and
  requires the key recomputed from its `clauses` to equal the registered key;
  a mismatch is absence. The design-time `agreementHash` is never the runtime
  `checkoutHash` a commitment carries.
- `registerAgreement(bytes32 agreementHash, string contentURI)` — `payable`,
  first-write-wins, requires exactly `registrationDeposit`
  (`WrongDeposit(provided, required)`); refuses the zero key
  (`ZeroAgreementHash`), either reserved key of the agreement format — its
  public constants `PROVENANCE_LEAF_KEY = keccak256("figaro-agreement-provenance")`
  and `PROCESS_TERMS_LEAF_KEY = keccak256("figaro-assembly-terms")` —
  (`ReservedKeyIsNotARegistration(key)`), an
  empty URI (`EmptyContentURI`) and a second registration
  (`AgreementAlreadyRegistered(agreementHash)`); emits
  `AgreementRegistered(agreementHash, registeredBy, contentURI)`.
- `withdrawDeposit(agreementHash)` — the registering wallet only
  (`NotRegisteredBy`), once (`AlreadyWithdrawn`), no time lock; refunds the
  stake (`TransferFailed` if the refund is refused) and emits
  `DepositWithdrawn(agreementHash, registeredBy, amount)`. The binding is
  permanent: the assemblies that compose the agreement and the orders that
  instantiate it rely on its content staying stable, so a withdrawn agreement
  stays hydratable; readers stop offering it for new compositions. No
  rewards contract reads this registry: a registered agreement earns nothing
  from the designers' reserve.
- State: `bindings: agreementHash → AgreementBinding{registeredBy,
  registeredAt, depositWithdrawn, contentURI}`. No admin, no transfer, no
  removal, no edge to any other registry. The contract validates no content.
- Deployment: every full deploy script (`LOCAL_DEV.md` § "Deployment scripts")
  deploys it beside `ProcessRegistry`; the deployment record names it
  `agreementRegistry`, one of the
  fifteen address fields the checkout fingerprint covers.

**`src/registries/ProcessRegistry.sol`** — Permissionless assembly
anchoring under a stake.
- Identity is the composition: `processDesignHash` is a merkle root over the
  assembly's agreements, built with the assembly tree's own leaf convention
  (`leaf = keccak256(keccak256(processLeafDomain ‖ key ‖ keccak256(bytes)))`,
  `processLeafDomain = keccak256("figaro-assembly-leaf")`, sorted-pair hashing; the
  agreement format's leaf has no domain, so the two trees never share a shape): one leaf per agreement `i`, keyed by the agreement's
  `agreementHash`, whose bytes are the canonical JSON
  `{"agreement":i,"clauses":{…},"follows":[…]}` (the agreement's own fills and
  the labels of the agreements it follows); and one
  assembly terms leaf, keyed by `PROCESS_TERMS_LEAF_KEY =
  keccak256("figaro-assembly-terms")`, whose bytes are the canonical JSON of
  the assembly-scoped clauses, present only when any are composed. Order
  the agreements are ordered, so one registered agreement may sit in two positions. Membership of
  an agreement in an assembly is a merkle proof of its agreement's leaf under
  the root, never a lookup. The contract checks nothing about an agreement's
  agreement: whether it is registered is the agreements registry's fact. Editorial prose is excluded; identical compositions
  collapse to one binding; no caller-chosen name exists on-chain. The
  human-readable slug is derived off-chain (`deriveProcessDesignSlug`).
- `registerProcess(processDesignHash, contentURI)` — first-write-wins, requires
  exactly `registrationDeposit`, emits `ProcessRegistered`.
- `withdrawDeposit(processDesignHash)` — the registering wallet only, once, no
  time lock; refunds the stake and emits `DepositWithdrawn`. The binding is
  permanent: buyers and sellers that reference the assembly rely on its content
  staying stable.
- State: `bindings: processDesignHash → ProcessBinding{registeredBy,
  registeredAt, depositWithdrawn, contentURI}`. No admin, no transfer, no
  removal. The contract validates no content. `UsageCounter` reads
  `registeredBy`, `registeredAt` and `depositWithdrawn` at each count (a
  process design counts only while its stake is live and once it has been
  registered for the counter's seasoning time), and `RpgfMinter` reads
  `registeredBy` and `depositWithdrawn` at each claim; the registry states the
  time and holds no rule about it.

The three hash-keyed registries return a stake in one call, with no wait. A
key is the hash of its content and the registry holds no name, so there is
nothing to take but bytes; a process design is priced by its stake being live
when a use counts and when its reward is claimed, and a clause's or an
agreement's stake is its listing price (`DESIGN_DECISIONS.md` § 41).

## `src/rewards/` — designer rewards: usage accounting, the florin, the minter

### Usage accounting

**`src/rewards/UsageCounter.sol`** — Counts, on chain, the resolved processes
each process design was run as and the distinct sellers who took part in them.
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
met, unless its process was already a use in an earlier period, and is lost
once the last period has closed (`DESIGN_DECISIONS.md` § 20). On the batch path
the verifier hands the proof's uses to `applyBatchAccrual` in the batch's own
transaction. Nothing is posted, bonded, challenged, or adjudicated afterward.

Constructor `(core, members, processDesigns, batchVerifier, minSellers,
seasoning, genesis, periodLength)`, every argument fixed at deploy; no setter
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
`ProcessDesignNotSeasoned`, read from `ProcessRegistry.bindings`); the seller
holds a live member stake that began at least `seasoning` seconds ago
(`SellerNotStaked`, `SellerNotSeasoned`, read from
`MembersRegistry.liveSince`); the process is not already a use in an earlier
period, and this seller of this process is not already counted
(`AlreadyCounted`). Seasoning compares with `block.timestamp` at the count;
on the batch path that is the block of the batch's transaction
(`DESIGN_DECISIONS.md` § 46).

Per process design per period it keeps ONE tally, route-blind (`accrualOf`):
`c` (uses: resolved processes attributed to it and counted in the period),
`d` (distinct live, seasoned sellers counted under it in the period), and
`score = icbrt(c·d²·1e18)`. Every seller of a counted process may enter `d`,
so `d` may exceed `c`; both are zero together. The score is that figure when
`d ≥ minSellers`, else zero. Uniform: no tag, category, or weight. The formula
and its rationale are stated normatively in `sdk/src/rpgf/formula.json`.
- **One process, one process design:** `processUse(processId)` →
  `(processDesignHash, counted, period)`. The attribution is written once and
  never changes; the first seller counted makes the process a use and keeps
  its period; later sellers of that process raise `d` alone while that period
  is open, and add nothing once a later one is (`DESIGN_DECISIONS.md` § 43).
- **Minimum-support floor:** `minSellers` (constructor-immutable) — a process
  design scores nothing in a period until that many distinct live, seasoned
  sellers have been counted under it; counting is never refused below the
  floor, and the score appears whole when it is crossed. The floor lives in
  `_score` and reads the one tally, so a seller counts toward it once
  whichever route carried their trade.
- **The meter earns nothing:** the provenance leaf is the format's
  attribution plumbing, never a registration (the rule:
  `DESIGNER_REWARDS.md` § "The boundary — the meter earns nothing"); no key is
  credited from it. The agreement format's topology leaf is no clause: its
  96-byte inner preimage opens under no clause key (`docs/CLAUSES.md` §
  "Every clause is a merkle leaf").
- **Periods by arithmetic:** period `p` runs from `genesis + p·periodLength`
  to the next boundary; `currentPeriod()`, `periodEnd(p)` and
  `periodClosed(p)` are arithmetic, and `periodCount()` is 256. A period's
  counts are final once it ends; `totalScoreIn(period)` is maintained as an
  O(1) delta on every count. The contract knows nothing about budgets or
  who is rewarded.
- **One tally, route-blind** (the rule: `DESIGNER_REWARDS.md` § "The meter is
  uniform"). Both routes count through `_count` into `accrualOf`, the same
  `processUse` attribution, the same `sellerCounted` set and the same
  per-period `sellerSeen` set; `scoreOf(processDesignHash, period)` is
  `accrualOf.score`, and `RpgfMinter` reads it. Both routes emit
  `ProcessAttributed` once per process and `UsageRecorded(processDesignHash,
  period, processId, seller, c, d, score)` once per counted seller, so an
  indexer folds one stream.
- **Idempotence is global:** a seller of a process counts once ever
  (`sellerCounted(processId, seller)`; a direct call that repeats it reverts
  `AlreadyCounted`, a batch skips it), in whichever period it is first counted
  and whichever route brought it, so a second order of one seller in one
  process adds nothing.
- `icbrt` binary-searches the floor cube root with its ceiling at
  `floor(cbrt(2^256−1))`, so the cube cannot overflow.
- Decentralized and permissionless: no admin, no pause. The measured gas anchor for
  `recordUse` and its regression ceiling live in
  `test/rewards/UsageCounterTest.t.sol` (`RECORD_USE_GAS`); every
  analysis quotes that one home.

### The florin

**`src/rewards/FlorinToken.sol`** — ERC-20 with EIP-2612 permit. `MAX_SUPPLY` of
one billion, enforced on every mint. A minter registry with
`totalRegisteredCap` (the sum of registered caps may not exceed
`MAX_SUPPLY`); the deployer registers capped minters, then
`renounceDeployerMint` closes the registry. `mint` makes no external call and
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
proportion to the score their process designs earned: each process design
claimed once per closed period, 256 half-year periods, eighteen scheduled
budgets rising over three groups (22.5M in each of periods 0–3, 30M in each of
4–9, 41.25M in each of 10–17), a ceiling per unit of score that sets itself,
and rollover under a maximum release. `DESIGNER_REWARDS.md` owns the
schedule's reasoning and the boundary; `DATA_LAYER.md` owns what the stake
does and does not do.

**`src/rewards/RpgfMinter.sol`** — Constructor `(florin, counter, members,
processDesigns, amounts, openingCeiling, maxRelease)`, every argument fixed at
deploy; no setter exists. It refuses an empty schedule (`NoScheduledPeriods`),
more budgets than the counter has periods (`TooManyScheduledPeriods`), a zero
opening ceiling (`ZeroCeiling`) and a zero maximum release (`ZeroMaxRelease`).
- **Finalization.** `finalize(upTo)`, which anyone may call, in chunks, writes
  every period not yet finalized up to `upTo`, in order, each only once closed
  (`PeriodStillAccruing`). With `B = amountOf(p) + carry`, it writes
  `alloc[p] = min(B, maxRelease, ceiling · totalScoreIn(p))` (computed without
  overflow) and `total[p]`, rolls `B − alloc[p]` into `carry`, steps the
  ceiling to `max(⌊ceiling/2⌋, min(ceiling, ⌊alloc[p]/total[p]⌋))` (unchanged
  when the total is zero, never below one; `CEILING_STEP_DIVISOR = 2`), and
  emits `PeriodFinalized(periodId, alloc, totalScore, carry, periodCeiling,
  nextCeiling)`. State: `carry`, `finalizedThrough` (a count: periods below it
  are final), `ceiling` (the one period `finalizedThrough` will use),
  `alloc`, `total`, `minted`, `claimed`. Views: `amountOf(p)` (zero after the
  schedule), `scheduledPeriods()`, `periodCount()`, `openingCeiling`,
  `maxRelease`, and `allocation(p)`, which returns a finalized period's stored
  figures and walks the same rule, writing nothing, for one not yet finalized
  (`DESIGN_DECISIONS.md` § 48).
- **The claim.** `claim(periodId, designs)` requires
  `counter.periodClosed(periodId)` (`PeriodStillAccruing`), a non-empty list
  (`NoProcessDesigns`) and a claimant with a live `MembersRegistry` stake
  (`members.registered(msg.sender)`, else `NotLiveMember`), read before any
  process design; it finalizes up to its period, then mints
  `alloc[periodId] · score / total[periodId]`, where `score` sums the listed
  process designs not yet claimed in the period. Each process design is
  claimed once per period (`claimed[periodId][design]`), whichever call names
  it: a wallet may pass its process designs in one call or in several, and a
  list that names a claimed one again mints for the others; one whose
  unclaimed entries score nothing reverts `NothingToClaim`. `claimable`
  quotes what `claim` would mint without a transaction, and quotes a non-member zero.
  Membership ends at the withdrawal request; a wallet that registers again
  may claim again.
- The list must be duplicate-free (`DuplicateProcessDesign`); with distinct
  entries `score ≤ total` holds structurally.
- `_isDesigner(design, account)` requires `ProcessRegistry.bindings` to name
  the claimant as `registeredBy`, its stake not withdrawn, for every entry
  (`NotDesignerOfRecord`). This registration stake and the claimant's member
  stake are the designer side of the two-sided live-stake gate; the seller
  side is `UsageCounter`'s. Because the process design's stake is read here
  as well as when each use counts, withdrawing it forfeits every closed period
  of it not yet claimed: a designer claims before it withdraws its stake
  (`DESIGN_DECISIONS.md` § 41).
- No per-wallet cap. The reserve is enforced twice — `minted[p] <= alloc[p]`
  here (`PeriodBudgetExceeded`, `DESIGN_DECISIONS.md` § 38) and the token's
  600M minter cap. The deploy script asserts that the budgets sum to 600M and
  that the maximum release is the largest of them.
- Decentralized and permissionless: no pause, no sweep, no claim expiry; a
  finalized period's arithmetic is stable forever. The minter must exist at
  florin genesis because `registerMinter` precedes `renounceDeployerMint`.

`sdk/src/rpgf/` mirrors the scoring and the minter's rule off-chain for display
and verification — recomputing what the chain holds, never posting an answer.
The 300M DAO treasury supports public goods by human decision; there is no match
round and no crowd mechanism.

## The members registry (`src/registries/`) and the swap coordinator (`src/composability/`)

`MembersRegistry` is the fourth of the four parallel registries (§ Registries).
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
- `MockReentrantToken.sol` — a malicious ERC-20 that re-enters on transfer;
  proves the `nonReentrant` guards on `commit`, `resolveProcess`, and
  `settleBatch` fire under a live attempt. Foundry tests only.
- `src/echidna/EchidnaFuzzer.sol`, `EchidnaFlorinToken.sol`, `EchidnaToken.sol`
  — the Echidna property targets.

## Composed, not owned

**Multisender.** Batch dispersal — one payment, many recipients, one
transaction — is a wallet splitting its own receipts after resolution to
earmarked addresses. It reads neither
the Core nor any registry, and the network already supplies it: the
canonical public Disperse deployment
(`0xD152f549545093347A162Dce210e7293f1452150`, the same address
across chains) is composed, never duplicated. `MockDisperse.sol` mirrors its
interface so a devnet rehearses the composition.

**Permit2, the Uniswap router, the pinned SP1 verifier, the DAO's Safe** — external
canonical contracts the coordinators, the verifier, and the treasury compose;
addresses are deployment configuration, never code written here.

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
