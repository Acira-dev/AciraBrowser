// SPDX-License-Identifier: AGPL-3.0-only
// S2 (AP-3): the effect journal on F's real sqlite store: the `effects` table exists on a fresh AND an older v1 database (additive,
// no version bump), and an effect written before a "crash" (store closed while 'sent') is found after reopening as a possible repeat.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EffectJournal, effectKey } from '../../src/runtime/effects'
import { createStore } from '../../src/store'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-effects-'))
})
afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* windows file locks */
  }
})

const facts = { tool: 'act', kind: 'click' as const, effect: 'write' as const, url: 'https://shop.test/cart', origin: 'https://shop.test', target: { ref: 'e1', role: 'button', name: 'Place order', backendNodeId: 7, isCredentialField: false, isPaymentField: false } }

describe('effect journal on the real store', () => {
  it('a v1 database from an older build gets the effects table on open, and keeps its version', () => {
    const first = createStore({ dir })
    first.close()
    const db = new DatabaseSync(path.join(dir, 'agent.sqlite'))
    db.exec('DROP TABLE effects')
    db.close()
    const again = createStore({ dir })
    expect(again.version).toBe(1)
    again.repo<{ id: string; key: string }>('effects').put({ id: 'x', key: 'k' })
    expect(again.repo('effects').get('x')).toBeTruthy()
    again.close()
  })

  it('an effect left "sent" by a crash is found after a restart (another chat, unknown outcome)', () => {
    let t = 1_000_000
    const s1 = createStore({ dir })
    const j1 = new EffectJournal({ store: s1, now: () => t })
    const key = effectKey(facts, 'prof-a', 'purchase')
    expect(j1.begin({ id: 'eff_1', key, profileId: 'prof-a', origin: 'https://shop.test', chatId: 'chat-1', runId: 'run-1', tool: 'act', actionClass: 'purchase', label: 'Place order' })).toBe(true)
    s1.close() // the process dies before settle
    t += 60_000
    const s2 = createStore({ dir })
    const j2 = new EffectJournal({ store: s2, now: () => t })
    const found = j2.priorEffect({ key, runId: 'run-2', chatId: 'chat-2', principal: { kind: 'agent', chatId: 'chat-2' } })
    expect(found).toMatchObject({ state: 'sent', label: 'Place order' })
    // the same action on another node / document / tab is the same effect (volatile ids are not in the key)
    expect(effectKey({ ...facts, tabId: 'tab-9', target: { ...facts.target, backendNodeId: 99, documentId: 'doc-2' } }, 'prof-a', 'purchase')).toBe(key)
    // ... but another profile, site or button is not
    expect(effectKey(facts, 'prof-b', 'purchase')).not.toBe(key)
    expect(effectKey({ ...facts, target: { ...facts.target, name: 'Cancel order' } }, 'prof-a', 'purchase')).not.toBe(key)
    // settled done in another chat: no longer a repeat for that chat; outside the window: never
    j2.settle('eff_1', 'done')
    expect(j2.priorEffect({ key, runId: 'run-2', chatId: 'chat-2', principal: { kind: 'agent', chatId: 'chat-2' } })).toBeUndefined()
    expect(j2.priorEffect({ key, runId: 'run-2', chatId: 'chat-1', principal: { kind: 'agent', chatId: 'chat-1' } })).toMatchObject({ state: 'done' })
    t += 25 * 60 * 60 * 1000
    expect(j2.priorEffect({ key, runId: 'run-2', chatId: 'chat-1', principal: { kind: 'agent', chatId: 'chat-1' } })).toBeUndefined()
    // a schedule repeats by design: only uncertain outcomes count for it
    t -= 25 * 60 * 60 * 1000
    expect(j2.priorEffect({ key, runId: 'run-3', chatId: 'chat-1', principal: { kind: 'schedule', scheduleId: 's1' } })).toBeUndefined()
    s2.close()
  })
})
