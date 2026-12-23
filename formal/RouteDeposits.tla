----------------------------- MODULE RouteDeposits -----------------------------
(***************************************************************************)
(* One process of a route, from its orders being made to the last claim:   *)
(* the signing, the commit and the claims of `RouteDeposits`               *)
(* (src/composability/RouteDeposits.sol, docs/DESIGN_DECISIONS.md § 63).   *)
(*                                                                         *)
(* A process has one shipper and N orders, one a leg, each with its own    *)
(* haulier. Behind order o the route holds the shipper's deposit           *)
(* (Units * Top[o]) and the haulier's (Units * the sum of every Top).      *)
(* Each side hands in its signature with the rest of its bond; anyone has  *)
(* the process committed once every side is in; a side whose approval to   *)
(* the Core is missing at that moment is marked not ready; after the       *)
(* commit time each side claims what the route holds for it, and a side    *)
(* that was not ready pays each side that was.                             *)
(*                                                                         *)
(* What the model leaves open, so that TLC tries every case: each party    *)
(* gives and withdraws its approval at any moment; any order whose earlier *)
(* orders are in the Core is committed there directly, from the two        *)
(* wallets, by whoever has the signatures; a commit that fails names any   *)
(* side as not ready, as a party could make it under a token that calls    *)
(* its holder; every call comes in any order, in each of the three spans   *)
(* of time.                                                                *)
(*                                                                         *)
(* What the model does not hold: the pledges, the trucks and the outcome   *)
(* before the orders exist; a shipper that resolves the process in the     *)
(* Core or adds an order of its own to it before the commit; one account   *)
(* behind several parties; the token (transfers are exact here); the       *)
(* Core's own rules beyond its two bonds. It is a model of the rules, not  *)
(* the Solidity: the Foundry tests in test/composability/route/ hold the   *)
(* contract to them.                                                       *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
    N,        \* orders in the process, one a leg
    Units,    \* the units of the process, the same on each leg
    Price,    \* a sequence: the price of a unit on each leg, in the order of the orders
    Top,      \* a sequence: each leg's highest price, between its price and twice its price
    Wallet0   \* what each party owns before it deposits

Orders == 0 .. (N - 1)

ASSUME /\ N \in Nat \ {0}
       /\ Units \in Nat \ {0}
       /\ \A i \in 1 .. N : Price[i] \in Nat \ {0} /\ Price[i] <= Top[i] /\ Top[i] <= 2 * Price[i]

RECURSIVE SumTo(_, _)
SumTo(f, n) == IF n = 0 THEN 0 ELSE SumTo(f, n - 1) + f[n - 1]
Sum(f) == SumTo(f, N)

Payment == [o \in Orders |-> Units * Price[o + 1]]
Running == [o \in Orders |-> SumTo(Payment, o + 1)]          \* the running total through order o
TopOf == [o \in Orders |-> Top[o + 1]]
Tops == Sum(TopOf)
ShipperDeposit == [o \in Orders |-> Units * TopOf[o]]
HaulierDeposit == Units * Tops
Max(a, b) == IF a > b THEN a ELSE b
\* What the route holds for a haulier's order once it is handed in (`_haulierHolds`).
Holds == [o \in Orders |-> Max(HaulierDeposit, 2 * Running[o])]

VARIABLES
    phase,      \* "sign": before signEnd; "commit": from signEnd to commitEnd; "after": past commitEnd
    sIn, sFault, hIn, hFault,
    funded,     \* funded[o]: the route sent order o to the Core
    direct,     \* direct[o]: order o reached the Core from the two wallets
    sClaimed, hClaimed,
    sApproves, hApproves,
    sKept, hKept, \* the party's approval has stood without a break since the orders were made
    held,       \* the route's tokens for this process
    wS, wH,     \* the wallets
    bondS, bondH \* the bonds in the Core

vars == <<phase, sIn, sFault, hIn, hFault, funded, direct, sClaimed, hClaimed, sApproves, hApproves,
          sKept, hKept, held, wS, wH, bondS, bondH>>

InCore(o) == funded[o] \/ direct[o]
SReady == sIn /\ ~sFault
HReady(o) == hIn[o] /\ ~hFault[o]
Missing == {x \in Orders : ~HReady(x)}
\* The payments of the ready hauliers' orders that are not in the Core (`_broken`).
Owed == Sum([x \in Orders |-> IF HReady(x) /\ ~InCore(x) THEN Payment[x] ELSE 0])
First(o) == o \in Missing /\ \A x \in Missing : o <= x

Init ==
    /\ phase = "sign"
    /\ sIn = FALSE /\ sFault = FALSE
    /\ hIn = [o \in Orders |-> FALSE] /\ hFault = [o \in Orders |-> FALSE]
    /\ funded = [o \in Orders |-> FALSE] /\ direct = [o \in Orders |-> FALSE]
    /\ sClaimed = [o \in Orders |-> FALSE] /\ hClaimed = [o \in Orders |-> FALSE]
    /\ sApproves \in BOOLEAN /\ hApproves \in [Orders -> BOOLEAN]
    /\ sKept = sApproves /\ hKept = hApproves
    /\ held = Sum(ShipperDeposit) + N * HaulierDeposit
    /\ wS = Wallet0 - Sum(ShipperDeposit)
    /\ wH = [o \in Orders |-> Wallet0 - HaulierDeposit]
    /\ bondS = 0
    /\ bondH = [o \in Orders |-> 0]

Tick ==
    /\ phase # "after"
    /\ phase' = IF phase = "sign" THEN "commit" ELSE "after"
    /\ UNCHANGED <<sIn, sFault, hIn, hFault, funded, direct, sClaimed, hClaimed, sApproves, hApproves,
                   held, wS, wH, bondS, bondH, sKept, hKept>>

ShipperApproval ==
    /\ sApproves' = ~sApproves
    /\ sKept' = FALSE
    /\ UNCHANGED <<phase, sIn, sFault, hIn, hFault, funded, direct, sClaimed, hClaimed, hApproves,
                   held, wS, wH, bondS, bondH, hKept>>

HaulierApproval(o) ==
    /\ hApproves' = [hApproves EXCEPT ![o] = ~@]
    /\ hKept' = [hKept EXCEPT ![o] = FALSE]
    /\ UNCHANGED <<phase, sIn, sFault, hIn, hFault, funded, direct, sClaimed, hClaimed, sApproves,
                   held, wS, wH, bondS, bondH, sKept>>

\* `handInShipper`: every order at once; twice each payment, less the deposits, the first time only. An order
\* whose deposit was already paid back is left out: it is in the Core, and no claim could return what was pulled.
HandInShipper ==
    /\ phase = "sign"
    /\ ~SReady
    /\ sApproves
    /\ LET due == IF sIn THEN 0
                  ELSE Sum([o \in Orders |-> IF sClaimed[o] THEN 0 ELSE 2 * Payment[o] - ShipperDeposit[o]]) IN
        /\ wS >= due
        /\ wS' = wS - due
        /\ held' = held + due
    /\ sIn' = TRUE /\ sFault' = FALSE
    /\ UNCHANGED <<phase, hIn, hFault, funded, direct, sClaimed, hClaimed, sApproves, hApproves, wH, bondS, bondH, sKept, hKept>>

\* `handInHaulier`, one order.
HandInHaulier(o) ==
    /\ phase = "sign"
    /\ ~HReady(o)
    /\ hApproves[o]
    /\ LET due == IF hIn[o] THEN 0 ELSE Holds[o] - HaulierDeposit IN
        /\ wH[o] >= due
        /\ wH' = [wH EXCEPT ![o] = @ - due]
        /\ held' = held + due
    /\ hIn' = [hIn EXCEPT ![o] = TRUE] /\ hFault' = [hFault EXCEPT ![o] = FALSE]
    /\ UNCHANGED <<phase, sIn, sFault, funded, direct, sClaimed, hClaimed, sApproves, hApproves, wS, bondS, bondH, sKept, hKept>>

\* The orders `commitAll` would send.
ToSend == {o \in Orders : ~InCore(o)}

\* `_allIn`.
AllIn ==
    /\ phase # "after"
    /\ SReady
    /\ \A o \in Orders : HReady(o) \/ InCore(o)
    /\ \A o \in Orders : ~funded[o]

\* `commitProcess` when every side of the orders to send can be bonded.
CommitDone ==
    /\ AllIn
    /\ ToSend # {}
    /\ sApproves /\ \A o \in ToSend : hApproves[o]
    /\ funded' = [o \in Orders |-> funded[o] \/ o \in ToSend]
    /\ held' = held - Sum([o \in Orders |-> IF o \in ToSend THEN 2 * Payment[o] + Holds[o] ELSE 0])
    /\ wH' = [o \in Orders |-> IF o \in ToSend THEN wH[o] + Holds[o] - 2 * Running[o] ELSE wH[o]]
    /\ bondS' = bondS + Sum([o \in Orders |-> IF o \in ToSend THEN 2 * Payment[o] ELSE 0])
    /\ bondH' = [o \in Orders |-> IF o \in ToSend THEN 2 * Running[o] ELSE bondH[o]]
    /\ UNCHANGED <<phase, sIn, sFault, hIn, hFault, direct, sClaimed, hClaimed, sApproves, hApproves, wS, sKept, hKept>>

\* `commitProcess` when the commit fails (`_markUnready`). The failure may name any side, `namedS` and `namedH`: the
\* call passes through the token, and a token that calls its holder lets a party write the failure. The route marks by
\* the approvals alone, so a failure with every approval standing marks nobody.
CommitFails(namedS, namedH) ==
    /\ AllIn
    /\ sFault' = (sFault \/ ~sApproves)
    /\ hFault' = [o \in Orders |-> hFault[o] \/ (o \in ToSend /\ ~hApproves[o])]
    /\ UNCHANGED <<phase, sIn, hIn, funded, direct, sClaimed, hClaimed, sApproves, hApproves,
                   held, wS, wH, bondS, bondH, sKept, hKept>>

\* An order committed in the Core from the two wallets, the route taking no part. The Core takes an order only
\* in its place in the process, with both approvals, until the order's own commit deadline.
DirectCommit(o) ==
    /\ phase # "after"
    /\ ~InCore(o)
    /\ \A j \in Orders : j < o => InCore(j)
    /\ sApproves /\ hApproves[o]
    /\ wS >= 2 * Payment[o] /\ wH[o] >= 2 * Running[o]
    /\ direct' = [direct EXCEPT ![o] = TRUE]
    /\ wS' = wS - 2 * Payment[o]
    /\ wH' = [wH EXCEPT ![o] = @ - 2 * Running[o]]
    /\ bondS' = bondS + 2 * Payment[o]
    /\ bondH' = [bondH EXCEPT ![o] = 2 * Running[o]]
    /\ UNCHANGED <<phase, sIn, sFault, hIn, hFault, funded, sClaimed, hClaimed, sApproves, hApproves, held, sKept, hKept>>

\* `claimOrder`, the shipper's side (`_held`, `_shipperSettled`).
ClaimShipper(o) ==
    /\ ~funded[o] /\ ~sClaimed[o]
    /\ InCore(o) \/ phase = "after"
    /\ LET base == IF sIn THEN 2 * Payment[o] ELSE ShipperDeposit[o]
           amount == IF InCore(o) \/ SReady = HReady(o) THEN base
                     ELSE IF SReady THEN base + Payment[o] ELSE base - Payment[o] IN
        /\ held' = held - amount
        /\ wS' = wS + amount
    /\ sClaimed' = [sClaimed EXCEPT ![o] = TRUE]
    /\ UNCHANGED <<phase, sIn, sFault, hIn, hFault, funded, direct, hClaimed, sApproves, hApproves, wH, bondS, bondH, sKept, hKept>>

\* `claimOrder`, a haulier's side (`_held`, `_haulierSettled`).
ClaimHaulier(o) ==
    /\ ~funded[o] /\ ~hClaimed[o]
    /\ (InCore(o) /\ HReady(o)) \/ phase = "after"
    /\ LET base == IF hIn[o] THEN Holds[o] ELSE HaulierDeposit
           m == Cardinality(Missing)
           amount ==
               IF InCore(o) /\ HReady(o) THEN base
               ELSE IF HReady(o) THEN (IF ~SReady \/ m # 0 THEN base + Payment[o] ELSE base)
               ELSE IF SReady THEN base - (Owed \div m) - (IF First(o) THEN Owed % m ELSE 0)
                                        - (IF InCore(o) THEN 0 ELSE Payment[o])
               ELSE base IN
        /\ held' = held - amount
        /\ wH' = [wH EXCEPT ![o] = @ + amount]
    /\ hClaimed' = [hClaimed EXCEPT ![o] = TRUE]
    /\ UNCHANGED <<phase, sIn, sFault, hIn, hFault, funded, direct, sClaimed, sApproves, hApproves, wS, bondS, bondH, sKept, hKept>>

Next ==
    \/ Tick
    \/ ShipperApproval
    \/ HandInShipper
    \/ CommitDone
    \/ \E namedS \in BOOLEAN, namedH \in [Orders -> BOOLEAN] : CommitFails(namedS, namedH)
    \/ \E o \in Orders : HaulierApproval(o) \/ HandInHaulier(o) \/ DirectCommit(o) \/ ClaimShipper(o) \/ ClaimHaulier(o)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
\* What a party owns: its wallet and its bond in the Core.
WorthS == wS + bondS
WorthH(o) == wH[o] + bondH[o]

\* Every claim there is has been made.
Settled == phase = "after" /\ \A o \in Orders : funded[o] \/ (sClaimed[o] /\ hClaimed[o])

TypeOK ==
    /\ phase \in {"sign", "commit", "after"}
    /\ sIn \in BOOLEAN /\ sFault \in BOOLEAN /\ sApproves \in BOOLEAN
    /\ sKept \in BOOLEAN /\ hKept \in [Orders -> BOOLEAN]
    /\ hIn \in [Orders -> BOOLEAN] /\ hFault \in [Orders -> BOOLEAN] /\ hApproves \in [Orders -> BOOLEAN]
    /\ funded \in [Orders -> BOOLEAN] /\ direct \in [Orders -> BOOLEAN]
    /\ sClaimed \in [Orders -> BOOLEAN] /\ hClaimed \in [Orders -> BOOLEAN]
    /\ held \in Int /\ wS \in Int /\ bondS \in Nat
    /\ wH \in [Orders -> Int] /\ bondH \in [Orders -> Nat]

\* No token is made or lost.
Conservation == held + wS + bondS + Sum(wH) + Sum(bondH) = (N + 1) * Wallet0

\* The route never pays out more than it holds, and no wallet is asked for more than it has.
Solvent == held >= 0 /\ wS >= 0 /\ \A o \in Orders : wH[o] >= 0

\* Tokens in, tokens out: once every claim is made, the route holds nothing of the process.
NothingLeft == Settled => held = 0

\* All of a process goes to the Core or none of it does, as far as the route sends it.
AllOrNothing == (\E o \in Orders : funded[o]) => \A o \in Orders : InCore(o)

\* Whoever was ready is made whole.
ReadyIsWhole ==
    Settled => /\ SReady => WorthS >= Wallet0
               /\ \A o \in Orders : HReady(o) => WorthH(o) >= Wallet0

\* A ready haulier whose order did not reach the Core, in a process where a side was missing, has its payment.
ReadyHaulierIsPaid ==
    Settled => \A o \in Orders :
        (HReady(o) /\ ~InCore(o) /\ (~SReady \/ Missing # {})) => WorthH(o) >= Wallet0 + Payment[o]

\* A ready shipper has the payment of each order whose haulier was missing and that did not reach the Core.
ReadyShipperIsPaid ==
    Settled /\ SReady =>
        WorthS >= Wallet0 + Sum([o \in Orders |-> IF ~HReady(o) /\ ~InCore(o) THEN Payment[o] ELSE 0])

\* A side is marked only by its own doing: a party whose approval stood without a break is never marked, whatever
\* a failed commit names.
MarkedByItsOwnDoing == /\ sKept => ~sFault
                       /\ \A o \in Orders : hKept[o] => ~hFault[o]

\* Nobody gains by not being ready.
AbsenceNeverPays ==
    Settled => /\ ~SReady => WorthS <= Wallet0
               /\ \A o \in Orders : ~HReady(o) => WorthH(o) <= Wallet0
=============================================================================
