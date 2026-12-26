// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U11: the equality corpus (the rows of tags-server-equality.test.ts): 30,468 recorded inputs, every lexicon word in 6 shapes, 9,000 seeded generated inputs.
import { existsSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect } from 'vitest'
import type { ActionFacts } from '../../src/contracts'
import type { ClassifyContext } from '../../src/policy/classify'
import { ALL_LEXICON_WORDS, genFacts, genTypical, mulberry32 } from './tags-gen'

export type Row = { f: ActionFacts; ctx: ClassifyContext }
const recorded = (): Row[] => {
  const file = new URL('./fixtures/recorded-inputs.jsonl.gz', import.meta.url)
  expect(existsSync(file)).toBe(true)
  return gunzipSync(readFileSync(file)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row)
}
const lexiconRows = (): Row[] => {
  const rows: Row[] = []
  const base = { tool: 'act', effect: 'write' as const, url: 'https://shop.example/cart', origin: 'https://shop.example' }
  const t = { ref: 'e1', role: 'button', backendNodeId: 7, isCredentialField: false, isPaymentField: false }
  for (const w of ALL_LEXICON_WORDS) {
    rows.push({ f: { ...base, kind: 'click', target: { ...t, name: w } }, ctx: {} })
    rows.push({ f: { ...base, kind: 'click', target: { ...t, name: w, tagName: 'button', inputType: 'submit', formAction: 'https://shop.example/cart', formMethod: 'post' } }, ctx: {} })
    rows.push({ f: { ...base, kind: 'click', target: { ...t, name: 'Confirm', nearbyText: w, formAction: 'https://shop.example/x', tagName: 'button', inputType: 'submit', formMethod: 'post' } }, ctx: {} })
    rows.push({ f: { ...base, kind: 'click', target: { ...t, name: 'Continue', nearbyText: `${w} ${w}`, pageShape: { card: false, formCard: false, saved: true, total: true, more: false } } }, ctx: {} })
    rows.push({ f: { ...base, kind: 'click', target: { ...t, name: w, role: 'link', href: `https://shop.example/${encodeURIComponent(w)}?id=1` } }, ctx: {} })
    rows.push({ f: { ...base, kind: 'press', keys: 'Enter', target: { ...t, role: 'textbox', name: w, tagName: 'input', formAction: 'https://shop.example/f', formMethod: 'post' } }, ctx: {} })
  }
  return rows
}
export const generatedRows = (): Row[] => {
  const rows: Row[] = []
  const r = mulberry32(20261209)
  for (let i = 0; i < 6000; i++) rows.push(genFacts(r))
  const r2 = mulberry32(7)
  for (let i = 0; i < 3000; i++) rows.push(genTypical(r2))
  return rows
}
/** HTTP1 (12 Dec 2026): the same rows as the recorded ones, on the same site over plain http (address and origin), and the page-reports-not-https fact on https: the device and the server must compose and decide them alike. */
const httpRows = (): Row[] => {
  const unsecure = (u: string | undefined): string | undefined => (u ? u.replace(/^https:\/\//, 'http://') : u)
  const out: Row[] = []
  recorded().forEach((r, i) => {
    if (i % 25 !== 0) return
    const f = { ...r.f, ...(r.f.url ? { url: unsecure(r.f.url) } : {}), ...(r.f.origin ? { origin: unsecure(r.f.origin) } : {}) } as ActionFacts
    out.push({ f, ctx: r.ctx })
    out.push({ f: { ...r.f, pageNotHttps: true } as ActionFacts, ctx: r.ctx })
  })
  for (const tool of ['read', 'snapshot', 'grep', 'screenshot']) out.push({ f: { tool, kind: tool, effect: 'read', url: 'http://example.com/', origin: 'http://example.com' } as unknown as ActionFacts, ctx: {} })
  // HTTP3: form submits of every shape on plain http (GET / POST button, Enter in a field, an unnamed button, a link)
  const t = { ref: 'e1', role: 'button', backendNodeId: 7, isCredentialField: false, isPaymentField: false }
  const base = { tool: 'act', effect: 'write' as const, url: 'http://bank-news.com/p', origin: 'http://bank-news.com' }
  for (const m of ['get', 'post', undefined]) out.push({ f: { ...base, kind: 'click', target: { ...t, name: 'Search', tagName: 'button', inputType: 'submit', formAction: 'http://bank-news.com/s', ...(m ? { formMethod: m } : {}) } } as unknown as ActionFacts, ctx: {} })
  out.push({ f: { ...base, kind: 'press', keys: 'Enter', target: { ...t, role: 'searchbox', name: 'Search', tagName: 'input', inputType: 'search', formAction: 'http://bank-news.com/s', formMethod: 'get' } } as unknown as ActionFacts, ctx: {} })
  out.push({ f: { ...base, kind: 'click', target: { ...t, name: 'Go', tagName: 'button' } } as unknown as ActionFacts, ctx: {} })
  out.push({ f: { ...base, kind: 'click', target: { ...t, role: 'link', name: 'About', tagName: 'a', href: 'http://bank-news.com/about' } } as unknown as ActionFacts, ctx: {} })
  return out
}
export const recordedRows = (): Row[] => [...recorded(), ...lexiconRows(), ...httpRows()]
