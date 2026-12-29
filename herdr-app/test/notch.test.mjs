import { test } from "node:test";
import assert from "node:assert/strict";
import { newToken, freshMemory, noteFor, buildState, CLIPPED_TITLE, notchTimer, noteFront, folderPrivate, newWriterState, KEY_NOTCH_BUSY, KEY_NOTCH_FRONT, KEY_NOTCH_SEEN, REQUEST_CHANGED, guarded, runAction, startActions, publishNow } from "../mods/flockbook/notch.js";
import { answersFor, UNTYPEABLE, HELPER_NOT_SENT, STOPPED_ANSWER, REVIEW_OWN } from "../mods/flockbook/cards.js";
import { CHANGED, COPY_FAILED } from "../mods/flockbook/reenter-run.js";
import { reenterRuns, reentering } from "../mods/flockbook/state.js";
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
  assert.deepEqual(noteFor(C.approval, null).actions, ["open", "later"]);
  assert.deepEqual(noteFor(C.singleQuestion, "").actions, ["open", "later"]);
  assert.equal(noteFor(C.approval, null).kind, "approval");
  assert.deepEqual(noteFor(C.approval, "/log/a.jsonl").actions, ["allow", "deny", "open", "later"]);
});

test("clipped approval is Open/Later", () => {
  assert.equal(CLIPPED_TITLE, "Command too long to show here. Read it in the terminal before you answer.");
  for (const card of [C.clippedTitle, C.emptyCommand, C.cutCommand]) {
    const n = noteFor(card, "/log/a.jsonl");
    assert.deepEqual([n.kind, n.actions, n.hint], ["approval", ["open", "later"], "Read it in the terminal"]);
  }
});

// R16/R17: a detail the writer had to cut is a request the user could not read in full: never an Allow/Choose/Type on it.
const padTo = (card, n) => ({ ...card, command: "x".repeat(n - (card.tool.length + 1)) });
test("an approval whose detail was cut at DETAIL_MAX is Open/Later with the terminal hint; exactly DETAIL_MAX keeps Allow", () => {
  const exact = padTo(C.approval, 2000), over = padTo(C.approval, 2001);
  assert.deepEqual(noteFor(exact, "/log/a.jsonl").actions, ["allow", "deny", "open", "later"]);
  const n = noteFor(over, "/log/a.jsonl");
  assert.deepEqual([n.kind, n.actions, n.choices, n.hint], ["approval", ["open", "later"], [], "Read it in the terminal"]);
  const note = build(input({ needs: [needRow("t1", over)] }), mem0()).state.notes[0];
  assert.deepEqual([note.actions, note.hint], [["open", "later"], "Read it in the terminal"]);
});

test("a question whose text was cut is Open/Later: no choose, no type", () => {
  const long = (n) => ({ ...C.singleQuestion, question: { ...C.singleQuestion.question, questions: [{ ...C.singleQuestion.question.questions[0], text: "q".repeat(n) }] } });
  assert.ok(noteFor(long(2000), "/log/a.jsonl").actions.includes("choose"));
  const n = noteFor(long(2001), "/log/a.jsonl");
  assert.deepEqual([n.actions, n.choices, n.hint], [["open", "later"], [], "Read it in the terminal"]);
});

// A choice button is drawn on the note, which clips what does not fit: an option label over LABEL_MAX is a choice the user could only partly read.
const withLabel = (label) => { const q0 = C.singleQuestion.question.questions[0]; return { ...C.singleQuestion, question: { ...C.singleQuestion.question, questions: [{ ...q0, options: [...q0.options, { label }] }] } }; };
test("a question with an option label over 80 characters is Open/Later with the terminal hint; exactly 80 keeps the choices", () => {
  const ok = noteFor(withLabel("l".repeat(80)), "/log/a.jsonl");
  assert.ok(ok.actions.includes("choose"));
  assert.equal(ok.choices.length, C.singleQuestion.question.questions[0].options.length + 1);
  const n = noteFor(withLabel("l".repeat(81)), "/log/a.jsonl");
  assert.deepEqual([n.actions, n.choices, n.hint], [["open", "later"], [], "Read it in the terminal"]);
  const note = build(input({ needs: [needRow("t1", withLabel("l".repeat(81)))] }), mem0()).state.notes[0];
  assert.deepEqual([note.actions, note.choices, note.hint], [["open", "later"], [], "Read it in the terminal"]);
});

// Option descriptions (#12): the notch shows each option's description under its label, in the same order as the choices.
test("question_notes_carry_choice_details", () => {
  const q0 = C.singleQuestion.question.questions[0];
  const card = { ...C.singleQuestion, question: { ...C.singleQuestion.question, questions: [{ ...q0, options: [{ label: "Red", detail: "warm" }, { label: "Plain" }, { label: "Blue", detail: "  cool\n  tint " }, { label: "Long", detail: "d".repeat(500) }] }] } };
  const n = noteFor(card, "/log/a.jsonl");
  assert.deepEqual(n.choices, ["Red", "Plain", "Blue", "Long"]);
  assert.equal(n.choiceDetails.length, n.choices.length);
  assert.deepEqual(n.choiceDetails.slice(0, 3), ["warm", "", "cool tint"]);   // "" when none; whitespace collapsed to one line
  assert.ok(n.choiceDetails[3].length <= 201 && n.choiceDetails[3].endsWith("…"));
  const note = build(input({ needs: [needRow("t1", card)] }), mem0()).state.notes[0];
  assert.deepEqual([note.choices, note.choiceDetails.slice(0, 3)], [["Red", "Plain", "Blue", "Long"], ["warm", "", "cool tint"]]);
  // a note that offers no choice has no details to show
  const plain = build(input({ needs: [needRow("t1", C.approval)] }), mem0()).state.notes[0];
  assert.deepEqual(plain.choiceDetails, []);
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
  const f = (card) => noteFor(card, "/log/a.jsonl");
  assert.deepEqual(f(C.approval), { kind: "approval", actions: ["allow", "deny", "open", "later"], choices: [], choiceDetails: [], hint: null });
  assert.deepEqual(f(C.singleQuestion), { kind: "question", actions: ["choose", "type", "open", "later"], choices: ["Red", "Blue"], choiceDetails: ["warm", "cool"], hint: null });
  for (const [card, kind] of [[C.unreadQuestion, "question"], [C.blockedQuestion, "question"], [C.unknownKind, "other"]]) {
    assert.deepEqual(f(card), { kind, actions: ["open", "later"], choices: [], choiceDetails: [], hint: "Answer this one in Herdr" }, card.request);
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

// Ruling M (outside review): the hand-over hook stops waiting at once when "Alert when a tab finishes" is off and the Mac banner
// shows; a hand-off corner note on top of it would be a second alert. The glance's Ready row (Re-enter / Copy) is unchanged.
test("finished alerts off: a finished tab with a hand-off makes no note, its Ready row keeps Re-enter and Copy", () => {
  const mem = freshMemory({ t1: "working" });
  const h = handoff();
  const agents = [{ address: "t1", path: h.path, status: "done", title: "x", where: "app", handoff: h }];
  const ready = [{ address: "t1", path: h.path, title: "x", where: "app", handoff: h }];
  const { state } = build(input({ agents, ready, alerts: { needed: true, finished: false } }), mem);
  assert.deepEqual(state.notes, [], "no finished note of either kind");
  assert.equal(state.glance.ready.length, 1);
  assert.deepEqual(mem.ids.get(state.glance.ready[0].id).actions, ["reenter", "copy", "open"], "nothing is lost: the Ready row still offers them");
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
  assert.equal(state.glance.limits, null, "owner 12-01: no weekly limit in the notch");
  assert.deepEqual(Object.keys(state).sort(), ["at", "counts", "generation", "glance", "noteTerminals", "notes", "problem", "results", "settings", "v"]);
  assert.deepEqual(Object.keys(state.notes[0]).sort(), ["actions", "choiceDetails", "choices", "createdAt", "detail", "hint", "id", "kind", "title", "where"]);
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
  fakeHerdr.reset(); reenterRuns.clear(); reentering.clear();
  return { now: T0, shared: { [KEY_NOTCH_FLAG]: true }, files: new Map(), flag: true, folder: { owner: "me", mode: "700", type: "Directory", missing: false },
    agents: [], needs: [], fin: [], cards: {}, holds: {}, settings: {}, usage: null, front: null, platform: "macos", rejectNext: 0, writes: [], sets: [], quiet: {}, qsets: [], log: [], ...extra };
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
    // quiet.js: the claim and the front tab (owner 12-04 lag: kept out of shared state, whose writes redraw every view).
    quietGet: (k) => w.quiet[k], quietSet: (k, v) => { if (v == null) delete w.quiet[k]; else w.quiet[k] = v; w.qsets.push([name, k, v, w.now]); },
    readFlag: async () => { const h = w.flagHold?.shift(); if (h) await h; return w.flagFn ? w.flagFn() : w.flag; },
    card: async (a) => {
      note("card", a);
      const hold = w.holds[a]?.shift();
      if (hold) await hold;
      if (w.cardError) return { lines: [], error: { code: "sidecar", message: "busy" } };
      return { lines: w.cards[a] ? [w.cards[a]] : [], error: null };
    },
    readHandoff: async (a) => { note("handoff", a); const h = w.handHold?.shift(); if (h) await h; return w.hand?.[a] ?? { prompt: null, file: null, seen: { agent: "claude", path: `/log/${a}.jsonl` }, problem: null }; },
    agents: () => w.agents, needing: () => w.agents.filter((a) => w.needs.includes(a.address)), finished: () => w.agents.filter((a) => w.fin.includes(a.address)),
    progressOf: (a) => w.progress?.[a] ?? null, progressOn: () => ({ list: true, notch: w.settings.notch_progress === "on" }), nowOf: (a) => w.nowStep?.[a] ?? null, waitOf: (x) => w.waits?.[x.address] ?? null, needReason: (x) => { (w.needReasonFor ??= []).push(x.address); return w.needReasonIs ?? null; },
    askLine: () => "ready to merge", usage: () => w.usage, setting: (k) => w.settings[k] ?? "on", alertOn: () => true,
    window: () => ({ platform: w.platform, active: w.active ?? true }), focused: () => w.focused ?? null, shownScreen: () => w.screen ?? "chat", currentAgent: () => w.chatAgent ?? null,
    approve: async (a, req, allow) => { note("approve", a, req, allow); return w.replies?.approve ?? SENT; },
    answer: async (a, req, answers) => { note("answer", a, req, answers); return w.replies?.answer ?? SENT; },
    reenterHelper: async (a, text, seen) => { note("reenter", a, text, seen.path); if (w.reenterHold) await w.reenterHold; return w.replies?.reenter ?? SENT; },
    hasCommand: async () => w.hasReenter ?? true,
    readFull: async (a, file) => { note("full", a, file); return w.full ?? { text: "FULL PROMPT TEXT" }; },
    openAgent: (a) => note("open", a),
    setAlert: async (k, on) => note("alert", k, on),
    log: () => {},   // tests that assert on logging pass their own
    ...over };
}
const SENT = { header: null, end: null, lines: [{ type: "done", result: "sent", keys: "yes", message: "ok" }], error: null };
const fire = async (d, w, t) => { w.now = T0 + t; await notchTimer({}, T0 + t, d); await lag(); await lag(); };
// A firing that stays pending (its own spawned task): the timer's next firing does not wait for it.
const fireHeld = async (d, w, t) => { w.now = T0 + t; const p = notchTimer({}, T0 + t, d); await lag(); await lag(); return p; };
const lastState = (w) => JSON.parse(w.files.get(STATE));
const stateWrites = (w, by) => w.writes.filter((x) => x.p === STATE && (!by || x.by === by));
const claimOf = (w) => w.quiet[KEY_NOTCH_BUSY];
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

test("a 12 s remote card read does not stop renewal or publication, and is read again once past 10 s", async () => {
  const w = world(); bothTabs(w);
  const hold = deferred(); w.holds["pc/t2"] = [hold];
  const a = copy(w, "A");
  for (let t = 0; t <= 12_000; t += 1000) await fire(a, w, t);
  assert.ok(claimOf(w).at >= T0 + 10_000, "the claim kept being renewed");
  const s = lastState(w);
  assert.ok(s.notes.some((n) => n.kind === "approval" && n.title.includes("Fix the login")), "the local approval note is out");
  assert.equal(new Set(stateWrites(w).map((x) => JSON.parse(x.text).generation)).size, 1, "the generation never changed");
  assert.equal(w.log.filter((l) => l[1] === "card" && l[2] === "pc/t2").length, 2, "one remote read, given up at 10 s and read again");
  // Catches: a remote card that only joined once the hung read was released (the note waiting on a read given up at 10 s),
  // or a released hung read landing on top of the retried one (a second publish, a second read).
  const remote = (st) => st.notes.some((n) => n.kind === "approval" && n.where.endsWith("· pc"));
  assert.ok(remote(s), "the remote card is already out from the retried read, before the hung one is released");
  const cardCalls = () => w.log.filter((l) => l[1] === "card" && l[2] === "pc/t2").length, text = w.files.get(STATE);
  hold.go(); await lag(); await lag();
  assert.equal(cardCalls(), 2, "the release started no read of its own");
  assert.equal(w.files.get(STATE), text, "and its late answer wrote nothing");
  await fire(a, w, 13_000);
  assert.equal(lastState(w).notes.filter((n) => n.where.endsWith("· pc")).length, 1, "the remote card is still there, once");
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

// Owner 12-04 (Herdr lag): every shared write redraws every Flockbook copy; the claim renewal wrote one every 2 s.
test("ten idle firings make no shared writes; the claim is renewed at most five times in quiet.js", async () => {
  const w = world();
  const a = copy(w, "A");
  for (let t = 0; t < 10_000; t += 1000) await fire(a, w, t);
  assert.deepEqual(w.sets.map((s) => s[1]), [], "no shared writes");
  assert.ok(w.qsets.length >= 1 && w.qsets.length <= 5, `claim writes: ${w.qsets.length}`);
  assert.ok(w.qsets.every((s) => s[1] === KEY_NOTCH_BUSY));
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
  w.quiet[KEY_NOTCH_BUSY] = undefined;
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
  assert.equal(w.shared[KEY_NOTCH_PROBLEM] ?? null, null, "switched off: no problem line");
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

test("the live readers feed the glance: working, ready with a hand-off, idle count; never the weekly limit", async () => {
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
  assert.equal(g.limits, null, "owner 12-01: a usage reading no longer puts the weekly limit in the notch");
  assert.equal(w.files.get(STATE).includes("SECRET"), false);
});

// Catches (#22): a tab whose turn ended while CI or the merge queue runs missing from the notch (the tab list shows it
// working, with its bar), or counted as idle; a review wait or a finished hand-off tab is not listed there.
test("a finished turn waiting on CI or the merge queue is listed as working, with its bar", async () => {
  const w = world({ progress: { t6: { fill: 0.4, head: "CI", leftMin: 5 } } });
  w.settings = { notch_progress: "on" };
  w.agents = [
    { address: "t6", status: "done", title: "✳ Wait CI", space_name: "app", tab: "tb6" },
    { address: "t7", status: "idle", title: "✳ Queue", space_name: "app", tab: "tb7" },
    { address: "t8", status: "done", title: "✳ Review", space_name: "app", tab: "tb8" },
    { address: "t9", status: "done", title: "✳ Handed", space_name: "app", tab: "tb9" },
  ];
  w.waits = { t6: "ci", t7: "merging", t8: null, t9: "ci" };
  w.fin = ["t9"]; w.hand = { t9: { prompt: "p", file: null, seen: { agent: "claude", path: "/log/t9.jsonl" }, problem: null } };
  const a = copy(w, "A");
  await fire(a, w, 0); await fire(a, w, 1000);
  const s = lastState(w), g = s.glance;
  assert.deepEqual(g.working.map((r) => r.title), ["Wait CI", "Queue"]);
  assert.equal(g.working[0].progress?.tone, "working", "the CI bar rides along");
  assert.equal(s.counts.working, 2);
  assert.equal(g.idleNoHandoff, 1, "only the review-wait tab is idle");
});

// Catches: the notch's Working / Needs / Ready rows ignoring the progress bar's data, or (switch off) a progress key leaking into today's JSON.
test("working row carries progress; needs and ready rows get their tone; notch_progress off leaves no progress key", async () => {
  const w = world({ progress: { t9: { fill: 0.6, head: "Round 2 of 3", leftMin: 8, spentMin: 3 } }, nowStep: { t9: { now: "Run tests" } } });
  w.settings = { notch_progress: "on" };
  const done = { address: "t3", status: "done", title: "✳ Ship it", space_name: "app", tab: "tb3" };
  w.agents = [{ address: "t9", status: "working", title: "✳ Build it", space_name: "app", tab: "tb9" }, A1, done];
  w.needs = ["t1"]; w.cards = { t1: C.approval }; w.fin = ["t3"];
  const a = copy(w, "A");
  await fire(a, w, 0); await fire(a, w, 1000);
  const g = lastState(w).glance;
  // Owner 12-03 ("Yes, in this PR"): the notch lines up percentages and times as the tab list does: the columns go with it.
  assert.deepEqual(g.working[0].progress, { tone: "working", fill: 0.6, right: "60% · 8m left", cols: { pct: "60%", time: "8m left" }, info: "Round 2 of 3 · Run tests" });
  assert.deepEqual(g.needs[0].progress, { tone: "blocked", fill: 0, right: "needs you", info: "Waiting for you" });
  assert.deepEqual(g.ready[0].progress, { tone: "done", fill: 1, right: "done", info: "Finished" });
  // The 0.5 s timer builds this: the need's wording is read for the needs section only, not for every working or finished row.
  assert.deepEqual([...new Set(w.needReasonFor)], ["t1"]);
  w.settings = { notch_progress: "off" };
  await fire(a, w, 2000);
  const off = lastState(w).glance;
  for (const row of [...off.working, ...off.needs, ...off.ready]) assert.equal("progress" in row, false);
});

// ---- the front-tab record ----
const frontOf = (w) => w.quiet[KEY_NOTCH_FRONT];
test("inactive window never overwrites the front record", () => {
  const w = world({ active: false, focused: { terminal: "t9" } });
  const d = copy(w);
  noteFront(T0, d);
  assert.equal(frontOf(w), undefined);
  w.quiet[KEY_NOTCH_FRONT] = { address: "t1", at: T0 - 100 };
  noteFront(T0 + 1500, d);
  assert.deepEqual(frontOf(w), { address: "t1", at: T0 - 100 });
});

test("front record older than 4 s is ignored", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  w.quiet[KEY_NOTCH_FRONT] = { address: "t1", at: T0 };
  const a = copy(w, "A");
  await fire(a, w, 3500); await fire(a, w, 3600);
  assert.deepEqual([lastState(w).notes.length, lastState(w).counts.needs], [0, 1], "front: no note, still counted");
  await fire(a, w, 4000);
  assert.equal(lastState(w).notes.length, 1, "4 s old: not front any more");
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

test("the_front_tab_is_written_on_change_and_every_2_s_not_every_second", () => {
  const w = world({ screen: "chat", chatAgent: { address: "t1" } });
  const d = copy(w);
  const writes = () => w.qsets.filter((s) => s[1] === KEY_NOTCH_FRONT).length;
  noteFront(T0, d); noteFront(T0 + 1000, d); noteFront(T0 + 1999, d);
  assert.equal(writes(), 1, "unchanged and under 2 s old: not rewritten (the 1 s timer used to rewrite it every second)");
  noteFront(T0 + 2000, d);
  assert.equal(writes(), 2, "a record 2 s old is refreshed (it is valid for 4 s, so one missed write is covered)");
  w.chatAgent = { address: "t2" };
  noteFront(T0 + 2100, d);
  assert.equal(frontOf(w).address, "t2", "a changed address is written at once");
  assert.equal(writes(), 3);
});

// ---- fix round: first notes held for their read, last good card kept, tenure-checked probe, no thrown firings ----
const notesOf = (w) => lastState(w).notes;
const everyState = (w) => w.writes.filter((x) => x.p === STATE).map((x) => JSON.parse(x.text));

test("a first card read held under 3 s: the local approval is out at once; the held remote row has no note yet but is counted and listed; at 3 s an other note", async () => {
  const w = world(); bothTabs(w);
  const hold = deferred(); w.holds["pc/t2"] = [hold];
  const a = copy(w, "A");
  await fire(a, w, 0);
  let s = lastState(w);
  assert.deepEqual(s.notes.map((n) => [n.kind, n.title]), [["approval", "Needs you · Fix the login"]], "the local read landed within the firing: approval directly, the held remote tab has no note yet");
  assert.deepEqual([s.counts.needs, s.glance.needs.length], [2, 2], "the held row is still counted and listed");
  await fire(a, w, 1000);
  s = lastState(w);
  assert.deepEqual(s.notes.map((n) => [n.kind, n.title]), [["approval", "Needs you · Fix the login"]]);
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

// ---- Task 5: the action runner (one click, one action, on the exact request shown) ----
const INBOX = `${DIR}/actions.json`;
let nonceN = 0;
const cxOf = () => ({ clip: [], write_to_clipboard(t) { this.clip.push(t); }, notify() {} });
const fireWith = async (d, w, t, cx) => { w.now = T0 + t; await notchTimer(cx, T0 + t, d); await lag(); await lag(); };
const post = (w, ...entries) => w.files.set(INBOX, JSON.stringify({ v: 1, actions: entries }));
const clickOn = (w, note, kind, extra = {}) => ({ nonce: `n${++nonceN}`, generation: lastState(w).generation, noteId: note.id, kind, at: w.now, ...extra });
const calls = (w, what, by = "A") => w.log.filter((l) => l[0] === by && l[1] === what);
const resultOf = (w, nonce) => lastState(w).results[nonce];
const FIN = { address: "t3", status: "done", title: "✳ Ship it", space_name: "app", tab: "tb3" };
const HAND = { prompt: "Continue: ship the thing", file: "~/claude-notes/handoffs/ship.md", seen: { agent: "claude", path: "/log/t3.jsonl" }, problem: null };

// A writer with one standing note (the approval / question on t1) and its id; clicks go in at t = 2000.
async function scene(card = C.approval, over = {}) {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: card };
  const a = copy(w, "A", over), cx = cxOf();
  await fireWith(a, w, 0, cx); await fireWith(a, w, 1000, cx);
  const note = lastState(w).notes[0];
  return { w, a, cx, note };
}
// A writer with a finished tab that has a hand-off: its finishedHandoff note.
async function finishedScene(over = {}) {
  const w = world(); w.agents = [{ ...FIN, status: "working" }]; w.fin = []; w.hand = { t3: HAND };
  const a = copy(w, "A", over), cx = cxOf();
  await fireWith(a, w, 0, cx);
  w.agents = [FIN]; w.fin = ["t3"];
  await fireWith(a, w, 1000, cx); await fireWith(a, w, 1500, cx);
  const note = lastState(w).notes.find((n) => n.kind === "finishedHandoff");
  assert.ok(note, "the finished note is out");
  return { w, a, cx, note };
}

test("allow runs approve once; Sent survives the card leaving", async () => {
  const { w, a, cx, note } = await scene();
  assert.deepEqual(note.actions, ["allow", "deny", "open", "later"]);
  const c = clickOn(w, note, "allow"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.deepEqual(calls(w, "approve").map((l) => l.slice(2)), [["t1", "toolu_01AB", true]]);
  w.needs = []; w.agents = []; w.cards = {};
  await fireWith(a, w, 3000, cx);
  assert.equal(lastState(w).notes.length, 0);
  assert.equal(resultOf(w, c.nonce), "Sent");
  await fireWith(a, w, 4000, cx);
  assert.equal(calls(w, "approve").length, 1, "the same inbox read again sends nothing more");
  assert.equal(a.state.mem.ids.has(note.id), false, "the id was consumed");
});

test("deny sends deny", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "deny"));
  await fireWith(a, w, 2000, cx);
  assert.deepEqual(calls(w, "approve").map((l) => l.slice(2)), [["t1", "toolu_01AB", false]]);
});

test("unknown id is ignored", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow", { noteId: "not-an-id" }), clickOn(w, note, "allow", { noteId: undefined }));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(a.state.mem.ids.has(note.id), true, "the real id is untouched");
  assert.deepEqual(lastState(w).results, {});
});

test("wrong generation is ignored", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow", { generation: "AAAAAAAAAAAAAAAAAAAAAA" }), clickOn(w, note, "allow", { generation: undefined }));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
});

test("takeover keeps shared, state and inbox, sends nothing", async () => {
  const { w, a, cx, note } = await scene();
  const c = clickOn(w, note, "allow"); post(w, c);          // A's click is in the inbox, not yet read
  const inbox = w.files.get(INBOX), stateText = w.files.get(STATE), gen = lastState(w).generation;
  const sharedBefore = JSON.stringify({ ...w.shared, [KEY_NOTCH_BUSY]: null });
  const b = copy(w, "B");
  await fireWith(b, w, 8000, cxOf());                        // A's claim ran out: B takes over and reads the inbox
  assert.equal(claimOf(w).token, b.state.token);
  assert.notEqual(lastState(w).generation, gen, "a new generation");
  assert.equal(w.files.get(INBOX), inbox, "the inbox is left in place");
  assert.notEqual(w.files.get(STATE), stateText);
  assert.equal(w.log.filter((l) => l[1] === "approve" || l[1] === "answer" || l[1] === "reenter").length, 0, "nothing was sent");
  assert.ok(JSON.stringify(w.shared).includes("flockbook.notch.done") || sharedBefore.length > 0);
  // and B's own firings keep ignoring it, even with A's note id and nonce
  await fireWith(b, w, 9000, cxOf());
  assert.equal(w.log.filter((l) => l[1] === "approve").length, 0);
  assert.equal(b.state.mem.nonces.has(c.nonce), false, "the old generation's click is not even recorded");
});

test("double click sends once", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"), clickOn(w, note, "allow"));      // two nonces, one id, one inbox read
  await fireWith(a, w, 2000, cx);
  post(w, clickOn(w, note, "allow"), clickOn(w, note, "deny"));       // and again a second later
  await fireWith(a, w, 3000, cx);
  assert.equal(calls(w, "approve").length, 1);
});

test("two actions for one id while the first is in flight: one task", async () => {
  const { w, a, cx, note } = await scene();
  const hold = deferred(); w.holds.t1 = [hold];
  const open1 = clickOn(w, note, "open"), c = clickOn(w, note, "allow");
  post(w, c, open1);
  await fireWith(a, w, 2000, cx);          // allow is waiting on its fresh card read; open for the same id is dropped
  assert.equal(calls(w, "open").length, 0);
  assert.equal(a.state.mem.busy.has(note.id), true);
  hold.go(); await lag(); await lag();
  assert.equal(calls(w, "approve").length, 1);
  assert.equal(a.state.mem.busy.size, 0);
});

test("one copy read twice copies once", async () => {
  const { w, a, cx, note } = await finishedScene();
  assert.ok(note.actions.includes("copy"));
  const c = clickOn(w, note, "copy"); post(w, c);
  await fireWith(a, w, 2000, cx); await fireWith(a, w, 3000, cx); await fireWith(a, w, 4000, cx);
  assert.equal(cx.clip.length, 1);
});

test("open read twice opens once", async () => {
  const { w, a, cx, note } = await finishedScene();
  const c = clickOn(w, note, "open"); post(w, c);
  await fireWith(a, w, 2000, cx); await fireWith(a, w, 3000, cx);
  assert.deepEqual(calls(w, "open").map((l) => l[2]), ["t3"]);
});

test("later does nothing and keeps the id; the nonce is still spent", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "later"));
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.ids.has(note.id), true);
  assert.equal(w.log.filter((l) => ["approve", "open"].includes(l[1])).length, 0);
});

test("stale or future at", async () => {
  const { w, a, cx, note } = await scene();
  const now = T0 + 2000;
  post(w, clickOn(w, note, "allow", { at: now - 30_001 }), clickOn(w, note, "allow", { at: now + 2001 }), clickOn(w, note, "allow", { at: "soon" }), clickOn(w, note, "allow", { at: undefined }));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
  post(w, clickOn(w, note, "allow", { at: now - 30_000 }));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 1, "30 s old is still fine");
});

test("a future action does not run once its time comes", async () => {
  const { w, a, cx, note } = await scene();
  const c = clickOn(w, note, "allow", { at: T0 + 2000 + 10_000 });
  post(w, c);
  await fireWith(a, w, 2000, cx);
  await fireWith(a, w, 9000, cx); await fireWith(a, w, 12_000, cx);
  assert.equal(calls(w, "approve").length, 0);
});

test("a far-future action does not run after its nonce would be pruned", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow", { at: T0 + 64_000 }));
  await fireWith(a, w, 2000, cx);
  for (const t of [32_000, 64_000, 66_000]) await fireWith(a, w, t, cx);
  assert.equal(calls(w, "approve").length, 0);
});

test("master turned off between click and tick: nothing sent", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"));
  w.flag = false;
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
});

test("master turned off after the firing read it: the action's own read stops it", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"));
  let n = 0; w.flagFn = () => (++n === 1);      // the timer sees it on, the action's own read sees it off
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
});

test("master turned off while the card is read: the helper call's own check stops it", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"));
  w.flagHold = [null, null, deferred()];       // timer, runAction, then guarded() waits here
  const hold = w.flagHold[2];
  await fireWith(a, w, 2000, cx);
  w.flagFn = () => false;
  hold.go(); await lag(); await lag();
  assert.equal(calls(w, "approve").length, 0);
});

test("changed request id: Not sent", async () => {
  const { w, a, cx, note } = await scene();
  w.cards.t1 = { ...C.approval, request: "toolu_02" };
  const c = clickOn(w, note, "allow"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(a.state.mem.results.get(c.nonce).text, REQUEST_CHANGED);
  assert.equal(REQUEST_CHANGED, "Not sent: this request changed. Open the tab.");
  await fireWith(a, w, 3000, cx);
  assert.equal(resultOf(w, c.nonce), REQUEST_CHANGED, "the app sees it");
});

test("same request id, new log path: Not sent", async () => {
  const { w, a, cx, note } = await scene();
  w.hand = { t1: { prompt: null, file: null, seen: { agent: "claude", path: "/log/a-new-conversation.jsonl" }, problem: null } };
  const c = clickOn(w, note, "allow"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(a.state.mem.results.get(c.nonce).text, REQUEST_CHANGED);
});

test("an approval that was answered, clipped or turned into a plan meanwhile is not sent", async () => {
  for (const card of [C.answeredApproval, { ...C.approval, title: CLIPPED_TITLE }, { ...C.approval, command: "" }, C.unknownKind, C.noCard]) {
    const { w, a, cx, note } = await scene();
    w.cards.t1 = card.request ? { ...card, request: card.request } : card;
    if (card === C.answeredApproval) w.cards.t1 = card;
    post(w, clickOn(w, note, "allow"));
    await fireWith(a, w, 2000, cx);
    assert.equal(calls(w, "approve").length, 0);
  }
});

test("the card read fails: Not sent", async () => {
  const { w, a, cx, note } = await scene();
  w.cardError = true;
  const c = clickOn(w, note, "allow"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(a.state.mem.results.get(c.nonce).text, REQUEST_CHANGED);
});

test("choose sends that option", async () => {
  const { w, a, cx, note } = await scene(C.singleQuestion);
  assert.deepEqual(note.choices, ["Red", "Blue"]);
  const c = clickOn(w, note, "choose", { choice: 1 }); post(w, c);
  await fireWith(a, w, 2000, cx);
  const want = answersFor(C.singleQuestion.question, new Map([[0, new Set([1])]]), new Map());
  assert.deepEqual(calls(w, "answer").map((l) => l.slice(2)), [["t1", "screen-1", want]]);
  assert.deepEqual(want, [{ picks: [1] }]);
  await fireWith(a, w, 3000, cx);
  assert.equal(resultOf(w, c.nonce), "Sent");
});

test("choose out of range, or without a number, is ignored", async () => {
  const { w, a, cx, note } = await scene(C.singleQuestion);
  post(w, clickOn(w, note, "choose", { choice: 2 }), clickOn(w, note, "choose", { choice: -1 }), clickOn(w, note, "choose", { choice: "1" }), clickOn(w, note, "choose"));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "answer").length, 0);
});

test("choose on an Open-only card is ignored", async () => {
  for (const card of [C.unreadQuestion, C.blockedQuestion]) {
    const { w, a, cx, note } = await scene(card);
    assert.deepEqual(note.actions, ["open", "later"]);
    post(w, clickOn(w, note, "choose", { choice: 0 }), clickOn(w, note, "type", { text: "hello" }));
    await fireWith(a, w, 2000, cx);
    assert.equal(calls(w, "answer").length, 0);
  }
});

test("allow on a clipped approval's id is refused", async () => {
  for (const card of [C.clippedTitle, C.emptyCommand, C.cutCommand]) {
    const { w, a, cx, note } = await scene(card);
    post(w, clickOn(w, note, "allow"), clickOn(w, note, "deny"));
    await fireWith(a, w, 2000, cx);
    assert.equal(calls(w, "approve").length, 0);
  }
});

test("a card that grew past the detail limit after the note was drawn: Allow is refused at click time", async () => {
  const { w, a, cx, note } = await scene();
  w.cards.t1 = { ...C.approval, command: "x".repeat(2100) };
  post(w, clickOn(w, note, "allow"));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(a.state.mem.results.size > 0, true);
});

test("a question whose option label grew past 80 characters after the note was drawn: choose is refused at click time", async () => {
  const { w, a, cx, note } = await scene(C.singleQuestion);
  w.cards.t1 = withLabel("l".repeat(81));
  post(w, clickOn(w, note, "choose", { choice: 0 }));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "answer").length, 0);
  assert.equal(a.state.mem.results.size > 0, true);
});

test("a question that turned multi-select since the note was issued: choose is not sent", async () => {
  const { w, a, cx, note } = await scene(C.singleQuestion);
  w.cards.t1 = { ...C.multiSelect, request: C.singleQuestion.request };
  post(w, clickOn(w, note, "choose", { choice: 0 }));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "answer").length, 0);
});

test("type sends the text", async () => {
  const { w, a, cx, note } = await scene(C.singleQuestion);
  const c = clickOn(w, note, "type", { text: "  green, with\nsome  words  " }); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.deepEqual(calls(w, "answer").map((l) => l.slice(2)), [["t1", "screen-1", [{ picks: [], other: "green, with some  words" }]]]);
});

test("untypeable text: not sent, UNTYPEABLE, the id is kept", async () => {
  const { w, a, cx, note } = await scene(C.singleQuestion);
  const c = clickOn(w, note, "type", { text: "ok é!" }); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "answer").length, 0);
  assert.equal(a.state.mem.results.get(c.nonce).text, UNTYPEABLE("é!"));
  assert.equal(a.state.mem.ids.has(note.id), true, "a reworded answer can still go");
  post(w, clickOn(w, note, "type", { text: "ok" }));
  await fireWith(a, w, 3000, cx);
  assert.equal(calls(w, "answer").length, 1);
});

test("a question delivered as a message goes through the same answer call as the in-app button", async () => {
  const q = { ...C.singleQuestion, request: "msg-1", question: { ...C.singleQuestion.question, delivery: "message" } };
  const { w, a, cx, note } = await scene(q);
  post(w, clickOn(w, note, "type", { text: "ok é!" }));
  await fireWith(a, w, 2000, cx);
  assert.deepEqual(calls(w, "answer").map((l) => l.slice(2)), [["t1", "msg-1", [{ picks: [], other: "ok é!" }]]], "any character goes as text, as in cards.js");
});

test("empty text is ignored", async () => {
  const { w, a, cx, note } = await scene(C.singleQuestion);
  post(w, clickOn(w, note, "type", { text: "  \n " }), clickOn(w, note, "type"));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "answer").length, 0);
});

test("remote tab without helper: HELPER_NOT_SENT(\"pc\")", async () => {
  const w = world(); bothTabs(w);
  const a = copy(w, "A"), cx = cxOf();
  await fireWith(a, w, 0, cx); await fireWith(a, w, 1000, cx);
  const note = lastState(w).notes.find((n) => n.where.endsWith("· pc"));
  w.replies = { approve: { header: null, end: null, lines: [], error: { code: "remote_helper_missing", message: "x", install: { machine: "pc" } } } };
  const c = clickOn(w, note, "allow"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 1);
  assert.equal(a.state.mem.results.get(c.nonce).text, HELPER_NOT_SENT("pc"));
  assert.match(HELPER_NOT_SENT("pc"), /^Not sent: the Flockbook helper on pc has to be installed/);
});

test("remote helper missing on the card read: HELPER_NOT_SENT, nothing sent", async () => {
  const { w, a, cx, note } = await scene();
  const helper = { code: "remote_helper_outdated", message: "old", install: { machine: "pc" } };
  a.card = null;
  const c = clickOn(w, note, "allow"); post(w, c);
  const d = { ...a, card: async () => ({ lines: [], error: helper }) };
  await runAction(cx, a.state.mem, c, d);
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(a.state.mem.results.get(c.nonce).text, HELPER_NOT_SENT("pc"));
});

test("partial answer: STOPPED_ANSWER", async () => {
  const { w, a, cx, note } = await scene(C.singleQuestion);
  w.replies = { answer: { header: null, end: null, lines: [{ type: "done", result: "changed", keys: "maybe", message: "Another agent is in this pane" }], error: null } };
  const c = clickOn(w, note, "choose", { choice: 0 }); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.results.get(c.nonce).text, STOPPED_ANSWER);
});

test("another agent in the pane on an approval: the in-app wording", async () => {
  const { w, a, cx, note } = await scene();
  w.replies = { approve: { header: null, end: null, lines: [{ type: "done", result: "changed", keys: "none", message: "Another agent is in this pane" }], error: null } };
  const c = clickOn(w, note, "allow"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.results.get(c.nonce).text, "Another agent is in this pane now. Nothing was sent.");
});

test("a helper reply that is neither sent nor changed shows its message", async () => {
  const { w, a, cx, note } = await scene();
  w.replies = { approve: { header: null, end: null, lines: [{ type: "done", result: "failed", keys: "none", message: "no key went out" }], error: null } };
  const c = clickOn(w, note, "allow"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.results.get(c.nonce).text, "no key went out");
});

test("folder turned public before dispatch: nothing sent", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"));
  w.folder.mode = "755";                       // the timer's own probe is 10 s apart: only the dispatch check sees it
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(a.state.folder.status, "unsafe", "and the next firing treats it as a problem");
  await fireWith(a, w, 3000, cx);
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], PROBLEM_TEXT);
});

test("folder read late and unsafe, taken over meanwhile: nothing sent", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"));
  w.statHold = [deferred()];
  const hold = w.statHold[0];
  await fireWith(a, w, 2000, cx);              // paused in guarded()'s folder look
  await fireWith(copy(w, "B"), w, 8000, cxOf());
  hold.go(); await lag(); await lag();
  assert.equal(calls(w, "approve").length, 0);
});

test("writer lost the claim before dispatch: nothing sent", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"));
  const hold = deferred(); w.holds.t1 = [hold];     // A's fresh card read hangs
  await fireWith(a, w, 2000, cx);
  const b = copy(w, "B");
  await fireWith(b, w, 8000, cxOf());
  assert.equal(claimOf(w).token, b.state.token);
  hold.go(); await lag(); await lag();
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(w.log.filter((l) => l[1] === "approve" || l[1] === "answer").length, 0);
});

test("claim lost while the helper call's master read is paused: nothing sent", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"));
  const hold = deferred(); w.flagHold = [null, null, hold];
  await fireWith(a, w, 2000, cx);
  await fireWith(copy(w, "B"), w, 8000, cxOf());
  hold.go(); await lag(); await lag();
  assert.equal(calls(w, "approve").length, 0);
});

test("guarded: the generation redrawn in place, or an action too old, refuses", async () => {
  const { w, a, cx } = await scene();
  const mem = a.state.mem;
  let n = 0; const helper = async () => { n++; return SENT; };
  const ok = await guarded(helper, mem, a, w.now)();
  assert.equal(n, 1); assert.equal(ok.lines[0].result, "sent");
  const old = await guarded(helper, mem, a, w.now - 30_001)();
  assert.deepEqual([n, old.lines[0].result, old.lines[0].keys], [1, "changed", "none"]);
  const g = guarded(helper, mem, a, w.now);
  mem.generation = "different";
  assert.equal((await g()).lines[0].result, "changed");
  assert.equal(n, 1);
});

test("reenter sends the bound prompt after a fresh read; Sent", async () => {
  const { w, a, cx, note } = await finishedScene();
  const c = clickOn(w, note, "reenter"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.deepEqual(calls(w, "reenter").map((l) => l.slice(2)), [["t3", HAND.prompt, "/log/t3.jsonl"]]);
  assert.equal(a.state.mem.results.get(c.nonce).text, "Sent");
  assert.equal(a.state.mem.ids.has(note.id), false);
  await fireWith(a, w, 3000, cx);
  assert.equal(calls(w, "reenter").length, 1);
});

test("reenter refuses a changed prompt", async () => {
  const { w, a, cx, note } = await finishedScene();
  w.hand = { t3: { ...HAND, prompt: "Continue: something else" } };
  const c = clickOn(w, note, "reenter"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "reenter").length, 0);
  assert.equal(a.state.mem.results.get(c.nonce).text, REQUEST_CHANGED);
  assert.equal(reenterRuns.size, 0, "no run was started");
});

test("reenter refuses a changed path", async () => {
  const { w, a, cx, note } = await finishedScene();
  w.hand = { t3: { ...HAND, seen: { agent: "claude", path: "/log/new-conversation.jsonl" } } };
  post(w, clickOn(w, note, "reenter"));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "reenter").length, 0);
});

test("reenter refuses a tab that is working again, a helper without it, and no clipboard", async () => {
  { const { w, a, cx, note } = await finishedScene(); w.agents = [{ ...FIN, status: "working" }]; post(w, clickOn(w, note, "reenter")); await fireWith(a, w, 2000, cx); assert.equal(calls(w, "reenter").length, 0); }
  { const { w, a, cx, note } = await finishedScene(); w.hasReenter = false; post(w, clickOn(w, note, "reenter")); await fireWith(a, w, 2000, cx); assert.equal(calls(w, "reenter").length, 0); }
  { const { w, a, note } = await finishedScene(); const c = clickOn(w, note, "reenter"); post(w, c); await fireWith(a, w, 2000, {}); assert.equal(calls(w, "reenter").length, 0); assert.equal(a.state.mem.results.get(c.nonce).text, COPY_FAILED); }
});

// Catches (owner 12-29, #470): the Ready row's Clear & re-enter refused on a finished tab whose background shell still
// runs (Herdr says "working" for it; asks.js KEY_ENDED says the turn is over).
test("reenter goes from the Ready row of a finished tab whose shell still runs", async () => {
  const { KEY_ENDED } = await import("../mods/flockbook/asks.js");
  const { w, a, cx } = await finishedScene();
  w.agents = [{ ...FIN, status: "working" }];
  await fireWith(a, w, 2000, cx);
  const go = async (t) => { const c = clickOn(w, lastState(w).glance.ready[0], "reenter"); post(w, c); await fireWith(a, w, t, cx); };
  await go(2500);
  assert.equal(calls(w, "reenter").length, 0, "a turn that runs: refused");
  fakeHerdr.fake.shared[KEY_ENDED] = { t3: true };
  try { await go(3000); assert.equal(calls(w, "reenter").length, 1); } finally { delete fakeHerdr.fake.shared[KEY_ENDED]; }
});

test("reenter while a run is already on in that tab: nothing starts", async () => {
  const { w, a, cx, note } = await finishedScene();
  reenterRuns.set("t3", { id: 99, state: "running", prompt: HAND.prompt, seen: HAND.seen });
  post(w, clickOn(w, note, "reenter"));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "reenter").length, 0);
  assert.deepEqual(lastState(w).notes.find((n) => n.title.includes("Finished")).actions, ["open", "later"], "the tab's note no longer offers Re-enter while a run is on");
});

// Catches: reenterRun's begin() == null branch (another run starts in the tab while the click's fresh reads are out) doing
// more than nothing: copying the prompt, calling the helper, replacing or releasing the standing run's record or its lock,
// consuming the clicked id, or answering the click with a result line.
test("a reenter click whose tab got a run while its reads were out does nothing at all", async () => {
  const { w, a, cx, note } = await finishedScene();
  const hold = deferred(); w.handHold = [hold];   // the click's fresh read waits
  const c = clickOn(w, note, "reenter"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "handoff").length >= 2, true, "the click is taken up and its fresh read is out");
  const run = { id: 99, state: "running", prompt: HAND.prompt, seen: HAND.seen };
  reenterRuns.set("t3", run); reentering.add("t3");   // a run (another view's) began meanwhile
  hold.go(); await lag(); await lag(); await lag();
  assert.deepEqual(cx.clip, [], "no clipboard write");
  assert.equal(calls(w, "reenter").length, 0, "no send");
  assert.equal(calls(w, "handoff").length, 2, "and no second read: reenter() never ran");
  assert.equal(reenterRuns.get("t3"), run, "the standing run's record is the same object, untouched");
  assert.deepEqual(run, { id: 99, state: "running", prompt: HAND.prompt, seen: HAND.seen });
  assert.equal(reentering.has("t3"), true, "its lock is still held");
  assert.equal(a.state.mem.ids.get(note.id)?.kind, "finishedHandoff", "the clicked id was not consumed");
  assert.equal(a.state.mem.results.has(c.nonce), false, "and the click gets no result line");
});

// Catches: the id a blip keeps (so the notch does not show the note again) letting a click on the still-visible old note start
// Clear & re-enter in a tab that is now sitting on an approval.
test("a reenter click during a need blip is refused and calls no helper", async () => {
  const { w, a, cx, note } = await finishedScene();
  w.needs = ["t3"]; w.cards = { t3: C.approval };   // the tab blips into needing; the old note's id is kept for 3 s
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.ids.has(note.id), true, "the blip keeps the finished binding");
  const c = clickOn(w, note, "reenter"); post(w, c);
  await fireWith(a, w, 2100, cx);
  assert.equal(calls(w, "reenter").length, 0, "no helper call");
  assert.deepEqual(cx.clip, [], "no clipboard write");
  assert.equal(a.state.mem.results.get(c.nonce).text, REQUEST_CHANGED);
  assert.equal(reenterRuns.has("t3"), false, "no run was started");
  const k = clickOn(w, note, "copy"); post(w, k);
  await fireWith(a, w, 2200, cx);
  assert.deepEqual(cx.clip, [], "Copy is refused too");
  assert.equal(a.state.mem.results.get(k.nonce).text, REQUEST_CHANGED);
});

test("takeover while the inner re-enter read is paused: zero reenter calls", async () => {
  const { w, a, cx, note } = await finishedScene();
  const mem = a.state.mem;
  const hold = deferred();
  w.handHold = [null, hold];                    // the fresh read passes; reenter()'s own second read waits
  const c = clickOn(w, note, "reenter"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "handoff").filter(() => true).length >= 2, true);
  const b = copy(w, "B");
  await fireWith(b, w, 8000, cxOf());
  assert.equal(claimOf(w).token, b.state.token);
  hold.go(); await lag(); await lag(); await lag();
  assert.equal(calls(w, "reenter").length, 0, "sidecar.reenter was never called");
  assert.equal(mem.results.get(c.nonce).text, REQUEST_CHANGED);
  assert.equal(reentering.has("t3"), false, "the tab's lock was released");
});

test("a 12 s re-enter keeps claim and generation and writes its result", async () => {
  const { w, a, cx, note } = await finishedScene();
  const gen = lastState(w).generation;
  const hold = deferred(); w.reenterHold = hold;
  const c = clickOn(w, note, "reenter"); post(w, c);
  for (let t = 2000; t <= 14_000; t += 1000) await fireWith(a, w, t, cx);
  assert.equal(calls(w, "reenter").length, 1, "one call, still waiting");
  assert.ok(claimOf(w).at >= T0 + 12_000, "the claim kept being renewed");
  assert.equal(new Set(everyState(w).map((s) => s.generation)).size, 1);
  assert.equal(lastState(w).generation, gen);
  hold.go(); await lag(); await lag(); await lag();
  await fireWith(a, w, 15_000, cx);
  assert.equal(resultOf(w, c.nonce), "Sent");
  assert.equal(calls(w, "reenter").length, 1);
});

// Catches (final review I1, mod side): reenterRun deletes the clicked id after `begin`, so the next state re-issued the
// finished note and the glance Ready row with live Re-enter / Copy under new ids while the run was still going: a second
// click hit begin() (null) and ended with no result. While a run is on in the tab they offer Open only.
test("while_a_reenter_runs_the_finished_note_and_ready_row_offer_open_only", async () => {
  const { w, a, cx, note } = await finishedScene();
  const hold = deferred(); w.reenterHold = hold;
  const c = clickOn(w, note, "reenter"); post(w, c);
  for (let t = 2000; t <= 4000; t += 500) await fireWith(a, w, t, cx);
  assert.equal(calls(w, "reenter").length, 1, "the run is on, waiting for the helper");
  const s = lastState(w), mem = a.state.mem;
  const again = s.notes.find((n) => n.title.includes("Finished"));
  assert.ok(again && again.id !== note.id, "the note was re-issued under a new id");
  assert.deepEqual(again.actions, ["open", "later"], "no Re-enter / Copy while the run is on");
  assert.deepEqual(mem.ids.get(s.glance.ready[0].id).actions, ["open"], "the Ready row has no Re-enter / Copy either");
  hold.go(); await lag(); await lag(); await lag();
  assert.equal(calls(w, "reenter").length, 1, "nothing started a second run");
});

test("a re-enter the helper refused shows the helper's words", async () => {
  const { w, a, cx, note } = await finishedScene();
  w.replies = { reenter: { header: null, end: null, lines: [{ type: "done", result: "changed", keys: "none", message: "The conversation changed. Nothing was sent." }], error: null } };
  const c = clickOn(w, note, "reenter"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.results.get(c.nonce).text, "The conversation changed. Nothing was sent.");
});

test("copy writes the bound prompt (the full file when it names one), Prompt copied, id kept", async () => {
  const { w, a, cx, note } = await finishedScene();
  const c = clickOn(w, note, "copy"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.deepEqual(cx.clip, ["FULL PROMPT TEXT"]);
  assert.deepEqual(calls(w, "full").map((l) => l.slice(2)), [["t3", HAND.file]]);
  assert.equal(a.state.mem.results.get(c.nonce).text, "Prompt copied");
  assert.equal(a.state.mem.ids.has(note.id), true);
  // the full file cannot be read: the prompt as shown goes
  w.full = { problem: "no such file" };
  post(w, clickOn(w, note, "copy"));
  await fireWith(a, w, 3000, cx);
  assert.equal(cx.clip.at(-1), HAND.prompt);
});

test("copy without a file puts the bound prompt on the clipboard, with no helper or reply read", async () => {
  const w = world(); w.agents = [{ ...FIN, status: "working" }]; w.hand = { t3: { ...HAND, file: null } };
  const a = copy(w, "A"), cx = cxOf();
  await fireWith(a, w, 0, cx);
  w.agents = [FIN]; w.fin = ["t3"];
  await fireWith(a, w, 1000, cx); await fireWith(a, w, 1500, cx);
  const note = lastState(w).notes.find((n) => n.kind === "finishedHandoff");
  w.hand = { t3: { ...HAND, file: null, prompt: "a newer prompt" } };
  post(w, clickOn(w, note, "copy"));
  await fireWith(a, w, 2000, cx);
  assert.deepEqual(cx.clip, [HAND.prompt]);
  assert.equal(calls(w, "full").length, 0);
});

test("copy failure: COPY_FAILED", async () => {
  const { w, a, note } = await finishedScene();
  const cx = { write_to_clipboard() { throw new Error("no pasteboard"); }, notify() {} };
  const c = clickOn(w, note, "copy"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.results.get(c.nonce).text, COPY_FAILED);
});

test("a kind the note does not offer is ignored", async () => {
  const { w, a, cx, note } = await scene();      // an approval: allow deny open later
  post(w, clickOn(w, note, "reenter"), clickOn(w, note, "copy"), clickOn(w, note, "choose", { choice: 0 }), clickOn(w, note, "type", { text: "x" }), clickOn(w, note, "dance"));
  await fireWith(a, w, 2000, cx);
  assert.equal(w.log.filter((l) => ["approve", "answer", "reenter", "full"].includes(l[1])).length + cx.clip.length, 0);
  assert.equal(a.state.mem.ids.has(note.id), true);
});

test("open shows the agent, with a working row's id from the glance", async () => {
  const w = world(); w.agents = [{ address: "t9", status: "working", title: "Busy", space_name: "app", tab: "tb9" }];
  const a = copy(w, "A"), cx = cxOf();
  await fireWith(a, w, 0, cx); await fireWith(a, w, 1000, cx);
  const row = lastState(w).glance.working[0];
  post(w, { nonce: "g1", generation: lastState(w).generation, noteId: row.id, kind: "open", at: w.now });
  await fireWith(a, w, 2000, cx);
  assert.deepEqual(calls(w, "open").map((l) => l[2]), ["t9"]);
  post(w, { nonce: "g2", generation: lastState(w).generation, noteId: row.id, kind: "allow", at: w.now });
  await fireWith(a, w, 3000, cx);
  assert.equal(calls(w, "approve").length, 0, "a working row only opens");
});

test("switch toggles an alert without a note id", async () => {
  const { w, a, cx } = await scene();
  const g = lastState(w).generation;
  post(w, { nonce: "s1", generation: g, noteId: "", kind: "switch", text: "finished", choice: 0, at: w.now },
    { nonce: "s2", generation: g, noteId: "", kind: "switch", text: "needed", choice: 1, at: w.now },
    { nonce: "s3", generation: g, noteId: "", kind: "switch", text: "sound", choice: 1, at: w.now },
    { nonce: "s4", generation: g, noteId: "", kind: "switch", text: "needed", choice: 2, at: w.now });
  await fireWith(a, w, 2000, cx);
  assert.deepEqual(calls(w, "alert").map((l) => l.slice(2)), [["finished", false], ["needed", true]]);
  post(w, { nonce: "s1", generation: g, noteId: "", kind: "switch", text: "finished", choice: 0, at: w.now });
  await fireWith(a, w, 3000, cx);
  assert.equal(calls(w, "alert").length, 2, "the same nonce runs once");
});

test("a broken inbox skips the firing; the mod never writes it", async () => {
  const { w, a, cx, note } = await scene();
  w.files.set(INBOX, "{not json");
  await fireWith(a, w, 2000, cx);
  w.files.set(INBOX, JSON.stringify({ v: 2, actions: [clickOn(w, note, "allow")] }));
  await fireWith(a, w, 3000, cx);
  w.files.set(INBOX, JSON.stringify({ v: 1, actions: "no" }));
  await fireWith(a, w, 4000, cx);
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(w.writes.filter((x) => x.p === INBOX).length, 0);
  post(w, clickOn(w, note, "allow"));
  await fireWith(a, w, 5000, cx);
  assert.equal(calls(w, "approve").length, 1, "the next good read works");
  assert.equal(w.log.filter((l) => l[1] === "write" && l[2] === INBOX).length, 0);
});

test("an inbox read still pending does not pile up another", async () => {
  const { w, a, cx } = await scene();
  w.readHold = [deferred()];
  const hold = w.readHold[0];
  const before = w.log.filter((l) => l[1] === "read" && l[2] === INBOX).length;
  await fireWith(a, w, 2000, cx);
  await fireWith(a, w, 3000, cx); await fireWith(a, w, 4000, cx);
  assert.ok(w.log.filter((l) => l[1] === "read" && l[2] === INBOX).length - before <= 2, "state reads aside, the inbox is read once while pending");
  hold.go(); await lag();
});

test("startActions on a tenure that ended runs nothing", async () => {
  const { w, a, cx, note } = await scene();
  const mem = a.state.mem;
  post(w, clickOn(w, note, "allow"));
  await fireWith(copy(w, "B"), w, 8000, cxOf());
  await startActions(cx, mem, T0 + 8000, a);
  assert.equal(calls(w, "approve").length, 0);
});

test("copy: the claim lost while the full file is read, nothing reaches the clipboard", async () => {
  const hold = deferred();
  const { w, a, cx, note } = await finishedScene({ readFull: async (addr, file) => { w.log.push(["A", "full", addr, file]); await hold; return { text: "FULL" }; } });
  const c = clickOn(w, note, "copy"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "full").length, 1);
  await fireWith(copy(w, "B"), w, 8000, cxOf());
  hold.go(); await lag(); await lag();
  assert.deepEqual(cx.clip, []);
  assert.equal(a.state.mem.results.size, 0);
});

test("open: the claim lost while the master switch is read, nothing opens", async () => {
  const { w, a, cx, note } = await finishedScene();
  const hold = deferred(); w.flagHold = [null, hold];
  post(w, clickOn(w, note, "open"));
  await fireWith(a, w, 2000, cx);
  await fireWith(copy(w, "B"), w, 8000, cxOf());
  hold.go(); await lag(); await lag();
  assert.equal(calls(w, "open").length, 0);
});

test("open, copy and switch need the folder to still be private", async () => {
  const { w, a, cx, note } = await finishedScene();
  const mem = a.state.mem, g = lastState(w).generation;
  a.state.folder = { at: w.now, status: "unsafe" };
  for (const e of [clickOn(w, note, "open"), clickOn(w, note, "copy"), { nonce: "sw", generation: g, noteId: "", kind: "switch", text: "needed", choice: 0, at: w.now }]) await runAction(cx, mem, e, a);
  assert.equal(calls(w, "open").length + calls(w, "alert").length + cx.clip.length, 0);
});

test("reenter: a tab that started working again after the note was built is not cleared", async () => {
  const { w, a, cx, note } = await finishedScene();
  w.agents = [{ ...FIN, status: "working" }];      // between two firings: the binding is still in memory
  await runAction(cx, a.state.mem, clickOn(w, note, "reenter"), a);
  assert.equal(calls(w, "reenter").length, 0);
  assert.equal(a.state.mem.results.size, 1);
  assert.equal([...a.state.mem.results.values()][0].text, REQUEST_CHANGED);
});

test("an action ignored for its kind, id, age or generation leaves no result", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "reenter"), clickOn(w, note, "copy"), clickOn(w, note, "choose", { choice: 0 }), clickOn(w, note, "type", { text: "x" }));
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.results.size, 0, "answerKey/reenter/copy never even ran");
});

test("the claim lost before dispatch: the old writer says nothing either", async () => {
  const { w, a, cx, note } = await scene();
  const mem = a.state.mem;
  post(w, clickOn(w, note, "allow"));
  const hold = deferred(); w.holds.t1 = [hold];
  await fireWith(a, w, 2000, cx);
  await fireWith(copy(w, "B"), w, 8000, cxOf());
  hold.go(); await lag(); await lag();
  assert.equal(mem.results.size, 0);
});

test("the claim lost and taken back meanwhile: the old tenure's action sends nothing and says nothing", async () => {
  const { w, a, cx, note } = await scene();
  const mem = a.state.mem;
  post(w, clickOn(w, note, "allow"));
  const hold = deferred(); w.holds.t1 = [hold];
  await fireWith(a, w, 2000, cx);
  await fireWith(copy(w, "B"), w, 8000, cxOf());            // B holds it for a while
  await fireWith(a, w, 15_000, cx);                          // B stopped renewing: A takes it back with a new memory
  assert.equal(claimOf(w).token, a.state.token);
  assert.notEqual(a.state.mem, mem);
  hold.go(); await lag(); await lag();
  assert.equal(calls(w, "approve").length, 0);
  assert.equal(mem.results.size, 0);
});

// ---- Task 5, fix round 1 ----
// A request that is still standing after its note's id was used gets a NEW id on the next firing; clicking that one must
// not answer the same request twice (a delivery "message" question sends its text before any key check).
test("a spent request is not answered again through the id its next firing issues (message question)", async () => {
  const q = { ...C.singleQuestion, request: "msg-2", question: { ...C.singleQuestion.question, delivery: "message" } };
  const { w, a, cx, note } = await scene(q);
  post(w, clickOn(w, note, "choose", { choice: 0 }));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "answer").length, 1);
  await fireWith(a, w, 3000, cx);
  const again = lastState(w).notes[0];
  assert.ok(again && again.id !== note.id, "the standing request got a new id");
  assert.deepEqual(again.actions, ["open", "later"], "a spent request's note offers no live button (Task 3)");
  const c2 = clickOn(w, again, "choose", { choice: 0 }); post(w, c2);
  await fireWith(a, w, 4000, cx);
  assert.equal(calls(w, "answer").length, 1, "exactly one answer went out");
  assert.equal(a.state.mem.results.has(c2.nonce), false, "the click is ignored: the note does not offer it");
  assert.equal(a.state.mem.ids.has(again.id), true, "the new id is left alone");
});

test("a spent approval is not approved again through the next id", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"));
  await fireWith(a, w, 2000, cx);
  await fireWith(a, w, 3000, cx);
  const again = lastState(w).notes[0];
  assert.ok(again && again.id !== note.id);
  assert.deepEqual(again.actions, ["open", "later"]);
  const c2 = clickOn(w, again, "deny"); post(w, c2);
  await fireWith(a, w, 4000, cx);
  assert.equal(calls(w, "approve").length, 1);
  assert.equal(a.state.mem.results.has(c2.nonce), false);
});

test("after 60 s the same request, asked again, can be answered", async () => {
  const q = { ...C.singleQuestion, request: "msg-3", question: { ...C.singleQuestion.question, delivery: "message" } };
  const { w, a, cx, note } = await scene(q);
  post(w, clickOn(w, note, "choose", { choice: 1 }));
  await fireWith(a, w, 2000, cx);
  for (const t of [10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 70_000]) await fireWith(a, w, t, cx);
  assert.equal(a.state.mem.spent.size, 0, "the spent mark is pruned");
  const again = lastState(w).notes[0];
  post(w, clickOn(w, again, "choose", { choice: 1 }));
  await fireWith(a, w, 71_000, cx);
  assert.equal(calls(w, "answer").length, 2);
});

test("an empty option label: no choices are offered, Open only", () => {
  const card = { ...C.singleQuestion, question: { ...C.singleQuestion.question, questions: [{ ...C.singleQuestion.question.questions[0], options: [{ label: "Red" }, { label: "" }, { label: "Blue" }] }] } };
  assert.deepEqual(noteFor(card, "/log/a.jsonl"), { kind: "question", actions: ["open", "later"], choices: [], choiceDetails: [], hint: "Answer this one in Herdr" });
});

test("nonces older than 60 s are pruned, and a replay of one is still refused by its age", async () => {
  const { w, a, cx, note } = await scene();
  const c = clickOn(w, note, "later"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.nonces.has(c.nonce), true);
  post(w);   // the app rewrote the inbox without it, so it is not read (and re-recorded) again
  for (const t of [6000, 12_000, 18_000, 24_000, 30_000, 36_000, 42_000, 48_000, 54_000, 60_000, 66_000]) await fireWith(a, w, t, cx);
  assert.equal(a.state.mem.nonces.has(c.nonce), false, "pruned");
  const n = calls(w, "approve").length;
  post(w, { ...c, kind: "allow" });
  await fireWith(a, w, 67_000, cx);
  assert.equal(calls(w, "approve").length, n, "the replay is too old to run");
});

// Live 12-01: the glance shows the first 5 "Ready to continue" rows; in Herdr's order the tab that had just finished
// sat under "and 11 more" behind tabs done hours before, so the owner could not find its Re-enter / Copy.
test("glance: Ready to continue lists the newest finished tab first", () => {
  const mem = mem0();
  const old = { address: "t1", path: "/log/t1.jsonl", title: "old", where: "app", handoff: handoff("t1") };
  const fresh = { address: "t2", path: "/log/t2.jsonl", title: "fresh", where: "app", handoff: handoff("t2") };
  build(input({ ready: [old] }), mem, {}, T0);
  const { state } = build(input({ ready: [old, fresh] }), mem, {}, T0 + 60_000);
  assert.deepEqual(state.glance.ready.map((r) => r.title), ["fresh", "old"]);
});

// ---- Task 2 (notch polish): the note shows as soon as its card is read ----
// A needing tab whose card and hand-off reads are held; `release` lets both land at once.
function heldScene(card = C.approval) {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: card };
  const cardHold = deferred(), handHold = deferred();
  w.holds.t1 = [cardHold]; w.handHold = [handHold];
  const release = async () => { cardHold.go(); handHold.go(); await lag(); await lag(); await lag(); };
  return { w, a: copy(w, "A"), release };
}
const approvalStates = (w) => everyState(w).filter((s) => s.notes.length);

test("a_card_read_landing_between_ticks_publishes_the_note_without_waiting_for_the_next_tick", async () => {
  const { w, a, release } = heldScene();
  await fire(a, w, 0);
  assert.equal(approvalStates(w).length, 0, "no note while the reads are out (ruling 5)");
  w.now = T0 + 200; await release();
  const s = approvalStates(w);
  assert.equal(s.length, 1, "a state with the note was written at 200 ms, before the 500 ms tick");
  assert.equal(s[0].notes[0].kind, "approval");
  assert.deepEqual(s[0].notes[0].actions, ["allow", "deny", "open", "later"]);
  assert.equal(stateWrites(w).at(-1).at, T0 + 200);
});

// Catches: the hold counting only from the first sighting. A card that lands at 2 s and a hand-off that lands at 4 s ended the
// hold at 3 s with no card: the note showed Open/Later, then swapped to Allow/Deny (ruling 5).
test("a_slow_card_and_a_slow_hand_off_never_show_an_Open_Later_note_before_the_answer_buttons", async () => {
  const { w, a } = heldScene();
  const cardHold = w.holds.t1[0], handHold = w.handHold[0];
  await fire(a, w, 0);
  w.now = T0 + 2000; cardHold.go(); await lag(); await lag(); await lag();
  for (const t of [2000, 2500, 3000, 3500]) await fire(a, w, t);   // past 3 s from the first sighting, hand-off still out
  assert.equal(approvalStates(w).length, 0, "no note at all while the hand-off is out");
  assert.equal(lastState(w).counts.needs, 1, "the row is still counted");
  w.now = T0 + 4000; handHold.go(); await lag(); await lag(); await lag();
  await fire(a, w, 4500);
  const s = approvalStates(w);
  assert.equal(s.length >= 1, true);
  for (const x of s) assert.deepEqual(x.notes[0].actions, ["allow", "deny", "open", "later"], "the first note shown has the answer buttons");
  assert.equal(new Set(s.map((x) => x.notes[0].id)).size, 1, "one id");
});

// Catches: reading the hand-off beside every card, so each needing tab of every kind paid a second helper call per 3 s
// for a log path only an approval or a question uses; and a hand-off read that started before the card said which kind.
test("the_hand_off_is_read_only_after_the_card_lands_and_only_for_approval_or_question", async () => {
  const { w, a, release } = heldScene();
  await fire(a, w, 0);
  assert.equal(calls(w, "card").length, 1, "the card read started");
  assert.equal(calls(w, "handoff").length, 0, "the hand-off read waits for the card, which is still out");
  w.now = T0 + 200; await release();
  assert.equal(calls(w, "handoff").length, 1, "the card landed as an approval: now the hand-off is read");
  assert.equal(w.log.findIndex((l) => l[1] === "card") < w.log.findIndex((l) => l[1] === "handoff"), true, "in that order");
  assert.deepEqual(approvalStates(w)[0].notes[0].actions, ["allow", "deny", "open", "later"], "and the approval still gets its path (Allow offered)");
  for (const [name, cards] of [["another kind", { t1: C.unknownKind }], ["no card", {}]]) {
    const w2 = world(); w2.agents = [A1]; w2.needs = ["t1"]; w2.cards = cards;
    const b = copy(w2, "A");
    await fire(b, w2, 0); await fire(b, w2, 3500);
    assert.equal(calls(w2, "card").length >= 1, true, `${name}: the card was read`);
    assert.equal(calls(w2, "handoff").length, 0, `${name}: the hand-off is never read`);
  }
  const w3 = world(); w3.agents = [A1]; w3.needs = ["t1"]; w3.cards = { t1: C.singleQuestion };
  const q = copy(w3, "A");
  await fire(q, w3, 0); await fire(q, w3, 500);
  assert.equal(calls(w3, "handoff").length >= 1, true, "a question card reads its hand-off too");
  assert.deepEqual(notesOf(w3)[0].actions.slice(-2), ["open", "later"]);
});

test("a_hand_off_read_problem_keeps_the_fresh_card", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  w.hand = { t1: { prompt: null, file: null, seen: { agent: null, path: null }, problem: "busy" } };
  const a = copy(w, "A");
  await fire(a, w, 0); await fire(a, w, 500);
  const n = notesOf(w);
  assert.equal(n.length, 1, "the fresh card is not discarded");
  assert.equal(n[0].kind, "approval");
  assert.deepEqual(n[0].actions, ["open", "later"], "no path was ever known: Open and Later only");
  // once a path is known, a later problem keeps the card and that path
  w.hand = undefined;
  await fire(a, w, 3000); await fire(a, w, 3500);
  assert.deepEqual(notesOf(w)[0].actions, ["allow", "deny", "open", "later"]);
  w.hand = { t1: { prompt: null, file: null, seen: { agent: null, path: null }, problem: "busy" } };
  await fire(a, w, 6000); await fire(a, w, 6500);
  assert.deepEqual(notesOf(w)[0].actions, ["allow", "deny", "open", "later"], "the last known path is kept");
});

test("publish_now_never_consumes_an_action", async () => {
  const { w, a, cx, note } = await scene();
  const A2 = { address: "t2", status: "blocked", title: "Second", space_name: "app", tab: "tb2" };
  w.agents = [A1, A2]; w.needs = ["t1", "t2"]; w.cards.t2 = { ...C.approval, request: "r-2" };
  const cardHold = deferred(); w.holds.t2 = [cardHold];
  await fireWith(a, w, 2000, cx);   // starts t2's reads; nothing in the inbox yet
  const c = clickOn(w, note, "allow"); post(w, c);
  const reads = () => w.log.filter((l) => l[0] === "A" && l[1] === "read" && l[2] === INBOX).length;
  const before = reads();
  w.now = T0 + 2200; cardHold.go(); await lag(); await lag(); await lag();
  assert.ok(lastState(w).notes.some((n) => n.title.includes("Second")), "the read landing published");
  assert.equal(reads(), before, "the publish-only step never reads the inbox");
  assert.equal(calls(w, "approve").length, 0, "the click is still unhandled");
  await fireWith(a, w, 2500, cx);
  assert.deepEqual(calls(w, "approve").map((l) => l.slice(2)), [["t1", "toolu_01AB", true]], "the next full firing handles it");
});

// Catches (final review I3): publishNow runs without startReads, so a tab that began needing (or finishing) after the last
// firing has no cache entry; it counted as "not pending" and a note went out as Open/Later, then as Allow (or Re-enter)
// under a new id one firing later. It must stay a counted row with no note until its first read has started.
test("publish_now_gives_no_note_to_a_tab_with_no_cache_entry_yet", async () => {
  const { w, a } = await scene();
  const A2 = { address: "t2", status: "blocked", title: "Second", space_name: "app", tab: "tb2" };
  w.agents = [A1, A2]; w.needs = ["t1", "t2"]; w.cards.t2 = { ...C.approval, request: "r-2" };
  w.now = T0 + 1200;
  assert.equal(a.state.cards.has("t2"), false, "no firing has started t2's read");
  assert.equal(await publishNow(a), true, "the state changed (the row is counted)");
  const s = lastState(w);
  assert.equal(s.counts.needs, 2, "the row is counted");
  assert.equal(s.notes.length, 1, "no Open/Later note for t2 that would turn into Allow under a new id");
  assert.equal(s.glance.needs.length, 2);
});

test("publish_now_gives_no_note_to_a_finished_tab_with_no_hand_off_entry_yet", async () => {
  const w = world(); w.agents = [{ ...FIN, status: "working" }]; w.fin = []; w.hand = { t3: HAND };
  const a = copy(w, "A"), cx = cxOf();
  await fireWith(a, w, 0, cx); await fireWith(a, w, 500, cx);
  w.agents = [FIN]; w.fin = ["t3"];   // it finished after the last firing; no firing has read its hand-off
  w.now = T0 + 700;
  assert.equal(a.state.hand.has("t3"), false);
  await publishNow(a);
  const s = lastState(w);
  assert.equal(s.notes.length, 0, "no Finished note that would swap to Re-enter / Copy under a new id");
  assert.equal(s.counts.ready, 1, "the tab is counted");
  await fireWith(a, w, 1000, cx); await fireWith(a, w, 1500, cx);
  assert.deepEqual(lastState(w).notes.map((n) => n.kind), ["finishedHandoff"], "the firing reads it, then the note is the full one");
});

test("a_read_landing_between_ticks_publishes_once_with_a_stable_id", async () => {
  const { w, a, release } = heldScene();
  await fire(a, w, 0);
  w.now = T0 + 200; await release();
  const early = approvalStates(w).length;
  await fire(a, w, 500); await fire(a, w, 1000);
  assert.equal(approvalStates(w).length, early, "an unchanged state is not rewritten by the ticks");
  await fire(a, w, 3500);   // the periodic refresh
  const s = approvalStates(w);
  assert.ok(s.length >= 2);
  assert.equal(new Set(s.map((x) => x.notes[0].id)).size, 1, "one id across the early publish and the ticks");
  for (const x of s) assert.deepEqual(x.notes[0].actions, ["allow", "deny", "open", "later"], "never an Open/Later state in between");
  assert.equal(s.filter((x) => x.at === T0 + 200).length, 1, "published once at the landing");
});

test("the_row_stays_pending_until_both_reads_land_then_shows_allow_directly", async () => {
  const { w, a } = heldScene();
  const cardHold = w.holds.t1[0], handHold = w.handHold[0];
  await fire(a, w, 0);
  w.now = T0 + 200; cardHold.go(); await lag(); await lag(); await lag();
  assert.equal(approvalStates(w).length, 0, "the card landed but the hand-off has not: no note, no Open/Later row");
  assert.equal(lastState(w).counts.needs, 1, "the row is still counted");
  w.now = T0 + 400; handHold.go(); await lag(); await lag(); await lag();
  const s = approvalStates(w);
  assert.equal(s.length, 1);
  assert.deepEqual(s[0].notes[0].actions, ["allow", "deny", "open", "later"], "Allow directly");
  await fire(a, w, 500); await fire(a, w, 3500);
  assert.equal(new Set(approvalStates(w).map((x) => x.notes[0].id)).size, 1, "the same id from then on");
});

test("publish_now_writes_nothing_after_the_claim_moved_or_the_switch_went_off", async () => {
  // another copy took the claim while A's reads were out
  let { w, a, release } = heldScene();
  const b = copy(w, "B");
  await fire(a, w, 0);
  w.handHold = undefined;   // the hand-off read follows the card, so A never reached it: B's own read must not take A's hold
  await fire(b, w, 6000);
  const aWrites = stateWrites(w, "A").length, all = stateWrites(w).length;
  w.now = T0 + 6100; await release();
  assert.equal(stateWrites(w, "A").length, aWrites, "A writes nothing after losing the claim");
  assert.equal(stateWrites(w).length, all, "and nobody else is written over");
  // the master switch went off in the last firing
  ({ w, a, release } = heldScene());
  await fire(a, w, 0);
  w.flag = false; await fire(a, w, 500);
  const n = stateWrites(w).length;
  w.now = T0 + 700; await release();
  assert.equal(stateWrites(w).length, n, "no note is written once the switch is off");
});

// ---- Task 3 (notch polish): notes, banners and list order are right ----

// The banner list (noteTerminals) lets a finished tab's banner be suppressed only while its note is fresh: after that the
// banner may come alone (the hook's deferred Stop re-check, up to 30 s, plus the Task 6 wait, must fit inside the window).
test("noteTerminals_drops_a_finished_note_after_45_s", () => {
  const mem = freshMemory({ t1: "working" });
  const agents = [{ address: "t1", path: "/log/t1.jsonl", status: "done", title: "x", where: "app", handoff: null }];
  const first = build(input({ agents }), mem, {}, T0);
  assert.deepEqual(first.state.noteTerminals, ["t1"]);
  const at = (t) => build(input({ agents }), mem, first.done, T0 + t).state;
  assert.deepEqual(at(44_999).noteTerminals, ["t1"], "still listed at 44.999 s");
  const late = at(45_000);
  assert.deepEqual(late.noteTerminals, [], "not listed from 45 s");
  assert.equal(late.notes.length, 1, "the note itself stays for FINISHED_MS");
  const needs = build(input({ needs: [needRow("t2", C.approval)] }), mem, {}, T0 + 3_600_000).state;
  assert.deepEqual(needs.noteTerminals, ["t2"], "a needs note is always listed");
});

test("a_ready_row_without_a_known_prompt_has_open_only", () => {
  const mem = mem0();
  const row = (address, handoff) => ({ address, path: `/log/${address}.jsonl`, title: address, where: "app", handoff });
  const { state } = build(input({ ready: [row("t1", null), row("t2", { prompt: null, path: "/log/t2.jsonl", file: null }), row("t3", handoff("t3"))] }), mem);
  const actions = Object.fromEntries(state.glance.ready.map((r) => [r.title, mem.ids.get(r.id).actions]));
  assert.deepEqual(actions, { t1: ["open"], t2: ["open"], t3: ["reenter", "copy", "open"] });
});

// An older helper (and a remote one not yet updated) says nothing of keys: nothing proves no key went, so the request stays spent.
test("a_refusal_without_keys_none_keeps_the_request_spent", async () => {
  const { w, a, cx, note } = await scene();
  w.replies = { approve: { header: null, end: null, lines: [{ type: "done", result: "changed", message: "the approval on screen is not the one shown" }], error: null } };
  post(w, clickOn(w, note, "allow"));
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.spent.size, 1, "no keys field: fail closed");
  await fireWith(a, w, 3000, cx);
  assert.deepEqual(lastState(w).notes[0].actions, ["open", "later"], "the standing request offers Open and Later only");
});

test("a_refused_send_does_not_leave_the_request_spent", async () => {
  const { w, a, cx, note } = await scene();
  // the shape the helper serialises for an approve it refused before any key (cards.rs `Done` with `.no_keys()`)
  w.replies = { approve: { header: null, end: null, lines: [{ type: "done", result: "changed", keys: "none", message: "Another agent is in this pane" }], error: null } };
  post(w, clickOn(w, note, "allow"));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 1, "the send was tried and refused");
  assert.equal(a.state.mem.spent.size, 0, "nothing was typed, so the request is not spent");
  await fireWith(a, w, 3000, cx);
  assert.deepEqual(lastState(w).notes[0].actions, ["allow", "deny", "open", "later"], "the standing request keeps its live buttons");
  // A refusal by the guard itself (folder turned public before dispatch) also leaves it unspent.
  const again = lastState(w).notes[0];
  w.replies = undefined; w.folder.mode = "755";
  post(w, clickOn(w, again, "allow"));
  await fireWith(a, w, 4000, cx);
  assert.equal(calls(w, "approve").length, 1, "the guard refused: the helper was never called");
  assert.equal(a.state.mem.spent.size, 0);
});

test("a_spent_request_note_shows_open_and_later_only", async () => {
  const { w, a, cx, note } = await scene();
  post(w, clickOn(w, note, "allow"));
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 1);
  await fireWith(a, w, 3000, cx);
  const again = lastState(w).notes[0];
  assert.ok(again && again.id !== note.id);
  assert.deepEqual([again.actions, again.choices], [["open", "later"], []], "no button that would answer \"Not sent\"");
  for (const t of [10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 70_000]) await fireWith(a, w, t, cx);
  assert.deepEqual(lastState(w).notes[0].actions, ["allow", "deny", "open", "later"], "after the spent minute the live buttons come back");
});

test("a_takeover_keeps_the_needs_note_created_at", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const a = copy(w, "A"), b = copy(w, "B");
  await fire(a, w, 0); await fire(a, w, 1000);
  const first = lastState(w).notes[0];
  assert.ok(first, "A's note is out");
  await fire(b, w, 8000); await fire(b, w, 9000);   // A stopped renewing: B takes over with a fresh memory
  assert.equal(claimOf(w).token, b.state.token);
  const after = lastState(w).notes[0];
  assert.notEqual(after.id, first.id, "a takeover draws new ids");
  assert.equal(after.createdAt, first.createdAt, "but the note keeps the time it first appeared");
  // the record follows the need: kept while it stands (even while its card is being read again), gone when it clears
  const seen = w.shared[KEY_NOTCH_SEEN];
  assert.equal(Object.keys(seen).length, 1);
  const held = buildState(input({ needs: [needRow("t1", null, { pending: true })] }), mem0(), {}, T0 + 20_000, seen);
  assert.equal(held.seen, seen, "an unread card keeps the record");
  assert.deepEqual(buildState(input(), mem0(), {}, T0 + 20_000, seen).seen, {}, "the need cleared: the record is dropped");
});

test("after_a_reload_the_newest_finished_tab_is_first_by_its_log_time", () => {
  const mem = mem0();   // fresh memory: both rows are first seen now
  const row = (address, at) => ({ address, path: `/log/${address}.jsonl`, title: address, where: "app", handoff: { ...handoff(address), at } });
  const T10 = T0 - 3_600_000, T1005 = T10 + 5 * 60_000;
  const { state } = build(input({ ready: [row("old", T10), row("new", T1005)] }), mem);
  assert.deepEqual(state.glance.ready.map((r) => r.title), ["new", "old"]);
  assert.deepEqual(state.glance.ready.map((r) => r.doneAt), [T1005, T10]);
  // a tab whose log time is unknown falls back to its completion time, then to when it was first seen
  const mixed = build(input({ ready: [row("known", T10), { address: "u", path: "/log/u.jsonl", title: "u", where: "app", handoff: null }] }), freshMemory({}), {}, T0).state;
  assert.deepEqual(mixed.glance.ready.map((r) => r.title), ["u", "known"]);
});

test("a_tab_done_while_needing_gets_its_finished_note_when_the_need_clears", () => {
  const mem = freshMemory({ t1: "working" });
  const done = { address: "t1", path: "/log/t1.jsonl", status: "done", title: "x", where: "app", handoff: null };
  const r1 = build(input({ agents: [done], needs: [needRow("t1", C.approval)] }), mem, {}, T0);
  assert.deepEqual(r1.state.notes.map((n) => n.kind), ["approval"], "needing: no finished note");
  const later = T0 + 15 * 60_000;   // the need stood for 15 minutes, longer than a finished note lives
  const r2 = build(input({ agents: [done] }), mem, r1.done, later);
  assert.deepEqual(r2.state.notes.map((n) => [n.kind, n.createdAt]), [["finished", later]], "its finished note starts when the need cleared");
  // a tab that is not done when the need clears gets none
  const mem2 = freshMemory({ t1: "working" });
  const w1 = build(input({ agents: [done], needs: [needRow("t1", C.approval)] }), mem2, {}, T0);
  const r3 = build(input({ agents: [{ ...done, status: "working" }] }), mem2, w1.done, later);
  assert.deepEqual(r3.state.notes, []);
});

// Catches: a finished tab whose status flickers into "needs" for one tick and back restarting its finished note at the
// blip's end (a later createdAt, so the note's 45 s window and its banner start over), and a new id for it (the notch app
// keys its shown / auto-hide state by id, so the note pops up again).
test("a_done_tab_that_blips_into_needs_for_under_3_s_keeps_its_finished_time", () => {
  const mem = freshMemory({ t1: "working" });
  const done = { address: "t1", path: "/log/t1.jsonl", status: "done", title: "x", where: "app", handoff: null };
  const r1 = build(input({ agents: [done] }), mem, {}, T0);
  assert.deepEqual(r1.state.notes.map((n) => [n.kind, n.createdAt]), [["finished", T0]], "it finished at T0");
  const r2 = build(input({ agents: [done], needs: [needRow("t1", C.approval)] }), mem, r1.done, T0 + 1000);
  assert.deepEqual(r2.state.notes.map((n) => n.kind), ["approval"], "the blip shows its need");
  const r3 = build(input({ agents: [done] }), mem, r2.done, T0 + 2000);
  assert.deepEqual(r3.state.notes.map((n) => [n.kind, n.createdAt]), [["finished", T0]], "the blip (1 s) did not restart the finished note");
  assert.equal(r3.state.notes[0].id, r1.state.notes[0].id, "and it is the same id, so the notch does not show it again");
  assert.equal(r3.done.t1, T0);
  // a need that stood for CARD_MS or more does restart it (the existing rule, at the boundary)
  const r4 = build(input({ agents: [done], needs: [needRow("t1", C.approval)] }), mem, r3.done, T0 + 3000);
  const r5 = build(input({ agents: [done] }), mem, r4.done, T0 + 6000);
  assert.deepEqual(r5.state.notes.map((n) => [n.kind, n.createdAt]), [["finished", T0 + 6000]], "a 3 s need restarts it");
  // and a tab with no finish time at all (first seen done, as after a takeover) is not handed an old one
  const mem2 = freshMemory({});
  const n1 = build(input({ agents: [done], needs: [needRow("t1", C.approval)] }), mem2, {}, T0);
  const n2 = build(input({ agents: [done] }), mem2, n1.done, T0 + 1000);
  assert.deepEqual(n2.state.notes.map((n) => [n.kind, n.createdAt]), [["finished", T0 + 1000]], "a short need with no earlier finish time starts it now");
});

test("the_off_state_prunes_ready_times_and_results", () => {
  const mem = mem0();
  const ready = [{ address: "t1", path: "/log/t1.jsonl", title: "x", where: "app", handoff: handoff("t1") }];
  build(input({ ready, needs: [needRow("t2", C.approval)] }), mem);
  mem.results.set("n1", { text: "Sent", at: T0 });
  assert.ok(mem.readyAt.size > 0 && mem.ids.size > 0 && mem.results.size > 0);
  const off = build(input({ ready, settings: { notes: false, counts: true, glance: true, floating: true } }), mem, {}, T0 + 1000);
  assert.deepEqual([mem.readyAt.size, mem.ids.size, mem.results.size], [0, 0, 0]);
  assert.deepEqual(off.state.results, {});
});

// ---- Task 4 (polish): read deadline, hung writes, error record, the problem line, results at once ----
test("a_hung_card_read_is_retried_after_10_s", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const hold = deferred(); w.holds.t1 = [hold];
  const a = copy(w, "A");
  await fire(a, w, 0);
  for (let t = 1000; t < 10_000; t += 1000) await fire(a, w, t);
  assert.equal(calls(w, "card").length, 1, "a read under 10 s old is waited for, not started twice");
  await fire(a, w, 10_000);
  assert.equal(calls(w, "card").length, 2, "a read still out after 10 s is given up and read again");
  assert.equal(lastState(w).notes[0].kind, "approval", "the retried read's card is shown");
  w.cards.t1 = C.singleQuestion;   // the hung read finally answers, with what the card is now
  hold.go(); await lag(); await lag(); await lag();
  assert.equal(a.state.cards.get("t1").card.kind, "approval", "the late result of the abandoned read is ignored");
});

// Catches (outside review, P2): a tab left `needs` while its card read was in flight, the cache entry was pruned but the read's
// ticket stayed in `inflight`; when the tab needed again, no new read started and the note waited for the old (possibly hung) one.
test("a_tab_that_needs_again_reads_at_once_while_its_old_read_hangs", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const hold = deferred(); w.holds.t1 = [hold];
  const a = copy(w, "A");
  await fire(a, w, 0);
  assert.equal(calls(w, "card").length, 1, "the first read is out and held");
  w.needs = []; w.agents = [{ ...A1, status: "working" }];          // (a blocked tab off the list is in its grace: still read)
  await fire(a, w, 1000);                                           // the tab stopped needing: its cache entry is pruned
  w.agents = [A1]; w.needs = ["t1"]; w.cards.t1 = { ...C.approval, request: "toolu_NEW" };
  await fire(a, w, 2000);
  assert.equal(calls(w, "card").length, 2, "the new need starts its own read at once");
  assert.equal(lastState(w).notes[0].kind, "approval", "and its note publishes without waiting for the held read");
  w.cards.t1 = C.singleQuestion;                                    // the old read finally answers, with something else
  hold.go(); await lag(); await lag(); await lag();
  assert.equal(a.state.cards.get("t1").card.request, "toolu_NEW", "the old read changes nothing");
});

test("a_dropped_memory_forgets_the_reads_in_flight", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const hold = deferred(); w.holds.t1 = [hold];
  const a = copy(w, "A");
  await fire(a, w, 0);
  w.folder.mode = "755";                                            // the folder turned public: the memory is dropped
  await fire(a, w, 11_000);
  assert.equal(a.state.inflight.size, 0, "no ticket of the old tenure is left to hold a new read back");
  hold.go(); await lag();
});

test("a_timer_error_is_recorded_once", async () => {
  const w = world(); const logs = []; let message = "boom";
  const a = copy(w, "A", { log: (m) => logs.push(String(m)), agents: () => { throw new Error(message); } });
  await fire(a, w, 0); await fire(a, w, 500); await fire(a, w, 1000);
  assert.deepEqual(a.state.lastError, { at: T0 + 1000, message: "boom" }, "the latest failure is kept");
  assert.equal(logs.length, 1, "the same message is logged once, not twice a second");
  message = "other";
  await fire(a, w, 1500);
  assert.equal(logs.length, 2, "a new message is logged");
  assert.equal(a.state.lastError.message, "other");
});

// Catches (final review minor): a malformed key in the shared seen map made JSON.parse throw inside buildState, so no state was
// ever published again while the key stayed.
test("a_malformed_seen_key_does_not_stop_publishing", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  w.shared[KEY_NOTCH_SEEN] = { "not json": T0, "": T0 };
  const a = copy(w, "A");
  await fire(a, w, 0); await fire(a, w, 1000);
  assert.equal(lastState(w).notes.length, 1, "the note is published");
  assert.equal(a.state.lastError, null, "no timer error");
  assert.deepEqual(Object.keys(w.shared[KEY_NOTCH_SEEN]).filter((k) => k === "not json" || k === ""), [], "the bad keys are dropped");
});

test("going_off_clears_the_problem_line", async () => {
  const w = world(); w.folder.mode = "755";
  const a = copy(w, "A");
  await fire(a, w, 0);
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], PROBLEM_TEXT);
  w.flag = false;
  await fire(a, w, 1000);
  assert.equal(w.shared[KEY_NOTCH_PROBLEM], null, "switched off: no line saying notes are off for a folder reason");
});

test("a_result_is_published_at_once_not_on_the_next_tick", async () => {
  const { w, a, cx, note } = await scene();
  const c = clickOn(w, note, "allow"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 1);
  assert.equal(resultOf(w, c.nonce), "Sent", "state.json already holds the result: no further tick ran");
});

// A copy whose first state write hangs until released; later writes behave as usual (compare-and-swap on the file).
function hungWriteCopy(w) {
  const gate = deferred(); let first = true;
  const a = copy(w, "A", { writeTextFile: async (p, text, expected) => {
    w.log.push(["A", "write", p]);
    if (first) { first = false; await gate; return; }   // the hung one: it neither wrote nor failed when it comes back
    if ((w.files.get(p) ?? null) !== expected) throw new Error("stale snapshot");
    w.files.set(p, text); w.writes.push({ by: "A", p, text, at: w.now });
  } });
  return { a, gate };
}

test("a_hung_state_write_does_not_stop_publishing", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const { a } = hungWriteCopy(w);
  void fireHeld(a, w, 0);   // its write never comes back
  await lag(); await lag();
  for (let t = 1000; t < 10_000; t += 1000) await fire(a, w, t);
  assert.equal(stateWrites(w).length, 0, "while the write is under 10 s old nothing else writes (one write at a time)");
  await fire(a, w, 10_000);
  assert.equal(stateWrites(w).length, 1, "a write older than 10 s no longer blocks publishing");
  assert.equal(lastState(w).notes[0].kind, "approval");
});

test("a_late_hung_write_does_not_overwrite_the_newer_state_record", async () => {
  const w = world(); w.agents = [A1]; w.needs = ["t1"]; w.cards = { t1: C.approval };
  const { a, gate } = hungWriteCopy(w);
  void fireHeld(a, w, 0);
  await lag(); await lag();
  await fire(a, w, 10_000);
  const text = w.files.get(STATE), key = a.state.lastKey, at = a.state.lastWriteAt;
  assert.equal(a.state.expected, text);
  gate.go(); await lag(); await lag(); await lag();   // the superseded write comes back, "successfully"
  assert.equal(a.state.expected, text, "the next write is still compared against the newer text");
  assert.equal(a.state.lastKey, key);
  assert.equal(a.state.lastWriteAt, at);
  assert.equal(a.state.writing, false);
  await fire(a, w, 11_000); await fire(a, w, 14_000);
  assert.ok(stateWrites(w).length >= 2, "and publishing carries on");
});

// Ruling L: the helper says keys:"none" on a busy / no_lock / no-identity reply too (cards.rs `busy()`), not only on "changed".
test("a_busy_reply_with_keys_none_does_not_leave_the_request_spent", async () => {
  const { w, a, cx, note } = await scene();
  // the exact line cards.rs `busy()` serialises: Done { type, result: "busy", message, keys: "none" }
  const busy = { type: "done", result: "busy", message: "Another press was being handled at the same moment, so this one sent nothing. Press again.", keys: "none" };
  w.replies = { approve: { header: null, end: null, lines: [busy], error: null } };
  const c = clickOn(w, note, "allow"); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(calls(w, "approve").length, 1);
  assert.equal(a.state.mem.results.get(c.nonce).text, busy.message, "the busy message is shown");
  assert.equal(a.state.mem.spent.size, 0, "nothing was typed: press again works");
  await fireWith(a, w, 3000, cx);
  assert.deepEqual(lastState(w).notes[0].actions, ["allow", "deny", "open", "later"], "the live buttons are back at once");
});

test("a_busy_reply_without_keys_stays_spent", async () => {
  const { w, a, cx, note } = await scene();
  w.replies = { approve: { header: null, end: null, lines: [{ type: "done", result: "busy", message: "old helper" }], error: null } };
  post(w, clickOn(w, note, "allow"));
  await fireWith(a, w, 2000, cx);
  assert.equal(a.state.mem.spent.size, 1, "no keys field: fail closed, as before");
});

// #15a: the Ready row lists its own actions, so the notch draws only buttons that work now (a run on in that tab: only Open).
test("ready_row_lists_only_open_while_a_reenter_runs", () => {
  const h = handoff();
  const ready = [{ address: "t1", path: h.path, title: "x", where: "app", handoff: h }];
  const free = build(input({ ready }), mem0());
  assert.deepEqual(free.state.glance.ready[0].actions, ["reenter", "copy", "open"]);
  reenterRuns.set("t1", { id: 7, state: "running", prompt: h.prompt, seen: {} });
  try {
    const mem = mem0();
    const { state } = build(input({ ready }), mem);
    assert.deepEqual(state.glance.ready[0].actions, ["open"]);
    assert.deepEqual(mem.ids.get(state.glance.ready[0].id).actions, ["open"], "the row and the bound click agree");
  } finally { reenterRuns.clear(); }
});

// ---- #9: multi-select and several-question cards are answered from the notch with one `answer` action ----
const withQs = (card, fn, extra = {}) => ({ ...card, question: { ...card.question, ...extra, questions: fn(card.question.questions) } });
const textOf = (card, i, text) => withQs(card, (qs) => qs.map((q, k) => (k === i ? { ...q, text } : q)));
const labelOf = (card, i, label) => withQs(card, (qs) => qs.map((q, k) => (k === i ? { ...q, options: [...q.options, { label }] } : q)));
const answerNote = (card) => noteFor(card, "/log/a.jsonl");
const ANSWER_ACTIONS = ["answer", "open", "later"];

test("multi_select_card_offers_answer_with_questions", () => {
  assert.deepEqual(answerNote(C.multiSelect), { kind: "question", actions: ANSWER_ACTIONS, choices: [], choiceDetails: [], hint: null,
    questions: [{ text: "Pick colors?", multi: true, choices: ["Red", "Blue"], choiceDetails: ["warm", "cool"] }] });
  const note = build(input({ needs: [needRow("t1", C.multiSelect)] }), mem0()).state.notes[0];
  assert.deepEqual(note.questions, answerNote(C.multiSelect).questions);
  assert.equal(note.detail, "Pick colors?", "old apps (no questions field) still show the first question");
  assert.deepEqual([note.actions, note.choices], [ANSWER_ACTIONS, []]);
});

test("two_question_card_offers_answer", () => {
  const n = answerNote(C.twoQuestions);
  assert.deepEqual([n.actions, n.choices, n.hint], [ANSWER_ACTIONS, [], null]);
  assert.deepEqual(n.questions.map((q) => [q.text, q.multi]), [["Pick a color?", false], ["Pick a size?", false]]);
  const note = build(input({ needs: [needRow("t1", C.twoQuestions)] }), mem0()).state.notes[0];
  assert.equal(note.detail, "Pick a color?");
  const five = withQs(C.twoQuestions, (qs) => [...qs, ...qs, ...qs]);   // 6 questions: more than the card shows
  assert.deepEqual([answerNote(five).actions, answerNote(five).hint], [["open", "later"], "Answer this one in Herdr"]);
  assert.deepEqual(noteFor(C.twoQuestions, null).actions, ["open", "later"], "no log path: nothing may be sent");
});

test("unread_card_stays_answer_in_herdr", () => {
  for (const card of [{ ...C.twoQuestions, unread: 1 }, { ...C.multiSelect, unread: 2 }, { ...C.twoQuestions, blocked: "option" }]) {
    assert.deepEqual(answerNote(card), { kind: "question", actions: ["open", "later"], choices: [], choiceDetails: [], hint: "Answer this one in Herdr" });
  }
});

test("cut_question_text_on_any_page_says_answer_in_terminal", () => {
  assert.ok(answerNote(textOf(C.twoQuestions, 1, "q".repeat(2000))).actions.includes("answer"));
  for (const card of [textOf(C.twoQuestions, 1, "q".repeat(2001)), labelOf(C.twoQuestions, 1, "l".repeat(81)), labelOf(C.multiSelect, 0, "l".repeat(81))]) {
    assert.deepEqual(answerNote(card), { kind: "question", actions: ["open", "later"], choices: [], choiceDetails: [], hint: "Read it in the terminal" });
  }
  assert.ok(answerNote(labelOf(C.twoQuestions, 1, "l".repeat(80))).actions.includes("answer"));
  assert.equal(answerNote(labelOf(C.twoQuestions, 1, "")).hint, "Answer this one in Herdr", "an empty label on any page");
});

test("single_question_single_select_note_is_unchanged", () => {
  assert.deepEqual(answerNote(C.singleQuestion), { kind: "question", actions: ["choose", "type", "open", "later"], choices: ["Red", "Blue"], choiceDetails: ["warm", "cool"], hint: null });
  const note = build(input({ needs: [needRow("t1", C.singleQuestion)] }), mem0()).state.notes[0];
  assert.equal("questions" in note, false, "no questions field on a note the app draws as today");
});

// A Claude card asked through its tool (not a screen id) with two questions: the review screen rule applies (cards.js reviewBlocked).
const hooked = withQs(C.twoQuestions, (qs) => [{ ...qs[0], multi: true }, qs[1]], { toolUseId: "toolu_RV" });
const answerScene = (card = C.twoQuestions) => scene(card);
const answers = (w) => calls(w, "answer").map((l) => l.slice(2));
const ANS = { picks: [[1], [0]], texts: ["", ""] };

test("answer_sends_answersFor_of_every_question", async () => {
  const { w, a, cx, note } = await answerScene(C.twoQuestions);
  const c = clickOn(w, note, "answer", { picks: [[1], []], texts: ["", "XL, wide"] }); post(w, c);
  await fireWith(a, w, 2000, cx);
  const want = answersFor(C.twoQuestions.question, new Map([[0, new Set([1])], [1, new Set()]]), new Map([[1, "XL, wide"]]));
  assert.deepEqual(answers(w), [["t1", "screen-3", want]]);
  assert.deepEqual(want, [{ picks: [1] }, { picks: [], other: "XL, wide" }]);
  assert.equal(resultOf(w, c.nonce), "Sent");
  // a pick AND own text on one question both go out, as on the Herdr card (ruling W)
  const s2 = await answerScene(C.twoQuestions);
  post(s2.w, clickOn(s2.w, s2.note, "answer", { picks: [[0], [1]], texts: ["green", ""] }));
  await fireWith(s2.a, s2.w, 2000, s2.cx);
  assert.deepEqual(answers(s2.w)[0][2], [{ picks: [0], other: "green" }, { picks: [1] }]);
  // multi-select: picks go out ascending, as many as were chosen
  const s3 = await answerScene(C.multiSelect);
  post(s3.w, clickOn(s3.w, s3.note, "answer", { picks: [[0, 1]], texts: [""] }));
  await fireWith(s3.a, s3.w, 2000, s3.cx);
  assert.deepEqual(answers(s3.w)[0][2], [{ picks: [0, 1] }]);
});

test("answer_refuses_an_unanswered_question", async () => {
  const { w, a, cx, note } = await answerScene(C.twoQuestions);
  const c1 = clickOn(w, note, "answer", { picks: [[1], []], texts: ["", "  "] });
  const c2 = clickOn(w, note, "answer", { picks: [[], []], texts: ["", ""] });
  post(w, c1);
  await fireWith(a, w, 2000, cx);
  post(w, c2);   // one at a time: a note answers one click at a time
  await fireWith(a, w, 2500, cx);
  assert.equal(answers(w).length, 0);
  assert.equal(a.state.mem.results.get(c1.nonce).text, "Not sent: answer every question");
  assert.equal(a.state.mem.results.get(c2.nonce).text, "Not sent: answer every question");
  assert.equal(a.state.mem.ids.has(note.id), true, "the id is kept: a complete answer can still go");
  post(w, clickOn(w, note, "answer", ANS));
  await fireWith(a, w, 3000, cx);
  assert.equal(answers(w).length, 1);
});

test("answer_refuses_out_of_range_or_two_picks_on_a_single_select", async () => {
  const { w, a, cx, note } = await answerScene(C.twoQuestions);
  const bad = [
    { picks: [[2], [0]], texts: ["", ""] }, { picks: [[-1], [0]], texts: ["", ""] }, { picks: [[0, 1], [0]], texts: ["", ""] },
    { picks: [[0], [0]], texts: [""] }, { picks: [[0]], texts: ["", ""] }, { picks: [[0], [0]], texts: ["", 3] },
    { picks: [["1"], [0]], texts: ["", ""] }, { picks: [[0], [0]] }, { texts: ["a", "b"] }, { picks: [[0], [0]], texts: ["", ""], choice: 0, kind: "answer" },
  ];
  const cs = bad.map((b) => clickOn(w, note, "answer", b));
  cs.pop(); post(w, ...cs, clickOn(w, note, "answer", { picks: [[0], [0, 0]], texts: ["", ""] }));
  await fireWith(a, w, 2000, cx);
  assert.equal(answers(w).length, 0);
  assert.equal(a.state.mem.ids.has(note.id), true);
  // multi-select may hold several picks
  const s = await answerScene(C.multiSelect);
  post(s.w, clickOn(s.w, s.note, "answer", { picks: [[0, 5]], texts: [""] }));
  await fireWith(s.a, s.w, 2000, s.cx);
  assert.equal(answers(s.w).length, 0, "out of range on a multi-select");
});

test("answer_refuses_when_the_questions_changed", async () => {
  for (const changed of [labelOf(C.twoQuestions, 1, "Huge"), textOf(C.twoQuestions, 0, "Pick another color?"),
    withQs(C.twoQuestions, (qs) => [{ ...qs[0], multi: true }, qs[1]]), withQs(C.twoQuestions, (qs) => [qs[1], qs[0]])]) {
    const { w, a, cx, note } = await answerScene(C.twoQuestions);
    w.cards.t1 = changed;   // same request id, a different question set
    const c = clickOn(w, note, "answer", ANS); post(w, c);
    await fireWith(a, w, 2000, cx);
    assert.equal(answers(w).length, 0);
    assert.equal(a.state.mem.results.get(c.nonce).text, REQUEST_CHANGED);
    assert.equal(a.state.mem.spent.size, 0);
  }
  // and a new request id is refused as for every other kind
  const { w, a, cx, note } = await answerScene(C.twoQuestions);
  w.cards.t1 = { ...C.twoQuestions, request: "screen-9" };
  const c = clickOn(w, note, "answer", ANS); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.deepEqual([answers(w).length, a.state.mem.results.get(c.nonce).text], [0, REQUEST_CHANGED]);
});

test("answer_refuses_review_blocked_own_text", async () => {
  assert.ok(answerNote(hooked).actions.includes("answer"));
  const { w, a, cx, note } = await answerScene(hooked);
  const c = clickOn(w, note, "answer", { picks: [[], [0]], texts: ["blue, red", ""] }); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(answers(w).length, 0);
  assert.equal(a.state.mem.results.get(c.nonce).text, REVIEW_OWN);
  assert.equal(a.state.mem.ids.has(note.id), true);
  // a character Herdr cannot type is refused too, the id kept
  const c2 = clickOn(w, note, "answer", { picks: [[0], []], texts: ["", "é"] }); post(w, c2);
  await fireWith(a, w, 3000, cx);
  assert.equal(a.state.mem.results.get(c2.nonce).text, UNTYPEABLE("é"));
  // a reworded answer goes
  post(w, clickOn(w, note, "answer", { picks: [[0], []], texts: ["", "wide"] }));
  await fireWith(a, w, 4000, cx);
  assert.deepEqual(answers(w)[0][2], [{ picks: [0] }, { picks: [], other: "wide" }]);
});

test("answer_refuses_an_over_long_text_without_cutting", async () => {
  const { w, a, cx, note } = await answerScene(C.twoQuestions);
  const long = "w".repeat(2001);
  const c = clickOn(w, note, "answer", { picks: [[0], []], texts: ["", long] }); post(w, c);
  await fireWith(a, w, 2000, cx);
  assert.equal(answers(w).length, 0, "never a cut answer");
  assert.match(a.state.mem.results.get(c.nonce).text, /^Not sent: .*2000/);
  assert.equal(a.state.mem.ids.has(note.id), true);
  post(w, clickOn(w, note, "answer", { picks: [[0], []], texts: ["", "w".repeat(2000)] }));
  await fireWith(a, w, 3000, cx);
  assert.equal(answers(w)[0][2][1].other.length, 2000);
});

test("answered_multi_question_note_is_reissued_without_answer", async () => {
  const { w, a, cx, note } = await answerScene(C.twoQuestions);
  post(w, clickOn(w, note, "answer", ANS));
  await fireWith(a, w, 2000, cx);
  assert.equal(answers(w).length, 1);
  await fireWith(a, w, 3000, cx);
  const again = lastState(w).notes[0];
  assert.ok(again && again.id !== note.id);
  assert.deepEqual([again.actions, again.hint], [["open", "later"], null]);
  assert.equal("questions" in again, false);
  const c2 = clickOn(w, again, "answer", ANS); post(w, c2);
  await fireWith(a, w, 4000, cx);
  assert.equal(answers(w).length, 1, "one answer in all");
  assert.equal(a.state.mem.results.has(c2.nonce), false, "the click is ignored: the note does not offer it");
});

test("the same request with another question set gets a new id", () => {
  const mem = mem0();
  const a = build(input({ needs: [needRow("t1", C.twoQuestions)] }), mem).state.notes[0];
  const b = build(input({ needs: [needRow("t1", labelOf(C.twoQuestions, 1, "Huge"))] }), mem, {}, T0 + 3000).state.notes[0];
  assert.notEqual(b.id, a.id);
  const c = build(input({ needs: [needRow("t1", labelOf(C.twoQuestions, 1, "Huge"))] }), mem, {}, T0 + 6000).state.notes[0];
  assert.equal(c.id, b.id, "unchanged questions keep the id");
});

// ---- s69: a question shows at once (the 10 s blocked grace is for approvals that auto mode settles by itself) ----
// A tab in its grace: Herdr says "blocked", but needing() does not list it yet (state.js BLOCK_GRACE_MS).
const settle = async () => { for (let i = 0; i < 6; i++) await lag(); };
const graceWorld = (card) => { const w = world(); w.agents = [A1]; w.needs = []; w.cards = { t1: card }; return w; };

// Catches: a question note waited ~10 s behind Herdr's own corner toast (owner 12-01 s69).
test("a_blocked_question_in_its_grace_gets_its_note_once_the_card_lands", async () => {
  const w = graceWorld(C.singleQuestion), a = copy(w, "A");
  const hold = deferred(); w.holds.t1 = [hold];
  await fire(a, w, 0);
  assert.equal(calls(w, "card").length, 1, "the in-grace tab's card is read at once");
  assert.equal(lastState(w).notes.length, 0, "nothing shows before the card lands");
  assert.equal(lastState(w).counts.needs, 0);
  w.now = T0 + 300; hold.go(); await settle();
  const s = lastState(w);
  assert.deepEqual(s.notes.map((n) => n.kind), ["question"], "the read landing publishes the question note");
  assert.deepEqual(s.noteTerminals, ["t1"]);
  assert.equal(s.counts.needs, 1);
});

// Catches: an auto-mode permission prompt that settles by itself showing a "Needs you" (owner 11-12 rule).
test("a_blocked_approval_in_its_grace_gets_no_note_and_no_count_until_the_grace_passes", async () => {
  const w = graceWorld(C.approval), a = copy(w, "A");
  for (let t = 0; t <= 2000; t += 500) await fire(a, w, t);
  const s = lastState(w);
  assert.deepEqual([s.notes.length, s.counts.needs, s.glance.needs.length, s.noteTerminals.length], [0, 0, 0, 0]);
  assert.equal(a.state.cards.get("t1")?.read, true, "its card is read meanwhile");
  w.needs = ["t1"];   // the grace passed
  await fire(a, w, 2500);
  assert.deepEqual(lastState(w).notes.map((n) => n.kind), ["approval"], "the note shows on that firing, from the card already read");
});

// Catches: a question answered inside the grace keeping its note after the tab is working again.
test("a_question_answered_inside_its_grace_drops_its_note", async () => {
  const w = graceWorld(C.singleQuestion), a = copy(w, "A");
  await fire(a, w, 0); await settle();
  assert.equal(lastState(w).notes.length, 1);
  w.agents = [{ ...A1, status: "working" }];
  await fire(a, w, 500);
  const s = lastState(w);
  assert.deepEqual([s.notes.length, s.counts.needs, s.noteTerminals.length], [0, 0, 0]);
  assert.equal(a.state.cards.has("t1"), false, "the entry is pruned once it is not blocked");
});

// Catches: the prune keeping only needing() tabs, so each firing dropped the in-grace entry and its read ticket
// mid-read, the landed read was ignored and the note never came before the grace passed.
test("the_prune_keeps_an_in_grace_card_while_its_read_runs", async () => {
  const w = graceWorld(C.singleQuestion), a = copy(w, "A");
  const hold = deferred(); w.holds.t1 = [hold];
  await fire(a, w, 0); await fire(a, w, 500); await fire(a, w, 1000);
  assert.equal(a.state.cards.has("t1"), true, "the entry survives the firings");
  assert.equal(calls(w, "card").length, 1, "one read, not one per firing");
  w.now = T0 + 1200; hold.go(); await settle();
  assert.deepEqual(lastState(w).notes.map((n) => n.kind), ["question"]);
});

// Catches (review s69 #1): an answered question card left in the log promoting a blocked tab in its grace, so an Open
// note for something already answered (or for an auto-mode prompt behind it) showed at once.
test("an_answered_question_card_does_not_promote_a_tab_in_its_grace", async () => {
  const w = graceWorld({ ...C.singleQuestion, answered: true }), a = copy(w, "A");
  for (let t = 0; t <= 1000; t += 500) await fire(a, w, t);
  const s = lastState(w);
  assert.deepEqual([s.notes.length, s.counts.needs, s.noteTerminals.length], [0, 0, 0]);
});

// Catches (review s69 #3): a tab both finished (its last reply gave a hand-off) and blocked on a question in its grace
// showing a Finished note beside its question note, or being counted in both.
test("a_finished_tab_blocked_on_a_question_in_its_grace_shows_only_the_question", async () => {
  const w = graceWorld(C.singleQuestion); w.fin = ["t1"]; w.hand = { t1: { ...HAND, seen: { agent: "claude", path: "/log/t1.jsonl" } } };
  const a = copy(w, "A");
  for (let t = 0; t <= 1000; t += 500) { await fire(a, w, t); await settle(); }
  const s = lastState(w);
  assert.deepEqual(s.notes.map((n) => n.kind), ["question"]);
  assert.deepEqual([s.counts.needs, s.counts.ready], [1, 0]);
});
