# Flockbook progress bars: design (2026-12-02)

Issue: ianjamila/flockbook#19. Repo `~/claude-notes/herdr/flockbook-plus` (push to `fork`; `origin` is upstream and returns 403).
This file moves into the build branch as `docs/superpowers/specs/2026-12-02-flockbook-progress-bars-design.md` when the build starts.

## Intent

The owner runs many Claude tabs at once (22 were busy on 12-02). They want to see at a glance how far along each busy tab is
and roughly how long it has left, without opening it. Idea source: https://github.com/OhMyGodItIsMe/task-progress-widget (MIT).

## What was found (12-02, changes the original #19 spec)

- Claude's own step list (TodoWrite / TaskCreate) is almost never there: 7 of 3,441 sessions ever made one, none since Nov 9,
  and today's sessions don't have the tool. A bar fed only by it would almost always be the "working" stripe.
- Plans (`docs/superpowers/plans/*.md`) are never ticked, even finished ones (0 of 29, 0 of 33 boxes), so plan tick boxes are no source either.
- Real progress records that DO exist:
  - **Review pipeline**: `<worktree>/.review/state.json` (`pr`, `maxRounds` usually 3, `rounds[]` with `n` and per-item
    rulings/`implemented`) plus one `.review/round-<n>/` folder per round. Rounds can pass the cap (seen: round 5 of 3).
  - **Plan-following builds (SDD)**: `<worktree>/.superpowers/sdd/<plan>/progress.md`, a free-text ledger with a
    `Plan: docs/superpowers/plans/<file>.md` line and lines like `Task 3 (#15b+c) done: …`. The plan's tasks are `### Task N` headings.
- The 15 s tick (`asks.js` `tickOnce`, `TICK_MS`) already runs `hc read` on every agent's screen, and `footerFolder()` gets the
  session's folder (its worktree) from Claude Code's footer line. So the folder is known each tick at no extra cost.
- The notch's Working rows carry only `{ id, title, where }` (`notch.js` ~line 197; Swift `NotchModel`), so the notch needs a
  small contract + view change, and the owner runs the notch installer once.

## Goals

- Each BUSY Claude tab (tab status `working`) shows a thin bar and a short text, on its tab-list row and on its notch glance Working row.
- Pipeline tab: the bar fills by round against the cap. Text such as `Round 2 of 3 · ~6 min` (time left in this round).
- Plan-following tab: the bar fills by tasks done. Text such as `4/7 · ~18 min`.
- Anything else (no record found, a remote tab, a stale record): a moving stripe and the minutes worked, e.g. `12 min in`.

## Non-goals

- No step list from Claude's own task tools (they're not in use). If they come back, that's a later issue.
- No bar for tabs that are not busy. Needs-you (amber) and finished (green) keep their current looks.
- No bar on the top tab strip or on the sidebar's workspace rows (they show only small per-tab marks; no room).
- No new process, timer or file watcher.

## Anti-goals (a failure even if it "works")

- A made-up time. Time left shows only where there is a basis (below), else minutes worked.
- A bar that runs backwards on normal progress, or jumps to full before the work is done (cap the fill at 95% until done).
- Noticeable CPU or memory cost: no redraws when nothing changed, and no whole-file re-reads of files that did not change.
- A stale record from an older PR or plan in a reused worktree showing as this tab's progress.

## Constraints

- Reuse the 15 s tick. For busy tabs only: `stat` the two files; re-read and re-parse a file only when its mtime or size changed
  (cache the parsed result per path). `state.json` can be ~100 KB; parse it only on change.
- Write the shared progress map only when a value changes (the pattern `tickOnce` already uses: compare JSON, then `setShared`).
- Text minutes are whole minutes, so a row redraws at most about once a minute from the clock.
- Mac + PC: the same mod runs on both. A tab whose address names another machine (`pc-wsl/t3`) has its files on that machine:
  on this machine it shows the stripe; that machine's own Flockbook shows its exact bar.
- Credit the formula from task-progress-widget (MIT) in THIRD_PARTY_NOTICES (formula only, no code copied).

## Approaches considered

1. **Read the files (picked by the owner, 12-02).** Exact numbers from the pipeline's and the ledger's own records. One reader per source.
   Remote tabs show the stripe on this machine.
2. Screen only: parse "Round 3 …" / "Task 4 …" from the screen the tick reads. Works across machines and costs nothing,
   but it loses its place once the line scrolls off and can be fooled by quoted text. Least accurate. Rejected.
3. Files + screen fallback: most coverage, about twice the build and tests. Rejected for cost.

Source of progress (owner, 12-02): pipeline stage + plan steps (not Claude's step list, not pipeline only).

## Decided

| Decision | By | Date |
|---|---|---|
| Sidebar (tab list) + notch, one branch | owner | 12-02 |
| Plan now; branch and build only after `custom/flockbook-notch-tidy` merges (it changes the same notch files) | owner | 12-02 |
| Progress source = pipeline stage + plan-ledger steps; stripe otherwise | owner | 12-02 |
| Read the files (not the screen) | owner | 12-02 |
| The bar replaces the spinning status mark on rows that show a bar; the slot stays blank so names line up; the top strip keeps its spinner | owner (asked), shape Claude's | 12-02 |
| "Sidebar rows" = the tab list (`tabs.js`, one row per tab); the sidebar's workspace rows (`side.js`) keep their marks | Claude | 12-02 |
| Time left only where there's a basis; else minutes worked | Claude | 12-02 |

## How it works

### Finding a tab's records (each tick, busy local tabs only)

- Folder: `footerFolder(screen, home)` from the screen the tick already read (today only computed for 🔀 tabs; compute it for every busy local tab).
- Pipeline record: `<folder>/.review/state.json`. Fresh only if it changed within the last 6 hours (my call; a reused worktree keeps
  an old PR's file). Round start times: the birth time (else mtime) of each `.review/round-<n>/` folder.
- Plan record: the newest `<folder>/.superpowers/sdd/*/progress.md` changed within the last 6 hours, and the plan file its `Plan:` line names.
- Both present and fresh: the one changed most recently wins (my call: it is what the tab is doing now).

### Pipeline progress

- Round k (= `rounds.length`, or k+1 while the next round's folder exists but its entry is not written yet; settle from the code), cap C = `maxRounds`.
- Fill = (k − 1 + p) / C, where p is the part of the current round done: 0 at its start, 0.5 once Codex's items are in, 0.8 once every item
  has a ruling, 0.95 while fixes are implemented. Capped at 0.95. Past the cap (k > C): hold at 0.95, text `Round 5` with no "of".
- Before any round (no fresh `state.json`): the stripe, text `Building · 12 min in`.
- Time left (this round only): from round 2 on, the average length of this PR's finished rounds minus the time already spent in the current one, at least 1 min.
  Round 1: no estimate, text `Round 1 of 3 · 8 min in`.

### Plan progress

- Total T = number of `### Task N` headings in the plan. Done D = distinct N with a ledger line matching `Task N … done` (also `Tasks 2-4 … done` ranges).
- Fill = D / T, plus the current step's share while it runs (spec formula): min(0.95, elapsed in step / average step time) / T, total capped at 0.95.
- Time left (spec formula, credit task-progress-widget): average time per finished step × steps left − time already spent on the current step, at least 1 min.
  The ledger has no times, so Flockbook notes the time it first saw each new D (kept in its shared state). Until two finished steps
  have been seen, no estimate: `4/7 · 12 min in`.
- A plan path that cannot be read, or T = 0: the stripe.

### What gets stored

A shared map `flockbook.progress`: `{ [address]: { kind: "pipeline" | "plan" | "none", fill: 0–0.95 | null, text, since } }`,
written only when it changes. `fill: null` = stripe. Pure functions (inputs → this object) live apart from the file reads, so the tests need no files.

### Tab list row (tabs.js)

- A busy agent row shows a 2 px bar along the bottom of the row (full row width inside its padding, track in a faint `t.dim`,
  fill in `t.working`), and the text after the name on the row's second line (the row already has a second-line form, `parts.sub`).
  If the row already has a second line (background work words), the progress text goes at that line's end.
- The status mark slot shows nothing for these rows (an empty box the mark's size); the program icon's dance stays (its own setting).
- Stripe: a short block sliding along the track with a native loop like `DANCE` (no JS timer).
- The hover box (`withHover`) gets one line with the full text, e.g. `Review round 2 of 3 · about 6 min left in this round`.

### Notch (notch.js + NotchKit + flockbook-notch views)

- Glance Working rows gain an optional `progress: { fill: number | null, text: string }`. Old apps ignore it (optional field; contract stays v1).
- The view draws the same thin bar under the row's title and the text on the right, in the notch's existing working colour.
  `fill: null` = a stripe (SwiftUI animation, only while the glance is open).
- The owner runs the notch installer once after deploy.

### Switch

- Two switches, both on by default (owner 12-02 ~17:25: "add settings to turn these on/off (turning off will revert to what it is right now"): Settings → Workflow "Progress bars" (tab list) and "Progress bars in the notch" (next to the notch settings). Off = exactly today's look in that place (spinner, no bars, no amber/green bars, no progress text). Both off: no reads.

## Tests (rule 6: each names its failure)

- Pipeline parse: round 2 of 3 with rulings → fill and text; round 5 of 3 → held at 0.95, `Round 5`; stale file → none; a round folder
  without its entry yet → counted per the code.
- Plan parse: `Task 3 (...) done`, `Tasks 2-4 review ... done` → D; plan with 7 `### Task` headings → T; unreadable plan → stripe.
- Time left: fewer than two seen steps → minutes worked, not a guess; formula matches the spec on a fixed example; never below 1 min.
- Caching: an unchanged mtime does not re-read (counts reads), so CPU stays flat.
- Notch: a working row carries `progress`; Swift decodes a row with and without it.
- Tab list: a busy row with progress has no spinner; a busy row without the switch keeps it.

## Left to the builder

- Exact sizes and spacing of the bar and text (match the row's existing second line).
- Where the pure parsers live (a new `progress.js` is the obvious home).
- The p steps inside a pipeline round can be tuned if the state file shows a clearer signal.

## Deploy and checks

- Mac and PC: mod deploy as before (owner GO), notch installer run by the owner on the Mac.
- Owner look: a tab in a pipeline round, a plan-following tab, and a plain busy tab each show the right bar in the tab list and the notch.

## Builder check (Sonnet, 12-02): answers (all settled; none needed the owner)

- File times: ONE fixed `sh` script per tick for all busy local tabs (BSD + GNU stat, like `sessions.js` LIST_SCRIPT; folders as arguments), not a spawn per tab. Parse a record only when its mtime/size changed.
- Round times: `state.json` stamps each round's rulings with `ranAt` (and `ruledAt` per item). A round ends at its `ranAt`; the next starts there. No stamp = no estimate (round folder times are not used).
- Round count while a round runs (entry written at start or end?): settle from the pipeline's code (`~/.claude/pipeline/lib`) at plan time; test on a real record copy.
- Every non-blocked agent's screen is read each tick already (`tickOnce` loop); `footerFolder` null → stripe.
- Stale records: 6 h window + most recently changed wins.
- First-seen step times: kept per address + ledger path in shared state, dropped when the tab stops being busy or the ledger changes; a gap > 30 min between seen steps (sleep) is left out of the average.
- Notch: the same address key as the tab list; `progress` is an optional Codable field (old apps ignore it).
- Owner-facing copy of this design: Claude Doc https://claude.ai/artifact/4y4wdccsPR6E4JLMqiTm23

## Animation (owner 12-02: "use same animation as the github link") — supersedes the stripe/spinner lines above

Source: task-progress-widget `progress_widget.py` draw_row (lines ~511-594), MIT, credit in THIRD_PARTY_NOTICES.
- No progress: a pill 1/4 of the track wide glides back and forth, 2.4 s there-and-back, cosine ease → gpui `loop("left", {from:0, to:track−seg, period:2400, easing:"ease-in-out"})`.
- Fill creeps within a step (min 0.95 of elapsed/avg) → `transition("width", {duration: TICK_MS, easing: linear})` toward the next tick's fill, so it glides, never jumps.
- ~~Breathing dot in the status slot~~ — DROPPED (owner 12-02 ~17:10 PHT: "instead of the pulsing orange dot just retain the dancing claude animation"). Working rows with a bar: the spinner goes, the status slot stays empty (line 117), and the program icon's existing dance (`DANCE` in tabs.js, setting `dance`) is the working sign. Needs-you / finished rows keep their usual status marks. Notch Working rows: no dot (they already sit under the "Working" heading). The widget's amber/green bar colours for needs-you / finished stay.
- Highlight on the filled part (widget: one-way sweep every 1.6 s, 3 lighter strokes) → tab list: `loop("left")` there-and-back (gpui loops only swing); notch (SwiftUI): one-way sweep as in the widget.
- Cost: native ~30 fps only while drawn, ≈ today's spinner (not lower). Render still runs only on value change.

## Row look (owner 12-02, with a screenshot of the widget: "it should match") — supersedes the row layout above

Each tab-list row (and notch glance row) is laid out like task-progress-widget's: program icon (dancing while working, in place of the widget's dot) · tab name · right label (percent; "needs you" in amber; "done" in green; minutes for a stripe row) · full-width bar · one info line "progress · time left · current step" (current step = the tick's existing Now line words, `nowOf(address)`).
- Needs-you rows: bar held at its last fill, amber, info "Waiting for your answer" (need question or reply) / "Waiting for you" (any other need; needReason cannot tell a permission prompt from a question, ruling 12-02). Finished rows: full green bar, "Finished", for as long as the tab shows as done today.
- This widens the earlier non-goal "needs-you and finished keep their looks": they now get the widget's amber/green bars.
- Rows get taller (3 lines) for agent tabs with a bar. Mock-up: the Claude Doc's drawing (doc colours; the app uses Flockbook's working/blocked/done theme colours).
