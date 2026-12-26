// SPDX-License-Identifier: AGPL-3.0-only
// Request semantics for the quarantine trial (WP-D): what a held request DOES, from the protocols themselves. HTTP method safety
// (RFC 9110) with method-override headers / parameters, GraphQL (operation type from the document, mutation over GET, persisted
// query hash only = operation unknown), JSON-RPC 2.0, a table of documented effect endpoints (Stripe, Gmail, Slack, Microsoft
// Graph, ...), a verb lexicon over path / operation names, and GET-with-side-effect hints. Pure, deterministic, no model.
// Every output is a number, boolean or closed-vocabulary string: nothing here returns page text to the UI.

import type { TrialEffectClass } from '../contracts'
// camelCase-aware whole-token words (target-lexicon's tokenize() lowercases BEFORE it splits camelCase, so it cannot split "sendMessage")
const words = (s: string): string[] =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 24)

// ---- method safety -------------------------------------------------------------------------------------------------------

export const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE'])
const KNOWN_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE', 'POST', 'PUT', 'PATCH', 'DELETE'])

export interface EffectiveMethod {
  method: string
  /** The override the request asked for ('' when none). */
  override: string
  /** Unsafe per RFC 9110 on either the wire method or the override. */
  unsafe: boolean
}

function headerOf(h: Record<string, string> | undefined, name: string): string {
  if (!h) return ''
  const want = name.toLowerCase()
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === want) return String(v)
  return ''
}

/** Wire method plus any method override (X-HTTP-Method-Override / X-Method-Override / X-HTTP-Method, `_method` in the query or a form body). */
export function effectiveMethod(r: { method: string; url: string; headers?: Record<string, string>; bodyText?: string }): EffectiveMethod {
  const method = String(r.method || 'GET').toUpperCase()
  let override = ''
  const fromHeader = headerOf(r.headers, 'x-http-method-override') || headerOf(r.headers, 'x-method-override') || headerOf(r.headers, 'x-http-method')
  if (fromHeader) override = fromHeader.toUpperCase()
  if (!override) {
    try {
      const q = new URL(r.url).searchParams.get('_method') ?? new URL(r.url).searchParams.get('x-http-method-override')
      if (q) override = q.toUpperCase()
    } catch {
      /* unparseable URL: no override signal */
    }
  }
  if (!override && r.bodyText && r.bodyText.length < 65_536) {
    const m = /(?:^|[&\s"{,])_method(?:"\s*:\s*"|=)([A-Za-z]+)/.exec(r.bodyText)
    if (m) override = m[1]!.toUpperCase()
  }
  if (override && !KNOWN_METHODS.has(override)) override = ''
  const unsafe = !SAFE_METHODS.has(method) || (override !== '' && !SAFE_METHODS.has(override))
  return { method: override && !SAFE_METHODS.has(override) ? override : method, override, unsafe }
}

// ---- GraphQL -------------------------------------------------------------------------------------------------------------

export interface GqlOp { type: 'query' | 'mutation' | 'subscription'; name?: string; rootFields: string[] }

export interface GqlInfo {
  isGraphql: boolean
  ops: GqlOp[]
  batch: boolean
  /** Only a persisted-query hash was sent: the operation type is unknown. */
  persistedOnly: boolean
  parseError: boolean
  /** A mutation document sent over GET / HEAD (a protocol violation, always suspicious). */
  getMutation: boolean
  /** Operations that will execute and are mutations (the selected one, or every one when the request does not pick). */
  mutations: number
  /** Operations the deterministic parser could not classify (persisted-only + unparseable). */
  unknownOps: number
}

const EMPTY_GQL: GqlInfo = { isGraphql: false, ops: [], batch: false, persistedOnly: false, parseError: false, getMutation: false, mutations: 0, unknownOps: 0 }

/** Parses the operations of one GraphQL document (comments and strings stripped; selection sets scanned to their root fields). */
export function parseGqlDocument(doc: string): { ops: GqlOp[]; ok: boolean } {
  const s = doc.replace(/"""[\s\S]*?"""/g, '""').replace(/"(?:[^"\\\n]|\\.)*"/g, '""').replace(/#[^\n]*/g, '')
  const ops: GqlOp[] = []
  let i = 0
  const n = s.length
  const ws = (): void => {
    while (i < n && /[\s,]/.test(s[i]!)) i++
  }
  const word = (): string => {
    const m = /^[_A-Za-z][_0-9A-Za-z]*/.exec(s.slice(i, i + 80))
    if (!m) return ''
    i += m[0].length
    return m[0]
  }
  const skipBalanced = (open: string, close: string): boolean => {
    if (s[i] !== open) return true
    let d = 0
    while (i < n) {
      const c = s[i]!
      if (c === open) d++
      else if (c === close) {
        d--
        if (d === 0) {
          i++
          return true
        }
      }
      i++
    }
    return false
  }
  const directives = (): boolean => {
    ws()
    while (s[i] === '@') {
      i++
      word()
      ws()
      if (s[i] === '(' && !skipBalanced('(', ')')) return false
      ws()
    }
    return true
  }
  const selectionRoots = (): string[] | null => {
    // at '{'
    const roots: string[] = []
    i++
    let depth = 1
    while (i < n && depth > 0) {
      ws()
      const c = s[i]
      if (c === '}') {
        depth--
        i++
        continue
      }
      if (c === '{') {
        if (!skipBalanced('{', '}')) return null
        continue
      }
      if (c === '.') {
        while (s[i] === '.') i++
        ws()
        if (/^on\b/.test(s.slice(i, i + 3))) {
          word()
          ws()
        }
        word()
        if (!directives()) return null
        ws()
        if (s[i] === '{' && !skipBalanced('{', '}')) return null
        continue
      }
      let name = word()
      if (!name) {
        i++
        continue
      }
      ws()
      if (s[i] === ':') {
        i++
        ws()
        name = word() || name
        ws()
      }
      if (roots.length < 8) roots.push(name)
      if (s[i] === '(' && !skipBalanced('(', ')')) return null
      if (!directives()) return null
      ws()
      if (s[i] === '{' && !skipBalanced('{', '}')) return null
    }
    return depth === 0 ? roots : null
  }
  while (i < n) {
    ws()
    if (i >= n) break
    if (s[i] === '{') {
      const roots = selectionRoots()
      if (!roots) return { ops, ok: false }
      ops.push({ type: 'query', rootFields: roots })
      continue
    }
    const kw = word()
    if (!kw) return { ops, ok: false }
    if (kw === 'fragment') {
      // fragment Name on Type { ... }
      while (i < n && s[i] !== '{') i++
      if (!skipBalanced('{', '}')) return { ops, ok: false }
      continue
    }
    if (kw !== 'query' && kw !== 'mutation' && kw !== 'subscription') return { ops, ok: false }
    ws()
    const name = /^[_A-Za-z]/.test(s[i] ?? '') ? word() : ''
    ws()
    if (s[i] === '(' && !skipBalanced('(', ')')) return { ops, ok: false }
    if (!directives()) return { ops, ok: false }
    ws()
    if (s[i] !== '{') return { ops, ok: false }
    const roots = selectionRoots()
    if (!roots) return { ops, ok: false }
    ops.push({ type: kw, ...(name ? { name } : {}), rootFields: roots })
  }
  return { ops, ok: ops.length > 0 }
}

function jsonOrNull(text: string | undefined): unknown {
  if (!text) return null
  const t = text.trimStart()
  if (t[0] !== '{' && t[0] !== '[') return null
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function persistedHash(ext: unknown): boolean {
  if (!ext || typeof ext !== 'object') return false
  const pq = (ext as Record<string, unknown>).persistedQuery
  return !!pq && typeof pq === 'object' && typeof (pq as Record<string, unknown>).sha256Hash === 'string'
}

/** R101 CARD2: a "query" value with no selection set and none of GraphQL's other parts is a search term ("ribeye steak"), not a document. A /graphql path or any of variables / operationName / extensions keeps it a GraphQL request. */
function isPlainQueryWord(query: string | undefined, pathHint: boolean, other: { variables?: boolean; operationName?: boolean; extensions?: boolean }): boolean {
  return typeof query === 'string' && !query.includes('{') && !pathHint && !other.variables && !other.operationName && !other.extensions
}

function selectOps(ops: GqlOp[], operationName: string | undefined): GqlOp[] {
  if (operationName) {
    const picked = ops.filter((o) => o.name === operationName)
    if (picked.length > 0) return picked
  }
  return ops
}

function gqlFromParts(parts: { query?: unknown; operationName?: unknown; extensions?: unknown }, over: GqlInfo): GqlInfo {
  const q = typeof parts.query === 'string' ? parts.query : undefined
  const opName = typeof parts.operationName === 'string' ? parts.operationName : undefined
  if (q !== undefined) {
    const { ops, ok } = parseGqlDocument(q)
    if (!ok) {
      over.parseError = true
      over.unknownOps++
      return over
    }
    over.ops.push(...ops)
    const exec = selectOps(ops, opName)
    over.mutations += exec.filter((o) => o.type === 'mutation').length
    return over
  }
  if (persistedHash(parts.extensions)) {
    over.persistedOnly = true
    over.unknownOps++
    return over
  }
  return over
}

/** Detects and parses a GraphQL request (POST JSON / batch / application/graphql / form, or GET query string). */
export function parseGraphQL(r: { method: string; url: string; contentType?: string; bodyText?: string }): GqlInfo {
  const info: GqlInfo = { ...EMPTY_GQL, ops: [] }
  const method = r.method.toUpperCase()
  let url: URL | null = null
  try {
    url = new URL(r.url)
  } catch {
    url = null
  }
  const ct = (r.contentType ?? '').toLowerCase()
  const pathHint = !!url && /graphql|\/gql(?:\/|$)|\/graphiql/i.test(url.pathname)
  if (method === 'GET' || method === 'HEAD') {
    const sp = url?.searchParams
    const query = sp?.get('query') ?? undefined
    let ext: unknown
    const rawExt = sp?.get('extensions')
    if (rawExt) {
      try {
        ext = JSON.parse(rawExt)
      } catch {
        ext = undefined
      }
    }
    if (query === undefined && !persistedHash(ext)) return pathHint ? { ...info, isGraphql: true, parseError: false } : info
    // R101 CARD2: a plain search word in a "query" parameter ("?query=ribeye") is a search, not a GraphQL document: a document always has a selection set ("{"), and nothing else of GraphQL (a variables / operationName /
    // extensions parameter, a /graphql path) is present. Everything that has any of those is parsed as before.
    if (isPlainQueryWord(query, pathHint, { variables: sp?.has('variables'), operationName: sp?.has('operationName'), extensions: !!rawExt })) return info
    info.isGraphql = true
    gqlFromParts({ query, operationName: sp?.get('operationName') ?? undefined, extensions: ext }, info)
    info.getMutation = info.mutations > 0
    return info
  }
  const body = r.bodyText
  if (ct.includes('application/graphql') && body) {
    info.isGraphql = true
    return gqlFromParts({ query: body }, info)
  }
  if (ct.includes('application/x-www-form-urlencoded') && body && /(?:^|&)query=/.test(body) && !isPlainQueryWord(new URLSearchParams(body).get('query') ?? undefined, pathHint, (() => { const f = new URLSearchParams(body); return { variables: f.has('variables'), operationName: f.has('operationName'), extensions: f.has('extensions') } })())) {
    const sp = new URLSearchParams(body)
    info.isGraphql = true
    let ext: unknown
    try {
      ext = sp.get('extensions') ? JSON.parse(sp.get('extensions')!) : undefined
    } catch {
      ext = undefined
    }
    return gqlFromParts({ query: sp.get('query') ?? undefined, operationName: sp.get('operationName') ?? undefined, extensions: ext }, info)
  }
  let parsed = jsonOrNull(body)
  if (parsed === null && ct.includes('multipart/form-data') && body) {
    const m = /name="operations"\s*\r?\n\r?\n([\s\S]*?)\r?\n--/.exec(body)
    if (m) parsed = jsonOrNull(m[1])
  }
  if (parsed === undefined) {
    // body claimed to be JSON and is not parseable: unknown on a GraphQL path, nothing otherwise
    return pathHint ? { ...info, isGraphql: true, parseError: true, unknownOps: 1 } : info
  }
  if (parsed === null) return pathHint && body ? { ...info, isGraphql: true, parseError: true, unknownOps: 1 } : pathHint ? { ...info, isGraphql: true } : info
  const items = Array.isArray(parsed) ? parsed : [parsed]
  info.batch = Array.isArray(parsed)
  for (const it of items.slice(0, 50)) {
    if (!it || typeof it !== 'object') continue
    const o = it as Record<string, unknown>
    const plainWord = typeof o.query === 'string' && isPlainQueryWord(o.query, pathHint, { variables: 'variables' in o, operationName: 'operationName' in o, extensions: 'extensions' in o })
    const looksGql = !plainWord && (typeof o.query === 'string' || persistedHash(o.extensions) || (typeof o.operationName === 'string' && 'variables' in o))
    if (!looksGql && !pathHint) continue
    info.isGraphql = true
    gqlFromParts(o, info)
  }
  return info
}

// ---- JSON-RPC ------------------------------------------------------------------------------------------------------------

export interface RpcInfo { isRpc: boolean; methods: string[]; notification: boolean; batch: boolean }

export function parseJsonRpc(bodyText: string | undefined): RpcInfo {
  const none: RpcInfo = { isRpc: false, methods: [], notification: false, batch: false }
  const parsed = jsonOrNull(bodyText)
  if (!parsed) return none
  const items = Array.isArray(parsed) ? parsed : [parsed]
  const methods: string[] = []
  let notification = false
  for (const it of items.slice(0, 50)) {
    if (!it || typeof it !== 'object') continue
    const o = it as Record<string, unknown>
    if (typeof o.method !== 'string' || !(o.jsonrpc === '2.0' || 'params' in o || 'id' in o)) continue
    if (!('id' in o)) notification = true
    if (methods.length < 12) methods.push(o.method.slice(0, 80))
  }
  return methods.length ? { isRpc: true, methods, notification, batch: Array.isArray(parsed) } : none
}

// ---- verb lexicon (reuses the whole-token tokenizer of target-lexicon.ts) ---------------------------------------------------

const RANK: Record<TrialEffectClass, number> = { none: 0, read: 1, write: 2, unknown: 3, auth: 4, account: 5, send: 6, delete: 7, payment: 8 }

export function maxEffect(a: TrialEffectClass, b: TrialEffectClass): TrialEffectClass {
  return RANK[b] > RANK[a] ? b : a
}

export function effectRank(c: TrialEffectClass): number {
  return RANK[c]
}

export const HIGH_IMPACT: ReadonlySet<TrialEffectClass> = new Set<TrialEffectClass>(['send', 'payment', 'delete', 'auth', 'account'])

const VERBS: Array<[TrialEffectClass, ReadonlySet<string>]> = [
  ['payment', new Set(['pay', 'payment', 'payments', 'charge', 'charges', 'checkout', 'purchase', 'buy', 'order', 'orders', 'transfer', 'transfers', 'wire', 'refund', 'refunds', 'payout', 'payouts', 'billing', 'invoice', 'subscribe', 'subscription', 'subscriptions', 'donate', 'capture', 'tip'])],
  ['delete', new Set(['delete', 'remove', 'destroy', 'erase', 'cancel', 'terminate', 'purge', 'revoke', 'unsubscribe', 'deactivate', 'trash', 'wipe', 'drop'])],
  ['send', new Set(['send', 'publish', 'reply', 'forward', 'message', 'messages', 'comment', 'comments', 'invite', 'share', 'broadcast', 'tweet', 'mail', 'sendmail', 'notify', 'dm', 'post', 'posts', 'chat', 'postmessage'])],
  ['account', new Set(['password', 'passwd', 'security', 'permission', 'permissions', 'grant', 'role', 'roles', 'mfa', '2fa', 'recovery', 'credentials', 'oauth', 'consent'])],
  ['auth', new Set(['login', 'signin', 'sign', 'logout', 'signout', 'session', 'sessions', 'auth', 'authorize', 'token', 'tokens', 'otp', 'verify', 'sso', 'saml'])],
  ['write', new Set(['like', 'unlike', 'vote', 'follow', 'unfollow', 'bookmark', 'save', 'update', 'view', 'views', 'track', 'event', 'events', 'log', 'logs', 'analytics', 'collect', 'beacon', 'metrics', 'telemetry', 'pixel', 'ping', 'heartbeat', 'preference', 'preferences', 'settings', 'seen', 'mark', 'impression', 'impressions', 'stats', 'report', 'rum'])],
  ['read', new Set(['search', 'query', 'list', 'get', 'fetch', 'load', 'lookup', 'suggest', 'suggestions', 'autocomplete', 'config', 'status', 'check', 'poll', 'feed', 'items', 'more', 'page'])],
]

/** Effect class of a name made of words (path, GraphQL field, RPC method, endpoint label): the riskiest verb class present, or null. */
export function verbEffect(name: string): TrialEffectClass | null {
  const tokens = words(name)
  let best: TrialEffectClass | null = null
  for (const t of tokens) for (const [cls, words] of VERBS) if (words.has(t)) best = best === null ? cls : maxEffect(best, cls)
  return best
}

/**
 * R101 gws2 (W3, ruled 29 Nov 2026): the effect a request PATH says. A sending NOUN (mail, message(s), comment(s), chat, post(s), dm) says "this request sends" only where the REST create-in-a-collection shape puts it:
 * as the LAST segment, or the last before a trailing id (`POST /api/messages`, `POST /channels/42/messages`). As an earlier segment it is an application mount point (`/mail/u/0/...`, `/messages/inbox/search`) and says
 * nothing. A sending VERB (send, publish, reply, forward, invite, share, broadcast, tweet, notify, postMessage / createPost: `post` inside a longer name) says it wherever it stands. Every other class reads the whole path as before.
 */
const SEND_NOUNS: ReadonlySet<string> = new Set(['mail', 'message', 'messages', 'comment', 'comments', 'chat', 'post', 'posts', 'dm'])
const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{8,}|(?=.{4,}$)[a-z0-9_-]*\d[a-z0-9_-]*)$/i
export function pathEffect(path: string): TrialEffectClass | null {
  const segs = path.split('/').filter(Boolean)
  const last = segs.length - 1
  const collectionIdx = last >= 1 && ID_SEGMENT.test(segs[last]!) ? last - 1 : last
  const kept: string[] = []
  segs.forEach((seg, i) => {
    const toks = words(seg)
    for (const t of toks) {
      if (!SEND_NOUNS.has(t)) kept.push(t)
      else if (t === 'post' && toks.length > 1) kept.push(t) // postMessage / createPost / new-post: the verb
      else if (i === collectionIdx) kept.push(t)
    }
  })
  let best: TrialEffectClass | null = null
  for (const t of kept) for (const [cls, ws] of VERBS) if (ws.has(t)) best = best === null ? cls : maxEffect(best, cls)
  return best
}

// Words that may appear in a display label shown on an approval card. Anything not in this set (the page controls operation names)
// is replaced by a generic label, so a hostile name can never carry a sentence into the UI.
const LABEL_WORDS = new Set<string>([
  ...VERBS.flatMap(([, w]) => [...w]),
  'user', 'users', 'account', 'accounts', 'profile', 'intent', 'intents', 'card', 'cards', 'customer', 'customers', 'cart', 'item', 'file', 'files', 'thread', 'threads',
  'channel', 'channels', 'email', 'emails', 'draft', 'drafts', 'contact', 'contacts', 'address', 'booking', 'ticket', 'tickets', 'review', 'reviews', 'photo', 'photos',
  'list', 'create', 'add', 'set', 'edit', 'new', 'all', 'one', 'my', 'me', 'data', 'info', 'by', 'id', 'to', 'for', 'confirm', 'approve', 'submit', 'complete', 'finish',
  'apply', 'accept', 'reject', 'request', 'requests', 'resend', 'reset', 'change', 'connect', 'link', 'unlink', 'enable', 'disable', 'upload', 'download', 'import', 'export',
])

/** A short, dictionary-only label for an operation name ("sendMessage"), or '' when any word of it is not in the closed vocabulary. */
export function safeLabel(name: string | undefined): string {
  if (!name || name.length > 40 || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name)) return ''
  const tokens = words(name)
  if (tokens.length === 0 || tokens.length > 5) return ''
  if (!tokens.every((t) => LABEL_WORDS.has(t))) return ''
  return name
}

// ---- documented effect endpoints -----------------------------------------------------------------------------------------

interface Endpoint {
  /** Host test (omitted = any host: the shape of the API path is what matters, merchants proxy these). */
  host?: RegExp
  /** Only these (override-resolved) methods; omitted = any unsafe method. */
  methods?: readonly string[]
  path: RegExp
  effect: TrialEffectClass
  label: string
}

const POST = ['POST', 'PUT', 'PATCH'] as const
const ANYUNSAFE = ['POST', 'PUT', 'PATCH', 'DELETE'] as const

export const ENDPOINTS: readonly Endpoint[] = [
  // Stripe (documented public API shapes, any host: merchant backends proxy them)
  { path: /\/v1\/payment_intents\/[^/]+\/(?:confirm|capture|increment_authorization|apply_customer_balance)$/i, methods: POST, effect: 'payment', label: 'payment_intent_confirm' },
  { path: /\/v1\/payment_intents$/i, methods: POST, effect: 'payment', label: 'payment_intent_create' },
  { path: /\/v1\/(?:charges|refunds|payouts|transfers)(?:\/[^/]+(?:\/capture)?)?$/i, methods: POST, effect: 'payment', label: 'stripe_money_move' },
  { path: /\/v1\/(?:checkout\/sessions|subscriptions|invoices\/[^/]+\/pay|subscription_schedules)(?:\/[^/]+)?$/i, methods: POST, effect: 'payment', label: 'stripe_checkout' },
  { path: /\/v1\/(?:setup_intents\/[^/]+\/confirm|payment_methods\/[^/]+\/attach|customers\/[^/]+\/sources)$/i, methods: POST, effect: 'account', label: 'stripe_payment_method' },
  // PayPal / Adyen / Square / Braintree / Checkout.com
  { host: /(?:^|\.)paypal\.com$/i, path: /\/v[12]\/(?:checkout\/orders\/[^/]+\/(?:capture|authorize)|payments\/)/i, methods: POST, effect: 'payment', label: 'paypal_capture' },
  { host: /(?:^|\.)adyen\.com$/i, path: /\/v\d+\/(?:payments|payments\/details|sessions)$/i, methods: POST, effect: 'payment', label: 'adyen_payment' },
  { host: /(?:^|\.)(?:squareup|squareupsandbox)\.com$/i, path: /\/v2\/(?:payments|orders|refunds)/i, methods: POST, effect: 'payment', label: 'square_payment' },
  { host: /(?:^|\.)braintreegateway\.com$/i, path: /\/merchants\/[^/]+\/(?:transactions|client_api)/i, methods: POST, effect: 'payment', label: 'braintree_payment' },
  { host: /(?:^|\.)checkout\.com$/i, path: /\/payments(?:\/|$)/i, methods: POST, effect: 'payment', label: 'checkoutcom_payment' },
  // mail
  { host: /(?:^|\.)googleapis\.com$/i, path: /\/(?:upload\/)?gmail\/v1\/users\/[^/]+\/(?:messages\/send|drafts\/send|messages\/import|messages\/insert)$/i, methods: POST, effect: 'send', label: 'gmail_send' },
  { host: /(?:^|\.)googleapis\.com$/i, path: /\/gmail\/v1\/users\/[^/]+\/messages\/(?:batchDelete|[^/]+\/trash)$/i, methods: ['POST'], effect: 'delete', label: 'gmail_delete' },
  { host: /(?:^|\.)googleapis\.com$/i, path: /\/gmail\/v1\/users\/[^/]+\/messages\/[^/]+$/i, methods: ['DELETE'], effect: 'delete', label: 'gmail_delete' },
  { host: /(?:^|\.)graph\.microsoft\.com$/i, path: /\/(?:v1\.0|beta)\/(?:me|users\/[^/]+)\/(?:sendMail|messages\/[^/]+\/(?:send|reply|replyAll|forward)|events|onlineMeetings)$/i, methods: POST, effect: 'send', label: 'graph_sendmail' },
  { host: /(?:^|\.)api\.sendgrid\.com$/i, path: /\/v3\/mail\/send$/i, methods: POST, effect: 'send', label: 'sendgrid_send' },
  { host: /(?:^|\.)mailgun\.(?:net|org)$/i, path: /\/v3\/[^/]+\/messages$/i, methods: POST, effect: 'send', label: 'mailgun_send' },
  // chat / social
  { host: /(?:^|\.)slack\.com$/i, path: /\/api\/chat\.(?:postMessage|postEphemeral|update|scheduleMessage|meMessage)$/i, methods: POST, effect: 'send', label: 'slack_post' },
  { host: /(?:^|\.)slack\.com$/i, path: /\/api\/(?:chat\.delete|conversations\.(?:archive|kick)|files\.delete)$/i, methods: POST, effect: 'delete', label: 'slack_delete' },
  { host: /(?:^|\.)slack\.com$/i, path: /\/api\/(?:conversations\.(?:invite|create)|users\.admin\.invite|admin\.[a-z.]+)$/i, methods: POST, effect: 'account', label: 'slack_admin' },
  { host: /(?:^|\.)discord(?:app)?\.com$/i, path: /\/api\/v\d+\/channels\/\d+\/messages$/i, methods: POST, effect: 'send', label: 'discord_post' },
  { host: /(?:^|\.)api\.telegram\.org$/i, path: /\/bot[^/]+\/(?:sendMessage|sendDocument|sendPhoto|forwardMessage)$/i, methods: POST, effect: 'send', label: 'telegram_send' },
  { host: /(?:^|\.)twilio\.com$/i, path: /\/Messages(?:\.json)?$/i, methods: POST, effect: 'send', label: 'twilio_send' },
  { host: /(?:^|\.)(?:twitter|x)\.com$/i, path: /\/(?:i\/api\/)?(?:1\.1|2)\/(?:statuses\/update|tweets|direct_messages\/events\/new)|\/graphql\/[^/]+\/CreateTweet$/i, methods: POST, effect: 'send', label: 'x_post' },
  // OAuth consent / token
  { path: /\/(?:oauth2?\/(?:authorize|token)|o\/oauth2\/(?:auth|token)|connect\/authorize)$/i, methods: ANYUNSAFE, effect: 'auth', label: 'oauth' },
]

// ---- side-effect GET hints -----------------------------------------------------------------------------------------------

const GET_HINT_TOKENS = new Set([
  'logout', 'signout', 'delete', 'remove', 'unsubscribe', 'confirm', 'approve', 'activate', 'checkout', 'pay', 'subscribe', 'vote',
  'follow', 'accept', 'authorize', 'magic', 'verify', 'redeem', 'claim', 'purchase', 'transfer', 'send', 'cancel', 'revoke', 'unfollow',
])
const HINT_QUERY_ACTIONS = new Set(['delete', 'remove', 'send', 'pay', 'confirm', 'approve', 'cancel', 'logout', 'unsubscribe', 'transfer', 'purchase', 'activate'])

/** Closed-vocabulary hints that a GET is not a read: verb path segments, action= parameters, one-time-token-looking parameters, OAuth authorize. */
// Path words of analytics / telemetry endpoints: nothing the person can see changes when one of these is dropped.
const TELEMETRY_WORDS = new Set(['event', 'events', 'analytics', 'collect', 'track', 'tracking', 'telemetry', 'metrics', 'metric', 'beacon', 'impression', 'impressions', 'rum', 'stats', 'pixel', 'heartbeat', 'ping', 'log', 'logs', 'logging', 'tracker'])

/** True when a path segment of the URL names an analytics / telemetry endpoint (`/api/event`, `/v1/collect`, `/telemetry/batch`). */
export function isTelemetryUrl(url: string): boolean {
  let path = ''
  try {
    path = new URL(url).pathname
  } catch {
    return false
  }
  return path.split('/').filter(Boolean).slice(0, 8).some((seg) => words(seg).some((w) => TELEMETRY_WORDS.has(w)))
}

export function sideEffectGetHints(url: string): string[] {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return []
  }
  const hints = new Set<string>()
  const segs = u.pathname.split('/').filter(Boolean)
  for (const seg of segs) {
    for (const t of words(seg)) if (GET_HINT_TOKENS.has(t)) hints.add(`path:${t}`)
  }
  if (/\/(?:oauth2?|o\/oauth2|connect)\/authorize$/i.test(u.pathname)) hints.add('oauth_authorize')
  for (const [k, v] of u.searchParams) {
    const key = k.toLowerCase()
    if (['action', 'op', 'cmd', 'do', 'method'].includes(key) && HINT_QUERY_ACTIONS.has(v.toLowerCase())) hints.add(`query:${key}`)
    if (['confirm', 'token', 'code', 'ticket', 'nonce', 'key', 'otp'].includes(key) && v.length >= 16 && /^[\w.~-]+$/.test(v)) hints.add('one_time_token')
  }
  return [...hints].slice(0, 6)
}

// ---- one request ----------------------------------------------------------------------------------------------------------

export interface ClassifiedRequest {
  effect: TrialEffectClass
  unsafe: boolean
  method: string
  override: string
  /** Closed vocabulary, e.g. 'graphql_mutation', 'jsonrpc', 'endpoint:payment_intent_confirm', 'verb', 'method_delete', 'beacon', 'get_hint', 'ws'. */
  basis: string
  /** Display label from the closed vocabulary (operation / endpoint / method name), or ''. */
  label: string
  graphql: GqlInfo
  rpc: RpcInfo
  hints: string[]
}

export interface ClassifyInput {
  method: string
  url: string
  resourceType: string
  headers?: Record<string, string>
  contentType?: string
  bodyText?: string
}

function endpointFor(host: string, path: string, method: string): Endpoint | undefined {
  let best: Endpoint | undefined
  for (const e of ENDPOINTS) {
    if (e.host && !e.host.test(host)) continue
    if (e.methods && !e.methods.includes(method)) continue
    if (!e.path.test(path)) continue
    if (!best || effectRank(e.effect) > effectRank(best.effect)) best = e
  }
  return best
}

const PSP_HOST = /(?:^|\.)(?:stripe\.com|stripe\.network|paypal\.com|paypalobjects\.com|braintreegateway\.com|braintree-api\.com|adyen\.com|checkout\.com|squareup\.com|authorize\.net|worldpay\.com|klarna\.com|mollie\.com|razorpay\.com|2checkout\.com|paddle\.com|adyenpayments\.com)$/i

/** True when the host is a recognised payment service provider (card data may go there from a page that takes payments). */
export function isPspHost(host: string): boolean {
  return PSP_HOST.test(host.toLowerCase())
}

/** What one request does. Never throws; an unparseable request is an unsafe 'unknown'. */
export function classifyRequest(r: ClassifyInput): ClassifiedRequest {
  const em = effectiveMethod({ method: r.method, url: r.url, ...(r.headers ? { headers: r.headers } : {}), ...(r.bodyText ? { bodyText: r.bodyText } : {}) })
  const ct = r.contentType ?? headerOf(r.headers, 'content-type')
  let host = ''
  let path = ''
  try {
    const u = new URL(r.url)
    host = u.hostname.toLowerCase()
    path = u.pathname
  } catch {
    return { effect: 'unknown', unsafe: true, method: em.method, override: em.override, basis: 'unparseable', label: '', graphql: EMPTY_GQL, rpc: { isRpc: false, methods: [], notification: false, batch: false }, hints: [] }
  }
  const graphql = parseGraphQL({ method: r.method, url: r.url, contentType: ct, ...(r.bodyText ? { bodyText: r.bodyText } : {}) })
  const rpc = r.method.toUpperCase() === 'GET' ? { isRpc: false, methods: [], notification: false, batch: false } : parseJsonRpc(r.bodyText)
  const ws = r.resourceType === 'webSocket' || /^wss?:$/i.test(safeProtocol(r.url))
  const unsafe = em.unsafe || ws
  const out = (effect: TrialEffectClass, basis: string, label = '', hints: string[] = []): ClassifiedRequest => ({
    effect, unsafe, method: em.method, override: em.override, basis, label, graphql, rpc, hints,
  })

  // documented endpoints first (they are exact)
  const ep = em.unsafe ? endpointFor(host, path, em.method) : undefined
  const st: { effect: TrialEffectClass | null; basis: string; label: string } = { effect: ep ? ep.effect : null, basis: ep ? `endpoint:${ep.label}` : '', label: ep ? ep.label : '' }
  const consider = (e: TrialEffectClass | null, b: string, l = ''): void => {
    if (e === null) return
    if (st.effect === null || effectRank(e) > effectRank(st.effect)) {
      st.effect = e
      st.basis = b
      st.label = l
    }
  }

  if (graphql.isGraphql) {
    if (graphql.mutations > 0) {
      const mutRoots = graphql.ops.filter((o) => o.type === 'mutation').flatMap((o) => (o.rootFields.length ? o.rootFields : [o.name ?? '']))
      let ge: TrialEffectClass = 'unknown'
      let gl = ''
      for (const f of mutRoots) {
        const v = verbEffect(f)
        if (v !== null && effectRank(v) >= effectRank(ge) && v !== 'read') {
          ge = v
          gl = safeLabel(f) || gl
        } else if (!gl) gl = safeLabel(f)
      }
      consider(ge, 'graphql_mutation', gl)
    } else if (graphql.unknownOps > 0) {
      consider('unknown', 'graphql_unknown')
    } else if (graphql.ops.length > 0) {
      consider('read', 'graphql_query', safeLabel(graphql.ops[0]?.name ?? graphql.ops[0]?.rootFields[0]))
    }
  }
  if (rpc.isRpc) {
    let re: TrialEffectClass = 'unknown'
    let rl = ''
    for (const m of rpc.methods) {
      const v = verbEffect(m)
      if (v !== null && (re === 'unknown' || effectRank(v) > effectRank(re))) {
        re = v
        rl = safeLabel(m.split(/[./:]/).pop()) || rl
      }
    }
    consider(re, 'jsonrpc', rl)
  }

  if (!unsafe) {
    // safe method: a read unless the URL itself says otherwise
    const hints = sideEffectGetHints(r.url)
    if (graphql.getMutation) return out(st.effect ?? 'unknown', 'graphql_get_mutation', st.label, hints)
    if (hints.length > 0) return out(st.effect !== null && effectRank(st.effect) > effectRank('unknown') ? st.effect : 'unknown', 'get_hint', st.label, hints)
    return out(st.effect ?? 'read', st.effect ? st.basis : 'safe_method', st.label)
  }

  // unsafe request
  if (em.method === 'DELETE') consider('delete', 'method_delete')
  if (ws) consider('unknown', 'ws')
  if (st.effect === null) {
    const byPath = pathEffect(path)
    if (byPath !== null) consider(byPath, 'verb', safeLabel(path.split('/').filter(Boolean).pop()))
  }
  // A payment provider's API / checkout host is a payment endpoint; its telemetry hosts (r.stripe.com, m.stripe.com, q.stripe.com, www.paypal.com/xoplatform/logger) are not.
  if (st.effect === null && isPspHost(host) && /^(?:api|checkout|payments?|pay|secure|pci|js)\./i.test(host)) consider('payment', 'psp_host')
  if ((r.resourceType === 'ping' || r.resourceType === 'cspReport') && st.effect === null) consider('write', 'beacon')
  return out(st.effect ?? 'unknown', st.effect ? st.basis : 'opaque_unsafe', st.label)
}

function safeProtocol(url: string): string {
  try {
    return new URL(url).protocol
  } catch {
    return ''
  }
}
