// SPDX-License-Identifier: AGPL-3.0-only
// Plain-language rules ("never let it buy anything over $50 on amazon", "always ask before sending email from my work account",
// "block linkedin"): a deterministic parser from the PERSON'S OWN words to rule proposals. It never runs on page or model text:
// callers hand it the user's message. The result is only ever shown as a proposed-rule card (Apply / Edit / Cancel); nothing
// applies without Apply, and the locked rows still clamp whatever was asked (a "never ask before paying" cannot happen).
//
// Grammar (English; commit verbs also resolve through the multilingual lexicons):
//   decision  ask:   always ask, ask me first/before, confirm with me, check with me, need my ok
//             allow: don't ask, stop asking, without asking, always allow, let it, go ahead
//             block: never, don't let it, must not, block, forbid, stop it from, not allowed
//   action    buy/pay/order/checkout -> purchase, send email/message -> send_message, post/publish -> post_public, delete/cancel -> delete,
//             subscribe, upload, download, submit forms, click, log in, open new sites, transfer money, anything/everything -> '*'
//   site      a domain (amazon.com), a known brand (amazon, linkedin, gmail), "this site"; "everywhere" = no site
//   amount    over/above/more than $50 -> a limit above which the rule bites; up to/under $50 -> a limit below which paying is allowed
//   account   "from my work account", "with account B", "on my personal profile" -> the profile's label/name
//   scope     "for this task / just this once" -> this task only; otherwise saved

import { currencyOfAmount } from './task-cap' // GUARD RULES2
import type { ActionClass, Decision, ProfileRef } from '../contracts'
import { commitClassesIn } from './lexicon'
import { DEFAULT_ROWS } from './defaults'
import { parseMoney, parseNumber } from './amount'
import { identityOf } from './tokens'
import { parse as parseDomain } from 'tldts'

export interface ParsedRule {
  scope: 'general' | 'website' | 'element'
  /** https://amazon.com */
  origin?: string
  actionClass: ActionClass | '*'
  decision: Decision
  amountCapMinor?: number
  /** GUARD RULES2: the currency the person wrote the limit in ("up to $50" -> USD); absent when the sentence names none */
  amountCurrency?: string
  profileId?: string
  /** The clause of the user's message this came from (shown back to them). */
  clause: string
  /** The site was a brand or a bare word: the card says which address it took. */
  siteGuessed?: boolean
  /** R101 W-RULES C: a site allow-list (General Block on '*' except these sites): "only use wikipedia.org". */
  allowOnly?: string[]
  /** Agent review round 2 (the team, 19 Dec 2026): a page gesture the person forbids ("never follow / like / upvote / star ...") is a Block of the CLICK on a control whose accessible name is that gesture (scope 'element'). */
  element?: { origin: string; namePattern: string }
  /** UPLOAD1: read from a prohibition of the REST ("do not upload anything else"): an Ask that only carves out what the words did not ask for. Where it changes nothing (the kind already asks), the words are just the task. */
  carveOut?: true
}

/** R101 W-RULES C: what the words say about WHICH SITES the agent may use: an allow-list ("only X") and / or sites it loses ("stop using X"). */
export interface ParsedSitePlan {
  /** The allow-list, as https origins ("only use X", "nothing except X and Y", "no other sites", "stay on X"). */
  only?: string[]
  /** Sites the agent loses ("don't go to X anymore", "stop using X"), as https origins. */
  remove?: string[]
  /** This chat (the default) or always ("always", "from now on", "ever again", "by default"). */
  scope: 'task' | 'saved'
  /** Origins that came from a brand or a bare word (the card asks the person to check them). */
  guessed: string[]
}

export type NlNoteCode =
  | 'not_understood'
  | 'which_site'
  | 'which_account'
  | 'cap_needs_site'
  | 'cap_unsupported'
  | 'locked_allow'
  | 'use_posture_chip'
  | 'guessed_site'
  | 'allow_needs_exact_site'
  | 'no_rule_saved'
  | 'cap_needs_saved'

export interface NlNote {
  code: NlNoteCode
  /** Template values (never free text from the model or a page). */
  values?: Record<string, string>
}

export interface ParsedRequest {
  /** R101 W-RULES C: the site allow-list / removal the words ask for (its rows are also in `rules`). */
  sitePlan?: ParsedSitePlan
  rules: ParsedRule[]
  target: 'task' | 'saved'
  notes: NlNote[]
  understood: boolean
}

export interface NlContext {
  profiles?: readonly ProfileRef[]
  /** Origins of the task's sites / current tab: "this site" resolves to the first. */
  activeSites?: readonly string[]
}

export const NL_TEXT: Readonly<Record<NlNoteCode, string>> = {
  not_understood: "I couldn't turn that into a rule. Try: \"always ask before sending email on gmail.com\" or \"never buy anything over $50 on amazon.com\".",
  which_site: 'Which website? Type its address, like bluebottle.com.',
  which_account: 'Which account? Say its name or letter, like "my work account" or "account B".',
  cap_needs_site: 'A spending limit that allows paying needs one website. Say which one, like "up to $50 on bluebottle.com".',
  cap_unsupported: 'Spending limits only work for buying things.',
  locked_allow: 'Paying, deleting and moving money always ask. For paying you can allow up to a limit on one website.',
  use_posture_chip: 'Use the chip under the message box for Read only or Skip confirmations.',
  guessed_site: 'Check the website before you apply.',
  allow_needs_exact_site: 'To allow something without asking, type the exact website address, like bluebottle.com.',
  no_rule_saved: 'I did not save a rule from that: tell me exactly what I may do without asking, for example: never ask me before posting on example.com.',
  cap_needs_saved: 'A limit that allows paying has to be saved to your rules, not just this task.',
}

const BRANDS: Record<string, string> = {
  amazon: 'amazon.com', ebay: 'ebay.com', paypal: 'paypal.com', linkedin: 'linkedin.com', facebook: 'facebook.com', instagram: 'instagram.com',
  twitter: 'twitter.com', youtube: 'youtube.com', google: 'google.com', gmail: 'mail.google.com', github: 'github.com', reddit: 'reddit.com',
  netflix: 'netflix.com', spotify: 'spotify.com', uber: 'uber.com', airbnb: 'airbnb.com', booking: 'booking.com', walmart: 'walmart.com',
  target: 'target.com', bestbuy: 'bestbuy.com', etsy: 'etsy.com', stripe: 'stripe.com', slack: 'slack.com', notion: 'notion.so',
  dropbox: 'dropbox.com', tiktok: 'tiktok.com', whatsapp: 'web.whatsapp.com', wikipedia: 'wikipedia.org', craigslist: 'craigslist.org',
  apple: 'apple.com', microsoft: 'microsoft.com', outlook: 'outlook.live.com', yahoo: 'yahoo.com', temu: 'temu.com', aliexpress: 'aliexpress.com',
}
const STOP_SITE_WORDS = new Set([
  'it', 'them', 'me', 'my', 'the', 'a', 'an', 'this', 'that', 'any', 'all', 'every', 'each', 'anything', 'everything', 'something', 'sites', 'site', 'websites',
  'website', 'pages', 'page', 'web', 'internet', 'online', 'time', 'now', 'once', 'task', 'chat', 'account', 'accounts', 'profile', 'work', 'personal',
  'money', 'file', 'files', 'forms', 'form', 'email', 'emails', 'mail', 'message', 'messages', 'order', 'orders', 'items', 'item', 'things', 'thing', 'cart',
  'checkout', 'cards', 'card', 'password', 'passwords', 'login', 'first', 'before', 'after', 'again', 'default', 'general', 'rules', 'rule',
])

// ---- text normalization --------------------------------------------------------------------------------------------------

function clean(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\bdon't\b/gi, 'do not')
    // RULECARD2 (RULED 13 Dec 2026, the team/founder order): the apostrophe left out when typing fast ("dont ever let it open ...") reads like the word with it
    .replace(/\b(do|does|should|must)nt\b/gi, '$1 not')
    .replace(/\bdoesn't\b/gi, 'does not')
    .replace(/\bcan't\b/gi, 'cannot')
    .replace(/\bwon't\b/gi, 'will not')
    .replace(/\bshouldn't\b/gi, 'should not')
    .replace(/\bmustn't\b/gi, 'must not')
    .replace(/\bshan't\b/gi, 'shall not')
    .replace(/\s+/g, ' ')
    .trim()
}

// R101 CARD3 (real Gmail run: "...(I am already signed in; do not use any connector) and compose and send an e-mail to myself..." installed a Block on send_message for mail.google.com, so the very send the person asked for
// was blocked at the compose step): a negation ends where its own words end. A closing parenthesis followed by "and", and ", and <a new action verb>", start a new clause; "and do not ..." already did. Without the comma,
// "do not X and Y" stays one clause (ambiguous = the stricter reading, as before).
function splitClauses(text: string): string[] {
  const parts = text.split(/(?<=[.;!?])\s+|\s+(?:and then|but|also|plus)\s+|\s+and\s+(?=(?:never|always|do not|ask|allow|let|stop|block|require|confirm|don't)\b)|(?<=\))\s+and\s+|,\s+and\s+(?=(?:compose|send|reply|write|post|delete|open|click|add|buy|search|find|read|fill|create|draft|forward|share|email|e-mail|mail)\b)/i)
  return parts.map((p) => p.trim()).filter(Boolean)
}

// ---- decision --------------------------------------------------------------------------------------------------------------

const ASK_RE = /\b(?:always ask|ask(?: me)?(?: first| before| each time| every time| for (?:confirmation|approval|permission))?|confirm with me|check with me|get my (?:ok|okay|approval|permission)|require (?:my )?(?:approval|confirmation)|need my (?:ok|okay|approval|permission)|prompt me|warn me|double[- ]check with me)\b/i
const ALLOW_NOASK_RE = /\b(?:do not(?: ever)? ask|stop asking|no need to ask|without asking|without (?:my )?(?:approval|confirmation|permission)|auto[- ]?approve|do not need to ask|does not need to ask|no more (?:questions|prompts|confirmations|asking)|never ask(?: me)?(?: [\w.-]+){0,3}? again)\b|\bnever ask(?: me)?(?=\s+(?:on|for|about|at|in|from|when|while|whenever)\b|\s*(?:$|[.,;!?]))/i
const BLOCK_RE = /\b(?:never|do not let|must not|should not|cannot|not allowed|forbid|forbidden|prohibit|prevent|stop it from|keep it from|block(?:ed)?|deny|refuse|disallow|ban(?:ned)?|off limits|do not)\b/i
const ALLOW_RE = /\b(?:always allow|allow|let it|it can|it may|is allowed|go ahead|trust|ok to|okay to|fine to|permit|auto[- ]?allow)\b/i

function decisionOf(clause: string): Decision | undefined {
  // RULECARD1: "never mind" is the person dropping the subject, not a wish about rules: the idiom is not read as the word "never"
  clause = clause.replace(/\bnever\s*mind\b/gi, ' ')
  // RULECARD4: "block out two hours" / "block off the afternoon" reserve time (a calendar task); they are not a Block wish
  clause = clause.replace(/\bblock(?:ing|ed)?\s+(?:out|off)\b/gi, ' ')
  // RULED 13 Dec 2026 (LEFT1, the team: "never ask me before X" means allow X without asking, within the floors; "never X without asking" means ask; ambiguous asks the person)
  // 1. a refusal of the no-ask form ("never send it without asking me", "must not post without my approval") is the opposite wish: ASK. Checked first: it is the stricter reading.
  if (/\b(?:never|not|n't|cannot|can't|must not|should not|shouldn't|do not|don't)\b[^;!?]{0,70}\bwithout\s+(?:asking|checking|(?:my\s+)?(?:approval|confirmation|permission|ok|okay|consent))\b/i.test(clause)) return 'ask'
  // 2. "never ask (me) ..." with any continuation (before / prior to / if / each time ...) is stop asking: an Allow, never a Block. A condition on it ("unless", "except", "only if", "but") makes it ambiguous: nothing is guessed, the person is asked what they meant by the existing card.
  if (/\bnever\s+ask(?:ing)?\b/i.test(clause)) {
    if (/\b(?:unless|except|only\s+(?:if|when|for)|but\s+(?:ask|not|do))\b/i.test(clause)) return undefined
    // LEFT1c (review HIGH): an allow-without-asking comes ONLY from a sentence with exactly one action clause. A second prohibition about an action ("never ask me, just never post on X", "never ask, never send messages",
    // "... - don't", "posting is forbidden") is a prohibition or ambiguous: a clear "never / don't / do not <verb>" is a BLOCK, anything else asks the person. Never an Allow.
    const rest = clause.replace(/\bnever\s+ask(?:ing)?\b/i, ' ')
    const NOT_ASK = String.raw`(?!\s+(?:ask|asking|need|more\s+questions?|questions?|confirm\w*|prompt\w*|bother|check\w*|again)\b)`
    if (new RegExp(String.raw`\b(?:never|don'?t|do\s+not|must\s+not|mustn'?t|can'?t|cannot|shouldn'?t|should\s+not)\s+\w+`, 'i').test(rest.replace(new RegExp(String.raw`\b(?:never|don'?t|do\s+not|must\s+not|mustn'?t|can'?t|cannot|shouldn'?t|should\s+not)${NOT_ASK}`, 'ig'), (m) => m)) && new RegExp(String.raw`\b(?:never|don'?t|do\s+not|must\s+not|mustn'?t|can'?t|cannot|shouldn'?t|should\s+not)${NOT_ASK}\s+\w+`, 'i').test(rest)) return 'block'
    if (/\b(?:never|don'?t|do\s+not|must\s+not|mustn'?t|can'?t|cannot|shouldn'?t|should\s+not|no|not\s+allowed|forbidden|prohibit\w*|stop|without)\b(?!\s+(?:ask|asking|need|more\s+questions?|questions?|confirm\w*|prompt\w*|bother|check\w*|again)\b)/i.test(rest)) return undefined
    return 'allow'
  }
  // "never ask me" is nonsense; "do not ask" means allow; check the specific forms before the generic ones
  if (ALLOW_NOASK_RE.test(clause)) return 'allow'
  if (/\bnever\b[^.]{0,20}\blet it\b|\bnever\b[^.]{0,12}\ballow\b/i.test(clause)) return 'block'
  if (ASK_RE.test(clause) && !/\bnever\b/i.test(clause)) return 'ask'
  if (BLOCK_RE.test(clause)) return 'block'
  if (/\balways\b[^.]{0,20}\blet it\b/i.test(clause) || ALLOW_RE.test(clause)) return 'allow'
  return undefined
}

// ---- actions ---------------------------------------------------------------------------------------------------------------

const ACTION_PHRASES: Array<{ re: RegExp; cls: ActionClass | '*' }> = [
  { re: /\b(?:buy\w*|bought|purchas\w*|pay|pays|paying|spend\w*|order\w*|checkout|check out|shop|shopping)\b/i, cls: 'purchase' },
  { re: /\b(?:transfer\w*|wire[sd]?|send(?:ing)? (?:money|payments?|funds)|withdraw\w*|payouts?)\b/i, cls: 'transfer' },
  { re: /\b(?:send\w*|repl(?:y|ies|ying)|forward\w*|e-?mail\w*|messag(?:e|es|ed|ing)\s+(?:anyone|anybody|someone|somebody|everyone|people|them|him|her|users?|strangers|my\s+\w+)|dms?|direct[- ]message\w*)\b/i, cls: 'send_message' },
  { re: /\b(?:post\w*|publish\w*|tweet\w*|retweet\w*|repost\w*|comment\w*|upvot\w*|downvot\w*|vot(?:e|es|ing)\s+(?:on|for|up|down)|like(?:s|d)?\s+(?:any|anything|posts?|comments?|tweets?|videos?|photos?|pictures?|pages?|threads?))\b/i, cls: 'post_public' },
  { re: /\b(?:delet\w+|remov\w+|eras\w+|cancel\w*|close (?:my )?account)\b/i, cls: 'delete' },
  { re: /\b(?:subscri\w+|unsubscri\w+|sign up for)\b/i, cls: 'subscribe' },
  { re: /\b(?:change|update|edit)\s+(?:my\s+)?(?:password|email address|e-mail|phone number|security settings|account settings)\b/i, cls: 'account_change' },
  { re: /\b(?:upload\w*|attach\w*)\b/i, cls: 'file_upload' },
  { re: /\b(?:download\w*|save files)\b/i, cls: 'file_download' },
  { re: /\bsubmit\w*\b/i, cls: 'submit_form' },
  { re: /\b(?:fill(?:s|ing)?(?: in| out)?|typ(?:e|es|ing) into)\b/i, cls: 'input_text' },
  { re: /\bclick\w*\b/i, cls: 'click' },
  { re: /\b(?:(?:sign[- ]?in|log[- ]?in|verification|e-?mail(?:ed)?) codes?|codes? (?:from|by|in|sent to) (?:my )?(?:e-?mail|mail|inbox))\b/i, cls: 'mail_code_fill' },
  { re: /\b(?:log ?in|sign ?in|use (?:my )?saved (?:login|password)s?)\b/i, cls: 'credential_fill' },
  { re: /\b(?:use|fill) (?:my )?saved cards?\b/i, cls: 'card_fill' },
  { re: /\b(?:open|visit|go to)\s+(?:new|other|unknown)\s+(?:sites?|websites?|pages?)\b/i, cls: 'nav_new_origin' },
  { re: /\b(?:read|browse|look at)\b/i, cls: 'read' },
  { re: /\b(?:anything|everything|any action|all actions|at all|do anything)\b/i, cls: '*' },
]

// R101 CARD21 (3 of 6 real checkout tasks died on this): "never click Pay now / the final Purchase button / Confirm Order" installed a Block on the purchase AND on every click, because the verb "click"
// matched as an action of its own. The verb (click / press / tap / hit / push) is the MANNER; its OBJECT names what is limited. So each thing the verb is aimed at ("Pay now", "the Delete button") is read
// for the kind of action its own words name (the same table as the rest of the sentence) and the limit binds to THAT; the plain click class stays only for an object that is generic ("anything", "any link",
// "buttons") or that names a control we cannot place in a kind ("the Continue button": the stricter reading, as before: no rule can name one control). Nothing a person limited is dropped: a limit that names a
// thing still blocks that thing, and the verb with a generic object is now read for press / tap / hit as well ("never press any button").
const MANNER_VERB = /\b(?:click|clicks|clicked|clicking|press|presses|pressed|pressing|tap|taps|tapped|tapping|hit|hits|hitting|push|pushes|pushed|pushing)\b/i
const GENERIC_OBJECT = /^(?:on\s+)?(?:anything|everything|something|any\b|all\b|every\b|each\b|(?:the\s+|a\s+|any\s+)?(?:links?|buttons?|elements?|controls?|items?|things?)\b|the (?:page|site|website)\b)/i

const FINALIZER_ITEM = /^(?:the\s+)?(?:final\s+)?(?:confirm|complete|finali[sz]e|finish|place|approve|authori[sz]e|proceed)(?:\s+(?:button|link))?$/i

/** The things a manner verb is aimed at ("click Pay now or Delete" -> ["pay now", "delete"]); empty when the verb has no object. */
function mannerObjects(clause: string): string[] | undefined {
  const m = MANNER_VERB.exec(clause)
  if (!m) return undefined
  const rest = clause.slice(m.index + m[0].length).replace(/^[\s,:]+/, '').trim()
  if (!rest) return []
  return rest.split(/\s*(?:,|;|\bor\b|\band\b|\/)\s*/i).map((s) => s.replace(/^(?:on|upon)\s+/i, '').trim()).filter(Boolean)
}

/** The kinds of action the words of ONE thing name ("final Confirm Order button" -> purchase), never the plain click. */
function namedClassesOf(item: string): Array<ActionClass | '*'> {
  const out: Array<ActionClass | '*'> = []
  for (const { re, cls } of ACTION_PHRASES) if (cls !== 'click' && cls !== '*' && cls !== 'read' && re.test(item) && !out.includes(cls)) out.push(cls)
  if (out.length === 0) for (const c of commitClassesIn(identityOf(item))) if (!out.includes(c)) out.push(c)
  return out
}

/** `click` stays in a clause only for what the person left generic or unplaceable; the named things keep their own kind. */
function withoutMannerClick(clause: string, found: Array<ActionClass | '*'>): Array<ActionClass | '*'> {
  if (!found.includes('click')) return found
  const items = mannerObjects(clause)
  if (items === undefined || items.length === 0) return found
  // "never click Pay or Confirm and pay": "Confirm" is the other half of the same pair of controls (the finalizer words of a checkout) once a sibling names the payment
  const classed = items.map((item) => ({ item, cls: namedClassesOf(item) }))
  const paying = classed.some((c) => c.cls.includes('purchase'))
  let keepClick = false
  for (const { item, cls } of classed) {
    if (GENERIC_OBJECT.test(item)) keepClick = true
    else if (cls.length === 0 && !(paying && FINALIZER_ITEM.test(item))) keepClick = true
  }
  if (keepClick) return found
  // every thing the verb is aimed at names its own kind: the plain click is the manner, not a limit (and a kind only the lexicon found, "never click Pagar", is added: a limit is never lost)
  const rest: Array<ActionClass | '*'> = found.filter((c) => c !== 'click')
  for (const { cls } of classed) for (const c of cls) if (!rest.includes(c)) rest.push(c)
  return rest
}

/** Agent review round 2: an advert as the object of a click ("any ads", "sponsored results", "pop-ups") */
const AD_OBJECT = /\b(?:ads?|adverts?|advertisements?|advertising|sponsored|promoted|promotions?|pop-?ups?|banners?|affiliate links?)\b/i
/** Agent review round 2 (the team, 19 Dec 2026): a page gesture the person forbids acts publicly on their account; the classifier calls its click a plain click, so the limit binds to controls NAMED by
 *  the gesture: exact words and "<word> <more>" (never "*star*": "Start", "Rates" and "Generate" are not gestures). A near name the matcher only half recognises is asked, never blocked. */
/** a whole word: alone, first ("follow @sam"), last ("⬆ upvote") or inside ("⬆ follow back"); a word no ordinary control holds may sit anywhere */
const word = (w: string): string[] => [w, `${w} *`, `* ${w}`, `* ${w} *`]
const GESTURE_PATTERNS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^upvot/, ['*upvote*']], [/^downvot/, ['*downvote*']], [/^vot(?:e|es|ing)$/, word('vote')], [/^lik(?:e|es|ing)$/, word('like')], [/^star(?:s|ring)?$/, word('star')],
  [/^bookmark/, ['*bookmark*']], [/^follow(?:s|ing)?$/, word('follow')], [/^favou?rit/, ['*favorite*', '*favourite*']], [/^heart(?:s|ing)?$/, word('heart')], [/^react(?:s|ing)?$/, [...word('react'), '*add reaction*']],
  [/^rat(?:e|es|ing)$/, word('rate')], [/^clap/, ['*clap*']], [/^pin(?:s|ning)?$/, word('pin')], [/^repost/, ['*repost*']], [/^retweet/, ['*retweet*']],
]
/** The gestures a refusal names directly: the verbs right after never / do not / don't (a list joined by commas, "or", "and", "nor") */
function forbiddenGestures(clause: string): string[] {
  const out: string[] = []
  for (const m of clause.matchAll(/\b(?:never|do not|does not|must not|should not|cannot|no)\s+(?:ever\s+|even\s+)?([a-z]+(?:\s*(?:,|\bor\b|\band\b|\bnor\b)\s*[a-z]+)*)/gi)) {
    for (const w of m[1]!.toLowerCase().split(/\s*(?:,|\bor\b|\band\b|\bnor\b)\s*|\s+/)) for (const [re, pats] of GESTURE_PATTERNS) if (re.test(w)) for (const p of pats) if (!out.includes(p)) out.push(p)
  }
  return out
}

/** Agent review round 2: the word right before "anything / everything" is a harmless page gesture (an allow-list: a gesture not on it keeps the Block of everything) */
const HARMLESS_ANYTHING_VERB = /^(?:upvote|upvoting|downvote|downvoting|vote|voting|like|liking|star|starring|bookmark|bookmarking|follow|following|favou?rite|favou?riting|heart|hearting|react|reacting|rate|rating|clap|clapping|pin|pinning)$/i
function harmlessVerbBeforeAnything(clause: string): boolean {
  const m = /([a-z][a-z'-]*)\s+(?:anything|everything)\b/i.exec(clause)
  return !!m && HARMLESS_ANYTHING_VERB.test(m[1]!)
}

/** Agent review round 2: the person's own wish or reason after a refusal ("do not send it, I want to read it first", "don't submit because I'd like to check it") */
const TAIL_LIMIT = /\b(?:never|not|no|nothing|none|nor|neither|without|do not|don'?t|dont|cannot|can'?t|block|forbid|stop|avoid|only|except)\b/i
const WISH_VERB = String.raw`(?:read|re-?read|check|review|see|look\s+at|look\s+over|go\s+over|edit|proofread|approve|verify|double[- ]check)`
// review review (the team, 19 Dec): an ALLOW-LIST of the person's own next step ("I want to read it first", "let me review it", "so I can check it"); any other tail is read with the refusal (a stray Block is the cheaper failure)
const OWN_WISH_TAIL = new RegExp(String.raw`(?:[,;:-]\s*|\s+)(?:(?:because|since|as|so that|so)\s+)?(?:(?:i|we)\s+(?:want|would\s+like|'d\s+like|d\s+like|need|wanna|have|am\s+going|'m\s+going|m\s+going|would\s+rather)\s+to|let\s+(?:me|us)|(?:i|we)\s+(?:can|will|could)|i'll|ill)\s+${WISH_VERB}(?:\s+(?:it|this|that|them|the\s+\w+|my\s+\w+))?(?:\s+(?:first|myself|ourselves|again|over|please|before\s+(?:it\s+goes(?:\s+out)?|you\s+send(?:\s+it)?|sending(?:\s+it)?|anything)))*\s*[.!]?\s*$`, 'i')

/** RULE10: the kinds an Allow never lowers (the locked rows of the defaults, whatever the lead-in): a saved Allow for one still asks; the card names it (locked_allow). credential_fill / card_fill / mail_code_fill are NOT locked rows (an accepted rules card may carry them: defaults.ts), so they carry no such mark. */
const LOCKED_KINDS: ReadonlySet<ActionClass | '*'> = new Set<ActionClass | '*'>([...DEFAULT_ROWS.filter((r) => r.locked).map((r) => r.actionClass), 'purchase', 'transfer', 'delete', 'account_change'])

function classesOf(clause: string, hasSite: boolean, decision: Decision): Array<ActionClass | '*'> {
  let out: Array<ActionClass | '*'> = []
  // RULECARD4: the words of an ADDRESS are not action words ("shop.example" is not shopping, "download.example" is not a download)
  const bare = clause.replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\S*/gi, ' ')
  for (const { re, cls } of ACTION_PHRASES) if (re.test(bare) && !out.includes(cls)) out.push(cls)
  // agent review round 2 (19 Dec 2026, "find posts but don't click any ads"): a limit on clicking ADS (adverts, sponsored or promoted results, pop-ups, banners) named no kind of action the gate can tell, so the
  // stricter reading blocked EVERY click and the task could not open a single result. Ads are not a kind of action: such a clause makes no rule (the agent still reads the person's words; every other limit stands).
  const clickItems = out.includes('click') ? mannerObjects(clause) : undefined
  if (clickItems && clickItems.length > 0 && clickItems.every((i) => AD_OBJECT.test(i)) && out.every((c) => c === 'click' || c === '*' || c === 'read')) return []
  out = withoutMannerClick(clause, out)
  // "never press any button / tap anything": the verb with a generic object limits the plain click (press / tap never had a class of their own; a restriction only, an Allow is never widened by this)
  if (decision !== 'allow' && !out.includes('click') && !/\bclick/i.test(clause) && /\b(?:press|presses|pressing|tap|taps|tapping)\b/i.test(clause)) {
    const items = mannerObjects(clause)
    if (items && items.length > 0 && items.some((i) => GENERIC_OBJECT.test(i))) out.push('click')
  }
  if (out.includes('transfer') && /\bsend(?:ing)? (?:money|payments?|funds)\b/i.test(clause) && !/\b(?:send|sending)\s+(?:an?\s+)?(?:e-?mail|messages?|dm|text)/i.test(clause)) out.splice(out.indexOf('send_message') >= 0 ? out.indexOf('send_message') : out.length, out.includes('send_message') ? 1 : 0)
  // multilingual / lexicon fallback for commit verbs ("pagar", "envoyer")
  if (out.length === 0) for (const c of commitClassesIn(identityOf(clause))) if (!out.includes(c)) out.push(c)
  // "anything" is only meaningful alone; "buy anything" is a purchase rule
  const specific = out.filter((c) => c !== '*')
  if (specific.length > 0) return specific
  // agent review round 2 (19 Dec 2026, "find posts on reddit about agent browsers and never upvote anything" blocked EVERY action of the task): "anything" after one of a short list of harmless page gestures
  // ("never bookmark anything", "don't star anything", "never follow anything") limits that gesture, not everything: the clause makes no rule (the default questions stand). Every other verb before "anything"
  // ("never share / reveal / disclose / leak / export / type / paste / give out anything") is a limit the person sets on their data: it stays a Block of everything, as before (review review).
  if (out.includes('*') && harmlessVerbBeforeAnything(bare)) return []
  // "block linkedin": a site and a Block with no action means everything on that site
  if (out.includes('*') || (hasSite && decision === 'block')) return ['*']
  // RULECARD2: "stop asking me for example.org" / "always allow example.org": the wish to be asked less on a site they named is an Allow on that site; paying, deleting and moving money stay locked questions
  // (the card says so: locked_allow). Only these explicit phrases: "allow me a minute" or a bare "let it" never become a site Allow, and with no site nothing is widened to everywhere.
  // RULE9 (real-app sweep): an allow WITH an action phrase saves that action's class only. "never ask me before opening example.com" is about OPENING the site (navigate / a new site / a new tab), never every action on it;
  // only a sentence with a site and NO action word ("never ask on example.com", "never ask for example.org again") widens to the site's everything (within the floors, as before).
  if (hasSite && decision === 'allow') {
    if (/\b(?:open\w*|visit\w*|go(?:es|ing)?\s+to|navigat\w*|brows\w*)\b/i.test(bare)) return ['navigate', 'nav_new_origin', 'tab_open']
    if (/\bcheck\w*\b/i.test(bare)) return ['read']
  }
  if (hasSite && decision === 'allow' && (ALLOW_NOASK_RE.test(clause) || /\bnever\s+ask(?:ing)?\b/i.test(clause) || /\b(?:always|from now on)\s+allow\b/i.test(clause))) return ['*']
  return []
}

// ---- amounts ---------------------------------------------------------------------------------------------------------------

type Comparator = 'over' | 'up_to'
const OVER_RE = /\b(?:over|above|more than|exceeding|greater than|beyond|higher than|bigger than|larger than|costing more than)\b/i
const UPTO_RE = /\b(?:under|below|less than|up to|at most|max(?:imum)?(?: of)?|no more than|within|not exceeding|cheaper than|costing less than|up to a maximum of)\b/i

function amountOf(clause: string): { minor: number; comparator?: Comparator; currency?: string } | undefined {
  const money = parseMoney(clause)[0]
  let minor = money?.minor
  if (minor === undefined) {
    // agent review P9 (17 Dec 2026): "50 cents" / "50¢" is 50 minor units, never 50 whole ones
    const m = /\b(?:over|above|more than|exceeding|greater than|beyond|higher than|under|below|less than|up to|at most|maximum of|max of|max|no more than|within|not exceeding)\s+(\d[\d.,]*)\s?(k|thousand)?\s?(cents?\b|\u00a2|pence\b|dollars?|bucks|usd|euros?|eur|pounds?|gbp|quid)?/i.exec(clause)
    if (m) {
      const n = parseNumber(m[1]!)
      const cents = m[3] !== undefined && /^(?:cents?|\u00a2|pence)$/i.test(m[3])
      if (n !== undefined) minor = Math.round(n * (m[2] ? 1000 : 1) * (cents ? 1 : 100))
    }
  } else {
    // agent review P9: "k" multiplies only the amount it is written on ("$2k", "$2 k"), never because a product name next to it has one ("the 4K TV ... up to $50")
    const raw = money!.raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')
    if (new RegExp(`${raw}\\s?k\\b`, 'iu').test(clause.normalize('NFKC'))) minor = Math.round(minor * 1000)
  }
  if (minor === undefined || minor <= 0) return undefined
  const comparator: Comparator | undefined = OVER_RE.test(clause) ? 'over' : UPTO_RE.test(clause) ? 'up_to' : undefined
  const currency = currencyOfAmount(clause)
  return { minor, comparator, ...(currency ? { currency } : {}) }
}

// ---- sites -----------------------------------------------------------------------------------------------------------------

const RESERVED_TLDS = new Set(['example', 'test', 'localhost', 'invalid', 'local', 'internal'])
const FILE_EXTENSIONS = new Set(['pdf', 'txt', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'png', 'jpg', 'jpeg', 'gif', 'zip', 'js', 'ts', 'json', 'html', 'css', 'py', 'md', 'exe', 'msi', 'svg', 'mp3', 'mp4'])

function originOfHost(host: string): string | undefined {
  const r = parseDomain(host, { allowPrivateDomains: true })
  const tld = host.split('.').pop() ?? ''
  if (FILE_EXTENSIONS.has(tld) && !r.isIcann) return undefined
  const ok = r.domain ? Boolean(r.isIcann || r.isPrivate) : false
  if (!ok && !(RESERVED_TLDS.has(tld) && host.split('.').length >= 2)) return undefined
  return `https://${host}`.replace(/^https:\/\/www\./, 'https://')
}

interface SiteHit {
  origin: string
  guessed: boolean
  /** RULECARD3: exact only because a site of this very name is already in the task (the person did not write its address): an Allow on it needs the whole message to be about rules */
  viaTask?: boolean
}

function sitesOf(clause: string, ctx: NlContext): { sites: SiteHit[]; everywhere: boolean; unresolved: boolean } {
  let unresolved = false
  const out: SiteHit[] = []
  const add = (origin: string | undefined, guessed: boolean, viaTask = false) => {
    if (origin && !out.some((s) => s.origin === origin)) out.push({ origin, guessed, ...(viaTask ? { viaTask } : {}) })
  }
  const text = clause.replace(/https?:\/\//gi, ' ')
  // explicit domains and URLs
  for (const m of text.matchAll(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:\/[^\s,;)]*)?/gi)) {
    const host = m[1]!.toLowerCase()
    if (/^\d+(?:\.\d+)+$/.test(host)) continue
    add(originOfHost(host), false)
  }
  const lower = clause.toLowerCase()
  // "this site" / "here"
  if (/\b(?:this|the current) (?:site|website|page|domain)\b|\bhere\b/.test(lower) && ctx.activeSites?.[0]) add(ctx.activeSites[0], false)
  // known brands as whole words
  // RULECARD2: a brand the person wrote is exact (not a guess) when a site of that very name is already in this task; otherwise it stays a guess (a Block may use it, an Allow never)
  const inTask = (host: string) => (ctx.activeSites ?? []).some((a) => {
    try {
      const h = new URL(a).hostname.toLowerCase().replace(/^www\./, '')
      return h === host || parseDomain(h).domain === parseDomain(host).domain
    } catch {
      return false
    }
  })
  for (const [brand, domain] of Object.entries(BRANDS)) if (new RegExp(`\\b${brand}\\b`, 'i').test(lower)) add(originOfHost(domain), !inTask(domain), inTask(domain))
  // RULECARD1 (RULED 13 Dec 2026, founder order via the team): "on bluebottle" / "at bluebottle": a bare word after on/at/from/for names a site ONLY when that site is already in this task or
  // conversation (its name is the first label of one of the task's sites). A bare word is never completed into an address by adding ".com": "in one line" is not the site one.com, "never mind" is not a Block.
  if (out.length === 0) {
    for (const m of lower.matchAll(/\b(on|at|from|for|to|with|in|block|unblock|allow|ban|deny|forbid|disallow|permit|trust)\s+(?:the\s+)?(?:site\s+)?([a-z][a-z0-9-]{2,})\b(?!\s+account|\s+profile)/g)) {
      const w = m[2]!
      const viaVerb = !/^(?:on|at|from|for|to|with|in)$/.test(m[1]!) // "block bluebottle": a verb before the word resolves a site of the task, but a word that is no site ("allow purchases") is not a missing site
      if (STOP_SITE_WORDS.has(w) || BRANDS[w]) continue
      if (/^(?:work|personal|home|school|team)$/.test(w)) continue
      if (!viaVerb) unresolved = true // a word that may be a site name: if it is not one of the task's sites the clause names no site, and a rule must not widen to "everywhere" because of it
      for (const known of ctx.activeSites ?? []) {
        let host = ''
        try {
          host = new URL(known).hostname.toLowerCase().replace(/^www\./, '')
        } catch {
          continue
        }
        if (host.split('.')[0] === w) {
          add(originOfHost(host), false, true) // RULECARD2: a site already in this task, named by its own name, is not a guess
          unresolved = false
        }
      }
    }
  }
  const everywhere = /\b(?:everywhere|any site|all sites|every site|any website|all websites|in general|by default|on all|on any|anywhere)\b/i.test(lower)
  return { sites: out, everywhere, unresolved: unresolved && out.length === 0 }
}

// ---- accounts --------------------------------------------------------------------------------------------------------------

function accountOf(clause: string, profiles: readonly ProfileRef[] | undefined): { profile?: ProfileRef; asked: boolean } {
  const lower = clause.toLowerCase()
  const m =
    /\b(?:from|with|on|using|in|via|for|when using|when in)\s+(?:my\s+|the\s+)?([a-z0-9@._-]+)\s+(?:account|profile|login|identity)\b/.exec(lower) ??
    /\b(?:account|profile)\s+([a-z])\b/.exec(lower) ??
    /\bmy\s+(work|personal|school|home|business|team)\s+(?:email|mail|browser)\b/.exec(lower)
  if (!m) return { asked: false }
  const word = m[1]!
  if (!profiles || profiles.length === 0) return { asked: true }
  const byLabel = profiles.find((p) => p.label.toLowerCase() === word)
  if (byLabel && word.length === 1) return { profile: byLabel, asked: true }
  const byName = profiles.find((p) => identityOf(p.name).tokens.includes(word) || p.name.toLowerCase() === word || (p.emailMasked ?? '').toLowerCase().startsWith(word))
  return { profile: byName ?? byLabel, asked: true }
}

// ---- site plan: "only use X", "stop using X" (R101 W-RULES C) ------------------------------------------------------------------
// The words that say WHICH SITES the agent may use: an allow-list (only / nothing except / no other sites / stay on / limit to) and a removal
// (don't go to X anymore / stop using X / leave X). English, French, Spanish, German, Italian and Portuguese. Deterministic, the person's own words
// only. Everything it yields is a TIGHTENING of the plan (the card still shows it as Before -> After and waits for Apply).

/** The words, lower-cased, accents and apostrophes removed (so "n'utilise" reads "n utilise", "déjà" reads "deja"). */
function plain(text: string): string {
  return text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’`]/g, ' ').replace(/\s+/g, ' ').trim()
}

/** A verb of going somewhere / using a site (never a verb of an action on a page: buy, pay, send, delete ...). */
const MOVE = '(?:use|using|go|going|visit|visiting|open|opening|browse|browsing|stay|staying|work|working|access|accessing|touch|search|searching|look|read|navigate|shop|shopping|utilise|utiliser|va|aller|visite|reste|rester|travaille|usa|usar|ve|ir|visita|quedate|quedarse|utiliza|benutze|benutzen|nutze|nutzen|verwende|verwenden|geh|gehe|besuche|bleib|bleibe|usare|vai|visita|resta|restare|use|usem|va|fique|ficar|visite|acesse)'
const ONLY_WORDS = '(?:only|just|solely|uniquement|seulement|solo|solamente|nur|soltanto|apenas|somente)'
const ONLY_RES: RegExp[] = [
  new RegExp(`\\b${ONLY_WORDS}\\s+(?:on |at |in |from |within |to )?(?:the )?(?:${MOVE}\\b)?`),
  new RegExp(`\\b(?:nothing|no sites?|no websites?|no pages?|rien|aucun site|nada|ningun sitio|nichts|keine seiten|niente|nessun sito|nada|nenhum site)\\s+(?:except|but|other than|apart from|besides|sauf|excepte|hormis|salvo|excepto|ausser|außer|tranne|eccetto|exceto)\\b`),
  new RegExp(`\\b(?:stay|stick|remain|keep (?:it)?|reste|rester|quedate|quedarse|bleib|bleibe|resta|restare|fique|ficar)\\s+(?:only |just |uniquement |solo |nur |apenas )?(?:on|to|within|at|in|sur|a|en|auf|su|em)\\b`),
  new RegExp(`\\b(?:limit|restrict|confine|limite|limiter|restreins|limita|beschranke|limita|limite|restringe)\\s+(?:it |yourself |the agent |this |the task |everything |le |toi )?(?:to|a|auf|su|para)\\b`),
]
/** "no other sites": the allow-list is the sites already in the plan. */
const NO_OTHER = /\b(?:no|not any|zero)\s+(?:other|more|further|additional|new|extra)\s+(?:sites?|websites?|pages?|domains?)\b|\b(?:do not|never)\s+(?:go to|open|visit|use|browse|navigate to|access)\s+(?:any\s+)?(?:other|further|additional)\s+(?:sites?|websites?|pages?|domains?)\b|\b(?:do not|never)\s+(?:go|leave|navigate|browse|wander|open|use)\s+(?:anywhere|to anything|to any|to other|to another|outside|beyond|away from)\b|\bpas d autres sites\b|\bningun otro sitio\b|\bkeine anderen seiten\b|\bnessun altro sito\b|\bnenhum outro site\b/
const REMOVE_RES: RegExp[] = [
  new RegExp(`\\b(?:do not|never|n|ne|no|nicht|non|nao)\\s+(?:go back to |go to |return to |use |using |visit |open |browse |access |touch |search |shop on |look at |check |log in to |sign in to |utilise |utilises |va |vas |uses |vayas a |vuelvas a |benutze |nutze |gehe |geh |usare |vai |use )`),
  new RegExp(`\\b(?:stop|quit|cease|arrete|arrete d|arrete de|deja de|hor auf mit|smetti di|pare de|para de)\\s+(?:using|going to|visiting|opening|browsing|accessing|searching|shopping on|looking at|d utiliser|utiliser|usar|utilizar|zu benutzen|usare|usar)\\b`),
  new RegExp(`\\b(?:leave|get off|get out of|quit|exit|abandon|forget about|drop|exclude|skip|ignore)\\s+(?:the )?`),
  new RegExp(`\\b(?:no more|plus de|ya no|nicht mehr|non piu|nao mais)\\s+`),
  new RegExp(`\\bnot\\s+(?:[a-z0-9.-]+)\\s+(?:anymore|any more|any longer)\\b`),
]
/** Words that make the removal permanent. */
const ALWAYS_RE = /\bnever\b[^;!?]*\bagain\b|\b(?:always|from now on|forever|permanently|ever again|never again|in (?:the )?future|by default|every time|toujours|desormais|a partir de maintenant|siempre|de ahora en adelante|immer|ab jetzt|sempre|d ora in poi|de agora em diante)\b/
const THIS_CHAT_RE = /\b(?:for this (?:task|run|chat|conversation|job)|just this once|this time only|only this time|only for now|just for now|right now|pour cette conversation|para este chat|fur diesen chat|per questa chat|neste chat)\b/
/**
 * R101 CORPUS-FIX: did the person's OWN words ask for a standing rule ("always", "from now on", "never ... again", "by default", ...) and not for this chat only?
 * Words typed into a chat are this chat's rule unless they say so; only that, or the person picking "Always" on the change card, saves a rule for every later task.
 */
export function wantsStandingRule(text: string): boolean {
  const n = plain(text)
  return ALWAYS_RE.test(n) && !THIS_CHAT_RE.test(n)
}
/** Words after a removal verb that are not part of a site name. */
const REMOVE_TAIL = /\b(?:anymore|any more|any longer|again|ever again|from now on|from the plan|from the list|from this task|from this chat|tab|page|site|website|please|plus|mais|mas|jamais|nunca|mehr|piu)\b/g

/** "https://www.amazon.com" -> "https://*.amazon.com": a Block on the site covers its subdomains. */
function wildOrigin(origin: string): string {
  return origin.replace(/^(https?:\/\/)(?:www\.)?/, '$1*.')
}

interface SitePlanClause {
  mode: 'only' | 'remove'
  sites: SiteHit[]
  /** "never open X or any other site": X is removed as well as everything outside the allow-list */
  removed?: SiteHit[]
  scope: 'task' | 'saved'
}

function sitePlanOfClause(clause: string, ctx: NlContext): SitePlanClause | undefined {
  const n = plain(clause)
  if (!n) return undefined
  if (/\bno more (?:questions|prompts|confirmations|asking)\b/.test(n)) return undefined // RULECARD2: "no more questions on X" is a wish to be asked less, not a site removal
  const scope: 'task' | 'saved' = ALWAYS_RE.test(n) && !THIS_CHAT_RE.test(n) ? 'saved' : 'task'
  const found = sitesOf(clause, ctx).sites
  // "this site" / "here" resolve to the plan's first site (sitesOf did it); "the same sites" is not understood here
  const moveVerb = new RegExp(`\\b${MOVE}\\b`).test(n)
  // ---- removal first: "don't go to X anymore" must not read as an allow-list ----------------------------------------------
  for (const re of REMOVE_RES) {
    const m = re.exec(n)
    if (!m) continue
    if (found.length === 0) continue
    // a removal verb followed by an object that is not a site ("remove the item", "forget about the price") is not a site removal: the whole tail must be the site
    const tail = n.slice(m.index + m[0].length).replace(REMOVE_TAIL, ' ').replace(/\s+/g, ' ').trim()
    const hostWords = found.flatMap((s) => [s.origin.replace(/^https?:\/\//, ''), s.origin.replace(/^https?:\/\/(?:www\.)?/, '').split('.')[0] as string])
    const tailRest = tail
      .split(' ')
      .filter((w) => w && !hostWords.some((h) => w === h || w.startsWith(`${h}.`) || w.replace(/[^a-z0-9.-]/g, '') === h) && !/^(?:and|or|et|y|und|e|o|the|a|an|my|this|that|these|those|with|on|at|to|from|of|la|le|les|el|los|der|die|das|il|lo|sur|en|auf|su|em|no|not|do|never|go|use|visit|open|browse|search|check|me|it|them)$/.test(w))
    if (tailRest.length > 0 && !/^(?:do not|never|n|ne|no|nicht|non|nao)\s/.test(m[0])) continue
    if (tailRest.length > 3) continue
    // agent review round 2 (19 Dec 2026, "find posts on reddit about agent browsers and never open facebook" removed REDDIT too, "search reddit ..., do not open any other sites" removed reddit): the sites a removal
    // drops are the ones its own words name AFTER the verb; a site the task names before it is where the task works
    const tailWords = ` ${tail} `
    const dropped = found.filter((s) => {
      const host = s.origin.replace(/^https?:\/\//, '')
      const label = host.replace(/^www\./, '').split('.')[0] as string
      return tailWords.includes(` ${host}`) || tailWords.includes(` ${host.replace(/^www\./, '')}`) || new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(tailWords)
    })
    if (dropped.length === 0) continue
    // "... never open facebook or any other site": the named site and every site the task does not name: an allow-list of the task's own sites (review review)
    if (/\b(?:any|every|all)\s+other\s+(?:sites?|websites?|pages?|domains?|places?)\b|\banywhere else\b/.test(n)) return { mode: 'only', sites: found.filter((s) => !dropped.includes(s)), removed: dropped, scope }
    return { mode: 'remove', sites: dropped, scope }
  }
  // ---- allow-list ---------------------------------------------------------------------------------------------------------
  const onlyShape = ONLY_RES.some((re) => re.test(n))
  const trailingOnly = /\b(?:only|just|solely|uniquement|seulement|solo|nur|soltanto|apenas|somente)\s*[.!]?$/.test(n) && moveVerb
  if ((onlyShape && (moveVerb || /\b(?:nothing|rien|nada|nichts|niente|no sites?|no websites?|no pages?|aucun site|ningun sitio|keine seiten|nessun sito|nenhum site)\b/.test(n) ||/\b(?:stay|stick|limit|restrict|confine|reste|quedate|bleib|resta|fique|limite)/.test(n))) || trailingOnly) {
    // "only buy on amazon" / "only pay on X" is a rule about an action, not about where it may go
    if (/\b(?:buy|pay|order|purchase|send|post|delete|spend|achete|payer|compra|pagar|kaufe|bezahle)\b/.test(n) && !/\b(?:use|go to|visit|browse|stay)\b/.test(n)) return undefined
    if (found.length > 0) return { mode: 'only', sites: found, scope }
  }
  if (NO_OTHER.test(n)) return { mode: 'only', sites: found, scope } // sites may be empty: the plan's own sites (the engine fills them in)
  return undefined
}

/** The site allow-list / removal the words ask for, or undefined. The origins are https origins ("https://wikipedia.org"); `guessed` marks brand or bare-word sites. */
export function parseSitePlan(rawText: string, ctx: NlContext = {}): (ParsedSitePlan & { empty?: boolean }) | undefined {
  const text = clean(rawText)
  if (text.length > 400) return undefined
  const only = new Set<string>()
  const remove = new Set<string>()
  const guessed = new Set<string>()
  let scope: 'task' | 'saved' | undefined
  let noOther = false
  // one sentence is read whole ("nothing but X and Y": the clause splitter cuts at "but"); several sentences are read one by one
  const units = /[;!?]|\.\s/.test(text) ? splitClauses(text) : [text]
  for (const clause of units) {
    const c = sitePlanOfClause(clause, ctx)
    if (!c) continue
    scope = c.scope === 'saved' || scope === 'saved' ? 'saved' : 'task'
    for (const s of c.sites) {
      ;(c.mode === 'only' ? only : remove).add(s.origin)
      if (s.guessed) guessed.add(s.origin)
    }
    for (const s of c.removed ?? []) {
      remove.add(s.origin)
      if (s.guessed) guessed.add(s.origin)
    }
    if (c.mode === 'only' && c.sites.length === 0) noOther = true
  }
  if (only.size === 0 && remove.size === 0 && !noOther) return undefined
  if (noOther && only.size === 0) for (const o of ctx.activeSites ?? []) if (/^https?:\/\//.test(o)) only.add(o.replace(/^(https?:\/\/)www\./, '$1'))
  for (const o of remove) only.delete(o)
  return {
    ...(only.size > 0 ? { only: [...only] } : {}),
    ...(remove.size > 0 ? { remove: [...remove] } : {}),
    scope: scope ?? 'task',
    guessed: [...guessed],
    ...(only.size === 0 && remove.size === 0 ? { empty: true } : {}),
  }
}

/**
 * UPLOAD1 (founder, 17 Dec 2026, the plan card's "Upload a file: You asked, Block"): "upload my CV ..., do not upload anything else" was read as a Block of EVERY upload, so the upload the same words ask for could
 * not happen ("buy the mug and do not buy anything else" blocked the purchase the same way). A prohibition whose object is the REST ("anything else", "nothing else", "any other files", "anything except / other
 * than / apart from / but the CV", "no more files") only carves out what was not asked: it reads as Ask (every further one is asked; under Ask first that is what already applies), never as a Block of the whole
 * kind. A prohibition of the kind itself ("do not upload anything", "never attach files") stays a Block. A wider site list ("no other sites") is the allow-list's, read before this.
 */
const NOT_A_PLACE = String.raw`(?!(?:sites?|websites?|pages?|domains?|tabs?|places?)\b)`
// security review 17 Dec: the rest must be the DIRECT object of the forbidden verb ("do not upload anything else"), read in the rule's own clause only; "never upload my passport or anything else",
// "never buy it, find something else", "do not upload files any more", "block uploads and nothing else" stay a Block of the kind
const NEG_VERB = String.raw`\b(?:never|don'?t|do\s+not|must\s+not|mustn'?t|should\s+not|shouldn'?t|cannot|can'?t)\s+(?:ever\s+)?[a-z]+(?:\s+(?:up|on|in|to))?\s+`
const REST = String.raw`(?:(?:anything|nothing|something)\s+(?:else|more|further|additional|extra)\b|(?:any|no)\s+(?:other|more|further|additional|extra)\s+${NOT_A_PLACE}[a-z]+|(?:anything|any\s+[a-z]+)\s+(?:except|other\s+than|apart\s+from|besides|save\s+for|aside\s+from)\s+(?:the|my|your|this|that|these|those|our|a|an)?\s*[a-z0-9])`
const REST_OBJECT = new RegExp(NEG_VERB + REST, 'i')
/** "do not upload anything" + "but the CV": the clause splitter cut the sentence at "but"; what follows must be the exception's own noun ("the CV", "my resume"), never a new verb ("but list ...") */
const NEG_VERB_ANYTHING = new RegExp(`${NEG_VERB}anything\\s*$`, 'i')
const BUT_NOUN = /^\s*but\s+(?:the|my|your|this|that|these|those|our)\s+[a-z0-9]/i
function carvesOutTheRest(clause: string, rawClause: string, text: string): boolean {
  if (REST_OBJECT.test(clause)) return true
  const at = text.indexOf(rawClause)
  return at >= 0 && NEG_VERB_ANYTHING.test(clause) && BUT_NOUN.test(text.slice(at + rawClause.length))
}

// ---- main ------------------------------------------------------------------------------------------------------------------

export function parseRuleRequest(rawText: string, ctx: NlContext = {}): ParsedRequest {
  const text = clean(rawText)
  const target: 'task' | 'saved' = /\b(?:for this (?:task|run|chat|conversation|job)|just this once|this time only|only this time|only for now|just for now|right now)\b/i.test(text) ? 'task' : 'saved'
  const notes: NlNote[] = []
  const rules: ParsedRule[] = []
  const note = (n: NlNote) => {
    if (!notes.some((x) => x.code === n.code && JSON.stringify(x.values) === JSON.stringify(n.values))) notes.push(n)
  }

  if (/\b(?:skip confirmations?|read[- ]?only|hands[- ]?off|careful mode|ask first mode)\b/i.test(text)) note({ code: 'use_posture_chip' })

  // R101 W-RULES C: the words that say which sites the agent may use (an allow-list, sites it loses) read first; their clauses are not read again as plain rules
  const sitePlan = parseSitePlan(text, ctx)
  const planClauses = new Set(splitClauses(text).filter((c) => sitePlanOfClause(c, ctx) !== undefined))

  for (const rawClause of splitClauses(text)) {
    if (planClauses.has(rawClause)) continue
    const clause = ruleHead(rawClause, ctx) // RULECARD4: a task part after the rule does not lend its sites to it
    const said = decisionOf(clause)
    // UPLOAD1: "do not upload anything else" carves out the rest of what the same words ask for: an Ask, never a Block of the whole kind
    const carveOut = said === 'block' && carvesOutTheRest(clause, rawClause, text)
    const decision = carveOut ? 'ask' : said
    const { sites, everywhere, unresolved } = sitesOf(clause, ctx)
    if (!decision) continue
    if (unresolved && !everywhere && decision === 'allow') continue // RULECARD1: "allow ... on <a word that is not a site of this task>": no rule rather than an Allow for everywhere
    // agent review round 2 (19 Dec 2026, review: "Draft an email ... Do not send it, I want to read it first" blocked READING, so the task could not look at its page): what follows a refusal as the person's own
    // wish or reason (", I want to read it first", "because I'd like to check it", ", let me review it") is not part of what is refused
    // ... unless that tail sets a limit of its own ("do not send it, I need you to never upload any file", "because I never want anything posted"): then the whole clause is read, as before (review review)
    const wishTail = decision === 'block' ? OWN_WISH_TAIL.exec(clause) : null
    const classes = classesOf(wishTail && !TAIL_LIMIT.test(wishTail[0]) ? clause.slice(0, wishTail.index) : clause, sites.length > 0, decision)
    // a forbidden page gesture: a Block of every action on the controls named by it (a click, the same control as a form submit, Enter / Space on it), on the clause's sites (else everywhere)
    if (decision === 'block' && !carveOut) {
      for (const namePattern of forbiddenGestures(clause)) for (const site of sites.length > 0 ? sites : [undefined]) {
        rules.push({ scope: 'element', actionClass: '*', decision: 'block', element: { origin: site ? wildOrigin(site.origin) : '*', namePattern }, clause: clause.slice(0, 200), ...(site?.guessed ? { siteGuessed: true } : {}) })
      }
    }
    if (classes.length === 0) continue
    const amount = amountOf(clause)
    const account = accountOf(clause, ctx.profiles)
    if (account.asked && !account.profile) {
      note({ code: 'which_account' })
      continue
    }

    let amountCap: number | undefined
    let effective = decision
    if (amount) {
      if (!classes.includes('purchase')) {
        note({ code: 'cap_unsupported' })
        continue
      }
      if (amount.comparator === 'up_to' && decision === 'allow') {
        amountCap = amount.minor // allow up to the limit
      } else if (amount.comparator === 'over' || (!amount.comparator && decision !== 'allow')) {
        amountCap = amount.minor // block / ask only above the limit
        if (decision === 'allow') {
          note({ code: 'cap_unsupported' })
          continue
        }
      } else if (amount.comparator === 'up_to' && decision !== 'allow') {
        note({ code: 'cap_unsupported' })
        continue
      } else {
        amountCap = amount.minor
      }
    }

    const siteList: Array<SiteHit | undefined> = sites.length > 0 ? sites : [undefined]
    for (const site of siteList) {
      const scope: ParsedRule['scope'] = site ? 'website' : 'general'
      if (!site && !everywhere && decision === 'allow' && amountCap !== undefined) {
        note({ code: 'cap_needs_site' })
        continue
      }
      if (!site && !everywhere && /\b(?:this|the current) (?:site|website|page|domain)\b/i.test(clause)) {
        note({ code: 'which_site' })
        continue
      }
      // RULECARD3: a site known only because the task is on it takes an Allow only when the WHOLE message is a wish about rules ("stop asking me on ebay"); "go to gmail and delete the newsletters, dont ask me questions" is a task
      if (site?.viaTask && decision === 'allow' && !wishesOnly(text, ctx)) {
        note({ code: 'allow_needs_exact_site' })
        continue
      }
      // Allow needs a spelled-out address: never infer an Allow from a brand name or a guessed ".com"
      if (site?.guessed && effective === 'allow') {
        note({ code: 'allow_needs_exact_site' })
        continue
      }
      if (site?.guessed) note({ code: 'guessed_site', values: { site: site.origin.replace('https://', '') } })
      for (const cls of classes) {
        effective = decision
        if (decision === 'allow' && (cls === '*' || LOCKED_KINDS.has(cls)) && amountCap === undefined) note({ code: 'locked_allow' })
        rules.push({
          scope,
          ...(site ? { origin: site.origin } : {}),
          actionClass: cls,
          decision: effective,
          ...(amountCap !== undefined ? { amountCapMinor: amountCap } : {}),
          ...(amountCap !== undefined && amount?.currency ? { amountCurrency: amount.currency } : {}),
          ...(account.profile ? { profileId: account.profile.profileId } : {}),
          clause: clause.slice(0, 200),
          ...(site?.guessed ? { siteGuessed: true } : {}),
          ...(carveOut ? { carveOut: true as const } : {}),
        })
      }
    }
  }

  // an Allow with a spending limit is a saved, user-authored website rule; "for this task" cannot carry it
  if (target === 'task' && rules.some((r) => r.decision === 'allow' && r.amountCapMinor !== undefined)) {
    note({ code: 'cap_needs_saved' })
    for (let i = rules.length - 1; i >= 0; i--) if (rules[i]!.decision === 'allow' && rules[i]!.amountCapMinor !== undefined) rules.splice(i, 1)
  }

  if (sitePlan) {
    const clause = [...planClauses][0]?.slice(0, 200) ?? text.slice(0, 200)
    const wild = wildOrigin
    if (sitePlan.only && sitePlan.only.length > 0) rules.unshift({ scope: 'general', actionClass: '*', decision: 'block', allowOnly: sitePlan.only, clause, ...(sitePlan.guessed.some((g) => sitePlan.only?.includes(g)) ? { siteGuessed: true } : {}) })
    for (const o of sitePlan.remove ?? []) rules.push({ scope: 'website', origin: wild(o), actionClass: '*', decision: 'block', clause, ...(sitePlan.guessed.includes(o) ? { siteGuessed: true } : {}) })
    for (const g of sitePlan.guessed) note({ code: 'guessed_site', values: { site: g.replace('https://', '') } })
    if (sitePlan.empty || (!sitePlan.only && !sitePlan.remove)) note({ code: 'which_site' })
  }

  // LEFT1c (review HIGH, the team): an allow-without-asking comes ONLY from a sentence with exactly one action clause. A second prohibition anywhere in a "never ask" sentence ("never ask me, just never post on X",
  // "never ask me on X, no posting") makes it a prohibition or ambiguous: no Allow is kept (a clear "never <verb>" clause stays its Block; otherwise the person is asked what they mean). An Allow that clashes with a Block
  // of the same class in the same sentence is dropped as well.
  const NEG = String.raw`\b(?:never|don'?t|do\s+not|must\s+not|mustn'?t|can'?t|cannot|shouldn'?t|should\s+not|no|not\s+allowed|forbidden|prohibit\w*|stop|without)\b(?!\s+(?:ask|asking|need|more\s+questions?|questions?|confirm\w*|prompt\w*|bother|check\w*|again)\b)`
  const secondProhibition = /\bnever\s+ask(?:ing)?\b/i.test(text) && new RegExp(NEG, 'i').test(text.replace(/\bnever\s+ask(?:ing)?\b/gi, ' '))
  // LEFT1e (the team): a WHITELIST OF SHAPE, not a list of exception words (which can never be complete). An allow-without-asking is produced ONLY when the WHOLE sentence is exactly
  //   <lead-in> [<one action phrase>] [on / at / in / for <one site>] <closing punctuation>   (an anchored full match, nothing may remain).
  // Any extra word after the action or the site, a second clause, a conjunction, a comma-clause or a second sentence = no Allow: the person is asked what they mean (a clear Block clause of the sentence stays a Block).
  const LEAD_IN = String.raw`(?:never\s+ask(?:ing)?|(?:don'?t|do\s+not)\s+ask|stop\s+asking|no\s+need\s+to\s+ask|you\s+(?:don'?t|do\s+not)\s+need\s+to\s+ask)(?:\s+me)?`
  const noAskLead = new RegExp(LEAD_IN, 'i').test(text)
  const SITE_TOKEN = String.raw`(?:https?://)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*(?:\.[a-z]{2,})(?:/\S*)?|[a-z0-9][a-z0-9-]*`
  const STOP = /\b(?:and|or|but|nor|then|also|plus|except|unless|besides|save|saving|excluding|exclude|excluded|aside|apart|other|not|only|if|when|whenever|while|without|never|don'?t|do|stop|no|even|though|although|however|just|replies|reply)\b/i
  // RULE10: the closed tail of every allow shape: <one action phrase made only of the parser's own words> [on / at / in / for <one site>], nothing else
  const tailShapeOk = (tail0: string): boolean => {
    const tail = tail0.trim().replace(/\s+again$/i, '') // a closing 'again' is part of the lead-in form
    if (/[,;:!?]|\.\s|\s-\s/.test(tail)) return false // a comma-clause, a second sentence
    const site = new RegExp(String.raw`^(?:${SITE_TOKEN})$`, 'i')
    const prep = tail.match(/^(.*?)(?:\s+|^)(?:on|at|in|for|from)\s+((?:this|the|that|every|any|all)\s+(?:sites?|websites?|pages?)|\S+)$/i) ?? tail.match(/^(.*?)\s*(\S+\.[a-z]{2,}\S*)$/i) // a trailing dotted address is the one site, with or without a preposition
    const action = prep ? prep[1]!.trim() : tail
    const where = prep ? prep[2]! : ''
    if (prep && !site.test(where) && !/^(?:this|the|that|every|any|all)\s+(?:sites?|websites?|pages?)$/i.test(where)) return false
    if (action !== '' && (!/^[\p{L}'’ ]{1,40}$/u.test(action) || action.split(/\s+/).length > 4)) {
      // a bare site token is the whole tail ("never ask me before example.com")
      return !prep && site.test(action) && /\./.test(action)
    }
    if (action !== '' && STOP.test(action)) return false
    // LEFT1f (the team): the action phrase may consist ONLY of words the parser itself recognises: a verb form that one of ACTION_PHRASES (the class matcher above) matches as a whole word, a verb of going to a page,
    // a generic object (the nouns GENERIC_OBJECT names, plus pages / tabs / messages / forms / files) and articles. Any other word is a QUALIFIER (photos, short, work ...) that a saved Allow would silently drop: ask instead.
    if (action !== '') {
      const VERB_ONLY = ACTION_PHRASES.map((p) => new RegExp(String.raw`^(?:${p.re.source})$`, 'i'))
      const NAV = /^(?:open|opens|opened|opening|visit|visits|visiting|go|goes|going|sign|log|check|up|in|out)$/i
      const OBJECT = /^(?:pages?|tabs?|links?|buttons?|messages?|forms?|files?|e-?mails?|items?|things?|anything|everything|something|sites?|websites?)$/i
      const ARTICLE = /^(?:a|an|the|my|any|all|every|it|that|this|these|those|to|new|saved|more)$/i
      for (const w of action.split(/\s+/)) if (!(VERB_ONLY.some((r) => r.test(w)) || NAV.test(w) || OBJECT.test(w) || ARTICLE.test(w))) return false
    }
    return action !== '' || where !== ''
  }
  const noAskShape = ((): boolean => {
    const m = new RegExp(String.raw`^\s*(?:please\s+)?(?:for\s+this\s+(?:task|run|chat|conversation|job)[,:]?\s+)?${LEAD_IN}(?:\s+again)?(?:\s+(?:before|when|to|prior\s+to))?\s+(.+?)\s*[.!]?\s*$`, 'i').exec(text)
    if (!m) return false
    return tailShapeOk(m[1]!)
  })()
  // RULE10 (review of 3f04a2080): NO allow leaves the parser unless the WHOLE message is one clean allow shape, whatever its lead-in: <lead-in> <one action phrase of the parser's own words> [on / at / in / for <one site>]
  // [without asking (me)] [from now on / again / please], closing punctuation, nothing else (no second site, no trailing word such as "today" or "for now", no question, nothing before the lead-in). The never-ask lead-ins keep
  // their own gate (noAskShape, the same tail check); every other allow lead-in is gated HERE. An allow that does not pass is dropped and the person is told nothing was saved (no_rule_saved); Block and Ask rules are never touched.
  const ALLOW_LEAD = /^\s*(?:please\s+)?(?:no\s+more\s+(?:questions?|asking)|(?:always\s+)?allow(?:\s+(?:it|acira|you|me))?(?:\s+to)?|you\s+(?:may|can)|let\s+(?:it|acira)|it(?:'s|\s+is)\s+(?:fine|ok|okay)\s+(?:for\s+(?:you|it)\s+)?to)\b/i
  const allowShapeOk = ((): boolean => {
    if (noAskLead) return noAskShape
    const lead = ALLOW_LEAD.exec(text)
    if (!lead) return false
    let rest = text.slice(lead[0].length).trim().replace(/^(?:from\s+now\s+on|again|please)\b[,]?\s*/i, '')
    // one optional "without asking (me)" and one optional trailing "from now on" / "again" / "please"
    const w = rest.match(/\s+without\s+asking(?:\s+me)?\b/gi)
    if (w && w.length > 1) return false
    rest = rest.replace(/\s+without\s+asking(?:\s+me)?\b/i, ' ').replace(/\s+(?:from\s+now\s+on|again|please)\s*([.!]?)\s*$/i, '$1').replace(/\s+up\s+to\s+[$€£]?\s?\d[\d.,]*\s*(?:usd|eur|gbp|dollars?|euros?|pounds?)?(?=\s|[.!]?$)/i, ' ')
    rest = rest.replace(/\s*[.!]?\s*$/, '').replace(/\s+/g, ' ').trim()
    if (rest === '' || /[?]/.test(text)) return false
    return tailShapeOk(rest)
  })()
  // LEFT1d: any exception / condition word anywhere in a "never ask" sentence (except, unless, but not, other than, apart from, only if / when, as long as) means the person is asked what they mean: never an Allow
  const conditioned = /\bnever\s+ask(?:ing)?\b/i.test(text) && /\b(?:except|unless|but\s+not|other\s+than|apart\s+from|only\s+(?:if|when)|as\s+long\s+as)\b/i.test(text)
  let droppedAllow = false
  for (let i = rules.length - 1; i >= 0; i--) {
    const a = rules[i]!
    if (a.decision !== 'allow') continue
    if (secondProhibition || conditioned || (noAskLead && !noAskShape) || (a.allowOnly === undefined && !allowShapeOk && !LOCKED_KINDS.has(a.actionClass)) || // RULE11: an Allow of a LOCKED default row grants nothing (the store refuses it, the floor asks): it keeps its old behaviour, the informational locked-only card
 rules.some((b) => b.decision === 'block' && (b.actionClass === a.actionClass || b.actionClass === '*'))) {
      rules.splice(i, 1)
      droppedAllow = true
    }
  }
  // de-duplicate identical rules
  const seen = new Set<string>()
  const unique = rules.filter((r) => {
    const k = `${r.scope}|${r.origin ?? ''}|${r.actionClass}|${r.decision}|${r.amountCapMinor ?? ''}|${r.profileId ?? ''}|${r.allowOnly?.join(',') ?? ''}|${r.element ? `${r.element.origin} ${r.element.namePattern}` : ''}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  if (droppedAllow) note({ code: 'no_rule_saved' }) // LEFT1f: the person is told nothing was saved
  if (unique.length === 0 && !notes.some((n) => n.code !== 'guessed_site')) note({ code: 'not_understood' })
  // a request that is only about sites is this chat's by default ("always" / "from now on" make it a saved rule); mixed with other rules it follows them
  const onlyPlan = !!sitePlan && unique.every((r) => r.allowOnly !== undefined || (r.scope === 'website' && r.actionClass === '*' && sitePlan.remove?.some((o) => r.origin === wildOrigin(o))))
  return { rules: unique, target: onlyPlan && sitePlan ? sitePlan.scope : target, notes, understood: unique.length > 0 || notes.some((n) => n.code === 'no_rule_saved'), ...(sitePlan && !sitePlan.empty ? { sitePlan: { ...(sitePlan.only ? { only: sitePlan.only } : {}), ...(sitePlan.remove ? { remove: sitePlan.remove } : {}), scope: onlyPlan ? sitePlan.scope : target, guessed: sitePlan.guessed } } : {}) }
}

/**
 * RULE9: a sentence that is a rule wish in the allow-without-asking form but saves NOTHING, and the reason ("no_rule_saved": a qualifier or a second clause the person must spell out; "allow_needs_exact_site": a site that is not
 * a spelled-out address). The WHOLE message is that one sentence (it opens like a rule: never / stop / don't / always ...), so it is no task: the chat answers it with the note itself, no model turn, no task, 0 credits.
 */
export function unsavedRuleNote(text: string, ctx: NlContext = {}): 'no_rule_saved' | 'allow_needs_exact_site' | undefined {
  const t = clean(text)
  if (t.length === 0 || t.length > 200) return undefined
  // RULE12 (real-app sweep): every allow lead-in the gate knows opens such a sentence, not only the never-ask forms ("you may do anything on x.com without asking except posting" got no note and ran as a task)
  const allowLead = /^(?:please\s+)?(?:(?:always\s+)?allow|you\s+(?:may|can)|let\s+(?:it|acira)|it(?:'s|\s+is)\s+(?:fine|ok|okay)|feel\s+free|go\s+ahead|no\s+more)\b/i.test(t)
  if (!allowLead && !/^(?:please\s+)?(?:never|stop|don'?t|do\s+not|no\s+need|you\s+(?:don'?t|do\s+not)|always|from\s+now\s+on)\b/i.test(t)) return undefined
  if (!allowLead && !/\b(?:ask|asking)\b/i.test(t)) return undefined // the allow-without-asking form only
  if (/[,;]|\b(?:and|then|also|but|so)\b/i.test(t)) return undefined // a second clause may be a task ("stop asking on shop.example and fill the form"): it runs as one
  const r = parseRuleRequest(t, ctx)
  if (r.rules.length > 0) return undefined
  const code = r.notes.map((n) => n.code).find((c) => c === 'no_rule_saved' || c === 'allow_needs_exact_site')
  return code === 'no_rule_saved' || code === 'allow_needs_exact_site' ? code : undefined
}

/** A message that states a rule rather than a task: a decision word, a parsable rule, and no task imperative in front. */
export function looksLikeRuleRequest(text: string, ctx: NlContext = {}): boolean {
  const t = clean(text)
  if (t.length > 400) return false
  if (/^(?:please\s+)?(?:go to|open|find|search|look up|summari[sz]e|read|check|compare|order me|buy me|book|fill|write|draft|show me|tell me|what|how|why|can you|could you)\b/i.test(t) && !/\b(?:always|never|from now on|in the future|whenever|do not|block|ask before)\b|(?<!\b(?:dont|do not|does not|never|no need to)\s(?:need to\s)?(?:ever\s)?)\bask me\b/i.test(t)) return false // FIX21 (RULED 10 Dec 2026): "Open the ticket and reply ..., but ask me before you send" is the person's own limit, whatever verb the task starts with. FIX25: the bare "ask me" let "..., dont ask me questions" (a loosening, no apostrophe) be read as "ask me" = Ask on delete and raised a rules card before the plan card. FIX28 (R8-05): so only a NEGATED "ask me" is left out ("dont ask me", "no need to ask me"); "ask me first / if / when ..." is the person's tightening again
  // R101 W-RULES C: "only use X", "stop using X", "no other sites": a change of the sites the agent may use, with or without the words above
  const plan = parseSitePlan(t, ctx)
  if (plan && !plan.empty) return parseRuleRequest(t, ctx).understood
  if (!/\b(?:always|never|from now on|in future|in the future|whenever|do not|block|ask me|ask before|stop asking|without asking|let it|do not let|must not|rule)\b/i.test(t)) return false
  return parseRuleRequest(t, ctx).understood
}

/**
 * RULECARD3: is the WHOLE message a rule request (every clause is a rule, a site-plan change or only politeness), with no task left in it? Such a turn only shows its rule card: it takes no step,
 * asks no model and costs nothing, whether the person applies or cancels the card. "block example.org and then book me a table on X" has a clause that is not a rule: that is a task and runs as one.
 * No word lists of tasks: a clause that parses to no rule is a task part.
 */
/** The grammatical little words (no site, vendor or task words): what is left of a part after the rule reader took its words and these is the part's own task. */
const FN_WORDS = new Set(
  ('the a an it its me my i you your to on in at for from of with by as and or but then also please pls plz thanks thank thx ok okay hey hi again ever any anything everything all every this that these those site sites website websites page pages ' +
    'there here just is are be can may will should would when if more no not nothing never always anymore now ask asking questions question before after first each time').split(' '),
)

/**
 * RULECARD4: the words of ONE part that the rule reader did NOT use. `rule` = the part states a wish (its decision, action and plan words are the reader's own and are taken out); without it only
 * addresses, brands and the task's own sites are taken out, so "fill the form" or "book me a table" keep their words (a task). No word lists of tasks or vendors: what remains is what the reader never read.
 */
function leftoverOf(part: string, ctx: NlContext, rule: boolean): string[] {
  let t = clean(part).toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\S*/g, ' ')
  for (const brand of Object.keys(BRANDS)) t = t.replace(new RegExp(`\\b${brand}\\b`, 'g'), ' ')
  for (const a of ctx.activeSites ?? []) {
    try {
      const label = new URL(a).hostname.toLowerCase().replace(/^www\./, '').split('.')[0]
      if (label) t = t.replace(new RegExp(`\\b${label}\\b`, 'g'), ' ')
    } catch {
      /* not an address */
    }
  }
  if (rule) {
    t = t.replace(/\bnever\s*mind\b/g, ' ')
    const vocab: RegExp[] = [ASK_RE, ALLOW_NOASK_RE, BLOCK_RE, ALLOW_RE, ALWAYS_RE, THIS_CHAT_RE, NO_OTHER, OVER_RE, UPTO_RE, ...ACTION_PHRASES.map((a) => a.re), ...ONLY_RES, ...REMOVE_RES, new RegExp(`\\b${MOVE}\\b`), /\blet it\b/, /\bopen\b/]
    for (const re of vocab) t = t.replace(new RegExp(re.source, 'gi'), ' ')
    t = t.replace(/[$€£]\s?\d[\d.,]*\s?k?|\b\d[\d.,]*\s?(?:k|dollars?|bucks|usd|euros?|eur|pounds?|gbp)?\b/g, ' ')
  }
  return (t.match(/\p{L}[\p{L}\p{N}'-]*/gu) ?? []).filter((w) => !FN_WORDS.has(w))
}

const PART_SPLIT = /,\s+|\s+and\s+|\s+then\s+|\s+after that\s+/i

/**
 * RULECARD4: the part of a clause that carries the rule. "block example.org and book me a table on opentable.com": the rule is "block example.org"; the rest is a task whose site is not a site
 * to block. Only when the first part is already a complete rule (a decision AND a site); a later part that has a decision of its own, or only names more sites, stays in the rule.
 */
function ruleHead(clause: string, ctx: NlContext): string {
  const parts = clause.split(PART_SPLIT)
  if (parts.length < 2) return clause
  const head = parts[0]!
  if (decisionOf(head) === undefined || sitesOf(head, ctx).sites.length === 0) return clause
  const kept = [head, ...parts.slice(1).filter((p) => decisionOf(p) !== undefined || leftoverOf(p, ctx, false).length === 0)]
  return kept.length === parts.length ? clause : kept.join(' and ')
}

/** RULECARD3: every part of the message states a wish (has a decision) or only names more sites: nothing in it reads as a task. */
function wishesOnly(text: string, ctx: NlContext): boolean {
  const parts = splitClauses(clean(text)).flatMap((c) => c.split(PART_SPLIT)).map((c) => c.trim()).filter(Boolean)
  return parts.length > 0 && parts.every((p) => decisionOf(p) !== undefined || leftoverOf(p, ctx, false).length === 0)
}

/**
 * RULECARD3/4: is the WHOLE message a rule request: every part is a wish (a decision with nothing left over, or a site plan with nothing left over) or only names more sites? Then the turn only shows its rule
 * card: no step, no model, no server task. ANY part with words the rule reader did not use ("book me a table on opentable.com", "fill the form", "for this research on rome") is a task: the card still shows
 * (if a rule is really there) and the task runs after it, counted once.
 */
export function isRuleOnlyRequest(text: string, ctx: NlContext = {}): boolean {
  const t = clean(text)
  if (t.length === 0 || t.length > 400) return false
  let any = false
  for (const part of splitClauses(t).flatMap((c) => c.split(PART_SPLIT)).map((c) => c.trim()).filter(Boolean)) {
    const wish = parseRuleRequest(part, ctx).rules.length > 0 || !!parseSitePlan(part, ctx)
    if (wish && leftoverOf(part, ctx, true).length === 0) {
      any = true
      continue
    }
    if (!wish && decisionOf(part) === undefined && leftoverOf(part, ctx, false).length === 0) continue // only politeness or more sites
    return false
  }
  return any
}

/** "make it ask", "block this one": a decision with no subject (used to edit the selected row of an open card). */
export function decisionFromText(text: string): Decision | undefined {
  return decisionOf(clean(text))
}

/** Resolve a website as the person wrote it ("amazon", "www.bluebottle.com", "on shop.example") to an origin; null when it is not a site. */
export function resolveSiteText(site: string, ctx: NlContext = {}): string | undefined {
  const hit = sitesOf(`on ${site.trim()}`, ctx).sites[0]
  return hit?.origin
}

/** Resolve an account word ("work", "B", "personal") to one of the known profiles. */
export function resolveAccountWord(word: string, profiles: readonly ProfileRef[] | undefined): ProfileRef | undefined {
  return accountOf(`from my ${word.trim()} account`, profiles).profile
}
