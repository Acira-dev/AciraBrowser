'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Bitwarden as a vault bridge: an adapter from the interface in manager.cjs to the finished `../bitwarden-bridge.cjs` (bw CLI with the person's own session key, or the
// Agent Access `aac` CLI). All the safety work (no shell, session in memory only and passed through the child's environment, exact-origin re-check, fixed error text)
// lives there; this file only renames things and maps its error codes onto the shared BridgeError codes. It keeps the original's fixed messages (they say what to do).
const {createBitwardenBridge, BitwardenBridgeError} = require('../bitwarden-bridge.cjs');
const {BridgeError} = require('./cli-base.cjs');

const CODE_MAP = {
  no_cli: 'not_installed', native_required: 'needs_native', not_connected: 'not_connected', locked: 'locked', unauthenticated: 'needs_login', session_rejected: 'locked',
  timeout: 'timeout', aborted: 'cancelled', too_large: 'too_large', bad_output: 'bad_output', denied: 'denied', not_found: 'not_found', ambiguous: 'ambiguous',
  origin_mismatch: 'origin_mismatch', totp_unavailable: 'unsupported', unknown_handle: 'not_found',
};
/** Keeps the original's fixed message (it tells the person what to do), on a shared code. */
const mapError = error => (error instanceof BridgeError ? error : error instanceof BitwardenBridgeError ? new BridgeError(CODE_MAP[error.code] || 'failed', error.message) : new BridgeError('failed'));
const guard = fn => async (...args) => { try { return await fn(...args); } catch (error) { throw mapError(error); } };

/** How to set it up on this system. A command stands here only where the maker's own page gives it for that system; elsewhere the step names the maker's address. Windows keeps every word. */
function setupGuide(platform = process.platform) {
  const win = platform === 'win32', mac = platform === 'darwin';
  return {
    title: 'Bitwarden',
    ...(win ? {install: 'winget install Bitwarden.CLI'} : mac ? {} : {install: 'sudo snap install bw'}),
    steps: [
      win ? 'Install the native Bitwarden CLI with the command above (the npm version cannot be used).'
        : mac ? 'Install the Bitwarden CLI (bw) by following bitwarden.com/help/cli.'
          : 'Install the Bitwarden CLI (bw) with the command above, or follow bitwarden.com/help/cli.',
      'In your own terminal run: bw login',
      'Then run: bw unlock --raw  and paste the long key it prints into the box below. It stays in memory only and is gone when you disconnect or close Acira. Acira never asks for your master password.',
      'Or use Bitwarden Agent Access (aac) if you have it: run aac listen in a terminal and choose Connect with Agent Access.',
    ],
  };
}

function create(options = {}) {
  const bw = createBitwardenBridge(options);
  const detect = guard(async ({refresh, signal} = {}) => {
    const found = await bw.detect({refresh, signal});
    const bwReady = Boolean(found.bw && !found.bw.needsNative), aacReady = Boolean(found.aac && !found.aac.needsNative);
    const shim = [found.bw, found.aac].find(entry => entry && entry.needsNative);
    return {installed: bwReady || aacReady, ...(found.bw && found.bw.version ? {version: found.bw.version} : {}), ...(!bwReady && !aacReady && shim ? {note: String(shim.hint || '').slice(0, 200)} : {}), via: bwReady ? 'bw' : aacReady ? 'aac' : undefined};
  });
  const status = guard(async ({refresh, signal} = {}) => {
    const s = await bw.status({refresh, signal});
    const state = s.state === 'no_cli' ? 'not_installed' : s.state === 'unauthenticated' ? 'needs_login' : s.state;
    return {state, connected: state === 'unlocked', ...(s.message ? {message: String(s.message).slice(0, 200)} : {}), ...(s.hint && state === 'not_installed' ? {message: String(s.hint).slice(0, 200)} : {})};
  });
  return {
    id: 'bitwarden', name: 'Bitwarden', kind: 'cli', connectNeeds: 'session', setupGuide: setupGuide(options.platform),
    detect, status,
    connect: guard(async (input, {signal} = {}) => { await bw.connect(input, {signal}); return status({signal}); }),
    disconnect: guard(async ({signal, lock} = {}) => { await bw.disconnect({signal, lock: lock === true}); return status({signal}); }),
    findForOrigin: guard(async (origin, {signal} = {}) => {
      const rows = await bw.listForOrigin(origin, {signal});
      return (Array.isArray(rows) ? rows : []).map(r => ({handle: r.handle, origin: r.origin, usernameMasked: r.usernameMasked || '', ...(r.hasTotp ? {hasTotp: true} : {}), ...(r.deferred ? {deferred: true} : {})}));
    }),
    getSecretForFill: guard((handle, {origin, signal} = {}) => bw.getLogin(handle, {origin, signal})),
    getTotp: guard((handle, {origin, signal} = {}) => bw.getTotpCode(handle, {origin, signal})),
    forget() { try { Promise.resolve(bw.disconnect({})).catch(() => {}); } catch { /* ignore */ } },
    dispose() { bw.dispose(); },
    isConnected: () => bw.isConnected(),
    /** The original bridge, for the legacy `vault.bitwarden` channel. */
    legacy: bw,
  };
}

module.exports = {create, setupGuide};
