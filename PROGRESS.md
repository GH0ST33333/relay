# Relay progress

**Phase 1 is built and in review.** Nothing from Phase 2 is started.
Work is on the branch `claude/keen-hypatia-zin0si`, which is also on GitHub. `main` and the live GitHub Pages site are unchanged.

## Run it

| What | Command |
|---|---|
| Start Relay at its own address | `python3 tools/serve.py --open` |
| All checks: types, lint, unit tests, build up to date | `npm run check` |
| Browser tests (needs Playwright on the machine) | `npm run e2e` |
| Speed and memory with 500 calls (about three minutes) | `npm run load` |
| Commit check over every tracked file | `sh tools/precommit-check.sh --all` |
| Rebuild `dist/` after changing `src/`, `rubric/` or `samples/` | `npm run build` |

After a fresh clone, run `npm ci`, then `git config core.hooksPath tools/hooks` so the commit check runs by itself.

## What's in Phase 1 (§16.2)

| Item | Where |
|---|---|
| 1 Setup, checks, local server | `tools/`, `package.json` |
| 2 Types and state machines | `src/domain/types.ts`, `state.ts` |
| 3 Encryption, storage, backup, deletion | `src/infra/crypto.ts`, `db.ts`, `src/services/vault.ts`, `backup.ts`, `deletion.ts` |
| 4 Rubric and scoring | `rubric/rubric.v5.json`, `src/domain/rubric.ts`, `score.ts` |
| 5 Prompts, messages, parsing, checking, redaction | `src/domain/packet/`, `src/domain/validate/` |
| 6 Detectors and metrics | `src/domain/detect/` |
| 7 Learner model and brief | `src/domain/learner/` |
| 8 Memory | `src/domain/memory/`, `src/services/memory.ts` |
| 9 Screens | `src/ui/` |
| 10 Fixtures, demo, fresh call | `samples/`, `tests/e2e/fresh-call.json`, `tests/e2e/` |

Exact messages for a sample call: `docs/messages/`. Choices I made: `docs/decisions.md`.

## Changed in the review

- **A small wording fix now keeps the review and the strategy**, in the corrected words. Only what rested on a line the fix turned round ("hai" to "nahi hai") goes. The rule is in `src/domain/validate/linefix.ts`, and is used by `relations.ts` for reviews and `src/domain/strategy.ts` for strategies.
- **Fixed on the way:**
  - After "I said this", my own words could still count as the learner's worry in the brief.
  - Correcting a promise's time dropped the due time instead of moving it.
  - Undoing a correction didn't bring back a decision I had made on a flag or a moment.
  - A mark on one guess could move to a similar one when its neighbour went.

## Checks run on this version

| Check | Result |
|---|---|
| Types, lint, `dist/` up to date | Clean |
| Unit tests, including fixtures F1 to F15 | 422 passed, 0 failed |
| Browser tests | 54 passed, 0 failed |
| Every harmless word of the full sample call (F2), changed one at a time: 403 | No rating or question lost, no score moved. Before: 173 lost a rating, 81 moved the score |
| A vault made by the first version, opened in this one | Opens, and what small fixes had removed is back |
| Commit check, every tracked file | 6 of 6 patterns clean |
| First load | 138 KB gzipped (budget 300 KB) |
| 500 calls: open the list | 169 ms in the middle of 12 runs. Ten were under the 200 ms budget, two took 202 and 229 ms |
| 500 calls: open a call of 130 lines | 67 ms (budget 300 ms) |
| 500 calls: memory while unlocked | 3.8 MB (budget 80 MB) |
| Relay's own work while idle | 0 ms in 20 seconds |

Speeds are from a cloud Linux machine, not the MacBook.

**Still simulated:** Gemini's answers (written by hand), the recordings (plain tones made while testing), and every learner.

## Known limits

- **No real Gemini reply has gone through Relay yet.** Every answer so far was written by hand in Gemini's format.
- **The length of Gemini's message box is unknown.** The Review message is 31,561 characters. If the end gets cut off, "Save as a file" works for messages that go with a recording. A text-only review or strategy for a 10-minute call can be longer still, and has no such way out yet.
- **Not tried on a Mac.** Tested in Chromium on Linux. The server, the start file and the separate Chrome profile are written for macOS but haven't run there.
- **File names from Smartflo are a guess.** Relay looks for a 10-digit number and a date or time. What it misses can be filled in by hand: the time and the learner at import, the number on the learner's page.
- **Gemini's times are whole seconds**, so pauses and interruptions are approximate and replies under 0.3 seconds aren't counted.
- **The list of 500 calls sits near its 200 ms budget** on the cloud machine, and now and then goes over. Laying out every row at once takes most of it. Drawing the first screenful first brought it to about 80 ms in a trial. Not done yet.
- **One call at a time.** The batch screen is Phase 2.
- **Meetings, outcomes, playbook, practice, baseline:** the records exist, the screens don't. So a strategy's memory has only this learner's earlier calls, similar calls and my lessons.

## Undo

- The whole of Phase 1: `git switch main`. The branch keeps the work.
- One step: `git revert <commit>`, then `npm run build`.
- The old demo and setup pages are at commit `627dba5`.
- A vault made while testing: Settings, then "Delete everything". It lives in the browser, not in this folder.

## Next test

A real call through the real Gemini, by hand: import, copy, attach, paste. Then the 5-call pilot (§6.1) before any batch.
