---- MODULE ResolutionUniverses ----

(*
 * Formal model of Figaro's COMPOSED resolution system — the cross-contract
 * temporal properties no per-contract harness (Foundry / Halmos / Certora,
 * all single-contract) can express.
 *
 * THE OBJECT UNDER TEST — three contracts and one off-chain guest:
 *
 *   FigaroCore            (src/core/kernel/FigaroCore.sol)
 *       commit()          → locks buyer 2×payment, seller 2×runningTotal
 *       resolveProcess()  → buyer-triggered, ATOMIC over a process's orders,
 *                           flips orderStatus 1 → 2
 *
 *   FigaroBatchVerifier   (src/core/verifier/FigaroBatchVerifier.sol)
 *       settleBatch()     → verifies an SP1 proof, reconciles NET token
 *                           positions per (token, user), re-emits attestations,
 *                           advances stateRoot, and hands the batch's uses to
 *                           the counter.
 *                           It writes NO FigaroCore state — a batch-resolved order
 *                           never acquires FigaroCore orderStatus, ever.
 *
 *   UsageCounter          (src/rewards/UsageCounter.sol)
 *       recordUse()          → direct path; requires core.orderStatus == 2
 *       applyBatchAccrual()  → batch path; proof-gated writer of USES, each
 *                              put through the same `_attribute`, the same
 *                              gates (`_refusal`) and the same `_count`, into
 *                              the same tally
 *       scoreOf()            → accrualOf.score — ONE tally, route-blind
 *
 *   the guest mirror       (prover/lib/src/kernel.rs) — a byte-faithful mirror
 *                          of FigaroCore's state machine that lives entirely
 *                          off-chain, under the verifier's state root.
 *
 * WHAT THE COUNTER COUNTS. Only process designs earn. A resolved process is
 * ONE use of exactly ONE process design: the one a provenance leaf of its
 * FIRST order names (the order whose signed processId is zero, `RootOrd`
 * here). The first presentation of that order with a leaf attributes the
 * process (`processUse.processDesignHash`, written once, `ProcessAttributed`);
 * every other order of the process counts under the stored attribution and
 * names nothing. A seller of a process is counted once ever
 * (`sellerCounted`); the process becomes a use in the period its first
 * seller is counted, and belongs whole to that period; each seller adds
 * breadth to the process design in that period (`sellerSeen`). The score is
 * zero below the floor of `MinSellers` distinct sellers.
 *
 * THE CREASE. FigaroCore and FigaroBatchVerifier share no state and never call
 * each other (docs/SCALING_STRATEGY.md § "Two resolution paths, two DISJOINT
 * state universes"). Exactly ONE thing crosses: the batch's uses, as proved
 * (process design named or none, process, seller) entries. Money crosses as
 * net token positions, which is resolution, not state. This model is the
 * instrument that sees both universes at once and interleaves them
 * arbitrarily.
 *
 * ── THE TWO NAMED ASSUMPTIONS ────────────────────────────────────────────
 *
 * The point of the model is to isolate WHICH assumption carries WHICH
 * invariant. Both are constants; flipping either to FALSE and re-running is
 * the experiment.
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
 *       WHAT IT CARRIES: NoDoublePayout, UniverseDisjointOrders,
 *       BatchInvisibleToKernelGates and ProcessCountedInOneUniverse (the
 *       counter keys its attribution and its counted sellers by process id,
 *       which counts a process once only because no id names a process in
 *       both universes).
 *
 *   AssumeAccrualGatesAligned
 *       "No accrual-period boundary is crossed between the guest proving a
 *        batch's uses and that batch resolving on chain."
 *       STATUS: NOT contract-enforced. UsageCounter.applyBatchAccrual reverts
 *       PeriodMismatch when the batch's period is not the open one, and
 *       FigaroBatchVerifier catches that revert and resolves the tokens
 *       anyway (DESIGN_DECISIONS.md §19). The guest keeps no usage state, so
 *       the uncounted uses may be proved again in a later batch; until one
 *       is, they are uncounted.
 *       WHAT IT CARRIES: AccrualNotLost and NoAccrualDrop. Note what it does
 *       NOT carry: AccrualNeverOverPays holds unconditionally. The failure
 *       mode is strictly conservative under-pay, exactly as documented.
 *
 * ── WHAT IS ABSTRACTED ───────────────────────────────────────────────────
 *
 *   SP1 proof validity      — assumed; the model asks what happens GIVEN a
 *                             valid proof, not whether one can be forged
 *   ECDSA / EIP-712 recovery — assumed correct; the DOMAIN's effect on
 *                             identity is modeled explicitly (see above)
 *   keccak collision-resistance — order/process identities are integers
 *   ERC-20 mechanics        — integer balances, exact transfers
 *   Merkle inclusion proofs — a first order carries a non-empty SET of
 *                             provenance leaves (`leaves`), each naming one
 *                             process design; presenting one of them is the
 *                             proof. A set of two is a checkout built outside
 *                             the reference tooling with two leaves: the
 *                             first presented attributes the process
 *   icbrt(c·d²·1e18)        — abstracted to Score(c,d) == c·d·d at or above
 *                             the floor, ZERO under it. Every invariant here
 *                             is shape-independent: what is checked is that
 *                             the cached score is a pure function of the
 *                             stored (c, d), that the floor is applied to the
 *                             one tally, and that the running total is
 *                             maintained as a delta
 *   time and seasoning      — the model has no clock. The period is a
 *                             counter that only advances (`AdvancePeriod`);
 *                             in the contract it is computed from the block
 *                             time by arithmetic, `genesis + p·L`, over 256
 *                             periods, and `NumPeriods` stands for them.
 *                             Seasoning is a SET of seasoned sellers and
 *                             process designs that only grows (`Season`): a
 *                             seller's member stake or a process design's
 *                             registration that has stood the seasoning time
 *                             joins it, at any step, and both paths read it
 *                             at the count (on the batch path, at the
 *                             landing)
 *   registry liveness       — stakes are assumed never withdrawn. A withdrawn
 *                             stake only refuses a count, and a re-staked
 *                             seller restarting its seasoning is a seller
 *                             leaving the set; neither is modeled, and both
 *                             could only remove counts, never add one
 *   intra-settleBatch ordering — _executePositions makes every pull
 *                             before any push, so the net effect below is
 *                             the contract's: a push fails only when the
 *                             verifier's holding plus the batch's net is
 *                             short. The counter walks the batch's uses IN
 *                             ORDER (`Fold`): a use of a process not yet
 *                             attributed that comes before its first order's
 *                             use in the same batch is skipped
 *   multi-currency          — single currency (FigaroCore forbids mixing)
 *   deadlines, gas, reentrancy — orthogonal
 *)

EXTENDS Integers, FiniteSets, Sequences, TLC


\* ── Constants ────────────────────────────────────────────────
CONSTANTS
  Buyers,                    \* non-empty finite set of buyer addresses
  Sellers,                   \* non-empty finite set of seller addresses
  ProcessDesigns,            \* processDesignHash values; the only keys the counter counts
  InitialBalance,            \* starting token balance per participant
  MaxPayment,                \* 1..MaxPayment are valid payments
  MaxProcesses,              \* upper bound on process identities
  MaxSubOrders,              \* upper bound on sub-orders per process
  NumPeriods,                \* UsageCounter.PERIOD_COUNT (256 in the contract)
  MinSellers,                \* UsageCounter.minSellers (support floor)
  AssumeDomainSeparation,    \* see header
  AssumeAccrualGatesAligned  \* see header


\* ── Derived ──────────────────────────────────────────────────
Participants  == Buyers \union Sellers
Payments      == 1 .. MaxPayment
Procs         == 1 .. MaxProcesses
OrdersPerProc == 1 + MaxSubOrders
Orders        == 1 .. ( MaxProcesses * OrdersPerProc )
Periods       == 0 .. ( NumPeriods - 1 )
ClosedPeriod  == NumPeriods
TotalSupply   == Cardinality(Participants) * InitialBalance
\* The provenance leaves a first order may carry: a non-empty set.
LeafSets      == ( SUBSET ProcessDesigns ) \ { {} }

ASSUME Buyers # {} /\ Sellers # {}
ASSUME ProcessDesigns # {}
ASSUME InitialBalance > 0 /\ MaxPayment > 0
ASSUME MaxProcesses > 0 /\ MaxSubOrders >= 0
ASSUME NumPeriods > 0 /\ MinSellers > 0
ASSUME AssumeDomainSeparation \in BOOLEAN
ASSUME AssumeAccrualGatesAligned \in BOOLEAN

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
NullOrd  == [ pid |-> 0, buyer |-> "none", seller |-> "none", pay |-> 0, cum |-> 0,
              leaves |-> {} ]
ZeroAcc  == [ c |-> 0, d |-> 0, score |-> 0 ]

\* A use that names no process design: it counts under the stored attribution.
Zero == "zero"
\* A process not yet attributed (`processUse.processDesignHash == 0`).
NoDesign == "none"
\* A process not yet a use (`processUse.counted == false`).
NotUsed == -1

ASSUME Zero \notin ProcessDesigns /\ NoDesign \notin ProcessDesigns

\* UsageCounter._score — ZERO below the minimum-support floor, a pure
\* function of the stored counts at or above it. See § "WHAT IS ABSTRACTED".
Score(c, d) == IF c = 0 \/ d < MinSellers THEN 0 ELSE c * d * d

\* One seller of one process: the key of `sellerCounted`.
UseOf(rec) == << rec.pid, rec.seller >>

\* The processes a set of (process, seller) pairs names.
ProcsOf(S) == { u[1] : u \in S }

\* The counter's state at rest: `processUse`, `sellerCounted`, `accrualOf`,
\* `sellerSeen`, `totalScoreIn`.
CounterInit ==
  [ attr    |-> [p \in Procs |-> NoDesign],
    usedIn  |-> [p \in Procs |-> NotUsed],
    counted |-> {},
    acc     |-> [d \in ProcessDesigns |-> [q \in Periods |-> ZeroAcc]],
    seen    |-> [d \in ProcessDesigns |-> [q \in Periods |-> {}]],
    total   |-> [q \in Periods |-> 0] ]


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

  \* ── the batch being formed (net-position tracker + uses) ──
  batchOpen,    \* TRUE once a guest op has been added and not yet resolved
  penNet,       \* [Participants -> Int] deposit - payout, the NET position
  penUse,       \* sequence of [ord, named] uses proved in this batch, in order
  penPeriod,    \* the batch's usage_period (BatchUsageData.period)

  \* ── shared token ledger ──
  wallets,      \* [Participants -> Nat]

  \* ── UsageCounter state — ONE tally, both routes ──
  ctr,          \* see CounterInit
  period,       \* the OPEN period (ClosedPeriod == accrual closed forever)

  \* ── the registries' seasoning, as the counter reads it ──
  seasoned,     \* SUBSET (Sellers \union ProcessDesigns); only grows

  \* ── ghosts (never read by any action; invariant witnesses only) ──
  kResolvedGhost,  \* orders FigaroCore resolved, recorded at ResolveProcess
  gSettled,        \* (process, seller) pairs a landed batch carried
  gGated,          \* (process, seller) pairs put to the counter's per-use gates
  dropped          \* a BatchAccrualSkipped was emitted

vars ==
  << kStatus, kProc, kRec, coreBal,
     gStatus, gProc, gRec, verifBal,
     batchOpen, penNet, penUse, penPeriod,
     wallets,
     ctr, period, seasoned,
     kResolvedGhost, gSettled, gGated, dropped >>


\* ══════════════════════════════════════════════════════════════
\* UsageCounter — the one step both paths take for one use
\* ══════════════════════════════════════════════════════════════

\* UsageCounter._refusal: the gates read from live state at the count. The
\* process design and the seller are seasoned (their stakes are live by the
\* abstraction above); the process is not a use of a period other than q;
\* this seller of this process is not already counted.
Refused(cs, d, pid, s, q) ==
  \/ d \notin seasoned
  \/ s \notin seasoned
  \/ ( cs.usedIn[pid] # NotUsed /\ cs.usedIn[pid] # q )
  \/ << pid, s >> \in cs.counted

\* UsageCounter._count: the seller is counted; the process becomes a use if
\* it is not one yet; the first count of the seller under the process design
\* in the period adds breadth; the score is recomputed and the period's total
\* moves by the delta.
Count(cs, d, pid, s, q) ==
  LET newUse == cs.usedIn[pid] = NotUsed
      first  == s \notin cs.seen[d][q]
      c1     == cs.acc[d][q].c + ( IF newUse THEN 1 ELSE 0 )
      d1     == cs.acc[d][q].d + ( IF first THEN 1 ELSE 0 )
      sc     == Score(c1, d1)
  IN [ cs EXCEPT !.counted     = @ \union { << pid, s >> },
                 !.usedIn[pid] = IF newUse THEN q ELSE @,
                 !.seen[d][q]  = @ \union { s },
                 !.acc[d][q]   = [ c |-> c1, d |-> d1, score |-> sc ],
                 !.total[q]    = @ + sc - cs.acc[d][q].score ]

\* One use, as `recordUse` takes it after its order checks and as
\* `applyBatchAccrual` takes each entry. `named` is the process design a
\* first order's provenance leaf names, or Zero.
\*   - A use naming a process design attributes its process unless it has an
\*     attribution already (`_attribute`); an attribution is never changed.
\*   - A use naming a process design other than the stored attribution
\*     counts nothing; a use naming none, of a process not yet attributed,
\*     counts nothing.
\*   - Otherwise the gates decide. When they refuse, an attribution this
\*     use wrote stands (the direct call returns without reverting; the batch
\*     skips the entry).
\* A direct call that reverts changes nothing; the batch path skips the
\* entry, which also changes nothing. So the counter's state after one use is
\* the same on both paths, and this operator is that state.
Use(cs, named, pid, s, q) ==
  LET cs1 == IF named # Zero /\ cs.attr[pid] = NoDesign
             THEN [ cs EXCEPT !.attr[pid] = named ]
             ELSE cs
      dsg == cs1.attr[pid]
  IN IF \/ dsg = NoDesign
        \/ ( named # Zero /\ dsg # named )
        \/ Refused(cs1, dsg, pid, s, q)
     THEN cs1
     ELSE Count(cs1, dsg, pid, s, q)

\* `applyBatchAccrual`'s loop: the uses in the batch's order.
RECURSIVE Fold(_, _, _)
Fold(cs, seq, q) ==
  IF seq = << >>
  THEN cs
  ELSE LET e == Head(seq)
       IN Fold(Use(cs, e.named, gRec[e.ord].pid, gRec[e.ord].seller, q), Tail(seq), q)

\* A use may name a process design only through the process's first order,
\* and only one of the leaves that order committed (the inclusion proof).
MayName(rec, o, named) ==
  \/ named = Zero
  \/ ( o = RootOrd(rec.pid) /\ named \in rec.leaves )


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
  /\ penUse = << >>
  /\ penPeriod = 0
  /\ wallets = [p \in Participants |-> InitialBalance]
  /\ ctr = CounterInit
  /\ period = 0
  /\ seasoned = {}
  /\ kResolvedGhost = {}
  /\ gSettled = {}
  /\ gGated = {}
  /\ dropped = FALSE


\* ══════════════════════════════════════════════════════════════
\* UNIVERSE 1 — FigaroCore, the direct path
\* ══════════════════════════════════════════════════════════════

\* FigaroCore.commit() with c.processId == bytes32(0): the process's first
\* order, whose signed checkoutHash commits the provenance leaves L.
\* Bonds pull SYNCHRONOUSLY (_pullExact), so the balance guard is here.
KCommitRoot(pid, b, s, pay, L) ==
  LET o    == RootOrd(pid)
      rec  == [pid |-> pid, buyer |-> b, seller |-> s, pay |-> pay, cum |-> pay,
               leaves |-> L]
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
                     batchOpen, penNet, penUse, penPeriod,
                     ctr, period, seasoned,
                     kResolvedGhost, gSettled, gGated, dropped >>

\* FigaroCore.commit() with c.processId != bytes32(0).
\* Seller bonds 2× the NEW cumulative value (cumulative bonding). Its leaves
\* are not modeled: the counter never reads a leaf of an order that is not
\* its process's first.
KCommitSub(pid, s, pay) ==
  LET free == { x \in BlockOf(pid): kStatus[x] = "Unknown" }
  IN /\ KActive(pid)
     /\ free # {}
     /\ LET o    == MinOf(free)
            b    == kProc[pid].rootBuyer
            cum  == kProc[pid].cumVal + pay
            rec  == [pid |-> pid, buyer |-> b, seller |-> s, pay |-> pay, cum |-> cum,
                     leaves |-> {}]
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
                     batchOpen, penNet, penUse, penPeriod,
                     ctr, period, seasoned,
                     kResolvedGhost, gSettled, gGated, dropped >>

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
                     batchOpen, penNet, penUse, penPeriod,
                     ctr, period, seasoned,
                     gSettled, gGated, dropped >>


\* ══════════════════════════════════════════════════════════════
\* UNIVERSE 2 — the guest mirror + FigaroBatchVerifier
\* ══════════════════════════════════════════════════════════════
\* Guest ops move NO tokens. They accumulate into the net-position tracker
\* (prover/lib/src/kernel.rs TokenTracker); settleBatch reconciles the net.

GCommitRoot(pid, b, s, pay, L) ==
  LET o    == RootOrd(pid)
      rec  == [pid |-> pid, buyer |-> b, seller |-> s, pay |-> pay, cum |-> pay,
               leaves |-> L]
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
                     penUse, penPeriod, wallets,
                     ctr, period, seasoned,
                     kResolvedGhost, gSettled, gGated, dropped >>

GCommitSub(pid, s, pay) ==
  LET free == { x \in BlockOf(pid): gStatus[x] = "Unknown" }
  IN /\ GActive(pid)
     /\ free # {}
     /\ LET o    == MinOf(free)
            b    == gProc[pid].rootBuyer
            cum  == gProc[pid].cumVal + pay
            rec  == [pid |-> pid, buyer |-> b, seller |-> s, pay |-> pay, cum |-> cum,
                     leaves |-> {}]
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
                     penUse, penPeriod, wallets,
                     ctr, period, seasoned,
                     kResolvedGhost, gSettled, gGated, dropped >>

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
                     penUse, penPeriod, wallets,
                     ctr, period, seasoned,
                     kResolvedGhost, gSettled, gGated, dropped >>

\* One in-proof usage claim (prover/lib/src/kernel.rs apply_usage_claims):
\* the guest proves an order RESOLVED in ITS universe and, when the claim
\* names a process design, that the order is its process's first and commits
\* a provenance leaf naming it. It gives each (process, seller) once per
\* batch, and keeps no usage state: a seller the counter has already counted
\* may be claimed again, and the counter skips it. The whole batch carries
\* ONE usage_period; a claim can only join a batch whose period is still the
\* one now open.
GClaimUsage(o, named) ==
  LET pid == gRec[o].pid
      s   == gRec[o].seller
  IN /\ period < ClosedPeriod
     /\ gStatus[o] = "Resolved"
     /\ MayName(gRec[o], o, named)
     /\ \A i \in 1 .. Len(penUse):
          ~( gRec[penUse[i].ord].pid = pid /\ gRec[penUse[i].ord].seller = s )
     /\ ( penUse # << >> => penPeriod = period )
     /\ penUse' = Append(penUse, [ord |-> o, named |-> named])
     /\ penPeriod' = period
     /\ batchOpen' = TRUE
     /\ UNCHANGED << kStatus, kProc, kRec, coreBal, gStatus, gProc, gRec, verifBal,
                     penNet, wallets,
                     ctr, period, seasoned,
                     kResolvedGhost, gSettled, gGated, dropped >>

\* FigaroBatchVerifier.settleBatch(). Steps modeled, in the contract's order:
\*   5. _executePositions  — net pull/push per (token, user)
\*   7. usageCounter.applyBatchAccrual, wrapped in try/catch
\*   8. advance state
\* Step 7's failure NEVER unwinds step 5 (DESIGN_DECISIONS.md §19). Step 7
\* walks the uses in order through Use, exactly as `recordUse` takes one, and
\* reads seasoning at the landing.
SettleBatch ==
  LET netSum  == SumFn(Participants, penNet)
      pp      == penPeriod
      \* the chain's own gates for the call: open period + accrual still open
      gateOK  == ( pp = period /\ period < ClosedPeriod )
      carried == { UseOf(gRec[penUse[i].ord]) : i \in 1 .. Len(penUse) }
  IN /\ batchOpen
     \* _pullExact: every net debtor must be able to pay (audit L-6 — a
     \* shortfall reverts the WHOLE batch; nothing is lost, the batch is
     \* re-assembled off chain).
     /\ \A p \in Participants: wallets[p] - penNet[p] >= 0
     /\ verifBal + netSum >= 0
     /\ wallets' = [p \in Participants |-> wallets[p] - penNet[p]]
     /\ verifBal' = verifBal + netSum
     \* the counter's one tally; nothing when the whole call reverts
     /\ ctr' = IF gateOK THEN Fold(ctr, penUse, pp) ELSE ctr
     /\ gSettled' = gSettled \union carried
     /\ gGated' = IF gateOK THEN gGated \union carried ELSE gGated
     \* Parenthesised deliberately: `=` binds tighter than `\/` in TLA+, so
     \* dropping the parens silently turns this into a DISJUNCTION that leaves
     \* dropped' unassigned whenever the batch is skipped.
     /\ dropped' = ( dropped \/ ( penUse # << >> /\ ~gateOK ) )
     /\ batchOpen' = FALSE
     /\ penNet' = [p \in Participants |-> 0]
     /\ penUse' = << >>
     /\ UNCHANGED << kStatus, kProc, kRec, coreBal,
                     gStatus, gProc, gRec, penPeriod,
                     period, seasoned, kResolvedGhost >>


\* ══════════════════════════════════════════════════════════════
\* UsageCounter — direct path
\* ══════════════════════════════════════════════════════════════
\* UsageCounter.recordUse: permissionless, but gated on
\* core.orderStatus(orderHash) == 2. A batch-resolved order can NEVER satisfy
\* this — that is the crease, and it is why the bridge exists. Naming a
\* process design needs the process's first order and one of its leaves
\* (`NotRootOrder`, `InvalidInclusionProof` otherwise).
RecordUse(o, named) ==
  /\ period < ClosedPeriod
  /\ kStatus[o] = "Resolved"
  /\ MayName(kRec[o], o, named)
  /\ ctr' = Use(ctr, named, kRec[o].pid, kRec[o].seller, period)
  /\ UNCHANGED << kStatus, kProc, kRec, coreBal,
                  gStatus, gProc, gRec, verifBal,
                  batchOpen, penNet, penUse, penPeriod, wallets,
                  period, seasoned, kResolvedGhost, gSettled, gGated, dropped >>


\* ══════════════════════════════════════════════════════════════
\* Time — UsageCounter.currentPeriod() and seasoning
\* ══════════════════════════════════════════════════════════════
\* AssumeAccrualGatesAligned is exactly the constraint that no boundary is
\* crossed while a batch is in flight (prover/sequencer/src/assembler.rs: "a
\* batch assembled just before a period boundary and resolved just after it
\* must be re-proven for the new period").
AdvancePeriod ==
  /\ period < ClosedPeriod
  /\ ( AssumeAccrualGatesAligned => ~batchOpen )
  /\ period' = period + 1
  /\ UNCHANGED << kStatus, kProc, kRec, coreBal,
                  gStatus, gProc, gRec, verifBal,
                  batchOpen, penNet, penUse, penPeriod, wallets,
                  ctr, seasoned,
                  kResolvedGhost, gSettled, gGated, dropped >>

\* A seller's member stake, or a process design's registration, has stood the
\* seasoning time. No clock: it may happen at any step, and it is never undone.
Season(x) ==
  /\ x \notin seasoned
  /\ seasoned' = seasoned \union { x }
  /\ UNCHANGED << kStatus, kProc, kRec, coreBal,
                  gStatus, gProc, gRec, verifBal,
                  batchOpen, penNet, penUse, penPeriod, wallets,
                  ctr, period,
                  kResolvedGhost, gSettled, gGated, dropped >>


\* ── Next-state relation ──────────────────────────────────────
Next ==
  \/ \E pid \in Procs, b \in Buyers, s \in Sellers, pay \in Payments, L \in LeafSets:
       KCommitRoot(pid, b, s, pay, L)
  \/ \E pid \in Procs, s \in Sellers, pay \in Payments: KCommitSub(pid, s, pay)
  \/ \E pid \in Procs: KResolve(pid)
  \/ \E pid \in Procs, b \in Buyers, s \in Sellers, pay \in Payments, L \in LeafSets:
       GCommitRoot(pid, b, s, pay, L)
  \/ \E pid \in Procs, s \in Sellers, pay \in Payments: GCommitSub(pid, s, pay)
  \/ \E pid \in Procs: GResolve(pid)
  \/ \E o \in Orders, n \in ProcessDesigns \union { Zero }: GClaimUsage(o, n)
  \/ SettleBatch
  \/ \E o \in Orders, n \in ProcessDesigns \union { Zero }: RecordUse(o, n)
  \/ AdvancePeriod
  \/ \E x \in Sellers \union ProcessDesigns: Season(x)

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
  /\ period \in 0 .. ClosedPeriod
  /\ penPeriod \in Periods
  /\ \A i \in 1 .. Len(penUse):
       penUse[i].ord \in Orders /\ penUse[i].named \in ProcessDesigns \union { Zero }
  /\ seasoned \subseteq Sellers \union ProcessDesigns
  /\ ctr.counted \subseteq Procs \X Sellers
  /\ \A p \in Procs: ctr.attr[p] \in ProcessDesigns \union { NoDesign }
  /\ \A p \in Procs: ctr.usedIn[p] \in Periods \union { NotUsed }
  /\ \A q \in Periods: ctr.total[q] \in Nat
  /\ \A d \in ProcessDesigns, q \in Periods:
       /\ ctr.acc[d][q].c \in Nat /\ ctr.acc[d][q].d \in Nat
       /\ ctr.seen[d][q] \subseteq Sellers


\* ── 1. No value is paid out twice across the two universes ───
\* CARRIED BY: AssumeDomainSeparation.
\* The economic form: an order identity is resolved by at most one universe, so
\* the buyer's payment leg is released exactly once.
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


\* ── 3. One tally, route-blind ──────────────────────────────────
\* scoreOf(processDesignHash, period) == accrualOf.score: the one tally both
\* routes feed, its cached score a pure function of its stored counts.
ScoreOf(d, q) == ctr.acc[d][q].score

ScoreCacheCorrect ==
  \A d \in ProcessDesigns, q \in Periods:
    ctr.acc[d][q].score = Score(ctr.acc[d][q].c, ctr.acc[d][q].d)

\* totalScoreIn is maintained as an O(1) DELTA on every write; this is the
\* only thing that proves the delta bookkeeping never drifts from the sum.
TotalScoreIntegrity ==
  \A q \in Periods:
    ctr.total[q] = SumFn(ProcessDesigns, [d \in ProcessDesigns |-> ScoreOf(d, q)])

\* c counts each process ONCE, under the one process design it is attributed
\* to, in the one period it is a use of, whichever route brought its sellers;
\* and the processes held as a use are exactly those the counted set names.
CountIsDistinctUses ==
  /\ \A d \in ProcessDesigns, q \in Periods:
       ctr.acc[d][q].c
         = Cardinality({ p \in Procs: ctr.attr[p] = d /\ ctr.usedIn[p] = q })
  /\ ProcsOf(ctr.counted) = { p \in Procs: ctr.usedIn[p] # NotUsed }

\* d counts each seller ONCE per process design and period, whichever route
\* carried them: it is exactly the size of the period's one seller set.
SellersCountedOnce ==
  \A d \in ProcessDesigns, q \in Periods:
    ctr.acc[d][q].d = Cardinality(ctr.seen[d][q])

\* The breadth of a process design in a period is exactly the sellers counted
\* of the processes attributed to it that are uses of that period: a seller
\* adds breadth only under its process's process design, and only in the
\* period its process belongs to whole.
BreadthIsTheCountedSellers ==
  \A d \in ProcessDesigns, q \in Periods:
    ctr.seen[d][q]
      = { u[2] : u \in { v \in ctr.counted:
                           ctr.attr[v[1]] = d /\ ctr.usedIn[v[1]] = q } }

\* No period holds breadth without a use. Each seller of a process enters the
\* seller set while the process is one use, so d may exceed c.
BreadthWithinUses ==
  \A d \in ProcessDesigns, q \in Periods:
    ctr.acc[d][q].c = 0 => ctr.acc[d][q].d = 0

\* The minimum-support floor is applied to the one tally.
FloorApplied ==
  \A d \in ProcessDesigns, q \in Periods:
    ctr.acc[d][q].d < MinSellers => ctr.acc[d][q].score = 0


\* ── 4. One process, one process design ────────────────────────
\* An attribution is made only by a leaf the process's FIRST order
\* committed, and only once that order is resolved, in its own universe.
AttributedByItsFirstOrder ==
  \A p \in Procs:
    ctr.attr[p] # NoDesign =>
      LET o == RootOrd(p)
      IN \/ ( kStatus[o] = "Resolved" /\ ctr.attr[p] \in kRec[o].leaves )
         \/ ( gStatus[o] = "Resolved" /\ ctr.attr[p] \in gRec[o].leaves )

\* A seller is counted only of a process that is attributed and is a use.
CountedOnlyUnderAnAttribution ==
  \A u \in ctr.counted:
    ctr.attr[u[1]] # NoDesign /\ ctr.usedIn[u[1]] # NotUsed

\* Only seasoned sellers and seasoned process designs are ever counted.
OnlySeasonedCount ==
  \A u \in ctr.counted:
    u[2] \in seasoned /\ ctr.attr[u[1]] \in seasoned


\* ── 5. FigaroCore blindness is faithful ──────────────────────────
\* Batch resolution changes NO FigaroCore orderStatus. kResolvedGhost is written
\* only by KResolve, so equality with FigaroCore's own RESOLVED set is exactly
\* the claim "nothing but resolveProcess ever flipped a FigaroCore status".
KernelBlindToBatch ==
  kResolvedGhost = { o \in Orders: kStatus[o] = "Resolved" }

\* The mechanical consequence the crease memo leads with: anything gated on
\* orderStatus cannot see batched trade — not late, at all.
\* CARRIED BY: AssumeDomainSeparation.
BatchInvisibleToKernelGates ==
  \A o \in Orders: gStatus[o] = "Resolved" => kStatus[o] # "Resolved"


\* ── 6. A process is counted in exactly one universe ──────────
\* CARRIED BY: AssumeDomainSeparation. The counter keys its attribution and
\* its counted sellers by process id; that counts a PROCESS once only because
\* no counted id names a process in both universes.
ProcessCountedInOneUniverse ==
  \A u \in ctr.counted:
    ~( ( \E o \in BlockOf(u[1]): kStatus[o] # "Unknown" )
       /\ ( \E o \in BlockOf(u[1]): gStatus[o] # "Unknown" ) )


\* ── 7. The uses under a period race ──────────────────────────
\* The counter counts only resolved trade: every counted seller is the seller
\* of an order resolved in one of the universes. Holds UNCONDITIONALLY —
\* neither assumption carries it.
ResolvedUses ==
  { UseOf(kRec[o]) : o \in { x \in Orders: kStatus[x] = "Resolved" } }
  \union { UseOf(gRec[o]) : o \in { x \in Orders: gStatus[x] = "Resolved" } }

AccrualNeverOverPays ==
  ctr.counted \subseteq ResolvedUses

\* CARRIED BY: AssumeAccrualGatesAligned. Stated UNCONDITIONALLY on purpose —
\* a `Assume... => ...` phrasing would go vacuously true the moment the
\* assumption is switched off, which is exactly the run that has to fail.
\*
\* Every use a landed batch carried was counted, or was put to the counter's
\* per-use gates (attribution, seasoning, the period of its process, a seller
\* already counted), which refuse it by rule and leave it to be presented
\* again. None vanished in a whole-call revert. With the assumption removed
\* the period can advance while a batch is in flight; applyBatchAccrual
\* reverts PeriodMismatch, settleBatch catches it and resolves the tokens
\* anyway, and the batch's uses go uncounted until a later batch proves them
\* again.
AccrualNotLost ==
  gSettled \subseteq ( gGated \union ctr.counted )

\* No BatchAccrualSkipped was ever emitted. CARRIED BY:
\* AssumeAccrualGatesAligned.
NoAccrualDrop == dropped = FALSE


\* ══════════════════════════════════════════════════════════════
\* ACTION PROPERTIES (checked by TLC as PROPERTY)
\* ══════════════════════════════════════════════════════════════

\* An attribution, once written, never changes: a process is a use of one
\* process design, the one its first order's first presented leaf named.
OneProcessDesignPerProcess ==
  [][ \A p \in Procs:
        ctr.attr[p] # NoDesign => ctr'.attr[p] = ctr.attr[p] ]_vars

\* A process, once a use, stays a use of the same period: it belongs whole
\* to the period its first seller was counted in.
AProcessStaysInItsPeriod ==
  [][ \A p \in Procs:
        ctr.usedIn[p] # NotUsed => ctr'.usedIn[p] = ctr.usedIn[p] ]_vars

\* A counted seller stays counted: a seller of a process counts once ever.
ACountedSellerStaysCounted ==
  [][ ctr.counted \subseteq ctr'.counted ]_vars

====
