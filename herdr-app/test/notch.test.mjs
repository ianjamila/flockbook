import { test } from "node:test";
import assert from "node:assert/strict";
import { newToken, freshMemory, noteFor, buildState, CLIPPED_TITLE } from "../mods/flockbook/notch.js";
import * as C from "./fixtures/cards.mjs";

const T0 = 1_764_400_000_000;
const KINDS = ["approval", "question", "other", "finished", "finishedHandoff"];
const needRow = (address, card, extra = {}) => ({ address, path: `/log/${address}.jsonl`, title: `title ${address}`, where: "app", card, askLine: "ready to merge", ...extra });
const input = (extra = {}) => ({ needs: [], agents: [], ready: [], working: [], idleNoHandoff: 0, alerts: { needed: true, finished: true },
  settings: { notes: true, counts: true, glance: true, floating: true }, limits: null, front: null, ...extra });
const build = (inp, mem, done = {}, now = T0) => buildState(inp, mem, done, now);
const mem0 = () => freshMemory({});
const handoff = (n = "t1") => ({ prompt: "SECRET prompt text", path: `/log/${n}.jsonl`, file: "/home/x/claude-notes/handoffs/secret.md" });

test("newToken: 16 random bytes as base64url", () => {
  const a = newToken(), b = newToken();
  assert.match(a, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(a, b);
});

test("five blocked tabs: five ids, oldest first", () => {
  const mem = mem0();
  const five = ["t1", "t2", "t3", "t4", "t5"].map((a) => needRow(a, C.approval, { card: { ...C.approval, request: `r-${a}` } }));
  const { state } = build(input({ needs: five }), mem);
  assert.equal(state.notes.length, 5);
  assert.equal(new Set(state.notes.map((n) => n.id)).size, 5);
  assert.deepEqual(state.noteTerminals, ["t1", "t2", "t3", "t4", "t5"]);
  assert.deepEqual(state.notes.map((n) => n.title), five.map((r) => `Needs you · ${r.title}`));
  const six = [...five, needRow("t6", { ...C.approval, request: "r-t6" })];
  const next = build(input({ needs: six }), mem, {}, T0 + 5000).state;
  assert.deepEqual(next.noteTerminals, ["t1", "t2", "t3", "t4", "t5", "t6"], "the newcomer goes last");
  assert.deepEqual(next.notes.slice(0, 5).map((n) => n.id), state.notes.map((n) => n.id));
});

test("same card keeps its id across ticks", () => {
  const mem = mem0();
  const a = build(input({ needs: [needRow("t1", C.approval)] }), mem).state.notes[0];
  const b = build(input({ needs: [needRow("t1", C.approval)] }), mem, {}, T0 + 3000).state.notes[0];
  assert.equal(b.id, a.id);
  assert.equal(b.createdAt, a.createdAt);
});

test("a card that left drops its note", () => {
  const mem = mem0();
  const a = build(input({ needs: [needRow("t1", C.approval)] }), mem).state;
  assert.equal(a.notes.length, 1);
  const b = build(input(), mem, {}, T0 + 3000).state;
  assert.deepEqual([b.notes, b.noteTerminals, b.counts.needs], [[], [], 0]);
  assert.equal(mem.ids.has(a.notes[0].id), false, "its binding is gone");
});

test("a new request on the same tab gets a new id", () => {
  const mem = mem0();
  const a = build(input({ needs: [needRow("t1", C.approval)] }), mem).state.notes[0];
  const b = build(input({ needs: [needRow("t1", { ...C.approval, request: "toolu_02" })] }), mem, {}, T0 + 3000).state.notes[0];
  assert.notEqual(b.id, a.id);
  assert.equal(mem.ids.has(a.id), false);
  assert.equal(mem.ids.has(b.id), true);
});

test("same request id, new log path: new id (R15)", () => {
  const mem = mem0();
  const a = build(input({ needs: [needRow("t1", C.approval, { path: "/log/one.jsonl" })] }), mem).state.notes[0];
  const b = build(input({ needs: [needRow("t1", C.approval, { path: "/log/two.jsonl" })] }), mem, {}, T0 + 3000).state.notes[0];
  assert.notEqual(b.id, a.id);
  assert.equal(mem.ids.has(a.id), false);
});

test("no log path: Open/Later only", () => {
  assert.deepEqual(noteFor(C.approval, null, "x").actions, ["open", "later"]);
  assert.deepEqual(noteFor(C.singleQuestion, "", "x").actions, ["open", "later"]);
  assert.equal(noteFor(C.approval, null, "x").kind, "approval");
  assert.deepEqual(noteFor(C.approval, "/log/a.jsonl", "x").actions, ["allow", "deny", "open", "later"]);
});

test("clipped approval is Open/Later", () => {
  assert.equal(CLIPPED_TITLE, "Command too long to show here. Read it in the terminal before you answer.");
  for (const card of [C.clippedTitle, C.emptyCommand, C.cutCommand]) {
    const n = noteFor(card, "/log/a.jsonl", "x");
    assert.deepEqual([n.kind, n.actions, n.hint], ["approval", ["open", "later"], "Read it in the terminal"]);
  }
});

test("a needing tab without a card gets an other note with its ask line (R17)", () => {
  for (const card of [C.noCard, null, undefined]) {
    const { state } = build(input({ needs: [needRow("t1", card, { askLine: "Merge #12 · round 2" })] }), mem0());
    const n = state.notes[0];
    assert.deepEqual([n.kind, n.detail, n.actions, n.choices, n.hint], ["other", "Merge #12 · round 2", ["open", "later"], [], null]);
  }
});

test("fresh memory seeds statuses: tabs already done make no note", () => {
  const mem = freshMemory({ t1: "done" });
  const agents = [{ address: "t1", path: "/log/t1.jsonl", status: "done", title: "x", where: "app", handoff: null }];
  const { state, done } = build(input({ agents }), mem);
  assert.deepEqual(state.notes, []);
  assert.deepEqual(done, {});
  assert.equal(mem.lastStatus.get("t1"), "done");
});

test("takeover keeps a recent completion's note; after expiry none (R23)", () => {
  const agents = [{ address: "t1", path: "/log/t1.jsonl", status: "done", title: "ship it", where: "app", handoff: null }];
  const recent = build(input({ agents }), freshMemory({ t1: "done" }), { t1: T0 - 120_000 });
  assert.equal(recent.state.notes.length, 1);
  assert.deepEqual([recent.state.notes[0].kind, recent.state.notes[0].createdAt, recent.state.notes[0].title], ["finished", T0 - 120_000, "Finished · ship it"]);
  const old = build(input({ agents }), freshMemory({ t1: "done" }), { t1: T0 - 11 * 60_000 });
  assert.deepEqual(old.state.notes, []);
});

test("card kinds map as R6", () => {
  const f = (card) => noteFor(card, "/log/a.jsonl", "ask");
  assert.deepEqual(f(C.approval), { kind: "approval", actions: ["allow", "deny", "open", "later"], choices: [], hint: null });
  assert.deepEqual(f(C.singleQuestion), { kind: "question", actions: ["choose", "type", "open", "later"], choices: ["Red", "Blue"], hint: null });
  for (const [card, kind] of [[C.multiSelect, "question"], [C.twoQuestions, "question"], [C.unreadQuestion, "question"], [C.blockedQuestion, "question"], [C.unknownKind, "other"]]) {
    assert.deepEqual(f(card), { kind, actions: ["open", "later"], choices: [], hint: "Answer this one in Herdr" }, card.request);
  }
  // an answered card leaves no note at all
  const { state } = build(input({ needs: [needRow("t1", C.answeredApproval)] }), mem0());
  assert.deepEqual(state.notes, []);
  assert.equal(state.counts.needs, 1, "the tab still counts as needing you");
});

test("completion without hand-off makes a finished note only while the finished alert is on", () => {
  const run = (finishedAlert) => {
    const mem = freshMemory({ t1: "working" });
    const agents = [{ address: "t1", path: "/log/t1.jsonl", status: "done", title: "x", where: "app", handoff: null }];
    const ready = [{ address: "t1", path: "/log/t1.jsonl", title: "x", where: "app", handoff: null }];
    return build(input({ agents, ready, alerts: { needed: true, finished: finishedAlert } }), mem);
  };
  const on = run(true), off = run(false);
  assert.deepEqual(on.state.notes.map((n) => n.kind), ["finished"]);
  assert.deepEqual(on.state.notes[0].actions, ["open", "later"]);
  assert.deepEqual(off.state.notes, []);
  assert.equal(off.state.glance.ready.length, 1, "the glance keeps its ready row");
  assert.equal(off.state.glance.alerts.finished, false);
  assert.equal(on.done.t1, T0);
});

test("a completion with a hand-off is a finishedHandoff note", () => {
  const mem = freshMemory({ t1: "working" });
  const h = handoff();
  const agents = [{ address: "t1", path: h.path, status: "done", title: "x", where: "app", handoff: h }];
  const { state } = build(input({ agents, ready: [{ address: "t1", path: h.path, title: "x", where: "app", handoff: h }] }), mem);
  assert.deepEqual([state.notes[0].kind, state.notes[0].actions], ["finishedHandoff", ["reenter", "copy", "open", "later"]]);
  assert.equal(mem.ids.get(state.notes[0].id).prompt, h.prompt, "the prompt waits in writer memory");
});

test("persistent hand-off is not re-issued after its 10 min expiry; a second completion is a new note", () => {
  const mem = freshMemory({ t1: "working" });
  const h = handoff();
  const row = { address: "t1", path: h.path, status: "done", title: "x", where: "app", handoff: h };
  const ready = [{ ...row }];
  let done = {};
  const r1 = build(input({ agents: [row], ready }), mem, done);
  done = r1.done;
  assert.equal(r1.state.notes.length, 1);
  const r2 = build(input({ agents: [row], ready }), mem, done, T0 + 9 * 60_000);
  assert.equal(r2.state.notes[0].id, r1.state.notes[0].id);
  const r3 = build(input({ agents: [row], ready }), mem, done, T0 + 10 * 60_000 + 1);
  assert.deepEqual(r3.state.notes, []);
  assert.equal(r3.state.glance.ready.length, 1, "still ready to continue");
  assert.equal(r3.state.glance.ready[0].doneAt, T0, "doneAt survives the note");
  // works again, then done again
  const t = T0 + 20 * 60_000;
  const w = build(input({ agents: [{ ...row, status: "working" }] }), mem, r3.done, t);
  const r4 = build(input({ agents: [row], ready }), mem, w.done, t + 3000);
  assert.equal(r4.state.notes.length, 1);
  assert.notEqual(r4.state.notes[0].id, r1.state.notes[0].id);
  assert.equal(r4.state.notes[0].createdAt, t + 3000);
});

test("ready rows carry ids with finished alerts off", () => {
  const mem = mem0();
  const h = handoff();
  const ready = [{ address: "t1", path: h.path, title: "x", where: "app", handoff: h }];
  const working = [{ address: "t2", path: null, title: "w", where: "app" }];
  const { state } = build(input({ ready, working, needs: [needRow("t3", C.approval)], alerts: { needed: true, finished: false }, idleNoHandoff: 4 }), mem);
  const g = state.glance;
  assert.equal(g.ready.length, 1);
  assert.ok(g.ready[0].id && Number.isInteger(g.ready[0].doneAt));
  assert.deepEqual(mem.ids.get(g.ready[0].id).actions, ["reenter", "copy", "open"]);
  assert.deepEqual(mem.ids.get(g.working[0].id).actions, ["open"]);
  assert.equal(g.needs[0].id, state.notes[0].id, "a needs row reuses its note id");
  assert.equal(g.idleNoHandoff, 4);
  assert.deepEqual(state.counts, { working: 1, needs: 1, ready: 1 });
  // the same ready row keeps its id across ticks
  const again = build(input({ ready, working, needs: [needRow("t3", C.approval)] }), mem, {}, T0 + 3000).state.glance;
  assert.equal(again.ready[0].id, g.ready[0].id);
  assert.equal(again.working[0].id, g.working[0].id);
});

test("no note for the front tab (count stays)", () => {
  const { state } = build(input({ needs: [needRow("t1", C.approval), needRow("t2", C.approval)], front: "t1" }), mem0());
  assert.deepEqual(state.noteTerminals, ["t2"]);
  assert.equal(state.counts.needs, 2);
  assert.equal(state.glance.needs.length, 2);
});

test("the prompt never reaches the output", () => {
  const mem = freshMemory({ t1: "working" });
  const h = handoff();
  const agents = [{ address: "t1", path: h.path, status: "done", title: "x", where: "app", handoff: h }];
  const { state } = build(input({ agents, ready: [{ address: "t1", path: h.path, title: "x", where: "app", handoff: h }], needs: [needRow("t2", C.approval)] }), mem);
  const text = JSON.stringify(state);
  for (const secret of ["SECRET", "handoffs/secret.md", ".jsonl", "toolu_01AB", "/log/"]) assert.equal(text.includes(secret), false, secret);
});

test("remote tab names its machine", () => {
  const { state } = build(input({ needs: [needRow("pc/t3", C.approval, { where: "api" })], working: [{ address: "t9", title: "w", where: "api" }] }), mem0());
  assert.equal(state.notes[0].where, "api · pc");
  assert.equal(state.glance.needs[0].where, "api · pc");
  assert.equal(state.glance.working[0].where, "api");
  assert.deepEqual(state.noteTerminals, ["pc/t3"]);
});

test("results older than 10 s drop out", () => {
  const mem = mem0();
  mem.results.set("fresh", { text: "Sent", at: T0 - 9_000 });
  mem.results.set("old", { text: "Sent", at: T0 - 10_000 });
  const { state } = build(input(), mem);
  assert.deepEqual(state.results, { fresh: "Sent" });
  assert.deepEqual([...mem.results.keys()], ["fresh"]);
});

test("the wire stays strict: integer times, known kinds, the contract's keys", () => {
  const mem = freshMemory({ t1: "working" });
  const h = handoff();
  const now = T0 + 0.4;
  const { state } = build(input({
    needs: [needRow("t2", C.approval), needRow("t3", C.noCard), needRow("t4", C.unknownKind), needRow("t5", C.singleQuestion)],
    agents: [{ address: "t1", path: h.path, status: "done", title: "x", where: "app", handoff: h }],
    ready: [{ address: "t1", path: h.path, title: "x", where: "app", handoff: h }],
    limits: { week: "62%", resetsAt: 1_764_600_000_000.7 },
  }), mem, {}, now);
  assert.equal(state.v, 1);
  assert.ok(Number.isInteger(state.at));
  assert.ok(state.notes.length >= 5);
  for (const n of state.notes) { assert.ok(KINDS.includes(n.kind), n.kind); assert.ok(Number.isInteger(n.createdAt)); }
  for (const r of state.glance.ready) assert.ok(Number.isInteger(r.doneAt));
  assert.deepEqual(state.glance.limits, { week: "62%", resetsAt: 1_764_600_000_001 });
  assert.deepEqual(Object.keys(state).sort(), ["at", "counts", "generation", "glance", "noteTerminals", "notes", "problem", "results", "settings", "v"]);
  assert.deepEqual(Object.keys(state.notes[0]).sort(), ["actions", "choices", "createdAt", "detail", "hint", "id", "kind", "title", "where"]);
  assert.equal(state.generation, mem.generation);
  assert.equal(state.problem, null);
});

test("notes off gives the off state; glance is null and nothing is counted", () => {
  const { state } = build(input({ needs: [needRow("t1", C.approval)], settings: { notes: false, counts: true, glance: true, floating: true } }), mem0());
  assert.equal(state.settings.notes, false);
  assert.deepEqual([state.counts, state.notes, state.glance, state.results, state.noteTerminals], [{ working: 0, needs: 0, ready: 0 }, [], null, {}, []]);
});

test("the needed alert off: no needs notes, counts and glance rows stay, finishedHandoff unaffected", () => {
  const mem = freshMemory({ t9: "working" });
  const h = handoff("t9");
  const needs = [needRow("t1", C.approval), needRow("t2", C.singleQuestion), needRow("t3", C.noCard)];
  const agents = [{ address: "t9", path: h.path, status: "done", title: "x", where: "app", handoff: h }];
  const { state } = build(input({ needs, agents, ready: [{ address: "t9", path: h.path, title: "x", where: "app", handoff: h }], alerts: { needed: false, finished: true } }), mem);
  assert.deepEqual(state.notes.map((n) => n.kind), ["finishedHandoff"]);
  assert.deepEqual(state.noteTerminals, ["t9"]);
  assert.equal(state.counts.needs, 3);
  assert.equal(state.glance.needs.length, 3);
  for (const r of state.glance.needs) assert.deepEqual(mem.ids.get(r.id).actions, ["open"]);
  assert.equal(state.glance.alerts.needed, false);
});
