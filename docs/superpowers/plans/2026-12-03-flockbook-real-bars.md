# Flockbook real bars + right label (branch `custom/flockbook-compact-rows`)

Follow-up to #20. Owner 12-03: right label option 2, real bars for CI wait, merge queue and a stage bar before review.

## Owner decisions (dated)
- 12-03: right label = option 2: "62% · 4m left"; with no known end "15m so far" (mock-up 7PT4u2bp1jjhwdP6D8dxHn).
- 12-03: real bars for CI wait + merge queue + stage bar before review (all three); plan-writing tabs keep gliding.
- 12-03: bars Claude orange / amber / green; compact A+B+D; separators (already built on this branch).

## Settled defaults (from code, no owner choice needed)
- **Which bar wins:** a live CI / merge wait (what the tab does now: state.js `overlays()` `wait` entry) > fresh review or plan record > stage bar > gliding block.
- **Usual wait time:** Flockbook times each CI / merge wait it watches from start to end, per project (folder above `.worktrees/`; a remote tab: its machine) and kind; keeps the last 10; usual = their median. A wait counts only when its start was seen (not at the first tick or after a gap > 2 min), the tab is still open when it ends, and it lasted 1 min–3 h. Until 3 are seen the bar glides and says "learning the usual CI time (1 of 3 seen)". No GitHub calls.
- **Past the usual time / an estimate that ran out:** bar holds at 95%, right label "Nm so far" (today's rounds and plans said "1 min left" forever).
- **Stage bar:** only in a pipeline repo (folder has `.claude/pipeline.yml`), only with no fresh review / plan record and no live wait; stage from the title symbols: 🛠 building 1, 🧪 tests 2, ⏳ CI 3, a review symbol 4 → "Stage n of 4 · building", fill (n − ½)/4, never backwards, right label "Nm so far".
- **Reader:** progress.js cannot import state.js (state → asks → progress loop); state.js registers `overlays` with `setOverlayReader` at load. The tick reads the previous tick's background-work (≤ 15 s late), accepted.
- **Which tabs are read:** every open tab that is not blocked goes to the tick (working or not); a non-working tab gets a bar only with a live wait. The others only end wait timings.

## Tasks (failing test first, in `test/progress.test.mjs`)
1. **Right label (barLook):** entries carry `leftMin` / `spentMin`; right = `62% · 4m left`, else `15m so far`, else `62%`; the info line loses the time; pipeline / plan with < 30 s left → no `leftMin`. Tests: the three label forms; info line has no time; an estimate that ran out says "so far".
2. **Wait bars:** pure `waitProgress({kind, since, seen, now})` + `waitKind(overlayList)`; the tick keeps `wait: {kind, since, known}` per tab and `KEY_PROGRESS_WAITS = {at, usual: {"ci\tproject": [ms…]}}`. Tests: glide with < 3 seen; fill / left with a usual; past the usual 95% + so far; a wait that ends is timed; unseen start, gap, closed tab, < 1 min not timed; a live wait wins over a review record; a finished tab with a CI wait gets a bar.
3. **Stage bar:** stat script prints `P dir` for `.claude/pipeline.yml`; pure `stageOf(overlayList)` + `stageProgress`. Tests: parseStat `P`; stage in a pipeline folder with no record; none outside one; never backwards.
4. **Wiring:** asks.js sends every non-blocked tab (`working` flag); state.js `setOverlayReader(overlays)`; notch picks it up through barLook (check its sections show CI-wait tabs as working). `npm test` + `herdr-app check`; deploy to the Mac (`deploy.mjs`) for the owner's look.
5. **After the owner's OK:** CHANGELOG-plus line, PR to `custom/flockbook-herdr-plus`, fork CI, one Sonnet review, owner merge GO.
