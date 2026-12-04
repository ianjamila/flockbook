import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { textOf, byId } from "./stub/ui.mjs";
import { fakeCx } from "./fake-cx.mjs";
import { agent, space, passBlockGrace } from "./fixtures.mjs";
import { TopView } from "../mods/flockbook/top.js";
import { KEY_AGENT } from "../mods/flockbook/state.js";
import { KEY_CONFIG } from "../mods/flockbook/config.js";
import { resetHover, HOVER_CLEAR_MS } from "../mods/flockbook/hover.js";
import { KEY_PARKED, TICK_MS } from "../mods/flockbook/parked.js";
import { RESUME_TICK_MS } from "../mods/flockbook/resume.js";

const tab = (id, index, extra = {}) => ({ id, index, name: String(index), named: false, active: false, status: null, panes: 1, zoomed: false, settled: false, settled_at: null, changed_at: null, working_since: null, ...extra });

// plus build: the terminal window's column (bar + terminal) sits inside a frame of resize grips (termresize.js gripFrame): top band, middle row [grip, column, grip], bottom band.
const termInner = (o) => o.layout.children[1].children[1];

beforeEach(() => {
  reset();
  fake.spaces = [space("sp1", { tabs: [tab("tb-t1", 1, { active: true, status: "working", name: "api", named: true }), tab("tb-t2", 2, { status: "done" }),
    tab("tb-t3", 3, { status: "blocked" }), tab("tb-sh", 4), tab("tb-gone", 5, { settled: true })] })];
  fake.agents = [agent("t1", "working", { tab_name: "api" }), agent("t2", "done"), agent("t3", "blocked", { codex: true, program: { key: "codex", name: "Codex", icon: "icons/codex.svg", tint: true, agent: true } }),
    agent("t9", "idle", { space: "sp2" })];
  fake.layout = { id: "root", traffic_lights: [18, 22], children: [{ id: "sidebar", hidden: true }, { id: "screen", active: "chat" }] };
  // plus build: the tab list on the right (tabs.js) is on by default and then the bar shows only the shown tab's name, so these tests turn it off to look at the pills.
  fake.shared["flockbook.tablist"] = false;
  passBlockGrace();   // plus build: t3 is blocked past the grace
});

// plus build: with the tab list on the right showing, the bar holds only the shown tab's name (no pills, no close button).
test("tab list on: the bar shows just the shown tab's name, and the list button", () => {
  fake.shared["flockbook.tablist"] = true;
  const el = new TopView(fakeCx()).render(fakeCx());
  assert.equal(byId(el, "tab-tb-t2"), null, "no pills");
  assert.match(textOf(byId(el, "tab-title")), /api/);
  assert.ok(byId(el, "tablist"));
});

test("one tab per tab of the shown space: named, else its agent, else its number", () => {
  const el = new TopView(fakeCx()).render(fakeCx());
  assert.ok(byId(el, "tab-tb-t1") && byId(el, "tab-tb-t2") && byId(el, "tab-tb-t3") && byId(el, "tab-tb-sh"));
  assert.equal(byId(el, "tab-tb-gone"), null, "a settled tab has no pill");
  assert.match(textOf(byId(el, "tab-tb-t1")), /api/);
  assert.match(textOf(byId(el, "tab-tb-t3")), /Codex/);
  assert.match(textOf(byId(el, "tab-tb-sh")), /^4/);
  assert.deepEqual(log.order, ["t1", "t2", "t3"]);
});

test("status marks: spinner while working, check when done, dot when blocked, ring when idle", () => {
  const el = new TopView(fakeCx()).render(fakeCx());
  const kids = (id) => byId(el, id).kids;
  assert.ok(kids("tab-tb-t1").some((k) => k.tag === "svg" && k._a.path.endsWith("spinner.svg") && k._a.spin === 900));
  assert.ok(kids("tab-tb-t2").some((k) => k.tag === "svg" && k._a.path.endsWith("check.svg")));
  assert.ok(kids("tab-tb-t3").some((k) => k.tag === "div" && k._a.bg === "#blocked"));
  assert.ok(kids("tab-tb-sh").some((k) => k.tag === "div" && k._a.border_color === "#dim"));
});

// Owner 12-04: "Open tabs in" defaults to Terminal. Fails if an agent tab still opens on the chat by default.
test("Open tabs in Terminal (the default): an agent tab opens on its terminals, by click and when the shown tab changes", () => {
  const el = new TopView(fakeCx()).render(fakeCx());
  byId(el, "tab-tb-t2")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["tab.select", { id: "tb-t2" }], ["layout.select", { stack: "screen", child: "tab" }]]);
  log.run = [];
  new TopView(fakeCx()).sync();
  assert.deepEqual(log.run, [["layout.select", { stack: "screen", child: "tab" }]], "first look: the agent tab's terminals");
});

test("a click on a tab selects it: the chat for an agent tab, its terminals for a shell tab", () => {
  fake.shared[KEY_CONFIG] = { file: { open_in: "chat" }, bad: false, text: "{}" };   // "Open tabs in": Chat (default Terminal, owner 12-04)
  const el = new TopView(fakeCx()).render(fakeCx());
  byId(el, "tab-tb-t2")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["tab.select", { id: "tb-t2" }], ["layout.select", { stack: "screen", child: "chat" }]]);
  log.run = [];
  byId(el, "tab-tb-sh")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run, [["tab.select", { id: "tb-sh" }], ["layout.select", { stack: "screen", child: "tab" }]]);
});

test("the screen follows the shown tab when it changes (keys, new tab), not otherwise", () => {
  fake.shared[KEY_CONFIG] = { file: { open_in: "chat" }, bad: false, text: "{}" };   // "Open tabs in": Chat (default Terminal, owner 12-04)
  const top = new TopView(fakeCx());
  top.sync();
  assert.deepEqual(log.run, [["layout.select", { stack: "screen", child: "chat" }]], "first look: the agent tab's chat");
  log.run = [];
  top.sync();
  assert.deepEqual(log.run, [], "a screen picked by hand stays while the tab stays");
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-sh"; });
  top.sync();
  assert.deepEqual(log.run, [["layout.select", { stack: "screen", child: "tab" }]]);
  fake.agents.push(agent("t5", "idle", { tab: "tb-sh" }));
  top.sync();
  assert.deepEqual(log.run.at(-1), ["layout.select", { stack: "screen", child: "chat" }], "an agent started in the shell tab");
});

test("key commands: move the tab, open the terminal, Needs you", () => {
  const top = new TopView(fakeCx());
  top.command("move-right");
  assert.deepEqual(log.run.at(-1), ["tab.move", { id: "tb-t1", index: 2 }]);
  log.run = [];
  top.command("move-left");
  assert.deepEqual(log.run, [], "the first tab cannot move left");
  top.command("terminal");
  assert.deepEqual(termInner(log.overlays.at(-1)).children[1].content, { terminal: "t1" });
  top.command("needs");
  assert.deepEqual(log.run.at(-1), ["layout.select", { stack: "screen", child: "needs" }]);
});

test("the sidebar button shows and hides the sidebar; with it open the button lives in the sidebar", async () => {
  let el = new TopView(fakeCx()).render(fakeCx());
  assert.equal(byId(el, "needs"), null, "no Needs you in the top bar");
  byId(el, "sidebar")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run.at(-1), ["layout.show", { id: "sidebar" }]);
  el = new TopView(fakeCx()).render(fakeCx());
  assert.equal(byId(el, "sidebar"), null, "open: no button in the bar");
  const { SideView } = await import("../mods/flockbook/side.js");
  byId(new SideView(fakeCx()).render(fakeCx()), "side-toggle")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run.at(-1), ["layout.hide", { id: "sidebar" }]);
  byId(el, "new")._h.on_click({}, fakeCx());
  // s41: Flockbook's own + menu (one Claude row per account), not Herdr's new-menu.
  assert.deepEqual([log.overlays.at(-1).mod, log.overlays.at(-1).props?.view], ["flockbook", "new"]);
});

test("the sidebar state starts from the app's saved layout state", async () => {
  const { loadSidebar, sidebarShown } = await import("../mods/flockbook/state.js");
  const h = await import("./stub/herdr.mjs");
  fake.readText = (p) => (p.endsWith("/layouts/.state/flockbook.json") ? JSON.stringify({ nodes: { sidebar: { hidden: false } } }) : null);
  await loadSidebar();
  assert.equal(sidebarShown(), true);
  fake.readText = null;
});

test("no tabs: a plain note, and + stays", () => {
  fake.agents = []; fake.spaces[0].tabs = [];
  const el = new TopView(fakeCx()).render(fakeCx());
  assert.match(textOf(el), /No tabs in this space/);
  assert.ok(byId(el, "new"));
});

test("only the shown tab has a close button; it closes that tab without selecting it", () => {
  const el = new TopView(fakeCx()).render(fakeCx());
  assert.equal(byId(el, "close-tb-t2"), null);
  let stopped = false;
  byId(el, "close-tb-t1")._h.on_click({}, { ...fakeCx(), stop_propagation() { stopped = true; } });
  assert.deepEqual(log.run, [["tab.close", { id: "tb-t1" }]]);
  assert.ok(stopped);
});

test("the chat shows an agent of the shown tab, none for a shell tab", async () => {
  const { currentAgent } = await import("../mods/flockbook/state.js");
  fake.shared[KEY_AGENT] = "t2";
  assert.equal(currentAgent().address, "t1", "a pick in another tab is ignored");
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-sh"; });
  assert.equal(currentAgent(), null);
});

test("Terminal opens the agent's own terminal in a window with a Close bar", async () => {
  const el = new TopView(fakeCx()).render(fakeCx());
  byId(el, "terminal")._h.on_click({}, fakeCx());
  const o = log.overlays.at(-1);
  assert.equal(o.kind, "window"); assert.equal(o.key, "flockbook-terminal");
  assert.deepEqual(termInner(o).children[1].content, { terminal: "t1" });
  assert.deepEqual(termInner(o).children[0].content.props, { view: "termbar", terminal: "t1", name: "api" });
  const { TermBar } = await import("../mods/flockbook/termbar.js");
  fake.props = { view: "termbar", name: "api", overlay: "o9" };
  const bar = new TermBar(fakeCx()).render(fakeCx());
  assert.match(textOf(bar), /api.*Terminal/);
  assert.equal(termInner(o).children[1].padding, undefined, "no inset around the terminal");
  assert.equal(o.frame, "none"); assert.equal(o.layout.radius, 16);
  assert.ok(byId(bar, "term-close"));
});

test("ctrl-` / Terminal toggles: a second press closes the window; Close forgets it", async () => {
  const el = new TopView(fakeCx()).render(fakeCx());
  byId(el, "terminal")._h.on_click({}, fakeCx());
  assert.equal(log.overlays.length, 1); assert.equal(fake.shared["flockbook.terminal"], "o1");
  byId(el, "terminal")._h.on_click({}, fakeCx());
  assert.equal(log.overlays.length, 1, "not opened again"); assert.deepEqual(log.closed, ["o1"]);
  assert.equal(fake.shared["flockbook.terminal"], null);
  byId(el, "terminal")._h.on_click({}, fakeCx());
  const { TermBar } = await import("../mods/flockbook/termbar.js");
  fake.props = { view: "termbar", name: "api", overlay: "o1" };
  byId(new TermBar(fakeCx()).render(fakeCx()), "term-close")._h.on_click({}, fakeCx());
  assert.equal(fake.shared["flockbook.terminal"], null);
});

test("a tab with no agent and no panes: no Terminal button", () => {
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-sh"; });
  fake.panes = [{ pane: "p-m", terminal: null, mod: "flockbook", tab: "tb-sh", title: "Flockbook", focused: true }];
  assert.equal(byId(new TopView(fakeCx()).render(fakeCx()), "terminal"), null, "a mod pane is not a terminal");
  fake.panes = [];
  assert.equal(byId(new TopView(fakeCx()).render(fakeCx()), "terminal"), null);
});

// Issue #11, item 5: an agent that stopped reporting its status (hc lists it as zsh) leaves a tab with no agent.
// The Terminal button and ctrl-` then open the tab's focused terminal, else its first one.
test("a tab with no agent: Terminal and ctrl-` open its focused terminal, else its first", () => {
  fake.spaces[0].tabs.forEach((x) => { x.active = x.id === "tb-sh"; });
  const zsh = { key: "zsh", name: "zsh", icon: "icons/zsh.svg", tint: true, agent: false, shell: true };
  const pane = (p, terminal, focused) => ({ pane: p, terminal, tab: "tb-sh", title: "", cwd: "/w/app", branch: "main", status: null, app: null, program: zsh, focused, zoomed: false, movable: true });
  fake.panes = [{ pane: "p-m", terminal: null, mod: "flockbook", tab: "tb-sh", title: "Flockbook", focused: false },
    pane("p-s1", "s1", false), pane("p-s2", "s2", true), { ...pane("p-x", "t1", true), tab: "tb-t1" }];
  const top = new TopView(fakeCx());
  const el = top.render(fakeCx());
  assert.ok(byId(el, "terminal"), "the button shows");
  byId(el, "terminal")._h.on_click({}, fakeCx());
  assert.deepEqual(termInner(log.overlays.at(-1)).children[1].content, { terminal: "s2" }, "the button: the focused pane");
  fake.shared["flockbook.terminal"] = null;
  top.command("terminal");
  assert.deepEqual(termInner(log.overlays.at(-1)).children[1].content, { terminal: "s2" }, "ctrl-`: the same terminal");
  fake.shared["flockbook.terminal"] = null;
  fake.panes[2].focused = false;
  top.command("terminal");
  assert.deepEqual(termInner(log.overlays.at(-1)).children[1].content, { terminal: "s1" }, "none focused: the first terminal pane");
  assert.deepEqual(termInner(log.overlays.at(-1)).children[0].content.props, { view: "termbar", terminal: "s1", name: "zsh" });
});

// Tab drag. Each pill is 80 px wide, 10 px apart, from x = 100: tb-t1, tb-t2, tb-t3, tb-sh.
const X = { "tb-t1": 100, "tb-t2": 190, "tb-t3": 280, "tb-sh": 370 };
const at = (id, dx) => ({ button: "left", click_count: 1, modifiers: {}, position: { x: X[id] + dx, y: 20 },
  local_position: { x: dx, y: 10 }, bounds: { x: X[id], y: 10, width: 80, height: 30 } });
const pill = (el, id) => byId(el, `tab-${id}`);
function press(el, id, dx = 20) { pill(el, id)._h.on_mouse_down(at(id, dx), fakeCx()); }
function move(el, id, dx) { pill(el, id)._h.on_mouse_move(at(id, dx), fakeCx()); }
function release(el, id, dx) { byId(el, "tabs")._h.on_mouse_up(at(id, dx), fakeCx()); }
const render = () => new TopView(fakeCx()).render(fakeCx());

test("drag a tab right: the line shows after the tab under the pointer, release moves it there once", () => {
  let el = render();
  press(el, "tb-t1"); move(el, "tb-t1", 30); move(el, "tb-t3", 60);
  el = render();
  const line = byId(pill(el, "tb-t3"), "drop-line");
  assert.ok(line, "the insertion line is on tb-t3");
  assert.ok(line._a.right !== undefined && line._a.left === undefined, "on its right side");
  assert.equal(byId(el, "drop-line") === line, true, "one line only");
  assert.ok(pill(el, "tb-t1")._a.opacity < 1, "the dragged tab is dimmed");
  release(el, "tb-t3", 60);
  assert.deepEqual(log.run, [["tab.move", { id: "tb-t1", index: 3 }]]);
  assert.equal(byId(render(), "drop-line"), null, "the line goes after the drop");
});

test("drag a tab left: before the tab under the pointer", () => {
  let el = render();
  press(el, "tb-sh"); move(el, "tb-sh", 10); move(el, "tb-t2", 15);
  el = render();
  assert.ok(byId(pill(el, "tb-t2"), "drop-line")._a.left !== undefined, "on tb-t2's left side");
  release(el, "tb-t2", 15);
  assert.deepEqual(log.run, [["tab.move", { id: "tb-sh", index: 2 }]]);
});

test("the place is counted from the pointer on the pill, so a scrolled bar gives the same place", () => {
  let el = render();
  const shift = (e) => ({ ...e, position: { x: e.position.x - 250, y: 20 }, bounds: { ...e.bounds, x: e.bounds.x - 250 } });
  pill(el, "tb-t1")._h.on_mouse_down(shift(at("tb-t1", 20)), fakeCx());
  pill(el, "tb-t1")._h.on_mouse_move(shift(at("tb-t1", 30)), fakeCx());
  pill(el, "tb-t2")._h.on_mouse_move(shift(at("tb-t2", 70)), fakeCx());
  byId(el, "tabs")._h.on_mouse_up(shift(at("tb-t2", 70)), fakeCx());
  assert.deepEqual(log.run, [["tab.move", { id: "tb-t1", index: 2 }]]);
});

test("a press that moves less than 4 px is a click: the tab is shown, nothing moves", () => {
  const el = render();
  press(el, "tb-t2"); move(el, "tb-t2", 23);
  assert.equal(byId(render(), "drop-line"), null);
  pill(el, "tb-t2")._h.on_click({}, fakeCx());
  release(el, "tb-t2", 23);
  assert.deepEqual(log.run.map((r) => r[0]), ["tab.select", "layout.select"]);
});

test("a drag back to its own place moves nothing and does not select the tab", () => {
  const el = render();
  press(el, "tb-t2"); move(el, "tb-t2", 70); move(el, "tb-t1", 70);
  assert.equal(byId(render(), "drop-line"), null, "right after tb-t1 is where tb-t2 already is");
  pill(el, "tb-t2")._h.on_click({}, fakeCx());
  release(el, "tb-t1", 70);
  assert.deepEqual(log.run, []);
});

test("leaving the tab bar cancels: no line, the tab is not dimmed, the release moves nothing", () => {
  let el = render();
  press(el, "tb-t1"); move(el, "tb-t1", 30); move(el, "tb-t3", 60);
  byId(el, "tabs")._h.on_hover(false, fakeCx());
  el = render();
  assert.equal(byId(el, "drop-line"), null);
  assert.equal(pill(el, "tb-t1")._a.opacity, undefined);
  release(el, "tb-t3", 60);
  move(el, "tb-t3", 60);
  assert.equal(byId(render(), "drop-line"), null, "moving over it again with no press starts nothing");
  assert.deepEqual(log.run, []);
});

test("another mouse button, or a press outside the bar, cancels the drag", () => {
  let el = render();
  press(el, "tb-t1"); move(el, "tb-t1", 30); move(el, "tb-t3", 60);
  pill(el, "tb-t3")._h.on_mouse_down_right(at("tb-t3", 60), { ...fakeCx(), stop_propagation() {} });
  assert.equal(log.overlays.length, 0, "the right press only cancels; no menu during a drag");
  release(el, "tb-t3", 60);
  assert.deepEqual(log.run, []);
  el = render();
  press(el, "tb-t1"); move(el, "tb-t1", 30); move(el, "tb-t3", 60);
  byId(el, "tabs")._h.on_mouse_down_out(at("tb-t3", 60), fakeCx());
  release(el, "tb-t3", 60);
  assert.deepEqual(log.run, []);
});

test("a release on the bar's edge, outside the pills, ends the press: a later move starts nothing", () => {
  let el = render();
  press(el, "tb-t1");
  byId(el, "tabs")._h.on_mouse_up(at("tb-t1", -6), fakeCx());
  move(el, "tb-t1", 30); move(el, "tb-t3", 60);
  el = render();
  assert.equal(byId(el, "drop-line"), null, "no drag without a press");
  assert.equal(pill(el, "tb-t1")._a.opacity, undefined);
  pill(el, "tb-t1")._h.on_click({}, fakeCx());
  assert.deepEqual(log.run.map((r) => r[0]), ["tab.select", "layout.select"], "the next click is a click");
});

test("a drag released on the bar's edge drops at the last place shown", () => {
  const el = render();
  press(el, "tb-t1"); move(el, "tb-t1", 30); move(el, "tb-t3", 60);
  byId(el, "tabs")._h.on_mouse_up(at("tb-sh", 85), fakeCx());
  assert.deepEqual(log.run, [["tab.move", { id: "tb-t1", index: 3 }]]);
  assert.equal(byId(render(), "drop-line"), null);
});

test("the spinner: one turn per 900 ms (Herdr draws about 30 frames a second: 13 degrees a frame), a short arc over a faint ring", async () => {
  const { SPIN_MS } = await import("../mods/flockbook/state.js");
  const { readFileSync } = await import("node:fs");
  assert.ok(SPIN_MS >= 900 && SPIN_MS <= 1000, String(SPIN_MS));
  const svg = readFileSync(new URL("../mods/flockbook/icons/spinner.svg", import.meta.url), "utf8");
  // The ring: a full circle, faint, that does not seem to move while the arc turns.
  const ring = /<circle[^>]*r="([\d.]+)"[^>]*stroke-opacity="([\d.]+)"/.exec(svg);
  assert.ok(ring && Number(ring[2]) <= 0.4, "a faint full ring");
  // The arc: a quarter turn on the same circle (radius as the ring's; not large-arc).
  const arc = /<path d="M([\d.]+) ([\d.]+)a([\d.]+) ([\d.]+) 0 0 1 ([\d.-]+) ([\d.-]+)"/.exec(svg);
  assert.ok(arc, svg);
  assert.equal(arc[3], ring[1]);
  assert.equal(Math.abs(Number(arc[5])), Number(arc[3]), "a quarter turn: as far across as the radius");
  assert.equal(Math.abs(Number(arc[6])), Number(arc[3]), "and as far down");
});

test("the tab row scrolls sideways with no scrollbar drawn over the pills", () => {
  const row = byId(new TopView(fakeCx()).render(fakeCx()), "tab-scroll");
  assert.ok("overflow_x_scroll" in row._a, "wheel and trackpad still scroll it");
  assert.ok(!("overflow_x_scrollbar" in row._a), "no bar");
});

// #28: the hover card's body was built for every pill / row on every redraw (~30×/s while a loop runs). Only the one under
// the pointer builds it; fails if every row builds its body again, or if the body vanishes while the pointer crosses to it.
const card = (el, tabId) => byId(el, `hc-pill-${tabId}`)._a.content;
const hasBody = (el, tabId) => Boolean(byId(card(el, tabId), `hv-body-${tabId}`));
test("tab hover: only the pill under the pointer builds its card body", () => {
  resetHover();
  const cx = fakeCx(), v = new TopView(cx);
  let el = v.render(cx);
  assert.ok(!hasBody(el, "tb-t1") && !hasBody(el, "tb-t2"), "no body before any hover");
  const hx = fakeCx();
  byId(el, "tab-tb-t1")._h.on_hover(true, hx);
  assert.equal(hx.notified, 1, "a redraw builds the card");
  el = v.render(cx);
  assert.ok(hasBody(el, "tb-t1"), "the hovered pill has its body");
  assert.ok(!hasBody(el, "tb-t2") && !hasBody(el, "tb-t3"), "the others do not");
  // Another pill takes over at once.
  byId(el, "tab-tb-t2")._h.on_hover(true, hx);
  el = v.render(cx);
  assert.ok(hasBody(el, "tb-t2") && !hasBody(el, "tb-t1"));
  // Leaving clears it after the close delay.
  byId(el, "tab-tb-t2")._h.on_hover(false, hx);
  assert.ok(hasBody(v.render(cx), "tb-t2"), "still there right after leaving");
  hx.timers.find((x) => x.once && x.ms === HOVER_CLEAR_MS).f(hx);
  assert.ok(!hasBody(v.render(cx), "tb-t2"), "gone after the delay");
});

test("tab hover: the pointer crossing from the pill to its open card keeps the body", () => {
  resetHover();
  const cx = fakeCx(), v = new TopView(cx), hx = fakeCx();
  let el = v.render(cx);
  byId(el, "tab-tb-t1")._h.on_hover(true, hx);
  el = v.render(cx);
  byId(el, "tab-tb-t1")._h.on_hover(false, hx);
  card(el, "tb-t1")._h.on_hover(true, hx);   // onto the card before the delay ends
  hx.timers.find((x) => x.once && x.ms === HOVER_CLEAR_MS).f(hx);
  assert.ok(hasBody(v.render(cx), "tb-t1"), "its Summarize / Rewrite links stay clickable");
});

// #28: a timer's tick that found nothing new redrew every copy of the bar. Fails if the parked or resume tick notifies
// again with unchanged data; the second half guards the opposite (a changed value must still redraw).
test("top bar: the 3 s parked tick and the resume tick redraw only when what they show changed", async () => {
  const cx = fakeCx();
  new TopView(cx);
  await cx.settle();
  const tick = async (ms) => { const before = cx.notified; cx.timers.find((x) => !x.once && x.ms === ms).f(cx); await cx.settle(); return cx.notified - before; };
  assert.equal(await tick(TICK_MS), 0, "parked: nothing kept, nothing changed");
  assert.equal(await tick(RESUME_TICK_MS), 0, "resume: no offer before or after");
  fake.shared[KEY_PARKED] = { "t/gone": { job: "j", session: "s", status: "idle", kind: null, name: null, changed: 1, finished: null, seen: null } };
  assert.equal(await tick(TICK_MS), 1, "parked: a record the tick dropped redraws");
});

// Catches: every copy of the bar running the shared ticks (the screen sync every 300 ms, the notch's timer every 500 ms): a
// layout.select per copy, and a notch firing per copy; and a dead owner copy never replaced.
test("the screen sync runs in one copy; another takes over when the owner stops ticking", () => {
  const cxA = fakeCx(), cxB = fakeCx();
  const a = new TopView(cxA), b = new TopView(cxB);
  const sync = (cx) => cx.timers.find((t) => t.ms === 300).f;
  const syncs = () => log.run.filter(([n]) => n === "layout.select").length;
  const T = 5_000_000, real = Date.now;
  try {
    Date.now = () => T; sync(cxA)();
    assert.equal(syncs(), 1, "the owner selected the screen");
    // The other copy does not even look (the sync reads Herdr's lists): it would otherwise run every 300 ms in every copy.
    let reads = 0; const lists = fake.spaces;
    Object.defineProperty(fake, "spaces", { get() { reads++; return lists; }, set() {}, configurable: true });
    try { sync(cxB)(); } finally { Object.defineProperty(fake, "spaces", { value: lists, writable: true, configurable: true, enumerable: true }); }
    assert.equal(reads, 0, "a copy that does not hold the claim runs nothing");
    fake.spaces[0].tabs.forEach((t) => { t.active = t.id === "tb-t2"; });
    Date.now = () => T + 300; sync(cxA)(); sync(cxB)();
    assert.equal(syncs(), 2, "the tab changed: still one select, from the owner");
    // The owner (A) stops (its view is gone); B takes over once the claim has run out, and does not put the screen back.
    Date.now = () => T + 600; sync(cxB)();
    assert.equal(syncs(), 2, "within the claim: B waits");
    Date.now = () => T + 600 + 2000; sync(cxB)();
    assert.equal(syncs(), 2, "B took over from the last synced screen: nothing to select again");
    fake.spaces[0].tabs.forEach((t) => { t.active = t.id === "tb-t1"; });
    Date.now = () => T + 3000; sync(cxB)();
    assert.equal(syncs(), 3, "and B follows the next tab change");
  } finally { Date.now = real; }
  void a; void b;
});

test("the notch's timer is spawned by the claim's holder only", () => {
  const cxA = fakeCx(), cxB = fakeCx();
  new TopView(cxA); new TopView(cxB);
  const fire = (cx) => { const n = cx.tasks.length; cx.timers.find((t) => t.ms === 500).f(cx); return cx.tasks.length - n; };
  const real = Date.now;
  try {
    Date.now = () => 6_000_000;
    assert.deepEqual([fire(cxA), fire(cxB)], [1, 0], "A holds it");
    Date.now = () => 6_000_000 + 3000;   // A stopped; its claim ran out
    assert.deepEqual([fire(cxB), fire(cxA)], [1, 0], "B took it over");
  } finally { Date.now = real; }
});
