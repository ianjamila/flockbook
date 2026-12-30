// The one block parser (blocks.js) that the drawing and the row height estimate share: fences as in CommonMark.
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitBlocks } from "../mods/flockbook/blocks.js";

const codes = (text) => splitBlocks(text).filter((b) => b.k === "code").map((b) => [b.lang, b.text]);

test("a ~~~ fence is a code box", () => {
  assert.deepEqual(codes("~~~\none\n~~~"), [["", "one"]]);
  assert.deepEqual(codes("~~~py\none\n~~~"), [["py", "one"]]);
});

test("an opening fence may have more words after the language", () => {
  assert.deepEqual(codes("```js title=a.js\nconst a = 1;\n```\nafter"), [["js", "const a = 1;"]]);
  assert.deepEqual(splitBlocks("```js title=a.js\nx\n```\nafter").map((b) => b.k), ["code", "md"]);
});

test("a closing fence is the same character, as long or longer, with nothing after it", () => {
  assert.deepEqual(codes("```\na\n```py\nb\n```"), [["", "a\n```py\nb"]]);   // "```py" inside does not close
  assert.deepEqual(codes("~~~\na\n```\nb\n~~~"), [["", "a\n```\nb"]]);        // a backtick line inside ~~~
  assert.deepEqual(codes("````\na\n```\nb\n````"), [["", "a\n```\nb"]]);      // a shorter fence inside a longer one
  assert.deepEqual(codes("```\na\n`````"), [["", "a"]]);                       // a longer one closes
});

test("a backtick fence's info has no backtick: ```a``` on one line is inline code, not a box", () => {
  assert.deepEqual(splitBlocks("```a``` text").map((b) => b.k), ["md"]);
});

test("a code box keeps its source lines, an empty box has none", () => {
  assert.deepEqual(splitBlocks("```\n```")[0].lines, []);
  assert.deepEqual(splitBlocks("```\n\n```")[0].lines, [""]);
  assert.deepEqual(splitBlocks("```\na\r\n\tb\n```")[0].lines, ["a\r", "\tb"]);
});

// Owner 11-13: "Copy all" for a re-entry prompt (chat.js footer).
test("reentryPrompt: the quote under a line naming the prompt, as written, without the quote marks", async () => {
  const { reentryPrompt } = await import("../mods/flockbook/blocks.js");
  const reply = "Recommended next step: start fresh with the prompt below.\n\nYes, clear: it saves rereads. Re-entry prompt (`--effort high`):\n\n"
    + "> Continue the auto-close work (`P arbiter needed --round 2`).\n> All in scope: (1) PR 2a.\n>\n> **Also worth considering (in scope):**\n> 1. Card link.\n";
  assert.equal(reentryPrompt(reply), "Continue the auto-close work (`P arbiter needed --round 2`).\nAll in scope: (1) PR 2a.\n\n**Also worth considering (in scope):**\n1. Card link.");
  // The quote starts on the next line too, and quotes split by a blank line are one prompt; text after the quote is not in it.
  assert.equal(reentryPrompt("**Resume prompt:**\n> one\n\n> two\n\nThat's all."), "one\n\ntwo");
  // A code fence under the line: its body.
  assert.equal(reentryPrompt("Re-entry prompt:\n\n```text\nContinue X.\n  - keep indent\n```\nafter"), "Continue X.\n  - keep indent");
  assert.equal(reentryPrompt("A prompt for a fresh session:\n~~~\nGo on.\n~~~"), "Go on.");
  // CRs dropped; "reentry" and "hand-off prompt" count.
  assert.equal(reentryPrompt("Reentry prompt:\r\n> a\r\n> b\r\n"), "a\nb");
  assert.equal(reentryPrompt("Hand-off prompt:\n> x"), "x");
});

test("reentryPrompt: none without a quote or fence under the line; a later mention is passed over", async () => {
  const { reentryPrompt } = await import("../mods/flockbook/blocks.js");
  assert.equal(reentryPrompt("I'll write a re-entry prompt when we stop."), null);
  assert.equal(reentryPrompt("The re-entry prompt is in the hand-off file:\n\nContinue the work."), null, "a plain paragraph under a sentence is not taken");
  assert.equal(reentryPrompt("I wrote the re-entry prompt.\nContinue the work."), null);
  assert.equal(reentryPrompt("Re-entry prompt:\n\n> \n>   \n"), null, "an empty quote is none");
  assert.equal(reentryPrompt("Re-entry prompt:"), null);
  assert.equal(reentryPrompt(""), null);
  assert.equal(reentryPrompt(null), null);
  assert.equal(reentryPrompt("> quoted re-entry prompt line\n> more"), null, "the naming line inside a quote is not the heading");
  assert.equal(reentryPrompt("Re-entry prompt:\n> the prompt\n\nCopy the re-entry prompt above into a fresh session."), "the prompt");
  assert.equal(reentryPrompt("Plain quote:\n> not a prompt"), null);
});

// Owner 11-28 (Finished screen, "no copy prompt button here"): a reply ended "---\n**Re-entry prompt**\n" + plain lines,
// no quote or fence, so the tab was Finished (the words are on screen) but Copy prompt found nothing.
test("reentryPrompt: a plain paragraph under a line that is only the prompt's name", async () => {
  const { reentryPrompt } = await import("../mods/flockbook/blocks.js");
  const body = "Finish the eaglewatch master sheet check: cleanup done 11-27.\nSTART HERE: ~/claude-memory/home/x.md → HAND-OFF s12.\nFull prompt: ~/claude-notes/handoffs/x.md — read it first.";
  assert.equal(reentryPrompt(`The cleanup is done.\n\nTop 3 optional: none open.\n\n---\n**Re-entry prompt**\n${body}`), body);
  assert.equal(reentryPrompt(`**Re-entry prompt:**\n\n${body}\n\nThat's all for today.`), body, "one paragraph; text after a blank line is not in it");
  assert.equal(reentryPrompt(`## Re-entry prompt\n${body}\n---\nfooter`), body, "a rule ends it");
  assert.equal(reentryPrompt(`Re-entry prompt (start it after 06:00 PHT on 11-28):\n${body}`), body);
  assert.equal(reentryPrompt("Re-entry prompt:\n\nContinue the work."), "Continue the work.");
  assert.equal(reentryPrompt("**Re-entry prompt**\n\n---\nafter"), null, "nothing but a rule under it");
  assert.equal(reentryPrompt("**Re-entry prompt**\n> quoted one"), "quoted one", "a quote under it is still taken as a quote");
});

// Owner 11-28 (second screenshot, "its still occuring bug"): 17 of 71 Finished-style replies of the week gave no prompt.
// Each case below is the shape of a real one.
test("reentryPrompt: the shapes real hand-off replies use", async () => {
  const { reentryPrompt } = await import("../mods/flockbook/blocks.js");
  const body = "Objective: ship PR B2.\nFull prompt: ~/claude-notes/handoffs/x.md — read it first.";
  // "Yes, clear" (CLAUDE.md "Clear vs continue") just above a fence or quote names it.
  assert.equal(reentryPrompt(`**Yes, clear.** This session is past 200k tokens.\n\n\`\`\`\n${body}\n\`\`\``), body);
  assert.equal(reentryPrompt(`**Clear vs continue:** yes, clear. A fresh start is cheaper.\n\n> Objective: ship PR B2.\n> Effort high.`), "Objective: ship PR B2.\nEffort high.");
  // "▎" (the terminal's quote bar, copied) is a quote mark; inside a fence too, it is taken off.
  assert.equal(reentryPrompt("**Yes, clear**, after the click test.\n\n▎ Fix merge.\n▎ START HERE: memory x."), "Fix merge.\nSTART HERE: memory x.");
  assert.equal(reentryPrompt("**Yes, clear.** Only cleanup left.\n\n```\n▎ Finish the thread.\n▎ Effort medium.\n```"), "Finish the thread.\nEffort medium.");
  // A sentence ending "Re-entry (…):" with a list under it.
  const list = "- **Objective:** EagleWatch public copy.\n- **Full prompt:** `~/claude-notes/handoffs/ew-public-copy.md` — read it first.";
  assert.equal(reentryPrompt(`Closed: 5b.\n\n**Yes, clear.** The hand-off is up to date. Re-entry (I can't clear it for you):\n${list}`), list);
  // A bold heading with a label; with two, the last one.
  assert.equal(reentryPrompt("**Re-entry prompt 1: Demand Chart**\nObjective: A.\n\n**Re-entry prompt 2: master sheet check**\nObjective: B."), "Objective: B.");
  // A paragraph that starts with the label: as written.
  assert.equal(reentryPrompt("**yes, clear:** the conversation is long.\n\nRe-entry: design step 2.\nSTART HERE: memory x."), "Re-entry: design step 2.\nSTART HERE: memory x.");
  // Talk about a prompt is none.
  assert.equal(reentryPrompt("The last line of the re-entry prompt stays as written:\n\n`Effort high`"), null);
  assert.equal(reentryPrompt("**Yes, clear.** Context is large.\n\nI updated the notes."), null, "yes, clear over a plain paragraph");
  assert.equal(reentryPrompt("Run it, then paste the output:\n\n```sh\nnpm test\n```"), null);
});

// flockbook#10 (owner 11-29, PC + Mac t9f): the short prompt as the reply's last paragraph, after a "---" rule, unlabelled.
test("reentryPrompt: an unlabelled last paragraph after a rule, naming its hand-off file", async () => {
  const { reentryPrompt } = await import("../mods/flockbook/blocks.js");
  const short = "Confirm #954 works live.\nSTART HERE: memory note cp-ruling-recommend-944 → HAND-OFF.\nFull prompt: ~/claude-notes/handoffs/cp-ruling-recommend-944.md — read it first\nEffort medium.";
  assert.equal(reentryPrompt(`**Still open**\n- x\n\n**Yes, clear.** The context is past 200k.\n\n---\n${short}`), short);
  assert.equal(reentryPrompt(`Done.\n\n---\n${short}\n`), short, "no \"Yes, clear\" needed; a trailing newline is fine");
  // Not taken: no hand-off file line, or more text after the paragraph, or no rule.
  assert.equal(reentryPrompt("Done.\n\n---\nConfirm #954 works live.\nEffort medium."), null, "no Full prompt line");
  assert.equal(reentryPrompt(`Done.\n\n---\n${short}\n\nOne more note.`), null, "not the reply's last paragraph");
  assert.equal(reentryPrompt(`Done.\n\n${short}`), null, "no rule above it");
});

test("replyHandoff: 'the re-entry prompt from my last message still applies' gives that reply's prompt", async () => {
  const { replyHandoff } = await import("../mods/flockbook/blocks.js");
  const r = (id, k, text) => ({ id, k, text });
  const before = [r("u", "user", "go"), r("a", "assistant", "Done.\n\nRe-entry prompt:\n\n> Continue X.\n> Full prompt: ~/claude-notes/handoffs/x.md"), r("f", "footer", "1")];
  const still = "Merged.\n\nThe re-entry prompt from my last message still applies, with #2641 now done.";
  assert.deepEqual(replyHandoff([...before, r("u2", "user", "merge"), r("a2", "assistant", still), r("f2", "footer", "2")]),
    { prompt: "Continue X.\nFull prompt: ~/claude-notes/handoffs/x.md", file: "~/claude-notes/handoffs/x.md" });
  assert.equal(replyHandoff([...before, r("u2", "user", "merge"), r("a2", "assistant", "Merged."), r("f2", "footer", "2")]), null, "no reference: none");
});

// Owner 11-13 follow-up: a reply that was only the fenced prompt + "The prompt is ready to paste." had no Copy all.
test("reentryPrompt: a block counts when the line under it speaks of the prompt, when it reads like one, or when asked for", async () => {
  const { reentryPrompt } = await import("../mods/flockbook/blocks.js");
  const fenced = "```\nContinue the auto-close work.\n1. Map C.\n```\n\nThe prompt is ready to paste. Exit this terminal with `/exit`, then paste it.";
  assert.equal(reentryPrompt(fenced), "Continue the auto-close work.\n1. Map C.");
  assert.equal(reentryPrompt("> Go on with PR 5.\n\nPaste this into the new session."), "Go on with PR 5.");
  // Reads like one: starts "Continue …" and is long; a short one or code starting with `continue;` is not.
  const long = ("Continue webshop PR #1945 " + "with the review rounds and the migration go ".repeat(5)).trim();
  assert.equal(reentryPrompt(`If you start fresh instead:\n> ${long}`), long);
  assert.equal(reentryPrompt("Note:\n> Continue later."), null, "short");
  assert.equal(reentryPrompt("```js\ncontinue;\n" + "x();\n".repeat(60) + "```"), null, "code that starts with continue;");
  // Asked for: the owner's message wanted a re-entry prompt, so the reply's block is it.
  assert.equal(reentryPrompt("```\nGo on.\n```", "can you give me a re-entry prompt?"), "Go on.");
  assert.equal(reentryPrompt("```\nGo on.\n```", "write me a resume prompt"), "Go on.");
  assert.equal(reentryPrompt("```\nGo on.\n```", "fix the bug"), null, "not asked: a plain code block is not a prompt");
  assert.equal(reentryPrompt("```sh\nnpm test\n```\n\nRun that, then tell me what fails."), null);
  assert.equal(reentryPrompt("> a quote\n\nThat's what the docs say."), null);
  // The last block that counts wins.
  assert.equal(reentryPrompt("Re-entry prompt:\n> first\n\nOr, shorter:\n\n```\nsecond\n```\n\nThat prompt is ready to paste."), "second");
});

// s19: the chat's Copy all and the Overview's Copy prompt share one finder over a feed's rows.
test("replyPrompt: the newest reply's prompt (its footer skipped), back to the owner's message only", async () => {
  const { replyPrompt, askBefore } = await import("../mods/flockbook/blocks.js");
  const r = (id, k, text, extra = {}) => ({ id, k, text, ...extra });
  const named = "Re-entry prompt:\n\n> Continue the work.";
  const rows = [r("u0", "user", "start"), r("a0", "assistant", "Re-entry prompt:\n\n> OLD."), r("f0", "footer", "9:00"),
    r("u1", "user", "go"), r("a1", "assistant", named), r("t1", "tools", ""), r("a1b", "assistant", "All done."), r("f1", "footer", "10:00")];
  assert.equal(replyPrompt(rows), "Continue the work.", "the last assistant text WITH a prompt in the newest reply");
  assert.equal(replyPrompt(rows, 2), "OLD.", "an explicit end: the reply that footer closes");
  assert.equal(replyPrompt(rows.slice(0, 7)), "Continue the work.", "no footer yet: the reply so far");
  assert.equal(replyPrompt([...rows, r("u2", "user", "thanks"), r("a2", "assistant", "Sure."), r("f2", "footer", "")]), null, "a newer reply without one");
  assert.equal(replyPrompt([...rows, r("u2", "user", "thanks")]), null, "the owner wrote after it");
  assert.equal(replyPrompt([r("x", "user", "hi", { from: "t9" }), r("a", "assistant", named)]), "Continue the work.", "another agent's message is not the owner's");
  // A bare fence counts only when the owner asked for a prompt (blocks.js reentryPrompt's `ask`).
  const fenced = "```\nPick up the parser work.\n```";
  assert.equal(replyPrompt([r("u", "user", "write me a re-entry prompt"), r("a", "assistant", fenced)]), "Pick up the parser work.");
  assert.equal(replyPrompt([r("u", "user", "show the snippet"), r("a", "assistant", fenced)]), null);
  assert.equal(replyPrompt([r("x", "user", "write me a re-entry prompt", { from: "t9" }), r("a", "assistant", fenced)]), null, "another agent asking is not the owner asking");
  assert.equal(askBefore([r("u", "user", "go"), r("x", "user", "prompt?", { from: "t9" })], 2), "go", "passes over another agent's message");
  assert.equal(askBefore(rows, 7), "go");
  assert.equal(askBefore(rows, 3), null, "a footer first: no ask");
  assert.equal(replyPrompt([]), null);
});

// s27 (owner 11-14 "make re entry prompts as handoffs ... just add a button if the user wants the long re entry
// message"): a short prompt names the full one's file, ~/claude-notes/handoffs/<topic>.md. handoffFile finds it.
test("handoffFile: the hand-off file a re-entry prompt names, or null", async () => {
  const { handoffFile, expandHome } = await import("../mods/flockbook/blocks.js");
  assert.equal(handoffFile("Continue X.\nFull prompt: ~/claude-notes/handoffs/flockbook-s27.md — read it first."), "~/claude-notes/handoffs/flockbook-s27.md");
  assert.equal(handoffFile("Read `~/claude-notes/handoffs/a_b.2.md` first"), "~/claude-notes/handoffs/a_b.2.md", "in backticks");
  assert.equal(handoffFile("Full prompt: /home/you/claude-notes/handoffs/x.md."), "/home/you/claude-notes/handoffs/x.md", "absolute, a full stop after it");
  assert.equal(handoffFile("see (~/notes/handoffs/y.md)"), "~/notes/handoffs/y.md", "any folder named handoffs");
  assert.equal(handoffFile("**~/claude-notes/handoffs/z.md**"), "~/claude-notes/handoffs/z.md", "in bold");
  assert.equal(handoffFile("~/claude-notes/handoffs/one.md then ~/claude-notes/handoffs/two.md"), "~/claude-notes/handoffs/one.md", "the first");
  assert.equal(handoffFile("~/claude-notes/handoffs/../secrets.md"), null, "no way out of the folder");
  assert.equal(handoffFile("~/claude-notes/handoffs/sub/x.md"), null, "a file right in handoffs/ only");
  assert.equal(handoffFile("~/claude-notes/notes/x.md"), null, "not a hand-off folder");
  assert.equal(handoffFile("~/claude-notes/handoffs/x.txt"), null, "markdown only");
  assert.equal(handoffFile("relative claude-notes/handoffs/x.md"), null, "a relative path has no machine-independent meaning");
  assert.equal(handoffFile(""), null);
  assert.equal(handoffFile(null), null);
  assert.equal(expandHome("~/claude-notes/handoffs/x.md", "/Users/you"), "/Users/you/claude-notes/handoffs/x.md");
  assert.equal(expandHome("/abs/handoffs/x.md", "/Users/you"), "/abs/handoffs/x.md");
  assert.equal(expandHome("~/x.md", null), null, "no home known");
});

// s28 Fable 2: a web or file link is no hand-off file (a Windows tab would read "//host/…" as a network share).
test("handoffFile: a URL is not a hand-off file", async () => {
  const { handoffFile } = await import("../mods/flockbook/blocks.js");
  assert.equal(handoffFile("see https://github.com/a/handoffs/x.md"), null);
  assert.equal(handoffFile("see file:///home/you/handoffs/x.md"), null);
  assert.equal(handoffFile("see //host/share/handoffs/x.md"), null);
  assert.equal(handoffFile("see /a//handoffs/x.md"), null, "an empty segment");
  assert.equal(handoffFile("Full prompt: /home/you/claude-notes/handoffs/x.md"), "/home/you/claude-notes/handoffs/x.md");
});
// s28 Fable 7: a prompt naming no file, in a reply naming two different ones: which one is meant can't be told.
test("replyHandoff: two different files in the reply and none in the prompt → no file", async () => {
  const { replyHandoff } = await import("../mods/flockbook/blocks.js");
  const text = "I read ~/claude-notes/handoffs/old.md and wrote ~/claude-notes/handoffs/new.md.\n\nRe-entry prompt:\n\n> Continue the work.";
  const h = replyHandoff([{ id: "u", k: "user", text: "go" }, { id: "a", k: "assistant", text }, { id: "f", k: "footer", text: "1" }]);
  assert.equal(h?.prompt?.startsWith("Continue the work."), true);
  assert.equal(h.file, null);
  const one = "Wrote ~/claude-notes/handoffs/new.md (twice: ~/claude-notes/handoffs/new.md).\n\nRe-entry prompt:\n\n> Continue the work.";
  assert.equal(replyHandoff([{ id: "u", k: "user", text: "go" }, { id: "a", k: "assistant", text: one }])?.file, "~/claude-notes/handoffs/new.md");
});

test("replyHandoff: the newest reply's prompt and the file it (or its reply) names", async () => {
  const { replyHandoff } = await import("../mods/flockbook/blocks.js");
  const r = (id, k, text) => ({ id, k, text });
  const short = "Done.\n\nRe-entry prompt:\n\n> Continue the work.\n> Full prompt: ~/claude-notes/handoffs/w.md — read it first.";
  assert.deepEqual(replyHandoff([r("u", "user", "go"), r("a", "assistant", short), r("f", "footer", "1")]),
    { prompt: "Continue the work.\nFull prompt: ~/claude-notes/handoffs/w.md — read it first.", file: "~/claude-notes/handoffs/w.md" });
  const outside = "Full prompt written to ~/claude-notes/handoffs/v.md.\n\nRe-entry prompt:\n\n> Continue.";
  assert.deepEqual(replyHandoff([r("u", "user", "go"), r("a", "assistant", outside)]), { prompt: "Continue.", file: "~/claude-notes/handoffs/v.md" }, "named in the reply around the prompt");
  assert.deepEqual(replyHandoff([r("u", "user", "go"), r("a", "assistant", "Re-entry prompt:\n\n> Continue.")]), { prompt: "Continue.", file: null });
  assert.equal(replyHandoff([r("u", "user", "go"), r("a", "assistant", "No prompt; ~/claude-notes/handoffs/v.md exists.")]), null, "no prompt, no hand-off");
  assert.deepEqual(replyHandoff([r("u", "user", "go"), r("a", "assistant", short), r("f", "footer", "1"), r("u2", "user", "x")], 2).file, "~/claude-notes/handoffs/w.md", "an explicit end");
});

// Owner 12-13 (#88 and #97 tabs read "hand-off given" but the Finished screen said "No re-entry prompt"): CLAUDE.md
// gives each prompt in its own UNLABELLED fence, the short one naming "Full prompt: …/handoffs/<topic>.md".
test("replyHandoff: an unlabelled fence with a Full prompt line is the prompt; the last such block wins", async () => {
  const { replyHandoff } = await import("../mods/flockbook/blocks.js");
  const long = "Objective: finish the thing.\nState: draft.\nFull prompt: ~/claude-notes/handoffs/topic.md";
  const short = "Finish the thing.\nFull prompt: ~/claude-notes/handoffs/topic.md\nSTART HERE: run the tests";
  const text = `Done.\n\n\`\`\`\n${long}\n\`\`\`\n\n\`\`\`\n${short}\n\`\`\``;
  const h = replyHandoff([{ id: "u", k: "user", text: "go" }, { id: "a", k: "assistant", text }]);
  assert.equal(h?.prompt, short);
  assert.equal(h.file, "~/claude-notes/handoffs/topic.md");
  const code = "Here is the code:\n\n```\nconst handoffs = '/handoffs/';\n```";
  assert.equal(replyHandoff([{ id: "u", k: "user", text: "go" }, { id: "a", k: "assistant", text: code }]), null, "a plain code block is no prompt");
});

// Owner 12-14 (Finished screen "What was done" box): the bullets under the task-end block's first item.
test("whatWasDone: the bullets under the label, in each label shape; stops at the next item; null when absent", async () => {
  const { whatWasDone, replyHandoff } = await import("../mods/flockbook/blocks.js");
  assert.equal(whatWasDone("**What was done**\n- Fixed the list.\n- Added a button.\n\n**Next step** — merge."), "- Fixed the list.\n- Added a button.");
  assert.equal(whatWasDone("## What was done\n\n- One thing.\n\nSome closing words."), "- One thing.");
  assert.equal(whatWasDone("1. **What was done**\n   - One.\n   - Two.\n2. **Next step** — merge."), "- One.\n- Two.");
  assert.equal(whatWasDone("Nothing like that here.\n- a bullet"), null);
  const text = "**What was done**\n- Ported the edits.\n\n```\nGo on.\nFull prompt: ~/claude-notes/handoffs/t.md\n```";
  assert.equal(replyHandoff([{ id: "u", k: "user", text: "go" }, { id: "a", k: "assistant", text }])?.done, "- Ported the edits.");
});

// Owner 12-30 (a tab showed a complete and a short prompt, the button said "No re-entry prompt in its last reply"): words
// between "Full prompt:" and the path, and the path on the next line (prompts are kept to 48 characters a line).
test("replyHandoff: a prompt whose Full prompt line has words before the path, or the path on the next line", async () => {
  const { replyHandoff } = await import("../mods/flockbook/blocks.js");
  const ask = (text) => replyHandoff([{ id: "u", k: "user", text: "go" }, { id: "a", k: "assistant", text }]);
  const short = "Objective: write the build plan for the\n  approved page (Part 1).\nFull prompt: read it first\n  ~/claude-notes/handoffs/topic.md\nEffort/model: high, opus";
  const h = ask(`Done.\n\nComplete prompt:\n\n\`\`\`\nObjective: the long one.\nFull prompt: read it first\n  ~/claude-notes/handoffs/topic.md\n\`\`\`\n\nShort prompt:\n\n\`\`\`\n${short}\n\`\`\``);
  assert.deepEqual(h, { prompt: short, file: "~/claude-notes/handoffs/topic.md" }, "the short one, the last, wins");
  assert.equal(ask("Go on.\n\n```\nGo on.\nFull prompt (read it first):\n~/claude-notes/handoffs/t.md\n```")?.file, "~/claude-notes/handoffs/t.md");
  assert.equal(ask("Log:\n\n```\nthe full prompt file was saved, see\n~/claude-notes/handoffs/t.md\n```"), null, "a block that only speaks of it");
});

// Owner 12-30 ("the button isn't there"): prompts keep to 48 characters a line, so the path is often split after a "/".
test("a hand-off path split over two lines is still the prompt's file", async () => {
  const { handoffFile, reentryPrompt } = await import("../mods/flockbook/blocks.js");
  for (const split of ["~/claude-notes/handoffs/\n  ew-guide.md", "~/claude-notes/\n  handoffs/ew-guide.md", "in ~/claude-notes/handoffs/\new-guide.md"]) {
    const body = `Training videos: finish Module 1.\nFull prompt: ${split} (read first)\nEffort high.`;
    assert.equal(handoffFile(body), "~/claude-notes/handoffs/ew-guide.md", split);
    assert.equal(reentryPrompt(`All done.\n\n**Short prompt:**\n\n\`\`\`\n${body}\n\`\`\``), body, "the prompt itself is kept as written");
  }
  assert.equal(handoffFile("Files are in ~/claude-notes/handoffs/\n\nnotes.md"), null, "a blank line between: two things");
});
