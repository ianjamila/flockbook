import Foundation

// The notch's pure state: what `state.json` (written by the Flockbook mod) decodes to, and the one function that decides
// what the notch shows from it. No AppKit here. Wire contract: times are epoch milliseconds, unknown keys are ignored,
// `v != 1` is an error. The app only ever writes `actions.json` and `heartbeat.json`.

public struct NotchSettings: Decodable, Equatable, Sendable {
    public var notes: Bool
    public var counts: Bool
    public var glance: Bool
    public var floating: Bool

    public init(notes: Bool, counts: Bool, glance: Bool, floating: Bool) {
        self.notes = notes; self.counts = counts; self.glance = glance; self.floating = floating
    }
}

public struct NotchCounts: Decodable, Equatable, Sendable {
    public var working: Int
    public var needs: Int
    public var ready: Int

    public init(working: Int, needs: Int, ready: Int) {
        self.working = working; self.needs = needs; self.ready = ready
    }
}

public enum NotchKind: String, Decodable, Equatable, Sendable {
    case approval, question, other, finished, finishedHandoff

    /// Needs-you kinds come before finished ones in the queue.
    public var needsYou: Bool { self == .approval || self == .question || self == .other }
    public var isFinished: Bool { !needsYou }
}

/// One question of a multi-select or several-question card (#9). `choiceDetails` as on the note.
public struct NotchQuestion: Codable, Equatable, Sendable {
    public var text: String
    public var multi: Bool
    public var choices: [String]
    public var choiceDetails: [String]?

    public init(text: String, multi: Bool, choices: [String], choiceDetails: [String]? = nil) {
        self.text = text; self.multi = multi; self.choices = choices; self.choiceDetails = choiceDetails
    }
}

public struct NotchNote: Decodable, Equatable, Identifiable, Sendable {
    public var id: String
    public var kind: NotchKind
    public var title: String
    public var `where`: String
    public var detail: String
    /// A subset of `allow deny choose type reenter copy open later`; the app draws its buttons from this.
    public var actions: [String]
    public var choices: [String]
    public var hint: String?
    public var createdAt: Int64
    /// Each choice's description, in the order of `choices` ("" when it has none). Absent from a mod older than this
    /// field, so it is optional: the note then shows labels only.
    public var choiceDetails: [String]?
    /// The questions of an `answer` note (1-4). Absent from a mod older than #9 and from every other note.
    public var questions: [NotchQuestion]?

    public init(id: String, kind: NotchKind, title: String, where: String, detail: String, actions: [String],
                choices: [String], hint: String?, createdAt: Int64, choiceDetails: [String]? = nil,
                questions: [NotchQuestion]? = nil) {
        self.id = id; self.kind = kind; self.title = title; self.where = `where`; self.detail = detail
        self.actions = actions; self.choices = choices; self.hint = hint; self.createdAt = createdAt
        self.choiceDetails = choiceDetails; self.questions = questions
    }
}

/// The bar a glance row may carry (the mod's progress.js barLook; absent = the row as before, with the switch off or no bar yet).
/// `tone`: "working" | "blocked" | "done". `fill` 0...1, nil = no basis for a percentage (a gliding block).
public struct NotchProgress: Decodable, Equatable, Sendable {
    public var tone: String
    public var fill: Double?
    public var right: String
    /// A working bar's label as columns (owner 12-03: percentages and times line up down the list); nil = draw `right`.
    public var cols: NotchCols?
    public var info: String

    public init(tone: String, fill: Double?, right: String, info: String, cols: NotchCols? = nil) {
        self.tone = tone; self.fill = fill; self.right = right; self.info = info; self.cols = cols
    }
}

/// "60%" / "8m left" (or "40m so far"); either may be nil (a gliding bar has no percentage).
public struct NotchCols: Decodable, Equatable, Sendable {
    public var pct: String?
    public var time: String?

    public init(pct: String?, time: String?) { self.pct = pct; self.time = time }
}

public struct NotchGlanceRow: Decodable, Equatable, Sendable {
    public var id: String
    public var title: String
    public var `where`: String
    public var progress: NotchProgress?

    public init(id: String, title: String, where: String, progress: NotchProgress? = nil) {
        self.id = id; self.title = title; self.where = `where`; self.progress = progress
    }
}

public struct NotchReadyRow: Decodable, Equatable, Sendable {
    public var id: String
    public var title: String
    public var `where`: String
    public var doneAt: Int64
    /// What the row may offer now (the mod computes it). nil = a mod from before this field: today's buttons.
    public var actions: [String]?
    public var progress: NotchProgress?

    public init(id: String, title: String, where: String, doneAt: Int64, actions: [String]? = nil, progress: NotchProgress? = nil) {
        self.id = id; self.title = title; self.where = `where`; self.doneAt = doneAt; self.actions = actions; self.progress = progress
    }
}

public struct NotchAlerts: Decodable, Equatable, Sendable {
    public var needed: Bool
    public var finished: Bool

    public init(needed: Bool, finished: Bool) { self.needed = needed; self.finished = finished }
}

public struct NotchGlance: Decodable, Equatable, Sendable {
    public var needs: [NotchGlanceRow]
    public var working: [NotchGlanceRow]
    public var ready: [NotchReadyRow]
    public var idleNoHandoff: Int
    public var alerts: NotchAlerts

    public init(needs: [NotchGlanceRow], working: [NotchGlanceRow], ready: [NotchReadyRow], idleNoHandoff: Int,
                alerts: NotchAlerts) {
        self.needs = needs; self.working = working; self.ready = ready; self.idleNoHandoff = idleNoHandoff
        self.alerts = alerts
    }
}

public struct NotchState: Decodable, Equatable, Sendable {
    public struct UnsupportedVersion: Error, Equatable { public var v: Int }

    public var v: Int
    public var at: Int64
    public var generation: String
    public var settings: NotchSettings
    public var counts: NotchCounts
    public var notes: [NotchNote]
    /// Null in the off state (master switch turned off).
    public var glance: NotchGlance?
    /// nonce → text; the mod keeps an entry 10 s after its result.
    public var results: [String: String]
    /// Addresses (machine-qualified for remote) that have a note in `notes`.
    public var noteTerminals: [String]
    public var problem: String?

    public init(v: Int, at: Int64, generation: String, settings: NotchSettings, counts: NotchCounts, notes: [NotchNote],
                glance: NotchGlance?, results: [String: String], noteTerminals: [String], problem: String?) {
        self.v = v; self.at = at; self.generation = generation; self.settings = settings; self.counts = counts
        self.notes = notes; self.glance = glance; self.results = results; self.noteTerminals = noteTerminals
        self.problem = problem
    }

    private enum CodingKeys: String, CodingKey {
        case v, at, generation, settings, counts, notes, glance, results, noteTerminals, problem
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let version = try c.decode(Int.self, forKey: .v)
        guard version == 1 else { throw UnsupportedVersion(v: version) }
        self.v = version
        self.at = try c.decode(Int64.self, forKey: .at)
        self.generation = try c.decode(String.self, forKey: .generation)
        self.settings = try c.decode(NotchSettings.self, forKey: .settings)
        self.counts = try c.decode(NotchCounts.self, forKey: .counts)
        self.notes = try c.decode([NotchNote].self, forKey: .notes)
        self.glance = try c.decodeIfPresent(NotchGlance.self, forKey: .glance)
        self.results = try c.decode([String: String].self, forKey: .results)
        self.noteTerminals = try c.decode([String].self, forKey: .noteTerminals)
        self.problem = try c.decodeIfPresent(String.self, forKey: .problem)
    }
}

public enum NotchDisplay: Equatable, Sendable {
    case hidden
    case counts(NotchCounts)
    case note(NotchNote, more: Int)
    /// The shown note's answer is on its way: the buttons give way to "Sending…" until the result arrives.
    case sending(NotchNote, more: Int)
    case confirmation(String)
    case glance(NotchGlance)
}

public struct NotchInputs: Sendable {
    public var state: NotchState?
    public var now: Int64
    public var hasNotch: Bool
    public var hoverIdle: Bool
    public var glanceKey: Bool
    public var dismissed: Set<String>
    /// note id → when this app first showed it (for the finished auto-hide).
    public var shownSince: [String: Int64]
    public var pinned: String?
    /// nonce → when this app sent it.
    public var myNonces: [String: Int64]
    public var flagOn: Bool
    /// Note ids whose answer was sent and has no result yet (`NotchSession.isBusy`).
    public var busy: Set<String>
    /// The note whose answer is on its way, as the owner saw it (`NotchSession.sendingNote`), even when its id has left the state.
    public var sending: NotchNote?
    /// A line the app shows by itself (a refused click: "Not sent"), held for `NotchSession.confirmationHoldMs`.
    public var notice: NotchNotice?

    public init(state: NotchState?, now: Int64, hasNotch: Bool, hoverIdle: Bool, glanceKey: Bool, dismissed: Set<String>,
                shownSince: [String: Int64], pinned: String?, myNonces: [String: Int64], flagOn: Bool,
                busy: Set<String> = [], sending: NotchNote? = nil, notice: NotchNotice? = nil) {
        self.state = state; self.now = now; self.hasNotch = hasNotch; self.hoverIdle = hoverIdle
        self.glanceKey = glanceKey; self.dismissed = dismissed; self.shownSince = shownSince; self.pinned = pinned
        self.myNonces = myNonces; self.flagOn = flagOn; self.busy = busy; self.sending = sending
        self.notice = notice
    }
}

public enum NotchTiming {
    /// `state.json` older than this shows nothing.
    public static let staleAfterMs: Int64 = 10_000
    /// A finished note disappears this long after it was first shown.
    public static let finishedAutoHideMs: Int64 = 8_000
    /// An action with no result after this long reads "No answer: check the tab".
    public static let noAnswerAfterMs: Int64 = 30_000
    /// `actions.json` keeps entries this long.
    public static let actionKeepMs: Int64 = 30_000
    public static let noAnswerText = "No answer: check the tab"
    /// Shown when a click could not be sent at all (nothing was written, nothing is waiting).
    public static let notSentText = "Not sent"
}

public func notchDisplay(_ i: NotchInputs) -> NotchDisplay {
    guard let s = i.state, i.flagOn, s.settings.notes, i.now - s.at <= NotchTiming.staleAfterMs else { return .hidden }
    if !i.hasNotch && !s.settings.floating { return .hidden }

    // My own action's result (or its absence after 30 s): the newest first, results before "no answer".
    let mine = i.myNonces.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }
    if let hit = mine.first(where: { s.results[$0.key] != nil }), let text = s.results[hit.key] {
        return .confirmation(text)
    }
    if mine.contains(where: { i.now - $0.value > NotchTiming.noAnswerAfterMs }) {
        return .confirmation(NotchTiming.noAnswerText)
    }
    if let n = i.notice, i.now - n.at < NotchSession.confirmationHoldMs { return .confirmation(n.text) }

    // Notes the queue may still show: not dismissed, and a finished one is gone 8 s after it was first shown
    // (unless pinned, or its answer is on its way: it must not vanish under "Sending…").
    let visible = s.notes.filter { n in
        if i.dismissed.contains(n.id) { return false }
        if n.id == i.pinned || i.busy.contains(n.id) { return true }
        if n.kind.isFinished, let since = i.shownSince[n.id], i.now - since >= NotchTiming.finishedAutoHideMs { return false }
        return true
    }
    let pinnedNote = i.pinned.flatMap { id in s.notes.first { $0.id == id } }
    let queue = visible.sorted { a, b in
        if a.kind.needsYou != b.kind.needsYou { return a.kind.needsYou }
        if a.createdAt != b.createdAt { return a.createdAt < b.createdAt }
        return a.id < b.id
    }
    // The note being answered stays in front, whatever the state shows now: its id may have been replaced by a twin.
    let shown = i.sending ?? pinnedNote ?? queue.first

    if s.settings.glance, let g = s.glance, i.glanceKey || (i.hoverIdle && shown == nil) { return .glance(g) }
    if let shown {
        // The twin (same title and place) is the same request under a new id: leave out ONE of them, and only when the shown
        // note itself has left the state (not merely hidden) and the twin is newer (a twin is re-issued after the sent note).
        // Every other note, a second tab with the same name included, counts.
        var twinLeft = i.sending != nil && !s.notes.contains { $0.id == shown.id }
        let more = visible.filter { n in
            if n.id == shown.id { return false }
            if twinLeft, n.title == shown.title, n.where == shown.where, n.createdAt >= shown.createdAt { twinLeft = false; return false }
            return true
        }.count
        return i.sending != nil || i.busy.contains(shown.id) ? .sending(shown, more: more) : .note(shown, more: more)
    }
    if s.settings.counts { return .counts(s.counts) }
    return .hidden
}

public struct NotchAction: Codable, Equatable, Sendable {
    public var nonce: String
    public var generation: String
    public var noteId: String
    /// `allow deny choose type answer reenter copy open later switch`.
    public var kind: String
    public var choice: Int?
    public var text: String?
    public var at: Int64
    /// `answer` only: per question, the chosen option indexes (ascending). Omitted from the file when nil.
    public var picks: [[Int]]?
    /// `answer` only: per question, the typed own answer ("" where none); exactly as many as there are questions.
    public var texts: [String]?

    public init(nonce: String, generation: String, noteId: String, kind: String, choice: Int?, text: String?, at: Int64,
                picks: [[Int]]? = nil, texts: [String]? = nil) {
        self.nonce = nonce; self.generation = generation; self.noteId = noteId; self.kind = kind
        self.choice = choice; self.text = text; self.at = at; self.picks = picks; self.texts = texts
    }
}

/// `actions.json` exists but cannot be read or decoded. It is never replaced: whatever sits there may hold actions the
/// mod has not taken yet, so the caller keeps its action queued and tries again.
public struct NotchActionsUnreadable: Error, Equatable, CustomStringConvertible, Sendable {
    public var description: String
    public init(_ d: String) { description = d }
}

/// `actions.json` with `new` added and entries older than 30 s dropped. `json` nil = the file is missing (start
/// fresh); bytes that do not decode throw `NotchActionsUnreadable` rather than become a fresh file.
public func appendActions(_ new: [NotchAction], to json: Data?, now: Int64) throws -> Data {
    struct File: Codable { var v: Int; var actions: [NotchAction] }
    var kept: [NotchAction] = []
    if let json {
        guard let old = try? JSONDecoder().decode(File.self, from: json) else {
            throw NotchActionsUnreadable("actions.json is not readable as {v, actions}")
        }
        kept = old.actions.filter { now - $0.at <= NotchTiming.actionKeepMs }
    }
    kept.append(contentsOf: new)
    let enc = JSONEncoder()
    enc.outputFormatting = [.sortedKeys]
    return try enc.encode(File(v: 1, actions: kept))
}

public struct NotchHeartbeat: Codable, Equatable, Sendable {
    public var pid: Int32
    public var at: Int64
    public var presenting: Bool

    public init(pid: Int32, at: Int64, presenting: Bool) { self.pid = pid; self.at = at; self.presenting = presenting }
}
