// Paste prompt and the run log (reenter-run.js; 12-30: a tab was cleared, its prompt never came, and nothing said why).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { reenterRuns, reentering } from "../mods/flockbook/state.js";
import { pastePrompt, pasteIo, canPaste, reenter, begin } from "../mods/flockbook/reenter-run.js";
import { handoffItems, reenterFromMenu, io } from "../mods/flockbook/menu-handoff.js";

const OLD = "/logs/old.jsonl", cx = { notify() {}, timer: { after() {} }, write_to_clipboard() {} };
const feedOf = (path, rows = []) => ({ lines: [{ type: "log", agent: "claude", path }, { type: "splice", at: 0, count: 0 }, ...rows.map((r) => ({ type: "row", ...r }))], error: null });
const done = (result, message = null) => ({ lines: [{ type: "done", result, message }], error: null });
let sent;
const lost = (result = "cleared_not_sent") => reenterRuns.set("t1", { id: 1, state: "done", result, keys: "yes", prompt: "Go on.", text: "Go on.\nExtra.", seen: { agent: "claude", path: OLD }, note: "n", bad: true });
beforeEach(() => {
  reset(); reenterRuns.clear(); reentering.clear(); sent = [];
  Object.assign(pasteIo, { recheck: async () => true, feed: async () => feedOf(null), screen: async () => ({ code: 0, stdout: "❯ \n" }), send: async (...a) => { sent.push(a); return done("sent"); } });
});

test("a lost prompt goes, whole and once, into the fresh conversation", async () => {
  lost();
  await Promise.all([pastePrompt(cx, "t1"), pastePrompt(cx, "t1")]);
  assert.deepEqual(sent, [["t1", "Go on.\nExtra.", [], { agent: "claude", path: null }]]);
  assert.equal(reenterRuns.get("t1").result, "sent");
  assert.equal(reentering.has("t1"), false);
  await pastePrompt(cx, "t1");
  assert.equal(sent.length, 1, "never typed twice");
});

// Catches: the prompt typed into the old conversation, over messages, into another agent, or into a tab nobody could read.
test("nothing is typed when the tab is not a fresh Claude conversation; the button stays", async () => {
  const cases = {
    "the old log": { feed: async () => feedOf(OLD) },
    "an old conversation whose log is not found": { screen: async () => ({ code: 0, stdout: "⏺ Done.\n❯ \n" }) },
    "messages already": { feed: async () => feedOf("/logs/new.jsonl", [{ id: "a", k: "user", text: "hello" }]) },
    "another agent": { feed: async () => ({ lines: [{ type: "log", agent: "codex", path: null }], error: null }) },
    "an unread chat": { feed: async () => ({ lines: [], error: { code: "x", message: "no" } }) },
    "an unread screen": { screen: async () => ({ code: 1, stdout: "" }) },
    "a throw": { feed: async () => { throw new Error("boom"); } },
  };
  const io = { ...pasteIo };
  for (const [name, over] of Object.entries(cases)) {
    Object.assign(pasteIo, io, over); lost();
    await pastePrompt(cx, "t1");
    assert.deepEqual(sent, [], name);
    assert.equal(canPaste(reenterRuns.get("t1")), true, `${name}: can be tried again`);
    assert.equal(log.notify.at(-1).action?.name, "flockbook.handoff-paste:t1", name);
    assert.equal(reentering.has("t1"), false, name);
  }
});

test("a refused send can be tried again; an unconfirmed or unanswered one cannot", async () => {
  for (const [answer, again] of [[done("box_not_empty", "The box has text."), true], [done("unconfirmed"), false], [{ lines: [], error: { code: "sidecar", message: "gone" } }, false]]) {
    lost();
    pasteIo.send = async () => answer;
    await pastePrompt(cx, "t1");
    assert.equal(canPaste(reenterRuns.get("t1")), again, JSON.stringify(answer));
  }
  for (const r of ["prompt_unconfirmed", "no_answer", "sent"]) { lost(r); assert.equal(canPaste(reenterRuns.get("t1")), false, r); }
});

test("the tab menu has Paste prompt after a lost one, though the hand-off is gone", () => {
  assert.deepEqual(handoffItems("t1", false), []);
  lost();
  assert.deepEqual(handoffItems("t1", false).map((i) => i.label), ["Paste prompt"]);
});

test("every run leaves a line in the log, without the prompt", async () => {
  const kept = {};
  fake.readText = (p) => kept[p] ?? null; fake.writeText = (p, text) => { kept[p] = text; return null; };
  const read = { prompt: "SECRET prompt", seen: { agent: "claude", path: OLD }, problem: null };
  await reenter(cx, "t1", begin("t1", read), cx, { reader: async () => read, reenterer: async () => ({ ...done("cleared_not_sent", "why"), end: { ms: 1234 } }) });
  await new Promise((r) => setTimeout(r, 20));
  const text = kept[`${fake.appHome}/flockbook/reenter.log`];
  const line = JSON.parse(text.trim());
  assert.deepEqual([line.tab, line.what, line.result, line.message, line.helper_ms], ["t1", "reenter", "cleared_not_sent", "why", 1234]);
  assert.doesNotMatch(text, /SECRET/);
});

// Catches: a press that ends in a notice ("No re-entry prompt", "Couldn't clear & re-enter", "The re-entry prompt
// changed") and leaves nothing to look up afterwards.
test("a press refused before the helper is asked leaves a line too, without the prompt", async () => {
  const kept = {}, was = { ...io };
  fake.readText = (p) => kept[p] ?? null; fake.writeText = (p, text) => { kept[p] = text; return null; };
  const last = async () => { await new Promise((r) => setTimeout(r, 20)); return JSON.parse(kept[`${fake.appHome}/flockbook/reenter.log`].trim().split("\n").at(-1)); };
  const read = { prompt: "SECRET prompt", seen: { agent: "claude", path: OLD }, problem: null };
  try {
    Object.assign(io, { has: async () => true, reader: async () => ({ prompt: null, seen: {}, problem: null }) });
    await reenterFromMenu(cx, "t1");
    assert.deepEqual([(await last()).result, (await last()).keys], ["no_prompt", "none"]);
    Object.assign(io, { has: async () => null, reader: async () => read });
    await reenterFromMenu(cx, "t1");
    assert.deepEqual([(await last()).result, (await last()).message], ["not_possible", "the helper here can't re-enter tabs"]);
    await reenter(cx, "t1", begin("t1", read), cx, { reader: async () => ({ ...read, prompt: "SECRET other" }), reenterer: async () => done("sent") });
    assert.equal((await last()).result, "prompt_changed");
    assert.doesNotMatch(Object.values(kept).join(""), /SECRET/);
  } finally { Object.assign(io, was); }
});
