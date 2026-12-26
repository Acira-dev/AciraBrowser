'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The agent is loaded on demand (the first time the panel opens, a task starts from the New Tab page, a notification is clicked), so a browser that only browses pays almost
// nothing for it. Two things must still run without anyone opening the panel: the scheduler (turned-on schedules fire at their time) and the local agent server ("Let
// agents connect"). A browser started by Windows at login for schedules (--acira-agent-login) is the third case. This asks the agent's own database, read-only and without
// loading the agent, whether any of them is on:
//   needsAgent({userData, argv, DatabaseSync}) -> {needed:boolean, reasons:['login'|'schedules'|'mcp']}
// It never writes, never throws, and costs a few milliseconds (node:sqlite is loaded only when the database file exists).
const fs = require('node:fs');
const path = require('node:path');

function needsAgent({ userData, argv = process.argv, fsApi = fs, DatabaseSync = null, log = () => {} } = {}) {
  const reasons = [];
  if (Array.isArray(argv) && argv.includes('--acira-agent-login')) reasons.push('login');
  const file = userData ? path.join(userData, 'acira-agent', 'agent.sqlite') : null;
  if (file && fsApi.existsSync(file)) {
    let db = null;
    try {
      const Sqlite = DatabaseSync || require('node:sqlite').DatabaseSync;
      db = new Sqlite(file, { readOnly: true });
      try {
        const mcp = db.prepare("SELECT data FROM settings WHERE id = 'mcp.server'").get();
        if (mcp && mcp.data) { const row = JSON.parse(mcp.data); if (row && row.enabled === true) reasons.push('mcp'); }
      } catch { /* no such table yet: a database that was never used */ }
      try {
        const rows = db.prepare('SELECT data FROM schedules').all();
        if (rows.some(row => { try { return JSON.parse(row.data).enabled === true; } catch { return false; } })) reasons.push('schedules');
      } catch { /* no schedules table */ }
      // SEC-REAL-2 (round 2): the phone listener the person turned on (and a paired phone) is brought back at launch, so the agent starts for it too
      try {
        const row = db.prepare("SELECT data FROM settings WHERE id = 'phone.listener'").get();
        if (row && row.data && JSON.parse(row.data).enabled === true) {
          const paired = db.prepare('SELECT data FROM paired_devices').all().some(d => { try { const r = JSON.parse(d.data); return !r.revokedAt; } catch { return false; } });
          if (paired) reasons.push('phone');
        }
      } catch { /* no such table or row */ }
      // SEC-REAL-2: a remote channel (Telegram / Slack / Discord) that is paired and inside its "active" window listens only while the agent runs; without this a browser started by Windows or
      // opened by the person stayed deaf to it until something else (the panel, a schedule) loaded the agent. Same test as channels/service.ts isActive: paired, and active until off (-1) or a time in the future.
      try {
        const now = Date.now();
        const rows = db.prepare("SELECT data FROM integrations WHERE id LIKE 'channel:%'").all();
        if (rows.some(row => { try { const r = JSON.parse(row.data); return Boolean(r.paired) && (r.activeUntil === -1 || (Number.isFinite(r.activeUntil) && r.activeUntil > now)); } catch { return false; } })) reasons.push('channels');
      } catch { /* no integrations table */ }
    } catch (error) { log('wake check could not read the agent database:', error && error.message); }
    finally { try { if (db) db.close(); } catch { /* closed */ } }
  }
  return { needed: reasons.length > 0, reasons };
}

/**
 * R101 (D7): whether the agent has no AI at all, asked of its database WITHOUT loading it (read-only, a few ms), so the New Tab box says "Connect your AI" from the first paint
 * instead of "Ask Acira" first and a flip a moment later (the agent loads on first use; until it does, the live check cannot run).
 *   true  = no provider is saved and no coding agent was chosen (a database that does not exist yet is exactly that)
 *   false = a provider exists or a coding agent was chosen (whether that agent is ready needs the live check)
 *   null  = it could not be read: never claim a missing AI
 */
function modelLooksMissing({ userData, fsApi = fs, DatabaseSync = null, log = () => {} } = {}) {
  const file = userData ? path.join(userData, 'acira-agent', 'agent.sqlite') : null;
  if (!file) return null;
  if (!fsApi.existsSync(file)) return true;
  let db = null;
  try {
    const Sqlite = DatabaseSync || require('node:sqlite').DatabaseSync;
    db = new Sqlite(file, { readOnly: true });
    let providers = 0;
    try { providers = Number(db.prepare('SELECT COUNT(*) AS n FROM providers').get().n) || 0; } catch { providers = 0; /* no providers table yet: a database that was never used */ }
    if (providers > 0) return false;
    try {
      const engine = db.prepare("SELECT data FROM settings WHERE id = 'acp.engine'").get();
      if (engine && engine.data) { const row = JSON.parse(engine.data); if (row && typeof row.engine === 'string' && row.engine) return false; }
    } catch { /* no such row or table */ }
    return true;
  } catch (error) {
    log('model check could not read the agent database:', error && error.message);
    return null;
  } finally { try { if (db) db.close(); } catch { /* closed */ } }
}

module.exports = { needsAgent, modelLooksMissing };
