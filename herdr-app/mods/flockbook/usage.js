// Weekly usage left, at the bottom of the side bar (owner 11-15 s35): for each Claude account (the "accounts" setting)
// and for Codex, how much of the weekly limit is left. The limit belongs to the account, not the computer, so the
// reading shown is the account's figure from this computer or any connected machine: the helper's `usage` command (files
// only: no network, no credentials, nothing spent) is asked here every 60 s and on each connected machine every
// 120 s, and per account the latest week's lowest "left" wins (`newer`). Everything is kept in ONE shared key; render reads it with
// snapShared and calls no helper or host function (s33: Herdr cuts off a slow render).
import { shared, setShared, home, settings, readTextFile, exec, window as hostWindow } from "herdr";
import { quietGet, quietSet } from "./quiet.js";   // locks and last-ran times: no redraw (owner 12-04 lag)
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import * as sidecar from "./sidecar.js";
import { knownMachines } from "./machines.js";
import { accounts } from "./accounts.js";
import { snapShared } from "./parked.js";
import { palette } from "./statusline.js";

export const KEY_USAGE = "flockbook.usage";            // { sources: { [machine or ""]: { asked, lines } } }
const KEY_USAGE_BUSY = "flockbook.usage.busy";         // source -> when its ask began
export const USAGE_MS = 60_000;                        // this computer
export const USAGE_REMOTE_MS = 120_000;                // each connected machine
// Longer than the slowest ask: a remote read is the platform check + the command, each up to 35 s (s36 review P3).
const BUSY_MS = 90_000;
export const STALE_MS = 15 * 60_000;                   // older than this: "as of 2 h ago"
// An account's last reading is remembered this long after the helper stops giving one (owner 11-16).
export const REMEMBER_MS = 30 * 24 * 3600_000;
export const LOW = 15;                                 // under this % left: red
export const WARN = 40;                                // under this % left: amber; from here on green
// A click on an account opens its usage page (owner 11-15 s38) in the system browser (Chrome on the Mac). claude.ai
// shows the account signed in to the browser: the URL cannot pick one of two Claude accounts.
export const USAGE_URL = { claude: "https://claude.ai/settings/usage", codex: "https://chatgpt.com/codex/settings/usage" };
const LOCAL = "";

// Codes of a machine's answer that mean "not there": its readings go. Anything else (the link dropped) keeps the last.
const KEEP = new Set(["remote_failed", "no-core", "sidecar", "no-sidecar", "protocol"]);

// <usage-pure>
// Every reading from every source, each marked with where it was read: "" is this computer.
export function readings(data) {
  return Object.entries(data?.sources ?? {}).flatMap(([machine, s]) => (s?.lines ?? [])
    .filter((l) => l?.type === "usage" && (l.kind === "claude" || l.kind === "codex") && Number.isFinite(l.weekly?.left) && Number.isFinite(l.at))
    .map((l) => ({ ...l, machine })));
}
// A folder compared the same way on every machine: "\" as "/", no trailing slash (s36 review: Windows readings).
const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
const baseName = (p) => norm(p).split("/").pop();
// Two resets this close (seconds) are the same week; a new week is days later.
const SAME_WEEK_S = 3600;
const resetOf = (r) => (Number.isFinite(r.weekly?.resets_at) ? r.weekly.resets_at : null);
// Which reading is the account's (s38 live: each session re-saves its own last figure, so a newer reading can be an
// idle session's old one — the PC showed 32% left 52 s after the Mac's 20%). The latest week wins (a reading without a
// reset time loses to one with). Within one week (owner 11-17: a limit reset by hand keeps its reset date, so "the
// lowest left wins" kept the 6% from before the reset): the newest reply wins (`replied`, ms: when the figure was
// given, from a helper that knows it). A reading without `replied` was given at or before its `at`, so against one
// with it, it wins only when it is lower and its `at` is after that reply; two without it: the lowest "left", as
// before. Then the newest `at`; a tie goes to this computer.
const replyOf = (r) => (Number.isFinite(r.replied) ? r.replied : null);
const lowerLeft = (a, b) => (b.weekly.left !== a.weekly.left ? (b.weekly.left < a.weekly.left ? b : a) : null);
const newer = (a, b) => {
  if (!a) return b;
  const ra = resetOf(a), rb = resetOf(b);
  if (ra !== rb && (ra === null || rb === null || Math.abs(ra - rb) > SAME_WEEK_S)) return (rb ?? -Infinity) > (ra ?? -Infinity) ? b : a;
  const pa = replyOf(a), pb = replyOf(b);
  if (pa !== null && pb !== null) {
    if (pa !== pb) return pb > pa ? b : a;
  } else if (pa !== null || pb !== null) {
    const [known, unknown] = pa !== null ? [a, b] : [b, a];
    return unknown.at > replyOf(known) && unknown.weekly.left < known.weekly.left ? unknown : known;
  }
  const low = lowerLeft(a, b);
  if (low) return low;
  return b.at > a.at || (b.at === a.at && b.machine === LOCAL && a.machine !== LOCAL) ? b : a;
};
// A source's new answer plus the Claude readings it gave before and no longer does (owner 11-16: the status line
// records behind a reading are removed after 24 h, so an account with no session for a day dropped out of the answer
// and its row said no session had ever run). A remembered reading keeps its own `at`, so the row says how old it is,
// and a week that has since reset reads 100% left; it is let go REMEMBER_MS after it was read. Codex is not carried:
// its reading comes from session files nothing removes.
export function carry(prev, next, now = Date.now()) {
  const have = new Set(next.filter((l) => l?.kind === "claude").map((l) => norm(l.config)));
  const kept = (prev ?? []).filter((l) => l?.type === "usage" && l.kind === "claude" && l.config && !have.has(norm(l.config))
    && Number.isFinite(l.at) && now - l.at <= REMEMBER_MS);
  return [...next, ...kept];
}
// How many points lower than an older reading of the same week the shown one must be to say the limit was reset
// (owner 11-17; the helper's RESET_DROP): usage only goes down inside a week when the limit was reset.
export const RESET_DROP = 5;
// The winner with its reset note (`dropped_from`): the highest "used" (or note) of the readings of its week surely
// given before it (an older reply, or a file saved before it replied), when RESET_DROP above it; else the helper's own.
function withNote(best, all) {
  if (!best) return best;
  const w = replyOf(best);
  const rb = resetOf(best);
  const older = w === null ? [] : all.filter((r) => r !== best && resetOf(r) !== null && rb !== null && Math.abs(resetOf(r) - rb) <= SAME_WEEK_S
    && (replyOf(r) !== null ? replyOf(r) < w : r.at <= w));
  const own = Number.isFinite(best.dropped_from) ? [best.dropped_from] : [];
  const high = Math.max(-Infinity, ...own, ...older.map((r) => Math.max(r.weekly.used ?? 100 - r.weekly.left, Number.isFinite(r.dropped_from) ? r.dropped_from : -Infinity)));
  const used = best.weekly.used ?? 100 - best.weekly.left;
  const { dropped_from: _drop, ...rest } = best;
  return high >= used + RESET_DROP ? { ...rest, dropped_from: high } : rest;
}
// Claude accounts by email (a reading without one by its config folder's name); Codex by kind. { claude: [{ key, email,
// configs, reading }], codex: reading|null }; each account holds the newest reading and every config folder seen for it.
export function merge(list) {
  const accts = new Map();
  let codex = null;
  const codexAll = [];
  for (const r of list) {
    if (r.kind === "codex") { codex = newer(codex, r); codexAll.push(r); continue; }
    const key = r.email ? `mail:${String(r.email).toLowerCase()}` : `dir:${baseName(r.config)}`;
    const a = accts.get(key) ?? { key, email: null, configs: new Set(), reading: null, all: [] };
    if (r.email) a.email = r.email;
    if (r.config) a.configs.add(r.config);
    a.reading = newer(a.reading, r);
    a.all.push(r);
    accts.set(key, a);
  }
  const claude = [...accts.values()].map(({ all, ...a }) => ({ ...a, reading: withNote(a.reading, all) }));
  return { claude, codex: withNote(codex, codexAll) };
}
// An account's folder on this computer: the setting's config_dir, else the default ~/.claude.
export const folderOf = (a, list, homeDir) => {
  const c = a.config_dir ? String(a.config_dir) : null;
  if (c) return c.replace(/^~(?=[\\/]|$)/, homeDir ?? "~").replace(/[\\/]+$/, "");
  return `${homeDir ?? "~"}/.claude`;
};
// The rows to draw, in order: the "accounts" setting's accounts (matched by config folder; a reading from another
// machine matches by the folder's name), then any other Claude account found, then Codex. Each: { kind, id, title,
// email, folder, reading|null }.
export function rows(data, list, homeDir) {
  const m = merge(readings(data));
  const used = new Set();
  const setAccounts = list.length ? list : [{ mark: "default" }];
  const folders = setAccounts.map((a) => folderOf(a, list, homeDir));
  // Exact folders first for every row, then the folder's name for the rows still without one (s36 review P3: a row
  // matched by name took the reading a later row matches exactly).
  const hits = folders.map(() => null);
  const pass = (same) => folders.forEach((folder, i) => {
    if (hits[i]) return;
    const hit = m.claude.find((x) => !used.has(x.key) && [...x.configs].some((c) => same(c, folder)));
    if (hit) { used.add(hit.key); hits[i] = hit; }
  });
  pass((c, f) => norm(c) === norm(f));
  pass((c, f) => baseName(c) === baseName(f));
  const out = setAccounts.map((a, i) => {
    const hit = hits[i];
    return { kind: "claude", id: a.mark, name: a.name ?? null, folder: folders[i], email: hit?.email ?? null, reading: hit?.reading ?? null };
  });
  for (const x of m.claude.filter((y) => !used.has(y.key)).sort((p, q) => String(p.email ?? p.key).localeCompare(String(q.email ?? q.key)))) {
    const folder = [...x.configs][0] ?? null;
    out.push({ kind: "claude", id: x.key, name: null, folder, email: x.email, reading: x.reading });
  }
  out.push({ kind: "codex", id: "codex", name: null, folder: null, email: null, reading: m.codex });
  return out;
}
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const two = (n) => String(n).padStart(2, "0");
// "Sun 11:53" in local time.
export const clock = (sec) => { const d = new Date(sec * 1000); return `${DAYS[d.getDay()]} ${two(d.getHours())}:${two(d.getMinutes())}`; };
export const fullClock = (sec) => { const d = new Date(sec * 1000); return `${DAYS[d.getDay()]} ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
// How long until the reset (owner 11-15 s38), rounded down so it never says more is left than is: "in 6 d 21 h",
// "in 5 h 7 min", "in 42 min"; under a minute "in 1 min".
export function until(ms) {
  const m = Math.max(1, Math.floor(ms / 60_000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), min = m % 60;
  if (d > 0) return h > 0 ? `in ${d} d ${h} h` : `in ${d} d`;
  if (h > 0) return min > 0 ? `in ${h} h ${min} min` : `in ${h} h`;
  return `in ${min} min`;
}
// "5 min ago", "2 h ago", "3 d ago".
export function ago(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${Math.max(1, m)} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}
// What a row shows: { left (0..100 or null), right, line, low, tip }. A reset time already past: 100% left, whatever
// the old reading said (the limit started over). No reading: "—" and why.
export function figures(row, now = Date.now()) {
  const r = row.reading;
  const who = row.kind === "codex" ? "Codex" : row.email ?? row.name ?? baseName(row.folder) ?? "Claude";
  if (!r) {
    const why = row.kind === "codex" ? "no Codex session found" : "no recent Claude session with this account";
    return { left: null, right: "—", line: why, low: false, tip: `${who}: ${why}` };
  }
  const resets = Number.isFinite(r.weekly.resets_at) ? r.weekly.resets_at : null;
  const past = resets != null && resets * 1000 <= now;
  const left = past ? 100 : Math.max(0, Math.min(100, Math.round(r.weekly.left)));
  const age = now - r.at;
  const stale = age > STALE_MS;
  // Owner 11-17: a limit reset inside the week says so (the line, and what it was in the tooltip).
  const wasReset = !past && Number.isFinite(r.dropped_from);
  const base0 = past ? "reset since the last reading" : resets != null ? `resets ${clock(resets)} · ${until(resets * 1000 - now)}` : "reset time unknown";
  const base = wasReset ? `limit reset · ${base0}` : base0;
  const line = stale && !past ? `${base} · as of ${ago(age)}` : base;
  const from = r.machine ? r.machine : "this computer";
  // Owner 11-17: which session gave the figure, so a stuck one can be traced: its id's first part and its folder.
  const session = r.session ? `from session ${String(r.session).split("-")[0]}${r.cwd ? ` in ${baseName(r.cwd)}` : ""}` : null;
  const tip = [who, past ? "the weekly limit has reset since this reading" : `${r.weekly.used}% of the weekly limit used`,
    wasReset ? `the limit was reset this week (was ${r.dropped_from}% used)` : null,
    resets != null ? `${past ? "reset" : "resets"} ${fullClock(resets)}` : null, `read ${ago(age)} on ${from}`, session].filter(Boolean).join(" · ");
  return { left, right: `${left}% left`, line, low: !past && left < LOW, level: levelOf(left), tip };
}
// "ok" (green) from WARN % left, "warn" (amber) from LOW, "low" (red) below; null without a reading.
export const levelOf = (left) => (left == null ? null : left < LOW ? "low" : left < WARN ? "warn" : "ok");
// Owner 11-15 s38: the Flockbook theme is black and white (its warning colour is white too), so the block brings its
// own colours from the owner's VS Code palette (statusline.js `palette`): bright shades in dark mode, the darker
// ones in light mode, where the bright ones are too pale on white. Claude's clay and the palette's blue for the names.
const LEVEL_INDEX = { dark: { ok: 10, warn: 11, low: 9 }, light: { ok: 2, warn: 3, low: 1 } };
// Each Claude account its own shade, in the rows' order (owner 11-15 s38): Claude's clay, then the palette's magenta and
// cyan, repeating; none is a level colour.
const NAME_COLOUR = { dark: { claude: ["#d97757", 13, 14], codex: 12 }, light: { claude: ["#c15f3c", 5, 6], codex: 4 } };
export function usageColours() {
  const p = palette();
  const mode = settings()?.dark === false ? "light" : "dark";
  const pick = (v) => (typeof v === "number" ? p[v] : v);
  const level = Object.fromEntries(Object.entries(LEVEL_INDEX[mode]).map(([k, i]) => [k, p[i]]));
  const shades = NAME_COLOUR[mode].claude.map(pick);
  return { level, claude: (n) => shades[n % shades.length], codex: pick(NAME_COLOUR[mode].codex) };
}
// </usage-pure>

// ---- polling ----
function store(source, patch) {
  const d = shared(KEY_USAGE) ?? { sources: {} };
  setShared(KEY_USAGE, { ...d, sources: { ...d.sources, [source]: { ...(d.sources?.[source] ?? {}), ...patch } } });
}
// Asks one source if it is due; returns after the answer is kept. A failed ask keeps the last readings when only the
// link failed, and drops them when the helper there cannot answer (missing, older, unsupported, Never). A good answer
// keeps the last reading of a Claude account it no longer lists (`carry`).
async function ask(source, now, every) {
  const d = shared(KEY_USAGE);
  const was = d?.sources?.[source]?.asked;
  if (was && now - was < every - 500) return;
  const busy = quietGet(KEY_USAGE_BUSY) ?? {};
  if (busy[source] && now - busy[source] < BUSY_MS) return;
  quietSet(KEY_USAGE_BUSY, { ...busy, [source]: now });
  try {
    const a = await sidecar.call("usage", source === LOCAL ? [] : ["--machine", source, "--cache", sidecar.cachePath()]);
    if (a.error) store(source, { asked: now, ...(KEEP.has(a.error.code) ? {} : { lines: [] }) });
    else store(source, { asked: now, lines: carry(shared(KEY_USAGE)?.sources?.[source]?.lines, a.lines.filter((l) => l.type === "usage"), now) });
  } catch { /* the helper is away: the last readings stay */ }
  finally { const b = { ...(quietGet(KEY_USAGE_BUSY) ?? {}) }; delete b[source]; quietSet(KEY_USAGE_BUSY, b); }
}
// This computer, then each connected machine (a machine not connected is not asked, and its old readings stay: they
// are the freshest known until a newer one arrives). Once per USAGE_MS across every copy of the sidebar. `now`: tests.
// ---- which Chrome profile each account is signed in to (owner 11-15 s38) ----
// claude.ai shows the account the Chrome window is signed in to, and Chrome opens a link in its last-used profile, so
// the Work row opened the personal page. Each Claude account opens in the Chrome profile whose Google account has the
// same email (Chrome's Local State `profile.info_cache.<dir>.user_name`). Read by the poll at most every CHROME_MS
// into one shared key, so render and a click read no file.
export const KEY_CHROME = "flockbook.chrome.profiles";  // { at, emails: { [email lower-case]: profile dir } }
const CHROME_MS = 10 * 60_000;
const CHROME_WIN = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const isWindows = () => { try { return hostWindow()?.platform === "windows"; } catch { return false; } };
export const chromeLocalState = (homeDir, windows) => (windows
  ? `${homeDir}\\AppData\\Local\\Google\\Chrome\\User Data\\Local State`
  : `${homeDir}/Library/Application Support/Google/Chrome/Local State`);
// Every profile's signed-in email → its directory, from Local State's text; {} when unreadable.
function profileEmails(text) {
  let cache;
  try { cache = JSON.parse(text ?? "")?.profile?.info_cache; } catch { return {}; }
  const out = {};
  for (const [dir, p] of Object.entries(cache ?? {})) {
    const e = String(p?.user_name ?? "").trim().toLowerCase();
    if (e && !(e in out)) out[e] = dir;
  }
  return out;
}
export const profileFor = (text, email) => (email ? profileEmails(text)[String(email).toLowerCase()] ?? null : null);
export async function refreshChromeProfiles(now = Date.now()) {
  const was = shared(KEY_CHROME);
  if (was && now - (was.at ?? 0) < CHROME_MS) return;
  let text = null;
  try { text = await readTextFile(chromeLocalState(home(), isWindows())); } catch { text = null; }
  setShared(KEY_CHROME, { at: now, emails: profileEmails(text) });
}
// Opens `url` for a row: in the Chrome profile signed in with the row's email when one is known, else with the system
// browser (`cx.open_url`, synchronously, as a click must). A failed Chrome start falls back to the system opener.
function openUsage(row, url, cx) {
  const dir = row.kind === "claude" && row.email ? snapShared(KEY_CHROME)?.emails?.[String(row.email).toLowerCase()] : null;
  if (!dir) { cx.open_url?.(url); return; }
  const flag = `--profile-directory=${dir}`;
  const win = isWindows();
  const run = win ? exec(CHROME_WIN, [flag, url], { timeout: 15_000 }) : exec("/usr/bin/open", ["-na", "Google Chrome", "--args", flag, url], { timeout: 15_000 });
  Promise.resolve(run).then((r) => {
    if (r?.code !== 0) return win ? exec("cmd.exe", ["/c", "start", "", url]) : exec("/usr/bin/open", [url]);
    return null;
  }).catch(() => {});
}

export async function pollUsage(now = Date.now()) {
  refreshChromeProfiles(now).catch(() => {});
  const machines = knownMachines().filter((m) => m?.state === "connected" && m.name).map((m) => m.name);
  await Promise.all([ask(LOCAL, now, USAGE_MS), ...machines.map((n) => ask(n, now, USAGE_REMOTE_MS))]);
}

// ---- drawing ----
// The block: a heading per account, "Weekly" and what is left, a thin bar, the reset line. Reads the one shared key
// through snapShared; no host or helper call.
export function usageBlock(t, now = Date.now()) {
  const list = accounts();
  const all = rows(snapShared(KEY_USAGE), list, home());
  const c = usageColours();
  let claudeN = 0;                                      // the Claude rows' order, for their shades
  return v_flex().id("usage").flex_none().gap(8).mt(8).pt(10).px(10).border_t(1).border_color(t.border)
    .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Weekly usage left"))
    .children(all.map((row, i) => {
      const f = figures(row, now);
      const who = row.kind === "codex" ? null : row.email ?? row.name ?? baseName(row.folder);
      const url = row.kind === "codex" ? USAGE_URL.codex : USAGE_URL.claude;
      const tip = `${f.tip} · click to open ${row.kind === "codex" ? "Codex" : "claude.ai"} usage`;
      return v_flex().id(`usage-${i}`).gap(3).tooltip(tip).cursor_pointer().on_click((_e, cx) => openUsage(row, url, cx))
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(div().id(`usage-${i}-name`).flex_none().text_size(12).font_semibold().text_color(row.kind === "codex" ? c.codex : c.claude(claudeN++)).child(row.kind === "codex" ? "Codex" : "Claude"))
          .when(Boolean(who), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(who))))
        .child(h_flex().items_center().text_size(12)
          .child(div().flex_1().text_color(t.muted).child("Weekly"))
          .child(div().id(`usage-${i}-left`).text_color(f.level ? c.level[f.level] : t.foreground).child(f.right)))
        .child(div().id(`usage-${i}-bar`).w_full().h(4).rounded(2).bg(t.border).overflow_hidden()
          .when(f.left != null, (el) => el.child(div().id(`usage-${i}-fill`).h(4).rounded(2).bg(c.level[f.level]).w(`${f.left}%`))))
        .child(div().id(`usage-${i}-line`).text_size(10.5).text_color(t.muted).child(f.line));
    }));
}
