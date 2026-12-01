import Foundation

// The notch folder and the files the app owns. Everything here is Foundation-only so it is proved by unit tests on
// a temp directory. The folder's mode is the security boundary (R9): the app creates it 0700 and refuses to read or
// write anything when it is a symlink, owned by someone else, or looser than 0700.

public enum NotchFolderStatus: Equatable, Sendable {
    case missing
    case ok
    case unsafe(String)

    public var isOK: Bool { self == .ok }
}

public enum NotchFolder {
    /// `herdr-app/flockbook/notch` under `~/.config` (the mod's `appHome()/flockbook/notch`).
    public static func defaultURL(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
        home.appendingPathComponent(".config/herdr-app/flockbook/notch", isDirectory: true)
    }

    /// Looks at the folder itself without following a symlink.
    public static func inspect(_ url: URL, uid: uid_t = getuid()) -> NotchFolderStatus {
        var st = stat()
        if lstat(url.path, &st) != 0 {
            return errno == ENOENT ? .missing : .unsafe("cannot inspect the folder (errno \(errno))")
        }
        if (st.st_mode & S_IFMT) == S_IFLNK { return .unsafe("the folder is a symlink") }
        if (st.st_mode & S_IFMT) != S_IFDIR { return .unsafe("the folder is not a directory") }
        if st.st_uid != uid { return .unsafe("the folder belongs to another user") }
        if (st.st_mode & 0o777) != 0o700 {
            return .unsafe("the folder mode is \(String(Int(st.st_mode & 0o777), radix: 8)), not 700")
        }
        return .ok
    }

    /// Creates the folder 0700 when it is missing, then reports what `inspect` finds.
    @discardableResult
    public static func ensure(_ url: URL, uid: uid_t = getuid()) -> NotchFolderStatus {
        if inspect(url, uid: uid) == .missing {
            try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            if mkdir(url.path, 0o700) == 0 { _ = chmod(url.path, 0o700) }
        }
        return inspect(url, uid: uid)
    }
}

/// The master switch file (`notify-notch` in the Claude config folder): only a file reading exactly "off" turns the
/// notch off; absent = on.
public func notchFlagOn(fileText: String?) -> Bool {
    (fileText ?? "").trimmingCharacters(in: .whitespacesAndNewlines) != "off"
}

public enum NotchStateRead: Equatable, Sendable {
    case missing
    /// Present but not decodable (half-written, wrong version): the caller keeps what it showed.
    case invalid
    case state(NotchState)
}

public struct NotchFileError: Error, Equatable, CustomStringConvertible, Sendable {
    public var description: String
    public init(_ d: String) { description = d }
}

public struct NotchStore: Sendable {
    public let folder: URL

    public init(folder: URL) { self.folder = folder }

    public var stateURL: URL { folder.appendingPathComponent("state.json") }
    public var actionsURL: URL { folder.appendingPathComponent("actions.json") }
    public var heartbeatURL: URL { folder.appendingPathComponent("heartbeat.json") }

    /// Reads `state.json` only from a private folder; anything else shows nothing.
    public func readState() -> NotchStateRead {
        guard NotchFolder.inspect(folder) == .ok else { return .missing }
        guard let data = try? Data(contentsOf: stateURL) else { return .missing }
        guard let s = try? JSONDecoder().decode(NotchState.self, from: data) else { return .invalid }
        return .state(s)
    }

    /// Reads the `hotkey` file only from a private folder (a symlinked, foreign or loose folder cannot set the hotkey).
    public func readHotkey() -> String? {
        guard NotchFolder.inspect(folder) == .ok else { return nil }
        return try? String(contentsOf: folder.appendingPathComponent("hotkey"), encoding: .utf8)
    }

    /// Adds `a` to `actions.json` (entries older than 30 s are dropped), atomically, mode 0600.
    public func append(_ a: NotchAction, now: Int64) throws { try append([a], now: now) }

    /// Adds `actions` in order. A missing file starts fresh; a file that exists but cannot be read or decoded throws
    /// `NotchActionsUnreadable` and is left exactly as it is (it may hold actions the mod has not taken yet).
    public func append(_ actions: [NotchAction], now: Int64) throws {
        try requirePrivate()
        try atomicWrite(appendActions(actions, to: try readActionsData(), now: now), to: actionsURL)
    }

    /// nil = no such file; throws when it exists but cannot be read.
    private func readActionsData() throws -> Data? {
        var st = stat()
        if lstat(actionsURL.path, &st) != 0 {
            if errno == ENOENT { return nil }
            throw NotchActionsUnreadable("cannot inspect actions.json (errno \(errno))")
        }
        do { return try Data(contentsOf: actionsURL) } catch { throw NotchActionsUnreadable("cannot read actions.json: \(error)") }
    }

    public func writeHeartbeat(_ hb: NotchHeartbeat) throws {
        try requirePrivate()
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        try atomicWrite(try enc.encode(hb), to: heartbeatURL)
    }

    private func requirePrivate() throws {
        switch NotchFolder.inspect(folder) {
        case .ok: return
        case .missing: throw NotchFileError("the notch folder is missing")
        case .unsafe(let why): throw NotchFileError("the notch folder is not private: \(why)")
        }
    }

    /// Temp file in the same folder (O_EXCL, 0600), then `rename` over the target.
    private func atomicWrite(_ data: Data, to target: URL) throws {
        let tmp = folder.appendingPathComponent(".tmp-\(randomHex(8))")
        let fd = open(tmp.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw NotchFileError("cannot create a temp file (errno \(errno))") }
        var ok = true
        data.withUnsafeBytes { raw in
            var off = 0
            while off < raw.count {
                let n = write(fd, raw.baseAddress!.advanced(by: off), raw.count - off)
                if n <= 0 { ok = false; break }
                off += n
            }
        }
        close(fd)
        guard ok, rename(tmp.path, target.path) == 0 else {
            unlink(tmp.path)
            throw NotchFileError("cannot write \(target.lastPathComponent)")
        }
    }
}

/// `n` random bytes as lowercase hex (the system generator is cryptographically secure).
public func randomHex(_ n: Int = 16) -> String {
    (0..<n).map { _ in
        let b = UInt8.random(in: 0...255)
        return (b < 16 ? "0" : "") + String(b, radix: 16)
    }.joined()
}

/// `heartbeat.json`'s `presenting`: a notch screen or the floating pill is allowed, notes are on, the master switch is
/// on and `state.json` is fresh. The banner hand-over drops a banner only while this is true.
public func heartbeatPresenting(state: NotchState?, now: Int64, flagOn: Bool, hasNotch: Bool) -> Bool {
    guard flagOn, let s = state, s.settings.notes, now - s.at <= NotchTiming.staleAfterMs else { return false }
    return hasNotch || s.settings.floating
}

/// Clicks waiting for `actions.json` to be readable again: kept in memory, written in click order, each once. A click
/// older than the file's own keep time is dropped rather than written late to a request that may have changed.
public struct NotchOutbox: Sendable {
    public static let maxQueued = 20
    public private(set) var queued: [NotchAction] = []

    public init() {}

    /// False when the queue is full: the click is refused (nothing is dropped from what is waiting).
    public mutating func enqueue(_ a: NotchAction) -> Bool {
        guard queued.count < Self.maxQueued else { return false }
        queued.append(a)
        return true
    }

    public mutating func remove(nonce: String) { queued.removeAll { $0.nonce == nonce } }

    public enum Submitted: Equatable, Sendable {
        /// In `actions.json` now.
        case written
        /// Not written yet (`actions.json` unreadable); kept and retried. Only result-writing kinds wait: they show
        /// "Sending…" and end in a result or "No answer".
        case queued
        /// Not sent and not kept: the queue is full, or an Open / Later could not be written now (they have no result
        /// to report, so a late write would only open a tab the owner has moved on from). The note stays as it was.
        case refused
    }

    /// One click: enqueue and try to write at once. A folder that is not private throws `NotchFileError` and the click is
    /// not kept.
    public mutating func submit(_ a: NotchAction, to store: NotchStore, now: Int64) throws -> Submitted {
        guard enqueue(a) else { return .refused }
        do {
            if try flush(to: store, now: now) { return .written }
        } catch {
            remove(nonce: a.nonce)
            throw error
        }
        if NotchSession.resultKinds.contains(a.kind) { return .queued }
        remove(nonce: a.nonce)
        return .refused
    }

    /// Tries to write everything queued. true = nothing is left waiting; false = `actions.json` could not be read, the
    /// queue is kept for the next try. A folder that is not private throws `NotchFileError` (the queue is kept).
    public mutating func flush(to store: NotchStore, now: Int64) throws -> Bool {
        queued.removeAll { now - $0.at > NotchTiming.actionKeepMs }
        guard !queued.isEmpty else { return true }
        do {
            try store.append(queued, now: now)
            queued = []
            return true
        } catch is NotchActionsUnreadable {
            return false
        }
    }
}
