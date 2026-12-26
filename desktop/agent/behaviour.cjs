'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Behaviour, main-process side (audit 99 SET-1 / 26.6, builder B8). THE one place the main process reads how Acira behaves.
// The rows (key, type, choices, default) are in behaviour-keys.json, shared with the agent view and the chrome. A row's value lives in the
// agent settings table under its own key (`behaviour.glow`), written by the Behaviour page through the existing `settings.set`; this module
// only READS, and reads at the moment a decision is made, so a flipped row changes behaviour at once with no restart.
//
//   const behaviour = require('./behaviour.cjs');
//   behaviour.read(store.settings, 'behaviour.glow')            // 'off' | 'subtle' | 'full'   (default 'full'; a bad stored value reads as the default)
//   behaviour.enabled(store.settings, 'behaviour.pointer')       // boolean rows
//   const b = behaviour.bind(store.settings); b.get('behaviour.sound'); b.snapshot();   // snapshot() = every row, for a push to the chrome
//
// `settings` is anything with `get(key, fallback)`: the agent store's `store.settings`, or the `settings` object the panel is given. A read never
// throws (no store, a failing store, an unknown key all give the default), so a gate can sit on a hot path.
//
// Security: these rows change what the SURFACE does (lights, where a chat opens, who is told). They never reach the engine's approval, policy,
// quarantine or input-guard decisions; a gate that would remove a check is a bug.

const {rows: ROWS} = require('./behaviour-keys.json');

/** Section 26 timing values in ONE block (audit rule: "easy to change"). Milliseconds unless the name says otherwise. */
const TIMING = Object.freeze({
  /** 26.4: a page Acira opened and the person never looked at is closed this long after the person read the answer. */
  closeUnopenedAfterMs: 60 * 60 * 1000,
  /** 26.4: a page counts as "looked at" after about this long as the active tab, or at once when shown beside the chat. */
  seenMs: 2000,
  /** FOLLOW: a page the agent opened and then left (it went on in another tab) is closed this long after it was left, unless the run needs it again; at the end of the run the leftovers close at once (not the page of the last action). */
  leftCloseMs: 60 * 1000,
  /** 26.4: pages never looked at are closed this long after the task ended when the answer was never read. */
  unreadCapMs: 24 * 60 * 60 * 1000,
  /** 26.4: how long closed pages stay listed and reopenable from the chat. */
  keepReopenableMs: 24 * 60 * 60 * 1000,
  /** STP-1: after the first Esc, the second one within this time stops the task. */
  escHintMs: 2000,
});

const KEYS = Object.freeze(Object.keys(ROWS));

const DEFAULTS = Object.freeze(Object.fromEntries(KEYS.map(key => [key, ROWS[key].default])));

/** The row a key names, or undefined for a key that is not a behaviour row. */
function rowOf(key) { return Object.prototype.hasOwnProperty.call(ROWS, key) ? ROWS[key] : undefined; }

/** A stored value, coerced to what the row allows: anything else is the row's default. */
function normalize(key, raw) {
  const row = rowOf(key);
  if (!row) return undefined;
  if (row.type === 'bool') return typeof raw === 'boolean' ? raw : row.default;
  if (row.type === 'choice') return row.choices.includes(raw) ? raw : row.default;
  return row.default;
}

/** The current value of one row. `settings` needs `get(key, fallback)`. Never throws. */
function read(settings, key) {
  const row = rowOf(key);
  if (!row) return undefined;
  try {
    if (!settings || typeof settings.get !== 'function') return row.default;
    return normalize(key, settings.get(key, row.default));
  } catch { return row.default; }
}

/** A boolean row: true or false (the default when unreadable). */
function enabled(settings, key) { return read(settings, key) === true; }

/** Every row's current value, {key: value}. What the chrome receives. */
function snapshot(settings) {
  const out = {};
  for (const key of KEYS) out[key] = read(settings, key);
  return out;
}

/** A getter bound to one settings object, for code that reads several rows. */
function bind(settings) {
  return Object.freeze({
    get: key => read(settings, key),
    enabled: key => enabled(settings, key),
    snapshot: () => snapshot(settings),
  });
}

/** True for a settings key this module owns (a gate can refresh itself when exactly these change). */
function isBehaviourKey(key) { return rowOf(key) !== undefined; }

module.exports = {ROWS, KEYS, DEFAULTS, TIMING, rowOf, normalize, read, enabled, snapshot, bind, isBehaviourKey};
