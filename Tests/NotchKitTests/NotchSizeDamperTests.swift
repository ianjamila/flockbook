import Foundation
import Testing
@testable import NotchKit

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

    // Real changes still resize: a size not seen just before, a return to a size after the echo window,
    // and any size once the shown thing changed (reset).
    @Test func realChangesStillResize() {
        var d = NotchSizeDamper()
        _ = d.report(Self.a, now: Self.t)
        _ = d.report(Self.b, now: Self.t + 16)
        #expect(d.report(Self.a, now: Self.t + 2_000) == Self.a)   // typed text deleted seconds later: shrink back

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
