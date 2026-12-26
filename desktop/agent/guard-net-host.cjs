'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side: the glue between the agent core's connection layer (packages/agent-core/src/guard/net) and Electron's main process. It only supplies what the core cannot
// reach: the operating system's protected storage for the install key (the same safeStorageKeys the password vault and the contributor key use), Chromium's network stack
// (`net.fetch`, and `net.WebSocket` when this Electron has it, so the OS proxy and trust store apply) and the app's data folder. No decision logic, no network call at creation.
// `endpoint` is the configured `guard.endpoint`; without it the returned object is OFF and nothing is ever sent. Private and Tor profiles never reach this: the agent does not run there.
const path = require('node:path');

/** `core` is the loaded agent-core bundle, `electron` is require('electron') (its `net` and `safeStorage`), `dir` the app data folder (NOT a profile's). */
function createGuardNetHost({ core, electron, dir, endpoint = null, roots = [], settings, now }) {
  if (!core || typeof core.createGuardNet !== 'function') return null; // an older core bundle: the feature does not exist
  const { safeStorageKeys } = require('../passwords/vault.cjs');
  const net = electron && electron.net;
  const fetchOf = net && typeof net.fetch === 'function' ? (url, init) => net.fetch(url, init) : (url, init) => fetch(url, init);
  const WebSocket = net && typeof net.WebSocket === 'function' ? net.WebSocket : null;
  return core.createGuardNet({
    endpoint,
    roots, // KEY1: the pinned ROOT public keys of the build; the server's certified signing keys are learned from its answers
    dir: path.join(dir, 'guard'),
    keys: electron && electron.safeStorage ? safeStorageKeys(electron.safeStorage) : null,
    transportFactory: core.defaultTransportFactory({ fetch: fetchOf, WebSocket }),
    settings,
    now,
  });
}

module.exports = { createGuardNetHost };
