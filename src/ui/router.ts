/** Addresses hold only Relay's own random IDs, never a name or a number. */
export type Route =
  | { page: "calls" } | { page: "learners" } | { page: "import" } | { page: "settings" }
  | { page: "call"; id: string; turn: string | null } | { page: "learner"; id: string }

export function parseRoute(hash: string): Route {
  const [, page = "", id = "", turn = ""] = hash.split("/")
  if (page === "call" && /^cal_[0-9a-z]+$/.test(id)) return { page, id, turn: /^t\d+$/.test(turn) ? turn : null }
  if (page === "learner" && /^lrn_[0-9a-z]+$/.test(id)) return { page, id }
  return page === "learners" || page === "import" || page === "settings" ? { page } : { page: "calls" }
}
