# @figaro-protocol/sdk

TypeScript SDK for the Figaro Protocol — agreements between strangers, made good before the trade.

Event parsing, state reconstruction, EIP-712 commitment building, bond math,
agent coordination, the process design→orders projection, and the runtime handoff
key-agreement. Three runtime dependencies: `viem`, plus `@noble/curves` +
`@noble/hashes` for the handoff ECDH/AES-GCM (zero-dependency crypto).

## Install

```bash
npm install @figaro-protocol/sdk viem
```

`viem` is a **peer dependency**, not a bundled one (`sdk/package.json` declares
`"peerDependencies": { "viem": "^2.55.1" }`) — install it explicitly alongside
the SDK, or the first chain call throws a missing-module error rather than a
Figaro-shaped one.

> **Provenance:** `@figaro-protocol/sdk` is live on the npm registry with a
> Sigstore provenance attestation binding the tarball to this repository and
> the workflow that built it — `npm audit signatures` verifies it downstream.
> The registry carries the last published release; this manual follows the
> SDK as the repository holds it, so a symbol named here can be newer than
> that release. When one is missing, work from a repo checkout: wire
> `"@figaro-protocol/sdk": "file:../sdk"` (build it first: `npm run build --workspace sdk`
> from the repo root).

**Trap — a consumer `npm install` can DELETE the SDK's `dist/`.** Read this
before you wire the `file:` dependency; it is the one way to make the SDK
unimportable by following its own install instructions.

Installed from the **registry** (`npm install @figaro-protocol/sdk`)? It cannot
reach you — npm never runs a registry dependency's `prepare`, so nothing re-runs
the `rm -rf dist` below: measured, the published tarball's `dist/` arrives intact
with no `tsc` anywhere on `PATH`, and if you ever delete it, a plain
`npm install @figaro-protocol/sdk` re-extracts it. What follows is
**repo-checkout-only**.

`sdk/package.json` declares `"prepare": "node scripts/prepare.mjs"`, and npm
runs a `file:` dependency's `prepare` on **every** consumer install. The script
resolves the `typescript` compiler FIRST: absent, it keeps the shipped `dist/`
as-is and exits 0 (nothing is destroyed); present, it runs the real build
(`rm -rf dist && tsc`) and propagates its exit code, so genuine build failures
still fail.

So a `file:` install works from any state, but a **stale** checkout serves a
**stale** `dist/`. To build fresh, do this once, in this order, before the
consumer install:

```bash
git clone https://github.com/figaro-protocol/Figaro && cd Figaro
npm install                       # root: hoists typescript for the sdk workspace
npm run build --workspace sdk     # produces sdk/dist
```

…and point `file:` at the `sdk` directory **inside that checkout**. With
`typescript` hoisted to the checkout root, the consumer's install *rebuilds*
`dist/` on every install; without it, the shipped `dist/` is served unchanged.

## Your first commit

The shortest path from nothing to a bonded order on chain, on a devnet you own.
Every step is a command in a checkout of the public repo — which is also how you
install the SDK (see Install above). Nothing here is hosted by anyone: your
Anvil, your IPFS node, contracts you deployed, the standard public Anvil test
keys. The SDK calls are the same ones you make against a public chain; only the
addresses, the RPC URL and the signer change.

**1. Bring up the devnet.** From the repo root:

```bash
./scripts/devup.sh
```

One shot, idempotent, safe to re-run: clean-rebuilds `sdk/dist`, ensures Anvil on
`:8545` and a Kubo daemon (API `:5001`, gateway `:8080`), deploys the protocol
stack, and pins every clause spec, registered agreement and reference process design to IPFS and anchors each on the list of keys under its kind. It
writes the deployed addresses to `frontend/.env.local` (and
`.deployments/local.json`) — that file is where every step below reads addresses
from. It installs nothing: run `npm install` once at the repo root first (that
is what puts `tsc` where the SDK build below finds it — see the Install trap
above), and Foundry (`anvil`, `cast`) plus a running Kubo must already be there.
`scripts/devup.sh` states in its header what it starts and what it needs.

**2. Put something on the network to discover.** A fresh chain holds the reference
process designs and no members — no seller has bound a design, so there is nothing
to buy and discovery correctly returns nothing. Fill it either way:

- **the real path**, identical to what you would do on a public chain: publish a
  profile + catalog (`MembersRegistry` — "Member Profile + Catalog
  Documents" below) and register a process design
  (the list of keys' `register`), each under its stake;
- **the shortcut**, to reach a commit today — the repo's test seeder, which
  registers a few seed process designs and members through those same contracts:

```bash
cd frontend && node scripts/populate-test-data.mjs   # idempotent
```

**3. Build the SDK.**

```bash
npm run build --workspace sdk    # from the repo root; devup already ran it
```

**4. Originate.** `sdk/scripts/verify-origination.devnet.mjs` is the runnable
form of the whole handshake — two agents holding nothing but private keys, no
browser and no human:

```bash
cd sdk && node scripts/verify-origination.devnet.mjs
```

What it does, in order:

1. **Discovers the network.** `new FigaroContext(publicClient, addresses)` +
   `await ctx.sync()` folds the registry event streams into a live catalog. It
   picks its process design by HYDRATING each `contentURI` from the IPFS gateway —
   the process design checked against its process design hash (`anchorProcessDesign`), each
   agreement's registered agreement read from the list of keys' binding and
   checked against its key (`hydrateProcessDesign`) — and taking the
   single-order process design with the fewest clauses — no hardcoded id — and
   locates the commerce clause by the field its spec declares (`lineItems`),
   never by clause name.
2. **Registers the seller loop.** `makeSellerOfferHandler(…)` on an
   `InProcessChannel`, with both refusal floors filled in explicitly (an `accept`
   business rule plus an economic `policy` bounding currency and magnitude) and
   the registry-built `SpecSource` (`specs`), which arms the merkle-leaf sign
   gate, a `readDesign` reader, which hands the gate the hydrated process design
   an offer's provenance leaf names, and a `readProfile` reader, which reads the
   seller's own member profile (MembersRegistry → metadataURI → IPFS) when an
   offer arrives. The seller first binds the discovered process design in that
   profile: a seller accepts only orders under a process design it has bound. A
   handler missing either floor declines every offer; a handler with no
   `readProfile` or no `specs` refuses every offer, and one without
   `readDesign` refuses every offer naming a design — every offer, since every
   process is an instance of a process design.
3. **Runs the buyer loop.** `originateProcess(…)` instantiates the discovered
   process design's root agreement with the buyer's overrides, runs the merkle-leaf
   sign gate (`assertAgreementSignable` — every clause conforms to its spec,
   a composed denomination pin equals the commitment's token, the order
   carries every clause of the design it names, and every designer value the
   process design sets arrives unchanged; a missing required term, a clause restating
   the token or the payment, a pin contradiction, a dropped clause or a changed
   designer value refuses to sign), signs
   the EIP-712 commitment against a CHAIN-time deadline (`readChainTimestamp` +
   `computeDeadline` — never the machine clock), and hands the offer to the
   channel. The seller re-hashes the agreement against the committed
   `checkoutHash`, reads its own profile to confirm it has bound the
   process design the offer's provenance leaf names, runs the same gate through its
   own `specs`, applies its
   floors, approves its 2× bond and counter-signs. The buyer checks the reply
   is the offer it sent — the same struct, counter-signed by the seller it
   went to (`verifyRaceReply`); anything else throws before any chain call —
   then approves its own 2× bond and submits `FigaroCore.commit`.
4. **Asserts what landed.** The commit receipt must be `success`: one
   `OrderCommitted` on `FigaroCore`, both bonds pulled into it.
5. **Reads it back out of band.** A second `ctx.sync()`, then
   `ctx.getProcessesAsBuyer(buyer)` — the process is found from chain events,
   not from the return value of the call that created it, carrying the expected
   seller and payment.

A green run prints:

```
✓ discovered a single-order seed assembly
✓ located the commerce clause by its declared field
✓ the seller's own profile binds the assembly
✓ origination returned a tx (seller counter-signed, commit submitted)
✓ initiate-process commit landed on chain (status success)
✓ the originated process is discoverable on chain with the right seller + payment

AUTONOMOUS ORIGINATION PROVEN — no human in the loop
```

Three siblings run the same recipe with exactly one thing changed:
`verify-origination-chain.devnet.mjs` (a three-order process, one
seller taking two of the nodes), `verify-origination-http.devnet.mjs` (the
offer envelope crosses a real HTTP socket instead of the in-process channel),
and `verify-origination-a2a.devnet.mjs` (the same envelope rides the A2A
JSON-RPC interop wire via `A2aChannel`).

**5. Close it — the buyer resolves.** The script stops at a live bonded process,
which is the state the mechanism is about. Ending it is a single call, and only
the buyer can make it:

```ts
import { proposeActions, executeAction } from "@figaro-protocol/sdk/agent";

// The proposer rebuilds the commitment structs resolveProcess needs from the
// events themselves — nothing had to be stored client-side.
const [resolve] = proposeActions(ctx.getProcess(processId)!, buyer)
  .filter((a) => a.type === "resolve-process");
await executeAction(walletClient, publicClient, addresses, resolve);

// AND COUNT THE USAGE — right after the resolve confirms. resolveProcess calls no
// contract, so the resolve counts nothing; the designer rewards count each
// seller of a resolved process as ONE count of the process design its first order names,
// from UsageCounter.recordUse calls sent in their own transactions (anyone may
// send them; the merkle proof is what is trusted). The first order's call
// carries the agreement's provenance leaf (the agreement hash and process design
// hash it names, proved under the signed checkoutHash) and attributes the
// process, once; every other seller is counted with a zero process design and
// no proof. A seller counts only once its member stake, and the process design
// only once its registration, has stood the counter's seasoning() time: a seller
// not yet seasoned is reported as deferred, never failed, and may be recorded
// later while the process's period is open (src/rewards/UsageCounter.sol). One
// call, the headless twin of what the frontend sends after its resolve. Read
// the report, not the absence of an exception:
import { instantiateRootAgreement, recordProcessUsage } from "@figaro-protocol/sdk/agent";
// The agreement is REBUILT, never stored: step 4's hydrated process design + the same overrides
// re-instantiate it identically, and its merkle root IS the committed
// `checkoutHash` the counter opens the provenance leaf's proof against. Note the return
// shape: this is the bare Agreement — when you need its hash, compute it with
// `computeCheckoutHash(agreement)` (root export); only `buildOrderAgreement`
// returns the `{ agreement, checkoutHash }` pair. The rebuild reproduces the root only
// when no clause of the agreement is private: `buildBuyerOffer` (which originateProcess
// calls) draws a fresh blinding value for each private set, so a rebuild gives another
// root and the counter refuses the proof. With a private clause, build the offer with
// `buildBuyerOffer` yourself and keep the `agreement` it returns beside the commitment.
const agreement = instantiateRootAgreement(assembly, { buyer, seller: resolve.commitments[0].seller, overrides });
const report = await recordProcessUsage(walletClient, publicClient, addresses.usageCounter!, [  // optional on the record type; present on every shipped record
  // each order of the process with the agreement it carries
  { commitment: resolve.commitments[0], agreement },
]);
// report.attributed: the process design the first order's call attributed the process to;
// report.recorded: the sellers counted; report.deferred: each seller the seasoning gate
// refuses today, with the chain time it becomes countable; report.failures: the calls that failed.
```

Every order in the process is resolved atomically, `ProcessResolved` lands, and the
process reads `resolved` on the next `ctx.sync()`. No timeout, no arbitrator, no
third party who can do this instead — and resolution is terminal. A buyer agent
that resolves without recording credits no designer — the reward
mechanism's uniformity across actors is exactly this call.

**Two things bite here. Both are silent.**

*The two `processId`s — the DERIVED id and the SIGNED id.* `resolveProcess(bytes32
processId, Commitment[] commitments)` takes **two different ids that share a
name**, and they are not interchangeable: the ARGUMENT is the DERIVED id — the
`FigaroCore`'s storage key, the one `OrderCommitted` carries — while every struct
INSIDE `commitments` must carry the SIGNED id, the one the parties put under
their signatures — and a root order signed `processId = 0`. `FigaroCore`
recomputes `keccak256(processId ‖ hashStruct(c))` from both
(`commit` and `resolveProcess`, `src/core/kernel/FigaroCore.sol`), so putting the derived id inside the root
struct — the natural move, since that is what `OrderCommitted` carries and what
event reconstruction hands you — yields a hash that matches no committed order
and reverts `OrderNotCommitted`. The bridge is `restoreSignedProcessId(c,
chainId, core)` (root export): it re-derives the id from the struct-as-root and,
if that reproduces the id the event carried, hands the struct back with
`processId = 0`; a genuine sub-order is returned untouched. `executeAction`
(above) applies it to every element for you, which is the reason to prefer it —
the lower-level `resolveProcess(walletClient, core, processId, commitments)`
does NOT, and neither does hand-rolled `cast`.

*`AccrualNotOpen()` and `AccrualClosed()`.* `recordUse` opens by calling
`UsageCounter.currentPeriod()`, which is `(now − genesis) / periodLength`: it
reverts `AccrualNotOpen()` before `genesis()` and `AccrualClosed()` once the
256th period has ended (`src/rewards/UsageCounter.sol` `currentPeriod`), after
which usage is permanently unrecordable. Two consequences before that day: a
process's use lands in the period **open when its first seller is counted**,
not the one it resolved in, and the process then belongs to that period whole
(a seller of it first counted in a later period adds nothing); and
`recordProcessUsage` tolerates per-call reverts by design, so a closed accrual
does not throw — it returns a report where every call sits in `failures` and
`recorded` is empty. Check before you trust a run: `currentPeriod()` (it
reverts, so wrap it — the revert IS the answer), `periodClosed(uint8)`,
`periodEnd(uint8)`, `genesis()`, `periodLength()` and `seasoning()` are all in
`USAGE_COUNTER_ABI`, and both errors are in it too, so a revert decodes by name
instead of arriving as opaque bytes.

**6. Know the traps before you extend this.** The site's `/pitfalls` page is the
canonical list; the first one a chain integration hits is **sub-order
approval** — every `commit`, root or sub-order, pulls the FULL per-order bond
and nets nothing against bonds `FigaroCore` already holds, so approving the
increment reverts inside the token with `ERC20InsufficientAllowance`
while the earlier bonds stay locked until the buyer resolves. Size it with
`calculateSubOrderApproval` and check it with `assertApprovalCoversBond` (both
below).

## Eight Entry Points

**The generated API reference — every export, every signature.** TypeDoc over
this same source is served at
[figaroprotocol.com/sdk-api](https://www.figaroprotocol.com/sdk-api/index.html),
one page per entry point — all eight: the root package plus `/agent`, `/derive`,
`/clauses`, `/handoff`, `/signer`, `/relay`, and `/uniswap-v3`. `npm run docs` from `sdk/` regenerates
the whole reference from a checkout. This README stays the
manual — recipes, traps, and the order to do things in; the reference is where
you look a signature up.

### Where each entry point can run

Nothing here is browser-only, and two entry points are Node-only. The column that
matters is the last one: what the entry point actually needs from its host.

| Entry point | Browser | Node | What it needs from the host |
|---|---|---|---|
| root | yes | yes | `fetch` + `AbortSignal` (chain reads through `viem`, IPFS reads); no filesystem, no sockets. Bundles into a UI as-is. |
| `/agent` | yes | yes | Same as root, plus an outbound HTTP request per coordination hop (`HttpChannel`, `A2aChannel`, `SequencerClient`, `did:web` resolution); `BitchatChannel` makes none, since its frames go through the transport you pass it. In a browser those are cross-origin — the counterparty's endpoint must send CORS headers, which is why most agent loops run server-side. |
| `/derive` | yes | yes | Nothing. Pure functions over values you already hold — no chain client, no network. |
| `/clauses` | yes | yes | Nothing but `viem`'s encoders. Parse, validate and encode clause content with no chain and no network at all. |
| `/handoff` | yes | yes | The WebCrypto global (`crypto.subtle`) for AES-GCM: present in Node, and in a browser only in a **secure context** (https, or localhost) — over plain http the wrap/unwrap calls throw. |
| `/signer` | **no** | yes | `node:net`, `node:fs`, `node:crypto`, `node:path` — a UNIX socket and a keystore file. It is a **daemon plus a client**: run the daemon with the `figaro-signer` bin, then `socketSignerAccount` connects to its socket from your Node process. Never bundle this into a browser build. |
| `/relay` | **no** | yes | `node:child_process`, `node:fs`, `node:net`, `node:os`, `node:path` — it starts the relay program (`prover/sequencer`) on your machine, gives it a free local port and a temporary state file, and talks to it over HTTP. Never bundle this into a browser build. |
| `/uniswap-v3` | yes | yes | A chain client (`viem`) whose endpoint serves the chain's state at a named block. Uniswap v3, one venue a funding leg can route through and no part of the protocol: the router's, factory's and pool's interfaces, and the input an exact-output swap takes, computed from the pool. |

Verified by importing each built entry point under bare Node (`sdk/dist/*`),
and by the module graph: `/signer` and `/relay` are the only ones that reach a `node:`
builtin, and `/handoff` the only one that reaches `crypto.subtle`.

### Synopsis — which entry point is each export from?

Nothing is re-exported: **every name below lives in exactly one entry point**,
so this table answers the question you hit while reading a recipe ("was
`attestAsSeller` root or `/agent`?") without scrolling back to an `import`
line. It is a SYNOPSIS, not a reference — one line per export, no signatures.
Scope: **every export a recipe on this page calls.** For the full surface —
every export of all eight entry points, with signatures, parameters and types —
[figaroprotocol.com/sdk-api](https://www.figaroprotocol.com/sdk-api/index.html).

Constants follow a rule instead of a row: every `*_ABI`, `EV_*` (event
definition) and `RPGF_*` constant is a **root** export.

| Export | Entry point | What it does |
|---|---|---|
| `A2aChannel` | `/agent` | Coordination channel over the A2A JSON-RPC wire, the offer sealed as `prepareOffer` gives it; a declining seller comes back as `null`. |
| `a2aMessageFromWire` | `/agent` | Wrap the string a carrier takes (a sealed offer or a sealed answer) as the data part of an A2A message. |
| `answerOffer` | `/agent` | The responder's whole step for one message: refuse one over `MAX_SEALED_ORDER_MESSAGE_BYTES` before decoding it, open a sealed offer with the seller's own sealing key, refuse a sealed offer whose commitment names another seller, pick where the answer goes (the buyer's signed reply key, else the buyer's published key read through the caller's `MemberProfileReader` and taken only when the buyer's wallet signed it on the chain `sealing` names; with neither, a key the buyer's wallet did not sign, a reader that throws, or none, it gives `no-answer-key`, whose `buyerProfile` says why) before running the handler, and seal the answer. No answer goes unsealed, whatever form the offer came in. Never throws; the result says what happened (`signed`, `declined`, `rejected`, `refused`, `no-answer-key`). |
| `answerRefusalText` | `/agent` | The text a responder hands the carrier for a result it does not seal: a fixed sentence for each result, never the handler's own text; a rejection is "offer rejected" whether the offer came sealed or not, and its reason stays with the seller. |
| `ActionQueue` | `/agent` | Typed queue holding proposed actions for human approval before execution. |
| `addressesFromDeploymentRecord` | root | Map a published deployment record's keys onto `FigaroAddresses` — never spread the record. |
| `anchorAgreement` | root | An agreement as `Anchored<Agreement>` when its merkle root is the commitment's `checkoutHash`; null otherwise. |
| `anchorAttestationContent` | root | Attestation bytes as `Anchored<Hex>` when they hash to the event's `contentRef`; null otherwise. |
| `anchorClauseSpec` | root | The fetched spec BYTES (or exact text), parsed, as `Anchored<unknown>` when `computeClauseKey` of the parsed spec (its canonical bytes without the top-level `block`, hashed) is the clause key; null otherwise. |
| `agreementHashOf` | root | A registered agreement's hash — the merkle root over one leaf per composed clause (the clause key and the designer's fills; editorial prose excluded); the key the list of keys' agreement entries binds. |
| `agreementClauseLeaves` | root | The sorted leaves of a registered agreement's tree, one per composed clause. |
| `buildRegisteredClauseInclusionProof` | root | A composed clause's membership proof under `agreementHashOf`: its leaf, its sorted-pair proof, and the hash of the designer's fills for it. |
| `anchorRegisteredAgreement` | root | A fetched registered agreement as `Anchored<RegisteredAgreement>` when `agreementHashOf` of it is the key; null (absence) otherwise. |
| `anchorProcessDesign` | root | A fetched process design as `Anchored<ProcessDesign>` when its merkle root over the agreements and terms is the list of keys' `processDesignHash`; null otherwise. |
| `assertAgreementSignable` | root | The ONE pre-signature thrower: every clause conforms to its spec, the terms equal the struct, every clause of the design is carried and none beyond it, and the designer's values equal the design's; it refuses what it cannot read — a clause whose spec is not in the `SpecSource`, and a content-withheld clause. |
| `assertApprovalCoversBond` | root | Throws when an approval is short of the full per-order bond `FigaroCore` will pull. |
| `attestAsBuyer` | `/agent` | Submit a root-buyer attestation for one leaf of a committed order — a clause, or the provenance leaf. |
| `attestAsSeller` | `/agent` | Submit a seller attestation for one clause of a committed order. |
| `BitchatChannel` | `/agent` | Coordination channel over Bitchat's binary packet format, through a transport you back with a Bitchat client, the offer sealed as `prepareOffer` gives it; fragments above the link's frame limit. |
| `serveBitchatOffers` | `/agent` | The seller's end of `BitchatChannel`: answers each offer that arrives on the transport as `answerOffer` does, and tells `onAnswer` each result; returns the function that stops it. |
| `batchAttestationTypedData` | `/agent` | The typed data of a batch-path attestation, `AttestSeller` or `AttestBuyer`, under the batch verifier's domain; the wallet signs it and `SequencerClient.submitSignedAttestation` sends it. |
| `buildChainOffers` | `/agent` | Buyer-sign a whole chain's offers, in commit order, through the one process design walk. |
| `buildCommitment` | root | Build the `Commitment` struct and the EIP-712 typed data to sign. |
| `buildCommitmentSafe` | root | `buildCommitment` for a sub-order, its `runningTotal` the process's landed running total plus the order's payment, so the struct matches what `commit` and the proof program check. The process is read on either path (`readProcessState`) when `addresses.batchVerifier` is set; pass the deployment's `deploymentBlock` as `fromBlock` in its fifth argument. |
| `buildDomain` | root | The EIP-712 domain for a chain id + `FigaroCore` address. |
| `buildOrderAgreement` | root | Build one order's agreement document and its merkle tree from its clause map. |
| `handoffMessageTypedData` | `/handoff` | The EIP-712 typed data a sender's wallet signs for one ECDH message, under the domain of the contract the order lives in: the kind, the ceremony, the sender, the recipient, the sender's time and the body's hash (`HANDOFF_MESSAGE_TYPES`). |
| `verifyHandoffMessage` | `/handoff` | The receiver's checks on one ECDH message: this ceremony, the order's counterparty as sender, a signed time later than the last accepted of its kind, and a signature over typed data rebuilt with the receiver as recipient and its own view of the order's chain and contract. Returns `{ accepted: true }` or the refusal; never throws. |
| `sealedReplyKeyTypedData` | `/handoff` | The EIP-712 typed data a sender's wallet signs to ask for an answer sealed to a reply key: a `HandoffMessage` of kind `SEALED_REPLY_KEY` under the order's domain, its ceremony the order hash, its recipient the wallet asked to answer, its body the reply key; a key in any spelling but compressed, unprefixed lowercase hex throws. |
| `verifySealedReplyKey` | `/handoff` | Is a sealed reply key signed by the order's other party, for this order hash, this recipient and this deployment? Returns `{ accepted: true }` or the refusal; never throws. |
| `sealOrder` | `/handoff` | Seal a serialized order to the recipient's published key as a `SEALED_COMMITMENT_PAYLOAD` message: a new random thread id (or the one given, for an answer), the temporary public key, the sealed bytes, and inside them an optional signed reply key. Throws for an order over `MAX_COMMITMENT_PAYLOAD_BYTES` or a message over `MAX_SEALED_ORDER_MESSAGE_BYTES`. |
| `openSealedOrder` | `/handoff` | Open a sealed order with the recipient's sealing key: the order, its other party, and `replyTo`, the reply key only when that party signed it for this order and recipient. Throws `SealedOpenError` with `openSealed`'s refusals and `too-large`, `not-an-order`, `not-a-party`. |
| `sealAnswer` | `/handoff` | Seal the answer to an opened order on its thread id, to the reply key its other party signed; throws `ReplyKeyRefusedError` and seals nothing when there is none. |
| `ReplyKeyRefusedError` | `/handoff` | What `sealAnswer` throws when an opened order carries no reply key its other party signed: `refusal` is `absent` or the signature's refusal. |
| `parseSealedOrderMessage` | `/handoff` | Read a sealed order message as a transport hands it in, text or bytes: refuses one over `MAX_SEALED_ORDER_MESSAGE_BYTES` as `too-large` before it decodes or parses it, and one not in its one spelling as `malformed`. |
| `serializeSealedOrderMessage` | `/handoff` | A sealed order message as compact JSON, the form a carrier takes. |
| `MAX_SEALED_ORDER_MESSAGE_BYTES` | `/handoff` | The most bytes a serialized sealed order message takes: the base64url of the IV, a padded plaintext of at most 1 MiB and the tag, and 1 KiB for the envelope. |
| `newThreadId` | `/handoff` | 32 random bytes as `0x` and 64 lowercase hex characters: a sealed order's thread id. |
| `isCanonicalPublicKey` | `/handoff` | Is a value a secp256k1 public key in the one spelling sealed messages and profiles accept: compressed, unprefixed lowercase hex, a point of the curve? |
| `SEALING_KEY_SCHEME` | `/handoff` | `figaro:sealed-message:v1`: the scheme of a profile's sealing key, and the HKDF `info` of a sealed message. |
| `profileSealingKey` | root | The sealing key a member profile publishes (`handoffSealingKey`), checked for a member and a chain: `present` with the key only when the member's wallet signed it (`verifyPublishedSealingKey`); `absent` when the profile publishes none, one under another scheme, or one in any spelling but the canonical one; `unbound` with `unsigned` or `bad-signature` otherwise. Never rewritten. |
| `signedSealingKey` | `/handoff` | The `handoffSealingKey` field a member publishes: the key under the member wallet's EIP-712 signature (`sealingKeyTypedData`), asked through the caller's `sign` and checked to recover to the member before it is returned. The policy signer's gate refuses it: a principal signs it once with the wallet's key held outside the agent. |
| `sealingKeyTypedData` | `/handoff` | The typed data a member's wallet signs over its sealing key: one `HandoffMessage` of kind `SEALING_KEY`, sender and recipient the member, `ts` 0, `bodyHash` the keccak-256 hash of the key, under `sealingKeyDomain(chainId)`, `{ name: "Figaro sealing key", version: "1", chainId }`, which names no contract. |
| `sealingKeyDomain` | `/handoff` | The EIP-712 domain of a sealing key's signature: the chain id and no contract, since one key serves orders on both paths. |
| `verifyPublishedSealingKey` | `/handoff` | Is a published sealing key signed by this member for this chain? `present`, `absent`, or `unbound` with `unsigned` or `bad-signature`; ECDSA only, so a contract account is never `present`; never throws. |
| `UnboundSealingKeyError` | `/handoff` | What `prepareForCarrier` and `prepareOffer` throw, with nothing sent, for a published key its recipient's wallet did not sign; a `NoSealingKeyError`, with `reason` `unsigned` or `bad-signature`. |
| `withClauseBlinding` | root | One clause's committed values with the blinding value of its private set drawn (`blinding: true` in the spec), read by the clause key from a `SpecSource`; it always draws, over any value the data already carries, so no seed is carried into a second commitment; call it once per draft and keep the result; a public clause, a process-log clause and an unloaded spec pass unchanged. It takes no parameter for the caller's own blinding value, and a value the caller's data carries is not kept, so a caller that rebuilds a draft by filling it again gets another `checkoutHash`. `buildBuyerOffer`, `buildQuoteRequest` and `buildChainOffers` likewise draw over a blinding value their `overrides` carry (`withAgreementBlinding`, which `sdk/src/agent/originate.ts` exports for the SDK's own modules and which neither the package root nor its `/agent` entry re-exports, takes no such parameter either). |
| `withFreshBlinding` | root | One set of fields' values (a clause's `fields` or one `stages[N]`) with its blinding value drawn where absent; given the party's own data, it keeps only the value that data carries and draws over any other (one a design carried). |
| `prepareAttestationContent` | `/agent` | A witness's content checked against its spec (the private set's rules re-checked), its blinding value drawn (a zero one, or the committed set's own, refused), encoded: `{ content, contentRef, values }`; keep `content` and `values` before sending a private one. |
| `freshBlindingHex` | root | 32 random bytes as `bytes32-hex`, from `generateSalt`; throws without Web Crypto. |
| `buildQuoteRequest` | `/agent` | Build an UNSIGNED RFQ draft, priced at the buyer's ceiling. |
| `buildProcessDesign` | root | Design time: the process design of agreements plus the new agreements to register; each new agreement carries exactly the clauses composed for its order; binds a registered agreement as is or composes a new one; each entry carries its own `follows`. |
| `composeOrderAgreement` | root | ONE agreement's registered agreement from the clauses a designer selected — the scope check, the value-free rule, at least one clause — and its `agreementHash`; `buildProcessDesign` composes every new agreement through it, and a designer registers one on its own through it. |
| `buildProvenanceInclusionProof` | root | Merkle proof that the agreement's provenance leaf sits under a signed `checkoutHash`. |
| `buildAgreementInclusionProof` | root | An agreement's membership proof under `processDesignHash`, with its `agreementContentHash` — what a reader opens to see that an agreement is one of a process design's. |
| `buildProcessUsageClaims` | root | The usage claims of a resolved process: one for each seller, the first order's first, naming the process design; an order whose claim does not build is reported and skipped. |
| `buildSignedClauseInclusionProof` | root | Merkle proof that one clause sits under a signed `checkoutHash`. |
| `buildSwapWitnessTypedData` | root | Permit2 witness typed data for the swap-and-commit funding leg. |
| `readSwapCoordinatorContracts` | root | Reads the router and Permit2 a swap coordinator holds, from the coordinator on the chain. |
| `buyerFieldNames` | root | The content fields of one clause the buyer fills at checkout, derived from its fetched spec: every field named in no fills list (`block.design.fills`, `block.checkout.catalogueFills`, `block.checkout.profileFills`), no catalog measure, no mark the checkout walk fills (`mechanicallyFilledFieldNames`), and not a blinding field. None for a clause that signs the empty anchor. |
| `BuyerFieldsError` | root | What `fillBuyerFields` refused: `missing` (each required buyer field with no value, by order, clause and field), `refused` (each value for a field that is not the buyer's, with its clause when it was addressed to one), `unread` (each composed clause whose spec was not fetched) and `ambiguous` (each bare field name that more than one clause of an order makes the buyer's, with those clauses, when not every one of them is addressed by key). |
| `buildUsageClaim` | root | One resolved order's usage claim: on a process's first order, the provenance its agreement names with the leaf's proof; on any other, none. |
| `calculateBonds` | root | `sellerBond = 2 × runningTotal`, `buyerBond = 2 × payment`. |
| `KERNEL_EQUILIBRIUM` | root | `FigaroCore`'s equilibrium stated once (`sdk/src/equilibrium.json`): bonds, payoffs on both bases, the outcome table, the deterrent gap, the hypotheses, the worked example — render numbers from it, never retype them; the paper owns the theorem. |
| `calculateRootApproval` | root | The ERC-20 approval each party needs before a ROOT commit. |
| `calculateResolution` | root | What each party receives after `resolveProcess`: its bond back, and exactly `payment` crossing. |
| `calculateSubOrderApproval` | root | The approval before a SUB-order commit — the FULL bond, never the increment. |
| `canonicalContentHash` | root | `keccak256` over the canonical serialization — a clause's key when given the spec without its `block`, and the hash of a designer's fills in an agreement's clause leaf. |
| `capGeohashGrain` | `/clauses` | Truncate a geohash to its disposition's grain cap: 6 characters when public, 12 when private. |
| `canonicalize` | root | THE canonical-JSON convention: sorted keys at every depth, array order kept, no whitespace. |
| `checkSellerBindsProcess` | root | The seller's bound-process-design check: the process design an order's provenance leaf names must be one the seller's own profile binds, read through a `MemberProfileReader` at acceptance time; refuses a missing provenance leaf, a missing reader and an unreadable profile. Every seller acceptance path runs it. |
| `checkEndpointLogAgreement` | root | Agreement over the event sets N endpoints returned for one pinned range — pure, caller-fetched. |
| `checkAgreementPresentations` | root | Check each presentation shown against the request its agreement's clause declares and against the order's challenge; one outcome for each request, `unchecked` where no verifier is registered for the standard. |
| `makePresentationAttachments` | root | Make, through the holder's own maker, one presentation for each request an agreement declares, bound to the order's challenge. |
| `registerPresentationVerifier` | root | Register a verifier under the name of a presentation standard. |
| `sdJwtVcVerifier` | root | Build an SD-JWT VC verifier that takes an issuer's keys from the resolver you pass, in place of the issuer's published metadata. |
| `commit` | `/agent` | Submit `FigaroCore.commit` with both signatures; any holder of the payload may broadcast. |
| `commitOrder` | `/derive` | A process's orders in commit order, by the running total each commit carried, the same on either path. |
| `computeCheckoutHash` | root | The agreement's merkle root over its sorted clause leaves, its two-key provenance leaf and its topology leaf. |
| `computeClauseKey` | root | A clause's key: `keccak256` of `clauseKeyPreimage(spec)`, the canonical bytes of the spec without its top-level `block` — the registry key, every clause's `clause`, and the attest calls' `clauseId`. |
| `clauseKeyPreimage` | root | The bytes a clause key hashes: `canonicalize` of the spec without its top-level `block`. |
| `computeOrderHash` | root | An order's on-chain hash, `keccak256(processId ‖ hashStruct(commitment))`, as `FigaroCore` derives it; a root order's process id is its EIP-712 digest under the chain and contract given. |
| `computeDeadline` | root | A deadline from CHAIN time; pair with `readChainTimestamp` — there is no wall-clock fallback. |
| `computeRpgfAllocations` | root | Off-chain mirror of `RpgfMinter.claim`: each designer's share, `alloc · tally / total`, of a period's allocation. |
| `finalizeRpgfPeriods` | root | Off-chain mirror of `RpgfMinter`'s finalization: each period's release, `(reserve − released) / divisor` with use and nothing without, and the sum released through it. |
| `computeClauseLeaf` | root | One merkle leaf — double-hashed, so a leaf preimage can never be replayed as an internal node. |
| `computeTopologyLeaf` | root | The agreement's topology leaf over the order hashes it follows: `keccak256(keccak256(TOPOLOGY_LEAF_DOMAIN ‖ uint256(n) ‖ dataHash))`, a 96-byte inner preimage no clause key reproduces. |
| `counterSignDraft` | `/agent` | Candidate side: validate an inbound race draft and countersign, or decline. |
| `decodeContentFromSpec` | `/clauses` | Canonical ABI bytes back to JSON content — the exact inverse of `encodeContentFromSpec`. |
| `depthsOverParents` | root | Depth per node over in-set parent edges — root = 0, child = max(parent depths) + 1. |
| `deriveAnchored` | root | What is read out of an `Anchored` document, typed `Anchored` too; a rejecting parse throws through. |
| `deriveAgreementWithdrawGate` | `/derive` | Whether a registered agreement's stake is withdrawable: in-flight processes whose provenance names its key. |
| `deriveProcessWithdrawGate` | `/derive` | Whether a process design's stake is withdrawable: in-flight processes whose provenance names its process design hash. |
| `deriveClauseWithdrawGate` | `/derive` | Whether a clause's stake is withdrawable, and what still blocks it. |
| `deriveInFlightOrders` | `/derive` | Every committed order whose process has not resolved. |
| `derivePricedFields` | root | The copies of a quoted figure inside the clauses, read from the composed clauses' specs: the unit price of each line of every clause whose spec marks priced lines (`block.checkout.pricedLines`); empty when no such clause is composed or the specs are not cached. The quote itself moves the commitment's payment, so an empty list still quotes. |
| `deriveSharedSecretAsReceiver` | `/handoff` | ECDH shared secret from the sender's public key and your private key. |
| `deriveSharedSecretAsSender` | `/handoff` | ECDH shared secret from your private key and the receiver's public key. |
| `deserializeCommitmentPayload` | `/agent` | Parse a wire envelope back into a `CommitmentPayload`. |
| `serializeCommitmentPayload` | `/agent` | Serialize a `CommitmentPayload` to its wire JSON (bigints as hex strings). |
| `didDocumentMatchesAddress` | `/agent` | Does this DID document name this wallet? A consistency check, never proof of control. |
| `didWebEndpointResolver` | `/agent` | Resolve a seller's coordination endpoint through `did:web`, address-checked. |
| `DISABLED_SWAP_FUNDING_LEG` | root | The inert swap-funding leg — pass it for the party that is not swapping. |
| `encodeContentFromSpec` | `/clauses` | JSON clause content to canonical ABI bytes — one generic encoder, no per-clause path. |
| `executeAction` | `/agent` | The single dispatch point for any `ProposedAction`; restores each root's signed `processId` for you. A resolve or an attestation of a process on the batch path goes to the relay client its sixth argument names (`{ relay: SequencerClient }`), signed under the verifier's domain; with none, nothing is sent and the result is `sent: "nothing"`. It returns `ActionResult`: `sent: "transaction"` with the hash, `sent: "relay"` with the relay's operation id, or `sent: "nothing"`. |
| `filterActions` | `/agent` | The proposed actions of one type, typed to that type. |
| `extractOverlays` | `/derive` | Group attestations into one overlay graph per clause family PRESENT — the open graph class. |
| `extractServiceEndpoints` | `/agent` | Read a DID document's `service` entries — WHERE to reach the agent behind it. |
| `fetchAttestationRecords` | root | Attestations from BOTH paths, address-filtered and tagged per row. |
| `fetchCoreEvents` | root | The order and process events of BOTH paths in a block range — `FigaroCore`'s and, when `batchVerifier` is set, the verifier's — grouped, typed and in chain order; chunks `getLogs` internally. |
| `fetchDiscoveryEvents` | root | Registry events (clauses, process designs, members); an unconfigured registry contributes nothing. |
| `fetchEndpointLogAgreement` | root | The same agreement report, fetched from caller-supplied clients over one pinned `[fromBlock, toBlock]`. |
| `fetchProcessesResolved` | root | For each process id, whether it has resolved and the block of its `ProcessResolved`: the Core's `processes(id)` getter decides the direct path, the verifier's `ProcessResolved` the batch path. |
| `fetchRunningTotal` | root | A process's landed running total, whichever path made it (`readProcessState`); pass `batchVerifier` and `fromBlock` to read a batched process, which the Core's getter answers as zero. |
| `fetchSkippedBatchUses` | root | Each batch whose call to the counter reverted whole (`BatchAccrualSkipped`), with the period, the usage claims and the uses read from the `BatchOperations` log of the same transaction, on every call route. `fromBlock` is required (the deployment's `deploymentBlock`); a failed read throws. Each claim can be sent again with `SequencerClient.submitUsageClaim`, without the agreement, and a later batch may prove it while a period is open. |
| `fetchUsageRecords` | root | `UsageRecorded` events — the direct-path half of the rewards mirror. |
| `FigaroContext` | `/agent` | The stateful agent context; `sync()` folds chain events into a live catalog and process set, reading each order emitter apart so every order and process carries the path that emitted it (`Order.path`, `Process.path`: "direct" or "batch"). |
| `fillBuyerFields` | root | Fill the buyer's checkout fields of every order of a process by the field each fetched spec declares (`buyerFieldNames`), never by a clause's id or name. Takes the planned orders (`planProcessOrders`), the spec source and the buyer's values (`BuyerFieldValues`: `all` for every order, `byOrder` by node id, which wins; each a `BuyerFieldSet` of `fields` by bare field name and `byClause` by clause key, which wins within its scope). A field name is defined only within one clause's spec: a bare name fills the one clause of an order that makes it the buyer's. Returns, per node id, clause key → the buyer's values, to merge into that order's overrides. Throws `BuyerFieldsError` for a required buyer field with no value (a value the order carries, or a spec `default`, counts), a value for a field no composed clause makes the buyer's, a bare name that more than one clause of an order makes the buyer's unless each is addressed by key, and a clause whose spec was not fetched. |
| `fillCatalogueMeasures` | root | Fold the measures each composed spec declares in `block.checkout.catalogueMeasures` from the lines' catalog items; a missing measure stays missing. |
| `fillClassClauses` | root | Fold catalog-filled class values (freight class, hazmat, cold chain, …) onto their leaves. |
| `fillCheckoutDerivations` | root | Compute each field a composed spec derives (`block.checkout.derives`), by its declared rule over its declared inputs; a rule the registry does not hold, or inputs it cannot derive from, leave the field as it was. |
| `fillDerivedClauses` | root | Run every fold the order composes — catalog measures, class, profile, then the derived fields (`fillCheckoutDerivations`). |
| `fillPricedLines` | root | Write the order's lines into the first composed clause whose spec marks priced lines (`block.checkout.pricedLines`), in the item shape the mark names; nothing when no such clause is composed. The payment and the token stay in the commitment. |
| `fillProfileClauses` | root | Fold the seller's profile-filled clause values onto their leaves. |
| `filterByClause` | `/derive` | Narrow attestation events to one clause. |
| `followsOfEdges` | `/derive` | The `followsOf` that `marketShape` takes, read from `processEdges`. |
| `filterByOrder` | `/derive` | Narrow attestation events to one order hash. |
| `filterByProcess` | `/derive` | Narrow attestation events to one process id. |
| `filterByStage` | `/derive` | Narrow attestation events to one stage; the stage's meaning is in the clause spec. |
| `generateOrderKeypair` | `/handoff` | A fresh ephemeral secp256k1 keypair for a single order's handoff. |
| `geohashesMatch` | `/derive` | Do two geohashes agree at a given precision? Default 6 characters. |
| `getRateQuantityResolver` | root | Look up a registered rate-quantity resolver by its source name. |
| `haversineDistance` | `/derive` | Great-circle distance between two lat/lng points, in kilometers. |
| `HttpChannel` | `/agent` | Coordination channel over plain HTTP, the offer sealed as `prepareOffer` gives it; `204` is the seller declining, not an error; `412` is a seller with no key to seal its answer to. |
| `InProcessChannel` | `/agent` | In-process channel — both parties run real sign/validate logic; only the wire is elided. |
| `hydrateProcessDesign` | root | A process design with each agreement's registration read through your fetcher and checked against its key; null (absence) if any agreement fails. |
| `instantiateRootAgreement` | `/agent` | Instantiate a hydrated process design's ROOT agreement (`rootAgreementOf`: the first entry that follows nothing) into the signable agreement; same inputs rebuild it identically. A design in which every entry names a parent is refused. |
| `isAddressHex` | root | Is this value a 20-byte hex string? The one home for the address-shape regex. |
| `isBytes32Hex` | root | Is this value a 32-byte hex string? The one home for the bytes32-shape regex. |
| `isDecimalAmountString` | root | Is this value an amount in whole token units, digits with an optional fraction (`"180"`, `"0.25"`)? The grammar of a catalog item's `price`; the shape only, never the token's decimals. |
| `isProcessRoot` | root | Whether a committed order is its process's root, from its `OrderCommitted` fields: `runningTotal == payment`. Reads no agreement, so an absent or unread topology leaf never decides it. |
| `listedPriceInSmallestUnit` | root | A catalog item's listed `price` in the token's smallest unit, exactly; null when it is not in the amount grammar or is finer than the token's decimals. Never rounds. |
| `makeA2aOfferResponder` | `/agent` | Turn a seller's `OfferHandler` into a framework-agnostic A2A responder, with `answerOffer`'s options and its result beside the body. |
| `makeHttpOfferResponder` | `/agent` | Turn a seller's `OfferHandler` into a framework-agnostic HTTP responder: request body in, status, body and `answerOffer`'s result out. |
| `MAX_OFFER_WIRE_BYTES` | `/agent` | The longest string an offer or an answer takes on a carrier: a sealed order message. Each channel reads a response up to it. |
| `makeSellerOfferHandler` | `/agent` | SELLER LOOP: validate, apply both refusal floors, approve the bond, counter-sign. |
| `makeSellerQuoteHandler` | `/agent` | Mountable seller responder for the RFQ quote leg. |
| `makeSellerRaceHandler` | `/agent` | Mountable candidate responder for the dispatch-race leg. |
| `marketShape` | `/derive` | Per-process-design aggregates over the process graph; attribution is caller-supplied, never guessed. |
| `maxOrdersResolvablePerProcess` | root | The largest N whose `resolveProcess` fits the active chain's block gas budget. |
| `wireFromA2aMessage` | `/agent` | The string an A2A message's data part carries; `null` when the message has no data part. `answerOffer` or `prepareOffer`'s `readAnswer` reads it. |
| `originateProcess` | `/agent` | BUYER LOOP: instantiate, sign, offer, await the counter-signature, approve, commit. |
| `openSealed` | `/handoff` | Open a message `sealToKey` sealed, with the recipient's private key and the thread id it arrived on; throws `SealedOpenError` (`cannot-open`, `malformed`, `wrong-version`, `wrong-recipient`, `wrong-key`, `wrong-thread`) and returns the payload and the reply key with its sender's signature, checked for shape only (`openSealedOrder` checks the signature). |
| `parseAttestationLogs` | root | Decode `Attestation` logs — filter by contract ADDRESS; the topic hash is shared with the batch path. |
| `parseClauseSpec` | `/clauses` | Parse and validate an unknown value as a `ClauseSpec` (the spec's own structure, not its content). |
| `parseFieldSpec` | `/clauses` | Parse ONE field spec — for fields declared outside a clause's content `fields`. |
| `parseEachFieldSpec` | `/clauses` | Parse a list of field specs, element `i` at `path[i]`; returns the well-formed ones and reports every malformed one. |
| `parseMemberCatalogDocument` | root | Strict parse of a pinned catalog document; throws on malformed input. |
| `parseMemberProfileDocument` | root | Strict parse of a pinned profile document; throws on malformed input. |
| `parseProjectionHints` | root | Read a spec's `block` projection hints — design fills, checkout fills, article. |
| `specIsProcessLog` | root | Whether a spec's `block.design.article` is `"attestations"`, a process log a frontend presents as a lifecycle; presentation only, never what the clause signs. |
| `specPricedLines` | root | A clause spec's priced-lines mark (`block.checkout.pricedLines`), only when the spec's own fields bear it out: the marked field an array of objects with `quantity` an integer and `unitPrice` a bigint. Undefined for a clause with no mark or a mark the fields contradict. |
| `planSubOrderSellers` | root | Topologically order a process design's sub-orders and resolve each one's bound seller. The root is `rootAgreementOf`'s: the first entry that follows nothing; a later entry that follows nothing is a sub-order. A design in which every entry names a parent is refused. |
| `parseAgreementRegistryLogs` | root | Decode the list of keys' logs under the agreement kind into registrations and stake withdrawals, keyed by `agreementHash`. |
| `planProcessOrders` | root | A hydrated process design's agreements in commit order, each with its clause bag (keyed by clause key). |
| `processEdges` | `/derive` | Each process's orders in commit order, and each order's signed edges where the caller holds its agreement and it hashes to the order's `checkoutHash`; every other order's edges are unknown. No commit position stands in for an edge. |
| `profileValuesFor` | root | The profile-filled clause values a given seller publishes, read from its catalog. |
| `projectAgentServices` | root | Read the agent service endpoints out of a profile document, tolerating partial ones. |
| `projectProcessGraph` | `/derive` | The process graph, labeled protocol-enforced — `reconstruct()`'s topology as a first-class object. |
| `projectResolutionGraph` | `/derive` | Per-order bonds locked and payouts at resolve, grouped into `FigaroCore`'s LINEAR per-process chains. |
| `projectValueFlow` | `/derive` | Denomination nodes and flow edges: resolutions per denomination, swap legs between denominations; no venue list is bundled. |
| `proveAndSettle` | `/relay` | Prove and land the buyer's resolve on the batch path with a relay of your own, started on the state it rebuilds from the chain. |
| `quoteExactOutputFromPools` | `/uniswap-v3` | The input that buys an exact output through a Uniswap v3 router, at the cheapest tier, computed from the pools its factory names, every read at one block; `null` when no tier answers (no pool, a pool never priced, liquidity runs out, the read cap is reached, a read fails). |
| `proposeActions` | `/agent` | Every action a wallet may take on a process it is already in, each carrying the process's `path`. |
| `proposeInitiations` | `/agent` | Every process a wallet could START — one per live-staked process design. |
| `prepareOffer` | `/agent` | The sender's step before any carrier holds an offer: read the seller's sealing key through the caller's `MemberProfileReader` and seal to it, with a reply key the buyer's wallet signs (`signReplyKey`) or, when it cannot sign, an answer to the buyer's own published key (`openingKeyHex`); to a seller that publishes no key it throws `NoSealingKeyError`, and to one whose key its wallet did not sign `UnboundSealingKeyError`, with nothing sent; no option sends an offer unsealed. Throws, with nothing sent, when the commitment names another seller, when no reader is given, or when the reader throws. Returns the carrier's string and `readAnswer`, which opens the answer, checks its thread id and seller, and refuses any answer that is not sealed. |
| `prepareForCarrier` | `/handoff` | The form an order takes before any carrier holds it: sealed to the recipient's published key (`recipientKey`, the profile's `handoffSealingKey`) once its signature recovers to the recipient on `chainId`. With no key it throws `NoSealingKeyError`, with an unsigned or foreign signature `UnboundSealingKeyError`, and nothing is sent; no option sends the order unsealed. |
| `readChainTimestamp` | root | The chain's `block.timestamp`: the only clock a protocol deadline may be computed from. |
| `readProcessResolveCapacity` | root | A process's landed active orders against the chain's resolve ceiling, whichever path made it (`readProcessState`); its fifth argument takes `batchVerifier` and `fromBlock`. |
| `readProcessState` | root | One process's root buyer, token, running total and active order count, whichever path made it: the Core's `processes(id)` getter for a direct process; for one the Core does not know, the verifier's `OrderCommitted` and `OrderResolved` for its id, when `batchVerifier` is given (pass `fromBlock`, the deployment's `deploymentBlock`). The state is the landed one. |
| `readFundingLegs` | `/derive` | The swap legs one commit transaction carries, read from its receipt's ERC-20 transfers: one per party that funded its bond through the coordinator. |
| `readHeldValues` | root | The values of an enum field a chain holds, read from the contracts a spec's `block.checkout.heldValues` hint names for that chain, by the reader its standard registers: `"all"` when the hint names no contracts for the chain, none when the read fails or no reader is registered. Never throws. |
| `readHeldValuesOutcome` | root | The same read with the failure kept apart: `unhinted`, `unread` with its reason, or `held` with the values. A deploy check reads this one, so a read that fails is never taken for a value absent. |
| `registerHeldValuesReader` | root | Register a reader under the standard name a hint gives it; the two registered by default are `kleros-liquid-policy-courts` (a KlerosLiquid arbitrator, whose root court is court 0) and `kleros-core-policy-courts` (a KlerosCore arbitrator, whose root court is court 1). Keyed by standard, never by clause. |
| `specHeldValues` | root | A raw spec's `block.checkout.heldValues` entries: the well-formed ones as hints, the rest by field name as malformed. |
| `readPricedLines` | root | The priced lines an agreement commits, read through each clause spec's `block.checkout.pricedLines` mark; `pricedLinesSum` sums quantity × unit price, which nothing holds equal to the payment. |
| `readTokenReport` | root | What a token's own contract can do to a bond, read from the chain at one block with no list of tokens: a non-zero EIP-1967 or EIP-1822 upgrade storage key and a `paused()` that answers (facts), a part kept from a `transferFrom` or a `transfer`, measured by `eth_simulateV1` for the holder and amount a probe names (a fact), and blocklist functions found in the code or answering (a guess). A read that fails, or a node that serves no `eth_simulateV1`, leaves its property `not-determined` with the reason; a rebase is not read. It never scores a token or calls one safe. |
| `readUtilityTokenPin` | root | The designer's pinned denomination, read from a process design's composed clauses: the one designer-filled `address-hex` field of a clause that binds the whole process design (`scope: "process"`) of the denomination article (`specDenominationPinField`). |
| `reconstruct` | root | Rebuild the full process topology from parsed core events. |
| `reconstructDiscovery` | root | Rebuild the live registry view; a member's current profile URI is EVENT-derived, not a getter. |
| `reconstructOrdersFromProcessDesign` | root | THE hydrated-process-design→orders walk: root signs `processId = 0`, children carry the real order hashes of the orders they follow. |
| `provenanceContentRef` | root | The provenance leaf's fingerprint for an agreement hash and a process design hash — its data hash, and the `contentRef` its attestation carries. |
| `provenanceLeafAttestation` | root | The provenance leaf's attestation inputs — reserved key, fingerprint, proof, content ref — for `attestAsBuyer`. |
| `recordProcessUsage` | `/agent` | File direct-path usage in its own transactions, sent after the resolve (the resolve counts nothing; anyone may send them): `recordUse` for the first order with its provenance, then each other seller; a seller not yet seasoned is `deferred`, a call that reverts lands in `failures`, never thrown. |
| `registerRateQuantitySource` | root | Register a resolver for a catalog's rate-quantity source (a composition tenant, no core edit). |
| `requestCounterSignatures` | `/agent` | Fan out race drafts, verify each reply by exact struct match, rank cheapest first. A draft holding a private clause goes out in its public form and only the winner receives it whole. |
| `requestQuotes` | `/agent` | Fan out RFQ requests, verify each reply by reconstruction, rank cheapest first. A request holding a private clause goes out in its public form and only the winner receives it whole. |
| `resolveDidWeb` | `/agent` | Resolve a `did:web` identifier — https-only, no redirects, size-capped (SSRF-hardened). |
| `resolveInputFormat` | `/clauses` | A string field's resolved format, static or named by a sibling: the static `format`, or, under `formatFromField`, the named sibling's value, then that sibling's default, then `format`. |
| `resolveProcess` | `/agent` | The low-level buyer-only resolve. Does NOT restore signed root ids — prefer `executeAction`. |
| `resolveAuthoredClauseKeys` | root | SEED-TIME authoring only: rewrite the clause NAMES in a process design or member document you wrote by name to the keys of the specs you loaded (`name@version` disambiguates); never a read path. |
| `resolveSubOrderPricing` | root | Price a sub-order live from its own contributor's catalog. |
| `restoreSignedProcessId` | root | Turn an event-derived ROOT commitment back into the struct that was signed (`processId = 0`). |
| `specMarkedFields` | root | The fields a `block` mark names, by the spec's own names, when the spec declares each once; undefined when the spec's own fields contradict the mark. |
| `specEndpoints` | root | A clause's route mark (`block.checkout.endpoints`) when its origin and destination are two declared string fields; undefined otherwise. |
| `specDataSources` | root | A clause's data-sources mark (`block.checkout.dataSources`) when it names a declared array of `bytes32-hex` strings; undefined otherwise. |
| `readDataSources` | root | The process ids each clause of an agreement names through its data-sources mark: the processes whose data the clause grants access to. |
| `hashClauseData` | root | A clause's data fingerprint: `keccak256` of its canonical JSON, or the hash of its field tree when the entry carries `dataHashFormat: 2` (a private clause built by the SDK); a content-withheld clause carries it directly. |
| `withPrivateFieldTree` | root | A clause entry marked to be hashed as a field tree (`dataHashFormat: 2`, `blindingField`) when its spec's committed set is private and its blinding value is drawn; any other entry unchanged. |
| `clauseFieldTree` | root | A private set's field tree laid out: the present names in name-hash order, one leaf per name, the ordered tree's root, the hash of the name list, and the data hash over both. |
| `clauseFieldLeaf` | root | One field's leaf: its name, its canonical value and its own blinding value, under `FIELD_LEAF_DOMAIN`. |
| `clauseFieldBlinding` | root | One field's own blinding value, derived from the set's blinding value and the field's name under `FIELD_BLINDING_DOMAIN`. |
| `discloseClauseField` | root | One field of a private clause with its blinding value, the list of present names and the paths to the data hash and the `checkoutHash`; no other field's value. |
| `verifyClauseFieldDisclosure` | root | Does a disclosed field open, at its name's place, to this data hash? Given the spec, also: the name is a declared field and not the blinding field, and the value fits it. |
| `verifyClauseFieldInAgreement` | root | The same, through the clause leaf, to this `checkoutHash`. |
| `selectRaceWinner` | `/agent` | Cheapest verified countersigner wins; ties break by arrival order. |
| `sealToKey` | `/handoff` | Seal a payload to a recipient's public key with a fresh temporary key (secp256k1 ECDH, HKDF-SHA256 with the info `figaro:sealed-message:v1`, AES-256-GCM); the recipient's address and key, the thread id the message travels on, an optional reply key with its sender's signature, and the payload are sealed inside, padded to a power-of-two length of at least 1 KiB. |
| `SequencerClient` | `/agent` | HTTP client for a sequencer relay — submission (the batch path's entry point) and the relay's own status. |
| `socketSignerAccount` | `/signer` | A viem account backed by the policy-signer daemon's socket. |
| `signerHealth` | `/signer` | Ask a running policy-signer daemon which address it operates. |
| `strippingReviver` | root | A `JSON.parse` reviver that drops `__proto__`/`constructor`/`prototype` keys. |
| `tagAttestationUniverses` | root | The pure fold under `fetchAttestationRecords`: tag two address-filtered log streams and merge in block order. |
| `serializeProcessDesign` | root | The pinned process design's canonical JSON beside its `processDesignHash`. |
| `agreementClauses` | root | The clauses an agreement instantiates: its registered agreement's, with the agreement's own fills over them. |
| `composeAuthoredAgreement` | root | SEED-TIME only: a written agreement file (`agreements/*.json`, clause names, the designer's fills) → the document the seeding pins and its key. |
| `composeAuthoredProcessDesign` | root | SEED-TIME only: a written process design (`process-designs/*.json`, agreements naming their agreements) over the composed written agreements → the process design and each distinct agreement once. |
| `fillDeployTimeCurrency` | root | SEED-TIME only: the deployment's token filled into the denomination pin a written reference process design leaves unfilled (a clause that binds the whole process design (`scope: "process"`) of the denomination article, its designer-filled `address-hex` field), before anchoring. |
| `processDesignComposedClauseKeys` | root | Every clause key a hydrated process design composes, sorted — each must be live on the list of keys under the clause kind for the design to check out. |
| `processDesignHashOf` | root | The `processDesignHash` the list of keys' process design entries binds — the merkle root over the agreements and the process design terms. |
| `topologicalOrder` | root | Order ids so every node follows its parents; `throw` or degrade on a cycle. |
| `topologyContentRef` | root | The topology leaf's data hash: `keccak256(topologyLeafBytes(follows))`. |
| `topologyLeafBytes` | root | The topology leaf's committed bytes, canonical `{"follows":["0x<64 lowercase hex>",…]}`; refuses an edge that is not a 32-byte hash and an edge named twice. |
| `TOPOLOGY_LEAF_DOMAIN` | root | `keccak256("figaro-agreement-topology")`, the domain the topology leaf mixes in (`TOPOLOGY_LEAF_LABEL`); held by no contract and no proof program. |
| `TOPOLOGY_LEAF_LABEL` | root | The label the topology leaf's domain hashes, a bare string no spec serializes to. |
| `Topology` | root | The mutable shadow state an agent keeps, updated incrementally as events arrive. |
| `TRUTH_BOUNDARY_GLOSS` | `/derive` | The one-line meaning of each truth boundary — render-ready gloss text, one home. |
| `tryParseMemberProfileDocument` | root | Lenient profile parse — returns `null` instead of throwing, for discovery lists. |
| `SWAP_ROUTER_02_ABI` | `/uniswap-v3` | Uniswap SwapRouter02's `factory` and `exactOutputSingle`: the shape a funding leg's `swapData` is encoded against. |
| `UNISWAP_V3_FEE_TIERS` | `/uniswap-v3` | The Uniswap v3 fee tiers tried: 100, 500, 3000, 10000; each is confirmed on the factory (`feeAmountTickSpacing`) before use. |
| `unwrapWithSharedSecret` | `/handoff` | Decrypt what `wrapWithSharedSecret` produced. |
| `usageClaimsOfOperationStream` | root | Every usage claim a batch's operation stream (the `operations` of `BatchOperations`) carries, whole and in order, in the wire form `SequencerClient.submitUsageClaim` sends. Walks every other entry by its own length and throws on a malformed stream, as the guest's `decode_operation_stream` refuses it. |
| `validateCommitmentAgreement` | root | The non-throwing form of `assertAgreementSignable` — returns the findings instead. |
| `validateContent` | `/clauses` | Validate clause content against its spec; on a closed clause, unknown fields are rejected; a location code under `geohash`, `h3`, `s2` or `olc`, its resolved format static or named by a sibling, is refused past its disposition's grain cap. |
| `validateDraft` | `/agent` | The check a candidate runs before countersigning a race draft: structure, the bound process design (`readProfile`), and with `specs` the merkle-leaf gate (`counterSignDraft` and `quoteDraft` run it themselves and refuse without `specs`). |
| `verifyCommitmentSignature` | root | Does this signature over this commitment recover to this signer? Refuse early, off chain. |
| `verifyResolveProcessSignature` | root | Does this buyer's resolve signature over this process id and cumulative value recover to the buyer? From the chain, the value is the sum of the listed commitments' payments. The first of the resolve's two forms; the second is checked by the verifier against the buyer's code. |
| `hashResolveProcess` | root | The `ResolveProcess(processId, runningTotal)` digest under the verifier's domain — what a buyer's wallet code validates for a wallet-code resolve (ERC-1271), and what the verifier derives at resolution. |
| `verifyInclusionProof` | root | Does this leaf sit under this root? The off-chain mirror of the on-chain `MerkleProof.verify`. |
| `verifyRaceReply` | `/agent` | Buyer side: the reply's struct must EXACTLY equal the draft, and recover to the drafted candidate. |
| `walletRecord` | `/derive` | One wallet's public trading history; resolved-empty is the answer for a wallet with no history. |
| `warnProcessLogFillsTrap` | root | Warn when a spec pins design/checkout fills on a process-log clause — content that commits unchecked. |
| `withholdClauseContent` | root | Swap a clause's plaintext for its fingerprint — same leaf, same root, the content never travels. |
| `witnessContentCid` | `/derive` | The content address a `contentRef` fingerprint resolves to, multibase base16. |
| `witnessContentCidBase32` | `/derive` | The same CID in multibase base32 — what a Kubo node prints, for verbatim pin checks. |
| `wrapWithSharedSecret` | `/handoff` | Encrypt a string payload under the ECDH shared secret (12-byte IV ‖ AES-256-GCM, base64url). |
| `ZERO_BYTES32` | root | The zero bytes32 sentinel — `ZERO_PROCESS_ID` is its processId-named alias. |

### `@figaro-protocol/sdk` — Protocol Primitives

*Lost track of where a name below lives? → [Synopsis](#synopsis--which-entry-point-is-each-export-from).*

Event parsing, state reconstruction, EIP-712 commitments, bond calculations,
chain gas ceilings. Also home to the designer-rewards mirror
(`src/rpgf/formula.json`): a deterministic integer pipeline that reproduces,
off chain, what `UsageCounter` and `RpgfMinter` compute on chain for the 600M
reserve. Only process designs earn: each seller of a resolved process is ONE
count of the one process design its first order names. Usage is counted by a `recordUse` call
sent against a resolved order, after its resolve — so **there is nothing to
post, nothing to bond and nothing to dispute**. Trade resolved through
`FigaroBatchVerifier` never acquires `FigaroCore` status, so it reaches the
counter by a second route: `buildProcessUsageClaims` turns a batch-resolved
process's orders into the claims a relay has proved, and the counter counts each
use the batch carries into the same tally a direct call feeds. A use is a use
whichever way its process reached the chain: both routes emit
`ProcessAttributed` and `UsageRecorded`, so `fetchUsageRecords` reads one
stream and `computeUsageAccruals` folds it into one tally per
`(processDesignHash, period)`, as `tallyOf` holds it: the number of (process,
seller) pairs counted. The count is UNIFORM (no tag, category, weight, payment
or token term). A seller counts
only once its member stake, and a process design only once its registration,
has stood the counter's `seasoning()` (`usageDeferral` says which seller the gate
refuses today). What a period mints is `finalizeRpgfPeriods`: a period with
counted use releases `(reserve − released) / divisor` (`releaseRpgfPeriod`), a
thirty-second of what is left in the reference deploy (`RPGF_RELEASE_DIVISOR`),
and a period with none releases nothing; `fetchPeriodFinalizations` reads each
finalized period's allocation and the sum released through it. `computeRpgfAllocations` then splits a period's
allocation among the designers of record, and each allocation's
`processDesigns` is the list that designer's `RpgfMinter.claim` takes. The
mirror exists to display a distribution, predict a claim, and verify what the
chain holds; `formula.json` is the normative prose statement of the mechanism
and the source of every constant the mirror uses.

```ts
import {
  addressesFromDeploymentRecord,
  fetchCoreEvents,
  reconstruct,
  calculateBonds,
  calculateResolution,
  buildCommitment,
  buildDomain,
  readChainTimestamp,
  computeDeadline,
  fetchEndpointLogAgreement,
  Topology,
  maxOrdersResolvablePerProcess,
} from "@figaro-protocol/sdk";

// `addresses` everywhere below is a `FigaroAddresses` ({ core, token, … }).
// A PUBLISHED DEPLOYMENT RECORD uses different key names (`figaroCore`,
// `tokenAddress`, …) — do not spread it verbatim; map it once:
const addresses = addressesFromDeploymentRecord(deploymentRecord);
// The mapping reads the keys it knows and IGNORES every other one, silently
// and by design: a record carrying extras the SDK has never heard of (a local
// development record's own keys, a future deployment's additions) maps cleanly.
// Only a missing `figaroCore` throws. Keys that carry no SDK field at all —
// `chainId`, `florinToken`, `programVKey`, `deploymentBlock`, `releaseCommit` —
// you read off the deployment record yourself; `deploymentBlock` is the `fromBlock` every scan below wants.
// The record names only what the deploy deployed: no outside contract and no endpoint.
// The swap coordinator's Permit2 and router come from the coordinator itself
// (`readSwapCoordinatorContracts(client, addresses.witnessSwapAndCommitCoordinator)`),
// and the JSON-RPC endpoint is your own choice.
// WHICH TOKEN CAN YOU SPEND? On a devnet record the denomination balances sit in the
// MOCK tokens — `tokenAddress` (MOCK) and `permitTokenAddress` (MPMT), 100,000 of
// each pre-funded to the standard Anvil test keys. `florinToken` is not the
// denomination on such a record: its deployer mint is renounced and those wallets hold
// zero, so an order denominated in it reverts `ERC20InsufficientBalance` the moment
// FigaroCore pulls a bond. Read balances off the record's tokens, never assume one.

// Fetch the order and process events of both resolution paths from a block
// range: FigaroCore's (direct) and, when `addresses.batchVerifier` is set,
// FigaroBatchVerifier's (batched), which emits the Core's own events for every
// order a batch carries. Each address is read address-filtered and the streams
// are merged in chain order (block number, then log index). The return is a
// GROUPED object — { orderCommitted, orderResolved, processResolved }, each a
// typed array — NOT one flat log list. (Attestations are NOT in here: they live on
// the AttestationCoordinator, a separate contract — read those with
// EV_ATTESTATION + parseAttestationLogs; see @figaro-protocol/sdk/derive.)
// `fetchCoreEvents` (and `fetchDiscoveryEvents`, `fetchUsageRecords`) chunk
// `getLogs` internally in sub-ranges of
// `DEFAULT_LOG_CHUNK_SIZE` (9,500 blocks) so a wide range doesn't exceed a
// public RPC provider's block-range cap; pass a trailing `chunkSize` to tune
// it for a stricter (or more permissive) provider. A sub-range the node answers
// with pruned history (code 4444, publicnode's keyless Sepolia) is asked again,
// up to 24 times, and one answered with a rate limit (HTTP 429) up to 8 times
// after a doubling pause (`logReadRetry`); every other error propagates.
const events = await fetchCoreEvents(client, addresses, 0n);

// Cross-endpoint corroboration. A load-balanced public RPC is a POOL whose
// members can answer the SAME query differently — the same pinned block range
// has returned 2 vs 0 orders and 0 vs 16 clause registrations across runs —
// and a single-endpoint reader silently under-reports. With a second endpoint
// configured, make agreement a checked fact. Pin the range first: a moving
// "latest" resolves differently per endpoint and reports mere lag as
// divergence.
const toBlock = await client.getBlockNumber();
const report = await fetchEndpointLogAgreement(
  [
    { endpoint: "https://rpc-one.example", client },
    { endpoint: "https://rpc-two.example", client: secondClient },
  ],
  { address: addresses.core, fromBlock: BigInt(deploymentRecord.deploymentBlock ?? 0), toBlock },
);
// → per-endpoint counts with each endpoint's missing keys named, the
//   union/intersection delta (`disputedKeys`), and a verdict you render:
//   "agree" | "diverge" | "unchecked". Below two endpoints the verdict is
//   "unchecked" — corroboration needs a second witness, and its absence is
//   absence, never a warning. Fetched the sets yourself (any event shape)?
//   `checkEndpointLogAgreement(range, sets, keyOf)` is the same report with
//   no fetching inside.

// Reconstruct full process/order state from events
const topology = new Topology();
topology.applyEvents(events);

const process = topology.getProcess(processId);
const active = topology.getActiveProcesses();

// Calculate bond requirements
const bonds = calculateBonds(runningTotal, payment);
// → { sellerBond, buyerBond, totalLocked }

// And what those locked funds become once the buyer resolves. This is the
// arithmetic to assert your balance deltas against — read the balances out of
// band after the resolve, never off the screen that claims to have moved them.
const resolution = calculateResolution(payment, bonds.sellerBond, bonds.buyerBond);
// → { sellerPayout: payment + sellerBond,   // bond back, plus the payment
//     buyerPayout:  buyerBond − payment,    // bond back, minus the payment
//     netTransfer:  payment }               // exactly `payment` crosses, and nothing else
// At payment = runningTotal = 100: bonds 200/200, payouts 300/100, net 100.

// Per-process resolve ceiling on the active chain (a process grown past
// this can NEVER resolve — check before every commit; FigaroCore cannot)
const cap = await maxOrdersResolvablePerProcess(client);

// Build EIP-712 typed data for signing.
//
// THE FIELD ORDER BELOW IS CANONICAL, NOT STYLISTIC. There is exactly one
// authoritative ordering: `CommitmentTypes.COMMITMENT_TYPEHASH`
// (`src/core/kernel/CommitmentTypes.sol:32-34`), the type string FigaroCore hashes
// and recovers both signatures against. The SDK derives its own typehash from
// the same field list and exports it — `COMMITMENT_TYPEHASH` (a root
// `@figaro-protocol/sdk` export, `sdk/src/commitments.ts:86`) is keccak256 of that
// type string. Recompute it yourself and compare:
//   cast keccak "Commitment(bytes32 processId,address buyer,address seller,address token,uint256 payment,uint256 runningTotal,bytes32 checkoutHash,uint256 salt,uint256 commitDeadline)"
// Anything that transcribes the struct (the `cast` tuple below, a non-JS
// client, a Rust signer) must reproduce that order: permute two fields and the
// struct hash changes, so FigaroCore recovers a different address and rejects
// the bond.
const domain = buildDomain(chainId, coreAddress);
const { commitment, typedData } = buildCommitment(
  {
    processId: "0x0000000000000000000000000000000000000000000000000000000000000000",
    buyer,
    seller,
    token,
    payment,
    runningTotal: payment,
    checkoutHash,
    // chain time, never the host clock: a deadline past the block's timestamp
    // reverts DeadlineExpired at commit
    commitDeadline: computeDeadline(await readChainTimestamp(client)),
  },
  domain,
);
```

**Calling `FigaroCore` without the SDK.** A `cast`-only participant talks to
`FigaroCore` directly with two functions:

```
commit((bytes32 processId, address buyer, address seller, address token,
        uint256 payment, uint256 runningTotal, bytes32 checkoutHash,
        uint256 salt, uint256 commitDeadline) c, bytes buyerSig, bytes sellerSig)
resolveProcess(bytes32 processId, <that same tuple>[] commitments)   // buyer only
```

That tuple's field order is the same canonical one — `COMMITMENT_TYPEHASH` in
`src/core/kernel/CommitmentTypes.sol:32-34`. The sketch above and the
`buildCommitment` literal earlier are two transcriptions of that one source;
check either against the SDK's re-export
(`COMMITMENT_TYPEHASH === keccak256(toBytes(yourTypeString))`) before signing
anything you hand-rolled.

A ROOT commitment signs `processId = 0` (`FigaroCore` derives the real id and
returns it); a sub-order carries the root's derived `processId`. `buyerSig` /
`sellerSig` are EIP-712 signatures over the `Commitment` struct under domain
`{ name: "FigaroCore", version: "3", chainId, verifyingContract: <core> }`. The
SDK wrappers (`buildDomain` + `buildCommitment`) encode exactly these EIP-712
type/domain details — a raw caller must reproduce them byte-for-byte or the
`FigaroCore`'s on-chain recovery rejects the bond. Reach for the wrappers unless you
have a reason not to; this sketch is only enough to orient a raw caller.

**Token approvals before commit — the whole per-order bond, every time.** The
`FigaroCore` pulls the FULL per-order bonds on EVERY `commit`, root or sub-order, and
nets nothing against bonds it already holds from earlier orders in the process.

Two different things state that, and it is worth keeping them apart.
`FigaroCore` only *pulls exactly*: `src/core/kernel/FigaroCore.sol:200-201` is two
`_pullExact` transfer calls, `c.payment * 2` from `c.buyer` and
`c.runningTotal * 2` from `c.seller`, with no approval commentary
and no netting logic anywhere in the file — if the allowance falls short the
`transferFrom` reverts inside the token and `FigaroCore` never sees
the reason. WHAT TO APPROVE is therefore an off-chain calculation, and the
SDK's `calculateRootApproval` / `calculateSubOrderApproval` (`sdk/src/bonds.ts`)
are the authority for it. Approve the denomination ERC-20 for both legs before
each commit:

```ts
import { calculateRootApproval, calculateSubOrderApproval } from "@figaro-protocol/sdk";

// Root order:
const { buyerApproval, sellerApproval } = calculateRootApproval(payment);
// → buyerApproval = 2 × payment,  sellerApproval = 2 × payment

// Sub-order (extends an existing process):
const approvals = calculateSubOrderApproval(payment, newRunningTotal);
// → buyerApproval  = 2 × payment
//   sellerApproval = 2 × newRunningTotal  — the WHOLE cumulative bond for
//   this order, NOT the increment over the previous order's bond.
```

**Worked: one root plus a two-link chain.** Whole denomination units (scale
by your token's `decimals`). Each row is one `commit`; the seller column is
THAT order's seller, bonding twice the cumulative value at their own link.

| Order | `payment` | `runningTotal` | Buyer approves | Seller approves | The common mistake |
|---|---|---|---|---|---|
| 1 — root | 100 | 100 | **200** | **200** | — (root: the two legs coincide, which is why the trap only bites later) |
| 2 — sub-order | 40 | 140 | **80** | **280** | approving **80** — 2 × the 40 increment — instead of 2 × 140 |
| 3 — sub-order | 25 | 165 | **50** | **330** | approving **50** — 2 × the 25 increment — instead of 2 × 165 |

Read the rows as `calculateRootApproval(100n)` and
`calculateSubOrderApproval(40n, 140n)` / `calculateSubOrderApproval(25n, 165n)`
— they are that output. Two things the table makes visible that the prose
doesn't: the BUYER is charged again on every order (200 + 80 + 50 = 330 pulled
across the three commits, not 330 total value bonded once), and the seller's
number GROWS with the chain even though their own link only added 40 or 25.
Every one of those 330 + 810 units stays locked in `FigaroCore` until the buyer
calls `resolveProcess`; nothing is released order by order.

Approving the *increment* instead of the full `2 × newRunningTotal` is the
reverting mistake: `commit` reverts inside the token with
`ERC20InsufficientAllowance`, and the bonds already pulled for the earlier
orders stay locked in `FigaroCore` until the buyer resolves the process.

Catch the mistake before it reverts on-chain: pass the approval you're about
to submit and the calculator's own output to `assertApprovalCoversBond` —
it throws with the specific "never approve only the increment" message
instead of leaving you to decode `ERC20InsufficientAllowance`.

```ts
import { assertApprovalCoversBond } from "@figaro-protocol/sdk";

const required = calculateSubOrderApproval(payment, newRunningTotal);
assertApprovalCoversBond({ buyerApproval, sellerApproval }, required); // throws if either falls short
```

## Bonding in a token you do not hold — a DIRECT-path composition

A party who does not hold the process's denomination can still bond in one
transaction, through `WitnessSwapAndCommitCoordinator.swapAndCommit`: it pulls
their input token via a Permit2 WITNESS signature, swaps it at the coordinator's
immutable venue, forwards the proceeds to the party's own address, then calls
`FigaroCore.commit`. `FigaroCore` still pulls the bond from the named party, so the
commitment stays bilaterally signed and the coordinator never becomes a
counterparty. The SDK ships the off-chain half — the typed data whose hash IS the
digest Permit2 verifies:

```ts
import { buildSwapWitnessTypedData, DISABLED_SWAP_FUNDING_LEG, readSwapCoordinatorContracts,
         WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI } from "@figaro-protocol/sdk";
import { quoteExactOutputFromPools, SWAP_ROUTER_02_ABI } from "@figaro-protocol/sdk/uniswap-v3";
import { encodeFunctionData } from "viem";

// The coordinator states the Permit2 it pulls through and the router it
// swaps at; the deployment record names neither.
const coordinator = addresses.witnessSwapAndCommitCoordinator!;
const { permit2, router } = await readSwapCoordinatorContracts(publicClient, coordinator);

// `swapData` IS THE VENUE'S OWN CALLDATA, forwarded verbatim after the
// coordinator approves the router for your input token — so the venue must PULL
// by ERC-20 allowance. The immutable venue is Uniswap's SwapRouter02 (the deploy
// probes factory() + WETH9() before wiring one), and its exactOutputSingle
// pulls exactly that way: deliver an EXACT output — the bond — for at most
// `amountInMaximum` of input. Build the bytes with this package's
// SWAP_ROUTER_02_ABI (`/uniswap-v3`), which carries that shape:
//
//   recipient       — the COORDINATOR: it measures the output-balance delta,
//                     then forwards everything to the party, so FigaroCore's
//                     pull finds the bond and any residual stays the party's.
//   amountOut       — the leg's bond, mirroring FigaroCore pull exactly:
//                     2 × payment (buyer leg) or
//                     2 × runningTotal (seller leg).
//   amountInMaximum — maxInput, the SAME cap the witness signs below.
//
// The amount in and the tier come from the pools themselves: the router names
// its factory, the factory each tier's pool, and the pool its price, liquidity
// and ticks, all read at one block. `null` means no swap is offered.
const priced = await quoteExactOutputFromPools(publicClient, {
  router, tokenIn: inputToken, tokenOut: resolutionCurrency,
  amountOut: bondAmount, readCap: 256,
});
if (!priced) throw new Error("no pool prices this swap now");
const maxInput = priced.amountIn + (priced.amountIn + 99n) / 100n; // the margin you sign: 1% here
const swapData = encodeFunctionData({
  abi: SWAP_ROUTER_02_ABI,
  functionName: "exactOutputSingle",
  args: [{
    tokenIn: inputToken,
    tokenOut: resolutionCurrency,
    fee: priced.fee,           // the cheapest tier for the bond amount
    recipient: coordinator,
    amountOut: bondAmount,
    amountInMaximum: maxInput,
    sqrtPriceLimitX96: 0n,
  }],
});

// The witness binds { router, inputToken, maxInput, keccak256(swapData),
// commitmentHash, role } into the digest, so a relayer cannot substitute the
// swap route and skim the slippage, and no one can spend the leg on another
// commitment naming you or in the other party's place. `commitment` is the
// one this leg funds (its EIP-712 struct hash is bound); `role` is "buyer" or
// "seller". `coordinator` is Permit2's spender (it performs the pull).
const typedData = buildSwapWitnessTypedData({
  chainId, permit2, coordinator, router, inputToken,
  maxInput, nonce, deadline, swapData, commitment, role: "buyer",
});
const permitSignature = await walletClient.signTypedData({ account, ...typedData });

// swapAndCommit(c, buyerSig, sellerSig, buyerFunding, sellerFunding) — one leg
// per party; pass DISABLED_SWAP_FUNDING_LEG for a party that self-funds.
// Per-party prerequisites: approve(FigaroCore) for the denomination (as
// always) plus an approve(Permit2) for the input token, for the signed maximum
// of each swap.
```

**There is no batch-path equivalent, and none can exist in-batch.** A sequencer
accepts a `Commit` operation that is the commitment plus both signatures and
nothing else — no funding leg in the wire format, none in the proof — and
`FigaroBatchVerifier.settleBatch` pulls each party's NET deposit with
`transferFrom` when the batch lands. So on the batch path: **swap in your own
wallet first**, then sign the commitment in the process currency, hold that
balance, and approve `FigaroBatchVerifier` (not `FigaroCore`) until the batch resolves. post-resolution composition is identical on both paths — both deliver
ERC-20 to the party's own address, so wallet-side routing of what you received is
path-blind.

## Routing what you received — a post-resolution composition

`FigaroCore` has already paid out, so this is a wallet spending its own balance:
one resolved receipt, many earmarked recipients, one atomic transaction — fiscal
remittance, a savings address, a co-worker's share, an obligation. The network
already supplies the contract, so the protocol owns none of it: **Disperse**
(`0xD152f549545093347A162Dce210e7293f1452150`), verified, live since
2018 at the same address across 16 chains. It reads no `FigaroCore` state, no
bond and no registry; it is composition, not protocol. So the SDK carries
neither its address nor its interface: a deployment record names no outside
contract, and the SDK exports no interface for one — you declare the three
functions yourself. The splitting contract is the wallet's own choice: Disperse
is one, and any contract with the same surface serves. Check `getCode` is
non-empty at the address you chose, on the chain you are actually on.

```ts
import { ERC20_ABI } from "@figaro-protocol/sdk";
import { parseAbi, parseEther } from "viem";

// The canonical Disperse surface — three functions, no admin, no fee.
const DISPERSE_ABI = parseAbi([
  "function disperseToken(address token, address[] recipients, uint256[] values)",
  "function disperseTokenSimple(address token, address[] recipients, uint256[] values)",
  "function disperseEther(address[] recipients, uint256[] values) payable",
]);

const legs = [                                   // shares of the resolved receipt,
  { recipient: taxAddress,     amount: parseEther("21") },   // in the order's OWN
  { recipient: savingsAddress, amount: parseEther("30") },   // token units
  { recipient: partnerAddress, amount: parseEther("49") },
];
const total = legs.reduce((sum, leg) => sum + leg.amount, 0n);
// The splitting contract you chose; here the public Disperse deployment.
const splitter = "0xD152f549545093347A162Dce210e7293f1452150";

// `disperseToken` PULLS the aggregate with transferFrom, then pays each leg —
// so it needs an allowance for the TOTAL, and the approval target is the
// splitting contract, never FigaroCore. (`disperseTokenSimple` pulls per leg instead:
// same allowance, one transferFrom per recipient — cheaper for two legs,
// dearer for ten. `disperseEther` is the native-token form and refunds any
// remainder to the caller.)
const allowance = await publicClient.readContract({
  address: token, abi: ERC20_ABI, functionName: "allowance",
  args: [account.address, splitter],
});
if (allowance < total) {
  await publicClient.waitForTransactionReceipt({
    hash: await walletClient.writeContract({
      address: token, abi: ERC20_ABI, functionName: "approve", args: [splitter, total],
    }),
  });
}

// Simulate first: EVERY batch is atomic, so one over-balance leg reverts the
// whole call — better before the wallet prompt than after it.
const args = [token, legs.map((l) => l.recipient), legs.map((l) => l.amount)] as const;
await publicClient.simulateContract({
  address: splitter, abi: DISPERSE_ABI, functionName: "disperseToken", args, account,
});
const hash = await walletClient.writeContract({
  address: splitter, abi: DISPERSE_ABI, functionName: "disperseToken", args,
});
```

Measured on a local chain against the mirrored devnet interface: three token
legs land in one transaction, each recipient's balance equal to
its leg, and an over-balance batch reverts in simulation with nothing partially
routed. **The trail is the point.** Which address received which share of which
receipt is a chain fact anyone the wallet chooses can be shown — a
self-sovereign fiscal trail produced as a byproduct of being paid, not a report
assembled afterwards. Nothing here is protocol-aware: do it whenever you like,
in any token you hold, for receipts from either path.

## Verifying what you are about to sign

**Resolution is UI-independent; presentation at the signing moment is not.** The
`FigaroCore` verifies both EIP-712 signatures itself over a struct whose
`checkoutHash` is the merkle ROOT of the agreement's clauses and its
provenance leaf — so what was
agreed is fixed by arithmetic once committed, and no origin can restate it. But
the wallet prompt shows 32 bytes, and the readable document sits beside it on
some page: a compromised origin can display document `D` while the struct binds
`hash(D′)`. Nothing in the signing flow catches that. Recompute the root
yourself, off-origin, before signing:

```ts
import { computeCheckoutHash, computeClauseLeaf,
         hashClauseData, verifyCommitmentSignature } from "@figaro-protocol/sdk";

// `shown` — the agreement JSON you were displayed.
// `typedData` — the EIP-712 payload the WALLET displayed (domain + message).
for (const signedClause of shown.clauses) {
  console.log(signedClause.clause, hashClauseData(signedClause),   // what this hash covers
                              computeClauseLeaf(signedClause));
}
// The process design the agreement names, when it names one — its own leaf, not a clause.
if (shown.provenance) console.log("provenance", shown.provenance);
if (computeCheckoutHash(shown).toLowerCase() !==
    typedData.message.checkoutHash.toLowerCase()) {
  throw new Error("MISMATCH — the page showed one document and asked the " +
                  "wallet to bind another. Do not sign.");
}

// After the fact: did an address really sign this struct? (uint256 fields
// arrive from a wallet as strings — pass bigints.)
await verifyCommitmentSignature(commitment, sig, commitment.buyer,
                                { chainId, core });
```

`scripts/verify-signed-agreement.mjs` in the repo is a ready-made runner for the
above (agreement file + typed-data file, optional `--buyer-sig`/`--seller-sig`,
exit 0 only if every check passed). Struct-level legibility inside the wallet is
a `FigaroCore` question and is deliberately out of scope: `Commitment` binds the
agreement by root, and that root-binding is exactly what
makes this off-origin check possible.

## Checking a credential presentation before you sign

A clause may ask one party of an order to show a credential it holds, without
handing the credential over. It carries the request in a committed field of
format `presentation-request-v1` and the presentation in a private
stage field of format `presentation-v1`; both formats are published
beside the clause format (`sdk/src/clauses/presentation-request.schema.json`,
`sdk/src/clauses/presentation.schema.json`). A reader finds the two fields by
their declared format (`presentationFieldsOf`), never by a name.

The holder makes the presentation once the commitment is final, bound to the
order's `orderHash` (`presentationChallenge`), so a presentation made for one
order does not verify for another. The counterparty's tool checks it with the
verifier it registered for the request's `standard`. The SDK registers none
and bundles no list of standards or issuers: a standard with no verifier gives
`unchecked`, never a pass. No contract reads any of it, and the check gates
nothing: what an outcome means for signing is the party's own rule.

```ts
import {
  registerPresentationVerifier, verifySdJwtVcPresentation, sdJwtVcVerifier, SD_JWT_VC_STANDARD,
  makePresentationAttachments, checkAgreementPresentations,
} from "@figaro-protocol/sdk";

// Your tool's verifiers, by the standard string the requests name. This one
// reads the issuer's keys from its JWT VC Issuer Metadata through the
// `fetchJson` you pass to the check; `sdJwtVcVerifier({ issuerKeys })` takes
// them from a resolver of your own instead, and
// `sdJwtVcVerifier({ x509TrustAnchors })` validates an `x5c` chain up to the
// DER certificates you trust.
registerPresentationVerifier(SD_JWT_VC_STANDARD, verifySdJwtVcPresentation);

// The holder, once the struct is final: its own credential wallet makes each
// presentation for the challenge and audience it is handed.
const presentations = await makePresentationAttachments({
  commitment, agreement, specs, chainId, contract: core, role: "buyer",
  present: async ({ request, challenge, audience }) => myWallet.present(request, challenge, audience),
});

// The counterparty, before it signs.
const shown = await checkAgreementPresentations({
  commitment, agreement, specs, chainId, contract: core, attachments: presentations,
  fetchJson, fetchText, now: Number(chainNow), holder: "buyer",
});
// shown[i].outcome.kind: "verifies-against-request" | "does-not-verify" | "unchecked"
```

An outcome of kind `verifies-against-request` shows that the presentation
verifies under the stated standard, against the stated request, for this
order's challenge and audience, with an issuer the request accepts. It does
not show that the credential's subject holds the wallet's key, that the issuer
checked the facts it signed, the status after the status time it reports
(`statusAt`), or the revocation of a certificate.

`verifySdJwtVcPresentation` checks SD-JWT VC as RFC 9901 (SD-JWT) and
draft-ietf-oauth-sd-jwt-vc-28 (SD-JWT VC, an Internet-Draft) state it, with
the request's `query` read as a DCQL credential query of format `dc+sd-jwt`
(OpenID for Verifiable Presentations 1.0, § 6). Its rules, each in
`sdk/src/sdJwtVc.ts`:

- The issuer's key is the reader's, never the holder's: the presentation's
  `issuerMaterial` is not read. The key comes from the issuer's JWT VC Issuer
  Metadata, at `/.well-known/jwt-vc-issuer` under the https `iss`, through
  your `fetchJson`, or from the resolver you pass to `sdJwtVcVerifier`. A key
  the tool cannot obtain gives `unchecked`; keys obtained, none of which
  verifies the issuer JWT, give `does-not-verify`.
- With `x509TrustAnchors`, your policy is the Inline X.509 Certificates
  mechanism (SD-JWT VC § 2.5) for every presentation, never one the
  presentation picks (§ 7.3). The issuer JWT must carry `x5c` and verify
  under the end-entity certificate's key, and the chain must validate at
  `now` up to one of your anchors: each signature, each validity period,
  `cA` and `pathLenConstraint` on each certificate that signs another, and
  issuer names equal octet for octet. The SDK bundles no anchor. No anchor
  passed, no `now`, a chain that reaches no anchor, or an algorithm other
  than ECDSA (P-256, P-384, P-521) or Ed25519 gives `unchecked`; a bad
  signature or a certificate outside its validity gives `does-not-verify`.
  The outcome names the issuer by `iss` only when a subjectAltName of the
  end-entity certificate binds it (a URI equal to `iss`, or a DNS name equal
  to the host of an `iss` of the form `https://<host>`); otherwise it is
  `unchecked`. Not checked: revocation of certificates, name constraints,
  policies, key usage, and any other extension (`sdk/src/x509.ts`). Without
  `x509TrustAnchors`, an `x5c` header is not read.
- A credential with a `status` claim is checked against its Status List
  Token (draft-ietf-oauth-status-list-21, § 8.3), which the verifier reads
  as text through the `fetchText` you pass to the check. The token must be a
  JWT of `typ` `statuslist+jwt`, signed under the issuer's key obtained as
  above, with `sub` equal to the credential's `uri`, an `iat`, and `exp`
  against `now`. The entry at `idx` must be 0 (VALID); any other value, or an
  `idx` beyond the list, gives `does-not-verify`. No `fetchText`, a token
  that cannot be read or fails one of those checks, a CWT token, or another
  status mechanism gives `unchecked`. The token's `iat` is the `statusAt` a
  request's `maxStatusAge` is held against.
- A Key Binding JWT is required. Its `nonce` must equal the order's
  challenge and its `aud` the audience `eip155:<chainId>:<contract>`, both
  exactly, and its `sd_hash` must be the SHA-256 of the presentation up to and
  including the last `~`.
- The issuer JWT's `typ` is `dc+sd-jwt`; the `vc+sd-jwt` of earlier drafts
  gives `unchecked`. `none` and the HS algorithms never verify; ES256 and
  EdDSA (Ed25519) are checked, and any other algorithm gives `unchecked`.
- Each disclosure is referenced exactly once, no digest appears twice, and
  no disclosure carries `iss`, `nbf`, `exp`, `cnf`, `vct`, `vct#integrity`,
  `aka_vcts` or `status`. `exp` and `nbf` are checked against `now`.
- The query: `meta.vct_values` must hold the credential's `vct` or one of its
  `aka_vcts`; each `claims` entry's claims path pointer must reach a disclosed
  value, of the same type and value as one of its `values` when it gives
  them; `claim_sets` is honored. A query of another `format`, with
  `trusted_authorities`, or of more than one credential gives `unchecked`.

It is selective disclosure, not zero knowledge: the counterparty sees the
issuer's whole signed token, so presentations of one credential can be
linked.

On the agent loops, `makeSellerOfferHandler` takes `presentations` (a
`fetchJson`, and `present` for the requests the seller holds) and hands the
outcomes to `accept(offer, presented)`; `originateProcess` takes
`presentations` with its own `accept(presented)`: when that rule says no, the
buyer neither approves its bond nor commits. The presentations travel in
`CommitmentPayload.presentations`, sealed with the rest of the offer. To attest
a presentation while the process is open, prepare its stage content with
`prepareAttestationContent`, which draws the blinding value fresh.

## Recovering an in-flight process

A half-committed process — the root landed but a sub-order's counter-signature
never arrived, or a client crashed mid-checkout — is recoverable from chain
state alone, because `OrderCommitted` carries the FULL commitment payload
(`processId, buyer, seller, token, payment, runningTotal, checkoutHash,
salt, commitDeadline` — everything except the two signatures).

1. `const events = await fetchCoreEvents(client, addresses, fromBlock)` and read
   `events.orderCommitted` for the process (or `reconstruct(events)`, a
   `Map<Hex, Process>` keyed by process id, for the live state).
2. Re-derive the `Commitment` struct from an event's fields — the payload IS the
   struct. The `Process` that `reconstruct` returns carries the process's
   `runningTotal` and its `orders`, so a resuming sub-order signs the correct
   `runningTotal` (previous cumulative + this order's payment).
3. Continue: re-request the missing counter-signature for that struct and
   re-broadcast the `commit`, or — as the buyer — `resolveProcess` the orders
   that DID commit. Nothing the chain can't re-derive is stranded; the bonds the
   `FigaroCore` already pulled stay against their orders until the buyer resolves.

### `@figaro-protocol/sdk/agent` — Agent Coordination

*Lost track of where a name below lives? → [Synopsis](#synopsis--which-entry-point-is-each-export-from).*

Context sync, network discovery, action proposer, human-in-the-loop queue,
autonomous execution, did:web identity, and the coordination transports that
carry an offer between two agents — `InProcessChannel`, `HttpChannel`,
`A2aChannel` (the Agent2Agent wire), and `BitchatChannel` (Bitchat's packet
format over a mesh), all one interface.

```ts
import { FigaroContext, proposeActions, proposeInitiations, ActionQueue } from "@figaro-protocol/sdk/agent";
import { commit, executeAction } from "@figaro-protocol/sdk/agent";

// Sync on-chain state into a live context — the agent's own processes AND the
// live-staked network catalog (clauses, members, process designs).
const ctx = new FigaroContext(client, addresses);
await ctx.sync();

// Discover what exists (cold start): getAssemblies() / getMembers() / getClauses()
const assemblies = ctx.getAssemblies();

// FigaroContext wraps the low-level discovery primitives, which are ROOT
// `@figaro-protocol/sdk` exports — NOT `@figaro-protocol/sdk/agent`. Use them directly for a
// one-shot catalog read without a context:
import { fetchDiscoveryEvents, reconstructDiscovery } from "@figaro-protocol/sdk";
const discovery = reconstructDiscovery(await fetchDiscoveryEvents(client, addresses, 0n));

// Propose actions on a process the agent is in, and originations from discovery
const actions = proposeActions(ctx.getProcess(processId)!, myAddress);
const initiations = proposeInitiations(assemblies, myAddress);

// Human-in-the-loop: queue actions for approval with optional review context
type ApprovalContext = {
  bindingId?: string;
  party?: string;          // "buyer" | "seller"
  runtimeSummary?: string; // free-form context for the approver
};

const queue = new ActionQueue<ApprovalContext>();
queue.enqueueAll(actions.map((action) => ({
  action,
  approvalContext: {
    bindingId: "binding:my-seller:local-anvil",
    party: "seller",
    runtimeSummary: "Seller of record · process 0x9c2b…",
  },
})));
// ... user reviews and approves ...
const approved = queue.approve(1);
console.log(approved.approvalContext?.runtimeSummary);

// Autonomous: submit transactions directly after collecting both EIP-712 signatures
const result = await commit(walletClient, publicClient, coreAddress, commitment, buyerSig, sellerSig);
// Or dispatch from a proposed action. resolve-process is self-contained; commit/
// attest/initiate take signed `inputs` — the SDK never fabricates a signature.
// FigaroCore and the attestation coordinator do not know a process on the batch
// path (`action.path === "batch"`): its resolve and attestations go to the relay
// client passed last, signed under the verifier's domain (addresses.batchVerifier).
// With no relay, nothing is sent and the result says why.
const result = await executeAction(walletClient, publicClient, addresses, approvedAction, inputs, { relay });
if (result.sent === "nothing") console.log(result.detail); // the batch path, no relay configured

// Attest one clause end-to-end from a hydrated Agreement. Pick the clause from
// the agreement's OWN clauses — never a bundled list.
import { buildSignedClauseInclusionProof, hashClauseData } from "@figaro-protocol/sdk";
import { attestAsSeller } from "@figaro-protocol/sdk/agent";
import { parseClauseSpec, encodeContentFromSpec } from "@figaro-protocol/sdk/clauses";
import { keccak256 } from "viem";

const signedClause = agreement.clauses[0]; // { clause: <the clause key, 0x…32 bytes>, data }

// 1. Inclusion proof — by its clause key.
const { proof } = buildSignedClauseInclusionProof(agreement, signedClause.clause);
// 2. Clause FINGERPRINT — keccak256 of the committed canonical bytes. The
//    coordinator takes only the hash, never the preimage, so a `private`-
//    disposition clause's plaintext never touches public calldata.
const clauseDataHash = hashClauseData(signedClause);
// 3. Content FINGERPRINT — hash the ABI-encoded content (which lives OFF-chain).
//    Omit content to RE-ASSERT the committed clause: contentRef = clauseDataHash.
const parsed = parseClauseSpec(specJson);
if (!parsed.ok) throw new Error(parsed.errors[0].message);
const content = encodeContentFromSpec(parsed.spec, signedClause.data);
const contentRef = keccak256(content);
//    A runtime witness goes through `prepareAttestationContent(spec, values,
//    { stage, committed })` (`/agent`), which validates, draws a private set's
//    blinding value (refusing a zero one, and the committed set's own when
//    `committed` carries the clause's committed data) and returns
//    `{ content, contentRef, values }`: the caller keeps
//    `content` and `values` before it sends the attestation, because a private
//    set's content is never published and that copy is the only one.
// 4. Attest. The coordinator's `clauseId` argument is that clause's key.
// `stage` vocabulary: 0 = the clause's COMMITTED content (encode with no
// stage option); N ≥ 1 = a runtime witness whose field shape is the spec's
// own `stages[N]` declaration (encode with `{ stage: N }`); a process-log
// ladder attests its enum's index as the stage. A ladder that declares no
// stage sets encodes with `{ stage }` to the same bytes as with none; one that
// declares `stages[k]` encodes ordinal k over that set (content at stage N is
// encoded over `stages[N]` where declared, else over `fields`). The vocabulary is the
// clause spec's data — the SDK and the chain assign it no meaning.
const clauseId = signedClause.clause;
// `targetCommitment` is the SIGNED commitment struct of the seller's own order
// (a root order carries processId = 0), NOT the reconstruction-derived form.
await attestAsSeller(
  walletClient, addresses.attestationCoordinator!,
  targetCommitment, clauseId, /* stage */ 0, clauseDataHash, proof, contentRef,
);
// The coordinator has TWO attest entry points, both taking the attested
// order's commitment and merkle-binding identically to the signed agreement —
// they differ only in which party of that order the caller must be:
//   • attestAsSeller     — the order's seller (msg.sender == c.seller): a
//                          seller attests about a clause of its own order.
//   • attestAsBuyer      — the root buyer (the commit invariant makes
//                          msg.sender == c.buyer the check).
// A party attests for itself. The SDK wraps both (attestAsSeller / attestAsBuyer,
// from @figaro-protocol/sdk/agent).

// The provenance leaf is the agreement format's, not a clause: it has no spec,
// and its bytes are reproduced from the two keys it names (the registered
// agreement and the process design). While the process is open the buyer attests it,
// and that attestation is what links the order to its agreement and process design
// in the public data:
import { provenanceLeafAttestation } from "@figaro-protocol/sdk";
import { attestAsBuyer } from "@figaro-protocol/sdk/agent";
const p = provenanceLeafAttestation(agreement); // throws if the agreement names no process design
await attestAsBuyer(
  walletClient, addresses.attestationCoordinator!,
  targetCommitment, p.clauseId, p.stage, p.clauseDataHash, p.proof, p.contentRef,
);

// Autonomous origination — the two-party handshake over a coordination channel:
// buyer instantiates a discovered process design + signs; seller validates + counter-signs.
import { originateProcess, makeSellerOfferHandler, InProcessChannel } from "@figaro-protocol/sdk/agent";
// REFUSE-ALL FLOOR, BOTH HALVES: with no `accept` business rule OR no economic
// `policy` the handler declines EVERY offer. Autonomy is opt-in — these are
// where you bound currency/magnitude before the seller bonds against them.
// (A `() => true` accept-all is possible but unsafe.)
channel.register(sellerAddr, makeSellerOfferHandler(sellerWallet, publicClient, addresses, {
    accept: (offer) => offer.commitment.token === myAcceptedToken
        && offer.commitment.runningTotal <= myMaxBond,
    policy: { requireRootShape: true, currencyAllowlist: [myAcceptedToken], maxValue: myMaxBond },
    specs, // the merkle-leaf sign gate, required — a spec violation, a pin
           // contradiction or a missing required term REFUSES before counter-signing; omit it
           // and every offer is REFUSED
    readDesign, // (provenance) => the hydrated process design the offer names, read
           // by its process design hash and verified (`anchorProcessDesign` +
           // `hydrateProcessDesign`), or null. An offer whose design is not read,
           // which drops a clause of that design, or whose designer values
           // differ, is REFUSED
    readProfile, // (member) => the seller's OWN profile, read when the offer
           // arrives: MembersRegistry's latest metadataURI for the member (a
           // `FigaroContext` sync, then its members) → the pinned document →
           // `tryParseMemberProfileDocument`; null when unreadable. An offer
           // under a process design the profile does not bind, an offer with no
           // provenance leaf, and every offer when this reader is omitted or
           // returns null are REFUSED (`checkSellerBindsProcess`)
}));
const tx = await originateProcess(buyerWallet, publicClient, addresses, {
    channel, assembly, buyer, seller, currency, payment, chainId, core, overrides,
    deadline, // CHAIN time: computeDeadline(await readChainTimestamp(publicClient))
    specs,    // same gate before the buyer signs; required
});

// TRANSPORTS — `CoordinationChannel` is ONE method (`sendOffer`), and the SDK
// ships four implementations of it: `InProcessChannel` (both agents in one
// process — tests), `HttpChannel` (a bare POST to the endpoint the seller
// publishes), `A2aChannel` (the Agent2Agent wire), and `BitchatChannel`
// (Bitchat's packet format over a mesh, below the A2A example). Only the channel
// changes: the handshake, the anti-tamper gate, and the refuse-all floor are
// the same object underneath, and the SDK never fabricates the counterparty
// signature on any of them.
//
// SEALED ON EVERY NETWORK CHANNEL. The offer holds the whole agreement, so the
// three network channels hand their carrier the offer sealed to the seller's
// published sealing key (`handoffSealingKey` in its member profile), and the
// answer sealed back (`prepareOffer` / `answerOffer`). Each side takes a key
// only when the member's wallet signed it for this chain, so a reader that is
// served a wrong profile cannot have an offer sealed to a stranger's key.
// The SDK finds no profile:
// you hand each side a `MemberProfileReader`, the same `readProfile` the seller
// handlers take — MembersRegistry's latest metadataURI for the member, the
// document fetched and checked against its content address (only an
// `ipfs://` profile carries one). It returns null only when the member
// publishes no profile, and THROWS when the read fails: a failed read is
// never "no key" (the manual's data page, https://figaroprotocol.com/docs/protocol/data/#sealed-content-the-sdks-convention).
const sealing = {
    readProfile,                         // reads the SELLER's profile for its key
    deployment: { chainId, contract: core },
    // A plain wallet client signs a reply key for this offer; the answer is
    // sealed to it. An agent behind the policy signer cannot (its gate refuses
    // `HandoffMessage` typed data): omit signReplyKey, publish a sealing key in
    // your own profile, and pass its private half here — the answer is sealed
    // to it instead.
    signReplyKey: (typedData) => buyerWallet.signTypedData({ account: buyerWallet.account, ...typedData }),
    openingKeyHex: myProfileSealingPrivateKeyHex, // optional with signReplyKey
};
const sealedHttp = new HttpChannel({ resolveEndpoint, sealing });
// A seller that publishes no key: sendOffer THROWS NoSealingKeyError and
// nothing is sent; it must publish its key first. A key the seller's wallet
// did not sign throws UnboundSealingKeyError, a NoSealingKeyError. With no `sealing` (no
// reader), nothing is sent at all. No option sends an offer unsealed.
// SELLER: open with your own sealing key, answer through the buyer's.
const sellerSealing = { address: sellerAddress, sealingPrivateKeyHex: mySealingPrivateKeyHex, deployment: { chainId, contract: core } };
const respondHttp = makeHttpOfferResponder(sellerHandler, {
    sealing: sellerSealing,
    readProfile,                         // reads the BUYER's profile, for its key
    // A buyer with no signed reply key and no published key gets 412 and your
    // handler never runs (`out.answer.outcome === "no-answer-key"`); no option
    // answers unsealed.
});
const out = await respondHttp(rawRequestBody); // { status, body, answer }

// A2A — reach for it when the counterparty already speaks Agent2Agent (use
// HttpChannel when it just exposes an offer URL). The sealed offer rides as
// the `data` part of an A2A message, and the JSON-RPC `message/send`
// request/response IS the handshake's request/response — so a third-party A2A
// agent interoperates WITHOUT importing this SDK: it opens the data part with
// its sealing key (the format is on the manual's data page,
// https://figaroprotocol.com/docs/protocol/data/#sealed-content-the-sdks-convention), counter-signs, and replies in kind.
import { A2aChannel, makeA2aOfferResponder, didWebEndpointResolver } from "@figaro-protocol/sdk/agent";
// BUYER: resolve the seller's A2A endpoint — a did:web service entry of type
// "A2AEndpoint", a static map, or a read of the seller's published profile
// (`projectAgentServices(profileJson).services.a2a`, below) — then originate
// over it exactly as above.
const a2a = new A2aChannel({
    resolveEndpoint: didWebEndpointResolver(sellerToDid, { serviceType: "A2AEndpoint", chainId }),
    sealing,                             // as above
});
const a2aTx = await originateProcess(buyerWallet, publicClient, addresses,
    { channel: a2a, assembly, buyer, seller, currency, payment, chainId, core, overrides,
      deadline, specs });   // the same chain-time deadline and the same required sign gate
// SELLER: the SDK ships no server. `makeA2aOfferResponder` is a pure
// request→response function any server drives (node:http, express, a
// serverless function), wrapping the SAME `makeSellerOfferHandler` — so the
// refuse-all floor is unchanged: no `accept` OR no `policy` declines everything.
const respond = makeA2aOfferResponder(
    makeSellerOfferHandler(sellerWallet, publicClient, addresses, { accept, policy, specs, readDesign, readProfile }), // the two floors + the sign gate + the bound process design
    { sealing: sellerSealing, readProfile }, // the same responder options as makeHttpOfferResponder
);
const { status, body, answer } = await respond(rawRequestBody); // status is always 200 — JSON-RPC carries the outcome
// The handshake outcomes on the wire, mirroring HttpChannel's 200/204/4xx:
//   • result message WITH a data part  → counter-signed (sendOffer opens and returns it);
//   • result message with NO data part → policy DECLINE (sendOffer returns null);
//   • JSON-RPC error → sendOffer THROWS — `-32002` when the seller's anti-tamper
//     gate rejected the offer, the sealed offer was not opened, or no key to seal
//     the answer to; `-32602`/`-32700` for a malformed or oversize request. A
//     rejection is never a silent decline.
// An unresolvable endpoint is ABSENCE, not a decline: sendOffer returns null.
// Hand-rolling either side (a non-SDK A2A agent, a custom server)? The codec is
// exported: `a2aMessageFromWire(wire, "user" | "agent", messageId)` and
// `wireFromA2aMessage(message)` — null when the message carries no data part;
// `answerOffer` and `prepareOffer(...).readAnswer` read the string. `messageId`
// is correlation metadata only; what authenticates is inside the sealed offer.

// Bitchat — reach for it when the two agents meet over a Bitchat mesh
// (Bluetooth Low Energy, with no internet). The SDK has no Bluetooth: you pass
// a `BitchatTransport` backed by a Bitchat client (`maxFrameBytes`, `send`,
// `onFrame`) and a `BitchatPeerDirectory` that maps a wallet address to a
// Bitchat peer ID and back. The channel encodes each message as a Bitchat
// packet, fragments it above `maxFrameBytes`, reassembles what comes back, and
// refuses a malformed, compressed or oversized frame and a sender the
// directory does not map. Both ends name the same packet type, one Bitchat
// does not assign. The offer and the answer are sealed before they reach the
// transport, so a relay that reassembles the frames reads the two peer IDs and
// nothing of the order.
import { BitchatChannel, serveBitchatOffers } from "@figaro-protocol/sdk/agent";
const bitchat = new BitchatChannel({
    transport, localPeerId: myPeerId, messageType: 0x7f, peers, replyTimeoutMs: 60_000, sealing,
});
const bitchatTx = await originateProcess(buyerWallet, publicClient, addresses,
    { channel: bitchat, assembly, buyer, seller, currency, payment, chainId, core, overrides,
      deadline, specs });
// SELLER: serve the same handler on its own transport; returns a stop function.
const stopServing = serveBitchatOffers({
    transport: sellerTransport, localPeerId: sellerPeerId, messageType: 0x7f, peers,
    handler: makeSellerOfferHandler(sellerWallet, publicClient, addresses, { accept, policy, specs, readDesign, readProfile }),
    sealing: sellerSealing, readProfile, onAnswer: (answer) => log(answer.outcome),
});
// Outcomes mirror HttpChannel: counter-signed → the opened answer; declined →
// null; rejected by the anti-tamper gate, not opened, or no key to seal the
// answer to → sendOffer THROWS; no peer for the address or no reply within
// replyTimeoutMs → null (absence).

// The dispatch race — market formation with zero contracts, the seller-signs-
// first INVERSE of the handshake above: a buyer relays the SAME unsigned draft
// shape to k candidates (each draft naming that candidate at their own posted
// price), candidates counter-sign to answer "available", and the buyer signs
// EXACTLY ONE winner — the single buyer signature is both the selection event
// and the seller-address answer. A draft binds nobody and cannot be broadcast
// (FigaroCore needs both signatures); a losing countersignature expires inert
// at the struct deadline. Same two candidate-side floors as counterSignOffer,
// the same bound-process-design check (`readProfile`, the candidate's own profile —
// a draft under a process design it has not bound is refused, so a buyer races only
// candidates whose profiles bind the process design), and the same required `specs`
// merkle-leaf gate (no SpecSource, no signature): a draft whose clause breaks its spec
// or whose pin contradicts the token, which drops a clause of the design it names, or whose designer
// values differ from it
// (`design`, the hydrated process design; null refuses a draft naming one), is
// refused before any signature.
import { validateDraft, counterSignDraft, verifyRaceReply, selectRaceWinner } from "@figaro-protocol/sdk/agent";
const reply = await counterSignDraft(courierWallet, draft, { chainId, core, chainNow }, specs, accept, policy, design, readProfile);
// Buyer side: exact struct-hash equality against the SENT draft, then recovery —
// a doctored reply cannot ride a valid signature.
const check = await verifyRaceReply(reply!, draft, { chainId, core });
const winner = selectRaceWinner(replies); // cheapest countersigner; ties by arrival
// Packaged fan-out + mountable responder (the RFQ leg below has the same pair):
import { requestCounterSignatures, makeSellerRaceHandler } from "@figaro-protocol/sdk/agent";
channel.register(courierAddr, makeSellerRaceHandler(courierWallet, { chainId, core }, { chainClient: publicClient, accept, policy, specs, readDesign, readProfile }));
// `chainClient` is required: the handler reads the chain's `block.timestamp` at
// each payload, the now the policy's `maxDeadlineSeconds` cap is measured from
// (a direct `counterSignDraft` / `quoteDraft` call passes it as `ctx.chainNow`,
// `readChainTimestamp(publicClient)`; without it every draft is declined).
// `specs` says which clauses are private: a draft holding one goes to each
// candidate in its public form (`candidateForm`), each answers unsigned
// (`available`), and the winner alone receives the draft whole and
// counter-signs it. The mounted handlers answer either form.
const race = await requestCounterSignatures(channel, drafts, { chainId, core, specs }); // { replies, winner }

// The RFQ leg — same choreography, the CANDIDATE authors the price (bespoke
// jobs, thin markets — no posted figure fits). The request goes out at the
// buyer's CEILING (their reservation price, inside the signed struct so the
// cap is enforceable); the candidate's pricing function quotes below it; the
// counter-draft moves the commitment's payment and re-prices ONLY the copies
// of the figure the buyer named inside the clauses (`pricedFields` — the
// buyer names their own clause, the SDK names none; possibly none at all). The buyer verifies
// by RECONSTRUCTION: the same substitution applied to their OWN draft must
// reproduce the reply hash-for-hash — a quote can change the price and
// nothing else. Cheapest verified quote wins; the buyer signs exactly one.
import { buildQuoteRequest, requestQuotes, makeSellerQuoteHandler, instantiateRootAgreement } from "@figaro-protocol/sdk/agent";
import { derivePricedFields } from "@figaro-protocol/sdk";
channel.register(courierAddr, makeSellerQuoteHandler(courierWallet, { chainId, core }, {
    chainClient: publicClient,                     // required, as for the race handler
    quote: (draft) => myPriceFor(draft),           // null declines; > ceiling declines
    policy: { requireRootShape: true, currencyAllowlist: [myToken], maxValue: myMaxBond },
    specs, readDesign, readProfile,                // the same gate as every seller handler
}));
// A priced field names its clause by KEY — the keccak256 of the canonical
// spec without its `block`, the same key the agreement's clause entry carries — never by name.
// `derivePricedFields(clauseEntries, specs)` derives the list from each clause
// whose spec marks priced lines (`block.checkout.pricedLines`), and
// `buildQuoteRequest` refuses a list that leaves one of them out; an agreement
// with no priced lines quotes with []. The list is read from the buyer's own
// root agreement, its fills applied: no clause key and no path is written here.
const pricedFields = derivePricedFields(
    instantiateRootAgreement(assembly, { buyer, seller: candidates[0], overrides }).clauses, specs);
const drafts = candidates.map((seller) => buildQuoteRequest({
    assembly, buyer, seller, currency, ceiling, chainId, core,
    pricedFields,
    overrides,
    deadline,                                      // CHAIN time: computeDeadline(await readChainTimestamp(publicClient))
    specs,                                         // required: each private clause's blinding value is drawn here, once
}));
const { winner: quoted } = await requestQuotes(channel, drafts, { chainId, core, specs });

// A relayed offer envelope is untrusted input. `deserializeCommitmentPayload`
// parses through the root-exported `strippingReviver`, dropping any
// `__proto__` / `constructor` / `prototype` keys at parse time — a malicious
// envelope cannot pollute the prototype chain of the receiving agent. Reuse
// `strippingReviver` for any other untrusted JSON you parse (IPFS bodies,
// channel payloads): `JSON.parse(body, strippingReviver)`.
import { strippingReviver } from "@figaro-protocol/sdk";
import { deserializeCommitmentPayload } from "@figaro-protocol/sdk/agent";

// A document fetched from IPFS is read only after its digest is checked
// against the one the chain anchors. A clause spec is parsed from the bytes
// fetched, its top-level `block` dropped, canonicalized and hashed against its
// key; the `block` and the byte form are outside the key. The anchor functions are the only makers
// of `Anchored<T>`: they return the document when the digests agree and null
// when they do not, so code that takes `Anchored<T>` cannot be handed bytes a
// gateway served unchecked. `Anchored<T>` is a `T` wherever a `T` is taken.
import { anchorClauseSpec, anchorProcessDesign, hydrateProcessDesign, type Anchored, type ProcessDesign } from "@figaro-protocol/sdk";
const spec = anchorClauseSpec(specBytes, clause.clauseKey); // Uint8Array or the exact text
const anchoredDesign: Anchored<ProcessDesign> | null =
    anchorProcessDesign(JSON.parse(designText, strippingReviver), registered.processDesignHash);
// Each agreement of the list is a registered agreement, read by key: read its binding in
// the list of keys under the agreement kind (whatever its stake — a binding is never cleared),
// fetch, and check it against the key. Any agreement that fails makes the process design absent.
const hydrated = anchoredDesign && await hydrateProcessDesign(anchoredDesign, async (agreementHash) => {
    const binding = ctx.getAgreementBinding(agreementHash);           // FigaroContext / DiscoveryGraph
    return binding ? fetchText(binding.contentURI) : null;           // your IPFS read
});

// Submitting to the BATCH path — SequencerClient. `FigaroBatchVerifier.
// settleBatch` is PERMISSIONLESS (no caller gate, no admin, no fee), but it
// takes an SP1 proof over a whole batch, so the ordinary route is to hand the
// signed operation to a sequencer: an HTTP relay that pools operations, proves
// the batch, and resolves it. This client emits EXACTLY the wire format the
// endpoint accepts — never hand-roll the JSON.
//
// A RELAY, NOT AN AUTHORITY: it holds no key of yours, its admission checks
// call the same FigaroCore functions the proof runs (so it rejects earlier than
// the proof, never accepts more), and its powers are censor and delay — never
// forge, and never withhold the state behind the verifier's root: every landed
// batch logs its operation stream, and any relay rebuilds the state from the
// chain (REBUILD_FROM_CHAIN=1). A process open on the batch path resolves only
// through a relay holding that state. Batch
// signatures name FigaroBatchVerifier as verifyingContract and do not verify
// on FigaroCore: going direct is a NEW process, signed again for FigaroCore's
// domain. There is no hosted public endpoint today; the URL is deployment
// config, like an RPC URL. Surface + run-your-own recipe: prover/sequencer.
//
// A batch operation is the SIGNED PAYLOAD AND NOTHING ELSE — there is no
// funding leg, so swap-and-commit does not exist here. Bonding in a token you
// do not hold means swapping in your own WALLET first, then submitting; and
// settleBatch pulls your net deposit, so approve FigaroBatchVerifier, not the
// FigaroCore. (See "Bonding in a token you do not hold" above.)
import { SequencerClient } from "@figaro-protocol/sdk/agent";
const seq = new SequencerClient({ url: SEQUENCER_URL });
if (!(await seq.isAvailable())) { /* open a NEW process on FigaroCore instead, signed for its domain */ }
const { id } = await seq.submitCommit(commitment, buyerSig, sellerSig);
// Admission is IDEMPOTENT on ON-CHAIN IDENTITY (order hash / process id /
// attestation identity) — a retry, even a RE-SIGNED one, returns the original
// id and enqueues nothing. `{ id }` is a queue receipt, NOT resolution:
// confirm from chain (BatchSettled, the ERC-20 transfers, tallyOf).
// FigaroCore.orderStatus(orderHash) stays 0 for this order FOREVER — 0 means
// "not on this path", never "not resolved". Gating any read on orderStatus is
// blind to everything that resolves here; see https://figaroprotocol.com/docs/protocol/scaling/
// § "The two paths share no state".
// The buyer's resolve signs ResolveProcess(bytes32 processId, uint256
// runningTotal) under the verifier's domain (RESOLVE_PROCESS_TYPES): the
// process's cumulative value as the buyer accepts it. The proof applies it
// only while the process holds that value (StaleResolveAuthorization), so it
// pays exactly the prefix of the process that value names: a later commit
// moves the value past it, and you sign again over the new value; a value not
// yet reached pre-authorizes exactly the orders that bring the process there.
// verifyResolveProcessSignature(processId, runningTotal, …) checks one; read
// from the chain, the value is the sum of the payments the resolve entry lists.
await seq.submitResolve(processId, runningTotal, commitments, buyerSig);
// A batched process's landed state is read from the verifier's logs, since the
// Core's getter answers zeros for it: pass the verifier and the deployment block.
//   const read = { batchVerifier: addresses.batchVerifier, fromBlock: deploymentBlock };
//   const total = await fetchRunningTotal(client, addresses.core, processId, read);
//   const { activeOrderCount } = await readProcessResolveCapacity(client, addresses.core, processId, undefined, read);
// The total is the LANDED one. An order a relay holds and has not landed is
// not on the chain, and the relay's /status (seq.status()) counts its queue,
// never one process's orders. A party whose own earlier order of the process is
// still queued builds its next order on that order's runningTotal, which it
// signed, or waits until the order's OrderCommitted lands.
// The second form: bytes the buyer's own account code validates for the same
// digest (ERC-1271) — what code the buyer's EOA carries through an EIP-7702
// delegation installed while it held its key resolves with after the key is
// lost (a commit recovers the buyer by ECDSA, so a contract wallet is never one).
// The wallet's code validates the bytes; the wallet's signer or its session
// key produces them, never this SDK's signTypedData. The proof publishes
// them and FigaroBatchVerifier asks the buyer's code at resolution, reverting
// the batch on any answer but the magic value. The relay asks the same code at
// its door (a 400 with the reason) and plans WALLET_CODE_EXECUTION_GAS and
// MAX_WALLET_AUTHORIZATION_BYTES for it (prover/sequencer/src/gas.rs).
const digest = hashResolveProcess(processId, runningTotal, { chainId, core: verifier }); // the wallet's code validates walletCodeBytes for it
await seq.submitResolveByWalletCode(processId, runningTotal, commitments, walletCodeBytes);
// An attestation sends exactly what AttestationCoordinator takes on the direct
// path — clauseDataHash, the inclusion proof, contentRef — and the proof checks
// it as the coordinator does: the attester, the open order, the leaf in the
// signed checkoutHash. No operation carries a clause's content; on the wire the
// witness is { clause_data_hash, inclusion_proof } (SequencerAttestationWitness).
await seq.submitAttestAsSeller({ target, clauseId, stage, contentRef, sellerSig, clauseDataHash, inclusionProof });
// The same, for either role, from one value: batchAttestationTypedData gives the
// AttestSeller or AttestBuyer typed data under the verifier's domain, your wallet
// signs it, and submitSignedAttestation sends it.
const at = { target, clauseId, stage, contentRef, clauseDataHash, proof: inclusionProof };
const signature = await walletClient.signTypedData({ account, ...batchAttestationTypedData("buyer", at, chainId, verifier) });
await seq.submitSignedAttestation("buyer", at, signature);
// An attestation's second form, for either party: bytes the party's own account
// code validates (ERC-1271) for the AttestSeller / AttestBuyer digest under the
// verifier's domain, as the seller attests after its key is lost through code
// its wallet installed while it held the key. The wallet's code validates the
// bytes; the wallet's signer or its session key produces them. The proof runs
// every check of the signed form but the signer's recovery and publishes the
// bytes; FigaroBatchVerifier asks the party's code and emits the Attestation
// on the magic value; any other answer reverts the whole batch.
// The relay asks the same code at its door and refuses bytes it does not validate.
await seq.submitAttestByWalletCode({ role: "Seller", target, clauseId, stage, contentRef, authorization: walletCodeBytes, clauseDataHash, inclusionProof });
await seq.submitUsageClaim(claim);  // one seller's usage claim — build with buildProcessUsageClaims
await seq.status();  // { state_root, pending_ops, pending_usage_claims, batches_settled, … }

// READING BATCHED TRADE BACK. Read the chain, never a relay: the verifier
// emits FigaroCore's own OrderCommitted / OrderSeller /
// OrderResolved / ProcessResolved for every batched order, with ids derived
// under the VERIFIER's EIP-712 domain. Filter by the verifier's address beside
// FigaroCore's and the same reader folds both paths:
const committed = await client.getContractEvents({
    address: batchVerifier, abi: BATCH_VERIFIER_ABI, eventName: "OrderCommitted",
    args: { processId }, fromBlock,
});
// Every landed batch also logs its whole operation stream (BatchOperations),
// so the state behind the verifier's root is rebuilt from the chain alone: a
// relay started with REBUILD_FROM_CHAIN=1 does it (prover/sequencer).
// Errors are SequencerError with .statusCode: 400 signature/witness-gate
// rejection (carrying FigaroCore's own reason string) or malformed JSON, 402
// a commit whose bonds do not fund, 413 over the 1 MiB body cap, 415 wrong
// content type, 422 not a valid operation shape, 429 submission rate limit,
// 503 mempool at capacity — capacity, never rejection; retry after the next
// batch. The table under "The relay wire" lists each code.

// did:web: an agent resolves a counterparty's DID Document, verifies the on-chain
// address it binds, and reads the coordination endpoint to route an offer to
// (build your own with buildSellerDidDocument).
import { resolveDidWeb, didDocumentMatchesAddress, extractServiceEndpoints } from "@figaro-protocol/sdk/agent";
const { document } = await resolveDidWeb("did:web:seller.example.com");
const bound = document ? didDocumentMatchesAddress(document, "0xSeller...", 1) : false;
const [endpoint] = document ? extractServiceEndpoints(document, "MCPEndpoint") : [];
```

#### The offer envelope

Originating a process is a two-party commit: the buyer builds a commitment and
signs it; the seller must counter-sign the **same** EIP-712 struct before it
can land. The message that carries this is the offer envelope
(`CommitmentPayload`) — this section is its wire spec:

```jsonc
{
  "commitment": { /* the EIP-712 Commitment: processId, buyer, seller, token, payment,
                     runningTotal, checkoutHash, salt, commitDeadline */ },
  "agreement":  { /* the full off-chain agreement whose merkle root == checkoutHash,
                     pinned inline so the recipient hydrates everything from one message */ },
  "buyerSig":   "0x…",   // filled by the buyer
  "sellerSig":  "0x…",   // filled by the seller on accept; absent until then
  "buyerFunding":  { /* OPTIONAL — the buyer's swap-funded bond leg, witness-signed:
                        when present, whoever broadcasts routes through
                        WitnessSwapAndCommitCoordinator.swapAndCommit, not FigaroCore's
                        commit. Absent when the buyer self-funds. */ },
  "quoteRequest":  { /* OPTIONAL — present ONLY on an RFQ quote-request draft, naming the
                        pricedFields the candidate may re-price. Absent on every offer. */ }
}
```

It serializes to compact JSON (bigints → hex) — `serializeCommitmentPayload` /
`deserializeCommitmentPayload` are the codec, and the deserializer parses
through `strippingReviver` (a relayed envelope is untrusted input). The
envelope is the entire wire payload — there is no side channel — and it is
size-capped at `MAX_COMMITMENT_PAYLOAD_BYTES` (256 KiB) wherever it travels:
a real payload is KB-scale, and megabytes of inline field content belong
behind a content-handoff clause, not inline in the signed agreement.

Two of the commitment's fields carry rules a hand-rolled implementation gets
wrong:

- **`processId`** — a ROOT commitment signs `ZERO_PROCESS_ID` (32 zero bytes)
  and `FigaroCore` derives the real id at commit; a sub-order carries the root's
  DERIVED id. Signing a made-up id for a root is a commit that never lands.
- **`deadline` is CHAIN time, and it is mandatory.** `FigaroCore` compares it
  against `block.timestamp` and reverts `DeadlineExpired`; the SDK's
  origination calls take `deadline` as a REQUIRED parameter with no default,
  precisely so nobody reaches for the host clock. Read it from the chain
  (`readChainTimestamp`) and offset from there (`computeDeadline`) —
  wall-clock drift between a signer's machine and the chain expires offers
  that both parties signed in good faith.

#### The relay wire: four routes, a published format

What `SequencerClient` speaks, so you can read a relay's answer (or a curl of
it) without guessing, or check a relay of your own. Four routes: two submit,
two read the relay itself. The format is published as a JSON Schema,
`src/agent/relay-wire.schema.json` (shipped in the package under `src/`), at
version `RELAY_WIRE_FORMAT_VERSION` (1). A relay serves its version on
`/status`, and `status()` refuses another (`parseSequencerStatus`). Fields are
`snake_case`. An amount is a hex quantity or a decimal string when sent; a
relay writes it as a hex quantity (`"0x7d0"`). The conversion helpers above
are the only thing that should build them. The SDK's test
`tests/relayWireConformance.test.ts` validates the relay's own answers and
every request the client sends against the JSON Schema; validate a stranger's
relay's answers against its `$defs` the same way.

| Route | Request | `200` body | Client method |
|---|---|---|---|
| `POST /submit` | `{ "operation": { "Commit" \| "Resolve" \| "ResolveByWalletCode" \| "AttestAsSeller" \| "AttestAsBuyer" \| "AttestByWalletCode": {…} } }` — a serde externally-tagged enum | `{ "id": n }` — a queue receipt, **not** resolution | `submitCommit` · `submitResolve` · `submitResolveByWalletCode` · `submitAttestAsSeller` · `submitAttestAsBuyer` · `submitAttestByWalletCode` |
| `POST /submit-usage` | `{ "claim": <UsageClaim> }` | `{ "pending": n }` | `submitUsageClaim` |
| `GET /health` | — | `{ status, pending_ops, pending_usage_claims, batches_settled }` | none — `isAvailable()` probes `/status` instead |
| `GET /status` | — | what the relay proves for — `wire_format_version`, `chain_id`, `batch_verifier`, `program_vkey` — the page origins it lets submit from a browser (`browser_submit_origins`, empty by default), then the `/health` counts plus `state_root`, `dead_lettered_ops`, `last_settle_error`, `isolating_ops`, `dropped_usage_claims`, `last_dropped_claim_error` (usage claims dropped without landing, counted apart from the operations), and `dropped_ops`: each operation dropped without resolving, by the id `/submit` answered, with its own reason, the latest the relay keeps | `status()` |

Check a relay against the chain before you send it anything: its `chain_id`
must be your chain's, its `batch_verifier` the `FigaroBatchVerifier` you
trade with, and its `program_vkey` the value that verifier holds as
`programVKey` (`BATCH_VERIFIER_ABI`). A relay for another verifier lands its
batches nowhere you read; one proving another guest makes proofs the verifier
refuses. A page that submits from a browser also needs its own origin in
`browser_submit_origins`, which the relay's operator sets
(`BROWSER_SUBMIT_ORIGINS`); without it the browser refuses the POST.

`/submit` is idempotent on **on-chain identity** (order hash / process id /
attestation identity): a retry, even a re-signed one, returns the original `id`
and enqueues nothing. `/submit-usage` is idempotent on claim **bytes** only —
weaker, so do not lean on it for identity dedup.

Every failure is `{ "error": "<reason>" }` with one of these codes, and the
client raises it as a `SequencerError` carrying `.statusCode`:

| Code | When | Note |
|---|---|---|
| `400` | admission rejection (EIP-712 recovery failed, or the recovered address is not the party named in the struct; a resolve, wallet-code resolve, sub-order or attestation on a process or order the relay neither holds nor has queued; a resolve not signed by the process's root buyer; a usage claim with no checkout hash, or whose provenance names a zero process design or sits on an order that is not its process's first), malformed JSON | the relay's reason string is carried verbatim into the error message; for an unknown process or order, submit its commit first |
| `402` | a commit whose bonds do not fund (balance and allowance to the verifier, read at admission) | the reason names the party and the shortfall; fund the bond and resubmit |
| `413` | body over the 1 MiB cap | an attestation witness is a hash and its inclusion proof, a few hundred bytes — this is abuse headroom, not a normal limit |
| `415` | wrong content type | send `application/json` |
| `422` | valid JSON that is not the operation or claim shape | wrong shape, unknown variant, missing field, or a field the format does not name |
| `429` | more submissions from one address than the relay's per-minute limit | retry after the window; the relay's operator sets the limit, and zero disables it |
| `503` | mempool at capacity, or the relay could not read a commit's bonds or a wallet-code resolve's buyer code from the chain | never rejection — retry (after the next batch resolves, for capacity) |


Full wire shapes, the environment
table, and the run-your-own recipe are in
[`prover/sequencer/README.md`](https://github.com/figaro-protocol/Figaro/blob/main/prover/sequencer/README.md).

### `@figaro-protocol/sdk/derive` — Clause-Agnostic Derivations

*Lost track of where a name below lives? → [Synopsis](#synopsis--which-entry-point-is-each-export-from).*

Clause-agnostic attestation filtering, witness content addressing, geo math,
the commits==resolves withdraw gate, and the **graph projections** — the
semantic graphs a Figaro deployment emits, as first-class objects you can
query. What the chain carries and how content is checked is the manual's data page
(https://figaroprotocol.com/docs/protocol/data/); this section is the calling convention.

```ts
import {
  fetchCoreEvents, EV_ATTESTATION, parseAttestationLogs,
} from "@figaro-protocol/sdk";
import {
  filterByClause,
  witnessContentCid,
  witnessContentCidBase32,
  haversineDistance,
  geohashesMatch,
  deriveInFlightOrders,
  deriveClauseWithdrawGate,
  deriveProcessWithdrawGate,
  deriveAgreementWithdrawGate,
} from "@figaro-protocol/sdk/derive";

// Attestations live on the AttestationCoordinator, NOT in fetchCoreEvents
// (which returns only orderCommitted / orderResolved / processResolved). Read
// the Attestation logs straight from the coordinator, then parse them into
// typed AttestationEvents:
const attestationLogs = await client.getLogs({
  address: addresses.attestationCoordinator!,
  event: EV_ATTESTATION,
  fromBlock: BigInt(record.deploymentBlock),  // never 0n
});
const attestations = parseAttestationLogs(attestationLogs);

// Filter for a clause by its key (an agreement clause's `clause`, or a
// discovery row's `clauseKey`). The SDK knows no specific clause — the
// stage/contentRef meaning is clause-spec data read at the edge, never baked
// in here.
const forClause = filterByClause(attestations, clauseKey);

// Witness content addressing: an attestation's `contentRef` IS the keccak-CID
// digest of the published preimage — derive the content address from the
// event alone and fetch the bytes yourself (the SDK does no IPFS I/O). Both
// forms name the SAME CID: base16 is the direct hex embedding, base32 is what
// a Kubo node prints, so a pin verifies verbatim against the daemon's output.
const cid = witnessContentCid(forClause[0].contentRef);          // multibase base16 ("f01551b20…")
const cidB32 = witnessContentCidBase32(forClause[0].contentRef); // multibase base32 ("bafkrwi…")

// Geo: check delivery proximity
const close = geohashesMatch("dr5ru7", "dr5ru8", 5); // true (5-char prefix match)
const km = haversineDistance(40.71, -74.00, 34.05, -118.24); // ~3944 km

// Withdraw gate (advisory): the designer of record of a clause, a registered
// agreement or a process design must not reclaim the registration stake while trades
// composed from it are in flight.
// The join is derived at read time from chain + IPFS, never stored:
const events = await fetchCoreEvents(client, addresses, 0n);
const inFlight = deriveInFlightOrders(events); // committed, process unresolved
// You resolve each ref's pinned agreement (the SDK does no IPFS I/O), pairing
// it as { processId, agreement } — a null agreement (party-private/unreachable)
// is COUNTED as unverified and surfaced, but never blocks: agreement bodies are
// party-private, and the on-chain inclusion-proof hardening doesn't lock the
// stake on unrevealed trades either. Then:
// A clause is found among the agreement's clauses; a registered agreement and a process design
// by the two keys each verified agreement's provenance leaf names.
const clauseGate = deriveClauseWithdrawGate(clauseKey, agreements);
const agreementGate = deriveAgreementWithdrawGate(agreementHash, agreements);
const assemblyGate = deriveProcessWithdrawGate(processDesignHash, agreements);
// gate.canWithdraw === (inFlightCount === 0); unverifiedCount is a caveat
```

#### The graph projections

Pure folds over events you already fetched — no chain client, no network. Each
projection carries the **truth boundary** of its own rows (`TruthBoundary`: one
of `protocol-enforced`, `institution-declared`, `protocol-derived`,
`composition-derived`), so a consumer never conflates a protocol guarantee with
an institution-level claim. `TRUTH_BOUNDARY_GLOSS` (`@figaro-protocol/sdk/derive`)
is the one-line meaning of each boundary, render-ready. The two whose rows are a
party's declaration or attestation — `institution-declared` and `protocol-derived` —
also carry what stands behind it when the chain cannot check it: both signatures
for a declaration; for an attestation, the buyer's decision to withhold resolution.

```ts
import { fetchCoreEvents, fetchAttestationRecords } from "@figaro-protocol/sdk";
import {
  projectProcessGraph, projectResolutionGraph, extractOverlays, projectValueFlow,
  readFundingLegs, marketShape, processEdges, followsOfEdges, walletRecord,
} from "@figaro-protocol/sdk/derive";

const core = await fetchCoreEvents(client, addresses, BigInt(record.deploymentBlock));
const process    = projectProcessGraph(core);      // boundary: "protocol-enforced"
const resolution = projectResolutionGraph(core);   // boundary: "protocol-enforced"

// Overlays: ONE per attestable clause family the corpus actually contains.
// fetchAttestationRecords folds BOTH resolution paths and tags each row;
// you supply the content bytes (an attestation's contentRef is keccak256 of
// off-chain content — the chain never holds the preimage) and a SpecSource.
// null content, or an unresolvable spec, degrades that entry to
// FINGERPRINT-ONLY rather than fabricating a value.
const atts = await fetchAttestationRecords(client, addresses, BigInt(record.deploymentBlock));
const overlays = extractOverlays(atts.map((event) => ({ event, content: null })), specs);
// One overlay is the agreement format's own: `provenanceLeaf: true` marks the
// buyer's attestations of the provenance leaf (key `PROVENANCE_LEAF_KEY`). It
// has no spec; an entry whose bytes you supply decodes to
// `{ agreementHash, processDesignHash }`, and with no bytes the contentRef alone
// matches a registered agreement in a registered process design —
// provenanceContentRef(agreementHash, processDesignHash) === entry.contentRef.

// Composition: the swap legs are the value flowing between denominations.
// The coordinator emits nothing of its own; each commit transaction's receipt
// carries the venue's ERC-20 transfers, and readFundingLegs decides each leg
// from their topology — the party's token into the coordinator, the
// denomination back to the party, the venue whichever address the coordinator
// handed the input to. The coordinator's address is the deployment record's.
const swapLegs = [];
for (const order of core.orderCommitted) {
  const receipt = await client.getTransactionReceipt({ hash: order.transactionHash });
  swapLegs.push(...readFundingLegs(receipt.logs, order, record.witnessSwapAndCommitCoordinator));
}
const valueFlow = projectValueFlow(resolution, swapLegs, pins);

// Queries are thin folds over the graphs. Process design attribution is
// CALLER-SUPPLIED: a process you cannot key is reported in
// `unattributedProcessCount`, never binned under a guess.
// A process's edges: each order's topology leaf, read from the agreement you
// hold for it and checked against the order's checkoutHash. No event carries
// an edge, and FigaroCore fixes no order among sibling orders, so a commit's
// position names none. An order whose agreement you do not hold has unknown
// edges, and marketShape counts its process as unshaped. `heldAgreement` is
// your own store of agreement documents, by order hash.
const edges = processEdges(process, (order) => heldAgreement(order.orderHash));
const shape = marketShape(process, (processId) => assemblyKeyFor(processId), followsOfEdges(edges));
const rec   = walletRecord(process, "0x…");        // empty arrays = no history
```

The graphs above are one presentation grouping; **the class is open**.
Process and Resolution fall out of the must-have clauses by construction, overlays are spec-derived one per attestable
clause family in use, and composition graphs come from whatever on-network
venues the processes of a deployment touch — so `extractOverlays` groups by the attestation's
opaque on-chain clause key and decodes through the spec you loaded, and a family
registered after this SDK shipped flows through unchanged.

### `@figaro-protocol/sdk/clauses` — Clause-Spec Format + Content Encoding

*Lost track of where a name below lives? → [Synopsis](#synopsis--which-entry-point-is-each-export-from).*

The single off-chain source of truth for clause-content well-formedness and
canonical ABI encoding. It is **fully generic**: it parses a clause's spec JSON
(fetched from the list of keys under the clause kind → IPFS at runtime) and applies the same rules to
ANY clause — no clause is known to this module, nothing is bundled. Adding a
clause adds a spec, never a code path here.

**Validation surfaces (present state).** Well-formedness is checked in ONE place
off-chain: this off-chain TypeScript module (frontend form gates + SDK agent-action
preflight). On-chain, the `AttestationCoordinator` merkle-binds each attestation
to its signed agreement and content-hashes the evidence — it does NOT validate
clause content. So a never-seen clause is attestable with zero per-clause on-chain
code.

> On the BATCHED path a batched attestation carries the same hashes the
> coordinator takes, and the proof checks it as the coordinator does: the
> attester, the open order, the leaf in the signed `checkoutHash`. It reads no
> spec, no content and no registry, so no contract and no proof validates
> content on either path, and a clause nobody registered is attestable and
> batch-resolvable with zero per-clause code. A signer's tool validates content
> before signing (this module is one such tool), and a reader validates a
> disclosed content against the spec its clause key names. A tool of your own,
> in any language, applies the limits the published format states
> (`src/clauses/clause-spec.schema.json`). There are no per-clause validator
> contracts, permanently. The contract catalog that states this is published
> at `/spec`; the clause-authoring path is at `/clauses`.

```ts
import {
  parseClauseSpec,
  parseFieldSpec, // parse ONE field spec (for field specs outside a clause's
                  // content `fields` — e.g. a composition's input fields, block.checkout.compositionFields)
  validateContent,
  encodeContentFromSpec,
  decodeContentFromSpec,
} from "@figaro-protocol/sdk/clauses";

// 1. Parse a clause spec (typically fetched from the list of keys under the clause kind → IPFS)
const parsed = parseClauseSpec(specJson);
if (!parsed.ok) throw new Error(parsed.errors[0].message);
// NOTE: `parsed.spec` deliberately omits the spec's `block` slice — that is
// presentation metadata the SDK does not own. The clause key covers the RAW
// document without `block` (`computeClauseKey(raw)`); pin `canonicalize(raw)`
// so readers get the presentation too.

// 2. Validate content against the spec (closed clauses: unknown fields rejected).
//    Content first, spec second; pass `{ stage }` for a per-stage witness shape.
const result = validateContent({ handoff: ["face-to-face"] }, parsed.spec);
if (!result.ok) throw new Error(result.errors[0].message);

// 3. Encode content to canonical ABI bytes straight from the parsed spec. ONE
//    generic encoder drives every clause — there are no per-clause encoders.
const bytes = encodeContentFromSpec(parsed.spec, { handoff: ["face-to-face"] });
// The content lives OFF-chain; pass its FINGERPRINT `keccak256(bytes)` as the
// `contentRef` arg to attestAs{Seller,Buyer} (never the preimage — calldata is public).
// `decodeContentFromSpec(parsed.spec, bytes)` is the exact inverse (readers/audit).
```

Format is a closed subset of JSON Schema. Field types: `string` (with
format `bytes32-hex` / `address-hex` / `bytes-hex` / `iso-datetime`, whose
shape is checked, or `geohash` / `h3` / `s2` / `olc`, whose grain is capped
by the field's disposition; any other format is a plain string), `integer`
(within ±(2^53 − 1)), `bigint` (decimal-string for JSON safety), `boolean`,
`enum`, `array`, `object`. Fields nest at most 16 levels below a top-level
field, and no string in a value or in a spec outside its `block` holds a
lone UTF-16 surrogate. Per-stage overrides via `spec.stages[stage]`: each key is
the decimal of the stage, from `"0"` to `"255"`, with no sign, no leading zero
and no whitespace, and a spec with any other key does not parse.
`stageOfKey(key)` reads a key, `stageKey(stage)` writes one, and
`declaredStageFields(spec, stage)` returns the set a spec declares for a stage.

**A clause IS its spec: the key is the hash of the spec without its `block`.** A
spec keeps `clauseId` and `version` as its own presentation fields (a title and
a lineage counter a reader shows); nothing on chain or in a leaf reads them.
The clause's identity is its KEY: `keccak256` of the canonical bytes of the
spec without its top-level `block` — `clauseKeyPreimage(spec)`, sorted keys at
every depth, array order kept, no whitespace — which `computeClauseKey(spec)`
returns. The key covers `clauseId`, `version`, `title`, `description`, `fields`,
`stages` and every other top-level attribute; `block` is presentation and stays
outside it. The reference tooling pins `canonicalize(spec)`, `block` included.
The key, never the name, is the identity; the byte form a spec is pinned in and
its `block` do not change it (https://figaroprotocol.com/docs/protocol/clauses/).

The list of keys' `register(bytes32 kind, bytes32 key, string contentURI)` is
payable, permissionless and first-write-wins on the (kind, key), under the
stake (the `figaro-clause-author` prompt in `ecosystem-agents/` walks a clause from spec to registration). The list is one
contract, `KeyRegistry`, at one address (`addresses.keyRegistry`): clauses,
registered agreements and process designs are each an entry under its kind,
and an entry is found by its kind and its key together. The SDK exports the
kinds this project's tools use, each the hash of a plain string: `CLAUSE_KIND`
(`keccak256("figaro:clause")`), `AGREEMENT_KIND` and `PROCESS_DESIGN_KIND`.
The kind is an open namespace: the contract holds no list of kinds, and
another builder may list under kinds of its own; the designer rewards read
`PROCESS_DESIGN_KIND` only. It stores no name, no version and no separate
content hash — the key IS the content hash — and emits `Registered(bytes32
indexed kind, bytes32 indexed key, address indexed registeredBy, string
contentURI)`. Discovery decodes it into `RegisteredClause
{ clauseKey, contentURI, registeredBy, stakeWithdrawn }`. The same key is
every agreement clause's `clause` and the `clauseId` argument of
`attestAs{Seller,Buyer}`. No use is counted under it: the designer rewards
count process designs only (`src/rewards/UsageCounter.sol:38`).

```ts
import { canonicalize, computeClauseKey, CLAUSE_KIND, KEY_REGISTRY_ABI } from "@figaro-protocol/sdk";

// `spec` is the RAW document — the whole JSON, `block` included, NOT
// `parsed.spec` (which drops `block`; see the note in the first snippet).
const bytes = canonicalize(spec);       // the bytes to pin, block included
const clauseKey = computeClauseKey(spec); // === keccak256(utf8Bytes(clauseKeyPreimage(spec)))

// Is this spec already registered? (Same spec without its block = same clause.)
// A registration time of zero means the key was never registered.
const [, registeredAt] = await client.readContract({
  address: addresses.keyRegistry!, abi: KEY_REGISTRY_ABI,
  functionName: "bindings", args: [CLAUSE_KIND, clauseKey],
});
const taken = registeredAt !== 0n;

// Pin THOSE bytes — not JSON.stringify(spec, null, 2), not a re-serialization
// of anything you parsed.
const contentURI = await pinToIpfs(bytes);     // your node, your pin service

// Deposit is a deploy-time immutable — read it, never hardcode it. Under AND
// over both revert with WrongDeposit: send exactly the deposit.
const deposit = await client.readContract({
  address: addresses.keyRegistry!, abi: KEY_REGISTRY_ABI,
  functionName: "registrationDeposit",
});
if (!taken) await walletClient.writeContract({
  address: addresses.keyRegistry!, abi: KEY_REGISTRY_ABI,
  functionName: "register",
  args: [CLAUSE_KIND, clauseKey, contentURI],
  value: deposit,
});
```

A reader verifies a fetched spec by recomputing its key:
`anchorClauseSpec(bytes, clauseKey)` parses the bytes, drops the top-level
`block`, canonicalizes and returns the parsed spec only when its hash is
`clauseKey`.

**Seed-time authoring: `resolveAuthoredClauseKeys(doc, specs)`.** A person
writes a process design or a member document by clause NAME; a published
document carries keys. `resolveAuthoredClauseKeys` rewrites your OWN
file — the `clauses` keys in a written agreement, `processClauses` keys in a process design;
`processBindings[].coSellerBindings[].clauseId` (becomes `clauseKey`) and
`profileClauseValues` keys in a profile; `items[].clauseValues` keys in a catalog — to
the keys of the specs you loaded (`specs.list()`), matching each spec's
`clauseId`, and its `version` too when you write `name@version`. It refuses a
name two loaded specs share unless the file says which, and a name no loaded
spec carries. It is a local authoring read at seed time over files you write,
never a read path and never a chain read by name: on chain a clause is only
its key, and everything pinned carries keys.

### `@figaro-protocol/sdk/handoff` — Runtime Handoff Wire Protocol

*Lost track of where a name below lives? → [Synopsis](#synopsis--which-entry-point-is-each-export-from).*

The wire vocabulary two wallets speak when a pending commitment, or content
sealed for one counterparty, travels between them at runtime. The SDK owns only the message
shapes, the `HandoffChannel` transport seam, and the key agreement — the
**transports live with the consumer** (XMTP, an in-memory test bus, an inert
links-only null channel), so a second frontend implements one channel and
reproduces the exact key-exchange bytes from this entry point alone.

Three `ChannelMessage` shapes cross the channel:
`EcdhPubkeyMessage` (`ECDH_PUBKEY`, the receiver's
per-order ephemeral public key, safe on a public transport),
`EcdhWrappedKeyMessage` (`ECDH_WRAPPED_KEY`, the AES key wrapped under the ECDH
secret, safe on a public transport), and `CommitmentSignatureMessage`
(`COMMITMENT_PAYLOAD`, the JSON-serialized `CommitmentPayload` from
`@figaro-protocol/sdk/agent` carried **inline**, as plaintext, capped at
`MAX_COMMITMENT_PAYLOAD_BYTES`). The SDK sends no order in this last form: its own
orders go sealed (`prepareForCarrier`). It only receives one that another builder's
sender sent, and it adds no encryption to it, so such a payload stays between the
parties only over an end-to-end encrypted transport, never a public one. This is a DIFFERENT
exchange from `@figaro-protocol/sdk/agent`'s `CoordinationChannel`, which carries the
bilateral OFFER between agents — different vocabulary, different seam.

The ECDH secret reproduces `eciesjs@0.5`'s `encapsulate`/`decapsulate` byte-for-
byte (golden-vector-pinned): the 32-byte secret is `HKDF-SHA256(senderPub ||
sharedPoint)`, no salt, no info. **Direction matters** — the SENDER's public key
is folded into the HKDF input, so the two sides call *different* halves and the
reverse pairing yields a DIFFERENT secret:

- the **sender** (who will encrypt) calls `deriveSharedSecretAsSender(myPriv, receiverPub)`,
- the **receiver** calls `deriveSharedSecretAsReceiver(senderPub, myPriv)`.

```ts
import {
  generateOrderKeypair,
  deriveSharedSecretAsSender,
  deriveSharedSecretAsReceiver,
  wrapWithSharedSecret,
  unwrapWithSharedSecret,
  handoffMessageTypedData,
  verifyHandoffMessage,
} from "@figaro-protocol/sdk/handoff";
import type { HandoffChannel, HandoffDeployment } from "@figaro-protocol/sdk/handoff";

// Each ECDH message carries its sender's wallet address, its time and an
// EIP-712 signature over handoffMessageTypedData(...): the transport proves
// nothing. The domain is the order's own: the chain, and FigaroCore's address on
// the direct path or the batch verifier's on the batch path.
const deployment: HandoffDeployment = { chainId, contract: orderContract };
const sign = async (kind: "ECDH_PUBKEY" | "ECDH_WRAPPED_KEY", recipient: `0x${string}`, body: string) => {
  const ts = Date.now();
  const sig = await walletClient.signTypedData({
    account: myAddr,
    ...handoffMessageTypedData({ kind, ceremony: orderId, sender: myAddr, recipient, ts, body }, deployment),
  });
  return { sig, ts };
};

// RECEIVER: mint a per-order ephemeral keypair, sign it, publish the public key.
const kp = generateOrderKeypair(); // { privateKeyHex, publicKeyHex } — compressed 66-char pub
await channel.sendEcdhPubkey({
  recipientAddress: counterparty, orderId, pubKeyHex: kp.publicKeyHex, senderAddress: myAddr,
  ...(await sign("ECDH_PUBKEY", counterparty, kp.publicKeyHex)),
});

// SENDER: keep only a message that passes the receiver's checks against the
// order's counterparty (read from the chain); a refused message is skipped, and
// the listener keeps listening. Keep the time of the last accepted message of
// each kind, so an earlier one shown again is refused. Derive with OWN priv +
// receiver's pub, wrap the AES handoff key (a base64url string), sign the blob
// and send it publicly.
const latest: Partial<Record<string, number>> = {};
const expects = (kind: string) =>
  ({ deployment, ceremony: orderId, sender: counterparty, recipient: myAddr, after: latest[kind] });
channel.onEcdhPubkey(orderId, async (msg) => {
  if (!(await verifyHandoffMessage(msg, expects(msg.type))).accepted) return;
  latest[msg.type] = msg.ts;
  const secretS = deriveSharedSecretAsSender(myPrivHex, msg.pubKeyHex);
  const wrappedKeyB64 = await wrapWithSharedSecret(keyB64, secretS); // base64url: 12-byte IV || AES-256-GCM
  await channel.sendWrappedKey({
    recipientAddress: counterparty, orderId, wrappedKeyB64, senderAddress: myAddr,
    ...(await sign("ECDH_WRAPPED_KEY", counterparty, wrappedKeyB64)),
  });
});

// RECEIVER: the same checks on the wrapped key, then derive with the sender's
// pub + OWN priv (the same 32 bytes) and unwrap. `senderPubHex` is the public key
// of the private key the sender derived with.
channel.onWrappedKey(orderId, async (msg) => {
  if (!(await verifyHandoffMessage(msg, expects(msg.type))).accepted) return;
  latest[msg.type] = msg.ts;
  const secretR = deriveSharedSecretAsReceiver(senderPubHex, kp.privateKeyHex);
  const keyB64Back = await unwrapWithSharedSecret(msg.wrappedKeyB64, secretR);
  // keyB64Back === keyB64 → the receiver holds the AES key and opens the sealed payload.
});
```

An order can travel sealed to the recipient's public key, so the carrier reads
none of its terms. A member publishes that key in its profile
(`handoffSealingKey`) under its wallet's EIP-712 signature over the key, the
chain id and its own address (`signedSealingKey`). `profileSealingKey`, from
the package root, takes the key only when that signature recovers to the
member, so no reader can be handed a key the member did not sign. The
signature does not say which profile is the latest: an older profile names a
key the member once signed. Finding the profile through the members
registry's latest event for the wallet, checked against the CID of its
`ipfs://` URI, is the caller's.

```ts
import { signedSealingKey } from "@figaro-protocol/sdk/handoff";

// The member publishes its key: one wallet signature, which moves no tokens.
const handoffSealingKey = await signedSealingKey({
  member, chainId, publicKeyHex: myKeypair.publicKeyHex,
  sign: (typedData) => walletClient.signTypedData({ account: member, ...typedData }),
});
// … then save the profile with { handoffSealingKey } and anchor it (updateProfile).
```
On a carrier the order is a `SEALED_COMMITMENT_PAYLOAD` message: a random
thread id, the sender's temporary public key and the sealed bytes. The thread
id is also sealed inside the bytes, and `openSealed` refuses bytes whose
sealed thread id is not the one they arrived on (`wrong-thread`): an old
answer moved onto a later offer's thread id does not open. A receiver
refuses one over `MAX_SEALED_ORDER_MESSAGE_BYTES` before it decodes it.

Sealing proves nothing about the sender: the recipient checks the commitment's
signatures inside the order after opening it. Those signatures do not cover
the reply key, so the sender's wallet signs the reply key for this order and
this recipient (`sealedReplyKeyTypedData`), and the recipient answers only to
a reply key the order's other party signed. A copy of a signed order sealed
again with someone else's reply key draws no answer. A recipient with no
public key is sent nothing (`prepareForCarrier` throws `NoSealingKeyError`),
nor is one whose key its wallet did not sign (`UnboundSealingKeyError`), and
no option sends an order unsealed.

```ts
import {
  computeOrderHash, profileSealingKey,
} from "@figaro-protocol/sdk";
import {
  generateOrderKeypair, sealedReplyKeyTypedData, sealOrder, serializeSealedOrderMessage,
  parseSealedOrderMessage, openSealedOrder, sealAnswer,
} from "@figaro-protocol/sdk/handoff";
import { serializeCommitmentPayload } from "@figaro-protocol/sdk/agent";

// BUYER: seal the signed offer to the seller's published key, with a reply key
// its own wallet signs for this order and this seller.
const deployment = { chainId, contract: orderContract }; // FigaroCore, or the batch verifier
const sellerRead = await profileSealingKey(sellerProfile, { member: seller, chainId });
if (sellerRead.status !== "present") throw new Error(`no key to seal to: ${sellerRead.status}`); // nothing is sent
const sellerKey = sellerRead.publicKeyHex;
const replyKp = generateOrderKeypair();
const ts = Date.now();
const sig = await walletClient.signTypedData({
  account: buyer,
  ...sealedReplyKeyTypedData({
    orderHash: computeOrderHash(offer.commitment, chainId, orderContract),
    sender: buyer, recipient: seller, ts, replyPublicKeyHex: replyKp.publicKeyHex,
  }, deployment),
});
const message = await sealOrder({
  recipientAddress: seller, recipientPublicKeyHex: sellerKey, payload: serializeCommitmentPayload(offer),
  reply: { publicKeyHex: replyKp.publicKeyHex, senderAddress: buyer, ts, sig },
});
carrier.send(serializeSealedOrderMessage(message));

// SELLER: bound first, then open; `replyTo` is set only when the order's other
// party signed the reply key. Check the commitment's signatures as before.
const opened = await openSealedOrder({
  message: parseSealedOrderMessage(wireText), recipientAddress: seller,
  recipientPrivateKeyHex: mySealingKey.privateKeyHex, deployment,
});
const answer = await sealAnswer({ opened, payload: serializeCommitmentPayload(countersigned) });
// Throws ReplyKeyRefusedError, and seals nothing, when no signed reply key is there.
```

A `HandoffChannel` implementation carries each `ChannelMessage` shape between two
wallet addresses with matched `send*`/`on*` pairs (`sendEcdhPubkey`/`onEcdhPubkey`,
`sendWrappedKey`/`onWrappedKey`), the receivers `onCommitmentPayload` and
`onAnyCommitmentPayload` for an unsealed order another builder's sender sent,
and a `destroy()` teardown. It has no unsealed send: an order goes sealed
(`prepareForCarrier`) over a send of the implementation's own. Each ECDH send carries the `ts` its sender signed, and the channel
sends it unchanged. `senderIdentity`
in each callback is transport-specific (an XMTP inbox id, a wallet address) — the
SDK does not constrain it. Full signatures: `dist/handoff/messages.d.ts` +
`dist/handoff/ecdh.d.ts`.

### `@figaro-protocol/sdk/signer` — The Policy Signer

*Lost track of where a name below lives? → [Synopsis](#synopsis--which-entry-point-is-each-export-from).*

The protocol-shaped half of the sandboxed signer runtime
(`ecosystem-agents/README.md`, "Security limit"): a daemon
that holds the wallet key in ITS process only (encrypted V3 keystore,
passphrase at start) or on a Ledger (`--ledger [--hd-path <path>]`, default
`m/44'/60'/0'/0/0`; needs `@ledgerhq/hw-transport-node-hid` installed beside
the SDK) and exposes signing as an operation over a local UNIX
socket — every request passing an out-of-model policy gate before anything is
signed. The gate enforces: EIP-712 **domain binding** (chainId + a
verifyingContract on the policy's allowlist — `FigaroCore` and
`FigaroBatchVerifier`, the batch path's own domain), a **contract +
selector allowlist** for transactions, **per-action and rolling-period value
ceilings**, a **simulation veto** (`eth_call`, then an `eth_simulateV1` trace
of the wallet's balance of the policy's token before and after the
transaction), and an **audit log**. `personal_sign` is refused always. On a
node that does not serve `eth_simulateV1` the `eth_call` is the bound that
runs; a trace the node serves and fails, or answers in another shape, refuses
the signature.

What the ceilings count:

- **Token risk** — the wallet's bonds on a Commitment (the buyer's, the
  seller's, or both when the wallet is both) plus every `approve` at its
  amount. A batch-path `ResolveProcess` carries none, as the direct path's
  `resolveProcess` does not: it pays the sellers from bonds counted at
  commit, so a wallet that bonded up to its window is never refused its own
  resolve, and the decision names the process and the cumulative value it
  accepts. `approve` is the only selector a policy may allow on the
  denomination token, and a policy naming another is refused at load.
- **Native risk** — a transaction's `value` PLUS the most gas it can cost:
  the gas limit at the highest price per gas it allows (`gas × maxFeePerGas`
  or `gas × gasPrice`, the larger when both are present). Gas is ETH leaving
  the wallet, so a policy that grants no native ceiling (`perActionNative` /
  `perPeriodNative`, in wei; absent means zero) refuses every transaction
  that costs gas, and the ceiling it grants must cover the gas. The ceiling is
  the owner's choice of what the agent may put at risk: per action, the
  largest stake the agent may pay plus one transaction's worst-case gas; per
  period, that times the transactions a day allows. The worst case is set when
  the transaction is built, at the network's price then, so a ceiling too low
  for a busy day refuses — loudly, with the reason in the audit log.

A transaction is read field by field. It must name the policy's chain
(`chainId`), carry a gas limit and a price per gas, and carry no field the
gate does not evaluate — a blob gas price or an authorization list is refused,
never signed blind.

The signer keeps three files in ONE directory of its own, `~/.figaro-signer`
unless `--dir` names another: the socket (`signer.sock`), the audit log
(`audit.jsonl`) and the spend journal (`window.jsonl`). The journal is what
makes the per-period ceiling a bound — a restart replays it — so the directory
is never one the gated agent can write: the daemon refuses a directory that
group or others can write (a shared temp directory) and refuses to split the
three files across directories; the macOS sandbox profile denies the agent
every write in that directory (the Linux container mounts the socket alone);
and a journal with an entry that is not a time and two non-negative amounts
refuses the start.

Run it:

```sh
npx figaro-signer --policy deployments/signer-policy.11155111.json \
  --keystore ~/operator.keystore.json
#   or: --ledger [--hd-path "m/44'/60'/0'/0/0"]  (needs @ledgerhq/hw-transport-node-hid)
# socket, audit log and journal: ~/.figaro-signer/ (--dir <dir> to move them)
# passphrase: FIGARO_SIGNER_PASSPHRASE env, or the hidden prompt
```

Consume it — the account drops into the `WalletClient` the agent layer
already takes; the agent's code path is unchanged and the key is unreachable:

```ts
import os from "node:os";
import { socketSignerAccount } from "@figaro-protocol/sdk/signer";
import { createWalletClient, http } from "viem";

const account = socketSignerAccount({ socketPath: `${os.homedir()}/.figaro-signer/signer.sock`, address: operated });
const walletClient = createWalletClient({ account, chain, transport: http(rpcUrl) });
```

Which functions an operated wallet may call is stated once, in the SDK, by
the deployment record's key and the function name: `OPERATED_CALLS` (commit and
close on `figaroCore`; attest as seller or buyer on `attestationCoordinator`;
`swapAndCommit` on `witnessSwapAndCommitCoordinator`; register a key and take
its stake back on `keyRegistry`; register, update, request withdrawal and
withdraw on `membersRegistry`; `settleBatch` on `batchVerifier`) and
`SIGNING_DOMAINS` (`figaroCore`, `batchVerifier`). Each selector is computed
from the SDK's ABIs, never typed. A policy is that source paired with one
deployment record's addresses (`policyCallsFromRecord`), plus the token, the
chain id, the RPC, the egress and the ceilings, which are the owner's
(`sdk/scripts/signer-policy-from-record.mjs`):

```bash
node sdk/scripts/signer-policy-from-record.mjs .deployments/local.json > .deployments/signer-policy.31337.json
```

The policy's endpoint is `POLICY_RPC_URL`, else the previous policy's
(`PREVIOUS_POLICY`). `RPC_URL` serves only the devnet (chain 31337): on any
other chain the script stops and asks for `POLICY_RPC_URL`, since a deploy's
own endpoint may carry a provider key.

A reference policy for the live public deployment ships at
`deployments/signer-policy.11155111.json`. It is checked against the same
source and its deployment record (`checkPolicyCalls`): a record key the
deployment record holds whose selectors differ fails, and a record key it does
not hold is reported, since that deployment record changes only when the
contracts are deployed again:

```bash
node sdk/scripts/signer-policy-from-record.mjs --check deployments/signer-policy.11155111.json deployments/11155111.json
```

The public deploy wrappers write `deployments/signer-policy.<chainId>.json`
from the deployment record they wrote and this source, and replace the published one only
when the check passes (`write_signer_policy`, `scripts/deploy-common.sh`).

The host-shaped half (the sandbox wrapper carrying the policy's
`egress` allowlist) lives beside the agent prompts, not in this package.

### `@figaro-protocol/sdk/relay` — Your Own Relay

A process open on the batch path holds its bonds in `FigaroBatchVerifier` and
resolves only through a batch built on the state behind the verifier's root.
Every landed batch logs its whole operation stream, so anyone rebuilds that
state from the chain, and `settleBatch` takes a proof from anyone. The buyer
therefore needs no relay but its own: `proveAndSettle` starts the relay
program with `REBUILD_FROM_CHAIN=1`, submits the buyer's signed resolve to
it, waits for the verifier's `ProcessResolved` for that process, and stops
the relay.

```ts
import { proveAndSettle } from "@figaro-protocol/sdk/relay";

const settled = await proveAndSettle(
    {
        relayBinary: "/path/to/sequencer",    // the build whose guest the verifier pins
        rpcUrl,
        batchVerifier,                         // the record's batchVerifier
        submitterKey,                          // pays settleBatch's gas: the buyer's, or anyone's
        fromBlock: verifierDeploymentBlock,    // where the verifier's logs begin
        env: { SP1_PROVER: "network" },        // the prover; see prover/sequencer/README.md
    },
    // The buyer's EIP-712 signature over ResolveProcess(processId, runningTotal)
    // under the verifier's domain; or { walletAuthorization } for the wallet-code form.
    { processId, runningTotal, commitments, buyerSignature },
);
// settled.transactionHash, settled.blockNumber, settled.batchId
```

What it needs:
- **The relay program of the pinned guest.** The relay compares its guest
  fingerprint with the verifier's `programVKey()` at startup and refuses to
  start on any other; build it from the recipe that produced the verifier's
  key (`scripts/prover-box/README.md`).
- **A prover.** `SP1_PROVER` names it: a local CPU or GPU (a Groth16 wrap
  needs about 14 GB of memory), or the Succinct Prover Network, paid per proof
  by the requester. A devnet verifier accepts the mock prover.
- **The process's commitments**, as the buyer signed them, and the buyer's
  resolve in either form.

It rejects with the relay's own output when the relay cannot be started,
refuses to start or exits, when the relay dead-letters the resolve, when
another submitter's batch lands on the verifier after the relay rebuilt (call
it again: the new call rebuilds on the new root), or when nothing lands within
`timeoutMs` (ten minutes by default). The relay inherits the calling
process's environment beside `env`; the settings `proveAndSettle` names
itself override both. The relay is stopped and its temporary
state file deleted in every case.

## Projection: from Composed Clauses to the Hashed Agreement

An adopted process design's registered agreements ship their clause maps mostly
empty — an empty `{}` means the designer *selected* the clause but set no
fields, deferring them downstream (the seller at first use, the buyer at
checkout — `process.d.ts`). Turning a hydrated process design into the filled,
hashed `Agreement` that
`buildCommitment` signs is a **deterministic projection**: both parties, and any
second frontend, must reproduce it byte-exactly because its outputs are hashed
(`checkoutHash` — the merkle root the commitment signs; `processDesignHash` —
process design identity). The SDK now ships that projection (`dist/projection.d.ts`) —
you do not hand-assemble clauses.

**The SDK holds NO spec cache.** Every projection function takes a `SpecSource`
— the consumer's window onto the clause specs it loaded (the list of keys under the clause kind → IPFS):

```ts
import { parseClauseSpec } from "@figaro-protocol/sdk/clauses";
import { parseProjectionHints } from "@figaro-protocol/sdk";
import type { SpecSource, ProjectionSpecView } from "@figaro-protocol/sdk";

// Build a SpecSource from the raw spec JSON you fetched from the registry.
// A view is the parsed spec PLUS the `block` hints the reference tooling
// collects the data by — eleven: `design.article`, `design.scope`,
// `design.fills`, and `checkout.catalogueFills`, `checkout.profileFills`,
// `checkout.catalogueMeasures`, `checkout.pricedLines`, `checkout.derives`,
// `checkout.timeWindow`, `checkout.endpoints`, `checkout.dataSources` —
// that parseProjectionHints extracts (`ProjectionHints`). No
// fingerprint reads them: another frontend may collect the data differently,
// and both parties sign one checkoutHash either recomputes from the agreement
// alone. Everything else in `block` is presentation the SDK never reads. `design.fills` names
// the content fields the DESIGNER fills into the process design (the tailoring);
// the process design keeps those values and strips every other clause's to `{}`.
//
// `block.design.article` is normally your clause's own group name (free text:
// "coordination", "logistics", …). None changes what the parties sign: a
// spec that declares `"emptyAnchor": true` at its TOP level signs the empty
// anchor `{}`, whatever its article, and the sign gate refuses any other
// content for it; every other spec signs content validated over its fields.
// "attestations" marks a process log for presentation (specIsProcessLog),
// and three values are read by name:
//   "consent"            — the frontend's agreement review, shown before signing,
//                          lists the clause's values under a consent notice
//                          (frontend/components/runtime/AgreementReview.tsx)
//   "denomination"       — on a clause that binds the whole process design, its one
//                          designer-filled address-hex field is the token pin
//                          (specDenominationPinField): the sign gate refuses a
//                          commitment in another token, and fillDeployTimeCurrency
//                          fills the pin with a deployment's token where it is empty
//   "dispute-resolution" — the frontend's audit view reads the clause as the
//                          process's named forum (frontend/lib/semantic/
//                          processRecourse.ts)
// Registration is permanent and first-write-wins, so choose before you register.
//
// `warnProcessLogFillsTrap(view)` catches the one construction that
// contradicts itself: declaring `design.fills` or
// `checkout.catalogueFills`/`profileFills`/`catalogueMeasures`/`derives`
// (designer/catalog/profile content pins) on a spec that declares
// `emptyAnchor`. The pinned fill turns the signed `{}` into content, which
// `validateCommitmentAgreement` refuses for that clause. It's a WARNING, not a
// parse error, since the parser reads no `block`; `emptyAnchor` alone is
// correct for a process log (`figaro-merchant-process`,
// `figaro-courier-process` both declare it, with no fill list).
// `rawSpecsByKey` maps each clause key to the spec parsed from the bytes
// `anchorClauseSpec(bytes, clauseKey)` verified.
function makeSpecSource(rawSpecsByKey: Map<Hex, unknown>): SpecSource {
  const views = new Map<string, ProjectionSpecView>();
  for (const [clauseKey, raw] of rawSpecsByKey) {
    const parsed = parseClauseSpec(raw);
    if (!parsed.ok) throw new Error(parsed.errors[0].message);
    views.set(clauseKey.toLowerCase(), { ...parsed.spec, clauseKey, hints: parseProjectionHints(raw) });
  }
  return {
    // A clause is its key: every read names it.
    get: (clauseKey) => views.get(clauseKey.toLowerCase()),
    list: () => [...views.values()],
  };
}
```

`get` takes the clause KEY — the hash of the canonical spec without `block`, the key every
agreement leaf carries — and nothing reads a clause by name; a spec's
`clauseId` and `version` are labels. `list` returns every spec the source
surfaces, each with its `clauseKey`. Nothing folds from it: a NEW agreement
carries exactly the clauses the caller composed (`composeOrderAgreement`);
`buildProcessDesign` refuses an agreement composing no clause, and checkout adds no
clause.

A spec that is not (yet) loaded returns `undefined` from `get`, and the
projection degrades exactly as the registry-reading frontend does (no defaults
injected, validation skipped for that clause, field lookups fall back to
data-key presence). Consumers that need strictness gate on their cache being
warm before projecting.

**One order.** `buildOrderAgreement` takes the complete clause map
(`{ [clauseKey]: fieldValues }`), injects each spec's own declared-field defaults
for omitted fields (the SPEC speaks; the code injects nothing of its own), sorts
clauses deterministically, and returns the `Agreement` + its merkle-root
`checkoutHash`. A clause whose spec declares a private set carries a blinding
field (`"blinding": true`), drawn by the code that collects the party's data and
never by the builder: `withClauseBlinding(specs, clauseKey, data)` draws it,
over any value the data carries, once per draft; keep the result with the
draft, so every rebuild reproduces the same `checkoutHash`.
Once that value is drawn, the builder marks the private clause's entry with
`"dataHashFormat": 2` and the blinding field's name (`withPrivateFieldTree`),
and `hashClauseData` builds the clause's field tree from the entry alone: one
leaf per field, each under a blinding value of its own derived from the set's,
laid out by name, with the list of present names committed beside the root
(`clauseFieldTree`), so one field can be disclosed and checked without
the others (`discloseClauseField`, `verifyClauseFieldInAgreement`;
the manual's clauses page, https://figaroprotocol.com/docs/protocol/clauses/#one-field-of-a-private-set). A
public clause's entry carries no format and is hashed as its canonical JSON,
as is a private entry signed before the field tree. The gate refuses a
private clause's entry hashed as one set, and a format on a public one.
`assertAgreementSignable` is the single off-chain gate every
signature routes through — buyer sign, seller counter-sign, and the checkout's
pre-wallet check all call it, so no path signs an agreement whose clauses
violate their specs, whose denomination differs between the signed TERM
and the signed STRUCT, which drops a clause of the design the agreement's
provenance leaf names, whose designer values (`block.design.fills`) differ
from that design, or whose hash
mismatches its recomputed root (`validateCommitmentAgreement` is the
non-throwing form, returning `{ ok, issues }`). The design is the gate's
fifth argument: the hydrated process design the provenance names, which the caller
reads and verifies (`anchorProcessDesign` + `hydrateProcessDesign`), or `null` when it
read none — `null` refuses any agreement that names a design, so a design that
cannot be fetched or does not verify is never signed. The order carries every
clause of the design it names — its registered agreement's and those that bind the whole
process design — by key, and no clause beyond them: a clause the design does not compose
is refused whatever it carries; a clause dropped is refused, naming the clause
and the process design by slug and full hash. The gate refuses what it cannot read:
a clause whose spec is not in the `SpecSource` (a caller resolves every key
through the list of keys under the clause kind before gating — the frontend does, so a key the cache
had not warmed is read and a key no registry holds is never signed), and a
content-withheld clause (`dataHash` with no `data`) — a signer binds no leaf it
cannot read; `publicForm` withholds at the pin, after the signatures. A
clause whose spec declares `emptyAnchor` signs the empty anchor `{}` and
nothing else (`validateSignedContent`), whatever its article. A value the design sets
is the designer's and arrives unchanged; a design field the designer left
unset is a party's to fill. The gate takes the commitment being signed: the
token and the payment are its fields alone, no clause restates them (a clause
carrying `payment` or `currency` beside its declared fields is refused by its
own spec), and where the process design composes a denomination pin the gate
asserts that the pin equals the commitment's token. The negative half matters just as much: `buildOrderAgreement`
itself validates NOTHING — it is pure projection (apply spec defaults, sort,
hash) — so a caller that builds an agreement and skips `assertAgreementSignable`
can still produce a signable-looking object with content that violates its own
clause specs.

```ts
import { buildOrderAgreement, assertAgreementSignable, readPricedLines } from "@figaro-protocol/sdk";

// clauses: clauseKey → field values (design-time ∪ runtime fill). Each clause
// reads the spec its key names.
const { agreement, checkoutHash } = buildOrderAgreement(buyer, seller, clauses, specs);
// The 4th argument is the commitment being signed (the gate reads its token
// against any composed denomination pin). The 5th is the hydrated process design the agreement's provenance names (null
// for an agreement naming none). The last argument is the label used in the error.
assertAgreementSignable(agreement, checkoutHash, specs, commitment, hydrated, "checkout"); // throws on any validation issue

// Read the committed lines by the spec's MARK (`block.checkout.pricedLines`),
// never by clause id or field name — any registered clause whose spec marks
// priced lines participates, one entry per such clause.
const priced = readPricedLines(agreement.clauses, specs); // [{ clause, lines: [{ itemId, name, quantity, unitPrice }] }]
```

## Registered agreements — compose, register, hydrate, prove

Three design-time objects are kept apart, each under its own kind in the one list of keys. A
**clause** is its spec (the list of keys' clause entries, keyed by the hash of the canonical
spec without its `block`). A **registered agreement** is the design of an agreement: a merkle
tree of clauses, value-free, with the designer's fills and no topology, since who
follows whom is the process design entry's `follows` — keyed by
`agreementHashOf(composed)` = the merkle root over one leaf per composed clause
(`buildRegisteredClauseInclusionProof` proves a clause's membership)
(the list of keys' agreement entries, `KEY_REGISTRY_ABI`). A **process design** is ordered
agreements, each binding a registered agreement by key and carrying the
agreement's own fills and its own `follows` (the `["agreement-<j>", …]`
labels of the entries it follows), plus the terms that bind the whole process design; its `processDesignHash` is
the MERKLE ROOT over one leaf per agreement (key = the agreement hash, bytes =
canonical `{"agreement":i,"clauses":{…},"follows":[…]}`) and one process clauses leaf (key
`PROCESS_CLAUSES_LEAF_KEY`, bytes = canonical `processClauses`, present only
when any is composed), built with the process design tree's own leaf convention,
`computeProcessLeaf(key, dataHash) = keccak256(keccak256(PROCESS_LEAF_DOMAIN ‖ key ‖ dataHash))`
with `PROCESS_LEAF_DOMAIN = keccak256("figaro-process-design-leaf")` (the agreement format's
leaf carries no domain, so the two trees never share a shape; the list of keys' process design entries). Membership of an agreement in a process design is a merkle
proof (`buildAgreementInclusionProof`). `PROVENANCE_LEAF_KEY` and
`PROCESS_CLAUSES_LEAF_KEY` are format keys, never an agreement hash
(`assertNotReservedKey`).

```ts
import {
  buildProcessDesign, serializeProcessDesign, agreementHashOf, canonicalize,
  KEY_REGISTRY_ABI, AGREEMENT_KIND,
} from "@figaro-protocol/sdk";

// DESIGN: per canvas order either bind a registered agreement as is
// (`registeredByOrderId`, the hydrated document) or compose clauses (`clausesByOrderId`),
// which become a NEW agreement carrying exactly those clauses.
const { assembly, agreements } = buildProcessDesign({
  name, orders, clausesByOrderId, registeredByOrderId, processClauses, specs,
});
// `agreements` holds only the newly composed ones: pin each as canonical JSON
// and register it (one stake each; a key already registered is skipped).
for (const [agreementHash, composed] of Object.entries(agreements)) {
  const [, registeredAt] = await publicClient.readContract({
    address: addresses.keyRegistry!, abi: KEY_REGISTRY_ABI, functionName: "bindings", args: [AGREEMENT_KIND, agreementHash],
  });
  if (registeredAt !== 0n) continue;
  const contentURI = await pin(canonicalize({ name: "Delivery leg", ...composed })); // editorial prose is outside the key
  await walletClient.writeContract({
    address: addresses.keyRegistry!, abi: KEY_REGISTRY_ABI, functionName: "register",
    args: [AGREEMENT_KIND, agreementHash, contentURI], value: deposit,
  });
}
// Then the process design, keyed by its root.
const { json, processDesignHash } = serializeProcessDesign(assembly);
```

Readers go the other way. `parseAgreementRegistryLogs` and
`fetchDiscoveryEvents` (with `addresses.keyRegistry`, mapped from the
deployment file's `"keyRegistry"` by `addressesFromDeploymentRecord`, read under `AGREEMENT_KIND`) fold the family into
`DiscoveryGraph`: `getAgreements()` is the LIVE set a drawer offers for a new
composition, and `getAgreementBinding(key)` is the binding whatever its stake —
a binding is never cleared, so a process design composed from a withdrawn agreement
keeps hydrating.

```ts
import { anchorProcessDesign, hydrateProcessDesign, agreementClauses, buildAgreementInclusionProof } from "@figaro-protocol/sdk";

const anchored = anchorProcessDesign(JSON.parse(assemblyText, strippingReviver), registered.processDesignHash);
const assembly = anchored && await hydrateProcessDesign(anchored, async (agreementHash) => {
  const binding = graph.getAgreementBinding(agreementHash);
  return binding ? fetchText(binding.contentURI) : null;   // anchorRegisteredAgreement checks it
});
if (!assembly) { /* absence: the process design is not offered */ }
// What agreement i instantiates: its registered agreement, the agreement's fills over it.
const clauses = agreementClauses(assembly, assembly.assembly.agreements[i]);
// Its membership under the root. A reward claim carries none of this: it carries
// the provenance leaf's proof under the first order's signed checkoutHash
// (buildProvenanceInclusionProof, which buildUsageClaim calls).
const { leaf, proof, agreementContentHash } = buildAgreementInclusionProof(assembly.assembly, i);
```

`composeAuthoredAgreement(doc, specs)`, `composeAuthoredAgreements(docsByName, specs)` and `composeAuthoredProcessDesign(doc, agreementsByName, specs)`
are the SEED-TIME derivation for the reference set written by hand: an agreement file (`agreements/*.json`, clause names with the
designer's fills) resolves its names (`resolveAuthoredClauseKeys`) and composes
through the one composition rule (`composeOrderAgreement`: the scope check, the
value-free rule, at least one clause) into the document the seeding pins and its
key (`composeAuthoredAgreements` composes a whole set by name); a process design file (agreements naming the written agreements they bind
and carrying their own `follows`) binds each named agreement's hash
and carries the written `follows` on each entry, returning each DISTINCT
agreement once beside the process design. Neither runs on a read path. Each document's published shape is its JSON Schema,
`src/agreement.schema.json` and `src/process-design.schema.json`, held to the composer and the builder by
`tests/documents/schema-conformance.test.ts`.

A process design's document carries the designer's own words beside the
composition: `name`, `summary`, `description`, `faq`, and an image,
`imageURI` (a content-addressed locator, `ipfs://<cid>`, as a member's
`logoURI` is) with `imageAlt`, the designer's words for a reader who cannot
see it. All are optional, and none is part of `processDesignHashOf`: adding,
changing or removing the image never changes the key, so a design already
registered keeps its key when its document is pinned again with an image.
The image is presentation: nothing on the chain reads it, and a reader may
show it or ignore it. A document that names no image has none; a reader
supplies no picture in its place. `buildProcessDesign` and
`composeAuthoredProcessDesign` carry both fields into the document.

## From Adopted Process Design to Signed Agreement — the ONE walk

Every consumer that turns a process design into `FigaroCore` orders — an agent originating a
chain (`@figaro-protocol/sdk/agent` `buildChainOffers`), a checkout realizing a bound
process design, a designer displaying a draft — performs the same walk: order the
agreements so parents precede children, detect the root, replace
design-local parent ids with real EIP-712 order hashes, accumulate cumulative
value, and derive each order's hash and the process id from the root.
`reconstructOrdersFromProcessDesign` (`dist/reconstructOrders.d.ts`) is that walk's
single home; do not hand-assemble clauses order-by-order. It takes a
`HydratedProcessDesign` — the process design beside each of its agreements as registered
agreement — and each order's clauses are the terms that bind the whole process design plus
`agreementClauses` (the registered agreement's, with the agreement's fills over
them). Checkout fills values and writes each order's topology leaf
(`Agreement.follows`, the order hashes of the orders it follows, `[]` for the
root) from the entry's `follows`; it never adds or drops a clause.

**Who fills what**: the designer selected the clauses and wrote any
`design.fills` values (the tailoring); the seller filled profile/catalog
master data at first use (`checkout.profileFills` / `checkout.catalogueFills`,
folded at checkout); the buyer fills the remaining checkout values here as
per-node `overrides` — the buyer owns every content field named in no fills
list, and `fillBuyerFields` writes its values there by the field each spec
declares, addressed by clause key where two clauses of an order declare one name. The SDK never fabricates a
signature — the caller signs each node's `typedData` (per node via `onOrder`).

```ts
import {
  reconstructOrdersFromProcessDesign, planProcessOrders, fillPricedLines, specPricedLines,
  readChainTimestamp, computeDeadline,
} from "@figaro-protocol/sdk";

// The order's lines as an override: written into the composed clause whose
// spec MARKS its priced lines (`block.checkout.pricedLines`), under the field
// the mark names. Empty for an order whose clause bag holds no such clause.
const linesOverride = (clauses, lineItems) => {
  const priced = fillPricedLines(clauses, specs, lineItems);
  return Object.fromEntries(Object.keys(clauses).flatMap((key) => {
    const spec = specs.get(key);
    const mark = priced[key] !== clauses[key] && spec ? specPricedLines(spec) : undefined;
    return mark ? [[key, { [mark.field]: priced[key][mark.field] }]] : [];
  }));
};

// 1. Hydrate the adopted process design (the section above): `assembly` is a
//    HydratedProcessDesign — the anchored process design beside each agreement's
//    registered agreement, each verified against its key.

// PURE STRUCTURE for display (no parties, values, or signatures): commit-ordered
// nodes with their clause bags (keyed by clause key) + local parent edges.
const planned = planProcessOrders(assembly);

// 2. The full realization. `specs` present ⇒ checkout semantics (spec-default
//    projection via buildOrderAgreement, process-log clauses stay empty
//    anchors); omit it for the raw override-merge (agent-origination semantics).
//    Commits MUST be submitted in the returned order — root first — so the
//    FigaroCore sees a consistent running cumulative total.
const orders = await reconstructOrdersFromProcessDesign(assembly, {
  buyer, currency, chainId, core: addresses.core, specs,
  // Chain time, never the host clock: every commitment carries this deadline.
  deadline: computeDeadline(await readChainTimestamp(client)),
  // One ReconstructNodeSpec per agreement: who sells it, what it pays, and
  // the per-clause checkout values (keyed by clause key — the SDK names none).
  nodes: (node) => ({
    seller: sellerFor(node.nodeId),
    payment: paymentFor(node.nodeId),
    // The token is the commitment's `currency` param above and the payment
    // is `payment` here: neither enters a clause. A pinned process design's token
    // comes from its denomination clause (`readUtilityTokenPin` resolves it);
    // otherwise it is the buyer's pick from the seller's accepted tokens,
    // else the seller's default. Where the design composes a clause whose
    // spec marks priced lines, the lines go there. The override names only a
    // clause the order's bag holds: an override adds its key to the order,
    // and the sign gate refuses an order carrying a clause its design does
    // not compose.
    overrides: linesOverride(node.clauses, lineItems),
  }),
  // Per-node seam, invoked in commit order as each order is realized — sign,
  // pin the party-private agreement, share, or compose here. SHARING is
  // out-of-band by design: hand the counterparty the pinned agreement URI +
  // the signed commitment over any channel you both reach (the handoff
  // coordination channel, a link, a QR); whoever ends up holding both
  // signatures may broadcast the commit — FigaroCore checks signatures,
  // never the sender.
  onOrder: async (order) => {
    const buyerSig = await buyerWallet.signTypedData(order.typedData);
    // order.isRoot ⇒ processId ZERO on the signed struct (FigaroCore derives it);
    // sub-orders carry the root's derived processId and their parents' REAL
    // order hashes. order.runningTotal is the running total AFTER this order.
    // Pin order.agreement (party-private evidence, referenced on-chain by hash),
    // collect the seller counter-signature, then commit (see @figaro-protocol/sdk/agent).
  },
});
```

Every realized order carries `agreement.provenance` — `{ agreementHash,
processDesignHash }`: the registered agreement its agreement binds and the
process design's own `processDesignHashOf`, the agreement format's reserved
provenance leaf (`PROVENANCE_LEAF_KEY`, the keccak256 of
`"figaro-agreement-provenance"`; its committed bytes are
`{"agreementHash":"0x<lowercase hex>","processDesignHash":"0x<lowercase hex>"}`).
It is a leaf of the agreement, never a clause: no spec declares it,
and the walk writes it on every order, with or without `specs`. An agreement
already naming a different key or hash is refused before hashing. The leaf is
what `UsageCounter.recordUse` reproduces and proves on a process's first order
to attribute the process to its process design, and what the buyer attests
while the process is open (`provenanceLeafAttestation`).

For a single order outside a process design, use `buildOrderAgreement` (above) directly and
feed its `checkoutHash` into `buildCommitment` as in the `@figaro-protocol/sdk` entry
point; it names no process design, so it carries no provenance leaf. The empty
agreement hashes to `bytes32(0)`; there is no separate "root" object — the
`checkoutHash` IS the merkle root over the clause leaves, the topology leaf and
the provenance leaf.

## Checkout Planning

Buyer-side checkout planning — the fill-where-composed clause writers, the
sub-order seller plan, live contributor pricing, and the open rate-quantity
registry — are root exports (`dist/checkoutPlan.d.ts`). Everything here shapes
COMMITTED bytes (agreement clauses the merkle root hashes) or the payment
figures the commitments sign, so a second frontend must reproduce it exactly. **No
clause and no field is ever named**: clauses are found by what their specs
declare in `block` (`checkout.pricedLines`, `checkout.derives`,
`checkout.catalogueFills`, `checkout.profileFills`, `checkout.catalogueMeasures`,
and the denomination pin's shape) through the caller's `SpecSource` — a fill whose clause isn't
composed is a no-op, so the same call serves the root and every sub-order.

```ts
import {
  fillPricedLines, fillDerivedClauses,
  fillCatalogueMeasures, missingCatalogueMeasures, fillClassClauses,
  fillProfileClauses, fillCheckoutDerivations, registerCheckoutDerivation, planSubOrderSellers, resolveSubOrderPricing, profileValuesFor,
  registerRateQuantitySource, getRateQuantityResolver, topologicalOrder,
} from "@figaro-protocol/sdk";
```

- **Clause fills** (by what the spec declares): `fillPricedLines` (the order's lines, where a clause whose spec marks priced lines is composed, written in the item shape the mark names; the payment and the token stay in the commitment), and the
  fills `fillDerivedClauses` folds together — `fillCatalogueMeasures` (each
  field a spec declares in `block.checkout.catalogueMeasures`, read from the
  declared field of each line's `catalogItem`: summed × quantity, or taken from
  a one-unit order; a measure the items do not supply stays missing, and
  `missingCatalogueMeasures` names the required ones so the surface refuses the
  order), `fillClassClauses` (catalog-filled freight-class/hazmat/…),
  `fillProfileClauses` (the seller's profile-filled master data — dimweight's
  divisor, a declared credential id — restricted to each spec's declared
  `block.checkout.profileFills` subset, with the registered agreement's committed terms winning),
  and `fillCheckoutDerivations` (each field a spec declares in
  `block.checkout.derives`, computed by the named rule of an open registry,
  `registerCheckoutDerivation`, over its declared inputs: a field of the same
  clause or a catalog measure; the reference rule `dimensional-weight` bills
  `max(gross, volumetric)`).
- **Sub-order sellers**: `planSubOrderSellers({ hydratedAssembly, coSellerBindings })`
  topologically orders the non-root agreements and resolves each one's seller
  from the adopting seller's co-seller bindings (matched against the order
  agreement's own clauses, `agreementClauses`) via a per-clause binding cursor — a clause shared by sibling orders
  draws distinct wallets by commit order, so the ordering must match the
  checkout's commit order (throws on a cyclic topology; `topologicalOrder` is the
  underlying pure math). `seller` is `null` when no counterparty is bound;
  `itemId` is the item the binding names for that seller (`itemIds`), or `null`.
- **Pricing**: `resolveSubOrderPricing` prices a sub-order from its contributor's
  OWN catalog — the named `itemId` when given, else the first available item; a
  named item the catalog no longer offers yields payment `0n` with
  `issue: "named-item-not-offered"`, which the surface refuses; an item whose
  `price` is not in the amount grammar (`isDecimalAmountString`) or carries more fraction digits than the token's decimals yields
  `issue: "unpriceable-price"`, never a rounded price
  (`billedQuantity × unitPrice = payment` always holds, so the
  committed line item replays the payment with no reference back to the mutable
  catalog); `profileValuesFor` looks up a seller's profile-filled clause
  values for the profile fold.
- **Open rate-quantity registry**: `registerRateQuantitySource(source, resolver)`
  / `getRateQuantityResolver(source)` — a `pricingPolicy: "rate"` item resolves
  its billed quantity through this last-write-wins registry (shipped tenants:
  `checkout-quantity` = the buyer enters units; `order-geodistance` = the
  great-circle distance in km between the centroids of the order's two committed
  geohash endpoints; `booking-window` = the hours between the two instants of
  the order's committed window). A routed-distance
  composition registers a new tenant without touching checkout code.
  `order-geodistance` reads the two fields a clause's spec marks in
  `block.checkout.endpoints` (`from`, `to`), never fields found by their shape,
  a field name or a clause id. Each marked field names a declared sibling in
  `formatFromField`, and that sibling's committed value must be `geohash`. The
  distance is read only when exactly one composed clause marks its endpoints.
  In every other case the quantity is unresolvable and the item is not priced.
  `booking-window` reads the start and the end a clause's spec marks in
  `block.checkout.timeWindow` (`start`, `end`). Both marked fields declare
  `format: "iso-datetime"`. The hours are read only when exactly one composed
  clause marks a window and its end is after its start. In every other case
  the quantity is unresolvable and the item is not priced. A clause with no
  mark yields no quantity, whatever its fields look like.

Signatures and the exact fold rules live in the `dist/checkoutPlan.d.ts`
docblocks — treat them as the contract; this list is the map, not the territory.

### Worked example — the fill pipeline in sequence

The fills above are always run in the SAME shape: start from a node's clause
map, run every fill its composed clauses declare, hand the result to
`reconstructOrdersFromProcessDesign` as that node's `overrides`. One node — root or
sub-order — looks like this:

```ts
import {
  reconstructOrdersFromProcessDesign, fillPricedLines, fillClassClauses,
  fillProfileClauses, profileValuesFor, readChainTimestamp, computeDeadline,
  type ProcessCheckoutLineItem, type PlannedProcessOrder,
} from "@figaro-protocol/sdk";

// Hardcoded here for brevity. Building `lineItems` from a fetched
// `MemberCatalogMetadata` item has no exported helper — there is no
// `catalogItemToLineItem` in the SDK — so do the mapping yourself:
// `id` → `itemId`, `price` (human decimal in the amount grammar of
// `isDecimalAmountString`: "180", "0.25", never "1,000"; the catalog parser
// refuses any other string) → `unitPrice` (smallest unit, exactly, via
// `listedPriceInSmallestUnit(item.price, tokenDecimals)`, which returns null
// for a fraction finer than the token's decimals: refuse that line rather than
// sign a rounded one, as viem's bare `parseUnits` would; see
// `CatalogItemMetadata.price`'s doc comment), `clauseValues` copied through UNCHANGED (same
// `{clauseKey: fieldValues}` shape `fillClassClauses` reads below), and the
// item itself as `catalogItem` (the declared catalog measures read from it).
const lineItems: ProcessCheckoutLineItem[] = [
  { itemId: "espresso", name: "Espresso", quantity: 2, unitPrice: "150000000000000000" },
];

await reconstructOrdersFromProcessDesign(assembly, {
  buyer, currency, chainId, core: addresses.core!, specs,
  deadline: computeDeadline(await readChainTimestamp(client)),
  nodes: (planned: PlannedProcessOrder) => {
    // `planned.clauses` is ALREADY the process-design-scope FOLD over the order
    // agreement's clauses: planProcessOrders (the walk
    // `reconstructOrdersFromProcessDesign` runs internally) merges
    // `assembly.processClauses` into `agreementClauses(assembly, entry)` before you
    // ever see it — start the fills from `planned.clauses`, never from a map
    // you build yourself.
    const filled = fillProfileClauses(
      fillClassClauses(
        fillPricedLines(planned.clauses, specs, lineItems),
        lineItems, specs,
      ),
      profileValuesFor(seller, memberCatalogs), specs,
    );
    // The provenance leaf is no fill: the walk writes agreement.provenance itself.
    return { seller, payment, overrides: filled };
  },
  onOrder: async (order) => { /* sign, pin, share — see "the ONE walk" above */ },
});
```

**The sequencing nuance the fold does NOT save you from.** Each fill above
finds its target clause by what its spec declares, searching only the keys of the map
you pass it (`composedClauseWhere`, `checkoutPlan.ts`) — it never reads
`assembly.processClauses` itself. So the fold's guarantee is scoped to
`planned.clauses`, not to whatever local map your own code builds. The moment
you have a reason to rebuild that map from the hydrated process design yourself, you
must re-apply the same fold by hand before running any fill:

```ts
const entry = assembly.assembly.agreements.find((a) => a.id === planned.nodeId)!;
const clauses = { ...assembly.assembly.processClauses, ...agreementClauses(assembly, entry) }; // ← the pre-merge
const filled = fillProfileClauses(clauses, profileValuesFor(seller, memberCatalogs), specs);
```

Skip the pre-merge and every fill finds no clause that binds the whole process design in
the agreement's clauses and silently no-ops for it. The clause is still PRESENT in
the signed agreement either way — the fold inside
`reconstructOrdersFromProcessDesign` guarantees that — but it arrives without the
values the fill writes.

## Member Profile + Catalog Documents

Two off-chain JSON documents describe a participant. Both are **off-chain SDK types** — their
types and strict parsers are exported from the ROOT `@figaro-protocol/sdk` (next to
`RegisteredMember` / `reconstructDiscovery`), so an integrator reading a
participant learns the shape from the SDK instead of the frontend bundle. Neither
document is bundled — each is pinned to IPFS and read at runtime.

The profile is ONE document for every participant — there is no buyer half and no
seller half. It is already split on stable↔volatile (identity envelope here, the
volatile item list behind `catalogURI`); a buyer/seller split would be a second,
crossing axis, and the fields it would divide (`acceptedTokens`, `catalogURI`,
location, branding) serve either side unchanged. Registering is how a wallet
PUBLISHES, never how it QUALIFIES — transacting through the Core needs no
registration at all.

- **Profile** (`MemberProfileMetadata`) — the stable identity envelope pinned at
  `MembersRegistry.metadataURI`. `name` is the ONLY required field; everything
  else is optional (`subjectAddress`, `description`, `specialty`, `location`,
  `branding`, `assets`, `acceptedTokens`, `defaultTokenAddress`,
  `profileClauseValues`, `processBindings`, `buyerProcessDesigns`,
  `services`, `handoffSealingKey`, and `catalogURI` — the pointer to the
  catalog). Token
  acceptance is an identity declaration, not a market position. Carries no
  role / archetype / category taxonomy — what a seller does is inferred from the
  catalog.
  - `subjectAddress` is the wallet the profile speaks for. Optional in the
    on-chain-pinned shape because the registry already binds wallet →
    `metadataURI`, so a solitary document need not repeat it — but stamp it
    anyway: the moment profiles are materialized side by side (an indexer's
    array, a fixture file, a catalog joined to its profile) it is the only
    join key, and `MemberCatalogMetadata` REQUIRES its own. Treat it as
    non-clearable once set; a patch that drops it silently orphans the
    document.
  - `processBindings` is an array of `ProcessBindingRecord` — one entry per
    process design the wallet sells through, each
    `{ bindingId, subjectAddress, processDesignHash, coSellerBindings?, paths? }`.
    `processDesignHash` is the bound process design's full key in the list of keys — the
    same identity a `buyerProcessDesigns` entry and an agreement's provenance leaf
    carry; a slug shown anywhere is derived from it (`deriveProcessDesignSlug`),
    never stored. A seller accepts an order only under a process design this list
    binds (`checkSellerBindsProcess`), and every seller in a process must have
    bound it, the designated sub-order co-sellers included. Each
    `coSellerBindings` entry is `{ clauseKey, addresses[], itemIds? }`: the wallets the
    seller designates for a sub-order carrying that process clause (e.g. a
    courier-process clause → the courier wallets checkout fills the courier
    sub-order from; order is significant — checkout takes the first reachable, or
    surfaces the list). Without this field the cart has nowhere to read a
    sub-order co-seller's wallet from. `itemIds` optionally names, per designated
    wallet, ONE item id in that wallet's own catalog, keyed by the wallet's
    address lowercased; the parser refuses a key that is not one of `addresses`.
    Item ids are unique only inside one member's catalog, so an id is read
    against the keyed wallet's catalog alone. Checkout prices that co-seller's
    sub-order from the named item and refuses the order when the catalog no
    longer offers it (deleted, re-added under a new id, or marked unavailable);
    a wallet with no entry prices from its first available item. The seller's ROLE in the process design is
    event-derived, never declared here. `paths` lists the paths the seller
    accepts an order of the process design on, `"direct"` (`FigaroCore`) and
    `"batch"` (`FigaroBatchVerifier`, through a relay); absent, the direct
    path alone (`acceptedPaths(profile, processDesignHash)`). The parser keeps
    each known path once and leaves out a path it does not know. Given the
    order's path, `checkSellerBindsProcess` refuses an order on a path the
    binding does not accept.
  - `services` is an open set of endpoints keyed by transport (the ERC-8004
    shape: `mcp`, `a2a`, `rest`, `did`, `ens`, or any key the member names),
    with a free list of `capabilities` beside it; `projectAgentServices`
    reads both and says whether the member is `reachable`. It declares
    reachability, never what kind of actor stands behind the wallet: a wallet
    with no endpoints is unreachable for inbound offers, not human. A `did`
    entry is a `did:web` identifier, resolved to
    `https://<domain>/.well-known/did.json` (or `/<path>/did.json` for a
    `did:web:<domain>:<path>`) by `resolveDidWeb`; its verification method
    binds the wallet as a CAIP-10 `blockchainAccountId`,
    `eip155:<chainId>:<address>` (`didDocumentMatchesAddress`), and its
    service entries of type `MCPEndpoint` or `A2AEndpoint` are read with
    `extractServiceEndpoints` (`buildSellerDidDocument` writes one). The key
    `relay` (`RELAY_SERVICE_KEY`) names a relay for the batch path, read with
    `profileRelayUrl`: a URL, never a verdict. Check it against the chain
    (§ "The relay wire") before you send it anything.
  - `handoffSealingKey` is `MemberSealingKey`, `{ scheme, publicKeyHex, signature }`:
    the public key an order is sealed to (`@figaro-protocol/sdk/handoff`,
    § "Runtime Handoff Wire Protocol"), under the member wallet's signature
    (`signedSealingKey`), read and checked with `profileSealingKey`. The
    strict parser throws and the lenient one returns null on a malformed key
    or signature of the scheme `figaro:sealed-message:v1`; a key of an
    unknown scheme is dropped. The manual's data page
    (https://figaroprotocol.com/docs/protocol/data/#sealed-content-the-sdks-convention)
    states the key's format, the SDK's convention, and what ties it to its wallet: the
    signature, which every sealing step checks, and the registry event and
    the content-address check, which find the latest profile and are the
    reader's work.
  - `branding` is `MemberBrandingMetadata`: `logoURI`, and the member's
    cover image, `coverImageURI` with `coverImageAlt` (the member's words for
    a reader who cannot see it). Each is optional and a locator as
    `logoURI` is; the parser refuses one that is not a string. A profile that
    names no cover has none, and a reader supplies no picture in its place.
  - `buyerProcessDesigns` is an array of `BuyerProcessSubscription` — the buyer's
    process design SUBSCRIPTIONS, `{ processDesignHash }` each: which registered
    process designs this member buys through and monetizes data from.
    Independent of `processBindings` (the seller's list — a wallet does not
    buy through the process designs it sells through); subscribing is the buyer's
    verb, binding stays the seller's.
- **Catalog** (`MemberCatalogMetadata`) — the volatile item list pinned at
  `profile.catalogURI`. Required: `subjectAddress`, `items[]`, `version` — and
  `version` is a **string** (`"1"`, never `1`): `parseMemberCatalogDocument`
  throws `…version must be a string.` on a number rather than coercing it.
  Each item requires `id`, `name`, `price`, `available`; optional are
  `description`, `category`, `image`, physical measures (`massGrams`,
  `volumeMl`, `lengthMm`/`widthMm`/`heightMm`), rate pricing
  (`pricingPolicy: "fixed" | "rate"`, `rateUnit`, `rateQuantitySource`), and
  the catalog-sourced `clauseValues` map. Split off the profile so an item
  edit re-pins one small JSON, not the whole identity envelope.

```ts
import {
  reconstructDiscovery,
  parseMemberProfileDocument,       // throws on malformed input
  tryParseMemberProfileDocument,    // returns null on malformed input
  parseMemberCatalogDocument,
  projectAgentServices,             // pull ERC-8004 agent endpoints from a profile
} from "@figaro-protocol/sdk";
import type { MemberProfileMetadata, MemberCatalogMetadata } from "@figaro-protocol/sdk";

// 1. Discovery hands you the metadataURI for each registered seller.
const graph = reconstructDiscovery(events);
// → RegisteredMember { member, metadataURI } — the wallet field is `.member`,
// NOT `.seller` (a member is any registered wallet; the role is event-derived
// elsewhere, never a stored field on this record).
const registeredMember = graph.getMembers()[0];

// 2. Fetch + parse the profile document (IPFS/HTTP fetch is yours to make).
const profileJson = await (await fetch(gateway(registeredMember.metadataURI))).json();
const profile: MemberProfileMetadata = parseMemberProfileDocument(profileJson);
const { reachable, services } = projectAgentServices(profileJson);

// 3. Follow catalogURI to the item list.
if (profile.catalogURI) {
  const catJson = await (await fetch(gateway(profile.catalogURI))).json();
  const catalog: MemberCatalogMetadata = parseMemberCatalogDocument(catJson);
}
```

**Publish flow (write side).** Build a document, validate it by round-tripping
it through the strict parser, pin it, then anchor the URI on-chain:

```ts
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";

const doc: MemberProfileMetadata = { name: "Bob Pizza", catalogURI: "ipfs://Qm…" };
parseMemberProfileDocument(doc);                 // throws if malformed — validate before pinning
const metadataURI = await pinJSON(doc);          // your IPFS pin → "ipfs://…"

// First registration (payable — sends the registration deposit):
//   MembersRegistry.register(metadataURI)
// Subsequent profile edits (re-pin, then point the registry at the new URI):
//   MembersRegistry.updateProfile(metadataURI)
```

**Raw call signatures for the list of keys** (for `cast send` /
direct-ABI callers — the exact parameter types are the function's identity, so
a mistyped one reverts with an opaque selector mismatch, not a friendly error).
One contract, `KeyRegistry`, at one address; every call names the kind:

```solidity
// KeyRegistry — cast selector: register(bytes32,bytes32,string)
// kind = CLAUSE_KIND:          key = computeClauseKey(spec), keccak256 of the canonical spec without its block.
// kind = AGREEMENT_KIND:       key = agreementHashOf(the document pinned at contentURI).
// kind = PROCESS_DESIGN_KIND:  key = processDesignHashOf(the document pinned at contentURI).
function register(bytes32 kind, bytes32 key, string calldata contentURI) external payable
// KeyRegistry — cast selector: withdrawDeposit(bytes32,bytes32)
function withdrawDeposit(bytes32 kind, bytes32 key) external
```

The kinds key by content: `clauseKey` is the hash of the canonical
spec without its `block`, `agreementHash` the merkle root over an agreement's composed clauses,
`processDesignHash` the merkle root of the composition; none takes a name or
a version. The registering calls are `payable`; `msg.value` must equal
`registrationDeposit()` exactly.

**Both registries take a reclaimable stake.** `MembersRegistry`
and the list of keys each require a `registrationDeposit` on
the registering call (`register`, `payable` on both contracts) — a stake no party can seize, and `msg.value`
must equal it EXACTLY (there is no sweep). The amount is a deploy-time immutable;
read it from the contract's `registrationDeposit()` view rather than hardcoding a
figure. Clause, agreement and process design stakes come back in one call —
`withdrawDeposit(kind, key)`, which de-surfaces the entry while
leaving the binding permanent, because orders already committed against them still
resolve.

**A member's stake comes back in TWO calls**, and the split is load-bearing:

```ts
// 1. Leave the surface. Takes effect immediately: the dedup guard clears, the
//    member disappears from discovery, and the wallet may register again at once.
//    MembersRegistry.requestWithdrawal()
// 2. Take the stake back, once `withdrawalCooldown` seconds have passed.
//    MembersRegistry.withdraw()          // reverts CooldownActive(releaseAt) before then
```

Read the schedule from `withdrawalCooldown()`, `pendingDeposit(member)` and
`releaseAt(member)`. The cooldown is what makes the stake a real Sybil price:
without it one stake is recycled through identity after identity, so fabricating
sellers costs no capital at all. De-surfacing and release are deliberately
different moments — nobody is held on a surface they asked to leave, while the
capital stays committed. **Anything tracking who is currently surfaced must fold
`MemberWithdrawalRequested`, not `MemberWithdrawn`**; the latter is the release event and can arrive a whole cooldown later. `reconstructDiscovery` already does.

**Reading a binding.** `KeyRegistry.bindings(kind, key)` returns
the tuple `(address registeredBy, uint64 registeredAt, bool depositWithdrawn, string contentURI)`.
The existence check is `registeredAt != 0`, NOT the bool: after a normal registration
`depositWithdrawn` is `false` and stays false while the stake is still locked (the
surfaced state) — it flips to `true` only once the registering wallet reclaims the stake. So a
freshly registered process design correctly reads `depositWithdrawn == false`; that false is
"stake still held," not "registration failed."

A clause entry's binding is the same struct, surfaced to the SDK as
`RegisteredClause.registeredBy` — the list names the registering wallet
`registeredBy` for every kind (one role, one name). Only entries of the
process design kind are read by the designer rewards: `RpgfMinter._isDesigner`
treats one as a process design's designer of record.

The catalog follows the same shape: `parseMemberCatalogDocument(cat)` →
`pinJSON(cat)` → set the resulting URI as the profile's `catalogURI` and
`updateProfile`, which emits a new `metadataURI` for the wallet; the latest
event of either kind is the current profile. The edge lasts while the stake is
live: `requestWithdrawal` ends it at once, and the wallet may `register` again
with a new profile (`src/registries/MembersRegistry.sol:164-205`).

There is no on-chain getter for a profile — `MembersRegistry` exposes
`register`/`updateProfile`/`requestWithdrawal`/`withdraw` and no view returning a
member's current `metadataURI`, by design (state is event-derived; discovery
reconstructs it). `registered(member)` answers only whether the stake is live.
The event log is the read path: verify an update landed by re-running discovery
(`reconstructDiscovery(await fetchDiscoveryEvents(client, addresses, 0n))`).

## Data products — sell, deliver, verify, stream

A data sale is not a special mode of the protocol. It is an **ordinary bonded
order whose value-added IS access to data** — so everything above applies
unchanged: the same 2× bonds, the same bilateral signature, the same atomic
resolve. What is specific is which clauses the order composes, and one property
that falls out of the merkle commitment: the data a buyer receives is
**self-authenticating** — each disclosed clause verifies against a chain fact,
so provenance never rests on the seller's word.

Four moments below. The clause ids named are **worked examples of an open set**,
never a fixed corpus: a designer can compose different clauses for the same
trade, so read a clause's role from the mark its spec declares, never from a
clause id or a field's name. The processes whose data a clause grants access
to are the field its spec marks in `block.checkout.dataSources`
(`figaro-data-license` marks `sourceProcesses`), read with `readDataSources`.

### 1. SELL — the data product is a catalog item

A data product is an ordinary item in the seller's own catalog, sold through an
process design that composes the data clauses. Nothing about it lives on the profile:
WHAT is sold and on WHICH terms are the data-license clause's own fields, filled
on the item's `clauseValues` (the clause declares them catalog-filled, so the
checkout folds them into the agreement both parties sign); the price is the
ordinary `price` / `pricingPolicy` every item carries.

```ts
import { parseMemberCatalogDocument } from "@figaro-protocol/sdk";

const catalog = {
  subjectAddress: me, version: "1",
  items: [{
    id: "telemetry-2026q3", name: "Flight telemetry — 2026 Q3",
    price: "50", available: true,              // HUMAN DECIMAL, like every item
    clauseValues: {                             // the SALE's catalog-filled terms, by clause key
      [licenseKey]: {
        licenseScope: "Flight telemetry — 2026 Q3 survey window",
        access: "stream", redistribution: "prohibited",
        sourceProcesses: [processIdA, processIdB],
      },
    },
  }],
};
parseMemberCatalogDocument(catalog);            // validate BEFORE pinning — it throws on malformed input
// …then pin + updateProfile exactly as the publish flow above does.
```

A wallet sells data it co-produced as a seller or as a buyer the same way: the
item names the source processes in the license clause, whichever side it held.

### 2. COMPOSE — the sale is an order like any other

The sale composes, typically, the line-items clause, a license clause and a
hand-off clause; where the subject is **this process's own** co-produced data
rather than someone else's, a data-terms clause composes into that process
instead, fixing the disclosure regime the parties co-sign.

```ts
// The lines are written by the line-items clause's mark (`fillPricedLines`),
// under the field its spec names; the price is the commitment's payment.
const clauses = fillPricedLines({
  // Keyed by clause key — the keys of the specs your SpecSource holds.
  [commerceKey]: {},                   // the clause whose spec marks priced lines
  [licenseKey]:  {
    licenseScope:   "Flight telemetry — 2026 Q3 survey window",
    purpose:        "internal analytics only; model training excluded",
    access:         "stream",          // or "snapshot" — §4
    redistribution: "prohibited",      // co-signed evidence, not an on-chain block
    sourceProcesses: [processIdA, processIdB],  // the provenance anchors — §3
  },
  [handoffKey]:  { contentHandoff: ["encrypted-transfer"] },
}, specs, lineItems);
const { agreement, checkoutHash } = buildOrderAgreement(buyer, seller, clauses, specs);
assertAgreementSignable(agreement, checkoutHash, specs, commitment, hydrated, "data sale");

// The buyer signs only over sources that have RESOLVED: the leaf authenticates
// only against a resolved source, since a source still open can take
// attestations after the sale commits, and commit reads no process but its own.
// Read the ids off the agreement through the data-sources mark, then ask the chain.
const sourceIds = readDataSources(agreement.clauses, specs).flatMap((r) => r.sources);
const open = (await fetchProcessesResolved(
  client, addresses, sourceIds, BigInt(record.deploymentBlock)))
  .filter((s) => !s.resolved);
if (open.length > 0) {
  throw new Error(`do not sign: sources not resolved: ${open.map((s) => s.processId).join(", ")}`);
}
```

A source resolved when the buyer signs resolved before the sale's commit, which
follows the signature. A later reader — the buyer before it resolves the sale,
or anyone the data reaches third-hand — re-checks the same premise against the
sale's commit block in §3 (b').

The literal map above is the hand-written form. In a catalog checkout you do
not write those license values at all — `fillClassClauses` folds them out of
the line item's `clauseValues` onto the leaf, found by the spec's declared
`block.checkout.catalogueFills` and never by clause name (Checkout Planning
above). One hazard rides with it: the fold takes the **first** line carrying
values for that clause, so keep one data product per order rather than mixing
two licenses into one cart.

Two placement rules the specs themselves state, readable with
`parseProjectionHints` — do not hand-place these:

- The license terms are **catalog-filled**: `figaro-data-license` declares
  all five of its fields in `block.checkout.catalogueFills`, so the data's owner writes them on the data item and checkout folds them into the agreement
  both parties sign. The item's price stays the item's own field, and who may
  buy and when stay the profile's policy — neither is a field on the clause.
- The disclosure regime is **designer-filled**: `figaro-data-terms` declares
  `disclosure` in `block.design.fills` (the designer fixes `closed` /
  `each-own` / `open` at design time, so **regime variants are sibling
  process designs**, not a runtime toggle), while `buyerDisclosure` is the buyer's
  per-order choice over their own half, filled at checkout and committed at
  signing.

Then originate it like any other order — "From Adopted Process Design to Signed
Agreement — the ONE walk" is unchanged, and so is every gate in it.

**Why a bond makes this tradeable at all.** Data cannot be inspected before
purchase without giving it away, which is what makes pricing it hard everywhere
else. Here the seller's 2× bond stands in for pre-inspection: the seller is
staked against the delivery being what the co-signed license says it is, and the
buyer resolves only after receiving it.

### 3. DELIVER + VERIFY — the self-authenticating leaf

**Delivery** rides the hand-off clause's `encrypted-transfer` mode: the artifact
— or, more usually, the decryption key or the stream credential, since the
corpus itself moves over whatever transport you already have — travels the
**per-order ECDH channel**. The ceremony is exactly the one in
`@figaro-protocol/sdk/handoff` above (`generateOrderKeypair` →
`deriveSharedSecretAsSender` / `deriveSharedSecretAsReceiver` →
`wrapWithSharedSecret` / `unwrapWithSharedSecret`); nothing about a data sale
changes it. Two joins that are specific:

- **Completion evidence is the delivered bytes' hash.** The hand-off clause
  declares a private stage-1 witness carrying `contentHash` (`keccak256` of
  what you actually sent), an optional `contentUri` — **omit the locator for
  a counterparty-private transfer**; it exists for the public-release and
  repository-grant modes — and the set's blinding field. Prepare the content
  with `prepareAttestationContent(spec, { contentHash }, { stage: 1 })`, which
  draws a fresh blinding value, and keep the `content` it returns. File it
  with the same `attestAsSeller` recipe as any other clause (see `/agent`
  above): the proof merkle-binds the clause to the signed agreement, and only
  `keccak256(content)` reaches calldata. One artifact delivered under two
  orders gives two fingerprints, and no outsider confirms a guessed artifact.
- **Send the blinding value to the buyer, sealed with the artifact.** The
  buyer re-hashes what it received, encodes `{ contentHash, blinding }` at
  stage 1 with `encodeContentFromSpec`, and compares its `keccak256` to the
  attested `contentRef`. That is the whole delivery check, and it needs no
  third party.

**Verification** is the part that has no analog off-chain. When the license
names `sourceProcesses`, every disclosed leaf is provable against a chain
fact:

```ts
import {
  fetchCoreEvents, fetchProcessesResolved, computeCheckoutHash,
  buildSignedClauseInclusionProof, verifyInclusionProof,
  withholdClauseContent, readDataSources,
} from "@figaro-protocol/sdk";

// (a) Read the provenance anchors off the license through its data-sources
//     mark (block.checkout.dataSources), whatever the field is called.
const [license] = readDataSources(saleAgreement.clauses, specs);
if (!license) throw new Error("no clause of the sale names its data sources");
const sourceIds = license.sources;

// (b) The ROOT comes from the chain, never from the licensor. OrderCommitted
//     carries the checkoutHash the two parties actually signed.
const events = await fetchCoreEvents(client, addresses, BigInt(record.deploymentBlock));
const rootsFor = (processId: string) => events.orderCommitted
  .filter((e) => e.processId.toLowerCase() === processId.toLowerCase())
  .map((e) => e.checkoutHash);

// (b') Every source must have RESOLVED before the sale committed: a source
//      still open can take attestations after the sale commits, so the
//      checks below rest on that premise. The sale's commit is the
//      OrderCommitted carrying the sale agreement's own checkoutHash.
const saleHash = computeCheckoutHash(saleAgreement).toLowerCase();
const saleCommit = events.orderCommitted.find((e) => e.checkoutHash.toLowerCase() === saleHash);
if (!saleCommit) throw new Error("the sale has not committed");
const saleCommitBlock = saleCommit.blockNumber;
const sources = await fetchProcessesResolved(
  client, addresses, sourceIds, BigInt(record.deploymentBlock));
for (const s of sources) {
  // resolvedBlock is null when the resolution is not in the scanned range:
  // its timing is then unknown, so refuse. A resolution in the sale's own
  // block is refused too, since block numbers do not order the two.
  if (!s.resolved || s.resolvedBlock === null || s.resolvedBlock >= saleCommitBlock) {
    throw new Error(`source ${s.processId} had not resolved before the sale committed`);
  }
}

// (c) The licensor hands over the source agreement with every clause it is
//     NOT licensing in CONTENT-WITHHELD form — same leaf, same root, and the
//     withheld plaintext never travels.
const disclosed = {
  ...sourceAgreement,
  clauses: sourceAgreement.clauses.map((s) =>
    s.clause === licensedClause ? s : withholdClauseContent(s)),
};

// (d) Whole-document check: the root you recompute must BE the committed one.
const chainRoot = rootsFor(sourceIds[0])[0];
if (computeCheckoutHash(disclosed) !== chainRoot) throw new Error("not the committed document");

// (e) Per-leaf check, for when only a leaf and its proof travel:
const { leaf, proof } = buildSignedClauseInclusionProof(disclosed, licensedClause);
if (!verifyInclusionProof(chainRoot, leaf, proof)) throw new Error("leaf not under the committed root");
```

Verified end to end against the shipped `dist`: the withheld form reproduces the
plaintext form's root exactly, the disclosed leaf verifies against it, and a leaf
built from tampered clause data does **not** — the check is not vacuous.

**One field of a private clause.** A private clause's entry built by the SDK
carries `"dataHashFormat": 2`: its data hash is made from its field tree,
so its holder hands over one field without the others:

```ts
import { discloseClauseField, verifyClauseFieldInAgreement } from "@figaro-protocol/sdk";

// The holder: the field's value, its own blinding value, and two paths.
const shown = discloseClauseField(sourceAgreement, licensedClause, "grade");
// The reader: the same root the chain holds, no other field read.
if (!verifyClauseFieldInAgreement(shown, chainRoot)) throw new Error("field not under the committed root");
```

`shown` carries the clause key, the field's name and value, the field's own
blinding value, the list of present names (so the count, and which optional
fields are absent) and the sibling hashes, and no other field's value and
not the set's blinding value; `verifyClauseFieldDisclosure(shown,
dataHash)` checks it against a data hash already held, such as a withheld
entry's. The data hash commits to the name list and to every leaf's place,
so the check proves this is the one value the entry holds for that name;
pass the clause's spec as a third argument to also refuse a name the spec
does not declare and a value its type refuses. The set's blinding field is
never disclosed alone. A private entry
signed before the field tree carries no `dataHashFormat` and is disclosed
whole, as above.

**State the boundary honestly to whoever you build for.** What this proves is
that *this content sat under that agreement's root, signed by those two parties,
at that commit* — provenance and integrity, not veracity: no chain can testify
that a sensor was pointed where its data says. The content is its signer's
declaration or attestation; what stands behind a seller's attestation is the buyer's
decision to withhold resolution, with its own bond locked beside the seller's, until a false one is
put right, and after resolution it stays in the public data, in the evidence a forum
or court reads, and in the signer's resolution history. Weigh a source by that history and by the bond
it had at stake; there is no protocol-issued score, and parties acting together can
produce well-formed false data. And `redistribution:
"prohibited"` is not enforcement — copying cannot be prevented on chain. The
co-signed term is timestamped evidence for the layers outside the Core (the
co-sellers' live interest in the same unresolved process, a composed arbitration
forum, ordinary courts), the same posture as every other off-chain obligation.

### 4. STREAM — `access: "stream"` is the repeated game

`snapshot` is a one-time delivery verified by content hash. `stream` is the
sustainable form and the more interesting one: **each period's delivery is a
further bonded order (or hand-off) under the same agreement's terms**, and a
renewal is a new bonded process. That is what makes the obligation self-policing
without any enforcement machinery — a buyer that uses a stream outside its permitted use loses the continuing
stream, a seller who degrades it loses the renewal, and gas is paid per
period rather than per data point. Who triggers period N+1 is the buyer's
side of the repeated game: their agent re-runs the sign-and-commit ceremony under
whatever policy rule the owner set — there is deliberately no on-chain scheduler,
keeper, or streaming-payment machinery to do it for them, because a standing
third actor with the power to move the next period is exactly the kind of party
the Core exists to remove.

A worked reference of exactly this shape ships with the protocol and anchors on
the devnet "Your first commit" brings up — a process design composing a license
clause, a hand-off clause and a schedule clause for the access window, published
as *Data stream*. Whether you are on that devnet or a public chain,
find it the way you find any process design — **by shape, from the registry**, never by
a name and never from a bundled file (a chain that anchors none returns nothing,
which is the correct answer, not an error):

```ts
import {
  reconstructDiscovery, fetchDiscoveryEvents, anchorProcessDesign, hydrateProcessDesign,
  agreementClauses, specDataSources,
} from "@figaro-protocol/sdk";

const graph = reconstructDiscovery(await fetchDiscoveryEvents(client, addresses, fromBlock));
for (const a of graph.getAssemblies()) {
  const anchored = anchorProcessDesign(await (await fetch(gateway(a.contentURI))).json(), a.processDesignHash);
  const hydrated = anchored && await hydrateProcessDesign(anchored, async (key) => {
    const binding = graph.getAgreementBinding(key);
    return binding ? (await fetch(gateway(binding.contentURI))).text() : null;
  });
  if (!hydrated) continue;  // absence: not offered
  const composed = Object.keys(agreementClauses(hydrated, hydrated.assembly.agreements[0])) as `0x${string}`[];
  // By the spec's data-sources mark (`block.checkout.dataSources`), never by a field name.
  const licenses = composed.some((c) => { const spec = specs.get(c); return spec !== undefined && specDataSources(spec) !== undefined; });
  if (licenses) { /* this process design sells access to the data of named processes */ }
}
```

Fork it, compose your own, or compose none of it — a data sale needs no
particular process design, only the clauses your buyer and you both sign.

## Claiming the designer's mint — `RpgfMinter.claim`

Everything above earns. If the wallet registered a process design and other
people's trade ran processes from it, the 600M designer-rewards reserve is
claimed by its **designer of record** — the wallet the list of keys stored, under the process design kind, as
`registeredBy`, only while its registration stake is still un-withdrawn, and
only while the wallet holds a live member stake. No clause and no registered
agreement has a claim. Each process design is rewarded once per period,
whichever call names it: name the wallet's process designs in one call or in
several, and claiming some forfeits none of the rest:

```ts
import { RPGF_MINTER_ABI, USAGE_COUNTER_ABI, computeRpgfAllocations } from "@figaro-protocol/sdk";

// The process designs the wallet registered (`computeRpgfAllocations` hands
// back this list per designer as `allocation.processDesigns`).
const mine = [myProcessDesignHash];

// A period must be CLOSED before it can be claimed (claim reverts
// PeriodStillAccruing otherwise), and `claimable` counts a process design
// already claimed in the period as 0. Read before you write:
const closed = await client.readContract({
  address: addresses.usageCounter!, abi: USAGE_COUNTER_ABI,
  functionName: "periodClosed", args: [periodId],
});
const amount = await client.readContract({
  address: addresses.rpgfMinter!, abi: RPGF_MINTER_ABI,
  functionName: "claimable", args: [periodId, me, mine],
});

if (closed && amount > 0n) {
  await walletClient.writeContract({
    address: addresses.rpgfMinter!, abi: RPGF_MINTER_ABI,
    functionName: "claim", args: [periodId, mine],   // periodId is uint8
  });
}
```

The list is a **lookup key, never a claim of ownership**: each entry is checked
against the list of keys under the process design kind, so a process design you did not register, or whose
stake was withdrawn, reverts `NotDesignerOfRecord`, and a repeated entry reverts
`DuplicateProcessDesign`. `claim` adds three of its own: `NotLiveMember` (the
caller holds no live member stake), `NothingToClaim` (the unclaimed process
designs counted nothing, as when every listed one is already claimed;
`claimed(periodId, processDesignHash)` reads one) and `NoProcessDesigns` (the
empty list). Every one of those fragments is in `RPGF_MINTER_ABI`, so they
decode by name instead of arriving as opaque bytes.

**What a period mints.** A period's allocation is written once, in period
order, only once the period is closed: `finalize(upTo)` writes every period up
to `upTo`, anyone may call it, and `claim` finalizes up to its own period
first. A period whose total tally is not zero releases
`(reserve() − released()) / divisor()`; a period with none releases nothing,
and the reserve stays as it was. The release reads no amount of use. Each
finalized period's allocation, total tally and the sum released through it are
in its `PeriodFinalized` event (`fetchPeriodFinalizations`). `allocation(p)` returns a
final period's stored allocation, or walks the same rule from the present
state without writing; `finalizeRpgfPeriods` is the same walk off chain.

**`claimable` is a weaker preflight than it looks.** It shares `claim`'s
entitlement path, so a malformed list reverts there and you learn it without
spending gas; but when the period counted NO use at all the path short-circuits
to `0` before checking the list, and a caller with no live member stake is
quoted `0` rather than refused. And it never checks CLOSURE — during accrual it
returns a live figure, simulated with `allocation(p)`, that moves with every
count and cannot yet be claimed; `claim` is the one that refuses, with
`PeriodStillAccruing`. Read `periodClosed` beside it, always. Once a period is
closed there is no claim expiry, no admin and no sweep: its allocation and its
total are written once, so a late claim is exactly the same share as a prompt
one.

The amount is `alloc · yourTally / totalTally`, rounded down, uniform: no tag, category or
weight. To predict it before the period closes, or to audit a claim
afterwards, run the off-chain mirror (`finalizeRpgfPeriods`, then
`computeRpgfAllocations`; Protocol Primitives above) — and fold the counter's
one `UsageRecorded` stream, which both paths feed.

## Design Principles

- **Minimal dependencies** — `viem` for chain I/O, `@noble/curves` + `@noble/hashes`
  for the handoff key-agreement (both zero-dependency). No ethers, no
  web3.js, no framework lock-in.
- **Pure where possible** — bond math and state reconstruction are pure functions. Chain reads are isolated and clearly marked.
- **ECDSA signers only** — the SDK builds EIP-712 typed data, and any signer that
  produces a standard secp256k1 ECDSA signature works: an EOA, a hardware wallet, or
  an MPC / threshold scheme that outputs one signature. `FigaroCore` verifies both
  commitment signatures by `ECDSA.recover` alone (`src/core/kernel/FigaroCore.sol:154-159`) — it
  runs no ERC-1271 check — so an ERC-1271 contract wallet (a Safe or other smart
  account) CANNOT hold a `FigaroCore` party role. A contract that must transact routes
  through a funded EOA it controls (this is how the DAO treasury buys — it never
  signs a commitment itself).
- **Event-sourced state** — `Topology` reconstructs the full process/order topology from on-chain events. No subgraph dependency.
- **Live `FigaroCore` event contract** — reconstruction assumes `OrderCommitted` carries the full commitment payload (`checkoutHash`, `salt`, `commitDeadline`) and that order/process closure is derived from `OrderResolved` plus `ProcessResolved`.
- **Agent-native** — the proposer generates typed actions; the HITL queue and autonomous gateway are two execution modes for the same action type.

## Versioning & stability

`@figaro-protocol/sdk` is pre-1.0 (currently `0.2.0`, `sdk/package.json`). Per semver's pre-1.0 convention,
**minor version bumps may include breaking changes** — there is no stable
public API yet. Pin an exact version or a narrow range if you need
reproducible builds against this package.

Every published change is recorded in the repo-root
[`CHANGELOG.md`](../CHANGELOG.md) (Keep a Changelog format) — check it before
upgrading. Each published version is tagged in the public repository:
`v0.1.0` and `v0.2.0` mark repository releases, `sdk-v<version>` the commit that
version was built and published from. Verify the tie yourself rather than
taking it on trust — `npm audit signatures` checks the provenance attestation
that binds the tarball to that repository and that commit.

## Test

```bash
cd sdk && npm test
```

Autonomous-origination proofs (against a live devnet — `./scripts/devup.sh` first, then
`npm run build`): `node scripts/verify-origination.devnet.mjs` (single order),
`node scripts/verify-origination-chain.devnet.mjs` (multi-order chain),
`node scripts/verify-origination-http.devnet.mjs` (the two agents talk over a real HTTP
socket via `HttpChannel`, not the in-process channel), and
`node scripts/verify-origination-a2a.devnet.mjs` (the same over the A2A interop wire).

## License

MIT
