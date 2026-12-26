// SPDX-License-Identifier: AGPL-3.0-only
// agent review: everything main answers goes through a `normalize*` at the panel's edge. A wrong shape (null, a string for a list, a list for an object, a huge text, a cyclic object, a
// prototype key, NaN) must never throw: a throw in a reducer on arrival blanks the view it feeds. Each normalizer gets the same hostile battery.
import { describe, expect, it } from 'vitest'
import { normalizeCatalog, normalizeConnectors, parseArgs, parseEnv, parseHeaders } from '../features/connectors/model'
import { normalizeMemory } from '../features/memory/model'
import { normalizeAbout, normalizeOpen } from '../features/about/about'
import { normalizeSchedules } from '../features/schedules/model'
import { normalizeSummary } from '../features/leaves/model'
import { normalizeHistory } from '../features/schedules/ScheduleHistory'
import { normalizeReport } from '../features/safety/model'
import { normalizeStatus as normalizeAgents } from '../features/agents/model'
import { normalizeOverview } from '../features/integrations/model'
import { normalizePreview, normalizeExport } from '../features/safety/diagnostics'
import { normalizeContext } from '../features/model/localContext'
import { normalizeRulesList } from '../features/rules/model'
import { normalizeStatus as normalizePhone, normalizeRelay } from '../features/phone/model'
import { normalizeReview } from '../features/skills/share-model'
import { normalizePack } from '../features/skills/GithubPack'
import { normalizeSkills } from '../features/skills/model'
import { normalizeGallery } from '../features/skills/gallery-model'
import { normalizeTeach } from '../features/skills/teach-model'
import { normalizePlan } from '../features/replay/plan'
import { normalizeTasks, normalizeGuardCredits, normalizeSnapshot as normalizeAccount } from '../features/account/model'
import { cleanQueues } from './queue'
import { cleanMarks } from '../chats/marks'

const cyclic: Record<string, unknown> = { a: 1 }; cyclic.self = cyclic
const deep = (n: number): unknown => { let v: unknown = 'leaf'; for (let i = 0; i < n; i++) v = { a: v, b: [v] }; return v }
const protoKey = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}')
const holes = new Array(5); holes[2] = { id: 'x' }
const BATTERY: Array<[string, unknown]> = [
  ['undefined', undefined], ['null', null], ['zero', 0], ['NaN', NaN], ['Infinity', Infinity], ['negative', -1], ['true', true], ['empty string', ''], ['long string', 'x'.repeat(2_000_000)],
  ['unicode', '\u0000‮😀﻿'], ['empty array', []], ['array of nulls', [null, undefined, 0, '', []]], ['array of strings', ['a', 'b']], ['array with holes', holes],
  ['empty object', {}], ['object of nulls', { id: null, name: null, items: null, list: null, chats: null, runs: null }], ['numbers as strings', { id: '1', count: '5', enabled: 'true', items: '3' }],
  ['list where an object is wanted', [{ id: 'a' }]], ['object where a list is wanted', { items: { 0: 'a' }, list: { length: 3 }, rows: { a: 1 } }], ['cyclic', cyclic], ['deep', deep(60)], ['prototype keys', protoKey],
  ['huge list', Array.from({ length: 50_000 }, (_, i) => ({ id: `i${i}`, name: `n${i}` }))], ['symbol keys', { [Symbol('x')]: 1 }], ['date', new Date(0)], ['function', () => 1],
]
const ONE_ARG: Array<[string, (raw: unknown) => unknown]> = [
  ['normalizeCatalog', normalizeCatalog], ['normalizeConnectors', normalizeConnectors], ['normalizeMemory', normalizeMemory], ['normalizeAbout', normalizeAbout], ['normalizeOpen', normalizeOpen],
  ['normalizeSchedules', normalizeSchedules], ['normalizeSummary', normalizeSummary], ['normalizeHistory', normalizeHistory], ['normalizeReport', normalizeReport], ['normalizeAgents', normalizeAgents],
  ['normalizeOverview', normalizeOverview], ['normalizePreview', normalizePreview], ['normalizeExport', normalizeExport], ['normalizeContext', normalizeContext], ['normalizeRulesList', normalizeRulesList],
  ['normalizePhone', normalizePhone], ['normalizeRelay', normalizeRelay], ['normalizeReview', normalizeReview], ['normalizePack', normalizePack], ['normalizeSkills', normalizeSkills],
  ['normalizeGallery', normalizeGallery], ['normalizeTeach', normalizeTeach], ['normalizePlan', normalizePlan], ['normalizeTasks', normalizeTasks], ['normalizeGuardCredits', normalizeGuardCredits],
  ['normalizeAccount', normalizeAccount], ['cleanQueues', cleanQueues], ['cleanMarks', cleanMarks],
]

describe('every normalizer at the panel\'s edge survives a hostile answer without throwing', () => {
  for (const [name, fn] of ONE_ARG) {
    it(name, () => {
      const threw: string[] = []
      for (const [label, value] of BATTERY) { try { fn(value) } catch (e) { threw.push(`${label}: ${String((e as Error)?.message).slice(0, 80)}`) } }
      expect(threw).toEqual([])
    })
  }

  it('none of them pollutes Object.prototype from a prototype key in the answer', () => {
    for (const [, fn] of ONE_ARG) { try { fn(protoKey) } catch { /* covered above */ } }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('the text parsers of the connector forms take any text', () => {
  const TEXTS = ['', ' ', '\n\n', 'a=b', '=', '==', 'a=', '=b', 'A=1\r\nB=2', 'x'.repeat(100_000), '"unterminated', "'a b' \"c d\" e\\ f", '\u0000', 'Header: v', ':', 'a:b:c', '__proto__=1', 'constructor=2']
  it.each([['parseArgs', parseArgs], ['parseEnv', parseEnv], ['parseHeaders', parseHeaders]] as const)('%s never throws and never pollutes', (_n, fn) => {
    for (const t of TEXTS) expect(() => fn(t)).not.toThrow()
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
  it('a name that is a prototype key is an ordinary entry, not the object\'s own plumbing', () => {
    const out = parseEnv('__proto__=1\nconstructor=2\nOK=3')
    expect(Object.getPrototypeOf(out.env)).toBe(Object.prototype)
    expect(out.env.OK).toBe('3')
  })
})
