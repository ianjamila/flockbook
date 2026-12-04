# Flockbook in the MacBook notch: design

Date: 2026-11-29 · Branch `custom/flockbook-herdr-plus` (plus build) · Status: APPROVED by the owner 2026-11-29 (four switches; Fable plan pass)
Approved mockups: https://claude.ai/artifact/LusEZ8sEg1kx1xpDJXHQgk (boards "Try it", "Every state", "Notch")

## 1. Intent

The owner runs many agent tabs in Herdr. Today a tab that needs them (an approval, a question) or finishes shows as
a Herdr corner note plus a macOS banner, and acting on it means switching to Herdr and finding the tab. The owner
asked (11-29) for those notes to live around the MacBook Pro 16 notch, Dynamic-Island style, "as elegant and
professional as possible", and to act on them right there: allow or deny, answer, clear and re-enter, copy the
re-entry prompt, open the tab. A hover "glance" shows the whole flock at once. Herdr's Settings get switches to turn
the notch notes and graphics on and off.

Success: the owner can handle most approvals, questions and re-entries without leaving what they are doing, never
misses a "needs you", and nothing is ever typed into the wrong terminal.

## 2. Goals, non-goals, anti-goals

Goals
- G1 Notes in the notch for **Needs you** (approval, question, plan) and **Finished** (with or without a hand-off),
  with the actions of the mockups (section 6).
- G2 Activity counts beside the notch while idle: blue working · amber needs you · green ready to continue.
- G3 Glance on hover (and ⌥Space): Needs you, Working, "Ready to continue · N" (Re-enter + Copy per row),
  "+ N idle tabs with no hand-off", the two alert switches, weekly limits.
- G4 On/off switches in Flockbook Settings → Alerts, also settable from a terminal (`cnotify notch on|off`).
- G5 No notch on the screen (lid closed on an external display, or a Mac without one): a floating pill at the top
  centre, if that switch is on.

Non-goals
- Windows / Linux (the mod keeps working there; it simply writes no notch state).
- Typing free text into a running agent from the notch (only answers to a question card, via its "Type an
  answer…" field, which uses the existing `answer` path and its checks).
- Replacing Herdr's in-window corner notes; they stay, and follow the existing alert switches.
- Distributing the notch app to other users (plus build, owner's Mac only; no notarisation in this work).

Anti-goals (a failure even if it "works")
- A key typed into a terminal the owner did not see on the note (wrong tab, changed prompt, stale note).
- Any program that could not already type into a terminal gaining a way to approve something (other users, other
  machines, a web page). Same-user programs can already press keys with `hc keys`; the owner accepted that level
  2026-11-29 ("one click is enough"). See section 13 R1.
- Two banners for one event (macOS banner + notch note), or a notch that steals focus from the app being typed in.
- A notch that looks bolted on: jitter, wrong corner radius, a gap under the notch, flashing on every refresh.

## 3. Constraints

- A Herdr mod can only draw inside the Herdr window (herdr AGENTS.md: no drawing outside the block except
  overlays), so the notch is a separate native macOS app.
- The layout root's `"toast": "flockbook"` already makes Flockbook receive every Herdr note (alerts.js `ToastView`).
- Several copies of the mod can run at once (one per view/window); shared state goes through `shared()` keys, and a
  single writer is elected the way the About writer is (`ai.js` `KEY_BUSY` = `flockbook.about.busy`, lock with token
  and expiry; `asks.js` claim).
- Keys reach terminals only through the Rust helper `flockbook-modfeed` (`sidecar.js`): `approve`, `answer`,
  `reenter` check the agent, the conversation and the prompt on screen before any key.
- Owner's alert truth files: `~/.claude/notify-finished`, `~/.claude/notify-needed` (alerts.js `flagPath`,
  `alertOn`, `setAlert`). The owner has `finished` OFF today (counts only, no note).
- `~/.claude/hooks/notify.mjs` (macOS banner via terminal-notifier) is guard-protected: Claude cannot edit it; a
  change ships as an owner-run installer.
- Swift: package `HerdrDesk` (swift-tools 6.2, macOS 15) already builds `flockbook-notify` and
  `flockbook-statusline` on `HerdrKit`; HerdrKit has unit tests (`HerdrKitTests`).
- Live mod = this branch except `overview.js` (another session's 4e03a12); deploy with
  `~/claude-notes/herdr/scratch/plus-s15/deploy.mjs`, never `--force` over it.

## 4. Approaches considered

1. **Mod-mediated file bridge (chosen).** One copy of the mod writes the notch's state to a file; the notch app
   writes clicked actions to an inbox file; the mod runs them through the existing paths (cards.js approve/answer,
   reenter-run.js, finished.js copy, open tab). Trade-offs: works only while Herdr runs (that is where the notes come
   from anyway); a click lands within one mod tick (~1 s). All note logic stays in one place and every key still
   goes through the helper's checks.
2. **Notch app talks to the helper directly** (`flockbook-modfeed serve` on 127.0.0.1, or exec the sidecar). Faster
   clicks, independent of Herdr. Rejected: the "which note, which hand-off, what counts" logic would be written a
   second time in Swift and drift; `serve` trusts a Tailscale identity header, so local use would need a new auth.
3. **A third-party notch app** (NotchNook, Boring Notch style widgets). Rejected: no way to carry approvals safely,
   and the look is theirs, not the approved mockups.

## 5. Architecture

```
Herdr ──notes──▶ Flockbook mod (ToastView + views)            ~/.config/herdr-app/flockbook/notch/
                   │  notch.js (elected writer, every tick)  ──▶ state.json   (mode 600, atomic rename)
                   │                                       ◀── actions.json (written by the app, mode 600)
                   ▼                                                  ▲  │
   existing paths: cards approve/answer, reenter-run, copy, open      │  ▼ DispatchSource watch
                   │                                        flockbook-notch.app (LaunchAgent dev.flockbook.notch)
                   ▼                                          NotchPanel (SwiftUI in NSPanel) + HerdrKit NotchModel
   flockbook-modfeed (helper) checks agent + prompt, then types        heartbeat.json ──▶ notify.mjs hand-over
```

### 5.1 Mod side: new `notch.js`
- **Its own 1 s timer**, registered in the top view next to the existing ticks (top.js ~123-134; there is no 1 s
  tick today: asks 15 s, About 60 s, redo poll 2 s). Runs only when the notch switch is on and the platform is
  macOS. The top bar is mounted whenever a Herdr window is open; with no Herdr window there are no notes (accepted:
  section 4). *(Builder check; my call.)*
- Single writer: its own shared claim `flockbook.notch.busy` ({ at, token }) with a **short expiry (5 s, renewed
  each tick)**, not the About lock's 150 s or the asks lock's 5 min, so a reload leaves the notch dead for 5 s at
  most. Exactly one copy writes the state and reads the inbox. *(My call.)*
- **Where notes come from: agent state, not Herdr's toasts.** The notes and counts come from the same data as the
  Needs you and Finished pages (`agents()` status + `sidecar.card` as needs.js / finished.js read them), so nothing
  depends on whether Herdr showed a corner note. The `needed` / `finished` alert switches then decide whether a kind
  gets a note. *(Builder check; my call.)*
- Writes `state.json` only when its content changed, with `writeTextFile(path, text, expected)` (the kit's atomic
  replace with compare-and-swap; the writer keeps the last text it wrote as `expected`, and on a rejected write
  re-reads and retries next tick). The mod has no chmod/mkdir: the **app** creates the folder (section 5.4).
- Every note gets a **mod-issued note id** (random 128-bit, base64url) remembered in a shared map with what it
  stands for: kind, terminal address, request id (approval/question), conversation path + the full re-entry prompt
  text (hand-off; kept in memory only, never written to `state.json`), created at, expires at (approval/question:
  while the card stands; finished: 10 min).
- Reads `actions.json` each tick and runs each new entry through section 7's checks, then the existing path. The mod
  never writes `actions.json` (the app is its only writer). Results go back into `state.json` as a `result` on that
  note ("Sent", "Prompt copied", "Not sent: …" with the existing wording from cards.js / reenter-run.js).

### 5.2 `state.json` (mod → app), version 1
```json
{ "v": 1, "at": 1764400000000, "writer": "<token>",
  "settings": { "notes": true, "counts": true, "glance": true, "floating": true },
  "counts": { "working": 3, "needs": 1, "ready": 2 },
  "notes": [ { "id": "…", "kind": "approval|question|plan|finished|finishedHandoff",
               "title": "Needs you · <session title>", "where": "<workspace> · <machine if remote>",
               "detail": "<tool + command, or the question>", "choices": ["…"], "multi": false,
               "allowsTyping": true, "createdAt": 0, "result": null } ],
  "glance": { "needs": [ {"id": "…", "title": "…", "where": "…"} ], "working": [ … ],
              "ready": [ {"id": "…", "title": "…", "where": "…", "age": "12 min"} ], "idleNoHandoff": 4,
              "alerts": { "needed": true, "finished": false }, "limits": { "week": "62%", "resetsIn": "2 d" } } }
```
Glance rows carry note ids too, so Re-enter / Copy / Open from the glance use the same action path.

### 5.3 `actions.json` (app → mod)
`{ "v": 1, "actions": [ { "nonce": "…", "noteId": "…", "kind": "allow|deny|open|later|choose|type|reenter|copy|switch",
"choice": 0, "text": "…", "at": 0 } ] }`. The app appends, keeps entries 30 s, then prunes; single use comes from the
note id being consumed (section 7). `switch` toggles an alert switch from the glance (`setAlert`).

### 5.4 Native app `flockbook-notch`
- New SwiftPM executable target `flockbook-notch` (depends on HerdrKit), wrapped by a script into
  `~/Applications/Flockbook Notch.app` (Info.plist `LSUIElement` = 1, `NSFocusStatusUsageDescription`), ad-hoc
  signed; started by LaunchAgent `dev.flockbook.notch` (KeepAlive, like `dev.flockbook.serve`).
- **HerdrKit `NotchModel`**: pure state (decode `state.json`, decide what shows: idle / counts / note / two waiting /
  glance / confirmation; hover timers; expiry) so it is unit-tested without a screen.
- **Window**: borderless, non-activating `NSPanel` at status-bar level, `canJoinAllSpaces` + `fullScreenAuxiliary`,
  never key unless the "Type an answer…" field is used (then it becomes key only for that field and gives focus back
  after). Geometry from `NSScreen.safeAreaInsets.top` and `auxiliaryTopLeftArea` / `auxiliaryTopRightArea`; the
  shape grows out of the notch with matching corner radius; spring animation; Reduce Motion → fade only.
- **Screens**: the screen with a notch while it is connected; otherwise the main screen as a floating pill (if
  "floating" is on), else nothing.
- Writes `heartbeat.json` ({ pid, at }) every 5 s; watches `state.json` with a DispatchSource; no network.
- **Owns the folder**: at launch it creates `notch/` with mode 700 (or refuses to run, and says so in its log, if the
  folder is a symlink, owned by someone else, or group/world-accessible). It is the only writer of `actions.json`
  and `heartbeat.json` (mode 600, atomic replace); it appends actions and drops entries older than 30 s.

### 5.5 Banner hand-over (owner-run)
`notify.mjs` already skips its banner when Herdr is the front app and the session runs in Herdr (notify.mjs ~47-50,
~339). The new rule: it also skips the banner **for sessions running in Herdr** while `~/.claude/notify-notch` is on
AND `heartbeat.json` is under 15 s old, so one event never gives two alerts. VS Code sessions (the notch can't act on
them) keep their banners. If the app dies, banners come back by themselves. The hook is guard-protected → shipped
as an installer script the owner runs once (`!` command), with a dry-run diff first; the same installer adds
`cnotify notch on|off` to `~/.local/bin/cnotify` (owner's script, outside this repo). *(Builder check; my calls.)*
`~/.claude/notify-notch` absent = on, like the other alert files (`alertOn`): the switch only matters once the app
is installed.

## 6. Behaviour (from the approved mockups)

| State | Shows | Actions |
|---|---|---|
| Idle | nothing, or the counts beside the notch (switch) | hover → glance |
| Approval | tool + command, tab, workspace | **Allow once** · Deny · Open · Later |
| Question / plan | the question and its choices | pick a choice · **Type an answer…** · Open · Later |
| Finished with hand-off | session title, "Ready to continue" | **Clear & re-enter** (⌘⏎) · Copy prompt · Open tab · Later (auto-hides after 8 s) |
| Finished, no hand-off | session title | Open · Later (8 s) — only while the `finished` alert is on |
| Two or more waiting | the oldest note + "1 more" | the note's actions; the next shows after |
| After an action | "Sent" / "Prompt copied" / the "Not sent: …" reason | — |
| Glance (hover, ⌥Space) | Needs you, Working, Ready to continue · N (Re-enter + Copy per row), + N idle tabs with no hand-off, alert switches, weekly limits | Esc closes |

The `needed` / `finished` alert switches decide whether a kind gets a note at all (as for corner notes); the counts
always count.

## 7. Safety of actions (the risky part)

An action runs only if ALL hold, checked by the mod, then the helper's own checks still apply:
1. The note id was issued by this mod and is still in its shared map (unknown id → ignored and logged).
2. **Single use by consuming the note id**: a key-sending action (allow, deny, choose, type, reenter) removes the
   note id from the map before it runs, so a replayed entry finds no id. A reload empties the map, which voids every
   outstanding id (no replay across reloads). `at` must be within 30 s of now and not in the future (+2 s skew).
   Copy / Open / Later don't consume the id. *(Builder check; my call: replaces a nonce list that a reload would lose.)*
3. For approval/question: the card's request id now is the one the note was issued for (`sidecar.card`), else
   "Not sent: this request changed. Open the tab."; the helper then re-checks the prompt on screen before any key.
4. For re-enter: the existing `reenter-run.js` begin/lock and `sidecar.reenter` with the expected conversation path;
   the prompt read now must equal the text remembered with the note (no hash; else `CHANGED`).
5. Files: the app creates `notch/` mode 700 (section 5.4). The mod checks the folder with `exec("/usr/bin/stat", …)`
   when it takes the writer claim and once a minute after: not a symlink, owned by the user, mode 700; otherwise it
   reads no actions and puts "Notch folder is not private: actions are off" in `state.json`. *(The kit has no
   stat/chmod: my call.)*
6. Remote tabs (`machine/tN`): same paths and checks as the in-app card, through that machine's helper; with no
   helper there, the existing "Not sent: the Flockbook helper on <machine> has to be installed…" note.

What this does not stop: a program already running as the owner can write the inbox, but it would also need a
current note id, which lives only in `state.json` (600) and the mod's memory; such a program could equally type
into the terminal directly, so no new power is granted. Stated in the doc for the reviewers.

## 8. Settings (Flockbook Settings → Alerts, new part "NOTCH")

Four switches (owner approved 2026-11-29):
- **Show notes in the notch** (master; truth file `~/.claude/notify-notch`, `cnotify notch on|off`). Off → the mod
  writes no state, the app hides, banners come back.
- **Activity counts beside the notch**.
- **Glance on hover**.
- **Floating note without a notch**.

## 9. Polish (B5)

- No note when Herdr is in front showing that very tab.
- Follow Focus / Do Not Disturb: notes queue silently, counts still update.
- A note closes by itself when answered elsewhere (card gone or request id changed).
- Hover opens the glance after ~250 ms; leaving closes it after ~400 ms.
- Remote tabs show their machine name in `where`.
- The "blocked" sound only for Needs you (existing alerts.js `SOUND`), played by Herdr as today, not by the app.

## 10. Testing

- Mod (node test runner, existing stubs): writer election (one writer across two copies); state written only on
  change; action checks 1–5 each with an allow and a deny case (unknown id, replayed action, reload voids ids, stale `at`, changed
  request id, bad file mode); a settings test that "off" stops the writes.
- HerdrKit `NotchModel` unit tests: decode v1, unknown fields ignored, state priority (approval over finished,
  oldest first, "1 more"), auto-hide timer, expiry.
- Manual on the Mac with THROWAWAY tabs only: approval allow/deny, question choice + typed answer, re-enter, copy,
  open, lid-closed floating pill, Focus on.

## 11. Owner answers (2026-11-29)

- Four switches as in section 8. Plan review: Codex at effort high, then one Fable pass on the plan.


## 12. Left to the builder

Exact Swift view structure and animation curves (match the mockups); the bundle script; where `cnotify` lives and
how it gains `notch`; weekly-limits source (usage.js); log format.

## 13. Revisions after the Codex plan review (2026-11-29; these override the sections above where they differ)

- R1 Trust level (owner decision 2026-11-29: one click in the notch is enough). A same-user program could forge an
  action, but it can already press keys with `hc keys <t> <keys…>` / `hc send` (verified). Everything below still
  makes one observed click authorise at most one action on the exact request shown.
- R2 Volatile ids and generations: note ids, their bindings and the remembered prompts live only in the elected
  writer's module memory (a Map in notch.js), never in `shared()` (it persists across reloads). Each time a copy
  takes the writer claim, and on each off→on of the master switch, it draws a fresh random `generation`, written in
  `state.json`; an action must carry it, and any other generation is ignored.
- R3 Exclusive execution: one tick in flight per copy; ownership (`claim.token === mine` and not expired) is
  re-checked after every awaited read and right before each helper call or state write, as ai.js does; the master
  switch and the action's age are re-checked at dispatch.
- R4 Immutable binding: an id is bound to { generation, machine-qualified address, the agent's session id, request
  id, kind, the actions offered }; re-enter also binds conversation path + prompt. Any change makes a new id and drops
  the old one. At dispatch the session id and request id read fresh must equal the bound ones.
- R5 Once per action: every action nonce runs at most once per generation (all kinds, copy/open/switch included).
  Results are keyed by nonce and kept 10 s in `state.json` (`results`), so "Sent" shows even after the card left.
- R6 Supported cards: approval (not `answered`) → Allow once / Deny; a question card with one question, `unread` 0,
  no `blocked`, single-select → its choices + "Type an answer…"; anything else (multi-select, several questions,
  unread > 0, blocked, a plan, an unknown kind) → Open and Later only, with the line "Answer this one in Herdr".
  Test fixtures come from herdr-app/docs/protocol.md `card` examples.
- R7 Finished events: a completion is the agent's status turning to `done` (tracked per address in writer memory,
  with its time). Notes: `finishedHandoff` with a hand-off, `finished` otherwise (only while the finished alert is
  on); expiry 10 min after the completion, never re-issued for the same completion. Glance "Ready to continue" rows
  come from `finished()` whatever the alert switch says, and carry their own ids.
- R8 Liveness: `state.json` is rewritten when it changes AND at least every 3 s, so a standing approval stays live;
  the app treats > 10 s as gone. The app's heartbeat says whether it is presenting (`presenting`: a notch screen or
  the floating pill allowed, notes on). Banner hand-over needs all of: master on, heartbeat < 15 s with
  `presenting: true`, `state.json` < 10 s, and a needed/finished ping of a session running in Herdr. Review-completion
  banners and VS Code sessions are never suppressed.
- R9 Folder, fail closed: the mod inspects the folder (a directory, not a symlink, owner = user, mode 700) every 10 s
  and right before each key-sending dispatch; on failure it neither writes nor reads, and Settings → Notch shows
  "Notch folder is not private: notes and actions are off". The folder's mode is the boundary; files inside may carry
  the umask's mode.
- R10 Front tab: the top view records `{ address, at }` only while its window is active (an inactive window never
  overwrites); "front" = a record < 2 s old. `address` = the agent Flockbook's chat shows, else `focused().terminal`.
  The timer passes its spawned `cx` to the tick (Copy and re-enter need it).
- R11 Switches: the mod reads `~/.claude/notify-notch` every tick, so `cnotify notch off` acts within 1 s; on → off
  writes one final state with `settings.notes = false` and stops. The app watches the parent folders (the files may
  not exist yet) plus a 2 s poll fallback.
- R12 Hover: the glance opens only from the idle/counts shape or ⌥Space; hovering a shown note never swaps it. While
  the pointer is on a note's buttons or its text field has focus, that note is pinned: it stays even if a newer one
  arrives, until it leaves the state, the owner acts, or Esc. A draft belongs to its note id and goes with it.
- R13 Rollback: the hand-over installer has `--restore` (puts the `*.pre-notch` backups back only if each file still
  equals what the installer wrote; otherwise prints the diff and refuses). Deploy output is read for errors, not
  trusted on its exit code.
- R14 Time: epoch milliseconds on the wire; usage resets (seconds) ×1000; an `at` more than 2 s in the future is
  rejected.

## 14. Revisions after the Codex recheck and the Fable pass (2026-11-29; override sections 1–13 where they differ)

- R15 Request identity: Herdr gives no session id (`AgentInfo` has none; the card has none). The binding uses the
  conversation log path from `sidecar.feed` (as handoff-read.js reads `seen.path`), read when the id is issued and
  again right before dispatch; no path → Open/Later only. Identical successive prompts in the same conversation share
  a request id: the helper's own screen check, its `answered` claim and its per-tab key lock (cards.rs, answered.rs,
  keylock.rs) give the notch the same guarantee as Flockbook's in-app Allow button today, no less.
- R16 Clipped approvals: an approval whose `title` is herdr-core's `CLIPPED_TITLE`, whose `command` is empty, or whose
  command ends with the cap's "…" (`rows::TEXT_CAP` = 20 000) gets Open/Later only ("Read it in the terminal").
- R17 Every Needs-you tab gets a note: with no helper card (merge / extra-round asks, MCP requests) it is `other`
  with the ask's line and Open/Later.
- R18 Slow work never stalls the notch: the timer handler renews the claim and reads the master flag before anything
  else, even while slow work runs. Re-claiming one's own token keeps the generation. Card reads run per address in
  the background (one in flight each); each action runs as its own task. State is published from what is cached, so
  a 12 s remote read or an 18 s Clear & re-enter never stops renewal, publication or the off switch.
- R19 Last-moment checks for re-enter: the `reenterer` handed to `reenter()` is a guard that re-checks ownership,
  generation, master switch, folder and age at the moment of the helper call; refused → zero keys and a result.
- R20 Folder trust failure draws a new generation (every pending entry dies); the off-state write is folder-checked
  too.
- R21 Shared writes: the claim is renewed every 2 s with a 6 s expiry; the flag cache and the front record are written
  only on change (front: or when over 1 s old). `setShared` redraws every mod and is persisted, so no 1 Hz writes.
- R22 Front tab: recorded from each top view's 1 s timer (not render) using the global `window()?.active`; address =
  the visible Flockbook view's agent, else `focused()?.terminal`.
- R23 Finished across takeovers: completion times (non-actionable) are kept in `shared("flockbook.notch.done")`
  (written on change); a fresh writer seeds `lastStatus` from the current statuses silently, so a reload neither
  re-pops old finishes nor loses a recent one.
- R24 Keys in the app: the panel is an `NSPanel` subclass with `canBecomeKey = true`; ⌘⏎ and Esc work only while the
  panel is key (never global); ⌥Space is the one global hotkey, changeable, and its registration result is logged.
- R25 Focus / Do Not Disturb: NOT followed. Reading Focus needs Apple's Communication Notifications entitlement, which
  an ad-hoc signed home build cannot carry. Notes show during Focus; the master switch hides them. (Owner told.)
- R26 No answer: the app shows "No answer: check the tab" when its own action gets no result within 30 s.
- R27 Banner hand-over: the ordinary needed/finished caller passes an explicit `handover` flag to `ping()`;
  `reviewBanner` never does. The banner is dropped only when `state.json` already lists a note for that terminal
  (state carries `noteTerminals`), so the 10 s blocked grace never leaves a silent gap. Restore puts back only the
  files the install changed (a manifest), so a half-done install can be undone.
- R28 Random ids come from the kit's `crypto` module (`randomBytes` / `webcrypto`), proven under `herdr-app check`.
