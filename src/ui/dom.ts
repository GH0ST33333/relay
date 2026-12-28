/** Builds page elements directly. Text is always set as text, so nothing a learner said can ever run as code. */
type Child = Node | string | number | null | undefined | false | readonly Child[]

type Handlers = { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void }
export type Props = {
  class?: string | null
  on?: Handlers
  [attribute: string]: string | number | boolean | null | undefined | Handlers
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue
    if (key === "on") for (const [type, handler] of Object.entries(value as Handlers)) el.addEventListener(type, handler as EventListener)
    else if (key === "value" && "value" in el) (el as HTMLInputElement).value = String(value)
    else if (key === "checked") (el as HTMLInputElement).checked = Boolean(value)
    else el.setAttribute(key, value === true ? "" : String(value))
  }
  append(el, children)
  return el
}

export function append(el: Node, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    if (Array.isArray(child)) append(el, child as readonly Child[])
    else el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)))
  }
}

const SVG = "http://www.w3.org/2000/svg"
export function svg(paths: readonly string[], size = 18, extra: Record<string, string> = {}): SVGSVGElement {
  const el = document.createElementNS(SVG, "svg")
  for (const [k, v] of Object.entries({ viewBox: "0 0 26 26", width: String(size), height: String(size), fill: "none", stroke: "currentColor", "stroke-width": "2.4", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", ...extra })) el.setAttribute(k, v)
  for (const d of paths) {
    const path = document.createElementNS(SVG, "path")
    path.setAttribute("d", d)
    el.appendChild(path)
  }
  return el
}

/** The Relay waveform. */
export const mark = (size = 26) => svg(["M3 11v4M8 6v14M13 3v20M18 8v10M23 11v4"], size, { "stroke-width": "3", class: "mark" })

/** Text only a screen reader hears. */
export const spoken = (text: string) => h("span", { class: "spoken" }, text)
