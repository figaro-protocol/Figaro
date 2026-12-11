# Testing — Harness Inventory

`LOCAL_DEV.md` keeps the run commands; this file is the full inventory of test files, harnesses, and properties across all verification layers. Where each layer runs — CI or the maintainer's gate — and which checks were shown to fail under a mutation: `VERIFICATION_MAP.md` § 0. Every name in this file exists in the tree as written.

**What success looks like, per harness** (so a first run is judgeable without
digging): Foundry — `forge test --via-ir` exits 0 with every suite green and no
skipped test; Halmos — every listed property prints `[PASS]`, none `[TIMEOUT]`;
Certora — the cloud run reports all rules verified (no `violated`, no sanity
failures); Echidna — all properties hold across the run (`passing!`, no
counterexample); TLA+ — TLC finishes with "No error" and states-generated > 0
for each model; SDK/frontend Vitest — `vitest run` exits 0, all files passing;
Playwright — every project green, no test skipped by the devnet gate it expects
to run under. Any harness ending some other way is a failure to investigate,
never a variant of success.

**No test skips.** A test whose prerequisite is missing fails and names it. The
Foundry fork suites fail without `MAINNET_RPC_URL` or `SEPOLIA_RPC_URL`
(§ Foundry); the SDK's seven chain files are left out of `npm test` and run
under `npm run test:chain`, failing without their Anvil or relay binary
(§ "Rust — the proof apparatus"); the `devnet-relay` Playwright project fails
without the relay binary (§ Playwright).

**Every test file runs somewhere.** Each `*.test.*` and `*.spec.*` file under
`sdk/` and `frontend/` is selected by a Vitest or Playwright run that some
workflow starts, or it is named with its reason in
`scripts/test-selection.allowlist`. `scripts/check-every-test-selected.sh` asks
the runners themselves (`playwright test --list`, `vitest list --filesOnly`)
with each workflow run's own arguments. The `test-selection` job of
`guards-ci` runs it on every pull request and every push to `main` and
`develop`, with no paths filter. Foundry and cargo compile every test in the
tree, so no file there falls out of a run.

**Nine guards a stranger can run.** Each holds one property of the protocol,
states it in its header, proves itself with `--self-test` and then reads the
tree: `scripts/lint-equilibrium-owner.sh` (one owner of the equilibrium's
figures), `scripts/lint-chain-gas.sh` (the gas constants of the SDK and the
relay against their Foundry anchors), `scripts/lint-contract-surface-read.sh`
(every public piece of a contract has a reader or a line in
`scripts/contract-surface-read.allowlist`; it reads `out/`, so `forge build`
runs first), `scripts/lint-formal-targets.sh` (each formal runner names a file
that exists), `scripts/lint-token-ops.sh` (every token move in `src/` stands in
`certora/token-ops.inventory`), `scripts/lint-solidity-import-direction.sh`
(`src/` imports point down the layers), `scripts/lint-signer-policy-lockstep.sh`
(a signer policy names the addresses of its deployment record),
`scripts/lint-sp1-release-literal.sh` (`prover/Cargo.lock` alone names the SP1
release) and `scripts/lint-no-debug-sequencer.sh` (no test or workflow runs a
debug relay binary). The `protocol-guards` job of `guards-ci` runs all nine on
every pull request and every push to `main` and `develop`.

**No test that cannot fail.** ESLint reads every Vitest file of `sdk/` and
`frontend/` and every Playwright file under `frontend/tests/e2e/`
(`npm run eslint:tests` in each package; the configs are `sdk/eslint.config.mjs`
and `frontend/eslint.config.mjs`, with `@vitest/eslint-plugin` and
`eslint-plugin-playwright`). It refuses a case with no assertion, an expect
inside a branch, an expect never awaited or never called, a focused case, a
commented-out case, two cases with one title, and a Playwright call never
awaited. A test helper counts as an assertion only when the config names it,
and the config names only helpers that call `expect` themselves. The `sdk-ci`
and `frontend-ci` workflows run it as the step "Lint the test files".

## Foundry (`test/`)

The test tree mirrors `src/` (`test/core/{kernel,attestation,verifier}/`, `test/registries/`, `test/rewards/`, `test/composability/`),
beside `test/script/`, `test/echidna/`, `test/helpers/` and `test/fixtures/`, with two suites at `test/`'s root;
audit by `find test -name '*.t.sol'`, not by this paragraph. Current, by file, 44 suites: `AttestationCoordinatorTest`, `AttestationLeavesCoreUnchangedTest`, `AttestationVectorsTest`, `BatchGasCeilingTest`, `BatchVerifierNeverRegistersTest`, `BatchVerifierStepsWriteNoStorageTest`, `CommitmentTypesLeafTest`, `CoreBatchEquivalenceTest`, `DeployWiringTest`, `EchidnaHarnessesLiveTest`, `Eip712ParityTest`, `FigaroBatchVerifierTest`, `FigaroCoreEventEmissionTest`, `FigaroCoreInvariantTest`, `FigaroCoreRevertBranchTest`, `FigaroCoreTest`, `FlorinToken`, `GasCeilingTest`, `HalmosFigaroCore`, `HalmosKeyRegistry`, `HalmosMembersRegistry`, `HalmosRpgfMinter`, `HalmosUsageCounter`, `KernelDifferentialFuzzTest`, `KernelTransitionVectorsTest`, `KeyRegistryTest`, `KeyWithdrawalReentrancyTest`, `KeyWithdrawalRegressionTest`, `MemberWithdrawalReentrancyTest`, `MembersRegistryTest`, `MerkleParityTest`, `OperationStreamVectorsTest`, `PublicValuesVectorsTest`, `ReentrancyAdversarialTest`, `ResolutionWindowReadersTest`, `RpgfIntegrationTest`, `RpgfMinterPeriodBoundTest`, `RpgfMinterTest`, `TopologyLeafNeverOpensTest`, `TreasuryProcurement`, `UsageCounterTest`, `WeirdTokenTest`, `WitnessSwapAndCommitCoordinatorForkTest`, `WitnessSwapAndCommitCoordinatorTest`.

`UsageCounterTest` covers the reward-accrual counter: the RESOLVED-order gate; the
attribution of a process by its first order alone — the provenance leaf proved under the
signed `checkoutHash`, the process design fixed once, a second one never credited, a
non-first order refused as an attributor and refused before any attribution
(`test_rootOrderFixesTheProcessDesign`, `test_nonRootOrderCannotAttribute`,
`test_secondProcessDesignNeverCredited`, `test_nonRootBeforeAttributionReverts`,
`test_theRootOrderCountsWithoutAProofOnceAttributed`,
`test_aProvenanceProofOpensOnlyForThePairTheOrderSigned`); seasoning of the seller and
of the process design, read at the count (`test_unseasonedSellerAddsNoCount`,
`test_reRegisterRestartsSeasoning`, `test_unseasonedProcessDesignCountsNothing`,
`test_aProcessDesignSeasonsAtItsBoundary`, `test_seasoningIsReadAtTheCount`); every
seller of a process one count of its process design, a seller of a process counted once
ever, a second order of the same seller adding nothing, the same tally in every sequence
(`test_everySellerOfAProcessIsOneCount`, `test_aSellerOfAProcessCountsOnce`,
`test_twoOrdersOfOneSellerInOneProcessAreOneSeller`,
`testFuzz_theTallyIsTheSameInEverySequence`, `test_aSellerInASecondProcessIsASecondCount`,
`test_manyBuyersOneSellerIsOneCountEach`, `test_twoProcessDesignsKeepTwoTallies`); the
tally the number of (process, seller) pairs and the same total however they are split
(`testFuzz_theTallyIsTheNumberOfPairs`, `testFuzz_theTotalIsTheSameHoweverThePairsAreSplit`,
`test_thePaymentIsNoTermOfTheTally`); every count a public event
(`test_everyCountIsAPublicEventCarryingTheTally`); a process whole in the period of its
first counted seller (`test_aProcessCountedInAnEarlierPeriodAddsNothingLater`,
`test_aCountLandsInThePeriodOpenWhenItIsSubmitted`); periods by arithmetic
(`test_periodsAreArithmetic`, `test_noPeriodIsOpenBeforeGenesis`,
`test_accrualClosesAfterTheLastPeriod`); **one route-blind tally** — a count on the
direct path and one in a batch land in the same `tallyOf`
(`test_oneTally_aSellerOnBothRoutesCountsOnEach`);
the batch path's per-use gates, each a skip (`test_batch_aFirstUseAttributes`,
`test_batch_aSellerUseCountsUnderTheStoredAttribution`,
`test_batch_unseasonedSellerIsSkipped`,
`test_batch_unseasonedProcessDesignIsSkipped_butAttributed`,
`test_batch_anUnstakedSellerIsSkipped`, `test_batch_aRepeatIsSkipped`,
`test_batch_aLaterPeriodAddsNothingForAnEarlierPeriodsProcess`); and a process design
whose stake was withdrawn counting nothing more, on the direct path and in a batch
(`test_aWithdrawnProcessDesignCountsNothingMore`,
`test_batch_aWithdrawnProcessDesignIsSkipped_butAttributed`). Its registry double,
`test/helpers/MockProcessDesignStake.sol`, answers a withdrawn key as `KeyRegistry.standing`
does: registered, with `depositWithdrawn` true. The suite's period is the deploy's,
`365 days / 2`.
`RpgfMinterTest` exercises the minter against a counter stub: the share of a finalized
period's allocation (`test_paysEachProcessDesignItsShareOfTheRelease`,
`test_aSoleDesignerTakesTheWholeRelease`, `testFuzz_twoSharesSumToTheAllocationLessRounding`,
`testFuzz_splittingTheSameCountsPaysTheSame`), the release of a thirty-second of the
reserve left (the release tests `VERIFICATION_MAP.md` E-28 lists), finalization in order over closed periods
(`test_finalizeRunsInOrderOnlyOverClosedPeriods`), a withdrawn designer forfeiting the
reward, the designer-side membership gate (a non-member refused with `NotLiveMember`,
quoted zero by `claimable`, able to claim again once registered again), the designer of record
from the list of keys under the process design kind alone (`test_revertsWhenNotDesignerOfRecord`), once per process
design per period, and the allocation backstop. It also holds every field of `Claimed` and
`PeriodFinalized` (`test_finalizeAndClaimEmitEveryField`), a finalized period read back as
written (`test_aFinalizedPeriodReadsBackWhatWasWritten`), an open period refused before the
list or the claimant is read (`test_anOpenPeriodIsRefusedBeforeTheListOrTheClaimant`), and
a period with no use quoting zero for any list (`test_aPeriodWithNoUseQuotesZeroForAnyList`).
`RpgfIntegrationTest` proves the two
compose with NO stubs: a real bonded process resolves, its use is counted against the
real counter, the period closes, and the real minter mints real florins
(`test_aResolvedProcessBecomesAFlorinPayout`), an unseasoned process design earning
nothing (`test_anUnseasonedProcessDesignEarnsNothing`) and a later period releasing
from the whole reserve an empty period left (`test_aLaterPeriodReleasesFromTheWholeReserveLeft`).

Three suites take another suite's state, `setUp` and helpers without running its
tests again. Each such parent is split into an abstract fixture and its test contract,
and the child inherits the fixture alone: `BatchGasCeilingTest` inherits
`FigaroBatchVerifierFixture`, `BatchVerifierStepsWriteNoStorageTest` inherits
`OperationStreamVectorsFixture`, and `KeyWithdrawalRegressionTest` inherits
`RpgfIntegrationFixture`, each in its parent's file.

`WeirdTokenTest` hands `FigaroCore` the ERC-20 shapes beyond fee-on-transfer —
no return value, six decimals, an issuer blocklist, a rebase (at a multiplier other
than 1 the token rounds a transfer down, and the commit is refused as fee-on-transfer:
`test_rebasingToken_aCommitAtARebasedRateIsRefused`) — and
`FigaroBatchVerifierTest` the no-return and blocklist shapes on the batch
path (`DESIGN_DECISIONS.md` #9 owns what each shape means). `DeployWiringTest`
runs every deploy script as it would broadcast (devnet, mainnet, Sepolia, the Sepolia pair, the swap
coordinator and the token mints) and reads every immutable and genesis parameter back from the deployed
contracts: the reserve (equal to the florin's cap on the minter), the divisor, the period length and the seasoning against one schedule stated in the test, the address each
deployer nonce yields, and each contract's code against a redeploy with the stated arguments.
`ReentrancyAdversarialTest` hands the protocol a `MockReentrantToken` that
calls back mid-transfer, across `FigaroCore.commit`, `FigaroCore.resolveProcess`
and `FigaroBatchVerifier.settleBatch`; `WitnessSwapAndCommitCoordinatorTest`
does the same for `swapAndCommit`. Each test first sends the armed call from the
token outside any transfer, under a state snapshot, and asserts that it
succeeds: a second root order both parties signed for `commit`, the same
`resolveProcess` sent as the buyer through code at the buyer's address, the
same `settleBatch`, the same `swapAndCommit`. It then asserts that the same call
from inside the transfer reverted with exactly
`ReentrancyGuardReentrantCall()`, the token keeping the whole revert data, and
that the outer call completed exactly once. With the guard removed from the one
function, each test fails. `KeyWithdrawalReentrancyTest` and
`MemberWithdrawalReentrancyTest` hold the two registries' stake withdrawals,
which carry no guard: the inner call is the outer call's own bytes from the same
sender, and it reverts with exactly `AlreadyWithdrawn()` or `NothingPending()`,
since the state is written before the transfer; moving that write after the
transfer fails them.

`FigaroBatchVerifierTest` covers the batch verifier: the happy path
with value legs, a clause key nobody registered attested through a batch that
also carries a use, with the real list of keys wired to the counter: only the
counter reads it, nothing writes it, and the clause key stays unlisted
(`test_permissionless_anUnregisteredClauseKeyIsAttestedThroughABatch`); every
field of `BatchOperations` and `BatchSettled` in a batch of period 1
(`test_settleBatch_summaryEventsCarryEveryField`); a batch landing after the last
period, with no use and with a use the counter refuses as `AccrualClosed`
(`test_settleBatch_stillSettlesAfterAccrualCloses`); a batch proven for a passed
period skipped with the reason `PeriodMismatch(1, 0)`; a process design withdrawn
from the real list of keys skipped on the batch path
(`test_settleBatch_aWithdrawnProcessDesignIsSkippedOnTheRealRegistry`); public
values of any length but 288 bytes refused
(`test_settleBatch_revertsOnPublicValuesOfAnotherLength`), state-root
continuity, calldata-tamper reverts, and constructor guards; and the resolve authorized by the buyer's
wallet code (`test_settleBatch_walletCodeResolve_*`): with
`MockERC1271Wallet` etched at the buyer, code that validates the digest and
bytes resolves the process and pays out, code that refuses them or reverts
reverts the batch (`WalletCodeAuthorizationRefused`), and a buyer with no
code is refused (`BuyerHasNoCode`); and the attestation authorized by the
party's wallet code (`test_settleBatch_walletCodeAttestation_*`): code that
validates the bytes emits the `Attestation`, code that refuses them, reverts,
answers short or burns its gas reverts the batch
(`WalletCodeAttestationRefused`), a party with no code is refused
(`AttesterHasNoCode`), and two probes walk the gas limit down over a
validation of 4,000,000 gas, in the account's own frame and through
`MockDelegatingWallet` one frame below it, requiring that every batch that
lands carries the attestation. `OperationStreamVectorsTest` lands each
harvested stream, the wallet-code resolves and the wallet-code attestations
of both roles included, expecting each attestation's `Attestation` before the
Core's events. It refuses, deterministically and each by its own length check, every
kind of entry cut short or counting more than it holds, a wallet-code resolve listing
no order, an attestation under a third role
(`test_eachCutEntryIsRefusedByItsOwnLengthCheck`,
`test_aWalletCodeResolveListingNoOrderIsRefused_theSameEntryWithOneLands`), and a last
usage claim whose flag is beyond the two (`test_aUsageClaimWithAnUnknownFlagIsRefused`).
Its generator lists one to three orders in every resolve, as the proof program
requires. `BatchGasCeilingTest`
measures the wallet-code check (`test_Gas_settleStreamWalletCodeCheck`) and the wallet-code attestation entry (`test_Gas_settleStreamWalletCodeAttestation`), and a use's marginal
cost only over uses it reads back as counted (`test_Gas_settleUseMarginal`).
`BatchVerifierStepsWriteNoStorageTest` holds the premise under which
`certora/BatchVerifierStateRoot.spec` summarizes two steps of `settleBatch`:
through a test-only subcontract, `VerifierSteps`, it runs the operation
stream's walk over every harvested stream (asking and publishing) and the token
step, each under `vm.record`, and requires that
the verifier's address recorded no storage write.
`BatchVerifierNeverRegistersTest` watches every call a batch makes while it lands
and holds that none reaches a registry, read or write
(`test_theVerifierMakesNoCallToAnyRegistryReadOrWrite`).

`CoreBatchEquivalenceTest` is the model-based differential run behind
`VERIFICATION_MAP.md` § "E-13 — the two paths, operation by observable". It
replays every trace in `test/fixtures/tlc-traces.json`, which TLC writes by
simulating `formal/FigaroCore.tla` under `formal/MC.cfg`
(`bash scripts/export-tlc-traces.sh`, seeded, deterministic; 96 distinct
traces, 680 steps). Each trace runs from one snapshot through `FigaroCore` with
`AttestationCoordinator` and a `UsageCounter`, and through
`FigaroBatchVerifier` under `MockSP1Verifier` with its own counter. Batches
hold one to three steps, commits and resolutions never mixed. Both parties
attest on each new order, resolutions alternate the buyer's signature and its
wallet's code, and each resolution claims its root order's clause. Every wallet
and each contract's holding are held to the model (the Core after every step,
the batch path after every batch). The Core's cumulative value and active count
for each process are held to the model too. Every `OrderCommitted`, `OrderSeller`,
`OrderResolved`, `ProcessResolved`, `Attestation`, `ProcessAttributed` and `UsageRecorded` is held
to the other path, per kind and in order, each id checked against its own
domain. The batch's guest outputs are computed in the test from the guest's
rules. `EQUIVALENCE_BREAK=payout` moves one token of each batched buyer
payout to the seller and fails the run on tokens, which
`test_aBrokenPayoutDivergesOnTokens` holds. Mixing a commit and its resolution
in one batch, so that the guest's order lists a payout before the pull it
needs, lands as the Core does, because the verifier pulls before it pays
(`test_aBatchThatPaysBeforeItPullsLandsAsTheCoreDoes`). The run is
four tests (`_part1` to `_part4`), because one test's gas does not hold every
trace.

`WitnessSwapAndCommitCoordinatorForkTest` is the mainnet-fork parity proof for the
Permit2 witness digest: it needs `MAINNET_RPC_URL`, and without it `setUp`
reverts naming the variable, so every test FAILS (never skips, never silently
passes). It proves the `swapWitness` convention is accepted by the
canonical Permit2 deployment and that a substituted swap route is rejected by real
Permit2's own signature check — the one claim the mocked suite proves only against
our own digest reconstruction (`MockWitnessPermit2`). Its sibling contract in the
same file, `WitnessSwapAndCommitCoordinatorSepoliaVenueForkTest` (gated on
`SEPOLIA_RPC_URL`, and failing the same way without it), is the real-VENUE proof: the coordinator
drives the deployed Sepolia SwapRouter02 (the router the Sepolia swap
coordinator holds, `router()`, stated in `deployments/11155111.expected.json`) through the real WETH/USDC pool with `exactOutputSingle` calldata
built the documented way (the SDK's `SWAP_ROUTER_02_ABI` shape), proving the
allowance-pull composition end to end.

## Halmos (`test/`) — 5 harness files, 39 properties

Each harness carries one `check_reach_*` property: it sends, by a low-level call, the
commit, withdrawal, count or release its other properties rely on, and asserts that the
call succeeds and changes the state. Halmos counts a reverting path as no
counterexample, so without it a property whose every path reverted would hold
vacuously. The reachability checks, the rewritten Core conservation and buyer-dominance
properties, and the rewritten `HalmosUsageCounter` routes compile. All five
harnesses ran in the Halmos job of Foundry CI run 47009764299 (`gh run view
47009764299 --job 143924287800 --log`), head `90710ca72`: the six passes printed
9, 1, 9, 10, 2 and 8 passed, 39 of 39, with no failure and no timeout. `src/`,
`test/`, `foundry.toml` and `scripts/test-halmos.sh` are unchanged from that head
to this tree (`git diff --stat 90710ca72 HEAD -- src test foundry.toml
scripts/test-halmos.sh` prints nothing). Earlier, in the Halmos job of pull
request 407, the Core harness first found two counterexamples, neither reproduced
by a concrete run of its payment, then, with its premises stated in a loop, four
errors at Halmos's loop bound of 2 (`VERIFICATION_MAP.md` § 9 says what is known
of each). A harness states such premises without a loop. The wrapper runs every
pass whatever an earlier pass found, and exits non-zero at the end naming each
pass that failed.

| Harness | Properties | Key invariants |
|---|---|---|
| `HalmosFigaroCore.t.sol` | 10 | Token conservation as a property of the Core (its gain is exactly the parties' loss, and a funded third wallet that approved it loses nothing), bond amounts, resolution payouts, status transitions, buyer dominance (any caller but the buyer refused with `NotProcessBuyer`, the buyer's call accepted), monotonicity, `check_reach_aCommitSucceeds`, and two bounds: a high-`s` signature refused with `ECDSAInvalidSignatureS` (`check_aHighSSignatureIsRefused`), a bond above the balance refused (`check_aBondAboveTheBalanceIsRefused`). The commits run under two premises Halmos leaves open and the EVM gives: the parties are key wallets distinct from the contracts and the third wallet, and signatures are low-`s` |
| `HalmosMembersRegistry.t.sol` | 9 | The stake mechanics the designer-reward Sybil bound assumes: solvency, no stake recycling, de-surfacing at request, `liveSince` the stake's own start, the counter reads that gate, and `check_reach_aWithdrawalSucceedsOnceItsCooldownElapses` |
| `HalmosUsageCounter.t.sol` | 10 | The accrual arithmetic above the stake gate: direct-path monotonicity, `check_eachSellerOfAProcessIsOneCount`, `check_aUseCountsTheSameOnEitherRoute`, `check_thePeriodTotalIsTheSumOfTheTallies`, the open period by arithmetic, a wrong period rejected, isolation across process designs, `check_anAttributionIsWrittenOnceAndNeverChanges`, `check_seasoningReadAtTheCount`, and `check_reach_aUseCountsOnEitherRoute`. The direct route is `recordUse` itself, over a one-leaf provenance tree and a Core stand-in that reports every order resolved. Each one's statement: `VERIFICATION_MAP.md` § "9) Halmos symbolic testing — current posture". |
| `HalmosRpgfMinter.t.sol` | 2 | `check_aReleaseNeverPassesTheReserveAndNeverReadsTheAmountOfUse`: the release rule for every reserve, divisor, sum released and total tally; `check_reach_aPeriodWithUseReleasesTheRule` |
| `HalmosKeyRegistry.t.sol` | 8 | `HalmosKeyRegistry` — the stake machine of the one list of keys every kind is registered in, whose process design entries `RpgfMinter._isDesigner` reads: solvency under arbitrary interleavings by two registering wallets, full withdrawal, first-write-wins permanence, one-shot withdrawal, eligibility ends permanently at withdraw, cross-key isolation, cross-kind isolation over symbolic kinds, and `check_reach_aRegistrationAndItsWithdrawalSucceed`. Its mutation check is owed: `VERIFICATION_MAP.md` § 9 gives the one made on the harnesses that came before it. |

Run with `scripts/test-halmos.sh` (six passes, in `scripts/test-halmos.sh`). **Halmos does not model
`expectRevert`** — assert on a low-level call's own success flag instead. It
also needs the compiler AST, so a build made without it silently yields "no
tests found"; the runner's `forge build --ast` handles that, but a manual
`forge build` in between will overwrite the artifact and reproduce it. The
script fails any pass that prints "No tests", whatever halmos's exit code.

**A passing symbolic property can still be vacuous.** The two anti-recycling
properties are mutation-checked: a deliberate recycling bug in
`MembersRegistry.register` makes both produce counterexamples. Do the same for
any new property whose failure mode matters — "it proved" is not evidence that
it *could* fail.

## Certora (`certora/`) — 10 specs

Each `.conf` sets `rule_sanity: basic`, so every rule runs with its vacuity check. The Rules column counts the `rule` and `invariant` declarations of each `.spec` file.

| Spec | Rules | Covers |
|---|---|---|
| `FigaroCore.spec` | 9 | Status monotonicity, transitions, active count, buyer dominance, no double-commit, cumulative monotonicity, rootBuyer immutable, currency immutable, and a successful commit leaves the order it returns committed. |
| `FigaroCoreSums.spec` | 11 | The sums `FigaroCore` keeps, for every reachable state: the running total, the open-order count, the bonds held, and what a resolution pays (`VERIFICATION_MAP.md` § 10 lists each). Six invariants and five rules; the preservation through `resolveProcess` is bounded by the conf's `loop_iter`. |
| `AttestationCoordinator.spec` | 9 | Role-gate on `attestAsBuyer` and `attestAsSeller` (non-party reverts; success ⟹ caller is the commitment's buyer or seller; a `satisfy` twin shows each success reachable) + parametric Core-immutability (AC cannot change orderStatus or processes[]) + an attestation moves no token and writes no storage of the coordinator, the Core or a standard ERC-20 beside them (`anAttestationMovesNoTokenAndWritesNoStorage`). No on-chain clause-content validator — well-formedness is an off-chain concern. |
| `TokenOpsVerification.spec` | 9 | FigaroCore token-flow under one ghost balance per account for every token, amounts below 2^200: exact commit deltas (buyer/seller/Core), allowance-drain safety (∀ address), commit + single-order resolve conservation, single-order resolve exact payouts, each with buyer and seller two wallets; and the commit bonds and the one-order payout of one wallet that is both buyer and seller (two rules not yet run). A resolve of two or more orders is an argument in the spec, not a rule (`FigaroCoreSums.spec` bounds it at three orders). Generalizes Halmos root-only coverage to arbitrary sub-orders. |
| `FlorinToken.spec` | 7 | Supply cap, registered-cap bound, registered-cap monotonicity, renounce one-way latch (over every function but `registerMinter`), `registerMinter` reverts once the deployer has renounced, minter cap immutability, minter within cap |
| `BatchVerifierTokenOps.spec` | 4 | FigaroBatchVerifier's token step, `_executePositions`, alone, over two positions of any token addresses (each a standard ERC-20) and users, read through `certora/harness/FigaroBatchVerifierHarness.sol`'s `executePositions`: each user moves by payout−deposit, the verifier by the batch's pulls minus payouts per token, no other balance moves, and no payout asks the verifier for more than it holds once the batch's pulls are in (the two-pass order). The argument for longer lists is stated in the spec. Mutation-checked: all four, against five mutants over two runs (`VERIFICATION_MAP.md` §10). |
| `BatchVerifierStateRoot.spec` | 3 | FigaroBatchVerifier's state root chains: a resolved batch's `prevRoot` is the root the verifier held and its `newRoot` the root it leaves; each resolved batch advances `batchCount` by one; no other function moves either. So the `BatchSettled` events form one unbroken, gap-free chain from the initial root. Read through `certora/harness/FigaroBatchVerifierHarness.sol` (the contract plus a pure `decodedRoots` view over its own `_decodePV`), with `_executePositions` and `_walkOperations` summarized, since neither writes the verifier's storage. Mutation-checked: all three. A mutant writing `batchCount` inside the summarized `_walkOperations` survives the spec, since the summary hides the body; Foundry's `BatchVerifierStepsWriteNoStorageTest` checks that the two summarized steps write no verifier storage, and catches it (`VERIFICATION_MAP.md` §10). |
| `RpgfMinter.spec` | 25 | Finalization once, in order, over closed periods; one period's release a fraction of the reserve left, or nothing with no use; the allocations summed equal to what was released, never past the reserve and never falling; the release reading no amount of use; two periods finalized at once equal to one by one; minted at most allocated and never falling; a claim minting its share; only a live member who is designer of record of every process design named minted to; once per process design and period; duplicates refused; no claim while the period is open; `claimable`'s quote; only `finalize` and `claim` write. `loop_iter: 3`; the bounds are in `VERIFICATION_MAP.md` § 10. |
| `RpgfMinterAuthor.spec` | 1 | `RpgfMinter._isDesigner` as written — what `RpgfMinter.spec` summarizes to a ghost: true exactly when the list of keys' `standing` under the process design kind names the account as a non-zero `registeredBy` with the stake not withdrawn. Read through `certora/harness/RpgfMinterAuthorHarness.sol` (the contract plus a view calling `_isDesigner`) against `certora/harness/AuthorRegistryMocks.sol` (one getter contract shaped like the list of keys' `bindings`). Compiled without via-IR; the reason and the run are in `VERIFICATION_MAP.md` § "10) Certora formal verification — current posture". |
| `SwapCoordinatorTokenOps.spec` | 1 | `WitnessSwapAndCommitCoordinator` keeps no token: on every completing path of `swapAndCommit`, linked to `FigaroCore` and to the Foundry stand-ins for Permit2 (`MockWitnessPermit2`) and the swap venue (`MockSwapVenue`), a coordinator that starts holding none of either token holds none after the call. From a non-zero start the rule does not hold: the coordinator sweeps its whole input-token balance. The three `_fund` entries of `certora/token-ops.inventory` cite this rule. Its run is in `VERIFICATION_MAP.md` §14. |

Run with `./scripts/test-certora.sh` (all ten, in the script's order) or `./scripts/test-certora.sh <Spec>` (the named ones); it needs `CERTORAKEY` and never runs in CI. Before it dispatches any spec, the script fails when a named spec has no `certora/<Spec>.conf`, so a spec that cannot run is a failure, never a skip. `CERTORA_WAIT=1` blocks until the cloud verdict. `./scripts/test-certora-mutants.sh` is the mutation check of the two batch specs: seven mutants of `FigaroBatchVerifier.sol`, each made in a temporary copy, one cloud job each, and the run passes only when each mutant fails exactly the rules the script names (`--make-only` makes the mutants and prints each diff, with no key). The last run of each spec, with its job id: `VERIFICATION_MAP.md` § "14) Component status matrix".

Companion: `certora/token-ops.inventory` — declarative inventory of every ERC20 transfer call site and every Permit2 pull (`permitTransferFrom` / `permitWitnessTransferFrom`) in `src/`; `scripts/lint-token-ops.sh` (lint-staged on any staged `.sol` or on the inventory, and the prelude of `./scripts/test-certora.sh`) fails a commit that adds a transfer call without an inventory entry.

## Echidna — 2 harnesses, 15 properties

| Harness | Properties | Path |
|---|---|---|
| `EchidnaFuzzer` | 8 | `src/echidna/EchidnaFuzzer.sol` — `FigaroCore`: eight properties, from solvency to `echidna_valid_calls_land`; what each asserts, and the invariant it holds, is in `VERIFICATION_MAP.md` § 8 |
| `EchidnaFlorinToken` | 7 | `src/echidna/EchidnaFlorinToken.sol` — FlorinToken: the supply cap, the renounced deployer, the minter caps, the zero address refused as a minter and as a recipient, and the supply equal to the balances; each property is stated in the harness, and its run is in `VERIFICATION_MAP.md` § 14 |

The changed properties compile and pass `test/echidna/EchidnaHarnessesLiveTest.t.sol`.
They passed under Echidna and Medusa at `90710ca72`, and under Medusa again in
`medusa-dispatch.yml` run 48588468454 at `e4ea44e53` (`VERIFICATION_MAP.md` § 14).

`src/echidna/EchidnaToken.sol` is not a harness — it is the minimal ERC-20 the `FigaroCore`
harness fuzzes against (`EchidnaFuzzer.sol` imports it); it declares no `echidna_` properties.

## Medusa — the 2 Echidna harnesses, the same 15 properties

Medusa (coverage-guided, beside Echidna) runs `EchidnaFuzzer` and `EchidnaFlorinToken` with the
same `echidna_` properties, actors and sequence length as `echidna.yaml`; `medusa.json` is its
config. Pass 1 runs 900s, Pass 2 300s; the coverage reports land in `medusa/corpus/coverage/`.
Run with `scripts/test-medusa.sh`. Success: no property listed as failed.
`.github/workflows/medusa-dispatch.yml` runs the same script on GitHub, started by hand at a
commit its input names.

## cargo-fuzz (`fuzz/prover/`) — 1 target

A crate outside `prover/`, with its own workspace and lock, that reaches `prover/lib` by path, so
the proof program's bytes and its key do not move.

| Target | What it holds |
|---|---|
| `operation_stream` | `decode_operation_stream` over any bytes: no panic, and every stream it accepts re-encodes through `encode_stream_parts` to the same bytes |

Run with `cargo +nightly fuzz run operation_stream --fuzz-dir fuzz/prover -- -max_total_time=600`.
Seeds: `python3 -I fuzz/prover/seed.py` writes the streams in
`test/fixtures/operation-stream-vectors.json` into `fuzz/prover/corpus/`. A crash is saved under
`fuzz/prover/artifacts/`. Success: the run ends on `Done N runs`, with no crash file.
`prover-ci`'s job "cargo fuzz (operation stream decoder)" runs the same target on each push and pull
request its path filter admits, for 300 seconds, on the nightly and the `cargo-fuzz` version its `env` pins, after the same
seeding, and fails when the log holds no `Done N runs` line or a crash input is saved.

## Kani (`formal/kani/`) — 6 proof harnesses

A crate outside `prover/`, its own workspace and lock, depending on `prover/lib` by path.
It proves the bond and payout arithmetic of the guest's mirror of the Core:
`bonds_are_exact_or_overflow` (`kernel::commit_bonds`, each party's bond exactly),
`payouts_are_exact_or_overflow` and `one_order_conserves_its_bonds` (`kernel::resolution_payouts`),
`a_process_conserves_its_bonds` (two orders of 256-bit payments, payouts summed against the bonds),
`a_three_order_process_conserves_its_bonds` (three orders, each payment below 2^64), and
`resolved_running_total_is_the_exact_sum` (`operation_stream::resolved_running_total`). The harnesses
call the bond formula `apply_commit` itself calls. The netting in `TokenTracker` is private to
`kernel.rs`, so no harness outside the crate reaches it. Run with `cd formal/kani && cargo kani`. Success: every harness
`VERIFICATION:- SUCCESSFUL`.

## TLA+ (`formal/`) — 70 invariants and 5 action properties across 5 models in 9 configurations, each configuration's type invariant counted, and 6 corollaries the configurations evaluate but do not count (FigaroCore 7, and 2 type corollaries + FlorinToken 8, and 1 corollary + WitnessSwapAndCommitCoordinator 10 + ResolutionUniverses 19, and 3 type corollaries, with 3 action properties + RelayState 8 with 2 action properties + its deferral 10 + its resolve authorization 3 + its attestation authorization 2, `RTypeOK` and `OnlyPartyAttests`, `formal/RelayStateAttest.cfg` + its isolation 3, `ITypeOK`, `HonestNeverDroppedForAnother` and `IsolationBounded`, `formal/RelayStateIsolate.cfg`)

`scripts/test-tla.sh` runs one TLC pass per configuration, plus the
reachability witness after pass 9, and fails unless that witness is reported
violated. Java 11+ and `formal/tla2tools.jar` are its prerequisites
(`docs/VERIFICATION_MAP.md` § "13) How to run verification (repeatable)").

| Pass | Model + configuration | Run time |
|---|---|---|
| 1 | `FigaroCore.tla` + `MC.tla` / `MC.cfg` | 7–19 minutes (`formal/README.md`) |
| 2 | `FlorinToken.tla` + `FlorinToken.cfg` | — |
| 3 | `WitnessSwapAndCommitCoordinator.tla` + `.cfg` | ~3–4 min |
| 4 | `ResolutionUniverses.tla` + `.cfg` | not measured on this model: a reduced configuration of its form before the tally took 12 min 17 s, and the shipped one is larger |
| 5 | `RelayState.tla` + `RelayState.cfg` (`Spec`) | under four minutes |
| 6 | `RelayState.tla` + `RelayStateDeferral.cfg` (`DeferSpec`) | about 21 minutes |
| 7 | `RelayState.tla` + `RelayStateResolve.cfg` (`ResolveSpec`) | under a minute |
| 8 | `RelayState.tla` + `RelayStateAttest.cfg` (`AttestSpec`) | — |
| 9 | `RelayState.tla` + `RelayStateIsolate.cfg` (`IsolateSpec`); then the witness `RelayStateIsolateCap.cfg` | seconds |

`ResolutionUniverses.cfg` carries two named assumptions; setting either to
FALSE is an experiment that must fail, never a regression of the suite. What
each model holds, its mutation checks and its witnesses are in
`docs/VERIFICATION_MAP.md` § "7) TLA+ formal models — current posture"; the
last recorded state counts of every pass are in its § "14) Component status
matrix".

## Lean 4 (`formal/lean/`) — the equilibrium, machine-checked

`FigaroEquilibrium.lean` closes the one step no model checker can express —
a rational agent CHOOSING. Over the exact payoff table the TLA⁺ invariants
pin to the shipped `FigaroCore` (`DeterrentEscrowMagnitudes` / `SettledNetPositions`),
it proves: `buyer_resolves` (post-performance, resolving strictly beats
withholding, unconditionally), `seller_performs` (performance is the strict
best response given resolution, at every feasible retention `r ≤ Gᵢ`),
`deterrent_gap` (`Δᵢ = Pᵢ + Gᵢ ≥ 2Pᵢ`), `holdout_when_dead` (the honest
conditionality — cooperation is a best response GIVEN the others perform,
never a dominant strategy), and `Chain.cooperation_is_equilibrium` (the
N-party chain: no unilateral deviation profits at any position, with the
inclusive accumulator `Gᵢ = ∑_{j≤i} Pⱼ` derived, not assumed). Dependency-free
by design: core Lean 4 + `omega`, no Mathlib — `lake build` from
`formal/lean/` needs no network beyond the pinned toolchain; `sorry`-free
(`#print axioms` shows `propext` and `Quot.sound`, and `Classical.choice` for the
margin result `deterrent_gap`). Optional
credibility asset, not release path.

The same `lake build` checks the data lemmas, three files:

| File | Lemma | The code it models |
|---|---|---|
| `FigaroKeccak.lean` | none: the 32-byte word and `CollisionIn` | keccak as a parameter |
| `FigaroMerkle.lean` | `merkle_binding`, `clause_binding` | the agreement and process design trees: `sdk/src/agreement.ts` (`hashPair`, `buildMerkleRoot`), OpenZeppelin `MerkleProof.verify`, `CommitmentTypes.clauseLeaf`, `prover/lib/src/merkle.rs` |
| `FigaroStateTree.lean` | `state_tree_update` | the proof program's state tree, `prover/lib/src/state_tree.rs` |

What each lemma states, and why its collision disjunct holds of keccak256
and not of every function, is owned by `formal/README.md` § "The data
lemmas (Lean)". What each lemma leaves out (completeness, the topology leaf
under `clause_binding`), its axioms, its mutation checks and its last run are
owned by `docs/VERIFICATION_MAP.md`: the Lean row of § 0 and the two rows of
the modeled trees in § 14. The two places where the state tree's model
departs from the code are stated in `FigaroStateTree.lean` itself. The
harnesses that hold completeness for the code are the merkle parity suites
(`sdk/tests/merkleParity.test.ts`, `MerkleParityTest`,
`prover/lib/tests/merkle_parity.rs`) and the state tree's Rust tests; the
shared vectors (`test/fixtures/merkle-vectors.json`) tie the three codebases
to each other. No vector runs in Lean, and the models are transcribed from
the code by hand.

## Rust — the proof apparatus (`prover/`)

`cargo test` from `prover/` — four crates, one suite. Prereq: three of the four
(`figaro-prover` — the SP1 guest at `prover/program` — plus `figaro-prove-test`
and `figaro-sequencer`) need the SP1 toolchain (`cargo prove`) to build; without
it, `cargo test -p figaro-kernel` runs the host-only crate,
the subset `prover-ci`'s `test` job runs; its `sp1` job runs the other three on
every pull request and every push to main, path-filtered, and on dispatch (it carries
no condition: the `sp1` job in `.github/workflows/prover-ci.yml`; pull request run 47110270067 ran
it). The crates: `figaro-kernel` (frozen Foundry parity vectors for commit/resolve;
the transition replay — `prover/lib/tests/transition_vectors.rs` replays
`test/fixtures/kernel-transition-vectors.json`, harvested from the live `FigaroCore`
by `KernelTransitionVectorsTest`, and asserts every id, bond, payout,
accumulator and active count, and that the guest's witnessed run
(`apply_guest` on `guest_input`) reaches the native run's public values in
every scenario, refuses a witness that leaves out an entry the batch reads
(`UnwitnessedKey`) and one whose entry the tree does not hold; the batch state
tree (`prover/lib/tests/state_tree.rs`, `prover/lib/src/state_tree.rs`) —
hand-computed root vectors, a refusal test for each check the root alone does
not give (a present leaf read as absent, a leaf off its position in both
relocation forms, an absence proof for a present entry, a wrong value, unsorted
or doubled entries, a node at a witnessed position, a descend past the last
bit, a short or surplus proof, a removed leaf), a property test that the
descent reaches the root of the true post-state over random histories, and
one that mutates honest proofs at random and requires every accepted one to
reach it; the guest's cycles beside a growing stored state
(`prover/script/examples/guest_cycles.rs`, a measurement and no test: `cargo run --release --locked -p
figaro-prove-test --example guest_cycles`; the measured counts are `SCALING_STRATEGY.md`'s); the three packer vectors (`packers.rs`) and the
Merkle leg of the agreement-tree lock (`merkle_parity.rs`), both asserted on
the Solidity side too +
the witness-gate suite in `parity.rs`: a seller's and a buyer's attestation
accepted on the leaf's inclusion
(`a_seller_attestation_is_accepted_on_the_leaf_s_inclusion`,
`a_buyer_attestation_is_accepted_on_the_leaf_s_inclusion`), and refused on a
wrong `clauseDataHash`, a wrong inclusion proof, a wrong signer or a resolved
order; the provenance-leaf attestation accepted on inclusion alone and refused
on an uncommitted leaf (`usage.rs`); the attestation lock —
`prover/lib/tests/attestation_vectors.rs` submits the arguments
`AttestationVectorsTest` ran on the live coordinator, recorded in
`test/fixtures/attestation-vectors.json` (`HARVEST_ATTESTATION_VECTORS=true`
regenerates it), as batched attestations and asserts each event
encodes to the coordinator's topics and data
(`a_batched_attestation_emits_the_coordinator_s_event_bytes`); the
usage bridge in
`prover/lib/tests/usage.rs` — a first order's claim with its provenance names its process
design (`a_first_order_s_claim_with_its_provenance_names_the_process_design`), a provenance
on any other order refused (`a_provenance_on_an_order_that_is_not_the_first_is_refused`), a
claim without one naming no process design, an unresolved or unknown order refused, a
provenance naming another agreement or process design refused, and refused under any key but
the guest's own constant, which the usage hash commits, since no batch input names one
(`a_provenance_opens_only_under_the_guest_s_provenance_key`,
`the_usage_hash_commits_the_guest_s_provenance_key`, blind audit F-7); one use per
(process, seller) in a batch (`a_claim_given_twice_in_one_batch_is_one_use`, two orders of
one seller one use), the attributing use first (`the_attributing_use_comes_before_the_seller_uses`),
a claim presented again in a later batch yielding the same use (the counter's
`sellerCounted` skips it), claims moving no state root, and the usage-hash vectors (each use
`processDesignHash ‖ processId ‖ seller`) asserted verbatim on the Solidity side; bincode roundtrips
fence the SP1 stdin landmines; `recover_signer` refuses the high-s twin `(r, n − s, v')` of a valid
signature as `InvalidSignature`, as `ECDSA.recover` refuses it,
`signature_malleability.rs` `recover_signer_refuses_the_high_s_twin_of_a_valid_signature`), `figaro-prover` (the SP1 guest program itself,
exercised through the next crate), `figaro-prove-test` (SP1 mock-executor guest tests — the guest's committed
bytes must equal the host's `PublicValues.abi_encode` byte-for-byte — the exact
words the on-chain verifier hashes against the proof's digest — and decode back
field-for-field against the host's run (`apply_batch_with_state`); in-VM rejection of a witness whose
leaf the agreement does not hold
(`guest_program_rejects_a_witness_whose_leaf_the_agreement_does_not_hold`);
the guest on SP1's patched `ecdsa`/`k256` aborts on the high-s twin of the canonical
batch's buyer signature, which on the host recovers the same buyer
(`guest_program_rejects_the_high_s_twin_of_the_buyer_signature`); `SP1_REAL_PROOF=1` generates + verifies a real local Core proof;
`prover/script/tests/clause_keys.rs` canonicalizes every `clauses/*.json` without its
`block` and asserts it hashes to the SDK's key in `test/fixtures/clause-keys.json`),
and `figaro-sequencer` (mempool runs the mirror's own witness gate at the
door, admitting an attestation whose leaf opens and refusing a `clauseDataHash`
the agreement never committed
(`mempool_attest_with_another_clause_data_hash_does_not_take_the_slot`); a body in
a retired witness shape is refused at the door and logged by its status alone
(`an_attestation_in_another_witness_shape_is_refused_without_logging_its_values`); a dedup slot belongs to the submission that will be accepted — a
stranger's resolve, the buyer's signature over another order list or another
cumulative value, and an
attestation with another `clauseDataHash` each leave the real one queued; the state store — the kept state
survives a restart with its root, a batch's state is held across a crash
before its receipt and for as long as the batch can land, a held root is not
replaced, a damaged state file or journal is refused, a verifier root the
relay does not hold finds nothing, and the relay serves no state
(`the_relay_serves_no_state`); a batch takes at most `MAX_BATCH_OPS` and the
gas of its `settleBatch` call is planned to fit the block from the batch's own execution (`gas.rs`,
the newest operations given back when it would not); a
wallet's tokens are allocated across a batch's commits; an attestation's
spec hash is the registry check's input; assembler fixpoint filtering incl. the resolve-closes-the-evidence-window
property and the three crafted streams — a bond committed twice, in one batch
and across two; a resolve that omits an order; a resolve replayed in its own
batch and in the next — each dead-lettered with the mirror's own reason while
the honest ops still form the batch; the submitter's signing key is required,
unset or blank refuses at startup; the funding gate — both balance and
allowance cover the bond, a commit the chain cannot be asked about is dropped
conservatively, no verifier means no reads; the re-queue cap dead-letters an
op after the third transient failure and a fresh admission starts it over;
a batch the chain refuses naming nobody, run against the chain double
(`rpc_double.rs`), dead-letters the offender alone while every honest
operation lands, and dead-letters each of four operations that all revert
alone, under the split budget; two offenders in a batch of 100 are each
isolated within the budget, past it a set refused again is dead-lettered
unattributed with an `ISOLATION CAP` reason, and an isolated set is drained
alone ahead of the queue; the `settleBatch` call is sent with gas headroom over the
node's estimate, capped at the batch's own ceiling, so a `settleBatch` call whose wallet code costs
more at inclusion lands; a node's estimate above that ceiling is refused before
anything is sent, as a deterministic refusal that names nobody; code or a token that burns the
gas the verifier forwards costs the relay no more than the batch's own ceiling, never the
tick's budget, while a batch in a token whose transfer costs twice the planned one lands
(`a_batch_whose_code_burns_the_forwarded_gas_costs_the_relay_no_more_than_its_own_ceiling`,
`a_batch_in_a_token_costing_twice_the_planned_transfer_lands`); what a refusal leaves to retry keeps the batch's
order; a refused batch of claims alone is recorded with the chain's refusal;
`/status` counts the operations waiting in the isolation; an operation past
`MAX_ISOLATION_ROUNDS` fresh isolations is dead-lettered;
HTTP API incl. the per-address submit rate limit (`429`, another address
still served) and arrival-order draining across clients; mempool→assemble→mirror→advance pipeline; and the operation stream a batch
publishes — the relay's own replay, `rebuild_from_chain` against the RPC
double, lands on the root the batch committed
(`the_state_behind_the_verifiers_root_is_rebuilt_from_its_logs`), and a
two-order resolve, whose signed value only the decoder's sum of the listed
payments recovers, lands too
(`a_two_order_resolve_is_rebuilt_from_its_stream_to_the_batch_s_root`);
the rebuild from the chain refuses a reorg between the log read and the `stateRoot()` read, replays a
batch on each side of a log-query boundary exactly once, and refuses a
`BatchOperations` without its `BatchSettled` naming the batch: the tests
the blind audit found missing, and the informed audit's test that the rebuild
refuses missing logs, which found an unpaired `BatchOperations` dropped
silently and refused only later under another reason, now refused by name).

`sdk/tests/batch-e2e.test.ts` is the cross-language lock: TS signs + builds
an attestation's witness (the clauseData hash and the inclusion proof, as the
coordinator takes them), the Rust sequencer binary proves + submits, the Solidity
verifier checks the hashes on a live Anvil — value
legs asserted from the chain. Between its two batches the test starts a relay
that holds no state, which must refuse to start; starts a second relay with
`REBUILD_FROM_CHAIN=1`, which must rebuild the state behind the verifier's root
from the verifier's logs; and restarts
the relay that built the first batch, which must resume on its kept state and resolve the
second. The verifier is deployed with the fingerprint
the binary itself reports (`sequencer --vkey`), so the sequencer's startup
comparison against `programVKey()` runs for real. Its last case is the batch
design's pass test, the equivalence of batch and Core: a third order committed in a batch, every relay stopped and every
state file deleted, the buyer's own call to `proveAndSettle`
(`@figaro-protocol/sdk/relay`) starts a relay with nothing, which rebuilds the
state behind the verifier's root from the chain alone (`REBUILD_FROM_CHAIN=1`),
the buyer's signed resolve pays out through it, and the verifier's
`OrderCommitted` and `OrderResolved` events name the order. A further case
points `proveAndSettle` at a contract that is no batch verifier: the relay
refuses to start, the call rejects with the relay's own output, and no batch
lands. It is one of the SDK's seven chain files (`sdk/vitest.chain.config.ts`
`CHAIN_TEST_FILES`), which `npm test` leaves out and `npm run test:chain`
runs; with no Anvil reachable or no relay binary built, the file fails at
collection naming what is missing, and never skips (`sdk/tests/batchHarness.ts`).
`prover-ci`'s `sp1` job starts the Anvil, builds the binary and runs the seven
files, one `npm run test:chain` process per file. The same test, after the
batches land, reads the verifier's real events back through the SDK's readers
(`fetchCoreEvents`, `fetchProcessesResolved`, `fetchRunningTotal`,
`fetchAttestationRecords`), so a reader that decodes a shape the verifier
does not emit fails there.

`sdk/tests/direct-readers-e2e.test.ts` does the same for the direct path and
the designer rewards, with no relay. On the Anvil at `ANVIL_URL` it deploys
the Core, the coordinator, the list of keys, the members registry, the
counter, the florin and the minter from out/, and runs one process of two
orders. It holds the signer gate's bond figure to what `FigaroCore.commit`
pulls on the second order, where the payment (200) and the running total
(500) differ; it reads the Core's, the coordinator's and the registries'
logs through `fetchCoreEvents`, `fetchRunningTotal`, `fetchProcessesResolved`,
`fetchAttestationRecords` and `fetchDiscoveryEvents`; it counts both sellers
and reads `UsageRecorded` and `ProcessAttributed` through `fetchUsageRecords`,
`fetchProcessAttributions` and `computeUsageAccruals`; then it moves the
clock past the period, finalizes it and claims, and holds `PeriodFinalized`
read through `fetchPeriodFinalizations` to the SDK's mirror of the release
rule (`finalizeRpgfPeriods`) and `Claimed` to the whole allocation. Every
expected figure is worked by hand in the file.

`sdk/tests/token-report-e2e.test.ts` reads the repository's mock tokens
through the token report (`readTokenReport`) on an Anvil it starts itself on
port 18575 and stops after. It deploys `MockERC20`, `MockERC20FeeOnTransfer`,
`MockERC20Blocklist` and `MockERC20Rebasing` from out/, and holds that the
plain token and the rebasing token have no property, that for the token that keeps a part of each transfer the
`transferFrom` leg is a fact and its `transfer` leg nothing, that the
blocklist token's `blocked(address)` and `setBlocked(address,bool)` are
guesses with the view's answer for the holder, and that the part kept is not
determined once the holder is blocked. A plain token whose EIP-1967
implementation storage key Anvil sets to the blocklist token holds the key as
a fact and the blocklist found in the implementation's code. No mock pauses,
so `paused()` is held by the stub node of `sdk/tests/tokenReport.test.ts`
alone.

`sdk/tests/batch-revoke-e2e.test.ts` drives the relay's deterministic-revert
arm on the same harness (`sdk/tests/batchHarness.ts`, which both files share):
two commits from one buyer with two sellers form one batch; one seller revokes
its allowance after the funding check and before the send; the batch is
refused, the revoker's op is dead-lettered alone and the other lands in the
next batch — the balances, the one `BatchSettled` and the per-order answers
read from the chain, the dead-letter count and its reason from `/status`.
A chain file, like the batch test; `prover-ci` runs both.

`sdk/tests/batch-accrual-skip-e2e.test.ts` drives a use the counter leaves
uncounted to a later batch that counts it, on the same harness with two
periods: the relay assembles a resolve and its usage claim in period 0, the
test holds the batch's transaction in the mempool and mines it after period 0 ends, so the
counter refuses the call whole and the verifier lands the batch with
`BatchAccrualSkipped`; `fetchSkippedBatchUses` reads the claim back from the
verifier's logs, the claim is sent again, and a later batch's use stands in
`UsageCounter.tallyOf` for period 1, with nothing in period 0. Its second
case withdraws a process design's stake from the list of keys before the
claim of a process that names it: the relay keeps the claim that attributes
the process, the counter writes the attribution and counts nothing, and the
same claim sent again is dropped by the relay on the list's own answer, the
drop and its reason read from `/status`. Its third case lands a batch after
the last period closed: the counter refuses with `AccrualClosed`, and
`fetchSkippedBatchUses` hands that reason on as the counter gave it. It moves the
chain's clock, so it starts an Anvil of its own on port 18555 and never runs
on a shared chain. A chain file, like the batch test; `prover-ci` runs it
beside the other chain files.

`frontend/tests/e2e/batch-events.devnet.spec.ts` is the app's end of the same
path: it starts the built sequencer with nothing (`REBUILD_FROM_CHAIN=1`)
against the DEVNET's own verifier (the devnet pins that binary's guest,
`scripts/deploy-local.sh`), commits one order through it as an agent would
(`SequencerClient`), waits for the batch, reads the verifier's `stateRoot()`,
both parties' balances and the verifier's `OrderCommitted` (its seller,
payment and running total) out of band, then the `Attestation` (attester,
clause, stage and fingerprint), `OrderResolved` and `ProcessResolved`, then
opens `/audit/view` with no relay endpoint anywhere and asserts the order
renders from chain events, its signatures "Proved in a batch", bound to the
batch the chain names. After the batched resolution the seller splits part of
its payout to two recipients on its order page, through a payout-routing
stand-in the spec deploys and the seller names in the panel, and the spec reads both recipients' balances and the seller's from the
token. Every batch act is signed in Node, beside the page, by wallets derived
from the spec's name, so no other spec moves the balances it reads. It is in
the `devnet-relay` Playwright project, and with no relay binary
built it fails naming the binary (`requireRelayBinary`, `frontend/tests/e2e/relayProcess.ts`),
never skips; the full scope of `Devnet E2E CI` builds the binary and runs the project.

`frontend/tests/e2e/relay-transport.devnet.spec.ts` is the same path with every
act in the app's UI. It starts the relay the same way (`frontend/tests/e2e/relayProcess.ts`
`startRelay`, which `batch-events` shares), publishes a single-order assembly,
and registers a seller whose binding declares both paths and whose profile
names the relay among its services. The buyer picks the batch path at
checkout, the seller accepts on `/orders`, attests on `/orders/view`, and the
buyer resolves there. Each act goes to the relay the page found in the
profile and checked against the chain. The spec reads the bonds' allowances
to the verifier, the verifier's `OrderCommitted`, `Attestation`,
`OrderResolved` and `ProcessResolved`, the silence of `FigaroCore` and the
coordinator, and the buyer's, the seller's and the verifier's token balances,
out of band, and after the resolve it reads the order page as completed. Same
project, same failure without the binary.

`frontend/tests/e2e/batch-process.devnet.spec.ts` drives a process of two
orders on the batch path through the UI. A designer publishes a two-order
process design on the canvas; the lead seller binds it and designates a
co-seller for the sub-order. The buyer picks the batch path and signs both
orders, each seller accepts on its own `/orders` page, the lead seller and
the buyer each attest on the order page, and the buyer resolves there. The
spec moves the chain's clock past the counter's seasoning time before the
resolve, so the usage claims the page sends after the batched resolve are
counted. Out of band it reads both orders' `OrderCommitted`, every bond and
payout, both attestations, `ProcessResolved`, the counter's `UsageRecorded`,
`ProcessAttributed` and `tallyOf` against the gates `usageGates` reads, and
the absence of `BatchAccrualSkipped`. It reads the order page and the data
explorer's overlay row for the probe clause, which is attested on the batch
path alone. Past the period's end the designer claims on `/rewards`, and the
florins minted equal the share `expectedClaimShare` computes from the
minter's and the counter's reads. Same project, same failure without the
binary.

## Frontend Vitest (`frontend/tests/`) — 2 tiers

**The marketing bundle holds no wallet code.** `scripts/check-marketing-bundle-no-wallet.mjs` reads a production build. It takes the routes from each page's `page_client-reference-manifest.js` under `frontend/.next/server/app/`, whose path names the page's route groups, and the chunks from what each page asks the browser for: every `static/chunks/….js` its prerendered HTML names, in a `<script src>` or in the flight payload (one HTML file for each generated parameter of a dynamic route). Next's per-page lists are not read for the chunks: a page's list joins those of every layout at its path with the route groups removed, so a marketing page's list also holds the `(app)` and `(tools)` layouts' client components. In the chunks of every `(marketing)` route it searches for markers of wagmi, its connectors, EIP-6963 discovery and viem's wallet client (error names and string literals that survive minification). The word WalletConnect is no marker, since it is in viem's RPC error classes, which a public client carries; the QR connector's marker is the storage key of the visitor's project id (`figaro.walletconnect-project-id`, `lib/shared/walletConnectSetting.ts`), which its loader reads, so a marketing route that carries the loader carries the key. It first searches the chunks of every `(app)` and `(tools)` page and fails when a marker appears in none, so every marker is one that can fire. It exits 1 and names the route and chunk on a hit, and on a marketing route with no HTML. `--self-test` runs it against fixture builds (a clean one, one whose marketing HTML names a chunk with a marker, one with no witness, one with a marketing route and no HTML) and passes only when the verdicts are 0, 1, 1 and 1. It sees what `frontend/tests/lib/marketingWalletScopeFileLevel.test.ts` cannot: a computed `import()`, a package that bundles wagmi undeclared, and a client component that a marketing layout and a wallet layout both import directly, which Next lists on the marketing page with the wallet layout's chunks (so the `(app)` and `(tools)` layouts mount `components/shared/WalletTierFooter.tsx`, never `Footer` itself). CI runs it after the production build (`.github/workflows/frontend-ci.yml`); by hand, run it after `cd frontend && npx next build --webpack`.

`npx vitest run`. UI logic that needs neither a chain nor a real browser.
The census is the directory listing (`ls frontend/tests/{components,lib}` —
derived, never a stored count). Pre-commit runs the slice a staged file reaches:
`vitest related` over staged files under `frontend/{app,components,lib,tests}`, never an e2e spec), so a source change
that empties a fixture fails before the push rather than in Frontend CI.

- **Component tier** (`tests/components/`) — React Testing Library:
  `Header`, `MobileNav`, `CapabilityRail`,
  `TokenAddressInput`, `TokenApprovalFlow`, …
- **Lib tier** (`tests/lib/`) — pure-client unit tests: commitment
  preparation + stores, clause-spec source, discovery +
  catalog pipeline, IPFS service, geocode, and the rest —
  the directory listing is the census, never this prose.

The shared setup (`frontend/tests/setup.ts`) stands in for `wagmi` in every file
that does not stand in for it itself. Its `useAccount` answers as wagmi does with
no wallet connected: no address, `isConnected: false`. A test that means a
connected wallet says so with `connectUnitWallet(address)`
(`frontend/tests/support/unitWallet.ts`), and the setup disconnects it after each
test (`frontend/tests/lib/unitWalletState.test.tsx`). The setup also approves the
signing modal for every test, in a `beforeEach` that imports the module only
then, so a file's stand-in for the public client reaches the chain's clock
the commitment's deadline is read from; a test of the modal sets its own mode
in its own `beforeEach`.

**The paper PDFs** (`frontend/scripts/build-paper-pdfs.mjs`, FRONTEND.md §
"Static export") have two checks. `frontend/tests/lib/paperLatex.test.tsx` (lib tier)
renders the real `PaperLayout` and `Math` to static markup and asserts the
HTML → LaTeX conversion of `frontend/scripts/paper-latex.mjs`: each formula's TeX taken
verbatim from KaTeX's annotation (inline `$…$`, display `\[…\]`), entities and
LaTeX specials, sections, run-in headings, lists, tables, figures, the
preprint header, and the references with their URLs. `npm run
check:paper-pdfs` (`frontend/scripts/check-paper-pdfs.mjs`, after a build) reads every
built PDF's text layer with pypdf (`python3 -I`) and fails unless every inline
formula sits in its sentence: the transaction-scoped-institutions §2 ("the
buyer bonds twice the payment") and §5 ("Market with a court") sentences
quoted in order, every inline `<Math>` of every paper found between the
page's own words before and after it (never side by side — a formula-shaped
hole — and never missing; a formula beside another formula or at a block
edge has no sentence text to anchor and is counted, not checked), and no
". :"-style punctuation gap the page does not itself write.

The hash- and wire-load-bearing choreography suites live with their code in
`sdk/tests/` (`npm --prefix sdk test`): agreement/assembly projection, the
assembly→orders walk, checkout planning + sub-order pricing, the handoff
ECDH, and the commitment envelope — several pinned byte-exact to
`sdk/tests/fixtures/promotion-golden-vectors.json` (`HARVEST_GOLDEN_VECTORS=1` in
`frontend/tests/lib/promotionGoldenVectors.test.ts` regenerates them, legitimate
only before a move).

**EIP-712 parity — the unconditional cross-language lock.**
`sdk/tests/eip712Parity.test.ts` freezes SDK-computed EIP-712 vectors (domain
separator, struct hash, root digest/processId, order hash) into
`test/fixtures/eip712-vectors.json` and self-checks the SDK still reproduces
them (`HARVEST_EIP712_VECTORS=1` regenerates them). `test/core/kernel/Eip712ParityTest.t.sol`
reads that same fixture and asserts the Solidity `FigaroCore` reproduces every hash —
`CommitmentTypes.hashStruct` directly, the order-hash derivation verbatim, and
the domain separator both ways (SDK vector == formula, and a live
`FigaroCore.DOMAIN_SEPARATOR()` == formula). Runs in BOTH the SDK and Foundry
CI jobs with no chain and no skipIf: a hard gate on SDK↔`FigaroCore` signature
agreement.

**Merkle parity — the three-way agreement-tree lock.**
`sdk/tests/merkleParity.test.ts` freezes SDK-built roots, leaves and inclusion
proofs (a three-clause agreement and a one-clause one) into
`test/fixtures/merkle-vectors.json` (`HARVEST_MERKLE_VECTORS=1` regenerates).
`test/core/attestation/MerkleParityTest.t.sol` rebuilds every leaf the way
`AttestationCoordinator` and `UsageCounter` do and verifies every proof with
the OpenZeppelin library they call; `prover/lib/tests/merkle_parity.rs` does
the same through the guest's verifier. Three implementations, one fixture.
Each clause in the fixture carries its `clauseKey`, the leaf's key, and its
provenance entries carry the two-key bytes
(`{"agreementHash":…,"processDesignHash":…}`).

**Assembly parity — the composition-tree lock.**
`sdk/tests/assemblyParity.test.ts` freezes, for the three vector composed
agreements, each `agreementHash` with its key bytes, the agreement bytes and
leaves, the process design's terms leaf, the process design's root, every agreement's
membership proof, and the provenance bytes and leaf for each agreement's two keys
into `test/fixtures/process-design-vectors.json` (`HARVEST_ASSEMBLY_VECTORS=1`
regenerates). No contract and no guest proves a membership
(`DESIGN_DECISIONS.md` § 24, § 47), so for the root and the membership proofs the
frozen file is a regression lock on the SDK's output; the test rebuilds every
frozen value from its bytes with `sdk/tests/independentMerkle.ts`, a few lines
over `@noble/hashes` that restate OpenZeppelin's pair order and the leaf shapes
and share no code with the SDK, and `sdk/tests/assembly.test.ts` holds
`processDesignHashOf` to a root that file builds from literal bytes; `test/core/attestation/MerkleParityTest.t.sol`
(`test_everyAgreementHashIsTheRootOverItsClauseLeaves`) and
`prover/lib/tests/merkle_parity.rs`
(`every_agreement_hash_is_the_root_over_its_clause_leaves`,
`every_agreement_s_provenance_bytes_are_the_guest_s_reproduction`) rebuild each
agreement's root and, in Rust through the guest's own gate
(`validate_attestation_witness`), open each clause leaf under it; the guest
reproduces each provenance leaf's bytes from the same fixture. The fixture's
properties are held by `sdk/tests/assemblyInclusion.property.test.ts`; its row in
`VERIFICATION_MAP.md` § "11) SDK test coverage" states them.

**ABI parity — the SDK's ABIs against the compiled ones.**
`sdk/tests/abiParity.test.ts` checks every fragment of `sdk/src/abis.ts`
against `abi/*.json` (same name, inputs, `indexed` flags, outputs), and every
error a contract compiles against the SDK's ABI for it, so a refused call
decodes by name. lint-staged runs it when `abi/*.json`, `sdk/src/abis.ts` or the test is
staged, and SDK CI re-runs on `abi/**`.

**Clause keys — the two-language canonicalization lock.** The SDK and the
proof program derive a clause key from the same canonical form of a spec
(`docs/CLAUSES.md` § "On-chain anchoring"), so they must canonicalize
identically. `sdk/tests/clauseKeys.test.ts`
derives every `clauses/*.json` key with `computeClauseKey` and checks it against
`test/fixtures/clause-keys.json` (`{ name: key }`, one entry per spec;
`HARVEST_CLAUSE_KEYS=1` regenerates); it also holds that an edit to `block`, in
each of its three parts, moves no clause key, no leaf, no `agreementHash` and no
`checkoutHash` of the reference agreement `agreements/counter-sale.json`, while an
edit to the `title` or a field's type moves the key. `prover/script/tests/clause_keys.rs`
(`figaro-prove-test`) and `prover/lib/tests/parity.rs` read the same fixture
and assert the Rust canonicalization lands on every key. The Rust tests keep one
canonical form, `prover/script/src/canonical.rs`, which the test crate of
`prover/lib` includes by path. `test/fixtures/clause-key-canonical-form.json`,
a spec with floats, integers above 2^53 and index-like keys, gives one key in
`clauseKeys.test.ts` and in `clause_keys.rs`
(`the_canonical_form_vector_hashes_to_the_sdk_key`): numbers are written as
`Number.prototype.toString` writes the double `JSON.parse` reads, and an
object's array-index keys come first. The resolver from
written clause names to keys — a local authoring read run before a document
is published — is covered by
`sdk/tests/assembly.test.ts` § `resolveAuthoredClauseKeys`: a name two loaded
specs share is refused unless written `name@version`, and every reference
assembly in `process-designs/` resolves against `clauses/` and re-hashes.

**`FigaroCore` transition vectors — the mirror replays `FigaroCore`.**
`test/core/kernel/KernelTransitionVectorsTest.t.sol` runs six scenarios on
`FigaroCore` (a root left open; root and sub resolved; three links; one
seller on two orders; a self-trade; two processes in one batch) and writes what
happened — every commitment with the ids `FigaroCore` returned, every party's
deposit and payout, `FigaroCore`'s balance delta, every process's accumulator
and active count — to `test/fixtures/kernel-transition-vectors.json`
(`HARVEST_KERNEL_VECTORS=true` regenerates; otherwise the run must reproduce
the frozen bytes). `prover/lib/tests/transition_vectors.rs` signs the same
commitments with the same keys, applies them through both entries, the relay's
`apply_batch_with_state` and the guest's `apply_guest`, and asserts
every figure — the mirror's bond and payout arithmetic is locked to
`FigaroCore`'s, not to a comment.

**Clause-engine vectors — the SDK engine's boundaries, one by one.**
`sdk/tests/clauses/engineVectors.test.ts` names each boundary of the SDK's clause
engine — every character position of the datetime format, every hex width,
every shape the regex screen reads, every construct on which regex
libraries part and every edge of the portable pattern core, every bound a
spec declares, the specs that parse and the ones that do not — and states the
verdict or the bytes beside each case. Those verdicts and bytes are a
regression lock, taken from the engine's own output, and the file's header
says so; two cases in it build the encoded bytes with viem's
`encodeAbiParameters` from ABI types written by hand from `docs/CLAUSES.md`
§ "The type mapping", one per row of the table. The vectors hold each rule of the
disposition, of `formatFromField`, of
the private set's blinding field (a set that declares a private field declares
exactly one, of one shape, at its top level, and never mixes public and private
fields), of the enum's 256 values and of the geohash grain cap by disposition,
with both verdicts, and the encode cases hold a private set and a private stage
with their blinding values. A test in the same file ("The vectors cover the published
format") derives every attribute a spec or a
field may carry from the published clause-spec definition
(`sdk/src/clauses/clause-spec.schema.json`), and fails unless the vectors hold
a spec that parses with it and a spec the parser refuses for it, or a table in
the test names why the parser never refuses it; so an attribute added to the
definition and the parser forces a vector. It fails
too if the vectors lose an accepted or a refused case of the cap, the private
disposition, `formatFromField` or the blinding field.
`sdk/tests/clauses/clauseFuzz.test.ts` draws cases from every spec in
`clauses/` and from generated specs nobody has seen (some malformed; their
fields carry dispositions, `formatFromField` and blinding fields, in private
sets that keep the set's rules and in sets that break one), with content drawn
from each spec's field shapes — half of the draws inside every bound, half
crossing them, geohashes past their grain cap among them, strings leaving
ASCII — and holds that the parser, the validator and the encoder answer
without throwing, and that the draws reach the grain cap, the private set's
rules and a valid private set.
The EIP-712 fixture carries the batch
path's three authorizations — `ResolveProcess` (over the process id and the
cumulative value the buyer accepts), `AttestSeller`, `AttestBuyer`, hashed by
viem from the type strings — and
`prover/lib/tests/eip712_vectors.rs` asserts the guest's hashes and digests
against them and against the commitment vectors.

**The differential fuzz — the mirror answers a generated stream as `FigaroCore`
did, and both Merkle verifiers open generated agreements.**
`scripts/test-cross-impl-fuzz.sh` runs two streams under one seed. The
agreement stream: `sdk/tests/merkleParity.test.ts` under `AGREEMENT_FUZZ_SEED`
generates agreements of one to six clauses (`agreementArb`, the SDK's own
property generator) and writes each root, leaf and inclusion proof to
`test/fixtures/streams/agreements.json` in the Merkle fixture's format;
`MerkleParityTest` and `prover/lib/tests/merkle_parity.rs` read that file
through `MERKLE_VECTORS`, rebuild every leaf, open every proof, and refuse a
tampered leaf. The `FigaroCore` stream has two halves.
`test/core/kernel/KernelDifferentialFuzzTest.t.sol` draws a stream of commits,
resolutions and attestations from the seed, over five wallets and two tokens,
every order signing a two-clause agreement derived from its salt: valid ones,
and malformed ones (an expired deadline, a zero payment, a wrong signer, a
cumulative value off by one, an unknown or resolved process, another wallet as
buyer, the other token, a replay, a payment in the overflow window, a high-s
signature, a recovery id written 0/1, a zeroed signature; a resolution by a
wallet that is not the buyer, one order short, holding a foreign order, of a
resolved process, of an unknown process; an attestation with a
`clauseDataHash` or an inclusion proof the agreement does not open, by a
wallet that is not the party, on an unknown or resolved order, naming one
leaf's key with the other's hash). Each commit and resolution runs on
`FigaroCore` and each attestation on `AttestationCoordinator`; about half the
resolutions are drawn in the wallet-code form, whose `0x04` entry is also read by
`FigaroBatchVerifier`'s stream reader against code at the buyer's address; the ids
returned or the log emitted, or the error reverted with, go to
`test/fixtures/streams/kernel.jsonl`, one JSON object per line, followed by every
wallet's deposits and payouts and every process's final state. The generator
asserts nothing about which error a malformed operation earns: `FigaroCore`'s
answer is the oracle. `prover/lib/tests/fuzz_stream.rs` replays the stream
through `apply_batch_with_state`, one operation per batch over the state the
previous batch left, with the stream's own commit signature bytes, each
attestation with the clauseData hash and inclusion proof the coordinator
takes, and each wallet-code resolution as
`ResolveByWalletCode`, and asserts the same acceptance, the same
error, the same ids, the coordinator's log bytes, for each
`0x04` entry the bytes `FigaroBatchVerifier`'s stream reader read (the guest's
encoder writes them, and its decoder reads back the same process, the u16-length
authorization, the orders and the listed payments' sum, and stops where the
reader stopped) and the orders it resolved, the
same deposits, payouts, accumulators and active counts. The Rust half is `#[ignore]`d under a plain `cargo test`
(it needs the stream) and fails, never skips, when run without one.
`prover-ci`'s `cross-impl-fuzz` job runs four rounds on every push, seeded
from the run id; a divergence prints the seed and the step.

**The operation stream over generated streams — each reader alone.**
`prover/lib/tests/operation_stream.rs`
(`every_generated_stream_decodes_to_what_was_encoded`) draws 2,000 seeded
streams of every operation kind (commits, signed and wallet-code resolves,
wallet-code attestations of either role, and the signed attestations the
stream skips) and usage claims with and without a provenance, proofs of zero to four words, and
asserts the guest's decoder gives back what was encoded, field for field,
that re-encoding gives back the bytes, and that the stream one byte short or
long is refused; the run asserts it met every entry kind it writes, a claim of
each form and a provenance with a non-empty inclusion proof among them; a flag
byte other than `0x00` or `0x01` is refused
(`the_decoder_refuses_a_usage_flag_other_than_none_or_provenance`). The order of the stream's entries is held one refusal at a time: `the_decoder_refuses_a_0x05_out_of_place_or_with_an_unknown_role`, and `the_decoder_refuses_a_resolve_after_a_claim_alone_or_a_wallet_code_attestation_alone` for a resolve of either form. `OperationStreamVectorsTest`
draws streams of the same format from a fuzzed seed and lands each through
`settleBatch` (`testFuzz_everyGeneratedStreamLandsAndEmitsItsEntries`: the
`Attestation` of every wallet-code attestation and the Core's events for every
commit and resolve, in stream order, each wallet-code resolve's buyer and each
wallet-code attestation's party carrying `MockERC1271Wallet`), and refuses a cut at a fuzzed
point inside an entry as `MalformedOperationStream`
(`testFuzz_aGeneratedStreamCutInsideAnEntryIsRefused`);
`test_theGeneratedStreamsMeetEveryEntryKind` asserts the generator meets every
kind. The two generators are written apart; the cross-language lock remains
`test/fixtures/operation-stream-vectors.json`.

**The operation stream's cross-language lock.**
`prover/lib/tests/operation_stream_vectors.rs` writes
`test/fixtures/operation-stream-vectors.json` from `encode_operation_stream`
(`FIGARO_WRITE_FIXTURES=1` on the comparing test) and asserts on every run that the committed file
is what the encoder produces. Its seven streams carry every entry kind: a
root commit; commits and a signed resolve; wallet-code resolves with
authorizations of 17, 0 and 300 bytes; `claimsAfterOperations`, a claim naming
no process design and a first order's claim with its provenance; and
`walletCodeAttestationsAndAFirstOrderClaim`, a wallet-code attestation by
the seller of an order of a named process (17 bytes) and one by the buyer of
a root order, whose process id the verifier derives (no byte), then a first
order's claim whose provenance carries a two-word inclusion proof. Three readers hold
it. `OperationStreamVectorsTest.test_everyStreamEmitsTheCoreEventsForItsEntries`
lands each stream through `settleBatch`, every wallet-code party carrying
`MockERC1271Wallet`, and expects each attestation's `Attestation` and the
Core's events for each commit and resolve, ids under the verifier's domain;
`BatchVerifierStepsWriteNoStorageTest` walks each stream. The SDK's
`sdk/tests/operationStream.test.ts` reads each stream's claims with
`usageClaimsOfOperationStream`, compares them with constants that mirror the
Rust vectors, holds the test-side writer (`sdk/tests/operationStreamWriter.ts`)
to the encoder's bytes entry for entry on both claim-bearing streams, and
cuts the attestation stream at each entry's end (it reads) and one byte short
(it is refused). `sdk/tests/rpgf.test.ts` pairs each skipped batch with the
`BatchOperations` log of its own batch id, two batches in one transaction
included.

**A process's edges come from its agreements, on both paths.**
`sdk/tests/processEdges.test.ts` commits sibling orders out of the design's
order (R; A follows R; B follows R; C follows A, committed R, A, C, B).
`processEdges` states each order's signed edges only from a held agreement
anchored to that order's `checkoutHash`, with one block per commit and with
every commit in one block. A reader that holds no agreement gets the commit
order and no edge. An agreement held for another order, an altered one, and
one with no topology leaf each leave that order's edges unknown, and
`marketShape` then counts the process as unshaped. The reference process
design `process-designs/tradelens.json`, realized through
`reconstructOrdersFromProcessDesign`, gives back each agreement's topology leaf.
`frontend/tests/lib/graphCorpusDesignedEdges.test.tsx` reads the same out-of-order
commits through the corpus (`useGraphCorpus`) and `/data/explore`: the page
names no edge between orders, counts no depth or width, and shows the linked
design's own edges between its entries. The direct path's commits at
`FigaroCore` are linked by a party's provenance attestation, and the batch
path's commits at `FigaroBatchVerifier` by the counter's `ProcessAttributed`,
which wins wherever it exists. A failed `ProcessAttributed` read links nothing
while the corpus still lands. A batch whose uses the counter never received
(`BatchAccrualSkipped`) emits no `ProcessAttributed`, so its process is
linked only by its provenance attestation.

**Packer vectors — the batch verifier's three hand-packed hashes.** The usage
packer's Rust-generated vector is asserted against the contract's assembly
(`test_usageHash_matchesTheRustVector`); the positions and attestations
packers have theirs in `prover/lib/tests/packers.rs`, asserted in
`test_packerHashes_matchTheRustVectors` through a `settleBatch` that passes
the positions, attestations and usage hash checks and stops at the operation
stream (`MalformedOperationStream`).

## Playwright — the project model (`playwright.config.ts`)

`npm run test:e2e:devnet` (preflight → populate-test-data (clauses + two inline
test-scaffolding assemblies + every reference assembly from `process-designs/*.json` over `agreements/*.json` +
sellers; seeding is pre-population, never a test; the clauses and reference
assemblies are already the deploy's genesis, so it skips them) → run) and
`npm run test:e2e:mobile`.
Config: `playwright.config.ts`. Playwright is e2e-only.

The webServer is a **production build** by default (`next build` → static
export served by `serve` on :3100, ~90 s build — there is no `next start` under
`output: export`): the dev server degrades after ~25 min of compile-on-demand
(the seller-history tail-position flake), and devnet is a
mainnet rehearsal — participants hit the exported production artifact. The build
inlines `frontend/.env.local`, so kill :3100 after a `FORCE_REDEPLOY` or an
app-code edit — a reused server keeps serving the build it started with.
`PLAYWRIGHT_WEB_MODE=dev` restores the dev-server webServer for HMR-speed
iteration. In production builds, test-helper gating honors only the explicit
`NEXT_PUBLIC_ENABLE_TEST_HELPERS` build-time opt-in (`lib/shared/testHelpers.ts`,
`lib/shared/e2e.ts`); real deployments never set it, so their builds inline the
hard-off.

The projects, as `playwright.config.ts` declares them (the config, not this
list, is the census):

- **`devnet-authoring`** — the `members-onboarding` wizard spec, a dependency
  project of `devnet`. Its real product: the wizard seller (anvil[13]),
  registered through the UI and bound to the seed assembly — consumed by
  `checkout-assembly-choice`, `sign-countersign`, `swap-funded-checkout`, and
  `verification-coverage`. Everything else (clauses, anchored assemblies,
  sellers anvil[5-12]) comes from `frontend/scripts/populate-test-data.mjs`, run before
  Playwright by `test:e2e:devnet` — seeding is never a test. A file-filtered
  run pulls the gate too; pass `--no-deps` when the chain is already anchored.
- **`devnet-standalone`** — self-contained acceptance specs that write + run +
  audit their OWN full cycle (`permissionless-clause`, `clause-coverage`,
  `assembly-withdraw`, `clause-authoring`); they share no seeded state, so they
  do not pull the authoring gate.
- **`devnet-relay`** — the three runtime specs that start the relay binary this
  tree builds (`batch-events`, `batch-process`, `relay-transport`); depends on
  `devnet-authoring`; `npm run test:e2e:devnet:relay`. With no binary built,
  each fails naming it.
- **`devnet`** — every other `*.devnet.spec.ts`; depends on `devnet-authoring`.

The seed precondition is the config's `globalSetup`
(`frontend/tests/e2e/devnet-seed-check.ts`): when a run selects `devnet` or
`devnet-authoring` (by `--project`, narrowed by any file filter), it reads the
anchored assemblies out-of-band for the populate-test-data "Devnet seed" and
stops with one line when it is absent — `--no-deps` runs included. Runs that
select only the other projects, and `E2E_CHAIN=sepolia`, pass through silently.

Which spec files a run executed is written by the config's third reporter,
`frontend/tests/support/executedSpecsReporter.ts` (class
`ExecutedSpecsReporter`), when `FIGARO_EXECUTED_SPECS_FILE` names a path
(relative to `frontend/`, or absolute); with the variable unset it writes
nothing. The JSON holds the run's status and, per project, each spec file with
at least one test that passed or failed, with its counts of passed, failed and
skipped tests. A test counts once, by its last result, so a test that passes on
its retry counts as passed; a timed-out or interrupted test counts as failed. A
step after the run reads it to know which `*.devnet.spec.ts` files ran. The
reporter prints nothing, so the terminal reporter Playwright chooses is the
same with it as without it. `frontend/tests/lib/executedSpecsReporter.test.ts`
feeds its hooks fake results.
- **`mobile`** — the lone non-e2e browser project: responsive/viewport chrome
  jsdom can't render.
- **`stranger`** — the blind visitor (`crawl.stranger.spec.ts`,
  `npm run test:e2e:stranger`): no test-signer flag, no injected provider, no
  `?e2e=` opt-in — the browser context a real stranger has, against the same
  prod-mode static export. It crawls every same-origin route transitively
  from `/` plus the one nav source (`navLinks.ts` — the mobile drawers mount
  on demand, so their anchors never sit in the desktop DOM) and fails on any
  console error, page error, or 404. The export's own `index.html` census is
  the completeness bar; every exported route is visited either way, and the
  reachability verdict follows the repo's seams, derived at test time: a
  page declaring a canonical elsewhere is an unlinked inbound-compat alias,
  an unreached `(app)`/`(tools)` route is annotated (wallet-scope — connected
  chrome and runtime state own those links), and an unreached marketing-tier
  route fails. A page whose subject rides in its query (`QueryParamPage`, its
  `param` and `validate` read from the page's own source) is visited bare,
  where it must say in one line what it shows and that its address names none
  (`query-param-none`), and with a subject: a process id is the newest the
  chain's `OrderCommitted` logs name, and that visit must show the subject's
  heading and content; a wallet or a slug is a fixture whose visit is not
  judged by content; with no process on the chain the visit with a subject
  cannot be made, and the crawl fails. On every page, a <main> that holds a
  connect prompt (`WalletGate`, marked `data-wallet-gate`, or a bare connect
  control) and nothing readable beside it, headings aside, fails the crawl as
  wallet-as-login; a self-check runs the same check on fixture pages, one
  that gates on the wallet and one that does not. External hrefs are never visited — asserted https and
  `rel="noopener noreferrer"` where `target="_blank"`; the `/sdk-api` typedoc
  bundle and linked files are status-checked, not crawled into. Plus one
  first-paint case with no provider: both connect affordances on `/orders`
  say no wallet was found in this browser, no connect button stands in their
  place, and the page logs no console error. It exists because the devnet
  suite is a producer's suite — every spec drives a flow the project itself built —
  so a defect only a consumer hits is invisible to it.
  Its second spec, `accessibility.stranger.spec.ts`, reads the same census
  (`exportCensus.ts`) and runs axe-core's WCAG 2.0 and 2.1 A and AA rules on
  every exported route; any violation fails it, named by route, rule and node.
  With `E2E_EXPORT_DIR` set (a directory relative to `frontend/`, such as
  `out`), both specs read the census from that export and the webServer serves
  it without a build; `frontend-ci` runs the sweep this way.
  axe is evaluated through Playwright, never injected as a page script, so the
  pages' inline-script policy stands. The test build makes no paper PDFs
  (`frontend/scripts/build-paper-pdfs.mjs` skips itself under
  `FIGARO_ALLOW_TEST_HELPERS=1`), so the crawl reports each paper's PDF link
  as an annotation, unchecked; the production build makes them, and
  `npm run check:paper-pdfs` checks a real build.
- **A real XMTP broker, in the `devnet` project.** The devnet suite runs its
  sessions over a mock bus by default. They cross a real XMTP broker when the build's `.env.local` carries
  `NEXT_PUBLIC_E2E_HANDOFF_CHANNEL=xmtp`, `NEXT_PUBLIC_XMTP_ENV=local`,
  `NEXT_PUBLIC_XMTP_API_URL` (the broker's node) and
  `NEXT_PUBLIC_XMTP_GATEWAY_HOST` (its gateway): `lib/data/handoff/channel.ts`
  then opens the real channel in place of the mock, and registers each
  wallet's inbox on the empty broker. `next.config.mjs` refuses both settings
  in a deploy build. `content-delivery.devnet.spec.ts` asserts it in that mode:
  both inboxes on the broker, read from its node out of band, and nothing on
  the mock bus. The `devnet-xmtp-local` job of `on-demand-docker` runs it
  against a local xmtpd.
- **`sepolia`** — MAINTAINER-MANUAL: the PUBLIC rehearsal,
  `frontend/tests/e2e/live-order.sepolia.spec.ts` — one trade through
  the real UI against the live Sepolia deployment (wizard registration → discover →
  order → accept/commit → resolve → audit), every step asserted out-of-band from
  Sepolia; the resolved order's committed agreement, fetched from IPFS and verified
  against its `checkoutHash`, carries a provenance leaf that decodes to
  `{ agreementHash, processDesignHash }`, each bound on its own registry. `E2E_CHAIN=sepolia SMOKE_SELLER_KEY=… SMOKE_BUYER_KEY=… npx playwright
  test --project=sepolia` builds the site from the committed deployment record
  (`deployments/11155111.json`, publicnode RPC, test helpers on, dist
  `.next-e2e-sepolia`, port 3200) and drives it with the local-key signer bridge
  (`frontend/tests/e2e/local-signer.ts` — the injected wallet signs in Node with viem
  accounts; no unlocked accounts exist off Anvil). It costs real testnet ETH +
  USDC: the spec preflights both wallets and names what to fund. Without
  `E2E_CHAIN=sepolia` the SAME spec rehearses on the devnet with throwaway keys
  (self-funded) — the devnet rehearsal of the bridge. The project's second
  spec, `registries.sepolia.spec.ts`, is the WALLETLESS half — no key, no
  stake: it discovers every registered clause / registered agreement / anchored
  assembly / registered member from the chain and holds the `/registries`
  explorer to exactly that row set with every row's pinned content RESOLVED
  through the site's gateway chain; each agreement's pinned document re-keys to
  its registry key (`agreementHashOf`) and its row names that key and its
  designer of record (pass `NEXT_PUBLIC_IPFS_GATEWAY_URL` + `NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL`
  as the deploy bakes them). Free to run after every nudge. The `devnet-e2e-ci`
  lane runs this spec on every trigger against the bare devnet genesis
  (`deploy-local.sh`: clauses, the reference assemblies' agreements, the
  reference assemblies; no member) before any test population — the same
  assertions on both chains; members are held by the count line, which holds an
  empty set too. The project's third spec,
  `swap-funded-order.sepolia.spec.ts` — the on-ramp: a buyer holding none of the
  denomination pays for their bond from another token the seller accepts, through
  `WitnessSwapAndCommitCoordinator` and the chain's real venue (Sepolia: Uniswap
  SwapRouter02 + a real WETH/USDC pool; devnet: the mock venue); runs after the smoke
  on the same chain (same keys — `live-order-shared.ts`; the seller's profile is edited
  through `/members/edit/identity` to accept the funding token when it does not yet);
  chain facts: the commit went THROUGH the coordinator, funding token spent ≤ the signed
  cap, both bonds in `FigaroCore`, the coordinator empty. The fourth,
  `payout-routing.sepolia.spec.ts` — a resolved seller splits WHAT IT WAS PAID
  to its OWN earmarked accounts (a tax earmark and a savings earmark — sub-accounts
  derived from the seller's key; the amounts a share of the payment, never the returned
  bond) through the payout-routing contract the seller names in the panel (on Sepolia
  Disperse, or `E2E_PAYOUT_ROUTING_CONTRACT`; on the devnet a `MockDisperse` the spec
  deploys): one atomic
  `disperseToken`; chain facts: each earmark received its leg exactly, the seller paid
  exactly the total, the payout-routing contract retains nothing (its bytecode carries the selector
  the panel calls — behavior on the public chain, never the mirror alone).
  Live-run facts — tx hashes, blocks, addresses, times — live in `git log` (the
  commits that landed each run), never duplicated here.
  All four run after each other on one chain (the smoke first: it registers the seller
  and leaves the resolved process the others start from). Every
  spec's out-of-band scans go through `scanContractEvents` (`devnet-helpers.ts`) —
  chunked under the public gateways' ~50k-block `eth_getLogs` cap, from the deployment
  block.

**⚠ `test:e2e:devnet` runs `--project=devnet` ONLY.** The self-contained
acceptance specs (`clause-coverage`, `permissionless-clause`,
`assembly-withdraw`, `clause-authoring`) live in the separate
`devnet-standalone` project and must be run explicitly —
`npx playwright test --project=devnet-standalone --workers=1` — before any
"full e2e green" claim. A `devnet`-only run is NOT the whole suite.

**One smoke per event-driven inventory family** (`/registries` — clauses,
agreements, assemblies, members): navigate → assert the row set, the
resolved-state count line and every row's resolved content against the
chain's event streams. A marketing inventory has no user action — the
navigation IS the read — so a smoke, not a scenario; it catches the read path
breaking or silently reverting to bundled data. ONE set of those assertions:
the walletless `registries.sepolia.spec.ts`, run on both chains, holds the
row sets; `registries.devnet.spec.ts` holds only what sits on top of the rows
and needs the populated devnet — a clause's stored-document disclosure (bytes
as served, hash to anchor, permalink), an agreement row's stake label and
stored verdict, an assembly row's detail link, the "assemblies composing it"
facet and a deep-linked facet's trail.

**e2e means end-to-end: action → reaction, both in the UI** (the canonical
definition — owned here). A genuine e2e test performs an action
*through the UI*; the action travels the full real stack (UI → contract → chain
→ indexer); the reaction returns and is asserted *in the UI*. Driving a
participant via a viem helper breaks the action end; asserting only on-chain
events breaks the reaction end — either break and it is not e2e. A Playwright
spec that drives contracts via viem and never touches the UI is a contract test
misfiled; it belongs in Foundry. A mock-backed test cannot be e2e — the
reaction is fabricated.

### Assert CHAIN FACTS the UI is responsible for producing

The action→reaction rule above says where an e2e test *acts* and where it *reads*.
This says what it must **assert**: the state the UI was supposed to write to the
chain — read back **out-of-band**, from the chain, never from the screen that
claims to have written it.

**The failure class it exists for.** A contract can be provably correct and still
be fed nothing. Every layer below can be green — Foundry, Halmos, tsc, knip, unit
tests, review — while the product does nothing, because the fault is that a call
never happens, or happens and reverts, or happens and its result is never read.
None of that appears in a diff, and none of it errors. Three instances, all found
in a single day and *only* by chain-fact assertions (with the control that stayed
correct throughout):

| what was broken | what it looked like | the assertion that caught it |
|---|---|---|
| the process design's usage call unreachable — sequenced after a call that always reverts, so **the process designs counted nothing, on every deployment** | the other counts landed normally; the reward looked fine | the `processDesignHash` in the `UsageRecorded` events, read from chain |
| the audit's witness decode read calldata for a preimage WS2 had removed; the throw landed in a swallowed `catch` | the page rendered, just with zero evidence rows | witness receipts `toHaveCount(3)` |
| the claim button compared `Date.now()` to a **block** timestamp | button simply disabled; no error anywhere | drive the claim, assert the ETH moves |
| `UsageCounter` itself | — | *correct throughout; that is the point* |

**The recipe.** Act through the UI. Then read the fact back with your own client:
`publicClient.readContract` / `getContractEvents` / `getBalance` — the same way a
stranger auditing the chain would. Assert on that. The UI's own display is a
*separate* assertion, and a valuable one (see below), never the primary evidence.

**Anti-patterns, each one caught in the same day:**

- **Asserting your own setup.** A spec that seeds state and then asserts the seed
  proves nothing. Assert what the *product* wrote.
- **Absolute where the design accumulates.** `pendingDeposit == deposit` fails on a
  re-used chain because withdrawal requests accumulate BY DESIGN. Assert the
  **delta** across the action.
- **Totals that are only true in isolation.** `periodTotal == thisProcessDesign.tally`
  holds only on a chain where nothing else traded; inside a suite every prior
  spec has already accrued. Assert the real relationship (`>=`), not the
  isolated case.
- **Quoting a different set than the UI acts on.** The rewards page claims EVERY
  process design the wallet is designer of record of (no clause and no agreement earns); quoting one and asserting equality is a category
  error. Prefer asserting **what the UI promised the user** — the rendered figure
  — against what the chain moved: the number on screen is the number that moves.
- **Running a consumer spec without its producer.** `tradelens-runtime` consumes
  the assembly `scenario-tradelens` anchors and says so in its own assertion
  message. A subset run that omits the producer fails for a reason that has
  nothing to do with the code under test — and the failure MOVING between runs
  (a different line) is the tell that the cause changed.
- **Reading a swallowed failure as absence.** A `catch` that logs nothing turns a
  broken read into an empty section. If a surface can render empty, assert the
  populated case explicitly — `toHaveCount(n)`, never `not.toHaveCount(0)`.
- **Leaving a page before its action finished.** A click can start work that signs
  and sends after the click returns (a ceremony request over the coordination
  channel). A `gotoAsWallet` to the counterparty right after the click unloads the
  page and drops it; the spec then passes only on retry. Wait for the UI's own
  sign that the action finished (the request button reading "Requested") before
  switching wallet, as `content-delivery` and `local-commerce` do.
- **Reading a figure after the action that hides it.** The rewards page shows a
  period's claimable figure only until it is claimed. Read what the UI promised
  BEFORE the action, then assert the chain moved that amount.
- **Two specs registering one wallet.** A seller wallet holds one member profile,
  so a second spec that registers it replaces the first's binding and catalog,
  and the suite passes only in the order that happens to re-register last. Each
  spec that writes a member profile owns its seller indices, unless every sharer
  rewrites the whole profile on entry and says so (anvil[19]: assembly-withdraw,
  clause-authoring, content-delivery). New indices go past the last; `--accounts` in
  `scripts/devup.sh` and the CI workflow grows with
  `frontend/tests/anvilAccounts.ts`.

**Where it stops.** This does not replace Foundry: contract behavior belongs
there and is cheaper to prove there. Chain-fact e2e covers the seam Foundry
cannot see — *whether the product actually calls the contract, with the right
arguments, and reads the answer back*. The two are complements, and the seam
between them is where those three defects lived.

**devnet (`*.devnet.spec.ts`)** — **the directory listing is the census**
(`ls frontend/tests/e2e/*.devnet.spec.ts` — derived, never a stored count; the
listing, not this section, is the inventory — read each spec's own header for
its scenario). Every spec drives the real UI against Anvil + deployed
contracts (action in the UI, reaction in the UI, chain facts asserted
out-of-band). A handful of specs define the PATTERNS the rest follow:

- `orders-accept` — the bilateral full-cycle spine (also the CI e2e gate).
- `assembly-chain` — the multi-order chain: sellers bound +
  designated through the UI, walk-order accepts with exact per-party bond
  deltas, one atomic resolve paying every party, full audit.
- `agreement-compose` — composing from registered agreements: one agreement
  binds a registered agreement as is, another composes a new one, publish
  registers the new agreement before the process design, checkout runs, and the
  resolved process is attributed to its process design (`ProcessAttributed`). The
  counter's gates are read out of band for each seller (`usageGates` in
  `devnet-helpers.ts`), and the `UsageRecorded` events must name exactly the
  sellers those gates admit, with `tallyOf` rising by that number: at once,
  none (the design is not seasoned); after the spec moves the chain's clock
  past the seasoning time, the root seller, while a sub-order seller staked
  after the jump is refused `SellerNotSeasoned`. Its Vitest
  twin is `frontend/tests/lib/agreementRegistryHydration.test.ts` (a composed
  agreement hydrates only when its recomputed key matches; anything else is
  absence).
- `dispatch-race` / `rfq-checkout` — market formation with zero contracts:
  the countersign-first race and the buyer-ceiling RFQ leg; the cheapest
  available candidate/quote commits, losers net zero, the resolution exact.
- `mixed-pairing` — HUMAN buyer × AGENT candidate in ONE race: a headless
  Node service on the HttpChannel wire counter-signs over HTTP and
  broadcasts its own commit — no browser ever acts for the agent wallet.
- `local-commerce` — the designer's own scenario run end to end, both
  process ladders attested stage by stage with labels DERIVED from the
  registered specs at run time, never a roster.
- `permissionless-clause` / `clause-coverage` — the open-world proof: a
  never-seen clause (incl. a witness clause) attestable with zero
  per-clause on-chain code; the same harness iterated, one rung per
  protocol clause no other e2e drives — the witness leg derived per rung
  from the registered spec's `stages`, so a declaring spec with no rung
  fills fails as a coverage gap, never a silent skip. Every spec in
  `clauses/` has a green rung.

**mobile (`*.mobile.spec.ts`, 1 spec)** — responsive/viewport chrome jsdom
can't render: `navigation.mobile.spec.ts` (Pixel 5 / Chromium).

## CI (`.github/workflows/`)

**The `.github/workflows/` listing is the inventory** (`ls .github/workflows/`
— derived, never a stored count; the same rule the spec census above follows).
Per workflow, what it runs and when:

- **`foundry-ci`** — push/PR, path-filtered. Five jobs: `forge
  build`/`test`/`fmt`, the fork tests (mainnet's Permit2, Sepolia's
  SwapRouter02 — a failure fails, a skip fails), Forge Coverage (lcov
  artifact, held to its coverage floor), Halmos symbolic proofs (Certora is excluded by design — it needs the maintainer-held
  CERTORAKEY, never stored), and Static Analysis — Slither 0.11.3 over the
  audit scope, gated to exactly the High and Medium results
  `AUDITOR_HANDOVER.md` § "Static analysis" triages, and Semgrep's
  `p/smart-contracts` rules, failing on any WARNING or ERROR. After the
  build, the test job writes the ABI bundle again with
  `scripts/emit-abi-bundle.sh` and fails when any ABI differs from the tracked
  `abi/*.json`, compared as parsed JSON in order; the workflow also runs on
  `abi/**`, so the bundle `sdk/tests/abiParity.test.ts` reads is the build's.
- **`prover-ci`** — path-filtered. Four jobs: `test` on every push/PR —
  `cargo test` and Clippy on the host-only prover crate (`figaro-kernel`),
  and Semgrep over the guest's and the relay's sources; `cross-impl-fuzz` on every push/PR — four
  rounds of the differential fuzz seeded from the run id; `decoder-fuzz` on
  every push/PR — `cargo fuzz` over the operation stream decoder for five
  minutes (§ "cargo-fuzz"); `sp1` on every push/PR and dispatch — installs the SP1
  toolchain the way `sequencer-release` does, builds the sequencer, runs
  Clippy and `cargo test` on `figaro-sequencer` and `figaro-prove-test`, then
  starts an Anvil and runs the SDK's seven chain files (`integration`,
  `direct-readers-e2e`, `batch-e2e`, `batch-revoke-e2e`,
  `batch-accrual-skip-e2e`, `batch-traces-e2e`, `token-report-e2e`), each through
  `npm run test:chain`; a missing chain or binary fails a file, never skips
  it. Its pull-request trigger names the same paths as its push trigger, the
  SDK's source and tests among them, so a change the chain files read is
  tested on a chain before it merges.
- **`sdk-ci`** — push/PR, path-filtered (re-triggers on
  `frontend/public/sdk-api/**`, `ecosystem-agents/runtime/**`, `abi/**`,
  `docs/DATA_LAYER.md`, whose event-field table `sdk/tests/abiParity.test.ts`
  reads, and the data the tests read: `clauses/**`, `agreements/**`,
  `process-designs/**` and `test/fixtures/**`): tsc type-check, the test-file lint,
  `npm run test:coverage` held to its coverage floor, build, and the typedoc freshness gate — the committed API reference
  (`frontend/public/sdk-api`) must equal what typedoc emits from source. A second job runs the agent runtime's `node --test` suite
  (`ecosystem-agents/runtime/tests/`) against the SDK's build, on every push
  that changes the SDK or the runtime; `npm test` there leaves out the
  OS-profile sandbox tests and the live model test. A third job runs the
  sandbox tests (`ecosystem-agents/runtime/tests/sandbox.test.mjs`) on a macOS runner, which ships
  `sandbox-exec`; the live model test needs a model account and runs in no
  workflow.
- **`frontend-ci`** — push/PR, path-filtered: type-check, ESLint, the test-file lint, Vitest
  (+coverage, held to its coverage floor), the **mobile** Playwright project, production build (its
  postbuild typesets the paper PDFs; the job installs Tectonic, pinned by
  version and checksum). The production build is the static export, built from
  a clean checkout with every package installed from its lockfile and no
  secret set; the job then serves `frontend/out` with
  `frontend/scripts/serve-export.mjs` and fails unless `/` and the app page
  `/orders/` each answer 200 with a body. Before it serves the export, the job
  runs `scripts/check-export-no-personal-info.mjs` over `frontend/out` (every
  text file and the text layer of every paper PDF, read with pypdf installed
  in a virtual environment, pinned by version) and fails on any email or any
  token that carries a personal field. After the serve check, it runs the
  `stranger` project's `accessibility.stranger.spec.ts` over the same export:
  `E2E_EXPORT_DIR=out` makes Playwright's webServer serve `frontend/out` as it
  stands, with no second build, and the sweep reads its route census from
  there. No chain runs in this job, so each read of the chain leaves its
  place empty on the audited pages. That export targets the local chain
  (`NEXT_PUBLIC_CHAIN` unset), and the job runs only when `frontend/**` changes.
- **`devnet-e2e-ci`** — push/PR, path-filtered: the **bilateral spine**
  (`orders-accept`) end to end in the runner — Kubo (IPFS, CORS-configured),
  Anvil (`--accounts` at the count of `ANVIL_ACCOUNTS` in `frontend/tests/anvilAccounts.ts`), a full `deploy-local.sh` stack,
  the walletless `registries.sepolia.spec.ts` (the `sepolia` project without
  `E2E_CHAIN`) on that bare genesis — all four registry families, row set ==
  chain, every row resolved — then
  `populate-test-data`, the `orders-accept` devnet spec against the production
  static export — then the FOUR origination proofs on the same stack
  (`verify-origination{,-http,-a2a,-chain}.devnet.mjs`), and last the
  watcher's test (`scripts/test-monitor.mjs`). Either scope then runs the
  deploy tooling's own tests, and the treasury Safe's on-chain test
  (`scripts/test-safe-treasury-chain.mjs`): an Anvil node of its own, on a
  free port, holds Safe v1.4.1's published code at its published addresses,
  placed from `scripts/fixtures/safe-runtime-code-1.4.1.json`, which names the
  chain and the block the code was read at. It runs `address`, `ensure` and
  `check` (`treasurySafe` in `scripts/safe-treasury.mjs`) and a transfer the
  vault path builds (`vaultExecute` in `frontend/scripts/populate-clauses.mjs`),
  and reads each result back from the chain. It reaches no network, and a node
  that does not start fails it. The highest-catch layer, run in CI. Nightly (03:37 UTC cron, started hours late like every
  scheduled run here) and on a dispatch with `suite=full`, the same job runs
  the whole `devnet` project through `npm run test:e2e:devnet` in place of
  the spine spec — every runtime devnet spec after the `devnet-authoring`
  wizard. The full scope then runs the `devnet-standalone` project's four
  specs on the same seeded chain, one worker, after that suite: they share
  anvil accounts with the `devnet` specs, and `clause-coverage` composes the
  registered protocol clauses. Either scope then runs the `stranger` project's crawl
  (`crawl.stranger.spec.ts`) against a fresh export and the seeded chain, so
  every pull request that touches `frontend/` runs it; the budget is 50
  minutes for the spine and 185 for the full scope. The `stranger` project's
  `accessibility.stranger.spec.ts` runs in `frontend-ci`, over that job's
  export. For the full scope a `relay` job builds the relay's release binary,
  with the toolchain and the cargo cache of `prover-ci`'s `sp1` job, and hands
  it on as an artifact; the deploy pins the guest it reports, and the job
  runs the `devnet-relay` project (`batch-events.devnet.spec.ts`,
  `batch-process.devnet.spec.ts` and `relay-transport.devnet.spec.ts`), which
  fails without the binary. The spine scope builds no relay, and the project is not in
  its selection.
- **`Dependency Audit CI`** — push/PR, NOT path-filtered: three npm-audit legs (root
  production deps at high+; frontend production deps at high+, through
  `scripts/audit-frontend.mjs`, which sets aside by id the advisories named in
  `frontend/.audit-ignore.json` — each with the reason it cannot reach a static
  export — and fails on every other high or critical one; docs-site production deps at
  critical-only, since `/docs` is served from the wallet app's origin), and a
  `cargo audit` leg over
  `prover/Cargo.lock` (fails on any vulnerability advisory; unmaintained and
  yanked notices are warnings; an advisory no release of the crate's dependents
  can take the fix for is set aside by id in `prover/.cargo/audit.toml`, each
  with its path and the reason). Its
  `protocol-guards` job runs the nine guards that hold a protocol property
  (the paragraph "Nine guards a stranger can run" above names them). The rest of the
  whole-tree guard battery and the Claude semantic open-world gate run
  maintainer-side, in pre-commit — they are private tooling and not part of
  the public CI tree.
- **`Supply Chain CI`** (`supply-chain.yml`) — push/PR, NOT path-filtered,
  weekly (Mondays 04:41 UTC) and dispatch. Three jobs: `cargo deny check`
  (0.20.2) over `prover/Cargo.lock` with `prover/deny.toml`, whose four
  checks and set-aside advisories are stated in its row of
  `VERIFICATION_MAP.md` § "16.7 The proof program"; the SP1
  advisory check — `scripts/test-check-sp1-advisories.mjs` over
  `test/fixtures/sp1-advisories/`, then `scripts/check-sp1-advisories.mjs`,
  which reads the GitHub advisory database and the published advisories of
  `succinctlabs/sp1` (RustSec carries none of them) and fails when a pinned
  `sp1*` crate is in an affected range; and `zizmor` (1.31.1) over
  `.github/workflows/`, failing on a high-severity finding, then printing
  every finding without failing.
- **`CodeQL`** (`.github/workflows/codeql.yml`) — push/PR to main, weekly (Mondays 04:17 UTC) and
  dispatch, NOT path-filtered: GitHub code scanning in advanced setup over three
  languages (`actions`, `javascript-typescript`, `rust`), the default setup's query
  suite with one rule, `rust/hard-coded-cryptographic-value`, filtered off the
  prover's test directories.
- **`Docs Site CI`** (`.github/workflows/docs-site-ci.yml`) — push/PR to main or develop, path-filtered
  to `docs-site/**`, `frontend/public/sdk-api/**` and `.nvmrc`, and dispatch: one job
  that assembles and builds the docs-site static export and uploads it as an
  artifact; it never deploys.
- **`scorecard`** — weekly (Mondays 05:17 UTC) + dispatch: the OpenSSF
  Scorecard over the repository, its SARIF and JSON kept as a workflow
  artifact with 90-day retention. `publish_results` is false, so nothing
  reaches the Scorecard public API or code scanning. Gates no merge.
- **`estate-snapshot`** — weekly (Mondays 00:23 UTC) + dispatch: captures the
  perishable estate signals (GitHub traffic, which the API retains only ~14
  days; the Cloudflare daily site-traffic series for figaroprotocol.com; the
  npm downloads trend) as a workflow artifact with 90-day retention, and
  commits the same files to the `estate-snapshots` branch as `<date>/`, which
  is what the weekly digest routine reads. The
  GitHub-traffic legs need the punch-listed `ESTATE_TRAFFIC_TOKEN`
  fine-grained PAT and the site-traffic leg the punch-listed
  `ESTATE_CF_ANALYTICS_TOKEN` zone-scoped Cloudflare token — without them
  they warn and the npm leg still lands.
- **`monitor`** — daily (01:17 UTC, which GitHub's late start lands before the incident-review routine; the event window reaches back to the last successful scheduled run) + dispatch: the public deployment's
  watcher (`scripts/monitor-sepolia.mjs`, SECURITY.md § "Monitoring") reads
  the contracts' events through a public node — a florin minted outside the
  reward path, a batch whose uses the counter refused,
  a withdrawal burst, and `FigaroCore`'s held bonds against invariant A-8 —
  and raises each condition as an issue labeled `monitor`, assigned to the
  maintainer; a run that cannot read the node, or finds an address in the
  deployment record with no code, fails, which is the heartbeat. `scripts/test-monitor.mjs`
  (the last step of `devnet-e2e-ci`) produces each alert with real contracts
  on the devnet and asserts the watcher raises it — all but the refused batch,
  which needs a period boundary crossed between prove and submit.
  `SEPOLIA_RPC_URL` as a repository secret switches it to a keyed node; the
  dispatch input `rehearsal` raises one synthetic alert without reading the
  chain, to prove the issue and e-mail path. Every read waits its turn at one
  gate, `PACE_MS` apart (default 1000), because a keyed node throttles a burst
  of reads and the transport's own backoff does not save a whole run.
- **`notify`** — on an issue opened or labeled `monitor`, `ci`, `digest`, or
  `triage`: the Actions bot posts one comment mentioning the maintainer, so
  the issues the cloud routines write under the maintainer's own account
  still reach the maintainer's inbox (GitHub never e-mails an actor about
  their own actions; a mention from the bot always does). One comment per
  issue, guarded by a marker.
- **`on-demand-docker`** — `workflow_dispatch` ONLY, never push/schedule. Three
  independent jobs, picked by the `job` input (`all` by default): the xmtpd
  stack proof (hermetic broker bring-up); the Linux sandbox variant (the signer
  runtime's container deny cases and the launcher's RPC relay: a JSON-RPC POST
  through the proxy's relay path reaches the node behind it, and no answer
  names the endpoint's URL); and `devnet-xmtp-local`, which brings up the same
  broker with its gateway, then the devnet stack as `devnet-e2e-ci` does, and
  runs `content-delivery.devnet.spec.ts` with its order and sealed content
  over that broker (`gh workflow run on-demand-docker.yml -f job=devnet-xmtp-local`).
  The job sets the node's `XMTPD_API_ORIGINATOR_CACHE_TTL` to 1ms: the node
  answers a topic query only for the originators on a cached list, and with the
  5-minute default an empty broker keeps every MLS commit, which the gateway
  writes to the broker's chain under originator 0, from its clients.
- **`sequencer-release`** — publishes the prebuilt `figaro-sequencer` relay
  binary as a GitHub Release artifact (pinned toolchains + the computed vkey,
  refused unless it is the `programVKey` in every deployment file
  `deployments/<chainId>.json`, printed into the release body for rebuild-and-compare, and a Sigstore
  build-provenance attestation per archive — `gh attestation verify`);
  build-and-publish only, gates no merge.
- **`sdk-release`** — on an `sdk-v<version>` tag (refused unless it equals
  `sdk/package.json`'s version): type-check, pure-surface tests (`npm test`, which leaves out the chain files),
  build, `npm publish --provenance` (the Sigstore attestation binds the tarball
  to this repo + commit); auth is npm Trusted
  Publishing (OIDC — the package's npm settings name this workflow as the
  trusted publisher; no stored token). Gates no merge.

The EIP-712 parity harness (above) rides `foundry-ci` + `sdk-ci`; both run its
two halves unconditionally.

### Coverage floors

`coverage-floors.json` holds one floor for each suite and metric: the SDK's
unit selection, the frontend's Vitest suite (lines, statements, functions,
branches, from the json-summary report) and the Foundry suite (lines,
functions, branches, summed from `lcov.info`). A floor is the measured figure
rounded down to one decimal, and it only rises. The job that measures a suite
runs `node scripts/coverage-floor.mjs <suite> <report>` after the coverage run
(`sdk-ci`, `frontend-ci`'s coverage job, `foundry-ci`'s Forge Coverage job).
The script fails a figure below its floor; it fails a figure above its floor
by more than the file's `margin` and states the floor to write, so the change
that raises coverage raises the floor with it; and it fails a floor that is
`null`, stating the figure to write. `node --test
scripts/test-coverage-floor.mjs` proves each case both ways, in `guards-ci` on
every change. The SDK's chain selection is not counted, and the Rust code
(`prover/lib`) has no coverage run: no workflow installs `cargo llvm-cov`.

### Mutation runs and the test-first proof

Four maintainer-side scripts, none run by CI. `scripts/mewt-run.sh <target.sol>`
(which reads a local, untracked `mewt.toml` naming one target) and
`scripts/cargo-mutants-run.sh <crate>` launch one mutation run detached on a
local machine,
holding `.mewt.lock` (the two never overlap; `cargo-mutants-run.sh` runs
`--in-place` over `figaro-kernel`, from a full checkout). On the
maintainer's machine both first print which layers of the gate a change re-runs:
the full gate when a scope file's stripped code moved or a build configuration
changed since the handover's baseline commit, else the quick layers only (the
mutation and Certora reports stand). `scripts/check-red-on-parent.sh [<commit>]` runs the `function
test*` names a change adds under `test/` against `src/` as it stood before, and
fails when every one passes there; a `Red-on-parent:` trailer in the commit
message runs it from the commit-msg hook.

Nine runs also have a GitHub Actions workflow, each started by hand
(`workflow_dispatch`) at a full commit sha given as input, which it checks out
and names in its job summary and artifacts. `tla-pass4.yml` runs TLA+ pass 4
(`ResolutionUniverses`) with TLC checkpoints, uploads the checkpoint when the
run's time is out, and resumes it from an earlier run's id. `mutation-dispatch.yml`
runs `cargo mutants --in-place` over `figaro-kernel`, split
across a matrix with `--shard k/n` (40 shards by default, dealt round-robin),
one `mutants.out` per shard; a shard fails on a missed mutant. `mewt-dispatch.yml`
is the Solidity mutation run: `mewt` at the revision its `MEWT_REV` pins, with
`--comprehensive`, over every contract under `src/` that holds code, one job per
contract and per group of mutation types (ten contracts, three groups, 30 jobs; the `matrix` in `.github/workflows/mewt-dispatch.yml`, run 47121909414). Each job
passes its whole configuration on the command line, so no `mewt.toml` is read
or needed, and tests each mutant against the Foundry suite as `TEST_CMD` states
it: the fuzz seed fixed, the gas-ceiling tests and the fork suite left out. A job
fails on an uncaught or timed-out mutant, or when the unmutated suite fails; its
summary lists each uncaught mutant. `kani-dispatch.yml`
runs `cargo kani` in `formal/kani`. `guest-key-preview.yml` builds the proof
program by `scripts/prover-box/build-guest.sh`, reads the key again from
`sequencer --vkey`, and prints both. `.github/workflows/prover-box-provision.yml` runs
`scripts/prover-box/provision.sh` on a clean Ubuntu 24.04 container, with no
swap file, and then asks a shell that reads no profile for every tool the
prover box's steps call. Three more have not run yet.
`necessist-dispatch.yml` runs `necessist` 4.1.0, one job per test file: the
Foundry tests less the Halmos files and the fork suite, and the test files of
`figaro-kernel`. A test that still passes with a statement removed is listed in
the job's summary; a job fails only when `necessist` fails or leaves its test
file changed. `kontrol-dispatch.yml` runs Kontrol from its Docker image, pinned
by digest, over the Foundry tests its `match` input names (`FigaroCoreTest.test`
by default), and fails unless every proof passes. `mewt-rust-sdk-dispatch.yml`
runs `mewt` at the same `MEWT_REV` over each file of `prover/lib/src` against
`figaro-kernel`'s tests, and over each file of `sdk/src` against the SDK's unit
tests; a job fails on any uncaught or timed-out mutant, since no survivor is
read yet. Each workflow's header states whether a
standard runner carries the run. The last run of each, with its counts and its
surviving mutants read one by one: `VERIFICATION_MAP.md` § "14) Component status matrix".

## Opportunistic — Mythril

Mythril runs out-of-loop via `scripts/mythril-docker.sh` (Docker image `mythril/myth`, 300s execution timeout, solc 0.8.39). Not wired into pre-commit or CI; invoked by hand on specific contracts when a deep symbolic-execution pass is wanted alongside Halmos / Certora / Echidna. See `docs/LOCAL_DEV.md` § "Docker-hosted services" for the Docker convention.
