'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The agent panel's IPC allow-list exists in four places: contracts IPC_INVOKE (packages/agent-core/src/contracts.ts, the source of truth), CORE in desktop/agent/channels.cjs and the
// literal INVOKE list in desktop/agent/panel-preload.cjs (a sandboxed preload cannot require a file). This writes the last two FROM contracts, so a channel added to the contract
// (providers.prepare was the last one) cannot be forgotten here. The panel's own mirror, INVOKE_NAMES in apps/agent-panel/src/ipc/client.ts, is the fourth: it is rewritten between its
// BEGIN/END GENERATED INVOKE_NAMES marker comments (a builder who adds a name to the contract no longer has to remember to mirror it by hand, which broke src/ipc/channels.test.ts again and again). It runs at the start of every build (scripts/agent-dev.mjs) and is checked by
// tests/agent-shell/channels.test.cjs.
//   node scripts/sync-agent-channels.cjs [--check]      --check changes nothing and exits 1 when a file is out of date
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const agentDir = path.join(root, 'desktop', 'agent');
const contractsFile = path.join(root, 'packages', 'agent-core', 'src', 'contracts.ts');
const channelsFile = path.join(agentDir, 'channels.cjs');
const preloadFile = path.join(agentDir, 'panel-preload.cjs');
const panelClientFile = path.join(root, 'apps', 'agent-panel', 'src', 'ipc', 'client.ts');
const CLIENT_BEGIN = '// BEGIN GENERATED INVOKE_NAMES';
const CLIENT_END = '// END GENERATED INVOKE_NAMES';

function contractNames() {
  const text = fs.readFileSync(contractsFile, 'utf8');
  const match = text.match(/export const IPC_INVOKE = \[([\s\S]*?)\] as const/);
  if (!match) throw new Error('IPC_INVOKE not found in contracts.ts');
  const names = [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  if (!names.length || new Set(names).size !== names.length) throw new Error('IPC_INVOKE is empty or has duplicates');
  return names;
}

/** `names` as single-quoted literals, six to a line, the way the files have always been laid out. */
function layout(names, indent = ' ', eol = '\n') {
  const lines = [];
  for (let i = 0; i < names.length; i += 6) lines.push(indent + names.slice(i, i + 6).map(n => `'${n}'`).join(','));
  return lines.join(',' + eol);
}

/** Replaces the array literal that follows `head` (for example "const CORE=[") with `names`; keeps the closing text that follows `];`. */
function rewrite(text, head, names) {
  const start = text.indexOf(head);
  if (start < 0) throw new Error(`"${head}" not found`);
  const open = start + head.length;
  const close = text.indexOf('];', open);
  if (close < 0) throw new Error(`the end of "${head}" not found`);
  const eol = text.includes('\r\n') ? '\r\n' : '\n'; // RIG1: a CRLF checkout (core.autocrlf on Windows) keeps its line endings, like client.ts below
  return text.slice(0, open) + eol + layout(names, ' ', eol) + text.slice(close);
}

/** The panel client's INVOKE_NAMES: everything between the two marker lines is replaced by the contract's list (a missing marker is an error, never a silent skip). */
function rewriteClient(text, names) {
  const begin = text.indexOf(CLIENT_BEGIN), end = text.indexOf(CLIENT_END);
  if (begin < 0 || end < begin) throw new Error(`${CLIENT_BEGIN} / ${CLIENT_END} not found in apps/agent-panel/src/ipc/client.ts (put the markers back around INVOKE_NAMES)`);
  const beginLineEnd = text.indexOf('\n', begin);
  const lines = [];
  for (let i = 0; i < names.length; i += 6) lines.push('  ' + names.slice(i, i + 6).map(n => `'${n}'`).join(', ') + ',');
  const eol = text.includes('\r\n') ? '\r\n' : '\n'; // client.ts is a CRLF file: keep its line endings
  const block = ['export const INVOKE_NAMES: readonly IpcInvokeName[] = [', ...lines, ']', ''].join(eol);
  return text.slice(0, beginLineEnd + 1) + block + text.slice(end);
}

function build() {
  const core = contractNames();
  const channelsText = fs.readFileSync(channelsFile, 'utf8');
  const newChannels = rewrite(channelsText, 'const CORE=[', core);
  // the preload list is CORE + EXTRA_CORE + SHELL: read the other two from the (rewritten) channels file
  const sandbox = { module: { exports: {} }, require };
  new Function('module', 'exports', 'require', newChannels)(sandbox.module, sandbox.module.exports, require);
  const {EXTRA_CORE, SHELL} = sandbox.module.exports;
  const all = [...new Set([...core, ...EXTRA_CORE, ...SHELL])];
  const preloadText = fs.readFileSync(preloadFile, 'utf8');
  const newPreload = rewrite(preloadText, 'const INVOKE=[', all);
  const clientText = fs.readFileSync(panelClientFile, 'utf8');
  const newClient = rewriteClient(clientText, core);
  return { core, all, files: [[channelsFile, channelsText, newChannels], [preloadFile, preloadText, newPreload], [panelClientFile, clientText, newClient]] };
}

function main() {
  const check = process.argv.includes('--check');
  const { core, all, files } = build();
  let stale = 0;
  for (const [file, before, after] of files) {
    if (before === after) continue;
    stale++;
    if (check) console.log('out of date: ' + path.relative(root, file));
    else { fs.writeFileSync(file, after); console.log('updated ' + path.relative(root, file)); }
  }
  if (check) { console.log(stale ? 'channel lists are OUT OF DATE (run: node scripts/sync-agent-channels.cjs)' : `channel lists up to date (${core.length} core, ${all.length} on the preload allow-list)`); process.exit(stale ? 1 : 0); }
  if (!stale) console.log(`channel lists already up to date (${core.length} core, ${all.length} on the preload allow-list)`);
}

if (require.main === module) main();
module.exports = { contractNames, layout, rewrite, rewriteClient, build, CLIENT_BEGIN, CLIENT_END };
