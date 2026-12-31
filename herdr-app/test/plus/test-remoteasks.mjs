// Tabs on another machine (owner 11-14: "Buttons for PC tabs"): asks.js reads their screens too (`hc read pc-wsl/t3`
// reaches the PC through Herdr), so an extra-round or merge ask there gets Needs you's and the chat strip's button, and
// grantAsk sends the words through the helper (the local helper hands a `pc-wsl/t3` send to the PC's). A PC with no
// Flockbook helper yet: the note says to open its chat (the install card is there). Run: node test-remoteasks.mjs
import { loadMod, fakeShared, fakeQuiet } from "./loadmod.mjs";

let bad = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? "PASS" : "FAIL", name, ok ? "" : `→ ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };

const RULE = "─".repeat(60);
const screen = (last, footer = "  you:~/webshop | WORK") => ["❯ do the thing", "⏺ Two fixes applied, recheck done.", `  ${last}`, "",
  "✻ Worked for 2s · done 4:07 PM", RULE, "❯ ", RULE, footer].join("\n");
const ROUND = "🔁 Extra review round needed #99999: round 3 · items abc123 · repo demo-org/demo-repo";
const MERGE = "🔀 Ready to merge #4242 — say \"merge\"";

async function setup({ screens, sendResult = { lines: [{ type: "done", result: "sent" }] }, list, gh = null, feeds = {}, bars = null, wait = null, logs = null }) {
  const st = fakeShared({});
  const reads = [], sent = [], fed = [];
  const herdr = {
    ...st,
    agents: () => list,
    panes: () => [],
    home: () => "/Users/me",
    appHome: () => "/Users/me/.config/herdr-app",
    readTextFile: async () => null,
    writeTextFile: async (file, text) => { if (logs && /asks-slow\.log$/.test(file)) logs.push(text.trim().split("\n").pop()); return null; },
    exec: async (cmd) => (gh && /gh$/.test(cmd) ? gh() : { code: 1, stdout: "", stderr: "" }),
    hc: async (args) => { if (args[0] === "read") { reads.push(args[1]); if (wait) await wait(args[1]); return screens[args[1]] != null ? { code: 0, stdout: screens[args[1]] } : { code: 1, stdout: "" }; } return { code: 1, stdout: "" }; },
  };
  const q = fakeQuiet();
  const m = await loadMod("asks.js", { "./quiet.js": q,
    herdr,
    "./sidecar.js": { send: async (t, words) => { sent.push([t, words]); return sendResult; }, feed: async (t) => { fed.push(t); return feeds[t] ?? { lines: [], error: { code: "x" } }; } },
    "./config.js": { setting: () => "on" },
    ...(bars ? { "./progress.js": { progressStep: bars, keepAddresses: (blocked, asks) => [...blocked, ...Object.keys(asks)] } } : {}),
  });
  return { m, st, q, reads, sent, fed };
}

const agent = (address, status = "idle", title = "Webshop") => ({ address, status, title, app: "claude-code", tab: `tab-${address}`, space: "sp" });

{
  // 12-30: only a finished tab that is scrolled up costs a log read, and a log that cannot be read changes nothing.
  const up = screen("older words").replace("  older words", `  older words${" ".repeat(20)}Jump to bottom (click) ↓`).replace(/✻.*\n/, "");
  const feed = { error: null, lines: [{ type: "log" }, { type: "splice", at: 0 }, { type: "row", k: "user", text: "go" }, { type: "row", k: "assistant", text: "Done.\n\nFull prompt: ~/claude-notes/handoffs/t.md" }] };
  const { m, st, fed } = await setup({ list: [agent("t1"), agent("t2"), agent("t3", "working"), agent("t4")], feeds: { t1: feed, t3: feed },
    screens: { t1: up, t2: screen("All done."), t3: up, t4: up } });
  await m.asksTick();
  eq("scrolled up: only finished, scrolled tabs read their log", fed, ["t1", "t4"]);
  eq("scrolled up: the hand-off is marked", st.data["flockbook.handoff"], { t1: true });
}

{
  const list = [agent("t1"), agent("pc-wsl/t3")];
  const { m, st, reads } = await setup({ list, screens: { t1: screen("All done."), "pc-wsl/t3": screen(ROUND, "  jamil:~/shop | WORK") } });
  await m.asksTick();
  eq("the PC tab's screen is read", reads.includes("pc-wsl/t3"), true);
  eq("its round ask is recorded", st.data["flockbook.asks"]?.["pc-wsl/t3"], { kind: "round", pr: 99999, round: 3 });
  eq("the Mac tab is read as before", reads.includes("t1"), true);
}
{
  const list = [agent("pc-wsl/t4", "idle", "🔀 Shop PR")];
  const { m, st } = await setup({ list, screens: { "pc-wsl/t4": screen(MERGE, "  jamil:~/shop | WORK") } });
  await m.asksTick();
  eq("a PC merge ask is recorded", st.data["flockbook.asks"]?.["pc-wsl/t4"]?.kind, "merge");
  const p = st.data["flockbook.prs"]?.["pc-wsl/t4"];
  eq("its PR is kept, with no folder (the PC's folders aren't on this Mac)", [p?.pr, p?.dir ?? null], [4242, null]);
}
{
  const list = [agent("pc-wsl/t5", "blocked")];
  const { m, reads } = await setup({ list, screens: { "pc-wsl/t5": screen("Waiting.") } });
  await m.asksTick();
  eq("a blocked PC tab is read too (MCP input / Now line)", reads, ["pc-wsl/t5"]);
}
{
  const { m, sent, st } = await setup({ list: [], screens: { "pc-wsl/t3": screen(ROUND) } });
  st.setShared("flockbook.asks", { "pc-wsl/t3": { kind: "round", pr: 99999, round: 3 } });
  const r = await m.grantAsk("pc-wsl/t3", { kind: "round", pr: 99999, round: 3 });
  eq("Extra round on a PC tab: sent through the helper to that address", sent, [["pc-wsl/t3", "extra round"]]);
  eq("sent note", r.sent, true);
}
{
  const missing = { error: { code: "remote_helper_missing", message: "pc-wsl has no Flockbook helper yet, so the chat cannot read its agents." }, lines: [] };
  const { m, sent } = await setup({ list: [], screens: { "pc-wsl/t3": screen(MERGE) }, sendResult: missing });
  const r = await m.grantAsk("pc-wsl/t3", { kind: "merge", pr: 4242 });
  eq("tried once", sent.length, 1);
  eq("no helper on the PC: says to open its chat to install it", [r.sent, r.bad, /pc-wsl/.test(r.text) && /Open its chat/.test(r.text) && /install/i.test(r.text)], [false, true, true]);
}

// 12-30: Finished tabs showed up minutes late: one slow GitHub lookup held every tab's state back and kept the next ticks out.
{
  const HO = "Done; yes, clear.\n\n  Full prompt: ~/claude-notes/handoffs/x.md";
  const list = [agent("t1"), agent("t2", "idle", "🔀 Shop PR")];
  const { m, st, q, reads } = await setup({ list, screens: { t1: screen(HO), t2: screen("#4242 is merged.") }, gh: () => new Promise(() => {}) });
  void m.asksTick();
  await new Promise((r) => setTimeout(r, 30));
  eq("a GitHub lookup that hangs: the hand-off is already there", st.data["flockbook.handoff"]?.t1, true);
  const n = reads.length;
  q.quietSet("flockbook.asks.at", 0);
  void m.asksTick();
  await new Promise((r) => setTimeout(r, 30));
  eq("and the next tick runs", reads.length > n, true);
}

// 12-31: a check took 39 s on a busy Mac, 24 of them after the tabs were read: the progress bars held every mark back.
{
  const HO = "Done; yes, clear.\n\n  Full prompt: ~/claude-notes/handoffs/x.md";
  const rounds = [], ends = [];
  const bars = (busy, keep) => { rounds.push([busy.map((b) => b.address), keep]); return new Promise((r) => ends.push(r)); };
  const { m, st, q, reads } = await setup({ list: [agent("t1"), agent("t2"), agent("t3", "blocked")], screens: { t1: screen(HO), t2: screen(MERGE), t3: screen("Waiting.") }, bars });
  const tick = async () => { q.quietSet("flockbook.asks.at", 0); void m.asksTick(); await new Promise((r) => setTimeout(r, 30)); };
  await tick();
  eq("progress bars that hang: the hand-off is already there", st.data["flockbook.handoff"]?.t1, true);
  eq("and so is the ask", st.data["flockbook.asks"]?.t2?.kind, "merge");
  eq("the bars got the open tabs, and the blocked and asking ones to keep", rounds, [[["t1", "t2"], ["t3", "t2"]]]);
  const n = reads.length;
  await tick();
  eq("the next tick runs", reads.length > n, true);
  eq("but starts no second round of bars beside the first", rounds.length, 1);
  ends[0]();
  await new Promise((r) => setTimeout(r, 30));
  await tick();
  eq("once it is done, the next tick's bars run", rounds.length, 2);
}

// #59 (12-31): the tabs were read one after the other, so one slow tab held all the others back (13 to 15 s on a busy Mac).
{
  const HO = "Done; yes, clear.\n\n  Full prompt: ~/claude-notes/handoffs/x.md";
  const ids = ["t1", "t2", "t3", "t4", "t5", "t6"], open = {};
  let most = 0;
  const wait = (id) => new Promise((r) => { open[id] = r; most = Math.max(most, Object.keys(open).length); });
  const end = async (id) => { const r = open[id]; delete open[id]; r(); await new Promise((f) => setTimeout(f, 5)); };
  const { m, st, reads } = await setup({ list: ids.map((id) => agent(id)), screens: Object.fromEntries(ids.map((id) => [id, screen(HO)])), wait });
  const tick = m.asksTick();
  await new Promise((r) => setTimeout(r, 5));
  eq("three tabs are read at once", reads, ["t1", "t2", "t3"]);
  for (const id of ["t3", "t2", "t4", "t6", "t5"]) await end(id);
  eq("a slow tab does not hold the others back", reads, ids);
  await end("t1");
  await tick;
  eq("never more than three at once", most, 3);
  // Stored in the tabs' own order, whichever read ended first: another order is a change, and every change redraws.
  eq("every mark is there, in the tabs' order", Object.keys(st.data["flockbook.handoff"]), ids);
}

// 12-31: a check that was cut off (its screen closed, or a read that never came back) kept every later check out for 5
// minutes, without a trace: Finished marks and Needs you stood still.
{
  const HO = "Done; yes, clear.\n\n  Full prompt: ~/claude-notes/handoffs/x.md", BUSY = "flockbook.asks.busy";
  const open = {}, logs = [], pause = () => new Promise((r) => setTimeout(r, 10));
  let hang = true;
  const screens = { t1: screen("All done."), t2: screen("All done."), t3: screen("All done."), t4: screen("All done."), t5: screen("All done.") };
  const clock = Date.now;
  Date.now = () => clock() - 600_000;   // the mod was loaded 10 minutes ago: an old lock is not one from before a reload
  const { m, st, q, reads } = await setup({ list: Object.keys(screens).map((id) => agent(id)), screens, logs,
    wait: (id) => (hang && id !== "t1" ? new Promise((r) => { open[id] = r; }) : null) });
  Date.now = clock;
  const tick = () => { q.quietSet("flockbook.asks.at", 0); return m.asksTick(); };
  const age = (ms) => { const l = q.data[BUSY]; l.at -= ms; l.start -= ms; for (const k of Object.keys(l.reading)) l.reading[k] -= ms; };
  const first = tick();
  await pause();
  eq("the lock says which tabs are being read", [Object.keys(q.data[BUSY].reading), q.data[BUSY].read], [["t2", "t3", "t4"], 1]);
  age(50_000);
  await tick();
  eq("quiet for 50 s: the check keeps its lock", reads.length, 4);
  open.t2(); await pause();
  eq("a read that ends is a sign of life", Date.now() - q.data[BUSY].at < 5000, true);
  age(61_000);
  hang = false;
  screens.t1 = screen(HO);
  await tick();
  eq("quiet for over a minute: the next check takes over and stores its marks", st.data["flockbook.handoff"], { t1: true });
  const stuck = logs.map((l) => JSON.parse(l)).find((l) => l.what === "stuck");
  eq("the log says what the lost check was reading", [Object.keys(stuck?.reading ?? {}), stuck?.read, stuck?.tabs, stuck?.quiet_ms >= 61_000], [["t3", "t4", "t5"], 2, 5, true]);
  eq("and the lock is given back", q.data[BUSY] ?? null, null);
  // The lost check's reads come back after all, with the screens as they were: nothing of it may be stored.
  const n = reads.length;
  screens.t1 = screen("All done.");
  q.quietSet(BUSY, { at: Date.now(), start: Date.now(), token: "newer", reading: {}, read: 0, tabs: 5 });
  open.t3(); open.t4(); open.t5();
  await first;
  eq("a lost check that ends late stores nothing", st.data["flockbook.handoff"], { t1: true });
  eq("reads no more tabs", reads.length, n);
  eq("and leaves the newer check's lock alone", [q.data[BUSY]?.token, q.data[BUSY]?.reading], ["newer", {}]);
  eq("its late end is in the log", logs.map((l) => JSON.parse(l).what), ["stuck", "late"]);
}

// 12-31: Herdr ends code that runs about half a second in one go, with no `finally`. All 20 screens worked out after the last
// read ran into that on a busy Mac: the tick was gone, its lock stayed. Each screen is worked out right after its own read.
{
  const looks = {}, text = (id, v) => ({ toString: () => { looks[id] = (looks[id] ?? 0) + 1; return v; } });
  let end;
  const clock = Date.now;
  Date.now = () => clock() - 600_000;
  const screens = { t1: text("t1", screen("Done; yes, clear.\n\n  Full prompt: ~/claude-notes/handoffs/x.md")), t2: text("t2", screen("All done.")) };
  const { m, st, q, reads } = await setup({ list: [agent("t1"), agent("t2")], screens, wait: (id) => (id === "t2" ? new Promise((r) => { end = r; }) : null) });
  Date.now = clock;
  const tick = m.asksTick();
  await new Promise((r) => setTimeout(r, 10));
  const before = looks.t1;
  end(); await tick;
  eq("a screen is worked out after its own read, not after the last one", [before > 0, looks.t1 - before], [true, 0]);
  eq("and its mark is stored with the others", st.data["flockbook.handoff"], { t1: true });
  // A tick ended while it stored: every tab read, nothing more to wait for.
  const n = reads.length, held = (ms) => { q.quietSet("flockbook.asks.at", 0); q.quietSet("flockbook.asks.busy", { at: Date.now() - ms, start: Date.now() - ms, token: "gone", reading: {}, read: 2, tabs: 2 }); };
  held(5000); await m.asksTick();
  eq("all tabs read, quiet for 5 s: it may still be storing", reads.length, n);
  held(11_000); void m.asksTick(); await new Promise((r) => setTimeout(r, 10));
  eq("quiet for over 10 s: the next tick takes over", reads.length > n, true);
}

// #6 (11-28): a reload cut off a running tick and left its lock: no tick ran for 5 minutes, so Needs you kept a fixed
// tab. A lock older than this copy of the module is free at once; one taken after it still keeps other ticks out.
{
  const { m, st, q, reads } = await setup({ list: [agent("t1")], screens: { t1: screen("All done.") } });
  q.quietSet("flockbook.asks.busy", Date.now() - 60_000);   // left by the copy before the reload (old number shape)
  await m.asksTick();
  eq("a lock left from before the reload: the tick runs at once", reads, ["t1"]);
  eq("and its own lock is cleared after", q.data["flockbook.asks.busy"] ?? null, null);
  // Owner 12-04 (Herdr lag): a setShared redraws every Flockbook copy, so the tick lock and last-ran time never go there.
  eq("the tick wrote neither its lock nor its last-ran time to shared state", ["flockbook.asks.busy", "flockbook.asks.at"].filter((k) => k in st.data), []);
}
{
  const { m, q, reads } = await setup({ list: [agent("t1")], screens: { t1: screen("All done.") } });
  q.quietSet("flockbook.asks.busy", { at: Date.now() + 1000, token: "other" });   // a live tick, started after this load
  await m.asksTick();
  eq("a live tick's lock still keeps this copy out", reads, []);
  eq("and is left in place", q.data["flockbook.asks.busy"]?.token, "other");
  eq("a lock older than BUSY_MS is free (cut-off tick, same load)", m.asksLockFree({ at: 0 }, 5 * 60_000, -1), true);
}

console.log(bad ? `${bad} FAILED` : "all passed");
process.exit(bad ? 1 : 0);
