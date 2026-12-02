// Progress bars (#19): a busy Claude tab shows how far its work is, read from the records the work leaves
// in its worktree: the review pipeline's `.review/state.json` (rounds against the cap) or an SDD plan's ledger
// (tasks done). This file's pure block turns those records into an Entry; reading them comes below it.
// The plan formula (time left = avgStep x (T - D) - elapsedInStep) is credited in THIRD_PARTY_NOTICES.md.

// <pure>
export const CAP_FILL = 0.95;        // the bar never reads full until the work is done
export const FRESH_MS = 6 * 3600000; // a record counts only if it changed within 6 h
export const MAX_GAP_MS = 30 * 60000; // a longer gap between seen plan steps (sleep, a break) is left out

// Whole minutes, at least 1.
export const minutesText = (ms) => `${Math.max(1, Math.round(ms / 60000))} min`;

const none = (left = "") => ({ kind: "none", fill: null, head: "Working", left, tip: left ? `Working · ${left}` : "Working" });
const minutesIn = (now, since) => (Number.isFinite(since) && Number.isFinite(now) ? `${minutesText(now - since)} in` : "");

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
  for (let i = 1; i < k; i++) if (born.has(i) && born.has(i + 1)) lengths.push(born.get(i + 1) - born.get(i));
  const label = `Review ${head.charAt(0).toLowerCase()}${head.slice(1)}`;
  let left, tip;
  if (born.has(k) && lengths.length) {
    const avg = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    const text = minutesText(avg - (now - born.get(k)));
    left = `${text} left`;
    tip = `${label} · about ${text} left in this round`;
  } else {
    left = born.has(k) ? minutesIn(now, born.get(k)) : "";
    tip = left ? `${label} · ${left}` : label;
  }
  return { kind: "pipeline", fill, head, left, tip };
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
  if (!T) return none(minutesIn(now, busySince));
  const D = ids.filter((id) => done?.has(id)).length;
  const gaps = [];
  for (let i = 1; i < (marks?.length ?? 0); i++) {
    const g = marks[i].at - marks[i - 1].at;
    if (g > 0 && g <= MAX_GAP_MS) gaps.push(g);
  }
  const head = `Task ${Math.min(D + 1, T)} of ${T}`;
  const label = `Plan task ${Math.min(D + 1, T)} of ${T}`;
  if (!gaps.length) {
    const left = minutesIn(now, busySince);
    return { kind: "plan", fill: Math.min(CAP_FILL, D / T), head, left, tip: left ? `${label} · ${left}` : label };
  }
  const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const elapsed = Math.max(0, now - marks[marks.length - 1].at);
  const fill = Math.min(CAP_FILL, (D + Math.min(CAP_FILL, elapsed / avg)) / T);
  const text = minutesText(avg * (T - D) - elapsed);
  return { kind: "plan", fill, head, left: `${text} left`, tip: `${label} · about ${text} left` };
}

// Of the review record and the plan record (each `{mtime, entry}` or null), the fresh one changed most recently.
export function pickRecord(review, plan, now) {
  const fresh = [review, plan].filter((r) => r && now - r.mtime <= FRESH_MS);
  if (!fresh.length) return null;
  return fresh.reduce((a, b) => (b.mtime > a.mtime ? b : a)).entry;
}
// </pure>
