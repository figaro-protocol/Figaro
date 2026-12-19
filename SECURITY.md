# Security Policy [NOT ACTIVE]

Every trade on Figaro runs on four contracts, the Core. One of them,
`FigaroCore.sol`, holds each bond on the direct path and resolves a process when its buyer
closes it. A flaw in the on-chain surface can mean direct loss of locked bonds.
Disclosure is taken seriously.

## Reporting a vulnerability

**Report privately. Do not open a public issue, pull request, or discussion
for a suspected vulnerability.**

Preferred channel: **[GitHub private vulnerability reporting](https://github.com/figaro-protocol/Figaro/security/advisories/new)**
— a confidential report visible only to you and the maintainer, with
structured triage and CVE issuance if one is warranted.

Alternate channel (if you prefer not to use GitHub): email
**figarosecurity@gmail.com**.

Either way, include:

- the affected file(s), with line numbers where possible;
- the impact — what an attacker gains, and whose bonds, stakes, tokens or state are at risk;
- a proof-of-concept or reproduction steps, if you have them.

A report of a class of vulnerability that the EthTrust Security Levels
specification does not cover is also reported to the EEA EthTrust Security
Levels working group.

Every report is read and acknowledged through the channel it arrived on. No
time to respond is promised, and none is needed to keep the contracts safe:
nothing in them can be paused, upgraded or patched, so a report never waits on
a fix deployed in private. What follows a confirmed report is the public
advisory of § "Incident response", which tells participants what to do.

## Scope

In scope:

- `src/**/*.sol` — the Core (`FigaroCore.sol`, `CommitmentTypes.sol`,
  `AttestationCoordinator.sol`, `FigaroBatchVerifier.sol`), the two
  registries (`KeyRegistry.sol`, the list of keys, which holds clauses,
  agreements and process designs as kinds under one rule, and
  `MembersRegistry.sol`), the
  swap-and-commit coordinator, the florin token, the usage counter and the
  designer-rewards minter (`RpgfMinter.sol`). (Per-clause
  validator contracts do not exist, permanently — clause content validation
  is off-chain, on both paths.)
- `prover/program/`, `prover/lib/` — the guest: the Rust code
  the batch path's proof is a proof OF. A batch the guest resolves
  differently from `FigaroCore` is the same class of defect as a defect in
  `FigaroCore`.
- `prover/sequencer/` — the relay. Its failure class is liveness and a
  publication that misleads its reader; it cannot forge a resolution.
- `formal/` (the TLA+ models) and `certora/` (the CVL specs) — if a spec
  asserts an invariant the contracts do not actually hold.

Out of scope:

- `src/mocks/`, `src/echidna/` — test infrastructure, never deployed.
- `prover/script/` — the proving harness, never deployed.
- SP1 itself — the zkVM, its crates, its verifier gateway. Report a defect in
  SP1 to Succinct; report the project's USE of SP1 here.
- `frontend/` and `sdk/` for issues that do not reach on-chain state — report
  those as ordinary issues.

## Read this before reporting

`docs/DESIGN_DECISIONS.md` documents **a catalog of patterns that look like
vulnerabilities but are correct by design** — missing timeouts, no admin
recovery path, bonds locked permanently on buyer key loss, attestations on
resolved orders, and others. Each is a deliberate consequence of the
protocol's game theory. A report that one of these "should" be fixed is a
design disagreement, not a vulnerability; the doc explains the reasoning.

## Audit status

The code is secured in these ways (`docs/RELEASE_READINESS.md` Task 2):
the main comparisons behind the two Nash equilibria are proof-checked in Lean 4; the contracts are
verified by Certora and Halmos and modeled in TLA+; Foundry and Echidna test
them; the Rust is fuzzed against the Solidity; and agents attack the code in
recurring security audits. The bug bounty is not active (§ "Bug bounty"). No
firm has audited the code. `docs/AUDITOR_HANDOVER.md`
is kept current, at the baseline commit its § "The baseline commit" names —
the Solidity in `src/` and the Rust in `prover/` together — for anyone who
audits the scope, a bounty hunter or a firm alike; findings and remediations
are published when they exist. The surface is verified internally across Foundry, Halmos, Certora, TLA+, Echidna
and Lean 4, and the Rust against the Solidity by differential fuzz
(`docs/VERIFICATION_MAP.md`). Each contract's
`@custom:audit-status` NatSpec is part of the source under audit and moves
only with a post-audit amendment.

## Bug bounty

Bounties are denominated in florins, the protocol's ERC-20, and paid from the
DAO treasury by its discretionary decision (`docs/DAO.md`). A florin is a
Schelling point, and a utility token wherever a designer gates a process with
it: the florin is then the door to that process. It carries no rights of any kind — no ownership interest, no
vote, no claim on anyone's work — and has no guaranteed market; a bounty is a
transfer of tokens, nothing more. The schedule applies to this project's own
deployment on mainnet, at the addresses `deployments/<chainId>.json` names. A
deployment of this code by anyone else is outside it, on every chain: the code is public and
anyone may deploy it. A finding on a test network's deployment is not paid
unless it holds on the mainnet addresses too. Show a finding on a local fork,
never against a live deployment.

| Severity | What it is | Florins |
|---|---|---|
| Critical | loss or theft of locked bonds; a resolution by anyone but the buyer; a batch resolution the direct path would refuse | 1,000,000 |
| High | reward inflation or Sybil accrual; loss of a registry stake; a batch the proof did not commit to | 250,000 |
| Medium | liveness of one process or one batch without loss | 50,000 |
| Low | informational, with a concrete misuse | 10,000 |

Severity is set by the maintainer on the report's demonstrated impact, in
scope as defined above, first reporter paid. A report of a pattern listed in
`docs/DESIGN_DECISIONS.md` is a design disagreement and earns nothing.

## Monitoring

The contracts emit an event for every state change (the ABI bundle in `abi/`
carries each contract's events). Monitoring is a watcher that reads those events from a
node on a schedule, keeps its findings off the chain, and raises an alert on
the conditions below. The watcher is `scripts/monitor-sepolia.mjs`, run daily
by the `monitor` workflow in `.github/workflows/` against the addresses in
`deployments/<chainId>.json`; each alert becomes an issue labeled `monitor`,
assigned to the maintainer, and a run that cannot read the node, or finds an
address in the deployment record that holds no code, fails the workflow, which is the
heartbeat. `scripts/test-monitor.mjs` produces the alerts on a devnet and
asserts each is raised. Anyone may run a relay and each operator sets its
own pace, so the watcher watches only the relays it is given (the
repository variable `MONITOR_RELAYS`); none is given while no relay runs
publicly. The open issues
are the log; an agent reviews them daily and reports only what departs from
the expected.

| Watch | Expected | Alert when |
|---|---|---|
| `FlorinToken`: any `Transfer` from the zero address | mints only from `RpgfMinter.claim`; no minter is registered after genesis, which is proved, not watched: `registerMinter` reverts once `deployerMintRenounced` is set, the renounce is one-way (`certora/FlorinToken.spec`, rule `deployerMintRenouncedIsOneWayLatch`), and `scripts/check-deployment.mjs` asserts the renounce on the deployed token | a mint arrives from any other address |
| `FigaroCore`: `OrderCommitted`, each order's `orderStatus`, and the contract's token balance | the balance equals the bonds of every order it reports open (invariant A-8 in `docs/VERIFICATION_MAP.md`) | the balance is below those bonds by any amount; a surplus is noted, not alerted |
| `FigaroBatchVerifier`: `BatchSettled`, `BatchAccrualSkipped`; each relay the watcher is given: `GET /status` | accrual applies; a relay's queued work resolves within the wait its operator states | `BatchAccrualSkipped` (read the reason); a relay holding work with no batch resolved for longer than its stated wait, on the chain's clock; a relay that does not answer or does not report its queue |
| Registries: the list of keys' `Registered` and `DepositWithdrawn`; the members registry's `MemberRegistered`, `MemberProfileUpdated`, `MemberWithdrawalRequested`, `MemberWithdrawn` | steady registration and the occasional withdrawal | a burst of withdrawals, which is what a scare looks like from the chain |
| `AttestationCoordinator`, `FigaroBatchVerifier`: `Attestation` | attestations on open orders | none; kept in the log |

A state the contracts refuse is proved unreachable, not watched: a reward
claim while its period is open, and a period's claims past its budget
(`certora/RpgfMinter.spec`); a batch that does not resolve from the root the
verifier holds, or a gap in the batch numbering
(`certora/BatchVerifierStateRoot.spec`). That the deployed contract is the
proved code is checked by `scripts/check-deployment.mjs`.

Alerts go to the maintainer's channel and to the incident agent. The review
cadence is daily; the watcher runs before the review, so an alert is read
the day it arrives.

## Secrets

The contracts hold no secret and no key over any trade, so no secret of the
project can move a bond. The project's secrets serve its own tooling only.

| Secret | Where it is stored | What reads it | What it reaches |
|---|---|---|---|
| `SEPOLIA_RPC_URL` | a GitHub repository secret | `.github/workflows/monitor.yml` | a node the watcher reads events from |
| `ESTATE_TRAFFIC_TOKEN` | a GitHub repository secret | `.github/workflows/estate-snapshot.yml` | the repository's traffic figures, read only |
| `ESTATE_CF_ANALYTICS_TOKEN` | a GitHub repository secret | `.github/workflows/estate-snapshot.yml` | the site's traffic figures, read only |
| `WALKAWAY_RPC_URL`, `WALKAWAY_BUYER_KEY`, `WALKAWAY_SELLER_KEY`, `WALKAWAY_RELAY_KEY`, `WALKAWAY_STRANGER_KEY`, `NETWORK_PRIVATE_KEY` | none is set; each is a GitHub repository secret when the walkaway test runs | `.github/workflows/walkaway-dispatch.yml`, started by hand | a node; four test wallets; the account that pays the prover network for a proof |

The SDK is published to npm by Trusted Publishing (`.github/workflows/sdk-release.yml`):
the job exchanges a short-lived OIDC credential, and no npm token is stored.
The relay's release is attested through the workflow's own OIDC identity, and no signing key is stored.

The rules:

1. No secret enters version control. Secret scanning with push protection is
   on for the repository, and `.gitignore` ignores `.env` files.
2. A secret is stored only as a GitHub repository secret, and is read only by
   the workflow step that needs it, through an environment variable.
3. The maintainer holds every secret, as the one person with access
   (`CONTRIBUTING.md` § "Maintainership").
4. A secret is revoked and replaced when its exposure is suspected, and when
   anyone who could read it loses access.

## Incident response

Nothing in the protocol can be paused, upgraded, or drained by an
administrator, so an incident has exactly one shape: disclosure, then
redeployment under a new identifier. The steps, in order:

1. **Acknowledge** the report through the channel it arrived on and reproduce
   it against the deployed addresses in `deployments/<chainId>.json`.
2. **Bound the exposure.** A defect in `FigaroCore` that lets anyone but the buyer move
   bonds is Critical and public the moment it is exploited; one that blocks
   resolution locks the affected processes with no recovery, and the advisory
   says so plainly. Every process on an unaffected path keeps resolving: the
   buyer can always call `resolveProcess`, and a batch-path defect never
   touches the direct path.
3. **Publish the advisory** through GitHub's security-advisory channel, with a
   CVE where warranted, naming the affected contract, the addresses, what a
   participant should do (resolve open processes; commit nothing new on the
   affected contract), and the fix's commit.
4. **Redeploy the fixed contract at a new address** with the deploy scripts in
   `scripts/` (`deploy-mainnet.sh`, or `deploy-swap-coordinator.sh` for the
   coordinator alone). The registries are first-write-wins, so a replaced
   registry starts empty and every registrant re-registers under its own
   stake; the old contracts stay on the chain, unowned, and are simply no
   longer the ones the site and the SDK point at.
5. **Propagate the deployment record**: the new `deployments/<chainId>.json` is committed;
   the site is rebuilt against it and published; the SDK release that reads
   it is tagged. Anyone else reading the deployment record picks up the new addresses
   from the same file.
6. **Enter the finding** in `docs/AUDITOR_HANDOVER.md` as a post-audit
   amendment and re-run the full formal battery on the fixed tree before the
   broadcast, not after.

**The site and the sequencer are the other two legs, and they differ.** The
contracts are immutable, so their incident is the redeployment above. The site
(`frontend/`, a static build published by direct upload) is mutable: a defect
there is fixed and republished within the hour, nothing on the chain changes,
and it becomes an advisory only if the page misrepresented what a participant
signed. The batch sequencer (`prover/sequencer`, off-chain) is trusted for
liveness, which includes keeping the state its batches are built on: if it
stops or misbehaves, every new process can open on `FigaroCore` directly, a
process open on the batch path waits for a sequencer that holds that state,
and the incident is to stop the sequencer, keep its state file, and say so.

No time to respond is promised (§ "Reporting a vulnerability"). Every report is read.
