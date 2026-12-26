// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U11 (option (a), RULED 10 Dec 2026): the CONTENT-FREE form of a classification, both ways.
//   - device -> server: the device's own address verdicts inside a reading (StructuralFacts.nav.r, link.pre, formUrl.r, download) travel with their typed flags; every string the
//     device holds (an origin, a site, a host, a word) travels as an opaque REFERENCE into the device's own string table (`@acira.d<n>@`, the display-token form the records already use);
//   - server -> device: the class the server's step reader gave the reading travels back with the step answer (`StepVerdict.stepCls`) in the same form: enums, booleans, bounded
//     numbers, references to the device's strings and to the device's own matched words (`@acira.w<path>~<key>@`). The device puts its strings back (`hydrateClassification`) and gets
//     exactly the classification its own reader would have made (test/policy/u11-cls-equality.test.ts).
// No rule here: this file is the wire's shape and its closed vocabularies.

import type { ActionClass } from '../../contracts'
import { ACTION_CLASSES } from '../../guard/vocab'
import { ASSENT_KINDS, COMMITMENT_KINDS, CONSEQUENTIAL_KINDS, OPTIN_KINDS } from './tag-ids'
import { TIER_OF, type Classification, type ClassificationFlags } from './rules-types'
import type { DeviceOnlyWhy, StructuralFacts, TagBag } from './types'

/** the most strings one step may reference (origins, sites, hosts, words of the device's own address verdicts) */
export const MAX_STRINGS = 64
export const strRef = (n: number): string => `@acira.d${n}@`
export const STR_REF_RE = /@acira\.d(\d{1,6})@/g
export const WORD_REF_RE = /@acira\.w([a-z0-9.]{1,24})~([A-Za-z0-9_]{1,32})@/g
const STR_REF_ONE = /^@acira\.d(\d{1,6})@$/

/** the device's strings of one step (never sent): a reference is an index here */
export class StringTable {
  readonly list: string[] = []
  private idx = new Map<string, number>()
  add(s: string): number {
    const at = this.idx.get(s)
    if (at !== undefined) return at
    if (this.list.length >= MAX_STRINGS) throw new Error('unfit')
    this.list.push(s)
    this.idx.set(s, this.list.length - 1)
    return this.list.length - 1
  }
  ref(s: string): string {
    return strRef(this.add(s))
  }
}
/** the table index a string reference names, or undefined */
export function refIndex(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined
  const m = STR_REF_ONE.exec(s)
  return m ? Number(m[1]) : undefined
}

// ---- closed vocabularies ----
export const DATA_REASONS = ['long_query', 'email', 'secret', 'card', 'credentials', 'opaque_path', 'embedded_url', 'auth_code', 'taint', 'form_destination'] as const
export const SECRET_VALUES = ['card', 'key'] as const
export const CONTROL_KINDS = [...CONSEQUENTIAL_KINDS, ...COMMITMENT_KINDS] as const
/** the `why` codes of the device's own address verdicts (the part before ':'); any other `why` travels as a reference */
export const SUB_WHY_CODES: ReadonlySet<string> = new Set([
  'nav.in_scope', 'nav.new_origin', 'nav.data.embedded_url', 'nav.data.auth_code', 'nav.data.long_query', 'nav.data.card', 'nav.data.credentials', 'nav.data.secret', 'nav.data.email',
  'nav.data.opaque_path', 'nav.private_network', 'nav.private_network_resolved', 'nav.redirect', 'nav.mailto', 'nav.about_blank', 'nav.view_data', 'nav.view_blob', 'nav.view_blob_foreign',
  'link.download_attr', 'link.download', 'link.download.exec', 'download', 'download.exec', 'download.private_network', 'download.unknown_url', 'download.blob', 'download.unparseable',
])
const CLASSES = new Set<string>(ACTION_CLASSES)

// ---- device -> server: one address verdict ----
export interface WireVerdict {
  c: ActionClass
  /** why: a closed code; with `wr`, the code + ':' + the referenced text; `wr` alone: the whole why is the referenced text */
  w?: string
  /** the table place of the why's text part */
  wr?: number
  /** destinationOrigin (a reference index; -1 = the key is present without a value) */
  d?: number
  dr?: (typeof DATA_REASONS)[number]
  ex?: boolean
  es?: number
  rv?: number
}
const VERDICT_KEYS = new Set(['executable', 'destinationOrigin', 'dataReason', 'embeddedSite', 'redirectVia'])
const unfit = (): never => {
  throw new Error('unfit')
}
export function encodeVerdict(c: Classification, t: StringTable): WireVerdict {
  if (!c || !CLASSES.has(c.actionClass) || c.tier !== TIER_OF[c.actionClass]) unfit()
  const fl = c.flags ?? {}
  for (const k of Object.keys(fl)) if (!VERDICT_KEYS.has(k)) unfit()
  const why = typeof c.why === 'string' ? c.why : unfit()
  const at = why.indexOf(':')
  const code = at < 0 ? why : why.slice(0, at)
  const o: WireVerdict = { c: c.actionClass }
  if (SUB_WHY_CODES.has(code)) {
    o.w = code
    if (at >= 0) o.wr = t.add(why.slice(at + 1))
  } else o.wr = t.add(why)
  if ('destinationOrigin' in fl) o.d = typeof fl.destinationOrigin === 'string' ? t.add(fl.destinationOrigin) : fl.destinationOrigin === undefined ? -1 : unfit()
  if (fl.dataReason !== undefined) o.dr = (DATA_REASONS as readonly string[]).includes(fl.dataReason) ? (fl.dataReason as WireVerdict['dr']) : unfit()
  if (fl.executable !== undefined) o.ex = fl.executable === true ? true : fl.executable === false ? false : unfit()
  if (fl.embeddedSite !== undefined) o.es = typeof fl.embeddedSite === 'string' ? t.add(fl.embeddedSite) : unfit()
  if (fl.redirectVia !== undefined) o.rv = typeof fl.redirectVia === 'string' ? t.add(fl.redirectVia) : unfit()
  return o
}
/** server: the verdict with references in place of the device's strings */
export function decodeVerdict(w: WireVerdict): Classification {
  const flags: ClassificationFlags = {}
  if (w.ex !== undefined) flags.executable = w.ex
  if (w.d !== undefined) flags.destinationOrigin = w.d < 0 ? undefined : strRef(w.d)
  if (w.dr !== undefined) flags.dataReason = w.dr
  if (w.es !== undefined) flags.embeddedSite = strRef(w.es)
  if (w.rv !== undefined) flags.redirectVia = strRef(w.rv)
  const why = w.w !== undefined ? (w.wr !== undefined ? `${w.w}:${strRef(w.wr)}` : w.w) : w.wr !== undefined ? strRef(w.wr) : ''
  return { actionClass: w.c, tier: TIER_OF[w.c], why, flags }
}

// ---- server: the device's words as references (the rules' `DeviceOnlyWhy` on the server) ----
/** a DeviceOnlyWhy whose words are references to the owner's place in the reading (`decodeStepTags` names the places) */
export class RefWords {
  constructor(private paths: WeakMap<object, string>) {}
  word(owner: object | null | undefined, key: string | number): string {
    const p = owner ? this.paths.get(owner) : undefined
    return p === undefined ? '' : `@acira.w${p}~${String(key)}@`
  }
}

// ---- server -> device: the class of the reading, then hydrated on the device ----
/** the keys a classification may carry on the wire (taint is the device's own; uploadPaths travels as presence only) */
export const CLS_FLAG_KEYS = [
  'executable', 'highStakes', 'crossOriginForm', 'uploadPaths', 'keyChord', 'destinationOrigin', 'dataReason', 'checkoutStep', 'chatNewline', 'chordBreak', 'otpEntry', 'alsoClasses', 'cartAdd',
  'secretValue', 'optIn', 'assent', 'assentSubmit', 'bulk', 'permanent', 'deviceCode', 'assistant', 'redirectVia', 'embeddedSite', 'humanCheck', 'recipientEntry', 'kind',
] as const
/** the server's classification as it goes on the wire: uploadPaths as an empty list (presence), everything else as is (references are strings) */
export function clsToWire(c: Classification): Classification {
  const fl: ClassificationFlags = { ...c.flags }
  if (fl.uploadPaths !== undefined) fl.uploadPaths = []
  if (fl.alsoClasses) fl.alsoClasses = fl.alsoClasses.map(clsToWire)
  delete fl.taint
  for (const k of Object.keys(fl)) if ((fl as Record<string, unknown>)[k] === undefined && k !== 'destinationOrigin') delete (fl as Record<string, unknown>)[k]
  return { actionClass: c.actionClass, tier: c.tier, why: c.why, flags: fl }
}

/** what the device needs to put its strings back */
export interface HydrateCtx {
  table: readonly string[]
  structural: StructuralFacts
  tags: TagBag
  deviceOnly: DeviceOnlyWhy
}
const BAG_KEYS = ['name', 'na', 'naa', 'form', 'page', 'nearby', 'nfp', 'nbf', 'nbfp', 'fp', 'nf'] as const
/** the device's own object at a reading place (the same names `decodeStepTags` gives on the server) */
export function ownerAt(tags: TagBag, path: string): object | undefined {
  const [head, bag] = path.split('.') as [string, string | undefined]
  let o: Record<string, unknown> | undefined
  if (head === 't') o = tags.target as unknown as Record<string, unknown>
  else if (head === 'e') o = tags.entry as unknown as Record<string, unknown>
  else if (/^f\d+$/.test(head)) o = tags.fields[Number(head.slice(1))]?.target as unknown as Record<string, unknown>
  else if (/^fe\d+$/.test(head)) o = tags.fields[Number(head.slice(2))]?.entry as unknown as Record<string, unknown>
  else if (/^p[0-2]$/.test(head)) o = tags.press ? ([tags.press.empty, tags.press.space, tags.press.key][Number(head.slice(1))] as unknown as Record<string, unknown>) : undefined
  if (!o || bag === undefined) return o
  if (bag === 'u') return (o.nsub as object | null) ?? undefined
  const i = /^b\d+$/.test(bag) ? Number(bag.slice(1)) : -1
  const k = BAG_KEYS[i]
  return k ? (o[k] as object | undefined) : undefined
}
function unref(s: string, h: HydrateCtx): string {
  return s
    .replace(STR_REF_RE, (_m, n: string) => {
      const v = h.table[Number(n)]
      if (v === undefined) throw new Error('bad reference')
      return v
    })
    .replace(WORD_REF_RE, (_m, path: string, key: string) => h.deviceOnly.word(ownerAt(h.tags, path), /^\d+$/.test(key) ? Number(key) : key))
}
/** the key part of a key chord in the rules' own reading (device: the real key, the wire only carries its closed form) */
function lastKey(raw: string | undefined): string {
  const parts = (raw ?? '').trim().split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}
/** the `why` decorations that come from a page string the wire maps onto a closed form (an unknown step kind, a key outside the key vocabulary) */
function fixWhy(why: string, s: StructuralFacts): string {
  if (why === 'kind.x' && s.kind !== ('x' as string)) return `kind.${String(s.kind)}`
  const m = /^press\.(bare_chord|bare_key|key):/.exec(why)
  if (m) return `press.${m[1]}:${lastKey(s.keys).slice(0, m[1] === 'key' ? 20 : 12)}`
  return why
}
function hydrateFlags(fl: ClassificationFlags, h: HydrateCtx): ClassificationFlags {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fl)) {
    if (k === 'uploadPaths') out[k] = [...h.structural.uploadPaths]
    else if (k === 'alsoClasses') out[k] = (v as Classification[]).map((c) => hydrateClassification(c, h))
    else if (typeof v === 'string') out[k] = unref(v, h)
    else if (v && typeof v === 'object') out[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([a, b]) => [a, typeof b === 'string' ? unref(b, h) : b]))
    else out[k] = v
  }
  return out as ClassificationFlags
}
/** DEVICE: the server's classification of this step's reading with the device's own strings and words put back (throws on a reference the device never made) */
export function hydrateClassification(c: Classification, h: HydrateCtx): Classification {
  return { actionClass: c.actionClass, tier: c.tier, why: fixWhy(unref(c.why, h), h.structural), flags: hydrateFlags(c.flags, h) }
}
/** the vocabularies a classification's enum flags may hold on the wire */
export const CLS_ENUMS = { dataReason: DATA_REASONS, secretValue: SECRET_VALUES, optIn: OPTIN_KINDS, assent: ASSENT_KINDS, kind: CONTROL_KINDS } as const
