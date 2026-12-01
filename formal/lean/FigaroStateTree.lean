import FigaroKeccak

/-
FigaroStateTree — the batch path's state tree: when the descent reaches, from
a witness, a previous root that is the root of a state S, the new root it
returns is the root of S updated by the batch's writes, OR the hashing of the
root of S and the descent sent two different inputs to one word, or one of
those inputs to the zero word. The model's `verifyAndUpdate` is two steps
together: the guest's `roots` (`prover/lib/src/state_tree.rs`), and the
comparison of the previous root with the stored one, which the verifier makes
on the chain (`FigaroBatchVerifier.settleBatch`, `StateRootMismatch`).
Nothing about keccak is assumed (`FigaroKeccak.lean`): the disjuncts name the
inputs among a finite list the lemma's statement gives. The zero disjunct is
there because the tree writes the zero word for an empty subtree: a leaf whose
hash were zero would share its root with the empty tree.

THE MODEL, read from `prover/lib/src/state_tree.rs` whole:

* `leafHash`: `keccak256(0x00 ‖ path ‖ value_hash)` — `:28`.
  `nodeHash`: `keccak256(0x01 ‖ left ‖ right)` — `:36`. Both 65 bytes; the
  first byte separates them. `leafIn` and `nodeIn` are the two inputs.
* `bit`: bit `d` of a path, bit 0 the most significant — `:45`.
* `T`: the root as the module comment defines it (`:4`-`:8`): the empty set
  is the zero word, a set of one leaf is that leaf's hash, a larger set is the
  node over its two halves split by bit `d`. `TIn` lists the input of each
  hash `T` computes.
* `Summary`, `combine` (`:57`-`:82`): two empty siblings are empty, a lone
  leaf beside an empty sibling RISES unchanged, anything else is a node.
  `combineIns` is the input of the hash `combine` computes, where it computes
  one.
* `summarize` (`:85`), `root` (`:100`): `T` as a summary, split by bit `d`.
  The code splits a sorted slice at `partition_point`; the model filters by
  the bit, which selects the same leaves when the slice is sorted by path.
* `walk` (`:170`-`:236`) with `split` (`:240`-`:252`): the descent. The
  items are `ProofItem` (`:107`): Empty, Leaf, Node, Descend. A Descend at
  depth 256 is refused (`:230`). The code's `prefix` word with bit `d` set
  for the right child (`:247`-`:248`) is the list of the position's bits.
  GHOST OUTPUT: the model's `walk` returns, beside the two summaries and the
  items left, the inputs of the hashes it computes for the previous root.
  The code computes no such list. Nothing in the model reads it but the
  lemma, and it changes no other output.
* `roots` (`:260`): the order check, the removed-leaf check, the descent
  from depth 0 and the refusal of an unconsumed proof. The previous-root
  check is the verifier's, on the chain (`FigaroBatchVerifier.settleBatch`).

TWO PLACES THE MODEL REFUSES WHERE THE CODE WOULD PANIC. With two or more
witnessed paths at depth 256 (`:234`) and in `summarize` with two or more
leaves at depth 256, the code reads bit 256 and indexes past the 32 bytes.
Strictly increasing paths never get there, since two distinct paths differ
in a bit below 256. The model refuses there (and gives `summarize` a fixed
node) so every definition is total.

The state tree's Rust tests (`prover/lib/tests/state_tree.rs`) tie the code
to its own reference (`root`, `prove`); no vector runs in Lean, and this file
proves a property of the model, transcribed by hand, not of the compiled
guest. No lemma proves completeness: that `verifyAndUpdate` accepts an honest
witness. A model that refused every witness would satisfy `state_tree_update`;
the Rust tests hold acceptance for the code.
-/

section StateTree

variable (keccak : List UInt8 → Word)

/-- A leaf: its path and its value hash. -/
abbrev Leaf := Word × Word

/-- A leaf's 65-byte input, `0x00 ‖ path ‖ value_hash`. -/
def leafIn (q : Leaf) : List UInt8 := (0 : UInt8) :: (q.1.bytes ++ q.2.bytes)

/-- A node's 65-byte input, `0x01 ‖ left ‖ right`. -/
def nodeIn (l r : Word) : List UInt8 := (1 : UInt8) :: (l.bytes ++ r.bytes)

/-- `leaf_hash` (`state_tree.rs:28`). -/
def leafHash (q : Leaf) : Word := keccak (leafIn q)

/-- `node_hash` (`state_tree.rs:36`). -/
def nodeHash (l r : Word) : Word := keccak (nodeIn l r)

/-- `bit` (`state_tree.rs:45`): bit `d` of a path, bit 0 the most significant. -/
def bit (p : Word) (d : Nat) : Bool :=
  ((p.bytes.getD (d / 8) 0) >>> (7 - d % 8).toUInt8) &&& 1 == 1

/-- The path agrees with the position `pre` (its first `pre.length` bits). -/
def OnPos (p : Word) (pre : List Bool) : Prop := (List.range pre.length).map (bit p) = pre

instance (p : Word) (pre : List Bool) : Decidable (OnPos p pre) :=
  inferInstanceAs (Decidable (_ = _))

/-- The leaves of `L` whose bit `d` is `c`: `c = false` the left half. -/
def part (c : Bool) (d : Nat) (L : List Leaf) : List Leaf := L.filter (fun q => bit q.1 d == c)

/-- `T` (`state_tree.rs:4`-`:8`), the root's definition. -/
def T : List Leaf → Nat → Word
  | [], _ => Word.zero
  | [q], _ => leafHash keccak q
  | y1 :: y2 :: r, d =>
    if _ : d < 256 then
      nodeHash keccak (T (part false d (y1 :: y2 :: r)) (d + 1)) (T (part true d (y1 :: y2 :: r)) (d + 1))
    else nodeHash keccak Word.zero Word.zero
termination_by _ d => 256 - d

/-- The input of each hash `T` computes. -/
def TIn : List Leaf → Nat → List (List UInt8)
  | [], _ => []
  | [q], _ => [leafIn q]
  | y1 :: y2 :: r, d =>
    if _ : d < 256 then
      nodeIn (T keccak (part false d (y1 :: y2 :: r)) (d + 1)) (T keccak (part true d (y1 :: y2 :: r)) (d + 1)) ::
        (TIn (part false d (y1 :: y2 :: r)) (d + 1) ++ TIn (part true d (y1 :: y2 :: r)) (d + 1))
    else [nodeIn Word.zero Word.zero]
termination_by _ d => 256 - d

/-- `Summary` (`state_tree.rs:57`). -/
inductive Summary where
  | empty
  | one (h : Word)
  | node (h : Word)
deriving DecidableEq

def Summary.hash : Summary → Word
  | .empty => Word.zero
  | .one h => h
  | .node h => h

/-- `Summary::combine` (`state_tree.rs:72`): the lone leaf rises. -/
def combine : Summary → Summary → Summary
  | .empty, .empty => .empty
  | .empty, .one h => .one h
  | .one h, .empty => .one h
  | l, r => .node (nodeHash keccak l.hash r.hash)

/-- The input of the hash `combine` computes: none where it carries a summary up. -/
def combineIns : Summary → Summary → List (List UInt8)
  | .empty, .empty => []
  | .empty, .one _ => []
  | .one _, .empty => []
  | l, r => [nodeIn l.hash r.hash]

/-- `summarize` (`state_tree.rs:85`). -/
def summarize : List Leaf → Nat → Summary
  | [], _ => .empty
  | [q], _ => .one (leafHash keccak q)
  | y1 :: y2 :: r, d =>
    if _ : d < 256 then
      combine keccak (summarize (part false d (y1 :: y2 :: r)) (d + 1))
        (summarize (part true d (y1 :: y2 :: r)) (d + 1))
    else .node (nodeHash keccak Word.zero Word.zero)
termination_by _ d => 256 - d

/-- `root` (`state_tree.rs:100`). -/
def root (S : List Leaf) : Word := (summarize keccak S 0).hash

/-- `T` as the summary of its set, by the set's size. -/
def sumT (L : List Leaf) (d : Nat) : Summary :=
  match L with
  | [] => .empty
  | [q] => .one (leafHash keccak q)
  | _ :: _ :: _ => .node (T keccak L d)

/-- `ProofItem` (`state_tree.rs:107`). -/
inductive ProofItem where
  | empty
  | leaf (path valueHash : Word)
  | node (h : Word)
  | descend

/-- `WitnessedLeaf` (`state_tree.rs:121`). -/
structure WL where
  path : Word
  before : Option Word
  after : Option Word

/-- `TreeError` (`state_tree.rs:129`). -/
inductive TreeError where
  | entriesNotStrictlyIncreasing
  | leafRemoved
  | presentLeafClaimedAbsent
  | absenceProofForPresentEntry
  | leafOffPosition
  | valueMismatch
  | nodeAtWitnessedPosition
  | descendWithoutWitnessedPath
  | descendPastLastBit
  | proofTooShort
  | proofNotConsumed
  | previousRootMismatch

/-- Path order, as `B256`'s byte order. -/
def Word.ltB (a b : Word) : Bool := decide (a.bytes < b.bytes)

/-- The two-leaf slice sorted by path (`state_tree.rs:223`-`:224`). -/
def sortPair (a b : Leaf) : List Leaf := if Word.ltB b.1 a.1 then [b, a] else [a, b]

/-- The witnessed leaves on side `c` of bit `d` (`state_tree.rs:246`). -/
def wpart (c : Bool) (d : Nat) (w : List WL) : List WL := w.filter (fun x => bit x.path d == c)

/-- The before summary, the after summary, the GHOST list of the inputs hashed
for the before summary, and the items not consumed. -/
abbrev Step := Except TreeError (Summary × Summary × List (List UInt8) × List ProofItem)

/-- `split` (`state_tree.rs:240`): the left half, then the right half on the
items the left one left, combined. -/
def splitWith (left right : List ProofItem → Step) (items : List ProofItem) : Step :=
  match left items with
  | .error e => .error e
  | .ok (lb, la, li, r1) =>
    match right r1 with
    | .error e => .error e
    | .ok (rb, ra, ri, r2) =>
      .ok (combine keccak lb rb, combine keccak la ra, li ++ ri ++ combineIns lb rb, r2)

/-- `walk` (`state_tree.rs:170`): the (before, after) summaries of the
subtree at depth `d`, position `pre`, its witnessed leaves `w`, the ghost
inputs, and the items not consumed. -/
def walk : List WL → Nat → List Bool → List ProofItem → Step
  | [], _, pre, items =>
    match items with
    | [] => .error .proofTooShort
    | .empty :: rest => .ok (.empty, .empty, [], rest)
    | .leaf p v :: rest =>
      if OnPos p pre then
        .ok (.one (leafHash keccak (p, v)), .one (leafHash keccak (p, v)), [leafIn (p, v)], rest)
      else .error .leafOffPosition
    | .node h :: rest => .ok (.node h, .node h, [], rest)
    | .descend :: _ => .error .descendWithoutWitnessedPath
  | [x], d, pre, items =>
    match items with
    | [] => .error .proofTooShort
    | .empty :: rest =>
      if x.before.isSome then .error .absenceProofForPresentEntry
      else
        .ok (.empty, (match x.after with
          | none => .empty
          | some v => .one (leafHash keccak (x.path, v))), [], rest)
    | .leaf p v :: rest =>
      if p = x.path then
        match x.before with
        | none => .error .presentLeafClaimedAbsent
        | some bv =>
          if bv ≠ v then .error .valueMismatch
          else
            match x.after with
            | none => .error .leafRemoved
            | some av =>
              .ok (.one (leafHash keccak (x.path, bv)), .one (leafHash keccak (x.path, av)),
                [leafIn (x.path, bv)], rest)
      else if ¬ OnPos p pre then .error .leafOffPosition
      else if x.before.isSome then .error .absenceProofForPresentEntry
      else
        match x.after with
        | none => .ok (.one (leafHash keccak (p, v)), .one (leafHash keccak (p, v)), [leafIn (p, v)], rest)
        | some av =>
          .ok (.one (leafHash keccak (p, v)), summarize keccak (sortPair (p, v) (x.path, av)) d,
            [leafIn (p, v)], rest)
    | .descend :: rest =>
      if _ : d < 256 then
        splitWith keccak (fun its => walk (wpart false d [x]) (d + 1) (pre ++ [false]) its)
          (fun its => walk (wpart true d [x]) (d + 1) (pre ++ [true]) its) rest
      else .error .descendPastLastBit
    | .node _ :: _ => .error .nodeAtWitnessedPosition
  | x :: y :: t, d, pre, items =>
    if _ : d < 256 then
      splitWith keccak (fun its => walk (wpart false d (x :: y :: t)) (d + 1) (pre ++ [false]) its)
        (fun its => walk (wpart true d (x :: y :: t)) (d + 1) (pre ++ [true]) its) items
    else .error .descendPastLastBit
termination_by _ d _ _ => 256 - d

/-- The witnessed paths strictly increase (`state_tree.rs:261`). -/
def strictlyIncreasing : List WL → Bool
  | x :: y :: t => Word.ltB x.path y.path && strictlyIncreasing (y :: t)
  | _ => true

/-- `roots` (`state_tree.rs:260`). -/
def roots (w : List WL) (proof : List ProofItem) : Except TreeError (Word × Word) :=
  if !strictlyIncreasing w then .error .entriesNotStrictlyIncreasing
  else if w.any (fun x => x.before.isSome && x.after.isNone) then .error .leafRemoved
  else
    match walk keccak w 0 [] proof with
    | .error e => .error e
    | .ok (b, a, _, rest) => if rest.isEmpty then .ok (b.hash, a.hash) else .error .proofNotConsumed

/-- `roots`, then the previous-root comparison the verifier makes on the chain
(`FigaroBatchVerifier.settleBatch`, `StateRootMismatch`). -/
def verifyAndUpdate (prev : Word) (w : List WL) (proof : List ProofItem) : Except TreeError Word :=
  match roots keccak w proof with
  | .error e => .error e
  | .ok (before, after) => if before ≠ prev then .error .previousRootMismatch else .ok after

/-- The inputs the descent from the root hashes for the previous root: the
ghost list `walk` returns. -/
def beforeInputs (w : List WL) (proof : List ProofItem) : List (List UInt8) :=
  match walk keccak w 0 [] proof with
  | .ok (_, _, ins, _) => ins
  | .error _ => []

/-- The leaves on a position. -/
def AtPos (pre : List Bool) (L : List Leaf) : Prop := ∀ y ∈ L, OnPos y.1 pre

/-- `La` is `Lb` updated by the batch's writes: a leaf of `La` is a write
`(path, after)`, or a leaf of `Lb` at a path the batch does not write. -/
def Updated (w : List WL) (Lb La : List Leaf) : Prop :=
  ∀ y : Leaf, y ∈ La ↔
    ((∃ x ∈ w, x.path = y.1 ∧ x.after = some y.2) ∨ (y ∈ Lb ∧ ∀ x ∈ w, x.path = y.1 → x.after = none))

def Summary.rank : Summary → Nat
  | .empty => 0
  | .one _ => 1
  | .node _ => 2

/-! ### Plain facts: positions, lists, shapes -/

theorem onPos_nil (p : Word) : OnPos p [] := by simp [OnPos]

theorem onPos_snoc {p : Word} {pre : List Bool} {c : Bool} :
    OnPos p (pre ++ [c]) ↔ OnPos p pre ∧ bit p pre.length = c := by
  unfold OnPos
  rw [List.length_append, List.length_singleton, List.range_succ, List.map_append]
  constructor
  · intro h
    have := List.append_inj h (by simp)
    simp only [List.map_cons, List.map_nil, List.cons.injEq, and_true] at this
    exact this
  · rintro ⟨h1, h2⟩
    rw [h1]; simp [h2]

theorem list_shape {α : Type} (L : List α) : L = [] ∨ (∃ q, L = [q]) ∨ ∃ a b r, L = a :: b :: r := by
  match L with
  | [] => exact Or.inl rfl
  | [q] => exact Or.inr (Or.inl ⟨q, rfl⟩)
  | a :: b :: r => exact Or.inr (Or.inr ⟨a, b, r, rfl⟩)

theorem nodup_part {L : List Leaf} (h : L.Nodup) (c : Bool) (d : Nat) : (part c d L).Nodup :=
  List.Pairwise.filter _ h

theorem mem_part {y : Leaf} {c : Bool} {d : Nat} {L : List Leaf} :
    y ∈ part c d L ↔ y ∈ L ∧ bit y.1 d = c := by
  simp [part]

theorem mem_wpart {x : WL} {c : Bool} {d : Nat} {w : List WL} :
    x ∈ wpart c d w ↔ x ∈ w ∧ bit x.path d = c := by
  simp [wpart]

/-- Two duplicate-free lists with the same members have the same shape. -/
theorem nodup_shape {L L' : List Leaf} (hL : L.Nodup) (hL' : L'.Nodup) (hm : ∀ y, y ∈ L ↔ y ∈ L') :
    (L = [] ∧ L' = []) ∨ (∃ q, L = [q] ∧ L' = [q]) ∨
      ((∃ a b r, L = a :: b :: r) ∧ (∃ a b r, L' = a :: b :: r)) := by
  rcases list_shape L with rfl | ⟨q, rfl⟩ | ⟨a, b, r, rfl⟩ <;>
  rcases list_shape L' with rfl | ⟨q', rfl⟩ | ⟨a', b', r', rfl⟩
  · exact Or.inl ⟨rfl, rfl⟩
  · exact absurd ((hm q').2 (by simp)) (by simp)
  · exact absurd ((hm a').2 (by simp)) (by simp)
  · exact absurd ((hm q).1 (by simp)) (by simp)
  · have := (hm q).1 (by simp); simp at this; subst this; exact Or.inr (Or.inl ⟨q, rfl, rfl⟩)
  · have ha := (hm a').2 (by simp); have hb := (hm b').2 (by simp)
    simp at ha hb; subst ha; subst hb
    exact absurd (by simp) (List.nodup_cons.1 hL').1
  · exact absurd ((hm a).1 (by simp)) (by simp)
  · have ha := (hm a).1 (by simp); have hb := (hm b).1 (by simp)
    simp at ha hb; subst ha; subst hb
    exact absurd (by simp) (List.nodup_cons.1 hL).1
  · exact Or.inr (Or.inr ⟨⟨a, b, r, rfl⟩, ⟨a', b', r', rfl⟩⟩)

/-- When the left half is empty the right half is everything. -/
theorem part_false_nil {L : List Leaf} {d : Nat} (h : part false d L = []) : part true d L = L := by
  unfold part at *
  rw [List.filter_eq_nil_iff] at h
  rw [List.filter_eq_self]
  intro a ha
  have := h a ha
  revert this; cases bit a.1 d <;> simp

theorem part_true_nil {L : List Leaf} {d : Nat} (h : part true d L = []) : part false d L = L := by
  unfold part at *
  rw [List.filter_eq_nil_iff] at h
  rw [List.filter_eq_self]
  intro a ha
  have := h a ha
  revert this; cases bit a.1 d <;> simp

/-! ### T, its summary, and `summarize` -/

theorem T_two (y1 y2 : Leaf) (r : List Leaf) (d : Nat) :
    ∃ a c, T keccak (y1 :: y2 :: r) d = nodeHash keccak a c := by
  rw [T]; split
  · exact ⟨_, _, rfl⟩
  · exact ⟨_, _, rfl⟩

theorem sumT_hash (L : List Leaf) (d : Nat) : (sumT keccak L d).hash = T keccak L d := by
  rcases list_shape L with rfl | ⟨q, rfl⟩ | ⟨a, b, r, rfl⟩ <;> simp [sumT, Summary.hash, T]

/-- Where neither half is a lone leaf beside an empty one, the halves
combine into a node. -/
theorem combine_node {l r : Summary}
    (h1 : ¬ (l = .empty ∧ r = .empty)) (h2 : ∀ h, ¬ (l = .empty ∧ r = .one h))
    (h3 : ∀ h, ¬ (l = .one h ∧ r = .empty)) :
    combine keccak l r = .node (nodeHash keccak l.hash r.hash) := by
  cases l <;> cases r <;> simp_all [combine]

/-- THE RISE, as the code's `combine` and the definition `T` agree on it: a
set of two or more leaves is the node over its halves' summaries. -/
theorem combine_parts (y1 y2 : Leaf) (r : List Leaf) (d e : Nat) :
    combine keccak (sumT keccak (part false d (y1 :: y2 :: r)) e) (sumT keccak (part true d (y1 :: y2 :: r)) e)
      = .node (nodeHash keccak (T keccak (part false d (y1 :: y2 :: r)) e) (T keccak (part true d (y1 :: y2 :: r)) e)) := by
  rw [← sumT_hash, ← sumT_hash]
  apply combine_node
  · intro ⟨hl, hr⟩
    have hl' : part false d (y1 :: y2 :: r) = [] := by
      rcases list_shape (part false d (y1 :: y2 :: r)) with h | ⟨q, h⟩ | ⟨a, b, s, h⟩ <;>
        rw [h] at hl ⊢ <;> simp [sumT] at hl
    have := part_false_nil hl'
    rw [this] at hr; simp [sumT] at hr
  · intro h ⟨hl, hr⟩
    have hl' : part false d (y1 :: y2 :: r) = [] := by
      rcases list_shape (part false d (y1 :: y2 :: r)) with h | ⟨q, h⟩ | ⟨a, b, s, h⟩ <;>
        rw [h] at hl ⊢ <;> simp [sumT] at hl
    have := part_false_nil hl'
    rw [this] at hr; simp [sumT] at hr
  · intro h ⟨hl, hr⟩
    have hr' : part true d (y1 :: y2 :: r) = [] := by
      rcases list_shape (part true d (y1 :: y2 :: r)) with h | ⟨q, h⟩ | ⟨a, b, s, h⟩ <;>
        rw [h] at hr ⊢ <;> simp [sumT] at hr
    have := part_true_nil hr'
    rw [this] at hl; simp [sumT] at hl

/-- The code's `summarize` is the definition's `T`. -/
theorem summarize_eq_sumT : ∀ (L : List Leaf) (d : Nat), summarize keccak L d = sumT keccak L d
  | [], d => by simp [summarize, sumT]
  | [q], d => by simp [summarize, sumT]
  | y1 :: y2 :: r, d => by
    rw [summarize]
    split
    · rename_i hd
      rw [summarize_eq_sumT (part false d (y1 :: y2 :: r)) (d + 1),
        summarize_eq_sumT (part true d (y1 :: y2 :: r)) (d + 1), combine_parts]
      simp only [sumT]; rw [T, dif_pos hd]
    · rename_i hd
      simp only [sumT]; rw [T, dif_neg hd]
termination_by _ d => 256 - d

theorem sumT_unfold (L : List Leaf) {d : Nat} (hd : d < 256) :
    sumT keccak L d = combine keccak (sumT keccak (part false d L) (d + 1)) (sumT keccak (part true d L) (d + 1)) := by
  rcases list_shape L with rfl | ⟨q, rfl⟩ | ⟨a, b, r, rfl⟩
  · simp [sumT, part, combine]
  · simp only [part, List.filter]
    cases bit q.1 d <;> simp [sumT, combine]
  · rw [combine_parts]; simp only [sumT]; rw [T, dif_pos hd]

/-- `T` depends on the set of leaves alone. -/
theorem T_ext : ∀ (L L' : List Leaf) (d : Nat), L.Nodup → L'.Nodup → (∀ y, y ∈ L ↔ y ∈ L') →
    T keccak L d = T keccak L' d
  | L, L', d, hL, hL', hm => by
    rcases nodup_shape hL hL' hm with ⟨rfl, rfl⟩ | ⟨q, rfl, rfl⟩ | ⟨⟨a, b, r, rfl⟩, ⟨a', b', r', rfl⟩⟩
    · rfl
    · rfl
    · rw [T, T]
      split
      · rename_i hd
        have hpart : ∀ c, ∀ y, y ∈ part c d (a :: b :: r) ↔ y ∈ part c d (a' :: b' :: r') := by
          intro c y; rw [mem_part, mem_part, hm y]
        rw [T_ext (part false d _) (part false d _) (d + 1) (nodup_part hL _ _) (nodup_part hL' _ _)
            (hpart false),
          T_ext (part true d _) (part true d _) (d + 1) (nodup_part hL _ _) (nodup_part hL' _ _)
            (hpart true)]
      · rfl
termination_by _ _ d => 256 - d

theorem sumT_ext {L L' : List Leaf} (d : Nat) (hL : L.Nodup) (hL' : L'.Nodup) (hm : ∀ y, y ∈ L ↔ y ∈ L') :
    sumT keccak L d = sumT keccak L' d := by
  rcases nodup_shape hL hL' hm with ⟨rfl, rfl⟩ | ⟨q, rfl, rfl⟩ | ⟨⟨a, b, r, rfl⟩, ⟨a', b', r', rfl⟩⟩
  · rfl
  · rfl
  · simp only [sumT]; rw [T_ext keccak _ _ d hL hL' hm]



/-! ### The inputs `T` and `combine` hash -/

/-- Where `combine` makes a node, its input is the one `combineIns` names. -/
theorem combineIns_of_node {l r : Summary} {x : Word} (h : combine keccak l r = .node x) :
    combineIns l r = [nodeIn l.hash r.hash] := by
  cases l <;> cases r <;> simp_all [combine, combineIns]

theorem T_two_in (y1 y2 : Leaf) (r : List Leaf) (d : Nat) :
    ∃ u v, T keccak (y1 :: y2 :: r) d = nodeHash keccak u v ∧ nodeIn u v ∈ TIn keccak (y1 :: y2 :: r) d := by
  by_cases hd : d < 256
  · exact ⟨T keccak (part false d (y1 :: y2 :: r)) (d + 1), T keccak (part true d (y1 :: y2 :: r)) (d + 1),
      by rw [T, dif_pos hd], by rw [TIn, dif_pos hd]; simp⟩
  · exact ⟨Word.zero, Word.zero, by rw [T, dif_neg hd], by rw [TIn, dif_neg hd]; simp⟩

/-- A half's inputs are among the whole's. -/
theorem TIn_part (L : List Leaf) {d : Nat} (hd : d < 256) (c : Bool) :
    ∀ x ∈ TIn keccak (part c d L) (d + 1), x ∈ TIn keccak L d := by
  rcases list_shape L with rfl | ⟨q, rfl⟩ | ⟨a, b, r, rfl⟩
  · simp [part, TIn]
  · cases c <;> cases hb : bit q.1 d <;> simp [part, hb, TIn]
  · intro x hx
    rw [TIn, dif_pos hd]
    cases c
    · exact List.mem_cons_of_mem _ (List.mem_append_left _ hx)
    · exact List.mem_cons_of_mem _ (List.mem_append_right _ hx)

/-- The input of the node over the two halves is among the whole's. -/
theorem combineIns_sumT_parts (L : List Leaf) {d : Nat} (hd : d < 256) :
    ∀ x ∈ combineIns (sumT keccak (part false d L) (d + 1)) (sumT keccak (part true d L) (d + 1)),
      x ∈ TIn keccak L d := by
  rcases list_shape L with rfl | ⟨q, rfl⟩ | ⟨a, b, r, rfl⟩
  · simp [part, sumT, combineIns]
  · cases hb : bit q.1 d <;> simp [part, hb, sumT, combineIns]
  · rw [combineIns_of_node keccak (combine_parts keccak a b r d (d + 1)), sumT_hash, sumT_hash]
    intro x hx
    rw [TIn, dif_pos hd]
    simp only [List.mem_singleton] at hx
    subst hx
    simp

/-! ### Where keccak enters -/

/-- keccak sends no two different inputs of `U` to one word, and no input of
`U` to the zero word. A lemma takes it for its own finite `U` only. -/
def GoodOn (keccak : List UInt8 → Word) (U : List (List UInt8)) : Prop :=
  (∀ x y, x ∈ U → y ∈ U → keccak x = keccak y → x = y) ∧ ∀ x, x ∈ U → keccak x ≠ Word.zero

/-- On a finite list of inputs keccak is good, or the list holds a collision,
or an input that hashes to zero. -/
theorem goodOn_or (U : List (List UInt8)) :
    GoodOn keccak U ∨ CollisionIn keccak U ∨ ZeroIn keccak U := by
  by_cases hc : CollisionIn keccak U
  · exact Or.inr (Or.inl hc)
  by_cases hz : ZeroIn keccak U
  · exact Or.inr (Or.inr hz)
  refine Or.inl ⟨fun x y hx hy he => ?_, fun x hx he => hz ⟨x, hx, he⟩⟩
  by_cases hxy : x = y
  · exact hxy
  · exact absurd ⟨x, y, hx, hy, hxy, he⟩ hc

/-- What a summary the descent computes can be, its leaf's input among `U`. -/
def WForm (U : List (List UInt8)) (pre : List Bool) (s : Summary) : Prop :=
  s = .empty ∨ (∃ q : Leaf, s = .one (leafHash keccak q) ∧ OnPos q.1 pre ∧ leafIn q ∈ U) ∨ ∃ h, s = .node h

/-- What a summary of a set of leaves on a position can be, its input among `U`. -/
def TForm (U : List (List UInt8)) (pre : List Bool) (s : Summary) : Prop :=
  s = .empty ∨ (∃ q : Leaf, s = .one (leafHash keccak q) ∧ OnPos q.1 pre ∧ leafIn q ∈ U) ∨
    ∃ a c, s = .node (nodeHash keccak a c) ∧ nodeIn a c ∈ U

theorem WForm.mono {U V : List (List UInt8)} {pre : List Bool} {s : Summary}
    (h : WForm keccak U pre s) (hs : ∀ x, x ∈ U → x ∈ V) : WForm keccak V pre s := by
  rcases h with h | ⟨q, h1, h2, h3⟩ | ⟨a, h1⟩
  · exact Or.inl h
  · exact Or.inr (Or.inl ⟨q, h1, h2, hs _ h3⟩)
  · exact Or.inr (Or.inr ⟨a, h1⟩)

theorem TForm.mono {U V : List (List UInt8)} {pre : List Bool} {s : Summary}
    (h : TForm keccak U pre s) (hs : ∀ x, x ∈ U → x ∈ V) : TForm keccak V pre s := by
  rcases h with h | ⟨q, h1, h2, h3⟩ | ⟨a, c, h1, h2⟩
  · exact Or.inl h
  · exact Or.inr (Or.inl ⟨q, h1, h2, hs _ h3⟩)
  · exact Or.inr (Or.inr ⟨a, c, h1, hs _ h2⟩)

theorem sumT_tform {pre : List Bool} {L : List Leaf} (d : Nat) (h : AtPos pre L) :
    TForm keccak (TIn keccak L d) pre (sumT keccak L d) := by
  rcases list_shape L with rfl | ⟨q, rfl⟩ | ⟨a, b, r, rfl⟩
  · exact Or.inl rfl
  · exact Or.inr (Or.inl ⟨q, rfl, h q (by simp), by simp [TIn]⟩)
  · obtain ⟨u, v, hT, hin⟩ := T_two_in keccak a b r d
    exact Or.inr (Or.inr ⟨u, v, by simp only [sumT]; rw [hT], hin⟩)

section Hash

variable {keccak} {U : List (List UInt8)}

theorem leafHash_eq_iff (hU : GoodOn keccak U) {q q' : Leaf} (hq : leafIn q ∈ U) (hq' : leafIn q' ∈ U) :
    leafHash keccak q = leafHash keccak q' ↔ q = q' := by
  constructor
  · intro h
    have h1 := hU.1 _ _ hq hq' h
    simp only [leafIn, List.cons.injEq, true_and] at h1
    obtain ⟨a, b⟩ := Word.append_inj h1
    exact Prod.ext a b
  · intro h; rw [h]

theorem nodeHash_eq_iff (hU : GoodOn keccak U) {a b c e : Word} (h1 : nodeIn a b ∈ U) (h2 : nodeIn c e ∈ U) :
    nodeHash keccak a b = nodeHash keccak c e ↔ a = c ∧ b = e := by
  constructor
  · intro h
    have h3 := hU.1 _ _ h1 h2 h
    simp only [nodeIn, List.cons.injEq, true_and] at h3
    exact Word.append_inj h3
  · rintro ⟨rfl, rfl⟩; rfl

theorem leafHash_eq_nodeHash (hU : GoodOn keccak U) {q : Leaf} {a b : Word} (h1 : leafIn q ∈ U)
    (h2 : nodeIn a b ∈ U) : leafHash keccak q = nodeHash keccak a b ↔ False := by
  constructor
  · intro h
    have h3 := hU.1 _ _ h1 h2 h
    simp [leafIn, nodeIn] at h3
  · exact False.elim

theorem nodeHash_eq_leafHash (hU : GoodOn keccak U) {q : Leaf} {a b : Word} (h1 : nodeIn a b ∈ U)
    (h2 : leafIn q ∈ U) : nodeHash keccak a b = leafHash keccak q ↔ False :=
  ⟨fun h => (leafHash_eq_nodeHash hU h2 h1).1 h.symm, False.elim⟩

theorem leafHash_eq_zero (hU : GoodOn keccak U) {q : Leaf} (h : leafIn q ∈ U) :
    leafHash keccak q = Word.zero ↔ False := ⟨hU.2 _ h, False.elim⟩

theorem zero_eq_leafHash (hU : GoodOn keccak U) {q : Leaf} (h : leafIn q ∈ U) :
    Word.zero = leafHash keccak q ↔ False := ⟨fun e => hU.2 _ h e.symm, False.elim⟩

theorem nodeHash_eq_zero (hU : GoodOn keccak U) {a b : Word} (h : nodeIn a b ∈ U) :
    nodeHash keccak a b = Word.zero ↔ False := ⟨hU.2 _ h, False.elim⟩

theorem zero_eq_nodeHash (hU : GoodOn keccak U) {a b : Word} (h : nodeIn a b ∈ U) :
    Word.zero = nodeHash keccak a b ↔ False := ⟨fun e => hU.2 _ h e.symm, False.elim⟩

theorem sumT_hash_zero (hU : GoodOn keccak U) {L : List Leaf} {d : Nat}
    (hT : ∀ x ∈ TIn keccak L d, x ∈ U) (h : (sumT keccak L d).hash = Word.zero) : L = [] := by
  rcases list_shape L with rfl | ⟨q, rfl⟩ | ⟨a, b, r, rfl⟩
  · rfl
  · simp only [sumT, Summary.hash] at h
    exact absurd h (hU.2 _ (hT _ (by simp [TIn])))
  · simp only [sumT, Summary.hash] at h
    obtain ⟨u, v, hTe, hin⟩ := T_two_in keccak a b r d
    rw [hTe] at h; exact absurd h (hU.2 _ (hT _ hin))

theorem sumT_hash_leaf (hU : GoodOn keccak U) {L : List Leaf} {d : Nat}
    (hT : ∀ x ∈ TIn keccak L d, x ∈ U) {q : Leaf} (hq : leafIn q ∈ U)
    (h : (sumT keccak L d).hash = leafHash keccak q) : L = [q] := by
  rcases list_shape L with rfl | ⟨q', rfl⟩ | ⟨a, b, r, rfl⟩
  · simp only [sumT, Summary.hash] at h; exact ((zero_eq_leafHash hU hq).1 h).elim
  · simp only [sumT, Summary.hash] at h
    rw [(leafHash_eq_iff hU (hT _ (by simp [TIn])) hq).1 h]
  · simp only [sumT, Summary.hash] at h
    obtain ⟨u, v, hTe, hin⟩ := T_two_in keccak a b r d
    rw [hTe] at h; exact ((nodeHash_eq_leafHash hU (hT _ hin) hq).1 h).elim

/-- The children's hashes from the parent's: a node digest opens into its
two children; a risen lone leaf opens on the side its path lies on. -/
theorem split_hashes (hU : GoodOn keccak U)
    {p0 p1 : List Bool} (hdisj : ∀ p, OnPos p p0 → OnPos p p1 → False)
    {lb rb lt rt : Summary} (hlb : WForm keccak U p0 lb) (hrb : WForm keccak U p1 rb)
    (hlt : TForm keccak U p0 lt) (hrt : TForm keccak U p1 rt)
    (hcw : ∀ x ∈ combineIns lb rb, x ∈ U) (hct : ∀ x ∈ combineIns lt rt, x ∈ U)
    (heq : (combine keccak lb rb).hash = (combine keccak lt rt).hash) :
    lb.hash = lt.hash ∧ rb.hash = rt.hash := by
  rcases hlb with rfl | ⟨q1, rfl, hq1, hq1U⟩ | ⟨h1, rfl⟩ <;>
  rcases hrb with rfl | ⟨q2, rfl, hq2, hq2U⟩ | ⟨h2, rfl⟩ <;>
  rcases hlt with rfl | ⟨q3, rfl, hq3, hq3U⟩ | ⟨a3, c3, rfl, hn3U⟩ <;>
  rcases hrt with rfl | ⟨q4, rfl, hq4, hq4U⟩ | ⟨a4, c4, rfl, hn4U⟩ <;>
  (try simp only [combineIns, Summary.hash, List.mem_singleton, List.mem_nil_iff, false_implies,
    implies_true, forall_eq, forall_eq'] at hcw hct) <;>
  simp (disch := assumption) [combine, Summary.hash, leafHash_eq_iff hU, nodeHash_eq_iff hU,
    leafHash_eq_nodeHash hU, nodeHash_eq_leafHash hU, leafHash_eq_zero hU, zero_eq_leafHash hU,
    nodeHash_eq_zero hU, zero_eq_nodeHash hU] at heq ⊢ <;>
  first
    | exact heq
    | (subst heq; exact hdisj _ hq3 hq2)
    | (subst heq; exact hdisj _ hq1 hq4)
    | skip

/-- A child masqueraded by a `Node` item where the set holds one leaf or
none: the parent's hash catches it unless the sibling holds a leaf, and then
the masquerade is harmless before and after the batch. -/
theorem masq_left (hU : GoodOn keccak U)
    {p0 p1 : List Bool} {lb lt rt ra : Summary}
    (hm : lb = lt ∨ ∃ h, lb = .node h) (hh : lb.hash = lt.hash)
    (hlt : TForm keccak U p0 lt) (hrt : TForm keccak U p1 rt)
    (hrank : rt.rank ≤ ra.rank)
    (hcw : ∀ x ∈ combineIns lb rt, x ∈ U) (hct : ∀ x ∈ combineIns lt rt, x ∈ U)
    (heq : (combine keccak lb rt).hash = (combine keccak lt rt).hash) :
    combine keccak lb rt = combine keccak lt rt ∧ combine keccak lb ra = combine keccak lt ra := by
  rcases hm with rfl | ⟨h, rfl⟩
  · exact ⟨rfl, rfl⟩
  rcases hlt with rfl | ⟨q3, rfl, _, hq3U⟩ | ⟨a3, c3, rfl, hn3U⟩ <;>
  rcases hrt with rfl | ⟨q4, rfl, _, hq4U⟩ | ⟨a4, c4, rfl, hn4U⟩ <;>
  cases ra <;>
  (try simp only [combineIns, Summary.hash, List.mem_singleton, List.mem_nil_iff, false_implies,
    implies_true, forall_eq, forall_eq'] at hcw hct) <;>
  simp (disch := assumption) [combine, Summary.hash, Summary.rank, leafHash_eq_iff hU,
    nodeHash_eq_iff hU, leafHash_eq_nodeHash hU, nodeHash_eq_leafHash hU, leafHash_eq_zero hU,
    zero_eq_leafHash hU, nodeHash_eq_zero hU, zero_eq_nodeHash hU] at hh heq hrank ⊢ <;>
  simp_all

theorem masq_right (hU : GoodOn keccak U)
    {p0 p1 : List Bool} {rb rt lt la : Summary}
    (hm : rb = rt ∨ ∃ h, rb = .node h) (hh : rb.hash = rt.hash)
    (hlt : TForm keccak U p0 lt) (hrt : TForm keccak U p1 rt)
    (hrank : lt.rank ≤ la.rank)
    (hcw : ∀ x ∈ combineIns lt rb, x ∈ U) (hct : ∀ x ∈ combineIns lt rt, x ∈ U)
    (heq : (combine keccak lt rb).hash = (combine keccak lt rt).hash) :
    combine keccak lt rb = combine keccak lt rt ∧ combine keccak la rb = combine keccak la rt := by
  rcases hm with rfl | ⟨h, rfl⟩
  · exact ⟨rfl, rfl⟩
  rcases hlt with rfl | ⟨q3, rfl, _, hq3U⟩ | ⟨a3, c3, rfl, hn3U⟩ <;>
  rcases hrt with rfl | ⟨q4, rfl, _, hq4U⟩ | ⟨a4, c4, rfl, hn4U⟩ <;>
  cases la <;>
  (try simp only [combineIns, Summary.hash, List.mem_singleton, List.mem_nil_iff, false_implies,
    implies_true, forall_eq, forall_eq'] at hcw hct) <;>
  simp (disch := assumption) [combine, Summary.hash, Summary.rank, leafHash_eq_iff hU,
    nodeHash_eq_iff hU, leafHash_eq_nodeHash hU, nodeHash_eq_leafHash hU, leafHash_eq_zero hU,
    zero_eq_leafHash hU, nodeHash_eq_zero hU, zero_eq_nodeHash hU] at hh heq hrank ⊢ <;>
  simp_all

end Hash

/-! ### The descent -/

theorem splitWith_ok {left right : List ProofItem → Step} {items : List ProofItem}
    {b a : Summary} {ins : List (List UInt8)} {rest : List ProofItem}
    (h : splitWith keccak left right items = .ok (b, a, ins, rest)) :
    ∃ lb la li r1 rb ra ri, left items = .ok (lb, la, li, r1) ∧ right r1 = .ok (rb, ra, ri, rest) ∧
      b = combine keccak lb rb ∧ a = combine keccak la ra ∧ ins = li ++ ri ++ combineIns lb rb := by
  unfold splitWith at h
  split at h
  · cases h
  · rename_i lb la li r1 hl
    split at h
    · cases h
    · rename_i rb ra ri r2 hr
      simp only [Except.ok.injEq, Prod.mk.injEq] at h
      obtain ⟨rfl, rfl, rfl, rfl⟩ := h
      exact ⟨_, _, _, _, _, _, _, hl, hr, rfl, rfl, rfl⟩

theorem combine_wform {U : List (List UInt8)} {pre : List Bool} {l r : Summary}
    (hl : WForm keccak U (pre ++ [false]) l) (hr : WForm keccak U (pre ++ [true]) r) :
    WForm keccak U pre (combine keccak l r) := by
  rcases hl with rfl | ⟨q1, rfl, hq1, hq1U⟩ | ⟨h1, rfl⟩ <;>
  rcases hr with rfl | ⟨q2, rfl, hq2, hq2U⟩ | ⟨h2, rfl⟩ <;>
  first
    | exact Or.inl rfl
    | exact Or.inr (Or.inr ⟨_, rfl⟩)
    | exact Or.inr (Or.inl ⟨q1, rfl, (onPos_snoc.1 hq1).1, hq1U⟩)
    | exact Or.inr (Or.inl ⟨q2, rfl, (onPos_snoc.1 hq2).1, hq2U⟩)

theorem combine_rank_mono {l r l' r' : Summary} (hl : l.rank ≤ l'.rank) (hr : r.rank ≤ r'.rank) :
    (combine keccak l r).rank ≤ (combine keccak l' r').rank := by
  cases l <;> cases r <;> cases l' <;> cases r' <;> simp [combine, Summary.rank] at hl hr ⊢

theorem sub_left {li ri ci : List (List UInt8)} : ∀ x, x ∈ li → x ∈ li ++ ri ++ ci := by
  intro x hx; simp [hx]

theorem sub_right {li ri ci : List (List UInt8)} : ∀ x, x ∈ ri → x ∈ li ++ ri ++ ci := by
  intro x hx; simp [hx]

theorem sub_combine {li ri ci : List (List UInt8)} : ∀ x, x ∈ ci → x ∈ li ++ ri ++ ci := by
  intro x hx; simp [hx]

/-- Every summary the descent computes for the previous tree is a leaf on the
position whose input the descent hashed, a node, or empty. -/
theorem walk_wform (w : List WL) (d : Nat) (pre : List Bool) (items : List ProofItem)
    (b a : Summary) (ins : List (List UInt8)) (rest : List ProofItem)
    (hw : walk keccak w d pre items = .ok (b, a, ins, rest)) (hpre : pre.length = d)
    (hon : ∀ x ∈ w, OnPos x.path pre) :
    WForm keccak ins pre b ∧ b.rank ≤ a.rank := by
  have child : ∀ (w' : List WL) (its : List ProofItem) (b' a' : Summary) (i' : List (List UInt8))
      (r' : List ProofItem) (c : Bool),
      d < 256 → w' = wpart c d w →
      walk keccak w' (d + 1) (pre ++ [c]) its = .ok (b', a', i', r') →
      WForm keccak i' (pre ++ [c]) b' ∧ b'.rank ≤ a'.rank := by
    intro w' its b' a' i' r' c hd' hw' hc
    exact walk_wform w' (d + 1) (pre ++ [c]) its b' a' i' r' hc (by simp [hpre]) (by
      intro x hx; rw [hw', mem_wpart] at hx
      exact onPos_snoc.2 ⟨hon x hx.1, by rw [hpre]; exact hx.2⟩)
  have fromSplit : ∀ (its : List ProofItem), d < 256 →
      splitWith keccak (fun its => walk keccak (wpart false d w) (d + 1) (pre ++ [false]) its)
        (fun its => walk keccak (wpart true d w) (d + 1) (pre ++ [true]) its) its = .ok (b, a, ins, rest) →
      WForm keccak ins pre b ∧ b.rank ≤ a.rank := by
    intro its hd hs
    obtain ⟨lb, la, li, r1, rb, ra, ri, hl, hr, rfl, rfl, rfl⟩ := splitWith_ok keccak hs
    have h1 := child _ _ _ _ _ _ false hd rfl hl
    have h2 := child _ _ _ _ _ _ true hd rfl hr
    exact ⟨combine_wform keccak (WForm.mono keccak h1.1 sub_left) (WForm.mono keccak h2.1 sub_right),
      combine_rank_mono keccak h1.2 h2.2⟩
  match w, hw with
  | [], hw =>
    rw [walk.eq_def] at hw; dsimp only at hw
    split at hw <;> (try split at hw) <;> simp only [Except.ok.injEq, Prod.mk.injEq, reduceCtorEq] at hw
    · obtain ⟨rfl, rfl, rfl, rfl⟩ := hw; exact ⟨Or.inl rfl, Nat.le_refl _⟩
    · obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
      rename_i hp
      exact ⟨Or.inr (Or.inl ⟨_, rfl, hp, by simp⟩), Nat.le_refl _⟩
    · obtain ⟨rfl, rfl, rfl, rfl⟩ := hw; exact ⟨Or.inr (Or.inr ⟨_, rfl⟩), Nat.le_refl _⟩
  | [x], hw =>
    rw [walk.eq_def] at hw; dsimp only at hw
    split at hw
    · cases hw
    · split at hw
      · cases hw
      · simp only [Except.ok.injEq, Prod.mk.injEq] at hw
        obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
        exact ⟨Or.inl rfl, Nat.zero_le _⟩
    · rename_i p v rest'
      split at hw
      · rename_i hpx
        subst hpx
        split at hw
        · cases hw
        · split at hw
          · cases hw
          · split at hw
            · cases hw
            · simp only [Except.ok.injEq, Prod.mk.injEq] at hw
              obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
              exact ⟨Or.inr (Or.inl ⟨_, rfl, hon x (by simp), by simp⟩), Nat.le_refl _⟩
      · split at hw
        · cases hw
        · rename_i hp
          split at hw
          · cases hw
          · split at hw
            · simp only [Except.ok.injEq, Prod.mk.injEq] at hw
              obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
              exact ⟨Or.inr (Or.inl ⟨_, rfl, Classical.not_not.1 hp, by simp⟩), Nat.le_refl _⟩
            · simp only [Except.ok.injEq, Prod.mk.injEq] at hw
              obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
              refine ⟨Or.inr (Or.inl ⟨_, rfl, Classical.not_not.1 hp, by simp⟩), ?_⟩
              rw [summarize_eq_sumT]
              unfold sortPair; split <;> simp [sumT, Summary.rank]
    · split at hw
      · rename_i hd; exact fromSplit _ hd hw
      · cases hw
    · cases hw
  | x :: y :: t, hw =>
    rw [walk.eq_def] at hw; dsimp only at hw
    split at hw
    · rename_i hd; exact fromSplit _ hd hw
    · cases hw
termination_by 256 - d

/-! ### Soundness of the descent -/

section Sound

variable {keccak}

/-- The descent's result at one position against the leaves there: exact
where a witnessed path lies; where none does, the after summary is the
before one, the set is unchanged, and the before summary is the set's own or
a `Node` item standing for it. -/
def Child (w : List WL) (b a tb ta : Summary) : Prop :=
  (w ≠ [] → b = tb ∧ a = ta) ∧ (w = [] → a = b ∧ ta = tb ∧ (b = tb ∨ ∃ h, b = .node h))

theorem updated_part {w : List WL} {Lb La : List Leaf} (h : Updated w Lb La) (c : Bool) (d : Nat) :
    Updated (wpart c d w) (part c d Lb) (part c d La) := by
  intro y
  rw [mem_part, h y, mem_part]
  constructor
  · rintro ⟨⟨x, hx, hp, ha⟩ | ⟨hy, hn⟩, hc⟩
    · exact Or.inl ⟨x, mem_wpart.2 ⟨hx, by rw [hp]; exact hc⟩, hp, ha⟩
    · exact Or.inr ⟨⟨hy, hc⟩, fun x hx hp => hn x (mem_wpart.1 hx).1 hp⟩
  · rintro (⟨x, hx, hp, ha⟩ | ⟨⟨hy, hc⟩, hn⟩)
    · have hx' := mem_wpart.1 hx
      exact ⟨Or.inl ⟨x, hx'.1, hp, ha⟩, by rw [← hp]; exact hx'.2⟩
    · exact ⟨Or.inr ⟨hy, fun x hx hp => hn x (mem_wpart.2 ⟨hx, by rw [hp]; exact hc⟩) hp⟩, hc⟩

theorem atPos_part {pre : List Bool} {d : Nat} {L : List Leaf} (h : AtPos pre L) (hpre : pre.length = d)
    (c : Bool) : AtPos (pre ++ [c]) (part c d L) := by
  intro y hy
  rw [mem_part] at hy
  exact onPos_snoc.2 ⟨h y hy.1, by rw [hpre]; exact hy.2⟩

theorem onPos_wpart {w : List WL} {pre : List Bool} {d : Nat} (h : ∀ x ∈ w, OnPos x.path pre)
    (hpre : pre.length = d) (c : Bool) : ∀ x ∈ wpart c d w, OnPos x.path (pre ++ [c]) := by
  intro x hx
  rw [mem_wpart] at hx
  exact onPos_snoc.2 ⟨h x hx.1, by rw [hpre]; exact hx.2⟩

/-- The parent from its two children (`split`, `state_tree.rs:240`). -/
theorem split_case {U : List (List UInt8)} (hU : GoodOn keccak U)
    {w : List WL} {d : Nat} {pre : List Bool} {Lb La : List Leaf} {lb la rb ra : Summary}
    (hd : d < 256) (hpre : pre.length = d) (hne : w ≠ []) (hLb : AtPos pre Lb)
    (hlf : WForm keccak U (pre ++ [false]) lb) (hrf : WForm keccak U (pre ++ [true]) rb)
    (hlr : lb.rank ≤ la.rank) (hrr : rb.rank ≤ ra.rank)
    (hcw : ∀ x ∈ combineIns lb rb, x ∈ U) (hTU : ∀ x ∈ TIn keccak Lb d, x ∈ U)
    (hb : (combine keccak lb rb).hash = (sumT keccak Lb d).hash)
    (IHl : lb.hash = (sumT keccak (part false d Lb) (d + 1)).hash →
      Child (wpart false d w) lb la (sumT keccak (part false d Lb) (d + 1)) (sumT keccak (part false d La) (d + 1)))
    (IHr : rb.hash = (sumT keccak (part true d Lb) (d + 1)).hash →
      Child (wpart true d w) rb ra (sumT keccak (part true d Lb) (d + 1)) (sumT keccak (part true d La) (d + 1))) :
    combine keccak lb rb = sumT keccak Lb d ∧ combine keccak la ra = sumT keccak La d := by
  rw [sumT_unfold keccak Lb hd] at hb ⊢
  rw [sumT_unfold keccak La hd]
  have hdisj : ∀ p, OnPos p (pre ++ [false]) → OnPos p (pre ++ [true]) → False := by
    intro p h0 h1
    have e0 := (onPos_snoc.1 h0).2
    rw [(onPos_snoc.1 h1).2] at e0
    exact absurd e0 (by decide)
  have hlt := TForm.mono keccak (sumT_tform keccak (d + 1) (atPos_part hLb hpre false))
    (fun x hx => hTU x (TIn_part keccak Lb hd false x hx))
  have hrt := TForm.mono keccak (sumT_tform keccak (d + 1) (atPos_part hLb hpre true))
    (fun x hx => hTU x (TIn_part keccak Lb hd true x hx))
  have hct : ∀ x ∈ combineIns (sumT keccak (part false d Lb) (d + 1)) (sumT keccak (part true d Lb) (d + 1)),
      x ∈ U := fun x hx => hTU x (combineIns_sumT_parts keccak Lb hd x hx)
  obtain ⟨hh0, hh1⟩ := split_hashes hU hdisj hlf hrf hlt hrt hcw hct hb
  obtain ⟨Al, Bl⟩ := IHl hh0
  obtain ⟨Ar, Br⟩ := IHr hh1
  by_cases h0 : wpart false d w = []
  · by_cases h1 : wpart true d w = []
    · exfalso
      obtain ⟨x, xs, hxs⟩ := List.exists_cons_of_ne_nil hne
      have hx : x ∈ w := by rw [hxs]; simp
      cases hc : bit x.path d
      · have : x ∈ wpart false d w := mem_wpart.2 ⟨hx, hc⟩
        rw [h0] at this; simp at this
      · have : x ∈ wpart true d w := mem_wpart.2 ⟨hx, hc⟩
        rw [h1] at this; simp at this
    · obtain ⟨rfl, hta, hm⟩ := Bl h0
      obtain ⟨rfl, rfl⟩ := Ar h1
      rw [hta]
      exact masq_left hU hm hh0 hlt hrt hrr hcw hct hb
  · obtain ⟨rfl, rfl⟩ := Al h0
    by_cases h1 : wpart true d w = []
    · obtain ⟨rfl, hta, hm⟩ := Br h1
      rw [hta]
      exact masq_right hU hm hh1 hlt hrt hlr hcw hct hb
    · obtain ⟨rfl, rfl⟩ := Ar h1
      exact ⟨rfl, rfl⟩

theorem updated_nil {Lb La : List Leaf} (h : Updated [] Lb La) : ∀ y, y ∈ La ↔ y ∈ Lb := by
  intro y; rw [h y]; simp

theorem nodup_single (q : Leaf) : [q].Nodup := by simp

theorem nodup_pair {q q' : Leaf} (h : q ≠ q') : [q, q'].Nodup := by
  simp [List.nodup_cons, h]

theorem mem_sortPair {q q' y : Leaf} : y ∈ sortPair q q' ↔ y = q ∨ y = q' := by
  unfold sortPair; split <;> simp [or_comm]

theorem nodup_sortPair {q q' : Leaf} (h : q ≠ q') : (sortPair q q').Nodup := by
  unfold sortPair; split
  · exact nodup_pair (Ne.symm h)
  · exact nodup_pair h

/-- THE DESCENT LEMMA. If the descent at a position accepts, and the
before summary it computes hashes to the before set's, and keccak sends no
two different inputs of `U` to one word nor any to zero, where `U` holds the
inputs the descent hashed (`ins`) and those `T` hashed for the before set,
then it computed that set's summary before and the updated set's after (up to
a `Node` item standing for an unwitnessed subtree). -/
theorem walk_sound {U : List (List UInt8)} (hU : GoodOn keccak U)
    (w : List WL) (d : Nat) (pre : List Bool) (items : List ProofItem)
    (b a : Summary) (ins : List (List UInt8)) (rest : List ProofItem) (Lb La : List Leaf)
    (hw : walk keccak w d pre items = .ok (b, a, ins, rest)) (hpre : pre.length = d)
    (hon : ∀ x ∈ w, OnPos x.path pre) (hLbn : Lb.Nodup) (hLan : La.Nodup) (hLb : AtPos pre Lb)
    (hupd : Updated w Lb La) (hWU : ∀ x ∈ ins, x ∈ U) (hTU : ∀ x ∈ TIn keccak Lb d, x ∈ U)
    (hb : b.hash = (sumT keccak Lb d).hash) :
    Child w b a (sumT keccak Lb d) (sumT keccak La d) := by
  have fromSplit : ∀ its, d < 256 → w ≠ [] →
      splitWith keccak (fun its => walk keccak (wpart false d w) (d + 1) (pre ++ [false]) its)
        (fun its => walk keccak (wpart true d w) (d + 1) (pre ++ [true]) its) its = .ok (b, a, ins, rest) →
      Child w b a (sumT keccak Lb d) (sumT keccak La d) := by
    intro its hd hne hs
    obtain ⟨lb, la, li, r1, rb, ra, ri, hl, hr, rfl, rfl, rfl⟩ := splitWith_ok keccak hs
    have hpre' : ∀ c : Bool, (pre ++ [c]).length = d + 1 := by intro c; simp [hpre]
    have hl' := walk_wform keccak _ _ _ _ _ _ _ _ hl (hpre' false) (onPos_wpart hon hpre false)
    have hr' := walk_wform keccak _ _ _ _ _ _ _ _ hr (hpre' true) (onPos_wpart hon hpre true)
    have hli : ∀ x ∈ li, x ∈ U := fun x hx => hWU x (sub_left x hx)
    have hri : ∀ x ∈ ri, x ∈ U := fun x hx => hWU x (sub_right x hx)
    have hci : ∀ x ∈ combineIns lb rb, x ∈ U := fun x hx => hWU x (sub_combine x hx)
    have := split_case hU hd hpre hne hLb (WForm.mono keccak hl'.1 hli) (WForm.mono keccak hr'.1 hri)
      hl'.2 hr'.2 hci hTU hb
      (fun h => walk_sound hU _ (d + 1) _ _ _ _ _ _ _ _ hl (hpre' false) (onPos_wpart hon hpre false)
        (nodup_part hLbn _ _) (nodup_part hLan _ _) (atPos_part hLb hpre false) (updated_part hupd false d)
        hli (fun x hx => hTU x (TIn_part keccak Lb hd false x hx)) h)
      (fun h => walk_sound hU _ (d + 1) _ _ _ _ _ _ _ _ hr (hpre' true) (onPos_wpart hon hpre true)
        (nodup_part hLbn _ _) (nodup_part hLan _ _) (atPos_part hLb hpre true) (updated_part hupd true d)
        hri (fun x hx => hTU x (TIn_part keccak Lb hd true x hx)) h)
    exact ⟨fun _ => this, fun h => absurd h hne⟩
  match w, hw, hon, hupd, fromSplit with
  | [], hw, _, hupd, _ =>
    have hta : sumT keccak La d = sumT keccak Lb d := sumT_ext keccak d hLan hLbn (updated_nil hupd)
    rw [walk.eq_def] at hw; dsimp only at hw
    split at hw
    · cases hw
    · simp only [Except.ok.injEq, Prod.mk.injEq] at hw
      obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
      have hLe : Lb = [] := sumT_hash_zero hU hTU (by simpa [Summary.hash] using hb.symm)
      subst hLe
      exact ⟨fun h => absurd rfl h, fun _ => ⟨rfl, hta, Or.inl rfl⟩⟩
    · split at hw
      · simp only [Except.ok.injEq, Prod.mk.injEq] at hw
        obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
        have hLe := sumT_hash_leaf hU hTU (hWU _ (List.mem_singleton_self _)) (by simpa [Summary.hash] using hb.symm)
        subst hLe
        exact ⟨fun h => absurd rfl h, fun _ => ⟨rfl, hta, Or.inl rfl⟩⟩
      · cases hw
    · simp only [Except.ok.injEq, Prod.mk.injEq] at hw
      obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
      exact ⟨fun h => absurd rfl h, fun _ => ⟨rfl, hta, Or.inr ⟨_, rfl⟩⟩⟩
    · cases hw
  | [x], hw, hon, hupd, fromSplit =>
    have hupd1 : ∀ y : Leaf, y ∈ La ↔
        ((x.path = y.1 ∧ x.after = some y.2) ∨ (y ∈ Lb ∧ (x.path = y.1 → x.after = none))) := by
      intro y; rw [hupd y]; simp
    have hne : [x] ≠ [] := by simp
    rw [walk.eq_def] at hw; dsimp only at hw
    split at hw
    · cases hw
    · -- an Empty item: the witnessed path is absent before
      split at hw
      · cases hw
      · simp only [Except.ok.injEq, Prod.mk.injEq] at hw
        obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
        have hLe : Lb = [] := sumT_hash_zero hU hTU (by simpa [Summary.hash] using hb.symm)
        subst hLe
        refine ⟨fun _ => ⟨rfl, ?_⟩, fun h => absurd h hne⟩
        cases hxa : x.after with
        | none =>
          have hm : ∀ y, y ∈ La ↔ y ∈ ([] : List Leaf) := by
            intro y; rw [hupd1 y]; simp [hxa]
          rw [sumT_ext keccak d hLan (by simp) hm]; rfl
        | some v =>
          have hm : ∀ y, y ∈ La ↔ y ∈ [(x.path, v)] := by
            intro ⟨y1, y2⟩; rw [hupd1]; simp only [hxa, Option.some.injEq, List.mem_cons,
              Prod.mk.injEq, List.not_mem_nil, false_and, or_false]
            constructor
            · rintro ⟨h1, h2⟩; exact ⟨h1.symm, h2.symm⟩
            · rintro ⟨h1, h2⟩; exact ⟨h1.symm, h2.symm⟩
          rw [sumT_ext keccak d hLan (nodup_single _) hm]; rfl
    · rename_i p v rest' hwold
      split at hw
      · -- the item is the witnessed leaf itself
        rename_i hpx
        subst hpx
        split at hw
        · cases hw
        · rename_i bv _
          split at hw
          · cases hw
          · rename_i hbvv
            have hbv : bv = v := Classical.not_not.1 hbvv
            subst hbv
            split at hw
            · cases hw
            · rename_i av hav
              simp only [Except.ok.injEq, Prod.mk.injEq] at hw
              obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
              have hLe := sumT_hash_leaf hU hTU (hWU _ (List.mem_singleton_self _)) (by simpa [Summary.hash] using hb.symm)
              subst hLe
              refine ⟨fun _ => ⟨rfl, ?_⟩, fun h => absurd h hne⟩
              have hm : ∀ y, y ∈ La ↔ y ∈ [(x.path, av)] := by
                intro ⟨y1, y2⟩; rw [hupd1]
                simp only [hav, Option.some.injEq, List.mem_cons, Prod.mk.injEq, List.not_mem_nil,
                  or_false, reduceCtorEq, imp_false]
                constructor
                · rintro (⟨h1, h2⟩ | ⟨⟨h1, _⟩, h3⟩)
                  · exact ⟨h1.symm, h2.symm⟩
                  · exact absurd h1.symm h3
                · rintro ⟨h1, h2⟩; exact Or.inl ⟨h1.symm, h2.symm⟩
              rw [sumT_ext keccak d hLan (nodup_single _) hm]; rfl
      · -- another leaf holds the position: the witnessed one is absent before
        rename_i hpx
        split at hw
        · cases hw
        · split at hw
          · cases hw
          · split at hw
            · rename_i hav
              simp only [Except.ok.injEq, Prod.mk.injEq] at hw
              obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
              have hLe := sumT_hash_leaf hU hTU (hWU _ (List.mem_singleton_self _)) (by simpa [Summary.hash] using hb.symm)
              subst hLe
              refine ⟨fun _ => ⟨rfl, ?_⟩, fun h => absurd h hne⟩
              have hm : ∀ y, y ∈ La ↔ y ∈ [(p, v)] := by
                intro ⟨y1, y2⟩; rw [hupd1]
                simp only [hav, List.mem_cons, Prod.mk.injEq, List.not_mem_nil, or_false,
                  reduceCtorEq, and_false, false_or]
                constructor
                · rintro ⟨h, _⟩; exact h
                · rintro ⟨h1, h2⟩; exact ⟨⟨h1, h2⟩, fun _ => trivial⟩
              rw [sumT_ext keccak d hLan (nodup_single _) hm]; rfl
            · rename_i av hav
              simp only [Except.ok.injEq, Prod.mk.injEq] at hw
              obtain ⟨rfl, rfl, rfl, rfl⟩ := hw
              have hLe := sumT_hash_leaf hU hTU (hWU _ (List.mem_singleton_self _)) (by simpa [Summary.hash] using hb.symm)
              subst hLe
              refine ⟨fun _ => ⟨rfl, ?_⟩, fun h => absurd h hne⟩
              have hqne : (p, v) ≠ (x.path, av) := by
                intro h; exact hpx (Prod.mk.inj h).1
              have hm : ∀ y, y ∈ La ↔ y ∈ sortPair (p, v) (x.path, av) := by
                intro ⟨y1, y2⟩; rw [hupd1, mem_sortPair]
                simp only [hav, Option.some.injEq, List.mem_cons, Prod.mk.injEq, List.not_mem_nil,
                  or_false, reduceCtorEq, imp_false]
                constructor
                · rintro (⟨h1, h2⟩ | ⟨⟨h1, h2⟩, _⟩)
                  · exact Or.inr ⟨h1.symm, h2.symm⟩
                  · exact Or.inl ⟨h1, h2⟩
                · rintro (⟨h1, h2⟩ | ⟨h1, h2⟩)
                  · exact Or.inr ⟨⟨h1, h2⟩, fun h => hpx (h.trans h1).symm⟩
                  · exact Or.inl ⟨h1.symm, h2.symm⟩
              rw [summarize_eq_sumT, sumT_ext keccak d hLan (nodup_sortPair hqne) hm]
    · split at hw
      · rename_i hd; exact fromSplit _ hd hne hw
      · cases hw
    · cases hw
  | x :: y :: t, hw, _, _, fromSplit =>
    rw [walk.eq_def] at hw; dsimp only at hw
    split at hw
    · rename_i hd; exact fromSplit _ hd (by simp) hw
    · cases hw
termination_by 256 - d

/-- LEMMA 2, THE STATE TREE UPDATE. If `verifyAndUpdate` accepts a witness
for `prev`, and `prev` is the root of the state `S`, then the new root it
returns is the root of `S'`, the state `S` updated by the batch's writes; or
two different inputs among those hashed for the root of `S` (`TIn`) and by the
descent for the previous root (`beforeInputs`) have one digest; or one of
those inputs hashes to the zero word. -/
theorem state_tree_update (S S' : List Leaf) (hS : S.Nodup) (hS' : S'.Nodup)
    (w : List WL) (proof : List ProofItem) (prev new : Word)
    (hprev : prev = root keccak S) (hupd : Updated w S S')
    (hacc : verifyAndUpdate keccak prev w proof = .ok new) :
    new = root keccak S' ∨
      CollisionIn keccak (TIn keccak S 0 ++ beforeInputs keccak w proof) ∨
      ZeroIn keccak (TIn keccak S 0 ++ beforeInputs keccak w proof) := by
  rcases goodOn_or keccak (TIn keccak S 0 ++ beforeInputs keccak w proof) with hU | h | h
  · left
    unfold verifyAndUpdate at hacc
    split at hacc
    · cases hacc
    · rename_i before after hroots
      split at hacc
      · cases hacc
      · rename_i hbp
        have hbp' : before = prev := Classical.not_not.1 hbp
        simp only [Except.ok.injEq] at hacc
        subst hacc
        unfold roots at hroots
        split at hroots
        · cases hroots
        · split at hroots
          · cases hroots
          · split at hroots
            · cases hroots
            · rename_i b a ins rest hw
              split at hroots
              · simp only [Except.ok.injEq, Prod.mk.injEq] at hroots
                obtain ⟨rfl, rfl⟩ := hroots
                have hb : b.hash = (sumT keccak S 0).hash := by
                  rw [hbp', hprev, root, summarize_eq_sumT]
                have hins : beforeInputs keccak w proof = ins := by
                  unfold beforeInputs; rw [hw]
                have hc := walk_sound hU w 0 [] proof b a ins rest S S' hw rfl
                  (fun x _ => onPos_nil _) hS hS' (fun y _ => onPos_nil _) hupd
                  (fun x hx => by rw [← hins] at hx; simp [hx])
                  (fun x hx => by simp [hx]) hb
                rw [root, summarize_eq_sumT]
                by_cases hne : w = []
                · obtain ⟨rfl, hta, _⟩ := hc.2 hne
                  rw [hta]; exact hb
                · rw [(hc.1 hne).2]
              · cases hroots
  · exact Or.inr (Or.inl h)
  · exact Or.inr (Or.inr h)

end Sound

end StateTree
