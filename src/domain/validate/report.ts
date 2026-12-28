/** Collects what was fixed and what was thrown out, in words that name the place and the reason. */
import type { ReportLine, ValidationReport } from "../types"

export class Reporter {
  readonly fixes: ReportLine[] = []
  readonly rejections: ReportLine[] = []

  /** Something harmless that Relay put right. */
  fix(path: string, kind: string, detail: string) {
    this.fixes.push({ path, kind, detail })
  }

  /** Something that couldn't be trusted and is gone. */
  reject(path: string, kind: string, detail: string) {
    this.rejections.push({ path, kind, detail })
  }

  toReport(repairMessage: string | null): ValidationReport {
    return { accepted: true, partial: this.rejections.length > 0, fixes: this.fixes, rejections: this.rejections, repairMessage }
  }
}

export const rejected = (kind: string, detail: string): ValidationReport => ({
  accepted: false, partial: false, fixes: [], rejections: [{ kind, detail, path: "" }], repairMessage: null,
})

const shorten = (text: string, max = 90) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
export const inQuotes = (text: string) => `"${shorten(text)}"`

/** The section of the answer a report line is about: "ratings[3].evidence" → "ratings". */
export const sectionOf = (path: string) => /^[A-Za-z]+/.exec(path)?.[0] ?? ""
