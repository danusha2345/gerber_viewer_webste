/-!
Formal verification of:
- `app/src/core/analysis.ts` (`fixNumberedSides`, `fixAllegroSides`)
- `app/src/core/exportPng.ts` (`computePngDimensions`)
- `app/src/core/metrics.ts` (`computeMetrics`)
-/

namespace GerberVerify.AnalysisAndExport

/-! ### 1. `app/src/core/analysis.ts` -/

inductive Side where
  | top
  | bottom
  | inner
  deriving DecidableEq, Repr

/-- Exact side mapping of `fixNumberedSides` (`analysis.ts:57`). -/
def numberedSide (n : Nat) : Side :=
  if n == 0 then .bottom
  else if n == 1 then .top
  else .inner

/-- Completeness theorem for `fixNumberedSides`:
    If `ns` is a duplicate-free list of naturals where every element is `≤ max`,
    and `ns.length = max + 1` with `max ≥ 1`, then both `0` (`bottom`) and `1` (`top`)
    must appear in `ns` (by pigeonhole over `Finset` / list length). -/
def allRange (m : Nat) : List Nat := List.range (m + 1)

theorem mem_of_nodup_subset_range (ns : List Nat) (m : Nat)
    (hnd : ns.Nodup)
    (hsub : ∀ x ∈ ns, x ≤ m)
    (hlen : ns.length = m + 1) :
    ∀ k ≤ m, k ∈ ns := by
  intro k hk
  cases hdec : decide (k ∈ ns) with
  | true => exact of_decide_eq_true hdec
  | false =>
    have hnot : k ∉ ns := of_decide_eq_false hdec
    have hsub2 : ∀ x ∈ ns, x ∈ (List.range (m + 1)).erase k := by
      intro x hx
      refine (List.mem_erase_of_ne ?_).mpr ?_
      · intro heq; exact hnot (heq ▸ hx)
      · exact List.mem_range.mpr (by have := hsub x hx; omega)
    have hlen_le : ns.length ≤ ((List.range (m + 1)).erase k).length := by
      have hperm : ∀ (l₁ l₂ : List Nat), l₁.Nodup → (∀ x ∈ l₁, x ∈ l₂) → l₁.length ≤ l₂.length := by
        intro l₁
        induction l₁ with
        | nil => intro _ _ _; exact Nat.zero_le _
        | cons a tl ih =>
          intro l₂ hnd' hsub'
          simp only [List.nodup_cons] at hnd'
          have ha : a ∈ l₂ := hsub' a (by simp)
          have htl := ih (l₂.erase a) hnd'.2 (by
            intro x hx
            refine (List.mem_erase_of_ne ?_).mpr ?_
            · intro heq; exact hnd'.1 (heq ▸ hx)
            · exact hsub' x (by simp [hx]))
          have hlerase : (l₂.erase a).length + 1 = l₂.length := by
            rw [List.length_erase_of_mem ha]
            have hpos : 0 < l₂.length := List.length_pos_of_mem ha
            omega
          simp only [List.length_cons]
          omega
      exact hperm ns ((List.range (m + 1)).erase k) hnd hsub2
    have hkin : k ∈ List.range (m + 1) := List.mem_range.mpr (by omega)
    rw [List.length_erase_of_mem hkin, List.length_range] at hlen_le
    omega

theorem fixNumberedSides_complete (ns : List Nat) (m : Nat)
    (hnd : ns.Nodup)
    (hsub : ∀ x ∈ ns, x ≤ m)
    (hlen : ns.length = m + 1)
    (hge1 : m ≥ 1) :
    (0 ∈ ns ∧ numberedSide 0 = .bottom) ∧
    (1 ∈ ns ∧ numberedSide 1 = .top) ∧
    (∀ k, 2 ≤ k → k ≤ m → k ∈ ns ∧ numberedSide k = .inner) := by
  have hall := mem_of_nodup_subset_range ns m hnd hsub hlen
  refine ⟨⟨hall 0 (by omega), rfl⟩, ⟨hall 1 (by omega), rfl⟩, ?_⟩
  intro k hk2 hkm
  refine ⟨hall k hkm, ?_⟩
  unfold numberedSide
  have h0 : (k == 0) = false := beq_false_of_ne (by omega)
  have h1 : (k == 1) = false := beq_false_of_ne (by omega)
  simp [h0, h1]

/-- Exact `fixAllegroSides` logic (`analysis.ts:68–73`) on list of layer numbers. -/
def allegroAssign (ns : List Nat) : List Side :=
  match ns with
  | [] => []
  | hd :: tl =>
    let mn := tl.foldl min hd
    let mx := tl.foldl max hd
    ns.map (fun n => if n == mn then .top else if n == mx then .bottom else .inner)

/-- FIXED `fixAllegroSides` (`analysis.ts:68`): returns unchanged when `min == max`. -/
def fixedAllegroAssign (ns : List Nat) : List Side :=
  match ns with
  | [] => []
  | hd :: tl =>
    let mn := tl.foldl min hd
    let mx := tl.foldl max hd
    if mn == mx then ns.map (fun _ => .inner)
    else ns.map (fun n => if n == mn then .top else if n == mx then .bottom else .inner)

theorem fixed_allegro_dup_stays_inner :
    fixedAllegroAssign [1, 1] = [.inner, .inner] := by
  decide

/-- REAL BUG #6 (confirmed live): duplicate `lyr1.art` gives `min = max = 1`,
    assigning `.top` to BOTH layers and zero `.bottom` layers! -/
theorem buggy_allegro_dup_no_bottom :
    allegroAssign [1, 1] = [.top, .top] ∧
    .bottom ∉ allegroAssign [1, 1] := by
  decide

/-! ### 2. `app/src/core/exportPng.ts` -/

def MAX_SIDE : Nat := 8000

/-- Exact integer clamping model for positive `(pw, ph)` in `exportPng.ts:28–30`. -/
def clampPngPos (pw ph : Nat) : Nat × Nat :=
  let m := max pw (max ph 1)
  if m ≤ MAX_SIDE then
    (pw, ph)
  else
    ((pw * MAX_SIDE) / m, (ph * MAX_SIDE) / m)

/-- For all positive `(pw, ph)`, clamped PNG dimensions never exceed `MAX_SIDE = 8000`. -/
theorem exportPng_clamped_le_max (pw ph : Nat) :
    (clampPngPos pw ph).1 ≤ MAX_SIDE ∧ (clampPngPos pw ph).2 ≤ MAX_SIDE := by
  unfold clampPngPos MAX_SIDE
  dsimp only
  split
  · rename_i hle
    exact ⟨Nat.le_trans (Nat.le_max_left _ _) hle,
           Nat.le_trans (Nat.le_trans (Nat.le_max_left _ _) (Nat.le_max_right _ _)) hle⟩
  · constructor
    · have hm : pw ≤ max pw (max ph 1) := Nat.le_max_left _ _
      exact Nat.div_le_of_le_mul (by
        calc pw * 8000 ≤ max pw (max ph 1) * 8000 := Nat.mul_le_mul_right 8000 hm)
    · have hm : ph ≤ max pw (max ph 1) := Nat.le_trans (Nat.le_max_left _ _) (Nat.le_max_right _ _)
      exact Nat.div_le_of_le_mul (by
        calc ph * 8000 ≤ max pw (max ph 1) * 8000 := Nat.mul_le_mul_right 8000 hm)

/-- Signed model showing `exportPng.ts:25–30` on negative `viewBox` width/height:
    `k = min(1, 8000 / max(pw, ph, 1)) = 1`, leaving `pw = -472 < 0` and `effDpi = 1200` unscaled! -/
def buggyPngSigned (pw ph dpi : Int) : Int × Int × Int :=
  let m := max pw (max ph 1)
  if m ≤ 8000 then (pw, ph, dpi)
  else ((pw * 8000) / m, (ph * 8000) / m, dpi * 8000 / m)

theorem buggy_exportPng_negative_unscaled :
    buggyPngSigned (-472) (-236) 1200 = (-472, -236, 1200) := by
  decide

/-! ### 3. `app/src/core/metrics.ts` -/

structure LayerRec where
  enabled : Bool
  isCopper : Bool
  isOutline : Bool
  deriving DecidableEq, Repr

def copperCount (layers : List LayerRec) : Nat :=
  (layers.filter (fun l => l.enabled && l.isCopper)).length

def hasOutline (layers : List LayerRec) : Bool :=
  layers.any (fun l => l.isOutline)

/-- Copper layer count is always bounded by total layer count. -/
theorem metrics_copper_le_layers (layers : List LayerRec) :
    copperCount layers ≤ layers.length := by
  unfold copperCount
  exact List.length_filter_le _ _

/-- Outline detection in `metrics.ts:19` intentionally checks ALL layers,
    even when the outline layer is disabled in the mapping table. -/
theorem metrics_outline_independent_of_enabled (l : LayerRec) (h : l.isOutline = true) :
    hasOutline [{ l with enabled := false }] = true := by
  simp [hasOutline, h]

end GerberVerify.AnalysisAndExport
