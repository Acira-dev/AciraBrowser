'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Is this page going away? A page that is being closed is destroyed a few milliseconds AFTER its debugger session ends ("target closed"), and in between
// webContents.isDestroyed() still says false. Attaching the debugger again to such a page, or sending it claim commands, takes the whole browser down
// (Q's APR-detach-during-submit: the run's cleanup sent Emulation.setFocusEmulationEnabled to a tab the person had just closed). Everything in the agent
// shell that would attach to a page or talk to one after its session ended asks here first.
//   isGoing(wc)   true when the page is destroyed, or its debugger session ended with "target closed" less than SETTLE_MS ago
//   track(wc)     starts watching a page (done lazily by isGoing); safe on stand-ins that have no events
const SETTLE_MS = 1500;
/** desktop/page-debugger.cjs sets this on a page's webContents when it detaches its own debugger; a detach within OWN_DETACH_MS of it is ours, not a close. */
const OWN_DETACH = Symbol.for('acira.page-debugger.own-detach'), OWN_DETACH_MS = 1000;
const info = new WeakMap(); // webContents -> {closingAt, destroyed}

function track(wc) {
  let state = info.get(wc);
  if (state) return state;
  state = {closingAt: 0, destroyed: false};
  info.set(wc, state);
  try { wc.once('destroyed', () => { state.destroyed = true; }); } catch { /* a stand-in without events */ }
  // 14.10: a detach the page debugger made itself (the last lease let go: desktop/page-debugger.cjs marks it) is reported as "target closed" too, but the page stays: a task that
  // re-claimed the tab within SETTLE_MS (a follow-up queued while the first one ran) was refused with "That tab is not available". A real close still destroys the page.
  try { wc.debugger.on('detach', (_event, reason) => { if (/target closed/i.test(String(reason || '')) && !(Date.now() - (wc[OWN_DETACH] || 0) < OWN_DETACH_MS)) state.closingAt = Date.now(); }); } catch { /* no debugger events */ }
  return state;
}

function isDestroyed(wc) {
  try { return !wc || wc.isDestroyed(); } catch { return true; }
}

/** options.settleMs overrides how long after "target closed" the page is still treated as going (tests). */
function isGoing(wc, options = {}) {
  if (isDestroyed(wc)) return true;
  const state = track(wc);
  if (state.destroyed) return true;
  const settle = typeof options.settleMs === 'number' ? options.settleMs : SETTLE_MS;
  return state.closingAt > 0 && Date.now() - state.closingAt < settle;
}

/** Resolves true when the page was destroyed, false once it has outlived the settle window (it is alive: a crash or DevTools, not a close). */
async function settle(wc, options = {}) {
  const step = ms => new Promise(resolve => setTimeout(resolve, ms));
  while (isGoing(wc, options)) {
    if (isDestroyed(wc) || track(wc).destroyed) return true;
    await step(25);
  }
  return false;
}

module.exports = {isGoing, isDestroyed, settle, track, SETTLE_MS};
