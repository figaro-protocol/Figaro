# Ship readiness

This document says what is left before Figaro ships. It has the order of the
work, the conditions, the open tasks, and the checks to run on each chain. The
appendix scores the project against three published checklists.

Closed work is deleted in the change that closes it, and `git log` is the
history. A test's or a proof's last result is in `docs/VERIFICATION_MAP.md`
§ 14, and an accepted risk is in `docs/DESIGN_DECISIONS.md`.

## The words used here

| Word | Meaning here |
|---|---|
| **Ship** | Put the product in users' hands. For Figaro: the contracts on Ethereum mainnet, where tokens have value, and the site open to everyone. Nothing has shipped. |
| **Go public** | Open the site to strangers and search engines. They can then trade on Sepolia, the test network. |
| **Deploy** | Put contracts on a chain. A deployed contract cannot be changed. |
| **Release** | A named version of something people install or run: the SDK, the relay, or a build of the site. |
| **Release candidate** | One commit believed to be final. Every test and proof runs on it. A failure is fixed, and the fix makes a new candidate. Other documents call its commit the *release commit*. |
| **Re-key** | Build the proof program again, which gives a new key. A batch verifier accepts one key for good, so a new key needs a new verifier. |

## The order of the work

1. **Wait for Ethereum's quantum-safe accounts.** Figaro ships only after they
   are available on Ethereum mainnet. The Ethereum Foundation favors the first
   quarter of 2027
   (https://blog.ethereum.org/en/2026/12/08/pqai-2). When the upgrade's rules are
   final, read them against every part that asks a wallet's code (EIP-7702,
   ERC-1271).
2. **Settle the open decisions** below. Each can change a contract.
3. **Finish the code** (Task 15): no duplicates, one name for each thing, the
   test gaps closed, and the proof program built on the SP1 release that is
   current then, which is the re-key.
4. **Finish the papers, the site and the app** (Tasks 16 and 17). This can run
   beside steps 1 to 3, except for a text that describes a decision still open.
5. **Name a release candidate.** Rent the prover box, build the key on it, and
   run every test and proof at that commit. A second reader reads each layer.
   Score the appendix again. A fault found here starts the step over. There is no
   candidate now: the contracts have changed since `78b87a85d`, the last commit
   the full set of tests and proofs ran on.
6. **Prepare the deployment** (Task 18): the wallets, the accounts, the images,
   the registration plan read by the maintainer, and a rehearsal on a copy of the
   chain.
7. **Deploy to Sepolia**, then check it: the deployment check, a run of every
   process design, a real batch with a real proof, the gas measured again, one
   trade in a real wallet. Then publish the SDK and upload the site, which cannot
   read the old deployment.
8. **Go public**, once the seven conditions below hold.
9. **Ship**: deploy to mainnet. It is the same deployment, with the same
   registrations and the same checks, on a chain whose tokens have value.
10. **After shipping:** the next network (Task 7).

Every task below but Task 7 is done before step 8, and none waits for mainnet. The same
code runs on every chain, and a fault found after a deployment cannot be fixed
there. Only what exists at the deployment itself is left to it: a wallet's
address, the key, and the gas prices on that chain. Test members and test data
go on a local chain or a test network, never on mainnet.

**Where it deploys.** Ethereum mainnet first. The network after it is not chosen
(Task 7). A rewrite in Cairo for Starknet is later work.

## Open decisions

Both change a contract that cannot be changed once deployed.

1. **How does the Core accept Ethereum's new signatures?** `FigaroCore.commit`
   accepts ECDSA signatures only (`docs/DESIGN_DECISIONS.md` § 4). A wallet that
   signs only the new way could not sign an order. The answer depends on the
   form Ethereum ships.
2. **What protects the tokens in a batch verifier if its cryptography breaks?**
   Today a forged proof alone could move them (`docs/DESIGN_DECISIONS.md` § 51).
   One possibility to work out: the contract also checks the parties' own
   signatures. Its cost in gas, and what a forger could still take, are not
   known yet.

## Conditions for going public

Each names who verifies it. An agent is given only what a command can check.
Where a condition rests on tests, they run on every pull request that touches
the code they cover, and `main` accepts none that fails them.

1. **The design holds together.** Each rule below has a test that fails when it
   is broken.
   - [agent] No clause is written into an agreement its designer did not compose:
     `frontend/tests/lib/designerComposesEveryClause.test.ts`,
     `frontend/tests/components/AgreementDrawerOffersEveryClause.test.tsx`,
     `sdk/tests/projection.test.ts`,
     `frontend/tests/e2e/designer-agreement-drawer.devnet.spec.ts`.
   - [agent] The buyer chooses the dispute forum at checkout, and the field is
     required once the clause is composed:
     `frontend/tests/lib/checkoutBuyerFieldComplement.test.ts`,
     `frontend/tests/e2e/local-commerce.devnet.spec.ts`.
   - [agent] A designer's choice of token overrides the buyer's:
     `frontend/tests/components/PinnedTokenNote.test.tsx`,
     `frontend/tests/e2e/assembly-chain.devnet.spec.ts`.
   - [agent] The orders an order follows are a leaf of the agreement format, and no
     clause carries them: `sdk/tests/topologyLeaf.test.ts`,
     `sdk/tests/projection.test.ts`.
   - [agent] A seller attests only about a clause of its own order:
     `test/core/attestation/AttestationCoordinatorTest.t.sol`.
2. **The site tells it correctly.** [maintainer] has read and corrected the home
   page, the three landing pages and every page they lead to.
3. **The papers stand.** [maintainer] accepts each paper as ready for outside
   review, and each one under outside review has had its revisions.
4. **Sepolia works from end to end.**
   - [maintainer] The contracts are redeployed and everything is registered, with
     the hardware wallet. `node scripts/check-deployment.mjs` exits 0 against
     `deployments/11155111.json`.
   - [agent] Every reference process design runs on Sepolia, and the transactions
     are recorded in `docs/VERIFICATION_MAP.md` § 14.
   - [maintainer] One trade is resolved through the site with a real wallet, and its
     transaction is recorded there too.

   The batch verifier is part of this deployment. The stack does not go public on
   the direct path alone, since a batch path added afterwards would earn no
   designer reward (`docs/DESIGN_DECISIONS.md` § 51).

   The site goes up only against a deployment whose agreements and process designs
   are registered in the present format, with no agreement composing the old
   clause `figaro-topology`. The SDK refuses a process design registered in the
   old format (`anchorProcessDesign`, `sdk/src/anchored.ts`). The commerce clause
   keeps the word it was first registered under, since a key can be registered
   once and its document cannot be updated.
5. **The site is opened** (Task 12).
   - [maintainer] The pinning key an earlier test build shipped is revoked, read at
     the pinning service.
   - [agent] No token the build ships carries a personal detail:
     `node scripts/check-export-no-personal-info.mjs` exits 0. A pinning service
     writes its account owner's e-mail address into every key it issues.
   - [agent] The site's block on search engines is lifted: `npm run estate:crawl`
     exits 0 over the build, and the sitemap lists every public page.
   - [agent] The live host sends the security headers of `frontend/public/_headers`
     and redirects plain HTTP to HTTPS.
6. **The project is hardened.**
   - [agent] GitHub's secret scanning, push protection, Dependabot alerts and the
     protection of `main` are on. All were on 2026-12-19, with 17 checks required.
   - [agent] `node scripts/audit-frontend.mjs` reports no high advisory in what the
     site ships.
   - [agent] The site is built from a clean checkout of a commit on `main`.
   - [agent] The accessibility test passes against WCAG AA:
     `frontend/tests/e2e/accessibility.stranger.spec.ts`.
   - [maintainer] The SDK's next major version is published with the redeployment,
     so what a builder installs matches the contracts. The published 0.2.0 does not:
     it has no `KEY_REGISTRY_ABI`.
7. **Every security matter is closed**: Tasks 2, 11 and 14, each by its own check.

## Open tasks

A task keeps its number, and other documents cite it. A missing number is a
closed task.

### Task 2: Pass the in-house security program over the audit scope

No audit firm is engaged. The project does its own security work at every layer,
with a bug bounty. The result so far is `docs/VERIFICATION_MAP.md` § 16, and what
it has left is § 16.10. A new handover (`docs/AUDITOR_HANDOVER.md`), with every
figure taken again, is written if an audit is engaged.

The task closes when each layer is named with its tools and evidence, when every
finding is fixed or accepted in `docs/DESIGN_DECISIONS.md`, and when the outcome
is stated in the documents and in the footer's one line, "Formally verified. Use
as-is."

Left to do:

- **On the release candidate:** Certora, Echidna, Halmos, the models and the
  mutation runs, all at its commit. A real proof from its key, resolved on a
  deployed verifier, has never run.
- **Mutation tests** of 18 SDK files, `attestation.ts` and the operation stream
  decoder are unfinished (GitHub issue #631).
- **Readings:** each layer is read by two readers at the candidate's commit, the
  data layer and the SDK included. § 16 of the map shows each finding closed, by a
  fix with its test or by an accepted risk.
- **Formal proof** covers none of four parts: the proof program beyond its Kani
  harnesses, the relay beyond its models, the SDK and the frontend. Each gets a
  proof, or its row says what holds in place of one.
- **The walkaway test:** show with a real proof that a trade closes when every
  service of the project is stopped (`.github/workflows/walkaway-dispatch.yml`,
  which has never run).
- **A pre-mortem,** once the rest is closed: suppose Figaro failed, and write down
  why. Each risk it names gets a task or a stated acceptance.
- **Tools not run yet:** Gambit over the Certora rules, `cargo-vet` over the Rust
  dependencies, and OpenZeppelin Monitor beside the daily scan.
- **SP1:** `prover/Cargo.lock` pins 6.8.1, which is past the fix of every advisory
  SP1 has published. Later releases exist, and moving to one is a re-key.
- **The bounty's place:** HackerOne's Community Edition lists an open-source
  project without charge and keeps five percent of a cash payout. Cantina's free
  tier is *unverified*. Contest platforms price by quote.

The scale for a finding's severity is Immunefi's, as `SECURITY.md` maps it.

### Task 14: Hardening

- Name, in the domain's DNS (a CAA record), the one certificate authority that may
  issue for it. It names none on 2026-12-19.
- A status page for the relay and the services it depends on.
- The bug bounty listed on a platform, and alerts raised by contract events beside
  the daily scan (`SECURITY.md` § Monitoring).
- The daily monitor of Sepolia fails until the redeployment (GitHub issue #445).
- Require two-factor authentication in the GitHub organization, and forbid moving
  or deleting release tags. Neither is on: appendix, OSPS-AC-01.01 and
  OSPS-BR-02.01. Signed commits are not required on `main` either.
- Keep a public copy of the source outside GitHub, so that it survives if GitHub
  removes it. [maintainer]

### Task 6: Content durability

- **Each party keeps its own content.** Each publishing wallet pins what it
  publishes, through its own IPFS node or a pinning service it chose at
  `/endpoints`. No build carries a pinning account, on any chain. With neither
  set, a publishing page says so and pins nothing (`readUserEndpoints`,
  `activePublishTarget` in `frontend/lib/shared/ipfsService.ts`).
- **Six years is the least time an agreement stays retrievable.** It covers the
  longest plausible dispute or tax audit: about five audit years and one
  declaration year. The period varies by jurisdiction, so each agreement carries
  a party's option to extend it.

Nothing yet shows content still retrievable after a stated time.

### Task 7: The next network, and the statements about where Figaro runs

- [maintainer] chooses the network that follows Ethereum. Polygon was intended, and
  Arbitrum is considered. Polygon's test network is Amoy; confirm that when the
  time comes, then set the chain id and node in the network configuration.
- After each deployment, the manual's contracts page and the SDK's addresses are
  filled from the deployment record, never typed by hand.
- Change the statements, across the documents, that Figaro runs on test networks
  only. [maintainer]

### Task 9: The DAO's treasury

Before the stack goes public, create the DAO's real treasury on each chain: a Safe
at `DAO_WALLET`, with real keys. Its address follows from the owners, the
threshold and the salt in the chain's expectations file
(`scripts/safe-treasury.mjs`, which the deploy wrapper runs). Then rehearse
signing with a split key (threshold ECDSA) on Sepolia. The local chain uses a
stand-in, `MockTreasuryMultisig`. The treasury's address is configuration, never
code. Who holds the treasury and how it spends is `docs/DAO.md`.

How it was rehearsed, which the DAO may change:

- **An operator account** acts for the DAO. It has its own key and carries
  EIP-7702 code the DAO controls, as any buyer can against a lost key
  (`docs/DESIGN_DECISIONS.md` § 4).
- **The code** is `EIP7702StatelessDeleGator` of MetaMask's Delegation Framework,
  v1.3.0, audited and at the same address on every network:
  `0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B`. Its `DelegationManager` is
  `0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3`.
- **The treasury's authority** over it is an ERC-7710 delegation with limits. The
  treasury cannot sign an order, since the Core accepts only ECDSA signatures. So
  it funds the operator for each purchase, and through the code it can resolve or
  recover from the operator's address. The operator's own key signs the orders.
- **The operator is the DAO in every registry and trade.** It holds the DAO's
  member profile, as buyer and as seller. The account and its delegation exist
  before that profile is registered (Task 13). The treasury's own address holds
  none.

`test/rewards/TreasuryProcurement.t.sol` runs the whole round on a local chain and
checks that the treasury spends exactly the payment.

### Task 11: What you sign is what you see — the site's delivery

Checking a signed agreement is done (`scripts/verify-signed-agreement.mjs` and the
signature verdicts on `/audit`). This is the other half, checking the site itself:

1. **Every public build has an address made from its content**, recorded in its
   release notes. A reader checks the site by loading it from that address. None is
   recorded yet.
2. **Anyone can rebuild the site and compare.** `docs/SITE_RELEASE_CHECK.md` gives
   the steps, and `.github/workflows/site-export.yml` builds each commit on two
   machines and compares every file. The site does not say "reproducible" in public
   until the uploaded build itself is shown to match. One earlier run differed and
   its cause was not found (GitHub issue #625); the runs since have matched.
3. **The page `/security` says only what is true today**: recompute the fingerprint
   on your own machine before you sign, and check the signatures against the chain
   afterward. It names no second site.

### Task 12: Open the site to search engines

[maintainer] orders it; nothing else does. `frontend/app/layout.tsx` and
`frontend/public/robots.txt` both keep search engines out, and both change that
day. `NEXT_PUBLIC_SITE_URL` must be set for that build, or every address in the
sitemap and the preview images is wrong. The site's build script sets it.

### Task 13: Who registers what at the start

The founder's wallet registers every reference clause, agreement and process
design, from its own balance (`deployments/<chainId>.expected.json`
§ registrations). Later, the DAO is the designer of record of what it registers
itself. Each member registers its own profile: the founder as a buyer, and the DAO
through its operator account (Task 9). The wallet that registers is the designer
of record. For a process design, that is the one the 600M reserve rewards. A
registration is first come and permanent.

Before anything is registered on a public chain:

1. Write the registration plan: each clause's key, with the name and version it
   came from, and the wallet that registers it. The maintainer reads it before the
   first transaction. No expectations file gives the treasury a clause, so every
   run uses the founder's hardware wallet. If a plan ever did, `SEED_CLAUSES` names
   exactly those clauses for `populate-clauses.mjs`.
2. Rehearse the plan on a copy of the target chain, with the real devices
   (`scripts/fork-rehearsal.sh`).
3. If the rule changes, change the comments in `src/rewards/`,
   `docs/DESIGNER_REWARDS.md` and `docs/DAO.md` with it.

### Task 15: Finish the code

- **Duplicates.** Read the whole repository for copies again, logic written twice
  included. Then have one checker read every language and refuse a pull request
  that adds a copy. Check: a planted copy in Rust, a script, a workflow and a test
  each fails.
- **One name.** *Assembly* is the old word for a process design. It still stands in
  about 400 files of the site, the SDK and the documents, and the page `/rpgf`
  carries a retired word in its address.
- **Test gaps:** a batch trade's count read on `/rewards`; the address and content
  panels offering no send on a batched order; the swap coordinator against the real
  Permit2 and router for the seller's side; a row for a failed, an empty and a
  running read on every page of the app.
- **A retired verifier.** Once a deployment record names one beside the live one,
  every reader reads both.
- **The credential clause** (`clauses/figaro-credential-proof.json`): finish the
  steps left, or record the decision not to.

### Task 16: Finish the papers

Each passage was found wrong, and is still there unless its line says otherwise.

- **A lost key** does not always lock the bonds: code installed beforehand can
  resolve. Three papers say it always does: `behavioral-game-theory`,
  `corridors-without-a-hegemon`, `verified-resolution-kernel`.
- **The old reward** is still described in `after-tradelens` ("breadth") and
  `transaction-scoped-institutions` ("measured use").
- **The fingerprint.** The Core carries one fingerprint, and building it as a merkle
  tree is this design's choice. `on-chain-evidence` and
  `self-authenticating-data-sales` tell the tree as the mechanism.
- **A failing seller's remedy** has two halves: it returns the payment, and it makes
  good what it holds. Check six papers for the second: `asymmetric-bonding`,
  `wallet-legal-subject`, `after-tradelens`, `self-authenticating-data-sales`,
  `wallet-without-polity`, `transaction-scoped-institutions`.
- **Single passages** against the code: `air-service-coordination` (the commerce
  clause holds only the line items), `the-graph-layer` (the chain does not check a
  design's token), `visibility-of-coordination` (a registry records and admits no
  one).
- **The European invoice norm:** two papers cite two editions, 2017 and 2026. Both
  cite one, or say why not.
- **Findings of two earlier reviews** have not been checked against today's text.
- **Papers to write** [maintainer]: contract law, the axis from centralized to
  decentralized, agency, the engineering of the proof, and the stake with the
  public listing. Going public does not wait for them unless the maintainer says so.

### Task 17: Finish the site and the app

- Read every page and the manual against the final code.
- Name the laws, regulations and standards Figaro was built to meet, and what meets
  each one.
- Say both parts of a trade's cost wherever one is named: gas, and the time the
  tokens stay locked.
- Tell what is verified on one page. Three tell it today.
- Keep `/tokenomics` to one subject: the florin's issue and its allocation.
- Make `/processes` readable for someone with no technical background, with a card
  for each registered process design, and test it with people.
- Give each reference process design an image. None has one.
- Connect a phone's wallet by QR code.
- Check every state of the app's pages with a wallet connected for accessibility,
  and have a person read the pages against what no tool can decide.
- Run a round with real people, from a written recipe.

### Task 18: Prepare the deployment

- [maintainer] Open new pinning accounts for the founder and the DAO. Nothing is
  pinned for a registration before that.
- [maintainer] Read the deployer's address from the hardware wallet, so that the
  expectations files can name it. Try the real device in a full rehearsal, and turn
  blind signing off after the last registration.
- [maintainer] Recover the test ETH still staked in the earlier Sepolia registries.
- **The mainnet plan** is not ready: the founder's and the DAO's member profiles
  accept only Sepolia's USDC, and the plan's token is empty. Check:
  `node scripts/seed/plan.mjs` finds nothing undecided on chain 1, and no Sepolia
  address.
- **Two runbooks,** one for the last tests and one for the key and the deployment,
  each run as written against a copy of the chain.
- **At the Sepolia deployment:** rewrite the published signer policy, which still
  allows the old contract's call; measure the gas of closing a process again, one
  order and many; stand up the treasury's shared wallet and have the monitor watch
  it; delete the rented prover box and revoke its token.

## Deployment verification, on every chain

Deploy-time checks to run against each public deployment before it is treated as
live, the same on every chain. The ones the chain can answer are stated ahead in
`deployments/<chainId>.expected.json` (Sepolia's `11155111`, Hoodi's `560048`, mainnet's `1`) and read by
`scripts/check-deployment.mjs` (run with `--artifacts` from a
`forge build --via-ir` at the release commit): it must report nothing that does not
hold before the deployment record is published. The registry stakes and the members' waiting
time are decided: `script/DeployBase.s.sol`, which the mainnet and Sepolia scripts share, deploys 0.05 ETH for each of the two
registries and 28 days (`_deployRegistries(0.05 ether, 0.05 ether, 28 days)`), the values Sepolia runs. An expectations file's remaining `null`s are values
that exist only at the deployment, such as the wallets' addresses and the key
built from the release guest. `jq '[paths(. == null)]' deployments/<chainId>.expected.json`
lists them. A wallet name the plan uses with no entry in `wallets` is not
listed there; the written plan (`scripts/seed/seed.sh plan`) prints it as a
wallet the expectations file does not name.
One revision ties the release together: `RELEASE_COMMIT`, the full sha every
bench ran at. `scripts/check-release-revision.mjs` refuses a missing sha, a
tree that is not clean, and a HEAD that differs from it in the code, the
guest, the proofs or the build. The prover box's key build
(`scripts/prover-box/build-guest.sh <sha>`), the fork rehearsal and both
deploy wrappers run it before anything else. The wrapper writes the sha into
the deployment record as `releaseCommit`, and `scripts/check-deployment.mjs`
fails when its own checkout differs from it. The check binds the result to
the code, the guest key and the gateway. The list below is the procedure around it:

- The Sepolia and mainnet wrappers read the chain id back from `RPC_URL` before every
  broadcast and refuse any other chain (Guard 3, `scripts/deploy-common.sh`); the devnet script (`scripts/deploy-local.sh`) deploys
  to whatever `RPC_URL` names, so pointed at a public chain it deploys its mock
  stack there.
- The values below are the Groth16 form's, whose curve `docs/DESIGN_DECISIONS.md` § 51 treats. `SP1_VERIFIER_GATEWAY` = Succinct's Groth16 gateway, on which the deploy wrapper looks up the routed verifier it binds as `SP1_VERIFIER` (the contract refuses a gateway):
  `0x397A5f7f3dBd538f23DE225B51f532c34448dA9B` with `SP1_PROOF_MODE=groth16` — the
  deploy wrappers' Guard 4 (`scripts/check-sp1-gateway-route.sh`) refuses to
  broadcast otherwise: the gateway must ROUTE the proof's form, not merely exist.
  And `SP1_PROGRAM_VKEY` recomputed from the CURRENT guest at deploy time, on
  the prover box's reproducible build (`scripts/prover-box/build-guest.sh`, or
  `sequencer --vkey` from a binary built there) — any guest rebuild supersedes
  the pinned vkey; never reuse an old value. Each deploy wrapper refuses unless
  `SP1_PROGRAM_VKEY`, the key the checkout's release relay prints and the key
  `deployments/<chainId>.expected.json` states are one value, so the built key
  is written into the expectations file before the deploy. The wrapper reads the pinned value
  back into the deployment record as `programVKey`, and the sequencer refuses
  to start against a verifier whose `programVKey()` is not its own guest's.
- The genesis state root is computed, not deploy-time-verified against the Rust
  value — treat one REAL batch resolving cleanly post-deploy as the genesis-root
  proof, not the deploy transaction succeeding.
- `FlorinToken.deployer` == the expected deployer EOA; `FlorinToken.deployerMintRenounced` == `true` after minter setup; `FlorinToken.totalSupply()` == the expected genesis allocation; every registered minter is an intended allocation contract.
- `AttestationCoordinator.core` == the deployed `FigaroCore` address.
- After genesis clause registration (`frontend/scripts/populate-clauses.mjs` — NOT
  run by the deploy script, and its signer falls back to the anvil test key when
  `REGISTRAR_PRIVATE_KEY` is unset): the list of keys' clause entries `registeredBy` for every
  reference clause key == the founder's wallet, as the registration plan names
  it; nothing else enforces it. After the reference process designs are registered,
  the list of keys' process design entries `registeredBy` for each == the founder's wallet, the
  designer of record the reserve rewards.
- `MembersRegistry.registrationDeposit` == 0.05 ETH and `.withdrawalCooldown` == 28 days; `KeyRegistry.registrationDeposit` == 0.05 ETH, the one stake for every kind (clause, agreement, process design) (NOT the devnet `0.001 ether` stakes and `0` wait, `_deployRegistries` `script/Deploy.s.sol:125`). Every one is immutable and cannot be corrected after deploy.
- `UsageCounter.members` == the deployed `MembersRegistry` (the live-stake gate reads it), `UsageCounter.processDesigns` == the deployed list of keys (`KeyRegistry`), `UsageCounter.genesis` == `RPGF_GENESIS`, `UsageCounter.periodLength` == half a year (182.5 days) and `UsageCounter.seasoning` == 90 days — these are immutable and cannot be corrected after deploy. `RpgfMinter.counter` / `.members` / `.processDesigns` point at the deployed instances; `.reserve` == 600M, equal to the florin's cap on the minter, and `.divisor` == 32. The counter's seasoning gate reads each seller's own `MembersRegistry.liveSince` (`_refusal`, `src/rewards/UsageCounter.sol`), never `UsageCounter.genesis`. So a members registry live before `RPGF_GENESIS` lets a stake older than the seasoning time count from period 0.
- Every token a process can be denominated in is non-rebasing and non-fee-on-transfer.
- **No test members on mainnet — ever.** A
  rehearsal repeats the procedure, never the test data: the member-registering smoke specs
  (`*.sepolia.spec.ts` — `live-order` drives the onboarding wizard and registers a
  "Smoke counter …" profile) are TESTNET-ONLY and are never pointed at mainnet.
  Mainnet verification is read-only checks plus real content by real wallets.
  Verify after any mainnet verification run: a MembersRegistry read shows no
  test-flavored member surfaced.
- Every value a registered clause's `block.checkout.heldValues` hint names for the target chain is held there. `scripts/check-deployment.mjs` holds it, with `IPFS_GATEWAY_URL` set: it reads every clause the list of keys holds under the clause kind, fetches each spec, and reads each hint through the SDK's reader (`readHeldValuesOutcome`, `sdk/src/heldValues.ts`). A spec it cannot fetch, a malformed hint or a failed read fails as not read. A value the chain lacks fails unless the expectations file states it under `heldValuesAbsent`. For `figaro-arbitration-kleros` that means each court it names exists by its policy name in the Kleros arbitrator's court list; the clause pins no court number, since Kleros numbers its courts per deployment (`docs/CLAUSES.md` § "Why the format has these limits"). `test/fixtures/kleros-courts.json` is re-read on that chain and `sdk/tests/clauses/klerosCourts.test.ts` passes before the deployment is treated as live. On Ethereum Sepolia only the General Court of the four exists, so the Sepolia expectations must state the other three under `heldValuesAbsent`.
- Agreement / assembly / profile content is pinned by each party (Task 6), never on a single node only, and is fetchable by CID across the 6-year (5 + 1) retrieval-availability floor.
- Test-helper flags unset in the deploy build: `NEXT_PUBLIC_ENABLE_TEST_HELPERS`, `NEXT_PUBLIC_USE_TEST_SIGNER`, `NEXT_PUBLIC_TEST_PRIVATE_KEY`, `NEXT_PUBLIC_DEV_ADDRESS` must all be unset (else `?e2e=mock` / the injected test signer inline into the bundle). This is enforced at build time: `frontend/next.config.mjs` ABORTS a `NODE_ENV=production` build with any of these set unless `FIGARO_ALLOW_TEST_HELPERS=1` (the escape only the Playwright e2e build sets). The site's build script unsets that escape before the build.
- `public/_headers` CSP/HSTS set is applied at the CDN: the live host sends both and redirects plain HTTP to HTTPS, read with `curl -sI`. The header CSP carries `'unsafe-inline'` for scripts (a static export cannot do per-request nonces), and every exported page narrows it with its own Content-Security-Policy `<meta>` listing the sha256 of each inline script it ships (`frontend/scripts/csp-inline-hashes.mjs`), so an injected inline script does not run. XSS safety also rests on React auto-escaping, held by an ESLint error on `dangerouslySetInnerHTML` outside `components/papers/Math.tsx` (`frontend/eslint.config.mjs`, run by `frontend-ci` on every push).
- `next` npm advisories are static-export-INAPPLICABLE (this deploy ships no Next server: `output:'export'`, no middleware/rewrites/RSC-server/Server-Actions). They are build-host hygiene, NOT runtime blockers — do not conflate with runtime-reachable advisories in browser-shipped dependencies (wagmi/viem tree). The frontend runs Next 16, which clears every `next` advisory the audit reported on 14.2; `frontend/.audit-ignore.json` sets none aside.
- Ecosystem-agent tier (`ecosystem-agents/`) ships ONLY behind the sandboxed signer
  runtime — **all four components must stand** (`ecosystem-agents/figaro-operator.md` § "Security requirements on the
  execution runtime" owns them): the policy signer (`@figaro-protocol/sdk/signer` —
  the key stays in its process, out-of-model gate, F1–F3), the operator pointed at the socket account,
  the data channel (`ecosystem-agents/runtime/` — framed, nonce-bounded fetches, F4 at
  the fetch boundary), and the sandbox wrapper (`run-sandboxed` — an OS sandbox whose only
  loopback is the egress proxy's port + policy-driven egress proxy + scrubbed
  environment, F5/F6; deny cases tested on macOS). Honest residuals, named where they live: the Linux container
  variant is EXERCISED in CI on demand (`on-demand-docker.yml` Job 2, "Linux sandbox
  variant", runs the container deny cases and the RPC relay) but never on the
  authoring host — CI-on-demand only; and `Bash` remains in
  the operator's grant *inside* the wrapper until the runtime grows typed tools. The
  gate CRITERION — no raw host shell + no ambient key + framed content — is met when
  the operator is launched through `run-sandboxed` with the signer outside; launched
  bare, the guarantee degrades to behavioral-only and the specs say so. (Separate gate
  from the frontend's, and named by the frontend+SDK security audit.)
- The IPFS gateway the app resolves `ipfs://` documents through MUST be a DIFFERENT origin than the app itself. An affixed consent/criteria document may be pinned as `text/html` (`ipfsService.ts` `ALLOWED_FILE_TYPES`); on click-through the gateway serves it and any script runs in the GATEWAY origin — harmless while that is a separate origin, an app compromise if the app is ever served same-origin as its gateway (named by the security audit). The site's build script sets a gateway on another host than the site's.
- Wallet-security screening: drive one real commit signature through MetaMask against the live deployment and confirm no Blockaid "deceptive request" flag on the EIP-712 request (legitimate contracts get false-flagged — a Kleros contract did); if flagged, file the MetaMask/Blockaid false-positive report and check again before shipping. (Surfaced once already: the universal Anvil default-deployer addresses tripped the list on devnet; devnet now deploys from a randomized throwaway key.)

---

## Appendix: scores against published checklists

**These scores are old, and are taken again on the release candidate.** The contracts were read at `65b5efca5` and have changed since: 0.8.39 compiles them now, and 38 files under `src/` and `script/` differ. Settings read again on 2026-12-19 say so in their row. What the scores leave open is in the last column of each row.

Three published checklists are adopted. EEA EthTrust Security Levels, version 3, at level [M], covers the contracts. The OpenSSF Open Source Project Security Baseline (OSPS Baseline), levels 1 to 3 with level 2 the target, covers the open-source release and its supply chain. SEAL Certifications, from the Security Alliance, covers the project's own keys, treasury, accounts, site, domain and relay host.

A row "holds" (EthTrust) or is "met" (OSPS) only beside a named check that ran, with its run id and its head commit, or with a command a reader can run. A row that rests on a reading of the code or of a document alone is "not proven". A row the build refuses is "N/A by design", with the file that shows the refusal. A requirement that has nothing to apply to, such as a rule on `selfdestruct` where none exists, is "N/A". A limit that a named section of `docs/DESIGN_DECISIONS.md` or a contract's NatSpec decides, and states with its cost, is an "accepted limit". "Open" (EthTrust) and "not met" or "partly met" (OSPS) name what is left, in the row's last column.

SEAL Certifications is scored as an internal self-assessment of the project's own keys, treasury, site and domain. It certifies nothing, and no page shows it.

### EthTrust Security Levels, version 3

**The standard.** EEA EthTrust Security Levels Specification, version 3, by the Enterprise Ethereum Alliance's EthTrust Security Levels Working Group: https://entethalliance.org/specs/ethtrust-sl/v3/, with its checklist at https://entethalliance.org/specs/ethtrust-sl/v3/checklist.html. Both are licensed under the Apache License, Version 2.0. Where the checklist and the specification differ, the specification governs. Each row was read against the text of the specification's § 5.

**The level adopted.** [M]. Every requirement at [S], [M] and [Q], and every Recommended Good Practice [GP], has a row: 22 at [S], 24 at [M], 24 at [Q] and 11 [GP], 81 in all. A requirement of an earlier version is scored only where version 3 names it as an Overriding Requirement. The set of called contracts is open by design: the Core calls any ERC-20 token. So [M] Protect External Calls is N/A by design, and [M] is reached through the [Q] override set for external calls: Verify External Calls, Document Contract Logic, Document System Architecture, Implement as Documented. That set also stands in for [S] Use Check-Effects-Interaction.

**Counts by status.** Holds 48. Not proven 10. Open 5. N/A by design 6. N/A 6. Accepted limit 6. Total 81.

**At [M] the code does not yet conform.** The row "Pass Security Level [S]" is Open: one [S] row is Open and one is Not proven. One other [M] row is Not proven, and one is an accepted limit.

**What was scored.** The in-scope list of `docs/AUDITOR_HANDOVER.md` § "Scope": every file under `src/` less `src/mocks/` and `src/echidna/`, plus `script/DeployBase.s.sol`. That is 13 contract files and one script, called "the scope" below. OpenZeppelin Contracts 5.5.0 is compiled into the same bytecode. The handover treats it as trusted and unreviewed (§ "Trusted, not reviewed"), and it carries its own `assembly {}` blocks and low-level calls. These rows do not score it, and a conformance claim must say whether its tested code includes it.

**The code read.** Commit `65b5efca5`. `src/`, `script/` and `foundry.toml` are identical at `90710ca72`, `6c02f5044`, `a438456ce` and `65b5efca5`. Run `git diff --stat 90710ca72 65b5efca5 -- src script foundry.toml` to see it: the command prints nothing.

#### The checks behind the rows

1. **Foundry CI run 47009764299**, head `90710ca72`, conclusion success (`gh run view 47009764299`). Its Forge Test job (`gh run view 47009764299 --job 143924287670 --log`) compiled with Solc 0.8.26, in the line `Compiling 135 files with Solc 0.8.26`, and ran `forge test --via-ir`: 38 suites, 479 tests passed, 0 failed, 0 skipped. Every test a row names passed in that job, and its log lists each one. Its Halmos job (`--job 143924287800`) proved 39 of 39 properties. Its Static Analysis job (`--job 143924288174`) ran Slither 0.11.3 with its 100 detectors over `src/` less mocks and harnesses: 55 results, and the 7 High and Medium ones equal the triaged set. The same job ran Semgrep `p/smart-contracts`, with 0 findings. The run also holds Forge Coverage and the fork tests. "The Forge Test job's log" in a row means the first command here.
2. **Solidity Mutation run 47121909414**, head `6c02f5044`, conclusion success (`gh run view 47121909414`): `mewt` over all twelve contracts that hold code.
3. **A pattern search** means `grep -rnE --exclude-dir=mocks --exclude-dir=echidna '<pattern>' src script/DeployBase.s.sol`, run at `65b5efca5`. "Finds nothing" means the command prints no line.
4. **The direction-control search** prints each line of the scope that holds a Unicode direction control character. It printed nothing:

   ```
   perl -CSD -ne 'print "$ARGV:$.\n" if /[\x{061C}\x{200E}\x{200F}\x{202A}-\x{202E}\x{2066}-\x{2069}]/; close ARGV if eof' $(find src -name '*.sol' -not -path '*/mocks/*' -not -path '*/echidna/*') script/DeployBase.s.sol
   ```

5. **The search for characters above ASCII outside comments** drops each `//` comment and each line of a block comment, then prints any line left with a character above ASCII. It printed nothing:

   ```
   perl -CSD -ne 's{//.*}{}; print "$ARGV:$.: $_" if !m{^\s*(\*|/\*)} && /[^\x00-\x7F]/; close ARGV if eof' $(find src -name '*.sol' -not -path '*/mocks/*' -not -path '*/echidna/*') script/DeployBase.s.sol
   ```

6. **The compiler's bug list** is https://github.com/ethereum/solidity/blob/develop/docs/bugs_by_version.json, with each bug's conditions in https://github.com/ethereum/solidity/blob/develop/docs/bugs.json. Read the bugs of 0.8.39, the compiler `foundry.toml` pins, with `curl -s https://raw.githubusercontent.com/ethereum/solidity/develop/docs/bugs_by_version.json | jq '."0.8.39".bugs'`.

**Checks not used.** The Certora, Echidna, Medusa and TLA+ results in `docs/VERIFICATION_MAP.md` § 14 stand at the release commit's sources, the contracts of this tree. No row rests on them. A row names them only as where a check would be rerun.

**The ten `assembly {}` blocks.** The pattern search for `assembly *(\(|\{)` finds each of them. The rows on assembly name them by number.

| # | Where | What it does |
|---|---|---|
| 1 | `_hashPositions` `src/core/verifier/FigaroBatchVerifier.sol:600` | `_hashPositions`: packs one net position into a memory buffer |
| 2 | `_hashAttestations` `src/core/verifier/FigaroBatchVerifier.sol:628` | `_hashAttestations`: packs one attestation into a memory buffer |
| 3 | `_hashUsage` `src/core/verifier/FigaroBatchVerifier.sol:671` | `_hashUsage`: writes the period, the provenance leaf and the use count |
| 4 | `_hashUsage` `src/core/verifier/FigaroBatchVerifier.sol:671` | `_hashUsage`: packs one use |
| 5 | `_hashUsage` `src/core/verifier/FigaroBatchVerifier.sol:671` | `_hashUsage`: trims the buffer's length to the packed span |
| 6 | `_askCode` `src/core/verifier/FigaroBatchVerifier.sol:987` | `_askCode`: the ERC-1271 `staticcall` to a wallet's code, reading one word |
| 7 | `_wordAt` `src/core/verifier/FigaroBatchVerifier.sol:1004` | `_wordAt`: one calldata word of the operation stream |
| 8 | `_byteAt` `src/core/verifier/FigaroBatchVerifier.sol:1010` | `_byteAt`: one calldata byte of the operation stream |
| 9 | `_countAt` `src/core/verifier/FigaroBatchVerifier.sol:1016` | `_countAt`: one big-endian 16-bit count of the operation stream |
| 10 | `recordUse` `src/rewards/UsageCounter.sol:361` | `recordUse`: re-raises a refusal's encoded error |

All ten blocks are marked `memory-safe`. A pattern search for `sstore`, `sload`, `\.slot` and `verbatim\(` finds nothing. None of the ten blocks uses a function type, `return` or `stop`; each block is a few lines, read at the place the table names.

#### 5.1 Security Level [S]

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| `req-1-eip155-chainid` Encode Hashes with chainid | [S] | Every hash a party signs must include the chain's identifier. | Holds | Every signed digest is EIP-712 through OpenZeppelin's `EIP712`, whose domain holds `chainid`: `EIP712` `src/core/kernel/FigaroCore.sol:119`, `_hashTypedDataV4` `src/core/kernel/FigaroCore.sol:153`, `EIP712` `src/core/verifier/FigaroBatchVerifier.sol:364`, `_hashTypedDataV4` `src/core/verifier/FigaroBatchVerifier.sol:975`, `ERC20Permit` `src/rewards/FlorinToken.sol:51`. The batch's public values carry the chain id, checked at `chainId` `src/core/verifier/FigaroBatchVerifier.sol:459`. Tests in Foundry CI run 47009764299: `test_commit_signatureFromAnotherChain_reverts`, `test_settleBatch_revertsOnChainIdMismatch`, `test_domainSeparator_matchesSdkVector`, `test_PermitWorks`. | The swap leg's signature rests on Permit2's domain, which is outside the Tested Code. |
| `req-1-no-create2` No CREATE2 | [S] | The code must contain no `CREATE2`. | Holds | A pattern search for `create2`, for `CREATE2` and for `salt:` finds nothing. `script/DeployBase.s.sol` deploys with plain `new`, which is `CREATE`. | None. |
| `req-1-no-tx.origin` No tx.origin | [S] | The code must not read `tx.origin`. | Holds | A pattern search for `tx\.origin` finds nothing. Slither's `tx-origin` detector reported nothing in Foundry CI run 47009764299. | None. |
| `req-1-exact-balance-check` No Exact Balance Check | [S] | The code must not test a balance for equality unless it meets [M] Verify Exact Balance Checks. | Not proven | `_pullExact` compares the balance's change with the amount: `_pullExact` `src/core/kernel/ExactPull.sol:27`, which `FigaroCore` and `FigaroBatchVerifier` inherit. The swap coordinator tests a residual against zero at `inputResidual` `src/composability/WitnessSwapAndCommitCoordinator.sol:312`. Slither's `incorrect-equality` detector did not flag these. This table treats a balance-delta equality as an exact balance check. | The overriding [M] row is Not proven; see that row. |
| `req-1-no-hashing-consecutive-variable-length-args` No Hashing Consecutive Variable Length Arguments | [S] | `abi.encodePacked` must never take two dynamic arguments in a row. | Holds | Slither's `encode-packed-collision` detector reported nothing over `src/` in Foundry CI run 47009764299. A pattern search for `abi\.encodePacked` finds none in `DeployBase.s.sol`. The one call with dynamic arguments, `_requireProvenance` `src/rewards/UsageCounter.sol:404`, separates them with literals. | None. |
| `req-1-self-destruct` No selfdestruct() | [S] | The code must contain no `selfdestruct` or `suicide`. | Holds | A pattern search for `selfdestruct` and for `suicide\(` finds nothing. Slither's `suicidal` detector reported nothing in Foundry CI run 47009764299. | None. |
| `req-1-no-assembly` No assembly {} | [S] | The code must contain no `assembly {}` unless it meets the [M] overriding set. | Holds | Ten blocks are present (table above). Of the overriding set, the four compiler-bug rows, [M] Avoid Common assembly {} Attack Vectors and [M] Document Special Code Use hold. | None. |
| `req-1-unicode-bdo` No Unicode Direction Control Characters | [S] | The source must contain none of the listed direction control characters. | Holds | The direction-control search finds none in the 14 files in scope. | None. |
| `req-1-check-return` Check External Calls Return | [S] | Each low-level call's return value must be checked. | Holds | Each call checks its flag: `withdrawDeposit` `src/registries/KeyRegistry.sol:176`, `withdraw` `src/registries/MembersRegistry.sol:240`, `SwapCallFailed` `src/composability/WitnessSwapAndCommitCoordinator.sol:301`, block 6 in `_askCode` `src/core/verifier/FigaroBatchVerifier.sol:987`, `_requireSwapVenue` `script/DeployBase.s.sol:104`. Slither's `unchecked-lowlevel` and `unchecked-send` reported nothing in Foundry CI run 47009764299. Tests there: `test_withdrawDeposit_revertsWhenTheRefundIsRejected`, `test_withdraw_reverts_when_refund_rejected`, `test_RevertWhen_SwapCallFailed`, `test_settleBatch_walletCodeAttestation_revertsTheBatchOnAShortAnswer`. | None. |
| `req-1-use-c-e-i` Use Check-Effects-Interaction | [S] | Code that calls out must use checks, effects, then interactions, or meet an overriding set. | Open | `resolveProcess` transfers before it writes `orderStatus = 2` and `activeOrderCount = 0` (`resolveProcess` `src/core/kernel/FigaroCore.sol:249`). `settleBatch` writes `stateRoot` and `batchCount` after its token transfers and the counter call (`settleBatch` `src/core/verifier/FigaroBatchVerifier.sol:432`). Both carry `nonReentrant`. The [M] override cannot be met: see [M] Protect External Calls. | The order is decided by `docs/DESIGN_DECISIONS.md` § 35, which checks every reader of the status in the window and names the tests that pin it. The row is met through the [Q] override set: Verify External Calls, Document Contract Logic, Document System Architecture, Implement as Documented. |
| `req-1-delegatecall` No delegatecall() | [S] | The code must contain no `delegatecall`. | Holds | A pattern search for `delegatecall` and for `callcode` finds nothing. Slither's `controlled-delegatecall` reported nothing in Foundry CI run 47009764299. | None. |
| `req-1-compiler-SOL-2023-3` Compiler Bug SOL-2023-3 | [S] | Yul code using `verbatim` twice must not use 0.8.5 to 0.8.22 with the deduplicator on. | Holds | A pattern search for `verbatim\(` finds nothing; the word stands only in comments. The tree pins 0.8.39 (`foundry.toml` `solc = "0.8.39"`, every `src/` pragma), outside the affected range; Foundry CI run 47009764299 compiled an earlier tree with Solc 0.8.26. | None. |
| `req-1-compiler-SOL-2022-6` Compiler Bug SOL-2022-6 | [S] | Certain tuple encodings must not use 0.5.8 to 0.8.15. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). | None. |
| `req-1-compiler-SOL-2022-5-push` Compiler Bug SOL-2022-5 with .push() | [S] | Certain byte-array copies with an empty `.push()` must not use a compiler older than 0.8.15. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). A pattern search for `\.push\(` finds nothing. | None. |
| `req-1-compiler-SOL-2022-3` Compiler Bug SOL-2022-3 | [S] | Certain data-location overrides must not use 0.6.9 to 0.8.12. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). | None. |
| `req-1-compiler-SOL-2022-2` Compiler Bug SOL-2022-2 | [S] | Nested arrays passed outward must not use 0.6.9 to 0.8.12. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). A pattern search for `\[[0-9]*\] *\[` finds no nested array type. | None. |
| `req-1-compiler-SOL-2022-1` Compiler Bug SOL-2022-1 | [S] | Certain literals passed to `abi.encodeCall` must not use 0.8.11 or 0.8.12. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). A pattern search for `abi\.encodeCall` finds nothing. | None. |
| `req-1-compiler-sol-2021-4` Compiler Bug SOL-2021-4 | [S] | Short custom value types must not use 0.8.8. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). A pattern search for `type [A-Za-z_]+ is ` finds no user-defined value type. | None. |
| `req-1-compiler-SOL-2021-2` Compiler Bug SOL-2021-2 | [S] | `abi.decode` of memory byte arrays must not use ABI coder v2 on 0.4.16 to 0.8.3. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). | None. |
| `req-1-compiler-SOL-2021-1` Compiler Bug SOL-2021-1 | [S] | Certain repeated `keccak` patterns must not use the optimizer below 0.8.3. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). | None. |
| `req-1-compiler-060` Use a Modern Compiler | [S] | The compiler must be 0.8.0 or later, or meet the listed older requirements. | Holds | Solc 0.8.26 in Foundry CI run 47009764299, at an earlier tree; a pattern search for `^pragma` now finds `0.8.39` in every file under `src/`. The pragma of `script/DeployBase.s.sol` reads `^0.8.24` and imports files pinned at 0.8.39, so it compiles only with 0.8.39. | None. |
| `req-1-no-ancient-compilers` No Ancient Compilers | [S] | The compiler must be 0.3 or later. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). | None. |

#### 5.2 Security Level [M]

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| `req-2-pass-l1` Pass Security Level [S] | [M] | The code must meet every [S] requirement. | Open | One [S] row is Open: Use Check-Effects-Interaction. One is Not proven: No Exact Balance Check. | Close those two rows. |
| `req-2-enforce-eval-order` Explicitly Disambiguate Evaluation Order | [M] | No statement may depend on an unspecified evaluation order. | Not proven | A reviewer's reading found no statement with two side effects (reading 1 of § "The reviewer's readings" below, at `b60cbb5df`). The two bond pulls are separate statements (`_pullExact` `src/core/kernel/FigaroCore.sol:201`). | A second reader, or a detector that runs in CI. |
| `req-2-verify-exact-balance-check` Verify Exact Balance Checks | [M] | A balance equality check must be immune to transfers that change the balance. | Holds | The check compares a delta taken inside one call (`_pullExact` `src/core/kernel/ExactPull.sol:27`, which `FigaroCore` and `FigaroBatchVerifier` inherit), so a donation before the call does not move it. A token that pushes extra tokens during its own transfer makes the commit revert. Tests in Foundry CI run 47009764299 cover the fee-on-transfer case only: `test_commit_feeOnTransferToken_reverts`, `test_settleBatch_revertsOnFeeOnTransferDeposit`, `test_rebasingToken_aCommitAtARebasedRateIsRefused`. Added and passing locally: `test_commit_tokensDonatedToTheCoreBeforehand_leaveTheCommitLanding`, `test_commit_aTokenThatDonatesDuringItsTransfer_reverts` and `test_commit_aTokenThatDonatesOnTheSellersPullAlone_reverts` (`test/core/kernel/FigaroCoreRevertBranchTest.t.sol`). The three pass in Foundry CI run 49324144050. | None. |
| `req-2-unicode-bdo` No Unnecessary Unicode Controls | [M] | Direction controls may appear only where needed and not misleading. | N/A | The direction-control search finds no direction control character, so this overriding requirement is not needed. | None. |
| `req-2-no-homoglyph-attack` No Homoglyph-style Attack | [M] | No homoglyph, control or mixed-block character may mislead a reader. | Holds | The search for characters above ASCII outside comments finds none. Comments use typographic marks, such as U+2212 MINUS SIGN in the NatSpec of `RpgfMinter` `src/rewards/RpgfMinter.sol:110`; none sits in code. | None. |
| `req-2-external-calls` Protect External Calls | [M] | Every called contract must be within the Tested Code and controlled by one entity, with protection equal to CEI. | N/A by design | The set of called contracts is open by design. The Core calls any ERC-20 token the parties choose (`_pullExact` `src/core/kernel/ExactPull.sol:27`, `resolveProcess` `src/core/kernel/FigaroCore.sol:249`). The verifier calls the SP1 verifier (`verifyProof` `src/core/verifier/FigaroBatchVerifier.sol:445`) and a wallet's own code (`_askCode` `src/core/verifier/FigaroBatchVerifier.sol:987`). The swap coordinator calls Permit2 and the swap router (`permitWitnessTransferFrom` `src/composability/WitnessSwapAndCommitCoordinator.sol:284`, `router` `src/composability/WitnessSwapAndCommitCoordinator.sol:298`). No one entity controls them. `nonReentrant` guards the Core, the verifier and the coordinator. | None at [M]. The requirement is reached only through the [Q] override set: Verify External Calls, Document Contract Logic, Document System Architecture, Implement as Documented. |
| `req-2-avoid-readonly-reentrancy` Avoid Read-only Re-entrancy Attacks | [M] | A contract read during a callback must not show a state that misleads. | Holds | `docs/DESIGN_DECISIONS.md` § 35 lists the three readers of `orderStatus` in the window `resolveProcess` opens. Tests in Foundry CI run 47009764299: `test_eachReaderInsideAResolutionsTransfers_readsWhatTheEntrySays`, `test_aResolutionThatReverts_takesTheCallbacksAttestationsAndCountWithIt`, `test_resolve_reentry_isBlocked_payoutsStillCorrect`, `test_settleBatch_reentry_isBlocked`. | No contract in scope reads `stateRoot` or `batchCount` of the verifier. A reader outside the scope that does is not covered. |
| `req-2-handle-return` Handle External Call Returns | [M] | Code that calls out must handle each failure sensibly. | Holds | Token calls go through `SafeERC20`. A refused refund reverts with `TransferFailed`. A wallet-code refusal reverts the batch by name (`WalletCodeAttestationRefused` `src/core/verifier/FigaroBatchVerifier.sol:911`, `WalletCodeAuthorizationRefused` `src/core/verifier/FigaroBatchVerifier.sol:976`). The counter call's failure is caught and either reverts or is recorded (`_applyAccrual` `src/core/verifier/FigaroBatchVerifier.sol:560`). Tests in Foundry CI run 47009764299: `test_noReturnToken_commitsAndResolves`, `test_blocklistedSeller_holdsTheWholeProcessUntilUnblocked`, `test_settleBatch_settlesEvenWhenTheCounterRejectsTheAccrual`, `test_settleBatch_aStarvedAccrualRevertsTheBatch`, `test_settleBatch_walletCodeResolve_revertsTheBatchWhenTheCodeReverts`. | None. |
| `req-2-documented` Document Special Code Use | [M] | Each use of assembly, external calls, overflow-prone code, block time or randomness must be documented, with its protection, publicly. | Holds | The repository is public (`gh repo view figaro-protocol/Figaro --json visibility,licenseInfo`). External calls are documented in `docs/AUDITOR_HANDOVER.md` § "Actors, privileges and external dependencies" and `docs/DESIGN_DECISIONS.md` § 9, § 15, § 19, § 21, § 35. Block time is documented in the comment above `PUBLIC_VALUES_LENGTH` `src/core/verifier/FigaroBatchVerifier.sol:157`, `docs/DESIGN_DECISIONS.md` § 12, § 14, § 46. Blocks 3, 5, 6, 7, 8 and 9 state their protection (the comments above `_hashUsage` `src/core/verifier/FigaroBatchVerifier.sol:671`, `_askCode` `src/core/verifier/FigaroBatchVerifier.sol:987` and `_wordAt` `src/core/verifier/FigaroBatchVerifier.sol:1004`). Blocks 1, 2 and 4 state the layout, the parity with the Rust mirror, why assembly is needed and what bounds each write (the NatSpec and comments of `_hashPositions`, `_hashAttestations` and `_hashUsage` in `src/core/verifier/FigaroBatchVerifier.sol`). Block 10 states its reason and why it is memory-safe (the comment in `recordUse`, `src/rewards/UsageCounter.sol`). | None. |
| `req-2-check-rounding` Ensure Proper Rounding of Computations Affecting Value | [M] | Rounding must be documented, bounded, and unable to create or repeat value. | Holds | The one division that moves value is the minter's share and release, rounded down (`_allocate` `src/rewards/RpgfMinter.sol:324`, `_entitlement` `src/rewards/RpgfMinter.sol:338`), documented in the NatSpec of `RpgfMinter` `src/rewards/RpgfMinter.sol:110`. The Core and the verifier divide nothing that moves value. Tests in Foundry CI run 47009764299: `testFuzz_splitClaimsNeverMintMoreThanOne`, `testFuzz_twoSharesSumToTheAllocationLessRounding`, `testFuzz_allocationsNeverSumAboveTheReserve`. Halmos `check_aReleaseNeverPassesTheReserveAndNeverReadsTheAmountOfUse`, same run. The bound is stated in words in the same NatSpec: each claim mints less than one florin-wei under its exact share, and each release is less than one florin-wei under its exact quotient, which stays in the reserve left. | None. |
| `req-2-self-destruct` Protect Self-destruction | [M] | Any `selfdestruct` must be callable only by authorized parties. | N/A | A pattern search for `selfdestruct` finds nothing. | None. |
| `req-2-safe-assembly` Avoid Common assembly {} Attack Vectors | [M] | Assembly must not create storage-pointer collisions or assign arbitrary function values. | Holds | A pattern search for `sstore`, `sload` and `\.slot` finds nothing, and the ten blocks hold no function type; they write memory buffers, local value variables or a revert. Tests of the packers' bytes in Foundry CI run 47009764299: `test_packerHashes_matchTheRustVectors`, `testFuzz_assemblyPackersMatchTheMirrors`, `test_usageHash_matchesTheRustVector`. | None. |
| `req-2-protect-create2` Protect CREATE2 Calls | [M] | Contracts deployed by `CREATE2` must be within the Tested Code and safe. | N/A | A pattern search for `create2` and for `CREATE2` finds nothing. | None. |
| `req-2-overflow-underflow` Safe Overflow/Underflow | [M] | No calculation may overflow unless needed and guarded. | Holds | Solidity 0.8.39 checks arithmetic, and a pattern search for `unchecked` finds nothing. The resolve payout has an explicit guard (in `resolveProcess` `src/core/kernel/FigaroCore.sol:249`). A pattern search for `uint[0-9]+\(` lists the explicit narrowing casts; each is bounded by a check or by the value's source, on reading. Added and passing locally: `testFuzz_settleBatch_theChainIdCastIsTheIdentity` holds the chain-id comparison on every id below 2^64, and the comment beside the cast in `settleBatch` states that the contract is not for a chain whose id is 2^64 or more; `testFuzz_finalizeWritesEachPeriodUnderItsOwnNumber` and `testFuzz_allocationQuotesWhatFinalizeStores` hold that each period is written and quoted under its own number, period 255 included. The `uint8(q)` casts cannot truncate by their loop bound, `q <= upTo` with `upTo` a `uint8`. The three pass in Foundry CI run 49324144050. | None. |
| `req-2-random-enough` Sources of Randomness | [M] | Any randomness must resist prediction for its purpose. | N/A | No source of randomness is read: a pattern search for `prevrandao`, `difficulty` and `blockhash` finds nothing. `docs/DESIGN_DECISIONS.md` § 5 explains why. | None. |
| `req-2-block-data-misuse` Don't Misuse Block Data | [M] | Block time must not open a path for MEV or a similar attack. | Accepted limit | Block time sets the commit deadline (`DeadlineExpired` `src/core/kernel/FigaroCore.sol:147`), the member cooldown (`withdrawalCooldown` `src/registries/MembersRegistry.sol:232`, `CooldownActive` `src/registries/MembersRegistry.sol:243`), the seasoning and the reward period (`currentPeriod` `src/rewards/UsageCounter.sol:312`, `periodEnd` `src/rewards/UsageCounter.sol:322`, `_refusal` `src/rewards/UsageCounter.sol:516`). A process belongs to the period of its first counted seller (`AlreadyCounted` `src/rewards/UsageCounter.sol:540`). A submitter who lands that count just before a period ends shuts later sellers of the process out of the design's tally. | Accepted limit, decided by `docs/DESIGN_DECISIONS.md` § 43, which states its cost and names its tests. |
| `req-2-signature-verification` Proper Signature Verification | [M] | Signatures made off the chain must be verified properly. | Holds | OpenZeppelin `ECDSA.recover` checks both signatures (`commit` `src/core/kernel/FigaroCore.sol:142`). Wallet code answers under ERC-1271 with its whole word compared (`_askCode` `src/core/verifier/FigaroBatchVerifier.sol:987`). Tests in Foundry CI run 47009764299: `test_commit_invalidBuyerSig_reverts`, `test_commit_invalidSellerSig_reverts`, `test_PermitFailsWithInvalidSignature`, `test_settleBatch_walletCodeResolve_refusesABuyerWithNoCode`. Halmos `check_aHighSSignatureIsRefused`, same run. | The batch path's ECDSA recovery runs in the Rust guest (`recover_signer` `prover/lib/src/eip712.rs:175`), outside this table's Solidity scope. |
| `req-2-malleable-signatures-for-replay` No Improper Usage of Signatures for Replay Attack Protection | [M] | A signature must not be reusable across calls, functions, contracts or chains, and must not be malleable. | Holds | The order's identity is the hash of its signed struct, so a signature is used once (`DuplicateCommitment` `src/core/kernel/FigaroCore.sol:198`). The domain binds the contract and the chain. Tests in Foundry CI run 47009764299: `test_aRootCommittedTwiceIsRefusedAsAnExistingProcess`, `test_commit_rootReplay_preemptedByProcessAlreadyExists`, `test_commit_subReplay_preemptedByRunningTotalMismatch`, `test_commit_signatureFromAnotherChain_reverts`, `test_PermitNonceIncrements`. Halmos `check_aHighSSignatureIsRefused` covers malleability. Added and passing locally: `test_commit_signedForAnotherDeployment_reverts`, for the buyer's and the seller's signature, and `a_commit_signed_under_another_contracts_domain_is_refused_invalid_buyer_signature` (`prover/lib/tests/commit_refusals.rs`), for both signatures on the batch path. They pass in Foundry CI run 49324144050 and prover CI run 49324144138. | None. The batch-path replays are scored at [Q] Intended Replay. |
| `req-2-compiler-SOL-2023-1` Solidity Compiler Bug 2023-1 | [M] | A compound expression with side effects using `.selector` must use via-IR on 0.6.2 to 0.8.20. | Holds | Solc 0.8.26 in Foundry CI run 47009764299. The `.selector` uses have no side effects (`_refusal` `src/rewards/UsageCounter.sol:516`). | None. |
| `req-2-compiler-SOL-2022-7` Compiler Bug SOL-2022-7 | [M] | Storage writes before an assembly `return` or `stop` must not use 0.8.13 to 0.8.16. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). None of the ten blocks uses `return` or `stop`. Checked for blocks 1 to 10. | None. |
| `req-2-compiler-SOL-2022-5-assembly` Compiler Bug SOL-2022-5 in assembly {} | [M] | Assembly reading copied byte arrays must not use a compiler older than 0.8.15. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). Blocks 7, 8 and 9 read calldata, not a copied array; blocks 1 to 5 write a buffer; blocks 6 and 10 read memory they sized. | None. |
| `req-2-compiler-SOL-2022-4` Compiler Bug SOL-2022-4 | [M] | Two assembly blocks sharing memory must not use the Yul optimizer on 0.8.13 or 0.8.14. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). Blocks 3, 4 and 5 share one buffer in `_hashUsage`; the compiler is outside the affected range. | None. |
| `req-2-compiler-SOL-2021-3` Compiler Bug SOL-2021-3 | [M] | Assembly reading a short signed immutable must not use 0.6.5 to 0.8.8. | Holds | Run 47009764299 at `90710ca72` compiled the code with Solc 0.8.26 (the Forge Test job's log). A pattern search for `immutable` finds no signed type, and no block reads an immutable. | None. |
| `req-2-compiler-060` Use a Modern Compiler | [M] | The compiler must be 0.8.0 or later, or meet the listed older requirements. | Holds | Solc 0.8.26 in Foundry CI run 47009764299. | None. |

#### 5.3 Security Level [Q]

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| `req-3-pass-l2` Pass Security Level [M] | [Q] | The code must meet every [M] requirement. | Open | [M] Pass Security Level [S] is Open, and one other [M] row is Not proven. | Close the [M] rows. |
| `req-3-timelock-for-privileged-actions` Use TimeLock Delays for Sensitive Operations | [Q] | Sensitive operations that affect most users must wait behind a time lock. | N/A by design | No contract has an admin, owner, pause or upgrade: the NatSpec of `FigaroCore` `src/core/kernel/FigaroCore.sol:27`, `KeyRegistry` `src/registries/KeyRegistry.sol:70`, `MembersRegistry` `src/registries/MembersRegistry.sol:49` and `RpgfMinter` `src/rewards/RpgfMinter.sol:110`. The florin's one deploy-time power ends at `renounceDeployerMint` `script/DeployBase.s.sol:198`. Tests in Foundry CI run 47009764299: `test_noOwnerNoPauseNoUpgradeNoOtherOperation`, `test_noOwner_noPauseNoUpgrade`, `test_sepoliaDeploy_renouncesTheDeployerMint`. | None. |
| `req-3-linted` Code Linting | [Q] | No unused variables, shadowed names, failing asserts, unreachable code or missing visibility; a pragma is required. | Holds | Slither's `shadowing-*`, `dead-code` and `unused-state` detectors reported nothing over `src/` in Foundry CI run 47009764299. A pattern search for `assert\(` finds nothing, and one for `^pragma` finds a pragma in every file. The mutation run 47121909414 found guards it reads as unreachable, such as `DuplicateCommitment` `src/core/kernel/FigaroCore.sol:198`; they guard against unexpected states. Foundry CI run 49324144050 lints `script/` too: Slither gave 11 results there, none High or Medium and none from the `shadowing-*`, `dead-code` or `unused-state` detectors (ten Low from `calls-loop`, `reentrancy-benign` and `timestamp`, and one Informational `low-level-calls`), and Semgrep gave none. The output is that run's artifact `static-analysis-script`. | None. |
| `req-3-enough-gas` Manage Gas Use Increases | [Q] | Structures that grow must stay usable within the gas a transaction can spend. | Accepted limit | `resolveProcess` loops over every order of a process (`resolveProcess` `src/core/kernel/FigaroCore.sol:249`). The most orders one process can hold is set by the network, never by a fixed order count in the Core: the NatSpec states it (above `resolveProcess` `src/core/kernel/FigaroCore.sol:249`). The ceiling moves with the network, so clients read it live and refuse a commit past it (`sdk/src/gasCeilings.ts`). The minter's loop over 256 periods is bounded and tested: `test_Gas_finalizingAll256Periods`, Foundry CI run 47009764299. The limit and what holds it are stated in `docs/THREAT_MODEL.md`, rows C-1 (the Core does not check it on the chain), S-3 (the SDK and the reference frontend refuse a commit past it, counting landed orders) and L-13 (the batch path, where only this project's relay checks it). | None. |
| `req-3-protect-gas` Protect Gas Usage | [Q] | Malicious actors must not steal or waste gas. | Accepted limit | `settleBatch` asks a wallet's code with all remaining gas (`_askCode` `src/core/verifier/FigaroBatchVerifier.sol:987`). A wallet whose code answers differently on chain makes the submitter pay for a reverted batch. `docs/DESIGN_DECISIONS.md` § 21 states this residual. The relay's mitigation is off the chain. Tests in Foundry CI run 47009764299: `test_settleBatch_walletCodeAttestation_aGasBurningWalletRevertsTheBatchByName`, `test_settleBatch_gasStarvationProbe`. § 21 now states the residual as accepted and why: the one remedy on the chain is a gas figure fixed in a contract nobody can change. | None. |
| `req-3-check-oracles` Protect against Oracle Failure | [Q] | The code must survive a failing oracle. | N/A | The code reads no oracle (`docs/AUDITOR_HANDOVER.md` § "Actors, privileges and external dependencies": "No oracle"). The SP1 verifier checks a proof and supplies no outside fact. | None. |
| `req-3-block-front-running` Protect against Ordering Attacks | [Q] | The code must not expose information an attacker can use by ordering transactions. | Accepted limit | The swap route is bound by the party's signed witness: `test_RevertWhen_SwapDataSubstituted_FrontRunImpossible`, Foundry CI run 47009764299. The period race of [M] Don't Misuse Block Data is also an ordering attack: whoever lands a process's first count decides its period. | Accepted limit, decided by `docs/DESIGN_DECISIONS.md` § 43. |
| `req-3-block-mev` Protect against MEV Attacks | [Q] | Code exposed to MEV must use patterns that limit it. | Not proven | The swap leg can be sandwiched down to the output minimum the party signed in `swapData`. The coordinator refuses an output below the bond (`OutputBelowBond` `src/composability/WitnessSwapAndCommitCoordinator.sol:308`). Tests in Foundry CI run 47009764299: `test_RevertWhen_OutputBelowBond`, `test_SlippageResidualStaysWithParty`. | A check that the reference tooling always signs a tight output minimum. That check is a client's and outside this scope. |
| `req-3-protect-governance` Protect Against Governance Takeovers | [Q] | Any governance system must resist takeover. | N/A by design | No contract has governance. The DAO is a shared wallet that holds florins and has no protocol write (`docs/AUDITOR_HANDOVER.md` § "Actors, privileges and external dependencies"). | None. |
| `req-3-all-valid-inputs` Process All Inputs | [Q] | Every input must be validated, and malformed input handled. | Accepted limit | Most entry points validate inputs, and many tests in Foundry CI run 47009764299 feed malformed input, such as `test_settleBatch_refusesALengthBeforeItAsksTheVerifier` and `test_eachCutEntryIsRefusedByItsOwnLengthCheck`. The swap coordinator's constructor accepts zero addresses (`constructor` `src/composability/WitnessSwapAndCommitCoordinator.sol:203`); Slither's `missing-zero-check` flagged it in that run. `MembersRegistry.register` accepts an empty profile address (`register` `src/registries/MembersRegistry.sol:188`). Both inputs are accepted by decision: `docs/DESIGN_DECISIONS.md` § 57 says why a coordinator deployed with a zero address can cost no one a token and why a registry takes a profile address as given. Held by tests: `test_aCoordinatorDeployedWithAZeroCoreCommitsNothing`, `test_aCoordinatorDeployedWithAZeroPermit2CommitsNothing`, `test_aCoordinatorDeployedWithAZeroRouterCommitsNothing` and `test_aZeroRouterWithATokenThatApprovesTheZeroAddressEndsBelowTheBond`. The four pass in Foundry CI run 49324144050. | None. |
| `req-3-event-on-state-change` State Changes Trigger Events | [Q] | Every transaction that changes state must emit an event. | Not proven | `FlorinToken.renounceDeployerMint` writes `deployerMintRenounced` and emits `DeployerRenounced` (`renounceDeployerMint` `src/rewards/FlorinToken.sol:95`); the Foundry test `test_RenounceEmitsDeployerRenounced` holds it, and it passed in Foundry CI run 48689082113 at `02ce415d6`. Every other state-changing function emits an event, on reading. | This change moves the florin's bytecode. |
| `req-3-no-private-data` No Private Data | [Q] | No private data may be stored on the chain. | Accepted limit | The contracts take fingerprints, not content: the NatSpec of `AttestationCoordinator` `src/core/attestation/AttestationCoordinator.sol:71`. Tests in Foundry CI run 47009764299: `testFuzz_theAttestationEchoesAnyContentRefItIsGiven`, `test_theAttestationEchoesTheContentRefItIsGiven`. Addresses, amounts, the salt and the content addresses a caller supplies are public by design. The NatSpec of `register` in `src/registries/KeyRegistry.sol` and in `src/registries/MembersRegistry.sol` now says that the contract stores or emits whatever string it is given and cannot stop a caller from putting private text there. | None: no contract can tell private text from an address. |
| `req-3-intended-replay` Intended Replay | [Q] | Any signature that can be reused must be reusable by intent, documented and safe. | Holds | `docs/DESIGN_DECISIONS.md` § 21 documents the batch resolve authorization without nonce or deadline. § 27 documents a state-neutral batch landing twice and re-emitting the same attestations. Tests in Foundry CI run 47009764299: `test_settleBatch_aStateNeutralBatchLandsTwiceAndCountsOnce`, `test_settleBatch_aStateNeutralBatchLandsAgainDaysLaterAndCountsOnce`. The guest does not deduplicate a signed attestation (`apply_attestation` `prover/lib/src/kernel.rs:471`). So a new batch can land the same signed attestation again while its order is open. § 27 now states that case, with the same shape on the direct path. Held by a test: `the_same_signed_attestation_lands_again_in_a_later_batch_while_its_order_is_open` (`prover/lib/tests/attestation_vectors.rs`). It passes in prover CI run 49324144138. | None. |
| `req-3-documented` Document Contract Logic | [Q] | A specification of the business logic must be available to anyone who can call the code. | Not proven | A reviewer's reading names the public document that states each contract's logic, and checks one fact of each against the code (reading 2 of § "The reviewer's readings" below, at `b60cbb5df`). | A second reader. |
| `req-3-document-system` Document System Architecture | [Q] | The architecture, privileged roles, security assumptions and intended use must be documented. | Not proven | A reviewer's reading found each part documented, the sizes of variables and data structures among them (reading 3 of § "The reviewer's readings" below, at `b60cbb5df`). The gap that reading named is closed: the handover's table of external dependencies names the process's token and the parties' wallet code. | A second reader. |
| `req-3-document-threats` Document Threat Models | [Q] | The threats considered, the assumptions and the expected responses must be documented. | Holds | `docs/THREAT_MODEL.md` names 93 threats across the Core, the registries, the designer rewards, composability, the SDK, the site, the relay and its host, and the chain and the token. Each row gives who can carry the threat out, the assumption, the expected outcome (refused, accepted, not held or not proven) and the file, symbol, test or owner section that holds it. | None. A row changes when the code or its owner document changes. |
| `req-3-annotate` Annotate Code with NatSpec | [Q] | Every public function, parameter, event and return value must carry NatSpec. | Holds | `python3 scripts/list-natspec-gaps.py` lists no external or public function and no event under `src/` (mocks and fuzzing harnesses excluded) without NatSpec, a `@param` for each parameter and a `@return` for each return value. It lists sixteen public state variables without NatSpec, which this row does not count. | None. |
| `req-3-implement-as-documented` Implement as Documented | [Q] | The code must behave as its logic and architecture documents say. | Not proven | The Foundry suite holds many documented behaviors (Foundry CI run 47009764299). | A reviewer must compare the documents of the two rows above with the code. |
| `req-3-access-control` Enforce Least Privilege | [Q] | Each privileged role must have only the access it needs. | Holds | Three roles exist. The florin's deployer registers minters until it renounces (`registerMinter` `src/rewards/FlorinToken.sol:63`, `renounceDeployerMint` `src/rewards/FlorinToken.sol:95`). A minter mints within its cap (`mint` `src/rewards/FlorinToken.sol:80`). The batch verifier alone writes batch uses (`NotBatchVerifier` `src/rewards/UsageCounter.sol:464`). Tests in Foundry CI run 47009764299: `test_OnlyDeployerCanRegisterMinter`, `test_CannotRegisterMinterAfterRenounce`, `test_StrangerCannotMint`, `test_MintFailsIfAmountExceedsMinterCap`, `test_batch_onlyTheBatchVerifierWrites`, `test_outsider_cannotResolve`. | None. |
| `req-3-revocable-permisions` Use Revocable and Transferable Access Control Permissions | [Q] | Privileged permissions must be revocable and transferable. | N/A by design | The minter and the verifier are contract addresses fixed at construction; no key can grant, move or revoke them. The deployer's power ends at `renounceDeployerMint` `script/DeployBase.s.sol:198`. `renounceDeployerMint` `src/rewards/FlorinToken.sol:95` makes it one-way; Certora rule `deployerMintRenouncedIsOneWayLatch` states it (in `certora/FlorinToken.spec`). | None. |
| `req-3-no-single-admin-eoa` No Single Admin EOA for Privileged Actions | [Q] | Critical admin tasks must need several signatures. | N/A by design | No admin task exists after deploy. The deployer's key registers minters and mints the genesis allocation inside the deploy broadcast, then renounces (`_deployFlorinAndMinter` `script/DeployBase.s.sol:176`, `_mintGenesisAndRenounce` `script/DeployBase.s.sol:189`). | None. |
| `req-3-external-calls` Verify External Calls | [Q] | Each external call must be documented and protected as its documentation claims. | Not proven | A reviewer's reading set each external call of the scope beside its documentation and its protection, and found each protected as documented (reading 4 of § "The reviewer's readings" below, at `b60cbb5df`). | A second reader. |
| `req-3-verify-tx.origin` Verify tx.origin Usage | [Q] | Each `tx.origin` use must be consistent and safe. | N/A | A pattern search for `tx\.origin` finds nothing. | None. |
| `req-3-consistent-solidity-output` Specify Solidity Compiler Versions to Produce Consistent Output | [Q] | The pragmas must name versions that produce the same bytecode. | Holds | Every file under `src/` in scope pins `pragma solidity 0.8.39;` (a pattern search for `^pragma`); Foundry CI run 47009764299 compiled an earlier tree, pinned at 0.8.26, with Solc 0.8.26. The pragma of `script/DeployBase.s.sol` reads `^0.8.24` but imports files pinned at 0.8.39. | None. |

#### 5.4 Recommended Good Practices

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| `req-R-check-new-bugs` Check For and Address New Security Bugs | [GP] | Check the compiler's bug list for bugs announced after the cut-off date the specification names, and address them. | Open | The tree pins 0.8.39, and the bugs the compiler's list names under the key `0.8.39` are not read here. Under the key `0.8.26`, the compiler of Foundry CI run 47009764299, the list names nine bugs. Five are not triggered on reading. Three cannot be ruled out without a check: `YulOptimizerKnowledgeBaseStaleBookkeeping` (SOL-2026-7), the mutual-recursion spill bugs SOL-2026-2 and SOL-2026-4, and SOL-2025-1. The deployed bytecode uses the IR pipeline with the optimizer (`--via-ir` on `forge build` and `forge script` in `scripts/deploy-common.sh`). | Read the bugs the list names under `0.8.39`, and run and publish a check that each is not triggered. |
| `req-R-meet-all-possible` Meet as Many Requirements as Possible | [GP] | Meet as many requirements above the claimed level as possible. | Open | At [Q], 6 rows hold, 6 are Not proven, 1 is Open, 5 are accepted limits and 6 do not apply. | Work the [Q] rows after the [M] rows. |
| `req-R-use-latest-compiler` Use Latest Compiler | [GP] | Use the latest stable compiler. | Not proven | The scope pins 0.8.39 (`foundry.toml` `solc = "0.8.39"`, and every `src/` pragma), the newest key of the compiler's bug list. Foundry CI run 49324144050 compiled with it, and `docs/VERIFICATION_MAP.md` § 14 names the benches' runs at the release commit, which pins it. The rows above that name run 47009764299 describe its compile with 0.8.26. | Score the compiler rows again against 0.8.39. A new compiler is new bytecode. |
| `req-R-clean-code` Write Clear, Legible Solidity Code | [GP] | Write code that is easy to understand. | Not proven | Slither reports two functions of high cyclomatic complexity: `FigaroCore.commit` and `FigaroBatchVerifier._walkOperations` (Foundry CI run 47009764299). A reviewer's reading judges both legible and names three small points (reading 5 of § "The reviewer's readings" below, at `b60cbb5df`). | A second reader. |
| `req-R-follow-erc-standards` Follow Accepted ERC Standards | [GP] | Follow finalized ERC standards where they fit. | Holds | The florin is ERC-20 with EIP-2612 permit, through OpenZeppelin (`FlorinToken` `src/rewards/FlorinToken.sol:15`). Signatures follow EIP-712; wallet code answers under ERC-1271 (`ERC1271_MAGIC_VALUE` `src/core/verifier/FigaroBatchVerifier.sol:783`). Tests in Foundry CI run 47009764299: `test_Transfer`, `test_ApproveAndTransferFrom`, `test_PermitWorks`, `test_PermitNonceIncrements`, `test_PermitFailsAfterDeadline`, `test_domainSeparator_matchesSdkVector`. | None. |
| `req-R-define-license` Define a Software License | [GP] | Name a software license. | Holds | All 14 files carry `SPDX-License-Identifier: MIT` (`grep -rL 'SPDX-License-Identifier: MIT'` over the scope prints nothing). GitHub reports the repository's license as MIT (`gh repo view figaro-protocol/Figaro --json visibility,licenseInfo`). | None. |
| `req-R-notify-news` Disclose New Vulnerabilities Responsibly | [GP] | Report vulnerabilities this standard does not cover to the working group and others. | Holds | `SECURITY.md` § "Reporting a vulnerability" sets up private reporting to the project, and says that a class of vulnerability the specification does not cover is also reported to the EEA EthTrust Security Levels working group. | None. |
| `req-R-fuzzing-in-testing` Use Fuzzing | [GP] | Fuzz the code. | Holds | Foundry fuzz and invariant tests ran in Foundry CI run 47009764299, such as `testFuzz_resolve_paysEveryOrderItsBondPlusPayment` and `invariant_noTokenIsCreatedOrLost`. Echidna and Medusa ran on the release commit's contracts (`docs/VERIFICATION_MAP.md` § 14). | None. |
| `req-R-mutation-testing` Use Mutation Testing | [GP] | Use mutation testing to judge the tests. | Holds | `mewt` over all twelve contracts that hold code, Solidity Mutation run 47121909414 at `6c02f5044`, conclusion success. `src/` there equals the release. | None. |
| `req-R-formal-verification` Use Formal Verification | [GP] | Verify the code formally. | Holds | Halmos proved 39 of 39 properties in Foundry CI run 47009764299, over `FigaroCore`, `MembersRegistry`, `UsageCounter`, `RpgfMinter` and `KeyRegistry`. `FigaroBatchVerifier`, `AttestationCoordinator`, `FlorinToken` and the swap coordinator have Certora specs, which passed at the release commit (`docs/VERIFICATION_MAP.md` § 14). | None. |
| `req-R-multisig-threshold` Select an Appropriate Threshold for Multisig Wallets | [GP] | A multisig for privileged actions needs a sound threshold. | N/A by design | No contract has a privileged action after deploy, so no multisig holds one. The DAO's shared wallet holds florins and has no protocol write. | None. |

#### The reviewer's readings

Each reading below is one person's reading of the contracts under `src/core`, `src/registries`, `src/rewards` and `src/composability` (13 files, mocks and fuzzing harnesses excluded) at `b60cbb5df`, where `src/` last changed at `af04b8dcc`. A reading is no proof and no check that ran, so each row it serves stays "Not proven". One reader made each, and none has a second reader yet.

**Reading 1, evaluation order** (`req-2-enforce-eval-order`). Every statement of the 13 files, comments removed, was split at `;`, `{` and `}`: 1,289 statements. Each was listed when it calls two or more functions that write state or call out, every non-view function of the scope and the token, Permit2, router, proof-verifier and counter calls among them. None was listed. The one increment inside an expression is `uint64 newBatchId = ++batchCount;` (`batchCount` `src/core/verifier/FigaroBatchVerifier.sol:540`), which has one side effect. Solidity leaves the order of a call's arguments unspecified, and no argument of any call in scope writes state. Yul inside `assembly {}` evaluates its arguments in a specified order, so the ten blocks are outside the requirement. Result: no statement depends on an unspecified evaluation order.

**Reading 2, contract logic** (`req-3-documented`). Each contract's logic is stated in a public document, and one fact of each was checked against the code:

| Contract | Where its logic is stated | The fact checked |
|---|---|---|
| `FigaroCore` | `docs/THEORY.md` § "The accumulator" and § "What resolution moves" | the bonds 2P and 2G (`_pullExact` `src/core/kernel/FigaroCore.sol:201`) and the payouts 2G + P and P (`sellerPayout` `src/core/kernel/FigaroCore.sol:278`) are those `docs/THEORY.md` § "What resolution moves" states |
| `FigaroBatchVerifier` | `docs/SCALING_STRATEGY.md` § "What the proof enforces"; `docs/VERIFICATION_MAP.md` § 5, E-13 | the resolve type is `ResolveProcess(bytes32 processId,uint256 runningTotal)` (`RESOLVE_PROCESS_TYPEHASH` `src/core/verifier/FigaroBatchVerifier.sol:773`), as the document states |
| `AttestationCoordinator` | its NatSpec; `docs/SCALING_STRATEGY.md` § "What a batched attestation carries"; `docs/DESIGN_DECISIONS.md` § 6, § 26 | an attestation needs the order active (`orderStatus` `src/core/attestation/AttestationCoordinator.sol:211`) and the leaf's inclusion under the order's `checkoutHash` (`MerkleProof` `src/core/attestation/AttestationCoordinator.sol:186`) |
| `KeyRegistry`, `MembersRegistry` | their NatSpec; `docs/DESIGN_DECISIONS.md` § 7, § 14, § 41 | one stake for every kind, returned once (`withdrawDeposit` `src/registries/KeyRegistry.sol:176`) |
| `UsageCounter`, `RpgfMinter` | `docs/DESIGNER_REWARDS.md` | a period's allocation is `(reserve − released) / divisor` when it counted use and zero otherwise (`_allocate` `src/rewards/RpgfMinter.sol:324`), as `docs/DESIGNER_REWARDS.md` § "The schedule" states |
| `FlorinToken` | `docs/FLORIN_TOKEN.md` § "FlorinToken mechanics" | the deployer registers minters, each with a cap, until it renounces (`FlorinToken` `src/rewards/FlorinToken.sol:15`) |
| `WitnessSwapAndCommitCoordinator` | its NatSpec; `docs/DESIGN_DECISIONS.md` § 55, § 59, § 60 | it returns its whole balance of the input token (`inputResidual` `src/composability/WitnessSwapAndCommitCoordinator.sol:312`), as § 60 states |

Result: the logic of each contract is available to anyone who can call it, and the seven facts checked agree with the code.

**Reading 3, system architecture** (`req-3-document-system`). The requirement's parts, and where each is stated:

1. The architecture: `docs/AUDITOR_HANDOVER.md` § "The system on one page", and `docs/SCALING_STRATEGY.md` for the two paths.
2. The privileged roles: `docs/AUDITOR_HANDOVER.md` § "Actors, privileges and external dependencies", with each state-changing function and its caller. No contract has an owner; the florin's deployer may register minters until it renounces.
3. The security assumptions: the dependency table there, and the assumption column of each row of `docs/THREAT_MODEL.md`.
4. The intended use: `docs/AUDITOR_HANDOVER.md` § "The system on one page", and `docs/THEORY.md`.
5. The sizes of variables and data structures: `docs/DESIGN_DECISIONS.md` § 49 for the Core's storage, which matches `ProcessState` `src/core/kernel/FigaroCore.sol:99`; § 45 for the sizes the formats fix; the deploy constants that close the handover's § "Actors, privileges and external dependencies".

Result: each part is documented. One gap: the handover's table of external dependencies names neither the ERC-20 token of each process, which the Core and the verifier call, nor the parties' wallet code, which the verifier asks under ERC-1271. Both are stated elsewhere: the token in `docs/DESIGN_DECISIONS.md` § 9 and the handover's accepted risk 4, the wallet code in the handover's § "The system on one page". The table has named both since `717d4ce8f`.

**Reading 4, external calls** (`req-3-external-calls`). Each external call of the scope, its documentation and its protection, as read:

| Call | Documented in | Protection, as read |
|---|---|---|
| the process's token: the pull (`_pullExact` `src/core/kernel/ExactPull.sol:27`, which `FigaroCore` and `FigaroBatchVerifier` inherit) and the payouts (`safeTransfer` `src/core/kernel/FigaroCore.sol:281`, `safeTransfer` `src/core/verifier/FigaroBatchVerifier.sol:739`) | `docs/DESIGN_DECISIONS.md` § 9, § 35 | `SafeERC20`; the pull compares the balance before and after, so a fee-on-transfer token is refused; `nonReentrant`; the verifier pulls before it pays |
| the SP1 verifier, `verifyProof` (`verifyProof` `src/core/verifier/FigaroBatchVerifier.sol:445`) | the handover's dependency table | immutable; it reverts on a proof it refuses |
| the counter, `applyBatchAccrual` (`applyBatchAccrual` `src/core/verifier/FigaroBatchVerifier.sol:562`) | `docs/DESIGN_DECISIONS.md` § 15, § 19 | inside `try`; a call left less than 1/32 of its gas reverts the batch |
| a party's wallet code, `isValidSignature` (`_askCode` `src/core/verifier/FigaroBatchVerifier.sol:987`) | the handover's § "The system on one page"; the comment above `_askCode` | `staticcall`; a revert, a short answer or any word but the magic value is a no, and a no reverts the batch |
| the caller, the stake's refund (`call` `src/registries/KeyRegistry.sol:186`, `call` `src/registries/MembersRegistry.sol:252`) | the functions' NatSpec; `docs/AUDITOR_HANDOVER.md`'s function table | the state is written first; a refused refund reverts (`TransferFailed`) |
| Permit2, `permitWitnessTransferFrom` (`permitWitnessTransferFrom` `src/composability/WitnessSwapAndCommitCoordinator.sol:284`) | the handover's dependency table | the witness binds the swap's data: `test_RevertWhen_SwapDataSubstituted_FrontRunImpossible` |
| the router: approval, call, approval reset (`forceApprove` `src/composability/WitnessSwapAndCommitCoordinator.sol:298`) | the handover's dependency table; `docs/DESIGN_DECISIONS.md` § 59, § 60 | approval of the signed maximum only, reset to zero after; a failed call reverts (`SwapCallFailed`); the bond is measured by the balance difference, in `_fund` |
| `FigaroCore.commit` from the coordinator (`commit` `src/composability/WitnessSwapAndCommitCoordinator.sol:265`) | the coordinator's NatSpec | the Core checks both signatures |
| the project's own contracts, read: `orderStatus` (`orderStatus` `src/core/attestation/AttestationCoordinator.sol:211`, `orderStatus` `src/rewards/UsageCounter.sol:592`), `standing` (`standing` `src/rewards/UsageCounter.sol:523`, `standing` `src/rewards/RpgfMinter.sol:366`), `liveSince` and `registered` (`liveSince` `src/rewards/UsageCounter.sol:533`, `registered` `src/rewards/RpgfMinter.sol:248`, `registered` `src/rewards/RpgfMinter.sol:278`), the counter's views (`periodCount` `src/rewards/RpgfMinter.sol:214`, `totalTallyIn` `src/rewards/RpgfMinter.sol:228`, `periodClosed` `src/rewards/RpgfMinter.sol:276`, `periodClosed` `src/rewards/RpgfMinter.sol:307`, `tallyOf` `src/rewards/RpgfMinter.sol:353`) | the handover's function table; `docs/DESIGN_DECISIONS.md` § 61 | addresses fixed at construction; views |
| `FlorinToken.mint` from the minter (`mint` `src/rewards/RpgfMinter.sol:294`) | the handover's actor table | the minter's cap in `FlorinToken` |

Result: each call is documented and protected as its documentation states. The gap is reading 3's.

**Reading 5, legibility** (`req-R-clean-code`). `FigaroCore.commit` (`commit` `src/core/kernel/FigaroCore.sol:142`) reads top to bottom: the deadline and payment gates, the two signatures, the root or the later order, the order's status, the two pulls, the events. Most of its branches are a refusal by a named error. `FigaroBatchVerifier._walkOperations` (`_walkOperations` `src/core/verifier/FigaroBatchVerifier.sol:791`) is one loop over a tagged stream, one branch for each tag, each with its layout in a comment. The reader judges both legible. Three small points, none of which changes behavior:

1. The stream's tags are bare literals (`0x01` to `0x05`), not named constants, and the branches take them out of numeric order (`0x04` and `0x05` before `0x03`).
2. One refusal is a string, `revert("RunningTotalOverflow")` (`RunningTotalOverflow` `src/core/kernel/FigaroCore.sol:276`), where every other refusal of the scope is a custom error.
3. `_walkOperations` serves two passes through its `publish` flag, so a reader follows two behaviors in one body.

#### What a conformance claim would still need

A valid conformance claim carries items this table does not supply. It names the date of issue, the EVM version (`cancun`, set in `foundry.toml`), the compiler options of each compilation, the compiler's metadata, and the name and address of whoever issues it. It also carries the notice that certification gives no warranty. These belong to the claim, not to the code.

### OSPS Baseline

**The standard.** The Open Source Project Security Baseline, by the OpenSSF, in its release tagged `v2026.08.28` in the repository `ossf/security-baseline` (https://github.com/ossf/security-baseline/tree/v2026.08.28). The requirement texts are its files `baseline/OSPS-*.yaml`. It is licensed under Apache-2.0.

**What was scored.** The repository `figaro-protocol/Figaro` at commit `65b5efca5`. The released artifacts checked are the repository itself, the SDK on npm (`@figaro-protocol/sdk`), the relay binary with the proof program it embeds (GitHub release `v0.2.0`), and the site's static export.

**Levels.** Levels 1 and 2 are scored in full. Level 3 has a status on each row. The standard gives `OSPS-BR-01.02` the state `Retired`, so its row is not counted.

**Evidence.** Each row names the command that reads its fact. A command marked (owner) needs a token of an owner of the repository or of the organization `figaro-protocol`, since GitHub shows that setting to no one else.

**Counts by status.**

| Level | Rows | Met | Partly met | Not met | Not proven | N/A |
|---|---|---|---|---|---|---|
| 1 | 24 | 21 | 2 | 1 | 0 | 0 |
| 2 (every row that applies at level 2) | 41 | 31 | 8 | 2 | 0 | 0 |
| 3 (every row that applies at level 3) | 62 | 45 | 11 | 4 | 1 | 1 |

In this version `OSPS-BR-07.01` and `OSPS-VM-02.01` name level 1 only. The counts follow the text as written, so these two rows count at level 1 and nowhere else.

#### The Scorecard runs

The runs of `.github/workflows/scorecard.yml` keep their results out of the public Scorecard service (`publish_results: false` in `.github/workflows/scorecard.yml`). Their results are the artifact `scorecard-results` of each run: `gh run download <run> -n scorecard-results`.

The aggregate rose from 6.3 (run 45211361678, `d81dd0fb9`) to 7.9 (run 49964677075, `640e92536`).

The rows use these checks of run 46467648256: Dangerous-Workflow 10, Binary-Artifacts 10, SAST 10, CI-Tests 10 (19 of 19 merged pull requests), Code-Review 0 (0 of 19 approved), Token-Permissions 0, Signed-Releases 0, Pinned-Dependencies 8, and Vulnerabilities 0 (105 known advisories in the lockfiles). Run 49411345937 reads Vulnerabilities 10 and Pinned-Dependencies 9, and the others as before; run 49964677075 reads Token-Permissions 10 besides; `docs/VERIFICATION_MAP.md` § 16.9 gives the cause of each score under 10. Branch-Protection did not run, since the workflow's token cannot read classic branch protection. The rows read it with `gh api repos/figaro-protocol/Figaro/branches/main/protection` (owner), called "the branch-protection read" below.

#### The OSV scan

Scorecard's Vulnerabilities check reads the OSV database over every lockfile in the tree, development dependencies and test fixtures included. `npm audit --omit=dev`, `cargo audit` and `cargo deny` read four of those lockfiles and production dependencies only, and `.github/dependabot.yml` names four of the eight lockfiles; why Dependabot lists no open alert was not established. OSV-Scanner repeats the count:

```sh
osv-scanner --recursive ./
```

It reads each lockfile with the `osv-scanner.toml` in that lockfile's own directory, never the root's for another directory, and it fails on any advisory no such file sets aside. The job `osv-scanner` of `.github/workflows/supply-chain.yml` runs the same command with OSV-Scanner v2.7.1, pinned by its hash.

On 2026-12-19 the scan passes on `main` (Supply Chain CI run 50540628739) with 28 advisories set aside: 2 of the root lockfile, 18 of `prover/`, 4 of the Kani harnesses and 4 of the fuzz crate. Each entry gives the path the crate takes and its reason, and none has a compatible fix. Two are SP1's: `p3-challenger` (GHSA-vj64-rjf3-w3v7, in the transcript SP1's outer BN254 proof uses) and `p3-symmetric` (GHSA-3g92-f9ch-qjcm). Only an SP1 release can move them, and `scripts/check-sp1-advisories.mjs`, which reads only the advisories of the `sp1` crates, does not see them. The crates of `test/fixtures/sp1-advisories/Cargo.lock` are set aside whole: a fixture pinned below a fix on purpose.

#### Access Control (AC)

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| OSPS-AC-01.01 | 1, 2, 3 | The repository host must demand a second factor from anyone who reads or changes a sensitive resource. | Not met | `gh api orgs/figaro-protocol --jq .two_factor_requirement_enabled` returned `false` (owner) on 2026-12-19. The field is the real setting only when an owner's token reads it. | Turn on "Require two-factor authentication" for the organization. Whether the one admin account and the npm account use a second factor is not recorded here. |
| OSPS-AC-02.01 | 1, 2, 3 | A new collaborator gets the lowest permission unless someone assigns more by hand. | Met | `gh api orgs/figaro-protocol --jq .default_repository_permission` returns `read` (owner). `gh api repos/figaro-protocol/Figaro/collaborators --jq 'length'` returns one collaborator, role `admin` (owner). GitHub asks for a role at each invitation. | Nothing. |
| OSPS-AC-03.01 | 1, 2, 3 | A direct commit to the primary branch is refused. | Met | `gh api repos/figaro-protocol/Figaro/branches/main/protection` (owner): a pull request is required (`required_pull_request_reviews` present), `enforce_admins` is `true`, force push is off. | Nothing for this row. The review count is 0, which bears on OSPS-QA-07.01. |
| OSPS-AC-03.02 | 1, 2, 3 | Deleting the primary branch is treated as sensitive and needs explicit intent. | Met | The same branch-protection read: `allow_deletions` is `false`, so deletion is refused outright. | Nothing. |
| OSPS-AC-04.01 | 2, 3 | A CI task with no permissions stated gets the lowest permissions. | Met | `gh api repos/figaro-protocol/Figaro/actions/permissions/workflow` (owner): the repository's default workflow token is `read` and cannot approve pull requests. Every file in `.github/workflows/` declares top-level `permissions:` (a search for files without it returned none). | The organization-level default could not be read without the `admin:org` scope (`gh api orgs/figaro-protocol/actions/permissions/workflow`); the repository setting governs here. |
| OSPS-AC-04.02 | 3 | Each job that is given permissions gets only what its task needs. | Met | Two jobs write to the repository: the `snapshot` job of `.github/workflows/estate-snapshot.yml`, which pushes the snapshots' branch, and the `publish` job of `.github/workflows/sequencer-release.yml`, which makes a release. The other write grants are narrower: `issues` in `monitor.yml`, `cryptography-watch.yml` and `notify.yml`, `security-events` in `codeql.yml`, and `id-token` or `attestations` in the jobs that publish or attest. Scorecard Token-Permissions reads 10 in run 49964677075. | Nothing. |

#### Build and Release (BR)

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| OSPS-BR-01.01 | 1, 2, 3 | A pipeline that reads untrusted metadata, such as an issue title, cleans and checks it before use. | Met | `.github/workflows/notify.yml` passes the issue title through an environment variable and quotes it, never into the script text. The zizmor gate fails on a finding of medium severity or above (the zizmor step of `.github/workflows/supply-chain.yml`), and Supply Chain CI run 49943322960 found none. Scorecard Dangerous-Workflow 10 in every run. | Nothing. |
| OSPS-BR-01.02 | — | Retired in this version. | N/A, not counted | Retired in ossf/security-baseline pull request 443. | — |
| OSPS-BR-01.03 | 1, 2, 3 | A pipeline that runs untrusted code, such as a pull request from a fork, cannot reach privileged credentials. | Met | No workflow uses `pull_request_target` or `workflow_run` (search over `.github/workflows/`). Secrets appear only in `estate-snapshot.yml`, `monitor.yml` and `walkaway-dispatch.yml`, which run on a schedule or by dispatch. Scorecard Dangerous-Workflow 10. | Nothing. |
| OSPS-BR-01.04 | 3 | Input from trusted collaborators, such as dispatch inputs, is cleaned and checked before use. | Met | Each free-text dispatch input is checked against a pattern before use, for example the commit input of `.github/workflows/mutation-dispatch.yml` (a full 40-character commit). `tla-pass4.yml` checks its six inputs the same way. The other inputs are typed `choice` or `boolean`. | Nothing. |
| OSPS-BR-02.01 | 2, 3 | Each official release carries a version identifier no other release carries. | Partly met | SDK: npm refuses a republished version (`npm view @figaro-protocol/sdk versions` lists 0.1.0 to 0.2.0), and the step "Tag names the version the tree names" of `.github/workflows/sdk-release.yml` refuses a tag that differs from `sdk/package.json`. Relay: `gh run list --workflow sequencer-release.yml --json headSha,headBranch,conclusion` shows release runs for tag `v0.2.0` at three commits (`15eaf918d`, `95728cc5f`, `8eaf1c563`), so the tag was moved twice. `gh api repos/figaro-protocol/Figaro/rulesets` returns an empty list, so no rule protects tags. Site: no release identifier is recorded (Task 11, still open). | Add a tag ruleset that forbids moving or deleting `v*` and `sdk-v*` tags. Give each site export an identifier, such as its content address. Bump `sdk/package.json`, which still reads `0.2.0` while the source differs from the published 0.2.0. |
| OSPS-BR-02.02 | 3 | Every asset of a release is plainly tied to the release identifier. | Partly met | Relay: both asset names carry `v0.2.0` (`gh release view v0.2.0 --json assets,body`). SDK: the npm version is the identifier. Site: none. | The site export needs an identifier, as in OSPS-BR-02.01. |
| OSPS-BR-03.01 | 1, 2, 3 | Every address the project lists as its own channel is served only over encryption. | Met | Every address in `README.md`, `SECURITY.md`, `SUPPORT.md`, `sdk/README.md` and `frontend/public/llms.txt` is `https://` (search for `http://` found only `localhost`). The site's host redirects plain HTTP: `curl -sI http://figaroprotocol.com` answers 301 to `https://figaroprotocol.com/`. Over HTTPS it sends the `Strict-Transport-Security` and `Content-Security-Policy` values of `frontend/public/_headers` (`curl -sI https://figaroprotocol.com`). | Nothing. |
| OSPS-BR-03.02 | 1, 2, 3 | Each official distribution channel is protected against a man in the middle by authenticated encryption. | Partly met | SDK: npm over HTTPS with a registry signature and a provenance attestation (`npm view @figaro-protocol/sdk@0.2.0 dist.attestations`). Relay: GitHub over HTTPS with a Sigstore attestation for the archive digest (`gh api repos/figaro-protocol/Figaro/attestations/sha256:ed062919457ce085b9d4b24d5a00c7ef8a166fe095574a688d9d2e78ae21a0ba` returns one attestation). | Site: the same HTTP check as OSPS-BR-03.01. |
| OSPS-BR-04.01 | 2, 3 | Each official release carries a log of its functional and security changes. | Partly met | `CHANGELOG.md` has dated sections for `v0.1.0`, `v0.2.0`, `sdk-0.1.1` and `sdk-0.1.2`. It has none for `sdk-0.1.0` or `sdk-0.2.0`. `.github/workflows/sequencer-release.yml` refuses a relay release with no dated section, and its notes link the change log. The site has no log. | Write a dated section for `sdk-0.1.0` and one for `sdk-0.2.0`, whose entries sit under `[Unreleased]`. |
| OSPS-BR-05.01 | 2, 3 | The build and release pipelines take in dependencies with standard tools. | Met | `npm ci --workspace sdk` (`.github/workflows/sdk-release.yml`); `cargo build --release --locked` (the relay release notes); `foundry.lock` and `.gitmodules` for Solidity; `.github/dependabot.yml`. | Nothing. Scorecard Pinned-Dependencies 8 names the npm install step of `.github/workflows/sdk-release.yml` (`npm install -g npm@11.21.0`, a version without a hash), which is a hardening point. |
| OSPS-BR-06.01 | 2, 3 | Each official release is signed, or is listed, with each asset's hash, in a signed list. | Partly met | SDK 0.2.0: SLSA provenance and a registry signature (`npm view @figaro-protocol/sdk@0.2.0 dist`). Relay `v0.2.0`: a Sigstore build-provenance attestation for the archive (the `actions/attest-build-provenance` step of `.github/workflows/sequencer-release.yml`, and the attestation API read above), with a `.sha256` file. Site: the `attest` job of `.github/workflows/site-export.yml` attests a deterministic archive of the export and keeps its bundle; `gh attestation verify` accepts the archive of run 50540120952. The relay's bundle is attached to its release as `<package>.attestation.jsonl` (`.github/workflows/sequencer-release.yml`, step "Keep the attestation bundle"; no release made since the change). | Name, in this row, the first relay release with the bundle attached, read `gh attestation verify` for it, and set this row to Met. The site's build that is uploaded carries other settings than the attested one (`docs/SITE_RELEASE_CHECK.md` § "What this does not show"). Scorecard Signed-Releases reads 0 until a release carries a signature file. |
| OSPS-BR-07.01 | 1 | The project prevents secrets and credentials from entering version control unencrypted. | Met | `gh api repos/figaro-protocol/Figaro --jq .security_and_analysis` (owner): secret scanning and push protection are enabled. `.gitignore` ignores `.env` files. `gh api 'repos/figaro-protocol/Figaro/secret-scanning/alerts?state=open'` (owner) returns no alert. | Nothing. |
| OSPS-BR-07.02 | 3 | A written policy says how the project's secrets are stored, reached and rotated. | Met | `SECURITY.md` § "Secrets" lists the three repository secrets that are set (`.github/workflows/monitor.yml`, `.github/workflows/estate-snapshot.yml`) and the six that `.github/workflows/walkaway-dispatch.yml` names and that are not set, where each is stored, who holds it, and when it is replaced. A search of `.github/` for `secrets.` finds those nine and no other. | Nothing. |

#### Documentation (DO)

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| OSPS-DO-01.01 | 1, 2, 3 | Once released, the documentation guides a user through every basic function. | Met | The builders' manual in `docs-site/site/` (`start-here/`, `building/`, `protocol/`, `verification/`); `sdk/README.md`; `prover/sequencer/README.md`. | Nothing. |
| OSPS-DO-02.01 | 1, 2, 3 | Once released, the documentation says how to report a defect. | Met | `SUPPORT.md` § "Asking"; the bug form `.github/ISSUE_TEMPLATE/bug_report.md`; `SECURITY.md` § "Reporting a vulnerability" for vulnerabilities. | Nothing. |
| OSPS-DO-03.01 | 3 | The documentation tells a user how to check that a release asset is intact and authentic. | Partly met | SDK: `sdk/README.md` § "Versioning" (`npm audit signatures`). Relay: the release notes give `shasum -a 256 -c` and `gh attestation verify` (`gh release view v0.2.0 --json assets,body`). Site: `docs/SITE_RELEASE_CHECK.md` gives the checksum, the `gh attestation verify` command and the rebuild-and-compare steps ; on 2026-12-19 the first two, and the comparison of the file list, passed for run 50540120952. | Run the rebuild on a reader's machine, then set this row to Met. |
| OSPS-DO-03.02 | 3 | The documentation tells a user how to check who or what built a release. | Met | SDK: the provenance names the repository and workflow (the header comment of `.github/workflows/sdk-release.yml`, `sdk/README.md` § "Versioning"). Relay: `gh attestation verify … --repo figaro-protocol/Figaro` in the release notes. Site: `docs/SITE_RELEASE_CHECK.md` § "Check a release of the site": `gh attestation verify site-export.tar.gz --repo figaro-protocol/Figaro` names the repository, commit and workflow run; it did for run 50540120952 on 2026-12-19. | Nothing. |
| OSPS-DO-04.01 | 3 | The documentation states the scope and length of support for each release. | Met | `SUPPORT.md` § "What each release receives" states it for each artifact: a deployed contract is never patched and a fix is a new address in `deployments/<chainId>.json`; only the latest release of the SDK and of the relay receives fixes; one version of the site is live. The contract's side rests on the NatSpec of `FigaroCore` (`src/core/kernel/FigaroCore.sol`) and `SECURITY.md` § "Incident response". | Nothing. |
| OSPS-DO-05.01 | 3 | The documentation states when a release stops receiving security updates. | Met | `SUPPORT.md` § "What each release receives": a deployed contract receives no update at any time, and an SDK or relay release stops receiving fixes on the day the next one is published. | Nothing. |
| OSPS-DO-06.01 | 2, 3 | Once released, the documentation says how the project chooses, obtains and tracks its dependencies. | Met | `CONTRIBUTING.md` § "Dependencies" gives the rule for adding a dependency, the lockfiles, the license checks and the audits, and how an advisory is set aside. `.github/dependabot.yml`, `.github/workflows/supply-chain.yml` and `prover/.cargo/audit.toml` hold the settings it names. | Nothing.
| OSPS-DO-07.01 | 2, 3 | The documentation says how to build the software, with the libraries and tools it needs. | Met | `CONTRIBUTING.md` § "Quickstart (local dev)"; `docs/AUDITOR_HANDOVER.md` § "Build"; the relay release notes give the exact toolchains and command. | Nothing. |

#### Governance (GV)

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| OSPS-GV-01.01 | 2, 3 | The documentation lists the members who can reach sensitive resources. | Partly met | `CONTRIBUTING.md` § "Maintainership" and `.github/CODEOWNERS:3` name the single maintainer, which matches the collaborator list and `gh api orgs/figaro-protocol/members` (owner). | No document says who holds the npm scope, the site upload, the release signing identity, the deploy keys or the treasury wallet's keys. The project has not published that list. |
| OSPS-GV-01.02 | 2, 3 | The documentation describes the roles and duties of project members. | Met | `CONTRIBUTING.md` § "Maintainership": one maintainer who rules on scope, architecture and merges; contributors open pull requests. | Nothing while there is one maintainer. |
| OSPS-GV-02.01 | 1, 2, 3 | The project has a public place to discuss proposed changes and problems in use. | Met | `gh repo view figaro-protocol/Figaro --json hasIssuesEnabled` returns `true`. `SUPPORT.md` § "Asking". | Discussions are off (`has_discussions: false`), and `SUPPORT.md` § "Asking" falls back to issues, so nothing is missing. |
| OSPS-GV-03.01 | 1, 2, 3 | The documentation explains how to contribute, or says contributions are not accepted. | Met | `CONTRIBUTING.md` § "Maintainership": outside pull requests are welcome, and the maintainer reviews them. | Nothing. |
| OSPS-GV-03.02 | 2, 3 | A contributor's guide states what an acceptable contribution must meet. | Met | `CONTRIBUTING.md` § "Tests and CI" (the tests to run, tests added for changed behavior) and § "Commit & PR checklist" with § "Code style & linting" (the commit and pull request checklist and style). | Nothing. |
| OSPS-GV-04.01 | 3 | A written policy says collaborators are reviewed before they get raised permissions. | Met | `CONTRIBUTING.md` § "Collaborators": a collaborator is reviewed on its work before it gets raised permissions, one permission at a time, each raise recorded. | Nothing.

#### Legal (LE)

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| OSPS-LE-01.01 | 2, 3 | The version control system makes every contributor assert on every commit that it may legally contribute. | Not met | `gh api repos/figaro-protocol/Figaro --jq .web_commit_signoff_required` and the same field of `gh api orgs/figaro-protocol` return `false`. No DCO check or sign-off rule appears in `CONTRIBUTING.md` or `.github/`. | Require a sign-off on every commit (the DCO) and check it in CI, or use a contributor agreement. The project has not decided this. |
| OSPS-LE-02.01 | 1, 2, 3 | The source code's license meets the OSI or the FSF definition. | Met | `LICENSE:1` (MIT); `gh repo view figaro-protocol/Figaro --json licenseInfo` returns `MIT`. | Nothing. |
| OSPS-LE-02.02 | 1, 2, 3 | The released assets' license meets the OSI or the FSF definition. | Met | SDK: `npm view @figaro-protocol/sdk@0.2.0 license` returns `MIT`. Relay and proof program: `license = "MIT"` in `prover/Cargo.toml`, `prover/sequencer/Cargo.toml`, `prover/program/Cargo.toml`. Site: built from the MIT tree. | Nothing. |
| OSPS-LE-03.01 | 1, 2, 3 | The source code's license lives in a LICENSE or COPYING file or folder of the repository. | Met | `LICENSE` at the root; `sdk/LICENSE`. | Nothing. |
| OSPS-LE-03.02 | 1, 2, 3 | Each released asset ships with its license, in its source or in a LICENSE file beside it. | Partly met | SDK: the 0.2.0 tarball holds `package/LICENSE` (`npm pack @figaro-protocol/sdk@0.2.0`, then `tar tzf` on the tarball). Relay: the archive of release `v0.2.0` holds only `sequencer` and `README.md`; the step "Package artifact" of `.github/workflows/sequencer-release.yml` copies `LICENSE` into the archive of every later release. GitHub's source archive of the tag carries `LICENSE`. Site: the export scored holds no license file; `frontend/scripts/export-licence.mjs`, the last postbuild step of `frontend/package.json`, now copies `LICENSE` into every export. | The relay's row and the site's read Met at the next release and the next upload. |

#### Quality (QA)

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| OSPS-QA-01.01 | 1, 2, 3 | The source repository is publicly readable at a fixed address. | Met | `gh repo view figaro-protocol/Figaro --json visibility` returns `PUBLIC`; at https://github.com/figaro-protocol/Figaro. | Nothing. |
| OSPS-QA-01.02 | 1, 2, 3 | The version control system keeps a public history of every change, of who made it and of when. | Met | Public git history; the branch-protection read forbids force pushes to `main`. | A moved tag rewrites what a release name points to; see OSPS-BR-02.01. |
| OSPS-QA-02.01 | 1, 2, 3 | The repository holds a dependency list for the direct dependencies of each package manager. | Met | `package-lock.json`, `frontend/package-lock.json`, `docs-site/package-lock.json`, `prover/Cargo.lock`, `foundry.lock`, `.gitmodules`. The SDK is a workspace of the root lockfile (`.github/dependabot.yml`). | Nothing. |
| OSPS-QA-02.02 | 3 | Every compiled released asset ships with a software bill of materials. | Not met | No SBOM attached to release `v0.2.0` (`gh release view v0.2.0 --json assets,body`). | The step "Software bill of materials" of `.github/workflows/sequencer-release.yml` writes a CycloneDX file beside each relay archive, attests it and attaches it to the release; the same step of `.github/workflows/sdk-release.yml` ships its CycloneDX file in the SDK tarball. Neither has run: the row is Met at the next release of each. |
| OSPS-QA-03.01 | 2, 3 | A commit reaches the primary branch only when its status checks pass, or someone overrides them by hand. | Met | The branch-protection read, on 2026-12-19: 17 checks are required, with `enforce_admins` true and `strict: false`. `tests gate` waits for whichever of the Foundry, SDK, Frontend, Prover and Docs Site CI runs the pull request started (`.github/workflows/tests-gate.yml`), and `devnet-e2e gate` for the devnet suite. With `strict: false` a pull request merges without a run on the newest `main`, so a push run on `main` can still fail after a merge. | Nothing for this row. |
| OSPS-QA-04.01 | 1, 2, 3 | A project with several repositories lists the codebases that belong to it. | Met | Every released artifact is built from this one repository. `gh repo list figaro-protocol --json name,isArchived,visibility` shows a second public repository, `figaro-v1`, archived, and `README.md` § "What this repository contains" names it as the first version, kept for its history. | Nothing. |
| OSPS-QA-04.02 | 3 | When a release spans several repositories, each meets rules as strict as the primary one. | N/A | Every release is built from one repository. The submodules in `.gitmodules` are third-party dependencies. | Nothing. |
| OSPS-QA-05.01 | 1, 2, 3 | The repository holds no generated executable artifacts. | Met | No compiled binaries: Scorecard Binary-Artifacts 10. TypeDoc's generated JavaScript is not tracked: `frontend/public/sdk-api/` is ignored (`frontend/.gitignore`), and the frontend's `prebuild` and the docs-site CI step write it with `npm --prefix sdk run docs`. The typedoc step of `.github/workflows/sdk-ci.yml` fails when a page of it is tracked (`git ls-files frontend/public/sdk-api` is empty). | None. |
| OSPS-QA-05.02 | 1, 2, 3 | The repository holds no binary artifacts that cannot be reviewed. | Met | The tracked binary files are 4 fonts, 2 PDFs and 1 PNG (search over `git ls-files`), each of which a reader can open. TypeDoc's generated JavaScript is no longer tracked (OSPS-QA-05.01). | None. |
| OSPS-QA-06.01 | 2, 3 | Before a commit is accepted, CI runs at least one automated test suite. | Met | Scorecard CI-Tests: 19 of 19 merged pull requests checked by CI (run 46467648256). The required gate, the `gate` job of `.github/workflows/devnet-e2e-ci.yml`, fails when a needed test job fails. | When a pull request touches no watched path, the gate passes with no suite run (the header comment of `.github/workflows/devnet-e2e-ci.yml`), while the other workflows still run. |
| OSPS-QA-06.02 | 3 | The documentation says when and how the tests run. | Not proven | `CONTRIBUTING.md` § "Tests and CI"; `docs/VERIFICATION_MAP.md` § 0 (each layer's CI job); each workflow's own header in `.github/workflows/`. | A reviewer must read them against this requirement. |
| OSPS-QA-06.03 | 3 | A written policy says major changes add or update automated tests. | Met | `CONTRIBUTING.md` § "Tests and CI": "Add tests for any behavior you change." | Nothing. |
| OSPS-QA-07.01 | 3 | A change to the primary branch needs approval from a person other than the one who wrote it. | Not met | The branch-protection read: `required_approving_review_count` is 0. Scorecard Code-Review: 0 of 19 changesets approved. | Not reachable with one maintainer. |

#### Security Assessment (SA)

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| OSPS-SA-01.01 | 2, 3 | Once released, the design documentation shows every actor in the system and every action it takes. | Met | `docs/AUDITOR_HANDOVER.md` § "The system on one page" and § "Actors, privileges and external dependencies"; the immutables each contract's constructor sets in `src/`. | Nothing. |
| OSPS-SA-02.01 | 2, 3 | Once released, the documentation describes every external software interface of the released assets. | Met | Contracts: the NatSpec of `src/` and the ABIs in `abi/`. SDK: `sdk/README.md` and the API reference in `frontend/public/sdk-api/`. Relay: `prover/sequencer/README.md` § "HTTP API". | Nothing. |
| OSPS-SA-03.01 | 2, 3 | Once released, the project has assessed which security problems are most likely and most harmful. | Met | `docs/AUDITOR_HANDOVER.md` § "Review goals and areas of concern" and § "Accepted risks and known limitations"; `docs/VERIFICATION_MAP.md` § 16 (layer by layer). | `docs/VERIFICATION_MAP.md` § 16.2 and § 16.3 hold one blind agent audit of the registries and one of the designer rewards, at `a438456ce`, each made by one agent. No agent audit has yet read the data layer or the SDK as its scope. |
| OSPS-SA-03.02 | 3 | Once released, the project has a threat model and an analysis of its attack surface. | Partly met | The areas of concern in `docs/AUDITOR_HANDOVER.md` § "Review goals and areas of concern" and the outside dependencies at `docs/VERIFICATION_MAP.md` § 15 cover the contracts. The threat model is `docs/THREAT_MODEL.md`, across the released artifacts: the contracts, the SDK, the site and the relay's host. The SDK's and the site's entry points are reached only through their threat rows. | List the SDK's exported entry points and the site's routes as an attack surface. |

#### Vulnerability Management (VM)

| Id | Level | Requirement in your own words | Status | Evidence | What is left |
|---|---|---|---|---|---|
| OSPS-VM-01.01 | 2, 3 | The documentation holds a coordinated disclosure policy with a clear time to respond. | Partly met | `SECURITY.md` § "Reporting a vulnerability" gives the policy and the channels. § "Reporting a vulnerability" promises no time to respond and says why: no contract can be paused, upgraded or patched, so no report waits on a fix deployed in private, and what follows a confirmed report is the public advisory of § "Incident response". The row's time to respond is therefore not stated, by decision. | Nothing: a stated time would promise a duty no one holds. |
| OSPS-VM-02.01 | 1 | The documentation names security contacts. | Met | `SECURITY.md` § "Reporting a vulnerability" (private reporting, and an e-mail address). | Nothing. |
| OSPS-VM-03.01 | 2, 3 | The documentation gives a private way to report a vulnerability straight to the security contacts. | Met | `SECURITY.md` § "Reporting a vulnerability"; `gh api repos/figaro-protocol/Figaro/private-vulnerability-reporting` returns `enabled: true`. | Nothing. |
| OSPS-VM-04.01 | 2, 3 | The project publishes data about the vulnerabilities it has found. | Partly met | `SECURITY.md` § "Incident response" promises advisories. `gh api 'repos/figaro-protocol/Figaro/security-advisories?state=published'` returned an empty list on 2026-12-19. `docs/VERIFICATION_MAP.md` § 16.1 names fixed findings by commit. | Publish an advisory for each finding of the agent audits that was a vulnerability, or say that none was. |
| OSPS-VM-04.02 | 3 | Vulnerabilities in dependencies that do not affect the project are recorded in a VEX document. | Met | `vex/` holds one OpenVEX document for each advisory set aside. The `openvex` job of `.github/workflows/supply-chain.yml` (`scripts/check-openvex.mjs`) fails when a set-aside entry has no document, or a document no entry. | None. |
| OSPS-VM-05.01 | 3 | A written policy sets the threshold for fixing dependency findings on vulnerabilities and licenses. | Met | `CONTRIBUTING.md` § "Dependencies" and § "Findings before a release" state the thresholds and the licenses accepted. The checks behind them: npm production dependencies fail at high, docs-site's included (the npm audit steps of `.github/workflows/guards-ci.yml`); OSV-Scanner fails on any advisory in any lockfile not set aside in the `osv-scanner.toml` beside it (§ "The OSV scan"); `cargo deny` checks advisories and licenses (`.github/workflows/supply-chain.yml`). | None. |
| OSPS-VM-05.02 | 3 | A written policy says dependency findings are dealt with before any release. | Met | `CONTRIBUTING.md` § "Findings before a release" states the rule. `.github/workflows/sdk-release.yml` runs `npm audit --omit=dev --audit-level=high` before it publishes, and `sequencer-release.yml` runs `cargo audit` in a job its publish job needs. | None. |
| OSPS-VM-05.03 | 3 | Every change is checked automatically for malicious or vulnerable dependencies and blocked on a violation, unless suppressed with a reason. | Met | The audits run on every push and pull request: Dependency Audit CI 47182920597 and Supply Chain CI 47182920436, both on `65b5efca5`. Suppressions carry reasons (`prover/.cargo/audit.toml`, `prover/deny.toml`, the `osv-scanner.toml` beside each lockfile; `frontend/.audit-ignore.json` is empty). `npm audit`, `cargo audit`, `cargo deny`, OSV-Scanner, the SP1 advisories and the license check are required checks (the branch-protection read, 2026-12-19), so a red audit blocks a merge. § "The OSV scan" lists what is set aside, and the `osv-scanner` job of `.github/workflows/supply-chain.yml` fails on any new one. | None. |
| OSPS-VM-06.01 | 3 | A written policy sets the threshold for fixing static-analysis findings. | Met | Slither: High and Medium results must match a written triage or the job fails (`docs/AUDITOR_HANDOVER.md` § "Static analysis"). zizmor and CodeQL: `CONTRIBUTING.md` § "Findings before a release", items 3 and 4. | None. |
| OSPS-VM-06.02 | 3 | Every change is checked automatically for security weaknesses and blocked on a violation, unless suppressed with a reason. | Met | CodeQL runs on every push and pull request (CodeQL 47182920518 on `65b5efca5`; Scorecard SAST 10). Slither runs in `foundry-ci`. `zizmor` fails a change on a finding of medium severity or above, and none stands (`docs/VERIFICATION_MAP.md` § 14). CodeQL and zizmor are required checks, and `foundry-ci` is one `tests gate` waits for (the branch-protection read, 2026-12-19). | None. |

#### Facts the scoring found beside the rows

1. The npm SDK 0.2.0 was published from `15eaf918d` (`npm view @figaro-protocol/sdk@0.2.0 gitHead`). Its tarball has no `KEY_REGISTRY_ABI`, while `sdk/src/abis.ts` on `main` has it. `sdk/package.json` still says `0.2.0`.
2. `docs/VERIFICATION_MAP.md` § 15 says no check shows that the published SDK equals a build of its commit. The npm provenance ties the tarball to the commit and the workflow, but no run of the workflow that rebuilds and compares it (`.github/workflows/sdk-tarball-check.yml`) is recorded.
