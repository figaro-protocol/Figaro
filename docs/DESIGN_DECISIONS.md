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

Reopening a resolved process would require its running total to reset, which
would break the bonding of every new order: each seller bonds twice the running
total through its order.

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

**On the batch path a self-trade can touch no token.** `FigaroBatchVerifier`
moves only each party's net position in each token (`_executePositions`,
`src/core/verifier/FigaroBatchVerifier.sol`): the proof program adds every
deposit and payout of a batch per (token, wallet) (`prover/lib/src/kernel.rs`).
When buyer and seller are one wallet and its order commits and resolves in the
same batch, that wallet deposits `2 × payment + 2 × runningTotal` and is paid
the same sum, so its net is zero. No transfer runs and no `balanceOf` is
called, so the batch accepts an order whose token address holds no code. On
the direct path `FigaroCore._pullExact` calls the token at commit, and such an
order reverts there. The difference moves nobody's tokens: the order binds no
other party, the wallet pays only gas, and its process holds no bond to lose.
A check of the token's code when the batch lands would add a call per order
to refuse an order that harms no one. A reader that counts such an order as a
trade reads the token's code itself, as it reads any token's terms (§ 9).

---

## 3. No admin, no escape hatch — by design

**Pattern**: `FigaroCore`, `AttestationCoordinator`, `FigaroBatchVerifier`, the list of keys
(`KeyRegistry`) and `MembersRegistry` have no admin, no pause function, no
upgrade path, and no admin recovery.

**Why it looks wrong**: Most protocols include emergency controls for incident
response.

**Why it is correct**: The protocol's core property is that a stranger's promise is made good before
the trade, by the parties' own bonds. An admin escape hatch is a trusted third party by another name. The
absence of admin controls is not an omission — it is the mechanism. Why any exit
path weakens both Nash equilibria is `THEORY.md` § "No exit path".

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
breaks buyer dominance. Breaking buyer dominance breaks both Nash equilibria
(if a seller knows the buyer can be timed out, holding out becomes a viable
strategy, and its co-sellers no longer depend on its performing).

**The mitigation matches `FigaroCore`**: `FigaroCore` verifies
both parties by ECDSA recovery alone (`commit` `src/core/kernel/FigaroCore.sol:142`), so a contract
wallet — multi-sig, ERC-1271 smart account — can never hold the buyer role,
and `FigaroCore` as deployed forecloses adding contract-signature support. The live
mitigation is **pre-installed EIP-7702 delegation**: while it still holds its key, the
buyer sets a delegation (carrying its own guardian/recovery authorization) on
the buyer EOA. `resolveProcess` authorizes by `msg.sender`
(`NotProcessBuyer` `src/core/kernel/FigaroCore.sol:255`), so after key loss the delegated code can still
originate the resolve call from the buyer's address — every active process the
buyer opened through `FigaroCore` remains resolvable and none of its bonds is
stranded. The same code reaches the batch path: a batched resolve carries the
buyer's ECDSA signature over `ResolveProcess`, or bytes the buyer's own account
code validates for that digest through ERC-1271, which `FigaroBatchVerifier`
asks of the code before any token moves (`_checkWalletCode`; § 21). On both
paths only the buyer's wallet, by its key or by its code, resolves
(`formal/RelayState.tla` `ResolveSpec`, `OnlyBuyerWalletResolves`). New
commitments on either path are not rescuable: each requires a fresh EIP-712
ECDSA signature from the lost key. The delegation must be installed while the
key is still held; it cannot be added after loss.

**The seller, likewise.** A seller's key loss stalls nothing on chain: only the
buyer resolves, and resolution pays the seller's address and refunds its bond
there, whatever became of the key; without a pre-installed delegation, what
lands there is unreachable, and a buyer who waits for the seller's attestations
before resolving waits in vain. What the lost key takes is the seller's voice while
the process is open: its attestations. The same pre-installed EIP-7702
delegation answers it. The delegated code can originate `attestAsSeller` from
the seller's address. What the code allows is the seller's own act and the
seller's own risk, as the buyer's is. On the batch path a batched attestation,
the seller's or the buyer's, carries the party's ECDSA signature over
`AttestSeller` / `AttestBuyer`, or bytes the party's own account code validates
for that digest (ERC-1271). The verifier asks that account's code before any
token moves and reverts the batch on any answer but the magic value
(`_attestByWalletCode`, `WalletCodeAttestationRefused`, `AttesterHasNoCode`);
why it reverts and does not skip is § 21. So after key loss the delegated code
attests on both paths, and only the party's wallet, by its key or by its code,
attests (`formal/RelayState.tla` `AttestSpec`, `OnlyPartyAttests`).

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
key and any URI, placing the fixed registration stake. There is no approval and no identity check.
First write wins per key, and the binding is permanent: a withdrawal returns the stake
and clears nothing (the header of `src/registries/KeyRegistry.sol`).
The key is `keccak256` of the canonical bytes of the spec without its
top-level `block` (`computeClauseKey(spec)`); `block` is presentation and
stays outside the key.

**Why it looks wrong**: Permissionless registration looks like it enables
namespace squatting and spam: a well-known clause name is public, so a
squatter could seem to claim it before its designer does.

**Why it is correct**: The layers are hard boundaries in a permissionless
system. Anyone may use the Core alone, the Core with the registries, or both under a
frontend of their own. This frontend de-surfaces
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

**Fee escalation, accepted:**
a clause is paid nothing by the order fee, so a front-runner who copies an
in-flight clause registration takes only its listing. On the list of keys'
process design entries the registering wallet is also the designer the order
fee pays (§ 62), so a front-runner who copies an in-flight process design
registration takes the designer's share of the fee of every order sent on it
while its stake stands, not just a discovery listing. A front-runner also chooses the `contentURI`, and with it the `block` that tooling reads for that key, since the clause key covers the spec without `block`: it can mislabel fields and steer a tool's collection of the data, and it cannot change the fields, the stages, the key or any hash a party signs. A wallet that uses only the Core and the registries loses nothing by this; a frontend that reads `block` chooses how far to trust it.

First write wins all the same, for two reasons. First, the shared flat keyspace
is the coordination commons: namespacing keys under the designer's address
would fragment it, and signature-based registration breaks the designer-is-staker
assumption the fee's live-stake rule rests on (§ 41). Second, the stake prices
the registration: a front-runner that keeps the key keeps its stake live to be
paid. The stake stops nothing: a front-runner that registers a key and
withdraws it in the same transaction pays only gas (§ 41). Nothing on the chain guards a registration before it lands:
the content is public first (the header of `src/registries/KeyRegistry.sol`).
The reference frontend pins the spec to the designer's own node and sends the
registration in one action, which is one builder's choice. No registry has a
guessable id to claim in advance, since a clause key, an `agreementHash` and a
process design's `processDesignHash` are all derived from content. The same
holds under the agreement kind and the process design kind: anyone can compute
a pinned agreement's hash or a process design's root from the document, so a
front-runner can become designer of record there too, at the same stake.

---

## 8. Each order's price and counterparty are fixed when both parties sign it

**Pattern**: `FigaroCore` takes an order only with its payment and its two
parties fixed in what both of them signed, each with its own key. Nothing in
`src/` sets a price or picks a counterparty after the signatures. How the parties
reached the price and found each other happens before they sign, outside the
Core: a catalog rate (for example rate × geohash distance), or an auction or
other public rule, on the chain or off it, whose result both sign.

**Why it looks wrong**: a market protocol with no price-setting contract looks
unfinished.

**Why it is correct**: each later order of a process signs the running total
through it (`runningTotal`), which the Core matches exactly. An order whose
price or counterparty is open at signing leaves every order after it unable to
sign. The one way a contract could fill either in after the signatures is to
stand as the seller the Core sees, and that is closed three ways: a contract's
address cannot sign an order (ECDSA-only parties), no bond is lent, and no
intermediary holds a party's tokens. So a price is found before signing, by
whatever means the parties choose, and the Core sees only its result.

---

## 9. `_pullExact` rejects fee-on-transfer tokens — permanently; rebasing and blocklisting tokens carry their own terms

**Pattern**: `_pullExact` uses a before/after balance check with strict equality
around the one `transferFrom` call. Any token that delivers less than requested
reverts at commit: a fee-on-transfer token, and a rebasing token whose transfer,
converted through shares, rounds down. A change of balances the token makes
outside the transfer is not seen: a downward rebase leaves the Core's pooled balance in that token short,
and the resolve that runs it dry — possibly a process committed after the
rebase — reverts on the transfer out; an upward rebase strands the surplus in
the contract, since nothing sweeps it (the NatSpec of `_pullExact`,
`src/core/kernel/ExactPull.sol`, which `FigaroCore` and `FigaroBatchVerifier` both
inherit).

**Why it looks correct and IS correct**: The MAD bonding model requires that
the exact committed amount is locked. If the received amount differs from the
committed amount, the bond math is broken. Rejecting a short delivery is the
correct behavior, and detecting a rebase would need state `FigaroCore` does not
keep. The token is the parties' choice; a non-rebasing wrapper (wstETH in place
of stETH) keeps the bond.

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
two Nash equilibria do not need. Paying a share pro rata when a token shrinks
balances would break the exact refund they rest on. So the closing
pays every party in one transaction or reverts whole, and the token's issuer
stays a term the parties accepted. A party's guard is to read what the token's
contract can do, a blocklist, a pause, an upgrade or a fee-on-transfer, before
it signs; the SDK's `readTokenReport` (`sdk/src/tokenReport.ts`) is one
builder's tool for that read.

---

## 10. Single currency per process — multi-token is a composition concern

**Pattern**: `commit` binds every order in a process to one `token` address;
sub-orders with a mismatched currency revert (`TokenMismatch`). Two parties
cannot buy and sell in different tokens within the same process.

**Why it looks correct and IS correct**: The bonds are computed from chain state
alone, twice the payment for the buyer and twice the running total for each
seller — no oracle, no DEX dependency, no pre-agreed
FX rate. Mixing currencies within one process would require all three to compare
the bonds at resolution, and each reintroduces a
discretionary actor (oracle seller, DEX router, a counterparty picking the
rate). Single-currency binding in `FigaroCore` is what keeps the bonds free of
all three.

**Composition, with no Core change**: a trade with N sellers in N tokens is N
processes, one for each token, which a wallet or a frontend correlates. A party
that holds another token swaps into the process's token as it commits
(`WitnessSwapAndCommitCoordinator`, `src/composability/`; § 55; `OPEN_WORLD.md`
§ "The shape of a coordinator"). An oracle, a DEX router or a bond in several
tokens inside `FigaroCore` would each bring back the discretionary actor above.

---

## 11. No MLETR-style transferable records — by design

**Pattern**: The reference frontend derives a bill of lading and a commercial
invoice (`frontend/lib/data/audit/documentLayouts.ts`) from the
clauses committed at order signing, but no contract exposes a `transferTitle`,
`endorse`, `nominate`, or `surrender` operation. Once an order is
committed, neither the buyer nor the seller can be substituted; the
right-to-claim does not transfer between addresses during the order's
lifetime. An auditor familiar with the UNCITRAL Model Law on Electronic
Transferable Records (MLETR) and the TitleEscrow pattern in TradeTrust /
ERC-721 transfer pattern in CargoX will look for the equivalent and find
nothing.

**Why it looks wrong**: Industry-standard electronic Bills of Lading are
*negotiable* by construction — the right-to-claim transfers with possession
of the document, as a paper BoL transfers by physical endorsement
(`/papers/after-tradelens` § 8 compares TradeTrust, CargoX, TradeLens and
MLETR). Figaro's absence of any equivalent mechanism appears to be a missing
feature.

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
which weakens the two Nash equilibria that make the bonded commitment
work. Neither is acceptable.

Cargo does not carry rights in Figaro; the commitment does. When a right must
circulate as an instrument (trade finance with a bank as temporary holder, a
negotiable warehouse receipt), a process holds only that instrument's
fingerprint. A cargo resale in transit needs no transferable right and no party
substitution: `/papers/external-events` § 4 and § 5 own the rule, and
`/papers/after-tradelens` § 7 works the instance. What remains expressible here
is the non-negotiable BoL — the consignee fixed at signing, the document a
read-only projection over committed leaves, in any topology the buyer commits
upfront.

---

## 12. `commitDeadline` is not auction residue and not redundant with `salt`

**Pattern**: The `Commitment` struct carries both a `salt` and a `commitDeadline`;
`commit` rejects expired commitments
(`DeadlineExpired` `src/core/kernel/FigaroCore.sol:147`) and nothing else in `FigaroCore` reads the field.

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
invoices and audit documents derive from them, and disputes verify against them.
Mitigation is compositional, not mechanical: item
*names* are the seller's catalog authoring choice, so a discreet catalog names
discreetly ("item #123" — `itemId` is already committed alongside), and `marks`
follows bill-of-lading practice (reference codes, never personal names — the spec
description says so). Pseudonymity of the wallet does the rest.

---

## 14. `MembersRegistry` time-locks a requested withdrawal — that stake is not stuck

**Pattern**: `requestWithdrawal()` clears the registration guard and schedules the
stake's release; the stake itself is only claimable via `withdraw()` once the immutable
`withdrawalCooldown` has elapsed. Between the two calls the contract holds tokens that
their owner has explicitly asked for and cannot yet take. There is no admin path, no
early release, and no way for anyone — including the depositor — to shorten it.

**Why it looks wrong**: it reads as two separate red flags. First, held tokens with a
timer look like §4's stuck-fund shape, and this file is emphatic that the Core has
no time locks. Second, a mandatory waiting period on someone's own tokens looks like
the "escape hatch in reverse" — a protocol asserting a hold it has no business
asserting.

**Why it is correct**: the tier is the whole answer. **This is a protocol contract beside the Core, not the Core** — and the
no-time-lock rule is a *Core* law about bonded commitments, where any timer would
hand a party a unilateral exit and break both Nash equilibria. Nothing here touches a
bond, a commitment, or a resolution. Citing the Core rule at this contract is a tier error.

What the cooldown does is give the stake a price in time. Without it,
withdrawal is a single call that pays out at once, and one stake serves identity
after identity: register → transact → withdraw → re-register from a fresh
address, so N identities cost one stake. A member is surfaced in discovery
only while its stake is live, and **no rule on the chain can tell one party's
identities apart**, so the stake is where an identity is priced. It prices,
and it stops nothing. With the cooldown `T`, keeping N identities listed
across a span `P` costs `stake · N · T / P`.

The stake is not stuck, on any reading:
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
identity to recycle and no name to take. A process design's stake prices its
designer's pay from the order fee, and a clause's or an agreement's is its
listing price (§ 41).

---

## 15. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 16. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 17. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 18. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 19. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 20. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 20a. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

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
the relay holds it for its deferral window (`DEFER_WINDOW_SECS`), and it applies once the buyer's own commits reach the
value; after the window the buyer submits it again. Only the buyer signs it, so this is buyer dominance. The binding is to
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
the gas left, before any token moves. Any refusal reverts the whole batch,
because the proven root already holds the resolve, so the entry cannot be
dropped alone. A wallet's code can answer yes to every `eth_call` and no in the
transaction (branching on `tx.origin`, `gasleft()` or a block field) at no cost
and with no state change, so one such wallet can cost every co-batched
operation its batch. What this project's relay does about it is the relay's
own: it asks the code at its door and at batch formation, sets the refused
wallet-code operations aside, and splits a refused batch until the culprit
stands alone (`prover/sequencer/README.md` § "Mempool bounds";
`formal/RelayState.tla` `IsolateSpec`, `HonestNeverDroppedForAnother`). The
relay's gas plan for the wallet's code and for the bytes' length is the relay's
too, never the protocol's: the verifier sets no gas limit on the code, and the
stream's 16-bit length bounds the bytes at 65,535 (§ 45), so code that needs
more than a relay plans resolves through a relay that plans more or a batch its
wallet submits itself. The residual is accepted. The one remedy on the chain is a
gas figure forwarded to the code, fixed in a contract nobody can change, which a
repricing then makes wrong (the next paragraph). What is lost is the
submitter's gas for each reverted attempt, several when a relay splits the
batch to find the wallet, and the time the co-batched operations wait, a
commit among them possibly past its deadline and signed again; no token moves.

**The wallet-code attestation's residual.** An attestation in the wallet-code
form (§ 4) reverts the batch when the party's code refuses it, as a wallet-code
resolve does. The verifier could skip a refused entry and let the batch land,
since an attestation moves no token and no state. A skip is
unsound against the submitter's gas limit. The verifier asks with all the gas
left and sets no cap, so the call receives 63/64 of it (EIP-150) and the batch
keeps 1/64, and a large enough batch finishes on what it keeps. `settleBatch` is permissionless, so anyone holding the proof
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
What this project's relay plans and asks for such code is stated once in
`docs/SCALING_STRATEGY.md` § "What a batch may cost the relay".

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
profile, a clause, a process design or the agreement checkout pins until it sets
one; a site account would let it publish at once.

**Why it is correct**: A credential compiled into a public bundle belongs to
whoever holds the account: its payload names the holder, and the account is a
central dependency that can withhold or unpin what is published through it.
Content stays with its party (`docs/DATA_LAYER.md`), so durability is the
publishing wallet's: it pins, it pays, it erases (SHIP_READINESS Task 6). A
test network runs the same code as mainnet, so the rule is one for every
chain. Content integrity never rested on the account: every registry read is
digest-checked against the on-chain anchor (`Anchored<T>`).
`frontend/tests/lib/ipfsService.test.ts` holds that no build source reads a
site pinning token and that, with no node and no service set, a publish sends
nothing.

---

## 23. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 24. A process design's root is a merkle tree over registered agreement hashes — membership is proved, never looked up

**Pattern**: A process design's `processDesignHash` is a merkle root over one
leaf per agreement — key the agreement's `agreementHash`, content the canonical
`{"agreement":i,"clauses":{…},"follows":[…]}` — plus, when any are composed, the process clauses
leaf. The tree's leaves carry a domain word of their own (`PROCESS_LEAF_DOMAIN`,
`computeProcessLeaf` and `agreementLeafBytes`, `sdk/src/process.ts`), which is
what stops an agreement-format tree from opening one
(`docs-site/site/protocol/clauses.mdx` § "How a process design composes from
registered agreements"). The list of keys' process design entries stores the root and
a URI and checks nothing about the agreements inside it; the list of keys' agreement entries
knows no process design. No contract and no proof program proves an
agreement's membership, and the SDK rebuilds the tree.

**Why it looks wrong**: A process design that composes registered agreements reads
like it should hold an on-chain list of them, and the list of keys like
it should refuse a process design naming an unregistered agreement. A proof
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
since no document's clauses hash to it.

**Tests**: the SDK rebuilds the agreement leaves, the process clauses leaf, the root and
the membership proofs of `test/fixtures/process-design-vectors.json`
(`sdk/tests/assemblyParity.test.ts`).

---

## 25. A process design's agreements are ordered — two of them may name one registered agreement

**Pattern**: The agreements of a process design are a sequence, and each agreement leaf
carries its 0-based index in its content (`"agreement":i`). Two agreements may
name the same `agreementHash`; their leaves differ by index and by each
agreement's own fills.

**Why it looks wrong**: A set of agreement hashes is the smaller structure and
needs no index; a repeated key in a merkle tree looks like a duplicate leaf an
indexer would double-count.

**Why it is correct**: A design repeats its terms: two couriers on one
process, or two sellers adding value under the same terms, are two orders under one
registered agreement, and a set root cannot express that. The index makes each
leaf distinct, so the root commits the multiplicity, and the topology — which
agreements each one follows — is a fill of the agreement, inside the leaf,
never a field of the registered agreement.

**Tests**: the third vector process design in `test/fixtures/process-design-vectors.json`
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
An attestation of the reserved provenance leaf passes on inclusion, and no
contract asks whether the process design or the agreement it names is
registered.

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

**Tests**: `prover/lib/tests/attestation_vectors.rs` against
`test/core/attestation/AttestationVectorsTest.t.sol`;
`prover/script/tests/guest_program.rs`;
`test_permissionless_anUnregisteredClauseKeyIsAttestedThroughABatch`
(`test/core/verifier/FigaroBatchVerifierTest.t.sol`);
`test_theVerifierMakesNoCallToAnyRegistryReadOrWrite`
(`test/core/verifier/BatchVerifierNeverRegistersTest.t.sol`). The equality of
the two paths, observable by observable, is `docs/VERIFICATION_MAP.md` §
"E-13 — the two paths, operation by observable".

---

## 27. A state-neutral batch's proof can land twice — the root check is the replay guard, and it is inert there

**Pattern**: `settleBatch` guards against a second landing by one check,
`pv.prevRoot == stateRoot`. A batch that moves no state, one of
attestations only, has `prevRoot == newRoot`, so after it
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
relies on. Such a batch carries no net position, so no token moves.
Re-emitted attestations are copies of the first landing's — the same order
hash, attester, clause, stage and `contentRef` — so a reader that keys evidence
by those fields reads nothing new; one that counts raw events sees a repeat,
at a later block: the block of a repeat is never the time an attestation was
made, which is the block of its first landing. A nonce in the public values would add
state to the verifier to refuse a call that changes nothing. A batch that moves
the root cannot land twice: its prev root is no longer current.

**The same signed attestation in a new batch.** A signed attestation carries no
nonce either, and the proof program keeps no set of the attestations it has
applied (`apply_attestation`, `prover/lib/src/kernel.rs`). So while its order is
open, anyone who holds the signed bytes can have them proved into a later
batch, under a new proof, and the batch emits the same `Attestation` again. The
effect is that of the repeat above: the same order hash, attester, clause,
stage and `contentRef`, at a later block, and no state moves. The direct path
has the same shape: the party itself can call `attestAsSeller` or
`attestAsBuyer` twice with the same arguments, and the coordinator stores
nothing of the first call. A set of applied attestations would add an entry to the
state tree for each one, to refuse a copy that tells a reader nothing. Once the
order is resolved the bytes are refused (`OrderAlreadyResolved`).

**Tests**: `the_same_signed_attestation_lands_again_in_a_later_batch_while_its_order_is_open`
(`prover/lib/tests/attestation_vectors.rs`),
`test_settleBatch_aStateNeutralBatchLandsTwiceAndMovesNoToken`
(`test/core/verifier/FigaroBatchVerifierTest.t.sol`);
`test_settleBatch_revertsOnStaleRoot` (a batch that moved the root).

---

## 28. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 29. Public pieces no code of ours reads stay for a stranger's reader

**Pattern**: Each piece below is public, and no contract, SDK reader, page,
relay or agent in this repository reads it; tests and ABI lists are not
readers.

**Why it looks wrong**: Surface nothing reads is surface to audit for nothing.

**Why it is correct**: Each one answers a question a stranger asks of the
chain without trusting this project's software or documents.

| Piece | What it gives a stranger | Who would read it |
|---|---|---|
| `MembersRegistry.MemberWithdrawn(member, amount)` | The receipt of the release: the stake left the registry, to which wallet, and how much. De-surfacing is `MemberWithdrawalRequested`, which the readers fold | The member, or anyone auditing the registry's balance against its stakes |
| `MembersRegistry.liveSince(member)` | The time the member's present stake began, or zero when it has none: how long the stake has stood, which `registered(member)` does not say | Anyone who weighs a member by how long it has kept its stake in place, a process design's own reader among them |
| `registeredAt` in the list of keys' `bindings(kind, key)` | The block timestamp at which the key was registered, which our readers test only against zero | Anyone who asks whether an agreement was on the chain before a given order committed, or who orders the registry's entries by age |
| `amount` in the list of keys' `DepositWithdrawn`, for an entry of any kind | How much stake left the registry with this withdrawal, which the SDK's parsers skip | Anyone auditing a registry's balance against the stakes paid in and paid out, from the logs alone |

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

**Tests**: `COMMITMENT_TYPEHASH is the hash of the type string CommitmentTypes.sol declares`
(in `sdk/tests/commitments.test.ts`) pins the struct's fields.

---

## 31. The topology leaf has a shape of its own

**Pattern**: The orders an order follows are a leaf of the agreement format,
not a registered clause, and not a reserved key in the clause-leaf shape. The
leaf has a domain word of its own and an inner preimage of 96 bytes, where a
clause leaf's and the provenance leaf's are 64 (`computeTopologyLeaf`,
`sdk/src/agreement.ts`; the formula is in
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
opens under no clause key, so it is registered nowhere and attested
nowhere, with no contract and no verification key moved. On chain a
data hash is a `bytes32`; off chain the SDK refuses a withheld clause whose
`dataHash` is not 32 bytes (`hashClauseData`) and a clause entry under
`TOPOLOGY_LEAF_DOMAIN` or `PROVENANCE_LEAF_KEY` (`agreementLeaves`,
`sdk/src/agreement.ts`), so no entry of a served agreement rebuilds either
format leaf, and `anchorAgreement` refuses a document that tries
(`sdk/tests/topologyLeaf.test.ts`, `sdk/tests/anchored.test.ts`). The leaf's
exact shape, and the domain word that keeps a process design leaf of the same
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

**Tests**: `sdk/tests/clauses/spec.test.ts`,
`sdk/tests/clauses/schema-conformance.test.ts` and
`sdk/tests/clauses/engineVectors.test.ts` (each rule, in the parser and in the
published definition); `sdk/tests/blinding.test.ts` (two commitments of one
private value differ in data hash and `checkoutHash`, and a guess of the value
alone reproduces neither); `sdk/tests/projection.test.ts` (the sign gate's
three refusals); `frontend/tests/lib/checkoutBlinding.test.ts`;
`frontend/tests/lib/contentHandoffFingerprint.test.ts`;
`frontend/tests/lib/deviceEvidence.test.ts`.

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

*Why it is correct*: the chain, the attestation coordinator and the proof
program read a clause's data hash as 32 opaque bytes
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

*Tests*: `sdk/tests/privateFieldTree.test.ts` (the SDK against the frozen
vectors that `sdk/tests/fieldTreeReference.ts`, a second implementation,
computed; one field opens to the data hash and the signed root; a duplicated
name, a misplaced leaf, an undeclared name and a zero seed open for no reader;
the sign gate refuses an entry hashed by another rule than its spec's set
asks); `sdk/tests/blinding.test.ts` (the fill draws over a seed the buyer's
own data carries).

---

## 34. The sign gate refuses an agreement whose design it could not read

**Pattern**: An agreement whose provenance leaf names a design (an
`processDesignHash` and an `agreementHash`) is signed only against that design in
hand. The gate (`validateCommitmentAgreement`, thrown by
`assertAgreementSignable`, `sdk/src/projection.ts`) takes the design as a
required argument, and `designIssues` refuses the agreement when the design is
`null`: "the agreement instantiates assembly …, which was not read, so its
designer values cannot be checked". Every reader that hands the gate its
design answers `null` on a failed or empty read: the reference frontend's
`readSigningInputs` (`frontend/lib/checkout/orderCommitmentFlow.ts`) and the
agents' `readOfferDesign` (`sdk/src/agent/originate.ts`), which refuses every
offer naming a design when the operator gives no reader. The gate compares the
merkle root with the signed `checkoutHash` only when no other issue stands. An
agreement with no provenance leaf names no design: the gate checks it against
none when its caller passes none, and refuses it as naming no design when its
caller passes one (`designIssues`).

**Why it looks wrong**: `docs/OPEN_WORLD.md` § 1 holds that a read which
fails or resolves empty is absence, never a stand-in and never an error a
page builds on. A failed fetch of a process design from IPFS is an ordinary event,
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
a party could escape every one of these checks by naming a process design no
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
`frontend/tests/e2e/sign-gate-design.devnet.spec.ts` (a process design no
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
`orderStatus` has two readers in the contracts, and each one is checked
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

The resolution is one transaction, so a reader outside it sees status 1
before and status 2 after, never the window. The guard holds the function,
and the place of the status write changes no outcome for either reader.

**Tests**: `test_resolve_reentry_isBlocked_payoutsStillCorrect` and
`test_commit_reentry_isBlocked_resolutionStillCorrect`
(`test/ReentrancyAdversarialTest.t.sol`) arm `MockReentrantToken` to call
back into `FigaroCore` and assert the guard's own error and one payout each.
`test/ResolutionWindowReadersTest.t.sol` calls back into
`AttestationCoordinator` from inside every transfer of a resolution:
`test_theReaderInsideAResolutionsTransfers_readsWhatTheEntrySays` holds item 2
(an order at status 1 is attested, one at status 2 is refused, and the payouts
are those of a resolution with no callback), and
`test_aResolutionThatReverts_takesTheCallbacksAttestationsWithIt` holds that a
reverted resolution takes the callbacks' writes with it. Moving
the status write before the transfers fails both.

---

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
15). Under `h3`, `s2` and `olc`, a value that is no code of the standard is
refused too, because no grain can be read from it. A geohash's grain is its
length alone, so its characters are not checked. When the sibling carries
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

## 38. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 39. The buyer's attestation type signs `processId` beside `orderHash`; the seller's does not

**Pattern**: The batch path authorizes an attestation by an EIP-712 message
in one of two types. The seller signs
`AttestSeller(bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)`;
the buyer signs
`AttestBuyer(bytes32 processId,bytes32 orderHash,bytes32 clauseId,uint8 stage,bytes32 contentRef)`
(`attest_seller_struct_hash` `prover/lib/src/eip712.rs:101` and `attest_buyer_struct_hash` `prover/lib/src/eip712.rs:122`;
`ATTEST_SELLER_TYPEHASH` `src/core/verifier/FigaroBatchVerifier.sol:555` and `ATTEST_BUYER_TYPEHASH` `src/core/verifier/FigaroBatchVerifier.sol:557`). The guest recovers the
signer over the role's type (`apply_attestation` `prover/lib/src/kernel.rs:458`,
its recovery at `verify_attestation_signer` `prover/lib/src/kernel.rs:433`), and the verifier asks a wallet's code
about the same digest
(`_attestDigest` `src/core/verifier/FigaroBatchVerifier.sol:705`).

**Why it looks wrong**: Two parties attest about the same order, yet their
messages differ by one field. The difference reads as a field the seller's
message is missing, so that a seller's signature might be applied to an
order of another process.

**Why it is correct**: The order hash already binds the process.
`orderHash = keccak256(processId ‖ structHash)` on every path:
`compute_order_hash` `prover/lib/src/eip712.rs:164`,
`_requireKnownCommitment` `src/core/attestation/AttestationCoordinator.sol:198`
and `_attestTarget` `src/core/verifier/FigaroBatchVerifier.sol:682`. The
guest (`derive_commitment_ids` `prover/lib/src/kernel.rs:327`) and the
verifier (`_attestTarget` `src/core/verifier/FigaroBatchVerifier.sol:682`)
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

**Tests**: `prover/lib/tests/eip712_vectors.rs` and
`sdk/tests/eip712Parity.test.ts` hold both types' digests equal in the guest
and the SDK; `FigaroBatchVerifierTest` and `OperationStreamVectorsTest` hold
the verifier's `_attestDigest` to the same type strings.

---

## 40. A reader of a clause spec's `block` takes the spec only when its bytes hash to the CID in the registered URI

**Pattern**: The list of keys' clause entries stores a clause key and a `contentURI`, once, by
whoever registers the key first (§ 7). The key is the hash of the spec without
its `block` (`computeClauseKey` `sdk/src/discovery.ts:97`), so the key check
alone (`anchorClauseSpec` in `sdk/src/anchored.ts`) accepts any `block`. A
second check closes that: the reader recomputes the CID of the fetched bytes
in the form the URI's CID states (`checkContentAddress`,
`sdk/src/contentAddress.ts`) and accepts the bytes only on a match. The SDK
joins the two checks in `anchorClauseSpecAtUri`, and `clauseSpecViewAtUri`
builds from it the view a `SpecSource` serves. The reference frontend's
default fetcher (`defaultClauseSpecFetcher` in
`frontend/lib/shared/clauseSpecSource.ts`) runs the same check, imported from
the SDK, before the key check. Bytes that
do not match, and a URI whose CID form the reader cannot recompute, are
refused. In the frontend they are a permanent load failure
(`getClauseSpecLoadError`), and every surface leaves the clause's place empty
(`docs/OPEN_WORLD.md` § 1).

The forms either copy recomputes are the ones Kubo's `add` and `block/put`
produce for one file, listed in the header of `sdk/src/contentAddress.ts`.
Any other hash function, codec, chunker, a deeper tree, a path below the CID, a
base36 CID and an `http(s)://` locator are refused, never trusted.

**Why it looks wrong**: The key already anchors every byte a party signs and
every hash the chain or the proof program reads, and a hostile `block` cannot
change any of them (§ 7). A second hash over the `block` looks redundant, and
refusing a `contentURI` the reader cannot verify looks harsher than the
registry, which accepts any string.

**Why it is correct**: The key leaves the `block` out so that a designer may
change presentation without changing the clause; it does not make the `block`
anyone's to change in transit. The `block` is more than presentation to the
SDK's sign gate. `parseProjectionHints` (`sdk/src/projection.ts`) reads the
designer's fills from `block.design.fills`, and the gate checks that those
fills arrive unchanged (`designerValueIssues`). `specDenominationPinField`
reads the article, the scope and the fills of `block.design` to find the field
that pins the token, which the gate compares with the commitment's token. A spec served with an edited
`block` and the registered key would switch both checks off. With the CID
check, the `block` is the one the registrant pinned, so a gateway is an
untrusted transport, as it is for the key-anchored half. The check binds the
bytes to the registrant's choice, not to an honest registrant: a first
registrant chooses its own `block`, and § 7 states that residual. The Core,
the registries and the proof program read no `block`. The SDK does no I/O, so
a builder that reads the `block` calls `anchorClauseSpecAtUri` on the bytes it
fetched; another builder chooses its own rule. A URI form the reader cannot
recompute is refused rather than read, because a `block` read from such a URI
is exactly the unchecked transport the check closes.

A lying gateway makes the clause unreadable for the session, even when
another gateway in the chain would serve the pinned bytes: the frontend's
gateway chain (`walkGatewayChain` in `frontend/lib/shared/ipfsService.ts`)
falls through on a failed read only, and the check runs after it.

**Tests**: `sdk/tests/contentAddress.test.ts` checks each form
against the CID Kubo 0.42 reports for the same bytes (one chunk and three
chunks, CIDv0 and CIDv1, sha2-256 and keccak-256, base32, base16 and
base58btc), a changed byte as a mismatch, and each refused form as
unverifiable. `sdk/tests/anchoredAtUri.test.ts` holds that the key check alone
accepts a spec with an edited `block`, and that `anchorClauseSpecAtUri` and
`clauseSpecViewAtUri` refuse it at the registered CID.
`frontend/tests/components/RegistryExplorerContentState.test.tsx`
serves a spec with a swapped `block` under its registered CID through the
default fetcher and holds that the registry page shows no row for the clause
and no failure text.

---

## 41. A designer is paid only while its process design's stake stands; the list of keys returns a stake in one call

**Pattern**: the order fee that the project's frontend and the SDK's
`commitWithOrderFee` send with a direct-path commit pays its designer's share
to whoever registered the order's process design, only while that
registration's stake is live (`frontend/lib/fee/orderFee.ts`,
`readOrderFeeRecipients`; § 62). Once the designer withdraws the stake, the
share goes to the DAO. The list of keys returns an entry's stake in one call,
`withdrawDeposit(kind, key)`, by the stored `registeredBy`, once, with no wait.

**Why it looks wrong**: a process design that orders still run on, whose
designer is not paid because its stake was withdrawn, looks like pay taken
back for work still in use: a process opened before the withdrawal keeps
adding orders that name the design. And `MembersRegistry` holds its stake for
a cooldown (§ 14), so the list of keys returning an entry's stake at once
looks like a missing guard.

**Why it is correct**: the stake prices the registration, and it cannot be
recovered while the registration still earns. Paying a designer after its
stake came back would let it hold the stake only until it chose to leave and
be paid for the design after. The withdrawal also takes the design out of the
network-wide reads, so the frontend offers it for no new process; what it is
still paid for is only the orders of processes already running, and those
pay the same fee, its share sent to the DAO. The order that keeps the pay is
to keep the stake.

The list of keys needs no wait. § 14's wait stops one stake being recycled
across identities, and the list holds no identity: a key is the hash of the
content, and the registry holds no name, so there is nothing to take but bytes
(§ 7; what each key covers is `docs-site/site/protocol/clauses.mdx` § "The
five hashes, and exactly what each covers"). A process design's stake prices
its pay: the designer is paid only while it is live. A clause's or an
agreement's stake is its listing price, and neither is paid by the fee. A
designer releases a new version by withdrawing the old key and registering the
new one. A wait would hold a second stake for its whole length on every
release.

**The accepted residual: a key burned for the price of gas.** With a one-call
withdrawal, a rival that sees a designer's registration in the mempool can
register the same key first and withdraw it in the same transaction. Its stake
comes back at once, so it pays only gas. The key stays registered and
withdrawn for good: no order on a process design so burned pays a designer,
and the designer's transaction reverts as a second registration. The rival can
do so again for each new key the designer tries. The stake prices a
front-runner that keeps the key, because that stake must stay live for the key
to be paid; it prices nothing for one that burns the key. Nothing on the chain
bounds the burn. The reference frontend pins the content and registers in one
act, by its own choice, so nothing shows before the transaction reaches the
mempool, and a private mempool hides the transaction itself.

**Tests**: the list of keys' suite (`test/registries/KeyRegistryTest.t.sol`:
`test_withdrawDeposit_inTheSameBlock`, `test_withdrawDeposit_onlyOnce`,
`test_withdrawDeposit_onlyTheRegistrant`) holds the one-call withdrawal by the
registrant, once; `test/registries/KeyBurnInOneTransactionTest.t.sol` holds
the burn; the members registry's withdrawal is the two-step one of § 14. The
fee's send (`frontend/tests/lib/orderFeeSend.test.tsx`, "a designer who
withdrew the process design's deposit is not paid") holds the share sent to
the DAO, at the same fee.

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
for a group, a `|`, `*`, `+` or `?`
(`sdk/tests/clauses/engineVectors.test.ts` holds each such shape).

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
verification key, since the proof program reads no pattern.
The list of reasons a refused content carries is not bounded; one reason per
value at most, so the number of values bounds its cost. A field that wants
short values declares `maxLength`, which is refused first and adds nothing to
the total.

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

---

## 43. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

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
   `src/core/verifier/FigaroBatchVerifier.sol`). This project's relay program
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
The integer range, the `enum` bound and the stage range are stated in
`docs-site/site/protocol/clauses.mdx` § "The clause-spec format" and the
published definition; the nesting bound and the stream's 16-bit counts are
stated in the code that holds them (`spec.ts`, `operation_stream.rs` and the
verifier's stream comment) and in this entry. The proof program reads no spec,
so changing a size of the clause format needs no new verification key.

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

## 46. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 47. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

---

## 48. This number names no decision

A number in this document is never given to a second decision, so a citation
of one always means the same thing.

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
   `processes` getter, which a reader of a process's state decodes
   (`sdk/src/events.ts`).
2. `AttestationCoordinator` learns an order's state in one read of
   `orderStatus(orderHash)`. A hash of the process's orders would make it
   hold, and its caller send, the whole list to check one order.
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
`test_theReaderInsideAResolutionsTransfers_readsWhatTheEntrySays`;
`test/core/verifier/CoreBatchEquivalenceTest.t.sol` (`CoreBatchEquivalenceTest`).

---

## 50. History is rebuilt from events; each party brings its own access to them, and the project hosts no indexer

**Pattern**: no contract stores a history a reader needs. The Core, the
verifier and the registries emit every field a reader needs, and
each reader rebuilds state from those events: the SDK's readers, the reference
frontend (a cache in the visitor's own browser over `getLogs`,
`frontend/lib/core/eventCache.ts`), the software agents, and the relay, which
rebuilds the state behind the verifier's root from the chain alone
(`REBUILD_FROM_CHAIN=1`; `docs/VERIFICATION_MAP.md` § "E-13 — the two paths,
operation by observable"). The project runs no indexer and rents none. A
visitor reads through an endpoint it chooses, and the app lets it set its own
(`frontend/lib/shared/publicClient.ts`); the reference frontend bundles no
list of endpoints. A history is never made of two endpoints' answers: the
cache is kept for each endpoint, and a scan stays on the one it started on.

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
that does. A page that cannot read the network says so and
shows nothing in its place (`docs/OPEN_WORLD.md` § 1).

A service can also answer short with no error: it drops old logs, or answers a
range empty. A page with no server of its own cannot see that from one
service, so the reference frontend, by its own choice, compares each scanned
history with a second service the visitor already has, the connected wallet's
own, over the blocks both call finalized (`checkEndpointLogAgreement`,
`sdk/src/logAgreement.ts`; `frontend/lib/core/eventCache.ts`, whose comments
state the rule for each kind of read; `docs/VERIFICATION_MAP.md` § 17).
Neither service is made the authority: the page never shows the wallet's rows,
never the union of the two, and never names one as right. What a disagreement
does to a read follows from what the read is for. A read that only displays
fails. A read whose rows a party acts on, where the chain refuses the wrong
act, never fails, so no disagreement stands between a party and its own act. A
gate that fails closed, and that the chain never checks again, fails and says
so. The comparison sends the block ranges a page reads to the wallet's
service, which can link the wallet's address to what it reads; that is why it
stops when the visitor has entered its own endpoint. It never compares rows
past the lower of the two finalized blocks, and never a point read.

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
verifier. The SP1 verifiers Ethereum can run, Groth16 and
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
time: a new batch verifier. The direct path is not touched: `FigaroCore`, the
attestation coordinator and the registries check ECDSA signatures over secp256k1 and Keccak-256 hashes, and none
uses BN254.

**What follows for a deployment**: the batch verifier is deployed over SP1's
verifier as it stands, which checks over BN254. The Foundation's warning names
no attack and is not withdrawn, so it is a residual each party weighs for
itself: a forged proof could move the allowances wallets gave the verifier and
the bonds it holds. A party that does not accept it trades on the direct path,
which uses no BN254. When a proof verifier over another curve runs on the
chain, the remedy is the new deployment above. On 2026-12-19 no SP1 release has
one: Succinct's change to BLS12-381 is open and unfinished
(https://github.com/succinctlabs/sp1/pull/3086). The manual states the risk to
parties (`docs-site/site/protocol/scaling.mdx`).

**Tests**: `test/core/verifier/OperationStreamVectorsTest.t.sol`
(`test_aVerifierWithoutACircuitHashIsRefused`,
`test_aVerifierWhoseCircuitHashIsZeroIsRefused`: a contract that names no
circuit, a gateway among them, is refused at deploy).

---

## 52. A check no call can reach is kept: `DuplicateCommitment`

**Pattern**: `FigaroCore.commit` refuses an order whose status is already set
(`DuplicateCommitment`). No call reaches it today. A repeated root order is
refused first by `ProcessAlreadyExists`. A repeated sub-order is refused first
by `RunningTotalMismatch`, since its own landing moved the running total and
the Core refuses a zero payment (`ZeroPayment`).

**Why it looks wrong**: a check that cannot fire reads as dead code, and an
audit asks for it to be removed.

**Why it is correct**: it states, at the place it guards, a bound that holds
only because of a rule elsewhere. `resolveProcess` pays an order only at
status 1, so a status written twice would pay one order twice; the check keeps
that true if the zero-payment rule or the running-total rule ever changed in a
new deployment. It costs one read, and no outcome changes.

**Tests**: no test reaches `DuplicateCommitment`, since that needs a Core
without the zero-payment or the running-total rule; the rules that refuse
first are tested in `test/core/kernel/FigaroCoreRevertBranchTest.t.sol`.

---

## 53. No contract of the project sends a token's EIP-2612 permit with the commit

**Pattern**: a party approves the Core in a transaction of its own before its
first commit. `FigaroCore.commit` pulls each bond by `transferFrom` from the
party the commitment names, `c.buyer` for twice the payment and `c.seller` for
twice the running total (`_pullExact` `src/core/kernel/ExactPull.sol:27`, its
`safeTransferFrom` inside it, called once for each party). The allowance it
spends is the one that party gave `FigaroCore`. `commit` never reads
`msg.sender`: it recovers both parties' ECDSA signatures over the commitment
itself, so any wallet or contract may send it. No contract
of the project calls a token's `permit`.

**Why it looks wrong**: a token that implements EIP-2612 lets its holder set
an allowance by a signature in place of a transaction, and any address may
send that `permit` (https://eips.ethereum.org/EIPS/eip-2612). So a first buyer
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
   sixth layer: it sets the allowance the Core's pull spends and never becomes
   a party. It delivers no bond currency, so it is not the funding placement of
   `docs/OPEN_WORLD.md` § "Where a composed contract may stand — the four
   placements". A stranger who wants a dedicated contract may deploy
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

**What a party still does**: a party whose bond currency has no EIP-2612
`permit` approves in a transaction of its own. Whether a tool bundles the
permit with the commit is that tool's choice.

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

**What another builder may do**: keep the sent copy another way, durably or
in the sender's own inbox. No contract and no part of the SDK reads where a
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
(`swapAndCommitCall` `frontend/lib/composability/useSwapAndCommitActions.ts:35`). The commitment
both parties sign names no coordinator
(`Commitment` `src/core/kernel/CommitmentTypes.sol:23`), the relayed leg carries none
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
   (`WitnessSwapAndCommitCoordinator` `src/composability/WitnessSwapAndCommitCoordinator.sol:117`, its NatSpec,
   and `commit` `WitnessSwapAndCommitCoordinator.sol:265`). The bilateral signature is unchanged by it.
2. Each party obtains the tokens of its own bond. How a party comes to hold the bond currency
   is its own act, as its wallet is: the Core reads only that the tokens are
   there at the pull. So the coordinator is the funding party's own choice,
   and no counterparty, designer or term has a say in it.
3. What a party signs fixes its own route. The party's Permit2 witness binds
   the router, the input token, the cap, the route, the commitment and the
   party's place in it, and Permit2's `spender` binds the coordinator
   (`SwapWitness` `WitnessSwapAndCommitCoordinator.sol:137`). Whoever
   submits cannot change any of them.
4. The page guards the approval it gives. A coordinator a browser names must
   state the Permit2 the deployment record's coordinator states, since the
   page approves the party's input token to that Permit2
   (`permit2Refusal` `frontend/lib/composability/swapFunding.ts:57`).
5. `docs/OPEN_WORLD.md` § "Where a composed contract may stand — the four
   placements" places funding inside the `commit` transaction and terms under
   `checkoutHash`. A clause that named a coordinator would put a funding
   choice among the terms: the Core never reads it, the coordinator never
   checks it, and only a frontend that chose to honor it would. So the
   reference tooling reads no coordinator from a clause.

**What happens when the two browsers differ**: one commit transaction calls
one coordinator's `swapAndCommit`, which runs both legs and then the commit
(`swapAndCommit` `WitnessSwapAndCommitCoordinator.sol:244`). Both legs therefore go
through one coordinator. A buyer's leg signed for coordinator A, sent by a
seller's browser through coordinator B, names A as Permit2's `spender`, so
Permit2 refuses it and the whole transaction reverts. Before the seller
signs, and before a fully signed order is sent, the page checks the buyer's
relayed leg against the coordinator this browser names, its Permit2 and its
router, and refuses with a sentence that names the coordinator and says to
name the buyer's one on `/endpoints`
(`carriedLegRefusal` `frontend/lib/composability/swapFunding.ts:340`; called from `acceptOrder`
and `commitOrder` through
`assertCarriedLegSendable` `frontend/lib/checkout/orderCommitmentFlow.ts:449`). A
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

**What another builder may do**: a designer may compose a clause with an
`address-hex` field that names a coordinator, which the parties then sign as
any other content and a frontend may preselect. Anyone may deploy another
coordinator with another router, and a party names it in its own browser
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

## 57. Two inputs no contract checks: the swap coordinator's addresses and a member's profile address

**Pattern**: the constructor of `WitnessSwapAndCommitCoordinator` stores the
Core, Permit2 and the swap venue as given, a zero address included.
`MembersRegistry.register` and `updateProfile` emit whatever `metadataURI`
string they are given, an empty one included.

**Why it looks wrong**: a constructor with no zero-address check is a static
analyzer's standard finding (Slither's `missing-zero-check`), and an input
left unvalidated reads as an oversight. `KeyRegistry.register` does refuse an
empty `contentURI`, so the members registry looks inconsistent beside it.

**Why it is correct**: neither input can cost anyone a token. A call to a
coordinator deployed with a zero address costs its sender the gas of a revert.

A coordinator holds no token and no state about any party, and anyone deploys one (§ 55). One
deployed with a zero address commits nothing, since every `swapAndCommit`
reverts. A zero Permit2 has no code to call. A zero Core returns nothing where
`commit`'s two values are expected. A zero router is refused as a spender by
an input token that refuses the zero address, and for any other token the swap
delivers no bond token, so the call reverts before the commit
(`OutputBelowBond`). No party's token stays in it, since the whole call reverts.
Its deployer deploys another. A check in the constructor would refuse one wrong
address out of all the wrong addresses a deployer can give; an address with
code that is not the Core is as wrong as zero, and no check tells it. The
deploy script of this repository checks the venue it is given
(`_requireSwapVenue`, `script/DeployBase.s.sol`).

A registry lists and never admits. The members registry reads no profile and
cannot tell an address a reader can fetch from one it cannot; an empty string
is one more unreadable address. A member that gives one holds a live stake
and has no profile for a reader to fetch, which is its own loss; it publishes a readable address with `updateProfile` at any time
while its stake is live.
The list of keys differs for a reason of its own: its entry is written once
and never changed, so an empty address there could never be put right.

**Tests**: `test_aCoordinatorDeployedWithAZeroCoreCommitsNothing`,
`test_aCoordinatorDeployedWithAZeroPermit2CommitsNothing`,
`test_aCoordinatorDeployedWithAZeroRouterCommitsNothing` and
`test_aZeroRouterWithATokenThatApprovesTheZeroAddressEndsBelowTheBond`
(`test/composability/WitnessSwapAndCommitCoordinatorTest.t.sol`).

---

## 58. A process with too many orders cannot be resolved, and no contract caps its orders

**Pattern**: `FigaroCore.resolveProcess` pays every order of a process in one
call, and the gas it needs grows with the number of orders
(`src/core/kernel/FigaroCore.sol`, its NatSpec "GAS CEILING"). EIP-7825 caps
one transaction's gas at 2^24 (16,777,216). A process whose resolution needs
more cannot be resolved, so its bonds stay locked. `commit` counts no orders
and refuses none for their number.

**Why it looks wrong**: a cap on orders that the Core does not hold looks
like a lock any process can walk into, and a lock of bonds by a size is the
shape of a denial of service.

**Why it is correct**: only the buyer adds orders. Every order of a process
names the process's buyer, and the buyer signs it (`NotProcessBuyer` in
`commit`). So no seller and no other wallet can grow a process past the cap;
the buyer who would be locked is the one wallet that chose its size. The cap
is the network's, not the Core's: it differs between chains and can change at
a fork, and the deployed Core cannot change. A number fixed in the Core would
be wrong on some chain or after some fork. A process design is held off the
chain, so no contract can read its order count at registration either.

The SDK publishes the cap a client holds
(`maxOrdersResolvablePerProcess`, `sdk/src/gasCeilings.ts`, with the
transaction cap `TRANSACTION_GAS_CAP`). It reads the block gas limit live and
takes the smaller of the two limits. Another builder's client holds the cap
itself, or a buyer that uses it can sign past it.

**Tests**: `test_Gas_resolveAtPublishedCapFitsTransactionCap`
(`test/core/kernel/GasCeilingTest.t.sol`) resolves a process at the SDK's
published cap under 2^24; `sdk/tests/gasCeilings.test.ts` holds the SDK's and
the Foundry test's transaction caps equal.

---

## 59. The swap coordinator's `enabled` flags are in no signature

**Pattern**: `WitnessSwapAndCommitCoordinator.swapAndCommit` takes a
`SwapFunding` leg for each party, and each leg's `enabled` flag says whether
the coordinator pays that party's bond from a swap
(`src/composability/WitnessSwapAndCommitCoordinator.sol`). The party's Permit2
witness binds the router, the input token, `maxInput`, the route, the
commitment and the role, and not the flag. Whoever sends the call can set a
leg's flag to false.

**Why it looks wrong**: a party that signed a leg chose to pay its bond from
another token. A sender who turns the leg off overrides that choice, and the
Core then pulls the bond in the bond token from the party's own balance.

**Why it is correct**: the commitment signature already permits that pull.
`FigaroCore.commit` checks no sender, so anyone holding both commitment
signatures can call it directly, and the Core pulls each bond from the party
under that party's standing approval to the Core. A leg turned off leaves the
call in that same state. No token is lost: the party's bond is locked as it
signed, and its input token is not moved. If the party holds no approval or
no balance in the bond token, the commit reverts and nothing moves. The
unused permit cannot be spent elsewhere: its witness names this one
commitment, and a commitment commits once, so the permit is dead after the
commit. A party that will pay its bond only from the swap keeps no approval
to the Core in the bond token beyond the call.

**Tests**: `test_SubOrder_EachLegFundsItsOwnBond`,
`test_BuyerPaysDifferentToken`, `test_SellerPaysDifferentToken`,
`test_RevertWhen_LegSpentOnAnotherCommitment`
(`test/composability/WitnessSwapAndCommitCoordinatorTest.t.sol`). No test
turns off a leg a party signed.

---

## 60. The swap coordinator returns its whole balance of the input token

**Pattern**: after the swap, `_fund` sends the coordinator's whole balance of
the leg's input token to the party, not the unspent part of what it pulled
(`inputResidual`, `src/composability/WitnessSwapAndCommitCoordinator.sol`).
A token sent to the coordinator by mistake goes to the next party that swaps
from that token.

**Why it looks wrong**: a contract that pays out a balance it did not take
from the caller looks like a leak of someone else's tokens.

**Why it is correct**: the coordinator holds no token between calls. Every
call pulls a leg's input, swaps it, forwards the whole output and returns the
rest within one transaction, or reverts whole. So the only balance it can
hold is one a wallet sent it outside any call: a leg's input token goes out with the
next leg that uses it, and any other token stays. No contract can return such a
token to its sender, since the coordinator does not know who sent it and has
no admin (§ 3). Sending the whole balance leaves none of the leg's input token
after each call, which § 55 and § 57 rely on. A wallet that sends a token to the
coordinator by mistake has lost it, as it would to any contract with no
withdrawal.

**Tests**: `test_InputResidualRefunded`,
`test_ZeroInputResidual_NoZeroTransfer`,
`test_CoordinatorHoldsNoTokenAfterBothLegs`
(`test/composability/WitnessSwapAndCommitCoordinatorTest.t.sol`). No test
sends a token to the coordinator outside a call.

---

## 61. Constructor values no contract checks: the registries' stakes and cooldown

**Pattern**: two constructors store values they do not bound.

1. `MembersRegistry` stores `withdrawalCooldown` as given. A value near
   2^256 makes `block.timestamp + withdrawalCooldown` overflow in
   `requestWithdrawal`, which then reverts for every member, so every stake
   is locked for good. A value that does not overflow but is very large locks
   them as surely.
2. `KeyRegistry` and `MembersRegistry` store `registrationDeposit` as given,
   zero included. A stake of zero prices no registration.

**Why it looks wrong**: each is a constructor that accepts a value that
breaks its contract, and a static analyzer or a reviewer flags each as a
missing check.

**Why it is correct**: each value is fixed once, by the deployer, and is
public from the deploy. A wrong value breaks only that deployment, and its
deployer deploys another; anyone reads the values before staking or trading
on it. A bound in the constructor would refuse one wrong value out of many: a
cooldown of a century is as wrong as an overflow, and no number tells a right
one on every chain. The same holds for the wiring between contracts: an
address with code that is not the Core is a wrong deployment (§ 57).

This repository's deploy passes safe values and checks them after.
`script/DeployBase.s.sol` deploys both registries in one run.
`scripts/check-deployment.mjs` reads back both stakes and the cooldown against
the expectations file, and each link between the contracts
(`DEPLOYMENT_LINKS`, `sdk/src/releaseCode.ts`). Another deployer checks its
own.

**Tests**: `scripts/check-deployment.mjs` against each deployment record. No
Foundry test deploys these contracts with the values above.

---

## 62. The order fee is the tool's, not the protocol's: a third of the order's gas, sent beside the commit in one Multicall3 transaction

**Pattern**: no contract charges a fee, and the Core takes nothing from a
trade. The project's frontend and the SDK's `commitWithOrderFee` send one with
each direct-path commit (`sdk/src/orderFee.ts`, `frontend/lib/fee/orderFee.ts`),
the commit an agent sends through the SDK's `executeAction` among them,
and this project's relay charges the same one for each commit it lands
(`prover/sequencer/src/fee.rs`, `prover/sequencer/src/payment.rs`).
It is a third of the gas of the order's commit and resolve
(`commitAndResolveGasOfOrder`), at the latest block's base fee, read when the
bundle is planned, just before the wallet opens. 60% goes to the designer of
record of the order's process design while its registration's stake stands
(§ 41), 30% to the DAO's Safe and 10% to the founder. The transfers and the
committing call, `FigaroCore.commit` or the swap coordinator's
`swapAndCommit`, go in one Multicall3 `aggregate3Value`, which lands whole or
not at all. Each recipient is read where the tool can check it: the designer
from the list of keys' `standing(kind, key)` at the send; the DAO from the
deployment record's `daoTreasury`, which must hold code, and which
`scripts/check-deployment.mjs` checks is the Safe the expectations file
derives; the founder from the release's own expectations file,
`deployments/<chainId>.expected.json`, `wallets.founder`, which the SDK
carries as `FOUNDER_BY_CHAIN`, so that no caller names a recipient. A share whose
designer is missing, withdrawn or refuses ETH, and a founder's that is
refused, goes to the DAO; when the DAO's transfer would fail, or the chain
states no DAO or no founder, nothing is sent.

On the batch path the party that sends a commit pays the relay's operator, in
the transaction that lands its batch: the fee above, and the order's share of
the batch's gas. It grants the operator's address an allowance in ETH, a
delegation from its own account (ERC-7710) that its EIP-7702 code honors. The
operator's account redeems the delegations, pays each order's three shares and
calls `settleBatch` in one transaction to itself, through the `execute` of its
own EIP-7702 code. The recipients are the same: the designer is read from the
process design the order's provenance leaf names, which the party opens against
the signed `checkoutHash`; the DAO and the founder are the operator's
configuration, which its `GET /quote` states and the site refuses when they are
not its own. A commit nobody pays for is not batched.

**Why it looks wrong**: a fee paid to a DAO and a founder looks like the rent
the contracts are said to take none of, with an institution placed in every
trade. A fee no contract enforces can be skipped by sending `commit` directly.
Recipients read off the chain, one from a file the site ships, look
spoofable. A fee sized by gas, not by the value traded, looks arbitrary. And an
allowance to a relay's operator looks like trust the batch path is said not to
need.

**Why it is correct**:
1. **The protocol is untouched.** The Core names no recipient, reads no fee
   and treats an order the same whoever sends it, so neither Nash
   equilibrium moves: the bonds, the commit and the buyer's resolution are
   what they were. A fee inside a contract would make a recipient a party to
   every trade and need a key to change it, which § 3 refuses.
2. **Skipping it is allowed.** A party that builds its own transaction pays
   none, and another tool may charge its own fee or none. The fee is the
   price of this tool, sent by the party's own wallet with its consent on the
   confirm screen, so it competes with every other way of sending a commit.
3. **The same gas, the same fee.** The fee reads nothing the parties chose:
   not the value traded, not the token, not who designed the process or
   whether a recipient accepts ETH. Two orders of the same kind at the same
   base fee pay the same. A share that cannot be paid goes to the DAO rather
   than being dropped, so no designer, missing or refusing, makes an order
   cheaper. A fee on the value traded would read a token's price no contract
   knows, and make the tool's price grow with the trade it carries.
4. **One transaction, all or nothing.** `FigaroCore.commit` and
   `swapAndCommit` never read their sender, so Multicall3 can send them. No
   fee is paid for an order that does not land, and no order this tool sends
   lands without its fee. The committing call is simulated alone first, so a
   revert reaches the party by its contract's error name; Multicall3 reports
   only that a call failed.
5. **Each recipient is checked where it can be.** Who designed the process
   design is the list of keys' to say, so it is read from the chain at the
   send. The DAO's Safe is a deployment's, so it comes from the deployment
   record, which the deployment check holds to the Safe's owners. No
   contract names the founder, so its address is part of the SDK's and the
   site's release, stated for each chain in the expectations file: changing
   it is a new release, readable in its source. `commitWithOrderFee` takes no
   recipient from its caller. The
   confirm screen shows each address and where it was read.
6. **The batch path costs a fake order the same fee.** A path that carried
   none would be the cheaper one for it. The fee is a third of the gas the
   order would take on the direct path, not of its share of the batch's, so
   the designer, the DAO and the founder receive the same on either path.
7. **A party of the order pays, never the operator.** An order somebody else
   pays for costs its sender nothing, and a wallet that is designer, buyer
   and seller at once would earn the designer's share on every fake order. So
   the delegation's root is the order's buyer or its seller, and the
   redemptions stand between the two hooks of the Delegation Framework's
   `NativeBalanceChangeEnforcer`: account code that answers and pays nothing
   reverts the transaction. The one exception is an operator that is itself a
   party of the order, which pays from its own account.
8. **The operator's own address redeems, never Multicall3.** Multicall3 calls
   for whoever asks, so a delegation to it could be redeemed by anyone. The
   relay refuses a delegation to any other address than its operator's, the
   framework's "any delegate" included.
9. **Nothing is held for a party.** There is no balance and no ledger. The site
   asks the wallet (ERC-7715) for what this order can cost and no more, ending
   when the operator says a batch has landed. The party sees the amount in its
   wallet and may change it or grant another kind of allowance; the relay
   reads no kind, and a redemption that simulates is the whole check. A wallet
   that grants none takes the direct path.
10. **An agent's order pays the same fee.** A wallet an agent operates is a
   party like any other, and a path of this project's tools that carried no
   fee would be the cheaper one for a fake order, as in point 6. The SDK has
   one function that sends a commit, `commitWithOrderFee`, and every path
   of its agent module sends through it: `executeAction`, `originateProcess`
   and each order of `originateChain`. The policy
   signer grants Multicall3 one function, `aggregate3Value`, and reads the
   bundle call by call (`evaluateOrderFeeBundle`, `sdk/src/signer/gate.ts`):
   ETH transfers, at most three, that add up to the transaction's value and to
   no more than one order's fee at the transaction's fee cap, then one
   committing call the policy allowlists, none allowed to fail.

**What a party's reports show.** The transfers leave no event, so the audit
and evidence reports read the fee from the calldata of the transaction that
committed the order (`orderFeePaidIn`): the amount, who paid it and each
address paid, on the commit's line of the timeline, and in the financial
statements a row in ETH for the account that paid. They state a payment, as
they state a bond; the fee's rule is told at the checkout's confirmation and
here. A batched order's fee is paid in the transaction that lands its batch,
which the reports do not read yet and name as unread.

**Accepted residuals**: a party that registers a process design of its own,
a fork of another's included, and runs its orders on it receives the
designer's share of its own fee. Forking is open to anyone (§ 7), the sign
gate holds the agreement to the design it names (§ 34), and the seller must
bind that design, so this is a designer paid for a design in use. A recipient
whose transfer passes in the simulation and fails when the bundle is sent, a
contract that changed in between, reverts the whole transaction: the order is
not committed and the sender pays the gas, and sends again. The base fee is the one read when the bundle is planned,
and the block that includes it may have another. On the batch path the
allowance does not name the order, so an operator can draw it without landing
the order: the party's exposure is that one allowance until it ends, and every
draw is public. The gas share is the node's estimate for the batch divided by
the commits in it, never above the figure the operator quotes; a batch of
resolves and attestations alone is at the operator's cost. A batch of one
order can take more gas than the direct path, so a party saves only where the
batch carries more. The policy signer cannot check a transfer's recipient, since
a designer is any account: an agent steered by what it read can send the shares
of a commit it lands to other addresses, at most one order's fee each time,
inside the policy's native ceilings. The operator pays the proof, and no party is charged
for it.

**Tests**: `sdk/tests/orderFee.test.ts` (the fee, the shares, the bundle,
`planOrderFee`, `commitWithOrderFee`, the founder's table against the
expectations files); `sdk/tests/autonomous.test.ts` (an agent's commit goes
with the fee); `sdk/tests/signerGateOrderFee.test.ts` (what the policy signer
signs of a bundle); `frontend/tests/lib/orderFeeSend.test.tsx`
(both commit sites: the shares, the order of the calls, the same fee without
a designer, with a withdrawn stake or a refusing designer, a refusing or
missing DAO, typed reverts); `frontend/tests/components/AgreementPreviewModalOrderFee.test.tsx`
(what the confirm shows). No test sends the bundle with a commit on a chain;
Multicall3's code, as `scripts/deploy-local.sh` sets it on a local chain
(`scripts/fixtures/multicall3-runtime-code.json`), was run there with value
transfers alone. The batch path: `test/fixtures/order-fee-vectors.json`, one set of
fees, shares and provenance proofs the SDK
(`sdk/tests/orderFeeVectors.test.ts`) and the relay (`prover/sequencer/src/fee.rs`)
both read; the relay's own tests in `prover/sequencer/src/payment.rs` and
`prover/sequencer/src/submitter.rs` (`a_paid_batch_lands_through_the_operators_own_account_and_never_multicall3`,
`an_unpaid_commit_is_never_batched`); `sdk/tests/orderPayment.test.ts` (what the
wallet is asked for); `frontend/tests/lib/orderCommitmentFlowBatchPath.test.tsx`
(the confirm, the allowance, a wallet that cannot grant one); and on a local
chain `sdk/tests/batch-e2e.test.ts` (the shares and the gas share paid by the
batch that lands the order).

---

## 63. A route's deposits stand beside the Core, and one party's deposit pays another

**Pattern**: `RouteDeposits` (`src/composability/RouteDeposits.sol`) holds
tokens for the parties of a freight route. A route has legs. Until a close,
shippers pledge units and hauliers deposit trucks, each with a deposit. The
close settles how many trucks run on each leg, one price a leg from a curve
(`start + rise * (load - 1) / (n * k)`), and who carries whom. Each pledge is
cut where a truck ends, and each piece is one ordinary process with one order
a leg. The contract computes every field of every order, takes both sides'
signatures and bond tokens, and has each process committed in `FigaroCore`
in one transaction. After signing ends, a side that was ready is paid its
order's payment from the deposit of the side that was not.

**Why it looks wrong**: a contract that holds the parties' tokens and pays
one from another's looks like the party in the middle the bonds exist to
remove, and like an exit added to the mechanism.

**Why it is correct**:

1. **It is no party and decides nothing.** Every step is a public rule over
   public inputs, which anyone runs and checks. It has no owner, no upgrade
   and no fee. It signs for nobody: `commit` recovers both parties'
   signatures itself.
2. **It meets the five conditions of `docs/OPEN_WORLD.md` section 2.** It
   never resolves and holds no Core bond: at the commit it sends each party
   its bond tokens, and the Core pulls them from the party. What it pays
   depends on whether an order was committed (`orderStatus` is not 0,
   whoever sent the commit), never on how a process resolves.
3. **The Core's two Nash equilibria are untouched.** After the commit the
   bonds and `resolveProcess` are the Core's own, so buyer and seller, and
   the co-sellers among themselves, face the choices they face without it.
4. **Its own step has a Nash equilibrium of its own: everyone signs.** Each
   party's deposit stands behind its signature. A side that does not sign
   pays each ready side its order's payment, so one owner of several
   parties cannot break a process for free.
5. **A haulier that was not ready owes its share even when its own order
   reached the Core.** Otherwise one owner of the shipper and the first
   truck puts the first order in the Core in the last second, nobody seems
   missing, and the next haulier loses its freight unpaid.
6. **A party's duties are its own.** Its approval to the Core covers all it
   signed and stands until commits end; an approval found short marks the
   side not ready.
7. **A side is marked only by its own doing.** When a commit fails, the
   contract reads the chain for who is short: each side's approval to the
   Core against what the orders still to send pull from it, and for the
   shipper the process's state in the Core. It marks nobody on the word of
   the failure itself, since the call passed through the token, and a
   token that calls its holder lets a party write that word and name
   another. Whoever kept its approval is never marked, so being ready
   still makes a side whole, which is what signing rests on.

**Accepted residuals**: when a haulier is missing, the first legs can still
be committed in the Core directly, since signatures handed in are public; the
shipper withdraws its approval if it does not want them alone. A unit worth
less than the gas of signing for it makes a bad route. A haulier that
misstates its least load can gain in rare cases, from nobody's deposit. The
best outcome is not searched for on the chain: the best one stated stands.
The token rule is the Core's (§ 9): every pull is `_pullExact`, so a token
that delivers less than asked is refused at the deposit, and a balance the
token changes outside a transfer is not seen. Every function that moves
tokens is `nonReentrant`.

**A token that calls its holder**: § 9 does not refuse a token that calls
its holder during a transfer. On a route in such a token a party's own code
can make a commit fail: nobody is marked, the process is not committed, and
every side takes its own back, so a side that was ready is not paid. No
token is lost, but such a route does not keep the signing step's Nash
equilibrium, and nothing in the contract or the sign gate refuses it
(`test_KNOWN_a_party_whose_code_undoes_its_own_approval_inside_the_commit_leaves_unmarked`,
`Marks.t.sol`). `place` and `stateOutcome` move no token and carry no
reentrancy guard, so under such a token a party's code can call them from
inside a payment made to it. `place` then makes the orders it would have made
in a call of its own; every record a payment depends on is written before the
payment, so nothing is paid twice
(`test_a_haulier_called_inside_its_trucks_payment_is_paid_once`,
`StorageEdges.t.sol`).

False freight, units a haulier orders from itself from another wallet, is
not prevented. It touches none of the Nash equilibria: such an order is
signed like any other, so everyone signing still stands, and in the Core it
is bonded and resolved like any other. What is left is a haulier raising a
leg's price against the shippers it shares the route with. No rule tells a
false unit from a real one (`docs/OPEN_WORLD.md`, pattern 9): what answers it
is the route's public events and the members who read them. How far it can
go is bounded: riding its own truck
of `k` units among `n` it gains at most `rise * k / (4 * n)`, and carried by
another's truck it costs the full price and never pays
(`false_freight_capped`, `false_freight_on_another_truck_never_pays`,
`formal/lean/FigaroRoute.lean`, for a given number of trucks).

**Who calls `place`**: no rule of the contract says, and nothing is paid for
it. Until `place` has gone through a pledge, the pledge has no orders and its
deposit does not come back, so every party of the route needs the call and
one call serves all. Calling is each party's best answer when nobody else
has, and waiting is when another does (`calls_when_nobody_else`,
`waits_when_another_calls`, the same file): nobody calling is not a Nash
equilibrium, and which party calls is settled among the parties of the
route.

**Nobody is named to commit a ready process, and its caller pays the order
fee.** Anyone may call `commitProcess`, and one call serves every side. The
contract takes no fee; the order fee is sent with a commit by the site and
the SDK (§ 62), so on a route it is the caller's, with the gas. Calling is
each ready party's best answer when nobody else has, as long as the gas and
the fee together are less than what the committed process is worth to it,
and waiting is when another does (`commits_when_nobody_else`,
`waits_when_another_commits`, the same file). With the fee a third of the
gas the condition is four thirds of the gas
(`commits_with_the_fee_a_third_of_the_gas`). No code of the SDK or the site
sends a route's commit yet.

**Inside its conditions the route corrects itself; outside them the token
holds the parties together.** The proofs carry conditions: deposits that
cover the payments, a given number of trucks, one party at least that calls.
Within them each party's best answer is the one the route needs. What they
leave open, which party calls and what a member does to those it shares a
leg with, no rule of the contract settles. A route names one token, and
every pledge, deposit and order of the route is in it: the route is open to
whoever holds that token, and a haulier that deposits a truck accepts it.
Which token is the process design's to say, as for any process: a design
that pins one (`figaro-utility-token`) fixes it for every route made from it.
The contract takes the token as a field of the route (`Route.token`) and,
reading no clause, does not hold it to the design; that check is the sign
gate's, which no code yet makes for a route's orders. The contract issues no
token and reads none but the route's. Nothing in a
route is local: the contract is one address that a haulier anywhere can use,
and routes that name the same token form one economy wherever they run. That
token is the way in to every haulier and every truck deposited on those
routes, so a shipper in any market reaches them by holding it, and its worth
rises or falls with all the trade done through it (`docs/OPEN_WORLD.md`,
pattern 8). The interests of its holders, in whatever market they are, meet
in the routes of that token working.

**What a route fixes and what the shipper fills.** A leg carries two lists
(`Leg.fixedLeaves`, `Leg.keys`). The fixed leaves are the leaves of the
clauses the route states for every order of the leg, and the provenance
leaf. The keys are the clauses the shipper fills: a pledge carries one data
hash for each key of each of its legs (`_pledgeLeaves`), so their content is
the shipper's own and enters each order's `checkoutHash`. The law and the
forum are the shipper's, as for every buyer: `figaro-applicable-law` and
`figaro-arbitration-kleros` are among a leg's keys, never its fixed leaves.
A process has one law and one forum, the shipper's, on every leg. The
contract reads no clause and compares no data hash of one leg with
another's: the check is the counter-signer's, beside the sign gate
(`followedOrderIssues`, `sdk/src/projection.ts`), which refuses an order
whose content for a clause the design composes for the whole process is not
that of the order it follows. Each leg after the first follows the leg
before it, so a haulier that makes the check signs no leg under another law
or forum than the first leg's (`sdk/tests/routeDepositsParity.test.ts`).
A haulier deposits its truck before it
sees the law and the forum of the pledges it carries: trucks and pledges
both come in until the close (`depositTruck`, `pledge`), a pledge puts only
the hashes of its data on the chain, and which pledges a truck carries is
settled after the close. It reads them in the order it is asked to sign, and
a haulier that does not sign pays from its deposit (4).

The contract is not deployed and
has had no outside review and no line-by-line mutation run
(`docs/VERIFICATION_MAP.md` § 16.6).

**What it stores**: only what a later call checks; what a reader needs is in
its events (§ 50). A route takes at most eight words for its token, times,
counts and standing outcome, the sum of the legs' tops among them, and one
word a leg. A pledge takes one word, a running hash. A truck takes one word.
A process takes two: one for its sides' marks, and one for its orders, the
hash of their EIP-712 struct hashes in their order. Every call that takes a
process's orders takes the whole list and is held to that hash; a haulier
handing in one order passes the struct hashes of the process's orders with
it, and its own order must be the one at its place. A pledge without a place,
once claimed, is one bit in a word that 256 pledges share. An outcome walked
over several calls holds two words until it stands, and none after. A truck's
word is deleted at its claim when the truck does not run, or when `place` has
gone through every pledge; a truck that runs and is claimed before that
keeps its word, marked claimed, because `place` reads its haulier for the
orders it makes. The deleted word is its own mark: a second claim finds no
haulier, and no truck is deposited after the close. The other words stay
after the route's last claim. They are a cost to every node and to no party:
no token rides on them. On a route of 3 legs, 3 trucks and 10 pledges of
which 4 are placed over all three legs, 32 words are written and 29 are left
after the last claim (`StorageWorked.t.sol`).

**Size**: it is within EIP-170 only in the via-IR build, the one CI makes.

**Its events have one reader, its functions no caller yet.** The process
timeline (`frontend/lib/data/audit/routeEvents.ts`) adds a route's events to
the rows of a process the route made, so the audit report and the evidence
page show them beside the Core's events and the attestations, and the order
page (`/orders/view`) shows the same rows through the same reader. The reader
reads one contract's logs as a route's: the one the page's deployment record
names (`routeDeposits`; `NEXT_PUBLIC_ROUTE_DEPOSITS` in a build's own record).
Any contract can emit logs of the route's shape and copy a process's public
orders into them, so only the address tells a route from another contract, and
where the record names none the reports show no route's rows. No deploy script
writes that field yet. Whether the route made a process the reader finds in
the receipt of the process's own commit, where the route's `ProcessCommitted`
sits beside the Core's `OrderCommitted`, and it holds the route to the process
by the hash of each order `OrderMade` carries. A route whose process has not
reached the Core is therefore in no report. No code of the SDK or the site calls the contract. Its
functions are the whole of what a client needs to pledge, deposit a truck,
state an outcome, place, sign, commit and claim, and they stay for that client
(`scripts/contract-surface-read.allowlist`).

**Tests**: `test/composability/route/`, 128 tests: the whole route on the
agreement `reefer-carriage` (`Flow`), who pays whom (`Sides`, `Readiness`),
every ending for every set of parties one owner can hold on one, two and
three legs (`Owners`), signing as each side's best answer and the Core
untouched (`Nash`), the closed attacks (`Holes`), a mark that follows the
chain and never a failed commit's word, under a token that calls its holder
(`Marks`), tokens (`Tokens`), the words it stores and the check each one
serves, with the cases a review of them named (`Storage`, `StorageWorked`,
`StorageEdges`), random routes and walks (`Fuzz`, `Invariant`), gas (`Gas`), and the Halmos
harness's ten properties run on random inputs (`Properties`). Each order's
`checkoutHash` is held to the SDK's, and to its sign gate, by
`sdk/tests/routeDepositsParity.test.ts` over two fixtures in
`test/fixtures/`. `formal/lean/FigaroRoute.lean` proves the rules these tests
hold the contract to, over models: the places, the last load, the deposits,
and that everyone signing is the only Nash equilibrium of the signing step.
`HalmosRouteDeposits` proves, on the bytecode, what the deposits pull and give
back until an outcome stands, and `formal/RouteDeposits.tla` checks the
signing, the commit and the claims of one process, call by call in any order:
no token made or lost, nothing left in the route, whoever was ready made
whole, nobody gaining by not being ready, nobody marked whose approval
stood.

---

## Summary Table

| # | Pattern | Blast radius | Looks wrong because | Is correct because |
|---|---|---|---|---|
| 1 | Resolved processId is permanently closed | Core-critical | Closure-less extension "sounds protocol-aligned" | The closure IS the institution dissolving; follow-on rounds sign a fresh root; the gate derives from existing state |
| 2 | buyer == seller allowed | Core-critical | Self-dealing vector | Bond math balances; bilateral signature required; on the batch path a self-trade that commits and resolves in one batch nets to zero and calls no token, so a token with no code passes there, moving nobody's tokens |
| 3 | No admin/pause | Core-critical | No incident response | Admin = trusted third party = breaks mechanism |
| 4 | Buyer key loss is terminal | Core-critical | No stuck-fund recovery | Timeout = escape hatch = breaks both Nash equilibria; code the party's wallet installed with its key resolves (the buyer) and attests (either party) on both paths (`msg.sender` on the Core, ERC-1271 asked by the verifier on the batch path: a refused resolve and a refused attestation each revert the batch) |
| 5 | No prevrandao salt | Core-critical | Missing on-chain entropy | Validators predict prevrandao; party-chosen salt sufficient |
| 6 | Attestation reverts on resolved orders | evidence-layer | Rejecting legitimate late evidence | Evidence window closes with the institution; forums get the closed data |
| 7 | Permissionless clause registry | registry/discovery | Namespace squatting | The key is the hash of the canonical spec without its `block`: there is nothing to squat but bytes, two specs with one name are two clauses; integrity routes through the key, never the registry; garbage pollutes discovery only, priced by the stake |
| 8 | Price and counterparty fixed at signing | — | A market protocol with no price-setting contract looks unfinished | An order open at signing breaks the exact-match running total; a contract filling it in would have to be the seller, which cannot sign; prices are found before signing, by any means |
| 9 | Strict token compatibility rejection | Core-critical | Overly restrictive | Bond math requires exact amounts; the token is the parties' choice, and a non-rebasing wrapper keeps the bond |
| 10 | Single currency per process | Core-critical | Can't do multi-token commerce | The bonds, twice the payment and twice the running total, are computed from chain state alone only in one currency; a trade in several tokens is several processes, or a swap at the commit |
| 11 | No `transferTitle` / `endorse` / `nominate` for BoLs | Core-critical | Industry-standard MLETR-aligned eBLs are negotiable; CargoX / TradeTrust / TradeLens all implement this | Single-buyer invariant + parties-fixed-at-commit + no-escape-hatches each separately rule it out; cargo doesn't carry rights, the commitment does |
| 12 | `commitDeadline` alongside `salt` | Core-critical | Redundant / auction residue | Salt is identity, deadline is expiry of the unconsummated signature window; no-cancel `FigaroCore` needs signatures to age out |
| 13 | Committed `lineItems.name` / `cargo.marks` are public | privacy/evidence | Wallet-linkable purchase content leaks | Mechanism needs line items beyond the endpoints (invoices, disputes, price checks); mitigation is compositional (discreet catalog naming, coded marks) + wallet pseudonymity |
| 14 | `MembersRegistry` withdrawal cooldown holds a stake on a timer | registry/stake | Looks like stuck funds + a Core-forbidden time lock | PROTOCOL tier, not the Core — no bond or commitment involved; without it one stake is recycled across identities and prices none of them; bounded, immutable, and unconditionally claimable after `releaseAt` |
| 15 | This number names no decision | — | — | — |
| 16 | This number names no decision | — | — | — |
| 17 | This number names no decision | — | — | — |
| 18 | This number names no decision | — | — | — |
| 19 | This number names no decision | — | — | — |
| 20 | This number names no decision | — | — | — |
| 20a | This number names no decision | — | — | — |
| 21 | Batch resolve: nonce-less, deadline-less `ResolveProcess(processId, runningTotal)` authorization, by the buyer's key or its wallet code | batch-path | The canonical EIP-712 replay shape | The authorization binds a cumulative value, so it pays exactly the prefix of the process that value names and a later commit invalidates it; resolution is terminal and single-shot — the guest's root-chained state rejects a second resolve; the domain pins chain + verifier so the signature travels nowhere; a wallet-code attestation's refusal reverts the batch by name, a call that ran out of gas included, so no gas limit lands a batch without it, and the relay dead-letters it alone |
| 22 | No site pinning account; a browser with no node and no service publishes nothing | site/pinning | A visitor without a node cannot publish until it sets one | A bundled credential names its holder and makes one account a central dependency; each publishing wallet pins through its own node or a service it chose, on every chain; with neither, a publishing page shows one line and the setting, and nothing is sent |
| 23 | This number names no decision | — | — | — |
| 24 | A process design's root is a merkle tree over registered agreement hashes | registry | No stored list of a process design's agreements | A stored list or a lookup from one kind to another is an edge the list of keys does not hold; the root commits membership |
| 25 | A process design's agreements are ordered; two of them may name one registered agreement | registry | A repeated key looks like a duplicate leaf | Designs repeat terms; the index makes each leaf distinct and the root commits the multiplicity |
| 26 | The batch path validates no content and reads no registry | batch-path/evidence | A proof could check each attested content against its spec, and the chain could vouch that the spec is registered | The direct path validates no content either, so the two paths apply the same checks; a check inside the proof is no evidence to a reader; the Core depends on no registry; one unregistered key would revert every party's batch; the key freezes no clause format |
| 27 | A state-neutral batch's proof can land twice | batch-path | A proof submitted twice is the replay shape, and `BatchSettled` repeats | A batch that moves no state has prev root == new root; its second landing moves no token and re-emits copies of the first landing's attestations, so nothing a reader relies on changes; a batch that moved the root cannot land twice |
| 28 | This number names no decision | — | — | — |
| 29 | Public pieces no code of ours reads | registry | Surface nothing reads is surface to audit for nothing | Each answers a stranger's question of the chain: where a member's stake went and how much, when a key was registered, and how much stake a withdrawal from the list of keys returned |
| 30 | Topology is not in the commitment struct | Core-critical | The process's shape reads as part of what is bonded, and the events alone do not show the graph of orders | The bonds are sized by the running total alone; the parties sign the edges through the `checkoutHash`; a wallet outside the trade reads the design's edges between its entries from the registered process design, and matches no entry to an order; the counter-signer checks a sub-order's edges before it signs |
| 31 | The topology leaf has a shape of its own | agreement format/registry | The provenance leaf takes the clause-leaf shape under a reserved key, and a leaf no contract rebuilds reads as unprovable | A reserved key in the clause-leaf shape could be listed and attested by anyone; a 96-byte inner preimage opens under no clause key, with no contract or verification key moved, and the edges have no stage after commit to attest |
| 32 | A reader names the opening order from the chain, and the edges from the agreement | reader/frontend | A test on `runningTotal` in a reader of the process's shape reads as bond arithmetic deciding the graph | It decides no edge: it answers which order opened the process, the Core's own fact at commit; the edges come only from the agreement's topology leaf, and unknown edges are shown as none |
| 33 | A private set carries its own blinding value | data/spec format | The commitment's `salt` looks like the same random value, a declared field looks like boilerplate, and a public clause carries none | The commitment's `salt` is emitted in `OrderCommitted` and blinds nothing; a declared field enters the hashed bytes with no hash, contract or proof change and is what a stranger's tool reads from the spec; public content is published, so a random value there hides nothing; a committed private set is a field tree whose leaves take blinding values derived from that one value (independent under a pseudorandom-function reading of keccak256), with the present names and every leaf's place committed, so one field is disclosed alone and binds its name to one value for any reader; the fill always draws, and an entry signed before the tree carries no format and is read as signed |
| 34 | The sign gate refuses an agreement whose design it could not read | sign gate/SDK/frontend | A failed or empty read is absence elsewhere, and an agreement naming no design signs without the check | A signature binds the provenance leaf; only the design shows its clauses, designer values and edge count, and reading "not read" as "nothing to check" lets a party escape them by naming a process design no registry anchors; the gate is the SDK's, never the Core's |
| 35 | `resolveProcess` pays an order before it marks it resolved | Core-critical | An external call precedes the status write, against checks-effects-interactions | `nonReentrant` refuses a callback into `commit` or `resolveProcess`; the coordinator only emits and accepts no late evidence the window did not already allow; a revert takes every callback's effect with it |
| 36 | A stage-0 attestation is not the signed content | evidence/reader | Stage 0 reads as the signing stage, so a reader takes any stage-0 attestation for the signed content | The stage is a `uint8` the attester picks and a `"0"` stage key validates stage-0 content over `stages["0"]`; only `contentRef` equal to the leaf's data hash makes a re-assertion, and the reader compares the two |
| 37 | The grain cap is as firm as the sibling's allowed values | spec format/data | One word in the sibling lifts a privacy cap | The validator knows four standards' grain and no closed list of the others; a designer makes the cap firm with an `enum` or `pattern` sibling; the filler of the field fills the sibling, and the counterparty reads both before it signs |
| 38 | This number names no decision | — | — | — |
| 39 | `AttestBuyer` signs `processId` beside `orderHash`; `AttestSeller` does not | batch-path/evidence | The seller's message looks one field short | `orderHash = keccak256(processId ‖ structHash)` binds the process on every path, and both ids derive from the one target commitment; the buyer's extra field adds nothing to what is bound, and changing a type changes every signature and the verification key |
| 40 | The reference frontend reads a clause spec only when its bytes hash to the CID in the registered URI | frontend/reader | The key already anchors everything a party signs, and the registry accepts any URI | The key leaves the `block` out, so without the CID the `block` read is the transport's choice; with it, the registrant's; a URI form the frontend cannot recompute is the unchecked transport, so it is refused |
| 41 | A designer is paid only while its process design's stake stands; the list of keys returns a stake in one call | registry/order fee | A design still in use whose designer goes unpaid looks like pay taken back; no wait beside the members' cooldown looks like a missing guard | The stake prices the registration and cannot be recovered while the registration is paid; the withdrawal de-surfaces the design, and the share goes to the DAO at the same fee. A key holds no identity and no name, only bytes (§ 7); a wait would hold a second stake on every new version. Accepted residual: a rival can register a key and withdraw it in one transaction for gas, burning it, once per key tried; nothing on the chain bounds it; the reference frontend pins and registers in one act, by its own choice |
| 42 | A pattern past a size is refused at parse, and long values are refused rather than run | spec format/clause validation | The SDK is linear in the value, so a limit looks like a skip; a matching value or list can be refused; the fuller count refuses patterns a narrower count would admit | Linear is not cheap: the cost per character is the automaton's size, which the fuller count measures; a skip leaves a signed term unchecked, a refusal keeps every admitted term checked; the budgets bound the checking tool's own work on any spec, and the published format states them so every tool gives one verdict |
| 43 | This number names no decision | — | — | — |
| 44 | A pattern-checked value is printable ASCII | spec format/clause validation | A designer writing in another script cannot pattern-check a value, which reads as a Latin bias | Regex libraries in different languages classify and count characters differently outside ASCII, and every tool that applies the published format must give one verdict; a pattern is for a code, free text is bounded by `maxLength` and takes any script |
| 45 | Sizes the formats fix | spec format/clause validation/batch path | An integer within ±(2^53 − 1), nesting to 16, 256 `enum` values, stages 0..255 and 16-bit stream counts are each a number a stranger's clause or wallet can reach; a wallet-code authorization past 65,535 bytes lands on the direct path only | Each makes every tool read a spec alike or bounds a reader's work: past 2^53 − 1 two languages read two numbers, deep nesting would overflow a stack, an `enum` and a stage are `uint8` words, a 16-bit count is read by one rule on both sides; the direct path passes no authorization bytes, since the wallet's code acts in its own call |
| 46 | This number names no decision | — | — | — |
| 47 | This number names no decision | — | — | — |
| 48 | This number names no decision | — | — | — |
| 49 | The Core keeps four storage words for each process and one for each order, none packed or folded | Core-critical | Packing, one hash of the orders, skipping the status write at resolve, or the event's copy moved to content storage each saves gas | Packing bounds the amounts and changes the `processes` getter a reader of a process's state decodes; one hash takes away the coordinator's one-read check; the status write refuses a list that repeats an order; a buyer that lost its commitments rebuilds them from the event, and the batch path emits the same |
| 50 | History is rebuilt from events; each party brings its own access, and the project hosts no indexer | evidence/reader | Ethereum's history expiry and free endpoints' limits leave old events hard to reach, so a hosted indexer looks needed | A hosted indexer is one more party a reader must trust and that can stop, and the project would run a service for others; each reader rebuilds from any endpoint that serves the logs, and the limit is stated in the entry |
| 51 | A broken proof verifier is replaced by a new deployment, never swapped in place | batch-path | The SP1 verifiers Ethereum runs check over BN254, now advised insecure, and the batch verifier binds one for good | A key that swaps the verifier is a key over every bond on the batch path; the remedy is a new deployment parties move to; the direct path uses no BN254 |
| 52 | A check no call can reach is kept: `DuplicateCommitment` | Core-critical | A check that cannot fire reads as dead code | It states a bound at the place it guards that holds only by a rule elsewhere; a status written twice would pay an order twice; one read, no outcome changes |
| 53 | No contract of the project sends a token's EIP-2612 permit with the commit | composability | One signature could replace the first approval, and a permit-and-commit contract beside the swap coordinator looks missing | Neither `permit` nor `commit` checks its sender, so any batching contract or the party's own wallet sends both in one transaction; a contract of the project would add audited surface for nothing; a stranger may build one, and the Core does not change |
| 54 | A sender's copy of an order it sent lives for the tab, never past it | frontend/data | The receiver's opened copy outlives the tab, and a row signed by both vanishes with it | The copy carries the agreement's private plaintext; no event forgets an order never committed; the row is a view, the counterparty holds the payload and the chain's row replaces it once committed |
| 55 | Each party names its own swap coordinator, and no term of the order names one | composability | The coordinator runs inside the commit, so it looks like a term both should agree on | It is never a party and delivers the tokens of the party's own bond, the party's own act; the party's witness binds its route and coordinator; a clause naming one is a term the Core never reads; two browsers that differ are refused by the page before any signature |
| 56 | Concept pages at the root, tools beneath, sections named for an act | frontend/site map | A hub per audience and a tool beside its concept page look simpler | URL depth tells explaining from acting; a tool that explains again keeps a second copy; one page per object serves every visitor, a wallet that both buys and sells included |
| 57 | The swap coordinator's constructor and the members registry take an address as given | composability/registry | A missing zero-address check and an unvalidated string are standard findings | A coordinator with a zero address reverts every call and holds nothing; a registry lists and never admits, and a profile address is changed at any time |
| 58 | A process with too many orders cannot be resolved, and no contract caps its orders | Core-critical | Bonds locked by a size look like a denial of service | Only the buyer adds orders, so only the buyer can pass the cap; the cap is the network's (EIP-7825's 2^24 per transaction) and changes by chain and fork, which the deployed Core cannot follow; the SDK publishes it (`maxOrdersResolvablePerProcess`), and another builder's client holds it itself |
| 59 | The swap coordinator's `enabled` flags are in no signature | composability | A sender can override a party's choice to pay its bond from a swap | The commitment signature already lets anyone commit with each bond pulled under the party's approval to the Core; no token is lost, and the unused permit names this one commitment, which commits once |
| 60 | The swap coordinator returns its whole balance of the input token | composability | A token sent by mistake goes to the next party that swaps from it | The coordinator holds no token between calls; it knows no sender of a stray token and has no admin, and sending the whole balance keeps it empty |
| 61 | Constructor values no contract checks: the registries' stakes and cooldown | registry | A cooldown that overflows locks every stake, and a zero stake prices nothing | Each value is fixed once and public; a wrong one breaks only its deployment; no bound tells a right value on every chain; this repository's deploy passes safe values and `scripts/check-deployment.mjs` reads them back |
| 62 | The order fee is the tool's, not the protocol's: a third of the order's gas, beside the commit in one Multicall3 transaction | order fee/frontend/SDK | A fee to a DAO and a founder looks like rent; no contract enforces it; recipients are read off the chain; sized by gas, not value; the batch path asks an allowance to a relay's operator | The Core names no recipient and treats every order alike, so neither Nash equilibrium moves; skipping it is allowed and it competes with other tools; the same gas pays the same fee, an unpayable share going to the DAO; transfers and commit land together or not at all; each recipient is read where it can be checked and shown before the wallet opens; on the batch path a party of the order pays the operator from an allowance in its own wallet, in the transaction that lands the batch |
| 63 | A route's deposits stand beside the Core, and one party's deposit pays another | composability | A contract holding the parties' tokens looks like a party in the middle and an exit | It signs for nobody, never resolves and holds no Core bond; it pays on whether an order was committed, never on how a process resolves, so the Core's two Nash equilibria are untouched; every step is a public rule anyone runs |
