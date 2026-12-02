import { test } from "node:test";
import assert from "node:assert/strict";
import { roundOf, pipelineProgress, planTaskIds, ledgerPlanPath, ledgerDone, planProgress, pickRecord } from "../mods/flockbook/progress.js";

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
  assert.equal(pipelineProgress({ state, roundDirs: dirs, now: t0 + 45 * MIN }).left, "15 min left");
  assert.equal(pipelineProgress({ state, roundDirs: dirs, now: t0 + 70 * MIN }).left, "1 min left");
  const first = pipelineProgress({ state: { maxRounds: 3, rounds: [] }, roundDirs: [{ n: 1, born: t0 }], now: t0 + 8 * MIN });
  assert.equal(first.left, "8 min in");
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
  assert.equal(e.left, "20 min in");
});

test("sleep gap left out of the average", () => {
  const ids = Array.from({ length: 10 }, (_, i) => String(i + 1));
  const marks = [{ d: 1, at: 0 }, { d: 2, at: 10 * MIN }, { d: 3, at: 60 * MIN }];
  const e = planProgress({ ids, done: new Set(["1", "2", "3"]), marks, now: 65 * MIN, busySince: 0 });
  // avg step 10 min: 10 * (10 - 3) - 5 elapsed = 65
  assert.equal(e.left, "65 min left");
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
