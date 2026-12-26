'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// CARD1: the panels learn that Acira's safety server went away / came back, so a "can't be reached" card can turn into "it is back" by itself. The message is STATE ONLY ({type:'guard-link', away}):
// no address, no error text, no account. It is the link's own 'away' / 'back' / 'online' event forwarded; nothing here looks at the network (the look for the server is the core's, guard/task-lifecycle.ts
// watchBack, and it runs only while the link is away). A change that repeats the last state is not sent again.
/**
 * @param {{ link: { on(cb: (e: { type: string }) => void): () => void } | null | undefined, bridge: () => { pushShell(message: unknown, targets?: unknown[]): void } | null }} deps
 * @returns {() => void} stops listening
 */
function createGuardLinkPush(deps) {
  if (!deps || !deps.link || typeof deps.link.on !== 'function') return () => {};
  let last;
  return deps.link.on((e) => {
    if (!e || (e.type !== 'away' && e.type !== 'back' && e.type !== 'online')) return;
    const away = e.type === 'away';
    if (last === away) return;
    last = away;
    const b = deps.bridge();
    if (!b) return;
    try { b.pushShell({ type: 'guard-link', away }); } catch { /* a closing panel */ }
  });
}

module.exports = { createGuardLinkPush };
