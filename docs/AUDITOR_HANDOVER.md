# External Audit Handover

The package for an audit of Figaro's on-chain contracts and the proof
apparatus beside them: what is in scope, how to build and test it, who can do
what, which properties the review is asked to break, what is accepted, and the
evidence. The project wrote it; where it states a judgment, the judgment is the
project's, and the review's is its own. `docs/DESIGN_DECISIONS.md` catalogues
the patterns that look like vulnerabilities and are intended: read it first.

## At a glance

| | |
|---|---|
| Repository | https://github.com/figaro-protocol/Figaro |
| Baseline commit | none: no audit is engaged (§ "The baseline commit") |
| Languages in scope | Solidity (`src/`, four deploy scripts) and Rust (`prover/`, three crates) |
| Solidity in scope | 13 contract files, 1,492 lines of code (3,561 physical); 4 deploy scripts, 353 lines of code (837 physical) |
| Rust in scope | 3 crates, 20 files under `src/`, 6,893 lines of code (10,004 physical) net of their inline test modules |
| Configuration in scope | `foundry.toml`, the `Cargo.toml` files and `Cargo.lock`, the Rust toolchain pin (§ "In scope — configuration") |
| Trusted, not reviewed | SP1 (the zkVM, its crates, the routed on-chain verifier), OpenZeppelin Contracts, Permit2, Uniswap SwapRouter02 |
| Out of scope | mocks, fuzz harnesses, tests and formal specs, the proving harness crate, the testnet scripts, `frontend/`, `sdk/` |
| Deployed | Sepolia only (`deployments/11155111.json`); nothing on mainnet |
| Upgrade path | none: no admin, no proxy, no pause, in any contract |

Lines of code are counted with comments, NatSpec and blank lines removed;
physical lines count every line of the file. The Rust files carry
`#[cfg(test)]` modules, out of scope like every test, and the Rust figures
leave them out, with `prover/sequencer/src/rpc_double.rs`, a test double. Both rows and the tables of § "Scope" are this tree's, the designer-rewards change included, counted by this method.

### The baseline commit

No audit is engaged, so no commit is under audit. When one is, this section
names the commit it reviews, every bench in § "Verification evidence" is run
there once, and a tag is placed at it. Until then each figure in this document
stands at the revision its row names, and for that revision alone. Whether a
change from one revision to another moves the scope's code is decided by one
rule: the full gate runs again when a scope file's code, comments stripped, or
a build configuration moved; only the quick layers run again otherwise. NatSpec enters the compiler's metadata (`foundry.toml` sets no
`bytecode_hash`), so a review builds at the commit it reviews. Most rows
of § "Verification evidence" name `927013e75`; it is neither a baseline nor a tag.
The benches have run since at `78b87a85d`, the release commit, and
`docs/VERIFICATION_MAP.md` § 14 holds those results.

## Scope

Figaro resolves a process on one of two paths. The **direct path** is
`FigaroCore`: `commit` and `resolveProcess`. The **batch path** resolves many
processes under one SP1 proof, in four parts:

| Part | Also called | Where | Status |
|---|---|---|---|
| The on-chain verifier | the batch verifier | `src/core/verifier/` | In scope |
| The proof program | the guest; the mirror of `FigaroCore` | `prover/program/`, `prover/lib/` | In scope |
| The relay | the sequencer | `prover/sequencer/` | In scope |
| SP1 | the zkVM, the routed verifier contract | Succinct's crates and contracts | Trusted; the project's use of it is in scope |

### In scope — Solidity

| Directory / file | Contents | Lines of code (physical) |
|---|---|---|
| `src/core/kernel/` | `FigaroCore.sol`, `CommitmentTypes.sol`, `ExactPull.sol` | 153 (293), 43 (89), 14 (34) |
| `src/core/attestation/` | `AttestationCoordinator.sol` | 76 (215) |
| `src/core/verifier/` | `FigaroBatchVerifier.sol`, `ISP1Verifier.sol` | 508 (1,083), 7 (24) |
| `src/registries/` | `KeyRegistry.sol`, `MembersRegistry.sol` | 57 (189), 60 (256) |
| `src/rewards/` | `UsageCounter.sol`, `RpgfMinter.sol`, `FlorinToken.sol`, `IFlorinMinter.sol`, `ProcessDesignKind.sol` | 240 (596), 154 (369), 52 (100), 4 (11), 2 (11) |
| `src/composability/` | `WitnessSwapAndCommitCoordinator.sol` | 131 (315) |
| `script/DeployBase.s.sol` | The deployment every chain's script runs: `DeployBase`, and `DeployPublicStack`, the deployment mainnet and Sepolia share | 208 (476) |
| `script/Deploy.s.sol` | The devnet deploy | 118 (289) |
| `script/DeployMainnet.s.sol` | The mainnet deploy: `DeployPublicStack` with nothing added, the audited mainnet surface | 3 (18) |
| `script/DeploySwapCoordinator.s.sol` | The swap coordinator alone, onto a live stack | 24 (54) |

### In scope — Rust

`prover/` is one Cargo workspace of five crates (`prover/README.md`); three are
in scope.

| Crate | Package | Files, lines of code (physical) | What it is | What a defect costs |
|---|---|---|---|---|
| `prover/program/` | `figaro-prover` | 1, 9 (13) | The guest's entry point: reads the batch and the witness of the entries it touches, runs the mirror, commits the public values | A batch the chain resolves wrongly |
| `prover/lib/` | `figaro-kernel` | 8, 1,930 (2,877) | The mirror of `FigaroCore`'s commit and resolve, the attestation's inclusion gate, the operation stream, the public values, the state tree and the witness the guest reads, the usage claims | A batch the chain resolves wrongly |
| `prover/sequencer/` | `figaro-sequencer` | 11, 4,954 (7,114) | The relay: admits signed operations, forms batches, proves them, calls `settleBatch`, rebuilds its state from the chain | Liveness and griefing |

The figures count the files under each crate's `src/`, net of their inline
test modules.

### In scope — configuration

| File | What it decides |
|---|---|
| `foundry.toml` | Compiler version (0.8.39), EVM version (cancun), optimizer (200 runs), remappings, the files a test may read and write |
| `scripts/deploy-mainnet.sh`, `scripts/deploy-common.sh` | The mainnet deploy's guards, the ones it shares with the Sepolia deploy kept in `deploy-common.sh`, and `--via-ir`, the pipeline the deployed bytecode is compiled with |
| `scripts/check-sp1-gateway-route.sh` | The deploy-time lookup of the SP1 verifier Succinct's gateway routes, which the batch verifier binds (never the gateway) |
| `prover/Cargo.toml` | The workspace; `[patch.crates-io]` routes the guest's signature recovery through SP1's patched `k256` |
| `prover/Cargo.lock` | Every Rust dependency's exact version, SP1's among them; the verification key is a function of it |
| `prover/rust-toolchain.toml` | The Rust release (1.93.0) the guest and the relay are built with |
| `prover/lib/Cargo.toml` | The guest's dependencies |
| `prover/program/Cargo.toml`, `prover/sequencer/Cargo.toml`, `prover/script/build.rs` | The guest's and the relay's dependencies; the build step that compiles the guest the relay embeds |

### Trusted, not reviewed

SP1 is trusted for one property: a proof accepted under `programVKey` came from
the program with that key. Its use is in scope: `ISP1Verifier.sol`, the one
`verifyProof` call in `settleBatch`, the guest's SP1 calls
(`prover/program/src/main.rs`), the patched `k256`, `ecdsa` and `rfc6979` the
guest recovers signers with (`prover/Cargo.lock`), the relay's proving calls
(`prover/sequencer/src/prover.rs`) and the route lookup at deploy. The other
dependencies are in § "Actors, privileges and external dependencies".

### The guest and its verification key

The verification key is a function of the guest's bytes. A changed guest is a
new key, and a new key is a new `FigaroBatchVerifier` at a new address. The
guest that counts is built inside SP1's image (`scripts/prover-box/provision.sh`,
then `scripts/prover-box/build-guest.sh`), since the ELF does not reproduce
across operating systems; the relay derives the key from the guest it embeds
(`sequencer --vkey`) and refuses to start when the deployed `programVKey()`
differs.

### Out of scope

- `src/mocks/`, `src/echidna/`: test doubles and fuzzing harnesses, never deployed to mainnet
- `test/`, `certora/`, `formal/`: the verification harnesses, evidence for the audit, not its subject
- `prover/script/`: the host-side proving harness, except its `build.rs`, which the relay's build runs; `prover/test-support/`: what the Rust tests share
- `script/DeploySepolia.s.sol`, `script/DeployBatchVerifier.s.sol`, `script/MintTokens.s.sol`: testnet and devnet scripts
- `frontend/`, `sdk/`: the client. `@figaro-protocol/sdk/clauses` validates a clause's content before a party signs; no contract and no proof in this scope validates content.

### Change policy

A change to a path in scope is:

1. Scoped to a finding or an accepted-risk item, and recorded with it
2. Written test-first, and reviewed by someone other than its writer
3. Followed by the gate (§ "Validation commands — the verification gate"): every layer, the formal suites included, when `gate_layers` says "full gate" (a signature change silently orphans a CVL spec that calls it); the quick layers otherwise
4. For the guest: followed by a rebuilt guest, a re-derived key and a verifier deployed with it
5. Followed, in the same change, by this document: its descriptive sections, its line counts, and each evidence row re-measured, with the revision it was measured at

A change to `test/`, `frontend/` or `sdk/` needs no re-audit unless it exposes
new on-chain surface.

## Build and validation commands

### Build

```bash
git clone --recurse-submodules https://github.com/figaro-protocol/Figaro.git
cd Figaro && git checkout <the commit under review>
foundryup --version v1.5.1
forge build --via-ir                 # the pipeline the deployed bytecode is compiled with
cd prover && cargo build --locked    # Rust at prover/rust-toolchain.toml; SP1's toolchain (sp1up) at the release Cargo.lock names
```

Without the SP1 toolchain, `cargo build --locked -p figaro-kernel`
builds the guest's crate; the relay and the program embed the guest and
need it. The default profile compiles the legacy pipeline (coverage, the
pre-commit hook, the mutation runs); the deployed bytecode is the IR pipeline's.

### Validation commands — the verification gate

The gate is every row at exit code 0 with the stated result. Prerequisites
and environment: `docs/LOCAL_DEV.md` § "Commands"; the tests themselves are
under `test/`, `formal/`, `fuzz/`, `prover/`, `sdk/tests/` and `frontend/tests/`.

| Command | Expected |
|---|---|
| `MAINNET_RPC_URL=<rpc> SEPOLIA_RPC_URL=<rpc> forge test --via-ir` | 0 failed, 0 skipped. Without the URLs the three fork tests, against mainnet's Permit2 and Sepolia's SwapRouter02, fail, each naming the variable it lacks |
| `./scripts/test-halmos.sh` | `✅ All 39 Halmos properties proved (10 FigaroCore + 9 MembersRegistry + 10 UsageCounter + 2 RpgfMinter + 8 KeyRegistry).` |
| `CERTORAKEY=<key> CERTORA_WAIT=1 ./scripts/test-certora.sh` | all 10 specs green, each `.conf` with `rule_sanity: basic`; the results table is the authority (`Failed on rule_not_vacuous` alone is the vacuity heuristic). The script first checks `certora/token-ops.inventory` against every token-moving call site, and refuses a named spec with no `.conf` before it dispatches any |
| `./scripts/test-echidna.sh` | every property holds on both harnesses (Core, FlorinToken) |
| `./scripts/test-tla.sh` | all five models verify every invariant in their nine configurations, TLC exit 0, and the witness `RelayStateIsolateCap.cfg` is reported violated (`ResolutionUniverses.cfg`'s two named assumptions set FALSE is an experiment expected to fail) |
| `(cd formal/lean && lake build)` | the payoff comparisons behind the two Nash equilibria build with no error |
| `cd prover && cargo test --locked` | 0 failed, none ignored. The differential fuzz's Rust half (`prover/lib/tests/fuzz_stream.rs`) needs the `cross-impl-fuzz` feature and runs in the next row. Without SP1, `cargo test --locked -p figaro-kernel` runs the guest's crate |
| `./scripts/test-cross-impl-fuzz.sh [seed]` | `✅ The implementations agree on every operation and agreement`, with the rounds and the seed; the same seed reproduces a run |
| `scripts/prover-box/build-guest.sh` on a host prepared by `scripts/prover-box/provision.sh` | the ELF's SHA-256 and the verification key |
| `cd sdk && npm test`, then `npm run test:chain` | no failing file. `npm test` leaves out the seven chain files (`CHAIN_TEST_FILES`, `sdk/vitest.chain.config.ts`); `npm run test:chain` runs them against an Anvil (at `ANVIL_URL`) and, for the four batch files, the relay's release binary, and each fails, never skips, without them |

## The system on one page

Figaro is a bonded-commitment protocol: two parties who have never met trade
under two mechanisms, each with its own Nash equilibrium (`docs/THEORY.md`),
with no arbitrator, no timeout and no administrator. `docs/LEXICON.md` defines
every noun; the ones this document uses:

- A **process** is one buyer's run of a trade: its **orders**, resolved together. An order is one buyer–seller commitment, an EIP-712 struct (`CommitmentTypes.Commitment`) both parties sign off-chain and anyone may submit. The **buyer** (`rootBuyer`, the same wallet in every order of a process) pays and is the only party who can resolve; a **seller** adds value in one order.
- **Payment** P_i is what order i moves from buyer to seller. **Cumulative value** G_i (`runningTotal`) is the total payment through order i; each later order extends the process's accumulator by exactly its payment.
- `commit` pulls the **bonds** into `FigaroCore` in the process's one ERC-20: the buyer 2·P_i, the seller 2·G_i. **Resolution** is one call by the buyer over every active order: each seller receives 2·G_i + P_i and the buyer P_i per order, every payment made and every bond refunded, atomically. Nothing else moves a bond.
- A **clause** is a reusable term, listed in `KeyRegistry` under the clause kind and the keccak256 of its spec's canonical bytes without the top-level `block`. An **agreement** is the clauses composed for one order, every field filled; its merkle root is the commitment's `checkoutHash`. A **registered agreement** (the agreement kind) and a **process design** (the process design kind, a merkle root over registered agreements) are value-free designs. `KeyRegistry` is one list: an entry is found by its kind and its key together, under one stake for every kind. A **designer** registers any of the three under a stake; only a process design earns from the designers' reserve.
- An **attestation** is a party's statement about a clause of its own open order, bound by merkle proof to the agreement: through `AttestationCoordinator` on the direct path, authorized by `msg.sender`; inside the proof on the batch path, authorized by the party's ECDSA signature or by bytes its own wallet code validates (ERC-1271, asked by the verifier, which reverts the batch on any other answer). On both paths it carries the clause data's hash and the inclusion proof, and neither path validates its content.
- A **member** is a wallet staked in `MembersRegistry`, with a withdrawal cooldown; `liveSince` is the time its present stake began. **Designer rewards**: `UsageCounter` attributes each resolved process once to the one process design its first order's provenance leaf names, and tallies each process design per half-year period by the (process, seller) pairs counted under it, each seller's member stake and the process design's own registration having stood the seasoning time, in one tally both paths feed; `RpgfMinter` finalizes each closed period in order, allocating `1 / divisor` of the reserve left to a period with counted use and nothing to one without, and mints to each process design's designer of record its tally's share of that allocation in **florins** (`FlorinToken`, one billion cap).
- **The batch path.** The guest runs inside the zkVM over a stream of signed operations and commits nine public-value words. The relay collects operations, proves, and calls `settleBatch`, which is permissionless: it checks the proof, the public values (previous state root, chain id, its own address, a batch timestamp no later than its own block, of any age) and four calldata hashes, refuses a commit whose deadline is before its own block, asks a buyer's wallet code about a wallet-code resolve and an attesting party's wallet code about a wallet-code attestation (emitting it on the magic value), reverting on a refusal of either, moves the tokens (every pull before any payout), re-emits the Core's events, hands the uses to `UsageCounter` inside a try/catch, and advances the root. The two paths share no state: a process opened on one resolves on it, and `UsageCounter` is where they meet.
- `WitnessSwapAndCommitCoordinator` sources a commit's bonds through a Permit2 witness transfer and a SwapRouter02 swap in the same transaction, then calls `FigaroCore.commit`.

`docs/SCALING_STRATEGY.md` draws the batch path; each contract's NatSpec states
its surface.

## Actors, privileges and external dependencies

No contract has a privileged role. `commit` never reads `msg.sender`;
`resolveProcess` is gated by presence (`msg.sender == rootBuyer`).

| Actor | Can | Cannot |
|---|---|---|
| Buyer | sign an order; resolve its own process, directly or by a `ResolveProcess` authorization on the batch path (its key, or bytes its wallet code validates under ERC-1271); attest on its own orders | resolve a process it did not open, or part of one |
| Seller | sign an order; attest on its own orders | move any bond; resolve |
| Designer | register a clause, registered agreement or process design under a stake; withdraw the stake once (the binding stays); claim rewards on its process designs while their stakes and its member stake are live | edit or remove a registration |
| Member | register, update its profile, request withdrawal, withdraw after the cooldown | act for another wallet |
| Batch submitter (the relay, or anyone) | call `settleBatch` with a valid proof over the current root | fabricate an operation, move a token the public values do not bind, replay a proof whose batch moved the root (`DESIGN_DECISIONS.md` #27 covers one that did not) |
| `FigaroBatchVerifier` | call `UsageCounter.applyBatchAccrual`, its one caller, fixed at construction | mint, edit a tally, block a resolution (`DESIGN_DECISIONS.md` #15, #19) |
| `RpgfMinter` | mint florins within its registered cap, by tally, per finalized closed period | exceed a period's allocation or its cap |
| Florin deployer | register minters until `renounceDeployerMint`, which the mainnet script calls in the same broadcast | anything after the renounce |
| DAO treasury | hold the 300M florins the genesis mint sends it | any protocol write |

Every state-changing external function in scope, and who may call it:

| Contract | Function | Caller |
|---|---|---|
| `FigaroCore` | `commit` | anyone holding both parties' signatures; the bonds are pulled from the signers |
| `FigaroCore` | `resolveProcess` | the process's `rootBuyer`, over every active order |
| `AttestationCoordinator` | `attestAsSeller`, `attestAsBuyer` | the order's seller, the order's buyer |
| `FigaroBatchVerifier` | `settleBatch` | anyone, with a valid proof over the current state root |
| `KeyRegistry` | `register` | anyone, with the exact stake; first write wins per (kind, key); the zero kind and the zero key refused |
| `KeyRegistry` | `withdrawDeposit` | the registrant, once |
| `UsageCounter` | `recordUse` | anyone, over a resolved direct-path order; with the provenance leaf's merkle proof for a process's first order |
| `UsageCounter` | `applyBatchAccrual` | `FigaroBatchVerifier` only |
| `RpgfMinter` | `claim`; `finalize` | a live member that registered every process design it passes, once per closed period; anyone, for closed periods in order |
| `FlorinToken` | `registerMinter`, `renounceDeployerMint` | the deployer, until the renounce |
| `FlorinToken` | `mint` | a registered minter, within its cap |
| `MembersRegistry` | `register`; `updateProfile`, `requestWithdrawal`, `withdraw` | anyone, with the stake; the member itself |
| `WitnessSwapAndCommitCoordinator` | `swapAndCommit` | anyone holding both commitment signatures and the Permit2 witness signatures |

| External dependency | Bound where | Trusted for |
|---|---|---|
| OpenZeppelin Contracts 5.5.0 | `lib/`, pinned submodule: ECDSA, EIP712, SafeERC20, ReentrancyGuard, MerkleProof, ERC20 | library correctness |
| Permit2 (canonical address) | `WitnessSwapAndCommitCoordinator` constructor; where `SWAP_ROUTER` is set the deploy script requires code there, and where it is unset the script deploys no swap coordinator and reads no `PERMIT2` | witness-transfer semantics, on the swap leg only |
| Uniswap SwapRouter02 | the same constructor; the deploy script probes `factory()` and `WETH9()` | executing the swap the witness commits to |
| The routed SP1 verifier | `FigaroBatchVerifier` constructor, immutable beside `programVKey`; the constructor reads `VERIFIER_HASH()` and refuses a gateway (`VerifierNotPinned`), so no route owner can change it | proof soundness |
| SP1 zkVM and crates; the patched `k256`, `ecdsa`, `rfc6979` | `prover/Cargo.lock` | executing the guest as written |
| `alloy-primitives`, `serde` | compiled into the guest | hashing and ABI encoding; reading the batch's input |
| IPFS | content behind every on-chain hash | availability, never integrity (`docs/DATA_LAYER.md`) |
| The process's ERC-20 token | fixed by the first commitment; `FigaroCore.commit` pulls it and `resolveProcess` pays it, and `FigaroBatchVerifier` does the same on the batch path | moving exact amounts; an issuer that freezes, pauses, upgrades or rebases it holds every process in it (known issue 4) |
| A party's wallet code | `FigaroBatchVerifier` calls the account's `isValidSignature` (ERC-1271) for a resolve or an attestation the wallet's code authorizes | answering in the transaction as it answered the relay's simulation (known issue 3) |

No oracle, no bridge, no upgrade proxy, no pause. What each cryptographic
dependency breaks if it fails, and the remedy: `docs/CRYPTOGRAPHY.md`.

The mainnet deploy (`script/DeployMainnet.s.sol`, which runs `DeployPublicStack` in `script/DeployBase.s.sol`) fixes these, each immutable
once deployed: a registration stake of 0.05 ETH in the list of keys, one
figure for every kind; a member stake of 0.05 ETH with a 28-day cooldown; a
seasoning of 90 days; 256 half-year reward periods from `RPGF_GENESIS`, each
with counted use releasing 1/32 of the reserve left (`RELEASE_DIVISOR`; 600M,
the minter's cap, at deploy); a genesis mint of 70M (founders), 30M (supporters),
300M (DAO treasury). In the verifier, `PUBLIC_VALUES_LENGTH` is 288 bytes, and no constant bounds
the age of a batch's timestamp. The relay's bounds (`MAX_BATCH_OPS`, the
re-queue count, `DEFER_WINDOW_SECS`, the mempool and rate limits, the gas plan)
are its operator's settings, never the protocol's: `prover/sequencer/README.md`.

## Invariants

The properties the review is asked to break, by the ids
`docs/VERIFICATION_MAP.md` § 2 defines; each id's row in § 3 (K), § 4 (A) or
§ 5 (E) maps it to code, tests and formal layer.

- **K-1** The buyer's bond is twice the payment, the seller's twice the cumulative value (§ 3)
- **K-2** Only the root buyer can call `resolveProcess` (§ 3)
- **K-3** A process resolves every active order together, or none (§ 3)
- **K-4** No timeout and no administrative exit from an active process (§ 3)
- **K-5** A process's cumulative value only increases, by exactly each order's payment (§ 3)
- **K-6** Resolution is a direct ERC-20 transfer; the Core keeps no internal ledger (§ 3)
- **K-7** A process is bound to one token at its root order (§ 3)
- **K-8** Both parties' EIP-712 signatures are verified on every commit (§ 3)
- **K-9** An order's hash is `keccak256(processId ‖ structHash)` (§ 3)
- **A-1–A-6** Conservation, solvency, cumulative integrity, active count, resolution always possible (§ 4)
- **A-7** A fee-on-transfer token is rejected at the pull (§ 4)
- **A-8** The Core holds exactly the bonds of its committed orders (§ 4)
- **A-9** Resolution moves exactly the payment buyer → seller and refunds both bonds whole (§ 4)
- **E-1** Only a party to the order attests on it (§ 5)
- **E-2** A registration is never overwritten (§ 5)
- **E-4, E-5** The member stake's two-step reclaim, and the stake mechanics the reward's Sybil bound assumes (§ 5)
- **E-6** The florin's supply never exceeds one billion (§ 5)
- **E-7** Batch usage is proof-gated, counted once ever, route-blind (§ 5)
- **E-9** Every persistent effect of `settleBatch` is bound by a public value (§ 5)
- **E-10** Every immutable the deploy scripts set reads back as given (§ 5)
- **E-12** Membership in an agreement is proved, never looked up (§ 5; § 2 does not list it)
- **E-13, E-16** A batched process is a process in every respect a reader or a party can test, and resolves by what resolves it on the Core (§ 5, § "E-13 — the two paths, operation by observable")
- **E-14** The batch path's resolve authorization pays exactly what the buyer signed (§ 5; § 2 does not list it)
- **E-15** A batched attestation discloses what a direct one discloses (§ 5)
- **E-17** A claim mints a share of its period's allocation, once per process design, to its designer of record (§ 5)
- **E-26** A seller and a process design count only once their stakes have stood the seasoning time (§ 5)
- **E-27** A process is attributed once, by its first order, to one process design (§ 5)
- **E-28** Each finalized period with counted use allocates `1 / divisor` of the reserve left, a period with none allocates nothing, and the allocations never pass the reserve (§ 5)

## Review goals and areas of concern

**Worst case.** Bonds lost or moved through a defect rather than through a
documented case: a resolution by anyone but the buyer, a bond that leaves the
Core other than at resolution, or a batch resolution the direct path would
have refused.

**Areas of concern, in order.**

1. The payoff table both Nash equilibria rest on: signature or domain-separator replay, accumulator manipulation, reentrancy through the token, an order that resolves a process it does not belong to. The Core is two functions; everything below composes with it.
2. The batch path's seam between languages. `settleBatch` is the largest function in scope and the guest decides what it moves: a forged or mis-bound proof, public values the Core would refuse, the verifier's one write into `UsageCounter` doing more than accrue, the off-chain state the root commits to. Where two implementations of one rule meet (Core and mirror, relay and its readers) is where this codebase has broken.
3. Reward and stake economics: inflation or Sybil accrual through `UsageCounter` and `RpgfMinter`, an attribution a stranger can steer or race, seasoning read against another time than the count's, a finalization out of order or twice, a release that passes the reserve left; the registries' withdrawal accounting.
4. The token boundary: the Permit2 witness digest and the SwapRouter02 call in `WitnessSwapAndCommitCoordinator`; non-standard ERC-20s beyond the fee-on-transfer rejection.
5. The attestation gate: inclusion and attest-after-resolve, in the signed form and the wallet-code form, agreeing with `AttestationCoordinator` and the Core.
6. The relay: liveness under a hostile client (admission, the batch cap, the re-queue bound, deferral), its keys (`SEQUENCER_PRIVATE_KEY` pays gas, `NETWORK_PRIVATE_KEY` the prover network; neither grants a protocol privilege), and what it serves.

**Questions for the auditor.**

1. Can any sequence of `commit` calls make `resolveProcess` pay a seller other than 2·G_i + P_i, or the buyer other than P_i, per order?
2. Can a valid proof over a stale or foreign state be replayed, given the `prevRoot`, chain id, verifying-contract and timestamp checks?
3. Can the try/catch around `applyBatchAccrual` swallow anything but a whole-call gate revert (period, provenance leaf)?
4. Is a process design's tally, one count per (process, seller) pair, manipulable at a cost below the registration stake plus the member stakes it requires?
5. Does the Permit2 witness in `swapAndCommit` bind every field a signer would want bound, so a relayer cannot substitute a route?
6. Can any operation stream make the guest commit public values `settleBatch` accepts that `FigaroCore` would have refused?
7. Does the state root bind everything the next batch depends on?
8. Is the `ResolveProcess(processId, runningTotal)` authorization (`DESIGN_DECISIONS.md` #21) replayable, or applicable to orders the buyer did not accept? In its wallet-code form (`_resolveByWalletCode`, `_checkWalletCode`), and in the wallet-code attestation (`_attestByWalletCode`, `_askAttesterCode`, `_askCode`), can a stream make the verifier ask another code, about another digest than the guest applied, emit an `Attestation` for a party whose code did not validate it, land a batch without the `Attestation` of a `0x05` entry in its stream (any answer but the magic value is `WalletCodeAttestationRefused`, an account with no code `AttesterHasNoCode`), or reach state the batch then reads?
9. Can one client stall the relay, or exhaust its re-queue, at a cost below its own rate-limit budget?

**Intended behaviour.** `docs/DESIGN_DECISIONS.md` is the catalogue; the
entries this scope touches are #1–#5, #9, #10 and #12 (the Core), #6 (the
attestation window), #7 and #14–#20a (registries and rewards), #21 and #24–#27
(the batch path, the process design tree, the witness form), #38, #41, #43 and
#46–#48 (the claim's backstop, the forfeit, the use, seasoning, attribution and
the release). The
relay's behaviour, each with its test, is `prover/sequencer/README.md`. What
neither covers:

- `FigaroCore` accepts a signature with `v` of 27 or 28 only, as OpenZeppelin's `ECDSA` does; the mirror refuses any other `v` itself (`eip712.rs`, `recover_signer`), and the differential fuzz feeds both sides high-s and 0/1 recovery-id signatures. The high-s twin `(r, n − s, v')` of a valid signature is refused by name natively (`prover/lib/tests/signature_malleability.rs`) and inside the zkVM, where the guest runs on SP1's patched `ecdsa`/`k256` (`prover/script/tests/guest_program.rs`, `guest_program_rejects_the_high_s_twin_of_the_buyer_signature`; on the host the twin recovers the same buyer, so the abort is the s check's).
- The Core's parties are recovered ECDSA signers, so a contract wallet is never a party: it transacts through a key it controls (`DESIGN_DECISIONS.md` #4 covers code a buyer's wallet installed).
- `resolveProcess`'s `RunningTotalOverflow` guard is unreachable while the token keeps the Core's balance: the process's bonds already held total at least four times the value.
- `FlorinToken.renounceDeployerMint` emits `DeployerRenounced` and sets `deployerMintRenounced`, the state a contract reads.
- `FlorinToken` reads a cap of zero as "not a minter": a minter registered with a zero cap is indistinguishable from an unregistered one, and can be registered again.
- The scope holds no `unchecked` block. `UsageCounter._count` adds one to a process design's tally and one to the period's total tally in checked arithmetic (`src/rewards/UsageCounter.sol:559-561`); a seller of a process is recorded once ever (`sellerCounted`), so each is bounded by the sellers of resolved processes.
- No crate in scope has an `unsafe` block. The mirror returns every refusal as a `KernelError`; the guest's entry point ends on it, so a batch the mirror refuses has no proof.

## Accepted risks and known limitations

| # | Risk or limitation | Owner |
|---|---|---|
| 1 | A buyer's lost key locks its active processes' bonds for good, unless code its wallet installed while it held the key resolves for it | `DESIGN_DECISIONS.md` #4 |
| 2 | A process's order count is bounded by the gas one transaction may spend; larger designs compose across processes | `FigaroCore.resolveProcess` NatSpec; `docs/SCALING_STRATEGY.md` |
| 3 | A party who revokes its allowance between the relay's funding check and `settleBatch` sinks that batch once; the relay names it, dead-letters its operations, re-queues the rest, and each refusal costs the others one re-queue. A party's wallet code that answers the relay's `eth_call` otherwise than the transaction does the same at no cost, through a wallet-code resolve or a wallet-code attestation alike; the relay then dead-letters the batch's wallet-code operations alone. Wallet code can also make a batch dear without refusing it: the verifier forwards the code all the gas left, so code that burns it and then answers yes lands the batch at a cost up to the relay's budget for the tick, and nothing names that wallet; an estimate above that budget is refused before anything is sent (`submitter::submit_batch`). A refusal that names nobody in a batch with no wallet-code operation dead-letters nothing at once: the relay tries the batch's operations in halves, each alone, so the one that reverts alone is dead-lettered alone; each split costs two `settleBatch` calls, and past a budget of ⌈log2 n⌉ + 8 splits a set refused again is dead-lettered unattributed (`ISOLATION CAP` on `/status`), so more offenders in one batch than the budget covers still cost honest operations their batch. Measured by simulation over a batch of 100: three offenders already exceed the budget, four cost as many as 50 honest operations, and eight as many as 79, the worst of 3,000 random batches each; an offender costs its submitter nothing. One refused batch costs the relay up to 31 proofs. The queue waits while the halves are tried, so the stall can expire deferral windows and commit deadlines, and each refused try drops that tick's usage claims | `prover/sequencer/src/submitter.rs`, `classify_deterministic_revert`; `prover/sequencer/src/mempool.rs`, `isolate`; `formal/RelayState.tla` (`IsolateSpec`) |
| 4 | Fee-on-transfer tokens are refused at the pull; rebasing tokens are not detected; a token that blocklists, pauses or is upgraded against a party or the Core holds every process that party sits in, since resolution is atomic | `DESIGN_DECISIONS.md` #9 |
| 5 | A batch's proof does not expire: `settleBatch` bounds the batch timestamp only to be no later than its own block, so a proof of any age lands while its previous root is current. No commitment is bonded past its deadline: the verifier reads each commit's deadline in the operation stream and reverts with `DeadlineExpired` when it is before its own block, as `FigaroCore.commit` does | `FigaroBatchVerifier.settleBatch`; `DESIGN_DECISIONS.md` #27 |
| 6 | The state behind the verifier's root is not stored on chain: every landed batch logs its operation stream (`BatchOperations`) and the Core's events, and a relay started with `REBUILD_FROM_CHAIN=1` rebuilds it; history expiry would reach these logs as it reaches the Core's events | `prover/sequencer/src/rebuild.rs`; `prover/sequencer/README.md` § "The state behind the root" |
| 7 | An operation deferred at batch formation waits `DEFER_WINDOW_SECS` from its own first deferral, not until its dependency arrives; operations that never apply, naming an honest process, take drain room in its group | `prover/sequencer/src/mempool.rs`; `prover/sequencer/README.md` § "Mempool bounds"; `formal/RelayState.tla` `DeferSpec` |
| 8 | No contract and no proof validates an attestation's content: a batched attestation binds what the coordinator binds, and a reader checks a disclosed content against the spec its clause key names | `DESIGN_DECISIONS.md` #26 |
| 9 | The batch path's resolve authorization carries no nonce and no deadline | `DESIGN_DECISIONS.md` #21 |
| 10 | A state-neutral batch's proof can land again at any time until the root moves; a repeat moves no token and counts no use a fresh proof could not | `DESIGN_DECISIONS.md` #27 |
| 11 | No proof shows that the Rust implements the Core: six Kani harnesses prove the bond and payout arithmetic alone, and the mirror is held to the Core by vectors and the differential fuzz, not by a proof of equivalence; the batch state tree (`prover/lib/src/state_tree.rs`), new, is held by hand-computed vectors, a refusal test per check and two property tests (random histories, and honest witnesses mutated at random), not by a proof | `docs/VERIFICATION_MAP.md` § 14 |
| 12 | The relay is mutation-tested in part, 58 of 878 mutants; mutation testing covers the whole of the guest's crate | `docs/VERIFICATION_MAP.md` § 14 |
| 13 | The Sepolia verifier pins an earlier guest's key; this tree's guest is not deployed | `docs/VERIFICATION_MAP.md` § 14 |
| 14 | A verifier deployed after the florin's deploy earns no florins for its uses: the counter names one batch verifier, the minter one counter, and the florin's minter list is closed, each for good. A change to the guest therefore ends the batch path's rewards on that deployment; the direct path keeps counting | `DESIGN_DECISIONS.md` #15 |
| 15 | A first order built outside the SDK with two provenance leaves attributes its process to whichever is presented first, once | `DESIGN_DECISIONS.md` #47 |

## Verification evidence

Each result stands at the revision its row names; most name `927013e75`
(§ "The baseline commit"). The designer-rewards change came after it: for `UsageCounter`, `RpgfMinter`, `MembersRegistry`,
`FigaroBatchVerifier`, the guest and the relay, a row naming `927013e75` is of
other code, and `docs/VERIFICATION_MAP.md` § 14 has the runs at the release
commit, `78b87a85d`, which holds that change. Which invariant each bench
carries is `docs/VERIFICATION_MAP.md`; its § 14 is the per-component matrix
these rows summarize, with every run's id and job.

| Bench | What it covers | Result | Revision |
|---|---|---|---|
| Foundry, `forge test --via-ir` | every contract's behaviour, the deploy wiring, the cross-language vectors | 613 of 613 pass, none skipped; the three fork tests pass against live nodes in their own job | `927013e75` |
| Halmos | `FigaroCore`, `MembersRegistry`, `UsageCounter`, the three registries | 41 of 41 proved; the three registry contracts and their properties are gone from this tree, replaced by `KeyRegistry` | `927013e75` |
| Certora | the ten specs: `FigaroCore`, `FigaroCoreSums`, `TokenOpsVerification`, `AttestationCoordinator`, `FlorinToken`, `RpgfMinter` and `RpgfMinterAuthor` (both built without via-IR), `SwapCoordinatorTokenOps`, and `BatchVerifierTokenOps` and `BatchVerifierStateRoot`, each narrowed to the step it is about | every rule verified with its vacuity check; `FigaroCoreSums` also at six unrollings (§ 14) | `927013e75` |
| Certora, mutation checks | `BatchVerifierTokenOps`, `BatchVerifierStateRoot` | each rule fails on a mutant; the one `BatchVerifierStateRoot` survivor is caught by Foundry (`VERIFICATION_MAP.md` § 10) | `7e0b3b43`, `1d94596e` |
| Echidna | `FigaroCore`, `FlorinToken` | 15 of 15 properties hold | `927013e75` |
| TLA+ | five models in nine configurations (the Core, the florin, the swap coordinator, the two paths composed, the relay) | no error in the nine configurations, and the relay's reachability witness violated as required (§ 14) | `927013e75` |
| Lean 4 | the best responses over the A-8/A-9 payoff table, the merkle binding, the state tree | builds, no `sorry` | `927013e75` |
| Rust, `cargo test` | the guest against the Core, the state tree, the guest in the executor | 0 failed, none ignored | `927013e75` |
| Rust, `cargo test -p figaro-sequencer` | the relay | 58 unit, 130 integration, 0 failed | `927013e75` |
| Differential fuzz | Core operations (wallet-code resolves among them) and agreements: the Core and the SDK as oracles of the mirror | no divergence over twelve seeds, eight on a checkout and four in CI | `927013e75` |
| Batch end-to-end, SDK → relay → verifier | batches on Anvil with the release binary: the lifecycle, a revocation, a skipped accrual, every model trace | 7 of 7 pass across the four batch files, the pass test through `proveAndSettle` among them | `927013e75` |
| Coverage, `scripts/coverage.sh` (legacy pipeline) | the twelve contracts then in scope that hold code (ten in this tree: the three registries are one list) | lines 697 of 698 (99.86%), statements 934 of 937 (99.68%), branches 186 of 189 (98.41%), functions 90 of 90; what is left uncovered is in `FigaroCore` (one line, two statements, two branches) and `FlorinToken` (one statement, one branch) | `927013e75` |
| Mutation, `mewt` (`.github/workflows/mewt-dispatch.yml`) | the twelve contracts then in scope that hold code (ten in this tree: the three registries are one list), every mutation type | 1,176 mutants, 1,166 caught, 10 uncaught, none timed out; the ten are the `DuplicateCommitment` guard (2) and the `RunningTotalOverflow` guard in `FigaroCore`, the genesis root's write and return in `FigaroBatchVerifier` (2), `UsageCounter`'s seller-seen write, `RpgfMinter`'s `score == 0` return (2) and `FlorinToken.mint`'s `MAX_SUPPLY` check (2), each read as unreachable or equivalent in § 14 | `927013e75` |
| Mutation, `cargo-mutants` (`.github/workflows/mutation-dispatch.yml`) | `figaro-kernel` | 309 mutants: 270 caught, 30 unviable, 9 missed, none timed out; the nine, a buffer's capacity (7), `2 * 2` for `2 + 2` (1) and an error's text (1), each read as equivalent in § 14 | `927013e75` |
| Static analysis | Slither 0.11.3, Semgrep (`p/smart-contracts`, `p/rust`), Clippy, `cargo audit` | Slither's High and Medium results equal the triaged set below; Semgrep no WARNING or ERROR; Clippy clean; `cargo audit` fails on no advisory but the five set aside at `927013e75` (the tree now sets three aside, below) | every push (`foundry-ci`, `prover-ci`, and `guards-ci`, the Dependency Audit CI); passed at `927013e75` |
| Real proof | two Groth16 proofs through Succinct's gateway, resolved by a `FigaroBatchVerifier` deployed with the guest's key | both accepted; bonds, payouts, re-emitted attestation and state root read from the chain | `cf6ba4ab`, on a Sepolia fork |
| Batch gas anchors against live receipts | the relay's plan (`prover/sequencer/src/gas.rs` `settle_gas_estimate`, from each transaction's own calldata) against the receipts of the seven `settleBatch` transactions on `FigaroBatchVerifier` `0x417A316F9B942a7f699Ed27cd88237C9b3E41b1a`, Sepolia blocks 12106569 to 12107150 | under `1ce96ade`'s anchors the first `settleBatch` (690,760) exceeded its plan (594,600) and the use's 270,000 sat under its live cost of about 366,000, both from EIP-8037's state-creation price; with a position at 120,000 and a use at 500,000 (`BatchGasCeilingTest`) every plan covers its receipt, the thinnest by 23,840 | `1ce96ade`, blocks 12106569–12107150 |
| Guest build, `scripts/prover-box/build-guest.sh` | the ELF and key the Sepolia verifier pins | ELF `36de7f99f3c06cb807316ad0c295e21e0e46fe2e84aa4cc55dd97885e4846de4`, key `0x00569b319e52c0a8c173cd333a88177ea189879df483b9003b8b31f1429447d9` | `2fd6a376` |

The guest's key at `927013e75`, built in SP1's image, is in
`docs/VERIFICATION_MAP.md` § 14; no deployed verifier pins it.

### Static analysis

`foundry-ci`'s `static-analysis` job fails when Slither's High and Medium
results differ from this triage, finding by finding (the detector, the function
and the statement text, never a line number), in either direction:

| Severity | Detector | Where | Verdict |
|---|---|---|---|
| High | arbitrary-send-erc20 (1) | `ExactPull._pullExact`, which `FigaroCore` and `FigaroBatchVerifier` inherit | Designed: `from` is a recovered EIP-712 signer (Core) or a net position bound by the proof's public values (verifier), never a caller-supplied address |
| Medium | incorrect-equality (3) | `MembersRegistry.withdraw` (`unlockAt == 0`); `requestWithdrawal` and `updateProfile` (`liveSince[msg.sender] == 0`) | Each compares a sentinel: zero is "nothing pending" (`DESIGN_DECISIONS.md` #14), and zero is "no live stake", since `register` writes the block's time, never zero, and `requestWithdrawal` deletes it |
| Medium | reentrancy-no-eth (1) | `settleBatch` writes `stateRoot` after calling `UsageCounter` | `nonReentrant`; the callee is fixed at construction, accepts only this caller and calls nothing back; the try/catch keeps its revert from unwinding the token legs |
| Medium | unused-return (1) | the `standing` tuple read in `RpgfMinter._isDesigner`, which leaves the registration time unread | Reads the fields it needs |

`cargo audit` sets three advisories aside in `prover/.cargo/audit.toml`, each
because no release of the crate's dependents takes the fixed version; the file
names each one's path and reason: RUSTSEC-2026-0344 (`ruzstd`), -0387
(`crypto-bigint`, compiled into the guest through SP1's patched `ecdsa`, where
execution is proven and holds no secret), and -0620 (`curve25519-dalek`, on the
host only through `sp1-curves`, whose AVX-512 backend compiles only under a
nightly compiler the host does not use).

## Reading list

| Document | Purpose |
|---|---|
| `docs/DESIGN_DECISIONS.md` | The intended patterns that look like vulnerabilities; read first |
| `docs/LEXICON.md` | Every noun, defined once |
| `docs/VERIFICATION_MAP.md` | Every invariant → code → test → formal layer; § 14, every bench's status |
| `docs-site/site/protocol/clauses.mdx` | The clause spec format, its hashes and its registration; the normative definition is `sdk/src/clauses/clause-spec.schema.json` |
| `docs/CLAUSES.md` | How a clause is added to this repository, and why the format has its limits |
| `docs/SCALING_STRATEGY.md` | The batch path's architecture and its trust analysis |
| `prover/README.md` | The five crates, the toolchain, how the tests run |
| `prover/sequencer/README.md` | The relay's trust model, routes, bounds and behaviour |
| `scripts/prover-box/README.md` | The host that builds the guest and makes real proofs |
| `SECURITY.md` | Reporting, the bug bounty, monitoring and incident response |
