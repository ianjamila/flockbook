// Tests for a finished turn that waits on CI (owner 11-12 16:49: "this terminal is waiting for CI but was already put
// as Done in the overview"): asks.js ciWaiting + backgroundWork's `ci`, and state.js putting such a tab under
// "Waiting on CI" (working), not Done. Run: node test-ciwait.mjs
import { FIXDIR } from "./paths.mjs";
import fs from "node:fs";
import { loadMod, fakeShared } from "./loadmod.mjs";
const FIX = FIXDIR;
let bad = 0;
const eq = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? "PASS" : "FAIL", n, ok ? "" : `→ ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };

const st = fakeShared();
const asks = await loadMod("asks.js", { herdr: { ...st, agents: () => [], home: () => "/Users/you", appHome: () => "/x" } });
const { ciWaiting, backgroundWork } = asks;
const R = "─".repeat(60);
const foot = (extra = "") => `${R}\n❯ \n${R}\n  you:\\~/x | WORK e@x | p\n  Opus 5.5\n  ⏵⏵ auto mode on${extra}`;

// The real screen (t24, PR #316): "CI on PR #316 is still running", 1 shell.
const real = fs.readFileSync(FIX + "ci-wait-t24.txt", "utf8");
eq("real: waiting on CI", ciWaiting(real), true);
eq("real: backgroundWork carries ci", backgroundWork(real), { shells: 1, agents: 0, ci: true });
eq("waiting for CI + shell", ciWaiting(`⏺ Waiting for CI on PR #316, including its Windows run.\n\n✻ Churned · done 4:42 PM · 1 shell still running\n\n${foot(" · 1 shell")}`), true);
eq("CI still in progress", ciWaiting(`⏺ CI is in progress on #12; I'll report when it ends.\n\n${foot(" · 1 shell")}`), true);
eq("no shell running: not waiting", ciWaiting(`⏺ Waiting for CI on PR #316.\n\n${foot()}`), false);
eq("shell but no CI words: not waiting", ciWaiting(`⏺ Fixed the bug; tests pass.\n\n${foot(" · 1 shell")}`), false);
eq("CI passed: not waiting", ciWaiting(`⏺ CI passed on #316. Ready to merge.\n\n${foot(" · 1 shell")}`), false);
eq("an older turn's CI wait above a newer prompt does not count", ciWaiting(`⏺ Waiting for CI on #1.\n❯ do something else\n\n⏺ Done, nothing else.\n\n${foot(" · 1 shell")}`), false);
eq("background command line is not the reply", ciWaiting(`⏺ Background command "Wait for CI on PR 316" completed (exit code 0)\n\n⏺ All green; merged.\n\n${foot(" · 1 shell")}`), false);
eq("no input box", ciWaiting("⏺ Waiting for CI"), false);
// s13 Codex R1 P2: the CI words in a later paragraph of the same final reply.
eq("CI wait in the reply's 2nd paragraph", ciWaiting(`⏺ Changes are committed and pushed.\n\n  Waiting for CI on PR #320 now.\n\n${foot(" · 1 shell")}`), true);
eq("2nd paragraph, wrapped", ciWaiting(`⏺ Pushed the fix.\n\n  Next I'm waiting for CI on PR #320,\n  then I'll report.\n\n${foot(" · 1 shell")}`), true);
eq("a tool's output below the reply is not the reply", ciWaiting(`⏺ Fixed it.\n\n⏺ Bash(gh pr checks 320)\n  ⎿  waiting for CI to finish\n\n${foot(" · 1 shell")}`), false);
eq("plain shell: ci absent", backgroundWork(`⏺ Started the dev server.\n\n${foot(" · 1 shell")}`), { shells: 1, agents: 0 });

// Owner 11-14 02:54 ("why are you saying that you are done in overview"): a turn waiting on a GitHub build (a
// workflow run, Actions) is a CI wait too, not Done.
const gh = (text) => ciWaiting(`⏺ ${text}\n\n${foot(" · 1 shell")}`);
eq("real s24: helper build still running on GitHub", gh("The PC helper build is still running on GitHub (fork run 43486805388); I'll stage it when it ends."), true);
eq("waiting for the GitHub build", gh("Pushed. Waiting for the GitHub build to finish."), true);
eq("waiting on the GitHub Actions run", gh("Waiting on the GitHub Actions run for the Windows helper."), true);
eq("waiting for the workflow run", gh("Started the helpers workflow on the fork; waiting for the workflow run."), true);
eq("the workflow run is in progress", gh("The helpers.yml workflow run is in progress; about 10 minutes left."), true);
eq("Actions run still running", gh("The Actions run 4348 is still running."), true);
eq("waiting for the build", gh("Waiting for the build on the fork."), true);
eq("the release build is running", gh("The release build is running on GitHub now."), true);
eq("GitHub build passed: not waiting", gh("The GitHub build passed; the helper is installed."), false);
eq("pushed to GitHub: not waiting", gh("Pushed the branch to GitHub and updated the PR body."), false);
eq("a local build that finished: not waiting", gh("The build finished locally in 40 s; all tests pass."), false);
// Owner 11-14 20:00 ("this is already in the done tab of the overview when its not yet done"): the #2049 reply said
// its browser tests (E2E) were running, with no "CI" word in it.
eq("real 11-14: browser tests are now running", gh("All four round 9 fixes are in, the quick check passed, and they're pushed to the PR (still a draft). The browser tests are now running on the new version (run 43591876704, about 15 minutes). After that I'll ask you for round 10 to review these fixes."), true);
eq("E2E run still running", gh("The E2E run is still running on #2049."), true);
eq("e2e tests are running", gh("Pushed; the e2e tests are running now."), true);
eq("the checks are in progress", gh("The PR checks are in progress; I'll report when they end."), true);
eq("browser tests passed: not waiting", gh("The browser tests passed on the new version."), false);
eq("unit tests ran locally: not waiting", gh("The unit tests are done and pass locally."), false);
eq("GitHub build wait carries ci", backgroundWork(`⏺ Waiting for the GitHub build.\n\n${foot(" · 1 shell")}`), { shells: 1, agents: 0, ci: true });

// Owner 11-12 s14 ("this is waiting on codex recheck not me"): a finished turn whose shell runs a Codex review.
const t1h = `⏺ The live resume poll is running (last ran 28 s ago, 11 sessions remembered) and its lock is free. Waiting\n  on the Codex recheck.\n\n✻ Worked for 11m 21s · 1 shell still running\n\n${foot(" · 1 shell")}`;
eq("Codex recheck wait (t1h): review", backgroundWork(t1h), { shells: 1, agents: 0, review: true });
eq("Codex review running in the background: review", backgroundWork(`⏺ The Codex review is running in the background (effort high). I'll read its report when it finishes.\n\n${foot(" · 1 shell")}`), { shells: 1, agents: 0, review: true });
eq("Codex review still running: review", backgroundWork(`⏺ The Codex review is still running (effort high).\n\n${foot(" · 1 shell")}`)?.review, true);
eq("Codex findings reported, shell left: no review wait", backgroundWork(`⏺ Codex found 7 issues; all fixed and tested.\n\n${foot(" · 1 shell")}`), { shells: 1, agents: 0 });
eq("Codex wait without a shell: nothing", backgroundWork(`⏺ Waiting on the Codex recheck.\n\n${foot()}`), null);
// Owner 11-14 (#2049): the pipeline's own Codex call — "Waiting for the round 10 Codex job".
eq("round N Codex job: review", backgroundWork(`⏺ Waiting for the round 10 Codex job.\n\n${foot(" · 1 shell")}`)?.review, true);
eq("R3 Codex review: review", backgroundWork(`⏺ Now waiting on the R3 Codex review.\n\n${foot(" · 1 shell")}`)?.review, true);
st.setShared("flockbook.now", { t1: { now: "Waiting for the round 10 Codex job", steps: [], helpers: [] }, t2: { now: "Waiting for the browser tests to finish", steps: [], helpers: [] }, t3: { now: "Editing state.js", steps: [], helpers: [] } });
eq("nowWait: Codex job → review", asks.nowWait("t1"), "review");
eq("nowWait: browser tests → ci", asks.nowWait("t2"), "ci");
eq("nowWait: plain work → null", [asks.nowWait("t3"), asks.nowWait("nope"), asks.nowWait(null)], [null, null, null]);
// Owner 12-03 11:18: a working tab watching its PR in the merge queue, whose Now line counts the queue's checks, is
// merging, not waiting on CI; one that joins the queue only after CI stays CI.
st.setShared("flockbook.now", { t4: { now: "Watching #2912 in the merge queue: 6 checks still running", steps: [], helpers: [] }, t5: { now: "Waiting for CI, then it goes through the merge queue", steps: [], helpers: [] } });
eq("nowWait: in the merge queue with checks running → merge", asks.nowWait("t4"), "merge");
eq("nowWait: CI first, the merge queue later → ci", asks.nowWait("t5"), "ci");
// Live 12-03 11:36 (tabs "⏳ Eaglewatch PR #2925 merge" / "#2913 merge" read "Stage 3 of 4 · CI"): a PR sent to the queue,
// or one that has not merged yet, is a merge wait; one that will be added later is not.
st.setShared("flockbook.now", {
  t6: { now: "I've sent #2925 to GitHub's merge queue, which re-tests it on top of the latest main and then merges it.", steps: [], helpers: [] },
  t7: { now: "#2913 hasn't merged yet.", steps: [], helpers: [] },
  t8: { now: "Once CI passes it'll be added to the merge queue.", steps: [], helpers: [] },
});
// PR #23 review: a WORKING tab's Now line is its live step, so only a PR in the queue now counts (MERGE_NOW); the loose
// MERGE_WAIT words ("in the queue", "is merging", "hasn't merged yet") are read from an ended turn's reply (endedWait).
eq("nowWait: sent to the merge queue → merge; not merged yet (a live step) / added later → not", ["t6", "t7", "t8"].map(asks.nowWait), ["merge", null, null]);
st.setShared("flockbook.now", {
  q1: { now: "Adding retry to the jobs in the queue", steps: [], helpers: [] },
  q2: { now: "Refactor so the helper is merging the two arrays", steps: [], helpers: [] },
  q3: { now: "this merges once the tests pass", steps: [], helpers: [] },
  q4: { now: "#2912 is currently in the merge queue at position 2.", steps: [], helpers: [] },
});
eq("nowWait: code work that says queue / merging is not a merge wait", ["q1", "q2", "q3"].map(asks.nowWait), [null, null, null]);
eq("nowWait: currently in the merge queue → merge", asks.nowWait("q4"), "merge");
// …and a CI wait whose reply says what happens before / once it reaches the queue stays CI.
eq("CI wait before it enters the queue stays CI", backgroundWork(`⏺ Waiting for CI on #5; before it enters the merge queue, 3 checks are pending.\n\n${foot(" · 1 shell")}`), { shells: 1, agents: 0, ci: true });
eq("currently in the merge queue, CI checks running → merge", backgroundWork(`⏺ #5 is currently in the merge queue; CI checks still running.\n\n${foot(" · 1 shell")}`), { shells: 1, agents: 0, merge: true });
eq("once it's in the merge queue (later), CI running now → CI", backgroundWork(`⏺ CI is still running on #5. Once it's in the merge queue, checks pending there are its own.\n\n${foot(" · 1 shell")}`), { shells: 1, agents: 0, ci: true });
eq("CI wins over review when both", backgroundWork(`⏺ Waiting for CI on #3; the Codex review is still running too.\n\n${foot(" · 1 shell")}`), { shells: 1, agents: 0, ci: true });

// state.js: a ✅ tab (results) whose turn ended waiting on CI sits under "Waiting on CI" and counts as working.
const tab = { id: "tb1", status: "done" };
const agent = { address: "t24", tab: "tb1", status: "done", title: "✅ Claude-pipeline PR #299 follow-ups" };
let bg = { shells: 1, agents: 0, ci: true };
const state = await loadMod("state.js", {
  herdr: { ...st, agents: () => [agent], panes: () => [], spaces: () => [], focused: () => null, appHome: () => "/x" },
  "./asks.js": { askOf: () => null, prOf: () => null, bgOf: () => bg, bgWords: asks.bgWords, askMark: () => null, handoffOf: () => true, nowWait: () => null, endedOf: () => false },
});
const ss = state.subStatus(tab);
eq("CI wait: sub-group", ss?.key, "ci");
eq("CI wait: counts as working", ss?.background, true);
eq("CI wait: tab mark working", state.tabStatus(tab), "working");
eq("CI wait: hint names it", /⏳ waiting on CI/.test(ss?.hint ?? ""), true);
eq("CI wait: no hand-off flag while CI runs", /🤝/.test(ss?.glyphs ?? ""), false);
bg = { shells: 1, agents: 0, review: true };
const sr = state.subStatus(tab);
eq("review wait: sub-group Waiting on a review", sr?.key, "reviewwait");
eq("review wait: counts as working", [sr?.background, state.tabStatus(tab)], [true, "working"]);
eq("review wait: hint names it", /🔍 waiting on a review/.test(sr?.hint ?? ""), true);
eq("review wait: no hand-off flag", /🤝/.test(sr?.glyphs ?? ""), false);
bg = { shells: 1, agents: 0 };
const s2 = state.subStatus(tab);
eq("leftover shell only: goes by status (hand-off allowed with shells)", [s2?.key, s2?.background, state.tabStatus(tab)], ["handoff", false, "done"]);

// Owner 11-14 20:00: "⏳✅ EagleWatch PR #2049 …" sat in Done — the title's ✅ outranked its ⏳ and a ✅ only counts
// while the turn runs. The tab-title hook keeps ⏳ / 🔍 only while a CI watch / Codex run goes on, so on a finished
// turn they are live work, ahead of a leftover ✅ (whether or not the reply says so). #2 (11-28): a ⏳ counts only while
// a shell or agent still runs behind the turn; with none it is a leftover mark (below).
for (const b of [null, { shells: 1, agents: 0 }]) {
  bg = b;
  const w = b ? "shell, reply not read as CI" : "no footer read";
  if (b) {
    agent.title = "⏳✅ EagleWatch PR #2049 signed-out redirect";
    const sc = state.subStatus(tab);
    eq(`title ⏳✅ (${w}): Waiting on CI`, sc?.key, "ci");
    eq(`title ⏳✅ (${w}): working`, [sc?.background, state.tabStatus(tab)], [true, "working"]);
    eq(`title ⏳✅ (${w}): no hand-off flag`, /🤝/.test(sc?.glyphs ?? ""), false);
  }
  agent.title = "🔍✅ Claude-pipeline PR #299 follow-ups";
  const sv = state.subStatus(tab);
  eq(`title 🔍✅ (${w}): In review, working`, [sv?.key, sv?.background, state.tabStatus(tab)], ["review", true, "working"]);
  if (b) {
    agent.title = "⏳🔀 Claude-pipeline PR #299 follow-ups";
    eq(`title ⏳🔀 after "merge" (${w}): Waiting on CI, working`, [state.subStatus(tab)?.key, state.tabStatus(tab)], ["ci", "working"]);
  }
}
// #2 (11-28): a ⏳ left in the title after its watch exited, nothing running behind the finished turn: not "Waiting on CI".
bg = null;
agent.title = "⏳✅ EagleWatch PR #2049 signed-out redirect";
const sl = state.subStatus(tab);
eq("leftover ⏳ (no shell, no agent): not Waiting on CI, not working", [sl?.key === "ci", sl?.background, state.tabStatus(tab)], [false, false, "done"]);
eq("leftover ⏳: no overlay carries wait", state.overlays(agent).some((o) => o.wait && o.glyph === "⏳"), false);
bg = null;
agent.title = "✅ Claude-pipeline PR #299 follow-ups";
eq("title ✅ alone, finished: not working", [state.subStatus(tab)?.key, state.subStatus(tab)?.background, state.tabStatus(tab)], ["handoff", false, "done"]);
agent.status = "working"; tab.status = "working";
agent.title = "⏳✅ EagleWatch PR #2049 signed-out redirect";
eq("title ⏳✅ while the turn runs: no wait flag (the turn itself is the work)", state.subStatus(tab)?.background, false);
agent.status = "done"; tab.status = "done";

// s29: the title's ⏳ and the footer's CI wait are the same wait: one ⏳ in the hint, not "⏳ waiting on CI · ⏳ CI running".
bg = { shells: 1, agents: 0, ci: true };
agent.title = "⏳✅ EagleWatch PR #2049 signed-out redirect";
eq("title ⏳ + footer CI wait: one ⏳", [state.subStatus(tab)?.glyphs, state.subStatus(tab)?.hint], ["⏳✅", "⏳ waiting on CI · ✅ results waiting"]);
bg = { shells: 1, agents: 0, review: true };
agent.title = "🔍✅ Claude-pipeline PR #299 follow-ups";
eq("title 🔍 + footer review wait: one 🔍", [state.subStatus(tab)?.glyphs, state.subStatus(tab)?.hint], ["🔍✅", "🔍 waiting on a review · ✅ results waiting"]);
bg = null;

// Owner 12-03 (screenshot "Eaglewatch master sheet redesign · 83m so far", PR #2912 in the merge queue): Herdr says
// "working" for a turn that ended with a shell still running ("✻ Worked for 20m 36s · done 10:43 AM · 1 shell still
// running"), so the reply was never read; the Now line was only the reply's heading "Where things stand". The tick reads
// such a tab's reply as a finished turn's: its merge / CI / review wait is the tab's wait. Real screen, trimmed.
{
  const shot = (status) => [
    "⏺ Both fixes are committed. Checking where #2912 is in the queue.",
    "",
    "  Read 1 file, listed 1 directory",
    "",
    "⏺ Where things stand:",
    "",
    "  - #2912 is back in the merge queue at position 2, with 16 checks passed, 6 still running and 0 failed. A",
    "    completed queue run took about 2.5 hours last time. I'll be notified when it finishes.",
    "  - Redesign: rebased onto today's main and quick check green (type check, lint, unit tests).",
    "",
    "  Once #2912 merges, I'll remove its worktree and the two helper scripts.",
    "",
    status,
    "",
    foot(" · 1 shell · ↓ to manage"),
  ].join("\n");
  const ENDED = "✻ Worked for 20m 36s · done 10:43 AM · 1 shell still running";
  const RUNNING = "✶ Onioning… (2m 24s · ↓ 13.8k tokens)";
  const tst = fakeShared();
  const screens = { t1: shot(ENDED), t2: shot(RUNNING), t3: shot(ENDED).replace(/#2912 is back in the merge queue[^\n]*/, "Waiting for CI on #2912: 6 checks still running."), t4: shot(ENDED).replace(/#2912 is back in the merge queue[^\n]*/, "#2913 hasn't merged yet. It is first in line."), t5: shot(ENDED).replace(/Once #2912 merges[^\n]*/, "Full prompt: ~/claude-notes/handoffs/eaglewatch-licence-top3-2559.md — read it first.") };
  const list = ["t1", "t2", "t3", "t4", "t5"].map((address) => ({ address, status: "working", title: "Eaglewatch master sheet redesign", app: "claude-code", tab: `tab-${address}`, space: "sp" }));
  const m = await loadMod("asks.js", {
    herdr: { ...tst, agents: () => list, panes: () => [], home: () => "/Users/you", appHome: () => "/x", readTextFile: async () => null, writeTextFile: async () => null,
      exec: async () => ({ code: 1, stdout: "", stderr: "" }), hc: async (args) => (args[0] === "read" && screens[args[1]] ? { code: 0, stdout: screens[args[1]] } : { code: 1, stdout: "" }) },
    "./config.js": { setting: () => "on" },
  });
  await m.asksTick();
  eq("working tab whose turn ended, reply in the merge queue → merge (not the heading's null)", m.nowWait("t1"), "merge");
  eq("…a turn still running (spinner) is not read as ended", m.nowWait("t2"), null);
  eq("…an ended turn waiting on CI → ci", m.nowWait("t3"), "ci");
  eq("…an ended turn whose PR hasn't merged yet → merge", m.nowWait("t4"), "merge");
  // Owner 12-03 (licence tab, "8 shells still running" under a hand-off, shown as loading): the ended turn is marked, and its
  // hand-off and background work are read as a finished turn's.
  eq("…ended turns are marked; a running one is not", ["t1", "t2", "t5"].map((t) => Boolean(tst.data["flockbook.ended"]?.[t])), [true, false, true]);
  eq("…an ended turn's hand-off is read", Boolean(tst.data["flockbook.handoff"]?.t5), true);
  eq("…its background shell is read", tst.data["flockbook.background"]?.t5?.shells, 1);
  // The licence tab's real screen (12-03): a hook's note and a "Bug report drafted" box between the finished line and the
  // input box hid the turn's end (the first turnEnded looked only at the last lines).
  const lic = ["⏺ Full prompt: ~/claude-notes/handoffs/eaglewatch-licence-top3-2559.md — read it first.", "",
    "✻ Worked for 1h 39m 24s · done 12:03 PM · 8 shells still running", "Context past 200K: plan a hand-off at the next checkpoint      [-]", "",
    "╭" + "─".repeat(40) + "╮", "│ ✻ Bug report drafted: Model reset a shared stack │", "│ │ - What happened: Claude ran a reset by hand  │", "│ 1 to review · 2 to send · 0 to dismiss │", "╰" + "─".repeat(40) + "╯", "", "",
    foot(" · 8 shells · 1 feedback draft · ↓ to manage")].join("\n");
  eq("…a note and a panel between the finished line and the box: still ended", [m.turnEnded(lic), m.turnEnded(lic.replace("✻ Worked for 1h 39m 24s · done 12:03 PM · 8 shells still running", "✶ Onioning… (2m 24s · ↓ 13.8k tokens)"))], [true, false]);
  // PR #23 re-review: a prompt sent after the turn ended starts the next turn before its spinner is drawn.
  eq("…a prompt sent after the finished line: not ended", m.turnEnded(lic.replace("Context past 200K", "❯ go on with PR 5\nContext past 200K")), false);
  eq("…the Now line stays the reply's heading", tst.data["flockbook.now"]?.t1?.now, "Where things stand");
}
process.exit(bad ? 1 : 0);
