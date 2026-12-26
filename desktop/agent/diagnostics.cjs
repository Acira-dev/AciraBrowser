'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Safety > "Export diagnostics": ONE redacted zip the person can attach to a bug report. Built here, offered through files.saveAs (the OS Save dialog), never uploaded:
// this module has no network code at all (a test keeps it that way).
//
// What is in it (everything is scrubbed again by scrub.cjs on the way in):
//   manifest.json   what the zip holds and what it never holds
//   versions.json   Acira, Electron, Chromium, Node, the operating system, the memory and the processor count, how long Acira has run
//   settings.json   the agent's settings without anything that looks like a secret; providers.json  kind, model and host only, never a key
//   runs.json       the last 20 runs as receipts: state, posture, timing, cost, counts of steps by tool / action class / verdict / delivery, no text of any kind
//   counts.json     how many chats, runs, rules, schedules, memories, skills ... there are (numbers only)
//   logs/           the agent's own rotating log files and the tail of the browser's main log
// What is NEVER in it: the task text and titles, chat messages, page content, addresses beyond a host name, screenshots / recorded frames, saved memories, the password vault,
// API keys, tokens, cookies, pairing codes, the contents of any file the agent touched.
const fs = require('node:fs');
const path = require('node:path');
const nodeOs = require('node:os');
const { createZip } = require('./zip.cjs');
const { scrubText, scrubLine, isSecretKey } = require('./scrub.cjs');

const MAX_RUNS = 20;
const MAX_EVENTS = 5000;
const MAX_LOG_BYTES = 1024 * 1024;     // per agent log file
const MAX_MAIN_LOG = 256 * 1024;       // tail of the browser's main log
const MAX_TOTAL = 8 * 1024 * 1024;     // the zip itself (files.saveAs refuses more than 10 MB)
const EXCLUDED = ['task text and titles', 'chat messages', 'page content and addresses beyond a host name', 'screenshots and recorded frames', 'saved memories', 'the password vault', 'API keys, tokens, cookies and pairing codes'];

const stamp = date => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');
const hostOf = value => { try { return new URL(String(value)).host; } catch { return undefined; } };
const clean = value => scrubText(String(value == null ? '' : value));
const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const codeLike = value => (typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(value) ? value : undefined);
const bump = (table, key) => { if (key) table[key] = (table[key] || 0) + 1; };

/** A settings value made safe to export: scrubbed strings, no secret-looking names, small. */
function safeValue(value, depth = 0) {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return Number.isNaN(value) ? null : value;
  if (typeof value === 'string') { const text = clean(value); return text.length > 200 ? text.slice(0, 200) + '…' : text; }
  if (depth >= 3) return '<nested>';
  if (Array.isArray(value)) return value.slice(0, 50).map(item => safeValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value).slice(0, 60)) if (!isSecretKey(key)) out[key] = safeValue(item, depth + 1);
    return out;
  }
  return undefined;
}

function readTail(file, maxBytes, fsApi) {
  try {
    const size = fsApi.statSync(file).size;
    const fd = fsApi.openSync(file, 'r');
    try {
      const length = Math.min(size, maxBytes);
      const buffer = Buffer.alloc(length);
      fsApi.readSync(fd, buffer, 0, length, size - length);
      let text = buffer.toString('utf8');
      if (size > maxBytes) text = text.slice(text.indexOf('\n') + 1); // the first line is cut in half: drop it
      return text;
    } finally { fsApi.closeSync(fd); }
  } catch { return ''; }
}

const scrubbed = text => text.split(/\r?\n/).filter(line => line !== '').map(line => scrubLine(line)).join('\n') + '\n';

function runReceipt(row, events) {
  const tools = {}, classes = {}, verdicts = {}, deliveries = {}, notices = {};
  const states = [];
  let steps = 0;
  for (const event of events.slice(0, MAX_EVENTS)) {
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'step' && event.step) {
      steps++;
      bump(tools, codeLike(event.step.tool)); bump(classes, codeLike(event.step.actionClass)); bump(verdicts, codeLike(event.step.verdict)); bump(deliveries, codeLike(event.step.delivery));
    } else if (event.type === 'run.state') {
      states.push(codeLike(event.reason) ? { state: codeLike(event.state), reason: codeLike(event.reason) } : { state: codeLike(event.state) });
    } else if (event.type === 'notice') {
      bump(notices, codeLike(event.tpl));
    }
  }
  const receipt = row.receipt && typeof row.receipt === 'object' ? row.receipt : null;
  return {
    id: codeLike(row.id), state: codeLike(row.state), posture: codeLike(row.posture), principal: row.principal && typeof row.principal === 'object' ? codeLike(row.principal.kind) : undefined,
    startedAt: num(row.startedAt) ? new Date(row.startedAt).toISOString() : undefined, endedAt: num(row.endedAt) ? new Date(row.endedAt).toISOString() : undefined,
    durationMs: num(row.endedAt) && num(row.startedAt) ? Math.max(0, row.endedAt - row.startedAt) : undefined,
    providerId: codeLike(row.providerId), costUsd: num(row.costUsd),
    receipt: receipt ? {
      durationMs: num(receipt.durationMs), steps: num(receipt.steps), approvals: num(receipt.approvals), blocked: num(receipt.blocked), autoCleared: num(receipt.autoCleared),
      asked: num(receipt.asked), unknownOutcomes: num(receipt.unknownOutcomes), profilesUsed: Array.isArray(receipt.profilesUsed) ? receipt.profilesUsed.length : undefined,
    } : undefined,
    steps, stepsByTool: tools, stepsByActionClass: classes, stepsByVerdict: verdicts, stepsByDelivery: deliveries, noticeTemplates: notices, stateSequence: states.slice(0, 40),
  };
}

function createDiagnostics(deps) {
  const { app, store, paths = {}, appInfo = {}, env = {}, agentState = () => ({}), logFiles = () => [], processInfo = process, os = nodeOs, fs: fsApi = fs, now = Date.now } = deps;
  const rows = table => { try { return store.repo(table).list(); } catch { return []; } };

  /** options (builder P2: the in-app "Send feedback" sends a SMALLER bundle): {maxLogBytes, maxMainLog, maxTotal}. No option = the Save-as bundle of Settings > Safety, unchanged. */
  function build(options = {}) {
    const maxLogBytes = Number.isFinite(options.maxLogBytes) ? options.maxLogBytes : MAX_LOG_BYTES;
    const maxMainLog = Number.isFinite(options.maxMainLog) ? options.maxMainLog : MAX_MAIN_LOG;
    const maxTotal = Number.isFinite(options.maxTotal) ? options.maxTotal : MAX_TOTAL;
    const generated = new Date(now());
    const files = [];
    const add = (name, text) => { const data = Buffer.from(text, 'utf8'); files.push({ name, data }); return data.length; };
    const json = (name, value) => add(name, JSON.stringify(value, null, 2) + '\n');

    // versions
    const versions = processInfo.versions || {};
    const mem = (() => { try { return { totalMB: Math.round(os.totalmem() / 1048576), freeMB: Math.round(os.freemem() / 1048576) }; } catch { return {}; } })();
    const agent = agentState() || {};
    json('versions.json', {
      acira: appInfo.version || (app && app.getVersion && app.getVersion()) || undefined, packaged: Boolean(appInfo.packaged), stack: 'v2', agentComposed: agent.echo === false ? true : agent.echo === true ? false : undefined,
      electron: versions.electron, chrome: versions.chrome, node: versions.node, v8: versions.v8,
      platform: processInfo.platform, arch: processInfo.arch, osRelease: (() => { try { return os.release(); } catch { return undefined; } })(),
      cpuCount: (() => { try { return os.cpus().length; } catch { return undefined; } })(), memory: mem,
      locale: (() => { try { return app && app.getLocale ? app.getLocale() : undefined; } catch { return undefined; } })(),
      storeSchema: store && typeof store.version === 'number' ? store.version : undefined,
      uptimeSeconds: Math.round(typeof processInfo.uptime === 'function' ? processInfo.uptime() : 0),
      environmentNames: Object.keys(env).filter(name => /^ACIRA_/.test(name)).sort(), // names only: never values
    });

    // settings and providers
    const settings = {}; let skipped = 0;
    for (const row of rows('settings')) {
      if (!row || typeof row.id !== 'string') continue;
      if (isSecretKey(row.id)) { skipped++; continue; }
      const { id, ...rest } = row;
      settings[id] = safeValue('value' in rest && Object.keys(rest).length === 1 ? rest.value : rest);
    }
    json('settings.json', { values: settings, withheld: skipped });
    json('providers.json', rows('providers').map(row => ({
      id: codeLike(row.id), kind: codeLike(row.kind), model: codeLike(String(row.model || '').slice(0, 80)), host: hostOf(row.baseUrl), hasKey: Boolean(row.hasKey || row.keyRef || row.secretId || row.apiKey || row.cipher),
    })));

    // runs
    const runRows = rows('runs').filter(row => row && typeof row.startedAt === 'number').sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_RUNS);
    json('runs.json', runRows.map(row => { let events = []; try { events = store.events(row.id) || []; } catch { events = []; } return runReceipt(row, events); }));

    // counts
    const counts = {};
    for (const table of ['chats', 'messages', 'runs', 'rules', 'approvals', 'grants', 'schedules', 'schedule_runs', 'memories', 'skills', 'connectors', 'paired_devices', 'mcp_pairings']) counts[table] = rows(table).length;
    counts.schedulesEnabled = rows('schedules').filter(row => row && row.enabled === true).length;
    json('counts.json', counts);

    // logs (scrubbed again: a log written by an older build, or edited by hand, is not trusted)
    const included = [];
    let budget = maxTotal - files.reduce((n, file) => n + file.data.length, 0) - 64 * 1024;
    for (const file of logFiles()) {
      const text = scrubbed(readTail(file, maxLogBytes, fsApi));
      if (text.length <= 1 || Buffer.byteLength(text) > budget) continue;
      budget -= Buffer.byteLength(text); included.push(add('logs/' + path.basename(file), text));
    }
    const mainLog = paths.userData ? path.join(paths.userData, 'logs', 'main.log') : null;
    if (mainLog) {
      const text = scrubbed(readTail(mainLog, maxMainLog, fsApi));
      if (text.length > 1 && Buffer.byteLength(text) <= budget) add('logs/browser-main.log', text);
    }

    json('manifest.json', {
      tool: 'Acira diagnostics', format: 1, generatedAt: generated.toISOString(),
      files: files.map(file => ({ name: file.name, bytes: file.data.length })).concat([{ name: 'manifest.json' }]),
      neverIncluded: EXCLUDED,
      redaction: 'Keys, tokens, e-mail addresses, web addresses beyond the host, and the person’s user-folder name are removed from every line. The file is built on this computer and saved where you choose; nothing is uploaded.',
    });
    const zip = createZip(files.map(file => ({ name: file.name, data: file.data, date: generated })));
    return {
      fileName: 'acira-diagnostics-' + stamp(generated) + '.zip', mediaType: 'application/zip', zip,
      files: files.map(file => ({ name: file.name, bytes: file.data.length })), excluded: EXCLUDED.slice(), bytes: zip.length,
    };
  }

  return {
    build,
    /** What the zip will hold, for the button's description (the zip itself is built again on export). */
    preview() { const built = build(); return { files: built.files, bytes: built.bytes, excluded: built.excluded, fileName: built.fileName }; },
  };
}

module.exports = { createDiagnostics, safeValue, runReceipt, EXCLUDED, MAX_RUNS, MAX_TOTAL };
