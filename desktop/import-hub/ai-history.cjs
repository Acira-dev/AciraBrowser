'use strict'; // SPDX-License-Identifier: AGPL-3.0-only
// Reads the CHAT HISTORY that Claude Code and OpenAI Codex keep on this computer so Acira can offer to archive it (read-only) next to its own chats.
// It only runs when the person clicks Import / Show me what would be imported: nothing here is scheduled, uploaded or sent to a model.
//
// Formats (checked against the public docs and source, written defensively because both tools say the format is internal and changes):
//   Claude Code  <home>/.claude/projects/<working-directory-path-with-non-alphanumerics-as-dashes>/<session-uuid>.jsonl   (CLAUDE_CONFIG_DIR moves the .claude folder)
//     One JSON object per line: type user|assistant (message:{role, content: string | [{type:text|thinking|tool_use|tool_result|image}]}, timestamp ISO,
//     cwd, sessionId, isSidechain, isMeta, isCompactSummary), summary {summary}, custom-title {customTitle}, ai-title {aiTitle}, system, file-history-snapshot,
//     queue-operation, progress ... Sub-agent ("sidechain") work lives in agent-*.jsonl files or in <session>/subagents/: not part of the person's chat.
//   Codex        <home>/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<thread-uuid>[_<rollout-uuid>].jsonl (+ .zst when compressed) and <home>/.codex/archived_sessions/
//     Current: {timestamp, type: session_meta|response_item|event_msg|turn_context|compacted|..., payload}. response_item payload {type:message, role,
//     content:[{type:input_text|output_text, text}]} | function_call | local_shell_call | custom_tool_call | reasoning ...; event_msg payload {type:user_message|
//     agent_message, message}. Legacy rollouts were flat ({id,timestamp,instructions} then bare {type:message,...} items) and are read too.
//     <home>/.codex/session_index.jsonl ({id, thread_name, updated_at}, last wins) names threads; <home>/.codex/history.jsonl ({session_id, ts, text}) is the fallback title.
//
// Everything is bounded: file count, bytes per file, messages per chat and characters per message are capped (the number of skipped files is reported),
// symlinks (and Windows junctions) inside the folders are never followed, a bad JSON line is counted not fatal, an unknown line type is ignored.
// Only user / assistant TEXT is kept: thinking, tool results and system prompts are dropped, tool calls collapse into one "[tools: Read x3, Bash]" line.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');

const LIMITS = Object.freeze({
  maxFiles: 2000,                 // sessions looked at per tool (newest first); the rest are counted in skipped.overCap
  maxFileBytes: 20 * 1024 * 1024, // a bigger file is not read at all and counted in skipped.tooBig
  claudeHeadBytes: 128 * 1024,    // the scan reads this much of the start of a file (title, first message, start time) ...
  codexHeadBytes: 256 * 1024,     // (a Codex session_meta line carries the whole system prompt: it is long)
  tailBytes: 32 * 1024,           // ... and this much of the end (last time, a title that was appended later)
  maxMessages: 2000,              // per chat
  maxChars: 20000,                // per message
  maxWalkEntries: 100000,         // directory entries looked at per tool
  titleChars: 90,
});

const HAS_ZSTD = typeof zlib.zstdDecompressSync === 'function';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const KINDS = Object.freeze({ 'claude-code': 'claude', claude: 'claude', codex: 'codex' });

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : '');
const fail = (code, message) => Object.assign(new Error(message || code), { code });
const toInt = (v, fallback, min = 1) => (Number.isFinite(v) && v >= min ? Math.floor(v) : fallback);

function limitsOf(opts = {}) {
  return {
    maxFiles: toInt(opts.maxFiles, LIMITS.maxFiles),
    maxFileBytes: toInt(opts.maxFileBytes, LIMITS.maxFileBytes),
    claudeHeadBytes: toInt(opts.claudeHeadBytes, LIMITS.claudeHeadBytes, 1024),
    codexHeadBytes: toInt(opts.codexHeadBytes, LIMITS.codexHeadBytes, 1024),
    tailBytes: toInt(opts.tailBytes, LIMITS.tailBytes, 1024),
    maxMessages: toInt(opts.maxMessages, LIMITS.maxMessages),
    maxChars: toInt(opts.maxChars, LIMITS.maxChars, 100),
    maxWalkEntries: toInt(opts.maxWalkEntries, LIMITS.maxWalkEntries),
    titleChars: LIMITS.titleChars,
  };
}

/** Milliseconds since the epoch from an ISO string, a unix-seconds or a unix-millisecond number. */
function parseTime(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e11 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === 'string' && v.trim()) {
    if (/^\d{9,13}(\.\d+)?$/.test(v.trim())) return parseTime(Number(v.trim()));
    const t = Date.parse(v);
    return Number.isFinite(t) && t > 0 ? t : undefined;
  }
  return undefined;
}

function oneLine(text, max) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, Math.max(1, max - 1)).replace(/[\ud800-\udbff]$/, '') + '…' : t;
}

/** Control characters out, line breaks normalised; what is left is plain text a chat can show. */
function cleanText(s) {
  return String(s || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

// High-confidence secret shapes only (API keys, tokens, private keys): a developer's chat often has one pasted in, and an import should not copy it into a second place.
const SECRET_TAG = '<secret removed>';
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9][A-Za-z0-9_-]{19,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bsbp_[A-Za-z0-9]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:npm|hf)_[A-Za-z0-9]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
];
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{20,}/g;

/** -> {text, n}: the text with secret-shaped values replaced, and how many were. */
function redactSecrets(text) {
  let n = 0;
  let out = String(text || '');
  for (const re of SECRET_PATTERNS) out = out.replace(re, () => { n += 1; return SECRET_TAG; });
  out = out.replace(BEARER, (_all, scheme) => { n += 1; return `${scheme} ${SECRET_TAG}`; });
  return { text: out, n };
}

const titleLine = (text, max) => oneLine(redactSecrets(text).text, max);

function projectOfCwd(cwd) {
  const parts = str(cwd).split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// folders
// ---------------------------------------------------------------------------------------------------------------------------------------------

/**
 * Where each tool keeps its history. `home` is injectable (tests, other profiles); without it the person's home folder is used and CLAUDE_CONFIG_DIR /
 * CODEX_HOME are honoured, exactly like the tools themselves. claudeDir may be the .claude/projects folder or the .claude folder; codexDir is the .codex folder.
 */
function resolveRoots(opts = {}) {
  const explicitHome = typeof opts.home === 'string' && opts.home.length > 0;
  const home = explicitHome ? opts.home : os.homedir();
  const env = explicitHome ? {} : process.env;
  let claude;
  if (typeof opts.claudeDir === 'string' && opts.claudeDir) claude = isRealDir(path.join(opts.claudeDir, 'projects')) ? path.join(opts.claudeDir, 'projects') : opts.claudeDir;
  else claude = path.join(str(env.CLAUDE_CONFIG_DIR) || path.join(home, '.claude'), 'projects');
  const codex = typeof opts.codexDir === 'string' && opts.codexDir ? opts.codexDir : str(env.CODEX_HOME) || path.join(home, '.codex');
  return { claude: path.resolve(claude), codex: path.resolve(codex) };
}

function isRealDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function realOf(p) {
  try { return fs.realpathSync(p); } catch { return undefined; }
}

function inside(rootReal, real) {
  const rel = path.relative(rootReal, real);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Walks `root` (which itself may be a link: dotfile managers do that) and returns the files `accept` takes. Symlinks and junctions INSIDE it are
 * never followed or listed (counted), and a directory whose real path leaves the root is skipped.
 */
function walkFiles(root, { maxDepth, accept, maxEntries }) {
  const result = { files: [], symlinks: 0, truncated: false };
  const rootReal = realOf(root);
  if (!rootReal || !isRealDir(rootReal)) return result;
  let seen = 0;
  const stack = [{ dir: rootReal, depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (++seen > maxEntries) { result.truncated = true; return result; }
      const full = path.join(dir, entry.name);
      let st;
      try { st = fs.lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink() || entry.isSymbolicLink()) { result.symlinks += 1; continue; }
      if (st.isDirectory()) {
        if (depth < maxDepth) {
          const real = realOf(full);
          if (real && (real === rootReal || inside(rootReal, real))) stack.push({ dir: full, depth: depth + 1 });
          else result.symlinks += 1;
        }
      } else if (st.isFile() && accept(entry.name, depth)) {
        result.files.push({ file: full, size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs });
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------------------------------------------------------------------------

function readSlice(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const n = fs.readSync(fd, buffer, 0, length, start);
    return buffer.subarray(0, n).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** The whole text of a file already checked against the size cap; a .zst Codex rollout is decompressed when this Node can (bounded). */
function readWhole(file, limits) {
  const raw = fs.readFileSync(file);
  if (/\.zst$/i.test(file)) {
    if (!HAS_ZSTD) throw fail('compressed_unsupported', 'This computer cannot unpack compressed Codex sessions.');
    return zlib.zstdDecompressSync(raw, { maxOutputLength: limits.maxFileBytes * 3 }).toString('utf8');
  }
  return raw.toString('utf8');
}

function jsonLines(text, { dropFirst = false, dropLast = false } = {}) {
  const lines = text.split('\n');
  if (dropFirst) lines.shift();
  if (dropLast) lines.pop();
  return lines.map(l => l.replace(/^﻿/, '').trim()).filter(Boolean);
}

/** Parses lines, returning the objects and how many lines were not JSON objects. */
function parseLines(lines) {
  const objects = [];
  let bad = 0;
  for (const line of lines) {
    if (line.charCodeAt(0) !== 123) { bad += 1; continue; } // not '{'
    try {
      const v = JSON.parse(line);
      if (isObj(v)) objects.push(v);
      else bad += 1;
    } catch { bad += 1; }
  }
  return { objects, bad };
}

/** The start of the file and its end for the cheap scan; `complete` means the lines are the whole file. */
function sampleFile(entry, headBytes, limits) {
  const zst = /\.zst$/i.test(entry.file);
  if (zst || entry.size <= headBytes + limits.tailBytes) {
    const text = zst ? readWhole(entry.file, limits) : readSlice(entry.file, 0, entry.size);
    return { head: jsonLines(text), tail: [], complete: true };
  }
  const head = jsonLines(readSlice(entry.file, 0, headBytes), { dropLast: true });
  const tail = jsonLines(readSlice(entry.file, Math.max(0, entry.size - limits.tailBytes), limits.tailBytes), { dropFirst: true });
  return { head, tail, complete: false };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// turning lines into entries: {kind:'text', role, text, at, origin} | {kind:'tool', name, at}
// ---------------------------------------------------------------------------------------------------------------------------------------------

function textBlocks(content, types) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (typeof block === 'string') parts.push(block);
    else if (isObj(block) && types.includes(block.type) && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n');
}

function cleanClaudeUser(raw) {
  let t = cleanText(raw)
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, '')
    .trim();
  if (!t) return '';
  if (/^Caveat: The messages below were generated by the user while running local commands/.test(t)) return '';
  if (/^<local-command-(stdout|stderr|caveat)>/.test(t)) return '';
  if (/^<bash-(stdout|stderr)>/.test(t)) return '';
  if (/^\[Request interrupted by user/.test(t)) return '';
  const bash = /^<bash-input>([\s\S]*?)<\/bash-input>/.exec(t);
  if (bash) return `!${bash[1].trim()}`;
  const command = /<command-name>\s*([^<]*?)\s*<\/command-name>/.exec(t);
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t);
    return `${command[1]}${args && args[1].trim() ? ' ' + args[1].trim() : ''}`.trim();
  }
  return t;
}

function claudeEntries(obj) {
  if (!isObj(obj) || obj.isSidechain === true) return [];
  const type = obj.type;
  const message = obj.message;
  if ((type !== 'user' && type !== 'assistant') || !isObj(message)) return [];
  if (obj.isMeta === true || obj.isCompactSummary === true || obj.isApiErrorMessage === true) return [];
  const at = parseTime(obj.timestamp);
  if (type === 'user') {
    const text = cleanClaudeUser(textBlocks(message.content, ['text']));
    return text ? [{ kind: 'text', role: 'user', text, at, origin: 'main' }] : [];
  }
  if (message.model === '<synthetic>') return [];
  const out = [];
  const text = cleanText(textBlocks(message.content, ['text'])).trim();
  if (text) out.push({ kind: 'text', role: 'assistant', text, at, origin: 'main' });
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (isObj(block) && typeof block.type === 'string' && block.type.endsWith('tool_use')) out.push({ kind: 'tool', name: oneLine(str(block.name) || 'tool', 40), at });
    }
  }
  return out;
}

// Messages the Codex harness adds on the person's behalf (environment, AGENTS.md, permission text, hook output ...): not something they wrote.
const CODEX_INJECTED = /^<(environment_context|user_instructions|permissions[ _]instructions|turn_aborted|user_shell_command|skill|collaboration_mode|model_switch|subagent_notification|apps_instructions|plugins_instructions|personality_spec|realtime_conversation|hook_prompt|INSTRUCTIONS)\b/i;

function cleanCodexUser(raw, { injectedCheck }) {
  let t = cleanText(raw);
  const marker = '## My request for Codex:';
  const at = t.indexOf(marker);
  if (at !== -1 && /# Context from my IDE setup/.test(t.slice(0, at))) t = t.slice(at + marker.length);
  t = t.trim();
  if (!t) return '';
  if (injectedCheck && (CODEX_INJECTED.test(t) || /^# AGENTS\.md instructions for /.test(t))) return '';
  return t;
}

/** One Codex line (current wrapped shape or the legacy flat one) -> a session_meta payload and/or entries. */
function codexLine(obj) {
  if (!isObj(obj)) return { entries: [] };
  let type;
  let payload;
  if (typeof obj.type === 'string' && isObj(obj.payload)) { type = obj.type; payload = obj.payload; }
  else if (obj.type === 'message' || (typeof obj.type === 'string' && /_call$|^reasoning$/.test(obj.type))) { type = 'response_item'; payload = obj; }
  else if (!obj.type && typeof obj.id === 'string' && obj.timestamp && !obj.record_type) { type = 'session_meta'; payload = obj; }
  else return { entries: [] };
  const at = parseTime(obj.timestamp) || parseTime(payload.timestamp);
  if (type === 'session_meta') return { meta: payload, at, entries: [] };
  if (type === 'event_msg') {
    if (payload.type === 'user_message') {
      const text = cleanCodexUser(str(payload.message), { injectedCheck: false });
      return { at, entries: text ? [{ kind: 'text', role: 'user', text, at, origin: 'event' }] : [] };
    }
    if (payload.type === 'agent_message') {
      const text = cleanText(str(payload.message)).trim();
      return { at, entries: text ? [{ kind: 'text', role: 'assistant', text, at, origin: 'event' }] : [] };
    }
    return { at, entries: [] };
  }
  if (type === 'response_item') {
    const kind = payload.type;
    if (kind === 'message') {
      if (payload.role === 'user') {
        const text = cleanCodexUser(textBlocks(payload.content, ['input_text', 'text']), { injectedCheck: true });
        return { at, entries: text ? [{ kind: 'text', role: 'user', text, at, origin: 'item' }] : [] };
      }
      if (payload.role === 'assistant') {
        const text = cleanText(textBlocks(payload.content, ['output_text', 'text'])).trim();
        return { at, entries: text ? [{ kind: 'text', role: 'assistant', text, at, origin: 'item' }] : [] };
      }
      return { at, entries: [] };
    }
    if (typeof kind === 'string' && /_call$/.test(kind)) {
      const name = oneLine(str(payload.name) || (kind === 'local_shell_call' ? 'shell' : kind.replace(/_call$/, '')), 40);
      return { at, entries: [{ kind: 'tool', name, at }] };
    }
  }
  return { at, entries: [] };
}

/** Entries -> the chat's messages: one assistant message per turn (consecutive assistant text and every tool call in it), tool calls as one line. */
function assemble(entries, { maxMessages, maxChars, redact = false }) {
  let redacted = 0;
  const useEvents = entries.some(e => e.kind === 'text' && e.origin === 'event');
  const blocks = [];
  let toolCalls = 0;
  for (const e of entries) {
    if (e.kind === 'tool') {
      toolCalls += 1;
      let b = blocks[blocks.length - 1];
      if (!b || b.role !== 'assistant') { b = { role: 'assistant', texts: [], tools: new Map(), at: e.at }; blocks.push(b); }
      b.tools.set(e.name, (b.tools.get(e.name) || 0) + 1);
      continue;
    }
    if (e.kind !== 'text') continue;
    if ((e.origin === 'event' && !useEvents) || (e.origin === 'item' && useEvents)) continue;
    const last = blocks[blocks.length - 1];
    if (e.role === 'assistant' && last && last.role === 'assistant') last.texts.push(e.text);
    else blocks.push({ role: e.role, texts: [e.text], tools: new Map(), at: e.at });
  }
  const messages = [];
  let truncated = false;
  for (const b of blocks) {
    let text = b.texts.join('\n\n').trim();
    if (b.tools.size) {
      const names = [...b.tools].map(([name, n]) => (n > 1 ? `${name} x${n}` : name));
      const line = `[tools: ${names.slice(0, 6).join(', ')}${names.length > 6 ? `, +${names.length - 6} more` : ''}]`;
      text = text ? `${text}\n\n${line}` : line;
    }
    if (!text) continue;
    if (messages.length >= maxMessages) { truncated = true; break; }
    if (redact) { const r = redactSecrets(text); text = r.text; redacted += r.n; }
    if (text.length > maxChars) {
      text = `${text.slice(0, maxChars).replace(/[\ud800-\udbff]$/, '')}\n[... this message is longer than Acira keeps: the rest was left out]`;
      truncated = true;
    }
    messages.push({ role: b.role, text, ...(b.at ? { at: b.at } : {}) });
  }
  return { messages, toolCalls, truncated, redacted };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// scan
// ---------------------------------------------------------------------------------------------------------------------------------------------

const newSkipped = () => ({ tooBig: 0, symlink: 0, empty: 0, unreadable: 0, sidechain: 0, subagent: 0, compressedUnsupported: 0, overCap: 0, duplicate: 0 });
const newKind = root => ({ root, found: false, sessions: [], skipped: newSkipped(), badLines: 0, truncatedWalk: false });

function defaultTitle(kind, startedAt) {
  const date = startedAt ? new Date(startedAt).toISOString().slice(0, 10) : '';
  return `${kind === 'codex' ? 'Codex' : 'Claude Code'} session${date ? ' ' + date : ''}`;
}

/** Messages in the sampled part; a file bigger than the sample is extrapolated and flagged. */
function countMessages(entries, complete, sampledBytes, size, limits) {
  const exact = assemble(entries, { maxMessages: limits.maxMessages * 100, maxChars: 1 }).messages.length;
  if (complete || sampledBytes <= 0) return { messages: exact, approx: !complete };
  return { messages: Math.max(exact, Math.round(exact * (size / sampledBytes))), approx: true };
}

function* scanClaude(root, limits, out) {
  const walked = walkFiles(root, { maxDepth: 1, maxEntries: limits.maxWalkEntries, accept: (name, depth) => depth === 1 && /\.jsonl$/i.test(name) });
  out.found = isRealDir(root);
  out.skipped.symlink += walked.symlinks;
  out.truncatedWalk = walked.truncated;
  const eligible = [];
  for (const f of walked.files) {
    if (/^agent-/i.test(path.basename(f.file))) out.skipped.sidechain += 1;
    else if (f.size === 0) out.skipped.empty += 1;
    else if (f.size > limits.maxFileBytes) out.skipped.tooBig += 1;
    else eligible.push(f);
  }
  eligible.sort((a, b) => b.mtimeMs - a.mtimeMs);
  out.skipped.overCap += Math.max(0, eligible.length - limits.maxFiles);
  for (const f of eligible.slice(0, limits.maxFiles)) {
    yield;
    try {
      const sample = sampleFile(f, limits.claudeHeadBytes, limits);
      const head = parseLines(sample.head);
      const tail = parseLines(sample.tail);
      out.badLines += head.bad + tail.bad;
      let customTitle = '';
      let aiTitle = '';
      let summary = '';
      let cwd = '';
      let startedAt;
      let lastAt;
      let sidechainOnly = true;
      const entries = [];
      for (const [i, obj] of [...head.objects, ...tail.objects].entries()) {
        if (obj.type === 'custom-title' && str(obj.customTitle).trim()) customTitle = str(obj.customTitle);
        else if (obj.type === 'ai-title' && str(obj.aiTitle).trim()) aiTitle = str(obj.aiTitle);
        else if (obj.type === 'summary' && str(obj.summary).trim() && !summary) summary = str(obj.summary);
        if (obj.isSidechain !== true && (obj.type === 'user' || obj.type === 'assistant')) sidechainOnly = false;
        if (!cwd && str(obj.cwd)) cwd = str(obj.cwd);
        const at = parseTime(obj.timestamp);
        if (at) { if (!startedAt || at < startedAt) startedAt = at; if (!lastAt || at > lastAt) lastAt = at; }
        if (i < head.objects.length) entries.push(...claudeEntries(obj));
      }
      if (sidechainOnly && head.objects.some(o => o.isSidechain === true)) { out.skipped.sidechain += 1; continue; }
      const count = countMessages(entries, sample.complete, sample.complete ? f.size : limits.claudeHeadBytes, f.size, limits);
      if (count.messages === 0 && sample.complete) { out.skipped.empty += 1; continue; }
      const firstUser = entries.find(e => e.kind === 'text' && e.role === 'user');
      startedAt = startedAt || Math.round(f.birthtimeMs || f.mtimeMs);
      out.sessions.push({
        id: path.basename(f.file).replace(/\.jsonl$/i, ''),
        file: f.file,
        project: projectOfCwd(cwd) || path.basename(path.dirname(f.file)).replace(/^-+/, ''),
        title: titleLine(customTitle || aiTitle || summary || (firstUser && firstUser.text) || defaultTitle('claude', startedAt), limits.titleChars),
        startedAt,
        updatedAt: Math.max(lastAt || 0, startedAt),
        messages: count.messages,
        ...(count.approx ? { messagesApprox: true } : {}),
        bytes: f.size,
      });
    } catch {
      out.skipped.unreadable += 1;
    }
  }
}

function readIndexNames(codexHome, limits) {
  const names = new Map();
  try {
    const file = path.join(codexHome, 'session_index.jsonl');
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > limits.maxFileBytes) return names;
    for (const obj of parseLines(jsonLines(fs.readFileSync(file, 'utf8'))).objects) {
      if (typeof obj.id === 'string' && str(obj.thread_name).trim()) names.set(obj.id.toLowerCase(), str(obj.thread_name));
    }
  } catch { /* no index: titles come from the first message */ }
  return names;
}

/** history.jsonl: the person's prompts across sessions; the oldest one per session is a usable title when the rollout itself had none in its head. */
function readHistoryTitles(codexHome, limits) {
  const titles = new Map();
  try {
    const file = path.join(codexHome, 'history.jsonl');
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > limits.maxFileBytes) return titles;
    for (const obj of parseLines(jsonLines(fs.readFileSync(file, 'utf8'))).objects) {
      const id = str(obj.session_id).toLowerCase();
      const ts = parseTime(obj.ts) || 0;
      if (!id || !str(obj.text).trim()) continue;
      const prev = titles.get(id);
      if (!prev || ts < prev.ts) titles.set(id, { ts, text: str(obj.text) });
    }
  } catch { /* none */ }
  return titles;
}

function codexSessionId(meta, file) {
  if (isObj(meta) && str(meta.id).trim()) return str(meta.id).trim();
  const m = UUID.exec(path.basename(file).replace(/^rollout-\d{4}-\d\d-\d\dT[\d-]+-/, ''));
  return m ? m[0].toLowerCase() : path.basename(file).replace(/\.jsonl(\.zst)?$/i, '');
}

function isCodexSubagent(meta) {
  if (!isObj(meta)) return false;
  const source = meta.source;
  if (isObj(source) && ('subagent' in source || 'sub_agent' in source || 'internal' in source)) return true;
  return ['subagent', 'guardian_review', 'memory_consolidation'].includes(str(meta.thread_source));
}

function* scanCodex(codexHome, limits, out) {
  out.found = isRealDir(codexHome);
  const accept = name => /^rollout-.*\.jsonl(\.zst)?$/i.test(name);
  const files = [];
  for (const sub of ['sessions', 'archived_sessions']) {
    const walked = walkFiles(path.join(codexHome, sub), { maxDepth: 5, maxEntries: limits.maxWalkEntries, accept });
    out.skipped.symlink += walked.symlinks;
    out.truncatedWalk = out.truncatedWalk || walked.truncated;
    files.push(...walked.files);
  }
  const eligible = [];
  for (const f of files) {
    if (f.size === 0) out.skipped.empty += 1;
    else if (f.size > limits.maxFileBytes) out.skipped.tooBig += 1;
    else if (/\.zst$/i.test(f.file) && !HAS_ZSTD) out.skipped.compressedUnsupported += 1;
    else eligible.push(f);
  }
  eligible.sort((a, b) => b.mtimeMs - a.mtimeMs);
  out.skipped.overCap += Math.max(0, eligible.length - limits.maxFiles);
  const names = readIndexNames(codexHome, limits);
  let history;
  const byId = new Map();
  for (const f of eligible.slice(0, limits.maxFiles)) {
    yield;
    try {
      const sample = sampleFile(f, limits.codexHeadBytes, limits);
      const head = parseLines(sample.head);
      const tail = parseLines(sample.tail);
      out.badLines += head.bad + tail.bad;
      let meta;
      let startedAt;
      let lastAt;
      const entries = [];
      for (const [i, obj] of [...head.objects, ...tail.objects].entries()) {
        const line = codexLine(obj);
        if (line.meta && !meta) meta = line.meta;
        if (line.at) { if (!startedAt || line.at < startedAt) startedAt = line.at; if (!lastAt || line.at > lastAt) lastAt = line.at; }
        if (i < head.objects.length) entries.push(...line.entries);
      }
      if (isCodexSubagent(meta)) { out.skipped.subagent += 1; continue; }
      const count = countMessages(entries, sample.complete, sample.complete ? f.size : limits.codexHeadBytes, f.size, limits);
      if (count.messages === 0 && sample.complete) { out.skipped.empty += 1; continue; }
      const id = codexSessionId(meta, f.file);
      const hasEvents = entries.some(e => e.origin === 'event');
      const firstUser = entries.find(e => e.kind === 'text' && e.role === 'user' && (hasEvents ? e.origin === 'event' : true));
      startedAt = parseTime(isObj(meta) ? meta.timestamp : undefined) || startedAt || Math.round(f.birthtimeMs || f.mtimeMs);
      let title = names.get(id.toLowerCase()) || (firstUser && firstUser.text) || '';
      if (!title) {
        history = history || readHistoryTitles(codexHome, limits);
        title = (history.get(id.toLowerCase()) || {}).text || '';
      }
      const session = {
        id,
        file: f.file,
        project: projectOfCwd(isObj(meta) ? meta.cwd : ''),
        title: titleLine(title || defaultTitle('codex', startedAt), limits.titleChars),
        startedAt,
        updatedAt: Math.max(lastAt || 0, startedAt),
        messages: count.messages,
        ...(count.approx ? { messagesApprox: true } : {}),
        bytes: f.size,
        ...(isObj(meta) && meta.history_base ? { partialHistory: true } : {}),
      };
      const prev = byId.get(id);
      if (prev) {
        out.skipped.duplicate += 1; // the same thread in two rollout files (revert / archive): the newest file wins
        if (f.mtimeMs <= prev.mtimeMs) continue;
      }
      byId.set(id, { session, mtimeMs: f.mtimeMs });
    } catch (error) {
      if (error && error.code === 'compressed_unsupported') out.skipped.compressedUnsupported += 1;
      else out.skipped.unreadable += 1;
    }
  }
  out.sessions = [...byId.values()].map(v => v.session);
}

function finish(result) {
  const totals = { sessions: 0, messages: 0, bytes: 0, badLines: 0, skipped: newSkipped() };
  for (const kind of [result.claude, result.codex]) {
    kind.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
    totals.sessions += kind.sessions.length;
    totals.badLines += kind.badLines;
    for (const s of kind.sessions) { totals.messages += s.messages; totals.bytes += s.bytes; }
    for (const key of Object.keys(totals.skipped)) totals.skipped[key] += kind.skipped[key];
  }
  result.totals = totals;
  return result;
}

function* scanGenerator(opts) {
  const limits = limitsOf(opts);
  const roots = resolveRoots(opts);
  const result = { claude: newKind(roots.claude), codex: newKind(roots.codex) };
  yield* scanClaude(roots.claude, limits, result.claude);
  yield* scanCodex(roots.codex, limits, result.codex);
  return finish(result);
}

function runSync(generator) {
  let step = generator.next();
  while (!step.done) step = generator.next();
  return step.value;
}

/**
 * What is there, cheaply (the start and end of each file only). Never throws.
 * -> {claude:{root,found,sessions:[{id,file,project,title,startedAt,updatedAt,messages,messagesApprox?,bytes}],skipped,badLines,truncatedWalk}, codex:{... same, sessions may carry partialHistory}, totals}
 * Options: {home, claudeDir, codexDir, maxFiles (per tool, default 2000), maxFileBytes (default 20 MB)}.
 */
function scanAiHistory(opts = {}) {
  return runSync(scanGenerator(opts));
}

/** The same scan, handing the event loop back every few files so the browser shell stays responsive. */
async function scanAiHistoryAsync(opts = {}) {
  const generator = scanGenerator(opts);
  let n = 0;
  let step = generator.next();
  while (!step.done) {
    if (++n % 16 === 0) await new Promise(resolve => setImmediate(resolve));
    step = generator.next();
  }
  return step.value;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// one session
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** The folders a session file of this kind may live in. */
function allowedRoots(kind, opts) {
  const roots = resolveRoots(opts);
  return kind === 'claude' ? [roots.claude] : [path.join(roots.codex, 'sessions'), path.join(roots.codex, 'archived_sessions')];
}

/** Refuses anything that is not a regular, non-linked, size-capped session file inside the tool's own folders (the path may come from a renderer). */
function checkSessionFile(kind, file, opts, limits) {
  if (typeof file !== 'string' || !file || file.includes('\0')) throw fail('invalid_path', 'Which session?');
  const abs = path.resolve(file);
  const roots = allowedRoots(kind, opts);
  // Where it is claimed to be is checked before the disk is touched, so a path outside the folders cannot even be probed for existence.
  if (!roots.some(root => inside(path.resolve(root), abs) || (realOf(root) && inside(realOf(root), abs)))) throw fail('outside_root', 'That file is not in the tool\'s own history folder.');
  if (!(kind === 'claude' ? /\.jsonl$/i : /\.jsonl(\.zst)?$/i).test(abs)) throw fail('not_a_session', 'That is not a session file.');
  let st;
  try { st = fs.lstatSync(abs); } catch { throw fail('not_found', 'That session is not there any more.'); }
  if (st.isSymbolicLink() || !st.isFile()) throw fail('not_a_file', 'That is not a session file.');
  if (st.size > limits.maxFileBytes) throw fail('too_big', 'That session is bigger than Acira reads.');
  const real = realOf(abs);
  const ok = real && roots.some(root => { const r = realOf(root); return !!r && inside(r, real); });
  if (!ok) throw fail('outside_root', 'That file is not in the tool\'s own history folder.');
  return abs;
}

/**
 * One session as text only. `file` must be a path from scanAiHistory (anything outside the tool's history folders, a link or an oversized file throws
 * {code}). -> {title, messages:[{role:'user'|'assistant', text, at?}], toolCalls, truncated, startedAt?, updatedAt?, badLines, partialHistory?}
 */
function readAiSession(kind, file, opts = {}) {
  const k = KINDS[kind];
  if (!k) throw fail('unknown_kind', `Unknown source: ${String(kind)}`);
  const limits = limitsOf(opts);
  const abs = checkSessionFile(k, file, opts, limits);
  const { objects, bad } = parseLines(jsonLines(readWhole(abs, limits)));
  const entries = [];
  let customTitle = '';
  let aiTitle = '';
  let summary = '';
  let meta;
  let startedAt;
  let updatedAt;
  for (const obj of objects) {
    let line = { entries: [] };
    if (k === 'claude') {
      if (obj.type === 'custom-title' && str(obj.customTitle).trim()) customTitle = str(obj.customTitle);
      else if (obj.type === 'ai-title' && str(obj.aiTitle).trim()) aiTitle = str(obj.aiTitle);
      else if (obj.type === 'summary' && str(obj.summary).trim() && !summary) summary = str(obj.summary);
      line = { entries: claudeEntries(obj), at: obj.isSidechain === true ? undefined : parseTime(obj.timestamp) };
    } else {
      line = codexLine(obj);
      if (line.meta && !meta) meta = line.meta;
    }
    entries.push(...line.entries);
    if (line.at) { if (!startedAt || line.at < startedAt) startedAt = line.at; if (!updatedAt || line.at > updatedAt) updatedAt = line.at; }
  }
  const built = assemble(entries, { ...limits, redact: opts.redact !== false });
  const firstUser = built.messages.find(m => m.role === 'user');
  let title = '';
  if (k === 'claude') title = customTitle || aiTitle || summary || (firstUser && firstUser.text) || '';
  else {
    const id = codexSessionId(meta, abs).toLowerCase();
    title = readIndexNames(resolveRoots(opts).codex, limits).get(id) || (firstUser && firstUser.text) || '';
  }
  startedAt = (k === 'codex' && isObj(meta) && parseTime(meta.timestamp)) || startedAt;
  return {
    title: titleLine(title || defaultTitle(k, startedAt), limits.titleChars),
    messages: built.messages,
    toolCalls: built.toolCalls,
    truncated: built.truncated,
    redacted: built.redacted,
    ...(startedAt ? { startedAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    badLines: bad,
    ...(k === 'codex' && isObj(meta) && meta.history_base ? { partialHistory: true } : {}),
  };
}

module.exports = { scanAiHistory, scanAiHistoryAsync, readAiSession, resolveRoots, LIMITS, HAS_ZSTD, KINDS };
