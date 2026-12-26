'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// One log function for the agent shell: the console, plus a local rotating file. Callers pass fixed text and error messages only: never keys, vault values, page or
// model text; every line is scrubbed again (scrub.cjs) before it reaches the disk, because a key or a URL can still slip into an error message.
//   <user data>/logs/agent.log      1 MB each, the 4 older ones are agent.1.log ... agent.4.log (about 5 MB at most); nothing is ever sent anywhere
//   ACIRA_AGENT_LOG_FILE=<file>      one plain file instead (the dev launcher sets it so the relaunched process of a fresh profile stays visible); no rotation
// configure({dir}) is called once the user-data folder is known; what was logged before that waits in memory (200 lines) and is written then.
const fs = require('node:fs');
const path = require('node:path');
const { scrubLine } = require('./scrub.cjs');

const MAX_BYTES = 1024 * 1024;
const KEEP = 4;
const WAITING = 200;
let folder = null, size = 0, sizeKnown = false;
const waiting = [];

const fileName = index => (index === 0 ? 'agent.log' : 'agent.' + index + '.log');
const mainFile = () => (folder ? path.join(folder, fileName(0)) : null);

function rotate() {
  try {
    for (let index = KEEP; index >= 1; index--) {
      const from = path.join(folder, fileName(index - 1)), to = path.join(folder, fileName(index));
      if (fs.existsSync(from)) { try { fs.rmSync(to, { force: true }); } catch { /* in use */ } fs.renameSync(from, to); }
    }
  } catch { /* a locked file: keep appending to the current one */ }
  size = 0;
}

function write(text) {
  try {
    if (!sizeKnown) { try { size = fs.statSync(mainFile()).size; } catch { size = 0; } sizeKnown = true; }
    if (size + Buffer.byteLength(text) > MAX_BYTES) rotate();
    fs.appendFileSync(mainFile(), text);
    size += Buffer.byteLength(text);
  } catch { /* the log is a convenience, never a reason to fail */ }
}

function append(line) {
  const plain = process.env.ACIRA_AGENT_LOG_FILE;
  const text = new Date().toISOString() + ' ' + line + '\n';
  if (plain) { try { fs.appendFileSync(plain, text); } catch { /* log folder missing */ } return; }
  if (!folder) { waiting.push(text); if (waiting.length > WAITING) waiting.shift(); return; }
  write(text);
}

function log(...args) {
  const raw = '[acira-agent] ' + args.map(item => typeof item === 'string' ? item : (() => { try { return JSON.stringify(item); } catch { return String(item); } })()).join(' ');
  try { console.log(raw); } catch { /* no console */ }
  append(scrubLine(raw));
}

function configure(options = {}) {
  if (!options.dir) return;
  try { fs.mkdirSync(options.dir, { recursive: true }); } catch { return; }
  folder = options.dir; sizeKnown = false;
  const pending = waiting.splice(0);
  for (const text of pending) write(text);
}

/** The log files that exist, newest first (agent.log, agent.1.log, ...). */
function logFiles() {
  if (!folder) return [];
  const out = [];
  for (let index = 0; index <= KEEP; index++) { const file = path.join(folder, fileName(index)); if (fs.existsSync(file)) out.push(file); }
  return out;
}

module.exports = { log, configure, logFiles, MAX_BYTES, KEEP };
