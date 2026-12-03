# Flockbook stage bars: a percentage and an honest time estimate (branch `custom/flockbook-compact-rows`)

Follow-up on this branch (not yet merged; head 6523cc1). Owner 12-03 ~11:10 PHT, looking at a live row
"🛠 building · Stage 1 of 4 · building … 40m so far": "theres really no percentage for this?" → "why is there no time
estimate for that task?" → "go give best solution. review with codex and fable to get best solution."

## What the row does today (code: `herdr-app/mods/flockbook/progress.js`)
- `stageProgress` gives fill `(n − ½)/4`, `leftMin: null`, `spentMin` = minutes since the tab started working.
- `rightLabel` shows the percentage only together with `leftMin`; with `spentMin` alone it shows "40m so far". So a
  filled bar with no estimate hides its percentage. Same for a wait past its typical time and for a round / plan
  whose estimate ran out.
- Nothing records how long a stage takes, so there is nothing to estimate from.
- The head repeats the background line's word: sub "🛠 building" + head "Stage 1 of 4 · building".
- The stage is read fresh each tick from the title symbols (`stageOf(list)`); between two agents (no 🛠 / 🧪 / ⏳ in the
  title) the stage bar disappears and the row glides; a stage that goes back (🛠 after 🧪, a fix) shows
  "Stage 1 of 4" over the held stage-2 fill (test "stage bar in the tick" pins that today).

## Options considered
| | Idea | Verdict |
|---|---|---|
| A | Percentage always shown when the bar has a fill: "13% · 40m so far" | **Yes**, cheap, answers the first question for every bar kind. |
| B | Learn each project's **build-agent run length** (one 🛠 shown continuously, start and end both seen) the way CI waits are learned (median of the last 10, learn 3) | **Yes** (Rev 2: the timed thing is the agent's own run, not "until the next symbol"): the only data Flockbook can collect without new reads. |
| C | Show "N m left" only when the learned runs agree (steady) and this run's start was seen; otherwise the usual range ("builds here: 10–60 min") | **Yes**: building varies with PR size; a single median would be a confident wrong number. |
| D | Live counter of the build agent: its tool calls (the subagent call-budget hook's `count-<agentId>`) against the typical total | No (for now): needs tab → session → agent-id mapping and a denominator; total calls vary with PR size just as time does, so the estimate is no steadier; only the fill would move more smoothly. |
| E | Scale the build estimate by PR size (plan task count, brief length, diff size) | No: during building no early size record exists in a stable place (plan-ledger builds already get the plan bar, which wins); diff size grows as it builds, so it cannot predict the end. |
| F | Back-fill history from past transcripts (implementer start/end) so estimates work on day one | No: reads many large files against the owner's CPU rule; its boundaries need not match the live learner's. Cold start = percentage + range note + learning note. |

## Recommendation (A + B + C, Rev 2 after Codex), the exact behaviour
Two separate things per tab (Codex P1 #1): the **milestone** (highest stage shown this run, what the bar's head and
base fill say) and the **timed activity** (one build-agent run, what the estimate is about).

1. **Right label (all bar kinds):** fill known → the percentage always leads: `62% · 4m left`, else `13% · 40m so far`,
   else `13%`; no fill (gliding) → `40m so far` as today. Nothing else about wait / round / plan bars changes (the
   wait-bar steadiness change Rev 1 had is dropped: it would remove countdowns the owner already sees).
2. **Run and milestone.** A stage run belongs to one tab (address) **and** one folder; it starts the first tick a
   pipeline-folder working tab with no review / plan record and no live wait shows a stage symbol. Milestone =
   max(stageOf(list), previous milestone) for the run: 🛠 1 building, 🧪 2 tests, ⏳ 3 CI, review dot 4. Between agents
   (no symbol) the milestone holds and the bar stays. The run ends (stage cleared, its `maxFill` entry deleted) when:
   the turn ends, the tab is blocked or kept, a review / plan record or a live wait wins, the folder changes or leaves
   a pipeline repo, or no stage symbol has shown for 30 min (held label expiry: the bar glides again). A later run at
   the same address starts at stage 1 with its own `maxFill` key (`address\tstage\t<run start>`, Codex P1 #4).
3. **Timing a build run (the only stage learned).** The activity is a 🛠 span: the ticks in a row whose list has 🛠.
   It is a sample only if all hold: its first tick followed a tick of this same tab ≤ 2 min earlier that had no 🛠
   (start witnessed); it ended with a tick of this tab ≤ 2 min after the last 🛠 tick that still has the tab working
   in the same run (end witnessed); every tick gap inside was 0 < gap ≤ 2 min (per-tab `s.at`, not the global tick, so a
   blocked or kept tab's time never counts; negative gaps break it); no 🧪 / ⏳ / review dot was shown during the span
   (one activity at a time; overlap → no sample); 1 min ≤ length ≤ 3 h; the run's milestone was ≤ 2 when it started (a
   fix build after tests still counts: it is a build-agent run). Key `build\tproject` in `KEY_PROGRESS_WAITS.usual`
   (existing shared key; `ci\tproject` stays the CI-wait learner's alone, Codex P1 #3). Stages 2–4 are milestone + "so
   far" only, no learning, no estimate (stage 4 never says "learning").
4. **Typical range, defined:** kept samples sorted `v` (n ≤ 10): median as `median()` today; `lo = v[floor((n−1)/4)]`,
   `hi = v[ceil(3(n−1)/4)]` (nearest rank); steady iff n ≥ 3 and `hi ≤ 2 × lo`. Example `[10, 10, 30]` → lo 10, hi 30,
   not steady.
5. **Fill and estimate for a 🛠 span** (milestone 1 or a fix build):
   - steady **and** this span's start witnessed → fill `(m − 1 + min(0.95, elapsed / median)) / 4` (m = milestone),
     `leftMin = median − elapsed` (null past it → "so far"), note `build: ~12m left (usual 25m)`;
   - otherwise → milestone fill `(m − ½)/4`, no `leftMin`, note `builds here: 10–60 min` (n ≥ 3) or `learning the typical
     build time (1 of 3 seen)`.
   - No 🛠 shown (between agents, stages 2–4) → milestone fill, note none.
   All held by the run's `maxFill` (never backwards within a run).
6. **Visible scope (Codex P2 #2):** the estimate's scope is in the info line on both surfaces (`build: ~12m left`),
   which the notch shows too; the right label stays option 2 (`13% · 12m left`), as review rounds' "left" is the
   round's.
7. **"so far" for a stage bar** counts from the current 🛠 span's start when one is shown, else from the run start.
8. **Head without the repeated word:** the entry's head is `Stage 1 of 4` plus `word: "building"`; barLook adds
   ` · building` only when the row's `sub` does not already contain the word (the notch has no `sub`, keeps it).
9. **Remote tabs** (`dir: null`) get no stage run (no pipeline flag without a local folder) and no sample.

## Owner decisions (dated)
- 12-03 right label option 2; real bars for CI wait / merge queue / stage; plan-writing tabs glide (in force, see
  `2026-12-03-flockbook-real-bars.md`).
- 12-03 ~11:30 PHT owner picked Rev 3 in full: percentage + learned first-build countdown when steady, else range (dialog).

## Tasks (failing test first, `herdr-app/test/progress.test.mjs`, extending it)
1. `rightLabel` leads with the percentage (A). Tests: filled + spentMin → `13% · 40m so far`; gliding → `40m so far`;
   past-usual wait → `95% · 50m so far`; existing wait countdown unchanged.
2. Pure `typicalRange(seen)` → `{median, lo, hi, steady}` (4). Tests: `[10,10,30]` not steady; `[20,25,30]` steady;
   n < 3 not steady.
3. Pure `stageStep({prev, list, dir, now, recordOrWait})` → `{stage, sample}` (2, 3) and `stageProgress({stage, seen,
   now})` (5–8). Tests: a clean 🛠 span → one sample; first sight mid-build → no countdown, no sample; tab blocked
   20 min mid-span (per-tab gap) → no sample; 🛠 with 🧪 overlap → no sample; 🧪 → 🛠 fix → milestone stays 2, the
   fix span is a sample; symbol gone > 30 min → run ends; stage 4 → no learning note; two turns at one address →
   second run starts at stage 1 with its own fill; steady + witnessed → leftMin + `build: ~Nm left`; spread → range
   note; < 3 → learning note.
4. Head word (8): tab-list row with sub `🛠 building` has no repeat; notch (no sub) keeps it.
5. Wire into `progressTick` (per-tab `s.at`; run cleared on keep / block / record / wait / folder change; `maxFill` key
   per run). Tick tests: remote tab with 🛠 and `dir: null` → glides, no sample, no extra spawn; old shared state with
   no `stage` field; working ⏳ → finished-turn CI wait → clear gives exactly the CI-wait learner's one sample and no
   build sample; two tabs in two worktrees of one project → independent fills, one append per clean span. Update the
   existing "stage bar in the tick" test (it pins today's back-to-stage-1 head). Existing unchanged-file-read and
   both-switches-off tests stay green. `npm test` + `herdr-app check`; `deploy.mjs <new suffix>` to the Mac; folds into
   the owner's look (item 10).

## Cost
No new file reads or spawns: the stage comes from title symbols already read; timings live in the existing shared key.
Whether real builds give enough clean 🛠 spans is a live question: the owner's look after a day of eaglewatch work
answers it (until then rows show the percentage + range / learning note).

## Rev 3 (after the Fable pass; overrides Rev 2 where they differ)
1. **Only a run's first 🛠 span is learned and counted down** (Fable P1-1): the span that starts while the milestone is
   1. Fix builds and later spans: milestone fill + "so far", no sample, no countdown. (overlays() dedupes glyphs, so a
   span is "any 🛠 shown": parallel agents count as one span; documented, not fixed.)
2. **A block or keep voids only the open span** (Fable P1-2): no sample, no countdown for it; the run, milestone and
   `maxFill` survive in the kept seen record, as today's bars do.
3. **A one-tick miss does not end the run** (Fable P2-3): it ends only on a different non-null folder, or a successful
   stat that lacks the `P` line; `dir: null` / a failed `sh` keeps it.
4. **The estimate is fixed at span start** (Fable P2-4): `{median, lo, hi, steady}` is snapshotted when the span
   starts, so another tab's new sample cannot flip the row mid-span.
5. **One clock for "so far"** (Fable P2-5): the right label keeps `s.since` (turn start), as today; Rev 2 item 7 is
   dropped.
6. **Stage 4 is not held** (Fable P2-6): the milestone holds stages 1–3 only; "Stage 4 of 4" shows only while a review
   symbol does, and a review dot before any 🛠 (a plan review, hand-run Codex) does not start a run. The head word is
   shown only while the held milestone's own symbol shows.
7. **Turn-over tabs** (Fable P2-7): a finished turn with a leftover 🛠 gets no bar (as today). Test: a turn that
   resumes with 🛠 already shown → no countdown, no sample.
8. **Short notes** (Fable P2-8): `usual build 25m` (steady, counting down), `longer than the usual 25m` (past the
   median), `builds 10–60m` (spread), `learning build time (1 of 3)`; they fit the ~225 px info line after
   `🛠 building · Stage 1 of 4`.
9. **Tests trimmed** per the Fable pass: no "wait countdown unchanged" (pinned at progress.test.mjs:363), no separate
   "n < 3 not steady", the remote-tab test asserts only "no sample". Added: the mixed set [3,3,4,4,5,5,5,6,30,40] with a
   fix span → the fix span is not counted down or learned; "block mid-run keeps the stage and fill".

**Owner pick (one dialog):** (1) Rev 3 in full: percentage + learned first-build time, a countdown only when past
builds agree, otherwise the range (recommended: the steadiness gate falls back to the range by itself, so the data
decides); (2) percentage + learned range only, countdown later; (3) percentage only.
