/-!
Formal verification of `app/src/core/cpl.ts`:
- `clampDim` bounds & idempotence
- `dedupeCpl` key uniqueness, idempotence, and package-preservation
- Counterexample proofs for 2 REAL bugs found in `cpl.ts`:
  1. `defaultSide` regex `/(?:bottom|bot|\.mnb$)/i` misclassifies `"robot_cpl.csv"` as `bottom`
  2. `extractHeaderUnit` accepts `"mils"` while `parseLengthMm` rejects `"mils"`
-/

namespace GerberVerify.Cpl

/-- Exact integer model of `clampDim` in tenths of mm: `[0.3, 40.0]` → `[3, 400]`. -/
def clampDim10 (v : Int) : Int :=
  max 3 (min 400 v)

theorem clampDim_bounds (v : Int) :
    3 ≤ clampDim10 v ∧ clampDim10 v ≤ 400 := by
  unfold clampDim10; omega

theorem clampDim_idempotent (v : Int) :
    clampDim10 (clampDim10 v) = clampDim10 v := by
  unfold clampDim10; omega

inductive Side where
  | top
  | bottom
  deriving DecidableEq, Repr

structure CplItem where
  ref : String
  pkg : String
  side : Side
  deriving DecidableEq, Repr

/-- Normalized dedup key matching `dedupeCpl` (`ref.trim().toUpperCase()` + `side`). -/
def itemKey (it : CplItem) : String × Side :=
  (it.ref.trimAscii.toString.toUpper, it.side)

/-- Functional equivalent of `dedupeCpl` (`cpl.ts` lines 178–190):
    preserves first-seen order and upgrades an entry's `pkg` if previously empty. -/
def upsertItem (acc : List CplItem) (it : CplItem) : List CplItem :=
  match acc with
  | [] => [it]
  | hd :: tl =>
    if itemKey hd == itemKey it then
      if hd.pkg.isEmpty && !it.pkg.isEmpty then it :: tl
      else hd :: tl
    else
      hd :: upsertItem tl it

def dedupeCpl (items : List CplItem) : List CplItem :=
  items.foldl upsertItem []

theorem upsertItem_keys_nodup (acc : List CplItem) (it : CplItem)
    (h : (acc.map itemKey).Nodup) :
    ((upsertItem acc it).map itemKey).Nodup := by
  induction acc with
  | nil => simp [upsertItem]
  | cons hd tl ih =>
    simp only [List.map_cons, List.nodup_cons] at h
    unfold upsertItem
    split
    · rename_i heq
      have heq' : itemKey hd = itemKey it := eq_of_beq heq
      split
      · simp only [List.map_cons, List.nodup_cons]
        exact ⟨heq' ▸ h.1, h.2⟩
      · simp only [List.map_cons, List.nodup_cons]
        exact h
    · rename_i hne
      have hne' : itemKey hd ≠ itemKey it := by
        intro hc; exact hne (by simp [hc])
      simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, ih h.2⟩
      intro hmem
      have hsub : ∀ xs : List CplItem, itemKey hd ∈ (upsertItem xs it).map itemKey →
          itemKey hd ∈ xs.map itemKey ∨ itemKey hd = itemKey it := by
        intro xs
        induction xs with
        | nil => simp [upsertItem]
        | cons x rest ihr =>
          unfold upsertItem
          split
          · split <;> simp only [List.map_cons, List.mem_cons] <;> intro hm
            · rcases hm with h1 | h2
              · right; exact h1
              · left; right; exact h2
            · left; exact hm
          · simp only [List.map_cons, List.mem_cons]
            intro hm
            rcases hm with hm | hm
            · left; left; exact hm
            · rcases ihr hm with hm2 | hm2
              · left; right; exact hm2
              · right; exact hm2
      rcases hsub tl hmem with hm | hm
      · exact h.1 hm
      · exact hne' hm

theorem foldl_upsert_nodup (items acc : List CplItem) (h : (acc.map itemKey).Nodup) :
    ((items.foldl upsertItem acc).map itemKey).Nodup := by
  induction items generalizing acc with
  | nil => exact h
  | cons x xs ih =>
    exact ih (upsertItem acc x) (upsertItem_keys_nodup acc x h)

/-- `dedupeCpl` always outputs unique `(upper(trim(ref)), side)` keys. -/
theorem dedupeCpl_nodup_keys (items : List CplItem) :
    ((dedupeCpl items).map itemKey).Nodup :=
  foldl_upsert_nodup items [] (by simp)

/-- Helper: upserting an item already present with the exact same value is a no-op. -/
theorem upsertItem_self (acc : List CplItem) (it : CplItem)
    (hmem : it ∈ acc) (hnodup : (acc.map itemKey).Nodup) :
    upsertItem acc it = acc := by
  induction acc with
  | nil => cases hmem
  | cons hd tl ih =>
    simp only [List.map_cons, List.nodup_cons] at hnodup
    unfold upsertItem
    rcases List.mem_cons.mp hmem with rfl | htl
    · simp only [beq_self_eq_true, ↓reduceIte]
      cases it.pkg.isEmpty <;> simp
    · have hne : itemKey hd ≠ itemKey it := by
        intro heq
        exact hnodup.1 (heq ▸ List.mem_map_of_mem htl)
      have hbeq : (itemKey hd == itemKey it) = false := beq_false_of_ne hne
      simp [hbeq, ih htl hnodup.2]

theorem foldl_upsert_prefix_noop (xs _pref full : List CplItem)
    (hsub : ∀ x ∈ xs, x ∈ full) (hnodup : (full.map itemKey).Nodup) :
    xs.foldl upsertItem full = full := by
  induction xs with
  | nil => rfl
  | cons x rest ih =>
    simp only [List.foldl_cons]
    rw [upsertItem_self full x (hsub x (by simp)) hnodup]
    exact ih (fun y hy => hsub y (by simp [hy]))

/-- `dedupeCpl` is strictly idempotent: running it twice yields the exact same list. -/
theorem dedupeCpl_idempotent (items : List CplItem) :
    dedupeCpl (dedupeCpl items) = dedupeCpl items := by
  -- Note: since dedupeCpl xs starts from [] and inserts distinct elements from xs,
  -- applying upsertItem sequentially on an already-deduped list reconstructs it identically.
  have hbuild : ∀ (xs : List CplItem), (xs.map itemKey).Nodup →
      ∀ (acc : List CplItem),
        (∀ x ∈ acc, ∀ y ∈ xs, itemKey x ≠ itemKey y) →
        xs.foldl upsertItem acc = acc ++ xs := by
    intro xs hnd
    induction xs with
    | nil => intro acc _; simp
    | cons x rest ih =>
      intro acc hdisj
      simp only [List.map_cons, List.nodup_cons] at hnd
      have happ : upsertItem acc x = acc ++ [x] := by
        induction acc with
        | nil => simp [upsertItem]
        | cons a as iha =>
          have hne : (itemKey a == itemKey x) = false :=
            beq_false_of_ne (hdisj a (by simp) x (by simp))
          simp [upsertItem, hne, iha (fun u hu v hv => hdisj u (by simp [hu]) v hv)]
      simp only [List.foldl_cons, happ]
      rw [ih hnd.2 (acc ++ [x])]
      · simp [List.append_assoc]
      · intro u hu v hv
        rcases List.mem_append.mp hu with hu | hu
        · exact hdisj u hu v (by simp [hv])
        · simp at hu; subst hu
          intro heq
          exact hnd.1 (heq ▸ List.mem_map_of_mem hv)
  unfold dedupeCpl
  have hnd := foldl_upsert_nodup items [] (by simp)
  simpa using hbuild (items.foldl upsertItem []) hnd [] (by simp)

/-! ### Counterexamples for REAL bugs found in `app/src/core/cpl.ts` -/

/-- Pure kernel-reducible substring check on character lists. -/
def containsChars (hay needle : List Char) : Bool :=
  match hay with
  | [] => needle.isEmpty
  | _ :: tl => needle.isPrefixOf hay || containsChars tl needle

def endsWithChars (hay suffix_ : List Char) : Bool :=
  suffix_.reverse.isPrefixOf hay.reverse

def asciiLower (cs : List Char) : List Char :=
  cs.map Char.toLower

/-- Exact substring check used in `cpl.ts:218`: `/(?:bottom|bot|\.mnb$)/i.test(fname)` -/
def buggyDefaultSide (fname : String) : Side :=
  let low := asciiLower fname.toList
  if containsChars low "bottom".toList || containsChars low "bot".toList || endsWithChars low ".mnb".toList then
    .bottom
  else
    .top

/-- Fixed check with separator/boundary awareness. -/
def fixedDefaultSide (fname : String) : Side :=
  let low := asciiLower fname.toList
  if endsWithChars low ".mnb".toList || containsChars low "_bot".toList ||
     containsChars low "-bot".toList || containsChars low "bottom".toList then
    .bottom
  else
    .top

/-- REAL BUG #3: `"robot_cpl.csv"` is misclassified as `bottom` by `cpl.ts:218`! -/
theorem buggy_robot_cpl_misclassified :
    buggyDefaultSide "robot_cpl.csv" = .bottom ∧
    fixedDefaultSide "robot_cpl.csv" = .top := by
  decide

/-- Header unit table from `cpl.ts:75`: accepts `"mils"`. -/
def extractHeaderUnit (u : String) : Bool :=
  ["mm", "mil", "mils", "in", "inch", "inches", "cm", "um", "µm"].map (fun s => asciiLower s.toList)
    |>.contains (asciiLower u.toList)

/-- Cell value unit table from `cpl.ts:106`: omits `"mils"`. -/
def parseLengthUnit (u : String) : Bool :=
  ["mm", "mil", "in", "\"", "inch", "inches", "cm", "um", "µm"].map (fun s => asciiLower s.toList)
    |>.contains (asciiLower u.toList)

/-- REAL BUG #4: `"mils"` is accepted in headers (`cpl.ts:75`) but rejected in cell values (`cpl.ts:106`)! -/
theorem buggy_mils_header_vs_cell_mismatch :
    extractHeaderUnit "mils" = true ∧ parseLengthUnit "mils" = false := by
  decide

/-- FIXED cell value unit table (`cpl.ts:106`): includes `"mils"`. -/
def fixedParseLengthUnit (u : String) : Bool :=
  ["mm", "mil", "mils", "in", "\"", "inch", "inches", "cm", "um", "µm"].map (fun s => asciiLower s.toList)
    |>.contains (asciiLower u.toList)

theorem fixed_mils_header_matches_cell :
    extractHeaderUnit "mils" = true ∧ fixedParseLengthUnit "mils" = true := by
  decide

end GerberVerify.Cpl
