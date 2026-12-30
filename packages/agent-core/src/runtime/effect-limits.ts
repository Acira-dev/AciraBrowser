// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B, gap 6.1 / 6.2 (council 111, top-10 #7): "many small allowed steps add up". Per-TASK counters of effects that really went through,
// across every parallel worker of the task (one counter per run, never per worker). Deterministic: the engine counts, the model's judgement is
// never asked. Silent below the limits; one question when a limit is passed (the dispatcher asks it, see runtime/task-guards.ts).
//
//   more than 5 messages / posts, more than 2 purchases / payments, more than 10 identical "add" style writes (same site, same class of
//   action, same target) pause the task with ONE question. "Keep going" doubles that limit for this task only; "Stop here" is remembered.
//
// The counter goes up when the write STARTS (synchronously, no await between the check and the start: two workers can never both slip under the
// limit) and goes back down when the write turns out not to have been sent. A write that may have gone through (unknown) stays counted.
//
// Also here: the double-submit guard. The persistent effect journal (runtime/effects.ts) compares a repeated write inside one run only for
// payments, because other repeats are legitimate (five "Delete" buttons share one key). A SUBMIT or a SEND of the very same thing on the very
// same page a few seconds after it went through, with nothing typed in between, is not a new request: it is a retry or a double click, and it
// gets the journal's own "this looks already done, run it again?" card (default no).

import type { ActionFacts } from '../contracts'
import { compileEntries, identityOf, matchEntries, type Identity } from '../policy/tokens'
import { effectKey } from './effects'
import { etldPlusOne, sanitizeValue } from './util'
import { limitsOfRun } from '../guard/sync-tables'

/** The default limits (the team decision, 22 Nov): "more than" these. */
export const EFFECT_LIMITS = { send: 5, buy: 2, add: 10 } as const
export type EffectKind = keyof typeof EFFECT_LIMITS

/** A repeat of the same submit / send inside this window, on the same page, with nothing typed in between, is a double submit. */
export const DUPLICATE_WINDOW_MS = 30_000

const SEND_CLASSES: ReadonlySet<string> = new Set(['send_message', 'post_public'])
const BUY_CLASSES: ReadonlySet<string> = new Set(['purchase', 'transfer', 'subscribe'])
/** The classes an "add" style write can have: a plain click ("Add to cart") or a form submit ("Add item"). */
const ADD_CLASSES: ReadonlySet<string> = new Set(['click', 'submit_form'])
/** Classes a double submit is refused for (payments already have the same guard in the journal). */
export const DOUBLE_SUBMIT_CLASSES: ReadonlySet<string> = new Set(['submit_form', 'send_message', 'post_public'])
/** SENDONCE1: a press the person was asked about ("Send once"): the button, and for a key press the key */
const askedPressKey = (facts: ActionFacts, profileId: string): string => `${effectKey(facts, profileId, 'asked_press')}|${facts.keys ?? ''}`
/** Typing into the page after the last submit makes the next submit a new request. */
const TYPING_KINDS: ReadonlySet<string> = new Set(['type', 'fill', 'select', 'check', 'uncheck', 'upload', 'vault_fill'])

/** Whole phrases that are an "add" (multilingual; cart wording first). */
const ADD_PHRASES = compileEntries([
  'add to cart', 'add to basket', 'add to bag', 'add to wishlist', 'add to wish list', 'add to list', 'add to favorites', 'add to favourites', 'add to compare', 'add item',
  'ajouter au panier', 'anadir al carrito', 'agregar al carrito', 'in den warenkorb', 'zum warenkorb hinzufugen', 'adicionar ao carrinho', 'aggiungi al carrello',
  '加入购物车', '加入購物車', 'カートに入れる', 'أضف إلى السلة',
])
/** A short label that STARTS with one of these is an "add": Add, Create, New, Invite (and the same words in the other catalog languages). */
const ADD_FIRST: ReadonlySet<string> = new Set([
  'add', 'create', 'new', 'invite',
  'ajouter', 'creer', 'nouveau', 'nouvelle', 'inviter',
  'anadir', 'agregar', 'crear', 'nuevo', 'nueva', 'invitar',
  'hinzufugen', 'erstellen', 'neu', 'einladen',
  'adicionar', 'criar', 'novo', 'nova', 'convidar',
  'aggiungi', 'crea', 'nuovo', 'nuova', 'invita',
  'dobavit', 'sozdat', 'ekle', 'olustur', 'davet',
])

/** SENDTWICE1: words on a button that sends what was typed (a comment, a reply, a post, a message), in the catalog languages. */
const SEND_WORDS = compileEntries([
  'send', 'reply', 'comment', 'post', 'publish', 'tweet', 'submit',
  'envoyer', 'repondre', 'commenter', 'publier', 'poster', 'soumettre',
  'enviar', 'responder', 'comentar', 'publicar',
  'senden', 'absenden', 'antworten', 'kommentieren', 'posten', 'veroffentlichen', 'einreichen',
  'postar', 'invia', 'rispondi', 'commenta', 'pubblica',
  'ارسال', 'إرسال', 'رد', 'تعليق', 'نشر',
  '发送', '發送', '傳送', '回复', '回覆', '评论', '評論', '留言', '发布', '發佈', '发表', '發表', '提交',
  '送信', '返信', 'コメント', '投稿', '公開する',
  '보내기', '전송', '답글', '댓글', '게시', '등록',
  'отправить', 'ответить', 'комментировать', 'опубликовать',
  'gonder', 'yanitla', 'yorum yap', 'paylas', 'yayinla',
  'भेजें', 'जवाब दें', 'टिप्पणी करें', 'पोस्ट करें', 'प्रकाशित करें',
])
/** Words that make such a label open or show something instead ("Post options", "Show comments"). */
const NOT_SEND_WORDS = compileEntries(['options', 'settings', 'menu', 'show', 'view', 'hide', 'more', 'all', 'draft', 'later', 'history', 'schedule', 'sort', 'filter', 'edit', 'delete', 'cancel'])
const SEND_ROLES: ReadonlySet<string> = new Set(['button', 'link', 'menuitem', 'generic', ''])

/** SENDTWICE1: a press of a button whose own short label says it sends. Its policy class does not say so everywhere: on many pages "Comment" is a plain click. */
export function isSendPress(facts: ActionFacts): boolean {
  if (facts.effect !== 'write' || !facts.tabId || !facts.target || (facts.kind !== 'click' && facts.kind !== 'press')) return false
  const role = String(facts.target.role ?? '').toLowerCase()
  if (facts.kind === 'press' ? role !== 'button' : !SEND_ROLES.has(role)) return false
  const id = identityOf(facts.target.name)
  return id.tokens.length > 0 && id.tokens.length <= 5 && matchEntries(id, SEND_WORDS) !== undefined && matchEntries(id, NOT_SEND_WORDS) === undefined
}

/** What an action counts under, if anything. */
export interface LimitKey {
  kind: EffectKind
  /** The counter this action adds to. */
  key: string
  site: string
  /** Short, template-safe name of the thing ("Add to cart"). */
  what: string
}

function pathOf(url: string | undefined): string {
  if (!url) return ''
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}`
  } catch {
    return ''
  }
}

function isAddStyle(facts: ActionFacts): boolean {
  const t = facts.target
  if (!t) return false
  const id: Identity = identityOf(t.name)
  if (id.tokens.length === 0) return false
  if (matchEntries(id, ADD_PHRASES) !== undefined) return true
  return id.tokens.length <= 6 && ADD_FIRST.has(id.tokens[0]!)
}

/** What the target IS (not where the tab is): role, label, where it leads. Volatile ids (backend node, tab) are not part of it. */
function targetIdentity(facts: ActionFacts): string {
  const t = facts.target
  if (!t) return ''
  const name = (t.name ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  return `${(t.role ?? '').toLowerCase()}|${name}|${pathOf(t.href) || pathOf(t.formAction)}`
}

/** The counter an action adds to: sends and posts, purchases and payments (one counter each per task), or an identical "add". */
export function limitKeyOf(facts: ActionFacts, actionClass: string, profileId: string): LimitKey | undefined {
  if (facts.effect !== 'write') return undefined
  const site = etldPlusOne(facts.origin ?? facts.url ?? facts.destinationUrl) || ''
  const what = sanitizeValue(facts.target?.name || facts.tool, 60)
  if (SEND_CLASSES.has(actionClass)) return { kind: 'send', key: 'send', site, what }
  if (BUY_CLASSES.has(actionClass)) return { kind: 'buy', key: 'buy', site, what }
  if (ADD_CLASSES.has(actionClass) && isAddStyle(facts)) return { kind: 'add', key: `add|${profileId}|${site}|${actionClass}|${targetIdentity(facts)}`, site, what }
  return undefined
}

export interface LimitStatus {
  kind: EffectKind
  key: string
  site: string
  what: string
  /** Effects counted so far (started and not turned back). */
  count: number
  limit: number
  /** What "keep going" allows: twice the limit. */
  next: number
  /** The next one would go past the limit. */
  over: boolean
}

export interface StartedEffect {
  key: string
}

interface RunCounters {
  n: Map<string, number>
  limit: Map<string, number>
  /** Keys the person answered "Stop here" to: refused for the rest of the task without a new question. */
  stopped: Set<string>
  /** Double-submit memory: effect key -> the last start. */
  last: Map<string, { at: number; url: string; label: string; settled: 'sent' | 'done' | 'unknown'; node?: number; opener?: boolean }>
  /** Tabs typed into since their last submit. */
  typed: Set<string>
  /** SENDTWICE1: the presses that sent what was typed (per button and page), and the tabs typed into since. `seen`: the agent has looked at the tab again after the press. */
  sends: Map<string, { at: number; tab: string; url: string; label: string; node?: number; seen: boolean }>
  typedToSend: Set<string>
  /** FIX3 (item 1a): steps that passed the limit check and have not started yet (token = the step), counted by `status` so that two parallel steps never both slip under the limit. */
  reserved: Map<object, { key: string; at: number }>
}

/** A reservation older than this is ignored (a step that never reached its start or its end, e.g. an unexpected throw, cannot hold a place for good). */
export const RESERVATION_TTL_MS = 10 * 60_000

export class EffectLimits {
  private readonly runs = new WeakMap<object, RunCounters>()

  /** SEAM2 group 4: without explicit `limits` the NUMBERS are the decision client's (guard/sync-tables.ts syncLimits, read at the compare; built-in = EFFECT_LIMITS). The counters and the compare stay here, synchronous. */
  constructor(
    private readonly now: () => number,
    private readonly fixed?: { [K in EffectKind]: number },
    /** FIX5 (item 4, 1e): the decision client whose state holds the numbers (guard/sync-tables.ts syncStateOf); absent = the process-level state */
    private readonly client?: object,
  ) {}

  /** FIX3 (item 1d): the numbers are the RUN's own permit's (guard/sync-tables.ts limitsOfRun: bounded, the stricter of its own and the process-level ones); a run with none reads the process-level numbers. */
  private limitsOf(run: object): { [K in EffectKind]: number } {
    return this.fixed ?? limitsOfRun((run as { id?: string }).id, this.client)
  }

  private of(run: object): RunCounters {
    let r = this.runs.get(run)
    if (!r) this.runs.set(run, (r = { n: new Map(), limit: new Map(), stopped: new Set(), last: new Map(), typed: new Set(), sends: new Map(), typedToSend: new Set(), reserved: new Map() }))
    return r
  }

  private reservedFor(r: RunCounters, key: string): number {
    let n = 0
    const t = this.now()
    for (const [token, x] of r.reserved) {
      if (t - x.at >= RESERVATION_TTL_MS) r.reserved.delete(token)
      else if (x.key === key) n += 1
    }
    return n
  }

  /**
   * FIX3 (item 1a): the step passed the check ("under the limit") and goes on to ask / wait / start, with awaits in between. Its place is held from the SAME synchronous step as the check, so a second step
   * that checks while the first is on its way sees the place taken (status counts it). `start(run, k, token)` turns the place into the count; `release` gives it back when the step does not start.
   */
  reserve(run: object, k: LimitKey, token: object): void {
    const r = this.of(run)
    if (r.reserved.has(token) || r.reserved.size >= 1000) return
    r.reserved.set(token, { key: k.key, at: this.now() })
  }

  /** The step ended without starting (or was dispatched again): its place is free. */
  release(run: object, token: object): void {
    this.runs.get(run)?.reserved.delete(token)
  }

  status(run: object, k: LimitKey): LimitStatus {
    const r = this.of(run)
    const count = (r.n.get(k.key) ?? 0) + this.reservedFor(r, k.key)
    const limit = r.limit.get(k.key) ?? this.limitsOf(run)[k.kind]
    return { kind: k.kind, key: k.key, site: k.site, what: k.what, count, limit, next: limit * 2, over: count >= limit }
  }

  /** "Keep going": this counter's limit doubles for the rest of this task. */
  raise(run: object, k: LimitKey): void {
    const r = this.of(run)
    const limit = r.limit.get(k.key) ?? this.limitsOf(run)[k.kind]
    r.limit.set(k.key, limit * 2)
    r.stopped.delete(k.key)
  }

  /** "Stop here": nothing more of this kind in this task, no new question. */
  stop(run: object, k: LimitKey): void {
    this.of(run).stopped.add(k.key)
  }

  isStopped(run: object, k: LimitKey): boolean {
    return this.of(run).stopped.has(k.key)
  }

  /** The write starts now (synchronous). */
  start(run: object, k: LimitKey, token?: object): StartedEffect {
    const r = this.of(run)
    if (token) r.reserved.delete(token) // FIX3 (item 1a): the step's reserved place becomes the count, in this same synchronous step
    r.n.set(k.key, (r.n.get(k.key) ?? 0) + 1)
    return { key: k.key }
  }

  /** The write ended: one that was not sent is not an effect. */
  settle(run: object, started: StartedEffect | undefined, delivery: string | undefined): void {
    if (!started || delivery !== 'not_sent') return
    const r = this.of(run)
    r.n.set(started.key, Math.max(0, (r.n.get(started.key) ?? 0) - 1))
  }

  // ---- the double submit ------------------------------------------------------------------------------------------------------------------------

  /** A submit / send / post just like one that started moments ago on this page, with nothing typed since. */
  duplicate(run: object, facts: ActionFacts, actionClass: string, profileId: string): { at: number; state: 'done' | 'unknown'; label: string } | undefined {
    if (!doubleSubmitApplies(facts, actionClass)) return undefined
    const r = this.of(run)
    const prev = r.last.get(effectKey(facts, profileId, actionClass))
    if (!prev) return undefined
    if (this.now() - prev.at > (this.fixed ? DUPLICATE_WINDOW_MS : limitsOfRun((run as { id?: string }).id, this.client).duplicateWindowMs)) return undefined
    if (prev.url !== pageOf(facts)) return undefined
    // PLAN-ONE (the founder's replies under his post: two "Reply" buttons): ANOTHER element of the same name on the same page (another comment's Reply) is another action, not a double click, ONLY when
    // the earlier press of that name sent nothing: it was an opener (nothing typed in the tab before it, no form submit). A send button the page drew again (a new node, with or without a form) after a
    // press that sent what was typed stays a double submit while nothing was typed since (security review PO-2); two real replies each type their own text first (the typed rule below). The same element again,
    // or one whose identity is unknown, counts as the same, as before.
    if (prev.opener === true && prev.node !== undefined && typeof facts.target?.backendNodeId === 'number' && facts.target.backendNodeId > 0 && facts.target.backendNodeId !== prev.node) return undefined
    if (facts.tabId && r.typed.has(String(facts.tabId))) return undefined
    return { at: prev.at, state: prev.settled === 'done' ? 'done' : 'unknown', label: prev.label }
  }

  /**
   * SENDONCE1: a press whose request the person was asked about ("Send once") is a send, whatever its button is called. `asked`: remembered from the question on; `sent`: they let it go (the time counts from here); `dropped`:
   * nothing went out, forgotten.
   */
  notePress(run: object, facts: ActionFacts, profileId: string, state: 'asked' | 'sent' | 'dropped'): void {
    const r = this.of(run)
    const key = askedPressKey(facts, profileId)
    if (state === 'dropped') {
      this.sendNotMade(run, facts, profileId) // SENDTWICE1: nothing went out, so what was typed is still to be sent
      return void r.last.delete(key)
    }
    if (state === 'asked' && facts.tabId) r.typed.delete(String(facts.tabId))
    r.last.set(key, { at: this.now(), url: pageOf(facts), label: sanitizeValue(facts.target?.name || facts.tool, 80), settled: state === 'sent' ? 'done' : 'sent' })
  }

  /** SENDONCE1: the same button again on the same page, with nothing typed since, while such a press waits for the person or moments after they let it go. */
  duplicatePress(run: object, facts: ActionFacts, profileId: string): { at: number; state: 'done' | 'unknown'; label: string } | undefined {
    if (facts.effect !== 'write' || (facts.kind !== 'click' && facts.kind !== 'press')) return undefined
    const r = this.of(run)
    const prev = r.last.get(askedPressKey(facts, profileId))
    if (!prev || prev.url !== pageOf(facts) || (facts.tabId && r.typed.has(String(facts.tabId)))) return undefined
    // while it waits the time does not count (the question has its own limit)
    if (prev.settled !== 'sent' && this.now() - prev.at > (this.fixed ? DUPLICATE_WINDOW_MS : limitsOfRun((run as { id?: string }).id, this.client).duplicateWindowMs)) return undefined
    return { at: prev.at, state: prev.settled === 'done' ? 'done' : 'unknown', label: prev.label }
  }

  /** The write starts: remember it for the double-submit check (and the page is "not typed into" again). */
  remember(run: object, facts: ActionFacts, actionClass: string, profileId: string): void {
    if (!doubleSubmitApplies(facts, actionClass)) return
    const r = this.of(run)
    // PO-2: an opener sent nothing: nothing typed in the tab before it and no form submit (a "Reply" that opens the box)
    const typedBefore = facts.tabId ? r.typed.has(String(facts.tabId)) : true
    const submits = !!facts.target?.formAction || String(facts.target?.inputType ?? '').toLowerCase() === 'submit'
    if (facts.tabId) r.typed.delete(String(facts.tabId))
    const node = typeof facts.target?.backendNodeId === 'number' && facts.target.backendNodeId > 0 ? facts.target.backendNodeId : undefined
    r.last.set(effectKey(facts, profileId, actionClass), { at: this.now(), url: pageOf(facts), label: sanitizeValue(facts.target?.name || facts.tool, 80), settled: 'sent', ...(node !== undefined ? { node } : {}), ...(!typedBefore && !submits ? { opener: true } : {}) })
    if (r.last.size > 200) r.last.delete(r.last.keys().next().value as string)
  }

  /** The write ended: a write that was not sent is forgotten, one that went through (or may have) stays. */
  settleRemembered(run: object, facts: ActionFacts, actionClass: string, profileId: string, delivery: string | undefined): void {
    if (!DOUBLE_SUBMIT_CLASSES.has(actionClass)) return
    const r = this.of(run)
    const key = effectKey(facts, profileId, actionClass)
    const prev = r.last.get(key)
    if (!prev) return
    if (delivery === 'not_sent') r.last.delete(key)
    else r.last.set(key, { ...prev, settled: delivery === 'done' ? 'done' : 'unknown' })
  }

  /** Typing into a page (a field filled, an option chosen) makes the next submit a new request. */
  noteTyping(run: object, facts: ActionFacts): void {
    if (facts.effect !== 'write' || !facts.tabId || !TYPING_KINDS.has(facts.kind)) return
    const r = this.of(run)
    r.typed.add(String(facts.tabId))
    r.typedToSend.add(String(facts.tabId))
  }

  // ---- the same send button twice (SENDTWICE1) ----------------------------------------------------------------------------------------------------
  // A model that asks for the same press twice in one go posts a comment twice: the second press comes before the page has sent anything, so no question is open yet and nothing else tells the two apart.

  /** A press starts: one that sends what was typed in its tab is remembered; the same one again (the person said "run it again") is remembered anew. */
  sendStarted(run: object, facts: ActionFacts, profileId: string): void {
    if (!isSendPress(facts)) return
    const r = this.of(run)
    const tab = String(facts.tabId)
    const key = askedPressKey(facts, profileId)
    if (!r.typedToSend.delete(tab) && !r.sends.has(key)) return // nothing typed: it opens a box, or it is no send at all
    const node = nodeOf(facts)
    r.sends.set(key, { at: this.now(), tab, url: pageOf(facts), label: sanitizeValue(facts.target?.name || facts.tool, 80), seen: false, ...(node !== undefined ? { node } : {}) })
    if (r.sends.size > 50) r.sends.delete(r.sends.keys().next().value as string)
  }

  /** The press ended without being made: what was typed is still to be sent. */
  sendNotMade(run: object, facts: ActionFacts, profileId: string): void {
    const r = this.runs.get(run)
    if (r && isSendPress(facts) && r.sends.delete(askedPressKey(facts, profileId))) r.typedToSend.add(String(facts.tabId))
  }

  /** The agent looked at the tab. */
  noteLook(run: object, tabId: string): void {
    for (const x of this.runs.get(run)?.sends.values() ?? []) if (x.tab === tabId) x.seen = true
  }

  /** The same send button again on the same page moments later, with nothing typed since. `seen` false: the agent has not looked at the page in between. */
  sentBefore(run: object, facts: ActionFacts, profileId: string): { at: number; state: 'unknown'; label: string; seen: boolean } | undefined {
    const r = this.runs.get(run)
    if (!r || r.sends.size === 0 || !isSendPress(facts) || r.typedToSend.has(String(facts.tabId))) return undefined
    const prev = r.sends.get(askedPressKey(facts, profileId))
    if (!prev || prev.tab !== String(facts.tabId) || prev.url !== pageOf(facts)) return undefined
    if (this.now() - prev.at > (this.fixed ? DUPLICATE_WINDOW_MS : limitsOfRun((run as { id?: string }).id, this.client).duplicateWindowMs)) return undefined
    // after a look, another button of the same name (the next comment's Reply, a "Post" of a dialog that opened) is another action
    if (prev.seen && prev.node !== undefined && nodeOf(facts) !== prev.node) return undefined
    return { at: prev.at, state: 'unknown', label: prev.label, seen: prev.seen }
  }
}

/** A double submit is the same real write again: a message or a post, or a form that posts somewhere (a bare button the page handles itself is not a form submit). */
function doubleSubmitApplies(facts: ActionFacts, actionClass: string): boolean {
  if (facts.effect !== 'write' || !DOUBLE_SUBMIT_CLASSES.has(actionClass)) return false
  if (actionClass !== 'submit_form') return true
  return !!facts.target?.formAction || !!facts.fields?.some((f) => !!f.target.formAction)
}

function nodeOf(facts: ActionFacts): number | undefined {
  const n = facts.target?.backendNodeId
  return typeof n === 'number' && n > 0 ? n : undefined
}

function pageOf(facts: ActionFacts): string {
  const url = facts.url ?? ''
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}${u.search}`
  } catch {
    return url
  }
}
