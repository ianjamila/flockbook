import Foundation
import Testing
@testable import NotchKit

@Suite struct NotchClicksTests {
    static let now: Int64 = 1_764_400_000_000

    static func store() -> NotchStore {
        let folder = NotchFilesTests.tempDir().appendingPathComponent("notch")
        _ = NotchFolder.ensure(folder)
        return NotchStore(folder: folder)
    }

    static func click(_ kind: String, _ nonce: String, at: Int64 = now) -> NotchAction {
        NotchAction(nonce: nonce, generation: "g", noteId: "id", kind: kind, choice: nil, text: nil, at: at)
    }

    static func nonces(_ s: NotchStore) throws -> [String] {
        struct File: Decodable { var actions: [NotchAction] }
        guard let d = try? Data(contentsOf: s.actionsURL) else { return [] }
        return try JSONDecoder().decode(File.self, from: d).actions.map(\.nonce)
    }

    static func breakFile(_ s: NotchStore) throws { try Data("{\"v\":1,\"actions\":[half".utf8).write(to: s.actionsURL) }

    // Catches: a click the app could not send leaving the note unchanged, so the owner cannot tell it did nothing.
    @Test func refused_click_shows_not_sent_and_records_nothing() throws {
        let s = Self.store()
        try Self.breakFile(s)
        var c = NotchClicks()
        #expect(c.click(Self.click("open", "o1"), store: s, now: Self.now) == .notSent)
        #expect(c.notice == NotchNotice(text: "Not sent", at: Self.now))
        #expect(c.outbox.queued.isEmpty)
        // a click that went out leaves no notice behind
        var ok = NotchClicks()
        #expect(ok.click(Self.click("open", "o2"), store: Self.store(), now: Self.now) == .sent)
        #expect(ok.notice == nil)
    }

    // Catches: a 21st waiting answer being swallowed with no sign.
    @Test func full_queue_click_is_not_sent() throws {
        let s = Self.store()
        try Self.breakFile(s)
        var c = NotchClicks()
        for i in 0..<NotchOutbox.maxQueued { #expect(c.click(Self.click("allow", "a\(i)"), store: s, now: Self.now) == .waiting) }
        #expect(c.click(Self.click("allow", "a21"), store: s, now: Self.now) == .notSent)
        #expect(c.notice?.text == "Not sent")
        #expect(c.outbox.queued.count == NotchOutbox.maxQueued)
    }

    // Catches: an answer made while actions.json was unreadable never reaching the file.
    @Test func queued_answer_is_written_on_the_next_tick() throws {
        let s = Self.store()
        try Self.breakFile(s)
        var c = NotchClicks()
        #expect(c.click(Self.click("allow", "q1"), store: s, now: Self.now) == .waiting)
        #expect(c.notice == nil)
        #expect(c.tick(store: s, now: Self.now + 100) == false)
        try Data("{\"v\":1,\"actions\":[]}".utf8).write(to: s.actionsURL)
        #expect(c.tick(store: s, now: Self.now + 200) == true)
        #expect(try Self.nonces(s) == ["q1"])
        #expect(c.outbox.queued.isEmpty)
    }

    // Catches: an answer to a prompt long gone being typed into a terminal 30 s+ later.
    @Test func stale_queued_click_is_dropped_not_written_late() throws {
        let s = Self.store()
        try Self.breakFile(s)
        var c = NotchClicks()
        #expect(c.click(Self.click("allow", "old"), store: s, now: Self.now) == .waiting)
        try Data("{\"v\":1,\"actions\":[]}".utf8).write(to: s.actionsURL)
        #expect(c.tick(store: s, now: Self.now + NotchTiming.actionKeepMs + 1) == true)
        #expect(try Self.nonces(s).isEmpty)
    }

    // Catches: a click into a folder others can read being kept and sent once it is fixed.
    @Test func not_private_folder_click_is_not_sent_and_not_kept() {
        let folder = NotchFilesTests.tempDir().appendingPathComponent("notch")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        chmod(folder.path, 0o755)
        var c = NotchClicks()
        #expect(c.click(Self.click("allow", "x"), store: NotchStore(folder: folder), now: Self.now) == .notSent)
        #expect(c.outbox.queued.isEmpty)
        #expect(c.notice?.text == "Not sent")
        #expect(c.lastError != nil)
    }
}
