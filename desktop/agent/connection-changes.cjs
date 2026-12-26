'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// R101 final (QA P1 #1): what is connected changes on ONE surface (Settings > Model, first-run setup, a key typed in another window's panel) and every OTHER open panel follows at once.
// A side panel that showed "Connect your AI to start" stayed there until it was closed and opened again, because only plan sign-ins announced themselves. Any connection change that went
// through (an AI saved, removed or adopted from a key found on this computer, a coding agent chosen) reads as the same `connectionsChanged` every panel already follows (panel.cjs
// `connectionsChanged`: providers and settings are read again, the New Tab's box follows). It starts nothing and sends nothing; a call that failed announces nothing.

/** The core channels that change which AI (or coding agent) the person has connected. */
const CHANGES = new Set(['providers.save', 'providers.remove', 'providers.useEnvKey', 'providers.setDefault', 'acp.select']);

/** `invoke` with the announcement after a successful connection change. `announce({id?, status})` reaches every panel; `log` is optional. The answer of `invoke` is returned untouched. */
function withConnectionAnnouncements(invoke, announce, log) {
  return (name, payload, ctx) => {
    const out = invoke(name, payload, ctx);
    if (!CHANGES.has(name)) return out;
    Promise.resolve(out).then(
      (result) => {
        try {
          const id = typeof (result && result.id) === 'string' ? result.id : payload && typeof payload.id === 'string' ? payload.id : undefined;
          announce({ ...(id ? { id } : {}), status: name === 'providers.remove' ? 'signed-out' : 'connected' });
        } catch (error) {
          if (typeof log === 'function') log('connections push failed', error && error.message);
        }
      },
      () => undefined,
    );
    return out;
  };
}

module.exports = { CHANGES, withConnectionAnnouncements };
