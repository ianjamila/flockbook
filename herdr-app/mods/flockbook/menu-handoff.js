// The tab menu's hand-off rows (owner 12-03): "Copy prompt", "Copy full prompt" and "Clear & re-enter" for a tab whose last
// reply gave a hand-off (asks.js handoffOf), without opening the tab. The popup closes at the click, so the rows run as
// "flockbook.handoff-…:<terminal>" commands in the top bar (as "Move to …" does), whose task cx can write the clipboard.
// The reads and the run are the Overview hand-off cards' own (handoff-read.js, reenter-run.js): one run per tab, shared
// with the Finished screen, the Overview and the chat, and the helper checks the tab before any key goes.
import { notify } from "herdr";
import { readHandoff, readFull } from "./handoff-read.js";
import * as sidecar from "./sidecar.js";
import { begin, reenter, canReenterRead, isRunning } from "./reenter-run.js";
import { reenterRuns } from "./state.js";

// How the prompt is read, the full prompt read, the run typed and the helper asked (tests replace them).
export const io = { reader: readHandoff, fullReader: readFull, reenterer: sidecar.reenter, has: sidecar.hasCommand };

export const COMMANDS = { "handoff-copy": copyPrompt, "handoff-full": copyFull, "handoff-reenter": reenterFromMenu };

// The rows, for tabItems: none unless the tab's last reply gave a hand-off; no "Clear & re-enter" while a run is on.
export function handoffItems(address, on) {
  if (!address || !on) return [];
  return [
    { label: "Copy prompt", act: "handoff", args: { cmd: "handoff-copy", address } },
    { label: "Copy full prompt", act: "handoff", args: { cmd: "handoff-full", address } },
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

export async function copyFull(cx, address) {
  if (noClip(cx, "copy")) return;
  const run = typedRun(address);
  let text = null, problem = null;
  try {
    const h = run ? { prompt: run.prompt, file: run.file ?? null, problem: null } : await io.reader(address);
    if (h.problem) problem = `Couldn't read its chat: ${h.problem}`;
    else if (!h.prompt) problem = "No re-entry prompt in its last reply. Open the tab to see it.";
    else if (!h.file) problem = "Its re-entry prompt names no full-prompt file (~/claude-notes/handoffs/…). Copy prompt copies it.";
    else {
      const r = await io.fullReader(address, h.file);
      if (r.text) text = r.text; else problem = `Couldn't read the full prompt (${h.file}): ${r.problem}`;
    }
  } catch (e) { problem = String(e?.message ?? e); }
  if (!text) { notify({ title: problem, level: "warning", timeout: 5000 }); return; }
  cx.write_to_clipboard(text);
  notify({ title: "Full re-entry prompt copied to the clipboard", level: "info", timeout: 2000 });
}

// Clear & re-enter: the prompt is read at the click (the menu shows none), then the shared run reads it again and types
// only if it is still the same prompt in the same log; the helper checks the tab first (reenter-run.js).
export async function reenterFromMenu(cx, address) {
  if (isRunning(address)) return;
  if (noClip(cx, "re-enter")) return;
  let has = null, r;
  try { has = Boolean(await io.has("reenter")); } catch { has = null; }
  try { r = await io.reader(address); } catch (e) { r = { prompt: null, problem: String(e?.message ?? e) }; }
  if (!r?.prompt) { notify({ title: r?.problem ? `Couldn't read its chat: ${r.problem}` : "No re-entry prompt in its last reply. Open the tab to see it.", level: "warning", timeout: 4000 }); return; }
  if (!canReenterRead(r, reenterRuns.get(address), has)) {
    const why = has !== true ? "the helper here can't re-enter tabs" : r.seen?.agent !== "claude" ? "it isn't a Claude tab" : !r.seen?.path ? "its chat log isn't known" : "this prompt was already typed";
    notify({ title: `Couldn't clear & re-enter: ${why}. Use Copy prompt and paste it after /clear.`, level: "warning", timeout: 5000 });
    return;
  }
  const started = begin(address, r);
  if (!started) return;
  await reenter(cx, address, started, cx, { reader: (a) => io.reader(a), reenterer: (...args) => io.reenterer(...args) });
}
