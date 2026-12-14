// A tab's re-entry prompt, read without opening the tab (owner 11-27: shared by the Overview's hand-off cards and the
// Finished screen). One read of its chat through the helper (the chat's own feed call); the prompt is found the way
// the chat's Copy all finds it (blocks.js replyHandoff), with the hand-off file it names (s27).
import * as sidecar from "./sidecar.js";
import { emptyFeed, applyFeed } from "./feedstate.js";
import { replyHandoff } from "./blocks.js";
import { readFullPrompt } from "./where.js";

// { prompt, file, done, seen, at, problem }: done = the reply's "What was done" lines (blocks.js whatWasDone) or null;
// prompt null when the newest reply gives none; file null when it names no
// ~/claude-notes/handoffs/… file; seen { agent, path }: the agent and log the chat read (as chat.js builds the composer's
// `seen`; Clear & re-enter sends only when the log is still that one); problem: why the chat could not be read (prompt
// and file null then, seen empty). at: the time (ms) of the chat's newest assistant reply, from the feed's row time (the
// notch lists finished tabs by it, #13); null when the row has none or the chat could not be read. The feed gives no file
// time, so there is no modified-time fallback here: the notch falls back to its own completion record.
export async function readHandoff(address) {
  try {
    const f = emptyFeed(address);
    applyFeed(f, await sidecar.feed(address));
    if (f.error) return { prompt: null, file: null, seen: { agent: null, path: null }, at: null, problem: f.error.message || "the helper could not read its chat" };
    const h = replyHandoff(f.rows);
    const last = [...f.rows].reverse().find((r) => r.k === "assistant");
    const at = Number.isFinite(last?.ts) ? Math.round(last.ts) : null;
    return { prompt: h?.prompt ?? null, file: h?.file ?? null, done: h?.done ?? null, seen: { agent: f.agent ?? null, path: f.path ?? null }, at, problem: null };
  } catch (e) {
    return { prompt: null, file: null, seen: { agent: null, path: null }, at: null, problem: String(e?.message ?? e) };
  }
}

// The hand-off file's text, read on the tab's own machine: { text, problem } (where.js readFullPrompt).
export const readFull = (address, file) => readFullPrompt(address, file);
