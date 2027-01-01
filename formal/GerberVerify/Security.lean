/-!
Formal verification of security boundaries in:
- `app/src/core/bridge.ts` (`parentOrigin`, `send`, `postQuote`)
- `desktop/src/main.rs` (`hex_val`, `percent_decode`, traversal guard, route normalization)
-/

namespace GerberVerify.Security

/-! ### 1. `app/src/core/bridge.ts` -/

inductive Protocol where
  | http
  | https
  | javascript
  | data
  | file
  | other
  deriving DecidableEq, Repr

structure ParsedUrl where
  protocol : Protocol
  origin : String
  deriving DecidableEq, Repr

inductive OriginResult where
  | exact (proto : Protocol) (origin : String)
  | wildcard
  deriving DecidableEq, Repr

def acceptOrigin (u : ParsedUrl) : Option OriginResult :=
  match u.protocol with
  | .http  => some (.exact .http u.origin)
  | .https => some (.exact .https u.origin)
  | _      => none

def resolveParentOrigin (param : Option ParsedUrl) (referrer : Option ParsedUrl) : OriginResult :=
  match param.bind acceptOrigin with
  | some o => o
  | none =>
    match referrer.bind acceptOrigin with
    | some o => o
    | none   => .wildcard

/-- Any non-wildcard origin resolved by `bridge.ts` strictly has protocol `http` or `https`. -/
theorem resolveParentOrigin_safe_protocol
    (param referrer : Option ParsedUrl) (p : Protocol) (o : String)
    (h : resolveParentOrigin param referrer = .exact p o) :
    p = .http ∨ p = .https := by
  unfold resolveParentOrigin at h
  cases hp : param.bind acceptOrigin with
  | some o1 =>
    simp [hp] at h
    cases param with
    | none => simp at hp
    | some u =>
      simp [acceptOrigin] at hp
      cases hu : u.protocol <;> simp [hu] at hp
      · cases hp; cases h; left; rfl
      · cases hp; cases h; right; rfl
  | none =>
    simp [hp] at h
    cases referrer with
    | none => simp at h
    | some u =>
      simp [acceptOrigin] at h
      cases hu : u.protocol <;> simp [hu] at h
      · left; exact h.1.symm
      · right; exact h.1.symm

inductive MsgType where
  | ready
  | reset
  | metrics
  | quote
  deriving DecidableEq, Repr

structure BridgeMsg where
  type : MsgType
  hasFile : Bool
  deriving DecidableEq, Repr

/-- Exact sanitization in `bridge.ts` line 55:
    `if (targetOrigin === '*' && msg.type === 'gerber-viewer:quote' && msg.file != null) msg = { ...msg, file: null };` -/
def sanitizeSend (target : OriginResult) (msg : BridgeMsg) : BridgeMsg :=
  if target == .wildcard && msg.type == .quote && msg.hasFile then
    { msg with hasFile := false }
  else
    msg

/-- `postQuote` can NEVER send a `File` payload to targetOrigin `"*"`. -/
theorem send_never_leaks_file_to_wildcard (msg : BridgeMsg) (ht : msg.type = .quote) :
    (sanitizeSend .wildcard msg).hasFile = false := by
  unfold sanitizeSend
  cases hf : msg.hasFile <;> simp [ht, hf]

/-! ### 2. `desktop/src/main.rs` -/

/-- Exact `hex_val` from `desktop/src/main.rs` lines 83–90. -/
def hexVal (b : UInt8) : Option UInt8 :=
  if 48 ≤ b && b ≤ 57 then some (b - 48)
  else if 97 ≤ b && b ≤ 102 then some (b - 87)
  else if 65 ≤ b && b ≤ 70 then some (b - 55)
  else none

/-- Every decimal ASCII digit `'0'..'9'` decodes to its exact numeric value `0..9`. -/
theorem hexVal_roundtrip_digit (b : UInt8) (hlo : 48 ≤ b) (hhi : b ≤ 57) :
    hexVal b = some (b - 48) := by
  unfold hexVal
  simp [hlo, hhi]

/-- Exact single-pass `percent_decode` on byte lists (`desktop/src/main.rs` lines 65–81),
    written structurally with fuel so kernel evaluation is immediate without axioms. -/
def percentDecodeFuel : Nat → List UInt8 → List UInt8
  | 0, xs => xs
  | _ + 1, [] => []
  | n + 1, 0x25 :: h :: l :: rest =>
    match hexVal h, hexVal l with
    | some hv, some lv => ((hv <<< 4) ||| lv) :: percentDecodeFuel n rest
    | _, _             => 0x25 :: percentDecodeFuel n (h :: l :: rest)
  | n + 1, b :: rest => b :: percentDecodeFuel n rest

def percentDecodeBytes (xs : List UInt8) : List UInt8 :=
  percentDecodeFuel xs.length xs

/-- Helper: check if `..`, `\`, or `\0` appears in a byte list. -/
def hasDotDot : List UInt8 → Bool
  | [] => false
  | [_] => false
  | 0x2E :: 0x2E :: _ => true
  | _ :: rest => hasDotDot rest

def hasUnsafeByte (bs : List UInt8) : Bool :=
  hasDotDot bs || bs.contains 0x5C || bs.contains 0x00

inductive HttpOutcome where
  | badRequest
  | ok (key : String)
  | notFound
  deriving DecidableEq, Repr

/-- Exact path guard + root normalization from `desktop/src/main.rs` lines 146–157. -/
def handlePath (decoded : List UInt8) (decodeKey : List UInt8 → String) : HttpOutcome :=
  if hasUnsafeByte decoded then
    .badRequest
  else
    let trimmed := decoded.dropWhile (· == 0x2F)
    if trimmed.isEmpty then .ok "index.html"
    else .ok (decodeKey trimmed)

/-- Any decoded request containing `..`, `\`, or `\0` is strictly rejected with `400 Bad Request`. -/
theorem handlePath_rejects_traversal (bs : List UInt8) (f : List UInt8 → String)
    (h : hasUnsafeByte bs = true) :
    handlePath bs f = .badRequest := by
  simp [handlePath, h]

/-- Empty or `/` path always maps safely to `"index.html"`. -/
theorem handlePath_empty_is_index (f : List UInt8 → String) :
    handlePath [0x2F] f = .ok "index.html" := by
  rfl

/-- Double-encoded `%252e%252e` decodes to literal `%2e%2e` (contains NO `..` traversal sequence). -/
theorem double_encoded_dotdot_no_traversal :
    percentDecodeBytes [0x25, 0x32, 0x35, 0x32, 0x65, 0x25, 0x32, 0x35, 0x32, 0x65] =
      [0x25, 0x32, 0x65, 0x25, 0x32, 0x65] ∧
    hasUnsafeByte (percentDecodeBytes [0x25, 0x32, 0x35, 0x32, 0x65, 0x25, 0x32, 0x35, 0x32, 0x65]) = false := by
  decide

/-- Single-encoded `%2e%2e` IS decoded to `..` and rejected with `400 Bad Request`. -/
theorem single_encoded_dotdot_rejected (f : List UInt8 → String) :
    handlePath (percentDecodeBytes [0x2F, 0x25, 0x32, 0x65, 0x25, 0x32, 0x65, 0x2F, 0x61]) f = .badRequest := by
  have hd : hasUnsafeByte (percentDecodeBytes [0x2F, 0x25, 0x32, 0x65, 0x25, 0x32, 0x65, 0x2F, 0x61]) = true := by
    decide
  exact handlePath_rejects_traversal _ f hd

end GerberVerify.Security
