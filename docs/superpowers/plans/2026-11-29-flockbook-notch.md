# Flockbook notch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Flockbook's Needs you / Finished notes, counts and a hover glance live around the MacBook notch, with safe one-click actions, switchable from Flockbook Settings.

**Architecture:** One elected copy of the Flockbook mod (`notch.js`, 1 s timer) writes `notch/state.json` from agent state and runs clicked actions it reads from `notch/actions.json` through the existing approve / answer / re-enter / copy / open paths. A native SwiftPM app `flockbook-notch` (pure `NotchModel` in HerdrKit + an NSPanel UI) draws the notes and writes the actions. An owner-run installer makes `notify.mjs` drop its banner for Herdr sessions while the notch app is alive.

**Tech Stack:** Herdr mod JS (gpui-kit, node test runner with `test/stub`), Swift 6.2 / SwiftUI + AppKit, macOS 15, swift-testing, zsh scripts, launchd.

**Spec:** `docs/superpowers/specs/2026-11-29-flockbook-notch-design.md` (approved 2026-11-29). Mockups: https://claude.ai/artifact/LusEZ8sEg1kx1xpDJXHQgk

## Global Constraints

- Folder `~/.config/herdr-app/flockbook/notch/` (= `${appHome()}/flockbook/notch`), mode 700, created by the app only.
- Files: `state.json` (mod → app, version `"v": 1`), `actions.json` and `heartbeat.json` (app → mod; app is their only writer, mode 600).
- Writer claim key `flockbook.notch.busy` = `{ at, token }`, expiry **5 s**, renewed each tick; timer **1000 ms**.
- Note ids: 128-bit random, base64url, from `globalThis.crypto.getRandomValues`; never `Math.random`.
- An action counts only if `|now - at| ≤ 30 000 ms` and `at ≤ now + 2000`; key-sending kinds (`allow deny choose type reenter`) consume the note id before running.
- Finished notes expire after **10 min**; finished-note auto-hide in the app after **8 s**; hover opens glance after **250 ms**, closes **400 ms** after leaving; app heartbeat every **5 s**; banner hand-over needs heartbeat **< 15 s** old; app treats `state.json` older than **10 s** as "Herdr gone" and shows nothing.
- Master switch truth file `~/.claude/notify-notch`; absent = on. Sub-switches in `config.json`: `notch_counts`, `notch_glance`, `notch_floating`, each `"on" | "off"`, default `"on"`.
- macOS only: on other platforms `notch.js` does nothing (`onWindows()` / non-darwin → return).
- Every key still goes through `flockbook-modfeed` (`sidecar.approve`, `sidecar.answer`, `sidecar.reenter`); the notch never types.
- Live mod = repo except `overview.js` (another session's 4e03a12): deploy with `node ~/claude-notes/herdr/scratch/plus-s15/deploy.mjs <suffix>`, never `--force`. Live tests on THROWAWAY tabs only.
- Copy: reuse existing wording (cards.js `HELPER_NOT_SENT`, `STOPPED_ANSWER`, reenter-run.js `CHANGED`, `COPY_FAILED`); new copy exactly as written in this plan.

## Review Focus

1. **Herdr quits or the mod reloads mid-note** → the notch must not keep offering Allow on a dead note: the app hides notes when `state.json` is > 10 s old (Task 1 test `staleStateShowsNothing`), and a reload voids ids (Task 5 test `reload voids every id`).
2. **The same approval is answered in the terminal while the note is up** → the note closes and a late click sends nothing (Task 2 test `a card that left drops its note`; Task 5 test `changed request id: Not sent`).
3. **A burst of notes (5 tabs block at once)** → one note shows with "4 more", oldest first, and acting on it shows the next; ids stay distinct (Task 1 test `queueShowsOldestAndMore`, Task 2 test `five blocked tabs: five ids, oldest first`).
4. **A double click on Allow** (two actions with the same note id within a second) → exactly one `sidecar.approve` call (Task 5 test `double click sends once`).
5. **Lid closed / external display only, or notch switch off while a note is up** → the floating pill only if `notch_floating` is on; switch off hides everything within one tick and the banner comes back (Task 1 test `noNotchScreenUsesPillOnlyWhenAllowed`, Task 4 test `master off writes an off state`).

---

## File structure

| File | Responsibility |
|---|---|
| `Sources/HerdrKit/NotchModel.swift` (new) | Decode state v1; decide what the notch shows; build an action entry. No AppKit. |
| `Tests/HerdrKitTests/NotchModelTests.swift` (new) | Its unit tests. |
| `Sources/flockbook-notch/` (new target) | `main.swift` (app start), `NotchPanel.swift` (NSPanel + geometry), `NotchViews.swift` (SwiftUI states), `NotchFiles.swift` (folder, watch, actions, heartbeat). |
| `scripts/notch-install.sh` (new) | Build release, wrap `~/Applications/Flockbook Notch.app`, ad-hoc sign, write + bootstrap LaunchAgent `dev.flockbook.notch`. `--remove` undoes it. |
| `herdr-app/mods/flockbook/notch.js` (new) | `buildState`, note-id map, writer tick, folder check, action runner. |
| `herdr-app/mods/flockbook/alerts.js` | `notchOn` / `setNotch` / load the truth file, next to `alertOn` / `setAlert`. |
| `herdr-app/mods/flockbook/config.js` | `notch_counts`, `notch_glance`, `notch_floating` in `DEFAULTS` / `CHOICES` / `VALID`. |
| `herdr-app/mods/flockbook/settings.js` | "NOTCH" part in the Alerts section with the four switches. |
| `herdr-app/mods/flockbook/top.js` | Register the 1 s notch timer beside the other ticks (~123-134). |
| `herdr-app/test/notch.test.mjs` (new) | Mod tests for Tasks 2-5. |
| `~/claude-notes/herdr/scratch/notch-handover/install.mjs` (new, outside repo) | Owner-run patch of `~/.claude/hooks/notify.mjs` + `cnotify notch on\|off`, with `--dry-run`. |

---

### Task 1: `NotchModel` in HerdrKit

**Files:**
- Create: `Sources/HerdrKit/NotchModel.swift`
- Test: `Tests/HerdrKitTests/NotchModelTests.swift`

**Interfaces:**
- Produces:
  - `struct NotchState: Decodable, Equatable` mirroring spec 5.2 (`v, at, writer, settings{notes,counts,glance,floating}, counts{working,needs,ready}, notes:[NotchNote], glance: NotchGlance?, problem: String?`); unknown keys ignored; `v != 1` → decode error.
  - `struct NotchNote: Decodable, Equatable, Identifiable` (`id, kind: NotchKind, title, where, detail, choices:[String], multi, allowsTyping, createdAt, result: String?`); `enum NotchKind: String { approval, question, plan, finished, finishedHandoff }`.
  - `enum NotchDisplay: Equatable { case hidden, counts(NotchCounts), note(NotchNote, more: Int), confirmation(String), glance(NotchGlance) }`.
  - `struct NotchInputs { var state: NotchState?; var now: Date; var hasNotch: Bool; var hovering: Bool; var dismissed: Set<String>; var shownSince: [String: Date]; var flagOn: Bool }`.
  - `func notchDisplay(_ i: NotchInputs) -> NotchDisplay`.
  - `struct NotchAction: Codable, Equatable { nonce, noteId, kind: String, choice: Int?, text: String?, at: Int64 }` and `func appendAction(_ a: NotchAction, to json: Data?, now: Date) -> Data` (keeps entries ≤ 30 s old, output `{"v":1,"actions":[…]}`).

- [ ] **Step 1: Write the failing tests** (`@Suite struct NotchModelTests`):
  - `decodesV1IgnoringUnknownKeys`: fixture JSON with an extra `"zzz": 1` decodes; `v: 2` throws.
  - `staleStateShowsNothing`: `state.at` = now − 10 001 ms → `.hidden`; now − 9 000 ms with one approval note → `.note`.
  - `flagOffOrNotesOffHides`: `flagOn = false` → `.hidden`; `settings.notes = false` → `.hidden`.
  - `queueShowsOldestAndMore`: 5 notes with createdAt 5,4,3,2,1 → `.note(createdAt 1, more: 4)`; dismissing that id → `.note(createdAt 2, more: 3)`.
  - `needsBeatsFinished`: a finishedHandoff note older than an approval note → the approval shows first.
  - `finishedAutoHidesAfter8s`: `shownSince[id]` = now − 8 001 ms for a `finished`/`finishedHandoff` note → that note is skipped; an `approval` shown 60 s stays.
  - `resultShowsConfirmation`: the top note has `result: "Sent"` → `.confirmation("Sent")`.
  - `countsOnlyWhenIdleAndAllowed`: no notes, `settings.counts` true → `.counts`; false → `.hidden`.
  - `glanceOnHoverOnlyWhenAllowed`: `hovering` + `settings.glance` → `.glance`; glance off → falls through to the note/counts rule.
  - `noNotchScreenUsesPillOnlyWhenAllowed`: `hasNotch = false`, `settings.floating = false` → `.hidden` even with a note; floating true → `.note`.
  - `appendActionPrunesOld`: existing entry `at` = now − 31 s is dropped; the new one is kept; output decodes back.

- [ ] **Step 2: Run to verify they fail**
  Run: `swift test --filter NotchModelTests`
  Expected: FAIL (cannot find `NotchState` in scope).

- [ ] **Step 3: Implement `NotchModel.swift`**: rules in this order: no state / stale / flag off / notes off / (no notch && !floating) → `.hidden`; hovering && glance on && glance present → `.glance`; pick the first not-dismissed, not-auto-hidden note sorting needs kinds (approval, question, plan) before finished kinds, then `createdAt` ascending; its `result` → `.confirmation`; else `.note(n, more: rest.count)`; else counts on → `.counts`; else `.hidden`.

- [ ] **Step 4: Run to verify they pass**
  Run: `swift test --filter NotchModelTests` → all pass; `swift test` → no other suite regresses.

- [ ] **Step 5: Commit** `feat(notch): NotchModel, the notch's pure state and its tests`.

---

### Task 2: `notch.js` state builder and note ids

**Files:**
- Create: `herdr-app/mods/flockbook/notch.js`
- Test: `herdr-app/test/notch.test.mjs`

**Interfaces:**
- Consumes: `needing()`, `finished()`, `agents()` (`state.js` / kit), `sessionTitle(a)`, `machineOf(address)` (state.js), `alertOn(kind)` (alerts.js), `setting(key)` (config.js), cards read via `sidecar.card(address)` → line `{ type: "card", kind, request, command?, title?, questions? }`, `readHandoff(address)` → `{ prompt, seen: { agent, path }, problem }` (handoff-read.js), `readings`/`rows` (usage.js) for limits.
- Produces (exports of `notch.js`):
  - `export const KEY_NOTCH_IDS = "flockbook.notch.ids"` — shared map `{ [id]: { kind, address, request?, path?, prompt?, createdAt, expiresAt } }`.
  - `export const notchDir = () => \`${appHome()}/flockbook/notch\``; `statePath()`, `actionsPath()`, `heartbeatPath()`.
  - `export function newId(): string` (16 random bytes, base64url, no padding).
  - `export function buildState(input, now, ids): { state, ids }` — pure. `input = { needs: [{ address, title, where, card }], finished: [{ address, title, where, handoff: { prompt, path } | null }], working: [{ address, title, where }], idleNoHandoff: number, alerts: { needed, finished }, settings: { notes, counts, glance, floating }, limits: { week, resetsIn } | null, results: { [id]: string } }`. Reuses an existing id when the same `address` + `request` (needs) or `address` + `prompt` (finished) is already in `ids`; drops ids whose thing left or expired.

- [ ] **Step 1: Write the failing tests** in `test/notch.test.mjs` (stubs as in `alerts.test.mjs`):
  - `five blocked tabs: five ids, oldest first` — 5 needs → 5 distinct 22-char ids, `notes` sorted by `createdAt`.
  - `same card keeps its id across ticks` — two `buildState` calls with the same input → same ids, `createdAt` unchanged.
  - `a card that left drops its note` — second call without it → note gone, id gone from `ids`.
  - `a new request on the same tab gets a new id` — `request` changes → old id gone, new id.
  - `finished note obeys the finished alert` — `alerts.finished = false` → no finished note, but `counts.ready` still counts it.
  - `finished note expires after 10 min` — `now` + 600 001 ms → note and id gone.
  - `the prompt never reaches the file` — `JSON.stringify(state)` does not contain the prompt text; `ids[id].prompt` does.
  - `remote tab names its machine` — address `pc/t3` → `where` ends with `· pc`.

- [ ] **Step 2: Run to verify they fail**
  Run (from `herdr-app/`): `node --import ./test/stub/register.mjs --test test/notch.test.mjs` → FAIL (module not found).

- [ ] **Step 3: Implement `newId` and `buildState` in `notch.js`.** Kinds: card `approval` → `approval`; `question` → `question` (choices = first question's option labels, `multi`, `allowsTyping: true`); a plan card → `plan`; finished with handoff → `finishedHandoff`, else `finished`. Titles: `Needs you · <sessionTitle>` / `Finished · <sessionTitle>` (alerts.js `agentNote` wording).

- [ ] **Step 4: Run to verify they pass**, then the full suite: `node --import ./test/stub/register.mjs --test test/*.test.mjs` → 0 fail.

- [ ] **Step 5: Commit** `feat(notch): state builder and mod-issued note ids`.

---

### Task 3: switches (alerts.js, config.js, settings.js)

**Files:**
- Modify: `alerts.js` (next to `flagPath` / `alertOn` / `setAlert`), `config.js:15-31` (`DEFAULTS`, `CHOICES`, `VALID`), `settings.js` (rows ~85-97, `SECTIONS` alerts part)
- Test: `herdr-app/test/alerts.test.mjs` (extend), `herdr-app/test/settings.test.mjs` (extend)

**Interfaces:**
- Produces: `notchFlagPath() = ${home()}/.claude/notify-notch`; `notchOn(): boolean` (absent = true); `setNotch(on): Promise<void>` (writes `on`/`off` + newline, like `setAlert`); `loadAlerts()` also loads it. Settings rows `notch_on`, `notch_counts`, `notch_glance`, `notch_floating`; `SECTIONS` alerts → `[["PINGS", [...]], ["NOTCH", ["notch_on", "notch_counts", "notch_glance", "notch_floating"]]]`.
- Copy (exact):
  - `notch_on` "Show notes in the notch" — about: "Needs you and Finished notes around the MacBook notch, with their buttons. Off: no notch notes, and Claude Code's Mac pop-ups come back. (In a terminal: cnotify notch on|off.)"
  - `notch_counts` "Activity counts beside the notch" — about: "Working, needs you and ready to continue, as small numbers beside the notch while nothing waits."
  - `notch_glance` "Glance on hover" — about: "Point at the notch (or press ⌥Space) to see every tab that needs you, is working or is ready to continue."
  - `notch_floating` "Floating note without a notch" — about: "When the screen has no notch (lid closed on an external display), notes float at the top centre."

- [ ] **Step 1: Write the failing tests:**
  - alerts: `notch flag absent means on`; `setNotch(false) writes off and notchOn() follows`.
  - settings: `Alerts shows a NOTCH part with four switches` (texts above); `turning counts off saves notch_counts off`.

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement** the four rows (on/off choices like `alert_needed`), config keys, `notchOn`/`setNotch`.
- [ ] **Step 4: Run** full suite + `node test/plus/runall.mjs` → 0 failing.
- [ ] **Step 5: Commit** `feat(notch): four switches in Settings → Alerts → Notch`.

---

### Task 4: writer tick, folder check, top.js timer

**Files:**
- Modify: `herdr-app/mods/flockbook/notch.js`, `herdr-app/mods/flockbook/top.js:~123-134`
- Test: `herdr-app/test/notch.test.mjs`

**Interfaces:**
- Consumes: Task 2 exports; `shared` / `setShared`, `exec`, `readTextFile`, `writeTextFile` (kit); `notchOn()`, `setting("notch_*")` (Task 3); `focused()` (kit) and the window-active flag the top view records in `KEY_NOTCH_FRONT` (`{ active: boolean, address: string | null }`, set in `TopView.render` from `cx.window?.is_window_active?.()` and `focused()?.terminal`).
- Produces: `export const KEY_NOTCH_FRONT = "flockbook.notch.front"`; `export const KEY_NOTCH_BUSY = "flockbook.notch.busy"`, `NOTCH_MS = 1000`, `CLAIM_MS = 5000`; `export async function notchTick(now = Date.now()): Promise<void>`; `export async function folderPrivate(): Promise<boolean>` (exec `/usr/bin/stat -f "%Su %Lp %HT" <dir>`: owner = current user, mode `700`, type `Directory`, and `lstat` semantics: refuse `Symbolic Link`); `export const NOT_PRIVATE = "Notch folder is not private: actions are off"`.

- [ ] **Step 1: Write the failing tests:**
  - `one writer across two copies` — two ticks with different tokens at the same `now`: exactly one `writeTextFile` to `state.json`.
  - `a reload's stale claim frees in 5 s` — claim `{ at: now - 5001, token: "old" }` → this copy takes it.
  - `writes only on change` — two ticks, same input → one write; a count change → second write with the previous text as `expected`.
  - `stale write retries next tick` — `writeTextFile` rejects once → next tick re-reads and writes.
  - `not on Windows` — `onWindows()` true → no reads, no writes, no exec.
  - `folder not private: no actions, problem shown` — stat answers mode `755` → `state.problem === NOT_PRIVATE` and the inbox is not read.
  - `no folder yet (app not installed): nothing written` — `stat` fails → no write.
  - `master off writes an off state` — `notchOn()` false → one final `state.json` with `settings.notes = false`, then no further writes.
  - `sub-switches reach the state` — `notch_glance` off → `settings.glance === false`.
  - `no note for the tab Herdr is showing` — `KEY_NOTCH_FRONT = { active: true, address: "t7" }` and t7 blocked → no note for t7 (counts still 1); `active: false` → the note is there.

- [ ] **Step 2: Run to verify they fail** (same command as Task 2) → FAIL.

- [ ] **Step 3: Implement `notchTick`**: return unless macOS, `notchOn()`; take/renew claim; folder check at claim time and every 60 s; gather input (Task 2 shape) from live state (`sidecar.card` per `needing()` agent, at most once per 3 s per address; the action runner re-checks against a fresh read); `buildState`; write if text changed; then `runActions` (Task 5). Register in `top.js`: `cx?.timer?.every(NOTCH_MS, (cx) => cx.spawn(async () => { await notchTick(); }));`.

- [ ] **Step 4: Run tests** → pass; full suite 0 fail; `herdr-app check mods/flockbook` → OK.

- [ ] **Step 5: Commit** `feat(notch): single writer every second, private-folder check`.

---

### Task 5: action runner (the safety task)

**Files:**
- Modify: `herdr-app/mods/flockbook/notch.js`
- Test: `herdr-app/test/notch.test.mjs`

**Interfaces:**
- Consumes: `sidecar.card`, `sidecar.approve(terminal, request, allow)`, `sidecar.answer(terminal, request, answers)` (answers in the `answersFor` format, cards.js), `begin(address, read)` + `reenter(cx, address, started, clip, o)` (reenter-run.js, with `o.reader = readHandoff`, `o.reenterer = sidecar.reenter`), `readFull`, `showAgent(address)` (state.js), `setAlert(kind, on)` (alerts.js), `HELPER_NOT_SENT`, `STOPPED_ANSWER`, `CHANGED`.
- Produces: `export async function runActions(cx, now): Promise<void>`; results in `KEY_NOTCH_RESULTS` = `{ [noteId]: string }` read by `buildState`. `export const REQUEST_CHANGED = "Not sent: this request changed. Open the tab."`.
- Kinds: `allow`, `deny`, `choose` (`choice` index), `type` (`text`), `reenter`, `copy`, `open`, `later`, `switch` (`text` = `"needed"|"finished"`, `choice` 0/1).

- [ ] **Step 1: Write the failing tests** (each with a fake sidecar recording calls):
  - `allow runs approve once` — valid id + fresh `at` → one `approve(addr, req, true)`, result `"Sent"`.
  - `unknown id is ignored` — no sidecar call, nothing in results.
  - `double click sends once` — two `allow` entries, same id, different nonces → one call.
  - `reload voids every id` — empty `KEY_NOTCH_IDS` then an action with an old id → no call.
  - `stale or future at` — `at = now - 30001` and `at = now + 2001` → no call each.
  - `changed request id: Not sent` — `sidecar.card` now returns another `request` → no approve, result `REQUEST_CHANGED`.
  - `choose sends that option` — question card, `choice: 1` → `answer(addr, req, <answersFor with option 1>)`.
  - `type sends the text` — `text: "use the staging db"` → `answer` with that own answer; an untypeable char (cards.js `untypeable`) → no call, result is `UNTYPEABLE(...)`.
  - `reenter refuses a changed prompt` — `readHandoff` now returns another prompt → no `sidecar.reenter`, result `CHANGED`.
  - `copy writes the remembered prompt` — `cx.write_to_clipboard` gets `ids[id].prompt` (full prompt via `readFull` when the note has a file); result `"Prompt copied"`; id kept.
  - `open shows the tab and keeps the id`; `later` adds nothing and keeps the id.
  - `remote tab without helper` — sidecar error with `install.machine = "pc"` → result `HELPER_NOT_SENT("pc")`.
  - `actions off when folder not private` — `runActions` reads nothing.

- [ ] **Step 2: Run to verify they fail** → FAIL.

- [ ] **Step 3: Implement `runActions`**: read `actions.json` (≤ 1 MiB; bad JSON → ignore the file this tick); for each entry in order apply spec section 7 checks 1-6; consume the id first for key-sending kinds; run the existing path; store the result text (same wording as `CardsView.act` produces).

- [ ] **Step 4: Run tests** → pass; full suite 0 fail.

- [ ] **Step 5: Commit** `feat(notch): actions from the notch go through the card checks, once each`.

---

### Task 6: the notch app

**Files:**
- Modify: `Package.swift` (product + `.executableTarget(name: "flockbook-notch", dependencies: ["HerdrKit"])`)
- Create: `Sources/flockbook-notch/main.swift`, `NotchPanel.swift`, `NotchViews.swift`, `NotchFiles.swift`, `scripts/notch-install.sh`, `scripts/notch/Info.plist`

**Interfaces:**
- Consumes: Task 1 (`NotchState`, `notchDisplay`, `NotchAction`, `appendAction`).
- Produces: the running app; `actions.json` entries; `heartbeat.json` `{ "pid": Int, "at": Int64 }`.

- [ ] **Step 1: `NotchFiles`**: create the folder 0700 (refuse + log on symlink / foreign owner / looser mode), watch `state.json` and `~/.claude/notify-notch` with `DispatchSource.makeFileSystemObjectSource` (re-arm on rename), write heartbeat every 5 s and actions via temp file + `rename` with mode 0600. Nonce = 16 random bytes hex.
- [ ] **Step 2: `NotchPanel`**: `NSPanel(styleMask: [.borderless, .nonactivatingPanel])`, `level = .statusBar`, `collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]`, `hidesOnDeactivate = false`, `becomesKeyOnlyIfNeeded = true`. Notch screen = first `NSScreen` with `safeAreaInsets.top > 0`; notch width from `auxiliaryTopLeftArea` / `auxiliaryTopRightArea`; no such screen → main screen pill (if `floating`). Re-place on `NSApplication.didChangeScreenParametersNotification`. Hover tracking area drives `hovering` (250 ms in / 400 ms out); ⌥Space global hotkey (Carbon `RegisterEventHotKey`) toggles glance; Esc closes.
- [ ] **Step 3: `NotchViews`** (SwiftUI, match the mockup boards): idle counts (blue `working`, amber `needs`, green `ready`), approval (Allow once primary · Deny · Open · Later), question (choice buttons; "Type an answer…" field: panel becomes key only while it is focused, Enter sends a `type` action, then `NSApp.hide`-free focus return via `resignKey`), finishedHandoff (Clear & re-enter ⌘⏎ primary · Copy prompt · Open tab · Later), confirmation text, glance list (rows with Re-enter / Copy per ready row; "+ N idle tabs with no hand-off"; two switch toggles → `switch` actions; limits line), `"N more"` badge, `state.problem` line. Spring animation; `accessibilityReduceMotion` → opacity only. Focus: read `INFocusStatusCenter.default.focusStatus.isFocused` (request authorisation once); while focused → show counts only.
- [ ] **Step 4: `scripts/notch-install.sh`**: `swift build -c release --product flockbook-notch`; assemble `~/Applications/Flockbook Notch.app` (Info.plist: `CFBundleIdentifier dev.flockbook.notch`, `LSUIElement` true, `NSFocusStatusUsageDescription` "Flockbook keeps notch notes quiet while a Focus is on."); `codesign -s - --force`; write `~/Library/LaunchAgents/dev.flockbook.notch.plist` (RunAtLoad, KeepAlive, log `~/Library/Logs/flockbook-notch.log`); `launchctl bootout` (ignore error) then `bootstrap gui/$UID`. `--remove` = bootout + delete plist + app.
- [ ] **Step 5: Verify**: `swift build --product flockbook-notch` clean; `swift test` green; run the installer; `launchctl print gui/$UID/dev.flockbook.notch` shows running; `stat -f "%Lp" ~/.config/herdr-app/flockbook/notch` → `700`; heartbeat age < 6 s.
- [ ] **Step 6: Commit** `feat(notch): Flockbook Notch app and installer`.

---

### Task 7: banner hand-over installer (owner-run)

**Files:**
- Create: `~/claude-notes/herdr/scratch/notch-handover/install.mjs` (outside the repo; the hook is guard-protected)

**Interfaces:**
- Produces: a patch to `~/.claude/hooks/notify.mjs`: before the terminal-notifier call, skip when the session runs in Herdr (the hook's existing Herdr detection) AND `~/.claude/notify-notch` is not `off` AND `heartbeat.json` `at` is < 15 000 ms old; logs `"skipped: notch"` to `~/.claude/notify-state/log.jsonl`. Adds `notch on|off` to `~/.local/bin/cnotify` (writes `~/.claude/notify-notch`).

- [ ] **Step 1:** Write `install.mjs` with `--dry-run` (prints the unified diff of both files, writes nothing) and a backup of each file to `*.pre-notch` before writing; idempotent (a second run changes nothing).
- [ ] **Step 2:** Test on copies: run against temp copies of both files (`--hook <path> --cnotify <path>`): dry run prints a diff; real run patches; second run no-op; `node --check` on the patched hook.
- [ ] **Step 3:** Hand the owner the two `!` commands (dry run, then install) in the task-end message. Do not run it yourself.

---

### Task 8: deploy and live check

- [ ] **Step 1:** Full mod suite, `node test/plus/runall.mjs`, `herdr-app check mods/flockbook`, `swift test` → all green; paste the counts.
- [ ] **Step 2:** Deploy: `node ~/claude-notes/herdr/scratch/plus-s15/deploy.mjs s54-notch` (overview.js skipped); `launchctl kickstart -k gui/$UID/dev.flockbook.serve`.
- [ ] **Step 3:** Live, THROWAWAY tabs only: (a) a throwaway Claude tab asks to run `ls` → approval note → Allow once → "Sent", the command ran; (b) Deny on a second one; (c) a question → pick a choice; another → typed answer; (d) a finished tab with a hand-off → Copy prompt (clipboard matches) → Clear & re-enter; (e) hover glance shows the rows; (f) Settings → Notch master off → notch empties within 2 s; on again; (g) `state.json` mode check and `actions.json` mode 600. One screenshot of an approval note and one of the glance.
- [ ] **Step 4:** Commit any fixes; update the hand-off file and the `flockbook-notch` memory note.
