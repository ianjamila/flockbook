import Foundation
import Observation

/// One answer per permission prompt. A card press claims its pane (`begin`) right away, on the main actor, so a second
/// press (Allow twice, or Allow then Deny) is ignored until the caller has re-checked the screen and calls `end`.
/// Without it a second "1" could approve the next tool call the user never saw, or an Esc could land in the running turn.
@Observable @MainActor public final class ApprovalSender {
    public private(set) var inFlight: Set<String> = []
    public init() {}

    /// False while an answer for this pane is on its way.
    public func begin(_ paneId: String) -> Bool { inFlight.insert(paneId).inserted }
    public func end(_ paneId: String) { inFlight.remove(paneId) }
    public func isAnswering(_ paneId: String) -> Bool { inFlight.contains(paneId) }

    /// The one way an approval goes out, for the card, the notification buttons and the hub alike: claims the pane,
    /// then `respondIfOpen` (the prompt re-read right before the keys). After keys went out the pane stays claimed
    /// until `prompt` has left the screen (read every `poll`, at most `maxWait`), so a redraw lag never lets a second
    /// "1" approve the next call. On hc a `terminal.keys` past its timeout may still land (the typing-quiet rule holds
    /// keys): `unconfirmed`, claimed the same way but for up to `heldWait` (about hc's send timeout), since the key
    /// may still be held after the short `maxWait` meant for a redraw.
    ///
    /// `logPending` (the pane's log, read fresh at each poll with the bound id, never the press-time snapshot) ends a
    /// CONFIRMED claim early: when the prompt was bound to a log request id (`toolu_…`), the log shows that call
    /// answered (it has a result) and now names another pending one that is the prompt box on this screen, an identical
    /// re-ask is on screen, so its buttons come back at once instead of after the redraw wait. While the bound call is
    /// still open in the log (two parallel identical calls) the box on screen may still be the first one: it stays
    /// claimed. A held (`unconfirmed`) claim never ends this way (the key may still be on its way), nor does a press
    /// bound to a screen id. Nil: only the box leaving ends it.
    public func answer(paneId: String, via screen: any PaneScreen, prompt: String, allow: Bool, agentKind: String, blocked: Bool,
                       pending: PermissionRequest?, gate: KeyGate? = nil, poll: Duration = .seconds(1), maxWait: Duration = .seconds(10),
                       heldWait: Duration = .seconds(60), logPending: (@MainActor (_ boundId: String) -> LogPending)? = nil) async -> ApprovalAnswer {
        guard begin(paneId) else { return .busy }
        let result: ApprovalAnswer
        do {
            let sent = try await screen.respondIfOpen(paneId: paneId, prompt: prompt, allow: allow, agentKind: agentKind, blocked: blocked,
                                                      pending: pending, gate: gate)
            result = sent ? .sent : .notSent
        } catch HerdrError.timeout where screen.backend == .hc {
            result = .unconfirmed
        } catch {
            result = .failed
        }
        guard result == .sent || result == .unconfirmed else { end(paneId); return result }
        Task { [weak self] in
            await Self.waitGone(paneId: paneId, via: screen, prompt: prompt, agentKind: agentKind, pending: pending, poll: poll,
                                maxWait: result == .unconfirmed ? heldWait : maxWait, held: result == .unconfirmed, logPending: logPending)
            self?.end(paneId)
        }
        return result
    }

    /// Returns once the pane's screen no longer shows `prompt` (exit 1), or, for a confirmed claim bound to a log id,
    /// once the log names a different request that is the box on this same screen (exit 2), or after `maxWait`.
    /// Each poll reads the screen once and judges it twice: with the frozen press-time `pending` (exit 1, as before)
    /// and with the log's fresh pending call (exit 2). Read-only.
    static func waitGone(paneId: String, via screen: any PaneScreen, prompt: String, agentKind: String, pending: PermissionRequest?,
                         poll: Duration, maxWait: Duration, held: Bool = false, logPending: (@MainActor (_ boundId: String) -> LogPending)? = nil) async {
        // The id `respondIfOpen` proved was the box; a screen-id press has none (never `pending?.toolUseId`: it may lag).
        let boundLogId: String? = prompt.hasPrefix("toolu_") ? prompt : nil
        let until = ContinuousClock.now + maxWait
        while ContinuousClock.now < until {
            try? await Task.sleep(for: poll)
            guard let now = await screen.approvalState(paneId: paneId, agentKind: agentKind, blocked: true, pending: pending) else { continue }
            if !ApprovalNotice.promptIDs(now, writes: true).contains(prompt) { return }
            if !held, let bound = boundLogId, let log = logPending?(bound), log.boundAnswered, let fresh = log.last,
               fresh.toolUseId.hasPrefix("toolu_"), fresh.toolUseId != bound {
                let nowFresh = ApprovalNotice.PaneState(agentKind: agentKind, blocked: true, pendingToolUseId: fresh.toolUseId, screen: now.screen,
                                                        pendingTool: fresh.toolName, pendingCommand: fresh.command)
                if ApprovalNotice.promptIDs(nowFresh, writes: true).contains(fresh.toolUseId) { return }
            }
        }
    }
}

/// The pane's log as `ApprovalSender.answer(logPending:)` reads it at each poll.
public struct LogPending: Sendable {
    /// The log's newest tool call without a result (the approval card's request), if any.
    public var last: PermissionRequest?
    /// The call the answer was bound to has its result in the log. False when it is still open or not found.
    public var boundAnswered: Bool
    public init(last: PermissionRequest?, boundAnswered: Bool) { self.last = last; self.boundAnswered = boundAnswered }

    /// From the conversation items: `last` as `ApprovalNotice.pendingRequest`; the bound call is answered when a chip
    /// holds it with its output (nil until the result arrives).
    public init(items: [ConversationItem], boundId: String) {
        let answered = items.contains { item in
            guard case .toolChips(let chips) = item.kind else { return false }
            return chips.contains { $0.calls.contains { $0.id == boundId && $0.output != nil } }
        }
        self.init(last: ApprovalNotice.pendingRequest(in: items), boundAnswered: answered)
    }
}

/// What became of an approval (`ApprovalSender.answer`).
public enum ApprovalAnswer: Sendable, Equatable {
    /// The keys went out while the prompt was on screen.
    case sent
    /// The prompt was no longer the one the card showed: nothing sent.
    case notSent
    /// Another answer for this pane is on its way: nothing sent.
    case busy
    /// hc: the keys went out but no answer came in time; they may still land.
    case unconfirmed
    /// The keys could not be sent.
    case failed
}
