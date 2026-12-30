// What the helper can do (sidecar.js hasCommand). Owner 12-30: "Clear & re-enter" was missing everywhere and its menu row did
// nothing: every screen waited for one shared answer, and the screen that had asked was gone before it came.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fake, log, reset } from "./stub/herdr.mjs";
import { hasCommand, forgetCommands } from "../mods/flockbook/sidecar.js";

const version = { code: 0, stderr: "", stdout: [{ type: "header", protocol: 1 }, { type: "version", commands: ["version", "reenter"] }, { type: "end", ok: true }].map((l) => JSON.stringify(l)).join("\n") };

test("an ask that never comes back does not hold the next one; a real answer is kept", async () => {
  reset(); forgetCommands();
  fake.exec = () => new Promise(() => {});
  void hasCommand("reenter");
  fake.exec = () => version;
  const got = await Promise.race([hasCommand("reenter"), new Promise((r) => setTimeout(r, 500, "stuck"))]);
  assert.equal(got, true);
  const asked = log.exec.length;
  assert.equal(await hasCommand("nope"), false);
  assert.equal(log.exec.length, asked, "not asked again");
});
