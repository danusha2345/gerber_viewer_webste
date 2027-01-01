/-!
Formal verification of `app/src/core/indexGeometry.ts`:
- Power-of-two hash table sizing (mask indexing invariant)
- Load factor bound (≤ 0.7) guaranteeing linear-probing termination
- WebGL2 primitive-restart (`0xffff` = 65535) avoidance for `Uint16Array` indices
-/

namespace GerberVerify.IndexGeometry

/-- `computeSlots`: mirrors `let slots = 32; while (slots < vertices * 0.35 && slots < 2**21) slots *= 2;` -/
def isPow2 (n : Nat) : Prop := ∃ k : Nat, n = 2 ^ k

def growSlots (slots target maxSlots : Nat) : Nat :=
  if h : 0 < slots ∧ slots < target ∧ slots < maxSlots then
    growSlots (slots * 2) target maxSlots
  else
    slots
termination_by maxSlots - slots
decreasing_by
  have : slots * 2 > slots := by omega
  omega

/-- `growSlots` always produces a power of two when initialized with `slots = 32 = 2^5`. -/
theorem growSlots_pow2 (slots target maxSlots : Nat) (h : isPow2 slots) :
    isPow2 (growSlots slots target maxSlots) := by
  induction slots using growSlots.induct target maxSlots with
  | case1 s hcond ih =>
    rw [growSlots, dite_eq_left hcond]
    apply ih
    rcases h with ⟨k, rfl⟩
    exact ⟨k + 1, by rw [Nat.pow_succ]⟩
  | case2 s hcond =>
    rw [growSlots, dite_eq_right hcond]
    exact h

theorem slots_power_of_two (target : Nat) :
    isPow2 (growSlots 32 target (2 ^ 21)) := by
  apply growSlots_pow2
  exact ⟨5, by decide⟩

/-- Mirror of `limit = Math.min(Math.floor(slots * 0.7), Math.floor(vertices * 0.7))`
    using exact integer arithmetic `(slots * 7) / 10`. -/
def probeLimit (slots vertices : Nat) : Nat :=
  Nat.min ((slots * 7) / 10) ((vertices * 7) / 10)

/-- Whenever `slots ≥ 1` and we check `unique < probeLimit slots vertices`,
    the table strictly contains at least one empty slot (`unique < slots`),
    so open-addressing linear probing is guaranteed to terminate. -/
theorem probing_always_has_empty_slot (slots vertices unique : Nat)
    (_hs : slots ≥ 1)
    (hlim : unique < probeLimit slots vertices) :
    unique < slots := by
  unfold probeLimit at hlim
  have h1 : unique < (slots * 7) / 10 := Nat.lt_of_lt_of_le hlim (Nat.min_le_left _ _)
  have h2 : (slots * 7) / 10 < slots := by omega
  exact Nat.lt_trans h1 h2

/-- Even tighter: load factor stays strictly below 7/10 → at least 30% of slots remain free
    (for `slots = 32`, at most 22 entries inserted, leaving ≥ 10 empty slots). -/
theorem base_table_free_slots (vertices unique : Nat)
    (hlim : unique < probeLimit 32 vertices) :
    unique ≤ 21 := by
  unfold probeLimit at hlim
  have h1 : unique < (32 * 7) / 10 := Nat.lt_of_lt_of_le hlim (Nat.min_le_left _ _)
  omega

/-- Exact check for WebGL2 primitive restart reservation (`0xffff` = 65535):
    `unique < 65536 ? new Uint16Array(indices) : indices`.
    Every emitted vertex index satisfies `idx < unique`, so `idx ≤ 65534 < 65535`. -/
theorem uint16_no_primitive_restart (unique idx : Nat)
    (huse16 : unique < 65536)
    (hidx : idx < unique) :
    idx < 65535 := by
  omega

end GerberVerify.IndexGeometry
