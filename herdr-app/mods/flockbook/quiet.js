// Bookkeeping no view draws: which copy is running a tick (its lock) and when a tick last ran. Every setShared makes
// Herdr redraw every copy of every mod (herdr.d.ts), and Flockbook's ~15 copies took ~70 ms to redraw; the ticks wrote
// these keys about once a second, so typing and tab switches stalled (owner 12-04, Herdr lag). They live here instead:
// module code runs once per source version and is shared by every copy (AGENTS.md), so one Map is seen by all copies
// of this build, and writing it redraws nothing. Not kept across a restart or a reload (a tick then simply runs).
// Values are copied in and out like Herdr's JSON store, so a caller can't change a stored lock by mutating it.
const mem = new Map();
const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export const quietGet = (key) => copy(mem.get(key));
export function quietSet(key, value) {
  if (value === null || value === undefined) mem.delete(key);
  else mem.set(key, copy(value));
  return null;
}
// Tests only: start from an empty store.
export function resetQuiet() { mem.clear(); }

// A heartbeat is a tick's own time ("looked at", "polled at") that changes every tick while nothing else did. Each one
// is kept here (no redraw) and written to shared state only when real data changed, or this often, so a restart
// finds a time at most this old (owner 12-04: a ~225 KB write every few seconds redrew every view). A reader in a
// running copy takes the time from here; one that finds nothing here (after a restart or a reload) uses the stored one,
// which is older by at most PERSIST_MS, so it can only read a gap a little longer than it was, never shorter.
export const PERSIST_MS = 60_000;
// `wroteAt`: the time the stored heartbeat holds. A little less than PERSIST_MS, so a tick a hair early does not wait
// a whole period more.
export const persistDue = (wroteAt, now) => !Number.isFinite(wroteAt) || now < wroteAt || now - wroteAt >= PERSIST_MS - 500;

// One copy at a time runs a tick whose result every copy shares (the screen sync, the notch writer): a claim of
// `token` (the copy's own) that runs out `ttl` ms after its last renewal, so a copy that is gone (its view closed, a
// reload) is taken over. True when `token` holds the claim after this call: it takes a free or run-out claim, and
// renews its own. A clock that moved back (the claim dated later than now) counts as run out.
export function quietClaim(key, token, now, ttl) {
  const c = mem.get(key);
  if (c && c.token !== token && c.at <= now && now - c.at < ttl) return false;
  mem.set(key, { at: now, token });
  return true;
}
