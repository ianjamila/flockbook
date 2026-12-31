// Asks a session ends its turn with in plain text, not as a question card: the review pipeline's
// "🔁 Extra review round needed #N: round K · head … · repo …" (the owner grants it by typing `extra round`
// themselves; the pipeline counts only the owner's own words, so nothing here answers it) and the merge
// hand-off "🔀 Ready to merge #N — say "merge"". They wait for the owner like a question does, so the
// "Needs you" page lists them. Read from the bottom of each local agent's screen (hc read) every 15 s,
// one copy of the mod at a time (a claim in shared state, as the auto-mover does).
// Also any other reply that waits on the owner (owner 11-11, 18:17): its last paragraph tells the owner what to
// say ('Say "OK, run both" to approve. Or say "watchdog only"…': kind "reply") or its last line is a question
// ("Should I run both now?": kind "question").
// And whether a 🔀 left in a tab's title after the merge is really merged (owner 11-11, 18:15: a merged PR still
// showed as "Merging"): the PR's number comes from the merge hand-off, or from a "#N is merged" line on screen, and
// GitHub says (gh pr view, at most every 2 minutes per tab, only while a 🔀 without a hand-off shows).
import { hc, shared, setShared, exec, panes, home, appHome, readTextFile, writeTextFile } from "herdr";
import { quietGet, quietSet } from "./quiet.js";   // locks and last-ran times: no redraw (owner 12-04 lag)
import { agents, snapShared, awayOf } from "./parked.js";
import { setting } from "./config.js";
import { progressStep, keepAddresses } from "./progress.js";
import * as sidecar from "./sidecar.js";

export const KEY_ASKS = "flockbook.asks";       // { [address]: { kind: "round" | "merge" | "migration" | "reply" | "question", pr?, round?, words?, text? } }
export const KEY_BG = "flockbook.background";  // { [address]: { shells, agents } }: work still running after the turn ended
export const KEY_ENDED = "flockbook.ended";     // { [address]: true }: Herdr says "working" but the turn ended (turnEnded)
export const KEY_HANDOFF = "flockbook.handoff"; // { [address]: true }: a finished turn whose last reply gave a hand-off (re-entry prompt)
export const KEY_PRS = "flockbook.prs";         // { [address]: { pr, repo, state?: "OPEN" | "MERGED" | "CLOSED", checked? } }
const KEY_AT = "flockbook.asks.at";
export const TICK_MS = 15_000;

const RULE = /^\s*─{20,}\s*$/;
// A named session (/rename, or a branch + resume) draws its name in the box's top line ("──── name ─"); a long name fills
// the line and leaves no ─ in front of it (owner 12-30: such a tab never reached Finished). Same rule in accounts.js,
// composer.js boxOf and the helper's queue.rs box_edges: change them together.
const NAMED = /\S ─+\s*$/;
// Whether line i is the input box's "❯" row: a rule above it, or the name, which counts only right above a "❯" at the left
// edge (a picker's rows are indented).
const boxRow = (lines, i) => /^\s*❯/.test(lines[i]) && (RULE.test(lines[i - 1]) || (/^❯/.test(lines[i]) && NAMED.test(lines[i - 1])));
// Each must END the reply (its last line, or the last two when the terminal wrapped it).
// Claude Code may draw a dim hint after the last line ("(disable recaps in /config)", 11-12 19:02: a merge ask
// showed as a plain reply, without its Merge button): allowed after either line.
const ROUND = /Extra review round needed\s+#(\d{1,6})\s*:\s*round\s+(\d{1,3})\s*·.*\brepo\s+\S+?(?:\s*\([^()\n]*\bin \/config\))?\s*$/i;
const MERGE = /Ready to merge\s+#(\d{1,6}(?:\s*,\s*#?\d{1,6})*)\s*—\s*say\s+"merge"\S*(?:\s*\([^()\n]*\bin \/config\))?\s*$/i;
// 'reply "go migration 1818"', 'type “go for the 1790 migration”', 'say "go migration #1818"'.
const MIGRATION = /\b(?:reply|type|say)\s*:?\s*["“'`]go\s+(?:for\s+(?:the\s+)?)?(?:migration\s+#?(\d{1,6})|#?(\d{1,6})\s+migration)/i;
const ANY_REPLY = /\b(?:reply|type|say)\s+(?:with\s+)?anything\b/i;
// 'Say "OK, run both" to approve', 'reply “watchdog only”', 'type `yes`'. The words in quotes are the answers.
// The heading may start the reply, after Claude Code's ⏺ marker (s13 Codex R1 P2).
const WORTH = /^\s*(?:⏺\s*)?(?:\*\*)?(?:also\s+)?worth\s+considering\b/i;
const SAY = /\b(?:say|reply|type|answer)\s*(?:with\s+)?:?\s*(?:"([^"\n]{1,60})"|“([^”\n]{1,60})”|'([^'\n]{1,60})'|`([^`\n]{1,60})`)/gi;
// Just before a SAY match: "you'll", "you will", "you'd", "you would" — the reply tells a later step, it asks nothing now.
// Owner 12-13 ("why is this in Needs you if it doesn't need me?"): also "you'll need to type …" and "I'll ask you to
// say "merge" when it's ready" / "we will then ask you to reply …" / "I'm going to ask you to …": a step announced for
// later while a background build still runs, not an ask now. "Say "merge" when you're ready" still asks.
const LATER = /(?:\byou(?:['’]ll|['’]d|\s+will|\s+would)(?:\s+(?:then|later|just))?(?:\s+(?:need|want|have|get|be\s+asked)\s+to)?|\b(?:I|we)(?:['’]ll|['’]d|\s+will|\s+would|\s+am\s+going\s+to|['’]m\s+going\s+to|\s+are\s+going\s+to|['’]re\s+going\s+to)(?:\s+(?:then|later|also|just))?\s+(?:ask|need|want|get|have)\s+you\s+to|\bthen\s+(?:I|we)(?:['’]ll|\s+will)\s+ask\s+you\s+to)\s+$/i;
// "filed as issue #2695: should …", "Filed idea #12: could …": the words after the colon are that issue's title.
const FILED_TITLE = /\b(?:filed|issue|idea|follow-?up)\b[^.!?]*#\d+\s*:/i;
// A merge that happened: "#1821 is merged", "#1821 was merged", "merged #1821", "#1821 merged".
const MERGED = /(?:#(\d{1,6})\b[^.\n]{0,30}?\b(?:is|was|has been|got)?\s*merged\b|\bmerged\s+(?:PR\s+)?#(\d{1,6})\b)/gi;
const REPO = /\brepo\s+([\w.-]+\/[\w.-]+)/g;
const RIGHT_NOTICE = /^\s{10,}[✔✓✗⚠]\s/;
const AGENT_NOTICE = /^⏺\s+(?:Agent|Background (?:agent|command|task|shell)|Task|Shell)\b.*\b(?:finished|completed|failed|stopped|killed|was stopped)\b/i;
// Lines Claude Code draws between a finished reply and the input box: its status/spinner line and the tip
// under it. A user prompt (❯ / >) or new output (⏺, ⎿ of a tool) after the ask means the turn moved on.
const STATUS = /^\s*(?:[✻✳✶✢✽·*◐◑◒◓⠀-⣿]\s|⎿\s+Tip)/u;

// The ask a screen ends with, or null. `screen`: hc read's text (the screen, no history). `opts` (the plus build's
// workflow settings, read by the tick): `pipeline` — the review pipeline's round / merge / migration lines are asks;
// `worth` — an "Also worth considering" list at the end asks nothing. Both on when not given.
export function pendingAsk(screen, { pipeline = true, worth = true } = {}) {
  const lines = String(screen ?? "").split(/\r?\n/);
  // The input box: the last "❯" row with a rule above it; the reply ends above that rule.
  let top = -1;
  for (let i = lines.length - 1; i > 0; i--) {
    if (boxRow(lines, i)) { top = i - 1; break; }
  }
  if (top < 0) return null;
  for (let i = top - 1; i >= 0; i--) {
    if (!lines[i].trim() || STATUS.test(lines[i])) continue;
    // Claude Code indents a reply's text; a line at the left edge is a prompt (❯ / >: the turn moved on),
    // a reply's first line (⏺), or a notice drawn under the reply ("Context past 200K: …") to skip.
    if (/^[❯>]/.test(lines[i])) return null;
    if (/^\S/.test(lines[i]) && !/^⏺/.test(lines[i])) continue;
    // A background agent's or task's notice under the reply ('⏺ Agent "Opus check" finished · 1m 36s') is not a new turn.
    if (AGENT_NOTICE.test(lines[i])) continue;
    // A right-aligned notice Claude Code draws above the box ("✔ Update installed · Restart to apply") is not reply text.
    if (RIGHT_NOTICE.test(lines[i])) continue;
    // Claude Code's "※ recap: …" under a finished reply wraps onto indented lines; the whole block is its summary, not
    // the reply (owner 11-13: 'type "extra round"' in a recap hid the round line and its Extra round button).
    let r = i;
    while (r > 0 && lines[r - 1].trim() && /^\s/.test(lines[r])) r--;
    if (/^※/.test(lines[r])) { i = r; continue; }
    const l = lines[i].replace(/^⏺\s?/, "  ");
    // The last lines of the reply: the ask's line may wrap ("· repo acme-co" / "/webshop").
    for (const tail of pipeline ? [l, `${lines[i - 1] ?? ""}${l.trim()}`, `${lines[i - 1] ?? ""} ${l.trim()}`] : []) {
      let m = ROUND.exec(tail);
      if (m) return { kind: "round", pr: Number(m[1]), round: Number(m[2]) };
      m = MERGE.exec(tail);
      // "#1864, #1867": every PR, so the marker names both (11-12); `pr` stays the first.
      if (m) { const prs = m[1].split(",").map((x) => Number(x.replace("#", "").trim())); return prs.length > 1 ? { kind: "merge", pr: prs[0], prs } : { kind: "merge", pr: prs[0] }; }
    }
    // A go for a live-database change has no fixed line: the reply's LAST paragraph asks for it in words
    // ('Next step: reply "go migration 1818" …'). The paragraph: the lines up to the blank line above.
    let j = i;
    while (j > 0 && lines[j - 1].trim() && i - j < 10) j--;
    // A tool's block ("⏺ Running … ⎿ $ cmd; echo "exit $?"") is the turn still working, not a reply asking
    // anything: its ⎿ output line may end in "?" (11-12 log review: 4 of 6 "questions" were these).
    if (lines.slice(j, i + 1).some((x) => /^\s*⎿/.test(x))) return null;
    const para = lines.slice(j, i + 1).map((x) => x.trim()).join(" ");
    const m = pipeline ? MIGRATION.exec(para) : null;
    if (m) return { kind: "migration", pr: Number(m[1] ?? m[2]) };
    // Owner 11-29 (#2730): "migration 100400 has to be live first. Reply with anything … apply dialog": the go in other
    // words; any reply starts it. `pr`: the PR the paragraph names.
    const pa = pipeline && ANY_REPLY.test(para) && /\bmigration\b/i.test(para) ? /#(\d{1,6})\b/.exec(para) : null;
    if (pa) return { kind: "migration", pr: Number(pa[1]), any: true };
    // An "Also worth considering" list (the owner's reply format puts it last) holds optional suggestions: a
    // 'say "merge #12" when you want it in' or a "want it next?" there asks nothing (owner 11-12 17:28: a merged,
    // finished tab sat in Needs you). Its heading is in the paragraph or just above it (after a blank line).
    let h = j - 1;
    while (h > 0 && !lines[h].trim()) h--;
    if (worth && (WORTH.test(para) || (h >= 0 && h < j && WORTH.test(lines[h])))) return null;
    // Any other answer the reply asks for in words, or a question it ends with.
    // A later step told, not asked for now ("when it's time to merge you'll type "merge"", owner 11-28): no ask.
    const words = [...para.matchAll(SAY)].filter((x) => !LATER.test(para.slice(0, x.index)))
      .map((x) => x[1] ?? x[2] ?? x[3] ?? x[4]).filter((w, k, l) => w.trim() && l.indexOf(w) === k);
    if (words.length) return { kind: "reply", words, text: para.slice(0, 240) };
    if (/\?["”')]*$/.test(para)) {
      // The last sentence quotes a filed issue's question ("filed as issue #2695: should …?", owner 11-28 t8s): the
      // question is the issue's title, not one for the owner. A question of its own after it still asks.
      const last = para.replace(/\?["”')]*$/, "").split(/(?<=[.!?])\s+/).pop();
      if (FILED_TITLE.test(last)) return null;
      return { kind: "question", text: para.slice(0, 240) };
    }
    return null;
  }
  return null;
}

// A finished reply that hands the work to a fresh session: "yes, clear" + a re-entry prompt (the owner's CLAUDE.md
// "Clear vs continue"), "safe to /clear", "start a fresh session with …", or a compaction recap naming the
// re-entry prompt. Read on the screen from just above the input box back to the last prompt (❯ / > at the left
// edge: an older turn's hand-off doesn't count once you typed after it). Not an ask: nothing to answer here.
// Owner 11-29: also a short prompt's "Full prompt: ~/claude-notes/handoffs/<topic>.md" line (CLAUDE.md "Re-entry prompts");
// 12-30: with words before the path too, and with the path split after a "/" (its lines are joined by a space here), as
// blocks.js FULL_LINE and `whole` (which find the prompt itself) read it.
const HANDOFF = /\byes,\s*clear\b|\bre-?entry prompt\b|\bsafe to \/clear\b|\b(?:paste|start)\b[^.]{0,40}\bfresh session\b|\bfull prompt\b(?:\W{0,4}|\s*(?:\([^)]{0,40}\))?(?:\*\*)?:[^~/]{0,80})[~/]\S*\/ ?handoffs\/ ?[\w.-]+\.md/i;
export function handoffGiven(screen) {
  const lines = String(screen ?? "").split(/\r?\n/);
  let top = -1;
  for (let i = lines.length - 1; i > 0; i--) {
    if (boxRow(lines, i)) { top = i - 1; break; }
  }
  if (top < 0) return false;
  let from = 0;
  for (let i = top - 1; i >= 0; i--) if (/^[❯>]/.test(lines[i])) { from = i + 1; break; }
  // #36 (12-07): only Claude's own words count. A pasted re-entry prompt is the prompt's text (its wrapped lines are
  // indented under the ❯ line, up to the first line at column 0), and a tool's call and output (⏺ Bash(…) / ⏺ Read 2
  // files (ctrl+o …) and its ⎿ lines, up to the next line at column 0) may show a hand-off file read: a session that
  // only RECEIVED a re-entry prompt read "hand-off given" and so "Finished" while its own wait still ran.
  if (from > 0) while (from < top && !/^\S/.test(lines[from])) from++;
  // Owner 12-13: a reply that asks with a click (AskUserQuestion: "Ready to merge … say merge", with the re-entry
  // prompts above it) goes on in the SAME turn once the owner answers ("⏺ Answered Claude's questions:"), e.g. into a
  // merge-queue wait. Only what Claude said after the last answer counts, so a hand-off given before the click no
  // longer reads as "Finished · hand-off given" while the merge still runs.
  for (let i = top - 1; i >= from; i--) if (/^⏺ (?:User )?answered Claude's questions/i.test(lines[i])) { from = i; break; }
  const said = [];
  let skip = false;
  for (const l of lines.slice(from, top)) {
    if (/^\S/.test(l)) skip = TOOL_CALL.test(l);
    else if (/^\s*⎿/.test(l)) skip = true;
    if (!skip) said.push(l.trim());
  }
  return HANDOFF.test(said.join(" "));
}
// A tool's call line in the transcript: "⏺ Bash(…)", "⏺ Web Search(…)", "⏺ claude.ai Claude Docs - create (MCP)(…)",
// "⏺ Read 2 files (ctrl+o to expand)". A ⎿ line alone does not end a reply (a Stop hook's ⎿ note sits under one).
const TOOL_CALL = /^⏺ (?:[\w-]+(?: [A-Z][\w-]*)?\(|.+? - \S+ \(MCP\)\(|.*\(ctrl\+o to expand\))/;

// A tab that is scrolled up shows older text above its box, so its ask and its hand-off are not on the screen (owner
// 12-30: a finished tab never got its 🤝). Claude Code then draws a hint at the end of the last line above the box:
// "Jump to bottom (click) ↓" ("… · fn+↓ to scroll" outside a window tab), or "1 new message …" when the reply came after
// the scroll (2.1.357). A reply that ends in such words only costs a read of the log.
const HINT = /(?:^|\s{2})(?:Jump to bottom|\d{1,4} new messages?)(?:\s*[(·↓].{0,30})?$/;
export function scrolledUp(screen) {
  const lines = String(screen ?? "").split(/\r?\n/);
  for (let i = lines.length - 1; i > 0; i--) {
    if (!boxRow(lines, i)) continue;
    let j = i - 2;
    while (j > 0 && !lines[j].trim()) j--;
    return j >= 0 && HINT.test(lines[j]);
  }
  return false;
}
// That screen as it reads at the bottom: the newest reply from the chat log (`rows`, the helper's feed) drawn as Claude
// Code draws it, over the box as it is, so every rule here reads it like any other screen. No reply in the log: `screen`.
export function logScreen(screen, rows) {
  const lines = String(screen ?? "").split(/\r?\n/);
  let top = -1;
  for (let i = lines.length - 1; i > 0; i--) if (boxRow(lines, i)) { top = i - 1; break; }
  let from = rows.length - 1;
  while (from >= 0 && rows[from].k !== "user") from--;
  const reply = rows.slice(from + 1);
  if (top < 0 || !reply.some((r) => r.k === "assistant")) return screen;
  const out = ["❯ …", ""];
  for (const r of reply) {
    if (r.k === "assistant") {
      const text = String(r.text ?? "").split(/\r?\n/).filter((l) => !/^\s*(?:```|~~~)/.test(l)).map((l) => l.replace(/\*\*|`/g, "").trimEnd());
      out.push(...text.map((l, i) => (i === 0 ? `⏺ ${l}` : l && `  ${l}`)), "");
    } else if (r.k === "question" && r.question?.state === "answered") out.push("⏺ Answered Claude's questions:", "  ⎿  …", "");
    else if (r.k === "tools" || r.k === "question" || r.k === "perm") out.push("⏺ Tool(…)", "  ⎿  …", "");
  }
  return [...out, ...lines.slice(top)].join("\n");
}

// The "question" kind (a reply ending with "?") may also catch a rhetorical ending ("Why does this matter?"),
// so each new one is logged for the owner to judge (11-11 s6): QUESTION_LOG keeps the last QUESTION_KEEP.
// `was` and `out` are the asks before and after a tick: the addresses with a question that is new or changed.
// s13 (F5, for the noise review ≥ 11-19): each line carries the ask's kind and a time with its zone; 500 lines.
export const QUESTION_KEEP = 500;
// Asks that are new since the last tick, as log lines' text: a question's own words, else "[round #242 r16]",
// "[merge #1818]", "[migration #1790]", "[reply “go”]" (11-12: logged so a missed one can be traced).
export function newQuestions(was, out) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  return Object.entries(out ?? {}).filter(([k, v]) => v && !same(was?.[k], v)).map(([k, v]) => ({ address: k, kind: v.kind, text: askText(v) }));
}
// "2026-11-12 16:55 +08:00": local time with its offset (`off`: minutes ahead of UTC).
export function logStamp(now, off) {
  const w = new Date(now + off * 60_000).toISOString().slice(0, 16).replace("T", " ");
  const a = Math.abs(off);
  return `${w} ${off < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}
// One log line: time, tab, kind, [tab name], the ask's words on one line.
export const logLine = (stamp, q, name) => `${stamp}  ${q.address}  ${q.kind ?? "?"}  [${name}]  ${String(q.text).replace(/\s+/g, " ")}`;
// GitHub checks (prState's `gh pr view` runs) per clock hour, for the Settings line beside the calls (F5: the shared
// 5,000/hour GitHub limit). { hour, n, prev: { hour, n } }.
const KEY_GH = "flockbook.gh.count";
const hourKey = (at) => new Date(at).toISOString().slice(0, 13);
export function countGh() {
  const now = Date.now(), h = hourKey(now), c = shared(KEY_GH);
  if (c?.hour === h) return setShared(KEY_GH, { ...c, n: c.n + 1 });
  setShared(KEY_GH, { hour: h, n: 1, prev: c ? { hour: c.hour, n: c.n } : null });
}
// { now, last }: this hour's checks and the hour before's.
export function ghCounts() {
  const now = Date.now(), h = hourKey(now), lastH = hourKey(now - 3600_000), c = shared(KEY_GH);
  if (c?.hour === h) return { now: c.n, last: c.prev?.hour === lastH ? c.prev.n : 0 };
  return { now: 0, last: c?.hour === lastH ? c.n : 0 };
}
export function askText(v) {
  if (v.kind === "question") return v.text;
  if (v.kind === "round") return `[round #${v.pr} r${v.round}]`;
  if (v.kind === "merge" || v.kind === "migration") return `[${v.kind} #${v.pr}]`;
  if (v.kind === "reply") return `[reply ${(v.words ?? []).map((w) => `“${w}”`).join(" ")}] ${v.text ?? ""}`.trim();
  return `[${v.kind}]`;
}
// The log's text after adding `lines` to `old`: newest last, at most QUESTION_KEEP lines.
export function keepLog(old, lines) {
  return [...String(old ?? "").split("\n").filter(Boolean), ...lines].slice(-QUESTION_KEEP).join("\n") + "\n";
}
const questionLog = () => `${appHome()}/flockbook/asks-questions.log`;
async function logQuestions(fresh, list) {
  const stamp = logStamp(Date.now(), -new Date().getTimezoneOffset());
  const name = (address) => { const a = list.find((x) => x.address === address); return a?.title ? String(a.title).slice(0, 50) : address; };
  const lines = fresh.map((q) => logLine(stamp, q, name(q.address)));
  let was = null;
  try { was = await readTextFile(questionLog()); } catch { was = null; }
  try { await writeTextFile(questionLog(), keepLog(was, lines), was); } catch { /* the next new one writes again */ }
}

export const askOf = (address) => (address ? snapShared(KEY_ASKS)?.[address] ?? null : null);

// An answered ask leaves Needs you at once (owner 11-12: after "merge" it took ~10 s, the next tick): a send that went
// out (the Needs you buttons, the chat's reply box) calls answered(address), which drops the ask from KEY_ASKS and
// remembers it for ANSWERED_MS, so a tick that reads the screen before the agent drew the owner's words does not put
// it back. The same ask after that (the send never arrived) comes back.
export const KEY_ANSWERED = "flockbook.asks.answered";   // { [address]: { ask: <JSON of the ask>, at } }
export const ANSWERED_MS = 45_000;
// <answered>
// `out` (the asks a tick read) without those answered less than ANSWERED_MS ago, and the answered list with the old
// ones gone: { out, answered }.
export function dropAnswered(out, answered, now) {
  const keep = {}, list = {};
  for (const [k, v] of Object.entries(answered ?? {})) if (v && now - v.at < ANSWERED_MS) list[k] = v;
  for (const [k, v] of Object.entries(out ?? {})) if (!(list[k] && list[k].ask === JSON.stringify(v))) keep[k] = v;
  return { out: keep, answered: list };
}
// </answered>
export function answered(address) {
  const asks = shared(KEY_ASKS) ?? {}, ask = asks[address];
  if (!address || !ask) return false;
  const rest = { ...asks }; delete rest[address];
  setShared(KEY_ASKS, rest);
  setShared(KEY_ANSWERED, { ...dropAnswered({}, shared(KEY_ANSWERED), Date.now()).answered, [address]: { ask: JSON.stringify(ask), at: Date.now() } });
  return true;
}

// <elicitation>
// An MCP server asking through Claude Code (an "elicitation", 11-12: Supabase's "destructive operations … Run it on
// project …?"): the helper reads no card for it, so Needs you said only "It waits for you in its terminal". Claude
// Code draws a box titled 'MCP server “<name>” requests your input' (the name may be cut to "…"), the server's
// message under it, maybe form fields, then the Accept / Decline buttons. { server, text } or null. `screen`: hc read.
const ELICIT = /MCP server\s+[“"]([^”"]*)[”"]?\s*requests your input/;
const BOX = /^[\s│|╭╮╰╯─┃]+|[\s│|╭╮╰╯─┃]+$/g;
// A line made of nothing but the buttons ("❯ Accept    Decline", "  Decline", "[ Accept ]"): a "❯ Accept the risk?"
// in the server's message is not one.
const BUTTONS = /^(?:(?:[❯>]\s*)?(?:\d+[.)]\s*)?\[?\s*(?:Accept|Decline|Cancel)\s*\]?\s*)+$/;
// s28 (Codex R1): the controls are the LAST run of button-only lines under the title (nearest the footer), never an
// earlier message line that happens to look like one; the run must hold exactly one Accept and one Decline (a
// button-like message line glued on above them makes two: can't tell). R2: the whole screen under the title is
// searched (a long request may run past any fixed window), and only the dialog's footer (key hints, blank or box
// lines) may follow the controls; anything else there and the controls can't be trusted. { lines, top, start, end }
// or null.
const FOOTER = /^$|\besc\b|navigate|\benter\b|\btab\b|to (?:select|confirm|cancel|submit)/i;
// s28 (Fable): the dialog's title must be on the screen once, alone on its line (box lines aside): a request whose
// message holds a title-like line could otherwise hide everything above it.
const TITLE = /^MCP server\s+[“"][^”"]*[”"]?\s*requests your input$/;
const cleanLine = (x) => String(x ?? "").replace(BOX, "").trim();
function elicitBox(screen) {
  const lines = String(screen ?? "").split(/\r?\n/);
  const titles = [];
  lines.forEach((x, i) => { if (ELICIT.test(x)) titles.push(i); });
  if (titles.length !== 1 || !TITLE.test(cleanLine(lines[titles[0]]))) return null;
  const top = titles[0];
  const clean = (i) => cleanLine(lines[i]);
  let end = -1;
  for (let i = lines.length - 1; i > top; i--) if (BUTTONS.test(clean(i))) { end = i; break; }
  if (end < 0) return null;
  let start = end;
  while (start - 1 > top && BUTTONS.test(clean(start - 1))) start--;
  const row = lines.slice(start, end + 1).map((_, k) => clean(start + k)).join(" ");
  const count = (w) => (row.match(new RegExp(`\\b${w}\\b`, "g")) ?? []).length;
  if (count("Accept") !== 1 || count("Decline") !== 1) return null;
  // Under the controls only the dialog's footer: a prompt box drawn after it means the session moved on, other text
  // that the controls found are not the dialog's.
  for (let i = end + 1; i < lines.length; i++) if (!FOOTER.test(clean(i))) return null;
  return { lines, top, start, end, clean };
}
// s28 (Fable): the lenient reader the card and the sidebar's 🔌 fall back on when elicitBox can't vouch for the
// controls: the last title line, then the last line offering Accept (Decline on it or just below), no prompt box after.
// Such a request is shown, never answered from the card. { lines, top, btn } or null.
function elicitLoose(screen) {
  const lines = String(screen ?? "").split(/\r?\n/);
  let top = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (ELICIT.test(lines[i])) { top = i; break; }
  if (top < 0) return null;
  let btn = -1;
  for (let i = lines.length - 1; i > top; i--) {
    if (/(?:^|[\s❯>│[])Accept\b/.test(lines[i]) && lines.slice(i, i + 3).some((x) => /\bDecline\b/.test(x))) { btn = i; break; }
  }
  if (btn < 0) return null;
  if (lines.some((_, i) => i > btn && boxRow(lines, i))) return null;
  return { lines, top, btn };
}
// { server, text, full, answerable } or null: `full` is the whole request as the screen shows it (what an Accept /
// Decline press compares, s28 Codex R1: two requests may share their first 1200 characters), `text` its first 1200
// for small places, `answerable` whether the card may offer Accept / Decline (elicitBox vouched for the controls).
export function elicitation(screen) {
  const b = elicitBox(screen);
  const l = b ? null : elicitLoose(screen);
  if (!b && !l) return null;
  const { lines, top } = b ?? l, stop = b ? b.start : l.btn;
  const server = ELICIT.exec(lines[top])[1].trim() || "an MCP server";
  const full = lines.slice(top + 1, stop).map((x) => x.replace(BOX, "").trim()).filter(Boolean).join(" ").replace(/\s+/g, " ");
  return { server, text: full.slice(0, 1200), full, answerable: Boolean(b) };
}
// s27: which button of that box the terminal has selected, "accept" | "decline", or null when it can't be told: only
// the ❯ marker on the control rows elicitBox found counts, and only when there is exactly one (s28 Codex R1). The
// card's Accept / Decline press Enter only on the button they name.
export function elicitFocus(screen) {
  const b = elicitBox(screen);
  if (!b) return null;
  const row = b.lines.slice(b.start, b.end + 1).map((_, k) => b.clean(b.start + k)).join("  ");
  const marks = [...row.matchAll(/[❯>]\s*(?:\d+[.)]\s*)?\[?\s*(Accept|Decline|Cancel)\b/g)];
  if (marks.length !== 1 || (row.match(/[❯>]/g) ?? []).length !== 1) return null;
  return marks[0][1] === "Accept" ? "accept" : marks[0][1] === "Decline" ? "decline" : null;
}
// Whether the dialog's title stands alone on a line of `screen` (box lines aside): a real request, not a chat line
// quoting the title (s29: what the one-time capture below waits for, even when neither reader can read the rest).
export function elicitTitled(screen) {
  return String(screen ?? "").split(/\r?\n/).some((x) => TITLE.test(cleanLine(x)));
}
// </elicitation>
// s29 (owner 11-14 "Yes, save the first one"): no real MCP input request had been seen, so elicitBox follows a modelled
// layout. The first one any tab shows is saved, once, as its screen text with what the readers made of it, so the
// model can be checked. Only read, never answered; a file already there (another view's, an earlier run's) is kept.
export const elicitCapturePath = () => `${appHome()}/flockbook/elicit-capture.txt`;
let elicitCaptured = false;
export async function captureElicit(address, screen) {
  if (elicitCaptured || !elicitTitled(screen)) return false;
  elicitCaptured = true;
  try {
    if ((await readTextFile(elicitCapturePath())) !== null) return false;
    const el = elicitation(screen);
    const read = el ? `server “${el.server}”, ${el.answerable ? "answerable (elicitBox)" : "shown only (loose reader)"}, selection ${elicitFocus(screen) ?? "unknown"}` : "NOT read (neither reader matched)";
    const head = [`# Flockbook: the first MCP input request seen (${new Date().toISOString()})`, `# Tab ${address}; read as: ${read}`, "# The screen as hc read returned it:", ""].join("\n");
    await writeTextFile(elicitCapturePath(), `${head}${String(screen)}\n`, null);
    return true;
  } catch { return false; }
}
// Blocked agents whose screen shows an MCP server's input request (owner 11-12: one click from the sidebar to its
// terminal): read by the tick (blocked agents only) and by a chat or Needs you card read, which sees it sooner.
export const KEY_ELICIT = "flockbook.elicit";   // { [address]: { server, text } }
export const elicitOf = (address) => (address ? shared(KEY_ELICIT)?.[address] ?? null : null);
// Sets (or, with null, clears) one agent's entry.
export function noteElicit(address, el) {
  const all = shared(KEY_ELICIT) ?? {};
  if (!address || JSON.stringify(all[address] ?? null) === JSON.stringify(el ? { server: el.server, text: el.text } : null)) return;
  const next = { ...all };
  if (el) next[address] = { server: el.server, text: el.text }; else delete next[address];
  setShared(KEY_ELICIT, next);
}

// Work a Claude Code session still runs after its turn ended (owner 11-11, 18:18: "quick check still running but
// already tagged as done"): its footer under the input box counts background shells ("· 1 shell ·") and lists running
// sub-agents ("○ implementer  Running verify.mjs quick check"; newer Claude Code draws "◯", as the helpers list
// below reads it — owner 11-13: a tab whose build agent ran sat in Done). { shells, agents } or null. "← N agents" is not
// counted: it lists finished agents too.
export function backgroundWork(screen) {
  const lines = String(screen ?? "").split(/\r?\n/);
  let box = -1;
  for (let i = lines.length - 1; i > 0; i--) {
    if (boxRow(lines, i)) { box = i; break; }
  }
  if (box < 0) return null;
  let end = box + 1;
  while (end < lines.length && !RULE.test(lines[end])) end++;
  const foot = lines.slice(end + 1);
  let shells = 0, agents = 0;
  for (const l of foot) {
    // Newer Claude Code says "· 2 background tasks ·" for its background commands (#34, owner 12-07: a tab waiting
    // on its review round's command read "Finished"); running agents are not in that count (their ◯ rows are).
    const m = /(?:^|·)\s*(\d{1,3})\s+(?:(?:background\s+)?shells?|background\s+tasks?)\b/.exec(l);
    if (m) shells = Math.max(shells, Number(m[1]));
    if (/^\s*[○◯]\s+\S+\s{2,}\S/.test(l)) agents++;
  }
  if (!shells && !agents) return null;
  // A shell behind a reply that says it waits on CI is the CI watch (owner 11-12 16:49: "this terminal is waiting
  // for CI but was already put as Done"): `ci`, so the Overview keeps it under "Waiting on CI".
  if (!shells) return { shells, agents };
  const reply = lastReply(lines, box - 1);
  // A PR in the merge queue NOW is merging, even when the reply counts the queue's own checks (MERGE_NOW, below).
  if (MERGE_NOW.test(reply)) return { shells, agents, merge: true };
  if (CI_WAIT.test(reply)) return { shells, agents, ci: true };
  // A shell behind a reply that says the PR is going through the merge queue / gate (owner 11-12 22:15: "why is this
  // done" — "its still merging"): `merge`, so the Overview keeps it under "Merging", working, until the merge lands.
  if (MERGE_WAIT.test(reply)) return { shells, agents, merge: true };
  // A shell behind a reply that waits on a Codex review / recheck (owner 11-12 s14: "this is waiting on codex
  // recheck not me"): `review`, so the Overview keeps it under "In review", working.
  return REVIEW_WAIT.test(reply) ? { shells, agents, review: true } : { shells, agents };
}
const REVIEW_WAIT = /\bwait(?:ing)?\s+(?:for|on)\s+(?:the\s+)?(?:(?:round\s+\d+|R\d+|next)\s+)?(?:Codex|Fable)\b|\b(?:Codex|Fable)\s+(?:review|recheck|round|rerun)\b[^.\n]{0,60}?\b(?:still running|is running|running in the background|in progress)\b/i;
// A PR that is in the merge queue now (owner 12-03 11:18, "why isnt this showing that its in the merge queue": "#2912
// is back in the merge queue at position 2, with 16 checks passed, 6 still running" read as "waiting on CI"): tested
// before CI_WAIT. A PR that joins or goes through the queue only after CI ("then it joins the merge queue") is not in
// it, so CI stays CI; nor is "dropped from the merge queue; its checks are still running". Sent there already ("I've sent
// #2925 to GitHub's merge queue", live 12-03 11:36) is in it; to be added later ("it'll be added … once CI passes") is not.
const MERGE_NOW = new RegExp(String.raw`(?<!\b(?:once|when|if|after|until|before)\s+(?:#\d+|it|they|the\s+PRs?)\s*)\b(?:is|are|'s|now|back|still)\s+(?:(?:now|back|still|currently|already|also)\s+)?(?:in|inside)\s+(?:GitHub's\s+|the\s+)?merge\s+queue\b|\b(?:(?:is|are|'s)\s+(?:now\s+)?going\s+through|joined|entered)\s+(?:GitHub's\s+|the\s+)?merge\s+queue\b|(?<!\b(?:be|get|gets|will|'ll|once|after|when|until|before|is|are)\s+)\b(?:sent|added|put|pushed|moved)\b[^.;\n]{0,30}?\b(?:to|into|in|on)\s+(?:GitHub's\s+|the\s+)?merge\s+queue\b|(?<!\b(?:of|from|left|enters?|entering|joins?|joining|into|through|before|once|if|until|when|after)\s+(?:GitHub's\s+|the\s+)?)(?<!\b(?:once|when|if|after|until|before)\s+(?:#\d+|it|they|the\s+PRs?)\s*(?:'s|is|are)\s+(?:in|inside)\s+(?:GitHub's\s+|the\s+)?)\bmerge\s+queue\b[^.;\n]{0,60}?\b(?:running|pending|in progress)\b`, "i");
// "#2913 hasn't merged yet" (live 12-03 11:36, a tab whose PR sat in the queue) waits on the merge too.
const MERGE_WAIT = /\b(?:in(?:to)?|through|joins?|joined|entered)\s+(?:GitHub's\s+|the\s+)?(?:merge\s+)?queue\b|\bonce\s+(?:#\d+|it|they|both|the PRs?)\s+(?:merges?|lands?|is merged|are merged)\b|\bha(?:s|ve)(?:n't|\s+not)\s+merged\s+yet\b|\bmerge queue\b[^.\n]{0,60}?\b(?:now|running|still|in progress|pending)\b|\bwait(?:ing)?\s+(?:for|on)\s+(?:the\s+)?(?:merge|merges)\b|\b(?:both\s+)?merges?\s+once\b|\bmerge (?:job|gate|watch|run)\b[^.\n]{0,60}?\b(?:still running|is running|running|in progress|pending)\b|\bstill merging\b|\bis merging\b/i;
// A GitHub build (Actions, a workflow run, "the build") counts as CI too (owner 11-14 02:54: a tab waiting on "the
// helper build … on GitHub" sat under Done).
const CI_THING = String.raw`(?:CI|GitHub(?:\s+Actions)?|Actions|(?:[\w.-]+\s+)?workflow(?:\s+run)?|(?:[\w.-]+\s+)?build)`;
// So do the PR's browser / E2E tests and its checks (owner 11-14 20:00: "The browser tests are now running on the new
// version (run 4359…)" sat in Done).
const CI_TESTS = String.raw`(?:(?:browser|e2e|end-to-end|playwright|integration)\s+tests?|E2E(?:\s+(?:run|suite))?|(?:PR\s+|required\s+)?checks)`;
const CI_RUNNING = String.raw`(?:still running|(?:is|are)\s+(?:now\s+)?running|in progress|pending|to finish)`;
const CI_WAIT = new RegExp(String.raw`\bwait(?:ing)?\s+(?:for|on)\s+(?:the\s+)?(?:${CI_THING}|${CI_TESTS})\b|\b(?:${CI_THING}|${CI_TESTS})\b[^.\n]{0,80}?\b${CI_RUNNING}\b|\bwhile CI runs\b`, "i");
// The last reply of the turn above the input box (`top`: the box's top rule): its last "⏺ " text that is not a tool
// call ("⏺ Bash(…)") or a background notice, with its wrapped lines AND its later paragraphs (indented text after
// blank lines; s13 Codex R1 P2), up to the next unindented line or a tool's ⎿ output. "" when there is none.
function lastReply(lines, top) {
  let from = 0;
  for (let i = top - 1; i >= 0; i--) if (/^[❯>]/.test(lines[i])) { from = i + 1; break; }
  for (let i = top - 1; i >= from; i--) {
    if (!/^⏺ /.test(lines[i]) || /^⏺ (?:[\w-]+\(|Background command\b)/.test(lines[i])) continue;
    const out = [lines[i].slice(2)];
    for (let j = i + 1; j < top && (!lines[j].trim() || (/^ {2}\S/.test(lines[j]) && !/^\s*⎿/.test(lines[j]))); j++) if (lines[j].trim()) out.push(lines[j]);
    return out.map((l) => l.trim()).join(" ");
  }
  return "";
}
// Whether the session's turn ended while it waits on CI (a shell runs and its last reply says so).
export const ciWaiting = (screen) => Boolean(backgroundWork(screen)?.ci);
// Whether Claude Code's turn is over: the line above the input box is a finished one ("✻ Worked for 20m 36s · done
// 10:43 AM · 8 shells still running"), not the spinner ("✶ Onioning… (2m 24s …)"). Notes and a boxed panel may sit
// between them (owner 12-03, the licence tab: "Context past 200K: …" and a "Bug report drafted" box): the first status
// line (column 0) above the box decides; none before the reply's last ⏺ line (or within 30 lines) = not ended.
export function turnEnded(screen) {
  const lines = String(screen ?? "").split(/\r?\n/);
  let box = -1;
  for (let i = lines.length - 1; i > 0; i--) {
    if (boxRow(lines, i)) { box = i; break; }
  }
  for (let i = box - 2; i >= 0 && i >= box - 30; i--) {
    const l = lines[i];
    // A prompt sent after the turn ended ("❯ go on"): the next turn starts before its spinner is drawn (PR #23 re-review).
    if (/^⏺/.test(l) || /^[❯>] \S/.test(l)) return false;
    if (/^[✻✳✶✢✽·*]\s+\S/.test(l)) return /^[✻*]\s+\S+\s+for\s+\d+[hms]\b/.test(l) && !l.includes("…");
  }
  return false;
}
// The wait ("merge" / "ci" / "review") of a turn that ENDED although Herdr says "working": Herdr counts a turn whose
// shell still runs ("✻ Worked for 20m 36s · done 10:43 AM · 1 shell still running", the line right above the input
// box) as working, so its reply goes unread and the Now line is only the reply's first line (owner 12-03, PR #2912 in
// the merge queue read "83m so far" under "Where things stand"). Read it as backgroundWork reads a finished turn. null
// while the spinner runs ("✶ Onioning… (2m 24s …)") or the line is not there.
export function endedWait(screen) {
  if (!turnEnded(screen)) return null;
  const b = backgroundWork(screen);
  return b?.merge ? "merge" : b?.ci ? "ci" : b?.review ? "review" : null;
}
// The session's folder from Claude Code's status line under the box ("you:\~/code/webshop | WORK …"), with
// "~" as `home`; null when there is none. The terminal's own folder is often home, which names no repo.
export function footerFolder(screen, homeDir) {
  const lines = String(screen ?? "").split(/\r?\n/);
  let box = -1;
  for (let i = lines.length - 1; i > 0; i--) {
    if (boxRow(lines, i)) { box = i; break; }
  }
  if (box < 0) return null;
  let end = box + 1;
  while (end < lines.length && !RULE.test(lines[end])) end++;
  const m = /^\s*[\w.-]+:\\?(~[^\s|]*|\/[^\s|]*)/.exec(lines[end + 1] ?? "");
  if (!m) return null;
  return m[1].startsWith("~") ? (homeDir ? homeDir + m[1].slice(1) : null) : m[1];
}
export const handoffOf = (address) => Boolean(address && snapShared(KEY_HANDOFF)?.[address]);
export const endedOf = (address) => Boolean(address && snapShared(KEY_ENDED)?.[address]);
export const bgOf = (address) => (address ? snapShared(KEY_BG)?.[address] ?? null : null);
// "1 shell running · 2 agents running"
export const bgWords = (b) => [b?.shells ? `${b.shells} ${b.shells === 1 ? "shell" : "shells"} running` : null, b?.agents ? `${b.agents} ${b.agents === 1 ? "agent" : "agents"} running` : null].filter(Boolean).join(" · ");

// The last PR a screen names as merged ("#1821 is merged"), with the last "repo owner/name" on it: { pr, repo }
// or null. Only a hint: GitHub says whether it is.
export function mergedHint(screen) {
  const s = String(screen ?? "");
  const m = [...s.matchAll(MERGED)].pop();
  if (!m) return null;
  const repo = [...s.matchAll(REPO)].pop()?.[1] ?? null;
  return { pr: Number(m[1] ?? m[2]), repo };
}
// The PR a 🔀 tab is about, from what was kept (`old`), the reply's pending ask and the screen. A merge ask names
// it and pins it (`fromAsk`); after that only another merge ask moves it. A "#N merged" line elsewhere on screen
// (an earlier PR in a hand-off or a re-entry prompt) moves only an unpinned PR (owner 12-14: after the "merge"
// click on #166, a "#158 merged" line in the hand-off made the tab read "merged #158 · Finished" while #166 was
// still in the merge queue; the kept PR had also outlived a /clear in the same terminal).
export function nextTabPr(old, ask, screen) {
  if (ask?.kind === "merge") {
    const repo = [...String(screen ?? "").matchAll(REPO)].pop()?.[1] ?? null;
    return old?.pr === ask.pr ? { ...old, fromAsk: true, repo: repo ?? old.repo ?? null } : { pr: ask.pr, repo, fromAsk: true };
  }
  const hint = mergedHint(screen);
  if (!hint || (old && old.pr === hint.pr) || old?.fromAsk) return old ?? null;
  return { pr: hint.pr, repo: hint.repo ?? old?.repo ?? null };
}
// <now>
// What a tab works on, in plain words, for the Overview (owner 11-12: "show me in layman terms what each tab is
// working on"; picked: a "Now:" line on each card + a hover with the last steps). From the screen the tick reads
// anyway: Claude's spinner when it names a step ("Running the tests…", a to-do's words; a lone "Perusing…" says
// nothing), else its last ⏺ line, a tool call said in words ("editing chat.js", "running tests") or the first
// sentence of its own words. { now, steps, helpers } or null: steps = the last 4, oldest first; helpers = running
// sub-agents from the footer ("implementer: Running red notices tests").
const TOOL = /^([A-Za-z][\w.:-]*)\((.*?)\)?\s*(?:·.*)?$/;
const MCP_TOOL = /^(\S+)\s+-\s+(\S+)\s+\(MCP\)/;
const TIMER = /\s+·\s+(?:\d+[hms](?:\s+\d+[ms])?|summary|running in background)\s*$/i;
const base = (p) => String(p).replace(/^["'`]|["'`]$/g, "").split(/[\\/]/).filter(Boolean).pop() ?? p;
const COMMANDS = [
  [/\b(?:vitest|jest|playwright|pytest|npm (?:run )?test|test(?:s)?\.(?:mjs|ts|js)|node \S*test-\S+)/i, "running tests"],
  [/\b(?:typecheck|tsc\b)/i, "checking the code for type errors"],
  [/\b(?:eslint|lint)\b/i, "checking code style"],
  [/\bverify(?:\.mjs)?\b/i, "running the checks"],
  [/\bcodex\b/i, "waiting for the Codex review"],
  [/\bgh (?:run watch|pr checks)\b/i, "waiting for CI on GitHub"],
  [/\bgit push\b/i, "pushing its work to GitHub"],
  [/\bgit commit\b/i, "saving its work (a commit)"],
  [/\bgh pr (?:create|edit)\b/i, "writing the pull request"],
  [/\bgh pr merge\b|\bmerge --pr\b/i, "merging the pull request"],
  [/\bgh\b/i, "checking GitHub"],
  [/\bsupabase\b|\bpsql\b/i, "working with the database"],
  [/\b(?:npm|pnpm|yarn) (?:install|ci)\b/i, "installing packages"],
  // s10 (owner: "go do all"): fewer plain "running a command".
  [/\b(?:next|npm run|pnpm) build\b/i, "building the app"],
  [/\b(?:next dev|npm run dev|pnpm dev)\b/i, "starting the app to look at it"],
  [/\bpipeline\.mjs\b/i, "running a pipeline step"],
  [/\bcurl\b/i, "checking a web address"],
  [/\b(?:hc|herdr-app)\s/i, "checking a terminal"],
  [/\bosascript\b/i, "using a Mac app"],
  [/\b(?:lsof|ps|pgrep|kill)\s/i, "checking running programs"],
  [/^\s*(?:sleep|wait)\b/i, "waiting"],
  [/^\s*(?:cat|sed|head|tail|grep|rg|wc|less|jq)\b/i, "reading files"],
  [/^\s*(?:ls|find|tree|du)\b/i, "looking through folders"],
  [/^\s*(?:rm|mv|cp|mkdir|ln|touch)\s/i, "moving files around"],
  [/\b(?:python3?|node|sh|bash)\s/i, "running a script"],
  [/\bgit\b/i, "working with git"],
];
const isTool = (l) => { const m = TOOL.exec(l); return Boolean(m && !/\s/.test(m[1])); };
export function plainStep(line) {
  const l = String(line ?? "").replace(/^⏺\s*/, "").replace(TIMER, "").trim();
  if (!l) return null;
  let m = MCP_TOOL.exec(l);
  if (m) return `using ${m[1]} (${m[2].replace(/_/g, " ")})`;
  m = TOOL.exec(l);
  if (m && !/\s/.test(m[1])) {
    const [, name, args] = m, arg = args.trim();
    if (name === "Bash") return COMMANDS.find(([re]) => re.test(arg))?.[1] ?? "running a command";
    if (name === "Read") return `reading ${base(arg)}`;
    if (/^(?:Edit|Update|MultiEdit|NotebookEdit)$/.test(name)) return `editing ${base(arg)}`;
    if (name === "Write") return `writing ${base(arg)}`;
    if (/^(?:Grep|Glob|Search|LS)$/.test(name)) return "searching the code";
    if (/^(?:WebSearch|WebFetch|Fetch)$/.test(name)) return "looking something up online";
    if (name === "Skill") return `using the ${arg.replace(/["']/g, "") || "a"} skill`;
    if (/^(?:TodoWrite|TaskCreate|TaskUpdate)$/.test(name)) return "updating its to-do list";
    if (name === "AskUserQuestion") return "asking you a question";
    // An agent: Agent(desc), Task(desc), or its type as the name: implementer(Fix PR 1838 R6 items).
    if (/^(?:Agent|Task|Explore|Plan)$/.test(name) || /^[a-z]/.test(name)) return `a helper is on it: ${arg || name}`;
    return `using ${name}`;
  }
  // Its own words: the first sentence. A short heading ("What happened") says nothing; a long one is cut at a word.
  if (!/[.!?:]/.test(l) && l.split(/\s+/).length <= 3) return null;
  const s = (/^(.{8,}?[.!?:])(?:\s|$)/.exec(l)?.[1] ?? l).replace(/:$/, "");
  return s.length <= 140 ? s : s.slice(0, 140).replace(/\s+\S*$/, "") + "…";
}
export function nowDoing(screen) {
  const lines = String(screen ?? "").split(/\r?\n/);
  let box = -1;
  for (let i = lines.length - 1; i > 0; i--) if (boxRow(lines, i)) { box = i - 1; break; }
  const end = box < 0 ? lines.length : box;
  // Helpers: the footer's running sub-agents ("◯ implementer  Running …   1m 33s · ↓ 61.5k tokens").
  const helpers = [];
  for (const l of box < 0 ? [] : lines.slice(box + 1)) {
    const m = /^\s*[○◯]\s+(\S+)\s{2,}(.+?)(?:\s{2,}.*)?$/.exec(l);
    if (m) helpers.push(`${m[1]}: ${m[2].trim()}`.slice(0, 120));
  }
  let spin = null;
  const steps = [];
  for (let i = 0; i < end; i++) {
    const l = lines[i];
    // A step: a reply's or tool's ⏺ line (its own words with their wrapped lines); not a sub-agent's notice.
    if (/^⏺\s/.test(l) && !AGENT_NOTICE.test(l)) {
      let text = l;
      if (!isTool(l.replace(/^⏺\s*/, ""))) {
        for (let j = i + 1; j < end && /^\s{2}\S/.test(lines[j]) && !/^\s*[⎿-]/.test(lines[j]) && !/[.!?:]\s*$/.test(text); j++) text += " " + lines[j].trim();
      }
      const p = plainStep(text);
      if (p) steps.push(p);
      spin = null;
    }
    // Claude's spinner, while working: "✻ Running the tests… (2m · ↓ 1k tokens)". A finished one ("✻ Baked for 27m") is not a step.
    const sm = /^\s*[✻✳✶✢✽·*]\s+([^…(]+?)…/.exec(l);
    if (sm && sm[1].trim().split(/\s+/).length >= 2) spin = sm[1].trim();
  }
  const now = spin ?? steps[steps.length - 1] ?? null;
  if (!now && !helpers.length) return null;
  return { now: now ?? `a helper is on it: ${helpers[0]}`, steps: steps.slice(-4), helpers };
}
// </now>
export const KEY_NOW = "flockbook.now";   // { [address]: { now, steps, helpers } }
// What a WORKING tab's Now line says it waits on: "review" (a Codex / Fable job, e.g. the pipeline's own "Waiting for
// the round 10 Codex job", which puts no 🔍 in the title), "ci", or null (s29, owner 11-14 "Live work wins").
export function nowWait(address) {
  const e = address ? snapShared(KEY_NOW)?.[address] : null;
  // A turn that ended with a shell still running: its reply's wait (endedWait), not its Now line's.
  if (e?.wait) return e.wait;
  const t = e?.now;
  if (!t) return null;
  // backgroundWork's order, less MERGE_WAIT (PR #23 review): a live step's "in the queue", "is merging" or "merges once"
  // is code work as often as a merge watch; an ended turn's reply reads it (endedWait, above).
  return MERGE_NOW.test(t) ? "merge" : CI_WAIT.test(t) ? "ci" : REVIEW_WAIT.test(t) ? "review" : null;
}
// A tab on another machine this computer has no Now line for: the one that machine's Flockbook wrote (#11), unless
// About lines are off here (ai.js aboutTick then stops reading them).
export const nowOf = (address) => (address ? snapShared(KEY_NOW)?.[address] ?? (setting("about_line") === "off" ? null : awayOf(address)?.now) ?? null : null);

// The PR a tab's 🔀 is about, and what GitHub said of it: { pr, repo, state? } or null.
export const prOf = (address) => (address ? shared(KEY_PRS)?.[address] ?? null : null);
const CHECK_MS = 120_000;
const hasMergeMark = (a) => (a?.title ?? "").includes("🔀");

// One tick at a time across every copy: a tick still running keeps the next copies out, so ticks don't pile up (11-12: a pending extra round never reached Needs you).
// A lock taken before this copy of the module loaded was left by a tick the reload cut off: it is free at once
// (#6, 11-28: a reload left it set and Needs you kept a fixed tab for 5 minutes). A lock is { at, token }; a bare
// number is the old shape.
// The tick renews its lock (`at`) as it reads the tabs, and one that gave no sign of life for QUIET_MS has lost it. Herdr
// ends code that runs in one go for about half a second (measured 12-31: 400 ms passes, 800 ms does not), and then neither
// `catch` nor `finally` runs; a closing screen ends its tick the same way. That kept every later tick out for 5 minutes
// without a trace (12-31: Finished marks and Needs you stood still). One tab is at most two calls of 30 s (Herdr's own
// limit for a program), each a sign of life. With every tab read only the storing is left: DONE_MS.
// The lock also says what is being read, for the log.
// The bars and the GitHub lookups below do not renew theirs: BUSY_MS.
const KEY_BUSY = "flockbook.asks.busy";
const BUSY_MS = 5 * 60_000, QUIET_MS = 60_000, DONE_MS = 10_000;
const LOADED_AT = Date.now();
export function asksLockFree(busy, now, loadedAt = LOADED_AT, ttl = BUSY_MS) {
  if (!busy) return true;
  const at = typeof busy === "number" ? busy : Number(busy.at);
  return !Number.isFinite(at) || at < loadedAt || now - at >= ttl;
}
// The running tick's hold on the lock. `mine`: no other tick took it over. `sign(change)`: a sign of life; `change`
// notes what it is reading. False (and nothing written) once the lock is another's.
function hold(token) {
  const mine = () => quietGet(KEY_BUSY)?.token === token;
  return { mine, sign(change) {
    const l = quietGet(KEY_BUSY);
    if (l?.token !== token) return false;
    change?.(l);
    quietSet(KEY_BUSY, { ...l, at: Date.now() });
    return true;
  } };
}
// The log's line for a tick that lost its lock: how long it ran, how long it was quiet, and each tab it was reading, in ms.
const stuckLine = (l, now) => ({ what: "stuck", ms: now - (l.start ?? l.at), quiet_ms: now - l.at, read: l.read ?? null, tabs: l.tabs ?? null,
  reading: Object.fromEntries(Object.entries(l.reading ?? {}).map(([tab, at]) => [tab, now - at])) });
export async function asksTick() {
  const now = Date.now(), at = quietGet(KEY_AT);
  if (at && now - at < TICK_MS - 2000) return;
  const last = quietGet(KEY_BUSY);
  if (!asksLockFree(last, now, LOADED_AT, last?.tabs && last.read >= last.tabs ? DONE_MS : QUIET_MS)) return;
  const token = `${now}-${Math.random().toString(36).slice(2, 10)}`;
  quietSet(KEY_AT, now);
  quietSet(KEY_BUSY, { at: now, start: now, token, reading: {}, read: 0, tabs: 0 });
  const noted = last?.token && last.at >= LOADED_AT ? logSlow(stuckLine(last, now)) : null;   // not waited for: the marks come first
  // Only this tick's own lock is cleared (a copy loaded later may hold a newer one).
  const lock = hold(token);
  let bars = null;
  try { bars = await tickOnce(lock); } finally { if (lock.mine()) quietSet(KEY_BUSY, null); }
  await noted;
  if (!bars) return logSlow({ what: "late", ms: Date.now() - now });   // taken over meanwhile: it was slow, not cut off
  await Promise.all([stepBars(bars), checkPrs()]);
}
// The progress bars, after the tick and outside its lock, as the GitHub lookups below (12-31: a tick took 39 s on a busy
// Mac, 24 of them after the tabs were read, and every Finished mark and ask waited for them). Its own lock keeps them to
// one round at a time: a tick that finds one running leaves its bars to the next.
const KEY_BARS_BUSY = "flockbook.asks.bars.busy";
async function stepBars({ busy, keep }) {
  const start = Date.now();
  if (!asksLockFree(quietGet(KEY_BARS_BUSY), start)) return;
  const token = `${start}-${Math.random().toString(36).slice(2, 10)}`;
  quietSet(KEY_BARS_BUSY, { at: start, token });
  let shellMs = 0;   // its one shell command (the folders' stat); the rest is reading records
  const timed = async (...args) => { const t = Date.now(); try { return await exec(...args); } finally { shellMs += Date.now() - t; } };
  try {
    await progressStep(busy, keep, { exec: timed, readTextFile, shared, setShared, now: start });
  } catch { /* the bars are optional */ } finally {
    if (quietGet(KEY_BARS_BUSY)?.token === token) quietSet(KEY_BARS_BUSY, null);
    const ms = Date.now() - start;
    if (ms >= SLOW_MS) await logSlow({ what: "bars", ms, shell_ms: shellMs, tabs: busy.length });
  }
}
// GitHub's word on the 🔀 tabs' PRs, after the tick and outside its lock (12-30: Finished tabs showed up minutes late;
// each lookup can take 20 s, one after the other, and every tab's state waited for the last one and kept the next ticks
// out). Its own lock keeps the lookups to one round at a time, the longest unasked first; a round starts none after
// PRS_MS, the next one goes on. Each answer goes into the list as it is by then, only for the PR that was asked about.
const KEY_PRS_BUSY = "flockbook.asks.prs.busy";
const PRS_MS = 20_000;
async function checkPrs() {
  const start = Date.now();
  if (!asksLockFree(quietGet(KEY_PRS_BUSY), start)) return;
  const asks = shared(KEY_ASKS) ?? {};
  const due = Object.entries(shared(KEY_PRS) ?? {}).filter(([address, p]) => asks[address]?.kind !== "merge" && p.state !== "MERGED" && p.state !== "CLOSED"
    && !(p.checked && start - p.checked < CHECK_MS)).sort(([, a], [, b]) => (a.checked ?? 0) - (b.checked ?? 0));
  if (!due.length) return;
  const token = `${start}-${Math.random().toString(36).slice(2, 10)}`;
  quietSet(KEY_PRS_BUSY, { at: start, token });
  try {
    for (const [address, p] of due) {
      if (Date.now() - start >= PRS_MS) break;
      const state = await prState(address, p);
      const list = shared(KEY_PRS) ?? {}, e = list[address];
      if (e && e.pr === p.pr && (e.repo ?? null) === (p.repo ?? null)) setShared(KEY_PRS, { ...list, [address]: { ...e, checked: Date.now(), state: state ?? e.state ?? null } });
    }
  } finally {
    if (quietGet(KEY_PRS_BUSY)?.token === token) quietSet(KEY_PRS_BUSY, null);
    if (Date.now() - start >= SLOW_MS) await logSlow({ what: "github", ms: Date.now() - start, due: due.length });
  }
}
// A slow round leaves a line in <app home>/flockbook/asks-slow.log: which part took the time (12-30: a stall left no trace).
const SLOW_MS = 10_000;
const slowLog = () => `${appHome()}/flockbook/asks-slow.log`;
async function logSlow(entry) {
  try {
    const was = await readTextFile(slowLog()).catch(() => null);
    await writeTextFile(slowLog(), keepLog(was, [JSON.stringify({ at: new Date().toISOString(), ...entry })]), was);
  } catch { /* the next slow one writes again */ }
}
// Every tab's screen, READS at a time (#59, 12-31: one after the other, a slow tab held all the others back, 13 to 15 s on
// a busy Mac). Three: with 20 tabs at load 60 that halved the round, and more at once only made each read slower.
// `look(a, r)` works a screen out right after its own read, never all of them in one go: that ran into Herdr's limit for
// code without a pause (above) and ended the tick. `seen` holds what it returned, with no entry for a tab whose read
// failed (gone meanwhile). Stops once the tick lost its lock.
const READS = 3;
async function readTabs(tabs, lock, look) {
  const seen = new Map(), slowest = { tab: null, ms: 0 };
  let next = 0;
  const lane = async () => {
    while (next < tabs.length) {
      const a = tabs[next++], start = Date.now();
      if (!lock.sign((l) => { l.reading[a.address] = start; l.tabs = tabs.length; })) return;
      try {
        let r = await hc(["read", a.address]);
        if (r.code === 0) await captureElicit(a.address, r.stdout);
        // Scrolled up, its turn over: the newest reply is read from the chat log (one local read of some ms).
        if (r.code === 0 && a.status !== "working" && a.status !== "blocked" && scrolledUp(r.stdout)) {
          lock.sign();
          const f = await sidecar.feed(a.address);
          if (f && !f.error) r = { code: 0, stdout: logScreen(r.stdout, f.lines.filter((l) => l.type === "row")) };
        }
        if (lock.mine()) seen.set(a.address, look(a, r));
      } catch { /* gone meanwhile */ }
      lock.sign((l) => { delete l.reading[a.address]; l.read++; });
      const ms = Date.now() - start;
      if (ms > slowest.ms) Object.assign(slowest, { tab: a.address, ms });
    }
  };
  await Promise.all(Array.from({ length: READS }, lane));
  return { seen, slowest };
}
// What the progress bars need, or null when another tick took over meanwhile: then nothing is stored (its screens are old).
async function tickOnce(lock) {
  const out = {};
  // Every agent, on this Mac and on other machines (owner 11-14: a PC tab's address has its machine in front,
  // "pc-wsl/t3", and `hc read` reaches it through Herdr); a question card already covers a blocked agent.
  const prsWas = shared(KEY_PRS) ?? {}, prs = {}, bg = {}, elicit = {}, now = {}, handoff = {}, ended = {};
  // The plus build's workflow switches (Settings → Workflow).
  const opts = { pipeline: setting("pipeline_asks") === "on", worth: setting("worth_considering") === "on" };
  const handoffs = setting("handoff_marks") === "on";
  const busy = [], blocked = [];   // for the progress bars: the tabs not blocked, with their folder, and the tabs waiting on the owner
  // One tab's screen: what goes into each list. A screen it cannot read leaves what was found before that.
  const look = (a, r) => {
    const f = {}, remote = a.address.includes("/"), ok = r.code === 0;
    try {
      // Blocked: only whether it is an MCP server's input request (the sidebar's 🔌).
      if (a.status === "blocked") {
        f.elicit = ok ? elicitation(r.stdout) : null;
        f.now = ok ? nowDoing(r.stdout) : null;
        return f;
      }
      const ask = f.ask = ok ? pendingAsk(r.stdout, opts) : null;
      // Herdr says "working" for a turn that ended with a shell still running (owner 12-03): it is read as the finished
      // turn it is (its background work, its hand-off), and state.js shows it so (endedOf).
      const over = f.ended = ok && a.status === "working" && turnEnded(r.stdout);
      const fin = a.status !== "working" || over;
      f.bg = ok && fin ? backgroundWork(r.stdout) : null;
      f.handoff = handoffs && ok && fin && !ask && handoffGiven(r.stdout);
      const n = ok ? nowDoing(r.stdout) : null;
      const ew = n && a.status === "working" ? endedWait(r.stdout) : null;
      f.now = ew ? { ...n, wait: ew } : n;
      // The session's folder: only on this Mac (another machine's folders aren't here; its repo still works, for gh).
      const dir = ok && !remote ? footerFolder(r.stdout, home()) : null;
      // Every tab that is not blocked: a finished turn gets a bar for a live CI / merge wait, and its wait's end is timed.
      f.busy = { address: a.address, dir, working: a.status === "working" && !over, a };
      // The PR its 🔀 is about: from the hand-off, else a "#N is merged" line; kept while the 🔀 stays (review-pipeline
      // asks on: the 🔀 is that setup's tab-title mark).
      if (!opts.pipeline || !hasMergeMark(a)) return f;
      const old = prsWas[a.address] ?? null, pr = ask?.kind === "merge" || ok ? nextTabPr(old, ask, r.stdout) : old;
      f.pr = pr && dir && !pr.dir ? { ...pr, dir } : pr;
    } catch { /* a screen it cannot read */ }
    return f;
  };
  const t0 = Date.now(), tabs = agents().filter((a) => a.address);
  const { seen, slowest } = await readTabs(tabs, lock, look);
  if (!lock.mine()) return null;   // no wait between here and the last mark stored
  const readsMs = Date.now() - t0;
  // In the tabs' own order, whichever read ended first: the lists below are compared as text, and a change redraws.
  for (const { address, status } of tabs) {
    if (status === "blocked") blocked.push(address);
    const f = seen.get(address);
    if (!f) continue;   // gone meanwhile
    if (f.elicit) elicit[address] = f.elicit;
    if (f.now) now[address] = f.now;
    if (f.ask) out[address] = f.ask;
    if (f.ended) ended[address] = true;
    if (f.bg) bg[address] = f.bg;
    if (f.handoff) handoff[address] = true;
    if (f.busy) busy.push(f.busy);
    if (f.pr) prs[address] = f.pr;
  }
  const keep = keepAddresses(blocked, out);   // before the answered ones leave `out`: their bar stays this round
  if (JSON.stringify(shared(KEY_ELICIT) ?? {}) !== JSON.stringify(elicit)) setShared(KEY_ELICIT, elicit);
  if (JSON.stringify(shared(KEY_NOW) ?? {}) !== JSON.stringify(now)) setShared(KEY_NOW, now);
  // The asks first: Needs you must not wait for GitHub. One the owner just answered stays out (answered()).
  const was = shared(KEY_ASKS) ?? {};
  const ans = shared(KEY_ANSWERED) ?? {}, kept = dropAnswered(out, ans, Date.now());
  for (const k of Object.keys(out)) if (!(k in kept.out)) delete out[k];
  if (JSON.stringify(ans) !== JSON.stringify(kept.answered)) setShared(KEY_ANSWERED, kept.answered);
  if (JSON.stringify(was) !== JSON.stringify(out)) setShared(KEY_ASKS, out);
  // What GitHub says of each 🔀 tab's PR comes after the tick (checkPrs); an answer that came during this one is kept.
  const prsNow = shared(KEY_PRS) ?? {};
  for (const [k, p] of Object.entries(prs)) { const e = prsNow[k]; if (e && e.pr === p.pr && (e.repo ?? null) === (p.repo ?? null) && (e.checked ?? 0) > (p.checked ?? 0)) prs[k] = { ...p, checked: e.checked, state: e.state }; }
  if (JSON.stringify(prsNow) !== JSON.stringify(prs)) setShared(KEY_PRS, prs);
  if (JSON.stringify(shared(KEY_BG) ?? {}) !== JSON.stringify(bg)) setShared(KEY_BG, bg);
  if (JSON.stringify(shared(KEY_HANDOFF) ?? {}) !== JSON.stringify(handoff)) setShared(KEY_HANDOFF, handoff);
  if (JSON.stringify(shared(KEY_ENDED) ?? {}) !== JSON.stringify(ended)) setShared(KEY_ENDED, ended);
  const fresh = newQuestions(was, out);
  if (fresh.length) await logQuestions(fresh, agents());
  const ms = Date.now() - t0;
  if (ms >= SLOW_MS) await logSlow({ what: "tick", ms, reads_ms: readsMs, tabs: agents().length, slowest_tab: slowest.tab, slowest_ms: slowest.ms });
  return { busy, keep };
}

// "OPEN", "MERGED" or "CLOSED" from gh, or null (no gh, no network, no repo to ask). In the repo it names, else in
// the session's folder (its git remote; a worktree removed after the merge: the nearest folder above it), else the
// terminal's folder.
async function prState(address, p) {
  const args = ["pr", "view", String(p.pr), "--json", "state", "--jq", ".state", ...(p.repo ? ["-R", p.repo] : [])];
  const up = (d, n) => (n ? up(d.replace(/\/[^/]+\/?$/, ""), n - 1) : d);
  const dirs = p.repo ? [null] : [...(p.dir ? [0, 1, 2, 3].map((n) => up(p.dir, n)).filter((d) => d && d !== home()) : []),
    panes().find((x) => x.terminal === address)?.cwd ?? null].filter(Boolean);
  for (const cwd of dirs) {
    for (const gh of ["/opt/homebrew/bin/gh", "gh"]) {
      let r = null;
      try { countGh(); r = await exec(gh, args, { ...(cwd ? { cwd } : {}), timeout: 20_000 }); } catch { continue; }   // no such gh, or folder
      const s = (r.stdout ?? "").trim();
      if (r.code === 0 && ["OPEN", "MERGED", "CLOSED"].includes(s)) return s;
      break;   // gh ran but this folder names no repo (or no such PR there): the next folder
    }
  }
  return null;
}

// The words for an ask: the Needs you list's line and its detail.
export function askLine(ask) {
  if (!ask) return "waits for you";
  if (ask.kind === "reply") return `asks you to say ${ask.words.map((w) => `“${w}”`).join(" or ")}`;
  if (ask.kind === "question") return "asks you a question";
  if (ask.kind === "migration") return `asks for your go on a database change · #${ask.pr}`;
  return ask.kind === "round" ? `asks for an extra review round · #${ask.pr}` : `ready to merge · ${prList(ask)}`;
}
// The ask as a marker (owner 11-12: "the default view is not showing the extra rounds … show the merge and extra
// round icons since it's not always obvious"): { glyph, group, word, tip, title, hint } or null. `word` and `tip` go
// with the tab's other symbols (state.js overlays: tab list, tab bar, Overview); `title` and `hint` make the strip
// above the chat's reply box. A question at the reply's end gets none: it is plain to see in the chat, and some
// are rhetorical (asks-questions.log review).
export function askMark(ask) {
  if (!ask) return null;
  if (ask.kind === "round") return { glyph: "🔁", group: "round", word: `extra round #${ask.pr}`,
    tip: `it asks for an extra review round on #${ask.pr} (round ${ask.round}): type “extra round” in its chat to grant it`,
    title: `Extra review round asked · #${ask.pr} round ${ask.round}`, hint: "Press Extra round to grant it (it sends “extra round” as if you typed it), or type it below." };
  if (ask.kind === "merge") return { glyph: "🔀", group: "merge", word: `ready to merge ${prList(ask)}`,
    tip: `${prList(ask)} ${ask.prs ? "are" : "is"} ready to merge: say “merge” in its chat`,
    title: `Ready to merge · ${prList(ask)}`, hint: "Press Merge when you're happy with it (it sends “merge” as if you typed it), or say it below." };
  if (ask.kind === "migration") return { glyph: "🗄", group: "migration", word: `migration go #${ask.pr}`,
    tip: `it waits for your go on the live database change for #${ask.pr}`,
    title: `Database change waits for your go · #${ask.pr}`, hint: ask.any ? "Reply “ok” below when you're ready (any reply starts it)." : `Reply “go migration ${ask.pr}” below when you're ready.` };
  if (ask.kind === "reply") return { glyph: "💬", group: "reply", word: "asks you to reply",
    tip: `it asks you to say ${(ask.words ?? []).map((w) => `“${w}”`).join(" or ")}`,
    title: `Asks you to say ${(ask.words ?? []).map((w) => `“${w}”`).join(" or ")}`, hint: "Its reply ends waiting for your answer." };
  return null;
}
// Whether `screen` still ends with the same ask (kind, every PR it names, and round): checked right before a button
// sends the owner's words, so a round already granted, a newer one, or a merge that now names more PRs gets nothing.
// "#1864, #1867" for a merge of two, else "#1864".
export function prList(ask) { return (ask?.prs ?? [ask?.pr]).map((n) => `#${n}`).join(", "); }
export function stillAsks(screen, ask) {
  const now = pendingAsk(screen);
  return Boolean(now && ask && now.kind === ask.kind && now.pr === ask.pr && prList(now) === prList(ask) && (now.round ?? null) === (ask.round ?? null));
}
// The owner's words a button sends for `ask`: "extra round" / "merge"; null for any other ask (a migration's go and
// free answers are typed by the owner).
export function askWords(ask) {
  return ask?.kind === "round" ? "extra round" : ask?.kind === "merge" ? "merge" : null;
}
// One-click grant (owner 11-12: Needs you's Extra round / Merge buttons; 11-13: the chat's ask strip too): the owner's
// own words go to the session exactly as the chat's reply box sends them, only after its screen is read again and
// still ends with that same ask (kind, PR, round): a round already granted, a newer one, or a merge hand-off replaced
// since, gets nothing. A send that went out marks the ask answered. { text, bad, sent }.
const REMOTE_HELPER = new Set(["remote_helper_missing", "remote_helper_outdated", "remote_helper_unsupported"]);
export async function grantAsk(address, ask) {
  const words = askWords(ask);
  if (!words) return { text: "Not sent: this ask has no button. Reply in its chat.", bad: true, sent: false };
  const r = await hc(["read", address]).catch(() => null);
  if (!(r?.code === 0 && stillAsks(r.stdout, ask))) return { text: `Not sent: its screen no longer ends with this ask (${askLine(ask)}). Open the chat to see where it is.`, bad: true, sent: false };
  const res = await sidecar.send(address, words);
  const done = res?.lines?.find((l) => l.type === "done");
  // A tab on another machine with no Flockbook helper there yet: the chat's card installs it (owner 11-14).
  if (REMOTE_HELPER.has(res?.error?.code)) return { text: `Not sent: ${address.split("/")[0]} has no working Flockbook helper yet. Open its chat to install it, then press again (or type “${words}” there).`, bad: true, sent: false };
  if (res?.error || !done || (done.result !== "sent" && done.result !== "unconfirmed")) return { text: (res?.error?.message ?? done?.message) || `Not sent. Type “${words}” in its chat.`, bad: true, sent: false };
  answered(address);
  return { text: done.result === "sent" ? `Sent “${words}”.` : `Sent “${words}”. The agent did not confirm it yet.`, bad: false, sent: true };
}
export function askDetail(ask) {
  if (ask?.kind === "reply") return `Its turn ended waiting for your answer: “${ask.text}” Reply in its chat.`;
  if (ask?.kind === "question") return `Its turn ended with a question for you: “${ask.text}” Reply in its chat.`;
  if (ask?.kind === "migration") return `It waits for your go on the live database change for #${ask.pr}. ${ask.any ? "Reply “ok” in its chat when you're ready (any reply starts it)." : `Reply “go migration ${ask.pr}” in its chat when you're ready.`}`;
  if (ask?.kind === "round") return `It asks for an extra review round on #${ask.pr} (round ${ask.round}). To grant it, press Extra round below (it sends “extra round” for you, as if typed in its chat), or type it in its chat yourself.`;
  if (ask?.kind === "merge") return `${prList(ask)} ${ask.prs ? "are" : "is"} ready to merge. Press Merge below (it sends “merge” for you, as if typed in its chat), or say it in its chat yourself.`;
  return null;
}
