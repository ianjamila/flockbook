// s41 (owner 11-16: "when adding a new terminal … what account for claude since i have 2 accounts"): Herdr's + menu
// names a new tab after the menu entry, so a tab started from "Claude Code (Work)" (programs.json launcher) is named
// that. Like a tab named just "Claude Code", it counts as nobody-named: its label follows the session's topic.
// Run: node test-launch-name.mjs
import { MOD } from "./paths.mjs";
import fs from "node:fs";
const st = fs.readFileSync(MOD + "state.js", "utf8");
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < 0) throw new Error(`missing ${a}`); return s.slice(i, j); };
const body = cut(st, "export function agentName", "// Claude Code's own working")
  + "\n" + cut(st, "export function autoNamed", "// Double-click on a tab");
const { agentName, autoNamed, setNameReader } = new Function("sessionTitle", "tabAgents",
  body.replaceAll("export ", "") + "; return { agentName, autoNamed, setNameReader };")((a) => a.title ?? null, () => []);

let bad = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? "PASS" : "FAIL", name, ok ? "" : `→ ${JSON.stringify(got)} want ${JSON.stringify(want)}`); };

const a = (tab_name, title = "Fix login bug") => ({ tab_name, title, program: { name: "Claude Code" } });
eq("program name: follows the topic", agentName(a("Claude Code")), "Fix login bug");
eq("launcher variant (Work): follows the topic", agentName(a("Claude Code (Work)")), "Fix login bug");
eq("launcher variant (Personal): follows the topic", agentName(a("Claude Code (Personal)")), "Fix login bug");
eq("a name someone gave stays", agentName(a("201 report")), "201 report");
eq("another program's variant stays", agentName(a("Codex (Work)")), "Codex (Work)");
eq("nested brackets are a real name", agentName(a("Claude Code (Work (old))")), "Claude Code (Work (old))");
eq("trailing words after the variant are a real name", agentName(a("Claude Code (Work) notes")), "Claude Code (Work) notes");

const tab = (name) => ({ named: true, name });
const ag = { program: { name: "Claude Code" } };
eq("autoNamed: program name", autoNamed(tab("Claude Code"), ag), true);
eq("autoNamed: launcher variant", autoNamed(tab("Claude Code (Work)"), ag), true);
eq("autoNamed: real name", autoNamed(tab("201 report"), ag), false);
eq("autoNamed: unnamed", autoNamed({ named: false, name: "1" }, ag), true);
// Owner 12-04 (item 8): the session's AI name stands in for the title, the title's own symbols kept in front (the
// sub-statuses read them); none (stale or About lines off): the title as before; a name someone gave still wins.
setNameReader((x) => x.ai ?? null);
eq("AI name replaces the title", agentName({ ...a("Claude Code", "Fix login bug"), ai: "#12 Login fix" }), "#12 Login fix");
eq("title symbols stay in front", agentName({ ...a("Claude Code", "🔍 ✅ Fix login bug"), ai: "#12 Login fix" }), "🔍 ✅ #12 Login fix");
eq("no AI name: the title", agentName(a("Claude Code (Work)", "Fix login bug")), "Fix login bug");
eq("a given name beats the AI name", agentName({ ...a("201 report"), ai: "#12 Login fix" }), "201 report");
setNameReader(() => null);
// 12-13: "tab N" was saved as a real name and re-applied on every restart, so 12 tabs showed "tab N" instead of
// their session's title. A placeholder follows the topic; a bare number other than its place stays a chosen name.
eq("tab N placeholder: follows the topic", agentName(a("tab 14")), "Fix login bug");
eq("autoNamed: tab N placeholder", autoNamed(tab("Tab 2"), ag), true);
eq("a name with tab in it stays", agentName(a("tab 2 notes")), "tab 2 notes");

process.exit(bad ? 1 : 0);
