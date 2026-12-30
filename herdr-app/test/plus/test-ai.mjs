// Tests for ai.js's pure parts (s10, 11-12): the About answer's parsing, one-line cleanup, when a tab is due, and
// the input's size cap. Run: node test-ai.mjs
import { MOD, WORK_DIR } from "./paths.mjs";
import fs from "node:fs";
const src = fs.readFileSync(MOD + "ai.js", "utf8");
const i = src.indexOf("// <ai-pure>"), j = src.indexOf("// </ai-pure>");
const { aiInput, oneLine, parseAbout, aboutDue, isStale, normTitle, classifyFailure, parseReset, coolUntil, clockText, timeOnly, dayWord, dayKey, failureText, agoText, RETRY_MS, WORK_REDO_MS, cleanName, checkName } = new Function(src.slice(i, j).replaceAll("export ", "") + "; return { aiInput, oneLine, parseAbout, aboutDue, isStale, normTitle, classifyFailure, parseReset, coolUntil, clockText, timeOnly, dayWord, dayKey, failureText, agoText, RETRY_MS, WORK_REDO_MS, cleanName, checkName };")();
// accountOfScreen / nameOf come from accounts.js's pure block (its constants and expandHome stood in).
const asrc = fs.readFileSync(MOD + "accounts.js", "utf8");
const { accountOfScreen, nameOf } = new Function("expandHome", 'const DEFAULT_ACCOUNT = "default", STATUS_FROM_BOTTOM = 16, RULE_LINE = /^\\s*─{20,}\\s*$/;' + asrc.slice(asrc.indexOf("// <accounts-pure>"), asrc.indexOf("// </accounts-pure>")).replaceAll("export ", "") + "; return { accountOfScreen, nameOf };")((p) => p);

let bad = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? "PASS" : "FAIL", name, ok ? "" : `→ ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };

eq("labelled answer", parseAbout("Line: Shoppers can see their order offline (#1838).\nMore: It lets shoppers open the cart without signal. It is in review."),
  { name: null, line: "Shoppers can see their order offline (#1838).", more: "It lets shoppers open the cart without signal. It is in review." });
eq("More over two lines", parseAbout("Line: A.\nMore: One.\nTwo."), { name: null, line: "A.", more: "One. Two." });
eq("no labels", parseAbout("Fixes sign-out between tabs.\nIt is waiting on review."), { name: null, line: "Fixes sign-out between tabs.", more: "It is waiting on review." });
eq("empty", parseAbout(""), { name: null, line: null, more: null });
eq("oneLine strips About: and quotes", oneLine("About: \"Makes reports faster\""), "Makes reports faster");
eq("oneLine cuts at a word", oneLine("word ".repeat(50)).endsWith("…"), true);
eq("due: none yet", aboutDue(null, "x", 0, 1000), true);
eq("due: same title", aboutDue({ title: "x", text: "A", name: null, at: 0 }, "x", 99_999, 1000), false);
eq("due: new title, old enough", aboutDue({ title: "x", text: "A", name: null, at: 0 }, "y", 2000, 1000), true);
eq("due: new title, too soon", aboutDue({ title: "x", text: "A", name: null, at: 0 }, "y", 500, 1000), false);
eq("due: no text, failed just now", aboutDue({ title: "x", at: 0 }, "x", 99_999, 1000), false);
eq("due: no text, failed 5 min ago", aboutDue({ title: "x", triedAt: 0, error: "e" }, "x", RETRY_MS, 1000), true);
// s11 bug 2: a failed refresh kept A's text under B's title and a new time, so it looked fresh and never retried.
const failedRefresh = { title: "B", text: "A line", wroteTitle: "A", wroteAt: 0, triedAt: 10 * 60_000, error: "limit" };
eq("failed refresh: waits 5 min", aboutDue(failedRefresh, "B", 10 * 60_000 + 1000, 1000), false);
eq("failed refresh: retried after 5 min", aboutDue(failedRefresh, "B", 10 * 60_000 + RETRY_MS, 1000), true);
eq("failed refresh: line is stale", isStale(failedRefresh, "B"), true);
// owner 12-04 (item 6, names stuck on an old topic): Claude Code's own title can sit on an old topic for hours while the
// tab works on, so a WORKING tab is due again every WORK_REDO_MS under the same title; an idle one is not.
const named = { text: "A", name: "#1 A", wroteTitle: "x", wroteAt: 0 };
eq("stuck title, working, 45 min on: due", aboutDue(named, "x", WORK_REDO_MS, 1000, true), true);
eq("stuck title, working, 10 min on: not due", aboutDue(named, "x", 10 * 60_000, 1000, true), false);
eq("stuck title, idle: not due", aboutDue(named, "x", WORK_REDO_MS, 1000, false), false);
eq("line from before names: due once", aboutDue({ text: "A", wroteTitle: "x", wroteAt: 0 }, "x", 1, 1000), true);
eq("no name in the answer: not asked again", aboutDue({ text: "A", name: null, wroteTitle: "x", wroteAt: 0 }, "x", 1, 1000), false);
// item 8 (owner 12-04: a short name led by the PR / issue number): the answer's Name line, kept out of More.
eq("Name line read", parseAbout("Name: #2957 Guard movement fixes\nLine: Guards move between sites faster (#2957).\nMore: One. Two."),
  { name: "#2957 Guard movement fixes", line: "Guards move between sites faster (#2957).", more: "One. Two." });
eq("Name after More stays out of More", parseAbout("Line: A.\nMore: One.\nName: \"Roster import.\""), { name: "Roster import", line: "A.", more: "One." });
eq("Name without letters is none", cleanName("Name: #12"), null);
eq("long Name cut at a word", cleanName("word ".repeat(20)).length <= 49, true);
// 12-04 live: Haiku copied the prompt's example ("#2957 …") onto a tab working on other PRs; a number the tab's own
// text doesn't show drops the name (the title shows instead).
eq("name's number not in the tab: none", checkName("#2957 Guard Movement fixes", "Tab title: public copy PRs #2993"), null);
eq("name's number in the tab: kept", checkName("#2993 Public copy", "Tab title: x\n... gh pr view 2993 ..."), "#2993 Public copy");
eq("a longer number holding it is not it", checkName("#299 X", "PR #2993"), null);
eq("name without numbers: kept", checkName("Roster import", "anything"), "Roster import");
eq("written for this title: not stale", isStale({ text: "x", wroteTitle: "B" }, "B"), false);
eq("legacy entry: title is the written one", isStale({ text: "x", title: "B", at: 1 }, "B"), false);
eq("glyph-only title change is not new", aboutDue({ text: "A", name: null, wroteTitle: "✳ Fix login 🔀", wroteAt: 0 }, "⠂ Fix login", 9e9, 1000), false);
eq("normTitle keeps #", normTitle("🔀 PR #1838 — Checkout"), "pr #1838 checkout");
// Account: the status line within the last 20 lines.
// s13: only the status line under the input box counts (more cases in test-aitick.mjs).
const RR = "─".repeat(40);
const LIST = [{ mark: "WORK", name: "Work account", config_dir: WORK_DIR }, { mark: "HOME", name: "Personal account" }];
const accountOf = (screen) => accountOfScreen(screen, LIST);
eq("account WORK", accountOf("x\n" + "\n".repeat(15) + RR + "\n❯ \n" + RR + "\n  you:\\~/x | WORK a@x | pipeline\n  Opus"), "WORK");
eq("account HOME", accountOf(RR + "\n❯ \n" + RR + "\n  you:\\~ | HOME me@x |…"), "HOME");
eq("account under a session name that fills the box's top line", accountOf("x\n Shop fixes, a name so long it fills it (Branch) ─\n❯ \n" + RR + "\n  you:\\~ | HOME me@x |…"), "HOME");
eq("account: a bare | HOME line is not a status line", accountOf("a | HOME you"), null);
eq("account unknown", accountOf("no status line"), null);
eq("account: a mark that isn't in the list is no account", accountOf(RR + "\n❯ \n" + RR + "\n  you:\\~ | OTHER me@x"), null);
eq("one account: returned without a status line", accountOfScreen("no status line", [{ mark: "WORK", name: "Work account" }]), "WORK");
eq("one account: an empty screen too", accountOfScreen("", [{ mark: "HOME", name: "Personal account" }]), "HOME");
eq("no accounts: the default one", accountOfScreen("no status line", []), "default");
eq("no accounts: no screen at all", accountOfScreen(undefined, []), "default");
eq("nameOf: account with its mark", nameOf("HOME", LIST), "Personal account (HOME)");
eq("nameOf: the default account", nameOf("default", []), "Your Claude account");
eq("nameOf: an id no longer set", nameOf("GONE", LIST), "Account GONE");
// Failures: the cause from stdout; a sign-in warning on stderr alone proves nothing (Codex 11-12).
eq("quota", classifyFailure({ stdout: "You've hit your weekly limit · resets 1am (Asia/Singapore)\n", stderr: "Warning: this sign-in can end", code: 1 }).kind, "quota");
eq("warning only = other", classifyFailure({ stdout: "", stderr: "Warning: this sign-in can end at any time", code: 1 }).kind, "other");
eq("auth", classifyFailure({ stdout: "Not logged in · Please run /login", code: 1 }).kind, "auth");
eq("timeout", classifyFailure({ stdout: "", code: null, error: "timed out after 45000 ms" }).kind, "timeout");
// Reset times. now = 2026-11-12 14:40 Singapore (06:40 UTC).
const now = Date.UTC(2026, 10, 12, 6, 40);
eq("reset 1am Singapore = next 1am", parseReset("resets 1am (Asia/Singapore)", now, 480), Date.UTC(2026, 10, 12, 17, 0));
eq("reset with a date", parseReset("resets Nov 14, 1am (Asia/Singapore)", now, 480), Date.UTC(2026, 10, 13, 17, 0));
eq("reset later today, local zone", parseReset("resets 3:30pm", now, 480), Date.UTC(2026, 10, 12, 7, 30));
eq("reset time passed today = tomorrow", parseReset("resets 2pm", now, 480), Date.UTC(2026, 10, 13, 6, 0));
// Codex 11-12 P2: the offset is the reset's own, not now's. New York leaves daylight saving on Sun Nov 1, 2026 (2am).
const oct31 = Date.UTC(2026, 9, 31, 16, 0);   // Sat Oct 31, 12 noon New York (EDT, UTC-4)
eq("DST end: Nov 1, 3am New York = 08:00Z (EST)", parseReset("resets Nov 1, 3am (America/New_York)", oct31, 0), Date.UTC(2026, 10, 1, 8, 0));
eq("DST end: no date, 3am New York tomorrow", parseReset("resets 3am (America/New_York)", oct31, 0), Date.UTC(2026, 10, 1, 8, 0));
eq("before the change: 1am Nov 1 still EDT = 05:00Z", parseReset("resets Nov 1, 1am (America/New_York)", oct31, 0), Date.UTC(2026, 10, 1, 5, 0));
// Spring forward (Sun Mar 8, 2026, 2am → 3am): 4am that day is EDT.
const mar7 = Date.UTC(2026, 2, 7, 17, 0);   // Sat Mar 7, 12 noon EST
eq("DST start: Mar 8, 4am New York = 08:00Z (EDT)", parseReset("resets Mar 8, 4am (America/New_York)", mar7, 0), Date.UTC(2026, 2, 8, 8, 0));
// The Mac's own zone with daylight saving: the offset as a function of time.
const ny = (t) => (t >= Date.UTC(2026, 10, 1, 6, 0) ? -300 : -240);
eq("local zone as a function: 3am after the change", parseReset("resets 3am", oct31, ny), Date.UTC(2026, 10, 1, 8, 0));
eq("local zone as a number still works", parseReset("resets 3am", oct31, -240), Date.UTC(2026, 10, 1, 7, 0));
eq("reset in another machine zone", parseReset("resets 1am (UTC)", now, -480), Date.UTC(2026, 10, 13, 1, 0));
eq("any IANA zone (Intl): New York 1am", parseReset("resets 1am (America/New_York)", now, 480), Date.UTC(2026, 10, 13, 6, 0));
eq("any IANA zone (Intl): half-hour zone", parseReset("resets 9am (Asia/Kolkata)", now, 480), Date.UTC(2026, 10, 12, 3, 30) + 86_400_000);
// Codex recheck 11-12 P2: the repeated hour of a fall-back. At 05:30Z on Nov 1 New York's 1am-2am EDT hour is half
// gone and repeats as EST: "resets 1am" is 06:00Z (the second 1am), not 1am the next day.
const nov1 = Date.UTC(2026, 10, 1, 5, 30);
eq("DST repeated hour: 1am New York in the first 1am = the second 1am (06:00Z)", parseReset("resets 1am (America/New_York)", nov1, 0), Date.UTC(2026, 10, 1, 6, 0));
eq("DST repeated hour: dated the same", parseReset("resets Nov 1, 1am (America/New_York)", nov1, 0), Date.UTC(2026, 10, 1, 6, 0));
eq("DST repeated hour: before both, the first (05:00Z)", parseReset("resets 1am (America/New_York)", Date.UTC(2026, 10, 1, 4, 0), 0), Date.UTC(2026, 10, 1, 5, 0));
eq("DST repeated hour: after both = the next day (EST)", parseReset("resets 1am (America/New_York)", Date.UTC(2026, 10, 1, 6, 30), 0), Date.UTC(2026, 10, 2, 6, 0));
eq("DST repeated hour, local zone as a function", parseReset("resets 1:30am", nov1, ny), Date.UTC(2026, 10, 1, 5, 30) + 3600_000);
eq("DST gap: 2:30am New York on Mar 8 (skipped) still reads", typeof parseReset("resets Mar 8, 2:30am (America/New_York)", mar7, 0), "number");
eq("unknown zone = unreadable", parseReset("resets 1am (Mars/Base)", now, 480), null);
eq("no time = unreadable", parseReset("You've hit your limit", now, 480), null);
eq("far date = unreadable", parseReset("resets Dec 30, 1am (Asia/Singapore)", now, 480), null);
eq("cool: quota without a time = 1 h", coolUntil("quota", "hit your limit", now, 480), now + 3600_000);
eq("cool: auth = 1 h", coolUntil("auth", "", now, 480), now + 3600_000);
eq("cool: timeout = none", coolUntil("timeout", "", now, 480), null);
eq("clock later today = time only", clockText(Date.UTC(2026, 10, 12, 15, 59), now, 480), "11:59 pm");
eq("clock after local midnight = tomorrow (it was a bare 1:00 am)", clockText(Date.UTC(2026, 10, 12, 17, 0), now, 480), "tomorrow 1:00 am");
eq("clock 2 days on = weekday", clockText(Date.UTC(2026, 10, 13, 17, 0), now, 480), "Sat 1:00 am");
// s19: a PAST time named no day at all (only future ones beyond 20 h did).
eq("clock earlier today = time only", clockText(Date.UTC(2026, 10, 11, 16, 0), now, 480), "12:00 am");
eq("clock past, yesterday", clockText(Date.UTC(2026, 10, 11, 15, 59), now, 480), "yesterday 11:59 pm");
eq("clock past, 3 days ago = weekday", clockText(Date.UTC(2026, 10, 9, 2, 0), now, 480), "Mon 10:00 am");
eq("clock past, over 6 days = date", clockText(Date.UTC(2026, 10, 3, 2, 0), now, 480), "3 Nov 10:00 am");
eq("clock future, over 6 days = date", clockText(Date.UTC(2026, 10, 20, 2, 0), now, 480), "20 Nov 10:00 am");
eq("clock 6 days on = weekday", clockText(Date.UTC(2026, 10, 18, 2, 0), now, 480), "Wed 10:00 am");
eq("clock in another zone: the day follows the offset", clockText(Date.UTC(2026, 10, 12, 7, 0), now, -480), "11:00 pm");
eq("clock in another zone, its next day", clockText(Date.UTC(2026, 10, 12, 9, 0), Date.UTC(2026, 10, 12, 7, 0), -480), "tomorrow 1:00 am");
eq("time only never names a day", timeOnly(Date.UTC(2026, 10, 3, 2, 0), 480), "10:00 am");
eq("day word: same day", dayWord(now + 3600_000, now, 480), null);
eq("day key", dayKey(now, 480), "2026-11-12");
eq("day key after local midnight", dayKey(Date.UTC(2026, 10, 12, 17, 0), 480), "2026-11-13");
eq("quota words", failureText("quota", "Personal account (HOME)", Date.UTC(2026, 10, 12, 17, 0), now, 480), "Personal account (HOME) is out of its Claude usage until tomorrow 1:00 am.");
// Owner 11-15: the words name this computer, the sign-in command and that a retry works once signed in (changed on purpose).
eq("auth: the PC's expired login (11-15), even without the command quoted", classifyFailure({ stdout: "Failed to authenticate: this login reached its time limit and cannot be renewed.", code: 1 }).kind, "auth");
eq("auth words take the account's name", failureText("auth", "Work account (WORK)", 0, now, 480), "Work account (WORK) needs signing in again on this computer: run claude auth login, then try again.");
eq("auth words take the account's command", failureText("auth", "Work account (WORK)", 0, now, 480, "", "X=1 claude auth login"), "Work account (WORK) needs signing in again on this computer: run X=1 claude auth login, then try again.");
eq("cap words take the account's name", failureText("cap", "Work account (WORK)", 0, now, 480).startsWith("Work account (WORK) reached"), true);
eq("unknown account words", failureText("unknown-account", null, 0, now, 480).startsWith("Couldn't tell which Claude account"), true);
eq("ago", [agoText(now - 30_000, now), agoText(now - 12 * 60_000, now), agoText(now - 3 * 3600_000, now)], ["just now", "12 min ago", "3 h ago"]);
eq("input keeps the end", aiInput("T", "a".repeat(50) + "END", 10).endsWith("aaaaaaaEND"), true);
eq("input has the title", aiInput("Style Guide", "x").startsWith("Tab title: Style Guide"), true);
process.exit(bad ? 1 : 0);
