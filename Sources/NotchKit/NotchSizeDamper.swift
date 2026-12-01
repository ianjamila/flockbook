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
/// `echoMs` is such an echo: the window takes the larger of the two (both maxima) and stays there, so the content is
/// never cut and the window is not asked again. Sizes only grow while that lasts, so a cycle of any length ends.
/// Cost: after a settled flip the window can be up to the difference taller than the content (transparent, below it)
/// until the next real change.
public struct NotchSizeDamper {
    private let echoMs: Int64
    private var placed: NotchSize?
    private var recent: [(size: NotchSize, at: Int64)] = []

    public init(echoMs: Int64 = 500) { self.echoMs = echoMs }

    /// The size to give the window, or nil to leave it as it is.
    public mutating func report(_ size: NotchSize, now: Int64) -> NotchSize? {
        recent.removeAll { now - $0.at > echoMs }
        guard size != placed else { return nil }
        var target = size
        if let current = placed, recent.contains(where: { $0.size == size }) {
            target = NotchSize(width: max(current.width, size.width), height: max(current.height, size.height))
            if target == current { return nil }
        }
        placed = target
        recent.append((target, now))
        return target
    }

    /// The shown thing changed (another note, the glance, hidden): sizes seen before it say nothing about the new one.
    public mutating func reset() { recent.removeAll() }
}
