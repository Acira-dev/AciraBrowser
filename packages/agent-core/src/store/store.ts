// SPDX-License-Identifier: AGPL-3.0-only
// Agent store on node:sqlite (DatabaseSync, WAL) at <dir>/agent.sqlite, frames as JPEG files under <dir>/frames/<runId>/<seq>.jpg.
// Implements contracts.Store. No electron import; the folder is chosen by the caller (userData/acira-agent).
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import type { AuditChainStatus, Repo, RunEvent, RunState, SecretBox, Store } from '../contracts'
import { nextLink, statusOf, verifyRun, type ChainRow, type RunVerdict } from '../audit/chain'
import { createSealKeeper, type SealKeeper } from '../audit/seal'
import { MIGRATIONS, REPO_TABLES, StoreTooNewError, migrate, type Migration } from './schema'
import { backupBeforeMigration, eraseFromCopies, restoreOlderBackup, scrubBackups, storedVersion, type BackupInfo, type Downgrade } from './backup'
import { eraseGone, markGone, type EraseRequest } from './erase'
import { RUN_OUTPUTS, UPLOADS, outputsSegment, safeSegment } from './folders'
import { getSetting, putSetting, type SettingRows } from './settings-keys'
import { PURGE_RESERVED_SETTINGS_SQL, isReservedSetting, reservedSettingError } from './reserved-settings'

export interface StorePaths { dir: string; dbFile: string; framesDir: string }

export interface CreateStoreOptions {
  /** userData/acira-agent. Created when missing. */
  dir: string
  now?: () => number
  /** Replace an unreadable database file by a fresh one (the old file is kept as agent.sqlite.corrupt-<time>). Default true. */
  recoverCorrupt?: boolean
  migrations?: Migration[]
  /** Copy a database that holds data to <dir>/backups before a schema migration is applied to it; the last 3 copies are kept (backup.ts). Default true. */
  backupBeforeMigration?: boolean
  /** When a NEWER build wrote this database, open the newest backup this build can read (and keep the newer file aside) instead of refusing. Default true. */
  fallbackToBackup?: boolean
  /**
   * R101 SEC-L2b (S2): the OS-protected store the app already uses for secrets. With it the latest state of the history's hash chain is also kept outside the database (audit/seal.ts), so
   * that deleting a whole tail of events is noticed. Without one (a test, no OS store) nothing is kept and nothing is checked.
   */
  auditSeal?: SecretBox
  /** Where the seal's own messages go (a difference found, a seal that could not be written). Never holds history. */
  log?: (message: string) => void
}

export interface FrameDeleteFilter {
  runId?: string
  before?: number
  /** The person asked for the deletion (Recordings > Delete): each picture's bytes are overwritten and flushed before its file goes, so nothing stays readable in the freed space. Retention sweeps do not (they are many, and the pictures are encrypted at rest). */
  wipe?: boolean
}

export interface AgentStore extends Store {
  readonly paths: StorePaths
  readonly version: number
  /** Set when the database was unreadable and replaced; the value is the path of the kept copy. */
  readonly recoveredFrom?: string
  /** Set when this open applied a schema migration to a database that held data: the version it came from and the backup written first (null when the copy could not be made). */
  readonly migrated?: { from: number; to: number; backup: BackupInfo | null }
  /** Set when a NEWER build had written the database and this older one opened the newest backup it can read: what was found, which backup, where the newer file was kept (backup.ts downgradeMessage). */
  readonly downgraded?: Downgrade
  settings: { get<T = unknown>(key: string, fallback?: T): T; set(key: string, value: unknown): void }
  framePath(runId: string, seq: number): string
  /** The URL the panel uses for a frame: acira-agent://frames/<runId>/<seq>.jpg */
  frameUrl(runId: string, seq: number): string
  frameCount(runId?: string): number
  /** Frames on disk: how many, how many bytes, how many runs have any. */
  frameStats(): { frames: number; bytes: number; runs: number }
  /** Deletes frame files and their index rows. With no filter: every recording. Returns the number of frames removed. */
  deleteFrames(filter?: FrameDeleteFilter): number
  /** HI-3: the step-by-step detail (events) of one run, keeping the run row and its chat. Returns how many rows went. */
  deleteEvents(runId: string): number
  /** Run row, events, approvals, quarantine cases and frames of one run. */
  deleteRun(runId: string): void
  /** Marks runs left in a live state as interrupted (previous process ended mid-run). Returns how many. */
  markInterruptedRuns(): number
  /** Remove deleted chats from the copies kept beside the database (backups.ts scrubBackups). */
  scrubBackups(chatIds: readonly string[]): number
  /** Deleted chats: their rows in every table (erase.ts), their files, their entries in the settings and their rows in the copies beside the database. */
  eraseChats(chatIds: readonly string[]): ErasedFromStore
  /**
   * A removed browser profile: every chat, task, recording, attached file, memory, rule, schedule, skill, learned answer, grant and chat app of it, in the database and in the copies beside it. Other profiles are
   * not touched. Can be called again: an erase that was cut off (the files go before the rows that name them) is finished by the next one. Throws when the database refused, so that the caller tries again.
   */
  eraseProfile(profileId: string): ErasedFromStore
  /** The chats that eraseProfile would erase. */
  chatsOfProfile(profileId: string): string[]
  checkpoint(): void
  close(): void
}

export interface ErasedFromStore {
  chats: string[]
  /** Something is still there: a folder that could not be removed (a file in it is open), a copy that could not be written. The next erase finds it. */
  left: number
}

const RUN_ID = /^[A-Za-z0-9_-]{1,80}$/
const KEY = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/
const COLUMN_KEYS: Record<string, string> = { runId: 'run_id', chatId: 'chat_id', profileId: 'profile_id', seq: 'seq' }
const ORDER_KEYS: Record<string, string> = { createdAt: 'created_at', updatedAt: 'updated_at', seq: 'seq', id: 'id' }
const LIVE_RUN_STATES = ['planning', 'awaiting_rules', 'running', 'awaiting_approval', 'quarantined', 'user_control', 'stopping']

type Row = Record<string, unknown> & { id: string }
type Raw = { id: string; data: string }

function str(value: unknown): string | null { return typeof value === 'string' && value ? value : null }
function int(value: unknown): number | null { return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null }

function isCorrupt(error: unknown): boolean {
  const e = error as { message?: string; errcode?: number } | undefined
  return e?.errcode === 11 || e?.errcode === 26 || /malformed|not a database|corrupt/i.test(String(e?.message ?? ''))
}

interface OpenResult { db: DatabaseSync; version: number; recoveredFrom?: string; migrated?: { from: number; to: number; backup: BackupInfo | null }; downgraded?: Downgrade }

function openDb(file: string, migrations: Migration[], recover: boolean, now: () => number, backup: boolean, fallback: boolean): OpenResult {
  const known = Math.max(0, ...migrations.map((m) => m.version))
  const attempt = (): OpenResult => {
    const db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA journal_mode = WAL')
      // Q-REL: FULL, not NORMAL. In WAL mode NORMAL does not fsync at commit, so a power loss / OS crash could roll back the record of a write
      // that already left the machine (ledger.markSent's inflight op, the effect journal's 'sent' row): after the reboot neither the 'unknown'
      // step nor the "already done?" guard would exist. FULL syncs the WAL on every commit (one fsync; WAL keeps it cheap).
      db.exec('PRAGMA synchronous = FULL')
      db.exec('PRAGMA foreign_keys = ON')
      db.exec('PRAGMA busy_timeout = 5000')
      // SEC-REAL-2: "Delete this chat" really deletes: a deleted row's bytes are zeroed in the page instead of staying readable in a free page (the WAL is emptied by checkpoint())
      db.exec('PRAGMA secure_delete = ON')
      // PL-15: a database that already holds data is copied before a migration changes it (a bad release can then be rolled back: the older build opens the copy, see below)
      const from = storedVersion(db)
      const pending = from > 0 && from < known
      const copy = pending && backup ? backupBeforeMigration(db, file, from, now) : null
      const version = migrate(db, migrations, now)
      return pending ? { db, version, migrated: { from, to: version, backup: copy } } : { db, version }
    } catch (error) {
      try { db.close() } catch { /* never opened */ }
      throw error
    }
  }
  try {
    return attempt()
  } catch (error) {
    // PL-15: a NEWER build wrote this database. An older build used to refuse to open it, which left the person without their data after a bad release was pulled. Now it opens the newest
    // backup it can read and says so (the newer file is kept aside, never deleted); with no backup it refuses as before.
    if (fallback && error instanceof StoreTooNewError) {
      const restored = restoreOlderBackup(file, error.known, error.found, now)
      if (restored) return { ...attempt(), downgraded: restored }
    }
    if (!recover || error instanceof StoreTooNewError || !isCorrupt(error)) throw error
    const kept = `${file}.corrupt-${now()}`
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.renameSync(file + suffix, kept + suffix) } catch { /* not there */ }
    }
    return { ...attempt(), recoveredFrom: kept }
  }
}

export function createStore(options: CreateStoreOptions): AgentStore {
  const now = options.now ?? Date.now
  const dir = path.resolve(options.dir)
  const paths: StorePaths = { dir, dbFile: path.join(dir, 'agent.sqlite'), framesDir: path.join(dir, 'frames') }
  fs.mkdirSync(paths.framesDir, { recursive: true })
  const opened = openDb(paths.dbFile, options.migrations ?? MIGRATIONS, options.recoverCorrupt !== false, now, options.backupBeforeMigration !== false, options.fallbackToBackup !== false)
  const db = opened.db
  let closed = false

  // SEC-REAL-2: deleted content must not stay readable in agent.sqlite-wal. secure_delete zeroes the pages; the WAL still holds the earlier page images until a checkpoint truncates it, so any
  // delete (a chat, a memory, a recording row, a run) schedules one a moment later (debounced: "Delete all history" is one checkpoint, not one per row).
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  const flushDeletedSoon = (): void => {
    if (flushTimer || closed) return
    flushTimer = setTimeout(() => {
      flushTimer = undefined
      if (closed) return
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* busy: the next delete or the quit checkpoint does it */ }
    }, 1500)
    flushTimer.unref?.()
  }

  const cache = new Map<string, StatementSync>()
  const stmt = (sql: string): StatementSync => {
    let s = cache.get(sql)
    if (!s) { s = db.prepare(sql); cache.set(sql, s) }
    return s
  }
  // FIX2 (L1): `guard.*` is not a setting (store/reserved-settings.ts); a value an older build or a restored database holds is deleted now, before anything can read it
  try { stmt(PURGE_RESERVED_SETTINGS_SQL).run() } catch { /* no settings table yet: nothing stored */ }

  let depth = 0
  function transaction<T>(fn: () => T): T {
    const nested = depth > 0
    const savepoint = `sp_${depth}`
    db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE')
    depth++
    try {
      const out = fn()
      depth--
      db.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT')
      return out
    } catch (error) {
      depth--
      try { db.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK') } catch { /* already rolled back */ }
      // what the writes of this transaction announced did not happen: a reader that kept something read in between reads it again (no id: any row)
      try { changed('chats', ''); changed('runs', '') } catch { /* the feed does not exist yet (a transaction of the start-up) */ }
      throw error
    }
  }

  function parse(raw: Raw | undefined): Row | undefined {
    if (!raw) return undefined
    try {
      const row = JSON.parse(raw.data) as Row
      if (row && typeof row === 'object' && row.id === undefined) row.id = raw.id
      return row
    } catch { return undefined }
  }

  function where(filter: Record<string, unknown> | undefined): { sql: string; params: SQLInputValue[]; tail: string } {
    const clauses: string[] = []
    const params: SQLInputValue[] = []
    let order = 'rowid ASC', limit = '', offset = ''
    let orderBy: string | undefined, desc = false
    for (const [key, value] of Object.entries(filter ?? {})) {
      if (value === undefined) continue
      if (key === '$orderBy') { orderBy = ORDER_KEYS[String(value)]; if (!orderBy) throw new Error(`Unknown order column: ${String(value)}`); continue }
      if (key === '$desc') { desc = value === true; continue }
      if (key === '$limit') { limit = ` LIMIT ${Math.max(0, Math.min(100000, Math.trunc(Number(value)) || 0))}`; continue }
      if (key === '$offset') { offset = ` OFFSET ${Math.max(0, Math.trunc(Number(value)) || 0)}`; continue }
      if (!KEY.test(key)) throw new Error(`Invalid filter key: ${key}`)
      const column = COLUMN_KEYS[key]
      const left = column ?? `json_extract(data, '$.${key}')`
      if (value === null) { clauses.push(`${left} IS NULL`); continue }
      if (Array.isArray(value)) {
        if (!value.length) { clauses.push('0'); continue }
        clauses.push(`${left} IN (${value.map(() => '?').join(', ')})`)
        for (const item of value) params.push(scalar(item))
        continue
      }
      clauses.push(`${left} = ?`)
      params.push(scalar(value))
    }
    if (orderBy) order = `${orderBy} ${desc ? 'DESC' : 'ASC'}, rowid ${desc ? 'DESC' : 'ASC'}`
    else if (desc) order = 'rowid DESC'
    if (offset && !limit) limit = ' LIMIT -1'
    return { sql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params, tail: ` ORDER BY ${order}${limit}${offset}` }
  }

  function scalar(value: unknown): SQLInputValue {
    if (typeof value === 'boolean') return value ? 1 : 0
    if (typeof value === 'string' || typeof value === 'number') return value
    throw new Error('Filter values must be string, number, boolean, null or an array of those')
  }

  function repoFor<T extends { id: string }>(table: string): Repo<T> {
    if (!(REPO_TABLES as readonly string[]).includes(table)) throw new Error(`Unknown store table: ${table}`)
    const reserved = table === 'settings' // FIX2 (L1): the settings table never holds, returns or lists a `guard.*` name
    return {
      get: (id) => (reserved && isReservedSetting(id) ? undefined : parse(stmt(`SELECT id, data FROM ${table} WHERE id = ?`).get(id) as Raw | undefined) as T | undefined),
      list: (filter) => {
        const w = where(filter)
        const rows = stmt(`SELECT id, data FROM ${table}${w.sql}${w.tail}`).all(...w.params) as unknown as Raw[]
        const out: T[] = []
        for (const raw of rows) { const row = parse(raw); if (row && !(reserved && isReservedSetting(row.id))) out.push(row as T) }
        return out
      },
      put: (row) => {
        if (!row || typeof row.id !== 'string' || !row.id) throw new Error(`${table}: a row needs a string id`)
        if (reserved && isReservedSetting(row.id)) throw reservedSettingError(row.id)
        putRow(table, row.id, row as unknown as Record<string, unknown>)
        changed(table, row.id, table === 'chats' ? row.id : str((row as unknown as Record<string, unknown>).chatId) ?? undefined)
      },
      delete: (id) => {
        const chatId = table === 'chats' ? id : table === 'runs' ? chatOfRun(id) : undefined // the chat a deleted run belonged to is looked up first: the chat list reads that one chat again, not all of them
        stmt(`DELETE FROM ${table} WHERE id = ?`).run(id); flushDeletedSoon(); changed(table, id, chatId)
      },
    }
  }

  function putRow(table: string, id: string, row: Record<string, unknown>, data?: string): void {
    const t = now()
    stmt(
      `INSERT INTO ${table} (id, data, run_id, chat_id, profile_id, seq, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET data = excluded.data, run_id = excluded.run_id, chat_id = excluded.chat_id,
         profile_id = excluded.profile_id, seq = excluded.seq, updated_at = excluded.updated_at`,
    ).run(id, data ?? JSON.stringify(row), str(row.runId), str(row.chatId), str(row.profileId), int(row.seq), int(row.createdAt) ?? int(row.at) ?? t, t)
  }

  // the change feed of the chat and run rows (Store.onChange): the chat list keeps what it read about a chat and reads it again only when one of its rows was written
  const watchers: Record<'chats' | 'runs', Set<(change: { id: string; chatId?: string }) => void>> = { chats: new Set(), runs: new Set() }
  const chatOfRun = (runId: string): string | undefined => str((stmt('SELECT chat_id AS chatId FROM runs WHERE id = ?').get(runId) as { chatId?: unknown } | undefined)?.chatId) ?? undefined
  const changed = (table: string, id: string, chatId?: string): void => {
    if (table !== 'chats' && table !== 'runs') return
    for (const fn of [...watchers[table]]) { try { fn({ id, ...(chatId ? { chatId } : {}) }) } catch { /* a listener never stops a write */ } }
  }
  const repos = new Map<string, Repo<any>>()
  // settings rows for settings-keys.ts (dotted modelChain.* keys live inside the modelChain row; caps and chains are validated there)
  const settingRows = (): SettingRows => ({
    read: (key) => {
      const row = store.repo<{ id: string; value: unknown }>('settings').get(key)
      return row && 'value' in row ? row.value : undefined
    },
    write: (key, value) => { store.repo<{ id: string; value: unknown }>('settings').put({ id: key, value }) },
  })
  const frameFile = (runId: string, seq: number): string => {
    if (!RUN_ID.test(runId) || !Number.isInteger(seq) || seq < 0 || seq > 999999999) throw new Error('Invalid frame address')
    return path.join(paths.framesDir, runId, `${seq}.jpg`)
  }

  function rmDir(target: string, wipe = false): void {
    if (wipe) wipeTree(target)
    try { fs.rmSync(target, { recursive: true, force: true }) } catch { /* in use or gone */ }
  }

  function deleteFrames(filter: FrameDeleteFilter = {}): number {
    const clauses: string[] = []
    const params: SQLInputValue[] = []
    const wipe = filter.wipe === true
    if (filter.runId !== undefined) { clauses.push('run_id = ?'); params.push(filter.runId) }
    if (filter.before !== undefined) { clauses.push('created_at < ?'); params.push(filter.before) }
    const sql = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
    const rows = stmt(`SELECT id, run_id, seq FROM frames${sql}`).all(...params) as unknown as Array<{ id: string; run_id: string | null; seq: number | null }>
    for (const r of rows) {
      if (r.run_id && r.seq !== null) {
        try {
          const file = frameFile(r.run_id, r.seq)
          if (wipe) wipeFile(file)
          fs.rmSync(file, { force: true })
        } catch { /* missing */ }
      }
    }
    stmt(`DELETE FROM frames${sql}`).run(...params)
    flushDeletedSoon()
    if (!clauses.length) {
      // "Delete recordings": also sweep files that have no index row.
      for (const name of safeReaddir(paths.framesDir)) rmDir(path.join(paths.framesDir, name), wipe)
    } else if (filter.runId !== undefined && RUN_ID.test(filter.runId) && filter.before === undefined) {
      rmDir(path.join(paths.framesDir, filter.runId), wipe)
    } else {
      for (const name of safeReaddir(paths.framesDir)) {
        const folder = path.join(paths.framesDir, name)
        if (!safeReaddir(folder).length) rmDir(folder)
      }
    }
    return rows.length
  }

  /** Removes a folder of the agent; false: something in it is in use and it is still there. */
  function dropDir(target: string, wipe = false): boolean {
    rmDir(target, wipe)
    return !fs.existsSync(target)
  }

  function erase(what: EraseRequest): ErasedFromStore {
    const gone = markGone(db, what)
    let left = 0
    const drop = (target: string, wipe = false): void => { if (!dropDir(target, wipe)) left++ }
    // the files first: if Acira closes here, the rows still name what is left. An attached file lies there as the person gave it (the pictures are encrypted), so its bytes are overwritten
    for (const runId of gone.runs) {
      if (RUN_ID.test(runId)) drop(path.join(paths.framesDir, runId))
      drop(path.join(dir, RUN_OUTPUTS, outputsSegment(runId)), true)
    }
    for (const chatId of gone.chats) drop(path.join(dir, UPLOADS, safeSegment(chatId)), true)
    for (const f of gone.frames) { try { fs.rmSync(frameFile(f.runId, f.seq), { force: true }) } catch { left++ } }
    const undoSeal = seal?.removeAll(gone.runs.map((runId) => { const tail = chainTail(runId); return { runId, tail: tail ? { n: tail.seq, hash: tail.hash } : undefined } }))
    try {
      transaction(() => { eraseGone(db, what, gone) })
    } catch (err) {
      undoSeal?.()
      throw err
    }
    for (const runId of gone.runs) chainTails.delete(runId)
    chainVerified = undefined
    // the chat list reads again what it kept: about these chats after a deleted chat, about every chat after a removed profile
    if (what.profileId) { changed('chats', ''); changed('runs', '') } else for (const id of gone.chats) { changed('chats', id, id); changed('runs', '', id) }
    if (what.profileId) {
      // a folder that an earlier try could not remove has no row any more that names it (a run's row is written before its first picture and before its files)
      const has = (sql: string): Set<string> => new Set((stmt(sql).all() as unknown as Array<{ id: string }>).map((r) => r.id))
      const runs = has('SELECT id FROM runs UNION SELECT DISTINCT run_id AS id FROM frames WHERE run_id IS NOT NULL')
      for (const name of safeReaddir(paths.framesDir)) if (!runs.has(name)) drop(path.join(paths.framesDir, name))
      const chats = new Set([...has('SELECT id FROM chats UNION SELECT DISTINCT chat_id AS id FROM runs WHERE chat_id IS NOT NULL')].map(safeSegment))
      for (const name of safeReaddir(path.join(dir, UPLOADS))) if (!chats.has(name)) drop(path.join(dir, UPLOADS, name), true)
    }
    left += eraseFromCopies(paths.dbFile, { ...what, chatIds: gone.chats }).left
    store.checkpoint()
    return { chats: gone.chats, left }
  }

  // R101 S2 (R2): the last link of each run being written (so a write needs no read), and the last check
  const chainTails = new Map<string, { seq: number; hash: string }>()
  let chainVerified: { at: number; status: AuditChainStatus } | undefined
  const chainTail = (runId: string): { seq: number; hash: string } | undefined => {
    const known = chainTails.get(runId)
    if (known) return known
    const row = stmt('SELECT data FROM audit_chain WHERE run_id = ? ORDER BY seq DESC LIMIT 1').get(runId) as { data: string } | undefined
    if (!row) return undefined
    try { const r = JSON.parse(row.data) as ChainRow; return { seq: r.seq, hash: r.hash } } catch { return undefined }
  }

  // R101 SEC-L2b (S2): the seal of the chain's latest state, outside the database (audit/seal.ts). Opened here, before anything is written, so the comparison is with what the last run left.
  let seal: SealKeeper | undefined
  if (options.auditSeal) {
    try {
      if (options.auditSeal.available()) {
        seal = createSealKeeper({
          file: path.join(paths.dir, 'audit-seal.bin'),
          box: options.auditSeal,
          now,
          fresh: !!opened.recoveredFrom || !!opened.downgraded,
          ...(options.log ? { log: options.log } : {}),
          tails: () => {
            const out: Array<{ runId: string; n: number; hash: string }> = []
            for (const r of stmt('SELECT run_id, seq, data FROM audit_chain a WHERE run_id IS NOT NULL AND seq = (SELECT MAX(seq) FROM audit_chain b WHERE b.run_id = a.run_id)').all() as unknown as Array<{ run_id: string; seq: number; data: string }>) {
              let hash = ''
              try { hash = String((JSON.parse(r.data) as ChainRow).hash) } catch { /* a damaged link: the state then differs from the seal, which is what it should do */ }
              out.push({ runId: r.run_id, n: r.seq, hash })
            }
            return out
          },
        })
      }
    } catch { /* the seal is never allowed to stop the store */ }
  }

  const store: AgentStore = {
    paths,
    version: opened.version,
    recoveredFrom: opened.recoveredFrom,
    migrated: opened.migrated,
    downgraded: opened.downgraded,
    repo<T extends { id: string }>(table: string): Repo<T> {
      let repo = repos.get(table)
      if (!repo) { repo = repoFor<T>(table); repos.set(table, repo) }
      return repo as Repo<T>
    },
    runBriefs(chatId: string) {
      try {
        const rows = stmt("SELECT id, json_extract(data, '$.state', '$.startedAt', '$.endedAt', '$.homeProfileId', '$.ended') AS f FROM runs WHERE chat_id = ? ORDER BY rowid ASC").all(chatId) as unknown as Array<{ id: string; f: string }>
        return rows.map((r) => {
          const [state, startedAt, endedAt, homeProfileId, ended] = JSON.parse(r.f) as [unknown, unknown, unknown, unknown, unknown]
          return { id: r.id, state: state as RunState, startedAt: startedAt as number, ...(typeof endedAt === 'number' ? { endedAt } : {}), ...(typeof homeProfileId === 'string' && homeProfileId ? { homeProfileId } : {}), ...(ended === 'needs_you' || ended === 'limit' || ended === 'away' ? { ended } : {}) }
        })
      } catch { return undefined } // a row that is not valid JSON: the rows are read one by one, each on its own
    },
    onChange(table, listener) {
      watchers[table].add(listener)
      return () => { watchers[table].delete(listener) }
    },
    appendEvent(e: RunEvent): void {
      if (!e || typeof e.runId !== 'string' || !Number.isInteger(e.seq)) throw new Error('An event needs runId and seq')
      const data = JSON.stringify(e)
      // R101 S2 (R2): the event and its link of the hash chain are one write (a crash between them would look like a change)
      let undoSeal: (() => void) | undefined
      try {
        transaction(() => {
          putRow('events', `${e.runId}:${e.seq}`, e as unknown as Record<string, unknown>, data)
          const last = chainTail(e.runId)
          const link = nextLink(last, e.runId, `${e.runId}:${e.seq}`, e.seq, data, now())
          putRow('audit_chain', link.id, link as unknown as Record<string, unknown>)
          // SEC-L2b: the seal is written BEFORE the commit (and holds the state before it too), so a crash between the two is not read as a deletion
          undoSeal = seal?.append(e.runId, last ? { n: last.seq, hash: last.hash } : undefined, { n: link.seq, hash: link.hash })
          chainTails.set(e.runId, { seq: link.seq, hash: link.hash })
          if (chainTails.size > 64) chainTails.delete(chainTails.keys().next().value as string)
        })
      } catch (err) {
        undoSeal?.()
        chainTails.delete(e.runId)
        throw err
      }
    },
    verifyAuditChain(): AuditChainStatus {
      // a few seconds of memory: the page asks every time it opens, a run keeps appending
      if (chainVerified && now() - chainVerified.at < 15_000) return chainVerified.status
      const runs = (stmt('SELECT DISTINCT run_id AS run_id FROM audit_chain WHERE run_id IS NOT NULL').all() as unknown as Array<{ run_id: string }>).map((r) => r.run_id)
      const verdicts: Array<{ runId: string; verdict: RunVerdict }> = []
      for (const runId of runs) {
        const links: ChainRow[] = []
        for (const raw of stmt('SELECT data FROM audit_chain WHERE run_id = ? ORDER BY seq ASC').all(runId) as unknown as Array<{ data: string }>) {
          try { links.push(JSON.parse(raw.data) as ChainRow) } catch { links.push({ id: '', runId, seq: -1, eventId: '', eventSeq: 0, digest: '', prev: '', hash: '', at: 0 }) }
        }
        const events = stmt('SELECT id, seq, data FROM events WHERE run_id = ?').all(runId) as unknown as Array<{ id: string; seq: number | null; data: string }>
        verdicts.push({ runId, verdict: verifyRun(links, events.map((r) => ({ id: r.id, seq: r.seq ?? 0, data: r.data }))) })
      }
      const first = stmt('SELECT MIN(created_at) AS t FROM audit_chain').get() as { t: number | null } | undefined
      let status = statusOf(verdicts, first?.t ?? undefined)
      // SEC-L2b: the seal outside the database found a shorter or different chain than the one last written (a tail removed, a run removed, everything rewritten): the same plain warning
      if (seal?.alarm()) status = { ...status, state: 'broken', tail: true }
      chainVerified = { at: now(), status }
      return status
    },
    events(runId: string): RunEvent[] {
      const rows = stmt('SELECT id, data FROM events WHERE run_id = ? ORDER BY seq ASC, rowid ASC').all(runId) as unknown as Raw[]
      const out: RunEvent[] = []
      for (const raw of rows) {
        try { out.push(JSON.parse(raw.data) as RunEvent) } catch { /* skip a damaged line, keep the ledger readable */ }
      }
      return out
    },
    saveFrame(runId: string, seq: number, jpeg: Uint8Array): string {
      const file = frameFile(runId, seq)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, jpeg)
      fs.renameSync(tmp, file)
      putRow('frames', `${runId}:${seq}`, { id: `${runId}:${seq}`, runId, seq, bytes: jpeg.byteLength, at: now() })
      return store.frameUrl(runId, seq)
    },
    transaction,
    settings: {
      get<T>(key: string, fallback?: T): T { return getSetting<T>(settingRows(), key, fallback) },
      set(key: string, value: unknown): void { putSetting(settingRows(), key, value) },
    },
    framePath: frameFile,
    frameUrl: (runId, seq) => { frameFile(runId, seq); return `acira-agent://frames/${runId}/${seq}.jpg` },
    frameCount(runId) {
      const row = (runId === undefined ? stmt('SELECT COUNT(*) AS n FROM frames').get() : stmt('SELECT COUNT(*) AS n FROM frames WHERE run_id = ?').get(runId)) as { n: number }
      return row.n
    },
    frameStats() {
      const row = stmt("SELECT COUNT(*) AS frames, COALESCE(SUM(json_extract(data, '$.bytes')), 0) AS bytes, COUNT(DISTINCT run_id) AS runs FROM frames").get() as { frames: number; bytes: number; runs: number }
      return { frames: row.frames, bytes: Number(row.bytes), runs: row.runs }
    },
    deleteFrames,
    deleteEvents(runId: string): number {
      const tail = chainTail(runId)
      const undoSeal = seal?.remove(runId, tail ? { n: tail.seq, hash: tail.hash } : undefined)
      let result: { changes: number | bigint }
      try {
        result = stmt('DELETE FROM events WHERE run_id = ?').run(runId)
        stmt('DELETE FROM audit_chain WHERE run_id = ?').run(runId)
      } catch (err) {
        undoSeal?.()
        throw err
      }
      chainTails.delete(runId)
      chainVerified = undefined
      flushDeletedSoon()
      return Number(result.changes) || 0
    },
    deleteRun(runId: string): void {
      const runChat = chatOfRun(runId)
      const tail = chainTail(runId)
      const undoSeal = seal?.remove(runId, tail ? { n: tail.seq, hash: tail.hash } : undefined)
      try {
        transaction(() => {
          for (const table of ['events', 'audit_chain', 'approvals', 'quarantine_cases', 'frames']) stmt(`DELETE FROM ${table} WHERE run_id = ?`).run(runId)
          stmt('DELETE FROM runs WHERE id = ?').run(runId)
        })
      } catch (err) {
        undoSeal?.()
        throw err
      }
      chainTails.delete(runId)
      chainVerified = undefined
      flushDeletedSoon()
      if (RUN_ID.test(runId)) rmDir(path.join(paths.framesDir, runId))
      changed('runs', runId, runChat)
    },
    scrubBackups(chatIds: readonly string[]): number { return scrubBackups(paths.dbFile, chatIds) },
    eraseChats(chatIds) { return chatIds.length ? erase({ chatIds }) : { chats: [], left: 0 } },
    eraseProfile(profileId) {
      if (typeof profileId !== 'string' || !profileId) throw new Error('A profile id is needed')
      return erase({ profileId })
    },
    chatsOfProfile(profileId) { return profileId ? markGone(db, { profileId }).chats : [] },
    markInterruptedRuns(): number {
      const marks = LIVE_RUN_STATES.map(() => '?').join(', ')
      const rows = stmt(`SELECT id, data FROM runs WHERE json_extract(data, '$.state') IN (${marks})`).all(...LIVE_RUN_STATES) as unknown as Raw[]
      let count = 0
      transaction(() => {
        for (const raw of rows) {
          const row = parse(raw)
          if (!row) continue
          row.state = 'interrupted'
          if (typeof row.endedAt !== 'number') row.endedAt = now()
          putRow('runs', raw.id, row)
          changed('runs', raw.id, str(row.chatId) ?? undefined)
          count++
        }
      })
      return count
    },
    checkpoint(): void { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* busy */ } },
    close(): void {
      if (closed) return
      closed = true
      try { seal?.settle() } catch { /* the seal never stops a close */ }
      cache.clear()
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* busy */ }
      try { db.close() } catch { /* closed */ }
    },
  }
  return store
}

function safeReaddir(dir: string): string[] {
  try { return fs.readdirSync(dir) } catch { return [] }
}

/** Overwrites a file's bytes with zeros and flushes them (best effort: a file that is gone or locked is simply left to the unlink that follows). */
function wipeFile(file: string): void {
  try {
    const size = fs.statSync(file).size
    if (size <= 0) return
    const fd = fs.openSync(file, 'r+')
    try {
      const zeros = Buffer.alloc(Math.min(size, 1 << 20))
      for (let at = 0; at < size; at += zeros.length) fs.writeSync(fd, zeros, 0, Math.min(zeros.length, size - at), at)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    /* in use or gone */
  }
}

function wipeTree(dir: string): void {
  for (const name of safeReaddir(dir)) {
    const target = path.join(dir, name)
    try {
      if (fs.statSync(target).isDirectory()) wipeTree(target)
      else wipeFile(target)
    } catch {
      /* gone */
    }
  }
}
