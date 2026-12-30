//! Swift: `Cards.swift`. `card`, `approve`, `answer`, `send`: the approval and question cards and the composer.
//!
//! Reading is safe any time. Keys go out only on the owner's action (`approve`, `answer`), and only after a fresh
//! read shows the same request the mod showed: the mod passes the card's `request` id back, and a different card on
//! screen is refused with `changed`, nothing sent.

use crate::answered::{Claim, FeedAnswered};
use crate::rows::{self, FeedQuestion};
use crate::tail;
use herdr_core::approval::{self, PaneState};
use herdr_core::hc::HcClient;
use herdr_core::keygate::{self, KeyGate};
use herdr_core::*;
use herdr_core::question;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct Card {
    #[serde(rename = "type")]
    pub t: &'static str,
    /// "approval", "question", or None (no card).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// The id to pass back to `approve` / `answer`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub question: Option<FeedQuestion>,
    /// Questions known only by their header. `answer` reads them first.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unread: Option<usize>,
    /// An approval this sidecar already answered that is still on screen: no buttons.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answered: Option<bool>,
    /// Question: why `answer` would refuse these answers before any key (`review_note`). The mod turns Send off and
    /// shows this with a button that opens the terminal.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
}

impl Card {
    pub fn none() -> Card {
        Card { t: "card", ..Default::default() }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Done {
    #[serde(rename = "type")]
    pub t: &'static str,
    /// "sent", "unconfirmed", "changed", "no-identity", "answered", "failed", "opens_screen" (`send`: a screen
    /// command sent bare; nothing was sent), "box_not_empty" (`send`: the agent's input box has text; nothing was
    /// sent), "unread_drawing" (`answer`: the question is on screen in a drawing not known here; nothing was sent).
    pub result: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// `"none"` only on a reply where no key could have been typed (an `approve` or `answer` refused before any key,
    /// or after its claim was given back), whatever its `result` (changed, busy, no-identity, ...). The mod frees the
    /// request for another press on it; a reply without the field (a sent, held or doubtful one, or an older helper)
    /// keeps the request spent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keys: Option<&'static str>,
}

impl Done {
    pub fn new(result: &str, message: Option<&str>) -> Done {
        Done { t: "done", result: result.into(), message: message.map(String::from), keys: None }
    }
    /// Says no key was typed. Only for a reply that is certain of it.
    pub fn no_keys(mut self) -> Done {
        self.keys = Some("none");
        self
    }
}

/// As the hub gates a paired device's keys: before each key the pane must still show the agent read now (same kind
/// and the same program). No agent: fail closed.
pub fn gate(pane: &Pane) -> KeyGate {
    let has = pane.agent.is_some();
    KeyGate::new(pane.agent.clone(), Some(Arc::new(move || has)))
}

pub fn agent_changed() -> Done {
    Done::new("changed", Some("another agent is in this pane now; nothing was sent"))
}
/// The same agent, in another log: the mod and the page show the new one.
pub fn new_conversation() -> Done {
    Done::new("changed", Some("the agent started a new conversation; the chat now shows it; nothing was sent"))
}
pub fn no_identity() -> Done {
    Done::new(
        "no-identity",
        Some("Flockbook cannot tell this agent from another program in this terminal, so it sends nothing. Use the terminal."),
    )
}
/// Claude Code's prompt suggestions are on (its default) unless its user settings say `"promptSuggestionEnabled": false`.
pub fn claude_suggests(home: Option<&Path>) -> bool {
    let v = home.and_then(|h| std::fs::read(h.join(".claude/settings.json")).ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    v.and_then(|v| v["promptSuggestionEnabled"].as_bool()).unwrap_or(true)
}

/// How long `send` looks at a pane's first paint for a dim suggestion.
pub const LOOK_LIMIT: std::time::Duration = std::time::Duration::from_millis(500);

/// Claude Code's box shows "/…" that may be its dim prompt suggestion, not typed text (issue #11, item 2). One
/// watch-only look at the first paint (no keys, no resize; detached at once, `LOOK_LIMIT` at most): true only when it
/// reads the same text, all dim, with the cursor at the box start. Any error or doubt: false (refused as before).
fn dim_suggestion(client: &HcClient, pane_id: &str, screen: &str) -> bool {
    let Some(text) = crate::queue::claude_slash_row(screen) else { return false };
    dim_row(client, pane_id, &text)
}

/// One watch-only first paint (`LOOK_LIMIT` at most): true only when the box row there reads `row`, every character
/// dim, the cursor at the box start (`claude_suggestion_in_paint`). Any error or doubt: false.
pub fn dim_row(client: &HcClient, pane_id: &str, row: &str) -> bool {
    client.first_paint(pane_id, LOOK_LIMIT).is_ok_and(|p| crate::queue::claude_suggestion_in_paint(&p, row))
}

pub const BOX_NOT_EMPTY: &str = "The agent's box has text in it. Clear it in the terminal first. Nothing was sent.";
pub fn box_not_empty() -> Done {
    Done::new("box_not_empty", Some(BOX_NOT_EMPTY))
}
pub const BOX_STILL_FULL: &str = "The agent's box still has text in it after Flockbook cleared its line. Clear it in the terminal, then send again. Nothing was sent.";

/// What Send anyway's look at the box found (`clear_suggestion`).
#[derive(Debug, PartialEq)]
pub enum Over {
    /// The box does not show that lone "/word": nothing was pressed, `send`'s usual check decides.
    NotShown,
    /// The key gate said no before any key: nothing was pressed.
    Refused,
    /// The line was cleared, but the box is not down to one row (or the keys or the read failed): nothing is sent.
    Stuck,
    /// The box is down to one row: the text may go.
    Cleared,
}

/// Send anyway (`send --over-suggestion <word>`): when Claude Code's box shows exactly the lone `word` (most likely
/// its dim prompt suggestion), Ctrl-E Ctrl-U clears the box's line (a typed "/word" goes; a dim suggestion is not
/// text and stays), the screen is read again after a pause, and only a box down to one row lets the text go.
/// `passes`: the key gate, asked right before the keys.
pub fn clear_suggestion<S: PaneScreen + ?Sized>(s: &S, pane_id: &str, word: &str, passes: &dyn Fn() -> bool) -> Over {
    let Ok(screen) = s.visible_text(pane_id) else { return Over::NotShown };
    if crate::queue::claude_lone_slash(&screen).as_deref() != Some(word) {
        return Over::NotShown;
    }
    if !passes() {
        return Over::Refused;
    }
    if s.send_named_keys(&["ctrl+e".into(), "ctrl+u".into()], pane_id).is_err() {
        return Over::Stuck;
    }
    // Tested 11-11: the box redraws within a few frames.
    s.pause(300);
    match s.visible_text(pane_id) {
        Ok(after) if crate::queue::claude_box_one_row(&after) => Over::Cleared,
        _ => Over::Stuck,
    }
}
/// Why the gate said no: the agent changed, or it has no identity to check, which no retry fixes.
pub fn refused(pane: &Pane) -> Done {
    if pane.agent.as_ref().map(KeyGate::has_identity) == Some(true) {
        agent_changed()
    } else {
        no_identity()
    }
}
/// An answer the key gate stopped. Another agent, or no identity: as `refused`. The same agent with another screen
/// (a render that never came, or another question): its own result, and "nothing was sent" only when no key went.
pub fn answer_stop(pane: &Pane, e: &HerdrError) -> Done {
    match e {
        HerdrError::ScreenStop { keys_sent: false } => {
            Done::new("screen_changed", Some("The question on screen changed before the answer went in. Nothing was sent."))
        }
        HerdrError::ScreenStop { keys_sent: true } => Done::new(
            "screen_changed",
            Some("The question on screen changed while answering. Some keys may already be in: check the terminal."),
        ),
        _ => refused(pane),
    }
}
pub fn already_answered() -> Done {
    Done::new("answered", Some("this approval was already answered; waiting for the agent to move on"))
}
/// Another press of this prompt (another view, or a double key) was being handled: nothing went out from this one.
pub fn busy() -> Done {
    Done::new("busy", Some("Another press was being handled at the same moment, so this one sent nothing. Press again.")).no_keys()
}

pub enum Current {
    /// `pending`: the log's pending call, passed to `respond_if_open` (which matches it with the box again).
    Approval { id: String, title: String, command: String, tool: String, pending: Option<PermissionRequest> },
    Question(QuestionRequest),
}

pub fn current<S: PaneScreen + ?Sized>(pane: &Pane, screen: &S, log: Option<&Path>) -> Option<Current> {
    look(pane, screen, log).0
}

/// `.1`: the screen was read and the approval rules ran on it (a failed read is no evidence of anything).
pub fn look<S: PaneScreen + ?Sized>(pane: &Pane, screen: &S, log: Option<&Path>) -> (Option<Current>, bool) {
    let Some(agent) = &pane.agent else { return (None, false) };
    let items = log.and_then(|l| tail::read(l, None, tail::BYTES).ok()).map(|r| tail::items(&r.lines)).unwrap_or_default();
    let (mut perm, mut question): (Option<PermissionRequest>, Option<QuestionRequest>) = (None, None);
    for it in items.iter().rev() {
        match &it.kind {
            ItemKind::PermissionRequest(p) if perm.is_none() && p.state == PermState::Pending => perm = Some(p.clone()),
            ItemKind::Question(q) if question.is_none() && q.state == QuestionState::Pending => question = Some(q.clone()),
            _ => {}
        }
    }
    // The app's rules: the card is the prompt box on screen; the log's call only when it is that box (same tool and
    // command). A log that lags the screen still names the call before, and its id must never answer the next prompt.
    let mut read = false;
    if approval::check_approval(Some(agent), perm.is_some()) {
        if let Ok(text) = screen.visible_text(&pane.id) {
            read = true;
            let state = PaneState {
                agent_kind: agent.kind.clone(),
                blocked: agent.status == AgentStatus::Blocked,
                pending_tool_use_id: perm.as_ref().map(|p| p.tool_use_id.clone()),
                screen: text.clone(),
                pending_tool: perm.as_ref().map(|p| p.tool_name.clone()),
                pending_command: perm.as_ref().map(|p| p.command.clone()),
            };
            if approval::prompt(&state, true).is_some() {
                let on_screen = approval::screen_request(&text, &agent.kind);
                if let Some(card) = approval::card_request(perm.as_ref(), on_screen.as_ref()) {
                    let title = if card.title.is_empty() { "Approval needed".to_string() } else { card.title.clone() };
                    return (
                        Some(Current::Approval { id: card.tool_use_id, title, command: card.command, tool: card.tool_name, pending: perm }),
                        true,
                    );
                }
            }
        }
    }
    // A question in the log: answered by a message (Codex async) any time, or by keys while the agent waits.
    if let Some(q) = question {
        if q.delivery == Delivery::Message || agent.status == AgentStatus::Blocked {
            return (Some(Current::Question(q)), read);
        }
    }
    if approval::read_question(Some(agent)) {
        if let Ok(Some(q)) = question::pending_question(screen, &pane.id) {
            return (Some(Current::Question(q)), read);
        }
    }
    (None, read)
}

/// The card's `blocked` line (`question::review_blocked`, the rule `answer` refuses with): Some when the terminal's
/// review screen could not show these answers. The labels alone, or the person's own answer. None while questions
/// are unread: `answer` reads them first, and the rule needs them all.
pub const REVIEW_LABELS: &str = "The terminal's review screen could not show which options were picked (an option with a comma or a ● or → mark, or two options alike). Answer in the terminal.";
pub const REVIEW_OWN: &str = "Your own answer has a comma, a ● or → mark, or is the same as an option, so the terminal's review screen could not show it. Change it, or answer in the terminal.";

pub fn review_note(q: &QuestionRequest, answers: &[QuestionAnswer]) -> Option<String> {
    if q.unread() > 0 {
        return None;
    }
    if question::review_blocked(q, &[]) {
        Some(REVIEW_LABELS.into())
    } else if question::review_blocked(q, answers) {
        Some(REVIEW_OWN.into())
    } else {
        None
    }
}

/// `all`: for a question with more behind it, walk the picker's tabs first (keys, on the owner's click).
pub fn card<S: PaneScreen + ?Sized>(pane: &Pane, screen: &S, log: Option<&Path>, all: bool, cache: Option<&Path>) -> Card {
    card_with(pane, screen, log, all, cache, &[])
}

/// `card`, with the answers the mod has so far (`card --answers`): `blocked` covers the person's own answers too.
pub fn card_with<S: PaneScreen + ?Sized>(pane: &Pane, screen: &S, log: Option<&Path>, all: bool, cache: Option<&Path>, answers: &[QuestionAnswer]) -> Card {
    let (mut now, read) = look(pane, screen, log);
    if all {
        if let Some(Current::Question(q)) = &now {
            if q.unread() > 0 {
                if let Ok(Some(full)) = question::load_all_questions(screen, &pane.id, Some(&gate(pane)), Some(q)) {
                    now = Some(Current::Question(full));
                }
            }
        }
    }
    // The claims of prompts that surely left the screen go (only after a read that worked); one still there shows
    // as answered.
    let answered = FeedAnswered::new(cache);
    let blocked = pane.agent.as_ref().is_some_and(|a| a.status == AgentStatus::Blocked);
    if read {
        match &now {
            Some(Current::Approval { id, command, tool, pending, .. }) => answered.seen(&pane.id, Some((id, from_log(pending, id), tool, command))),
            _ => answered.seen(&pane.id, None),
        }
    }
    match now {
        Some(Current::Approval { id, title, command, tool, pending, .. }) => {
            let claimed = answered.is_claimed(&pane.id, &id, from_log(&pending, &id), &tool, &command, blocked, SystemTime::now());
            Card {
                t: "card",
                kind: Some("approval".into()),
                request: Some(id),
                title: Some(title),
                command: Some(rows::cut(&command, rows::TEXT_CAP)),
                tool: Some(tool),
                answered: claimed.then_some(true),
                ..Default::default()
            }
        }
        Some(Current::Question(q)) => {
            let row = rows::row(&ConversationItem { id: q.tool_use_id.clone(), kind: ItemKind::Question(q.clone()), ..Default::default() });
            Card {
                t: "card",
                kind: Some("question".into()),
                request: Some(q.tool_use_id.clone()),
                question: row.question,
                unread: Some(q.unread()),
                blocked: review_note(&q, answers),
                ..Default::default()
            }
        }
        None => Card::none(),
    }
}

/// The card's id is the log's request id (`toolu_...`), not one made from the screen.
fn from_log(pending: &Option<PermissionRequest>, id: &str) -> bool {
    pending.as_ref().is_some_and(|p| p.tool_use_id == id)
}

pub fn approve<S: PaneScreen + ?Sized>(pane: &Pane, screen: &S, log: Option<&Path>, request: &str, allow: bool, cache: Option<&Path>) -> Done {
    let changed = || Done::new("changed", Some("the approval on screen is not the one shown")).no_keys();
    let Some(agent) = &pane.agent else { return changed() };
    let Some(Current::Approval { id, command, tool, pending, .. }) = current(pane, screen, log) else { return changed() };
    if id != request {
        return changed();
    }
    if !keygate::passes(screen, Some(&gate(pane)), &pane.id, None, None) {
        return refused(pane).no_keys();
    }
    // One answer per prompt, across runs and views: claimed before the key; kept when the key went out or may still
    // land; given back when nothing went out.
    let answered = FeedAnswered::new(cache);
    let blocked = agent.status == AgentStatus::Blocked;
    let from_log = from_log(&pending, &id);
    match answered.claim(&pane.id, &id, from_log, &tool, &command, blocked, SystemTime::now()) {
        Claim::Got => {}
        Claim::Taken => return already_answered(),
        Claim::Busy => return busy(),
        Claim::Wait => {
            return Done::new("busy", Some("The last answer's key may still be arriving, so this one sent nothing. Wait a few seconds and press again.")).no_keys()
        }
    }
    // The screen is read again right before the key, and the key goes only while the box is still this id.
    match approval::respond_if_open(screen, &pane.id, &id, allow, &agent.kind, blocked, pending.as_ref(), Some(&gate(pane))) {
        Ok(true) => {
            // The key was typed: a new log request id with the same tool and command is now a new prompt.
            answered.confirm(&pane.id, &id, from_log, &tool, &command);
            Done::new("sent", None)
        }
        Ok(false) => {
            answered.release(&pane.id, &id);
            let d = Done::new("changed", Some("the prompt on screen is not the one shown"));
            // Grok's deny moves the focus with a Down key before it gives up: that is a key typed.
            if agent.kind == "grok" { d } else { d.no_keys() }
        }
        Err(HerdrError::Timeout(_)) => {
            // hc may still hold the key for its typing-quiet rule: not "nothing sent". The claim stays while blocked.
            answered.hold(&pane.id, &id, from_log, &tool, &command);
            Done::new("unconfirmed", Some("no answer in time; the key may still arrive"))
        }
        Err(_) => {
            answered.release(&pane.id, &id);
            Done::new("failed", Some("herdr-core did not take the keys"))
        }
    }
}

/// `[{"picks":[0]}, {"picks":[], "other":"text"}]`: one per question, option indexes from 0.
pub fn parse_answers(json: &str) -> Option<Vec<QuestionAnswer>> {
    let v: Value = serde_json::from_str(json).ok()?;
    let a = v.as_array()?;
    let mut out = vec![];
    for o in a {
        let o = o.as_object()?;
        let picks = match o.get("picks") {
            None => vec![],
            Some(p) => {
                let arr = p.as_array()?;
                let mut v = vec![];
                for x in arr {
                    // Swift `as? [Int]`: whole numbers only. A negative index is out of range, as Swift then finds it
                    // (no option has it): it maps to `usize::MAX`, which every answer path refuses. Nothing is sent.
                    let n = x.as_i64().or_else(|| x.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64))?;
                    v.push(usize::try_from(n).unwrap_or(usize::MAX));
                }
                v
            }
        };
        let other = o.get("other").and_then(Value::as_str).map(String::from);
        out.push(QuestionAnswer { picks, other });
    }
    Some(out)
}

/// The Claude Code version that wrote the end of `log` (each of its lines names it).
fn claude_version(log: Option<&Path>) -> Option<String> {
    let lines = tail::read(log?, None, tail::BYTES).ok()?.lines;
    lines.iter().rev().filter(|l| l.contains("\"version\"")).find_map(|l| {
        let v: Value = serde_json::from_str(l).ok()?;
        v["version"].as_str().filter(|s| s.len() <= 24 && s.starts_with(|c: char| c.is_ascii_digit())).map(String::from)
    })
}

/// The question is still open, but Claude Code draws it in a way not known here (issue #53: after an update every
/// answer said "changed", though nothing had).
fn unread_drawing(log: Option<&Path>) -> Done {
    let who = claude_version(log).map_or("This Claude Code version".to_string(), |v| format!("Claude Code {v}"));
    Done::new(
        "unread_drawing",
        Some(&format!("{who} draws questions in a way Flockbook cannot read yet. Nothing was sent. Answer in the terminal.")),
    )
    .no_keys()
}

pub fn answer<S: PaneScreen + ?Sized>(pane: &Pane, screen: &S, log: Option<&Path>, request: &str, answers: &[QuestionAnswer]) -> Done {
    let Some(Current::Question(mut q)) = current(pane, screen, log) else {
        return Done::new("changed", Some("the question on screen is not the one shown")).no_keys();
    };
    if q.tool_use_id != request {
        return Done::new("changed", Some("the question on screen is not the one shown")).no_keys();
    }
    let g = gate(pane);
    let r = (|| -> Result<Option<Done>, HerdrError> {
        if q.unread() > 0 {
            match question::load_all_questions(screen, &pane.id, Some(&g), Some(&q))? {
                Some(all) => q = all,
                None => return Ok(Some(Done::new("changed", Some("the question went away")))),
            }
        }
        if answers.len() != q.questions.len() {
            return Ok(Some(Done::new("failed", Some(&format!("{} answers for {} questions", answers.len(), q.questions.len())))));
        }
        question::answer_question(screen, &pane.id, &q, answers, Some(&g))?;
        Ok(None)
    })();
    match r {
        Ok(Some(d)) => d,
        Ok(None) => Done::new("sent", None),
        Err(e @ (HerdrError::KeyGateStop | HerdrError::ScreenStop { .. })) => answer_stop(pane, &e),
        Err(HerdrError::Question(QuestionFailure::NotOnScreen)) => {
            // Only for the log's question (`answer_question` errs so before any key). Read again after a pause, so a
            // picker still being drawn is not taken for a new drawing.
            screen.pause(300);
            if !request.starts_with("screen-") && screen.visible_text(&pane.id).is_ok_and(|s| question::drawn_unread(&q, &s)) {
                return unread_drawing(log);
            }
            Done::new("changed", Some("the question is not on screen"))
        }
        Err(e) => Done::new("failed", Some(&e.to_string())),
    }
}

/// The composer: the text, with each file in `files` named in it. `was`: the locate cache entry this terminal had
/// before the send looked its log up again. `over`: Send anyway over Claude Code's lone "/word" suggestion
/// (`clear_suggestion`); after every check above it, so another agent or conversation still gets nothing.
#[allow(clippy::too_many_arguments)]
pub fn send(pane: &Pane, client: &HcClient, text: &str, files: &[String], log: Option<&Path>, expect_kind: Option<&str>, expect_path: Option<&str>, was: Option<&crate::locate::Entry>, over: Option<&str>) -> Done {
    // The agent the owner was reading: another agent, or a new conversation, in this terminal now gets nothing.
    if let Some(k) = expect_kind {
        if Some(k) != pane.agent.as_ref().map(|a| a.kind.as_str()) {
            return agent_changed();
        }
    }
    if let Some(p) = expect_path {
        if Some(p.to_string()) != log.map(|l| l.to_string_lossy().into_owned()) {
            // The same agent process wrote the log the chat showed (`/clear`, `/resume`), and a log was found now: a new
            // conversation. Still nothing is sent: the text was written for the conversation the chat showed.
            let kind = pane.agent.as_ref().map(|a| a.kind.as_str()).unwrap_or("");
            if log.is_some() && was.is_some_and(|w| crate::locate::same_agent(w, pane, kind, p)) {
                return new_conversation();
            }
            return Done::new("changed", Some("another agent or conversation is in this pane now; nothing was sent"));
        }
    }
    // A screen command sent bare ("/model"): the chat cannot show its screen, so it is not sent (the mod checks too;
    // this covers the phone page and other callers). With files the text is not bare.
    if files.is_empty() {
        if let Some(note) = pane.agent.as_ref().and_then(|a| crate::commands::opens_screen(&a.kind, text, std::env::var_os("HOME").map(std::path::PathBuf::from).as_deref())) {
            return Done::new("opens_screen", Some(&note));
        }
    }
    if !keygate::passes(client, Some(&gate(pane)), &pane.id, None, None) {
        return refused(pane);
    }
    // The text would go after what is in the agent's box ("/" + "/status" = "//status"). A box not found, an agent
    // not read, or no screen: it goes as before.
    let kind = pane.agent.as_ref().map(|a| a.kind.as_str()).unwrap_or("");
    if let Some(word) = over.filter(|_| kind == "claude") {
        let passes = || keygate::passes(client, Some(&gate(pane)), &pane.id, None, None);
        match clear_suggestion(client, &pane.id, word, &passes) {
            Over::NotShown => {}
            Over::Refused => return refused(pane),
            Over::Stuck => return Done::new("box_not_empty", Some(BOX_STILL_FULL)),
            // The box still shows the dim word: the text is pasted over it (as with a dim suggestion below).
            Over::Cleared => return if passes() { deliver(client, pane, text, files) } else { refused(pane) },
        }
    }
    let suggests = kind == "claude" && claude_suggests(std::env::var_os("HOME").map(std::path::PathBuf::from).as_deref());
    if let Ok(screen) = client.visible_text(&pane.id) {
        if crate::queue::box_has_text(kind, &screen, suggests) == Some(true) {
            if !(suggests && dim_suggestion(client, &pane.id, &screen)) {
                return box_not_empty();
            }
            // The look took up to LOOK_LIMIT: another agent may have come in meanwhile. Gate again before typing.
            if !keygate::passes(client, Some(&gate(pane)), &pane.id, None, None) {
                return refused(pane);
            }
        }
    }
    deliver(client, pane, text, files)
}

/// Types the text (with its files) into the pane and presses Enter.
fn deliver(client: &HcClient, pane: &Pane, text: &str, files: &[String]) -> Done {
    let r = if files.is_empty() { client.deliver(text, &pane.id) } else { client.deliver_files(text, &pane.id, files) };
    match r {
        DeliveryOutcome::Sent => Done::new("sent", None),
        DeliveryOutcome::Unconfirmed => Done::new("unconfirmed", Some("no answer in time; the text may still arrive")),
        DeliveryOutcome::Failed => Done::new("failed", Some("herdr-core did not take the text")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn hooked(questions: Value) -> QuestionRequest {
        let mut q = question::claude("toolu_R", json!({ "questions": questions }).as_object().unwrap()).unwrap();
        q.headers = vec![];
        q
    }
    fn two(a: &str, b: &str) -> QuestionRequest {
        hooked(json!([{"question":"First?","header":"One","multiSelect":true,"options":[{"label":a,"description":""},{"label":b,"description":""}]},
            {"question":"Second?","header":"Two","multiSelect":false,"options":[{"label":"C","description":""},{"label":"D","description":""}]}]))
    }
    fn own(text: &str) -> Vec<QuestionAnswer> {
        vec![QuestionAnswer { picks: vec![], other: Some(text.into()) }, QuestionAnswer::default()]
    }

    // Send anyway from another machine (report 11-14): the helper where the terminal runs clears Claude's dim
    // suggestion line itself, then the text goes.
    mod over_suggestion {
        use super::super::{clear_suggestion, Over};
        use herdr_core::fake::FakeScreen;
        const RULE: &str = "────────────────────────────────────────";
        fn claude(row: &str) -> String {
            format!("● Done.\n\n{RULE}\n{row}\n{RULE}\n  ~/proj  ⎇main\n")
        }
        fn run(screens: Vec<&str>, word: &str, gate: bool) -> (Over, Vec<String>) {
            let s = FakeScreen::with_panes(vec![], screens);
            let o = clear_suggestion(&s, "hc:t1", word, &|| gate);
            (o, s.sent())
        }
        const CLEAR: [&str; 2] = ["ctrl+e", "ctrl+u"];

        #[test]
        fn clears_then_lets_the_text_go() {
            let (dim, empty) = (claude("❯\u{a0}/handoff"), claude("❯\u{a0}"));
            assert_eq!(run(vec![&dim, &dim], "/handoff", true), (Over::Cleared, CLEAR.map(String::from).to_vec()), "dim: stays, one row");
            assert_eq!(run(vec![&dim, &empty], "/handoff", true), (Over::Cleared, CLEAR.map(String::from).to_vec()), "typed: gone");
        }

        #[test]
        fn nothing_pressed_unless_the_box_shows_that_word() {
            let other = claude("❯\u{a0}/compact");
            assert_eq!(run(vec![&other], "/handoff", true), (Over::NotShown, vec![]), "another word");
            let text = claude("❯\u{a0}hello");
            assert_eq!(run(vec![&text], "/handoff", true), (Over::NotShown, vec![]), "typed text");
            let listed = format!("  /handoff      Write a hand-off\n{RULE}\n❯\u{a0}/handoff\n{RULE}\n");
            assert_eq!(run(vec![&listed], "/handoff", true), (Over::NotShown, vec![]), "a command list above: typed");
            assert_eq!(run(vec!["no box"], "/handoff", true), (Over::NotShown, vec![]));
        }

        #[test]
        fn the_gate_comes_first() {
            let dim = claude("❯\u{a0}/handoff");
            assert_eq!(run(vec![&dim], "/handoff", false), (Over::Refused, vec![]));
        }

        #[test]
        fn a_box_left_with_rows_sends_nothing() {
            let (dim, two) = (claude("❯\u{a0}/handoff"), claude("❯\u{a0}\n  second line"));
            assert_eq!(run(vec![&dim, &two], "/handoff", true).0, Over::Stuck);
            let s = FakeScreen::with_panes(vec![], vec![&dim, &dim]);
            *s.key_error.borrow_mut() = Some(herdr_core::HerdrError::Protocol("keys failed".into()));
            assert_eq!(clear_suggestion(&s, "hc:t1", "/handoff", &|| true), Over::Stuck, "the keys failed");
            let s = FakeScreen::with_panes(vec![], vec![&dim, &dim]);
            *s.fail_reads.borrow_mut() = 0;
            let o = clear_suggestion(&s, "hc:t1", "/handoff", &|| {
                *s.fail_reads.borrow_mut() = 1; // the read after the keys fails
                true
            });
            assert_eq!(o, Over::Stuck, "the read after the clear failed");
        }
    }

    // Wiring of the claim path in `approve` / `card_with`: `from_log` (is the card's id the log's request id) and
    // `confirm` (the key was typed). The claim logic itself is tested in tests/claim.rs; these fail when a call site
    // stops passing them. Known gap, left alone: two parallel identical tool calls (one log id each, one box).
    mod claim_wiring {
        use super::super::*;
        use herdr_core::fake::{hc_pane, FakeScreen};
        use std::path::PathBuf;

        fn log_line(call: &str, cmd: &str) -> String {
            format!(r#"{{"type":"assistant","uuid":"u-{call}","timestamp":"2026-11-03T01:40:00.000Z","message":{{"role":"assistant","content":[{{"type":"tool_use","id":"{call}","name":"Bash","input":{{"command":"{cmd}"}}}}]}}}}"#)
        }
        fn log(dir: &Path, name: &str, call: &str, cmd: &str) -> PathBuf {
            let p = dir.join(name);
            std::fs::write(&p, log_line(call, cmd) + "\n").unwrap();
            p
        }
        fn box_of(cmd: &str) -> String {
            format!("✻ Working… 3s\n────────────────────\n Bash command\n Run it\n╌╌╌╌╌╌╌╌╌╌\n {cmd}\n╌╌╌╌╌╌╌╌╌╌\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel")
        }
        fn setup(cmd: &str) -> (Pane, FakeScreen, tempfile::TempDir) {
            let pane = hc_pane("t1", "claude", AgentStatus::Blocked);
            let mut screen = FakeScreen::with_panes(vec![pane.clone()], vec![&box_of(cmd)]);
            screen.advance_on_key = false; // the box stays drawn after the key, as before the agent moves on
            (pane, screen, tempfile::tempdir().unwrap())
        }
        fn presses(s: &FakeScreen) -> usize {
            s.sent().iter().filter(|k| k.starts_with("respond:")).count()
        }

        // Catches: `confirm` dropped or `from_log` passed as false in `approve`: the agent's identical second ask (a new
        // request id) then shows "answered" for 60 s and its Allow is refused, so the person cannot approve it.
        #[test]
        fn a_new_log_id_after_a_typed_key_is_a_new_prompt() {
            let (pane, screen, tmp) = setup("ls");
            let cache = tmp.path().join("cache.json");
            let c = Some(cache.as_path());
            let first = log(tmp.path(), "a.jsonl", "toolu_A", "ls");
            assert_eq!(card(&pane, &screen, Some(&first), false, c).request.as_deref(), Some("toolu_A"));
            assert_eq!(approve(&pane, &screen, Some(&first), "toolu_A", true, c).result, "sent");
            assert_eq!(card(&pane, &screen, Some(&first), false, c).answered, Some(true), "same id, box still drawn: answered");
            let second = log(tmp.path(), "b.jsonl", "toolu_B", "ls");
            let next = card(&pane, &screen, Some(&second), false, c);
            assert_eq!((next.request.as_deref(), next.answered), (Some("toolu_B"), None), "new log id, same command: not answered");
            // `seen` must be told the box's id is a log id: the answered claim then goes when the next one shows, so the
            // old id is not "answered" any more.
            assert_eq!(card(&pane, &screen, Some(&first), false, c).answered, None, "the first prompt's claim went when the next showed");
            assert_eq!(approve(&pane, &screen, Some(&second), "toolu_B", true, c).result, "sent");
            assert_eq!(presses(&screen), 2);
        }

        // Catches: `from_log` computed as "a pending call exists" instead of "its id is the card's": a box the log did not
        // name yet (screen id) would be treated as a log claim, and the next identical ask could be answered while the
        // first key is still unconfirmed to the log.
        #[test]
        fn a_screen_id_claim_blocks_the_log_id_that_catches_up() {
            let (pane, screen, tmp) = setup("rm -rf build");
            let cache = tmp.path().join("cache.json");
            let c = Some(cache.as_path());
            let lagging = log(tmp.path(), "a.jsonl", "toolu_A", "ls -la"); // names the call before; the box is another
            let id = card(&pane, &screen, Some(&lagging), false, c).request.unwrap();
            assert!(id.starts_with("screen-"), "the lagging log's id is not the card's ({id})");
            assert_eq!(approve(&pane, &screen, Some(&lagging), &id, true, c).result, "sent");
            let caught_up = log(tmp.path(), "b.jsonl", "toolu_B", "rm -rf build");
            let shown = card(&pane, &screen, Some(&caught_up), false, c);
            assert_eq!((shown.request.as_deref(), shown.answered), (Some("toolu_B"), Some(true)), "the same box, now named by the log: still answered");
            assert_eq!(approve(&pane, &screen, Some(&caught_up), "toolu_B", true, c).result, "answered");
            assert_eq!(presses(&screen), 1, "one key for this box");
        }

        // Catches: `confirm` called on a timed-out key (or `hold` dropped): hc may still deliver that key, and an
        // identical new request would then be answered by it.
        #[test]
        fn a_key_that_timed_out_keeps_blocking_the_next_log_id() {
            let (pane, screen, tmp) = setup("ls");
            let cache = tmp.path().join("cache.json");
            let c = Some(cache.as_path());
            let first = log(tmp.path(), "a.jsonl", "toolu_A", "ls");
            *screen.key_error.borrow_mut() = Some(HerdrError::Timeout("keys".into()));
            let held = approve(&pane, &screen, Some(&first), "toolu_A", true, c);
            assert_eq!(held.result, "unconfirmed");
            let second = log(tmp.path(), "b.jsonl", "toolu_B", "ls");
            let next = card(&pane, &screen, Some(&second), false, c);
            assert_eq!((next.request.as_deref(), next.answered), (Some("toolu_B"), Some(true)), "a held key still blocks");
            assert_eq!(approve(&pane, &screen, Some(&second), "toolu_B", true, c).result, "answered");
            assert_eq!(presses(&screen), 1);
        }
    }

    // Issue #11, item 4: the card says so before Send, with the rule `answer` refuses with.
    #[test]
    fn review_note_before_send() {
        assert_eq!(review_note(&two("x, y", "z"), &[]).as_deref(), Some(REVIEW_LABELS), "a comma label: blocked from the start");
        assert_eq!(review_note(&two("A B", "AB"), &own("fine")).as_deref(), Some(REVIEW_LABELS), "labels first, whatever is typed");
        assert_eq!(review_note(&two("A", "B"), &[]), None, "clean labels: Send stays on");
        assert_eq!(review_note(&two("A", "B"), &own("x, y")).as_deref(), Some(REVIEW_OWN), "own answer with a comma");
        assert_eq!(review_note(&two("A", "B"), &own("  B ")).as_deref(), Some(REVIEW_OWN), "own answer alike an option");
        assert_eq!(review_note(&two("A", "B"), &own("olive")), None, "a clean own answer");
        // It is the answer's refusal: the same answers, the same verdict.
        for (q, a) in [(two("x, y", "z"), vec![]), (two("A", "B"), own("x, y")), (two("A", "B"), own("olive"))] {
            assert_eq!(review_note(&q, &a).is_some(), question::review_blocked(&q, &a));
        }
        let mut unread = two("x, y", "z");
        unread.headers = vec!["One".into(), "Two".into(), "Three".into()];
        assert_eq!(review_note(&unread, &[]), None, "questions unread: answer reads them first");
    }
}
