// The "tabs" view: the shown space's tabs as a list down the right of the window, like VS Code's terminal
// list, so every tab stays in sight however many there are (the top bar's strip scrolls them out of view).
// Two blocks in the layout's "tablist" column: props.part "head" (the space's name, the count, New tab and
// Hide; window_drag like the top bar) and "list" (one row per tab). Per row: the program's icon, the status
// mark, the tab's name (background work in words on a second line), then a bell when the session waits for you, the "moved here" badge, and × on the
// shown tab (else a faint ⌘1–⌘9 hint). The shown tab scrolls into sight. Click shows the tab, a double-click keeps its topic as its name (or renames), right-click is
// the tab menu, and press-and-drag reorders. While the list shows, the top bar hides its own strip. On the Overview it
// lists every workspace's tabs; on Needs you and Finished only the tabs those screens list (owner 11-28), and there a
// click shows the tab in the screen's middle instead of opening it, as the screen's own list did (owner 11-29).
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { theme, run, openOverlay, props, shared, settings } from "herdr";
import { spaces, withSnapshot } from "./parked.js";
import { spaceTitle } from "./machines.js";
import { openMenu, tabItems, suggestBadge } from "./menu.js";
import { watchGrace, spaceTabs, shownScreen, openTab, tabAgents, tabLabel, sessionTitle, subStatus, tabStatus, needReason, keepOrRename, showTab, closeTab, icon, toggleTablist, answerInTerminal, noteWidth, KEY_LIST_W, needing, finished, requestPick, shownOn } from "./state.js";
import { elicitOf, nowOf } from "./asks.js";
import { barLook, barColor, markFor, progressOf, progressOn, colWidths, tint } from "./progress.js";
import { withHover } from "./hover.js";
import { statusMark, BAR_H } from "./top.js";
import { dragger, dropPlace } from "./drag.js";
import { movedBadge, badgeTip } from "./automove.js";
import { setting } from "./config.js";
import { newMenuSpec } from "./newmenu.js";   // s43: the + menu sized for the account names

// The row being dragged up or down: one at a time, so every copy of the list draws from it.
const drag = dragger("y");

// <pure>
const NEED_WORDS = { question: "waits for your answer", merge: "waits for your merge", round: "waits for your review round", migration: "waits for your migration go", reply: "asks you to reply" };
// A row's text, second line and tooltip. `label`: the tab's name; `ss`: the background work ({ hint, tip },
// subStatus) or null; `title`: the session's title; `need`: why it waits for the owner (needReason) or null;
// `index`: the tab's position in its space, from 1 (⌘1–⌘9 select tabs 1–9). Background work shows in words
// on a second line (`sub`), so the name keeps its room.
export function rowParts({ label, ss, title, need, index }) {
  const lines = [];
  const head = title ?? label;
  if (head) lines.push(head);
  if (ss?.tip) lines.push(ss.tip);
  if (need) lines.push(`Needs you: ${NEED_WORDS[need] ?? "waits for you"}.`);
  const key = index >= 1 && index <= 9 ? `⌘${index}` : null;
  if (key) lines.push(key);
  const sub = ss?.hint || null;
  // The second line says what the symbols in front of the name mean (the tab-title hook puts them there), so
  // the name drops them; emoji only, so "#1841 …" keeps its "#".
  // The ask's symbol (🔁 extra round, 🔀 merge …) stays in front of the name: the owner looks for it (11-12).
  const bare = sub ? stripGlyphs(label) : label;
  const text = ss?.askGlyph && !bare.includes(ss.askGlyph) ? `${ss.askGlyph} ${bare}` : bare;
  return { text, sub, tip: lines.join(" — ") || null, bell: Boolean(need), key };
}
export function stripGlyphs(s) {
  const out = String(s ?? "").replace(/^(?:[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]|\s)+/u, "");
  return out || String(s ?? "");
}
// The head's line: the space's name and how many tabs ("webshop · 7"); no space: "Tabs".
export function headText(spaceName, n) {
  return spaceName ? `${spaceName} · ${n}` : `Tabs · ${n}`;
}
// What the list shows on `screen` (shownScreen): "all" on the Overview, every workspace's tabs (owner 11-14 s29: "when
// im in overview, it should show all running sessions in all workspaces … instead of just the last workspace i
// visited"); "needs" / "finished" on those screens, only their own tabs from every workspace (owner 11-28: "on the
// finished tab and needs you tab show only the terminals/tabs for those categories not everything. everything will just
// be shown on the overview"); else "space", the shown workspace's.
export function listMode(screen) {
  if (screen === "overview") return "all";
  if (screen === "needs" || screen === "finished") return screen;
  return "space";
}
// The head's line on a screen that lists one kind of tab ("Needs you · 2"); and the line when it has none.
export function kindHeadText(mode, n) {
  return `${mode === "needs" ? "Needs you" : "Finished"} · ${n}`;
}
export function kindEmptyText(mode) {
  return mode === "needs" ? "Nothing waits for you" : "Nothing finished";
}
// The rows of the "all" list: per workspace with tabs (in the sidebar's order), a heading { kind: "space", space,
// text: "eaglewatch · 5 · 2 waiting", open: the tab a click on it shows (the workspace's shown tab, else its first) },
// then its tabs { kind: "tab", space, tab, waits }; put-away tabs (tab.settle) left out, as in the Overview. Tabs that
// wait on you (`waits(tab)`: a question, an ask, results to read) lead their workspace's group, each part in tab order.
// `title(space)`: the workspace's name (machines.js spaceTitle, "api on pc-wsl"). `keep(tab)`: only the tabs it keeps
// (Needs you / Finished list only theirs); a workspace left with none gets no heading.
export function allRows(spaceList, title, waits = () => false, keep = () => true) {
  const out = [];
  for (const s of spaceList ?? []) {
    const tabs = (s.tabs ?? []).filter((t) => !t.settled && keep(t));
    if (!tabs.length) continue;
    const marked = tabs.map((tab) => ({ kind: "tab", space: s, tab, waits: Boolean(waits(tab)) }));
    const n = marked.filter((r) => r.waits).length;
    out.push({ kind: "space", space: s, open: tabs.find((t) => t.active) ?? tabs[0], text: `${title(s)} · ${tabs.length}${n ? ` · ${n} waiting` : ""}` });
    out.push(...marked.filter((r) => r.waits), ...marked.filter((r) => !r.waits));
  }
  return out;
}
export function allHeadText(n) {
  return `All workspaces · ${n}`;
}
// Owner 11-13 ("can the claude icon be dancing when its working"): an agent's icon dances while its tab works
// (tabStatus "working", background work included) and the `dance` setting is not off. A shell tab, a tab that waits
// on you, and a finished one stay still.
export function dances({ agent, status, setting }) {
  return Boolean(agent) && status === "working" && setting !== "off";
}
// The dance: a hop (up and back, twice) per sway (left to right and back), both native loops.
export const DANCE = { hop: { from: 0, to: -2.5, period: 460, easing: "ease-out" }, sway: { from: -1.5, to: 1.5, period: 920 } };
// </pure>

// The program's icon (Claude Code, a shell…): tinted glyphs in the row's colour, pictures as they are; a tab
// with no agent shows the terminal glyph. `dance`: the wrapper's id when it dances (dances above), else null.
function programMark(a, t, color, dance = null) {
  const p = a?.program;
  const mark = p?.icon ? (p.tint ? svg(p.icon).size(14).flex_none().text_color(color) : image(p.icon).size(14).flex_none())
    : svg(icon("terminal")).size(14).flex_none().text_color(t.muted);
  if (!dance) return mark;
  // One wrapper runs both loops (one per property): it sways and hops. Natively, only while drawn. One element, not
  // two: each animation frame rebuilds every element of the list (lag 12-04).
  return div().id(dance).relative().flex_none().loop("left", DANCE.sway).loop("top", DANCE.hop).child(mark);
}

// A tab that waits on you: a question / ask (needReason, the row's bell) or results / a merge to see (subStatus owner).
const waitsOnYou = (tab) => { const a = tabAgents(tab.id)[0]; return Boolean((a && needReason(a)) || subStatus(tab)?.owner); };

// On Needs you / Finished: the addresses that screen lists (needing() / finished()); else null.
function listedFor(mode) {
  if (mode !== "needs" && mode !== "finished") return null;
  return new Set((mode === "needs" ? needing() : finished()).map((a) => a.address));
}
// Whether a tab is one that screen lists (an agent of it is listed); else null.
function keepFor(mode, listed = listedFor(mode)) {
  return listed ? (tab) => tabAgents(tab.id).some((a) => listed.has(a.address)) : null;
}

// The progress bar under a row's text (progress.js barLook; owner 12-02, the look of task-progress-widget). `trackW`: the
// track's width in px. A new fill glides to its width in FILL_MS; no fill: a block glides back and forth. `color`: the
// tone's colour (progress.js barColor: Claude orange / amber / green, owner 12-03).
// FILL_MS stays short (lag 12-04): while a glide runs, Herdr redraws the whole list at the screen's full frame rate, and a
// glide over the whole tick never ended (fills move every tick).
const BAR_H_PX = 4, SHINE_W = 18, FILL_MS = 600;
const GLIDE = { period: 2400, easing: "ease-in-out" }, SHINE = { period: 1600 };
function progressBar(look, id, t, trackW, color) {
  // Each tint painted by its own box (tint), not by a child box with an opacity; an unreadable colour keeps the child.
  const shade = (el, c, a) => { const own = tint(c, a); return own ? el.bg(own) : el.child(div().absolute().inset_0().bg(c).opacity(a)); };
  const track = shade(div().id(`vbar-${id}`).relative().w_full().h(BAR_H_PX).flex_none().rounded(2).overflow_hidden(), t.dim, 0.35);
  if (look.fill == null) {
    const seg = Math.round(trackW / 4);
    return track.child(div().id(`vglide-${id}`).absolute().top(0).left(0).h(BAR_H_PX).w(seg).rounded(2).bg(color)
      .loop("left", { from: 0, to: Math.max(0, trackW - seg), ...GLIDE }));
  }
  const w = Math.round(Math.min(1, Math.max(0, look.fill)) * trackW);
  const fill = shade(div().id(`vfill-${id}`).absolute().top(0).left(0).h(BAR_H_PX).w(w).rounded(2).overflow_hidden()
    .transition("width", { duration: FILL_MS, easing: "ease-out" }), color, 0.75);
  // Working only: a lighter pill swings over the filled part.
  if (look.tone === "working" && w > SHINE_W) fill.child(div().id(`vshine-${id}`).absolute().top(0).left(0).h(BAR_H_PX).w(SHINE_W).rounded(2).bg(color)
    .loop("left", { from: 0, to: w - SHINE_W, ...SHINE }));
  return track.child(fill);
}

function head(t) {
  const space = spaces().find((s) => s.active);
  const mode = listMode(shownScreen()), keep = keepFor(mode), all = mode !== "space";
  const n = all ? allRows(spaces(), spaceTitle, undefined, keep ?? undefined).filter((r) => r.kind === "tab").length : spaceTabs().length;
  const stop = (_e, cx) => cx.stop_propagation();
  const button = (id, child, action, tip) => div().id(id).tooltip(tip).size(26).flex_none().flex().items_center().justify_center().rounded(13)
    .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", stop).on_click(action).child(child);
  return h_flex().id("tabs-head").size_full().h(BAR_H).pl(14).pr(8).gap(4).items_center().bg(t.chrome).border_l(1).border_color(t.border)
    .child(div().flex_1().min_w(0).truncate().text_size(12).font_weight(600).text_color(t.muted).child(keep ? kindHeadText(mode, n) : all ? allHeadText(n) : headText(spaceTitle(space), n)))
    .child(button("tabs-new", svg(icon("plus")).size(15), () => openOverlay(newMenuSpec()), "New tab (⌘T)"))
    .child(button("tabs-hide", svg(icon("tablist")).size(15), () => toggleTablist(), "Hide the tab list (⌥⌘B)"));
}

function list(t, view) {
  // On the Overview: every workspace's tabs, each workspace under its name (allRows). No tab is "shown" there, so no
  // row is picked, none has ×, the ⌘1–⌘9 hints (they select the shown workspace's tabs) are left out, a click opens the
  // tab in its workspace (as an Overview card does), and rows do not drag (reordering is per workspace). Needs you and
  // Finished show the same, with only their own tabs (every Needs you tab waits on you: no "waiting" split there).
  const mode = listMode(shownScreen()), listed = listedFor(mode), keep = keepFor(mode, listed), all = mode !== "space";
  // On Needs you / Finished: the tab the screen shows in its middle (state.js shownOn) has the picked look.
  const picked = listed ? shownOn(mode) : null;
  const rows = all ? (keep ? allRows(spaces(), spaceTitle, undefined, keep) : allRows(spaces(), spaceTitle, waitsOnYou)) : null;
  const tabs = all ? rows.filter((r) => r.kind === "tab").map((r) => r.tab) : spaceTabs();
  // A newly shown tab scrolls into sight (rows already in sight stay put).
  const at = all ? -1 : tabs.findIndex((x) => x.active), shownId = at >= 0 ? tabs[at].id : null;
  if (!all && shownId !== view.seen) { view.seen = shownId; if (at >= 0) view.scroll?.scroll_to_item(at); }
  if (all) view.seen = undefined;   // back on a workspace, its shown tab scrolls into sight again
  const dragging = all ? null : drag.shown;
  const lineOn = dragging && dropPlace(tabs, dragging) >= 0 ? dragging.target : null;
  const stop = (_e, cx) => cx.stop_propagation();
  const bars = progressOn().list;
  // Read once per redraw, not once per row (#28): the dance switch, the theme's darkness, the list's measured width.
  const danceOn = setting("dance"), dark = settings()?.dark !== false, listW = shared(KEY_LIST_W) ?? 250;
  // A tab's agent, status, row parts and bar look: once per tab per redraw (the label columns read every shown row's).
  const looks = new Map();
  const lookOf = (tab) => {
    if (looks.has(tab.id)) return looks.get(tab.id);
    const a = tabAgents(tab.id)[0] ?? null;
    const need = needReason(a), status = tabStatus(tab);
    const ss = subStatus(tab);
    const parts = rowParts({ label: tabLabel(tab), ss, title: sessionTitle(a), need, index: all ? null : tab.index });   // ⌘1–⌘9 only in a workspace's own list
    // The progress bar (progress.js): null with the switch off, so the row is today's.
    // A tab with a need is amber whatever its own status (a finished turn that ends in an ask); the mark and dance keep `status`.
    // Its info line starts with the row's background-work line (parts.sub), which then leaves the name (owner 12-03).
    const look = a ? barLook({ on: bars, status: need ? "blocked" : status, entry: progressOf(a.address), need, step: nowOf(a.address)?.now ?? null, sub: parts.sub }) : null;
    const v = { a, need, status, parts, look, ss };
    looks.set(tab.id, v);
    return v;
  };
  // The working labels' columns, as wide as the widest shown (PR #23 review: fixed widths squeezed names in a narrow list).
  const cw = bars ? colWidths((all ? (rows ?? []).filter((r) => r.kind !== "space").map((r) => r.tab) : tabs).map((x) => lookOf(x).look?.cols)) : null;

  // `sep`: a hairline above the row (not the first of its list or workspace), while the bars are on (owner 12-03, the
  // task-progress-widget's look); off = today's rows.
  const row = (tab, space = null, sep = false) => {
    const on = !space && tab.active;
    // Needs you / Finished: the listed agent of the tab; a click shows it in the screen's middle (state.js requestPick).
    const pickAt = listed ? tabAgents(tab.id).find((x) => listed.has(x.address))?.address ?? null : null;
    const lit = on || (pickAt !== null && pickAt === picked);   // the picked look (no × unless it is the shown tab)
    const own = space ? (space.tabs ?? []).filter((x) => !x.settled) : tabs;   // the tab's own workspace, for the menu
    const open = () => (space ? openTab(space.id, tab) : showTab(tab));
    const show = () => (pickAt ? requestPick(mode, pickAt) : open());
    const { a, need, status, parts, look, ss } = lookOf(tab);
    const tone = look ? barColor(look.tone, dark) : null;
    // The list is 250 px until measured; minus the scroll area's, the row's and the list border's side room.
    const trackW = look ? Math.max(40, listW - 1 - 12 - 8 - 4) : 0;
    const moved = movedBadge(a?.address);
    const sg = suggestBadge(a, t, `vsg-${tab.id}`);
    // Blocked on an MCP server's input request (s10, as the sidebar's 🔌): one click opens its terminal to answer.
    const mcp = a?.status === "blocked" ? elicitOf(a.address) : null;
    const line = lineOn?.id === tab.id ? lineOn : null;
    const name = parts.sub && !look
      ? v_flex().flex_1().min_w(0).child(div().truncate().child(parts.text))
        .child(div().truncate().text_size(11.5).font_weight(400).text_color(t.muted).child(parts.sub))
      : div().flex_1().min_w(0).truncate().child(parts.text);
    const el = (look ? v_flex() : h_flex()).id(`vtab-${tab.id}`).relative().w_full().min_h(look ? 0 : 30).py(look ? 3 : parts.sub ? 4 : 0).flex_none().pl(8).pr(on || look ? 4 : 8).gap(look ? 2 : 8).rounded(6).text_size(13)
      .when(!look, (el) => el.items_center())
      // A shell tab keeps the plain label; an agent's tab gets the hover box (hover.js, s11).
      .when(Boolean(parts.tip) && !a, (el) => el.tooltip(parts.tip))
      .text_color(lit ? t.foreground : t.muted)
      .when(lit, (el) => el.bg(t.selected).font_weight(600))
      .when(!lit, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .when(dragging?.id === tab.id, (el) => el.opacity(0.45))
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation?.(); if (!space) drag.press(tab.id, e); })
      .on_mouse_move((e, cx) => { if (!space && drag.over(tab.id, e)) cx.notify?.(); })
      // The release after a drag is not a click.
      .on_click((e) => { if (!space && drag.shown) return; if (e?.click_count === 2) keepOrRename(tab); else show(); })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation?.();
        const shown = space ? null : drag.shown;
        if (!space) drag.cancel(cx);
        if (shown) return;
        openMenu(tabItems(tab, { agent: a, ...(space ? { spaceId: space.id } : {}), list: own }));
      })
      .when(bars && sep, (el) => el.child(div().id(`vsep-${tab.id}`).absolute().left(4).right(4).top(-1.5).h(1).bg(t.border)))
      .when(Boolean(line), (el) => el.child(div().id("vdrop-line").absolute().left(4).right(4).h(3).rounded(2).bg(t.accent)
        .when(line.after, (l) => l.bottom(-2)).when(!line.after, (l) => l.top(-2))));
    // Today's children; with a bar they form the row's first line, the bar and its info line follow.
    // A bar row is compact (owner 12-03): a 22 px first line and no empty status slot.
    const first = look ? h_flex().w_full().min_h(22).gap(8).items_center() : el;
    first
      .child(programMark(a, t, lit ? t.foreground : t.muted, dances({ agent: a, status, setting: danceOn }) ? `vdance-${tab.id}` : null))
      // A working row with a bar has no status mark (the icon's dance is its sign) and no empty slot either (owner 12-03).
      .when(markFor(status, look) !== "blank", (el) => el.child(statusMark(status, t)))
      .child(name)
      .when(parts.bell && !mcp, (el) => el.child(svg(icon("bell")).size(13).flex_none().text_color(t.blocked)))
      .when(Boolean(mcp), (el) => el.child(div().id(`vmcp-${tab.id}`).flex_none().px(3).rounded(4).text_size(12).cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip(mcp ? `MCP “${mcp.server}” asks for input: click to answer in its terminal` : "")
        .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); answerInTerminal(a); }).child("🔌")))
      .when(Boolean(sg), (el) => el.child(sg))
      // Moved here by the auto-mover in the last few minutes (automove.js).
      .when(Boolean(moved), (el) => el.child(div().id(`vmoved-${tab.id}`).flex_none().flex().items_center().text_color(t.accent)
        .tooltip(badgeTip(moved)).child(svg(icon("moved")).size(12))))
      // The bar's right label ("62%", "needs you", "done", "12 min"), in the tone's colour.
      // A working bar's label is two fixed columns (percentage right-aligned, then the time), so every row lines up (owner 12-03).
      .when(Boolean(look?.right) && !look?.cols, (el) => el.child(div().id(`vright-${tab.id}`).flex_none().text_size(12).font_weight(600).text_color(tone).child(look.right)))
      .when(Boolean(look?.right) && Boolean(look?.cols), (el) => el.child(div().id(`vright-${tab.id}`).flex_none().flex().items_center().text_size(12).font_weight(600).text_color(tone)
        .when(cw.pct > 0, (el) => el.child(div().id(`vpct-${tab.id}`).w(cw.pct).flex_none().flex().justify_end().child(look.cols.pct ?? "")))
        .when(cw.dot > 0, (el) => el.child(div().id(`vdot-${tab.id}`).w(cw.dot).flex_none().flex().justify_center().child(look.cols.pct && look.cols.time ? "·" : "")))
        .when(cw.time > 0, (el) => el.child(div().id(`vtime-${tab.id}`).w(cw.time).flex_none().child(look.cols.time ?? "")))))
      // ⌘1–⌘9 select tabs 1–9 (keys.json): a faint hint; the shown tab has its × there instead.
      .when(Boolean(parts.key) && !on && !look, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(parts.key)))
      // A bar row keeps the ×'s room (20 px, same padding) when not shown, so its right label does not move on a click (owner 12-03).
      .when(Boolean(look) && !on, (el) => el.child(div().id(`vkey-${tab.id}`).w(20).flex_none().flex().justify_center().text_size(11).text_color(t.dim).child(parts.key ?? "")))
      .when(on, (el) => el.child(div().id(`vclose-${tab.id}`).size(20).flex_none().flex().items_center().justify_center().rounded(10)
        .text_size(15).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Close tab")
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); closeTab(tab.id); }).child("×")));
    if (look) {
      el.child(first)
        .child(progressBar(look, tab.id, t, trackW, tone))
        .child(div().id(`vinfo-${tab.id}`).w_full().truncate().text_size(11.5).font_weight(400).text_color(look.tone === "working" ? t.muted : tone).child(look.info));
    }
    if (!a) return el;
    return withHover("vt", el, tab, t, { title: sessionTitle(a) ?? tabLabel(tab), extra: [ss?.tip, look?.tip, parts.key ? `${parts.key} shows this tab` : null], always: true, anchor: "right_center", onOpen: open });   // opens to the LEFT of the row: never over the rows below (owner 11-12)
  };

  // A workspace's heading in the "all" list: its name and tab count (and how many wait on you), small and muted, like
  // the sidebar's; a click opens the workspace on its shown tab.
  const spaceHead = (r, i) => div().id(`vspace-${r.space.id}`).w_full().flex_none().px(8).pt(i ? 10 : 4).pb(2).rounded(6).truncate()
    .text_size(11.5).font_weight(600).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
    .tooltip(`Open ${r.text.split(" · ")[0]}`)
    .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation?.(); openTab(r.space.id, r.open); })
    .child(r.text);
  return v_flex().id("tabs-list").size_full().min_h(0).bg(t.chrome).border_l(1).border_color(t.border)
    // The tab list's width, for the terminal window's room (state.termApp).
    .on_size_change((size) => noteWidth(KEY_LIST_W, size))
    .on_hover((inside, cx) => { if (!inside) drag.cancel(cx); })
    .on_mouse_down_out((_e, cx) => drag.cancel(cx))
    // On the whole list, not the rows: a release between rows ends the press too.
    .on_mouse_up("left", (_e, cx) => {
      if (all) return;
      const d = drag.release(cx);
      if (!d) return;
      const to = dropPlace(tabs, d);
      if (to >= 0) run("tab.move", { id: d.id, index: tabs[to].index });
    })
    .child(tabs.length
      ? v_flex().id("tabs-scroll").when(Boolean(view.scroll), (el) => el.track_scroll(view.scroll)).flex_1().min_h(0).px(6).pb(8).gap(2).overflow_y_scroll()
        .when(Boolean(dragging), (el) => el.cursor_grabbing())
        .children(all ? rows.map((r, i) => (r.kind === "space" ? spaceHead(r, i) : row(r.tab, r.space, i > 0 && rows[i - 1].kind !== "space"))) : tabs.map((x, i) => row(x, null, i > 0)))
      : div().px(14).py(6).text_size(12.5).text_color(t.muted).child(keep ? kindEmptyText(mode) : all ? "No tabs open" : "No tabs in this space"));
}

export class TabsView {
  constructor(cx) {
    this.part = props()?.part === "head" ? "head" : "list";
    this.scroll = this.part === "list" ? ScrollHandle.new() : null;
    this.seen = undefined;
    if (this.part === "list") watchGrace(cx, this);
  }
  async close(_cx) { this.scroll?.release(); this.scroll = null; }
  // One snapshot of Herdr's lists per render (parked.js withSnapshot, as the Overview: each row looked them up).
  render(cx) { return withSnapshot(() => this.renderBody(cx)); }
  renderBody(_cx) {
    const t = theme();
    return this.part === "head" ? head(t) : list(t, this);
  }
}
