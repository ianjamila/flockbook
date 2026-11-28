// Card lines as the helper's `card` command returns them: the first three are the examples in docs/protocol.md
// ("card"), the rest are variants the notch's note rules (R6, R16) tell apart.
const opt = (label, extra = {}) => ({ detail: "", label, recommended: false, ...extra });
const q = (text, extra = {}) => ({ header: "Q", id: text, multi: false, options: [opt("Red", { detail: "warm", recommended: true }), opt("Blue", { detail: "cool" })], text, ...extra });
const question = (questions, extra = {}) => ({ agent: "claude", delivery: "picker", questions, state: "pending", toolUseId: "screen-1", ...extra });

export const approval = { command: "rm -rf build", kind: "approval", request: "toolu_01AB", title: "Bash command", tool: "Bash", type: "card" };
export const singleQuestion = { kind: "question", question: question([q("Pick a color?")]), request: "screen-1", type: "card", unread: 0 };
export const noCard = { type: "card" };

export const answeredApproval = { ...approval, answered: true };
export const clippedTitle = { ...approval, request: "toolu_clip1", title: "Command too long to show here. Read it in the terminal before you answer.", command: "echo hi" };
export const emptyCommand = { ...approval, request: "toolu_clip2", command: "" };
export const cutCommand = { ...approval, request: "toolu_clip3", command: `echo ${"x".repeat(40)}…` };
export const multiSelect = { ...singleQuestion, request: "screen-2", question: question([q("Pick colors?", { multi: true })]) };
export const twoQuestions = { ...singleQuestion, request: "screen-3", question: question([q("Pick a color?"), q("Pick a size?")]) };
export const unreadQuestion = { ...singleQuestion, request: "screen-4", unread: 1 };
export const blockedQuestion = { ...singleQuestion, request: "screen-5", blocked: "option" };
export const unknownKind = { kind: "plan", request: "plan-1", title: "Plan", type: "card" };
