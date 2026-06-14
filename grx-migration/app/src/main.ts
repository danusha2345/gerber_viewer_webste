import { Renderer, data } from "@grx/engine"
import JSZip from "jszip"

const logEl = document.getElementById("log")!
const log = (m: string) => { logEl.textContent += m + "\n"; console.log(m) }

const PROJECT = "main"
const STEP = "main"

async function main() {
  const container = document.getElementById("view") as HTMLElement
  const ip = (data as any).importPlugins
  log("formats: " + JSON.stringify(ip?.importFormatList))

  const renderer = new Renderer({ container, attributes: { powerPreference: "high-performance", antialias: false } })
  // ВАЖНО: создать проект и степ ДО импорта файлов и вида
  await renderer.interface.create_project(PROJECT)
  await renderer.interface.create_step(PROJECT, STEP)

  const view = document.createElement("div")
  view.style.position = "absolute"; view.style.inset = "0"; view.id = "main"
  container.appendChild(view)
  renderer.addManagedView(view, { project: PROJECT, step: STEP })
  log("project+step+view созданы")

  const drillExt = new Set(["txt", "drl", "xln", "nc", "drd", "exc", "tap"])
  const skipExt = new Set(["md", "json", "pdf", "png", "jpg", "csv"])
  const detect = (name: string): string | null => {
    const ext = name.split(".").pop()?.toLowerCase() || ""
    if (skipExt.has(ext)) return null
    if (drillExt.has(ext)) return "NC"
    return "RS-274X" // остальное — gerber (matchFile не знает Altium-расширения .GTL/.GTS/...)
  }

  const zip = await JSZip.loadAsync(await (await fetch("./sample.zip")).arrayBuffer())
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
  for (const n of names) {
    const base = n.split("/").pop()!
    const fmt = detect(base)
    if (!fmt) { log(`- ${base} пропущен`); continue }
    const buf = await zip.files[n].async("arraybuffer")
    try {
      const { errors } = await (renderer.interface as any)._import_file(buf, fmt, { project: PROJECT, step: STEP, layer: base })
      log(`OK ${base} [${fmt}] errs=${(errors || []).length}`)
    } catch (e) { log(`ERR ${base} [${fmt}] ${e}`) }
  }

  const layers = await (renderer.interface as any).read_layers_list(PROJECT)
  log("layers: " + JSON.stringify(layers))
  const fit = () => (renderer.engine.interface as any).update_view_zoom_fit_artwork(PROJECT)
  await fit()
  setTimeout(fit, 400); setTimeout(fit, 1000)  // повторный фит после ресайза вида
  log("zoom-fit done - board should be visible")
}
main().catch((e) => log("FATAL " + (e?.stack || e)))
