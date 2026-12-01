import Foundation

/// Where the notch is, from a screen's two menu-bar areas beside it (`NSScreen.auxiliaryTopLeftArea` / `...RightArea`),
/// and where a shape of a given width goes so that it is centred on the notch. The notch is not always the screen's
/// middle (16-inch: 771 | 185 | 772 pt), so shapes are centred on the notch itself.
public enum NotchPlacement {
    /// The notch's width and centre x, or nil when either menu-bar area is missing (no notch).
    public static func notch(screenMinX: Double, screenWidth: Double, leftWidth: Double, rightWidth: Double) -> (width: Double, centerX: Double)? {
        guard leftWidth > 0, rightWidth > 0 else { return nil }
        let width = screenWidth - leftWidth - rightWidth
        return (width, screenMinX + leftWidth + width / 2)
    }

    /// The left edge of a shape `width` wide centred on `centerX`, on whole points.
    public static func originX(centerX: Double, width: Double) -> Double {
        (centerX - width / 2).rounded()
    }
}
