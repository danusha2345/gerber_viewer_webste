/-!
Formal model of PCB layer stackup ordering (`app/src/core/layerMeta.ts`),
3D Z-elevation stack (`app/src/core/boardGeom.ts`), and visibility gating
(`app/src/core/buildBoard.ts`).
-/

namespace GerberVerify.Stackup

inductive LayerType where
  | copper
  | soldermask
  | silkscreen
  | solderpaste
  | outline
  | drill
  | drawing
  | unknown
  deriving DecidableEq, Repr

inductive LayerSide where
  | top
  | bottom
  | inner
  | all
  | none
  deriving DecidableEq, Repr

/-- Exact rank mapping from `layerMeta.ts`: `TOP_TYPE_RANK`. -/
def topTypeRank : LayerType → Nat
  | .silkscreen  => 0
  | .soldermask  => 1
  | .solderpaste => 2
  | .copper      => 3
  | _            => 4

/-- Exact rank mapping from `layerMeta.ts`: `BOTTOM_TYPE_RANK`. -/
def bottomTypeRank : LayerType → Nat
  | .copper      => 0
  | .solderpaste => 1
  | .soldermask  => 2
  | .silkscreen  => 3
  | _            => 4

def otherTypeRank : LayerType → Nat
  | .outline => 0
  | .drawing => 1
  | .unknown => 2
  | _        => 3

/-- Exact `stackupGroupRank` from `layerMeta.ts`. -/
def stackupGroupRank (t : LayerType) (s : LayerSide) : Nat :=
  if t == .drill then 3
  else match s with
    | .top    => 0
    | .inner  => 1
    | .bottom => 2
    | _       => 4

/-- Exact `stackupTypeRank` from `layerMeta.ts`. -/
def stackupTypeRank (t : LayerType) (s : LayerSide) : Nat :=
  if t == .drill then 0
  else match s with
    | .top    => topTypeRank t
    | .bottom => bottomTypeRank t
    | .inner  => 0
    | _       => otherTypeRank t

/-- Exact Z-offsets above board surface in micrometers (`boardGeom.ts` + `cpl.ts`):
    cu = 12 µm, cf (ENIG) = 22 µm, paste = 28 µm, mask = 34 µm, silk = 50 µm, CPL = 62 µm. -/
inductive SurfaceLayer where
  | copper
  | enig
  | paste
  | mask
  | silk
  | cpl
  deriving DecidableEq, Repr

def zOffsetUm : SurfaceLayer → Int
  | .copper => 12
  | .enig   => 22
  | .paste  => 28
  | .mask   => 34
  | .silk   => 50
  | .cpl    => 62

def zTop (halfThicknessUm : Int) (l : SurfaceLayer) : Int :=
  halfThicknessUm + zOffsetUm l

def zBottom (halfThicknessUm : Int) (l : SurfaceLayer) : Int :=
  -(halfThicknessUm + zOffsetUm l)

/-- Physical stackup order from inside FR4 outward to top components is strictly increasing. -/
theorem zTop_strict_order (h : Int) :
    zTop h .copper < zTop h .enig ∧
    zTop h .enig   < zTop h .paste ∧
    zTop h .paste  < zTop h .mask ∧
    zTop h .mask   < zTop h .silk ∧
    zTop h .silk   < zTop h .cpl := by
  simp [zTop, zOffsetUm]

/-- Bottom surface Z positions are exact reflections of top surface Z positions. -/
theorem zBottom_mirror (h : Int) (l : SurfaceLayer) :
    zBottom h l = -(zTop h l) := by
  rfl

/-- Exact duality between `TOP_TYPE_RANK` and `BOTTOM_TYPE_RANK` for all 4 physical layers. -/
theorem top_bottom_rank_duality (t : LayerType)
    (ht : t = .silkscreen ∨ t = .soldermask ∨ t = .solderpaste ∨ t = .copper) :
    topTypeRank t + bottomTypeRank t = 3 := by
  rcases ht with rfl | rfl | rfl | rfl <;> rfl

def toSurface : LayerType → Option SurfaceLayer
  | .silkscreen  => some .silk
  | .soldermask  => some .mask
  | .solderpaste => some .paste
  | .copper      => some .copper
  | _            => none

/-- `layerMeta.ts` top order strictly matches descending `zTop` (outermost first: silk → mask → paste → copper). -/
theorem top_rank_matches_descending_z (h : Int) (a b : LayerType) (sa sb : SurfaceLayer)
    (ha : toSurface a = some sa) (hb : toSurface b = some sb) :
    topTypeRank a < topTypeRank b ↔ zTop h sa > zTop h sb := by
  cases a <;> cases b <;> simp [toSurface] at ha hb
  all_goals subst ha; subst hb; simp [topTypeRank, zTop, zOffsetUm]

/-- `layerMeta.ts` bottom order strictly matches descending `zBottom` (copper → paste → mask → silk). -/
theorem bottom_rank_matches_descending_z (h : Int) (a b : LayerType) (sa sb : SurfaceLayer)
    (ha : toSurface a = some sa) (hb : toSurface b = some sb) :
    bottomTypeRank a < bottomTypeRank b ↔ zBottom h sa > zBottom h sb := by
  cases a <;> cases b <;> simp [toSurface] at ha hb
  all_goals subst ha; subst hb; simp [bottomTypeRank, zBottom, zOffsetUm]

/-- `setVisible` model matching `app/src/core/buildBoard.ts` lines 88–104. -/
inductive MeshRole where
  | base
  | baseSolid
  | drill
  | layer (name : String) (holed : Option Bool)
  deriving DecidableEq, Repr

def meshVisible (anyEnabled drillOn : Bool) (layerEnabled : String → Bool) : MeshRole → Bool
  | .base      => anyEnabled && drillOn
  | .baseSolid => anyEnabled && !drillOn
  | .drill     => anyEnabled && drillOn
  | .layer n (some true)  => layerEnabled n && drillOn
  | .layer n (some false) => layerEnabled n && !drillOn
  | .layer n none         => layerEnabled n

/-- When no layer is enabled ("Ничего"), substrate, drill barrels, and all layers are hidden. -/
theorem setVisible_all_off_hides_all (drillOn : Bool) (r : MeshRole) :
    meshVisible false drillOn (fun _ => false) r = false := by
  cases r with
  | base => simp [meshVisible]
  | baseSolid => simp [meshVisible]
  | drill => simp [meshVisible]
  | layer n h => cases h with
    | none => simp [meshVisible]
    | some b => cases b <;> simp [meshVisible]

/-- When drill layer is disabled, holed base, barrels, and holed copper/gold meshes are all hidden,
    while solid substrate takes over (assuming `anyEnabled = true`). -/
theorem setVisible_drill_off_hides_holed (anyEnabled : Bool) (layerEnabled : String → Bool) (n : String) :
    meshVisible anyEnabled false layerEnabled .base = false ∧
    meshVisible anyEnabled false layerEnabled .drill = false ∧
    meshVisible anyEnabled false layerEnabled (.layer n (some true)) = false ∧
    meshVisible anyEnabled false layerEnabled .baseSolid = anyEnabled := by
  simp [meshVisible]

/-- `base` and `baseSolid` are mutually exclusive for every state. -/
theorem setVisible_base_mutex (anyEnabled drillOn : Bool) (layerEnabled : String → Bool) :
    ¬(meshVisible anyEnabled drillOn layerEnabled .base = true ∧
      meshVisible anyEnabled drillOn layerEnabled .baseSolid = true) := by
  cases anyEnabled <;> cases drillOn <;> simp [meshVisible]

/-- Key tuple for `sortLayersStackup` induces a total preorder (transitive & total). -/
def stackupKey (t : LayerType) (s : LayerSide) : Nat × Nat :=
  (stackupGroupRank t s, stackupTypeRank t s)

def keyLt (a b : Nat × Nat) : Prop :=
  a.1 < b.1 ∨ (a.1 = b.1 ∧ a.2 < b.2)

theorem keyLt_irrefl (a : Nat × Nat) : ¬keyLt a a := by
  intro h; rcases h with h | ⟨_, h⟩ <;> omega

theorem keyLt_trans (a b c : Nat × Nat) (h1 : keyLt a b) (h2 : keyLt b c) : keyLt a c := by
  unfold keyLt at *; omega

end GerberVerify.Stackup
