'use strict'; // SPDX-License-Identifier: AGPL-3.0-only
// Reads the OPEN TABS, PINNED TABS and TAB GROUPS of a Chromium-family profile (Chrome, Edge, Brave, Opera, Vivaldi, Arc for Windows, Comet, Dia,
// Aside, BrowserOS, Helium ...) out of its SNSS session files.
//
// The SNSS container and the command ids / payload layouts below are re-derived from the public Chromium source
// (components/sessions/core/session_service_commands.cc, session_command.h/.cc, command_storage_backend.cc, base_session_service_commands.cc,
// serialized_navigation_entry.cc, session_constants.cc, base/pickle.cc) and checked against session files written by a real Chromium
// (tests/fixtures/import-hub/chromium-sessions-real). No Chromium code is copied; only the on-disk format is followed.
//
// File layout, `<profile>/Sessions/`:
//   Session_<ts>   windows + tabs of the browser session (this is what is read).
//   Tabs_<ts>      the TAB RESTORE service (recently closed tabs/windows, other command ids): NEVER read as open tabs.
//   Apps_<ts>      app windows: not read.
//   Sessions_Encrypted/   Chrome 148+ may keep the session encrypted with the OS keychain (file version 5): reported, never decrypted.
//   Current Session / Last Session (+ Current Tabs / Last Tabs): the older layout, in the profile folder or in Sessions/.
// A file is `'SNSS'`, int32 version (1 or 3 are cleartext; 3 adds the 255 "initial state" marker), then commands: uint16 size (includes the id
// byte), uint8 id, payload. The commands are replayed in order exactly like SessionService restore does, so the last write wins and closed tabs and
// windows disappear. A running browser keeps its session file open and appends to it, so the file is read through a private copy.
//
// readChromiumSessions never throws: every read is bounds-checked, the number of commands, windows, tabs and navigations is capped, and a bad,
// truncated or hostile file only yields an empty result with a note.

const fs = require('node:fs'), path = require('node:path'), os = require('node:os');

const MAX_FILE_BYTES = 48 * 1024 * 1024;
const MAX_COMMANDS = 2_000_000;
const MAX_TABS_STORED = 50_000;
const MAX_WINDOWS_STORED = 2048;
const MAX_GROUPS_STORED = 8192;
const MAX_NAVS_PER_TAB = 256;
const MAX_URL_LENGTH = 8192;
const MAX_TITLE_LENGTH = 2048;
const DEFAULT_MAX_TABS = 2000;
const MAX_FILES_TRIED = 3;

// Command ids (session_service_commands.cc). Ids not listed here are ignored (newer Chrome keeps adding some).
const CMD = Object.freeze({
  SET_TAB_WINDOW: 0, SET_TAB_INDEX_IN_WINDOW: 2, TAB_NAV_PRUNED_FROM_BACK: 5, UPDATE_TAB_NAVIGATION: 6, SET_SELECTED_NAVIGATION_INDEX: 7,
  SET_SELECTED_TAB_IN_INDEX: 8, SET_WINDOW_TYPE: 9, TAB_NAV_PRUNED_FROM_FRONT: 11, SET_PINNED_STATE: 12, TAB_CLOSED: 16, WINDOW_CLOSED: 17,
  TAB_NAV_PRUNED: 24, SET_TAB_GROUP: 25, SET_TAB_GROUP_METADATA2: 27, INITIAL_STATE_MARKER: 255,
});
const WINDOW_TYPE_NORMAL = 0;
const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']; // tab_group_color.h TabGroupColorId
// Older Chrome stored the group colour as an SkColor (ARGB); matched to the nearest of Chrome's palette.
const GROUP_COLOR_RGB = [0x5f6368, 0x1a73e8, 0xd93025, 0xf9ab00, 0x188038, 0xd01884, 0xa142f4, 0x007b83, 0xfa903e];

class FormatError extends Error {}
const bad = () => { throw new FormatError('bad payload'); };

/** Reads a base::Pickle (uint32 payload size header, then 4-byte aligned fields), bounds-checked: any overrun throws a FormatError. */
class PickleReader {
  constructor(buffer, start, end) {
    if (end - start < 4) bad();
    const size = buffer.readUInt32LE(start);
    if (size > end - start - 4) bad();
    this.buffer = buffer;
    this.position = start + 4;
    this.end = start + 4 + size;
  }
  need(count) { if (!(count >= 0) || this.position + count > this.end) bad(); }
  hasMore(count = 1) { return this.position + count <= this.end; }
  int32() { this.need(4); const value = this.buffer.readInt32LE(this.position); this.position += 4; return value; }
  uint32() { this.need(4); const value = this.buffer.readUInt32LE(this.position); this.position += 4; return value; }
  bool() { return this.int32() !== 0; }
  uint64() { this.need(8); const value = this.buffer.readBigUInt64LE(this.position); this.position += 8; return value; }
  skipPadded(bytes) { this.position = Math.min(this.end, this.position + ((bytes + 3) & ~3)); }
  string() {
    const length = this.int32();
    if (length < 0) bad();
    this.need(length);
    const value = this.buffer.toString('utf8', this.position, this.position + length);
    this.skipPadded(length);
    return value;
  }
  string16() {
    const length = this.int32();
    if (length < 0) bad();
    this.need(length * 2);
    const value = this.buffer.toString('utf16le', this.position, this.position + length * 2);
    this.skipPadded(length * 2);
    return value;
  }
}

/** Splits an SNSS file into commands. Stops (without throwing) at the first impossible size: a half-written last command is normal. */
function readCommands(buffer) {
  const commands = [];
  let position = 8, truncated = false;
  while (position + 2 <= buffer.length) {
    const size = buffer.readUInt16LE(position);
    if (size < 1) { truncated = true; break; }
    const end = position + 2 + size;
    if (end > buffer.length) { truncated = true; break; }
    if (commands.length >= MAX_COMMANDS) { truncated = true; break; }
    commands.push({ id: buffer[position + 2], start: position + 3, end });
    position = end;
  }
  return { commands, truncated }; // one stray trailing byte is ignored, as Chromium ignores it
}

const closestNavigation = (navigations, index) => { for (let i = 0; i < navigations.length; i++) if (navigations[i].index >= index) return i; return navigations.length; };

function replay(buffer, commands) {
  const tabs = new Map(), windows = new Map(), groupMeta = new Map();
  let badCommands = 0;
  const getTab = (id) => {
    let tab = tabs.get(id);
    if (!tab && tabs.size < MAX_TABS_STORED) { tab = { id, windowId: 0, visualIndex: 0, navigations: [], current: -1, pinned: false, group: null }; tabs.set(id, tab); }
    return tab;
  };
  // A window nothing has declared yet is "constrained" (Chromium prunes it) until its SetWindowType command arrives.
  const getWindow = (id) => {
    let window = windows.get(id);
    if (!window && windows.size < MAX_WINDOWS_STORED) { window = { id, type: WINDOW_TYPE_NORMAL, constrained: true, selected: 0 }; windows.set(id, window); }
    return window;
  };
  const pruneNavigations = (tab, index, count) => {
    if (tab.current >= index && tab.current < index + count) tab.current = index - 1;
    else if (tab.current >= index + count) tab.current -= count;
    const from = closestNavigation(tab.navigations, index), to = closestNavigation(tab.navigations, index + count);
    tab.navigations.splice(from, to - from);
    for (const entry of tab.navigations) if (entry.index >= index) entry.index -= count;
  };
  const groupKeyFrom = (high, low) => high.toString(16).padStart(16, '0') + low.toString(16).padStart(16, '0');

  for (const { id, start, end } of commands) {
    const size = end - start;
    try {
      switch (id) {
        case CMD.SET_TAB_WINDOW: {
          if (size < 8) bad();
          const tab = getTab(buffer.readInt32LE(start + 4));
          if (tab) tab.windowId = buffer.readInt32LE(start);
          break;
        }
        case CMD.SET_TAB_INDEX_IN_WINDOW: {
          if (size < 8) bad();
          const tab = getTab(buffer.readInt32LE(start));
          if (tab) tab.visualIndex = buffer.readInt32LE(start + 4);
          break;
        }
        case CMD.TAB_CLOSED: {
          if (size < 4) bad();
          tabs.delete(buffer.readInt32LE(start));
          break;
        }
        case CMD.WINDOW_CLOSED: {
          if (size < 4) bad();
          windows.delete(buffer.readInt32LE(start));
          break;
        }
        case CMD.TAB_NAV_PRUNED_FROM_BACK: {
          if (size < 8) bad();
          const tab = getTab(buffer.readInt32LE(start));
          if (tab) tab.navigations.splice(closestNavigation(tab.navigations, buffer.readInt32LE(start + 4)));
          break;
        }
        case CMD.TAB_NAV_PRUNED_FROM_FRONT: {
          if (size < 8) bad();
          const count = buffer.readInt32LE(start + 4);
          if (count <= 0) bad();
          const tab = getTab(buffer.readInt32LE(start));
          if (tab) pruneNavigations(tab, 0, count);
          break;
        }
        case CMD.TAB_NAV_PRUNED: {
          if (size < 12) bad();
          const index = buffer.readInt32LE(start + 4), count = buffer.readInt32LE(start + 8);
          if (index < 0 || count <= 0) bad();
          const tab = getTab(buffer.readInt32LE(start));
          if (tab) pruneNavigations(tab, index, count);
          break;
        }
        case CMD.UPDATE_TAB_NAVIGATION: {
          const pickle = new PickleReader(buffer, start, end);
          const tabId = pickle.int32(), index = pickle.int32(), url = pickle.string(), title = pickle.string16();
          if (index < 0 || index > 1_000_000) bad();
          const tab = getTab(tabId);
          if (!tab) break;
          const at = closestNavigation(tab.navigations, index);
          if (at < tab.navigations.length && tab.navigations[at].index === index) tab.navigations[at] = { index, url, title };
          else if (tab.navigations.length < MAX_NAVS_PER_TAB) tab.navigations.splice(at, 0, { index, url, title });
          else bad();
          break;
        }
        case CMD.SET_SELECTED_NAVIGATION_INDEX: {
          if (size < 8) bad();
          const tab = getTab(buffer.readInt32LE(start));
          if (tab) tab.current = buffer.readInt32LE(start + 4);
          break;
        }
        case CMD.SET_SELECTED_TAB_IN_INDEX: {
          if (size < 8) bad();
          const window = getWindow(buffer.readInt32LE(start));
          if (window) window.selected = buffer.readInt32LE(start + 4);
          break;
        }
        case CMD.SET_WINDOW_TYPE: {
          if (size < 8) bad();
          const window = getWindow(buffer.readInt32LE(start));
          if (window) { window.constrained = false; window.type = buffer.readInt32LE(start + 4); }
          break;
        }
        case CMD.SET_PINNED_STATE: {
          if (size < 5) bad();
          const tab = getTab(buffer.readInt32LE(start));
          if (tab) tab.pinned = buffer[start + 4] !== 0;
          break;
        }
        case CMD.SET_TAB_GROUP: {
          // struct { int32 tab_id; uint64 token_high, token_low (8-aligned); bool has_group; } = 32 bytes on 64-bit builds; a 4-aligned build is 24 bytes.
          if (size < 21) bad();
          const aligned = size >= 25;
          const tokenAt = start + (aligned ? 8 : 4), hasGroupAt = tokenAt + 16;
          const tab = getTab(buffer.readInt32LE(start));
          if (!tab) break;
          tab.group = buffer[hasGroupAt] ? groupKeyFrom(buffer.readBigUInt64LE(tokenAt), buffer.readBigUInt64LE(tokenAt + 8)) : null;
          break;
        }
        case CMD.SET_TAB_GROUP_METADATA2: {
          const pickle = new PickleReader(buffer, start, end);
          const key = groupKeyFrom(pickle.uint64(), pickle.uint64());
          const name = pickle.string16(), color = pickle.uint32();
          const collapsed = pickle.hasMore(4) ? pickle.bool() : false; // added in M88
          if (groupMeta.has(key) || groupMeta.size < MAX_GROUPS_STORED) groupMeta.set(key, { name, color, collapsed });
          break;
        }
        default: break; // markers and every other command: not needed
      }
    } catch (error) {
      if (!(error instanceof FormatError) && !(error instanceof RangeError)) throw error;
      badCommands++;
    }
  }
  return { tabs, windows, groupMeta, badCommands };
}

const cleanTitle = (title) => String(title || '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH);

/** 'web' with a credential-free URL, 'notweb' (chrome:, file:, about:, javascript:, data:, extension ...), or 'other' (too long to be a page address). */
function classifyUrl(spec) {
  if (typeof spec !== 'string' || !spec) return { kind: 'notweb' };
  if (spec.length > MAX_URL_LENGTH) return { kind: /^https?:/i.test(spec) ? 'other' : 'notweb' };
  let url;
  try { url = new URL(spec); } catch { return { kind: 'notweb' }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'notweb' };
  url.username = '';
  url.password = '';
  return { kind: 'web', url: url.href };
}

function groupColorName(value) {
  if (Number.isInteger(value) && value >= 0 && value < GROUP_COLORS.length) return GROUP_COLORS[value];
  const rgb = (value >>> 0) & 0xffffff;
  let best = 0, bestDistance = Infinity;
  GROUP_COLOR_RGB.forEach((candidate, i) => {
    const distance = [16, 8, 0].reduce((sum, shift) => sum + (((rgb >> shift) & 255) - ((candidate >> shift) & 255)) ** 2, 0);
    if (distance < bestDistance) { best = i; bestDistance = distance; }
  });
  return GROUP_COLORS[best];
}

function emptyReport(extra = {}) {
  return { files: [], windows: 0, tabs: 0, pinned: 0, groups: 0, skippedNotWeb: 0, skippedOther: 0, ...extra };
}

/** Parses one SNSS buffer. Returns { ok, note?, windows, groups, report } and never throws. */
function parseSessionBuffer(input, options = {}) {
  const maxTabs = Math.min(Math.max(Number.isFinite(options.maxTabs) ? Math.floor(options.maxTabs) : DEFAULT_MAX_TABS, 1), 50_000);
  const result = { ok: false, windows: [], groups: [], report: emptyReport({ commands: 0, badCommands: 0, truncated: false }) };
  try {
    if (!Buffer.isBuffer(input) || input.length < 8) return { ...result, note: 'The session file is empty or too short.' };
    if (input.readUInt32LE(0) !== 0x53534e53) return { ...result, note: 'The session file is not an SNSS file.' };
    const version = input.readInt32LE(4);
    result.report.version = version;
    if (version === 5 || version === 2 || version === 4) return { ...result, note: 'The browser keeps its session encrypted, so it cannot be read.', report: { ...result.report, unreadable: true } };
    if (version !== 1 && version !== 3) return { ...result, note: `Unsupported session file version ${version}.` };

    const { commands, truncated } = readCommands(input);
    result.report.commands = commands.length;
    result.report.truncated = truncated;
    const state = replay(input, commands);
    result.report.badCommands = state.badCommands;

    // AddTabsToWindows: tabs with a window and at least one navigation go into their window (an unknown window is created "constrained" and dropped).
    const byWindow = new Map();
    for (const tab of state.tabs.values()) {
      if (!tab.windowId || !tab.navigations.length) continue;
      if (!state.windows.has(tab.windowId)) continue; // closed (or never declared) window: Chromium would re-create it "constrained" and drop it
      if (!byWindow.has(tab.windowId)) byWindow.set(tab.windowId, []);
      byWindow.get(tab.windowId).push(tab);
    }
    const report = result.report;
    const usedGroups = new Map();
    let kept = 0;
    for (const windowId of [...byWindow.keys()].sort((a, b) => a - b)) {
      const window = state.windows.get(windowId), tabs = byWindow.get(windowId);
      if (!window || window.constrained) continue; // Chromium discards these as well
      tabs.sort((a, b) => (a.visualIndex - b.visualIndex) || (a.id - b.id));
      if (window.type !== WINDOW_TYPE_NORMAL) { report.skippedOther += tabs.length; continue; }
      let activeIndex = tabs.findIndex((tab) => tab.visualIndex === window.selected);
      if (activeIndex < 0) activeIndex = 0;
      const out = [];
      tabs.forEach((tab, index) => {
        // The selected navigation entry: the first entry at or after `current`, else the last one.
        const at = closestNavigation(tab.navigations, tab.current);
        const entry = tab.navigations[at] || tab.navigations[tab.navigations.length - 1];
        const classified = classifyUrl(entry.url);
        if (classified.kind === 'notweb') { report.skippedNotWeb++; return; }
        if (classified.kind === 'other' || kept >= maxTabs) { report.skippedOther++; return; }
        kept++;
        const groupKey = tab.group || null;
        if (groupKey && !usedGroups.has(groupKey)) {
          const meta = state.groupMeta.get(groupKey);
          usedGroups.set(groupKey, { key: groupKey, name: cleanTitle(meta?.name), color: groupColorName(meta ? meta.color : 0), collapsed: Boolean(meta?.collapsed) });
        }
        out.push({ url: classified.url, title: cleanTitle(entry.title) || classified.url, pinned: tab.pinned, groupKey, active: index === activeIndex, index });
      });
      if (out.length) result.windows.push({ id: windowId, tabs: out });
    }
    result.groups = [...usedGroups.values()];
    report.windows = result.windows.length;
    report.tabs = kept;
    report.pinned = result.windows.reduce((sum, window) => sum + window.tabs.filter((tab) => tab.pinned).length, 0);
    report.groups = result.groups.length;
    result.ok = true;
    if (!kept) result.note = 'No open web tabs were found in this session.';
    return result;
  } catch (error) {
    return { ...result, ok: false, windows: [], groups: [], note: 'The session file could not be read.', report: { ...result.report, windows: 0, tabs: 0, pinned: 0, groups: 0, unreadable: true } };
  }
}

// ---- files: which one to read, and reading it through a private copy ---------------------------------------------------------------------------

let snapshotHelpers = null;
function helpers() {
  if (snapshotHelpers) return snapshotHelpers;
  try { snapshotHelpers = require('./import-snapshot.cjs'); } catch { snapshotHelpers = {}; }
  return snapshotHelpers;
}

function copyShared(from, to) {
  const copy = helpers().copyShared;
  if (typeof copy === 'function') return copy(from, to);
  const input = fs.openSync(from, 'r');
  try {
    const output = fs.openSync(to, 'w', 0o600);
    try {
      const chunk = Buffer.allocUnsafe(1 << 20);
      for (;;) {
        const read = fs.readSync(input, chunk, 0, chunk.length, null);
        if (!read) break;
        fs.writeSync(output, chunk, 0, read);
      }
    } finally { fs.closeSync(output); }
  } finally { fs.closeSync(input); }
}

function removeCopy(directory) {
  const remove = helpers().removeCopy;
  if (typeof remove === 'function') return remove(directory);
  try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); } catch { /* the temporary folder is emptied by the OS */ }
}

/** Copies the file to a private temp folder (a running browser holds it open and appends to it), reads the copy, deletes it. Returns null if it can't be read. */
function readSnapshot(file) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let directory = null;
    try {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-snss-'));
      const copy = path.join(directory, 'session');
      copyShared(file, copy);
      const size = fs.statSync(copy).size;
      if (size > MAX_FILE_BYTES) return { tooLarge: true };
      return { buffer: fs.readFileSync(copy) };
    } catch { /* tried again once: the browser may have been writing */ } finally {
      if (directory) removeCopy(directory);
    }
  }
  return null;
}

function listCandidates(profileLocation) {
  const found = [];
  let encryptedFound = false;
  const consider = (file, name, kind) => {
    try {
      const stat = fs.statSync(file);
      if (stat.isFile()) found.push({ file, name, kind, mtime: stat.mtimeMs, stamp: Number(/\d+$/.exec(name)?.[0] ?? 0) });
    } catch { /* gone or unreadable */ }
  };
  const sessionsDirectory = path.join(profileLocation, 'Sessions');
  for (const directory of [sessionsDirectory, profileLocation]) {
    let names = [];
    try { names = fs.readdirSync(directory); } catch { continue; }
    for (const name of names) {
      if (directory === sessionsDirectory && /^Session_\d+$/.test(name)) consider(path.join(directory, name), name, 'session');
      else if (name === 'Current Session' || name === 'Last Session') consider(path.join(directory, name), name, 'legacy');
    }
  }
  try { encryptedFound = fs.readdirSync(path.join(profileLocation, 'Sessions_Encrypted')).some((name) => /^Session_\d+$/.test(name)); } catch { /* none */ }
  found.sort((a, b) => (b.mtime - a.mtime) || (b.stamp - a.stamp) || (a.name < b.name ? -1 : 1));
  return { files: found, encryptedFound };
}

/**
 * readChromiumSessions(profileLocation, { maxTabs }) -> { ok, note?, windows: [{ id, tabs: [{ url, title, pinned, groupKey, active, index }] }],
 *   groups: [{ key, name, color, collapsed }], report: { files, windows, tabs, pinned, groups, skippedNotWeb, skippedOther, unreadable? } }
 * The newest session file that holds at least one open web tab wins (a browser that starts a fresh session leaves the previous one behind).
 * `index` is the tab's position in its window's tab strip (before non-web tabs were dropped); `title` falls back to the URL when the file has none.
 */
function readChromiumSessions(profileLocation, options = {}) {
  const fail = (note, extra = {}) => ({ ok: false, note, windows: [], groups: [], report: emptyReport(extra) });
  try {
    if (typeof profileLocation !== 'string' || !profileLocation) return fail('No profile folder was given.');
    const { files, encryptedFound } = listCandidates(profileLocation);
    if (!files.length) {
      return encryptedFound ? fail('The browser keeps its session encrypted, so it cannot be read.', { unreadable: true }) : fail('No session files were found in this profile.');
    }
    const readNames = [];
    let firstParsed = null, unreadable = false, lastNote = '';
    for (const candidate of files.slice(0, MAX_FILES_TRIED)) {
      const snapshot = readSnapshot(candidate.file);
      if (!snapshot || snapshot.tooLarge) { unreadable = true; lastNote = snapshot ? 'A session file is too large to read.' : 'A session file could not be read.'; continue; }
      readNames.push(candidate.name);
      const parsed = parseSessionBuffer(snapshot.buffer, options);
      if (parsed.report.unreadable) unreadable = true;
      if (parsed.note && !parsed.ok) lastNote = parsed.note;
      if (!parsed.ok) continue;
      if (!firstParsed) firstParsed = { parsed, name: candidate.name };
      if (parsed.report.tabs > 0) {
        const note = candidate.name === firstParsed.name ? parsed.note : `Used ${candidate.name}: the newer session file had no open web tabs.`;
        const result = { ...parsed, report: { ...parsed.report, files: readNames.slice(), source: candidate.name } };
        if (note) result.note = note; else delete result.note;
        return result;
      }
    }
    if (firstParsed) return { ...firstParsed.parsed, report: { ...firstParsed.parsed.report, files: readNames.slice(), source: firstParsed.name } };
    return fail(lastNote || 'No session file could be read.', { files: readNames, ...(unreadable ? { unreadable: true } : {}) });
  } catch {
    return fail('The session files could not be read.', { unreadable: true });
  }
}

module.exports = { readChromiumSessions, parseSessionBuffer, SNSS_COMMANDS: CMD };
