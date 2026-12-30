'use strict';
// Round 4 (S2), sync: the renderer bridge. Favorites and Customize live in the interface's own storage (localStorage), which the main process cannot read. So the section adapters ASK the interface of an open window, and the
// interface answers, over the two channels that already exist and nothing new:
//   main -> interface   the window's browser event (`emitBrowser`, 'acira:browser-event'): {type:'sync-bridge', id, op:'read'|'apply', kind:'favorites'|'favorite-icons'|'customize', profileId, value?}
//   interface -> main   the feedback request (`window.acira.feedback`, 'acira:feedback') on the sync.* path: {type:'sync.bridge-answer', profileId, id, ok, value?}
// An ask carries a random 128-bit id; only an answer that names a pending id AND the profile it was asked for is taken, the first one wins (every renderer of the window hears the event, one answers), and an ask nobody
// answers within `timeoutMs` ends as "waiting". With no window open there is nobody to ask: the adapter reports "waiting" (error code 'waiting': the engine shows it as a section that waits, not as a failure) and does
// nothing. Nothing here runs while sync is off: the engine refuses every sync.* request then, and the adapters are never asked to read.
//
// `value` of an ask/answer is plain JSON (items as renderer-items.cjs describes them); it is size-checked on both sides and never logged.
const crypto = require('node:crypto');
const { plainBytes, MAX_ITEMS_BYTES } = require('./sections/renderer-items.cjs');

const TIMEOUT_MS = 8000, MAX_PENDING = 16;
const KINDS = ['favorites', 'favorite-icons', 'customize'], OPS = ['read', 'apply'];
const ID = /^[a-f0-9]{32}$/;

const waiting = (why) => Object.assign(new Error(`The interface is not ready (${why}).`), { code: 'waiting' });

function createRendererBridge({ emit = () => false, random = crypto.randomBytes, setTimer = setTimeout, clearTimer = clearTimeout, timeoutMs = TIMEOUT_MS } = {}) {
  const pending = new Map();
  let sender = emit;

  /** Asks the interface of an open window. Resolves the answer's `value` (plain JSON); rejects with code 'waiting' (no window, no answer in time, a refusal) so the engine shows "waiting", never a failure. */
  function ask({ profileId, kind, op, value }) {
    if (!KINDS.includes(kind) || !OPS.includes(op) || typeof profileId !== 'string' || !profileId) return Promise.reject(Object.assign(new Error('Bad bridge ask.'), { code: 'failed' }));
    if (value !== undefined && plainBytes(value) < 0) return Promise.reject(Object.assign(new Error('Bad bridge value.'), { code: 'failed' }));
    if (pending.size >= MAX_PENDING) return Promise.reject(waiting('busy'));
    const id = random(16).toString('hex');
    return new Promise((resolve, reject) => {
      const entry = { profileId, kind, op, resolve, reject, timer: null };
      entry.timer = setTimer(() => { pending.delete(id); reject(waiting('no answer')); }, timeoutMs);
      entry.timer?.unref?.();
      pending.set(id, entry);
      let sent = false;
      try { sent = sender({ type: 'sync-bridge', id, op, kind, profileId, ...(value !== undefined ? { value } : {}) }) !== false; } catch { sent = false; }
      if (!sent) { clearTimer(entry.timer); pending.delete(id); reject(waiting('no window')); }
    });
  }

  /** The interface's answer: {profileId, id, ok, value?}. Returns true when it settled a pending ask. */
  function answer(request) {
    if (!request || typeof request !== 'object' || typeof request.id !== 'string' || !ID.test(request.id)) return false;
    const entry = pending.get(request.id);
    if (!entry || request.profileId !== entry.profileId) return false;
    pending.delete(request.id); clearTimer(entry.timer);
    if (request.ok !== true) { entry.reject(waiting('refused')); return true; }
    if (request.value === undefined || plainBytes(request.value, MAX_ITEMS_BYTES) < 0) { entry.reject(Object.assign(new Error('Bad answer.'), { code: 'failed' })); return true; }
    entry.resolve(request.value);
    return true;
  }

  return {
    ask, answer,
    /** Who delivers an ask to a window: `fn(event)` returns false when there is no window. */
    setSender(fn) { sender = typeof fn === 'function' ? fn : emit; },
    pending: () => pending.size,
    /** Settles every ask as waiting (a quit has begun, or sync was turned off). */
    clear() { for (const [id, entry] of pending) { clearTimer(entry.timer); entry.reject(waiting('stopped')); pending.delete(id); } },
  };
}

/** The one bridge of the app (sync-main.cjs gives it its sender; the engine's `sync.bridge-answer` route feeds it). */
const shared = createRendererBridge();

module.exports = { createRendererBridge, shared, TIMEOUT_MS, MAX_PENDING };
