import { Renderer } from "@grx/engine"
import JSZip from "jszip"

const logEl = document.getElementById("log")!
const log = (m: string) => { logEl.textContent += m + "\n"; console.log(m) }
const PROJECT = "main", STEP = "main"

const colorOf = (name: string): [number,number,number] => {
  const e = name.split(".").pop()?.toLowerCase() || ""
  if (e === "gts" || e === "gbs") return [0.05, 0.45, 0.22]
  if (e === "gtl" || e === "gbl") return [0.85, 0.65, 0.25]
  if (e === "gto" || e === "gbo") return [0.93, 0.93, 0.93]
  if (e === "gtp" || e === "gbp") return [0.6, 0.6, 0.66]
  if (e === "gm1") return [0.2, 0.8, 0.9]
  if (e === "txt") return [0.12, 0.12, 0.14]
  return [0.45, 0.45, 0.5]
}
const drillExt = new Set(["txt","drl","xln","nc","drd","exc","tap"])
const skipExt = new Set(["md","json","pdf","png","jpg","csv"])
const fmt = (name: string): string | null => {
  const ext = name.split(".").pop()?.toLowerCase() || ""
  if (skipExt.has(ext)) return null
  if (drillExt.has(ext)) return "NC"
  return "RS-274X"
}

async function main() {
  const container = document.getElementById("GRX") as HTMLElement
  const view = document.getElementById("main") as HTMLElement
  const renderer = new Renderer({ container, attributes: { powerPreference: "high-performance", antialias: false } })
  const I = renderer.interface as any
  const E = renderer.engine.interface as any

  await I.create_project(PROJECT)
  await I.create_step(PROJECT, STEP)
  renderer.addManagedView(view, { project: PROJECT, step: STEP })

  const zip = await JSZip.loadAsync(await (await fetch("./sample.zip")).arrayBuffer())
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
  const loaded: string[] = []
  for (const n of names) {
    const base = n.split("/").pop()!
    const f = fmt(base); if (!f) continue
    const buf = await zip.files[n].async("arraybuffer")
    try { await I._import_file(buf, f, { project: PROJECT, step: STEP, layer: base }); loaded.push(base) } catch (e) { log("ERR " + base) }
  }
  log("imported " + loaded.length)

  for (const layer of loaded) { try { await E.update_view_layer_color("main", layer, colorOf(layer)) } catch {} }
  log("colors set")

  let tries = 0
  const t = setInterval(async () => { tries++; await E.update_view_zoom_fit_artwork("main"); if (tries>20) clearInterval(t) }, 200)
}
main().catch((e) => log("FATAL " + (e?.stack || e)))
