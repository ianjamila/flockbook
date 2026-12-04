// Progress bars (#19): a busy Claude tab shows how far its work is, read from the records the work leaves
// in its worktree: the review pipeline's `.review/state.json` (rounds against the cap) or an SDD plan's ledger
// (tasks done). This file's pure block turns those records into an Entry; reading them comes below it.
// The plan formula (time left = avgStep x (T - D) - elapsedInStep) is credited in THIRD_PARTY_NOTICES.md.

import { exec, readTextFile, shared, setShared } from "herdr";
import { snapShared } from "./parked.js";
import { quietGet, quietSet, persistDue } from "./quiet.js";   // the last tick's time: no redraw (owner 12-04 lag)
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

// ---- Real bars (owner 12-03): a CI wait or the merge queue against its typical time; a pipeline stage before review ----
export const WAIT_KEEP = 10;          // waits kept per project and kind
export const WAIT_MIN_SEEN = 3;       // fewer timed waits: the bar glides and says it is learning
export const WAIT_MIN_MS = 60000;     // a shorter "wait" is a blip, not timed
export const GAP_MS = 2 * 60000;      // ticks further apart (the Mac asleep, the app closed): an open wait is not timed
const WAITS = { ci: { head: "CI", noun: "CI wait" }, merging: { head: "Merge queue", noun: "merge" } };
// The live wait a row leads with (state.js overlays(): the first entry with `wait`, as subStatus picks it): CI or merge.
export function waitKind(list) {
  const w = (list ?? []).find((o) => o?.wait);
  return w && WAITS[w.group] ? w.group : null;
}
// The project a wait is timed for: the folder above a worktree, or the machine of a tab on another one.
export function projectOf(dir, address) {
  if (dir) return dir.replace(/\/\.(?:claude\/)?worktrees\/.*$/, "");
  return String(address ?? "").includes("/") ? String(address).split("/")[0] : "local";
}
const median = (xs) => { const v = [...xs].sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
// A wait's bar: `seen` the timed waits of its project and kind (ms). Gliding until WAIT_MIN_SEEN are timed; past the
// typical time it holds at CAP_FILL with minutes so far.
export function waitProgress({ kind, since, seen, now }) {
  const w = WAITS[kind] ?? WAITS.ci;
  const spentMin = spentOf(now, since), n = seen?.length ?? 0;
  if (n < WAIT_MIN_SEEN) {
    const note = `Learning the typical ${w.noun} (${n} of ${WAIT_MIN_SEEN} seen)`;
    return { kind: "wait", fill: null, head: w.head, leftMin: null, spentMin, note, tip: `${w.head} · ${inText(spentMin)} · ${note.toLowerCase()}` };
  }
  const usual = median(seen), elapsed = Math.max(0, now - since);
  const leftMin = leftOf(usual - elapsed), typ = minutesOf(usual);
  const note = leftMin != null ? `Typical ${w.noun}: ${typ} min` : `Longer than the typical ${typ} min`;
  return { kind: "wait", fill: Math.min(CAP_FILL, elapsed / usual), head: w.head, leftMin, spentMin, note,
    tip: leftMin != null ? `${w.head} · about ${leftMin} min left (typical ${typ} min)` : `${w.head} · ${inText(spentMin)}, longer than the typical ${typ} min` };
}
// One tab's wait from one tick to the next: `prev` {kind, since, known, key} or null, `kind` this tick's (or null),
// `watched` whether the last tick was recent, `seenBefore` whether the last ticks saw this tab. `timed`: the ms of a
// wait that just ended, seen whole; else null.
export function waitStep({ prev, kind, key, now, watched, seenBefore }) {
  if (prev && prev.kind === kind) return { wait: watched ? prev : { ...prev, known: false }, timed: null };
  const ms = prev && prev.known && watched ? now - prev.since : NaN;
  const timed = ms >= WAIT_MIN_MS && ms <= ROUND_MAX_MS ? ms : null;
  return { wait: kind ? { kind, since: now, known: watched && seenBefore, key } : null, timed };
}
// The pipeline's stage before its first review, from the title's symbols: 🛠 building, 🧪 tests, ⏳ CI, a review.
const STAGE_WORDS = ["building", "tests", "CI", "review"];
const stageK = (o) => (o?.group === "review" || o?.group === "reviewwait" ? 4 : o?.group === "ci" ? 3 : o?.word === "tests" ? 2 : o?.word === "building" ? 1 : 0);
export function stageOf(list) {
  let n = 0;
  for (const o of list ?? []) n = Math.max(n, stageK(o));
  return n || null;
}
// The title's stage symbols: `held` the highest of 1–3 (what a run's milestone takes), `review` a review dot shows,
// `build` a 🛠 shows, `other` a 🧪 / ⏳ / review dot shows (a build span overlapping them is not timed), `ks` every stage shown.
function stageSymbols(list) {
  const ks = new Set((list ?? []).map(stageK).filter(Boolean));
  return { held: Math.max(0, ...[...ks].filter((k) => k <= 3)), review: ks.has(4), build: ks.has(1), other: [...ks].some((k) => k > 1), ks };
}

// ---- Stage estimates (owner 12-03, plan stage-estimates Rev 3): a run's milestone, and its first build timed ----
export const STAGE_QUIET_MS = 30 * 60000; // no stage symbol for this long: the run is over and the row glides again
export const BUILD_KEY = "build";         // KEY_PROGRESS_WAITS.usual["build\tproject"]: timed first builds (the CI learner keeps "ci\t…")
// A learned time's spread (`seen` ms, the last WAIT_KEEP kept): nearest-rank quartiles; steady when at least WAIT_MIN_SEEN
// agree within a factor of two (then a countdown is honest, else the range is shown).
export function typicalRange(seen) {
  const v = (seen ?? []).filter(Number.isFinite).sort((a, b) => a - b), n = v.length;
  if (!n) return { n: 0, median: null, lo: null, hi: null, steady: false };
  const lo = v[Math.floor((n - 1) / 4)], hi = v[Math.ceil((3 * (n - 1)) / 4)];
  return { n, median: median(v), lo, hi, steady: n >= WAIT_MIN_SEEN && hi <= 2 * lo };
}
// One tab's stage run from one tick to the next (pure; `prev` is never changed). A run = { dir, start, m (milestone 1–3),
// quiet (when its symbols went, or null), spans (🛠 spans begun), span: { start, open, first, ok, est } | null }.
// It starts when a working tab in a pipeline repo, with no review / plan record and no live wait, shows 🛠 / 🧪 / ⏳ (a
// review dot alone does not start one); it ends when the turn ends, a record or wait wins, the folder changes or is no
// pipeline repo (`pipeline` false; null = not known this tick: dir null or a failed stat, the run holds), or no symbol
// shows for STAGE_QUIET_MS. Only the run's FIRST 🛠 span, begun at milestone 1, is timed and counted down: `ok` while its
// start was seen (`gapOk`: this tab's last tick was a busy one within GAP_MS, and it had no 🛠: `lastBuild`), every gap
// since was short, no 🧪 / ⏳ / review dot showed and no block came between. `sample`: the ms of an ok span whose end
// was seen in the same run, 1 min – 3 h; else null. `seen` the project's timed builds, snapshotted at span start (`est`).
export function stageStep({ prev, list, dir, now, gapOk, lastBuild, working, recordOrWait, pipeline, seen }) {
  const none = { stage: null, sample: null };
  if (!working || recordOrWait || pipeline === false) return none;
  if (prev && dir && prev.dir !== dir) return none;
  const sym = stageSymbols(list);
  const shows = sym.ks.size > 0;
  let run;
  if (prev) run = { ...prev, span: prev.span ? { ...prev.span } : null };
  else if (pipeline === true && sym.held) run = { dir, start: now, m: 0, quiet: null, spans: 0, span: null };
  else return none;
  if (shows) run.quiet = null;
  else if (run.quiet == null) run.quiet = now;
  else if (now - run.quiet > STAGE_QUIET_MS) return none;
  run.m = Math.max(run.m, sym.held);
  let sample = null;
  const sp = run.span;
  if (sym.build && sp?.open) {
    if (!gapOk || sym.other) sp.ok = false;
  } else if (sym.build) {
    const first = run.spans === 0 && run.m === 1;
    run.span = { start: now, open: true, first, ok: first && gapOk && lastBuild === false, est: first ? typicalRange(seen) : null };
    run.spans += 1;
  } else if (sp?.open) {
    sp.open = false;
    const ms = now - sp.start;
    if (sp.ok && gapOk && ms >= WAIT_MIN_MS && ms <= ROUND_MAX_MS) sample = ms;
  }
  return { stage: run, sample };
}
// A block or a standing ask voids the open span (no sample, no countdown for it); the run and its milestone stay.
export const holdStage = (run) => (run?.span?.open && run.span.ok ? { ...run, span: { ...run.span, ok: false } } : run);
// A run's bar. Stage 4 shows only while a review dot does (it is not held); the head's word only while the shown stage's
// own symbol shows. A counted-down first build fills against the usual build; otherwise the milestone's half step.
export function stageProgress({ run, list, since, now }) {
  const sym = stageSymbols(list), of = STAGE_WORDS.length;
  const stage = sym.review ? 4 : Math.max(1, run.m);
  const word = sym.ks.has(stage) ? STAGE_WORDS[stage - 1] : null;
  const spentMin = spentOf(now, since), sp = run.span;
  let fill = (stage - 0.5) / of, leftMin = null, note = null, tipEnd = inText(spentMin);
  if (sp?.open && sp.ok && sp.est?.steady && stage === 1) {
    const elapsed = Math.max(0, now - sp.start), typ = minutesOf(sp.est.median);
    fill = Math.min(CAP_FILL, elapsed / sp.est.median) / of;
    leftMin = leftOf(sp.est.median - elapsed);
    note = leftMin != null ? `usual build ${typ}m` : `longer than the usual ${typ}m`;
    tipEnd = leftMin != null ? `about ${leftMin} min left (usual build ${typ} min)` : `${inText(spentMin)}, longer than the usual build of ${typ} min`;
  } else if (sp?.open && sp.first) {
    const e = sp.est;
    note = e.n >= WAIT_MIN_SEEN ? `builds ${minutesOf(e.lo)}–${minutesOf(e.hi)}m` : `learning build time (${e.n} of ${WAIT_MIN_SEEN})`;
  }
  return { kind: "stage", fill, head: `Stage ${stage} of ${of}`, word, leftMin, spentMin, note,
    tip: `Pipeline stage ${stage} of ${of}${word ? `: ${word}` : ""}${tipEnd ? ` · ${tipEnd}` : ""}${note && leftMin == null ? ` · ${note}` : ""}` };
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
  // A stage's word ("building") follows its head only where the row's background line does not already say it (the
  // notch has none). A note of the entry's own (a wait's usual time) stands in for the screen's step line.
  const head = entry.word && !String(sub ?? "").toLowerCase().includes(entry.word.toLowerCase()) ? `${entry.head} · ${entry.word}` : entry.head;
  return { tone: "working", fill, right: rightLabel(entry), cols: rightCols(entry), info: joinInfo(sub, head ?? "Working", entry.note ?? fitStep(step)), tip };
}
// The right label as two columns, so the tab list lines up every row's percentage and time (owner 12-03 "fix alignment
// of percentages and min left to be uniform"): { pct: "27%" | null, time: "13m so far" | "55m left" | null }.
export function rightCols(entry) {
  const pct = entry.fill == null ? null : `${Math.round(entry.fill * 100)}%`;
  const time = pct && entry.leftMin != null ? `${mins(entry.leftMin)} left` : entry.spentMin != null ? `${mins(entry.spentMin)} so far` : null;
  return { pct, time };
}
// Minutes as the label says them: "40m"; from 1,000 min whole hours ("24h"), so a day-long tab fits its column (PR #23).
const mins = (m) => (m >= 1000 ? `${Math.floor(m / 60)}h` : `${m}m`);
// The tab list's label columns for the rows it shows (PR #23 review: fixed 36 + 14 + 78 px left a name ~27 px in a 250 px
// list): { pct, dot, time } px, the same on every row so they line up, each as wide as the widest label in it (12 pt
// semibold: about 6.2 px a character, digits 7), never wider than the fixed widths were. 0 = nothing shown there.
export function colWidths(list) {
  const cols = list.filter(Boolean);
  const longest = Math.max(0, ...cols.map((c) => String(c.time ?? "").length));
  return {
    pct: cols.some((c) => c.pct) ? 32 : 0,
    dot: cols.some((c) => c.pct && c.time) ? 12 : 0,
    time: longest ? Math.min(78, Math.ceil(longest * 6.2) + 2) : 0,
  };
}
// The right label (owner 12-03, option 2; the percentage leads on every filled bar, owner 12-03 stage-estimates pick):
// "62% · 4m left"; no known end "13% · 40m so far"; gliding "40m so far"; else the percent alone ("" with nothing).
export function rightLabel(entry) {
  const pct = entry.fill == null ? null : `${Math.round(entry.fill * 100)}%`;
  const c = rightCols(entry);
  return pct && entry.leftMin != null ? `${pct} · ${c.time}` : joinInfo(pct, c.time);
}
// A bar's colour by tone, not the theme's (owner 12-03: the Flockbook dark theme's working/blocked/done are greys):
// Claude orange working (usage.js's Claude shades), amber needs-you and green done (the Flockbook Mac themes').
const BAR_COLOURS = { dark: { working: "#d97757", blocked: "#ff9f0a", done: "#30d158" }, light: { working: "#c15f3c", blocked: "#ff9500", done: "#34c759" } };
export const barColor = (tone, dark) => BAR_COLOURS[dark ? "dark" : "light"][tone] ?? BAR_COLOURS[dark ? "dark" : "light"].working;
// The status slot of a row: a working row with a bar leaves it empty (the program icon's dance is its sign), else the usual mark.
export const markFor = (status, look) => (status === "working" && look?.tone === "working" ? "blank" : "status");
// A hex colour (#rgb, #rrggbb, #rrggbbaa) at `a` of its own opacity, as #rrggbbaa: what `.opacity(a)` makes of a plain
// filled box, so a bar paints its tint itself instead of through an extra box (lag 12-04: every element of the tab list
// is rebuilt on each animation frame). null for anything else, and the caller keeps the extra box.
export function tint(hex, a) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(hex ?? ""));
  if (!m) return null;
  const hex6 = m[1].toLowerCase(), h = hex6.length === 3 ? [...hex6].map((c) => c + c).join("") : hex6;
  const own = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
  const alpha = Math.round(Math.min(1, Math.max(0, own * a)) * 255);
  return `#${h.slice(0, 6)}${alpha.toString(16).padStart(2, "0")}`;
}
// </pure>

// ---- Reading the records on the tick (everything below talks to the machine; the block above does not) ----

export const KEY_PROGRESS = "flockbook.progress";           // { [address]: Entry }: what each busy tab's bar shows
export const KEY_PROGRESS_SEEN = "flockbook.progress.seen"; // { [address]: { ledger, since, marks: [{d, at}], working, wait, stage?, build?, held? } }: what the ticks have seen so far
export const KEY_PROGRESS_WAITS = "flockbook.progress.waits"; // { at: last tick (at most PERSIST_MS old), usual: { "kind\tproject": [ms…] } }: timed CI / merge waits and first builds
const KEY_WAITS_AT = "flockbook.progress.waits.at";           // quiet.js: the last tick's own time

// The title symbols of a tab (state.js overlays()): state.js hands it over when it loads, since progress.js cannot import
// state.js (state → asks → progress would loop). Until then: none.
let overlayReader = () => [];
export function setOverlayReader(fn) { overlayReader = fn; }
export const readOverlays = (a) => { try { return a ? overlayReader(a) ?? [] : []; } catch { return []; } };

export const progressOf = (address) => (address ? snapShared(KEY_PROGRESS)?.[address] ?? null : null);
export const progressOn = () => ({ list: setting("progress_bars") !== "off", notch: setting("notch_progress") !== "off" });

// One fixed `sh` script for every busy local tab: its text never holds a folder (they are positional arguments, so a
// path with spaces or non-ASCII letters is safe). Mac (BSD stat) and Linux (GNU stat) both work, as in sessions.js.
// Tab separated lines per folder: `S dir mtime size` (the review record), `R dir n born` (each round folder; born falls
// back to its mtime where the file system keeps no birth time), `L dir mtime size path` (each SDD ledger), `P dir mtime size`
// (a pipeline repo's .claude/pipeline.yml). Times are seconds.
const ROUND_N = "$" + "{p##*/round-}";   // sh's parameter expansion: the round's number, with no basename / sed fork (a literal `${` cannot sit inside the template below)
export const STAT_SCRIPT = String.raw`LC_ALL=C; export LC_ALL
t=$(printf '\t')
if stat -c %Y / >/dev/null 2>&1; then gnu=1; else gnu=; fi
# One stat per folder prints a line per file: birth, mtime, size, name (last: it may hold spaces). A folder's birth time
# that the file system does not keep (0, ?, empty) falls back to its mtime.
for d in "$@"; do
  if [ -n "$gnu" ]; then
    stat -c "%W$t%Y$t%s$t%n" "$d/.review/state.json" "$d"/.review/round-* "$d"/.superpowers/sdd/*/progress.md "$d/.claude/pipeline.yml"
  else
    stat -f "%B$t%m$t%z$t%N" "$d/.review/state.json" "$d"/.review/round-* "$d"/.superpowers/sdd/*/progress.md "$d/.claude/pipeline.yml"
  fi 2>/dev/null | while IFS="$t" read -r b m z p; do
    case "$p" in
      "$d/.review/state.json") printf 'S\t%s\t%s\t%s\n' "$d" "$m" "$z";;
      "$d/.claude/pipeline.yml") printf 'P\t%s\t%s\t%s\n' "$d" "$m" "$z";;
      "$d/.review/round-"*)
        [ -d "$p" ] || continue
        case "$b" in ''|*[!0-9]*|0) b=$m;; esac
        printf 'R\t%s\t%s\t%s\n' "$d" "${ROUND_N}" "$b";;
      *) printf 'L\t%s\t%s\t%s\t%s\n' "$d" "$m" "$z" "$p";;
    esac
  done
done 2>/dev/null
exit 0`;

// The script's output as Map<folder, { state?: {mtime, size}, rounds: [{n, born}], ledgers: [{path, mtime, size}], pipeline? }>, times in ms.
// A `round-<x>` folder whose x is not all digits is no round (roundOf takes the largest n; a NaN would print "Round NaN").
export function parseStat(stdout) {
  const out = new Map();
  const at = (dir) => { let e = out.get(dir); if (!e) out.set(dir, (e = { rounds: [], ledgers: [] })); return e; };
  const ms = (v) => (/^\d+$/.test(v ?? "") ? Number(v) * 1000 : NaN);
  for (const line of String(stdout ?? "").split("\n")) {
    const f = line.split("\t");
    if (f.length < 4 || !f[1]) continue;
    if (f[0] === "P") at(f[1]).pipeline = true;
    else if (f[0] === "S") {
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

// One tick: `busy` = [{address, dir, working, a}] every open tab that is not blocked (dir null for a tab on another machine;
// `working` false: its turn is over, so it gets a bar only for a live CI / merge wait; `a` its agent, for its title
// symbols), `keep` = the blocked addresses (their bar stays as it was). Anything else is dropped. One sh spawn for the
// working tabs' local folders; a changed result is written once.
export async function progressTick(busy, keep = [], deps = {}) {
  const d = { exec, readTextFile, shared, setShared, quietGet, quietSet, now: Date.now(), overlaysOf: (b) => readOverlays(b.a), ...deps };
  const was = d.shared(KEY_PROGRESS) ?? {}, seenWas = d.shared(KEY_PROGRESS_SEEN) ?? {};
  const waitsWas = d.shared(KEY_PROGRESS_WAITS) ?? { at: null, usual: {} };
  // The last tick's time: the quiet one, else (after a restart) the stored one, up to PERSIST_MS older, so a pause reads
  // a little longer than it was (the 2 min rule errs toward "not watched", never toward timing a gap).
  const lastAt = d.quietGet(KEY_WAITS_AT) ?? waitsWas.at;
  const watched = Number.isFinite(lastAt) && d.now - lastAt <= GAP_MS;
  const usual = { ...(waitsWas.usual ?? {}) };
  const out = {}, seen = {};
  // A blocked tab (or one with a standing ask) keeps its bar and record; its open build span is void (`holdStage`), and
  // `held` tells its next busy tick that the tick before was not one (so no span starts as "seen from its start").
  for (const a of keep) {
    if (was[a]) out[a] = was[a];
    const r = seenWas[a];
    if (r) seen[a] = r.held && r.stage === holdStage(r.stage) ? r : { ...r, held: true, ...(r.stage ? { stage: holdStage(r.stage) } : {}) };
  }
  const isWorking = (b) => b.working !== false;
  const folders = [...new Set(busy.filter(isWorking).map((b) => b.dir).filter(Boolean))];
  let stats = new Map(), statOk = false;
  if (folders.length) {
    try {
      const r = await d.exec("/bin/sh", ["-c", STAT_SCRIPT, "sh", ...folders], { timeout: 10_000 });
      stats = parseStat(r?.stdout);
      statOk = r?.code === 0;
    } catch { /* no sh: gliding blocks */ }
  }
  const touched = new Set();
  for (const b of busy) {
    const before = seenWas[b.address];
    const s = { ledger: "", since: d.now, ...(before ?? {}) };
    s.marks = [...(s.marks ?? [])];
    delete s.held;
    const working = isWorking(b);
    // Minutes so far count from when the tab started working, not from when Flockbook first saw it idle.
    if (working && before && before.working === false) s.since = d.now;
    s.working = working;
    const list = d.overlaysOf(b) ?? [];
    const kind = waitKind(list);
    const step = waitStep({ prev: s.wait ?? null, kind, key: `${kind}\t${projectOf(b.dir, b.address)}`, now: d.now, watched, seenBefore: Boolean(before) });
    if (step.timed != null) usual[s.wait.key] = [...(usual[s.wait.key] ?? []), step.timed].slice(-WAIT_KEEP);
    s.wait = step.wait;
    seen[b.address] = s;
    // The records are read only for a working tab with no live wait (a finished turn reads no files).
    let entry = null, chosen = null, info = null;
    if (!kind && working) {
      info = b.dir ? stats.get(b.dir) : null;
      if (info) info.dir = b.dir;
      const review = await reviewRecord(d, touched, info);
      const plan = await planRecord(d, touched, info, s);
      entry = pickRecord(review, plan, d.now);
      chosen = [review, plan].find((r) => r && r.entry === entry);
    }
    // The pipeline stage run: every busy tick moves it (a turn's end, a record or a wait ends it), so a build's end is seen.
    const runWas = s.stage ?? null;
    const bkey = `${BUILD_KEY}\t${projectOf(runWas?.dir ?? b.dir, b.address)}`;
    const pipeline = !working || kind || !b.dir || !statOk ? null : Boolean(info?.pipeline);
    const st = stageStep({ prev: runWas, list, dir: b.dir, now: d.now, gapOk: watched && Boolean(before) && !before.held,
      lastBuild: Boolean(before?.build), working, recordOrWait: Boolean(kind || entry), pipeline, seen: usual[bkey] });
    if (st.sample != null) usual[bkey] = [...(usual[bkey] ?? []), st.sample].slice(-WAIT_KEEP);
    if (runWas && st.stage?.start !== runWas.start) maxFill.delete(`${b.address}\tstage\t${runWas.start}`);
    if (st.stage) s.stage = st.stage; else delete s.stage;
    if (stageSymbols(list).build) s.build = true; else delete s.build;
    // A live CI / merge wait is what the tab does now: it wins over the review or plan record.
    if (kind) { out[b.address] = waitProgress({ kind, since: s.wait.since, seen: usual[s.wait.key], now: d.now }); continue; }
    // A finished turn whose own shell or agent still runs (state.js overlays: the ⚙ entry, `live`; not a leftover behind a
    // hand-off or an ask) is still work: it glides with minutes since the turn began, as a working tab with no record does
    // (owner 12-03: the #2957 / #2338 tabs, a test re-run and a measurement, showed the bare spinner and no bar).
    if (!working) {
      if (list.some((o) => o?.group === "background" && o.live)) out[b.address] = none(spentOf(d.now, s.since));
      continue;
    }
    if (!entry && st.stage) { entry = stageProgress({ run: st.stage, list, since: s.since, now: d.now }); chosen = { key: `stage\t${st.stage.start}` }; }
    if (entry && chosen && entry.fill != null) {
      const k = `${b.address}\t${chosen.key}`;
      const fill = Math.max(entry.fill, maxFill.get(k) ?? 0);
      maxFill.set(k, fill);
      if (fill !== entry.fill) entry = { ...entry, fill };
    }
    out[b.address] = entry ?? none(spentOf(d.now, s.since));
  }
  for (const k of [...cache.keys()]) if (!touched.has(k)) cache.delete(k);
  const live = new Set([...keep, ...busy.map((b) => b.address)]);
  for (const k of [...maxFill.keys()]) if (!live.has(k.split("\t")[0])) maxFill.delete(k);
  if (JSON.stringify(was) !== JSON.stringify(byKey(out))) d.setShared(KEY_PROGRESS, byKey(out));
  if (JSON.stringify(seenWas) !== JSON.stringify(byKey(seen))) d.setShared(KEY_PROGRESS_SEEN, byKey(seen));
  // Its `at` changes every tick: the time is kept in quiet.js and stored only with a changed `usual` or PERSIST_MS after the last store.
  d.quietSet(KEY_WAITS_AT, d.now);
  if (JSON.stringify(usual) !== JSON.stringify(waitsWas.usual ?? {}) || persistDue(waitsWas.at, d.now)) d.setShared(KEY_PROGRESS_WAITS, { at: d.now, usual });
}

// The tick's one call: nothing is read while both switches are off, and what was shown is cleared once.
export async function progressStep(busy, keep, deps = {}) {
  const on = progressOn();
  if (on.list || on.notch) return progressTick(busy, keep, deps);
  const d = { shared, setShared, quietSet, ...deps };
  for (const key of [KEY_PROGRESS, KEY_PROGRESS_SEEN]) if (Object.keys(d.shared(key) ?? {}).length) d.setShared(key, {});
  // The timed waits stay (slow to learn); only the tick time goes, so a wait open when the switches went off is not timed.
  d.quietSet(KEY_WAITS_AT, null);
  const w = d.shared(KEY_PROGRESS_WAITS);
  if (w?.at != null) d.setShared(KEY_PROGRESS_WAITS, { ...w, at: null });
  cache.clear();
  maxFill.clear();
}
