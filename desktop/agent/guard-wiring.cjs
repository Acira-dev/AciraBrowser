'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// WIRE1: the shell's side of Acira's guard server. `loadGuardWiring` answers the `guard` option of the agent core, or NULL.
// NULL (and guard-net-host.cjs is never even required, nothing is created, nothing is ever sent) unless the BUILD configures an endpoint. FIX2 (L1): the endpoint, the pinned ROOT public keys (KEY1) and the mode are
// NOT settings (a setting can be written by an agent, an import or a page-driven path); they come from the core's build configuration (`core.guardBuildConfig`, guard/build-config.ts: constants the release build
// fills in, empty here = off), and in a development build (a test data folder, ACIRA_BROWSER_TEST_DATA) from the development environment variables the core reads once (a release build compiles them out).
// The mode is off (default) | shadow | enforce and does not change while the process runs. KEY1: only the pinned ROOT keys come from the build; the server's signing keys are certified by them and arrive on its answers (the core's key chain), never taken on trust from an answer or a stored value.
// A plain http endpoint is accepted only on this computer (127.0.0.1 / localhost); everything else must be https.
// Test seam (test data folder only): ACIRA_GUARD_TEST_SESSION_FILE names a JSON file `{ "ref": "<opaque session reference>" }`; while it exists and is valid the person counts as signed in with that
// session reference, otherwise they are signed out. A normal build never reads it: the account is the cloud sign-in.
const fs = require('node:fs');
const { createReportPolicy } = require('./usage-choice.cjs'); // TELEM5

const MODES = new Set(['off', 'shadow', 'enforce']);

function normaliseMode(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return MODES.has(v) ? v : 'off';
}

function endpointOk(value) {
  try {
    const u = new URL(value);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]');
  } catch { return false; }
}

function rootsOk(list) {
  return Array.isArray(list) ? list.filter((k) => k && typeof k.kid === 'string' && typeof k.public_key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(k.public_key)).map((k) => ({ kid: k.kid, public_key: k.public_key })) : [];
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** INT2: a guard test switch (`name`, its `value` read by the caller) is honoured only in a test build of an UNPACKAGED checkout (see the RULED line below; what follows describes the first form, kept for history): the name is in desktop/test-hooks.cjs
 *  HOOK_ENV, which lockDown drops for a released program (on the person's profile and on a test profile) and keeps for the QA twin / a test copy. A name that list does not carry is ignored by every packaged
 *  build (a test sign-in file honoured by a shipped build would be a hole). An unpackaged checkout (the development rigs) keeps it. */
function testSwitch(electron, name, value) {
  if (value === undefined || value === '') return undefined;
  // RULED 10 Dec 2026 by the team: a PACKAGED app never takes a guard test switch, whatever the environment says (stricter than the first INT2 form, which asked the browser's
  // own hook list: reaching desktop/test-hooks.cjs from the agent broke the release bundle, and that list is the browser line's file). Only an unpackaged checkout keeps them.
  if (!(electron && electron.app && electron.app.isPackaged === false)) return undefined;
  return value;
}

/** `core` the loaded agent-core bundle, `electron`, `paths` ({userData, dir}), `env`, `log`, `appVersion`. FIX2 (L1): the endpoint, the pinned keys and the mode come from the BUILD configuration of the core
 *  (`core.guardBuildConfig`, packages/agent-core/src/guard/build-config.ts), read once; a development build may use environment variables there. NEVER from the settings (`store` is not read here). */
function loadGuardWiring({ core, electron, paths, env, log, appVersion }) {
  const testBuild = Boolean(env && env.ACIRA_BROWSER_TEST_DATA);
  if (!core || typeof core.createGuardNet !== 'function' || typeof core.createGuardWiring !== 'function' || typeof core.guardBuildConfig !== 'function') return null; // an older core bundle: the feature does not exist
  let config = null;
  try { config = core.guardBuildConfig({ development: testBuild }); } catch { config = null; }
  const endpoint = config && typeof config.endpoint === 'string' ? config.endpoint.trim() : '';
  if (!endpoint) { if (config && config.refused) { try { log('guard endpoint refused (https, or http on this computer in a development build only)'); } catch { /* log only */ } } return null; } // not configured: nothing is loaded, nothing is ever sent
  if (!endpointOk(endpoint)) { try { log('guard endpoint refused (https, or http on this computer only)'); } catch { /* log only */ } return null; }

  const fixedMode = normaliseMode(config.mode); // constant for the life of the process: no local writer can change it
  const modeOf = () => fixedMode;
  const roots = rootsOk(config.roots);

  const { createGuardNetHost } = require('./guard-net-host.cjs');
  const callTimeout = testBuild ? testSwitch(electron, 'ACIRA_GUARD_CALL_TIMEOUT_MS', env.ACIRA_GUARD_CALL_TIMEOUT_MS) : undefined; // INT2: through the browser's rule (testSwitch)
  const net = createGuardNetHost({ core, electron, dir: paths.userData, endpoint, roots, ...(callTimeout ? { settings: { callTimeoutMs: Number(callTimeout) || 10000 } } : {}) });
  if (!net) return null;

  let session;
  const sessionFile = testBuild ? testSwitch(electron, 'ACIRA_GUARD_TEST_SESSION_FILE', env.ACIRA_GUARD_TEST_SESSION_FILE) : undefined; // INT2: through the browser's rule (testSwitch)
  if (sessionFile) {
    const file = sessionFile;
    const ref = () => { const j = readJson(file); return j && typeof j.ref === 'string' && /^[A-Za-z0-9._~+/=-]{1,128}$/.test(j.ref) ? j.ref : ''; };
    // WIRE2: the file may also carry `token` (an access token, JWT shape); it is handed to the connection as the Authorization header and nowhere else
    const token = () => { const j = readJson(file); return j && typeof j.token === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(j.token) && j.token.length < 4096 ? j.token : null; };
    session = { signedIn: () => ref() !== '', sessionRef: () => ref(), credential: () => token() };
  }
  return {
    net,
    mode: modeOf,
    agentDir: paths.dir || null,
    ...(session ? { session } : {}),
    platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux',
    appVersion: appVersion || '0',
    // TELEM5: this build has Acira's server configured, so the report switch defaults to 'send' (only while the browser's own usage statistics are ON); when they are OFF nothing is sent whatever the setting says
    reportPolicy: createReportPolicy({ userDataDir: paths.userData, cloudConfigured: true }),
  };
}

module.exports = { loadGuardWiring, normaliseMode, endpointOk };
