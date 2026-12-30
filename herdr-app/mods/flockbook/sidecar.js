// Calls the sidecar (docs/protocol.md): one command per exec, JSON Lines back.
import { exec, appHome, readTextFile, writeTextFile, window } from "herdr";

export const PROTOCOL = 1;
// Windows runs flockbook-modfeed.exe (owner 11-14: the PC's Herdr app).
const onWindows = () => { try { return window()?.platform === "windows"; } catch { return false; } };
export const sidecarPath = () => `${appHome()}/flockbook/bin/flockbook-modfeed${onWindows() ? ".exe" : ""}`;
export const cachePath = () => `${appHome()}/flockbook/cache.json`;

// Splits an answer into its header, end, error and the lines between. Unknown types stay in `lines`.
export function parseAnswer(stdout) {
  const out = { header: null, end: null, error: null, lines: [] };
  for (const raw of String(stdout || "").split("\n")) {
    if (!raw.trim()) continue;
    let o; try { o = JSON.parse(raw); } catch { continue; }
    if (o.type === "header") out.header = o;
    else if (o.type === "end") out.end = o;
    else if (o.type === "error") out.error = o;
    else out.lines.push(o);
  }
  return out;
}

// Runs one command. Always resolves: a broken or missing sidecar comes back as `error`.
// Every call names this app's home (--home), so the helper follows the same flockbook/config.json. It goes
// last, and the helper reads the last --home, so a text that says "--home" is not taken for it.
export async function call(cmd, args = []) {
  const argv = [cmd, ...args, "--home", appHome()];
  let r;
  try { r = await exec(sidecarPath(), argv); }
  catch (e) { return { header: null, end: null, lines: [], error: { code: "no-sidecar", message: `The Flockbook sidecar could not start (${e}).` } }; }
  const a = parseAnswer(r && r.stdout);
  if (!a.header || !a.end) {
    const why = (r && (r.stderr || "").trim()) || `exit ${r ? r.code : "?"}`;
    a.error = a.error || { code: r && r.code === 127 ? "no-sidecar" : "sidecar", message: `The Flockbook sidecar did not answer: ${why}` };
    return a;
  }
  if (a.header.protocol !== PROTOCOL) {
    a.error = { code: "protocol", message: `The sidecar speaks protocol ${a.header.protocol}; this mod needs ${PROTOCOL}. Update both together.` };
  }
  return a;
}

// The commands this sidecar has (its `version` line), kept once known. A failed ask is asked again next time.
// Older helpers have fewer: the mod hides what a missing command would do. Only an answer is kept, never the ask itself
// (owner 12-30): a screen that closed while it asked left an ask that never ended, and every other screen waited on it.
let known = null;
export async function hasCommand(name) {
  if (!known) {
    const r = await call("version");
    if (r.error) return false;
    known = new Set(r.lines.find((l) => l.type === "version")?.commands ?? []);
  }
  return known.has(name);
}
// For tests: forget the answer.
export const forgetCommands = () => { known = null; };

// The commands, with the cache file the sidecar keeps.
export const feed = (terminal, cursor) => call("feed", ["--terminal", terminal, "--cache", cachePath(), ...(cursor ? ["--cursor", cursor] : [])]);
export const older = (terminal, before, path) => call("feed", ["--terminal", terminal, "--before", String(before), "--path", path]);
export const status = (terminal) => call("status", ["--terminal", terminal, "--cache", cachePath()]);
// `answers` (the `answer` format, the answers so far): the card's `blocked` also checks the own answers.
export const card = (terminal, all = false, answers = null) => call("card", ["--terminal", terminal, ...(all ? ["--all"] : []),
  ...(answers ? ["--answers", JSON.stringify(answers)] : []), "--cache", cachePath()]);
export const approve = (terminal, request, allow) => call("approve", ["--terminal", terminal, "--request", request, allow ? "--allow" : "--deny", "--cache", cachePath()]);
export const answer = (terminal, request, answers) => call("answer", ["--terminal", terminal, "--request", request, "--answers", JSON.stringify(answers), "--cache", cachePath()]);
// Only after the user pressed Install on the card; `sha256` is the one the card showed.
// `--cache`: the sidecar remembers machines beside it (a platform, a missing helper), and install or remove resets that.
export const installHelper = (machine, sha256) => call("helper", ["install", "--machine", machine, "--sha256", sha256, "--cache", cachePath()]);
export const removeHelper = (machine) => call("helper", ["remove", "--machine", machine, "--cache", cachePath()]);
// A newer Flockbook? `dismiss`: hide that version's line (docs/protocol.md, update).
export const updateCheck = (dismiss = null) => call("update-check", dismiss ? ["--dismiss", dismiss] : []);
// The phone page as a user service: status, on, off (docs/protocol.md, phone).
export const phone = (what) => call("phone", [what]);
// A Claude Code terminal's "/" commands (read from files; nothing goes to the agent).
export const commands = (terminal) => call("commands", ["--terminal", terminal, "--cache", cachePath()]);
export const pasteImage = () => call("paste-image", ["--dir", `${appHome()}/flockbook/paste`]);
// `seen`: the agent kind and the log the chat last showed; the sidecar refuses another agent or conversation.
// `--cache`: the sidecar looks the log up again and writes it there, so the next `feed` reads a new conversation at once.
// `over`: Send anyway over Claude's lone "/word" suggestion (composer.js): the helper where the terminal runs clears
// the box's line only when it shows exactly that word, then sends. Before --text: only that part is read for it.
export const send = (terminal, text, files = [], seen = null, over = null) => call("send", ["--terminal", terminal,
  ...(over ? ["--over-suggestion", over] : []), "--text", text,
  ...files.flatMap((f) => ["--file", f]),
  ...(seen?.agent ? ["--expect-kind", seen.agent] : []), ...(seen?.path ? ["--expect-path", seen.path] : []),
  "--cache", cachePath()]);

// Clear & re-enter (finished.js): the helper where the terminal runs types /clear, waits for the new conversation, checks
// again and types `text`. `seen`: the agent and log the Finished screen showed (only .path is sent: --expect-path).
export const reenter = (terminal, text, seen) => call("reenter", ["--terminal", terminal, "--expect-path", seen.path,
  "--cache", cachePath(), "--text", text]);

// The sidecar's "changed" reply when another agent took the pane: nothing was sent.
export const AGENT_CHANGED = "Another agent is in this pane now. Nothing was sent.";
export const agentChanged = (done) => done?.result === "changed" && /another agent/i.test(done?.message ?? "");

// `send`'s "another agent or conversation": the terminal writes another log than the chat reads. After a /clear the
// process stays, and the sidecar keeps a terminal's log in its cache for 30 s (locate.rs RECHECK_S), so `feed` reads
// the old conversation while `send` (no --cache) finds the new one and refuses every message for that long.
export const conversationChanged = (done) => done?.result === "changed" && /conversation/i.test(done?.message ?? "");
export const NEW_CONVERSATION = "This terminal is in a new conversation now (after a /clear?). The chat shows it now: press Send again.";
export const CONVERSATION_PENDING = "This terminal's conversation changed (a /clear?) and the chat has not caught up yet. Wait a few seconds, then press Send again.";
// Marks the terminal's cached log as checked long ago, so the next `feed` looks for its log again. Only when the
// file did not change meanwhile (the sidecar may be writing it); false when nothing was marked.
export async function recheckLog(terminal) {
  try {
    const text = await readTextFile(cachePath());
    const c = text ? JSON.parse(text) : null;
    const e = c?.entries?.[terminal];
    if (!e) return false;
    e.checked = 0;
    await writeTextFile(cachePath(), JSON.stringify(c), text);
    return true;
  } catch { return false; }
}
