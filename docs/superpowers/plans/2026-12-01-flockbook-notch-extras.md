# Flockbook notch extras (#14, #15, #9) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** (#14) the Mac app gives a repeated identical approval its buttons at once; (#15) the notch's Ready rows show only actions that work, a refused click says "Not sent", the click glue is tested, the "more" badge counts right; (#9) multi-select and several-question cards are answered from the notch.

**Architecture:** #14 is a Swift change in `HerdrKit.ApprovalSender.waitGone` that copies the helper's merged rule (polish Task 1, `xplat/flockbook-modfeed/src/answered.rs`): a different *log* request id on screen ends a *confirmed* claim; a held (`unconfirmed`) claim keeps today's wait. #15 and #9 extend the notch contract (`state.json` written by `herdr-app/mods/flockbook/notch.js`, `actions.json` written by the `flockbook-notch` app) with optional fields, so an old app or mod keeps working. Decision logic lives in `NotchKit` (tested); `flockbook-notch` only draws and wires.

**Tech Stack:** Swift 6.2 (NotchKit, HerdrKit), SwiftUI (`flockbook-notch`), JavaScript ES modules (Herdr mod), node:test.

**Spec:** `docs/superpowers/specs/2026-11-29-flockbook-notch-design.md` (R2, R4, R5, R6, R15, R16) + fork issues ianjamila/flockbook #14, #15, #9. Prior rulings: `~/claude-notes/herdr/sdd-archive/2026-12-01-flockbook-notch-polish/progress.md` (Rulings A-O).

## Global Constraints

- Worktree `~/claude-notes/herdr/flockbook-plus/.worktrees/flockbook-notch-extras`, branch `custom/flockbook-notch-extras` from `bec41ce`. Fork issues: `gh -R ianjamila/flockbook` (origin is upstream).
- This Mac cannot build HerdrKit (macOS 26 SDK). NotchKit tests: a private copy of the scratch package `~/claude-notes/herdr/scratch/notch-swiftcheck` whose symlinks point at THIS worktree (the shared one points at the main checkout), `PATH=$HOME/.swiftly/bin:$PATH swift test --package-path <copy> --disable-keychain --disable-netrc`. Never copy its `.build` into `~/claude-notes` history.
- HerdrKit (Task 1) is proven by CI: push the branch to the fork as `ci/flockbook-notch-extras` (CI runs `HerdrKitChecks` on macos-26 for `ci/**`).
- Mod tests: from `herdr-app/`, `node --import ./test/stub/register.mjs --test test/notch.test.mjs`, then the full `npm test`.
- App build check: `PATH=$HOME/.swiftly/bin:$PATH swift build -c release --product flockbook-notch --disable-keychain --disable-netrc`.
- Contract changes are optional fields: a missing field decodes to today's behaviour (Swift `?`, JS `?? default`). `state.json` stays `v: 1`.
- R16 holds for every new note: never a key into text the user could not read whole (any cut question text or over-long label → "Answer this one in the terminal").
- Owner decisions in force: "as elegant and professional as possible"; one click is enough; no notch sound.
- Test rule (owner): a test names the concrete failure it catches; bug fix ⇒ failing test first.

## Review Focus

1. A multi-question answer whose card changed between the note and the click (a new request, a different question set under the same request) must send nothing → Task 6 test `answer_refuses_when_the_questions_changed`.
2. A partial answer (a question left with no pick and no typed text) must never go out → Task 5 `canSend` tests + Task 6 `answer_refuses_an_unanswered_question`.
3. A held (unconfirmed) hc approval must stay claimed for the full held wait even when a new log id shows → Task 1 check `heldClaimIgnoresNewLogId` (bound to `toolu_A`, not a screen id).
4. An old mod (no `questions`, no row `actions`) with the new app, and the new mod with an old app, keep working → Task 2/5 decode tests; Task 6 keeps the single-question note shape unchanged.
5. A refused click must not also start "Sending…" or a 30 s "No answer" → Task 3 test `refused_click_shows_not_sent_and_records_nothing`.

---

### Task 1 (#14): Mac app — a new log request id ends a confirmed claim

**Files:**
- Modify: `Sources/HerdrKit/ApprovalSender.swift` (`answer`, `waitGone`)
- Modify: call sites `Sources/HerdrDesk/AppModel.swift` (~276-279, ~345-346), `Sources/HerdrDesk/HubBackend.swift` (~76): pass `logPending`
- Test: `Sources/HerdrKitChecks/ChecksHCPort.swift` (extend: it drives `answer` through `FakeHC` + a real `HCClient`, ~47-63, ~95)

**Interfaces:**
- `answer(…, logPending: (@MainActor () -> PermissionRequest?)? = nil)` — a FRESH read of the pane's log pending call (the store's current value, not the press-time snapshot). Default nil = today's behaviour.
- `boundLogId` = `prompt` when it starts with `toolu_` (respondIfOpen proved that id was the box, `ApprovalNotice.swift:305-307`), else nil. Never `pending?.toolUseId` (a lagging snapshot).
- Each poll reads two states from one screen read. **Exit 1 (unchanged):** `now` built from the frozen press-time `pending`, exactly as today; release when `prompt` is not in `promptIDs(now)`. **Exit 2 (new):** only when `!held` (`held` = result `.unconfirmed`), `boundLogId != nil`, `logPending` gives an id that starts with `toolu_` and differs from `boundLogId`, and that id is in `promptIDs(nowFresh)` (same screen, fresh pending: the log's new call IS the box). A held claim never takes Exit 2.

- [ ] **Step 0 (gate):** Read `Sources/HerdrKit/HCClient.swift` (~311-313) and the Herdr-socket `respond`: does `.sent` prove the key was typed, or only that the call returned (hc's typing-quiet hold)? If not provable for a backend, Exit 2 is OFF for that backend (it keeps today's waits). Record the ruling in the ledger. Polish Ruling B (Rust: `Ok(true)` = typed) is the reference.
- [ ] **Step 1: Write failing checks** in `ChecksHCPort.swift` (real `screen-<hash>` ids, `ApprovalNotice.swift:142-146`; `.unconfirmed` via `callTimeout: 0.4` as existing checks do; on a backend Step 0 allows Exit 2 — if none is allowed, the first check asserts the claim is KEPT and the ledger says #14 is closed as "not safely fixable" for the owner to confirm):
  - `identicalReaskWithNewLogIdIsAnsweredAtOnce`: prompt `toolu_A`, `.sent`; fresh log then names `toolu_B` with the same box → not answering after that poll (well before `maxWait`); a second `answer` is not `.busy`.
  - `sameLogIdStaysClaimed`: prompt `toolu_A`; fresh log still `toolu_A`, box on screen → still answering.
  - `heldClaimIgnoresNewLogId`: prompt `toolu_A`, `.unconfirmed`; fresh log `toolu_B` → still answering.
  - `screenIdPressStaysClaimedWhenLogMovesAToB`: prompt `screen-…` (snapshot `toolu_A`), fresh log `toolu_B` → still answering.
  - `noLogPendingKeepsTodaysBehaviour`: `logPending` nil → as today.
- [ ] **Step 2:** `git push fork HEAD:ci/flockbook-notch-extras`; CI (`swift run HerdrKitChecks`, `.github/workflows/ci.yml:146-147`) is red on the new checks. Wait for that run to finish before pushing again (a newer push cancels it, `ci.yml:28-30`).
- [ ] **Step 3:** Implement; pass `logPending` from the three call sites; update `answer`'s doc comment.
- [ ] **Step 4:** Push; CI green. Record both run ids in the ledger.
- [ ] **Step 5:** Commit `fix(app): an identical re-ask with a new log request id gets its buttons at once (#14)`.

### Task 2 (#15a): Ready rows carry their own actions

**Files:**
- Modify: `herdr-app/mods/flockbook/notch.js:198-206` (emit the `actions` already computed into the row)
- Modify: `Sources/NotchKit/NotchModel.swift` (`NotchReadyRow.actions: [String]?`)
- Modify: `Sources/flockbook-notch/NotchViews.swift:352-366` (`readyRow`)
- Test: `herdr-app/test/notch.test.mjs`, `Tests/NotchKitTests/NotchModelTests.swift`

**Interfaces:**
- Produces: `NotchReadyRow.actions: [String]?` — nil (old mod) = today's buttons; otherwise draw Re-enter only if it contains `"reenter"`, Copy only if `"copy"`, and an Open button when it is exactly `["open"]`.

- [ ] **Step 1: Failing tests:** mod `ready_row_lists_only_open_while_a_reenter_runs` (a ready tab with a hand-off prompt and a run on → row `actions` deep-equals `["open"]`; no run → `["reenter","copy","open"]`). Swift `readyRowDecodesActionsAndOldRowsDecodeNil` (catches: an old state.json failing to decode).
- [ ] **Step 2:** Run both; they fail.
- [ ] **Step 3:** Implement (mod: add `actions` to the returned row object; Swift: optional field + view gating).
- [ ] **Step 4:** Both suites green; app release build compiles.
- [ ] **Step 5:** Commit `fix(notch): Ready rows show only the actions that work now (#15)`.

### Task 3 (#15b + #15c): A refused click says "Not sent"; the click glue moves into NotchKit with tests

**Files:**
- Create: `Sources/NotchKit/NotchClicks.swift`
- Modify: `Sources/flockbook-notch/NotchPanel.swift:466-511` (`send`, `flushOutbox` call into `NotchClicks`)
- Modify: `Sources/NotchKit/NotchModel.swift` (`NotchInputs.notice: NotchNotice?`, used by the display picker)
- Test: create `Tests/NotchKitTests/NotchClicksTests.swift`

**Interfaces:**
- Produces:
  ```swift
  public struct NotchNotice: Equatable, Sendable { public var text: String; public var at: Int64 }
  public struct NotchClicks: Sendable {
      public var outbox: NotchOutbox
      public private(set) var notice: NotchNotice?
      public enum Outcome: Equatable, Sendable { case sent, waiting, notSent }
      /// submit + map: .written → .sent, .queued → .waiting, .refused or a thrown NotchFileError → .notSent (and sets `notice` = "Not sent", now)
      public mutating func click(_ a: NotchAction, store: NotchStore, now: Int64) -> Outcome
      /// flush; returns true when nothing is left waiting. Throws nothing (errors are logged by the caller via the returned Bool / `lastError`).
      public mutating func tick(store: NotchStore, now: Int64) -> Bool
      public private(set) var lastError: String?
  }
  public enum NotchTiming { public static let notSentText = "Not sent" }   // add to the existing enum
  ```
- The display picker shows `.confirmation(notice.text)` while `now - notice.at < NotchSession.confirmationHoldMs`, ranked after the user's own action results and "No answer", before "Sending…" and the note queue. The panel arms a redraw at the notice's expiry (`scheduleGuardRender` takes it as one more time). `NotchPanel.send` records and dismisses ONLY on `.sent` / `.waiting` (today's rule); on `.notSent` it renders (so the notice shows).

- [ ] **Step 1: Failing tests** (a temp-folder `NotchStore`, as `NotchFilesTests` does):
  - `refused_click_shows_not_sent_and_records_nothing` — Open with `actions.json` unreadable → `.notSent`, `notice?.text == "Not sent"`. Catches: the note silently not reacting.
  - `full_queue_click_is_not_sent` — 20 queued answers, a 21st → `.notSent`.
  - `queued_answer_is_written_on_the_next_tick` — unreadable file, answer → `.waiting`; make it readable; `tick` → true and the action is in the file. Catches: a queued answer never written.
  - `stale_queued_click_is_dropped_not_written_late` — queued at t, `tick` at t + `actionKeepMs` + 1 → file has no such nonce.
  - `not_private_folder_click_is_not_sent_and_not_kept` — folder mode 755 → `.notSent`, `outbox.queued` empty.
  - Display: `notice_shows_for_the_hold_then_the_note_returns` in `NotchModelTests`.
- [ ] **Step 2:** Run; they fail (type missing).
- [ ] **Step 3:** Implement `NotchClicks`; rewire `NotchPanel` (`outbox` becomes `clicks.outbox`; logging stays in the panel using `Outcome` / `lastError`). `scheduleGuardRender` stays in the panel: it only arms a redraw timer whose times come from `NotchSession` (already tested) — record this in the ledger as the #15c scope ruling.
- [ ] **Step 4:** NotchKit suite green; app release build compiles.
- [ ] **Step 5:** Commit `feat(notch): a refused click says "Not sent"; click flow tested (#15)`.

### Task 4 (#15d): The "more" badge counts a second tab with the same title and place

**Files:**
- Modify: `Sources/NotchKit/NotchModel.swift:226-229`
- Test: `Tests/NotchKitTests/NotchModelTests.swift`

- [ ] **Step 1: Failing test** `more_counts_a_same_title_tab_while_a_gone_note_is_sending`: `sending` = note X (id no longer in state), state has notes Y and Z with X's title and place (Y = X's replacement twin, Z = another tab) → `.sending(X, more: 1)` (today 0).
- [ ] **Step 2:** Run; fails.
- [ ] **Step 3:** Exclude at most ONE twin, and only when `shown.id` is not itself in `visible` (the twin replaces it); every other note counts.
- [ ] **Step 4:** Green. **Step 5:** Commit `fix(notch): the "more" badge counts a second tab with the same name (#15)`.

### Task 5 (#9, app): Multi-question notes in the notch

**Files:**
- Modify: `Sources/NotchKit/NotchModel.swift` (`NotchQuestion`, `NotchNote.questions`, `NotchAction.picks/texts`)
- Create: `Sources/NotchKit/NotchAnswerDraft.swift`
- Modify: `Sources/NotchKit/NotchSession.swift` (`resultKinds`, `guardedKinds` gain `"answer"`)
- Modify: `Sources/flockbook-notch/NotchViews.swift` (question pager), `NotchPanel.swift` (draft per note id, send)
- Test: create `Tests/NotchKitTests/NotchAnswerDraftTests.swift`; extend `NotchModelTests.swift`

**Interfaces:**
- Produces (the contract Task 6 writes/reads):
  ```swift
  public struct NotchQuestion: Decodable, Equatable, Sendable {
      public var text: String; public var multi: Bool; public var choices: [String]; public var choiceDetails: [String]?
  }
  // NotchNote: public var questions: [NotchQuestion]?   — present only on an "answer" note (actions contain "answer")
  // NotchAction: public var picks: [[Int]]?; public var texts: [String]?   — Codable; nil fields are omitted when encoded
  public struct NotchAnswerDraft: Equatable, Sendable {
      public init(questions: [NotchQuestion])
      public var page: Int                       // 0-based, clamped
      public mutating func tap(_ choice: Int)    // single-select: pick it (replacing) and, unless last page, go to the next page; multi: toggle
      public mutating func setText(_ s: String)  // the page's own answer; "" clears
      public mutating func back(); public mutating func next()
      public func isAnswered(_ q: Int) -> Bool   // a pick or a non-blank own answer
      public var canSend: Bool                   // every question answered
      public var picks: [[Int]] { get }          // sorted ascending per question
      public var texts: [String] { get }         // "" where none
  }
  ```
- View (elegance per owner): header line "Question 2 of 3" (hidden when there is one); the page's question text and its choices as today's choice rows (multi: a checkmark that toggles); the existing "Type an answer…" field per page; bottom row Back (not on page 1), Next (multi pages, not last), **Send** (last page, enabled only when `canSend`), Open, Later. A single-select tap on the last page selects only; Send sends. One `answer` action carries `picks` + `texts`. The draft is keyed by title + where + the questions' JSON (NOT the note id: the mod re-issues a refused request under a new id), and dropped only when that request's result is "Sent" or no note with that key has been shown for 10 min.
- An old note (no `questions`) draws exactly as today.

- [ ] **Step 1: Failing tests** (`NotchAnswerDraftTests`): `single_select_tap_advances_to_the_next_question`; `single_select_tap_on_the_last_page_does_not_send_by_itself` (page stays, `canSend` true); `multi_select_toggles`; `an_unanswered_question_blocks_send` (catches a partial answer going out); `blank_typed_text_does_not_count_as_an_answer`; `picks_are_sorted_and_texts_align_with_questions`. `NotchModelTests`: `note_with_questions_decodes_and_old_note_decodes_nil`; `answer_action_encodes_picks_and_texts_and_omits_them_when_nil`.
- [ ] **Step 2:** Run; fail. **Step 3:** Implement NotchKit types, then the view + panel wiring (`send(kind: "answer", …)` builds the action from the draft; `NotchSession.resultKinds`/`guardedKinds` include `"answer"` so the 0.5 s guard and "Sending…" apply).
- [ ] **Step 4:** NotchKit suite green; release build compiles. **Step 5:** Commit `feat(notch): answer multi-select and several-question cards (#9, app)`.

### Task 6 (#9, mod): Offer and send multi-question answers

**Files:**
- Modify: `herdr-app/mods/flockbook/notch.js` (`noteFor` ~55-74, `keyOf`/`bind` ~92-104 — `bind` stores the bound `questions`; note building + spent check ~164-170 — `notes.push` must copy `questions`, the spent key must be built with them; `ACTION_KINDS` ~517 gains `"answer"` and action parsing ~572 keeps `picks`/`texts`; `answerKey` ~612-648)
- Test: `herdr-app/test/notch.test.mjs`

**Interfaces:**
- Consumes: Task 5's `questions` note field and `answer` action (`picks`, `texts`).
- `noteFor(card, path)` for a question card:
  - one question, single-select → unchanged (choose / type).
  - otherwise, when `unread === 0`, no `blocked`, `path` and `request` set, 1-4 questions, every question's text ≤ `DETAIL_MAX` and every label non-empty and ≤ `LABEL_MAX` → `{ kind:"question", actions:["answer","open","later"], choices:[], choiceDetails:[], questions:[{text, multi, choices, choiceDetails}], hint:null }`; a cut text or label → `HINT_TERMINAL`; anything else → `HINT_HERDR` (as today).
  - `unread > 0` stays `HINT_HERDR` (ruling: those questions are not on the card, so the notch would send answers to text the user never saw — R16).
- `keyOf` includes a stable JSON of the note's `questions` (texts, multi flags, labels), so a changed question set under the same request id gets a new id (R4).
- `answerKey` for `kind === "answer"`: `picks` an array of `questions.length` integer arrays, every index in range, at most one for a single-select question; `texts` an array of exactly `questions.length` strings, each through `oneLine`; a text longer than `MAX_TEXT` is refused with a message (never cut); every question has a pick or a non-blank text, else `say("Not sent: answer every question")` (no key, and no 30 s "Sending…"). A pick plus own text on one question: follow what the Herdr card allows (`cards.js:147,296-303`); record a ledger ruling. Fresh card re-read: `noteFor(card, path).actions.includes("answer")` and its `questions` deep-equal the bound ones, else `REQUEST_CHANGED`. Then `others = Map(qi → text)` for non-blank texts, `untypeable`, `reviewBlocked`, `answersFor(card.question, Map(qi → Set(picks[qi])), others)` as the single-question path does, then `deps.answer(...)`; spent/keys:"none" handling unchanged.
- Read `cards.js` `answersFor` / `untypeable` / `reviewBlocked` first: if `answersFor` treats a question with both picks and text differently from the Herdr card, follow the card (record a ledger ruling).

- [ ] **Step 1: Failing tests:** `multi_select_card_offers_answer_with_questions`; `two_question_card_offers_answer`; `unread_card_stays_answer_in_herdr`; `cut_question_text_on_any_page_says_answer_in_terminal`; `answer_sends_answersFor_of_every_question` (deps.answer receives the same payload `answersFor` builds for those picks/texts); `answer_refuses_an_unanswered_question` (no deps.answer call); `answer_refuses_out_of_range_or_two_picks_on_a_single_select`; `answer_refuses_when_the_questions_changed` (same request, a label changed → REQUEST_CHANGED, no key); `answer_refuses_review_blocked_own_text` (a comma own answer → REVIEW_OWN); `answer_refuses_an_over_long_text_without_cutting`; `answered_multi_question_note_is_reissued_without_answer` (after a sent answer the re-issued note for the same request is spent); `single_question_single_select_note_is_unchanged` (deep-equal today's shape).
- [ ] **Step 2:** Run notch tests; fail. **Step 3:** Implement. **Step 4:** notch tests + full `npm test` green.
- [ ] **Step 5:** Commit `feat(notch-mod): offer and send multi-question answers (#9)`.

### Task 7: Final review, deploy, live checks

- [ ] **Step 1:** One Sonnet whole-branch review (diff `bec41ce..HEAD`), one fix wave, at most one re-review.
- [ ] **Step 2:** CI green on `ci/flockbook-notch-extras` (whole branch).
- [ ] **Step 3:** Deploy the notch APP before the mod (an old app shows a multi-question note as Open/Later with no hint). Deploy to the Mac with `~/claude-notes/herdr/scratch/notch-polish-deploy/deploy.mjs` pointed at this worktree (read it first; it must not read the main checkout), mod + notch app; the Mac app (HerdrKit, #14) ships via the release build the owner already uses — read `scratch/plus-s49/mac-install.sh` and state in the hand-off which artifact carries it.
- [ ] **Step 4:** Owner live checks (carried): a two-question card answered from the notch; a multi-select card; a Ready row during a re-enter shows only Open; a click on a note while `actions.json` is locked shows "Not sent"; the Mac app's repeated approval gets buttons at once.
- [ ] **Step 5:** Owner says "merge" → fast-forward `custom/flockbook-herdr-plus`, push the fork, close #9 #14 #15 with proof.
