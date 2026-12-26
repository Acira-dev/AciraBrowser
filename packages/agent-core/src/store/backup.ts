// SPDX-License-Identifier: AGPL-3.0-only
// Rollback safety for agent.sqlite (launch audit PL-15). Two halves:
//   1. Before a schema migration is applied to a database that already holds data, a consistent copy of it is written to <dir>/backups/agent-v<version>-<time>.sqlite
//      (SQLite's own VACUUM INTO, so it is complete and clean even with the WAL on). The last KEEP_BACKUPS copies are kept; older ones are removed.
//   2. When an OLDER build finds a database written by a NEWER one (StoreTooNewError: a bad release was pulled and the previous installer put back), it no longer refuses: it sets the newer
//      file aside (agent.sqlite.newer-v<N>-<time>, never deleted: updating again can use it) and opens the newest backup this build can read. The caller tells the person in plain words.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { eraseGone, markGone, type EraseRequest } from './erase'

export const KEEP_BACKUPS = 3
const NAME = /^agent-v(\d+)-(\d{8}T\d{6}\d{3}Z)\.sqlite$/

export interface BackupInfo {
  /** Absolute path of the copy. */
  file: string
  /** The schema version the copy holds (the version BEFORE the migration that triggered it). */
  version: number
  /** When it was made, ISO 8601 UTC (from the file name). */
  at: string
}

export interface Downgrade {
  /** Schema version found in the database a newer build wrote. */
  found: number
  /** Newest schema version this build understands. */
  known: number
  /** The backup this build opened instead. */
  backup: BackupInfo
  /** Where the newer database was set aside (kept, not deleted). */
  keptNewer: string
}

export const backupDirOf = (dbFile: string): string => path.join(path.dirname(dbFile), 'backups')

const stamp = (ms: number): string => new Date(ms).toISOString().replace(/[-:.]/g, '') // 20261116T153012345Z
const isoOf = (s: string): string => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}.${s.slice(15, 18)}Z`

/** Backups in <dir>/backups, newest first. */
export function listBackups(dbFile: string): BackupInfo[] {
  const dir = backupDirOf(dbFile)
  let names: string[] = []
  try { names = fs.readdirSync(dir) } catch { return [] }
  const out: BackupInfo[] = []
  for (const name of names) {
    const m = NAME.exec(name)
    if (m) out.push({ file: path.join(dir, name), version: Number(m[1]), at: isoOf(m[2]) })
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.version - a.version))
}

/**
 * Copies the open database before a migration. Returns the backup, or null when it could not be made (disk full, read-only folder): the migration then still goes ahead, because every
 * migration runs in one transaction and the caller logs the failure. Removes all but the newest `keep` copies afterwards.
 */
export function backupBeforeMigration(db: DatabaseSync, dbFile: string, fromVersion: number, now: () => number = Date.now, keep = KEEP_BACKUPS): BackupInfo | null {
  const dir = backupDirOf(dbFile)
  try {
    fs.mkdirSync(dir, { recursive: true })
    const at = stamp(now())
    const file = path.join(dir, `agent-v${fromVersion}-${at}.sqlite`)
    const temp = `${file}.tmp`
    try { fs.rmSync(temp, { force: true }) } catch { /* nothing there */ }
    db.exec(`VACUUM INTO '${temp.replace(/'/g, "''")}'`)
    fs.renameSync(temp, file)
    for (const old of listBackups(dbFile).slice(keep)) { try { fs.rmSync(old.file, { force: true }) } catch { /* in use: next time */ } }
    return { file, version: fromVersion, at: isoOf(at) }
  } catch {
    return null
  }
}

/**
 * Sets the newer database aside and puts the newest backup this build can read in its place. Null when there is no such backup (the caller then refuses as before).
 * `known` is the newest schema version this build understands: a backup at a higher version is of no use to it.
 */
export function restoreOlderBackup(dbFile: string, known: number, found: number, now: () => number = Date.now): Downgrade | null {
  const backup = listBackups(dbFile).find((b) => b.version <= known)
  if (!backup) return null
  const keptNewer = `${dbFile}.newer-v${found}-${now()}`
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.renameSync(dbFile + suffix, keptNewer + suffix) } catch { /* not there */ }
    }
    fs.copyFileSync(backup.file, dbFile)
  } catch {
    // put the newer database back if the copy did not happen: never leave the person with no database at all
    try { if (!fs.existsSync(dbFile) && fs.existsSync(keptNewer)) { for (const suffix of ['', '-wal', '-shm']) { try { fs.renameSync(keptNewer + suffix, dbFile + suffix) } catch { /* not there */ } } } } catch { /* nothing more to do */ }
    return null
  }
  return { found, known, backup, keptNewer }
}

/** Every copy of the database that is kept beside it: the pre-migration backups and a database a downgrade set aside (agent.sqlite.newer-v*). */
function copiesOf(dbFile: string): string[] {
  const dir = path.dirname(dbFile)
  const files = listBackups(dbFile).map((b) => b.file)
  try {
    for (const name of fs.readdirSync(dir)) if (name.startsWith(path.basename(dbFile) + '.newer-v') && !/-(wal|shm)$/.test(name)) files.push(path.join(dir, name))
  } catch { /* no folder */ }
  return files
}

/**
 * SEC-REAL-2 (round 2): removes deleted chats, or a removed profile, from every copy of the database that is kept beside it. Everything that goes from the database itself goes from the copy (erase.ts: one list for
 * both), the pages are zeroed (secure_delete) and the file is vacuumed, so what the person deleted is not readable in a copy until it rotates out. The rest stays; a copy that cannot be opened is left alone and
 * counted (`left`).
 */
export function eraseFromCopies(dbFile: string, what: EraseRequest): { scrubbed: number; left: number } {
  const out = { scrubbed: 0, left: 0 }
  if (!what.profileId && !what.chatIds?.length) return out
  for (const file of copiesOf(dbFile)) {
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(file)
      db.exec('PRAGMA secure_delete = ON')
      db.exec('BEGIN IMMEDIATE')
      const gone = markGone(db, what)
      const rows = eraseGone(db, what, gone, true)
      db.exec('COMMIT')
      if (rows > 0) db.exec('VACUUM')
      out.scrubbed++
    } catch {
      out.left++
      try { db?.exec('ROLLBACK') } catch { /* nothing open */ }
    } finally {
      try { db?.close() } catch { /* closed */ }
    }
  }
  return out
}

/** The given chats, removed from every kept copy. Returns how many copies were scrubbed. */
export function scrubBackups(dbFile: string, chatIds: readonly string[]): number {
  return eraseFromCopies(dbFile, { chatIds }).scrubbed
}

/** The schema version stored in an open database, 0 when it is new (no migrations table or no rows). */
export function storedVersion(db: DatabaseSync): number {
  try {
    const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null } | undefined
    return row?.v ?? 0
  } catch {
    return 0
  }
}

/** The plain-words message for the person when an older build opened a backup (shown by the shell once). */
export function downgradeMessage(d: Downgrade): string {
  const when = d.backup.at.slice(0, 16).replace('T', ' ')
  return `This version of Acira is older than the one that last used your data, so it opened your data as it was on ${when} UTC, before that update. Chats and settings changed since then are kept aside and come back if you update again. Nothing was deleted.`
}
