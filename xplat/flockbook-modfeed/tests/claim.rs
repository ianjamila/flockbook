//! Two sidecars that press Allow at the same moment: only
//! one claim wins, and a claim file that another run is still writing is never removed.

use modfeedkit::answered::{Claim, FeedAnswered, HELD_GUARD};
use modfeedkit::protocol::fnv1a;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Barrier};
use std::time::{Duration, SystemTime};

const T: &str = "t1";
const ID: &str = "box-1";

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let cache = dir.path().join("locate/cache.json");
    let folder = dir.path().join("locate/answered").join(fnv1a(T));
    (dir, cache, folder)
}

fn age(path: &Path, by: Duration) {
    let f = std::fs::File::options().write(true).open(path).unwrap();
    f.set_modified(SystemTime::now() - by).unwrap();
}

fn names(folder: &Path) -> Vec<String> {
    let mut v: Vec<String> =
        std::fs::read_dir(folder).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

#[test]
fn many_runs_at_once_one_claim_wins() {
    let (_d, cache, folder) = setup();
    let n = 16;
    let gate = Arc::new(Barrier::new(n));
    let wins: usize = (0..n)
        .map(|_| {
            let (cache, gate) = (cache.clone(), gate.clone());
            std::thread::spawn(move || {
                let a = FeedAnswered::new(Some(&cache));
                gate.wait();
                claimed(a.claim(T, ID, false, "Bash", "rm -rf build", true, SystemTime::now())) as usize
            })
        })
        .collect::<Vec<_>>() // every thread starts before any join: they meet at the barrier
        .into_iter()
        .map(|h| h.join().unwrap())
        .sum();
    assert_eq!(wins, 1, "one claim wins of {n} at the same moment");
    assert_eq!(names(&folder), vec![".lock".to_string(), fnv1a(ID)], "only the claim and the lock file stay: no temp file");
}

#[test]
fn a_claim_mid_write_is_not_removed() {
    let (_d, cache, folder) = setup();
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join(fnv1a(ID));
    std::fs::write(&path, b"").unwrap(); // an older sidecar made it and has not written yet
    let a = FeedAnswered::new(Some(&cache));
    assert_eq!(a.claim(T, ID, false, "Bash", "ls", true, SystemTime::now()), Claim::Taken, "a fresh empty claim counts as taken");
    assert!(path.exists(), "and it stays");
    a.seen(T, None);
    assert!(path.exists(), "seen() leaves a fresh empty claim too");

    age(&path, Duration::from_secs(3));
    assert!(claimed(a.claim(T, ID, false, "Bash", "ls", true, SystemTime::now())), "an old unreadable file is no claim");
    let body = std::fs::read_to_string(&path).unwrap();
    assert!(body.contains("\"id\":\"box-1\""), "the new claim has its mark ({body})");
}

#[test]
fn a_lock_held_by_a_live_run_gives_busy_then_goes() {
    let (_d, cache, folder) = setup();
    std::fs::create_dir_all(&folder).unwrap();
    let held = std::fs::File::options().read(true).write(true).create(true).truncate(false).open(folder.join(".lock")).unwrap();
    held.lock().unwrap(); // another run is claiming now
    let a = FeedAnswered::new(Some(&cache));
    assert_eq!(a.claim(T, ID, false, "Bash", "ls", true, SystemTime::now()), Claim::Busy, "busy, not answered: nothing is decided");
    assert!(!folder.join(fnv1a(ID)).exists());
    drop(held); // that run ended
    assert!(claimed(a.claim(T, ID, false, "Bash", "ls", true, SystemTime::now())));
    assert_eq!(a.claim(T, ID, false, "Bash", "ls", true, SystemTime::now()), Claim::Taken, "and now it is answered");
}

#[test]
fn hold_and_release_leave_no_temp_files() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, ID, false, "Bash", "ls", true, SystemTime::now())));
    a.hold(T, ID, false, "Bash", "ls");
    assert_eq!(names(&folder), vec![".lock".to_string(), fnv1a(ID)]);
    assert!(a.is_claimed(T, "other-id", false, "Bash", "l s", true, SystemTime::now()), "same tool and command: claimed");
    a.release(T, ID);
    assert_eq!(names(&folder), vec![".lock".to_string()], "the lock file stays; it is never removed");
}

// Re-review, finding 1 and 2: a lock left by a dead run never blocks (whatever its time), and breaking it is atomic.

fn future(path: &Path, by: Duration) {
    let f = std::fs::File::options().write(true).open(path).unwrap();
    f.set_modified(SystemTime::now() + by).unwrap();
}

#[test]
fn a_lock_left_by_a_dead_run_does_not_block() {
    let (_d, cache, folder) = setup();
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(".lock"), b"").unwrap(); // its run was killed a moment ago
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, ID, false, "Bash", "ls", true, SystemTime::now())), "nobody holds it: the claim goes ahead");
}

#[test]
fn a_lock_from_the_future_does_not_block() {
    let (_d, cache, folder) = setup();
    std::fs::create_dir_all(&folder).unwrap();
    let lock = folder.join(".lock");
    std::fs::write(&lock, b"").unwrap();
    future(&lock, Duration::from_secs(3600)); // the clock was set back
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, ID, false, "Bash", "ls", true, SystemTime::now())), "a lock time in the future blocks nothing");
}

#[test]
fn an_unreadable_claim_from_the_future_is_no_claim() {
    let (_d, cache, folder) = setup();
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join(fnv1a(ID));
    std::fs::write(&path, b"").unwrap();
    future(&path, Duration::from_secs(3600));
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, ID, false, "Bash", "ls", true, SystemTime::now())), "not mid-write: its time is far off");
}

#[test]
fn many_runs_after_a_dead_run_one_claim_wins() {
    for _ in 0..20 {
        let (_d, cache, folder) = setup();
        std::fs::create_dir_all(&folder).unwrap();
        let lock = folder.join(".lock");
        std::fs::write(&lock, b"").unwrap();
        age(&lock, Duration::from_secs(30));
        let n = 16;
        let gate = Arc::new(Barrier::new(n));
        let wins: usize = (0..n)
            .map(|_| {
                let (cache, gate) = (cache.clone(), gate.clone());
                std::thread::spawn(move || {
                    let a = FeedAnswered::new(Some(&cache));
                    gate.wait();
                    claimed(a.claim(T, ID, false, "Bash", "rm -rf build", true, SystemTime::now())) as usize
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|h| h.join().unwrap())
            .sum();
        assert_eq!(wins, 1, "one claim wins of {n}, after a dead run's lock");
    }
}

// s35 (owner, 11-15): an agent applying five migrations one after another, each box too tall for the pane (clipped:
// no tool, no command read). After Allow on the first, the second box showed "Answer sent. Waiting for the agent." for
// the rest of the minute: every clipped box has the same empty tool and command, so the first claim matched it.
// A box with no tool and no command read is known by its id alone.

#[test]
fn a_clipped_box_is_not_the_one_answered_before_it() {
    let (_d, cache, _folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "screen-first", false, "", "", true, SystemTime::now())));
    assert!(a.is_claimed(T, "screen-first", false, "", "", true, SystemTime::now()), "the box pressed is answered");
    assert!(!a.is_claimed(T, "screen-second", false, "", "", true, SystemTime::now()), "the next clipped box is not");
    assert!(claimed(a.claim(T, "screen-second", false, "", "", true, SystemTime::now())), "and can be answered");
}

#[test]
fn seen_keeps_a_clipped_claim_only_while_its_own_box_shows() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "screen-first", false, "", "", true, SystemTime::now())));
    a.seen(T, Some(("screen-first", false, "", "")));
    assert!(folder.join(fnv1a("screen-first")).exists(), "its own box still shows: kept");
    a.confirm(T, "screen-first", false, "", ""); // the key was typed (a key still in flight keeps its claim: `seen`)
    a.seen(T, Some(("screen-second", false, "", "")));
    assert!(!folder.join(fnv1a("screen-first")).exists(), "another clipped box shows: the first one left, its claim goes");
}

#[test]
fn a_read_box_still_matches_by_tool_and_command_after_a_rewrap() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "screen-wide", false, "Bash", "ls -la", true, SystemTime::now())));
    a.seen(T, Some(("screen-narrow", false, "Bash", "ls\n-la")));
    assert!(folder.join(fnv1a("screen-wide")).exists(), "the same box re-wrapped keeps its claim");
    assert!(a.is_claimed(T, "screen-narrow", false, "Bash", "ls\n-la", true, SystemTime::now()));
}

// s35 review: a key that timed out (held) may still land. A resize re-wraps the clipped box under another id, so the
// id-only rule above would let a second press go out and answer the NEXT prompt. For HELD_GUARD after a hold, another
// clipped box refuses a press (Wait: nothing sent, press again); the card still shows its buttons.

fn backdate_hold(folder: &Path, id: &str, by: Duration) {
    let p = folder.join(fnv1a(id));
    let body = std::fs::read_to_string(&p).unwrap();
    let ms = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis() as u64 - by.as_millis() as u64;
    let v = body.replace(&format!("\"held_at\":{}", held_at(&body)), &format!("\"held_at\":{ms}"));
    std::fs::write(&p, v).unwrap();
}

fn held_at(body: &str) -> u64 {
    let i = body.find("\"held_at\":").unwrap() + 10;
    body[i..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap()
}

#[test]
fn a_held_clipped_key_makes_another_clipped_box_wait() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "screen-wide", false, "", "", true, SystemTime::now())));
    a.hold(T, "screen-wide", false, "", ""); // the key timed out: it may still land
    a.seen(T, Some(("screen-rewrapped", false, "", ""))); // a resize: the same box under another id
    assert!(folder.join(fnv1a("screen-wide")).exists(), "a fresh held clipped claim outlives another clipped box");
    assert!(!a.is_claimed(T, "screen-rewrapped", false, "", "", true, SystemTime::now()), "the card keeps its buttons");
    assert_eq!(a.claim(T, "screen-rewrapped", false, "", "", true, SystemTime::now()), Claim::Wait, "but a press sends nothing yet");

    backdate_hold(&folder, "screen-wide", HELD_GUARD + Duration::from_secs(1));
    assert!(claimed(a.claim(T, "screen-rewrapped", false, "", "", true, SystemTime::now())), "after the guard the press goes");
}

#[test]
fn a_held_clipped_key_does_not_stop_a_read_box_or_go_on_forever() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "screen-wide", false, "", "", true, SystemTime::now())));
    a.hold(T, "screen-wide", false, "", "");
    assert!(claimed(a.claim(T, "screen-read", false, "Bash", "ls", true, SystemTime::now())), "a box with its command read is not held up");
    backdate_hold(&folder, "screen-wide", HELD_GUARD + Duration::from_secs(1));
    a.seen(T, Some(("screen-next", false, "", "")));
    assert!(!folder.join(fnv1a("screen-wide")).exists(), "after the guard another clipped box clears it as before");
}

#[test]
fn an_old_claim_file_without_a_hold_time_still_reads() {
    let (_d, cache, folder) = setup();
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(fnv1a(ID)), br#"{"id":"box-1","tool":"Bash","command":"ls","held":true}"#).unwrap();
    let a = FeedAnswered::new(Some(&cache));
    assert!(a.is_claimed(T, ID, false, "Bash", "ls", true, SystemTime::now()), "a claim written by the previous build counts");
}

fn claimed(c: Claim) -> bool {
    c == Claim::Got
}

// Notch polish (12-01, #12 comment 3): an identical second approval (same tool and command) has a NEW log request id
// (toolu_...). A claim whose key is CONFIRMED sent (`confirm`) and not held names a prompt that is over, so the new
// id is a new prompt and shows its note at once. A key still in flight (the up-to-8 s wait), a held key, and a
// screen id (the log may lag) keep the old rule: tool and command match, so a key never answers a prompt the user did
// not see.

const CMD: &str = "touch same.txt";

fn answered(a: &FeedAnswered, id: &str) {
    assert!(claimed(a.claim(T, id, true, "Bash", CMD, true, SystemTime::now())));
    a.confirm(T, id, true, "Bash", CMD);
}

#[test]
fn an_identical_reask_with_a_new_log_id_is_not_claimed() {
    let (_d, cache, _folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    answered(&a, "toolu_A");
    assert!(!a.is_claimed(T, "toolu_B", true, "Bash", CMD, true, SystemTime::now()), "a confirmed answer to A does not cover B");
    assert!(claimed(a.claim(T, "toolu_B", true, "Bash", CMD, true, SystemTime::now())), "so B can be answered");
}

#[test]
fn an_unconfirmed_claim_still_blocks_a_new_log_id() {
    let (_d, cache, _folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "toolu_A", true, "Bash", CMD, true, SystemTime::now()))); // the key is in flight
    assert!(a.is_claimed(T, "toolu_B", true, "Bash", CMD, true, SystemTime::now()), "A's key may still land: B shows no buttons");
    assert_eq!(a.claim(T, "toolu_B", true, "Bash", CMD, true, SystemTime::now()), Claim::Taken);
}

#[test]
fn seen_keeps_an_unconfirmed_claim_on_a_new_log_id() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "toolu_A", true, "Bash", CMD, true, SystemTime::now())));
    a.seen(T, Some(("toolu_B", true, "Bash", CMD)));
    assert!(folder.join(fnv1a("toolu_A")).exists(), "a key in flight is not evidence that its prompt left");
}

#[test]
fn hold_after_seen_removed_the_file_still_blocks() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    answered(&a, "toolu_A");
    std::fs::remove_file(folder.join(fnv1a("toolu_A"))).unwrap(); // as `seen` would, for B on screen
    a.hold(T, "toolu_A", true, "Bash", CMD); // A's key timed out after all
    assert!(a.is_claimed(T, "toolu_B", true, "Bash", CMD, true, SystemTime::now()), "the held key still blocks B");
}

#[test]
fn the_same_log_id_stays_claimed() {
    let (_d, cache, _folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    answered(&a, "toolu_A");
    assert!(a.is_claimed(T, "toolu_A", true, "Bash", CMD, true, SystemTime::now()));
}

#[test]
fn a_screen_id_box_stays_claimed_by_tool_and_command() {
    let (_d, cache, _folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    answered(&a, "toolu_A");
    assert!(a.is_claimed(T, "scr-123", false, "Bash", CMD, true, SystemTime::now()), "the log lags: cannot tell, stays claimed");
}

#[test]
fn a_screen_id_claim_still_blocks_a_log_id_box() {
    let (_d, cache, _folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "scr-1", false, "Bash", CMD, true, SystemTime::now())));
    a.confirm(T, "scr-1", false, "Bash", CMD);
    assert!(a.is_claimed(T, "toolu_B", true, "Bash", CMD, true, SystemTime::now()), "a screen-id claim never proves the prompt is over");
}

#[test]
fn a_held_claim_still_blocks_a_new_log_id() {
    let (_d, cache, _folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "toolu_A", true, "Bash", CMD, true, SystemTime::now())));
    a.hold(T, "toolu_A", true, "Bash", CMD);
    assert!(a.is_claimed(T, "toolu_B", true, "Bash", CMD, true, SystemTime::now()));
}

#[test]
fn seen_drops_a_log_claim_when_a_new_log_id_shows() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    answered(&a, "toolu_A");
    a.seen(T, Some(("toolu_B", true, "Bash", CMD)));
    assert!(!folder.join(fnv1a("toolu_A")).exists(), "A's key was confirmed and B shows: A's claim goes");
}

#[test]
fn an_old_claim_file_without_from_log_still_reads() {
    let (_d, cache, folder) = setup();
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(fnv1a(ID)), br#"{"id":"box-1","tool":"Bash","command":"ls","held":false}"#).unwrap();
    let a = FeedAnswered::new(Some(&cache));
    assert!(a.is_claimed(T, "toolu_B", true, "Bash", "ls", true, SystemTime::now()), "an old claim counts and, unconfirmed, blocks");
}

// Notch polish, outside review: a key still in flight (claimed, not yet confirmed or held) is not evidence that its
// prompt left, so a screen read that shows no box (the gap between prompt A and an identical re-ask, or a redraw) does
// not remove it. Without the claim, B (same tool and command, new log id) would show live buttons while A's key may
// still land on it.

#[test]
fn seen_with_no_box_keeps_a_claim_whose_key_is_in_flight() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "toolu_A", true, "Bash", CMD, true, SystemTime::now()))); // `approve` waits up to 8 s for the key
    a.seen(T, None);
    assert!(folder.join(fnv1a("toolu_A")).exists(), "no box on screen is no proof that A's key is done");
    assert!(a.is_claimed(T, "toolu_B", true, "Bash", CMD, true, SystemTime::now()), "so an identical re-ask B still shows no buttons");
}

#[test]
fn seen_with_no_box_removes_an_unconfirmed_claim_older_than_the_guard() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "toolu_A", true, "Bash", CMD, true, SystemTime::now())));
    age(&folder.join(fnv1a("toolu_A")), HELD_GUARD + Duration::from_secs(1)); // the run that made it is long gone
    a.seen(T, None);
    assert!(!folder.join(fnv1a("toolu_A")).exists(), "an abandoned claim does not outlive the guard");
}

#[cfg(unix)]
#[test]
fn a_confirmed_or_held_claim_file_stays_private() {
    use std::os::unix::fs::PermissionsExt;
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    let mode = |id: &str| std::fs::metadata(folder.join(fnv1a(id))).unwrap().permissions().mode() & 0o777;
    assert!(claimed(a.claim(T, "toolu_A", true, "Bash", CMD, true, SystemTime::now())));
    assert_eq!(mode("toolu_A"), 0o600, "the claim holds the approved command");
    a.confirm(T, "toolu_A", true, "Bash", CMD);
    assert_eq!(mode("toolu_A"), 0o600, "and still does once confirmed");
    a.hold(T, "toolu_A", true, "Bash", CMD);
    assert_eq!(mode("toolu_A"), 0o600, "and once held");
}

#[test]
fn confirm_after_the_claim_file_was_removed_still_marks_the_prompt_answered() {
    let (_d, cache, folder) = setup();
    let a = FeedAnswered::new(Some(&cache));
    assert!(claimed(a.claim(T, "toolu_A", true, "Bash", CMD, true, SystemTime::now())));
    std::fs::remove_file(folder.join(fnv1a("toolu_A"))).unwrap(); // another run's `seen` while the key was in flight
    a.confirm(T, "toolu_A", true, "Bash", CMD); // the key was typed after all
    assert!(a.is_claimed(T, "toolu_A", true, "Bash", CMD, true, SystemTime::now()), "A is still on screen: it shows as answered");
    assert!(!a.is_claimed(T, "toolu_B", true, "Bash", CMD, true, SystemTime::now()), "and it is a confirmed key: an identical B is a new prompt");
}
