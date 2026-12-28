/** §3.4: every service answers with one of these. No silent catches, no thrown strings. */
export type Result<T> = { ok: true; value: T } | { ok: false; code: string; message: string; detail: string }

export const ok = <T>(value: T): Result<T> => ({ ok: true, value })

/** `message` is for me to read: what failed, what was kept, what to do next. `detail` is for a bug report. */
export const fail = (code: string, message: string, detail = ""): { ok: false; code: string; message: string; detail: string } => ({
  ok: false, code, message, detail,
})

export const describe = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error)
