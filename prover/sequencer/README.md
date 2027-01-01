# figaro-sequencer

The batch universe's public entry point: an HTTP relay that collects signed
protocol operations, assembles them into batches, proves each batch with SP1,
resolves it against `FigaroBatchVerifier`, whose logs **publish what it resolved**.

## Trust model — relay, not authority

`FigaroBatchVerifier.settleBatch` is **permissionless**: anyone can prove and
resolve a batch, so this sequencer is one relay among any number — run your
own. Its powers are to delay and to censor, never to withhold the state its
batches are built on (every landed batch logs its operation stream, and the
state behind the verifier's root is rebuilt from those logs, § "The state
behind the root") and, as long as the proof system holds, never to forge. (The proof is checked
over BN254, a curve now advised insecure: `docs/DESIGN_DECISIONS.md` § 51.) The SP1 proof binds
resolution to the EIP-712 structs both parties signed, and every admission
pre-check here (signature recovery, the mirror's witness gates) is the same
code the proof enforces — the mempool can only reject earlier, never accept
more. The endpoint holds the key of the operator's account, which signs `settleBatch`, pays its gas and draws what each order pays (`SEQUENCER_PRIVATE_KEY`, § "What an order pays"), and under `SP1_PROVER=network` the key that pays the prover network (`NETWORK_PRIVATE_KEY`). Neither grants a privilege. A new process can
always go to `FigaroCore` directly; a process opened on the batch path
resolves on the batch path, through any relay that holds the state behind the
verifier's root, and any relay can rebuild that state from the chain
(§ "The state behind the root").

### The chain carries what a batch resolved

`FigaroCore` resolves an order and publishes it: `OrderCommitted` /
`OrderSeller` carry the whole commitment struct,
`OrderResolved` / `ProcessResolved` the resolution facts. `FigaroBatchVerifier`
does the same for every batch: it emits those events, under its own address,
for every commit and resolution the batch carries, with the ids derived under
its own EIP-712 domain, and logs the batch's whole operation stream
(`BatchOperations`, bound to public value 7 before it is logged). So a
batched order is read from the chain as a direct one is, and a relay
publishes nothing a reader needs: it is transport. A relay that delays a
batch costs time; it cannot hide one, because the batch it lands carries its
own operation stream, and a relay started with nothing rebuilds the state
behind the verifier's root from those logs (`REBUILD_FROM_CHAIN=1`).

## Getting the binary

"Run your own" is the point — `settleBatch` is permissionless — so there are two
ways to get one, and the second is the one that proves anything.

**Prebuilt.** Each `v*` tag publishes
`figaro-sequencer-<tag>-<target>.tar.gz` for Linux x86_64 to the repo's GitHub
Releases, built by `.github/workflows/sequencer-release.yml`. Linux is the one
release target, by role: relay operation is server work, and a Mac developer
builds from source (below).
Download it, check the companion `.sha256` and the build-provenance
attestation (`gh attestation verify <archive> --repo <owner>/<repo>`, which
checks the archive against the Sigstore attestation of the run that built it),
extract, run. This removes a toolchain install; it grants nothing and implies
no hosted service.

**From source.** Needs the host Rust toolchain, Docker, Node and SP1 at the version
`prover/Cargo.lock` names. The guest program is built first, in SP1's image: a
guest built on the host can have another verification key, and a relay whose key
differs from the verifier's refuses to start. One script holds the recipe, and
the release workflow and each release body run the same one. It refuses a
checkout that is not clean at the commit it is given, pulls SP1's build image by
its pinned digest, builds the guest in it and puts it where the relay's build
reads it:

```sh
curl -L https://sp1up.succinct.xyz | bash && sp1up --version "$(bash scripts/prover-box/sp1-version.sh)"
bash scripts/prover-box/build-guest.sh "$(git rev-parse HEAD)"
bash scripts/prover-box/build-sequencer.sh --build-only
```

Each release body names the commit, both toolchain versions, the exact build
invocation, and the guest program's verification key (the value
`FigaroBatchVerifier` pins as `programVKey`), so a prebuilt binary can be
**rebuilt and compared** rather than trusted. The trust model above is unchanged
either way: the relay is transport, not authority, and what you verify is the
proof and the chain — never the provenance of a download.

## Proving cost

Proving is paid once per batch, never once per order, by whoever runs the
sequencer; no contract passes it on, and this relay charges no party for it. The
guest's cost in cycles is in `docs/VERIFICATION_MAP.md` § 14. No proof times
are published here: proof time, memory, and proof size
depend on your hardware, the batch size, and whether the k256 precompile
patch is active (pinned in `prover/Cargo.toml`). Measure your own setup with
the `figaro-prove-test` crate — from `prover/`:

```sh
SP1_REAL_PROOF=1 cargo run -p figaro-prove-test --release
```

This runs a real local CPU proof of the canonical batch and prints cycle
count, proof generation time, and proof size for your machine. Without
`SP1_REAL_PROOF=1` it only mock-executes (fast, no proof). `SP1_PROVER=cpu`
proves locally; `SP1_PROVER=network` submits the same program and
inputs to the Succinct Prover Network, paid by the requester's
`NETWORK_PRIVATE_KEY` (`src/prover.rs`). Because
`FigaroBatchVerifier.settleBatch` is permissionless, a proof produced any
other way — bigger hardware, or a third-party SP1 proving network — resolves
identically; this crate's local flow is one way to produce a proof, not the
only one.

Rough order of magnitude, so you can budget hardware before running the
benchmark above: local SP1 Groth16 proving is commonly reported, in general
(not as a figure this repo benchmarks or publishes), as tens-of-GB-RAM class
and wall-clock minutes-to-hours per proof on CPU. What this repo *does* say:
`prove_wrapped` (`prover/sequencer/src/prover.rs`) logs the proof's generation as
"this can take minutes", the manual exerciser (`prover/script/src/main.rs`)
calls its own real-proof stage "Slow (~minutes)", and before the pinned k256
secp256k1-precompile patch (`prover/Cargo.toml`), the ~7 EIP-712 ECDSA
signatures in the canonical batch alone cost ~19.8M SP1 cycles — the patch
exists to route that off the general-purpose RISC-V execution and onto the
SP1 secp256k1 precompile. With it the whole canonical batch executes in under a
million cycles (`docs/VERIFICATION_MAP.md` § 14). The
paid alternative to self-hosting is the **Succinct Prover Network** — a
decentralized proof marketplace: submit program + inputs, receive a proof —
covered in `docs/SCALING_STRATEGY.md` § "Proving Infrastructure — Succinct
(SP1)".

## Running locally against the local chain

The sequencer is started explicitly — `devup` does not launch it.

```sh
# 1. The local chain up (anvil + deployed contracts) via the usual devup flow.
# 2. Start the sequencer with the deployed addresses:
cd prover
RPC_URL=http://127.0.0.1:8545 \
FIGARO_CORE_ADDRESS=0x... \
BATCH_VERIFIER_ADDRESS=0x... \
DAO_ADDRESS=0x... FOUNDER_ADDRESS=0x... KEY_REGISTRY_ADDRESS=0x... \
SEQUENCER_PRIVATE_KEY=0x... \
cargo run -p figaro-sequencer --bin sequencer
```

The operator's account needs its EIP-7702 code first (§ "What an order pays").
`scripts/deploy-local.sh` sets the Delegation Framework on the local chain.

Against a `FigaroBatchVerifier` bound to `MockSP1Verifier`, the SP1 mock prover
suffices. For a real verifier, set `SP1_PROVER=cpu` so the sequencer self-proves
locally — or `SP1_PROVER=network` with `NETWORK_PRIVATE_KEY` to have the
Succinct Prover Network prove it (a relay operator without hardware; paid per
proof in PROVE by that operator; liveness only — the proof still verifies
against the vkey). The whole batch input goes to the network's provers; an
attestation carries fingerprints alone, so no party's content reaches them. Set `SP1_PROOF_MODE` to the proof FORM of the SP1 verifier the deployed
`FigaroBatchVerifier` is bound to — `groth16` (default) or `plonk`. The batch
verifier binds one routed SP1 verifier that names its circuit
(`VERIFIER_HASH()`) and refuses a gateway, whose owner could freeze a route
(`src/core/verifier/FigaroBatchVerifier.sol`, `verifierHash`). Succinct runs one
gateway per form (their `contracts/deployments/<chainId>.json` names both); the
deploy reads the verifier that gateway routes for the CIRCUIT version the SP1
prover you compiled with embeds (`SP1_CIRCUIT_VERSION` at the SP1 repo tag —
`scripts/check-sp1-gateway-route.sh` checks the route) and binds that verifier.
A proof of the other form is refused on-chain, so read the bound verifier's
form (`verifierHash()` on the batch verifier) BEFORE proving. Hardware (Succinct's stated
floors): Groth16 wrap ~14 GB RAM, PLONK wrap ~60 GB; both wrap through the
`sp1-gnark` Docker image unless sp1-sdk's `native-gnark` feature is on.

### Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `RPC_URL` | `http://127.0.0.1:8545` | Chain RPC endpoint; the relay reads the chain id from it once at startup (the EIP-712 domain's), and refuses to start when it cannot |
| `FIGARO_CORE_ADDRESS` | zero | EIP-712 verifying contract: the batch verifier, whose domain the batch path signs under; with `BATCH_VERIFIER_ADDRESS` set, any other value is a refusal to start |
| `BATCH_VERIFIER_ADDRESS` | zero | `FigaroBatchVerifier`; zero = prove-only dry run |
| `SP1_PROVER` | `mock` | `mock` (for a batch verifier bound to `MockSP1Verifier`), `cpu` (local), `network` (the Succinct Prover Network; `NETWORK_PRIVATE_KEY` = the requester key that pays in PROVE, the relay operator's cost); the names are exact and in lower case, and any other stops the relay at startup — who proves, and who receives the batch input: under `network`, the network's provers receive every operation (the signed commitments, the signatures, the clause keys and stages, and the fingerprints); no operation carries a clause's content |
| `SP1_PROOF_MODE` | `groth16` | `groth16` or `plonk` — the on-chain proof form; must match the SP1 verifier the deployed batch verifier is bound to |
| `SEQUENCER_PRIVATE_KEY` | none — required | The operator's account: it signs `settleBatch`, pays its gas and draws what each order pays (no protocol privilege); the relay refuses to start without it |
| `DAO_ADDRESS`, `FOUNDER_ADDRESS` | unset | The recipients of the DAO's and the founder's shares of the order fee. The project's site sends no order to a relay whose quote names others than its own |
| `KEY_REGISTRY_ADDRESS` | unset | The deployment's `KeyRegistry`, which the designer of an order's process design is read from. With all three unset the relay takes resolves and attestations and no commit; with some of them set it refuses to start |
| `BASE_FEE_HEADROOM_PCT` | `100` | How far over the latest base fee `GET /quote` reaches, in percent: the allowance a party grants covers a base fee that rises that much before its batch lands |
| `LANDING_SECS` | `3600` | How long the operator asks an allowance to stand, in seconds. Keep it over the time a batch takes to form, prove and land |
| `LISTEN_ADDR` | `0.0.0.0:3001` | HTTP listen address |
| `BATCH_INTERVAL_SECS` | `10` | Batch assembly tick |
| `MAX_BATCH_OPS` | `100` | Most operations one batch takes, oldest first — the operator's bound on what the prover finishes in one sitting; the rest wait for the next tick. The chain's bound is derived, never set (see The batch's bound) |
| `SETTLE_GAS_CAP` | `16777216` | The chain's cap on one transaction's gas (EIP-7825's 2^24, on a chain that enforces EIP-7825); a chain without it is told so here (Sepolia carries larger transactions), set below 95 percent of its block limit. It is the bound a batch-path process is admitted under, stable across ticks, and the tick's budget never plans past it; a value below what this relay plans for a `settleBatch` call resolving a one-order process (`gas::MIN_SETTLE_GAS_CAP`), or at or past 95 percent of the block limit read at startup, is a refusal to start |
| `MEMPOOL_MAX_OPS` | `10000` | Pending-op queue cap |
| `DEFER_WINDOW_SECS` | `600` | How long an operation deferred at batch formation waits, from its own first deferral, before it is dead-lettered with what was filtered behind it (see Mempool bounds) |
| `MAX_BODY_BYTES` | `1048576` | Per-request HTTP body cap |
| `REQUEST_TIMEOUT_SECS` | `10` | A request not answered by then is `408` |
| `MAX_IN_FLIGHT` | `256` | Requests served at once, across every route; the rest wait |
| `SUBMITS_PER_MINUTE_PER_IP` | `60` | Submissions one client address (an IPv6 address by its /64) may make a minute before `429`; `0` disables |
| `BROWSER_SUBMIT_ORIGINS` | empty | The page origins that may `POST /submit` from a browser: a comma-separated list of exact origins (`https://app.example`, `http://localhost:3100`), lowercase, no path. Empty or unset, no page submits from a browser. A wildcard, an empty entry or a malformed origin refuses startup |
| `RUST_LOG` | `figaro_sequencer=info,sequencer=info` | Log filter. Two targets: the library's modules log as `figaro_sequencer`, the binary's own lines (startup, every refusal to start, the batch loop) as `sequencer` — name both |
| `STATE_PATH` | `sequencer-state-<chain id>-<verifier>.json` | The relay's state, the preimage of the verifier's root (see The state behind the root); empty = in-memory only |
| `REBUILD_FROM_CHAIN` | unset | `1`: at startup this relay rebuilds the state behind the verifier's root from the chain alone, replaying every landed batch's operation stream from `REBUILD_FROM_BLOCK` (default `0`; the verifier's deployment block saves the scan), holding each root to its `BatchSettled`, and keeps the result as its state file before starting. Refuses, writing nothing, on the first batch whose two logs do not pair up in one transaction, whose stream does not decode or apply, or whose replay does not reach the root its `BatchSettled` names, and when the replay's last root is not the verifier's `stateRoot()`. |

## HTTP API

All errors are structured JSON: `{ "error": "<reason>" }`.

### Submission

- `POST /submit` — body `{ "operation": <KernelOp>, "payment": {…} }`, `payment`
  with a commit alone (§ "What an order pays"), where `KernelOp` is the
  serde externally-tagged enum (`{"Commit":{…}}`, `{"Resolve":{…}}`,
  `{"ResolveByWalletCode":{…}}`, `{"AttestAsSeller":{…}}`, `{"AttestAsBuyer":{…}}`, `{"AttestByWalletCode":{…}}`); the SDK's
  `SequencerClient` (`@figaro-protocol/sdk/agent`) emits exactly this wire format.
  An attestation's `proof` is `{"clause_data_hash","inclusion_proof"}`, the
  coordinator's arguments; no operation carries a party's content. A body
  the relay cannot read as an operation is logged by its status alone, since
  a client may have put content in it; the reason goes to the sender.
  A resolve is `{"Resolve":{"process_id","running_total","commitments","buyer_sig"}}`:
  `buyer_sig` signs `ResolveProcess(bytes32 processId,uint256 runningTotal)`
  under the verifier's domain, and the proof refuses the resolve unless the
  process holds `running_total` when it applies (`StaleResolveAuthorization`;
  a value the process has passed is dead-lettered, one it has not reached
  waits as a deferral).
  A resolve authorized by the buyer's wallet code is
  `{"ResolveByWalletCode":{"process_id","running_total","commitments","authorization"}}`:
  `authorization` (hex, at most `MAX_WALLET_AUTHORIZATION_BYTES`, 2,048) is
  bytes the buyer's own account code validates for the same digest through
  ERC-1271's `isValidSignature` — the form code installed on the buyer's
  wallet while it held its key resolves with after the key is lost. The
  proof checks the process, the value and the order list and publishes the
  bytes; the verifier asks the buyer's code at resolution and reverts the
  batch on any answer but the magic value, so the relay asks the same code
  first (see Before proving); `/submit` answers `400` with the reason when
  the buyer's account has no code or its code does not validate the bytes.
  An attestation authorized by a party's wallet code, `AttestByWalletCode`, is
  checked the same way, against that party's account.
  `200 {"id": n}` on admission — idempotent while the operation is pending:
  re-submitting the same semantic operation (same order hash / process id / attestation identity) returns the
  original id and enqueues nothing. The identity covers every input the proof
  or the verifier judges — a resolve's signer (admission checks it against
  the root buyer of a held or queued process, and it stays in the key), its
  signed cumulative value and its order list, an attestation's clauseData hash — so a submission that will be refused never makes the one that
  will be accepted a duplicate. `400` on signature or witness-gate
  rejection, on a resolve that lists an order twice (the Core resolves the
  first listing and refuses the second, whatever the state), on an operation
  whose process or order this relay neither holds nor has queued (a resolve,
  a wallet-code resolve, a sub-order, an attestation: submit its commit
  first), or on a resolve not signed by the process's root buyer, `422` on valid JSON that is not a `KernelOp` (wrong shape, unknown
  variant, missing field), `402` for a commit whose bonds do not fund
  (balance and allowance to the verifier, read at the door — see Funding
  below) or that nobody pays for, `400` for a provenance proof that does not
  open the signed `checkout_hash` and for a `payment` beside another operation,
  `408` past `REQUEST_TIMEOUT_SECS`, `413` over `MAX_BODY_BYTES`,
  `415` on a wrong content type, `429` past `SUBMITS_PER_MINUTE_PER_IP`,
  `503` when the mempool is full, when this relay is not configured to be paid
  and so takes no commit, or when a commit's bonds, its payment or the account
  code behind a wallet-code resolve or attestation could not be read from the chain (retry).

- `GET /quote` — the operator's terms for a commit:
  `{ "operator", "delegation_manager", "dao", "founder", "base_fee_per_gas",
  "max_base_fee_per_gas", "max_gas_share", "landing_secs" }`. A party grants
  `operator` an allowance of the order fee plus `max_gas_share` gas, both at
  `max_base_fee_per_gas`, for `landing_secs`. `503` when this relay takes no
  commit or the base fee could not be read.

### Status

The read routes below answer a page on any origin: `Access-Control-Allow-Origin: *`
for `GET` and its `OPTIONS` preflight.
They change nothing, and serve what the relay already serves to any client on
`LISTEN_ADDR`. The cross-origin header is outermost, so a `408` reaches the
page too. With `BROWSER_SUBMIT_ORIGINS` empty, its default, the submission
routes carry no cross-origin header: a JSON submission from a page needs a
preflight, which they never answer, and a `text/plain` POST — a CORS simple
request, sent with no preflight — is answered `415` by the JSON extractor and
admits nothing. So no page can have its visitors' browsers submit for it, each
from an address of its own past `SUBMITS_PER_MINUTE_PER_IP`.

An origin the operator lists in `BROWSER_SUBMIT_ORIGINS` is answered the
preflight of `POST /submit` and the
`Access-Control-Allow-Origin` header for that origin alone, with
`Vary: Origin`; any other origin gets neither. The door's checks of a signed
operation and the per-address limit are unchanged. Listing an origin is the
exposure the default avoids, accepted for that page: each of its visitors
submits from an address of its own, each under its own
`SUBMITS_PER_MINUTE_PER_IP`, so the page's audience, not one address, bounds
what it can queue. `/status` serves the list (`browser_submit_origins`), so a
page learns before any signature whether this relay takes its POST.

- `GET /health` — liveness + bounded counts:
  `{ "status": "ok", "pending_ops", "batches_settled" }`.
- `GET /status` — what the relay proves for, the above, the sequencer's local
  `state_root` mirror and the failure surface:
  `{ "wire_format_version", "chain_id", "batch_verifier", "program_vkey",
  "browser_submit_origins", "state_root", "pending_ops", "batches_settled",
  "dead_lettered_ops", "last_settle_error", "isolating_ops",
  "dropped_ops" }`.
  `chain_id` is the RPC's answer, `batch_verifier` is
  `BATCH_VERIFIER_ADDRESS` (zero in the prove-only dry run), and
  `program_vkey` is the fingerprint of the guest this binary embeds, derived
  at startup whether or not a verifier is set. A wallet compares the three
  with the chain before it sends anything. `wire_format_version` is the
  version of this interface, published by the SDK as
  `sdk/src/agent/relay-wire.schema.json`; a change to a route's shape moves
  the relay, the published format and the relay's recorded answers together (the cargo
  test `relay_wire_fixtures_are_the_relays_own_answers` holds the recorded
  answers equal to the router's).
  `batches_settled` counts the batches this relay has landed since it started.
  `pending_ops` counts the deferred operations with the queued ones.
  `dead_lettered_ops` counts, for the whole relay, the ops dropped without
  resolving, whatever the path — one deferred at formation whose window ran
  out, one whose bond its wallet cannot cover or past the resolve
  capacity, one that fits no resolution, a batch
  that failed to prove or to plan, a batch the chain refused — every one
  re-submittable, and `last_settle_error` carries the most recent failure's
  reason, whatever its path (null while clean), with every URL in it replaced
  by `<url>`: an HTTP client's error names the URL it requested, and a keyed
  RPC URL carries its key. The count does not say whose
  operation died: anyone may submit an operation that fails at formation, so
  the count grows without the reader's own having moved. `dropped_ops`
  says it: each operation dropped without resolving, oldest first, by the id
  `/submit` answered, with its own reason (its URLs replaced the same way);
  the relay keeps the latest `DROPPED_OPS_KEPT` (256) of them, while
  `dead_lettered_ops` counts every one. A party finds its own operation there
  by its id, within one run of the relay: the ids count from 1 at each start,
  and the list is in memory. Each kept reason is cut to
  `DROPPED_REASON_MAX_BYTES` (512). A client follows its own order on chain, in the verifier's
  `OrderCommitted` and `OrderResolved`, and the relay's root on `/status`.

## The guest fingerprint

`sequencer --vkey` prints `SP1_PROGRAM_VKEY=…`, the verification key of the
guest this binary embeds — the value a `FigaroBatchVerifier` deploy pins as
`programVKey`, and what `deployments/<chainId>.json` holds. At startup,
with `BATCH_VERIFIER_ADDRESS` set, the sequencer reads the verifier's
`programVKey()` and compares: a mismatch is a refusal to start with both
values printed, because every proof such a binary made would be refused
after minutes of proving. Deriving the fingerprint is SP1's key setup —
minutes on a small host — so it is cached in the temp dir under the hash of
the guest bytes: one setup per guest per machine. The fingerprint is a function of the guest's
source, the SP1 library version in `prover/Cargo.lock`, the SP1 toolchain
(read from the same lock by the release workflow and the prover box), and
the host — the reproducible build is the prover box's docker recipe.

## The state behind the root

The verifier holds a state ROOT. The state itself — every process of the
batch path and the status of each order — is held off chain, and a bond
committed on the batch path is refunded only by a batch built on that state.
Every landed batch logs its whole operation stream (`BatchOperations`, its
hash checked against the proof's public value 7), so anyone can rebuild the
state from the verifier's logs (`REBUILD_FROM_CHAIN=1`, `src/rebuild.rs`).
This relay also keeps it on disk:

- **`STATE_PATH`** holds the kept state: the state of the last batch this
  relay saw land. Before the first, the file is absent and the state is
  genesis.
- **`<STATE_PATH>.next.jsonl`** holds the state of every batch of this relay
  that can still land. A batch's state is written there BEFORE its
  transaction is sent, so a batch of this relay can never move the
  verifier's root to a state this host does not hold — whether or not the
  relay reads the receipt, or lives to. A failed transaction does not remove
  it: `settleBatch` is permissionless and a sent proof is public, so a batch
  the chain refused once (a bond that did not fund) can be sent again by
  anyone while the verifier's root is the batch's previous root. A held
  state goes only when the kept root moves off that previous root.

The relay builds only on a held state whose root is the verifier's. It reads
`stateRoot()` at startup and before every batch:

- the root is the mirror's own: it builds;
- the root is a held next state's: that batch landed without this relay
  reading the receipt. Its state becomes the mirror's and the kept one;
- the root is neither: another submitter's batch landed, the state file is
  not this verifier's, or it is older than the verifier's last batch (a
  stale backup, or a reorg past a kept batch). At startup that is a refusal
  to start, with the roots printed. While running, no batch is built and
  submissions stay queued; `/status` carries the reason in
  `last_settle_error`.

A relay that holds no state for a verifier past genesis therefore never
proves a batch that can only revert. No relay serves its state to another:
a relay that holds nothing is started with `REBUILD_FROM_CHAIN=1` and
rebuilds the state behind the verifier's root from the operation streams the
verifier logs, so it trusts no other relay's copy. A second relay beside the first takes its own `STATE_PATH`: the
default is relative to the working directory and names only the chain and
the verifier, so two relays started from one directory with the default
would share one file. Back up the state file and its journal after every
batch that lands: losing every copy costs a
rebuild from the chain (`REBUILD_FROM_CHAIN=1`), which replays every landed
batch. A state file or a journal that is there and does not
parse is a refusal to start, never a silent start from less than this host
held. With `STATE_PATH=` (empty) the state lives in memory and a restart
holds nothing. The journal carries one full state per held batch and is
bounded by the batches proved since the last one landed.

## What an order pays

A commit pays the order fee and its share of the batch's gas, in the
transaction that lands its batch (`docs/DESIGN_DECISIONS.md` § 62). A resolve
and an attestation pay nothing, and a batch without a commit is at the
operator's cost.

- **The fee** is the direct path's: a third of the gas of the order's commit and
  resolve there (`src/fee.rs`, held to the SDK's by
  `test/fixtures/order-fee-vectors.json`), 60% to the designer, 30% to the DAO,
  10% to the founder. It is worked out at the latest block's base fee, right
  before the send.
- **The gas share** is the node's estimate for the batch's transaction divided
  by the commits in it, at the same base fee, and never above `max_gas_share`,
  what this relay plans for a batch of one order (`gas::ORDER_GAS_SHARE_MAX`).

A commit's `payment` is `{ "provenance", "delegation" }`:

- `provenance` is the agreement's provenance leaf opened:
  `{ "agreement_hash", "process_design_hash", "inclusion_proof" }`, checked
  against the signed `checkout_hash`. It names the process design whose designer
  is paid, read from `KEY_REGISTRY_ADDRESS`. Without it, or when nobody
  registered the design or its deposit was withdrawn, that share is paid to the
  DAO, as its own transfer.
- `delegation` is an ERC-7710 delegation of the order's buyer or seller to
  `operator`, as the wallet returns it (the `context` of ERC-7715's
  `wallet_requestExecutionPermissions`). At most `MAX_DELEGATION_BYTES` (4,096).
  The relay reads nothing of the allowance's kind. Where the operator is itself
  the order's buyer or its seller it pays from its own account: no delegation
  is needed, and one sent beside the order is not redeemed.

**How it lands.** The operator's account sends one transaction to itself, whose
own EIP-7702 code runs the calls through ERC-7579's `execute`: every redemption,
between two calls that revert unless the operator's balance grew by their sum;
then the shares; then `settleBatch`. They land together or not at all. It never
goes through Multicall3, which calls for whoever asks. A batch without a commit
is `settleBatch` alone.

The transaction says which order paid what. Each commit has three transfers, in
the order of the commits: the designer's, the DAO's and the founder's. A share
paid to the DAO for want of its recipient is there at its own value, beside
the DAO's own and never added to it. A share of zero wei, at a base fee of
zero or a fee too small for its percentage, is a transfer of zero wei to the
DAO in its place. Each commit has one redemption, in the same order, unless the
operator is its buyer or its seller. So a reader takes the batch's
`OrderCommitted` logs in their order, three transfers for each, and for each
one the operator is no party of, the next redemption, whose delegator paid
(`batchOrderFeesPaidIn`, `sdk/src/orderPayment.ts`).

**What the relay checks.** Each payment is simulated at the door, at batch
formation (before proving), and once more after a reverted send. A commit
whose payment fails is dead-lettered with its reason and is re-submittable; one
whose payment could not be read is deferred. A recipient that refuses ETH
has its share sent to the DAO, and so has one whose transfer needs more than
300,000 gas. That figure is the gas limit of the trial transaction, the 21,000
every transaction costs included, so the recipient's account has about 279,000
of it; the SDK makes the same trial on the direct path. When the
DAO refuses, nothing is sent. The DAO is asked for a transfer of zero wei too,
which the landing sends it in the place of each share of zero wei. Sending a waiting commit again with another
delegation replaces the first.

**Before a relay starts.** The operator's account needs EIP-7702 code with
ERC-7579's `execute`, callable by the account itself. The Delegation Framework's
`EIP7702StatelessDeleGator` (v1.3.0,
`0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B` on every chain it is deployed to,
https://github.com/MetaMask/delegation-framework/blob/main/documents/Deployments.md)
is one:

```sh
cast send "$(cast wallet address "$SEQUENCER_PRIVATE_KEY")" \
  --auth 0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B \
  --private-key "$SEQUENCER_PRIVATE_KEY" --rpc-url "$RPC_URL"
```

The relay refuses to start while that account, the DelegationManager, the
balance enforcer, the `KeyRegistry` or the DAO's address holds no code, and when
the node does not answer for one of them.

## Funding

This relay checks that each commit's wallets cover its bonds, at `/submit`
(a `402` names the party and the shortfall) and again just before proving; a
commit that fails the second check shows on `/status` as dead-lettered with
its reason, and one whose read failed waits as a deferral (see Mempool
bounds). The rule, and why a payout cannot fund a bond in the same batch, are
in `docs/SCALING_STRATEGY.md` § "Batch DoS via approval revocation".

## Before proving

Three more checks run at batch formation, each dropping one operation instead
of losing the batch:

- **The clock.** The batch's timestamp is the latest block's, read from the
  node before anything is drained; the guest checks every commitment
  deadline against it, and the verifier refuses one ahead of its own block.
  A clock that cannot be read builds nothing that tick. The host's clock is
  never read.
- **The buyer's wallet code.** A wallet-code resolve is asked of the buyer's
  account code as the verifier will ask it — `isValidSignature(digest,
  authorization)` from the verifier's address, the digest `ResolveProcess`
  under the verifier's domain over the process and the listed payments, the
  buyer the listed orders' — at the door and again here, against the latest
  block, under `WALLET_CODE_EXECUTION_GAS`, the gas this relay plans
  for the wallet's own code (`prover/sequencer/src/gas.rs`). A resolve whose
  buyer has no code, or whose code does not answer with the magic value (it
  answers another value, reverts, or runs out of that gas), is
  dropped with the reason and is re-submittable; a read failure drops it
  conservatively. The verifier asks the code at resolution before any token
  moves; code that answers this relay's `eth_call` otherwise than the
  transaction (branching on `tx.origin`, `gasleft()` or a block field)
  reverts the batch at no cost, and an `eth_call` re-ask may name nobody, so
  on any refused batch the relay dead-letters the batch's wallet-code
  resolves alone (re-submittable, each buyer counted in the adversarial
  signal) and re-queues the rest; a batch with no wallet-code operation is
  isolated (see Mempool bounds). The gas and the length are this
  relay's plan, never the protocol's: the verifier bounds neither. The
  `settleBatch` send carries `SETTLE_GAS_HEADROOM_PCT` over the node's
  estimate and never passes the batch's own ceiling; an estimate above
  that ceiling sends nothing and is handled like any refusal that names
  nobody. Why, and what a batch can then cost this relay, is in
  `docs/SCALING_STRATEGY.md` § "What a batch may cost the relay".

Without `BATCH_VERIFIER_ADDRESS` (the prove-only dry run)
no funding is read; the chain id is read at startup in every mode. A read failure at the door refuses the submission (`503`,
retry): the queue holds only what this relay could check; a read failure at
batch time defers the commit, never proves it.

## Mempool bounds

Admission is bounded (`MEMPOOL_MAX_OPS`).
Eviction policy is deterministic: **at capacity the arriving submission is
the one refused** (`503`). An acknowledged submission is never SILENTLY
dropped: it stays queued until a batch drains it, and a resolve failure is
CLASSIFIED — transport trouble re-queues the ops (cap-exempt) for the next
tick, while a **deterministic revert** (the chain evaluated the transaction
and refused — an `execution reverted` on send, or a mined-but-reverted
receipt) is never re-sent as the same batch. A refusal whose re-reads name
a party dead-letters that party's operations and re-queues the rest. A
refusal that names nobody dead-letters, within the split budget, no
operation for a revert it may not have caused: the batch's operations wait
apart, ahead of the queue, in halves of the batch's order, each half tried
alone as a batch of its own (`Mempool::isolate`), so the operation that
reverts alone is dead-lettered alone and, within the budget, every other
lands, unless its deadline or deferral window passes while the queue waits.
`/status` reports the operations waiting in the isolation (`isolating_ops`);
an operation that enters it from a fresh refused batch more than
`MAX_ISOLATION_ROUNDS` (3) times is dead-lettered with that reason. A split
budget of ⌈log2 n⌉ +
`ISOLATION_SPLIT_SLACK` (8, enough for two offenders in a batch of 100) splits bounds the extra `settleBatch` calls at the batch and
two per split; past it a set refused again is dead-lettered unattributed,
its reason starting `ISOLATION CAP`. Every drop surfaces on `/status`
(`dead_lettered_ops`, `last_settle_error`). Idempotency spans the pending
window; after a batch resolves, a re-submission is dropped by the stateful
assembler filter instead.
An operation re-queued after a transient submission failure (the chain never
evaluated the batch) is re-queued at most three times; past that it is
dead-lettered — surfaced on `/status` with the reason, re-submittable — so a
batch that never lands is not re-proved forever. A copy resubmitted while the
operation was drained is dropped when it is re-queued.

An operation the Core's rules refuse for good, judged alone against the landed
state — its process or order already exists or has resolved, its deadline
has passed, a signature or its witness fails, its order list is shorter than
the active orders, the process has passed its cumulative value, or it is a
resolve listing an order of another process — is dead-lettered at once with
the Core's reason, and so is what names a process or an order only a
refused commit would have created. An operation that applies against no order of the
drain it was taken in for any other reason — its dependency may sit past the
drain's cut, ride a batch still in flight, not be submitted yet, or never
come — and a commit whose funding could not be read are **deferred**, not
dead-lettered, and what was filtered into an order
behind a deferred commit moves with it, in its group. A tick's deferrals are
grouped by the process they touch (a commit's, a resolve's, an
attestation's target order's process): each operation touches one process,
so a group is one process's operations. A
deferred operation
waits apart from the queue, its key held (a resubmission is a duplicate of
it, and a copy resubmitted while it was drained is dropped), and is drained
again only into the room the queue leaves, its group whole: it never
displaces a queued operation, so one that never applies — anyone may submit
one free — costs no drain anything, and makes no other process's group
larger. One that names an honest process joins that process's group and
takes drain capacity, but cannot shorten an honest window. The groups
decide what is drained together and nothing else: each operation is
dead-lettered, with its reason and re-submittable, once `DEFER_WINDOW_SECS`
have passed since its own first deferral, retried or not, and what was
filtered behind it goes with it — each operation that fails to apply
without it, whether it names its order or counts its payment in a cumulative
value, judged by re-running the operation filter with each deferred or
following commit taken out; past `MAX_DEPENDENCY_RERUNS` (32) re-runs a tick,
each following operation of its process that it precedes — never the rest of
its group;
what is left of the group is grouped again. The bound is in time, never in
attempts, and the deferral spends nothing of the re-queue count. The time
and the edge to what an operation was filtered behind ride on the
operation, so they end when the operation lands or is dead-lettered.
`formal/RelayState.tla` (`DeferSpec`, `formal/RelayStateDeferral.cfg`)
models the deferral; each of its nine switches set FALSE restores one defect
the model then finds.

## The batch's bound

A batch has to fit one block and be proved in one sitting. The second bound
is the operator's, `MAX_BATCH_OPS`. The first is the chain's and is derived:
what a batch costs the chain is what it publishes — the net positions
`settleBatch` transfers and the attestation events it re-emits — plus the proof's
verification, the call's fixed execution and the calldata it carries, never
the number of operations proved. Before proving, the relay executes the
assembled batch on its mirror, counts those items, encodes the calldata they
would ride in, and plans the `settleBatch` call at per-item ceilings
(`src/gas.rs`, measured in `test/core/verifier/BatchGasCeilingTest.t.sol` on
the pre-fork EVM with a stated allowance, the proof's verification read from
live receipts) against 95 percent of the latest block's gas limit, read at
every tick, under the chain's cap on one transaction (`SETTLE_GAS_CAP`).
Over the budget, the operations after the kept prefix of the
execution order go back to the front of the mempool untried and wait for
the next tick. A batch-path process is kept within
what one `settleBatch` call can resolve: a commit that would grow a process past that
(`gas::max_orders_in_one_settle`, one position an order and one for the
buyer, planned in the dearer of the resolve's two forms so the process
resolves by its buyer's key or its buyer's wallet code alike — about 115
orders under the default cap) is dropped at batch
formation and dead-lettered with the reason, since such a process would
have no resolve any relay on the chain could land and its bonds would
stay where they are. An operation that fits no `settleBatch` call under the cap on its own is
dead-lettered with the gas it was planned at, and the operations filtered
into an order behind it are filtered again without it; one that fits the
cap but not a tick's budget waits. The cap, not
a tick's budget, is the bound for both, since a process outlives the tick
it was admitted on: on a chain without the cap the operator sets
`SETTLE_GAS_CAP` below 95 percent of the chain's block limit — a cap at or
past that is a refusal to run, read against the block at startup or, when
startup could not read it, on the first tick that does — and
a limit that later falls below the cap holds such a batch until it
returns. A tick whose block cannot be read plans under the cap alone. The budget is the
chain's own: under the default cap a resolution plans on about 115 orders, each a position, a published commitment and its events; a
chain without the cap gives about 410 at a 60M block and about 1,375 at
Sepolia's 200M, and a rise in the limit flows through at the next tick
with nothing set, while a fork that reprices the items is met by
re-measuring them. The position constant assumes a plain ERC-20: a token
whose transfer costs more is the parties' choice. Up to twice the planned
figure a batch lands; a batch whose estimate the token drives above the
batch's own ceiling (`gas::settle_ceiling`) is refused before the send and
isolated (see Mempool bounds), each operation re-submittable.
