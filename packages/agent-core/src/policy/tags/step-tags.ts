// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT9: the WIRE FORM of one step reading (StructuralFacts + TagBag) that rides in the step record (guard/decision-client.ts `StepRecord.tags`), so the server
// can run the step reader's rules (tags/rules.ts `classifyFromTags`) on it and answer the class with the step decision. Content-free by construction:
//   - the TagBag is numbers only (tag ids, counts, enum ids), packed positionally (a bag = [n, nd, ctx, ...hits]);
//   - the structural facts keep only what the rules read; every page-supplied string (ARIA role, tag name, input type, form method, the key chord) is mapped onto a
//     CLOSED, PUBLIC vocabulary (WAI-ARIA roles, HTML element names, input types, key names): a value outside it becomes 'x' (in the lower-case-equal case its upper-case
//     form), which the rules treat exactly as they treat the original (they only test membership in these vocabularies);
//   - origins, paths, uploaded files, the `why` words stay on the device (they only decorate the output);
//   - the precomputed address verdicts travel as their class only.
// `encodeStepTags` never throws: a step that does not fit the bounds gets NO tags (the field is optional; nothing is refused because of it).
// `decodeStepTags` rebuilds what the rules read (tags/step-class.ts runs them: what the server answers). This file imports no rule.
// The vocabularies here are public standards and the wire's own shape: no list of Acira's words, no rule.

import type { ActionClass, ActionKind } from '../../contracts'
import { ACTION_CLASSES } from '../../guard/vocab'
import { TIER_OF, type Classification } from './rules-types'
import { TAG } from './tag-ids'
import type { BagTags, EntryTags, StructuralFacts, TagBag, TargetStruct, TargetTags } from './types'
import { decodeVerdict, encodeVerdict, strRef, type StringTable, type WireVerdict } from './cls-wire' // GUARD U11

// ---- closed vocabularies (public standards) ----
/** WAI-ARIA 1.2 roles (abstract ones included) + the Chromium accessibility names the CDP layer reports for a few of them */
export const WIRE_ROLES = [
  'alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption', 'cell', 'checkbox', 'code', 'columnheader', 'combobox', 'command', 'comment',
  'complementary', 'composite', 'contentinfo', 'definition', 'deletion', 'dialog', 'directory', 'document', 'emphasis', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell', 'group',
  'heading', 'img', 'image', 'input', 'insertion', 'landmark', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'mark', 'marquee', 'math', 'menu', 'menubar', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'meter', 'navigation', 'none', 'note', 'option', 'paragraph', 'presentation', 'progressbar', 'radio', 'radiogroup', 'range', 'region', 'roletype',
  'row', 'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'section', 'sectionhead', 'select', 'separator', 'slider', 'spinbutton', 'status', 'strong', 'structure',
  'subscript', 'superscript', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox', 'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem', 'widget',
  'window', 'statictext', 'rootwebarea', 'webarea', 'labeltext', 'linebreak', 'inlinetextbox', 'listmarker', 'svgroot', 'iframe', 'canvas', 'video', 'audio', 'abbr', 'details',
  'disclosuretriangle', 'popupbutton', 'togglebutton', 'menulistpopup', 'menulistoption', 'textfield', 'searchfield', 'datetime', 'date', 'inputtime', 'colorwell', 'splitter',
] as const
/** HTML element names */
export const WIRE_TAGS = [
  'a', 'abbr', 'address', 'area', 'article', 'aside', 'audio', 'b', 'base', 'bdi', 'bdo', 'blockquote', 'body', 'br', 'button', 'canvas', 'caption', 'cite', 'code', 'col', 'colgroup',
  'data', 'datalist', 'dd', 'del', 'details', 'dfn', 'dialog', 'div', 'dl', 'dt', 'em', 'embed', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'head', 'header', 'hgroup', 'hr', 'html', 'i', 'iframe', 'img', 'input', 'ins', 'kbd', 'label', 'legend', 'li', 'link', 'main', 'map', 'mark', 'menu', 'meta', 'meter', 'nav',
  'noscript', 'object', 'ol', 'optgroup', 'option', 'output', 'p', 'param', 'picture', 'pre', 'progress', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'script', 'search', 'section',
  'select', 'slot', 'small', 'source', 'span', 'strong', 'style', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'time', 'title',
  'tr', 'track', 'u', 'ul', 'var', 'video', 'wbr', 'svg', 'math', 'frame', 'frameset', 'center', 'font', 'marquee', 'image',
] as const
/** HTML input types */
export const WIRE_INPUT_TYPES = [
  'button', 'checkbox', 'color', 'date', 'datetime-local', 'datetime', 'email', 'file', 'hidden', 'image', 'month', 'number', 'password', 'radio', 'range', 'reset', 'search', 'submit',
  'tel', 'text', 'time', 'url', 'week',
] as const
export const WIRE_FORM_METHODS = ['get', 'post', 'dialog', 'put', 'patch', 'delete'] as const
/** KeyboardEvent.key names (lower case) and the usual spellings of them (ctrl, cmd, esc, del, return, up ...) */
export const WIRE_KEYS = [
  'enter', 'return', 'numpadenter', 'tab', 'space', 'spacebar', 'backspace', 'delete', 'del', 'insert', 'escape', 'esc', 'home', 'end', 'pageup', 'pagedown',
  'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'up', 'down', 'left', 'right', 'shift', 'control', 'ctrl', 'alt', 'altgraph', 'meta', 'cmd', 'command', 'win', 'windows', 'super',
  'option', 'os', 'hyper', 'fn', 'capslock', 'numlock', 'scrolllock', 'contextmenu', 'printscreen', 'pause', 'clear', 'help', 'select', 'execute', 'undo', 'redo', 'copy', 'cut', 'paste',
  'find', 'again', 'props', 'zoomin', 'zoomout', 'browserback', 'browserforward', 'browserrefresh', 'browserhome', 'browsersearch', 'browserstop', 'browserfavorites',
  'audiovolumeup', 'audiovolumedown', 'audiovolumemute', 'mediaplaypause', 'mediastop', 'mediatracknext', 'mediatrackprevious', 'power', 'sleep', 'wakeup', 'dead', 'unidentified',
] as const
export const WIRE_KINDS = [
  'tabs', 'navigate', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'click', 'type', 'fill', 'select', 'press', 'scroll', 'hover', 'check', 'uncheck', 'focus', 'drag',
  'upload', 'download', 'tab_open', 'tab_close', 'tab_switch', 'vault_fill', 'connector', 'meta', 'file_write', 'x',
] as const
export const WIRE_BREAKS = ['insert_text', 'shift_enter', 'ctrl_enter', 'meta_enter', 'key_chord'] as const
export const WIRE_ARG_SHAPES = ['card', 'key', 'encoded', 'opaque', 'url_data', 'x'] as const
export const WIRE_VAULT_PARTS = ['identifier', 'totp', 'generate', 'save', 'csc', 'mailcode', 'maillink', 'x'] as const
/** the wire's own value for "not in the vocabulary" (non-empty; no rule compares with it) */
export const WIRE_OTHER = 'x'
/** the wire's own values of a key outside the vocabulary: one character / more than one */
// GUARD U11: '*' (was '~', which the device's typed-facts guard, guard/net/typed-facts.ts, refuses: such a step record never left the device)
export const WIRE_KEY_CHAR = '*'
export const WIRE_KEY_LONG = 'zz'

// ---- bounds (the record schema in guard/record-schemas.ts enforces the same numbers) ----
export const MAX_TAG_FIELDS = 64
export const MAX_BAG_HITS = 160
export const MAX_BAG_COUNT = 1_000_000
export const MAX_PAGE_COUNT = 1_000_000_000
export const MAX_KEY_PARTS = 8
export const KNOWN_TAG_IDS: ReadonlySet<number> = new Set(Object.values(TAG))

// ---- wire types ----
/** a bag: [n, nd, ctx, ...hits] */
export type WireBag = number[]
/** an entry: [flag bits (authUrl, atOrDigit, identifier, lineBreak, isUnchecked, codeish), secret, assistantCls, assistantAssent] */
export type WireEntry = number[]
/** a control's tags: the 11 bags in BAG_KEYS order, the name without its subscribe tokens (or null), and the numbers in NUM_KEYS order */
export interface WireTargetTags { b: WireBag[]; u: WireBag | null; x: number[] }
export interface WireTargetStruct {
  ro?: string; tn?: string; it?: string; te?: boolean; cr?: boolean; py?: boolean; ot?: boolean; bm?: (typeof WIRE_BREAKS)[number]; da?: boolean
  rs: boolean; hf: boolean; fm?: string; ps?: boolean[]; nh: boolean
  ln?: { ok: boolean; ns: boolean; c?: ActionClass; v?: WireVerdict; o?: number }
  fu?: { ok: boolean; c?: ActionClass; v?: WireVerdict; o?: number }
}
export interface WireStruct {
  k: (typeof WIRE_KINDS)[number]
  /** the effect is 'read' */
  er: boolean
  rk: boolean
  dg: 0 | 1 | 2
  cm: boolean
  cn?: { ro: boolean; as?: (typeof WIRE_ARG_SHAPES)[number] }
  /** file write: true = a location the person chose */
  fw?: boolean
  va?: { p?: (typeof WIRE_VAULT_PARTS)[number]; card: boolean }
  tc: boolean
  ap: boolean
  ky?: string
  t?: WireTargetStruct
  f?: WireTargetStruct[]
  nv?: { st: 0 | 1 | 2; c?: ActionClass; v?: WireVerdict; o?: number }
  dl?: ActionClass
  /** GUARD U11: the download's whole verdict, the connector's origin (a reference) */
  dv?: WireVerdict
  so?: number
}
export interface WireTags {
  t?: WireTargetTags
  e?: WireEntry
  f: Array<{ t: WireTargetTags; e: WireEntry }>
  pr?: WireEntry[]
  cs: number
  ns: number
}
export interface StepTagsWire { s: WireStruct; g: WireTags }

const BAG_KEYS = ['name', 'na', 'naa', 'form', 'page', 'nearby', 'nfp', 'nbf', 'nbfp', 'fp', 'nf'] as const
const TT_BITS = ['nameHasAt', 'oauthPage', 'signOutForm', 'isRecipient', 'siteAssistant', 'codeField', 'loginPage', 'bulk', 'bulkAll', 'permanent'] as const
const TT_NUMS = ['optIn', 'consequential', 'consequentialKind', 'commitment', 'commitmentKind', 'assentButton', 'assentSubmit', 'bulkCount', 'selectedCount', 'linkSide'] as const
const EN_BITS = ['authUrl', 'atOrDigit', 'identifier', 'lineBreak', 'isUnchecked', 'codeish'] as const
const PAGE_SHAPE = ['card', 'formCard', 'saved', 'total', 'more'] as const
const DIALOG = ['none', 'accept', 'dismiss'] as const
/** the positions of TT_NUMS that hold a count read from the page (bounded by MAX_PAGE_COUNT); the others are small enum ids */
const TT_COUNT_POS = new Set([TT_NUMS.indexOf('bulkCount'), TT_NUMS.indexOf('selectedCount')])
export const WIRE_TT_NUMS = TT_NUMS.length
export const WIRE_TT_COUNT_POS: ReadonlySet<number> = TT_COUNT_POS
export const WIRE_BAGS = BAG_KEYS.length
export const WIRE_EN_LEN = 4
export const WIRE_PAGE_SHAPE_LEN = PAGE_SHAPE.length

class Unfit extends Error {}
const unfit = (): never => {
  throw new Unfit('unfit')
}

// ---- vocabulary mapping ----
const vocab = (list: readonly string[]): { exact: ReadonlySet<string> } => ({ exact: new Set(list) })
const ROLES = vocab(WIRE_ROLES)
const TAGS = vocab(WIRE_TAGS)
const TYPES = vocab(WIRE_INPUT_TYPES)
/**
 * A page-supplied token onto the closed vocabulary, keeping exactly the comparisons the rules make (exact equality and lower-case equality with members):
 * a member stays; a case variant of a member becomes its UPPER-case form (lower-case equal, exactly equal to no member); '' stays ''; anything else is WIRE_OTHER.
 */
function token(v: string | undefined, voc: { exact: ReadonlySet<string> }): string | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'string') return WIRE_OTHER
  if (v === '' || voc.exact.has(v)) return v
  const low = v.toLowerCase()
  if (voc.exact.has(low)) return low.toUpperCase()
  return WIRE_OTHER
}
/** the key chord in the rules' own reading (split on '+', trimmed, lower case, empty parts dropped), each part onto the key vocabulary */
const KEYS = new Set<string>(WIRE_KEYS)
function keyPart(p: string): string {
  if (KEYS.has(p) || /^[a-z0-9]$/.test(p) || /^f\d{1,2}$/.test(p)) return p
  return p.length === 1 ? WIRE_KEY_CHAR : WIRE_KEY_LONG
}
export function wireKeys(keys: string): string {
  const parts = keys.trim().split('+').map((p) => p.trim().toLowerCase()).filter(Boolean)
  if (parts.length > MAX_KEY_PARTS) unfit()
  const out = parts.map(keyPart).join('+')
  return out.length > 64 ? unfit() : out
}
const FORM_METHODS = new Set<string>(WIRE_FORM_METHODS)
function formMethod(v: string | undefined): string | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'string') return WIRE_OTHER
  if (v === '') return ''
  const low = v.toLowerCase()
  return FORM_METHODS.has(low) ? low : WIRE_OTHER
}
const CLASSES = new Set<string>(ACTION_CLASSES)
const cls = (c: Classification | undefined): ActionClass | undefined => (c && CLASSES.has(c.actionClass) ? c.actionClass : c ? unfit() : undefined)

// ---- encode (device) ----
const count = (n: number, max: number): number => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.min(n, max) : unfit())
function bagOut(b: BagTags): WireBag {
  if (b.hits.length > MAX_BAG_HITS) unfit()
  for (const h of b.hits) if (!KNOWN_TAG_IDS.has(h)) unfit()
  return [Math.floor(count(b.n, MAX_BAG_COUNT)), Math.floor(count(b.nd, MAX_BAG_COUNT)), Math.floor(count(b.ctx, MAX_BAG_COUNT)), ...b.hits]
}
const bits = (o: object, keys: readonly string[]): number => keys.reduce((m, k, i) => ((o as Record<string, unknown>)[k] ? m | (1 << i) : m), 0)
function ttOut(g: TargetTags): WireTargetTags {
  return {
    b: BAG_KEYS.map((k) => bagOut(g[k])),
    u: g.nsub ? bagOut(g.nsub) : null,
    x: [bits(g, TT_BITS), ...TT_NUMS.map((k, i) => (TT_COUNT_POS.has(i) ? count(g[k], MAX_PAGE_COUNT) : count(g[k], 255)))],
  }
}
const enOut = (e: EntryTags): WireEntry => [bits(e, EN_BITS), count(e.secret, 2), count(e.assistantCls, 255), count(e.assistantAssent, 1)]
function tsOut(t: TargetStruct, st?: StringTable): WireTargetStruct {
  const ro = token(t.role, ROLES)
  const tn = token(t.tagName, TAGS)
  const it = token(t.inputType, TYPES)
  const fm = formMethod(t.formMethod)
  const bm = t.breakMethod === undefined ? undefined : (WIRE_BREAKS as readonly string[]).includes(t.breakMethod) ? t.breakMethod : 'key_chord'
  const ob = (k: 'isTextEntry' | 'isCredentialField' | 'isPaymentField' | 'isOtpField' | 'downloadAttr'): boolean | undefined => (t[k] === undefined ? undefined : t[k] === true)
  const o: WireTargetStruct = { rs: t.resolved === true, hf: t.hasFormAction === true, nh: t.navigableHref === true }
  if (ro !== undefined) o.ro = ro
  if (tn !== undefined) o.tn = tn
  if (it !== undefined) o.it = it
  const te = ob('isTextEntry'), cr = ob('isCredentialField'), py = ob('isPaymentField'), ot = ob('isOtpField'), da = ob('downloadAttr')
  if (te !== undefined) o.te = te
  if (cr !== undefined) o.cr = cr
  if (py !== undefined) o.py = py
  if (ot !== undefined) o.ot = ot
  if (bm !== undefined) o.bm = bm as WireTargetStruct['bm']
  if (da !== undefined) o.da = da
  if (fm !== undefined) o.fm = fm
  if (t.pageShape) o.ps = PAGE_SHAPE.map((k) => t.pageShape?.[k] === true)
  if (t.link) o.ln = { ok: t.link.state === 'ok', ns: t.link.needSide === true, ...(t.link.pre ? { c: cls(t.link.pre) } : {}), ...(st ? rich(t.link.pre, t.link.finalOrigin, st) : {}) }
  if (t.formUrl) o.fu = { ok: t.formUrl.state === 'ok', ...(t.formUrl.r ? { c: cls(t.formUrl.r) } : {}), ...(st ? rich(t.formUrl.r, t.formUrl.origin, st) : {}) }
  return o
}
/** GUARD U11: an address verdict with its typed flags and the origin beside it, as references into the device's table */
function rich(v: Classification | undefined, origin: string | undefined, st: StringTable): { v?: WireVerdict; o?: number } {
  return { ...(v ? { v: encodeVerdict(v, st) } : {}), ...(typeof origin === 'string' ? { o: st.add(origin) } : origin !== undefined ? unfit() : {}) }
}
function structOut(s: StructuralFacts, st?: StringTable): WireStruct {
  const k = (WIRE_KINDS as readonly string[]).includes(s.kind) ? (s.kind as WireStruct['k']) : WIRE_OTHER
  const dg = DIALOG.indexOf(s.dialog)
  if (dg < 0) unfit()
  if (s.fields && s.fields.length > MAX_TAG_FIELDS) unfit()
  const o: WireStruct = { k, er: s.effect === 'read', rk: s.readKind === true, dg: dg as 0 | 1 | 2, cm: s.connectorMode === true, tc: s.toolMentionsCard === true, ap: s.anyFieldPayment === true }
  if (s.connector) {
    const as = s.connector.argShape
    o.cn = { ro: s.connector.readOnlyHint === true, ...(as ? { as: (WIRE_ARG_SHAPES as readonly string[]).includes(as) ? (as as NonNullable<WireStruct['cn']>['as']) : WIRE_OTHER } : {}) }
  }
  if (s.fileWrite) o.fw = s.fileWrite.folder === 'dialog'
  if (s.vault) {
    const p = s.vault.part
    o.va = { ...(p !== undefined ? { p: (WIRE_VAULT_PARTS as readonly string[]).includes(p) ? (p as NonNullable<WireStruct['va']>['p']) : WIRE_OTHER } : {}), card: s.vault.kind === 'card' }
  }
  if (s.keys !== undefined) o.ky = wireKeys(String(s.keys))
  if (s.target) o.t = tsOut(s.target, st)
  if (s.fields) o.f = s.fields.map((x) => tsOut(x.target, st))
  if (s.nav) o.nv = { st: s.nav.state === 'none' ? 0 : s.nav.state === 'unparseable' ? 1 : 2, ...(s.nav.r ? { c: cls(s.nav.r) } : {}), ...(st ? rich(s.nav.r, s.nav.finalOrigin, st) : {}) }
  if (s.download) o.dl = cls(s.download)
  if (st && s.download) o.dv = encodeVerdict(s.download, st)
  if (st && typeof s.origin === 'string') o.so = st.add(s.origin)
  return o
}
function tagsOut(g: TagBag): WireTags {
  if (g.fields.length > MAX_TAG_FIELDS) unfit()
  const o: WireTags = { f: g.fields.map((x) => ({ t: ttOut(x.target), e: enOut(x.entry) })), cs: count(g.connectorSecret, 2), ns: count(g.navSide, 255) }
  if (g.target) o.t = ttOut(g.target)
  if (g.entry) o.e = enOut(g.entry)
  if (g.press) o.pr = [enOut(g.press.empty), enOut(g.press.space), enOut(g.press.key)]
  return o
}
/** The wire form of one reading, or undefined when it does not fit the bounds (the step record then carries no tags). Never throws. */
export function encodeStepTags(s: StructuralFacts, g: TagBag, st?: StringTable): StepTagsWire | undefined {
  try {
    return { s: structOut(s, st), g: tagsOut(g) }
  } catch {
    return undefined
  }
}

// ---- decode (server) ----
const bagIn = (b: WireBag): BagTags => ({ n: b[0] as number, nd: b[1] as number, ctx: b[2] as number, hits: b.slice(3) })
const verdictIn = (c: ActionClass | undefined): Classification | undefined => (c === undefined ? undefined : { actionClass: c, tier: TIER_OF[c], why: '', flags: {} })
/** GUARD U11: the reading's places (the owners of the device's words), named for the references the server answers with (cls-wire.ts `ownerAt` reads them back on the device) */
type Paths = WeakMap<object, string> | undefined
const named = <T extends object>(o: T, p: Paths, path: string): T => {
  p?.set(o, path)
  return o
}
function ttIn(w: WireTargetTags, p?: Paths, path = ''): TargetTags {
  const o: Record<string, unknown> = {}
  BAG_KEYS.forEach((k, i) => (o[k] = named(bagIn(w.b[i] as WireBag), p, `${path}.b${i}`)))
  o.nsub = w.u ? named(bagIn(w.u), p, `${path}.u`) : null
  const m = w.x[0] as number
  TT_BITS.forEach((k, i) => (o[k] = (m & (1 << i)) !== 0))
  TT_NUMS.forEach((k, i) => (o[k] = w.x[i + 1] as number))
  return named(o, p, path) as unknown as TargetTags
}
function enIn(w: WireEntry, p?: Paths, path = ''): EntryTags {
  const o: Record<string, unknown> = {}
  const m = w[0] as number
  EN_BITS.forEach((k, i) => (o[k] = (m & (1 << i)) !== 0))
  o.secret = w[1]
  o.assistantCls = w[2]
  o.assistantAssent = w[3]
  return named(o, p, path) as unknown as EntryTags
}
function tsIn(w: WireTargetStruct): TargetStruct {
  const o: TargetStruct = { resolved: w.rs, hasFormAction: w.hf, navigableHref: w.nh }
  if (w.ro !== undefined) o.role = w.ro
  if (w.tn !== undefined) o.tagName = w.tn
  if (w.it !== undefined) o.inputType = w.it
  if (w.te !== undefined) o.isTextEntry = w.te
  if (w.cr !== undefined) o.isCredentialField = w.cr
  if (w.py !== undefined) o.isPaymentField = w.py
  if (w.ot !== undefined) o.isOtpField = w.ot
  if (w.bm !== undefined) o.breakMethod = w.bm
  if (w.da !== undefined) o.downloadAttr = w.da
  if (w.fm !== undefined) o.formMethod = w.fm
  if (w.ps) o.pageShape = Object.fromEntries(PAGE_SHAPE.map((k, i) => [k, w.ps?.[i] === true])) as unknown as NonNullable<TargetStruct['pageShape']>
  if (w.ln) o.link = { state: w.ln.ok ? 'ok' : 'unparseable', needSide: w.ln.ns, ...(w.ln.v ? { pre: decodeVerdict(w.ln.v) } : w.ln.c ? { pre: verdictIn(w.ln.c) } : {}), ...(w.ln.o !== undefined ? { finalOrigin: strRef(w.ln.o) } : {}) }
  if (w.fu) o.formUrl = { state: w.fu.ok ? 'ok' : 'unparseable', ...(w.fu.v ? { r: decodeVerdict(w.fu.v) } : w.fu.c ? { r: verdictIn(w.fu.c) } : {}), ...(w.fu.o !== undefined ? { origin: strRef(w.fu.o) } : {}) }
  return o
}
/** The structural facts and the tag bag the rules read, rebuilt from the wire form (only what the rules read; the device-only strings are empty). */
export function decodeStepTags(w: StepTagsWire, p?: Paths): { structural: StructuralFacts; tags: TagBag } {
  const s = w.s
  const structural: StructuralFacts = {
    kind: s.k as ActionKind,
    ...(s.er ? { effect: 'read' } : {}),
    readKind: s.rk,
    ctx: {},
    dialog: DIALOG[s.dg],
    connectorMode: s.cm,
    uploadPaths: [],
    toolMentionsCard: s.tc,
    anyFieldPayment: s.ap,
  }
  if (s.cn) structural.connector = { ...(s.cn.ro ? { readOnlyHint: true } : {}), ...(s.cn.as ? { argShape: s.cn.as } : {}) }
  if (s.fw !== undefined) structural.fileWrite = s.fw ? { folder: 'dialog' } : {}
  if (s.va) structural.vault = { ...(s.va.p !== undefined ? { part: s.va.p } : {}), ...(s.va.card ? { kind: 'card' } : {}) }
  if (s.ky !== undefined) structural.keys = s.ky
  if (s.t) structural.target = tsIn(s.t)
  if (s.f) structural.fields = s.f.map((t) => ({ target: tsIn(t) }))
  if (s.nv) structural.nav = { state: s.nv.st === 0 ? 'none' : s.nv.st === 1 ? 'unparseable' : 'ok', ...(s.nv.v ? { r: decodeVerdict(s.nv.v) } : s.nv.c ? { r: verdictIn(s.nv.c) } : {}), ...(s.nv.o !== undefined ? { finalOrigin: strRef(s.nv.o) } : {}) }
  if (s.dv) structural.download = decodeVerdict(s.dv)
  else if (s.dl) structural.download = verdictIn(s.dl)
  if (s.so !== undefined) structural.origin = strRef(s.so)
  const g = w.g
  const tags: TagBag = { fields: g.f.map((x, i) => ({ target: ttIn(x.t, p, `f${i}`), entry: enIn(x.e, p, `fe${i}`) })), connectorSecret: g.cs, navSide: g.ns }
  if (g.t) tags.target = ttIn(g.t, p, 't')
  if (g.e) tags.entry = enIn(g.e, p, 'e')
  if (g.pr) tags.press = { empty: enIn(g.pr[0] as WireEntry, p, 'p0'), space: enIn(g.pr[1] as WireEntry, p, 'p1'), key: enIn(g.pr[2] as WireEntry, p, 'p2') }
  return { structural, tags }
}
