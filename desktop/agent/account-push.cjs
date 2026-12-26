'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// ACCT4: an account change (sign-in, sign-out, plan, allowance) is announced ONLY to the panels of the browser profile whose account it is. The message carries no account data (the
// panel reads its own profile's state again through the normal, profile-scoped call), so another profile's panel can neither receive nor learn it. A panel whose profile is unknown gets nothing.
/**
 * @param {{ panels: () => Iterable<any>, profileOf: (panel: any) => string | undefined, bridge: () => { pushShell(message: unknown, targets?: unknown[]): void } | null }} deps
 */
function createAccountPush(deps) {
  return function pushAccount(profileId) {
    if (typeof profileId !== 'string' || !profileId) return 0;
    const b = deps.bridge();
    if (!b) return 0;
    const targets = [];
    for (const panel of deps.panels()) {
      let own;
      try { own = deps.profileOf(panel); } catch { own = undefined; }
      const contents = panel && panel.contents;
      if (own === profileId && contents && !(contents.isDestroyed && contents.isDestroyed())) targets.push(contents);
    }
    if (!targets.length) return 0;
    b.pushShell({ type: 'account' }, targets);
    return targets.length;
  };
}

module.exports = { createAccountPush };
