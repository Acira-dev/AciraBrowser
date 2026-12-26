// SPDX-License-Identifier: AGPL-3.0-only
// Turns what the page script reports (and the browser's navigation events) into recorded steps: validates and bounds every
// field, re-classifies each field with A's `classifyField` (the value is dropped for any password / card / one-time-code
// field, even if the page script missed it), merges repeated edits of one field, and drops the echoes a click causes.

import { classifyField } from '../../cdp/target-facts'
import { cleanText, safeUrl } from './sanitize'
import type { ClickTarget, FieldInfo, RecordedStep, Sensitivity, StepKind } from './types'

const KINDS = new Set(['click', 'check', 'type', 'select', 'upload', 'press', 'submit', 'doc'])
/** Same click/toggle repeated inside this window is an echo (a label click also clicks its control). */
const ECHO_MS = 300
/** A navigation this soon after a click/submit/Enter is that action's effect, not something the user did. */
const CAUSE_MS = 6000
const REDIRECT_MS = 1500

export function sensitivityOf(field: FieldInfo, hint?: unknown): Sensitivity | undefined {
  const c = classifyField({
    tag: field.tag,
    type: field.type,
    autocomplete: field.autocomplete,
    id: field.id,
    name: field.name,
    placeholder: field.placeholder,
    ariaLabel: field.ariaLabel,
    // the visible label counts as label text too: a field named only by its label must still be recognised
    labelsText: `${field.labelsText} ${field.label}`.trim(),
    roleAttr: field.role === 'textbox' || field.role === 'combobox' || field.role === 'spinbutton' ? field.role : '',
    isEditable: field.isEditable,
  })
  // payment and otp first: both are also "credential" in A's model but the hand-off wording differs
  if (c.isPaymentField) return 'payment'
  if (c.isOtpField) return 'otp'
  if (c.isCredentialField) return 'credential'
  return hint === 'payment' || hint === 'otp' || hint === 'credential' ? hint : undefined
}

function str(v: unknown, max: number): string {
  return cleanText(v, max)
}

function parseField(v: unknown): FieldInfo | undefined {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  return {
    tag: str(o.tag, 20).toLowerCase(),
    type: str(o.type, 20).toLowerCase(),
    role: str(o.role, 30).toLowerCase(),
    label: str(o.label, 80),
    autocomplete: str(o.autocomplete, 60).toLowerCase(),
    id: str(o.id, 60),
    name: str(o.name, 60),
    placeholder: str(o.placeholder, 80),
    ariaLabel: str(o.ariaLabel, 80),
    labelsText: str(o.labelsText, 120),
    isEditable: o.isEditable === true,
  }
}

const fieldKey = (f: FieldInfo): string => `${f.tag}|${f.type}|${f.id}|${f.name}|${f.label}`

export interface StepBuilderOptions {
  now: () => number
  startedAt: number
  maxSteps: number
  /** The page the user was on when recording started. */
  startUrl: string
}

export class StepBuilder {
  readonly steps: RecordedStep[] = []
  private seq = 0
  private currentUrl: string
  private lastAction?: { kind: 'click' | 'submit' | 'enter'; at: number }
  private lastEcho?: { key: string; at: number }
  private pendingTitle = new Map<string, string>()
  full = false

  constructor(private readonly o: StepBuilderOptions) {
    this.currentUrl = safeUrl(o.startUrl)
  }

  private push(step: Omit<RecordedStep, 'id' | 'at'>): RecordedStep | undefined {
    if (this.steps.length >= this.o.maxSteps) {
      this.full = true
      return undefined
    }
    const s: RecordedStep = { id: `s${++this.seq}`, at: Math.max(0, this.o.now() - this.o.startedAt), ...step }
    this.steps.push(s)
    return s
  }

  private echo(key: string): boolean {
    const now = this.o.now()
    const dup = !!this.lastEcho && this.lastEcho.key === key && now - this.lastEcho.at < ECHO_MS
    this.lastEcho = { key, at: now }
    return dup
  }

  /** One JSON message from the page script. Returns the step it produced or updated. Never throws. */
  fromPage(raw: string): RecordedStep | undefined {
    let m: Record<string, unknown>
    try {
      const v = JSON.parse(raw)
      if (!v || typeof v !== 'object') return undefined
      m = v as Record<string, unknown>
    } catch {
      return undefined
    }
    const k = typeof m.k === 'string' ? m.k : ''
    if (!KINDS.has(k)) return undefined
    const pageUrl = safeUrl(m.url)
    if (!pageUrl) return undefined // not an http(s) page
    this.currentUrl = pageUrl
    const now = this.o.now()

    if (k === 'doc') {
      const title = str(m.title, 80)
      if (!title) return undefined
      const nav = [...this.steps].reverse().find((s) => s.kind === 'navigate' && s.url === pageUrl)
      if (nav) nav.title = title
      else this.pendingTitle.set(pageUrl, title)
      return nav
    }

    if (k === 'click' || k === 'check') {
      const role = str(m.role, 30).toLowerCase()
      const name = str(m.name, 80)
      if (!role) return undefined
      if (this.echo(`${k}|${role}|${name}|${m.checked}`)) return undefined
      const target: ClickTarget = {
        role,
        name,
        tag: str(m.tag, 20).toLowerCase(),
        type: str(m.type, 20).toLowerCase(),
        submits: m.submits === true,
        ...(typeof m.href === 'string' && safeUrl(m.href) ? { href: safeUrl(m.href) } : {}),
        ...(typeof m.formAction === 'string' && safeUrl(m.formAction) ? { formAction: safeUrl(m.formAction) } : {}),
        ...(typeof m.formMethod === 'string' ? { formMethod: str(m.formMethod, 8).toLowerCase() } : {}),
        ...(typeof m.nth === 'number' && typeof m.of === 'number' && m.of > 1 && m.of < 1000 ? { nth: Math.floor(m.nth), of: Math.floor(m.of) } : {}),
      }
      this.lastAction = { kind: target.submits ? 'submit' : 'click', at: now }
      return this.push({ kind: k, pageUrl, target, ...(k === 'check' && typeof m.checked === 'boolean' ? { checked: m.checked } : {}) })
    }

    if (k === 'type' || k === 'select' || k === 'upload' || k === 'press') {
      const field = parseField(m.field)
      if (!field) return undefined
      if (k === 'press') {
        if (m.key !== 'Enter') return undefined
        this.lastAction = { kind: 'enter', at: now }
        return this.push({ kind: 'press', pageUrl, field, key: 'Enter' })
      }
      if (k === 'upload') return this.push({ kind: 'upload', pageUrl, field })
      if (k === 'select') return this.push({ kind: 'select', pageUrl, field, option: str(m.option, 80) })
      // type: the value exists only for fields no classifier flags
      const sensitive = sensitivityOf(field, m.sensitive)
      const value = sensitive ? undefined : typeof m.value === 'string' ? m.value.slice(0, 500) : undefined
      const last = this.steps[this.steps.length - 1]
      if (last && last.kind === 'type' && last.field && fieldKey(last.field) === fieldKey(field) && last.pageUrl === pageUrl) {
        // another edit of the same field: keep the final value as ONE step
        if (value !== undefined) last.value = value
        else delete last.value
        if (sensitive) last.sensitive = sensitive
        last.edits = (last.edits ?? 1) + 1
        return last
      }
      return this.push({ kind: 'type', pageUrl, field, ...(sensitive ? { sensitive } : {}), ...(value !== undefined ? { value } : {}), edits: 1 })
    }

    if (k === 'submit') {
      this.lastAction = { kind: 'enter', at: now }
      const action = typeof m.formAction === 'string' ? safeUrl(m.formAction) : ''
      return this.push({
        kind: 'submit',
        pageUrl,
        target: { role: 'form', name: '', tag: 'form', type: '', submits: true, ...(action ? { formAction: action } : {}), ...(typeof m.formMethod === 'string' ? { formMethod: str(m.formMethod, 8).toLowerCase() } : {}) },
      })
    }
    return undefined
  }

  /** The tab's main frame navigated (or a single-page app changed its route). */
  navigated(url: string, spa = false): RecordedStep | undefined {
    const dest = safeUrl(url)
    if (!dest) return undefined
    const now = this.o.now()
    const recent = this.lastAction && now - this.lastAction.at < CAUSE_MS ? this.lastAction.kind : undefined
    const cause: RecordedStep['cause'] = recent ?? (spa ? 'spa' : 'user')
    const last = this.steps[this.steps.length - 1]
    // redirects: several navigations in a row collapse into the last one
    if (last && last.kind === 'navigate' && now - this.o.startedAt - last.at < REDIRECT_MS && last.cause === cause) {
      last.url = dest
      this.currentUrl = dest
      return last
    }
    if (dest === this.currentUrl && cause === 'user' && this.steps.length > 0) return undefined // reload
    this.currentUrl = dest
    const title = this.pendingTitle.get(dest)
    this.pendingTitle.delete(dest)
    return this.push({ kind: 'navigate', pageUrl: dest, url: dest, cause, ...(title ? { title } : {}) })
  }

  /** The page the recording started on (the start URL of the skill). */
  startPage(): string {
    return safeUrl(this.o.startUrl)
  }

  kinds(): StepKind[] {
    return this.steps.map((s) => s.kind)
  }
}
