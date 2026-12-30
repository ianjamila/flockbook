// The tab menu's hand-off rows (owner 12-03): "Copy prompt" and "Clear & re-enter" (12-15: no "Copy full prompt") for a tab whose last
// reply gave a hand-off (asks.js handoffOf), without opening the tab. The popup closes at the click, so the rows run as
// "flockbook.handoff-…:<terminal>" commands in the top bar (as "Move to …" does), whose task cx can write the clipboard.
// The reads and the run are the Overview hand-off cards' own (handoff-read.js, reenter-run.js): one run per tab, shared
// with the Finished screen, the Overview and the chat, and the helper checks the tab before any key goes.
import { notify } from "herdr";
import { readHandoff } from "./handoff-read.js";
import * as sidecar from "./sidecar.js";
import { begin, reenter, canReenterRead, isRunning, canPaste, pastePrompt, logRun } from "./reenter-run.js";
import { reenterRuns } from "./state.js";

// How the prompt is read, the run typed and the helper asked (tests replace them).
export const io = { reader: readHandoff, reenterer: sidecar.reenter, has: sidecar.hasCommand };

export const COMMANDS = { "handoff-copy": copyPrompt, "handoff-reenter": reenterFromMenu, "handoff-paste": pastePrompt };

// The rows, for tabItems: none unless the tab's last reply gave a hand-off; no "Clear & re-enter" while a run is on. A tab
// whose run cleared it without typing the prompt has "Paste prompt" alone (its last reply is gone).
export function handoffItems(address, on) {
  if (address && canPaste(reenterRuns.get(address))) return [{ label: "Paste prompt", act: "handoff", args: { cmd: "handoff-paste", address } }];
  if (!address || !on) return [];
  return [
    { label: "Copy prompt", act: "handoff", args: { cmd: "handoff-copy", address } },
    isRunning(address) ? null : { label: "Clear & re-enter", act: "handoff", args: { cmd: "handoff-reenter", address } },
  ].filter(Boolean);
}

// "handoff-copy:<terminal>" etc. → the action, in a task of the top bar's (the read takes a helper call). False: not one of these.
export function handoffCommand(c, cx) {
  if (typeof c !== "string") return false;
  const at = c.indexOf(":");
  const f = at > 0 ? COMMANDS[c.slice(0, at)] : null;
  const address = at > 0 ? c.slice(at + 1) : "";
  if (!f || !address) return false;
  if (typeof cx?.spawn === "function") cx.spawn((cx2) => f(typeof cx2?.write_to_clipboard === "function" ? cx2 : cx, address));
  else f(cx, address);
  return true;
}

const noClip = (cx, what) => {
  if (typeof cx?.write_to_clipboard === "function") return false;
  notify({ title: `Couldn't ${what}: no clipboard here. Open the tab and use its Copy buttons.`, level: "warning", timeout: 3000 });
  return true;
};
// A run that typed keys: the tab shows its new conversation, so a re-read finds no prompt; the run's own one is used (#5).
const typedRun = (address) => { const run = reenterRuns.get(address); return run?.state === "done" && run.keys !== "none" && run.prompt ? run : null; };

export async function copyPrompt(cx, address) {
  if (noClip(cx, "copy")) return;
  let prompt = typedRun(address)?.prompt ?? null, problem = null;
  if (!prompt) {
    try { ({ prompt, problem } = await io.reader(address)); } catch (e) { problem = String(e?.message ?? e); }
  }
  if (!prompt) { notify({ title: problem ? `Couldn't read its chat: ${problem}` : "No re-entry prompt in its last reply. Open the tab to see it.", level: "warning", timeout: 4000 }); return; }
  cx.write_to_clipboard(prompt);
  notify({ title: "Re-entry prompt copied to the clipboard", level: "info", timeout: 2000 });
}

// Clear & re-enter: the prompt is read at the click (the menu shows none), then the shared run reads it again and types
// only if it is still the same prompt in the same log; the helper checks the tab first (reenter-run.js).
export async function reenterFromMenu(cx, address) {
  if (isRunning(address)) return;
  if (noClip(cx, "re-enter")) return;
  let has = null, r;
  try { has = Boolean(await io.has("reenter")); } catch { has = null; }
  try { r = await io.reader(address); } catch (e) { r = { prompt: null, problem: String(e?.message ?? e) }; }
  if (!r?.prompt) {
    void logRun({ tab: address, what: "reenter", result: "no_prompt", keys: "none", message: r?.problem ? String(r.problem) : null });
    notify({ title: r?.problem ? `Couldn't read its chat: ${r.problem}` : "No re-entry prompt in its last reply. Open the tab to see it.", level: "warning", timeout: 4000 });
    return;
  }
  if (!canReenterRead(r, reenterRuns.get(address), has)) {
    const why = has !== true ? "the helper here can't re-enter tabs" : r.seen?.agent !== "claude" ? "it isn't a Claude tab" : !r.seen?.path ? "its chat log isn't known" : "this prompt was already typed";
    void logRun({ tab: address, what: "reenter", result: "not_possible", keys: "none", message: why });
    notify({ title: `Couldn't clear & re-enter: ${why}. Use Copy prompt and paste it after /clear.`, level: "warning", timeout: 5000 });
    return;
  }
  const started = begin(address, r);
  if (!started) return;
  await reenter(cx, address, started, cx, { reader: (a) => io.reader(a), reenterer: (...args) => io.reenterer(...args) });
}
