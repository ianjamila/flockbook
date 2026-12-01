# Flockbook notch polish (#12 all items + #13) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close every item of ianjamila/flockbook#12 (body + its three live-check comments) and #13, so the notch note shows within about a second of a tab blocking, a repeated approval gets its own note, Mac banners step aside reliably, and the listed rough edges are gone.

**Architecture:** Three programs change. The Rust approval helper (`xplat/flockbook-modfeed`) learns to tell a new request from an answered one by its log request id. The herdr mod (`herdr-app/mods/flockbook/notch.js`, with `handoff-read.js`, `settings.js`, `alerts.js`, `top.js`) publishes sooner and fixes its note bookkeeping. The Swift notch app (`Sources/NotchKit`, `Sources/flockbook-notch`) shows "Sending…", guards re-shown notes, and reads files more robustly. The two installers (`scripts/notch-install.sh` and the out-of-repo banner hand-over installer `~/claude-notes/herdr/scratch/notch-handover/install.mjs`) get safer, and the hand-over waits briefly for the notch note before it sends a banner.

**Tech Stack:** Rust (cargo, crate `modfeedkit` = `flockbook-modfeed`), JS herdr mod (node:test with `test/stub/register.mjs`), Swift 6 (NotchKit, Foundation only; app AppKit/SwiftUI), bash, node ESM.

**Spec:** ianjamila/flockbook#12 (body + 3 comments) and #13 (`gh issue view 12 -R ianjamila/flockbook --comments`), on top of the notch design `docs/superpowers/specs/2026-11-29-flockbook-notch-design.md` and the notch plan `docs/superpowers/plans/2026-11-29-flockbook-notch.md`. SDD ledger of the notch build (rulings 1–8, still in force): `~/claude-notes/herdr/flockbook-plus/.superpowers/sdd/2026-11-29-flockbook-notch/progress.md`. New ledger: `.superpowers/sdd/2026-12-01-flockbook-notch-polish/progress.md` in this worktree.

**Worktree:** `~/claude-notes/herdr/flockbook-plus/.worktrees/flockbook-notch-polish`, branch `custom/flockbook-notch-polish` from 0da44a0. When done it is merged (fast-forward or merge commit) into `custom/flockbook-herdr-plus` and pushed to `fork` (owner yes).

## Global Constraints

- Safety first (notch rules R1–R28): one click = one action on the exact request shown; nothing may let a key answer a prompt the user did not see. Any doubt → the note shows Open only.
- Rulings 1–8 of the notch ledger stay in force (state.json v1 shape; no `plan` kind; installer takes `--hook`/`--cnotify` as required args; ruling 5 first-card hold `CARD_MS` = 3000 stays; NotchKit is Foundation-only).
- Owner decisions: "as elegant and professional as possible"; four switches; "one click is enough"; no Focus/DND following; no notch sound; counts wings on; no weekly limit in the notch.
- This Mac cannot build HerdrKit (needs macOS 26 SDK): NotchKit tests run via the scratch package `~/claude-notes/herdr/scratch/notch-swiftcheck` (`swift test --package-path ~/claude-notes/herdr/scratch/notch-swiftcheck --disable-keychain --disable-netrc`); the app builds with `swift build -c release --product flockbook-notch --disable-keychain --disable-netrc`.
- Bash/scripts must not spell Claude-config paths, assign a variable twice, or mix arithmetic with such paths (a guard blocks them). Claude cannot run `cnotify` or write the real hook; the owner runs the hand-over installer with `!`.
- Tests name the failure they catch (owner rule 6); extend existing test files: `xplat/flockbook-modfeed/tests/claim.rs`, `herdr-app/test/notch.test.mjs`, `Tests/NotchKitTests/*.swift`, `scratch/notch-handover/test.mjs`.
- Commands: Rust `cargo test --locked -p flockbook-modfeed` (from `xplat/`); mod `node --import ./test/stub/register.mjs --test test/notch.test.mjs` (from `herdr-app/`), full `npm test` + `node test/plus/runall.mjs` + `herdr-app check` before deploy; hand-over `node ~/claude-notes/herdr/scratch/notch-handover/test.mjs`.

## Review Focus

1. **A key landing on the wrong prompt** after the claim change: an unconfirmed (in-flight) or held (timed-out) key from request A must still block the identical next prompt B, whatever its id, even if `seen` ran in between → Task 1 tests `an_unconfirmed_claim_still_blocks_a_new_log_id`, `a_held_claim_still_blocks_a_new_log_id`, `hold_after_seen_removed_the_file_still_blocks`.
2. **Log lagging the screen** on an identical re-ask (card carries the old log id or a screen id) → stays claimed (no buttons) until the log names the new id → Task 1 tests `a_screen_id_box_stays_claimed_by_tool_and_command`, `the_same_log_id_stays_claimed`.
3. **The banner wait never loses an alert:** notch app down, off, stale, or the note never arrives → the banner still comes, at most `HANDOVER_WAIT_MS` later → Task 6 tests.
4. **Faster publishing must not bring back id jitter** (ruling 5: no Open/Later → Allow swap): an early publish after a read lands keeps the same note id → Task 2 test `a_read_landing_between_ticks_publishes_once_with_a_stable_id`.
5. **"Sending…" must never stay forever or hide a failure:** the result text (Sent / Not sent / No answer after 30 s) replaces it → Task 5 test `sending_gives_way_to_the_result_or_no_answer`.

---

### Task 1: Approval helper — a new request id is a new prompt (Rust)

Fixes #12 comment 3 (no note for up to 60 s on an identical re-ask).

**Files:**
- Modify: `xplat/flockbook-modfeed/src/answered.rs` (`Mark` line ~20, `same()` ~89-93, `claim` ~124, `is_claimed` ~200, `seen` ~206-219)
- Modify: `xplat/flockbook-modfeed/src/cards.rs` (~227-307 `look`/cards, ~327-364 approve)
- Test: `xplat/flockbook-modfeed/tests/claim.rs`

**Interfaces:**
- Produces: `Mark { …, from_log: bool }` with `#[serde(default)]` (an old claim file decodes as `false`). `claim`, `is_claimed` gain `from_log: bool` after `id`; `seen(terminal, Option<(&str id, bool from_log, &str tool, &str command)>)`.
- `from_log` at the call sites = `pending.as_ref().is_some_and(|p| p.tool_use_id == id)` (the `Current::Approval.pending` already carried).

**Rule (the decision this task implements; revised after the Fable plan review, P0):** two marks name the same prompt when the ids are equal, OR tool+command match (non-empty) — EXCEPT when both the mark and the box have `from_log == true`, the ids differ, and the mark is **confirmed and not held** (`sent && !held`): then they are different prompts. A claim is written with `sent: false` before the key; a key in flight (the up-to-8 s `respond` wait, `cli.rs:85/130/212` `HcClient::new(session, 8, 22)`) is NOT yet confirmed, so it keeps the tool+command match. `Mark` gains `sent: bool` (`#[serde(default)]`) and `sent_at: u64`; a new `FeedAnswered::confirm(terminal, id)` sets them only after `respond_if_open` returns `Ok(true)`. `seen` drops a mark on a different-log-id box only when that mark is `sent && !held`. `hold()` re-creates the mark (from the id, tool, command it is now given) when its file is missing, so a `seen` deletion can never hide a held key.
**Step 0 (before tests): verify what `Ok(true)` means.** Read `approval::respond_if_open` and the hc `terminal.keys` reply. If `Ok(true)` can come back before the key is typed (hc's typing-quiet hold ~3 s), the exception also requires `now - sent_at >= HELD_GUARD` (15 s); record the finding as a ledger ruling either way.

- [ ] **Step 1: Write the failing tests** in `tests/claim.rs` (each claim below that is meant as "answered" calls `confirm` after `claim`, as `approve` will):
  - `an_unconfirmed_claim_still_blocks_a_new_log_id`: claim toolu_A (no confirm) → `is_claimed(toolu_B, true, Bash, cmd)` → `true`.
  - `seen_keeps_an_unconfirmed_claim_on_a_new_log_id`: claim toolu_A (no confirm), `seen(Some(toolu_B, true, …))` → the toolu_A file still exists.
  - `hold_after_seen_removed_the_file_still_blocks`: claim toolu_A, delete its file (as `seen` would), `hold(...)` → `is_claimed(toolu_B, true, Bash, cmd)` → `true`.
  - `an_identical_reask_with_a_new_log_id_is_not_claimed`: claim(t, "toolu_A", true, "Bash", "touch same.txt") → `Got`; `is_claimed(t, "toolu_B", true, "Bash", "touch same.txt", blocked=true)` → `false`; `claim(...toolu_B, true...)` → `Got`.
  - `the_same_log_id_stays_claimed`: after the claim of toolu_A, `is_claimed(toolu_A, true, …)` → `true`.
  - `a_screen_id_box_stays_claimed_by_tool_and_command`: claim toolu_A (from_log) then `is_claimed("scr-123", false, "Bash", "touch same.txt")` → `true` (log lagging: cannot tell).
  - `a_screen_id_claim_still_blocks_a_log_id_box`: claim ("scr-1", false, Bash, cmd) then `is_claimed("toolu_B", true, Bash, cmd)` → `true`.
  - `a_held_claim_still_blocks_a_new_log_id`: claim toolu_A, `hold(t, "toolu_A")`, then `is_claimed(toolu_B, true, Bash, cmd, blocked=true)` → `true`.
  - `seen_drops_a_log_claim_when_a_new_log_id_shows`: claim toolu_A; `seen(t, Some(("toolu_B", true, "Bash", cmd)))`; the toolu_A claim file is gone.
  - `an_old_claim_file_without_from_log_still_reads`: write a Mark JSON without `from_log`; `is_claimed` by tool+command → `true`.
- [ ] **Step 2:** `cargo test --locked -p flockbook-modfeed --test claim` (from `xplat/`) → the new tests fail to compile / fail.
- [ ] **Step 3:** Implement the rule in `answered.rs` (`Mark.sent`, `sent_at`, `confirm`, `hold` re-create); in `cards.rs` pass `from_log` (look/cards `answered` flag, `seen` call ~291-296, approve ~339-356) and call `answered.confirm(&pane.id, &id)` on `Ok(true)` only. Update the module doc comment (it names the rule).
- [ ] **Step 4:** `cargo test --locked -p flockbook-modfeed` → all pass (claim, review, cards suites). Also `cargo test --locked -p herdr-core`.
- [ ] **Step 5:** Commit `fix(modfeed): an identical re-ask with a new log request id gets its own note`.

Note for the ledger: the native app's Swift twin (`Sources/HerdrKit/ApprovalSender.swift`, `heldWait`) keeps the old rule → follow-up issue flockbook#14 (filed 12-01). Known safe gaps that still show no note for up to 60 s (record, do not fix): parallel identical calls (the card takes the last pending id), subagent and screen-id agents (Codex/grok/agy), held marks while blocked, an unconfirmed key.

### Task 2: Mod — the note shows within about a second (lag)

Fixes #12 comment 2 (note ~5 s behind Herdr's ping) and "a hand-off read problem discards a fresh card".

**Files:**
- Modify: `herdr-app/mods/flockbook/notch.js` (`NOTCH_MS` 193, `startReads` 259-300, `publish` 326-337, notchTimer 362-410), `herdr-app/mods/flockbook/top.js:118`
- Test: `herdr-app/test/notch.test.mjs`

**Interfaces:**
- Produces: `NOTCH_MS = 500`; `startReads` takes an `onLanded()` callback; `notchTimer` exports a way to publish right away (`publishNow(cx, deps)` or an `onLanded` that runs one firing guarded by `st.writing`) — implementer's choice, the tests decide.

**Decisions (revised after the Fable plan review):** (a) tick 1000 → 500 ms; (b) for approval/question tabs read the card and the hand-off **in parallel** (`Promise.all`), the row stays `pending` until both land or `CARD_MS` passes (R15 + ruling 5: answer buttons need the log path, and no Open/Later → Allow swap); a hand-off `problem` keeps the card and the last known path (no longer drops the card); (c) when a read lands, run a **publish-only** step: gather → build → publish, gated by `live()` and `ok()`, time from `deps.now()`; it never takes or changes the claim/epoch and never runs `startActions` (a read callback has no valid `cx`; a full firing could consume a reenter/copy action); same `st.writing` guard; (d) `CARD_MS` hold unchanged.

- [ ] **Step 1: Failing tests** (use `deferred()`, `fire`, `fireHeld`, `lastState`, `notesOf`):
  - `a_card_read_landing_between_ticks_publishes_the_note_without_waiting_for_the_next_tick`: needing tab, card + hand-off reads resolve 200 ms after tick 0 → a state write with the approval note exists before the 500 ms tick.
  - `card_and_hand_off_are_read_in_parallel`: both reads are started in the same firing (neither awaits the other).
  - `a_hand_off_read_problem_keeps_the_fresh_card`: readHandoff returns `{problem}` → the note still carries the card (with the last known path, or Open/Later if none was ever known).
  - `publish_now_never_consumes_an_action`: an action is waiting in the inbox when a read lands → it is still unhandled after the publish-only step and is handled by the next firing.
  - `a_read_landing_between_ticks_publishes_once_with_a_stable_id`: note id equal across the early publish and the next two ticks; no Open/Later → Allow swap.
- [ ] **Step 2:** run the notch test file → new tests fail.
- [ ] **Step 3:** implement (a)–(c).
- [ ] **Step 4:** notch test file passes; then `npm test` in `herdr-app` (full suite + runall) passes.
- [ ] **Step 5:** Commit `fix(notch): show the note as soon as its card is read`.

### Task 3: Mod — notes, banners and list order are right

Fixes #12 "worth doing first" items 1–3, the spent half of item 3, takeover/needing+done/off-state items, and #13.

**Files:**
- Modify: `herdr-app/mods/flockbook/notch.js` (noteTerminals 182, finished 146-147, ready rows 160-166, readyAt 41/163/171, bind 89, answerKey 517-545, off 123), `herdr-app/mods/flockbook/handoff-read.js`
- Test: `herdr-app/test/notch.test.mjs`

**Interfaces:**
- Consumes: Task 2's publish-on-land.
- Produces: `readHandoff(...)` result gains `at: number|null` = ms time of the transcript's last assistant reply (fall back to the transcript file's mtime; null if unknown). New consts `FINISHED_LISTED_MS = 10_000`. A shared record `KEY_NOTCH_SEEN = "flockbook.notch.seen"` `{ [noteId]: firstSeenMs }` pruned like `KEY_NOTCH_DONE`.

**Decisions:**
1. `noteTerminals` lists needs notes, and finished notes only while `now - doneAt < FINISHED_LISTED_MS`. `FINISHED_LISTED_MS = 45_000`: it must cover the hook's deferred Stop re-check (`stopDelaySec`, up to 30 s) plus the Task 6 wait, or the finished banner and the note both show; the comment says so. (The hook's idle check is Task 6.)
2. Ready glance rows: Re-enter/Copy only when the prompt is known (`h?.prompt` from a read that finished for THIS done time); otherwise Open only. Test first; if it already passes, record "already right" in the ledger and keep the test.
3. Spent: a send the guard refuses ("changed", keys "none") deletes `mem.spent` for that key. While a key is spent, the re-issued note shows Open/Later only (no live buttons that answer "Not sent").
4. Takeover keeps times: needs-note `createdAt` comes from `KEY_NOTCH_SEEN` (written when first seen), ready `doneAt` from Decision 5.
5. #13: glance ready order uses `h.at ?? doneAt-from-KEY_NOTCH_DONE ?? mem.readyAt`, newest first.
6. A tab that was needing and done: when the need clears and the tab is still done, it gets its finished note then (doneAt = the time the need cleared), within `FINISHED_MS`.
7. Off state: prune `readyAt`, ids and results before returning `offState`.

- [ ] **Step 1: Failing tests:** `noteTerminals_drops_a_finished_note_after_10_s`, `a_ready_row_without_a_known_prompt_has_open_only`, `a_refused_send_does_not_leave_the_request_spent`, `a_spent_request_note_shows_open_and_later_only`, `a_takeover_keeps_the_needs_note_created_at`, `after_a_reload_the_newest_finished_tab_is_first_by_its_log_time` (two ready tabs, mem fresh, `h.at` 10:00 vs 10:05 → 10:05 first), `a_tab_done_while_needing_gets_its_finished_note_when_the_need_clears`, `the_off_state_prunes_ready_times_and_results`. Plus in the handoff-read tests (find them with `grep -l readHandoff herdr-app/test`): `readHandoff_returns_the_last_reply_time`.
- [ ] **Step 2:** run → fail. **Step 3:** implement 1–7. **Step 4:** notch test file + `npm test` pass. **Step 5:** Commit `fix(notch): right notes after a refusal or reload; newest finished tab first (#13)`.

### Task 4: Mod — housekeeping

Fixes the "Mod timer" bullet, `askLine`, the Settings `setNotch` false return, and mod-side "Sending…" speed.

**Files:**
- Modify: `herdr-app/mods/flockbook/notch.js` (inflight 209/262-265, timer catch 363, epoch 375-376, front 200-201/249-250, noteFor 47-48 + callers 135/531, say 479), `herdr-app/mods/flockbook/settings.js:97`, `herdr-app/mods/flockbook/alerts.js:48-57` (read only)
- Test: `herdr-app/test/notch.test.mjs` (+ the settings test file if one exists: `grep -l setNotch herdr-app/test`)

**Decisions:** `READ_DEADLINE_MS = 10_000`: a read older than this leaves `st.inflight` (its late result is ignored), and a state write older than this clears `st.writing` — each write carries a token, and a late `finally`/success of a superseded write never overwrites `expected`/`lastKey` (test `a_hung_state_write_does_not_stop_publishing` + `a_late_hung_write_does_not_overwrite_the_newer_state_record`); timer errors are kept as `st.lastError = { at, message }` and logged once per distinct message (via the mod's existing log helper, else `console.error`); going off clears `KEY_NOTCH_PROBLEM`; `st.epoch` wraps at `Number.MAX_SAFE_INTEGER` (or resets to 0 on claim change; implementer's choice, keep it monotonic within one claim); front record: `FRONT_MS = 4000`, `FRONT_REFRESH_MS = 2000` (written on change, else every 2 s; check every reader of `KEY_NOTCH_FRONT`, notch.js:308-317); drop `askLine` from `noteFor`; Settings awaits `setNotch` and on `false` shows the mod's usual error toast and re-reads the flag (`readNotchFlag`) so the switch shows the truth; every `say(...)` that writes a result triggers the Task 2 publish-now.

- [ ] **Step 1: Failing tests:** `a_hung_card_read_is_retried_after_10_s`, `a_timer_error_is_recorded_once`, `going_off_clears_the_problem_line`, `the_front_tab_is_written_on_change_and_every_2_s_not_every_second`, `a_result_is_published_at_once_not_on_the_next_tick`, `settings_shows_an_error_and_the_real_flag_when_setNotch_fails`.
- [ ] **Step 2–4:** fail → implement → notch file + `npm test` pass.
- [ ] **Step 5:** Commit `chore(notch): read deadline, error record, quieter front writes, settings error`.

### Task 5: Notch app — "Sending…", re-shown notes, options and file reads (Swift)

Fixes #12 comment 1 ("Sending…"), item 4 (re-shown note clickable at once), and the app bullets: option descriptions, the 500 ms glance guard, Open during a Copy read, `actions.json` read failure, `resetsAt` (check), plus the 2 s fallback poll (lag).

**Files:**
- Modify: `Sources/NotchKit/NotchSession.swift` (shownSince 24, didShow 80-86, allowsClick 93-99), `Sources/NotchKit/NotchModel.swift` (NotchNote choices 44, display 198-210, appendAction 247-253), `Sources/NotchKit/NotchFiles.swift:91`, `Sources/NotchKit/NotchButtons.swift:38`, `Sources/flockbook-notch/NotchPanel.swift` (render 213-225, tick 117/145, send 432-447), `Sources/flockbook-notch/NotchViews.swift` (NoteView ~184-236, rows ~339-347)
- Modify (mod side of option details): `herdr-app/mods/flockbook/notch.js` `noteFor` → emit `choiceDetails: string[]` (same order as `choices`, "" when none), test in `notch.test.mjs`
- Test: `Tests/NotchKitTests/NotchSessionTests.swift`, `NotchModelTests.swift`, `NotchFilesTests.swift`

**Decisions:**
- `NotchSession.drawnSince: [String: Int64]`: set when a note or row goes from not-drawn to drawn (each uncovering); `allowsClick` uses it; `shownSince` keeps driving the 8 s hide. The stamp is taken when the grow animation ends (`render` schedules it after the animation duration), so the 500 ms guard counts from a fully drawn note. While the guard holds, the guarded buttons draw at reduced opacity (0.5) and come to full opacity when it lifts (the visual hint #12 asks for).
- "Sending…": after a result-kind click (allow, deny, choose, type, reenter, copy) the note stays open (no collapse from `tapPin = nil`) and shows `Sending…` in place of the buttons until `results[nonce]` arrives (then the existing confirmation) or 30 s pass ("No answer: check the tab", unchanged). Model: `notchDisplay` returns `.sending` for a busy note; view draws it in the note's button row style.
- Open and Later stay enabled while busy (`.disabled(busy && !["open","later"].contains(b.kind))`).
- `NotchNote.choiceDetails: [String]?` (optional, synthesized decode); the question view shows a detail line under each label (secondary style, wraps like labels).
- `actions.json`: a missing file → start fresh; a read or decode failure → do not write; retry on the next tick (append is queued in memory, max 20 queued); a test proves an unreadable file is never replaced by a one-action file.
- Fallback poll 2 s → 0.5 s (`readFiles()` in `tick`).
- `resetsAt`: limits left the notch on 12-01 (0da44a0); confirm no `resetsAt` decode remains; if one does, remove it. Record in the ledger.

- [ ] **Step 1: Failing tests:** `a_note_uncovered_again_is_guarded_for_500_ms`, `the_guard_counts_from_the_end_of_the_grow_animation`, `a_busy_note_displays_sending`, `sending_gives_way_to_the_result_or_no_answer`, `open_is_allowed_while_a_copy_read_is_in_flight`, `an_unreadable_actions_file_is_never_replaced`, `choice_details_decode_and_old_state_without_them_still_decodes`; mod: `question_notes_carry_choice_details`.
- [ ] **Step 2:** scratch package `swift test` (+ mod notch test) → fail. (If a new test file is needed, add its symlink to the scratch package's test target.)
- [ ] **Step 3:** implement. **Step 4:** scratch package `swift test` passes; `swift build -c release --product flockbook-notch --disable-keychain --disable-netrc` builds; mod tests pass.
- [ ] **Step 5:** Commit `fix(notch-app): Sending…, guard re-shown notes, option details, safe actions file`.

### Task 6: Installers and the banner hand-over

Fixes #12 installer bullets, hand-over bullets, the "skip the hand-over when away" half of item 1, and #12 comment 2's banner miss (the owner's 12-01 question "why do the Mac banners still show with the notch note").

**Files:**
- Modify: `scripts/notch-install.sh` (32-39, 65-73)
- Modify (outside the repo, scratch): `~/claude-notes/herdr/scratch/notch-handover/install.mjs` (helper 38-55, call site 67-70, `--restore` 319), `~/claude-notes/herdr/scratch/notch-handover/test.mjs`, fixture `fixtures/notify.mjs` only if the patch shape needs it

**Decisions:**
- `notch-install.sh`: build into `"$APP.new"`, copy + codesign there, then swap (`mv` old aside, `mv` new in, remove old); on any failure the old app stays and the script exits non-zero with the failing command's stderr; keep each bootstrap attempt's stderr in the output.
- Hand-over helper: `lstatSync` + refuse a symlink; skip the hand-over (banner comes) when the Mac is idle ≥ `awaySec` (the hook's existing idle helper and setting; find it in `fixtures/notify.mjs`).
- **Wait for the note (revised after the Fable plan review, P0):** a hook must return fast (its safety exit is 3 s), so when the notch is presenting (flag on, heartbeat fresh) but this terminal is not yet in `noteTerminals`, the patched hook spawns a detached child in a **new argv mode `--handover-wait`** (NOT `--deferred`, which runs `deferredStop` and its Stop checks, `notify.mjs:412`). That mode has its own safety timer `HANDOVER_WAIT_MS + 4000` (line 84's `DEFER_MS + 6000` would kill a 6 s wait on the Stop path silently) and counts as deferred for `done()` and `ringBell`. The child re-reads `state.json` every 250 ms for up to `HANDOVER_WAIT_MS = 6000`: listed → log decision `"notch"`, no banner; else → re-enter `ping()` **from the top** (mode, kind, viewing, Herdr in front, `readState`, debounce — a prompt answered during the wait gets no banner, and no stale state write clobbers `turnStart`), with `handover` off and `why: "notch note did not appear in 6 s"`. The ctx passed in argv is slim (the fields `ping()` needs), and carries `tty: ancestry().tty` (the needed caller passes `tty: null` today, so the child could not ring the bell). **Stop waiting at once** (banner path) when `state.glance.alerts.needed` (for needed pings) or `.finished` (for finished pings) is false, or the tab is the front tab / its card is already answered — no note can come. Notch not presenting / off / unreadable → banner at once (unchanged fail-open). The installer gets anchors for the `DEFERRED` line (55), the safety timer (84) and the argv dispatch (412).
- `--restore` with no manifest: look for `<file>.pre-notch` beside `--hook` and `--cnotify`; if found, print the exact manual restore commands and exit 1; if none, exit 0 as now.

- [ ] **Step 1: Failing tests** (`scratch/notch-handover/test.mjs`): `a future-dated heartbeat (hbAge -5000) gives the banner`, `a symlinked notch folder gives the banner`, `away (idle >= awaySec) gives the banner`, `a note that appears 1 s after the ping: no banner (decision "notch")`, `a note that never appears: banner after the wait` — on BOTH the needed path and the Stop (finished) path, with the real timers (not stubbed), `a prompt answered during the wait gets no banner`, `the needed alert off in state.json: banner at once, no wait`, `the wait child rings the bell (tty passed)`, `--restore without a manifest names the .pre-notch backups`. Installer: a bash test (`scripts/notch-install.test.sh` or extend an existing one if present) with a failing fake `codesign` on PATH → the old bundle stays.
- [ ] **Step 2–4:** fail → implement → `node ~/claude-notes/herdr/scratch/notch-handover/test.mjs` all pass; installer test passes.
- [ ] **Step 5:** Commit the repo part `fix(notch-install): never leave the Mac without the app`; scratch files are not in git (ledger records their test run).

### Task 7: Build, deploy, live check

**Files:** none new; ledger only.

- [ ] **Step 1:** Whole-branch review (one fresh reviewer, Opus) of `0da44a0..HEAD`; one fix round; at most one re-review (owner token rules).
- [ ] **Step 2:** Hand-run Codex code review (this repo has no pipeline): one review at effort high (Task 1 touches approval keys) + at most one `--resume` recheck at medium, only if it finds a P0/P1.
- [ ] **Step 3:** Deploy on the Mac: build the helper `cargo build --release --locked -p flockbook-modfeed` and install it where `herdr-app/mods/flockbook/sidecar.js:7` looks (backup first); mod deploy with the s56 deploy script (never `--force`; skips overview.js), label `s60-notch-polish`; kickstart `dev.flockbook.serve`; app `bash scripts/notch-install.sh`.
- [ ] **Step 4:** Owner steps (AskUserQuestion, one-click): re-run the banner hand-over installer with `!` (restore, then install with the new install.mjs); later the PC gets the new Windows helper from the helpers.yml artifact.
- [ ] **Step 5: Live check** (pass = each line): a fresh approval's note within ~1.5 s of Herdr's ping (`state.json` time vs the hook log); a question asked by a Herdr tab gives NO Mac banner while the notch shows its note; an identical second approval gets a note at once and Allow sends; Clear & re-enter shows "Sending…" at once, then "Sent"; reload Flockbook → the newest finished tab still first in the glance; a note uncovered after Esc ignores a click within 0.5 s.
- [ ] **Step 6:** Merge into `custom/flockbook-herdr-plus`, push to `fork` (owner yes), close #12 and #13 with proof, file the Swift-twin follow-up.
