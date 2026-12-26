// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: the learned-answer store, its candidate and shapes (the person's own data; see runtime/learned-answers.ts for the rules and the founder's ruling), moved unchanged.
// The rules (isNeverLearn, learnableDecision, LEARNABLE_REASON) come from ./learned-answers (in a cut build: the strict stand-in).
import type { ActionClass, ActionFacts, ProfileId, Store } from '../contracts'
import { isNeverLearn, LEARNABLE_REASON, learnableDecision } from './learned-answers'
import { etldPlusOne, sha256Hex } from './util'

export const LEARNED_MAX_RECORDS = 200
export const LEARNED_EXPIRY_MS = 90 * 24 * 60 * 60 * 1000

export interface LearnShape {
  kind: 'nav' | 'control' | 'field' | 'form'
  /** role + normalised accessible name (control / field), the form's action path (field / form), nothing for a navigation */
  key: string
  /** form: the sorted kinds of its fields (role:type:autocomplete, no names or values); a new kind = a new shape */
  fieldKinds?: string[]
  /** form: the field-set fingerprint the page snapshot gave (type + name of every control, no values), when known */
  fieldSet?: string
  /** what the settings list shows: the site plus a display path (a segment with a digit or over 24 characters is an ellipsis); never used for matching; no query text */
  label?: string
}

export interface LearnCandidate {
  profileId: ProfileId
  scheme: 'http' | 'https'
  site: string
  actionClass: ActionClass
  shape: LearnShape
  /** the reason of the question (only why.default.*) */
  reason: string
}

export interface LearnedRecord {
  id: string
  type: 'record'
  profileId: ProfileId
  scheme: 'http' | 'https'
  site: string
  actionClass: ActionClass
  shape: LearnShape
  learnedAt: number
  lastUsed?: number
  uses: number
  at: number
}

interface SettingsRow {
  id: string
  type: 'settings'
  profileId: ProfileId
  enabled: boolean
  at: number
}

type Row = LearnedRecord | SettingsRow

const norm = (s: string | undefined): string => (s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80)
/** The whole value, no cut: a long choice is hashed in full (two options that differ only late are two choices). */
const normFull = (s: string | undefined): string => (s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
const SECRET_AUTOCOMPLETE = /(password|one-time-code|cc-|card|cvc|csc|otp)/i

// R101 fix3c (RULED 29 Nov 2026 by the team): nothing is collapsed in a key. A number in an address can be an amount ("/donate/5" and "/donate/5000"), so every segment and every query value is part of the key as it is.
const segOf = (raw: string): string => {
  let seg = raw // finisha (item 3): a path parameter (;jsessionid=1) is part of the address: kept
  try {
    seg = decodeURIComponent(seg)
  } catch {
    /* keep as is */
  }
  return seg
}
/** The exact normalised path as text (hashing material only, never stored): decoded, case kept, no query; no segment is collapsed. */
function collapsePath(pathname: string): string {
  return pathname
    .split('/')
    .map((raw) => {
      return segOf(raw) // R101 finisha (item 3): a path is case-sensitive (/Admin is not /admin): never folded
    })
    .join('/')
}
/** What the settings list shows of a path: a masked, human-readable label (the host and the segments that are plain words; a segment longer than 24 characters or containing a digit is an ellipsis). It is kept in the record as `label` and never used for matching; the key is the salted hash of the exact path. */
function displayPath(pathname: string): string {
  return pathname
    .split('/')
    .map((raw) => {
      const seg = segOf(raw)
      return seg.length > 24 || /\d/.test(seg) ? '\u2026' : seg.toLowerCase()
    })
    .join('/')
}
const PATH_SALT = 'acira-learned-path-v7'
const saltedHash = (material: string): string => `p${sha256Hex(`${PATH_SALT}\u0000${material}`).slice(0, 24)}`
/** The ONE path key (keys only): a salted hash of the exact normalised path. The key and the match never hold the path; only the masked display `label` of the record is readable. */
export function normPath(pathname: string): string {
  return saltedHash(collapsePath(pathname))
}

/** The query as a key: the sorted names, each with a salted hash of its FULL value (no value is kept readable and none is collapsed). */
function normQuery(q: string, withValues = true): string {
  const parts: string[] = []
  for (const [k, v] of new URLSearchParams(q)) {
    const raw = k.toLowerCase().replace(/[^a-z0-9_.\-[\]]/g, '').slice(0, 24) || '_'
    const name = raw
    // R101 fix3c: every value, whatever its key or length, is a salted hash of the full value (step=2 and step=3 differ; two long values that differ late differ); an empty value is the bare key
    parts.push(v === '' ? name : withValues ? `${name}=h${sha256Hex(`${PATH_SALT}\u0000${name}\u0000${normFull(v)}`).slice(0, 16)}` : `${name}=*`)
  }
  return parts.sort().join('&')
}
/** The fragment as a route: a hash route ("#/settings/security") is a path; "#a=b" is a query; nothing of it is kept raw. */
function normFragment(h: string): string {
  const f = h.replace(/^#!?/, '')
  if (!f) return ''
  const qi = f.indexOf('?')
  const route = qi >= 0 ? f.slice(0, qi) : f
  const query = qi >= 0 ? f.slice(qi + 1) : route.includes('=') ? route : ''
  const path = route.includes('=') && qi < 0 ? '' : collapsePath(route.startsWith('/') ? route : `/${route}`)
  return `#${path}${query ? `?${normQuery(query)}` : ''}`
}

function pathOf(u: string | undefined, pageKey = true): { site: string; scheme: string; path: string; label: string } | undefined {
  if (!u) return undefined
  try {
    const x = new URL(u)
    const material = `${x.host.toLowerCase()}${collapsePath(x.pathname)}${(pageKey && x.search ? `?${normQuery(x.search.slice(1))}` : '').toLowerCase()}${pageKey ? normFragment(x.hash) : ''}`
    return { site: etldPlusOne(x.href), scheme: x.protocol.replace(':', ''), path: `${x.host.toLowerCase()}/${saltedHash(material)}`, label: `${x.host.toLowerCase()}${displayPath(x.pathname)}` }
  } catch {
    return undefined
  }
}

/**
 * The record a yes to THIS question would be, or undefined when the question is not learnable. Built from the core's facts only: the class from the classifier, the control's
 * role + name from the accessibility snapshot, the form action and field kinds from the DOM facts. A field that is a password, a one-time code or a card makes it not learnable.
 */
export function learnCandidateOf(i: { facts: ActionFacts; actionClass: ActionClass; family: string; reason: string; site: string; dest?: string; profileId: ProfileId }): LearnCandidate | undefined {
  const { facts } = i
  if (!learnableDecision(i)) return undefined
  if (facts.connector || !i.site || i.site.startsWith('mcp:')) return undefined
  if (i.dest && i.dest !== i.site) return undefined
  const page = pathOf(facts.url ?? facts.origin)
  if (!page || (page.scheme !== 'http' && page.scheme !== 'https') || page.site !== i.site) return undefined
  const targets = [facts.target, ...(facts.fields ?? []).map((f) => f.target)].filter((t): t is NonNullable<typeof t> => !!t)
  if (targets.some((t) => t.isCredentialField || t.isPaymentField || t.isOtpField || SECRET_AUTOCOMPLETE.test(t.autocomplete ?? '') || /^(password|file)$/i.test(t.inputType ?? ''))) return undefined
  const t = facts.target
  const form = t?.formAction !== undefined ? pathOf(t.formAction, false) : undefined
  if (t?.formAction !== undefined && (!form || form.site !== i.site)) return undefined // a form that sends elsewhere: never learned
  let shape: LearnShape
  switch (i.actionClass) {
    case 'read':
    case 'navigate':
    case 'tab_open':
      shape = { kind: 'nav', key: '' }
      break
    case 'click':
    case 'select':
    case 'cart_add': {
      if (!t?.role || !norm(t.name)) return undefined
      // a choice: what was chosen is part of the shape (hashed, never kept in clear); a choice whose value the core cannot read is not learned
      let chosen = ''
      if (i.actionClass === 'select') {
        if (facts.kind === 'select' && norm(facts.text)) chosen = `sel:${sha256Hex(normFull(facts.text)).slice(0, 16)}`
        else if (facts.kind === 'check' || facts.kind === 'uncheck') chosen = facts.kind
        else return undefined
      }
      // where it happens: origin (host + port) and path of the page, so another page / sub-domain / port is another question
      shape = { kind: 'control', key: `${norm(t.role)}|${norm(t.name)}|${chosen}|${page.path}`, label: page.label }
      break
    }
    case 'input_text':
      if (!t?.role) return undefined
      shape = { kind: 'field', key: `${norm(t.role)}|${norm(t.name)}|${norm(t.inputType)}|${form?.path ?? ''}|${norm(t.formMethod) || 'get'}|${page.path}`, label: page.label }
      break
    case 'submit_form': {
      // RULED 29 Nov 2026: a form with no field-set fingerprint (over 64 controls, or none read) is not learnable at all (a field the facts do not show would be covered)
      if (!t?.fieldSet) return undefined
      const kinds = [...new Set(targets.map((x) => `${norm(x.role)}:${norm(x.inputType)}:${norm(x.autocomplete)}:n${sha256Hex(norm(x.name)).slice(0, 12)}`))].sort() // the NAME of every field (hashed) is part of the shape too: an added or renamed field is a new shape
      // the form's action path AND the control that submits it (role + name): "Search" and "Close my account" on one form are two questions
      shape = { kind: 'form', key: `${form?.path ?? page.path}|${norm(t?.formMethod) || 'get'}|${norm(t?.role)}|${norm(t?.name)}`, fieldKinds: kinds, fieldSet: t.fieldSet, label: (form ?? page).label }
      break
    }
    default:
      return undefined
  }
  return { profileId: i.profileId, scheme: page.scheme as 'http' | 'https', site: i.site, actionClass: i.actionClass, shape, reason: i.reason }
}

export const learnedIdOf = (c: Pick<LearnCandidate, 'profileId' | 'scheme' | 'site' | 'actionClass' | 'shape'>): string =>
  `lrn_${sha256Hex(['v6', c.profileId, c.scheme, c.site, c.actionClass, c.shape.kind, c.shape.key].join('\u0000')).slice(0, 24)}`

/** Does the record's shape still cover this step (a new field kind or another field set = a new shape). */
function shapeCovers(rec: LearnShape, cur: LearnShape): boolean {
  if (rec.kind !== cur.kind || rec.key !== cur.key) return false
  if (rec.kind !== 'form') return true
  if (rec.fieldSet !== undefined && cur.fieldSet !== rec.fieldSet) return false
  const had = new Set(rec.fieldKinds ?? [])
  return (cur.fieldKinds ?? []).every((k) => had.has(k))
}

/**
 * The store of learned answers (table `learned_answers`, one row per record plus one settings row per profile). Never throws: a store that cannot be read answers "no record"
 * (fail closed: the question is asked). Managed policy (`learning.allowed` false) turns it off whatever the person's switch says; `learning.maxRecords` lowers the cap.
 */
export class LearnedAnswers {
  constructor(
    private readonly store: Store,
    private readonly now: () => number,
    private readonly managed?: () => { allowed?: boolean; maxRecords?: number } | undefined,
    private readonly onError?: (where: string, error: unknown) => void,
  ) {}

  private repo() {
    return this.store.repo<Row>('learned_answers')
  }

  private safe<T>(where: string, f: () => T, fallback: T): T {
    try {
      return f()
    } catch (error) {
      this.onError?.(where, error)
      return fallback
    }
  }

  managedOff(): boolean {
    return this.safe('learned.managed', () => this.managed?.()?.allowed === false, true)
  }

  cap(): number {
    const m = this.safe('learned.managed', () => this.managed?.()?.maxRecords, undefined)
    return Math.max(0, Math.min(LEARNED_MAX_RECORDS, m ?? LEARNED_MAX_RECORDS))
  }

  /** The person's switch "Learn from my answers" (on by default): the Rules page sets it for every profile (`*`); a profile's own row can only turn it off as well. */
  personEnabled(profileId: ProfileId): boolean {
    return this.safe('learned.settings', () => {
      for (const p of ['*', profileId]) {
        const row = this.repo().get(`settings_${sha256Hex(p).slice(0, 24)}`)
        if (row?.type === 'settings' && !row.enabled) return false
      }
      return true
    }, false)
  }

  enabled(profileId: ProfileId): boolean {
    return !this.managedOff() && this.personEnabled(profileId) && this.cap() > 0
  }

  setEnabled(profileId: ProfileId, enabled: boolean): void {
    this.safe('learned.settings', () => this.repo().put({ id: `settings_${sha256Hex(profileId).slice(0, 24)}`, type: 'settings', profileId, enabled, at: this.now() }), undefined)
  }

  list(profileId?: ProfileId): LearnedRecord[] {
    return this.safe('learned.list', () => this.repo().list().filter((r): r is LearnedRecord => r.type === 'record' && (profileId === undefined || r.profileId === profileId)), [])
      .sort((a, b) => (b.lastUsed ?? b.learnedAt) - (a.lastUsed ?? a.learnedAt))
  }

  get(id: string): LearnedRecord | undefined {
    return this.safe('learned.get', () => {
      const r = this.repo().get(id)
      return r?.type === 'record' ? r : undefined
    }, undefined)
  }

  /** The record that answers this question, if any. An expired record, or one whose form changed shape, is dropped (D5). Off = nothing is used. */
  lookup(c: LearnCandidate): LearnedRecord | undefined {
    if (isNeverLearn(c.actionClass) || !this.enabled(c.profileId)) return undefined
    const rec = this.get(learnedIdOf(c))
    if (!rec || rec.profileId !== c.profileId || rec.scheme !== c.scheme || rec.site !== c.site || rec.actionClass !== c.actionClass) return undefined
    if (this.now() - (rec.lastUsed ?? rec.learnedAt) > LEARNED_EXPIRY_MS) {
      this.forget(rec.id)
      return undefined
    }
    if (!shapeCovers(rec.shape, c.shape)) {
      this.forget(rec.id)
      return undefined
    }
    return rec
  }

  use(rec: LearnedRecord): void {
    this.safe('learned.use', () => this.repo().put({ ...rec, lastUsed: this.now(), uses: rec.uses + 1, at: this.now() }), undefined)
  }

  /** The person said yes to a learnable question: one record (a second yes refreshes it). Returns the record, or undefined when nothing was learned. */
  learn(c: LearnCandidate): LearnedRecord | undefined {
    if (isNeverLearn(c.actionClass) || !LEARNABLE_REASON.test(c.reason) || !this.enabled(c.profileId)) return undefined
    return this.safe('learned.learn', () => {
      const id = learnedIdOf(c)
      const t = this.now()
      const prev = this.get(id)
      const rec: LearnedRecord = { id, type: 'record', profileId: c.profileId, scheme: c.scheme, site: c.site, actionClass: c.actionClass, shape: c.shape, learnedAt: prev?.learnedAt ?? t, ...(prev?.lastUsed ? { lastUsed: prev.lastUsed } : {}), uses: prev?.uses ?? 0, at: t }
      const mine = this.list(c.profileId).filter((r) => r.id !== id)
      const cap = this.cap()
      // D6: at most `cap` records per profile: the least recently used go first
      for (const old of mine.slice(Math.max(0, cap - 1))) this.repo().delete(old.id)
      this.repo().put(rec)
      return rec
    }, undefined)
  }

  forget(id: string): void {
    this.safe('learned.forget', () => this.repo().delete(id), undefined)
  }

  /** The person answered No to the question a record answers: the record is gone (a No is never learned as a silent block). */
  forgetCandidate(c: LearnCandidate): void {
    this.forget(learnedIdOf(c))
  }

  forgetAll(profileId: ProfileId): number {
    const all = this.list(profileId)
    for (const r of all) this.forget(r.id)
    return all.length
  }

  /** A site carried an integrity mark in a chat: every record of it (any profile, any scheme) is gone. */
  dropSite(site: string): void {
    if (!site) return
    for (const r of this.list()) if (r.site === site || site === '*') this.forget(r.id)
  }
}
