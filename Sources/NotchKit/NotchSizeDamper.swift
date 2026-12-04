import Foundation

/// A width and height in points.
public struct NotchSize: Equatable, Sendable {
    public var width: Double
    public var height: Double
    public init(width: Double, height: Double) { self.width = width; self.height = height }
}

/// Decides whether a size the notch content just reported should resize the window.
///
/// The content is laid out inside the window, so a new window size can make it report a different size, which resizes
/// the window again… (live 12-01: a long multi-choice question flipped between two heights on every frame, ~60-127 %
/// CPU, timers starved, clicks and heartbeats dead). A report that goes back to a size the window had within the last
/// `echoMs` is such an echo: the window takes the larger of the two (both maxima) and the sizes of that flip are muted
/// until the shown thing changes (`reset()`) or a size outside them comes, so a slow loop cannot restart once the
/// window has passed. Sizes only grow while muted, so a cycle of any length ends.
/// Cost: after a settled flip, or a real change back within `echoMs` (typed text deleted at once), the window can be
/// taller than the content (transparent, below it) until the next new size or the next shown thing.
/// Since s68 the content is measured at its own height, not the window's (`NotchRootView`), so that loop has no source
/// left; the damper stays as the guard should a view that follows the offered height come back (the cost: 100 % CPU).
public struct NotchSizeDamper {
    private let echoMs: Int64
    private var placed: NotchSize?
    private var recent: [(size: NotchSize, at: Int64)] = []
    private var muted: [NotchSize] = []
    /// Counts the shown things (`reset()`). A view captures it when drawn; a size it reports later under an older value
    /// comes from a view being replaced (still fading out) and is ignored (live 12-01 s68: the old note's late, smaller
    /// size shrank the window under the new note, cutting off its top until a pick laid it out again).
    public private(set) var generation = 0

    public init(echoMs: Int64 = 3_000) { self.echoMs = echoMs }

    /// The size to give the window, or nil to leave it as it is.
    public mutating func report(_ size: NotchSize, now: Int64, generation from: Int) -> NotchSize? {
        if from != generation { return nil }
        recent.removeAll { now - $0.at > echoMs }
        guard size != placed, !muted.contains(size) else { return nil }
        var target = size
        if let current = placed, recent.contains(where: { $0.size == size }) {
            muted.append(size)
            target = NotchSize(width: max(current.width, size.width), height: max(current.height, size.height))
            if target == current { return nil }
        } else {
            muted.removeAll() // a size not seen just before: a real change
        }
        placed = target
        recent.append((target, now))
        return target
    }

    /// The shown thing changed (another note, the glance, hidden): sizes seen before it say nothing about the new one.
    public mutating func reset() {
        generation = generation == Int.max ? 0 : generation + 1
        recent.removeAll()
        muted.removeAll()
    }
}
