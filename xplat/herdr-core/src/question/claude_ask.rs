//! Claude Code 2.1.357 draws its question picker anew: "Ask · Header" (several questions: "Ask  A ✔   B   Submit")
//! under the rule, rows two columns further in, "Type something else" for the person's own answer, "Next" for Submit
//! when more follows, no "Chat about this", and another key line. The keys act as before, but for one: a single
//! multi-choice question has no review screen (Tab goes to Submit, Enter there sends).
//!
//! `classic` writes such a screen in the drawing of the versions before it, so `claude_exact` and `claude_parse` read
//! both. Only the known marks at their known places are rewritten and every text is carried over as it is, so those
//! exact checks still decide; a screen with anything unknown is not rewritten and refuses. The review screen names
//! the headers and not the questions, so it has its own exact check here.

use super::*;

re!(ask_key_re, r"^↑/↓ to navigate · (?:←/→ to switch · )?(?:enter|space) to [a-z]+ · (?:ctrl\+g to edit in [^·]+ · )?esc to cancel$");
re!(ask_row_re, r"^(?:❯ |  )(\d+)\. (\[[ ✔]\] )?(.*)$");
re!(ask_submit_re, r"^(❯| )\s+(?:Submit|Next)\s*$");
re!(ask_gap_re, r"\s{2,}");

/// The empty own-answer row.
pub(crate) const ASK_OTHER: &str = "Type something else";
/// In the key line's place while the terminal's message box has text: the picker waits, keys go to that text.
const ASK_DRAFT: &str = "Send or clear your message to answer";
const CLASSIC_RULE: &str = "────────────────────";

struct Ask<'a> {
    /// The tabs, each with its "answered" mark; `several`: drawn as tabs.
    tabs: Vec<(String, bool)>,
    several: bool,
    /// The lines between the header and the key line, without the picker's two-column margin.
    body: Vec<&'a str>,
}

/// The last picker header (a line right under a full-width rule): its line, and its text after "Ask".
fn head<'a>(lines: &[&'a str]) -> Option<(usize, &'a str)> {
    let rule = |l: &str| l.starts_with("───") && trim_ws(l).chars().all(|c| c == '─');
    (1..lines.len()).rev().find_map(|i| lines[i].strip_prefix("  Ask ").filter(|_| rule(lines[i - 1])).map(|rest| (i, rest)))
}

fn read(screen: &str) -> Option<Ask<'_>> {
    let all: Vec<&str> = screen.split('\n').collect();
    let lines = above_name_rule(&all);
    let foot = lines.iter().rposition(|l| !trim_ws(l).is_empty())?;
    if !ask_key_re().is_match(&spacing_aside(lines[foot])) {
        return None;
    }
    let (at, rest) = head(&lines[..foot])?;
    let (tabs, several) = if let Some(one) = rest.strip_prefix("· ") {
        (vec![(trim_ws(one).to_string(), false)], false)
    } else {
        let mut t: Vec<&str> = ask_gap_re().split(trim_ws(rest)).collect();
        if t.pop() != Some("Submit") || t.is_empty() {
            return None;
        }
        (t.into_iter().map(|h| h.strip_suffix(" ✔").map_or((h.to_string(), false), |h| (h.to_string(), true))).collect(), true)
    };
    let body = lines[at + 1..foot]
        .iter()
        .map(|l| if trim_ws(l).is_empty() { Some("") } else { l.strip_prefix("  ") })
        .collect::<Option<Vec<&str>>>()?;
    Some(Ask { tabs, several, body })
}

/// The review's lines above its two rows; None when `a` shows a question.
fn review<'b, 'a>(a: &'b Ask<'a>) -> Option<&'b [&'a str]> {
    let mut text = (0..a.body.len()).rev().filter(|&i| !a.body[i].is_empty());
    let (cancel, submit) = (text.next()?, text.next()?);
    let rows = (trim_ws_end(a.body[submit]), trim_ws_end(a.body[cancel]));
    let shown = matches!(rows, ("❯ 1. Submit answers", "  2. Cancel") | ("  1. Submit answers", "❯ 2. Cancel"));
    (a.several && shown).then(|| &a.body[..submit])
}

fn trim_ws_end(l: &str) -> &str {
    l.trim_end_matches([' ', '\t'])
}

/// The screen is this version's picker, a question or the review.
pub(crate) fn is_ask(screen: &str) -> bool {
    read(screen).is_some()
}

/// The picker is open, but it waits for the text in the terminal's message box.
pub(crate) fn ask_waits_for_draft(screen: &str) -> bool {
    let lines: Vec<&str> = screen.split('\n').collect();
    head(&lines).is_some_and(|(at, _)| lines[at..].iter().any(|l| trim_ws(l).starts_with(ASK_DRAFT)))
}

/// The screen in the drawing `claude_exact`, `claude_parse` and `picker_region` read; None when it is not this
/// version's picker (they then read it as it is).
pub(crate) fn classic(screen: &str) -> Option<String> {
    let a = read(screen)?;
    let bar = |tabbed: bool| {
        let tabs: Vec<String> = a.tabs.iter().map(|(h, done)| format!("{} {h}", if *done { "☒" } else { "☐" })).collect();
        if tabbed { format!("←  {}  ✔ Submit  →", tabs.join("  ")) } else { format!(" {}", tabs.join("  ")) }
    };
    if review(&a).is_some() {
        return Some(format!("{CLASSIC_RULE}\n{}\n\nReview your answers\n\n{}", bar(true), a.body.join("\n")));
    }
    // The last numbered line is the own-answer row; with a box (multi-choice), Submit or Next is the last line.
    let last = a.body.iter().rposition(|l| ask_row_re().is_match(l))?;
    let row = ask_row_re().captures(a.body[last])?;
    let (number, multi) = (row[1].parse::<usize>().ok()?, row.get(2).is_some());
    let mut body: Vec<String> = a.body.iter().map(|l| l.to_string()).collect();
    if trim_ws_end(&row[3]) == ASK_OTHER {
        let kept = a.body[last].len() - row[3].len();
        body[last] = format!("{}{}", &a.body[last][..kept], if multi { "Type something" } else { "Type something." });
    }
    if multi {
        let end = a.body.iter().rposition(|l| !l.is_empty())?;
        let m = ask_submit_re().captures(a.body[end]).filter(|_| end > last)?;
        body[end] = format!("{}    Submit", &m[1]);
    }
    Some(format!(
        "{CLASSIC_RULE}\n{}\n{}\n{CLASSIC_RULE}\n  {}. Chat about this\n\n{}",
        bar(a.several || multi),
        body.join("\n"),
        number + 1,
        CLAUDE_KEY_LINES[0]
    ))
}

/// The review of `q` with `answers`, exactly: the request's headers in the tabs, then per question a line that starts
/// "Header:" with the answer after it, then the two rows. None when the screen is not this version's review.
pub(crate) fn ask_review_exact(q: &QuestionRequest, answers: &[QuestionAnswer], screen: &str) -> Option<bool> {
    let a = read(screen)?;
    let text = review(&a)?;
    let same_tabs = a.tabs.len() == q.questions.len() && a.tabs.iter().zip(&q.questions).all(|((h, _), k)| bare(h) == bare(&k.header));
    if !same_tabs || answers.len() != q.questions.len() || review_ambiguous(q, answers) {
        return Some(false);
    }
    // Whitespace dropped (wrapping does not count), with where each line starts.
    let (mut shown, mut starts) = (String::new(), BTreeSet::new());
    for l in text {
        starts.insert(shown.len());
        shown.push_str(&bare(l));
    }
    let mut at = 0;
    for (k, x) in q.questions.iter().zip(answers) {
        let name = format!("{}:", bare(&k.header));
        if !(starts.contains(&at) && shown[at..].starts_with(&name)) || x.picks.iter().any(|&p| p >= k.options.len()) {
            return Some(false);
        }
        at += name.len();
        for (j, alts) in review_parts(k, x).iter().enumerate() {
            if j > 0 {
                if !shown[at..].starts_with(',') {
                    return Some(false);
                }
                at += 1;
            }
            let Some(fit) = alts.iter().find(|s| shown[at..].starts_with(s.as_str())) else { return Some(false) };
            at += fit.len();
        }
    }
    Some(at == shown.len())
}
