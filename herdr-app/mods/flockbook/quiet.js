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
