'use strict';
// 14.7: what a window puts on things that outlive it (the app, the system's theme and power, other windows' web contents) goes through here.
// Before this, each window added listeners of its own and closing it left most of them behind: Node warned from the second window on, a closed
// window's state was kept, and each page made later got one more input handler for every window ever opened.
// Two rules: on each such object there is ONE listener per event, shared by the open windows (so windows do not pile up on Node's limit), and a
// window's own handler comes off when the window closes; the shared listener goes with the last one.
// Keep this file ASCII only (main's script text stays one byte per character).

const SWEEP_EVERY = 64;
const shared = new WeakMap();   // object -> Map(event name -> {listener, rows}); weak, so a closed tab's contents stay free to go

function subscribe(emitter, name, handler) {
  let byName = shared.get(emitter);
  if (!byName) shared.set(emitter, byName = new Map());
  let hub = byName.get(name);
  if (!hub) {
    const rows = new Set();
    const listener = (...args) => {
      for (const row of [...rows]) {
        if (!rows.has(row)) continue;   // its window closed while this event was being handed out
        try { row.handler(...args); } catch (error) { console.warn('window listener ' + name + ': ' + (error && error.stack || error)); }   // one window's fault does not silence the others
      }
    };
    emitter.on(name, listener);
    byName.set(name, hub = { listener, rows });
  }
  const row = { handler };
  hub.rows.add(row);
  return row;
}

function unsubscribe(emitter, name, row) {
  const byName = shared.get(emitter), hub = byName && byName.get(name);
  if (!hub || !hub.rows.delete(row) || hub.rows.size) return;
  byName.delete(name);
  try { emitter.removeListener(name, hub.listener); } catch {}
}

/** One window's handlers. */
function createWindowListeners({ app, allContents }) {
  const kept = [];               // {emitter, name, row}: on objects that live as long as the app
  const onContents = new Set();  // {contents, name, row}: on web contents, both held weakly (the contents' own shared listener keeps the row)
  let added = 0, gone = false;
  /** A handler on an object that outlives the window. */
  function on(emitter, name, handler) { if (!gone) kept.push({ emitter, name, row: subscribe(emitter, name, handler) }); }
  function sweep() { for (const entry of onContents) { const contents = entry.contents.deref(); if (!contents || contents.isDestroyed()) onContents.delete(entry); } }
  function put(contents, name, handler) {
    if (gone) return;
    let row; try { row = subscribe(contents, name, handler); } catch { return; }
    onContents.add({ contents: new WeakRef(contents), name, row: new WeakRef(row) });
    if (++added % SWEEP_EVERY === 0) sweep();
  }
  /** `listen(contents, put)` for every web contents made from now on and, with `existing`, for those there already. `put(name, handler)` adds one. */
  function eachContents(listen, { existing = false } = {}) {
    if (gone) return;
    const one = contents => listen(contents, (name, handler) => put(contents, name, handler));
    if (existing) for (const contents of allContents()) one(contents);
    on(app, 'web-contents-created', (_event, contents) => one(contents));
  }
  /** For a part that takes the object itself and calls `on` on it (power-state.cjs with the power monitor). */
  const through = emitter => ({ on: (name, handler) => on(emitter, name, handler), isOnBatteryPower: () => emitter.isOnBatteryPower() });
  /** The window closed: everything of its own comes off. Nothing can be added after. */
  function dispose() {
    if (gone) return;
    gone = true;
    for (const { emitter, name, row } of kept.splice(0)) unsubscribe(emitter, name, row);
    for (const entry of onContents) { const contents = entry.contents.deref(), row = entry.row.deref(); if (contents && row && !contents.isDestroyed()) unsubscribe(contents, entry.name, row); }
    onContents.clear();
  }
  return { on, eachContents, through, dispose, held: () => ({ app: kept.length, contents: onContents.size }) };
}

module.exports = { createWindowListeners, SWEEP_EVERY };
