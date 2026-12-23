# Formal Verification — TLA+ models

Five TLC-checked models, nine configurations, all run by `../scripts/test-tla.sh`, one pass per
configuration in the order of the table below, with its measured run time; what each model holds, its
mutation checks and its witnesses in `docs/VERIFICATION_MAP.md` § "7) TLA+ formal models — current
posture"; the last recorded state counts in its § "14) Component status matrix".

The counts leave out the corollaries a configuration also evaluates: an invariant that follows
from the model's type invariant alone, or from two invariants that are counted, proves nothing
more and is marked so in the model and its `.cfg`. An invariant that follows from an action's
guards is counted: it catches the guard dropped.

| Pass | Model | Scope | Invariants | Run time |
|---|---|---|---|---|
| 1 | `FigaroCore.tla` + `MC.tla`/`MC.cfg` | `FigaroCore`'s economic mechanism (detailed below) | 7, and 2 type corollaries | 7–19 min |
| 2 | `WitnessSwapAndCommitCoordinator.tla` + `.cfg` | The swap-funded commit, step by step through the EVM | 10 | 3–4 min |
| 3 | `ResolutionUniverses.tla` + `.cfg` | Both paths together, interleaved | 8, and 3 type corollaries | under 1 min |
| 4 | `RelayState.tla` + `.cfg` | Off chain: whether the state behind the verifier's root survives the relay | 8 + 2 action properties | under 4 min |
| 5 | `RelayState.tla` + `RelayStateDeferral.cfg` (`DeferSpec`) | Off chain: how the relay defers an operation dropped at batch formation | 10 | about 21 min |
| 6 | `RelayState.tla` + `RelayStateResolve.cfg` (`ResolveSpec`) | Off chain: the buyer's resolve authorization on the batch path, both forms | 3 | under 1 min |
| 7 | `RelayState.tla` + `RelayStateAttest.cfg` (`AttestSpec`) | Off chain: a party's attestation on the batch path, both forms | 2 | not measured |
| 8 | `RelayState.tla` + `RelayStateIsolate.cfg` (`IsolateSpec`) | Off chain: splitting a batch the chain refuses when nobody is named; `RelayStateIsolateCap.cfg` is its reachability witness | 3 | seconds |
| 9 | `RouteDeposits.tla` + `RouteDepositsMC.tla`/`RouteDeposits.cfg` | One process of a route: the signing, the commit and the claims of `RouteDeposits` | 10 | seconds |

The remainder of this file documents the `FigaroCore` model in depth.
Exhaustively verifies the economic mechanism (bond math, token conservation,
resolution correctness) across all reachable states.

## What Is Verified

| Invariant | Property |
|---|---|
| **TokenConservation** | Sum of all wallets + contract balance = initial supply. No tokens created or destroyed. |
| **CumulativeIntegrity** | Process runningTotal = sum of all order payments in the process. |
| **ActiveCountCorrect** | Process activeCount = number of committed (not yet resolved) orders. |
| **ResolutionAlwaysPossible** | Contract always holds sufficient tokens to resolve any active process. |
| **DeterrentEscrowMagnitudes** | Everything the contract holds is the two bonds of the committed orders, at 2× on both sides — the deterrent magnitude both Nash equilibria rest on, not merely "enough to pay out". |
| **SettledNetPositions** | Every wallet = its starting balance − what it currently has locked + what it has resolved. Resolution moved exactly `payment` buyer → seller and refunded both bonds whole. |
| **TypeOK** | All variables stay within their expected domains. |

`ContractSolvency` (the contract's balance is never negative) and `WalletNonNegative` (no wallet's
balance is negative) are also in `MC.cfg`. They follow from `TypeOK`, which types both balances as
natural numbers, so they are type corollaries and are not counted.

The model never explores one wallet as both buyer and seller: `Buyers` and `Sellers` are disjoint
sets of model values, while the contract allows it (`docs/DESIGN_DECISIONS.md`). Nor does it model
who calls `resolveProcess`.

## What Is Abstracted

These concerns are orthogonal to the economic mechanism and are omitted:

- **EIP-712 signatures** — assumed correct; the model tests what happens
  given valid commitments, not whether signatures are forgeable
- **ERC-20 token mechanics** — modeled as integer balances with direct transfer
- **Fee-on-transfer tokens** — `_pullExact` revert is abstracted (balances are exact)
- **Reentrancy** — protected by `ReentrancyGuard` in the contract
- **Block timestamps / deadlines** — timing concern, not economic
- **Multi-currency** — single currency model (mechanism is identical per currency)
- **Gas limits** — operational concern

## Model Checking Results

**Configuration:** 2 buyers, 2 sellers, InitialBalance=30, MaxPayment=3,
2 processes, 2 sub-orders per process.

```
States generated:  8,380,329
Distinct states:   6,087,113
Invariants:        9/9 verified ✓ (7 invariants and the 2 type corollaries)
Time:              7–19 minutes (hardware-dependent)
TLC exit code:     0 (no errors)
```

## The best-response inequalities (Lean)

`lean/FigaroEquilibrium.lean` closes the one step no model checker expresses, a party choosing:
the two-party comparisons behind the two Nash equilibria (`docs/THEORY.md`) as best-response inequalities over the payoff
table the TLA⁺ invariants pin (`DeterrentEscrowMagnitudes`, `SettledNetPositions`). Four theorems
are each over one order at a position of a chain: `buyer_resolves` (after performance, resolving
strictly beats withholding, assuming nothing of the seller), `seller_performs` (given the buyer's
plan, performing strictly beats holding out at every feasible retention), `deterrent_gap` (the
margin by which performing beats holding out at maximal retention is `Pᵢ + Gᵢ`, at least `2Pᵢ`),
and `holdout_when_dead` (where the process will not close, holding out beats performing, so the
conclusion stays conditional). Two more carry the first two along a chain of any length, with the
running total derived rather than assumed: `no_seller_deviation` and `no_buyer_deviation`, joined in
`cooperation_is_equilibrium`. The hypotheses are two, carried by every order as fields of the
`Order` structure (a `Chain` carries the payment floor for each of its orders), and they are the mechanism's own facts: `payment_floor`,
`1 ≤ payment` (`FigaroCore.commit` reverts `ZeroPayment` on a payment of zero), and `cumulative_inclusive`,
`payment ≤ cumulative` (the accumulator includes the order's own payment). Subgame perfection, the
failed outcomes and how co-sellers settle on performing are argued in `/papers/asymmetric-bonding` and
are not claimed by the file. `lake build` in `formal/lean/` checks it with core Lean 4 and `omega`,
no network beyond the pinned toolchain.

## A route's deposits (Lean)

`lean/FigaroRoute.lean` checks what `RouteDeposits` relies on (`docs/DESIGN_DECISIONS.md` § 63), over
models of its rules. Places: `never_overfull` (no leg is sold beyond its trucks), `order_is_kept`
(later pledges change no earlier pledge's answer), `still_works` (an outcome that works still works
after more pledges, with the same takers). The last load: `taker_exists`, `taker_accepts`,
`still_taken`, and `truth_is_best` (stating the true least load is a haulier's best answer, for a
given number of trucks). Deposits: `deposit_fits_in_the_bond`, `deposit_covers`. False freight: `false_freight_capped` and
`false_freight_on_another_truck_never_pays` (what a haulier gains by ordering from itself is bounded,
for a given number of trucks). Making the orders: `calls_when_nobody_else` and `waits_when_another_calls`
(calling `place` is each party's best answer when nobody else has). Committing a ready process:
`commits_when_nobody_else`, `waits_when_another_commits` and `commits_with_the_fee_a_third_of_the_gas`
(calling `commitProcess` is each ready party's best answer when nobody else has, with the gas and the order
fee as the call's cost). Signing:
`haulier_signs` and `shipper_signs` (each side signs whatever the others do), joined in
`all_sign_is_the_only_nash`, the Nash equilibrium of the signing step, for any number of hauliers;
`made_whole` (a ready haulier never loses by another's absence); `breaking_costs` (one owner of
several parties pays every other haulier's payment to break a process); `no_deposit_no_trust`
(without deposits, nobody signing is a Nash equilibrium too). These are models, not the Solidity:
the Foundry tests in `test/composability/route/` hold the contract to the same rules, and
`RouteDeposits.tla` (pass 9 above) checks the signing, the commit and the claims call by call. The Core's two
Nash equilibria are not this file's subject. The same `lake build` checks it, with core Lean 4 and
`omega`.

## The data lemmas (Lean)

The same `lake build` checks two lemmas about the data, each a model of the code it names with
keccak a parameter, and nothing assumed of keccak: `lean/FigaroMerkle.lean` (`merkle_binding`,
`clause_binding`, the agreement and process design trees) and `lean/FigaroStateTree.lean`
(`state_tree_update`, the batch path's state tree). Each concludes its property OR a collision
between two different inputs from a finite list its statement names, the inputs that the build and
the check hash (`lean/FigaroKeccak.lean`, `CollisionIn`); the state tree's also allows one of those
inputs to hash to the zero word. The list holds digests keccak itself computed, so it depends on
the function; still neither disjunct is true of every function: walk the bounded computation
bottom-up and give each new input a fresh word, distinct from all words given before and from
zero, which 2^256 words allow for any finite list. A counterexample about keccak256 therefore hands
over a keccak256 collision among inputs the computation actually hashed. No lemma assumes that keccak
is injective on all byte strings: no function into 32-byte words is, so a lemma resting on that
would be vacuous.

## Files

| File | Purpose |
|---|---|
| `FigaroCore.tla` | Main specification — actions, state machine, safety invariants |
| `MC.tla` | Model-checking configuration (constants, model values) |
| `MC.cfg` | TLC configuration (specification, constant bindings, invariant list) |
| `lean/FigaroEquilibrium.lean` | The best-response inequalities, machine-checked (above) |
| `lean/FigaroRoute.lean` | A route's places, last load, deposits and signing step, for `RouteDeposits` (above) |
| `lean/FigaroKeccak.lean` | The 32-byte word, and `CollisionIn`, the form the data lemmas conclude about keccak (above) |
| `lean/FigaroMerkle.lean` | Merkle binding for the agreement and process design trees (above) |
| `lean/FigaroStateTree.lean` | The state tree's update, for the batch path (above) |

## How to Run

### VS Code (TLA+ extension)

1. Open `MC.tla`
2. Run: **TLA+: Check model with TLC**
3. Add `-deadlock` to TLC options (bounded model has terminal states)

### Command Line

```bash
# Requires tla2tools.jar on the classpath
java -jar tla2tools.jar -deadlock formal/MC.tla
```

### Quick Smoke Test

Edit `MC.tla` to reduce constants for faster checking:

```tla
MCInitialBalance == 10
MCMaxPayment     == 2
MCMaxProcesses   == 1
MCMaxSubOrders   == 1
```

This reduces the state space to ~1,000 states and completes in seconds.

## Model Design

The TLA+ spec mirrors the two external functions of `FigaroCore.sol`:

| Contract Function | TLA+ Action | What It Models |
|---|---|---|
| `commit()` (root) | `CommitRoot(buyer, seller, payment)` | New process creation, bonds locked |
| `commit()` (sub) | `CommitSub(pid, seller, payment)` | Process extension, cumulative bonding |
| `resolveProcess()` | `ResolveProcess(pid)` | Atomic resolution, payout distribution |

A resolved process is terminal in the model AND in the contract: `commit()`
reverts `ProcessAlreadyResolved` on a sub-order naming a resolved process
(`src/core/kernel/FigaroCore.sol` — the `activeOrderCount == 0` gate), so the model's
single-resolution-per-process shape is a faithful mirror, not an abstraction.

### Bond Math

```
Root order:   buyerBond = payment × 2,  sellerBond = payment × 2
Sub-order:    buyerBond = payment × 2,  sellerBond = runningTotal × 2

Resolution:   sellerPayout = runningTotal × 2 + payment  (bond return + payment)
              buyerPayout  = payment                         (half bond return)
```

Per-order token conservation: `deposited = buyerBond + sellerBond = paid out`.
This holds for every order, which implies per-process and global conservation.

### Cumulative Bonding

Sub-order sellers bond against the *total* cumulative value, not just their
payment. This means later sellers in a process chain have more skin in the
game — they incentivize the entire upstream chain to cooperate, not just
their immediate counterparty.
