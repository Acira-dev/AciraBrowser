// SPDX-License-Identifier: AGPL-3.0-only
// Test doubles for the vault fill: an in-memory page that answers the CDP commands vault-fill.cjs sends
// (focus, select, key, insertText, probe, frame/target discovery), a transport over it, and the REAL passwords
// service (desktop/passwords) with an in-memory key wrapper and a counting gate. Fixture secrets only.

import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const desktop = join(here, '..', '..', '..', '..', 'desktop')

export const SECRETS = {
  user: 'carol.fixture@example.test',
  password: 'Pw-FIXTURE-1f9a-zQ',
  card: '4242424242424242',
  cardGrouped: '4242 4242 4242 4242',
  holder: 'Fixture Holder',
}

export interface FakeField {
  id: number
  tag: string
  type: string
  ac: string
  /** '' = main frame; otherwise the frameId of the (OOPIF) frame holding it. */
  frame: string
  href: string
  value: string
  top?: boolean
  ro?: boolean
  dis?: boolean
  ml?: number
  ph?: string
  /** Hints a real hosted field carries instead of autocomplete="cc-*". */
  aria?: string
  nm?: string
  idAttr?: string
  label?: string
  dt?: string
  /** inputmode attribute and the form's action URL (the page's own form target). */
  im?: string
  fa?: string
  /** Does the field's form (or the page) hold a password input? Default: true when any password field is on the page. */
  fp?: boolean
  /** Backspace in this field while it is empty moves focus to the field with this id (split-code boxes). */
  jumpBack?: number
  /** Page behaviour: a bulk insertText is refused (paste blocked); the value is reformatted after every change (input masks). */
  blockBulk?: boolean
  format?: (raw: string) => string
  options?: Array<{ value: string; text: string }>
  selected?: string
}

export class FakePage {
  url = 'http://login.localhost:3000/'
  fields = new Map<number, FakeField>()
  oopifs = new Map<string, string>() // frameId -> url
  sessions = new Map<string, string>() // sessionId -> frameId
  detached: string[] = []
  focused: FakeField | null = null
  sent: Array<{ method: string; sid: string }> = []
  typed: Array<{ id: number; len: number }> = []
  /** Field ids that received a key press with text. */
  keys: number[] = []
  navigatedBeforeInsert = false
  /** What the sign-up check sees besides password fields: visible alerts and error wording. */
  alerts = 0
  errorText = false
  private n = 0
  /** Hook run before each insertText (tests use it to navigate mid-fill). */
  beforeInsert?: () => void | Promise<void>

  add(field: Partial<FakeField> & { id: number }): FakeField {
    const f: FakeField = {
      tag: 'input',
      type: 'text',
      ac: '',
      frame: '',
      href: this.url,
      value: '',
      top: undefined,
      ...field,
    }
    if (f.top === undefined) f.top = f.frame === ''
    this.fields.set(f.id, f)
    return f
  }

  field(id: number, sid: string): FakeField {
    const f = this.fields.get(id)
    if (!f) throw new Error('No node with given id')
    const want = f.frame === '' ? '' : [...this.sessions.entries()].find(([, frame]) => frame === f.frame)?.[0]
    if (sid !== (want ?? '__none__') && !(f.frame === '' && sid === '')) throw new Error('No node with given id')
    return f
  }

  async handle(method: string, params: any = {}, sid = ''): Promise<any> {
    this.sent.push({ method, sid })
    switch (method) {
      case 'Page.enable':
      case 'DOM.enable':
      case 'Runtime.releaseObject':
        return {}
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'TOP', loaderId: 'L1', url: this.url }, childFrames: [] } }
      case 'Target.getTargets':
        return { targetInfos: [...this.oopifs.entries()].map(([targetId, url]) => ({ targetId, type: 'iframe', url })) }
      case 'Target.attachToTarget': {
        if (!this.oopifs.has(params.targetId)) throw new Error('No target with given id')
        const sessionId = `S${++this.n}`
        this.sessions.set(sessionId, params.targetId)
        return { sessionId }
      }
      case 'Target.detachFromTarget':
        this.detached.push(params.sessionId)
        this.sessions.delete(params.sessionId)
        return {}
      case 'DOM.resolveNode':
        this.field(params.backendNodeId, sid)
        return { object: { objectId: `obj:${params.backendNodeId}` } }
      case 'DOM.focus':
        this.focused = this.field(params.backendNodeId, sid)
        return {}
      case 'Runtime.callFunctionOn': {
        const id = Number(String(params.objectId).split(':')[1])
        const f = this.field(id, sid)
        const fn: string = params.functionDeclaration
        if (fn.includes('conn:')) {
          return {
            result: {
              value: {
                conn: true,
                tag: f.tag,
                type: f.type,
                ac: f.ac,
                top: f.top,
                href: f.href,
                ro: Boolean(f.ro),
                dis: Boolean(f.dis),
                ml: f.ml ?? -1,
                ph: f.ph ?? '',
                vis: true,
                aria: f.aria ?? '',
                nm: f.nm ?? '',
                id: f.idAttr ?? '',
                title: '',
                label: f.label ?? '',
                dt: f.dt ?? '',
                im: f.im ?? '',
                fa: f.fa ?? '',
                fp: f.fp ?? [...this.fields.values()].some((x) => x.type === 'password'),
              },
            },
          }
        }
        if (fn.includes('/*len*/')) return { result: { value: f.value.length } }
        if (fn.includes('/*csc*/')) return { result: { value: { len: f.value.length, focused: this.focused === f } } }
        if (fn.includes('this.select()') || fn.includes('this.select)')) return { result: { value: true } }
        if (fn.includes('eqd')) {
          const want = String(params.arguments?.[0]?.value ?? '')
          const digits = (s: string) => s.replace(/\D/g, '')
          return {
            result: {
              value: {
                len: f.value.length,
                eq: f.value === want,
                eqd: digits(f.value) === digits(want) && digits(want).length > 0,
                eqi: f.value.trim().toLowerCase() === want.trim().toLowerCase(),
              },
            },
          }
        }
        if (fn.includes('selectedIndex')) {
          const want = params.arguments?.[0]?.value as { kind: string; n: number }
          const option = f.options?.find((o) => {
            const v = parseInt(o.value, 10)
            return want.kind === 'year' ? v === want.n || v === want.n % 100 : v === want.n
          })
          if (option) f.selected = option.value
          return { result: { value: Boolean(option) } }
        }
        throw new Error('unexpected function')
      }
      case 'Runtime.evaluate': {
        if (String(params.expression).includes('/*signup-state*/')) {
          const pw = [...this.fields.values()].filter((x) => x.type === 'password' && !x.dis)
          const np = pw.filter((x) => x.ac.includes('new-password')).length
          return { result: { value: { pw: pw.length, np: pw.some((x) => x.ac) ? np : pw.length >= 2 ? pw.length : 0, al: this.alerts, err: this.errorText } } }
        }
        // The save-after-sign-up check: how many visible password fields are left.
        const left = [...this.fields.values()].filter((x) => x.type === 'password' && !x.dis).length
        return { result: { value: left } }
      }
      case 'Input.dispatchKeyEvent':
        // Split-code pages move focus to the previous box when Backspace is pressed in an EMPTY one (found on a real page by the V2 e2e harness).
        if (params.key === 'Backspace' && params.type === 'rawKeyDown' && this.focused && this.focused.value === '' && this.focused.jumpBack !== undefined) this.focused = this.fields.get(this.focused.jumpBack) ?? this.focused
        else if (params.key === 'Backspace' && params.type === 'rawKeyDown' && this.focused) this.focused.value = ''
        else if (params.type === 'keyDown' && typeof params.text === 'string' && params.text.length === 1 && this.focused) {
          this.focused.value = this.focused.format ? this.focused.format(this.focused.value + params.text) : this.focused.value + params.text
          this.keys.push(this.focused.id)
        }
        return {}
      case 'Input.insertText': {
        await this.beforeInsert?.()
        if (!this.focused) throw new Error('nothing focused')
        const text = String(params.text)
        if (this.focused.blockBulk && text.length > 1) return {} // the page cancels the paste
        const raw = this.focused.value + text
        this.focused.value = this.focused.format ? this.focused.format(raw) : raw
        this.typed.push({ id: this.focused.id, len: text.length })
        return {}
      }
      default:
        throw new Error(`unexpected CDP method ${method}`)
    }
  }
}

/**
 * `agent: true` mimics F's transport with the agent's auto-attach on: every OOPIF already has a flattened session of the AGENT ("AG-<frameId>"), and a
 * handler registered for Target.attachedToTarget gets those sessions replayed (as cdp-transport.cjs does).
 */
export function makeTransport(page: FakePage, opts: { agent?: boolean } = {}) {
  const handlers = new Map<string, Set<(p: any, sid: string) => void>>()
  const released = { count: 0 }
  if (opts.agent) for (const frameId of page.oopifs.keys()) page.sessions.set(`AG-${frameId}`, frameId)
  return {
    released,
    send: (method: string, params?: any, sid?: string) => page.handle(method, params, sid ?? ''),
    on: (event: string, handler: (p: any, sid: string) => void) => {
      let set = handlers.get(event)
      if (!set) handlers.set(event, (set = new Set()))
      set.add(handler)
      if (opts.agent && event === 'Target.attachedToTarget') {
        for (const [frameId, url] of page.oopifs) queueMicrotask(() => handler({ sessionId: `AG-${frameId}`, targetInfo: { targetId: frameId, type: 'iframe', url } }, ''))
      }
      return () => set!.delete(handler)
    },
    epoch: () => 1,
    release: () => {
      released.count++
    },
    emit(event: string, params: any, sid = '') {
      for (const h of handlers.get(event) ?? []) h(params, sid)
    },
  }
}

/** The real passwords service with in-memory keys and a counting gate (no Electron, no Windows Hello). */
export function makePasswords(opts: { verify?: (reason: string) => Promise<{ ok: boolean; code?: string; message?: string }>; pickOpen?: () => Promise<string | null> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acira-vault-test-'))
  const { createPasswords } = require(join(desktop, 'passwords', 'passwords.cjs'))
  const { createGate } = require(join(desktop, 'passwords', 'gate.cjs'))
  const calls: string[] = []
  const details: Array<string | undefined> = []
  const verify = async (reason: string, options?: { detail?: string }) => {
    calls.push(reason)
    details.push(options?.detail)
    return opts.verify ? opts.verify(reason) : { ok: true, method: 'test' }
  }
  const passwords = createPasswords({
    // these tests are the agent filling from the vault, so the agent is ON; with it off the vault is the plain browser's and refuses every agent use (tests/agent-off-passwords.test.cjs)
    agentLayer: true,
    dir,
    keys: { available: () => true, wrap: (b: Buffer) => Buffer.from(b), unwrap: (b: Buffer) => Buffer.from(b) },
    gate: createGate({ verify }),
    clipboard: { writeText: async () => {}, readText: async () => '', clear: async () => {} },
    confirm: async () => true,
    pickOpen: opts.pickOpen ?? (async () => null),
    pickSave: async () => null,
    trash: async () => {},
  })
  return { passwords, dir, calls, details, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

export function loadVaultFill() {
  return require(join(desktop, 'agent', 'vault-fill.cjs')) as {
    createVaultFill: (opts: any) => any
    maskUsername: (u: string) => string
    formatExp: (part: string, info: any, month: number, year: number) => string
    FillError: new (...args: any[]) => Error
  }
}

export function loadPhoneServer() {
  return require(join(desktop, 'agent', 'phone-server.cjs')) as any
}
