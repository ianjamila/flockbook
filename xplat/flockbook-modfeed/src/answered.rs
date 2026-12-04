//! Swift: `Answered.swift`. The approvals this sidecar answered, kept next to the cache file (`answered/`): one
//! answer per prompt. Each run starts from nothing and two views run their own sidecars, so the claim is a file made
//! with an exclusive create before the key goes out.
//!
//! A claim names its prompt by the screen id and by the tool and command (a resized pane re-wraps the box and gives it
//! another screen id, but it is the same prompt). A claim holds up to `HELD_WAIT`; a held key holds it as long as the
//! agent stays blocked. It goes only on positive evidence that its prompt left (`seen`).
//!
//! One exception: a NEW log request id (`toolu_...`) is a new prompt, even with the same tool and command, when the
//! claim is for a log id too and its key is CONFIRMED sent and not held (`confirm`, after the key was typed). An
//! identical second approval then shows its note at once instead of after `HELD_WAIT`. A key still in flight, a held
//! key, and any claim or box known only by a screen id (the log may lag the screen) keep the tool and command match,
//! so a key never answers a prompt the user did not see.

use crate::protocol::fnv1a;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

pub const HELD_WAIT: Duration = Duration::from_secs(60);
/// After a key timed out on a clipped box (no tool or command read), how long another clipped box refuses a press: a
/// resize re-wraps the same box under another id, and the held key (hc's typing-quiet rule holds it about 3 s) may
/// still land; a second key then would answer the next prompt.
pub const HELD_GUARD: Duration = Duration::from_secs(15);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
struct Mark {
    id: String,
    tool: String,
    command: String,
    held: bool,
    /// The id came from the agent's log (`toolu_...`), not from the screen; 0/false in a claim written before this.
    #[serde(default)]
    from_log: bool,
    /// The key was typed (`confirm`). A claim is written with false before the key goes out.
    #[serde(default)]
    sent: bool,
    /// When `confirm` marked it (ms since 1970).
    #[serde(default)]
    sent_at: u64,
    /// When `hold` marked it (ms since 1970); 0 in a claim written before s35.
    #[serde(default)]
    held_at: u64,
}

fn ms(t: SystemTime) -> u64 {
    t.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

pub struct FeedAnswered {
    dir: Option<PathBuf>,
}

impl FeedAnswered {
    /// No cache file: nothing is kept (each press stands alone).
    pub fn new(cache: Option<&Path>) -> FeedAnswered {
        FeedAnswered { dir: cache.map(|c| c.parent().unwrap_or(Path::new("")).join("answered")) }
    }

    fn folder(&self, terminal: &str) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.join(fnv1a(terminal)))
    }
    fn file(&self, terminal: &str, id: &str) -> Option<PathBuf> {
        self.folder(terminal).map(|f| f.join(fnv1a(id)))
    }

    /// The command without its whitespace: the same whatever the box's width.
    pub fn flat(command: &str) -> String {
        command.chars().filter(|c| !c.is_whitespace()).collect()
    }

    fn marks(&self, terminal: &str) -> Vec<(PathBuf, Option<Mark>)> {
        let Some(folder) = self.folder(terminal) else { return vec![] };
        let Ok(rd) = std::fs::read_dir(&folder) else { return vec![] };
        rd.flatten()
            .filter(|e| !e.file_name().to_string_lossy().starts_with('.')) // a claim being made (`claim`)
            .map(|e| {
                let p = e.path();
                let m = std::fs::read(&p).ok().and_then(|d| serde_json::from_slice::<Mark>(&d).ok());
                (p, m)
            })
            .collect()
    }

    /// Whether the claim at `path` still holds. A held key's claim is renewed while the agent is blocked.
    fn live(path: &Path, mark: &Option<Mark>, blocked: bool, now: SystemTime) -> bool {
        if mark.as_ref().is_some_and(|m| m.held) && blocked {
            if let Ok(f) = std::fs::File::options().write(true).open(path) {
                let _ = f.set_modified(now);
            }
            return true;
        }
        let made = std::fs::metadata(path).and_then(|m| m.modified()).unwrap_or(now);
        // Swift: now - made < heldWait (a file from the future counts as live).
        match now.duration_since(made) {
            Ok(d) => d < HELD_WAIT,
            Err(_) => true,
        }
    }

    /// The same prompt: its id, or its tool and command (a re-wrapped box). A box with neither read (clipped: taller
    /// than the pane) is known by its id alone: every clipped box has the same empty tool and command, so one press
    /// would otherwise mark the next clipped box answered too (s35: five migrations, one Allow each).
    ///
    /// Not the same prompt, though the tool and command match: both ids come from the log, they differ, and the claim's
    /// key is confirmed sent and not held. The agent asked again with a new request id. (`sent` is set only after the
    /// key was typed; an unconfirmed or held key may still land, so it keeps blocking whatever the new id.)
    fn same(m: &Option<Mark>, id: &str, from_log: bool, tool: &str, command: &str) -> bool {
        let Some(m) = m else { return false };
        if m.id == id {
            return true;
        }
        let flat = Self::flat(command);
        if (tool.is_empty() && flat.is_empty()) || m.tool != tool || m.command != flat {
            return false;
        }
        !(m.from_log && from_log && m.sent && !m.held)
    }

    /// A clipped box's key that timed out less than `HELD_GUARD` ago (a time off by more than that either way: no).
    fn guarding(m: &Option<Mark>, now: SystemTime) -> bool {
        let Some(m) = m else { return false };
        m.held && m.held_at > 0 && m.tool.is_empty() && m.command.is_empty() && ms(now).abs_diff(m.held_at) < HELD_GUARD.as_millis() as u64
    }

    /// A claim whose key is still in flight: not confirmed, not held, and made less than `HELD_GUARD` ago (`approve`
    /// waits up to 8 s for the key). A screen read with no box (the gap before an identical re-ask, or a redraw) is no
    /// evidence that its prompt left. A time in the future counts by how far off it is: it never keeps a claim for good.
    fn in_flight(path: &Path, mark: &Option<Mark>, now: SystemTime) -> bool {
        let Some(m) = mark else { return false };
        if m.sent || m.held {
            return false;
        }
        let Ok(made) = std::fs::metadata(path).and_then(|m| m.modified()) else { return false };
        let off = match now.duration_since(made) {
            Ok(d) => d,
            Err(e) => e.duration(),
        };
        off < HELD_GUARD
    }

    /// A file that does not parse and is younger than this may be another run's claim mid-write (an older sidecar
    /// wrote it in two steps): it is not removed.
    const UNREAD_GRACE: Duration = Duration::from_secs(1);

    /// An unreadable file younger than `UNREAD_GRACE`.
    fn fresh_unread(path: &Path, mark: &Option<Mark>, now: SystemTime) -> bool {
        if mark.is_some() {
            return false;
        }
        let Ok(made) = std::fs::metadata(path).and_then(|m| m.modified()) else { return false };
        // A time in the future (a clock set back) counts by how far off it is: it never keeps a file for good.
        match now.duration_since(made) {
            Ok(d) => d < Self::UNREAD_GRACE,
            Err(e) => e.duration() < Self::UNREAD_GRACE,
        }
    }

    /// Made before the key. `Taken`: this prompt (its id, or its tool and command) is claimed already. `Busy`: another
    /// run is claiming in this folder right now and did not finish in time; no key goes out, the user can press again.
    ///
    /// Runs under a lock in the folder (`ClaimLock`): two runs that press at the same moment never both claim.
    /// The mark is written to a temp file and then hard-linked to the claim name, so the claim never exists without
    /// its content. A file there that did not parse is removed only when older than `UNREAD_GRACE`.
    pub fn claim(&self, terminal: &str, id: &str, from_log: bool, tool: &str, command: &str, blocked: bool, now: SystemTime) -> Claim {
        let (Some(folder), Some(path)) = (self.folder(terminal), self.file(terminal, id)) else { return Claim::Got };
        if self.is_claimed(terminal, id, from_log, tool, command, blocked, now) {
            return Claim::Taken;
        }
        let _ = std::fs::create_dir_all(&folder);
        // One claim at a time in this folder: two runs never both see "not claimed" and both write.
        // A folder that takes no lock file at all (not writable): as without a cache, the same as before.
        let _lock = match ClaimLock::take(&folder) {
            Took::Held(l) => Some(l),
            Took::Busy => return Claim::Busy,
            Took::Unavailable => None,
        };
        if self.is_claimed(terminal, id, from_log, tool, command, blocked, now) {
            return Claim::Taken;
        }
        if tool.is_empty() && Self::flat(command).is_empty() && self.marks(terminal).iter().any(|(_, m)| Self::guarding(m, now)) {
            return Claim::Wait;
        }
        if path.exists() {
            let mark = std::fs::read(&path).ok().and_then(|d| serde_json::from_slice::<Mark>(&d).ok());
            if Self::fresh_unread(&path, &mark, now) {
                return Claim::Taken;
            }
            let _ = std::fs::remove_file(&path); // not live (is_claimed above): its time is over
        }
        let m = Mark { id: id.into(), tool: tool.into(), command: Self::flat(command), held: false, from_log, sent: false, sent_at: 0, held_at: 0 };
        let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        let tmp = folder.join(format!(".claim-{}-{nanos}", std::process::id()));
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let written = opts.open(&tmp).and_then(|mut f| {
            use std::io::Write;
            f.write_all(&serde_json::to_vec(&m).unwrap_or_default())
        });
        if written.is_err() {
            let _ = std::fs::remove_file(&tmp);
            return Claim::Got; // as without a cache
        }
        let linked = std::fs::hard_link(&tmp, &path);
        let _ = std::fs::remove_file(&tmp);
        match linked {
            Ok(()) => Claim::Got,
            // Another run claimed it just now; any other failure: as without a cache.
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Claim::Taken,
            Err(_) => Claim::Got,
        }
    }

    /// The key may still land (hc held it): the claim lasts while the agent stays blocked. A claim file that is gone
    /// (a `seen` of another box removed it while the key was in flight) is made again from what is given, so a
    /// held key can never be hidden from the next identical prompt.
    pub fn hold(&self, terminal: &str, id: &str, from_log: bool, tool: &str, command: &str) {
        let Some(path) = self.file(terminal, id) else { return };
        let mut m = std::fs::read(&path).ok().and_then(|d| serde_json::from_slice::<Mark>(&d).ok()).unwrap_or(Mark {
            id: id.into(),
            tool: tool.into(),
            command: Self::flat(command),
            held: false,
            from_log,
            sent: false,
            sent_at: 0,
            held_at: 0,
        });
        m.held = true;
        m.held_at = ms(SystemTime::now());
        Self::write_mark(&path, &m, ".hold");
    }

    /// The key was typed (`respond_if_open` returned `Ok(true)`: hc's reply to `terminal.keys` comes only after the
    /// key went in, and a key it still holds ends as a timeout, which is `hold`). From now on a new log request id
    /// with the same tool and command is a new prompt. A claim file that is gone (a `seen` removed it, or another run
    /// did, while the key was in flight) is made again from what is given, as `hold` does: the answered prompt is
    /// still on screen until the agent moves on, and must show as answered.
    pub fn confirm(&self, terminal: &str, id: &str, from_log: bool, tool: &str, command: &str) {
        let Some(path) = self.file(terminal, id) else { return };
        let mut m = std::fs::read(&path).ok().and_then(|d| serde_json::from_slice::<Mark>(&d).ok()).unwrap_or(Mark {
            id: id.into(),
            tool: tool.into(),
            command: Self::flat(command),
            held: false,
            from_log,
            sent: false,
            sent_at: 0,
            held_at: 0,
        });
        m.sent = true;
        m.sent_at = ms(SystemTime::now());
        Self::write_mark(&path, &m, ".confirm");
    }

    /// Atomic, as Swift's `.atomic` write: a temp file, then a rename. Private (0600) as `claim` makes it: it holds
    /// the approved command. A temp file never stays behind, whichever step failed.
    fn write_mark(path: &Path, m: &Mark, tag: &str) {
        let Some(folder) = path.parent() else { return };
        let _ = std::fs::create_dir_all(folder);
        let tmp = folder.join(format!("{tag}-{}", std::process::id()));
        let _ = std::fs::remove_file(&tmp); // a leftover of a failed write, with its own mode
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let written = opts.open(&tmp).and_then(|mut f| {
            use std::io::Write;
            f.write_all(&serde_json::to_vec(m).unwrap_or_default())
        });
        if written.is_err() || std::fs::rename(&tmp, path).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }

    /// The key did not go out: the prompt can be answered again.
    pub fn release(&self, terminal: &str, id: &str) {
        if let Some(p) = self.file(terminal, id) {
            let _ = std::fs::remove_file(p);
        }
    }

    /// Whether this prompt (its id, or its tool and command) is claimed.
    pub fn is_claimed(&self, terminal: &str, id: &str, from_log: bool, tool: &str, command: &str, blocked: bool, now: SystemTime) -> bool {
        self.marks(terminal).iter().any(|(p, m)| Self::same(m, id, from_log, tool, command) && Self::live(p, m, blocked, now))
    }

    /// A screen read that worked shows `bx` (id, id is from the log, tool, command; None: no approval box): the claims
    /// of other prompts go. A claim whose key is in flight (`in_flight`) stays whatever the screen shows; one that is
    /// held is not another prompt for a box with a new log id (`same`). Never called when the read failed: that is no
    /// evidence.
    pub fn seen(&self, terminal: &str, bx: Option<(&str, bool, &str, &str)>) {
        let now = SystemTime::now();
        for (p, m) in self.marks(terminal) {
            if Self::fresh_unread(&p, &m, now) || Self::guarding(&m, now) || Self::in_flight(&p, &m, now) {
                continue;
            }
            if let Some((id, from_log, tool, command)) = bx {
                if Self::same(&m, id, from_log, tool, command) {
                    continue;
                }
            }
            let _ = std::fs::remove_file(p);
        }
    }
}

/// What `claim` found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Claim {
    /// This run claimed the prompt: send the key.
    Got,
    /// The prompt is claimed already.
    Taken,
    /// Another run is claiming in this folder now: nothing is decided, the user can press again.
    Busy,
    /// A clipped box while an earlier clipped box's timed-out key may still land (`HELD_GUARD`): nothing is sent,
    /// the user can press again in a few seconds.
    Wait,
}

/// An OS lock (`flock`) on `.lock`, held while one run claims. The kernel lets it go when its run ends, dead or not,
/// so no run ever breaks another's lock and its file time means nothing. The file is never removed: a removed file
/// could let two runs lock two different files.
struct ClaimLock(#[allow(dead_code)] std::fs::File);

enum Took {
    Held(ClaimLock),
    /// Another run holds it, also after `TRIES` waits.
    Busy,
    /// The lock file cannot be opened or locked at all.
    Unavailable,
}

impl ClaimLock {
    const TRIES: u32 = 10;
    const WAIT: Duration = Duration::from_millis(20);

    fn take(folder: &Path) -> Took {
        let mut opts = std::fs::OpenOptions::new();
        opts.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let Ok(file) = opts.open(folder.join(".lock")) else { return Took::Unavailable };
        for i in 0..Self::TRIES {
            match file.try_lock() {
                Ok(()) => return Took::Held(ClaimLock(file)),
                Err(std::fs::TryLockError::WouldBlock) => {
                    if i + 1 < Self::TRIES {
                        std::thread::sleep(Self::WAIT);
                    }
                }
                Err(std::fs::TryLockError::Error(_)) => return Took::Unavailable,
            }
        }
        Took::Busy
    }
}
