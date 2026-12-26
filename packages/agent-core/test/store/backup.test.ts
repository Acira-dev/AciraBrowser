// SPDX-License-Identifier: AGPL-3.0-only
// PL-15: the store copies itself before a migration (last 3 kept) and an older build opens the newest copy instead of refusing a database a newer build wrote.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { KEEP_BACKUPS, MIGRATIONS, StoreTooNewError, createStore, downgradeMessage, listBackups } from '../../src/store'
import type { AgentStore, Migration } from '../../src/store'

let dir: string
let open: AgentStore[] = []
const make = (options: Partial<Parameters<typeof createStore>[0]> = {}): AgentStore => { const s = createStore({ dir, ...options }); open.push(s); return s }
const closeAll = () => { for (const s of open) { try { s.close() } catch { /* closed */ } } open = [] }
const v = (n: number): Migration => ({ version: n, name: `m${n}`, up: (db) => { db.exec(`CREATE TABLE IF NOT EXISTS extra_${n} (id TEXT PRIMARY KEY NOT NULL)`) } })
const upTo = (n: number): Migration[] => [...MIGRATIONS, ...Array.from({ length: Math.max(0, n - 1) }, (_, i) => v(i + 2))]
const tables = (file: string): string[] => { const db = new DatabaseSync(file); try { return (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((r) => r.name) } finally { db.close() } }
const version = (file: string): number => { const db = new DatabaseSync(file); try { return (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v } finally { db.close() } }
let clock = 1_800_000_000_000
const tick = () => (clock += 1000)

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-store-backup-')); open = []; clock = 1_800_000_000_000 })
afterEach(() => { closeAll(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('backup before a migration', () => {
  it('a fresh database is never copied, and a reopen with nothing pending writes no copy', () => {
    const first = make({ now: tick })
    expect(first.migrated).toBeUndefined()
    first.close()
    const again = make({ now: tick })
    expect(again.migrated).toBeUndefined()
    expect(listBackups(again.paths.dbFile)).toEqual([])
  })

  it('a database with data is copied, complete and readable, before the migration changes it', () => {
    const v1 = make({ now: tick })
    v1.repo<{ id: string; title: string }>('chats').put({ id: 'c1', title: 'My chat' })
    v1.close()
    const v2 = make({ now: tick, migrations: upTo(2) })
    expect(v2.version).toBe(2)
    expect(v2.migrated?.from).toBe(1)
    expect(v2.migrated?.to).toBe(2)
    const backup = v2.migrated?.backup
    expect(backup).toBeTruthy()
    expect(fs.existsSync(backup!.file)).toBe(true)
    expect(path.dirname(backup!.file)).toBe(path.join(dir, 'backups'))
    expect(version(backup!.file)).toBe(1)                                       // the copy is the data as it was BEFORE the migration
    expect(tables(backup!.file)).not.toContain('extra_2')
    expect(tables(v2.paths.dbFile)).toContain('extra_2')
    const db = new DatabaseSync(backup!.file)
    expect((db.prepare('SELECT COUNT(*) AS n FROM chats').get() as { n: number }).n).toBe(1)
    db.close()
  })

  it('keeps only the last three copies', () => {
    make({ now: tick }).close()                                                  // v1, no data copy needed for the first
    const stamps: string[] = []
    for (let n = 2; n <= 7; n++) {
      const s = make({ now: tick, migrations: upTo(n) })
      stamps.push(s.migrated!.backup!.file)
      s.close()
    }
    const kept = listBackups(path.join(dir, 'agent.sqlite'))
    expect(kept).toHaveLength(KEEP_BACKUPS)
    expect(kept.map((b) => b.file)).toEqual(stamps.slice(-KEEP_BACKUPS).reverse())  // the newest three, newest first
    expect(kept.map((b) => b.version)).toEqual([6, 5, 4])
  })

  it('backupBeforeMigration: false skips the copy; the migration still runs', () => {
    make({ now: tick }).close()
    const s = make({ now: tick, migrations: upTo(2), backupBeforeMigration: false })
    expect(s.version).toBe(2)
    expect(s.migrated?.backup).toBeNull()
    expect(listBackups(s.paths.dbFile)).toEqual([])
  })
})

describe('an older build meets a database a newer build wrote', () => {
  function newerThenRollback(): { newerFile: string } {
    const v1 = make({ now: tick })
    v1.repo<{ id: string; title: string }>('chats').put({ id: 'before', title: 'Written before the update' })
    v1.close()
    const v2 = make({ now: tick, migrations: upTo(2) })
    v2.repo<{ id: string; title: string }>('chats').put({ id: 'after', title: 'Written after the update' })
    const newerFile = v2.paths.dbFile
    v2.close()
    return { newerFile }
  }

  it('opens the newest backup it can read, keeps the newer file aside, and says what happened', () => {
    newerThenRollback()
    const old = make({ now: tick })                                              // the previous release: knows schema 1 only
    expect(old.version).toBe(1)
    expect(old.downgraded?.found).toBe(2)
    expect(old.downgraded?.known).toBe(1)
    const chats = old.repo<{ id: string; title: string }>('chats')
    expect(chats.get('before')?.title).toBe('Written before the update')        // the data as it was
    expect(chats.get('after')).toBeUndefined()                                   // not the newer one's
    const kept = old.downgraded!.keptNewer
    expect(fs.existsSync(kept)).toBe(true)
    expect(version(kept)).toBe(2)                                                // never deleted: updating again can use it
    const db = new DatabaseSync(kept)
    expect((db.prepare("SELECT id FROM chats WHERE id = 'after'").all() as unknown[]).length).toBe(1)
    db.close()
    const message = downgradeMessage(old.downgraded!)
    expect(message).toMatch(/older than the one that last used your data/)
    expect(message).toMatch(/Nothing was deleted/)
    expect(message).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/)
  })

  it('updating again works from the restored copy (a new backup, no error)', () => {
    newerThenRollback()
    make({ now: tick }).close()                                                  // rolled back once
    const again = make({ now: tick, migrations: upTo(2) })
    expect(again.version).toBe(2)
    expect(again.migrated?.from).toBe(1)
    expect(again.downgraded).toBeUndefined()
  })

  it('refuses as before when there is no copy to open', () => {
    make({ now: tick }).close()
    make({ now: tick, migrations: upTo(2), backupBeforeMigration: false }).close()
    expect(() => make({ now: tick })).toThrow(StoreTooNewError)
    expect(version(path.join(dir, 'agent.sqlite'))).toBe(2)                      // refusing leaves the database exactly where it was
  })

  it('refuses as before when the fallback is switched off, even with a copy', () => {
    newerThenRollback()
    expect(() => make({ now: tick, fallbackToBackup: false })).toThrow(StoreTooNewError)
    expect(version(path.join(dir, 'agent.sqlite'))).toBe(2)
    expect(listBackups(path.join(dir, 'agent.sqlite'))).toHaveLength(1)
  })

  it('a backup newer than this build can read is not used', () => {
    make({ now: tick }).close()
    make({ now: tick, migrations: upTo(3) }).close()                             // backup of v1 made when 1 -> 3
    make({ now: tick, migrations: upTo(4) }).close()                             // backup of v3 made when 3 -> 4
    const mid = make({ now: tick, migrations: upTo(2) })                         // a build that knows up to 2
    expect(mid.downgraded?.backup.version).toBe(1)                               // not the v3 copy it cannot read
    expect(mid.version).toBe(2)                                                  // (and it then migrates the v1 copy to the schema it knows)
  })
})
