/-
FigaroRoute — what `RouteDeposits` (`src/composability/RouteDeposits.sol`,
`docs/DESIGN_DECISIONS.md` § 63) relies on, machine-checked over models of its rules.

A route has legs. Shippers pledge units and hauliers deposit trucks until a close. The pledges are
taken in order, each on all its legs or on none. On each leg the first trucks run full, and the
last load goes to the first truck, from the last place on, that accepts it. Each piece of a pledge
is one process with one order a leg. Each side then signs; a side that does not sign pays, from its
deposit, each side that did.

Six parts:

  1. Places. No leg is oversold, later pledges change no earlier pledge's answer, and the loads
     never fall when pledges are added, so an outcome that works still works.
  2. The last load. A taker that exists still exists with more units; stating the true least load
     is a haulier's best answer for a given number of trucks.
  3. Deposits. A pledge's deposit fits in its bond; a truck's deposit covers what it can owe.
  4. Signing. Each side signs whatever the others do, so everyone signing is a Nash equilibrium of
     the signing step and the only one; whoever was ready is made whole; one owner of several
     parties pays every other haulier's payment to break a process.
  5. False freight. A haulier that orders from itself gains at most a bounded amount when the false
     units ride its own truck, and nothing when another truck carries them.
  6. Making the orders. Calling `place` is each party's best answer when nobody else has, and
     waiting is when another does.

What is NOT claimed. These are models of the rules, not the Solidity; the Foundry tests in
`test/composability/route/` hold the contract to the same rules. `truth_is_best` fixes the number
of trucks: when a statement changes how many trucks run, a false least load can pay in rare cases
(§ 63, accepted residuals). The false-freight bounds fix it too, and leave out the floor of the
contract's division, which moves a unit's price by less than one of the token's smallest units. The signing step is one shot, with each side's outside option given as
a number. After the commit the bonds are the Core's, and its two Nash equilibria are
`FigaroEquilibrium.lean`'s and `docs/THEORY.md`'s; nothing here is about them.

Dependency-free: core Lean 4 plus `omega`.
-/
set_option autoImplicit false

namespace FigaroRoute

/-! ## 1. Places: a pledge is on all its legs or on none -/

structure Pledge where
  q : Nat
  on : Nat → Bool

def fits (L : Nat) (cap load : Nat → Nat) (p : Pledge) : Bool :=
  (List.range L).all fun l => !p.on l || decide (load l + p.q ≤ cap l)

def add (load : Nat → Nat) (p : Pledge) : Nat → Nat :=
  fun l => if p.on l then load l + p.q else load l

/-- The loads once the pledges have been taken in order. -/
def fill (L : Nat) (cap : Nat → Nat) : (Nat → Nat) → List Pledge → (Nat → Nat)
  | load, [] => load
  | load, p :: ps => fill L cap (if fits L cap load p then add load p else load) ps

/-- Which pledges got their places. One answer a pledge: all its legs, or none. -/
def placed (L : Nat) (cap : Nat → Nat) : (Nat → Nat) → List Pledge → List Bool
  | _, [] => []
  | load, p :: ps =>
    fits L cap load p :: placed L cap (if fits L cap load p then add load p else load) ps

/-- No leg is ever sold beyond its trucks. -/
theorem never_overfull (L : Nat) (cap : Nat → Nat) (l : Nat) (hl : l < L) :
    ∀ (ps : List Pledge) (load : Nat → Nat), load l ≤ cap l → fill L cap load ps l ≤ cap l
  | [], _, h => h
  | p :: ps, load, h => by
    simp only [fill]
    apply never_overfull L cap l hl ps
    by_cases hf : fits L cap load p = true
    · rw [if_pos hf]
      unfold add
      by_cases ho : p.on l = true
      · rw [if_pos ho]
        have := (List.all_eq_true.mp hf) l (List.mem_range.mpr hl)
        simpa [ho] using this
      · rw [if_neg ho]; exact h
    · rw [if_neg hf]; exact h

/-- With the same trucks, pledges that come later change nothing for the earlier ones. -/
theorem order_is_kept (L : Nat) (cap : Nat → Nat) (more : List Pledge) :
    ∀ (ps : List Pledge) (load : Nat → Nat),
      placed L cap load (ps ++ more) = placed L cap load ps ++ placed L cap (fill L cap load ps) more
  | [], _ => rfl
  | p :: ps, load => by
    have ih := order_is_kept L cap more ps (if fits L cap load p then add load p else load)
    exact congrArg (List.cons (fits L cap load p)) ih

/-- The loads with `n l` trucks of `k l` units on leg `l`. -/
def loads (L : Nat) (k n : Nat → Nat) (ps : List Pledge) : Nat → Nat :=
  fill L (fun l => n l * k l) (fun _ => 0) ps

/-- An outcome WORKS, with truck `t l` named to take the last load of leg `l`: on each leg that runs,
the first `n l - 1` trucks are full and what is left is at least what the named truck asked for
(`_checkTakers`). -/
def Works (L : Nat) (k : Nat → Nat) (least : Nat → Nat → Nat) (ps : List Pledge) (n t : Nat → Nat) : Prop :=
  ∀ l, l < L → n l = 0 ∨ (n l - 1) * k l + least l (t l) ≤ loads L k n ps l

/-! ## A pledge never hurts -/

theorem fill_grows (L : Nat) (cap : Nat → Nat) (l : Nat) :
    ∀ (ps : List Pledge) (load : Nat → Nat), load l ≤ fill L cap load ps l
  | [], _ => Nat.le_refl _
  | p :: ps, load => by
    refine Nat.le_trans ?_ (fill_grows L cap l ps _)
    split
    · unfold add; split <;> omega
    · exact Nat.le_refl _

theorem fill_append (L : Nat) (cap : Nat → Nat) (more : List Pledge) :
    ∀ (ps : List Pledge) (load : Nat → Nat),
      fill L cap load (ps ++ more) = fill L cap (fill L cap load ps) more
  | [], _ => rfl
  | p :: ps, load =>
    fill_append L cap more ps (if fits L cap load p then add load p else load)

theorem loads_grow (L : Nat) (k n : Nat → Nat) (ps more : List Pledge) (l : Nat) :
    loads L k n ps l ≤ loads L k n (ps ++ more) l := by
  unfold loads; rw [fill_append]; exact fill_grows L _ l more _


/-- **An outcome that works still works after more pledges**, with the same takers. -/
theorem still_works (L : Nat) (k : Nat → Nat) (least : Nat → Nat → Nat) (ps more : List Pledge)
    (n t : Nat → Nat) (h : Works L k least ps n t) : Works L k least (ps ++ more) n t := by
  intro l hl
  rcases h l hl with h0 | h1
  · exact Or.inl h0
  · exact Or.inr (Nat.le_trans h1 (loads_grow L k n ps more l))

/-! ## 3. Deposits -/

/-- **A pledge's deposit fits in its bond.** The route requires `rise ≤ start`, and a leg's price is at
least `start`, so the top a pledge deposits for a unit is at most twice the price: the buyer's bond. -/
theorem deposit_fits_in_the_bond (start rise price : Int) (hs : rise ≤ start) (hp : start ≤ price) :
    start + rise ≤ 2 * price := by omega

/-! ## 4. Signing, and 2. the last load -/

def sum (f : Nat → Int) : Nat → Int
  | 0 => 0
  | n + 1 => sum f n + f n

theorem sum_nonneg (f : Nat → Int) : ∀ n, (∀ i, i < n → 0 ≤ f i) → 0 ≤ sum f n
  | 0, _ => by simp [sum]
  | n + 1, h => by
      have a := sum_nonneg f n (fun i hi => h i (by omega)); have b := h n (by omega); simp only [sum]; omega

theorem sum_le (f g : Nat → Int) : ∀ n, (∀ i, i < n → f i ≤ g i) → sum f n ≤ sum g n
  | 0, _ => by simp [sum]
  | n + 1, h => by
      have a := sum_le f g n (fun i hi => h i (by omega)); have b := h n (by omega); simp only [sum]; omega

theorem sum_add (f g : Nat → Int) : ∀ n, sum (fun i => f i + g i) n = sum f n + sum g n
  | 0 => by simp [sum]
  | n + 1 => by simp only [sum, sum_add f g n]; omega

/-! ## Everyone who was ready is made whole -/

/-- What the ready hauliers of a broken process are owed. -/
def owed (p : Nat → Int) (h : Nat → Bool) (n : Nat) : Int := sum (fun i => if h i then p i else 0) n
def missing (p : Nat → Int) (h : Nat → Bool) (n : Nat) : Int := sum (fun i => if h i then 0 else p i) n

theorem parts (p : Nat → Int) (h : Nat → Bool) (n : Nat) : owed p h n + missing p h n = sum p n := by
  unfold owed missing; rw [← sum_add]; congr 1; funext i; cases h i <;> simp

/-- Transfers in a broken process: what the not-ready side pays in all equals what the ready ones receive,
and is at most the sum of the process's payments, however many are missing. -/
theorem covered (p : Nat → Int) (h : Nat → Bool) (n : Nat) (hp : ∀ i, i < n → 0 ≤ p i) :
    owed p h n ≤ sum p n ∧ owed p h n + missing p h n ≤ sum p n := by
  have a := parts p h n
  have b : 0 ≤ missing p h n := sum_nonneg _ n (fun i hi => by cases h i <;> simp [hp i hi])
  omega

/-- Haulier's tokens and outside value, with `rest ≥ 0`: what it pays the other ready hauliers when it is missing. -/
def haulier (p c g rest : Int) (me s others : Bool) : Int :=
  match me, s, others with
  | true, true, true => p - c
  | true, _, _ => p
  | false, true, _ => g - p - rest
  | false, false, _ => g

/-- **A haulier signs whatever the others do**, if elsewhere pays less than this order and the gain given up by
signing is less than the order's payment. -/
theorem haulier_signs (p c g rest : Int) (s o : Bool) (hr : 0 ≤ rest) (hp : 0 ≤ p) (h1 : g < p) (h2 : g - (p - c) < p) :
    haulier p c g rest false s o < haulier p c g rest true s o := by
  cases s <;> cases o <;> simp [haulier] <;> omega

/-- **A ready haulier never loses by another's absence**: a broken process leaves it at least what the work would have. -/
theorem made_whole (p c g rest : Int) (s o : Bool) (hc : 0 ≤ c) :
    p - c ≤ haulier p c g rest true s o := by
  cases s <;> cases o <;> simp [haulier] <;> omega

/-- **Breaking a process is never free.** One owner of the shipper and of any set of the trucks (`mine`) breaks a process: some truck
of its own does not sign, everyone else (`¬ mine`) does. What leaves its wallets is the full payment of every other haulier. -/
def coalition (p : Nat → Int) (mine : Nat → Bool) (n : Nat) : Int := -(sum (fun i => if mine i then 0 else p i) n)

theorem breaking_costs (p : Nat → Int) (mine : Nat → Bool) (n v : Nat) (hp : ∀ i, i < n → 0 ≤ p i)
    (hv : v < n) (hm : mine v = false) : coalition p mine n ≤ -(p v) := by
  have key : ∀ m, m ≤ n → v < m → p v ≤ sum (fun i => if mine i then 0 else p i) m := by
    intro m
    induction m with
    | zero => intro _ h; omega
    | succ m ih =>
      intro hle h
      by_cases e : v = m
      · subst e
        have := sum_nonneg (fun i => if mine i then 0 else p i) v
          (fun i hi => by
            have a := hp i (by omega)
            show 0 ≤ (if mine i = true then 0 else p i)
            split <;> omega)
        simp only [sum, hm]; simp; omega
      · have a := ih (by omega) (by omega)
        have b : 0 ≤ (if mine m then 0 else p m) := by cases mine m <;> simp [hp m (by omega)]
        simp only [sum]; omega
  have := key n (Nat.le_refl n) hv
  unfold coalition; omega

/-- **The deposit that covers it.** If every process has the same units on each of its legs, a truck carrying loads `q r`
(at most `k` in all) owes at most `k` times the sum of the legs' highest prices: what `depositTruck` pulls. -/
theorem deposit_covers (q : Nat → Int) (m : Nat) (k top : Int) (pr : Nat → Int)
    (hq : ∀ r, r < m → 0 ≤ q r) (hk : sum q m ≤ k) (ht : 0 ≤ top) (hp : ∀ r, r < m → pr r ≤ top) :
    sum (fun r => q r * pr r) m ≤ k * top := by
  have a : sum (fun r => q r * pr r) m ≤ sum (fun r => q r * top) m :=
    sum_le _ _ m (fun r hr => Int.mul_le_mul_of_nonneg_left (hp r hr) (hq r hr))
  have b : ∀ m, sum (fun r => q r * top) m = sum q m * top := by
    intro m; induction m with
    | zero => simp [sum]
    | succ m ih => simp only [sum, ih, Int.add_mul]
  rw [b] at a
  exact Int.le_trans a (Int.mul_le_mul_of_nonneg_right hk ht)

/-! ## The last load goes to the first truck that accepts it -/

/-- The first truck from place `i` on, among the `fuel` that follow, that accepts `r` units. -/
def taker (least : Nat → Nat) (r : Nat) : Nat → Nat → Option Nat
  | _, 0 => none
  | i, f + 1 => if least i ≤ r then some i else taker least r (i + 1) f

theorem taker_exists (least : Nat → Nat) (r : Nat) : ∀ f i j, i ≤ j → j < i + f → least j ≤ r →
    ∃ t, taker least r i f = some t
  | 0, i, j, h1, h2, _ => by omega
  | f + 1, i, j, h1, h2, h3 => by
      by_cases e : least i ≤ r
      · exact ⟨i, by simp [taker, e]⟩
      · have : i ≠ j := fun x => e (x ▸ h3)
        obtain ⟨t, ht⟩ := taker_exists least r f (i + 1) j (by omega) (by omega) h3
        exact ⟨t, by simp [taker, e, ht]⟩

theorem taker_accepts (least : Nat → Nat) (r : Nat) : ∀ f i t, taker least r i f = some t →
    least t ≤ r ∧ i ≤ t ∧ t < i + f
  | 0, i, t, h => by simp [taker] at h
  | f + 1, i, t, h => by
      by_cases e : least i ≤ r
      · simp [taker, e] at h; subst h; omega
      · simp [taker, e] at h; have := taker_accepts least r f (i + 1) t h; omega

/-- **A taker is still there with more units and more trucks.**
So one willing truck, wherever it stands from place n-1 on, is enough; a truck asking for more stops nobody. -/
theorem still_taken (least : Nat → Nat) (r r' i f f' t : Nat) (hr : r ≤ r') (hf : f ≤ f')
    (h : taker least r i f = some t) : ∃ t', taker least r' i f' = some t' := by
  have a := taker_accepts least r f i t h
  exact taker_exists least r' f' i t (by omega) (by omega) (by omega)

/-- What truck `me` earns from the partial load if it is given it. -/
def gets (rev cost : Int) (t : Option Nat) (me : Nat) : Int := if t = some me then rev - cost else 0

/-- **Stating the true least load is the best answer**, for a given number of trucks: with load `r`, a truck that says
its true least load (`true ≤ r` exactly when the load pays) does at least as well as with any other figure `x`. -/
theorem truth_is_best (least : Nat → Nat) (rev cost : Int) (r me x : Nat)
    (honest : least me ≤ r ↔ cost ≤ rev) : ∀ f i,
    gets rev cost (taker (fun j => if j = me then x else least j) r i f) me ≤ gets rev cost (taker least r i f) me := by
  intro f
  induction f with
  | zero => intro i; simp [taker]
  | succ f ih =>
    intro i
    by_cases e : i = me
    · subst e
      have later : ∀ (l : Nat → Nat), taker l r (i + 1) f ≠ some i := by
        intro l h; have := taker_accepts l r f (i + 1) i h; omega
      by_cases a : least i ≤ r <;> by_cases b : x ≤ r <;> simp [taker, a, b, gets, later] <;> omega
    · by_cases a : least i ≤ r
      · simp [taker, e, a, gets]
      · simp only [taker, e, a, if_false]; exact ih (i + 1)

/-! ## Everyone signing is the only Nash equilibrium of the signing step -/

/-- All hauliers below `n` are ready. -/
def allReady (h : Nat → Bool) : Nat → Bool
  | 0 => true
  | n + 1 => allReady h n && h n

/-- What the shipper gets: `w` is what the carriage is worth to it, `u` what it could gain elsewhere by
not signing. Ready with every haulier ready, it pays the payments and has the carriage. Ready with
hauliers missing, each missing haulier pays it its own order's payment. Not ready, it pays each ready
haulier its order's payment. -/
def shipper (w u : Int) (p : Nat → Int) (h : Nat → Bool) (n : Nat) (me : Bool) : Int :=
  if me then
    (if allReady h n then w - sum p n else missing p h n)
  else u - owed p h n

theorem all_paid (p : Nat → Int) (h : Nat → Bool) : ∀ n, allReady h n = true → owed p h n = sum p n
  | 0, _ => by simp [owed, sum]
  | n + 1, a => by
      simp only [allReady, Bool.and_eq_true] at a
      have ih := all_paid p h n a.1
      unfold owed at ih ⊢
      simp [sum, ih, a.2]

/-- **The shipper signs whatever the hauliers do**, if elsewhere gains it less than the payments, and no
more than the payments above what this carriage gains it. -/
theorem shipper_signs (w u : Int) (p : Nat → Int) (h : Nat → Bool) (n : Nat)
    (hp : ∀ i, i < n → 0 ≤ p i) (h1 : u < sum p n) (h2 : u - (w - sum p n) < sum p n) :
    shipper w u p h n false < shipper w u p h n true := by
  have e := parts p h n
  have m : 0 ≤ missing p h n := sum_nonneg _ n (fun i hi => by cases h i <;> simp [hp i hi])
  cases a : allReady h n
  · simp [shipper, a]; omega
  · have b := all_paid p h n a
    simp [shipper, a]; omega

/-- Every haulier but `i` is ready. -/
def othersReady (h : Nat → Bool) (n i : Nat) : Bool := allReady (fun j => if j = i then true else h j) n

/-- A profile is a Nash equilibrium of the signing step: nobody gains by changing only its own choice.
`rest i ≥ 0` is what haulier `i` pays the other ready hauliers when it is missing. -/
def Nash (w u : Int) (p c g rest : Nat → Int) (n : Nat) (s : Bool) (h : Nat → Bool) : Prop :=
  shipper w u p h n (!s) ≤ shipper w u p h n s ∧
  ∀ i, i < n → haulier (p i) (c i) (g i) (rest i) (!h i) s (othersReady h n i)
             ≤ haulier (p i) (c i) (g i) (rest i) (h i) s (othersReady h n i)

/-- **Everyone signing is a Nash equilibrium of the signing step, and the only one**, for any number of
hauliers. Each signs because the others' deposits stand behind their signing as its own stands behind
its own. -/
theorem all_sign_is_the_only_nash (w u : Int) (p c g rest : Nat → Int) (n : Nat) (s : Bool) (h : Nat → Bool)
    (hp : ∀ i, i < n → 0 ≤ p i) (hr : ∀ i, i < n → 0 ≤ rest i)
    (hs1 : u < sum p n) (hs2 : u - (w - sum p n) < sum p n)
    (hh : ∀ i, i < n → g i < p i ∧ g i - (p i - c i) < p i) :
    Nash w u p c g rest n s h ↔ (s = true ∧ ∀ i, i < n → h i = true) := by
  have S := shipper_signs w u p h n hp hs1 hs2
  constructor
  · intro ⟨a, b⟩
    refine ⟨?_, ?_⟩
    · cases s
      · simp at a; omega
      · rfl
    · intro i hi
      have H := haulier_signs (p i) (c i) (g i) (rest i) s (othersReady h n i) (hr i hi) (hp i hi)
        (hh i hi).1 (hh i hi).2
      have B := b i hi
      cases e : h i
      · rw [e] at B; simp at B; omega
      · rfl
  · intro ⟨a, b⟩
    subst a
    refine ⟨by simp; omega, ?_⟩
    intro i hi
    have H := haulier_signs (p i) (c i) (g i) (rest i) true (othersReady h n i) (hr i hi) (hp i hi)
      (hh i hi).1 (hh i hi).2
    rw [b i hi]; simp; omega

/-- **Without the deposits it is lost.** Two sides, and nothing moves when one does not sign: if elsewhere
pays a side more than this order, it leaves, and nobody signing is a Nash equilibrium too. -/
def bare (gain other : Int) (me they : Bool) : Int :=
  if me then (if they then gain else 0) else other

theorem no_deposit_no_trust (gain other : Int) (h : gain < other) (h0 : 0 ≤ other) :
    bare gain other true true < bare gain other false true ∧
    bare gain other true false ≤ bare gain other false false := by
  simp [bare]; omega

/-! ## 5. False freight: units a haulier orders from itself, from another wallet

Such an order is signed and resolved, so no deposit is lost. On a leg whose trucks hold `n * k` units, `x` more
units raise the price of a unit by `rise * x / (n * k)` (`priceOf`), and with it what the haulier is paid for
the `t` real units it carries. The amounts below are times that capacity. -/

/-- What `x` false units bring the `t` real units of one truck, times the leg's capacity. -/
def falseFreight (rise t x : Nat) : Nat := t * (rise * x)

theorem four_mul_le_sq (t x : Nat) : 4 * (t * x) ≤ (t + x) * (t + x) := by
  have key : ∀ m d : Nat, 4 * ((m + d) * m) ≤ (m + d + m) * (m + d + m) := by
    intro m d
    have h : (m + d + m) * (m + d + m) = 4 * ((m + d) * m) + d * d := by
      simp only [Nat.mul_add, Nat.add_mul, Nat.mul_comm d m]; omega
    omega
  rcases Nat.le_total x t with h | h
  · obtain ⟨d, rfl⟩ := Nat.exists_eq_add_of_le h; exact key x d
  · obtain ⟨d, rfl⟩ := Nat.exists_eq_add_of_le h
    have := key t d
    rw [Nat.mul_comm t (t + d), Nat.add_comm t (t + d)]; exact this

/-- **Riding the haulier's own truck, false freight brings at most `rise * k / (4 * n)`:** real and false units
share the truck's `k` places. Times the capacity `n * k` and by 4: `4 * falseFreight ≤ rise * k * k`. Since a route
has `rise ≤ start`, that is at most a quarter of a full truck's payment at the start price, among `n` trucks a
quarter of an `n`-th. -/
theorem false_freight_capped (rise t x k : Nat) (h : t + x ≤ k) : 4 * falseFreight rise t x ≤ rise * (k * k) := by
  have h1 := four_mul_le_sq t x
  have h2 : (t + x) * (t + x) ≤ k * k := Nat.mul_le_mul h h
  have h3 := Nat.mul_le_mul_left rise (Nat.le_trans h1 h2)
  have e : 4 * falseFreight rise t x = rise * (4 * (t * x)) := by
    unfold falseFreight; rw [Nat.mul_left_comm t rise x, Nat.mul_left_comm 4 rise]
  omega

/-- **Carried by another haulier's truck, false freight never pays:** each false unit costs its price `p`, paid
to that haulier, and `rise ≤ start ≤ p`. Times the capacity `n * k`. -/
theorem false_freight_on_another_truck_never_pays (t x k n rise p : Nat) (ht : t ≤ k) (hr : rise ≤ p)
    (hn : 1 ≤ n) : falseFreight rise t x ≤ (x * p) * (n * k) := by
  unfold falseFreight
  have a : t * (rise * x) ≤ k * (p * x) := Nat.mul_le_mul ht (Nat.mul_le_mul_right x hr)
  have b : k * (p * x) ≤ (n * k) * (p * x) := Nat.mul_le_mul_right _ (by
    calc k = 1 * k := (Nat.one_mul k).symm
      _ ≤ n * k := Nat.mul_le_mul_right k hn)
  calc t * (rise * x) ≤ (n * k) * (p * x) := Nat.le_trans a b
    _ = (x * p) * (n * k) := by rw [Nat.mul_comm (n * k), Nat.mul_comm p x]

/-- A truck of 24 units on a leg of one truck, rise 30: 19 real units and 5 false bring 2,850 / 24, about 119.
The most, 12 and 12, is 4,320 / 24 = 180. -/
theorem example_false_freight : falseFreight 30 19 5 = 2850 ∧ falseFreight 30 12 12 = 4320 := by decide

/-! ## 6. Making the orders: who calls `place`

Until `place` has gone through a pledge, that pledge has no orders and its deposit does not come back, and the
trucks' orders do not exist either. So every party of the route needs the call made, and one call serves all.
`d` is what the call frees for a party, `g` the gas of making it. -/

/-- What a party has, by whether another party calls and whether it calls itself. -/
def placing (d g : Int) (another me : Bool) : Int :=
  if me then d - g else if another then d else 0

/-- **When nobody else calls, calling is the best answer**, as long as the gas is less than what the call frees.
So nobody calling is not a Nash equilibrium. -/
theorem calls_when_nobody_else (d g : Int) (h : g < d) : placing d g false false < placing d g false true := by
  simp [placing]; omega

/-- **When another calls, waiting is the best answer.** So the Nash equilibria are the outcomes in which exactly
one party calls. Which party is not settled here: the parties of a route settle it among themselves. -/
theorem waits_when_another_calls (d g : Int) (h : 0 < g) : placing d g true true < placing d g true false := by
  simp [placing]; omega

/-- A first truck asks 24 units, the second 1, and 20 are left: the second takes them. -/
theorem example_taker : taker (fun j => if j = 0 then 24 else 1) 20 0 2 = some 1 := by decide
/-! ## 7. Committing a process: who calls `commitProcess`, and who pays the order fee

Once every side of a process is ready, anyone may call `commitProcess`, and one call serves all its sides. Until
it is called nothing is committed, and after the end of commits each side only takes its own back. `v` is what the
committed process is worth to a party above taking its own back, `g` the gas of the call, `f` the order fee the
site and the SDK send with a commit (`docs/DESIGN_DECISIONS.md` § 62). The caller pays both. -/

/-- What a party has, by whether another party calls and whether it calls itself. -/
def committing (v g f : Int) (another me : Bool) : Int :=
  if me then v - (g + f) else if another then v else 0

/-- **When nobody else calls, calling is the best answer**, as long as the gas and the fee together are less than
what the committed process is worth to the party. So a ready process that nobody commits is not a Nash
equilibrium. -/
theorem commits_when_nobody_else (v g f : Int) (h : g + f < v) :
    committing v g f false false < committing v g f false true := by
  simp [committing]; omega

/-- **When another calls, waiting is the best answer.** So the Nash equilibria are the outcomes in which exactly
one party calls, and that party pays the fee with its gas. No rule names it. -/
theorem waits_when_another_commits (v g f : Int) (hg : 0 < g) (hf : 0 ≤ f) :
    committing v g f true true < committing v g f true false := by
  simp [committing]; omega

/-- **With the fee a third of the gas**, calling is the best answer when nobody else calls as long as four thirds
of the gas is less than what the process is worth to the party. -/
theorem commits_with_the_fee_a_third_of_the_gas (v g f : Int) (hf : 3 * f = g) (h : 4 * g < 3 * v) :
    committing v g f false false < committing v g f false true :=
  commits_when_nobody_else v g f (by omega)

/-- **The fee moves the threshold and nothing else.** A party for which the call is worth making with the fee
would make it without. -/
theorem the_fee_only_raises_the_threshold (v g f : Int) (hf : 0 ≤ f) (h : g + f < v) : g < v := by omega


end FigaroRoute
