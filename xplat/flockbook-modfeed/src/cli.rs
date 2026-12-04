//! The commands; returns the whole answer as text.
//!
//!   flockbook-modfeed version
//!   flockbook-modfeed feed   --terminal <addr> [--cursor <c>] [--cache <file>]
//!   flockbook-modfeed feed   --terminal <addr> --before <start> --path <log>   (older rows; no cache change)
//!   flockbook-modfeed status --terminal <addr> [--cache <file>]
//!   flockbook-modfeed card   --terminal <addr> [--all] [--answers <json>] [--cache <file>]   (--all: load every question; sends keys;
//!                            --answers: the answers so far, for the `blocked` line)
//!   flockbook-modfeed approve --terminal <addr> --request <id> --allow|--deny [--cache <file>]
//!   flockbook-modfeed answer --terminal <addr> --request <id> --answers <json> [--cache <file>]
//!   flockbook-modfeed queue  --terminal <addr> [--cache <file>]   (the agent's own queue: one `queued` line; read only)
//!   flockbook-modfeed paste-image --dir <folder>   (copied files, else the clipboard's image as a PNG there; path null when none)
//!   flockbook-modfeed send   --terminal <addr> [--over-suggestion </word>] --text <s> [--file <path>]... [--expect-kind <k>] [--expect-path <log>]
//!                            (--over-suggestion: Send anyway; the box's line is cleared first when it shows only that /word)
//!   flockbook-modfeed helper install --machine <m> --sha256 <hex>   (the helper on another machine; after the user's yes)
//!   flockbook-modfeed helper remove --machine <m>
//!   flockbook-modfeed usage [--machine <m>]   (the weekly limit left per account: `usage` lines; read only; --machine: the helper there)
//!   flockbook-modfeed awake  --for <secs> | --release | --status   (keep this computer from idle sleep: one detached holder for <secs>, replaced on renewal; an `awake` line)
//!   flockbook-modfeed update-check --home <herdr-app home> [--dismiss <version>]   (a newer release? once a day)
//!
//! Every command takes `--home <herdr-app home>` (the mod passes it): its flockbook/config.json has the
//! settings the helper follows. Without it, the folder this helper is in when that is <home>/flockbook/bin.
//!
//! A terminal `m/tN` on another machine: the command runs there, in the helper there (`remote`). Rust only.

use crate::protocol::{JsonLines, ABILITIES, PROTOCOL_VERSION, SIDECAR_VERSION};
use crate::{awake, cards, config, feed, keylock, locate, paste, phone, queue, reenter, remote, status, update, usage};
use herdr_core::hc::{HcClient, HcSession};
use herdr_core::PaneScreen;
use herdr_core::resolver::SessionResolver;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

struct Run {
    t0: Instant,
    out: JsonLines,
}

impl Run {
    fn finish(mut self, ok: bool) -> String {
        let ms = self.t0.elapsed().as_millis() as i64;
        self.out.emit_value(json!({"type": "end", "ok": ok, "ms": ms}));
        self.out.text()
    }
    fn fail(mut self, code: &str, message: &str) -> String {
        self.out.emit_value(json!({"type": "error", "code": code, "message": message}));
        self.finish(false)
    }
    /// An error line of `reenter` before any key (A14): it says so, so the mod does not read a missing `keys` as "maybe".
    fn fail_none(mut self, code: &str, message: &str) -> String {
        self.out.emit_value(json!({"type": "error", "code": code, "message": message, "keys": "none"}));
        self.finish(false)
    }
}

pub fn run(argv: &[String]) -> String {
    let cmd = argv.first().cloned().unwrap_or_default();
    let args: Vec<String> = argv.iter().skip(1).cloned().collect();
    let opt = |name: &str| -> Option<String> {
        let i = args.iter().position(|a| a == name)?;
        args.get(i + 1).cloned()
    };
    let has = |name: &str| args.iter().any(|a| a == name);
    // The mod puts --home last; the last one counts, so a text that says "--home" is not taken for it.
    let home = || args.iter().rposition(|a| a == "--home").and_then(|i| args.get(i + 1).cloned());
    let mut r = Run { t0: Instant::now(), out: JsonLines::new() };
    r.out.emit_value(json!({"type": "header", "protocol": PROTOCOL_VERSION, "sidecar": SIDECAR_VERSION, "cmd": cmd, "abilities": ABILITIES}));
    match cmd.as_str() {
        "version" => {
            // The commands, then what this build can do beyond them (review P3: from ABILITIES, so a new one is listed).
            let mut commands: Vec<&str> = vec!["version", "feed", "status", "card", "approve", "answer", "send", "paste-image", "helper", "update-check", "queue", "phone", "commands", "parked", "usage", "awake", "reenter"];
            // `reenter` is both a command and an ability: listed once.
            let extra: Vec<&str> = ABILITIES.iter().copied().filter(|a| !commands.contains(a)).collect();
            commands.extend(extra);
            r.out.emit_value(json!({"type": "version", "commands": commands, "release": update::release()}));
            r.finish(true)
        }
        "parked" => {
            // The Claude tabs whose conversation went on in Claude Code's background service, with the job's status.
            let session = HcSession::resolve_env();
            if !session.is_available() {
                return r.fail("no-core", "herdr-core is not running");
            }
            let client = HcClient::new(session, 8, 22);
            let mut ws = match client.snapshot() {
                Ok(ws) => ws,
                Err(e) => return r.fail("core", &format!("herdr-core: {e}")),
            };
            let list = crate::parked::promote(&mut ws, &client);
            r.out.emit_value(crate::parked::line(&list));
            r.finish(true)
        }
        "paste-image" => {
            let Some(dir) = opt("--dir") else { return r.fail("usage", "paste-image needs --dir <folder>") };
            let png = match paste::clipboard() {
                paste::Clip::Files(paths) => {
                    // Finder or a file manager: attach these. `image` stays for a mod that reads only that line.
                    r.out.emit_value(json!({"type": "files", "paths": paths}));
                    r.out.emit_value(json!({"type": "image", "path": null}));
                    return r.finish(true);
                }
                paste::Clip::Image(png) => png,
                paste::Clip::Nothing => {
                    r.out.emit_value(json!({"type": "image", "path": null}));
                    return r.finish(true);
                }
            };
            match paste::save(&png, Path::new(&dir), SystemTime::now()) {
                Ok(p) => {
                    r.out.emit_value(json!({"type": "image", "path": p}));
                    r.finish(true)
                }
                Err(e) => r.fail("write", &format!("cannot save the image: {e}")),
            }
        }
        "usage" => {
            // The weekly limit left per account, from files only. On another machine: the helper there reads its own.
            if let Some(machine) = opt("--machine") {
                if machine.is_empty() || machine.starts_with('-') {
                    return r.fail("usage", "usage --machine needs a machine name");
                }
                if config::load(config::dir(home().as_deref()).as_deref()).remote_never {
                    return r.fail("remote-off", config::REMOTE_OFF);
                }
                let session = HcSession::resolve_env();
                if !session.is_available() {
                    return r.fail("no-core", "herdr-core is not running");
                }
                let client = HcClient::new(session, 8, 22);
                let cache = opt("--cache").map(PathBuf::from);
                return remote::forward(&client, &cmd, &[], &machine, "", cache.as_deref(), None);
            }
            let dir = config::dir(home().as_deref());
            for line in usage::lines(&herdr_core::hc::session::process_env(), dir.as_deref(), usage::today()) {
                r.out.emit_value(line);
            }
            r.finish(true)
        }
        "awake" => {
            // Keeps this computer from idle sleep (awake.rs): the mod asks for 3 minutes every minute while agents work.
            let for_secs = opt("--for");
            let modes = [for_secs.is_some(), has("--release"), has("--status")].iter().filter(|m| **m).count();
            let secs = match for_secs.as_deref().map(str::parse::<u64>) {
                Some(Ok(n)) if (1..=awake::MAX_SECS).contains(&n) => Some(n),
                Some(_) => return r.fail("usage", &format!("awake --for needs a number of seconds, 1 to {}", awake::MAX_SECS)),
                None => None,
            };
            if modes != 1 {
                return r.fail("usage", "awake needs one of --for <secs>, --release, --status");
            }
            if !awake::supported() {
                r.out.emit_value(awake::unsupported());
                return r.finish(true);
            }
            let Some(dir) = config::dir(home().as_deref()) else { return r.fail("no-home", "awake needs --home <herdr-app home>") };
            if let Some(secs) = secs {
                match awake::hold(&dir, secs) {
                    Ok(line) => r.out.emit_value(line),
                    Err(e) => return r.fail("awake", &e),
                }
            } else if has("--release") {
                r.out.emit_value(awake::release(&dir));
            } else {
                r.out.emit_value(awake::status(&dir));
            }
            r.finish(true)
        }
        "awake-hold" => {
            // The holder itself on Windows (awake.rs); started by `awake --for`, not by a person or the mod.
            match (args.first().and_then(|s| s.parse::<u64>().ok()), args.get(1), args.get(2)) {
                (Some(secs), Some(record), Some(token)) if awake::supported() => {
                    awake::hold_here(secs.min(awake::MAX_SECS), Path::new(record), token);
                    r.finish(true)
                }
                _ => r.fail("usage", "awake-hold <secs> <record file> <token> (Windows)"),
            }
        }
        "update-check" => {
            let dir = config::dir(home().as_deref());
            let now = SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            r.out.emit_value(update::check(dir.as_deref(), now, opt("--dismiss").as_deref()));
            r.finish(true)
        }
        "phone" => {
            let dir = config::dir(home().as_deref());
            let cfg = config::load(dir.as_deref());
            let env = phone::Env::from_process();
            let done = match args.first().map(String::as_str) {
                Some("status") => Ok(()),
                Some("on") => phone::on(&env, &cfg),
                Some("off") => phone::off(&env),
                _ => return r.fail("usage", "phone needs status, on or off"),
            };
            r.out.emit_value(phone::status(&env, &cfg, dir.as_deref()));
            match done {
                Ok(()) => r.finish(true),
                Err((code, message)) => r.fail(code, &message),
            }
        }
        "helper" => {
            let (Some(what), Some(machine)) = (args.first().cloned(), opt("--machine")) else {
                return r.fail("usage", "helper needs install or remove, and --machine <m>");
            };
            if config::load(config::dir(home().as_deref()).as_deref()).remote_never {
                return r.fail("remote-off", config::REMOTE_OFF);
            }
            let session = HcSession::resolve_env();
            if !session.is_available() {
                return r.fail("no-core", "herdr-core is not running");
            }
            let client = HcClient::new(session, 8, 22);
            let cache = opt("--cache").map(PathBuf::from);
            let done = match (what.as_str(), opt("--sha256")) {
                ("install", Some(sha)) => remote::install(&client, &mut r.out, &machine, &sha, cache.as_deref()),
                ("remove", _) => remote::remove(&client, &mut r.out, &machine, cache.as_deref()),
                _ => return r.fail("usage", "helper install needs --sha256 <hex> (the one the user said yes to)"),
            };
            match done {
                Ok(()) => r.finish(true),
                Err((code, message)) => r.fail(code, &message),
            }
        }
        "reenter" => {
            // Read like `send`: options only before `--text` (each by its first position), the text the value right
            // after the first `--text` (it may say anything, even `--home`), `--home` by its last position (the mod
            // appends it last). Every error line says `keys: "none"`: nothing is typed before the `/clear` send.
            let text_at = args.iter().position(|a| a == "--text");
            let before = &args[..text_at.unwrap_or(args.len())];
            let first = |name: &str| before.iter().position(|a| a == name).and_then(|i| before.get(i + 1)).cloned();
            let (Some(terminal), Some(expect_path), Some(text)) = (first("--terminal"), first("--expect-path"), text_at.and_then(|i| args.get(i + 1)).cloned()) else {
                return r.fail_none("usage", "reenter needs --terminal <addr>, --expect-path <log> and --text <prompt>");
            };
            // A value that starts with `-` would be read as an option on another machine: refused everywhere.
            if before.iter().skip(1).step_by(2).any(|v| v.starts_with('-') || v.is_empty()) {
                return r.fail_none("usage", "reenter: a value before --text cannot be empty or start with '-'");
            }
            // The whole run's limit: 27 s of the mod's 30 s exec (3 s kept for the answer), or what `--budget-ms` gives.
            let budget = match first("--budget-ms") {
                None => Duration::from_secs(27),
                Some(n) => match n.parse::<u64>() {
                    // An hour is far past the mod's 30 s exec; a value this large is a typo, and one near u64::MAX could
                    // overflow the clock addition below.
                    Ok(ms) if (1..=3_600_000).contains(&ms) => Duration::from_millis(ms),
                    _ => return r.fail_none("usage", "reenter --budget-ms needs a number of milliseconds from 1 to 3600000"),
                },
            };
            let Some(deadline) = r.t0.checked_add(budget) else {
                return r.fail_none("usage", "reenter --budget-ms is too large");
            };
            let cache_path = first("--cache").map(PathBuf::from);
            match reenter_run(&terminal, &expect_path, &text, cache_path.as_deref(), home().as_deref(), deadline) {
                // Another machine: the lines of the helper there (its own `end` too), as they are.
                Reentered::Forwarded(lines) => lines,
                Reentered::Done(a) => {
                    r.out.emit(&a);
                    r.finish(true)
                }
                Reentered::Error(code, message) => r.fail_none(code, &message),
            }
        }
        "feed" | "status" | "card" | "approve" | "answer" | "send" | "queue" | "commands" => {
            let Some(terminal) = opt("--terminal") else { return r.fail("usage", &format!("{cmd} needs --terminal <addr>")) };
            let cache_path = opt("--cache").map(PathBuf::from);
            let cache_url = cache_path.as_deref();
            // Another machine, and the person chose Never: nothing runs there, not even a look.
            if matches!(remote::split(&terminal), Ok(Some(_))) && config::load(config::dir(home().as_deref()).as_deref()).remote_never {
                return r.fail("remote-off", config::REMOTE_OFF);
            }
            let session = HcSession::resolve_env();
            if !session.is_available() {
                return r.fail("no-core", "herdr-core is not running");
            }
            match remote::split(&terminal) {
                Err(()) => return r.fail("bad_terminal", &format!("not a terminal address: {terminal}")),
                // On another machine: the helper there answers, and its lines go back as they are.
                // exec gives the sidecar 30 s; a send that waits longer reports `unconfirmed`.
                Ok(Some((machine, there))) => {
                    let client = HcClient::new(session, 8, 22);
                    return remote::forward(&client, &cmd, &args, &machine, &there, cache_url, None);
                }
                Ok(None) => {}
            }
            // A send looks the log up again: the chat's log may be a conversation the agent left (`/clear`).
            // Every keyed command takes the tab's keys lock BEFORE its identity read and holds it (`_held`, dropped at
            // return) until after its last key. A busy `card --all` gives the plain card instead (no picker walk).
            let keyed = matches!(cmd.as_str(), "approve" | "answer" | "send") || (cmd == "card" && has("--all"));
            let mut all = has("--all");
            let (found, was, client, _held) = if keyed {
                match locked_find(&terminal, cache_url, cmd == "send") {
                    Ok((h, f, w, c)) => (f, w, c, Some(h)),
                    Err(Gate::Done(_)) if cmd == "card" => {
                        all = false;
                        match find(&terminal, cache_url, false) {
                            Ok((f, w, c)) => (f, w, c, None),
                            Err((code, message)) => return r.fail(code, &message),
                        }
                    }
                    Err(Gate::Done(d)) => {
                        r.out.emit(&d);
                        return r.finish(true);
                    }
                    Err(Gate::Error(code, message)) => return r.fail(code, &message),
                }
            } else {
                match find(&terminal, cache_url, false) {
                    Ok((f, w, c)) => (f, w, c, None),
                    Err((code, message)) => return r.fail(code, &message),
                }
            };
            let kind = found.pane.agent.as_ref().map(|a| a.kind.clone()).unwrap_or_else(|| "agent".into());
            let url = found.path.as_ref().map(PathBuf::from);
            let log = url.as_deref();
            match cmd.as_str() {
                "commands" => {
                    // Per agent kind (Claude Code, Codex, pi, agy); other agents get an empty list. Files only, in the
                    // terminal's folder and the user's home (HOME); nothing goes to the agent. `screens`: the
                    // built-ins left out because sent bare they open a screen and they take no value.
                    let home = std::env::var_os("HOME").map(PathBuf::from);
                    let list = home.as_deref().map(|h| crate::commands::list(&kind, h, Path::new(&found.pane.cwd))).unwrap_or_default();
                    let screens = crate::commands::screens(&kind, home.as_deref());
                    r.out.emit_value(json!({"type": "commands", "agent": kind, "commands": list, "screens": screens}));
                    return r.finish(true);
                }
                "status" => {
                    let env = herdr_core::hc::session::process_env();
                    status::run(&kind, log, &status::default_settings(&env), &mut r.out, SystemTime::now());
                    return r.finish(true);
                }
                "queue" => {
                        let screen = found.pane.agent.as_ref().filter(|a| a.status == herdr_core::AgentStatus::Working && queue::reads(&a.kind)).and_then(|_| client.visible_text(&found.pane.id).ok());
                        let q = screen.and_then(|s| {
                            let qlog = if kind == "claude" { queue::log_at(log) } else { Default::default() };
                            queue::read(found.pane.agent.as_ref(), Some(&s), &qlog)
                        });
                        r.out.emit_value(queue::line(q.as_ref()));
                        return r.finish(true);
                    }
                "card" => {
                    // `--answers` (optional): the picks and own answers so far, for `blocked`. Unreadable: the labels only.
                    let answers = opt("--answers").and_then(|a| cards::parse_answers(&a)).unwrap_or_default();
                    let c = cards::card_with(&found.pane, &client, log, all, cache_url, &answers);
                    r.out.emit(&c);
                    return r.finish(true);
                }
                "approve" => {
                    let (Some(request), true) = (opt("--request"), has("--allow") != has("--deny")) else {
                        return r.fail("usage", "approve needs --request <id> and one of --allow, --deny");
                    };
                    let d = cards::approve(&found.pane, &client, log, &request, has("--allow"), cache_url);
                    r.out.emit(&d);
                    return r.finish(true);
                }
                "answer" => {
                    let (Some(request), Some(answers)) = (opt("--request"), opt("--answers").and_then(|a| cards::parse_answers(&a))) else {
                        return r.fail("usage", "answer needs --request <id> and --answers <json>");
                    };
                    let d = cards::answer(&found.pane, &client, log, &request, &answers);
                    r.out.emit(&d);
                    return r.finish(true);
                }
                "send" => {
                    let Some(text) = opt("--text").filter(|t| !t.is_empty()) else { return r.fail("usage", "send needs --text <s>") };
                    let files: Vec<String> =
                        args.iter().enumerate().filter(|(i, a)| *a == "--file" && *i + 1 < args.len()).map(|(i, _)| args[i + 1].clone()).collect();
                    // Send anyway: the mod puts --over-suggestion before --text, and only that part is read, so a text that
                    // says "--over-suggestion" is never taken for it.
                    let before_text = &args[..args.iter().position(|a| a == "--text").unwrap_or(args.len())];
                    let over = before_text.iter().position(|a| a == "--over-suggestion").map(|i| before_text.get(i + 1).cloned());
                    let over = match over {
                        None => None,
                        Some(Some(w)) if crate::queue::slash_word(&w) => Some(w),
                        Some(_) => return r.fail("usage", "send --over-suggestion needs a lone \"/word\" before --text"),
                    };
                    let d = cards::send(&found.pane, &client, &text, &files, log, opt("--expect-kind").as_deref(), opt("--expect-path").as_deref(), was.as_ref(), over.as_deref());
                    r.out.emit(&d);
                    return r.finish(true);
                }
                _ => {}
            }
            let tz = chrono::Local;
            let now = chrono::Utc::now();
            if let Some(b) = opt("--before") {
                let (Ok(before), Some(want)) = (b.parse::<u64>(), opt("--path")) else {
                    return r.fail("usage", "feed --before needs a number and --path <log>");
                };
                let Some(url) = log.filter(|u| u.to_string_lossy() == want) else { return r.fail("moved", "the agent now writes another log") };
                return match feed::older(url, before, has("--pictures"), &mut r.out, &now, &tz) {
                    Ok(()) => r.finish(true),
                    Err(e) => r.fail("read", &format!("cannot read the log: {e}")),
                };
            }
            let mut cache = locate::read_cache(cache_url);
            let tid = found.pane.terminal_id.clone();
            match feed::run(log, &kind, opt("--cursor").as_deref(), cache.feeds.get(&tid), has("--pictures"), &mut r.out, &now, &tz) {
                Ok(state) => {
                    if cache_url.is_some() && cache.feeds.get(&tid) != state.as_ref() {
                        match state {
                            Some(s) => cache.feeds.insert(tid, s),
                            None => cache.feeds.remove(&tid),
                        };
                        locate::write_cache(&cache, cache_url);
                    }
                    r.finish(true)
                }
                Err(e) => r.fail("read", &format!("cannot read the log: {e}")),
            }
        }
        // `queue` is serve's own, not offered to the mod.
        _ => r.fail("usage", "commands: version, feed, status, card, approve, answer, send, usage"),
    }
}

/// herdr-core's client and the agent in `terminal` (with its session log), or the error line's code and message.
/// `recheck`: as `locate::recheck` (a send), with the entry the cache had; else `locate::find`.
fn find(terminal: &str, cache: Option<&Path>, recheck: bool) -> Result<(locate::Found, Option<locate::Entry>, HcClient), (&'static str, String)> {
    let session = HcSession::resolve_env();
    if !session.is_available() {
        return Err(("no-core", "herdr-core is not running".into()));
    }
    // exec gives the sidecar 30 s; a send that waits longer reports `unconfirmed`.
    let client = HcClient::new(session.clone(), 8, 22);
    let mut ws = client.snapshot().map_err(|e| ("core", format!("herdr-core: {e}")))?;
    // A parked Claude (its conversation runs on in the background service) gets its job's status: the card, answer
    // and send rules read it.
    crate::parked::promote(&mut ws, &client);
    let now_s = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0);
    let mut resolver = SessionResolver::new(&session.socket_path);
    let found = if recheck { locate::recheck(terminal, &ws, &mut resolver, cache, now_s) } else { locate::find(terminal, &ws, &mut resolver, cache, now_s).map(|f| (f, None)) };
    match found {
        Ok((f, was)) => Ok((f, was, client)),
        Err(e @ locate::Failure::NoTerminal(_)) => Err(("no-terminal", e.to_string())),
        Err(e) => Err(("not-agent", e.to_string())),
    }
}

/// Why a keyed command did not get to type: the `done` it answers with (busy, no_lock, changed), or an error line.
pub enum Gate {
    Done(cards::Done),
    Error(&'static str, String),
}

/// The keys lock of the terminal at `terminal` (this machine), then `find` (the identity read) under it. The lock
/// is keyed by the pane's canonical `terminal_id` (`t1` and `hc:t1` are one pane), mapped from a first snapshot;
/// `find` reads a fresh one and must give the same terminal, else `changed`. Nothing is typed on any refusal.
/// The returned `Held` must live until after the last key.
pub fn locked_find(terminal: &str, cache: Option<&Path>, recheck: bool) -> Result<(keylock::Held, locate::Found, Option<locate::Entry>, HcClient), Gate> {
    let session = HcSession::resolve_env();
    if !session.is_available() {
        return Err(Gate::Error("no-core", "herdr-core is not running".into()));
    }
    let client = HcClient::new(session, 8, 22);
    let ws = client.snapshot().map_err(|e| Gate::Error("core", format!("herdr-core: {e}")))?;
    let Some(id) = locate::pane(&ws, terminal).map(|p| p.terminal_id.clone()) else {
        return Err(Gate::Error("no-terminal", locate::Failure::NoTerminal(terminal.to_string()).to_string()));
    };
    let held = keylock::take_default(&id).map_err(|why| Gate::Done(keylock::refusal(why, false)))?;
    let (found, was, client) = find(terminal, cache, recheck).map_err(|(code, message)| Gate::Error(code, message))?;
    if found.pane.terminal_id != id {
        return Err(Gate::Done(cards::agent_changed().no_keys()));
    }
    Ok((held, found, was, client))
}

/// How `reenter_run` ended. Every error says `keys: "none"`: nothing is typed before the `/clear` send.
pub enum Reentered {
    /// A terminal on another machine: the lines the helper there printed, as they are.
    Forwarded(String),
    Done(reenter::Answer),
    Error(&'static str, String),
}

impl Reentered {
    /// The one `done` or `error` line (what `serve` answers the page with). Forwarded: the `done` line of the helper there
    /// wins over its `error` line (it answered), and no line at all is an error that does not say what was typed.
    pub fn line(self) -> serde_json::Value {
        match self {
            Reentered::Done(a) => serde_json::to_value(&a).unwrap_or_else(|_| json!({"type": "done", "result": "failed", "keys": "maybe"})),
            Reentered::Error(code, message) => json!({"type": "error", "code": code, "message": message, "keys": "none"}),
            Reentered::Forwarded(text) => {
                let lines: Vec<serde_json::Value> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
                let pick = |t: &str| lines.iter().find(|l| l["type"] == t).cloned();
                pick("done").or_else(|| pick("error")).unwrap_or_else(|| json!({"type": "error", "code": "remote_failed", "message": "The helper there gave no answer.", "keys": "maybe"}))
            }
        }
    }
}

/// `reenter` for the CLI and for `serve` (the phone page): the same run, the same gates. `terminal` as given (`t1`,
/// `hc:t1` or `machine/tN`); `expect_path`: the log the prompt was read from; `home`: as `--home`; `deadline`: the limit of
/// the whole run. Another machine: the same command forwarded to the helper there. Here: the keys lock, a fresh find under
/// it (a cached find has no pid record: `no-identity` always), then `reenter::run`.
pub fn reenter_run(terminal: &str, expect_path: &str, text: &str, cache: Option<&Path>, home: Option<&str>, deadline: Instant) -> Reentered {
    let split = remote::split(terminal);
    if matches!(split, Ok(Some(_))) && config::load(config::dir(home).as_deref()).remote_never {
        return Reentered::Error("remote-off", config::REMOTE_OFF.into());
    }
    let session = HcSession::resolve_env();
    if !session.is_available() {
        return Reentered::Error("no-core", "herdr-core is not running".into());
    }
    match split {
        Err(()) => return Reentered::Error("bad_terminal", format!("not a terminal address: {terminal}")),
        // Another machine: the helper there runs it with what is left of the time; its lines go back as they are.
        Ok(Some((machine, there))) => {
            let client = HcClient::new(session, 8, 22);
            let mut typed = vec!["--terminal".to_string(), terminal.to_string(), "--expect-path".into(), expect_path.to_string()];
            typed.extend(cache.iter().flat_map(|c| ["--cache".to_string(), c.to_string_lossy().into_owned()]));
            typed.extend(["--text".to_string(), text.to_string()]);
            return Reentered::Forwarded(remote::forward(&client, "reenter", &typed, &machine, &there, cache, Some(deadline)));
        }
        Ok(None) => {}
    }
    let (_held, found, _, mut client) = match locked_find(terminal, cache, true) {
        Ok(x) => x,
        Err(Gate::Done(d)) => {
            let d = if d.result == "busy" { keylock::busy_done(true) } else { d };
            return Reentered::Done(reenter::from_done(d));
        }
        Err(Gate::Error(code, message)) => return Reentered::Error(code, message),
    };
    client.send_timeout = Duration::from_secs(reenter::SEND_S);
    let procs = herdr_core::resolver::processes();
    Reentered::Done(reenter::run(terminal, &found, &procs, &client, text, expect_path, cache, reenter::WAIT, deadline))
}

/// A key command with its values typed, never parsed from arguments: `serve` passes the page's values here, so a
/// prompt id, an answer or a text can never be read as an option (`--allow`, `--terminal`).
pub enum Keys {
    Approve { request: String, allow: bool },
    Answer { request: String, answers: Vec<herdr_core::QuestionAnswer> },
    /// `expect_kind`, `expect_path`: as `send --expect-kind`, `--expect-path`.
    Send { text: String, expect_kind: Option<String>, expect_path: Option<String> },
}

/// Runs `keys` on the agent in `terminal`: the `done` line, or the `error` line (as `run` prints them). `home`: as
/// `--home` (the herdr-app home whose settings apply).
pub fn keys(terminal: &str, cache: Option<&Path>, home: Option<&str>, keys: Keys) -> serde_json::Value {
    let error = |code: &str, message: &str| json!({"type": "error", "code": code, "message": message});
    match remote::split(terminal) {
        Err(()) => return error("bad_terminal", &format!("not a terminal address: {terminal}")),
        Ok(Some((machine, there))) => return remote_keys(&machine, &there, cache, home, keys).unwrap_or_else(|(c, m)| error(c, &m)),
        Ok(None) => {}
    }
    let (_held, found, was, client) = match locked_find(terminal, cache, matches!(keys, Keys::Send { .. })) {
        Ok(x) => x,
        Err(Gate::Done(d)) => return serde_json::to_value(&d).unwrap_or_else(|_| json!({"type": "done", "result": "failed"})),
        Err(Gate::Error(code, message)) => return json!({"type": "error", "code": code, "message": message}),
    };
    let log = found.path.as_ref().map(PathBuf::from);
    let log = log.as_deref();
    let d = match keys {
        Keys::Approve { request, allow } => cards::approve(&found.pane, &client, log, &request, allow, cache),
        Keys::Answer { request, answers } => cards::answer(&found.pane, &client, log, &request, &answers),
        Keys::Send { text, expect_kind, expect_path } => cards::send(&found.pane, &client, &text, &[], log, expect_kind.as_deref(), expect_path.as_deref(), was.as_ref(), None),
    };
    serde_json::to_value(&d).unwrap_or_else(|_| json!({"type": "done", "result": "failed"}))
}

/// `keys` on another machine: the same command the mod's sidecar forwards (`send --terminal m/tN`), so the helper
/// there checks the prompt, the agent and the conversation. Its argv is built here from typed values. Only the text
/// may start with `-` (it is the last value, after `--text`, and `forward` passes it as one argument); any other value
/// that does would be read as an option there, so it is refused and nothing runs.
fn remote_keys(machine: &str, there: &str, cache: Option<&Path>, home: Option<&str>, keys: Keys) -> Result<serde_json::Value, (&'static str, String)> {
    if config::load(config::dir(home).as_deref()).remote_never {
        return Err(("remote-off", config::REMOTE_OFF.into()));
    }
    let session = HcSession::resolve_env();
    if !session.is_available() {
        return Err(("no-core", "herdr-core is not running".into()));
    }
    let terminal = format!("{machine}/{there}");
    let (cmd, mut args): (&str, Vec<String>) = match keys {
        Keys::Approve { request, allow } => ("approve", vec!["--request".into(), request, if allow { "--allow" } else { "--deny" }.into()]),
        Keys::Answer { request, answers } => {
            // As `cards::parse_answers` reads it there: one {picks, other} per question.
            let a = serde_json::Value::Array(answers.iter().map(|a| json!({"picks": a.picks, "other": a.other})).collect()).to_string();
            ("answer", vec!["--request".into(), request, "--answers".into(), a])
        }
        Keys::Send { text, expect_kind, expect_path } => {
            let mut a = vec![];
            for (o, v) in [("--expect-kind", expect_kind), ("--expect-path", expect_path)] {
                if let Some(v) = v {
                    a.extend([o.to_string(), v]);
                }
            }
            a.extend(["--text".into(), text]);
            ("send", a)
        }
    };
    // Option, value pairs (approve ends with its flag); the text is the last value of send.
    let text_at = (cmd == "send").then(|| args.len() - 1);
    for (i, v) in args.iter().enumerate().skip(1).step_by(2) {
        if Some(i) != text_at && (v.starts_with('-') || v.is_empty()) {
            return Err(("usage", format!("{cmd}: a value that starts with '-' cannot go to {machine}")));
        }
    }
    args.splice(0..0, ["--terminal".to_string(), terminal]);
    let client = HcClient::new(session, 8, 22);
    let text = remote::forward(&client, cmd, &args, machine, there, cache, None);
    let lines: Vec<serde_json::Value> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    if let Some(e) = lines.iter().find(|l| l["type"] == "error") {
        return Ok(e.clone());
    }
    Ok(lines.into_iter().find(|l| l["type"] == "done").unwrap_or_else(|| json!({"type": "error", "code": "remote_failed", "message": format!("The helper on {machine} gave no answer.")})))
}

/// Pulls the queue of the agent in `terminal` (this machine only) back (`queue::run`): `keep` gets the text before the
/// first Ctrl-U. Err: the error line's code and message. A terminal on another machine is refused: if the link to it
/// dropped mid-pull, the text could leave the agent's box and never come back.
pub fn pull(terminal: &str, cache: Option<&Path>, keep: &mut dyn FnMut(&str) -> bool) -> Result<queue::Outcome, (&'static str, String)> {
    match remote::split(terminal) {
        Err(()) => return Err(("bad_terminal", format!("not a terminal address: {terminal}"))),
        Ok(Some((machine, _))) => {
            return Ok(queue::Outcome::Refused(format!("Flockbook pulls back queued messages on this machine only. Edit it in the agent's terminal on {machine}. Nothing was sent.")))
        }
        Ok(None) => {}
    }
    let (_held, found, _, client) = match locked_find(terminal, cache, false) {
        Ok(x) => x,
        Err(Gate::Done(d)) => return Ok(queue::Outcome::Refused(d.message.unwrap_or_default())),
        Err(Gate::Error(code, message)) => return Err((code, message)),
    };
    let Some(agent) = found.pane.agent.clone() else { return Err(("not-agent", format!("terminal {terminal} runs no agent"))) };
    let log = queue::log_at(found.path.as_deref().map(Path::new));
    let mut io = queue::Live { client: &client, pane_id: found.pane.id.clone() };
    Ok(queue::run(&agent, &log, &mut io, keep))
}
