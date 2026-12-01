/-
FigaroKeccak — the words the data lemmas hash into, and the one form their
conclusions take about keccak.

A word is 32 bytes, as `bytes32` in Solidity, `B256` in the guest and a
32-byte `Hex` in the SDK. `keccak` is any function from byte strings to
words: every definition in `FigaroMerkle.lean` and `FigaroStateTree.lean`
takes it as a parameter, so nothing about keccak256's internals is assumed,
and nothing about it is assumed either.

No lemma assumes that keccak is collision-free. No function from all byte
strings into 32-byte words is injective, so such an assumption is false and
a lemma resting on it is vacuous. Each lemma instead concludes its property
OR a collision among a finite list of inputs that its own computation hashes
(`CollisionIn keccak U`): two different inputs, both in `U`, with one digest.
The list `U` is named in the lemma's statement and is built from the lemma's
own data, and it holds digests keccak itself computed, so `U` depends on the
function. The disjunct is still not true of every function: walk the bounded
computation bottom-up and give each new input a fresh word, distinct from every
word given before and from the zero word. There are 2^256 words and `U` is
finite, so the words never run out, and the function so built has no collision
and no zero in `U`. A counterexample to a lemma about
the real keccak256 therefore names a keccak256 collision between two inputs
that the build and the check actually hash. The merkle lemmas compare two
inputs by their decidable equality, so the collision is a term computed from
the counterexample. The state tree lemma splits once on whether its finite
list holds a collision or an input hashing to zero, and proves the property
when it holds neither.
-/

/-- A 32-byte word. -/
structure Word where
  bytes : List UInt8
  len : bytes.length = 32
deriving DecidableEq

namespace Word

theorem ext {a b : Word} (h : a.bytes = b.bytes) : a = b := by
  cases a; cases b; simp at h; subst h; rfl

/-- `bytes32(0)` / `B256::ZERO`. -/
def zero : Word := ⟨List.replicate 32 0, by simp⟩

/-- Two words read back from their concatenation. -/
theorem append_inj {a b c d : Word} (h : a.bytes ++ b.bytes = c.bytes ++ d.bytes) :
    a = c ∧ b = d := by
  have := List.append_inj h (by rw [a.len, c.len])
  exact ⟨ext this.1, ext this.2⟩

end Word

/-- A collision among the inputs `U`: two different members of `U` that keccak
sends to one word. -/
def CollisionIn (keccak : List UInt8 → Word) (U : List (List UInt8)) : Prop :=
  ∃ a b, a ∈ U ∧ b ∈ U ∧ a ≠ b ∧ keccak a = keccak b

/-- A collision among some inputs is a collision among any list holding them. -/
theorem CollisionIn.mono {keccak : List UInt8 → Word} {U V : List (List UInt8)}
    (h : CollisionIn keccak U) (hs : ∀ x, x ∈ U → x ∈ V) : CollisionIn keccak V := by
  obtain ⟨a, b, ha, hb, hne, he⟩ := h
  exact ⟨a, b, hs a ha, hs b hb, hne, he⟩

/-- Two different members of `U` with one digest are a collision in `U`. -/
theorem CollisionIn.of {keccak : List UInt8 → Word} {U : List (List UInt8)} {a b : List UInt8}
    (ha : a ∈ U) (hb : b ∈ U) (hne : a ≠ b) (he : keccak a = keccak b) : CollisionIn keccak U :=
  ⟨a, b, ha, hb, hne, he⟩

/-- An input among `U` whose digest is the zero word. -/
def ZeroIn (keccak : List UInt8 → Word) (U : List (List UInt8)) : Prop :=
  ∃ a, a ∈ U ∧ keccak a = Word.zero

theorem ZeroIn.mono {keccak : List UInt8 → Word} {U V : List (List UInt8)}
    (h : ZeroIn keccak U) (hs : ∀ x, x ∈ U → x ∈ V) : ZeroIn keccak V := by
  obtain ⟨a, ha, he⟩ := h
  exact ⟨a, hs a ha, he⟩
