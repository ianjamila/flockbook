import Foundation

// The glance hotkey. Default ⌥Space; `notch/hotkey` may hold e.g. `ctrl+opt+space`. Pure parsing; the app registers it
// with RegisterEventHotKey (Carbon modifier masks and ANSI key codes below).

public struct NotchHotkey: Equatable, Sendable {
    public var keyCode: UInt32
    /// Carbon modifier mask (cmdKey 256, shiftKey 512, optionKey 2048, controlKey 4096).
    public var modifiers: UInt32

    public static let `default` = NotchHotkey(keyCode: 49, modifiers: 2048)

    static let modifierMasks: [String: UInt32] = [
        "cmd": 256, "command": 256, "shift": 512, "opt": 2048, "option": 2048, "alt": 2048, "ctrl": 4096, "control": 4096,
    ]

    static let keyCodes: [String: UInt32] = [
        "space": 49, "return": 36, "enter": 36, "tab": 48, "escape": 53, "esc": 53,
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
        "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26,
        "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
    ]

    /// `nil` when the text is empty or not understood (the caller then uses the default and logs it).
    public static func parse(_ text: String?) -> NotchHotkey? {
        let parts = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased().split(whereSeparator: { $0 == "+" || $0 == " " || $0 == "-" }).map(String.init)
        guard !parts.isEmpty else { return nil }
        var mods: UInt32 = 0
        var key: UInt32?
        for p in parts {
            if let m = modifierMasks[p] { mods |= m }
            else if let k = keyCodes[p], key == nil { key = k }
            else { return nil }
        }
        // A bare key would swallow typing everywhere: at least one modifier is required.
        guard let key, mods != 0 else { return nil }
        return NotchHotkey(keyCode: key, modifiers: mods)
    }
}
