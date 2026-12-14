// The "side" view: New tab, Needs you, Overview, the spaces with a status mark per tab, the update line,
// Flockbook (its own settings) and Settings.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, run, openOverlay, closeOverlay, props } from "herdr";
import { spaces, withSnapshot } from "./parked.js";
import { openMenu, spaceItems } from "./menu.js";
import { watchGrace, needing, finished, showNeeds, showFinished, showOverview, showSettings, showSessions, shownScreen, icon, showSpace, toggleSidebar, sidebarShown, peekClosed, PEEK_W, PEEK_GAP, SPRING, tabLabel, subStatus, tabAgents, tabStatus, answerInTerminal, noteWidth, KEY_SIDE_W } from "./state.js";
import { elicitOf } from "./asks.js";
import { movedBadge, badgeTip } from "./automove.js";
import { statusMark, lightsRoom, BAR_H } from "./top.js";
import { updateLine } from "./settings.js";
import { updateSeen, setting } from "./config.js";
import { dragger, dropPlace } from "./drag.js";
import { machineGroups, machinesTick, machineHeader, machineEmpty, folded, MACHINES_MS } from "./machines.js";
import { pollUsage, usageBlock, USAGE_MS } from "./usage.js";
import { pollSpend, spendBlock } from "./cispend.js";
import { awakeBlock, awakeText, AWAKE_MS } from "./awake.js";
import { newMenuSpec } from "./newmenu.js";   // s43: the + menu sized for the account names

// The workspace being dragged up or down (drag.js): one at a time, so the docked and the floating
// sidebar draw from the same one.
const drag = dragger("y");

// Status marks for a space's tabs: all of them up to 5, else the first 3 and "+N".
export function tabMarks(tabs) {
  const live = tabs.filter((t) => t.status);
  if (live.length <= 5) return { shown: live, more: 0 };
  return { shown: live.slice(0, 3), more: live.length - 3 };
}

// Two letters for the monogram: the first letters of the first two words, else the first two letters.
export function monogram(name) {
  const words = String(name || "?").split(/[\s\-_/.]+/).filter(Boolean);
  const s = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2);
  return s.toUpperCase();
}

export class SideView {
  // `peek`: this copy is the panel that floats over the content (a popup opened at the left edge).
  constructor(cx) {
    this.peek = props()?.peek === true ? props().overlay ?? null : null;
    this.floating = props()?.peek === true;
    // Slide in: the first frame left of its spot, then a spring to it.
    this.slid = !this.floating;
    watchGrace(cx, this);   // the Needs you count once a blocked agent outlasts its grace
    // The machines (owner 11-14): asked now and every 15 s (one copy asks for all), so a connected PC shows.
    this.copiedLogin = null;
    cx?.spawn?.(async (c2) => { await machinesTick(); c2?.notify?.(); });
    cx?.timer?.every?.(MACHINES_MS, (c2) => c2?.spawn?.(async (c3) => { await machinesTick(); c3?.notify?.(); }));
    // Weekly usage left (usage.js, owner 11-15 s35): asked now (after the machines are known) and every 60 s; one copy asks for all.
    cx?.spawn?.(async (c2) => { await machinesTick(); await Promise.all([pollUsage(), pollSpend()]); c2?.notify?.(); });
    cx?.timer?.every?.(USAGE_MS, (c2) => c2?.spawn?.(async (c3) => { await Promise.all([pollUsage(), pollSpend()]); c3?.notify?.(); }));
    // Stay awake (awake.js): the top bar ticks; this copy redraws when its line's words changed.
    this.awakeShown = awakeText();
    cx?.timer?.every?.(AWAKE_MS, (c2) => { const w = awakeText(); if (w !== this.awakeShown) { this.awakeShown = w; c2?.notify?.(); } });
    if (!this.slid) cx?.timer?.after?.(16, (cx2) => { this.slid = true; cx2?.notify?.(); });
  }

  // The panel goes when the pointer leaves it.
  leave() {
    if (!this.floating) return;
    const id = props()?.overlay ?? this.peek;
    if (id) { closeOverlay(id); peekClosed(id); }
  }

  close(_cx) { const id = props()?.overlay ?? this.peek; if (this.floating && id) peekClosed(id); }

  // The workspace rows; once another machine is known, under a header per machine (machines.js), as Herdr's own
  // sidebar draws them: a folded machine shows its header only, one with no workspace a row to make one there.
  rows(list, space, t) {
    const groups = machineGroups(list);
    if (!groups) return list.map(space);
    const shut = folded();
    return groups.flatMap((g) => {
      const head = machineHeader(g, t, this);
      if (g.rebuilt || shut.has(g.name)) return head;
      return [...head, ...(g.spaces.length ? g.spaces.map(space) : [machineEmpty(g, t)])];
    });
  }

  // One snapshot of Herdr's agent and space lists per render (parked.js withSnapshot, as the Overview: every tab's
  // status mark asked Herdr for the whole list again, and a loaded machine cut the render off with "interrupted").
  render(cx) {
    return withSnapshot(() => this.renderBody(cx));
  }

  renderBody(_cx) {
    const t = theme();
    const stop = (_e, cx) => cx.stop_propagation();
    const screen = shownScreen();
    const row = (id, iconName, label, action, extra, on = false) => h_flex().id(id).h(30).px(10).gap(9).items_center().rounded(7)
      .text_size(13).text_color(t.foreground).when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_mouse_down("left", stop).on_click(action)
      .child(h_flex().w(22).flex_none().justify_center().child(svg(icon(iconName)).size(15).text_color(t.muted)))
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(extra), (el) => el.child(extra));

    const awake = awakeBlock(t);
    const spend = setting("ci_spend") === "off" ? null : spendBlock(t);   // Flockbook settings → System → Side bar
    const update = updateLine(t, this);
    // Drawn in the open sidebar (docked or floating): seen, so the top bar's dot goes (once per version).
    if (update && (this.floating || sidebarShown())) updateSeen();
    const waiting = needing().length;
    const badge = waiting ? div().px(6).h(18).rounded(9).flex().items_center().text_size(11).font_semibold()
      .bg(t.blocked).text_color(t.background).child(String(waiting)) : null;
    // Finished (owner 11-27): the hand-off tabs, counted in the done colour. Only with hand-off marks on (Settings →
    // Workflow): without them no tab is ever marked, so the row would always be empty.
    const showFin = setting("handoff_marks") === "on";
    const done = showFin ? finished().length : 0;
    const finBadge = done ? div().px(6).h(18).rounded(9).flex().items_center().text_size(11).font_semibold()
      .bg(t.done).text_color(t.background).child(String(done)) : null;

    // Every row: 10 px in, a 22 px icon or monogram column, then the label, so the labels, the
    // "Workspaces" heading and the right edges (badge, marks, +) line up.
    const list = spaces();
    const dragging = drag.shown;
    // A workspace moves among its own machine's only (owner 11-14: the PC's workspaces sit under their own header).
    const machineOfSpace = (id) => list.find((x) => x.id === id)?.machine ?? null;
    const sameMachine = (d) => (d ? list.filter((x) => (x.machine ?? null) === machineOfSpace(d.id)) : list);
    const lineOn = dragging && dropPlace(sameMachine(dragging), dragging) >= 0 ? dragging.target : null;
    const space = (s) => {
      const { shown, more } = tabMarks(s.tabs ?? []);
      const line = lineOn?.id === s.id ? lineOn : null;
      return h_flex().id(`space-${s.id}`).relative().h(34).px(10).gap(9).items_center().rounded(7)
        .bg(s.active ? t.selected : t.chrome).when(!dragging, (el) => el.hover((x) => x.bg(s.active ? t.selected : t.hover)))
        .when(dragging?.id === s.id, (el) => el.opacity(0.45))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); drag.press(s.id, e); })
        .on_mouse_move((e, cx) => { if (drag.over(s.id, e)) cx.notify?.(); })
        // The release after a drag is not a click.
        .on_click(() => { if (!drag.shown) showSpace(s.id); })
        .on_mouse_down("right", (e, cx) => {
          cx.stop_propagation();
          const was = drag.shown;
          drag.cancel(cx);
          if (was) return;
          openMenu(spaceItems(s), this.floating && e?.position ? { x: e.position.x, y: e.position.y } : "pointer");
        })
        // The line in the 1 px gap between rows, above or below this one.
        .when(Boolean(line), (el) => el.child(div().id("space-drop-line").absolute().left(4).right(4).h(2).rounded(1).bg(t.accent)
          .when(line.after, (l) => l.bottom(-1.5)).when(!line.after, (l) => l.top(-1.5))))
        .child(div().size(22).flex_none().rounded(6).flex().items_center().justify_center().text_size(10.5).font_semibold()
          .bg(t.raised).border(1).border_color(t.border).text_color(t.muted).child(monogram(s.name)))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(s.active ? t.foreground : t.muted).child(s.name))
        .child(h_flex().gap(4).items_center().flex_none()
          // Hovering a tab's mark names it: the session's topic, else its name ("Tab 2" for a bare number).
          .children(shown.map((tab) => {
            const label = tabLabel(tab);
            // Background work: its words in the hover label, and a small dot on the mark when it waits
            // on the owner (ready to merge, review results waiting).
            const ss = subStatus(tab);
            const name = /^\d+$/.test(label) ? `Tab ${label}` : label;
            // Moved here by the auto-mover in the last few minutes: the tab bar's arrow, small, after the mark.
            const moved = movedBadge(tabAgents(tab.id)[0]?.address);
            // Blocked on an MCP server's input request (owner 11-12): 🔌 after the mark; a click opens its terminal to answer.
            const mcp = tabAgents(tab.id).find((x) => x.status === "blocked" && elicitOf(x.address)) ?? null;
            const tip = [name, mcp ? `MCP “${elicitOf(mcp.address).server}” asks for input: click to answer in its terminal` : ss?.hint, moved ? badgeTip(moved) : null].filter(Boolean).join(" — ");
            return div().id(`mark-${s.id}-${tab.id}`).relative().flex_none().flex().gap(2).items_center().tooltip(tip)
              .when(Boolean(mcp), (el) => el.cursor_pointer().on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); answerInTerminal(mcp); }))
              .child(statusMark(tabStatus(tab), t) ?? div().size(6).rounded(3).bg(t.dim))
              // A round or merge ask (owner 11-12): its 🔁 / 🔀 after the mark; other owner waits keep the dot.
              .when(Boolean(mcp), (el) => el.child(div().flex_none().text_size(10).child("🔌")))
              .when(Boolean(ss?.askGlyph) && !mcp, (el) => el.child(div().flex_none().text_size(10).child(ss.askGlyph)))
              .when(Boolean(ss?.owner) && !ss?.askGlyph && !mcp, (el) => el.child(div().absolute().top(-2).right(-2).size(5).rounded(3).bg(t.accent)))
              .when(Boolean(moved), (el) => el.child(svg(icon("moved")).size(10).flex_none().text_color(t.accent)));
          }))
          .when(more > 0, (el) => el.child(div().text_size(11).text_color(t.muted).child(`+${more}`))));
    };

    // The header: the sidebar button right of the window buttons, where the top bar has it while
    // the sidebar is hidden, so it does not jump when the sidebar opens or closes.
    // Floating, the panel starts PEEK_GAP in from the window plus its 1 px border, so the header is
    // that much shorter and less indented: the button stays on the same spot on screen.
    const inset = this.floating ? PEEK_GAP + 1 : 0;
    const indent = lightsRoom() - 8 - inset;
    const header = h_flex().h(BAR_H - inset * 2).flex_none().pl(Math.max(0, indent)).when(indent < 0, (el) => el.ml(indent)).items_center()
      .child(div().id("side-toggle").size(28).flex_none().flex().items_center().justify_center().rounded(14)
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop).on_click(() => toggleSidebar()).child(svg(icon("sidebar")).size(16)));
    const root = v_flex().id("side-root").size_full().px(8).pb(8).gap(2)
      .on_hover((h) => { if (!h) this.leave(); })
      // The sidebar's width, for the terminal window's room (state.termRoom); the floating panel is not it.
      .on_size_change((size) => { if (!this.floating) noteWidth(KEY_SIDE_W, size); });
    // Floating: the panel draws its own surface, as Herdr draws no frame around it.
    if (this.floating) root.on_mouse_down("left", stop).bg(t.chrome).rounded(14).border(1).border_color(t.border).shadow_lg()
      .relative().left(this.slid ? 0 : -PEEK_W).when(this.slid, (el) => el.spring("left", SPRING));
    return root
      .child(header)
      .child(row("side-new", "plus", "New tab", () => openOverlay(newMenuSpec())))
      .child(row("side-needs", "bell", "Needs you", () => showNeeds(), badge, screen === "needs"))
      .when(showFin, (el) => el.child(row("side-finished", "check", "Finished", () => showFinished(), finBadge, screen === "finished")))
      .child(row("side-overview", "grid", "Overview", () => showOverview(), null, screen === "overview"))
      .child(h_flex().mt(14).mb(2).px(10).items_center()
        .child(div().flex_1().text_size(11.5).font_semibold().text_color(t.muted).child("Workspaces"))
        .child(div().id("space-new").size(20).rounded(5).flex().items_center().justify_center().text_color(t.muted)
          .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(() => run("space.new"))
          .child(svg(icon("plus")).size(12))))
      .child(v_flex().id("spaces").flex_1().min_h(0).gap(1).overflow_y_scrollbar()
        .when(Boolean(dragging), (el) => el.cursor_grabbing())
        .on_hover((inside, cx) => { if (!inside) drag.cancel(cx); })
        .on_mouse_down_out((_e, cx) => drag.cancel(cx))
        // On the whole list, not the rows: a release between rows or below the last ends the press too.
        .on_mouse_up("left", (_e, cx) => {
          const d = drag.release(cx);
          const mine = sameMachine(d);
          const to = d ? dropPlace(mine, d) : -1;
          if (to >= 0) run("space.move", { id: d.id, index: mine[to].index });
        })
        .children(this.rows(list, space, t)))
      .when(Boolean(update), (el) => el.child(div().pb(4).child(update)))
      // Stay awake (awake.js, owner 11-15 s36): its line, above the bottom rows (the usage block stays the last thing); nothing when this computer can't.
      .when(Boolean(awake), (el) => el.child(div().pb(4).child(awake)))
      .child(row("side-sessions", "refresh", "Resume sessions", () => showSessions(), null, false))
      .child(row("side-flockbook", "sliders", "Flockbook", () => showSettings(), null, false))
      .child(row("side-settings", "gear", "Settings", () => run("app.settings")))
      // CI spending this month (cispend.js, owner 11-15 s39), above the weekly usage; nothing until a reading exists.
      .when(Boolean(spend), (el) => el.child(spend))
      .child(usageBlock(t));
  }
}
