# Scaling Strategy

This document answers one question: why Figaro has two paths, and what the batch path
guarantees and what it trusts. Its reader has the code open.

A trade runs on the direct path, through `FigaroCore`, or on the batch path, through
`FigaroBatchVerifier`. On the batch path a Rust mirror of `FigaroCore` and of
`AttestationCoordinator`'s checks (`prover/lib`) applies many operations off the chain, an SP1
guest (`prover/program`) proves them, and `settleBatch` verifies the proof and moves each party's
net tokens. A relay (`prover/sequencer`) carries signed operations to the prover. Where to read
what this document does not repeat:

- what each function of the verifier does: the NatSpec of `src/core/verifier/FigaroBatchVerifier.sol`;
- the mirror's rules: `prover/lib/src/kernel.rs`, `prover/lib/src/state_tree.rs`;
- the relay's modules, routes, bounds and run-your-own recipe: `prover/sequencer/README.md`;
- the builder's account of running or replacing the relay, and the batch's data layouts (the public
  values, the calldata and the operation stream): the public manual's scaling page,
  `docs-site/site/protocol/scaling.mdx`;
- what the two paths' equality rests on and what its tests do not reach: `docs/VERIFICATION_MAP.md`
  § "E-13 — the two paths, operation by observable";
- the last recorded run of each bench, or that one is owed, the proof program's cycle count among
  them:
  `docs/VERIFICATION_MAP.md` § 14;
- which networks carry a deployment: the deployment records in `deployments/`.

## What any execution environment keeps

`FigaroCore` has two state-changing functions, `commit` and `resolveProcess`, and no admin, timeout
or cancel. An environment that executes Figaro trades keeps these properties:

1. asymmetric bonding: the buyer bonds 2 × payment, a seller 2 × runningTotal (K-1);
2. a commitment enters signed by both parties, never as a staged offer and acceptance (K-8);
3. only the buyer resolves (K-2);
4. a process resolves whole (K-3);
5. the running total of a process only grows (K-5);
6. one token per process (K-7);
7. direct transfer at resolution (K-6);
8. the Core takes nothing from any transfer (no K id);
9. no timeout, cancel or admin exit (K-4).

The K ids are those of `docs/VERIFICATION_MAP.md` § 2, which owns each definition and its tests.
The list holds eight of the nine `FigaroCore` invariants there; K-9, the content-addressed order id,
is not on it, and item 8 has no K id. Where this document says "the properties above", it means this
list, not § 2's set.

An environment that changes one of these does not scale `FigaroCore`. It proposes another protocol.

## Two constraints

Throughput and depth are two limits, and the batch path answers only the first.

**Throughput** is many processes competing for block space. The batch path answers it with
cheaper execution.

**Depth** is the order count of one process. `resolveProcess` pays every order of a process in one
transaction, so one transaction's gas bounds it, on either path. No code links one process to
another, so the bound is per process. The SDK reads the limit live and refuses the order that would
pass it (`maxOrdersResolvablePerProcess` and `assertOrderFitsResolveCap`, `sdk/src/gasCeilings.ts`;
`docs/VERIFICATION_MAP.md` A-6). A design deeper than that runs as several processes.

## The two paths share no state

`FigaroCore` and `FigaroBatchVerifier` share no state and never call each other. A process resolved
through a batch advances the verifier's own `stateRoot`. It never acquires `FigaroCore` status:
`core.orderStatus(orderHash)` returns 0 for it, permanently. A `FigaroCore` process is never inside
a batch.

What follows from it:

- **Anything gated on `orderStatus` cannot see batched trade.** `AttestationCoordinator` requires a
  committed order, so a batched process attests through the batch, and the verifier re-emits its
  attestations.
- **No id names a process on both paths.** A batch-path process id is derived under the verifier's
  EIP-712 domain and a direct one under `FigaroCore`'s.
- **A reader must fold BOTH.** The verifier emits `FigaroCore`'s own order and process events for
  every batched order, and re-emits its attestations under the coordinator's topic. A reader that
  reads only `FigaroCore` sees the direct path alone. The two streams are told apart by contract
  address.

**What crosses the boundary.** Nothing but value: net token positions, which are payment, not state.
No status, no process and no attestation entry crosses. A registration in a registry never enters a
batch.

**Pre-commit composition is direct-path only.** `WitnessSwapAndCommitCoordinator.swapAndCommit`
pays a party's bond through a swap and calls `FigaroCore.commit` in the same transaction. A batch
operation carries no funding leg (`KernelOp::Commit`, `prover/lib/src/types.rs`), and `settleBatch`
pulls each party's net deposit when the batch lands. So a party on the batch path holds the process's
token and has approved the verifier before its commitment is submitted. Composition after
resolution is the same on both paths: both deliver by ERC-20 transfer to the party's own address.

**The direct path remains the fallback.** Falling back means opening a new process on `FigaroCore`.
A signature fixes its path when it is made, so a batched process never migrates. The disjointness is
the design, not a gap in it.

### Where this project's tools differ between the paths

Each place where a person or an agent cannot do on the batch path what it can do on the direct path
is stated here. The app and the SDK
read both paths and mark each order with the path whose contract emitted it (`parseCoreLogsByPath`,
`frontend/lib/core/indexer.ts`; `Order.path` and `Process.path` in the SDK).

- The app (`frontend/lib/registries/useCheckedRelay.ts`, `frontend/components/runtime/RelayPanel.tsx`)
  places, attests and resolves on the batch path through a relay whose reported chain, verifier and
  program key match the chain and whose operator lets the page's origin submit. It does not:
  - send anything on the batch path while no such relay is in use; the order page says so;
  - send an address detail or a content delivery on a batched order, since the send files its anchor
    through the coordinator;
  - draft a dispatch race or a quote request on the batch path, since a draft carries no signature
    that names a path;
  - pay a bond through a swap on the batch path, for the reason above;
  - offer the batch path at checkout to a wallet that cannot grant the relay's operator the allowance
    an order is paid from (`docs/DESIGN_DECISIONS.md` § 62);
  - show the operations a relay holds in its queue for one process.
  It begins a process on one batch verifier for each chain, the deployment's (`getBatchVerifier`,
  `frontend/lib/core/contracts.ts`), and accepts a relay for an order only when the relay lands at
  the verifier that order is signed for (`checkRelay`, `frontend/lib/core/relayTransport.ts`). A
  seller's binding names the batch path and no verifier (`paths`, `sdk/src/memberProfile.ts`).
- The SDK:
  - its agents start trades on the direct path only (`originateProcess`, the seller loop, and
    `executeAction`'s `initiate-process`);
  - `executeAction` sends a batched process's resolve or attestation only to a relay it is given
    (`ExecuteActionConfig.relay`), and otherwise returns `sent: "nothing"`; it does not check that
    relay against the chain as the app's `checkRelay` does, and a relay that lands at another
    verifier, chain or key lands nothing the wallet signed (`buildDomain`, `sdk/src/agent/autonomous.ts`);
  - no reader lists the operations a relay holds for one process.

`SequencerClient` itself submits every batch-path operation, the commit included; the lists say what
the app and the agent loop do with it.

### A verifier the deployment replaced

A batch verifier accepts proofs for one program key for good (`programVKey`,
`src/core/FigaroBatchVerifier.sol`), so a new proof program is a new verifier at a new address. The
processes committed through the earlier verifier stay there, with their bonds, until their buyers
resolve them: each verifier derives its order and process ids under its own EIP-712 domain, so an
order's hash names the one verifier that can hold it.

The deployment record keeps each verifier it replaced in a list, `retiredBatchVerifiers`, beside
`batchVerifier`, which names the live one. A redeploy of the verifier alone adds the address it
replaces to that list (`VERIFIER_ONLY`, `scripts/deploy-sepolia.sh`). The list is a file's content,
with no contract and no call behind it: a tool that does not read it sees the live verifier only,
and the bonds an earlier verifier holds are untouched either way.

- **Reading.** The site and the SDK read every verifier the record names
  (`getBatchVerifiers`, `frontend/lib/core/batchVerifiers.ts`; `batchVerifiersOf`,
  `sdk/src/events.ts`). The site finds the verifier that holds a committed order by the order's own
  hash, never by what an endpoint says emitted it (`rowContract`,
  `frontend/lib/core/signedCommitment.ts`). The SDK's `readProcessState` returns the holder
  (`ProcessChainState.batchVerifier`), and the agent's context marks each process with it
  (`Process.batchVerifier`).
- **Acting.** A resolve, an attestation and a further order of a process are signed under the domain
  of the verifier that holds the process, and go to a relay whose report names that verifier and the
  program key that verifier holds (`useCheckedRelay`, `frontend/lib/registries/useCheckedRelay.ts`;
  `signedContract`, `frontend/lib/core/relayTransport.ts`; `executeOnBatchPath`,
  `sdk/src/agent/autonomous.ts`). The site refuses to sign an order for a relay that lands at another
  verifier than the one the order is signed for.
- **Telling the parties.** Replacing a verifier is a migration over a period, announced before the
  new one is deployed: the parties complete their processes on the earlier verifier and begin the
  next on the new one. The order page of a process a replaced verifier holds states where it is held
  and where a new process begins (`frontend/app/(app)/orders/_components/OrderTimelineView.tsx`).
- **Beginning.** The site's checkout signs a new process for the live verifier. The two who sign an
  order choose where it is signed, and a party that stays signs on the earlier verifier for as long
  as a counterparty will (the paper "The Ungoverned Substrate", "A move between instances"). So a
  first order a party signed for a replaced verifier can still be counter-signed on the site, through
  a relay that lands there, and the sign page says that the verifier was replaced and names the new
  one. The policy signer, which bounds an agent, lists the replaced verifiers apart from its signing
  domains (`retiredBatchVerifiers`, `sdk/src/signer/policy.ts`) and refuses, under one of them, a
  Commitment whose process id is zero (`evaluateTypedData`, `sdk/src/signer/gate.ts`). It grants the
  approval of a bond to a replaced verifier, which a further order there needs
  (`evaluateTransaction`).

Not done: a relay is bound to one verifier, so a process on a replaced verifier needs a relay that
still runs for it, and nothing in the repository starts or lists one. A build configured by
environment variables names its replaced verifiers in `NEXT_PUBLIC_RETIRED_BATCH_VERIFIERS`,
separated by commas. The checkout's deployment fingerprint hashes the live verifier and not the list.

## What the proof enforces

A prover applies many transitions off the chain and proves that the new state root follows from the
prior one under `FigaroCore`'s rules. The proof binds:

1. each commit: the bond formulas, both signatures, the running total and the one token;
2. each resolve: only the buyer's authorization over `ResolveProcess(bytes32 processId,uint256
   runningTotal)`, applied only while the process holds the value signed; which orders it pays is
   E-14 (`docs/VERIFICATION_MAP.md` § 5). The authorization is the buyer's ECDSA signature, which the
   proof recovers, or bytes the buyer's wallet code validates, which the proof publishes and the
   verifier asks the buyer's code about before any token moves. As `FigaroCore.resolveProcess` reads
   `msg.sender == rootBuyer`, the buyer's key or code its wallet installed resolves on both paths, and
   nothing else does (`docs/DESIGN_DECISIONS.md` § 4);
3. each attestation: the coordinator's checks, and no more (§ "What a batched attestation carries");
4. the root: no transition skipped, reordered or fabricated.

The rules are enforced as the properties above require, at batch scale. The interface, the events,
buyer dominance, atomic resolution and the absence of an escape hatch do not change. The rules each
check enforces are `prover/lib/src/kernel.rs`; what the batch path adds and how each check is tested is
`docs/VERIFICATION_MAP.md` § "E-13 — the two paths, operation by observable".

## Why batching is cheaper

The batch path does not compete with `resolveProcess` for one block. It replaces the whole direct
lifecycle, a `commit` transaction for each order and a share of one `resolveProcess`, with one
`settleBatch` whose cost is the proof's verification once and a hash check and a transfer for each
net position.

**Netting.** The prover sums every movement of one token for one wallet into one net position. One
seller paid by a hundred buyers in one token receives one transfer, not a hundred. Each buyer has a
position of its own, so the batch moves at most a hundred and one.

**Not half of the Core.** The batch verifier's ceiling, in orders of one resolution, is lower than
`resolveProcess`'s under the same cap. The comparison misleads: `resolveProcess` is the cheapest step
of the direct lifecycle, and each `commit` before it costs more than its share of the resolve. The
right comparison is the whole lifecycle. The models are `sdk/src/gasCeilings.ts` for the direct path
and `prover/sequencer/src/gas.rs` for the batch path; no figure is quoted here, since each moves with
the network.

**O(n) hashing.** The functions that check the calldata against the proof's hashes write into
pre-allocated memory at a fixed stride. A `bytes.concat` loop allocates O(n²) memory, which cuts the
ceiling several-fold and removes the batch path's advantage.

## Design decisions

1. **The proof system is SP1**, a RISC-V zkVM, for its Rust toolchain and its mock prover.
2. **The state is two maps** (processes and order statuses) under one sparse merkle tree
   (`prover/lib/src/state_tree.rs`). The guest reads only the entries a batch touches, proved against
   the previous root, so its work grows with the batch and the logarithm of the state.
3. **Any number of relays may serve a deployment, and none is needed.** Each batch is built on the
   root the last one left, so a batch built on an older root reverts (`StateRootMismatch`) and its
   relay rebuilds from the verifier's logs. A relay cannot fabricate, steal or break a rule, and the
   direct path stays open beside every one (§ "The Batch Sequencer").
4. **The verifier pins one SP1 verifier contract and one program key** (§ "Proving Infrastructure —
   Succinct (SP1)"). A devnet wires `MockSP1Verifier`.
5. **The event order.** The verifier emits the Core's order and process events from the operation
   stream, with the Core's signatures and ids derived under its own domain. Within one order it emits
   `OrderCommitted`, then `OrderSeller`, as `FigaroCore.commit` does (`_emitCommitted`). A batch is one
   transaction, so its order of events across orders differs from the direct path. It emits every
   `Attestation` before any order event: a wallet-code attestation's during the walk that checks the
   batch, then the proof's attestations, then the order events. A reader that depends on the order of logs within a
   transaction treats the two paths apart. `CoreBatchEquivalenceTest` compares the two paths' whole
   sequences under one normalization.
6. **The deadline clock.** The guest checks each `commitDeadline` against the clock the batch commits
   in its public values. Whoever proves the batch chooses that clock, and `settleBatch` accepts any
   clock no later than the landing block (`BatchTimestampOutOfRange`), so a slow proof still lands.
   `settleBatch` then reads each commit's deadline in the operation stream and refuses the batch when it
   is before the landing block (`DeadlineExpired`), as `FigaroCore.commit` refuses the commitment. So a
   commitment bonds on either path only while its deadline has not passed at the block that bonds it,
   and a batch proven before a deadline and landed after it reverts whole.

### What is not `FigaroCore` scaling

- merkle trees for evidence or disclosure bundles: composition infrastructure;
- zk proofs for proximity, compliance or selective reveal: composition-layer tooling;
- deploying on a cheaper network: a choice of execution environment.

## The proof program reads no clause

Permissionless clause composition is an axiom of the protocol, not a forecast. The list of keys'
`register` is permissionless, and process designs compose clauses anyone writes. An architecture is correct only if it serves an unbounded, growing set of clauses.

Compiling specs into the guest fails that test. A new clause would change the guest's bytes, so the
program key, so the verifier's address. Registering a clause would become a protocol migration, and
the prover a gatekeeper of which clauses exist. `FigaroCore` owns nothing; a prover that knows the
clause list owns something. Per-clause anything (an embedded spec, a `clauseId` branch, a per-clause
validator contract) is rejected for good.

**No contract and no proof validates content.** A signer's tool checks a clause's content against
its spec before it signs (`validateCommitmentAgreement`, `sdk/src/projection.ts`), and a reader checks
a disclosed content against the spec its clause key names (`sdk/src/clauses/clause-spec.schema.json`;
`docs/DESIGN_DECISIONS.md` § 26). `AttestationCoordinator` binds hashes, and a batched attestation
carries the same hashes. A clause nobody has seen is attested and resolved on either path with no code
of its own. A clause that names a forum is a term the parties sign; no contract calls the forum.

The guest holds no spec, no content, no table and no per-clause code path, and the verifier reads no
registry. A new clause is a registration in the list of keys and nothing else. Two tests hold it:
`test_permissionless_anUnregisteredClauseKeyIsAttestedThroughABatch` and
`test_theVerifierMakesNoCallToAnyRegistryReadOrWrite`. The program key fixes the Core's rules and the
coordinator's checks, never a clause format.

### What a batched attestation carries

It carries what `AttestationCoordinator` takes on the direct path: the `clauseDataHash`, the
inclusion proof and the signed `contentRef` (`AttestationWitness`, `prover/lib/src/types.rs`). The
guest checks who attests, that the order is committed and open, and that the clause's leaf opens
against the order's signed `checkoutHash` (`validate_attestation_witness`, `prover/lib/src/kernel.rs`).
It re-emits the coordinator's event byte for byte (`prover/lib/tests/attestation_vectors.rs` against
`test/core/attestation/AttestationVectorsTest.t.sol`). No operation carries a clause's content, so
neither the relay nor a proving network receives it.

The reserved provenance leaf is attested on inclusion alone, as any leaf
(`prover/lib/tests/agreement_leaf.rs`). What it names is the attesting party's declaration, which a
reader checks (`attributeProcessDesigns`, `sdk/src/derive/attribution.ts`).

## Proving Infrastructure — Succinct (SP1)

**One pinned SP1 verifier.** `FigaroBatchVerifier` verifies through one SP1 verifier contract, bound
at construction. The constructor reads its `VERIFIER_HASH()` and refuses a contract that names none
(`VerifierNotPinned`), a gateway included. A gateway's owner can freeze a route. This verifier fixes
one program key and has no upgrade path, so a route buys nothing, and a frozen route would leave every
open batch-path process unresolvable. SP1 verification is plain EVM code, so the verifier runs on any
EVM chain: the deployment target is Figaro's choice, not an SP1 limit.

**Who proves is a liveness choice.** The relay proves with the backend `SP1_PROVER` names: locally
(`cpu`) or on the Succinct Prover Network (`network`), paid by the relay's operator
(`prover/sequencer/src/prover.rs`). The proof verifies against the program key whoever made it, so a
faulty prover can delay a batch and cannot forge one. Under `network` the whole batch input reaches
the network's provers: the signed commitments, the signatures or wallet-code authorization bytes, the
clause keys and stages, and the fingerprints (`KernelOp`,
`prover/lib/src/types.rs`). No clause content is among them. `SP1_PROOF_MODE` must name the proof form
of the SP1 verifier the batch verifier pins.

## The Batch Sequencer

The relay collects signed operations, assembles a batch, proves it and sends `settleBatch`. Its
modules, routes and run-your-own recipe are `prover/sequencer/README.md`; this section owns its trust
model.

The relay is a convenience, not a trust assumption. It cannot fabricate an operation: the guest
checks each signature, and the verifier asks the account's own code for each operation that code
authorizes. It cannot keep a new process out: any process can open on
`FigaroCore`. It cannot take anything from a trade: `FigaroCore` takes no cut, and the relay's order chooses
only among what the parties authorized. A process already open on the batch path resolves only
through a batch built on the state behind the verifier's root, which any relay rebuilds from the
verifier's logs.

### Trust analysis

**What the relay can do:**

- **Delay or refuse.** A process not yet open on the batch path opens on `FigaroCore` instead. A
  process already open there lands its buyer's resolve through another relay, or through the buyer's
  own, started on the state rebuilt from the chain and proving with a prover of its choice
  (`proveAndSettle`, `@figaro-protocol/sdk/relay`).
- **Order within a batch.** Where two signed operations conflict, the relay's order decides which the
  guest applies. The guest refuses a commit after its process's resolve (`ProcessAlreadyResolved`),
  the second of two sub-orders signed for one running total (`RunningTotalMismatch`), a resolve after a
  commit that moved the value it was signed over (`StaleResolveAuthorization`), and an attestation
  after its process's resolve (`OrderAlreadyResolved`). Every operation it orders is one a party
  authorized, and a block builder holds the same choice on the direct path. A buyer that will not leave
  the choice to a relay signs no resolve while a commit of its process is pending
  (`docs/DESIGN_DECISIONS.md` § 21).

**What the relay cannot do**, as long as the proof system holds (`docs/DESIGN_DECISIONS.md` § 51):

- **Fabricate operations:** the guest checks every signature, and the verifier every authorization by
  a wallet's code.
- **Steal tokens:** the verifier moves only what the proof commits to.
- **Break a rule:** a batch that breaks one of the properties above has no valid proof.
- **Forge state:** the on-chain root chain refuses a proof against a fabricated prior state, and a
  second landing of a batch that moved the root. A batch that moves no state names the current root
  twice, so anyone may land it again until the root moves; such a batch carries no net position, so
  no token moves (`docs/DESIGN_DECISIONS.md` § 27).
- **Replay across chains or contracts:** the chain id and the verifier's address are public values.

So what resolves needs no trust in the relay. Liveness does. A slow or stopped relay delays payout on
the batch path, and a lost state blocks it until someone rebuilds it from the operation streams every
landed batch logs (a relay started with `REBUILD_FROM_CHAIN=1`). No relay serves its state to another:
the chain is the one source. The relay cannot touch `FigaroCore`, whose path is independent of every
batch. It is a block producer ordering transactions, never a council deciding, which is why it does
not weaken the absence of an escape hatch.

### Batch DoS via approval revocation

`settleBatch` pulls each net deposit by `transferFrom`. A party that revokes its approval between
proving and landing reverts the whole batch. The accidental case costs the revoker its own payout. The
deliberate case is asymmetric: a party with a small position watches for the proof's submission and
revokes first, delaying every other party's payout at the cost of one approval, again and again.

The chain cannot fix it: a per-wallet flag of recent revocation would break the verifier's stateless
design and add attack surface. So the guard is the relay's. It reads each commit's balance and
allowance at its door and again just before proving, and drops a commit its wallets do not cover
(`prover/sequencer/README.md` § "Funding" and § "Before proving"). A revocation inside the proving
window still reverts the batch; the relay reads that refusal as deterministic and never proves the
batch again.

One rule follows from the verifier and is the batch path's own. `settleBatch` makes every pull before
any payout, so a payout of a batch cannot fund a pull of the same batch. A commit whose bond would come
from a resolution sent in the same round lands in a later batch, once the payout has landed, though
`FigaroCore` accepts it, since there the two are separate transactions.

### What a batch may cost the relay

The relay pays the gas of every `settleBatch` it sends, and charges each commit in it a share
(`prover/sequencer/README.md` § "What an order pays"). The verifier forwards all the gas left to a
party's wallet code (an EIP-7702 delegation or a contract wallet's `isValidSignature`) and to a
token's `transferFrom`. Code that burns that gas and then answers yes lands the batch, and nothing
names the party. So the relay bounds what it pays by the batch's own plan, never by the tick's whole
budget:

1. The plan is computed from the batch sent (`submitter::planned_settle_gas`).
2. The ceiling is the plan with a stated margin, never past the tick's budget (`gas::settle_ceiling`,
   `SETTLE_GAS_PER_POSITION`, `SETTLE_GAS_HEADROOM_PCT`).
3. Above it nothing is sent, and the refusal is handled as one that names nobody
   (`classify_deterministic_revert`, `Mempool::isolate`).
4. The send's limit is the estimate with its headroom, capped at the ceiling (`gas::settle_gas_limit`).

The tests that hold the ceiling are
`a_batch_whose_code_burns_the_forwarded_gas_costs_the_relay_no_more_than_its_own_ceiling` and
`a_batch_in_a_token_costing_twice_the_planned_transfer_lands` (`prover/sequencer/src/submitter.rs`).
A stranger's relay may set its gas otherwise.
