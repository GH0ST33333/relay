/**
 * A long table, a screenful first. Laying out hundreds of rows takes longer than everything else on the page together, so
 * the ones I can see are drawn at once, and the rest follow a step per frame while the page can already be used.
 */
import { h } from "../dom"

/** Rows per frame after the first screenful. */
const STEP = 80
/** No row is lower than this, so the first screenful is always a full one, with a few to spare. */
const LOWEST_ROW = 40

export type LongTable = {
  /** Goes straight after the table's head. */
  parts: HTMLElement[]
  /** Shows these rows. Whatever was still on its way from an earlier call is dropped. */
  show(rows: readonly HTMLTableRowElement[]): void
}

/** `atOnce` draws everything in one go, for redrawing a page in place: half a list can't be scrolled back to where I was. */
export function longTable(all: readonly HTMLTableRowElement[], atOnce: boolean): LongTable {
  const body = h("tbody", null)
  const first = atOnce ? Infinity : Math.ceil(window.innerHeight / LOWEST_ROW) + 5
  let latest = 0

  const show = (rows: readonly HTMLTableRowElement[]) => {
    const mine = ++latest
    body.replaceChildren(...rows.slice(0, first))
    if (rows.length <= first) return
    const step = (from: number) => {
      // Another search has started, or the page is gone: after a lock nothing may be drawn.
      if (mine !== latest || !body.isConnected) return
      body.append(...rows.slice(from, from + STEP))
      if (from + STEP < rows.length) afterPaint(() => step(from + STEP))
    }
    // Tells when the first rows are really on screen, however long the page takes to be put there.
    new IntersectionObserver(([seen], watch) => {
      if (!seen?.isIntersecting) return
      watch.disconnect()
      afterPaint(() => step(first))
    }).observe(body)
  }
  return { parts: all.length > first ? [widest(all), body] : [body], show }
}

const afterPaint = (work: () => void) => requestAnimationFrame(() => setTimeout(work))

/**
 * Two rows nobody sees, with the widest text and the widest word of every column. They give each column its final width
 * from the start, so nothing moves sideways when a longer entry arrives.
 */
function widest(all: readonly HTMLTableRowElement[]): HTMLElement {
  const pen = document.createElement("canvas").getContext("2d")
  if (pen) pen.font = `15px ${getComputedStyle(document.body).fontFamily}`
  const known = new Map<string, number>()
  const width = (text: string) => {
    const before = known.get(text)
    if (before !== undefined) return before
    const now = pen?.measureText(text).width ?? text.length
    known.set(text, now)
    return now
  }
  /** Words only for screen readers take no room. */
  const said = (cell: Element) => (cell.textContent ?? "").replace(cell.querySelector(".spoken")?.textContent ?? "", "")
  const pick = (column: number, size: (cell: Element) => number) => {
    let [best, most] = [all[0]?.cells[column], -1]
    for (const row of all) {
      const cell = row.cells[column]
      const now = cell ? size(cell) : -1
      if (now > most) [best, most] = [cell, now]
    }
    const copy = best?.cloneNode(true) as HTMLElement | undefined
    // A second link to the same call would only be in the way.
    for (const link of copy?.querySelectorAll("a") ?? []) link.replaceWith(h("span", null, ...link.childNodes))
    return copy ?? h("td", null)
  }
  const columns = [...(all[0]?.cells ?? [])].map((_, i) => i)
  const row = (size: (cell: Element) => number) => h("tr", null, ...columns.map((i) => pick(i, size)))
  return h("tbody", { class: "sizer", "aria-hidden": "true" }, row((cell) => width(said(cell))), row((cell) => Math.max(...said(cell).split(/\s+/).map(width))))
}
