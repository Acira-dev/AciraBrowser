// SPDX-License-Identifier: AGPL-3.0-only
// SEARCH1 (founder order 13 Dec 2026): a read-only run (a skill, a schedule, a read-only chat) MAY use a site's own search box. One transport-free boolean on the step record (`searchByPerson`, always written):
// the step is, or is the submit of, a SITE SEARCH read from STRUCTURE only (cdp/target-facts.ts via policy/site-search.ts: a GET form to the page's own site, one visible free-text control, no secret / file control, not a
// state-changing form) on one of the run's own sites, AND every word of the value that goes in is a word of the PERSON'S OWN words for this run (what they typed in the task or in the skill form; never the skill's own
// text, a page, memory, a vault or another site), AND the agent has written nothing else into that tab (no other field, no choice, no file). The same value reaching a site as one query value of an address
// (`nav_with_data`, a navigation) counts under the same words test. Nothing here reads a site name or a word list: the only words compared are the person's. Pure; never throws.

import type { ActionFacts, PolicyInput } from '../contracts'
import { etldPlusOne } from '../runtime/util'
import { isSearchControl, isSiteSearch } from './site-search'
import { formSubmitOf } from './p2'
import { parseUrl } from './urls'

const wordsOf = (s: string): string[] => s.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0)

/** every word of `value` is a word the person wrote (at least one word) */
export function personOwns(value: string, person: readonly string[]): boolean {
  const have = new Set<string>()
  for (const p of person) for (const w of wordsOf(p)) have.add(w)
  const ws = wordsOf(value)
  return ws.length > 0 && ws.every((w) => have.has(w))
}

function typedOf(f: ActionFacts): string[] {
  const t: string[] = []
  if (typeof f.text === 'string') t.push(f.text)
  for (const x of f.fields ?? []) if (typeof x.text === 'string') t.push(x.text)
  return t
}

const isEnter = (f: ActionFacts): boolean => f.kind === 'press' && /(^|\+)\s*(enter|return)\s*$/i.test(f.keys ?? '')

const pathOf = (u: string | undefined, base?: string): string | undefined => {
  const p = parseUrl(u, base)
  return p ? p.origin + p.pathname : undefined
}

/** SEARCH2: the page's own search form as the device saw it on a step's control (origin + path of the page and of the form's action, and the field's own name), or undefined */
export function pageSearchOf(f: ActionFacts): { page: string; action: string; param: string } | undefined {
  try {
    const t = f.target
    const param = t?.attrs?.nameAttr
    if (!t || !param || t.formLoneText !== true || !isSearchControl(t, f.url)) return undefined
    const page = pathOf(f.url)
    const action = t.formAction === undefined ? page : pathOf(t.formAction, f.url)
    return page && action ? { page, action, param } : undefined
  } catch {
    return undefined
  }
}

export function searchByPersonOf(input: PolicyInput): boolean {
  try {
    const ctx = input.searchCtx
    if (input.posture !== 'read_only' || !ctx) return false
    const f = input.facts
    if (f.kind === 'vault_fill' || f.kind === 'upload') return false
    const origin = f.origin ?? parseUrl(f.url)?.origin
    if (!origin || !input.scopeOrigins.includes(origin)) return false
    if (ctx.nonText || !ctx.typed.every((t) => personOwns(t, ctx.person))) return false
    // an address that carries exactly one query value of the person's own words, to the same site
    if (f.destinationUrl && f.kind !== 'press' && f.kind !== 'click' && f.kind !== 'type' && f.kind !== 'fill') {
      const to = parseUrl(f.destinationUrl, f.url)
      if (!to || !f.url || etldPlusOne(to.href) !== etldPlusOne(f.url) || !input.scopeOrigins.includes(to.origin)) return false
      // SEARCH2 (M1): a bare address has no form markup to test, so it counts only when it is exactly what the search form ON THE CURRENT PAGE would send: that form's action path and its one field name
      const ps = ctx.pageSearch
      if (!ps || pathOf(f.url) !== ps.page || to.origin + to.pathname !== ps.action || [...to.searchParams.keys()][0] !== ps.param) return false
      if (to.hash !== '' && to.hash !== '#') return false
      if (to.username !== '' || to.password !== '') return false
      const vals = [...to.searchParams.values()]
      return to.searchParams.size === 1 && vals.length === 1 && personOwns(vals[0] as string, ctx.person)
    }
    if (f.kind === 'type' || f.kind === 'fill') {
      const ts = typedOf(f)
      const pre = f.target?.formLoneValue // SEARCH2 (b): what the box already holds (page-prefilled text) is sent with it
      if (pre !== undefined && pre.trim() !== '' && !personOwns(pre, ctx.person)) return false
      return ts.length > 0 && isSiteSearch(f) && ts.every((t) => personOwns(t, ctx.person))
    }
    // SEARCH2 (b): the whole value in the box at the submit must be the person's words (a value not read = not let off)
    if (isEnter(f) && formSubmitOf(f)) return ctx.typed.length > 0 && isSiteSearch(f) && typeof f.target?.formLoneValue === 'string' && personOwns(f.target.formLoneValue, ctx.person)
    return false
  } catch {
    return false
  }
}
