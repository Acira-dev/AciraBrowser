// SPDX-License-Identifier: AGPL-3.0-only
/* R101 UI-1 (spec 105 section 2.1, G-12): the ONE setting that says whether Acira's agent exists in this browser at all.
 *
 * OFF unless the person turned it on (first-run setup, or Settings > Acira): no toolbar mark, no New Tab AI mode, no side panel, no Chats,
 * no agent rows in menus, no Ask Acira shortcut, no background agent start. A profile that never chose reads OFF: someone updating Acira
 * gets exactly the browser they had, and nothing of the agent starts, loads or connects until they ask for it.
 *
 * This switch and the browser's AI-free mode are two SEPARATE things that never touch each other (founder, 21 Nov): AI-free mode removes other
 * people's AI from the web; this switch turns Acira's own agent on or off. Nothing in this file knows about AI-free mode.
 *
 * One file next to the other userData files, read synchronously and cached (the chrome's preload asks for it while a window loads, long
 * before the agent database exists, and a browser that never used the agent must not wake it to find out):
 *   <userData>/agent-switch.json   { "enabled": true|false, "at": 1763... }
 *
 * Readers: main (this module), the chrome through `aciraAgentic.state().enabled` / `aciraAgentic.agentSwitch()` (apps/desktop/acira-integration/chrome-preload.cjs),
 * the renderer through src/features/settings/agentSwitch.ts. Never read the file from anywhere else. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'agent-switch.json';

function parse(raw) {
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return { enabled: typeof value.enabled === 'boolean' ? value.enabled : undefined, at: Number.isFinite(value.at) ? value.at : 0 };
  } catch {
    return null;
  }
}

/** @param {{ userData: string, fsApi?: typeof fs, now?: () => number }} options */
function createAgentSwitch(options) {
  const { userData, fsApi = fs, now = Date.now } = options;
  // userData may be a function: the folder is asked for at every read and write, and the cache belongs to ONE file. main.cjs moves Electron's
  // userData to the profile folder after some modules have loaded; a switch bound to the folder of that earlier moment kept every profile's
  // answer in one shared file outside the profile (found 23 Nov: a test that turned the agent off turned it off for every test profile).
  const dirOf = () => (typeof userData === 'function' ? userData() : userData);
  // Windows: where the company's policy is (ProgramData's own record, the company's policy-file value) is asked WITHOUT waiting, but only for a person who turned the agent on (the switch's own
  // file says enabled) and when it is turned on later: with the agent off nothing runs, no program at all. A read that needs the answer earlier asks in the waiting way, so a late answer is
  // never taken for "no policy" (agent/managed-policy.cjs, windows-machine.ts). Nothing on other systems, nothing for a test switch (options.managed).
  const platform = options.platform || process.platform;
  let warmed = false;
  const warmIfOn = () => {
    if (warmed || platform !== 'win32' || options.managed || load().enabled !== true) return;
    warmed = true;
    try { (options.warm || (() => require('./managed-policy.cjs').warmManagedLocations?.()))(); } catch { /* the first read asks itself */ }
  };
  setTimeout(() => { try { warmIfOn(); } catch { /* never in the way */ } }, 0).unref?.();
  let cache = null; // { enabled: boolean|undefined, at: number }
  let cacheFile = '';
  const listeners = new Set();
  // ENTERPRISE control 2: an organisation can forbid the agent (managed policy agent.allowed = false). It is read from the machine's policy file at most every 2 s, and never starts anything: with the agent off nothing watches it.
  let managedAt = 0;
  let managedOk = true;
  let managedWhy = '';
  let told = null; // the effective answer the listeners know (null: nobody has asked yet)
  const managedAllows = (fresh) => {
    const t = now();
    if (!fresh && t - managedAt < 2000) return managedOk;
    managedAt = t;
    try { managedOk = options.managed ? options.managed() !== false : require('./managed-policy.cjs').managedAgentAllowed() !== false; } catch { managedOk = true; }
    managedWhy = '';
    if (!managedOk) try { managedWhy = String((options.managedWhy ? options.managedWhy() : require('./managed-policy.cjs').managedStatus().reason) || ''); } catch { /* no reason to show */ }
    return managedOk;
  };
  const load = () => {
    const file = path.join(dirOf(), FILE);
    if (cache && cacheFile === file) return cache;
    let raw = '';
    try {
      raw = fsApi.readFileSync(file, 'utf8');
    } catch {
      raw = '';
    }
    cache = (raw && parse(raw)) || { enabled: undefined, at: 0 };
    cacheFile = file;
    return cache;
  };
  const save = (next) => {
    const dir = dirOf();
    const file = path.join(dir, FILE);
    cache = next;
    cacheFile = file;
    try {
      fsApi.mkdirSync(dir, { recursive: true });
      const tmp = file + '.tmp';
      fsApi.writeFileSync(tmp, JSON.stringify({ enabled: next.enabled, at: next.at }), 'utf8');
      fsApi.renameSync(tmp, file);
      return true;
    } catch {
      return false; // read-only disk: the choice holds for this run
    }
  };
  return {
    /** The agent exists in this browser: only after the person turned it on. The managed policy is not even read before that. */
    enabled: () => {
      warmIfOn();
      const on = load().enabled === true && managedAllows(false);
      if (told === null) told = on;
      return on;
    },
    /** The organisation's policy says the agent may not run (the Settings rows say "Set by your organisation"). */
    forbiddenByOrganisation: (fresh) => !managedAllows(fresh === true),
    /** The policy file is missing and that holds the agent off: 'missing' (until it is back or Acira restarts) or 'missing_strict' (until it is back); '' otherwise. Settings says it under the switch. */
    policyMissing: () => (load().enabled === true && !managedAllows(false) && (managedWhy === 'missing' || managedWhy === 'missing_strict') ? managedWhy : ''),
    /** The managed policy changed: tell the listeners when the effective answer changed (agent.allowed flipped). */
    refreshManaged() {
      const before = told === null ? load().enabled === true && managedOk : told; // what they were told, not the last answer: an enabled() in between may have read the new policy already
      const after = load().enabled === true && managedAllows(true);
      told = after;
      if (before !== after) for (const listener of [...listeners]) try { listener(after); } catch { /* a listener never blocks the switch */ }
      return after;
    },
    /** The person has answered (first run, or Settings): false for an install that never chose. */
    chosen: () => typeof load().enabled === 'boolean',
    /** @returns {{ enabled: boolean, changed: boolean }} */
    set(on) {
      const before = load();
      const changed = before.enabled !== !!on;
      save({ enabled: !!on, at: now() });
      warmIfOn();
      if (told !== null) told = !!on && managedOk;
      if (changed) for (const listener of [...listeners]) try { listener(!!on); } catch { /* a listener never blocks the switch */ }
      return { enabled: !!on, changed };
    },
    /** @returns {() => void} unsubscribe */
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** For tests: forget the cache so the next read hits the file again. */
    _reset() {
      cache = null;
    },
  };
}

let shared = null;
const sharedByDir = new Map();
/** The process-wide switch. Inside Electron it is ONE object that always follows the app's CURRENT userData folder (whatever folder a caller
 * passes: a caller that asked before main.cjs moved userData must not pin the switch to the old folder). Outside Electron (unit tests) there is
 * one switch per folder. */
function sharedSwitch(userData) {
  let electronApp = null;
  try {
    const electron = require('electron');
    if (electron && electron.app && typeof electron.app.getPath === 'function') electronApp = electron.app;
  } catch {
    electronApp = null;
  }
  if (electronApp) {
    if (!shared) shared = createAgentSwitch({ userData: () => electronApp.getPath('userData') });
    return shared;
  }
  const dir = path.resolve(String(userData || '.'));
  let found = sharedByDir.get(dir);
  if (!found) {
    found = createAgentSwitch({ userData: dir });
    sharedByDir.set(dir, found);
  }
  return found;
}

module.exports = { createAgentSwitch, sharedSwitch, FILE };
