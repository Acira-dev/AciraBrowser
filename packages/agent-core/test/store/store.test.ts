// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS, REPO_TABLES, StoreTooNewError, createStore, migrate } from '../../src/store'
import type { AgentStore } from '../../src/store'
import type { RunEvent } from '../../src/contracts'

let dir: string
let open: AgentStore[] = []

function make(options: Partial<Parameters<typeof createStore>[0]> = {}): AgentStore {
  const store = createStore({ dir, ...options })
  open.push(store)
  return store
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-store-'))
  open = []
})

afterEach(() => {
  for (const store of open) store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const event = (runId: string, seq: number, extra: Partial<RunEvent> = {}): RunEvent =>
  ({ runId, chatId: 'c1', seq, at: 1000 + seq, type: 'run.state', state: 'running', ...extra }) as RunEvent

describe('schema and migrations', () => {
  it('creates schema v1 with every table of the plan', () => {
    const store = make()
    expect(store.version).toBe(1)
    const db = new DatabaseSync(store.paths.dbFile)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((r) => r.name)
    db.close()
    for (const table of REPO_TABLES) expect(tables).toContain(table)
    expect(tables).toContain('schema_migrations')
    for (const wanted of ['providers', 'settings', 'chats', 'messages', 'runs', 'events', 'approvals', 'rules', 'rule_revisions', 'quarantine_cases', 'fact_rules', 'grants', 'paired_devices', 'mcp_pairings', 'mcp_leases', 'connectors', 'schedules', 'schedule_runs', 'memories', 'skills', 'frames']) {
      expect(REPO_TABLES).toContain(wanted)
    }
  })

  it('uses WAL and survives a reopen without re-running migrations', () => {
    const first = make()
    const probe = new DatabaseSync(first.paths.dbFile)
    const mode = (probe.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode
    probe.close()
    expect(mode).toBe('wal')
    first.close()
    const again = make()
    expect(again.version).toBe(1)
    const db = new DatabaseSync(again.paths.dbFile)
    expect((db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }).n).toBe(1)
    db.close()
  })

  it('applies a later migration once and refuses a database from a newer build', () => {
    const first = make()
    first.close()
    const v2 = { version: 2, name: 'add-note', up: (db: DatabaseSync) => db.exec('CREATE TABLE note (id TEXT)') }
    const second = make({ migrations: [...MIGRATIONS, v2] })
    expect(second.version).toBe(2)
    second.close()
    // with the fallback off an older build still refuses; by default it now opens the backup written before that migration (test/store/backup.test.ts, PL-15)
    expect(() => createStore({ dir, fallbackToBackup: false })).toThrow(StoreTooNewError)
  })

  it('rolls a failed migration back', () => {
    const db = new DatabaseSync(':memory:')
    const bad = { version: 1, name: 'bad', up: (d: DatabaseSync) => { d.exec('CREATE TABLE half (id TEXT)'); throw new Error('boom') } }
    expect(() => migrate(db, [bad])).toThrow('boom')
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").get()).toBeUndefined()
    db.close()
  })

  it('replaces an unreadable database and keeps the old file', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'agent.sqlite'), Buffer.from('this is not a sqlite database at all, just text'.repeat(40)))
    const store = make({ now: () => 4242 })
    expect(store.recoveredFrom).toContain('agent.sqlite.corrupt-4242')
    expect(fs.existsSync(store.recoveredFrom as string)).toBe(true)
    store.repo<{ id: string }>('chats').put({ id: 'ok' })
    expect(store.repo('chats').get('ok')).toBeTruthy()
  })
})

describe('repos', () => {
  it('put, get, list, delete round-trip JSON rows', () => {
    const store = make()
    const chats = store.repo<{ id: string; title: string; chatId?: string }>('chats')
    chats.put({ id: 'a', title: 'First' })
    chats.put({ id: 'b', title: 'Second' })
    expect(chats.get('a')).toEqual({ id: 'a', title: 'First' })
    expect(chats.list().map((c) => c.id)).toEqual(['a', 'b'])
    chats.put({ id: 'a', title: 'First, renamed' })
    expect(chats.list().map((c) => c.id)).toEqual(['a', 'b'])
    expect(chats.get('a')?.title).toBe('First, renamed')
    chats.delete('a')
    expect(chats.get('a')).toBeUndefined()
    expect(chats.list()).toHaveLength(1)
  })

  it('filters by helper columns, nested JSON keys, booleans and arrays, with order and limit', () => {
    const store = make()
    const messages = store.repo<{ id: string; chatId: string; createdAt: number; role: string; meta?: { tainted: boolean } }>('messages')
    messages.put({ id: 'm1', chatId: 'c1', createdAt: 30, role: 'user', meta: { tainted: false } })
    messages.put({ id: 'm2', chatId: 'c1', createdAt: 10, role: 'assistant', meta: { tainted: true } })
    messages.put({ id: 'm3', chatId: 'c2', createdAt: 20, role: 'user' })
    expect(messages.list({ chatId: 'c1' }).map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(messages.list({ chatId: 'c1', $orderBy: 'createdAt' }).map((m) => m.id)).toEqual(['m2', 'm1'])
    expect(messages.list({ $orderBy: 'createdAt', $desc: true, $limit: 2 }).map((m) => m.id)).toEqual(['m1', 'm3'])
    expect(messages.list({ 'meta.tainted': true }).map((m) => m.id)).toEqual(['m2'])
    expect(messages.list({ role: ['assistant', 'user'], chatId: 'c2' }).map((m) => m.id)).toEqual(['m3'])
    expect(messages.list({ role: [] })).toEqual([])
    expect(messages.list({ meta: null }).map((m) => m.id)).toEqual(['m3'])
  })

  it('rejects unknown tables, unsafe filter keys and rows without an id', () => {
    const store = make()
    expect(() => store.repo('users; DROP TABLE chats')).toThrow(/Unknown store table/)
    expect(() => store.repo('chats').list({ "a') OR 1=1 --": 1 })).toThrow(/Invalid filter key/)
    expect(() => store.repo('chats').list({ x: { y: 1 } })).toThrow()
    expect(() => store.repo('chats').put({} as { id: string })).toThrow(/id/)
  })

  it('keeps created_at on update', () => {
    let t = 100
    const store = make({ now: () => t })
    const rules = store.repo<{ id: string; n: number }>('rules')
    rules.put({ id: 'r', n: 1 })
    t = 900
    rules.put({ id: 'r', n: 2 })
    const db = new DatabaseSync(store.paths.dbFile)
    const row = db.prepare('SELECT created_at, updated_at FROM rules WHERE id = ?').get('r') as { created_at: number; updated_at: number }
    db.close()
    expect(row).toEqual({ created_at: 100, updated_at: 900 })
  })

  it('settings helper returns the fallback until a value is set', () => {
    const store = make()
    expect(store.settings.get('recording', true)).toBe(true)
    store.settings.set('recording', false)
    expect(store.settings.get('recording', true)).toBe(false)
  })

  it('persists across a close and reopen', () => {
    const first = make()
    first.repo<{ id: string; model: string }>('providers').put({ id: 'p1', model: 'x' })
    first.appendEvent(event('run1', 1))
    first.close()
    const second = make()
    expect(second.repo<{ id: string; model: string }>('providers').get('p1')?.model).toBe('x')
    expect(second.events('run1')).toHaveLength(1)
  })
})

describe('transactions', () => {
  it('commits together, rolls back together, and nests with savepoints', () => {
    const store = make()
    const chats = store.repo<{ id: string }>('chats')
    expect(() => store.transaction(() => { chats.put({ id: 'x' }); throw new Error('no') })).toThrow('no')
    expect(chats.get('x')).toBeUndefined()
    store.transaction(() => {
      chats.put({ id: 'outer' })
      expect(() => store.transaction(() => { chats.put({ id: 'inner' }); throw new Error('inner fails') })).toThrow('inner fails')
      chats.put({ id: 'after' })
    })
    expect(chats.list().map((c) => c.id)).toEqual(['outer', 'after'])
  })
})

describe('events ledger', () => {
  it('appends and returns a run in seq order, byte for byte', () => {
    const store = make()
    store.appendEvent(event('run1', 2))
    store.appendEvent(event('run1', 1))
    store.appendEvent(event('run2', 1))
    const events = store.events('run1')
    expect(events.map((e) => e.seq)).toEqual([1, 2])
    expect(events[0]).toEqual(event('run1', 1))
    expect(store.events('nope')).toEqual([])
    expect(store.repo('events').list({ runId: 'run2' })).toHaveLength(1)
  })

  it('is idempotent for the same run and seq', () => {
    const store = make()
    store.appendEvent(event('run1', 1))
    store.appendEvent(event('run1', 1))
    expect(store.events('run1')).toHaveLength(1)
  })

  it('refuses an event without a run or seq', () => {
    const store = make()
    expect(() => store.appendEvent({ type: 'run.state' } as unknown as RunEvent)).toThrow()
  })
})

describe('frames', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])

  it('writes the file, indexes it and returns the acira-agent URL', () => {
    const store = make()
    const url = store.saveFrame('run1', 3, jpeg)
    expect(url).toBe('acira-agent://frames/run1/3.jpg')
    expect(fs.readFileSync(path.join(dir, 'frames', 'run1', '3.jpg'))).toEqual(Buffer.from(jpeg))
    expect(store.frameCount('run1')).toBe(1)
    expect(store.repo<{ id: string; bytes: number }>('frames').get('run1:3')?.bytes).toBe(4)
    expect(fs.readdirSync(path.join(dir, 'frames', 'run1')).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('refuses addresses that could leave the frames folder', () => {
    const store = make()
    for (const bad of ['..', '../x', 'a/b', 'a\\b', '', 'x'.repeat(81)]) expect(() => store.saveFrame(bad, 1, jpeg)).toThrow(/Invalid frame address/)
    expect(() => store.saveFrame('ok', -1, jpeg)).toThrow()
    expect(() => store.saveFrame('ok', 1.5, jpeg)).toThrow()
  })

  it('deletes by run, by age and everything ("Delete recordings")', () => {
    let t = 1000
    const store = make({ now: () => t })
    store.saveFrame('r1', 1, jpeg)
    t = 2000
    store.saveFrame('r1', 2, jpeg)
    store.saveFrame('r2', 1, jpeg)
    expect(store.deleteFrames({ before: 1500 })).toBe(1)
    expect(fs.existsSync(path.join(dir, 'frames', 'r1', '1.jpg'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'frames', 'r1', '2.jpg'))).toBe(true)
    expect(store.deleteFrames({ runId: 'r2' })).toBe(1)
    expect(fs.existsSync(path.join(dir, 'frames', 'r2'))).toBe(false)
    fs.writeFileSync(path.join(dir, 'frames', 'r1', 'stray.jpg'), 'x')
    expect(store.deleteFrames()).toBe(1)
    expect(fs.readdirSync(path.join(dir, 'frames'))).toEqual([])
    expect(store.frameCount()).toBe(0)
  })

  it('frameStats counts frames, bytes and runs', () => {
    const store = make()
    expect(store.frameStats()).toEqual({ frames: 0, bytes: 0, runs: 0 })
    store.saveFrame('r1', 1, new Uint8Array(100))
    store.saveFrame('r1', 2, new Uint8Array(50))
    store.saveFrame('r2', 1, new Uint8Array(10))
    expect(store.frameStats()).toEqual({ frames: 3, bytes: 160, runs: 2 })
  })

  it('deleteRun removes events, approvals, frames and the run row', () => {
    const store = make()
    store.repo<{ id: string; state: string }>('runs').put({ id: 'run1', state: 'done' })
    store.appendEvent(event('run1', 1))
    store.repo<{ id: string; runId: string }>('approvals').put({ id: 'a1', runId: 'run1' })
    store.saveFrame('run1', 1, jpeg)
    store.deleteRun('run1')
    expect(store.repo('runs').get('run1')).toBeUndefined()
    expect(store.events('run1')).toEqual([])
    expect(store.repo('approvals').list({ runId: 'run1' })).toEqual([])
    expect(store.frameCount('run1')).toBe(0)
    expect(fs.existsSync(path.join(dir, 'frames', 'run1'))).toBe(false)
  })
})

describe('interrupted runs', () => {
  it('marks runs that were live when the process ended', () => {
    const store = make({ now: () => 777 })
    const runs = store.repo<{ id: string; state: string; endedAt?: number }>('runs')
    runs.put({ id: 'a', state: 'running' })
    runs.put({ id: 'b', state: 'awaiting_approval' })
    runs.put({ id: 'c', state: 'done' })
    runs.put({ id: 'd', state: 'stopped' })
    expect(store.markInterruptedRuns()).toBe(2)
    expect(runs.list().map((r) => r.state)).toEqual(['interrupted', 'interrupted', 'done', 'stopped'])
    expect(runs.get('a')?.endedAt).toBe(777)
    expect(store.markInterruptedRuns()).toBe(0)
  })
})

describe('no secrets in plaintext', () => {
  it('stores only what the caller hands over (a cipher), never a key it was not given', () => {
    const store = make()
    store.repo<{ id: string; keyBlob: string }>('providers').put({ id: 'p', keyBlob: 'v1:AAAA' })
    store.close()
    const bytes = fs.readdirSync(dir).filter((f) => f.startsWith('agent.sqlite')).map((f) => fs.readFileSync(path.join(dir, f)).toString('latin1')).join('')
    expect(bytes).toContain('v1:AAAA')
    expect(bytes).not.toContain('sk-live')
  })
})

describe('settings: spend caps and the dotted modelChain keys', () => {
  it('stores maxRunCostUsd and dailyCostCapUsd as numbers (0 = none, null clears) and refuses anything else', () => {
    const store = make()
    store.settings.set('maxRunCostUsd', 1.5)
    store.settings.set('dailyCostCapUsd', 0)
    expect(store.settings.get('maxRunCostUsd', null)).toBe(1.5)
    expect(store.settings.get('dailyCostCapUsd', null)).toBe(0)
    store.settings.set('maxRunCostUsd', 0.123456)
    expect(store.settings.get('maxRunCostUsd', null)).toBe(0.1235)
    store.settings.set('maxRunCostUsd', null)
    expect(store.settings.get('maxRunCostUsd', 'unset')).toBeNull()
    for (const bad of ['5', -1, Number.NaN, Number.POSITIVE_INFINITY, 1e9, {}, [1]]) expect(() => store.settings.set('dailyCostCapUsd', bad)).toThrow(/invalid_value/)
    expect(store.settings.get('dailyCostCapUsd', null)).toBe(0)
  })

  it('modelChain.actor is read and written inside the modelChain object the provider service reads', () => {
    const store = make()
    expect(store.settings.get('modelChain.actor', undefined)).toBeUndefined()
    store.settings.set('modelChain.actor', ['p-one', 'p-two', 'p-one'])
    expect(store.settings.get('modelChain', null)).toEqual({ actor: ['p-one', 'p-two'] })
    expect(store.settings.get('modelChain.actor', [])).toEqual(['p-one', 'p-two'])
    store.settings.set('modelChain.investigator', ['p-three'])
    expect(store.settings.get('modelChain', null)).toEqual({ actor: ['p-one', 'p-two'], investigator: ['p-three'] })
    store.settings.set('modelChain.actor', null)
    expect(store.settings.get('modelChain', null)).toEqual({ investigator: ['p-three'] })
    expect(store.settings.get('modelChain.actor', 'none')).toBe('none')
    // the whole object can be written too, and is validated the same way
    store.settings.set('modelChain', { actor: ['a'] })
    expect(store.settings.get('modelChain.actor', [])).toEqual(['a'])
    expect(() => store.settings.set('modelChain', { planner: ['a'] })).toThrow(/invalid_value/)
    expect(() => store.settings.set('modelChain.actor', 'a')).toThrow(/invalid_value/)
    expect(() => store.settings.set('modelChain.actor', ['has space'])).toThrow(/invalid_value/)
    expect(() => store.settings.set('modelChain.actor', new Array(21).fill('x'))).toThrow(/invalid_value/)
    expect(store.settings.get('modelChain.actor', [])).toEqual(['a'])
  })

  it('other keys, dotted or not, are stored flat as before', () => {
    const store = make()
    store.settings.set('ui.theme', 'dark')
    store.settings.set('recording', false)
    expect(store.settings.get('ui.theme', null)).toBe('dark')
    expect(store.settings.get('recording', true)).toBe(false)
    expect(store.settings.get('modelChain.planner', 'x')).toBe('x')
  })
})
