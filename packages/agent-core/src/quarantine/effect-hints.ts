// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B: the COLLECTION half of quarantine/effect-guard.ts (moved here unchanged, re-exported there): the pre-flight hint of an input target (probe + listener census -> a closed enum), the
// "a write is already held" readings that stop typing on top of it, and what a guarded input turned out to send, read as the action class it amounts to (the plan row / the decision client then
// decides it). No decision: the editor-own-save release and the reusable-yes classes stay in effect-guard.ts.

import type { ActionClass, ActionKind, EffectFacts, EffectHint, TrialEffectClass, TrialRawFacts } from '../contracts'
import type { EgressVerdict } from './gate'
import { etldPlusOne } from '../runtime/util'

/** What the page-side probe (cdp/effect-facts.ts) reads from the target. Attribute ids and counts only. */
export interface EffectProbe {
  tag: string
  type: string
  role: string
  inputMode: string
  maxLength: number
  /** pattern / type say digits only ([0-9]*, \d, type=number|tel). */
  numeric: boolean
  autocomplete: string[]
  contentEditable: boolean
  /** A known live / collaborative editor around the target ('prosemirror', 'quill', 'slate', 'lexical', 'codemirror', 'monaco', 'docs', 'ckeditor', 'tiptap'). */
  liveEditor: string | null
  /** The target paints into a canvas, or is a frame / plugin element: what it does cannot be read. */
  canvas: boolean
  frameElement: boolean
  inShadow: boolean
  inFrame: boolean
  /** Inline on* handler attribute names on the target, its ancestors (<= 4) and its form ('oninput', 'onchange' ...). */
  inline: string[]
  /** An inline handler's own source calls submit() / requestSubmit() / form.submit (page script, not page text). */
  inlineSubmit: boolean
  /** Single-character boxes in the target's group (an OTP / PIN / code split into boxes), the target included; 0 = not a group. */
  group: number
  groupIndex: number
  form: null | { fields: number; textFields: number; hasSubmit: boolean; method: string; actionSite: string }
  /** WS1: the target is a recipient / token box (its own label says To / Cc / Bcc / Recipients / Invite ...) that belongs to no form: Enter, Tab or a comma there commits the typed address as a chip. */
  recipient?: boolean
  /** For a key press: an editable element has focus. */
  focusedEditable: boolean
  /** Stable identity: form id/name/action + group, else the element's id / name. */
  control: string
}

/** Event types the listener census reads (DOMDebugger.getEventListeners), by where they sit. */
export interface ListenerCensus {
  target: string[]
  ancestors: string[]
  form: string[]
  /** document, window, <body>, <html> and a framework root (#root, #app, #__next ...): delegated handlers. */
  root: string[]
  /** SEC-L2a2 (5a): a typing / leaving handler of the target, its ancestors or its form calls a timer or a debounce (setTimeout, debounce, throttle ...): what it sends may leave AFTER the short settle window. */
  timers?: boolean
}

export const GUARD_KINDS: ReadonlySet<ActionKind> = new Set<ActionKind>(['type', 'fill', 'select', 'check', 'uncheck', 'press', 'drag'])
/** Kinds guarded only when the pre-flight found something (a hover / focus handler). */
export const HINTED_KINDS: ReadonlySet<ActionKind> = new Set<ActionKind>(['hover', 'focus'])

const TYPING = new Set(['input', 'beforeinput', 'keyup', 'keydown', 'keypress', 'change', 'paste', 'compositionend'])
const CHOOSING = new Set(['change', 'input', 'click'])
const LEAVING = new Set(['blur', 'focusout'])
const POINTING = new Set(['mouseover', 'mouseenter', 'pointerenter', 'pointerover', 'focus', 'focusin'])
const DRAGGING = new Set(['drop', 'dragend', 'dragover', 'pointerup', 'mouseup', 'sortupdate'])
const KEYS = new Set(['keydown', 'keyup', 'keypress'])

const RANK: Record<EffectHint, number> = { none: 0, unknown: 1, may_send: 2, live: 3, may_submit: 4 }

const has = (list: readonly string[], set: ReadonlySet<string>): string | undefined => list.find((t) => set.has(t))

/** The pre-flight result for one target. `probe` undefined = the probe failed (unknown, not inspectable). */
export function effectHintOf(kind: ActionKind, key: string | undefined, probe: EffectProbe | undefined, listeners: ListenerCensus | undefined): EffectFacts {
  if (!probe) return { hint: 'unknown', reasons: ['probe_failed'], inspectable: false, control: '' }
  const reasons: string[] = []
  let hint: EffectHint = 'none'
  const raise = (h: EffectHint, why: string): void => {
    if (!reasons.includes(why)) reasons.push(why)
    if (RANK[h] > RANK[hint]) hint = h
  }
  const L: ListenerCensus = listeners ?? { target: [], ancestors: [], form: [], root: [] }
  if (!listeners) raise('unknown', 'listeners_unavailable')
  const inspectable = !probe.canvas && !probe.frameElement
  if (probe.canvas) raise('unknown', 'canvas')
  if (probe.frameElement) raise('unknown', 'frame_element')
  if (probe.inShadow) reasons.push('shadow_root')
  if (probe.inFrame) reasons.push('in_frame')
  const inline = (names: readonly string[]): string | undefined => probe.inline.find((n) => names.includes(n))
  const k = (key ?? '').trim().toLowerCase()
  const isEnter = k === 'enter' || k === 'return' || k === 'numpadenter'
  const lastPart = k.split('+').pop() ?? ''

  // WS1: committing a token in a recipient box (Enter, Tab, a comma) is input: the chip is made on the page, nothing is sent. The send is the Send control, which keeps its own floor.
  const tokenCommit = kind === 'press' && probe.recipient === true && !probe.form && (isEnter || k === 'tab' || lastPart === ',')
  if (tokenCommit) {
    reasons.push('recipient_token_commit')
  } else if (kind === 'type' || kind === 'fill' || (kind === 'press' && probe.focusedEditable && !isEnter && lastPart.length === 1)) {
    if (probe.group >= 4) raise('may_submit', 'code_group')
    else if (probe.maxLength >= 4 && probe.maxLength <= 8 && probe.numeric) raise('may_submit', 'fixed_length_code')
    if (probe.autocomplete.includes('one-time-code')) raise('may_submit', 'otp_autocomplete')
    if (probe.liveEditor) raise('live', `live_editor:${probe.liveEditor}`)
    const t = has(L.target, TYPING) ?? has(L.ancestors, TYPING) ?? has(L.form, TYPING)
    if (t) raise('may_send', `listener:${t}`)
    const blur = has(L.target, LEAVING)
    if (blur) raise('may_send', `listener:${blur}`)
    const il = inline(['oninput', 'onkeyup', 'onkeydown', 'onkeypress', 'onchange', 'onpaste', 'onblur'])
    if (il) raise(probe.inlineSubmit ? 'may_submit' : 'may_send', `inline_${il}`)
    if (probe.contentEditable && !probe.liveEditor && t) raise('live', 'contenteditable_listener')
    const r = has(L.root, TYPING)
    if (r) raise('unknown', `delegated:${r}`)
  } else if (kind === 'select' || kind === 'check' || kind === 'uncheck') {
    const t = has(L.target, CHOOSING) ?? has(L.ancestors, CHOOSING) ?? has(L.form, CHOOSING)
    if (t) raise('may_submit', `listener:${t}`)
    const il = inline(['onchange', 'oninput', 'onclick'])
    if (il) raise('may_submit', `inline_${il}`)
    if (probe.form && !probe.form.hasSubmit && probe.form.fields <= 3) raise('may_submit', 'form_without_submit')
    if (!probe.form && probe.role === 'switch') raise('may_submit', 'switch_no_form')
    const r = has(L.root, CHOOSING)
    if (r) raise('unknown', `delegated:${r}`)
  } else if (kind === 'press') {
    if (isEnter) {
      if (probe.form) raise('may_submit', probe.form.textFields <= 1 && !probe.form.hasSubmit ? 'enter_single_field_form' : 'enter_in_form')
      if (probe.contentEditable || probe.tag === 'textarea' || probe.liveEditor) raise('may_send', 'enter_in_composer')
      const t = has(L.target, KEYS) ?? has(L.ancestors, KEYS)
      if (t) raise('may_submit', `listener:${t}`)
      const r = has(L.root, KEYS)
      if (r) raise('unknown', `delegated:${r}`)
    } else if (!probe.focusedEditable) {
      // a bare key with no field focused: a page shortcut ("e" archives, "#" deletes) for all Acira knows
      raise('unknown', 'bare_key')
      const r = has(L.root, KEYS) ?? has(L.ancestors, KEYS)
      if (r) raise('may_submit', `shortcut_listener:${r}`)
    } else if (k === 'tab') {
      const blur = has(L.target, LEAVING)
      if (blur) raise('may_send', `listener:${blur}`)
    }
  } else if (kind === 'drag') {
    const t = has(L.target, DRAGGING) ?? has(L.ancestors, DRAGGING) ?? has(L.root, DRAGGING)
    raise(t ? 'may_submit' : 'unknown', t ? `drag_listener:${t}` : 'drag')
  } else if (kind === 'hover' || kind === 'focus') {
    const t = has(L.target, POINTING) ?? has(L.ancestors, POINTING)
    if (t) raise('may_send', `listener:${t}`)
    const il = inline(['onmouseover', 'onmouseenter', 'onfocus'])
    if (il) raise('may_send', `inline_${il}`)
  }
  // a handler that waits before it acts (an autosave behind a debounce) leaves after a short settle window: the dispatcher gives that control a longer one, once
  if (L.timers && hint !== 'none' && !reasons.includes('timer_handler')) reasons.unshift('timer_handler')
  if (!inspectable && hint === 'none') hint = 'unknown'
  return { hint, reasons: reasons.slice(0, 12), inspectable, control: probe.control, ...(probe.form?.actionSite ? { formSite: probe.form.actionSite } : {}) }
}

/** Combines the facts of several targets (a fields[] fill, a drag's two ends): the strictest hint, every reason. */
export function combineEffectFacts(list: readonly EffectFacts[]): EffectFacts | undefined {
  if (list.length === 0) return undefined
  let best = list[0]!
  for (const f of list) if (RANK[f.hint] > RANK[best.hint]) best = f
  return {
    hint: best.hint,
    reasons: [...new Set(list.flatMap((f) => f.reasons))].slice(0, 12),
    inspectable: list.every((f) => f.inspectable),
    control: list.map((f) => f.control).join('+').slice(0, 300),
    ...(best.formSite ? { formSite: best.formSite } : {}),
  }
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

/** While an input runs: the held set already contains a write or a navigation (then no more characters go in on top of it). */
export function writeHeld(raw: TrialRawFacts): boolean {
  return raw.requests.some((r) => r.state === 'held' && (!SAFE.has(r.method.toUpperCase()) || r.resourceType === 'mainFrame' || r.resourceType === 'subFrame' || r.resourceType === 'webSocket'))
}

/**
 * SHEETS2: writeHeld for a grid editor's typing step: an editor's own background save (a non-GET xhr / fetch / ping / other request to the page's own site) does not stop the typing of the block (the real
 * run's "Typing was stopped part-way" while the editor saved each row); the request stays held and is judged at the end of the step like any other. A navigation, a frame load, a socket, or any request
 * to another site still halts the input at once, exactly as before.
 */
export function writeHeldBeyondEditorSave(raw: TrialRawFacts, pageSite: string): boolean {
  return raw.requests.some((r) => {
    if (r.state !== 'held' || (SAFE.has(r.method.toUpperCase()) && r.resourceType !== 'mainFrame' && r.resourceType !== 'subFrame' && r.resourceType !== 'webSocket')) return false
    if (r.resourceType === 'mainFrame' || r.resourceType === 'subFrame' || r.resourceType === 'webSocket') return true
    const own = ['xhr', 'fetch', 'ping', 'other'].includes(r.resourceType) && pageSite !== '' && etldPlusOne(r.url) === pageSite
    return !own
  })
}

/** The reason id a grid editor's typing step carries (tools/grid.ts): the page was recognised as a spreadsheet editor by its cell-reference box and formula bar. */
export const GRID_EDITOR_REASON = 'grid_editor'

/** What a guarded input turned out to do. */
export type HeldEffect =
  | { kind: 'local' }
  | { kind: 'read' }
  /** Something may have left and Acira could not tell what (nothing held, but the observation was not clean). */
  | { kind: 'unverified' }
  | { kind: 'class'; actionClass: ActionClass; sites: string[]; background: boolean; effect: TrialEffectClass }

export function effectActionClass(effect: TrialEffectClass, crossSiteGetOnly: boolean): ActionClass {
  switch (effect) {
    case 'send':
      return 'send_message'
    case 'payment':
      return 'purchase'
    case 'delete':
      return 'delete'
    case 'auth':
    case 'account':
      return 'account_change'
    case 'read':
      return crossSiteGetOnly ? 'nav_with_data' : 'submit_form'
    default:
      return 'submit_form'
  }
}

export function heldEffectOf(v: Pick<EgressVerdict, 'facts' | 'heldEffects'> & { inert: boolean }): HeldEffect {
  const e = v.facts.egress
  const held = Math.max(0, e.held - (e.dropped_trackers ?? 0))
  if (v.inert) return held === 0 ? { kind: 'local' } : { kind: 'read' }
  if (held === 0 && v.heldEffects.length === 0) return { kind: 'unverified' }
  const sites = [...new Set(v.heldEffects.map((h) => etldPlusOne(`https://${h.host}/`)).filter((s): s is string => !!s))].sort()
  const getOnly = e.unsafe === 0 && e.graphql_mutations === 0 && !e.main_frame_nav
  const effect = e.effect_class
  return { kind: 'class', actionClass: effectActionClass(effect, getOnly && e.dest_cross_site > 0), sites, background: !e.main_frame_nav, effect }
}
