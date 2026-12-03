import AppKit
import NotchKit
import SwiftUI

// The notch's pictures. Thin glue: every decision (what shows, which buttons, what a click sends) is in NotchKit.

struct NotchGeometry: Equatable {
    var hasNotch: Bool
    var notchWidth: CGFloat
    var notchHeight: CGFloat
    /// Horizontal centre and the top edge of the panel, in screen coordinates.
    var centerX: CGFloat
    var topY: CGFloat
}

@MainActor
final class NotchViewModel: ObservableObject {
    @Published var display: NotchDisplay = .hidden
    @Published var geometry = NotchGeometry(hasNotch: true, notchWidth: 200, notchHeight: 32, centerX: 0, topY: 0)
    @Published var problem: String?
    /// "Type an answer…" drafts, keyed by note id; they go with the note.
    @Published var drafts: [String: String] = [:]
    /// The several-question answers in progress (#9), by request; the session keeps the same values and drops them.
    @Published var answerDrafts = NotchAnswerDrafts()
    /// Note ids whose last action has no result yet: their buttons wait (no double send).
    @Published var busy: Set<String> = []
    /// Note and Ready-row ids the 500 ms click guard holds right now: their key buttons are drawn dimmed.
    @Published var guarded: Set<String> = []
    /// A glance switch just clicked, until the state confirms it.
    @Published var pendingSwitch: [String: Bool] = [:]

    /// The size damper's generation when the shown thing was last set: a view reports its sizes under the value it was drawn with.
    @Published var sizeGeneration = 0
    var onSize: (CGSize, Int) -> Void = { _, _ in }
    /// kind, note id, choice, text
    var onSend: (String, String, Int?, String?) -> Void = { _, _, _, _ in }
    /// note id: send the several-question answer in progress
    var onAnswer: (String) -> Void = { _ in }
    /// A pick, a typed answer or a page turn: the controller changes the draft in the session and mirrors it back.
    var onEditAnswer: (NotchNote, (inout NotchAnswerDraft) -> Void) -> Void = { _, _ in }
    var onSwitch: (String, Bool) -> Void = { _, _ in }
    /// note id, pointer is on its buttons
    var onHoverButtons: (String, Bool) -> Void = { _, _ in }
    /// note id, its text field has focus
    var onFieldFocus: (String, Bool) -> Void = { _, _ in }
    var onNoteTap: () -> Void = {}
}

private enum Palette {
    static let working = Color(red: 0.30, green: 0.55, blue: 1.0)
    static let needs = Color(red: 1.0, green: 0.70, blue: 0.25)
    static let ready = Color(red: 0.20, green: 0.78, blue: 0.35)
}

private enum Width {
    static let note: CGFloat = 440
    static let glance: CGFloat = 400
    static let confirm: CGFloat = 320
    static let wing: CGFloat = 84
    static let pillCounts: CGFloat = 200
}

struct NotchRootView: View {
    @ObservedObject var model: NotchViewModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .top) {
            // Measured at its own height, never the window's: the window follows the content, so a content height that
            // depended on the window made a loop (live 12-01 s68: a new note opened at the last note's smaller window
            // had its top cut off; a taller one stretched the card with gaps above and below the body).
            content
                .fixedSize(horizontal: false, vertical: true)
                .transition(reduceMotion ? .opacity : .scale(scale: 0.88, anchor: .top).combined(with: .opacity))
                .onGeometryChange(for: CGSize.self, of: { $0.size }, action: { [generation = model.sizeGeneration] in model.onSize($0, generation) })
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .animation(reduceMotion ? .easeInOut(duration: 0.15) : .spring(response: 0.38, dampingFraction: 0.78), value: model.display)
        .environment(\.colorScheme, .dark)
    }

    private var isSending: Bool {
        if case .sending = model.display { return true }
        return false
    }

    @ViewBuilder private var content: some View {
        let g = model.geometry
        switch model.display {
        case .hidden:
            // The hover zone over the notch itself: invisible, but it hears the pointer.
            Color.clear.frame(width: g.hasNotch ? g.notchWidth : 1, height: g.hasNotch ? g.notchHeight : 1)
                .contentShape(Rectangle())
        case .counts(let c):
            CountsView(counts: c, g: g, problem: model.problem)
        case .note(let n, let more), .sending(let n, let more):
            // One branch for both: the same view with the answer buttons swapped for "Sending…". Two `case` branches
            // of this switch are two views, so the note would be rebuilt and play the grow animation again.
            Shell(g: g, width: Width.note) { NoteView(model: model, note: n, more: more, sending: isSending) }
        case .confirmation(let text):
            Shell(g: g, width: Width.confirm) { ConfirmationView(text: text) }
        case .glance(let gl):
            Shell(g: g, width: Width.glance) { GlanceView(model: model, glance: gl) }
        }
    }
}

/// The black shape that grows out of the notch (or the floating pill) and holds a note, a confirmation or the glance.
private struct Shell<Content: View>: View {
    let g: NotchGeometry
    let width: CGFloat
    @ViewBuilder let content: Content

    var body: some View {
        content
            .padding(.top, g.hasNotch ? g.notchHeight + 6 : 14)
            .padding(.bottom, 14)
            .padding(.horizontal, 18)
            .frame(width: g.hasNotch ? max(width, g.notchWidth + 60) : width)
            .background(shape.fill(Color.black))
            .clipShape(shape)
    }

    private var shape: UnevenRoundedRectangle {
        g.hasNotch
            ? UnevenRoundedRectangle(cornerRadii: .init(topLeading: 0, bottomLeading: 24, bottomTrailing: 24, topTrailing: 0), style: .continuous)
            : UnevenRoundedRectangle(cornerRadii: .init(topLeading: 22, bottomLeading: 22, bottomTrailing: 22, topTrailing: 22), style: .continuous)
    }
}

private struct CountsView: View {
    let counts: NotchCounts
    let g: NotchGeometry
    let problem: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                if g.hasNotch {
                    chip(counts.working, Palette.working, "working").frame(width: Width.wing, alignment: .trailing)
                    Spacer().frame(width: g.notchWidth)
                    HStack(spacing: 10) {
                        chip(counts.needs, Palette.needs, "needs you")
                        chip(counts.ready, Palette.ready, "ready")
                    }.frame(width: Width.wing, alignment: .leading)
                } else {
                    HStack(spacing: 12) {
                        chip(counts.working, Palette.working, "working")
                        chip(counts.needs, Palette.needs, "needs you")
                        chip(counts.ready, Palette.ready, "ready")
                    }
                }
            }
            .frame(height: g.hasNotch ? g.notchHeight : 30)
            if let problem {
                Text(problem).font(.system(size: 11)).foregroundStyle(Palette.needs)
                    .multilineTextAlignment(.center).padding(.horizontal, 14).padding(.bottom, 8)
            }
        }
        .frame(width: g.hasNotch ? g.notchWidth + 2 * Width.wing : Width.pillCounts)
        .background(shape.fill(Color.black))
        .clipShape(shape)
    }

    private var shape: UnevenRoundedRectangle {
        g.hasNotch
            ? UnevenRoundedRectangle(cornerRadii: .init(topLeading: 0, bottomLeading: 16, bottomTrailing: 16, topTrailing: 0), style: .continuous)
            : UnevenRoundedRectangle(cornerRadii: .init(topLeading: 15, bottomLeading: 15, bottomTrailing: 15, topTrailing: 15), style: .continuous)
    }

    private func chip(_ n: Int, _ color: Color, _ word: String) -> some View {
        HStack(spacing: 4) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text("\(n)").font(.system(size: 12, weight: .semibold, design: .rounded)).foregroundStyle(.white)
        }
        .opacity(n == 0 ? 0.35 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(n) \(word)")
    }
}

private struct ConfirmationView: View {
    let text: String

    var body: some View {
        let noAnswer = text == NotchTiming.noAnswerText
        HStack(spacing: 8) {
            Image(systemName: noAnswer ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                .foregroundStyle(noAnswer ? Palette.needs : Palette.ready)
            Text(text).font(.system(size: 13, weight: .medium)).foregroundStyle(.white)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

private struct NoteView: View {
    @ObservedObject var model: NotchViewModel
    let note: NotchNote
    let more: Int
    /// The answer was sent and has no result yet: "Sending…" takes the place of the answer buttons; Open and Later stay.
    let sending: Bool
    @FocusState private var fieldFocused: Bool

    var body: some View {
        let layout = noteLayout(note)
        let held = model.guarded.contains(note.id)
        let buttons = sending ? layout.buttons.filter { NotchSession.busyAllowedKinds.contains($0.kind) } : layout.buttons
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Circle().fill(note.kind.needsYou ? Palette.needs : Palette.ready).frame(width: 7, height: 7)
                    Text(note.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(.white).lineLimit(1)
                }
                Text(note.where).font(.system(size: 11)).foregroundStyle(.white.opacity(0.55)).lineLimit(1)
            }
            if !layout.body.isEmpty && pagerQuestions == nil {
                let text = Text(layout.body)
                    .font(note.kind == .approval ? .system(size: 12, design: .monospaced) : .system(size: 12))
                    .foregroundStyle(.white.opacity(0.88))
                    .textSelection(.disabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if layout.scrollsBody {
                    // An approval or question shows in full: short text keeps its own height, long text scrolls in a
                    // box capped like the in-app card (never a command cut to a few lines under an Allow button).
                    CappedBody {
                        ViewThatFits(in: .vertical) {
                            text.fixedSize(horizontal: false, vertical: true)
                            ScrollView(.vertical, showsIndicators: true) {
                                text.fixedSize(horizontal: false, vertical: true)
                            }
                            .frame(height: NotchNoteLayout.bodyMaxHeight)
                        }
                    }
                } else {
                    text.lineLimit(5)
                }
            }
            if let hint = layout.hintLine {
                Text(hint).font(.system(size: 11)).foregroundStyle(Palette.needs).lineLimit(2)
            }
            if let qs = pagerQuestions {
                AnswerPager(model: model, note: note, questions: qs, sending: sending, held: held,
                            outer: buttons.filter { NotchSession.busyAllowedKinds.contains($0.kind) })
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    FlowLayout(spacing: 8) {
                        if sending { SendingLabel() }
                        ForEach(Array(buttons.enumerated()), id: \.offset) { _, b in
                            Button {
                                model.onSend(b.kind, note.id, b.choice, nil)
                            } label: {
                                HStack(spacing: 5) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        // A long label wraps inside the note instead of running past its edge (the Shell clips what overflows).
                                        Text(b.label)
                                            .fixedSize(horizontal: false, vertical: true)
                                            .multilineTextAlignment(.leading)
                                        // An option's description, under its label (wraps like the label).
                                        if let d = b.detail {
                                            Text(d).font(.system(size: 10.5, weight: .regular)).foregroundStyle(.white.opacity(0.6))
                                                .fixedSize(horizontal: false, vertical: true)
                                                .multilineTextAlignment(.leading)
                                        }
                                    }
                                    if let sc = b.shortcut { Text(sc).font(.system(size: 10)).opacity(0.6) }
                                }
                            }
                            .buttonStyle(NotchButtonStyle(primary: b.primary, tall: b.detail != nil))
                            .opacity(held && NotchSession.guardedKinds.contains(b.kind) ? 0.5 : 1)   // the 500 ms guard (#12), full strength once it lifts
                        }
                    }
                    .animation(.easeOut(duration: 0.15), value: held)
                    if layout.hasTypeField && !sending { typeField(held: held) }
                }
                .onHover { model.onHoverButtons(note.id, $0) }
            }
            if more > 0 {
                Text("\(more) more").font(.system(size: 11)).foregroundStyle(.white.opacity(0.5))
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            if let p = model.problem {
                Text(p).font(.system(size: 11)).foregroundStyle(Palette.needs)
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { model.onNoteTap() }
        .onChange(of: fieldFocused) { _, focused in model.onFieldFocus(note.id, focused) }
    }

    /// The questions of a several-question note: drawn as a pager instead of the single-question rows.
    private var pagerQuestions: [NotchQuestion]? {
        guard note.actions.contains("answer"), let qs = note.questions, !qs.isEmpty else { return nil }
        return qs
    }

    private func typeField(held: Bool) -> some View {
        let draft = Binding(get: { model.drafts[note.id] ?? "" }, set: { model.drafts[note.id] = $0 })
        return TextField("Type an answer…", text: draft)
            .textFieldStyle(.plain)
            .font(.system(size: 12))
            .foregroundStyle(.white)
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(Capsule().fill(Color.white.opacity(0.12)))
            .focused($fieldFocused)
            .opacity(held ? 0.5 : 1)
            .onSubmit {
                if let answer = normalizedAnswer(draft.wrappedValue) { model.onSend("type", note.id, nil, answer) }
            }
    }
}

private struct GlanceView: View {
    @ObservedObject var model: NotchViewModel
    let glance: NotchGlance

    private static let rowLimit = 5

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            section("Needs you", Palette.needs, glance.needs.count) {
                ForEach(Array(glance.needs.prefix(Self.rowLimit)), id: \.id) { r in row(r.title, r.where, progress: r.progress) { model.onSend("open", r.id, nil, nil) } }
                overflow(glance.needs.count)
            }
            section("Working", Palette.working, glance.working.count) {
                ForEach(Array(glance.working.prefix(Self.rowLimit)), id: \.id) { r in row(r.title, r.where, progress: r.progress) { model.onSend("open", r.id, nil, nil) } }
                overflow(glance.working.count)
            }
            section("Ready to continue", Palette.ready, glance.ready.count) {
                ForEach(Array(glance.ready.prefix(Self.rowLimit)), id: \.id) { r in readyRow(r) }
                overflow(glance.ready.count)
            }
            if glance.idleNoHandoff > 0 {
                Text("+ \(glance.idleNoHandoff) idle tab\(glance.idleNoHandoff == 1 ? "" : "s") with no hand-off")
                    .font(.system(size: 11)).foregroundStyle(.white.opacity(0.5))
            }
            Divider().overlay(Color.white.opacity(0.15))
            toggle("Alert when a tab needs me", "needed", glance.alerts.needed)
            toggle("Alert when a tab finishes", "finished", glance.alerts.finished)
            if let p = model.problem { Text(p).font(.system(size: 11)).foregroundStyle(Palette.needs) }
        }
    }

    @ViewBuilder
    private func section<C: View>(_ title: String, _ color: Color, _ n: Int, @ViewBuilder rows: () -> C) -> some View {
        if n > 0 {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Circle().fill(color).frame(width: 7, height: 7)
                    Text(n > 1 || title == "Ready to continue" ? "\(title) · \(n)" : title)
                        .font(.system(size: 11, weight: .semibold)).foregroundStyle(.white.opacity(0.7))
                }
                rows()
            }
        }
    }

    @ViewBuilder private func overflow(_ n: Int) -> some View {
        if n > Self.rowLimit {
            Text("and \(n - Self.rowLimit) more").font(.system(size: 11)).foregroundStyle(.white.opacity(0.45))
        }
    }

    @ViewBuilder
    private func row(_ title: String, _ place: String, progress: NotchProgress? = nil, open: @escaping () -> Void) -> some View {
        if let p = progress {
            // A bar row: today's line with the progress label (tone colour) in the place of the workspace, then the bar and its info line.
            Button(action: open) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack {
                        Text(title).font(.system(size: 12)).foregroundStyle(.white).lineLimit(1)
                        Spacer(minLength: 8)
                        RightLabel(progress: p)
                    }
                    ProgressTrack(progress: p)
                    Text(p.info).font(.system(size: 10.5)).foregroundStyle(.white.opacity(0.5)).lineLimit(1)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            Button(action: open) {
                HStack {
                    Text(title).font(.system(size: 12)).foregroundStyle(.white).lineLimit(1)
                    Spacer(minLength: 8)
                    Text(place).font(.system(size: 11)).foregroundStyle(.white.opacity(0.5)).lineLimit(1)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    /// A Ready row: today's row, and with a bar under it the full green track and the info line, "done" at its right.
    @ViewBuilder
    private func readyRow(_ r: NotchReadyRow) -> some View {
        if let p = r.progress {
            VStack(alignment: .leading, spacing: 3) {
                readyLine(r)
                ProgressTrack(progress: p)
                HStack {
                    Text(p.info).font(.system(size: 10.5)).foregroundStyle(.white.opacity(0.5)).lineLimit(1)
                    Spacer(minLength: 8)
                    Text(p.right).font(.system(size: 11, weight: .semibold)).foregroundStyle(p.toneColor).lineLimit(1)
                }
            }
        } else {
            readyLine(r)
        }
    }

    private func readyLine(_ r: NotchReadyRow) -> some View {
        let busy = model.busy.contains(r.id)
        return HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(r.title).font(.system(size: 12)).foregroundStyle(.white).lineLimit(1)
                Text(r.where).font(.system(size: 11)).foregroundStyle(.white.opacity(0.5)).lineLimit(1)
            }
            Spacer(minLength: 8)
            if busy {
                SendingLabel(small: true)
            } else {
                let acts = r.actions   // nil: a mod from before the field, so today's two buttons
                if acts?.contains("reenter") ?? true {
                    Button("Re-enter") { model.onSend("reenter", r.id, nil, nil) }.buttonStyle(NotchButtonStyle(primary: true, small: true))
                        .opacity(model.guarded.contains(r.id) ? 0.5 : 1)
                }
                if acts?.contains("copy") ?? true {
                    Button("Copy") { model.onSend("copy", r.id, nil, nil) }.buttonStyle(NotchButtonStyle(primary: false, small: true))
                }
                if acts == ["open"] {
                    Button("Open") { model.onSend("open", r.id, nil, nil) }.buttonStyle(NotchButtonStyle(primary: false, small: true))
                }
            }
        }
    }

    private func toggle(_ label: String, _ alert: String, _ stateValue: Bool) -> some View {
        let value = model.pendingSwitch[alert] ?? stateValue
        return Toggle(isOn: Binding(get: { value }, set: { model.onSwitch(alert, $0) })) {
            Text(label).font(.system(size: 12)).foregroundStyle(.white.opacity(0.85))
        }
        .toggleStyle(.switch).controlSize(.mini)
    }
}

extension NotchProgress {
    /// The tone's colour: working blue, needs-you amber, done green (an unknown tone reads as working).
    fileprivate var toneColor: Color {
        switch tone {
        case "blocked": return Palette.needs
        case "done": return Palette.ready
        default: return Palette.working
        }
    }
}

/// The 3 pt bar under a glance row (owner 12-02, the look of task-progress-widget). A fill grows to its share, taking one tick
/// (15 s) to get there; `fill == nil` is a quarter-width block gliding there and back (2.4 s, ease in-out); a working fill
/// carries a lighter 18 pt highlight sweeping over it every 1.6 s. Reduce Motion: no gliding, no sweep, a still block.
private struct ProgressTrack: View {
    let progress: NotchProgress
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.14))
                if let fill = progress.fill {
                    let fw = w * CGFloat(min(max(fill, 0), 1))
                    Capsule().fill(progress.toneColor)
                        .frame(width: fw)
                        .animation(.linear(duration: 15), value: fill)   // the width only: the sweep keeps its own repeat
                        .overlay(alignment: .leading) {
                            if progress.tone == "working" && !reduceMotion { Sweep(width: fw) }
                        }
                        .clipShape(Capsule())
                } else {
                    Glider(track: w, color: progress.toneColor, still: reduceMotion)
                }
            }
            .clipShape(Capsule())
        }
        .frame(height: 3)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(progress.right)
    }
}

/// A bar row's right label. With columns (a working bar), fixed widths so every row's percentage, dot and time line up
/// (owner 12-03, as the tab list's 36 / 14 / 78 px at 12 pt, scaled to 11 pt); otherwise the one text.
private struct RightLabel: View {
    let progress: NotchProgress

    var body: some View {
        let font = Font.system(size: 11, weight: .semibold)
        if let c = progress.cols {
            HStack(spacing: 0) {
                Text(c.pct ?? "").frame(width: 33, alignment: .trailing)
                Text(c.pct != nil && c.time != nil ? "·" : "").frame(width: 13, alignment: .center)
                Text(c.time ?? "").frame(width: 72, alignment: .leading)
            }
            .font(font).foregroundStyle(progress.toneColor).lineLimit(1)
            .accessibilityElement(children: .ignore).accessibilityLabel(progress.right)
        } else {
            Text(progress.right).font(font).foregroundStyle(progress.toneColor).lineLimit(1)
        }
    }
}

/// The quarter-width block of a bar with no percentage: left to right and back, ease in-out, 2.4 s a pass.
private struct Glider: View {
    let track: CGFloat
    let color: Color
    let still: Bool
    @State private var far = false

    var body: some View {
        let seg = track / 4
        let x: CGFloat = still ? (track - seg) / 2 : (far ? track - seg : 0)
        Capsule().fill(color)
            .frame(width: seg)
            .offset(x: x)
            .animation(still ? nil : .easeInOut(duration: 2.4).repeatForever(autoreverses: true), value: far)
            .onAppear { if !still { far = true } }
    }
}

/// An 18 pt lighter pill crossing the fill from its start to its end, one way, every 1.6 s.
private struct Sweep: View {
    let width: CGFloat
    @State private var moving = false

    var body: some View {
        Capsule().fill(Color.white.opacity(0.35))
            .frame(width: 18)
            .offset(x: moving ? max(width, 18) : -18)
            .animation(.linear(duration: 1.6).repeatForever(autoreverses: false), value: moving)
            .onAppear { moving = true }
    }
}

/// "Sending…" in the place of the answer buttons, sized like one so the row does not jump when the result arrives.
private struct SendingLabel: View {
    var small = false

    var body: some View {
        Text("Sending…")
            .font(.system(size: small ? 11 : 12, weight: .medium))
            .foregroundStyle(.white.opacity(0.7))
            .padding(.horizontal, small ? 9 : 12).padding(.vertical, small ? 3 : 5)
            .accessibilityLabel("Sending")
    }
}

private struct NotchButtonStyle: ButtonStyle {
    var primary: Bool
    var small = false
    /// A choice with a description under its label: a rounded block instead of a capsule.
    var tall = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: small ? 11 : 12, weight: primary ? .semibold : .medium))
            .foregroundStyle(primary ? Color.black : Color.white)
            .padding(.horizontal, small ? 9 : 12).padding(.vertical, small ? 3 : 5)
            .background(tall ? AnyShape(RoundedRectangle(cornerRadius: 14, style: .continuous)).fill(primary ? Color.white : Color.white.opacity(0.16))
                             : AnyShape(Capsule()).fill(primary ? Color.white : Color.white.opacity(0.16)))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// Offers its content exactly the body cap in height, whatever the note around it is offered, so "short text keeps its
/// height, long text scrolls" is decided by the text alone. (A `.frame(maxHeight:)` passes the offered height on: the
/// choice and the box's height then followed the window, and the window follows the content.)
private struct CappedBody: Layout {
    var height = CGFloat(NotchNoteLayout.bodyMaxHeight)

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: height)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: height))
    }
}

/// Buttons that wrap onto further rows.
private struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(width: proposal.width ?? .infinity, subviews: subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let arranged = arrange(width: bounds.width, subviews: subviews)
        for (i, origin) in arranged.origins.enumerated() {
            subviews[i].place(at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y), proposal: ProposedViewSize(arranged.sizes[i]))
        }
    }

    /// A subview wider than the row is asked again at the row's width, so its text wraps rather than overflows.
    private func arrange(width: CGFloat, subviews: Subviews) -> (size: CGSize, origins: [CGPoint], sizes: [CGSize]) {
        var origins: [CGPoint] = []
        var sizes: [CGSize] = []
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, maxX: CGFloat = 0
        for s in subviews {
            var size = s.sizeThatFits(.unspecified)
            if width.isFinite && size.width > width { size = s.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            sizes.append(size)
            if x > 0 && x + size.width > width { x = 0; y += rowHeight + spacing; rowHeight = 0 }
            origins.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            maxX = max(maxX, x - spacing)
        }
        return (CGSize(width: maxX, height: y + rowHeight), origins, sizes)
    }
}

/// A several-question note (#9): one question at a time with its choices as today's rows (a check on the picked ones; a
/// multi-select question toggles), the own-answer field, and Back / Next / Send. Send is on the last question and waits until
/// every question has an answer. The state lives in `NotchAnswerDrafts` (NotchKit), so it survives a re-issued note.
private struct AnswerPager: View {
    @ObservedObject var model: NotchViewModel
    let note: NotchNote
    let questions: [NotchQuestion]
    let sending: Bool
    let held: Bool
    /// Open and Later, as the note offers them.
    let outer: [NotchButton]
    @FocusState private var fieldFocused: Bool

    private var draft: NotchAnswerDraft { model.answerDrafts.draft(for: note) ?? NotchAnswerDraft(questions: questions) }

    var body: some View {
        let d = draft
        let page = min(d.page, questions.count - 1)
        let q = questions[page]
        VStack(alignment: .leading, spacing: 8) {
            if questions.count > 1 { header(d, page) }
            VStack(alignment: .leading, spacing: 8) {
                questionText(q.text)
                choices(q, d, page)
            }
            .id(page)
            .transition(.opacity)
            .animation(.easeOut(duration: 0.15), value: page)
            // outside the page group: turning a page keeps this field, so its focus (and the note's pin) stay as they were
            if !sending { ownAnswer(q, d, page) }
            VStack(alignment: .leading, spacing: 6) {
                if let missing = missingHint(d, page) {
                    Text(missing).font(.system(size: 11)).foregroundStyle(Palette.needs)
                }
                FlowLayout(spacing: 8) { actions(d, page) }
                    .animation(.easeOut(duration: 0.15), value: held)
            }
        }
        .onHover { model.onHoverButtons(note.id, $0) }
        .onChange(of: fieldFocused) { _, focused in model.onFieldFocus(note.id, focused) }
    }

    private func header(_ d: NotchAnswerDraft, _ page: Int) -> some View {
        HStack(spacing: 8) {
            Text("Question \(page + 1) of \(questions.count)")
                .font(.system(size: 11, weight: .semibold)).foregroundStyle(.white.opacity(0.6))
            Spacer(minLength: 8)
            HStack(spacing: 5) {
                ForEach(0..<questions.count, id: \.self) { i in
                    Circle().frame(width: 6, height: 6)
                        .foregroundStyle(i == page ? Color.white : d.isAnswered(i) ? Palette.ready : Color.white.opacity(0.25))
                }
            }
            .accessibilityHidden(true)
        }
        .accessibilityElement(children: .combine)
    }

    /// Short text keeps its height; a long one scrolls in a box capped like the single-question note.
    private func questionText(_ s: String) -> some View {
        let t = Text(s).font(.system(size: 12)).foregroundStyle(.white.opacity(0.88)).textSelection(.disabled)
            .frame(maxWidth: .infinity, alignment: .leading)
        return CappedBody {
            ViewThatFits(in: .vertical) {
                t.fixedSize(horizontal: false, vertical: true)
                ScrollView(.vertical, showsIndicators: true) { t.fixedSize(horizontal: false, vertical: true) }
                    .frame(height: NotchNoteLayout.bodyMaxHeight)
            }
        }
    }

    private func choices(_ q: NotchQuestion, _ d: NotchAnswerDraft, _ page: Int) -> some View {
        let picked = d.selected(page)
        return FlowLayout(spacing: 8) {
            ForEach(Array(q.choices.enumerated()), id: \.offset) { i, label in
                let on = picked.contains(i)
                let detail = (q.choiceDetails.flatMap { i < $0.count ? $0[i] : nil })?.trimmingCharacters(in: .whitespacesAndNewlines)
                let hasDetail = detail?.isEmpty == false
                Button {
                    model.onEditAnswer(note) { $0.tap(i) }
                } label: {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: q.multi ? (on ? "checkmark.square.fill" : "square") : (on ? "checkmark.circle.fill" : "circle"))
                            .font(.system(size: 11)).padding(.top, 1).opacity(on ? 1 : 0.55)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Option \(i + 1)" : label)
                                .fixedSize(horizontal: false, vertical: true)
                                .multilineTextAlignment(.leading)
                            if let detail, hasDetail {
                                Text(detail).font(.system(size: 10.5, weight: .regular))
                                    .foregroundStyle(on ? Color.black.opacity(0.6) : Color.white.opacity(0.6))
                                    .fixedSize(horizontal: false, vertical: true)
                                    .multilineTextAlignment(.leading)
                            }
                        }
                    }
                }
                .buttonStyle(NotchButtonStyle(primary: on, tall: hasDetail))
                .accessibilityAddTraits(on ? .isSelected : [])
                .animation(.easeOut(duration: 0.12), value: on)
            }
        }
        .disabled(sending)
    }

    private func ownAnswer(_ q: NotchQuestion, _ d: NotchAnswerDraft, _ page: Int) -> some View {
        let text = Binding(get: { draft.text(page) }, set: { v in model.onEditAnswer(note) { $0.setText(v) } })
        return TextField(q.choices.isEmpty ? "Type an answer…" : "Or type your own answer", text: text)
            .textFieldStyle(.plain)
            .font(.system(size: 12))
            .foregroundStyle(.white)
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(Capsule().fill(Color.white.opacity(0.12)))
            .focused($fieldFocused)
            .opacity(held ? 0.5 : 1)
            .onDisappear { model.onFieldFocus(note.id, false) }   // a removed field cannot report its focus gone: do not leave the pin set
            .onSubmit {
                // Enter does what it does on the Herdr card: on to the next question, or send on the last one.
                if !draft.isLastPage { model.onEditAnswer(note) { $0.next() } }
                else if draft.canSend { model.onAnswer(note.id) }
            }
    }

    /// On the last question: which earlier one still has no answer (Send waits for it).
    private func missingHint(_ d: NotchAnswerDraft, _ page: Int) -> String? {
        guard !sending, d.isLastPage, !d.canSend, let first = (0..<d.count).first(where: { !d.isAnswered($0) }) else { return nil }
        return first == page ? nil : "Question \(first + 1) still needs an answer"
    }

    @ViewBuilder private func actions(_ d: NotchAnswerDraft, _ page: Int) -> some View {
        if sending {
            SendingLabel()
        } else {
            if !d.isFirstPage {
                Button("Back") { model.onEditAnswer(note) { $0.back() } }
                    .buttonStyle(NotchButtonStyle(primary: false))
            }
            if !d.isLastPage && (questions[page].multi || d.isAnswered(page)) {
                Button("Next") { model.onEditAnswer(note) { $0.next() } }
                    .buttonStyle(NotchButtonStyle(primary: false))
            }
            if d.isLastPage {
                Button("Send") { model.onAnswer(note.id) }
                    .buttonStyle(NotchButtonStyle(primary: true))
                    .disabled(!d.canSend)
                    .opacity(!d.canSend ? 0.35 : held ? 0.5 : 1)   // not every question answered yet, or the 500 ms guard (#12)
            }
        }
        ForEach(Array(outer.enumerated()), id: \.offset) { _, b in
            Button(b.label) { model.onSend(b.kind, note.id, nil, nil) }.buttonStyle(NotchButtonStyle(primary: false))
        }
    }
}
