# Decisions

One line each: what I chose where the spec was silent, unclear, or looked risky. Section numbers are the v5.1 spec's.

## Where it runs

- **Address (§2.3).** Port 41730, not the spec's example 4173. 4173 is what Vite's preview uses, so another project could end up on the same origin as the vault.
- **Vault only there (§2.3).** The spec refuses `*.github.io`. Relay refuses every address except `http://localhost:41730`, so a copy hosted anywhere can only be a demo.
- **Server.** Python's standard library, because macOS has it once git is installed. It answers only this computer, serves four files, sends 127.0.0.1 to the real address, and never picks another port: a different port is a different, empty vault.
- **`dist/` is committed.** GitHub Pages serves the branch as it is, and the Mac then needs no build step. `npm run build:check` fails if it's out of date.
- **No runtime dependencies.** Three development ones, pinned: TypeScript, esbuild, fake-indexeddb. The IndexedDB layer, answer checker, lint and test runner are small and local. Playwright is used if it's on the machine and is never installed for the project.
- **`setup.html` removed.** It told readers to use a free-tier Gemini key and an unencrypted Sheet for calls (§2.6 forbids both). It's still in git history.

## Storage

- **IDs carry only the day.** Record IDs sort by date but hold no time, name or number. Links between records are stored as one-way codes, so the disk doesn't show which calls belong together. `day` on calls is the only readable date.
- **Two stores added (§4.5).** `checks` (lines I listened to) and `references` (fact sheets for later).
- **A review keeps Gemini's answer as given.** Everything shown is worked out again from that answer, the current transcript and my decisions, so undoing a correction restores the review exactly.
- **Changing the passphrase asks for the current one.** An unlocked page alone isn't enough to lock me out.
- **Merge works only with a backup of the same vault.** Two vaults have different keys. Every record in a file is decrypted as a check before anything is written, not just one per store.
- **Merging can bring back deleted calls.** The page says so before I confirm.
- **A call's opt-out outlives the call.** Deleting the recording where someone said "don't call me" keeps the state.
- **Demo.** Rebuilt every time it opens, with a public key, and it accepts only its own sample transcripts.

## Messages to Gemini

- **Prompt text is exactly the spec's.** Hashes are locked by a test. What Relay adds goes in the slots: the codes to echo sit in the schema, and supplied turns sit where corrections go.
- **Turns are shown as g-numbers everywhere**, because the rules in the prompt talk about g-numbers.
- **Strategy schema gained four things** the prompt asks for but §6.4 had no field for: contrary evidence, another reading, the question that tells them apart, and lines that may be null.
- **A transcript line may hold 6,000 characters.** §6.4 caps other text at 600 and quotes at 400, but one long explanation is one turn.
- **The Gemini model is typed by me**, once, and remembered (§3.3). The app route can't detect it.
- **Save as a file.** The Review message is about 31,600 characters. Gemini's box may not take that much, so an audio message can be saved as a text file and attached. It holds instructions only. For messages that contain a call's words, saving to disk is a choice for me to make, so it isn't offered yet.

## Checking answers

- **Quotes match whole words only**, with §7.2's spelling pairs. "main" isn't folded into "mein": it can mean "I".
- **A misplaced quote moves only if it has three words and one possible home.** "Haan ji" could be anywhere.
- **Axis B: a 3 or 4 needs a reply that isn't just politeness.** Otherwise it counts as 2.
- **Credit needs my words. A miss may cite only the learner's.**
- **A price question answered straight** makes "need before pitch" and "true anchor" not applicable (§9.4's fairness rule). A monthly amount without the total isn't a straight answer, so that miss still counts.
- **The 30-second lines fall with the point they sum up.** They carry no quotes of their own. If the first "fix" loses its evidence, the next one that still has some takes its place.
- **A body with or without its wrapper reads the same.** Gemini may answer `{"review": {…}}` where the schema has the review at the top level.
- **`[check date]`** joins `[check amount]`. Weekdays and times are allowed: suggesting "Monday 7 baje" isn't inventing a fact.
- **Unsafe suggested lines are removed**, not flagged: invented deadlines, guarantees, "no-cost EMI".
- **A due time shortened by Gemini counts** if every word was said, in order, with no other time in between. The gap shows as "…".
- **Strongest commitment (3) needs a stated time.**
- **Repairs replace only what was thrown out.** Everything already accepted stays. The offer to repair survives a reload, until the next message is made.
- **Transcript coverage is measured from gaps**: 20 seconds missing, or a minute at the start, is worth a warning.

## After a line is corrected

- **A small fix keeps the review and the strategy.** Decided at the Phase 1 review; §7.5 would invalidate both. Their quotes take the corrected words instead. Small means up to half of the words, so one word always is.
- **A fix that turns a line round takes only what rested on it (F11).** When a "nahi" comes or goes, or the words that tied a quote to a statement are gone, that quote stops counting. A strategy shows what it lost as set aside. A review removes it, names the line, and offers Gemini another look.
- **A question stays a question** when a "nahi" comes or goes in it.
- **Changing who said a line always asks for another look** at the review, and withdraws a strategy that quotes it. So does rewriting more than half of a line a strategy quotes.
- **Amounts, dates and due times follow the corrected words.** "Chhe baje" corrected to "saat baje" moves the promise to seven. An amount in a suggested line that is no longer said shows as `[check amount]`.
- **My decisions keep the lines they were about.** One on a flag stands while those lines still say the same, asks again if they don't, and comes back when the correction is undone.
- **What stands is worked out from Gemini's answer, the transcript it judged and the transcript now.** So undoing a fix restores everything exactly, and what an earlier version removed comes back by itself.
- **A repair is judged on the words Gemini was given**, then carried over to the corrected ones.

## Detectors

- **Narrowed phrases** that fired on ordinary talk: "100%", "saath", "aaj hi", "aaj tak", "zindagi bhar", "chahiye". "Kya" at the start of a line is a yes/no question.
- **A deadline with a date isn't flagged as false urgency.** Without one, it's a candidate for me to decide.
- **"Kal" follows the verb beside it.** With no verb to decide, it stays as words rather than guessing.
- **"Interested nahi hoon" suggests a pause**, not an opt-out.
- **Replies under 0.3 s aren't counted** when Gemini's times are whole seconds, which they always are.

## Scores and flags

- **One hard flag per kind per call; penalties per incident.** One line can't be punished twice.
- **Listening settles what was said, not whether it was a breach.** After "words are right", the flag still waits for my decision.
- **Four skill bars** show once speakers and enough of the recording are confirmed, even when an axis lacks coverage.

## Learners

- **Requests are kept apart from promises.** "Exam ka schedule bhi check kar dijiyega" is something they asked, until I agree.
- **An answer about another topic is "partly answered".** Asked again later, the question reopens.
- **What I choose at import beats the number in the file name.** Families share numbers.
- **A guess goes back to the record it had**, whichever call supports it now. So when a correction removes one of two similar guesses, my mark on it doesn't move to the other.
- **"Don't contact" applies to plans already made**, not only to new ones. The state today decides what's shown.

## Listen-again queue

- **Hard flags first, at most two lines of a kind, eight in all.** The point is to check a few lines, not the call.
- **It asks about "nahi" whether it's there or not.** A dropped one is the mistake that flips the advice.

## Long lists

- **A screenful first.** The calls list draws the rows I can see at once and adds the rest 80 at a time, one step per frame. Laying out 500 rows took longer than everything else on the page together.
- **Two hidden rows hold the column widths.** They contain the widest entry of every column, so nothing slides sideways when a longer one arrives. Screen readers and the keyboard skip them.
- **A redraw in place draws everything at once.** Half a list can't be scrolled back to where I was when another tab saves.

## Left out, on purpose

- **CSV export.** One test in §15.2 mentions it and nothing else does.
- **Player lanes, bookmarks, light theme, reflection before a review, reference documents.** They belong to later phases. Waveforms are already measured at import, so earlier calls will have them.
- **Smaller contradictions in the spec** (a few numbers in F3, F6 and §11.7) follow the main text over the example.
