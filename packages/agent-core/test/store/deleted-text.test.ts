// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-2: "Delete this chat" must really delete. SQLite keeps a deleted row's bytes in free pages and in the WAL until something overwrites them, so a chat the
// person deleted could still be read out of agent.sqlite / agent.sqlite-wal on disk. The store zeroes deleted content (secure_delete) and a checkpoint empties the WAL.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../../src/store'
import type { AgentStore } from '../../src/store'

let dir: string
let store: AgentStore | undefined

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-deleted-'))
})
afterEach(() => {
  try { store?.close() } catch { /* closed */ }
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Every file next to the database (db, wal, shm, journals) that still holds the text. */
const filesHolding = (text: string): string[] => {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (fs.readFileSync(p).includes(Buffer.from(text, 'utf8'))) out.push(path.relative(dir, p))
    }
  }
  walk(dir)
  return out
}

describe('a deleted chat leaves no readable text behind', () => {
  it('the message text is gone from the database file and the WAL after delete + checkpoint', () => {
    store = createStore({ dir })
    const marker = 'QUOKKA-PINEAPPLE-4471-secret-order-note'
    const messages = store.repo<{ id: string; chatId: string; text: string }>('messages')
    for (let i = 0; i < 20; i++) messages.put({ id: `m${i}`, chatId: 'c1', text: `${marker} ${i} ${'x'.repeat(400)}` })
    expect(filesHolding(marker).length).toBeGreaterThan(0) // the control: it was written
    for (let i = 0; i < 20; i++) messages.delete(`m${i}`)
    store.checkpoint()
    expect(filesHolding(marker)).toEqual([])
  })

  it('a plain delete (no explicit checkpoint) is flushed by itself a moment later', async () => {
    store = createStore({ dir })
    const marker = 'LLAMA-RHUBARB-3358-memory-note-about-someone'
    const memories = store.repo<{ id: string; text: string }>('memories')
    for (let i = 0; i < 10; i++) memories.put({ id: `n${i}`, text: `${marker} ${i} ${'z'.repeat(300)}` })
    expect(filesHolding(marker).length).toBeGreaterThan(0)
    for (let i = 0; i < 10; i++) memories.delete(`n${i}`)
    await new Promise((resolve) => setTimeout(resolve, 2200))
    expect(filesHolding(marker)).toEqual([])
  })

  it('also after a close and reopen (the free pages were zeroed, not just unlinked)', () => {
    store = createStore({ dir })
    const marker = 'WOMBAT-CUSTARD-9912-private-address-line'
    const events = store.repo<{ id: string; chatId: string; note: string }>('settings')
    events.put({ id: 'a', chatId: 'c', note: `${marker} ${'y'.repeat(900)}` })
    store.checkpoint()
    events.delete('a')
    store.close()
    expect(filesHolding(marker)).toEqual([])
  })
})
