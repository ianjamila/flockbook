import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space, passBlockGrace } from "./fixtures.mjs";
import { SideView, tabMarks, monogram } from "../mods/flockbook/side.js";
import { NeedsView } from "../mods/flockbook/needs.js";
import { FinishedView, RETRY_MS } from "../mods/flockbook/finished.js";
import { TabsView } from "../mods/flockbook/tabs.js";
import { KEY_AGENT, reentering, reenterRuns } from "../mods/flockbook/state.js";
import { replyHandoff } from "../mods/flockbook/blocks.js";
import { KEY_CONFIG } from "../mods/flockbook/config.js";

const tab = (id, status) => ({ id, status });

beforeEach(() => {
  reset();
  reentering?.clear(); reenterRuns?.clear();
  fake.spaces = [space("sp1", { name: "flock book", tabs: [tab("a", "working"), tab("b", null)] }),
    space("sp2", { name: "api", active: false, tabs: [1, 2, 3, 4, 5, 6].map((i) => tab(`x${i}`, "done")) })];
  fake.agents = [agent("t1", "blocked", { tab_name: "fix login" }), agent("t2", "working"), agent("t3", "blocked", { space: "sp2", space_name: "api" })];
  // The screens' own left lists show only while the tab list is hidden (owner 11-29); most tests here look at them.
  fake.shared["flockbook.tablist"] = false;
  passBlockGrace();   // plus build: blocked counts as Needs you only once it has lasted the grace (state.js BLOCK_GRACE_MS)
});

test("tab marks: up to 5 shown, else 3 and +N; monograms", () => {
  assert.equal(tabMarks([tab(1, "done"), tab(2, null)]).shown.length, 1);
  assert.deepEqual([tabMarks(Array(6).fill(tab(1, "done"))).shown.length, tabMarks(Array(6).fill(tab(1, "done"))).more], [3, 3]);
  assert.equal(monogram("flock book"), "FB");
  assert.equal(monogram("api"), "AP");
});

// Owner 12-04: with "Open tabs in" Terminal (the default) a workspace click shows its shown tab's terminals.
test("side: a workspace click opens its shown tab on the terminals by default", () => {
  const el = new SideView(fakeCx()).render(fakeCx());
  byId(el, "space-sp2")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run.slice(-2), [["space.select", { id: "sp2" }], ["layout.select", { stack: "screen", child: "tab" }]]);
});

test("side: Needs you badge, one row per space, clicks run herdr commands", () => {
  fake.shared[KEY_CONFIG] = { file: { open_in: "chat" }, bad: false, text: "{}" };   // "Open tabs in": Chat (default Terminal, owner 12-04)
  const el = new SideView(fakeCx()).render(fakeCx());
  assert.match(textOf(byId(el, "side-needs")), /Needs you 2/);
  assert.match(textOf(byId(el, "space-sp2")), /\+3/);
  byId(el, "space-sp2")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run.slice(-2), [["space.select", { id: "sp2" }], ["layout.select", { stack: "screen", child: "chat" }]],
    "a workspace click leaves Needs you for that workspace's chat");
  assert.equal(fake.shared["flockbook.agent"], null, "the chat starts at that workspace's first agent");
  byId(el, "space-new")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run.at(-1), ["space.new", undefined]);
  byId(el, "side-needs")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run.at(-1), ["layout.select", { stack: "screen", child: "needs" }]);
});

test("needs: blocked agents of every space; pick one; open its chat", () => {
  const v = new NeedsView(fakeCx());
  let el = v.render(fakeCx());
  assert.match(textOf(byId(el, "needs-list")), /Needs you · 2/);
  assert.ok(byId(el, "need-t1") && byId(el, "need-t3") && !byId(el, "need-t2"));
  assert.match(textOf(byId(el, "needs-detail")), /fix login/);
  const cx = fakeCx();
  byId(el, "need-t3")._h.on_click({}, cx);
  assert.equal(cx.notified, 1);
  el = v.render(fakeCx());
  byId(el, "needs-open")._h.on_click({}, fakeCx());
  assert.equal(fake.shared[KEY_AGENT], "t3");
});

test("needs: nothing waits, All clear", () => {
  fake.agents = [agent("t2", "working")];
  assert.match(textOf(new NeedsView(fakeCx()).render(fakeCx())), /All clear/);
});

// Finished (owner 11-27): the Overview's "Hand-off given" tabs, on their own screen.
// Owner 12-03 ("why is this still being shown as loading when theres already a handoff"): an agent left running behind a
// hand-off is a leftover, as its shells are, so t6 is finished too (it was not, 11-15 s36).
test("finished: only hand-off-given tabs — never a working, blocked or asking one; a leftover agent behind it is no work", async () => {
  const { finished } = await import("../mods/flockbook/state.js");
  const { listMode } = await import("../mods/flockbook/tabs.js");
  fake.agents = [agent("t1", "blocked"), agent("t2", "working"), agent("t4", "done"), agent("t5", "done"), agent("t6", "done"), agent("t7", "idle")];
  fake.shared["flockbook.handoff"] = { t1: true, t2: true, t4: true, t5: true, t6: true };
  fake.shared["flockbook.asks"] = { t5: { kind: "merge", pr: 5 } };
  fake.shared["flockbook.background"] = { t6: { shells: 0, agents: 1 } };
  assert.deepEqual(finished().map((a) => a.address), ["t4", "t6"]);
  assert.equal(listMode("finished"), "finished", "Finished lists only its own tabs (from every workspace)");
});

// The Finished screen: the hand-off tabs on the left, the picked one's re-entry prompt and Copy buttons on the right.
// The view reads a tab's prompt through readHandoff (tested with a real feed in overview.test.mjs); here a fake reader
// gives each tab's reply text, parsed by the same blocks.js code.
const feedOf = (v, replies) => {
  v.reader = async (addr) => { const h = replyHandoff([{ id: "a1", k: "assistant", text: replies[addr] ?? "Done.", ts: 1 }]); return { prompt: h?.prompt ?? null, file: h?.file ?? null, problem: null }; };
};
// The top bar's asks tick (started with the view) rewrites the hand-off marks from the screens, which these fakes do not
// give: `marks` is set again before each tick and render (as the Overview tests do).
let marks = {};
const finishedSetup = (addrs = ["t4", "t6"]) => {
  fake.agents = [agent("t1", "blocked"), ...addrs.map((a) => agent(a, "done", { tab_name: `job ${a}` }))];
  marks = Object.fromEntries(addrs.map((a) => [a, true]));
};
const paint = (v) => { fake.shared["flockbook.handoff"] = marks; return v.render(fakeCx()); };
// Ticks the view and waits for the prompt read. Never returns the element from an async function: a drawn element has a
// then() (the builder API), so awaiting it would wait forever.
const load = async (v) => { fake.shared["flockbook.handoff"] = marks; const cx = fakeCx(); v.tick(cx); await Promise.all(cx.tasks); };

test("finished screen: the hand-off tabs, the picked one's prompt, Copy full only with a hand-off file", async () => {
  finishedSetup();
  const replies = { t4: "Done.\n\nRe-entry prompt:\n\n> Continue t4.\n> Full prompt: ~/claude-notes/handoffs/t4.md — read it first.", t6: "Done.\n\nRe-entry prompt:\n\n> Continue t6, no file." };
  const v = new FinishedView(fakeCx());
  feedOf(v, replies);
  let el = (await load(v), paint(v));
  assert.match(textOf(byId(el, "finished-list")), /Finished · 2/);
  assert.ok(byId(el, "fin-t4") && byId(el, "fin-t6") && !byId(el, "fin-t1"), "only the hand-off tabs, not the blocked one");
  assert.match(textOf(byId(el, "finished-detail")), /Continue t4\./);
  assert.match(textOf(byId(el, "finished-detail")), /Then type \/clear in the tab and paste\./);
  assert.ok(byId(el, "fin-copy") && byId(el, "fin-full") && byId(el, "fin-open"));
  byId(el, "fin-t6")._h.on_click({}, fakeCx());
  el = (await load(v), paint(v));
  assert.match(textOf(byId(el, "finished-detail")), /Continue t6, no file/);
  assert.ok(byId(el, "fin-copy") && !byId(el, "fin-full"), "no hand-off file named: no Copy full");
  replies.t6 = "Done, nothing to hand over.";
  v.read.clear();
  el = (await load(v), paint(v));
  assert.match(textOf(byId(el, "finished-detail")), /No re-entry prompt in its last reply\./);
  assert.ok(!byId(el, "fin-copy") && !byId(el, "fin-full") && byId(el, "fin-open"), "no prompt: Open tab only");
  byId(el, "fin-open")._h.on_click({}, fakeCx());
  assert.equal(fake.shared[KEY_AGENT], "t6");
});

// Owner 11-28: "in the finished tab, add summary details of what the PR is about" — the tab's About text (as on Needs
// you) above its prompt; none written yet → no box.
test("finished screen: what the picked tab's work is about, above its prompt", async () => {
  finishedSetup();
  fake.shared["flockbook.about"] = { t4: { text: "Unlinked users table", more: "PR #2725 adds a table of users with no employee link.", wroteAt: Date.now(), wroteTitle: "" } };
  const v = new FinishedView(fakeCx());
  feedOf(v, { t4: "Re-entry prompt:\n\n> P4.", t6: "Re-entry prompt:\n\n> P6." });
  let el = (await load(v), paint(v));
  assert.match(textOf(byId(el, "fin-about")), /What it's about · auto-written/);
  assert.match(textOf(byId(el, "fin-about")), /PR #2725 adds a table of users with no employee link\./);
  byId(el, "fin-t6")._h.on_click({}, fakeCx());
  el = (await load(v), paint(v));
  assert.ok(!byId(el, "fin-about"), "t6 has no About text yet: no box");
  assert.match(textOf(byId(el, "finished-detail")), /P6\./);
});

// Owner 11-28: "on the finished tab and needs you tab show only the terminals/tabs for those categories not everything.
// everything will just be shown on the overview" — the tab list on the right follows the screen.
test("tab list: Finished and Needs you list only their own tabs; the Overview lists every tab", () => {
  finishedSetup();
  fake.agents.push(agent("t9", "working"));
  fake.spaces = [space("sp1", { tabs: ["t1", "t4", "t6", "t9"].map((a, i) => ({ id: `tb-${a}`, index: i + 1 })) })];
  fake.shared["flockbook.handoff"] = marks;
  const shownRows = () => ["t1", "t4", "t6", "t9"].filter((a) => byId(new TabsView(fakeCx()).render(fakeCx()), `vtab-tb-${a}`));
  const headLine = () => { fake.props = { part: "head" }; const h = textOf(new TabsView(fakeCx()).render(fakeCx())); fake.props = {}; return h; };
  fake.shared["flockbook.screen"] = "finished";
  assert.deepEqual(shownRows(), ["t4", "t6"]);
  assert.match(headLine(), /Finished · 2/);
  fake.shared["flockbook.screen"] = "needs";
  assert.deepEqual(shownRows(), ["t1"]);
  assert.match(headLine(), /Needs you · 1/);
  fake.shared["flockbook.screen"] = "overview";
  assert.deepEqual(shownRows(), ["t1", "t4", "t6", "t9"]);
  assert.match(headLine(), /All workspaces · 4/);
  fake.shared["flockbook.screen"] = "finished";
  fake.shared["flockbook.handoff"] = {};
  assert.match(textOf(new TabsView(fakeCx()).render(fakeCx())), /Nothing finished/);
});

// Owner 11-29 ("Yes, fix both"): on Finished and Needs you the tab list on the right already lists the same tabs, so
// the screen's own left list goes while the tab list shows. Catches: a tab-list click that opens the tab (leaving the
// screen) instead of showing it in the middle, and the doubled list coming back.
test("one list: on Finished / Needs you a tab-list click shows that tab in the middle and does not open it", async () => {
  finishedSetup(["t4", "t6"]);
  fake.agents.push(agent("t3", "blocked", { tab_name: "job t3" }));
  fake.spaces = [space("sp1", { tabs: ["t1", "t3", "t4", "t6"].map((a, i) => ({ id: `tb-${a}`, index: i + 1 })) })];
  fake.shared["flockbook.tablist"] = true;
  const tabsEl = () => new TabsView(fakeCx()).render(fakeCx());
  // Finished
  const fv = new FinishedView(fakeCx());
  feedOf(fv, { t4: "Re-entry prompt:\n\n> P4.", t6: "Re-entry prompt:\n\n> P6." });
  fake.shared["flockbook.screen"] = "finished";
  let el = (await load(fv), paint(fv));
  assert.equal(byId(el, "finished-list"), null, "no left list while the tab list shows");
  assert.match(textOf(byId(el, "finished-detail")), /P4\./);
  assert.ok(byId(tabsEl(), "vtab-tb-t4")._a.bg, "the tab list marks the one shown (the first)");
  const runs = log.run.length;
  byId(tabsEl(), "vtab-tb-t6")._h.on_click({ click_count: 1 }, fakeCx());
  assert.equal(log.run.length, runs, "the click opens no tab");
  el = (await load(fv), paint(fv));
  assert.match(textOf(byId(el, "finished-detail")), /P6\./, "t6 shows in the middle");
  assert.ok(byId(tabsEl(), "vtab-tb-t6")._a.bg && !byId(tabsEl(), "vtab-tb-t4")._a.bg, "the tab list marks the one shown");
  assert.equal(byId(tabsEl(), "vclose-tb-t6"), null, "no × on a picked row there");
  // Needs you
  const nv = new NeedsView(fakeCx());
  fake.shared["flockbook.screen"] = "needs";
  el = nv.render(fakeCx());
  assert.equal(byId(el, "needs-list"), null);
  assert.doesNotMatch(textOf(byId(el, "needs-detail")), /job t3/);
  byId(tabsEl(), "vtab-tb-t3")._h.on_click({ click_count: 1 }, fakeCx());
  assert.equal(log.run.length, runs, "the click opens no tab");
  el = nv.render(fakeCx());
  assert.match(textOf(byId(el, "needs-detail")), /job t3/);
  nv.tick(fakeCx());
  assert.ok(byId(tabsEl(), "vtab-tb-t3")._a.bg && !byId(tabsEl(), "vtab-tb-t1")._a.bg);
});

test("one list: the screen's own left list comes back only while the tab list is hidden", async () => {
  finishedSetup();
  const fv = new FinishedView(fakeCx());
  feedOf(fv, { t4: "Re-entry prompt:\n\n> P4." });
  await load(fv);
  for (const [shown, want] of [[undefined, false], [true, false], [false, true]]) {
    fake.shared["flockbook.tablist"] = shown;
    assert.equal(Boolean(byId(paint(fv), "finished-list")), want, `Finished, tab list ${shown}`);
    assert.equal(Boolean(byId(new NeedsView(fakeCx()).render(fakeCx()), "needs-list")), want, `Needs you, tab list ${shown}`);
  }
});

test("finished screen: the picked tab leaves (it re-entered) → the first one shows; none left → Nothing finished", async () => {
  finishedSetup();
  const v = new FinishedView(fakeCx());
  feedOf(v, { t4: "Re-entry prompt:\n\n> P4.", t6: "Re-entry prompt:\n\n> P6." });
  let el = (await load(v), paint(v));
  byId(el, "fin-t6")._h.on_click({}, fakeCx());
  marks = { t4: true };
  el = (await load(v), paint(v));
  assert.match(textOf(byId(el, "finished-detail")), /P4\./);
  marks = {};
  el = paint(v);
  assert.match(textOf(el), /Nothing finished/);
  assert.match(textOf(el), /No session left a re-entry prompt\./);
});

test("finished screen: Copy prompt reads the reply again and copies (and shows) the newest prompt", async () => {
  finishedSetup(["t4"]);
  const replies = { t4: "Re-entry prompt:\n\n> OLD prompt." };
  const v = new FinishedView(fakeCx());
  feedOf(v, replies);
  let el = (await load(v), paint(v));
  assert.match(textOf(byId(el, "finished-detail")), /OLD prompt/);
  replies.t4 = "Re-entry prompt:\n\n> NEW prompt.";
  const cx = fakeCx(); let clip = null; cx.write_to_clipboard = (t) => { clip = t; };
  byId(el, "fin-copy")._h.on_click({}, cx);
  await Promise.all(cx.tasks);
  assert.match(clip, /NEW prompt/);
  el = paint(v);
  assert.match(textOf(byId(el, "finished-detail")), /NEW prompt/);
  assert.doesNotMatch(textOf(byId(el, "finished-detail")), /OLD prompt/);
  assert.match(textOf(byId(el, "fin-copy")), /Copied/);
});

// The sidebar's Finished row (owner 11-27): right under Needs you, with a count; hidden when hand-off marks are off
// (Settings → Workflow), since nothing could ever show there.
test("side: Finished row under Needs you with its count, opens the Finished screen; none with hand-off marks off", () => {
  fake.agents = [agent("t1", "blocked"), agent("t4", "done"), agent("t6", "done")];
  const ids = (el, out = []) => { if (el?._a?.id) out.push(el._a.id); for (const k of el?.kids ?? []) ids(k, out); return out; };
  fake.shared["flockbook.config"] = { file: { handoff_marks: "on" } };
  fake.shared["flockbook.handoff"] = { t4: true, t6: true };
  let el = new SideView(fakeCx()).render(fakeCx());
  assert.match(textOf(byId(el, "side-finished")), /Finished 2/);
  const order = ids(el).filter((i) => ["side-needs", "side-finished", "side-overview"].includes(i));
  assert.deepEqual(order, ["side-needs", "side-finished", "side-overview"]);
  byId(el, "side-finished")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run.at(-1), ["layout.select", { stack: "screen", child: "finished" }]);
  fake.shared["flockbook.config"] = { file: { handoff_marks: "off" } };
  el = new SideView(fakeCx()).render(fakeCx());
  assert.equal(byId(el, "side-finished"), null);
});

// Review (11-27): a failed read must not stick. A read that gave no prompt is tried again after RETRY_MS; a Copy whose
// re-read fails keeps the prompt already shown (and only says why it could not copy).
test("finished screen: a failed read is retried; a failed Copy keeps the prompt on screen", async () => {
  finishedSetup(["t4"]);
  const v = new FinishedView(fakeCx());
  let fail = true;
  v.reader = async () => (fail ? { prompt: null, file: null, problem: "helper restarting" } : { prompt: "P4 now.", file: null, problem: null });
  let el = (await load(v), paint(v));
  assert.match(textOf(byId(el, "finished-detail")), /helper restarting/);
  fail = false;
  el = (await load(v), paint(v));
  assert.match(textOf(byId(el, "finished-detail")), /helper restarting/, "not re-read on every tick");
  v.read.get("t4").at -= RETRY_MS;
  el = (await load(v), paint(v));
  assert.match(textOf(byId(el, "finished-detail")), /P4 now\./, "re-read once the retry time passed");
  fail = true;
  const cx = fakeCx(); let clip = null; cx.write_to_clipboard = (t) => { clip = t; };
  byId(el, "fin-copy")._h.on_click({}, cx);
  await Promise.all(cx.tasks);
  assert.equal(clip, null);
  assert.match(textOf(byId(paint(v), "finished-detail")), /P4 now\./, "the shown prompt stays");
});

// #3 (11-28): the screen's reads race. A slow read that ends after a newer one must not put its older prompt back; a
// read for a tab that left the list must not store anything; one tab's Copy must not label or block another tab's.
const later = () => { let done; const p = new Promise((r) => { done = r; }); return { p, done }; };
const pr = (prompt) => ({ prompt, file: null, problem: null });

test("finished screen: a slow load that ends after Copy's newer read does not bring the old prompt back", async () => {
  finishedSetup(["t4"]);
  const v = new FinishedView(fakeCx());
  const slow = later();
  let calls = 0;
  v.reader = () => (++calls === 1 ? slow.p : Promise.resolve(pr("B prompt.")));
  const load1 = v.load(fakeCx(), "t4");                       // starts first, ends last
  const cx = clipCx();
  await v.copy(cx, "t4");
  assert.equal(v.read.get("t4").prompt, "B prompt.");
  slow.done(pr("A prompt."));
  await load1;
  assert.equal(v.read.get("t4").prompt, "B prompt.", "the older read is dropped");
});

test("finished screen: a load that ends after its tab left the list stores nothing", async () => {
  finishedSetup(["t4"]);
  const v = new FinishedView(fakeCx());
  const slow = later();
  v.reader = () => slow.p;
  const load1 = v.load(fakeCx(), "t4");
  marks = {};
  fake.shared["flockbook.handoff"] = marks;                   // the tab left finished()
  slow.done(pr("late prompt."));
  await load1;
  assert.equal(v.read.has("t4"), false);
});

test("finished screen: tab A copying does not label or block tab B's Copy", async () => {
  finishedSetup(["t4", "t6"]);
  const v = new FinishedView(fakeCx());
  const slow = later();
  const asked = [];
  let copying = false;
  v.reader = (addr) => { asked.push(addr); return addr === "t4" && copying ? slow.p : Promise.resolve(pr(`P ${addr}.`)); };
  let el = (await load(v), paint(v));
  byId(el, "fin-t6")._h.on_click({}, fakeCx());
  el = (await load(v), paint(v));
  byId(el, "fin-t4")._h.on_click({}, fakeCx());
  el = paint(v);
  copying = true;
  const cxA = clipCx();
  byId(el, "fin-copy")._h.on_click({}, cxA);                    // A's read is pending
  assert.match(textOf(byId(paint(v), "fin-copy")), /Copying…/);
  byId(paint(v), "fin-t6")._h.on_click({}, fakeCx());
  el = paint(v);
  assert.match(textOf(byId(el, "fin-copy")), /Copy prompt/, "B's button is not 'Copying…'");
  const cxB = clipCx();
  byId(el, "fin-copy")._h.on_click({}, cxB);
  await Promise.all(cxB.tasks);
  assert.deepEqual(cxB.clip, ["P t6."], "B's copy ran while A's was pending");
  slow.done(pr("P t4."));
  await Promise.all(cxA.tasks);
  assert.deepEqual(cxA.clip, ["P t4."]);
});

// Clear & re-enter (finished.js): the button, the run, its notes and the clipboard. No key goes anywhere: the run is a
// fake `reenterer` that returns the helper's answer (reenter.rs: one `done` or `error` line, with `keys`).
const SEEN = { agent: "claude", path: "/logs/t4.jsonl" };
const doneLine = (result, o = {}) => ({ lines: [{ type: "done", result, message: `msg ${result}.`, cleared: false, keys: "yes", ...o }], error: null });
const errorLine = (code, o = {}) => ({ lines: [], error: { type: "error", code, message: `msg ${code}.`, ...o } });
// A cx that can write to the clipboard (the button needs one at render time).
const clipCx = () => { const cx = fakeCx(); cx.clip = []; cx.write_to_clipboard = (t) => { cx.clip.push(t); }; return cx; };
// A view with the button available: a Claude tab t4 with prompt "P4.", `answer` the helper's reply (or a function).
async function reenterView(answer, { prompt = "P4.", seen = SEEN, addrs = ["t4"], file = null } = {}) {
  finishedSetup(addrs);
  const boot = fakeCx();
  const v = new FinishedView(boot);
  await boot.settle();
  v.canReenter = true;
  v.reader = async () => ({ prompt, file, seen, problem: null });
  v.calls = [];
  v.reenterer = async (addr, text, s) => { v.calls.push([addr, text, s]); return typeof answer === "function" ? answer() : answer; };
  await load(v);
  return v;
}
const paintWith = (v, cx) => { fake.shared["flockbook.handoff"] = marks; return v.render(cx); };
const press = async (v, cx, id = "fin-reenter") => { byId(paintWith(v, cx), id)._h.on_click({}, cx); await Promise.all(cx.tasks); };
const detail = (v, cx) => textOf(byId(paintWith(v, cx), "finished-detail"));

test("finished screen: reenter_button_needs_prompt_claude_path_helper_and_clipboard", async () => {
  const cx = clipCx();
  let v = await reenterView(doneLine("sent"));
  assert.ok(byId(paintWith(v, cx), "fin-reenter"), "all there: the button shows");
  assert.match(textOf(byId(paintWith(v, cx), "fin-reenter")), /Clear & re-enter/);
  assert.match(detail(v, cx), /Types \/clear in this tab, then the prompt above\. If the tab's box has text in it, nothing is typed\./);
  assert.doesNotMatch(detail(v, cx), /Then type \/clear in the tab and paste\./);
  assert.ok(byId(paintWith(v, cx), "fin-copy"), "Copy prompt stays beside it");
  // each condition off in turn: a missing one hides the button and keeps the step-1 line
  const off = async (name, v2, cx2 = cx, hasPrompt = true) => {
    const el = paintWith(v2, cx2);
    assert.equal(byId(el, "fin-reenter"), null, `${name}: no button`);
    if (hasPrompt) assert.match(textOf(byId(el, "finished-detail")), /Then type \/clear in the tab and paste\./, `${name}: the step-1 line stays`);
  };
  // the clipboard is checked at the click, as Copy does: the button shows, a click without one types nothing
  const bare = fakeCx();
  byId(paintWith(v, bare), "fin-reenter")._h.on_click({}, bare); await Promise.all(bare.tasks);
  assert.equal(v.calls.length, 0, "no clipboard: nothing typed");
  assert.match(log.notify.at(-1).title, /no clipboard here/);
  assert.equal(reentering.has("t4"), false);
  assert.equal(reenterRuns.has("t4"), false);
  v = await reenterView(doneLine("sent"), { prompt: null });
  await off("no prompt", v, cx, false);
  v = await reenterView(doneLine("sent"), { seen: { agent: "codex", path: "/logs/t4.jsonl" } });
  await off("another agent", v);
  v = await reenterView(doneLine("sent"), { seen: { agent: "claude", path: null } });
  await off("no log path", v);
  v = await reenterView(doneLine("sent"));
  v.hasCommand = async () => false;
  await v.askHelper(fakeCx());
  assert.equal(v.canReenter, false);
  await off("helper without reenter", v);
  v.hasCommand = async () => true;
  await v.askHelper(fakeCx());
  assert.ok(byId(paintWith(v, cx), "fin-reenter"), "a helper with it: on again");
  v.canReenter = null;
  await off("not asked yet", v);
});

test("finished screen: a failed ask for the helper's commands is asked again after RETRY_MS", async () => {
  finishedSetup(["t4"]);
  const boot = fakeCx(); const v = new FinishedView(boot); await boot.settle();
  let asks = 0; v.hasCommand = async () => { asks++; return asks > 1; };
  v.reader = async () => ({ prompt: "P4.", file: null, seen: SEEN, problem: null });
  await load(v); assert.equal(asks, 0, "not asked again at once");
  v.askedAt -= RETRY_MS;
  await load(v); await load(v);
  assert.equal(asks, 1);
  assert.equal(v.canReenter, false);
  v.askedAt -= RETRY_MS;
  await load(v);
  assert.equal(v.canReenter, true, "the second ask got it");
  v.askedAt -= RETRY_MS; await load(v);
  assert.equal(asks, 2, "a helper that has it is not asked again");
});

test("finished screen: click_with_a_changed_prompt_types_nothing", async () => {
  const cx = clipCx();
  const v = await reenterView(doneLine("sent"));
  paintWith(v, cx);
  // the reply changed between the render and the click: a new prompt (or, below, another log)
  v.reader = async () => ({ prompt: "P4 NEWER.", file: null, seen: SEEN, problem: null });
  await press(v, cx);
  assert.equal(v.calls.length, 0, "nothing typed");
  assert.match(log.notify.at(-1).title, /^The re-entry prompt changed\. Check it, then press again\.$/);
  assert.match(detail(v, cx), /P4 NEWER\./, "the screen shows the new read");
  assert.equal(reentering.has("t4"), false);
  assert.equal(reenterRuns.has("t4"), false, "no run left behind: the button works again");
  v.reader = async () => ({ prompt: "P4 NEWER.", file: null, seen: { agent: "claude", path: "/logs/other.jsonl" }, problem: null });
  await press(v, cx);
  assert.equal(v.calls.length, 0, "the same prompt in another conversation: nothing typed");
  v.reader = async () => ({ prompt: null, file: null, seen: { agent: null, path: null }, problem: "helper restarting" });
  await press(v, cx);
  assert.equal(v.calls.length, 0, "a read problem: nothing typed");
  // the screen now shows that other log's read; unchanged since the click → it goes, with that prompt and log
  const other = { agent: "claude", path: "/logs/other.jsonl" };
  v.reader = async () => ({ prompt: "P4 NEWER.", file: null, seen: other, problem: null });
  await press(v, cx);
  assert.equal(v.calls.length, 1, "unchanged: it goes (to the same prompt and log)");
  assert.deepEqual(v.calls[0], ["t4", "P4 NEWER.", other]);
});

test("finished screen: double_click_runs_once (the loser leaves the winner's run and lock alone)", async () => {
  const cx = clipCx();
  const v = await reenterView(doneLine("sent"));
  let release; const gate = new Promise((r) => { release = r; });
  const real = v.reader; v.reader = async (a) => { await gate; return real(a); };
  const el = paintWith(v, cx);
  const btn = byId(el, "fin-reenter");
  btn._h.on_click({}, cx);
  assert.equal(reentering.has("t4"), true, "the lock is set at the click, before any await");
  const id = reenterRuns.get("t4").id;
  btn._h.on_click({}, cx);
  assert.equal(reenterRuns.get("t4").id, id, "the second click changed nothing");
  assert.match(textOf(byId(paintWith(v, cx), "fin-reenter")), /Re-entering…/);
  release(); await Promise.all(cx.tasks);
  assert.equal(v.calls.length, 1, "one run");
  assert.equal(reentering.has("t4"), false, "the lock is released at the end");
  assert.equal(reenterRuns.get("t4").state, "done");
});

const TAIL = "The prompt is on your clipboard: open the tab and paste.";
const CHECK = "Check the tab shows a new conversation before pasting; if it does not, type /clear first.";
const NOANS = "No answer from the helper: the tab may have been cleared and the prompt may or may not have gone. Check the tab.";
test("finished screen: each_result_maps_to_its_note", async () => {
  const rows = [
    // [answer, expected note, prompt copied?]
    [doneLine("sent", { cleared: true }), "Re-entered: the new conversation has its prompt.", false],
    [doneLine("prompt_unconfirmed", { cleared: true }), "msg prompt_unconfirmed. The prompt may already be in the tab. Check it before pasting. It is on your clipboard.", true],
    [doneLine("cleared_not_sent", { cleared: true }), `msg cleared_not_sent. ${TAIL}`, true],
    [doneLine("failed", { cleared: "maybe", keys: "maybe" }), `msg failed. ${TAIL}`, true],
    [doneLine("clear_unknown", { cleared: "maybe", keys: "maybe" }), `msg clear_unknown. ${CHECK}`, true],
    [doneLine("clear_unconfirmed", { cleared: "maybe", keys: "maybe" }), `msg clear_unconfirmed. ${CHECK}`, true],
    [doneLine("changed", { keys: "none" }), "msg changed. Nothing was typed.", false],
    [doneLine("tab_busy", { keys: "none" }), "msg tab_busy. Nothing was typed.", false],
    [doneLine("no_time", { keys: "none", message: "Not enough time. Nothing was sent." }), "Not enough time. Nothing was sent.", false],
    [doneLine("busy", { keys: "none", message: "Another run holds this tab; nothing was typed." }), "Another run holds this tab; nothing was typed.", false],
    [errorLine("remote_helper_outdated", { keys: "none" }), "msg remote_helper_outdated. Nothing was typed.", false],
    [errorLine("send_failed", { keys: "maybe" }), `${NOANS} ${CHECK}`, true],
    [doneLine("cleared_not_sent", { cleared: true, keys: undefined }), `msg cleared_not_sent. ${TAIL}`, true],
  ];
  for (const [answer, note, copied] of rows) {
    reenterRuns.clear(); reentering.clear();
    const cx = clipCx();
    const v = await reenterView(answer);
    await press(v, cx);
    const label = JSON.stringify(answer.lines[0] ?? answer.error);
    assert.equal(textOf(byId(paintWith(v, cx), "fin-note")), note, label);
    assert.deepEqual(cx.clip, copied ? ["P4."] : [], `${label}: clipboard`);
    assert.equal(log.notify.at(-1).title, note, `${label}: toast says the same`);
    assert.equal(byId(paintWith(v, cx), "fin-copy-again"), null, `${label}: nothing to copy again`);
    assert.equal(reentering.has("t4"), false);
    assert.equal(reenterRuns.get("t4").state, "done");
    assert.match(detail(v, cx), /P4\./, `${label}: the prompt stays beside the result`);
  }
});

test("finished screen: no_answer_is_maybe_cleared (a throw, no line, an error without keys, a timeout)", async () => {
  const cases = [
    ["the call throws", () => { throw new Error("boom"); }],
    ["no done or error line", () => ({ lines: [{ type: "log" }], error: null })],
    ["error without keys", () => errorLine("bad_thing")],
    ["a helper killed by the 30 s timeout", () => ({ lines: [], error: { code: "sidecar", message: "The Flockbook sidecar did not answer: exit 137" } })],
    ["the end line missing but a done line came", () => ({ lines: [{ type: "done", result: "cleared_not_sent", message: "msg cleared_not_sent.", cleared: true, keys: "yes" }], error: { code: "sidecar", message: "no end" } })],
  ];
  for (const [name, answer] of cases) {
    reenterRuns.clear(); reentering.clear();
    const cx = clipCx();
    const v = await reenterView(answer);
    await press(v, cx);
    const want = name.startsWith("the end line") ? `msg cleared_not_sent. ${TAIL}` : `${NOANS} ${CHECK}`;
    assert.equal(textOf(byId(paintWith(v, cx), "fin-note")), want, name);
    assert.deepEqual(cx.clip, ["P4."], `${name}: the prompt is on the clipboard`);
    assert.equal(reentering.has("t4"), false, `${name}: the lock is released`);
  }
});

test("finished screen: none_errors_say_nothing_typed (an older helper on another machine)", async () => {
  const cx = clipCx();
  const v = await reenterView(errorLine("remote_helper_outdated", { keys: "none", message: "The Flockbook helper on box is older." }));
  await press(v, cx);
  assert.equal(textOf(byId(paintWith(v, cx), "fin-note")), "The Flockbook helper on box is older. Nothing was typed.");
  assert.deepEqual(cx.clip, [], "nothing was typed, so nothing to paste");
  assert.ok(byId(paintWith(v, cx), "fin-copy"), "Copy prompt stays for the owner");
});

test("finished screen: clipboard_throw_is_reported (Copy again copies the run's own prompt, not a re-read)", async () => {
  const cx = clipCx();
  let fail = true; cx.write_to_clipboard = (t) => { if (fail) throw new Error("no clipboard"); cx.clip.push(t); };
  const v = await reenterView(doneLine("cleared_not_sent", { cleared: true }));
  await press(v, cx);
  assert.equal(textOf(byId(paintWith(v, cx), "fin-note")), "msg cleared_not_sent. Couldn't put the prompt on your clipboard: use Copy again.");
  assert.doesNotMatch(detail(v, cx), /open the tab and paste/);
  assert.equal(byId(paintWith(v, cx), "fin-reenter"), null, "no second Clear & re-enter on the stale pre-clear read");
  assert.ok(byId(paintWith(v, cx), "fin-copy"), "Copy prompt stays");
  // after /clear the chat shows the new conversation: a re-read would give another (or no) prompt
  v.reader = async () => { throw new Error("must not re-read"); };
  fail = false;
  const again = byId(paintWith(v, cx), "fin-copy-again");
  assert.ok(again, "a Copy again button");
  again._h.on_click({}, cx); await Promise.all(cx.tasks);
  assert.deepEqual(cx.clip, ["P4."], "the run's own prompt");
});

test("finished screen: after sent the run drops 5 s later and the pick moves to the next tab", async () => {
  const cx = clipCx();
  const v = await reenterView(doneLine("sent", { cleared: true }), { addrs: ["t4", "t6"] });
  v.read.set("t6", { prompt: "P6.", file: null, seen: { agent: "claude", path: "/logs/t6.jsonl" }, problem: null, at: Date.now() });
  paintWith(v, cx);
  await press(v, cx);
  const t = cx.timers.find((x) => x.once && x.ms === 5000);
  assert.ok(t, "a 5 s timer");
  assert.ok(reenterRuns.has("t4"));
  t.f(cx);
  assert.equal(reenterRuns.has("t4"), false, "its run is dropped");
  assert.equal(v.picked, "t6", "the next tab is picked");
  // a timer of a run that is no longer the tab's own does nothing
  reenterRuns.set("t4", { id: 999, state: "running", prompt: "P4." });
  t.f(cx);
  assert.equal(reenterRuns.get("t4").id, 999);
});

test("finished screen: running_tab_stays_listed_and_picked (A16: the tab leaves finished() mid-run)", async () => {
  const cx = clipCx();
  const v = await reenterView(doneLine("sent"), { addrs: ["t4", "t6"] });
  let release; const gate = new Promise((r) => { release = r; });
  v.reenterer = async () => { await gate; return doneLine("sent", { cleared: true }); };
  // t4 is the first row by default: the owner never clicked a row
  assert.equal(v.picked, null);
  byId(paintWith(v, cx), "fin-reenter")._h.on_click({}, cx);
  await new Promise((r) => setTimeout(r, 0));
  marks = { t6: true };   // the /clear took t4 off the list
  const reads = [];
  const real = v.reader; v.reader = async (a) => { reads.push(a); return real(a); };
  v.read.delete("t4");    // would be purged for a tab that left the list
  fake.shared["flockbook.handoff"] = marks;
  const tcx = fakeCx(); v.tick(tcx); await Promise.all(tcx.tasks);
  assert.equal(v.shown, "t4", "still the shown tab");
  assert.deepEqual(reads, [], "its read is not reloaded while the run is on");
  const el = paintWith(v, cx);
  assert.ok(byId(el, "fin-t4") && byId(el, "fin-t6"), "listed beside the others");
  assert.match(textOf(byId(el, "finished-list")), /Finished · 2/);
  assert.match(textOf(byId(el, "finished-detail")), /P4\./);
  assert.match(textOf(byId(el, "fin-reenter")), /Re-entering…/);
  release(); await Promise.all(cx.tasks);
  // done but not sent: stays listed until the owner picks another tab, which drops its result
  reenterRuns.get("t4").state = "done";
  assert.ok(byId(paintWith(v, cx), "fin-t4"));
  byId(paintWith(v, cx), "fin-t6")._h.on_click({}, cx);
  assert.equal(reenterRuns.has("t4"), false, "another pick drops the finished run");
  assert.equal(byId(paintWith(v, cx), "fin-t4"), null);
});

test("finished screen: pinned_tab_keeps_its_prompt_beside_its_result (A16: the view is rebuilt)", async () => {
  const cx = clipCx();
  const v = await reenterView(doneLine("cleared_not_sent", { cleared: true }), { addrs: ["t4", "t6"] });
  await press(v, cx);
  assert.ok(reenterRuns.get("t4"));
  marks = { t6: true };   // t4 left finished(); the screen is rebuilt (the layout re-created the view)
  const boot = fakeCx(); const v2 = new FinishedView(boot); await boot.settle();
  v2.canReenter = true;
  v2.reader = async (a) => (a === "t6" ? { prompt: "P6.", file: null, seen: SEEN, problem: null } : { prompt: null, file: null, seen: { agent: null, path: null }, problem: null });
  fake.shared["flockbook.handoff"] = marks;
  assert.equal(v2.picked, null, "the rebuilt view's owner has picked nothing");
  const tcx = fakeCx(); v2.tick(tcx); await Promise.all(tcx.tasks);
  const el = paintWith(v2, cx);
  assert.ok(byId(el, "fin-t4") && byId(el, "fin-t6"), "still listed");
  assert.match(textOf(byId(el, "finished-detail")), /P4\./, "its prompt (from the run record)");
  assert.equal(textOf(byId(el, "fin-note")), `msg cleared_not_sent. ${TAIL}`, "its result");
  assert.equal(v2.shown, "t4");
  // a run that started in another view finishes: this view repaints at its next tick (and not when nothing changed)
  const run = reenterRuns.get("t4"); run.state = "running";
  const c1 = fakeCx(); v2.tick(c1);
  Object.assign(run, { state: "done", result: "failed" });
  const c2 = fakeCx(); v2.tick(c2);
  assert.ok(c2.notified > 0, "repainted when the run ended");
  const c3 = fakeCx(); v2.tick(c3);
  assert.equal(c3.notified, 0, "not repainted every tick");
});

test("sidecar.reenter: the helper gets the terminal, the log the screen showed, the cache and the exact prompt", async () => {
  const { reenter } = await import("../mods/flockbook/sidecar.js");
  let args = null;
  fake.exec = (_c, a) => { args = a; return { code: 0, stdout: "", stderr: "" }; };
  await reenter("t4", "Continue --home x.", { agent: "claude", path: "/logs/t4.jsonl" });
  assert.deepEqual(args, ["reenter", "--terminal", "t4", "--expect-path", "/logs/t4.jsonl", "--cache", "/home/test/.config/herdr-app/flockbook/cache.json", "--text", "Continue --home x.", "--home", "/home/test/.config/herdr-app"]);
});

// ---- Final fix wave (final-review.md I1–I3, M1, M2, M4, M5)

// Catches (I2): a refusal that typed nothing hid the button for good (a finished tab with no other row never got it
// back); a run that sent showed it again on the stale pre-clear read for the 5 s before the row goes.
test("finished screen: ffw_button_back_after_nothing_typed_gone_after_keys_went", async () => {
  const cx = clipCx();
  let v = await reenterView(errorLine("remote_helper_outdated", { keys: "none" }));
  await press(v, cx);
  assert.ok(byId(paintWith(v, cx), "fin-reenter"), "none refusal (forward): the button stays");
  v.reenterer = async () => doneLine("sent", { cleared: true });
  await press(v, cx);
  assert.equal(v.calls.length, 1, "the second press never reached the fake (replaced reenterer)");
  assert.equal(byId(paintWith(v, cx), "fin-reenter"), null, "after sent: gone");
  reenterRuns.clear(); reentering.clear();
  v = await reenterView(doneLine("box_not_empty", { keys: "none" }));
  await press(v, cx);
  assert.ok(byId(paintWith(v, cx), "fin-reenter"), "box_not_empty: the owner empties the box and presses again");
  reenterRuns.clear(); reentering.clear();
  v = await reenterView(doneLine("cleared_not_sent", { cleared: true }));
  await press(v, cx);
  assert.equal(byId(paintWith(v, cx), "fin-reenter"), null, "cleared_not_sent: gone");
});

// Catches (I3): after /clear the feed shows the new conversation, so a re-read finds no prompt and Copy prompt copied
// nothing while the old prompt still showed. After a nothing-typed refusal it still re-reads.
test("finished screen: ffw_copy_prompt_after_a_cleared_run_copies_the_runs_own_prompt", async () => {
  const cx = clipCx();
  let v = await reenterView(doneLine("cleared_not_sent", { cleared: true }));
  await press(v, cx);
  cx.clip.length = 0;
  v.reader = async () => { throw new Error("must not re-read"); };
  await press(v, cx, "fin-copy");
  assert.deepEqual(cx.clip, ["P4."]);
  reenterRuns.clear(); reentering.clear();
  v = await reenterView(doneLine("tab_busy", { keys: "none" }));
  await press(v, cx);
  cx.clip.length = 0;
  v.reader = async () => ({ prompt: "P4 NEWER.", file: null, seen: SEEN, problem: null });
  await press(v, cx, "fin-copy");
  assert.deepEqual(cx.clip, ["P4 NEWER."], "nothing typed: the newest read, as before");
});

// Catches (M2): "Then type /clear in the tab and paste." under a run note that says the tab was cleared.
test("finished screen: ffw_no_step1_hint_while_a_run_that_typed_is_shown", async () => {
  const cx = clipCx();
  let v = await reenterView(doneLine("cleared_not_sent", { cleared: true }));
  await press(v, cx);
  assert.doesNotMatch(detail(v, cx), /Then type \/clear in the tab and paste\./);
  reenterRuns.clear(); reentering.clear();
  v = await reenterView(doneLine("tab_busy", { keys: "none" }));
  await press(v, cx);
  assert.match(detail(v, cx), /Types \/clear in this tab/, "nothing typed: the button's own hint");
});

// Catches (M1): the clipboard write through a spawn cx that has none (the event cx has it): the owner got "Couldn't
// put the prompt on your clipboard" for a prompt the click's cx could have copied.
test("finished screen: ffw_clipboard_falls_back_to_the_event_cx", async () => {
  const ev = clipCx();
  const sp = fakeCx();   // no write_to_clipboard
  ev.spawn = (f) => { const p = f(sp); ev.tasks.push(p); return p; };
  const v = await reenterView(doneLine("cleared_not_sent", { cleared: true }));
  await press(v, ev);
  assert.deepEqual(ev.clip, ["P4."]);
  assert.equal(textOf(byId(paintWith(v, ev), "fin-note")), `msg cleared_not_sent. ${TAIL}`);
});

// Catches (M4): a forward's message has no closing period: "pc did not answer in 21 s The prompt is on your clipboard".
test("finished screen: ffw_a_period_joins_a_bare_message_and_its_tail", async () => {
  const cx = clipCx();
  const v = await reenterView(doneLine("cleared_not_sent", { cleared: true, message: "pc did not answer in 21 s" }));
  await press(v, cx);
  assert.equal(textOf(byId(paintWith(v, cx), "fin-note")), `pc did not answer in 21 s. ${TAIL}`);
});

// Catches (#5): after a run that typed keys, Copy full re-read the chat (now the new conversation) and copied that
// conversation's hand-off file, or none, instead of the one the owner saw.
test("finished screen: copy_full_after_a_cleared_run_copies_the_file_its_own_prompt_named", async () => {
  const cx = clipCx();
  let v = await reenterView(doneLine("cleared_not_sent", { cleared: true }), { file: "~/claude-notes/handoffs/old.md" });
  await press(v, cx);
  cx.clip.length = 0;
  const asked = [];
  v.reader = async () => { throw new Error("must not re-read"); };
  v.fullReader = async (_a, file) => { asked.push(file); return { text: `FULL ${file}` }; };
  await press(v, cx, "fin-full");
  assert.deepEqual([asked, cx.clip], [["~/claude-notes/handoffs/old.md"], ["FULL ~/claude-notes/handoffs/old.md"]]);
  reenterRuns.clear(); reentering.clear();
  v = await reenterView(doneLine("tab_busy", { keys: "none" }), { file: "~/claude-notes/handoffs/old.md" });
  await press(v, cx);
  cx.clip.length = 0; asked.length = 0;
  v.reader = async () => ({ prompt: "P4 NEWER.", file: "~/claude-notes/handoffs/new.md", seen: SEEN, problem: null });
  v.fullReader = async (_a, file) => { asked.push(file); return { text: `FULL ${file}` }; };
  await press(v, cx, "fin-full");
  assert.deepEqual(asked, ["~/claude-notes/handoffs/new.md"], "nothing typed: the newest read, as before");
});

// Catches (#5): the clipboard-failure and nothing-typed notes joined a bare message with no period.
test("finished screen: a_period_joins_a_bare_message_to_the_copy_failed_and_nothing_typed_notes", async () => {
  const cx = clipCx();
  cx.write_to_clipboard = () => { throw new Error("no clipboard"); };
  let v = await reenterView(doneLine("cleared_not_sent", { cleared: true, message: "pc did not answer in 21 s" }));
  await press(v, cx);
  assert.equal(textOf(byId(paintWith(v, cx), "fin-note")), "pc did not answer in 21 s. Couldn't put the prompt on your clipboard: use Copy again.");
  reenterRuns.clear(); reentering.clear();
  const cx2 = clipCx();
  v = await reenterView(errorLine("remote_helper_outdated", { keys: "none", message: "The helper on box is older" }));
  await press(v, cx2);
  assert.equal(textOf(byId(paintWith(v, cx2), "fin-note")), "The helper on box is older. Nothing was typed.");
});

// Catches (M5): a re-read that finds no prompt kept the old prompt and the button, so every press said "changed".
test("finished screen: ffw_changed_with_no_prompt_shows_the_new_read", async () => {
  const cx = clipCx();
  const v = await reenterView(doneLine("sent"));
  paintWith(v, cx);
  v.reader = async () => ({ prompt: null, file: null, seen: SEEN, problem: "helper restarting" });
  await press(v, cx);
  assert.ok(byId(paintWith(v, cx), "fin-reenter"), "a read problem keeps the old read and the button");
  v.reader = async () => ({ prompt: null, file: null, seen: SEEN, problem: null });
  await press(v, cx);
  assert.equal(v.calls.length, 0);
  assert.equal(byId(paintWith(v, cx), "fin-reenter"), null, "no prompt now: the button goes");
  assert.match(detail(v, cx), /No re-entry prompt in its last reply\./);
  assert.match(detail(v, cx), /The re-entry prompt changed\./);
});

// Progress bars (#19): a busy agent row gets a bar and no spinner; with the switch off the row is today's (no bar, spinner kept).
test("tab list: a working row shows its bar and no spinner; switch off keeps the spinner and no bar", () => {
  fake.spaces = [space("sp1", { tabs: [{ id: "tb-t2", index: 1, status: "working" }] })];
  fake.shared["flockbook.progress"] = { t2: { kind: "pipeline", fill: 0.5, head: "Round 2 of 4", leftMin: 8, spentMin: 3, tip: "Review round 2 of 4" } };
  const spinners = (el) => JSON.stringify(el).includes("spinner");
  let el = new TabsView(fakeCx()).render(fakeCx());
  assert.ok(byId(el, "vbar-tb-t2") && byId(el, "vfill-tb-t2"), "bar drawn");
  assert.match(textOf(byId(el, "vtab-tb-t2")), /50% · 8m left.*Round 2 of 4/);
  assert.ok(!spinners(byId(el, "vtab-tb-t2")), "no spinner on a row with a bar");
  fake.shared["flockbook.config"] = { file: { progress_bars: "off" } };
  el = new TabsView(fakeCx()).render(fakeCx());
  assert.ok(!byId(el, "vbar-tb-t2"), "no bar with the switch off");
  assert.ok(spinners(byId(el, "vtab-tb-t2")), "spinner kept with the switch off");
});

// Owner 12-03 (the widget's look): a hairline between the tab list's rows while the bars are on; off = today's rows.
test("tab list: rows have a separator line between them with the bars on, none with them off", () => {
  fake.spaces = [space("sp1", { tabs: [{ id: "tb-t2", index: 1, status: "working" }, { id: "tb-t3", index: 2, status: "idle" }] })];
  let el = new TabsView(fakeCx()).render(fakeCx());
  assert.equal(byId(el, "vsep-tb-t2"), null, "no line above the first row");
  assert.ok(byId(el, "vsep-tb-t3"), "a line between the rows");
  fake.shared["flockbook.config"] = { file: { progress_bars: "off" } };
  el = new TabsView(fakeCx()).render(fakeCx());
  assert.equal(byId(el, "vsep-tb-t3"), null, "no line with the switch off");
});

// Catches (owner 12-03): clicking a bar row moved its "12 min": the shown tab had less right padding and a × where the
// others had a narrower ⌘ hint. Bar rows now keep the same padding and a 20 px end slot either way.
test("tab list: a bar row's right label stays put when the row becomes the shown tab", () => {
  fake.agents = [agent("t2", "working"), agent("t3", "working")];
  fake.spaces = [space("sp1", { tabs: [{ id: "tb-t2", index: 1, status: "working", active: true }, { id: "tb-t3", index: 2, status: "working" }] })];
  const entry = { kind: "none", fill: null, head: "Working", leftMin: null, spentMin: 12, tip: "Working · 12 min in" };
  fake.shared["flockbook.progress"] = { t2: entry, t3: entry };
  const el = new TabsView(fakeCx()).render(fakeCx());
  assert.equal(byId(el, "vtab-tb-t2")._a.pr, byId(el, "vtab-tb-t3")._a.pr, "same right padding shown or not");
  assert.equal(byId(el, "vclose-tb-t2")._a.size, 20, "the shown tab's × slot");
  assert.equal(byId(el, "vkey-tb-t3")?._a.w, 20, "the other rows' ⌘ hint sits in a slot as wide as the ×");
});

// Owner 12-03 ("fix alignment of percentages and min left to be uniform"): one right-aligned text made "27% · 13m so far"
// and "95% · 6m left" start at different places. Now fixed columns: the percentage, the dot, the time.
test("tab list: working bar labels line up in fixed percentage and time columns", () => {
  fake.agents = [agent("t2", "working"), agent("t3", "working"), agent("t4", "working")];
  fake.spaces = [space("sp1", { tabs: [{ id: "tb-t2", index: 1, status: "working" }, { id: "tb-t3", index: 2, status: "working" }, { id: "tb-t4", index: 3, status: "working" }] })];
  fake.shared["flockbook.progress"] = {
    t2: { kind: "pipeline", fill: 0.27, head: "Round 1 of 3", leftMin: null, spentMin: 13, tip: "x" },
    t3: { kind: "pipeline", fill: 0.95, head: "Round 5", leftMin: 6, spentMin: 3, tip: "x" },
    t4: { kind: "none", fill: null, head: "Working", leftMin: null, spentMin: 12, tip: "x" },
  };
  const el = new TabsView(fakeCx()).render(fakeCx());
  const cols = (t) => ["vpct", "vdot", "vtime"].map((k) => [textOf(byId(el, `${k}-tb-${t}`)), byId(el, `${k}-tb-${t}`)._a.w]);
  // PR #23 review: the columns are as wide as the widest label shown (here "13m so far"), the same on every row.
  assert.deepEqual(cols("t2"), [["27%", 32], ["·", 12], ["13m so far", 64]]);
  assert.deepEqual(cols("t3"), [["95%", 32], ["·", 12], ["6m left", 64]]);
  assert.deepEqual(cols("t4"), [["", 32], ["", 12], ["12m so far", 64]], "a gliding row keeps the columns, time in its place");
});

// Catches (#19 review): a finished turn that ends in an ask (here a merge) showing the green Finished bar on the tab list
// while the notch shows amber: needs-you is one amber bar at the last fill in both.
test("tab list: a done tab that waits on you via an ask is amber at its last fill, not the green Finished bar", () => {
  fake.agents = [agent("t2", "done")];
  fake.spaces = [space("sp1", { tabs: [{ id: "tb-t2", index: 1, status: "done" }] })];
  fake.shared["flockbook.asks"] = { t2: { kind: "merge", pr: 5 } };
  fake.shared["flockbook.progress"] = { t2: { kind: "pipeline", fill: 0.5, head: "Round 2 of 4", leftMin: 8, spentMin: 3, tip: "Review round 2 of 4" } };
  const el = new TabsView(fakeCx()).render(fakeCx());
  assert.ok(byId(el, "vfill-tb-t2"), "bar drawn at the entry's fill");
  assert.equal(textOf(byId(el, "vright-tb-t2")), "needs you");
  assert.match(textOf(byId(el, "vinfo-tb-t2")), /Waiting for you/);
  assert.ok(!/Finished/.test(textOf(byId(el, "vtab-tb-t2"))), "not the Finished bar");
});

// Catches (lag 12-04): a fill glided over the whole 15 s tick, and a running glide makes Herdr redraw the whole tab list
// at the screen's full frame rate, so with any filled working bar the list never stopped redrawing (A/B: drawing 63–68%
// of Herdr's main thread with it, 28–32% without). The glide now ends well inside a second.
test("tab list: a bar's fill glides briefly, not over the whole tick", () => {
  fake.agents = [agent("t2", "working")];
  fake.spaces = [space("sp1", { tabs: [{ id: "tb-t2", index: 1, status: "working" }] })];
  fake.shared["flockbook.progress"] = { t2: { kind: "pipeline", fill: 0.5, head: "Round 2 of 4", leftMin: 8, spentMin: 3, tip: "x" } };
  const el = new TabsView(fakeCx()).render(fakeCx());
  const [prop, policy] = byId(el, "vfill-tb-t2")._a.transition;
  assert.equal(prop, "width");
  assert.ok(policy.duration <= 1000, `the fill's glide lasts ${policy.duration} ms`);
});
