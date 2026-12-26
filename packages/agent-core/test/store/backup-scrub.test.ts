// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-2 round 2: the copies of agent.sqlite made before a schema migration (acira-agent/backups, the last 3, and the file kept aside by a downgrade) held every chat that existed
// at the time. Deleting a chat left it readable there until it rotated out. Deleting a chat (or everything) now scrubs it from every copy; other chats stay.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { backupBeforeMigration, createStore, listBackups } from '../../src/store'
import type { AgentStore } from '../../src/store'

let dir: string
let store: AgentStore | undefined
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-bscrub-')) })
afterEach(() => { try { store?.close() } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }) })

const holding = (text: string): string[] => {
  const out: string[] = []
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (fs.readFileSync(p).includes(Buffer.from(text))) out.push(path.relative(dir, p)) } }
  walk(dir)
  return out
}

describe('deleting a chat scrubs the pre-migration backups', () => {
  it('the chat is gone from every backup copy, the other chat is still there, the copies still open', () => {
    store = createStore({ dir })
    const SECRET = 'PANGOLIN-TIRAMISU-6027-private-chat-line', KEEP = 'MARMOT-NOUGAT-1184-other-chat-line'
    store.repo('chats').put({ id: 'c1', title: 'one' } as never)
    store.repo('chats').put({ id: 'c2', title: 'two' } as never)
    store.repo('messages').put({ id: 'm1', chatId: 'c1', text: `${SECRET} ${'x'.repeat(300)}` } as never)
    store.repo('messages').put({ id: 'm2', chatId: 'c2', text: `${KEEP} ${'y'.repeat(300)}` } as never)
    store.repo('runs').put({ id: 'run_1', chatId: 'c1', state: 'done', startedAt: 1 } as never)
    store.appendEvent({ runId: 'run_1', chatId: 'c1', seq: 1, at: 1, type: 'notice', level: 'info', tpl: 't', values: { text: SECRET } } as never)
    store.checkpoint()
    const db = new DatabaseSync(store.paths.dbFile)
    backupBeforeMigration(db, store.paths.dbFile, 1, () => Date.now())
    backupBeforeMigration(db, store.paths.dbFile, 1, () => Date.now() + 5)
    db.close()
    expect(listBackups(store.paths.dbFile).length).toBeGreaterThanOrEqual(1)
    expect(holding(SECRET).some((f) => f.startsWith('backups'))).toBe(true) // control: the backup holds it
    for (const t of ['messages', 'runs']) for (const r of store.repo<{ id: string; chatId?: string }>(t).list()) if (r.chatId === 'c1') store.repo(t).delete(r.id)
    store.repo('chats').delete('c1')
    ;(store as unknown as { deleteRun(id: string): void }).deleteRun('run_1')
    ;(store as unknown as { scrubBackups(ids: string[]): number }).scrubBackups(['c1'])
    store.checkpoint()
    expect(holding(SECRET)).toEqual([])
    expect(holding(KEEP).some((f) => f.startsWith('backups'))).toBe(true)
    const b = listBackups(store.paths.dbFile)[0]!
    const copy = new DatabaseSync(b.file, { readOnly: true })
    expect((copy.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n).toBe(1)
    copy.close()
  })
})
