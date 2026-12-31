-------------------------------- MODULE Sums --------------------------------
(***************************************************************************)
(* Sums over a finite set and over a sequence, for the models that count   *)
(* tokens: WitnessSwapAndCommitCoordinator and ResolutionUniverses take    *)
(* them by EXTENDS.                                                        *)
(***************************************************************************)
EXTENDS Integers, Sequences

\* FigaroCore.tla holds its own SetSum and SumSeq: change both. The trace export
\* (scripts/export-tlc-traces.sh) copies that module without this one.
\* The sum of f[x] over the x of a finite set S.
RECURSIVE SetSum(_,_)
SetSum(S, f) ==
  IF S = {} THEN 0
  ELSE LET x == CHOOSE y \in S : TRUE IN f[x] + SetSum(S \ { x }, f)

\* The sum of a sequence of integers.
RECURSIVE SumSeq(_)
SumSeq(s) == IF s = <<>> THEN 0 ELSE Head(s) + SumSeq(Tail(s))

=============================================================================
