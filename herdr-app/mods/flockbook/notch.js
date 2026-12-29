// The notch's writer side (design 2026-11-29-flockbook-notch, R1-R28): what the "Needs you" / "Finished" notes and the
// glance say, built as the state.json the native notch app reads (v1; the contract is in the plan's Task 2 notes).
// This file holds the writer's memory (note ids and what they are bound to: never in shared(), R2), the pure state
// builder, and the writer's 0.5 s timer (one writer by a short shared claim, the fail-closed folder check, the live
// state.json, the front-tab record), and the action runner: what the notch app's clicks (notch/actions.json) are allowed to
// do. One observed click authorises at most one action, on the exact request shown (R1-R5, R15, R19).
import { randomBytes } from "crypto";
import { exec, readTextFile, writeTextFile, shared, setShared, appHome, focused, window } from "herdr";
import { quietGet, quietSet } from "./quiet.js";   // the writer claim and the tab in front: no redraw (owner 12-04 lag)
import { machineOf, statusNow, sessionTitle, needing, needReason, finished, overlays, shownScreen, currentAgent, reenterRuns, openAgent } from "./state.js";
import { agents, withSnapshot } from "./parked.js";
import { setting } from "./config.js";
import { alertOn, readNotchFlag, setAlert, KEY_NOTCH_PROBLEM } from "./alerts.js";
import { askOf, askLine, nowOf } from "./asks.js";
import { barLook, progressOf, progressOn, waitKind } from "./progress.js";
import * as sidecar from "./sidecar.js";
import { AGENT_CHANGED, agentChanged } from "./sidecar.js";
import { readHandoff, readFull } from "./handoff-read.js";
import { answersFor, untypeable, UNTYPEABLE, HELPER_NOT_SENT, helperAskOf, STOPPED_ANSWER, cannotType, oneLine, reviewBlocked, REVIEW_OPTION, REVIEW_OWN } from "./cards.js";
import { begin, reenter, canReenterRead, isRunning, CHANGED, COPY_FAILED } from "./reenter-run.js";

export const KEY_NOTCH_DONE = "flockbook.notch.done";   // shared: { [address]: completion time in ms }, written only on change
// shared: { [seenKey]: first-seen time in ms } for each standing needs note (seenKey = address + request), so a takeover or a
// reload keeps the time the note first appeared; pruned when the need is gone. Ids are new after a takeover, so it is not keyed by id.
export const KEY_NOTCH_SEEN = "flockbook.notch.seen";
// herdr-core approval.rs CLIPPED_TITLE: the title of an approval whose command did not fit the screen (R16).
export const CLIPPED_TITLE = "Command too long to show here. Read it in the terminal before you answer.";
export const HINT_TERMINAL = "Read it in the terminal";
export const HINT_HERDR = "Answer this one in Herdr";
export const FINISHED_MS = 10 * 60_000;   // a finished note lives this long after the completion (R7)
// A finished tab stays in `noteTerminals` (its banner is held back) only this long after the completion. It must cover the
// hook's deferred Stop re-check (`stopDelaySec`, up to 30 s) plus the handover wait (Task 6), or a finished banner and its
// note would both show; past it the banner may come alone while the note still stands.
export const FINISHED_LISTED_MS = 45_000;
export const RESULT_MS = 10_000;          // an action's result stays in the state this long (R5)
export const SPENT_MS = 60_000;           // a request answered through a note stays spent this long; a nonce is remembered this long
const DONE_KEEP_MS = 24 * 60 * 60_000;    // a completion time nobody shows any more is dropped after a day
const DETAIL_MAX = 2000;
// An option label longer than this is not offered as a choice: the note draws the label on the note's width and clips the rest.
export const LABEL_MAX = 80;
const OPEN_LATER = ["open", "later"];
const MAX_QUESTIONS = 4;   // what the Herdr card shows (cards.js MAX_QUESTIONS)

// 16 random bytes, base64url (R2, R28).
export const newToken = () => randomBytes(16).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// The writer's memory. `statuses` (a Map or object of address → status) seeds `lastStatus` silently, so a fresh
// writer neither pops old finishes nor misses a recent one (R23: recent completions come from the shared done map).
export function freshMemory(statuses = {}) {
  const seed = statuses instanceof Map ? [...statuses] : Object.entries(statuses ?? {});
  return { generation: newToken(), ids: new Map(), nonces: new Map(), spent: new Map(), results: new Map(), lastStatus: new Map(seed), readyAt: new Map(),
    busy: new Set(), inboxAt: 0, needing: new Set(), needingAt: new Map() };
}

// What a card lets the notch offer (R6, R15-R17): { kind, actions, choices, choiceDetails, hint }. choiceDetails is each
// option's description in the order of `choices` ("" when it has none; one line, cut at CHOICE_DETAIL_MAX). `path` is the conversation log the
// id will be bound to; without it nothing may be sent.
export function noteFor(card, path) {
  const kind = card?.kind === "approval" || card?.kind === "question" ? card.kind : "other";
  const plain = (hint) => ({ kind, actions: [...OPEN_LATER], choices: [], choiceDetails: [], hint });
  if (kind === "other") return plain(card?.kind ? HINT_HERDR : null);
  if (kind === "approval") {
    const command = String(card.command ?? "");
    if (card.title === CLIPPED_TITLE || command.trim() === "" || command.endsWith("…") || detailCut(card)) return plain(HINT_TERMINAL);
    if (!path || !card.request) return plain(HINT_HERDR);
    return { kind, actions: ["allow", "deny", "open", "later"], choices: [], choiceDetails: [], hint: null };
  }
  const qs = card.question?.questions ?? [];
  const labelsOf = (q) => (q?.options ?? []).map((o) => String(o?.label ?? ""));
  const labels = labelsOf(qs[0]);
  // A question text that would be cut, or a choice label too long to show whole, on ANY page: never a key into what the user could not read (R16).
  if (qs.some((q) => String(q?.text ?? "").length > DETAIL_MAX) || detailCut(card) || qs.some((q) => labelsOf(q).some((l) => l.length > LABEL_MAX))) return plain(HINT_TERMINAL);
  if (!path || !card.request || qs.length < 1 || qs.length > MAX_QUESTIONS || card.unread > 0 || card.blocked) return plain(HINT_HERDR);
  if (qs.some((q) => labelsOf(q).some((l) => l === ""))) return plain(HINT_HERDR);   // an empty label would shift the shown index against the option sent
  if (qs.length !== 1 || qs[0].multi) {
    // Several questions, or a multi-select one: one `answer` carries every pick and own answer (#9). The notch asks the questions itself.
    const questions = qs.map((q) => ({ text: String(q?.text ?? ""), multi: Boolean(q?.multi), choices: labelsOf(q), choiceDetails: (q?.options ?? []).map((o) => detailLine(o?.detail)) }));
    return { kind, actions: ["answer", ...OPEN_LATER], choices: [], choiceDetails: [], questions, hint: null };
  }
  const choices = labels;
  const choiceDetails = (qs[0]?.options ?? []).map((o) => detailLine(o?.detail));
  return { kind, actions: [...(choices.length ? ["choose"] : []), "type", "open", "later"], choices, choiceDetails, hint: null };
}

const CHOICE_DETAIL_MAX = 200;
const detailLine = (d) => { const t = String(d ?? "").replace(/\s+/g, " ").trim(); return t.length > CHOICE_DETAIL_MAX ? `${t.slice(0, CHOICE_DETAIL_MAX)}…` : t; };
const clip = (s) => (s.length > DETAIL_MAX ? `${s.slice(0, DETAIL_MAX)}…` : s);
// The full text a note would show for an approval or a question, before any cut.
const rawDetail = (card) => card?.kind === "approval" ? [card.tool, card.command].filter(Boolean).join(" ").trim() || String(card.title ?? "")
  : String(card?.question?.questions?.[0]?.text ?? card?.title ?? "");
// True when detailOf has to cut an approval or question: the notch then shows less than the request says (R16).
const detailCut = (card) => rawDetail(card).length > DETAIL_MAX;
// The note's text: the tool and command, the question, or the ask line.
function detailOf(card, askLine) {
  if (card?.kind === "approval" || card?.kind === "question") return clip(rawDetail(card));
  return clip(String(askLine ?? ""));
}

const whereOf = (row) => [row.where, machineOf(row.address)].filter(Boolean).join(" · ");
const int = (n) => Math.round(Number(n));

const keyOf = (f) => JSON.stringify([f.kind, f.address, f.path ?? null, f.request ?? null, f.prompt ?? null, f.file ?? null, f.actions, f.doneAt ?? null, f.questions ?? null]);

// An id for what a row shows: the old one while every binding field is equal (R4, R15), else a new one.
function bind(mem, used, f, now) {
  const key = keyOf(f);
  for (const [id, b] of mem.ids) if (b.key === key && !used.has(id)) { used.add(id); return id; }
  let id = newToken();
  while (mem.ids.has(id)) id = newToken();
  mem.ids.set(id, { key, kind: f.kind, address: f.address, path: f.path ?? null, request: f.request ?? null, prompt: f.prompt ?? null, file: f.file ?? null,
    actions: f.actions, questions: f.questions ?? null, createdAt: int(f.createdAt ?? now), expiresAt: f.expiresAt ?? null });
  used.add(id);
  return id;
}

function offState(mem, settings, now) {
  return { v: 1, at: int(now), generation: mem.generation, settings, counts: { working: 0, needs: 0, ready: 0 }, notes: [], glance: null, results: {}, noteTerminals: [], problem: null };
}

// A glance row's bar (progress.js barLook, the tab list's look; field `{tone, fill, right, cols?, info}`): present only when gather
// found one, so a row with the switch off, or a working tab no tick has filled yet, is today's JSON.
const withBar = (r) => (r.progress ? { progress: r.progress } : {});

// The state.json for one tick: { state, done }. Pure but for `mem` (ids, last statuses, results) and `done`, the
// completion map ({ address: ms }), which comes back as the same object unless a completion changed it; `seen` is the first-seen
// map of the needs notes (KEY_NOTCH_SEEN), the same.
export function buildState(input, mem, done, now, seenMap = {}) {
  const s = input.settings ?? {};
  for (const [k, at] of [...mem.nonces]) if (now - at > SPENT_MS) mem.nonces.delete(k);   // older than the age check lets through anyway
  for (const [k, at] of [...mem.spent]) if (now - at > SPENT_MS) mem.spent.delete(k);
  const settings = { notes: s.notes !== false, counts: s.counts !== false, glance: s.glance !== false, floating: s.floating !== false };
  const needs = input.needs ?? [], agents = input.agents ?? [], ready = input.ready ?? [], working = input.working ?? [];

  // Completions: a status turning to `done` (R7); a tab first seen done, or seen again after leaving, is silent (R23).
  let nextDone = done ?? {};
  const edit = () => { if (nextDone === done) nextDone = { ...done }; };
  let nextSeen = seenMap;
  const editSeen = () => { if (nextSeen === seenMap) nextSeen = { ...seenMap }; };
  const seen = new Set();
  const present = new Map();
  for (const a of agents) {
    seen.add(a.address); present.set(a.address, a);
    const prev = mem.lastStatus.get(a.address);
    if (a.status === "done" && prev !== undefined && prev !== "done") { edit(); nextDone[a.address] = int(now); }
    mem.lastStatus.set(a.address, a.status);
  }
  for (const k of [...mem.lastStatus.keys()]) if (!seen.has(k)) mem.lastStatus.delete(k);
  // A tab that was needing and is done when its need clears finishes then: its note starts now, not at the status change
  // that happened while it was still waiting for an answer (a takeover starts with no memory of needing: silent, R23).
  // A need that stood under CARD_MS (a one-tick blip of the status) does not restart a finish time the tab already has:
  // that would give its note a new id and a later createdAt, so it could show (and banner) again.
  const needingNow = new Set(needs.map((r) => r.address));
  for (const address of mem.needing) {
    if (needingNow.has(address) || present.get(address)?.status !== "done" || nextDone[address] === int(now)) continue;
    const blip = nextDone[address] !== undefined && now - (mem.needingAt.get(address) ?? now) < CARD_MS;
    if (!blip) { edit(); nextDone[address] = int(now); }
  }
  for (const address of needingNow) if (!mem.needingAt.has(address)) mem.needingAt.set(address, now);   // when it began needing
  for (const address of [...mem.needingAt.keys()]) if (!needingNow.has(address)) mem.needingAt.delete(address);
  mem.needing = needingNow;
  for (const [address, at] of Object.entries(nextDone)) {
    const a = present.get(address);
    if ((a && a.status !== "done") || now - at > DONE_KEEP_MS) { edit(); delete nextDone[address]; }
  }
  if (!settings.notes) {
    mem.readyAt.clear(); mem.ids.clear(); mem.results.clear();   // nothing is shown, so nothing may be answered or kept
    return { state: offState(mem, settings, now), done: nextDone, seen: nextSeen };
  }

  const used = new Set();
  const notes = [];
  const rowId = new Map();   // address → the id its glance "needs" row shows
  const front = input.front ?? null;

  const liveSeen = new Set(), unread = new Set();   // seen keys in use; addresses whose card is not known yet (their records are kept)
  for (const r of needs) {
    const card = r.card?.kind ? r.card : null;
    const seenKey = JSON.stringify([r.address, card?.request ?? card?.kind ?? null]);
    liveSeen.add(seenKey);
    if (!card) unread.add(r.address);
    const open = () => bind(mem, used, { kind: "needs", address: r.address, path: r.path, actions: ["open"] }, now);
    // A row whose first card read has not landed (and is under 3 s old) is counted and listed but gets no note yet.
    if (card?.answered === true || r.address === front || input.alerts?.needed === false || r.pending) { rowId.set(r.address, open()); continue; }
    let n = noteFor(card, r.path);
    // A request answered through a note stays spent for SPENT_MS: its re-issued note offers no button that would answer "Not sent".
    if (mem.spent.has(keyOf({ kind: n.kind, address: r.address, path: r.path, request: card?.request, actions: n.actions, questions: n.questions }))) n = { kind: n.kind, actions: [...OPEN_LATER], choices: [], choiceDetails: [], hint: null };
    if (nextSeen[seenKey] === undefined) { editSeen(); nextSeen[seenKey] = int(now); }   // when it first appeared, kept across a takeover
    const id = bind(mem, used, { kind: n.kind, address: r.address, path: r.path, request: card?.request, actions: n.actions, questions: n.questions, createdAt: nextSeen[seenKey] }, now);
    rowId.set(r.address, id);
    notes.push({ id, kind: n.kind, title: `Needs you · ${r.title || "Agent"}`, where: whereOf(r), detail: detailOf(card, r.askLine), actions: n.actions, choices: n.choices, choiceDetails: n.choiceDetails, hint: n.hint, ...(n.questions ? { questions: n.questions } : {}), createdAt: mem.ids.get(id).createdAt });
  }
  for (const [k, at] of Object.entries(nextSeen)) {
    let address; try { address = JSON.parse(k)[0]; } catch { address = undefined; }   // a malformed key is dropped, never fatal
    const gone = address === undefined || (!liveSeen.has(k) && !unread.has(address));
    if (gone || now - at > DONE_KEEP_MS) { editSeen(); delete nextSeen[k]; }
  }

  // Finished notes come from the completion map, so a takeover keeps a recent one and an expired one never returns.
  const readyRow = new Map(ready.map((r) => [r.address, r]));
  for (const [address, doneAt] of Object.entries(nextDone)) {
    const a = present.get(address);
    if (!a || a.status !== "done" || needingNow.has(address) || address === front || now - doneAt >= FINISHED_MS) continue;
    if (readyRow.get(address)?.pending) continue;   // its hand-off read has not landed yet: no note that would flip to another id
    const h = readyRow.get(address)?.handoff ?? a.handoff ?? null;
    if (input.alerts?.finished === false) continue;   // finished alerts off: no finished note of either kind (the hand-over hook shows the banner at once); the glance's Ready row keeps Re-enter / Copy
    const kind = h ? "finishedHandoff" : "finished";
    // While a Clear & re-enter is running in this tab its note is re-issued under a new id (the clicked one is spent): Open only,
    // so a second click cannot start a run that would end with no answer.
    const actions = h && !isRunning(address) ? ["reenter", "copy", "open", "later"] : [...OPEN_LATER];
    const id = bind(mem, used, { kind, address, path: h?.path ?? a.path, prompt: h?.prompt, file: h?.file, actions, doneAt, createdAt: doneAt, expiresAt: doneAt + FINISHED_MS }, now);
    notes.push({ id, kind, title: `Finished · ${a.title || "Agent"}`, where: whereOf(a), detail: h ? "Ready to continue" : "", actions, choices: [], choiceDetails: [], hint: null, createdAt: int(doneAt) });
  }
  notes.sort((x, y) => x.createdAt - y.createdAt);   // stable: ties keep the list's order

  const glance = {
    needs: needs.map((r) => ({ id: rowId.get(r.address), title: r.title, where: whereOf(r), ...withBar(r) })),
    working: working.map((r) => ({ id: bind(mem, used, { kind: "working", address: r.address, path: r.path, actions: ["open"] }, now), title: r.title, where: whereOf(r), ...withBar(r) })),
    ready: ready.map((r) => {
      const h = r.handoff;
      const actions = h?.prompt && !isRunning(r.address) ? ["reenter", "copy", "open"] : ["open"];   // Re-enter / Copy only for a prompt a finished read gave, and not while a run is on in that tab
      if (!mem.readyAt.has(r.address)) mem.readyAt.set(r.address, int(now));
      // When it finished: its log's last reply, else the completion record, else when this writer first saw it (#13: a
      // reload must not reorder the list). `replyAt` is the same log time for a tab with no prompt (no `handoff`).
      const at = [h?.at, r.replyAt, nextDone[r.address], mem.readyAt.get(r.address)].find((x) => Number.isFinite(x));
      return { id: bind(mem, used, { kind: "ready", address: r.address, path: h?.path ?? r.path, prompt: h?.prompt, file: h?.file, actions }, now),
        title: r.title, where: whereOf(r), doneAt: int(at), actions, ...withBar(r) };
    }).sort((x, y) => y.doneAt - x.doneAt),   // newest first: the glance shows only the first few (live 12-01)
    idleNoHandoff: int(input.idleNoHandoff ?? 0) || 0,
    alerts: { needed: input.alerts?.needed !== false, finished: input.alerts?.finished !== false },
    limits: null,   // owner 12-01: no weekly limit in the notch (kept as null: the installed app decodes the key)
  };
  const readyNow = new Set(ready.map((r) => r.address));
  for (const k of [...mem.readyAt.keys()]) if (!readyNow.has(k)) mem.readyAt.delete(k);
  // A finished note's binding outlives a need that began under CARD_MS ago: if the need was a blip, the note comes back
  // under the same key (same doneAt) and so the same id, and the notch does not show it again.
  const blipping = (b) => b.kind.startsWith("finished") && needingNow.has(b.address) && now - (mem.needingAt.get(b.address) ?? now) < CARD_MS;
  for (const [id, b] of [...mem.ids]) if (!used.has(id) && !blipping(b)) mem.ids.delete(id);

  const results = {};
  for (const [nonce, r] of [...mem.results]) {
    if (now - r.at < RESULT_MS) results[nonce] = r.text; else mem.results.delete(nonce);
  }

  const state = { v: 1, at: int(now), generation: mem.generation, settings,
    counts: { working: working.length, needs: needs.length, ready: ready.length },
    notes, glance, results, noteTerminals: [...new Set(notes.filter((n) => !n.kind.startsWith("finished") || now - n.createdAt < FINISHED_LISTED_MS).map((n) => agentOf(n, mem)))], problem: null };
  return { state, done: nextDone, seen: nextSeen };
}
const agentOf = (n, mem) => mem.ids.get(n.id).address;

// ---------------------------------------------------------------------------------------------------------------
// The writer's 0.5 s timer (R3, R8-R11, R18-R22). One copy of the mod writes state.json: the one holding a short shared
// claim. Slow work (a remote card read) runs in the background and never blocks the handler, so the claim, the master
// switch and the publication always go on. Every side effect goes through `deps`, so tests can pause and fake them.
export const KEY_NOTCH_BUSY = "flockbook.notch.busy";    // quiet.js: { at, token } of the writer, renewed every 2 s
export const KEY_NOTCH_FRONT = "flockbook.notch.front";  // quiet.js: { address, at }: the tab in front, valid 4 s
export const NOTCH_MS = 500;      // the timer's tick; a read that lands between ticks also publishes at once (publishNow)
export const RENEW_MS = 2000;      // the claim is renewed this often (the only periodic shared write, R21)
export const CLAIM_MS = 6000;      // and expires this long after its last renewal
export const REFRESH_MS = 3000;    // state.json is rewritten at least this often, so a standing note stays live (R8)
export const FOLDER_MS = 10_000;   // the folder is inspected this often (R9)
export const CARD_MS = 3000;       // a tab's card is read at most this often
export const HANDOFF_MS = 15_000;  // a finished tab's hand-off is read at most this often (it rarely changes)
const FRONT_MS = 4000;             // a front record is valid this long (twice the refresh, so one missed write is covered); the hook now waits 15 s (Ruling O), which leaves 11 s for a slow remote read, so a tab with both a banner and a note is covered
const FRONT_REFRESH_MS = 2000;     // and rewritten when this old, even unchanged
export const READ_DEADLINE_MS = 10_000;   // a background read or a state write still out after this long no longer blocks the next one
export const PROBLEM = "Notch folder is not private: notes and actions are off";
export const notchDir = (deps) => `${deps.appHome()}/flockbook/notch`;
export const stateFile = (deps) => `${notchDir(deps)}/state.json`;

// One copy's own state: its claim token and, while it holds the claim, its memory and caches. A reload starts over.
export function newWriterState() {
  // `epoch` counts the claim's changes of hands (taken, lost): an answer that began in an older one is stale (it wraps at MAX_SAFE_INTEGER, never reached in practice).
  // `inflight` maps a running read's key to its ticket, `writing` is the running state write's ticket (or false); one that outlives READ_DEADLINE_MS is given up.
  return { token: newToken(), epoch: 0, mem: null, user: null, folder: null, cards: new Map(), hand: new Map(), inflight: new Map(),
    expected: undefined, lastKey: null, lastWriteAt: 0, wroteNotes: false, writing: false, on: false, lastError: null, errorsLogged: new Set() };
}
const nextEpoch = (e) => (e >= Number.MAX_SAFE_INTEGER ? 0 : e + 1);
// Forgets everything that belongs to one tenure of the claim: the next one draws a new generation (R2, R20).
function dropMemory(st) {
  st.mem = null; st.cards = new Map(); st.hand = new Map(); st.inflight.clear();   // a read of the old tenure cannot hold a new one back (its ticket is gone, so it cannot write either)
  st.expected = undefined; st.lastKey = null; st.lastWriteAt = 0; st.wroteNotes = false; st.on = false;
}
// This copy's claim is the standing one and has not run out.
export function mine(deps) {
  const claim = deps.quietGet(KEY_NOTCH_BUSY);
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

// The tab in front: the agent the visible Flockbook chat shows, else the focused terminal. Written from each top
// view's timer, only while this window is the active one, and only when it changed or is 2 s old (R10, R21, R22).
export function noteFront(now = Date.now(), deps = defaultDeps) {
  try {
    const win = deps.window();
    if (win?.platform !== "macos" || !win.active) return;
    const address = deps.shownScreen() === "chat" ? deps.currentAgent()?.address ?? null : deps.focused()?.terminal ?? null;
    const rec = deps.quietGet(KEY_NOTCH_FRONT);
    if (rec && rec.address === address && now - rec.at < FRONT_REFRESH_MS) return;
    deps.quietSet(KEY_NOTCH_FRONT, { address, at: now });
  } catch { /* the next tick tries again */ }
}

// A read that has not landed yet and began under CARD_MS ago: its note is held back (counted, not shown). A tab with no
// entry at all (publishNow ran before any firing started its first read) is held back the same way.
// A card that landed as an approval or a question keeps the hold (CARD_MS from its landing, `cardAt`) until its hand-off lands too,
// so a slow card plus a slow hand-off never shows Open/Later and then swaps to Allow/Deny (ruling 5).
const holding = (e, now) => Boolean(e) && !e.read && (now - e.firstSeen < CARD_MS || (e.cardAt !== undefined && now - e.cardAt < CARD_MS));

// Reads for one address run in the background, one in flight each; what comes back touches the cache only while this
// copy still holds the claim and the cache is the one the read started for (R3, R18).
function startReads(st, deps, now, needs, fin, onLanded = () => {}) {
  const cards = st.cards, hand = st.hand;
  const claimed = () => st.cards === cards && mine(deps);
  // A read past READ_DEADLINE_MS is given up: its ticket leaves `inflight`, so its late result is ignored and the next firing reads again.
  const busy = (key) => {
    const t = st.inflight.get(key);
    if (t && now - t.at >= READ_DEADLINE_MS) st.inflight.delete(key);
    return st.inflight.has(key);
  };
  const go = (key, body) => {
    const ticket = { at: now };
    st.inflight.set(key, ticket);
    const live = () => claimed() && st.inflight.get(key) === ticket;
    (async () => { try { await body(live); if (live()) onLanded(); } catch { /* the entry keeps what it had */ } finally { if (st.inflight.get(key) === ticket) st.inflight.delete(key); } })();
  };
  for (const a of needs) {
    const key = `card:${a.address}`, prev = cards.get(a.address);
    if (busy(key) || (prev && now - prev.at < CARD_MS)) continue;
    const entry = prev ?? { card: null, path: null, at: now, firstSeen: now, read: false };
    entry.at = now; cards.set(a.address, entry);
    go(key, async (live) => {
      // The card is read first; only an approval or a question uses the log path its answer buttons need (R15), so only
      // then is the hand-off read. The row stays pending until both land (or CARD_MS passes), so a note never swaps from
      // Open/Later to Allow (ruling 5). `live()` is checked after each await.
      const r = await deps.card(a.address);
      if (!live()) return;
      if (r?.error) { entry.read = true; return; }   // a failed read keeps the last good card (and its id)
      const line = (r?.lines ?? []).find((l) => l.type === "card");
      const card = line?.kind ? line : null;
      let path = null;
      if (card?.kind === "approval" || card?.kind === "question") {
        entry.cardAt = deps.now();   // the card is in, its hand-off is not: the row stays pending (see `holding`)
        const h = await Promise.resolve().then(() => deps.readHandoff(a.address)).catch(() => ({ problem: "read" }));
        if (!live()) return;
        path = h?.problem ? entry.path : (h?.seen?.path ?? null);   // a hand-off problem keeps the fresh card and the last known path
      }
      entry.card = card; entry.path = path; entry.read = true; entry.cardAt = undefined;
    });
  }
  for (const a of fin) {
    const key = `hand:${a.address}`, prev = hand.get(a.address);
    if (busy(key) || (prev && now - prev.at < HANDOFF_MS)) continue;
    const entry = prev ?? { value: null, path: null, replyAt: null, at: now, firstSeen: now, read: false };
    entry.at = now; hand.set(a.address, entry);
    go(key, async (live) => {
      const h = await deps.readHandoff(a.address);
      if (!live()) return;
      if (h?.problem) { entry.read = true; return; }   // keeps the last good hand-off
      entry.read = true;
      entry.path = h?.seen?.path ?? null;
      entry.replyAt = Number.isFinite(h?.at) ? h.at : null;
      entry.value = h?.prompt ? { prompt: h.prompt, path: entry.path, file: h.file ?? null, at: entry.replyAt } : null;
    });
  }
}

// What buildState reads, from the live lists and what the background reads cached so far.
// The 0.5 s timer builds this: one snapshot (parked.js withSnapshot) so the shared maps and Herdr's lists are read once per tick.
function gather(st, deps, now, all, need, fin) {
  return withSnapshot(() => gatherBody(st, deps, now, all, need, fin));
}
function gatherBody(st, deps, now, all, need, fin) {
  // `status` is the row's section, not the agent's own: a listed need is amber whatever its status, a finished one green.
  // The need (its wording) is read only for the needs section.
  const on = deps.progressOn?.().notch === true;
  const bar = (a, status) => {
    if (!on) return {};
    const { tone, fill, right, cols, info } = barLook({ on, status, entry: deps.progressOf(a.address), need: status === "blocked" ? deps.needReason(a) : null, step: deps.nowOf(a.address)?.now ?? null }) ?? {};
    // `cols` (a working bar's percentage / time, owner 12-03): the notch lines them up as the tab list does.
    return tone ? { progress: { tone, fill, right, ...(cols ? { cols } : {}), info } } : {};
  };
  const needSet = new Set(need.map((a) => a.address)), finSet = new Set(fin.map((a) => a.address));
  // A finished turn that waits on CI or the merge queue (a background watch; progress.js waitKind) is working, as the tab
  // list shows it (#22): listed with its CI / merge bar and counted. A finished tab with a hand-off stays in Ready.
  // Read once per agent per tick (the working list and the idle count both ask).
  const waits = new Map();
  const waitOf = (a) => { if (!waits.has(a.address)) waits.set(a.address, Boolean(deps.waitOf?.(a))); return waits.get(a.address); };
  const waiting = (a) => a.status !== "working" && !finSet.has(a.address) && waitOf(a);
  const isWorking = (a) => !needSet.has(a.address) && (a.status === "working" || waiting(a));
  const base = (a) => ({ address: a.address, title: sessionTitle(a) ?? "", where: a.space_name ?? "" });
  const handoffOf = (a) => st.hand.get(a.address)?.value ?? null;
  const rec = deps.quietGet(KEY_NOTCH_FRONT);
  return {
    needs: need.map((a) => { const e = st.cards.get(a.address); return { ...base(a), path: e?.path ?? null, card: e?.card ?? null, pending: !e || holding(e, now), askLine: deps.askLine(a.address), ...bar(a, "blocked") }; }),
    agents: all.map((a) => ({ ...base(a), path: st.hand.get(a.address)?.path ?? null, status: a.status, handoff: handoffOf(a) })),
    ready: fin.map((a) => ({ ...base(a), path: st.hand.get(a.address)?.path ?? null, handoff: handoffOf(a), replyAt: st.hand.get(a.address)?.replyAt ?? null, pending: !st.hand.has(a.address) || holding(st.hand.get(a.address), now), ...bar(a, "done") })),
    working: all.filter((a) => isWorking(a)).map((a) => ({ ...base(a), path: null, ...bar(a, "working") })),
    idleNoHandoff: all.filter((a) => (a.status === "idle" || a.status === "done") && !needSet.has(a.address) && !finSet.has(a.address) && !waiting(a)).length,
    alerts: { needed: deps.alertOn("needed"), finished: deps.alertOn("finished") },
    settings: settingsOf(deps, true),
    front: rec && rec.at <= now + FRONT_MS && now - rec.at < FRONT_MS ? rec.address ?? null : null,
  };
}
const settingsOf = (deps, notes) => ({ notes, counts: deps.setting("notch_counts") !== "off", glance: deps.setting("notch_glance") !== "off", floating: deps.setting("notch_floating") !== "off" });

// Writes `state` as state.json when `ok()` still holds right before the write. The write is compare-and-swap on the
// text last seen (read once, then the text this copy wrote); a refusal forgets it, so the next tick reads again and
// tries again. One write at a time per copy. True when written.
async function publish(st, deps, state, ok, key = null) {
  if (st.writing && deps.now() - st.writing.at < READ_DEADLINE_MS) return false;
  // A write still out after READ_DEADLINE_MS is given up: this one takes its place, and the old one's late end changes nothing
  // (it holds a ticket that is no longer `st.writing`), so it never overwrites the newer `expected` / `lastKey`.
  // Nor can its host write, if still in flight, overwrite the newer file: the host write is compare-and-swap on `expected`.
  // Both writes carry the same `expected` (the old text: `st.expected` only moves when a write finishes), so whichever
  // reaches the host second finds the text changed and is refused. If the newer one landed first, the late one's `expected`
  // no longer matches; if the late one landed first, the newer one is refused, forgets `expected` and reads the file again.
  // (State texts carry `at`, so a later text never equals an older `expected`.)
  const ticket = { at: deps.now() };
  st.writing = ticket;
  const current = () => st.writing === ticket;
  try {
    const file = stateFile(deps);
    let expected = st.expected;
    if (expected === undefined) expected = await deps.readTextFile(file);
    if (!ok() || !current()) return false;   // after the read: a takeover during it ends here
    const text = JSON.stringify(state);
    try { await deps.writeTextFile(file, text, expected); } catch { if (current()) st.expected = undefined; return false; }
    if (!current()) return false;
    st.expected = text; st.lastKey = key; st.lastWriteAt = state.at;
    return true;
  } finally { if (current()) st.writing = false; }
}

// Master switch turned off: one final state with settings.notes = false (folder-checked), then memory is dropped (R11, R20).
async function goOff(st, deps, now) {
  const mem = st.mem;
  if (!mem || !st.wroteNotes) { dropMemory(st); return; }
  const epoch = st.epoch;
  const status = await folderStatus(deps);
  if (st.epoch !== epoch || !mine(deps)) return;   // the tenure changed while the probe ran: its answer is stale
  st.folder = { at: now, status };
  if (status !== "private") { dropMemory(st); return; }   // off: no problem line (the firing cleared it)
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

// Gather, build and (when it changed, or when due) publish one state. `refresh` also publishes an unchanged state once the
// last write is REFRESH_MS old (the timer's job; a read landing between ticks publishes only a changed state).
async function buildAndPublish(st, deps, now, mem, ok, all, need, fin, refresh) {
  const input = gather(st, deps, now, all, need, fin);
  const prevDone = deps.shared(KEY_NOTCH_DONE) ?? {};
  const prevSeen = deps.shared(KEY_NOTCH_SEEN) ?? {};
  const { state, done, seen } = buildState(input, mem, prevDone, now, prevSeen);
  if (done !== prevDone) deps.setShared(KEY_NOTCH_DONE, done);
  if (seen !== prevSeen) deps.setShared(KEY_NOTCH_SEEN, seen);
  const key = JSON.stringify({ ...state, at: 0 });
  if (key !== st.lastKey || (refresh && now - st.lastWriteAt >= REFRESH_MS)) {
    if (await publish(st, deps, state, ok, key)) st.wroteNotes = true;
  }
}

// Who needs the owner now (owner 12-01 s69: a question shows at once). needing() counts a blocked tab only once it has
// lasted BLOCK_GRACE_MS (state.js: auto mode settles some permission prompts by itself, owner 11-12). A question never
// settles by itself, so a blocked tab still in that grace whose card has landed as a question is listed now. An approval
// in its grace is read (its note is ready the moment the grace passes) but not listed: no note, no count; so is an
// answered question card still in the log. `need`: the tabs listed; `read`: the tabs whose cards are read and kept
// (need plus every blocked tab in its grace); `fin`: finished() without the tabs promoted here (a promoted question
// never also shows as finished; an in-grace approval can still be finished, as before).
function needNow(st, deps, all) {
  const need = deps.needing(), listed = new Set(need.map((a) => a.address));
  const grace = all.filter((a) => a.status === "blocked" && !listed.has(a.address));
  const asked = new Set(grace.filter((a) => { const e = st.cards.get(a.address); return e?.read && e.card?.kind === "question" && e.card.answered !== true; }).map((a) => a.address));
  const fin = deps.finished();
  return {
    need: asked.size ? [...need, ...grace.filter((a) => asked.has(a.address))] : need,
    read: grace.length ? [...need, ...grace] : need,
    fin: asked.size ? fin.filter((a) => !asked.has(a.address)) : fin,
  };
}

// The publish-only step (R3, R8): a background read just landed, so the state is built again and written now instead
// of at the next tick. It is gated by the same claim, memory and folder checks as a firing and by the last firing
// having seen the master switch on; it takes or changes no claim and no epoch, reads and runs no action (a read
// callback has no valid `cx`, and a full firing here could consume a reenter or copy action), and shares publish()'s
// one-write-at-a-time guard (a write already running makes this a no-op: the next tick publishes). Time comes from
// deps.now(). True when a state was written.
export async function publishNow(deps = defaultDeps) {
  try {
    const st = deps.state, mem = st.mem;
    if (!mem || !st.on || deps.platform() !== "macos" || st.folder?.status !== "private" || !mine(deps)) return false;
    const ok = () => mine(deps) && st.mem === mem && st.folder?.status === "private" && st.on;
    const before = st.lastWriteAt;
    const all = deps.agents(), { need, fin } = needNow(st, deps, all);
    await buildAndPublish(st, deps, deps.now(), mem, ok, all, need, fin, false);
    return st.lastWriteAt !== before;
  } catch { return false; }   // the next tick publishes
}

// The timer's handler. Order matters and nothing slow is awaited: (1) macOS only; (2) the master switch; (3) take or
// renew the claim; (4) off: one final state; (5) the folder; (6) background reads; (7) build and publish; (8) actions.
export async function notchTimer(cx, now = Date.now(), deps = defaultDeps) {
  try { await firing(cx, now, deps); } catch (e) { recordError(deps, now, e); /* a read or build that threw: this firing is lost, the next one tries again */ }
}
// The latest timer failure is kept (`st.lastError`) and logged once per distinct message, not twice a second.
function recordError(deps, now, e) {
  try {
    const st = deps.state, message = String(e?.message ?? e);
    st.lastError = { at: now, message };
    if (st.errorsLogged.has(message)) return;
    if (st.errorsLogged.size >= 20) st.errorsLogged.clear();
    st.errorsLogged.add(message);
    (deps.log ?? console.error)(`[flockbook-notch] timer: ${message}`);
  } catch { /* the record itself never throws */ }
}
async function firing(cx, now, deps) {
  const st = deps.state;
  if (deps.platform() !== "macos") return;
  const on = await deps.readFlag();
  if (!on) st.on = false;   // a read landing between ticks may publish only while the last firing saw the master switch on
  // (3) The standing claim is mine: renewed every 2 s, same generation. Free or run out: taken, new generation. Else not mine.
  const claim = deps.quietGet(KEY_NOTCH_BUSY);
  if (claim?.token === st.token) {
    if (now - claim.at >= RENEW_MS) deps.quietSet(KEY_NOTCH_BUSY, { at: now, token: st.token });
  } else if (!claim || now - claim.at >= CLAIM_MS) {
    deps.quietSet(KEY_NOTCH_BUSY, { at: now, token: st.token });
    dropMemory(st); st.folder = null; st.epoch = nextEpoch(st.epoch);
  } else { dropMemory(st); st.epoch = nextEpoch(st.epoch); return; }
  // (4)
  if (!on) { folderProblem(deps, "off"); await goOff(st, deps, now); return; }   // off: the problem line goes too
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
  const all = deps.agents(), { need, read, fin } = needNow(st, deps, all);
  const readSet = new Set(read.map((a) => a.address)), finSet = new Set(fin.map((a) => a.address));
  // A pruned entry's read ticket goes too: the tab may need again before that read ends (or hangs), and then it reads at once;
  // the old read's live() fails, so it cannot write into the entry it detached from.
  for (const k of [...st.cards.keys()]) if (!readSet.has(k)) { st.cards.delete(k); st.inflight.delete(`card:${k}`); }
  for (const k of [...st.hand.keys()]) if (!finSet.has(k)) { st.hand.delete(k); st.inflight.delete(`hand:${k}`); }
  st.on = true;
  startReads(st, deps, now, read, fin, () => { void publishNow(deps); });
  // (7)
  if (!ok()) return;
  await buildAndPublish(st, deps, now, mem, ok, all, need, fin, true);
  // (8)
  if (ok()) void startActions(cx, mem, now, deps);
}

// ---------------------------------------------------------------------------------------------------------------
// The action runner (R1-R5, R15, R19). actions.json is written by the notch app only; the mod reads it each firing and
// never writes it. Every entry runs at most once per generation (its nonce is marked before any await), at most one task
// per note id is in flight, and a key-sending action runs only when the exact request the note was issued for is still
// the one on the screen, read fresh: the in-app buttons' own helper calls, behind guarded().
export const REQUEST_CHANGED = "Not sent: this request changed. Open the tab.";
export const AGE_MS = 30_000;      // an action is dropped when older than this (R14)
export const SKEW_MS = 2000;       // or when more than this in the future
export const actionsFile = (deps) => `${notchDir(deps)}/actions.json`;
const ACTION_KINDS = new Set(["allow", "deny", "choose", "type", "reenter", "copy", "open", "later", "switch", "answer"]);
const SWITCHES = new Set(["needed", "finished"]);
const MAX_ENTRIES = 200;           // the newest this many entries of the inbox are looked at
const MAX_TEXT = 2000;
export const UNANSWERED = "Not sent: answer every question";
const NOT_FITTING = "Not sent: that answer does not fit the questions. Open the tab.";
const INBOX_STUCK_MS = 10_000;     // an inbox read still pending after this long no longer blocks the next one

const ageOk = (at, now) => Number.isFinite(at) && now - AGE_MS <= at && at <= now + SKEW_MS;
const refusal = () => ({ header: null, end: null, lines: [{ type: "done", result: "changed", keys: "none", message: REQUEST_CHANGED }], error: null });

// Wraps one helper call (approve, answer, reenter). At the moment of the call: this copy still holds the claim for the
// same tenure and generation, the master switch is on, the folder is private (looked at now), and the action is not too
// old. Refused → a `done` line (result "changed", keys "none") and the helper is never called (R19). `at` is the
// action's time; without it no age is checked.
export function guarded(fn, mem, deps, at = null) {
  const gen = mem.generation;
  return async (...args) => {
    const st = deps.state, epoch = st.epoch;
    const ok = () => st.epoch === epoch && st.mem === mem && mem.generation === gen && mine(deps) && (at == null || ageOk(at, deps.now()));
    if (!ok()) return refusal();
    if (!(await deps.readFlag())) return refusal();
    if (!ok()) return refusal();
    const status = await folderStatus(deps);
    if (!ok()) return refusal();
    if (status !== "private") { st.folder = { at: deps.now(), status }; return refusal(); }   // the next firing treats the folder as a problem (R20)
    return fn(...args);
  };
}

// The inbox: read once per firing, parsed, one task per entry. An unreadable or unparsable file skips this firing.
export function startActions(cx, mem, now, deps) {
  if (mem.inboxAt && now - mem.inboxAt < INBOX_STUCK_MS) return Promise.resolve();
  mem.inboxAt = now;
  const st = deps.state;
  return (async () => {
    try {
      const text = await deps.readTextFile(actionsFile(deps));
      if (st.mem !== mem || !mine(deps) || !text) return;
      let doc;
      try { doc = JSON.parse(text); } catch { return; }
      if (doc?.v !== 1 || !Array.isArray(doc.actions)) return;
      for (const entry of doc.actions.slice(-MAX_ENTRIES)) runAction(cx, mem, entry, deps).catch(() => { /* one action failing leaves the others alone */ });
    } catch { /* the next firing reads again */ } finally { mem.inboxAt = 0; }
  })();
}

// One action. Everything up to the first await is synchronous, so the nonce and the note's in-flight mark are set before
// anything else can run. Nothing is said back for an action that is ignored (wrong generation, stale, repeated, unknown
// id, a kind the note does not offer, switch off): the app shows "No answer" by itself.
export async function runAction(cx, mem, entry, deps) {
  const st = deps.state;
  if (!entry || typeof entry !== "object" || typeof entry.nonce !== "string" || !entry.nonce || typeof entry.kind !== "string") return;
  if (entry.generation !== mem.generation) return;
  if (mem.nonces.has(entry.nonce)) return;
  // A future-dated entry keeps its nonce until 60 s past its own time, so pruning can never let it run later.
  mem.nonces.set(entry.nonce, Number.isFinite(entry.at) ? Math.max(deps.now(), entry.at) : deps.now());
  if (!ageOk(entry.at, deps.now()) || !ACTION_KINDS.has(entry.kind) || entry.kind === "later") return;
  const gen = mem.generation;
  const fresh = () => st.mem === mem && mem.generation === gen && mine(deps) && st.folder?.status === "private" && ageOk(entry.at, deps.now());
  const say = (text) => { mem.results.set(entry.nonce, { text, at: deps.now() }); void publishNow(deps); };   // the result shows at once, not on the next tick
  let id = null, binding = null;
  if (entry.kind !== "switch") {
    id = typeof entry.noteId === "string" ? entry.noteId : null;
    binding = id ? mem.ids.get(id) : null;
    if (!binding || !binding.actions.includes(entry.kind) || mem.busy.has(id)) return;
    // A finished note's binding is kept through a short need blip (so the notch does not show it again): while the tab is
    // needing, only Open goes through; Re-enter or Copy there would act on a tab sitting on an approval.
    if (binding.kind.startsWith("finished") && mem.needing.has(binding.address) && entry.kind !== "open") return say(REQUEST_CHANGED);
    mem.busy.add(id);
  }
  const c = { cx, mem, entry, deps, id, binding, fresh, say };
  try {
    if (!(await deps.readFlag()) || !fresh()) return;
    if (entry.kind === "switch") {
      if (!SWITCHES.has(entry.text) || (entry.choice !== 0 && entry.choice !== 1)) return;
      await deps.setAlert(entry.text, entry.choice === 1);
    } else if (entry.kind === "open") deps.openAgent(binding.address);
    else if (entry.kind === "copy") await copyPrompt(c);
    else if (entry.kind === "reenter") await reenterRun(c);
    else await answerKey(c);
  } finally { if (id) mem.busy.delete(id); }
}

// What the helper's reply says, in the in-app buttons' words (cards.js act()). `stopped`: the text for "another agent".
function wording(res, stopped) {
  const done = res?.lines?.find((l) => l?.type === "done");
  const ask = res?.error ? helperAskOf(res.error) : null;
  if (ask) return HELPER_NOT_SENT(ask.err.install.machine);
  if (res?.error) return cannotType(res.error.message) ? res.error.message : REQUEST_CHANGED;
  if (done?.result === "sent") return "Sent";
  if (agentChanged(done)) return stopped;
  if (done?.result === "changed") return REQUEST_CHANGED;
  return done?.message || "The keys did not go out.";
}

// allow, deny, choose, type, answer: the card and the conversation log are read fresh; both must still be what the id was
// issued for (R15), and the question's own rules still hold. Then the id is consumed and the helper call goes out.
async function answerKey(c) {
  const { mem, entry, deps, id, binding, fresh, say } = c;
  const kind = entry.kind, address = binding.address, approval = kind === "allow" || kind === "deny";
  if (mem.spent.get(binding.key) > deps.now() - SPENT_MS) return say(REQUEST_CHANGED);
  let text = "";
  if (kind === "type") { text = oneLine(typeof entry.text === "string" ? entry.text.slice(0, MAX_TEXT) : ""); if (!text) return; }
  if (kind === "choose" && !Number.isInteger(entry.choice)) return;
  let picks = null, texts = null;   // kind "answer": per question the picks and the own answer, checked against the questions the id was issued for
  if (kind === "answer") {
    const qs = binding.questions;
    if (!Array.isArray(qs) || !Array.isArray(entry.picks) || !Array.isArray(entry.texts) || entry.picks.length !== qs.length || entry.texts.length !== qs.length) return say(NOT_FITTING);
    picks = [];
    for (const [qi, q] of qs.entries()) {
      const p = entry.picks[qi];
      if (!Array.isArray(p) || !p.every((i) => Number.isInteger(i) && i >= 0 && i < q.choices.length) || new Set(p).size !== p.length || (!q.multi && p.length > 1)) return say(NOT_FITTING);
      picks.push(new Set(p));
    }
    if (!entry.texts.every((t) => typeof t === "string")) return say(NOT_FITTING);
    texts = entry.texts.map(oneLine);
    if (texts.some((t) => t.length > MAX_TEXT)) return say(`Not sent: an own answer is longer than ${MAX_TEXT} characters. Shorten it, or answer in the terminal.`);
    if (qs.some((_q, qi) => !picks[qi].size && !texts[qi])) return say(UNANSWERED);
  }
  const [r, h] = await Promise.all([Promise.resolve().then(() => deps.card(address)).catch(() => null), Promise.resolve().then(() => deps.readHandoff(address)).catch(() => null)]);
  if (!fresh()) return;
  if (!r) return say(REQUEST_CHANGED);
  const ask = r.error ? helperAskOf(r.error) : null;
  if (ask) return say(HELPER_NOT_SENT(ask.err.install.machine));
  if (r.error) return say(REQUEST_CHANGED);
  const card = (r.lines ?? []).find((l) => l?.type === "card");
  const path = h && !h.problem ? h.seen?.path ?? null : null;
  const want = approval ? "approval" : "question";
  if (card?.kind !== want || binding.kind !== want || card.answered === true || !card.request || card.request !== binding.request
    || !path || path !== binding.path || !noteFor(card, path).actions.includes(kind)) return say(REQUEST_CHANGED);
  let answers = null;
  if (kind === "answer") {
    // The questions on the card now must be the ones the id was issued for (R4): a changed set sends nothing.
    if (JSON.stringify(noteFor(card, path).questions) !== JSON.stringify(binding.questions)) return say(REQUEST_CHANGED);
    // As the Herdr card does it: a pick and an own answer on one question both go out (cards.js answersFor).
    const others = new Map(texts.flatMap((t, qi) => (t ? [[qi, t]] : [])));
    const cant = untypeable(others, card.question);
    if (cant) return say(UNTYPEABLE(cant));
    const review = reviewBlocked(card.question, others);
    if (review) return say(review === "option" ? REVIEW_OPTION : REVIEW_OWN);
    answers = answersFor(card.question, new Map(picks.map((p, qi) => [qi, p])), others);
    if (!answers) return say(UNANSWERED);
  } else if (!approval) {
    const options = card.question?.questions?.[0]?.options ?? [];
    const others = new Map(kind === "type" ? [[0, text]] : []);
    if (kind === "choose" && !(entry.choice >= 0 && entry.choice < options.length)) return;
    const cant = untypeable(others, card.question);
    if (cant) return say(UNTYPEABLE(cant));
    const review = reviewBlocked(card.question, others);
    if (review) return say(review === "option" ? REVIEW_OPTION : REVIEW_OWN);
    answers = answersFor(card.question, new Map([[0, new Set(kind === "choose" ? [entry.choice] : [])]]), others);
    if (!answers) return;
  }
  if (mem.ids.get(id) !== binding) return;
  mem.spent.set(binding.key, deps.now());   // the next firing re-issues an id for the same standing request: that one must not answer it again
  mem.ids.delete(id);   // single use: a replay finds no id (R2)
  const send = approval ? () => deps.approve(address, card.request, kind === "allow") : () => deps.answer(address, card.request, answers);
  const res = await guarded(send, mem, deps, entry.at)();
  const refused = res?.lines?.find((l) => l?.type === "done");
  if (!res?.error && refused?.keys === "none") mem.spent.delete(binding.key);   // any reply that says no key was typed (changed, busy, no identity): the request still stands and is not spent; no `keys` field (an old helper): stays spent
  say(wording(res, approval ? AGENT_CHANGED : STOPPED_ANSWER));
}

// Clear & re-enter: the run the in-app buttons use (reenter-run.js). The reply is read fresh; its prompt and log must be
// the bound ones; reenter() reads it again itself and the helper call goes through guarded() (R19).
async function reenterRun(c) {
  const { cx, mem, entry, deps, id, binding, fresh, say } = c;
  const address = binding.address;
  const clip = typeof cx?.write_to_clipboard === "function" ? cx : null;
  const [has, r] = await Promise.all([Promise.resolve().then(() => deps.hasCommand("reenter")).catch(() => false), Promise.resolve().then(() => deps.readHandoff(address)).catch(() => null)]);
  if (!fresh()) return;
  if (!clip) return say(COPY_FAILED);
  const working = statusNow(deps.agents().find((a) => a.address === address)) === "working";   // not a finished turn whose shell still runs
  if (working || !r || r.problem || r.prompt !== binding.prompt || r.seen?.path !== binding.path || !canReenterRead(r, reenterRuns.get(address), has)) return say(REQUEST_CHANGED);
  if (mem.ids.get(id) !== binding) return;
  const started = begin(address, r);
  if (!started) return;   // a run is already on in this tab
  mem.ids.delete(id);
  try {
    await reenter(cx, address, started, clip, { reader: (a) => deps.readHandoff(a), reenterer: guarded((a, p, s) => deps.reenterHelper(a, p, s), mem, deps, entry.at) });
  } catch { /* reenter() ends its own run; what it left is read below */ }
  const run = reenterRuns.get(address);
  if (run?.id !== started.id) return say(CHANGED);   // the run was released: the reply changed
  if (run.state !== "done") return;
  say(run.result === "sent" ? "Sent" : run.message === REQUEST_CHANGED ? REQUEST_CHANGED : run.note || REQUEST_CHANGED);
}

// Copy: the prompt the note was issued with, the full hand-off file when it names one (read on the tab's machine).
async function copyPrompt(c) {
  const { cx, deps, binding, fresh, say } = c;
  let text = binding.prompt;
  if (!text) return;
  if (binding.file) {
    const r = await Promise.resolve().then(() => deps.readFull(binding.address, binding.file)).catch(() => null);
    if (r?.text) text = r.text;
  }
  if (!fresh()) return;
  try { cx.write_to_clipboard(text); say("Prompt copied"); } catch { say(COPY_FAILED); }
}

export const defaultDeps = {
  state: newWriterState(),
  now: () => Date.now(),
  platform: () => { try { return window()?.platform ?? null; } catch { return null; } },
  appHome, exec, readTextFile, writeTextFile, shared, setShared, quietGet, quietSet,
  readFlag: readNotchFlag,
  card: (address) => sidecar.card(address), readHandoff,
  approve: sidecar.approve, answer: sidecar.answer, reenterHelper: sidecar.reenter, hasCommand: sidecar.hasCommand,
  readFull, openAgent, setAlert,
  agents, needing, finished, askLine: (address) => askLine(askOf(address)),
  progressOf, progressOn, nowOf, needReason, waitOf: (a) => waitKind(overlays(a)),
  setting, alertOn, log: (message) => console.error(message),
  window, focused, shownScreen, currentAgent,
};
