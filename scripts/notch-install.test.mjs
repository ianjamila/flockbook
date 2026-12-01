// scripts/notch-install.sh without a build or launchd: a fake `swift`, `codesign`, `launchctl` and `sleep` sit first on
// PATH, HOME is a temp folder. (A node test, not a shell one, like cdp-commands.test.mjs: it drives bash as a child.)
//   node --test scripts/notch-install.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "notch-install.sh");
const worlds = [];
after(() => { for (const w of worlds) rmSync(w, { recursive: true, force: true }); });

// Runs the installer in a fresh world. `codesign` = "ok" | "fail" | "verify-fail" (only
// `--verify` fails); `bootstrap` = "ok" | "fail" | "fail-twice" (the first two bootstraps fail, as launchd does while the old job goes away); `failSwap` makes the move of the new bundle into place fail; `oldPlist`
// puts a LaunchAgent plist on disk before the run. The old app holds the text OLD. `calls` = every launchctl call, one per line.
function install({ codesign = "ok", bootstrap = "ok", killedMidSwap = false, failSwap = false, oldPlist = false } = {}) {
  const w = mkdtempSync(join(tmpdir(), "notch-install-"));
  worlds.push(w);
  const apps = join(w, "home", "Applications");
  const oldBin = join(apps, "Flockbook Notch.app", "Contents", "MacOS", "flockbook-notch");
  mkdirSync(dirname(oldBin), { recursive: true });
  mkdirSync(join(w, "fake"));
  mkdirSync(join(w, "build"));
  writeFileSync(oldBin, "OLD");
  writeFileSync(join(w, "build", "flockbook-notch"), "NEWBIN");
  // a run killed between "mv app app.old" and "mv app.new app": the only copy of the app is the .old folder
  if (killedMidSwap) renameSync(join(apps, "Flockbook Notch.app"), join(apps, "Flockbook Notch.app.old"));
  const tool = (name, body) => { writeFileSync(join(w, "fake", name), `#!/bin/sh\n${body}\n`); chmodSync(join(w, "fake", name), 0o755); };
  tool("swift", `case "$*" in *--show-bin-path*) echo "${join(w, "build")}" ;; esac\nexit 0`);
  const calls = join(w, "launchctl.calls");
  writeFileSync(calls, "");
  if (oldPlist) { mkdirSync(join(w, "home", "Library", "LaunchAgents"), { recursive: true }); writeFileSync(join(w, "home", "Library", "LaunchAgents", "dev.flockbook.notch.plist"), "OLDPLIST"); }
  if (failSwap) tool("mv", 'case "$1" in *.new) echo "mv boom: disk full" >&2; exit 1 ;; esac\nexec /bin/mv "$@"');
  tool("codesign", codesign === "fail" ? 'echo "codesign boom: cannot sign" >&2\nexit 1'
    : codesign === "verify-fail" ? 'if [ "$1" = --verify ]; then echo "codesign boom: invalid signature" >&2; exit 1; fi\nexit 0' : "exit 0");
  const failTwice = 'if [ "$1" = bootstrap ]; then n=$(grep -c "^bootstrap " "' + calls + '"); if [ "$n" -le 2 ]; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi; fi\nexit 0';
  tool("launchctl", `echo "$*" >> "${calls}"\n` + (bootstrap === "fail-twice" ? failTwice : bootstrap === "fail" ? 'if [ "$1" = bootstrap ]; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi\nexit 0' : "exit 0"));
  tool("sleep", "exit 0");   // the 30 s of bootstrap retries must not take 30 s here
  const r = spawnSync("/bin/bash", [SCRIPT], { env: { HOME: join(w, "home"), PATH: `${join(w, "fake")}:/usr/bin:/bin` }, encoding: "utf8" });
  return { r, out: `${r.stdout}${r.stderr}`, calls: readFileSync(calls, "utf8").split("\n").filter(Boolean), oldBin, beside: readdirSync(apps).filter((n) => n !== "Flockbook Notch.app") };
}

test("a failing codesign leaves the old app in place, exits non-zero and shows codesign's message", () => {
  const { r, out, oldBin, beside } = install({ codesign: "fail" });
  assert.notEqual(r.status, 0);
  assert.match(out, /codesign boom/);
  assert.equal(readFileSync(oldBin, "utf8"), "OLD", "the Mac is never left without the app");
  assert.deepEqual(beside, [], "no half-built .new folder is left");
});

test("a good run puts the new app in and leaves nothing beside it", () => {
  const { r, oldBin, beside } = install();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(oldBin, "utf8"), "NEWBIN");
  assert.deepEqual(beside, []);
});

test("a launchd that never takes the job: non-zero, and every attempt's stderr is in the output", () => {
  const { r, out } = install({ bootstrap: "fail" });
  assert.notEqual(r.status, 0);
  assert.ok((out.match(/Input\/output error/g) || []).length >= 60, "one line per attempt (60) plus the final message");
});

test("a leftover .old that is the only copy is put back, not deleted, when the next run's build fails", () => {
  const { r, oldBin, beside } = install({ codesign: "fail", killedMidSwap: true });
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(oldBin, "utf8"), "OLD", "the app is back where it belongs");
  assert.deepEqual(beside, []);
});

// Catches: bootout stopped the running notch, a later step failed, the old app came back on disk but the agent stayed
// stopped, so the notch was gone from the screen until someone noticed.
test("a swap that fails after bootout puts the old app back, restarts the agent from the old plist", () => {
  const { r, out, calls, oldBin, beside } = install({ failSwap: true, oldPlist: true });
  assert.notEqual(r.status, 0);
  assert.match(out, /mv boom/);
  assert.equal(readFileSync(oldBin, "utf8"), "OLD", "the old app is back");
  assert.deepEqual(beside, []);
  assert.equal(calls.filter((c) => c.startsWith("bootstrap ")).length, 1, "one bootstrap, from the plist on disk");
  assert.match(out, /restarted the previous version/);
});

// Catches: with no plist on disk (first install) the cleanup must not call bootstrap on a missing file, but still tell the owner.
test("a failed swap with no plist on disk prints the manual line and does not call bootstrap", () => {
  const { r, out, calls } = install({ failSwap: true });
  assert.notEqual(r.status, 0);
  assert.equal(calls.filter((c) => c.startsWith("bootstrap ")).length, 0);
  assert.match(out, /Start it by hand:  launchctl bootstrap/);
});

// Catches: a new bundle that moved into place but does not verify (corrupt copy, signature lost in the move) stayed
// installed and launchd then started a broken app.
test("a bundle that fails codesign --verify after the move is a failed swap: the old app is back and the exit is non-zero", () => {
  const { r, out, oldBin, beside } = install({ codesign: "verify-fail" });
  assert.notEqual(r.status, 0);
  assert.match(out, /invalid signature/);
  assert.equal(readFileSync(oldBin, "utf8"), "OLD");
  assert.deepEqual(beside, []);
});

// Catches: the success path losing its restart (the cleanup's bootstrap must not run, or run twice, after a good start).
test("a good run bootstraps exactly once and prints no manual line", () => {
  const { r, out, calls } = install({ oldPlist: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(calls.filter((c) => c.startsWith("bootstrap ")).length, 1);
  assert.doesNotMatch(out, /Start it by hand/);
});

// Catches: one bootstrap right after the asynchronous bootout fails with an I/O error for several seconds, so a cleanup
// that tries once leaves the notch stopped after a failed install although the old app is back.
test("a failed swap restarts the previous version even when launchd needs a few tries, and prints no manual line", () => {
  const { r, out, calls, oldBin } = install({ failSwap: true, oldPlist: true, bootstrap: "fail-twice" });
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(oldBin, "utf8"), "OLD");
  assert.equal(calls.filter((c) => c.startsWith("bootstrap ")).length, 3, "two failures, then the start");
  assert.match(out, /restarted the previous version/);
  assert.doesNotMatch(out, /Start it by hand/);
});

// Catches: a cleanup that cannot restart the agent staying silent: the owner needs the exact line to run.
test("a failed swap with a launchd that never takes the job retries about 20 times and then prints the manual line", () => {
  const { r, out, calls } = install({ failSwap: true, oldPlist: true, bootstrap: "fail" });
  assert.notEqual(r.status, 0);
  assert.equal(calls.filter((c) => c.startsWith("bootstrap ")).length, 20);
  assert.doesNotMatch(out, /restarted the previous version/);
  assert.match(out, /Start it by hand:  launchctl bootstrap gui\/\d+ .*dev\.flockbook\.notch\.plist/);
});
