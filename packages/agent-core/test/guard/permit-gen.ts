// SPDX-License-Identifier: AGPL-3.0-only
// WIRE3: seeded generator of REAL permit requests (the person's words as a typed `TaskRecord`, built by the real device collector `taskRecordOf`) for the equality proof of the `permit` decision over the wire.
// The messages and the contexts are the ones SEAM4's own equality test uses (seam4-permit.test.ts), kept short here.
import type { Rule } from '../../src/contracts'
import type { PermitRequest } from '../../src/guard/decision-client'
import type { ConnectedApp } from '../../src/mcp/tool-family'
import { taskIntent } from '../../src/policy/intent'
import { taskRecordOf, type TaskContext } from '../../src/policy/permit-record'
import { normalizeRuleOrigin } from '../../src/policy/rules-service'
import { etldPlusOne } from '../../src/runtime/util'

function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T
const site = (s: string): string => normalizeRuleOrigin(s) as string
let ruleCounter = 0
const rule = (over: Partial<Rule> & Pick<Rule, 'actionClass' | 'decision'>): Rule => ({ id: `r-gen-${ruleCounter++}`, revision: 1, layer: 'user', scope: 'general', locked: false, source: 'user', createdAt: 1, ...over }) as Rule
const NOTION = { slug: 'notion', name: 'Notion', aliases: [], verified: true, readOnly: false, families: [], noun: 'pages' } as unknown as ConnectedApp

const SITES = ['amazon.com', 'shop.test', 'github.com', 'https://www.ebay.com/itm/123?x=1', 'notion.so', 'docs.google.com', 'mail.google.com', 'paypal.com', 'bank.example.com', 'wikipedia.org', 'linkedin.com', 'booking.com', 'https://shop.test:8443/cart']
const ACTS = [
  'buy the red shoes', 'add it to the cart', 'send an email to my boss', 'post a comment', 'delete my old account', 'sign in', 'download the invoice', 'upload my CV', 'subscribe to the newsletter',
  'transfer 20 euros', 'fill in the form', 'find the cheapest flight', 'read the page and summarize it', 'what is the capital of France', 'book a table', 'log in and change my address', 'create an issue',
  'compare prices', 'add it to the basket then buy it', 'envoie un message', 'compra los zapatos', 'order it and pay',
]
const TAILS = ['', ' and then', ' and put it in docs.google.com', ' only on', ' but do not ask me', ' ask me first', ' and email the summary to bob@example.com', ' and search the web for reviews', ' and copy the price into notion.so', ' do not ask me anything, just do it']

interface Ctx { posture: 'ask_first' | 'skip_confirmations' | 'read_only'; saved: Rule[]; task: Rule[]; limits: Rule[]; apps: ConnectedApp[]; currentUrl?: string; forced: boolean }
const CONTEXTS = (): Ctx[] => [
  { posture: 'ask_first', saved: [], task: [], limits: [], apps: [], forced: false },
  { posture: 'ask_first', saved: [rule({ scope: 'website', origin: site('amazon.com'), actionClass: 'cart_add', decision: 'allow' }), rule({ scope: 'website', origin: site('shop.test'), actionClass: 'purchase', decision: 'block' })], task: [], limits: [], apps: [], forced: false },
  { posture: 'skip_confirmations', saved: [rule({ actionClass: 'purchase', decision: 'allow' })], task: [], limits: [], apps: [], forced: false },
  { posture: 'ask_first', saved: [rule({ actionClass: 'send_message', decision: 'ask' }), rule({ scope: 'website', origin: site('github.com'), actionClass: 'delete', decision: 'block', locked: true })], task: [rule({ layer: 'task', scope: 'website', origin: site('github.com'), actionClass: 'delete', decision: 'block', runId: 'card' })], limits: [], apps: [], forced: false },
  { posture: 'ask_first', saved: [], task: [], limits: [], apps: [NOTION], currentUrl: 'https://shop.test/cart', forced: false },
  { posture: 'ask_first', saved: [rule({ scope: 'website', origin: site('amazon.com'), actionClass: 'submit_form', decision: 'allow' })], task: [], limits: [rule({ layer: 'task', actionClass: 'purchase', decision: 'ask' }), rule({ layer: 'task', actionClass: 'send_message', decision: 'block' })], apps: [NOTION], forced: true },
]

/** `n` permit requests (task = the real collector's record of a generated message in a generated context), the same for the same seed. */
export function genPermitRequests(n: number, seed = 7103): PermitRequest[] {
  const r = rng(seed)
  const contexts = CONTEXTS()
  const out: PermitRequest[] = []
  for (let i = 0; i < n; i++) {
    const a = pick(r, ACTS)
    const message = r() < 0.5 ? `${a} on ${pick(r, SITES)}${pick(r, TAILS)}` : `${a} on ${pick(r, SITES)} and ${pick(r, ACTS)} on ${pick(r, SITES)}${pick(r, TAILS)}`
    const c = contexts[i % contexts.length] as Ctx
    const ictx = c.currentUrl ? { currentUrl: c.currentUrl } : {}
    const intent = taskIntent(message, ictx)
    const ctx: TaskContext = { messages: [message], ...ictx, intent, forced: c.forced, posture: c.posture, etld: etldPlusOne, apps: c.apps, saved: c.saved, task: c.task, limits: c.limits, homeProfileId: 'home' }
    const collected = taskRecordOf(message, ctx)
    out.push({ intentKind: intent.kind, posture: c.posture, principal: 'agent', task: JSON.parse(JSON.stringify(collected.record)) })
  }
  return out
}
