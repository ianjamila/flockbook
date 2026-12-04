import Foundation

// Which buttons a note shows. The app draws buttons from `actions`, never from `kind` alone (contract): a clipped
// approval is kind `approval` but offers only open / later, so it must never show Allow.

public struct NotchButton: Equatable, Sendable {
    public var kind: String
    /// Index into the note's `choices` for `choose`.
    public var choice: Int?
    public var label: String
    public var primary: Bool
    public var shortcut: String?
    /// A choice's description, shown under its label (nil: none).
    public var detail: String? = nil
}

public struct NotchNoteLayout: Equatable, Sendable {
    public var buttons: [NotchButton]
    /// "Type an answer…" field (the `type` action).
    public var hasTypeField: Bool
    /// The main text under the title.
    public var body: String
    /// A second, smaller line (the note's `hint`) when the body is not already the hint.
    public var hintLine: String?
    public var offersReenter: Bool
    /// An approval's command or a question's text shows in full inside a scroll box (never cut to a few lines: the
    /// owner must see what Allow would approve). Other kinds keep their line limits.
    public var scrollsBody: Bool

    /// The scroll box's height cap, as the in-app card's (cards.js max_h(140)).
    public static let bodyMaxHeight: Double = 140
}

public func noteLayout(_ n: NotchNote) -> NotchNoteLayout {
    let has = Set(n.actions)
    var buttons: [NotchButton] = []
    if has.contains("allow") { buttons.append(NotchButton(kind: "allow", choice: nil, label: "Allow once", primary: true, shortcut: nil)) }
    if has.contains("deny") { buttons.append(NotchButton(kind: "deny", choice: nil, label: "Deny", primary: false, shortcut: nil)) }
    if has.contains("choose") {
        for (i, c) in n.choices.enumerated() {
            let label = c.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Option \(i + 1)" : c
            let detail = (n.choiceDetails.flatMap { i < $0.count ? $0[i] : nil })?.trimmingCharacters(in: .whitespacesAndNewlines)
            buttons.append(NotchButton(kind: "choose", choice: i, label: label, primary: false, shortcut: nil,
                                       detail: detail?.isEmpty == false ? detail : nil))
        }
    }
    if has.contains("reenter") { buttons.append(NotchButton(kind: "reenter", choice: nil, label: "Clear & re-enter", primary: true, shortcut: "⌘⏎")) }
    if has.contains("copy") { buttons.append(NotchButton(kind: "copy", choice: nil, label: "Copy prompt", primary: false, shortcut: nil)) }
    if has.contains("open") { buttons.append(NotchButton(kind: "open", choice: nil, label: n.kind.isFinished ? "Open tab" : "Open", primary: false, shortcut: nil)) }
    if has.contains("later") { buttons.append(NotchButton(kind: "later", choice: nil, label: "Later", primary: false, shortcut: nil)) }

    let hint = n.hint.flatMap { $0.isEmpty ? nil : $0 }
    // An `other` note shows its hint, or else the ask line; the others show their detail and the hint under it.
    let body = (n.kind == .other ? hint ?? n.detail : n.detail)
    let hintLine = n.kind == .other ? nil : hint
    return NotchNoteLayout(buttons: buttons, hasTypeField: has.contains("type"), body: body, hintLine: hintLine,
                           offersReenter: has.contains("reenter"),
                           scrollsBody: (n.kind == .approval || n.kind == .question) && !body.isEmpty)
}
