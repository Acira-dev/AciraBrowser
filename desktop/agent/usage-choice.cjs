'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// TELEM5: what the agent may read of the BROWSER's own "anonymous usage statistics" choice. The browser keeps it in <user data>/metrics.json (browser-services/metrics.cjs), a file whose first key is
// `choice` ("on" | "off" | "unset"): the same first-keys read the Windows uninstaller does. This module only READS that file, never writes it, never opens anything else, and never touches a browser file.
// Used for one rule: when the person switched usage statistics OFF in the browser's settings, the agent sends no usage report either (guard/telemetry/reports.ts ReportPolicy.sendBlocked).
// A file that is missing or unreadable is "unknown" (not "off"): a development run has none. "unknown" and "unset" send nothing BY DEFAULT (only "on" turns the default to sending) but do not block an explicit choice.
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'metrics.json';

/** @returns {'on'|'off'|'unset'|'unknown'} */
function readUsageChoice(userDataDir, fsApi = fs) {
  try {
    const raw = fsApi.readFileSync(path.join(String(userDataDir), FILE), 'utf8');
    try {
      const j = JSON.parse(raw);
      const c = j && typeof j === 'object' ? j.choice : undefined;
      return c === 'on' || c === 'off' || c === 'unset' ? c : 'unknown';
    } catch {
      const m = /^\s*\{\s*"choice"\s*:\s*"(on|off|unset)"/.exec(String(raw).slice(0, 256)); // a file cut short: the first key is still readable
      return m ? m[1] : 'unknown';
    }
  } catch { return 'unknown'; }
}

/**
 * The policy the agent core takes (`guard.reportPolicy`). Read at every use (the person can change the choice while the program runs); a few seconds of memory keeps it from being a disk read per call.
 * defaultMode: 'send' only in a build with Acira Cloud configured AND the browser's choice is "on"; otherwise 'local'.  sendBlocked: the browser's choice is "off".
 */
function createReportPolicy({ userDataDir, cloudConfigured, fsApi = fs, now = Date.now, ttlMs = 3000 }) {
  let at = -Infinity;
  let value = 'unknown';
  const choice = () => { const t = now(); if (t - at > ttlMs || t < at) { value = readUsageChoice(userDataDir, fsApi); at = t; } return value; };
  const configured = () => { try { return typeof cloudConfigured === 'function' ? cloudConfigured() === true : cloudConfigured === true; } catch { return false; } };
  return {
    defaultMode: () => (configured() && choice() === 'on' ? 'send' : 'local'),
    sendBlocked: () => choice() === 'off',
  };
}

module.exports = { readUsageChoice, createReportPolicy, FILE };
