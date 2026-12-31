# deployments/

The machine-readable address-publication channel for public Figaro
deployments.

## Shape

One file per network, named `<chainId>.json`, in the same shape
`.deployments/local.json` already uses for the local devnet (see
`scripts/deploy-local.sh`, which writes that file):

```json
{
  "chainId": 1,
  "figaroCore": "0x...",
  "attestationCoordinator": "0x...",
  "keyRegistry": "0x...",
  "membersRegistry": "0x...",
  "batchVerifier": "0x...",
  "retiredBatchVerifiers": ["0x..."],
  "programVKey": "0x...",
  "deploymentBlock": 0,
  "releaseCommit": "<full sha>"
}
```

`chainId` and `figaroCore` together are the deployment's identity: the pair
every EIP-712 domain of the deployment is bound to, and the pair a link to the
site names (`chainID`, `coreAddress`).

`retiredBatchVerifiers` lists each batch verifier this deployment replaced.
A replaced verifier still holds the processes committed through it, so the
site and the SDK read it and sign a resolve, an attestation or a further
order of such a process for it. No process begins on one. The key is absent
where no verifier was replaced (`docs/SCALING_STRATEGY.md`).

`programVKey` is the guest fingerprint the batch verifier pins, read back
from the chain at deploy. A relay's guest must hash to exactly this value or
every proof it makes is refused; `sequencer --vkey` prints a binary's, and
the sequencer refuses to start against a verifier that pins another.

`deploymentBlock` is the block the deploy script read just before
broadcasting — at or below every contract's creation block. Frontends and
agents start their event scans there (`NEXT_PUBLIC_DEPLOYMENT_BLOCK`): public
RPC gateways cap an `eth_getLogs` range (1 000 / 10 000 / 50 000 blocks by
gateway), so a from-genesis scan of a real network never completes.

`releaseCommit` is the full sha of the release revision the deploy wrapper ran
at, after `scripts/check-release-revision.mjs` held for it. A deployment record
written before the wrappers stored it has none. `scripts/check-deployment.mjs`
prints it, and fails when its own checkout differs from it in the code, the
guest, the proofs or the build.

The record names the contracts the deploy deployed, and nothing else: no
contract someone else deployed and no JSON-RPC endpoint. The swap
coordinator's Permit2 and router are read from the coordinator (`permit2()`,
`router()`; the SDK's `readSwapCoordinatorContracts`), and the expectations
file states them for the check. A contract that splits a payment is the
seller's own choice. The site's endpoint for each chain is named by its build
(`NEXT_PUBLIC_RPC_URL_BY_CHAIN`, `docs/LOCAL_DEV.md`), and a visitor may set
its own. The signer policy's endpoint comes from `POLICY_RPC_URL` or the
published policy (`write_signer_policy`, `scripts/deploy-common.sh`).

## Who reads the records

The site compiles every `<chainId>.json` here into its build
(`frontend/lib/shared/deploymentRecords.ts`) and serves each as one
deployment; a link names the one it shows. A network is added to the site by
adding its record here and its import there
(`frontend/tests/lib/pageDeployment.test.ts` fails while the two differ).

A public deployment's record carries the contracts
`script/DeployMainnet.s.sol` actually deploys and the treasury's Safe — no devnet mocks
(`MockERC20`, `MockPermitToken`, the swap/permit2 mocks, `MockTreasuryMultisig`,
`MockDisperse`). `scripts/deploy-mainnet.sh` writes the mainnet deployment record (chain id 1) in
this shape as part of a mainnet deploy.

## Status today

Sepolia is LIVE: `11155111.json` is the committed record — every address
Etherscan-verified, the site and the e2e suites read from it, and both
resolution universes have resolved on the public chain (the direct-path specs
and real Groth16 batches through `FigaroBatchVerifier`). The site serves this
deployment from this record (§ "Who reads the records"), and the builders'
manual names the record (`/docs/protocol/contracts`). Nothing is
deployed on Ethereum mainnet, so no mainnet record exists; what stands before
that deploy is in `docs/SHIP_READINESS.md`.

## Verifying the record independently

Do not take this directory's word for an address — the record is designed to be
checked from outside it:

- Every address in `11155111.json` resolves on the block explorer:
  `https://sepolia.etherscan.io/address/<address>` (verified source + ABI).
- An agent whose fetch tool the explorer blocks can verify against any RPC
  instead: `eth_getCode` at the address must return non-empty bytecode, and the
  contract's events must appear from `deploymentBlock` forward.
- The SDK that reads this record is `@figaro-protocol/sdk` on npm, published
  with a Sigstore provenance attestation binding the tarball to this
  repository — `npm audit signatures` checks it.

## What must hold — `<chainId>.expected.json`

Beside each record, `<chainId>.expected.json` states what the chain must read
after the deploy and the genesis registration, and is written BEFORE them: the
audited guest key and the SP1 gateway the batch verifier pins, every
parameter the contracts fix forever (the registration stakes and the
cooldown), and who registers each clause (the genesis registration plan). The plan names clauses by the
`clauseId` of their spec in `clauses/` — the maintainer's authored name, under
`registrations.byClause`, with `registrations.default` for the rest; the check
derives each clause's key from `clauses/<name>.json` with the SDK's
`computeClauseKey`, the hash of the canonical spec without its top-level
`block` (from `sdk/dist`, so `npm run build` in
`sdk/` first when it is stale) and reads `bindings(kind, key)`
on the list of keys, under the clause kind. `scripts/check-deployment.mjs`
reads a chain against it — and against the contracts as compiled, with
`--artifacts` from a `forge build --via-ir` at the audit tag — and fails on
every value that differs. A value not yet decided is written `null`, and the
check fails on it until it is decided. The comparison is byte for byte, and
the compiler's metadata hash covers the source text, comments included: a
tree whose NatSpec alone differs from the deployed build reports that contract as
differing, with no change in what it executes. That is not Sepolia's case today.
The contracts `11155111.json` names are of an earlier version, and execute
differently: their Core signs an older order format, and they hold clauses,
agreements and process designs in three registries, not one list of keys. The
check differs against Sepolia until the redeploy.

The treasury is stated, never handed over. `treasurySafe` gives the Safe's
owners (each a wallet the file names, or an address), its threshold and a
salt. Safe's own factory creates a Safe by CREATE2, so those three give its
address before it exists, the same on every chain that carries Safe's
published contracts. `scripts/safe-treasury.mjs` derives the address, the
deploy wrapper creates the Safe there when none stands and passes it to the
script as `DAO_WALLET`, and the check holds the record's `daoTreasury` to the
derived address and the Safe's owners and threshold to the stated ones. The
file states the Safe as it is created, and the check is of a deploy: a Safe
changes its own owners and threshold, at the same address, by a transaction
its present owners sign, and the check then differs from the file by design.
The devnet's file has no `treasurySafe`: its treasury is the mock vault.

A field the record does not hold is named, never skipped. `fingerprintAbsent`
lists the record keys the checkout's deployment fingerprint hashes that this
deployment does not hold. `script/DeployBase.s.sol` deploys the swap
coordinator only where `SWAP_ROUTER` is set, so a chain with no Uniswap
SwapRouter02 has a record with no `witnessSwapAndCommitCoordinator`, and its
file names it there. The check then reads no code and neither outside
contract of the coordinator, and says so for each; `scripts/verify-etherscan.mjs`
verifies no coordinator for a record that holds none; and the deploy
wrapper's read-back (`_expect_swap_wiring`, `scripts/deploy-common.sh`) holds
that the script printed no coordinator. A file that does not name a field
requires it. Where a coordinator stands, the file states the router and the
Permit2 it holds under `witnessSwapAndCommitCoordinator`, and the check reads
both back from the coordinator. Before any transaction, the deploy wrappers
refuse a `SWAP_ROUTER` or a `PERMIT2` that differs from those two values, and
a file that leaves either `null` where a coordinator is to be deployed
(`guard_swap_venue`, `scripts/deploy-common.sh`).

- `1.expected.json` — mainnet. The wallets, `treasurySafe`, the coordinator's
  router, the guest key and `processDesignToken` are `null` today.
- `560048.expected.json` — Hoodi, deployed by `scripts/deploy-sepolia.sh`
  with `DEPLOY_CHAIN_ID=560048`. The wallets, `treasurySafe`, the guest key and
  `processDesignToken` are `null` today. No Uniswap SwapRouter02 stands on Hoodi,
  so the deploy builds no swap coordinator there, and the file names
  `witnessSwapAndCommitCoordinator` under `fingerprintAbsent`.
- `31337.expected.json` — the devnet, where `scripts/deploy-local.sh` runs the
  check after every deploy: the rehearsal. Its `programVKey` is written
  `{ "guest": "<constant>" }`: the key the sequencer this tree built carries
  when `prover/target/release/sequencer` is present (the deploy wrapper pins
  it, so a relay can start against the devnet), else the stated constant.

## The record discipline

This directory is the **source of truth** for public-network addresses,
committed per deploy (`deployments/<chainId>.json`). The site and any other
surface that needs to publish or read canonical addresses reads from
here rather than repeating them in prose — the same discipline
`.deployments/local.json` already follows for the devnet (`docs/LOCAL_DEV.md`
documents the local record; `sdk/README.md` documents the record's key → SDK
mapping — `addressesFromDeploymentRecord`).

## ABIs (`abi/`)

The tracked `abi/` bundle at the repo root carries the bare ABI array for
every contract in the record shape above — the surface a non-TS integrator
needs (the TS SDK exports the same ABIs as constants). Emitted from the
forge build artifacts by `scripts/emit-abi-bundle.sh`; Foundry CI
fails when the tracked bundle differs from the build, so `abi/` is always the ABI of the code in this tree. A
deployment carries the ABI of the code it was deployed from: where a chain's
contracts predate the tree, read their ABI at the commit that deployed them.
