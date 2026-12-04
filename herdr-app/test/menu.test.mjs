import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space } from "./fixtures.mjs";
import { tabItems, spaceItems, openMenu, act, MenuView } from "../mods/flockbook/menu.js";
import { TopView } from "../mods/flockbook/top.js";
import { renameTo } from "../mods/flockbook/rename.js";
import { screenFor } from "../mods/flockbook/state.js";
import { KEY_CONFIG } from "../mods/flockbook/config.js";

const tab = (id, index, extra = {}) => ({ id, index, name: String(index), named: false, active: false, status: null, panes: 1, settled: false, ...extra });

beforeEach(() => {
  reset();
  fake.agents = [agent("t1", "idle", { tab: "tb1" })];
  fake.spaces = [space("sp1", { tabs: [tab("tb1", 1, { active: true }), tab("tb2", 2)] })];
  // plus build: with the tab list on the right (the default) the bar draws no pills; turn it off to right-click one.
  fake.shared["flockbook.tablist"] = false;
});

test("a tab's menu: rename, move, terminal, panes, splits, put away, close; ends of the row lose a move", () => {
  const list = fake.spaces[0].tabs;
  const labels = (items) => items.filter(Boolean).map((i) => i.label);
  assert.deepEqual(labels(tabItems(list[0], { agent: fake.agents[0], list })),
    // plus build: "Summarize this tab" and "Rewrite About line" (the latter only where the About tick can write it).
    ["Rename…", "Move right", "Summarize this tab", "Rewrite About line", "Open terminal", "Show panes", "Split right", "Split down", "Put away", "Close tab"]);
  assert.deepEqual(labels(tabItems(list[1], { list, spaceId: "sp1" })), ["Open", "Rename…", "Move left", "Put away", "Close tab"]);
  assert.deepEqual(labels(spaceItems(fake.spaces[0])), ["New tab here", "Rename…", "Close workspace…"]);
});

test("right-click on a pill opens the menu at the pointer; a menu row runs its command and closes", () => {
  const el = new TopView(fakeCx()).render(fakeCx());
  let stopped = false;
  byId(el, "tab-tb2")._h.on_mouse_down_right?.({}, { stop_propagation: () => { stopped = true; } });
  const o = log.overlays.at(-1);
  assert.ok(stopped);
  assert.equal(o.kind, "popup"); assert.equal(o.at, "pointer"); assert.equal(o.props.view, "menu");
  fake.props = { view: "menu", items: o.props.items, overlay: "o1" };
  const m = new MenuView(fakeCx()).render(fakeCx());
  const i = o.props.items.findIndex((x) => x.label === "Close tab");
  byId(m, `menu-${i}`)._h.on_click({}, fakeCx());
  assert.deepEqual(log.closed, ["o1"]);
  assert.deepEqual(log.run.at(-1), ["tab.close", { id: "tb2" }]);
});

test("a split tab shows its panes; one pane with an agent shows the chat", () => {
  assert.equal(screenFor(tab("tb1", 1)), "tab", "Open tabs in Terminal (the default, owner 12-04): its terminals");
  fake.shared[KEY_CONFIG] = { file: { open_in: "chat" }, bad: false, text: "{}" };   // "Open tabs in": Chat (default Terminal, owner 12-04)
  assert.equal(screenFor(tab("tb1", 1)), "chat");
  assert.equal(screenFor(tab("tb1", 1, { panes: 2 })), "tab");
  act({ act: "panes" });
  assert.equal(fake.shared["flockbook.screen"], "tab");
});

// Owner 12-03: a hand-off tab's menu offers Copy prompt / Copy full prompt / Clear & re-enter. Fails if the rows are missing
// on a hand-off tab, show on any other tab, or offer a second Clear & re-enter while a run is on in that tab.
test("a hand-off tab's menu leads with Copy prompt, Copy full prompt and Clear & re-enter", async () => {
  const { reenterRuns, reentering } = await import("../mods/flockbook/state.js");
  reenterRuns.clear(); reentering.clear();
  const list = fake.spaces[0].tabs;
  const labels = () => tabItems(list[0], { agent: fake.agents[0], list }).filter(Boolean).map((i) => i.label);
  assert.ok(!labels().includes("Copy prompt"), "no hand-off: no rows");
  fake.shared["flockbook.handoff"] = { t1: true };
  assert.deepEqual(labels().slice(0, 4), ["Copy prompt", "Copy full prompt", "Clear & re-enter", "Rename…"]);
  assert.equal(tabItems(list[0], { agent: fake.agents[0], list }).find((i) => i?.label === "Rename…").sep, true, "a line under the rows");
  reenterRuns.set("t1", { id: 1, state: "running", prompt: "Go." });
  assert.ok(labels().includes("Copy prompt") && !labels().includes("Clear & re-enter"), "a run is on: no second one");
  reenterRuns.clear();
});

// The popup closes at the click, so a row runs a mod command and the top bar (which has a task cx) does the work. Fails if
// the click does the read in the closing popup (nothing reaches the clipboard) or the bar drops the command.
test("Copy prompt / Copy full prompt rows copy through the top bar's command", async () => {
  const { command } = await import("../mods/flockbook/top.js");
  const { io } = await import("../mods/flockbook/menu-handoff.js");
  fake.shared["flockbook.handoff"] = { t1: true };
  const list = fake.spaces[0].tabs;
  const items = tabItems(list[0], { agent: fake.agents[0], list }).filter(Boolean);
  fake.props = { view: "menu", items, overlay: "o1" };
  const m = new MenuView(fakeCx()).render(fakeCx());
  byId(m, `menu-${items.findIndex((x) => x?.label === "Copy prompt")}`)._h.on_click({}, fakeCx());
  assert.deepEqual(log.closed, ["o1"]);
  assert.equal(log.run.at(-1)[0], "flockbook.handoff-copy:t1");
  const was = { ...io };
  try {
    io.reader = async () => ({ prompt: "Continue.", file: "/h/handoffs/x.md", seen: { agent: "claude", path: "/l" }, problem: null });
    io.fullReader = async (_a, f) => (f === "/h/handoffs/x.md" ? { text: "FULL" } : { text: null, problem: "no" });
    let copied = null;
    const cx = Object.assign(fakeCx(), { write_to_clipboard: (s) => { copied = s; } });
    command("handoff-copy:t1", cx); await Promise.all(cx.tasks);
    assert.equal(copied, "Continue.");
    command("handoff-full:t1", cx); await Promise.all(cx.tasks);
    assert.equal(copied, "FULL");
    io.reader = async () => ({ prompt: null, file: null, seen: {}, problem: null });
    copied = null;
    command("handoff-copy:t1", cx); await Promise.all(cx.tasks);
    assert.equal(copied, null);
    assert.match(log.notify.at(-1).title, /No re-entry prompt/);
  } finally { Object.assign(io, was); }
});

// Clear & re-enter from the menu types only where the Overview's button would: fails if it calls the helper's reenter for
// an older helper or a non-Claude tab, or types twice for two clicks.
test("Clear & re-enter row: refused with a note when not allowed; one run with (address, prompt, seen) when allowed", async () => {
  const { command } = await import("../mods/flockbook/top.js");
  const { io } = await import("../mods/flockbook/menu-handoff.js");
  const { reenterRuns, reentering } = await import("../mods/flockbook/state.js");
  reenterRuns.clear(); reentering.clear();
  const was = { ...io };
  const seen = { agent: "claude", path: "/logs/t1.jsonl" };
  const calls = [];
  try {
    io.reader = async () => ({ prompt: "Continue.", file: null, seen, problem: null });
    io.reenterer = async (a, text, s) => { calls.push([a, text, s]); return { lines: [{ type: "done", result: "sent", message: "m", keys: "yes" }], error: null }; };
    const cx = Object.assign(fakeCx(), { write_to_clipboard: () => {} });
    io.has = async () => false;
    command("handoff-reenter:t1", cx); await Promise.all(cx.tasks);
    assert.deepEqual(calls, []);
    assert.match(log.notify.at(-1).title, /helper here can't re-enter/);
    io.has = async () => true;
    io.reader = async () => ({ prompt: "Continue.", file: null, seen: { agent: "codex", path: "/l" }, problem: null });
    command("handoff-reenter:t1", cx); await Promise.all(cx.tasks);
    assert.deepEqual(calls, []);
    assert.match(log.notify.at(-1).title, /isn't a Claude tab/);
    io.reader = async () => ({ prompt: "Continue.", file: null, seen, problem: null });
    command("handoff-reenter:t1", cx); command("handoff-reenter:t1", cx); await Promise.all(cx.tasks);
    assert.deepEqual(calls, [["t1", "Continue.", seen]]);
    assert.match(log.notify.at(-1).title, /Re-entered/);
  } finally { Object.assign(io, was); reenterRuns.clear(); reentering.clear(); }
});

// Owner 12-04 (items 6–7): Rename… opens Flockbook's box with the current name in it (Herdr's starts empty), and saving
// an auto-named tab's name unchanged must not freeze it (the old double-click did: the name never followed again).
test("Rename… opens the rename box with the tab's current name", () => {
  const item = tabItems(fake.spaces[0].tabs[1], { list: fake.spaces[0].tabs, spaceId: "sp1" }).find((i) => i?.label === "Rename…");
  act(item);
  const open = log.overlays.find((x) => x?.props?.view === "rename");
  assert.ok(open, "the rename dialog opened");
  assert.deepEqual(open.props, { view: "rename", tab: "tb2", name: "2", auto: true });
});
test("renameTo: unchanged auto name stays automatic; empty gives naming back; typed text is the name", () => {
  assert.equal(renameTo("#12 Login fix", { name: "#12 Login fix", auto: true }), null);
  assert.equal(renameTo("  ", { name: "x", auto: true }), null);
  assert.equal(renameTo("", { name: "201 report", auto: false }), "");
  assert.equal(renameTo("  Payroll   run ", { name: "x", auto: true }), "Payroll run");
});
// Review 12-04: a name someone typed opens as typed ("🔥 Deploy"), so Enter without an edit renames nothing.
test("the rename box shows a typed name with its symbols", () => {
  const named = { ...fake.spaces[0].tabs[1], named: true, name: "🔥 Deploy" };
  fake.spaces[0].tabs[1] = named;
  act({ act: "rename", args: { tab: named.id } });
  const open = log.overlays.filter((x) => x?.props?.view === "rename").at(-1);
  assert.deepEqual(open.props, { view: "rename", tab: "tb2", name: "🔥 Deploy", auto: false });
});
