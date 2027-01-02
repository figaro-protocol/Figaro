# Figaro

Solidity contracts (`src/`), a Rust prover and relay (`prover/`), a TypeScript SDK (`sdk/`),
a statically exported Next.js site (`frontend/`) and a manual (`docs-site/`).

## What Figaro is

Infrastructure for trade between strangers with no party in the middle. Each fact names the document
that owns it; read that document before working on the subject.

- **What it is for.** The Core is a micro-economic protocol: its mechanism shapes the choices of the
  parties of one agreement. The Core inherits its relative security from the network it is deployed
  on, and a builder inherits the Core's security in turn, to design Ricardian contracts on it. For
  that the Core is kept small and is tested and proven security-first, so that a builder can trust it
  and build on top of it. What the builder adds is theirs: clauses, agreements, process designs, token
  gates, other products composed with it, reporting to existing institutions, and their own audience.
  Together these make an economy of their own, a macro-economic system, and one economy can give rise
  to others. There is never one Figaro economy. The architecture exists to lower the barrier to
  building one. `docs/OPEN_WORLD.md`
- **The layers are that builder's path,** from the network outward. Each layer is something a builder
  takes or leaves, on top of what it trusts below. The paper "Figaro as a Cryptoeconomic System" owns
  the whole and its parts, in its section 2 and Figure 1; these eight summarise it for the code, and
  the paper also counts the DAO among the parts
  (`frontend/app/(marketing)/papers/figaro-as-a-cryptoeconomic-system`):
  1. *The network.* The chain the builder chooses. The Core inherits its security.
  2. *The Core.* The two mechanisms. It secures the consideration. The builder trusts it and changes
     nothing in it. `src/core`
  3. *The registries.* Members, clauses, agreements and process designs, each published under a stake.
     `src/registries`
  4. *The designs.* Clauses composed into agreements, and agreements into process designs. `clauses/`
  5. *The tokens.* The token a design pins: it gates a process and marks an economy.
  6. *Other products.* Contracts and services composed with a process: a swap, a split of a payment, a
     forum. `src/composability`
  7. *The institutions.* Law, tax and regulators, met through clauses and through the data a trade
     leaves.
  8. *The audience.* The builder's own site, agents and community. This project's site and SDK are one
     example, and the order fee lives here. `frontend/`, `sdk/`

  The data is not one of the layers: it runs beside all of them. The architecture is event-driven.
  Every layer leaves events and fingerprints on the chain, public, and the content stays with the
  parties, whose holder seals it, discloses part of it or sells it. This is data self-sovereignty, and
  its measure is CROPS. `docs/DATA_LAYER.md`, `docs/VERIFICATION_MAP.md` section 18

  The layers are not a way to sort code by likeness. In the code, what is trusted stays
  small and alone: the Core's folders hold the Core and nothing else, in the contracts, the SDK and the
  site alike, and what is added on top keeps its own folder. Never move code into the Core's folders,
  and never join two layers' files into one, to remove a repeat. A repeat that stands in two layers
  stays.
- **The Coasean collapse.** Using the market costs something: finding a counterparty, negotiating
  with one, and making the agreement good. Those costs are why trade is organised inside firms, and
  why the apparatus around a firm exists: registration, accounts, audit, filings, counsel and
  litigation, so that a stranger can believe it. Figaro brings them down, and the third is where the
  collapse happens. The Core secures the consideration. The clauses reduce what one party knows and
  the other does not. The two mechanisms make keeping one's word each party's best reply before the
  trade, so fewer disputes arise, and those that do go to a forum the parties hold to be just. What
  forms is an institution that lasts one process: its terms are the signed clauses, its evidence the
  attestations, its books the data it leaves, its close the buyer's resolution. Its design is
  published once and used by anyone, anywhere. The firm and its overhead are then no longer needed to
  manage the processes or the data they produce. The comparison is direct. Most of what a firm does
  inside is handling information, within its boundary and across it, and it is counted as overhead. A
  platform company adds to it, having made dispute resolution and much of regulation its own private
  business. Figaro's primitive and architecture do the same operations for the network's gas, the
  time value of the bonds while they are locked, and the order fee, a third of the order's gas. What
  remains of the firm is a legal wrapper around
  the asset that controls the wallet address, which a jurisdiction recognises as able to hold title,
  to be licensed and to be taxed. The economies built on those processes no longer depend on
  institutions, and their members hold them to be more just. Institutions, the legacy ones and the
  prospective ones alike, are satisfied through the data layer. The paper states the limits, and they
  hold in every text: the process displaces the firm and the court of first resort and does not
  wholly replace them. The firm stays the cheaper way where the same parties trade together often,
  where a party cannot lock its own bond, and where the buyer cannot judge what it received. The
  argument is reasoned, not observed. Never write that Figaro replaces firms, courts or the law.
  `frontend/app/(marketing)/papers/transaction-scoped-institutions`
- **The firm turned inside out** is where that argument arrives, told to a reader who comes from a
  firm. If you find yourself reasoning from a firm, turn it inside out. These eight are that telling,
  not the layers above:
  1. *Processes.* The firm's internal processes are on the outside: published process designs that
     anyone composes and runs, one process per trade.
  2. *Members.* Every participant acts with its own key, whether it sits inside a firm or not.
  3. *Coordination.* The two Nash equilibria bind them, in place of the contract and the boss. Only
     the bonds and the resolution are enforced on the chain.
  4. *Data.* A trade leaves data at the edges, public and private, held by the parties.
  5. *Existing institutions.* Law, tax, courts and compliance remain, but a trade no longer needs
     them in order to be trusted. They connect through clauses a design composes, through the data a
     trade leaves, and through separate contracts at the edges. The Core reads none of it.
  6. *Data as an asset.* Its holder seals it, discloses part of it, or sells it in a trade of its own.
  7. *Composability.* The firm's departments are other products, on the chain or off it, used as a
     process needs them. Each stands on what the Core enforces and changes none of it, and one
     product can stand on another.
  8. *Economies.* A token defines an economy or a community wherever it is, and a swap shows value
     priced in one flowing into another.

  Nothing sits in the centre: no operator, no price list, no central data. Economics here means Nash
  equilibria that build trust, not finance: a product works if it keeps its own and leaves the Core's
  two intact. Figaro is a coordination mechanism. Never read it as finance, and never bring finance's
  words or reasoning to it. `docs/THEORY.md`, `docs/OPEN_WORLD.md`, `docs/DATA_LAYER.md`
- **Bonds:** the buyer locks twice the payment, each seller twice the running total through its order.
  Only the buyer resolves, and every order resolves together. There is no fee, owner, timeout or
  cancellation, and adding an exit breaks the mechanism. `docs/THEORY.md`
- **Two mechanisms, two Nash equilibria.** Asymmetric bonding (`commit`), between the buyer and each
  seller: the seller performs, the buyer resolves once it has. Buyer dominance with atomic resolution
  (`resolveProcess`), among the sellers: each performs because the others do, so each presses whoever
  holds out, seller or buyer, as in Grameen lending groups. It holds for people and for agents
  operating a wallet. Never write "the equilibrium", and never drop the second. A buyer who resolves
  regardless, or sellers who all hold out, are failed outcomes, not the second. `docs/THEORY.md`
- **Tokens are assets**, valued in fiat currency. They are not money. Tokens can form economies/communities. `docs/OPEN_WORLD.md` section 1
- **No token is lost.** A contract that holds a party's tokens exists to secure them, and a product
  beside the Core is held to the Core's standard for the tokens it holds. Any path that loses a
  party's tokens is a defect, whatever a checklist's classes call it. Say in the first sentence
  whether a loss is real and whether it is fixed. `docs/DESIGN_DECISIONS.md` section 9
- **Nothing is a fixed list.** Clauses, agreements, process designs and members are whatever the chain
  holds when it is read. Code follows a clause's spec, never its name. `docs/OPEN_WORLD.md`
- **Who can trade:** any wallet, an account with its own private key. A party is the wallet, and
  Figaro works the same whoever owns or controls it: a person, software, software a person or a
  machine has delegated to, or a machine. Whoever holds the key is the wallet's operator. A contract's
  address cannot sign an order. A multisig trades through an operator account that has a key and
  carries EIP-7702 code, as the DAO does. `docs/DAO.md`, `docs/RELEASE_READINESS.md`
- **Lost keys:** EIP-7702 code installed beforehand can still resolve and attest. It cannot sign new
  orders. `docs/DESIGN_DECISIONS.md` section 4
- **Public and Private Data:** the chain shows the parties, token, amounts and fingerprints. The content stays with the
  parties, to seal, disclose in part or sell. `docs/DATA_LAYER.md`
- **The site and the SDK are event-driven.** The chain's events are the state of a trade, and nothing
  else is. The site and the SDK keep no state of their own about a trade: what a page shows is
  derived from the events it read, each time it reads them. Every state the chain reaches has its
  event, so a page must read that event and show that state: an order of a resolved process has its
  `OrderResolved` event and is paid. An event that did not arrive is a failed read, which the page
  says and reads again. It is never a state of the order, and never a reason to show an earlier
  state or to leave a total out. Never render a list, a count or a status of what is on the chain
  from a bundled array or a stored copy. `docs/OPEN_WORLD.md`, pattern 4 and the calibration after
  pattern 9
- **Law, tax and other contracts** connect through clauses, through the data a trade leaves, and
  through separate contracts at the edges. The Core reads none of it. `docs/OPEN_WORLD.md` section 2
- **Order fee:** the site and the SDK send it with each commit, a third of the order's gas: 60% to the
  design's designer, 30% to the DAO, 10% to the founder. It is never added to the Core's contracts:
  they take no fee and are not changed for it. The site's and the SDK's code that sends a commit
  sends the fee with it.
  `docs/DESIGN_DECISIONS.md` section 62
- **Names:** `docs/LEXICON.md` has the one name for each thing.
- **Papers** (`frontend/app/(marketing)/papers/`) hold the argument: why Figaro exists, what it is
  for, and where it stands in economics, law and governance. Read them for that, before asking the
  maintainer, and before writing about purpose anywhere. `frontend/app/(marketing)/_lib/paperGroups.ts`
  lists each paper with a summary. They contain known errors about the code: never take from a paper
  what a contract, the SDK, the prover or the site does. For that, read the code and `docs/`.

Before calling something missing, wrong or contradictory, search the repository for the subject and
read every document and contract that covers it.

## Commands

Run from the repository root unless a line says otherwise. `docs/LOCAL_DEV.md` has the rest.

```bash
# Contracts (Foundry 1.5.1), built the way CI builds them
forge build --via-ir
forge test --via-ir --no-match-path test/composability/WitnessSwapAndCommitCoordinatorForkTest.t.sol
forge fmt --check

# SDK
npm test --workspace sdk                        # about 2 minutes
npm run lint --workspace sdk                    # type check
npm run build --workspace sdk

# Frontend, from frontend/
npm run type-check
npm run lint:source
npx vitest run

# Prover, from prover/
cargo test --locked -p figaro-kernel            # needs no SP1 toolchain; the other crates do
```

Local chain: `./scripts/devup.sh` starts it, `./scripts/devdown.sh` stops it.

## Traps

- The swap coordinator's fork tests fail, not skip, without `MAINNET_RPC_URL` and `SEPOLIA_RPC_URL`.
- `foundry.toml` sets `via_ir = false` for fast local builds. CI passes `--via-ir`.
- The frontend runs the SDK's built output. Rebuild the SDK after changing `sdk/src`, or the
  frontend uses the old code.
- `frontend/` and `docs-site/` have their own lockfiles. `npm ci` at the root does not install them.
- No commit hooks are installed. Run the checks for the area you changed before you push.
- A change that adds a copy of code the repository already holds fails CI, in any language, tests
  included: eight lines standing in two places, the same eight lines with other names and values, or a
  named value (an address, a key, a hash) a second file declares. Before writing a helper, a mock, a fixture or a setup block, search for the one that
  exists and use it: `src/mocks/`, `test/helpers/`, `sdk/tests/*Harness.ts`, `frontend/tests/support/`,
  `frontend/tests/e2e/devnet-*.ts`. Run `node scripts/check-no-new-copies.mjs` before you push.
- Documents cite code by file and line, and code cites `docs/DESIGN_DECISIONS.md` by section number.
  When you move a cited line, search for the citation. Do not renumber sections.
- A coverage figure more than 0.5 above its floor in `coverage-floors.json` fails CI until the floor
  is raised to the figure the check states.
- The macOS sandbox job in CI is often cancelled with no runner assigned. Re-run the failed jobs,
  then the "tests gate", which fails until that job passes.
- The site's whole test suite holds guards a single test file does not. Run it all before the first
  push of a change to `frontend/` or `abi/`.

## Changes that reach other folders

- **Contract interface:** run `./scripts/emit-abi-bundle.sh` to rewrite `abi/`, then update
  the SDK's file that holds the contract's interface, which is written by hand: `sdk/src/abis.ts`
  for the Core, `sdk/src/registries/abis.ts`, or `sdk/src/composability/abis.ts`. An SDK test
  compares them with `abi/`. Each new error also
  needs its text in `frontend/lib/shared/errors.ts`; a frontend test compares that.
- **Hashes, EIP-712 types, commit, resolve or attestation rules:** implemented in Solidity, Rust and,
  for hashes, TypeScript. Change every side together, then run `./scripts/test-cross-impl-fuzz.sh`.
  The shared test vectors are in `test/fixtures/`.
- **`prover/lib`, `prover/program`, or the Rust or SP1 version:** can change the verification key.
  A deployed `FigaroBatchVerifier` accepts proofs for one key only, for good.
- **Any contract's code:** the Sepolia deployment in `deployments/11155111.json` no longer matches it.

## Workflow

- Branch from `main` and merge through a pull request.
- Never run a public deployment. The maintainer signs those on a hardware wallet, through the
  `scripts/deploy-*.sh` wrappers.

## Where to look

- `docs/README.md`: which document answers which question. Read it before adding or editing one.
- `docs/DESIGN_DECISIONS.md`: why unusual behavior is deliberate. Check it before reporting a defect.
- `docs/VERIFICATION_MAP.md`: which test or proof covers each property.
- `docs/OPEN_WORLD.md`: how a new capability is added without changing the core contracts.
- `prover/sequencer/README.md`: the relay.
