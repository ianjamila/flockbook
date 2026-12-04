import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { roundOf, pipelineProgress, planTaskIds, ledgerPlanPath, ledgerDone, planProgress, pickRecord,
  KEY_PROGRESS, KEY_PROGRESS_SEEN, KEY_PROGRESS_WAITS, STAT_SCRIPT, waitKind, waitProgress, projectOf, stageOf, stageProgress, typicalRange, stageStep, readOverlays, parseStat, progressTick, progressStep, progressOf, progressOn, barLook, barColor, markFor, keepAddresses, colWidths, tint } from "../mods/flockbook/progress.js";
import { fake, log, reset } from "./stub/herdr.mjs";
import { KEY_CONFIG } from "../mods/flockbook/config.js";

const MIN = 60000, H = 60 * MIN;
const ruled = { final: { decision: "ACCEPT" } };
const round = (n, items = []) => ({ n, items });

test("round counted from its folder while its review runs", () => {
  assert.deepEqual(roundOf({ maxRounds: 3, rounds: [round(1)] }, [{ n: 1 }, { n: 2 }]), { k: 2, cap: 3 });
  assert.deepEqual(roundOf({ maxRounds: 3, rounds: [round(1)] }, [{ n: 1 }]), { k: 1, cap: 3 });
});

test("round 2 of 3, all ruled, none fixed", () => {
  const state = { maxRounds: 3, rounds: [round(1, [ruled]), round(2, [ruled, ruled])] };
  const e = pipelineProgress({ state, roundDirs: [{ n: 1 }, { n: 2 }], now: 0 });
  assert.equal(e.kind, "pipeline");
  assert.ok(Math.abs(e.fill - (1 + 0.8) / 3) < 1e-9);
  assert.equal(e.head, "Round 2 of 3");
});

test("past the cap holds at 95%", () => {
  const rounds = [1, 2, 3, 4, 5].map((n) => round(n, [ruled]));
  const e = pipelineProgress({ state: { maxRounds: 3, rounds }, roundDirs: rounds.map(({ n }) => ({ n })), now: 0 });
  assert.equal(e.fill, 0.95);
  assert.equal(e.head, "Round 5");
});

test("time left from finished rounds", () => {
  const t0 = 1_000_000_000_000;
  const state = { maxRounds: 3, rounds: [round(1, [ruled]), round(2, [ruled])] };
  const dirs = [{ n: 1, born: t0 }, { n: 2, born: t0 + 20 * MIN }, { n: 3, born: t0 + 40 * MIN }];
  const at45 = pipelineProgress({ state, roundDirs: dirs, now: t0 + 45 * MIN });
  assert.deepEqual([at45.leftMin, at45.spentMin], [15, 5]);
  // Catches (owner 12-03, right label option 2): a round past its usual length read "1 min left" forever; it says so far.
  const over = pipelineProgress({ state, roundDirs: dirs, now: t0 + 70 * MIN });
  assert.deepEqual([over.leftMin, over.spentMin], [null, 30]);
  const first = pipelineProgress({ state: { maxRounds: 3, rounds: [] }, roundDirs: [{ n: 1, born: t0 }], now: t0 + 8 * MIN });
  assert.deepEqual([first.leftMin, first.spentMin], [null, 8]);
});

// Catches (owner 12-03 screenshot): a round that sat overnight made the average 300+ min ("Round 4 · 309 min left"),
// and a round open since yesterday read "964 min in". A round over 3 h waited on someone: its time is left out.
test("overnight rounds stay out of the time left, and a round open over 3 h shows no time", () => {
  const t0 = 1_000_000_000_000;
  const state = { maxRounds: 3, rounds: [round(1, [ruled]), round(2, [ruled]), round(3, [ruled])] };
  const dirs = [{ n: 1, born: t0 }, { n: 2, born: t0 + 40 * MIN }, { n: 3, born: t0 + 40 * MIN + 14 * H }, { n: 4, born: t0 + 90 * MIN + 14 * H }];
  assert.equal(pipelineProgress({ state, roundDirs: dirs, now: t0 + 100 * MIN + 14 * H }).leftMin, 35);
  const stale = pipelineProgress({ state: { maxRounds: 3, rounds: [round(1, [])] }, roundDirs: [{ n: 1, born: t0 }], now: t0 + 16 * H });
  assert.deepEqual([stale.head, stale.leftMin, stale.spentMin, stale.tip], ["Round 1 of 3", null, null, "Review round 1 of 3"]);
});

test("plan task ids and done", () => {
  const plan = "# Plan\n### Task 1: A\ntext\n### Task E2\n### Task 3\n";
  const ids = planTaskIds(plan);
  assert.deepEqual(ids, ["1", "E2", "3"]);
  const ledger = "# SDD ledger — plan: docs/superpowers/plans/x.md\nTask 3 (#15b+c) done: x\nTasks 1-2 review … done\nTask E2: complete (abc)\n";
  assert.deepEqual([...ledgerDone(ledger, ids)].sort(), ["1", "3", "E2"]);
  assert.equal(ledgerDone("Task E2: dispatched\n", ids).size, 0);
  assert.equal(ledgerPlanPath("Plan: docs/superpowers/plans/y.md\nTask 1 done"), "docs/superpowers/plans/y.md");
  assert.equal(ledgerPlanPath(ledger), "docs/superpowers/plans/x.md");
  assert.equal(ledgerPlanPath("no plan here"), null);
});

test("fewer than two seen steps gives minutes worked", () => {
  const now = 100 * MIN;
  const e = planProgress({ ids: ["1", "2", "3"], done: new Set(["1"]), marks: [{ d: 1, at: 90 * MIN }], now, busySince: 80 * MIN });
  assert.equal(e.kind, "plan");
  assert.deepEqual([e.leftMin, e.spentMin], [null, 20]);
});

test("sleep gap left out of the average", () => {
  const ids = Array.from({ length: 10 }, (_, i) => String(i + 1));
  const marks = [{ d: 1, at: 0 }, { d: 2, at: 10 * MIN }, { d: 3, at: 60 * MIN }];
  const e = planProgress({ ids, done: new Set(["1", "2", "3"]), marks, now: 65 * MIN, busySince: 0 });
  // avg step 10 min: 10 * (10 - 3) - 5 elapsed = 65
  assert.equal(e.leftMin, 65);
});

test("stale record ignored, newest record wins", () => {
  const now = 100 * H;
  const review = { mtime: now - 7 * H, entry: { kind: "pipeline" } };
  assert.equal(pickRecord(review, null, now), null);
  const fresh = { mtime: now - 3 * H, entry: { kind: "pipeline" } };
  const plan = { mtime: now - 1 * H, entry: { kind: "plan" } };
  assert.equal(pickRecord(fresh, plan, now).kind, "plan");
  assert.equal(pickRecord({ mtime: now - 1 * H, entry: { kind: "pipeline" } }, { mtime: now - 3 * H, entry: { kind: "plan" } }, now).kind, "pipeline");
  assert.equal(pickRecord(review, plan, now).kind, "plan");
});

test("unreadable plan or no tasks gives the gliding block", () => {
  const e = planProgress({ ids: [], done: new Set(), marks: [], now: 10 * MIN, busySince: 0 });
  assert.equal(e.kind, "none");
  assert.equal(e.fill, null);
});

// ---- reading the records each tick (Task 2) ----
const T0 = 1_700_000_000_000;
const DIR = "/w/a";
const REV = ".review";   // the review records' folder name
const STATE_FILE = `${DIR}/${REV}/state.json`;
const ST = { maxRounds: 3, pr: 12, rounds: [{ n: 1, items: [{ final: { decision: "ACCEPT" } }] }] };
const PLAN = "## Task 1 — a\n## Task 2 — b\n## Task 3 — c\n## Task 4 — d\n## Task 5 — e\n";
const ledgerText = (plan, done) => `# SDD ledger — plan: ${plan}\n` + Array.from({ length: done }, (_, i) => `Task ${i + 1}: complete (commits x, review clean)\n`).join("");
const sec = (ms) => Math.floor(ms / 1000);
// A fake machine: `stat` is the script's output, `files` the file texts; counts every exec and every read.
function world(init = {}) {
  const w = { stat: "", files: {}, execs: [], reads: [], sets: [], store: {}, quiet: {}, ...init };
  w.deps = {
    // quiet.js per world (owner 12-04 lag: the last tick's time is kept there, not in shared state).
    quietGet: (k) => w.quiet[k],
    quietSet: (k, v) => { if (v == null) delete w.quiet[k]; else w.quiet[k] = v; },
    exec: async (c, a, o) => { w.execs.push([c, a, o]); return { code: 0, stdout: w.stat, stderr: "" }; },
    readTextFile: async (p) => { w.reads.push(p); return w.files[p] ?? null; },
    shared: (k) => w.store[k],
    setShared: (k, v) => { w.store[k] = v; w.sets.push(k); },
    now: T0,
  };
  w.tick = (busy, keep = [], now = T0) => progressTick(busy, keep, { ...w.deps, now });
  return w;
}
const statLines = ({ state, rounds = [], ledgers = [] }) => [
  state && `S\t${DIR}\t${state.mtime}\t${state.size}`,
  ...rounds.map((r) => `R\t${DIR}\t${r.n}\t${r.born}`),
  ...ledgers.map((l) => `L\t${DIR}\t${l.mtime}\t${l.size}\t${l.path}`),
].filter(Boolean).join("\n") + "\n";
const REVIEW_STAT = statLines({ state: { mtime: sec(T0 - 60000), size: 40 }, rounds: [{ n: 1, born: sec(T0 - 600000) }] });
const reviewWorld = () => world({ stat: REVIEW_STAT, files: { [STATE_FILE]: JSON.stringify(ST) } });

// Catches: BSD/GNU stat differences, or a folder spliced into the script text (a path with spaces or non-ASCII letters).
test("stat script reads a folder with spaces", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fb-prog-"));
  try {
    const dir = path.join(root, "a b", "ü");
    fs.mkdirSync(path.join(dir, REV, "round-1"), { recursive: true });
    fs.mkdirSync(path.join(dir, REV, "round-x"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".superpowers", "sdd", "p"), { recursive: true });
    fs.writeFileSync(path.join(dir, REV, "state.json"), "{}");
    fs.writeFileSync(path.join(dir, ".superpowers", "sdd", "p", "progress.md"), "# SDD ledger\n");
    fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".claude", "pipeline.yml"), "x: 1\n");
    const out = execFileSync("/bin/sh", ["-c", STAT_SCRIPT, "sh", dir], { encoding: "utf8" });
    const info = parseStat(out).get(dir);
    assert.ok(info, "folder present");
    assert.ok(info.state.mtime > 0 && info.state.size === 2);
    assert.equal(info.rounds.length, 1, "round-x is not a round");
    assert.equal(info.rounds[0].n, 1);
    assert.ok(info.rounds[0].born > 0);
    assert.equal(info.ledgers.length, 1);
    assert.equal(info.ledgers[0].path, path.join(dir, ".superpowers", "sdd", "p", "progress.md"));
    assert.equal(info.pipeline, true, "a pipeline repo's folder");
    assert.equal(parseStat(execFileSync("/bin/sh", ["-c", STAT_SCRIPT, "sh", root], { encoding: "utf8" })).get(root)?.pipeline, undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// Catches: every 15 s tick re-reading and re-parsing files that did not change (CPU never flat).
test("unchanged files are not re-read", async () => {
  const L = `${DIR}/.superpowers/sdd/p/progress.md`;
  const w = world({
    stat: statLines({ state: { mtime: sec(T0 - 60000), size: 40 }, ledgers: [{ mtime: sec(T0 - 30000), size: 90, path: L }] }),
    files: { [STATE_FILE]: JSON.stringify(ST), [L]: ledgerText("docs/superpowers/plans/x.md", 2), [`${DIR}/docs/superpowers/plans/x.md`]: PLAN },
  });
  await w.tick([{ address: "t1", dir: DIR }]);
  await w.tick([{ address: "t1", dir: DIR }], [], T0 + 15000);
  assert.equal(w.reads.length, 3, "state, ledger and plan, once each");
  assert.equal(new Set(w.reads).size, 3);
  assert.equal(w.execs.length, 2, "one sh spawn per tick");
});

// Catches: the shared map rewritten every tick, redrawing every row for nothing.
test("map written only on change", async () => {
  const w = reviewWorld();
  await w.tick([{ address: "t1", dir: DIR }]);
  await w.tick([{ address: "t1", dir: DIR }]);
  assert.equal(w.sets.filter((k) => k === KEY_PROGRESS).length, 1);
  assert.equal(w.store[KEY_PROGRESS].t1.kind, "pipeline");
});

// Catches: a tab on another machine being looked up in this Mac's folders, or showing no bar at all.
test("a remote tab gets the gliding block", async () => {
  const w = world();
  await w.tick([{ address: "pc-wsl/t3", dir: null }]);
  assert.equal(w.execs.length, 0);
  const e = w.store[KEY_PROGRESS]["pc-wsl/t3"];
  assert.equal(e.kind, "none");
  assert.equal(e.fill, null);
  assert.equal(e.head, "Working");
});

// Catches: seen step times surviving a switch to another plan (a false average), or wiped by a harmless ledger rewrite.
test("seen steps reset when the ledger changes plan", async () => {
  const L1 = `${DIR}/.superpowers/sdd/p1/progress.md`, L2 = `${DIR}/.superpowers/sdd/p2/progress.md`;
  const w = world({ files: { [L1]: ledgerText("docs/superpowers/plans/x.md", 3), [`${DIR}/docs/superpowers/plans/x.md`]: PLAN } });
  const at = (ms, file, mtimeMs, size) => { w.stat = statLines({ ledgers: [{ mtime: sec(mtimeMs), size, path: file }] }); return w.tick([{ address: "t1", dir: DIR }], [], ms); };
  await at(T0, L1, T0 - 1000, 100);
  assert.deepEqual(w.store[KEY_PROGRESS_SEEN].t1.marks, [{ d: 3, at: T0 }]);
  w.files[L1] = ledgerText("docs/superpowers/plans/x.md", 4);
  await at(T0 + 600000, L1, T0 + 590000, 130);
  assert.deepEqual(w.store[KEY_PROGRESS_SEEN].t1.marks, [{ d: 3, at: T0 }, { d: 4, at: T0 + 600000 }]);
  // the same ledger rewritten, still 4 done: marks stay
  await at(T0 + 700000, L1, T0 + 690000, 131);
  assert.equal(w.store[KEY_PROGRESS_SEEN].t1.marks.length, 2);
  // another plan's ledger in the same worktree: marks start again
  w.files[L2] = ledgerText("docs/superpowers/plans/x.md", 1);
  await at(T0 + 800000, L2, T0 + 790000, 50);
  assert.deepEqual(w.store[KEY_PROGRESS_SEEN].t1, { ledger: L2, since: T0, marks: [{ d: 1, at: T0 + 800000 }], working: true, wait: null });
});

// Catches: the amber (needs-you) bar dropping to 0 or vanishing while blocked; a finished tab's bar lingering.
test("needs-you keeps the last fill", async () => {
  const w = reviewWorld();
  await w.tick([{ address: "t1", dir: DIR }]);
  const before = w.store[KEY_PROGRESS].t1;
  assert.ok(before.fill > 0);
  await w.tick([], ["t1"], T0 + 15000);
  assert.deepEqual(w.store[KEY_PROGRESS].t1, before);
  assert.equal(w.execs.length, 1, "nothing to read for a blocked tab");
  await w.tick([], [], T0 + 30000);
  assert.equal(w.store[KEY_PROGRESS].t1, undefined);
  assert.equal(w.store[KEY_PROGRESS_SEEN].t1, undefined);
});

// Catches (#19 review): a standing ask (the tab is finished or idle, so not blocked) dropping its entry at the next tick,
// so the amber bar fell to 0.
test("keepAddresses: blocked tabs and tabs with a standing ask both keep their entry", async () => {
  assert.deepEqual(keepAddresses(["t1"], { t2: { kind: "merge" }, t1: { kind: "question" } }).sort(), ["t1", "t2"]);
  assert.deepEqual(keepAddresses(["t1"], undefined), ["t1"]);
  const w = reviewWorld();
  await w.tick([{ address: "t1", dir: DIR }]);
  const before = w.store[KEY_PROGRESS].t1;
  await w.tick([], keepAddresses([], { t1: { kind: "merge" } }), T0 + 15000);
  assert.deepEqual(w.store[KEY_PROGRESS].t1, before);
});

// Catches: with both switches off, a sh spawn or a stale map still reaching the rows.
test("both switches off: no reads", async () => {
  reset();
  fake.shared[KEY_CONFIG] = { file: { progress_bars: "off", notch_progress: "off" } };
  fake.shared[KEY_PROGRESS] = { t1: { kind: "none", fill: null } };
  assert.deepEqual(progressOn(), { list: false, notch: false });
  await progressStep([{ address: "t1", dir: DIR }], []);
  assert.equal(log.exec.length, 0);
  assert.equal(log.reads.length, 0);
  assert.deepEqual(fake.shared[KEY_PROGRESS], {});
  await progressStep([{ address: "t1", dir: DIR }], []);
  assert.equal(log.shared.filter(([k]) => k === KEY_PROGRESS).length, 1, "cleared once");
  assert.equal(progressOf("t1"), null);
  reset();
});

// ---- Tab-list rows (Task 3) ----
const pipe = { kind: "pipeline", fill: 0.6, head: "Round 2 of 3", leftMin: 9, spentMin: 11, tip: "x" };

test("switch off returns today's row", () => {
  for (const status of ["working", "blocked", "done", "idle"]) assert.equal(barLook({ on: false, status, entry: pipe, need: "question", step: "Running the tests" }), null);
});

test("working row with a bar hides the spinner", () => {
  const look = barLook({ on: true, status: "working", entry: pipe, need: null, step: "Running the tests" });
  assert.equal(markFor("working", look), "blank");
  assert.equal(markFor("working", null), "status");
  assert.equal(markFor("blocked", barLook({ on: true, status: "blocked", entry: pipe, need: "question", step: null })), "status");
});

test("working with no tick yet keeps today's row", () => {
  assert.equal(barLook({ on: true, status: "working", entry: null, need: null, step: null }), null);
});

test("needs-you is amber with the last fill", () => {
  const look = barLook({ on: true, status: "blocked", entry: pipe, need: "question", step: "Running the tests" });
  assert.deepEqual([look.tone, look.fill, look.right, look.info], ["blocked", 0.6, "needs you", "Waiting for your answer"]);
  // needReason cannot tell a permission prompt from a question: only an answer-shaped need says "answer".
  assert.equal(barLook({ on: true, status: "blocked", entry: pipe, need: "reply", step: null }).info, "Waiting for your answer");
  assert.equal(barLook({ on: true, status: "blocked", entry: pipe, need: null, step: null }).info, "Waiting for you");
  assert.equal(barLook({ on: true, status: "blocked", entry: pipe, need: "merge", step: null }).info, "Waiting for you");
});

test("needs-you with no fill yet is held at 0, not gliding", () => {
  for (const entry of [null, { kind: "none", fill: null, head: "Working", leftMin: null, spentMin: null, tip: "Working" }]) {
    const look = barLook({ on: true, status: "blocked", entry, need: "question", step: null });
    assert.equal(look.fill, 0);
    assert.equal(look.tone, "blocked");
  }
});

test("finished is a full green bar", () => {
  for (const entry of [null, pipe]) {
    const look = barLook({ on: true, status: "done", entry, need: null, step: null });
    assert.deepEqual([look.tone, look.fill, look.right, look.info], ["done", 1, "done", "Finished"]);
  }
});

test("no record shows minutes so far and the step", () => {
  const entry = { kind: "none", fill: null, head: "Working", leftMin: null, spentMin: 12, tip: "Working · 12 min in" };
  const look = barLook({ on: true, status: "working", entry, need: null, step: "Running the tests" });
  assert.deepEqual([look.tone, look.fill, look.right, look.info], ["working", null, "12m so far", "Working · Running the tests"]);
});

// Owner 12-03 picked right label option 2: "62% · 4m left"; no known end: "15m so far"; the info line has no time.
// Owner 12-03 ("theres really no percentage for this?"): a filled bar with no known end hid its percentage.
test("right label: percent and time left, else percent and minutes so far, else percent", () => {
  const look = (e) => barLook({ on: true, status: "working", entry: { kind: "x", head: "H", tip: null, ...e }, need: null, step: null }).right;
  assert.equal(look({ fill: 0.62, leftMin: 4, spentMin: 6 }), "62% · 4m left");
  assert.equal(look({ fill: 0.13, leftMin: null, spentMin: 40 }), "13% · 40m so far");
  assert.equal(look({ fill: null, leftMin: null, spentMin: 40 }), "40m so far");
  assert.equal(look(waitProgress({ kind: "ci", since: 0, seen: [8 * MIN, 10 * MIN, 12 * MIN], now: 50 * MIN })), "95% · 50m so far");
  assert.equal(look({ fill: 0.62, leftMin: null, spentMin: null }), "62%");
  assert.equal(look({ fill: null, leftMin: null, spentMin: null }), "");
});

// PR #23 review: a tab busy for a day read "1440m so far", wider than its column (it spilt over the row's × slot).
test("1,000 minutes or more read in hours, so the time fits its column", () => {
  const look = (e) => barLook({ on: true, status: "working", entry: { kind: "x", head: "H", tip: null, ...e }, need: null, step: null });
  assert.deepEqual([look({ fill: null, leftMin: null, spentMin: 1440 }).right, look({ fill: null, leftMin: null, spentMin: 1440 }).cols.time], ["24h so far", "24h so far"]);
  assert.equal(look({ fill: 0.5, leftMin: 1200, spentMin: 1200 }).right, "50% · 20h left");
  assert.equal(look({ fill: null, leftMin: null, spentMin: 999 }).right, "999m so far");
});

// PR #23 review: fixed 36 + 14 + 78 px columns left a working tab's name ~27 px in a list at its default 250 px. The
// columns are as wide as the longest label shown (still the same on every row, so they line up), at most today's.
test("label columns fit the longest percentage and time shown", () => {
  const w = colWidths([{ pct: "62%", time: "4m left" }, { pct: "7%", time: "40m so far" }, null]);
  assert.ok(w.pct === 32 && w.dot === 12, JSON.stringify(w));
  assert.ok(w.time >= 60 && w.time <= 66, `"40m so far" needs ~56 px: ${w.time}`);
  assert.ok(colWidths([{ pct: "62%", time: "4m left" }]).time < 56);
  assert.deepEqual(colWidths([{ pct: null, time: "40m so far" }]).pct, 0);
  assert.equal(colWidths([{ pct: null, time: "999m so far" }]).time <= 78, true);
  assert.deepEqual(colWidths([]), { pct: 0, dot: 0, time: 0 });
});

// Owner 12-03: the Flockbook dark theme's working/blocked/done are greys, so theme-coloured bars came out grey.
test("bar colours are Claude orange / amber / green in any theme", () => {
  assert.deepEqual(["working", "blocked", "done"].map((t) => barColor(t, true)), ["#d97757", "#ff9f0a", "#30d158"]);
  assert.deepEqual(["working", "blocked", "done"].map((t) => barColor(t, false)), ["#c15f3c", "#ff9500", "#34c759"]);
});

// Owner 12-03 (compact rows, A): the row's second line (background work) leads the info line instead.
test("the background-work line leads the info line", () => {
  const sub = "🟣 Fable review";
  assert.equal(barLook({ on: true, status: "working", entry: pipe, need: null, step: null, sub }).info, "🟣 Fable review · Round 2 of 3");
  assert.equal(barLook({ on: true, status: "blocked", entry: pipe, need: "question", step: null, sub }).info, "🟣 Fable review · Waiting for your answer");
  assert.equal(barLook({ on: true, status: "done", entry: pipe, need: null, step: null, sub }).info, "🟣 Fable review · Finished");
  assert.equal(barLook({ on: true, status: "working", entry: { kind: "none", fill: null, head: "Working", leftMin: null, spentMin: 12 }, need: null, step: null, sub }).info, "🟣 Fable review · Working");
});

test("working with a fill shows percent and time left on the right, head and a shortened step below", () => {
  const look = barLook({ on: true, status: "working", entry: pipe, need: null, step: "x".repeat(90) });
  assert.equal(look.right, "60% · 9m left");
  assert.ok(look.info.startsWith("Round 2 of 3 · xxx"));
  assert.ok(look.info.length < 80 && look.info.endsWith("…"));
  assert.equal(barLook({ on: true, status: "working", entry: pipe, need: null, step: null }).info, "Round 2 of 3");
});

// ---- Real bars: CI wait, merge queue, stage before review (owner 12-03) ----
const ci = { glyph: "⏳", group: "ci", word: "waiting on CI", wait: true };
const merging = { glyph: "🔀", group: "merging", word: "merging", wait: true };
const building = { glyph: "🛠", group: "agents", word: "building" };
const tests = { glyph: "🧪", group: "agents", word: "tests" };
const fable = { glyph: "🟣", group: "review", word: "Fable review" };

// Catches: a bar for a wait the row does not lead with (a review wait first), or for a ⏳ that is no live wait.
test("waitKind: the row's leading live wait, CI or merge only", () => {
  assert.equal(waitKind([ci]), "ci");
  assert.equal(waitKind([merging, ci]), "merging");
  assert.equal(waitKind([{ glyph: "🔍", group: "reviewwait", wait: true }, ci]), null);
  assert.equal(waitKind([{ ...ci, wait: undefined }]), null);
  assert.equal(waitKind([]), null);
  assert.equal(projectOf("/u/eaglewatch/.worktrees/foundation", "t1"), "/u/eaglewatch");
  assert.equal(projectOf("/u/cp/.claude/worktrees/x/sub", "t1"), "/u/cp");
  assert.equal(projectOf(null, "pc-wsl/t3"), "pc-wsl");
});

// Catches: a made-up time before Flockbook has seen any wait, and "1m left" forever past the typical time.
test("wait bar: learns, then fills against the typical wait, then says so far", () => {
  const seen = [8 * MIN, 10 * MIN, 12 * MIN];
  const learning = waitProgress({ kind: "ci", since: 0, seen: [9 * MIN], now: 5 * MIN });
  assert.deepEqual([learning.fill, learning.head, learning.spentMin, learning.note], [null, "CI", 5, "Learning the typical CI wait (1 of 3 seen)"]);
  const mid = waitProgress({ kind: "ci", since: 0, seen, now: 6 * MIN });
  assert.ok(Math.abs(mid.fill - 0.6) < 1e-9);
  assert.deepEqual([mid.leftMin, mid.note], [4, "Typical CI wait: 10 min"]);
  assert.equal(barLook({ on: true, status: "working", entry: mid, need: null, step: "Waiting for CI", sub: "⏳ waiting on CI" }).info, "⏳ waiting on CI · CI · Typical CI wait: 10 min");
  assert.equal(barLook({ on: true, status: "working", entry: mid, need: null, step: null }).right, "60% · 4m left");
  const over = waitProgress({ kind: "merging", since: 0, seen, now: 14 * MIN });
  assert.deepEqual([over.fill, over.head, over.leftMin, over.spentMin, over.note], [0.95, "Merge queue", null, 14, "Longer than the typical 10 min"]);
});

// A world whose tabs carry overlay lists: `ov` = { [address]: [overlay…] }.
const PROJ = "/w/p", WT = `${PROJ}/.worktrees/x`;
function waitWorld(init = {}) {
  const w = world(init);
  w.ov = {};
  w.deps.overlaysOf = (b) => w.ov[b.address] ?? [];
  return w;
}
const usualOf = (w, kind = "ci", project = PROJ) => w.store[KEY_PROGRESS_WAITS]?.usual?.[`${kind}\t${project}`] ?? [];

// Catches: CI times never learnt, or learnt from waits whose start or end Flockbook did not see.
test("a CI wait seen from start to end is timed per project; unseen starts, gaps, closed tabs and blips are not", async () => {
  const w = waitWorld();
  const tab = (working = false) => [{ address: "t1", dir: WT, working }];
  // Ticks every 15 s from `from` up to `to` (the app's own pace).
  const walk = async (from, to, items = tab()) => { for (let at = from; at <= to; at += 15000) await w.tick(items, [], at); };
  await w.tick(tab(), [], T0);                           // no wait yet
  w.ov.t1 = [ci];
  await walk(T0 + 15000, T0 + 9 * MIN);                  // starts at +15 s
  w.ov.t1 = [];
  await w.tick(tab(true), [], T0 + 15000 + 9 * MIN);     // ends after 9 min: back to work
  assert.deepEqual(usualOf(w), [9 * MIN]);
  // A blip under 1 min is no CI wait.
  w.ov.t1 = [ci]; await walk(T0 + 10 * MIN, T0 + 10 * MIN + 15000);
  w.ov.t1 = []; await w.tick(tab(), [], T0 + 10 * MIN + 30000);
  // A gap (the Mac asleep) during the wait: not timed.
  w.ov.t1 = [ci]; await walk(T0 + 11 * MIN, T0 + 12 * MIN);
  await walk(T0 + 40 * MIN, T0 + 45 * MIN);
  w.ov.t1 = []; await w.tick(tab(), [], T0 + 45 * MIN + 15000);
  // The tab closed during the wait: not timed.
  w.ov.t1 = [ci]; await walk(T0 + 46 * MIN, T0 + 50 * MIN);
  await w.tick([], [], T0 + 50 * MIN + 15000);
  w.ov.t1 = []; await w.tick(tab(), [], T0 + 50 * MIN + 30000);
  assert.deepEqual(usualOf(w), [9 * MIN]);
  // A wait already running at the first look: shown, not timed.
  const v = waitWorld();
  v.ov.t2 = [merging];
  await v.tick([{ address: "t2", dir: null, working: false }], [], T0);
  assert.equal(v.store[KEY_PROGRESS]["t2"].head, "Merge queue");
  v.ov.t2 = [];
  await v.tick([{ address: "t2", dir: null, working: false }], [], T0 + 5 * MIN);
  assert.deepEqual(usualOf(v, "merging", "pc-wsl"), []);
  assert.equal(v.store[KEY_PROGRESS]["t2"], undefined, "a finished tab with no wait has no entry");
});

// Catches: the 15 s tick storing the waits record (~225 KB of shared state redraws every view, owner 12-04) for its time alone
// (writes every tick), or never storing the time (a restart then finds none, or one too old).
test("waits record: a tick that learnt nothing stores nothing until PERSIST_MS, a learnt wait at once", async () => {
  const w = waitWorld();
  const tab = (working = false) => [{ address: "t1", dir: WT, working }];
  const stores = () => w.sets.filter((k) => k === KEY_PROGRESS_WAITS).length;
  await w.tick(tab(), [], T0);
  assert.equal(stores(), 1, "the first tick stores it");
  for (const at of [15000, 30000, 45000]) await w.tick(tab(), [], T0 + at);
  assert.equal(stores(), 1, "three ticks with nothing learnt: no store");
  assert.equal(w.quiet["flockbook.progress.waits.at"], T0 + 45000, "the fresh time is kept in quiet.js");
  await w.tick(tab(), [], T0 + 60000);
  assert.deepEqual([stores(), w.store[KEY_PROGRESS_WAITS].at], [2, T0 + 60000], "a minute on the time is stored");
  w.ov.t1 = [ci];
  await w.tick(tab(), [], T0 + 75000);
  for (let at = 90000; at <= 2 * MIN + 90000; at += 15000) await w.tick(tab(), [], T0 + at);
  w.ov.t1 = [];
  const before = stores();
  await w.tick(tab(true), [], T0 + 2 * MIN + 105000);
  assert.deepEqual([stores() - before, usualOf(w).length], [1, 1], "a timed wait is stored in the tick that learnt it");
});

// Catches: the gap rule (GAP_MS, 2 min) tripping on a stored time that is up to 60 s old: after a restart (quiet.js empty) a wait
// that goes on is still timed, and one that was cut for longer than GAP_MS is not.
test("waits record: after a restart the stored time (up to a minute old) does not read as a gap; a real gap still does", async () => {
  const tab = (working = false) => [{ address: "t1", dir: WT, working }];
  const run = async (w, from, to, items) => { for (let at = from; at <= to; at += 15000) await w.tick(items, [], T0 + at); };
  const w = waitWorld();
  await w.tick(tab(), [], T0);
  w.ov.t1 = [ci];
  await run(w, 15000, 45000, tab());   // stored time: T0 (45 s old at the restart)
  w.quiet = {};   // restart: only shared state is left (the seen record keeps the wait's start)
  await run(w, 60000, 9 * MIN, tab());
  w.ov.t1 = [];
  await w.tick(tab(true), [], T0 + 9 * MIN + 15000);
  assert.deepEqual(usualOf(w), [9 * MIN], "timed from its start to its end");
  const g = waitWorld();
  await g.tick(tab(), [], T0);
  g.ov.t1 = [ci];
  await run(g, 15000, 45000, tab());
  g.quiet = {};
  await run(g, 3 * MIN, 9 * MIN, tab());   // nothing ticked for over GAP_MS
  g.ov.t1 = [];
  await g.tick(tab(true), [], T0 + 9 * MIN + 15000);
  assert.deepEqual(usualOf(g), [], "a wait with a gap in it is not timed");
});

// Catches: the review round's bar hiding what the tab does now; a finished turn's CI watch showing no bar; idle tabs' folders
// read every tick.
test("a live wait wins over the review record; a finished tab's CI wait gets a bar; idle tabs read no files", async () => {
  const w = reviewWorld();
  w.ov = { t1: [ci] };
  w.deps.overlaysOf = (b) => w.ov[b.address] ?? [];
  await w.tick([{ address: "t1", dir: DIR }]);
  assert.deepEqual([w.store[KEY_PROGRESS].t1.kind, w.store[KEY_PROGRESS].t1.head], ["wait", "CI"]);
  const v = waitWorld();
  v.ov.t2 = [ci];
  await v.tick([{ address: "t2", dir: WT, working: false }, { address: "t3", dir: "/w/q", working: false }], [], T0);
  assert.equal(v.store[KEY_PROGRESS].t2.head, "CI");
  assert.equal(v.store[KEY_PROGRESS].t3, undefined);
  assert.equal(v.execs.length, 0, "no stat for tabs that are not working");
});

// Catches: a finished turn whose own shell still runs (not a CI / merge watch: a test re-run, a measurement) left with no
// entry, so Herdr's "working" row fell back to the bare spinner with no bar (owner 12-03, #2957 and #2338 tabs); a
// leftover shell (behind a hand-off or an ask: state.js `live` false) or an idle tab getting a bar.
test("a finished turn with a live background shell glides; leftovers and idle tabs get no bar", async () => {
  const w = waitWorld();
  const shell = (live) => ({ glyph: "⚙", group: "background", word: "1 shell running", live });
  await w.tick([{ address: "t1", dir: DIR, working: true }], [], T0);
  w.ov.t1 = [shell(true)]; w.ov.t2 = [shell(false)];
  await w.tick([{ address: "t1", dir: DIR, working: false }, { address: "t2", dir: DIR, working: false }, { address: "t3", dir: DIR, working: false }], [], T0 + 7 * MIN);
  const e = w.store[KEY_PROGRESS].t1;
  assert.deepEqual([e.kind, e.fill, e.spentMin], ["none", null, 7], "gliding, minutes since the turn began");
  assert.equal(barLook({ on: true, status: "working", entry: e, need: null, step: null, sub: "⚙ 1 shell running" }).right, "7m so far");
  assert.equal(w.store[KEY_PROGRESS].t2, undefined, "a leftover shell is no work");
  assert.equal(w.store[KEY_PROGRESS].t3, undefined, "an idle tab has no bar");
});

// Catches: an idle tab's minutes counted into "so far" when it starts working again.
test("minutes so far start when the tab starts working", async () => {
  const w = waitWorld();
  await w.tick([{ address: "t1", dir: null, working: false }], [], T0);
  await w.tick([{ address: "t1", dir: null, working: true }], [], T0 + 2 * H);
  await w.tick([{ address: "t1", dir: null, working: true }], [], T0 + 2 * H + 3 * MIN);
  assert.equal(w.store[KEY_PROGRESS].t1.spentMin, 3);
});

// Catches: a stage bar in a repo with no pipeline, a stage that hides the review record, a bar that runs backwards.
test("stage bar: pipeline repos only, before any record, never backwards", () => {
  assert.equal(stageOf([building]), 1);
  assert.equal(stageOf([building, tests]), 2);
  assert.equal(stageOf([fable]), 4);
  assert.equal(stageOf([{ glyph: "📐", group: "agents", word: "planning" }]), null);
  const e = stageProgress({ run: { m: 1, span: null }, list: [building], since: 0, now: 18 * MIN });
  assert.deepEqual([e.fill, e.head, e.word, e.leftMin, e.spentMin], [0.125, "Stage 1 of 4", "building", null, 18]);
  assert.equal(barLook({ on: true, status: "working", entry: e, need: null, step: null }).right, "13% · 18m so far");
});
// Catches (Rev 3): a fix build after tests read "Stage 1 of 4" over the stage-2 fill; it now holds the milestone.
test("stage bar in the tick", async () => {
  const P = `P\t${DIR}\t${sec(T0)}\t5\n`;
  const w = waitWorld({ stat: P });
  w.ov.t1 = [tests];
  await w.tick([{ address: "t1", dir: DIR }], [], T0);
  assert.equal(barLook({ on: true, status: "working", entry: w.store[KEY_PROGRESS].t1, need: null, step: null }).info, "Stage 2 of 4 · tests");
  w.ov.t1 = [building];
  await w.tick([{ address: "t1", dir: DIR }], [], T0 + 15000);
  assert.deepEqual([w.store[KEY_PROGRESS].t1.head, w.store[KEY_PROGRESS].t1.word, w.store[KEY_PROGRESS].t1.fill], ["Stage 2 of 4", null, 0.375]);
  const v = waitWorld({ stat: "" });
  v.ov.t1 = [tests];
  await v.tick([{ address: "t1", dir: DIR }], [], T0);
  assert.equal(v.store[KEY_PROGRESS].t1.kind, "none", "no pipeline repo: gliding");
  const r = reviewWorld();
  r.stat += P;
  r.deps.overlaysOf = () => [tests];
  await r.tick([{ address: "t1", dir: DIR }]);
  assert.equal(r.store[KEY_PROGRESS].t1.kind, "pipeline", "the review record wins");
});

// ---- Stage estimates (owner 12-03 pick, plan stage-estimates Rev 3): percentage + learned first-build time ----
// Catches: a countdown from builds that disagree ([10, 10, 30] is a spread, not "about 15 min").
test("typicalRange: nearest-rank spread, steady only when three agree within 2×", () => {
  assert.deepEqual(typicalRange([10, 10, 30]), { n: 3, median: 10, lo: 10, hi: 30, steady: false });
  assert.deepEqual(typicalRange([30, 20, 25]), { n: 3, median: 25, lo: 20, hi: 30, steady: true });
  assert.equal(typicalRange([3, 3, 4, 4, 5, 5, 5, 6, 30, 40].map((m) => m * MIN)).steady, true);
});

// Threads one tab's ticks through stageStep as the tick does: each { at, list, working?, recordOrWait?, pipeline?, dir? }.
// gapOk = the tab's last tick ≤ 2 min before. Returns each tick's { stage, sample, entry }.
function runStage(steps, seen = []) {
  let prev = null, lastBuild = false, lastAt = null;
  return steps.map((t) => {
    const st = stageStep({ prev, list: t.list, dir: "dir" in t ? t.dir : "/w/p", now: t.at, gapOk: lastAt != null && t.at - lastAt <= 2 * MIN,
      lastBuild, working: t.working ?? true, recordOrWait: t.recordOrWait ?? false, pipeline: "pipeline" in t ? t.pipeline : true, seen });
    prev = st.stage; lastBuild = t.list.some((o) => o.word === "building"); lastAt = t.at;
    return { ...st, entry: st.stage ? stageProgress({ run: st.stage, list: t.list, since: steps[0].at, now: t.at }) : null };
  });
}
const every = (from, to, list) => Array.from({ length: Math.floor((to - from) / 15000) + 1 }, (_, i) => ({ at: from + i * 15000, list }));
const samples = (r) => r.map((x) => x.sample).filter((x) => x != null);
const last = (r) => r[r.length - 1];

// Catches: build times learnt from a span whose start Flockbook never saw (first look mid-build, a turn resumed with 🛠 up).
test("stage run: a clean first build is one sample; first sight mid-build and a resumed turn are not timed", () => {
  assert.deepEqual(samples(runStage([{ at: 0, list: [] }, ...every(15000, 10 * MIN, [building]), { at: 10 * MIN + 15000, list: [tests] }])), [10 * MIN]);
  const mid = runStage([...every(0, 10 * MIN, [building]), { at: 10 * MIN + 15000, list: [tests] }]);
  assert.deepEqual(samples(mid), []);
  assert.deepEqual([mid[5].entry.leftMin, mid[5].entry.note], [null, "learning build time (0 of 3)"]);
  const resumed = runStage([{ at: 0, list: [building], working: false }, ...every(15000, 5 * MIN, [building]), { at: 5 * MIN + 15000, list: [tests] }], [20 * MIN, 20 * MIN, 20 * MIN]);
  assert.deepEqual([samples(resumed), resumed[3].entry.leftMin, resumed[3].entry.note], [[], null, "builds 20–20m"]);
});

// Catches: a countdown / sample from a build overlapping tests, across a sleep, or from a fix build after tests (Rev 3:
// only the run's first build is timed; the mixed set is steady, so a fix build counted down would show a wrong time).
test("stage run: overlap, a gap and a fix build are neither timed nor counted down", () => {
  const overlap = runStage([{ at: 0, list: [] }, ...every(15000, 3 * MIN, [building]), { at: 3 * MIN + 15000, list: [building, tests] }, ...every(3.5 * MIN, 6 * MIN, [building]), { at: 6 * MIN + 15000, list: [tests] }]);
  assert.deepEqual(samples(overlap), []);
  const gap = runStage([{ at: 0, list: [] }, ...every(15000, 3 * MIN, [building]), ...every(20 * MIN, 25 * MIN, [building]), { at: 25 * MIN + 15000, list: [tests] }], [20 * MIN, 20 * MIN, 20 * MIN]);
  assert.deepEqual([samples(gap), gap[gap.length - 2].entry.leftMin], [[], null]);
  const mixed = [3, 3, 4, 4, 5, 5, 5, 6, 30, 40].map((m) => m * MIN);
  const fix = runStage([{ at: 0, list: [] }, ...every(15000, 4 * MIN, [building]), ...every(4 * MIN + 15000, 6 * MIN, [tests]), ...every(6 * MIN + 15000, 9 * MIN, [building]), { at: 9 * MIN + 15000, list: [tests] }], mixed);
  assert.deepEqual(samples(fix), [4 * MIN], "the first build only");
  assert.deepEqual([fix[16].entry.leftMin, fix[16].entry.note, fix[16].entry.fill], [1, "usual build 5m", 0.1875], "the first build counts down");
  const fixing = fix.slice(26, -1).map((x) => [x.entry.head, x.entry.word, x.entry.leftMin, x.entry.note]);
  assert.ok(fixing.length > 5 && fixing.every((v) => JSON.stringify(v) === JSON.stringify(["Stage 2 of 4", null, null, null])), JSON.stringify(fixing[0]));
});

// Catches: a countdown that ignores how much builds vary, "1m left" past the usual time, or no word on why there is no time.
test("stage run: steady builds count down, then say longer; a spread shows the range; few say learning", () => {
  const steady = runStage([{ at: 0, list: [] }, ...every(15000, 30 * MIN + 15000, [building])], [20 * MIN, 25 * MIN, 30 * MIN]);
  const at10 = steady[41].entry;   // 10 min into the build
  assert.deepEqual([at10.fill, at10.leftMin, at10.note, at10.head, at10.word], [0.1, 15, "usual build 25m", "Stage 1 of 4", "building"]);
  assert.equal(barLook({ on: true, status: "working", entry: at10, need: null, step: null }).right, "10% · 15m left");
  const over = last(steady).entry;
  assert.deepEqual([over.fill, over.leftMin, over.note], [0.2375, null, "longer than the usual 25m"]);
  assert.equal(barLook({ on: true, status: "working", entry: over, need: null, step: null }).right, "24% · 30m so far");
  const spread = last(runStage([{ at: 0, list: [] }, ...every(15000, 5 * MIN, [building])], [10 * MIN, 10 * MIN, 30 * MIN])).entry;
  assert.deepEqual([spread.fill, spread.leftMin, spread.note], [0.125, null, "builds 10–30m"]);
  assert.equal(last(runStage([{ at: 0, list: [] }, { at: 15000, list: [building] }], [12 * MIN])).entry.note, "learning build time (1 of 3)");
});

// Catches: the stage bar vanishing between agents, "Stage 4" held after the review dot went, a plan review starting a
// run, and a run that outlives its turn, its record or its folder.
test("stage run: milestone held between agents; stage 4 only while a review dot shows; when a run starts and ends", () => {
  const r = runStage([{ at: 0, list: [tests] }, { at: 15000, list: [] }, { at: 30000, list: [fable] }, { at: 45000, list: [] }, { at: 31 * MIN, list: [] }]);
  assert.deepEqual(r.slice(1, 4).map((x) => [x.entry.head, x.entry.word, x.entry.note]), [["Stage 2 of 4", null, null], ["Stage 4 of 4", "review", null], ["Stage 2 of 4", null, null]]);
  assert.equal(last(r).stage, null, "30 min with no stage symbol ends the run");
  assert.equal(runStage([{ at: 0, list: [fable] }])[0].stage, null, "a review dot alone starts no run");
  assert.equal(runStage([{ at: 0, list: [building] }, { at: 15000, list: [building], recordOrWait: true }])[1].stage, null, "a record or wait ends it");
  assert.equal(runStage([{ at: 0, list: [building] }, { at: 15000, list: [building], working: false }])[1].stage, null, "the turn's end ends it");
  const hold = runStage([{ at: 0, list: [tests] }, { at: 15000, list: [tests], dir: null, pipeline: null }, { at: 30000, list: [tests], pipeline: null }, { at: 45000, list: [tests], dir: "/w/q" }]);
  assert.deepEqual(hold.map((x) => x.stage?.start ?? null), [0, 0, 0, null], "a missed read holds the run; another folder ends it");
  assert.equal(runStage([{ at: 0, list: [tests] }, { at: 15000, list: [tests], pipeline: false }])[1].stage, null, "no pipeline repo ends it");
});

// Catches: "🛠 building · Stage 1 of 4 · building" (the head repeating the row's background line); the notch has no such line.
test("stage head: its word only where the row does not already say it", () => {
  const e = stageProgress({ run: { m: 1, span: null }, list: [building], since: 0, now: 5 * MIN });
  assert.equal(barLook({ on: true, status: "working", entry: e, need: null, step: "Editing", sub: "🛠 building" }).info, "🛠 building · Stage 1 of 4 · Editing");
  assert.equal(barLook({ on: true, status: "working", entry: e, need: null, step: "Editing" }).info, "Stage 1 of 4 · building · Editing");
});

// The tick: per tab, per project, through blocks and turns. `P` lines mark both worktrees as pipeline repos.
const WT2 = `${PROJ}/.worktrees/y`;
const stageWorld = (usual = {}) => {
  const w = waitWorld({ stat: `P\t${WT}\t${sec(T0)}\t5\nP\t${WT2}\t${sec(T0)}\t5\n` });
  w.store[KEY_PROGRESS_WAITS] = { at: null, usual };
  w.walk = async (from, to, busy, keep = []) => { for (let at = from; at <= to; at += 15000) await w.tick(busy, keep, at); };
  return w;
};
const builds = (w) => usualOf(w, "build");
const T1 = { address: "t1", dir: WT, working: true }, T2 = { address: "t2", dir: WT2, working: true };

// Catches: two worktrees of one project sharing one tab's span or fill; a span timed twice.
test("first builds in the tick: two worktrees of one project count down on their own and add one sample each", async () => {
  const w = stageWorld({ [`build\t${PROJ}`]: [20 * MIN, 20 * MIN, 20 * MIN] });
  await w.tick([T1, T2], [], T0);
  w.ov.t1 = [building];
  await w.walk(T0 + 15000, T0 + 2 * MIN - 15000, [T1, T2]);
  w.ov.t2 = [building];
  await w.walk(T0 + 2 * MIN, T0 + 5 * MIN, [T1, T2]);
  const p = w.store[KEY_PROGRESS];
  assert.deepEqual([p.t1.leftMin, p.t2.leftMin, p.t1.note, p.t2.note], [15, 17, "usual build 20m", "usual build 20m"]);
  assert.ok(p.t1.fill > p.t2.fill);
  w.ov.t1 = [tests];
  await w.walk(T0 + 5 * MIN + 15000, T0 + 5.5 * MIN, [T1, T2]);
  w.ov.t2 = [tests];
  await w.walk(T0 + 5.5 * MIN + 15000, T0 + 6 * MIN, [T1, T2]);
  assert.deepEqual(builds(w), [20 * MIN, 20 * MIN, 20 * MIN, 5 * MIN, 3.75 * MIN]);
});

// Catches (Rev 3 item 2): a block mid-build losing the run or its fill, or the blocked minutes counted into the build.
test("first builds in the tick: a block keeps the run and its fill but voids the open build", async () => {
  const w = stageWorld({ [`build\t${PROJ}`]: [20 * MIN, 20 * MIN, 20 * MIN] });
  await w.tick([T1], [], T0);
  w.ov.t1 = [building];
  await w.walk(T0 + 15000, T0 + 4 * MIN, [T1]);
  const before = w.store[KEY_PROGRESS].t1;
  assert.equal(before.leftMin, 16);
  await w.walk(T0 + 4 * MIN + 15000, T0 + 24 * MIN, [], ["t1"]);
  assert.deepEqual(w.store[KEY_PROGRESS].t1, before, "blocked: the bar stays as it was");
  await w.tick([T1], [], T0 + 24 * MIN + 15000);
  const back = w.store[KEY_PROGRESS].t1;
  assert.deepEqual([back.head, back.leftMin, back.note, w.store[KEY_PROGRESS_SEEN].t1.stage.start], ["Stage 1 of 4", null, "builds 20–20m", T0 + 15000]);
  assert.ok(back.fill >= before.fill);
  w.ov.t1 = [tests];
  await w.tick([T1], [], T0 + 24 * MIN + 30000);
  assert.deepEqual(builds(w), [20 * MIN, 20 * MIN, 20 * MIN], "the blocked build is not timed");
});

// Catches: a second turn's run inheriting the first run's held fill; a remote tab timed; old state; a CI wait counted as a build.
test("first builds in the tick: a new turn is a new run; remote tabs, old state and CI waits add no build time", async () => {
  const w = stageWorld();
  w.ov.t1 = [tests];
  await w.tick([T1], [], T0);
  assert.equal(w.store[KEY_PROGRESS].t1.fill, 0.375);
  await w.tick([{ ...T1, working: false }], [], T0 + 15000);
  w.ov.t1 = [building];
  await w.tick([T1], [], T0 + 30000);
  assert.deepEqual([w.store[KEY_PROGRESS].t1.head, w.store[KEY_PROGRESS].t1.fill], ["Stage 1 of 4", 0.125]);
  const remote = stageWorld();
  remote.ov["pc-wsl/t3"] = [];
  const R = { address: "pc-wsl/t3", dir: null, working: true };
  await remote.tick([R], [], T0);
  remote.ov["pc-wsl/t3"] = [building];
  await remote.walk(T0 + 15000, T0 + 5 * MIN, [R]);
  remote.ov["pc-wsl/t3"] = [tests];
  await remote.tick([R], [], T0 + 5 * MIN + 15000);
  assert.deepEqual([usualOf(remote, "build", "pc-wsl"), remote.store[KEY_PROGRESS]["pc-wsl/t3"].kind], [[], "none"]);
  const old = stageWorld();
  old.store[KEY_PROGRESS_SEEN] = { t1: { ledger: "", since: T0 - MIN, marks: [], working: true, wait: null } };
  old.store[KEY_PROGRESS_WAITS].at = T0 - 15000;
  old.ov.t1 = [building];
  await old.tick([T1], [], T0);
  assert.equal(old.store[KEY_PROGRESS].t1.note, "learning build time (0 of 3)");
  const c = stageWorld();
  c.ov.t1 = [{ glyph: "⏳", group: "ci", word: "waiting on CI" }];   // a working tab's title ⏳: stage 3, no live wait
  await c.walk(T0, T0 + MIN, [T1]);
  c.ov.t1 = [ci];
  await c.walk(T0 + MIN + 15000, T0 + 6 * MIN, [{ ...T1, working: false }]);
  c.ov.t1 = [];
  await c.tick([{ ...T1, working: false }], [], T0 + 6 * MIN + 15000);
  assert.deepEqual([usualOf(c, "ci").length, builds(c)], [1, []]);
});

// Catches: the tick never seeing the title symbols (state.js must hand its overlays() to progress.js; an import loop forbids
// progress.js importing it).
test("state.js hands its overlays reader to the bars", async () => {
  const { overlays } = await import("../mods/flockbook/state.js");
  const a = { address: "t9", status: "working", title: "🛠 build" };
  assert.deepEqual(readOverlays(a), overlays(a));
  assert.equal(readOverlays(a)[0].word, "building");
});

// Catches (lag 12-04, the bar paints its tint itself): a misread colour would paint the bar solid or invisible.
test("tint: a hex colour at a share of its opacity, as #rrggbbaa; anything else is null", () => {
  assert.equal(tint("#d97757", 0.75), "#d97757bf");
  assert.equal(tint("#ABC", 0.35), "#aabbcc59");
  assert.equal(tint("#11223380", 0.5), "#11223340", "an own alpha is multiplied");
  assert.equal(tint("rgb(1,2,3)", 0.5), null);
  assert.equal(tint(undefined, 0.5), null);
});
