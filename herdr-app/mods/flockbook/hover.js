// The tab hover (owner 11-12: "hovering should give a summary of what the current PR is about"; then: the plain
// tooltip ran off the window and blended into the page): a HoverCard — fixed width so the text wraps, the raised
// surface with a border and shadow, bold section heads. One body for the Overview cards, the vertical tab list rows
// and the top bar's tab pills (s11, after a Codex + Fable review):
//   title · extra lines (shortcut, background work) · Needs you (bold) · What it's about (auto-written) · Now/Last ·
//   Last steps · Helpers (plain words) · a pause notice · footer: "Written 12 min ago · Work account (WORK)", Summarize,
//   Rewrite.
// The links run on click only (Summarize = summary.js dialog, Rewrite = ai.js queue); a hover itself costs nothing.
import { div } from "gpui-kit";
import { v_flex, h_flex, HoverCard } from "gpui-base";
import { run } from "herdr";
import { tabLabel, tabAgents, needReason, tabNow } from "./state.js";
import { nowOf, askOf, askLine, elicitOf } from "./asks.js";
import { aboutEntry, isStale, rewriting, accountName, accountFor, agoText, coolOf, coolCovers, pauseWords, aboutSupported } from "./ai.js";
import { act } from "./menu.js";
import { sessionTopic } from "./state.js";

// <hover-pure>
// Sub-agent kinds in plain words (M2, free: no model call).
const ROLES = { implementer: "builder", verifier: "checker", judge: "review judge", arbiter: "senior reviewer", "arbiter-fix": "senior reviewer",
  "general-purpose": "helper", claude: "helper", explore: "searcher", plan: "planner", "code-reviewer": "reviewer", "code-explorer": "searcher",
  "code-architect": "planner", reviewer: "reviewer", "statusline-setup": "setup helper", "claude-code-guide": "guide" };
const FILE = /\b[\w@./-]*[\w-]+\.(?:tsx?|jsx?|mjs|cjs|sql|md|json|ya?ml|toml|css|scss|html|rs|py|sh|go|rb|swift|kt|java|lock|env)\b/gi;
// "implementer: Wiring editor state into TerritoryClient.tsx" → "Builder: wiring editor state into the code".
export function plainHelper(h) {
  const m = /^(\S+?):\s+(.*)$/.exec(String(h ?? ""));   // the kind has no spaces but may hold a colon (plugin:agent)
  if (!m) return String(h ?? "");
  const kind = m[1].trim().replace(/^[\w-]+:/, "").toLowerCase();
  const who = ROLES[kind] ?? kind.replace(/[-_]/g, " ");
  const what = m[2].replace(FILE, "the code").replace(/\bthe code(?:\s*(?:,|and)\s*the code)+/g, "the code").trim();
  return `${who[0].toUpperCase()}${who.slice(1)}${what ? `: ${what[0].toLowerCase()}${what.slice(1)}` : ""}`;
}
// "2 helpers working (builder, reviewer)".
export function helpersHead(helpers) {
  const n = helpers?.length ?? 0;
  if (!n) return null;
  const roles = [...new Set(helpers.map((h) => plainHelper(h).split(":")[0].toLowerCase()))];
  return `${n} helper${n === 1 ? "" : "s"} working (${roles.join(", ")})`;
}
// What a tab waits on, in words (Q3): the Needs you page's reason — a question or approval (an MCP request named),
// an extra round or a merge (`askText`: askLine of the ask).
export function needText(reason, askText, mcpServer) {
  if (!reason) return null;
  if (reason === "question") return mcpServer ? `MCP “${mcpServer}” asks for input. Answer it in the tab's terminal.` : "It waits for your answer or approval.";
  return askText ? `${askText}.` : "It waits for you.";
}
// </hover-pure>

// The tab's first need and the agent it belongs to (all agents of a split tab are checked).
function tabNeed(agents) {
  for (const a of agents) {
    const r = needReason(a);
    if (r) { const ask = askOf(a.address); return { a, text: needText(r, ask ? askLine(ask) : null, r === "question" ? elicitOf(a.address)?.server : null) }; }
  }
  return null;
}

// The hover's body for a tab, or null when it has nothing to add. `title`: the head line (default: the tab's label);
// `extra`: muted lines under it (the ⌘ key, background work); `always`: show even with only the title.
// `onOpen`: what a click on the box does — the same as a click on what it covers (owner 11-12: near the window's
// bottom the box is pushed up over its own card, so the card could not be clicked).
export function hoverBody(tab, t, { title = null, extra = [], always = false, onOpen = null } = {}) {
  const agents = tabAgents(tab.id);
  const a = agents[0] ?? null;
  const addr = a?.address ?? null;
  const need = tabNeed(agents);
  const nw = nowOf(addr);
  const e = aboutEntry(addr);
  const about = e?.more || e?.text || null;
  const now = Date.now();
  const acct = addr ? (e?.account ?? accountFor(addr)) : null;
  // The account's pause, when it covers this tab (a sign-in is this computer's login: not a tab on another one; s37).
  const cool0 = coolOf(acct);
  const cool = coolCovers(cool0, addr) ? cool0 : null;
  const failed = e?.error && (!e.wroteAt || (e.triedAt ?? 0) > e.wroteAt) ? e.error : null;
  const lines = (extra ?? []).filter(Boolean);
  if (!always && !need && !about && !nw && !lines.length && !failed && !cool) return null;
  const id = (k) => `hv-${k}-${tab.id}`;
  const text = (k, s, color = t.foreground, size = 12.5) => div().id(id(k)).w_full().whitespace_normal().text_size(size).line_height("18px").text_color(color).child(s);
  const section = (k, head, body, color = t.muted) => v_flex().id(id(`s-${k}`)).gap(3)
    .child(div().text_size(11.5).font_semibold().text_color(color).child(head))
    .children((Array.isArray(body) ? body : [body]).map((x, i) => text(`${k}-${i}`, Array.isArray(body) ? `• ${x}` : x)));
  const label = tabNow(tab) === "working" || nw?.helpers.length ? "Now" : "Last";
  const stale = isStale(e, a ? sessionTopic(a) ?? a.title ?? "" : "");
  const fresh = e?.text ? `${e.wroteAt ? `Written ${agoText(e.wroteAt, now)}` : "Written earlier"}${e.account ? ` · ${accountName(e.account)}` : ""}${e.from ? ` · on ${e.from}` : ""}${stale ? " · may be out of date" : ""}` : null;
  const stop = (_e, cx) => cx.stop_propagation();
  const link = (k, s, on) => div().id(id(k)).text_size(12).text_color(t.accent).hover((x) => x.opacity(0.8)).on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation?.(); on(); }).child(s);
  const busy = rewriting(addr);
  // Last steps without the one the Now/Last line already says (keeps the box short enough to fit below its card).
  const steps = (nw?.steps ?? []).filter((x) => x !== nw?.now);
  return v_flex().id(id("body")).w(420).max_w_full().p(14).gap(10).rounded(10).bg(t.raised).border(1).border_color(t.border).shadow_lg()
    .when(Boolean(onOpen), (el) => el.cursor_pointer().on_click(() => onOpen()))
    .child(text("title", title ?? tabLabel(tab), t.foreground, 13.5).font_semibold())
    .when(lines.length > 0, (el) => el.child(v_flex().gap(2).children(lines.map((x, i) => text(`x-${i}`, x, t.muted, 12)))))
    .when(Boolean(need), (el) => el.child(section("need", "Needs you", need.text, t.blocked)))
    .when(Boolean(about), (el) => el.child(section("about", "What it's about (auto-written)", about)))
    .when(Boolean(nw), (el) => el.child(section("now", label, nw.now)))
    .when(steps.length > 0, (el) => el.child(section("steps", "Last steps", steps)))
    .when(Boolean(nw?.helpers.length), (el) => el.child(section("helpers", helpersHead(nw.helpers), nw.helpers.map(plainHelper))))
    // The tab's account is out of usage: its own session is likely stopped too (Fable 11-12).
    .when(Boolean(cool), (el) => el.child(text("cool", `⏸ ${pauseWords(acct, cool, now)}: this tab is likely paused too.`, t.blocked, 12)))
    .when(Boolean(failed) && !cool, (el) => el.child(text("err", failed, t.muted, 12)))
    .when(Boolean(addr), (el) => el.child(h_flex().id(id("foot")).gap(12).items_center().pt(2).border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).whitespace_normal().text_size(11.5).text_color(t.dim).child(busy ? "Rewriting the About line…" : fresh ?? "No About line yet"))
      .when(Boolean(onOpen), (f) => f.child(link("open", "Open", () => onOpen())))
      .child(link("sum", "Summarize", () => act({ act: "summarize", args: { address: addr } })))
      .when(!busy && aboutSupported(addr), (f) => f.child(link("redo", e?.text ? "Rewrite" : "Write now", () => run(`flockbook.about-redo:${addr}`))))));
}

// Which trigger has the pointer: only its card's body is built (#28: the body of every row was rebuilt on every animation
// frame, ~30×/s while a loop runs). HoverCard's on_open_change is never called, so the trigger's own on_hover is the signal.
// Leaving clears after HOVER_CLEAR_MS, so the pointer can cross over to the open card (whose body keeps it) and click its
// links; entering another trigger takes over at once. Module-level: the hovered row and its redraw are in the same view.
export const HOVER_CLEAR_MS = 500;
let hovered = null, clearing = null;
export const hoveredId = () => hovered;
export function noteHover(id, inside, cx) {
  if (inside) {
    clearing = null;
    if (hovered !== id) { hovered = id; cx?.notify?.(); }
    return;
  }
  if (hovered !== id) return;
  const token = (clearing = {});
  const clear = (c) => { if (clearing !== token) return; clearing = null; hovered = null; c?.notify?.(); };
  if (cx?.timer?.after) cx.timer.after(HOVER_CLEAR_MS, clear);
  else clear(cx);
}
export function resetHover() { hovered = null; clearing = null; }

// `trigger` with the tab's hover, or `trigger` alone when there is nothing to show. `key`: unique per place.
// Only the trigger under the pointer gets its body built; the others keep their HoverCard (so its hover state and open delay
// survive the redraw that builds the body) with an empty content. The trigger must not carry an on_hover of its own.
export function withHover(key, trigger, tab, t, opts = {}) {
  const id = `${key}-${tab.id}`;
  const mine = hovered === id;
  const body = mine ? hoverBody(tab, t, opts) : div();
  if (!body) return trigger.on_hover((inside, cx) => noteHover(id, inside, cx));
  return HoverCard.new(`hc-${id}`).anchor(opts.anchor ?? "top_left").open_delay(900).close_delay(200)
    .trigger(trigger.on_hover((inside, cx) => noteHover(id, inside, cx)))
    .content(mine ? body.on_hover((inside, cx) => noteHover(id, inside, cx)) : body);
}
