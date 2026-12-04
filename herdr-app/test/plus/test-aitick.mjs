// Batch 1 items 1–5 + 7 (s13): ai.js's About tick and askHaiku run for real against fake shared state, terminals,
// exec and clock. Account routing from the screen being sent only; lock token + deadline; Rewrite on unsupported tabs;
// a second Rewrite asked during a run; a late success never lifts a newer pause; Summarize's account.
// Run: node test-aitick.mjs
import { MOD, WORK_DIR, CFG_ENV } from "./paths.mjs";
import { loadMod, fakeShared, fakeQuiet, realAccounts } from "./loadmod.mjs";
let bad = 0;
const eq = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? "PASS" : "FAIL", n, ok ? "" : `→ ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };

let now = 1_800_000_000_000;
Date.now = () => now;
const R = "─".repeat(60);
const EMAIL = { WORK: "work@example.com", HOME: "me@example.com" };
const screen = (acct, body = "⏺ Working on the style guide.") => `${body}\n\n${R}\n❯ \n${R}\n  you:\\~/x | ${acct} ${EMAIL[acct]} | pipeline 0.1\n  Opus 5.5 | effort:high\n  ⏵⏵ auto mode on`;

// One world per case: its own store, tabs, screens and exec.
// accounts: the "accounts" setting (the default: WORK with its own config folder, and HOME without one).
const TWO = [{ mark: "WORK", name: "Work account", config_dir: WORK_DIR }, { mark: "HOME", name: "Personal account" }];
async function world({ tabs = [{ address: "t1", title: "Style guide" }], terms = [], screens = {}, store = {}, quiet = {}, onExec = null, onRead = null, settings = {}, accounts = TWO, extra = {}, realWhere = false } = {}) {
  const st = fakeShared(store), q = fakeQuiet(quiet), calls = [], argvs = [];
  const herdr = {
    ...st, home: () => "/Users/you", appHome: () => "/Users/you/.config/herdr-app",
    agents: () => tabs.map((t) => ({ status: "working", tab: "tb", ...t })), terminals: () => terms, spaces: () => [],
    hc: async (args) => { if (onRead) await onRead(args, st, q); const s = screens[args[1]]; return s == null ? { code: 1, stdout: "" } : { code: 0, stdout: s }; },
    exec: async (cmd, args) => {
      // The first env argument: the work account's own folder (its name ends "-work"), or "-u" (unset: the default folder).
      const acct = String(args[0]).includes("-work") ? "WORK" : args[0] === "-u" ? "HOME" : "?";
      calls.push(acct); argvs.push([cmd, args]);
      return onExec ? onExec(acct, st, ai) : { code: 0, stdout: "Line: Shoppers read the cart offline (#1838).\nMore: In review." };
    },
    ...extra,
  };
  // The real config.js and accounts.js: the accounts come from the "accounts" setting like in the mod.
  const file = { about_cap: "none", ...settings, ...(accounts ? { accounts } : {}) };
  const { acc, cfg, set, where } = await realAccounts(herdr, file);
  const ai = await loadMod("ai.js", { herdr, "./quiet.js": q, "./config.js": cfg, "./accounts.js": acc, "./state.js": { sessionTopic: (a) => a.title, setNameReader: () => {} }, ...(realWhere ? { "./where.js": where } : {}) });
  return { ai, st, q, calls, argvs, herdr, setSetting: set };
}

// 1. Routing: only the account on the screen being sent counts.
{
  const w = await world({ screens: { t1: screen("WORK") }, store: { "flockbook.ai.accounts": { t1: "HOME" } } });
  await w.ai.aboutTick({ soon: true });
  eq("routing: screen says WORK, cache said HOME → sent as WORK", w.calls, ["WORK"]);
  eq("routing: cache updated for display", w.st.data["flockbook.ai.accounts"].t1, "WORK");
}
{
  // Live 11-12: t10 remembered as HOME (paused till 1 am) while its screen shows WORK — must not stay "paused".
  const w = await world({ screens: { t1: screen("WORK") }, store: { "flockbook.ai.accounts": { t1: "HOME" }, "flockbook.ai.cool": { HOME: { until: now + 3600_000, at: now - 1000, kind: "quota" } } } });
  await w.ai.aboutTick({ soon: true });
  eq("routing: remembered paused HOME never blocks a tab whose screen says WORK", w.calls, ["WORK"]);
}
{
  const quoted =screen("WORK", `⏺ The status line reads:\n  you:\\~ | HOME me@example.com | pipeline\n  and | HOME is the personal one.`);
  const w = await world({ screens: { t1: quoted } });
  await w.ai.aboutTick({ soon: true });
  eq("routing: quoted | HOME in output ignored", w.calls, ["WORK"]);
}
{
  const w = await world({ screens: { t1: "⏺ Bash(ls)\n  Do you want to proceed?\n  ❯ 1. Yes\n    2. No" }, store: { "flockbook.ai.accounts": { t1: "WORK" } } });
  await w.ai.aboutTick({ soon: true });
  eq("routing: no status line on screen → nothing sent (cache not used)", w.calls, []);
  eq("routing: says why", w.st.data["flockbook.about"]?.t1?.errorKind, "unknown-account");
}
{
  const w = await world();
  eq("accountOf: real WORK status line", w.ai.accountOf(screen("WORK")), "WORK");
  eq("accountOf: real HOME status line", w.ai.accountOf(screen("HOME")), "HOME");
  eq("accountOf: both on one line → null", w.ai.accountOf(`${R}\n❯ \n${R}\n  you:\\~ | WORK a@b | HOME c@d\n  Opus`), null);
  eq("accountOf: output only, no box → null", w.ai.accountOf("x | WORK a@b |\ny | HOME c@d"), null);
  eq("accountOf: box far above the bottom (a prompt below it) → null", w.ai.accountOf(screen("WORK") + "\n" + "  line\n".repeat(20)), null);
  eq("accountOf: typed | HOME in the box ignored", w.ai.accountOf(`${R}\n❯ check | HOME me@x\n${R}\n  you:\\~ | WORK a@b | p\n  Opus`), "WORK");
}

// 2. Lock: token + deadline.
{
  const w = await world({ screens: { t1: screen("WORK") }, quiet: { "flockbook.about.busy": { at: now - 1000, token: "other" } } });
  await w.ai.aboutTick({ soon: true });
  eq("lock: another copy's fresh lock → no run", w.calls, []);
  eq("lock: its lock left alone", w.q.data["flockbook.about.busy"], { at: now - 1000, token: "other" });
}
{
  const w = await world({ screens: { t1: screen("WORK") }, quiet: { "flockbook.about.busy": now - 1000 } });
  await w.ai.aboutTick({ soon: true });
  eq("lock: legacy number lock, fresh → no run", w.calls, []);
}
{
  const w = await world({ screens: { t1: screen("WORK") }, quiet: { "flockbook.about.busy": { at: now - 151_000, token: "dead" } } });
  await w.ai.aboutTick({ soon: true });
  eq("lock: expired lock → runs", w.calls, ["WORK"]);
  eq("lock: released after", w.q.data["flockbook.about.busy"] ?? null, null);
  // Owner 12-04 (Herdr lag): a setShared redraws every Flockbook copy, so the lock and last-ran time never go there.
  eq("lock: neither the lock nor the last-ran time is written to shared state", ["flockbook.about.busy", "flockbook.about.at"].filter((k) => k in w.st.data), []);
  eq("lock: the last-ran time is kept in quiet.js", w.q.data["flockbook.about.at"], now);
}
{
  const w = await world({ screens: { t1: screen("WORK") }, onRead: async (_a, _st, q) => { q.quietSet("flockbook.about.busy", { at: now, token: "thief" }); } });
  await w.ai.aboutTick({ soon: true });
  eq("lock: taken over during the read → no call", w.calls, []);
  eq("lock: the other copy's lock kept", w.q.data["flockbook.about.busy"]?.token, "thief");
}
{
  const w = await world({ screens: { t1: screen("WORK") }, onRead: async () => { now += 101_000; } });
  await w.ai.aboutTick({ soon: true });
  eq("lock: read crossed the deadline → no call", w.calls, []);
  eq("lock: own lock released", w.q.data["flockbook.about.busy"] ?? null, null);
}
{
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = await world({ screens: { t1: screen("WORK") }, onRead: async () => { await gate; } });
  const a = w.ai.aboutTick({ soon: true });
  await w.ai.aboutTick({ soon: true });   // the 2 s timer firing while the first runs
  release(); await a;
  eq("lock: overlapping ticks → one call", w.calls, ["WORK"]);
}
{
  const w = await world();
  eq("lockFree: none", w.ai.lockFree(null, now), true);
  eq("lockFree: fresh", w.ai.lockFree({ at: now - 5000, token: "x" }, now), false);
  eq("lockFree: legacy fresh", w.ai.lockFree(now - 5000, now), false);
  eq("lockFree: expired", w.ai.lockFree({ at: now - 150_000, token: "x" }, now), true);
}

// 3. Rewrite on a tab the tick can't serve (another machine, a helper agent): dropped with a plain reason.
{
  // Real where.js: aboutSupported now asks machineOf (the stub's answers made every address this computer's).
  const w = await world({ realWhere: true, tabs: [{ address: "box/t7", title: "Remote" }, { address: "t9", title: "Helper" }], terms: [{ address: "t9", parent: "t1" }],
    screens: { "box/t7": screen("WORK"), t9: screen("WORK") }, store: { "flockbook.about.redo": { "box/t7": now - 10, t9: now - 10 } } });
  await w.ai.aboutTick({ soon: true });
  eq("unsupported: no call", w.calls, []);
  eq("unsupported: rewrite request dropped", w.st.data["flockbook.about.redo"] ?? {}, {});
  eq("unsupported: reason shown", /this computer/.test(w.st.data["flockbook.about"]?.["box/t7"]?.error ?? ""), true);
  eq("aboutSupported", [w.ai.aboutSupported("t1"), w.ai.aboutSupported("box/t7"), w.ai.aboutSupported("t9"), w.ai.aboutSupported(null)], [true, false, false, false]);
}

// #26. On the Windows PC, tabs in WSL ("wsl/t3") are this computer's own when claude_machine is "wsl": the tick must write
// their About line (it dropped every address with a "/"), keyed by the address, with Claude run in WSL. Another machine's
// tabs stay out (the #11 away-lines code serves them).
{
  const execOn = [];
  const w = await world({ realWhere: true, tabs: [{ address: "wsl/t3", title: "In WSL" }, { address: "box/t7", title: "Remote" }, { address: "t1", title: "Plain" }],
    screens: { "wsl/t3": screen("WORK"), "box/t7": screen("WORK"), t1: screen("WORK") },
    settings: { claude_machine: "wsl" },
    store: { "flockbook.homes": { wsl: { home: "/home/u", at: now }, box: { home: "/home/u", at: now } } },
    extra: { window: () => ({ platform: "windows" }), machines: () => [{ name: "wsl", layout: "ready" }, { name: "box", layout: "ready" }],
      exec: async (cmd, args, o) => { execOn.push(o?.on ?? null); return { code: 0, stdout: "Line: Shoppers read the cart offline (#1838).\nMore: In review." }; },
      readTextFile: async () => null } });
  eq("wsl about: aboutSupported", [w.ai.aboutSupported("wsl/t3"), w.ai.aboutSupported("box/t7"), w.ai.aboutSupported("t1")], [true, false, true]);
  await w.ai.aboutTick({ soon: true });
  eq("wsl about: Claude runs in WSL for the WSL tab and the plain tab only", execOn.filter((x) => x), ["wsl", "wsl"]);
  eq("wsl about: line written under the wsl address", [w.ai.aboutOf("wsl/t3"), w.st.data["flockbook.about"]?.["wsl/t3"]?.account], ["Shoppers read the cart offline (#1838).", "WORK"]);
  eq("wsl about: account learnt for the wsl address", w.st.data["flockbook.ai.accounts"]?.["wsl/t3"], "WORK");
  eq("wsl about: nothing for another machine's tab here", w.st.data["flockbook.about"]?.["box/t7"] ?? null, null);
}
{
  // Not on Windows (or no claude_machine): a "wsl/…" address is just another machine's.
  const w = await world({ realWhere: true, settings: { claude_machine: "wsl" }, extra: { machines: () => [{ name: "wsl", layout: "ready" }] } });
  eq("wsl about: on a Mac a machine's address stays unsupported", w.ai.aboutSupported("wsl/t3"), false);
}

// #11. The PC's card for a tab on the Mac had no ⓘ: the Mac's own About/Now lines are read from its shared state.
{
  const mac = JSON.stringify({ "flockbook.about": { t9f: { text: "Gives clearer follow-up choices.", more: "M.", wroteAt: now - 60_000, wroteTitle: "Remote", account: "WORK", triedAt: now } },
    "flockbook.now": { t9f: { now: "Running the tests", steps: ["Read the plan"], helpers: [] } } });
  const reads = [];
  let macText = mac;
  const w = await world({ realWhere: true, tabs: [{ address: "mac/t9f", title: "Remote" }, { address: "box/t2", title: "No Flockbook" }],
    screens: { "mac/t9f": screen("WORK"), "box/t2": screen("WORK") },
    extra: { machines: () => [{ name: "mac", layout: "ready" }, { name: "box", layout: "ready" }],
      readTextFile: async (p, o) => { reads.push(`${o?.on}:${p}`); if (o?.on !== "mac") return null; if (macText == null) throw new Error("ssh down"); return macText; } },
    // A Rewrite once asked for the Mac tab here left an error-only line of this computer's own: it must not hide the Mac's.
    store: { "flockbook.homes": { mac: { home: "/Users/me", at: now }, box: { home: "/home/u", at: now } }, "flockbook.about": { "mac/t9f": { triedAt: now, error: "x" } } } });
  await w.ai.aboutTick({ soon: true });
  eq("away: no model call for tabs on other machines", w.calls, []);
  eq("away: one file read per machine", reads, ["mac:/Users/me/.config/herdr-app/shared.json", "box:/home/u/.config/herdr-app/shared.json"]);
  eq("away: About line the Mac wrote", [w.ai.aboutOf("mac/t9f"), w.ai.aboutMore("mac/t9f"), w.ai.aboutEntry("mac/t9f")?.from], ["Gives clearer follow-up choices.", "M.", "mac"]);
  eq("away: Now line the Mac wrote", w.st.data["flockbook.about.away"]?.["mac/t9f"]?.now, { now: "Running the tests", steps: ["Read the plan"], helpers: [] });
  eq("away: none from a machine without Flockbook", w.ai.aboutOf("box/t2"), null);
  // The next tick: the Mac can't be read → its last lines stay; the machine without Flockbook isn't asked again yet.
  now += 61_000; macText = null; reads.length = 0;
  await w.ai.aboutTick({ soon: true });
  eq("away: failed read keeps the last line", w.ai.aboutOf("mac/t9f"), "Gives clearer follow-up choices.");
  eq("away: a miss is not re-read within 10 min", reads, ["mac:/Users/me/.config/herdr-app/shared.json"]);
  // The Mac's line is gone there (the tab finished long ago and its line was dropped) → gone here too.
  now += 61_000; macText = JSON.stringify({ "flockbook.about": {} });
  await w.ai.aboutTick({ soon: true });
  eq("away: a line removed there leaves", w.ai.aboutOf("mac/t9f"), null);
  // Review fixes: a cut-off (unparsable) file backs off like a missing one; the last lines go 30 min after the last good
  // read; About lines off here hides them (the tick stops reading).
  macText = mac; now += 61_000; await w.ai.aboutTick({ soon: true });
  macText = "{cut off"; now += 61_000; reads.length = 0; await w.ai.aboutTick({ soon: true });
  now += 61_000; await w.ai.aboutTick({ soon: true });
  eq("away: an unparsable file is not re-read next tick", reads, ["mac:/Users/me/.config/herdr-app/shared.json"]);
  eq("away: lines kept within 30 min of the last good read", w.ai.aboutOf("mac/t9f"), "Gives clearer follow-up choices.");
  macText = null; now += 31 * 60_000; await w.ai.aboutTick({ soon: true });
  macText = undefined; now += 61_000; await w.ai.aboutTick({ soon: true });
  eq("away: lines leave 30 min after the last good read", w.ai.aboutOf("mac/t9f"), null);
  macText = mac; now += 11 * 60_000; await w.ai.aboutTick({ soon: true });
  eq("away: back after the miss wait", w.ai.aboutOf("mac/t9f"), "Gives clearer follow-up choices.");
  w.setSetting("about_line", "off");
  eq("away: About lines off here → none shown", w.ai.aboutOf("mac/t9f"), null);
  eq("pickAway: unreadable text → null", w.ai.pickAway("mac", "{oops", ["mac/t9f"]), null);
  eq("pickAway: keyed by the address here", w.ai.pickAway("mac", mac, ["mac/t9f"])?.["mac/t9f"]?.about?.text, "Gives clearer follow-up choices.");
}

// 4. A second Rewrite asked while the first runs is kept and served next.
{
  let once = true;
  const w = await world({ screens: { t1: screen("WORK") }, onExec: (_acct, _st, ai) => { if (once) { once = false; now += 5; ai.requestRewrite("t1"); } return { code: 0, stdout: "Line: A.\nMore: B." }; } });
  w.ai.requestRewrite("t1");
  await w.ai.aboutTick({ soon: true });
  eq("second rewrite: still queued after the first", Boolean(w.st.data["flockbook.about.redo"]?.t1), true);
  await w.ai.aboutTick({ soon: true });
  eq("second rewrite: served next", w.calls, ["WORK", "WORK"]);
  eq("second rewrite: then cleared", w.st.data["flockbook.about.redo"]?.t1 ?? null, null);
  const g1 = (w.ai.requestRewrite("t1"), w.st.data["flockbook.about.redo"].t1);
  w.ai.requestRewrite("t1");
  eq("requestRewrite: each request is newer", w.st.data["flockbook.about.redo"].t1 > g1, true);
}

// 5. A late success lifts only a pause older than its own start.
{
  const w = await world({ screens: { t1: screen("WORK") }, store: { "flockbook.ai.cool": { WORK: { until: now - 1, at: now - 3600_000, kind: "quota" } } } });
  await w.ai.aboutTick({ soon: true });
  eq("pause: expired older pause lifted by a success", w.st.data["flockbook.ai.cool"]?.WORK ?? null, null);
}
{
  const w = await world({ onExec: (_a, st) => { now += 1000; st.setShared("flockbook.ai.cool", { WORK: { until: now + 3600_000, at: now, kind: "quota" } }); return { code: 0, stdout: "ok" }; } });
  const r = await w.ai.askHaiku("s", "p", 1000, "WORK", "summary");
  eq("pause: call succeeded", r.text, "ok");
  eq("pause: newer pause kept", Boolean(w.st.data["flockbook.ai.cool"]?.WORK), true);
}

// 6. Owner 11-15 (PC, "the summaries still aren't working"): after a sign-in failure the account rested an hour and
// Summarize / Again / Rewrite answered from the pause without calling — so signing in again changed nothing for up to
// an hour. A sign-in pause lets a call the owner ASKED for through (one try; a success lifts the pause, a failure renews
// it); the automatic About lines keep resting. Out of usage still rests every call until its reset. The message names
// the account's own sign-in command (its config folder) and that a retry works once signed in.
const ENVK = ["CLAUDE", "CONFIG", "DIR"].join("_"), CLI = ["cl", "aude"].join("");
const LOGIN = (dir) => `${dir ? `${ENVK}=${dir} ` : ""}${CLI} auth login`;
const AUTH = (at = now - 1000) => ({ WORK: { until: now + 3600_000, at, kind: "auth", message: "cannot be renewed" } });
{
  const w = await world({ store: { "flockbook.ai.cool": AUTH() } });
  const r = await w.ai.askHaiku("s", "p", 1000, "WORK", "summary");
  eq("sign-in pause: Summarize still calls", [w.calls, r.text?.startsWith("Line:")], [["WORK"], true]);
  eq("sign-in pause: a success lifts it", w.st.data["flockbook.ai.cool"]?.WORK ?? null, null);
}
{
  const w = await world({ store: { "flockbook.ai.cool": AUTH() } });
  const r = await w.ai.askHaiku("s", "p", 1000, "WORK", "about");
  eq("sign-in pause: the automatic About line still rests", [w.calls, r.paused], [[], true]);
}
{
  const w = await world({ store: { "flockbook.ai.cool": { WORK: { until: now + 3600_000, at: now - 1000, kind: "quota" } } } });
  const r = await w.ai.askHaiku("s", "p", 1000, "WORK", "summary");
  eq("usage pause: Summarize still rests (nothing to gain before the reset)", [w.calls, r.kind], [[], "quota"]);
}
{
  const fails = { code: 1, stdout: "Failed to authenticate: this login reached its time limit and cannot be renewed. Run the auth login command to sign in again" };
  const w = await world({ store: { "flockbook.ai.cool": AUTH(now - 60_000) }, onExec: () => fails });
  const r = await w.ai.askHaiku("s", "p", 1000, "WORK", "summary");
  eq("sign-in pause: a failed retry renews the pause", [w.calls, w.st.data["flockbook.ai.cool"]?.WORK?.at], [["WORK"], now]);
  eq("sign-in words: the account's own command, on this computer, then try again", r.error,
    `Work account (WORK) needs signing in again on this computer: run ${LOGIN(WORK_DIR)}, then try again.`);
  const p = await w.ai.askHaiku("s", "p", 1000, "WORK", "about");
  eq("sign-in words: the paused answer says the same", p.error, r.error);
}
{
  const w = await world({ screens: { t1: screen("WORK") }, store: { "flockbook.ai.cool": AUTH(), "flockbook.ai.accounts": { t1: "WORK" } } });
  w.ai.requestRewrite("t1");
  await w.ai.aboutTick({ soon: true });
  eq("sign-in pause: Rewrite (asked for) calls", w.calls, ["WORK"]);
  eq("sign-in pause: its success lifts the pause", w.st.data["flockbook.ai.cool"]?.WORK ?? null, null);
}
{
  const w = await world({ screens: { t1: screen("WORK") }, store: { "flockbook.ai.cool": AUTH(), "flockbook.ai.accounts": { t1: "WORK" } } });
  await w.ai.aboutTick({ soon: true });
  eq("sign-in pause: the automatic tick does not call", w.calls, []);
}

// Summarize: the account from the screen it sends; the remembered one never routes.
{
  const w = await world({ screens: { t1: "⏺ Bash(ls)\n  Do you want to proceed?" }, store: { "flockbook.ai.accounts": { t1: "WORK" } } });
  const sum = await loadMod("summary.js", { herdr: { ...w.herdr, props: () => ({ address: "t1" }), theme: () => ({}) }, "./ai.js": w.ai, "./state.js": { sessionTopic: (a) => a.title, setNameReader: () => {}, agentName: () => "x", icon: () => "" } });
  const v = new sum.SummaryView(null);
  await v.ask({ notify() {} });
  eq("summary: no status line → nothing sent", w.calls, []);
  eq("summary: says why", /Couldn't tell which Claude account/.test(v.error ?? ""), true);
  w.herdr.hc = async () => ({ code: 0, stdout: screen("HOME") });
}
{
  const w = await world({ screens: { t1: screen("HOME") }, store: { "flockbook.ai.accounts": { t1: "WORK" } } });
  const sum = await loadMod("summary.js", { herdr: { ...w.herdr, props: () => ({ address: "t1" }), theme: () => ({}) }, "./ai.js": w.ai, "./state.js": { sessionTopic: (a) => a.title, setNameReader: () => {}, agentName: () => "x", icon: () => "" } });
  const v = new sum.SummaryView(null);
  await v.ask({ notify() {} });
  eq("summary: sent as the screen's account (HOME), not the cache (WORK)", w.calls, ["HOME"]);
}
// s13 Codex R1 P2: tabs on an account at its daily cap must not eat every screen read, tick after tick.
{
  const tabs = ["t1", "t2", "t3", "t4", "t5", "t6", "t7"].map((address) => ({ address, title: `Tab ${address}` }));
  const screens = Object.fromEntries(tabs.map((t) => [t.address, screen(t.address === "t7" ? "HOME" : "WORK")]));
  const w = await world({ tabs, screens, settings: { about_cap: "100" } });
  w.st.setShared("flockbook.ai.calls", { day: w.ai.callsToday().day, WORK: { about: 100 } });
  await w.ai.aboutTick({ soon: true });
  now += 61_000;
  await w.ai.aboutTick({ soon: true });
  eq("cap: a capped account's tabs don't starve the other account (HOME served by the 2nd tick)", w.calls, ["HOME"]);
}
// s13 Codex R1 P2: pausing automatic lines mid-tick stops the tick's later automatic calls; Rewrites go on.
{
  const w = await world({ tabs: [{ address: "t1", title: "One" }, { address: "t2", title: "Two" }], screens: { t1: screen("WORK"), t2: screen("WORK") },
    onExec: (acct, st, ai) => { ai.pauseAutoUntilTomorrow(); return { code: 0, stdout: "Line: Something.\nMore: x" }; } });
  await w.ai.aboutTick({ soon: true });
  eq("pause mid-tick: no further automatic call", w.calls, ["WORK"]);
}
{
  const w = await world({ tabs: [{ address: "t1", title: "One" }, { address: "t2", title: "Two" }], screens: { t1: screen("WORK"), t2: screen("WORK") },
    store: { "flockbook.about.redo": { t1: 1, t2: 1 } },
    onExec: (acct, st, ai) => { ai.pauseAutoUntilTomorrow(); return { code: 0, stdout: "Line: Something.\nMore: x" }; } });
  await w.ai.aboutTick({ soon: true });
  eq("pause mid-tick: Rewrites asked for still run", w.calls, ["WORK", "WORK"]);
}
// Accounts setting (plus build): one account, none, and a remembered account that is no longer set.
{
  const w = await world({ accounts: [{ mark: "WORK", name: "Work account", config_dir: WORK_DIR }], screens: { t1: "⏺ Bash(ls)\n  no status line here" } });
  await w.ai.aboutTick({ soon: true });
  eq("one account: sent without a status line, as that account", w.calls, ["WORK"]);
  eq("one account: remembered for display", w.st.data["flockbook.ai.accounts"].t1, "WORK");
  eq("one account: its config folder is expanded", w.argvs[0][1][0], CFG_ENV + "=/Users/you/" + WORK_DIR.slice(2));
}
{
  const w = await world({ accounts: null, screens: { t1: "⏺ Working\n  no status line here" } });
  await w.ai.aboutTick({ soon: true });
  eq("no accounts: the default account sends, default config folder", w.calls, ["HOME"]);
  eq("no accounts: remembered as default", w.st.data["flockbook.ai.accounts"].t1, "default");
  eq("no accounts: its name", w.ai.accountName("default"), "Your Claude account");
}
{
  const w = await world({ accounts: null, settings: { claude_path: "/opt/tools/claude" }, screens: { t1: "⏺ Working" } });
  await w.ai.aboutTick({ soon: true });
  eq("claude_path: the program is run by that path", w.argvs[0][1].includes("/opt/tools/claude"), true);
  eq("claude_path: no PATH search added", w.argvs[0][1].some((a) => a.startsWith("PATH=")), false);
}
{
  const w = await world({ accounts: null, screens: { t1: "⏺ Working" } });
  await w.ai.aboutTick({ soon: true });
  eq("no claude_path: env PATH carries the usual folders", w.argvs[0][1].some((a) => a.startsWith("PATH=/Users/you/.local/bin:")), true);
}
{
  const w = await world({ screens: {} });
  const r = await w.ai.askHaiku("s", "p", 1000, "GONE", "summary");
  eq("askHaiku: an id the accounts setting no longer has → unknown-account", r.kind, "unknown-account");
  eq("askHaiku: nothing run", w.calls, []);
}
{
  const w = await world({ screens: {} });
  const r = await w.ai.askHaiku("s", "p", 1000, "HOME", "summary");
  eq("askHaiku: personal account runs with the config folder cleared", [r.text.length > 0, w.argvs[0][1].slice(0, 2)], [true, ["-u", CFG_ENV]]);
}

// Wiring: the 2 s Rewrite timer uses the tick's lock test; Rewrite is offered only where the tick can serve it.
{
  const fs = await import("node:fs");
  const top = fs.readFileSync(MOD + "top.js", "utf8"), menu = fs.readFileSync(MOD + "menu.js", "utf8"), hover = fs.readFileSync(MOD + "hover.js", "utf8");
  eq("top.js: 2 s timer uses lockFree", /every\(2000[^\n]*lockFree\(quietGet\(KEY_BUSY\), Date\.now\(\)\)/.test(top), true);
  eq("menu.js: Rewrite row only when aboutSupported", /agent && aboutSupported\(agent\.address\) \? \{ label: "Rewrite About line"/.test(menu), true);
  eq("hover.js: Rewrite link only when aboutSupported", /!busy && aboutSupported\(addr\)/.test(hover), true);
}
process.exit(bad ? 1 : 0);
