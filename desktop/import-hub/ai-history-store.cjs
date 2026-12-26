'use strict'; // SPDX-License-Identifier: AGPL-3.0-only
// Puts chats read by ai-history.cjs into Acira's own chat history as READ-ONLY ARCHIVED chats, and takes them out again.
//
// An imported chat is an ordinary row of the agent store's `chats` table plus one `messages` row per message (the same rows chats.list / chats.get /
// chats.delete / chats.rename already serve), marked so nothing treats it as a live run:
//   chat    {id, title, createdAt, updatedAt, readOnly: true, aiHistoryImport: {source: 'claude-code'|'codex', batchId, sourceId, importedAt, messages, toolCalls?, project?, truncated?, partialHistory?, redacted?}}
//   message {id, chatId, ord, role, createdAt, ui: {id, role, parts:[{type:'text', text}]}}      (no runId: there is no run, no events, no screenshots)
// The runtime refuses to start a run in a readOnly chat (run-manager.createRun), so imported text is never loaded as model history. Starting a NEW chat is the
// only way to use what was imported, and that is the person's own copy-and-paste.
//
// The chat id is derived from source + session id, so importing again adds nothing (a chat that is already there is counted as a duplicate and left as it is,
// including a title the person renamed). Every chat an import creates carries its batchId, so Undo removes exactly those chats and their messages.

const crypto = require('node:crypto');
const reader = require('./ai-history.cjs');

const SOURCES = Object.freeze({ 'claude-code': 'cc', codex: 'cx' });
const SOURCE_LABELS = Object.freeze({ 'claude-code': 'Claude Code', codex: 'Codex' });
const MAX_MESSAGES = reader.LIMITS.maxMessages;
const MAX_CHARS = reader.LIMITS.maxChars;

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const finiteTime = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined);

/** The stable chat id of an imported session: the same session always maps to the same id, whichever batch imports it. */
function chatIdFor(source, sourceId) {
  const prefix = SOURCES[source];
  if (!prefix) throw new Error(`Unknown source: ${String(source)}`);
  return `imp_${prefix}_${crypto.createHash('sha256').update(`${source}:${sourceId}`).digest('hex').slice(0, 24)}`;
}

const messageIdFor = (chatId, ord) => `${chatId}_m${String(ord).padStart(4, '0')}`;

function newBatchId(now = Date.now) {
  return `aihist-${Math.floor(now()).toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

function titleOf(chat) {
  const t = String(chat.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return t || `Imported from ${SOURCE_LABELS[chat.source]}`;
}

/** Everything one imported chat adds to the store, or undefined when the chat is not importable (unknown source, no id, no messages). */
function rowsOf(chat, { batchId, importedAt }) {
  if (!isObj(chat) || !SOURCES[chat.source]) return undefined;
  const sourceId = typeof chat.sourceId === 'string' ? chat.sourceId.trim() : '';
  if (!sourceId || sourceId.length > 300) return undefined;
  const messages = [];
  for (const m of Array.isArray(chat.messages) ? chat.messages : []) {
    if (!isObj(m) || (m.role !== 'user' && m.role !== 'assistant') || typeof m.text !== 'string' || !m.text.trim()) continue;
    if (messages.length >= MAX_MESSAGES) break;
    messages.push({ role: m.role, text: m.text.length > MAX_CHARS ? m.text.slice(0, MAX_CHARS) : m.text, at: finiteTime(m.at) });
  }
  if (!messages.length) return undefined;
  const id = chatIdFor(chat.source, sourceId);
  const createdAt = finiteTime(chat.createdAt) || messages.find(m => m.at)?.at || importedAt;
  const updatedAt = Math.max(createdAt, finiteTime(chat.updatedAt) || 0, ...messages.map(m => m.at || 0));
  const row = {
    id,
    title: titleOf(chat),
    createdAt,
    updatedAt,
    readOnly: true,
    aiHistoryImport: {
      source: chat.source,
      batchId,
      sourceId,
      importedAt,
      messages: messages.length,
      ...(Number.isInteger(chat.toolCalls) && chat.toolCalls > 0 ? { toolCalls: chat.toolCalls } : {}),
      ...(typeof chat.project === 'string' && chat.project ? { project: chat.project.slice(0, 120) } : {}),
      ...(chat.truncated === true ? { truncated: true } : {}),
      ...(chat.partialHistory === true ? { partialHistory: true } : {}),
      ...(Number.isInteger(chat.redacted) && chat.redacted > 0 ? { redacted: chat.redacted } : {}),
    },
  };
  let last = createdAt; // createdAt never goes backwards, so a listing ordered by time (the shell's fallback handlers) keeps the conversation in order
  const rows = messages.map((m, ord) => {
    const mid = messageIdFor(id, ord);
    last = m.at && m.at >= last ? m.at : last;
    return { id: mid, chatId: id, ord, role: m.role, createdAt: last, ui: { id: mid, role: m.role, parts: [{ type: 'text', text: m.text }] } };
  });
  return { row, rows };
}

function inTransaction(store, fn) {
  return typeof store.transaction === 'function' ? store.transaction(fn) : fn();
}

/**
 * Adds the chats to the store as archived, read-only chats. `chats`: [{source:'claude-code'|'codex', sourceId, title, createdAt, updatedAt,
 * messages:[{role:'user'|'assistant', text, at?}], toolCalls?, truncated?, project?, partialHistory?, redacted?}].
 * -> {batchId, created, duplicates, failed, empty, chatIds (the ones this call created)}. Idempotent: a session already imported is a duplicate, not a copy.
 */
function importArchivedChats(store, chats, { batchId, now = Date.now } = {}) {
  const id = typeof batchId === 'string' && batchId ? batchId : newBatchId(now);
  const chatsRepo = store.repo('chats');
  const messagesRepo = store.repo('messages');
  const out = { batchId: id, created: 0, duplicates: 0, failed: 0, empty: 0, chatIds: [] };
  for (const chat of Array.isArray(chats) ? chats : []) {
    const built = rowsOf(chat, { batchId: id, importedAt: now() });
    if (!built) { out.empty += 1; continue; }
    if (chatsRepo.get(built.row.id)) { out.duplicates += 1; continue; }
    try {
      inTransaction(store, () => {
        for (const m of built.rows) messagesRepo.put(m);
        chatsRepo.put(built.row); // last: a chat that exists is complete
      });
      out.created += 1;
      out.chatIds.push(built.row.id);
    } catch {
      out.failed += 1;
      try { for (const m of built.rows) messagesRepo.delete(m.id); chatsRepo.delete(built.row.id); } catch { /* nothing more to do */ }
    }
  }
  return out;
}

const isImportRow = row => isObj(row) && isObj(row.aiHistoryImport) && typeof row.aiHistoryImport.batchId === 'string' && /^imp_(cc|cx)_/.test(String(row.id));

/** Undo: removes exactly the chats (and their messages) that the batch created. Chats that are not imports are never touched. -> {removed, messages} */
function removeImportedChats(store, batchId) {
  if (typeof batchId !== 'string' || !batchId) return { removed: 0, messages: 0 };
  const chatsRepo = store.repo('chats');
  const messagesRepo = store.repo('messages');
  const mine = chatsRepo.list().filter(row => isImportRow(row) && row.aiHistoryImport.batchId === batchId);
  let messages = 0;
  inTransaction(store, () => {
    for (const chat of mine) {
      for (const m of messagesRepo.list({ chatId: chat.id })) {
        if (m.chatId !== chat.id) continue;
        messagesRepo.delete(m.id);
        messages += 1;
      }
      chatsRepo.delete(chat.id);
    }
  });
  return { removed: mine.length, messages };
}

/** The imports still in the history, newest first, so an Undo button survives a restart. -> [{batchId, importedAt, chats, messages, sources:{'claude-code', codex}}] */
function listImportBatches(store) {
  const batches = new Map();
  for (const row of store.repo('chats').list()) {
    if (!isImportRow(row)) continue;
    const info = row.aiHistoryImport;
    let b = batches.get(info.batchId);
    if (!b) { b = { batchId: info.batchId, importedAt: info.importedAt || 0, chats: 0, messages: 0, sources: { 'claude-code': 0, codex: 0 } }; batches.set(info.batchId, b); }
    b.chats += 1;
    b.messages += Number.isInteger(info.messages) ? info.messages : 0;
    if (info.source in b.sources) b.sources[info.source] += 1;
    b.importedAt = Math.max(b.importedAt, info.importedAt || 0);
  }
  return [...batches.values()].sort((a, b) => b.importedAt - a.importedAt);
}

/** The scan as the panel may see it: no file paths (the renderer never names a file; main looks sessions up again by id). */
function previewOfScan(scan) {
  const kind = (source, k) => ({
    source,
    label: SOURCE_LABELS[source],
    root: k.root,
    found: k.found,
    skipped: k.skipped,
    badLines: k.badLines,
    sessions: k.sessions.map(s => ({
      ref: `${source}:${s.id}`,
      id: s.id,
      project: s.project,
      title: s.title,
      startedAt: s.startedAt,
      updatedAt: s.updatedAt,
      messages: s.messages,
      ...(s.messagesApprox ? { messagesApprox: true } : {}),
      bytes: s.bytes,
    })),
  });
  return { 'claude-code': kind('claude-code', scan.claude), codex: kind('codex', scan.codex), totals: scan.totals };
}

/** What would be imported, cheaply, for the "show me first" step. Reads nothing but the start and end of each file. */
async function previewAiHistory(opts = {}) {
  return previewOfScan(await reader.scanAiHistoryAsync(opts));
}

const tick = () => new Promise(resolve => setImmediate(resolve));

/**
 * The whole import: scan the default folders (or `home`/`claudeDir`/`codexDir`), read each wanted session, add it as an archived chat.
 * Options: {sources: ['claude-code','codex'] (default both), refs: ['claude-code:<id>', ...] (default every session found), batchId, now, signal (AbortSignal: stops
 * between sessions; what was imported stays and is one undoable batch), onProgress({done, total}), home, claudeDir, codexDir, maxFiles, maxMessages, maxChars}.
 * -> {batchId, created, duplicates, failed, empty, chatIds, cancelled, skipped (what the scan could not read, by reason)}
 */
async function importAiHistory(store, opts = {}) {
  const now = opts.now || Date.now;
  const batchId = typeof opts.batchId === 'string' && opts.batchId ? opts.batchId : newBatchId(now);
  const sources = Array.isArray(opts.sources) && opts.sources.length ? opts.sources.filter(s => SOURCES[s]) : Object.keys(SOURCES);
  const wanted = Array.isArray(opts.refs) ? new Set(opts.refs.map(String)) : undefined;
  const scan = await reader.scanAiHistoryAsync(opts);
  const targets = [];
  for (const [source, k] of [['claude-code', scan.claude], ['codex', scan.codex]]) {
    if (!sources.includes(source)) continue;
    for (const s of k.sessions) if (!wanted || wanted.has(`${source}:${s.id}`)) targets.push({ source, s });
  }
  const result = { batchId, created: 0, duplicates: 0, failed: 0, empty: 0, chatIds: [], cancelled: false, skipped: scan.totals.skipped };
  const chatsRepo = store.repo('chats');
  let done = 0;
  for (const { source, s } of targets) {
    if (opts.signal && opts.signal.aborted) { result.cancelled = true; break; }
    await tick(); // the browser shell shares this process: hand the event loop back after every session
    done += 1;
    if (typeof opts.onProgress === 'function') { try { opts.onProgress({ done, total: targets.length }); } catch { /* the caller's problem */ } }
    if (chatsRepo.get(chatIdFor(source, s.id))) { result.duplicates += 1; continue; } // already there: do not even read it
    try {
      const read = reader.readAiSession(source, s.file, opts);
      const one = importArchivedChats(store, [{
        source, sourceId: s.id, title: read.title || s.title, createdAt: s.startedAt, updatedAt: s.updatedAt,
        messages: read.messages, toolCalls: read.toolCalls, truncated: read.truncated, redacted: read.redacted, project: s.project, partialHistory: read.partialHistory === true || s.partialHistory === true,
      }], { batchId, now });
      result.created += one.created;
      result.duplicates += one.duplicates;
      result.failed += one.failed;
      result.empty += one.empty;
      result.chatIds.push(...one.chatIds);
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

module.exports = { importArchivedChats, removeImportedChats, listImportBatches, importAiHistory, previewAiHistory, previewOfScan, chatIdFor, messageIdFor, newBatchId, SOURCES, SOURCE_LABELS };
