import Foundation

// What the app remembers between frames: which notes the owner dismissed, which note is pinned, the first time each
// note was shown (for the finished auto-hide), the typed drafts, and the nonces of its own actions (for "Sent" /
// "No answer"). A value type with no timers so every rule is unit-tested.

public struct NotchSession: Sendable {
    /// Only these kinds write a result into `state.json`; open / later / switch are fire-and-forget (ruling 7), so
    /// tracking them would show a false "No answer" after 30 s.
    public static let resultKinds: Set<String> = ["allow", "deny", "choose", "type", "answer", "reenter", "copy"]
    /// How long a result stays on screen once this app first sees it.
    public static let confirmationHoldMs: Int64 = 2_500
    /// How long "No answer: check the tab" stays once it appears.
    public static let noAnswerHoldMs: Int64 = 4_000
    /// A nonce older than this is forgotten whatever happened to it.
    public static let tooLongMs: Int64 = 120_000
    /// A note or row fully drawn for less than this long ignores answer-type clicks: the owner may have aimed at what
    /// stood there a moment ago (a note left and the queued one took its place; a row was removed and the next slid
    /// up; a confirmation or the glance covered a note and it came back).
    public static let answerClickGuardMs: Int64 = 500
    /// How long the shape takes to grow out of the notch (the spring in `NotchRootView`, settled). The guard counts
    /// from the end of it: what is still growing is not yet "drawn".
    public static let growAnimationMs: Int64 = 400
    /// Kinds that answer a request or act on a tab; open / later / copy / switch are never held back.
    public static let guardedKinds: Set<String> = ["allow", "deny", "choose", "type", "answer", "reenter"]
    /// Kinds that need no answer from the mod, so they work while another action on the note waits for its result.
    public static let busyAllowedKinds: Set<String> = ["open", "later"]

    public var dismissed: Set<String> = []
    /// note id → when this app first showed it (drives the 8 s hide of a finished note).
    public var shownSince: [String: Int64] = [:]
    /// Note ids and glance Ready row ids on screen right now → the frame that uncovered them. Gone when covered.
    private var uncoveredAt: [String: Int64] = [:]
    /// The same ids → when the grow animation had ended (the frame that saw it end); the 500 ms guard counts from here.
    public private(set) var drawnSince: [String: Int64] = [:]
    public var pinned: String?
    public var drafts: [String: String] = [:]
    /// The several-question answers in progress (#9), keyed by the request (not the note id).
    public var answerDrafts = NotchAnswerDrafts()
    /// nonce → when this app sent it. Only result-writing kinds.
    public private(set) var myNonces: [String: Int64] = [:]
    /// note id → (nonce, at) of the newest result-writing action on it.
    private var lastSent: [String: (nonce: String, at: Int64)] = [:]
    /// nonce → what the owner clicked on (the note as it stood, or the Ready row's title and place), for as long as the nonce is
    /// tracked. The mod spends the clicked id at once and re-issues the request under a new one: "Sending…" must not depend on the
    /// old id still being in `state.notes`.
    private var sent: [String: SentSnapshot] = [:]
    private struct SentSnapshot {
        var at: Int64
        var note: NotchNote?
        var title: String
        var place: String
    }
    private var resultSeenAt: [String: Int64] = [:]
    private var noAnswerSince: [String: Int64] = [:]

    /// A glance switch click whose state never confirms (a takeover, an old state) shows its new value only this long.
    public static let switchRevertMs: Int64 = 5_000

    private var pendingSwitches: [String: (on: Bool, at: Int64)] = [:]
    /// alert (`needed` / `finished`) → the value just clicked, until the state confirms it or it expires.
    public var pendingSwitchValues: [String: Bool] { pendingSwitches.mapValues(\.on) }

    public init() {}

    public mutating func setPendingSwitch(alert: String, on: Bool, now: Int64) {
        pendingSwitches[alert] = (on, now)
    }

    /// Drops a pending value once the state shows it, or after `switchRevertMs`; nil = the state has no glance.
    public mutating func syncSwitches(needed: Bool?, finished: Bool?, now: Int64) {
        for (alert, p) in pendingSwitches {
            let shown = alert == "needed" ? needed : finished
            if shown == p.on || now - p.at >= Self.switchRevertMs { pendingSwitches[alert] = nil }
        }
    }

    /// Edits the answer in progress for this note's request. The session is the only owner of the drafts: the pending
    /// "Sent" bookkeeping lives beside them, so nothing may copy a draft set over it.
    public mutating func editAnswer(_ note: NotchNote, _ change: (inout NotchAnswerDraft) -> Void) {
        answerDrafts.update(note, change)
    }

    /// The `answer` action for this note from its draft; nil unless the note offers "answer" and every question has an answer.
    public func answerAction(for note: NotchNote, generation: String, now: Int64) -> NotchAction? {
        guard note.actions.contains("answer"), let d = answerDrafts.draft(for: note), d.canSend else { return nil }
        return makeNotchAction(kind: "answer", noteId: note.id, picks: d.picks, texts: d.texts, generation: generation, now: now)
    }

    /// Records a sent action. Returns true when it is tracked for a confirmation. `note` / `row`: what was clicked on, kept
    /// until the result or the 30 s end so "Sending…" outlives the clicked id.
    @discardableResult
    public mutating func record(_ a: NotchAction, note: NotchNote? = nil, row: NotchReadyRow? = nil) -> Bool {
        guard Self.resultKinds.contains(a.kind) else { return false }
        if a.kind == "answer", let note { answerDrafts.sent(nonce: a.nonce, note: note, at: a.at) }
        myNonces[a.nonce] = a.at
        lastSent[a.noteId] = (a.nonce, a.at)
        if let note { sent[a.nonce] = SentSnapshot(at: a.at, note: note, title: note.title, place: note.where) }
        else if let row { sent[a.nonce] = SentSnapshot(at: a.at, note: nil, title: row.title, place: row.where) }
        return true
    }

    private func pending(_ nonce: String, _ snap: SentSnapshot, state: NotchState?, now: Int64) -> Bool {
        myNonces[nonce] != nil && state?.results[nonce] == nil && now - snap.at <= NotchTiming.noAnswerAfterMs
    }

    /// The note the owner answered, as it was shown, while its action has no result and is under 30 s old: the newest one.
    /// Its own id may be gone by now (the same request comes back under a new id); then it has no buttons, because none of
    /// them would find an id on the mod's side. A note the owner dismissed meanwhile (Open and Later stay live under
    /// "Sending…") is no longer shown; its result still arrives as the confirmation.
    public func sendingNote(state: NotchState?, now: Int64) -> NotchNote? {
        let live = sent.filter { snap in
            guard let note = snap.value.note, !dismissed.contains(note.id) else { return false }
            return pending(snap.key, snap.value, state: state, now: now)
        }
        guard let snap = live.max(by: { $0.value.at != $1.value.at ? $0.value.at < $1.value.at : $0.key < $1.key })?.value,
              var note = snap.note else { return nil }
        if let fresh = state?.notes.first(where: { $0.id == note.id }) { return fresh }
        note.actions = []
        return note
    }

    /// True while a Ready row with this title and place has an answer on its way (its id changes when the mod re-issues it).
    public func isBusyRow(_ row: NotchReadyRow, state: NotchState?, now: Int64) -> Bool {
        isBusy(noteId: row.id, state: state, now: now)
            || sent.contains { pending($0.key, $0.value, state: state, now: now) && $0.value.title == row.title && $0.value.place == row.where }
    }

    /// True while the newest result-writing action on this note has no result yet (buttons wait; no double send).
    public func isBusy(noteId: String, state: NotchState?, now: Int64) -> Bool {
        guard let last = lastSent[noteId], myNonces[last.nonce] != nil else { return false }
        if state?.results[last.nonce] != nil { return false }
        return now - last.at <= NotchTiming.noAnswerAfterMs
    }

    public mutating func dismiss(_ id: String) {
        dismissed.insert(id)
        if pinned == id { pinned = nil }
    }

    /// What this frame shows: remember when a note first appeared (the finished auto-hide), and which notes and Ready
    /// rows are on screen. Each one that was not on the frame before is uncovered anew (a note left and came back
    /// counts as new), and is stamped `drawnSince` by the first frame at or after its grow animation's end.
    public mutating func didShow(_ display: NotchDisplay, now: Int64) {
        var onScreen: Set<String> = []
        switch display {
        case .note(let n, _), .sending(let n, _):
            if shownSince[n.id] == nil { shownSince[n.id] = now }
            answerDrafts.shown(n, now: now)
            onScreen = [n.id]
        case .glance(let g):
            onScreen = Set(g.ready.map(\.id))
        case .hidden, .counts, .confirmation:
            break
        }
        uncoveredAt = uncoveredAt.filter { onScreen.contains($0.key) }
        drawnSince = drawnSince.filter { onScreen.contains($0.key) }
        for id in onScreen where uncoveredAt[id] == nil { uncoveredAt[id] = now }
        for (id, at) in uncoveredAt where drawnSince[id] == nil && now - at >= Self.growAnimationMs { drawnSince[id] = now }
    }

    /// True while a note or row on screen is still growing or was fully drawn less than `answerClickGuardMs` ago.
    /// An id that is not on screen is not held back.
    public func guardHolds(id: String, now: Int64) -> Bool {
        guard uncoveredAt[id] != nil else { return false }
        guard let drawn = drawnSince[id] else { return true }
        return now - drawn < Self.answerClickGuardMs
    }

    /// False for a key click (allow, deny, choose, type, re-enter) while `guardHolds`.
    public func allowsClick(kind: String, id: String, now: Int64) -> Bool {
        !Self.guardedKinds.contains(kind) || !guardHolds(id: id, now: now)
    }

    /// The click gate of the controller: a result-writing kind waits while an earlier action on the note has no
    /// result (no double send); Open and Later never wait for that; key clicks also honour the guard.
    public func canSend(kind: String, noteId: String, state: NotchState?, now: Int64) -> Bool {
        if !Self.busyAllowedKinds.contains(kind), Self.resultKinds.contains(kind),
           isBusy(noteId: noteId, state: state, now: now) { return false }
        return allowsClick(kind: kind, id: noteId, now: now)
    }

    /// When the guard next changes for something on screen (the animation ends, or the guard lifts): the frame that
    /// draws the buttons at full strength is scheduled for then. nil = nothing pending.
    public func nextGuardEvent(now: Int64) -> Int64? {
        var next: Int64?
        for (id, at) in uncoveredAt {
            let due = drawnSince[id].map { $0 + Self.answerClickGuardMs } ?? at + Self.growAnimationMs
            if due > now, due < (next ?? Int64.max) { next = due }
        }
        return next
    }

    /// The ids the guard holds right now (their key buttons are drawn dimmed).
    public func guardedIds(now: Int64) -> Set<String> {
        Set(uncoveredAt.keys.filter { guardHolds(id: $0, now: now) })
    }

    /// Housekeeping once per frame: forget what belongs to notes that left, drop a nonce once its result was seen
    /// (after the hold) or its "No answer" was shown (after the hold).
    public mutating func sync(state: NotchState?, now: Int64) {
        if let s = state {
            let ids = Set(s.notes.map(\.id))
            dismissed.formIntersection(ids)
            shownSince = shownSince.filter { ids.contains($0.key) }
            drafts = drafts.filter { ids.contains($0.key) }
            if let p = pinned, !ids.contains(p) { pinned = nil }
            answerDrafts.settle(results: s.results, now: now)
        }
        answerDrafts.expire(now: now)
        for (nonce, at) in myNonces {
            var drop = now - at > Self.tooLongMs
            if state?.results[nonce] != nil {
                let seen = resultSeenAt[nonce] ?? now
                resultSeenAt[nonce] = seen
                if now - seen >= Self.confirmationHoldMs { drop = true }
            } else if now - at > NotchTiming.noAnswerAfterMs {
                let since = noAnswerSince[nonce] ?? now
                noAnswerSince[nonce] = since
                if now - since >= Self.noAnswerHoldMs { drop = true }
            }
            if drop {
                myNonces[nonce] = nil
                resultSeenAt[nonce] = nil
                noAnswerSince[nonce] = nil
            }
        }
        lastSent = lastSent.filter { myNonces[$0.value.nonce] != nil }
        sent = sent.filter { myNonces[$0.key] != nil }
    }

    public func inputs(state: NotchState?, now: Int64, hasNotch: Bool, hoverIdle: Bool, glanceKey: Bool, flagOn: Bool) -> NotchInputs {
        let busy = Set((state?.notes ?? []).map(\.id).filter { isBusy(noteId: $0, state: state, now: now) })
        return NotchInputs(state: state, now: now, hasNotch: hasNotch, hoverIdle: hoverIdle, glanceKey: glanceKey,
                           dismissed: dismissed, shownSince: shownSince, pinned: pinned, myNonces: myNonces, flagOn: flagOn,
                           busy: busy, sending: sendingNote(state: state, now: now))
    }
}

/// One action for `actions.json`, stamped with the generation of the state the owner was looking at.
public func makeNotchAction(kind: String, noteId: String, choice: Int? = nil, text: String? = nil,
                            picks: [[Int]]? = nil, texts: [String]? = nil,
                            generation: String, now: Int64, nonce: String = randomHex(16)) -> NotchAction {
    NotchAction(nonce: nonce, generation: generation, noteId: noteId, kind: kind, choice: choice, text: text, at: now,
                picks: picks, texts: texts)
}

/// The glance's alert switch: `text` = `needed|finished`, `choice` 0 = off / 1 = on, no note.
public func makeSwitchAction(alert: String, on: Bool, generation: String, now: Int64) -> NotchAction {
    makeNotchAction(kind: "switch", noteId: "", choice: on ? 1 : 0, text: alert, generation: generation, now: now)
}

/// A typed answer is sent only when something is left after trimming.
public func normalizedAnswer(_ raw: String) -> String? {
    let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : t
}
