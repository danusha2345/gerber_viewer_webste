/-!
Formal verification of `blood/excellon.blood` (compiled into `app/public/gerber_blood.wasm`):
- Fixed-width coordinate invariance to zero-suppression mode
- Counterexample proof for REAL BUG #1: `parse_kicad_format_comment` (`excellon.blood:82`)
  inverts `TZ` (`suppress_leading = !inside.contains("tz")`), causing a **100×** coordinate error!
- Counterexample proof for REAL BUG #2: `G85` slots (`excellon.blood:229–253`) never update
  `min_drill_mm`, returning `none` for slot-only drill files!
-/

namespace GerberVerify.Excellon

/-- Integer-scaled coordinate parser in micrometers (for metric `leading:trailing`).
    Model of `parse_excellon_coord` in `blood/excellon.blood:32–49` multiplied by `10^trailing`. -/
def parseCoordScaled (n digitLen leading trailing : Nat) (suppressLeading : Bool) : Nat :=
  let total := leading + trailing
  if suppressLeading then
    n
  else if digitLen < total then
    n * 10 ^ (total - digitLen)
  else
    n

/-- Mathematical theorem: when coordinates are fixed-width (`digitLen = leading + trailing`),
    the parsed value is 100% invariant to `suppressLeading` (TZ vs LZ)! -/
theorem fixed_width_invariant_to_mode (n leading trailing : Nat) :
    parseCoordScaled n (leading + trailing) leading trailing true =
    parseCoordScaled n (leading + trailing) leading trailing false := by
  simp [parseCoordScaled]

/-- Pure kernel-reducible substring check on character lists. -/
def containsChars (hay needle : List Char) : Bool :=
  match hay with
  | [] => needle.isEmpty
  | _ :: tl => needle.isPrefixOf hay || containsChars tl needle

/-- Buggy KiCad format parser from `blood/excellon.blood:82`:
    `let suppress_leading = !inside.contains("suppress_trailing") && !inside.contains("tz")` -/
def buggyKicadSuppressLeading (inside : String) : Bool :=
  let cs := inside.toList
  !containsChars cs "suppress_trailing".toList && !containsChars cs "tz".toList

/-- Spec Excellon TZ convention (matches `blood/excellon.blood:187` `if up.contains("TZ") { suppress_leading = true }`):
    `TZ` = Trailing Zeros included = Leading Zeros suppressed! -/
def specSuppressLeading (inside : String) : Bool :=
  let cs := inside.toList
  if containsChars cs "suppress_trailing".toList || containsChars cs "lz".toList then false
  else true

/-- REAL BUG #1 (confirmed live on `gerber_blood.wasm`):
    For `;FORMAT={3:3/ absolute / metric / tz}` and `X1000` (4 digits, 3:3 metric):
    - Spec (`TZ` → `suppress_leading = true`): `1000` µm = `1.0 mm`
    - Buggy (`!contains("tz")` → `suppress_leading = false`): `100_000` µm = `100.0 mm` (100× error!) -/
theorem buggy_kicad_tz_100x_error :
    let inside := "3:3/ absolute / metric / tz"
    let buggyVal := parseCoordScaled 1000 4 3 3 (buggyKicadSuppressLeading inside)
    let specVal  := parseCoordScaled 1000 4 3 3 (specSuppressLeading inside)
    buggyVal = 100000 ∧ specVal = 1000 ∧ buggyVal = 100 * specVal := by
  decide

/-- Model of `min_drill_mm` aggregation in `blood/excellon.blood:229–299`:
    `buggyMinDrill` only folds round hole diameters (`holes`), ignoring `slots`. -/
def foldMin (xs : List Nat) : Option Nat :=
  xs.foldl (fun acc d =>
    if d == 0 then acc
    else match acc with
      | none => some d
      | some cur => some (min cur d)) none

def buggyMinDrill (_slotDias holeDias : List Nat) : Option Nat :=
  foldMin holeDias

def specMinDrill (slotDias holeDias : List Nat) : Option Nat :=
  foldMin (slotDias ++ holeDias)

/-- REAL BUG #2 (confirmed live on `gerber_blood.wasm`):
    A slot-only drill file with `T1C0.8` (800 µm) reports `min_drill_mm = none` instead of `some 800`. -/
theorem buggy_slot_only_misses_min_drill :
    buggyMinDrill [800] [] = none ∧ specMinDrill [800] [] = some 800 := by
  decide

/-- FIXED KiCad format parser (`blood/excellon.blood:82`):
    `let suppress_leading = !inside.contains("suppress_trailing") && !inside.contains("lz")` -/
def fixedKicadSuppressLeading (inside : String) : Bool :=
  let cs := inside.toList
  !containsChars cs "suppress_trailing".toList && !containsChars cs "lz".toList

theorem fixed_kicad_tz_matches_spec :
    let inside := "3:3/ absolute / metric / tz"
    parseCoordScaled 1000 4 3 3 (fixedKicadSuppressLeading inside) = 1000 := by
  decide

/-- Even when round holes exist, a narrower slot tool (e.g., 300 µm slot + 800 µm holes) is missed. -/
theorem buggy_narrow_slot_underreported :
    buggyMinDrill [300] [800] = some 800 ∧ specMinDrill [300] [800] = some 300 := by
  decide

end GerberVerify.Excellon
