# Figaro Protocol — Design Decisions

This document states intentional design choices that may appear as
vulnerabilities or omissions to a reviewer unfamiliar with the protocol's
architecture. Each entry states the pattern, why it looks wrong, and why it
is correct.

The intended audience is an external security auditor. Reading this document
before reviewing the code will prevent the most common false-positive
findings. The catalog's size is the summary table at the bottom — count it
there, never quote a remembered number.

---

## 1. Resolved processId is permanently closed

**Pattern**: `resolveProcess()` sets `ps.activeOrderCount = 0`. Any
subsequent `commit()` targeting that same `processId` reverts with
`ProcessAlreadyResolved`. The `ProcessState` struct is not deleted —
`rootBuyer`, `token`, and `runningTotal` persist — but the gate at
the top of the sub-order branch refuses extension.

**Why it looks like overhead**: A reviewer trained on permissionless
substrate design might expect a closure-less model, where bilateral
signatures alone gate extension. "If both parties want a follow-on round,
let them sign one against the same processId" sounds protocol-aligned.

**Why the gate is correct**: Each bonded process is a transaction-scoped
institution that dissolves at resolution (`/papers/figaro-as-a-cryptoeconomic-system` § 6). The closure is the
*dissolution*. Parties wanting a follow-on bonded relationship sign a
fresh root commitment, getting a new `processId`. No code links the new
process to the old one; whatever "this is a continuation" means to the
parties lives in what they sign, not in `FigaroCore`.

The gate is implemented in the minimum-possible form: a single comparison
against the existing `activeOrderCount` field, which `resolveProcess`
already maintains. There is no new lifecycle enum, no `finalized` flag,
no additional storage. The closure semantic is derived from data
`FigaroCore` already keeps. This is invariant enforcement using existing state,
not a state machine added on top.

**`FigaroCore`'s overall design philosophy**: bilateral EIP-712 signatures
are the principal enforcement mechanism, and `FigaroCore` deliberately
avoids state that signatures alone could enforce. This entry is the one
place where state-based enforcement is justified: the bond-locking and
cumulative-value invariants tie the process together as a single
institution, and that institution's lifetime is finite. Reopening would
require the cumulative-value accumulator to reset, which would break the
cumulative-bonding property for any new orders.

---

## 2. Buyer and seller can be the same address

**Pattern**: `commit()` does not check `c.buyer != c.seller`.

**Why it looks wrong**: Self-dealing is a common attack vector in protocols
where buyer and seller roles carry different privileges.

**Why it is correct**: If buyer equals seller, the same address deposits both
the buyer bond (`2 × payment`) and the seller bond (`2 × runningTotal`)
and receives both payouts at resolution. The bond math balances identically.
No tokens are created, destroyed, or transferred to a third party.

Allowing this is consistent with the permissionless, no-role-separation
design. Both parties must sign — if a single key signs both sides, that
is a choice, not an exploit.

---

## 3. No admin, no escape hatch — by design

**Pattern**: FigaroCore, AttestationCoordinator, the list of keys (`KeyRegistry`)
and MembersRegistry have no admin, no
pause function, no upgrade path, and no admin recovery. FlorinToken has a one-shot
deployer who registers minter contracts then renounces (`deployerMintRenounced`)
— a bounded privileged actor (`src/rewards/FlorinToken.sol`).

**Why it looks wrong**: Most protocols include emergency controls for incident
response.

**Why it is correct**: The protocol's core property is that a stranger's promise is made good before
the trade, by the parties' own bonds. An admin escape hatch is a trusted third party by another name. The
absence of admin controls is not an omission — it is the mechanism. The six
properties (asymmetric bonding, cumulative bonding, buyer dominance,
atomic resolution, immutable evidence, no escape hatches) are mutually
reinforcing. Removing any one of them degrades the Nash equilibrium.

If a contract is deployed with a bug, a new version is deployed. Immutability
is the safety guarantee, not a liability.

---

## 4. Buyer key loss, with no code installed to resolve, permanently locks bonds — by design

**Pattern**: If the root buyer loses their private key with no code installed on
their wallet that resolves for them (the mitigation below), the process cannot be
resolved and all bonds are permanently locked. There is no timeout, no
recovery path, no admin override.

**Why it looks wrong**: Most protocols include a timeout or fallback for
stuck funds.

**Why it is correct**: A timeout path is an escape hatch. An escape hatch
breaks buyer dominance. Breaking buyer dominance breaks the MAD equilibrium
(if the seller knows the buyer can be timed out, withholding cooperation
becomes a viable strategy).

**The mitigation matches `FigaroCore`**: `FigaroCore` verifies
both parties by ECDSA recovery alone (`commit` `src/core/kernel/FigaroCore.sol:141`), so a contract
wallet — multi-sig, ERC-1271 smart account — can never hold the buyer role,
and `FigaroCore` as deployed forecloses adding contract-signature support. The live
mitigation is **pre-installed EIP-7702 delegation**: while it still holds its key, the
buyer sets a delegation (carrying its own guardian/recovery authorization) on
the buyer EOA. `resolveProcess` authorizes by `msg.sender`
(`NotProcessBuyer` `src/core/kernel/FigaroCore.sol:254`), so after key loss the delegated code can still
originate the resolve call from the buyer's address — every active process the
buyer opened through `FigaroCore` remains resolvable and none of its bonds is
stranded. The same code reaches the proof-batched path: a batched resolve
carries its authorization in one of two forms, the buyer's ECDSA signature over
`ResolveProcess`, or bytes the buyer's own account code validates for that
digest through ERC-1271's `isValidSignature` (`KernelOp::ResolveByWalletCode`,
`prover/lib/src/types.rs`). The guest cannot run the wallet's code, so it
applies the second form on the process, the value and the order list alone and
publishes the bytes in the operation stream; `FigaroBatchVerifier.settleBatch`
derives the digest under its own domain, requires the buyer's account to have
code, and asks the code before any token moves; any answer but the magic value
reverts the whole batch, because the proven root already holds the resolve, so
the entry cannot be dropped alone (`_checkWalletCode`). So after key loss the delegated code resolves the
buyer's batched processes too, and on both paths only the buyer's wallet, by
its key or by its code, resolves (`formal/RelayState.tla` `ResolveSpec`,
`OnlyBuyerWalletResolves`). New commitments on either path are not rescuable:
each requires a fresh EIP-712 ECDSA signature from the lost key. The
delegation must be installed while the key is still held; it cannot be added
after loss.

**The seller, likewise.** A seller's key loss stalls nothing on chain: only the
buyer resolves, and resolution pays the seller's address and refunds its bond
there, whatever became of the key; without a pre-installed delegation, what
lands there is unreachable, and a buyer who waits for the seller's attestations
before resolving waits in vain. What the lost key takes is the seller's voice while
the process is open: its attestations. The same pre-installed EIP-7702
delegation answers it. The delegated code can originate `attestAsSeller` from
the seller's address. What the code allows is the seller's own act and the
seller's own risk, as the buyer's is. The same code reaches the proof-batched
path: a batched attestation, the seller's or the buyer's, carries its
authorization in one of two forms, the party's ECDSA signature over
`AttestSeller` / `AttestBuyer`, or bytes the party's own account code validates
for that digest through ERC-1271's `isValidSignature`
(`KernelOp::AttestByWalletCode`, `prover/lib/src/types.rs`). The guest cannot
run the code, so it applies the second form with every check of the first but
the signer's recovery, leaves it out of the attestation events, and publishes
the role, the target, the clause id, the stage, the content reference and the
bytes in the operation stream's `0x05` entry. `FigaroBatchVerifier.settleBatch`
derives the target's ids and the role's digest under its own domain, takes the
attester from the role, and asks that account's code before any token moves;
it emits the coordinator's `Attestation` on the magic value, and reverts the
batch by name on any other answer (`WalletCodeAttestationRefused`) or an
account with no code (`AttesterHasNoCode`), as a refused wallet-code resolve
does (`_attestByWalletCode`; § 21). An attestation moves no token and no
state, so the verifier could let a refused one drop alone; it does not,
because the batch publishes its stream: a landed stream then says what
happened, each `0x05` entry in it with its `Attestation`. So after key loss the
delegated code attests on both paths, and only the party's wallet, by its key
or by its code, attests (`formal/RelayState.tla` `AttestSpec`,
`OnlyPartyAttests`).

A party's code may validate, for ERC-1271, more signers than it lets originate
calls: a session key it accepts for `isValidSignature` is one example. On the
batch path that code, not the party's key, decides what the party authorized.
Whatever the code validates is the party's own act and the party's own risk, as
the calls it originates are on the Core: the code is installed by the party,
answers only for the party's own address, and authorizes nothing about another
party's order or bond.

New commitments are not rescuable on either path, for the same reason as the
buyer's: each needs a fresh signature from the lost key.

---

## 5. `prevrandao` is not used as a salt — by design

**Pattern**: The `salt` field in the `Commitment` struct is party-chosen and
not seeded from `block.prevrandao`.

**Why it looks wrong**: On-chain entropy sources like `prevrandao` are
sometimes used to prevent replay or ensure uniqueness.

**Why it is correct**: Under Ethereum's PoS consensus, validators know their
assigned `prevrandao` values up to one epoch in advance. Using `prevrandao`
as a salt would introduce a partial-predictability vector for validator-MEV.

The party-chosen `salt`, signed by both buyer and seller in the EIP-712
commitment, is sufficient. If both parties sign the same salt twice (same
commitment submitted a second time), the replay is rejected — by
`ProcessAlreadyExists` at the root and `RunningTotalMismatch` on
sub-orders (the accumulator has strictly moved), with `DuplicateCommitment`
as the content-addressed backstop behind both (the revert-branch suite pins
the preempting error on each path). The salt does not need to be
unpredictable — it only needs to distinguish two separate orders
between the same parties with the same terms.

---

## 6. Attestations are confined to active orders — the evidence window closes at resolve

**Pattern**: `AttestationCoordinator._requireKnownCommitment` reverts with
`OrderAlreadyResolved` for orders with `orderStatus == 2` (resolved); only
`orderStatus == 1` (committed, active) orders are attestable.

**Why it looks wrong**: Post-resolution evidence (a warranty claim, a late
temperature-log download) looks legitimate, so rejecting it looks like
data loss.

**Why it is correct**: A bonded process is a transaction-scoped institution
and `resolveProcess` dissolves it. Attestation is runtime evidence *within*
that open institution — letting the merkle-bound evidence stream continue
after atomic resolution would dilute the finality the resolve mechanism is
designed to produce. Post-resolution claims belong to off-chain forums, which
receive the resolved process's complete, closed evidentiary data as input.

---

## 7. The list of keys' clause entries is fully permissionless

**Pattern**: Anyone can call the list of keys' `register(kind, key, contentURI)` under the clause kind with any
key and any URI, placing the fixed registration stake
(`registrationDeposit`, immutable at deploy). There is no approval and no identity check.
First write wins per key (`AlreadyRegistered` revert) and
the binding is permanent — `withdrawDeposit(kind, key)` returns the stake without
clearing it; readers de-surface a withdrawn clause for new compositions.
The key is `keccak256` of the canonical bytes of the spec without its
top-level `block` (`computeClauseKey(spec)`); `block` is presentation and
stays outside the key, and the spec's `clauseId` and `version` are words
inside the document.

**Why it looks wrong**: Permissionless registration looks like it enables
namespace squatting and spam: a well-known clause name is public, so a
squatter could seem to claim it before its designer does.

**Why it is correct**: The layers are hard boundaries in a permissionless
system. Anyone may use the Core alone, the Core with the registries and the
reward, or all three under a frontend of their own. This frontend de-surfaces
a withdrawn clause for new compositions because that is how it chose to read
the registry; another frontend may keep surfacing it and its users may keep
composing it, so the registry clears nothing on any frontend's account. No
committed agreement depends on the registry: integrity routes through
`checkoutHash` and the clause key, and neither `AttestationCoordinator` nor
`FigaroBatchVerifier` reads the registry, so a garbage entry can pollute
discovery only, and the stake
prices that. There is nothing to squat but bytes: the registry holds no name,
a reader verifies a fetched spec by recomputing `computeClauseKey` from it,
two specs with one name are two clauses, and a lookalike shares nothing with
the original but its label.

Clause governance — which clauses are authoritative — is a convention-layer
concern resolved off-chain, consistent with the event-sourced architecture.

**Reward escalation, accepted:**
a clause earns nothing from the designers' reserve, so a front-runner who
copies an in-flight clause registration takes only its listing. On
the list of keys' process design entries the registering wallet is also the reward CLAIMANT key
(`RpgfMinter._isDesigner`), so a front-runner who copies an in-flight process
design registration captures its future reward, not just a discovery listing,
once its registration has stood the counter's seasoning time (§ 46). A front-runner also chooses the `contentURI`, and with it the `block` that tooling reads for that key, since the clause key covers the spec without `block`: it can mislabel fields and steer a tool's collection of the data, and it cannot change the fields, the stages, the key or any hash a party signs. A wallet that uses only the Core and the registries loses nothing by this; a frontend that reads `block` chooses how far to trust it. This was weighed and the
first-write-wins design KEPT, for two reasons. First, the shared flat keyspace
IS the coordination commons — namespacing keys under the designer's address
(the structural fix) would fragment it, and signature-based registration breaks the designer-is-staker assumption the reward's live-stake gate rests on. Second, reward
follows real USAGE (network truth): a squatted process design earns nothing unless
buyers actually run it, which the squatter cannot force, and a squatter that KEEPS the key keeps its stake live to claim, so the stake prices that attempt. A front-runner that registers a key and withdraws it in the same transaction pays only gas; the stake prices nothing there, and § 41 states that residual. The reactive-front-run window is already minimal —
registration pins the spec to the designer's OWN node and registers in one atomic UI
action, so nothing is publicly observable before the register tx hits the mempool.
The residual — a mempool front-run of that tx by a wallet that keeps the key — is the accepted,
stake-priced cost; no registry has a guessable id to claim in advance,
since a clause key, an `agreementHash` and an assembly's `processDesignHash` are all derived from
content. The same holds on the list of keys under the agreement kind and the list of keys' process design entries: anyone can
compute a pinned agreement's hash or a process design's root from the document, so a
front-runner can become designer of record there too, at the same stake, and
on the list of keys under the process design kind under the same usage-only reward; the list of keys accepts it under either kind, as stated. Revisit only if reward-capture griefing is
observed in the wild; the fallback is commit-reveal on the list of keys under the process design kind alone.

---

## 8. No competitive-pricing mechanism — pricing is a catalog concern

**Pattern**: there is no auction, order-book, or price-discovery contract
anywhere in `src/`; every payment is a figure both parties sign.

**Why it looks wrong**: a market protocol without a market-price primitive
looks unfinished.

**Why it is correct**: a mid-chain order whose
price or counterparty is unknown at signing is structurally incompatible with
`FigaroCore`'s exact-match cumulative accumulator (`runningTotal`),
and the workaround (a market contract standing in as the seller
`FigaroCore` sees, bonds borrowed from a float vault) is banned three ways:
ECDSA-only parties, no bond lending, no intermediary holding. Pricing is a catalog
concern (e.g. rate × geohash distance).

---

## 9. `_pullExact` rejects fee-on-transfer tokens — permanently; rebasing and blocklisting tokens carry their own terms

**Pattern**: `_pullExact` uses a before/after balance check with strict equality
around the one `transferFrom` call. Any token that delivers less than requested
(fee-on-transfer) reverts at commit. A rebasing token passes the check — the
balance moves at the token's rebase events, not inside the transfer — so
`FigaroCore` does not detect it: a downward rebase leaves the Core's pooled balance in that token short,
and the resolve that runs it dry — possibly a process committed after the
rebase — reverts on the transfer out; an upward rebase strands the surplus in
the contract, since nothing sweeps it.

**Why it looks correct and IS correct**: The MAD bonding model requires that
the exact committed amount is locked. If the received amount differs from the
committed amount, the bond math is broken. Rejecting fee-on-transfer is the
correct behavior, and detecting a rebase would need state `FigaroCore` does not
keep. Wrapped, non-rebasing variants (e.g., wstETH instead of stETH) must be
used; `FigaroCore`'s NatSpec above `_pullExact` states the same. `RELEASE_READINESS.md` carries the deployment precondition.

**The same holds for a token with an issuer blocklist.** Resolution is atomic:
if the currency refuses a transfer to one party, the whole process stays open
— every bond held, every other seller unpaid — until the issuer relents. That
is the token's own term, chosen by the parties when they chose the currency;
`FigaroCore` has no path around a currency that will not move. A currency
whose issuer can block a wallet is an issuer inside the process. Tokens
that return nothing from `transfer` (USDT's shape) and tokens with six
decimals are bonded and paid exactly; `FigaroCore` decodes through `SafeERC20` and never
reads `decimals()`. `WeirdTokenTest` exercises all four shapes on `commit`
and `resolveProcess`; `FigaroBatchVerifierTest` the no-return and blocklist
shapes on `settleBatch`, where a blocked payee reverts the whole batch and
the state root does not move.

**Why payments are pushed in the one closing and never pulled.** A design in
which the closing credits each party in a ledger and each party withdraws later
would let a blocked payee leave the others paid. It would also add a third
operation, the withdrawal, and a balance the Core holds for a party after its
process has closed. The Core has two operations and holds no withdrawable
balance (§ 3; `docs/THEORY.md`), and each absent operation is a surface the
equilibrium does not need. Paying a share pro rata when a token shrinks
balances would break the exact refund the equilibrium rests on. So the closing
pays every party in one transaction or reverts whole, and the token's issuer
stays a term the parties accepted. A party's guard is to read what the token's
contract can do, a blocklist, a pause, an upgrade or a fee-on-transfer, before
it signs. The SDK's `readTokenReport` (`sdk/src/tokenReport.ts`) is one
builder's tool for that read: it reads the token's EIP-1967 and EIP-1822
upgrade storage keys, calls `paused()`, simulates the Core's `transferFrom`
and `transfer` with `eth_simulateV1` to measure a part kept from a transfer, and searches the
token's code for blocklist functions, which it reports as a guess; a read it
cannot make leaves that property not determined.

---

## 10. Single currency per process — multi-token is a composition concern

**Pattern**: `commit` binds every order in a process to one `token` address;
sub-orders with a mismatched currency revert (`TokenMismatch`). Two parties
cannot buy and sell in different tokens within the same process.

**Why it looks correct and IS correct**: The 2:1 asymmetric bond ratio is
Nash-stable from chain state alone — no oracle, no DEX dependency, no pre-agreed
FX rate. Mixing currencies within one process would require all three to compare
"buyer bond" against "seller bond" at resolution, and each reintroduces a
discretionary actor (oracle seller, DEX router, a counterparty picking the
rate). Single-currency binding in `FigaroCore` is precisely what preserves
trust-minimization.

**The composition patterns** (no Core change required):

1. **Process-DAG composition.** A "single transaction with N vendors in N
   currencies" is N independent monotoken processes, one per vendor relationship,
   each in the vendor's preferred token. `FigaroCore` sees N bonded handshakes; the
   UI or wallet correlates them. Closer in spirit to "every participant is an
   independent value-adder." Buyer holds each currency or swaps upstream.

2. **Wallet-side atomic swap → monotoken commit.** Buyer holds DAI, vendor wants
   USDC. The wallet performs a DEX swap, then calls `commit` with USDC in the
   same transaction. `FigaroCore` sees one clean commitment; slippage is absorbed
   pre-bond. Modern wallets (Rabby, MetaMask Swap, Rainbow) do this natively.
   The shipped form of this pattern is `WitnessSwapAndCommitCoordinator`
   (`src/composability/`): the swap route is bound into the party's Permit2 witness
   signature, the coordinator supplies the party in-place, and `FigaroCore` pulls
   the bond as always — still one monotoken process.

3. **Level-3 atomic bundler mechanism.** When all-or-nothing semantics is needed
   across N differently-denominated vendor processes, a Level-3 composition contract
   can orchestrate N monotoken commits as a wallet-bundled group with
   revert-on-any-fail. `FigaroCore` still sees N independent monotoken processes.

Do not propose adding oracles, DEX routers, or "multi-currency bonds" to
FigaroCore. The perceived limitation is a misframing — point inquirers at the
three composition patterns above.

---

## 11. No MLETR-style transferable records — by design

**Pattern**: Figaro's audit bundle assembles a Bill-of-Lading view (and
contract-of-carriage, invoice, and stage-progression views) from the
clauses committed at order signing, but exposes no `transferTitle`,
`endorse`, `nominate`, or `surrender` operation. Once an order is
committed, neither the buyer nor the seller can be substituted; the
right-to-claim does not transfer between addresses during the order's
lifetime. An auditor familiar with the UNCITRAL Model Law on Electronic
Transferable Records (MLETR) and the TitleEscrow pattern in TradeTrust /
ERC-721 transfer pattern in CargoX will look for the equivalent and find
nothing.

**Why it looks wrong**: Industry-standard electronic Bills of Lading are
*negotiable* by construction — the right-to-claim transfers with possession
of the document, in the same way a paper BoL transfers by physical
endorsement. TradeTrust implements this via TitleEscrow's holder /
beneficiary split with a two-step `nominate` + `transferBeneficiary`
endorsement; CargoX implements it via direct ERC-721 token transfer;
TradeLens implemented it via consortium-mediated ledger updates. Three
production protocols — and the legal framework all three align to —
treat transferability as load-bearing. Figaro's absence of any
equivalent mechanism appears to be a missing feature.

**Why it is correct**: Three independent `FigaroCore` properties each
separately rule transferability out:

1. **Single-buyer invariant**. A Figaro process has one buyer at
   the root, and every order in the process carries that same buyer on its
   buyer side. `FigaroCore` has no mechanism to fork the buyer (creating
   two buyer-roots) or substitute the buyer (changing the orderHash). A
   "transfer of buyer-side title" mid-process has no representation in the
   `processes` mapping.

2. **Parties fixed at `commit`**. Both buyer and seller addresses are
   bound into the EIP-712 `Commitment` struct that produces the
   `orderHash`. The hash is the order's identity; changing either party
   changes the hash, which is by definition a different order. There
   cannot be a `transferBuyer` or `transferSeller` function without
   changing what an `orderHash` means.

3. **No escape hatches** (the Escape-Hatch Weakness theorem, /papers/asymmetric-bonding §4.2). A transfer mechanism
   requires authorization for the substitution. In TradeTrust this is
   the holder's `transferBeneficiary` endorsement; in CargoX it is the
   holder's signature on the ERC-721 transfer. In Figaro terms, the
   authorizer is a third party J ∉ {B, S} relative to the *new*
   bilateral relationship between the new buyer and the existing seller
   — exactly the unbonded actor the Escape-Hatch Weakness theorem forbids. Even if J equals
   the original buyer, J's incentive structure does not bind the new
   relationship.

Adding transferability would require either (a) abandoning the
single-buyer invariant, which invalidates the asymmetric-bonding
derivation since cumulative-value math depends on a
fixed root buyer, or (b) introducing a J ∉ {B, S} authorization path,
which weakens the Nash equilibrium that makes the bonded commitment
work. Neither is acceptable.

The framing is the same kind of structural choice as Bitcoin's
non-reversibility relative to fiat clearing: a substrate that does
less, on purpose, so the less it does is unconditional. **Cargo does
not carry rights in Figaro; the *commitment* carries rights.** When a
right must CIRCULATE as an instrument — trade finance with the bank as
temporary holder, negotiable warehouse receipts — Figaro is the wrong
tool, by design.

**What this does not close off: the commerce those instruments carry.**
A cargo resale in transit needs no transferable right and no party
substitution. The buyer agrees the sale under the outside instrument; the
sellers are not asked to agree to it (what they agree is the variation, the
transfers and the revised terms), and ownership passes when the outside
instrument says, here at resolution. The sellers make the sale possible, exactly as every
other outside event is squared before the buyer's one terminal call: each
returns to the buyer the whole, or the part, of its committed payment
that answers to what the buyer will not receive, the transfer is
attested under `figaro-property-transfer` (the event in the parties' words,
the sale instrument's fingerprint, the netting transfers, the revised terms'
fingerprint; each party against its own order, agreement among the
attestations derived when read), and a single `resolveProcess` executes the
schedule unchanged,
so the sellers' transfers net inside one bond cycle. Ownership then passes to
the new owner on the sale instrument's terms, which in this composition set it at
resolution; a bond is tokens and references no goods. The new owner never becomes a
process party, so no in-protocol right is minted; it does what it wants
with its own property once the transfer is final, and its protection
between the agreed sale and the resolution is the ordinary legal layer
plus the attested data.

`/papers/external-events` owns the general rule (§5) and the
netting-completeness result behind it (§4); `/papers/after-tradelens` §7 works
this instance in full, and its §8 compares the approach against CargoX,
TradeTrust, MLETR, and TradeLens. What remains
expressible here is the non-negotiable BoL — the consignee fixed at signing,
the document a read-only projection over committed leaves, in any topology the
buyer commits upfront.

---

## 12. `commitDeadline` is not auction residue and not redundant with `salt`

**Pattern**: The `Commitment` struct carries both a `salt` and a `commitDeadline`;
`commit` rejects expired commitments
(`DeadlineExpired` `src/core/kernel/FigaroCore.sol:146`) and nothing else in `FigaroCore` reads the field.

**Why it looks wrong**: `salt` already appears to "secure" the commitment,
so `commitDeadline` reads as leftover plumbing from an earlier design (it is not).

**Why it is correct**: the two fields answer different attacks. `salt` is
IDENTITY — it makes two otherwise-identical orders hash differently, and
provides no time-bounding at all. `commitDeadline` is EXPIRY of the
UNCONSUMMATED dual-signature window: signing and committing are two steps
with real latency between them (share → counter-sign → commit), a
signature cannot be revoked (no cancel — revocation is escape-hatch
machinery), so without a deadline every signed-but-never-committed order
is a perpetual option on the signer's balance, exercisable whenever standing
allowances permit. The deadline makes stale signatures die on their own —
the only passive protection a no-cancel `FigaroCore` can offer. Doctrinal check:
it gates ENTRY only; nothing expires post-commit (bonds have no timeout),
so it is the mirror image of an escape hatch, not an instance of one.


---

## 13. Committed `lineItems.name` and `cargo.marks` are public — accepted

**Pattern**: `figaro-commerce.lineItems[].name` (and free-text `figaro-cargo.marks`)
are committed public fields: they are committed in the clear in the agreement
body, never sealed, so whoever holds that body links the purchase content to the
wallet, and the body is pinned on IPFS and cannot change. The chain carries only
the body's `checkoutHash`, and the body's URI travels in the order's payload, never
in an event (`frontend/lib/core/agreementFetch.ts`), so a stranger reads a line item
only where a party or an attester publishes it. There is no hash-only line-item
variant.

**Why it looks wrong**: sensitive purchase categories leak by design; a privacy
audit reads this as a GDPR-shaped defect next to the ECDH address channel, which
keeps its plaintext off-chain.

**Why it is correct**: the public/confidential boundary rule
(`DATA_LAYER.md` § "The public side, and the rule that decides it") puts a datum on the committed side iff
the mechanism needs it beyond the two endpoints — and line items are exactly that:
invoices and audit documents derive from them, disputes verify against them, and
bond/price checks read them. Mitigation is compositional, not mechanical: item
*names* are the seller's catalog authoring choice, so a discreet catalog names
discreetly ("item #123" — `itemId` is already committed alongside), and `marks`
follows bill-of-lading practice (reference codes, never personal names — the spec
description says so). Pseudonymity of the wallet does the rest.

---

## 14. `MembersRegistry` time-locks a requested withdrawal — that ETH is not stuck

**Pattern**: `requestWithdrawal()` clears the registration guard and schedules the
deposit; the ETH itself is only claimable via `withdraw()` once the immutable
`withdrawalCooldown` has elapsed. Between the two calls the contract holds ETH that
its owner has explicitly asked for and cannot yet take. There is no admin path, no
early release, and no way for anyone — including the depositor — to shorten it.

**Why it looks wrong**: it reads as two separate red flags. First, held ETH with a
timer look like §4's stuck-fund shape, and this file is emphatic that the Core has
no time locks. Second, a mandatory waiting period on someone's own capital looks like
the "escape hatch in reverse" — a protocol asserting a hold it has no business
asserting.

**Why it is correct**: the tier is the whole answer. **This is a protocol contract beside the Core, not the Core** — and the
no-time-lock rule is a *Core* law about bonded commitments, where any timer would
hand a party a unilateral exit and break the MAD equilibrium. Nothing here touches a
bond, a commitment, or a resolution. Citing the Core rule at this contract is a tier error.

What the cooldown does is make the stake *mean* something. Without it,
withdrawal is a single call that clears the guard and pays out at once,
making one stake recyclable through identity after identity: register →
transact → withdraw → re-register from a fresh address. The capital cost of sustaining N fabricated
identities is therefore one stake, not N stakes — O(1) no matter how much
count was manufactured. Since designer rewards count only sellers with a LIVE, SEASONED member stake and **no counting rule can distinguish a fabricated counterparty
from a genuine one**, the
identity stake is the only place Sybil resistance can live — and an instantly
recyclable stake is not a stake. With the cooldown, sustaining N identities across a
reward period `P` costs `stake · N · T / P`. Seasoning compounds it: a stake
counts only once `liveSince` is the counter's seasoning time old, so a
recycled stake also waits that long again before it adds a count (§ 46).

The ETH is not stuck, on any reading:
- **Bounded and known.** `withdrawalCooldown` is an immutable constructor parameter,
  readable on-chain before anyone stakes. Nobody is surprised by it.
- **Unconditionally claimable.** After `releaseAt`, `withdraw()` succeeds with no
  counterparty, no signature, and no cooperation required. The fuzz test
  `everyDepositIsEventuallyClaimable` asserts exactly this across arbitrary
  stake/cooldown pairs, and that the contract ends at zero balance.
- **Not a lock on participation.** De-surfacing is immediate, and so is
  re-registration — coming back needs a *second* stake, which is the point. The
  member is never held on a surface they asked to leave, so discovery removal and
  erasure of the published declaration are unaffected.

**Scope**: `MembersRegistry` only. The list of keys returns an entry's stake in one
call and needs no wait: a key holds no
identity to recycle and no name to take. A process design's stake prices it
through the reward, and a clause's or an agreement's is its listing price (§ 41).

---

## 15. `UsageCounter.applyBatchAccrual` has one privileged caller — a proof-gated writer, not an admin

**Pattern**: every other write in the protocol is permissionless. This one is
not: `applyBatchAccrual` reverts unless `msg.sender == batchVerifier`, an
address fixed at construction. A reviewer scanning for authority patterns
finds a single hard-coded writer on a contract that governs a 600M-token
distribution.

**Why it looks wrong**: "no admin" is stated everywhere in this
codebase, and a lone privileged caller on the reward path is exactly the shape
an admin backdoor takes. The natural next question — can that address mint,
re-weight, or seize? — is the right question to ask.

**Why it is correct**: the verifier has **no discretion**. It may call this
function only with uses an SP1 proof committed under an IMMUTABLE
verification key, against a state root that advances by that same proof. It
cannot choose the uses, cannot invent a process, cannot count a seller of a
process twice (the counter's one `sellerCounted` set holds for both routes, and a
use whose process and seller it holds is skipped), and cannot be repointed — `batchVerifier` is
`immutable` and no setter exists. What it can do is exactly what the direct
path lets *anyone* do permissionlessly: present proof that a seller of a
resolved process is to be counted and, through the process's first order,
which process design the process ran.

The distinction that matters is **discretion, not permission**. An admin
function is one whose outcome depends on who calls it. This one's outcome
depends only on what the proof says; the caller is a courier. The reason it
needs a named caller at all is that a batch-resolved order never acquires
`FigaroCore` status, so the two facts a direct call proves here — the order is
resolved, and a first order's provenance leaf is committed in its agreement — are proved OFF-chain by the
guest and cannot be re-derived from calldata. The contract trusts the vkey, and
a named caller is how a vkey's authority reaches storage.

**What the counter still enforces itself**, because the proof cannot see live
chain state: the open period, the attribution already stored, the process
design's live and seasoned registration in the list of keys under the process design kind, each use's
seller's live and seasoned `MembersRegistry` stake, whether the process is
already a use in an earlier period, and whether that seller of the process is
already counted. The verifier deliberately checks none of these — it
owns the proof, the counter owns the reward's gates.

**Blast radius if the vkey were wrong**: a bad program could hand the counter
uses no resolved trade made, for process designs of its choosing — each still
gated by a live, seasoned registration and a live, seasoned seller, each
seller of a process counted once — taking a share of a period's allocation
from every honest designer, in proportion to the counts it handed over; the
release of the period does not grow with them (§ 48).
Because the attribution and the counted set are shared by both routes, it
could also hand over a use naming a direct-route process id: attributing that
process to a process design of its choosing, so the direct first order's call
reverts `AttributedElsewhere`, or pre-marking one of its sellers in
`sellerCounted`, so a later direct call for that seller reverts
`AlreadyCounted`. The pre-mark holds one (process, seller) pair per use it
hands over: the process's other sellers still count on a direct call. It could not
mint, could not reach bonds or resolution, and could not
withdraw anything — `RpgfMinter` still rewards only designers of record with a live stake. The mitigation is the same one the whole batch path already rests on:
the vkey is immutable, and a program change means a NEW verifier deployment,
reviewed as such.

**What a later verifier earns: nothing in florins.** The rewards contracts
know one verifier, and each link is fixed at deploy. The counter names its one
batch writer (`UsageCounter.batchVerifier`, immutable) and refuses every other
caller (`NotBatchVerifier`). A verifier refuses a counter bound to another
verifier (`UsageCounterNotBoundToThis`, in `FigaroBatchVerifier`'s
constructor), so a new verifier needs a new counter. `RpgfMinter` reads one
counter (`RpgfMinter.counter`, immutable). `FlorinToken` registers a minter
only by its deployer and only before `renounceDeployerMint`, which the deploy
scripts call, so no second `RpgfMinter` can ever mint.

It follows that a change to the proof program, which changes the key and so
the verifier, ends the batch path's florins on that deployment. The trades of
the new verifier run, bond and resolve as before. Their uses can be counted
only by a counter of their own, which no minter reads. The direct path and the
first verifier keep counting into the first counter. The same holds for a
verifier a stranger deploys with a program of its own.

This is accepted, because the other choice is an authority. Letting a later
verifier feed the reward needs a party that may name it after deploy: a
deployer that can still register a minter, or a counter whose writer can be
repointed. Either is a key that can redirect every designer's share, which § 3
refuses. So the proof program is treated as final at the deploy that fixes the
florin, and a later program is a new rewards deployment under a new token, or
a batch path with no reward.

**Related**: the two paths are DISJOINT — a batch-resolved
process never acquires `FigaroCore` status, and a `FigaroCore`-resolved one is never in a
batch, and a batch-path process id is derived under the verifier's EIP-712
domain. That is why one counted set serves both routes: counting a (process id,
seller) pair once is counting that seller of that process once. Both routes count into one tally (`tallyOf`),
so a count is the same whichever way its process reached the chain.


---

## 16. `UsageCounter` has no minimum-support floor — every counted seller is one count

**Looks wrong because:** one actor alone can stake a seller, register a
process design, resolve a process with itself and see it counted, and a floor
of distinct sellers below which nothing counts reads as the obvious guard.

**Is correct because:** no counting rule tells a fabricated counterparty from
a genuine one, and a floor only moves the line: three stakes cost three times
one. What a floor costs is real: it zeroes the early, thin use of honest
designs, and it makes a period's payout jump at a threshold someone chooses.
The tally counts each (process, seller) pair once, every seller is gated by a
live, seasoned member stake (§ 46), every process design by a live, seasoned
registration (§ 18), and every count costs its submitter gas that is never
returned (§ 17). The release of a period does not grow with the counts (§ 48),
so fabricated counts take a share of a fixed release and never enlarge it, and
every count is a public event that holders and the DAO read.

## 17. Recording costs gas and nothing else — no protocol charge, no burn

**Looks wrong because:** `recordUse` costs only gas, so fabricating counts looks
underpriced — an auditor's natural fix is a flat per-recording burn, or a
per-recording charge routed to the DAO treasury.

**Is correct because (both variants declined):** a burn does not tell a real
count from a fabricated one any better than the gas does; it raises the price of
both alike, and destroys real value to do it (the EIP-1559 base fee of every
recording is already burned at the protocol level). Routing the charge to the DAO instead is WORSE, not better: it inserts an
institution into the identity-free mechanical path (the mechanism must survive the
no-institutions stress tests, and the DAO is not yet instantiated), gives the treasury
usage-coupled revenue (exactly the value-accrual coupling the pure-Schelling-point florin
design refuses, and a fresh Howey fact), and turns permissionless recording into a charge
paid TO an entity. If the Sybil bound's algebra ever exposes a gap here, the reserve
lever is lengthening the withdrawal cooldown — which moves no tokens at all.

**The accepted posture (recorded so it is not re-litigated):** the ONLY non-recoverable
per-trade cost in the reward path is the network's own EIP-1559 base-fee burn — in base
currency, automatic, free of protocol machinery, and scaling with fake volume exactly as
with real. That this is the WHOLE per-recording cost is accepted, knowingly: together with
the live, seasoned stakes a count must carry, it is the residual anti-Sybil bite. A
farmer's counts take a share of a period's release and never enlarge it, since the
release reads no amount of use (§ 48), and every count is public, so the answer to
farming is what holders and the DAO's spending by judgment do with what they read.
Do not "fix" it by adding a protocol-side cost — both variants above
are declined and the door is closed on the family.

## 18. Usage accrual requires the process design to hold a live, seasoned registration stake — an unregistered key scores nothing

**Looks wrong because:** `recordUse` proves a real, resolved process named the
process design through its first order's provenance leaf, and its seller is staked — yet still reverts
`ProcessDesignNotLive` or `ProcessDesignNotSeasoned` (direct path), or skips the use (batch path),
unless the process design ALSO holds a live stake in the list of keys under the process design kind, registered at least the
seasoning time ago. A resolved, proven use that earns nothing reads like lost accrual.

**Is correct because:** the `processDesignHash` in the provenance leaf is otherwise a
`bytes32` a self-written agreement chooses freely, so without this gate a self-dealt
process could accrue counts to ANY `bytes32` and inflate `totalTallyIn` — the shared
denominator — at gas cost, taking from every honest designer. The gate is the DESIGNER-SIDE twin
of the member-stake gate on each use's seller: the tally counts only what a live stake has priced,
and seasoning makes that stake stand publicly before it earns (§ 46). Only process designs
are counted, so a registered key multiplies nothing: each seller of one process is one
count of one process design (§ 47). Direct path reverts (a standalone transaction that changed nothing; a call that
attributed the process keeps the attribution and returns); the batch path skips (see §19).

## 19. The rewards accrual never blocks batch resolution — a reverting reward gate does not unwind trade

**Looks wrong because:** `applyBatchAccrual` `continue`s past a use whose process is not
attributed or is attributed to another process design, a process design without a live or
seasoned registration, a seller without a live or seasoned stake, a process already a use in an
earlier period, or a seller of a process already counted, instead of reverting, and `settleBatch` wraps the whole call in try/catch,
emitting `BatchAccrualSkipped` and resolving the batch anyway. A reward write that can be silently dropped looks
like lost or manipulable accrual.

**Is correct because:** the accrual
is a REWARD-tier write inside a RESOLUTION-tier transaction. A reward gate that
reverts resolution lets one party block every co-batched trader's already-reconciled payouts — a free,
unauthenticated griefing vector (a poison claim naming a process design with no live
registration, or a seller not yet seasoned, or a seller who unstakes between prove and submit).
Tier separation is the doctrine: resolution must never be hostage to the reward. A use the
counter skips, and every use of a batch whose call reverts (a period boundary crossed in
flight, no period open yet or any more), stays uncounted,
and a later batch may prove it again — conservative under-pay, never over-pay. The sequencer
additionally pre-filters the claims the counter would skip, so a batch carries few.

**The gas leg: a starved accrual is not skipped.** The catch covers the counter's gates only. The
verifier forwards at most 63/64 of what remains (EIP-150) and keeps 1/64, and at sixty-four uses
that 1/64 covers the tail after the call (the root write, the batch id, the events), so without a
check a band of gas limits would land the batch with its accrual starved and its uses uncounted.
The counter reads its whole-call gates (the writer, the period, the provenance leaf) before its
loop, for a few thousand gas; a failed call that hands back less than 1/32 of the gas the frame
held before it therefore consumed what it was given, and `settleBatch` reverts
(`AccrualStarvedOfGas`, `_applyAccrual`). The 1/32 leaves room for a registry read one frame down,
which hands the counter back at most 1/64 of its remainder.

The check holds on a chain that prices new state apart (EIP-8037,
https://eips.ethereum.org/EIPS/eip-8037, read at its specification). There the gas a contract
reads leaves out a reservoir that exists only for a transaction above the per-transaction cap, and
a state charge is taken from the reservoir first and from the readable gas after. A gate's refusal
is a revert, which hands the callee's remaining gas back with the state charges it made, so it
still reads as a refusal. A call that cannot pay a charge of either kind halts, and a halt leaves
the callee nothing to hand back, so it still reads as starved. This project's relay sends no batch
above the cap (`DEFAULT_SETTLE_GAS_CAP`, `prover/sequencer/src/gas.rs`), so its batches carry no
reservoir and every charge comes from the gas the verifier reads.

The revert stays because `settleBatch` is open to anyone. An observer can copy a relay's pending
call and send it first with a gas limit inside the band. Without the revert, that copy lands the
batch with its uses uncounted. The relay's own send then fails its root check, because the root
has moved. So anyone could leave designers' uses uncounted for the price of one batch's gas. With
the revert, the copy fails, the root stays, and the relay's batch lands with every use counted.

The relay that sends its own batch keeps it out of the band: a batch that carries uses is sent with
at least its plan, which counts `SETTLE_GAS_PER_USE` for each use, never past the batch's ceiling
(`gas::settle_send_gas_limit`, `docs/SCALING_STRATEGY.md` § "What a batch may cost the relay").
The node's estimate is the lowest gas at which the call does not revert. A limit at that estimate
plus its headroom is not tied to the cost of a use, so it could still revert the relay's batch here. A use a batch leaves uncounted for another reason, a
gate of the counter, is proved again by whoever sends its claim; a stranger's relay may choose
another gas limit, and loses only its designers' counts until someone sends their claims again.

The probe `test_settleBatch_gasStarvationProbe` (`test/core/verifier/FigaroBatchVerifierTest.t.sol`)
walks the gas limit down from a full run at one, sixteen, thirty-two and sixty-four uses. It
asserts that no limit lands the batch with `BatchAccrualSkipped`, and that the relay's plan is at
or above the lowest gas that lands the batch. `test_settleBatch_aStarvedAccrualRevertsTheBatch`
sends sixty-four uses at 95% of a full run, inside the band that landed them uncounted before the
check, and the batch reverts by name.
`test_settleBatch_aCopiedCallSentFirstAtAStarvingLimitRevertsAndTheRelaysSendLands` holds the
reason: a third party's copy at a starving limit reverts, and the same batch sent afterwards at
its plan lands with every use counted.

## 20. The member-stake gate on the seller of record is retroactive — usage must be recorded while the stake is live and seasoned

**Looks wrong because:** a seller who requests withdrawal doesn't merely stop FUTURE trades
counting — none of their resolved-but-not-yet-counted processes counts while their stake is
down, and a new stake must stand the seasoning time again before they count. A seller can
even do it deliberately to deny a specific designer the usage for a while.
That reads like a griefing hole.

**Is correct because:** the chain cannot
see WHEN a process resolved (`FigaroCore` stores no per-order timestamp), which is
the same reason `sellerCounted` is global — so the stake and its seasoning can only be gated at
RECORDING time, never at resolution time. No stateless on-chain fix exists. The mitigation is a
habit, not state: usage is recorded AT RESOLUTION (`createCapabilityExecutors.ts`, right after
`resolveProcess` confirms), when a seasoned seller is definitionally still staked, closing the
normal window; a seller not yet seasoned is reported as deferred and counted once it is. The
denial is not lost usage: `sellerCounted` is once-ever and tied to no period, and a seller can
stake again at once, so an uncounted seller is counted in whichever period is open when it is
next presented with its stake live and seasoned, on either route, unless its process was
already a use in an earlier period (§ 43). It is lost only once the last period has closed. The
residual grief is self-limiting — to deny a designer the griefer must stay unstaked, forfeiting
their own eligibility, locking their stake for the cooldown and seasoning a new one, and it
defers the count rather than erasing it. Accepted as the cost of the stateless Core.

## 20a. The member-stake gate on the designer is read at the claim, not across the period

**Looks wrong because:** `RpgfMinter.claim` requires the claimant to hold a live
`MembersRegistry` stake in the claim's block only (`NotLiveMember`; `claimable`
quotes a non-member zero). A designer can register, claim and request withdrawal
in one transaction from a contract wallet, so the gate does not require membership
across the period the usage accrued in. That reads like a gate a wallet can rent
for one block.

**Is correct because:** the stake is a stake, not a history. What the one-block
rental costs is the registration stake locked for the cooldown, per claim
(0.05 ether for 28 days on the public networks; the devnet sets a stake of 0.001 ether and no wait, `_deployRegistries` `script/Deploy.s.sol:125`),
which is the same price the seller-side gate puts on an identity (§20), and a
withdrawal request withholds every later claim until the wallet registers again,
since `registered` clears at the request. The alternative, reading membership at
accrual time, would have `UsageCounter` resolve each counted process design to its designer
through the list of keys under the process design kind and read that designer's membership — new reads
and a new arrow between the registries for every usage counted, to enforce a
continuity the stake does not promise. The claim is the one moment the designer
acts, so the gate reads there, stateless, as every other gate in the minter does.

## 21. Batch-path resolve is a `ResolveProcess(processId, runningTotal)` authorization — no nonce, no deadline

**Pattern**: `FigaroCore` authorizes resolution by presence — `resolveProcess`
requires `msg.sender == ps.rootBuyer`, over the orders the process holds at
that call. The batch path replaces presence with an EIP-712 authorization over
`ResolveProcess(bytes32 processId,uint256 runningTotal)` in one of two
forms: the buyer's ECDSA signature, which the guest (`prover/lib/src/kernel.rs`
`apply_resolve`) recovers and requires to equal the root buyer; or bytes the
buyer's own account code validates for the digest (ERC-1271), which
`FigaroBatchVerifier` checks against the buyer's code at resolution (§ 4). The
guest refuses either (`StaleResolveAuthorization`) unless the process's
cumulative value when the operation applies is the authorized one. No nonce,
no deadline.

**Why it looks wrong**: a nonce-less, deadline-less authorization signature is
the canonical replay-attack shape; every EIP-712 checklist flags it.

**Why it is correct**: the authorization binds the state it was given for.
A signature is held, by the buyer or by a relay, between its making and its
application, and anyone holding it may apply it; the guest resolves every
order the process holds at application. The cumulative value is the Core's
accumulator: it rises strictly at every commit (every payment is at least 1),
so a signed value names at most one prefix of the process's commits, and the
resolve pays exactly that prefix, every order of which the buyer co-signed.
Signed over the value the process holds, a later commit moves the value past
it and the authorization is refused for good; the buyer signs again over the
new value if it still accepts. Signed over a value the process has not yet
reached, it pre-authorizes exactly the orders that bring the process there:
the relay holds it, and it applies once the buyer's own commits reach the
value. Only the buyer signs it, so this is buyer dominance. The binding is to
the state, so no nonce, counter or clock is needed and none
enters the Core. A replay needs a second state in which the same message
authorizes something again, and that state cannot exist: after a process
resolves, its orders leave status 1 and its active count is zero, so a
replayed resolve fails the guest's own state gates (`OrderNotCommitted` /
`NoActiveOrders`), and that state rides the on-chain state-root chain, so no
relay can rewind it. The domain pins `chainId` and the VERIFIER as
`verifyingContract`, so the signature cannot travel to another chain, another
verifier, or to `FigaroCore` (whose domain — and authorization model — differ;
the two paths never share a signature, see `SCALING_STRATEGY.md`). A deadline
is absent because the message's meaning is time-invariant: it authorizes the
resolution of the process at the value the buyer signed, which pays exactly
the prefix that value names, so late submission delivers precisely that.
`formal/RelayState.tla` `ResolveSpec` models it, and binding the signature to
the value is what holds `ResolvePaysSignedPrefix`; the wallet-code form binds
the same digest, so the same holds of it (each property and its mutation:
`docs/VERIFICATION_MAP.md` § "7) TLA+ formal models — current posture"). The asymmetry against `FigaroCore` is the deliberate cost of the
batch universe: `msg.sender` does not exist inside a proof, so authorization
must be carried as a signature or as bytes the buyer's code answers for, in
its minimal sufficient form.

**The wallet-code form's residual.** The verifier asks the buyer's code with
the gas left, before any token moves, so the question it asks is about the
state before the batch; the relay asks the same code the same question against
the latest block at its door and at batch formation
(`prover/sequencer/src/submitter.rs`, `check_wallet_code`). Any
refusal reverts the whole batch, because the proven root already holds the
resolve, so the entry cannot be dropped alone. A wallet's code can answer yes
to every `eth_call` and no in the transaction (branching on `tx.origin`,
`gasleft()` or a block field) at no cost and with no state change, so the
relay's re-ask after the revert may name nobody. The relay then dead-letters
the refused batch's wallet-code resolves alone, re-submittable, counts each
buyer in the adversarial signal, and re-queues every other operation
(`classify_deterministic_revert`). Such a wallet's cost is its own
resubmission; each co-batched operation it sinks spends one of its three
re-queues. When the chain refuses a batch with no wallet-code operation in it
and no re-read names anyone (a revoker who re-approved in time, a token whose
transfer reverts), the relay does not drop the whole batch, since most of its
operations did nothing wrong. It splits the refused set until the culprit
stands alone (`Mempool::isolate`); the splits, the round cap and what `/status`
shows are in `prover/sequencer/README.md` § "Mempool bounds". The split
budget is finite, so a batch with more offenders than it covers can still
cost an honest operation its batch; and while the isolation runs the queue
waits and deferral windows keep running (`formal/RelayState.tla`
`IsolateSpec`: `HonestNeverDroppedForAnother`, which `WholeBatchOnUnnamedRevert`
TRUE, the old relay, fails). The relay's gas plan for
the wallet's own code (`WALLET_CODE_EXECUTION_GAS`) and for the bytes'
length (`MAX_WALLET_AUTHORIZATION_BYTES`) is the relay's, never the protocol's:
the verifier sets no gas limit on the code, and the stream's 16-bit length
bounds the bytes at 65,535 (§ 45), so code that needs more than the relay
plans resolves through a relay that plans more or a batch its wallet submits
itself.

**The wallet-code attestation's residual.** An attestation in the wallet-code
form (§ 4) reverts the batch when the party's code refuses it, as a wallet-code
resolve does. The verifier could skip a refused entry and let the batch land,
since an attestation moves no token and no state, and it once did. A skip is
unsound against the submitter's gas limit. The verifier asks with all the gas
left and sets no cap, so the call receives 63/64 of it (EIP-150) and the batch
keeps 1/64; as § 19 measures for the accrual, a large enough batch finishes on
what it keeps. `settleBatch` is permissionless, so anyone holding the proof
could choose a limit that starves a validation the code would have passed, and
land the batch without the attestation. No reading of the gas left closes
that: a call starved in the account's own frame leaves at most 1/64, but most
smart wallets are a proxy that delegates to an implementation, and a
validation starved one frame down hands the proxy back the 1/64 it kept, which
reads as an ordinary refusal. A fixed gas amount forwarded to the code would
close it and would put a gas figure in a contract nobody can change, which a
repricing then makes wrong. So any answer but the magic value reverts the
batch by name (`WalletCodeAttestationRefused`; `AttesterHasNoCode` for an
account with no code): a batch that lands carries the `Attestation` of every
`0x05` entry in its stream
(`test_settleBatch_walletCodeAttestation_gasStarvationProbe` and
`…_gasStarvationProbe_throughADelegatingWallet` walk the limit down, in the
account's own frame and one frame below it, and find every landing carries the
attestation). The cost is the resolve's: code that refuses in the transaction
what it validated for the relay reverts any batch carrying its attestation.
The relay plans the same `WALLET_CODE_EXECUTION_GAS` for the attestation's code
as for the resolve's, asks the code at its door and at batch formation, and
after a refused batch that names nobody dead-letters the wallet-code operations
alone, attestations included, re-submittable, counting each party in the
adversarial signal (`classify_deterministic_revert`). Because the verifier
forwards the code all the gas left, code can cost more at inclusion than in
the relay's check; the relay answers with headroom over the node's estimate
and a per-batch ceiling it never sends past, so such code costs it no
transaction or at most that ceiling. The send's limit, the ceiling and its
margin are stated once in `docs/SCALING_STRATEGY.md` § "What a batch may cost
the relay".

---

## 22. The site has no pinning account — a browser with no node and no service publishes nothing

**Pattern**: no build carries a pinning credential, on any chain.
`activePublishTarget` (`frontend/lib/shared/ipfsService.ts`) pins through the
wallet's own IPFS node, else a pinning service the user chose with its own
token, both stored in that browser only (`frontend/lib/shared/userEndpoints.ts`,
set at `/endpoints`), else the node the build names (the devnet's
local Kubo; a public build names none). The service is reached through the
interface the user names, from those registered in
`frontend/lib/shared/contentPublishers.ts`; a service that pins an address
serves only beside a node. With none, every publish and erasure
is refused with one line, `NO_PUBLISH_TARGET_LINE`, before any request is
sent, and a publishing page shows that line with a link to the setting
(`frontend/components/shared/PublishTargetNotice.tsx`).

**Why it looks wrong**: A visitor with no node of its own cannot publish a
profile, a clause, an assembly or the agreement checkout pins until it sets
one; a site account would let it publish at once.

**Why it is correct**: A credential compiled into a public bundle belongs to
whoever holds the account: its payload names the holder, and the account is a
central dependency that can withhold or unpin what is published through it.
Content stays with its party (`docs/DATA_LAYER.md`), so durability is the
publishing wallet's: it pins, it pays, it erases (RELEASE_READINESS Task 6). A
test network runs the same code as mainnet, so the rule is one for every
chain. Content integrity never rested on the account: every registry read is
digest-checked against the on-chain anchor (`Anchored<T>`).
`frontend/tests/lib/ipfsService.test.ts` holds that no build source reads a
site pinning token and that, with no node and no service set, a publish sends
nothing.

---

## 23. The reward counts process designs alone — see § 47

The counter, the minter, the verifier's usage interface and the proof program
carry no kind: a count is one seller of a resolved process, attributed to the
one process design its first order names, and a claim names process designs
alone. Why one process is attributed to one process design is § 47; why that process design's
stake is read at the count and at the claim is § 18 and § 41. A clause key, an
`agreementHash` and a `processDesignHash` are not told apart by their bytes,
and nothing needs to tell them apart: only the list of keys' process design entries is read, so a
stranger who stakes a process design's bytes as a clause or an agreement holds
a listing in that registry and nothing of the process design's reward.

**Tests**: `test_aStrangerCannotClaimAProcessDesignItDidNotRegister`
(`test/rewards/RpgfIntegrationTest.t.sol`); `isDesignerIsTheLiveRegistrant`
(`certora/RpgfMinterAuthor.spec`).

## 24. The assembly root is a merkle tree over registered agreement hashes — membership is proved, never looked up

**Pattern**: An assembly's `processDesignHash` is a merkle root built with the
assembly tree's own leaf convention, `keccak256(keccak256(processLeafDomain ‖
key ‖ dataHash))` with `processLeafDomain = keccak256("figaro-process-design-leaf")`, over one
leaf per agreement — key the agreement's `agreementHash`, content the canonical
`{"agreement":i,"clauses":{…}}` — plus, when any are composed, the process clauses
leaf (`keccak256("figaro-process-clauses")`). Only the assembly leaf carries the
domain word, which is what stops an agreement-format tree from opening one
(`docs-site/site/protocol/clauses.mdx` § "How a process design composes from
registered agreements"). The list of keys' process design entries stores the root and
a URI and checks nothing about the agreements inside it; the list of keys' agreement entries
knows no process design. No contract and no proof program proves an
agreement's membership: the counter proves only a first order's provenance leaf
under `checkoutHash` (§ 47), and the SDK rebuilds the tree.

**Why it looks wrong**: An assembly that composes registered agreements reads
like it should hold an on-chain list of them, and the list of keys like
it should refuse an assembly naming an unregistered agreement. A proof
supplied by the caller reads like trust handed to the caller.

**Why it is correct**: A list stored in the list of keys under the process design kind, or a lookup into
the list of keys' agreement entries at registration, is an edge from an
entry of one kind to entries of another, and the list of keys holds no such
edge: it gives no kind a rule of its own and takes each key as given
(the header above `KeyRegistry` in `src/registries/KeyRegistry.sol`: no registry reads
another or curates). Process designs use
agreements, agreements use clauses, and neither knows what uses it. The root carries the membership instead: an agreement leaf
either hashes up to the registered `processDesignHash` or it does not, so the
caller can supply nothing the root did not already commit, and a wrong
`agreementHash` or agreement content derives a leaf that is not in the tree. A
process design that names an agreement nobody registered is published like any
other content, and readers that cannot hydrate an agreement do not offer the
process design. No registry refuses the reserved terms key: the list of keys
reserves no key but zero under any kind (`src/registries/KeyRegistry.sol`),
and a registration under it is a listing no reader hydrates as an agreement,
since no document's clauses hash to it. The reward needs no membership proof: every process design's
tree is public, so a stranger's checkout names a real (agreement, process
design) pair as easily as a fabricated one, and such a proof would check only
that the declared bytes agree with each other (§ 47).

**Tests**: the SDK rebuilds the agreement leaves, the process clauses leaf, the root and
the membership proofs of `test/fixtures/process-design-vectors.json`
(`sdk/tests/assemblyParity.test.ts`).

## 25. An assembly's agreements are ordered — one registered agreement may hold two agreements

**Pattern**: The agreements of an assembly are a sequence, and each agreement leaf
carries its 0-based index in its content (`"agreement":i`). Two agreements may
name the same `agreementHash`; their leaves differ by index and by the order
agreement's own fills.

**Why it looks wrong**: A set of agreement hashes is the smaller structure and
needs no index; a repeated key in a merkle tree looks like a duplicate leaf an
indexer would double-count.

**Why it is correct**: A design repeats its terms: two couriers on one
process, or two sellers adding value under the same terms, are two orders under one
registered agreement, and a set root cannot express that. The index makes each
leaf distinct, so the root commits the multiplicity, and the topology — which
agreements each one follows — is a fill of the agreement, inside the leaf,
never a field of the registered agreement. The reward counts no agreement: a
process counts for its process design whatever agreements its orders run, and
each of its sellers is counted once (§ 43), so a repeated agreement adds no
count.

**Tests**: the third vector assembly in `test/fixtures/process-design-vectors.json`
holds one `agreementHash` in two of its three agreements, and every parity leg
rebuilds its distinct leaves and its root.

---

## 26. The batch path validates no content and reads no registry — a batched attestation binds what the coordinator binds

**Pattern**: The proof program and `FigaroBatchVerifier` check a batched
attestation exactly as `AttestationCoordinator` checks a direct one, and no
further (`SCALING_STRATEGY.md` § "What a batched attestation carries";
`validate_attestation_witness`, `prover/lib/src/kernel.rs`). The witness is a
pair of fingerprints, so neither the guest nor the verifier ever holds a
clause's spec or content, and the verifier's constructor names no registry.
An attestation of the reserved provenance leaf passes on inclusion; whether
that leaf names a process design with a live registration is asked only when
a first order's usage claim rebuilds it (`UsageCounter`, `apply_usage_claims`),
and no contract asks whether the agreement it names is registered.

**Why it looks wrong**: A proof system can run any computation, so a reader
might expect the batch path to check each attested content against its spec
inside the proof, and the chain to vouch that the spec is registered.

**Why it is correct**:
1. The direct path validates no content on the chain: the coordinator binds
   fingerprints. The batch path binds the same ones, so "the same checks
   apply" holds of attestations on both paths (`docs/VERIFICATION_MAP.md` §
   "E-13 — the two paths, operation by observable").
2. A content check inside the proof would be no evidence to any reader. The
   attestation's signature covers `orderHash`, `clauseId`, `stage` and
   `contentRef`, and the re-emitted `Attestation` event is the coordinator's;
   nothing on the chain could show whether a check ran, and a relay could
   choose either way. Whoever holds disclosed content compares it with the
   spec named by its clause key, on both paths, and a signer's tool checks it
   before signing.
3. The Core does not depend on the registries layer. A builder who uses the
   Core alone loses nothing, and the verifier makes no call to any registry.
4. A registry check inside a batch would let one party's attestation, naming
   a clause key no one registered, revert every other party's batch. A clause
   key nobody registered is attested through the coordinator and through a
   batch alike.
5. The verification key fixes the Core's rules and the coordinator's checks,
   and no clause format, so the format's rules can change with no new key,
   just as registering a clause, an agreement or a process design needs none.

What a party gives up is having its own content checked inside the proof.
Since the witness is fingerprints, neither a relay nor a proving network ever
sees a party's content.

**Tests**: `prover/lib/tests/attestation_vectors.rs`
(`a_batched_attestation_emits_the_coordinator_s_event_bytes`, against
`test/core/attestation/AttestationVectorsTest.t.sol`);
`prover/script/tests/guest_program.rs`
(`guest_program_rejects_a_witness_whose_leaf_the_agreement_does_not_hold`);
`prover/lib/tests/usage.rs`
(`a_provenance_attestation_is_accepted_on_inclusion_alone`,
`a_provenance_attestation_of_an_uncommitted_leaf_is_refused`);
`test/core/verifier/FigaroBatchVerifierTest.t.sol`
(`test_permissionless_anUnregisteredClauseKeyIsAttestedThroughABatch`);
`test/core/verifier/BatchVerifierNeverRegistersTest.t.sol`
(`test_theVerifierMakesNoCallToAnyRegistryReadOrWrite`);
`prover/sequencer/tests/sequencer.rs`
(`an_attestation_in_another_witness_shape_is_refused_without_logging_its_values`).

## 27. A state-neutral batch's proof can land twice — the root check is the replay guard, and it is inert there

**Pattern**: `settleBatch` guards against a second landing by one check,
`pv.prevStateRoot == stateRoot`. A batch that moves no state — usage claims
only, or attestations only — has `prevStateRoot == newStateRoot`, so after it
lands its proof still names the current root, and anyone may land it again
at any later time, until a batch that moves the root lands. The verifier
bounds the committed clock only to be no later than the block's, never its
age: a bound on its age would also stop a buyer whose own proof of a resolve
was slow, on a path with no other way out, and each commit's deadline is held
against the landing block whatever the clock (`DeadlineExpired`).

**Why it looks wrong**: A proof that can be submitted twice is the canonical
replay shape, and the verifier logs `BatchOperations` and `BatchSettled` again
under a new batch id.

**Why it is correct**: The second landing has no effect a reader or a party
relies on. Such a batch carries no net position, so no token moves. Every use
it carries meets the counter's once-ever `sellerCounted` set, which holds for
both routes, and is skipped: the tally and the period total do not move.
Re-emitted attestations are copies of the first landing's — the same order
hash, attester, clause, stage and `contentRef` — so a reader that keys evidence
by those fields reads nothing new; one that counts raw events sees a repeat,
at a later block: the block of a repeat is never the time an attestation was
made, which is the block of its first landing. A use the counter skipped at
the first landing, for a seller whose stake had lapsed or was not yet seasoned, is counted at a later
one in the same period if the stake is live and seasoned then; anyone could prove that use
afresh, so the repeat gives nothing a new proof would not. A nonce in the public values would add
state to the verifier to refuse a call that changes nothing. A batch that moves
the root cannot land twice: its prev root is no longer current.

**Tests**: `test_settleBatch_aStateNeutralBatchLandsTwiceAndCountsOnce`,
`test_settleBatch_aStateNeutralBatchLandsAgainDaysLaterAndCountsOnce`,
`test_settleBatch_aStateNeutralBatchLandsAgainAfterItsPeriodAndCountsNothing` and
`test_settleBatch_aSkippedUseIsCountedWhenPresentedAgain`
(`test/core/verifier/FigaroBatchVerifierTest.t.sol`);
`test_settleBatch_revertsOnStaleRoot` (a batch that moved the root).

---

## 28. `FlorinToken.mint` checks the supply cap although the minters' caps already bound it

**Pattern**: `mint` reverts with `SupplyCapExceeded` when `totalSupply() +
amount > MAX_SUPPLY`. The minter registry already makes that impossible:
`registerMinter` refuses a cap that would take `totalRegisteredCap` past
`MAX_SUPPLY`, and `mint` refuses an amount past the minter's own cap
(`MinterCapExceeded`), so the supply is at most the sum of the caps.

**Why it looks wrong**: A check that cannot fire is dead code, and dead code
in a token reads as either a misunderstanding or a hidden path.

**Why it is correct**: The check states the cap in the token itself, at the
one function that creates florins. A stranger who reads `mint` sees the
billion bound there, without first proving the registry's arithmetic across
`registerMinter`, `minters` and `totalRegisteredCap`. It costs one storage
read per mint and changes no outcome. `mint` makes no external call, so it
carries no reentrancy guard.

**Tests**: `test_CannotRegisterMinterIfCapExceedsMaxSupply` (the registry's
bound), `test_MintMakesNoExternalCall` and
`test_MintWritesOnlyTheTallyTheSupplyAndTheBalance`
(`test/rewards/FlorinToken.t.sol`); the Echidna property
`echidna_max_supply_never_exceeded` (`src/echidna/EchidnaFlorinToken.sol`).

---

## 29. Public pieces no code of ours reads stay for a stranger's reader

**Pattern**: Each piece below is public, and no contract, SDK reader, page,
relay or agent in this repository reads it (searched over `src`, `sdk/src`
without its ABI lists, `frontend`, `prover/sequencer/src`, `scripts` and
`ecosystem-agents`; tests and ABI lists are not readers).

**Why it looks wrong**: Surface nothing reads is surface to audit for nothing.

**Why it is correct**: Each one answers a question a stranger asks of the
chain without trusting this project's software or documents.

| Piece | What it gives a stranger | Who would read it |
|---|---|---|
| `FlorinToken.MinterRegistered(minter, cap)` | The list of every wallet that may mint florins and its cap; the `minters(address)` getter answers only for an address already known | Anyone checking the florin supply plan against the chain, from the token's logs alone |
| `FlorinToken.DeployerRenounced()` | The block from which no minter can be registered and the deployer cannot mint; the `deployerMintRenounced()` getter says only that it has happened | Anyone checking from the token's logs alone that the minter list is closed, and when it closed |
| `MembersRegistry.MemberWithdrawn(member, amount)` | The receipt of the release: the stake left the registry, to which wallet, and how much. De-surfacing is `MemberWithdrawalRequested`, which the readers fold | The member, or anyone auditing the registry's balance against its stakes |
| `registeredAt` in the list of keys' `bindings(kind, key)`, read under the agreement kind | The block timestamp at which the key was registered, which our readers test only against zero (the counter reads the list of keys' for seasoning, § 46) | Anyone who asks whether an agreement was on the chain before a given order committed, or who orders the registry's entries by age |
| `UsageCounter.PERIOD_COUNT()` | The number of periods, 256, as a constant of the bytecode; our readers call `periodCount()`, which returns it | Anyone reading the schedule's length from the verified source and its getter alike |
| `RpgfMinter.finalize(upTo)` | Writes the allocation and the sum released of every closed period up to `upTo`, in order, without a claim; our tooling claims, and `claim` finalizes up to its period itself | A stranger who wants a period's allocation written and logged (`PeriodFinalized`) before any designer claims, or who finalizes a long run of periods in chunks (§ 48) |
| `amount` in the list of keys' `DepositWithdrawn`, for an entry of any kind | How much stake left the registry with this withdrawal, which the SDK's parsers skip | Anyone auditing a registry's balance against the stakes paid in and paid out, from the logs alone |

A commit-time guard, `scripts/lint-contract-surface-read.sh`, holds this
entry: it refuses a commit that leaves a public function, variable or event of
the Core, the registries, the designer rewards or the composability contracts
with no reader in the contracts, the deploy scripts, the SDK, the app, the
relay, the scripts or the agents' runtime, unless an allowlist line cites the
entry that says why it stays.

---

## 30. Topology is not in the commitment struct

**Pattern**: The `Commitment` both parties sign
(`src/core/kernel/CommitmentTypes.sol`) carries the process, the parties, the
token, the payment, the running total, the `checkoutHash`, the salt and the
deadline, and no parent order. Which order follows which is in the agreement
body (its topology leaf, `Agreement.follows`), bound by the `checkoutHash`, and no event
carries the body's address.

**Why it looks wrong**: A process's shape reads as part of what the parties
bond to, and leaving it off the struct reads as a loss: the chain events alone
do not show the graph of orders.

**Why it is correct**: The bonds are sized by the running total alone, and a
commitment with a wrong running total never commits, so the edges size
nothing (`THEORY.md` § "Topology is not in the Core"). A field in the struct
that the Core neither reads nor checks adds calldata to every commit for a
graph the Core does not use. The parties still sign the edges, since the
agreement body hashes into the `checkoutHash` they sign. A wallet outside the
trade reads the design's edges between its entries from the registered
process design (`planProcessOrders`, `sdk/src/reconstructOrders.ts`), never
from an event. It never matches an entry to an order by commit position,
since the Core fixes no order among sibling orders (§ 32).
The counter-signer reads the edges first, and checks each one before it signs
(`followedOrderIssues`, `sdk/src/projection.ts`; `DATA_LAYER.md`, "The
counter-signer is the first reader of the edges").

**History**: Each earlier version of the Core held the edges in a different
place. Version 3 took a list of parent order ids at each sub-order and
validated it on the chain: each id existed, was in the same process, was not
past the tail and was not repeated, up to four
(its `_validateUiParents`). It took the bond's
parent from the process's tail, never from that list. Version 4 put the
parents in the signed struct, `SubOrderCommitment.parentOrderHashes`, signed
and not validated. Version 5 moved them
into the agreement. The repository's history starts at version 5, and no
document states a reason for the move. The reason above
is the one that stands: the bonds read only the running total, and the
counter-signer and the registered process design give each reader the edges.

**Tests**: `COMMITMENT_TYPEHASH is the hash of the type string CommitmentTypes.sol declares`
(in `sdk/tests/commitments.test.ts`) pins the struct's fields.

---

## 31. The topology leaf has a shape of its own

**Pattern**: The orders an order follows are a leaf of the agreement format,
not a registered clause, and not a reserved key in the clause-leaf shape. The
leaf is `keccak256(keccak256(TOPOLOGY_LEAF_DOMAIN ‖ uint256(n) ‖ dataHash))`,
with `TOPOLOGY_LEAF_DOMAIN = keccak256("figaro-agreement-topology")`, `n` the
number of edges and `dataHash` the `keccak256` of the canonical JSON
`{"follows":[…]}`: an inner preimage of 96 bytes, where a clause leaf's and the
provenance leaf's are 64 (`computeTopologyLeaf`, `sdk/src/agreement.ts`;
`docs-site/site/protocol/clauses.mdx` § "How an agreement composes from clauses"). No contract and no proof
program holds the domain.

**Why it looks wrong**: The provenance leaf, the format's other leaf, takes
the clause-leaf shape under a reserved key, and the two format leaves read as
if they should share one convention. A leaf no contract can rebuild also
reads as a leaf no one can prove, and `AttestationCoordinator` cannot attest
it.

**Why it is correct**: A key in the clause-leaf shape is a key anyone can
register and attest under. The list of keys' `register` accepts any nonzero
key, `AttestationCoordinator` opens any key proved under the `checkoutHash`,
and no registry refuses a key but zero (`src/registries/KeyRegistry.sol`). A
third reserved key in that shape would be a clause anyone could list and
attest. A leaf of another length
opens under no clause key, so it is registered nowhere, attested nowhere and
counted nowhere, with no contract and no verification key moved. On chain a
data hash is a `bytes32`; off chain the SDK refuses a withheld clause whose
`dataHash` is not 32 bytes (`hashClauseData`) and a clause entry under
`TOPOLOGY_LEAF_DOMAIN` or `PROVENANCE_LEAF_KEY` (`agreementLeaves`,
`sdk/src/agreement.ts`), so no entry of a served agreement rebuilds either
format leaf, and `anchorAgreement` refuses a document that tries
(`sdk/tests/topologyLeaf.test.ts`, `sdk/tests/anchored.test.ts`). The leaf's
exact shape, and the domain word that keeps an assembly leaf of the same
length apart from it, are in `docs-site/site/protocol/clauses.mdx` § "How an
agreement composes from clauses". What the shape costs is that nothing can attest the edges, which
matters nowhere, since they never change after commit. A reader proves them by rebuilding the root
from the signed agreement, which carries them in full.

**Tests**: `sdk/tests/topologyLeaf.test.ts` (no clause key and data hash
reproduce the leaf; the inner preimage lengths; the coordinator's rebuilt
leaf does not open; the root moves with the edges, and an empty list differs
from no leaf); `sdk/tests/projection.test.ts` (the sign gate refuses a
design-built agreement whose topology leaf is absent or malformed, or names
another number of orders than its design entry follows entries).

---

## 32. A reader names the opening order from the chain, and the edges from the agreement

**Pattern**: Two facts about a process's orders have two sources, and a
reader keeps them apart. Which order opened the process is the Core's fact:
the opening order is committed with a zero `processId`, and its cumulative
value is its own payment (`InvalidRootRunningTotal`, `FigaroCore.commit`;
the same refusal in the proof program, `prover/lib/src/kernel.rs`). Both
paths carry `payment` and `runningTotal` in `OrderCommitted`, and
`isProcessRoot` (`sdk/src/state.ts`) reads them. Which order follows which is
the agreement's fact: the topology leaf, `Agreement.follows`
(`sdk/src/agreement.ts`), off the chain. A reader takes the opening order
from the event and the edges from the leaf, and derives no edge from the
event's figures. While an agreement is absent or unread, its order's edges
are unknown: the page shows none, and the order is never named the opening
order on that ground.

**Why it looks wrong**: Bonding and topology are separate layers (§ 30), so a
test on `runningTotal` in a reader of the process's shape reads as the
Core's arithmetic deciding the graph. And an order with no known edges reads
as an order that follows nothing.

**Why it's correct**: The test decides no edge. It answers one question the
Core itself answers at commit, which order opened the process, and a later
order always carries a cumulative value above its payment, since `commit`
refuses a zero payment (`ZeroPayment`). The edges stay the parties' own,
signed under the `checkoutHash` and absent from every event. Reading
"unknown" as "follows nothing" names a later order's seller as the opening
order's whenever one agreement has not loaded; an agreement is content off
the chain, and a failed or pending read of it is the ordinary case
(`docs/OPEN_WORLD.md` § 1).

**Tests**: `frontend/tests/lib/processModelRoot.test.ts` and
`frontend/tests/components/OrderTimelineRoot.test.tsx` (a two-order process
whose later order's agreement carries no leaf, is unread, or carries an
empty list: the opening order named is the chain's, and no edge is shown for
unknown edges); `ecosystem-agents/runtime/tests/analyst.test.mjs` (the same,
and a batched process read from the verifier's events);
`frontend/tests/lib/batchTopologyLeaf.test.ts` (a batched two-order process
read from the verifier's events: the order page's process model and the
evidence file's contract section each read the sub-order's edge from its
leaf); `sdk/tests/state.test.ts` (`isProcessRoot`).

---

## 33. A private set carries its own blinding value

**Pattern**: A set of fields (a clause's top-level `fields`, or one
`stages[N]`) that declares a private field declares exactly one blinding
field: a top-level `string` of format `bytes32-hex`, required, private, with
no `default`, marked `"blinding": true`. A set with no other private field
declares none, and no set mixes public and private fields
(`parseClauseSpec`, `sdk/src/clauses/spec.ts`; the published definition,
`sdk/src/clauses/clause-spec.schema.json`). The party that fills the set draws
the value fresh for each commitment or attestation (`withFreshBlinding`,
`withClauseBlinding`, `sdk/src/projection.ts`; `prepareAttestationContent`,
`sdk/src/agent/autonomous.ts`). The sign gate refuses a spec that names the
blinding field in a designer's, catalog's or profile's fills list, a zero
value, and one value carried by two clauses of one agreement
(`validateCommitmentAgreement`).

**Why it looks wrong**: The commitment already carries a random 32-byte
`salt`, so a second random value reads as a duplicate. A value declared in
every private spec reads as boilerplate the SDK could add on its own, under a
reserved key. And a public clause carrying none reads as an inconsistency.

**Why it is correct**: The commitment's `salt` is the order's identity, not a
secret: `OrderCommitted` emits it on both paths (§ 5, § 12), so a value
derived from it is public and blinds nothing. A private value of few
possibilities is published only as a fingerprint: the clause's data hash
under the `checkoutHash`, and a witness's `contentRef`, while the spec is
public. Without a random value inside the hashed bytes, anyone confirms the
value by hashing each guess. The value sits inside the set as a declared
field, so it is hashed as every field is and nothing in the hashing or on
chain treats it apart (`sdk/src/clauses/clause-spec.schema.json`); the
validator and the encoder take a `bytes32-hex` string like any other. The published format states the set's rules, and the
SDK's parser applies them (`parseClauseSpec`). A reserved key that no spec declares would be
refused as an undeclared field by the validator, dropped by the encoder
from a witness's bytes, and refused by a stranger's validator written from
the published format, so the rule would live outside the spec a tool fetches.
A public set's content is published, so a random value there hides nothing,
and it would make public fingerprints unreproducible from what is published.
The cost is stated in `docs/DATA_LAYER.md` § "A private fingerprint carries a
blinding value": the filler draws the value, so a careless or hostile filler
weakens the other party's privacy in that clause, and the gate catches only
a zero or a repeat.

**Tests**: `sdk/tests/clauses/spec.test.ts` and
`sdk/tests/clauses/schema-conformance.test.ts` (each rule, in the parser and
in the published definition); `sdk/tests/clauses/engineVectors.test.ts`
(each rule, both verdicts);
`sdk/tests/blinding.test.ts` (two commitments of one private value differ in
data hash and `checkoutHash`; the holder reproduces the fingerprint through
`anchorAgreement` and a guess of the value alone does not; a public clause
gains nothing; a present value is kept; private-stage preparations differ and
public-stage ones agree; without Web Crypto the fill throws; the agent paths
draw it); `sdk/tests/projection.test.ts` (the sign gate's three refusals;
the public form keeps the `checkoutHash` and withholds the value with the
clause); `frontend/tests/lib/checkoutBlinding.test.ts` (a rebuild of a
checkout draft keeps its `checkoutHash`);
`frontend/tests/lib/contentHandoffFingerprint.test.ts` (the hand-off
clause's private stage 1: one artifact under two orders gives two
fingerprints, a guessed artifact is not confirmed, the counterparty
recomputes the fingerprint and keeps its copy, and the evidence file pinned
in public carries neither the hash nor the value);
`frontend/tests/lib/deviceEvidence.test.ts` (a device capture's public
identifiers, under a value drawn per capture, the same scheme outside a
clause).

**One field of a committed private set, disclosed alone.** A committed
private set fingerprinted as `keccak256` of the canonical JSON of the whole
set, under its one blinding value, can be opened only whole: a party that
discloses one field to a forum or a buyer of data has to disclose its
siblings and the blinding value with it. So a committed private set is
fingerprinted as a field tree whose leaves each take a value derived from the set's one
blinding value and the field's name, laid out in the order of the names'
hashes, with the list of present names committed beside the tree's root; the
formulas and rules are the published definition,
`sdk/src/clauses/clause-spec.schema.json`, the code is `clauseFieldTree` (`sdk/src/agreement.ts`)
and `withPrivateFieldTree` (`sdk/src/projection.ts`), and the frozen vectors
are `test/fixtures/field-tree-vectors.json`. The entry, not the spec, says
which rule hashed it. A public set and the stages are unchanged.

*Why it looks wrong*: each field's value is derived from one seed rather
than drawn apart; the format sits on the entry, where the party that built
it chose it, rather than on the spec; a reader of an old agreement and of a
new one meets two hashing rules for one clause key; the tree is ordered by
place where every other tree of the format sorts its pairs; and the fill
draws over a seed the party's own data carries.

*Why it is correct*: the chain, the attestation coordinator, the rewards
counter and the proof program read a clause's data hash as 32 opaque bytes
and build the clause leaf over it, so a new way to compute those bytes moves
no contract, no proof program and no verification key.

The hiding rests on one assumption: keccak256 under the domain
`figaro-clause-field-blinding`, with the seed as its secret input, behaves as
a pseudorandom function (the random-oracle reading of keccak256 gives it).
Preimage resistance alone would not do: it says a `b` does not give the seed
back, not that one `b` tells nothing of another. Under that assumption each
field's `b` is an independent uniform value to anyone without the seed, so a
disclosed `b` reveals neither the seed nor a sibling's, and a sibling's leaf,
whose preimage holds its own unknown `b`, confirms no guess of its value.
The seed keeps this section's rules and checks as they are (one value per
set, drawn by the filler, never zero, never repeated within an agreement,
carried inside the committed `data` the counterparty receives), where values
drawn apart would need a second carrier beside `data` through every path that
moves a draft, a payload and a hand-off.

The binding toward a third party rests on collision resistance of keccak256
and on the shape of the data hash, and on nothing the reader must believe of
whoever built the tree. The data hash commits to the ordered list of present
names and, through an ordered tree whose pairs are hashed left then right, to
every leaf's place; a reader accepts a disclosure only when the list is in
strictly ascending name-hash order and the path is exactly as long as the
field's place asks. Duplicated names and misplaced leaves therefore fail
for every reader, even against a party that signed both sides and built the
tree by hand, as format 1 gave for free, since a JSON object holds one
value per key. A leaf hashes twice over 128 bytes under its own domain and a node once
over 64, so no node passes as a leaf. Whether a name belongs to the clause is
the spec's to say, not the tree's: a hand-built tree may hold an undeclared
one, and a reader that passes the spec to the check refuses it, refuses the
blinding field, and refuses a value of the wrong type. Names are hashed as
UTF-8, which would map two different lone UTF-16 surrogates to one hash, so a
name that is not well-formed UTF-16 makes no tree and opens no disclosure.

A seed carried into a second commitment would give every field the same `b`
in both, and a `b` disclosed from one would confirm guesses in the other. No
value unique to the commitment can be bound into `b` instead: the order's
identity covers the `checkoutHash`, which covers the data hash, and the
commitment's `salt` is drawn by `buildCommitment` after the agreement is
built and drawn again on a retry, while `hashClauseData` reads the entry
alone. So the fill closes it at the source: `withClauseBlinding` and
`withAgreementBlinding` always draw, over any value the input carries. A
caller draws once per draft and keeps the result; no code enforces that, so a
caller that fills a draft again builds another `checkoutHash`. The builder itself
stays pure, so a rebuild of a draft keeps its `checkoutHash`; a tool that
hands it one seed twice gives the protection up.

The entry carries the format so that no spec and no clause key changed and
so that a private entry signed before the tree is never reread: an entry
without the format is hashed as it was signed. The format is not trusted
alone: the hash it produces must equal the signed `checkoutHash`
(`anchorAgreement`), and the sign gate holds it to the spec (`fieldTreeIssues`
in `validateCommitmentAgreement`). The blinding field is a leaf too, so the
tree is never empty; `discloseClauseField` refuses it, because whoever holds
the seed derives every sibling's `b`. A zero seed makes no tree.

*Cost*: a disclosure shows the tree's shape, its count and the absence of
any optional field among them; an object- or array-valued field goes out
whole; a counter-signer whose tooling predates the tree
refuses, or is refused by, a private clause's entry built after it, since the
two hash it differently; a reader that rebuilds orders without specs
(`reconstructOrdersFromProcessDesign` with no `specs`) cannot tell a private
set and rebuilds no field tree.

*Tests*: `sdk/tests/privateFieldTree.test.ts` (a public agreement's data
hashes and `checkoutHash`, and a private agreement signed before the tree,
against vectors computed before it; the SDK against the frozen vectors that
`sdk/tests/fieldTreeReference.ts`, a second implementation, computed; one
field opens to the data hash, the withheld public form's data hash and the
signed root, and a wrong value, blinding value, name, path or clause does
not; two leaves for one name, a name outside the committed list, a leaf at
another place and a path that stops at an internal node open for no reader;
a disclosed name the spec does not declare, the blinding field, a value of
the wrong type, and a field from a hand-built tree that holds an undeclared
name, lacks a required field or lacks the blinding leaf are refused with the
spec; the second implementation reproduces every value of the vectors; a boolean and a small enumeration give
a different leaf at every commitment; two entries built from one input never
share a `b`; a lone-surrogate name and a zero seed make no tree; the sign
gate refuses an entry hashed by another rule than its spec's set asks);
`sdk/tests/blinding.test.ts` (the fill draws over a seed the buyer's own
data carries).

---

## 34. The sign gate refuses an agreement whose design it could not read

**Pattern**: An agreement whose provenance leaf names a design (an
`processDesignHash` and an `agreementHash`) is signed only against that design in
hand. The gate (`validateCommitmentAgreement`, thrown by
`assertAgreementSignable`, `sdk/src/projection.ts`) takes the design as a
required argument, and `designIssues` refuses the agreement when the design is
`null`: "the agreement instantiates assembly …, which was not read, so its
designer values cannot be checked". Every reader that hands the gate its
design answers `null` on a failed or empty read: `readSigningInputs`
(`frontend/lib/checkout/orderCommitmentFlow.ts`), which first loads the
agreement's clause specs through the list of keys under the clause kind, on the buyer's sign, the
counterparty's accept, the race candidate's counter-sign, the broadcast of a
fully signed payload and the `/sign` review; `readOfferDesign` (`sdk/src/agent/originate.ts`) on
the agents' offer, race and quote handlers, which refuse every offer naming a
design when the operator gives no reader. On `/sign` the review shows the
refusal before any signature, and its heading names the design that was not
read. The gate compares the merkle root with the signed `checkoutHash` only
when no other issue stands, so the review says the terms do not match that
hash only beside the gate's `(merkle)` issue; any other refusal reads that
the terms are refused. An agreement with
no provenance leaf names no design and is not checked against one.

**Why it looks wrong**: `docs/OPEN_WORLD.md` § 1 holds that a read which
fails or resolves empty is absence, never a stand-in and never an error a
page builds on. A failed fetch of an assembly from IPFS is an ordinary event,
so refusing on it hands a party's signature to a gateway's uptime. And an
agreement that names no design signs without the check, so naming a design
looks to cost its parties more than naming none.

**Why it is correct**: Absence is the rule of a display; a signature binds.
The provenance leaf is inside the merkle root the `checkoutHash` commits, so
a party that signs asserts the order instantiates that design. Only the
design shows what that assertion holds: which clauses the registered
agreement composes, which values its designer set under
`block.design.fills`, and how many orders the entry follows. Without it the
signer cannot tell whether the counterparty dropped a clause, added one, or
changed a designer's value. Were an unread design read as nothing to check,
a party could escape every one of these checks by naming an assembly no
registry anchors, since its read then resolves empty
(`frontend/tests/e2e/sign-gate-design.devnet.spec.ts` signs such a payload
and is refused). The refusal is the same rule the gate holds for a clause
whose spec is not loaded and a clause whose content is withheld: a signer
binds nothing it cannot read. An agreement with no provenance claims no
design, so no designer value exists for it to keep. The cost is time: a read
that fails holds the signature until a read succeeds, and no bond moves
meanwhile. The gate is the SDK's and the reference frontend's, not the
Core's: `FigaroCore` reads the `checkoutHash` as 32 bytes and no agreement,
so a stranger's tool that signs without the design is refused nothing on the
chain, and its party carries what the gate would have caught.

**Tests**: `sdk/tests/projection.test.ts` (an agreement naming a design that
no one read is refused; one naming a design read and kept signs);
`sdk/tests/originate.test.ts` (the seller refuses an offer whose design it
cannot read); `frontend/tests/lib/signGateDesignRead.test.tsx` (both sign
flows refuse an agreement whose design cannot be fetched or does not verify);
`frontend/tests/components/SignPageFlow.test.tsx` (the `/sign` review names
the unread design in its heading; a clause that breaks its spec is refused
without being called a mismatch, beside an unread design or alone; only a
signed hash that differs from the root is called one; a malformed provenance
is not called an unread design);
`frontend/tests/e2e/sign-gate-design.devnet.spec.ts` (an assembly no
registry anchors is refused on counter-sign and on broadcast, with no
`OrderCommitted` and no balance moved, read out of band).

---

## 35. `resolveProcess` pays an order before it marks the order resolved

**Pattern**: Inside its loop, `FigaroCore.resolveProcess` checks that an
order's `orderStatus` is 1, sends the seller's payout and the buyer's refund
with `safeTransfer`, and only then sets `orderStatus` to 2. It sets
`activeOrderCount` to zero after the loop. The function carries
`nonReentrant` (`src/core/kernel/FigaroCore.sol`).

**Why it looks wrong**: The usual order is checks, then effects, then
interactions. Here an external call to the token comes before the write that
marks the order resolved. A token that calls out on transfer can run code while the order
still reads as open.

**Why it is correct**: Every reader of the status is safe in that window.
`orderStatus` has three readers in the contracts, and each one is checked
here.

1. `FigaroCore` itself, in `commit` (`DuplicateCommitment`) and in
   `resolveProcess`. Both functions carry `nonReentrant`, and they share one
   guard. A call back into either one during a transfer reverts with
   `ReentrancyGuardReentrantCall`, so no second payout and no new order can
   use the stale status.
2. `AttestationCoordinator`, a separate contract with no storage, reads the
   status in `_requireKnownCommitment` and accepts an attestation only on an
   order at status 1. A callback can attest an order whose payout has left
   and whose status is still 1. That attestation moves no token and writes no
   state: the coordinator only emits `Attestation`. It lands in the same
   transaction as the resolution, before that order's `OrderResolved`, as an
   attestation in the block before would. The window still closes at resolve
   (§ 6). If the resolve reverts, the attestation reverts with it.
3. `UsageCounter`, in `_requireResolvedOrder`, counts an order only at
   status 2. During a callback, only the orders the loop already finished
   read 2, and each one's payout has already left. A use counted then is the
   use a later transaction would count, and the counter's once-ever
   `sellerCounted` stops a second count of that seller of the process. If the resolve reverts, the count
   reverts with it.

The resolution is one transaction, so a reader outside it sees status 1
before and status 2 after, never the window. The guard holds the function,
and the place of the status write changes no outcome for any of the three
readers.

**Tests**: `test_resolve_reentry_isBlocked_payoutsStillCorrect` and
`test_commit_reentry_isBlocked_resolutionStillCorrect`
(`test/ReentrancyAdversarialTest.t.sol`) arm `MockReentrantToken` to call
back into `FigaroCore` and assert the guard's own error and one payout each.
`test/ResolutionWindowReadersTest.t.sol` calls back into
`AttestationCoordinator` and `UsageCounter` from inside every transfer of a
resolution: `test_eachReaderInsideAResolutionsTransfers_readsWhatTheEntrySays`
holds items 2 and 3 (an order at status 1 is attested, one at status 2 is
refused, the counter counts a paid order once and refuses an open one, and the
payouts are those of a resolution with no callback), and
`test_aResolutionThatReverts_takesTheCallbacksAttestationsAndCountWithIt`
holds that a reverted resolution takes the callbacks' writes with it. Moving
the status write before the transfers fails both.
## 36. A stage-0 attestation is not the signed content; a reader compares its `contentRef` with the leaf's data hash

**Pattern**: A clause may declare a `"0"` key in `stages`. The content the
parties sign is then validated over `fields`, at the sign gate
(`validateCommitmentAgreement`, `sdk/src/projection.ts`). Content
attested at stage 0 is encoded and validated over `stages["0"]`
(`contentFieldsFor`, `sdk/src/clauses/encode.ts`). `AttestationCoordinator`,
and the proof program on the batch path, take any
`contentRef` at any stage and check only that the leaf opens against the
signed `checkoutHash`. So a stage-0 attestation of a clause is a
re-assertion of the signed content only when its `contentRef` is the leaf's
data hash (`hashClauseData`, `sdk/src/agreement.ts`; for the provenance
leaf, `provenanceContentRef`). A reader that asks whether a party
re-asserted a clause compares the two; the reference frontend's re-assert
card does (`deriveProcessModelFromRuntime`,
`frontend/lib/semantic/deriveProcessModelFromRuntime.ts`).

**Why it looks wrong**: Stage 0 reads as the signing stage: the content
the parties sign is the stage before any runtime evidence. A reader that
takes every stage-0 attestation as the signed content needs no hash. A spec format with one meaning for stage 0
would seem simpler.

**Why it is correct**: The stage is a `uint8` the attesting party picks, and
nothing on the chain ties stage 0 to the signed bytes; only the leaf's data
hash does. A `"0"` stage key is the decimal of a `uint8` like any other
(`stageOfKey`, `sdk/src/clauses/spec.ts`), so refusing it would make one stage unlike
the rest for no rule of the mechanism. The re-assertion's own form already
names the signed bytes: its `contentRef` is `keccak256(clauseData)`, the
leaf's data hash, on both paths. A reader that compares the two is right for
every spec, a spec with a `"0"` key and a party that files other content at
stage 0 included. A reader that does not would take a party's stage-0
witness, or any `contentRef` the coordinator accepted, for a re-assertion of
what was signed. The reference frontend offers no re-assert card for a
clause that declares a stage-0 witness, so its witness owns that stage.

**Tests**: `frontend/tests/lib/deriveProcessModelFromRuntime.test.ts` (a
stage-0 attestation whose `contentRef` is not the leaf's data hash leaves
the clause, and the provenance leaf, to be re-asserted);
`sdk/tests/clauses/encode.test.ts` (a declared stage's set drives the
encoding, and an undeclared stage falls back to `fields`).

---

## 37. The grain cap is as firm as the values the designer allows the sibling `formatFromField` names

**Pattern**: A string field that declares `formatFromField` takes its format
from the named sibling's committed value, then from that sibling's default,
then from its own static `format` (`resolveInputFormat`,
`sdk/src/clauses/spec.ts`). The grain cap applies only when the
resolved format is one of the four standards whose grain the validator reads
(`sdk/src/clauses/grain.ts`): `geohash` (6
characters for a public value, 12 for a private one), `h3` (resolution 8 and
15), `s2` (level 13 and 30) and `olc`, the Open Location Code (length 6 and
15). Under one of the four, a value that is no code of the standard is
refused too, because no grain can be read from it. When the sibling carries
any other standard's name, the cap is lifted and the field's `maxLength`
bounds the value. The reference clause
`figaro-geolocation` declares its `geocodeStandard` sibling as an `enum` of
the four, so under it every public endpoint is capped.

**Why it looks wrong**: In a stranger's clause that declares the sibling as
a free string, the party that fills it can write `"Geohash"`, `"maidenhead"`
or any other name, and then commit a location finer than the cap. The cap
reads as a privacy guarantee that one word lifts.

**Why it is correct**: The validator knows the grain of four standards, by
their format value, and no list of the others (`docs/OPEN_WORLD.md` § 1): a
closed list of standard names would refuse a standard no one has registered
yet. So the cap is a rule for a value the spec says is a code of a known
standard, and the designer decides how firmly a value is one. A designer who
wants the cap firm declares the sibling as an `enum` of capped standards, or
gives it a `pattern`, so the sibling cannot carry another name; the
reference clause does so. A designer who leaves it a free string accepts
every standard and, with it, the field's `maxLength` as the only bound. The
party that fills the field also fills the sibling, so the cap guards that
party against writing more than the field needs, never against its own
choice. The counterparty reads the committed standard and the value before
it signs, and a party that will not have a finer location published declines
to sign it.

**Tests**: `sdk/tests/clauses/engineVectors.test.ts` (each capped standard at
its public cap and one grade past it, at its private
cap and past it, and a value that is no code of it; an `enum` sibling of the
four capped standards; a sibling naming another standard lifts the cap, an
`enum` sibling whose default is geohash keeps it, a sibling whose value is no
string falls back to the static format, and of two siblings of one name the
first gives the default). `sdk/tests/clauses/examples.test.ts` holds the
reference clause to each cap and refuses a standard outside its enum.

---

## 38. `RpgfMinter.claim` checks the period's allocation although consistent counter data already bounds it

**Pattern**: `claim` reverts with `MintAboveAllocation` when
`minted[periodId] + amount > alloc[periodId]`. On consistent data from
`UsageCounter` the check cannot fire: `alloc[p]` and `total[p]` are written once,
when the period is finalized (§ 48); `_entitlement` refuses a list with a
repeated process design, credits each process design only to the one wallet
that registered it and only once per period (`claimed`), and `totalTallyIn` is
the sum of every process design's tally in a closed period. So the tallies
claimed in a period sum to at most `total[p]`, and the floored shares
`alloc[p] · tally / total[p]` sum to at most `alloc[p]`.

**Why it looks wrong**: A check that cannot fire is dead code, and an
unreachable revert in a minter reads as either a misunderstanding or a path
someone means to open.

**Why it is correct**: It is a backstop, the same shape as `FlorinToken`'s
supply cap (§ 28). The minter trusts the counter's arithmetic for the bound;
the check states the bound in the minter itself, at the one function that
mints, so a fault in the counter's tally (a tally above its own period
total) is refused rather than minted from other designers' share of the
period. It costs one storage read per claim and changes no outcome on
consistent data.

**Tests**: `test_backstopTheRealCounterCannotReach_refusesOverMintOnStubbedInconsistentData`
(`test/rewards/RpgfMinterTest.t.sol`) feeds the minter a counter whose tally
exceeds its period total and requires the revert.

---

## 39. The buyer's attestation type signs `processId` beside `orderHash`; the seller's does not

**Pattern**: The batch path authorizes an attestation by an EIP-712 message
in one of two types. The seller signs
`AttestSeller(bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)`;
the buyer signs
`AttestBuyer(bytes32 processId,bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)`
(`attest_seller_struct_hash` `prover/lib/src/eip712.rs:94` and `attest_buyer_struct_hash` `prover/lib/src/eip712.rs:115`;
`ATTEST_SELLER_TYPEHASH` `src/core/verifier/FigaroBatchVerifier.sol:724` and `ATTEST_BUYER_TYPEHASH` `src/core/verifier/FigaroBatchVerifier.sol:726`). The guest recovers the
signer over the role's type (`apply_attestation` `prover/lib/src/kernel.rs:472`,
its recovery at `verify_attestation_signer` `prover/lib/src/kernel.rs:501`), and the verifier asks a wallet's code
about the same digest
(`_attestDigest` `src/core/verifier/FigaroBatchVerifier.sol:889`).

**Why it looks wrong**: Two parties attest about the same order, yet their
messages differ by one field. The difference reads as a field the seller's
message is missing, so that a seller's signature might be applied to an
order of another process.

**Why it is correct**: The order hash already binds the process.
`orderHash = keccak256(processId ‖ structHash)` on every path:
`compute_order_hash` `prover/lib/src/eip712.rs:157`,
`_requireKnownCommitment` `src/core/attestation/AttestationCoordinator.sol:175`
and `_attestTarget` `src/core/verifier/FigaroBatchVerifier.sol:864`. The
guest (`derive_commitment_ids` `prover/lib/src/kernel.rs:328`) and the
verifier (`_attestTarget` `src/core/verifier/FigaroBatchVerifier.sol:864`)
both derive the two ids from the one target commitment, so a
relay cannot pair a signed `orderHash` with any other `processId`, and the
attestation is refused unless that order is committed and unresolved. An
`orderHash` of one process cannot equal one of another without a keccak
collision, and the domain pins the chain and the verifier. So the seller's
message is bound to one order of one process, and the buyer's `processId` is
a second statement of a fact `orderHash` already fixes: it can neither widen
nor narrow what the signature authorizes. Changing either type would change
every signature, the guest's bytes, and so the verification key, the verifier
and the SDK's parity vectors (`sdk/tests/eip712Parity.test.ts`,
`prover/lib/tests/eip712_vectors.rs`), for no gain in what is bound.

The difference comes from the Version 5 baseline (commit `74005ba36`). There
the direct path's `attestAsBuyer` took `processId` and `orderHash` as its
arguments, and `attestAsSeller` took the seller's commitment and `orderHash`;
each batch type listed the ids its direct call named. Commit `6acabf95c`
gave the buyer's call the target commitment in place of the ids, and the
seller's a role and a target commitment; commit `2d7d03260` left the seller
only the target (`attestAsSeller` `src/core/attestation/AttestationCoordinator.sol:105` and
`attestAsBuyer` `src/core/attestation/AttestationCoordinator.sol:127`). The two signed types kept their shape (`schemaId` since named
`clauseId`).

**Tests**: `prover/lib/tests/eip712_vectors.rs` and
`sdk/tests/eip712Parity.test.ts` hold both types' digests equal in the guest
and the SDK; `FigaroBatchVerifierTest` and `OperationStreamVectorsTest` hold
the verifier's `_attestDigest` to the same type strings.

---

## 40. The reference frontend reads a clause spec only when its bytes hash to the CID in the registered URI

**Pattern**: The list of keys' clause entries stores a clause key and a `contentURI`, once, by
whoever registers the key first (§ 7). The key is the hash of the spec without
its `block` (`computeClauseKey` `sdk/src/discovery.ts:96`), so a reader's key
check (`anchorClauseSpec` `sdk/src/anchored.ts:65`) accepts any `block`. The
reference frontend's default fetcher (`defaultClauseSpecFetcher` in
`frontend/lib/shared/clauseSpecSource.ts`) therefore checks a second hash
before the key check: it recomputes the CID of the fetched bytes in the form
the URI's CID states (`checkContentAddress`,
`frontend/lib/shared/contentAddress.ts`) and accepts the bytes only on a match.
Bytes that do not match, and a URI whose CID form it cannot recompute, are a
permanent load failure (`getClauseSpecLoadError`), and every surface leaves the
clause's place empty (`docs/OPEN_WORLD.md` § 1).

The forms it recomputes are the ones the project's pinning produces: Kubo's
`add` with its defaults (`pinBlob` and `pinJSON` in
`frontend/lib/shared/ipfsService.ts`, which the seeding scripts call through
`publishBytesWith` in `frontend/scripts/contentPublishTarget.ts`), which gives a CIDv0 over UnixFS
dag-pb blocks under sha2-256; `add --cid-version=1`, which gives a raw block
or a UnixFS root with raw leaves; and `block/put` with the raw codec under
sha2-256 or keccak-256. A UnixFS file is rebuilt with Kubo's default import,
262144-byte chunks under one balanced root of at most 174 links. Any other
hash function, codec, chunker, a deeper tree, a path below the CID, a base36
CID and an `http(s)://` locator are refused, never trusted.

**Why it looks wrong**: The key already anchors every byte a party signs and
every hash the chain or the proof program reads, and a hostile `block` cannot
change any of them (§ 7). A second hash over presentation looks redundant, and
refusing a `contentURI` the reader cannot verify looks harsher than the
registry, which accepts any string.

**Why it is correct**: The key leaves the `block` out so that a designer may
change presentation without changing the clause; it does not make the `block`
anyone's to change in transit. Without the CID check, the `block` the
frontend reads is whatever the gateway or any transport between it and the
reader serves: a field's label, its article and the reference tooling's rules
for collecting the data (`sdk/src/clauses/clause-spec.schema.json`). With it,
the `block` is the one the registrant pinned, so a gateway is an untrusted
transport, as it is for the key-anchored half. The check binds the bytes to
the registrant's choice, not to an honest registrant: a first registrant
chooses its own `block`, and § 7 states that residual. The check is the
reference frontend's; the Core, the registries and the SDK read no `block`,
and another frontend chooses its own rule. A URI form the frontend cannot
recompute is refused rather than read, because a `block` read from such a URI
is exactly the unchecked transport the check closes.

A lying gateway makes the clause unreadable for the session, even when
another gateway in the chain would serve the pinned bytes: the gateway chain
(`walkGatewayChain` in `frontend/lib/shared/ipfsService.ts`) falls through on
a failed read only, and the check runs after it.

**Tests**: `frontend/tests/lib/contentAddress.test.ts` checks each form
against the CID Kubo 0.42 reports for the same bytes (one chunk and three
chunks, CIDv0 and CIDv1, sha2-256 and keccak-256, base32, base16 and
base58btc), a changed byte as a mismatch, and each refused form as
unverifiable. `frontend/tests/components/RegistryExplorerContentState.test.tsx`
serves a spec with a swapped `block` under its registered CID through the
default fetcher and holds that the registry page shows no row for the clause
and no failure text.

---

## 41. A withdrawn process design forfeits its unclaimed periods; the list of keys returns a stake in one call

**Pattern**: `RpgfMinter._isDesigner` requires the process design's
registration stake to be live at the claim. A designer that withdraws the
stake of a process design before claiming loses every closed period of it not
yet claimed. The list of keys returns an entry's stake in one call, `withdrawDeposit(kind, key)`, by the stored
`registeredBy`, once, with no wait.

**Why it looks wrong**: a closed period the counter counted under a live stake,
lost because the stake was withdrawn later, looks like earned rewards taken
back. And `MembersRegistry` holds its stake for a cooldown (§ 14), so the list of
keys returning an entry's stake at once looks like a missing guard.

**Why it is correct**: the forfeit is the claim-time half of the live-stake
check, and the check runs at both ends: at the count (§ 18) and at the claim.
The paper at `/papers/substrate-broadening-rpgf` grounds it: it closes the path
of registering, farming and withdrawing, because the stake that makes a
registration costly cannot be recovered while the registration still earns. A
check at the count alone would let a designer withdraw as soon as its last use
counted and still claim, so the stake would be held only through the farming,
not through the period and its claim. With seasoning (§ 46) a process design's
stake also stands for the seasoning time before its first count. The forfeited
share stays allocated and is never minted, so the reserve under-mints and
never over-mints. The order that keeps a period is claim first, then withdraw,
and that order costs the designer nothing.

The list of keys needs no wait. § 14's wait stops one stake being recycled
across identities, and the list holds no identity. A key is the hash of
the content, and the registry holds no name, so there is nothing to take but
bytes (§ 7). A designer whose exact bytes another registered first registers a
new key. A clause's designer gets one by any change to the spec outside
`block`. An agreement's key covers only its clauses' keys and the values filled
for them (`agreementHashOf`, `sdk/src/process.ts`), so a new agreement key
needs a changed clause or a changed value. A process design's key is the root
over its agreements, so a new one needs a changed agreement. A process design's
stake prices it through the reward: it earns only while its stake is live, at
the count and at the claim. A clause's or an agreement's stake is its listing
price, and neither earns from the reserve. A designer releases a new version by
withdrawing the old key and registering the new one. A wait would hold a second
stake for its whole length on every release.

**The accepted residual: a key burned for the price of gas.** With a one-call
withdrawal, a rival that sees a designer's registration in the mempool can
register the same key first and withdraw it in the same transaction. Its stake
comes back at once, so it pays only gas. The key stays registered and
withdrawn for good: no use of a process design so burned is ever counted
(§ 18), and the designer's transaction reverts as a second registration. The
rival can do so again for each new key the designer tries. The stake prices a
front-runner that keeps the key, because that stake must stay live for the key
to earn; it prices nothing for one that burns the key. What bounds the burn is
that the registering page pins the content and registers in one act, so
nothing shows before the transaction reaches the mempool, and a private
mempool closes the rest.

**Tests**: `test/rewards/KeyWithdrawalRegressionTest.t.sol`
(`test_withdrawBeforeClaim_forfeitsTheUnclaimedPeriod`,
`test_claimThenWithdraw_keepsTheEarnedPeriod`): a designer that withdraws its
stake after a period closed and before claiming cannot claim it, and the share
is never minted; a designer that claims first and then withdraws keeps the
period. The list of keys' suite (`test/registries/KeyRegistryTest.t.sol`:
`test_withdrawDeposit_inTheSameBlock`, `test_withdrawDeposit_onlyOnce`,
`test_withdrawDeposit_onlyTheRegistrant`) holds the one-call withdrawal by the
registrant, once; the members registry's withdrawal is the two-step one of § 14; `RpgfMinterTest`
(`test_aWithdrawnStakeForfeitsTheReward`) holds the forfeit at the claim.

---

## 42. A pattern past a size is refused at parse, and long values are refused rather than run

**Pattern**: a string field's `pattern` has one expanded size, an integer the
published format defines (`sdk/src/clauses/clause-spec.schema.json`,
`pattern`) and the SDK computes (`portablePatternSize`,
`sdk/src/clauses/safeRegex.ts`). A spec whose pattern is past
`MAX_PATTERN_EXPANSION` (4,096) does not parse. A
value whose length in UTF-16 units times its pattern's size is past
`MAX_PATTERN_WORK` (4,194,304) is refused with its own reason, "string too long
for pattern", without the pattern run. A whole content also has a budget,
`MAX_CONTENT_PATTERN_WORK`, summed over its values in a fixed order
(the published definition, `sdk/src/clauses/clause-spec.schema.json` `pattern`, states the figure and
the refusal). Every other value is run
against its pattern, whatever the pattern's shape and the value's length.

**Why it looks wrong**: the SDK matches in time linear in the value, so a
limit on what it runs looks like a skip. A value that matches
its pattern can be refused because it is long, and a list of values can be
refused because it is long. Three numbers decide this, and nothing in the
mechanism fixes them. The size limit also refuses patterns a narrower count
would admit: one that multiplies a counted item by its count and adds nothing
for a group, a `|`, `*`, `+` or `?`. Under such a count, counted
items under counts at the bound would parse: `(?:a{64}){64}`, `(?:\w{64}){64}`,
`(?:a{1,64}){64}` and `^(?:a{64}){63}a{62}$`. So would alternation under
counts, such as `(?:(?:ab|cd){64}){16}`, and nested quantifiers under
counts, such as `^(?:(?:a+){64}){63}$`. None of them parses.

**Why it is correct**: anyone registers a spec, so the tool that checks a
content runs a stranger's pattern on a value it may not have chosen, and its
own work must stay bounded whatever spec it is handed. Linear in the value is
not cheap. The cost per
character is the size of the pattern's automaton, and a narrower count does
not measure it. An automaton holds a state for each item, a split for each
`|`, a split and a jump for each `*`, `+` or `?`, and a split for each optional
copy a counted range writes. The fuller count is the true one because it
counts what an automaton holds. Under it the SDK's automaton holds at most
three instructions per unit. A skip, which counts a field as satisfied without
running its pattern, lets a stranger's clause carry a term the parties sign
and nothing checks. A refusal keeps every admitted term checked and puts the
cost on the party that wrote the large pattern or the long values. The
per-value budget alone bounds one value, not one content, so the content's
total bounds the sum. The published format states the three numbers, so a
tool in any language that applies the format gives the same verdict as the
SDK on every spec and every content, and changing a number needs no new
verification key, since the proof program reads no pattern. At the per-value
edge the costliest pattern found cost the SDK up to about 150 ms; at the
content's edge the costliest content found cost the SDK about 0.6 seconds.
The list of reasons a refused content carries is not bounded; one reason per
value at most, so the number of values bounds its cost. The reference
patterns are far under all three numbers: the domain-name pattern counts 13
and runs on up to 322,638 characters, and a content holds 1,925 32-byte
hashes. A field that wants short values declares `maxLength`, which is
refused first and adds nothing to the total.

**Tests**: `sdk/tests/clauses/safeRegex.test.ts` holds the measure on each
construct and on the reference patterns, the size limit at 4,096 and 4,097,
the per-value budget at its edge and one character past it, the content's
total at 1,925 and 1,926 hashes, each refusal's reason, and the costliest
patterns at the edge in bounded time.
`sdk/tests/clauses/engineVectors.test.ts` fits each costly shape to the limit,
under the largest count that keeps it and one more, checks that every one
the SDK parses builds its automaton, and holds both edges of each limit, the
many-small-values shape and a total over two fields included. The SDK refuses
a value under a pattern it cannot run, with a reason of its own, and builds
the automaton when the spec parses (`safeRegex.test.ts`).

## 43. Each seller of a process is one count of the one process design its first order names, and is counted once

**Pattern**: `UsageCounter` attributes a resolved process to exactly one
process design, once, by the provenance leaf of the process's first order
(§ 47). Each seller of the process is counted once ever: the set
`sellerCounted(processId, seller)` holds every seller counted, on both routes.
A direct call that repeats a counted pair reverts `AlreadyCounted`, and
`applyBatchAccrual` skips it. Each counted seller adds one to the process
design's tally in the period (`tallyOf`) and one to the period's total
(`totalTallyIn`). The first seller counted gives the process its period:
`processUse(processId)` stores the attribution, whether a seller of it is
counted and the period it landed in. The proof program gives one use per
(process, seller) in a batch (`apply_usage_claims`, `prover/lib/src/kernel.rs`).

**Why it looks wrong**: one process of three sellers is three counts, so a
design run by long chains of sellers is counted above one run by single
sellers, which reads as rewarding length. And a seller presented after the
period's end adds nothing, which reads as a lost count.

**Why it is correct**: a process design is counted by the sellers it served.
Each seller of a process took part as surely as the only seller of another
process, and each is gated by its own live, seasoned member stake (§ 46). The
count per (process, seller) does not depend on the caller: the seller stays in
the key of `sellerCounted`, so no order closes the process against another, and
any sequence inside one period ends in the same tally. The same pairs give the
same total however they are split among process designs, so splitting a design
gains nothing.

A process belongs whole to the period of its first counted seller.
`processUse` keeps that period beside the flag, and once a later period is open
a seller of the process not yet counted adds nothing: the direct path reverts
`AlreadyCounted` and a batch skips it. What this costs is stated plainly: a
seller whose order is first counted after the boundary is never counted for
that process, and whoever presents the first seller just before a boundary
decides that, for the price of gas. Presenting every order of a process right
after its resolution, as the SDK and the app do, keeps a process in one period
whenever those calls land in one period: each seller's call is its own
transaction, so a boundary that falls between two of them shuts the later
sellers out with no one intending it, and so does a seller deferred for
seasoning past the boundary. `processUse` is public so that any reader, with no
index of events, can ask the chain which process design a process is
attributed to, whether a seller of it is already counted, and in which period,
before it presents an order.

The edges, stated plainly. A seller already counted never counts again, in any
period, on either route. One seller with two orders in one process is one
count.

**Tests**: `test/rewards/UsageCounterTest.t.sol` —
`test_everySellerOfAProcessIsOneCount`,
`test_aSellerOfAProcessCountsOnce`,
`test_twoOrdersOfOneSellerInOneProcessAreOneSeller`,
`testFuzz_theTallyIsTheSameInEverySequence`,
`testFuzz_theTotalIsTheSameHoweverThePairsAreSplit`,
`test_aProcessCountedInAnEarlierPeriodAddsNothingLater`,
`test_aCountLandsInThePeriodOpenWhenItIsSubmitted`,
`test_batch_aLaterPeriodAddsNothingForAnEarlierPeriodsProcess`;
`check_eachSellerOfAProcessIsOneCount`
(`test/rewards/HalmosUsageCounter.t.sol`).

---

## 44. A pattern-checked value is printable ASCII

**Pattern**: a string field's `pattern` is written in printable ASCII
(0x20–0x7E), and a value checked against a pattern is printable ASCII too.
The published format states the rule, and the SDK holds it. A pattern that
holds any other character is outside the portable core, so the spec does not
parse: `portablePatternSize` refuses it before it reads a construct
(`isPortablePattern`, `sdk/src/clauses/safeRegex.ts`). A value outside printable
ASCII in a field that declares a pattern is refused with the reason "string
does not match pattern" (`validateString`, `sdk/src/clauses/validate.ts`), and
`safeRegexTest` answers false on it. A field with no pattern takes any text, in
any script, bounded by its `maxLength`, which the published format counts in
UTF-16 code units. The published definition states the rule in the `pattern` description
(`sdk/src/clauses/clause-spec.schema.json`: "A patterned field's value is
printable ASCII."), and the same description states the
portable core.

**Why it looks wrong**: a designer who writes in a script other than the Latin
one cannot pattern-check a value written in it: a name in Arabic, a street in
Greek or a reference in Devanagari digits. The rule reads as a Latin bias.

**Why it is correct**: a spec is read by whatever tool its reader runs, in
whatever language, and every tool that applies the published format must give
one verdict on every value. Regex libraries differ: inside printable ASCII the
portable core reads alike in JavaScript's and in Rust's `regex` crate
(`sdk/tests/clauses/engineVectors.test.ts` locks each construct). Outside it
they part: `\d`, `\w`, `\s`, `\b`, `.` and a negated class classify a
character differently (the comment above `isPortablePattern` lists them), and
one language counts a value in UTF-16 code units where another reads UTF-8
bytes. Two verdicts on such a value would let a party sign a term its own tool
accepts and its counterparty's tool, or a reader's, refuses. A pattern is for a code: an identifier, a
postal code, a reference number, a currency code. Free text needs no pattern;
its `maxLength` bounds it, and a field with no pattern takes any script. A
designer who needs a code in another script leaves it unpatterned and bounded
by length.

The cost is plain. A value in another script that a pattern could have
checked is checked by length alone. The rule is the published format's and
the SDK's; the proof program reads no pattern, so changing the rule needs no
new verification key.

**Tests**: `sdk/tests/clauses/engineVectors.test.ts` states the SDK's verdicts
beside its cases: the `core` group's `^é$` pattern does not parse; the
`dialect` groups run values outside printable ASCII (`é`, `🚚`, `٣`, a
no-break space, a line separator, control characters) against each pattern
and refuse them; the encode case "string outside ASCII" takes `é🚚` in a field
with no pattern.

---

## 45. Sizes the formats fix

**Pattern**: the clause format and the operation stream each fix a few sizes.

1. An `integer` field's value is a JSON number inside ±(2^53 − 1), however the
   text writes it. Past that range the value is refused with "value … is
   outside the safe integer range" (`validateInteger`,
   `sdk/src/clauses/validate.ts`, by `Number.isSafeInteger`). Every integer
   a spec itself declares (its `version`, a bound, a length, an item count) is
   inside the same range, or the spec does not parse. A larger number is a
   `bigint` field's, written as a decimal string inside the uint256 word.
   The published definition (`sdk/src/clauses/clause-spec.schema.json`) states it.
2. A field sits under at most 16 enclosing objects or arrays:
   `MAX_FIELD_DEPTH` (16) in `sdk/src/clauses/spec.ts`. A spec nested deeper does not parse, with
   "field nesting exceeds the maximum depth of 16".
3. An `enum` has a ceiling of 256 values, set by its `uint8` encoding
   (`parseFieldSpecCore`, `sdk/src/clauses/spec.ts`; `docs/CLAUSES.md`
   § "Why the format has these limits"). A stage key is
   the decimal of an integer 0..255, since the attestation's `stage` is a
   `uint8` (`stageOfKey`, `sdk/src/clauses/spec.ts`). The published definition
   (`sdk/src/clauses/clause-spec.schema.json`) and `docs-site/site/protocol/clauses.mdx`
   § "The clause-spec format" state both.
4. A count or a length in the operation stream is a big-endian 16-bit word, so
   one entry carries at most 65,535 of a thing: the orders a resolve lists,
   the words of an inclusion proof, and the bytes of a wallet-code
   authorization in a `0x04` or a `0x05` entry. The proof program's encoder
   panics past it (`put_count`, `prover/lib/src/operation_stream.rs`), and the
   guest runs that encoder (`kernel.rs`), so a batch that holds more cannot be
   proven. The verifier reads the same 16-bit word (`_countAt`, and the
   stream's layout above `_walkOperations` in
   `src/core/verifier/FigaroBatchVerifier.sol`). The relay this project runs
   admits an authorization of at most `MAX_WALLET_AUTHORIZATION_BYTES`, 2,048
   bytes (`prover/sequencer/src/gas.rs`), a plan of its own (§ 21).

The two paths differ on the last size. On the direct path an authorization
has no length: `FigaroCore.resolveProcess` reads `msg.sender`, and
`AttestationCoordinator` reads the caller alike, so code the party's wallet
installed acts in its own call and passes no bytes to the Core. On the batch
path the bytes ride in the stream, and 65,535 is their ceiling.

**Why it looks wrong**: each is a number a stranger's clause or wallet can
reach, and nothing in the mechanism asks for 16, 256 or 65,535 in particular.
A wallet whose code needs a longer authorization resolves on the direct path
and not on the batch path.

**Why it is correct**: each makes every tool that applies the format, in any
language, read a spec and its content alike, or bounds the work the stream's
readers do. A JSON number past 2^53 − 1 reads as one value in JavaScript and as
another in Rust, so two readers would give two verdicts and two
encodings. A nesting bound turns a spec nested thousands deep into a refusal at
parse, where without it the SDK throws on its stack. An `enum` and a stage are `uint8` words in what the parties
sign and in the event the coordinator emits. A 16-bit count keeps the stream
compact and read by one rule on both sides, and its ceiling for an
authorization is some thirty times the 2,048 bytes the project's relay plans.
The sizes are stated where a builder
reads them: the integer range, the `enum` bound and the stage range in
`docs-site/site/protocol/clauses.mdx` and the published definition, the authorization plan in the docs-site's
scaling page. The nesting bound and the stream's 16-bit counts are stated in
the code that holds them (`spec.ts`, `operation_stream.rs` and the
verifier's stream comment) and in this entry. The clause format's sizes are
the published format's and the SDK's; the proof program reads no spec, so
changing one needs no new verification key.

**Tests**: `sdk/tests/clauses/validate.test.ts` ("keeps integer content
inside the safe range"); the vectors of
`sdk/tests/clauses/engineVectors.test.ts`: integers at and past 2^53 − 1,
"nesting depth 16" and 17, "array nesting depth 16" and 17, "enum of 256
values" and 257, and each stage-key spelling;
`sdk/tests/clauses/spec.test.ts` (a spec nested some 5,000 deep is refused
without a stack overflow); `sdk/tests/clauses/schema-conformance.test.ts`
(256 and 257 values, the stage keys, in the published definition and the
parser alike);
`prover/sequencer/tests/sequencer.rs`
(`mempool_refuses_a_wallet_code_authorization_longer_than_the_relay_plans`).
No test drives a stream count past 65,535.

---

## 46. Seasoning: a seller and a process design count only once their stakes have stood for a fixed time, read at the count

**Pattern**: `UsageCounter` counts a seller only when
`MembersRegistry.liveSince(seller) + seasoning <= block.timestamp`, and a
process design only when the list of keys' `standing(PROCESS_DESIGN_KIND, processDesignHash).registeredAt
+ seasoning <= block.timestamp`, on both paths (`_refusal`). `seasoning` is an
immutable of the counter, 90 days on every network (`script/DeployBase.s.sol`
`SEASONING`). `liveSince` is set at `register`, deleted at
`requestWithdrawal`, and set anew by a later `register`; a process design key
is never registered twice, so its time never restarts. The direct path reverts
`SellerNotSeasoned` or `ProcessDesignNotSeasoned`; the batch path skips the
use.

**Why it looks wrong**: a real seller with a live stake, in a real resolved
process, is refused for three months, which reads as a penalty on new honest
sellers and a delay the reward has no business imposing. And a time rule
beside a registry reads as the clock that the Core refuses.

**Why it is correct**: no scoring function can tell a fabricated counterparty
from a genuine one, so the reward prices what a fabricator must commit. A stake
read only at the count lets a wallet stake just before it counts and size its
entry against the period's public total; seasoning makes a fabricator commit
its wallets and its process design publicly for the seasoning time before they
earn, so honest designers see it coming and the stake is held for that long.
It compounds with the cooldown of § 14: a recycled stake also waits again. A
use refused for seasoning is deferred, never lost: the seller is counted later
with no proof, in whichever period is then open, unless its process was
already a use in an earlier one (§ 43); the SDK reports each deferred seller
with the time from which it is countable (`recordProcessUsage`,
`usageDeferral`). The clock is no Core rule: the Core's rules bind the Core
only, no bond is held by it, and the registries state each start time and hold
no rule, so a registry still lists and never admits. The count's
`block.timestamp` is read, never the resolution time, which the chain does not
store (§ 20); on the batch path it is the block of the batch's own
transaction.

**Tests**: `test/rewards/UsageCounterTest.t.sol` —
`test_unseasonedSellerAddsNoCount`, `test_reRegisterRestartsSeasoning`,
`test_unseasonedProcessDesignCountsNothing`,
`test_aProcessDesignSeasonsAtItsBoundary`, `test_seasoningIsReadAtTheCount`,
`test_batch_unseasonedSellerIsSkipped`,
`test_batch_unseasonedProcessDesignIsSkipped_butAttributed`;
`check_seasoningReadAtTheCount` (`test/rewards/HalmosUsageCounter.t.sol`);
`check_liveSinceIsTheStakesOwnStart` (`test/registries/HalmosMembersRegistry.t.sol`).

## 47. A process is attributed by its first order's provenance leaf, once, with no membership proof

**Pattern**: Only an order whose signed `processId` is zero, the process's first
order, may name a process design: `recordUse` with a non-zero
`processDesignHash` reverts `NotRootOrder` on any other order. The counter
rebuilds the provenance leaf's bytes from the two keys and proves it under the
order's `checkoutHash`, then stores `processUse[processId].processDesignHash`
once and emits `ProcessAttributed`. A later naming of another process design
reverts `AttributedElsewhere` (the batch path skips it). Every other order is
counted under the stored attribution with no proof, and before the
attribution it reverts `ProcessNotAttributed`. When the call that attributes is
refused at a gate, the attribution stands and the call returns. No contract
proves that the named agreement belongs to the named process design's tree.

**Why it looks wrong**: any order of a process carries the same provenance
leaf, so reading it from the first alone looks arbitrary; dropping the
membership proof looks like accepting a process design the order never ran;
and a call that changes state and then reports a refused gate without
reverting looks inconsistent.

**Why it is correct**: if any order could name a process design, the first
caller would choose among the leaves of a process's orders, and an order whose
leaf names a second process design would credit it too. The first order fixes
one process design deterministically: the buyer and that order's seller both
signed it, and whoever calls first has no say. So a process once counted
under one process design counts under no other. The leaf is the one the
checkout already writes, so the `checkoutHash` is unchanged and no Core code is
added; a field in the `Commitment` would change the Core and every signature
for a reward rule. The membership proof would prove nothing: every process
design's tree is public, so a stranger's checkout names a real pair as easily
as any, and the proof would check only that the declared bytes agree with each
other. Only the first order needs a private witness, its leaf's siblings; every
later seller needs only the public order, so after attribution anyone may count
the sellers from the commit events. The attribution is kept when the same call's
count is refused because the witness is the parties' alone: losing it to a
seller not yet seasoned would leave every later seller uncountable. A first
order built outside the SDK with two provenance leaves attributes its process to
whichever is presented first, once; one provenance leaf per order is the
checkout's rule, and no contract code is added for it.

**Tests**: `test/rewards/UsageCounterTest.t.sol` —
`test_rootOrderFixesTheProcessDesign`, `test_nonRootOrderCannotAttribute`,
`test_secondProcessDesignNeverCredited`, `test_nonRootBeforeAttributionReverts`,
`test_theRootOrderCountsWithoutAProofOnceAttributed`,
`test_aProvenanceProofOpensOnlyForThePairTheOrderSigned`,
`test_batch_aFirstUseAttributes`,
`test_batch_aSellerUseCountsUnderTheStoredAttribution`;
`check_anAttributionIsWrittenOnceAndNeverChanges`
(`test/rewards/HalmosUsageCounter.t.sol`); `prover/lib/tests/usage.rs`;
`OneProcessDesignPerProcess` (`formal/ResolutionUniverses.tla`);
`test/core/verifier/CoreBatchEquivalenceTest.t.sol`, which compares
`ProcessAttributed` on both paths.

## 48. Each half-year with counted use releases a thirty-second of the reserve left, shared by the counts

**Pattern**: five rules, and nothing else.

1. Each half-year, `RpgfMinter` releases `1/32` of the florins still in the
   designers' reserve: `alloc(p) = (reserve − released) / divisor`, with
   `divisor` 32 and `reserve` the 600M the florin caps the minter at, both
   immutables fixed at deploy. A half-year with no counted use
   (`UsageCounter.totalTallyIn(p) = 0`) releases nothing, and the reserve stays
   as it was.
2. A process design gets one count for each seller of each closed process that
   names it (§ 43).
3. A process design counts once it has stood 90 days under stake, and a seller
   once it has been a staked member for 90 days (§ 46).
4. A half-year's release is shared among process designs in proportion to their
   counts: a claim mints `alloc(p) · tally / S(p)`.
5. A designer claims whenever it likes, and claims never expire; every count is
   a public event (`UsageRecorded`).

Periods are finalized once, in order (`finalize(upTo)`, which anyone may call
and `claim` calls up to its period). No setter exists.

**Why it looks wrong**: a release that never reads how much use there was looks
blind; a thin half-year with few counts pays its whole release to a few
designs; and a reserve that is never released whole looks like tokens stranded
in a contract.

**Why it is correct**: no formula tells real use from fabricated use, so no
number chosen in advance can guard the reserve. A ceiling per unit of score, a
schedule of budgets, a maximum release or a floor each states how much
counted use a florin is meant to buy, and each is a guess about a price no one
knows at deploy. The release rule reads only the reserve left, so fabricated
counts take a share of a release and never enlarge it, and the reserve can only
shrink by a thirty-second of what is left per half-year. The rule is simple and
public, and it is the same however the counts are split: two designs holding
the counts of one are paid what one would be. A count costs its submitter gas
that is never returned. A thin half-year paying its whole release to a few
designs is accepted: any rule that read the amount of use to withhold it would
have to tell a thin real period from a fabricated one, which no rule can. The
answer to farming is that every count is public: holders read it, the DAO
spends by judgment (`docs/DAO.md`), and each holder decides what to do with the
florin. Finalizing in order is forced: each period's release depends on every
earlier one, and each period reads a closed period's total, which can no longer
move, so no snapshot is needed. What is never minted is stated in
`docs/DESIGNER_REWARDS.md` § "The schedule"; the fraction left after the last
period is among it.

**Tests**: `test/rewards/RpgfMinterTest.t.sol` —
`test_theFirstPeriodWithUseReleasesAThirtySecondOfTheReserve`,
`test_eachReleaseIsAThirtySecondOfWhatIsLeft`,
`test_anEmptyPeriodChangesNothing`,
`testFuzz_theReleaseNeverDependsOnTheAmountOfUse`,
`testFuzz_allocationsNeverSumAboveTheReserve`,
`test_aFractionOfTheReserveIsNeverReleased`,
`testFuzz_twoSharesSumToTheAllocationLessRounding`,
`testFuzz_splittingTheSameCountsPaysTheSame`,
`test_aClaimNeverExpires`,
`test_finalizeRunsInOrderOnlyOverClosedPeriods`,
`test_aClaimOfAnEarlierPeriodAfterALaterOneChangesNothing`,
`test_Gas_finalizingAll256Periods`;
`check_aReleaseNeverPassesTheReserveAndNeverReadsTheAmountOfUse`
(`test/rewards/HalmosRpgfMinter.t.sol`); `certora/RpgfMinter.spec`, whose
result stands in `docs/VERIFICATION_MAP.md` § 14.

---

## 49. The Core keeps four storage words for each process and one for each order, none packed or folded

**Pattern**: `FigaroCore` stores a `ProcessState` of four fields for each
process (`rootBuyer`, `token`, `runningTotal`, `activeOrderCount`) and one
`orderStatus` byte for each order, in a mapping of its own. Two addresses take
40 bytes, so they cannot share one 32-byte word, and the two counters are full
`uint256`s. A first commit writes four fresh words for its process and one for
its order; each later commit writes one fresh word for its order.

**Why it looks wrong**: a gas review proposes four savings.

1. Pack `runningTotal` and `activeOrderCount` into one word.
2. Replace `orderStatus` with one hash of a process's orders.
3. Skip the status write in `resolveProcess`, since the process closes whole.
4. Move the commitment's copy in `OrderCommitted` to content storage.

**Why it is correct**: each saving takes away something a reader or a check
relies on.

1. Packing saves one fresh word per process. It also bounds the token amounts
   a process may hold, which the Core states nowhere else. It changes the
   `processes` getter, which every reader decodes, `AttestationCoordinator` and
   `UsageCounter` among them.
2. `AttestationCoordinator` and `UsageCounter` each learn an order's state in
   one read of `orderStatus(orderHash)`. A hash of the process's orders would
   make each of them hold, and send, the whole list to check one order.
3. The status write is what refuses a list that names one order twice. The
   length check holds the list to the count of open orders, so without the
   write a list that repeats one order and leaves out another would pay the
   repeated order twice. With it, the second listing reads status 2 and the
   whole call reverts (`OrderNotCommitted`).
4. A buyer closes by handing the Core every commitment of its process, and it
   rebuilds them from `OrderCommitted` when it has lost them. With the copy in
   content storage, a buyer whose commitments nobody pinned could never close,
   and every bond of the process would stay locked. The batch path must also
   emit the same event, so the two paths' events stay equal.

**Tests**: `test/core/kernel/FigaroCoreTest.t.sol` —
`test_resolve_listRepeatingAnOrder_twoOrders_reverts`,
`test_resolve_listRepeatingAnOrder_threeOrders_reverts`;
`test/ResolutionWindowReadersTest.t.sol` —
`test_eachReaderInsideAResolutionsTransfers_readsWhatTheEntrySays`;
`test/core/verifier/CoreBatchEquivalenceTest.t.sol` (`CoreBatchEquivalenceTest`).

---

## 50. History is rebuilt from events; each party brings its own access to them, and the project hosts no indexer

**Pattern**: no contract stores a history a reader needs. The Core, the
verifier, the registries and the counter emit every field a reader needs, and
each reader rebuilds state from those events: the SDK's readers, the reference
frontend (`frontend/lib/core/indexer.ts`, a cache in the visitor's own browser
over `getLogs`, kept apart for each endpoint it reads through, so a scan never
resumes from another endpoint's cursor, and read through the page's endpoint and
never a wallet's: `frontend/lib/core/eventCache.ts`; a watcher of new events
reads the same way, driven by the chain's blocks, and scans that cache from its
cursor on each new head with no filter: `frontend/lib/core/useWatchOrderEvents.ts`), the
software agents, and the relay, which rebuilds the state
behind the verifier's root from the chain alone (`REBUILD_FROM_CHAIN=1`;
`docs/VERIFICATION_MAP.md` § 5, E-13). The project runs no indexer and rents
none. A visitor reads through an endpoint it chooses, and the app lets it set
its own (`frontend/lib/shared/publicClient.ts`). Where the visitor has set
none, the build may name, for a chain, one free endpoint or a list of them,
and the reference frontend bundles no list of its own. Point reads try the list
in order, moving on only when one refuses; a scan reads through the first that
answers when it starts and stays on it to its end, never part way on another,
because the cache is kept for each endpoint and a history is never made of two
endpoints' answers. An empty answer is an answer: the order never moves on
because a range came back empty, and the order never decides which endpoint is
right.

**Why it looks wrong**: someone must still serve the old logs. Ethereum's
history expiry lets a node drop old receipts, and events are part of receipts,
so no reader can count on every ordinary endpoint serving old events. A free
endpoint may also limit how many blocks one request covers or answer that old
history is pruned. An indexer the project hosts looks like the obvious answer.

**Why it is correct**: an indexer the project hosts or rents is one more party
between a reader and the chain, which a reader must trust and which can stop.
It would also have the project run and pay for a service on others' behalf.
Rebuilding from events keeps the chain the one source, and anyone can rebuild
with any endpoint that serves the logs. Each party brings and pays for its own
access: its own node, an archive service it chooses, or any indexer whose user
pays for its own queries. The limit is accepted and stated: a reader whose
endpoint does not serve a contract's old events reads them through an endpoint
that does (`docs/AUDITOR_HANDOVER.md`, "Accepted risks and
known limitations", row 6). A page that cannot read the network says so and
shows nothing in its place (`docs/OPEN_WORLD.md` § 1).

A service can also answer short with no error: it drops old logs, or answers a
range empty. A page with no server of its own cannot see that from one
service, so the reference frontend asks a second service the visitor already
has: the connected wallet's own (`frontend/lib/core/useSecondHistoryReading.ts`).
A reader's call opens one view of the history (`openHistoryView` and
`historyRead` in `frontend/lib/core/eventCache.ts`): one endpoint of the page,
chosen once, which every scan and every point read of that call goes through,
so a history is never joined with a point read another endpoint answered. The
cache compares each scanned history with the wallet's service over the blocks
both call finalized, with the SDK's pure check (`checkEndpointLogAgreement`,
`sdk/src/logAgreement.ts`). Neither service is made the authority: the page
never shows the wallet's rows, never the union of the two, and never names one
as right. A wallet's service that cannot answer leaves the range unchecked;
with no wallet, or with an endpoint the visitor entered itself, nothing is
compared and nothing is said. What a disagreement does to a read depends on
what the read is for:

1. A read that only displays the events fails, and the page shows the
   failed-read line. A display reader already rendered reads again when a
   disagreement is found, so the rows it showed go too.
2. A read whose rows a party acts on, where the chain refuses the wrong act,
   never fails (`HistoryReadOptions.ownAct`). It is compared all the same, in
   the background, and a disagreement it finds reaches the banner. These are:
   the set of signed commitments a party may still send, the path of a process,
   the order an attestation is built on, the order list of a closing, the
   claim, the rows of a reclaim, the lists of process designs and members at
   checkout, the clause specs read for signing, and the seller's
   counter-signature. Where such a read takes an `OrderCommitted` row as an
   order, the order hash is computed again from the row's own fields with the
   SDK's function, and a row that does not hash to its order hash is refused
   (`committedRowCommitment`, `frontend/lib/core/signedCommitment.ts`).
3. A gate that fails closed, and that the chain never checks again, fails on a
   disagreement and says so: whether a stake may be reclaimed
   (`frontend/lib/registries/withdrawGate.ts`), and whether a seller has bound a
   process design (`frontend/lib/registries/profileFetcher.ts`). The page says
   the gate could not be decided because the two services disagree, and names
   the way out.
4. The attestations a process's page reads never fail, so no disagreement
   stands between the buyer and its closing. The page says beside them that the
   two services disagree on those events and that the rows are shown as the
   page's endpoint returned them.

The banner on the pages that load a wallet names the events the two return
differently, and says that the page cannot tell which is complete
(`frontend/components/runtime/RpcBanner.tsx`). The way out depends on which
falls short: where it is the page's endpoint, the visitor enters its own at
`/endpoints`; where it is the wallet's service, the party changes its wallet's
network endpoint or disconnects. The comparison has three known limits. Rows in
blocks after the lower of the two finalized blocks are never compared. Point
reads are never compared. A second service that answers a range partly, with
no error, makes a disagreement where the page's endpoint is complete; the page
then shows a failed read, and `/endpoints` is the way out. The comparison also
sends, for each event a page reads, the deployment's block ranges to the
wallet's service, which can link the wallet's address to what it reads; that
is why it stops when the visitor has entered its own endpoint.

**Tests**: `sdk/tests/batch-e2e.test.ts` ("the pass test": a relay rebuilt from
the chain alone, the buyer's resolve paying out); `sdk/tests/direct-readers-e2e.test.ts`;
`frontend/tests/lib/userEndpoints.test.ts` (the visitor's own endpoint wins over
the site's); `frontend/tests/lib/siteRpcEndpoint.test.ts` (a list read in order,
a point read moving on when one refuses, the visitor's own never mixed with it);
`frontend/tests/lib/eventCacheAdaptiveScan.test.ts` (a scan on one endpoint of
the list from start to end, under that endpoint's key); `frontend/tests/lib/nextConfig.test.ts`; `frontend/tests/lib/orderEventWatch.test.tsx` (a commit on the
page's endpoint reaches every order consumer through the block-driven watcher,
no filter is asked of any endpoint, and a watcher that cannot read leaves its
consumers `failed`); `frontend/tests/lib/eventCacheAgreement.test.ts` (a log the
page's endpoint drops and the wallet's service holds fails the read and is
named; a party's own act reads the endpoint's rows, is compared in the
background and tells the page of a disagreement; a wallet's service that cannot
answer, or that agrees, leaves the read present; after a chain reset the range
is compared again from the deployment block); `frontend/tests/lib/eventCacheHistoryView.test.ts`
(one endpoint for every scan and point read of a call; a receipt from another
block refused); `frontend/tests/lib/useSecondHistoryReading.test.tsx` (no
second reading, and no question to the wallet's service, with the visitor's own
endpoint); `frontend/tests/lib/committedRowCommitment.test.ts` (a row that does
not hash to its order hash refused); `frontend/tests/components/RpcBanner.test.tsx`
(the disagreement message, and none on `/evidence-display`);
`frontend/tests/components/HistoryDisagreementNotice.test.tsx`;
`frontend/tests/lib/withdrawGateDisagreement.test.tsx` (the reclaim gate fails
on a disagreement); `frontend/tests/lib/displayRereadsOnDisagreement.test.tsx`
(a display reader already rendered fails when a disagreement is found).

---

## 51. A broken proof verifier is replaced by a new deployment, never swapped in place

**Pattern**: `FigaroBatchVerifier` binds one SP1 verifier for good, pinned by
the circuit it names (`VERIFIER_HASH()`, `src/core/verifier/FigaroBatchVerifier.sol`
constructor), and refuses a gateway. No address can point it at another
verifier, and the rewards counter names that one batch verifier for good
(`UsageCounter.batchVerifier`). The SP1 verifiers Ethereum can run, Groth16 and
PLONK, both check their proof over the BN254 curve. The Ethereum Foundation
now advises that BN254 be treated as insecure, against classical attackers as
well (https://blog.ethereum.org/2026/12/06/bn254-security-warning).

**Why it looks wrong**: a verifier whose curve is broken cannot be replaced, so
a party's bonds on the batch path stand behind it. The verifier recovers no
party's signature itself: the proof alone binds the net positions
(`settleBatch`, `_executePositions`). So one forged proof could pull every
allowance a wallet gave the verifier and pay out every bond it holds. A key
that could swap the verifier looks like the obvious remedy.

**Why it is correct**: a key that can swap the verifier is a key over every
bond on the batch path, which is the admin the Core refuses (§ 3); a gateway's
owner is the same key (`docs/VERIFICATION_MAP.md` § 15, the row on the pinned
proof verifier). The remedy is the one
every change takes: a new deployment, which parties move to one trade at a
time. Before the florin's deployer renounces, that is a new batch verifier
with a new counter and minter. After it, no minter can be registered
(`FlorinToken.registerMinter`), so a new batch verifier comes with a counter
whose counts no minter pays, unless a new florin is issued. The direct path is not
touched: `FigaroCore`, the attestation coordinator, the registries and the
rewards check ECDSA signatures over secp256k1 and Keccak-256 hashes, and none
uses BN254.

**What is held, and what is open**: no release key is built and no batch
verifier is deployed on any chain until a proof form that does not rest on
BN254 can be verified on Ethereum, or Succinct publishes a remedy that the
project's own review accepts. One batch verifier stands deployed, on chain
11155111 at `0x417A316F9B942a7f699Ed27cd88237C9b3E41b1a`
(`deployments/11155111.json`). It pins the key of an earlier proof program
(`programVKey` there), not the key `deployments/11155111.expected.json` names, and what it holds a reader reads
from the token balances of that address. The open work is on the punch-list.

**Tests**: `test/core/verifier/OperationStreamVectorsTest.t.sol`
(`test_aVerifierWithoutACircuitHashIsRefused`,
`test_aVerifierWhoseCircuitHashIsZeroIsRefused`: a contract that names no
circuit, a gateway among them, is refused at deploy).

---

## 52. Two checks no call can reach are kept: `DuplicateCommitment` and `UnknownPeriod`

**Pattern**: `FigaroCore.commit` refuses an order whose status is already set
(`DuplicateCommitment`), and `RpgfMinter.claim` and `claimable` refuse a period
past the counter's count (`UnknownPeriod`). No call reaches either today. A
repeated root order is refused first by `ProcessAlreadyExists`. A repeated
sub-order is refused first by `RunningTotalMismatch`, since its own landing
moved the running total and the Core refuses a zero payment (`ZeroPayment`). A
period id is a `uint8`, and the counter's count is 256 (`PERIOD_COUNT`).

**Why it looks wrong**: a check that cannot fire reads as dead code, and an
audit asks for it to be removed.

**Why it is correct**: each states, at the place it guards, a bound that holds
only because of a rule elsewhere. `resolveProcess` pays an order only at
status 1, so a status written twice would pay one order twice; the check keeps
that true if the zero-payment rule or the running-total rule ever changed in a
new deployment. The minter reads the count from the counter it names, so the
check keeps a claim inside the counter's periods whatever counter a new
deployment names: past a counter's last period every count reads as closed
with use, so without it a quote and a claim would pay a period that does not
exist. Each costs one read, and no outcome changes. § 28 and § 38
keep two backstops of the same kind.

**Tests**: `test/rewards/RpgfMinterPeriodBoundTest.t.sol` reaches
`UnknownPeriod` under a counter of two periods, in the quote and in the claim.
No test reaches `DuplicateCommitment`, since that needs a Core without the
zero-payment or the running-total rule; the rules that refuse first are tested
in `test/core/kernel/FigaroCoreRevertBranchTest.t.sol`.

---

## 53. No contract of the project sends a token's EIP-2612 permit with the commit

**Pattern**: a party approves the Core in a transaction of its own before its
first commit. `FigaroCore.commit` pulls each bond by `transferFrom` from the
party the commitment names, `c.buyer` for twice the payment and `c.seller` for
twice the running total (`_pullExact` `src/core/kernel/FigaroCore.sol:123`, its
`safeTransferFrom` at line 126, called at lines 201 and 202). The allowance it
spends is the one that party gave `FigaroCore`. `commit` never reads
`msg.sender`: it recovers both parties' ECDSA signatures over the commitment
itself (lines 155 and 158), so any wallet or contract may send it. No contract
of the project calls a token's `permit`.

**Why it looks wrong**: a token that implements EIP-2612 lets its holder set
an allowance by a signature in place of a transaction. EIP-2612 defines
`permit(owner, spender, value, deadline, v, r, s)`, which sets
`allowance[owner][spender]` to `value`, and states that the caller of `permit`
can be any address (https://eips.ethereum.org/EIPS/eip-2612). So a first buyer
holding such a token could sign once and send one transaction. A contract
beside `WitnessSwapAndCommitCoordinator` that calls `permit` and then `commit`
looks like the missing piece.

**Why it is correct**: the bundle needs no contract of the project, and so
none is built.

1. Neither call checks its sender. `permit` admits any caller, and `commit`
   admits any caller. A permit the party signs with `spender = FigaroCore`
   sets exactly the allowance `_pullExact` spends. So any contract that makes
   two calls in one transaction carries the bundle: a generic batching
   contract, or the party's own wallet code. Multicall3 is one such contract
   already on the chains it lists, at one address; its calls carry Multicall3
   as `msg.sender`, which neither call reads (https://github.com/mds1/multicall3).
   The party grants the batcher no allowance: the permit's spender is
   `FigaroCore`, and Multicall3's own page says never to approve it.
   EIP-5792 lets a dapp ask a wallet to send several calls atomically
   (`wallet_sendCalls`, https://eips.ethereum.org/EIPS/eip-5792).
2. The Core does not change. The allowance is the token's own state, and the
   Core reads it only through `transferFrom`, as it does today.
3. A contract of the project would add audited surface for nothing the
   bundle needs. It would be a new deployment on each chain, with a call into
   an arbitrary token's `permit` and a call into `commit`. It would also have
   to survive a permit sent first by someone else, which EIP-2612's security
   considerations say anyone can do, leaving the end result the same for the
   signer. A generic batcher meets that by letting the `permit` call fail
   while the `commit` call runs (Multicall3's `allowFailure`). And it would
   have to handle tokens whose `permit` differs from EIP-2612, which the EIP
   itself notes exist.
4. The layer boundaries decide who builds it. The bundle is composability, the
   sixth layer, and it supplies an allowance at the Core's pull without
   becoming a party (`docs/OPEN_WORLD.md` § "Where a composed contract may
   stand", placement 2). A stranger who wants a dedicated contract may deploy
   one; the Core accepts its `commit` as it accepts any sender's. A stranger
   who uses only the Core loses nothing when the project builds none.

**How it stands beside the swap coordinator**: the two do different jobs.
`WitnessSwapAndCommitCoordinator` lets a party bond in a token it does not hold:
it pulls the input token through a Permit2 witness, swaps, and forwards the
bond currency to the party's own address
(`swapAndCommit` and `_fund`, `src/composability/WitnessSwapAndCommitCoordinator.sol`). It
gives no allowance to the Core. The party still needs an
`approve(FigaroCore, …)` for the bond currency, as its NatSpec states. Permit2
cannot stand in for that approval, since the Core pulls by the token's own
`transferFrom` and never through Permit2. A permit for the bond currency, where
the token has one, can precede the coordinator's call in the same batch, by
the means of item 1, with no change to the coordinator.

**On the batch path**: the verifier pulls each party's net deposit by
`transferFrom` when the batch lands (`_executePositions`
`src/core/verifier/FigaroBatchVerifier.sol`). A permit with
`spender` the verifier can be sent by any wallet before the batch lands. The
operation stream carries no permit, so it is never part of a batch.

**What is held, and what is open**: a party whose bond currency has no
EIP-2612 `permit` still approves in a transaction of its own. Whether a given
token implements `permit` is read from that token's contract on the chain
where it trades. Whether the reference tooling bundles the permit with the
commit is the tooling's choice. The reference frontend's wagmi configuration
does not assume Multicall3 is deployed (`frontend/lib/shared/wagmi.ts`), so
such a bundle first reads, on the chain it runs on, that the batching contract it uses is deployed there.

**Tests**: none; no code is added.

---

## 54. A sender's copy of an order it sent lives for the tab, never past it

**Pattern**: the reference frontend keeps the order a party signed and sent
sealed in session storage (`SIGNED_SENT_STORAGE_KEY`,
`frontend/lib/checkout/signedUnsentOrders.ts`), and `/orders` shows it from
there: as awaiting the counterparty while one signature is in it, and as
signed by both while both are in it and the chain read has not returned its
commit (`frontend/app/(app)/orders/_components/OrdersList.tsx`). The copy is
gone when the tab closes, so a row of an order signed by both and not yet
committed is shown nowhere in a new tab until the chain read returns the
commit.

**Why it looks wrong**: the receiver's opened copy of private content
outlives the tab (`frontend/lib/core/witnessContent.ts`, kept in
localStorage with no expiry), so the sender's copy looks like it should too,
and a row that vanishes with the tab reads as lost state.

**Why it is correct**:

1. The copy carries the agreement's private plaintext. A signed payload holds
   the whole agreement, its private terms included, and the store's header
   states that it is never durable at rest. Session storage is the posture
   the per-order ceremony keys take (`frontend/lib/data/handoff/ecdh.ts`,
   `"session"`), which the resolution purge and the age sweep bound further
   (`useHandoffCleanup.ts`, `handoffPersistenceService.ts`). Keeping the copy
   in localStorage would add a durable plaintext copy of the private terms
   for every order sent, in every sending browser.
2. Nothing would forget it. A copy is forgotten when `/orders` reads its
   commit, when the counterparty's answer reaches the inbox, or on Dismiss.
   An order that is never committed has no event, so a durable copy of it
   would stay for good. The kept witness content outlives the tab because it
   is evidence of a process that is open; a sent order that never committed
   bonds nothing and is evidence of nothing.
3. The row is a view, never a source. The counterparty holds the payload with
   both signatures and commits it; once committed, `/orders` shows the
   chain's row in its place. So a closed tab loses a reminder, never an order.
4. The state is derived. The row reads the copy's signatures and the chain
   read (`useIsUncommitted`), and stores nothing new.
5. The messaging inbox cannot stand in for the copy. A sealed order opens
   only for its recipient's key, so no carrier hands a sender its own sealed
   order (`SealedOrderCarrier`, `frontend/lib/data/handoff/sealedOrders.ts`).
   The sending tab is the one place the sender's browser holds it.

**What a party loses**: in a new tab, another browser or another device, the
sender sees no row for an order it sent and that is not yet committed: not
the order awaiting the counterparty, not a seller's quote awaiting the buyer
(`quoteAndReturn`), and not a race winner's order signed by both. The order
itself is not lost. The counterparty holds it, and whoever holds both
signatures can send it to the chain until its deadline; once it is committed,
`/orders` shows the chain's row in every tab. A sender that wants a lasting
copy keeps the signed payload itself, which the share panel lets it copy.

**What another builder may do**: keep the sent copy durably, encrypted at rest
under a key the wallet holds, with a rule that forgets a copy past its
`commitDeadline`, since the chain refuses the order after it. Or seal a copy
to the sender's own published key and send it through the same carrier, so
the sender's inbox holds it in every browser. Either is a builder's choice
over the same payload; no contract and no part of the SDK reads where a
sender keeps its copy.

**Tests**: `frontend/tests/components/OrdersListSignedUnsentRelay.test.tsx`
holds the row signed by both and its removal once the chain read returns the
commit, and a seller's kept quote shown as awaiting the buyer until the
buyer's signature of the quoted order reaches the inbox;
`frontend/tests/lib/orderCommitmentFlowSign.test.tsx` holds what
`quoteAndReturn` and a race winner's `signAndShare` keep and how
`useSentOrders` and `useSignedUnsentOrders` read it back;
`frontend/tests/lib/signedUnsentOrders.test.ts` holds the store.

---

## 55. Each party names its own swap coordinator, and no term of the order names one

**Pattern**: a party that swaps into the tokens of its bond builds its leg against the
coordinator its own browser names, else the one the deployment record names
(`namedSwapCoordinator` `frontend/lib/composability/swapCoordinatorSetting.ts:43`), and the
broadcast goes to that same coordinator
(`swapAndCommitCall` `frontend/lib/composability/useSwapAndCommitActions.ts:33`). The commitment
both parties sign names no coordinator
(`Commitment` `src/core/kernel/CommitmentTypes.sol:20`), the relayed leg carries none
(`SwapFundingLeg`, `sdk/src/swapFunding.ts`), and a clause's spec cannot name
one. So a buyer's browser and a seller's browser can name different ones.

**Why it looks wrong**: the coordinator runs inside the commit transaction,
so it looks like part of the order the two parties should agree on, and two
browsers that disagree look like a broken order.

**Why it is correct**:

1. The coordinator is never a party. It pulls a party's input token, swaps
   it, forwards the bond currency to that party's own address, and calls
   `FigaroCore.commit`, which pulls each bond from the party the commitment
   names
   (`WitnessSwapAndCommitCoordinator` `src/composability/WitnessSwapAndCommitCoordinator.sol:102`, its NatSpec,
   and `commit` `WitnessSwapAndCommitCoordinator.sol:230`). The bilateral signature is unchanged by it.
2. Each party obtains the tokens of its own bond. How a party comes to hold the bond currency
   is its own act, as its wallet is: the Core reads only that the tokens are
   there at the pull. So the coordinator is the funding party's own choice,
   and no counterparty, designer or term has a say in it.
3. What a party signs fixes its own route. The party's Permit2 witness binds
   the router, the input token, the cap, the route, the commitment and the
   party's place in it, and Permit2's `spender` binds the coordinator
   (`SwapWitness` `WitnessSwapAndCommitCoordinator.sol:122`). Whoever
   submits cannot change any of them.
4. The page guards the approval it gives. A coordinator a browser names must
   state the Permit2 the deployment record's coordinator states, since the
   page approves the party's input token to that Permit2
   (`permit2Refusal` `frontend/lib/composability/swapFunding.ts:58`).
5. `docs/OPEN_WORLD.md` § "Where a composed contract may stand" places it.
   Funding is placement 2, inside the `commit` transaction, delivering the
   bond currency to the party's own address; terms are placement 1, content
   both parties sign under `checkoutHash`. A clause that named a coordinator
   would put a funding choice among the terms: the Core never reads it, the
   coordinator never checks it, and only a frontend that chose to honor it
   would. The section decides where funding stands; this entry adds that the
   reference tooling therefore reads no coordinator from a clause.

**What happens when the two browsers differ**: one commit transaction calls
one coordinator's `swapAndCommit`, which runs both legs and then the commit
(`swapAndCommit` `WitnessSwapAndCommitCoordinator.sol:209`). Both legs therefore go
through one coordinator. A buyer's leg signed for coordinator A, sent by a
seller's browser through coordinator B, names A as Permit2's `spender`, so
Permit2 refuses it and the whole transaction reverts. Before the seller
signs, and before a fully signed order is sent, the page checks the buyer's
relayed leg against the coordinator this browser names, its Permit2 and its
router, and refuses with a sentence that names the coordinator and says to
name the buyer's one on `/endpoints`
(`carriedLegRefusal` `frontend/lib/composability/swapFunding.ts:341`; called from `acceptOrder`
and `commitOrder` through
`assertCarriedLegSendable` `frontend/lib/checkout/orderCommitmentFlow.ts:475`). A
buyer whose address holds code is answered by that code in Permit2, so the
check leaves it to the transaction's dry run.

**Why the difference harms no one**: a leg built for another coordinator
moves no token. `carriedLegRefusal` refuses it before the seller signs and
before a fully signed order is sent, so nothing is signed or broadcast. A
tool that skips the check sends a transaction that Permit2 refuses inside
`swapAndCommit`, and the whole transaction reverts, the `commit` with it: no
bond is pulled, no allowance is spent, and the sender loses the gas of a
transaction whose dry run would already have failed. The commitment and the
buyer's leg stay valid for a send through the coordinator the buyer signed
for, until their deadlines.

**What a party or a designer gives up**: a process design cannot state the
coordinator its parties fund a bond through, so two parties who both swap, or
a seller who sends a buyer's swapped order, agree on one outside the order.
The relayed leg does not say which coordinator it was signed for, so a seller
whose browser names another one learns it from the buyer, then names it on
`/endpoints`. A designer gives up nothing the Core or the coordinator would
honor. The token differs: both parties sign it in the commitment, the Core
holds every order of a process to it (`TokenMismatch` in
`FigaroCore.commit`), and the SDK's check before signing compares it with a
design's fixed token (`specDenominationPinField`,
`validateCommitmentAgreement`, `sdk/src/projection.ts`). No contract and no
SDK check reads a coordinator, and the commitment carries none.

**What another builder may do**: a designer may compose a clause of its own
with an `address-hex` field that names a coordinator; the parties then sign
the address under `checkoutHash` as any other content, and a frontend that
chooses to may preselect it. The reference tooling reads no such field, for
the reason of item 5. Another tool may carry the coordinator's address beside
the relayed leg, outside what either party signs, so the receiving browser
can name it without asking. Anyone may deploy another coordinator with
another router, and a party names it in its own browser
(`writeSwapCoordinatorSetting`).

**Tests**: `frontend/tests/lib/swapFundingQuoteSign.test.ts` (a leg signed for
this browser's coordinator passes; one signed for another coordinator or
another commitment is refused; a buyer with code is left to the dry run);
`frontend/tests/lib/orderCommitmentFlowSign.test.tsx` (on a refusal,
`acceptOrder` and `commitOrder` sign and send nothing).

---

## 56. The site's structure: concept pages at the root, tools beneath, sections named for an act

**Pattern**: two rules of the site's map.

1. A page that explains a protocol object in plain words sits at the site's root
   (`/clauses`, `/processes`, `/composition`, `/security`). The tool that does what
   it explains sits one level beneath its object (`/clauses/register`,
   `/processes/designer`, `/data/explore`). A tool keeps at most one paragraph of
   introduction and a link back to its concept page, and never explains the
   concept again. Each concept page links its tool where its own text reaches it.
2. No section gathers pages for one audience. The sections are the three doors,
   participate, build and research, each named for what a reader does
   (`frontend/lib/shared/sections.json`). What a kind of visitor needs sits on the
   page of the object it needs.

**Why it looks wrong**: a hub per audience (for builders, for traders, for
researchers) is the usual shape of a product site, and putting a tool beside the
page that explains it looks simpler than a second level.

**Why it is correct**: the depth of a URL tells a reader whether a page explains
or acts, and a concept page stays readable by a visitor who will not act. A tool
that explains again keeps a second copy of the concept, which drifts from the
first. An audience hub repeats the object pages for each audience, and a visitor
who does several things, as a wallet that buys in one order and sells in the next
does, has no single hub; one page per object serves every visitor.

**Held by**: the routes themselves (`frontend/app/`) and the section map
(`frontend/lib/shared/sections.json`), which `frontend/lib/shared/sections.ts`
reads for every page.

---

## Summary Table

| # | Pattern | Blast radius | Looks wrong because | Is correct because |
|---|---|---|---|---|
| 1 | Resolved processId is permanently closed | Core-critical | Closure-less extension "sounds protocol-aligned" | The closure IS the institution dissolving; follow-on rounds sign a fresh root; the gate derives from existing state |
| 2 | buyer == seller allowed | Core-critical | Self-dealing vector | Bond math balances; bilateral signature required |
| 3 | No admin/pause | Core-critical | No incident response | Admin = trusted third party = breaks mechanism |
| 4 | Buyer key loss is terminal | Core-critical | No stuck-fund recovery | Timeout = escape hatch = breaks MAD equilibrium; code the party's wallet installed with its key resolves (the buyer) and attests (either party) on both paths (`msg.sender` on the Core, ERC-1271 asked by the verifier on the batch path: a refused resolve and a refused attestation each revert the batch) |
| 5 | No prevrandao salt | Core-critical | Missing on-chain entropy | Validators predict prevrandao; party-chosen salt sufficient |
| 6 | Attestation reverts on resolved orders | evidence-layer | Rejecting legitimate late evidence | Evidence window closes with the institution; forums get the closed data |
| 7 | Permissionless clause registry | registry/discovery | Namespace squatting | The key is the hash of the canonical spec without its `block`: there is nothing to squat but bytes, two specs with one name are two clauses; integrity routes through the key, never the registry; garbage pollutes discovery only, priced by the stake |
| 8 | No competitive-pricing contract | — | A market protocol without a price primitive looks unfinished | Mid-chain unknown price or counterparty is incompatible with the exact-match accumulator; pricing is a catalog concern |
| 9 | Strict token compatibility rejection | Core-critical | Overly restrictive | Bond math requires exact amounts; wrapping is the solution |
| 10 | Single currency per process | Core-critical | Can't do multi-token commerce | 2:1 bond ratio is Nash-stable only in one currency; multi-token lives at composition layer (process / wallet swap / Level-3 bundler) |
| 11 | No `transferTitle` / `endorse` / `nominate` for BoLs | Core-critical | Industry-standard MLETR-aligned eBLs are negotiable; CargoX / TradeTrust / TradeLens all implement this | Single-buyer invariant + parties-fixed-at-commit + no-escape-hatches each separately rule it out; cargo doesn't carry rights, the commitment does |
| 12 | `commitDeadline` alongside `salt` | Core-critical | Redundant / auction residue | Salt is identity, deadline is expiry of the unconsummated signature window; no-cancel `FigaroCore` needs signatures to age out |
| 13 | Committed `lineItems.name` / `cargo.marks` are public | privacy/evidence | Wallet-linkable purchase content leaks | Mechanism needs line items beyond the endpoints (invoices, disputes, price checks); mitigation is compositional (discreet catalog naming, coded marks) + wallet pseudonymity |
| 14 | `MembersRegistry` withdrawal cooldown holds ETH on a timer | registry/stake | Looks like stuck funds + a Core-forbidden time lock | PROTOCOL tier, not the Core — no bond or commitment involved; without it one stake is recycled across identities and prices nothing; bounded, immutable, and unconditionally claimable after `releaseAt` |
| 15 | `applyBatchAccrual` has one privileged caller | reward-path | A named writer on the reward path is the shape of an admin backdoor | Discretion, not permission, is the test: the caller may only hand over uses an immutable vkey committed; the counter enforces the period, the attribution, the process design's and the seller's live, seasoned stakes and once-ever counting itself |
| 16 | No minimum-support floor: every counted seller is one count | reward-path | One actor alone can stake a seller and be counted | No counting rule tells a fabricated counterparty from a genuine one; a floor only moves the line and zeroes honest early use; every count is gated by seasoned stakes, costs gas, and takes a share of a release that never grows with the counts |
| 17 | No per-recording charge or burn | reward-path | Fabricating counts costs only gas | A burn raises the price of real and fabricated counts alike and destroys value; a DAO-routed charge inserts an institution + usage-coupled revenue into an identity-free mechanism; the release never grows with the counts |
| 18 | Usage needs a live, seasoned process design registration stake | reward-path | A proven, resolved use that scores nothing reads like lost accrual | The `processDesignHash` is otherwise a free-choice `bytes32`; without the gate a self-dealt process inflates the shared denominator at gas cost; only process designs count, so a registered key multiplies nothing |
| 19 | Rewards accrual never reverts resolution (skip + try/catch) | reward-path | A silently-droppable reward write looks like lost/manipulable accrual | A reward-tier gate must not unwind resolution-tier trade; a skipped use stays uncounted and may be proved again in a later batch (conservative under-count); the sequencer pre-filters what the counter would skip; an accrual starved of gas reverts the batch, never skips, since anyone could send a copied call starved first |
| 20 | Member-stake gate on the seller of record is retroactive | reward-path | A withdrawal stops resolved-but-uncounted trades counting, and a new stake must season again — looks like a grief hole | Chain can't see resolve time (`FigaroCore` stores none), so the gate is read when a use is counted; counting at resolution closes the normal window; an uncounted seller counts in whichever period is open once its stake is live and seasoned, unless its process was a use in an earlier period, lost only after the last period closes; residual grief is self-limiting (griefer forfeits own eligibility while unstaked) |
| 21 | Batch resolve: nonce-less, deadline-less `ResolveProcess(processId, runningTotal)` authorization, by the buyer's key or its wallet code | batch-path | The canonical EIP-712 replay shape | The authorization binds a cumulative value, so it pays exactly the prefix of the process that value names and a later commit invalidates it; resolution is terminal and single-shot — the guest's root-chained state rejects a second resolve; the domain pins chain + verifier so the signature travels nowhere; a wallet-code attestation's refusal reverts the batch by name, a call that ran out of gas included, so no gas limit lands a batch without it, and the relay dead-letters it alone |
| 22 | No site pinning account; a browser with no node and no service publishes nothing | site/pinning | A visitor without a node cannot publish until it sets one | A bundled credential names its holder and makes one account a central dependency; each publishing wallet pins through its own node or a service it chose, on every chain; with neither, a publishing page shows one line and the setting, and nothing is sent |
| 23 | The reward counts process designs alone (see § 47) | reward-path | A clause key, an agreement hash and a process design hash are not told apart by their bytes, and all three are listed in one list of keys | The list stores every entry under its kind and its key together (`KeyRegistry.bindings(kind, key)`), and the counter and the minter read entries of the process design kind only, through `standing(kind, key)` (`PROCESS_DESIGN_KIND`, `src/rewards/ProcessDesignKind.sol`): the same bytes listed under the clause or the agreement kind are, to them, an unlisted key, and earn nothing of the reward, on the direct path (`RpgfIntegrationTest.test_aKeyListedUnderAnotherKindIsAnUnlistedKeyToTheRewards`) and on the batch path (`FigaroBatchVerifierTest.test_settleBatch_aKeyListedUnderAnotherKindIsSkippedAsAnUnlistedKeyIs`) |
| 24 | The process design root is a merkle tree over registered agreement hashes | registry | No stored list of a process design's agreements | A stored list or a lookup from one kind to another is an edge the list of keys does not hold; the root commits membership; the reward proves no membership, since every tree is public (§ 47) |
| 25 | Ordered agreements; one agreement may hold two | registry | A repeated key looks like a duplicate leaf | Designs repeat terms; the index makes each leaf distinct and the root commits the multiplicity; the reward counts no agreement, so a repeat adds no use |
| 26 | The batch path validates no content and reads no registry | batch-path/evidence | A proof could check each attested content against its spec, and the chain could vouch that the spec is registered | The direct path validates no content either, so the two paths apply the same checks; a check inside the proof is no evidence to a reader; the Core depends on no registry; one unregistered key would revert every party's batch; the key freezes no clause format |
| 27 | A state-neutral batch's proof can land twice | batch-path/reward-path | A proof submitted twice is the replay shape, and `BatchSettled` repeats | A batch that moves no state has prev root == new root; its second landing moves no token, and the counter's once-ever `sellerCounted` skips every use, so nothing a reader relies on changes; a batch that moved the root cannot land twice |
| 28 | `FlorinToken.mint` checks the supply cap the minters' caps already bound | token | A check that cannot fire reads as dead code | It states the billion bound in the token, at the one function that creates florins, where a stranger reads it; one storage read, no outcome changes |
| 29 | Public pieces no code of ours reads | registry/reward-path/token | Surface nothing reads is surface to audit for nothing | Each answers a stranger's question of the chain: who may mint and up to what cap, where a member's stake went and how much, when an agreement was registered, how many periods, each finalized period's allocation before a claim, and how much stake a withdrawal from the list of keys returned |
| 30 | Topology is not in the commitment struct | Core-critical | The process's shape reads as part of what is bonded, and the events alone do not show the graph of orders | The bonds are sized by the running total alone; the parties sign the edges through the `checkoutHash`; a wallet outside the trade reads the design's edges between its entries from the registered process design, and matches no entry to an order; the counter-signer checks a sub-order's edges before it signs; version 3 validated parent ids on the chain, version 4 signed them in the struct, version 5 moved them into the agreement |
| 31 | The topology leaf has a shape of its own | agreement format/registry | The provenance leaf takes the clause-leaf shape under a reserved key, and a leaf no contract rebuilds reads as unprovable | A reserved key in the clause-leaf shape could be listed and attested by anyone; a 96-byte inner preimage opens under no clause key, with no contract or verification key moved, and the edges have no stage after commit to attest |
| 32 | A reader names the opening order from the chain, and the edges from the agreement | reader/frontend | A test on `runningTotal` in a reader of the process's shape reads as bond arithmetic deciding the graph | It decides no edge: it answers which order opened the process, the Core's own fact at commit; the edges come only from the agreement's topology leaf, and unknown edges are shown as none |
| 33 | A private set carries its own blinding value | data/spec format | The commitment's `salt` looks like the same random value, a declared field looks like boilerplate, and a public clause carries none | The commitment's `salt` is emitted in `OrderCommitted` and blinds nothing; a declared field enters the hashed bytes with no hash, contract or proof change and is what a stranger's tool reads from the spec; public content is published, so a random value there hides nothing; a committed private set is a field tree whose leaves take blinding values derived from that one value (independent under a pseudorandom-function reading of keccak256), with the present names and every leaf's place committed, so one field is disclosed alone and binds its name to one value for any reader; the fill always draws, and an entry signed before the tree carries no format and is read as signed |
| 34 | The sign gate refuses an agreement whose design it could not read | sign gate/SDK/frontend | A failed or empty read is absence elsewhere, and an agreement naming no design signs without the check | A signature binds the provenance leaf; only the design shows its clauses, designer values and edge count, and reading "not read" as "nothing to check" lets a party escape them by naming an assembly no registry anchors; the gate is the SDK's, never the Core's |
| 35 | `resolveProcess` pays an order before it marks it resolved | Core-critical | An external call precedes the status write, against checks-effects-interactions | `nonReentrant` refuses a callback into `commit` or `resolveProcess`; the coordinator only emits and accepts no late evidence the window did not already allow; the counter counts only finished orders once; a revert takes every callback's effect with it |
| 36 | A stage-0 attestation is not the signed content | evidence/reader | Stage 0 reads as the signing stage, so a reader takes any stage-0 attestation for the signed content | The stage is a `uint8` the attester picks and a `"0"` stage key validates stage-0 content over `stages["0"]`; only `contentRef` equal to the leaf's data hash makes a re-assertion, and the reader compares the two |
| 37 | The grain cap is as firm as the sibling's allowed values | spec format/data | One word in the sibling lifts a privacy cap | The validator knows four standards' grain and no closed list of the others; a designer makes the cap firm with an `enum` or `pattern` sibling; the filler of the field fills the sibling, and the counterparty reads both before it signs |
| 38 | `RpgfMinter.claim` checks the period's allocation consistent counter data already bounds | reward-path | A check that cannot fire reads as dead code | A backstop like § 28: it states the allocation in the minter, so a fault in the counter's tally is refused rather than minted from other designers' share |
| 39 | `AttestBuyer` signs `processId` beside `orderHash`; `AttestSeller` does not | batch-path/evidence | The seller's message looks one field short | `orderHash = keccak256(processId ‖ structHash)` binds the process on every path, and both ids derive from the one target commitment; the buyer's extra field adds nothing to what is bound, and changing a type changes every signature and the verification key |
| 40 | The reference frontend reads a clause spec only when its bytes hash to the CID in the registered URI | frontend/reader | The key already anchors everything a party signs, and the registry accepts any URI | The key leaves the `block` out, so without the CID the `block` read is the transport's choice; with it, the registrant's; a URI form the frontend cannot recompute is the unchecked transport, so it is refused |
| 41 | A withdrawn process design forfeits its unclaimed periods; the list of keys returns a stake in one call | registry/reward-path | A period scored under a live stake and lost at a later withdrawal looks like earned rewards taken back; no wait beside the members' cooldown looks like a missing guard | The live-stake check runs at the count and at the claim, so the stake stays held through the period and its claim (`/papers/substrate-broadening-rpgf`); a designer claims first, then withdraws. A key holds no identity and no name, only bytes (§ 7); a process design's stake prices it through the reward, a clause's or an agreement's is its listing price, and a wait would hold a second stake on every new version. Accepted residual: a rival can register a key and withdraw it in one transaction for gas, burning it, once per key tried; the one-act pin and register and a private mempool bound it |
| 42 | A pattern past a size is refused at parse, and long values are refused rather than run | spec format/clause validation | The SDK is linear in the value, so a limit looks like a skip; a matching value or list can be refused; the fuller count refuses patterns a narrower count would admit | Linear is not cheap: the cost per character is the automaton's size, which the fuller count measures; a skip leaves a signed term unchecked, a refusal keeps every admitted term checked; the budgets bound the checking tool's own work on any spec, and the published format states them so every tool gives one verdict |
| 43 | Each seller of a process is one count of the one process design its first order names, counted once | reward-path | A chain of three sellers counts three times one seller; a seller presented after the period's end adds nothing | Each seller is gated by its own seasoned stake; the seller stays in the key of `sellerCounted`, so the tally is the same in any sequence and however the pairs are split; a process belongs whole to the period of its first counted seller |
| 44 | A pattern-checked value is printable ASCII | spec format/clause validation | A designer writing in another script cannot pattern-check a value, which reads as a Latin bias | Regex libraries in different languages classify and count characters differently outside ASCII, and every tool that applies the published format must give one verdict; a pattern is for a code, free text is bounded by `maxLength` and takes any script |
| 45 | Sizes the formats fix | spec format/clause validation/batch path | An integer within ±(2^53 − 1), nesting to 16, 256 `enum` values, stages 0..255 and 16-bit stream counts are each a number a stranger's clause or wallet can reach; a wallet-code authorization past 65,535 bytes lands on the direct path only | Each makes every tool read a spec alike or bounds a reader's work: past 2^53 − 1 two languages read two numbers, deep nesting would overflow a stack, an `enum` and a stage are `uint8` words, a 16-bit count is read by one rule on both sides; the direct path passes no authorization bytes, since the wallet's code acts in its own call |
| 46 | Seasoning: a seller and a process design count only once their stakes have stood 90 days | reward-path/registry | A real, staked seller is refused for months, and a time rule beside a registry reads as the clock the Core refuses | A stake read only at the count can be placed just before it; seasoning makes a fabricator commit its wallets and its process design publicly first; a refused count is deferred, never lost; the registries state the times and hold no rule, and no bond is involved |
| 47 | Attribution by the first order's provenance leaf, once, with no membership proof | reward-path | Reading one order's leaf looks arbitrary, and no membership proof looks like accepting any process design | The first order fixes one process design that its buyer and seller signed, whoever calls; every tree is public, so a membership proof checks nothing; only the first order needs the parties' witness, and its attribution stands when its count is refused |
| 48 | Each half-year with counted use releases a thirty-second of the reserve left, shared by the counts | reward-path | A release blind to the amount of use; a thin half-year rewards a few designs; the reserve is never released whole | No formula tells real use from fabricated, so no chosen number guards the reserve; the rule is simple, public and the same however the counts are split; fabricated counts take a share and never enlarge the release; every count is public |
| 49 | The Core keeps four storage words for each process and one for each order, none packed or folded | Core-critical | Packing, one hash of the orders, skipping the status write at resolve, or the event's copy moved to content storage each saves gas | Packing bounds the amounts and changes the getter every reader decodes; one hash takes away the coordinator's and the counter's one-read check; the status write refuses a list that repeats an order; a buyer that lost its commitments rebuilds them from the event, and the batch path emits the same |
| 50 | History is rebuilt from events; each party brings its own access, and the project hosts no indexer | evidence/reader | Ethereum's history expiry and free endpoints' limits leave old events hard to reach, so a hosted indexer looks needed | A hosted indexer is one more party a reader must trust and that can stop, and the project would run a service for others; each reader rebuilds from any endpoint that serves the logs, and the limit is stated |
| 51 | A broken proof verifier is replaced by a new deployment, never swapped in place | batch-path | The SP1 verifiers Ethereum runs check over BN254, now advised insecure, and the batch verifier binds one for good | A key that swaps the verifier is a key over every bond on the batch path; the remedy is a new deployment parties move to, whose counter no minter pays once the florin's deployer has renounced; the direct path uses no BN254; no release key or batch verifier deploy until a remedy |
| 52 | Two checks no call can reach are kept: `DuplicateCommitment` and `UnknownPeriod` | Core-critical/reward-path | A check that cannot fire reads as dead code | Each states a bound at the place it guards that holds only by a rule elsewhere; a status written twice would pay an order twice, and a period past the counter's would pay a period that does not exist; one read each, no outcome changes |
| 53 | No contract of the project sends a token's EIP-2612 permit with the commit | composability | One signature could replace the first approval, and a permit-and-commit contract beside the swap coordinator looks missing | Neither `permit` nor `commit` checks its sender, so any batching contract or the party's own wallet sends both in one transaction; a contract of the project would add audited surface for nothing; a stranger may build one, and the Core does not change |
| 54 | A sender's copy of an order it sent lives for the tab, never past it | frontend/data | The receiver's opened copy outlives the tab, and a row signed by both vanishes with it | The copy carries the agreement's private plaintext; no event forgets an order never committed; the row is a view, the counterparty holds the payload and the chain's row replaces it once committed |
| 55 | Each party names its own swap coordinator, and no term of the order names one | composability | The coordinator runs inside the commit, so it looks like a term both should agree on | It is never a party and delivers the tokens of the party's own bond, the party's own act; the party's witness binds its route and coordinator; a clause naming one is a term the Core never reads; two browsers that differ are refused by the page before any signature |
| 56 | Concept pages at the root, tools beneath, sections named for an act | frontend/site map | A hub per audience and a tool beside its concept page look simpler | URL depth tells explaining from acting; a tool that explains again keeps a second copy; one page per object serves every visitor, a wallet that both buys and sells included |
