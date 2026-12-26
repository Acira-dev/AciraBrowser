// SPDX-License-Identifier: AGPL-3.0-only
// APX-3 (E's real-app campaign): placing the same order twice in ONE task asks "Run it again?" (effect journal, payments only). Other
// classes are not compared inside a run: five "Delete" buttons or two "Add to cart" share one key and repeat legitimately.
import { describe, expect, it } from 'vitest'
import type { Principal } from '../../src/contracts'
import { EffectJournal } from '../../src/runtime/effects'
import { MemStore } from './helpers'

const agent: Principal = { kind: 'agent' } as Principal

function journalWith(actionClass: string, state: 'done' | 'not_sent' | 'unknown') {
  let t = 1_000
  const j = new EffectJournal({ store: new MemStore(), now: () => t })
  j.begin({ id: 'e1', key: 'K', profileId: 'p1', origin: 'https://shop.test', chatId: 'c1', runId: 'r1', tool: 'act', actionClass, label: 'Place order' })
  j.settle('e1', state === 'done' ? 'done' : state === 'unknown' ? 'unknown' : 'not_sent')
  t += 5_000
  return j
}

describe('APX-3: a repeated payment inside one run', () => {
  it('a second identical purchase in the same run finds the first one (done or unknown)', () => {
    expect(journalWith('purchase', 'done').priorEffect({ key: 'K', runId: 'r1', chatId: 'c1', principal: agent })).toMatchObject({ id: 'e1', state: 'done' })
    expect(journalWith('transfer', 'unknown').priorEffect({ key: 'K', runId: 'r1', chatId: 'c1', principal: agent })).toMatchObject({ id: 'e1' })
  })

  it('a first order released by a quarantine trial (journaled as submit_form) still makes the second order a repeat', () => {
    expect(journalWith('submit_form', 'done').priorEffect({ key: 'K', runId: 'r1', chatId: 'c1', principal: agent, actionClass: 'purchase' })).toMatchObject({ id: 'e1' })
  })

  it('a purchase that was not sent, or any non-payment class, is not a repeat inside the run', () => {
    expect(journalWith('purchase', 'not_sent').priorEffect({ key: 'K', runId: 'r1', chatId: 'c1', principal: agent })).toBeUndefined()
    expect(journalWith('delete', 'done').priorEffect({ key: 'K', runId: 'r1', chatId: 'c1', principal: agent })).toBeUndefined()
    expect(journalWith('submit_form', 'done').priorEffect({ key: 'K', runId: 'r1', chatId: 'c1', principal: agent })).toBeUndefined()
    // across runs the earlier rules are unchanged: a done delete in the same chat still counts for the next run
    expect(journalWith('delete', 'done').priorEffect({ key: 'K', runId: 'r2', chatId: 'c1', principal: agent })).toMatchObject({ id: 'e1' })
  })
})
