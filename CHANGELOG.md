# Changelog

All notable changes to Figaro are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.0.0/); versioning intent is
described in `sdk/README.md` § "Versioning" (the SDK is pre-1.0 —
minor bumps may break).

The repository carries one `v<version>` tag per release of the relay
(`figaro-sequencer`, built by `.github/workflows/sequencer-release.yml`) and
one `sdk-v<version>` tag per npm publish of `@figaro-protocol/sdk` (the commit
that version was built and published from). Each tag has a section below, and
the relay's release notes link this file at the tag. Everything since the
latest release lives under **Unreleased**. An entry there states its change as it was made; a later
entry may have undone it. What holds now is in the documents and the code.

## [Unreleased]

### The SDK, the site and the relay hold each job once

The audit of repeats went through the SDK, the site's library and pages, and the relay. Each job
they did in two places is now done in one, and the faults met on the way are corrected. No path
found loses, locks or misdirects a party's tokens. No contract and no part of the proof program
changed.

- **A failed read is said and read again.** A finding of the token report that is not determined
  says whether the chain could not be read (`readFailed`), and so does a balance trace that failed.
  The token panel of the checkout, the orders and the sign page then says so and reads again. A beacon whose
  implementation could not be read is named as such. The analyst and the site count the contents no
  gateway answered for, apart from those that are not there. The audit page's hash search says when
  a read it needs failed. The banner that says the network cannot be reached asks the endpoint the
  page itself reads through.
- **A silent gateway no longer holds a read.** The site gives each IPFS gateway 30 seconds, as the
  agents' runtime does, and then asks the next one. It set no limit before, so a gateway that took
  the connection and never answered kept the others from being asked. The figure stands once, in the
  SDK (`IPFS_GATEWAY_TIMEOUT_MS`). An agreement that no gateway served is a failed read; the site
  took it for an agreement that is not there when the last gateway answered an error status.
- **Member profiles.** A token whose symbol could not be read holds the profile back, with the
  reason and a button that reads it again; it was left out of the profile before. The form's draft
  keeps that row, so a reload no longer loses the typed address, and the review page refuses to
  publish a draft that holds one.
- **Orders and payouts.** Resolving and attesting refuse an order row that does not hash to its own
  order hash before the wallet is asked for anything. The payout panel has a Clear button, which
  removes the stored routing contract. The order list is read again after an act in the same tab. An
  amount in the chain's native token carries that token's own symbol and decimals. A dispatch race
  waits two minutes for replies unless the buyer sets another time. A checkout quantity the buyer
  has not entered is refused in the sentence the price breakdown shows.
- **The audit page.** The hash search finds every hash the evidence file's appendix lists,
  attestation fingerprints included. Two orders that carry the same attested content each show their
  own read of it.
- **The contracts page and the deployment check.** Both hash a contract's code, and judge a link or
  a value the deployment states, by the SDK's one rule. The contracts page now shows a stated link
  that is no address as different; it compared the deployment record's address instead.
- **Process designs.** An agreement pinned without a name of its own is named after the design and
  its order, "<design> · order 1", by the site and by the seeding script, and keeps its summary. The
  designer refuses a pasted design whose process-wide clauses are a list.
- **Sealed messages.** Sealed bytes that are not whole bytes of hex are refused as malformed before
  any key is tried. A sealed delivery whose artifact is not whole bytes of hex is not read.
- **The relay.** It writes its state file through no link, readable by its own user alone, and
  under a temporary name no other write uses. When it starts it removes the temporary files
  that an interrupted run left beside its state file and its journal, and no other file. Its routes,
  its refusals and its figures are the same.
- **The scripts.** A script that waits for a transaction refuses one that another transaction
  replaced; the same call sent again at another gas price still counts.
- **A log read is asked again in more cases.** The SDK finds a pruned history or a rate limit up to
  fifteen causes deep in a node's error; it stopped at seven.
- **The SDK's exports.** Removed: `orderFeeCalls`, whose job `orderFeeBundle` with
  `coreCommittingCall` does, and `DELEGATION_TYPES`, which `delegationTypedData` replaces. Renamed:
  `ROOT_AUTHORITY` is `DELEGATION_ROOT_AUTHORITY`, and the type `PublishedSealingKeyField` of
  `/handoff` is `MemberSealingKey`. Added at the root: `codeDigests`, `linkExpectation`,
  `statedValue`, `IPFS_GATEWAY_TIMEOUT_MS`, `ForeignLogError`, `logPlace`, `documentFailureText`, `fetchIpfsBytes`,
  `readDocumentAt`, `walkDocumentAddresses`, `pinnedAgreement` and `CHECKOUT_QUANTITY_SOURCE`, with
  the types `CodeDigests`, `LinkExpectation`, `StatedValue`, `CommitmentDomain`,
  `UnsignedDelegation`, `DocumentAnswer` and `DocumentReadOptions`. Added to `/clauses`:
  `isStageNumber`. Added to `/derive`: `readAttestationContent`, `recoverAttestationContents`,
  `projectCorpusGraphs`, `newestFirst` and `CONTENT_READ_CONCURRENCY`, with `AttestationContent`,
  `CorpusGraphs` and `RecoveredContents`. Added to `/handoff`: `openSealedOrderWithAnyKey` and
  `sealedOrderMessage`. Added to `/agent`: the types `PayloadCheckArgs`, `DesignReader` and
  `SellerHandlerOpts`. Added to `/signer`: the type `TypedDataToSign`. `ERC20_ABI` gains `transfer`
  and `transferFrom`.

### The scripts, the workflows and the configuration hold each job once

The audit of repeats went on to the deployment and devnet scripts, the agents' runtime, CI and the
configuration files. Each job they did in two places is now done in one, and the faults met on the
way are corrected. No path found loses, locks or misdirects a party's tokens. No contract and no
part of the proof program changed.

- **A credential is no longer printed when a Ledger signing fails.** Where `cast` failed without a
  reason, the seeding scripts' error quoted its whole command line, which carries the RPC URL and
  the key inside it. The error no longer quotes the command line, and a URL in what `cast` itself
  wrote is cut to its scheme and host.
- **The deployment scripts.** The mainnet wrapper refuses, before any transaction, a swap router or
  a Permit2 address that holds no code, as the Sepolia wrapper did. `scripts/deploy-local.sh`
  deploys to the local chain alone: it refuses any other chain and no longer reads `VERIFY`. Five
  scripts refuse a wrong chain in the same words. `scripts/reclaim-stakes.mjs` waits before it asks
  a busy node again; it used to ask at once. Two missing values no longer count as equal where a
  check compares hashes or addresses. A seeding or signer policy run prints no warning of Node's
  about a test file, since no script that runs against a public network reads one.
- **The signer policy's guard.** `scripts/lint-signer-policy-lockstep.sh` accepts Multicall3 as a
  contract a signer may call, since every policy derived from the SDK names it for the order fee's
  bundle; it refused every such policy before. It reads the address from `sdk/src/orderFee.ts`, and
  still refuses any other address outside the deployment record. CI now derives a policy and passes
  it through the guard.
- **The devnet scripts.** `RPC_URL` is the one setting that names another local node, and it
  replaces `FIGARO_DEVNET_RPC_URL`. The seeding scripts read each setting from the environment, then
  from `frontend/.env.local`, then from its default. The devnet proofs refuse any chain but the
  local one, because they sign with Anvil's keys, which everyone knows. A seller's profile whose pin
  returned no address is a failure and is no longer published at `ipfs://undefined`. The site's two
  devnet browser suites share one seeding command, `npm run devnet:seed`.
- **The agents' runtime.** The launcher grants the sandbox one file of `scripts/`,
  `run-as-program.mjs`. An agreement and a process design are fetched and checked against their
  hashes by one function, and recovered attestation content is framed by one function.
- **CI's workflows and actions.** One action each installs the Playwright browser, installs the
  pinned npm and writes the release's bill of materials, raises the monitors' issues, and reads the
  maintainer's name from `CODEOWNERS`. `scripts/slither-gate.py` judges both Slither runs. The Kubo
  and Tectonic releases stand in `tool-versions`. The Rust toolchain action refuses a version that
  differs from the pinned channel. The workflows start on a change to the script files they use.
- **The guards.** The listing of state-changing functions without an event no longer misses the
  functions that follow two slashes inside a block comment. Documents and papers are refused the
  same phrases, those that tell the protocol as having one equilibrium. The Vitest rules that refuse
  a test which cannot fail stand once for the SDK and the site.
- **The SDK's new exports.** The SDK exports `errorMessage`, `safeJsonParse`,
  `safeJsonFromResponse`, `MAX_IPFS_DOCUMENT_BYTES`, and `DELEGATION_ROOT_AUTHORITY` with
  `delegationTypedData`, by which the DAO's delegation script signs. It also exports the content publishers, which were the
  site's: `nodePublisher`, `pinServiceInterface`, `pinServiceInterfaces`,
  `registerPinServiceInterface` and their types. No export of the SDK was removed or renamed.
- **No commit hook is installed.** `husky`, `lint-staged` and the root `prepare` script are removed.
  Run the checks of the area you changed before you push.

### Differences a party, an agent or a relay operator could meet, each made one

An audit of repeats found jobs the code did in two places that behaved differently. Each is now done
in one place, with a test for the case that differed. No path found loses, locks or misdirects a
party's tokens. No contract and no part of the proof program changed.

- **The site and the SDK follow the chain on a resolved process.** The Core resolves every order of
  a process in one call. One order's `OrderResolved`, or the process's `ProcessResolved`, now proves
  the whole process resolved: the SDK, the site and the analyst show every order of it as resolved
  and paid and offer no act on it, by the payout its event carries or by the Core's arithmetic where
  that event was not read. An event missing from the logs read is named among the unread parts of
  the wallet ledger, the financial statements and the process timeline, and changes no figure. The
  ledger and the statements sum one reading of each order. The SDK exports `isOrderOpen` and
  `orderStateOf`. `CLAUDE.md` states that the site and the SDK are event-driven.
- **The order fee.** The SDK and the site judge each recipient of the order fee by the relay's own
  trial, a transfer under a gas limit of 300,000, so a recipient is paid alike on both paths.
  `docs/DESIGN_DECISIONS.md` § 62 states the figure.
- **The agents' sandbox.** The launcher refuses `/` as the workspace. It used to start, and an agent
  could then replace the signer's spend journal where the signer's folder had a parent its user can
  rename. `DEPLOYMENT_BLOCK` sets where both `figaro-fetch` and `figaro-analyst` start reading the
  chain and replaces `FIGARO_ANALYST_FROM_BLOCK`. `figaro-fetch profile` labels a profile held on
  IPFS by its CID.
- **A member's profile.** Publishing again through the wizard keeps the member's sealing key and
  unpins the files it replaces, and saving an unchanged profile no longer unpins it. The evidence
  file and its invoices use each party's updated profile, so a tax number added or changed after
  registration is named. A member's logo and cover come from the same checked profile as the rest of
  its page, and one wallet's never stay on screen under another wallet.
- **Checkout and the orders page.** Checkout offers the batch path to a buyer whose seller runs the
  relay, with no allowance asked, and lists a seller's process designs by the names their designers
  gave them. An order sent to a relay from the "Your turn" or "Ready to submit" card stays listed,
  saying the relay holds it, until it is on the chain. "Start over" on the sign page clears the
  typed price.
- **Clauses and forms.** A clause's `default` is judged by the same rules as the content it fills,
  and a spec whose default breaks them is refused. An offer or a quote request for a design's first
  order fills the defaults its specs declare; `agreementFromClauses` is removed. Forms show the
  SDK's refusal for a typed value. A clause whose spec is not loaded is named by the short form of
  its key everywhere.
- **Stakes.** A stake the chain says is due can be claimed even when its release time could not be
  read. A refused stake claim is worded the same on every page. The designer page shows whether each
  clause is live or has had its stake taken back; reclaiming stays on the clause registration page.
- **The evidence file and the audit page.** The evidence file prints every hash and address it
  lists in the appendix, the clause tables and the statement lines whole and inside the page. The file
  names the same missing parts as the audit page, and the evidence page lists what its read lacks.
  The audit page's search over a wallet's orders finds an order committed while the page is open.
- **The relay.** `/status` words every operation dropped before proving the same way: "dropped at
  batch formation: <why>". A relay's refusal of a status request reaches the caller with the
  relay's reason. A relay's address is accepted by the same rule as every other endpoint setting.
- **Reads.** Readers of several contracts up to the latest block settle that block once. The SDK
  exports `readStorageWord`, and the contracts page reads its three locations at one block. The
  payout split reads the routing contract's code once.
- **Documents.** The manual says that `commit` being the only pull of a party's tokens holds on the
  direct path only. The relay's manual no longer states a proving cycle count that no run records,
  nor where the program key is cached, and it says what happens to a wallet-code operation whose
  code cannot be read after a refused batch. The relay's routes and refusal codes are listed in the
  relay's manual alone. The manual's financial statements row includes the order fee, and both
  tutorials file clause ladders with one shared script.

### The verification key of the proof program after the six repeats were removed

- **The key is read and recorded.** Guest Key Preview run 53131391185, at `ccdb9b6e3`, printed
  `0x00b1dfd790c60334b9be0a243d1fbacdfc07c4039fa5d79a7d74184f58d38dda` for the proof program and
  the same key for the relay. `deployments/11155111.expected.json`, `docs/VERIFICATION_MAP.md` § 14
  and `docs/AUDITOR_HANDOVER.md` name it. No deployed verifier pins it.

### Two repeats removed inside the Core's own contracts

The code of the Core's contracts changed, so the Sepolia deployment recorded in
`deployments/11155111.json` no longer matches it. The external interface, the events, the errors,
the storage layout and the results are the same, and `abi/` did not change.

- **A commit's events, an order's payouts and its ids.** `_emitCommitted` stands once, in
  `OrderEvents`, and emits `OrderCommitted` and then `OrderSeller` for `FigaroCore` and
  `FigaroBatchVerifier`. `CommitmentTypes.payoutsOf` is the one statement of what an order pays out.
  `OrderIds`, in `CommitmentTypes.sol`, derives both ids from a commitment for
  `AttestationCoordinator` and `FigaroBatchVerifier`; the domain is still read for a root order
  alone. `FigaroCore.commit` keeps its own line, because it already holds the digest.
- **The `Attestation` event.** It is declared once, in
  `src/core/attestation/IAttestationEvents.sol`, and both contracts that emit it inherit the
  interface. The tests name the event there.
- **Gas.** In the local build without via-IR, a commit costs 47 gas more, each order of a
  resolution about 45 more, and an attestation about 90 to 100 more. In a batch, a commit costs 56
  more and a resolved order 68 more. Every stated ceiling still holds.
- **Citations.** The documents, the figures' comments and a prover test cite the new lines, the
  handover's line counts are corrected, and the mutation workflow now also covers `OrderEvents.sol`.

### The SDK's files that restate the Core hold the Core

- **The other layers' parts have files of their own.** From `sdk/src/abis.ts`, the registries'
  interfaces and kinds moved to `sdk/src/registries/abis.ts`, the swap coordinator's interface to
  `sdk/src/composability/abis.ts`, and the standard token's and the proof gateway's to
  `sdk/src/outside/abis.ts`. From `sdk/src/types.ts`, the registries' shapes moved to
  `sdk/src/registries/types.ts`, the deployment record and its translation to
  `sdk/src/deploymentRecord.ts`, and the agent's briefing to `sdk/src/agent/context.ts`.
  `presentationChallenge` moved from `sdk/src/commitments.ts` to `sdk/src/presentation.ts`. Every
  name the package exports is exported under the same name, and `abiParity.test.ts` still compares
  all six contracts' interfaces.
- **The briefing is a function of the agent's part.** `Topology.buildAgentContext(processId)` is
  now `buildAgentContext(topology, processId)`, exported from `@figaro-protocol/sdk/agent`. It
  returns the same briefing, and `FigaroContext.getProcessBriefing` is unchanged.
### A null means "not given" in the checkout plan and in an authored document

- **The checkout plan.** A null in the values a seller's catalog or profile stores for a clause is no
  longer written into the order. A field the order already holds as null no longer keeps the
  seller's value out. `resolveSubOrderPricing` takes an `itemId` of null, which is what
  `planSubOrderSellers` answers when the binding names no item, and prices the seller's first
  available item, as it does when `itemId` is absent. Before, it refused the order as
  `named-item-not-offered`.
- **An authored document.** `composeAuthoredAgreement` and `composeAuthoredProcessDesign` leave out a
  name, a summary, a description, an image, its alternative text or a list of questions written as
  null. Before, they copied the null into the document. `composeAuthoredProcessDesign` also reads
  `processDesignClauses` written as null as no such clauses. Before, it threw a TypeError.
- The rule is stated once, on `isGiven` in `sdk/src/projection.ts`. No authored document in the
  repository holds a null in these fields, so no recorded hash changes. The 13 planted bugs that
  waited for this rule each have a test that fails with the bug planted.
### Six repeats removed from the prover; the verification key must be recalculated

- **The proof program's source changed.** The verification key must be recalculated with
  `scripts/prover-box/build-guest.sh`, or with the Guest Key Preview workflow, and compared with the
  key `deployments/11155111.expected.json` names before any deployment. What the program computes,
  refuses and encodes is unchanged, and so is every public function of `figaro-kernel`.
- **In `prover/lib/src`.** In `operation_stream.rs`, `put_orders` and `put_bytes` write a resolve's
  order list and a length-prefixed value for every entry, and `Reader::orders` and `Reader::bytes`
  read them. In `state_tree.rs`, `prove_at` matches a position with at most one leaf once. In
  `kernel.rs`, `add_flow` adds to a batch's deposits and to its payouts, and `apply_batch_with_state`
  holds the native run itself in place of a call to a private function. In `state.rs`,
  `load_witnessed` loads a witness's processes and its orders, and `lock_touched` takes the lock on
  the touched keys.
- **The manifests.** `prover/Cargo.toml` states the version, the edition, the license and every
  dependency that two or more crates share, and the five crates inherit them. `prover/Cargo.lock` is
  unchanged.

### Jobs written twice in different words; the relay's duplicates; tests for planted bugs no test caught

- **Jobs written twice (step 6 of the plan).** The rule for a transaction the wallet replaced was
  written in the SDK's agent loop and in the site; it is now `minedTransaction`
  (`sdk/src/minedTransaction.ts`, exported), used by both with their messages unchanged. The
  site checks an address with the SDK's `isAddressHex`, and its own `isBytesHex` is gone. The
  seeding plan reads the clause files through `loadAuthoredSpecs`. Each package keeps one
  `errorText`. `frontend/playwright.config.ts` reads the settings file through `readEnvLines`.
  Five jobs stay, because one home would cross packages that do not import one another or touch
  the proof program.
- **The site's Core folder reports the Core's variable alone.** `getMissingContractEnv`
  (`frontend/lib/core/contracts.ts`) no longer reports the registries' variables;
  `getMissingRegistryEnv` (`frontend/lib/registries/contracts.ts`) does. The banner shows the same
  text.
- **The relay's duplicates (step 5).** `refilter_without_dropped`, `drop_at_formation`,
  `dead_letter`, `last_fitting`, the enum `Named`, the `refuse!` macro, `api::failed`,
  `bytes4_answer` and `prover::unique_suffix` each replace code written several times. Served and
  logged texts are unchanged, and the relay's tests pass in the same number.
- **Missing tests (step 14).** New cases in the SDK's tests catch 496 planted bugs that no test
  caught, in the sign gate and the projection, the block parser, the agent's origination and
  dispatch race, agreements, the clause spec parser, the safe pattern matcher, the token report,
  DID documents, events and the checkout plan. Each case was seen to fail with its bug planted. No
  source changed.
- **Missing tests, the Bitchat channel and the relay (step 14).** New cases in
  `sdk/tests/bitchatChannel.test.ts` catch 130 planted bugs in the channel's handling of malformed
  packets and its settings, and new cases in the relay's tests catch 44. Each case was seen to fail
  with its bug planted. No source changed.

### Duplicates in the SDK's tests, the SDK's source, the contracts' tests and the browser tests

Step 5 of the plan, from the classification of every recorded repeat. No behaviour of the SDK or of
a contract changes.

- **The SDK's tests.** Fixtures, constants and stand-ins written in several test files each have
  one home among the helpers of `sdk/tests/` (among them `relayClient.ts`, `priceOne.ts`,
  `recordingWallet.ts`, and additions to `signerFixtures.ts`, `offerHandshake.ts`,
  `batchHarness.ts` and `parties.ts`). About fifty tests whose every assertion another test makes
  on the same setup are removed, or folded into that test with their extra inputs.
- **The SDK's source.** `attestedFields` for the relay client's three attestation forms,
  `heldText`, `requireAccount`, `isBytesHex` (exported), `errorLine`, `b64ToB64Url`, and
  `clauseSpecView` (exported). `isZeroBlindingValue` moved to `agreement.ts`. In `scripts/`:
  `isAddressHex` and `isLowerBytes32Hex` in `same-hex.mjs`, `is_address` in `deploy-common.sh`,
  `errorText` in `url-host.mjs`; `test-monitor.mjs` now ends through `failed`, so its crash line
  shows URLs cut to their host.
- **The contracts' tests.** `test/helpers/TestConstants.sol` holds the keys, addresses and kinds
  several suites typed; `_balancesOf` in the fixture; `_logSwapSummary` and
  `_requireVerifierInputs` in `script/DeployBase.s.sol`, with every printed line unchanged;
  `AnvilAccounts.first20`; `MockERC20Rebasing` extends `MockERC20`, so a short allowance reverts
  with OpenZeppelin's error. No test was deleted.
- **The browser tests.** The trade steps, balance checks, chain and profile reads, the members'
  wizard steps, seeding, the designer's canvas steps and the wallet set-up that many specs typed
  each have one home in `frontend/tests/e2e/devnet-steps.ts` and `devnet-helpers.ts`. No test was
  deleted; the suite holds the same 124 tests. Several specs gained a check between commits, and a
  missing deployment address now fails a spec where it read as empty.

### The SDK's open faults from the mutation readings; duplicates in the site, the scripts and the proof files

**The token report missed a refusal, and it is fixed.** `sdk/src/tokenReport.ts` simulated a
transfer and never read what it returned. A token that answers `false` where it does not revert was
reported as transferring, while the Core, which transfers with SafeERC20, refuses it, and a process
whose resolution is refused keeps every bond locked. No token was lost by this: it was a warning
that was missing. The report now reads the answer by SafeERC20's rule: a transfer refused in every
run is "not determined" and names the returned `false`; one refused only when the accounts hold
code is `depends-on-code`. An implementation address that holds no code is "not determined".

The other open faults of the readings (step 13 of the plan), each with a test that failed first:

- **Agreement.** `verifyInclusionProof` refuses a leaf or a sibling that is not 32 bytes.
- **Bitchat channel.** `maxAssemblies` below 1 is refused; an error in `onAnswer` goes to
  `onRefused` and the reply is still sent; the wait starts after the send; the inner recipient must
  match the fragments'; a fragment of another type takes no place.
- **Checkout plan.** Null counts as no value; a negative, non-finite quantity is
  `unresolvable-quantity`; only decimal strings are read as numbers; a listed price of zero is
  `unpriceable-price`.
- **Dispatch race and quotes.** A throwing `onConfirming` does not stop the race; `quoteDraft`
  refuses a priced line with no unit price; a price is a bigint from 1 to the ceiling; an answer's
  agreement is replaced by the public form the buyer sent; `skip` works inside `onConfirming`; a
  list index is written canonically.
- **Sealing.** Text that is not base64url is refused; one path serves Node, a page and a worker; a
  malformed private key gives `cannot-open`; `reply: null` is refused by name.
- **Held values.** A name document that cannot be read leaves the hint `unread`, as `sdk/README.md`
  said; before, that entry was skipped and the rest were offered. A list longer than 256 entries is
  `unread`. No value's name is lost.
- **Uniswap maths.** A walk that does not advance throws; `PoolArithmeticRefused` is exported.
- **Clause patterns.** An empty value costs its pattern; a class range ending on a doubled `&` or
  `~` is refused.

Left, because the fix would change a hash, which three languages hold together: `data: null` and a
function-valued name in `sdk/src/agreement.ts`.

Duplicates (step 5 of the plan), from the classification of every recorded repeat:

- **Site.** Component stubs, source-tree walks, order-flow stand-ins and the members' registry
  harness each have one home in `frontend/tests/support/`. In the source: one reclaim list for the
  registries, one pass-through layout, one error head, shared parts of the figures over the SDK's
  bond arithmetic, and smaller helpers. No test was deleted and rendered markup is unchanged.
- **Scripts.** The guards' self-test case (`self_test_case`, `scripts/guard-common.sh`), the
  dispatch workflows' recorded run step (`scripts/run-recorded.sh`), `noCode` and `lower`.
- **Proof files.** Six repeats stay, each now with its reason written at its head and the names of
  the files that hold the same block.

### Corrections to the relay's start, the event check and the SDK's agent loop; three checks on the SDK's restatements of the Core

Found by the audit of 31 December in what #812, #820, #828 and #832 merged. No token was lost by
any of these.

- **The relay's start.** When the read of the accounts' code failed at startup, the relay warned
  and ran; design decision 62 says it does not start. It now refuses, with the exit code an account
  holding no code already gives. `scripts/prover-box/run-sequencer.sh` checks that the DAO's address
  holds code before it touches a running relay.
- **The event check.** `scripts/list-functions-without-event.py` ran in no workflow. It now runs
  in the `protocol-guards` job, reads `receive` and `fallback`, reads each overload on its own, and
  no longer counts an emit that stands after an early return. Its header states what it still
  cannot see.
- **Two records.** `docs/SHIP_READINESS.md` no longer speaks of a sandwich of the swap leg: what
  happens at a swap is the exchange's. `docs/VERIFICATION_MAP.md` records the six fork tests that
  passed on CI.
- **The agent's bond approval** (`sdk/src/agent/originate.ts`). For a token that refuses a changed
  allowance, a failed second approval left the allowance at zero without saying so. The error now
  says that the allowance is zero, that no commit was sent and that no token moved. A token whose
  largest allowance is below 256 bits is no longer set to zero at all. A node that cannot answer
  the simulation is no longer read as a refusal. The approval sums the orders signed, not a node
  given twice.
- **A replaced transaction.** A transaction the wallet cancelled or replaced with another was
  counted as mined, in the agent loop and in the site's `verifyTxSuccess`. Both now refuse it and
  accept the same call sent again at another gas price.
- **The clause format and its parser.** The schema refuses an empty pattern. The parser refuses a
  default outside its field's own length, pattern, item count or number range, and the schema and
  `docs/CLAUSES.md` say so. `validateOffer` refuses an agreement that cannot be hashed where it
  threw.
- **The DID host check** refuses the reserved IPv4 and IPv6 ranges it passed, and single-label
  names.
- **Three checks.** `abiParity.test.ts` holds the names of fields as well as their types.
  `GasCeilingTest` measures a further order's commit. `state.test.ts` replays the kernel's vectors
  through the SDK's rebuilding of state.

### Texts and the claim screen after a key's stake gained its wait

Found by the audit of 31 December in what #810 and #811 merged. No token was lost by any of these.

- **The site's texts.** The clause registration page said a clause's stake has "no time lock", and
  the agreements page and the figure on `/registries` described one call. Each now says the stake
  is reclaimed in two calls, a request and then the transfer after a wait fixed at deployment.
- **The claim screen.** When a typed recipient refused the stake, the message blamed the wallet's
  own code; it now covers both cases. The member's gas line estimated the claim to the wallet while
  the claim went to the typed address; it now estimates the call that is sent, and is hidden while
  the address field blocks the claim.
- **Documents.** `docs/THREAT_MODEL.md` R-3 described a key registered and withdrawn in one
  transaction, which now reverts, and cited a test that no longer exists. The deployment guide gave
  `KeyRegistry` one constructor argument of two; `docs/SHIP_READINESS.md` omitted its wait from the
  values fixed at deployment; design decision 61 named only the members' registry. Old function
  names are corrected in `docs/README.md`, design decision 14 and `formal/FigaroCore.tla`.
- **Tests.** `KeyRegistryTest`: the registry named as its own recipient is refused and the stake
  stays claimable; a deployment with no wait pays in the block of the request; any stake under any
  wait is refused one second early and paid in full at its end.

### A replaced batch verifier: the site's accept paths, the handoff messages and the policy signer

Found by the audit of 31 December in what #834 merged. No token was lost by any of these: an order
was refused, or a message was skipped.

- **The sign page.** For an order signed for a verifier the deployment replaced, `/sign` named the
  live verifier, approved the bond to it and checked credential presentations against it. It now
  uses the contract the order's signature verifies under (`orderContract`, `useCommitActReads`,
  `frontend/components/runtime/CommitAct.tsx`), as `/orders` does. The share panel does the same.
- **Beginning.** The two who sign an order choose where it is signed. A first order signed for a
  replaced verifier can still be counter-signed on the site; the sign page now says that the
  verifier was replaced, names the new one, and leaves the choice to the two parties. The earlier
  sentence "No process begins on a replaced verifier" is corrected in `docs/SCALING_STRATEGY.md`:
  the site's checkout begins a process on the live verifier, and the policy signer refuses an agent
  a first order under a replaced one.
- **The handoff messages.** The address, content and private-filing ceremonies of an order a
  replaced verifier holds signed and read their messages under the live verifier's domain. They use
  the verifier that holds the process (`batchHolder`, `useSemanticProcessWorkspace`).
- **What a party is told.** A verifier is left over a period, not at once. The order page of a
  process a replaced verifier holds now says so: where the process is held, that it is completed
  there as before, and that a new process begins on the live verifier
  (`order-replaced-verifier-notice`, `OrderTimelineView`).
- **The policy signer** granted a further order of a process a replaced verifier holds and refused
  the approval of its bond. It grants an approval whose spender the policy lists as a replaced
  verifier (`evaluateTransaction`, `sdk/src/signer/gate.ts`).
- **The SDK's readers.** A record whose list of replaced verifiers was edited by hand into
  something that is no list, or holds an entry that is no address, failed every event read. Such an
  entry now names no verifier (`batchVerifiersOf`, `sdk/src/events.ts`).
- **Documents.** `deployments/README.md` and two pages of the manual name the record's
  `retiredBatchVerifiers`; `docs/SCALING_STRATEGY.md` and rows U-14, U-23 and U-24 of the
  verification map state the above.

### Duplicates: three jobs that were written twice in different words

- The checkout built a clause's row of an agreement group twice in one file. It is built by one
  function (`clauseRow`, `frontend/lib/checkout/checkoutDerivations.ts`).
- Two site scripts each compared two addresses with their own line, in seven places. They use the
  scripts' one comparison (`same`, `scripts/same-hex.mjs`).
- The SDK's devnet seller script waited for a transaction and checked it by hand. It uses the
  scripts' one wait (`mined`, `scripts/mined.mjs`).
### Duplicates: eight an earlier review advised leaving, in the contracts' tests, the models and the prover

A review of 25 December found these repeats and advised leaving each, mostly because a helper would
be about as long as what it replaced. The owner's rule of 29 December is that a repeat stays only
when removing it would join two layers, or when the owner decides it by name. Each of these eight
now has one home. No contract and no behaviour changes.

- The six addresses every deploy script keeps are read by one function of the deploy test's
  harnesses (`DeployedStack`, `test/script/DeployWiringTest.t.sol`).
- An order's hash within a process is one helper (`orderHashIn`,
  `test/helpers/SigningTestHelper.sol`), used by four tests that wrote it out.
- The assertion that a call from inside a token transfer was refused by the guard's own error is
  one helper (`test/helpers/ReentryAssertions.sol`), used by the Core's and the swap coordinator's
  tests.
- The Core's model states what a commit locks from a wallet once (`LockedFrom`, `CanLock`,
  `WalletsAfterLock`, `formal/FigaroCore.tla`), and the relay's model states once that nothing an
  operation depends on has died (`NoDepAmong`, `formal/RelayState.tla`). Every model passes with the
  state counts `docs/VERIFICATION_MAP.md` records.
- The prover's tests build the canonical batch's witness and take its commit from one function each
  (`canonical_guest_input`, `canonical_commit`, `prover/script/src/lib.rs`).
- The relay's submit route answers "the chain could not be asked" from one function
  (`unverifiable_at_the_door`, `prover/sequencer/src/api.rs`). The answer a sender reads is
  unchanged. The log line now carries what could not be read as a field.

### A batch verifier the deployment replaced is still read and acted on

A batch verifier accepts proofs for one program key for good, so a new proof program is a new
verifier at a new address. The processes committed through the earlier verifier stay there, with
their bonds, until their buyers resolve them. A redeploy of the verifier alone wrote the new address
over the old one in the deployment record, so the site and the SDK would have stopped showing those
processes and offered no way to resolve them. No token was at risk in the contract: the bonds stay
in the earlier verifier, and a tool that names it can resolve them. No such redeploy has run.

- **The record.** A verifier-only redeploy now keeps the verifier it replaces in the record's
  `retiredBatchVerifiers` (`scripts/deploy-sepolia.sh`). The list is a file's content. No contract
  and no call stands behind it.
- **Reading.** The SDK's readers and the site's readers read every verifier the record names. The
  site finds the verifier that holds a committed order by the order's own hash.
- **Acting.** A resolve, an attestation and a further order of a process are signed for the verifier
  that holds the process, and go to a relay checked against that verifier and its program key. The
  site refuses to sign an order for a relay that lands at another verifier.
- **Beginning.** No process begins on a replaced verifier. The checkout signs for the live verifier
  alone. The policy signer lists the replaced verifiers apart (`retiredBatchVerifiers` in the
  policy) and refuses, under one of them, an order that begins a process.
- **The agent.** `FigaroContext` reads every verifier and marks each process with the one that holds
  it (`Process.batchVerifier`), and `executeAction` signs for it.

This closes the last open finding of the two agent audits of the batch path (informed F5,
`docs/VERIFICATION_MAP.md` § 16.1). `docs/SCALING_STRATEGY.md` § "A verifier the deployment
replaced" describes it. Not done: a relay is bound to one verifier, so a process on a replaced
verifier needs a relay that still runs for it, and nothing in the repository starts or lists one.
### Standards and records: an event check, no MEV in Figaro, the two-paths model run

- **Every state-changing function emits an event.** `scripts/list-functions-without-event.py` reads each
  contract under `src/` outside the mocks and lists a state-changing function that emits none: 13
  functions in 10 files, none listed. The EthTrust row `req-3-event-on-state-change` reads Holds.
- **Figaro has no MEV.** A commit carries the amounts both parties signed and only the buyer resolves.
  The MEV at a swap is the exchange's, Uniswap's, not Figaro's: the party signs the most input the swap
  may take, and the coordinator refuses an output below the bond and returns the rest. The EthTrust row
  `req-3-block-mev` reads N/A by design, and the threat model's rows X-2 and X-3, the site's refusal of
  a slippage setting above 10% and the design decision on the salt say it in those terms.
- **The two-paths model.** `formal/ResolutionUniverses.tla` was run with its shipped settings: 726,863
  distinct states, the search complete, no error. With its one assumption set FALSE it fails the two
  invariants its settings name. `docs/VERIFICATION_MAP.md` § 7 and § 14 record the run.
- **The sealed exchanges.** The verification map said four weaknesses of the blind review stood open.
  Each is answered in the code with a test, and the row names them.
- **The swap coordinator's seller side** is tested against the real Permit2 and the real router: the
  seller's leg funds its bond, both sides fund theirs through the Sepolia router, and a leg the seller
  signed for the buyer's role is refused. Each of the three fails when the coordinator is made to
  check the seller's leg under the buyer's role. Task 15's test gap for it is removed.
- **The SDK's batch test helper** checks that a deployment and the installing of an account's code
  succeeded, as it already did for a call.

### Order fee: the SDK and the relay refuse a DAO address that holds no code

`docs/DESIGN_DECISIONS.md` § 62 says the DAO's address must hold code. The site checked it. The SDK
and the relay did not, so a deployment record or a relay's setting that named an empty address would
have sent the DAO's share, and every share transferred to the DAO, to an account nobody may hold.
`planOrderFee` now sends nothing to such an address, and the relay does not start with one
(`missing_code`). No such address was found in any record.

With it, the texts of the order fee agree with the code:

- The site gave an order that names a process design the reason "the order names no process design"
  when the deployment named no list of keys. It now says the list is missing. The fee is unchanged.
- The agent guide's example sent a commit to a relay with no payment. It now says that the policy
  signer signs no allowance, so an agent behind it commits on the direct path, and § 62 states that
  limit.
- `docs/README.md` and three rows of `docs/VERIFICATION_MAP.md` described a `commit` of the SDK that
  sends no fee. That function was removed in #680; the rows cite the tests that exist.
- One test is added: an allowance of exactly 4,096 bytes, the most the relay takes, is not refused
  for its length.
### Relay: the start script checks every address before it stops a running relay

`scripts/prover-box/run-sequencer.sh` reads the relay's addresses from the deployment record. Since
#717 an address the record lacked was read as blank: the script stopped the running relay and started
a new one, which refused to start, so a working relay was stopped and not replaced. The script now
checks the batch verifier, the DAO, the list of keys, the founder and the deployment block before it
touches anything, names what is missing and stops. A value given in the environment still stands in
for the record's. `scripts/prover-box/test-run-sequencer.sh` holds this, and CI runs it.

### Copy check: the lines after an import with no closing mark are read

`scripts/check-no-new-copies.mjs` skipped an import statement up to the line that ended it with `;` or
`from "…"`. A Python `import os`, and a script's or a workflow's line that begins with `import` or
`use`, has no such end, so the check stopped reading the file there: 987 lines in 14 files were never
compared, 286 of them in `scripts/test-formal-mutants.py` and 191 in `.github/workflows/foundry-ci.yml`.
An import now runs on only while a bracket it opened is not closed. Those lines hold no copy today. A
copy added in them would have passed unseen.

The advice the check prints when it fails now states the layers' rule: never move code into the Core's
folders, and never join two layers' files, to pass the check.
### Site: a wallet whose own code refuses its stake is offered a field for another address

A wallet controlled by a key alone always receives the native token. One that carries code (EIP-7702)
receives it only if that code accepts it, and the registry's transfer of a claimed stake to such a
wallet is refused (`TransferFailed`). The site tried the claim, stopped, and said only that the transfer
failed. It now says that the wallet's own code refused the stake, and shows a field for another address
on both claim screens: the one for a clause, an agreement or a process design, and the member's. The
next claim names the address entered, which both registries allow the registrant to do. The field
appears only after that refusal. Every other claim pays the wallet that posted the stake, as before.

### SDK: the field parser returns null for an object that holds a malformed field

`parseFieldSpec` promises null for any malformed field. For an object field one of whose nested fields was
malformed, it pushed the error and returned the object with that nested field dropped. `parseClauseSpec`
refused such a spec all the same, because it reads the errors. A caller that reads only what comes back
would have taken the shortened object. It now returns null. `sdk/tests/clauses/spec.test.ts` gains the
tests the reading of the SDK's uncaught mutants named for this file: lone surrogates at each edge, each
attribute carried badly, a field parsed whole, the shape of a blinding field in a set built by hand, and
the format a field takes from a sibling.
### Site: the registries page says a key's stake returns in two calls

The page `/registries` and the caption of its lifecycle figure said a clause's, an agreement's or a
process design's stake is withdrawn in a single call with no waiting. Since the registries were changed
it returns in two calls: the request ends the surfacing at once, and the stake is paid after the
cooldown fixed at deployment. Both sentences now say so.
### Site: the FAQ answer on loss and damage says cover comes from the seller's own savings

The answer to "How do I cover loss or damage?" on `/terms/faq` told a designer to pay an insurer, outside
the process or as a leg of it. It now says what the manual says: the seller makes the loss right before
the buyer resolves, from its own savings, which it can build by splitting its receipts after a
resolution. Cover from a common pool or a loan is ruled out, because tokens a seller need not restore
would reward one that keeps the goods and declares them lost.
### SDK: a DID document whose body breaks off is reported as a failed read

`resolveDidWeb` answered "DID Document is not valid JSON" when the body of the response broke off part
way. The fetch had failed, and the JSON was never read. It now answers "Failed to read DID Document",
with the cause. `sdk/tests/did.test.ts` gains 13 tests of the check of internal hosts and of the
resolver: each refused range at its first and last address with the public addresses beside it, each
spelling of an IPv6 address, and each document the resolver cannot use.

### SDK: an agent's fetch of a DID document refuses three more ranges of internal addresses

The check of internal hosts in `sdk/src/agent/did.ts` runs before an agent fetches another agent's
`did:web` document or posts to an offer endpoint. It now also refuses a private IPv4 address written in
the form a NAT64 gateway translates (`64:ff9b::/96`), the site-local range (`fec0::/10`) and multicast
(`ff00::/8`). The first matters to an agent on a network that is IPv6 only, which reaches its operator's
private IPv4 addresses through such a gateway. A public address in the NAT64 form still passes.
### Clause specs: the parser and the published format give the same verdict in six more cases

A test holds `parseClauseSpec` and the published format (`sdk/src/clauses/clause-spec.schema.json`) to one
verdict, so that a designer who checks a spec against one is never refused by the other. They disagreed in
six cases, and no clause in `clauses/` was among them. In each, the looser side now follows the stricter.

The published format now refuses what the parser already refused:

- an enum with no values;
- a bigint field's `min` or `max` that is not a decimal string;
- a default whose shape is not its field type's, and any default on an object field.

The parser now refuses what the published format already refused:

- a list item whose own `name` is empty or whose own `required` is not a boolean. Both are still replaced
  when the item is read.

Both now refuse an attribute that belongs to another field type, such as `min` on a string field. The
format's own text marks each such attribute "string only", "enum only", "array only" or "object only";
the parser ignored it, and the format checked only its shape. An attribute neither side knows is still
accepted.

Three rules cannot be written in JSON Schema, and the format's descriptions now say so: that a sentinel and
each label name one of an enum's values, and that a default lies among the values or within the bounds. The
parser refuses those, and a validator of the format alone does not.

One recorded verdict of the clause vectors changes with this: `formatFromField` on an integer field was
recorded as parsing, and is now refused.

### SDK: eight defects in the readers of a DID document, a clause spec and an agreement

Found by the reading of the SDK's uncaught mutants (issue #631). Each was run. None lost tokens, and none
let a bad order be signed.

- **`agent/did.ts`.** An internal name written with a final dot (`localhost.`, `vault.internal.`) passed the
  check of internal hosts, though it names the same host. One final dot is now removed before the
  comparisons. A verification method whose `blockchainAccountId` is not text made
  `extractEthereumAddresses` and `didDocumentMatchesAddress` throw. It now names no account.
- **`clauses/spec.ts` and `clauses/validate.ts`.** A bigint field's default was not held to the field's `min`
  and `max`, and a signed default parsed. Both are now refused, as an integer field's are. An enum's
  `sentinel`, which is never a valid input, was accepted as a value by `validateContent`. It is now refused.
  The label of an enum value named `__proto__` was lost. It is now kept.
- **`projection.ts`.** A field named after an inherited property, such as `constructor`, was read as holding
  a value it did not hold: its default was not filled, and the sign gate refused sound orders. Every such
  read now takes the record's own value. A received agreement whose `provenance` or a clause's `data` was
  `null` made the sign gate throw. It now returns that as its reason. A derivation, an input or a measure
  named `__proto__` in a spec's block vanished. It is now kept.

Nine tests are new, and each fails on the code as it was.

### SDK: the agent loops approve a bond correctly and stop at a transaction that reverted

Five defects in `sdk/src/agent/originate.ts`, found by running the file on a stand-in chain. None lost
tokens: a commit whose bond cannot be pulled is refused whole.

- **An unlimited allowance.** `approveBond` approved the standing allowance plus the bond. Over the largest
  allowance a token holds, which an unlimited approval sets, the sum did not fit and the call threw. It now
  sends nothing over that allowance, and holds any other sum to it.
- **Two approvals at once.** Two offers answered together, or two orders originated together, each read the
  same standing allowance, and the second approval replaced the first. One wallet's approvals of one token
  now run one after another.
- **A token that refuses to change a standing allowance.** Some tokens accept an approval only from zero or
  to zero. The approval is simulated first, and where the token refuses it the allowance is set to zero
  before the sum is approved.
- **An approval that reverted.** The receipt was awaited and its status not read, so a seller answered, and a
  buyer went on to commit, with no allowance on the chain. `approveBond` now throws.
- **A commit that reverted.** `originateChain` returned the hashes of a chain whose last commit had
  reverted as for a finished trade, and after an earlier one it sent the next order. It now throws, and the
  error names the order and how many were committed before it.

`originateProcess` still sends its commit without waiting for it, and its comment now says so.
`sdk/tests/originateApprovals.test.ts` carries both of the buyer's loops to their commits on a stand-in
chain: 14 tests, 8 of which fail on the code as it was.
### Contracts: the lock against re-entry uses the chain's transient storage

`FigaroCore`, `FigaroBatchVerifier` and `WitnessSwapAndCommitCoordinator` kept their lock against re-entry
in ordinary storage: one word of each contract's permanent state, written twice on every commit, resolve,
batch and swap. They now inherit OpenZeppelin's `ReentrancyGuardTransient`, whose lock is a word of
transient storage (EIP-1153) that is gone at the end of the transaction. The error a call back receives is
the same, `ReentrancyGuardReentrantCall`, and no interface changes: `abi/` is unchanged. A commit, a
resolve, a batch and a swap each use less gas, so every gas ceiling the SDK states still holds; the figures
were measured with the lock in storage and are not re-measured. The contracts need a network with
transient storage, which every network since Ethereum's Cancun fork has. `docs/DESIGN_DECISIONS.md` § 49
states the decision. Any deployment made before this change no longer matches the code, the Core's
included.

### Registries: a key's stake waits before it is returned, and a stake is paid to a named address

Two changes to `KeyRegistry` and one to `MembersRegistry`. Any deployment made before this change no longer
matches the code.

**The wait.** The list of keys returned an entry's stake in one call, `withdrawDeposit(kind, key)`. It now
returns it in two. `requestWithdrawal(kind, key)` withdraws the entry at once and for good, and starts the
wait. `withdraw(kind, key, to)` pays the stake once the registry's `withdrawalCooldown` has passed, and
never before. The deploy scripts give the list of keys the same wait as the members registry: 28 days on a
public network, none on the local chain. The entry and its content address stay on the chain, so processes
already running on a withdrawn entry read what they committed to. A rival that registers a designer's key
only to withdraw it, which cost it gas alone, now holds a whole stake for the wait on each key it takes. A
designer who releases a new version holds two stakes until the old one's wait has passed; that cost is
accepted. `docs/DESIGN_DECISIONS.md` § 41 is rewritten to say so.

**The named recipient.** A stake is in the network's native token. Both registries paid it to the caller
only, so an account whose code refuses a transfer of the native token could never take its stake back: the
stake stayed in the registry for good. This was a real loss of tokens, for such an account alone, and it is
fixed: `KeyRegistry.withdraw(kind, key, to)` and `MembersRegistry.withdraw(to)` pay the address the caller
names, and refuse the zero address (`ZeroRecipient`). A test registers from an account that refuses the
native token and claims the stake to another address, in each registry.

**Events.** The list of keys emits `WithdrawalRequested(kind, key, registeredBy, amount, releaseAt)` at the
request and `DepositWithdrawn(kind, key, registeredBy, to, amount)` at the payment. A reader takes an entry
as withdrawn from the request. `MemberWithdrawn` now carries the recipient.

**What follows the interface.** `abi/`, `sdk/src/abis.ts`, the SDK's readers (which fold the request), the
operated calls' function lists, `deployments/*.expected.json` (a `keyWithdrawalCooldown` beside the
members'), the deploy scripts, `scripts/reclaim-stakes.mjs` (which still reads an earlier registry by its
own shape), the monitor, and the site: the reclaim button first withdraws the registration, then reads
"Stake locked" until the chain says the wait is over, then claims the stake to the connected wallet. The
manual, the agent guides, `docs/VERIFICATION_MAP.md` (E-4, E-23), `docs/SHIP_READINESS.md`,
`docs/THREAT_MODEL.md`, `docs/AUDITOR_HANDOVER.md` and `docs/README.md` say the same.

**Tests and proofs.** `KeyRegistryTest`, `KeyBurnInOneTransactionTest` and `KeyWithdrawalReentrancyTest`
hold the two calls, the wait at its boundary, the re-entry and the recipient. Halmos gains three properties:
no claim succeeds before the wait is over, and in each registry the stake goes to the named address and to
no other; the one-shot property now keeps another registrant's stake in the registry as what a second
payment would take. `scripts/test-formal-mutants.py` gains a change of the code for each.

**A comment on the site.** `frontend/lib/semantic/processRecourse.ts` now says that its five layers are the
layers of recourse behind a trade, and no longer says that two dispute-resolution clauses exist today:
three are registered, and the reader recognises any of them by its article.

**Why a resolved process's record is kept.** `docs/DESIGN_DECISIONS.md` § 49 now states why
`resolveProcess` leaves a process's record and each order's status in storage: other contracts read the
record, a resolved process must read differently from one that never existed, the record is the second
guard against a replayed commitment, and the proof program mirrors the same refusal. No code changes for
it.
### Documents: the layers have one owner, and `CLAUDE.md` has a reader

`docs/README.md` gains a row for `CLAUDE.md`: its reader is a coding agent, and it summarises each fact with
a pointer to the fact's owner. Its paragraph on private tooling no longer says the agent's instructions are
private. `CLAUDE.md`'s eight layers now point to their owner, the paper "Figaro as a Cryptoeconomic System",
section 2 and Figure 1. Two false statements are corrected: `docs/VERIFICATION_MAP.md` section 16 said it
was organised by "six layers" and has five such sections, and the contract import check cited a section of
`docs/OPEN_WORLD.md` that holds no list of layers. No code changes.

### CLAUDE.md: what Figaro is for, and what the layers are

`CLAUDE.md` now says first what the design is for: the Core is a micro-economic protocol a builder trusts
and builds an economy on, the Core inherits its relative security from the network it is deployed on and a
builder inherits the Core's in turn to design Ricardian contracts, and the architecture exists to lower the
barrier to building one. It says the
layers are that builder's path outward from the network, names the eight with the data running beside them,
says they are not a way to sort code, and that a repeat is never
removed by moving code into the Core's folders or by joining two layers' files. It gives the argument
the inside-out firm arrives from, the Coasean collapse, and names the paper that owns it. Its rule on the
papers now tells an agent to read them for why Figaro exists and what it is for, and never for what the code
does. `docs/LEXICON.md` gains the outside word
"Ricardian contract", with its sense and Figaro's counterpart, the agreement, and rows for dispute
resolution, peer enforcement and data ownership.

### Supply chain: RUSTSEC-2026-0733 is set aside, with its reason

A new advisory names `eventsource-stream` 0.2.3: it panics when a server-sent event stream starts with a byte
order mark, and no fixed release exists. The crate reaches the relay and the proving harness through
`sp1-sdk`, which uses it in one place, its client of the Succinct network's TEE service. That client runs
only for a proof requested with `tee_2fa()`, and neither the relay nor the harness requests one, so the code
is never reached. The proof program does not compile the crate. The set-aside and its reason are in
`prover/.cargo/audit.toml`, `prover/deny.toml`, `prover/osv-scanner.toml`,
`vex/RUSTSEC-2026-0733.openvex.json` and `docs/AUDITOR_HANDOVER.md`. It is looked at again at every SP1
release and before any change that requests a TEE proof.

### Site: the registries' contracts are in the registries' folder again

Pull request #763 had moved the registries' contract file into the Core's file,
`frontend/lib/core/contracts.ts`, to remove a repeat. That joined two parts that are kept apart, so it is
undone. `frontend/lib/registries/contracts.ts` holds the KeyRegistry's and the MembersRegistry's interfaces,
kinds, addresses and address getters again, and the Core's file holds the Core's alone and imports neither
the registries' file nor the composability one. The comment that says so is restored. No behaviour changes:
the same names are exported, each from its own folder, and the tests stand in for each file separately as
before.

### Tests: places in sdJwtVc.ts that no test watched

No source line changes. No test would have failed had the SDK's SD-JWT VC verifier broken in the places now
held: a signature or a key of another form than the `alg`'s does not verify; an issuer key stated for a use
other than signing is not used; a claim answers no value and no path it does not hold; a status list token
is checked under the key its `kid` names and is read only for its own list and `typ`; an `exp` or a `nbf`
that is no finite number is refused; metadata that names another issuer, or both key sources, is not used;
malformed fields, disclosures, digests and queries keep the answer they get today; and a presentation with
no disclosure, a `nbf` already passed, or a list that holds an object or null verifies.

### Tests: places in clauses/safeRegex.ts that no test watched

Now held by tests: the verdicts on a range that starts below `-`, on a count under a quantifier and on an
optional item under a repetition; good patterns whose classes or quantifiers sit beside characters the
scanner treats specially, which parse; `isPortablePattern` refusing, without the parser's `RegExp` check, a
reversed range, an unclosed or nested class, a stray `)`, a space inside a count and a quantifier with
nothing to repeat; `safeRegexTest` refusing a value outside printable ASCII; and `portablePatternMatches`
reading `\s` and `.` on each ASCII code. No source line changes.

### Tests: places in the SDK's dispatch race that no test watched

No source file changes, and the code was correct in every place listed. No test would have failed had it
broken: a winner that returns, for the draft whole, a higher payment, another seller or a false signature
gives way to the next answer; a candidate signs no quote above its cap or in a token its policy does not
list; the buyer's pick wins over a cheaper seller, and a race closes once; the buyer refuses a quote whose
struct or agreement was altered; an answer to a public form that carries a signature is dropped; a
candidate says it is available only inside its own floors; and the bounds of a quoted figure, the running
total a quote keeps, and the paths a priced field may name. Each new case was seen to fail with a matching
line of `sdk/src/agent/dispatchRace.ts` broken.

### Tests: places in the SDK's agreement hashing and field disclosures that no test watched

No executable source line changes, and the code was correct in every place listed. No test would have failed
had it broken: a clause key that is not 32 bytes is refused, so a served copy cannot drop the order links
behind the signed root; a disclosed field opens only when its name is in the committed list, the list is in
name-hash order with no name twice and holds names only, the blinding value and every sibling are 32 bytes,
the value is there and the path has a length; a reader with the spec refuses a clause marked as signing an
empty set, and accepts a field whose name sorts before the blinding field's; a field whose value is null
keeps its name in the tree; content that is no UTF-8 decodes to no provenance rather than throwing; and an
entry or a member that is not well formed is refused rather than hashed.

### Tests: places in the SDK's Bitchat channel that no test watched

No source line changes, and the code was correct in every place listed. No test would have failed had it broken:
a decline from a peer other than the seller asked does not end an offer, sent whole or in fragments; a directory
that answers with a promise is waited for, and an unknown peer's offer does not reach the handler; a link whose
`send` rejects fails the buyer's call and is reported to the seller, with nothing left unhandled; two offers
waiting on one channel both get their answer; an offer over 65,535 bytes crosses and is answered; a message for
another recipient, type or kind draws no reply, and two selling ends do not answer each other; a reassembler holds
16 assemblies, takes one of exactly its cap and a total of 10,000 fragments, and refuses a fragment that does not
fit. The test of a policy decline now fails when the decline does not arrive. Each new case was seen to fail with
a mutant planted.

### Tests: places in checkoutPlan.ts that no test watched

The SDK's tests now hold that an entered quantity of zero or less is refused, that an item named `""` is a
named item, and that a booking window is read only from date-time texts, as its end less its start; that the
catalog's and the profile's values reach every composed clause, `false`, zero and negative numbers included,
under the values already held; that a buyer's value goes where it was addressed or is refused; that measures
and derived fields are written only from good inputs; that the seller plan holds every sub-order; that a clause
whose spec is not loaded is passed over; and what a review reads from the priced lines. No source line changes.

### The token report's fifth property in the design decisions, and what happens to withheld content

`docs/DESIGN_DECISIONS.md` § 9 names a call to an account's code on a transfer among what a party reads
about a token before it signs. The clause format's `disposition` description and the manual's clauses page
say what the code does with private content: none of it is pinned, a public place carries only the
fingerprint, and the content stays with the parties. `sdk/src/tokenReport.ts` declares its `transfer` and
`transferFrom` ABI once. No behaviour, hash or contract changes.

### SDK: a geohash's alphabet is checked, four validators refuse a key at two levels, logs are always in chain order

`validateContent` refuses a value under the geohash format that is not written in the lowercase base32 geohash
alphabet (`isGeohash`), the empty string and upper case included; before, only its length was checked.
The site's geohash field lowercases what is typed.
`validateCommitmentAgreement`, `validatePublicFormAgreement`, `assertAgreementSignable` and
`assertPublicFormAnswerable` refuse a design with a clause key at two levels, as the order fold does; before,
the registered agreement's values silently won. `fetchCoreEvents` returns every list in chain order; before,
it kept the node's order when the batch verifier answered no log. The published clause format's description of
`format` and `docs/DESIGN_DECISIONS.md` § 37 state the geohash rule.

### Tests: places in heldValues.ts that no test watched

No executable source line changes. Cases are added for the reader of which enum values a chain holds, each a
place where the code was correct and no SDK test would have failed had it broken: a value two courts carry is
not held; a hint that names no arbitrator or no policy registry is unread; no court is asked for after the
list's end; a KlerosCore court whose parents end at the forking court is no value's court; a court read with
no parent is unread; no document is asked for where a court has no policy; courts named like numbers are
held; the reason for an unknown standard names it; and `specHeldValues` names the malformed entries and maps.
Each new case was seen to fail against a mutant of the file.

### SDK: the token report reads a node's malformed answer as not determined

`readTokenReport` read a node's malformed answer to a call as the property being absent, and a malformed
simulation answer made it throw; both are fixed and now read "not determined". An `eth_call` answered with
anything but `0x` followed by whole bytes left out, without a word, the pause, the blocklist views and
ERC-777. An `eth_simulateV1` answer with a null block or a null call rejected the whole report, and a call
that was no object could be taken for a revert, which named a dependence on an account's code.
The balance trace now reads a null block as an answer of another shape, so the policy signer refuses it by
that reason where it threw before.

Tests are also added for places in the report where the code was correct and no SDK test would have failed
had it broken: each blocklist view answering alone, the EIP-1822 slot alone, a slot that cannot be read
before others, the walk over runtime code, answers of another form, the shape and status of a simulation,
logs without a marker, who is asked for a balance, and that no function that writes is called.

### Tests: places in the SDK's Uniswap v3 arithmetic that no test watched

A mutation run left changes to `sdk/src/uniswap-v3/math.ts` that no test failed under. The code was
correct; the tests were silent. Some of those changes would have priced a swap's input wrong by a large
factor. `sdk/tests/uniswapV3Quote.test.ts` now holds the arithmetic on pools whose positions are wide
apart or full-range, on very cheap tokens and very deep pools, on an empty stretch, a full bitmap word,
the exact edge of a range and both ends of the price range, on a walk that runs out of liquidity, and on
the exported functions called directly. The expected figures for made-up pools come from the
constant-liquidity formulas of a single range, not from a recorded pool or the code's own answers.

### Tests: places in the SDK's sealing of content that no test watched

No executable source line changes. No test would have failed had the code broken in these places: base64url as
a browser writes and reads it (the SDK's tests ran only Node's half); content that names another key, or
another version than the SDK's; a recipient, a recipient key or a thread id that `sealToKey` refuses; a reply
key's time and signature; an opened message with a missing field, or a reply key of null; the padded length at
an exact power of two; the names and texts of the three errors; and a fresh IV for each encryption. One test
drew both its keys at random, so that what it caught depended on chance; it now sorts them.

### SDK tests: places in the X.509 chain reader that no test watched

No executable source line changes, and the code was correct in every place listed. No test would have failed
had it broken: an anchor carried in `x5c` did not have to have signed the certificate below it; a certificate
that is no CA could sign another; a signature of another kind than the anchor's key passed; subjectAltName
entries of other kinds, issuerAltName and a DNS name sorting after the host bound an `iss`; a good signature
or key (high `s`, P-384, P-521, SHA-384, SHA-512) or a path length above the chain's need was refused; and
validity times were read in the wrong century or accepted though they do not exist. The test certificates are
now written in `sdk/tests/x509Der.ts`, which both test files read.

### Site tests: three tests the SDK's own tests also hold are removed

The site's copies of the member catalog parser's two cases, of `readBlockHints` given an unknown `combine`,
and of the commitment payload's deserialize stripping prototype-pollution keys are removed; the SDK's tests
hold each. No source file changes. Mutation runs on both sides judged them: every mutant of the files the
three reach was tested before and after, and none caught before is uncaught after.

### Tests: places in the SDK's log reads and grain cap that no test watched

No executable source line changes, and the code was correct in every place listed. No test would have failed
had it broken: a log from another contract whose address sorts above the one asked for is refused; the
running total of a batched process is the largest one, whatever order the node answers in; a `chunkSize` of
0 or less is refused before any query; which node errors are asked again, and after what pause, with the
jitter's draw fixed so a run's verdict does not depend on chance; `fetchProcessesResolved` reads no log past
its `toBlock` and resolves `"latest"` once; and which H3 indices, S2 tokens and Open Location Codes are
read or refused, a code with digits after its padding among them. Each new case was seen to fail with a
mutant planted. `fetchCoreEvents`'s comment now says that it keeps the node's order when the batch verifier
answers no log, and two test comments say that `9828308281fffff` has a reserved bit set, not another mode.

### Tests: what the relay's tick drops, queues again, cuts and holds

No source file changes, and the proof program is untouched. The relay's code was correct in each place; no
test of the crate would have failed had it broken. An operation built on a commit dropped at formation, as
unfunded, unpaid or too large, is dead-lettered with it, and one behind a funding read that failed waits with
it. A batch cut to the block's gas budget, its payments' gas counted, lands its prefix and leaves the rest
queued. No batch is built on a verifier root the relay holds no state for, and a batch whose answer is lost
is adopted from the held state. A failed send or a refusal that names one party queues the others again, and
a replayed root commit or an order not yet committed takes nothing with it that may still land. Each test was
seen to fail with its mutant planted.

### Tests: the relay's payment gate at startup, its settle cap and accounts without code

No source file changes, and the proof program is untouched. The relay's code was correct in each place; no
test of the crate would have failed had it broken. The relay program is now started against a stand-in node:
with every recipient set its orders pay, with none set it serves and builds no payment gate, and with an
operator account that holds no code it refuses to start. The contracts the landing calls that hold no code
are named by role. A settle cap past the block's headroom is refused, at startup's check and on the first
tick that reads the block, and an operation planned at exactly the cap is not dead-lettered. Each test was
seen to fail in Prover CI with its mutant planted.

### The token report reads a token that calls an account's code on a transfer

`readTokenReport` has a fifth property, `holder-call`. A token that calls the code of the account that
sends or receives it lets that code refuse a transfer, and an account with a private key can carry code
(EIP-7702). The report asks the ERC-1820 registry for the token's `ERC777Token` implementer, and simulates
a `transferFrom` and a `transfer` with probe code set at the accounts by a state override: the probe code
ran, or the transfer goes through only without it. A node that does not serve the simulation leaves the
property not determined. The module's documentation states what the two reads do not see. The site's token
panel shows each finding, and `ERC1820_REGISTRY`, `HOLDER_CALL_PROBE_CODE` and `HOLDER_CALL_PROBE_TOPIC`
are exported at the root. The report only reads: no contract of the protocol changes. The chain test reads
`MockReentrantToken` and a new mock, `MockERC20AsksItsSender`, which moves tokens out of an account with
code only on that code's answer.

### Tests: two places on the relay's order-fee path that no test watched

No source file changes, and the proof program is untouched. The relay's code was correct in both places;
no test would have failed had it broken. A node that fails while a share's recipient is asked is a failed
read, not that recipient's refusal, so the share does not go to the DAO
(`a_recipient_the_node_could_not_ask_is_not_one_that_refused`). An order submitted again while it waits,
queued, deferred or isolated, takes the new payment itself, and no other waiting order does
(`a_renewed_payment_lands_on_the_order_submitted_again_and_no_other`). Each test was seen to fail in
Prover CI with its mutant planted.

### Tests: the kernel's and the relay's removals that the mutation runs cleared

No source file changes, and the proof program is untouched. Tests that restate what another test already
checks are removed from three files: two in the kernel's tests (`parity.rs`, `state_tree.rs`) and five in
the relay's (`sequencer.rs`), 64 lines in all. Each crate was mutated with cargo-mutants before and after
the removals: 273 mutants a side for the kernel and 933 for the relay, every one tested on both sides,
and none caught before is missed after.

### Tests: the site's and the SDK's removals that the mutation runs cleared

No source file changes. Tests and assertions that restate what another test already checks are removed:
26 site test files lose 379 lines (three files go whole, and the helper `expectRovingTabIndex` goes with
its two callers), and 7 SDK test files lose 215 lines. Each source file a removed test reaches was
mutated on both sides, before and after the removals. A removal stands only where every mutant was
tested on both sides and none caught before is uncaught after; that held for every file.

### Six leftovers in comments, documents and one test file

No behaviour changes. The funding-leg receipts generator takes Permit2's address from the tests' one
declaration. One SDK comment says a private value is never pinned, the README's `stage` comment says
when a stage-0 attestation is read as a re-assertion, the analyst agent's document drops a kind of
attestation that nothing makes, and two line pointers land again.

### Site and test leftovers of the duplicate removals

No token is lost. No contract, hash or signing rule changes.

- **`CommitAct` takes the relay from `useCheckedRelay`**, and **`StoredDocument` reads its gateway
  answer through `gatewayAnswer`**.
- **Tests:** Permit2, the Sepolia swap router and the golden witness reference are each written once,
  in `test/fixtures/`.

### Comments and documents about attestations brought to the code

No behaviour changes. In the SDK, the site, the documents, the manual and two test files, statements
about an attestation's content, its clause data hash, its filing through a relay and two line pointers
now say what the code does. The header of `HalmosKeyRegistry.t.sol` states P2 to P4 as its tests
hold them.

### SDK: the order fold refuses a clause key at two levels

No token is lost. No hash, EIP-712 type, signing rule or output of a valid design changes.

- **`instantiateRootAgreement`, `blindedRootAgreement`, `planProcessOrders`,
  `reconstructOrdersFromProcessDesign` and `planSubOrderSellers` accepted a hand-built process design with
  a clause key at two levels.** The check stands in `foldedOrderClauses`, which all of them pass through,
  and covers the whole design. A direct caller of `instantiateRootAgreement` with another entry's
  agreement missing from the map is refused too ("not hydrated").
- The sign-gate functions called directly with a hand-built design do not apply the refusal.

### SDK: two more builders refuse a clause key at two levels; the site imports ABIs through one module

- **`buildChainOffers`, and so `originateChain`, and `buildQuoteRequest` accepted a hand-built process
  design with a clause key at two levels.** Each now refuses it before any signature or draft, as
  `buildBuyerOffer` does. No token is lost. No hash, EIP-712 type or signing rule changes.
- **Six files of the site imported ABIs from the SDK** that `lib/core/contracts` re-exports. They import
  them from there. A one-line comment in `orderCommitmentFlow.ts` puts seven line citations in the
  documents back on their symbols.

### The mutation workflow names the kernel's read mutant at its present line

`mutation-dispatch.yml` names the mutant read as equivalent at `lib/src/operation_stream.rs:125:66`.

### Site: the Core's and the registries' contracts are reached through one module

No behaviour changes. `frontend/lib/core/contracts.ts` holds the ABIs, the registry kinds, the addresses
and the address getters of both, and `frontend/lib/registries/contracts.ts` is deleted.

### Documents: changelog entries, counts and two comments brought to the code

Changelog entries, the verification map's line of the kernel's missed mutant, the EthTrust counts in ship
readiness, the three order-fee tests of #756 in the verification map with what Task 19 names, the lines
and files in the auditor handover's scope, where `loop_iter` is set, and two comments (the `KeyRegistry`
solvency property and the grain check in `validate.ts`).

### The site: three approvals read the deadline again, and a committed order is not approved for a second time

- **Three approvals skipped the deadline re-check.** "Authorize Payment" on `/sign`, the Permit2
  authorizations and a won race's bond approval at checkout were sent without reading the chain's time
  again. Each now calls `assertDeadlineStands` first and stops with its sentence. Fixed. No token was
  lost.
- **A second send of a committed order from `/orders` sent a bond approval first.** Before a bond approval,
  the accept and the send now read the committed orders and refuse in the words `/sign` shows. With the
  bond already authorized nothing is read and the Core's own refusal shows. A read that fails decides
  nothing. Fixed. No token was lost.
- **Other defects, fixed.** The deadline sentence showed twice on `/orders`; the order's card states it. The
  graph corpus read up to 250 attestation contents at once; it reads eight at a time, so many withheld
  contents take longer to recover. A sealing key the wallet did not sign was reported as missing on unsent
  sub-orders, on a race with no winner and on an undelivered order to an agent winner. The accessibility
  sweep audited a page before its content had loaded.
- **Repeated code stands once.** One `pageReadsChain()`, one `explorerUrl` and one `chainName`, the relay
  from `useCheckedRelay`, the registry family table in `lib/registries`, and the committed row decoded by
  the SDK's `parseOrderCommittedLogs`. The designer's new-process page has a top heading,
  `getSellerResolutionHistory` is `getBuyerOrSellerResolutionHistory`, and the metadata description of
  `/members/review` and the wallet line are reworded.

### SDK: five small defects, and two more inputs are refused

No token is lost through any of these. All are fixed.

- **A seller's wallet was handed the counterparty's extra keys.** `signCommitmentAs` passed the whole
  commitment object as the typed-data message. The message is the nine typed fields
  (`orderToCommitment`); no signature changes.
- **A design built by a caller's `readDesign` passed the one-level rule by.** `checkPayloadTerms` applies
  `assertClauseKeysAtOneLevel`, and `buildBuyerOffer` refuses a hand-built design with a clause key at two
  levels, as the seller legs do.
- **A rebuilt order-fee bundle was not simulated.** `planOrderFee` could return a plan that reverts when a
  recipient refused ETH. The rebuilt bundle is simulated too.
- **`prepareForCarrier` sealed an order over `MAX_COMMITMENT_PAYLOAD_BYTES`,** which the receiver refuses.
  It refuses it with the error `sealOrder` gives.
- **One test failed now and then.** The certificate `sdJwtVcX509Status.test.ts` gives as not base64 always
  encodes to text that is not.
- A missing Web Crypto in `newThreadId` fails as a `TypeError`. The refusal of `derives: null` in a clause
  spec is held by a test.

### SDK source: each repeated formatter, export and check stands once

The SDK and the site call one `formatValidationErrors` and one `bindingIdOf`; the SDK also exports `varint`,
`readVarint` and `lengthDelimited`. One function each folds a design's clauses (`foldedOrderClauses`), ranks
the cheapest reply, writes canonical bytes (`canonicalBytes`) and draws a salt or thread id. Hex comparison
is `hexEqual`, false where either value is missing, and max uint256 is viem's `maxUint256`. The devnet seller
script lower-cases the design hash in the binding id it writes. `validateDraft` and `validatePublicDraft`
take their arguments as a rest tuple and are not declared `async`. No hash changes.

### The order fee: guards, a failing batch, the allowance request and an agent's bundle have tests

Tests only; no source file changes. `sdk/tests/orderFee.test.ts` holds five guards a mutation run over
`sdk/src/orderFee.ts` found unheld. `sdk/tests/batch-revoke-e2e.test.ts` holds that a batch whose fee shares
fail does not land: no order is committed and nothing is paid.
`frontend/tests/e2e/relay-transport.devnet.spec.ts` holds that the seller's wallet alone is asked, once and
after the confirm, for the ETH allowance the confirmation showed. `sdk/tests/integration.test.ts` holds that
an agent's `executeAction` with its fee bundle commits the order and pays the designer, the DAO and the
founder.

### Tests: repeated steps and redundant cases are removed

The site's, the SDK's, the contracts' tests and the browser specs hold each repeated step, table and value
once. Three contract test cases whose behaviour another case asserts, and the `KeyRegistry` registrations in
the attestation suite's setup, are removed: `mewt` over every contract gave the same verdict for each of 604
mutants before and after. The SDK suite's harvest switch for the projection vectors is removed; the site suite
writes them. No product source changes.

### Mutation workflows: shards, a memory guard, and the relay's baseline passes

`mewt-rust-sdk-dispatch.yml` takes a `shards` input that splits one file's mutants across jobs.
`scripts/mewt-memory-guard.sh` runs each test command and records a timeout for a mutant that leaves less
than 3 GiB available. The concurrency group is the run id. `scripts/mewt-verdict.sh` fails a run whose every
mutant timed out. The relay's shards in `mutation-dispatch.yml` skip
`the_relay_s_prover_runs_the_guest_on_the_canonical_batch`, which cannot run under their 4 GiB address-space
limit; a mutant only that test catches is counted as missed.

### Scripts and dispatch workflows: one commit check, and stale statements corrected

The eight dispatch workflows call `commit-gate.yml` for the commit and HEAD checks. `seed.sh` reads a clause
key through `plan.mjs --get clause-key`, which exits 1 for an unknown reference. `docs/SHIP_READINESS.md`,
`docs/VERIFICATION_MAP.md` and three comments are corrected to what the repository holds.

### The site's source can be mutation-tested, by file

`mewt-rust-sdk-dispatch.yml`, the workflow that runs `mewt` over the Rust library and the SDK, takes a
third suite, `site`: the source under `frontend/app`, `frontend/components`, `frontend/hooks` and
`frontend/lib`, without `frontend/app/(marketing)/papers`. It is started by hand, one job for each file
the input `files` names; the list holds several hundred files, more than one matrix takes, so the site has no run of
every file. The tool, its pinned revision, its install and the verdict (`scripts/mewt-verdict.sh`) are
the ones the other suites use.

A mutant of a site file does not run the whole suite. Its test command is
`npm --prefix frontend test -- related --run --silent=true '<the file>'`: Vitest runs the test files
whose imports reach the file. The limit: a test that reads the file as text, or loads it by a path
built while it runs, is not selected, so a mutant only such a test fails is counted uncaught. A caught
mutant is caught; an uncaught one is read against the whole suite before it is called a gap. A file no
test reaches fails its job before `mewt` starts. For four files the selection was checked against the
whole suite: with the file made to throw when loaded, every test file that failed was in the selection.

No production code, test or coverage floor changed. No run of the workflow is recorded yet:
`docs/VERIFICATION_MAP.md` still reads the site's tests as not mutation-checked.

### The SDK exports `payloadOverLimit`

`@figaro-protocol/sdk/agent` exports `payloadOverLimit(text)`: whether a commitment payload's text is over the
256 KiB a channel carries, counted in UTF-8 bytes. The site's three channels used to restate the limit; they call it.

### Onboarding, page headings, loading lines and two FAQs

Each member onboarding page but `/members/review` writes its description once, for its metadata and its lead.
The FAQs of the `pos` and `local-commerce` process designs state the order fee beside the gas
(`docs/DESIGN_DECISIONS.md` section 62). The loading line of each query-parameter page and of
`/evidence-display` stands under the page's top heading, and the designer's view and edit pages have one. The
Sell through, Buy through and Catalog steps show a loading line and hold save while the published process designs
are read; `/members/review` shows a loading line while the registration is read and says when that read failed.

### One name: process design. And a token is a token

"Assembly" was the old word for a process design and stood in about 460 files. "Currency" stood for a token,
which is an asset and not money (`docs/OPEN_WORLD.md` § 1). Both are replaced across the SDK, the site, the
scripts, the agent prompts, the documents, the contracts' comments and the formal specs. No ABI changes.

**Breaking, in the SDK** (`@figaro-protocol/sdk`):

- `DiscoveryGraph.getAssemblies()` / `getAssembly(hash)` and `FigaroContext.getAssemblies()` are
  `getProcessDesigns()` / `getProcessDesign(hash)`; `DiscoveryEvents.assemblyRegistered` / `assemblyWithdrawn` are
  `processDesignRegistered` / `processDesignWithdrawn`; `ContextRefresh.newAssemblies` is `newProcessDesigns`.
- The property `assembly` of `HydratedProcessDesign`, of `BuiltProcessDesign` and of the result of
  `hydrateProcessDesign`, and the option `assembly` of `BuildOfferParams`, `BuildChainParams` and
  `BuildQuoteRequestParams`, are `processDesign`. `BoundProcessPlanInput.hydratedAssembly` is
  `BoundProcessDesignPlanInput.hydratedProcessDesign`.
- Names that said `Process…` for the design say `ProcessDesign…`: `ProcessDesignBindingRecord`,
  `ProcessDesignCheckoutLineItem`, `BuyerProcessDesignSubscription`, `ProcessDesignRegisteredEvent`,
  `ProcessDesignWithdrawnEvent`, `ProcessDesignRegistryEvents`, `ProcessDesignBindingCheck`,
  `parseProcessDesignRegistryLogs`, `parseProcessDesignBindingDocument`, `deriveProcessDesignWithdrawGate`,
  `checkSellerBindsProcessDesign`, `specIsProcessDesignScoped`.
- The option `currency` of `BuildOfferParams`, `BuildChainParams`, `BuildQuoteRequestParams` and `ReconstructParams`
  is `token`. `OfferPolicy.currencyAllowlist` is `tokenAllowlist`. `fillDeployTimeCurrency`, `deployTimeCurrencyOf`
  and the written design's field `deployTimeCurrency` are `fillDeployTimeToken`, `deployTimeTokenOf` and
  `deployTimeToken`. The policy refusals read "no token allowlist" and "offer token … is not in the policy allowlist".
- `resolveAuthoredClauseKeys` no longer refuses a document that carries `assemblyClauses` or
  `assemblyClauseVersions`: nothing writes them, and nothing has shipped.

**Names a hash covers change too, so no old name stands beside a new one:**

- A process design's field `processClauses` is `processDesignClauses`, its leaf label `figaro-process-clauses` is
  `figaro-process-design-clauses`, and the SDK's `PROCESS_CLAUSES_LEAF_KEY` / `PROCESS_CLAUSES_LEAF_LABEL` are
  `PROCESS_DESIGN_CLAUSES_LEAF_KEY` / `PROCESS_DESIGN_CLAUSES_LEAF_LABEL`. The hash of every process design that
  carries such clauses changes.
- A clause spec's `block.design.scope` is `"agreement"` or `"process-design"` (was `"process"`). Five reference
  clauses declare it. The scope stands in a spec's `block`, which a clause key does not cover, so only two keys
  change: `figaro-arbitration-kleros-core`, whose description names the scope, and `figaro-utility-token`, whose
  field `currency` is `token` and whose description no longer says the commerce clause carries the token (the
  commitment does). The four fixtures that freeze these values are regenerated.
- A member profile's field `processBindings` is `processDesignBindings` (`parseProcessDesignBindings`).
- A published process design's slug is `process-design-<first 8 bytes>` (was `asm-…`), and a draft's handle
  `process-design-draft-<random>`.
- The swap coordinator's internal argument `bondCurrency` is `bondToken`, and the contracts' comments say "native
  token" and "bond token". No ABI changes; the contracts' metadata hashes do, as with any change to a source file.

Nothing has shipped, so nothing reads the old names: a document written with one is refused or unread.

**Elsewhere:**

- The site: the registry explorer's family is `?family=process-designs`; the eight redirects from `/assemblies…`
  are gone; the onboarding draft keeps its bindings under `processDesignBindings`; a pasted composition is
  `{ "processDesign": …, "agreements": … }`. Test ids, file names and the folder `frontend/components/process-designs/`
  follow.
- The agent prompt is `ecosystem-agents/figaro-process-designer.md`, its manual page
  `/docs/building/agents/process-designer`, and the fetch tool's mode `figaro-fetch process-design <hash>`.
- The native asset is "the native token" where it read "the chain's own currency". "Fiat currency" and
  "local currency" stand.
- Contract comments, `formal/` and `certora/` still say "currency": a contract's comment is part of its bytecode's
  metadata, so those change with the next deployment.
- `scripts/check-no-new-copies.mjs`: a file moved or renamed brings its named values with it and is not read
  as a copy added.
- `docs/VERIFICATION_MAP.md` K-6 quoted `currency.safeTransfer`, which the contract does not hold; it quotes
  `token.safeTransfer`.

### The SDK's signature checks refuse what the Core refuses, the two-sellers race has its test again, and the compiler check runs

Decided after reviewing the duplicates work.

- **`verifyCommitmentSignature` and `verifyResolveProcessSignature` accept one signature form.** viem
  recovers the signer from the high-s twin of a signature and from one written with a last byte of 0 or 1.
  `FigaroCore` and the proof refuse both (`docs/THREAT_MODEL.md` C-8), so a check that exists to refuse early
  what the chain would revert passed them. Both checks now answer `false` unless the signature is 65 bytes,
  ends in 27 or 28 and has `s` in the lower half of the curve order (`sdk/src/commitments.ts`). No token was
  at risk: the chain reverted such an order.
- **`test_subOrder_staleRunningTotal_reverts` is back** in `test/core/kernel/FigaroCoreTest.t.sol`. It is
  the scenario of `docs/THREAT_MODEL.md` C-10, two sellers' sub-orders signed for one running total, and no
  other contract test has two sellers meet on one total. It now also checks that the refused order moved no
  running total and no token, and that the order signed again commits. `docs/VERIFICATION_MAP.md` K-5 cites it.
- **A registration with no profile URI shows no "Loading profile…" line.** `MembersRegistry.register`
  accepts an empty URI, and the member's page then showed the line for good
  (`frontend/components/members/MemberLanding.tsx`).
- **`scripts/check-solc-0839-bugs.sh` runs in the guards job** (`.github/workflows/guards-ci.yml`).
  `docs/VERIFICATION_MAP.md` cited it as evidence and no workflow ran it.
### Found by reviewing the duplicates work: a mutant runner that could not compile, a refusal read as a failed read

Found by reading every change of the duplicates work again, and by running each suite before it and after it.

- **The Certora mutant runner copies the harness's helper.** The verifier's harness imports
  `test/helpers/VerifierSteps.sol` since the harness steps were shared, and `scripts/test-certora-mutants.sh`
  copied only `src/`, `certora/` and OpenZeppelin into a mutant's tree, so no mutant could compile. It copies
  `test/helpers` too, and refuses, before any job is sent, a tree that lacks a file a harness imports.
- **An entry that fills a clause its agreement does not compose is a refused design.** `agreementClauses` throws
  `ProcessDesignRefusedError` for it, where it threw a plain error that the site read as a failed read.
- **A tool's release that cannot be read stops the job.** Four steps read `tool-versions` inside an `echo`, where
  a failed read left the release empty and the install took whatever was newest. Each reads first.
- **The guest key build runs cargo with `--locked`** (`scripts/prover-box/build-guest.sh`), as every other cargo
  call of the release does.
- **The checkout's refused-design test no longer depends on timing.** It read the whole page for "could not be
  read", and the token's own panel says exactly that once its read fails, so the test passed only while that line
  had not landed yet (it failed on an idle machine). It reads the page without that panel.
- **Three tests can now fail:** the figure's locked-equals-paid check sums the figures it draws, where it compared
  two written sums; the trailing slash of the site's address is read from `siteUrl`, where a URL hid it; a
  visitor that is no party is given the time a party's panels take to mount before their absence is asserted.

### Tests that could pass when the thing they name was broken, and the permit token's one symbol

Found by reading the 81 places where the SDK's tests and the browser specs did one step in two ways.

- **The local permit token is `MPMT` in the wizard too.** The wizard's quick-add named the local permit
  token `MOCKP` (`frontend/components/members/commonTokens.ts`) where the contract's symbol is `MPMT`
  (`src/mocks/MockPermitToken.sol`). A profile published before the chain read returned stated the wrong
  symbol. Local chain only; no token moves on a symbol.
- **`uniswapV3Quote.test.ts`:** the replay stand-in counts a read when it is asked, so "was not read" fails
  when the guard in `sdk/src/uniswap-v3/quote.ts` is removed.
- **`expectNoCourierDesignated`** requires the binding it reads; a profile that could not be read passed.
- **`members-onboarding.devnet.spec.ts`** no longer reloads when the promised seller page does not show.
- **`member-edit-ui.devnet.spec.ts`** counts page errors as well as console errors (`collectConsoleErrors`).
- **`payout-routing.sepolia.spec.ts`** keeps the sealing keys when it clears storage, as the two specs
  sharing its browser profile do; **`live-order.sepolia.spec.ts`** no longer waits for a checkbox the
  wizard does not render.
### The site: an order's deadline is read again when the party confirms

- **A deadline that passes with the agreement preview open stops the act before the wallet is asked.** The
  deadline was held against the chain's latest block only when a commit act was offered. When it passed
  while the preview stood open, the party confirmed, the act sent its bond approval, and only then the Core
  refused the simulated commit (`DeadlineExpired`): the party paid gas for an approval it could not use. No
  token was lost. The order flow now reads the chain's time once more right after each confirm
  (`assertDeadlineStands`, `frontend/lib/checkout/commitDeadline.ts`, called by the sign step and the commit
  step of `frontend/lib/checkout/orderCommitmentFlow.ts`), before a signature, a bond approval or a commit:
  past the deadline, or with the chain's time unread, it stops there, in the words the act card holds an
  order with, which stand once in that file. It covers the accept and both sends on `/orders`, every
  counter-signature and send on `/sign`, and the buyer's signature at checkout.
- `core-refusal-text.devnet.spec.ts` holds the new stop on a chain (no `OrderCommitted`, no bond moved, no
  approval sent), and holds the text of a refusal of the Core with one a page still reaches: one order
  accepted from two tabs, whose second commit the Core refuses (`ProcessAlreadyExists`).
- Tests: `frontend/tests/lib/orderCommitmentFlowSign.test.tsx`,
  `frontend/tests/components/OrdersListDeadlineAtConfirm.test.tsx`.

### The site: a refused process design reads as refused, `/sign` holds the deadline, and "Active" is one word

- **A refused process design is worded as refused.** A design the SDK refuses (`ProcessDesignRefusedError`:
  one clause key in the design's own clauses and in an agreement) showed as a network read that failed, with
  a retry. `hydrateOrReject` (`frontend/lib/registries/useAgreementRegistry.ts`) keeps the SDK's reason under
  the design's hash, and `ProcessDesignRefusedNotice` words it on checkout, the designer's view, the design's
  page and the `/sign` review, and every action that signs or broadcasts stops on it in the same words
  (`signingInputsOrRefuse`, `frontend/lib/checkout/orderCommitmentFlow.ts`). No commitment is built from
  such a design.
- **`/sign` offers no bond approval past the order's deadline.** The counter-sign step offered the approval
  past the deadline, and while the chain's time was unread; a party then paid gas for an approval it could
  not use. No token was lost. It is gated through `useCommitActReads`, as the `/orders` act card is, and says
  why.
- **"Active" is the one word for an unresolved process.** The orders list said "In progress" where the
  process's own page and the topology figure said "Active".
- The explorer's rosette carries its own test id, `wallet-belonging`.
- The site's coverage floors rise to 88.7 lines, 86.2 statements, 86.2 functions and 80.4 branches.

### The data explorer's wallet layer draws any wallet's belonging rosette

- **Any wallet, not only a member.** The wallet layer of `/data/explore` draws the belonging rosette
  for the address typed (`WalletBelonging` in `frontend/components/members/MemberBelonging.tsx`, placed
  by `WalletView` in `frontend/components/data/DataExplorer.tsx`): the same rings, the same lists in
  words and the same links to the market by token and by process design as on a member's page. A
  wallet with no member profile shows what it took part in and the balances asked for, and the
  profile's own line says it has none. The rosette's heading stands one level under the layer's, and a
  line under it says what backs each source, since it is not one of the layer's rows.
- **One reading, handed in.** `useMemberBelonging` (`frontend/lib/data/memberBelonging.ts`) takes the
  page's read of the profile and the corpus as the page read it. The explorer hands in the corpus it
  has read, so the orders are read once; a member's page reads the corpus as before. The profile is a
  source with a state like the other two: failed, not read yet or with nothing to read, each said in
  its own line, and a ring's line then says "profile not read". The balances are asked once the
  profile and the corpus have each answered or failed, and with no token named no endpoint is opened.
- Tests: `frontend/tests/lib/memberBelonging.test.ts`, `frontend/tests/components/MemberBelonging.test.tsx`,
  `frontend/tests/components/DataExplorer.test.tsx`.

### SDK: a clause key stands at one level of a process design

- **A design with one clause key at both levels is refused.** Clauses are assembled into an agreement
  and agreements into a process design, so a clause stands in the design's `processClauses` or in an
  agreement, never both. The builders refused it for a clause composed in the build, by the clause's
  declared scope. Nothing refused it in a design that was read: a hand-written design document, or a
  design binding an agreement registered elsewhere, could carry the key twice, and the readers then
  disagreed. The order plan and the agent's root agreement let the agreement's clause replace the
  design's whole, the site's checkout laid the design's fields over the agreement's, and the pin readers
  read one set or both, so with the `figaro-utility-token` clause an order could be signed in a token
  other than the one shown. `hydrateProcessDesign` (`sdk/src/anchored.ts`) now throws for such a design,
  naming the key and the agreement, keys compared without regard to letter case
  (`assertClauseKeysAtOneLevel` in `sdk/src/process.ts`). `buildProcessDesign` and
  `composeAuthoredProcessDesign` call the same function, so a registered agreement bound as is cannot
  bring the key in either. `hydrateProcessDesign` also throws for an entry that fills a clause its
  registered agreement does not compose, which each reader refused later (`agreementClauses`).

### SDK, site library, agent runtime and scripts: each repeated piece of logic stands once

- **The analyst runtime reports a design's pinned token.** The runtime folded each registered process
  design's clauses by hand and merged them shallowly, so a designer's utility-token pin was dropped when
  an entry filled another field of the clause that carries it, and when an agreement composed the clause
  the design pins in; the same token in two casings was two pins. It now hydrates the design
  (`hydrateProcessDesign`) and reads `designClauseSets` and `readUtilityTokenPins`, which move from the
  site to the SDK (`sdk/src/checkoutPlan.ts`), so the site and the runtime read one fold
  (`readDesigns` in `ecosystem-agents/runtime/analyst.mjs`). A design with an agreement that is not
  registered or cannot be read contributes no pin, as on the site; it contributed its design-scoped pin
  before.
- **Funding legs name no coordinator.** The site read each commit's swap coordinator from its receipt;
  the runtime read only the coordinator the deployment record names, showed no leg for a commit funded
  through any other and counted nothing unread. The discovery moves to the SDK
  (`discoverCommitFundingLegs` in `sdk/src/derive/fundingLegs.ts`) and both call it. The runtime now
  reads every commit's receipt, kept across resyncs, and its `/graphs` value-flow entry carries
  `fundingLegsUnread`: the receipts it could not read and the commits whose receiving contract does not
  answer `permit2()` and `router()`.
- **An order's commitment.** `committedRowCommitment`, the resolve and the attestation gas estimate build
  it with the SDK's `orderToCommitment`, which takes an order or a commitment; `committedRow`
  (`frontend/lib/core/store.ts`) is the one place the site's looser `Order` is read as one. A resolve
  over an open order with no token or no `checkoutHash` now throws before anything is sent.
- **Smaller ones.** `committedOrderLog` (the indexer) is the lookup of an order's commit and its path for
  the signature verdicts and the fee report. The site's fee recipients take the founder from the SDK's
  `founderOf`, whose refusal reads "this release states no founder's address…" where the site's read
  "This site states…". `STATED_CONSTANTS` (`sdk/src/releaseCode.ts`) is the one table of the constants an
  expected-values file states, for the site's release comparison and `scripts/check-deployment.mjs`.
  `cidOfUri` is exported by the SDK and replaces the runtime's `cidOf`. `groupByArticle` groups clauses
  by article for the clause inventory and the design's terms. `gatewayAnswer`
  (`frontend/lib/shared/ipfsService.ts`) tells an oversized document from a gateway that did not answer
  for the registry documents and the member documents. `A2aOfferResponse` is `HttpOfferResponse`. The
  export scripts list pages with `filesUnder`, `frontend/scripts/env-local.mjs` is the one parser of
  `frontend/.env.local`, `scripts/safe-treasury.mjs` holds the one Safe ABI, the live-batch driver draws
  its salt, chain time and deadline from the SDK, and the zero address is viem's `zeroAddress`.

### The site's pages and components: each repeated piece stands once

- **Sending an order both parties signed.** `/sign`, the `/orders` act card and the signed-by-both row
  each read the path, the relay, the bond approval and the deadline for themselves, with three sets of
  checks. One `useCommitActReads` with `CommitActButton` (`frontend/components/runtime/CommitAct.tsx`)
  serves the three. Past an order's deadline by the chain's latest block no send is offered; before,
  the `/orders` act card sent the bond approval first and the commit's dry run then refused, so the
  party paid gas for an approval it could not use, and `/sign`'s send had no approval step.
- **Reads keyed to their inputs.** Seven hand-written state machines are `useNetworkRead`. The audit
  page's clause evidence shows "Loading…" when the orders change, where it kept the earlier answer, and
  `/evidence-display` shows each link its own state, where the first link's failure stayed.
- **Reclaiming a registration's stake.** `ReclaimStake` (`frontend/components/registries/`) holds the
  gate, the labels, the caveat and the failure line for `ReclaimStakeRow` and the design view, whose
  title now says the design de-surfaces "for new compositions". A member's own stake claim is another
  call with no gate and stays apart; its failure line no longer prints a thrown value.
- **The sealing-key hold** is one `SealingKeyHoldNotice`, and each of its three surfaces names the
  member profile's Agents page as the place a key is published again.
- **Wrong copies set right.** `ContentImage` loads a changed source after an earlier one failed. The
  leave receipt states the cooldown while its read is out, where it said "now". Payout routing says
  the browser's storage refused a write, where it said "Not a valid address". A file picker empties
  after every pick, so the same file can be chosen again after a failed send. The share panel shows the
  commit deadline with its date. A figure whose decimals are unread shows nothing, where it showed a
  bare symbol. The agreement drawer's failure line is `text-error-fg`; `text-danger-fg` named no token.
  The default pricing token is offered only among the rows the save keeps. Catalog item clause fields
  are not marked required. Designer pages on a phone show the "Your wallet" group in the drawer.
- **One of each.** `Header` serves both wallet tiers under one `WalletTierShell` (`ToolsHeader` is
  removed); `designerViewHref`, `sellerPageHref` and `processAuditHref` build their routes at every
  site; `plural`, `presentValue`, `tokenFigureWithSymbol`, `useBusyAction`, `RegistryListState`,
  `findListingByAddress` and `formatBlockTimestamp` replace their inline spellings; `Button` gains the
  `quiet`, `quietLink` and `outlineSoft` variants and the `mini` size; `ClauseValuesEditor`,
  `ConfirmInline`, `FilePick`, `ChoiceRow`, `PageUnread`, `StatusPill`, `IconFrame`, `TextLines`,
  `HeroActionStrip` and `PROSE_LINK` each carry what several files wrote out.

### The site's unit and component tests: each helper, stand-in and fixture stands once

- **Inline designs refuse an agreement of no clause.** `hydrateAuthored(…, { compose: false })` in the
  site's tests keyed inline clause sets without the refusal the SDK tests' helper carries, so a site test
  could build a design the list of keys would refuse. Both suites' rule now stands in
  `test/fixtures/hydrateInline.ts`, and `rootAndSubDesign` goes through it. Two cases of
  `checkoutAgreementGroupsVersion.test.ts` had built such a design and now compose one clause.
- **The loaded clause specs in the hook's own shape.** `tests/support/clauseSpecsLoaded.ts` answers every
  field of `ClauseSpecsState`; eleven files that wrote the answer in four shapes import it.
- **One module for each thing several files wrote.** Among them: the order-commitment flow's stand-ins
  and the signing wallet (`orderFlowQuiet`, `signingWagmiMock`), the content address of a text
  (`contentAddress`), a commitment's signature (`signCommitment`), a spec load (`loadPinnedSpecs`,
  `loadPinnedBesideFiles`, `authoredSpec`), the gas-priced client, a drawn design's snapshot, a relay's
  status, the write-site scaffolds, the checkout and order page harnesses, a made-up order and a made-up
  clause. `narrow()` moves to `test/fixtures/narrow.ts`.
- **The tab row has a test of its own** (`tests/components/Tabs.test.tsx`), and cases that asserted the
  same behaviour of the same code through the same path in two files stand once.

### The registries explorer's count line names the set its sentence names

- **The total follows the stake view.** `/registries` printed its count as "N of M", and M counted the
  rows with a live stake whatever the stake view, so a family with one withdrawn entry among 41 read
  "41 of 40 clauses" under `stake=all` and "1 of 40 clauses whose stake was withdrawn" under
  `stake=withdrawn`. M is now the family's rows in the view: the live set, the withdrawn set, or every
  registration read (`stakeViewTotal` in `frontend/lib/registries/explorer.ts`, on the one rule the
  selection reads). The line's wording is unchanged.

### Four small defects in the site's code

- **An unused provider.** `MockCommerceProvider` leaves `frontend/lib/checkout/CommerceProvider.tsx`: it
  was declared, not exported, and used nowhere. A stray semicolon leaves that file and
  `frontend/lib/checkout/index.ts`.
- **The process graph's handlers.** `TopologyCanvas` gives its nodes a changed `onAddSubOrder` or
  `onAddParent` when the handler changes alone. The effect that builds the nodes left both out of its
  dependency list, so a node kept the old handler until the orders changed. The props' comments describe
  the + button and the picker the node has, where they described dragging.
- **A chain of no orders.** `StackedBondChainFigure` draws nothing for an empty `legs` list, where it
  threw. Every mark of the figure is one order's or a total over the orders.
- **One top heading on a page whose subject rides in the address.** `/communities/agreements` carries
  its own title as its `h1`, outside the boundary that reads the address, so the prerendered page has it
  with or without a design named; it had none either way. `QueryParamPage` takes the page's `title` and
  shows it as the `h1` above the line that says the address names none; with a subject named, the
  subject's view carries the heading. `tests/components/MarketingPagesLinks.test.tsx` holds every
  marketing page to one top heading, with no page left out.
### Site tests: the read states four pages lacked, and a batched order's panels on the order page

Tests only; no page changed.

- **Read states.** A page of the app is held, for the read its content comes from, to a case for the
  read that failed, the read that answered with nothing and the read in flight, each showing what is its
  own and nothing of the other two. The cases added: `/s/view` in flight and with no catalog for the address; `/processes/designer/view`
  with the scan of the published process designs failed, in flight and answering with no registration of
  the slug; `/members/manage` with the registration read, or the owed-stake read of an unregistered
  wallet, in flight; `/members/review` with the registration read failed or in flight, the stake read
  failed or in flight, and the published process designs failed, in flight or empty. The wizard steps'
  in-flight case now holds that no row shows.
- **A batched order's panels.** `/orders/view`, rendered from the batch verifier's logs with an agreement
  whose clauses declare the address and the content panels, shows each party both panels with the line
  that says no send is offered, and no send control; on a direct order both panels mount without the
  line (`OrderTimelineBatchPathActs.test.tsx`). The panels' own case, with the counterparty's key known,
  is `CeremonyPanelsRoundTrip.test.tsx`'s.

### The site's coverage figure counts all of the site's source

- **The measure.** The site's coverage counts every `.ts` and `.tsx` file under `frontend/app`,
  `frontend/components`, `frontend/lib` and `frontend/hooks`, whether a test loads it or not
  (`coverage.include` in `frontend/vitest.config.ts`). It counted only the files a test loaded, and six
  build scripts with them; the scripts leave the count.
- **The tests.** Twenty-three test files cover the source no test loaded: the cart store, the checkout
  hook and its provider, the wallet and device-location hooks, the wagmi configuration, the error
  boundary, the member and assembly components, the topology canvas, four figures, the layouts and
  headers of each tier, and every marketing page outside the papers. The papers pages have no unit test
  and count at zero.
- **The floors.** The `frontend` floors in `coverage-floors.json` are the figures over all the source:
  lines 87.9, statements 85.4, functions 85.3, branches 79.2.
### A member's page draws the wallet's belonging rosette

- **One reading, two questions.** Who took part in which process is read once in the SDK
  (`participation`, `sdk/src/derive/queries.ts`) and asked by market (`participationByMarket`: the
  wallets and process designs of each market, drawn by process design, by token or by both) or by
  wallet (`participationOfWallet`: the process designs and tokens of the processes a wallet took part
  in, as buyer or as seller, with the processes and orders counted on each side). The data explorer's
  market layer uses the first (`drawMarkets`), where it held its own copy; a process with no known
  process design is counted under its token and under no design.
- **The rosette** (`frontend/components/members/MemberBelonging.tsx`, on `/s/view`). A heavy ring for
  each token and a light ring for each process design, every ring through the one wallet. A process
  design a token gates is drawn inside that token's ring; one whose gate was not read is dashed. The
  list beside the figure says the same in words, each token linked to its market in the explorer by
  token and each process design to its market by design. Twelve tokens and twelve process designs at
  most are drawn, and the page says so when it cuts the set.
- **Three sources, kept apart** (`frontend/lib/data/memberBelonging.ts`): the tokens and process
  designs the member's profile names; the processes the wallet took part in, from the corpus the
  explorer reads; and the balance of each token those two name, one `balanceOf` call for each. The
  page asks no balance of any other token and says that this is not everything the wallet holds. A
  source that failed or is still being read says so, and its facts are then missing, never "none".
  Nothing is stored, and no line grants or refuses anything.
- Tests: `sdk/tests/graphProjections.test.ts`, `frontend/tests/lib/memberBelonging.test.ts`,
  `frontend/tests/components/MemberBelonging.test.tsx`.

### The data explorer draws a market by process design, by token, or by both

- **The word.** `docs/LEXICON.md` and the manual's nouns page gain **market**: the value that flows
  through, and is captured by, a process design, a token, or the two together. It is read from the
  chain by whoever reads it and stored nowhere. A token marks a market in two ways, both signals the
  Core never reads: a seller's profile names its tokens, and a designer's token gate pins one token in
  a process design.
- **The tab.** "Market shape" on `/data/explore` drew a market by process design only. The reader now
  chooses process design, token, or process design and token (`?by=`), and one function keys all
  three (`drawMarkets`, `frontend/lib/data/explorer.ts`) over the SDK's unchanged `marketShape`. Each
  row states, per token, the payments committed, the payments transferred at resolution and the
  payments committed and not yet resolved; no amount is converted, priced or added across tokens.
  A row says how its token was fixed, from the registered process designs the page loaded: a
  designer's token gate, or none, where the buyer picked from the tokens the seller's profile names.
  Drawn by token, a row names the process designs that gate on the token and the ones its processes
  are attributed to. Every row lists the wallets that took part in the orders the page read. The page
  reads no member profile, and says so.
- **The order.** The rows keep the neutral order, the block of each market's first commit. The
  reader may order them by name or by a count on the row (`?sort=`); no amount orders them, since two
  rows may be in two tokens.
- **The corpus** (`frontend/lib/data/graphCorpus.ts`) no longer stores a market shape; it carries the
  tokens each loaded process design pins (`pinsByDesign`, `readDesignUtilityTokenPins`).
- Tests: `frontend/tests/lib/dataExplorer.test.ts`, `frontend/tests/components/DataExplorer.test.tsx`.
### Contract tests and formal harnesses: each helper stands once

A third search for repeated code in the contract tests, the mocks, the Echidna harness and the Certora
harnesses. No deployed contract changed. The verifier's stream walk refuses an undefined tag in two
passes, and one mutant of that refusal survived two mutation runs because the test's entry was too short
for the attestation branch to accept: `OperationStreamVectorsTest` now sends a whole attestation under an
unknown tag, which fails against the mutant (`docs/VERIFICATION_MAP.md` § 14). The Certora harnesses call
the contracts' own code for the order hash (`CommitmentTypes.orderHashOf`) and for the verifier's steps
(`VerifierSteps`), in place of copies of both. The Echidna harness's `echidna_` declarations are the one
list of its properties. In the tests, the empty batch and the mock
program key stand in `test/helpers/BatchHashes.sol`; one-order and two-order lists, the commitment's JSON
and the harvest step in `SigningTestHelper` and `FigaroCoreFixture`; the swap coordinator's order and
signed leg in the new `test/helpers/WitnessSwapLegs.sol`; the reentering receiver and the ether rejecter
of the registry tests in `src/mocks/`. `MockWitnessPermit2` takes Permit2's structs from the
coordinator's interface. Four tests that scanned recorded logs for an event now state all its fields
with `vm.expectEmit`.
### Scripts, workflows and the prover's tests: each repeated step stands once; three checks that did not run now run

- **The seeding refuses a wrong signer.** `scripts/seed/seed.sh` compared the signer's address with the
  plan's wallet through `lower`, a function no file had defined since the comparisons moved to
  `same_hex`, so both sides were empty and no signer was refused off a fork: a wrong Ledger path or key
  would have registered from another wallet. It calls `same_hex` now, and
  `scripts/seed/test-seed-signer.sh` holds the refusal with no chain.
- **The devnet suite's watched paths are one list.** `.github/workflows/devnet-e2e-ci.yml` named them
  in the push trigger and again in the `scope` job, and a pull request that touched only one of eleven
  paths the second list lacked (`scripts/deploy-common.sh` and the devnet actions among them) merged with
  the suite skipped. The push trigger has no filter now; the `scope` job matches both events' changed
  files against `watched()`, and a push that touches none of them ends there.
- **Wallet code that runs out of gas is a verdict.** The relay read the error of its `isValidSignature`
  simulation by the send path's rule, so code that ran out of the gas the relay plans was a failed read
  (`503`, retry) where a revert was a refusal (`400`). `is_evaluated_refusal`
  (`prover/sequencer/src/submitter.rs`) reads every simulation's error: the payment's, a share's and the
  wallet code's. The send path keeps `is_deterministic_send_error`.
- **The relay's release reads the key of the binary it packages.** The `box-build` action reads the
  guest build's key and the built relay's and fails unless they are one key; the release, the key
  preview and the walkaway take the action's outputs. The release ran the key program a second time and
  never asked the relay.
- **Path filters name every local action** (`.github/actions/**`): a change to the `foundry`,
  `rust-toolchain`, `sp1`, `protoc` or `kubo` action alone started none of the jobs that use it.
- **Local deploy and fork rehearsals.** `deploy-local.sh` reads forge's addresses with
  `printed_address` and names one forge did not print, where it ended with no message. The rehearsal's
  port check, funding, settings and registrations-only check are functions of `scripts/anvil-fork.sh`,
  used by `fork-rehearsal.sh` and `test-deploy-resume.sh`; a rehearsal of a chain with no router is no
  longer asked for `SWAP_ROUTER`. The box starts its fork through `start_anvil_fork`, with its pacing,
  and installs SP1 through `scripts/prover-box/install-sp1.sh`, as the `sp1` action does.
- **Actions in place of repeated steps**: `mewt` (both mutation workflows; the contracts' run gains the
  330-minute stop), `cargo-tool`, `pypdf`, `prover-cache`; Frontend CI and the site export install
  through `sdk-frontend-install`, and `frontend-install` is gone. Semgrep, Slither, mewt, pypdf,
  cargo-audit, cargo-deny and the SDK's npm are lines of `tool-versions`.
- **Guards**: `scripts/guard-common.sh` holds the whole-tree scan of two guards; `lint-chain-gas.sh`
  has one extract and one check.
- **The prover's tests** build signed commits, resolves and attestations, batches, root orders and
  keys through `figaro-test-support`, and the relay's unit and integration tests share their router
  harness, builders and doubles through `prover/sequencer/tests/support/mod.rs`. In the relay, the
  settle cap's check, the funding reads, the `settleBatch` encoding, the native run of a batch, the
  mempool's re-indexing and the start-up refusals each stand once; no refusal, served text or gas
  figure changed. Seven tests whose assertions another test makes on the same input are removed.
  Nothing compiled into the proof program changed.
### The SDK's tests and the browser specs: each repeated helper stands once

- **`proveAndSettle` has one test file.** `sdk/tests/proveAndSettle.test.ts` holds every test of the two
  files that were, on one stand-in relay and one stand-in chain; `relayProveAndSettle.test.ts` is gone.
- **SDK test helpers.** `madeUpCommitment.ts` holds the made-up commitments, `bytes.ts` the byte helpers of
  the two reference implementations, `presentationStandIn.ts` the stand-in presentation verifier.
  `batchHarness.ts` exports `deployContract` and `sendCall`, `coreLogs.ts` `coreEvents`, `offerHandshake.ts`
  the offer tests' policy, deadline, design and draft, `parties.ts` the coordinator and the frozen
  vectors' parties, `specFixtures.ts` `blindingField`. The suites' relay listens on the loopback address
  alone.
- **Browser spec steps.** `devnet-steps.ts` holds `fundDevnetWallets` (minting through `mintTestTokens`),
  `registerAgreementFromDrawer`, and the search for a rate-priced design by its shape. `devnet-helpers.ts`
  reads the members registry through the SDK's ABI and holds `latestMemberProfile`.
- **`seedRegisteredMember` asks the registry.** It registers or updates by the registry's own `registered`
  view and sends the deposit the chain states, where it counted events and sent a fixed amount.

### The site's reads keep a failed read apart from an empty one

- **One read hook.** `useNetworkRead` (`frontend/lib/shared/useNetworkRead.ts`) reads network state when a
  hook's inputs change: pending until the load for the current inputs answers, failed when it rejects,
  and never an earlier answer for later inputs. The gas cost, the relay's payability, a payload's path,
  the swap coordinator, a registered design, the checkout's payment quote, the held values, a process's
  resolve capacity, a member's resolution history and a member's profile document are read through it.
- **A wallet's processes** (`useWalletProcessIds`) are a read: a history that could not be read is
  `failed`, where it was an empty list, and another wallet's processes are no longer shown while its own
  are read. A process's resolve capacity and a member's resolution history are shown only for the process
  or member they were read for.
- **A registration's stake** is read by `readRegistrationDeposit`
  (`frontend/lib/registries/registrationDeposit.ts`) for the list of keys as for the members' registry:
  registering a clause, an agreement or a process design now refuses, with "nothing was sent", a read
  that fails or answers with no amount.
- **The designer pages' link card** carries the site name and the card image (`ogCard`), which its
  hand-written block left out.

### A fee whose transfer may have failed is named unread

`orderFeePaidIn` read the order fee from the calldata of the transaction that committed an order, and
stated every transfer in the bundle as paid. A bundle can mark a transfer as allowed to fail, and
Multicall3 then goes on past it when it fails: the transaction lands, the commit with it, and that
transfer was not paid. For such a bundle the function now answers `{ unread }` with the reason, and the
audit and evidence reports name the order's fee as unread in place of stating a payment. No bundle this
project's tools send allows a call to fail, and the signer's gate refuses one that does, so only a
transaction built by other means is read differently.

### Five jobs written twice have one implementation each

- **A wallet's own bond** on a commitment is `ownBond` (`frontend/lib/core/walletProcessQueries.ts`),
  null for a wallet that is neither party. The orders page showed such a wallet, or no wallet, the
  seller's bond and read an allowance for it; the sign page showed it a bond of zero. Both now show
  no bond.
- **A failed read** is classed by the SDK's `contractRefusal` as a revert, an answer with no data, a
  call that ended on the INVALID instruction, or the read's own failure. It reads the error's name,
  JSON-RPC code 3 and the node's words, so an error of another copy of viem, and a revert a node
  words under another code, read as a revert in the held-values reader, the token report and the
  site's getter read. Each keeps the kinds it took as an answer: a list ends on a revert or INVALID
  and never on no data; `paused()` is absent on a revert alone; a getter is absent on a revert or no
  data and never on INVALID.
- **An order fee's bundle** is parsed by the SDK's `orderFeeBundleIn`. `orderFeePaidIn`, the signer's
  gate and the reports' signature reader split the bundle through it, and each rule on top is
  unchanged.
- **Whether runtime code pushes a constant** is the SDK's `codePushes`, which replaces
  `codePushesSelector` and the text search of `scripts/reclaim-stakes.mjs`. It walks the opcodes and
  takes a constant of 1 to 32 bytes pushed by any PUSH wide enough: a push wider than the constant
  needs now counts in the SDK and the script, and the script no longer matches bytes inside another
  push's data.
- **Asking a log range again** on an empty or short answer is the `asks` option of
  `fetchLogsChunked`: `first-non-empty` (the site, two asks) or `fullest` (the monitor, three). Both
  rules are as they were.
### One implementation for ten small jobs

Ten jobs the SDK and the site each wrote more than once now have one implementation each. The SDK
exports `hexEqual` (`sdk/src/types.ts`): two hex values are the same whatever their letter case, and a
missing value equals nothing, itself included. Every two-sided lowercase comparison of hex values in
`sdk/src` and the site calls it, where the inline form threw on a missing value. `isNewProcessId` is
the one reading of "this commitment opens a process" and takes a missing id as not new; the site's
three strict comparisons now read an id written with `0X` as new, as the id's own derivation does.
`computeDeadline` takes its time to live as a number or a bigint, and the site's `chainDeadline` calls
it with `readChainTimestamp`. A token figure with its symbol is `tokenFigureWithSymbol`
(`frontend/lib/shared/utils.ts`): while the token's decimals are unread it is empty, where three
panels showed the symbol alone. The SDK also gains `b64UrlDecodeCanonical`
(`sdk/src/handoff/ecdh.ts`) and `bigintAsDecimal`, a `JSON.stringify` replacer.
### One read of a committed order's signed edges, and one definition of a wallet's processes

The site read an order's edges off the agreement held under its `checkoutHash`; the SDK's
`processEdges` first checked that the agreement's leaves hash to that `checkoutHash`. The check is now
in one function, `signedFollows` (`@figaro-protocol/sdk/derive`), which `processEdges` and the site's
canvas, order page and evidence file all read through. On the site, an agreement that does not hash
to its order's `checkoutHash`, or whose topology leaf holds a blank link or is no list, now gives that
order no edge, where its links were read before with the blank ones dropped. The site's fetch already
refuses such a document, so no page changes for an agreement read from the network.

`FigaroContext.getMyProcesses` takes its list from `walletRecord`: a process is the wallet's when the
wallet is the buyer or the seller of one of its orders. It was the root buyer or a seller before.
FigaroCore refuses a later order whose buyer is not the root buyer, so the two agree on every process
a chain holds. The SDK also exports `parseKeyRegistryLogs`, the parse of the list of keys' events by
kind, which the site's one fold of the three families reads.

### One reading of a clause spec's `block` hints

The SDK and the site each parsed the design and checkout hints of a clause spec's `block`, with
different rules. `readBlockHints` (`sdk/src/projection.ts`) is now the one reading: it returns the
hints, or the errors by path and no hints. The site's load (`parseBlockBinding`) calls it and parses
only the attributes the site alone presents, and the site's accessors read the SDK's hints.
`parseProjectionHints` throws for a `block` it used to read in part: a fills list holding an empty
name, a catalog measure with no `from` or an empty `combine`, a scope outside `"agreement"` and
`"process"`, a missing `design` or `article`, a malformed mark or derivation. `clauseSpecViewAtUri`
returns null for such a spec. A catalog measure under an empty key is left out. The SDK no longer
exports `parsePricedLinesMark`, `parseCheckoutDerivations`, `parseTimeWindowMark` and
`parseEndpointsMark`; it exports `readBlockHints`, `readProjectionHints` and `parseFieldNameMark`.
### The contracts' coverage floor counts deployed contracts only

The Foundry coverage figure counted test files, deploy scripts, mocks and the Echidna harness beside the
contracts. Three Halmos files that the run never executes held it near 76% of lines, and it moved whenever
test code was added or removed, so the floor was set down twice to follow it. `scripts/coverage.sh` now
leaves those files out of the count. The deployed contracts measure 100% of lines, 100% of functions and
98.9% of branches (91 of 92; the one is `DuplicateCommitment`, which no call reaches, `docs/DESIGN_DECISIONS.md`
§ 52). Those are the floors, and they only rise.

### No insurer or lender in the documents

Three passages named an insurer or a lender: as a third party that relies on the data
(`docs/DATA_LAYER.md`), as an outside service at the edge (`docs/OPEN_WORLD.md`), and as the seller of a
parallel process that covers weather or disruption (`docs-site/site/building/design-a-composition.mdx`,
two places). Neither has a role beside the Core: cover that comes from outside a wallet pays a seller
that keeps the goods, which breaks the first Nash equilibrium. A party covers a loss from its own
savings. The passages now say so or name neither.
### The relay reads the latest block in one place

The relay read the latest block twice: once for the batch's clock and the block's gas limit
(`latest_header`, `prover/sequencer/src/submitter.rs`) and once for the base fee the order fee is
defined by (`read_base_fee`, `prover/sequencer/src/payment.rs`). `read_base_fee` now calls
`latest_header`. One answer changes: when the node returns no latest block, a quote or a payment
check fails with "the node returned no latest block", where it said "the latest block has no base
fee". A block that has no base fee, and a read that fails, are reported as before.
`the_base_fee_read_tells_no_block_from_no_base_fee_from_a_failed_read` in `payment.rs` holds the
three.
### The relay's release builds its guest by the box's recipe; scripts and workflows share one copy of each step

`sequencer-release.yml` built the guest in SP1's image named by its tag alone, while
`scripts/prover-box/build-guest.sh` pulls the image by a pinned digest. The release now runs that
script (through `.github/actions/box-build`, as the key preview does), so a release refuses a checkout
that differs from the tagged commit and builds in the pinned image; its notes give the same command.
Nothing the guest is built from changed.

A caller meets these changes:

- **A relay's verification key** is read by `relay_vkey` (`scripts/deploy-common.sh`) at every shell
  and workflow site and in `scripts/check-deployment.mjs`: a key is `0x` and 64 hex digits from a
  run that ended with status 0. `deploy-local.sh` no longer exports a malformed value, and
  `test-deploy-resume.sh` refuses when the relay prints no key; the walkaway workflow takes upper-case
  digits.
- **Tool releases** (Foundry, Halmos, Medusa, TLC with its sha256) are stated in `tool-versions` and
  read with `scripts/tool-version.sh`; `scripts/fetch-tlc.sh` downloads the TLC jar CI runs.
- **The local chain** is started by `start_devnet_anvil` (`scripts/devstack-common.sh`) for
  `devup.sh` and CI, with as many accounts as `test/fixtures/anvilAccounts.ts` holds.
  `scripts/setup-local.sh` is gone: `devup.sh` is the one way to bring up the devnet.
- **Coverage** leaves out the tests `scripts/coverage.sh` names, and `foundry.toml`'s coverage
  profile names none.
- **Import remappings** are `remappings.txt`'s alone; `foundry.toml` states none, and forge resolves
  the same eight as before.
- `scripts/test-tla.sh` finds a `TLA2TOOLS` given as an absolute path.

### The data explorer ranks nothing

The data explorer (`/data/explore`) put the process designs with the most processes first, the clause
families with the most attestations first and the tokens with the most processes first. A ranking by
a count is the one thing on the site a fake order can buy, so no count orders a row now. Process
designs and clause families stand in the order each first appeared on the chain, by block, a tie
broken on the row's own key; tokens stand in the order of their addresses, since the value-flow graph
holds no block for a token. Every count is still stated on its row. The explorer has no control for
the reader to sort by a column, and this change adds none. The order is in
`frontend/lib/data/explorer.ts` (`marketRows`, `overlayRows`, `denominationRows`) and is tested in
`frontend/tests/lib/dataExplorer.test.ts`, where a row with the higher count is given first and must
not come out first.

### No copy of existing code is added

A pull request that adds a copy of code the repository already holds fails CI
(`scripts/check-no-new-copies.mjs`, the `no-new-copies` job of `guards-ci.yml`). A copy is eight
consecutive lines of code standing in two places, in any language: contracts, Rust, TypeScript, scripts,
workflows and tests. The check compares the change with the branch it merges into and keeps no list of
allowed copies; a copy that was there before passes until it is removed.

The same check reads named values. A declaration `NAME = <value>` whose value holds a long literal (an
address, a key, a hash, a phrase) and which a second file declares under the same name with the same
value is a copy of one line, and adding one fails. `--list-values` prints those the tree holds.

It also reads a copy whose names were changed. Eight consecutive lines that are the same once every
name and every literal is set aside are a copy too, and adding one fails. `--list-renamed` prints those
the tree holds.

One more place for a copy the tree already held is a copy added: the check let a third place pass, because
it knew the lines. And the code helpers kept in a `fixtures` folder are read (`test/fixtures/hydrateInline.ts`
among them); the folder's data was never a language the check reads.

### A share paid to the DAO stays its own transfer

Where an order has no designer, or a designer's or the founder's account refuses ETH, that share is
paid to the DAO as its own transfer, at its own value and in its own place, beside the DAO's own
share. It was added into the DAO's share before, as one transfer. With no designer an order's fee is
now three transfers: the designer's 60% to the DAO, the DAO's 30% to the DAO and the founder's 10% to
the founder. The fee and what each address receives in total are the same. One rule divides the fee on
both paths (`orderFeeShares`, `sdk/src/orderFee.ts`; `order_fee_shares`, `prover/sequencer/src/fee.rs`),
held to the vectors both read (`test/fixtures/order-fee-vectors.json`), which changed with it. In the
relay's landing transaction a transfer of zero wei to the DAO now stands only for a share of zero wei.
`OrderFeeShare.role` no longer says who was paid: `to` does. Only `prover/sequencer` changed in the
prover: the proof program and its verification key are the same.

### The reports read a batched order's fee

The audit and evidence reports read the order fee from the transaction that committed the order, and
named every batched order's fee as unread. They now read the transaction that lands the batch
(`batchOrderFeesPaidIn`, `sdk/src/orderPayment.ts`; `frontend/lib/data/audit/orderFeesPaid.ts`): the
fee, each address paid and who paid, on the same line of the timeline and the same rows of the
statements as a direct commit's. The order's share of the batch's gas, which the operator keeps, is
not in the fee.

The relay's landing transaction now says which order paid what (`bundle_calldata`,
`prover/sequencer/src/payment.rs`). Every commit has three transfers, the designer's, the DAO's and the
founder's in that order; a share of zero wei is a transfer of zero wei to the DAO in its place, where
it was left out before. An operator that is the order's buyer or its seller pays for it from its own account and
redeems no delegation for it, where it redeemed one that came beside the order before, so a commit has
a redemption exactly when the operator is no party of it. The site asks the other party of such an
order for no allowance, and its confirmation says the operator pays. The DAO is asked whether it
accepts a transfer of zero wei too, and when it refuses nothing is sent. A batch landed by a
transaction laid out otherwise has its fees named as unread, with the reason. Only `prover/sequencer`
changed in the prover: the proof program and its verification key are the same.

### The two Nash equilibria

The documents, the manual, the site and the agent prompts name both of the protocol's mechanisms, each
with its own Nash equilibrium: asymmetric bonding, between the buyer and each seller, and buyer dominance
with atomic resolution, among the sellers. `docs/THEORY.md` states them in plain words, `KERNEL_EQUILIBRIUM`
carries them as `mechanisms`, and `scripts/lint-equilibrium-owner.sh` fails when a page it reads drops one.

### A member's tax number, on the invoice

A member profile has an optional `taxNumber`, which the profile form asks for with the notice that the
profile is public. The commercial invoice names the seller's and the buyer's, each read from the
profile in force when the order was committed, so a later edit changes no invoice already issued. A
profile that cannot be read is listed among the evidence file's missing parts.

### The order fee, and no florin

The florin, the designer rewards and their counter (`FlorinToken`, `UsageCounter`, `RpgfMinter`,
`IFlorinMinter`) are deleted, with their deploy steps, tests, proofs, pages and documents. The batch
verifier no longer carries uses, so the guest and its program key change. The Core is unchanged. In
their place the SDK and the site charge an order fee when they send a commit: a third of the gas of
commit and resolve at the base fee, 60% to the designer of record of the order's process design while
its registration stake stands, 30% to the DAO's treasury and 10% to the founder, in one Multicall3
transaction with the commit. A share that cannot be paid goes to the DAO, so the fee is the same
(`docs/DESIGN_DECISIONS.md` § 41 and § 62).

### The agent's commit pays the order fee; the SDK states the founder's address

`executeAction`, `originateProcess` and each order of `originateChain` send their commit through
`commitWithOrderFee`, so an order an agent opens pays the same fee as one a person sends from the site.
The agent module's `commit`, which sent the commit alone, is deleted: the SDK has one function that
sends a commit. `commitWithOrderFee` takes the deployment's
addresses and the order's process design, and reads every recipient itself: the designer from the list
of keys, the DAO from the record, the founder from `FOUNDER_BY_CHAIN`, which an SDK test holds to
`deployments/<chainId>.expected.json`. `planOrderFee` takes the chain id and no founder. The policy
signer grants Multicall3's `aggregate3Value` and reads the bundle: ETH transfers of at most one
order's fee at the transaction's fee cap, then one allowlisted committing call, none allowed to fail.
A policy written before this grants no Multicall3 call, and is derived again from its record
(`sdk/scripts/signer-policy-from-record.mjs`).

### The order fee in the audit and evidence reports

The reports show the order fee a direct-path commit paid, read from the commit's own transaction
(`orderFeePaidIn`, new in the SDK's root): the amount in ETH, who paid it and each address paid, on
the commit's line of the timeline, and in the financial statements a row for the account that paid
(`StatementOrder.orderFee`, `FinancialStatements.native`, the `commit-order-fee` leg). A batched
order's fee and a transaction that cannot be read are named unread.

### The order fee on the batch path

The relay charges each commit the same order fee, and its share of the batch's gas, from the wallet of
the party that sends it. The party grants the relay's operator an allowance in ETH (ERC-7715, ERC-7710),
and the operator's account draws the payments, pays the shares and calls `settleBatch` in one transaction
through its own EIP-7702 code. The proof program and its key do not change.

- **Relay.** `POST /submit` takes `payment` beside a commit and answers `402` for one nobody pays for.
  `GET /quote` states the operator, the recipients, the base fee and the most an order's gas share comes
  to. `DAO_ADDRESS`, `FOUNDER_ADDRESS`, `KEY_REGISTRY_ADDRESS`, `BASE_FEE_HEADROOM_PCT` and `LANDING_SECS`
  configure it; without the first three the relay takes no commit. The operator's account needs
  EIP-7702 code.
- **SDK.** Root: `batchOrderCost`, `orderAllowanceRequest`, `grantsOrderAllowance`,
  `requestOrderAllowance`, `signOrderAllowance`, `ETH_ALLOWANCE_PERMISSION`, `DELEGATION_FRAMEWORK`,
  `BatchOrderCost`, `ExecutionPermissionRequest`,
  `WalletRpc`. `/agent`: `batchPayment`, `parseSequencerQuote`, `SequencerPayment`,
  `SequencerProvenance`, `SequencerQuote`, `SequencerClient.quote`, and the payment argument of
  `SequencerClient.submitCommit` and `submit`.
- **Site.** The confirmation shows the fee, the gas share and the allowance on the batch path. The
  checkout offers the batch path only to a wallet that grants the allowance.

### SDK since `sdk-v0.1.2`

`@figaro-protocol/sdk` stands at `0.2.0` in `sdk/package.json`. This list is the change in the
exported names of each entry point between the tag `sdk-v0.1.2` and the tree. The entries below it
give the detail of each change.

#### Added: credential presentations

- **Root.** `presentationChallenge` (and `PresentationChallenge`) derives the challenge a
  presentation is bound to, the order's `orderHash` under the contract signed for, with its audience.
  `registerPresentationVerifier`, `checkPresentation`, `presentationRequestsOf`,
  `checkAgreementPresentations` and `makePresentationAttachments`, with `PresentationCheckInput`,
  `PresentationShown`, `PresentationVerifier`, `PresentationVerifierResult`, `PresentationOutcome`,
  `PresentationAttachment`, `PresentationMaker`, `OrderPresentationContext`,
  `AgreementPresentationRequest` and `AgreementPresentationOutcome`: an open registry of verifiers
  keyed by standard, of which the SDK registers none. `verifySdJwtVcPresentation`,
  `sdJwtVcVerifier`, `SdJwtVcVerifierOptions`, `SD_JWT_VC_STANDARD` and `SD_JWT_VC_FORMAT`: one
  verifier a builder may register, for SD-JWT VC (RFC 9901; draft-ietf-oauth-sd-jwt-vc-28), with
  the request's query read as a DCQL credential query of format `dc+sd-jwt`. It reads the issuer's
  keys from the issuer's JWT VC Issuer Metadata through the check's `fetchJson`, or from a resolver
  the builder passes, and never from the holder's `issuerMaterial`; a key it cannot obtain gives
  `unchecked`. A verified outcome shows that the presentation verifies under SD-JWT VC against the
  stated request for this order; never that the subject is the wallet's holder or that the issuer
  is honest. It is selective disclosure and not zero knowledge.
- **`/clauses`.** `PRESENTATION_REQUEST_FORMAT`, `PRESENTATION_FORMAT`, `parsePresentationRequest`,
  `parsePresentation`, `encodePresentationRequest`, `encodePresentation` and `presentationFieldsOf`,
  with `PresentationRequestV1`, `PresentationV1`, `PresentationFormatParse` and `PresentationFields`.
  The two formats are published as `presentation-request.schema.json` and `presentation.schema.json`.
- **`/agent`.** `CommitmentPayload.presentations`; `AgentPresentationOpts`;
  `SellerOfferHandlerOpts.presentations`, with the outcomes handed to `accept` as its second argument;
  `OriginateParams.presentations`.
- **`/handoff`.** `b64UrlEncode` and `b64UrlDecode` are exported from the module that already held them.
- **Clause spec.** `clauses/figaro-credential-proof.json`: a request the designer fills, and a private
  stage-1 presentation with its blinding field.

#### Breaking

- **Registries: one list of keys.** `CLAUSE_REGISTRY_ABI` and `ASSEMBLY_REGISTRY_ABI` are removed.
  `KEY_REGISTRY_ABI` and the kinds `CLAUSE_KIND`, `AGREEMENT_KIND` and `PROCESS_DESIGN_KIND` replace them.
- **Assembly is process design.** `AssemblyTemplate`, `TemplateAgreement`, `TemplateOrderNode`,
  `PlannedTemplateOrder`, `RegisteredAssembly`, `AssemblyBindingRecord`, `AssemblyCheckoutLineItem`,
  `BoundAssemblyPlanInput`, `BuyerAssemblySubscription`, the `Assembly*Event` types,
  `buildAssemblyTemplate`, `serializeAssemblyTemplate`, `planTemplateOrders`,
  `reconstructOrdersFromTemplate`, `deriveAssemblySlug`, `parseAssemblyRegistryLogs`,
  `specIsAssemblyScoped` and the `template*` helpers are removed. The root exports `ProcessDesign`,
  `ProcessDesignAgreement`, `ProcessOrderNode`, `PlannedProcessOrder`, `RegisteredProcessDesign`,
  `ProcessBindingRecord`, `ProcessCheckoutLineItem`, `BoundProcessPlanInput`,
  `BuyerProcessSubscription`, `buildProcessDesign`, `serializeProcessDesign`, `planProcessOrders`,
  `reconstructOrdersFromProcessDesign`, `deriveProcessDesignSlug`, `parseProcessRegistryLogs` and
  `specIsProcessScoped`. In `/derive`, `deriveAssemblyWithdrawGate` is removed;
  `deriveAgreementWithdrawGate` and `deriveProcessWithdrawGate` are added.
- **Section is clause.** `AgreementSection`, `computeSectionLeaf`, `buildSectionInclusionProof`,
  `getSectionDataBytes`, `sectionDataHash`, `sectionByField`, `sectionsByField`,
  `withholdSectionContent`, `writeTopologySection`, `computeAgreementHash` and the `fill*Section(s)`
  fillers are removed. The root exports `computeClauseLeaf`, `buildSignedClauseInclusionProof`,
  `buildRegisteredClauseInclusionProof`, `getClauseDataBytes`, `hashClauseData`,
  `withholdClauseContent`, `computeTopologyLeaf`, `topologyLeafBytes`, `agreementHashOf` and the
  `fill*Clauses` fillers.
- **Settlement is resolution.** `calculateSettlement`, `SettlementBreakdown` and `SettlementUniverse`
  are `calculateResolution`, `ResolutionBreakdown` and `ResolutionUniverse`. In `/derive`,
  `projectSettlementGraph` and the `Settlement*` graph types are `projectResolutionGraph` and
  `Resolution*`.
- **Catalogue is catalog** in the member types: `CatalogItemMetadata`, `MemberCatalogMetadata`,
  `PricingCatalog`, `parseMemberCatalogDocument` and `specCatalogFills` replace their `Catalogue`
  spellings.
- **The running total.** `fetchCumulativeValue` is `fetchRunningTotal`.
- **The designer rewards.** Every export of the florin and the designer rewards is removed. From
  the root: `FLORIN_TOKEN_ABI`, `USAGE_COUNTER_ABI`, `RPGF_MINTER_ABI`, `EV_USAGE_RECORDED`,
  `RPGF_FORMULA`, `RPGF_MIN_SELLERS`, `RPGF_SCORE_SCALE`, `RPGF_PERIOD_COUNT`, `usageScore`,
  `computeRpgfAllocations`, `computeUsageAccruals`, `fetchUsageRecords`, `fetchBatchUsageRecords`,
  `buildUsageClaims`, `fetchUsageClaimContext`, `RpgfAllocation`, `UsageRecord`, `UsageAccrual`,
  `UsagePeriodAccrual`, `ClauseOrAssemblyAccrual`, `BatchUsageRecord` and `UsageClaimContext`. From
  `/agent`: `recordProcessUsage`, `UsageRecordingEntry`, `UsageRecordingReport` and
  `SequencerUsageClaim`. The deployment record's `usageCounter` and `rpgfMinter` go with them.
- **Removed with what they served.** `EV_ORDER_CURRENCY` (the event left the contracts),
  `CommitmentMirror`, `validateBonds`, `DisclosureCalendar`, `DisclosurePolicyEntry`,
  `specDeclaresField`, `specDeclaresContentField` and `specIsMandatory`.
- **The swap.** `PERMIT2_ABI` and `QUOTER_V2_ABI` are removed; Permit2 and the router are read from
  the swap coordinator (`readSwapCoordinatorContracts`). `SWAP_ROUTER_02_ABI` and
  `UNISWAP_V3_FEE_TIERS` move to `@figaro-protocol/sdk/uniswap-v3`.
- **`/agent`.** The relay's state views are removed: the `Sequencer*View`, `SequencerBatch*`,
  `SequencerContent*` and `SequencerRetentionWindow` types, `fromSequencerCommitment`,
  `fromSequencerSig` and `parseWireQuantity`. A relay serves no state; a reader rebuilds it from the
  chain.
- **`/clauses`.** `EMPTY_CONTENT`, `MAX_PATTERN_TEST_INPUT` and `isPotentiallyCatastrophicRegex` are
  removed. A pattern is matched in linear time under `MAX_PATTERN_LENGTH`, `MAX_PATTERN_REPEAT`,
  `MAX_PATTERN_EXPANSION` and `MAX_PATTERN_WORK`.
- **`/handoff`.** `verifyEcdhMessageFromCounterparty`, `ecdhAuthText`, `verifyEcdhMessageAuth` and
  `HandoffKeyMessage` are removed, and `HandoffChannel` no longer has `sendHandoffKey` and
  `onHandoffKey`. A sender signs `handoffMessageTypedData`, EIP-712 typed data under the domain of
  the contract the order lives in that names the kind, the ceremony, the sender, the recipient, the
  sender's time and the body's hash. A reader calls `verifyHandoffMessage`, which checks the
  ceremony, the counterparty as sender, a time later than the last accepted, and the signature.
  `sendEcdhPubkey` and `sendWrappedKey` take the `ts` the sender signed.
- **The deployment record names only what the deploy deployed.** `FigaroAddresses` loses
  `permit2`, `swapRouter` and `multisender`, and `FigaroDeploymentRecord` loses those three and
  `swapQuoter` and `rpcUrl`. `addressesFromDeploymentRecord` maps none of them, even from an older
  record that carries them. Read the swap coordinator's Permit2 and router from the coordinator
  with `readSwapCoordinatorContracts(client, coordinator)`; choose the payout-splitting contract
  and the JSON-RPC endpoint yourself.
- **`/agent`: the offer travels sealed.** `HttpChannel`, `A2aChannel`, `BitchatChannel` and
  `postOffer` seal the offer to the seller's published sealing key, read through the
  `MemberProfileReader` the caller hands them (`sealing`), and taken only when the seller's wallet
  signed it. A seller that publishes no key is sent nothing: they throw `NoSealingKeyError`, or
  `UnboundSealingKeyError` for a key its wallet did not sign, and no option sends an offer unsealed.
  `makeHttpOfferResponder`, `makeA2aOfferResponder` and `serveBitchatOffers` take the seller's own
  sealing key and a reader for the buyer's, and answer sealed, to the reply key the buyer signed
  or to the buyer's published key its wallet signed, whatever form the offer came in. A buyer with
  neither draws no answer (HTTP `412`), the handler does not run, and no option answers unsealed. A
  rejection's text to the carrier is the fixed "offer rejected", for an offer that came unsealed
  too; the handler's own text stays with the seller. An unsealed answer
  is never read as the seller's. A responder refuses a sealed offer whose commitment names another seller. The two
  responders return the result beside the body (`answer`). `a2aMessageFromOffer` and
  `offerFromA2aMessage` are removed; `a2aMessageFromWire` and `wireFromA2aMessage` carry the
  sealed string. `MAX_BITCHAT_OFFER_PACKET_BYTES` grows to hold a sealed message. A race
  (`startRace`) seals both of its steps: each candidate's ask, in the agreement's public form, and
  the whole order the winner alone receives.
- **`/handoff`: no unsealed send.** `HandoffChannel` no longer has `sendCommitmentPayload`. An
  order goes sealed to its recipient's published key (`prepareForCarrier`); `onCommitmentPayload`
  and `onAnyCommitmentPayload` still receive an unsealed order another builder's sender sent.
- **The member profile's buyer list is `buyerProcessDesigns`.** `MemberProfileMetadata.buyerAssemblies`
  is removed, and `parseMemberProfileDocument` reads the process designs a member buys through from
  `buyerProcessDesigns` alone; a profile that carries only `buyerAssemblies` has no buyer side.
- **The process design schema is `src/process-design.schema.json`.** Its `$id` is
  `https://figaro.org/schemas/process-design.json` and its title "Figaro Process Design";
  `src/assembly.schema.json` is removed.
- **A clause that binds the whole process design declares `block.design.scope: "process"`.** The
  published format `src/clauses/clause-spec.schema.json` takes `"agreement"` or `"process"`.
  `specIsProcessScoped` reads `"process"`, and `buildProcessDesign` and `composeOrderAgreement`
  refuse a composed clause whose scope is any other value, `"assembly"` included.
- **A process design carries its whole-design clauses in `processClauses`.** `ProcessDesign.processClauses`,
  the `processClauses` argument of `buildProcessDesign` and the `processClauses` field of
  `process-design.schema.json` replace `assemblyClauses`; `resolveAuthoredClauseKeys` refuses a
  document that carries `assemblyClauses`.
- **The process design tree's leaf domain is `keccak256("figaro-process-design-leaf")`.**
  `PROCESS_LEAF_DOMAIN_LABEL` is `"figaro-process-design-leaf"`, and `PROCESS_LEAF_DOMAIN` is its hash,
  so every `processDesignHash` and every provenance leaf that names one is a new value.
- **The process clauses leaf is keyed `keccak256("figaro-process-clauses")`.**
  `PROCESS_CLAUSES_LEAF_LABEL` (`"figaro-process-clauses"`) and `PROCESS_CLAUSES_LEAF_KEY` replace
  `PROCESS_TERMS_LEAF_LABEL` and `PROCESS_TERMS_LEAF_KEY`.
- **The process design module is `src/process.ts`.** `src/assembly.ts` is removed; the root entry
  point exports the same names.

#### Added

- The order fee: `ORDER_FEE_GAS_DIVISOR`, `ORDER_FEE_SHARES`, `MULTICALL3_ADDRESS`, `MULTICALL3_ABI`,
  `orderFee`, `orderFeeShares`, `orderFeeBundle`, `coreCommittingCall`,
  `planOrderFee`, `readBaseFee`, `readProcessDesigner` and `commitWithOrderFee`, with `OrderFeeRole`,
  `OrderFeeRecipients`, `OrderFeeShare`, `OrderFeeQuote`, `ProcessDesigner`, `ProcessDesignerReader`,
  `Call3Value`, `CommittingCall` and `OrderFeePlanClient`.
- Two entry points: `@figaro-protocol/sdk/relay` (`proveAndSettle`: a buyer proves and lands its own
  resolution on the batch path) and `@figaro-protocol/sdk/uniswap-v3` (`quoteExactOutputFromPools`).
- The private field tree of a clause, and the disclosure of one field against the signed
  fingerprint: `clauseFieldTree`, `clauseFieldLeaf`, `clauseFieldBlinding`, `discloseClauseField`,
  `verifyClauseFieldDisclosure` and `verifyClauseFieldInAgreement`.
- Reads of a process whichever path made it: `readProcessState`, `fetchProcessesResolved`,
  `isProcessRoot` and `fetchLogsChunked`.
- In `/agent`, the batch-path attestation (`batchAttestationTypedData`, `ATTEST_SELLER_TYPES`,
  `ATTEST_BUYER_TYPES`) and the deadline cap (`checkDeadlineCap`, `DEFAULT_MAX_DEADLINE_SECONDS`).
- In `/handoff`, sealing to a recipient's public key: `sealToKey`, `openSealed`, `prepareForCarrier`,
  `SEALED_MESSAGE_VERSION`, `SealedOpenError`, `NoSealingKeyError` and the types `SealedMessage`,
  `SealedContents`, `SealedOpenRefusal` and `CarrierForm`. A fresh temporary key seals each message;
  the recipient's address, its key, the thread id and the payload, and an optional reply key with its
  sender's signature (`SealedReplyKey`), travel inside, padded to a power-of-two length.
  `SEALED_MESSAGE_VERSION` is 2; `openSealed` and `prepareForCarrier` take the thread id, and
  `openSealed` refuses bytes whose sealed thread id is not the one they arrived on (`wrong-thread`).
  `prepareForCarrier` takes the recipient's published key field and the chain id, throws
  `NoSealingKeyError` for a recipient with no key and `UnboundSealingKeyError` for a key its wallet did
  not sign, and has no option that sends the payload unsealed. `isSealingKeyPair` checks that a private key is the one behind a public key.
- In `/handoff`, the sealed order on a carrier: `sealOrder`, `openSealedOrder`, `sealAnswer`,
  `parseSealedOrderMessage`, `serializeSealedOrderMessage`, `newThreadId`,
  `MAX_SEALED_ORDER_MESSAGE_BYTES`, `ReplyKeyRefusedError` and the types
  `SealedCommitmentPayloadMessage` and `OpenedOrder`. The message carries a random thread id; a
  receiver refuses one over the bound before it decodes it. A reply key is signed by its sender's
  wallet (`sealedReplyKeyTypedData`, `verifySealedReplyKey`, kind `SEALED_REPLY_KEY` of
  `HandoffMessage`), and the recipient answers only to one the order's other party signed for that
  order and that recipient. Also `isCanonicalPublicKey`, `SEALING_KEY_SCHEME` and the types
  `HandoffMessageKind` and `SealedReplyKeyFields`.
- In `/handoff`, the key agreement is X-Wing (X25519 with ML-KEM-768), made to hold against a quantum
  computer, for sealed messages and for the two-message exchange. `generateOrderKeypair` makes such a
  key. `answerExchange` and `openExchange` replace `deriveSharedSecretAsSender` and
  `deriveSharedSecretAsReceiver`. Adds the dependency `@noble/post-quantum`; the lowest Node version is 20.19.
- At the package root, the member profile's sealing key: the field `handoffSealingKey`
  (`MemberSealingKey`), parsed strictly, and its reader `profileSealingKey`, which takes the key for a
  member and a chain only under that member wallet's signature. In `/handoff`, that signature:
  `signedSealingKey`, `sealingKeyTypedData`, `sealingKeyDomain`, `verifyPublishedSealingKey`,
  `UnboundSealingKeyError` and the types `SealingKeyFields`, `PublishedSealingKey`,
  `PublishedSealingKeyField` and `UnboundSealingKeyReason`. The wallet signs one `HandoffMessage` of
  kind `SEALING_KEY` over the key's hash, under a domain that names the chain and no contract. A
  profile, an endpoint or a reader that names another key cannot have an order sealed to it.
- In `/agent`, the offer sealed on every channel: `prepareOffer`, `answerOffer`,
  `answerRefusalText`, `MAX_OFFER_WIRE_BYTES` and the types `BuyerProfileRefusal`, `OfferSealing`, `OfferSendOptions`,
  `PreparedOffer`, `OfferResponderOptions`, `OfferAnswer`, `AnswerKey` and `ReplyKeyTypedData`.
  The buyer's answer comes sealed to a reply key its wallet signs, or, when its signer refuses that
  signature, to its own published sealing key. A responder refuses a message over the bound before
  it decodes it, and picks where its answer goes before its handler runs.
- In `/signer`, a key held on a Ledger device (`ledgerCustody`) and a policy checked against the
  deployment record (`checkPolicyCalls`, `policyCallsFromRecord`).
- In `/clauses`, the grain cap over geohash, H3, S2 and Open Location Code (`grainCapOf`,
  `capGeohashGrain`), the field-set rules (`fieldSetRuleErrors`) and `validateSignedContent`.
- At the root, the held values of a clause's `block.checkout.heldValues` hint, read from the
  contracts it names through the reader its standard registers: `readHeldValues`,
  `readHeldValuesOutcome`, `registerHeldValuesReader`, `specHeldValues` and `parseHeldValuesHint`
  (the one parser of an entry, which the frontend's spec parser calls), with the types
  `HeldValuesHint`, `HeldValuesHintParse`, `HeldValues`, `HeldValuesOutcome`, `HeldValuesReader`, `HeldValuesReadContext`
  and `HeldValuesContractRead`. The reader moved from the frontend, which now imports it.
- At the root, the token report: `readTokenReport` reads what an ERC-20 token's own contract can do
  to a bond, from that contract on the chain, with no list of tokens. It reads the EIP-1967
  implementation, admin and beacon storage keys and EIP-1822's (a non-zero one is a fact), a
  `paused()` view that answers a boolean (a fact), a fee on transfer by simulating the Core's
  `transferFrom` and `transfer` in `eth_simulateV1` for a named holder and amount (a fact), and
  blocklist functions found in the code or answering as views (a guess). A failed read, a node that
  does not serve `eth_simulateV1` and a report asked with no holder leave the property
  `not-determined`, with the reason. It does not read a rebase, and it never scores a token. With it:
  `codePushesSelector`, `BLOCKLIST_SIGNATURES`, `UPGRADE_STORAGE_KEYS` and the types `TokenReport`,
  `TokenFinding`, `TokenProperty`, `TokenReportProbe`, `TokenReportClient` and `UpgradeStorageName`.
  The policy signer's asset trace and the token report send the same `eth_simulateV1` request,
  built in one place.
- The buyer's checkout fields, derived from each fetched spec: `buyerFieldNames` (every content
  field named in no fills list, no catalog measure, no mark the checkout walk fills, and not a
  blinding field) and `fillBuyerFields`, which writes the buyer's values into every order of a
  process by the field each spec declares. A value is given by bare field name or addressed to one
  clause by its key. It throws `BuyerFieldsError` for a required buyer field with no value, a value
  for a field that is not the buyer's, a bare name that more than one clause of an order makes the
  buyer's unless each is addressed by key, and a clause whose spec was not fetched.
  `BuyerFieldValues` and `BuyerFieldSet` are its input types. The operator agent's guide calls it in place
  of a fill of its own.
- In `/agent`, a coordination channel over Bitchat's binary packet format: `BitchatChannel` and
  `serveBitchatOffers` carry an offer and its counter-signature through a transport the builder
  backs with a Bitchat client (`BitchatTransport`), with the address-to-peer map the builder
  supplies (`BitchatPeerDirectory`). The codec is exported: `encodeBitchatPacket`,
  `decodeBitchatPacket`, `fragmentBitchatPacket`, `BitchatReassembler`, `BitchatFrameError` and
  the constants `BITCHAT_FRAGMENT_TYPE`, `BITCHAT_ASSIGNED_TYPES`, `BITCHAT_MAX_FRAGMENTS` and
  `MAX_BITCHAT_OFFER_PACKET_BYTES`. The SDK adds no Bluetooth and no package dependency.

### Fixed

- **Site: one rule, one answer.** Two parts of the site could answer the same question differently.
  A registry read that failed is reported as a failed read and no longer as "not registered". The
  signer and the publisher load clause specs the same way. The buyer's own side is settled first
  wherever one account is both parties. A link to a design whose short name two designs share says
  so and does not open the first. A member's page shows every service its agent record names. A
  clause that combines a catalog measure in a way this version does not know keeps its other hints.
- **SDK: `PROOF_GATEWAY_ABI`**, the one getter read from SP1's verifier gateway, and the types
  `AttestationArgs` and `DraftHandlerOpts` (`/agent`) are exported. The bonds' "twice" is written once,
  in `calculateBonds`. No behavior changes.
- **SDK: reading a deployed contract's code.** `maskImmutables`, `splitMetadata` and
  `DEPLOYMENT_LINKS`, with `CodeRange` and `MetadataSplit`, are exported. The scripts and the website
  each had their own copy, with the same answers. No behavior changes.
- **SDK: `isKnownCombine`** is exported, and `clause-spec.schema.json` takes any non-empty `combine`,
  as the parser does.
- **An agreement's fingerprint no longer depends on the machine's language.** `sortLeaves` ordered a
  tree's leaves by the language of the process. Danish and Norwegian sort "aa" last, so on such a
  machine `computeCheckoutHash`, `agreementHashOf` and `processDesignHashOf` could give a root that
  the same agreement has nowhere else. The order is now by value. Roots computed under English
  settings do not change.
- **The relay's door adds a wallet's two bonds.** Where one wallet is the buyer and the seller, the
  relay accepted the order and dropped it at the batch, because only the batch added the bonds.
- **The relay reads `SP1_PROVER` at startup** and refuses any name but `mock`, `cpu` and `network`. It
  took `CPU` or `cuda` and stopped at its first batch: this relay is built without the GPU prover,
  which its documents offered.
- **A usage claim is never kept on an endpoint that cannot be read**, as for any other failed read.
- **The deployment check reads events in chunks** through the SDK's reader, and reads a member profile
  at an `https://` address as any other reader does.
- **The seeding scripts print no RPC key when they fail**, take the registration plan `EXPECTED`
  names, and take only a loopback host for a local node.
- **`A2aChannel` guards the endpoint as `HttpChannel` does.** The endpoint is the seller's to name. The
  A2A channel followed a redirect from it and had no `lookupHost`; both channels now post through
  `postToEndpoint`, which refuses a redirect and, given a lookup, an internal address.
- **An order of a resolved process is never stated as open.** Where `ProcessResolved` was read and the
  order's own event was not, `projectFinancialStatements` counted its bonds as held. `Topology` now
  marks each order of a resolved process (`Order.processResolved`).
- **`agreementFromClauses` drops no value.** An override for a clause the bag does not hold now adds
  that clause, as `mergeOverrides` does; it was lost with no error.
- **Events of one block keep their order.** Attestations of the two paths, and orders, are sorted by
  block and log index; only the block was compared.
- **Smaller ones.** `toSequencerSig` refuses text that is not hex. A short `0x0` no longer passes
  `assertOrderFitsResolveCap` as a new process. `DiscoveryGraph` finds a process design whatever the
  letter case of its key. A written process design's process-wide clauses are held to the rule of a
  drawn one. The signer's daemon refuses an empty quantity in typed data, which it read as zero.
- **Removed:** `MAX_OFFER_RESPONSE_BYTES`. An offer's answer has one ceiling, `MAX_OFFER_WIRE_BYTES`.

### Changed

- **A published sealing key is signed by its wallet.** The members' Agents page asks the wallet for
  one signature when it publishes a sealing key, over the key, the chain id and the wallet's
  address; it moves no tokens. Every send site of the frontend seals only to a key whose signature
  recovers to its recipient, and names a key that is not signed as such, with nothing sent. A
  profile that names an unsigned key is told on the Agents page as not published to anyone. An
  answer to an order that came unsealed travels on a random thread id, never the order hash.

- **The policy signer refuses when its trace fails.** The daemon sends its own `eth_simulateV1`
  request: the wallet's balance of the policy's token before and after the transaction. Only a node
  that does not serve the method leaves the `eth_call` as the bound; any other failure of the trace
  refuses the signature (`traceError`, `evaluateSimulation`). Before, every failure of the trace was
  read as a node without the method, and the transaction was signed with no traced amount.

- **The sign gate refuses a private field named in a fill list.** `validateCommitmentAgreement`
  refuses a clause whose spec names a private field in `block.design.fills`,
  `block.checkout.catalogueFills` or `block.checkout.profileFills`, since the process design, the
  catalog and the member profile pin those values in plain text; the issue names the clause, the
  field and the list. The blinding field keeps its own rule over those three lists and
  `catalogueMeasures` and `derives`.
- **The SDK reads the swap's composition from the chain, and prices a swap from the pool.**
  `readSwapCoordinatorContracts(client, coordinator)` reads Permit2 and the router from the
  swap-and-commit coordinator. A new entry point, `@figaro-protocol/sdk/uniswap-v3`, holds
  `quoteExactOutputFromPools`, which computes the amount in for an exact amount out from the
  pools the router's factory names, every read at one block and under a read cap, and gives no
  answer where there is no pool, no price, too little liquidity, or a failed read; its arithmetic is
  a port of Uniswap's MIT `v3-sdk`. Breaking: `SWAP_ROUTER_02_ABI` and `UNISWAP_V3_FEE_TIERS`
  move from the root to that entry point, and `QUOTER_V2_ABI` is removed.
- **One list of keys, one deployment: clauses, agreements and process designs are entries found by
  their kind and their key.** `ClauseRegistry`, `AgreementRegistry` and `ProcessRegistry` are gone;
  `KeyRegistry.register(kind, key, contentURI)`, `withdrawDeposit(kind, key)` and
  `bindings(kind, key)` take their place, and `Registered` and `DepositWithdrawn` carry the kind as
  an indexed topic. The kind is an open namespace (zero refused, `ZeroKind`); the SDK exports
  `CLAUSE_KIND`, `AGREEMENT_KIND` and `PROCESS_DESIGN_KIND` and `KEY_REGISTRY_ABI`, and the
  deployment record names one `keyRegistry`. The designer rewards read the process design kind only.
- **The designer rewards count sellers and release a fixed fraction of what is left.** A process
  design gets one count for each seller of each closed process that names it
  (`UsageCounter.tallyOf`, `totalTallyIn`; `UsageRecorded` carries the tally); the score, the cube
  root, the distinct-seller count and the minimum-support floor are gone. Each half-year with
  counted use releases `(reserve − released) / divisor` of the designers' reserve (`RpgfMinter`
  constructed with `reserve` and `divisor`, 600M and 32 in the reference deploy); a half-year with
  none releases nothing. The budget table, the carry, the ceiling and the maximum release are
  gone. In the SDK, `icbrt`, `usageScore`, `allocateRpgfPeriod`, `nextRpgfCeiling`,
  `RPGF_SCORE_SCALE`, `RPGF_MIN_SELLERS` and `UsageAccrual` are deleted; `releaseRpgfPeriod` and
  `RPGF_RELEASE_DIVISOR` are added; `computeUsageAccruals` takes the records alone, and
  `finalizeRpgfPeriods`, `computeRpgfAllocations` and `fetchPeriodFinalizations` speak in tallies
  and the sum released.
- **The batch path emits `OrderCommitted`, then `OrderSeller`, for each commit, as `FigaroCore.commit`
  does.** A reader that depends on the two events' log order within one commit reads both paths
  alike.
- **Clause `figaro-emissions`: stage 1's `evidenceUri` carries the `evidence-capture` format the
  other specs give the same field; the clause is re-keyed.** The format is in `stages`, the signed
  half of the spec, so the key in `test/fixtures/clause-keys.json` moves with the bytes, and so do
  the hashes of the agreements and assemblies that compose it. The Sepolia registration is still
  to come.
- **SDK: the member type is named for its event, and two unused exports are deleted.**
  `MemberWithdrawnEvent` is `MemberWithdrawalRequestedEvent`, the `MembersRegistry` event it holds.
  `validateBonds` is deleted: no field a party signs carries a bond, and `calculateBonds` states
  the two bonds. `EMPTY_CONTENT` is deleted. `FLORIN_TOKEN_ABI` carries `MAX_SUPPLY`,
  `totalRegisteredCap`, `minters`, `registerMinter`, `mint` and `renounceDeployerMint`.
- **The clause key leaves `block` out; every clause is re-keyed.** `computeClauseKey(spec)` is
  `keccak256` of `clauseKeyPreimage(spec)`, the canonical bytes of the spec without its top-level
  `block`. It covers `clauseId`, `version`, `title`, `description`, `fields`, `stages` and every
  other top-level attribute. An edit to presentation alone keeps the clause, and so its count of
  use. `anchorClauseSpec` parses the fetched bytes, drops `block`, canonicalizes and hashes, so the
  byte form a spec is pinned in does not change its key; the pinned document carries `block`. A
  plaintext attestation's witness `spec_json` is `clauseKeyPreimage(spec)`; the proof program's
  Gate S hashes it as carried and its code is unchanged. `ClauseRegistry` is unchanged. All 27
  keys in `test/fixtures/clause-keys.json` move, and so do the hashes of every reference agreement
  and assembly and the vectors that carry them. The Sepolia registry holds keys of the earlier
  form until the redeploy.

- **Clause `figaro-credential`: the seller names the issuer of its own credential; the clause is
  re-keyed.** The agreement names no institution, so one agreement accommodates every issuer.
  `credentialRegisterUri` (the issuing institution's register, a URI template with `{id}`) and
  `credentialTitle` move from `block.design.fills` to `block.checkout.profileFills`, beside
  `credentialId`: the seller declares all three on its profile and the checkout folds them onto
  the leaf; the designer fills none. The NYC TLC register in the spec's description is an example,
  never a default. The key in `test/fixtures/clause-keys.json` moves with the bytes, and so do the
  hashes of the `aerial-survey-flight` and `aerial-survey-flight-open-data` agreements and of the
  `aerial-survey` and `aerial-survey-open-data` reference assemblies; the Sepolia registrations
  are still to come. An agreement registered under the old key keeps that key and its old fills.

- **A clause spec declares the measures it reads from the catalog item; every clause is
  re-keyed.** `block.checkout.catalogueMeasures` maps a content field to the catalog-item field it
  is read from and how the order's lines combine it (`"sum"`, or `"single-unit"` for a one-unit
  order). The SDK's `fillCatalogueMeasures` reads the names from the spec and replaces
  `fillCargoClause`, which named the cargo fields in code; `missingCatalogueMeasures` names a
  required measure the items do not supply, and the checkout refuses that order before it is
  signed. `AssemblyCheckoutLineItem` carries the item as `catalogItem` in place of its five
  measure fields. `figaro-cargo` declares its mass and volume as sums and its packaged dimensions
  as single-unit measures, and drops its default of 1 g and 1 ml, so a missing measure stays
  missing. Every other shipped spec writes `"catalogueMeasures": {}`, since the corpus expresses
  every attribute. So all 27 keys in `test/fixtures/clause-keys.json` move with the bytes, and
  so do the hashes of every reference agreement and assembly and the frozen vectors that carry
  them; the Sepolia registrations are still to come. `fillDimweightClause` no longer bills a weight while
  the gross mass is missing.

- **Designer rewards: one tally, route-blind.** `UsageCounter` keeps one tally per (kind, key,
  period): a use counts the same whether its process resolved through `FigaroCore` or in a proved
  batch, so `c` counts a process once and `d` a seller once across both routes, and `scoreOf` reads
  that tally. `applyBatchAccrual` takes the batch's uses — `(kind, key, processId, seller)`, one per
  (kind, key, process) — and counts each through the direct path's counting, skipping a use that
  fails a per-use gate. `batchAccrualOf`, `BatchUsageRecorded` and `AccrualWentBackwards` are gone;
  both routes emit `UsageRecorded`. The guest keeps no usage state (the state root covers the three
  Core maps), the usage hash packs the uses, and the relay plans gas per use and pre-filters claims
  the counter has already counted. SDK: `fetchBatchUsageRecords` and `BatchUsageRecord` are removed,
  `computeUsageAccruals(records, minSellers?)` folds one stream, and a `ClauseOrAssemblyAccrual`
  carries `c`, `d` and `score` itself.
- **SDK: the sign gate refuses what it cannot read.** `validateCommitmentAgreement` (through
  `assertAgreementSignable`) refuses a clause whose spec is not loaded and a clause whose content is
  withheld (a `dataHash` alone), where both counted as carried; the frontend resolves every unloaded
  key through `ClauseRegistry` and its pinned spec before the gate runs, so a key no registry holds
  is never signed and a key the cache had not warmed is.
- **Rewards page: reads scale with use, not with the catalog.** `/rewards` learns which of the
  wallet's clauses, agreements and assemblies carried usage in which period from the counter's
  `UsageRecorded` stream and reads scores for those alone, where it read
  three views for every designed key in every period (thousands of calls for a prolific designer, and
  a page that never rendered).
- **The whole has one public owner.** The cryptoeconomic-system paper carries what `docs/VISION.md`
  held (the post-firm economy, where value goes, the moat priced by the utility token, denominations,
  one deployment, recourse), closes four gaps its coverage check found (the instrument of privacy and
  sale, the business system and the relay as actors, composition with the systems of the web, what
  lasts and what limits), and names the system: an ex-ante institution for exchange. `docs/VISION.md`
  and the builder manual's Vision page go; every reference points at the paper.
- **The designer-side membership gate.** `RpgfMinter` takes `MembersRegistry` after the counter and pays a
  designer only while it holds a live member stake: `claim` reverts `NotLiveMember` for a non-member
  before any key is read, and `claimable` quotes a non-member zero. It is the arrow `UsageCounter`
  already draws to the same registry for the seller of record, and the power the auditor handover
  already stated. Membership ends at the withdrawal request; a wallet that registers again is paid
  again. The deploy scripts pass the registry; the deployment check reads the link and states the
  Sepolia minter's divergence (it predates the getter) until the pair redeploy; the rewards page says
  what a claim needs; the SDK's minter ABI gains `members()` and the error.
- **Clause `figaro-property-transfer` is re-keyed.** Its stage text says the Core executes the committed
  payments unchanged and every bond stays locked until the buyer resolves (where it said "the committed
  schedule" and "stays deposited"); the netting field is "Netting transfers". The key in
  `test/fixtures/clause-keys.json` moves with the bytes; the Sepolia registration is still to come. The
  data-stream-subscription reference assembly's description says a committed term, not a schedule.
- **Devnet: one reward schedule everywhere.** The devnet's `UsageCounter` runs the nine annual
  periods of every public network; the rewards spec closes a period by advancing the chain's clock
  past it, and the devnet preflight refuses a chain whose accrual has closed (every period ended),
  which devup redeploys.

- **Relay: a trial costs one operation.** The kernel applies a batch's operations through
  `apply_operations` and its claims through `apply_claims`, neither computing a root; the relay's
  formation filter, its refilter after drops, its permanent-refusal split and its claim filter
  run each trial on a clone of the running mirror state through those two, where each trial
  rebuilt the state from a snapshot and hashed it twice. The public values are unchanged; the
  guest's verification key moves.
- **SDK: the sign gate refuses a clause the named design does not compose.** `validateCommitmentAgreement`
  (through `assertAgreementSignable`) refuses, by key, any clause outside the registered agreement's
  clauses and the assembly's folded terms, registered or not, with content or withheld, as it refuses
  a missing one; the frontend's review modal says a content-withheld leaf in words beside its
  fingerprint where it rendered an empty box.

- **SDK: `buildCommitmentSafe` builds a sub-order FigaroCore accepts.** Its
  `expectedCumulativeValue` is the process's current cumulative value plus the order's payment,
  which the Core checks at commit; it was the current value alone, which the Core refuses.

- **SDK: `fillDeployTimeCurrency(assembly, tokenAddress, specs)`.** A written reference assembly
  leaves its denomination pin unfilled (`assemblies/equipment-hire.json` composes
  `figaro-utility-token` as `{}`); the seeding fills the deployment's token into it before
  anchoring through this one function, read by the spec's shape (an assembly-scoped clause of the
  denomination article, its designer-filled `address-hex` field) and never by a clause or field
  name. The zero-address sentinel the file carried, and the two copies of the substitution in the
  seeder and the devnet helpers, are gone.

- **SDK: the registered agreement and the assembly as a merkle tree over agreement hashes.**
  A designer composes the clauses for ONE agreement into a `ComposedAgreement`
  (`{ name?, summary?, description?, clauses }`, the topology clause composed as `{}`), keyed by
  `agreementHashOf(doc)` = `canonicalContentHash({ clauses })` and registered in its own family,
  `AgreementRegistry` (`AGREEMENT_REGISTRY_ABI`, `parseAgreementRegistryLogs`,
  `RegisteredAgreement`, `DiscoveryGraph.getAgreements()`, `FigaroAddresses.agreementRegistry`,
  `deriveAgreementWithdrawGate`). An assembly is ordered `TemplateSlot`s
  (`{ id, agreementHash, clauses }`, the slot's own fills carrying the topology parents) and its
  `compositionHash` is the merkle root over the slot leaves and the assembly-terms leaf
  (`ASSEMBLY_TERMS_LEAF_KEY`, `slotSectionBytes`, `templateLeaves`, `buildSlotInclusionProof`);
  `TemplateAgreement` is gone. A template is consumed hydrated (`HydratedAssembly`,
  `hydrateAssembly`, `anchorComposedAgreement`, `slotClauses`): `planTemplateOrders`,
  `reconstructOrdersFromTemplate`, `BoundAssemblyPlanInput.hydratedAssembly` and the agent's
  offer, chain and quote builders take one. `buildAssemblyTemplate` returns
  `{ template, agreements }` (the newly agreements to register) and takes
  `registeredByOrderId` to bind a registered agreement as is; `slotsFromAuthoredAgreements`
  derives both from an authored document at seed time. The provenance leaf's bytes carry both keys
  (`AgreementProvenance`, `provenanceSectionBytes(agreementHash, compositionHash)`,
  `decodeProvenanceContent`). Designer rewards gain the agreement kind
  (`USAGE_KIND_AGREEMENT = 2`); `buildUsageClaims(order, agreement, context, template?)` emits the
  clause, agreement and assembly claims, the assembly claim with its membership proof;
  `recordProcessUsage` sends `recordAgreementUsage` and the six-argument `recordAssemblyUsage`;
  `UsageClaimContext` carries both reserved keys, which are refused as an agreement hash
  everywhere (`assertNotReservedKey`).
- **SDK: a clause is its spec — the clause key is `keccak256` of the spec's pinned
  canonical bytes.** `computeClauseKey(spec)` replaces the name-and-version derivation; a
  clause entry is `{ clause: <clauseKey>, data }` with no `version`; `SpecSource.get(clauseKey)`
  and `ProjectionSpecView.clauseKey`; templates are keyed by clause key and the sparse
  `clauseVersions` / `assemblyClauseVersions` maps, `templateClauseVersion` and
  `templateClauseVersionMap` are gone; `RegisteredClause` is `{ clauseKey, contentURI,
  registeredBy, stakeWithdrawn }` from `ClauseRegistered(bytes32 indexed clauseKey, string
  contentURI, address indexed registeredBy)`; `anchorClauseSpec(bytes, clauseKey)` hashes the
  fetched bytes; `resolveAuthoredClauseKeys(doc, specs)` maps an authored document's clause
  names (`name@version`) to keys before it is published, never on a read path; member documents
  carry `clauseKey`. Designer rewards are keyed by (kind, key): `USAGE_KIND_CLAUSE`,
  `USAGE_KIND_ASSEMBLY`, `UsageKey`, `usageKeyId`, `RpgfAllocation.claims`, and the counter's
  and minter's ABIs carry the kind. A spec pinned in any other byte form has a different key.

- **SDK: an agreement names the assembly it instantiates through one reserved leaf
  of its merkle tree, never through a clause.** `Agreement.provenance` carries the
  composition hash; `PROVENANCE_LEAF_KEY` (`keccak256("figaro-agreement-provenance")`),
  `provenanceSectionBytes`, `computeProvenanceLeaf`, `agreementLeaves`,
  `buildProvenanceInclusionProof`, `provenanceContentRef`, `decodeProvenanceContent` and
  `provenanceLeafAttestation` are exported; the walk sets `provenance` on every realized
  order. `fillProvenanceSection` is gone, `fetchUsageClaimContext(client, usageCounter)`
  returns `{ provenanceLeaf }` and reads no exclusion set (the counter has none), and
  `buildUsageClaims` emits the assembly claim from `agreement.provenance`.
  `OverlayGraph.provenanceLeaf` marks the overlay of the buyer's provenance attestations,
  decoded against the format rather than a spec. The clause `figaro-assembly-provenance`
  no longer exists; the mandatory clauses are `figaro-commerce` and `figaro-topology`.

- **SDK: the truth-boundary glosses say what stands behind a declaration and an attestation.**
  `TRUTH_BOUNDARY_GLOSS["institution-declared"]` ends with what stands behind a
  declaration (both parties signed it into the agreement at commit; it stays in the
  public data and their resolution histories), and `["protocol-derived"]` with what
  stands behind an attestation (a buyer who finds a seller's attestation false before
  resolving can withhold resolution, at the price of its own bond, until it is put
  right; after resolution it stays in the public data and the signer's resolution
  history). `extractOverlays`' header points at the same gloss.
- **SDK 0.2.0 (breaking): the `Settlement*` export family is renamed to
  `Resolution*`** — `ResolutionGraph`, `ResolutionChain`, `ResolutionEntry`,
  `ResolutionBreakdown`, `ResolutionUniverse`, `calculateResolution`,
  `projectResolutionGraph` — finishing the settlement→resolution rename across
  every non-contract identifier. The deployed contracts' own names
  (`settleBatch`, `BatchSettled`, `settlements`) are unchanged. The formal
  model is now `formal/ResolutionUniverses.tla`; the analyst's route is
  `/queries/trade-story`; the paper moved to `/papers/verified-resolution-kernel`
  with a redirect stub at the old address.
- **SDK 0.2.0 (breaking): the policy signer counts a transaction's gas, reads
  every field, and keeps its files in one directory of its own.** Native risk
  is the `value` plus the most gas the transaction can cost (`gas ×` the
  highest price per gas it allows), so a policy with no `perActionNative` /
  `perPeriodNative` refuses every transaction that costs gas, and a granted
  ceiling must cover gas. A transaction must name the policy's `chainId` and
  carry a gas limit and a price per gas; a field the gate does not evaluate
  (a blob gas price, an authorization list) is refused. A Commitment where
  the wallet is buyer and seller counts both bonds. The socket, the audit log
  and the spend journal sit in one directory — `~/.figaro-signer/` unless
  `--dir` or a `--socket` path names another — as `signer.sock`,
  `audit.jsonl` and `window.jsonl`; `--audit` and `--journal` are gone. The
  daemon refuses a directory that group or others can write, and a journal
  entry that is not a time and two non-negative amounts refuses the start.
  A quantity the gate cannot read, a `null` field and a non-string `type`
  are refused. `socketSignerAccount` sends the transaction's own fields
  only. On macOS the sandbox launcher (`ecosystem-agents/runtime`) denies
  the agent every write in the signer's directory and every signal to an
  outside process, and refuses a signer directory that does not exist or
  sits inside, or contains, the workspace or a temp directory.
- **SDK 0.2.0: `fetchLogsChunked` refuses another contract's log.** Every
  SDK read of contract logs goes through it, and it asks the node for one
  address; a node that answers with a log from any other now throws, rather
  than handing the parsers an event they would decode by topic as this
  contract's.
- **SDK 0.2.0: the buyer's offer loops commit only the offer they sent.**
  `originateProcess` and `originateChain` committed whatever counter-signed
  commitment a seller's reply carried, so a seller could return an earlier
  commitment the buyer had signed and have the buyer bond its terms. Each
  reply is now checked with `verifyRaceReply` — the struct sent, counter-signed
  by the seller it went to — before any chain call, and a reply that fails
  throws. `verifyRaceReply` is exported from `/agent` as before.
- **SDK 0.2.0 (breaking): `SyncResult.newSellers` is renamed to `newMembers`.**
  The field counts member registrations and profile updates; a member may
  buy, sell, or both.
- **SDK 0.2.0 (breaking): the seller signing legs take `specs` as a required fourth parameter.**
  `counterSignOffer(wallet, offer, ctx, specs, accept, policy, design, readProfile)`,
  `counterSignDraft(wallet, draft, ctx, specs, accept, policy, design, readProfile)` and
  `quoteDraft(wallet, draft, ctx, specs, quote, policy, design, readProfile)`: a call that omits
  `specs` is a compile error, and an untyped caller that passes none is refused at run time.
  The mountable handlers take `specs` in their opts, unchanged.
- **SDK 0.2.0 (breaking): a seller attests only about a clause of its own order.**
  `attestAsSeller` takes the attested order's commitment alone —
  `(walletClient, coordinator, target, clauseId, stage, clauseDataHash, proof, contentRef)`,
  the caller `target.seller` — as `AttestationCoordinator.attestAsSeller` does;
  `ActionExecutionInputs.attestation.role`, `SequencerClient.submitAttestAsSeller`'s
  `role` and the `AttestAsSeller` operation's `role` are gone, and
  `ATTESTATION_COORDINATOR_ABI` no longer names `ProcessMismatch`.
- **SDK 0.2.0: `recordProcessUsage` plans its legs before it sends any.** It
  reads the counter's excluded set off the deployment and never sends a record
  the counter is certain to refuse; a key two orders carry is sent once.
  `UsageRecordingReport` gains `excluded`, the keys left out, and `attempted`
  counts the clause legs actually sent.
- **SDK 0.2.0 (breaking): a seller counter-signs a deadline only up to a cap from chain time.**
  `OfferPolicy.maxDeadlineSeconds` is the latest deadline the seller counter-signs, in seconds
  past the chain's `block.timestamp` (omitted, `DEFAULT_MAX_DEADLINE_SECONDS`, two hours), and
  `checkDeadlineCap` applies it at every counter-sign seam. The seams read the chain's now as
  `ctx.chainNow` (`SellerSignCtx`), and a call without it declines every offer.
  `makeSellerRaceHandler` and `makeSellerQuoteHandler` now require `chainClient` (`ChainClock`,
  a viem `PublicClient` fits), read at each payload; `makeSellerOfferHandler` reads its
  `publicClient`.
- **SDK 0.2.0: `fetchLogsChunked` asks a sub-range again on pruned history or a rate limit.** A
  sub-range the node answers with code 4444 (publicnode's keyless Sepolia) is asked again, up to
  `PRUNED_HISTORY_ATTEMPTS` (24) times, and one answered with HTTP 429 or "Rate limit exceeded"
  up to `RATE_LIMIT_ATTEMPTS` (8) times after a doubling, jittered pause, with an optional
  `retryDelayMs`; every other error propagates. `logReadRetry` is that rule, exported, and the
  frontend's log reader applies it. Every bulk reader goes through it, so each gets the retry.
- **SDK 0.2.0: every sequencer response is read under a cap.** `SequencerClient` reads each
  body, a refusal's included, under `MAX_SEQUENCER_RESPONSE_BYTES` (1 MiB) and throws a
  `SequencerError` past it, so a sequencer's oversized body cannot exhaust the agent's memory.
- The analyst agent's tool `deal_story` is `trade_story`, matching its route
  `/queries/trade-story`.

### Added

- `scripts/check-deployment.mjs` checks that the chain holds every value a registered clause's
  `block.checkout.heldValues` hint names for it. It reads every clause the list of keys holds
  under the clause kind, fetches each spec through `IPFS_GATEWAY_URL`, and reads each hint
  through the SDK's reader. A spec it cannot fetch, a malformed entry or a failed read fails as
  not read. A value the chain lacks fails, unless the expectations file states it under
  `heldValuesAbsent` (`scripts/check-deployment-held-values.mjs`, with its test).
- `scripts/reclaim-stakes.mjs` lists what one wallet staked in the registries of a deployment
  record, reads each registry's shape from its code on the chain, and prints the withdrawals
  that return the stakes. It sends them only with `--send`, signed by a Ledger account or a key
  from the caller's environment; a members withdrawal is sent once its wait has passed.
- `/data/explore` — the graph-query surface over the public record: market shape
  per assembly, one attestation overlay per attestable clause family in use,
  value flow per denomination, and any wallet's public trading record; each
  layer prints its own truth boundary (`protocol-enforced` /
  `institution-declared` / `protocol-derived` / `composition-derived`).
- `figaro-analyst` — the fourth public ecosystem agent (operate, author,
  design, and now analyze): reads the public graphs through the SDK's
  `/derive` projections.
- `docs/AUDITOR_HANDOVER.md` — the external-audit handover in one place: the
  frozen-scope declaration and stamp, the freeze-verification commands, the
  post-stamp records, the Post-Audit Policy, accepted risks, and the
  validation-command gate.

### Changed

- `docs/RELEASE_READINESS.md` now carries the open release tasks only; the
  freeze/audit apparatus moved to `docs/AUDITOR_HANDOVER.md`, and closed work
  is deleted rather than recorded in place — git history is the record.
- A full documentation-drift audit (2026-08-27, fourteen read-only auditors)
  verified every documented surface against the tree; the ~60 verified
  findings were fixed, so the inventories, theory docs, READMEs, and site copy
  state current repo reality. Data fields no surface renders were deleted
  rather than documented.

### Verification

- The full formal suite re-ran 2026-08-27 covering the post-freeze amendments
  (the `registeredBy` rename and the swap coordinator's scope entry): Foundry
  299 passed / 0 failed, Halmos 32/32 proved, Certora 6/6 specs verified with
  `--wait_for_results all` — recorded as post-stamp record #3 in
  `docs/AUDITOR_HANDOVER.md`, with the run URLs recorded there too.

Summary of the protocol and its verification surface as of that run, 2026-08-27. The rewards, the
registries and the figures have changed since:

### Protocol

- `src/core/kernel/FigaroCore.sol` and `src/core/kernel/CommitmentTypes.sol`
  are frozen for external audit, alongside the full protocol/registry/coordinator/
  RPGF/florin surface — see `docs/AUDITOR_HANDOVER.md` § "Scope" for the exact frozen scope.
- The batch settlement path (`FigaroBatchVerifier` + the Rust `prover/` SP1
  witness prover/sequencer) is live and included in the frozen scope.
- The 600M RPGF distribution (`UsageCounter` + `RpgfMinter`) pays every clause
  and assembly uniformly, pro rata on real usage, gated by a two-sided live ETH
  stake — no per-clause weight, no per-wallet cap, no quadratic funding.

### Verification

- **Foundry**: full contract test suite across the Core, registries,
  coordinators, usage/RPGF, florin, and mocks (see `docs/TESTING.md` for the
  file-by-file inventory).
- **Halmos**: 32 symbolic properties across 4 harness files (7 FigaroCore + 7
  MembersRegistry + 6 UsageCounter + 12 ClauseRegistry/AssemblyRegistry).
- **Certora**: 6 specs / 37 rules (FigaroCore, AttestationCoordinator,
  TokenOpsVerification, FlorinToken, BatchVerifierTokenOps, RpgfMinter).
- **Echidna**: 2 harnesses / 15 properties (FigaroCore + FlorinToken).
- **TLA+**: 4 models / 48 invariants (FigaroCore 9, FlorinToken 8,
  WitnessSwapAndCommitCoordinator 10, ResolutionUniverses 21).
- **SDK (Vitest)** and **Frontend (Vitest + Playwright)**: component, unit,
  and end-to-end coverage — see `docs/TESTING.md` for the full harness
  inventory.

### SDK

- `@figaro-protocol/sdk` at `0.1.2`, pre-1.0: six subpath exports — root (protocol
  primitives + the RPGF distribution mirror), `/agent` (agent coordination),
  `/derive` (event derivation), `/clauses` (the clause spec
  source-of-truth), `/handoff` (the runtime handoff wire protocol), and
  `/signer` (the policy signer daemon + socket-backed account).

### Infrastructure

- Ten GitHub Actions workflows: `foundry-ci`, `sdk-ci`, `frontend-ci`,
  `devnet-e2e-ci`, `prover-ci`, `guards-ci` (the whole-tree guard battery),
  `estate-snapshot` (weekly perishable-observability capture),
  `on-demand-docker` (dispatch-only container proofs),
  `sdk-release`, and `sequencer-release` (publishes the prebuilt
  `figaro-sequencer` relay binary on tag push).

## [v0.2.0] - 2026-10-06

`figaro-sequencer` v0.2.0, the relay binary built from the tag's commit with SP1 v6.8.1.

### Added

- The relay keeps the state behind the verifier's root and builds on no other, and it publishes
  that state so another relay can start on it. A relay saves a served state to a new file and checks
  it against the verifier's root before it replaces a state file.
- A batch is bounded, timed by the chain and funded per wallet; a copied attestation cannot sink it.
  A batch refused by a revocation made while it was in flight is built again without the revoker.
- The relay can take its proofs from the Succinct Prover Network (`SP1_PROVER=network`), and the
  proof form is chosen with `SP1_PROOF_MODE`.
- The relay checks the guest's fingerprint at start-up and records it, and the SP1 release is read
  from the lock everywhere.

### Changed

- **Breaking:** the relay's key is required, and its door is bounded: a commit's bonds are checked
  twice, and a re-queue is capped.
- **Breaking:** the guest commits the ABI words the chain hashes, so a batch no longer fails as
  `ProofInvalid` for a mismatch of encodings. The guest reads a JSON number exactly, whatever its
  written form.
- SP1 moves from 6.4.0 to 6.8.1, and `alloy` to 1.x across the workspace.
- A published batch names its transaction `resolution_tx`.
- A revert that is deterministic is dead-lettered with a log line, never proved again.

### Release

- `cargo audit` and a build provenance attestation run in the release workflow.

## [sdk-0.1.2] - 2026-09-08

`@figaro-protocol/sdk@0.1.2` — the tree as it stands at this tag.

### Added

- `equilibrium` — the one module holding the asymmetric-bonding figures the
  paper states and the theory doc binds to the Core's transfers; listed in the README's
  export table.
- `/signer`: a local-run signer policy derived from that run's deployment
  record, with its ceilings read from the environment.

### Changed

- The Core's act is resolution: the prose, comments, and error text say
  resolution where they said settlement; identifiers and cited systems' words
  are unchanged.
- Bond and stake mean what the lexicon says (a bond is locked at commit; a stake
  is a registry deposit); the Layer-A name is retired — the clause validator
  is the `/clauses` export's own.
- The catalogue folds only its declared fields, and the explorer's projections
  see withdrawn assemblies.

## [sdk-0.1.1] - 2026-08-25

`@figaro-protocol/sdk@0.1.1` — supersedes the stale `0.1.0` tarball, whose ABI
surface had drifted behind the repository.

### Fixed

- `CLAUSE_REGISTRY_ABI` now includes `contentHashOf(bytes32) view returns (bytes32)` —
  the function the README's own anchoring recipe calls; absent from the `0.1.0` ABI.
- The AttestationCoordinator ABI names the four remaining reachable reverts
  (`NotAuthorized`, `ProcessMismatch`, `UnknownOrder`, `OrderResolved`), so every
  coordinator revert decodes.
- `/agent`'s autonomous gateway checks each transaction receipt's `status`: a leg
  that reverts on-chain after gas estimation now throws instead of counting as
  recorded.

### Changed

- **Breaking:** `UNIVERSAL_ROUTER_ABI` is deleted — it described a contract the
  protocol never composes. Encode swap legs against the new `SWAP_ROUTER_02_ABI`
  (+ `QUOTER_V2_ABI` for read-side quoting), the venue
  `WitnessSwapAndCommitCoordinator` actually routes through; a golden-vector test
  pins the encodings.
- README: worked `exactOutputSingle` calldata in the swap recipe, expanded
  integration walkthrough and recipes.

## [v0.1.0] - 2026-08-13

`figaro-sequencer` v0.1.0, the first tagged build of the relay. The release ships for Linux on
x86_64 only: the first run showed that the guest ELF is not reproducible across hosts.

### The order and process events are declared once

`FigaroCore` and `FigaroBatchVerifier` each declared the same four events: `OrderCommitted`,
`OrderSeller`, `OrderResolved` and `ProcessResolved`. They are declared once now, in
`src/core/kernel/OrderEvents.sol`, an abstract contract with no state and no function that both
inherit. Each contract's ABI, event topics, storage layout and behaviour are the same. The source of
both changed, so a deployed copy's source no longer matches it. The documents that cite either
contract by line follow the lines' new numbers.

[Unreleased]: https://github.com/figaro-protocol/Figaro
[sdk-0.1.1]: https://github.com/figaro-protocol/Figaro/releases/tag/sdk-v0.1.1
[v0.2.0]: https://github.com/figaro-protocol/Figaro/releases/tag/v0.2.0
[v0.1.0]: https://github.com/figaro-protocol/Figaro/releases/tag/v0.1.0
