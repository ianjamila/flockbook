import Foundation
import Testing
@testable import NotchKit

@Suite struct NotchSessionTests {
    static let now = NotchModelTests.now

    static func act(_ nonce: String, _ kind: String, note: String = "a", at: Int64 = now) -> NotchAction {
        makeNotchAction(kind: kind, noteId: note, generation: "g", now: at, nonce: nonce)
    }

    @Test func onlyResultWritingKindsAreTracked() {
        var s = NotchSession()
        for k in ["allow", "deny", "choose", "type", "reenter", "copy"] { let tracked = s.record(Self.act("n-\(k)", k)); #expect(tracked) }
        for k in ["open", "later", "switch"] { let tracked = s.record(Self.act("n-\(k)", k)); #expect(!tracked) }
        #expect(Set(s.myNonces.keys) == Set(["allow", "deny", "choose", "type", "reenter", "copy"].map { "n-\($0)" }))
        // an untracked Open never turns into a false "No answer" 30 s later
        var o = NotchSession()
        o.record(Self.act("o", "open"))
        let late = Self.now + 40_000
        let st = NotchModelTests.state(at: late)
        let i = o.inputs(state: st, now: late, hasNotch: true, hoverIdle: false, glanceKey: false, flagOn: true)
        #expect(notchDisplay(i) == .counts(st.counts))
    }

    @Test func aNonceIsDroppedOnceItsResultHasBeenShownLongEnough() {
        var s = NotchSession()
        s.record(Self.act("n", "allow"))
        let st = NotchModelTests.state(results: ["n": "Sent"])
        s.sync(state: st, now: Self.now + 100)
        #expect(s.myNonces["n"] != nil)   // first sight: still shown
        s.sync(state: st, now: Self.now + 100 + NotchSession.confirmationHoldMs - 1)
        #expect(s.myNonces["n"] != nil)
        s.sync(state: st, now: Self.now + 100 + NotchSession.confirmationHoldMs)
        #expect(s.myNonces["n"] == nil)   // gone: "Sent" does not come back, and the dict does not grow forever
    }

    @Test func noAnswerShowsAfter30sThenGoesAway() {
        var s = NotchSession()
        s.record(Self.act("n", "reenter"))
        let late = Self.now + NotchTiming.noAnswerAfterMs + 1
        s.sync(state: NotchModelTests.state(at: late), now: late)
        #expect(s.myNonces["n"] != nil)
        let i = s.inputs(state: NotchModelTests.state(at: late), now: late, hasNotch: true, hoverIdle: false, glanceKey: false, flagOn: true)
        #expect(notchDisplay(i) == .confirmation(NotchTiming.noAnswerText))
        let later = late + NotchSession.noAnswerHoldMs
        s.sync(state: NotchModelTests.state(at: later), now: later)
        #expect(s.myNonces.isEmpty)
    }

    @Test func aStaleNonceIsForgottenEvenWithoutAState() {
        var s = NotchSession()
        s.record(Self.act("n", "copy"))
        s.sync(state: nil, now: Self.now + NotchSession.tooLongMs + 1)
        #expect(s.myNonces.isEmpty)
    }

    @Test func aNoteIsBusyUntilItsResultArrivesThenButtonsComeBack() {
        var s = NotchSession()
        s.record(Self.act("n", "allow", note: "a"))
        #expect(s.isBusy(noteId: "a", state: NotchModelTests.state(), now: Self.now + 500))     // double click blocked
        #expect(!s.isBusy(noteId: "b", state: NotchModelTests.state(), now: Self.now + 500))
        #expect(!s.isBusy(noteId: "a", state: NotchModelTests.state(results: ["n": "Sent"]), now: Self.now + 500))
        #expect(!s.isBusy(noteId: "a", state: NotchModelTests.state(), now: Self.now + 30_001))  // never stuck forever
        var fire = NotchSession()
        fire.record(Self.act("o", "open", note: "a"))
        #expect(!fire.isBusy(noteId: "a", state: NotchModelTests.state(), now: Self.now))       // Open never locks the note
    }

    @Test func syncForgetsWhatBelongsToGoneNotes() {
        var s = NotchSession()
        s.dismissed = ["a", "gone"]
        s.shownSince = ["a": 1, "gone": 2]
        s.drafts = ["a": "x", "gone": "typed answer"]
        s.pinned = "gone"
        s.sync(state: NotchModelTests.state(notes: [NotchModelTests.note("a")]), now: Self.now)
        #expect(s.dismissed == ["a"] && s.shownSince.keys.sorted() == ["a"] && s.drafts == ["a": "x"] && s.pinned == nil)
        // an unreadable/absent state does not wipe the owner's draft
        s.sync(state: nil, now: Self.now)
        #expect(s.drafts == ["a": "x"])
    }

    @Test func dismissUnpinsThatNote() {
        var s = NotchSession()
        s.pinned = "a"
        s.dismiss("b")
        #expect(s.pinned == "a")
        s.dismiss("a")
        #expect(s.pinned == nil && s.dismissed == ["a", "b"])
    }

    @Test func aFinishedNoteIsTimedFromTheFirstTimeItWasShown() {
        var s = NotchSession()
        let fin = NotchModelTests.note("f", .finishedHandoff)
        let st = NotchModelTests.state(notes: [fin])
        s.didShow(.note(fin, more: 0), now: Self.now - 8_000)
        s.didShow(.note(fin, more: 0), now: Self.now - 1)   // a second frame must not reset the clock
        #expect(s.shownSince["f"] == Self.now - 8_000)
        s.didShow(.counts(st.counts), now: Self.now)
        #expect(s.shownSince.count == 1)
        let i = s.inputs(state: st, now: Self.now, hasNotch: true, hoverIdle: false, glanceKey: false, flagOn: true)
        #expect(notchDisplay(i) == .counts(st.counts))
    }

    @Test func switchActionCarriesTheAlertAndNoNote() {
        let on = makeSwitchAction(alert: "finished", on: true, generation: "g1", now: Self.now)
        #expect(on.kind == "switch" && on.noteId == "" && on.text == "finished" && on.choice == 1 && on.generation == "g1")
        #expect(makeSwitchAction(alert: "needed", on: false, generation: "g", now: 1).choice == 0)
        let a = makeNotchAction(kind: "allow", noteId: "n", generation: "g", now: 1)
        let b = makeNotchAction(kind: "allow", noteId: "n", generation: "g", now: 1)
        #expect(a.nonce.count == 32 && a.nonce != b.nonce)
    }

    @Test func answersAreTrimmedAndEmptyOnesNotSent() {
        #expect(normalizedAnswer("  yes please \n") == "yes please")
        #expect(normalizedAnswer("   \n") == nil)
        #expect(normalizedAnswer("") == nil)
    }
}

@Suite struct NotchButtonsTests {
    static func note(_ kind: NotchKind, _ actions: [String], choices: [String] = [], hint: String? = nil,
                     detail: String = "d") -> NotchNote {
        NotchNote(id: "x", kind: kind, title: "t", where: "w", detail: detail, actions: actions, choices: choices,
                  hint: hint, createdAt: 1)
    }

    @Test func approvalShowsAllowOnceFirstThenDenyOpenLater() {
        let l = noteLayout(Self.note(.approval, ["allow", "deny", "open", "later"]))
        #expect(l.buttons.map(\.label) == ["Allow once", "Deny", "Open", "Later"])
        #expect(l.buttons.filter(\.primary).map(\.kind) == ["allow"])
    }

    @Test func aClippedApprovalNeverOffersAllow() {
        let l = noteLayout(Self.note(.approval, ["open", "later"], hint: "Read it in the terminal"))
        #expect(!l.buttons.contains { $0.kind == "allow" || $0.kind == "deny" })
        #expect(l.hintLine == "Read it in the terminal" && l.buttons.map(\.kind) == ["open", "later"])
    }

    @Test func aQuestionShowsOneButtonPerChoiceInOrderAndTheTypeField() {
        let l = noteLayout(Self.note(.question, ["choose", "type", "open", "later"], choices: ["Yes", "", "No"]))
        #expect(l.buttons.compactMap { $0.kind == "choose" ? $0.choice : nil } == [0, 1, 2])
        #expect(l.buttons.prefix(3).map(\.label) == ["Yes", "Option 2", "No"])
        #expect(l.hasTypeField)
    }

    @Test func choicesWithoutTheChooseActionShowNothing() {
        let l = noteLayout(Self.note(.question, ["open", "later"], choices: ["Yes", "No"], hint: "Answer this one in Herdr"))
        #expect(l.buttons.map(\.kind) == ["open", "later"] && !l.hasTypeField)
    }

    @Test func aHandoffShowsReenterWithItsShortcutAndOpenTab() {
        let l = noteLayout(Self.note(.finishedHandoff, ["reenter", "copy", "open", "later"]))
        #expect(l.buttons.map(\.label) == ["Clear & re-enter", "Copy prompt", "Open tab", "Later"])
        #expect(l.buttons[0].shortcut == "⌘⏎" && l.offersReenter)
        #expect(!noteLayout(Self.note(.finished, ["open", "later"])).offersReenter)
    }

    @Test func anOtherNoteShowsItsHintElseTheAskLine() {
        #expect(noteLayout(Self.note(.other, ["open", "later"], hint: "Answer this one in Herdr", detail: "ask")).body
                == "Answer this one in Herdr")
        #expect(noteLayout(Self.note(.other, ["open", "later"], detail: "Merge #12?")).body == "Merge #12?")
        #expect(noteLayout(Self.note(.other, ["open", "later"], hint: "", detail: "Merge #12?")).body == "Merge #12?")
    }

    @Test func unknownActionsAreIgnored() {
        let l = noteLayout(Self.note(.other, ["frobnicate", "open"]))
        #expect(l.buttons.map(\.kind) == ["open"])
    }
}

@Suite struct NotchHotkeyTests {
    @Test func parsesTheDefaultAndModifiedForms() {
        #expect(NotchHotkey.parse("opt+space") == NotchHotkey.default)
        #expect(NotchHotkey.parse("ctrl+opt+space") == NotchHotkey(keyCode: 49, modifiers: 4096 | 2048))
        #expect(NotchHotkey.parse(" Cmd+Shift+G\n") == NotchHotkey(keyCode: 5, modifiers: 256 | 512))
    }

    @Test func rejectsABareKeyAndNonsense() {
        #expect(NotchHotkey.parse("space") == nil)      // would swallow every space typed
        #expect(NotchHotkey.parse("opt+banana") == nil)
        #expect(NotchHotkey.parse("opt") == nil)
        #expect(NotchHotkey.parse("opt+a+b") == nil)
        #expect(NotchHotkey.parse("") == nil && NotchHotkey.parse(nil) == nil)
    }
}
