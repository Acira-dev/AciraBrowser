'use strict';

// Timers and stopwatches for the island (15.1; src/features/island, typed in the address field or the search: src/ui/typedTimer.ts). Main keeps them, so one outlives the tab it was typed in and the interface's
// own reload. A timer is ONE end time and one wake-up, for the first that ends: nothing counts here, and what is on screen works its text out of the end time. In memory only; not in the browser's state.
const MOST = 6, LONGEST = 24 * 3600, WAKE = 2 ** 31 - 1;
function createIslandTimer({ emit = () => {}, now = Date.now, later = setTimeout, stop = clearTimeout } = {}) {
  let timers = [], wake = null, count = 0;
  const say = () => emit({ type: 'island', timers: timers.map(timer => ({ ...timer })) });
  /** Those that ran out are over; then the one wake-up for the next. Also after the computer slept, when the wake-up comes late. */
  function check(quiet = false) {
    if (wake) { stop(wake); wake = null; }
    const at = now(); let rang = false;
    for (const timer of timers) if (timer.length && !timer.over && timer.endsAt !== null && timer.endsAt <= at) { timer.over = true; timer.endsAt = null; timer.held = 0; timer.at = at; rang = true; }
    const next = Math.min(...timers.filter(timer => timer.length && timer.endsAt !== null).map(timer => timer.endsAt));
    if (Number.isFinite(next)) { wake = later(() => { wake = null; check(); }, Math.min(WAKE, Math.max(0, next - at))); if (wake && wake.unref) wake.unref(); }
    if (rang && !quiet) say();
    return rang;
  }
  function command(c) {
    const at = now(), timer = timers.find(item => item.id === c.id);
    if (c.action === 'list') { check(true); say(); return true; }
    if (c.action === 'start') {
      const length = Math.min(LONGEST, Math.max(0, Math.round(c.seconds || 0))) * 1000, id = `t${++count}`;
      timers = [{ id, name: String(c.label || '').slice(0, 60), endsAt: length ? at + length : null, held: null, length, since: length ? null : at, at }, ...timers].slice(0, MOST);
    } else if (!timer) return false;
    else if (c.action === 'hold') { if (timer.held !== null) return false; timer.held = timer.length ? Math.max(0, timer.endsAt - at) : at - timer.since; timer.endsAt = null; timer.since = null; }
    else if (c.action === 'go') { if (timer.held === null || timer.over) return false; if (timer.length) timer.endsAt = at + timer.held; else timer.since = at - timer.held; timer.held = null; }
    else if (c.action === 'more') {
      if (!timer.length) return false; const more = Math.min(LONGEST, Math.max(1, Math.round(c.seconds || 60))) * 1000;
      if (timer.over) { timer.endsAt = at + more; timer.held = null; timer.length = more; delete timer.over; } else { if (timer.held !== null) timer.held += more; else timer.endsAt += more; timer.length += more; }
    } else if (c.action === 'cancel') timers = timers.filter(item => item !== timer);
    else return false;
    check(true); say(); return true;
  }
  return { command, check, get timers() { return timers; }, dispose() { if (wake) stop(wake); wake = null; timers = []; } };
}
module.exports = { createIslandTimer, LONGEST };
