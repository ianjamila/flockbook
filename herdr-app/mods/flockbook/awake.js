// Stay awake while agents work (owner 11-15 s36: "Yes, but lid open only"). When this computer sleeps, every agent on it
// stops; so while an agent here works, the helper's `awake` command holds the machine back from IDLE sleep (the screen
// may still turn off and lock; closing the lid still sleeps it: that needs admin rights and is not touched).
//
// Work is what the Overview already counts, not a second opinion: a tab working (its turn runs), a finished turn with
// something running behind it (CI watch ⏳, Codex round 🔍, build agents 🛠: state.js workKind, the rule that also
// sets the tab mark and puts a tab under "Working" / "CI / Final Review / Merging" there), or a tab blocked on the owner for less than 3 h.
// Only this computer's agents count (a tab on another machine keeps THAT machine awake); on Windows the WSL machine named
// by "claude_machine" is this computer too.
//
// The hold is renewed every minute for 3 minutes, so a crashed Herdr lets go within 3 minutes. When work ends it is kept
// 15 more minutes (a gap between two turns), then released. The tick runs where the other ticks do (top.js startTop, one
// copy at a time) and keeps everything in ONE shared key; render reads it with snapShared and calls no host or helper
// function (s33: Herdr cuts off a slow render).
import { shared, setShared } from "herdr";
import { quietGet, quietSet, persistDue } from "./quiet.js";   // locks and last-ran times: no redraw (owner 12-04 lag)
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import * as sidecar from "./sidecar.js";
import { setting, setSetting } from "./config.js";
import { snapShared, withSnapshot } from "./parked.js";
import { subStatus, tabAgents, workKind, tabNow } from "./state.js";
import { askOf } from "./asks.js";
import { allTabs } from "./overview.js";
import { claudeMachine, localWindows } from "./where.js";

export const KEY_AWAKE = "flockbook.awake";         // { work, lastWork, holding, renewedAt, phase, error, retryAt, seen }
const KEY_BUSY = "flockbook.awake.busy";            // when a tick began
const KEY_BEAT = "flockbook.awake.beat";            // quiet.js: { lookedAt, lastWork } as of the last tick (KEY_AWAKE holds them at most PERSIST_MS old)
export const AWAKE_MS = 15_000;                     // how often work is looked at
export const RENEW_MS = 60_000;                     // how often the hold is renewed while there is work
export const HOLD_SECS = 180;                       // each renewal holds this long
export const GRACE_MS = 15 * 60_000;                // kept this long after the last work
export const BLOCKED_MAX_MS = 3 * 60 * 60_000;      // a tab blocked on the owner longer than this lets the computer sleep
export const BACKOFF_MS = 5 * 60_000;               // after a failure the helper is not asked again for this long
const BUSY_MS = 45_000;

// <awake-pure>
// Whether a space's tabs run on this computer.
export const isLocal = (space, { windows = false, wsl = null } = {}) => !space?.machine || (windows && Boolean(wsl) && space.machine === wsl);

const EMPTY = { working: 0, ci: 0, review: 0, other: 0, waiting: 0, total: 0 };
// A tab that waits on the owner: blocked on a permission or question box, or a finished turn whose reply ends asking
// something (asks.js: a question, an extra round, a migration go, a merge). s37 review: the spec's "waiting for the owner"
// covers both; the Overview's Needs you lists the same asks.
export const waitsOnOwner = (tab) => tab.status === "blocked" || tabAgents(tab.id).some((a) => Boolean(askOf(a.address)?.kind));

// What this computer's tabs are doing: { working, ci, review, other, waiting, total, seen }. `items`: the Overview's
// allTabs(). A tab is counted once: working (its turn runs), waiting on the owner for less than BLOCKED_MAX_MS
// (`waiting`; since the tab's changed_at, else when it was first seen waiting, kept in `seen`), or background work behind a
// finished turn (state.js workKind, the rule the tab mark and the Overview share: `ci`, `review` or `other`). Everything
// else is not work. `kind(tab)`: workKind with `sub`.
export function classify(items, now, { windows = false, wsl = null, seen = {}, sub = subStatus, kind = (tab) => workKind(tab, sub), waits = waitsOnOwner } = {}) {
  const out = { ...EMPTY, seen: {} };
  for (const { space, tab } of items) {
    if (!isLocal(space, { windows, wsl })) continue;
    if (tabNow(tab) !== "working" && waits(tab)) {
      const first = seen[tab.id] ?? now;
      out.seen[tab.id] = first;
      const since = Number.isFinite(tab.changed_at) && tab.changed_at > 0 ? tab.changed_at : first;
      if (now - since < BLOCKED_MAX_MS) out.waiting++;
    } else {
      const k = kind(tab);
      if (k === "turn") out.working++;
      else if (k === "ci") out.ci++;
      else if (k === "review") out.review++;
      else if (k) out.other++;
    }
  }
  out.total = out.working + out.ci + out.review + out.other + out.waiting;
  return out;
}

// "3 agents working · 8 more running in the background (CI, review) · 1 waiting for you": the counts, merged. Tabs
// whose turn ended with work still running are counted too (owner 12-04: "only says 5 … working. isn't that wrong?"
// while the tab list spun on 12): the number and, in brackets, CI or review when some of it is that.
export function phrase(w) {
  const parts = [];
  if (w.working) parts.push(`${w.working} agent${w.working === 1 ? "" : "s"} working`);
  const bg = (w.ci || 0) + (w.review || 0) + (w.other || 0);
  const kinds = [w.ci ? "CI" : null, w.review ? "review" : null].filter(Boolean);
  if (bg) parts.push(`${bg} ${w.working ? "more " : ""}running in the background${kinds.length ? ` (${kinds.join(", ")})` : ""}`);
  if (w.waiting) parts.push(`${w.waiting} waiting for you`);
  return parts.join(" · ");
}

// What the side bar's line says: { text, kind } or null (nothing to show: an older helper, or a computer that can't).
// kind: "on" | "grace" | "idle" | "off" | "error".
export function lineOf(st, on, now) {
  const s = st ?? {};
  // A computer that can't hold, or a helper without `awake`: no line, the switch on or off (s37 review).
  if (s.phase === "unsupported" || s.phase === "older") return null;
  if (!on) return { text: "Stay awake: off", kind: "off" };
  // A failure says so while its back-off runs or while there is work it could not cover; not for ever after (s37).
  if (s.phase === "error" && ((s.retryAt && now < s.retryAt) || s.work?.total > 0)) return { text: `Can't keep awake: ${s.error ?? "the helper failed"}`, kind: "error" };
  if (s.work?.total > 0) return { text: `☕ Awake — ${phrase(s.work)}`, kind: "on" };
  const left = s.lastWork ? GRACE_MS - (now - s.lastWork) : 0;
  if (s.holding && left > 0) return { text: `☕ Awake — ${Math.ceil(left / 60_000)} min more`, kind: "grace" };
  return { text: "Sleep allowed", kind: "idle" };
}

// The helper's failure in a few words: one line, no path.
export const shortWhy = (m) => String(m ?? "").replace(/\s+/g, " ").trim().slice(0, 90) || "the helper failed";
// </awake-pure>

// `lookedAt` and `lastWork` change every tick while nothing else does (a 15 s write redrew every view, owner 12-04 lag): they
// are kept in quiet.js, and the state is stored only when something else in it changed or PERSIST_MS after the last store.
// `fresh`: a stored state with the quiet `lastWork` (the grace and the side bar's "N min more" count from it; the stored one
// can be PERSIST_MS old, a minute too long on the line); after a restart there is none, and the stored one stands.
const fresh = (st) => { const b = quietGet(KEY_BEAT); return st && Number.isFinite(b?.lastWork) ? { ...st, lastWork: b.lastWork } : st; };
function persist(st, now) {
  const was = shared(KEY_AWAKE) ?? {};
  const both = Number.isFinite(st.lastWork) && Number.isFinite(was.lastWork);   // work going or coming is a change; its latest time is not
  const bare = (o) => JSON.stringify({ ...o, lookedAt: 0, lastWork: both ? 0 : o.lastWork ?? null });
  quietSet(KEY_BEAT, { lookedAt: now, lastWork: Number.isFinite(st.lastWork) ? st.lastWork : null });
  if (bare(st) === bare(was) && !persistDue(was.lookedAt, now)) return;
  setShared(KEY_AWAKE, st);
}
const put = (patch) => setShared(KEY_AWAKE, { ...(shared(KEY_AWAKE) ?? {}), ...patch });

// One look at the work and, when due, one helper call. Returns whether the line the side bar shows changed.
// `force` (the switch was just changed): runs even when another copy's tick is under way. Once per AWAKE_MS across
// every copy of the top bar. `now`: tests.
export async function awakeTick(now = Date.now(), { force = false } = {}) {
  const busy = quietGet(KEY_BUSY);
  if (!force && busy && now - busy < BUSY_MS) return false;
  // Another copy of the top bar looked a moment ago: once per AWAKE_MS across every copy (s37 review).
  const looked = quietGet(KEY_BEAT)?.lookedAt ?? shared(KEY_AWAKE)?.lookedAt;
  if (!force && looked && now - looked >= 0 && now - looked < AWAKE_MS - 500) return false;
  quietSet(KEY_BUSY, now);
  const on = setting("stay_awake") === "on";
  const before = lineOf(fresh(shared(KEY_AWAKE)), on, now)?.text;
  try { await step(now, on); }
  catch { /* the last state stays; the next tick looks again */ }
  finally { quietSet(KEY_BUSY, null); }
  return lineOf(fresh(shared(KEY_AWAKE)), on, now)?.text !== before;
}

async function step(now, on) {
  const st = { ...(fresh(shared(KEY_AWAKE)) ?? {}) };
  if (!on) {
    // Off: let go at once, and forget the rest.
    if (st.holding) await release();
    // What the computer can do (unsupported / an older helper) is kept, so the line stays hidden there.
    const keep = st.phase === "unsupported" || st.phase === "older" ? { phase: st.phase, retryAt: st.retryAt } : { phase: null };
    persist({ holding: false, work: null, lastWork: null, seen: {}, lookedAt: now, ...keep }, now);
    return;
  }
  st.lookedAt = now;
  const w = withSnapshot(() => classify(allTabs(), now, { windows: localWindows(), wsl: claudeMachine(), seen: st.seen ?? {} }));
  st.work = w;
  st.seen = w.seen;
  if (w.total > 0) st.lastWork = now;
  const active = w.total > 0 || (Boolean(st.lastWork) && now - st.lastWork < GRACE_MS);
  if (active) {
    const waitingOut = st.retryAt && now < st.retryAt;
    const fresh = st.holding && st.renewedAt && now - st.renewedAt < RENEW_MS - 500;
    if (!waitingOut && !fresh) Object.assign(st, await renew(now));
  } else if (st.holding) {
    await release();
    st.holding = false;
  }
  // The switch went off while the helper was asked (s37 review): off wins, and the hold just made is let go.
  if (setting("stay_awake") !== "on") {
    if (st.holding) await release();
    setShared(KEY_AWAKE, { ...(shared(KEY_AWAKE) ?? {}), holding: false });
    return;
  }
  persist(st, now);
}

// Asks the helper to hold for HOLD_SECS: the state's new fields.
async function renew(now) {
  const quiet = (phase) => { sidecar.forgetCommands(); return { holding: false, phase, error: null, retryAt: now + BACKOFF_MS }; };
  // An older helper has no `awake`: nothing to say (asked again after the back-off, in case it was updated).
  if (!(await sidecar.hasCommand("awake"))) return quiet("older");
  const r = await sidecar.call("awake", ["--for", String(HOLD_SECS)]);
  if (r.error) {
    if (r.error.code === "no-sidecar" || r.error.code === "protocol") return quiet("older");
    return { phase: "error", error: shortWhy(r.error.message), retryAt: now + BACKOFF_MS };
  }
  const line = r.lines.find((l) => l.type === "awake");
  if (line?.state === "unsupported") return { holding: false, phase: "unsupported", error: null, retryAt: now + BACKOFF_MS };
  if (line?.state === "holding") return { holding: true, renewedAt: now, phase: "ok", error: null, retryAt: null };
  return { phase: "error", error: "the helper gave no answer", retryAt: now + BACKOFF_MS };
}

async function release() {
  try { await sidecar.call("awake", ["--release"]); } catch { /* it ends by itself within HOLD_SECS */ }
}

// For the top bar: the tick now and every AWAKE_MS; redraws that view when the line changed.
export function startAwake(cx) {
  const go = (c) => c.spawn(async (c2) => { if (await awakeTick()) c2.notify(); });
  cx?.timer?.after?.(3000, go);
  cx?.timer?.every?.(AWAKE_MS, go);
}

// The words the side bar's line shows now (null: no line), for a copy of the side bar to see when to redraw.
export const awakeText = (now = Date.now()) => lineOf(fresh(shared(KEY_AWAKE)), setting("stay_awake") === "on", now)?.text ?? null;

// The switch, from the settings dialog or a click on the line: saved, and acted on at once (off: released now).
export async function setStayAwake(value) {
  const ok = await setSetting("stay_awake", value);
  if (ok) await awakeTick(Date.now(), { force: true });
  return ok;
}

// ---- drawing ----
// The side bar's line, or null. Reads the one shared key through snapShared; no host or helper call. A click turns the
// switch the other way.
export function awakeBlock(t, now = Date.now()) {
  const on = setting("stay_awake") === "on";
  const l = lineOf(fresh(snapShared(KEY_AWAKE)), on, now);
  if (!l) return null;
  const colour = l.kind === "on" || l.kind === "grace" ? t.foreground : l.kind === "error" ? t.blocked : t.dim;
  const tip = on
    ? "Keeps this computer from going to sleep on its own while agents here work. The screen can still turn off, and closing the lid still sleeps it. Click to turn off."
    : "Stay awake while agents work is off: this computer may sleep and stop them. Click to turn on.";
  return h_flex().id("awake").flex_none().min_w(0).items_center().mt(8).px(10).h(22).rounded(6).cursor_pointer().tooltip(tip)
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.spawn(async (c2) => { await setStayAwake(on ? "off" : "on"); c2.notify(); }); })
    .child(div().id("awake-text").flex_1().min_w(0).truncate().text_size(12).text_color(colour).child(l.text));
}
