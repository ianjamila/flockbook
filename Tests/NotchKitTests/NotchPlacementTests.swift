import Foundation
import Testing
@testable import NotchKit

@Suite struct NotchPlacementTests {
    // Live 12-01, MacBook Pro 16" (screen 1728 pt; menu-bar areas 771 | notch | 772): centring on the screen's middle
    // put every shape 1 pt right of the camera notch (x 772 instead of 771).
    @Test func centresOnTheNotchNotTheScreen() throws {
        let n = try #require(NotchPlacement.notch(screenMinX: 0, screenWidth: 1728, leftWidth: 771, rightWidth: 772))
        #expect(n.width == 185)
        #expect(n.centerX == 863.5)
        #expect(NotchPlacement.originX(centerX: n.centerX, width: 185) == 771)          // exactly over the notch
        #expect(NotchPlacement.originX(centerX: n.centerX, width: 185 + 2 * 84) == 687) // counts wings: 84 pt each side
    }

    @Test func noMenuBarAreasMeansNoNotch() {
        #expect(NotchPlacement.notch(screenMinX: 0, screenWidth: 1728, leftWidth: 0, rightWidth: 772) == nil)
    }
}
