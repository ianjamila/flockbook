import AppKit
import Carbon.HIToolbox
import NotchKit
import SwiftUI

// The window, the screen it sits on, the timers and the keys. Thin glue around NotchKit: what shows and what a click
// sends are decided there.

func notchLog(_ message: String) {
    let stamp = ISO8601DateFormatter().string(from: Date())
    FileHandle.standardError.write(Data("\(stamp) \(message)\n".utf8))
}

extension NotchDisplay {
    /// What is shown, for the log: the kind and a note's id, never its text.
    var logKind: String {
        switch self {
        case .hidden: return "hidden"
        case .counts: return "counts"
        case .note(let n, _): return "note \(n.id)"
        case .sending(let n, _): return "sending \(n.id)"
        case .confirmation: return "confirmation"
        case .glance: return "glance"
        }
    }
}

func nowMs() -> Int64 { Int64((Date().timeIntervalSince1970 * 1000).rounded()) }

/// Borderless, never activates the app, but may become key (the answer field, ⌘⏎ and Esc work only while it is).
final class NotchWindow: NSPanel {
    var onCommandReturn: () -> Bool = { false }
    var onEscape: () -> Void = {}

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    // The shape sits in the notch, i.e. over the menu bar: AppKit must not push it down below the menu bar.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let command = event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command
        if isKeyWindow, command, event.keyCode == UInt16(kVK_Return) || event.keyCode == UInt16(kVK_ANSI_KeypadEnter), onCommandReturn() {
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == UInt16(kVK_Escape) { onEscape() } else { super.keyDown(with: event) }
    }

    override func cancelOperation(_ sender: Any?) { onEscape() }
}

/// Holds the SwiftUI view and tells the controller when the pointer enters or leaves the shape.
final class NotchContainerView: NSView {
    var onEnter: () -> Void = {}
    var onExit: () -> Void = {}
    private var area: NSTrackingArea?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let area { removeTrackingArea(area) }
        let a = NSTrackingArea(rect: .zero, options: [.activeAlways, .mouseEnteredAndExited, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(a)
        area = a
    }

    override func mouseEntered(with event: NSEvent) { onEnter() }
    override func mouseExited(with event: NSEvent) { onExit() }
}

@MainActor
final class NotchController: NSObject {
    private let store: NotchStore
    private let flagURL: URL
    private let model = NotchViewModel()
    private let window: NotchWindow
    private let container = NotchContainerView()

    private var session = NotchSession()
    private var state: NotchState?
    private var flagOn = true
    private var geometry: NotchGeometry?
    /// The size the window is given: the content's reported size after the damper (it may hold a settled, larger one).
    private var contentSize = CGSize.zero
    private var sizeDamper = NotchSizeDamper()
    private var requestedFrame = NSRect.zero
    private var lastSizeLog = ""

    private var hoverIdle = false
    private var hoverSuppressed = false
    private var glanceKey = false
    private var glanceKeyUntil: Int64 = 0
    private var hoverPin: String?
    private var fieldPin: String?
    private var tapPin: String?
    private var hoverTimer: Timer?
    private var hideWork: DispatchWorkItem?
    /// The frame that draws a note's buttons at full strength once the guard lifts (see `NotchSession.nextGuardEvent`).
    private var guardWork: DispatchWorkItem?
    private var guardWorkAt: Int64?
    /// Clicks not yet in `actions.json` (it could not be read); retried every tick, never written over it.
    private var clicks = NotchClicks()
    private var outboxWaitLogged = false

    private var lastFolderProblem: String?
    private var lastPresenting: Bool?
    private var lastHeartbeat: Int64 = 0
    private var lastPoll: Int64 = 0
    private var hotkeyText: String?
    private var hotkeyLoaded = false
    private var hotkeyRef: EventHotKeyRef?
    private var watchers: [FileWatcher] = []
    private var timer: Timer?

    init(folder: URL) {
        store = NotchStore(folder: folder)
        flagURL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".claude/notify-notch")
        window = NotchWindow(contentRect: NSRect(x: 0, y: 0, width: 10, height: 10),
                             styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
        configureWindow()
        wireModel()
    }

    // MARK: start

    func start() {
        checkFolder()
        refreshGeometry()
        readFiles()
        installHotkey(force: true)
        watchers = [
            FileWatcher(url: store.folder) { [weak self] in self?.filesChanged() },
            FileWatcher(url: flagURL.deletingLastPathComponent()) { [weak self] in self?.filesChanged() },
        ]
        NotificationCenter.default.addObserver(self, selector: #selector(screensChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        timer?.tolerance = 0.1
        render()
        beat(force: true)
    }

    func stop() {
        let now = nowMs()
        try? store.writeHeartbeat(NotchHeartbeat(pid: ProcessInfo.processInfo.processIdentifier, at: now, presenting: false))
    }

    // MARK: files and time

    private func filesChanged() {
        readFiles()
        render()
    }

    @objc private func screensChanged() {
        refreshGeometry()
        render()
        beat(force: true)
    }

    private func tick() {
        let now = nowMs()
        if now - lastPoll >= 2_000 {   // every 2 s: the folder, the hotkey and the watchers (a watcher can miss a rename)
            lastPoll = now
            checkFolder()
            installHotkey(force: false)
            for w in watchers { w.rearmIfNeeded() }
        }
        readFiles()   // the 0.5 s fallback poll: a result the watcher missed must not leave "Sending…" up
        flushOutbox(now: now)
        render()
        beat(force: false)
    }

    private func checkFolder() {
        switch NotchFolder.ensure(store.folder) {
        case .ok:
            if lastFolderProblem != nil { notchLog("notch folder is private again"); lastFolderProblem = nil }
        case .missing:
            break
        case .unsafe(let why):
            let msg = "REFUSING the notch folder: \(why). Showing nothing and writing nothing until it is fixed."
            if lastFolderProblem != msg { notchLog(msg); lastFolderProblem = msg }
        }
    }

    private func readFiles() {
        switch store.readState() {
        case .state(let s): state = s
        case .missing: state = nil
        case .invalid: break   // a half-written or foreign file: keep what is shown; it goes stale by itself
        }
        let text = try? String(contentsOf: flagURL, encoding: .utf8)
        flagOn = notchFlagOn(fileText: text)
    }

    private func beat(force: Bool) {
        let now = nowMs()
        let presenting = geometry.map { heartbeatPresenting(state: state, now: now, flagOn: flagOn, hasNotch: $0.hasNotch) } ?? false
        guard force || now - lastHeartbeat >= 5_000 || presenting != lastPresenting else { return }
        do {
            try store.writeHeartbeat(NotchHeartbeat(pid: ProcessInfo.processInfo.processIdentifier, at: now, presenting: presenting))
            lastHeartbeat = now
            lastPresenting = presenting
        } catch {
            // Without a private folder the mod sees no heartbeat and banners come back; say so once per kind of failure.
            if lastFolderProblem == nil { notchLog("heartbeat not written: \(error)") }
            lastHeartbeat = now
        }
    }

    // MARK: what to show

    private func render() {
        let now = nowMs()
        if glanceKey, now > glanceKeyUntil, !pointerInside { glanceKey = false }
        // A pin on a note that has left the state goes with it.
        let ids = Set(state?.notes.map(\.id) ?? [])
        if let p = hoverPin, !ids.contains(p) { hoverPin = nil }
        if let p = fieldPin, !ids.contains(p) { fieldPin = nil }
        if let p = tapPin, !ids.contains(p) { tapPin = nil }
        session.drafts = model.drafts
        session.pinned = hoverPin ?? fieldPin ?? tapPin
        session.sync(state: state, now: now)
        model.drafts = session.drafts

        let hasNotch = geometry?.hasNotch == true
        var inputs = session.inputs(state: state, now: now, hasNotch: hasNotch, hoverIdle: hoverIdle && !hoverSuppressed,
                                    glanceKey: glanceKey, flagOn: flagOn)
        inputs.notice = clicks.notice
        var display = notchDisplay(inputs)
        if geometry == nil { display = .hidden }
        session.didShow(display, now: now)
        if model.answerDrafts != session.answerDrafts { model.answerDrafts = session.answerDrafts }   // a mirror for the view: the session owns the drafts
        scheduleGuardRender(now: now)

        // Busy notes (an action sent, no result yet) and the glance's rows ids.
        var busy = Set<String>()
        for n in state?.notes ?? [] where session.isBusy(noteId: n.id, state: state, now: now) { busy.insert(n.id) }
        for r in state?.glance?.ready ?? [] where session.isBusyRow(r, state: state, now: now) { busy.insert(r.id) }
        if model.busy != busy { model.busy = busy }
        let guarded = session.guardedIds(now: now)
        if model.guarded != guarded { model.guarded = guarded }

        session.syncSwitches(needed: state?.glance?.alerts.needed, finished: state?.glance?.alerts.finished, now: now)
        if model.pendingSwitch != session.pendingSwitchValues { model.pendingSwitch = session.pendingSwitchValues }
        let problem = (flagOn && state.map { now - $0.at <= NotchTiming.staleAfterMs } == true) ? state?.problem : nil
        if model.problem != problem { model.problem = problem }
        if model.display != display {
            resetSizing() // a new thing shown: its sizes are real changes, not echoes of the last resize
            model.display = display
        }
        if let g = geometry, model.geometry != g { model.geometry = g }

        // Key status is only for a pinned note (its answer field, or ⌘⏎ after a click on it).
        if window.isKeyWindow, session.pinned == nil { giveUpKey() }
        updateWindowVisibility(display: display, now: now)
    }

    /// Draws the frame at which the grow animation has ended, and the one at which the 500 ms guard lifts (the buttons
    /// come to full strength then), instead of waiting for the next tick.
    private func scheduleGuardRender(now: Int64) {
        // the "Not sent" line ends on its own: draw the frame where it is gone
        let noticeEnd = clicks.notice.map { $0.at + NotchSession.confirmationHoldMs }.flatMap { $0 > now ? $0 : nil }
        let events = [session.nextGuardEvent(now: now), noticeEnd].compactMap { $0 }
        guard let at = events.min() else {
            guardWork?.cancel(); guardWork = nil; guardWorkAt = nil
            return
        }
        if guardWorkAt == at, guardWork != nil { return }
        guardWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.guardWork = nil
                self.guardWorkAt = nil
                self.render()
            }
        }
        guardWork = work
        guardWorkAt = at
        DispatchQueue.main.asyncAfter(deadline: .now() + Double(max(at - now, 0)) / 1000 + 0.005, execute: work)
    }

    private var pointerInside: Bool {
        window.isVisible && window.frame.contains(NSEvent.mouseLocation)
    }

    /// Hover zone over the notch while a fresh state could still show something: the glance opens from it.
    private func hotZone(now: Int64) -> Bool {
        guard let g = geometry, g.hasNotch, flagOn, let s = state, s.settings.notes, s.settings.glance,
              now - s.at <= NotchTiming.staleAfterMs else { return false }
        return true
    }

    private func updateWindowVisibility(display: NotchDisplay, now: Int64) {
        let shouldShow = display != .hidden || hotZone(now: now)
        if shouldShow {
            hideWork?.cancel(); hideWork = nil
            if !window.isVisible { window.orderFrontRegardless() }
            place()
        } else if window.isVisible, hideWork == nil {
            // let the collapse finish before the window goes
            let work = DispatchWorkItem { [weak self] in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.hideWork = nil
                    self.window.orderOut(nil)
                }
            }
            hideWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: work)
        }
    }

    // MARK: screens and window

    private func refreshGeometry() {
        if let screen = NSScreen.screens.first(where: { $0.safeAreaInsets.top > 0 }) {
            let left = screen.auxiliaryTopLeftArea?.width ?? 0
            let right = screen.auxiliaryTopRightArea?.width ?? 0
            // Centred on the notch itself, which is not always the screen's middle (NotchPlacement).
            let n = NotchPlacement.notch(screenMinX: screen.frame.minX, screenWidth: screen.frame.width, leftWidth: left, rightWidth: right)
            geometry = NotchGeometry(hasNotch: true, notchWidth: n?.width ?? 200, notchHeight: screen.safeAreaInsets.top,
                                     centerX: n?.centerX ?? screen.frame.midX, topY: screen.frame.maxY)
        } else if let screen = NSScreen.main ?? NSScreen.screens.first {
            // No notch screen: a floating pill on the main screen (the model hides it when "floating" is off).
            geometry = NotchGeometry(hasNotch: false, notchWidth: 0, notchHeight: 0,
                                     centerX: screen.visibleFrame.midX, topY: screen.visibleFrame.maxY - 6)
        } else {
            geometry = nil
        }
        if let g = geometry { model.geometry = g }
    }

    private func place() {
        guard let g = geometry, contentSize.width > 1, contentSize.height > 1 else { return }
        let frame = NSRect(x: NotchPlacement.originX(centerX: g.centerX, width: contentSize.width), y: (g.topY - contentSize.height).rounded(),
                           width: contentSize.width.rounded(.up), height: contentSize.height.rounded(.up))
        // Asked once per frame: if the system still moves the window, asking again on every size report would loop
        // forever (live 12-01: 80% CPU, the timers starved, clicks and heartbeats stopped).
        guard frame != requestedFrame || window.frame == frame else { return }
        requestedFrame = frame
        if window.frame != frame {
            window.setFrame(frame, display: true)
            if window.frame != frame { notchLog("the system placed the notch window at \(window.frame), not \(frame)") }
        }
    }

    private func configureWindow() {
        // isFloatingPanel resets the level to .floating (below the menu bar, where AppKit keeps windows out of the
        // notch row), so the level is set after it (live 12-01: the shape sat 32 pt below the notch at level 3).
        window.isFloatingPanel = true
        window.level = .statusBar
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        window.hidesOnDeactivate = false
        window.becomesKeyOnlyIfNeeded = true
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = false
        window.isReleasedWhenClosed = false
        window.animationBehavior = .none
        window.onCommandReturn = { [weak self] in MainActor.assumeIsolated { self?.commandReturn() ?? false } }
        window.onEscape = { [weak self] in MainActor.assumeIsolated { self?.escape() } }

        let host = NSHostingView(rootView: NotchRootView(model: model))
        host.autoresizingMask = [.width, .height]
        host.frame = container.bounds
        container.addSubview(host)
        container.autoresizingMask = [.width, .height]
        window.contentView = container
        container.onEnter = { [weak self] in MainActor.assumeIsolated { self?.pointerEntered() } }
        container.onExit = { [weak self] in MainActor.assumeIsolated { self?.pointerExited() } }
    }

    private func wireModel() {
        model.onSize = { [weak self] size, generation in
            MainActor.assumeIsolated {
                // The damper stops a resize → relayout → new size → resize loop (live 12-01, a long question note), and drops
                // a size from a view drawn for an earlier shown thing (live 12-01 s68: the fading old note shrank the window).
                guard let self else { return }
                let target = self.sizeDamper.report(NotchSize(width: size.width, height: size.height), now: nowMs(), generation: generation)
                // One line per report (they come only when the content's size changes): what was asked, what the window
                // got. A line repeating the last one is skipped, so a size loop the damper holds cannot flood the log.
                let verdict = target.map { "→ \(Int($0.width))×\(Int($0.height))" }
                    ?? (generation == self.sizeDamper.generation ? "kept" : "dropped (old view, gen \(generation))")
                let line = "size \(Int(size.width))×\(Int(size.height)) gen \(self.sizeDamper.generation) \(verdict) for \(self.model.display.logKind), window \(Int(self.window.frame.width))×\(Int(self.window.frame.height))"
                if line != self.lastSizeLog { notchLog(line); self.lastSizeLog = line }
                guard let target else { return }
                self.contentSize = CGSize(width: target.width, height: target.height)
                self.place()
            }
        }
        model.onSend = { [weak self] kind, id, choice, text in MainActor.assumeIsolated { self?.send(kind: kind, noteId: id, choice: choice, text: text) } }
        model.onEditAnswer = { [weak self] note, change in MainActor.assumeIsolated { self?.editAnswer(note, change) } }
        model.onAnswer = { [weak self] id in MainActor.assumeIsolated { self?.sendAnswer(noteId: id) } }
        model.onSwitch = { [weak self] alert, on in MainActor.assumeIsolated { self?.sendSwitch(alert: alert, on: on) } }
        model.onHoverButtons = { [weak self] id, inside in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.hoverPin = inside ? id : nil
                self.render()
            }
        }
        model.onFieldFocus = { [weak self] id, focused in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.fieldPin = focused ? id : nil
                if !focused { self.giveUpKey() }
                self.render()
            }
        }
        model.onNoteTap = { [weak self] in MainActor.assumeIsolated { self?.noteTapped() } }
    }

    // MARK: pointer, keys

    private func pointerEntered() {
        hoverTimer?.invalidate()
        guard !hoverIdle, isIdleShape else { return }
        hoverTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.isIdleShape else { return }
                self.hoverIdle = true
                self.render()
            }
        }
    }

    private func pointerExited() {
        hoverTimer?.invalidate()
        hoverTimer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.hoverIdle = false
                self.hoverSuppressed = false
                self.hoverPin = nil
                self.tapPin = nil
                self.render()
            }
        }
    }

    /// Only the idle / counts shape opens the glance by hover; a shown note is never swapped (R12).
    private var isIdleShape: Bool {
        switch model.display {
        case .hidden, .counts: return true
        default: return false
        }
    }

    private func noteTapped() {
        guard case .note(let n, _) = model.display, noteLayout(n).offersReenter else { return }
        window.makeKey()
        tapPin = n.id
        render()
    }

    private func commandReturn() -> Bool {
        guard case .note(let n, _) = model.display, noteLayout(n).offersReenter else { return false }
        send(kind: "reenter", noteId: n.id, choice: nil, text: nil)
        return true
    }

    private func escape() {
        switch model.display {
        case .glance:
            glanceKey = false
            hoverIdle = false
            hoverSuppressed = true   // stays closed until the pointer has left
        default:
            break
        }
        hoverPin = nil
        fieldPin = nil
        tapPin = nil
        giveUpKey()
        render()
    }

    private func giveUpKey() {
        guard window.isKeyWindow else { return }
        window.makeFirstResponder(nil)
        window.resignKey()
        if window.isKeyWindow {   // a non-activating panel can keep key status: re-order it to drop it
            window.orderOut(nil)
            window.orderFrontRegardless()
        }
    }

    // MARK: actions

    /// A pick, a typed answer or a page turn in the pager. A new page is a new layout: the size damper starts over, so a
    /// quick Next then Back is not muted as an echo of the last resize.
    /// The size damper starts over and the views learn its new generation, in one place (a reset without the publish would
    /// make every later report look like one from an old view).
    private func resetSizing() {
        sizeDamper.reset()
        model.sizeGeneration = sizeDamper.generation
    }

    private func editAnswer(_ note: NotchNote, _ change: (inout NotchAnswerDraft) -> Void) {
        let page = session.answerDrafts.draft(for: note)?.page
        session.editAnswer(note, change)
        if session.answerDrafts.draft(for: note)?.page != page { resetSizing() }
        model.answerDrafts = session.answerDrafts
    }

    /// Sends the several-question answer in progress for this note. Nothing goes out unless every question is answered.
    private func sendAnswer(noteId: String) {
        guard let s = state, let note = s.notes.first(where: { $0.id == noteId }),
              let action = session.answerAction(for: note, generation: s.generation, now: nowMs()) else { return }
        send(kind: "answer", noteId: noteId, choice: nil, text: nil, prebuilt: action)
    }

    private func send(kind: String, noteId: String, choice: Int?, text: String?, prebuilt: NotchAction? = nil) {
        guard let s = state else { return }
        let now = nowMs()
        if kind == "type", text == nil { return }
        // One click, one action: an answer waits while the note's last one has no result; key clicks wait out the
        // guard (aimed at what stood here a moment ago). Open and Later never wait for a result.
        if !session.canSend(kind: kind, noteId: noteId, state: s, now: now) { return }
        let action = prebuilt ?? makeNotchAction(kind: kind, noteId: noteId, choice: choice, text: text, generation: s.generation, now: now)
        // waiting = actions.json unreadable: an answer stays queued and tried every tick; an Open / Later is not sent
        switch clicks.click(action, store: store, now: now) {
        case .sent, .waiting: break
        case .notSent:
            notchLog("action \(kind) not sent: \(clicks.lastError ?? "unknown")")
            render()   // no record, no dismiss: the note stays and can be clicked again, and says "Not sent"
            return
        }
        // What was clicked on is kept with the nonce: the mod spends this id and re-issues the request under a new one.
        session.record(action, note: s.notes.first { $0.id == noteId }, row: s.glance?.ready.first { $0.id == noteId })
        if kind == "open" || kind == "later" { session.dismiss(noteId) }   // fire-and-forget: the note has done its job
        if kind == "type" { model.drafts[noteId] = nil; fieldPin = nil }
        if kind == "answer" { fieldPin = nil; model.answerDrafts = session.answerDrafts }   // the picks stay (until "Sent"): a refused answer can be sent again
        if NotchSession.resultKinds.contains(kind) || kind == "open" || kind == "later" { tapPin = nil }
        if kind == "open" || kind == "later" { hoverPin = nil }
        render()
        if window.isKeyWindow, session.pinned == nil { giveUpKey() }
    }

    /// Writes the clicks that waited for `actions.json` to be readable (never over it: see `NotchStore.append`).
    private func flushOutbox(now: Int64) {
        guard !clicks.outbox.queued.isEmpty else { outboxWaitLogged = false; return }
        if clicks.tick(store: store, now: now) {
            outboxWaitLogged = false
        } else if !outboxWaitLogged {
            outboxWaitLogged = true
            notchLog(clicks.lastError ?? "queued clicks not written")
        }
    }

    private func sendSwitch(alert: String, on: Bool) {
        guard let s = state else { return }
        let now = nowMs()
        do {
            try store.append(makeSwitchAction(alert: alert, on: on, generation: s.generation, now: now), now: now)
            session.setPendingSwitch(alert: alert, on: on, now: now)
            model.pendingSwitch = session.pendingSwitchValues
        } catch {
            notchLog("switch \(alert) not sent: \(error)")
        }
    }

    // MARK: glance hotkey

    func toggleGlance() {
        glanceKey.toggle()
        glanceKeyUntil = nowMs() + 8_000
        hoverSuppressed = false
        render()
    }

    private func installHotkey(force: Bool) {
        let text = store.readHotkey()
        if !force, hotkeyLoaded, hotkeyText == text { return }
        hotkeyText = text
        hotkeyLoaded = true
        if let ref = hotkeyRef { UnregisterEventHotKey(ref); hotkeyRef = nil }
        var key = NotchHotkey.default
        if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            if let parsed = NotchHotkey.parse(text) { key = parsed }
            else { notchLog("hotkey file not understood (\"\(text.trimmingCharacters(in: .whitespacesAndNewlines))\"); using the default option+space") }
        }
        HotkeyBridge.install { [weak self] in self?.toggleGlance() }
        var ref: EventHotKeyRef?
        let id = EventHotKeyID(signature: OSType(0x464C4B4E), id: 1)   // 'FLKN'
        let status = RegisterEventHotKey(key.keyCode, key.modifiers, id, GetApplicationEventTarget(), 0, &ref)
        hotkeyRef = ref
        notchLog("glance hotkey registered: keyCode \(key.keyCode) modifiers \(key.modifiers), OSStatus \(status)")
    }
}

/// Carbon's hot-key callback is a C function: it reaches the controller through this one global.
enum HotkeyBridge {
    nonisolated(unsafe) private static var callback: (@MainActor () -> Void)?
    nonisolated(unsafe) private static var handler: EventHandlerRef?

    @MainActor static func install(_ fire: @escaping @MainActor () -> Void) {
        callback = fire
        guard handler == nil else { return }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let status = InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
            // Carbon delivers hot-key events on the main thread.
            MainActor.assumeIsolated { HotkeyBridge.callback?() }
            return noErr
        }, 1, &spec, nil, &handler)
        if status != noErr { notchLog("hotkey handler not installed: OSStatus \(status)") }
    }
}

/// A DispatchSource on a folder that re-arms itself after a rename / delete (the folder may not exist yet).
@MainActor
final class FileWatcher {
    private let url: URL
    private let onChange: () -> Void
    private var source: DispatchSourceFileSystemObject?

    init(url: URL, onChange: @escaping () -> Void) {
        self.url = url
        self.onChange = onChange
        arm()
    }

    func rearmIfNeeded() { if source == nil { arm() } }

    private func arm() {
        let fd = open(url.path, O_EVTONLY)
        guard fd >= 0 else { return }
        let s = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write, .extend, .attrib, .rename, .delete, .revoke], queue: .main)
        s.setEventHandler { [weak self] in
            MainActor.assumeIsolated {
                guard let self, let src = self.source else { return }
                let events = src.data
                self.onChange()
                if events.contains(.rename) || events.contains(.delete) || events.contains(.revoke) {
                    src.cancel()
                    self.source = nil
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { MainActor.assumeIsolated { self.rearmIfNeeded() } }
                }
            }
        }
        s.setCancelHandler { close(fd) }
        source = s
        s.resume()
    }
}
