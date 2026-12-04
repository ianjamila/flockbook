import Foundation
import Testing
@testable import NotchKit

@Suite struct NotchAnswerDraftTests {
    static let now: Int64 = 1_764_400_000_000

    static func q(_ text: String, multi: Bool = false, _ choices: [String] = ["a", "b", "c"]) -> NotchQuestion {
        NotchQuestion(text: text, multi: multi, choices: choices)
    }

    static func note(_ id: String, _ questions: [NotchQuestion]) -> NotchNote {
        NotchNote(id: id, kind: .question, title: "Claude asks", where: "ws", detail: "", actions: ["answer", "open", "later"],
                  choices: [], hint: nil, createdAt: 1, questions: questions)
    }

    @Test func singleSelectTapAdvancesToTheNextQuestion() {
        var d = NotchAnswerDraft(questions: [Self.q("one"), Self.q("two")])
        d.tap(1)
        #expect(d.page == 1 && d.picks == [[1], []])
        d.tap(2)   // a second tap on another question replaces nothing there: it is a different question
        #expect(d.picks == [[1], [2]])
    }

    @Test func singleSelectTapOnTheLastPageDoesNotSendByItself() {
        var d = NotchAnswerDraft(questions: [Self.q("one")])
        d.tap(0)
        #expect(d.page == 0 && d.canSend)   // it selects only; the Send button is what sends
        d.tap(2)   // choosing again replaces the pick
        #expect(d.picks == [[2]])
    }

    @Test func multiSelectToggles() {
        var d = NotchAnswerDraft(questions: [Self.q("one", multi: true), Self.q("two")])
        d.tap(2); d.tap(0)
        #expect(d.page == 0 && d.picks[0] == [0, 2])
        d.tap(2)
        #expect(d.picks[0] == [0])
        d.tap(0)
        #expect(d.picks[0] == [] && !d.isAnswered(0))
    }

    @Test func anUnansweredQuestionBlocksSend() {
        var d = NotchAnswerDraft(questions: [Self.q("one"), Self.q("two")])
        d.tap(0)
        #expect(d.isAnswered(0) && !d.isAnswered(1) && !d.canSend)   // a partial answer must never go out
        d.next()
        d.tap(1)
        #expect(d.canSend)
    }

    @Test func aTypedAnswerAloneCountsAndBlankTextDoesNot() {
        var d = NotchAnswerDraft(questions: [Self.q("one"), Self.q("two")])
        d.setText("   ")
        #expect(!d.isAnswered(0) && d.texts == ["", ""])
        d.setText("  my own  ")
        #expect(d.isAnswered(0) && d.texts == ["my own", ""] && d.picks == [[], []])
        d.setText("")
        #expect(!d.isAnswered(0))
    }

    @Test func picksAreSortedAndTextsAlignWithQuestions() {
        var d = NotchAnswerDraft(questions: [Self.q("one", multi: true), Self.q("two"), Self.q("three")])
        d.tap(2); d.tap(0)
        d.next(); d.setText("x"); d.next(); d.tap(1)
        #expect(d.picks == [[0, 2], [], [1]] && d.texts == ["", "x", ""] && d.canSend)
        #expect(d.picks.count == 3 && d.texts.count == 3)
    }

    @Test func pageIsClampedAndOutOfRangeTapsAreIgnored() {
        var d = NotchAnswerDraft(questions: [Self.q("one"), Self.q("two")])
        d.back(); #expect(d.page == 0)
        d.next(); d.next(); #expect(d.page == 1)
        d.tap(9); d.tap(-1)
        #expect(d.picks == [[], []])
    }

    // MARK: the drafts the app keeps (keyed by the request, not the note id)

    @Test func theKeyIgnoresTheNoteIdButNotTheQuestions() {
        let qs = [Self.q("one"), Self.q("two")]
        let a = NotchAnswerDrafts.key(Self.note("n1", qs)), b = NotchAnswerDrafts.key(Self.note("n2", qs))
        #expect(a != nil && a == b)   // the mod re-issues a refused request under a new id: the draft must survive it
        let changed = NotchAnswerDrafts.key(Self.note("n3", [Self.q("one"), Self.q("two", ["a", "b", "z"])]))
        #expect(changed != a)   // another question set is another request: no old answer carried over
        #expect(NotchAnswerDrafts.key(NotchModelTests.note("x", .question)) == nil)
    }

    @Test func aDraftSurvivesAReissuedNoteAndIsDroppedOnlyBySent() {
        let qs = [Self.q("one")]
        var s = NotchSession()
        s.answerDrafts.update(Self.note("n1", qs)) { $0.tap(1) }
        s.didShow(.note(Self.note("n1", qs), more: 0), now: Self.now)
        s.record(NotchSessionTests.act("nn", "answer", note: "n1", at: Self.now), note: Self.note("n1", qs))
        // the request comes back under a new id and the result is a refusal: the draft stays
        let again = Self.note("n2", qs)
        s.sync(state: NotchModelTests.state(notes: [again], results: ["nn": "Request changed"]), now: Self.now + 100)
        #expect(s.answerDrafts.draft(for: again)?.picks == [[1]])
        s.record(NotchSessionTests.act("n2n", "answer", note: "n2", at: Self.now + 200), note: again)
        s.sync(state: NotchModelTests.state(notes: [again], results: ["n2n": "Sent"]), now: Self.now + 300)
        #expect(s.answerDrafts.draft(for: again)?.picks == [[]])   // a fresh one
    }

    @Test func aDraftUnseenForTenMinutesIsDropped() {
        let n = Self.note("n1", [Self.q("one")])
        var s = NotchSession()
        s.answerDrafts.update(n) { $0.tap(0) }
        s.didShow(.note(n, more: 0), now: Self.now)
        s.sync(state: NotchModelTests.state(notes: []), now: Self.now + 9 * 60_000)   // not on screen, but under 10 min
        #expect(s.answerDrafts.draft(for: n)?.picks == [[0]])
        s.didShow(.note(n, more: 0), now: Self.now + 9 * 60_000)   // seen again: the clock restarts
        s.sync(state: NotchModelTests.state(notes: []), now: Self.now + 18 * 60_000)
        #expect(s.answerDrafts.draft(for: n)?.picks == [[0]])
        s.sync(state: NotchModelTests.state(notes: []), now: Self.now + 9 * 60_000 + 10 * 60_000 + 1)
        #expect(s.answerDrafts.draft(for: n)?.picks == [[]])
    }

    @Test func answerIsAResultWritingGuardedKind() {
        #expect(NotchSession.resultKinds.contains("answer") && NotchSession.guardedKinds.contains("answer"))
        var s = NotchSession()
        let tracked = s.record(NotchSessionTests.act("a1", "answer", note: "n1"))
        #expect(tracked)
        let st = NotchModelTests.state(notes: [Self.note("n1", [Self.q("one")])])
        #expect(s.isBusy(noteId: "n1", state: st, now: Self.now + 100))   // no second answer while one waits
    }
}

@Suite struct NotchAnswerSessionTests {
    typealias T = NotchAnswerDraftTests

    // Catches: a draft that outlives its own "Sent" (an identical re-ask coming back pre-filled) because the session that
    // sent the answer is the one that must see the result: edit, send and settle all go through the one session.
    @Test func a_sent_answer_clears_the_draft_it_was_built_from() throws {
        let qs = [T.q("one"), T.q("two", multi: true)]
        let n = T.note("n1", qs)
        var s = NotchSession()
        s.editAnswer(n) { $0.tap(1) }
        s.editAnswer(n) { $0.tap(0); $0.tap(2) }
        let a = try #require(s.answerAction(for: n, generation: "g", now: T.now))
        #expect(a.kind == "answer" && a.noteId == "n1" && a.picks == [[1], [0, 2]] && a.texts == ["", ""])
        s.didShow(.note(n, more: 0), now: T.now)
        s.record(a, note: n)
        let again = T.note("n2", qs)   // the identical re-ask under a new id
        s.sync(state: NotchModelTests.state(notes: [again], results: [a.nonce: "Sent"]), now: T.now + 200)
        #expect(s.answerDrafts.draft(for: again)?.picks == [[], []])
    }

    // Catches: a partial answer, or an answer for a note that does not offer "answer", going out.
    @Test func no_answer_action_without_every_question_answered_or_without_the_answer_action() {
        var s = NotchSession()
        let n = T.note("n1", [T.q("one"), T.q("two")])
        s.editAnswer(n) { $0.tap(0) }
        #expect(s.answerAction(for: n, generation: "g", now: T.now) == nil)
        s.editAnswer(n) { $0.tap(1) }
        var noAnswer = n; noAnswer.actions = ["open", "later"]
        #expect(s.answerAction(for: noAnswer, generation: "g", now: T.now) == nil)
        #expect(s.answerAction(for: n, generation: "g", now: T.now) != nil)
    }

    // Catches: an unseen-time stamp left behind for a draft that is gone.
    @Test func expire_forgets_the_sighting_of_a_dropped_draft() {
        let n = T.note("n1", [T.q("one")])
        var d = NotchAnswerDrafts()
        d.shown(n, now: T.now)
        d.update(n) { $0.tap(0) }
        d.expire(now: T.now + NotchAnswerDrafts.keepUnseenMs + 1)
        var fresh = NotchAnswerDrafts()
        #expect(d == fresh)   // nothing of the old draft remains, stamp included
        fresh.update(n) { $0.tap(0) }
        #expect(d != fresh)
    }
}
