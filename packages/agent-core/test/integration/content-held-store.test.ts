// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L1 (hole 2): on the REAL SQLite store (the table is registered: the W-GAPS-B bug of `content_sites` is not repeated), what a chat holds from sites that stay on this
// computer is still there after the store is closed and opened again (an app restart), and a new gate over the reopened store counts the continued chat as holding it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createStore } from '../../src'
import { ContentGate, ContentSites } from '../../src/runtime/content-gate'
import { HeldStore } from '../../src/runtime/content-held'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('content_held on the real store', () => {
  it('survives a restart: a gate over the reopened store holds the same chat; another chat does not; delete forgets it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acira-content-held-'))
    dirs.push(dir)
    const gateOver = (store: ReturnType<typeof createStore>) => new ContentGate(new ContentSites(store, () => 1), undefined, { held: new HeldStore(store, () => 1), chatOf: (r) => (r as { chatId?: string }).chatId })
    const first = createStore({ dir })
    const g1 = gateOver(first)
    await g1.noteLocalRead({ run: { chatId: 'chat-A' }, facts: { tool: 'snapshot', kind: 'snapshot', effect: 'read', tabId: 't', url: 'https://bank-fx.test/statement', origin: 'https://bank-fx.test' }, result: { ok: true, delivery: 'done', data: {} } })
    expect(g1.holdsLocalOnly({ chatId: 'chat-A' })).toBe(true)
    first.close()

    const second = createStore({ dir }) // the app restarted
    const g2 = gateOver(second)
    expect(g2.holdsLocalOnly({ chatId: 'chat-A' })).toBe(true)
    expect(g2.labelsOf({ chatId: 'chat-A' }, 'root')).toEqual(['bank-fx.test'])
    expect(g2.holdsLocalOnly({ chatId: 'chat-B' })).toBe(false)
    g2.copyChat('chat-A', 'chat-fork')
    expect(g2.holdsLocalOnly({ chatId: 'chat-fork' })).toBe(true)
    g2.forgetChat('chat-A')
    expect(g2.holdsLocalOnly({ chatId: 'chat-A' })).toBe(false)
    second.close()
  })
})
