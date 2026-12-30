// Clear & re-enter, the run itself (owner 11-27/28): shared by the Finished screen, the Overview's hand-off cards and a tab's
// chat. A run is one record per tab in state.js `reenterRuns` (and the tab's lock in `reentering`, which holds the chat's
// Send), so a run started in one place shows as "Re-entering…" in the others and cannot be started twice. Every check and
// key happens in the helper where the tab runs (sidecar.reenter); this file takes the prompt and log the owner was shown,
// reads the reply again, refuses when it changed, calls the helper once and turns its answer into notes.
import { notify, hc, appHome, readTextFile, writeTextFile } from "herdr";
import { reentering, reenterRuns } from "./state.js";
import { emptyFeed, applyFeed } from "./feedstate.js";
import * as sidecar from "./sidecar.js";

// A helper ask that failed (or said no) is asked again after this long.
export const ASK_RETRY_MS = 5000;
// After a run that sent, its record stays this long, then goes.
export const DROP_MS = 5000;

const NO_ANSWER = "No answer from the helper: the tab may have been cleared and the prompt may or may not have gone. Check the tab.";
const SENT = "Re-entered: the new conversation has its prompt.";
export const CHANGED = "The re-entry prompt changed. Check it, then press again.";
export const COPY_FAILED = "Couldn't put the prompt on your clipboard: use Copy again.";
const TAIL_PASTE = "The prompt is on your clipboard: open the tab and paste.";
const TAIL_UNCONFIRMED = "The prompt may already be in the tab. Check it before pasting.";
const ON_CLIPBOARD = "It is on your clipboard.";
const TAIL_CLEAR = "Check the tab shows a new conversation before pasting; if it does not, type /clear first.";

// What the helper's answer means (reenter.rs): its one `done` line (result, message, keys) or its `error` line; a
// `done` line wins, because a helper that answered but lost its end line comes back with both. `keys` says whether a key
// went to the tab: "none" (nothing typed), "yes", "maybe"; a line without it, no line at all, or a helper that was killed
// or never answered counts as "maybe". → { keys, result, lead, tail }: `tail` null when there is nothing to paste.
// The no-answer note and a forward's `maybe` error say what they can: the tab may have been cleared, so the owner is told
// to check that it shows a new conversation before pasting (TAIL_CLEAR), never just to paste.
export function readAnswer(answer) {
  const done = answer?.lines?.find((l) => l?.type === "done");
  const line = done ?? answer?.error ?? null;
  if (!line) return { keys: "maybe", result: "no_answer", lead: NO_ANSWER, tail: TAIL_CLEAR };
  const result = line.result ?? line.code ?? "failed";
  const keys = line.keys === "none" || line.keys === "yes" ? line.keys : "maybe";
  // An error that does not say what was typed (the helper's own failure, a kill by the exec timeout) is no answer.
  if (!done && (line.keys === undefined || line.keys === "maybe")) return { keys: "maybe", result: "no_answer", lead: NO_ANSWER, tail: TAIL_CLEAR };
  const message = String(line.message ?? "").trim();
  if (keys === "none") {
    // Some refusals already say it (cards::refused: "Nothing was sent."): one such sentence is enough.
    const lead = /nothing was (sent|typed)/i.test(message) ? message : message ? `${sentence(message)} Nothing was typed.` : "Nothing was typed.";
    return { keys, result, lead, tail: null };
  }
  if (result === "sent") return { keys, result, lead: SENT, tail: null };
  const tail = result === "prompt_unconfirmed" ? TAIL_UNCONFIRMED
    : result === "clear_unknown" || result === "clear_unconfirmed" ? TAIL_CLEAR : TAIL_PASTE;
  return { keys, result, lead: message || "The tab may have been cleared.", tail };
}

// A lead and its tail as one note: a period between them when the message has no closing punctuation (a forward's
// "pc did not answer in 21 s"), and, for an unconfirmed prompt, that it is on the clipboard (only once it was copied).
const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);
export function joinNote(lead, tail, result) {
  return `${sentence(lead)} ${tail}${result === "prompt_unconfirmed" ? ` ${ON_CLIPBOARD}` : ""}`;
}
// A lead and the clipboard failure, with the same period fix.
export const failNote = (lead) => `${sentence(lead)} ${COPY_FAILED}`;

// Every run leaves one line in <app home>/flockbook/reenter.log (12-30: a prompt was lost and nothing said why): when, the
// tab, the result, whether keys went, how long, the helper's own words. Never the prompt.
const LOG_KEEP = 300;
export const runLog = () => `${appHome()}/flockbook/reenter.log`;
export async function logRun(entry) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  for (let i = 0; i < 2; i++) {   // another tab's run may have written in between: read again, once
    try {
      const was = await readTextFile(runLog()).catch(() => null);
      await writeTextFile(runLog(), [...String(was ?? "").split("\n").filter(Boolean), line].slice(-LOG_KEEP).join("\n") + "\n", was);
      return;
    } catch { /* once more, then without */ }
  }
}

let runs = 0;   // run ids: only the run with the matching id may change or clear its record

export const isRunning = (address) => reenterRuns.get(address)?.state === "running";

// Whether the button shows: the read has a prompt, the agent is Claude, its log path is known, the helper has `reenter`,
// and no run already typed THIS prompt into the tab (also "sent": its row stays 5 s: the pre-clear read is stale, the tab
// shows a new conversation now). A refusal that typed nothing (keys "none") leaves the button, to press again; so does a
// new hand-off (a prompt other than the one the run typed).
export function canReenterRead(r, run, helperHas) {
  const typed = run?.state === "done" && run.keys !== "none" && run.prompt === r?.prompt;
  return Boolean(r?.prompt) && r.seen?.agent === "claude" && Boolean(r.seen?.path) && helperHas === true && !typed;
}

// The prompt of a tab whose run is on or done, for a view that has not read it (the view was rebuilt mid-run).
export function runPrompt(address) {
  const run = reenterRuns.get(address);
  return run ? { prompt: run.prompt, file: null, seen: run.seen ?? null, problem: null } : null;
}

// The click's synchronous part: a run already on in this tab → nothing; else the prompt and log the screen shows (`read`,
// else the run's own) are taken, and the tab's run and its lock (which holds the chat's Send) are set before any await.
// `extra` (owner 12-14, "Clear & re-enter + do all optional"): a line typed after the prompt; the prompt itself is still
// what the reply is checked against.
export const ALL_OPTIONAL = "Also do all the optional items above.";
export function begin(address, read, extra = null) {
  if (isRunning(address)) return null;
  const r = read ?? runPrompt(address);
  if (!r?.prompt || !r.seen?.path) return null;
  const id = ++runs;
  const shown = { prompt: r.prompt, path: r.seen.path, text: extra ? `${r.prompt}\n${extra}` : r.prompt };
  // `file`: the full-prompt file that prompt names, for Copy full once the tab shows its new conversation (#5).
  reenterRuns.set(address, { id, state: "running", prompt: shown.prompt, text: shown.text, extra: extra ?? null, file: r.file ?? null, seen: r.seen, at: Date.now() });
  reentering.add(address);
  return { id, shown, seen: r.seen };
}

// Both end a run's hold on its tab, and only while the run still owns it: `release` also drops the record (nothing
// was typed), `settle` keeps it with its result (the lock goes, the result stays on screen).
export function release(address, id) {
  if (reenterRuns.get(address)?.id !== id) return;
  reenterRuns.delete(address); reentering.delete(address);
}
export function settle(address, id) {
  if (reenterRuns.get(address)?.id === id) reentering.delete(address);
}

// A run that has ended is about the prompt it typed (or refused): when a view reads another prompt for the tab, the record
// goes (its note and its hold on the button with it). Returns whether one was dropped. A run on is never dropped here.
export function dropStale(address, prompt) {
  const run = reenterRuns.get(address);
  if (!run || run.state === "running" || !prompt || run.prompt === prompt) return false;
  reenterRuns.delete(address);
  return true;
}

// 5 s after a run that sent: its record goes (the Finished screen passes its own, which also moves the pick on).
export function dropRun(cx, address, id) {
  if (reenterRuns.get(address)?.id !== id) return;
  reenterRuns.delete(address);
  cx?.notify?.();
}

// The run. `started` is begin()'s result, `clip` a cx that can write to the clipboard. `o`: reader(address) the reply is
// read again with, reenterer(address, prompt, seen) the helper call; optional startRead(address) → token before that
// read, changed(again, token) when the reply changed (the view shows the new read and its note), drop(cx, address, id).
export async function reenter(cx, address, started, clip, o) {
  if (!started) return;
  const { id, shown, seen } = started;
  const own = () => reenterRuns.get(address)?.id === id;
  try {
    // The reply is read again: a prompt or log other than the one the owner is looking at types nothing.
    let again;
    const token = o.startRead?.(address);
    try { again = await o.reader(address); } catch (e) { again = { prompt: null, problem: String(e?.message ?? e) }; }
    if (!again.prompt || again.problem || again.prompt !== shown.prompt || again.seen?.path !== shown.path) {
      release(address, id);   // first: a callback that throws must not leave the run on
      try { o.changed?.(again, token); } catch { /* the view is gone or broken: the notice below still goes */ }
      void logRun({ tab: address, what: "reenter", result: "prompt_changed", keys: "none", message: again.problem ? String(again.problem) : !again.prompt ? "no prompt now" : again.prompt !== shown.prompt ? "another prompt" : "another log" });
      notify({ title: CHANGED, level: "warning", timeout: 4000 });
      return;
    }
    let answer;
    const t0 = Date.now();
    try { answer = await o.reenterer(address, shown.text ?? shown.prompt, seen); } catch { answer = null; }
    const a = readAnswer(answer);
    let text = a.lead, copyFailed = false;
    if (a.tail) {
      // A key may have gone: the prompt goes on the clipboard whatever else happens (the owner pastes it).
      try { clip.write_to_clipboard(shown.text ?? shown.prompt); text = joinNote(a.lead, a.tail, a.result); }
      catch { copyFailed = true; text = failNote(a.lead); }
    }
    const line = (answer?.lines ?? []).find((l) => l?.type === "done") ?? answer?.error ?? null;
    void logRun({ tab: address, what: "reenter", result: a.result, keys: a.keys, ms: Date.now() - t0, helper_ms: answer?.end?.ms ?? null, message: line?.message ?? null });
    if (own()) Object.assign(reenterRuns.get(address), { state: "done", result: a.result, keys: a.keys, message: line?.message ?? null, at: Date.now(), lead: a.lead, tail: a.tail, note: text, bad: a.result !== "sent", copyFailed });
    if (own() && canPaste(reenterRuns.get(address))) notifyLost(address, text);
    else notify({ title: text, level: a.result === "sent" ? "info" : "warning", timeout: a.result === "sent" ? 3000 : 8000 });
    if (a.result === "sent") cx.timer?.after?.(DROP_MS, (cx2) => (o.drop ?? dropRun)(cx2, address, id));
  } finally {
    settle(address, id);
    // Whatever threw above: a record still "running" now would show Re-entering… for ever.
    if (own() && reenterRuns.get(address).state === "running") release(address, id);
    cx.notify?.();
  }
}

// A run that cleared the tab but did not type the prompt (12-30: the tab sat empty and only a short notice said so). Its
// notice stays LOST_MS and a click on it pastes the prompt; the chat, the Finished screen and the tab menu have the same as
// a button. Not for a prompt that may already be there (prompt_unconfirmed, no_answer): it is never typed twice.
const LOST = new Set(["cleared_not_sent", "clear_unknown", "clear_unconfirmed"]);
export const LOST_MS = 600_000;
export const canPaste = (run) => run?.state === "done" && LOST.has(run.result) && Boolean(run.prompt);
const notifyLost = (address, note) => notify({ title: "Tab cleared, prompt not typed. Click to paste it", body: note, level: "warning", timeout: LOST_MS,
  action: { name: `flockbook.handoff-paste:${address}` } });
export const dismissRun = (address) => { if (!isRunning(address)) reenterRuns.delete(address); };

// What Paste prompt asks and types with (tests replace them).
export const pasteIo = { recheck: sidecar.recheckLog, feed: sidecar.feed, screen: (address) => hc(["read", address]), send: sidecar.send };
const OLD = "The tab still shows the old conversation: type /clear there first.";
// Why the prompt must not go into the tab now, or null: only a Claude conversation with nothing said in it yet, by its
// chat (looked up afresh) and by its screen, takes it. { why, path }
async function freshTab(address, oldPath) {
  await pasteIo.recheck(address);
  const f = emptyFeed(address);
  applyFeed(f, await pasteIo.feed(address));
  if (f.error) return { why: `Couldn't check the tab: ${f.error.message || "the helper could not read its chat"}` };
  if (f.agent !== "claude") return { why: "Claude is not in this tab now." };
  if (f.path && f.path === oldPath) return { why: OLD };
  if (f.rows.some((r) => !(r.k === "user" && /^\s*\/clear\b/.test(r.text ?? "")))) return { why: "The new conversation already has messages. Check the tab before pasting." };
  const s = await pasteIo.screen(address);
  if (s?.code !== 0) return { why: "Couldn't check the tab: its screen could not be read." };
  if (/^⏺/m.test(s.stdout ?? "")) return { why: OLD };
  return { why: null, path: f.path ?? null };
}
// Paste prompt: the lost prompt, typed into the tab the run cleared, after a fresh look at it. The helper's `send` checks
// the agent and the box again. The tab's lock is held meanwhile, as for a run.
export async function pastePrompt(cx, address) {
  const run = reenterRuns.get(address);
  if (reentering.has(address)) return;
  if (!canPaste(run)) { notify({ title: "Nothing left to paste in that tab.", level: "info", timeout: 3000 }); return; }
  const { id, result } = run, t0 = Date.now();
  reentering.add(address);
  run.state = "running"; cx?.notify?.();
  let end = { result, keys: run.keys, note: "The prompt was not typed." };
  try {
    const { why, path } = await freshTab(address, run.seen?.path ?? null);
    if (why) end.note = why;
    else {
      end = { result: "no_answer", keys: "maybe", note: "No answer from the helper: the prompt may or may not have gone. Check the tab." };
      const r = await pasteIo.send(address, run.text ?? run.prompt, [], { agent: "claude", path });
      const d = r?.lines?.find((l) => l?.type === "done");
      if (d?.result === "sent") end = { result: "sent", keys: "yes", note: SENT };
      else if (d?.result === "unconfirmed") end = { result: "prompt_unconfirmed", keys: "yes", note: TAIL_UNCONFIRMED };
      else if (d) end = { result, keys: run.keys, note: d.message ? sentence(d.message) : "The prompt was not typed." };
    }
  } catch (e) { if (end.result === result) end.note = `Couldn't check the tab: ${e?.message ?? e}`; }
  finally {
    settle(address, id);
    void logRun({ tab: address, what: "paste", result: end.result, keys: end.keys, ms: Date.now() - t0, message: end.note });
    if (reenterRuns.get(address)?.id === id) Object.assign(run, { state: "done", at: Date.now(), result: end.result, keys: end.keys, note: end.note, lead: end.note, tail: null, bad: end.result !== "sent" });
    if (canPaste(run)) notifyLost(address, end.note);
    else notify({ title: end.note, level: end.result === "sent" ? "info" : "warning", timeout: end.result === "sent" ? 3000 : 8000 });
    if (end.result === "sent") cx?.timer?.after?.(DROP_MS, (cx2) => dropRun(cx2, address, id));
    cx?.notify?.();
  }
}

// Whether the helper has `reenter` (sidecar.hasCommand asks once and keeps the answer; a failed ask is asked again).
// `value`: null until asked; `has` is what tests replace.
export class HelperCan {
  constructor() { this.has = sidecar.hasCommand; this.value = null; this.asking = false; this.at = 0; }
  async ask(cx) {
    if (this.asking) return;
    this.asking = true; this.at = Date.now();
    try { this.value = Boolean(await this.has("reenter")); } catch { this.value = null; } finally { this.asking = false; }
    cx?.notify?.();
  }
  // Ask when the answer is not a yes and the last ask is old enough; returns at once.
  poke(cx) {
    if (this.value !== true && !this.asking && Date.now() - this.at >= ASK_RETRY_MS) cx.spawn((cx2) => this.ask(cx2));
  }
}
