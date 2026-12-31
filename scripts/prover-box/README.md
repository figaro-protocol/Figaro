# The prover box — a rented Groth16 host for the batch universe

The machine of whoever operates a relay: builds the reproducible guest, runs
the sequencer with a real prover, and resolves batches against
`FigaroBatchVerifier`. Users pay their own costs. A relay is run by a party for
its own trades, or by an operator that parties choose and pay on terms they
set between them, and its operator pays the box, the gas and the proving. No
contract takes a share, and no one else pays them. The laptop is not a proving host
(Succinct's Groth16 wrap floor is ~14 GB through the `sp1-gnark` docker image;
measured peak ~18 GB, ~6–7 min per wrap on 16 CPU cores).

First run: the layered rehearsal that caught the guest's
public-values encoding bug on a fork before a live wei moved, then resolved the
first two real batches on public Sepolia.

## Order of operations

On a fresh Ubuntu x86_64 host (16 cores / 30 GB RAM / 150 GB disk is the
proven sizing):

```sh
./provision.sh <release-commit> [<checkout dir>]   # toolchains, jq, the repo at that commit with its submodules and packages, the sp1 and sp1-gnark images, 48G swapfile
<checkout dir>/scripts/prover-box/build-guest.sh <release sha>   # the release-revision check, then the docker-reproducible ELF + inject + print the vkey
<checkout dir>/scripts/prover-box/build-sequencer.sh             # sequencer release binary + guest drift tests
```

The checkout directory is the second argument or `FIGARO_DIR`, default
`$HOME/Figaro`; `run-sequencer.sh` reads the same `FIGARO_DIR`. A second box
reproduces the key from any path. `build-guest.sh` refuses to build unless
`scripts/check-release-revision.mjs` holds for the full sha it is given (the
`RELEASE_COMMIT=` line `checkout-release.sh` prints last).

The checkout ends detached at the release commit the maintainer names
(`checkout-release.sh`, which `provision.sh` calls and which a box left from an
earlier session runs alone): the key is a function of the guest's bytes, so the
box never builds whatever `main` holds that day. `test-checkout-release.sh`
holds its behavior.

`build-guest.sh` prints `SP1_PROGRAM_VKEY=…` — this MUST equal the deployed
`FigaroBatchVerifier.programVKey()` (recorded as `programVKey` in
`deployments/<chainId>.json`) or every proof reverts `ProofInvalid()`. The
deploy wrappers refuse a key that is not the one the checkout's release
relay prints and the chain's expectations file states, so the built key is
written into `deployments/<chainId>.expected.json` before a deploy. The
sequencer checks it at startup and refuses to run on a mismatch, so the
check happens before proving, never after a 7-minute wrap; `sequencer
--vkey` prints a built binary's. The SP1 release the guest is built in is
read from `prover/Cargo.lock`, the same read the CI workflows make.

**Layer 2 — fork rehearsal** (spends nothing; the fork inherits live balances):

```sh
FORK_RPC=<keyed RPC of the chain> ./run-fork.sh
# deploy a validation verifier onto the fork if the guest changed (new vkey),
# then:
SEQUENCER_PRIVATE_KEY=<key> BATCH_VERIFIER=<addr> \
  ./run-sequencer.sh
```

`run-sequencer.sh` reads every address from the deployment record of the chain
`RPC_TARGET` answers for (`DEPLOYMENT_RECORD`, default
`deployments/<chainId>.json`); `BATCH_VERIFIER` overrides the
verifier it names, for a fork-deployed validation verifier. The founder's address
is the chain's expectations file's. The account of `SEQUENCER_PRIVATE_KEY` needs
its EIP-7702 code once, before the first start
(`prover/sequencer/README.md` § "What an order pays"): the relay refuses to start
without it. The script stops before it touches a running relay when the DAO's
address holds no code on that chain, or the node does not answer for it.

**Layer 3 — live** (same launcher, live RPC and the verifier the committed deployment record names):

```sh
SEQUENCER_PRIVATE_KEY=<key> RPC_TARGET=<the chain's RPC> ./run-sequencer.sh
```

The driver runs on the **laptop** against either target, through an SSH
tunnel — same invocation for fork and live, which is the rehearsal property:

```sh
ssh -f -N -L 18546:127.0.0.1:8546 -L 13001:127.0.0.1:3001 root@<box>
cd frontend && RPC_URL=<chain rpc or http://127.0.0.1:18546> \
  SEQUENCER_URL=http://127.0.0.1:13001 \
  BATCH_BUYER_KEY=… BATCH_SELLER_KEY=… npm run batch:drive
```

**The walkaway test** — the process is opened through this relay, then the
relay is stopped and its state deleted, and a stranger's machine
proves and lands the resolve with its own key, from the chain alone:

```sh
cd frontend && WALKAWAY=1 RPC_URL=<chain rpc> SEQUENCER_URL=http://127.0.0.1:13001 \
  BATCH_BUYER_KEY=… BATCH_SELLER_KEY=… STRANGER_KEY=… \
  RELAY_BINARY=<a relay build whose guest the verifier pins> \
  RELAY_STOP_CMD="ssh root@<box> 'pkill -x sequencer; rm -f ~/sequencer-state-*.json'" \
  SP1_PROVER=cpu SP1_PROOF_MODE=groth16 npm run batch:drive
```

The driver refuses to resolve until `SEQUENCER_URL` stops answering; its header
documents the mode.

## Lessons the first run paid for

- **Swap is not optional.** The gnark wrap was OOM-killed at ~18 GB on the
  30 GB host until the 48G swapfile existed. The kill shows up as
  "Docker command failed" with exit status 137 buried in the panic.
- **Fork upstream must be a keyed RPC.** anvil's fork backend panicked
  mid-`eth_estimateGas` on the keyless public endpoint and took the fork's
  state with it.
- **`SP1_SKIP_PROGRAM_BUILD=true` on every host cargo invocation** after the
  docker ELF is injected — otherwise `sp1_build` replaces it with a native
  build and the embedded vkey silently diverges from the docker one.
- **`FIGARO_CORE_ADDRESS` is set to the BATCH VERIFIER** in `run-sequencer.sh`:
  the batch universe's EIP-712 domain is the verifier, never `FigaroCore`.
- **`/status` carries the failure surface.** A deterministic resolve revert is
  dead-lettered (never re-proved), and `/status` reports `dead_lettered_ops` +
  `last_settle_error` — a polling driver sees a dead batch without tailing the log.
- **Deleting the box deletes the relay archive** — the batched orders' only
  off-chain publication. The parties' own persisted copies of what they signed
  (`frontend/batch-records/`) are what survives it.

Sequencer environment reference: `prover/sequencer/README.md`. Driver
environment reference: the header of `frontend/scripts/drive-live-batch.mjs`.
