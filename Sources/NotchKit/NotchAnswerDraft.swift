import Foundation

// Answering a multi-select or several-question card from the notch (#9): the pager's state (`NotchAnswerDraft`, one
// per request) and where the app keeps those (`NotchAnswerDrafts`). Pure values, no AppKit, so every rule is tested.

/// The picks and typed answers for one note's questions, and which question is on screen.
public struct NotchAnswerDraft: Equatable, Sendable {
    private let multi: [Bool]
    private let choiceCounts: [Int]
    private var chosen: [Set<Int>]
    private var own: [String]
    /// The question on screen, 0-based and always in range.
    public private(set) var page = 0

    public init(questions: [NotchQuestion]) {
        multi = questions.map(\.multi)
        choiceCounts = questions.map { $0.choices.count }
        chosen = Array(repeating: [], count: questions.count)
        own = Array(repeating: "", count: questions.count)
    }

    public var count: Int { multi.count }
    public var isFirstPage: Bool { page == 0 }
    public var isLastPage: Bool { page >= count - 1 }

    /// Single-select: picks `choice` (replacing the old pick) and, unless this is the last question, moves on to the next.
    /// On the last page it only selects: Send is what sends. Multi-select: toggles `choice`. An index with no option is ignored.
    public mutating func tap(_ choice: Int) {
        guard page < count, choice >= 0, choice < choiceCounts[page] else { return }
        if multi[page] {
            if chosen[page].contains(choice) { chosen[page].remove(choice) } else { chosen[page].insert(choice) }
        } else {
            chosen[page] = [choice]
            if !isLastPage { page += 1 }
        }
    }

    /// The own answer to the question on screen ("" clears it). A pick and an own answer may both stand (as on the Herdr card).
    public mutating func setText(_ s: String) {
        guard page < count else { return }
        own[page] = s
    }

    public mutating func back() { if page > 0 { page -= 1 } }
    public mutating func next() { if page < count - 1 { page += 1 } }

    public func selected(_ q: Int) -> Set<Int> { q >= 0 && q < count ? chosen[q] : [] }
    /// The own answer as typed (for the field), not trimmed.
    public func text(_ q: Int) -> String { q >= 0 && q < count ? own[q] : "" }

    /// A pick, or an own answer that is not blank.
    public func isAnswered(_ q: Int) -> Bool {
        guard q >= 0, q < count else { return false }
        return !chosen[q].isEmpty || normalizedAnswer(own[q]) != nil
    }

    /// Every question is answered: a partial answer never goes out.
    public var canSend: Bool { count > 0 && (0..<count).allSatisfy(isAnswered) }

    public var picks: [[Int]] { chosen.map { $0.sorted() } }
    /// The own answers, trimmed, "" where none; always `count` entries.
    public var texts: [String] { own.map { normalizedAnswer($0) ?? "" } }
}

/// The answers in progress, kept by the app. A draft belongs to the REQUEST (title, place and the questions themselves),
/// not to the note id: the mod re-issues a refused request under a new id and the owner's picks must survive that. It is
/// dropped when its answer's result is "Sent", or when no note with its key has been shown for 10 minutes.
public struct NotchAnswerDrafts: Equatable, Sendable {
    public static let keepUnseenMs: Int64 = 600_000
    /// The result text the mod writes for an answer that went out.
    public static let sentText = "Sent"
    private static let waitForResultMs: Int64 = 120_000

    private var drafts: [String: NotchAnswerDraft] = [:]
    private var seenAt: [String: Int64] = [:]
    private var pending: [String: Pending] = [:]
    private struct Pending: Equatable, Sendable { var key: String; var at: Int64 }

    public init() {}

    /// nil for a note with no questions.
    public static func key(_ note: NotchNote) -> String? {
        guard let qs = note.questions, !qs.isEmpty else { return nil }
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        guard let data = try? enc.encode(qs) else { return nil }
        return [note.title, note.where, String(decoding: data, as: UTF8.self)].joined(separator: "\u{1F}")
    }

    /// The draft for this note's request: the stored one, or a fresh one (not stored until `update`).
    public func draft(for note: NotchNote) -> NotchAnswerDraft? {
        guard let key = Self.key(note), let qs = note.questions else { return nil }
        return drafts[key] ?? NotchAnswerDraft(questions: qs)
    }

    public mutating func update(_ note: NotchNote, _ change: (inout NotchAnswerDraft) -> Void) {
        guard let key = Self.key(note), var d = draft(for: note) else { return }
        change(&d)
        drafts[key] = d
    }

    /// A note with this request is on screen now: the 10 minutes count from here.
    public mutating func shown(_ note: NotchNote, now: Int64) {
        if let key = Self.key(note) { seenAt[key] = now }
    }

    /// The answer `nonce` went out for this note's request; its result decides whether the draft goes.
    public mutating func sent(nonce: String, note: NotchNote, at: Int64) {
        if let key = Self.key(note) { pending[nonce] = Pending(key: key, at: at) }
    }

    /// A "Sent" result drops that request's draft; any other result (a refusal) keeps it for another try.
    public mutating func settle(results: [String: String], now: Int64) {
        for (nonce, p) in pending {
            if let r = results[nonce] {
                if r == Self.sentText { drafts[p.key] = nil; seenAt[p.key] = nil }
                pending[nonce] = nil
            } else if now - p.at > Self.waitForResultMs {
                pending[nonce] = nil
            }
        }
    }

    /// Drops what has not been shown for 10 minutes. A draft with no sighting yet starts its clock now.
    public mutating func expire(now: Int64) {
        for key in drafts.keys {
            let seen = seenAt[key] ?? now
            seenAt[key] = seen
            if now - seen > Self.keepUnseenMs { drafts[key] = nil; seenAt[key] = nil }
        }
        seenAt = seenAt.filter { drafts[$0.key] != nil }   // a sighting of a request with no draft is not kept
    }
}
