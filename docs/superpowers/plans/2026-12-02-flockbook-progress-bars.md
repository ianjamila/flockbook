# Flockbook progress bars Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every busy Claude tab shows a progress bar with time left, on its Flockbook tab-list row and its notch glance row, laid out like task-progress-widget's rows. Two switches turn this off, and off brings back today's look.

**Architecture:** A new `progress.js` holds the pure parsers (review round, plan ledger, time left, row look) and one I/O function. The I/O function runs once per 15 s tick: it stats the busy tabs' records with one fixed `sh` script, re-parses only the files that changed, and writes the shared map `flockbook.progress` only when a value changes. `tabs.js` draws the bar from that map. `notch.js` adds an optional `progress` field to the glance rows, and the Swift notch app decodes and draws it.

**Tech Stack:** Herdr mod JS (gpui-kit elements, native `loop`/`transition`), `node --test`; Swift (NotchKit + SwiftUI), `swift test`.

**Spec:** `docs/superpowers/specs/2026-12-02-flockbook-progress-bars-design.md`. Its "Animation" and "Row look" sections at the end override earlier lines. Owner copy: Claude Doc https://claude.ai/artifact/4y4wdccsPR6E4JLMqiTm23 (rev 20). Issue ianjamila/flockbook#19.

## Owner decisions (dated; later sessions don't re-ask)

- 12-02: tab list + notch, one branch, one PR. Build only after `custom/flockbook-notch-tidy` merges into `custom/flockbook-herdr-plus`.
- 12-02: progress = review-pipeline round + plan-ledger tasks, read from files (not the screen); otherwise a gliding block + minutes worked.
- 12-02: the widget's animations: gliding block 2.4 s, fill creep over the tick, highlight on the fill (tab list swings, notch sweeps one way).
- 12-02: rows match the widget's look: icon · name · right label · full-width bar · info line. Needs-you = amber bar held at its last fill. Finished = full green bar.
- 12-02 ~17:10 PHT: NO pulsing or orange dot. On working rows with a bar the spinner goes and the status slot stays blank. The Claude icon's existing dance (`DANCE`, setting `dance`) is the working sign. Needs-you and finished rows keep their usual status marks.
- 12-02 ~17:25 PHT: switches to turn these off. **Off = exactly today's look** (spinner, no bars, no amber/green bars, no progress text, no extra hover line). Two switches, both on by default: "Progress bars" (Settings → Workflow, tab list) and "Progress bars in the notch" (with the other notch settings). With both off, the tick reads no progress files.
- 12-02: design approved (AskUserQuestion).

## Settled at plan time (Claude's calls, from code and real records)

- **Round count while a round runs.** `~/.claude/pipeline/lib/state.mjs#addRound` appends a round's entry only when the round's review result is in (`items` required), and `review-round.mjs#checkRound` expects round `rounds.length + 1`. So while round k's review runs, `rounds.length` is k−1 and the `.review/round-<k>/` folder already exists. Rule: **k = max(rounds.length, highest n of any `round-<n>` folder)**.
- **Round start times = the `round-<n>` folder's birth time** (BSD `stat -f %B`, GNU `stat -c %W`, falling back to mtime when the birth time is 0 or missing). This overrides the builder-check line "round folder times are not used". Reason: a real record (PR 2580, 9 rounds) carries `ranAt` on only 2 rounds. Without folder times, almost no tab would get an estimate.
- **Ruling and fix fields:** each item has `final.decision` once ruled, and `implemented: true` once fixed (seen in 39 of 39 live records). The cap is `maxRounds`.
- **Ledger formats vary:** `# SDD ledger — plan: docs/…md` (lowercase, in the title) as well as `Plan: …`. Task ids can be letters plus digits (`Task E1`). "Done" can be written `done`, `complete` or `completed`. Plan headings are `### Task <id>` with an optional `:` and title.
- **Colours:** the tab list uses the theme's `t.working`, `t.blocked` and `t.done`. The notch uses `Palette.working`, `.needs` and `.ready`.

## Global Constraints

- Tick: reuse `TICK_MS` (15 000). No new process, timer or file watcher. One `sh` spawn per tick for all busy local tabs, and only when at least one switch is on.
- Records count only if changed within **6 h**. When both a review record and a plan record are fresh, the one changed most recently wins.
- Fill is capped at **0.95** until done. The fill never runs backwards within a record: keep the max for the same record key.
- Time left only where there is a basis, and never below **1 min**. Whole minutes only. A gap of more than **30 min** between seen plan steps is left out of the average.
- Pipeline round share p: 0 = no entry yet for round k; 0.5 = the entry exists but some items have no `final.decision`; 0.8 = every item is ruled and none is `implemented`; 0.95 = any item is `implemented`. Fill = min(0.95, (k−1+p)/C). Past the cap (k > C): 0.95, head `Round k` with no "of".
- Plan fill = min(0.95, (D + min(0.95, elapsedInStep/avgStep)) / T). Time left = avgStep × (T−D) − elapsedInStep (widget formula, credit task-progress-widget, MIT).
- Gliding block: a quarter of the track wide, `loop("left", {from: 0, to: track − seg, period: 2400, easing: "ease-in-out"})`. Fill: `transition("width", {duration: TICK_MS, easing: "linear"})`. Highlight: an 18 px lighter pill swinging over the fill, `loop("left", {period: 1600})`.
- Copy: right label `NN%` / `needs you` / `done` / `N min`. Info line `<head> · <left> · <now step>`, where the now step is `nowOf(address)`, shortened to fit. Needs-you info: `Waiting for your answer` (need `question`), else `Waiting for you` (needReason cannot tell a permission prompt from a question: ruling 12-02, final review). Finished info: `Finished`.
- Mac + PC run the same mod. A tab whose address names another machine (`pc-wsl/t3`) shows the gliding block here.
- Credit the formula in `THIRD_PARTY_NOTICES.md` (formula only, no code copied).

## Review Focus

1. **A reused worktree with an older PR's review record changed in the last 6 h** while the tab now builds something else: the record wins only if it changed more recently than the ledger. Otherwise it shows as this tab's progress. Expected: the most recently changed record wins (test in Task 1).
2. **A folder path with spaces or non-ASCII letters** (`~/Claude Notes/…`): the stat script must take folders as positional arguments, never spliced into the script text (test in Task 2 runs the script on such a folder).
3. **A tab goes from working to needs-you and back:** the amber bar keeps the last fill and doesn't drop to 0. Back to working, the bar carries on (test in Task 3).
4. **The ledger is switched to another plan in the same worktree:** the seen step times reset. A rewrite of the same ledger with the same D does not reset them (test in Task 2).
5. **Both switches off:** no `sh` spawn, no reads, and the rows look exactly like today (test in Task 2 and Task 3).

---

### Task 0: Branch and docs (after notch-tidy has merged)

- [ ] **Step 1:** `git fetch fork` and confirm `git merge-base --is-ancestor custom/flockbook-notch-tidy fork/custom/flockbook-herdr-plus` (the tidy branch is local; only `ci/flockbook-notch-tidy-rN` copies are on the fork) exits 0 (or its PR shows merged). If not merged, stop: the build waits (owner decision).
- [ ] **Step 2:** `git switch -c custom/flockbook-progress-bars fork/custom/flockbook-herdr-plus`.
- [ ] **Step 3:** Copy the spec to `docs/superpowers/specs/2026-12-02-flockbook-progress-bars-design.md` and this plan to `docs/superpowers/plans/2026-12-02-flockbook-progress-bars.md`. Re-check the notch names this plan uses (`gather`, `NotchGlanceRow`, `NotchReadyRow`, `row(_:_:open:)`, `readyRow`): notch-tidy may have moved them. Adjust the paths in the plan copy if so.
- [ ] **Step 4:** Commit `docs: progress bars design + plan (#19)`.

### Task 1: Pure parsers (`progress.js`)

**Files:** Create `herdr-app/mods/flockbook/progress.js` (a `// <pure>` block, as in tabs.js). Test: create `herdr-app/test/progress.test.mjs`.

**Interfaces (Produces):**
- `roundOf(state, roundDirs: {n:number, born:number}[]) → { k:number, cap:number|null }`
- `pipelineProgress({ state, roundDirs, now }) → Entry`
- `planTaskIds(planText) → string[]` · `ledgerPlanPath(ledgerText) → string|null` · `ledgerDone(ledgerText, ids:string[]) → Set<string>`
- `planProgress({ ids, done:Set, marks:{d:number, at:number}[], now, busySince }) → Entry`
- `pickRecord(review: {mtime, entry}|null, plan: {mtime, entry}|null, now) → Entry|null` (6 h freshness, newest wins)
- `Entry = { kind:"pipeline"|"plan"|"none", fill:number|null, head:string, left:string, tip:string }`
- `minutesText(ms) → "N min"` (whole minutes, at least 1)

- [ ] **Step 1: Write the failing tests** in `progress.test.mjs`. Each names its failure:
  - `round counted from its folder while its review runs` — rounds `[{n:1}]` and dirs 1, 2 → `k === 2` (catches the off-by-one).
  - `round 2 of 3, all ruled, none fixed` — fill `(1+0.8)/3`, head `Round 2 of 3`.
  - `past the cap holds at 95%` — k 5, cap 3 → fill `0.95`, head `Round 5`.
  - `time left from finished rounds` — round births t0, t0+20m, t0+40m, now t0+45m → left `15 min left`. Now t0+70m → `1 min left` (never 0). Round 1 → `N min in`, no estimate.
  - `plan task ids and done` — headings `### Task 1: A`, `### Task E2`, `### Task 3` → `["1","E2","3"]`. Ledger lines `Task 3 (#15b+c) done: x`, `Tasks 1-2 review … done`, `Task E2: complete (…)` → all done. `Task E2: dispatched` alone → not done. `ledgerPlanPath` reads both `Plan: docs/…md` and `# SDD ledger — plan: docs/…md`.
  - `fewer than two seen steps gives minutes worked` — one mark → left `N min in`, not a guess.
  - `sleep gap left out of the average` — marks at 0, 10 m, 60 m (gap 50 m) → average 10 m.
  - `stale record ignored, newest record wins` — review mtime now−7 h → null. Review older than the ledger (both fresh) → plan entry wins.
  - `unreadable plan or no tasks gives the gliding block` — `ids = []` → `{kind:"none", fill:null}`.
- [ ] **Step 2:** `cd herdr-app && node --import ./test/stub/register.mjs --test test/progress.test.mjs` → FAIL (module missing).
- [ ] **Step 3:** Implement the functions above with the Global Constraints' numbers. `tip` examples: `Review round 2 of 3 · about 6 min left in this round`, `Plan task 5 of 7 · about 18 min left`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(progress): parsers for review rounds and plan ledgers (#19)`.

### Task 2: Reading the records each tick, and the switches

**Files:** Modify `progress.js` (I/O part, below the pure block), `asks.js` (`tickOnce`), `config.js` (`DEFAULTS`, `CHOICES`), `settings.js` (two entries). Test: extend `progress.test.mjs` and `settings.test.mjs`.

**Interfaces:**
- Consumes: Task 1 functions.
- Produces: `KEY_PROGRESS = "flockbook.progress"` (`{[address]: Entry}`), `KEY_PROGRESS_SEEN = "flockbook.progress.seen"` (`{[address]: {ledger:string, since:number, marks:{d,at}[]}}`), `progressOf(address) → Entry|null` (via `snapShared`), `progressOn() → {list:boolean, notch:boolean}`, `STAT_SCRIPT` (string), `parseStat(stdout) → Map<folder, {state?:{mtime,size}, rounds:{n,born}[], ledgers:{path,mtime,size}[]}>`, `async progressTick(busy:{address, dir:string|null}[], keep:string[] /* blocked addresses */, deps = {exec, readTextFile, shared, setShared, now})`.

- [ ] **Step 1: Write the failing tests:**
  - `stat script reads a folder with spaces` — make a temp folder `a b/ü` holding `.review/state.json`, `.review/round-1/` and `.superpowers/sdd/p/progress.md`. Run `/bin/sh -c STAT_SCRIPT sh <dir>`, then `parseStat` → one state, `rounds[0].n === 1` with `born > 0`, one ledger (catches BSD/GNU stat and quoting mistakes).
  - `unchanged files are not re-read` — call `progressTick` twice with a fake `exec` returning the same mtime/size → fake `readTextFile` called once per file (CPU stays flat).
  - `map written only on change` — two identical ticks → `setShared(KEY_PROGRESS)` called once.
  - `a remote tab gets the gliding block` — `dir: null` → entry `{kind:"none", fill:null}`, head `Working`, and no exec for it.
  - `seen steps reset when the ledger changes plan` — same ledger path, D 3→4 → marks appended. A different ledger path → marks reset.
  - `needs-you keeps the last fill` — an address in `keep` (blocked) keeps its last entry untouched. An address that is neither busy nor blocked is dropped.
  - `both switches off: no reads` — `progressOn()` both false → `progressTick` is not called and the map is cleared once (`settings.test.mjs`: the two keys exist with default `on`).
- [ ] **Step 2:** Run `node --import ./test/stub/register.mjs --test test/progress.test.mjs test/settings.test.mjs` → FAIL.
- [ ] **Step 3:** Implement:
  - `STAT_SCRIPT`: fixed text, folders as `"$@"`, `LC_ALL=C`, gnu/bsd detection as in `sessions.js` `LIST_SCRIPT`. For each folder it prints tab-separated lines `S <dir> <mtime> <size>` (state.json), `R <dir> <n> <birth|mtime>` (each `round-<n>` dir) and `L <dir> <mtime> <size> <path>` (each `.superpowers/sdd/*/progress.md`). Run with `exec("/bin/sh", ["-c", STAT_SCRIPT, "sh", ...dirs], {timeout: 10_000})`.
  - A module-level cache `Map<path, {mtime, size, value}>`. Re-read with `readTextFile` only when mtime or size changed. For a ledger, read the plan file it names once per ledger change (path relative to the folder).
  - Keep fills from going backwards: per address and record key (`state.json:pr` or ledger path), keep the max fill.
  - `asks.js tickOnce`: for every `a.status === "working"` agent, push `{address, dir: remote ? null : footerFolder(r.stdout, home())}` (reuses the screen already read). After the loop, if either switch is on, `await progressTick(busy, blockedAddresses, {exec, readTextFile, shared, setShared, now: Date.now()})`. If both are off and the map is non-empty, `setShared(KEY_PROGRESS, {})`.
  - `config.js`: `progress_bars: "on"`, `notch_progress: "on"`, choices `["on","off"]`. `settings.js`: in the Workflow group, `{ key: "progress_bars", title: "Progress bars", about: "In the tab list, a working tab shows how far along it is and about how long is left (review rounds and plan tasks), like a progress widget. Off: the rows look as before, with the spinner." }`. Next to `notch_glance`: `{ key: "notch_progress", title: "Progress bars in the notch", about: "The notch glance shows the same bars. Off: its rows look as before." }`.
- [ ] **Step 4:** Same command → PASS. Then `cd herdr-app && npm test` → all green.
- [ ] **Step 5:** Commit `feat(progress): read review and plan records on the tick, behind two switches (#19)`.

### Task 3: Tab-list rows

**Files:** Modify `progress.js` (pure `barLook`, `markFor`), `tabs.js` (row builder around `programMark`/`statusMark`/`name`, and `withHover` extra). Test: extend `progress.test.mjs`.

**Interfaces:**
- Produces: `barLook({ on:boolean, status, entry:Entry|null, need:string|null, step:string|null }) → null | { tone:"working"|"blocked"|"done", fill:number|null, right:string, info:string, tip:string|null }` and `markFor(status, look) → "blank"|"status"` (`blank` only when `tone === "working"`).

- [ ] **Step 1: Write the failing tests:**
  - `switch off returns today's row` — `on:false` → `null` for every status (the row builder then takes today's path unchanged).
  - `working row with a bar hides the spinner` — `markFor("working", look) === "blank"`. `markFor("working", null) === "status"`.
  - `needs-you is amber with the last fill` — status blocked, entry fill 0.6 → tone `blocked`, fill 0.6, right `needs you`, info `Waiting for your answer` when need `question`.
  - `finished is a full green bar` — status done → fill 1, right `done`, info `Finished`.
  - `no record shows minutes and the step` — entry `{kind:"none", head:"Working", left:"12 min in"}`, step `Running the tests` → right `12 min`, info `Working · Running the tests`.
- [ ] **Step 2:** Run the progress tests → FAIL.
- [ ] **Step 3:** Implement `barLook`/`markFor`. In `tabs.js`, when `look` is non-null, the row becomes a `v_flex` (`min_h` grows to 3 lines, as in the mock-up):
  - line 1: today's children, except that the status slot is an empty `div().size(13).flex_none()` when `markFor` says `blank`. The right label sits before the ⌘-key / × children, in the tone colour, `font_weight(600)`.
  - line 2: the track (`h(4)`, `rounded`, `bg(t.dim)` faint) holding the fill (`w(fill × trackW)`, tone colour, `transition("width", …)`, `overflow_hidden`) and the highlight pill (working only, lighter: tone colour at higher opacity). `fill: null` → the gliding block. `trackW` = the list width (`shared(KEY_LIST_W) ?? 250`) minus the row's horizontal padding.
  - line 3: `info`, 11.5 px. Muted for working, tone colour for needs-you and finished.
  - `withHover` `extra` gets `look.tip` when present.
  - Element ids: `vbar-<tab.id>`, `vfill-<tab.id>`, `vglide-<tab.id>`, `vshine-<tab.id>`.
- [ ] **Step 4:** Run the progress tests → PASS. Then `npm test` (rowgolden included) → green.
- [ ] **Step 5:** Commit `feat(tabs): progress rows with bar, time left and step (#19)`.

### Task 4: Notch

**Files:** Modify `herdr-app/mods/flockbook/notch.js` (`gather`, glance build ~`working: working.map(…)`, ready rows). Modify `Sources/NotchKit/NotchModel.swift` (`NotchProgress`; optional `progress` on `NotchGlanceRow` and `NotchReadyRow`). Modify `Sources/flockbook-notch/NotchViews.swift` (Working, needs and Ready rows). Tests: extend `herdr-app/test/notch.test.mjs` and `Tests/NotchKitTests/NotchModelTests.swift`.

**Interfaces:**
- Consumes: `barLook`, `progressOf`, `progressOn().notch` (through `deps`, as notch.js takes its other inputs).
- Produces: glance row field `progress?: { tone:"working"|"blocked"|"done", fill:number|null, right:string, info:string }`, added to a row only when it is non-null (contract stays v1). Swift: `public struct NotchProgress: Decodable, Equatable, Sendable { tone: String; fill: Double?; right: String; info: String }`.

- [ ] **Step 1: Write the failing tests:**
  - notch.test.mjs `working row carries progress` — deps give an entry for `t9` → `state.glance.working[0].progress.right === "60%"`. With `notch_progress` off → the row has no `progress` key (old look).
  - NotchModelTests `testGlanceRowDecodesWithAndWithoutProgress` — JSON with `"progress":{"tone":"working","fill":0.6,"right":"60%","info":"Round 2 of 3"}` decodes. A row without it decodes with `progress == nil`. `"fill":null` decodes as `nil` (the gliding block).
- [ ] **Step 2:** `npm test` and `swift test --filter NotchModelTests` → FAIL.
- [ ] **Step 3:** Implement. View: a row with `progress` becomes a `VStack(spacing: 3)`: today's HStack with the right label (tone colour, semibold) replacing `place` on the right. Then a 3 pt `Capsule` track, with the fill using `.animation(.linear(duration: 15), value: fill)`. `fill == nil` → a quarter-width capsule gliding there-and-back over 2.4 s with ease-in-out. Working fills get a one-way highlight sweep every 1.6 s. Then the info line at 10.5 pt. Under `reduceMotion`, no gliding or sweep (a still block). A row without `progress` is drawn exactly as today. Tone colours: `Palette.working`, `.needs`, `.ready`.
- [ ] **Step 4:** `npm test` and `swift test` → PASS. `swift build -c release` → OK.
- [ ] **Step 5:** Commit `feat(notch): progress bars on glance rows (#19)`.

### Task 5: Credit, full check, PR, deploy

- [ ] **Step 1:** Add to `THIRD_PARTY_NOTICES.md`: task-progress-widget (https://github.com/OhMyGodItIsMe/task-progress-widget), MIT, "the time-left formula and the row look; no code copied". Add a `CHANGELOG-plus.md` line.
- [ ] **Step 2:** `cd herdr-app && npm test` and `swift test` → all green. Keep the output in a log file and paste only the totals.
- [ ] **Step 3:** Push to `fork`. Open a PR against `custom/flockbook-herdr-plus` whose body starts with `## In plain English`, and wait for fork CI with `gh pr checks <PR> --watch --interval 60` in the background.
- [ ] **Step 4:** One Sonnet review (spec + quality) of the diff. One fix, at most one re-review (token rules).
- [ ] **Step 5:** Owner GO (AskUserQuestion) → deploy the mod to Mac + PC as in the notch thread. The owner runs the notch installer once.
- [ ] **Step 6:** Owner look: a tab in a review round, a plan-following tab and a plain busy tab each show the right bar in the tab list and the notch. Both switches off → today's look.
