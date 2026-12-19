# Figaro Protocol

**My word is my bond.**

Every trade is an agreement, and between strangers the element of a contract that
fails is consideration — promising value is easy; nothing makes delivering it credible.
Figaro completes the contract. When a buyer and a seller commit to an order,
each locks a bond in one contract: the buyer twice the payment, the
seller twice the cumulative value through its order. A bond is its owner's own
deterrent — whatever a party could gain by walking away, it leaves more behind.
Only the buyer resolves the process, and resolution pays every seller and
refunds every bond at once. Keeping one's word is each party's best move, and
the process holds as one. That contract has two operations, commit and resolve,
and nothing else.

Everything people touch is built above it: terms are clauses, written once and
registered for anyone to compose, and an assembly composes agreements into a
reusable design of a process; offer is the buyer's signature over the
commitment, and acceptance is the seller's counter-signature;
capacity is any wallet, a person's or an agent's, registered under a stake;
legality composes in, or an outside forum rules on the same data while the
process stands open;
the data a process leaves is public in aggregate and the parties' own in
detail; designers are rewarded from the commons in proportion to real use of what
they published. The paper at `/papers/figaro-as-a-cryptoeconomic-system` says why; `docs/THEORY.md` derives it;
`docs/LEXICON.md` is the vocabulary every document here uses.

## What this repository contains

- **Core** — `src/core/`: the four contracts every trade runs on.
  `FigaroCore.sol` (two entry points, two mappings, decentralized and
  permissionless) holds each bond on the direct path and resolves a process when its buyer
  signs; `CommitmentTypes.sol` defines the commitment, its EIP-712 hashing and the ids
  derived from it; `ExactPull.sol` is the exact token pull the Core and the batch
  verifier share;
  `AttestationCoordinator.sol` binds what a party attests to the agreement it
  signed; `FigaroBatchVerifier.sol` accepts a validity proof of many processes
  and resolves them in one transaction. One interface file sits beside them:
  `ISP1Verifier.sol`, the SP1 verifier gateway's ABI. In the
  audit's scope with everything else the handover lists
  (`docs/AUDITOR_HANDOVER.md` § "Scope").
- **Protocol contracts** — `src/registries/`, `src/rewards/` and `src/composability/`: the two registries
  (clauses, agreements, assemblies, members — permissionless, first-write-wins, under a
  stake), the swap-and-commit coordinator, and the usage counter. Each
  contract's NatSpec states its surface.
- **The florin and designer rewards** — `src/rewards/`: a
  one-billion-cap ERC-20 and the minter that rewards designers of record in
  proportion to the use of their process designs.
  `docs/FLORIN_TOKEN.md` (the token), `docs/DESIGNER_REWARDS.md` (the reward),
  `docs/DAO.md` (the treasury that bootstraps).
- **Clauses and assemblies** — `clauses/` (the canonical specs, the registry's
  seed data) and `process-designs/` (reference assemblies, anchored at deploy).
  `docs/CLAUSES.md` (adding a clause here), `process-designs/README.md`.
- **SDK** — `sdk/`, published as `@figaro-protocol/sdk`: reading and
  reconstructing state, building and signing commitments, validating and
  encoding clause content, the agent runtime. `sdk/README.md` opens with
  **Your first commit**, a walkthrough from a cold machine to a bonded order.
- **Prover** — `prover/`: the Rust mirror of `FigaroCore`, the SP1 guest, and
  the sequencer behind the batch path. `docs/SCALING_STRATEGY.md`.
- **Site** — `frontend/`, statically exported: the public pages, the paper
  corpus, the builder references, the wallet-connected surfaces, and the
  generated SDK reference. `frontend/app/` holds the routes.
- **Public agent prompts** — `ecosystem-agents/`: four prompts that act for a
  user's own wallet, never this repository — `figaro-operator`,
  `figaro-clause-designer`, `figaro-assembly-designer`, `figaro-analyst`.
  `ecosystem-agents/README.md`.
- **Verification** — `test/` (Foundry), `formal/` (TLA+ and Lean 4),
  `certora/`, `src/echidna/`. `docs/VERIFICATION_MAP.md` maps each invariant to
  its code, its tests, and its formal layer.

Start with `docs/README.md` for the document map.

The archived repository [`figaro-v1`](https://github.com/figaro-protocol/figaro-v1)
holds the first version of the protocol, kept for its history. Nothing here uses it.

## Repository structure

```
src/                        Solidity contracts (0.8.39, Foundry)
  core/kernel/              FigaroCore, CommitmentTypes
  core/attestation/         AttestationCoordinator
  core/verifier/            FigaroBatchVerifier, ISP1Verifier
  registries/               KeyRegistry (clauses, agreements, process designs), MembersRegistry
  rewards/                  UsageCounter, RpgfMinter, FlorinToken
  composability/            WitnessSwapAndCommitCoordinator
  mocks/  echidna/          test contracts, never deployed to a public network

clauses/                    canonical clause specs
process-designs/                 reference assemblies
sdk/                        @figaro-protocol/sdk (TypeScript)
prover/                     Rust proof apparatus
frontend/                   the site (Next.js, static export)
ecosystem-agents/           public agent prompts
test/  formal/  certora/    Foundry tests, TLA+ + Lean 4, Certora CVL specs
script/  scripts/           Foundry deploy scripts; shell wrappers
deployments/                the public deployment record, per chain
docs/                       the documents
```

## Running it

Prerequisites: Foundry, Node.js 22 (`.nvmrc`), and Kubo (`ipfs`).

```bash
npm install                                # once, at the root: the SDK's packages
./scripts/devup.sh                         # start Anvil (chain id 31337) and Kubo, and deploy
cd frontend && npm install && npm run dev  # the site on port 3000
```

`docs/LOCAL_DEV.md` has every command, environment variable, service, and
deploy script.

## Testing

```bash
# Foundry, without the fork tests, which need two RPC URLs (docs/LOCAL_DEV.md)
forge test --via-ir --no-match-path test/composability/WitnessSwapAndCommitCoordinatorForkTest.t.sol
cd sdk && npm test                          # SDK
cd frontend && npx vitest run               # site, unit
cd frontend && npm run test:e2e:devnet      # site, end to end against Anvil
./scripts/test-echidna.sh                   # Echidna
./scripts/test-halmos.sh                    # Halmos
./scripts/test-tla.sh                       # TLA+
./scripts/test-certora.sh                   # Certora (cloud)
```

Each runner's header names its harness files; `docs/LOCAL_DEV.md` § "Browser tests"
states what an e2e test is and what it asserts.

## Verification

`FigaroCore`'s safety properties — conservation, solvency, non-negativity,
accumulator integrity, atomic resolution — are machine-checked across Foundry,
Halmos, Certora, Echidna, and TLA+. The protocol has
two mechanisms, each with its own Nash equilibrium: one between the buyer and
each seller, one among the sellers of a process (`docs/THEORY.md`). Both are
derived in the paper. The main payoff comparisons behind them are
machine-checked in Lean 4 (`formal/lean/FigaroEquilibrium.lean` —
dependency-free, `sorry`-free, constructive) over the same payoff table the
TLA+ invariants pin to `FigaroCore`: the model checkers establish that the
payoffs the proof reasons over are exactly the payoffs the contract produces, and
Lean checks those comparisons. `docs/VERIFICATION_MAP.md` maps it; the external
audit's handover is `docs/AUDITOR_HANDOVER.md`.

## Documents

All in `docs/`; `docs/README.md` is the map and states one owner per concept.
Inventories: `CLAUSES.md`, `LOCAL_DEV.md`. Design: `THEORY.md`, `LEXICON.md`,
`FLORIN_TOKEN.md`, `DESIGNER_REWARDS.md`, `DAO.md`, `SCALING_STRATEGY.md`,
`OPEN_WORLD.md`,
`DATA_LAYER.md`. Security: `DESIGN_DECISIONS.md` (patterns that look
like vulnerabilities and are correct by design — read before raising a
finding), `VERIFICATION_MAP.md`, `AUDITOR_HANDOVER.md`, `RELEASE_READINESS.md`.

## License

[MIT](LICENSE) covers the code. Every release of this code stays under the
MIT license, and the project will not change that license for a later release.
A release already published stays MIT for everyone who holds it, whatever the
project does afterwards. The Ethereum Foundation's mandate asks a supported
project to pledge that it will not change its open source license in the
future; this is that pledge. See [TRADEMARK.md](TRADEMARK.md) for the
"Figaro" name and branding; [SECURITY.md](SECURITY.md) for reporting a
vulnerability; [CONTRIBUTING.md](CONTRIBUTING.md) for contributing.
