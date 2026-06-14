import { Renderer, data } from "@grx/engine"
import JSZip from "jszip"

const logEl = document.getElementById("log")!
const log = (m: string) => { logEl.textContent += m + "\n"; console.log(m) }

async function main() {
  const container = document.getElementById("view") as HTMLElement
  log("formats: " + JSON.stringify((data as any).importPlugins?.importFormatList))

  const renderer = new Renderer({ container })
  const view = document.createElement("div")
  view.style.position = "absolute"; view.style.inset = "0"; view.id = "main"
  container.appendChild(view)
  renderer.addManagedView(view, { project: "main", step: "main" })
  log("renderer + view created")

  // детект формата по расширению (как в apps/viewer)
  const ip = (data as any).importPlugins
  const detect = (name: string): string => {
    const ext = name.split(".").pop()?.toLowerCase() || ""
    for (const p in ip.importFormats) if (ip.importFormats[p].matchFile(ext)) return p
    return ip.importFormatList[0]
  }

  const zip = await JSZip.loadAsync(await (await fetch("./sample.zip")).arrayBuffer())
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
  log("files: " + names.length)
  for (const n of names) {
    const base = n.split("/").pop()!
    const buf = await zip.files[n].async("arraybuffer")
    const fmt = detect(base)
    try {
      const { errors } = await (renderer.interface as any)._import_file(buf, fmt, { project: "main", step: "main", layer: base })
      log(`✓ ${base} [${fmt}] errs=${(errors||[]).length}`)
    } catch (e) { log(`✗ ${base} [${fmt}] ${e}`) }
  }
  await (renderer.engine.interface as any).update_view_zoom_fit_artwork("main")
  const layers = await (renderer.interface as any).read_layers_list("main")
  log("layers: " + JSON.stringify(layers))
}
main().catch((e) => log("FATAL " + (e?.stack || e)))
