// The notch's writer side (design 2026-11-29-flockbook-notch, R1-R28): what the "Needs you" / "Finished" notes and the
// glance say, built as the state.json the native notch app reads (v1; the contract is in the plan's Task 2 notes).
// This file holds the writer's memory (note ids and what they are bound to: never in shared(), R2) and the pure state
// builder. It reads and writes nothing itself; the timer, the claim and the action runner join it in later steps.
import { randomBytes } from "crypto";
import { machineOf } from "./state.js";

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
    if (card?.answered === true || r.address === front || input.alerts?.needed === false) { rowId.set(r.address, open()); continue; }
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
