// The notch's writer side (design 2026-11-29-flockbook-notch, R1-R28): what the "Needs you" / "Finished" notes and the
// glance say, built as the state.json the native notch app reads (v1; the contract is in the plan's Task 2 notes).
// This file holds the writer's memory (note ids and what they are bound to: never in shared(), R2), the pure state
// builder, and the writer's 1 s timer (one writer by a short shared claim, the fail-closed folder check, the live
// state.json, the front-tab record). The action runner joins it in a later step (startActions).
import { randomBytes } from "crypto";
import { exec, readTextFile, writeTextFile, shared, setShared, appHome, focused, window } from "herdr";
import { machineOf, sessionTitle, needing, finished, shownScreen, currentAgent } from "./state.js";
import { agents } from "./parked.js";
import { setting } from "./config.js";
import { alertOn, readNotchFlag, KEY_NOTCH_PROBLEM } from "./alerts.js";
import { askOf, askLine } from "./asks.js";
import { KEY_USAGE, merge, readings } from "./usage.js";
import * as sidecar from "./sidecar.js";
import { readHandoff } from "./handoff-read.js";

export const KEY_NOTCH_DONE = "flockbook.notch.done";   // shared: { [address]: completion time in ms }, written only on change
// herdr-core approval.rs CLIPPED_TITLE: the title of an approval whose command did not fit the screen (R16).
export const CLIPPED_TITLE = "Command too long to show here. Read it in the terminal before you answer.";
export const HINT_TERMINAL = "Read it in the terminal";
export const HINT_HERDR = "Answer this one in Herdr";
export const FINISHED_MS = 10 * 60_000;   // a finished note lives this long after the completion (R7)
export const RESULT_MS = 10_000;          // an action's result stays in the state this long (R5)
const DONE_KEEP_MS = 24 * 60 * 60_000;    // a completion time nobody shows any more is dropped after a day
const DETAIL_MAX = 2000;
const OPEN_LATER = ["open", "later"];

// 16 random bytes, base64url (R2, R28).
export const newToken = () => randomBytes(16).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// The writer's memory. `statuses` (a Map or object of address → status) seeds `lastStatus` silently, so a fresh
// writer neither pops old finishes nor misses a recent one (R23: recent completions come from the shared done map).
export function freshMemory(statuses = {}) {
  const seed = statuses instanceof Map ? [...statuses] : Object.entries(statuses ?? {});
  return { generation: newToken(), ids: new Map(), nonces: new Set(), results: new Map(), lastStatus: new Map(seed), readyAt: new Map() };
}

// What a card lets the notch offer (R6, R15-R17): { kind, actions, choices, hint }. `path` is the conversation log the
// id will be bound to; without it nothing may be sent.
export function noteFor(card, path, askLine) {
  void askLine;   // the ask line is the note's detail (detailOf), not a rule here
  const kind = card?.kind === "approval" || card?.kind === "question" ? card.kind : "other";
  const plain = (hint) => ({ kind, actions: [...OPEN_LATER], choices: [], hint });
  if (kind === "other") return plain(card?.kind ? HINT_HERDR : null);
  if (kind === "approval") {
    const command = String(card.command ?? "");
    if (card.title === CLIPPED_TITLE || command.trim() === "" || command.endsWith("…")) return plain(HINT_TERMINAL);
    if (!path || !card.request) return plain(HINT_HERDR);
    return { kind, actions: ["allow", "deny", "open", "later"], choices: [], hint: null };
  }
  const qs = card.question?.questions ?? [];
  if (!path || !card.request || qs.length !== 1 || qs[0].multi || card.unread > 0 || card.blocked) return plain(HINT_HERDR);
  const choices = (qs[0].options ?? []).map((o) => String(o.label ?? "")).filter(Boolean);
  return { kind, actions: [...(choices.length ? ["choose"] : []), "type", "open", "later"], choices, hint: null };
}

const clip = (s) => (s.length > DETAIL_MAX ? `${s.slice(0, DETAIL_MAX)}…` : s);
// The note's text: the tool and command, the question, or the ask line.
function detailOf(card, askLine) {
  if (card?.kind === "approval") return clip([card.tool, card.command].filter(Boolean).join(" ").trim() || String(card.title ?? ""));
  if (card?.kind === "question") return clip(String(card.question?.questions?.[0]?.text ?? card.title ?? ""));
  return clip(String(askLine ?? ""));
}

const whereOf = (row) => [row.where, machineOf(row.address)].filter(Boolean).join(" · ");
const int = (n) => Math.round(Number(n));

// An id for what a row shows: the old one while every binding field is equal (R4, R15), else a new one.
function bind(mem, used, f, now) {
  const key = JSON.stringify([f.kind, f.address, f.path ?? null, f.request ?? null, f.prompt ?? null, f.file ?? null, f.actions, f.doneAt ?? null]);
  for (const [id, b] of mem.ids) if (b.key === key && !used.has(id)) { used.add(id); return id; }
  let id = newToken();
  while (mem.ids.has(id)) id = newToken();
  mem.ids.set(id, { key, kind: f.kind, address: f.address, path: f.path ?? null, request: f.request ?? null, prompt: f.prompt ?? null, file: f.file ?? null,
    actions: f.actions, createdAt: int(f.createdAt ?? now), expiresAt: f.expiresAt ?? null });
  used.add(id);
  return id;
}

function offState(mem, settings, now) {
  return { v: 1, at: int(now), generation: mem.generation, settings, counts: { working: 0, needs: 0, ready: 0 }, notes: [], glance: null, results: {}, noteTerminals: [], problem: null };
}

// The state.json for one tick: { state, done }. Pure but for `mem` (ids, last statuses, results) and `done`, the
// completion map ({ address: ms }), which comes back as the same object unless a completion changed it.
export function buildState(input, mem, done, now) {
  const s = input.settings ?? {};
  const settings = { notes: s.notes !== false, counts: s.counts !== false, glance: s.glance !== false, floating: s.floating !== false };
  const needs = input.needs ?? [], agents = input.agents ?? [], ready = input.ready ?? [], working = input.working ?? [];

  // Completions: a status turning to `done` (R7); a tab first seen done, or seen again after leaving, is silent (R23).
  let nextDone = done ?? {};
  const edit = () => { if (nextDone === done) nextDone = { ...done }; };
  const seen = new Set();
  const present = new Map();
  for (const a of agents) {
    seen.add(a.address); present.set(a.address, a);
    const prev = mem.lastStatus.get(a.address);
    if (a.status === "done" && prev !== undefined && prev !== "done") { edit(); nextDone[a.address] = int(now); }
    mem.lastStatus.set(a.address, a.status);
  }
  for (const k of [...mem.lastStatus.keys()]) if (!seen.has(k)) mem.lastStatus.delete(k);
  for (const [address, at] of Object.entries(nextDone)) {
    const a = present.get(address);
    if ((a && a.status !== "done") || now - at > DONE_KEEP_MS) { edit(); delete nextDone[address]; }
  }
  if (!settings.notes) return { state: offState(mem, settings, now), done: nextDone };

  const used = new Set();
  const notes = [];
  const rowId = new Map();   // address → the id its glance "needs" row shows
  const front = input.front ?? null;

  for (const r of needs) {
    const card = r.card?.kind ? r.card : null;
    const open = () => bind(mem, used, { kind: "needs", address: r.address, path: r.path, actions: ["open"] }, now);
    // A row whose first card read has not landed (and is under 3 s old) is counted and listed but gets no note yet.
    if (card?.answered === true || r.address === front || input.alerts?.needed === false || r.pending) { rowId.set(r.address, open()); continue; }
    const n = noteFor(card, r.path, r.askLine);
    const id = bind(mem, used, { kind: n.kind, address: r.address, path: r.path, request: card?.request, actions: n.actions }, now);
    rowId.set(r.address, id);
    notes.push({ id, kind: n.kind, title: `Needs you · ${r.title || "Agent"}`, where: whereOf(r), detail: detailOf(card, r.askLine), actions: n.actions, choices: n.choices, hint: n.hint, createdAt: mem.ids.get(id).createdAt });
  }

  // Finished notes come from the completion map, so a takeover keeps a recent one and an expired one never returns.
  const needing = new Set(needs.map((r) => r.address));
  const readyRow = new Map(ready.map((r) => [r.address, r]));
  for (const [address, doneAt] of Object.entries(nextDone)) {
    const a = present.get(address);
    if (!a || a.status !== "done" || needing.has(address) || address === front || now - doneAt >= FINISHED_MS) continue;
    if (readyRow.get(address)?.pending) continue;   // its hand-off read has not landed yet: no note that would flip to another id
    const h = readyRow.get(address)?.handoff ?? a.handoff ?? null;
    if (!h && input.alerts?.finished === false) continue;
    const kind = h ? "finishedHandoff" : "finished";
    const actions = h ? ["reenter", "copy", "open", "later"] : [...OPEN_LATER];
    const id = bind(mem, used, { kind, address, path: h?.path ?? a.path, prompt: h?.prompt, file: h?.file, actions, doneAt, createdAt: doneAt, expiresAt: doneAt + FINISHED_MS }, now);
    notes.push({ id, kind, title: `Finished · ${a.title || "Agent"}`, where: whereOf(a), detail: h ? "Ready to continue" : "", actions, choices: [], hint: null, createdAt: int(doneAt) });
  }
  notes.sort((x, y) => x.createdAt - y.createdAt);   // stable: ties keep the list's order

  const glance = {
    needs: needs.map((r) => ({ id: rowId.get(r.address), title: r.title, where: whereOf(r) })),
    working: working.map((r) => ({ id: bind(mem, used, { kind: "working", address: r.address, path: r.path, actions: ["open"] }, now), title: r.title, where: whereOf(r) })),
    ready: ready.map((r) => {
      const h = r.handoff;
      const actions = h?.prompt ? ["reenter", "copy", "open"] : ["open"];
      if (!mem.readyAt.has(r.address)) mem.readyAt.set(r.address, int(now));
      return { id: bind(mem, used, { kind: "ready", address: r.address, path: h?.path ?? r.path, prompt: h?.prompt, file: h?.file, actions }, now),
        title: r.title, where: whereOf(r), doneAt: int(nextDone[r.address] ?? mem.readyAt.get(r.address)) };
    }),
    idleNoHandoff: int(input.idleNoHandoff ?? 0) || 0,
    alerts: { needed: input.alerts?.needed !== false, finished: input.alerts?.finished !== false },
    limits: input.limits?.week != null && Number.isFinite(Number(input.limits.resetsAt)) ? { week: String(input.limits.week), resetsAt: int(input.limits.resetsAt) } : null,
  };
  const readyNow = new Set(ready.map((r) => r.address));
  for (const k of [...mem.readyAt.keys()]) if (!readyNow.has(k)) mem.readyAt.delete(k);
  for (const id of [...mem.ids.keys()]) if (!used.has(id)) mem.ids.delete(id);

  const results = {};
  for (const [nonce, r] of [...mem.results]) {
    if (now - r.at < RESULT_MS) results[nonce] = r.text; else mem.results.delete(nonce);
  }

  const state = { v: 1, at: int(now), generation: mem.generation, settings,
    counts: { working: working.length, needs: needs.length, ready: ready.length },
    notes, glance, results, noteTerminals: [...new Set(notes.map((n) => agentOf(n, mem)))], problem: null };
  return { state, done: nextDone };
}
const agentOf = (n, mem) => mem.ids.get(n.id).address;

// ---------------------------------------------------------------------------------------------------------------
// The writer's 1 s timer (R3, R8-R11, R18-R22). One copy of the mod writes state.json: the one holding a short shared
// claim. Slow work (a remote card read) runs in the background and never blocks the handler, so the claim, the master
// switch and the publication always go on. Every side effect goes through `deps`, so tests can pause and fake them.
export const KEY_NOTCH_BUSY = "flockbook.notch.busy";    // shared: { at, token } of the writer, renewed every 2 s
export const KEY_NOTCH_FRONT = "flockbook.notch.front";  // shared: { address, at }: the tab in front, valid 2 s
export const NOTCH_MS = 1000;
export const RENEW_MS = 2000;      // the claim is renewed this often (the only periodic shared write, R21)
export const CLAIM_MS = 6000;      // and expires this long after its last renewal
export const REFRESH_MS = 3000;    // state.json is rewritten at least this often, so a standing note stays live (R8)
export const FOLDER_MS = 10_000;   // the folder is inspected this often (R9)
export const CARD_MS = 3000;       // a tab's card is read at most this often
export const HANDOFF_MS = 15_000;  // a finished tab's hand-off is read at most this often (it rarely changes)
const FRONT_MS = 2000;             // a front record is valid this long
const FRONT_REFRESH_MS = 1000;     // and rewritten when this old, even unchanged
export const PROBLEM = "Notch folder is not private: notes and actions are off";
export const notchDir = (deps) => `${deps.appHome()}/flockbook/notch`;
export const stateFile = (deps) => `${notchDir(deps)}/state.json`;

// One copy's own state: its claim token and, while it holds the claim, its memory and caches. A reload starts over.
export function newWriterState() {
  // `epoch` counts the claim's changes of hands (taken, lost): an answer that began in an older one is stale.
  return { token: newToken(), epoch: 0, mem: null, user: null, folder: null, cards: new Map(), hand: new Map(), inflight: new Set(),
    expected: undefined, lastKey: null, lastWriteAt: 0, wroteNotes: false, writing: false };
}
// Forgets everything that belongs to one tenure of the claim: the next one draws a new generation (R2, R20).
function dropMemory(st) {
  st.mem = null; st.cards = new Map(); st.hand = new Map();
  st.expected = undefined; st.lastKey = null; st.lastWriteAt = 0; st.wroteNotes = false;
}
// This copy's claim is the standing one and has not run out.
export function mine(deps) {
  const claim = deps.shared(KEY_NOTCH_BUSY);
  return claim?.token === deps.state.token && deps.now() - claim.at < CLAIM_MS;
}

// "private" (a directory, not a symlink, owned by this user, mode 700), "missing" (not there yet: the notch app makes
// it), or "unsafe" (anything else, including a failed look). `stat` without -L reports a symlink as itself.
async function folderStatus(deps) {
  const st = deps.state;
  try {
    if (!st.user) {
      const id = await deps.exec("/usr/bin/id", ["-un"]);
      if (id?.code !== 0 || !String(id.stdout).trim()) return "unsafe";
      st.user = String(id.stdout).trim();
    }
    const r = await deps.exec("/usr/bin/stat", ["-f", "%Su %Lp %HT", notchDir(deps)]);
    if (r?.code !== 0) return /no such file or directory/i.test(String(r?.stderr ?? "")) ? "missing" : "unsafe";
    const m = /^(\S+) (\d{3,4}) (.+)$/.exec(String(r.stdout).trim());
    return m && m[1] === st.user && m[2] === "700" && m[3] === "Directory" ? "private" : "unsafe";
  } catch { return "unsafe"; }
}
export const folderPrivate = async (deps) => (await folderStatus(deps)) === "private";

// The weekly limit the glance shows: the Claude account most used this week, as "62%" with its reset in ms. Null with
// no reading, or when the week has reset since the reading.
export function limitsOf(data, now) {
  let best = null;
  for (const a of merge(readings(data)).claude) {
    const w = a.reading?.weekly;
    if (!w || !Number.isFinite(w.resets_at) || w.resets_at * 1000 <= now) continue;
    const used = Number.isFinite(w.used) ? w.used : 100 - w.left;
    if (!best || used > best.used) best = { used, resetsAt: w.resets_at * 1000 };
  }
  return best ? { week: `${Math.round(best.used)}%`, resetsAt: Math.round(best.resetsAt) } : null;
}

// The tab in front: the agent the visible Flockbook chat shows, else the focused terminal. Written from each top
// view's 1 s timer, only while this window is the active one, and only when it changed or is a second old (R10, R21, R22).
export function noteFront(now = Date.now(), deps = defaultDeps) {
  try {
    const win = deps.window();
    if (win?.platform !== "macos" || !win.active) return;
    const address = deps.shownScreen() === "chat" ? deps.currentAgent()?.address ?? null : deps.focused()?.terminal ?? null;
    const rec = deps.shared(KEY_NOTCH_FRONT);
    if (rec && rec.address === address && now - rec.at < FRONT_REFRESH_MS) return;
    deps.setShared(KEY_NOTCH_FRONT, { address, at: now });
  } catch { /* the next second tries again */ }
}

// A read that has not landed yet and began under CARD_MS ago: its note is held back (counted, not shown).
const holding = (e, now) => Boolean(e) && !e.read && now - e.firstSeen < CARD_MS;

// Reads for one address run in the background, one in flight each; what comes back touches the cache only while this
// copy still holds the claim and the cache is the one the read started for (R3, R18).
function startReads(st, deps, now, needs, fin) {
  const cards = st.cards, hand = st.hand;
  const live = () => st.cards === cards && mine(deps);
  const go = (key, body) => {
    st.inflight.add(key);
    (async () => { try { await body(); } catch { /* the entry keeps what it had */ } finally { st.inflight.delete(key); } })();
  };
  for (const a of needs) {
    const key = `card:${a.address}`, prev = cards.get(a.address);
    if (st.inflight.has(key) || (prev && now - prev.at < CARD_MS)) continue;
    const entry = prev ?? { card: null, path: null, at: now, firstSeen: now, read: false };
    entry.at = now; cards.set(a.address, entry);
    go(key, async () => {
      const r = await deps.card(a.address);
      if (!live()) return;
      if (r?.error) { entry.read = true; return; }   // a failed read keeps the last good card (and its id)
      const line = (r?.lines ?? []).find((l) => l.type === "card");
      const card = line?.kind ? line : null;
      let path = null;
      if (card?.kind === "approval" || card?.kind === "question") {
        const h = await deps.readHandoff(a.address);
        if (!live()) return;
        if (h?.problem) { entry.read = true; return; }
        path = h?.seen?.path ?? null;
      }
      entry.card = card; entry.path = path; entry.read = true;
    });
  }
  for (const a of fin) {
    const key = `hand:${a.address}`, prev = hand.get(a.address);
    if (st.inflight.has(key) || (prev && now - prev.at < HANDOFF_MS)) continue;
    const entry = prev ?? { value: null, path: null, at: now, firstSeen: now, read: false };
    entry.at = now; hand.set(a.address, entry);
    go(key, async () => {
      const h = await deps.readHandoff(a.address);
      if (!live()) return;
      if (h?.problem) { entry.read = true; return; }   // keeps the last good hand-off
      entry.read = true;
      entry.path = h?.seen?.path ?? null;
      entry.value = h?.prompt ? { prompt: h.prompt, path: entry.path, file: h.file ?? null } : null;
    });
  }
}

// What buildState reads, from the live lists and what the background reads cached so far.
function gather(st, deps, now, all, need, fin) {
  const needSet = new Set(need.map((a) => a.address)), finSet = new Set(fin.map((a) => a.address));
  const base = (a) => ({ address: a.address, title: sessionTitle(a) ?? "", where: a.space_name ?? "" });
  const handoffOf = (a) => st.hand.get(a.address)?.value ?? null;
  const rec = deps.shared(KEY_NOTCH_FRONT);
  return {
    needs: need.map((a) => { const e = st.cards.get(a.address); return { ...base(a), path: e?.path ?? null, card: e?.card ?? null, pending: holding(e, now), askLine: deps.askLine(a.address) }; }),
    agents: all.map((a) => ({ ...base(a), path: st.hand.get(a.address)?.path ?? null, status: a.status, handoff: handoffOf(a) })),
    ready: fin.map((a) => ({ ...base(a), path: st.hand.get(a.address)?.path ?? null, handoff: handoffOf(a), pending: holding(st.hand.get(a.address), now) })),
    working: all.filter((a) => a.status === "working" && !needSet.has(a.address)).map((a) => ({ ...base(a), path: null })),
    idleNoHandoff: all.filter((a) => (a.status === "idle" || a.status === "done") && !needSet.has(a.address) && !finSet.has(a.address)).length,
    alerts: { needed: deps.alertOn("needed"), finished: deps.alertOn("finished") },
    settings: settingsOf(deps, true),
    limits: limitsOf(deps.usage(), now),
    front: rec && rec.at <= now + FRONT_MS && now - rec.at < FRONT_MS ? rec.address ?? null : null,
  };
}
const settingsOf = (deps, notes) => ({ notes, counts: deps.setting("notch_counts") !== "off", glance: deps.setting("notch_glance") !== "off", floating: deps.setting("notch_floating") !== "off" });

// Writes `state` as state.json when `ok()` still holds right before the write. The write is compare-and-swap on the
// text last seen (read once, then the text this copy wrote); a refusal forgets it, so the next tick reads again and
// tries again. One write at a time per copy. True when written.
async function publish(st, deps, state, ok, key = null) {
  if (st.writing) return false;
  st.writing = true;
  try {
    const file = stateFile(deps);
    let expected = st.expected;
    if (expected === undefined) expected = await deps.readTextFile(file);
    if (!ok()) return false;   // after the read: a takeover during it ends here
    const text = JSON.stringify(state);
    try { await deps.writeTextFile(file, text, expected); } catch { st.expected = undefined; return false; }
    st.expected = text; st.lastKey = key; st.lastWriteAt = state.at;
    return true;
  } finally { st.writing = false; }
}

// Master switch turned off: one final state with settings.notes = false (folder-checked), then memory is dropped (R11, R20).
async function goOff(st, deps, now) {
  const mem = st.mem;
  if (!mem || !st.wroteNotes) { dropMemory(st); return; }
  const epoch = st.epoch;
  const status = await folderStatus(deps);
  if (st.epoch !== epoch || !mine(deps)) return;   // the tenure changed while the probe ran: its answer is stale
  st.folder = { at: now, status };
  if (status !== "private") { dropMemory(st); folderProblem(deps, status); return; }
  const ok = () => mine(deps) && st.mem === mem;
  if (!ok()) return;
  const { state } = buildState({ settings: settingsOf(deps, false) }, mem, deps.shared(KEY_NOTCH_DONE) ?? {}, now);
  if (await publish(st, deps, state, ok)) dropMemory(st);
}
// The problem line follows the folder: set while it exists but is not private, cleared (on change) when it is private or gone.
function folderProblem(deps, status) {
  const want = status === "unsafe" ? PROBLEM : null;
  if ((deps.shared(KEY_NOTCH_PROBLEM) ?? null) !== want) deps.setShared(KEY_NOTCH_PROBLEM, want);
}

// The timer's handler. Order matters and nothing slow is awaited: (1) macOS only; (2) the master switch; (3) take or
// renew the claim; (4) off: one final state; (5) the folder; (6) background reads; (7) build and publish; (8) actions.
export async function notchTimer(cx, now = Date.now(), deps = defaultDeps) {
  try { await firing(cx, now, deps); } catch { /* a read or build that threw: this firing is lost, the next one tries again */ }
}
async function firing(cx, now, deps) {
  const st = deps.state;
  if (deps.platform() !== "macos") return;
  const on = await deps.readFlag();
  // (3) The standing claim is mine: renewed every 2 s, same generation. Free or run out: taken, new generation. Else not mine.
  const claim = deps.shared(KEY_NOTCH_BUSY);
  if (claim?.token === st.token) {
    if (now - claim.at >= RENEW_MS) deps.setShared(KEY_NOTCH_BUSY, { at: now, token: st.token });
  } else if (!claim || now - claim.at >= CLAIM_MS) {
    deps.setShared(KEY_NOTCH_BUSY, { at: now, token: st.token });
    dropMemory(st); st.folder = null; st.epoch++;
  } else { dropMemory(st); st.epoch++; return; }
  // (4)
  if (!on) { await goOff(st, deps, now); return; }
  // (5) A folder that is not there yet is left alone (the notch app makes it); one that is there but open is a problem.
  if (!st.folder || now - st.folder.at >= FOLDER_MS) {
    const epoch = st.epoch;
    const probed = await folderStatus(deps);
    if (st.epoch !== epoch || !mine(deps)) return;   // lost (or lost and retook) the claim meanwhile: the answer is stale
    st.folder = { at: now, status: probed };
  }
  const status = st.folder.status;
  folderProblem(deps, status);
  if (status !== "private") { dropMemory(st); return; }
  if (!st.mem) st.mem = freshMemory(new Map(deps.agents().map((a) => [a.address, a.status])));
  const mem = st.mem;
  const ok = () => mine(deps) && st.mem === mem && st.folder?.status === "private";
  // (6)
  const all = deps.agents(), need = deps.needing(), fin = deps.finished();
  const needSet = new Set(need.map((a) => a.address)), finSet = new Set(fin.map((a) => a.address));
  for (const k of [...st.cards.keys()]) if (!needSet.has(k)) st.cards.delete(k);
  for (const k of [...st.hand.keys()]) if (!finSet.has(k)) st.hand.delete(k);
  startReads(st, deps, now, need, fin);
  const input = gather(st, deps, now, all, need, fin);
  // (7)
  if (!ok()) return;
  const prevDone = deps.shared(KEY_NOTCH_DONE) ?? {};
  const { state, done } = buildState(input, mem, prevDone, now);
  if (done !== prevDone) deps.setShared(KEY_NOTCH_DONE, done);
  const key = JSON.stringify({ ...state, at: 0 });
  if (key !== st.lastKey || now - st.lastWriteAt >= REFRESH_MS) {
    if (await publish(st, deps, state, ok, key)) st.wroteNotes = true;
  }
  // (8)
  if (ok()) startActions(cx, mem, now, deps);
}

// Task 5 fills this in: reads the inbox and starts one task per new action. Called once per firing while this copy
// holds the claim and the folder is private.
export function startActions(cx, mem, now, deps) { void cx; void mem; void now; void deps; }

export const defaultDeps = {
  state: newWriterState(),
  now: () => Date.now(),
  platform: () => { try { return window()?.platform ?? null; } catch { return null; } },
  appHome, exec, readTextFile, writeTextFile, shared, setShared,
  readFlag: readNotchFlag,
  card: (address) => sidecar.card(address), readHandoff,
  agents, needing, finished, askLine: (address) => askLine(askOf(address)),
  usage: () => shared(KEY_USAGE), setting, alertOn,
  window, focused, shownScreen, currentAgent,
};
