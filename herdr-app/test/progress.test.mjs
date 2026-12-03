import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { roundOf, pipelineProgress, planTaskIds, ledgerPlanPath, ledgerDone, planProgress, pickRecord,
  KEY_PROGRESS, KEY_PROGRESS_SEEN, STAT_SCRIPT, parseStat, progressTick, progressStep, progressOf, progressOn, barLook, barColor, markFor, keepAddresses } from "../mods/flockbook/progress.js";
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
  const w = { stat: "", files: {}, execs: [], reads: [], sets: [], store: {}, ...init };
  w.deps = {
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
    const out = execFileSync("/bin/sh", ["-c", STAT_SCRIPT, "sh", dir], { encoding: "utf8" });
    const info = parseStat(out).get(dir);
    assert.ok(info, "folder present");
    assert.ok(info.state.mtime > 0 && info.state.size === 2);
    assert.equal(info.rounds.length, 1, "round-x is not a round");
    assert.equal(info.rounds[0].n, 1);
    assert.ok(info.rounds[0].born > 0);
    assert.equal(info.ledgers.length, 1);
    assert.equal(info.ledgers[0].path, path.join(dir, ".superpowers", "sdd", "p", "progress.md"));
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
  assert.deepEqual(w.store[KEY_PROGRESS_SEEN].t1, { ledger: L2, since: T0, marks: [{ d: 1, at: T0 + 800000 }] });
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
test("right label: percent and time left, else minutes so far, else percent", () => {
  const look = (e) => barLook({ on: true, status: "working", entry: { kind: "x", head: "H", tip: null, ...e }, need: null, step: null }).right;
  assert.equal(look({ fill: 0.62, leftMin: 4, spentMin: 6 }), "62% · 4m left");
  assert.equal(look({ fill: 0.12, leftMin: null, spentMin: 18 }), "18m so far");
  assert.equal(look({ fill: 0.62, leftMin: null, spentMin: null }), "62%");
  assert.equal(look({ fill: null, leftMin: null, spentMin: null }), "");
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
