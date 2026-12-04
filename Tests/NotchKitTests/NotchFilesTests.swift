import Foundation
import Testing
@testable import NotchKit

@Suite struct NotchFilesTests {
    static func tempDir() -> URL {
        let u = FileManager.default.temporaryDirectory.appendingPathComponent("notchkit-\(randomHex(6))", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }

    static func mode(_ u: URL) -> Int {
        var st = stat()
        lstat(u.path, &st)
        return Int(st.st_mode & 0o777)
    }

    static func act(_ n: String, at: Int64) -> NotchAction {
        NotchAction(nonce: n, generation: "g", noteId: "id", kind: "allow", choice: nil, text: nil, at: at)
    }

    @Test func ensureCreatesTheFolderMode700EvenUnderALooseUmask() {
        let folder = Self.tempDir().appendingPathComponent("a/b/notch")
        let old = umask(0)
        defer { umask(old) }
        #expect(NotchFolder.ensure(folder) == .ok)
        #expect(Self.mode(folder) == 0o700)
    }

    @Test func aLooseFolderIsRefusedNotFixed() {
        let folder = Self.tempDir().appendingPathComponent("notch")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        chmod(folder.path, 0o755)
        guard case .unsafe = NotchFolder.ensure(folder) else { Issue.record("a 755 folder was accepted"); return }
        #expect(Self.mode(folder) == 0o755)   // never silently tightened: the owner decides
        chmod(folder.path, 0o770)
        guard case .unsafe = NotchFolder.inspect(folder) else { Issue.record("a 770 folder was accepted"); return }
    }

    @Test func aSymlinkedFolderIsRefusedEvenWhenItsTargetIs700() throws {
        let root = Self.tempDir()
        let real = root.appendingPathComponent("real")
        try FileManager.default.createDirectory(at: real, withIntermediateDirectories: false)
        chmod(real.path, 0o700)
        let link = root.appendingPathComponent("notch")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: real)
        guard case .unsafe(let why) = NotchFolder.inspect(link) else { Issue.record("a symlink was accepted"); return }
        #expect(why.contains("symlink"))
        // and nothing is written through it
        #expect(throws: NotchFileError.self) { try NotchStore(folder: link).append(Self.act("n", at: 1), now: 1) }
        #expect(!FileManager.default.fileExists(atPath: real.appendingPathComponent("actions.json").path))
    }

    @Test func aFolderOwnedBySomeoneElseIsRefused() {
        let folder = Self.tempDir().appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        guard case .unsafe(let why) = NotchFolder.inspect(folder, uid: getuid() &+ 1) else { Issue.record("other owner accepted"); return }
        #expect(why.contains("another user"))
    }

    @Test func aFileInPlaceOfTheFolderIsRefused() throws {
        let f = Self.tempDir().appendingPathComponent("notch")
        try Data().write(to: f)
        guard case .unsafe = NotchFolder.ensure(f) else { Issue.record("a file was accepted"); return }
    }

    @Test func appendWritesMode600PrunesOldAndLeavesNoTempFile() throws {
        let folder = Self.tempDir().appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        let store = NotchStore(folder: folder)
        let now: Int64 = 1_764_400_000_000
        try store.append(Self.act("old", at: now - 31_000), now: now - 31_000)
        try store.append(Self.act("a", at: now), now: now)
        try store.append(Self.act("b", at: now + 5), now: now + 5)
        #expect(Self.mode(store.actionsURL) == 0o600)
        struct File: Decodable { let v: Int; let actions: [NotchAction] }
        let f = try JSONDecoder().decode(File.self, from: Data(contentsOf: store.actionsURL))
        #expect(f.v == 1 && f.actions.map(\.nonce) == ["a", "b"])
        let left = try FileManager.default.contentsOfDirectory(atPath: folder.path)
        #expect(left == ["actions.json"])
    }

    // Without this, a click made while actions.json could not be read replaced the file with a one-action file and
    // dropped every other pending action (and an unreadable file stayed replaced for good).
    @Test func anUnreadableActionsFileIsNeverReplaced() throws {
        let folder = Self.tempDir().appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        let store = NotchStore(folder: folder)
        let now: Int64 = 1_764_400_000_000
        // a missing file starts fresh
        try store.append(Self.act("first", at: now), now: now)
        // garbage: nothing is written, the bytes stay as they were
        let junk = Data("{\"v\":1,\"actions\":[half".utf8)
        try junk.write(to: store.actionsURL)
        #expect(throws: NotchActionsUnreadable.self) { try store.append(Self.act("second", at: now + 1), now: now + 1) }
        #expect(try Data(contentsOf: store.actionsURL) == junk)
        // valid JSON of the wrong shape counts as undecodable too
        let wrong = Data("[1,2,3]".utf8)
        try wrong.write(to: store.actionsURL)
        #expect(throws: NotchActionsUnreadable.self) { try store.append(Self.act("third", at: now + 2), now: now + 2) }
        #expect(try Data(contentsOf: store.actionsURL) == wrong)
        // a file that cannot be read (mode 000) is left alone as well
        let good = try appendActions([Self.act("kept", at: now)], to: nil, now: now)
        try good.write(to: store.actionsURL)
        chmod(store.actionsURL.path, 0)
        defer { chmod(store.actionsURL.path, 0o600) }
        if (try? Data(contentsOf: store.actionsURL)) == nil {   // (root can read anything: then there is nothing to prove)
            #expect(throws: NotchActionsUnreadable.self) { try store.append(Self.act("fourth", at: now + 3), now: now + 3) }
            chmod(store.actionsURL.path, 0o600)
            #expect(try Data(contentsOf: store.actionsURL) == good)
        }
        chmod(store.actionsURL.path, 0o600)
        // once it reads again, the next append goes through and keeps what was there
        try store.append(Self.act("fifth", at: now + 4), now: now + 4)
        struct File: Decodable { let v: Int; let actions: [NotchAction] }
        let f = try JSONDecoder().decode(File.self, from: Data(contentsOf: store.actionsURL))
        #expect(f.actions.map(\.nonce) == ["kept", "fifth"])
    }

    @Test func aClickQueuedWhileTheFileIsUnreadableIsWrittenWhenItReadsAgainAndOnlyThen() throws {
        let folder = Self.tempDir().appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        let store = NotchStore(folder: folder)
        let now: Int64 = 1_764_400_000_000
        let junk = Data("not json".utf8)
        try junk.write(to: store.actionsURL)
        var box = NotchOutbox()
        let queuedA = box.enqueue(Self.act("a", at: now))
        let wroteA = try box.flush(to: store, now: now)
        #expect(queuedA && !wroteA)                                      // unreadable: kept for the next tick
        #expect(box.queued.map(\.nonce) == ["a"])
        #expect(try Data(contentsOf: store.actionsURL) == junk)
        let queuedB = box.enqueue(Self.act("b", at: now + 500))
        let wroteB = try box.flush(to: store, now: now + 500)
        #expect(queuedB && !wroteB)
        try FileManager.default.removeItem(at: store.actionsURL)         // the file is fixed (here: gone)
        let wroteBoth = try box.flush(to: store, now: now + 1_000)
        #expect(wroteBoth && box.queued.isEmpty)
        struct File: Decodable { let v: Int; let actions: [NotchAction] }
        let f = try JSONDecoder().decode(File.self, from: Data(contentsOf: store.actionsURL))
        #expect(f.actions.map(\.nonce) == ["a", "b"])                    // each once, in click order
        let again = try box.flush(to: store, now: now + 1_500)             // nothing queued: nothing written twice
        #expect(again)
        #expect(try JSONDecoder().decode(File.self, from: Data(contentsOf: store.actionsURL)).actions.count == 2)
    }

    // Before: with a corrupt actions.json an Open/Later was queued, its note dismissed at once, and nothing ever reported
    // it (no nonce tracks them); a late write could open a tab the owner had left.
    @Test func anOpenOrLaterThatCannotBeWrittenIsRefusedNotQueued() throws {
        let folder = Self.tempDir().appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        let store = NotchStore(folder: folder)
        let now: Int64 = 1_764_400_000_000
        let junk = Data("not json".utf8)
        try junk.write(to: store.actionsURL)
        var box = NotchOutbox()
        func act(_ n: String, _ kind: String, at: Int64) -> NotchAction {
            NotchAction(nonce: n, generation: "g", noteId: "id", kind: kind, choice: nil, text: nil, at: at)
        }
        for k in ["open", "later"] {
            let r = try box.submit(act("n-\(k)", k, at: now), to: store, now: now)
            #expect(r == .refused, "\(k) is refused")
        }
        #expect(box.queued.isEmpty)                                       // nothing waits to be written late
        #expect(try Data(contentsOf: store.actionsURL) == junk)
        // an answer still waits (it reports "Sending…" and a result or "No answer")
        let q = try box.submit(act("n-allow", "allow", at: now), to: store, now: now)
        #expect(q == .queued && box.queued.map(\.nonce) == ["n-allow"])
        // the file recovers: the answer is written once, and Open writes at once
        try FileManager.default.removeItem(at: store.actionsURL)
        let o = try box.submit(act("n-open2", "open", at: now + 1_000), to: store, now: now + 1_000)
        #expect(o == .written && box.queued.isEmpty)
        struct File: Decodable { let v: Int; let actions: [NotchAction] }
        let f = try JSONDecoder().decode(File.self, from: Data(contentsOf: store.actionsURL))
        #expect(f.actions.map(\.nonce) == ["n-allow", "n-open2"])
    }

    @Test func theQueueHoldsAtMost20AndNeverWritesAClickOlderThan30s() throws {
        var box = NotchOutbox()
        let now: Int64 = 1_764_400_000_000
        for i in 0..<NotchOutbox.maxQueued { let ok = box.enqueue(Self.act("n\(i)", at: now)); #expect(ok) }
        #expect(NotchOutbox.maxQueued == 20)
        let extra = box.enqueue(Self.act("one-too-many", at: now))
        #expect(!extra)
        #expect(box.queued.count == 20 && !box.queued.contains { $0.nonce == "one-too-many" })
        // a click that waited past the keep time is dropped, not written late to a request that may have changed
        let folder = Self.tempDir().appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        let store = NotchStore(folder: folder)
        let flushed = try box.flush(to: store, now: now + NotchTiming.actionKeepMs + 1)
        #expect(flushed && box.queued.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: store.actionsURL.path))
        // a folder problem throws and keeps the queue (the caller decides)
        var b2 = NotchOutbox()
        let queuedX = b2.enqueue(Self.act("x", at: now))
        #expect(queuedX)
        let loose = Self.tempDir().appendingPathComponent("loose")
        try FileManager.default.createDirectory(at: loose, withIntermediateDirectories: true)
        chmod(loose.path, 0o755)
        do { _ = try b2.flush(to: NotchStore(folder: loose), now: now); Issue.record("a loose folder was written to") }
        catch is NotchFileError {}
        #expect(b2.queued.count == 1)
        b2.remove(nonce: "x")
        #expect(b2.queued.isEmpty)
    }

    @Test func heartbeatIsWrittenMode600AndDecodes() throws {
        let folder = Self.tempDir().appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        let store = NotchStore(folder: folder)
        try store.writeHeartbeat(NotchHeartbeat(pid: 42, at: 7, presenting: true))
        try store.writeHeartbeat(NotchHeartbeat(pid: 42, at: 8, presenting: false))
        let hb = try JSONDecoder().decode(NotchHeartbeat.self, from: Data(contentsOf: store.heartbeatURL))
        #expect(hb == NotchHeartbeat(pid: 42, at: 8, presenting: false) && Self.mode(store.heartbeatURL) == 0o600)
    }

    @Test func readStateDistinguishesMissingInvalidAndGoodAndIgnoresALooseFolder() throws {
        let folder = Self.tempDir().appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        let store = NotchStore(folder: folder)
        #expect(store.readState() == .missing)
        try Data("{ half".utf8).write(to: store.stateURL)
        #expect(store.readState() == .invalid)
        let good = """
        {"v":1,"at":5,"generation":"g","settings":{"notes":true,"counts":true,"glance":true,"floating":true},
         "counts":{"working":1,"needs":0,"ready":0},"notes":[],"glance":null,"results":{},"noteTerminals":[],"problem":null}
        """
        try Data(good.utf8).write(to: store.stateURL)
        guard case .state(let s) = store.readState() else { Issue.record("good state not read"); return }
        #expect(s.at == 5 && s.counts.working == 1)
        chmod(folder.path, 0o755)
        #expect(store.readState() == .missing)   // a folder that is not private shows nothing
    }

    @Test func theHotkeyFileIsReadOnlyFromAPrivateFolder() throws {
        let base = Self.tempDir()
        let folder = base.appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        let store = NotchStore(folder: folder)
        #expect(store.readHotkey() == nil)   // no file
        try Data("ctrl+opt+space\n".utf8).write(to: folder.appendingPathComponent("hotkey"))
        #expect(store.readHotkey() == "ctrl+opt+space\n")
        chmod(folder.path, 0o755)
        #expect(store.readHotkey() == nil)   // a loose folder cannot set the global hotkey
        chmod(folder.path, 0o700)
        let link = base.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: folder)
        #expect(NotchStore(folder: link).readHotkey() == nil)   // nor can a symlink to a good one
    }

    @Test func masterFlagOnlyOffTurnsItOff() {
        #expect(notchFlagOn(fileText: nil))
        #expect(notchFlagOn(fileText: "on\n"))
        #expect(notchFlagOn(fileText: ""))
        #expect(!notchFlagOn(fileText: "off\n"))
        #expect(!notchFlagOn(fileText: " off "))
    }

    @Test func randomHexIs32DistinctLowercaseHexChars() {
        let a = randomHex(16), b = randomHex(16)
        #expect(a.count == 32 && a != b)
        #expect(a.allSatisfy { "0123456789abcdef".contains($0) })
        #expect(randomHex(1).count == 2)
    }

    @Test func heartbeatPresentingNeedsFreshStateNotesOnFlagOnAndAPlace() {
        let now = NotchModelTests.now
        func presenting(_ s: NotchState?, flag: Bool = true, notch: Bool = true) -> Bool {
            heartbeatPresenting(state: s, now: now, flagOn: flag, hasNotch: notch)
        }
        let fresh = NotchModelTests.state()
        #expect(presenting(fresh))
        #expect(!presenting(nil))
        #expect(!presenting(fresh, flag: false))
        #expect(!presenting(NotchModelTests.state(at: now - 10_001)))
        #expect(presenting(NotchModelTests.state(at: now - 10_000)))
        let off = NotchSettings(notes: false, counts: true, glance: true, floating: true)
        #expect(!presenting(NotchModelTests.state(settings: off)))
        // no notch screen: only while the floating pill is allowed (lid closed with floating off → banners come back)
        let noFloat = NotchSettings(notes: true, counts: true, glance: true, floating: false)
        #expect(!presenting(NotchModelTests.state(settings: noFloat), notch: false))
        #expect(presenting(NotchModelTests.state(settings: noFloat), notch: true))
        #expect(presenting(fresh, notch: false))
    }
}
