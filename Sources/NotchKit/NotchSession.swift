import Foundation

// What the app remembers between frames: which notes the owner dismissed, which note is pinned, the first time each
// note was shown (for the finished auto-hide), the typed drafts, and the nonces of its own actions (for "Sent" /
// "No answer"). A value type with no timers so every rule is unit-tested.

public struct NotchSession: Sendable {
    /// Only these kinds write a result into `state.json`; open / later / switch are fire-and-forget (ruling 7), so
    /// tracking them would show a false "No answer" after 30 s.
    public static let resultKinds: Set<String> = ["allow", "deny", "choose", "type", "reenter", "copy"]
    /// How long a result stays on screen once this app first sees it.
    public static let confirmationHoldMs: Int64 = 2_500
    /// How long "No answer: check the tab" stays once it appears.
    public static let noAnswerHoldMs: Int64 = 4_000
    /// A nonce older than this is forgotten whatever happened to it.
    public static let tooLongMs: Int64 = 120_000
    /// A note or row drawn for less than this long ignores answer-type clicks: the owner may have aimed at what stood
    /// there a moment ago (a note left and the queued one took its place; a row was removed and the next slid up).
    public static let answerClickGuardMs: Int64 = 500
    /// Kinds that answer a request or act on a tab; open / later / copy / switch are never held back.
    public static let guardedKinds: Set<String> = ["allow", "deny", "choose", "type", "reenter"]

    public var dismissed: Set<String> = []
    public var shownSince: [String: Int64] = [:]
    /// glance Ready row id → when this app first drew it (only while the glance shows it).
    public private(set) var rowShownSince: [String: Int64] = [:]
    public var pinned: String?
    public var drafts: [String: String] = [:]
    /// nonce → when this app sent it. Only result-writing kinds.
    public private(set) var myNonces: [String: Int64] = [:]
    /// note id → (nonce, at) of the newest result-writing action on it.
    private var lastSent: [String: (nonce: String, at: Int64)] = [:]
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

    /// Records a sent action. Returns true when it is tracked for a confirmation.
    @discardableResult
    public mutating func record(_ a: NotchAction) -> Bool {
        guard Self.resultKinds.contains(a.kind) else { return false }
        myNonces[a.nonce] = a.at
        lastSent[a.noteId] = (a.nonce, a.at)
        return true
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

    /// The note the queue just showed: remember when it first appeared; same for the glance's Ready rows (rows no
    /// longer shown are forgotten, so a row that comes back counts as new).
    public mutating func didShow(_ display: NotchDisplay, now: Int64) {
        if case .note(let n, _) = display, shownSince[n.id] == nil { shownSince[n.id] = now }
        if case .glance(let g) = display {
            let ids = Set(g.ready.map(\.id))
            rowShownSince = rowShownSince.filter { ids.contains($0.key) }
            for id in ids where rowShownSince[id] == nil { rowShownSince[id] = now }
        } else {
            rowShownSince = [:]
        }
    }

    /// False for a key click (allow, deny, choose, type, re-enter) on a note or row first shown less than
    /// `answerClickGuardMs` ago. An id the app never drew is not held back.
    public func allowsClick(kind: String, id: String, now: Int64) -> Bool {
        guard Self.guardedKinds.contains(kind) else { return true }
        for since in [shownSince[id], rowShownSince[id]] {
            if let since, now - since < Self.answerClickGuardMs { return false }
        }
        return true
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
        }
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
    }

    public func inputs(state: NotchState?, now: Int64, hasNotch: Bool, hoverIdle: Bool, glanceKey: Bool, flagOn: Bool) -> NotchInputs {
        NotchInputs(state: state, now: now, hasNotch: hasNotch, hoverIdle: hoverIdle, glanceKey: glanceKey,
                    dismissed: dismissed, shownSince: shownSince, pinned: pinned, myNonces: myNonces, flagOn: flagOn)
    }
}

/// One action for `actions.json`, stamped with the generation of the state the owner was looking at.
public func makeNotchAction(kind: String, noteId: String, choice: Int? = nil, text: String? = nil,
                            generation: String, now: Int64, nonce: String = randomHex(16)) -> NotchAction {
    NotchAction(nonce: nonce, generation: generation, noteId: noteId, kind: kind, choice: choice, text: text, at: now)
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
