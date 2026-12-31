# Threat Model

One row per threat: what can go wrong, who can do it, what the row assumes, what the code does, and where that is held.
The document is an index. Where another document owns a fact, the row cites that document's section and does not repeat it.

## How to read a row

- **Threat**: one thing that can go wrong, in one sentence.
- **Who**: who can carry it out. "Any wallet" means no role is needed.
- **Assumption**: what must be true for the outcome to stand.
- **Outcome**: one of four words, then what happens.
  - **refused**: the code reverts or rejects the act, by the check named.
  - **accepted**: the code allows it by design, and the cited entry says why.
  - **not held**: no code of the project stops it.
  - **not proven**: the code is meant to hold it, and no check named here shows that it does.
- **Held in**: the file and symbol, the owner document's section, or the test.

What every row shares:

1. The Core has two acts, `commit` and `resolveProcess`, and no admin, pause, upgrade or clock that releases a bond (`docs/DESIGN_DECISIONS.md` § 3).
2. The two Nash equilibria (`docs/THEORY.md`) hold for parties beyond each other's coercive reach (the paper "Asymmetric Bonding and Buyer Dominance", `/papers/asymmetric-bonding`).
3. The SDK, the reference frontend and this project's relay are one builder's tools. A stranger who builds its own tools keeps the contract rows and none of the tool rows.
4. The worst case is a bond moved by a defect, not by a documented case (`docs/AUDITOR_HANDOVER.md` § "Review goals and areas of concern").

The actors and their privileges are `docs/AUDITOR_HANDOVER.md` § "Actors, privileges and external dependencies".
The accepted limits are its § "Accepted risks and known limitations".
The invariants are `docs/VERIFICATION_MAP.md` § 2, the outside dependencies its § 15, and the CROPS answers its § 18.

## 1. The Core (`src/core/`)

| # | Threat | Who | Assumption | Outcome | Held in |
|---|---|---|---|---|---|
| C-1 | A process grows past the orders one transaction can resolve, so it can never close and every bond in it stays locked. | The buyer and a seller who both sign one more order | The chain's cap on one transaction's gas and its block gas limit stay where clients read them | **not held** on the chain: `commit` does not count against the ceiling. Clients refuse such a commit (S-3). A later change to the chain's gas limit or prices can strand a process already open | `resolveProcess` NatSpec, "GAS CEILING", `src/core/kernel/FigaroCore.sol`; `test/core/kernel/GasCeilingTest.t.sol`; `docs/AUDITOR_HANDOVER.md` § "Accepted risks and known limitations", row 2 |
| C-2 | A buyer never closes, and every bond of the process stays locked. | The buyer | None | **accepted**: no clock and no third act releases a bond. The buyer's own bond stays locked beside the sellers'. A forum rules on persons while the process stays open | `docs/DESIGN_DECISIONS.md` § 3; `docs/THEORY.md`; `docs/VERIFICATION_MAP.md` § 18.5, CR-S2 |
| C-3 | A buyer willing to lose its payment keeps a performing seller locked. | The buyer | The buyer values the delay more than its payment | **accepted**: the first Nash equilibrium does not price the buyer's delay. Every seller in the process has reason to press the buyer. A seller reads the buyer's history before it signs | the paper "The Coercion Variable", `/papers/coercion-variable` |
| C-4 | A buyer loses its key, and its open processes can never close. | Loss, not an attacker | No code the wallet installed while it held the key can resolve | **accepted**: the bonds stay locked for good | `docs/DESIGN_DECISIONS.md` § 4; `resolveProcess` NatSpec |
| C-5 | One seller holds out, and holding out becomes every other seller's best reply. | A seller | The process will not close | **accepted**: the failed outcome of the sellers' game. Each co-seller has reason to bring the holdout back, and the process stays open for it. The remedy is the parties' own, before the closing | `formal/lean/FigaroEquilibrium.lean`, `holdout_when_dead`; `docs/THEORY.md` |
| C-6 | Someone resolves a process, or a part of one, other than its buyer. | Any wallet | None | **refused**: `NotProcessBuyer`, and `IncompleteOrderList` unless every active order is named | `resolveProcess`; `docs/VERIFICATION_MAP.md` § 3, K-2 and K-3; `certora/FigaroCore.spec`, `onlyBuyerCanResolve` |
| C-7 | A signature is replayed on another chain, another contract or another process. | Any wallet | None | **refused**: the EIP-712 domain binds chain and contract, and the order's hash binds the process | `src/core/kernel/CommitmentTypes.sol`; `docs/VERIFICATION_MAP.md` § 3, K-8 and K-9 |
| C-8 | The high-s twin of a valid signature is presented as a new one. | Any wallet | None | **refused**: OpenZeppelin's `ECDSA` and the mirror both refuse it | `docs/AUDITOR_HANDOVER.md` § "Review goals and areas of concern", "What neither covers"; `prover/lib/tests/signature_malleability.rs` |
| C-9 | A signed commitment not yet sent is sent by someone else. | Any wallet holding both signatures | The signers' allowances still stand | **accepted**: anyone may send it until its deadline, then `DeadlineExpired` | `commit`; `docs/DESIGN_DECISIONS.md` § 12 |
| C-10 | Two sub-orders signed for one running total race, and one is refused. | A party of either order | None | **refused**: the second gets `RunningTotalMismatch` and must be signed again | `commit`; `docs/VERIFICATION_MAP.md` § 3, K-5 |
| C-11 | A token calls back into the Core during a transfer. | The token's code | None | **refused**: `nonReentrant` on both acts | `docs/DESIGN_DECISIONS.md` § 35 |
| C-12 | A buyer and a seller are one wallet. | Any wallet | None | **accepted**: the bond arithmetic balances, and both signatures are still checked | `docs/DESIGN_DECISIONS.md` § 2 |
| C-13 | A party attests on an order it is not a party to, or after the closing. | Any wallet | None | **refused**: `NotAuthorized`, `InvalidInclusionProof`, `OrderAlreadyResolved` | `src/core/attestation/AttestationCoordinator.sol`; `docs/DESIGN_DECISIONS.md` § 6; `docs/VERIFICATION_MAP.md` § 5, E-1 |
| C-14 | A party attests to something false, or parties acting together report falsely and close. | A party, or parties together | None | **accepted**: no contract and no proof validates content. The chain binds the report to a signed clause, never its truth | `docs/DESIGN_DECISIONS.md` § 26; `docs/AUDITOR_HANDOVER.md` § "Accepted risks and known limitations", row 8 |
| C-15 | A contract wallet cannot be a buyer or a seller. | None: a limit | The chain's accounts sign with ECDSA | **accepted**: a contract wallet trades through a key it controls | `docs/AUDITOR_HANDOVER.md` § "Review goals and areas of concern", "What neither covers" |
| C-16 | A forged proof lands on the batch path and moves allowances and bonds. | Whoever can forge a proof for the pinned verifier | The pinned verifier's curve holds | **not held** if BN254 is broken: the verifier is bound for good. The remedy is a new deployment. The direct path uses no BN254, and the manual says so to parties | `docs/DESIGN_DECISIONS.md` § 51; `FigaroBatchVerifier` constructor, `VerifierNotPinned` |
| C-17 | A route owner swaps the proof verifier behind the batch path. | A gateway's owner | None | **refused**: the constructor refuses a contract that names no circuit | `VerifierNotPinned`; `test/core/verifier/OperationStreamVectorsTest.t.sol`, `test_aVerifierWithoutACircuitHashIsRefused` |
| C-18 | A proof over a stale or foreign state is replayed. | Any wallet | None | **refused** when the root moved (`StateRootMismatch`), the chain differs (`ChainIdMismatch`) or the contract differs (`VerifyingContractMismatch`). A state-neutral batch can land again, with no effect: **accepted** | `settleBatch`; `docs/DESIGN_DECISIONS.md` § 27 |
| C-19 | A proof of any age lands. | Any wallet | None | **accepted**: each commit's deadline is checked against the landing block (`DeadlineExpired`) | `docs/AUDITOR_HANDOVER.md` § "Accepted risks and known limitations", row 5 |
| C-20 | The batch path's resolve authorization is replayed or applied to orders the buyer did not accept. | Any wallet | None | **refused**: it binds the running total, and a stale one is refused | `docs/DESIGN_DECISIONS.md` § 21; `prover/lib/src/kernel.rs`, `StaleResolveAuthorization` |
| C-21 | The proof program applies a rule other than the Core's. | A defect | None | **not proven** for every stream: held by vectors, fuzzing, Kani and a mutation run | `docs/VERIFICATION_MAP.md` § 14 and § "E-13 — the two paths, operation by observable"; `docs/AUDITOR_HANDOVER.md` § "Accepted risks and known limitations", row 11 |
| C-22 | A real proof under the key built from the release commit binds other public values than the tests' stand-in verifier accepts. | A defect | None | **not proven**: no deployed verifier pins that key | `docs/VERIFICATION_MAP.md` § 16.10 |

## 2. The registries (`src/registries/`)

| # | Threat | Who | Assumption | Outcome | Held in |
|---|---|---|---|---|---|
| R-1 | A later wallet overwrites an entry of the list of keys. | Any wallet | None | **refused**: `AlreadyRegistered`; the first write is permanent | `KeyRegistry.register`; `docs/VERIFICATION_MAP.md` § 18.2, CR-C3 |
| R-2 | A wallet registers a key someone else composed, and takes its standing as designer of record. | Any wallet that sees the key first | None | **accepted**: a key is bytes, not a name. The reference frontend pins and registers in one act | `docs/DESIGN_DECISIONS.md` § 7 and § 41 |
| R-3 | A rival registers a key before its designer and requests its withdrawal, so nobody can register it again. | Any wallet that locks one stake per key for the whole wait | The wait: the stake does not come back in the same transaction, so each key taken holds a stake of the rival's own | **accepted**: the wait prices the taking of a key and does not prevent it | `docs/DESIGN_DECISIONS.md` § 41; `test/registries/KeyBurnInOneTransactionTest.t.sol`, `test_aKeyKilledAtOnceCostsItsStakeForTheWholeWait` |
| R-4 | Junk entries crowd discovery. | Any wallet | The stake prices each entry | **accepted**: junk pollutes discovery only, and a reader filters by live stake | `docs/DESIGN_DECISIONS.md` § 7 |
| R-5 | One member stake is recycled across identities. | A member | None | **accepted**, priced by the withdrawal cooldown | `docs/DESIGN_DECISIONS.md` § 14; `MembersRegistry.withdraw`, `CooldownActive` |
| R-6 | A stake is withdrawn twice, by another wallet, or before its wait is over. | Any wallet | None | **refused**: `NotRegisteredBy`, `AlreadyWithdrawn`, `NothingPending`, `CooldownActive` | `KeyRegistry.requestWithdrawal`, `KeyRegistry.withdraw`; `MembersRegistry.withdraw`; `docs/VERIFICATION_MAP.md` § 5, E-4 |
| R-7 | A member's profile names an address it does not control. | A member | None | **accepted**: a registry lists and never admits | `docs/DESIGN_DECISIONS.md` § 57 |

## 3. The order fee (`sdk/src/orderFee.ts`, `frontend/lib/fee/`, `prover/sequencer/src/payment.rs`)

The fee is a tool row: no contract charges it, and a party that sends its order another way pays none (`docs/DESIGN_DECISIONS.md` § 62). D-9 to D-16 are the batch path's, where the relay's operator draws the fee and the order's share of the batch's gas from an allowance in the party's wallet. D-17 and D-18 are an agent's and a builder's, through the SDK.

| # | Threat | Who | Assumption | Outcome | Held in |
|---|---|---|---|---|---|
| D-1 | A party sends its order without the fee. | Any party | None | **accepted**: the fee is the tool's, and the Core reads none of it | `docs/DESIGN_DECISIONS.md` § 62 |
| D-2 | A party registers a process design of its own and runs its orders on it, to take back the designer's share. | A party, for the registration stake | None | **accepted**: the share is a rebate of its own fee, and every registration and order is public | `docs/DESIGN_DECISIONS.md` § 62 |
| D-3 | A designer withdraws its process design's stake and is still paid. | The designer | None | **refused**: a withdrawn stake is not paid; the share goes to the DAO, and the fee is the same | `docs/DESIGN_DECISIONS.md` § 41; `frontend/tests/lib/orderFeeSend.test.tsx`, "a designer who withdrew the process design's deposit is not paid" |
| D-4 | A designer's or the founder's address refuses ETH, and so blocks the commit. | That recipient | None | **refused**: its share goes to the DAO, and the fee is the same | `planOrderFee`; `sdk/tests/orderFee.test.ts`, "sends the share of a designer whose transfer fails in the simulation to the DAO" |
| D-5 | The DAO's address refuses ETH, or names no contract. | A defect in the deployment record | None | **refused**: nothing is sent | The site: `readOrderFeeRecipients`; `frontend/tests/lib/orderFeeSend.test.tsx`, "a DAO that refuses ETH stops the send" and "a DAO treasury with no code on the chain sends nothing". The SDK: `planOrderFee`; `sdk/tests/orderFee.test.ts`, "sends nothing when the DAO's transfer fails" and "sends nothing when the DAO's address holds no code". The relay does not start: `missing_code`; `prover/sequencer/src/payment.rs`, `the_landings_contracts_without_code_are_named_by_role` |
| D-6 | The fee's transfers land and the commit does not, or the reverse. | A defect | Multicall3 is the canonical deployment at its canonical address | **refused**: one `aggregate3Value` transaction that allows no call to fail | `orderFeeBundle`; `sdk/tests/orderFee.test.ts`, "pays each share by a transfer, then commits, and allows no call to fail" |
| D-7 | A recipient passes the simulation and refuses at the send. | That recipient | None | **accepted**: the whole transaction reverts and moves nothing; the party sends again | `docs/DESIGN_DECISIONS.md` § 62 |
| D-8 | The base fee moves between the plan and the send. | None: a limit | None | **accepted**: the fee is read at plan time and shown to the party before it signs | `docs/DESIGN_DECISIONS.md` § 62 |
| D-9 | The operator draws the allowance and does not land the order. | The relay's operator | None | **accepted**: the party loses at most that one allowance, sized to one order and ending when the operator says a batch has landed, and the draw is public. No bond moves | `orderAllowanceRequest`, `sdk/src/orderPayment.ts`; `docs/DESIGN_DECISIONS.md` § 62 |
| D-10 | Someone other than the operator redeems a party's delegation. | Anyone who reads it | The Delegation Framework behaves as published | **refused**: the DelegationManager redeems for the named delegate alone, and the relay takes no delegation that names another address, Multicall3 or "any delegate" included | `payer_of`, `prover/sequencer/src/payment.rs` |
| D-11 | An order lands on the batch path with its fee unpaid: a spent or missing allowance, or account code that answers and pays nothing. | A party | The Delegation Framework behaves as published | **refused**: the relay leaves out a commit whose payment fails in the simulation, and the landing reverts whole unless the operator's balance grew by every payment | `filter_paid_commits`, `bundle_calldata`, `prover/sequencer/src/payment.rs`; `an_unpaid_commit_is_never_batched`, `prover/sequencer/src/submitter.rs` |
| D-12 | A sender names a process design its order does not run on, to pay itself the designer's share. | A party | keccak256 holds | **refused**: the provenance leaf is opened against the signed `checkoutHash`, at the door | `ProvenanceProof::opens`, `prover/sequencer/src/fee.rs`; `test/fixtures/order-fee-vectors.json` |
| D-13 | Someone who is no party of an order pays for it, so that a fake one costs its sender nothing. | The operator, or a sponsor | None | **refused** by this project's relay, which takes a delegation from the order's buyer or seller alone. An operator that is itself a party pays from its own account, and redeems no delegation for that order. Another relay may do otherwise | `payer_of`, `prover/sequencer/src/payment.rs` |
| D-14 | A recipient on the batch path refuses its share, and so blocks the batch. | That recipient | None | **refused**: a designer's or founder's share goes to the DAO and the fee is the same; with a DAO that refuses, nothing is sent | `plan_charges`, `prover/sequencer/src/payment.rs` |
| D-15 | A party empties its account or revokes its allowance between the simulation and the landing, and so reverts a batch the relay proved. | A party | None | **accepted**: the relay asks each payment again, dead-letters the unpaid commits by name and lands the rest in a new batch. The operator loses the proof and the reverted transaction's gas | `prover/sequencer/src/batch_loop.rs`; `prover/sequencer/README.md` § "What an order pays" |
| D-16 | The operator pays the shares to other addresses than the deployment's. | The relay's operator | None | **refused** by the site when the relay's quote names another DAO or founder. What the operator then sends is **accepted**, and public on the chain | `priceBatchOrder`, `frontend/lib/fee/batchPayment.ts`; `frontend/tests/lib/orderCommitmentFlowBatchPath.test.tsx` |
| D-17 | An agent steered by what it read sends ETH through Multicall3 to an address of the attacker's, or makes another call through it. | Whoever writes content the agent reads | None | **refused** by the policy signer beyond one order's fee: it signs `aggregate3Value` alone, and only ETH transfers of at most that fee at the transaction's fee cap followed by one allowlisted committing call. Within that, a misdirected share is **accepted**: a designer is any account, so no recipient can be checked | `evaluateOrderFeeBundle`, `sdk/src/signer/gate.ts`; `sdk/tests/signerGateOrderFee.test.ts` |
| D-18 | A program built on the SDK names its own address as the founder's or the DAO's. | A builder | None | **refused** by `commitWithOrderFee`, which takes no recipient: the founder is the release's (`FOUNDER_BY_CHAIN`), the DAO the deployment record's, the designer the list of keys'. A program that builds its own bundle is D-1 | `sdk/tests/orderFee.test.ts`, "takes no recipient from its caller" |

## 4. Composability (`src/composability/`)

| # | Threat | Who | Assumption | Outcome | Held in |
|---|---|---|---|---|---|
| X-1 | Whoever submits a swap-paid commit substitutes another route or another coordinator. | The submitter | Permit2 behaves as published | **refused**: the party's Permit2 witness binds its route and coordinator | `WitnessSwapAndCommitCoordinator.swapWitness`; `docs/DESIGN_DECISIONS.md` § 55 |
| X-2 | A swap delivers less than the bond needs. | The exchange's pool, or a sandwich there: the exchange's MEV, not Figaro's | None | **refused**: `OutputBelowBond`, and the commit reverts with it | `WitnessSwapAndCommitCoordinator._fund` |
| X-3 | A swap's input is drained past what the party meant. | The exchange's pool, or a sandwich there: the exchange's MEV, not Figaro's | The party signed a maximum input | **refused** past that maximum. In the reference frontend the maximum is the venue's quote plus at most 10% | `docs/VERIFICATION_MAP.md` § 17, U-20 |
| X-4 | A call re-enters the coordinator during a swap. | The router or a token | None | **refused**: `nonReentrant` | `swapAndCommit`; `docs/VERIFICATION_MAP.md` § 15 |
| X-5 | The coordinator holds a party's tokens, or administers anything. | None | None | **refused** by construction: it has one act, and the proceeds go to the party | `sdk/tests/abiParity.test.ts`, "a composed contract changes state only by its one act" |

## 5. The SDK (`sdk/`)

| # | Threat | Who | Assumption | Outcome | Held in |
|---|---|---|---|---|---|
| S-1 | A party signs an agreement whose clauses break their specs or whose design values were changed. | A counterparty | The party uses the SDK's sign gate | **refused** before any signature | `docs/VERIFICATION_MAP.md` § 17, U-2; `docs/DESIGN_DECISIONS.md` § 34 |
| S-2 | A party signs after a counterparty signature that does not recover. | A counterparty | None | **refused** | `docs/VERIFICATION_MAP.md` § 17, U-14 |
| S-3 | A commit grows a process past the resolve ceiling (C-1). | The parties | The SDK's per-order gas figures hold on the chain in use | **refused** by the SDK and the reference frontend for an order they send. It counts landed orders only, so an order a relay holds is not counted | `assertOrderFitsResolveCap`, `sdk/src/gasCeilings.ts`; `sdk/tests/gasCeilings.test.ts`; `docs/VERIFICATION_MAP.md` § 17, U-15 |
| S-4 | A clause spec's pattern makes the checking tool run without bound. | A designer | None | **refused** at parse past the format's budgets | `docs/DESIGN_DECISIONS.md` § 42 |
| S-5 | A private field reaches a public form of an agreement. | A defect | The spec is loaded | **refused**: the clause is withheld, and withheld too when its spec is not loaded | `docs/VERIFICATION_MAP.md` § 18.4, CR-P3 |
| S-6 | Sealed content reaches someone other than the counterparty. | Anyone on the channel | None | **not proven**: no outside review of the sealing is stated. The key agreement is made to hold against a quantum computer too | `docs/VERIFICATION_MAP.md` § 18.4, CR-P7; `docs/CRYPTOGRAPHY.md`; `sdk/tests/handoffSealing.test.ts` |
| S-7 | A node answers the SDK's reads wrongly. | The node | None | **not held** for a single read. The chain refuses any act built on a false read | `docs/VERIFICATION_MAP.md` § 15, the RPC row; § 17.2 |
| S-8 | The SDK's package is withdrawn or changed at the registry. | The registry, or whoever holds its account | None | **not proven** for a rebuild of the same bytes. The release carries a provenance that `npm audit signatures` checks | `docs/VERIFICATION_MAP.md` § 15, the package registry row |
| S-9 | A prompt-injected software agent signs what its owner did not want. | Anyone who writes data the agent reads | The agent runs behind the policy signer | **refused** outside the policy: the gate binds domains, chain, targets, selectors and spend ceilings, and runs a simulation veto. Within the ceilings, **accepted**: the owner sets them | `ecosystem-agents/README.md`, the security limit; `sdk/src/signer/gate.ts`; `docs/VERIFICATION_MAP.md` § 17, U-6 |
| S-10 | A software agent holds a funded key itself. | The agent's owner | None | **not held**: the guides forbid it, and no code stops an owner | `ecosystem-agents/README.md` |
| S-11 | An injected instruction reaches the agent as an instruction, not as data. | Anyone who writes data the agent reads | The agent reads through `figaro-fetch` and runs in the sandbox wrapper | **not proven**: framing and the sandbox reduce it, and no test shows a model ignores framed text | `ecosystem-agents/runtime/figaro-fetch.mjs`; `docs/VERIFICATION_MAP.md` § 16.9 |
| S-12 | The policy signer itself is wrong. | A defect | None | **not proven**: unit tests, and one chain test that holds the gate's figure to what `FigaroCore.commit` pulls; no mutation run and no formal proof | `docs/VERIFICATION_MAP.md` § 16.9 |

## 6. The site (`frontend/`)

| # | Threat | Who | Assumption | Outcome | Held in |
|---|---|---|---|---|---|
| W-1 | A changed page is served, and asks the wallet to sign what the visitor did not mean. | Whoever controls the site's host, domain or upload | The visitor loads the site by its domain | **not held**: no release content address is published. Two machines have built one commit's export byte-equal (`docs/VERIFICATION_MAP.md` § 15), and nothing ties the page as served to it. The wallet's own display of the typed data and `scripts/verify-signed-agreement.mjs` stay with the visitor | `docs/SHIP_READINESS.md` Task 11; `docs/VERIFICATION_MAP.md` § 15, the site's host row |
| W-2 | A certificate is issued for the domain by an authority the project did not name. | A certificate authority, or whoever can obtain one | None | **not held**: the domain's DNS names no certificate authority (CAA) | `docs/SHIP_READINESS.md` Task 14 |
| W-3 | The site is blocked or taken down. | The host or the registrar | None | **accepted**: the export is plain files, and anyone hosts it | `docs/VERIFICATION_MAP.md` § 15, the site's host row; § 18.3, CR-O3 |
| W-4 | A node shows a page wrong data. | The RPC node a page reads | None | **not held** for a point read, a read with no wallet connected, or a read through the visitor's own endpoint. A scanned history is compared with the wallet's service | `compareWithSecondReader`, `frontend/lib/core/eventCache.ts`; `docs/VERIFICATION_MAP.md` § 17.2 |
| W-5 | A gateway serves wrong bytes for a fingerprint. | An IPFS gateway | None | **refused**: a document is used only when its bytes hash to what the chain holds | `docs/VERIFICATION_MAP.md` § 17, U-7 |
| W-6 | A pinning service or gateway withholds content a forum needs. | The service | None | **not proven**: content lasts while its holder keeps it | `docs/VERIFICATION_MAP.md` § 18.4, CR-P8; `docs/SHIP_READINESS.md` Task 6 |
| W-7 | The site holds a key or a pinning account that becomes a central dependency. | None | None | **refused** by construction: every write is the wallet's, and no build carries a pinning account | `docs/VERIFICATION_MAP.md` § 17, U-3; `docs/DESIGN_DECISIONS.md` § 22 |
| W-8 | A clause spec makes the browser call a contract it names. | A designer | None | **refused** | `docs/VERIFICATION_MAP.md` § 17, U-19 |
| W-9 | A deadline is built from a wrong device clock. | The device | None | **refused**: the deadline comes from the latest block | `docs/VERIFICATION_MAP.md` § 17, U-17 |
| W-10 | A marketing page loads wallet code. | A defect | None | **refused** | `docs/VERIFICATION_MAP.md` § 17, U-22 |
| W-11 | The shipped export carries a personal detail. | A defect | None | **refused** for the export the frontend's CI builds | `docs/VERIFICATION_MAP.md` § 17, U-1; § 18.4, CR-P6 |
| W-12 | The messaging network blocks a handoff or sees who talks to whom. | The messaging network | None | **not proven** that a trade completes without it. The links-only floor runs without it | `docs/VERIFICATION_MAP.md` § 15, the messaging network row |
| W-13 | A sealed message's opened copy outlives the order in the receiver's browser. | Anyone with that browser | None | **accepted**: the receiver's opened copy has no expiry | `docs/DESIGN_DECISIONS.md` § 54; `frontend/lib/data/handoff/useHandoffCleanup.ts` |

## 7. The relay and its host (`prover/sequencer/`)

The relay is one builder's service. `settleBatch` checks no sender, so anyone may run another (`docs/SCALING_STRATEGY.md` § "Trust analysis").

| # | Threat | Who | Assumption | Outcome | Held in |
|---|---|---|---|---|---|
| L-1 | The relay delays or refuses an operation. | The relay's operator | None | **accepted**: a new process opens on `FigaroCore`. An open batch process closes through another relay or the buyer's own | `docs/SCALING_STRATEGY.md` § "Trust analysis"; `docs/VERIFICATION_MAP.md` § 18.1, CR-W2 |
| L-2 | The relay chooses which of two conflicting signed operations lands. | The relay's operator | None | **accepted**: every operation it orders is one a party signed. A block builder holds the same choice on the direct path | `docs/SCALING_STRATEGY.md` § "Trust analysis" |
| L-3 | The relay forges an operation, moves a token or breaks a rule. | The relay's operator | The proof system is sound (C-16) | **refused**: no valid proof exists | `docs/SCALING_STRATEGY.md` § "Trust analysis"; `prover/sequencer/README.md` § "Trust model — relay, not authority" |
| L-4 | One wallet's revoked allowance or refusing code reverts a whole batch. | Any party of the batch | None | **accepted**: the relay dead-letters the named operation and splits the rest. Past the split budget, honest operations are lost too | `docs/AUDITOR_HANDOVER.md` § "Accepted risks and known limitations", row 3; `docs/SCALING_STRATEGY.md` § "Batch DoS via approval revocation" |
| L-5 | A wallet's code burns the gas it is forwarded and makes a batch dear. | A party with wallet code | None | **refused** past the batch's planned ceiling | `docs/SCALING_STRATEGY.md` § "What a batch may cost the relay" |
| L-6 | The relay's state is lost. | The host | None | **accepted**: a relay rebuilds it from the chain's logs. Shown under a stand-in proof verifier only | `prover/sequencer/README.md` § "The state behind the root"; `docs/VERIFICATION_MAP.md` § 18.5, CR-S4 |
| L-7 | Old logs leave the nodes, and the state cannot be rebuilt. | The chain's history expiry | None | **not held**: each reader brings its own access to old logs | `docs/DESIGN_DECISIONS.md` § 50; `docs/AUDITOR_HANDOVER.md` § "Accepted risks and known limitations", row 6 |
| L-8 | The relay's host is taken over. | Whoever reaches the host | None | **accepted**: the host holds the key that pays gas, that draws the allowances parties granted the operator (D-9) and that, through the account's own code, can move everything it holds, and, under `SP1_PROVER=network`, the key that pays the prover network; neither grants a privilege. The attacker gains L-1, L-2 and the tokens those two accounts hold | `prover/sequencer/README.md` § "Trust model — relay, not authority"; `SEQUENCER_PRIVATE_KEY` |
| L-9 | The relay or the proving network sees the signed commitments and fingerprints of a batch. | The relay's operator; the proving network | None | **accepted**: they never see a clause's content | `docs/VERIFICATION_MAP.md` § 15, the relay and proving network rows; § 18.4, CR-P4 |
| L-10 | The proving network refuses or delays a proof. | The proving network | None | **not proven** that a local prover proves this tree's guest | `docs/VERIFICATION_MAP.md` § 15, the proving network row |
| L-11 | A relay misreports its chain, verifier or key on its status. | The relay's operator | None | **refused** in effect: a party's batch signature binds the verifier's domain, so it lands nowhere else | `docs/VERIFICATION_MAP.md` § 17, U-23 and U-24 |
| L-12 | A page of another origin submits through the relay. | Any web page | None | **refused** unless the operator lists that origin | `docs/VERIFICATION_MAP.md` § 18.2, CR-C5 |
| L-13 | A batch process grows past what one batch can resolve. | The parties, through a relay that does not check | None | **not held** on the chain. This project's relay refuses it at admission, by its own limit | `prover/sequencer/src/assembler.rs`; `test/core/verifier/BatchGasCeilingTest.t.sol` |
| L-14 | A deferred operation waits its window and takes room from honest ones. | Any client | None | **accepted** | `docs/AUDITOR_HANDOVER.md` § "Accepted risks and known limitations", row 7 |

## 8. The chain and the token

| # | Threat | Who | Assumption | Outcome | Held in |
|---|---|---|---|---|---|
| N-1 | The chain delays, reorders or censors a transaction. | Validators, block builders | None | **not held**: Figaro is as hard to censor as its chain | `docs/VERIFICATION_MAP.md` § 18.2, CR-C7 |
| N-2 | A token keeps a part of each transfer, or a rebasing token delivers less than was pulled. | The token | None | **refused** at `commit`: `FeeOnTransferDetected` | `_pullExact`, `src/core/kernel/ExactPull.sol`; `docs/VERIFICATION_MAP.md` § 4, A-7 |
| N-3 | A token rebases after the commit. | The token | None | **not held**: a downward rebase leaves the Core's one balance in that token short, so a later closing reverts, in any process in that token. An upward rebase is stranded | `_pullExact` NatSpec; `test/core/kernel/WeirdTokenTest.t.sol`, `test_rebasingToken_downwardRebaseHoldsTheProcess`; `docs/DESIGN_DECISIONS.md` § 9 |
| N-4 | A token's issuer blocks a payee, and the whole process stays open. | The issuer | None | **accepted**: a term every signer took with the token | `docs/DESIGN_DECISIONS.md` § 9; `test_blocklistedSeller_holdsTheWholeProcessUntilUnblocked` |
| N-5 | A token is paused or upgraded against a party or the Core. | The issuer | None | **accepted**: as N-4 | `docs/AUDITOR_HANDOVER.md` § "Accepted risks and known limitations", row 4 |
| N-6 | A process mixes tokens. | The parties | None | **refused**: `TokenMismatch` | `commit`; `docs/DESIGN_DECISIONS.md` § 10 |
| N-7 | The scheme of the chain's accounts changes, and committing no longer fits. | The chain | None | **accepted**: committing is the one act tied to ECDSA. Closing and attesting check the sender | `commit` (`ECDSA.recover`), `resolveProcess` and `AttestationCoordinator.attestAsSeller` (`msg.sender`) |
| N-8 | Someone with coercive reach over the buyer forces or withholds a closing. | A state or another power over a party | The parties are within reach | **not held**: outside the theorem's scope | the paper "The Coercion Variable", `/papers/coercion-variable`; the paper "Corridors Without a Hegemon", `/papers/corridors-without-a-hegemon` |
