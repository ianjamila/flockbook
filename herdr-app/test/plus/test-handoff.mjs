// Tests for asks.js handoffGiven (a finished session whose last reply gave a hand-off / re-entry prompt) and the
// Overview's "Hand-off given" sub-group (state.js overlays/subStatus). Run: node test-handoff.mjs
import { MOD, FIXDIR } from "./paths.mjs";
import fs from "node:fs";
const FIX = FIXDIR;
const src = fs.readFileSync(MOD + "asks.js", "utf8");
const a = src.indexOf("const RULE"), b = src.indexOf("const CHECK_MS");
const { handoffGiven, pendingAsk, scrolledUp, logScreen } = new Function("shared", src.slice(a, b).replaceAll("export ", "") + "; return { handoffGiven, pendingAsk, scrolledUp, logScreen };")(() => null);
let bad = 0;
const eq = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? "PASS" : "FAIL", n, ok ? "" : `→ ${JSON.stringify(got)}`); };
const R = "─".repeat(60), stat = "  you:\\~ | HOME x\n  Opus 5.5";
const box = (typed = "") => `${R}\n❯ ${typed}\n${R}\n${stat}`;

// Real screens (11-12): "yes, clear" + "Re-entry prompt:"; a compacted tab whose recap names the re-entry prompt;
// a tab with no hand-off.
eq("real: yes, clear + re-entry prompt", handoffGiven(fs.readFileSync(FIX + "handoff-yes-clear.txt", "utf8")), true);
eq("real: recap after compaction", handoffGiven(fs.readFileSync(FIX + "handoff-recap.txt", "utf8")), true);
eq("real: no hand-off", handoffGiven(fs.readFileSync(FIX + "handoff-none.txt", "utf8")), false);
eq("real hand-off is not an ask", pendingAsk(fs.readFileSync(FIX + "handoff-yes-clear.txt", "utf8")), null);

eq("Yes, clear. (capital, wrapped)", handoffGiven(`  Done.\n\n  Yes,\n  clear. The next phase is long.\n\n${box()}`), true);
eq("safe to /clear", handoffGiven(`  It's safe to /clear now. Paste this into the fresh session:\n  ▎ continue X\n\n${box()}`), true);
eq("start a fresh session with", handoffGiven(`  Next: start a fresh session with my re-entry prompt.\n\n${box()}`), true);
eq("typed /handoff in the box is not a hand-off", handoffGiven(`  All done, merged.\n\n${box("/handoff")}`), false);
eq("plain finished reply", handoffGiven(`  Fixed the bug; tests pass.\n\n${box()}`), false);
eq("an older turn's hand-off above a newer prompt does not count", handoffGiven(`  yes, clear. Re-entry prompt:\n  ▎ x\n❯ keep going here\n\n  Sure, done.\n\n${box()}`), false);
eq("no input box on screen", handoffGiven("  yes, clear. Re-entry prompt:"), false);
eq("'in a fresh session' alone is not enough", handoffGiven(`  In a fresh session, combine main into the branch.\n\n${box()}`), false);
// Owner 11-29 (#981 sat in Resting): a short re-entry prompt in a fence, no "re-entry prompt" / "yes, clear" words; its
// "Full prompt: …/handoffs/<topic>.md" line (CLAUDE.md "Re-entry prompts") is the hand-off.
eq("a Full prompt line naming a hand-off file", handoffGiven(`  Top 3 optional\n  1. #1013 booking guide.\n\n  Objective: plan #958 as ONE fresh PR.\n  Full prompt: ~/claude-notes/handoffs/cp-ci-speed.md — read it first.\n  Effort xhigh.\n\n${box()}`), true);
eq("12-30: a Full prompt line with words before the path, on the next line", handoffGiven(`  Objective: write the plan.\n  Full prompt: read it first\n    ~/claude-notes/handoffs/topic.md\n  Effort high.\n\n${box()}`), true);
eq("12-30: only speaking of the full prompt's file is not one", handoffGiven(`  I saved the full prompt file, see ~/claude-notes/handoffs/topic.md for now.\n\n${box()}`), false);
eq("'full prompt' without a hand-off file is not one", handoffGiven(`  The full prompt is long; I trimmed it.\n\n${box()}`), false);
// #36 (12-07 15:21 PHT, a verify-db wait read "3 shells running · hand-off given · Finished"): a session that only
// RECEIVED a re-entry prompt (pasted as its prompt) gave no hand-off. The prompt's own lines and tool output (a hand-off
// file read with cat) are not Claude's reply.
const received = `❯ Objective: finish #3143 (stamp fn) → R6 ask → merge.\n  START HERE memory eaglewatch-pending-self-edit, HO37.\n  Full prompt: ~/claude-notes/handoffs/ew-pending-self-edit.md — read it first\n  Effort high.\n\n`;
const work = `⏺ Bash(cat ~/claude-notes/handoffs/ew-pending-self-edit.md)\n  ⎿  # Pending self-edit — re-entry prompt\n     **Objective:** finish #3143.\n     … +80 lines (ctrl+o to expand)\n\n⏺ Bash(P job wait verify-db --until-done)\n  ⎿  Running in the background (↓ to manage)\n\n`;
const waiting = `⏺ The database tests for #3143 are running in the background; I'll pick up when they finish.\n\n✻ Worked for 4m 2s · done 3:21 PM · 3 shells still running\n\n`;
eq("#36: a pasted re-entry prompt is not a hand-off given", handoffGiven(received + work + waiting + box()), false);
eq("#36: a hand-off file read by a tool is not a hand-off given", handoffGiven(`❯ go on\n\n${work}${waiting}${box()}`), false);
eq("#36: a session that received one and then gives one still counts", handoffGiven(received + work + `⏺ Done; yes, clear.\n\n  Full prompt: ~/claude-notes/handoffs/ew-pending-self-edit.md — read it first\n\n${box()}`), true);
// The call line itself (and its wrapped lines) may hold the words: a heredoc, a search, an MCP call (review of #37).
const fp = "Full prompt: ~/claude-notes/handoffs/x.md";
eq("#36: a heredoc tool call writing a hand-off file", handoffGiven(`❯ go on\n\n⏺ Bash(cat > ~/claude-notes/handoffs/x.md <<'EOF'\n      ${fp}\n      EOF)\n  ⎿  (No output)\n\n⏺ Saved.\n\n${box()}`), false);
eq("#36: a Web Search call line", handoffGiven(`❯ go on\n\n⏺ Web Search("${fp}")\n  ⎿  Did 1 search\n\n⏺ ok\n\n${box()}`), false);
eq("#36: an MCP call line with dots and spaces in its server", handoffGiven(`❯ go on\n\n⏺ claude.ai Claude Docs - create (MCP)(body: "${fp}")\n  ⎿  created\n\n⏺ ok\n\n${box()}`), false);
eq("#36: a collapsed read line", handoffGiven(`❯ go on\n\n⏺ Read 2 files, re-entry prompt x (ctrl+o to expand)\n\n⏺ ok\n\n${box()}`), false);
eq("#36: a hand-off followed by a Stop hook's ⎿ note still counts", handoffGiven(`❯ go on\n\n⏺ Done. yes, clear.\n  ${fp}\n  ⎿  Stop hook feedback: ok\n\n${box()}`), true);
eq("#36: a re-entry prompt in a tool call's own line is not a hand-off", handoffGiven(`❯ go on\n\n⏺ Write(~/claude-notes/handoffs/x.md)\n  ⎿  Wrote 40 lines: Full prompt: ~/claude-notes/handoffs/x.md\n\n⏺ Saved.\n\n${box()}`), false);

// Owner 12-13: a reply that asks with a click (re-entry prompts above it) goes on in the SAME turn once the owner
// answers; only what Claude said after the last "⏺ Answered Claude's questions" counts, so a merge wait after the
// click is not "hand-off given".
const HO = "  Re-entry prompt:\n\n  \`\`\`\n  Continue the work.\n  Full prompt: ~/claude-notes/handoffs/t.md\n  \`\`\`";
eq("hand-off, then a click answer, then a merge wait: not given", handoffGiven(`❯ go\n\n⏺ Done.\n\n${HO}\n\n⏺ Answered Claude's questions:\n  ⎿  · Merge #12? → Yes\n\n⏺ Merging #12; waiting on the merge queue.\n\n${box()}`), false);
eq("click answer, then the hand-off: given", handoffGiven(`❯ go\n\n⏺ Answered Claude's questions:\n  ⎿  · Merge #12? → Yes\n\n⏺ Merged.\n\n${HO}\n\n${box()}`), true);

// 12-30 (a tab after a branch + resume never reached Finished): a named session draws its name in the box's top line; a
// long one fills the line and leaves no ─ in front (Claude Code 2.1.357, live). Without it no box was found at all.
const named = (top) => `${top}\n❯ \n${R}\n${stat}`;
const LONG = " Shop fixes: ship the cart… and a name so long it fills it (Branch) ─";
for (const [n, top] of [["a short name", "──────────────── Shop fixes (Branch) ─"], ["a name that fills the line", LONG]]) {
  eq(`${n}: the hand-off is found`, handoffGiven(`❯ go on\n\n⏺ Done. yes, clear.\n\n${named(top)}`), true);
  eq(`${n}: a reply without one is not`, handoffGiven(`❯ go on\n\n⏺ Done.\n\n${named(top)}`), false);
  eq(`${n}: the ask is found`, pendingAsk(`❯ go on\n\n⏺ Shall I ship it?\n\n${named(top)}`)?.kind, "question");
}
eq("a name that holds a Full prompt line is not a hand-off", handoffGiven(`❯ go on\n\n⏺ Done.\n\n${named(" Shop fixes Full prompt: ~/claude-notes/handoffs/x.md (Branch) ─")}`), false);
eq("a picker's row under text that ends in a dash is not the box", handoffGiven(`❯ go on\n\n⏺ yes, clear.\n  Pick one ─\n  ❯ 1. Yes\n${R}\n`), false);

// Owner 12-30: the path split after a "/" to keep the prompt's lines short (the training videos tab never got its 🤝).
eq("a Full prompt path split over two lines", handoffGiven(`❯ go on\n\n⏺ Short prompt:\n  Training videos: fix Module 1.\n  Full prompt: ~/claude-notes/handoffs/\n    ew-guide.md (read first)\n  Effort high, opus\n\n${box()}`), true);
eq("split before handoffs/", handoffGiven(`❯ go on\n\n⏺ Full prompt: ~/claude-notes/\n    handoffs/ew-guide.md\n\n${box()}`), true);
eq("the folder alone is not a hand-off", handoffGiven(`❯ go on\n\n⏺ The full prompt: see ~/claude-notes/handoffs/ for it.\n\n${box()}`), false);

// 12-30 (a finished tab that was scrolled up never got its 🤝): the screen shows older text and Claude Code's hint; the
// newest reply comes from the chat log instead, and the same rules read it. The hints are 2.1.357's, live
// ("(click) ↓" in a window tab).
const up = (hint, text = "  older words") => `${text}\n  more older words${" ".repeat(20)}${hint}\n\n${box()}`;
const JUMP = "Jump to bottom · fn+↓ to scroll", NEW = "1 new message · fn+↓ to scroll";
eq("scrolled up: each hint", [JUMP, NEW, "Jump to bottom (click) ↓", "12 new messages (click) ↓"].map((h) => scrolledUp(up(h))), [true, true, true, true]);
eq("not scrolled: a plain reply, and one that speaks of the hint", [scrolledUp(`  Done.\n\n${box()}`), scrolledUp(`  Press the "Jump to bottom" hint, then read on.\n\n${box()}`)], [false, false]);
const row = (k, text, more = {}) => ({ k, text, ...more });
const FENCE = "Re-entry prompt:\n\n```\nContinue the work.\nFull prompt: ~/claude-notes/handoffs/t.md\n```";
const log = (...rows) => logScreen(up(JUMP), [row("user", "go on"), ...rows, row("footer", "23:56 · Worked 4s")]);
eq("scrolled up: the hand-off is read from the log", [handoffGiven(up(JUMP)), handoffGiven(log(row("assistant", `Done.\n\n${FENCE}`)))], [false, true]);
eq("scrolled up to an older hand-off: the newest reply decides", handoffGiven(logScreen(up(JUMP, "  yes, clear."), [row("assistant", FENCE), row("user", "keep going"), row("assistant", "Sure, done.")])), false);
eq("scrolled up: a hand-off before a click answer does not count", handoffGiven(log(row("assistant", FENCE), { k: "question", question: { state: "answered" } }, row("assistant", "Merging; waiting on the queue."))), false);
eq("scrolled up: a prompt that was only received does not count", handoffGiven(logScreen(up(JUMP), [row("user", `Objective: x\n${FENCE}`), row("assistant", "All set.")])), false);
eq("scrolled up: an ask under the hand-off is still an ask", pendingAsk(log(row("assistant", `${FENCE}\n\n🔀 Ready to merge **#4242** — say "merge"`))), { kind: "merge", pr: 4242 });
eq("scrolled up: words before a tool call ask nothing", pendingAsk(log(row("assistant", "Shall I ship it?"), { k: "tools", chips: [] })), null);
eq("scrolled up, nothing in the log: the screen as it is", logScreen(up(JUMP), []), up(JUMP));

// The Overview sub-group: state.js overlays with a stubbed handoffOf.
const st = fs.readFileSync(MOD + "state.js", "utf8");
eq("state imports handoffOf", /import \{[^}]*\bhandoffOf\b[^}]*\} from "\.\/asks\.js"/.test(st), true);
eq("Hand-off given sub-group ranks above Merging and results", (() => {
  const i = st.indexOf('["handoff", "Hand-off given"]'), m = st.indexOf('["merging", "Merging"]'), r = st.indexOf('["results", "Review results waiting"]');
  return i > 0 && i < m && i < r;
})(), true);
// Owner 12-03: an agent left behind a hand-off is a leftover (no `!b?.agents`); `st` = the turn's status (statusNow).
eq("hand-off only when no wait (CI, review, merge) runs behind the turn", /if \(a && st !== "working" && st !== "blocked" && !out\.some\(\(o\) => o\.wait\) && handoffOf\(a\.address\)\)/.test(st), true);
eq("hand-off waits on the owner", /o\.group === "handoff"/.test(st.slice(st.indexOf("owner:"), st.indexOf("owner:") + 200)), true);
process.exit(bad ? 1 : 0);
