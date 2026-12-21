---- MODULE ResolutionUniverses ----

(*
 * Formal model of Figaro's COMPOSED resolution system — the cross-contract
 * temporal properties no per-contract harness (Foundry / Halmos / Certora,
 * all single-contract) can express.
 *
 * THE OBJECT UNDER TEST — two contracts and one off-chain guest:
 *
 *   FigaroCore            (src/core/kernel/FigaroCore.sol)
 *       commit()          → locks buyer 2×payment, seller 2×runningTotal
 *       resolveProcess()  → buyer-triggered, ATOMIC over a process's orders,
 *                           flips orderStatus 1 → 2
 *
 *   FigaroBatchVerifier   (src/core/verifier/FigaroBatchVerifier.sol)
 *       settleBatch()     → verifies an SP1 proof, reconciles NET token
 *                           positions per (token, user), re-emits attestations,
 *                           advances stateRoot.
 *                           It writes NO FigaroCore state — a batch-resolved order
 *                           never acquires FigaroCore orderStatus, ever.
 *
 *   the guest mirror       (prover/lib/src/kernel.rs) — a byte-faithful mirror
 *                          of FigaroCore's state machine that lives entirely
 *                          off-chain, under the verifier's state root.
 *
 * THE CREASE. FigaroCore and FigaroBatchVerifier share no state and never call
 * each other (docs/SCALING_STRATEGY.md § "The two paths share no state").
 * Tokens move on the batch path as net positions, out of and into the same
 * wallets the direct path uses. This model is the instrument that sees both
 * universes at once and interleaves them arbitrarily.
 *
 * ── THE NAMED ASSUMPTION ─────────────────────────────────────────────────
 *
 * The point of the model is to isolate WHICH invariants the assumption
 * carries. It is a constant; flipping it to FALSE and re-running is the
 * experiment.
 *
 *   AssumeDomainSeparation
 *       "The same signed commitment can never acquire the same identity in
 *        both universes."
 *       STATUS: CONTRACT-ENFORCED, not a sequencer promise.
 *       FigaroBatchVerifier.settleBatch requires
 *         pv.verifyingContract == address(this)   (its `VerifyingContractMismatch` check)
 *       and the guest builds its EIP-712 domain separator from exactly that
 *       address (prover/lib/src/eip712.rs domain_separator(chain_id,
 *       verifying_contract) — same name "FigaroCore", same version "3", but a
 *       DIFFERENT verifyingContract from FigaroCore's own EIP712 domain, set in
 *       FigaroCore's constructor as EIP712("FigaroCore", "3")). A root order's processId IS the typed-data
 *       digest (FigaroCore.commit, kernel.rs derive_commitment_ids), so the
 *       two universes' processId spaces are disjoint by construction, and a
 *       sub-order is confined to the universe whose process exists (each side
 *       reverts UnknownProcess otherwise).
 *       WHAT IT CARRIES: NoDoublePayout and UniverseDisjointOrders.
 *
 * ── WHAT IS ABSTRACTED ───────────────────────────────────────────────────
 *
 *   SP1 proof validity      — assumed; the model asks what happens GIVEN a
 *                             valid proof, not whether one can be forged
 *   ECDSA / EIP-712 recovery — assumed correct; the DOMAIN's effect on
 *                             identity is modeled explicitly (see above)
 *   keccak collision-resistance — order/process identities are integers
 *   ERC-20 mechanics        — integer balances, exact transfers
 *   intra-settleBatch ordering — _executePositions makes every pull
 *                             before any push, so the net effect below is
 *                             the contract's: a push fails only when the
 *                             verifier's holding plus the batch's net is
 *                             short
 *   multi-currency          — single currency (FigaroCore forbids mixing)
 *   deadlines, gas, reentrancy — orthogonal
 *)

EXTENDS Integers, FiniteSets, TLC


\* ── Constants ────────────────────────────────────────────────
CONSTANTS
  Buyers,                    \* non-empty finite set of buyer addresses
  Sellers,                   \* non-empty finite set of seller addresses
  InitialBalance,            \* starting token balance per participant
  MaxPayment,                \* 1..MaxPayment are valid payments
  MaxProcesses,              \* upper bound on process identities
  MaxSubOrders,              \* upper bound on sub-orders per process
  AssumeDomainSeparation     \* see header


\* ── Derived ──────────────────────────────────────────────────
Participants  == Buyers \union Sellers
Payments      == 1 .. MaxPayment
Procs         == 1 .. MaxProcesses
OrdersPerProc == 1 + MaxSubOrders
Orders        == 1 .. ( MaxProcesses * OrdersPerProc )
TotalSupply   == Cardinality(Participants) * InitialBalance

ASSUME Buyers # {} /\ Sellers # {}
ASSUME InitialBalance > 0 /\ MaxPayment > 0
ASSUME MaxProcesses > 0 /\ MaxSubOrders >= 0
ASSUME AssumeDomainSeparation \in BOOLEAN

\* Order identities are laid out in per-process blocks. An order's identity is
\* a function of (process, position) plus its content — which is exactly what
\* keccak256(processId ++ structHash) is (the `orderHash` of FigaroCore.commit).
BlockOf(pid) == ( ( pid - 1 ) * OrdersPerProc + 1 ) .. ( pid * OrdersPerProc )
RootOrd(pid) == ( pid - 1 ) * OrdersPerProc + 1
MinOf(S) == CHOOSE x \in S: \A y \in S: x <= y

RECURSIVE SumFn(_,_)
SumFn(S, f) ==
  IF S = {}
  THEN 0
  ELSE LET x == CHOOSE y \in S: TRUE IN f[x] + SumFn(S \ { x }, f)


\* ── Sentinels ────────────────────────────────────────────────
NullProc == [ rootBuyer |-> "none", cumVal |-> 0, active |-> 0 ]
NullOrd  == [ pid |-> 0, buyer |-> "none", seller |-> "none", pay |-> 0, cum |-> 0 ]


\* ── Variables ────────────────────────────────────────────────
VARIABLES
  \* ── universe 1: FigaroCore (direct path) ──
  kStatus,      \* [Orders -> {"Unknown","Committed","Resolved"}] — orderStatus
  kProc,        \* [Procs -> ProcessState]
  kRec,         \* [Orders -> OrderRecord]  (calldata, kept for replay)
  coreBal,      \* tokens held by FigaroCore

  \* ── universe 2: the guest mirror under FigaroBatchVerifier's state root ──
  gStatus,      \* the guest's own order_status map — NOT FigaroCore state
  gProc,
  gRec,
  verifBal,     \* tokens held by FigaroBatchVerifier

  \* ── the batch being formed (net-position tracker) ──
  batchOpen,    \* TRUE once a guest op has been added and not yet resolved
  penNet,       \* [Participants -> Int] deposit - payout, the NET position

  \* ── shared token ledger ──
  wallets,      \* [Participants -> Nat]

  \* ── ghost (never read by any action; an invariant's witness only) ──
  kResolvedGhost   \* orders FigaroCore resolved, recorded at KResolve

vars ==
  << kStatus, kProc, kRec, coreBal,
     gStatus, gProc, gRec, verifBal,
     batchOpen, penNet, wallets, kResolvedGhost >>


\* ── Derived state ────────────────────────────────────────────
KActive(pid) == kProc[pid].rootBuyer # "none" /\ kProc[pid].active > 0
GActive(pid) == gProc[pid].rootBuyer # "none" /\ gProc[pid].active > 0

KOpenOrds(pid) == { o \in BlockOf(pid): kStatus[o] = "Committed" }
GOpenOrds(pid) == { o \in BlockOf(pid): gStatus[o] = "Committed" }

\* Total tokens an order releases at resolution: sellerPayout + buyerPayout
\* = (2·runningTotal + payment) + payment. Equal to what commit deposited
\* (2·payment + 2·runningTotal) — per-order conservation.
KRelease == [o \in Orders |-> 2 * kRec[o].cum + 2 * kRec[o].pay]
GRelease == [o \in Orders |-> 2 * gRec[o].cum + 2 * gRec[o].pay]

KernelOutstanding ==
  SumFn(Orders, [o \in Orders |-> IF kStatus[o] = "Committed" THEN KRelease[o] ELSE 0])
GuestOutstanding ==
  SumFn(Orders, [o \in Orders |-> IF gStatus[o] = "Committed" THEN GRelease[o] ELSE 0])


\* ── Identity coupling across the universes ───────────────────
\* Under AssumeDomainSeparation the two universes cannot share an order
\* identity at all (different EIP-712 domain ⇒ different processId ⇒ different
\* orderHash). With the assumption removed, an IDENTICAL commitment struct
\* yields the IDENTICAL identity in both — which is exactly the shape of a
\* double resolution. A DIFFERENT struct still yields a different identity, so
\* the coupling is admitted only when the records match.
KMayTake(o, rec) ==
  IF AssumeDomainSeparation
  THEN gStatus[o] = "Unknown"
  ELSE ( gStatus[o] # "Unknown" => gRec[o] = rec )

GMayTake(o, rec) ==
  IF AssumeDomainSeparation
  THEN kStatus[o] = "Unknown"
  ELSE ( kStatus[o] # "Unknown" => kRec[o] = rec )


\* ── Initial state ────────────────────────────────────────────
Init ==
  /\ kStatus = [o \in Orders |-> "Unknown"]
  /\ kProc = [p \in Procs |-> NullProc]
  /\ kRec = [o \in Orders |-> NullOrd]
  /\ coreBal = 0
  /\ gStatus = [o \in Orders |-> "Unknown"]
  /\ gProc = [p \in Procs |-> NullProc]
  /\ gRec = [o \in Orders |-> NullOrd]
  /\ verifBal = 0
  /\ batchOpen = FALSE
  /\ penNet = [p \in Participants |-> 0]
  /\ wallets = [p \in Participants |-> InitialBalance]
  /\ kResolvedGhost = {}


\* ══════════════════════════════════════════════════════════════
\* UNIVERSE 1 — FigaroCore, the direct path
\* ══════════════════════════════════════════════════════════════

\* FigaroCore.commit() with c.processId == bytes32(0): the process's first
\* order.
\* Bonds pull SYNCHRONOUSLY (_pullExact), so the balance guard is here.
KCommitRoot(pid, b, s, pay) ==
  LET o    == RootOrd(pid)
      rec  == [pid |-> pid, buyer |-> b, seller |-> s, pay |-> pay, cum |-> pay]
      bBond == pay * 2
      sBond == pay * 2
  IN /\ kProc[pid] = NullProc
     /\ kStatus[o] = "Unknown"
     /\ KMayTake(o, rec)
     /\ \A p \in Participants:
          wallets[p] >= ( IF p = b THEN bBond ELSE 0 ) + ( IF p = s THEN sBond ELSE 0 )
     /\ kProc' = [kProc EXCEPT ![pid] =
                    [rootBuyer |-> b, cumVal |-> pay, active |-> 1]]
     /\ kStatus' = [kStatus EXCEPT ![o] = "Committed"]
     /\ kRec' = [kRec EXCEPT ![o] = rec]
     /\ coreBal' = coreBal + bBond + sBond
     /\ wallets' = [p \in Participants |->
                      wallets[p] - ( IF p = b THEN bBond ELSE 0 )
                                 - ( IF p = s THEN sBond ELSE 0 )]
     /\ UNCHANGED << gStatus, gProc, gRec, verifBal,
                     batchOpen, penNet, kResolvedGhost >>

\* FigaroCore.commit() with c.processId != bytes32(0).
\* Seller bonds 2× the NEW cumulative value (cumulative bonding).
KCommitSub(pid, s, pay) ==
  LET free == { x \in BlockOf(pid): kStatus[x] = "Unknown" }
  IN /\ KActive(pid)
     /\ free # {}
     /\ LET o    == MinOf(free)
            b    == kProc[pid].rootBuyer
            cum  == kProc[pid].cumVal + pay
            rec  == [pid |-> pid, buyer |-> b, seller |-> s, pay |-> pay, cum |-> cum]
            bBond == pay * 2
            sBond == cum * 2
        IN /\ KMayTake(o, rec)
           /\ \A p \in Participants:
                wallets[p] >= ( IF p = b THEN bBond ELSE 0 ) + ( IF p = s THEN sBond ELSE 0 )
           /\ kProc' = [kProc EXCEPT ![pid] =
                          [@ EXCEPT !.cumVal = cum, !.active = @ + 1]]
           /\ kStatus' = [kStatus EXCEPT ![o] = "Committed"]
           /\ kRec' = [kRec EXCEPT ![o] = rec]
           /\ coreBal' = coreBal + bBond + sBond
           /\ wallets' = [p \in Participants |->
                            wallets[p] - ( IF p = b THEN bBond ELSE 0 )
                                       - ( IF p = s THEN sBond ELSE 0 )]
     /\ UNCHANGED << gStatus, gProc, gRec, verifBal,
                     batchOpen, penNet, kResolvedGhost >>

\* FigaroCore.resolveProcess() — buyer dominance, ATOMIC over every active
\* order of the process. Flips FigaroCore orderStatus 1 → 2. Touches NOTHING in
\* the batch universe; kResolvedGhost witnesses that.
KResolve(pid) ==
  LET ro == KOpenOrds(pid)
      out == SumFn(ro, KRelease)
  IN /\ KActive(pid)
     /\ coreBal' = coreBal - out
     /\ wallets' = [p \in Participants |->
                      wallets[p] +
                      SumFn(ro, [o \in Orders |->
                          ( IF kRec[o].seller = p THEN 2 * kRec[o].cum + kRec[o].pay ELSE 0 )
                        + ( IF kRec[o].buyer  = p THEN kRec[o].pay ELSE 0 )])]
     /\ kStatus' = [o \in Orders |-> IF o \in ro THEN "Resolved" ELSE kStatus[o]]
     /\ kProc' = [kProc EXCEPT ![pid] = [@ EXCEPT !.active = 0]]
     /\ kResolvedGhost' = kResolvedGhost \union ro
     /\ UNCHANGED << kRec, gStatus, gProc, gRec, verifBal,
                     batchOpen, penNet >>


\* ══════════════════════════════════════════════════════════════
\* UNIVERSE 2 — the guest mirror + FigaroBatchVerifier
\* ══════════════════════════════════════════════════════════════
\* Guest ops move NO tokens. They accumulate into the net-position tracker
\* (prover/lib/src/kernel.rs TokenTracker); settleBatch reconciles the net.

GCommitRoot(pid, b, s, pay) ==
  LET o    == RootOrd(pid)
      rec  == [pid |-> pid, buyer |-> b, seller |-> s, pay |-> pay, cum |-> pay]
      bBond == pay * 2
      sBond == pay * 2
  IN /\ gProc[pid] = NullProc
     /\ gStatus[o] = "Unknown"
     /\ GMayTake(o, rec)
     /\ gProc' = [gProc EXCEPT ![pid] =
                    [rootBuyer |-> b, cumVal |-> pay, active |-> 1]]
     /\ gStatus' = [gStatus EXCEPT ![o] = "Committed"]
     /\ gRec' = [gRec EXCEPT ![o] = rec]
     /\ penNet' = [p \in Participants |->
                     penNet[p] + ( IF p = b THEN bBond ELSE 0 )
                               + ( IF p = s THEN sBond ELSE 0 )]
     /\ batchOpen' = TRUE
     /\ UNCHANGED << kStatus, kProc, kRec, coreBal, verifBal,
                     wallets, kResolvedGhost >>

GCommitSub(pid, s, pay) ==
  LET free == { x \in BlockOf(pid): gStatus[x] = "Unknown" }
  IN /\ GActive(pid)
     /\ free # {}
     /\ LET o    == MinOf(free)
            b    == gProc[pid].rootBuyer
            cum  == gProc[pid].cumVal + pay
            rec  == [pid |-> pid, buyer |-> b, seller |-> s, pay |-> pay, cum |-> cum]
            bBond == pay * 2
            sBond == cum * 2
        IN /\ GMayTake(o, rec)
           /\ gProc' = [gProc EXCEPT ![pid] =
                          [@ EXCEPT !.cumVal = cum, !.active = @ + 1]]
           /\ gStatus' = [gStatus EXCEPT ![o] = "Committed"]
           /\ gRec' = [gRec EXCEPT ![o] = rec]
           /\ penNet' = [p \in Participants |->
                           penNet[p] + ( IF p = b THEN bBond ELSE 0 )
                                     + ( IF p = s THEN sBond ELSE 0 )]
     /\ batchOpen' = TRUE
     /\ UNCHANGED << kStatus, kProc, kRec, coreBal, verifBal,
                     wallets, kResolvedGhost >>

GResolve(pid) ==
  LET ro == GOpenOrds(pid)
  IN /\ GActive(pid)
     /\ gStatus' = [o \in Orders |-> IF o \in ro THEN "Resolved" ELSE gStatus[o]]
     /\ gProc' = [gProc EXCEPT ![pid] = [@ EXCEPT !.active = 0]]
     /\ penNet' = [p \in Participants |->
                     penNet[p] -
                     SumFn(ro, [o \in Orders |->
                         ( IF gRec[o].seller = p THEN 2 * gRec[o].cum + gRec[o].pay ELSE 0 )
                       + ( IF gRec[o].buyer  = p THEN gRec[o].pay ELSE 0 )])]
     /\ batchOpen' = TRUE
     /\ UNCHANGED << kStatus, kProc, kRec, coreBal, gRec, verifBal,
                     wallets, kResolvedGhost >>

\* FigaroBatchVerifier.settleBatch(). Steps modeled, in the contract's order:
\*   5. _executePositions  — net pull/push per (token, user)
\*   7. advance state
SettleBatch ==
  LET netSum  == SumFn(Participants, penNet)
  IN /\ batchOpen
     \* _pullExact: every net debtor must be able to pay (audit L-6 — a
     \* shortfall reverts the WHOLE batch; nothing is lost, the batch is
     \* re-assembled off chain).
     /\ \A p \in Participants: wallets[p] - penNet[p] >= 0
     /\ verifBal + netSum >= 0
     /\ wallets' = [p \in Participants |-> wallets[p] - penNet[p]]
     /\ verifBal' = verifBal + netSum
     /\ batchOpen' = FALSE
     /\ penNet' = [p \in Participants |-> 0]
     /\ UNCHANGED << kStatus, kProc, kRec, coreBal,
                     gStatus, gProc, gRec, kResolvedGhost >>


\* ── Next-state relation ──────────────────────────────────────
Next ==
  \/ \E pid \in Procs, b \in Buyers, s \in Sellers, pay \in Payments:
       KCommitRoot(pid, b, s, pay)
  \/ \E pid \in Procs, s \in Sellers, pay \in Payments: KCommitSub(pid, s, pay)
  \/ \E pid \in Procs: KResolve(pid)
  \/ \E pid \in Procs, b \in Buyers, s \in Sellers, pay \in Payments:
       GCommitRoot(pid, b, s, pay)
  \/ \E pid \in Procs, s \in Sellers, pay \in Payments: GCommitSub(pid, s, pay)
  \/ \E pid \in Procs: GResolve(pid)
  \/ SettleBatch

Spec == Init /\ [][Next]_vars


\* ══════════════════════════════════════════════════════════════
\* SAFETY INVARIANTS
\* ══════════════════════════════════════════════════════════════

TypeOK ==
  /\ \A o \in Orders: kStatus[o] \in { "Unknown", "Committed", "Resolved" }
  /\ \A o \in Orders: gStatus[o] \in { "Unknown", "Committed", "Resolved" }
  /\ coreBal \in Nat
  /\ verifBal \in Nat
  /\ \A p \in Participants: wallets[p] \in Nat


\* ── 1. No value is paid out twice across the two universes ───
\* CARRIED BY: AssumeDomainSeparation.
\* The economic form: an order identity is resolved by at most one universe, so
\* the buyer's payment leg is released exactly once. It also says that whatever
\* is gated on FigaroCore's orderStatus cannot see batched trade, at any time.
NoDoublePayout ==
  \A o \in Orders: ~( kStatus[o] = "Resolved" /\ gStatus[o] = "Resolved" )

\* The stronger structural form — the identity is never even BONDED twice.
UniverseDisjointOrders ==
  \A o \in Orders: ~( kStatus[o] # "Unknown" /\ gStatus[o] # "Unknown" )


\* ── 2. Token conservation across the composed system ─────────
\* Wallets + FigaroCore + FigaroBatchVerifier = initial supply, under every
\* interleaving. Neither contract can create or destroy tokens, and neither
\* can reach into the other's pool.
TokenConservation ==
  SumFn(Participants, wallets) + coreBal + verifBal = TotalSupply

\* TYPE COROLLARIES, not counted as invariants: each follows from TypeOK's
\* `\in Nat` alone.
CoreSolvency     == coreBal >= 0
VerifierSolvency == verifBal >= 0
WalletNonNegative == \A p \in Participants: wallets[p] >= 0

\* Each pool holds EXACTLY its own universe's open obligations — the sharper
\* statement of "the pools are disjoint". For the verifier this can only be
\* asserted between batches; while a batch is formed the deposits have not landed yet.
CoreExactEscrow == coreBal = KernelOutstanding
VerifierExactEscrow == ~batchOpen => verifBal = GuestOutstanding

\* Both pools can always pay out everything they owe (the composed form of
\* FigaroCore.tla's ResolutionAlwaysPossible).
ResolutionAlwaysPossible ==
  /\ \A pid \in Procs: KActive(pid) => coreBal >= SumFn(KOpenOrds(pid), KRelease)
  /\ ~batchOpen => ( \A pid \in Procs:
                       GActive(pid) => verifBal >= SumFn(GOpenOrds(pid), GRelease) )


\* ── 3. FigaroCore blindness is faithful ──────────────────────────
\* Batch resolution changes NO FigaroCore orderStatus. kResolvedGhost is written
\* only by KResolve, so equality with FigaroCore's own RESOLVED set is exactly
\* the claim "nothing but resolveProcess ever flipped a FigaroCore status".
KernelBlindToBatch ==
  kResolvedGhost = { o \in Orders: kStatus[o] = "Resolved" }

====
