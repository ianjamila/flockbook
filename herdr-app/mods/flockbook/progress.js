// Progress bars (#19): a busy Claude tab shows how far its work is, read from the records the work leaves
// in its worktree: the review pipeline's `.review/state.json` (rounds against the cap) or an SDD plan's ledger
// (tasks done). This file's pure block turns those records into an Entry; reading them comes below it.
// The plan formula (time left = avgStep x (T - D) - elapsedInStep) is credited in THIRD_PARTY_NOTICES.md.

import { exec, readTextFile, shared, setShared } from "herdr";
import { snapShared } from "./parked.js";
import { setting } from "./config.js";

// <pure>
export const CAP_FILL = 0.95;        // the bar never reads full until the work is done
export const FRESH_MS = 6 * 3600000; // a record counts only if it changed within 6 h
export const MAX_GAP_MS = 30 * 60000; // a longer gap between seen plan steps (sleep, a break) is left out
export const ROUND_MAX_MS = 3 * 3600000; // a review round open longer waited on someone (overnight): its time is left out (owner 12-03)

// Whole minutes, at least 1.
export const minutesOf = (ms) => Math.max(1, Math.round(ms / 60000));
export const minutesText = (ms) => `${minutesOf(ms)} min`;
// An Entry's times (owner 12-03, right label option 2): `leftMin` the minutes left (null: no known end, or the estimate
// ran out), `spentMin` the minutes into what it does now (null: unknown). Less than half a minute left is no known end.
const LEFT_MIN_MS = 30000;
const leftOf = (ms) => (Number.isFinite(ms) && ms >= LEFT_MIN_MS ? minutesOf(ms) : null);
const spentOf = (now, since) => (Number.isFinite(since) && Number.isFinite(now) ? minutesOf(now - since) : null);
const inText = (spentMin) => (spentMin == null ? "" : `${spentMin} min in`);

const none = (spentMin = null) => ({ kind: "none", fill: null, head: "Working", leftMin: null, spentMin, tip: spentMin == null ? "Working" : `Working · ${inText(spentMin)}` });

// The review round a tab is in: the entries written so far, or one more while the next round's folder
// already exists but its entry is not written yet (a round's folder is made when it starts).
export function roundOf(state, roundDirs) {
  const written = Array.isArray(state?.rounds) ? state.rounds.length : 0;
  const dirs = (roundDirs ?? []).reduce((m, d) => Math.max(m, d.n), 0);
  const cap = Number.isFinite(state?.maxRounds) ? state.maxRounds : null;
  return { k: Math.max(1, written, dirs), cap };
}

// How far through round k: 0 no entry yet, 0.5 entry with items not all ruled, 0.8 all ruled, 0.95 a fix is implemented.
function roundShare(state, k) {
  const entry = (state.rounds ?? []).find((r) => r?.n === k);
  if (!entry) return 0;
  const items = Array.isArray(entry.items) ? entry.items : [];
  if (items.some((i) => i?.implemented)) return 0.95;
  return items.every((i) => i?.final?.decision) ? 0.8 : 0.5;
}

export function pipelineProgress({ state, roundDirs, now }) {
  if (!state || !Array.isArray(state.rounds)) return none();
  const { k, cap } = roundOf(state, roundDirs);
  const past = cap != null && k > cap;
  const fill = cap == null || past ? CAP_FILL : Math.min(CAP_FILL, (k - 1 + roundShare(state, k)) / cap);
  const head = cap == null || past ? `Round ${k}` : `Round ${k} of ${cap}`;
  const born = new Map((roundDirs ?? []).filter((d) => Number.isFinite(d.born)).map((d) => [d.n, d.born]));
  const lengths = [];
  for (let i = 1; i < k; i++) {
    const l = born.has(i) && born.has(i + 1) ? born.get(i + 1) - born.get(i) : NaN;
    if (l > 0 && l <= ROUND_MAX_MS) lengths.push(l);
  }
  const label = `Review ${head.charAt(0).toLowerCase()}${head.slice(1)}`;
  if (!born.has(k) || now - born.get(k) > ROUND_MAX_MS) return { kind: "pipeline", fill, head, leftMin: null, spentMin: null, tip: label };
  const spentMin = spentOf(now, born.get(k));
  const avg = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : NaN;
  const leftMin = leftOf(avg - (now - born.get(k)));
  const tip = leftMin != null ? `${label} · about ${leftMin} min left in this round` : `${label} · ${inText(spentMin)}`;
  return { kind: "pipeline", fill, head, leftMin, spentMin, tip };
}

// The plan's tasks: its `### Task N` headings (ids may be letters and digits: E2).
export function planTaskIds(planText) {
  const ids = [];
  for (const m of String(planText ?? "").matchAll(/^#{2,4}[ \t]+Task[ \t]+([A-Za-z0-9]+)/gm)) if (!ids.includes(m[1])) ids.push(m[1]);
  return ids;
}

// The plan file a ledger names: a `Plan: <path>.md` line, or `# SDD ledger — plan: <path>.md`.
export function ledgerPlanPath(ledgerText) {
  const m = /\bplan:[ \t]*(\S+?\.md)\b/i.exec(String(ledgerText ?? ""));
  return m ? m[1] : null;
}

// Tasks a ledger marks done: a line naming `Task N` / `Tasks 1-2` and a done / complete word.
const ID = "[A-Za-z0-9]+";
const SPAN = `${ID}(?:[ \\t]*[-–][ \\t]*${ID})?`;
const TASKS_RE = new RegExp(`\\bTasks?[ \\t]+(${SPAN}(?:[ \\t]*(?:,|&|\\band\\b)[ \\t]*${SPAN})*)`);
export function ledgerDone(ledgerText, ids) {
  const done = new Set();
  const known = new Set(ids);
  for (const line of String(ledgerText ?? "").split("\n")) {
    const m = TASKS_RE.exec(line);
    if (!m || !/\b(done|complete|completed)\b/i.test(line) || /\bnot[ \t]+(done|complete)/i.test(line)) continue;
    for (const part of m[1].split(/[ \t]*(?:,|&|\band\b)[ \t]*/)) {
      const r = /^([A-Za-z0-9]+)(?:[ \t]*[-–][ \t]*([A-Za-z0-9]+))?$/.exec(part.trim());
      if (!r) continue;
      const a = r[1], b = r[2];
      if (b && /^\d+$/.test(a) && /^\d+$/.test(b) && +b >= +a && +b - +a < 100) {
        for (let n = +a; n <= +b; n++) if (known.has(String(n))) done.add(String(n));
      } else for (const id of b ? [a, b] : [a]) if (known.has(id)) done.add(id);
    }
  }
  return done;
}

// A plan-following tab. `marks`: when Flockbook first saw each done count, `{d, at}`; `busySince`: since when the tab works.
export function planProgress({ ids, done, marks, now, busySince }) {
  const T = ids?.length ?? 0;
  if (!T) return none(spentOf(now, busySince));
  const D = ids.filter((id) => done?.has(id)).length;
  const gaps = [];
  for (let i = 1; i < (marks?.length ?? 0); i++) {
    const g = marks[i].at - marks[i - 1].at;
    if (g > 0 && g <= MAX_GAP_MS) gaps.push(g);
  }
  const head = `Task ${Math.min(D + 1, T)} of ${T}`;
  const label = `Plan task ${Math.min(D + 1, T)} of ${T}`;
  const spentMin = spentOf(now, busySince);
  if (!gaps.length) return { kind: "plan", fill: Math.min(CAP_FILL, D / T), head, leftMin: null, spentMin, tip: spentMin == null ? label : `${label} · ${inText(spentMin)}` };
  const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const elapsed = Math.max(0, now - marks[marks.length - 1].at);
  const fill = Math.min(CAP_FILL, (D + Math.min(CAP_FILL, elapsed / avg)) / T);
  const leftMin = leftOf(avg * (T - D) - elapsed);
  return { kind: "plan", fill, head, leftMin, spentMin, tip: leftMin != null ? `${label} · about ${leftMin} min left` : `${label} · ${inText(spentMin)}` };
}

// Of the review record and the plan record (each `{mtime, entry}` or null), the fresh one changed most recently.
export function pickRecord(review, plan, now) {
  const fresh = [review, plan].filter((r) => r && now - r.mtime <= FRESH_MS);
  if (!fresh.length) return null;
  return fresh.reduce((a, b) => (b.mtime > a.mtime ? b : a)).entry;
}

// The tab-list row's bar (switch `progress_bars`). null = today's row untouched: switch off, a status with no bar,
// or a working tab no tick has filled yet. `entry`: progressOf(address); `need`: needReason(agent); `step`: nowOf(address)?.now.
// Needs-you holds the bar at the entry's last fill (0 with none, never gliding); finished is full green whatever the entry.
export const STEP_MAX = 44;
const fitStep = (s) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > STEP_MAX ? `${t.slice(0, STEP_MAX - 1).trimEnd()}…` : t; };
const joinInfo = (...parts) => parts.filter(Boolean).join(" · ");
// needReason cannot tell a permission prompt from a question, so only an answer-shaped need says "answer".
const ANSWER_NEEDS = new Set(["question", "reply"]);
// `sub`: the row's background-work line (rowParts().sub, e.g. "🟣 Fable review"); it leads the info line, so a bar row
// is two lines plus the bar (owner 12-03, compact rows A).
export function barLook({ on, status, entry, need, step, sub = null }) {
  if (!on) return null;
  if (status === "done") return { tone: "done", fill: 1, right: "done", info: joinInfo(sub, "Finished"), tip: null };
  if (status === "blocked") {
    const info = ANSWER_NEEDS.has(need) ? "Waiting for your answer" : "Waiting for you";
    return { tone: "blocked", fill: entry?.fill ?? 0, right: "needs you", info: joinInfo(sub, info), tip: null };
  }
  if (status !== "working" || !entry) return null;
  const tip = entry.tip ?? null;
  const fill = entry.fill ?? null;
  // A note of the entry's own (a wait's usual time) stands in for the screen's step line.
  return { tone: "working", fill, right: rightLabel(entry), info: joinInfo(sub, entry.head ?? "Working", entry.note ?? fitStep(step)), tip };
}
// The right label (owner 12-03, option 2): "62% · 4m left"; no known end "15m so far"; else the percent ("" gliding).
export function rightLabel(entry) {
  const pct = entry.fill == null ? null : `${Math.round(entry.fill * 100)}%`;
  if (pct && entry.leftMin != null) return `${pct} · ${entry.leftMin}m left`;
  if (entry.spentMin != null) return `${entry.spentMin}m so far`;
  return pct ?? "";
}
// A bar's colour by tone, not the theme's (owner 12-03: the Flockbook dark theme's working/blocked/done are greys):
// Claude orange working (usage.js's Claude shades), amber needs-you and green done (the Flockbook Mac themes').
const BAR_COLOURS = { dark: { working: "#d97757", blocked: "#ff9f0a", done: "#30d158" }, light: { working: "#c15f3c", blocked: "#ff9500", done: "#34c759" } };
export const barColor = (tone, dark) => BAR_COLOURS[dark ? "dark" : "light"][tone] ?? BAR_COLOURS[dark ? "dark" : "light"].working;
// The status slot of a row: a working row with a bar leaves it empty (the program icon's dance is its sign), else the usual mark.
export const markFor = (status, look) => (status === "working" && look?.tone === "working" ? "blank" : "status");
// </pure>

// ---- Reading the records on the tick (everything below talks to the machine; the block above does not) ----

export const KEY_PROGRESS = "flockbook.progress";           // { [address]: Entry }: what each busy tab's bar shows
export const KEY_PROGRESS_SEEN = "flockbook.progress.seen"; // { [address]: { ledger, since, marks: [{d, at}] } }: what the ticks have seen so far

export const progressOf = (address) => (address ? snapShared(KEY_PROGRESS)?.[address] ?? null : null);
export const progressOn = () => ({ list: setting("progress_bars") !== "off", notch: setting("notch_progress") !== "off" });

// One fixed `sh` script for every busy local tab: its text never holds a folder (they are positional arguments, so a
// path with spaces or non-ASCII letters is safe). Mac (BSD stat) and Linux (GNU stat) both work, as in sessions.js.
// Tab separated lines per folder: `S dir mtime size` (the review record), `R dir n born` (each round folder; born falls
// back to its mtime where the file system keeps no birth time), `L dir mtime size path` (each SDD ledger). Times are seconds.
const ROUND_N = "$" + "{p##*/round-}";   // sh's parameter expansion: the round's number, with no basename / sed fork (a literal `${` cannot sit inside the template below)
export const STAT_SCRIPT = String.raw`LC_ALL=C; export LC_ALL
t=$(printf '\t')
if stat -c %Y / >/dev/null 2>&1; then gnu=1; else gnu=; fi
# One stat per folder prints a line per file: birth, mtime, size, name (last: it may hold spaces). A folder's birth time
# that the file system does not keep (0, ?, empty) falls back to its mtime.
for d in "$@"; do
  if [ -n "$gnu" ]; then
    stat -c "%W$t%Y$t%s$t%n" "$d/.review/state.json" "$d"/.review/round-* "$d"/.superpowers/sdd/*/progress.md
  else
    stat -f "%B$t%m$t%z$t%N" "$d/.review/state.json" "$d"/.review/round-* "$d"/.superpowers/sdd/*/progress.md
  fi 2>/dev/null | while IFS="$t" read -r b m z p; do
    case "$p" in
      "$d/.review/state.json") printf 'S\t%s\t%s\t%s\n' "$d" "$m" "$z";;
      "$d/.review/round-"*)
        [ -d "$p" ] || continue
        case "$b" in ''|*[!0-9]*|0) b=$m;; esac
        printf 'R\t%s\t%s\t%s\n' "$d" "${ROUND_N}" "$b";;
      *) printf 'L\t%s\t%s\t%s\t%s\n' "$d" "$m" "$z" "$p";;
    esac
  done
done 2>/dev/null
exit 0`;

// The script's output as Map<folder, { state?: {mtime, size}, rounds: [{n, born}], ledgers: [{path, mtime, size}] }>, times in ms.
// A `round-<x>` folder whose x is not all digits is no round (roundOf takes the largest n; a NaN would print "Round NaN").
export function parseStat(stdout) {
  const out = new Map();
  const at = (dir) => { let e = out.get(dir); if (!e) out.set(dir, (e = { rounds: [], ledgers: [] })); return e; };
  const ms = (v) => (/^\d+$/.test(v ?? "") ? Number(v) * 1000 : NaN);
  for (const line of String(stdout ?? "").split("\n")) {
    const f = line.split("\t");
    if (f.length < 4 || !f[1]) continue;
    if (f[0] === "S") {
      const mtime = ms(f[2]), size = Number(f[3]);
      if (Number.isFinite(mtime) && Number.isFinite(size)) at(f[1]).state = { mtime, size };
    } else if (f[0] === "R") {
      const born = ms(f[3]);
      if (/^\d+$/.test(f[2]) && Number.isFinite(born)) at(f[1]).rounds.push({ n: Number(f[2]), born });
    } else if (f[0] === "L" && f.length >= 5) {
      const mtime = ms(f[2]), size = Number(f[3]);
      if (Number.isFinite(mtime) && Number.isFinite(size)) at(f[1]).ledgers.push({ path: f.slice(4).join("\t"), mtime, size });
    }
  }
  return out;
}

// A file is read again only when its mtime or size changed. path → { mtime, size, value }.
const REVIEW = ".review";   // the review record's folder
const cache = new Map();
// The highest fill shown for one record of one tab (the bar never runs backwards). `address\trecord key` → fill.
const maxFill = new Map();

async function cachedRead(d, touched, file, mtime, size, parse) {
  touched.add(file);
  const c = cache.get(file);
  if (c && c.mtime === mtime && c.size === size) return c.value;
  let text = null;
  try { text = await d.readTextFile(file); } catch { /* gone meanwhile */ }
  if (typeof text !== "string") return null;
  const r = await parse(text);
  if (r.keep !== false) cache.set(file, { mtime, size, value: r.value });
  return r.value;
}

async function reviewRecord(d, touched, info) {
  if (!info?.state) return null;
  const state = await cachedRead(d, touched, `${info.dir}/${REVIEW}/state.json`, info.state.mtime, info.state.size, (text) => {
    try { return { value: JSON.parse(text) }; } catch { return { value: null }; }
  });
  const entry = state ? pipelineProgress({ state, roundDirs: info.rounds, now: d.now }) : null;
  if (!entry || entry.kind === "none") return null;
  const mtime = Math.max(info.state.mtime, ...info.rounds.map((r) => r.born));
  return { mtime, entry, key: `state.json:${state.pr ?? ""}` };
}

// The newest ledger of the folder, with the plan it names (read once per ledger change; its path is relative to the
// folder). Updates `s.marks`: when each done count was first seen. Another ledger resets them; a rewrite with the same
// done count does not.
async function planRecord(d, touched, info, s) {
  if (!info?.ledgers.length) return null;
  const ledger = info.ledgers.reduce((a, b) => (b.mtime > a.mtime ? b : a));
  const value = await cachedRead(d, touched, ledger.path, ledger.mtime, ledger.size, async (text) => {
    const rel = ledgerPlanPath(text);
    let planText = null;
    if (rel) { try { planText = await d.readTextFile(rel.startsWith("/") ? rel : `${info.dir}/${rel}`); } catch { /* no such plan */ } }
    const ids = planTaskIds(planText);
    return { value: { ids, done: ledgerDone(text, ids) }, keep: !rel || typeof planText === "string" };
  });
  if (!value?.ids.length) return null;
  const D = value.ids.filter((id) => value.done.has(id)).length;
  if (s.ledger !== ledger.path || (s.marks.length && D < s.marks[s.marks.length - 1].d)) { s.ledger = ledger.path; s.marks = []; }
  if (!s.marks.length || s.marks[s.marks.length - 1].d !== D) s.marks = [...s.marks, { d: D, at: d.now }].slice(-50);
  const entry = planProgress({ ids: value.ids, done: value.done, marks: s.marks, now: d.now, busySince: s.since });
  return { mtime: ledger.mtime, entry, key: ledger.path };
}

// The addresses whose bar stays as it was: the blocked tabs and every tab with a standing ask (a finished or idle tab that
// ends in a merge, a round or a question is needs-you too, amber at its last fill).
export const keepAddresses = (blocked, asks) => [...new Set([...(blocked ?? []), ...Object.keys(asks ?? {})])];

const byKey = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

// One tick: `busy` = [{address, dir}] (dir null for a tab on another machine), `keep` = the blocked addresses (their bar
// stays as it was). Anything else is dropped. One sh spawn for all the local folders; a changed result is written once.
export async function progressTick(busy, keep = [], deps = {}) {
  const d = { exec, readTextFile, shared, setShared, now: Date.now(), ...deps };
  const was = d.shared(KEY_PROGRESS) ?? {}, seenWas = d.shared(KEY_PROGRESS_SEEN) ?? {};
  const out = {}, seen = {};
  for (const a of keep) { if (was[a]) out[a] = was[a]; if (seenWas[a]) seen[a] = seenWas[a]; }
  const folders = [...new Set(busy.map((b) => b.dir).filter(Boolean))];
  let stats = new Map();
  if (folders.length) {
    try { stats = parseStat((await d.exec("/bin/sh", ["-c", STAT_SCRIPT, "sh", ...folders], { timeout: 10_000 }))?.stdout); } catch { /* no sh: gliding blocks */ }
  }
  const touched = new Set();
  for (const b of busy) {
    const s = { ledger: "", since: d.now, ...(seenWas[b.address] ?? {}) };
    s.marks = [...(s.marks ?? [])];
    const info = b.dir ? stats.get(b.dir) : null;
    if (info) info.dir = b.dir;
    const review = await reviewRecord(d, touched, info);
    const plan = await planRecord(d, touched, info, s);
    let entry = pickRecord(review, plan, d.now);
    const chosen = [review, plan].find((r) => r && r.entry === entry);
    if (entry && chosen && entry.fill != null) {
      const k = `${b.address}\t${chosen.key}`;
      const fill = Math.max(entry.fill, maxFill.get(k) ?? 0);
      maxFill.set(k, fill);
      if (fill !== entry.fill) entry = { ...entry, fill };
    }
    out[b.address] = entry ?? none(spentOf(d.now, s.since));
    seen[b.address] = s;
  }
  for (const k of [...cache.keys()]) if (!touched.has(k)) cache.delete(k);
  const live = new Set([...keep, ...busy.map((b) => b.address)]);
  for (const k of [...maxFill.keys()]) if (!live.has(k.split("\t")[0])) maxFill.delete(k);
  if (JSON.stringify(was) !== JSON.stringify(byKey(out))) d.setShared(KEY_PROGRESS, byKey(out));
  if (JSON.stringify(seenWas) !== JSON.stringify(byKey(seen))) d.setShared(KEY_PROGRESS_SEEN, byKey(seen));
}

// The tick's one call: nothing is read while both switches are off, and what was shown is cleared once.
export async function progressStep(busy, keep, deps = {}) {
  const on = progressOn();
  if (on.list || on.notch) return progressTick(busy, keep, deps);
  const d = { shared, setShared, ...deps };
  for (const key of [KEY_PROGRESS, KEY_PROGRESS_SEEN]) if (Object.keys(d.shared(key) ?? {}).length) d.setShared(key, {});
  cache.clear();
  maxFill.clear();
}
