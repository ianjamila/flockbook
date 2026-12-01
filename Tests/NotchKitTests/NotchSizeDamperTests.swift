import Foundation
import Testing
@testable import NotchKit

extension NotchSizeDamper {
    /// A report from a view drawn for the thing shown now (the tests that are not about old views).
    mutating func report(_ size: NotchSize, now: Int64) -> NotchSize? { report(size, now: now, generation: generation) }
}

@Suite struct NotchSizeDamperTests {
    static let t: Int64 = 1_764_400_000_000
    static let a = NotchSize(width: 440, height: 300)
    static let b = NotchSize(width: 440, height: 340)

    // Live 12-01 (installed be79016): a long multi-choice question note reported 300 pt, the window became 300 pt,
    // the content then laid out at 340 pt, then 300 again… forever: ~60-127 % CPU, heartbeat and clicks dead.
    // An A→B→A flip must settle on the larger size and stop asking.
    @Test func aFlipBetweenTwoSizesSettlesOnTheLargerAndStops() {
        var d = NotchSizeDamper()
        #expect(d.report(Self.a, now: Self.t) == Self.a)
        #expect(d.report(Self.b, now: Self.t + 16) == Self.b)
        #expect(d.report(Self.a, now: Self.t + 32) == nil)   // back to A: stay at B (larger), no more setFrame
        #expect(d.report(Self.b, now: Self.t + 48) == nil)   // already there
        #expect(d.report(Self.a, now: Self.t + 64) == nil)
    }

    // Catches (live 12-01 s68, the owner's screenshot): a new question note replaced another note; the new view reported
    // its size (the window grew), then the OLD view, still fading out, reported its smaller size, and the window shrank
    // back: the new note's top was cut off until a pick or a page turn laid it out again. A size reported by a view
    // drawn for an earlier shown thing (an older generation) must never resize the window.
    @Test func aLateSizeFromTheViewBeingReplacedIsIgnored() {
        var d = NotchSizeDamper()
        let old = d.generation
        #expect(d.report(Self.a, now: Self.t, generation: old) == Self.a)   // the old note
        d.reset()                                                          // the new note is shown
        let new = d.generation
        #expect(new != old)
        #expect(d.report(Self.b, now: Self.t + 16, generation: new) == Self.b)
        #expect(d.report(Self.a, now: Self.t + 32, generation: old) == nil)   // the fading old view: ignored
        #expect(d.report(Self.b, now: Self.t + 48, generation: new) == nil)   // the window is already at B
    }

    @Test func aFlipStartingOnTheLargerSizeAlsoStops() {
        var d = NotchSizeDamper()
        #expect(d.report(Self.b, now: Self.t) == Self.b)
        #expect(d.report(Self.a, now: Self.t + 16) == Self.a)
        #expect(d.report(Self.b, now: Self.t + 32) == Self.b) // grow back to the larger one, then hold it
        #expect(d.report(Self.a, now: Self.t + 48) == nil)
        #expect(d.report(Self.b, now: Self.t + 64) == nil)
    }

    // Width from one size, height from the other: the window takes both maxima, then holds.
    @Test func aFlipInBothDirectionsSettlesOnTheUnion() {
        let wide = NotchSize(width: 460, height: 300), tall = NotchSize(width: 440, height: 340)
        var d = NotchSizeDamper()
        #expect(d.report(wide, now: Self.t) == wide)
        #expect(d.report(tall, now: Self.t + 16) == tall)
        #expect(d.report(wide, now: Self.t + 32) == NotchSize(width: 460, height: 340))
        #expect(d.report(tall, now: Self.t + 48) == nil)
        #expect(d.report(wide, now: Self.t + 64) == nil)
    }

    // A three-way cycle ends too.
    @Test func aCycleOfThreeSizesStops() {
        let c = NotchSize(width: 440, height: 320)
        var d = NotchSizeDamper()
        _ = d.report(Self.a, now: Self.t)
        _ = d.report(Self.b, now: Self.t + 10)
        _ = d.report(c, now: Self.t + 20)
        var asked = 0
        for i in 0..<30 { if d.report([Self.a, Self.b, c][i % 3], now: Self.t + 30 + Int64(i) * 10) != nil { asked += 1 } }
        #expect(asked <= 1)
    }

    // The real feedback, closed: the content's height is a function of the window's (f(300) = 340, f(340) = 300).
    // The loop starves the main thread, so one turn can be slow: at 600 ms a turn it must still stop, and it must stay
    // stopped after the echo window has passed (the first damper started flipping again 500 ms later).
    @Test func theClosedLoopStopsEvenWhenEachTurnIsSlow() {
        for stepMs: Int64 in [16, 600] {
            var d = NotchSizeDamper()
            var window = Self.a
            var asked = 0
            for i in 0..<100 {
                let content = window == Self.a ? Self.b : Self.a
                if let next = d.report(content, now: Self.t + Int64(i) * stepMs) { window = next; asked += 1 }
            }
            #expect(asked <= 3, "step \(stepMs) ms: asked \(asked) times")
            #expect(window == Self.b)
        }
    }

    // Real changes still resize: a size not seen just before, a return to a size after the echo window,
    // and any size once the shown thing changed (reset).
    @Test func realChangesStillResize() {
        var d = NotchSizeDamper()
        _ = d.report(Self.a, now: Self.t)
        _ = d.report(Self.b, now: Self.t + 16)
        #expect(d.report(Self.a, now: Self.t + 5_000) == Self.a)   // typed text deleted seconds later: shrink back

        var e = NotchSizeDamper()
        _ = e.report(Self.a, now: Self.t)
        _ = e.report(Self.b, now: Self.t + 16)
        e.reset()                                                  // the note went, the glance came
        #expect(e.report(Self.a, now: Self.t + 32) == Self.a)

        var f = NotchSizeDamper()
        _ = f.report(Self.a, now: Self.t)
        #expect(f.report(Self.a, now: Self.t + 16) == nil)         // same size: nothing to do
    }
}
