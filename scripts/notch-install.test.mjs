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

// Runs the installer in a fresh world. `codesign` / `bootstrap` = "ok" | "fail". The old app holds the text OLD.
function install({ codesign = "ok", bootstrap = "ok", killedMidSwap = false } = {}) {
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
  tool("codesign", codesign === "fail" ? 'echo "codesign boom: cannot sign" >&2\nexit 1' : "exit 0");
  tool("launchctl", bootstrap === "fail" ? 'if [ "$1" = bootstrap ]; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi\nexit 0' : "exit 0");
  tool("sleep", "exit 0");   // the 30 s of bootstrap retries must not take 30 s here
  const r = spawnSync("/bin/bash", [SCRIPT], { env: { HOME: join(w, "home"), PATH: `${join(w, "fake")}:/usr/bin:/bin` }, encoding: "utf8" });
  return { r, out: `${r.stdout}${r.stderr}`, oldBin, beside: readdirSync(apps).filter((n) => n !== "Flockbook Notch.app") };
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
