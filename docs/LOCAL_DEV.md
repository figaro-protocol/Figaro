# Local Development

Everything needed to run, test, and deploy Figaro locally. This file holds the
commands, env vars, and service/script inventories. The maintainers'
pre-commit guard battery (private tooling) checks env-var and deploy-script
drift against this file.

---

## Commands

```bash
# --- Contracts (Foundry) — --via-ir required; default profile fails on stack depth ---
git clone --recurse-submodules <repo> && cd Figaro   # or: forge install (four lib/ submodules, pinned in foundry.lock)
foundryup --version v1.5.1                           # the version CI pins (.github/workflows/foundry-ci.yml)
forge build --via-ir
forge test --via-ir

# --- Symbolic / formal / fuzz ---
./scripts/test-halmos.sh      # Halmos symbolic execution (z3), 39 properties in 6 passes. Prereq: brew install z3 && pipx install halmos
./scripts/test-echidna.sh     # Echidna property fuzzing.       Prereq: brew install echidna
./scripts/test-tla.sh         # TLA+ (70 invariants and 5 action properties / 5 models — see formal/README.md). Prereq: Java 11+ and a one-time manual `tla2tools.jar` download into `formal/` (the script prints the curl and exits if absent)
(cd formal/lean && lake build) # Lean 4 equilibrium proof (see formal/lean/). Prereq: elan (curl elan.lean-lang.org); toolchain auto-pinned
./scripts/test-certora.sh     # Certora (paid cloud). Prereq: pip install certora-cli ; export CERTORAKEY=...
./scripts/test-certora-mutants.sh # Certora, the mutation check of the two batch specs (seven cloud jobs; same prereqs)
                              #   Prelude: the maintainers' pre-commit guard battery gates
                              #   certora/token-ops.inventory against every ERC20 token-moving
                              #   call site in production src/.
./scripts/test-cross-impl-fuzz.sh  # Differential fuzz under one seed: FigaroCore vs its mirror; agreement tree, three legs
                              #   (args: [seed] [steps]; FUZZ_ROUNDS=n for n consecutive seeds).
# --- Mutation runs and the test-first proof (maintainer-side; each holds .mewt.lock and prints the gate layers the change re-runs) ---
./scripts/mewt-run.sh <target.sol> [log]            # mewt over one Solidity contract, detached
./scripts/cargo-mutants-run.sh <crate> [log] [args] # cargo-mutants over figaro-kernel, in place, detached (MUTANTS_DRY_RUN=1 prints the command)
bash scripts/check-red-on-parent.sh [<commit>]      # the change's new tests fail on src/ before it (a `Red-on-parent:` trailer in the message runs it at commit-msg)
cd prover && cargo test       # Rust prover workspace. Prereq: SP1 toolchain (cargo prove); without it,
                              #   cargo test -p figaro-kernel (the host-only crate, = prover-ci).

# Direct Halmos invocation (single contract)
FOUNDRY_PROFILE=halmos halmos --contract HalmosFigaroCore \
  --solver-timeout-assertion 5m --solver z3

# --- Frontend ---
cd frontend && npm run dev               # Dev server
cd frontend && npm run type-check
cd frontend && npx vitest run            # UI logic — component + unit tier
cd frontend && npm run check:paper-pdfs  # after a build: every paper PDF's text layer keeps each inline formula in its sentence (pypdf, python3 -I)
cd frontend && npm run test:e2e:mobile   # responsive/viewport chrome
cd frontend && npm run test:e2e:devnet   # e2e — real UI against Anvil + contracts
cd frontend && E2E_CHAIN=sepolia SMOKE_SELLER_KEY=0x… SMOKE_BUYER_KEY=0x… npx playwright test --project=sepolia   # the Sepolia smoke (funded keys; the projects are in frontend/playwright.config.ts)
cd frontend && npm run estate:crawl      # whole-estate residue/vocab sweep (scripts/estate-crawl.mjs): every sitemap route + machine text (/llms.txt, index.txt, /_headers) + ALL pinned contentURIs from the two registries (KeyRegistry, every kind, and MembersRegistry); read-only, exit 1 on any hit; ESTATE_SKIP_PINS=1 for site-only
                                         #   crawls the LIVE deployed site by default (ESTATE_SITE_URL overrides) — no local webServer involved.

# --- SDK ---
cd sdk && npm test
cd sdk && npm run build                  # tsc → dist/
cd sdk && npm run lint                   # tsc --noEmit

# --- Deploy to local Anvil ---
./scripts/devup.sh                       # ⭐ one-shot, idempotent: clean-rebuilds sdk/dist, ensures Anvil + IPFS, deploys the protocol; on an already-deployed chain it re-runs the deploy's genesis population (clauses, agreements, reference assemblies — a key already bound is skipped). "Already deployed" is the devnet preflight passing (frontend/scripts/verify-devnet-deployment.mjs), which also requires an OPEN accrual: the devnet runs the 256 half-year reward periods of every public network, and each run of the rewards spec advances the chain's clock by the seasoning and past the open period's end, so once the clock passes the end of the last period every usage recording reverts AccrualClosed and the usage specs fail — the preflight refuses that chain and devup redeploys it
./scripts/devdown.sh                     # the inverse: stops Anvil + Kubo (and ONLY those). KEEP_IPFS=1 leaves Kubo pinning
./scripts/devnet-payout-routing.sh       # a separate step: deploys a payout-routing stand-in with Disperse's interface (src/mocks/MockDisperse.sol) on the devnet and prints its address, for a person to name in the payout panel of a resolved order it sold. The app names no payout-routing contract: the seller sets it in its own browser, one per chain (frontend/lib/composability/payoutRoutingSetting.ts). Writes no deployment record or env file; refuses any chain but a local 31337
# …or the individual steps it wraps:
./scripts/deploy-local.sh                # deploys the stack AND pins+anchors clauses, then each reference assembly's distinct agreements (one stake each; a key already registered is skipped), then the assemblies, the MockERC20 standing for their ZERO_ADDRESS currency — the Sepolia genesis on a devnet, registered by anvil[0]; no member. Self-sufficient
node scripts/check-release-revision.mjs <full sha>   # the release-revision check (or RELEASE_COMMIT=<sha>): prints the release sha, HEAD's sha and the paths compared; exits 1 unless the tree is clean in those paths and `git diff --stat <sha> HEAD` prints nothing over src prover certora formal test script lib foundry.toml remappings.txt scripts/prover-box (`COMPARED` in `scripts/check-release-revision.mjs`). A missing sha refuses. The deploy wrappers, fork-rehearsal.sh and prover-box/build-guest.sh run it first
./scripts/deploy-mainnet.sh              # MAINNET wrapper for script/DeployMainnet.s.sol — refuses without RELEASE_COMMIT passing the release-revision check (written to the deployment record as releaseCommit) + MAINNET_DEPLOY_CONFIRM=yes + all env vars + chain-id 1 read-back; it refuses a verification key that the checkout's release relay does not print or the expectations file does not state, starts the rewards schedule at the chain's time, and derives and creates the treasury's Safe; it signs on a Ledger: DEPLOYER_ADDRESS=<the deployer's address> and DEPLOYER_LEDGER_HD_PATH=<its account on the device, default m/44'/60'/0'/0/0>, passed to forge as `--ledger --hd-paths <path> --sender <address>` and used for the Safe's creation (`cast send --ledger`); before the first transaction it reads the device's address at that path and refuses when the device does not answer, when that address is not DEPLOYER_ADDRESS, when the expectations file (EXPECTED_FILE, default deployments/<chainId>.expected.json) is missing, when it states another `wallets.deployer`, and when it states none while its `treasurySafe.owners` lists the deployer (a file that names no deployer and no such owner asks nothing more); it refuses a PRIVATE_KEY in the environment and a `.env` forge would load that defines PRIVATE_KEY, and it treats an empty PRIVATE_KEY as unset; only a local node signs otherwise: an RPC host of 127.0.0.1, localhost or ::1 whose node answers chain 31337 or Anvil's own method, where PRIVATE_KEY signs, or DEPLOYER_ADDRESS alone has the node sign as that address (`--unlocked --sender <address>`, the fork rehearsal) (`choose_signer`, `select_signer` and `confirm_signer` in `scripts/deploy-common.sh`); never run casually
./scripts/deploy-sepolia.sh              # SEPOLIA wrapper for script/DeploySepolia.s.sol — the same guards, from the one shared file `scripts/deploy-common.sh` (RELEASE_COMMIT, in every mode + SEPOLIA_DEPLOY_CONFIRM=yes + chain-id 11155111 read-back; with DEPLOY_CHAIN_ID=560048 it deploys to Hoodi under HOODI_DEPLOY_CONFIRM=yes, with no swap coordinator, since no SwapRouter02 stands there; wherever SWAP_ROUTER is set it refuses before any transaction while PERMIT2 or SWAP_ROUTER holds no code on the chain; the record names only what the deploy deployed, and the signer policy's endpoint comes from POLICY_RPC_URL or the published policy, never from RPC_URL; the same verification key, schedule and Safe steps, the same signer and its refusals (a Ledger under DEPLOYER_ADDRESS and DEPLOYER_LEDGER_HD_PATH off a local node), and the same read-back of every wiring before the record is written); SKIP_VERIFY=1 for the Anvil-fork rehearsal only; FORGE_GAS_MULTIPLIER=<percent> widens forge's gas limits when the live chain's fork charges more for a creation than forge's own simulation (Glamsterdam on Sepolia: 200 lands what 130 ran out of gas on); the same knob on deploy-mainnet.sh and deploy-swap-coordinator.sh. Both wrappers write the deployment record first and verify after it (scripts/verify-etherscan.mjs), so a failed verification leaves the deployment record; VERIFY_ONLY=1 verifies every contract the deployment record names and sends no transaction; RECORD_DIR names where the deployment record is written; deploy-mainnet.sh takes SKIP_VERIFY=1 for its fork rehearsal too
node scripts/verify-etherscan.mjs deployments/<chainId>.json [--dry-run]   # verifies every contract the record names on Etherscan's multichain API (one endpoint and key, the record's chain id picks the chain), each with the constructor arguments read from forge's broadcast file past the compiled creation code (a build that does not reproduce it is refused); compiler settings from each artifact; ETHERSCAN_API_KEY
RELEASE_COMMIT=<full sha> FORK_URL=<keyed RPC> ./scripts/fork-rehearsal.sh   # RELEASE_READINESS Task 13 rule 2: the release-revision check first, then an Anvil fork of the chain FORK_URL answers for, the chain's own wrapper (SKIP_VERIFY=1, deployment record under REHEARSAL_DIR), check-deployment before the seeding (only the registrations may fail), the seeding in the plan's order, check-deployment after (must exit 0); with FOUNDER_LEDGER_HD_PATH the real devices sign, without it IMPERSONATE=1 has the fork sign for each wallet the plan names at its real address, and for the vault the fork impersonates as many of the owners the Safe itself names as its threshold needs, the founder first (a key in VAULT_OWNER_KEYS that is not an owner, such as the throwaway deploy key, is left out with a line that says so)
RPC_URL=… scripts/seed/seed.sh <plan|fund-vault|vault-clauses|founder [design…]|member <file>|delegation>   # the genesis seeding on any chain: the record, the plan (deployments/<chainId>.expected.json § registrations — clauses, agreements, processDesigns, processDesignToken, members) and the chain id are inputs; each signer's address is compared with the plan's before anything is sent; the DAO's profile registers from its operator EOA (DAO_OPERATOR_KEY), never the vault
node scripts/propose-gas-constants.mjs deployments/<chainId>.json   # reads the record's FigaroCore receipts (resolveProcess at N=1 and N=2, sub-order and root commit()) and proposes RESOLVE_GAS_PER_ORDER, RESOLVE_FIXED_OVERHEAD and COMMIT_GAS_PER_ORDER beside the tree's values; lists each settleBatch receipt with what it published, for the relay's plan; changes no file
node scripts/gamma-point.mjs deployments/<chainId>.expected.json [--rpc URL] [--record PATH] [--priority-gas-price WEI] [--json]   # the cost of one fabricated count under the tally: the gas of a first count and of a further seller's from prover/sequencer/src/gas.rs at the chain's present gas price, and the member stake and the design stake with the least time each is held (the seasoning from the expectations file, checked against script/DeployBase.s.sol and the deployed UsageCounter); their time value is left out, since no rate of return is in the repository; sends nothing; RELEASE_READINESS Task 3
node --test scripts/test-verify-etherscan.mjs scripts/test-check-deployment-registrars.mjs scripts/test-check-deployment-members.mjs scripts/test-check-deployment-fingerprint.mjs scripts/test-check-deployment-held-values.mjs scripts/test-reclaim-stakes.mjs scripts/test-propose-gas-constants.mjs scripts/test-check-release-revision.mjs scripts/test-safe-treasury.mjs scripts/test-gamma-point.mjs scripts/test-broadcast-addresses.mjs scripts/test-deploy-chains.mjs scripts/test-deploy-signer.mjs scripts/test-url-host.mjs   # the deploy tooling's own tests (no chain; the SDK built); bash scripts/prover-box/test-checkout-release.sh holds the box's release checkout; bash scripts/test-write-signer-policy.sh holds the deploy wrappers' signer-policy step
node --test scripts/test-safe-treasury-chain.mjs   # the treasury Safe's on-chain paths (scripts/safe-treasury.mjs address, ensure and check; a vault transfer through vaultExecute) on an Anvil node it starts on a free port and stops, with Safe v1.4.1's code from scripts/fixtures/safe-runtime-code-1.4.1.json; Anvil on the PATH, no network
./scripts/deploy-swap-coordinator.sh     # deploy WitnessSwapAndCommitCoordinator ALONE onto a LIVE public stack (script/DeploySwapCoordinator.s.sol): FIGARO_CORE from the chain's record, PERMIT2 canonical, SWAP_ROUTER = Uniswap SwapRouter02 probed by BEHAVIOR (factory()/WETH9() must be contracts); merges the three addresses into deployments/<chainId>.json; signs as the stack wrappers do, with the same refusals, and reads the deployer from deployments/<chainId>.expected.json (a Ledger under DEPLOYER_ADDRESS and DEPLOYER_LEDGER_HD_PATH off a local node; PRIVATE_KEY, or DEPLOYER_ADDRESS signed by the node, on one); SKIP_VERIFY=1 = fork rehearsal (record diverted).
node scripts/check-deployment.mjs <record.json> deployments/<chainId>.expected.json [--artifacts out]   # what must hold on chain after the deploy and the genesis registration, written before them; deploy-local.sh runs it on devnet; a null expectation (undecided) fails; it reads who registered each clause, agreement, assembly and member profile the plan names (IPFS_GATEWAY_URL also compares each pinned profile with its file in members/, and reads every registered clause spec so each value its block.checkout.heldValues hint names for the chain is checked held; unset, that check fails as not read; heldValuesAbsent in the expectations states a value the chain lacks)
node scripts/reclaim-stakes.mjs <record.json> [--wallet <address>] [--send]   # what one wallet staked in the record's registries, read from the chain (each registry's shape read from its code), and the withdrawals that return it; a dry run by default, --send sends what the contracts allow now; the signer is RECLAIM_LEDGER_HD_PATH or RECLAIM_PRIVATE_KEY from the environment, never a file
node scripts/check-licence.mjs           # fails unless every LICENSE is the MIT text and no package.json or Cargo.toml declares another license; prints each file it read (a plain script anyone can run, not a guard)
./scripts/check-sp1-gateway-route.sh     # both wrappers' Guard 4 (also standalone): SP1_VERIFIER_GATEWAY must ROUTE the proof form (SP1_PROOF_MODE groth16|plonk) for the sp1-sdk version prover/Cargo.lock pins — read live from the gateway + Succinct's sp1-contracts; fails closed offline; prints the routed verifier as SP1_VERIFIER, which the wrappers export and the scripts bind (the contract refuses a gateway)

# --- Public site export (the direct upload's file tree) ---
# The maintainers' private site-build script runs these four steps in order on a clean
# checkout of a named commit already on origin/main (a temporary git worktree, every
# package installed with `npm ci` from its lockfile), stops at the first failure, and
# copies the export into frontend/out/, the one tree a direct upload ships.
# After the upload, the private probe reads the new deployment's own address
# (https://<id>.figaro-protocol.pages.dev, never the domain, which the edge cache can hide behind)
# and passes only when its pages match frontend/out byte for byte.
cd frontend && env -u NEXT_DISTDIR -u FIGARO_ALLOW_TEST_HELPERS npm run build   # the site's static export → frontend/out/ (NEXT_DISTDIR unset, so the export lands in out/); its postbuild writes each paper's PDF beside its page and fails without Tectonic (§ "Paper PDFs"); a public-network build also sets NEXT_PUBLIC_CHAIN and the record's addresses, and no pinning key (§ Environment variables)
cd docs-site && npm run build            # the docs-site's static export → docs-site/out/ (basePath /docs; prebuild assembles the content)
rm -rf frontend/out/docs && cp -R docs-site/out frontend/out/docs   # the docs-site under the site's /docs: docs-site/out/index.html is served at /docs/
node scripts/check-export-no-personal-info.mjs frontend/out   # refuses the upload if the export carries an email, a private-list name outside a citation, or a token whose decoded JSON holds a personal field; the testnet pinning key passes only while robots.txt disallows every crawler (RELEASE_READINESS § "Public on testnet", item 5)
```

Each harness's inventory is its runner's header and its files: `scripts/test-*.sh`, `formal/README.md`,
`frontend/playwright.config.ts`, `sdk/vitest.chain.config.ts`. What each holds is `VERIFICATION_MAP.md`.

## Browser tests

**What e2e means.** An e2e test acts through the UI, the action travels the real stack (UI, contract,
chain, the reads back), and the reaction is asserted in the UI. A spec that drives a party through a
viem helper breaks the action end; a spec that asserts only events breaks the reaction end. A spec
that drives contracts and never touches the UI is a contract test and belongs in Foundry. A test
against a mock backend is never e2e.

**`npm run test:e2e:devnet` runs the `devnet` project only.** The self-contained specs
(`clause-coverage`, `permissionless-clause`, `assembly-withdraw`, `clause-authoring`) are in the
`devnet-standalone` project (`frontend/playwright.config.ts`). Run them too before calling the e2e
suite green:

```bash
cd frontend && npx playwright test --project=devnet-standalone --workers=1
```

**A spec asserts the chain facts the UI was meant to write.** It reads each one back out of band,
with its own client (`readContract`, `getContractEvents`, `getBalance`), as a stranger auditing the
chain would. A correct contract can still be fed nothing: a call that never happens, reverts, or is
never read shows in no diff and raises no error. The UI's own figure is a second assertion, never the
primary evidence. Contract behavior stays in Foundry; this covers whether the product calls the
contract with the right arguments and reads the answer. The defects that only such assertions caught, while `UsageCounter` stayed correct:

1. The usage call ran after a call that always reverts, so no process design was ever counted; the `UsageRecorded` events showed it.
2. The audit's witness decode threw into a silent `catch`, and the page showed zero evidence rows; `toHaveCount(3)` showed it.
3. The claim button compared `Date.now()` with a block timestamp and stayed disabled; driving the claim and asserting the ETH moved showed it.

The mistakes a spec avoids:

1. Asserting its own setup in place of what the product wrote.
2. Asserting an absolute where the design accumulates (`pendingDeposit`); assert the delta across the action.
3. Asserting a total true only on an empty chain; assert the real relation (`>=`).
4. Quoting a different set than the UI acts on; assert the figure the UI promised against what the chain moved.
5. Running a consumer spec without the spec that produces its data.
6. Reading a swallowed failure as absence; assert the populated case with `toHaveCount(n)`.
7. Leaving a page before its action finished; wait for the UI's own sign of completion before switching wallet.
8. Reading a figure after the action that hides it; read it before, then assert the chain moved that amount.
9. Two specs registering one seller wallet; each spec owns its seller indices, or every sharer rewrites the whole profile on entry and says so. New indices go past the last, and `--accounts` in `scripts/devup.sh` and the CI workflow grow with `frontend/tests/anvilAccounts.ts`.

---

## Deployment scripts (`script/`)

- `script/Deploy.s.sol` — devnet (Anvil); uses mock verifier and mock tokens. The wrapper deploys from a RANDOMIZED throwaway deployer (funded from anvil[0]) so contract addresses are per-machine unique — the universal Anvil-default addresses trip MetaMask/Blockaid threat lists ("deceptive request" on the commit signature). An explicit `PRIVATE_KEY` replaces the throwaway deployer. A public chain's stack is deployed by `scripts/deploy-sepolia.sh` or `scripts/deploy-mainnet.sh`, which sign on a Ledger. Mints MOCK/permit tokens to anvil[0..19] explicitly.
- `script/DeployBase.s.sol` — the deployment every script shares, never run by itself: the schedule, the stakes, the counter and verifier pair, the florin's genesis. Each script below adds its chain's parameters and what differs.
- `script/DeployMainnet.s.sol` — mainnet; no mocks; reads all sensitive params from env (`PRIVATE_KEY` on an Anvil node only — with it unset or empty, `run` broadcasts as the sender forge names, `--ledger --sender <address>` or `--unlocked --sender <address>`, and refuses forge's default sender; with it set, `run` reverts unless forge's sender is its default or the key's own address, so a key forge loads from a `.env` never signs beside a Ledger (`_signer` in `script/DeployBase.s.sol`), `FOUNDER_WALLET`, `SUPPORTERS_WALLET`, `DAO_WALLET`, `SP1_VERIFIER` (the routed verifier the wrapper resolves on `SP1_VERIFIER_GATEWAY`), `SP1_PROGRAM_VKEY`, `RPGF_GENESIS`, and, where the chain has one, `SWAP_ROUTER` = Uniswap SwapRouter02 on the chain — probed for behavior; the wrapper defaults `PERMIT2` to the canonical address, held once in `scripts/deploy-common.sh`). Deploys the Core, the two registries (the list of keys, `KeyRegistry`, every kind's entries under one stake, and `MembersRegistry`; `deployments/<chainId>.json` names `keyRegistry` beside `membersRegistry`), the attestation coordinator, the swap-funded on-ramp `WitnessSwapAndCommitCoordinator` only when `SWAP_ROUTER` is set (with it unset, `run` in `script/DeployBase.s.sol` deploys, checks and prints no swap coordinator and nothing in its place), `FigaroBatchVerifier`, then FlorinToken with UsageCounter + RpgfMinter registered at genesis (400M founder/supporters/DAO genesis mint, then deployer-mint renounce). No match pool: a round is not a genesis contract.
- `script/DeploySepolia.s.sol` — Sepolia; mirror of `DeployMainnet.s.sol` with no divergence: the treasury is a Safe, and the script deploys no mock. The wrapper derives the Safe's address by CREATE2 from the owners, the threshold and the salt `deployments/11155111.expected.json` states under `treasurySafe`, creates it through Safe's own factory when none stands there, and hands the script that address as `DAO_WALLET` (`scripts/safe-treasury.mjs`; the mainnet wrapper does the same). Real half-year periods, the 90-day seasoning and the 28d cooldown: Sepolia is the public incremental release; the devnet runs the same periods and seasoning, and a test seasons a stake or closes a period by advancing the chain's clock. Env contract = mainnet's; neither takes `DAO_WALLET` by hand; `SWAP_ROUTER` stays required (Sepolia's SwapRouter02 is supplied via env, not defaulted).
- `script/DeploySepoliaPair.s.sol` — Sepolia, pair only: the counter↔verifier pair against the stack `deployments/11155111.json` names, run by `deploy-sepolia.sh` under `PAIR_ONLY=1` (EXISTING_* read from `deployments/11155111.json`, `EXISTING_KEY_REGISTRY` among them, `RPGF_GENESIS` derived from the live counter's `periodEnd[0]`, the file updated in place: `usageCounter`, `batchVerifier`, `programVKey`). After a pair redeploy the live `RpgfMinter` keeps the counter it was deployed with, because the florin's minter registration is renounced.
- `script/MintTokens.s.sol` — utility: mint test tokens to existing devnet accounts.

`forge script` is harness-denied; deploy via the `.sh` wrappers, not by calling `forge script` directly.

## Prover host (`scripts/prover-box/`)

The rented-machine recipe for the batch universe's relay-operator role:
provision → reproducible guest build (docker ELF + vkey) → sequencer build →
fork rehearsal → live resolve, with the laptop driving batches through
`npm run batch:drive` over an SSH tunnel. The checkout directory is
`provision.sh`'s second argument or `FIGARO_DIR` (default `$HOME/Figaro`), and
`build-guest.sh <release sha>` builds the key only after the release-revision
check holds. `scripts/prover-box/README.md` owns
the order of operations and the lessons (swap floor, keyed fork upstream,
`SP1_SKIP_PROGRAM_BUILD` discipline); `prover/sequencer/README.md` owns the
sequencer environment table. The usage-claim pre-filter reads the two
registries the counter reads, so the sequencer takes `KEY_REGISTRY_ADDRESS`
(read under the counter's `processDesignKind`) and `MEMBERS_REGISTRY_ADDRESS`
(env only, no flag) beside `USAGE_COUNTER_ADDRESS`. The
pre-filter keys on the counter address, and it drops a claim whose read fails;
with a counter set and a zero registry address it drops every claim.

---

## Docker-hosted services

The project tools below run in Docker — except Kubo, which is NATIVE on the
current dev host (its own bullet rules it). **Convention:
whoever runs the testing stack — a contributor or a coding agent — runs it
end to end (Anvil, Kubo, and the frontend server included),
starting/stopping/restarting as testing needs, and reports what it started,
on which port, and how to take it down.** Start long-lived services detached through the repo's own
scripts (`devup.sh` starts Anvil detached → `/tmp/figaro-anvil.log`) or as
Docker containers (which outlive the spawning shell), never as opaque
one-off daemons. **Taking it down is one command: `./scripts/devdown.sh`** —
the inverse of `devup.sh`, stopping Anvil + Kubo and nothing else. It reports
a stray `:3100` rather than killing it (that may be a Playwright run in
flight) and never touches `:3000` (the interactive dev server).

- **IPFS (Kubo).** Pins member profiles, catalogs, agreements, uploaded media via `lib/shared/ipfsService.ts`. Endpoint `http://127.0.0.1:5001`; image `ipfs/kubo:v0.42.0` (pinned — `latest` at 0.40.1 segfaulted in its DHT reprovider; upgrade deliberately, container `figaro-ipfs` runs with `--restart unless-stopped`). Kubo's default CORS needs the dev origin allowlisted + a restart before pinning works.
  - **Native Kubo (no Docker) — required where current Docker Desktop will not install (macOS Ventura 13.x).** Docker Desktop ≥ the macOS-14 cutoff won't install on Ventura, and the last Ventura-compatible build's VM wedged under sustained pinning. `devup.sh` uses *anything listening on :5001* (`nc -z`), so run Kubo natively instead: `brew install ipfs` (Kubo 0.42.0, same version); init a repo at a dedicated path so a stale `~/.ipfs` can't interfere — `export IPFS_PATH="$HOME/.ipfs-figaro"; ipfs init`; allowlist the dev origins — `ipfs config --json API.HTTPHeaders.Access-Control-Allow-Origin '["http://localhost:3000","http://127.0.0.1:3000","http://localhost:3100","http://127.0.0.1:3100"]'` + `Access-Control-Allow-Methods '["POST","GET","OPTIONS"]'`; then run it detached and **offline** (no DHT ⇒ no reprovider stalls; every devnet CID is local anyway) — `IPFS_PATH="$HOME/.ipfs-figaro" nohup ipfs daemon --offline > /tmp/figaro-ipfs-native.log 2>&1 &`. `devup`/`devdown` reference the `figaro-ipfs` Docker container by name but do not require it when :5001 is already served natively; take a native daemon down by killing that process, not `devdown.sh`.
- **Mythril.** Symbolic execution via `scripts/mythril-docker.sh` (image `mythril/myth`). Opportunistic, not in the standard test loop.
- **GraphQL indexing (subgraph).** `graph-node` + Postgres stack when a subgraph indexer is being exercised. Opportunistic; no subgraph artifacts currently in the repo.
- **LaTeX → PDF.** The paper corpus is web-native (`/papers/<slug>` pages); the site build typesets each paper's PDF from its exported page with **Tectonic**, native on the host (§ "Paper PDFs" below). The `texlive/texlive` image (`pdflatex -interaction=nonstopmode`, two-pass for `\Cref` / citations) remains the way to build any other ad-hoc or git-restored `.tex`.

### Paper PDFs — the Tectonic prerequisite

`npm run build` in `frontend/` ends with `frontend/scripts/build-paper-pdfs.mjs` (the npm `postbuild` hook, after `prettify-export.mjs`), which writes `out/papers/<slug>/<slug>.pdf` beside every exported paper page. It needs:

- **Tectonic** on `PATH` (`tectonic --version`). Without it the build FAILS — no export ships a paper page with a dead PDF link. `brew install tectonic` where Homebrew has a bottle; on macOS 13 (Ventura) Homebrew has none and builds LLVM and Rust from source, so install the release binary instead: `tectonic-<version>-x86_64-apple-darwin.tar.gz` from https://github.com/tectonic-typesetting/tectonic/releases, unpacked into a directory on `PATH`. Frontend CI installs the Linux release binary, pinned by version and checksum. Tectonic fetches the TeX files it uses on its first run and caches them, so the first build needs the network.
- **Playwright's Chromium** (`npx playwright install chromium`), which renders each SVG figure to PDF.

The Playwright e2e harness build (`FIGARO_ALLOW_TEST_HELPERS=1`) skips the step. After a build, `npm run check:paper-pdfs` checks every PDF's text layer (pypdf under `python3 -I`; `frontend/scripts/check-paper-pdfs.mjs`).

---

## Environment variables (`.env.local` in `frontend/`)

```
# The Core and the registries
NEXT_PUBLIC_FIGARO_CORE=0x...
NEXT_PUBLIC_TOKEN_ADDRESS=0x...
NEXT_PUBLIC_PERMIT_TOKEN_ADDRESS=0x...
NEXT_PUBLIC_ATTESTATION_COORDINATOR=0x...
NEXT_PUBLIC_KEY_REGISTRY=0x...
NEXT_PUBLIC_MEMBERS_REGISTRY=0x...

# Swap-and-commit funding (composition) — the coordinator alone. The app reads
# its Permit2 and its router from the coordinator (`permit2()`, `router()`).
# Devnet: MockWitnessPermit2 + MockSwapVenue stand behind it. Sepolia +
# mainnet: canonical Permit2 + Uniswap SwapRouter02 (the coordinator approves
# the router and it pulls by ERC-20 allowance — SwapRouter02's shape, not the
# Universal Router's). The frontend DERIVES which venue the router is by
# probing it (lib/composability/swapVenue.ts). No env names Permit2, a router,
# a quoter or a payout-routing contract: the seller names its payout-routing
# contract in its own browser (frontend/lib/composability/payoutRoutingSetting.ts).
NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR=0x...

# The florin + the RPGF distribution. UsageCounter counts each seller of a
# resolved process for the process design its first order names, on either path; the minter (registered at genesis) pays each
# closed period's release pro rata to the counts. Nothing is posted, bonded, or challenged,
# so there is no arbitrator address.
NEXT_PUBLIC_FLORIN_TOKEN_ADDRESS=0x...
NEXT_PUBLIC_USAGE_COUNTER=0x...
NEXT_PUBLIC_RPGF_MINTER=0x...

# The 300M DAO funds public goods by discretionary decision. The 600M RPGF pays
# uniform pro rata on real usage.

# Batch-resolution proof path (FigaroBatchVerifier; MockSP1Verifier accepts
# any proof on devnet; the devnet verifier pins the guest fingerprint of the
# sequencer the tree built when prover/target/release/sequencer is present,
# else a dev constant, so a relay can start against it — a real deployment
# wires the SP1 verifier the gateway routes (resolved by the deploy wrapper from
# SP1_VERIFIER_GATEWAY into SP1_VERIFIER) + the program vkey via DeployMainnet's
# SP1_VERIFIER / SP1_PROGRAM_VKEY env)
NEXT_PUBLIC_BATCH_VERIFIER=0x...

# ANALYST the data explorer (/data/explore) asks free-form questions of — an agent
# anyone runs over the public event record (ecosystem-agents/figaro-analyst.md;
# runnable at ecosystem-agents/runtime/figaro-analyst.mjs). Deliberately EMPTY:
# who hosts an analyst and pays its inference is a deployment's choice, and
# defaulting readers onto an endpoint of ours would make a convenience look like
# an authority. Unset = NO prompt box; the explorer's derived views are projected
# in the reader's own browser either way. Overridable per-reader
# (readUserEndpoints().analystUrl) — a user-run analyst is the one that can also
# read the substance that user OWNS or BOUGHT. Its /prompt route asks for the
# bearer token the analyst writes at start; the reader stores it beside their own
# endpoint (readUserEndpoints().analystToken), and it is never sent to this default.
NEXT_PUBLIC_ANALYST_URL=

# Wallet + dev helpers — browser wallets only: each wallet the browser
# announces by EIP-6963, and the bare injected() connector for window.ethereum
# (lib/shared/connectors.ts). The build carries no WalletConnect project id: a
# visitor enters its own on /endpoints, kept in its browser
# (lib/shared/walletConnectSetting.ts), and nothing is configured here.
NEXT_PUBLIC_ENABLE_TEST_HELPERS=true   # devnet only

# Chain reads — public networks only. NEXT_PUBLIC_CHAIN names the build's own
# chain, the default a page shows when its address names no deployment: a key
# of viem's chain registry ("mainnet", "sepolia", "polygon", "polygonAmoy", …;
# unset → the local Anvil devnet — lib/shared/chains.ts). A name the registry
# does not hold stops the build; a public-network build MUST set it or the
# export targets Anvil. The NEXT_PUBLIC_* addresses beside it are the build's
# own deployment record; a public build also lists every record under
# deployments/ (lib/shared/chains.ts, pageDeployment).
# NEXT_PUBLIC_RPC_URL_BY_CHAIN is the site's own read endpoint for each chain
# the build serves: a JSON object from the chain's number to a free public
# endpoint, '{"11155111":"https://ethereum-sepolia-rpc.publicnode.com"}', or to
# a list of them, '{"11155111":["https://…","https://…"]}'. A point read tries a
# list in order and moves on only when one refuses; a scan reads through the
# first that answers when it starts and stays on it to its end
# (lib/core/eventCache.ts scanStartClient). A visitor's own endpoint for the
# chain wins (/endpoints) and is never mixed with the list, and a connected
# wallet's provider serves first on the pages that load one, for every read
# but an event scan: every scan reads through the page's endpoints, and the
# wallet's service only reads the same history again to compare it
# (docs/DESIGN_DECISIONS.md § 50).
# No deployment record names it. A chain the map leaves out has no site endpoint: its reads
# are refused, never sent to a library's default, and the banner on the pages
# that load a wallet says so. The build refuses a malformed map, an empty
# list, an entry or a list element equal to RPC_URL, SEPOLIA_RPC_URL, MAINNET_RPC_URL or one of
# FIGARO_ANALYST_CROSSCHECK_RPC_URLS (keyed endpoints), and a single
# endpoint under this setting's name without its _BY_CHAIN ending
# (next.config.mjs). NEXT_PUBLIC_DEPLOYMENT_BLOCK
# is where every event scan starts (the deployment record's `deploymentBlock`) —
# public gateways cap eth_getLogs ranges, so the event cache scans from here in
# adaptive chunks. Devnet leaves both unset: the local chain's endpoint is the
# project's own definition of it (lib/shared/chains.ts), and it scans from block 0.
NEXT_PUBLIC_RPC_URL_BY_CHAIN=
NEXT_PUBLIC_DEPLOYMENT_BLOCK=

# IPFS — used by ipfsService.ts + memberBranding.ts. NEXT_PUBLIC_IPFS_API_URL is the
# node a browser pins through when its user set neither a node nor a pinning
# service of its own (`activePublishTarget`); the devnet names its local Kubo
# (scripts/deploy-local.sh). A public build names none: each publishing wallet
# pins through its own node or a pinning service it chose, set in the browser
# at /endpoints. Unset or empty, a browser with neither publishes nothing.
# `next build` refuses it for a public chain (NEXT_PUBLIC_CHAIN set to a chain whose
# RPC is not the loopback) unless FIGARO_ALLOW_TEST_HELPERS=1, the e2e harness's opt-in
# (`assertNoIpfsNodeInPublicChainBuild` in frontend/next.config.mjs).
NEXT_PUBLIC_IPFS_API_URL=http://127.0.0.1:5001
NEXT_PUBLIC_IPFS_GATEWAY_URL=http://127.0.0.1:8080
# Optional second gateway for READS: tried when the primary fails a read (non-OK
# or network error). Public deployments pair a dedicated gateway on the site's
# own pin service (primary — instant for everything that service pinned) with a
# public gateway (fallback — reaches content pinned anywhere; finds a fresh pin
# only after minutes). A user's own gateway override is the whole chain. Devnet
# leaves it unset (an EMPTY value means none).
NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL=

# XMTP coordination network — DEPLOYMENT CONFIG: `dev` (XMTP's public dev network;
# the DEVNET build only; empty = dev under `next dev`) or `production` (TESTNET and
# MAINNET — the testnet rehearses mainnet's network). A production `next build`
# refuses to run unless it is named (frontend/next.config.mjs; the e2e harness's
# FIGARO_ALLOW_TEST_HELPERS=1 builds excepted). `local` is the e2e harness's: a
# broker on this machine, named by NEXT_PUBLIC_XMTP_API_URL (its node) and
# NEXT_PUBLIC_XMTP_GATEWAY_HOST (its gateway); a deploy build refuses it, and
# `dev` or `production` refuse either URL. NEXT_PUBLIC_E2E_HANDOFF_CHANNEL=xmtp
# moves the e2e devnet sessions off the mock bus onto that broker
# (a real XMTP broker in the `devnet` project; .github/workflows/on-demand-docker.yml). Anything else is refused at first
# use. The dev-only installation housekeeping runs only on `dev`.
NEXT_PUBLIC_XMTP_ENV=
```

The `/evidence-display` forum iframing allowlist is a **hosting/CDN-layer**
concern, not an app env var. Since the static-export migration (`output:
export`) the app runs no server middleware, so the CSP `frame-ancestors` that
lets an arbitration forum iframe `/evidence-display` is set at the edge along
with the rest of the security headers (`frontend/public/_headers`) — the SPACE-SEPARATED list of forum origins in CSP source syntax, e.g.
`'self' https://resolve.kleros.io https://*.kleros.io`. Unset, the route admits
no third-party ancestor — a forum is deployment config, never a code default.
