# Flockbook notch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Flockbook's Needs you / Finished notes, counts and a hover glance live around the MacBook notch, with safe one-click actions, switchable from Flockbook Settings.

**Architecture:** One elected copy of the Flockbook mod (`notch.js`, 1 s timer) writes `notch/state.json` from agent state and runs clicked actions it reads from `notch/actions.json` through the existing approve / answer / re-enter / copy / open paths. Ids, bindings and prompts live only in that writer's memory under a per-claim `generation`. A native SwiftPM app `flockbook-notch` (pure `NotchModel` in HerdrKit + an NSPanel UI) draws the notes and writes the actions. An owner-run installer makes `notify.mjs` drop its banner for Herdr sessions while the notch app is presenting.

**Tech Stack:** Herdr mod JS (gpui-kit, node test runner with `test/stub`), Swift 6.2 / SwiftUI + AppKit, macOS 15, swift-testing, zsh, launchd.

**Spec:** `docs/superpowers/specs/2026-11-29-flockbook-notch-design.md` (approved 2026-11-29; **sections 13–14, R1–R28, override earlier sections**). Mockups: https://claude.ai/artifact/LusEZ8sEg1kx1xpDJXHQgk

## Global Constraints

- Folder `${appHome()}/flockbook/notch` (= `~/.config/herdr-app/flockbook/notch`), mode 700, created by the app only; the mod fails closed when it is not a 700 directory owned by the user (R9).
- Files: `state.json` (mod → app, `"v": 1`), `actions.json` and `heartbeat.json` (app → mod; the app is their only writer).
- Writer claim key `flockbook.notch.busy` = `{ at, token }`, renewed every **2 s**, expiry **6 s**; timer **1000 ms**. The timer handler renews the claim and reads the master flag FIRST, even while slow work runs (R18); re-claiming one's own token keeps the generation. Card reads: background, one in flight per address; each action: its own task. Ownership re-checked after every await and right before each helper call / write (R3, R19).
- `setShared` redraws every mod and persists: write shared keys only on change (claim every 2 s is the only periodic one) (R21).
- Ids, bindings, prompts, processed nonces: module memory of the writer only, never `shared()` (R2). `generation` and note ids: 16 random bytes, base64url, from the kit's `crypto` module (`randomBytes`), proven under `herdr-app check` (R28).
- An action runs only if: `generation` matches, `now - 30 000 ≤ at ≤ now + 2000`, nonce unseen this generation, master switch on, folder private, and (key kinds `allow deny choose type reenter`) the id is still bound and its log path (`sidecar.feed` → `seen.path`) + request id (re-enter: path + prompt) read fresh are unchanged (R15). Key kinds consume the id.
- Timings: `state.json` rewritten on change and at least every **3 s**; app: stale after **10 s**, heartbeat every **5 s**, finished auto-hide **8 s**, hover-in **250 ms** / out **400 ms**, 2 s poll fallback, "No answer: check the tab" after **30 s** without a result (R26); finished notes expire **10 min** after the completion; results kept **10 s**; hand-over needs heartbeat **< 15 s** with `presenting: true`, `state.json` **< 10 s** and the terminal in `noteTerminals` (R27); front record written from the top view's timer when changed or **> 1 s** old, valid **2 s**; folder check every **10 s**.
- Master switch `~/.claude/notify-notch` (absent = on), read at the start of every timer firing (R18). Focus / Do Not Disturb is NOT followed (R25). Sub-switches in `config.json`: `notch_counts`, `notch_glance`, `notch_floating`, `"on" | "off"`, default `"on"`.
- macOS only (`notch.js` is a no-op elsewhere). Every key goes through `flockbook-modfeed` (`sidecar.approve`, `sidecar.answer`, `sidecar.reenter`); the notch never types.
- Time on the wire: epoch milliseconds (usage resets are seconds: ×1000).
- Live mod = repo except `overview.js` (another session's 4e03a12): deploy with `node ~/claude-notes/herdr/scratch/plus-s15/deploy.mjs <suffix>`, never `--force`, read its output for errors. Live tests on THROWAWAY tabs only.
- Copy: reuse existing wording (cards.js `HELPER_NOT_SENT`, `STOPPED_ANSWER`, `UNTYPEABLE`; reenter-run.js `CHANGED`, `COPY_FAILED`); new copy exactly as written here.

## Review Focus

1. **The mod reloads (or another copy takes over) with an unprocessed click in the inbox** → nothing is sent: the click carries the old generation (Task 5 test `takeover keeps shared, state and inbox, sends nothing`).
2. **A writer stalls inside a slow remote read while another copy takes over** → at most one helper call and no stale state write (Task 4 test `paused writer A, takeover by B, A resumes`).
3. **Same approval text in a new conversation on the same tab** between two reads → the old note's click sends nothing (Task 5 test `same request id, new log path: Not sent`). **A clipped approval** (command too long for the screen) never offers Allow (Task 2 test `clipped approval is Open/Later`).
4. **A double click on Allow, or one Copy read twice** → one helper call, one clipboard write (Task 5 tests `double click sends once`, `one copy read twice copies once`).
5. **Herdr open but idle for a minute with an approval standing; app alive but the writer gone; lid closed with floating off** → the note stays live in the first case; in the other two the notch shows nothing and banners come back (Task 1 `staleStateShowsNothing`, Task 4 `unchanged state still refreshes every 3 s`, Task 7 hand-over cases).

---

## File structure

| File | Responsibility |
|---|---|
| `Sources/HerdrKit/NotchModel.swift` (new) | Decode state v1; decide what the notch shows; build/append actions; heartbeat value. No AppKit. |
| `Tests/HerdrKitTests/NotchModelTests.swift` (new) | Its unit tests. |
| `Sources/flockbook-notch/` (new target) | `main.swift`, `NotchPanel.swift` (NSPanel, geometry, hover, hotkey), `NotchViews.swift` (SwiftUI states), `NotchFiles.swift` (folder, watch, actions, heartbeat). |
| `scripts/notch-install.sh` (new) | Build, wrap `~/Applications/Flockbook Notch.app`, ad-hoc sign, LaunchAgent `dev.flockbook.notch`; `--remove`. |
| `herdr-app/mods/flockbook/notch.js` (new) | Writer memory (generation, ids, nonces, completions), `buildState`, `notchTimer`, `noteFront`, folder check, `startActions` / `runAction` / `guarded`. |
| `herdr-app/mods/flockbook/alerts.js` | `notchOn` / `setNotch` / `readNotchFlag`. |
| `herdr-app/mods/flockbook/config.js` | `notch_counts`, `notch_glance`, `notch_floating`. |
| `herdr-app/mods/flockbook/settings.js` | "NOTCH" part in Alerts with four switches + the not-private line. |
| `herdr-app/mods/flockbook/top.js` | 1 s notch timer (~123-134) passing its `cx`; front-tab record in render. |
| `herdr-app/test/notch.test.mjs` (new), `herdr-app/test/fixtures/cards.mjs` (new) | Mod tests; card fixtures copied from `herdr-app/docs/protocol.md` `card` examples plus multi/unread/blocked/answered variants. |
| `~/claude-notes/herdr/scratch/notch-handover/install.mjs` (new, outside repo) | Owner-run patch of `~/.claude/hooks/notify.mjs` + `cnotify notch on\|off`; `--dry-run`, `--restore`. |

---

### Task 1: `NotchModel` in HerdrKit

**Files:** Create `Sources/HerdrKit/NotchModel.swift`; Test `Tests/HerdrKitTests/NotchModelTests.swift`.

**Interfaces — Produces:**
- `struct NotchState: Decodable, Equatable` = spec 5.2 plus `generation: String`, `results: [String: String]` (nonce → text), `noteTerminals: [String]`, `problem: String?`; unknown keys ignored; `v != 1` throws.
- `struct NotchNote: Decodable, Equatable, Identifiable` (`id, kind: NotchKind, title, where, detail, actions: [String]` (subset of `allow deny choose type reenter copy open later`), `choices: [String], hint: String?, createdAt: Int64`); `enum NotchKind: String { approval, question, other, finished, finishedHandoff }`.
- `enum NotchDisplay: Equatable { case hidden, counts(NotchCounts), note(NotchNote, more: Int), confirmation(String), glance(NotchGlance) }`.
- `struct NotchInputs { state: NotchState?; now: Int64; hasNotch: Bool; hoverIdle: Bool; glanceKey: Bool; dismissed: Set<String>; shownSince: [String: Int64]; pinned: String?; myNonces: [String: Int64] /* nonce → sent at */; flagOn: Bool }`.
- `func notchDisplay(_ i: NotchInputs) -> NotchDisplay`.
- `struct NotchAction: Codable, Equatable { nonce, generation, noteId, kind: String; choice: Int?; text: String?; at: Int64 }`; `func appendAction(_ a: NotchAction, to json: Data?, now: Int64) -> Data` (drops entries older than 30 000 ms; writes `{"v":1,"actions":[…]}`).
- `struct NotchHeartbeat: Codable { pid: Int32; at: Int64; presenting: Bool }`.

- [ ] **Step 1: Write the failing tests** (`@Suite struct NotchModelTests`):
  - `decodesV1IgnoringUnknownKeys` (extra key OK; `v: 2` throws).
  - `staleStateShowsNothing`: `at` = now − 10 001 → `.hidden`; now − 9 000 with an approval → `.note`.
  - `flagOffOrNotesOffHides`; `noNotchScreenUsesPillOnlyWhenAllowed` (`hasNotch` false + `floating` false → `.hidden`).
  - `queueShowsOldestAndMore`: 5 notes createdAt 5…1 → `.note(createdAt 1, more: 4)`; dismiss it → createdAt 2, more 3.
  - `needsBeatsFinished`: an older finishedHandoff vs an approval → approval first.
  - `finishedAutoHidesAfter8s` (finished kinds only; an approval shown 60 s stays).
  - `pinnedNoteStaysWhenNewerArrives`: `pinned` = id of a finished note, an approval arrives → still the pinned note; pinned id gone from state → normal rule.
  - `confirmationFromMyNonce`: `results[n] = "Sent"` with `n ∈ myNonces` → `.confirmation("Sent")` even with no notes; `n ∉ myNonces` → ignored.
  - `unansweredNonceShowsNoAnswer`: `myNonces[n]` = now − 30 001 and no `results[n]` → `.confirmation("No answer: check the tab")`; at now − 29 000 → not yet.
  - `glanceOnlyFromIdleOrKey`: `hoverIdle` with no note + glance on → `.glance`; a note showing + `hoverIdle` false → `.note`; `glanceKey` → `.glance` even over a note; glance off → never.
  - `countsOnlyWhenIdleAndAllowed`.
  - `appendActionPrunesOld` (entry at now − 30 001 dropped; output decodes).
- [ ] **Step 2:** `swift test --filter NotchModelTests` → FAIL (no `NotchState`).
- [ ] **Step 3: Implement.** Order: no state / stale / flag off / notes off / (!hasNotch && !floating) → `.hidden`; my result → `.confirmation`; `glanceKey` or (`hoverIdle` and no visible note) with glance on → `.glance`; pinned note if present; else first not-dismissed, not-auto-hidden note, needs kinds (approval, question, other) before finished kinds, then `createdAt`; else counts on → `.counts`; else `.hidden`.
- [ ] **Step 4:** `swift test --filter NotchModelTests` → pass; `swift test` → no regressions.
- [ ] **Step 5: Commit** `feat(notch): NotchModel, the notch's pure state and its tests`.

---

### Task 2: `notch.js` writer memory and `buildState`

**Files:** Create `herdr-app/mods/flockbook/notch.js`, `herdr-app/test/fixtures/cards.mjs`; Test `herdr-app/test/notch.test.mjs`.

**Interfaces:**
- Consumes: `needing()`, `finished()`, `sessionTitle(a)`, `machineOf(address)` (state.js); `alertOn(kind)` (alerts.js); card lines from `sidecar.card(address)` → `r.lines.find(l => l.type === "card")` = `{ kind?: "approval"|"question", request, title?, command?, tool?, answered?, question?: { questions: [...], delivery }, unread?, blocked? }`; the log path from `readHandoff(address).seen.path` (handoff-read.js, which reads `sidecar.feed`); the ask line Needs you already shows for a tab without a card (needs.js / asks.js); `CLIPPED_TITLE` text copied from herdr-core `approval.rs:296` into notch.js.
- Produces:
  - `export function newToken(): string` (16 bytes from the kit's `crypto.randomBytes`, base64url).
  - `export function freshMemory(statuses): Memory` — `{ generation: newToken(), ids: Map<id, Binding>, nonces: Set<string>, results: Map<nonce, { text, at }>, lastStatus: Map<address, string> }` with `lastStatus` seeded from `statuses` silently (R23); `Binding = { kind, address, path, request?, prompt?, file?, actions: string[], createdAt, expiresAt? }`. Completion times live in `shared(KEY_NOTCH_DONE = "flockbook.notch.done")` = `{ [address]: at }`, written only on change.
  - `export function noteFor(card, path, askLine): { kind, actions, choices, hint }` — R6 + R15–R17: no `path` → Open/Later; approval with `title === CLIPPED_TITLE`, empty `command` or a command ending in "…" → Open/Later, hint "Read it in the terminal"; no card (`{type:"card"}`) → `other` with `askLine` as detail, Open/Later; other unsupported → hint "Answer this one in Herdr".
  - `export function buildState(input, mem, done, now): { state, done }` — pure apart from updating `mem`; `done` = the completion map, returned changed or the same object. `input = { needs: [{ address, path, title, where, card, askLine }], agents: [{ address, path, status, title, where, handoff: { prompt, path, file } | null }], ready: [{ address, path, title, where, handoff }], working: [...], idleNoHandoff, alerts: { needed, finished }, settings: { notes, counts, glance, floating }, limits: { week, resetsAt } | null, front: string | null }`. Reuses an id only when every R4/R15 binding field is equal; else issues a new one and drops the old. A completion = status changes to `done` against `lastStatus` (R7, R23). Skips a note whose address is `front` (counts unchanged). Output carries `noteTerminals` (addresses with a shown note) and never `prompt`.
- [ ] **Step 1: Write the failing tests:**
  - `five blocked tabs: five ids, oldest first`; `same card keeps its id across ticks`.
  - `a card that left drops its note`; `a new request on the same tab gets a new id`.
  - `same request id, new log path: new id` (R15); `no log path: Open/Later only`.
  - `clipped approval is Open/Later` (title = CLIPPED_TITLE; empty command; command ending "…").
  - `a needing tab without a card gets an other note with its ask line` (R17).
  - `fresh memory seeds statuses: tabs already done make no note`; `takeover keeps a recent completion's note` (completion in `done` map 2 min old → note shown with that `createdAt`); `takeover after expiry: no note` (R23).
  - `card kinds map as R6` — fixtures: approval → `["allow","deny","open","later"]`; `answered: true` → no note; one single-select question → choices + `type`; multi-select, two questions, `unread: 1`, `blocked`, unknown kind → `["open","later"]` + hint.
  - `completion without hand-off makes a finished note only while the finished alert is on` (glance `ready` unaffected).
  - `persistent hand-off is not re-issued after its 10 min expiry`; `a second completion on the same tab is a new note`.
  - `ready rows carry ids with finished alerts off`.
  - `no note for the front tab` (count stays).
  - `the prompt never reaches the output`; `remote tab names its machine` (`pc/t3` → `where` ends `· pc`).
  - `results older than 10 s drop out`.
- [ ] **Step 2:** from `herdr-app/`: `node --import ./test/stub/register.mjs --test test/notch.test.mjs` → FAIL.
- [ ] **Step 3: Implement** `newToken`, `freshMemory`, `noteFor`, `buildState`. Titles: `Needs you · <sessionTitle>` / `Finished · <sessionTitle>`.
- [ ] **Step 4:** run it → pass; full suite `node --import ./test/stub/register.mjs --test test/*.test.mjs` → 0 fail.
- [ ] **Step 5: Commit** `feat(notch): writer memory and state builder`.

---

### Task 3: switches (alerts.js, config.js, settings.js)

**Files:** Modify `alerts.js` (beside `flagPath`/`alertOn`/`setAlert`), `config.js:15-31`, `settings.js` (rows ~85-97 and `SECTIONS`); Test `test/alerts.test.mjs`, `test/settings.test.mjs` (extend).

**Interfaces — Produces:** `notchFlagPath() = ${home()}/.claude/notify-notch`; `readNotchFlag(): Promise<boolean>` (absent or not `off` = true; caches into `shared("flockbook.notch.flag")`); `notchOn(): boolean` (the cache); `setNotch(on)`; `KEY_NOTCH_PROBLEM = "flockbook.notch.problem"` (string | null, shown under the NOTCH part). Rows `notch_on`, `notch_counts`, `notch_glance`, `notch_floating`; `SECTIONS` alerts → `[["PINGS", [...]], ["NOTCH", ["notch_on", "notch_counts", "notch_glance", "notch_floating"]]]`.
- Copy (exact):
  - `notch_on` "Show notes in the notch" — "Needs you and Finished notes around the MacBook notch, with their buttons. Off: no notch notes, and Claude Code's Mac pop-ups come back. (In a terminal: cnotify notch on|off.)"
  - `notch_counts` "Activity counts beside the notch" — "Working, needs you and ready to continue, as small numbers beside the notch while nothing waits."
  - `notch_glance` "Glance on hover" — "Point at the notch (or press ⌥Space) to see every tab that needs you, is working or is ready to continue."
  - `notch_floating` "Floating note without a notch" — "When the screen has no notch (lid closed on an external display), notes float at the top centre."
  - Problem line: "Notch folder is not private: notes and actions are off".
- [ ] **Step 1: Failing tests:** `notch flag absent means on`; `setNotch(false) writes off and readNotchFlag follows`; `Alerts shows a NOTCH part with four switches` (exact titles); `turning counts off saves notch_counts off`; `a notch problem shows under NOTCH`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** full suite + `node test/plus/runall.mjs` → 0 failing.
- [ ] **Step 5: Commit** `feat(notch): four switches in Settings → Alerts → Notch`.

---

### Task 4: writer tick, folder check, liveness, front tab

**Files:** Modify `notch.js`, `top.js:~119-134` (timer + front record); Test `test/notch.test.mjs`.

**Interfaces:**
- Consumes: Tasks 2–3; kit `shared`/`setShared`, `exec`, `readTextFile`, `writeTextFile(path, text, expected)`, `focused()`, `window()` (global from "herdr": `.active`); `currentAgent()`, `shownScreen()` (state.js); `readings`/`rows` (usage.js).
- Produces: `KEY_NOTCH_BUSY = "flockbook.notch.busy"`, `KEY_NOTCH_FRONT = "flockbook.notch.front"` (`{ address, at }`), `NOTCH_MS = 1000`, `RENEW_MS = 2000`, `CLAIM_MS = 6000`, `REFRESH_MS = 3000`, `FOLDER_MS = 10_000`, `CARD_MS = 3000`; `export async function notchTimer(cx, now = Date.now(), deps = defaultDeps)` (the timer's handler); `export async function folderPrivate(deps): Promise<boolean>` (`/usr/bin/stat -f "%Su %Lp %HT" <dir>` without `-L`, so a symlink reports itself; pass = owner equals `/usr/bin/id -un` (read once), mode `700`, type `Directory`; anything else, including `Symbolic Link` or a failed exec, = not private); `export function noteFront(now)` (from each top view's 1 s timer: only if `window()?.active`; address = the agent of the visible Flockbook chat (`shownScreen() === "chat"` → `currentAgent()?.address`), else `focused()?.terminal ?? null`; `setShared` only when the address changed or the record is over 1 s old).
- Timer handler, in this order and never awaiting slow work: (1) not macOS → return; (2) `readNotchFlag()` (tiny local file); (3) renew/take the claim when due (every 2 s; own token → same generation; new claim, off→on, or a folder trust failure → `mem = freshMemory(statuses)`, R20); (4) off → if this copy holds the claim and the last write had `notes: true`, write one `settings.notes = false` state (folder-checked), drop memory, return; (5) folder check when due (claim time, every 10 s); (6) start background card reads for `needing()` agents with none in flight and none in the last 3 s (each re-checks `mine()` on return before touching the cache); (7) `buildState` from the caches; write when the text without `at` changed or 3 s passed (re-check `mine()` right before the write); (8) `startActions(cx, mem, now)` (Task 5: each action its own task). Timer in top.js: `cx?.timer?.every(NOTCH_MS, (cx) => { noteFront(Date.now()); cx.spawn(async (cx) => { await notchTimer(cx); }); });`.
- [ ] **Step 1: Failing tests:**
  - `one writer across two copies`; `a reload's stale claim frees in 6 s`; `new claim draws a new generation`; `renewing my own claim keeps the generation`.
  - `paused writer A, takeover by B, A resumes` — A's card read is held on a promise; B takes the claim after 6 s; release A → A writes nothing and calls no helper.
  - `a 12 s remote card read does not stop renewal or publication` — one remote read held 12 s while a local tab blocks: the claim is renewed, the local approval note is published, the generation never changes.
  - `off while a remote read is suspended takes effect on the next firing`.
  - `two card reads for one address never overlap`.
  - `ten idle firings make at most five shared writes` (R21).
  - `unchanged state still refreshes every 3 s` (no write at +1 s, a write at +3 s with new `at`).
  - `stale write retries next tick` (CAS reject once).
  - `not on Windows`; `no folder yet: nothing written or read`; `folder not private: nothing written or read, problem set` (stat says `755`, then `Symbolic Link`, then another owner).
  - `master off writes one off state and stops`; `off then on draws a new generation`; `cnotify off acts on the next firing` (flag file changed between firings); `off-state write skipped when the folder is not private`.
  - `folder private → writable → repaired: new generation, the old inbox entry is ignored` (R20).
  - `sub-switches reach the state`.
  - `inactive window never overwrites the front record` (`window().active` false); `front record older than 2 s is ignored`; `front = the chat's agent when the chat shows, else the focused terminal`; `front record not rewritten when unchanged and under 1 s`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** tests pass; full suite 0 fail; `herdr-app check mods/flockbook` OK.
- [ ] **Step 5: Commit** `feat(notch): one writer, never stalled, fail-closed folder, live state`.

---

### Task 5: action runner (the safety task)

**Files:** Modify `notch.js`; Test `test/notch.test.mjs`.

**Interfaces:**
- Consumes: Task 2 memory; `sidecar.card/approve/answer/reenter`; `answersFor(question, picks: Map<number, Set<number>>, others: Map<number, string>)`, `untypeable(others, q)`, `UNTYPEABLE`, `HELPER_NOT_SENT`, `helperAskOf`, `STOPPED_ANSWER` (cards.js); `begin`, `reenter(cx, address, started, clip, o)`, `CHANGED`, `COPY_FAILED` (reenter-run.js, `o = { reader: readHandoff, reenterer: guarded(sidecar.reenter) }`); `readFull(address, file)`; `showAgent(address)`; `setAlert(kind, on)`; `folderPrivate`.
- Produces: `export function startActions(cx, mem, now, deps)` (reads the inbox, starts one task per new action, one in flight per note id) and `export async function runAction(cx, mem, entry, deps)`; `export function guarded(fn, mem, deps)` — wraps a helper call: at call time re-checks ownership, generation, master switch, folder, age; refused → returns a `done` line with `result: "changed"`, keys `none`, and the helper is never called (R19); `REQUEST_CHANGED = "Not sent: this request changed. Open the tab."`; results into `mem.results` keyed by nonce: `"Sent"`, `"Prompt copied"`, or the existing "Not sent…"/changed wording.
- Kinds: `allow`, `deny`, `choose` (`choice`), `type` (`text`), `reenter`, `copy`, `open`, `later`, `switch` (`text` `needed|finished`, `choice` 0/1). An action whose kind is not in its binding's `actions` is ignored.
- Order per action: parse (bad file → skip this firing) → generation → age → nonce unseen (mark seen now) → master on → id bound (switch needs none) → kind allowed → for key kinds: fresh `sidecar.card` / `readHandoff` (path + request; re-enter: path + prompt) → consume id → `guarded(helper call)` → result. All helper calls (approve, answer, reenter) go through `guarded`.
- [ ] **Step 1: Failing tests:**
  - `allow runs approve once` (result `"Sent"` survives the card leaving: next `buildState` still carries `results[nonce]`).
  - `unknown id is ignored`; `wrong generation is ignored`; `takeover keeps shared, state and inbox, sends nothing` (B starts with `shared()` values, `state.json` and the inbox of A left in place).
  - `double click sends once`; `one copy read twice copies once`; `open read twice opens once`.
  - `stale or future at`; `master turned off between click and tick: nothing sent`.
  - `changed request id: Not sent`; `same request id, new log path: Not sent`.
  - `takeover while the inner re-enter read is paused: zero reenter calls` (pause `o.reader` inside `reenter()`, let B take the claim, release → `sidecar.reenter` never called, result `CHANGED`-style refusal).
  - `a 12 s re-enter keeps claim and generation and writes its result` (with the timer firing meanwhile).
  - `choose sends that option` (single-select fixture → `answer(addr, req, answersFor(q, new Map([[0, new Set([1])]]), new Map()))`); `choose on an Open-only card is ignored`; `allow on a clipped approval's id is refused`.
  - `type sends the text`; `untypeable text: not sent, UNTYPEABLE`.
  - `reenter refuses a changed prompt` / `a changed path` → no `sidecar.reenter`, `CHANGED`.
  - `copy writes the bound prompt` (full via `readFull` when `file`), `"Prompt copied"`, id kept; `copy failure → COPY_FAILED`.
  - `remote tab without helper → HELPER_NOT_SENT("pc")`; `partial answer → STOPPED_ANSWER`.
  - `folder turned public before dispatch: nothing sent`.
  - `writer lost the claim before dispatch: nothing sent`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** pass; full suite 0 fail.
- [ ] **Step 5: Commit** `feat(notch): one click, one action, on the exact request shown`.

---

### Task 6: the notch app

**Files:** Modify `Package.swift` (product + `.executableTarget(name: "flockbook-notch", dependencies: ["HerdrKit"])`); Create `Sources/flockbook-notch/{main,NotchPanel,NotchViews,NotchFiles}.swift`, `scripts/notch-install.sh`, `scripts/notch/Info.plist`.

**Interfaces — Consumes:** Task 1. **Produces:** the running app, `actions.json`, `heartbeat.json` (`NotchHeartbeat`).

- [ ] **Step 1: `NotchFiles`**: create the folder 0700 (refuse + log on symlink / other owner / looser mode, then show nothing); watch the folder and `~/.claude/` with `DispatchSource` (re-arm on rename/delete) plus a 2 s poll; heartbeat every 5 s with `presenting` = (notch screen present or floating on) and notes on and state fresh; actions: read current, `appendAction`, write temp + `rename`, mode 0600; nonce 16 random bytes hex; remember own nonces (for confirmations) 15 s.
- [ ] **Step 2: `NotchPanel`**: subclass `final class NotchWindow: NSPanel { override var canBecomeKey: Bool { true } }`, `styleMask: [.borderless, .nonactivatingPanel]`, `level = .statusBar`, `collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]`, `hidesOnDeactivate = false`, `becomesKeyOnlyIfNeeded = true`. Notch screen = first `NSScreen` with `safeAreaInsets.top > 0`; width from `auxiliaryTopLeftArea`/`auxiliaryTopRightArea`; none → main-screen pill if floating. Re-place on `didChangeScreenParametersNotification`. Tracking areas (`.activeAlways`, `.mouseEnteredAndExited`): the idle/counts shape sets `hoverIdle` (250 ms in, 400 ms out); note buttons set `pinned`. Keys: ⌘⏎ (Clear & re-enter) and Esc only as local key events while the panel is key — never global; the one global hotkey is the glance (default ⌥Space, read from `notch/hotkey` if present, e.g. `ctrl+opt+space`), via `RegisterEventHotKey`, its OSStatus logged.
- [ ] **Step 3: `NotchViews`** (match the mockup boards): counts (blue working, amber needs, green ready); approval (Allow once primary · Deny · Open · Later); question (choices · "Type an answer…" field: clicking it makes the panel key, Enter sends `type`, then `resignKey`; the draft is keyed by note id and dropped when the note goes); `other` (hint or ask line · Open · Later); finishedHandoff (Clear & re-enter ⌘⏎ · Copy prompt · Open tab · Later; clicking the note makes the panel key so ⌘⏎ applies to it only); confirmation (incl. "No answer: check the tab"); glance (rows; Re-enter + Copy per ready row; "+ N idle tabs with no hand-off"; two alert toggles → `switch`; weekly limit line); "N more"; `problem` line. Spring animation; Reduce Motion → opacity. No Focus reading (R25).
- [ ] **Step 4: `scripts/notch-install.sh`**: `swift build -c release --product flockbook-notch`; bundle `~/Applications/Flockbook Notch.app` (Info.plist: `CFBundleIdentifier dev.flockbook.notch`, `LSUIElement` true); `codesign -s - --force`; `~/Library/LaunchAgents/dev.flockbook.notch.plist` (RunAtLoad, KeepAlive, log `~/Library/Logs/flockbook-notch.log`); `launchctl bootout` (ignore error) + `bootstrap gui/$UID`. `--remove` = bootout + delete plist + app.
- [ ] **Step 5: Verify**: `swift build --product flockbook-notch` clean; `swift test` green; installer run; `launchctl print gui/$UID/dev.flockbook.notch` running; `stat -f %Lp ~/.config/herdr-app/flockbook/notch` → `700`; heartbeat < 6 s old.
- [ ] **Step 6: Commit** `feat(notch): Flockbook Notch app and installer`.

---

### Task 7: banner hand-over installer (owner-run)

**Files:** Create `~/claude-notes/herdr/scratch/notch-handover/install.mjs` (+ `test.mjs` beside it).

**Interfaces — Produces:** a patch to Claude Code's notify hook (`notify.mjs` in the user's Claude hooks folder): the ordinary needed/finished caller passes `handover: true` to `ping()` (~322); `reviewBanner` (~381) never does. With `handover`, for a session running in Herdr (`inHerdr()`, ~306), skip the banner only when the notch flag file (`notify-notch`, beside `notify-finished`) is not `off` AND `heartbeat.json` is < 15 s old with `presenting: true` AND `state.json` is < 10 s old AND its `noteTerminals` lists this session's Herdr terminal; otherwise banner as today. Log `decision: "notch"`. `cnotify notch on|off` writes that flag file.

- [ ] **Step 1:** Write `install.mjs` with `--hook <path> --cnotify <path>` (defaults to the real ones), `--dry-run` (prints both unified diffs, writes nothing), backups `*.pre-notch`, a manifest of the files it changed, idempotent, `--restore` (restores only the manifest's files, each only when it still equals the installed version; else prints the diff and refuses that file).
- [ ] **Step 2:** `test.mjs` on temp copies: dry run writes nothing; install patches both; second install no-op; `node --check` on the patched hook; restore brings back the originals; restore refuses a file after an owner edit; failure between the two writes → restore puts back the one changed file; the decision through the REAL callers: ordinary finished ping + app presenting + fresh state + terminal listed → skip; terminal not yet listed (blocked grace) → banner; state 11 s old → banner; `presenting: false` → banner; `reviewBanner → ping` path → banner; VS Code session → banner; heartbeat 16 s → banner.
- [ ] **Step 3:** Run `node test.mjs` → all pass. Give the owner the two `!` commands (dry run, then install) at task end. Do not run it on the real files.

---

### Task 8: deploy and live check

- [ ] **Step 1:** Full mod suite, `node test/plus/runall.mjs`, `herdr-app check mods/flockbook`, `swift test` → all green; paste counts.
- [ ] **Step 2:** `node ~/claude-notes/herdr/scratch/plus-s15/deploy.mjs s54-notch` (overview.js skipped; read its output for any error line); `launchctl kickstart -k gui/$UID/dev.flockbook.serve`.
- [ ] **Step 3:** Live, THROWAWAY tabs only: approval Allow once (command ran, "Sent"); Deny; single-select question pick; typed answer; a multi-select question shows Open/Later + hint; finished with hand-off → Copy (clipboard matches) → Clear & re-enter; glance rows; pause the pointer 1 s on Allow then click (note did not swap); type in the answer field while another tab blocks (draft kept); Settings master off → notch empties within 2 s; `cnotify`-style flag edit → same; lid-closed check if a display is at hand (else say so). One screenshot of an approval note, one of the glance.
- [ ] **Step 4:** Commit fixes; update the hand-off file and the `flockbook-notch` memory note.
