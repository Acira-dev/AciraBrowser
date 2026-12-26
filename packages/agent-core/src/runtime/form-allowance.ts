// SPDX-License-Identifier: AGPL-3.0-only
// FIX24 (R7-01, ruled by the team): the one-use allowance of a GET form of page-offered choices.
//
// When the agent chooses an option on a GET form (a select, a radio, a check box, the form's submit button) and nothing the agent wrote is in the tab, the page's OWN navigation that this choice causes
// (a version selector that goes to the chosen version) is not "the page submitted by itself". But only that navigation, and only exactly:
//   - the destination is the form's OWN action address: the same origin AND the same path (not a longer path, not a sibling, not another site);
//   - its query is made only of the form's own field names; every value is one the page offered for that field when the agent acted (the device compares hashes: no value is kept in the facts);
//     every single-choice `<select>` of the form is in the query (a GET submission always carries it: a navigation without it is not this form's submission);
//   - it is the FIRST navigation of that tab after the step (the dispatcher takes the allowance at the first navigation event, whatever its outcome); the tab's next step replaces or clears it; it adds no time of its own: it can lift only
//     the "page submitted by itself" check, which looks back at most LATE_EFFECT_MS (20 s) from the step, and a navigation after that is not examined by that check at all;
//   - the method of that navigation, as the host tells it (FIX28: the held request's own method), is GET; a method that is not told is not GET.
// It NEVER decides anything by itself: the destination is classified first (the device's own address check; an Ask or a Block stands), the held states (a mark on the site, a private page, the person holding the tab,
// an open quarantine case) and the floors stand, and anything the exact match does not cover (a second navigation, a redirect to another path, another tab, a different query, a POST) is decided as before.
import type { ActionFacts } from '../contracts'

/** 64-bit FNV-1a of a string as 16 hex digits. The page-side reader (cdp/target-facts.ts ELEMENT_INFO_FN) computes the same, so the facts carry only hashes of the values a form offers. */
export function fieldHash(s: string): string {
  let a = 2166136261
  let b = 0x9747b28c
  const t = String(s)
  for (let k = 0; k < t.length; k++) {
    const c = t.charCodeAt(k)
    a = Math.imul(a ^ c, 16777619) >>> 0
    b = Math.imul(b ^ c, 16777619) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}

export interface FormAllowance {
  /** origin + pathname of the form's own action */
  path: string
  /** field name -> hashes of the values the page offered for it */
  fields: ReadonlyMap<string, ReadonlySet<string>>
  /** names of the single-choice selects: a GET submission always carries them */
  singles: ReadonlySet<string>
}

const FORM_KINDS: ReadonlySet<string> = new Set(['click', 'press', 'select', 'check', 'uncheck'])

/** R7-05: is the control of a select / check / uncheck step a real choice among options the page offers (a native `<select>`, a check box or a radio)? An input with a suggestion list or a custom combobox takes the agent's own text: no. */
export function isPageChoice(f: ActionFacts): boolean {
  const t = f.target
  const tag = (t?.tagName ?? '').toLowerCase()
  if (f.kind === 'select') return tag === 'select'
  if (f.kind === 'check' || f.kind === 'uncheck') return tag === 'input' && ['checkbox', 'radio'].includes((t?.inputType ?? '').toLowerCase())
  return true
}

/** The allowance a step on a control of a GET form earns, or undefined (no form, not GET, another origin, a secret / file / payment field, text handed over, the form's fields not read). */
export function allowanceOf(f: ActionFacts): FormAllowance | undefined {
  const t = f.target
  if (!t || !t.formAction || !FORM_KINDS.has(f.kind)) return undefined
  if ((t.formMethod ?? 'get').toLowerCase() !== 'get') return undefined
  if (t.formSecret === true || t.isCredentialField || t.isPaymentField || t.isOtpField) return undefined
  const type = (t.inputType ?? '').toLowerCase()
  if (type === 'password' || type === 'file') return undefined
  if ((f.fields ?? []).length > 0 || (f.kind === 'click' && typeof f.text === 'string' && f.text.length > 0)) return undefined
  if (!isPageChoice(f)) return undefined
  if (!t.formFields || t.formFields.length === 0) return undefined
  let page: URL
  let action: URL
  try {
    page = new URL(f.url ?? f.origin ?? '')
    action = new URL(t.formAction)
  } catch {
    return undefined
  }
  if (!/^https?:$/.test(action.protocol) || page.origin !== action.origin || action.username || action.password) return undefined
  const fields = new Map<string, Set<string>>()
  const singles = new Set<string>()
  for (const x of t.formFields) {
    const set = fields.get(x.n) ?? new Set<string>()
    for (const v of x.v) set.add(v)
    fields.set(x.n, set)
    if (x.s === true) singles.add(x.n)
  }
  return { path: action.origin + action.pathname, fields, singles }
}

/** Does this navigation destination match the allowance exactly (see the top of the file)? */
export function covers(a: FormAllowance, destUrl: string, method?: string): boolean {
  if (method === undefined || method.toUpperCase() !== 'GET') return false // FIX28 (R8-02): a method the host did not tell is not GET: fail closed (a script-made POST to the form's own address with the offered values in its query)
  let d: URL
  try {
    d = new URL(destUrl)
  } catch {
    return false
  }
  if (!/^https?:$/.test(d.protocol) || d.username || d.password || d.origin + d.pathname !== a.path) return false
  const seen = new Map<string, number>()
  let n = 0
  for (const [k, v] of d.searchParams) {
    const offered = a.fields.get(k)
    if (!offered || !offered.has(fieldHash(v))) return false
    seen.set(k, (seen.get(k) ?? 0) + 1)
    if (++n > 60) return false
  }
  if (n === 0) return false // a GET submission of a form with a choice always has a query: without one this is not that submission
  for (const s of a.singles) if (seen.get(s) !== 1) return false
  for (const [k, c] of seen) if (c > (a.fields.get(k)?.size ?? 0)) return false
  return true
}
