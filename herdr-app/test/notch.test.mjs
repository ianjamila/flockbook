import { test } from "node:test";
import assert from "node:assert/strict";
import { newToken, freshMemory, noteFor, buildState, CLIPPED_TITLE, notchTimer, noteFront, folderPrivate, newWriterState, KEY_NOTCH_BUSY, KEY_NOTCH_FRONT } from "../mods/flockbook/notch.js";
import { KEY_NOTCH_FLAG, KEY_NOTCH_PROBLEM, readNotchFlag } from "../mods/flockbook/alerts.js";
import * as fakeHerdr from "./stub/herdr.mjs";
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

// ---- Task 4: the writer's timer (claim, folder check, live state, front tab) ----
// A world holds what two copies of the mod share: Herdr's shared(), the files, the folder, the helper's cards. Each
// copy has its own writer state (module memory) and its own log of what it called.
const DIR = "/app/flockbook/notch", STATE = `${DIR}/state.json`;
const PROBLEM_TEXT = "Notch folder is not private: notes and actions are off";
const lag = () => new Promise((r) => setImmediate(r));
const deferred = () => { let go; const p = new Promise((r) => { go = r; }); return Object.assign(p, { go }); };
const A1 = { address: "t1", status: "blocked", title: "✳ Fix the login", space_name: "app", tab: "tb1" };
function world(extra = {}) {
  fakeHerdr.reset();
  return { now: T0, shared: { [KEY_NOTCH_FLAG]: true }, files: new Map(), flag: true, folder: { owner: "me", mode: "700", type: "Directory", missing: false },
    agents: [], needs: [], fin: [], cards: {}, holds: {}, settings: {}, usage: null, front: null, platform: "macos", rejectNext: 0, writes: [], sets: [], log: [], ...extra };
}
function copy(w, name = "A", over = {}) {
  const st = newWriterState();
  const note = (...a) => w.log.push([name, ...a]);
  return { name, state: st, now: () => w.now, platform: () => w.platform, appHome: () => "/app",
    exec: async (cmd, args) => {
      note("exec", cmd);
      if (cmd === "/usr/bin/id") return { code: 0, stdout: "me\n", stderr: "" };
      // the answer is what the folder is when asked; a held probe returns it late
      const answer = w.folder.missing ? { code: 1, stdout: "", stderr: `stat: ${DIR}: No such file or directory` } : { code: 0, stdout: `${w.folder.owner} ${w.folder.mode} ${w.folder.type}\n`, stderr: "" };
      if (w.statHold) await w.statHold.shift();
      return answer;
    },
    readTextFile: async (p) => { note("read", p); if (w.readHold) await w.readHold.shift(); if (w.throwRead > 0) { w.throwRead--; throw new Error("disk"); } return w.files.get(p) ?? null; },
    writeTextFile: async (p, text, expected) => {
      note("write", p);
      if (w.rejectNext > 0) { w.rejectNext--; throw new Error("stale snapshot"); }
      if ((w.files.get(p) ?? null) !== expected) throw new Error("stale snapshot");
      w.files.set(p, text); w.writes.push({ by: name, p, text, at: w.now });
    },
    shared: (k) => w.shared[k], setShared: (k, v) => { w.shared[k] = v; w.sets.push([name, k, v, w.now]); },
    readFlag: async () => w.flag,
    card: async (a) => {
      note("card", a);
      const hold = w.holds[a]?.shift();
      if (hold) await hold;
      if (w.cardError) return { lines: [], error: { code: "sidecar", message: "busy" } };
      return { lines: w.cards[a] ? [w.cards[a]] : [], error: null };
    },
    readHandoff: async (a) => { note("handoff", a); return w.hand?.[a] ?? { prompt: null, file: null, seen: { agent: "claude", path: `/log/${a}.jsonl` }, problem: null }; },
    agents: () => w.agents, needing: () => w.agents.filter((a) => w.needs.includes(a.address)), finished: () => w.agents.filter((a) => w.fin.includes(a.address)),
    askLine: () => "ready to merge", usage: () => w.usage, setting: (k) => w.settings[k] ?? "on", alertOn: () => true,
    window: () => ({ platform: w.platform, active: w.active ?? true }), focused: () => w.focused ?? null, shownScreen: () => w.screen ?? "chat", currentAgent: () => w.chatAgent ?? null,
    ...over };
}
const fire = async (d, w, t) => { w.now = T0 + t; await notchTimer({}, T0 + t, d); await lag(); await lag(); };
// A firing that stays pending (its own spawned task): the timer's next firing does not wait for it.
const fireHeld = async (d, w, t) => { w.now = T0 + t; const p = notchTimer({}, T0 + t, d); await lag(); await lag(); return p; };
const lastState = (w) => JSON.parse(w.files.get(STATE));
const stateWrites = (w, by) => w.writes.filter((x) => x.p === STATE && (!by || x.by === by));
const claimOf = (w) => w.shared[KEY_NOTCH_BUSY];
const bothTabs = (w) => { w.agents = [A1, { address: "pc/t2", status: "blocked", title: "Remote job", space_name: "ops", tab: "tb2" }]; w.needs = ["t1", "pc/t2"]; w.cards = { t1: C.approval, "pc/t2": { ...C.approval, request: "r-remote" } }; };

test("one writer across two copies", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const a = copy(w, "A"), b = copy(w, "B");
  for (let t = 0; t <= 5000; t += 1000) { await fire(a, w, t); await fire(b, w, t); }
  assert.equal(claimOf(w).token, a.state.token);
  assert.equal(stateWrites(w, "B").length, 0);
  assert.ok(stateWrites(w, "A").length >= 2);
  assert.equal(w.log.filter((l) => l[0] === "B" && l[1] !== "exec").length, 0, "the copy that lost the claim reads and writes nothing");
  assert.equal(new Set(stateWrites(w).map((x) => JSON.parse(x.text).generation)).size, 1);
});

test("a reload's stale claim frees in 6 s", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const old = copy(w, "old"), fresh = copy(w, "new");
  await fire(old, w, 0);
  const g1 = lastState(w).generation;
  await fire(fresh, w, 5999);
  assert.equal(claimOf(w).token, old.state.token, "still the old copy's at 5.999 s");
  assert.equal(stateWrites(w, "new").length, 0);
  await fire(fresh, w, 6000);
  assert.equal(claimOf(w).token, fresh.state.token);
  assert.ok(stateWrites(w, "new").length >= 1);
  assert.notEqual(lastState(w).generation, g1);
});

test("new claim draws a new generation", async () => {
  const w = world();
  const a = copy(w, "A"), b = copy(w, "B");
  await fire(a, w, 0);
  const g1 = lastState(w).generation;
  await fire(b, w, 6000);                 // A stopped renewing: B takes over
  const g2 = lastState(w).generation;
  assert.notEqual(g2, g1);
  await fire(a, w, 12_000);               // B stopped: A takes it back, again new
  assert.notEqual(lastState(w).generation, g2);
  assert.notEqual(lastState(w).generation, g1);
});

test("renewing my own claim keeps the generation", async () => {
  const w = world();
  const a = copy(w, "A");
  for (let t = 0; t <= 9000; t += 1000) await fire(a, w, t);
  assert.equal(new Set(stateWrites(w).map((x) => JSON.parse(x.text).generation)).size, 1);
  assert.equal(claimOf(w).at, T0 + 8000, "renewed every 2 s");
  assert.equal(claimOf(w).token, a.state.token);
});

test("paused in the log-path read after the card, takeover by B, A resumes: A writes nothing", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const hold = deferred(); let first = true;
  const a = copy(w, "A", { readHandoff: async (addr) => { w.log.push(["A", "handoff", addr]); if (first) { first = false; await hold; } return { prompt: null, file: null, seen: { agent: "claude", path: "/log/old.jsonl" }, problem: null }; } });
  const b = copy(w, "B");
  await fire(a, w, 0);
  await lag();
  await fire(b, w, 6000);
  await fire(b, w, 7000);
  const text = w.files.get(STATE), aCalls = w.log.filter((l) => l[0] === "A").length;
  hold.go(); await lag(); await lag();
  assert.equal(w.files.get(STATE), text);
  assert.equal(w.log.filter((l) => l[0] === "A").length, aCalls);
  assert.equal(a.state.cards.get("t1")?.path ?? null, null, "the late answer never reaches the cache");
});

test("paused writer A, takeover by B, A resumes: A writes nothing and calls no helper", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const hold = deferred(); w.holds.t1 = [hold];    // A's first card read hangs
  const a = copy(w, "A"), b = copy(w, "B");
  await fire(a, w, 0);
  assert.equal(w.log.filter((l) => l[0] === "A" && l[1] === "card").length, 1, "A's read is in flight");
  await fire(b, w, 6000);                           // A's claim expired: B takes over
  assert.equal(claimOf(w).token, b.state.token);
  const before = stateWrites(w, "B").length, text = w.files.get(STATE);
  assert.ok(before >= 1);
  const aCalls = w.log.filter((l) => l[0] === "A").length;
  hold.go();                                        // A's read comes back
  await lag(); await lag();
  assert.equal(w.log.filter((l) => l[0] === "A").length, aCalls, "no helper call, no file read or write after the takeover");
  assert.equal(w.files.get(STATE), text, "A wrote nothing");
  await fire(a, w, 7000);                           // and A's next firing sees B's claim
  assert.equal(w.log.filter((l) => l[0] === "A").length, aCalls);
  assert.equal(stateWrites(w, "A").filter((x) => x.at > T0 + 5000).length, 0);
});

test("paused in the state file read, takeover by B, A resumes: A writes nothing", async () => {
  const w = world();
  const hold = deferred(); w.readHold = [hold];     // A's first look at state.json hangs
  const a = copy(w, "A"), b = copy(w, "B");
  const pending = fireHeld(a, w, 0);
  await lag();
  assert.equal(w.writes.length, 0);
  w.readHold = undefined;
  await fire(b, w, 6000);
  const text = w.files.get(STATE);
  assert.ok(text, "B published");
  hold.go(); await pending; await lag();
  assert.equal(w.files.get(STATE), text);
  assert.equal(stateWrites(w, "A").length, 0);
});

test("paused in the folder check, takeover by B, A resumes: A calls no helper", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const hold = deferred(); w.statHold = [hold];
  const a = copy(w, "A"), b = copy(w, "B");
  const pending = fireHeld(a, w, 0);
  await fire(b, w, 6000);
  const aCalls = w.log.filter((l) => l[0] === "A").length;
  hold.go(); await pending; await lag();
  assert.equal(w.log.filter((l) => l[0] === "A").length, aCalls, "no card read, no file read or write");
  assert.equal(stateWrites(w, "A").length, 0);
});

test("a 12 s remote card read does not stop renewal or publication", async () => {
  const w = world(); bothTabs(w);
  const hold = deferred(); w.holds["pc/t2"] = [hold];
  const a = copy(w, "A");
  for (let t = 0; t <= 12_000; t += 1000) await fire(a, w, t);
  assert.ok(claimOf(w).at >= T0 + 10_000, "the claim kept being renewed");
  const s = lastState(w);
  assert.ok(s.notes.some((n) => n.kind === "approval" && n.title.includes("Fix the login")), "the local approval note is out");
  assert.equal(new Set(stateWrites(w).map((x) => JSON.parse(x.text).generation)).size, 1, "the generation never changed");
  assert.equal(w.log.filter((l) => l[1] === "card" && l[2] === "pc/t2").length, 1, "one remote read, still waiting");
  hold.go(); await lag(); await lag();
  await fire(a, w, 13_000);
  assert.ok(lastState(w).notes.some((n) => n.kind === "approval" && n.where.endsWith("· pc")), "the remote card joins when it arrives");
});

test("off while a remote read is suspended takes effect on the next firing", async () => {
  const w = world(); bothTabs(w);
  const hold = deferred(); w.holds["pc/t2"] = [hold];
  const a = copy(w, "A");
  for (let t = 0; t <= 2000; t += 1000) await fire(a, w, t);
  const n = stateWrites(w).length;
  w.flag = false;
  await fire(a, w, 3000);
  assert.equal(stateWrites(w).length, n + 1);
  assert.equal(lastState(w).settings.notes, false);
  hold.go(); await lag(); await lag();
  await fire(a, w, 4000);
  assert.equal(stateWrites(w).length, n + 1, "the returning read writes nothing");
});

test("two card reads for one address never overlap", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const hold = deferred(); w.holds.t1 = [hold];
  const a = copy(w, "A");
  const cards = () => w.log.filter((l) => l[1] === "card").length;
  for (const t of [0, 4000, 8000]) await fire(a, w, t);
  assert.equal(cards(), 1, "the first read is still in flight: no second one");
  hold.go(); await lag(); await lag();
  await fire(a, w, 9000);
  assert.equal(cards(), 2, "after it returned and 3 s passed, the next one starts");
  await fire(a, w, 10_000);
  assert.equal(cards(), 2, "not again within 3 s");
});

test("ten idle firings make at most five shared writes", async () => {
  const w = world();
  const a = copy(w, "A");
  for (let t = 0; t < 10_000; t += 1000) await fire(a, w, t);
  assert.ok(w.sets.length <= 5, `shared writes: ${JSON.stringify(w.sets.map((s) => s[1]))}`);
  assert.ok(w.sets.every((s) => s[1] === KEY_NOTCH_BUSY));
});

test("unchanged state still refreshes every 3 s", async () => {
  const w = world();
  const a = copy(w, "A");
  await fire(a, w, 0);
  assert.equal(stateWrites(w).length, 1);
  await fire(a, w, 1000); await fire(a, w, 2000);
  assert.equal(stateWrites(w).length, 1, "nothing changed: no write at +1 s or +2 s");
  await fire(a, w, 3000);
  const writes = stateWrites(w);
  assert.equal(writes.length, 2, "a write at +3 s");
  const [first, last] = writes.map((x) => JSON.parse(x.text));
  assert.equal(last.at, T0 + 3000);
  assert.deepEqual({ ...last, at: 0 }, { ...first, at: 0 });
});

test("stale write retries next tick", async () => {
  const w = world(); w.rejectNext = 1;
  const a = copy(w, "A");
  await fire(a, w, 0);
  assert.equal(w.files.has(STATE), false, "the first write was refused");
  await fire(a, w, 1000);
  assert.equal(w.files.has(STATE), true, "the next tick wrote it");
});

test("not on Windows", async () => {
  const w = world({ platform: "windows" });
  const a = copy(w, "A");
  await fire(a, w, 0); await fire(a, w, 3000);
  assert.deepEqual([w.log, w.sets, w.writes], [[], [], []]);
});

test("no folder yet: nothing written or read", async () => {
  const w = world(); w.folder.missing = true; w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const a = copy(w, "A");
  for (let t = 0; t <= 4000; t += 1000) await fire(a, w, t);
  assert.deepEqual(w.log.filter((l) => l[1] !== "exec"), [], "no file read, write or helper call");
  assert.equal(w.writes.length, 0);
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], undefined, "a folder that does not exist is no problem");
});

test("folder not private: nothing written or read, problem set", async () => {
  for (const bad of [{ mode: "755" }, { type: "Symbolic Link" }, { owner: "someone" }]) {
    const w = world(); Object.assign(w.folder, bad); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
    const a = copy(w, "A");
    for (let t = 0; t <= 3000; t += 1000) await fire(a, w, t);
    assert.deepEqual(w.log.filter((l) => l[1] !== "exec"), [], JSON.stringify(bad));
    assert.equal(w.writes.length, 0, JSON.stringify(bad));
    assert.equal(w.shared[KEY_NOTCH_PROBLEM], PROBLEM_TEXT, JSON.stringify(bad));
    assert.equal(w.sets.filter((s) => s[1] === KEY_NOTCH_PROBLEM).length, 1, "set once");
  }
});

test("folderPrivate: the three facts, and a failed exec is not private", async () => {
  const w = world(); const d = copy(w);
  assert.equal(await folderPrivate(d), true);
  assert.equal(await folderPrivate({ ...d, exec: async () => { throw new Error("no stat"); } }), false);
  assert.equal(await folderPrivate({ ...d, exec: async () => ({ code: 1, stdout: "", stderr: "boom" }) }), false);
  Object.assign(w.folder, { mode: "750" });
  assert.equal(await folderPrivate(d), false);
});

test("master off writes one off state and stops", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const a = copy(w, "A");
  await fire(a, w, 0); await fire(a, w, 1000);
  const g1 = lastState(w).generation, n = stateWrites(w).length;
  w.flag = false;
  await fire(a, w, 2000);
  const off = lastState(w);
  assert.equal(stateWrites(w).length, n + 1);
  assert.deepEqual([off.settings.notes, off.notes, off.counts, off.glance, off.generation], [false, [], { working: 0, needs: 0, ready: 0 }, null, g1]);
  for (const t of [3000, 4000, 8000]) await fire(a, w, t);
  assert.equal(stateWrites(w).length, n + 1, "nothing more while off");
});

test("off then on draws a new generation", async () => {
  const w = world();
  const a = copy(w, "A");
  await fire(a, w, 0);
  const g1 = lastState(w).generation;
  w.flag = false; await fire(a, w, 1000);
  w.flag = true; await fire(a, w, 2000);
  const s = lastState(w);
  assert.equal(s.settings.notes, true);
  assert.notEqual(s.generation, g1);
});

test("cnotify off acts on the next firing (the flag file, read every firing)", async () => {
  const w = world();
  w.shared = fakeHerdr.fake.shared;
  w.shared[KEY_NOTCH_BUSY] = undefined;
  let text = "on\n";
  fakeHerdr.fake.readText = async (p) => (String(p).endsWith("notify-notch") ? text : null);
  const a = copy(w, "A", { readFlag: readNotchFlag, shared: (k) => fakeHerdr.fake.shared[k], setShared: (k, v) => { fakeHerdr.fake.shared[k] = v; w.sets.push(["A", k, v]); } });
  await fire(a, w, 0);
  assert.equal(lastState(w).settings.notes, true);
  text = "off\n";
  await fire(a, w, 1000);
  assert.equal(lastState(w).settings.notes, false, "one firing later");
});

test("off-state write skipped when the folder is not private", async () => {
  const w = world();
  const a = copy(w, "A");
  await fire(a, w, 0);
  const n = stateWrites(w).length;
  w.folder.mode = "755"; w.flag = false;
  await fire(a, w, 1000);
  assert.equal(stateWrites(w).length, n);
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], PROBLEM_TEXT);
});

test("folder private → writable by others → repaired: new generation, the old inbox entry is ignored", async () => {
  const w = world();
  const a = copy(w, "A");
  await fire(a, w, 0);
  const g1 = lastState(w).generation;
  w.folder.mode = "777";
  for (let t = 1000; t <= 11_000; t += 1000) await fire(a, w, t);   // the check runs every 10 s
  const n = stateWrites(w).length;
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], PROBLEM_TEXT);
  for (let t = 12_000; t <= 14_000; t += 1000) await fire(a, w, t);
  assert.equal(stateWrites(w).length, n, "not a byte while it is open");
  w.folder.mode = "700";
  for (let t = 15_000; t <= 22_000; t += 1000) await fire(a, w, t);
  const s = lastState(w);
  assert.notEqual(s.generation, g1, "a click carrying the old generation can no longer match");
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], null, "the problem is cleared");
});

test("sub-switches reach the state", async () => {
  const w = world(); w.settings = { notch_counts: "off", notch_glance: "off", notch_floating: "on" };
  const a = copy(w, "A");
  await fire(a, w, 0);
  assert.deepEqual(lastState(w).settings, { notes: true, counts: false, glance: false, floating: true });
});

test("the live readers feed the glance: working, ready with a hand-off, idle count, limits", async () => {
  const w = world();
  const done = { address: "t3", status: "done", title: "✳ Ship it", space_name: "app", tab: "tb3" };
  w.agents = [{ address: "t4", status: "working", title: "✳ Build it", space_name: "app", tab: "tb4" }, done, { address: "t5", status: "idle", title: "", space_name: "app", tab: "tb5" }];
  w.fin = ["t3"]; w.hand = { t3: { prompt: "SECRET", file: null, seen: { agent: "claude", path: "/log/t3.jsonl" }, problem: null } };
  w.usage = { sources: { "": { lines: [{ type: "usage", kind: "claude", at: T0, email: "a@b.c", config: "/c", weekly: { left: 38, used: 62, resets_at: (T0 + 3_600_000) / 1000 } }] } } };
  const a = copy(w, "A");
  await fire(a, w, 0); await fire(a, w, 1000);
  const g = lastState(w).glance;
  assert.deepEqual(g.working.map((r) => r.title), ["Build it"]);
  assert.deepEqual(g.ready.map((r) => r.title), ["Ship it"]);
  assert.equal(g.idleNoHandoff, 1);
  assert.deepEqual(g.limits, { week: "62%", resetsAt: T0 + 3_600_000 });
  assert.equal(w.files.get(STATE).includes("SECRET"), false);
});

// ---- the front-tab record ----
const frontOf = (w) => w.shared[KEY_NOTCH_FRONT];
test("inactive window never overwrites the front record", () => {
  const w = world({ active: false, focused: { terminal: "t9" } });
  const d = copy(w);
  noteFront(T0, d);
  assert.equal(frontOf(w), undefined);
  w.shared[KEY_NOTCH_FRONT] = { address: "t1", at: T0 - 100 };
  noteFront(T0 + 1500, d);
  assert.deepEqual(frontOf(w), { address: "t1", at: T0 - 100 });
});

test("front record older than 2 s is ignored", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  w.shared[KEY_NOTCH_FRONT] = { address: "t1", at: T0 };
  const a = copy(w, "A");
  await fire(a, w, 1500); await fire(a, w, 1600);
  assert.deepEqual([lastState(w).notes.length, lastState(w).counts.needs], [0, 1], "front: no note, still counted");
  await fire(a, w, 2000);
  assert.equal(lastState(w).notes.length, 1, "2 s old: not front any more");
});

test("front = the chat's agent when the chat shows, else the focused terminal", () => {
  const w = world({ screen: "chat", chatAgent: { address: "t1" }, focused: { terminal: "t9" } });
  const d = copy(w);
  noteFront(T0, d);
  assert.equal(frontOf(w).address, "t1");
  w.screen = "overview"; w.now = T0 + 1500;
  noteFront(T0 + 1500, d);
  assert.deepEqual(frontOf(w), { address: "t9", at: T0 + 1500 });
  w.focused = null; w.screen = "needs";
  noteFront(T0 + 3000, d);
  assert.deepEqual(frontOf(w), { address: null, at: T0 + 3000 });
});

test("front record not rewritten when unchanged and under 1 s", () => {
  const w = world({ screen: "chat", chatAgent: { address: "t1" } });
  const d = copy(w);
  noteFront(T0, d); noteFront(T0 + 400, d); noteFront(T0 + 900, d);
  assert.equal(w.sets.filter((s) => s[1] === KEY_NOTCH_FRONT).length, 1);
  w.chatAgent = { address: "t2" };
  noteFront(T0 + 950, d);
  assert.equal(frontOf(w).address, "t2", "a changed address is written at once");
  noteFront(T0 + 1900, d); noteFront(T0 + 1950, d);
  assert.equal(w.sets.filter((s) => s[1] === KEY_NOTCH_FRONT).length, 3, "and a record a second old is refreshed");
});

// ---- fix round: first notes held for their read, last good card kept, tenure-checked probe, no thrown firings ----
const notesOf = (w) => lastState(w).notes;
const everyState = (w) => w.writes.filter((x) => x.p === STATE).map((x) => JSON.parse(x.text));

test("a first card read held under 3 s: no note yet, still counted and listed; at 3 s an other note; a read that lands early gives the approval directly", async () => {
  const w = world(); bothTabs(w);
  const hold = deferred(); w.holds["pc/t2"] = [hold];
  const a = copy(w, "A");
  await fire(a, w, 0);
  let s = lastState(w);
  assert.deepEqual([s.notes.length, s.counts.needs, s.glance.needs.length], [0, 2, 2]);
  await fire(a, w, 1000);
  s = lastState(w);
  assert.deepEqual(s.notes.map((n) => [n.kind, n.title]), [["approval", "Needs you · Fix the login"]], "the local read landed: approval directly");
  assert.equal(s.counts.needs, 2);
  await fire(a, w, 2900);
  assert.equal(lastState(w).notes.length, 1, "the remote one is still held at 2.9 s");
  await fire(a, w, 3000);
  s = lastState(w);
  assert.deepEqual(s.notes.map((n) => n.kind).sort(), ["approval", "other"]);
  for (const st of everyState(w)) assert.ok(!st.notes.some((n) => n.kind === "other" && n.title.includes("Fix the login")), "the local tab never showed an other note");
  hold.go(); await lag(); await lag();
});

test("a done tab's note is held until its hand-off read lands or 3 s pass", async () => {
  const w = world();
  const t3 = { address: "t3", status: "working", title: "✳ Ship it", space_name: "app", tab: "tb3" };
  w.agents = [t3];
  const hold = deferred(); let held = true;
  const a = copy(w, "A", { readHandoff: async (addr) => { w.log.push(["A", "handoff", addr]); if (held) await hold; return { prompt: "P", file: null, seen: { agent: "claude", path: "/log/t3.jsonl" }, problem: null }; } });
  await fire(a, w, 0);
  w.agents = [{ ...t3, status: "done" }]; w.fin = ["t3"];
  await fire(a, w, 1000); await fire(a, w, 2000);
  assert.deepEqual([lastState(w).notes.length, lastState(w).glance.ready.length, lastState(w).counts.ready], [0, 1, 1], "held, but listed and counted");
  await fire(a, w, 4000);
  assert.deepEqual(notesOf(w).map((n) => n.kind), ["finished"], "after 3 s without the read: the plain note");
  held = false; hold.go(); await lag(); await lag();
  await fire(a, w, 5000);
  assert.deepEqual(notesOf(w).map((n) => n.kind), ["finishedHandoff"], "late read: it upgrades");
});

test("a done tab whose hand-off read lands at once gets finishedHandoff directly", async () => {
  const w = world();
  const t3 = { address: "t3", status: "working", title: "✳ Ship it", space_name: "app", tab: "tb3" };
  w.agents = [t3]; w.hand = { t3: { prompt: "P", file: null, seen: { agent: "claude", path: "/log/t3.jsonl" }, problem: null } };
  const a = copy(w, "A");
  await fire(a, w, 0);
  w.agents = [{ ...t3, status: "done" }]; w.fin = ["t3"];
  await fire(a, w, 1000); await fire(a, w, 2000);
  for (const s of everyState(w)) assert.ok(!s.notes.some((n) => n.kind === "finished"), "never a plain finished note first");
  assert.deepEqual(notesOf(w).map((n) => n.kind), ["finishedHandoff"]);
});

test("a read error keeps the last good card and hand-off (same id, same kind)", async () => {
  const w = world(); w.agents = [A1, { address: "t3", status: "done", title: "x", space_name: "app", tab: "tb3" }]; w.needs = ["t1"]; w.fin = ["t3"]; w.cards = { t1: C.approval };
  w.hand = { t3: { prompt: "P", file: null, seen: { agent: "claude", path: "/log/t3.jsonl" }, problem: null } };
  const a = copy(w, "A");
  await fire(a, w, 0); await fire(a, w, 1000);
  const before = notesOf(w).map((n) => [n.id, n.kind]);
  assert.deepEqual(before.map((x) => x[1]).sort(), ["approval"]);
  assert.equal(lastState(w).glance.ready[0].id.length > 0, true);
  const readyId = lastState(w).glance.ready[0].id;
  w.cardError = true; w.hand.t3 = { prompt: null, file: null, seen: { agent: null, path: null }, problem: "busy" };
  for (const t of [4000, 5000, 20_000, 21_000]) await fire(a, w, t);
  assert.deepEqual(notesOf(w).map((n) => [n.id, n.kind]), before, "the standing approval keeps its id");
  assert.equal(lastState(w).glance.ready[0].id, readyId, "and so does the hand-off row");
});

test("a folder probe from an older tenure is dropped (held stat across lose and retake)", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const hold = deferred(); w.statHold = [hold];
  const a = copy(w, "A"), b = copy(w, "B");
  const pending = fireHeld(a, w, 0);                 // A's probe says "private" when it returns
  await fire(b, w, 6000);                            // B takes over ...
  w.folder.mode = "755";                             // ... the folder opens, A retakes and sees it
  await fire(a, w, 12_000);
  assert.equal(a.state.folder.status, "unsafe");
  const n = w.writes.length;
  hold.go(); await pending; await lag();
  assert.equal(a.state.folder.status, "unsafe", "the stale private answer is not stored");
  assert.equal(a.state.mem, null);
  assert.equal(w.writes.length, n, "nothing written");
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], PROBLEM_TEXT);
});

test("a read that throws loses one firing, not the timer", async () => {
  const w = world(); w.throwRead = 1;
  const a = copy(w, "A");
  await assert.doesNotReject(fire(a, w, 0));
  assert.equal(w.files.has(STATE), false);
  await fire(a, w, 1000);
  assert.equal(w.files.has(STATE), true, "the next firing wrote it");
  assert.equal(a.state.writing, false);
});

test("unsafe then missing clears the problem line", async () => {
  const w = world();
  const a = copy(w, "A");
  w.folder.mode = "755";
  await fire(a, w, 0);
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], PROBLEM_TEXT);
  w.folder.mode = "700"; w.folder.missing = true;
  await fire(a, w, 11_000);
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], null);
  assert.equal(w.writes.length, 0);
});
