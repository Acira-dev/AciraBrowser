// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD7: WHAT a connected app's tool call is about, read from the call's own arguments by the trusted layer (never from the model's words about it): the titles, issue keys, ids, recipients
// and amounts the question names ("Delete 2 pages: Meeting notes, Plan"), so the person decides on the real items. A page id alone says nothing to a person: when an earlier result of the SAME app in this run
// listed that id with a title, the title is shown next to the id (as that app named it; the id always stays visible, so a result cannot hide which item is meant).
// Presentation only: the approval digest binds the exact arguments (`facts.connector.args`), this text is never read by the policy.

import { revealHidden } from './visible-text'

export interface Items {
  /** What the call is about, one short line each (at most MAX_ITEMS). */
  items: string[]
  /** Every line found, nothing cut and no id folded (hidden characters written as codes): what the card's "Show all" opens. Its first entries are `items`, in order. */
  whole: string[]
  /** How many things the call touches (the largest list of ids / objects it carries, else the items found). */
  count: number
  /** Things not listed in `items`. */
  more: number
}

const MAX_ITEMS = 6
const MAX_LEN = 60
const NAME_KEY = /^(?:title|name|summary|subject|heading|label|display_?name|full_?name)$/i
const ID_KEY = /^(?:id|ids|key|keys|identifier|identifiers|uuid|slug|(?:[a-z]+[_-])+ids?|[a-z]+Ids?)$/i
const TARGET_KEY = /^(?:to|cc|bcc|recipients?|emails?|channels?|users?|assignees?|invitees?|members?)$/i
const AMOUNT_KEY = /^(?:amount|total|price|value_?minor|cents)$/i
const CURRENCY_KEY = /^(?:currency|currency_?code)$/i

const clip = (s: string): string => {
  const t = s.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁠-⁤﻿]/g, ' ').replace(/\s+/g, ' ').trim()
  return t.length > MAX_LEN ? `${t.slice(0, MAX_LEN - 1)}…` : t
}

/** The short form of an id a person cannot read (a UUID): its first eight characters. A readable key ("ACI-5") is kept whole. */
function shortId(id: string): string {
  const s = clip(id)
  return /^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.test(s) || /^[0-9a-f]{24,}$/i.test(s) ? `${s.slice(0, 8)}…${s.slice(-4)}` : s
}

/** Ids and titles an app listed in a result of this run ("id" / "key" next to "title" / "name" in one object). Bounded; a title an app gave is shown as that app's own word, never trusted for a decision. */
export class SeenNames {
  private readonly names = new Map<string, string>()
  note(text: string): void {
    if (!text || text.length > 400_000) return
    let parsed: unknown
    const start = text.search(/[\[{]/)
    if (start < 0) return
    try {
      parsed = JSON.parse(text.slice(start))
    } catch {
      return
    }
    const walk = (v: unknown, depth: number): void => {
      if (depth > 6 || this.names.size >= 800 || v === null || typeof v !== 'object') return
      if (Array.isArray(v)) {
        for (const x of v.slice(0, 200)) walk(x, depth + 1)
        return
      }
      const o = v as Record<string, unknown>
      const idv = ['id', 'key', 'identifier'].map((k) => o[k]).find((x) => typeof x === 'string' && x.length > 0 && x.length <= 80) as string | undefined
      const nm = ['title', 'name', 'summary', 'subject'].map((k) => o[k]).find((x) => typeof x === 'string' && x.trim().length > 0) as string | undefined
      if (idv && nm) this.names.set(idv, clip(nm))
      for (const x of Object.values(o).slice(0, 60)) walk(x, depth + 1)
    }
    walk(parsed, 0)
  }
  get(id: string): string | undefined {
    return this.names.get(id)
  }
}

/** The things a call's arguments name. `mask` hides secrets the same way the rest of the card does. */
export function itemsOf(argsJson: string | undefined, names?: (id: string) => string | undefined, mask: (s: string) => string = (s) => s): Items {
  const empty: Items = { items: [], whole: [], count: 0, more: 0 }
  if (!argsJson) return empty
  let parsed: unknown
  try {
    parsed = JSON.parse(argsJson)
  } catch {
    return empty
  }
  if (!parsed || typeof parsed !== 'object') return empty
  const found: string[] = []
  const whole: string[] = []
  let amount: string | undefined
  let currency: string | undefined
  let biggest = 0
  const add = (s: string, full: string = s): void => {
    const t = clip(mask(s))
    const all = revealHidden(mask(full)).text.replace(/\s+/g, ' ').trim()
    // two long lines that start alike are two items: told apart by the whole line
    if (t && !whole.includes(all)) {
      found.push(t)
      whole.push(all)
    }
  }
  const scalar = (x: unknown): string | undefined => (typeof x === 'string' && x.trim() ? x : typeof x === 'number' && Number.isFinite(x) ? String(x) : undefined)
  const walk = (v: unknown, key: string, depth: number): void => {
    if (depth > 4 || found.length > 40) return
    if (Array.isArray(v)) {
      if (ID_KEY.test(key) || TARGET_KEY.test(key) || v.some((x) => x && typeof x === 'object')) biggest = Math.max(biggest, v.length)
      for (const x of v.slice(0, 60)) walk(x, key, depth + 1)
      return
    }
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 60)) walk(x, k, depth + 1)
      return
    }
    const s = scalar(v)
    if (s === undefined) return
    if (NAME_KEY.test(key)) add(s)
    else if (ID_KEY.test(key)) {
      const nm = names?.(s)
      add(nm ? `“${nm}” (${shortId(s)})` : shortId(s), nm ? `“${nm}” (${s})` : s)
    } else if (TARGET_KEY.test(key)) add(s)
    else if (AMOUNT_KEY.test(key)) amount = s
    else if (CURRENCY_KEY.test(key)) currency = s
  }
  walk(parsed, '', 0)
  if (amount) add(currency ? `${amount} ${currency}` : amount)
  // a page named by an id AND given a new title in the same call lists both: the id's line carries the title already
  const items = found.slice(0, MAX_ITEMS)
  const count = biggest > 0 ? biggest : found.length > 0 ? 1 : 0
  return { items, whole, count, more: Math.max(0, count - items.length) }
}
