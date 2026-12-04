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

    @Test func aDroppedSwitchClickRevertsAfter5s() {
        var s = NotchSession()
        s.setPendingSwitch(alert: "needed", on: false, now: Self.now)
        // the state never confirms (takeover, old age): the toggle shows the click for 5 s, then the state again
        s.syncSwitches(needed: true, finished: true, now: Self.now + NotchSession.switchRevertMs - 1)
        #expect(s.pendingSwitchValues == ["needed": false])
        s.syncSwitches(needed: true, finished: true, now: Self.now + NotchSession.switchRevertMs)
        #expect(s.pendingSwitchValues.isEmpty)
        // a confirmed click clears at once; a missing glance keeps it until the expiry
        s.setPendingSwitch(alert: "finished", on: false, now: Self.now)
        s.syncSwitches(needed: nil, finished: nil, now: Self.now + 1_000)
        #expect(s.pendingSwitchValues == ["finished": false])
        s.syncSwitches(needed: true, finished: false, now: Self.now + 2_000)
        #expect(s.pendingSwitchValues.isEmpty)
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

    /// What render does: the frame that uncovers a note, and the one after the grow animation has run.
    static func draw(_ s: inout NotchSession, _ d: NotchDisplay, at t: Int64) {
        s.didShow(d, now: t)
        s.didShow(d, now: t + NotchSession.growAnimationMs)
    }

    @Test func aNoteThatReplacedAnotherIgnoresKeyClicksFor500ms() {
        var s = NotchSession()
        let a = NotchModelTests.note("a"), b = NotchModelTests.note("b")
        Self.draw(&s, .note(a, more: 1), at: Self.now)
        #expect(s.allowsClick(kind: "allow", id: "a", now: Self.now + 2_000))        // A has been up a while
        // A leaves the state; B is drawn in the same place with the same buttons
        let t = Self.now + 2_000
        s.sync(state: NotchModelTests.state(notes: [b]), now: t)
        Self.draw(&s, .note(b, more: 0), at: t)
        let drawn = t + NotchSession.growAnimationMs
        for k in ["allow", "deny", "choose", "type", "reenter"] {
            #expect(!s.allowsClick(kind: k, id: "b", now: drawn + 1), "\(k) must wait")
            #expect(!s.allowsClick(kind: k, id: "b", now: drawn + NotchSession.answerClickGuardMs - 1), "\(k) must wait")
            #expect(s.allowsClick(kind: k, id: "b", now: drawn + NotchSession.answerClickGuardMs), "\(k) after the delay")
        }
    }

    // Item 4 of #12: a note brought back (a confirmation or the glance covered it, a pin ended) is clickable at once,
    // so a click aimed at what stood there a moment ago landed on the re-shown request.
    @Test func aNoteUncoveredAgainIsGuardedFor500ms() {
        var s = NotchSession()
        let a = NotchModelTests.note("a")
        Self.draw(&s, .note(a, more: 0), at: Self.now)
        #expect(s.allowsClick(kind: "allow", id: "a", now: Self.now + 5_000))
        for cover in [NotchDisplay.confirmation("Sent"), .glance(NotchModelTests.glance()), .counts(NotchModelTests.state().counts), .hidden] {
            s.didShow(cover, now: Self.now + 6_000)
            let back = Self.now + 7_000
            Self.draw(&s, .note(a, more: 0), at: back)
            let drawn = back + NotchSession.growAnimationMs
            #expect(!s.allowsClick(kind: "allow", id: "a", now: back + 1), "\(cover): just uncovered")
            #expect(!s.allowsClick(kind: "deny", id: "a", now: drawn + NotchSession.answerClickGuardMs - 1), "\(cover)")
            #expect(s.allowsClick(kind: "allow", id: "a", now: drawn + NotchSession.answerClickGuardMs), "\(cover): after the delay")
            #expect(s.allowsClick(kind: "open", id: "a", now: back + 1), "Open is never held back")
            s.didShow(.hidden, now: back + 10_000)
        }
    }

    @Test func theGuardCountsFromTheEndOfTheGrowAnimation() {
        var s = NotchSession()
        let a = NotchModelTests.note("a")
        let t = Self.now
        s.didShow(.note(a, more: 0), now: t)
        // still growing: nothing may be clicked, and 500 ms after the first frame is not yet "drawn"
        #expect(!s.allowsClick(kind: "allow", id: "a", now: t + NotchSession.answerClickGuardMs))
        #expect(s.nextGuardEvent(now: t + 1) == t + NotchSession.growAnimationMs)
        s.didShow(.note(a, more: 0), now: t + NotchSession.growAnimationMs - 1)       // a frame before the animation ends
        #expect(!s.allowsClick(kind: "allow", id: "a", now: t + NotchSession.growAnimationMs + NotchSession.answerClickGuardMs))
        s.didShow(.note(a, more: 0), now: t + NotchSession.growAnimationMs)           // the frame at its end stamps it
        let drawn = t + NotchSession.growAnimationMs
        #expect(s.drawnSince["a"] == drawn)
        #expect(!s.allowsClick(kind: "allow", id: "a", now: drawn + NotchSession.answerClickGuardMs - 1))
        #expect(s.allowsClick(kind: "allow", id: "a", now: drawn + NotchSession.answerClickGuardMs))
        #expect(s.guardHolds(id: "a", now: drawn + 1) && !s.guardHolds(id: "a", now: drawn + NotchSession.answerClickGuardMs))
        #expect(s.nextGuardEvent(now: drawn + 1) == drawn + NotchSession.answerClickGuardMs)
        #expect(s.nextGuardEvent(now: drawn + NotchSession.answerClickGuardMs) == nil)    // nothing left to wait for
        // an extra frame never restarts the clock
        s.didShow(.note(a, more: 0), now: drawn + 300)
        #expect(s.drawnSince["a"] == drawn)
    }

    // "Sending…" (#12 comment 1): the note stays up and says so until the result arrives; it never stays forever.
    @Test func sendingGivesWayToTheResultOrNoAnswer() {
        var s = NotchSession()
        let a = NotchModelTests.note("a")
        s.record(Self.act("n", "allow", note: "a"))
        func display(_ results: [String: String], at t: Int64) -> NotchDisplay {
            let st = NotchModelTests.state(at: t, notes: [a], results: results)
            return notchDisplay(s.inputs(state: st, now: t, hasNotch: true, hoverIdle: false, glanceKey: false, flagOn: true))
        }
        #expect(display([:], at: Self.now + 100) == .sending(a, more: 0))
        #expect(display([:], at: Self.now + NotchTiming.noAnswerAfterMs) == .sending(a, more: 0))
        #expect(display(["n": "Sent"], at: Self.now + 700) == .confirmation("Sent"))                      // the result replaces it
        #expect(display(["n": "Not sent"], at: Self.now + 700) == .confirmation("Not sent"))
        #expect(display([:], at: Self.now + NotchTiming.noAnswerAfterMs + 1) == .confirmation(NotchTiming.noAnswerText))
        // Open is fire-and-forget: it never makes a note "Sending…"
        var o = NotchSession()
        o.record(Self.act("o", "open", note: "a"))
        let st = NotchModelTests.state(notes: [a])
        #expect(notchDisplay(o.inputs(state: st, now: Self.now, hasNotch: true, hoverIdle: false, glanceKey: false, flagOn: true)) == .note(a, more: 0))
    }

    // Outside review (P2): during "Sending…" the note keeps Open and Later; clicking either dismisses the id, but the sending
    // snapshot still won in `notchDisplay`, so the note stayed up for up to 30 s and Later looked broken. The result still
    // arrives as the confirmation.
    @Test func openOrLaterClosesANoteThatShowsSending() {
        var s = NotchSession()
        let a = NotchModelTests.note("a")
        s.record(Self.act("n", "allow", note: "a"), note: a)
        func display(_ results: [String: String], at t: Int64) -> NotchDisplay {
            let st = NotchModelTests.state(at: t, notes: [a], results: results)
            return notchDisplay(s.inputs(state: st, now: t, hasNotch: true, hoverIdle: false, glanceKey: false, flagOn: true))
        }
        #expect(display([:], at: Self.now + 100) == .sending(a, more: 0))
        s.dismiss("a")   // what NotchPanel.send does for Open and Later
        #expect(display([:], at: Self.now + 200) != .sending(a, more: 0), "the dismissed note leaves at once")
        #expect(display([:], at: Self.now + NotchTiming.noAnswerAfterMs) != .sending(a, more: 0))
        #expect(display(["n": "Sent"], at: Self.now + 700) == .confirmation("Sent"), "the answer is still confirmed")
    }

    // Final review I1: the mod spends the clicked id at once, so the next state re-issues the same request under a NEW id
    // (Open / Later for an approval, full buttons for a finished note). The clicked id is gone from `notes`, so "Sending…"
    // used to give way to that twin until the result came. It stays until the result or the 30 s "No answer".
    @Test func sendingSurvivesTheClickedIdBeingReplacedByATwin() {
        var s = NotchSession()
        let clicked = NotchModelTests.note("a")
        let twin = NotchNote(id: "b", kind: .approval, title: clicked.title, where: clicked.where, detail: "ls",
                             actions: ["open", "later"], choices: [], hint: nil, createdAt: 1)
        let other = NotchModelTests.note("c", .approval, createdAt: 2)
        s.record(Self.act("n", "allow", note: "a"), note: clicked)
        func display(_ results: [String: String], at t: Int64) -> NotchDisplay {
            let st = NotchModelTests.state(at: t, notes: [twin, other], results: results)
            return notchDisplay(s.inputs(state: st, now: t, hasNotch: true, hoverIdle: false, glanceKey: false, flagOn: true))
        }
        var shown = clicked
        shown.actions = []   // its id is gone: no Open / Later that the mod would ignore
        #expect(display([:], at: Self.now + 700) == .sending(shown, more: 1), "the twin does not replace Sending…")
        #expect(display([:], at: Self.now + NotchTiming.noAnswerAfterMs) == .sending(shown, more: 1))
        #expect(display(["n": "Sent"], at: Self.now + 700) == .confirmation("Sent"))
        #expect(display([:], at: Self.now + NotchTiming.noAnswerAfterMs + 1) == .confirmation(NotchTiming.noAnswerText))
        // a click on a note the app is not showing (no snapshot) keeps the old behaviour: no Sending…
        var plain = NotchSession()
        plain.record(Self.act("p", "allow", note: "a"))
        let st = NotchModelTests.state(notes: [twin])
        #expect(notchDisplay(plain.inputs(state: st, now: Self.now + 700, hasNotch: true, hoverIdle: false, glanceKey: false, flagOn: true)) == .note(twin, more: 0))
    }

    // Same for a glance Ready row: Re-enter's row comes back under a new id while the run goes on; it must not show live buttons.
    @Test func aReadyRowStaysSendingWhenItsIdChanges() {
        var s = NotchSession()
        let row = NotchReadyRow(id: "r1", title: "Ship it", where: "app", doneAt: 1)
        s.record(Self.act("n", "reenter", note: "r1"), row: row)
        let t = Self.now + 700
        let moved = NotchReadyRow(id: "r2", title: "Ship it", where: "app", doneAt: 1)
        let elsewhere = NotchReadyRow(id: "r3", title: "Other", where: "app", doneAt: 1)
        let st = NotchModelTests.state(at: t)
        #expect(s.isBusyRow(moved, state: st, now: t))
        #expect(!s.isBusyRow(elsewhere, state: st, now: t))
        #expect(!s.isBusyRow(moved, state: NotchModelTests.state(at: t, results: ["n": "Sent"]), now: t))
        #expect(!s.isBusyRow(moved, state: st, now: Self.now + NotchTiming.noAnswerAfterMs + 1), "never stuck forever")
    }

    // Live 12-01: Open stayed dead while a Copy read ran, though it needs no answer from the mod.
    @Test func openIsAllowedWhileACopyReadIsInFlight() {
        var s = NotchSession()
        let st = NotchModelTests.state(notes: [NotchModelTests.note("a")])
        s.record(Self.act("c", "copy", note: "a"))
        let t = Self.now + 100
        #expect(s.isBusy(noteId: "a", state: st, now: t))
        for k in ["open", "later"] { #expect(s.canSend(kind: k, noteId: "a", state: st, now: t), "\(k) works while busy") }
        for k in ["allow", "deny", "choose", "type", "reenter", "copy"] { #expect(!s.canSend(kind: k, noteId: "a", state: st, now: t), "\(k) waits for the result") }
        #expect(NotchSession.busyAllowedKinds == ["open", "later"])
        // another note is not affected, and the result ends the wait
        #expect(s.canSend(kind: "copy", noteId: "b", state: st, now: t))
        let done = NotchModelTests.state(notes: [NotchModelTests.note("a")], results: ["c": "Copied"])
        #expect(s.canSend(kind: "copy", noteId: "a", state: done, now: t))
    }

    @Test func aGlanceRowThatSlidIntoPlaceIgnoresReenterFor500ms() {
        var s = NotchSession()
        let r1 = NotchReadyRow(id: "r1", title: "t", where: "w", doneAt: 1)
        let r2 = NotchReadyRow(id: "r2", title: "t", where: "w", doneAt: 2)
        let r3 = NotchReadyRow(id: "r3", title: "t", where: "w", doneAt: 3)
        func glance(_ rows: [NotchReadyRow]) -> NotchDisplay {
            var g = NotchModelTests.glance(); g.ready = rows
            return .glance(g)
        }
        Self.draw(&s, glance([r1, r2]), at: Self.now)
        let t = Self.now + 3_000
        #expect(s.allowsClick(kind: "reenter", id: "r2", now: t))                    // r2 has been there for 3 s
        s.didShow(glance([r2]), now: t)                                              // r1 removed: r2 keeps its identity
        #expect(s.allowsClick(kind: "reenter", id: "r2", now: t))
        Self.draw(&s, glance([r2, r3]), at: t + 10)
        let drawn = t + 10 + NotchSession.growAnimationMs
        #expect(!s.allowsClick(kind: "reenter", id: "r3", now: drawn + 20))          // a row that is new is guarded
        #expect(s.allowsClick(kind: "reenter", id: "r3", now: drawn + NotchSession.answerClickGuardMs))
        // rows no longer shown are forgotten and come back as new
        s.didShow(.counts(NotchModelTests.state().counts), now: t + 1_000)
        Self.draw(&s, glance([r2]), at: t + 2_000)
        #expect(!s.allowsClick(kind: "reenter", id: "r2", now: t + 2_100))
    }

    @Test func copyOpenLaterAndSwitchAreNotDelayed() {
        var s = NotchSession()
        let b = NotchModelTests.note("b")
        s.didShow(.note(b, more: 0), now: Self.now)
        for k in ["copy", "open", "later", "switch"] { #expect(s.allowsClick(kind: k, id: "b", now: Self.now + 1), "\(k)") }
        #expect(s.allowsClick(kind: "allow", id: "never-shown", now: Self.now))      // an id the app never drew is not held back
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

    @Test func approvalAndQuestionTextScrollsInFullOtherKindsDoNot() {
        for k in [NotchKind.approval, .question] { #expect(noteLayout(Self.note(k, ["open", "later"])).scrollsBody) }
        for k in [NotchKind.other, .finished, .finishedHandoff] { #expect(!noteLayout(Self.note(k, ["open", "later"])).scrollsBody) }
        #expect(!noteLayout(Self.note(.approval, ["open", "later"], detail: "")).scrollsBody)
        #expect(NotchNoteLayout.bodyMaxHeight == 140)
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
