# Theory — the two Nash equilibria, bound to the Core

The theorems and their proofs are the asymmetric-bonding paper's
(`frontend/app/(marketing)/papers/asymmetric-bonding/page.tsx`, served at
`/papers/asymmetric-bonding`, "Two Composing Mechanisms for N-Party Coordination
Among Strangers"); they are stated once, there, with the failed outcomes,
robustness, the escape-hatch result (Theorem 2, Corollary 1), the N-party
extension (Lemma 1, Theorem 3), what the process's linearity fixes
(Proposition 1), the co-seller game (Theorem 4, Proposition 3), and what the
doubling achieves (the remark "The second half of the bond is the retained
value"). Remedies before resolution and the forums are the external-events
paper's (`/papers/external-events`). This file names the two mechanisms in
plain words, then carries only what binds the theorems to the code: which transfers `FigaroCore` makes, which figures the
comparisons are made over, and which of `FigaroCore`'s rules each step of the
argument rests on. The figures live once, in `sdk/src/equilibrium.json`.
`scripts/lint-equilibrium-owner.sh` fails a commit on which the Lean payoff
definitions (`formal/lean/FigaroEquilibrium.lean`), this file's outcome table
and payout line, or the paper disagree with that module.

## The two mechanisms and their Nash equilibria

Figaro is a coordination protocol built from two mechanism designs. Each has its own Nash
equilibrium: a set of plans in which every party's plan is its best reply to the others'.

| | Asymmetric bonding | Buyer dominance with atomic resolution |
|---|---|---|
| **The call** | `commit` | `resolveProcess` |
| **Between whom** | the buyer and the seller of each order | the sellers of one process, among themselves |
| **The rule** | the buyer locks `2P`, the seller `2G` | only the buyer resolves, and every order resolves together or none does |
| **The Nash equilibrium** | the seller performs, and the buyer resolves once it has and not before | every seller performs, each because the others do |
| **Why it holds** | a party that breaks its word is worse off, even credited with all it keeps | each seller's payment and bond wait on every other seller's performance |

The first makes one party's promise good to another. The second makes a group out of sellers
who signed nothing with each other. None is paid, and no bond is refunded, until all have
performed and the buyer resolves, so a seller that holds out answers to its co-sellers, and so does a buyer
that does not resolve. Joint-liability lending groups such as Grameen Bank's get the same
pressure from neighbors who know each other; here it holds between strangers, for one
process. The parties are wallets: a person's, or an agent's operating one for a person, a
machine or software. The reason to cooperate is the same for each, and each acts on it in its own way.

Neither mechanism stands without the other. Bonding alone secures each order and gives the
sellers no reason to care about one another. Resolution alone closes orders that nothing secures.

Each game can also fail. In the first, a buyer resolves whatever the seller does, and the
seller does nothing. In the second, one seller holds out, and the others then do better to
hold out too. These are failed outcomes. Neither is the second Nash equilibrium.

## The boundary

`FigaroCore` exposes two operations, `commit` and `resolveProcess`, and no
third. It holds the bonds, a status for each order (`orderStatus`), and the
state of each process (`processes`: its root buyer, its token, the accumulator
and its count of active orders). It does not hold the goods: value,
performance, and the parties' knowledge of both pass off-chain, and no
`FigaroCore` operation can observe or undo them. Every payoff therefore has
two parts: **what `FigaroCore` moves** (the bond locked at `commit`, the
payout made at `resolveProcess`) and **what the party retains off-chain**,
credited at the value the parties themselves signed — `P` for the exchange at
an order, at most `G` for everything accumulated through it. The second part
is a credit and never a debit: a party is counted for what is in its hands and
never charged for what is not.

Resolving *is* the buyer's acceptance of the performance, the law's word for taking what was delivered and never its word for assenting to an offer (that one's counterpart is the seller's counter-signature, `docs/LEXICON.md`) — `FigaroCore` holds no test of
performance and admits no report of delivery. Resolution is the only terminal
move; withholding is not terminal, and no clock runs from the bonded state, so
every comparison is between *doing* and *never doing*.

## The outcome table

Outcomes `(u_b, u_s)`, the position in `FigaroCore` plus the assented value of
what each party holds, from the state in which both bonds are locked:

|                        | resolution occurs | no resolution |
|------------------------|-------------------|---------------|
| **performance occurs** | `(0, +P)`         | `(−P, −2G)`   |
| **no performance**     | `(−P, ≤ P + G)`   | `(−2P, ≤ −G)` |

A table of outcomes, not a strategic form: the rows say whether the seller
ever performs, the columns whether the buyer ever resolves, and every plan
either party may adopt ends in one of the four. The seller's entries are
bounds because what it can retain is at most the accumulated value through its
order and is often less. The right-hand column holds no resolutions: those are
open positions `FigaroCore` has no operation to convert into anything.

## What `FigaroCore` supplies to each step

The paper's Theorem 1 has three comparisons and one structure. **(a)** After
performance the buyer strictly prefers resolving, `0`, to never resolving,
`−P`, with no assumption about the seller. **(b)** Given (a) and the buyer's
plan — resolve once performance has occurred and not before — the seller
strictly prefers performing, `+P`, to never performing, at most `−G`; the gap
is `Δ = P + G ≥ 2P`. **(c)** Given (b), before performance the buyer keeps the
process open rather than resolving at once, which is terminal at `−P`. (b) and
(c) are best-response checks against one profile, verified jointly — a fixed
point, which is what an equilibrium is; (a) is the one unconditional anchor.
The result is not a dominance result and is conditional on the other side's
plan throughout.

What `FigaroCore` supplies to each step:

- **(a)** rests on `resolveProcess` refunding the buyer's bond less exactly the
  payment (`buyerPayout = c.payment` below) and on there being no operation that
  consumes a bond — an unresolved position is held, never taken.
- **(b)** rests on the seller's bond being pulled at `2G`, exactly
  (`_pullExact`), against a retention `FigaroCore` can neither see nor recover,
  and on resolution paying the seller `2G + P` and nothing else.
- **(c)** rests on resolution being terminal and atomic: a resolved process
  cannot be extended (`ProcessAlreadyResolved`), no partial resolution exists,
  and `resolveProcess` takes the complete active-order list or reverts
  (`IncompleteOrderList`). An order committed between the buyer building its
  calldata and the transaction landing makes the buyer rebuild and resend — a
  retry, forced only by a party the buyer has already signed for.
- The **standoff** rests on the absence of a clock: no timeout, no
  cancellation, no third call, so a failed profile is never banked. The residue
  — a party that neither performs, nor remedies, nor answers a ruling — stands:
  bonds locked, the seller at best at `−G`, the data marking an undertaking
  never closed.
- The **remedy before resolution** rests on the same two primitives: a failing
  seller sends the buyer the payment it stands to receive and makes good what it
  holds; at resolution it is refunded its bond and paid the payment it has
  already paid away, ending at zero — better than `−G` by the whole value
  through its order. A compensating transfer on other terms is itself a
  commitment, bonded under the same schedule. A forum rules while the process
  stands open and never calls `resolveProcess`.

## The accumulator

In a process of several orders each seller's bond is keyed to the value the
process has accumulated through its own order, **its own payment included**:
`Gᵢ = ∑_{j≤i} Pⱼ`, so the seller at order `i` bonds `2Gᵢ`. The figure is not a
report. `commit` admits exactly one value — the payment itself at the root, the
live accumulator plus the new payment for any extension — and refuses every
other declaration (`RunningTotalMismatch`), so the bond base at position `i`
is `Gᵢ` by arithmetic before anything is locked, and a seller has no interest
in declaring more, since the declaration is what it must lock. Splitting an
order into smaller ones changes nothing: the later part is bonded against the
same accumulated total. The gap a seller weighs against holding out, `Δᵢ = Pᵢ +
Gᵢ ≥ 2Pᵢ`, grows with every payment accumulated ahead of it; the ratio
`2Gᵢ/Pᵢ` need not rise. The Lean file instantiates the two-party inequalities
at every position of a chain over this accumulator. Atomic resolution
(`IncompleteOrderList`) is what makes a co-seller's interest in another's cure
readable from the accumulator alone, `Pᵢ + 2Gᵢ` once it has performed; the
protocol keeps no score, no reviews and no blacklist.

## What resolution moves

At resolution every order pays out directly:

```solidity
sellerPayout = c.runningTotal * 2 + c.payment;  // bond refunded + payment
buyerPayout  = c.payment;                                  // bond refunded, less the payment
```

Net token effects per order (`G` = cumulative value, `P` = payment):
- Seller: `−2G + (2G + P) = +P` — paid the payment, refunded the bond
- Buyer: `−2P + P = −P` — pays the payment, refunded the rest of the bond
- `FigaroCore`: every bonded token goes straight back out (a rebasing token aside: NatSpec of `_pullExact`)

The buyer's full resolved position adds the delivery it now holds, worth `P`
at the value the parties signed: `−2P + P + P = 0`, the mark of an exchange
completed. Conservation:

```
sellerPayout + buyerPayout = (2G + P) + P = 2G + 2P = sellerBond + buyerBond
```

Every token that entered as a bond leaves to one of the two parties; there is
no third recipient and `FigaroCore` never holds a withdrawable balance. Nothing
in `FigaroCore` consumes a bond: a bond is a position held for the life of one
process and refunded at its resolution, so what a wallet needs is set by how
many processes it holds open at once, not by how many it resolves. Within one
process there is no recycling — a buyer running an N-order process stands in
`2×∑Pᵢ` for the whole of that process's life — and across processes, serially,
the same balance bonds the next.

## No exit path

`FigaroCore` carries no exit path: resolution pays one fixed amount per order,
and any operation that refunds part of a bond on terms other than resolution
(a `mutualExit` with a split ratio, a timeout, a cancellation) is permanently
excluded. Why a third entry point weakens both equilibria is the paper's
Theorem 2 and Corollary 1. The absence is the Core's invariant K-4, and
`docs/VERIFICATION_MAP.md` § 3 names the formal checks that prove it (no test
can show an absence). The unwind the parties want is already expressible
with the primitives: the remedy transfer above, or a compensating commitment
under the same schedule, agreed before the buyer resolves; both carry the same
two signatures as the original commitment, so knowing the path exists changes
nothing.

## Topology is not in the Core

`FigaroCore` sees a flat process: a `processId`, a monotonic `runningTotal`,
and an `activeOrderCount`. It stores no parent or child; there is no on-chain
graph of orders. The topology of a process — who comes before whom, fan-out,
fan-in — lives in the signed agreement (its topology leaf, `follows`) and is
read from there by indexers and interfaces. No code links one process to
another, so the network's gas ceiling bounds each process on its own; the
Core does not refuse a commit past it, and clients check it (the GAS CEILING
note on `resolveProcess`). Leaving topology off chain is safe because a wrong
cumulative value never commits: the topology is descriptive, and the bonds are
sized by the on-chain accumulator alone.
