import Foundation

/// A short line the notch shows by itself, with when it began (it is held for `NotchSession.confirmationHoldMs`).
public struct NotchNotice: Equatable, Sendable {
    public var text: String
    public var at: Int64

    public init(text: String, at: Int64) { self.text = text; self.at = at }
}

/// The click flow: a click goes to `actions.json` through the outbox, and a click that cannot go says "Not sent"
/// instead of staying silent. The window code only draws and calls this.
public struct NotchClicks: Sendable {
    public enum Outcome: Equatable, Sendable { case sent, waiting, notSent }

    public var outbox = NotchOutbox()
    public private(set) var notice: NotchNotice?
    public private(set) var lastError: String?

    public init() {}

    /// Submits one click. `.written` → `.sent`; `.queued` (an answer kept for the next tick) → `.waiting`;
    /// `.refused` (queue full, or an Open / Later that could not be written now) or a thrown `NotchFileError` →
    /// `.notSent`, which also sets `notice`. A `.notSent` click is not kept.
    public mutating func click(_ a: NotchAction, store: NotchStore, now: Int64) -> Outcome {
        do {
            switch try outbox.submit(a, to: store, now: now) {
            case .written: lastError = nil; notice = nil; return .sent
            case .queued: lastError = nil; notice = nil; return .waiting
            case .refused:
                lastError = "actions.json cannot be written now (or \(NotchOutbox.maxQueued) clicks are waiting)"
            }
        } catch {
            lastError = "\(error)"
        }
        notice = NotchNotice(text: NotchTiming.notSentText, at: now)
        return .notSent
    }

    /// Writes what waited for `actions.json` (a click older than `NotchTiming.actionKeepMs` is dropped, never written
    /// late). true = nothing is left waiting (`lastError` cleared); false = still waiting, and `lastError` is always set:
    /// to "cannot be read" when the file is unreadable, or to the thrown error when the write failed. Throws nothing.
    public mutating func tick(store: NotchStore, now: Int64) -> Bool {
        guard !outbox.queued.isEmpty else { return true }
        do {
            let done = try outbox.flush(to: store, now: now)
            lastError = done ? nil : "actions.json cannot be read: keeping \(outbox.queued.count) click(s) queued and not replacing it"
            return done
        } catch {
            lastError = "queued clicks not written: \(error)"
            return false
        }
    }
}
