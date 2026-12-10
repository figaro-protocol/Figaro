import FigaroKeccak

/-
FigaroMerkle — merkle binding for the agreement and process design trees: a leaf
opens against a root only if it was one of the leaves the root was built
from, OR the build and the check hashed two different inputs to one word.
Nothing about keccak is assumed (`FigaroKeccak.lean`): the second disjunct
names the colliding inputs among a finite list the lemma's statement gives.

THE MODEL, and the code each definition stands for:

* `hashPair`: the sorted-pair node, `keccak256(min(a,b) ‖ max(a,b))`, 64
  bytes — `sdk/src/agreement.ts:349` (`hashPair`), OpenZeppelin
  `Hashes.commutativeKeccak256` (`lib/openzeppelin-contracts/contracts/
  utils/cryptography/Hashes.sol:17`), `prover/lib/src/merkle.rs:24`
  (`hash_pair_sorted`). Its input is `pairInput`. The comparator is a
  parameter `lt`: every lemma holds for every comparator, so it covers the
  uint256 order on-chain and the lowercase-hex order in the SDK alike.
* `buildMerkleRoot`: layer by layer, adjacent pairs hashed, an odd last
  node carried up, the empty tree's root the zero word —
  `sdk/src/agreement.ts:365`. The SDK sorts leaves first
  (`sortLeaves`, `:357`); binding holds for any order, so the sort is not
  modeled. `buildTree` is the same recursion keeping the tree, and
  `rootInputs` lists the input of every `hashPair` the build computes.
* `verify`: fold the proof into the leaf, compare with the root —
  OpenZeppelin `MerkleProof.verify` / `processProof`
  (`MerkleProof.sol:45`, `:57`), called by
  `src/core/attestation/AttestationCoordinator.sol:163`;
  `prover/lib/src/merkle.rs:14` (`verify_inclusion`). `foldInputs` lists
  the input of every `hashPair` the check computes.
* `clauseLeaf`: `keccak256(keccak256(key ‖ dataHash))` —
  `src/core/kernel/CommitmentTypes.sol:45`, `sdk/src/agreement.ts:342`
  (`computeClauseLeaf`). The agreement format's provenance leaf has the same
  shape, its key `PROVENANCE_LEAF_KEY` (`sdk/src/agreement.ts:139`). The
  topology leaf, `keccak256(keccak256(domain ‖ n ‖ dataHash))`, hashes a
  96-byte inner input (`sdk/src/agreement.ts:219`).
  `processDesignLeaf`: `keccak256(keccak256(domain ‖ key ‖ dataHash))` —
  `sdk/src/assembly.ts:270` (`computeProcessLeaf`).

WHAT IS NOT PROVED. No lemma here proves completeness: that an honest proof
verifies. A `verify` that refused every proof would satisfy both binding
lemmas. Completeness is held for the code, not for this model, by the parity
tests that verify honest proofs: `sdk/tests/merkleParity.test.ts`,
`test/core/attestation/MerkleParityTest.t.sol`, `prover/lib/tests/merkle_parity.rs`.

DOMAIN SEPARATION. The code calls its leaves double-hashed, and that is the
separation: a leaf's outer preimage is 32 bytes, a node's is 64, so a node
digest equal to a leaf digest is a collision between two inputs of different
lengths (OpenZeppelin's second-preimage defence). There is no prefix byte in
this tree. The lemma needs exactly this: every leaf is the digest of an input
whose length is not 64. Dropping the outer hash of `clauseLeaf` makes its
preimage 64 bytes and `clause_binding` no longer proves.

The shared vectors `test/fixtures/merkle-vectors.json`, checked by
`sdk/tests/merkleParity.test.ts`, `test/core/attestation/MerkleParityTest.t.sol`
and `prover/lib/tests/merkle_parity.rs`, tie the three codebases to each
other. No vector runs in Lean: these definitions are transcribed by hand, and
this file proves properties of the model, not of the code.
-/

section Merkle

variable (keccak : List UInt8 → Word) (lt : Word → Word → Bool)

/-- The sorted pair's 64 bytes, the input of one node digest. -/
def pairInput (a b : Word) : List UInt8 :=
  if lt a b then a.bytes ++ b.bytes else b.bytes ++ a.bytes

/-- The sorted-pair node digest. -/
def hashPair (a b : Word) : Word := keccak (pairInput lt a b)

/-- One layer up: adjacent pairs hashed, an odd last node carried up. -/
def nextLayer : List Word → List Word
  | a :: b :: t => hashPair keccak lt a b :: nextLayer t
  | l => l

theorem nextLayer_length_le (l : List Word) : (nextLayer keccak lt l).length ≤ l.length := by
  induction l using nextLayer.induct keccak lt with
  | case1 a b t ih => simp [nextLayer]; omega
  | case2 l h => rw [nextLayer.eq_2 keccak lt l h]; exact Nat.le_refl _

theorem nextLayer_length_lt (a b : Word) (t : List Word) :
    (nextLayer keccak lt (a :: b :: t)).length < (a :: b :: t).length := by
  simp [nextLayer]; have := nextLayer_length_le keccak lt t; omega

/-- `buildMerkleRoot` (`sdk/src/agreement.ts:281`). -/
def buildMerkleRoot : List Word → Word
  | [] => Word.zero
  | [r] => r
  | a :: b :: t => buildMerkleRoot (nextLayer keccak lt (a :: b :: t))
termination_by l => l.length
decreasing_by exact nextLayer_length_lt keccak lt a b t

/-- `MerkleProof.verify`: the proof folded into the leaf equals the root. -/
def verify (proof : List Word) (root leaf : Word) : Bool :=
  decide (proof.foldl (hashPair keccak lt) leaf = root)

/-- The input of each `hashPair` the check computes, in order. -/
def foldInputs : List Word → Word → List (List UInt8)
  | [], _ => []
  | p :: rest, c => pairInput lt c p :: foldInputs rest (hashPair keccak lt c p)

/-- The agreement leaf (`CommitmentTypes.clauseLeaf`). -/
def clauseLeaf (key dataHash : Word) : Word :=
  keccak (keccak (key.bytes ++ dataHash.bytes)).bytes

/-- The process design leaf (`computeProcessLeaf`). -/
def processDesignLeaf (domain key dataHash : Word) : Word :=
  keccak (keccak (domain.bytes ++ key.bytes ++ dataHash.bytes)).bytes

/-! ### The tree the layers build -/

inductive MTree where
  | leaf (w : Word)
  | node (l r : MTree)

namespace MTree

def hash : MTree → Word
  | leaf w => w
  | node l r => hashPair keccak lt (hash l) (hash r)

def leaves : MTree → List Word
  | leaf w => [w]
  | node l r => leaves l ++ leaves r

/-- The input of each node digest of the tree. -/
def inputs : MTree → List (List UInt8)
  | leaf _ => []
  | node l r => pairInput lt (hash keccak lt l) (hash keccak lt r) :: (inputs l ++ inputs r)

/-- `s` is a subtree of `t`. -/
def IsSub (s : MTree) : MTree → Prop
  | leaf w => s = leaf w
  | node l r => s = node l r ∨ IsSub s l ∨ IsSub s r

end MTree

def nextLayerT : List MTree → List MTree
  | a :: b :: t => MTree.node a b :: nextLayerT t
  | l => l

theorem nextLayerT_hash (ts : List MTree) :
    (nextLayerT ts).map (MTree.hash keccak lt) = nextLayer keccak lt (ts.map (MTree.hash keccak lt)) := by
  induction ts using nextLayerT.induct with
  | case1 a b t ih => simp [nextLayerT, nextLayer, MTree.hash, ih]
  | case2 l h =>
    rw [nextLayerT.eq_2 l h]
    cases l with
    | nil => rfl
    | cons x xs =>
      cases xs with
      | nil => rfl
      | cons y ys => exact absurd rfl (h x y ys)

theorem nextLayerT_leaves (ts : List MTree) :
    (nextLayerT ts).flatMap MTree.leaves = ts.flatMap MTree.leaves := by
  induction ts using nextLayerT.induct with
  | case1 a b t ih => simp [nextLayerT, MTree.leaves, ih]
  | case2 l h => rw [nextLayerT.eq_2 l h]

theorem nextLayerT_length_le (l : List MTree) : (nextLayerT l).length ≤ l.length := by
  induction l using nextLayerT.induct with
  | case1 a b t ih => simp [nextLayerT]; omega
  | case2 l h => rw [nextLayerT.eq_2 l h]; exact Nat.le_refl _

theorem nextLayerT_length_lt (a b : MTree) (t : List MTree) :
    (nextLayerT (a :: b :: t)).length < (a :: b :: t).length := by
  simp [nextLayerT]; have := nextLayerT_length_le t; omega

/-- The tree `buildMerkleRoot` builds, kept whole. -/
def buildTree : List MTree → MTree
  | [] => .leaf Word.zero
  | [t] => t
  | a :: b :: t => buildTree (nextLayerT (a :: b :: t))
termination_by l => l.length
decreasing_by exact nextLayerT_length_lt a b t

/-- The layers build a tree: the root is that tree's hash, its leaves the
input leaves in order. -/
theorem build_is_tree : ∀ ts : List MTree, ts ≠ [] →
    buildMerkleRoot keccak lt (ts.map (MTree.hash keccak lt)) = (buildTree ts).hash keccak lt ∧
      (buildTree ts).leaves = ts.flatMap MTree.leaves
  | [], h => absurd rfl h
  | [t], _ => by simp [buildMerkleRoot, buildTree]
  | a :: b :: t, _ => by
    have hne : nextLayerT (a :: b :: t) ≠ [] := by simp [nextLayerT]
    obtain ⟨hu, hl⟩ := build_is_tree (nextLayerT (a :: b :: t)) hne
    refine ⟨?_, ?_⟩
    · rw [List.map_cons, List.map_cons, buildMerkleRoot, ← List.map_cons, ← List.map_cons,
        ← nextLayerT_hash, hu, buildTree]
    · rw [buildTree, hl, nextLayerT_leaves]
termination_by ts => ts.length
decreasing_by exact nextLayerT_length_lt a b t

/-- The input of every `hashPair` that `buildMerkleRoot leaves` computes. -/
def rootInputs (leaves : List Word) : List (List UInt8) :=
  (buildTree (leaves.map MTree.leaf)).inputs keccak lt

/-! ### The binding argument -/

section Binding

variable {keccak} {lt}

theorem pairInput_length (a b : Word) : (pairInput lt a b).length = 64 := by
  unfold pairInput; split <;> simp [Word.len]

theorem pairInput_inj {x y c s : Word} (h : pairInput lt x y = pairInput lt c s) :
    c = x ∨ c = y := by
  unfold pairInput at h
  split at h <;> split at h <;>
  · have := Word.append_inj h
    first
      | exact Or.inl this.1.symm
      | exact Or.inr this.1.symm
      | exact Or.inl this.2.symm
      | exact Or.inr this.2.symm

/-- Two equal node digests: a child is shared, or the two node inputs collide. -/
theorem hashPair_inj {x y c s : Word} (h : hashPair keccak lt x y = hashPair keccak lt c s) :
    (c = x ∨ c = y) ∨ CollisionIn keccak [pairInput lt x y, pairInput lt c s] := by
  by_cases he : pairInput lt x y = pairInput lt c s
  · exact Or.inl (pairInput_inj he)
  · exact Or.inr (CollisionIn.of (by simp) (by simp) he h)

theorem isSub_refl (t : MTree) : t.IsSub t := by
  cases t <;> simp [MTree.IsSub]

theorem isSub_trans {s u : MTree} : ∀ {t : MTree}, s.IsSub u → u.IsSub t → s.IsSub t
  | .leaf w, hsu, hut => by
    simp [MTree.IsSub] at hut; subst hut; exact hsu
  | .node l r, hsu, hut => by
    simp only [MTree.IsSub] at hut
    rcases hut with rfl | hl | hr
    · exact hsu
    · exact Or.inr (Or.inl (isSub_trans hsu hl))
    · exact Or.inr (Or.inr (isSub_trans hsu hr))

theorem isSub_leaves {s : MTree} : ∀ {t : MTree}, s.IsSub t → ∀ w ∈ s.leaves, w ∈ t.leaves
  | .leaf v, h, w, hw => by simp [MTree.IsSub] at h; subst h; exact hw
  | .node l r, h, w, hw => by
    simp only [MTree.IsSub] at h
    rcases h with rfl | hl | hr
    · exact hw
    · simp [MTree.leaves]; exact Or.inl (isSub_leaves hl w hw)
    · simp [MTree.leaves]; exact Or.inr (isSub_leaves hr w hw)

theorem isSub_inputs {s : MTree} : ∀ {t : MTree}, s.IsSub t →
    ∀ x ∈ s.inputs keccak lt, x ∈ t.inputs keccak lt
  | .leaf v, h, x, hx => by simp [MTree.IsSub] at h; subst h; exact hx
  | .node l r, h, x, hx => by
    simp only [MTree.IsSub] at h
    rcases h with rfl | hl | hr
    · exact hx
    · simp only [MTree.inputs, List.mem_cons, List.mem_append]
      exact Or.inr (Or.inl (isSub_inputs hl x hx))
    · simp only [MTree.inputs, List.mem_cons, List.mem_append]
      exact Or.inr (Or.inr (isSub_inputs hr x hx))

/-- The descent: whatever a proof folds into a tree's root is the hash of a
subtree of that tree, or the tree and the fold hashed two different inputs to
one word. A leaf of the tree is the digest of an input from `leafIns`, none
of them 64 bytes long, so no leaf digest is a node digest without such a
collision. -/
theorem fold_is_subtree (leafIns : List (List UInt8)) (t : MTree)
    (hleaves : ∀ w ∈ t.leaves, ∃ bs ∈ leafIns, bs.length ≠ 64 ∧ w = keccak bs) :
    ∀ (proof : List Word) (c : Word), proof.foldl (hashPair keccak lt) c = t.hash keccak lt →
      (∃ s : MTree, s.IsSub t ∧ s.hash keccak lt = c) ∨
        CollisionIn keccak (leafIns ++ t.inputs keccak lt ++ foldInputs keccak lt proof c)
  | [], c, h => Or.inl ⟨t, isSub_refl t, h.symm⟩
  | p :: rest, c, h => by
    have hsub : ∀ x, x ∈ leafIns ++ t.inputs keccak lt ++ foldInputs keccak lt rest (hashPair keccak lt c p) →
        x ∈ leafIns ++ t.inputs keccak lt ++ foldInputs keccak lt (p :: rest) c := by
      intro x hx
      simp only [foldInputs, List.mem_append, List.mem_cons] at hx ⊢
      rcases hx with (h1 | h2) | h3
      · exact Or.inl (Or.inl h1)
      · exact Or.inl (Or.inr h2)
      · exact Or.inr (Or.inr h3)
    have hpin : pairInput lt c p ∈ leafIns ++ t.inputs keccak lt ++ foldInputs keccak lt (p :: rest) c := by
      simp [foldInputs]
    rcases fold_is_subtree leafIns t hleaves rest (hashPair keccak lt c p) h with ⟨s, hs, hsh⟩ | hcol
    · cases s with
      | leaf w =>
        right
        obtain ⟨bs, hbs, hlen, hw⟩ := hleaves w (isSub_leaves hs w (by simp [MTree.leaves]))
        simp only [MTree.hash] at hsh
        have hne : bs ≠ pairInput lt c p := by
          intro he; rw [he, pairInput_length] at hlen; exact hlen rfl
        exact CollisionIn.of (by simp [hbs]) hpin hne (by rw [← hw, hsh]; rfl)
      | node l r =>
        simp only [MTree.hash] at hsh
        rcases hashPair_inj hsh with hc | hcol
        · left
          rcases hc with hc | hc
          · exact ⟨l, isSub_trans (show l.IsSub (.node l r) from Or.inr (Or.inl (isSub_refl l))) hs,
              hc.symm⟩
          · exact ⟨r, isSub_trans (show r.IsSub (.node l r) from Or.inr (Or.inr (isSub_refl r))) hs,
              hc.symm⟩
        · right
          refine hcol.mono ?_
          intro x hx
          simp only [List.mem_cons, List.mem_singleton, List.not_mem_nil, or_false] at hx
          rcases hx with rfl | rfl
          · have := isSub_inputs (keccak := keccak) (lt := lt) hs (pairInput lt (l.hash keccak lt) (r.hash keccak lt))
              (by simp [MTree.inputs])
            simp [this]
          · exact hpin
    · exact Or.inr (hcol.mono hsub)

theorem flatMap_leaf : ∀ l : List Word, (l.map MTree.leaf).flatMap MTree.leaves = l
  | [] => rfl
  | x :: xs => by
    have := flatMap_leaf xs
    simp only [List.map_cons, List.flatMap_cons, MTree.leaves] at this ⊢
    rw [this]; rfl

/-- LEMMA 1, MERKLE BINDING. The leaves are the digests of `leafIns`, and the
opened leaf the digest of `leafIn`, none of them 64 bytes long. If
`verify(proof, buildMerkleRoot(leaves), keccak leafIn)` holds, then `leafIn`
is one of `leafIns`, or two different inputs among those the build and the
check hash (the leaf inputs, the build's node inputs `rootInputs` and the
check's node inputs `foldInputs`) have one digest. -/
theorem merkle_binding (leafIns : List (List UInt8)) (hne : leafIns ≠ [])
    (hlens : ∀ bs ∈ leafIns, bs.length ≠ 64) (proof : List Word) (leafIn : List UInt8)
    (hlen : leafIn.length ≠ 64)
    (hv : verify keccak lt proof (buildMerkleRoot keccak lt (leafIns.map keccak)) (keccak leafIn) = true) :
    leafIn ∈ leafIns ∨
      CollisionIn keccak (leafIn :: leafIns ++ rootInputs keccak lt (leafIns.map keccak) ++
        foldInputs keccak lt proof (keccak leafIn)) := by
  have hne' : (leafIns.map keccak).map MTree.leaf ≠ [] := by
    cases leafIns with
    | nil => exact absurd rfl hne
    | cons _ _ => simp
  obtain ⟨ht, hl⟩ := build_is_tree keccak lt ((leafIns.map keccak).map MTree.leaf) hne'
  have hmap : ((leafIns.map keccak).map MTree.leaf).map (MTree.hash keccak lt) = leafIns.map keccak := by
    simp [List.map_map, Function.comp_def, MTree.hash]
  rw [hmap] at ht
  rw [flatMap_leaf] at hl
  have hfold : proof.foldl (hashPair keccak lt) (keccak leafIn) =
      (buildTree ((leafIns.map keccak).map MTree.leaf)).hash keccak lt := by
    simp [verify] at hv; rw [hv, ht]
  have hleaves : ∀ w ∈ (buildTree ((leafIns.map keccak).map MTree.leaf)).leaves,
      ∃ bs ∈ leafIns, bs.length ≠ 64 ∧ w = keccak bs := by
    intro w hw
    rw [hl, List.mem_map] at hw
    obtain ⟨bs, hbs, rfl⟩ := hw
    exact ⟨bs, hbs, hlens bs hbs, rfl⟩
  have hsub : ∀ x, x ∈ leafIns ++ rootInputs keccak lt (leafIns.map keccak) ++
      foldInputs keccak lt proof (keccak leafIn) →
      x ∈ leafIn :: leafIns ++ rootInputs keccak lt (leafIns.map keccak) ++
        foldInputs keccak lt proof (keccak leafIn) := by
    intro x hx
    simp only [List.mem_append, List.mem_cons] at hx ⊢
    rcases hx with (h1 | h2) | h3
    · exact Or.inl (Or.inl (Or.inr h1))
    · exact Or.inl (Or.inr h2)
    · exact Or.inr h3
  rcases fold_is_subtree leafIns _ hleaves proof (keccak leafIn) hfold with ⟨s, hs, hsh⟩ | hcol
  · cases s with
    | leaf w =>
      simp only [MTree.hash] at hsh
      have hw := isSub_leaves hs w (by simp [MTree.leaves])
      rw [hl, List.mem_map] at hw
      obtain ⟨x, hx, hxw⟩ := hw
      by_cases hxe : x = leafIn
      · subst hxe; exact Or.inl hx
      · exact Or.inr (CollisionIn.of (by simp [hx]) (by simp) hxe (hxw.trans hsh))
    | node l r =>
      simp only [MTree.hash] at hsh
      right
      have hin : pairInput lt (l.hash keccak lt) (r.hash keccak lt) ∈
          rootInputs keccak lt (leafIns.map keccak) :=
        isSub_inputs hs _ (by simp [MTree.inputs])
      have hneq : pairInput lt (l.hash keccak lt) (r.hash keccak lt) ≠ leafIn := by
        intro he; rw [← he, pairInput_length] at hlen; exact hlen rfl
      exact CollisionIn.of (by simp [hin]) (by simp) hneq hsh
  · exact Or.inr (hcol.mono hsub)

/-! ### The agreement's and the process design's leaves -/

/-- The outer preimage of a process design leaf is a word, 32 bytes: so a
process design tree meets `merkle_binding`'s length condition as a clause tree does. -/
theorem processDesignLeaf_outer (domain key dataHash : Word) :
    processDesignLeaf keccak domain key dataHash =
        keccak (keccak (domain.bytes ++ key.bytes ++ dataHash.bytes)).bytes ∧
      (keccak (domain.bytes ++ key.bytes ++ dataHash.bytes)).bytes.length ≠ 64 := by
  refine ⟨rfl, ?_⟩; rw [Word.len]; decide

/-- An agreement's clause opens against its `checkoutHash` only if it is one
of the agreement's clauses, the key AND the data hash, or two different inputs
hashed by the leaves, the build or the check have one digest. The inputs: each
clause's `key ‖ dataHash` and the opened one, each leaf's inner digest, the
build's node inputs and the check's.

SCOPE. Every leaf of the tree here is a clause leaf. The provenance leaf has a
clause leaf's shape and is the pair `(PROVENANCE_LEAF_KEY, its data hash)`, so
a list of pairs that includes it is covered. A real agreement also carries the
topology leaf, whose inner input is 96 bytes; a tree holding it is covered by
`merkle_binding`, since its outer input is 32 bytes, and not by this lemma. -/
theorem clause_binding (clauses : List (Word × Word))
    (hne : clauses ≠ []) (proof : List Word) (key dataHash : Word)
    (hv : verify keccak lt proof
      (buildMerkleRoot keccak lt (clauses.map fun c => clauseLeaf keccak c.1 c.2))
      (clauseLeaf keccak key dataHash) = true) :
    (key, dataHash) ∈ clauses ∨
      CollisionIn keccak ((key.bytes ++ dataHash.bytes) :: clauses.map (fun c => c.1.bytes ++ c.2.bytes) ++
        ((keccak (key.bytes ++ dataHash.bytes)).bytes ::
          clauses.map (fun c => (keccak (c.1.bytes ++ c.2.bytes)).bytes) ++
          rootInputs keccak lt (clauses.map fun c => clauseLeaf keccak c.1 c.2) ++
          foldInputs keccak lt proof (clauseLeaf keccak key dataHash))) := by
  let outer : Word × Word → List UInt8 := fun c => (keccak (c.1.bytes ++ c.2.bytes)).bytes
  have hleaves : (clauses.map outer).map keccak = clauses.map fun c => clauseLeaf keccak c.1 c.2 := by
    simp [List.map_map, Function.comp_def, outer, clauseLeaf]
  have hne' : clauses.map outer ≠ [] := by
    cases clauses with
    | nil => exact absurd rfl hne
    | cons _ _ => simp
  have hlens : ∀ bs ∈ clauses.map outer, bs.length ≠ 64 := by
    intro bs hbs; rw [List.mem_map] at hbs
    obtain ⟨c, _, rfl⟩ := hbs
    simp only [outer, Word.len]; decide
  have hlen : (outer (key, dataHash)).length ≠ 64 := by simp only [outer, Word.len]; decide
  have hv' : verify keccak lt proof (buildMerkleRoot keccak lt ((clauses.map outer).map keccak))
      (keccak (outer (key, dataHash))) = true := by
    rw [hleaves]; exact hv
  rcases merkle_binding (clauses.map outer) hne' hlens proof (outer (key, dataHash)) hlen hv' with hm | hcol
  · rw [List.mem_map] at hm
    obtain ⟨c, hc, hce⟩ := hm
    have hw : keccak (c.1.bytes ++ c.2.bytes) = keccak (key.bytes ++ dataHash.bytes) := Word.ext hce
    by_cases hi : c.1.bytes ++ c.2.bytes = key.bytes ++ dataHash.bytes
    · obtain ⟨h1, h2⟩ := Word.append_inj hi
      left
      have : c = (key, dataHash) := Prod.ext h1 h2
      rw [← this]; exact hc
    · right
      have hin : c.1.bytes ++ c.2.bytes ∈ clauses.map (fun c => c.1.bytes ++ c.2.bytes) :=
        List.mem_map.2 ⟨c, hc, rfl⟩
      exact CollisionIn.of (by simp [hin]) (by simp) hi hw
  · right
    refine hcol.mono ?_
    intro x hx
    rw [hleaves] at hx
    simp only [List.mem_cons, List.mem_append] at hx ⊢
    rcases hx with ((h0 | h1) | h2) | h3
    · exact Or.inr (Or.inl (Or.inl (Or.inl h0)))
    · exact Or.inr (Or.inl (Or.inl (Or.inr h1)))
    · exact Or.inr (Or.inl (Or.inr h2))
    · exact Or.inr (Or.inr h3)

end Binding

end Merkle
