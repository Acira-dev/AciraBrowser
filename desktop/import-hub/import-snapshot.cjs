'use strict';
// The import hub's own copy of the agent line's browser-services/import-snapshot.cjs (the browser keeps its own file as it is). The hub copies another browser's
// saved passwords and cookies, so its copies live in a folder Acira owns and leftovers are swept. Used only by desktop/import-hub/.
// Reading another browser's SQLite database while that browser runs (D's approach, shared by every importer). A running
// browser keeps its database open and locked, so asking people to close it first is poor. The file and its journal / WAL
// are copied to a private temporary folder with shared access (the copy opens them with FILE_SHARE_READ|WRITE|DELETE on
// Windows, which browsers allow), the copy is queried, and the copy is deleted. The browser's own files are only read.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { DatabaseSync } = require('node:sqlite');

function copyShared(from, to) {
  const input = fs.openSync(from, 'r');
  try {
    const output = fs.openSync(to, 'w', 0o600);
    try {
      const buffer = Buffer.allocUnsafe(1 << 20);
      for (;;) {
        const read = fs.readSync(input, buffer, 0, buffer.length, null);
        if (!read) break;
        fs.writeSync(output, buffer, 0, read);
      }
    } finally {
      fs.closeSync(output);
    }
  } finally {
    fs.closeSync(input);
  }
}

/** Removes the private copy. On Windows a virus scanner often still holds a freshly written copy of a big database (EBUSY/EPERM): it is tried again a few times, and then once
 *  more a little later; whatever happens it never throws, so a good read is not turned into "couldn't read" by the clean-up after it. */
function removeCopy(directory) {
  const attempt = () => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  try { attempt(); } catch {
    const later = setTimeout(() => { try { attempt(); } catch { /* left in the temporary folder, which Windows empties itself */ } }, 5000);
    later.unref?.();
  }
}

// The copies hold another browser's plaintext usernames, URLs and cookie names while they exist, so they live in a folder Acira owns (under its own data folder once the
// importer has been created, else the OS temp folder) and any leftover (a delete that lost to an antivirus scan, a crash) is swept at startup and before the first copy.
const PREFIX = 'acira-import-', LEFTOVER_AGE_MS = 5 * 60 * 1000;
let ownedRoot = null, sweptThisRun = false;

/** Makes snapshots in `directory` (created private, 0700 where the OS has modes) instead of the shared OS temp folder; null goes back to the OS temp folder. */
function useRoot(directory) {
  ownedRoot = null;
  if (!directory) return;
  try { fs.mkdirSync(directory, { recursive: true, mode: 0o700 }); ownedRoot = directory; } catch { /* the OS temp folder is used */ }
}

/** Deletes snapshot folders left behind by an earlier run: in the owned root every folder older than `maxAgeMs`; in the OS temp folder only `acira-import-<6 characters>` ones (and
 *  only old ones, so another running Acira window is never robbed of a copy it is reading). Never throws; a folder still held by a scanner is tried again at the next start. */
function sweepLeftovers({ maxAgeMs = LEFTOVER_AGE_MS, now = Date.now(), roots } = {}) {
  let removed = 0;
  const places = roots || [...new Set([ownedRoot, os.tmpdir()].filter(Boolean))];
  for (const place of places) {
    let entries;
    try { entries = fs.readdirSync(place, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const own = place === ownedRoot;
      if (own ? !entry.name.startsWith(PREFIX) : !new RegExp('^' + PREFIX + '[A-Za-z0-9]{6}$').test(entry.name)) continue;
      const directory = path.join(place, entry.name);
      try {
        if (now - fs.statSync(directory).mtimeMs < maxAgeMs) continue;
        fs.rmSync(directory, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
        removed++;
      } catch { /* held by a scanner: next start */ }
    }
  }
  return removed;
}

/** Copies `name` (required) plus `name-wal` / `name-journal` (when present) from `location` into a new private folder. */
function snapshot(location, name) {
  if (!sweptThisRun) { sweptThisRun = true; sweepLeftovers(); }
  const directory = fs.mkdtempSync(path.join(ownedRoot || os.tmpdir(), PREFIX));
  try {
    for (const file of [name, name + '-wal', name + '-journal']) {
      const from = path.join(location, file);
      if (file === name || fs.existsSync(from)) copyShared(from, path.join(directory, file));
    }
    return directory;
  } catch (error) {
    removeCopy(directory);
    throw error;
  }
}

/** use(database) runs on a copy; one more copy is tried if the first was caught mid-write. If nothing can be copied, the
 *  original is opened read-only as a last resort. The copy is always deleted. */
function readDatabase(location, name, use) {
  let failure;
  for (let attempt = 0; attempt < 2; attempt++) {
    let directory = null, input = null;
    try {
      directory = snapshot(location, name);
      input = new DatabaseSync(path.join(directory, name));
      input.exec('PRAGMA query_only=ON');
      return use(input);
    } catch (error) {
      failure = error;
    } finally {
      try { input?.close(); } catch {}
      if (directory) removeCopy(directory);
    }
  }
  let direct = null;
  try {
    direct = new DatabaseSync(path.join(location, name), { readOnly: true });
    return use(direct);
  } catch {
    throw failure;
  } finally {
    try { direct?.close(); } catch {}
  }
}

module.exports = { copyShared, snapshot, readDatabase, removeCopy, useRoot, sweepLeftovers };
