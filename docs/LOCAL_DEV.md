# Local Development

How to run and test Figaro on a checkout: the commands, the services they need, the deploy scripts and
the frontend's environment variables. Each script's header holds its full options and refusals; a line
here says what the script is for and points there. What each harness proves is `VERIFICATION_MAP.md`,
and its last results are `VERIFICATION_MAP.md` § 14.

---

## Commands

```bash
# --- Contracts (Foundry) ---
git clone --recurse-submodules <repo> && cd Figaro   # or: forge install (the four lib/ submodules, pinned in foundry.lock)
foundryup --version v1.5.1                           # the release every workflow installs (.github/actions/foundry/action.yml)
forge build --via-ir                                 # as CI builds (.github/workflows/foundry-ci.yml); foundry.toml's default profile has via_ir = false
forge test --via-ir --no-match-path test/composability/WitnessSwapAndCommitCoordinatorForkTest.t.sol
MAINNET_RPC_URL=… SEPOLIA_RPC_URL=… forge test --via-ir --match-path test/composability/WitnessSwapAndCommitCoordinatorForkTest.t.sol
                                                     #   the fork tests: they fail, never skip, without both RPC URLs

# --- Symbolic / formal / fuzz (each script's header lists its properties and prerequisites) ---
./scripts/test-halmos.sh       # Halmos symbolic execution. Prereq: brew install z3 && pipx install halmos
./scripts/test-echidna.sh      # Echidna property fuzzing. Prereq: brew install echidna
./scripts/test-tla.sh          # TLA+ models (formal/README.md). Prereq: Java 11+ and tla2tools.jar in formal/ (the script prints the download and exits if absent; TLA2TOOLS=<path> names another)
(cd formal/lean && lake build) # Lean 4: the comparisons behind the two Nash equilibria. Prereq: elan; the toolchain is pinned in formal/lean/
./scripts/test-certora.sh      # Certora (paid cloud). Prereq: pip install certora-cli; export CERTORAKEY=...
./scripts/test-certora-mutants.sh  # the mutation check of the two batch-verifier specs (cloud; same prereqs)
./scripts/test-formal-mutants.py   # the mutation check of every Halmos and Echidna property and of the Core model's invariants, each run on a scratch copy (--list, --tool halmos|echidna|tla, --make-only)
./scripts/test-cross-impl-fuzz.sh [seed] [steps]   # differential fuzz: FigaroCore and AttestationCoordinator against the Rust mirror, and the agreement tree across three implementations; FUZZ_ROUNDS=n runs n consecutive seeds
./scripts/mythril-docker.sh [contract-path]        # Mythril in Docker (image mythril/myth); not part of the standard loop

# Direct Halmos invocation (one harness)
FOUNDRY_PROFILE=halmos halmos --contract HalmosFigaroCore --solver-timeout-assertion 5m --solver z3

# --- Mutation runs and the test-first check (each run holds .mewt.lock, so the two never overlap) ---
./scripts/mewt-run.sh <target.sol> [log]            # mewt over one Solidity contract, detached; mewt.toml must point at the target
./scripts/cargo-mutants-run.sh <crate> [log] [args] # cargo-mutants over one prover crate (figaro-kernel or figaro-sequencer), in place, detached (MUTANTS_DRY_RUN=1 prints the command)
bash scripts/check-red-on-parent.sh [<commit>]      # a change's new tests fail on src/ before it; a `Red-on-parent:` trailer runs it at commit-msg

# --- Prover (Rust) ---
cd prover && cargo test                 # the whole workspace. Prereq: the SP1 toolchain (cargo prove)
cd prover && cargo test -p figaro-kernel  # the host-only crate, without SP1 (what prover-ci runs first)

# --- Frontend ---
cd frontend && npm run dev               # dev server on :3000
cd frontend && npm run type-check
cd frontend && npm run lint
cd frontend && npx vitest run            # component and unit tests
cd frontend && npm run test:e2e:devnet   # e2e on the devnet (§ "Browser tests")
cd frontend && npm run test:e2e:devnet:relay   # the e2e specs that start the relay; needs prover/target/release/sequencer built
cd frontend && npm run test:e2e:mobile   # responsive chrome
cd frontend && npm run test:e2e:stranger # crawls every route of the static export as a visitor with no wallet; fails on a console error, a page error or a 404
cd frontend && E2E_CHAIN=sepolia SMOKE_SELLER_KEY=0x… SMOKE_BUYER_KEY=0x… npx playwright test --project=sepolia
                                         #   drives the public deployment through the UI with funded keys; without E2E_CHAIN it runs on the devnet
cd frontend && npm run check:paper-pdfs  # after a build: each paper PDF's text layer keeps its inline formulas (§ "Paper PDFs")
cd frontend && npm run estate:crawl      # reads every route of the deployed site, its machine text and every pinned registry document for residue words; read-only; ESTATE_SITE_URL names another site, ESTATE_SKIP_PINS=1 reads the site alone

# --- SDK ---
cd sdk && npm test                       # unit tests
cd sdk && npm run test:chain             # the chain-touching files (sdk/vitest.chain.config.ts): a live Anvil and out/; the batch files also need the relay binary
cd sdk && npm run build                  # tsc → dist/
cd sdk && npm run lint                   # tsc --noEmit over src and over the tests

# --- The devnet (Anvil on :8545, Kubo on :5001) ---
./scripts/devup.sh                       # one command, idempotent: rebuilds sdk/dist, starts Anvil, deploys the stack unless the
                                         #   preflight passes, and otherwise re-registers what is missing (FORCE_REDEPLOY=1 redeploys)
./scripts/devdown.sh                     # stops Anvil and Kubo and nothing else; KEEP_IPFS=1 leaves Kubo running
./scripts/deploy-local.sh                # the deploy devup wraps: the stack, the clauses, agreements and reference process designs, and frontend/.env.local
./scripts/devnet-payout-routing.sh       # deploys a payout-routing stand-in (src/mocks/MockDisperse.sol) on the devnet and prints its address; the seller names it in its own browser

# --- Public deployment (each wrapper's header lists its env vars, modes and refusals) ---
node scripts/check-release-revision.mjs <full sha>   # the checkout is clean and builds that release (COMPARED in the script); every wrapper runs it first
./scripts/deploy-mainnet.sh              # script/DeployMainnet.s.sol; needs RELEASE_COMMIT and MAINNET_DEPLOY_CONFIRM=yes
./scripts/deploy-sepolia.sh              # script/DeploySepolia.s.sol, on any chain of its table (DEPLOY_CHAIN_ID); PAIR_ONLY=1 redeploys the counter and verifier pair
./scripts/deploy-swap-coordinator.sh     # WitnessSwapAndCommitCoordinator alone, onto a stack the chain's record names
                                         #   All three sign on a Ledger (DEPLOYER_ADDRESS, DEPLOYER_LEDGER_HD_PATH) off a local node
                                         #   (choose_signer, select_signer, confirm_signer in scripts/deploy-common.sh). SKIP_VERIFY=1 for a
                                         #   fork rehearsal, VERIFY_ONLY=1, RECORD_DIR and FORGE_GAS_MULTIPLIER are read there too.
./scripts/check-sp1-gateway-route.sh     # the SP1 gateway routes the proof form the pinned sp1-sdk makes; prints the routed SP1_VERIFIER
node scripts/verify-etherscan.mjs deployments/<chainId>.json [--dry-run]   # verifies every contract the record names (ETHERSCAN_API_KEY)
RELEASE_COMMIT=<full sha> FORK_URL=<keyed RPC> ./scripts/fork-rehearsal.sh   # the deploy and the whole seeding on an Anvil fork, checked before and after
RELEASE_COMMIT=<full sha> FORK_URL=<keyed RPC> ./scripts/test-deploy-resume.sh   # the Sepolia deploy stopped part way on an Anvil fork, then resumed through another node and checked
RPC_URL=… scripts/seed/seed.sh <step> [args]   # the genesis registrations, in the plan's order (deployments/<chainId>.expected.json § registrations)
node scripts/check-deployment.mjs <record.json> deployments/<chainId>.expected.json [--artifacts out]   # what must hold on the chain after the deploy and the seeding
node scripts/propose-gas-constants.mjs deployments/<chainId>.json   # proposes the resolve and commit gas constants from the record's receipts; changes no file
node scripts/reclaim-stakes.mjs <record.json> [--wallet <address>] [--send]   # one wallet's stakes and the withdrawals that return them; a dry run without --send
node scripts/check-licence.mjs           # every LICENSE is the MIT text, and no manifest declares another license

# --- Tests of the deploy tooling (no chain unless stated) ---
node --test scripts/test-verify-etherscan.mjs scripts/test-check-deployment-registrars.mjs scripts/test-check-deployment-members.mjs scripts/test-check-deployment-fingerprint.mjs scripts/test-check-deployment-held-values.mjs scripts/test-reclaim-stakes.mjs scripts/test-propose-gas-constants.mjs scripts/test-check-release-revision.mjs scripts/test-safe-treasury.mjs scripts/test-broadcast-addresses.mjs scripts/test-deploy-chains.mjs scripts/test-deploy-signer.mjs scripts/test-url-host.mjs scripts/test-run-as-program.mjs scripts/test-mined.mjs scripts/test-deploy-swap-coordinator.mjs   # the SDK built
node --test scripts/test-safe-treasury-chain.mjs   # the treasury Safe on an Anvil node it starts and stops; Anvil on the PATH
bash scripts/prover-box/test-checkout-release.sh   # the prover host's release checkout
bash scripts/test-write-signer-policy.sh           # the wrappers' signer-policy step
# Every other scripts/test-*.mjs names its command in its header.

# --- Public site export (the file tree a direct upload ships) ---
cd frontend && env -u NEXT_DISTDIR -u FIGARO_ALLOW_TEST_HELPERS npm run build   # static export → frontend/out/; a public-network build also sets NEXT_PUBLIC_CHAIN and the record's addresses (§ "Environment variables")
cd docs-site && npm run build            # the docs-site export → docs-site/out/ (basePath /docs)
rm -rf frontend/out/docs && cp -R docs-site/out frontend/out/docs
node scripts/check-export-no-personal-info.mjs frontend/out   # refuses an email, a private-list name outside a citation, or a token whose decoded JSON holds a personal field
```

The maintainers' private site-build script runs the four export steps in order on a clean checkout of a
commit already on `origin/main`, with every package installed by `npm ci`, and stops at the first failure.

## Browser tests

**What e2e means.** An e2e test acts through the UI, the action travels the real stack (UI, contract,
chain, the reads back), and the reaction is asserted in the UI. A spec that drives a party through a
viem helper breaks the action end; a spec that asserts only events breaks the reaction end. A spec
that drives contracts and never touches the UI is a contract test and belongs in Foundry. A test
against a mock backend is never e2e.

**The devnet projects** (`frontend/playwright.config.ts`). `npm run test:e2e:devnet` checks the
deployment, seeds the test data, then runs the `devnet` project and the `devnet-authoring` project it
depends on. Two projects stay outside it: `devnet-standalone`, whose specs register their own clause and
process design and bring their own seller, and `devnet-relay` (the `test:e2e:devnet:relay` script). Run
both before calling the e2e suite green:

```bash
cd frontend && npx playwright test --project=devnet-standalone --workers=1
```

A file-filtered run (`npx playwright test foo.devnet.spec.ts`) runs the `devnet-authoring` project
first; pass `--no-deps` when the chain already holds it. Playwright serves the static export on `:3100`.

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
9. Two specs registering one seller wallet; each spec owns its seller indices, or every sharer rewrites the whole profile on entry and says so. New indices go past the last, and `--accounts` in `scripts/devup.sh` and `.github/actions/devnet-chain/action.yml` grows with `frontend/tests/anvilAccounts.ts`.

**Why a devnet can need a redeploy.** The devnet runs the same 256 half-year reward periods as every
public deployment, and the rewards specs advance the chain's clock. Once the clock passes the last
period, every usage recording reverts `AccrualClosed`. The preflight
(`frontend/scripts/verify-devnet-deployment.mjs`) refuses such a chain, and `devup.sh` then redeploys it.

---

## Deployment scripts (`script/`)

Deploy through the `scripts/` wrappers, never by a bare `forge script`: the wrappers carry the release,
chain and signer checks.

- `script/Deploy.s.sol` — the devnet, with a mock proof verifier and mock tokens, which it mints to the Anvil accounts. `scripts/deploy-local.sh` deploys it from a random throwaway deployer funded from anvil[0], so each machine gets its own addresses: the default Anvil addresses are on wallet threat lists, and a wallet then flags the commit signature. An explicit `PRIVATE_KEY` replaces the throwaway deployer.
- `script/DeployBase.s.sol` — the deployment every script shares, never run by itself: the schedule, the stakes, the counter and verifier pair, the florin's genesis, and the signer rule (`_signer`). Its header lists the env vars a public deployment reads.
- `script/DeployMainnet.s.sol` — the shared public deployment with nothing added; every other chain's script is stated against it.
- `script/DeploySepolia.s.sol` — the same deployment, with the treasury read from `DAO_WALLET`, a Safe the wrapper derives and creates from the expectations file (`scripts/safe-treasury.mjs`).
- `script/DeploySepoliaPair.s.sol` — redeploys only the counter and verifier pair against a live stack, under `deploy-sepolia.sh`'s `PAIR_ONLY=1`. The live `RpgfMinter` keeps the counter it was deployed with, since the florin's minter registration is renounced.
- `script/DeploySwapCoordinator.s.sol` — `WitnessSwapAndCommitCoordinator` alone, run by `scripts/deploy-swap-coordinator.sh`.
- `script/MintTokens.s.sol` — mints test tokens to existing devnet accounts.

## Prover host (`scripts/prover-box/`)

The recipe for a rented machine that runs the relay: provision, a reproducible guest build (the ELF and
its key), the sequencer build, a fork rehearsal and a live resolve, with a laptop driving batches through
`npm run batch:drive` over an SSH tunnel. `build-guest.sh <release sha>` builds the key only after the
release-revision check holds. `scripts/prover-box/README.md` owns the order of operations and the
reasons behind it; `prover/sequencer/README.md` owns the sequencer's environment table.

---

## Docker-hosted services

Whoever runs the test stack, a contributor or an agent, runs it end to end (Anvil, Kubo and the
frontend server) and reports what it started, on which port, and how to take it down. Long-lived
services start detached through the repository's scripts (`devup.sh` starts Anvil →
`/tmp/figaro-anvil.log`) or as Docker containers, never as one-off daemons. `./scripts/devdown.sh` takes
them down. It reports a process on `:3100` rather than killing it, since that may be a Playwright run in
flight, and it never touches `:3000`, the interactive dev server.

- **IPFS (Kubo).** Pins member profiles, catalogs, agreements and media (`frontend/lib/shared/ipfsService.ts`). Endpoint `http://127.0.0.1:5001`, gateway `:8080`. Image `ipfs/kubo:v0.42.0`, container `figaro-ipfs` (`.github/actions/kubo/action.yml` creates it the same way). The version is pinned because `latest` at 0.40.1 segfaulted in its DHT reprovider; upgrade deliberately. Kubo's default CORS needs the dev origins allowlisted and a restart before pinning works. `devup.sh` starts an existing `figaro-ipfs` container and never creates one.
  - **Native Kubo (no Docker).** Docker Desktop does not install on macOS 13. `devup.sh` accepts anything listening on `:5001`, so run Kubo natively: `brew install ipfs`; init a dedicated repo so a stale `~/.ipfs` cannot interfere (`export IPFS_PATH="$HOME/.ipfs-figaro"; ipfs init`); allowlist the dev origins (`ipfs config --json API.HTTPHeaders.Access-Control-Allow-Origin '["http://localhost:3000","http://127.0.0.1:3000","http://localhost:3100","http://127.0.0.1:3100"]'` and `Access-Control-Allow-Methods '["POST","GET","OPTIONS"]'`); then run it detached and offline, since every devnet CID is local and no DHT means no reprovider stalls: `IPFS_PATH="$HOME/.ipfs-figaro" nohup ipfs daemon --offline > /tmp/figaro-ipfs-native.log 2>&1 &`. Stop a native daemon by killing its process; `devdown.sh` stops only the container.

### Paper PDFs — the Tectonic prerequisite

`npm run build` in `frontend/` ends with the npm `postbuild` hook, whose third step,
`frontend/scripts/build-paper-pdfs.mjs`, writes `out/papers/<slug>/<slug>.pdf` beside every exported
paper page. It needs:

- **Tectonic** on `PATH` (`tectonic --version`). Without it the build fails, so no export ships a paper page with a dead PDF link. `brew install tectonic` where Homebrew has a bottle; on macOS 13 Homebrew has none and builds LLVM and Rust from source, so install the release binary from https://github.com/tectonic-typesetting/tectonic/releases into a directory on `PATH`. The frontend CI and the site export install the Linux binary, pinned by version and checksum (`.github/actions/tectonic/action.yml`). Tectonic fetches its TeX files on the first run and caches them, so the first build needs the network.
- **Playwright's Chromium** (`npx playwright install chromium`), which renders each SVG figure to PDF.

The Playwright harness build (`FIGARO_ALLOW_TEST_HELPERS=1`) skips the step. After a build,
`npm run check:paper-pdfs` checks every PDF's text layer (`frontend/scripts/check-paper-pdfs.mjs`, pypdf
under `python3 -I`).

---

## Environment variables (`.env.local` in `frontend/`)

`scripts/deploy-local.sh` writes the devnet's addresses here and sets the local defaults where a key is
absent. A public build takes the addresses from its deployment record. A commit guard
fails when the `NEXT_PUBLIC_*` names in this file and the names the frontend's code reads differ.

```
# The Core and the registries
NEXT_PUBLIC_FIGARO_CORE=0x...
NEXT_PUBLIC_TOKEN_ADDRESS=0x...
NEXT_PUBLIC_PERMIT_TOKEN_ADDRESS=0x...
NEXT_PUBLIC_ATTESTATION_COORDINATOR=0x...
NEXT_PUBLIC_KEY_REGISTRY=0x...
NEXT_PUBLIC_MEMBERS_REGISTRY=0x...

# Swap-and-commit funding: the coordinator alone. The app reads its Permit2 and
# its router from the coordinator (`permit2()`, `router()`) and derives which
# venue the router is by probing it (lib/composability/swapVenue.ts). No variable
# names Permit2, a router, a quoter or a payout-routing contract: the seller names
# its payout-routing contract in its own browser
# (lib/composability/payoutRoutingSetting.ts).
NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR=0x...

# The florin and the designer rewards. No arbitrator address exists: nothing is
# posted, bonded or challenged.
NEXT_PUBLIC_FLORIN_TOKEN_ADDRESS=0x...
NEXT_PUBLIC_USAGE_COUNTER=0x...
NEXT_PUBLIC_RPGF_MINTER=0x...

# The batch path (FigaroBatchVerifier). On the devnet a mock proof verifier
# accepts any proof, and the verifier pins the guest fingerprint of
# prover/target/release/sequencer when it is built, else a dev constant, so a
# relay can start against it.
NEXT_PUBLIC_BATCH_VERIFIER=0x...

# The analyst the data explorer (/data/explore) asks free-form questions of
# (ecosystem-agents/figaro-analyst.md; ecosystem-agents/runtime/figaro-analyst.mjs).
# Empty on purpose: who hosts an analyst and pays its inference is a deployment's
# choice, and a default endpoint of ours would make a convenience look like an
# authority. Unset, no prompt box shows; the derived views are computed in the
# reader's browser either way. A reader sets its own analyst and its bearer token
# (readUserEndpoints().analystUrl, .analystToken); the token is never sent to this
# default.
NEXT_PUBLIC_ANALYST_URL=

# Test helpers, on the devnet only. Wallets are browser wallets (EIP-6963 and the
# injected connector, lib/shared/connectors.ts); the build carries no
# WalletConnect project id, since a visitor enters its own on /endpoints.
NEXT_PUBLIC_ENABLE_TEST_HELPERS=true

# Three more test flags, which a harness sets and no deploy does
# (lib/shared/devShims.ts). NEXT_PUBLIC_DEV_ADDRESS attaches a minimal provider
# for that address. NEXT_PUBLIC_USE_TEST_SIGNER=1 with
# NEXT_PUBLIC_TEST_PRIVATE_KEY attaches a signer backed by that key. Neither
# attaches under a production NODE_ENV, and a production build stops on any
# test flag unless FIGARO_ALLOW_TEST_HELPERS=1 (frontend/next.config.mjs).

# The site's own address, with no trailing slash. The sitemap and the pages'
# metadata base read it (app/sitemap.ts, app/layout.tsx).
# NEXT_PUBLIC_SITE_URL=

# The build's chain: a key of viem's chain registry ("mainnet", "sepolia", …);
# unset is the local devnet (lib/shared/chains.ts). A name the registry does not
# hold stops the build, and a public build must set it or it targets Anvil.
NEXT_PUBLIC_CHAIN=

# The site's own read endpoints, a JSON object from chain number to a free public
# endpoint or a list of them: '{"11155111":["https://…","https://…"]}'. A point
# read moves down the list only when one refuses; an event scan stays on the
# first that answers (lib/core/eventCache.ts scanStartClient). A visitor's own
# endpoint (/endpoints) wins and is never mixed with the list. Why each reader
# brings its own access: docs/DESIGN_DECISIONS.md § 50. A chain the map leaves
# out has no site endpoint, and its reads are refused. The build refuses a
# malformed map, an empty list, a keyed endpoint (RPC_URL, SEPOLIA_RPC_URL,
# MAINNET_RPC_URL, FIGARO_ANALYST_CROSSCHECK_RPC_URLS) and a single endpoint
# under the name without _BY_CHAIN (frontend/next.config.mjs).
# NEXT_PUBLIC_DEPLOYMENT_BLOCK is where every event scan starts (the record's
# `deploymentBlock`). The devnet leaves both unset and scans from block 0.
# A build that sets the single NEXT_PUBLIC_RPC_URL stops: no page reads it
# (frontend/next.config.mjs).
NEXT_PUBLIC_RPC_URL_BY_CHAIN=
NEXT_PUBLIC_DEPLOYMENT_BLOCK=

# IPFS (lib/shared/ipfsService.ts). NEXT_PUBLIC_IPFS_API_URL is the node a browser
# pins through when its user set neither a node nor a pinning service of its own
# (`activePublishTarget`). A public build names none: `next build` refuses it for
# a public chain unless FIGARO_ALLOW_TEST_HELPERS=1, the e2e harness's opt-in
# (`assertNoIpfsNodeInPublicChainBuild` in frontend/next.config.mjs).
NEXT_PUBLIC_IPFS_API_URL=http://127.0.0.1:5001
NEXT_PUBLIC_IPFS_GATEWAY_URL=http://127.0.0.1:8080
# A second gateway for reads, tried when the first fails. A user's own gateway
# replaces both. Empty means none.
NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL=

# XMTP network: `dev` (the devnet build; empty means dev under `next dev`) or
# `production` (every public build). A production `next build` refuses to run
# unless it is named (frontend/next.config.mjs). `local` is the e2e harness's
# broker, named by NEXT_PUBLIC_XMTP_API_URL and NEXT_PUBLIC_XMTP_GATEWAY_HOST; a
# deploy build refuses it, and `dev` or `production` refuse either URL.
# NEXT_PUBLIC_E2E_HANDOFF_CHANNEL=xmtp moves the e2e devnet sessions off the mock
# bus onto that broker (.github/workflows/on-demand-docker.yml).
NEXT_PUBLIC_XMTP_ENV=
```

The frame-ancestors list that lets an arbitration forum frame `/evidence-display` is no app variable.
The static export runs no server, so it is set at the edge with the other security headers
(`frontend/public/_headers`, whose comment says how). Its default, `'none'`, admits no forum: a forum is
a deployment's choice, never a code default.
