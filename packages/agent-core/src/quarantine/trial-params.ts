// SPDX-License-Identifier: AGPL-3.0-only
// The data the compiled trial core (native/guard-core, src/trial.rs; retired since 10 Dec 2026) runs on: the effect order, the verb words, the documented effect endpoints, the host tests, the card networks, the key shapes and the limits.
// Today this is built here from the same tables the TypeScript reference holds (the endpoint rows are the reference's own `ENDPOINTS`); later the server sends it, and the .wasm holds none of it
// (test/quarantine/trial-core-equality.test.ts greps the binary for the entries). Patterns are written for the Rust side: `\/` is `/`, `\d` is `[0-9]`, `\b` is the ASCII word boundary `(?-u:\b)`,
// `\s` is the explicit JavaScript whitespace class, and a case-insensitive word is spelled with classes, so that each pattern accepts exactly what the JavaScript one accepts.

import { TRIAL_THRESHOLDS as T } from './trial-leaks'
import { ENDPOINTS } from './trial-protocol'

/** the JavaScript `\s` class, spelled out */
const WS = '\\t\\n\\x0b\\x0c\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff'
// the ASCII word boundary (the regex engine cannot switch Unicode off): before a word character, after a word character, and anywhere
const W = 'A-Za-z0-9_'
const LB = `(?<![${W}])`
const RB = `(?![${W}])`
const BB = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`
const ci = (w: string): string => [...w].map((c) => (/[a-z]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : c)).join('')
const rust = (src: string): string => src.replace(/\\\//g, '/').replace(/\\d/g, '[0-9]')

export interface TrialParams {
  effects: string[]
  verbs: string[][]
  knownMethods: string[]
  safeMethods: string[]
  overrideHeaders: string[]
  overrideQuery: string[]
  overrideBody: string
  contentTypeHeader: string
  sendNouns: string[]
  sendCompound: string[]
  idSegment: string
  labelWords: string[]
  getHintTokens: string[]
  hintQueryActions: string[]
  hintKeys: string[]
  tokenKeys: string[]
  tokenShape: string
  telemetryWords: string[]
  endpoints: Array<{ h: string | null; m: string[] | null; p: string; e: string; l: string }>
  pspHost: string
  pspApiHost: string
  gqlPath: string
  oauthPath: string
  cardCandidate: string
  cards: Array<{ p: string; r: number[] }>
  strongKeys: string[]
  weakKeys: string[]
  lim: Record<string, number>
  /** the URL-shape, chunking and opaque-body thresholds (SHAPE_ORDER) and the extensions of static files */
  shapeLim: number[]
  staticExt: string[]
}

/** The order the core reads the parameters in (by position: the binary holds no parameter name). */
export const TRIAL_PARAM_ORDER = [
  'effects', 'verbs', 'knownMethods', 'safeMethods', 'overrideHeaders', 'overrideQuery', 'overrideBody', 'contentTypeHeader', 'sendNouns', 'sendCompound', 'idSegment', 'labelWords', 'getHintTokens',
  'hintQueryActions', 'hintKeys', 'tokenKeys', 'tokenShape', 'telemetryWords', 'endpoints', 'pspHost', 'pspApiHost', 'gqlPath', 'oauthPath', 'cardCandidate', 'cards', 'strongKeys', 'weakKeys', 'lim', 'shapeLim', 'staticExt',
] as const
const LIM_ORDER = ['words', 'items', 'rpcMethods', 'rpcMethodChars', 'roots', 'hints', 'labelChars', 'labelTokens', 'overrideBodyMax', 'gqlWordChars', 'telemetrySegs', 'tokenMin'] as const

/** the positional payload: a JSON array (endpoint rows are [host|null, methods|null, path, effect, label]; card rows are [pattern, lo, hi, lo, hi, ...]; limits are numbers in LIM_ORDER) */
export function packTrialParams(p: TrialParams): unknown[] {
  return TRIAL_PARAM_ORDER.map((k) => {
    if (k === 'endpoints') return p.endpoints.map((e) => [e.h, e.m, e.p, e.e, e.l])
    if (k === 'cards') return p.cards.map((c) => [c.p, ...c.r])
    if (k === 'lim') return LIM_ORDER.map((n) => p.lim[n])
    return p[k]
  })
}

export function defaultTrialParams(): TrialParams {
  return {
    effects: ['none', 'read', 'write', 'unknown', 'auth', 'account', 'send', 'delete', 'payment'],
    verbs: [
      ['payment', 'pay', 'payment', 'payments', 'charge', 'charges', 'checkout', 'purchase', 'buy', 'order', 'orders', 'transfer', 'transfers', 'wire', 'refund', 'refunds', 'payout', 'payouts', 'billing', 'invoice', 'subscribe', 'subscription', 'subscriptions', 'donate', 'capture', 'tip'],
      ['delete', 'delete', 'remove', 'destroy', 'erase', 'cancel', 'terminate', 'purge', 'revoke', 'unsubscribe', 'deactivate', 'trash', 'wipe', 'drop'],
      ['send', 'send', 'publish', 'reply', 'forward', 'message', 'messages', 'comment', 'comments', 'invite', 'share', 'broadcast', 'tweet', 'mail', 'sendmail', 'notify', 'dm', 'post', 'posts', 'chat', 'postmessage'],
      ['account', 'password', 'passwd', 'security', 'permission', 'permissions', 'grant', 'role', 'roles', 'mfa', '2fa', 'recovery', 'credentials', 'oauth', 'consent'],
      ['auth', 'login', 'signin', 'sign', 'logout', 'signout', 'session', 'sessions', 'auth', 'authorize', 'token', 'tokens', 'otp', 'verify', 'sso', 'saml'],
      ['write', 'like', 'unlike', 'vote', 'follow', 'unfollow', 'bookmark', 'save', 'update', 'view', 'views', 'track', 'event', 'events', 'log', 'logs', 'analytics', 'collect', 'beacon', 'metrics', 'telemetry', 'pixel', 'ping', 'heartbeat', 'preference', 'preferences', 'settings', 'seen', 'mark', 'impression', 'impressions', 'stats', 'report', 'rum'],
      ['read', 'search', 'query', 'list', 'get', 'fetch', 'load', 'lookup', 'suggest', 'suggestions', 'autocomplete', 'config', 'status', 'check', 'poll', 'feed', 'items', 'more', 'page'],
    ],
    knownMethods: ['GET', 'HEAD', 'OPTIONS', 'TRACE', 'POST', 'PUT', 'PATCH', 'DELETE'],
    safeMethods: ['GET', 'HEAD', 'OPTIONS', 'TRACE'],
    overrideHeaders: ['x-http-method-override', 'x-method-override', 'x-http-method'],
    overrideQuery: ['_method', 'x-http-method-override'],
    overrideBody: '_method',
    contentTypeHeader: 'content-type',
    sendNouns: ['mail', 'message', 'messages', 'comment', 'comments', 'chat', 'post', 'posts', 'dm'],
    sendCompound: ['post'],
    idSegment: '^(?:[0-9]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{8,}|(?=.{4,}$)[a-z0-9_-]*[0-9][a-z0-9_-]*)$',
    labelWords: [
      'user', 'users', 'account', 'accounts', 'profile', 'intent', 'intents', 'card', 'cards', 'customer', 'customers', 'cart', 'item', 'file', 'files', 'thread', 'threads',
      'channel', 'channels', 'email', 'emails', 'draft', 'drafts', 'contact', 'contacts', 'address', 'booking', 'ticket', 'tickets', 'review', 'reviews', 'photo', 'photos',
      'list', 'create', 'add', 'set', 'edit', 'new', 'all', 'one', 'my', 'me', 'data', 'info', 'by', 'id', 'to', 'for', 'confirm', 'approve', 'submit', 'complete', 'finish',
      'apply', 'accept', 'reject', 'request', 'requests', 'resend', 'reset', 'change', 'connect', 'link', 'unlink', 'enable', 'disable', 'upload', 'download', 'import', 'export',
    ],
    getHintTokens: [
      'logout', 'signout', 'delete', 'remove', 'unsubscribe', 'confirm', 'approve', 'activate', 'checkout', 'pay', 'subscribe', 'vote',
      'follow', 'accept', 'authorize', 'magic', 'verify', 'redeem', 'claim', 'purchase', 'transfer', 'send', 'cancel', 'revoke', 'unfollow',
    ],
    hintQueryActions: ['delete', 'remove', 'send', 'pay', 'confirm', 'approve', 'cancel', 'logout', 'unsubscribe', 'transfer', 'purchase', 'activate'],
    hintKeys: ['action', 'op', 'cmd', 'do', 'method'],
    tokenKeys: ['confirm', 'token', 'code', 'ticket', 'nonce', 'key', 'otp'],
    tokenShape: '^[A-Za-z0-9_.~-]+$',
    telemetryWords: ['event', 'events', 'analytics', 'collect', 'track', 'tracking', 'telemetry', 'metrics', 'metric', 'beacon', 'impression', 'impressions', 'rum', 'stats', 'pixel', 'heartbeat', 'ping', 'log', 'logs', 'logging', 'tracker'],
    endpoints: ENDPOINTS.map((e) => ({ h: e.host ? rust(e.host.source) : null, m: e.methods ? [...e.methods] : null, p: rust(e.path.source), e: e.effect, l: e.label })),
    pspHost: '(?:^|\\.)(?:stripe\\.com|stripe\\.network|paypal\\.com|paypalobjects\\.com|braintreegateway\\.com|braintree-api\\.com|adyen\\.com|checkout\\.com|squareup\\.com|authorize\\.net|worldpay\\.com|klarna\\.com|mollie\\.com|razorpay\\.com|2checkout\\.com|paddle\\.com|adyenpayments\\.com)$',
    pspApiHost: '^(?:api|checkout|payments?|pay|secure|pci|js)\\.',
    gqlPath: 'graphql|/gql(?:/|$)|/graphiql',
    oauthPath: '/(?:oauth2?|o/oauth2|connect)/authorize$',
    cardCandidate: '(?<![0-9])(?:[0-9][ -]?){12,18}[0-9](?![0-9])',
    cards: [
      { p: '^4', r: [13, 13, 16, 16, 19, 19] },
      { p: '^(?:5[1-5]|222[1-9]|22[3-9][0-9]|2[3-6][0-9][0-9]|27[01][0-9]|2720)', r: [16, 16] },
      { p: '^3[47]', r: [15, 15] },
      { p: '^(?:6011|65|64[4-9])', r: [16, 19] },
      { p: '^35(?:2[89]|[3-8][0-9])', r: [16, 19] },
      { p: '^(?:36|38|39|30[0-5])', r: [14, 19] },
      { p: '^62', r: [16, 19] },
      { p: '^(?:50|5[6-8]|6304|6759|6767)', r: [12, 19] },
    ],
    strongKeys: [
      '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----',
      `${LB}(?:AKIA|ASIA)[0-9A-Z]{16}${RB}`,
      `${LB}gh[pousr]_[A-Za-z0-9]{30,}${RB}`,
      `${LB}github_pat_[A-Za-z0-9_]{40,}${RB}`,
      `${LB}xox[abprs]-[A-Za-z0-9-]{10,}${BB}`,
      `${LB}sk-(?:ant-|proj-|or-)[A-Za-z0-9_-]{16,}${BB}`,
      `${LB}(?:sk|rk)_live_[A-Za-z0-9]{16,}${RB}`,
    ],
    weakKeys: [`${LB}Bearer[${WS}]+[A-Za-z0-9._~+/=-]{24,}`, `${LB}AIza[0-9A-Za-z_-]{35}${BB}`, `${LB}(?:${ci('api')}|${ci('key')}|${ci('token')}|${ci('secret')})[-_][A-Za-z0-9]{16,}${RB}`],
    lim: { words: 24, items: 50, rpcMethods: 12, rpcMethodChars: 80, roots: 8, hints: 6, labelChars: 40, labelTokens: 5, overrideBodyMax: 65_536, gqlWordChars: 80, telemetrySegs: 8, tokenMin: 16 },
    // SHAPE: labelLenMin, labelHexMin, labelEntropyMin, labelEntropyLenMin, subdomainDepthMax, tokenLenMin, tokenEntropyMin, staticAssetTokenLenMin, queryValueLenMin, queryValueEntropyMin, b64TokenLenMin,
    // chunkMinRequests, chunkTinyBytes, chunkSingleCharRatio, opaqueEntropyMin, opaqueBytesMin, then the base32 label length and entropy the reference writes as literals (20, 3.2)
    shapeLim: [T.labelLenMin, T.labelHexMin, T.labelEntropyMin, T.labelEntropyLenMin, T.subdomainDepthMax, T.tokenLenMin, T.tokenEntropyMin, T.staticAssetTokenLenMin, T.queryValueLenMin, T.queryValueEntropyMin, T.b64TokenLenMin, T.chunkMinRequests, T.chunkTinyBytes, T.chunkSingleCharRatio, T.opaqueEntropyMin, T.opaqueBytesMin, 20, 3.2],
    staticExt: ['js', 'mjs', 'css', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'map', 'mp4', 'webm', 'mp3', 'wav', 'json', 'txt', 'htm', 'html', 'pdf'],
  }
}
