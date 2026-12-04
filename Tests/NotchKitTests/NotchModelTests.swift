import Foundation
import Testing
@testable import NotchKit

@Suite struct NotchModelTests {
    static let now: Int64 = 1_764_400_000_000

    static func note(_ id: String, _ kind: NotchKind = .approval, createdAt: Int64 = 1) -> NotchNote {
        NotchNote(id: id, kind: kind, title: "Needs you · \(id)", where: "ws", detail: "ls", actions: ["open", "later"],
                  choices: [], hint: nil, createdAt: createdAt)
    }

    static func glance() -> NotchGlance {
        NotchGlance(needs: [], working: [], ready: [], idleNoHandoff: 0,
                    alerts: NotchAlerts(needed: true, finished: false))
    }

    static func state(at: Int64 = now, notes: [NotchNote] = [], results: [String: String] = [:],
                      settings: NotchSettings = NotchSettings(notes: true, counts: true, glance: true, floating: true),
                      glance: NotchGlance? = glance()) -> NotchState {
        NotchState(v: 1, at: at, generation: "g", settings: settings,
                   counts: NotchCounts(working: 3, needs: 1, ready: 2), notes: notes, glance: glance,
                   results: results, noteTerminals: [], problem: nil)
    }

    static func inputs(_ s: NotchState?, hasNotch: Bool = true, hoverIdle: Bool = false, glanceKey: Bool = false,
                       dismissed: Set<String> = [], shownSince: [String: Int64] = [:], pinned: String? = nil,
                       myNonces: [String: Int64] = [:], flagOn: Bool = true, busy: Set<String> = []) -> NotchInputs {
        NotchInputs(state: s, now: now, hasNotch: hasNotch, hoverIdle: hoverIdle, glanceKey: glanceKey,
                    dismissed: dismissed, shownSince: shownSince, pinned: pinned, myNonces: myNonces, flagOn: flagOn,
                    busy: busy)
    }

    static let v1JSON = """
    {"v":1,"at":1764400000000,"generation":"abc","extra":1,
     "settings":{"notes":true,"counts":true,"glance":true,"floating":false,"x":1},
     "counts":{"working":3,"needs":1,"ready":2},
     "notes":[{"id":"n1","kind":"finishedHandoff","title":"t","where":"ws · pc","detail":"d",
               "actions":["reenter","copy"],"choices":[],"hint":null,"createdAt":1764399990000,"more":0}],
     "glance":{"needs":[{"id":"a","title":"t","where":"w"}],"working":[],
               "ready":[{"id":"r","title":"t","where":"w","doneAt":1764399000000}],
               "idleNoHandoff":4,"alerts":{"needed":true,"finished":false},
               "limits":{"week":"62%","resetsAt":1764600000000}},
     "results":{"n":"Sent"},"noteTerminals":["t3","pc/t5"],"problem":null}
    """

    @Test func decodesV1IgnoringUnknownKeys() throws {
        let s = try JSONDecoder().decode(NotchState.self, from: Data(Self.v1JSON.utf8))
        #expect(s.generation == "abc" && s.settings.floating == false && s.counts.ready == 2)
        #expect(s.notes[0].kind == .finishedHandoff && s.notes[0].where == "ws · pc" && s.notes[0].hint == nil)
        #expect(s.glance?.ready[0].doneAt == 1_764_399_000_000)   // the old "limits" key in the fixture is an unknown key now
        #expect(s.glance?.needs[0].where == "w" && s.glance?.idleNoHandoff == 4)
        #expect(s.results == ["n": "Sent"] && s.noteTerminals == ["t3", "pc/t5"] && s.problem == nil)
        let v2 = Self.v1JSON.replacingOccurrences(of: "\"v\":1", with: "\"v\":2")
        #expect(throws: (any Error).self) { try JSONDecoder().decode(NotchState.self, from: Data(v2.utf8)) }
    }

    @Test func decodesOffStateWithNullGlanceAndNoHint() throws {
        let off = """
        {"v":1,"at":1,"generation":"g","settings":{"notes":false,"counts":true,"glance":true,"floating":true},
         "counts":{"working":0,"needs":0,"ready":0},"notes":[],"glance":null,"results":{},"noteTerminals":[],"problem":null}
        """
        let s = try JSONDecoder().decode(NotchState.self, from: Data(off.utf8))
        #expect(s.glance == nil && s.settings.notes == false)
        let noHint = Self.v1JSON.replacingOccurrences(of: "\"hint\":null,", with: "")
        #expect(try JSONDecoder().decode(NotchState.self, from: Data(noHint.utf8)).notes[0].hint == nil)
    }

    // Catches: a glance row with a bar failing to decode (or a barless one from an older mod no longer decoding); a null fill (the gliding block) read as 0.
    @Test func testGlanceRowDecodesWithAndWithoutProgress() throws {
        let json = """
        {"needs":[{"id":"n","title":"t","where":"w","progress":{"tone":"blocked","fill":null,"right":"needs you","info":"Waiting for you"}}],
         "working":[{"id":"a","title":"t","where":"w","progress":{"tone":"working","fill":0.6,"right":"60%","info":"Round 2 of 3"}},
                    {"id":"b","title":"t","where":"w"}],
         "ready":[{"id":"r","title":"t","where":"w","doneAt":1,"progress":{"tone":"done","fill":1,"right":"done","info":"Finished"}},
                  {"id":"q","title":"t","where":"w","doneAt":2}],
         "idleNoHandoff":0,"alerts":{"needed":true,"finished":true},"limits":null}
        """
        let g = try JSONDecoder().decode(NotchGlance.self, from: Data(json.utf8))
        #expect(g.working[0].progress == NotchProgress(tone: "working", fill: 0.6, right: "60%", info: "Round 2 of 3"))
        #expect(g.working[1].progress == nil)
        #expect(g.needs[0].progress?.fill == nil && g.needs[0].progress?.tone == "blocked")
        #expect(g.ready[0].progress?.tone == "done" && g.ready[1].progress == nil)
    }

    // Catches (owner 12-03, aligned notch labels): a working bar's percentage / time columns not decoding, or a mod from
    // before them (no "cols") no longer decoding.
    @Test func testProgressColumnsDecode() throws {
        let with = #"{"tone":"working","fill":0.6,"right":"60% · 8m left","cols":{"pct":"60%","time":"8m left"},"info":"i"}"#
        let p = try JSONDecoder().decode(NotchProgress.self, from: Data(with.utf8))
        #expect(p.cols == NotchCols(pct: "60%", time: "8m left"))
        let glide = #"{"tone":"working","fill":null,"right":"40m so far","cols":{"pct":null,"time":"40m so far"},"info":"i"}"#
        #expect(try JSONDecoder().decode(NotchProgress.self, from: Data(glide.utf8)).cols == NotchCols(pct: nil, time: "40m so far"))
        let old = #"{"tone":"working","fill":0.6,"right":"60%","info":"i"}"#
        #expect(try JSONDecoder().decode(NotchProgress.self, from: Data(old.utf8)).cols == nil)
    }

    @Test func staleStateShowsNothing() {
        let a = Self.note("a")
        #expect(notchDisplay(Self.inputs(Self.state(at: Self.now - 10_001, notes: [a]))) == .hidden)
        #expect(notchDisplay(Self.inputs(Self.state(at: Self.now - 9_000, notes: [a]))) == .note(a, more: 0))
        #expect(notchDisplay(Self.inputs(nil)) == .hidden)
    }

    @Test func flagOffOrNotesOffHides() {
        let a = Self.note("a")
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a]), flagOn: false)) == .hidden)
        let off = NotchSettings(notes: false, counts: true, glance: true, floating: true)
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a], settings: off))) == .hidden)
    }

    @Test func noNotchScreenUsesPillOnlyWhenAllowed() {
        let a = Self.note("a")
        let noFloat = NotchSettings(notes: true, counts: true, glance: true, floating: false)
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a], settings: noFloat), hasNotch: false)) == .hidden)
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a]), hasNotch: false)) == .note(a, more: 0))
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a], settings: noFloat), hasNotch: true)) == .note(a, more: 0))
    }

    @Test func queueShowsOldestAndMore() {
        let notes = (1...5).map { Self.note("n\($0)", createdAt: Int64(6 - $0)) }   // createdAt 5...1
        #expect(notchDisplay(Self.inputs(Self.state(notes: notes))) == .note(notes[4], more: 4))
        #expect(notchDisplay(Self.inputs(Self.state(notes: notes), dismissed: ["n5"])) == .note(notes[3], more: 3))
    }

    @Test func needsBeatsFinished() {
        let fin = Self.note("f", .finishedHandoff, createdAt: 1)
        let ap = Self.note("a", .approval, createdAt: 9)
        #expect(notchDisplay(Self.inputs(Self.state(notes: [fin, ap]))) == .note(ap, more: 1))
    }

    @Test func finishedAutoHidesAfter8s() {
        let fin = Self.note("f", .finished)
        let fh = Self.note("h", .finishedHandoff, createdAt: 2)
        let ap = Self.note("a", .approval, createdAt: 3)
        let st = Self.state(notes: [fin, fh, ap])
        let old = Self.now - 8_000
        #expect(notchDisplay(Self.inputs(st, shownSince: ["f": old, "h": old])) == .note(ap, more: 0))
        #expect(notchDisplay(Self.inputs(st, shownSince: ["f": Self.now - 7_999])) == .note(ap, more: 2))
        // a finished note still inside its 8 s shows once nothing needs you
        #expect(notchDisplay(Self.inputs(Self.state(notes: [fin]), shownSince: ["f": Self.now - 7_999])) == .note(fin, more: 0))
        #expect(notchDisplay(Self.inputs(Self.state(notes: [fin, fh]), shownSince: ["f": old, "h": old])) == .counts(st.counts))
        // an approval shown for a minute stays
        #expect(notchDisplay(Self.inputs(Self.state(notes: [ap]), shownSince: ["a": Self.now - 60_000])) == .note(ap, more: 0))
    }

    @Test func pinnedNoteStaysWhenNewerArrives() {
        let fin = Self.note("f", .finished, createdAt: 1)
        let ap = Self.note("a", .approval, createdAt: 2)
        let pinnedOld = Self.now - 60_000
        #expect(notchDisplay(Self.inputs(Self.state(notes: [fin, ap]), shownSince: ["f": pinnedOld], pinned: "f"))
                == .note(fin, more: 1))
        #expect(notchDisplay(Self.inputs(Self.state(notes: [ap]), pinned: "f")) == .note(ap, more: 0))
    }

    @Test func confirmationFromMyNonce() {
        let st = Self.state(results: ["n": "Sent"])
        #expect(notchDisplay(Self.inputs(st, myNonces: ["n": Self.now - 1_000])) == .confirmation("Sent"))
        #expect(notchDisplay(Self.inputs(st, myNonces: ["other": Self.now - 1_000])) == .counts(st.counts))
        let a = Self.note("a")
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a], results: ["n": "Sent"]), myNonces: ["n": Self.now]))
                == .confirmation("Sent"))
    }

    @Test func unansweredNonceShowsNoAnswer() {
        let st = Self.state()
        #expect(notchDisplay(Self.inputs(st, myNonces: ["n": Self.now - 30_001]))
                == .confirmation("No answer: check the tab"))
        #expect(notchDisplay(Self.inputs(st, myNonces: ["n": Self.now - 29_000])) == .counts(st.counts))
    }

    @Test func glanceOnlyFromIdleOrKey() {
        let a = Self.note("a")
        let g = Self.glance()
        #expect(notchDisplay(Self.inputs(Self.state(), hoverIdle: true)) == .glance(g))
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a]), hoverIdle: true)) == .note(a, more: 0))
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a]), hoverIdle: false)) == .note(a, more: 0))
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a]), glanceKey: true)) == .glance(g))
        let off = NotchSettings(notes: true, counts: true, glance: false, floating: true)
        let st = Self.state(notes: [a], settings: off)
        #expect(notchDisplay(Self.inputs(st, hoverIdle: true, glanceKey: true)) == .note(a, more: 0))
        // glance on but the state carries none: nothing to show
        #expect(notchDisplay(Self.inputs(Self.state(glance: nil), hoverIdle: true)) == .counts(Self.state().counts))
    }

    @Test func countsOnlyWhenIdleAndAllowed() {
        let a = Self.note("a")
        let c = NotchCounts(working: 3, needs: 1, ready: 2)
        #expect(notchDisplay(Self.inputs(Self.state())) == .counts(c))
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a]))) == .note(a, more: 0))
        #expect(notchDisplay(Self.inputs(Self.state(notes: [a]), dismissed: ["a"])) == .counts(c))
        let off = NotchSettings(notes: true, counts: false, glance: true, floating: true)
        #expect(notchDisplay(Self.inputs(Self.state(settings: off))) == .hidden)
    }

    @Test func appendActionsPrunesOld() throws {
        func act(_ n: String, at: Int64) -> NotchAction {
            NotchAction(nonce: n, generation: "g", noteId: "id", kind: "allow", choice: nil, text: nil, at: at)
        }
        let first = try appendActions([act("old", at: Self.now - 30_001)], to: nil, now: Self.now - 30_001)
        let second = try appendActions([act("edge", at: Self.now - 30_000)], to: first, now: Self.now - 30_001)
        let third = try appendActions([act("new", at: Self.now)], to: second, now: Self.now)
        struct File: Decodable { let v: Int; let actions: [NotchAction] }
        let f = try JSONDecoder().decode(File.self, from: third)
        #expect(f.v == 1 && f.actions.map(\.nonce) == ["edge", "new"])
        // garbage is never silently replaced by a one-action file
        #expect(throws: NotchActionsUnreadable.self) { try appendActions([act("x", at: Self.now)], to: Data("nope".utf8), now: Self.now) }
    }

    @Test func aBusyNoteDisplaysSending() {
        let a = Self.note("a")
        let st = Self.state(notes: [a])
        #expect(notchDisplay(Self.inputs(st)) == .note(a, more: 0))
        #expect(notchDisplay(Self.inputs(st, busy: ["a"])) == .sending(a, more: 0))
        // busy is about the shown note only: another note's click never changes this one
        #expect(notchDisplay(Self.inputs(st, busy: ["b"])) == .note(a, more: 0))
        // a finished note clicked at 7.9 s stays up (as "Sending…") instead of vanishing at 8 s
        let f = Self.note("f", .finishedHandoff)
        let fs = Self.state(notes: [f])
        let old = [f.id: Self.now - NotchTiming.finishedAutoHideMs - 1]
        #expect(notchDisplay(Self.inputs(fs, shownSince: old)) == .counts(fs.counts))
        #expect(notchDisplay(Self.inputs(fs, shownSince: old, busy: ["f"])) == .sending(f, more: 0))
        // the glance, when asked for, still wins
        #expect(notchDisplay(Self.inputs(st, glanceKey: true, busy: ["a"])) == .glance(Self.glance()))
    }

    @Test func choiceDetailsDecodeAndOldStateWithoutThemStillDecodes() throws {
        func note(_ extra: String) -> String {
            """
            {"v":1,"at":1,"generation":"g","settings":{"notes":true,"counts":true,"glance":true,"floating":true},
             "counts":{"working":0,"needs":1,"ready":0},
             "notes":[{"id":"q","kind":"question","title":"t","where":"w","detail":"d","actions":["choose","type","open","later"],
                       "choices":["Red","Blue"],"hint":null,"createdAt":1\(extra)}],
             "glance":null,"results":{},"noteTerminals":[],"problem":null}
            """
        }
        let withDetails = try JSONDecoder().decode(NotchState.self, from: Data(note(#","choiceDetails":["warm",""]"#).utf8))
        #expect(withDetails.notes[0].choiceDetails == ["warm", ""])
        let old = try JSONDecoder().decode(NotchState.self, from: Data(note("").utf8))   // a mod from before this change
        #expect(old.notes[0].choiceDetails == nil && old.notes[0].choices == ["Red", "Blue"])
        // the buttons carry the detail of their own choice; a missing or blank one is none (never another choice's)
        var n = old.notes[0]
        n.choiceDetails = ["warm"]
        let l = noteLayout(n)
        #expect(l.buttons.filter { $0.kind == "choose" }.map(\.detail) == ["warm", nil])
        n.choiceDetails = ["  ", "cool"]
        #expect(noteLayout(n).buttons.filter { $0.kind == "choose" }.map(\.detail) == [nil, "cool"])
        n.choiceDetails = nil
        #expect(noteLayout(n).buttons.allSatisfy { $0.detail == nil })
    }

    @Test func heartbeatRoundTrips() throws {
        let hb = NotchHeartbeat(pid: 123, at: Self.now, presenting: true)
        let back = try JSONDecoder().decode(NotchHeartbeat.self, from: JSONEncoder().encode(hb))
        #expect(back == hb)
    }
}

@Suite struct NotchReadyRowActionsTests {
    @Test func readyRowDecodesActionsAndOldRowsDecodeNil() throws {
        func row(_ extra: String) throws -> NotchReadyRow {
            try JSONDecoder().decode(NotchReadyRow.self, from: Data(#"{"id":"r","title":"t","where":"w","doneAt":1\#(extra)}"#.utf8))
        }
        #expect(try row(#","actions":["open"]"#).actions == ["open"])
        #expect(try row("").actions == nil)   // a mod from before this change: today's buttons
        #expect(NotchReadyRow(id: "r", title: "t", where: "w", doneAt: 1).actions == nil)
    }
}

@Suite struct NotchNoticeDisplayTests {
    typealias M = NotchModelTests
    static func inputs(_ s: NotchState?, notice: NotchNotice?, myNonces: [String: Int64] = [:], now: Int64 = M.now,
                       sending: NotchNote? = nil) -> NotchInputs {
        var i = M.inputs(s, myNonces: myNonces)
        i.now = now; i.notice = notice; i.sending = sending
        return i
    }

    // Catches: a refused click that shows nothing, or a "Not sent" that never goes away.
    @Test func notice_shows_for_the_hold_then_the_note_returns() {
        let a = M.note("a")
        let st = M.state(notes: [a])
        let n = NotchNotice(text: NotchTiming.notSentText, at: M.now)
        #expect(notchDisplay(Self.inputs(st, notice: n)) == .confirmation("Not sent"))
        #expect(notchDisplay(Self.inputs(st, notice: n, now: M.now + NotchSession.confirmationHoldMs - 1)) == .confirmation("Not sent"))
        let later = M.now + NotchSession.confirmationHoldMs
        #expect(notchDisplay(Self.inputs(M.state(at: later, notes: [a]), notice: n, now: later)) == .note(a, more: 0))
        // it outranks "Sending…" for another note, but not the result of the owner's own action
        #expect(notchDisplay(Self.inputs(st, notice: n, sending: a)) == .confirmation("Not sent"))
        let withResult = M.state(notes: [a], results: ["n": "Sent"])
        #expect(notchDisplay(Self.inputs(withResult, notice: n, myNonces: ["n": M.now])) == .confirmation("Sent"))
    }
}

@Suite struct NotchMoreBadgeTests {
    typealias M = NotchModelTests

    // Catches: a second tab with the same title and place vanishing from the "+N more" badge while an answer is sending.
    @Test func more_counts_a_same_title_tab_while_a_gone_note_is_sending() {
        let x = M.note("x")                                                  // the note being answered: its id has left the state
        var y = M.note("y"); y.title = x.title; y.where = x.where           // its replacement twin (same request, new id)
        var z = M.note("z"); z.title = x.title; z.where = x.where           // another tab with the same name and place
        var i = M.inputs(M.state(notes: [y, z]))
        i.sending = x
        #expect(notchDisplay(i) == .sending(x, more: 1))
        // one same-named note and the sent note gone: it is taken for the twin (the request moved on), so 0
        var j = M.inputs(M.state(notes: [z]))
        j.sending = x
        #expect(notchDisplay(j) == .sending(x, more: 0))
        // the sending note still in the state: itself is excluded by id, a same-named tab counts
        var k = M.inputs(M.state(notes: [x, z]))
        k.sending = x
        #expect(notchDisplay(k) == .sending(x, more: 1))
    }
}

extension NotchMoreBadgeTests {
    // Catches: an OLDER tab with the same name being taken for the sent note's twin (a twin is re-issued AFTER the sent note).
    @Test func more_tells_an_older_same_named_tab_from_the_twin() {
        let x = M.note("x", createdAt: 5)                                    // the sent note, gone from the state
        var older = M.note("o", createdAt: 2); older.title = x.title; older.where = x.where
        var twin = M.note("t", createdAt: 6); twin.title = x.title; twin.where = x.where
        var i = M.inputs(M.state(notes: [older]))
        i.sending = x
        #expect(notchDisplay(i) == .sending(x, more: 1))                     // older: a second tab, not the twin
        var j = M.inputs(M.state(notes: [twin]))
        j.sending = x
        #expect(notchDisplay(j) == .sending(x, more: 0))                     // created after: the twin
        var k = M.inputs(M.state(notes: [older, twin]))
        k.sending = x
        #expect(notchDisplay(k) == .sending(x, more: 1))                     // both: only the twin is left out
    }

    // Catches: a shown note that is still in the state but hidden (dismissed) being treated as gone, dropping a same-named tab.
    @Test func more_keeps_a_same_named_tab_when_the_sent_note_is_hidden_but_present() {
        let x = M.note("x")
        var z = M.note("z"); z.title = x.title; z.where = x.where
        var i = M.inputs(M.state(notes: [x, z]))
        i.sending = x
        i.dismissed = [x.id]
        #expect(notchDisplay(i) == .sending(x, more: 1))
    }
}

@Suite struct NotchQuestionsContractTests {
    // Catches: a mod from before #9 (no `questions`) failing to decode, or a new note losing its questions.
    @Test func note_with_questions_decodes_and_old_note_decodes_nil() throws {
        let base = #"{"id":"n","kind":"question","title":"t","where":"w","detail":"d","actions":["answer","open"],"choices":[],"hint":null,"createdAt":1"#
        let withQ = base + #","questions":[{"text":"Which?","multi":true,"choices":["a","b"],"choiceDetails":["x",""]},{"text":"Why?","multi":false,"choices":["c"]}]}"#
        let n = try JSONDecoder().decode(NotchNote.self, from: Data(withQ.utf8))
        #expect(n.questions == [NotchQuestion(text: "Which?", multi: true, choices: ["a", "b"], choiceDetails: ["x", ""]),
                                NotchQuestion(text: "Why?", multi: false, choices: ["c"])])
        let old = try JSONDecoder().decode(NotchNote.self, from: Data((base + "}").utf8))
        #expect(old.questions == nil)
    }

    // Catches: a new `answer` click writing `"picks":null` (an old mod reading it) or losing a pick on the way out.
    @Test func answer_action_encodes_picks_and_texts_and_omits_them_when_nil() throws {
        let enc = JSONEncoder(); enc.outputFormatting = [.sortedKeys]
        let a = NotchAction(nonce: "n", generation: "g", noteId: "id", kind: "answer", choice: nil, text: nil, at: 5,
                            picks: [[0, 2], []], texts: ["", "mine"])
        let json = String(decoding: try enc.encode(a), as: UTF8.self)
        #expect(json.contains(#""picks":[[0,2],[]]"#) && json.contains(#""texts":["","mine"]"#))
        let back = try JSONDecoder().decode(NotchAction.self, from: Data(json.utf8))
        #expect(back == a)
        let plain = String(decoding: try enc.encode(NotchAction(nonce: "n", generation: "g", noteId: "id", kind: "allow", choice: nil, text: nil, at: 5)), as: UTF8.self)
        #expect(!plain.contains("picks") && !plain.contains("texts"))
    }
}
