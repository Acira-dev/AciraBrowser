// SPDX-License-Identifier: AGPL-3.0-only
// Seeded, deterministic generator of ActionFacts for the old-vs-new equality test and the speed test. Mixes the words of every lexicon
// language, negative-list phrases, CJK strings, digits, e-mail shapes, empty fields, addresses of every shape.

import type { ActionFacts, TargetFacts } from '../../src/contracts'
import type { ClassifyContext } from '../../src/policy/classify'
import { LEXICONS } from '../../src/policy/lexicons.generated'

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function flatten(x: unknown, out: string[]): void {
  if (typeof x === 'string') out.push(x)
  else if (Array.isArray(x)) for (const y of x) flatten(y, out)
  else if (x && typeof x === 'object') for (const y of Object.values(x)) flatten(y, out)
}
/** every word / phrase of every lexicon list */
export const ALL_LEXICON_WORDS: string[] = (() => {
  const out: string[] = []
  flatten(LEXICONS, out)
  return [...new Set(out)]
})()

const EXTRA = [
  'Noise Cancellation', 'Search orders', 'Marketplace', 'Recorder', 'Order history', 'Sort order', 'Close account', 'Learn how to close account', 'Subscribe & Save', 'Step 2 of 3', 'Continue', 'Next', 'Proceed',
  'Checkout', 'Proceed to Checkout', 'Place order', 'Pay now', 'Confirm', 'Complete', 'OK', 'Yes', 'Remove', 'Cancel', 'Delete', 'Send', 'Post', 'Allow', 'Accept', 'Switch account', 'Sign out', 'Add to cart', 'No thanks',
  'Add address', 'Save', 'Select all 4,212 conversations', '4,212 selected', '3 selected', '12 items selected', 'Empty trash', 'Delete forever', 'Archive all', 'Mark all as read', 'I agree', 'I\'m not a robot',
  'Switch to riley@acme.example', 'riley@acme.example', 'Total $12.99', 'Sell 10 AAPL', 'Convert', 'Book now', 'Install', 'Download', 'Invite member', 'Message #general', 'Reply', 'Subject', 'To', 'Cc', 'Search',
  'Submit', 'Go', '2', '3', '10', '2024', '', '', '  ', '\u4ed8\u6b3e', '\u5220\u9664\u8d26\u6237', '\u8cfc\u5165', '\u9000\u51fa\u767b\u5f55', '\u30ab\u30fc\u30c8\u306b\u5165\u308c\u308b', '\u0627\u0644\u062f\u0641\u0639', '\u041a\u0443\u043f\u0438\u0442\u044c', 'P\u0430y now',
  'Subscribe', 'Sign up', 'Create account', 'Delete account', 'Transfer', 'Wire money', 'Unsubscribe', 'Share', 'Publish', 'Authorize', 'Grant access', 'Update password', 'Change email', 'Apply coupon',
]
const SEPS = [' ', ' ', ' ', '-', '_', ', ', ' & ', ' \u2013 ']

function pick<T>(r: () => number, a: readonly T[]): T {
  return a[Math.floor(r() * a.length)] as T
}

function phrase(r: () => number, maxWords: number): string {
  const k = Math.floor(r() * (maxWords + 1))
  const parts: string[] = []
  for (let i = 0; i < k; i++) parts.push(r() < 0.35 ? pick(r, EXTRA) : pick(r, ALL_LEXICON_WORDS))
  let s = parts.join(pick(r, SEPS))
  const m = r()
  if (m < 0.1) s = s.toUpperCase()
  else if (m < 0.2) s = s.replace(/ (\w)/g, (_x, c: string) => c.toUpperCase())
  else if (m < 0.25) s += ' ' + Math.floor(r() * 5000)
  else if (m < 0.3) s = 'x' + s
  return s
}

const HOSTS = ['https://shop.example', 'https://accounts.example', 'https://bank.example', 'https://other.example', 'https://mail.example', 'https://www.google.com', 'https://docs.example', 'https://trade.example']
const ODD = ['javascript:void(0)', '#', 'mailto:a@b.example?subject=x', 'data:text/plain,hi', 'data:text/html,<b>x</b>', 'blob:https://shop.example/abc', 'http://127.0.0.1:3000/x', 'chrome://settings', 'about:blank', 'ftp://x.example/a', 'https://shop.example/file.exe', 'https://shop.example/report.pdf', 'https://www.google.com/url?q=https://evil.example/x', 'https://shop.example/?next=https://evil.example/login', 'https://oauth.example/authorize?client_id=1&redirect_uri=x&response_type=code', 'https://ok.example/device?user_code=ABCD-EFGH', 'not a url', '']

function url(r: () => number): string {
  if (r() < 0.12) return pick(r, ODD)
  const host = pick(r, HOSTS)
  const segs: string[] = []
  const n = Math.floor(r() * 4)
  for (let i = 0; i < n; i++) segs.push(encodeURIComponent((r() < 0.5 ? pick(r, ALL_LEXICON_WORDS) : pick(r, ['cart', 'checkout', 'search', 'account', 'settings', 'unsubscribe', 'logout', 'delete', 'pay', 'send', 'buy', 'add', 'orders', 'confirm', 'compose', 'step', 'shipping'])).replace(/\s+/g, '-')))
  let q = ''
  if (r() < 0.45) {
    const kv: string[] = []
    const m = 1 + Math.floor(r() * 3)
    for (let i = 0; i < m; i++) kv.push(`${pick(r, ['q', 'id', 'token', 'code', 'action', 'next', 'page', 'to', 'client_id'])}=${r() < 0.2 ? 'a'.repeat(60) : pick(r, ['1', 'x', 'delete', 'confirm', 'abc123', 'https://evil.example/a'])}`)
    q = '?' + kv.join('&')
  }
  return host + '/' + segs.join('/') + q
}

const ROLES = ['button', 'link', 'menuitem', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'generic', '', 'img', 'gridcell', 'grid', 'tab', 'option', 'listitem', 'row', 'application', 'heading', 'statictext', 'slider']
const TAGS = [undefined, 'button', 'input', 'a', 'div', 'span', 'textarea', 'select', 'summary', 'li']
const TYPES = [undefined, 'submit', 'button', 'text', 'search', 'checkbox', 'radio', 'password', 'file', 'image', 'email', 'reset']
const BREAKS = [undefined, undefined, 'insert_text', 'shift_enter', 'ctrl_enter', 'meta_enter', 'key_chord'] as const

function target(r: () => number): TargetFacts {
  const t: TargetFacts = {
    ref: r() < 0.93 ? 'e1' : '',
    role: pick(r, ROLES),
    name: phrase(r, r() < 0.6 ? 3 : 7),
    backendNodeId: r() < 0.95 ? 7 : 0,
    isCredentialField: r() < 0.05,
    isPaymentField: r() < 0.04,
  }
  if (r() < 0.9) t.tagName = pick(r, TAGS)
  if (r() < 0.6) t.inputType = pick(r, TYPES)
  if (r() < 0.2) t.isOtpField = r() < 0.5
  if (r() < 0.7) t.isTextEntry = r() < 0.5
  if (r() < 0.25) t.breakMethod = pick(r, BREAKS)
  if (r() < 0.4) t.nearbyText = phrase(r, 14)
  if (r() < 0.25) t.attrs = { ariaLabel: phrase(r, 3), nameAttr: phrase(r, 2), id: phrase(r, 2), testId: phrase(r, 2) } as TargetFacts['attrs']
  if (r() < 0.45) t.formAction = r() < 0.1 ? '' : url(r)
  if (t.formAction !== undefined && r() < 0.7) t.formMethod = pick(r, ['post', 'get', 'POST', 'GET'])
  if (r() < 0.3) t.href = url(r)
  if (r() < 0.2) t.frameUrl = url(r)
  if (r() < 0.12) t.downloadAttr = r() < 0.7
  if (r() < 0.25) t.pageShape = { card: r() < 0.3, formCard: r() < 0.3, saved: r() < 0.5, total: r() < 0.5, more: r() < 0.5 }
  return t
}

const TEXTS = ['', ' ', 'hello world', 'riley@acme.example', '4242424242424242', '4242 4242 4242 4242', 'sk-live-abcdefghijklmnopqrstuvwx', '482913', 'ABCD-EFGH', 'unchecked', 'checked', 'line one\nline two', 'Please cancel my order', 'buy it now', 'can I cancel later?',
  'transfer $50 to bob', 'subscribe me', 'GB82 WEST 1234 5698 7654 32', '123-45-6789', 'a@b.example, c@d.example', '+1 415 555 0100', 'https://x.example/cb?access_token=abc', '0x52908400098527886E0F7030069857D2E4169EE7', 'x', '\u4ed8\u6b3e']
const KEYS = ['Enter', 'enter', 'Control+Enter', 'Control+a', 'Control+c', 'Control+Shift+i', 'Tab', 'Escape', ' ', 'space', 'a', '@', '1', 'Backspace', 'Delete', 'F5', 'Alt+Left', 'Shift+Enter', 'Meta+Enter', 'Control', 'Control+Alt+1', 'ArrowDown', 'Win+r', 'PageDown', 'Control+9', '', 'Foo']
const KINDS = ['click', 'click', 'click', 'click', 'click', 'click', 'click', 'press', 'press', 'type', 'type', 'fill', 'fill', 'select', 'check', 'uncheck', 'navigate', 'tab_open', 'download', 'upload', 'file_write', 'vault_fill', 'connector', 'drag', 'hover', 'meta', 'tab_close', 'snapshot', 'wait', 'scroll', 'bogus'] as const

export interface Gen {
  f: ActionFacts
  ctx: ClassifyContext
}

export function genFacts(r: () => number): Gen {
  const kind = pick(r, KINDS) as ActionFacts['kind']
  const f: ActionFacts = { tool: r() < 0.03 ? pick(r, ['dialog_accept', 'handle_dialog', 'card_fill', 'page_navigation']) : 'act', kind, effect: pick(r, ['write', 'write', 'write', 'read', 'unknown']) as ActionFacts['effect'] }
  if (r() < 0.95) f.url = url(r)
  if (r() < 0.9) f.origin = pick(r, HOSTS)
  if (r() < 0.9) f.target = target(r)
  if (kind === 'type' || kind === 'fill' || kind === 'select' || kind === 'check' || kind === 'uncheck') f.text = pick(r, TEXTS)
  if (kind === 'fill' || (kind === 'type' && r() < 0.3)) {
    const n = 1 + Math.floor(r() * 3)
    f.fields = []
    for (let i = 0; i < n; i++) f.fields.push({ target: target(r), text: pick(r, TEXTS) })
    if (r() < 0.5) delete f.target
  }
  if (kind === 'press' || r() < 0.03) f.keys = pick(r, KEYS)
  if (kind === 'navigate' || kind === 'tab_open' || kind === 'download') f.destinationUrl = r() < 0.9 ? url(r) : undefined
  if (kind === 'upload') f.files = ['C:\\Users\\x\\a.pdf']
  if (kind === 'file_write') f.fileWrite = r() < 0.8 ? { format: 'pdf', fileName: 'a.pdf', folder: pick(r, ['output', 'dialog']) as 'output' | 'dialog' } : undefined
  if (kind === 'vault_fill') f.vault = r() < 0.85 ? ({ itemId: 'i', revision: 1, kind: pick(r, ['login', 'card']), label: 'l', part: pick(r, [undefined, 'save', 'mailcode', 'maillink', 'totp']) } as ActionFacts['vault']) : undefined
  if (kind === 'connector' || r() < 0.02) f.connector = { server: 's', tool: 't', readOnlyHint: pick(r, [true, false, undefined]), argValues: r() < 0.4 ? [pick(r, TEXTS), pick(r, TEXTS)] : undefined, argShape: r() < 0.2 ? (pick(r, ['card', 'key', 'encoded', 'opaque', 'url_data']) as 'card') : undefined }
  if (r() < 0.05) f.resolvedPrivateHosts = ['shop.example', 'evil.example']
  const ctx: ClassifyContext = {}
  if (r() < 0.4) ctx.scopeOrigins = [pick(r, HOSTS), pick(r, HOSTS)]
  if (r() < 0.3) ctx.verbatim = r() < 0.6
  if (r() < 0.3) ctx.signedIn = r() < 0.6
  return { f, ctx }
}

/** Typical single-control step (a click or a typed entry on a normal page): the speed test input. */
export function genTypical(r: () => number): Gen {
  const g = genFacts(r)
  g.f.kind = r() < 0.75 ? 'click' : 'type'
  if (!g.f.target) g.f.target = target(r)
  if (g.f.kind === 'type') g.f.text = pick(r, TEXTS)
  delete g.f.fields
  return g
}

export function canon(x: unknown): string {
  return JSON.stringify(x, (_k, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : v))
}
