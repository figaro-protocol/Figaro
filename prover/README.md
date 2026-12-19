# `prover/` — the SP1 batch-resolution proof apparatus

A Rust Cargo workspace of five crates that together let anyone prove and
resolve a batch of Figaro commitments against `FigaroBatchVerifier`, without
touching `FigaroCore` per-order. Architecture, trust model, and what the
sequencer is/isn't trusted for → `docs/SCALING_STRATEGY.md`. This file is
just: what the crates are, how to build the toolchain, and how to run the
tests.

## The five crates

| Crate (dir) | Package name | What it is |
|---|---|---|
| `lib/` | `figaro-kernel` | The off-chain mirror of `FigaroCore`'s commit/resolve logic, the `AttestationCoordinator`'s gates (the inclusion proof against the target order's signed `checkoutHash`, no attestation after resolution) and the usage claims `UsageCounter` counts for the designer rewards. It reads no clause, no spec and no content: an attestation carries the fingerprints the chain sees on the direct path (`src/types.rs`, `AttestationWitness`). |
| `program/` | `figaro-prover` | The SP1 guest program — `figaro-kernel` compiled to the RISC-V zkVM target. Its compiled ELF's hash IS the verification key `FigaroBatchVerifier` pins as `programVKey`, so this crate's toolchain determines whether a proof verifies at all. |
| `script/` | `figaro-prove-test` | Host-side proving harness (binary `prove`): SP1 mock-executor guest tests, in-VM gate-rejection tests, and (`SP1_REAL_PROOF=1`) a real local SP1 Core proof of the canonical batch. |
| `sequencer/` | `figaro-sequencer` | The public relay binary (`sequencer`) — mempool, batch assembler, prover driver, submitter, and the read routes (`/health`, `/status`, `/state`). One relay among any number; `docs/SCALING_STRATEGY.md` + `sequencer/README.md` own the trust model. |
| `test-support/` | `figaro-test-support` | What the Rust tests share: the test keys, the deployment they sign for and the signing helpers. Never published or deployed. |

## Prerequisites

1. **Rust**, pinned via the committed [`rust-toolchain.toml`](./rust-toolchain.toml)
   — `rustup` picks it up automatically inside this directory; no manual
   `rustup default` needed for local work.
2. **SP1** (`cargo prove` + the `succinct` Rust toolchain that cross-compiles
   the guest program to `riscv64im-succinct-zkvm-elf`). Install with `sp1up`
   (lifted from the release workflow's own rebuild instructions,
   `.github/workflows/sequencer-release.yml`):

   ```bash
   curl -L https://sp1up.succinct.xyz | bash
   sp1up --version "v$(awk '/^name = "sp1-sdk"$/{getline; gsub(/version = |"/, ""); print; exit}' Cargo.lock)"
   ```

   The release is the `sp1-sdk` version `prover/Cargo.lock` resolves — the
   same read `sequencer-release.yml`, `prover-ci.yml` and the prover box's
   `build-guest.sh` make, so no file carries a version of its own. A toolchain
   from another release silently changes the guest ELF, and therefore the
   verification key; the sequencer compares its guest's key with the deployed
   verifier's at startup and refuses to run on a mismatch.

## Building and testing

```bash
cd prover
cargo fetch          # pull crates.io deps (CONTRIBUTING.md quickstart)
cargo test           # all five crates, one suite; each crate's tests/ is its inventory
```

`cargo test -p figaro-sequencer` (etc.) scopes to a single crate.
The tests of `script/` (`figaro-prove-test`) run the mock executor. To generate
and verify a real local SP1 Core proof, run its binary:
`SP1_REAL_PROOF=1 cargo run -p figaro-prove-test --release`.

## Reproducibility

The guest ELF is embedded at compile time (`sp1_sdk::include_elf!` in
`sequencer/src/prover.rs`), so the Rust toolchain and the SP1 version are not
cosmetic build trivia — see `rust-toolchain.toml`'s header comment and
`.github/workflows/sequencer-release.yml` for the full rebuild-and-compare
recipe that ships with every tagged release.

## Architecture

`docs/SCALING_STRATEGY.md` owns the proof-based batch-scaling design: what
the sequencer is trusted for (transport, never authority — anyone may submit a
batch, and only the buyer's signature resolves a process), the mempool → assemble → prove → submit pipeline, and how
this composes with the direct `FigaroCore` path.
