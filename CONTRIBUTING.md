# Contributing to Figaro

Thanks for helping maintain Figaro. This file describes the recommended local setup, common commands, repository conventions, and brief rules to keep docs in sync with code changes.

## Quickstart (local dev)

Prerequisites: Foundry, Node.js 22 (pinned in `.nvmrc`), a Rust toolchain
(for `prover`, pinned in `prover/rust-toolchain.toml`), the SP1 toolchain
(`cargo prove`, for `prover`'s guest program — see `prover/README.md`), and IPFS
(Kubo, run natively — see below). Docker is needed only for the Mythril
analysis.

1. Install dependencies

```bash
# Foundry (install via foundryup)
foundryup

# Node deps for top-level tools (if needed)
npm install

# Frontend deps
cd frontend && npm install

# Rust deps for prover
cd prover && cargo fetch

# SP1 toolchain for prover (cargo prove + the succinct guest toolchain). The
# release is the one prover/Cargo.lock resolves for sp1-sdk — read it, never
# type it (the CI workflows and the prover box make the same read):
curl -L https://sp1up.succinct.xyz | bash
sp1up --version "v$(awk '/^name = "sp1-sdk"$/{getline; gsub(/version = |"/, ""); print; exit}' prover/Cargo.lock)"
```

### IPFS (Kubo) — native, not Docker

Docker Desktop does not install on the macOS versions some contributors run
(e.g. Ventura 13.x), so Kubo runs natively rather than in the `figaro-ipfs`
container: `brew install ipfs` and the CORS/offline-daemon setup are in
`docs/LOCAL_DEV.md` § "Docker-hosted services" → "Native Kubo (no Docker)".
`scripts/devup.sh` accepts either — anything listening on `:5001` — so a native
daemon and the Docker container are interchangeable from the scripts'
perspective.

2. Common dev commands

```bash
# Start the local chain and IPFS node, and deploy the contracts
./scripts/devup.sh

# Start frontend (port 3000)
cd frontend && npm run dev

# Run Foundry tests (the fork tests need two RPC URLs: docs/LOCAL_DEV.md)
forge test --via-ir --no-match-path test/composability/WitnessSwapAndCommitCoordinatorForkTest.t.sol

# Run SDK tests
cd sdk && npm test

# Run prover tests
cd prover && cargo test

# Mythril analysis (Docker, on Linux x86-64)
./scripts/mythril-docker.sh src/core/kernel/FigaroCore.sol
```

## Scripts layout

Two distinct folders:
- `script/` (singular, Foundry-reserved) — `.s.sol` deploy scripts (`DeployBase.s.sol`, which the others share, `Deploy.s.sol`, `DeployMainnet.s.sol`, `DeploySepolia.s.sol`, `DeployBatchVerifier.s.sol`, `DeploySwapCoordinator.s.sol`, `MintTokens.s.sol`).
- `scripts/` (plural) — shell automation (`deploy-*.sh`, `test-*.sh`, `devup.sh`, `mythril-docker.sh`, `coverage.sh`, `setup-local.sh`).

When adding new tooling, pick the folder that matches the file type. Update `README.md` if you add a new entry-point command.

## Tests and CI

- Always run the relevant test suite for changes you make:
  - Solidity changes → `forge test --via-ir --no-match-path test/composability/WitnessSwapAndCommitCoordinatorForkTest.t.sol`
  - Frontend changes → `cd frontend && npx vitest run`
  - SDK changes → `cd sdk && npm test`
  - Prover changes → `cd prover && cargo test`
- Add tests for any behavior you change.

## Ecosystem agents — `ecosystem-agents/`

Four prompt definitions that act for a **user's** wallet on the permissionless network, never on this repository — one per capacity:

- **`figaro-operator`** — operate a wallet: sign every transaction on the owner's behalf (accept, resolve, originate, attest) via `@figaro-protocol/sdk/agent`, under the owner's policy (HITL default; refuse-all floor).
- **`figaro-clause-designer`** — design or version a clause → the list of keys' clause entries.
- **`figaro-assembly-designer`** — compose or fork an assembly → the list of keys' process design entries.
- **`figaro-analyst`** — read and analyze a market's public graphs via `@figaro-protocol/sdk/derive`; it holds no key and signs nothing.

See `ecosystem-agents/README.md`.

Contributing a clause or an assembly to the *network* is a permissionless, on-chain act, not a change to this repository: `figaro-clause-designer` and `figaro-assembly-designer` help a user design or fork one and register it under their own wallet.

A new ecosystem agent goes in `ecosystem-agents/<name>.md`: a prompt with frontmatter (`name`, `description`, `tools`, `model`). Agent prompts cite canonical sources (the papers, `docs/`) and do not paraphrase them; drift between an agent's rules and the publications is a bug.

## Maintainership

Figaro has a single maintainer (`@adaliana` — see `.github/CODEOWNERS`). Decisions
on scope, architecture, and what merges are maintainer rulings, recorded in-repo
(commit messages, `docs/`) rather than voted on. There is no core-team
process, no governance body, and no maintainer roadmap beyond what's committed.
External contributions are welcome via PR per this document — open one, and expect
a review from the maintainer, not a committee.

## Dependencies

Every dependency the project ships or builds with is a lockfile entry, and the lockfile is committed. The lockfiles are `package-lock.json` (the root, of which `sdk/` is a workspace), `frontend/package-lock.json`, `docs-site/package-lock.json`, `ecosystem-agents/runtime/package-lock.json` and `prover/Cargo.lock`, with the Rust lockfiles of `formal/kani/` and `fuzz/prover/`. CI installs from them as committed (`npm ci`, `cargo ... --locked`) and never resolves them again. Version-bump pull requests are off (`.github/dependabot.yml`), so the audited surface moves only when a change moves it.

To add a dependency:

1. State in the pull request what it is for and why no existing dependency or the standard library does it.
2. Commit the lockfile change in the same pull request.
3. Take a license that `scripts/check-licence.mjs` and `prover/deny.toml` accept. The project is MIT, and `prover/deny.toml` lists the allowed Rust licenses.
4. Expect these checks to pass: `npm audit` over the production dependencies of the root, the frontend (`scripts/audit-frontend.mjs`) and `docs-site` (`.github/workflows/guards-ci.yml`); `cargo audit` and `cargo deny` over `prover/Cargo.lock`; `scripts/check-sp1-advisories.mjs` for the SP1 crates; and OSV-Scanner over every lockfile (`.github/workflows/supply-chain.yml`).

An advisory is set aside only when no release of any dependent takes the fixed version, or when the vulnerable code cannot reach what ships. The entry carries its reason, and the reason names the path to the crate or package. The places are `frontend/.audit-ignore.json` (by advisory id), `prover/.cargo/audit.toml` and `prover/deny.toml` (the two lists move together), and the `osv-scanner.toml` beside each lockfile. An advisory that a lockfile bump fixes is never set aside; the bump is made.

## Findings before a release

A release is cut only when these hold:

1. The dependency audit finds no high or critical advisory in a production dependency that is not set aside as above. Both release workflows run it before they publish: `.github/workflows/sdk-release.yml` runs `npm audit --omit=dev --audit-level=high`, and `.github/workflows/sequencer-release.yml` runs `cargo audit`, which fails on any advisory with a vulnerability.
2. `cargo deny`, the OSV-Scanner and the license check pass. Each set-aside entry that they read carries its reason.
3. `zizmor` finds nothing of medium severity or above in `.github/workflows/`. The gate in `.github/workflows/supply-chain.yml` fails on it. A finding that stays is suppressed on its line with a written reason.
4. Each open CodeQL alert is triaged before the release. It is fixed, or it is dismissed on GitHub with a written reason, and `docs/VERIFICATION_MAP.md` § 16.10 says what stands open.
5. A finding that is not fixed is accepted in `docs/DESIGN_DECISIONS.md` with its reason. None is left open as harmless for now.

A report of a vulnerability follows `SECURITY.md`.

## Collaborators

The project has one maintainer (see Maintainership). A collaborator starts with no permission beyond the public contribution path: a fork and a pull request that the maintainer reviews. The maintainer raises a collaborator's permissions (write access, a review role, a release role) only after reading the collaborator's merged work, and does so one permission at a time. Each raise is recorded in the repository, in a commit message or a document, with the work that justified it. A collaborator whose work shows a fault in review or a breach of these rules loses the raised permissions. No automation, token or key is given to a collaborator that the maintainer has not first read the use of.

## Documentation discipline

Per repository policy, when a code change makes an existing doc statement stale, update the affected docs in the same change. Key files to keep in sync include:

- `docs/CLAUSES.md`, `docs/LOCAL_DEV.md` — the inventories; a contract's NatSpec and a runner's header, beside the code they describe
- `sdk/README.md`
- `docs/` design docs referenced by the code you change

A new script, environment variable, or developer command is recorded in `docs/LOCAL_DEV.md`.

## Commit & PR checklist

- Run tests for the modified area.
- Update or add docs when public behavior/API changes.
- Keep commits focused and atomic; prefer a small set of descriptive commits.
- Include a short PR description explaining the rationale and testing performed.

## Code style & linting

- Follow existing project style. For TypeScript/JS use the frontend/sdk configs. For Solidity follow existing Foundry/formatter settings.

## Questions

If you're unsure where something should live, open a PR with a short note and request review from the maintainer.

Thank you — your contributions keep Figaro reliable and well-documented.
