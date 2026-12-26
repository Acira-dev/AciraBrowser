// SPDX-License-Identifier: AGPL-3.0-only
// Model-facing vault tools: list_saved_logins, list_saved_cards, fill_saved_login, fill_saved_card, request_file.
//
// The model never receives a secret. Listing returns masked metadata only. Filling takes an opaque item id plus
// element refs; the values travel inside the browser's trusted channel (BrowserHost.vault.fill ->
// desktop/agent/vault-fill.cjs -> passwords.withUnlockedItem -> CDP insertText in the field's own frame) and the
// model sees {filled:true}. Every call goes through the dispatcher (classes credential_fill / card_fill are Ask),
// Windows Hello confirms every use, and the submit click stays a separate gated action.

import { z } from 'zod'
import { CdpToolError } from '../cdp/errors'
import type {
  ActionFacts,
  AciraTool,
  TabInfo,
  TargetFacts,
  ToolContext,
  ToolErr,
  VaultFillNotes,
  VaultFillRequest,
  VaultItemMeta,
  VaultMethod,
} from '../contracts'
import { sameSite } from '../policy/urls'
import { pageNotHttps } from '../cdp/page-security'
import { baseFacts, err, ok, pickDefaultTab, requirePage, requireTab, toToolErr } from '../tools/common'
import { resolveTargetFacts } from '../tools/facts'
import { describeMeta, labelFor, maskUsername } from './mask'
import { classifyCardField, frameOriginProblem, type CardPart } from './card-fields'
import { cardGuardText } from './card-guard'
import { fieldIsHidden, guardCardFill, merchantOf, readOrder, recordCardUse } from './card-guard-run'
import { hostOf, loginOriginMatch, normalizeHttpOrigin } from './origin'
import { listedOfKind, recallListed, recordPickedFiles, rememberListed } from './session'
import { addWithheldFields } from './withhold'
import { fillMailedCodeTool } from './mail-code/tool'
import { openMailedLinkTool } from './mail-link/tool'

/**
 * The vault fill, then (even when it stopped half way: the shell withholds the page after any typing) the fields it typed into are remembered, so the approval
 * card can still show a screenshot with solid boxes over exactly those fields (AP-4). Only refs and node ids are kept, never a value.
 */
async function fillNoting(ctx: ToolContext, request: VaultFillRequest, notes?: VaultFillNotes): ReturnType<ToolContext['host']['vault']['fill']> {
  try {
    return await (notes ? ctx.host.vault.fill(request, ctx.signal, notes) : ctx.host.vault.fill(request, ctx.signal))
  } finally {
    try {
      addWithheldFields(
        request.tabId,
        request.fields.map((f) => ({
          ref: f.target.ref,
          ...(typeof f.target.backendNodeId === 'number' ? { backendNodeId: f.target.backendNodeId } : {}),
          ...(f.target.frameId ? { frameId: f.target.frameId } : {}),
        })),
      )
    } catch {
      /* a registry problem never changes the fill's outcome */
    }
  }
}

/**
 * VAULT1: what the shell tells this tool while one fill runs. (C) While the person is waited for (the OS check is up) the run's chat shows a status line: an info notice `notice.vault_verify` with
 * state start / end and the fixed code of the check (the panel words it in the person's language; the live line is the existing place for a wait). The end notice always follows the start one.
 * (A) `method` is how the fill was verified (a fixed code the shell reports; absent when the shell says nothing: 'unknown', never a guess). Neither carries a secret; neither is text the model reads.
 */
function vaultNotes(ctx: ToolContext): { notes: VaultFillNotes; method(): VaultMethod } {
  let method: VaultMethod = 'unknown'
  return {
    notes: {
      verifying: (on, info) => {
        try {
          ctx.notice?.('notice.vault_verify', { state: on ? 'start' : 'end', verifier: info.verifier }, 'info')
        } catch {
          /* a status line never changes the fill */
        }
      },
      verified: (m) => {
        method = m
      },
    },
    method: () => method,
  }
}

/** (C) The OS check ended unanswered: the model is told it may try once more only if the person asks (a cancel needs no such line: its message already says the person said no). */
function afterVerifyFailure(result: ToolErr): ToolErr {
  return typeof result.diagnostic === 'string' && /^os_verify:timeout:/.test(result.diagnostic)
    ? { ...result, retryable: false, message: `${result.message} Do not try again on your own: try once more only if the person asks you to.` }
    : result
}

const REF = z.string().regex(/^e\d+$/, 'refs look like e12 (from the snapshot)')
const ITEM_ID = z.string().regex(/^[0-9a-f]{32}$/, 'item ids come from list_saved_logins / list_saved_cards')
const tabArg = z.string().optional().describe('Tab id from the tabs tool. Optional when the task has exactly one tab.')

/** ActionFacts plus the vault item the call is bound to (masked label only). Becomes a contract field if the lead adds it. */
/** R101 P3b: the page a fill is for was loaded over plain http (the engine's own state, never the address text), so the policy can floor a saved-login or card fill on it. Additive: a page that cannot answer adds nothing. */
async function notHttpsFact(ctx: ToolContext, tabId: string): Promise<{ pageNotHttps?: true }> {
  try {
    const { page } = await requirePage(ctx, tabId)
    return (await pageNotHttps(page)) === true ? { pageNotHttps: true } : {}
  } catch {
    return {}
  }
}

export interface VaultActionFacts extends ActionFacts {
  vault?: {
    itemId: string
    revision: number
    kind: 'login' | 'card'
    /** "ran...@gmail.com on login.localhost" / "Visa ending 4242": masked, safe for cards and the phone. */
    label: string
    /** Origin of the frame holding the card fields when it differs from the top page (payment iframe). */
    frameOrigin?: string
    /** What this call does with the item: 'identifier' (username only, page 1 of a two-page sign-in), 'totp' (2FA code), 'generate' (a new password), 'save' (store it). Absent = a normal fill. */
    part?: 'identifier' | 'totp' | 'generate' | 'save' | 'csc' | 'mailcode' | 'maillink'
    /** VAULT3 (card guard): what the page's order said when the person was asked (merchant site, total in minor units, currency, the total as the page writes it). Bound at the fill by decideCardGuard. */
    order?: { merchant: string; totalMinor: number; currency: string; display: string }
  }
}

// ---------------------------------------------------------------------------------------------
// shared helpers
// ---------------------------------------------------------------------------------------------

/**
 * SEC-REAL-1 r2 (qwen3 in the real app): the account list the model is given reads "[A] Personal (home); [B] Work (granted: ...)", and the
 * model passed "Personal (home)" back, which was refused twice and ended the card purchase. The list's own decorations are removed before
 * the name is matched (it still only names a profile; what may be used is decided by the gate and the grants as before).
 */
export function accountWanted(raw: string): string {
  return raw
    .trim()
    .replace(/^\[[A-Za-z]\]\s*/, '')
    .replace(/\s*\((?:home|granted[^)]*)\)\s*$/i, '')
    .trim()
    .toLowerCase()
}

/** Profile the listing is about: a named account (profile name/email/id), else the profile of the task's tabs. */
async function profileFor(ctx: ToolContext, account: string | undefined): Promise<string> {
  const profiles = await ctx.host.listProfiles()
  if (account && account.trim()) {
    const want = accountWanted(account)
    const found = profiles.find(
      (p) =>
        p.profileId.toLowerCase() === want ||
        p.name.toLowerCase() === want ||
        (p.email ?? '').toLowerCase() === want,
    )
    if (!found) throw new CdpToolError('invalid_args', `No account called "${account.slice(0, 60)}" is available. Use a profile name or email from the account list.`)
    if (found.restricted) {
      throw new CdpToolError('blocked_by_policy', 'That profile is private or secured and cannot be used by the agent.')
    }
    return found.profileId
  }
  const mine = await anchorTab(ctx)
  if (mine) return mine.profileId
  return ctx.host.activeProfileId()
}

/** The tab this worker is on (or the task's first usable tab): the page a listing is about by default. */
async function anchorTab(ctx: ToolContext): Promise<TabInfo | undefined> {
  const tabs = (await ctx.host.listTabs()).filter((t) => ctx.canUseTab(t.tabId))
  // R101 FIX-2: the worker's CURRENT tab, else its only tab; several tabs and none acted on is not a page a listing is about (the caller names a site or asks)
  const picked = pickDefaultTab(ctx, tabs)
  return 'tabId' in picked ? tabs.find((t) => t.tabId === picked.tabId) : undefined
}

function siteToOrigin(site: string): string {
  const raw = site.trim()
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
  const origin = normalizeHttpOrigin(withScheme)
  if (!origin) throw new CdpToolError('invalid_args', 'list_saved_logins: "site" must be a website name or http(s) URL.')
  return origin
}

function listText(kind: 'login' | 'card', items: VaultItemMeta[], note?: string): string {
  if (items.length === 0) {
    return note ?? (kind === 'login' ? 'No saved logins matched.' : 'No saved cards.')
  }
  const lines = items.map(describeMeta)
  const tail = kind === 'login' ? 'Use fill_saved_login with the item id.' : 'Use fill_saved_card with the item id.'
  return [`${items.length} saved ${kind}${items.length === 1 ? '' : 's'}:`, ...lines, tail, ...(note ? [note] : [])].join('\n')
}

const LOGIN_TEXT_TYPES = new Set(['text', 'email', 'tel', '', 'search', 'url'])
const CARD_TEXT_TYPES = new Set(['text', 'tel', 'number', '', 'search'])

// NEW-B: the saved username / e-mail goes only into the box of a sign-in form (mirrors usernameFieldKind in vault-fill.cjs, which also sees the form's password field).
const USER_ONLY_TYPES = new Set(['text', 'email', 'tel', ''])
const USER_LOGIN_WORDS = new Set(['user', 'username', 'userid', 'login', 'logon', 'signin', 'identifier', 'loginfmt', 'account', 'handle', 'email', 'mail'])
const USER_NOT_WORDS = new Set(['search', 'searchbox', 'query', 'q', 's', 'comment', 'comments', 'message', 'msg', 'reply', 'review', 'feedback', 'newsletter', 'subscribe', 'subscription', 'coupon', 'promo', 'voucher', 'gift', 'captcha', 'chat', 'post', 'tweet', 'bio', 'description', 'note', 'notes', 'subject'])
const wordsOfText = (text: string | undefined): string[] =>
  String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
function usernameLooksRight(target: TargetFacts): boolean {
  if (!USER_ONLY_TYPES.has(target.inputType ?? '')) return false
  const ac = (target.autocomplete ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  if (ac.some((t) => t.startsWith('cc-') || t === 'one-time-code' || t === 'current-password' || t === 'new-password' || t === 'search')) return false
  const words = new Set([target.name, target.attrs?.id, target.attrs?.nameAttr, target.attrs?.ariaLabel].flatMap(wordsOfText))
  if ([...USER_NOT_WORDS].some((w) => words.has(w))) return false
  if (ac.includes('username') || ac.includes('email')) return true
  if (target.inputType === 'email') return true
  return [...USER_LOGIN_WORDS].some((w) => words.has(w)) || (words.has('in') && (words.has('sign') || words.has('log')))
}

const PART_LABEL: Record<CardPart, string> = {
  card_number: 'card number',
  card_name: 'name on card',
  card_exp: 'expiry (MM/YY)',
  card_exp_month: 'expiry month',
  card_exp_year: 'expiry year',
}

function hasToken(autocomplete: string | undefined, token: string): boolean {
  return (autocomplete ?? '').toLowerCase().split(/\s+/).includes(token)
}

function originOfUrl(url: string | undefined): string | undefined {
  return normalizeHttpOrigin(url) ?? undefined
}

function stripFragment(url: string): string {
  const i = url.indexOf('#')
  return i < 0 ? url : url.slice(0, i)
}

function sameTarget(a: TargetFacts, b: TargetFacts): boolean {
  return a.backendNodeId === b.backendNodeId && (a.documentId ?? '') === (b.documentId ?? '') && (a.frameId ?? '') === (b.frameId ?? '')
}

// ---------------------------------------------------------------------------------------------
// list_saved_logins / list_saved_cards
// ---------------------------------------------------------------------------------------------

const listLoginsSchema = z
  .object({
    site: z.string().max(300).optional().describe('Website name or URL to match, e.g. "github.com". Default: the website of the current page.'),
    account: z.string().max(120).optional().describe('Profile (account) name or email. Default: the profile of this task.'),
  })
  .strict()

/** The website a listing is about: the model's `site`, else the page the task is on. Never "everything": the model does not get the user's whole account inventory. */
async function listOrigin(ctx: ToolContext, site: string | undefined): Promise<string> {
  if (site) return siteToOrigin(site)
  const tab = await anchorTab(ctx)
  const origin = normalizeHttpOrigin(tab?.url)
  if (!origin) throw new CdpToolError('invalid_args', 'list_saved_logins: pass "site" (a website name), because no web page is open in this task.')
  return origin
}

/**
 * NEW-E: a listing is never an inventory of the person's accounts. It is only for the website of a tab this task can use (the page it is on), or a site the person's own
 * words name. A page-steered model cannot ask "which sites do I have a login for?" and send the answer to the model provider.
 */
async function assertSiteAllowed(ctx: ToolContext, origin: string): Promise<void> {
  const tabs = (await ctx.host.listTabs()).filter((t) => ctx.canUseTab(t.tabId))
  if (tabs.some((t) => sameSite(t.url, origin))) return
  if (ctx.siteNamed?.(origin)) return
  throw new CdpToolError(
    'blocked_by_policy',
    `Saved logins are only listed for the website you are on or one the user named. ${hostOf(origin) || 'That site'} is neither: open it first (if the task needs it), or tell the user what is needed and let them decide.`,
  )
}

const CHECKOUT_PATH = /(^|[/._-])(checkout|check-out|payment|payments|pay|cart|basket|bag|billing|purchase|order|orders|buy|shipping)([/._?#-]|$)/i
function looksLikeCheckout(url: string): boolean {
  try {
    const u = new URL(url)
    return CHECKOUT_PATH.test(u.pathname) || /^(checkout|pay|payment|payments|secure|cart)\./i.test(u.hostname)
  } catch {
    return false
  }
}

export const listSavedLoginsTool: AciraTool<z.infer<typeof listLoginsSchema>> = {
  name: 'list_saved_logins',
  description:
    'List the logins the user saved for a website: item id, website and a masked username. Without "site" it lists the logins for the current page only; a "site" other than the page you are on is only allowed when the user named it. You never see passwords. Use an item id with fill_saved_login to sign in. Listing needs no prompt; Windows Hello asks the user when the login is actually filled.',
  inputSchema: listLoginsSchema,
  effect: 'read',
  async facts(ctx, args) {
    const profileId = await profileFor(ctx, args.account)
    // The site the listing is about goes into the facts: on another profile the dispatcher's grant check needs a site to match
    // against the granted sites (XP-1: without it every listing of B's logins was refused, so a login_fill grant could never be used).
    const origin = await listOrigin(ctx, args.site)
    await assertSiteAllowed(ctx, origin)
    return { ...baseFacts('list_saved_logins', 'meta', 'read'), profileId, origin }
  },
  async run(ctx, args, facts) {
    try {
      const profileId = facts.profileId ?? (await profileFor(ctx, args.account))
      const origin = await listOrigin(ctx, args.site)
      const items = (await ctx.host.vault.list(profileId, origin)).filter((i) => i.kind === 'login').slice(0, 50)
      rememberListed(ctx.runId, items)
      return ok({ items, text: listText('login', items, items.length ? undefined : `No saved login for ${hostOf(origin)}.`) }, 'done')
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

const listCardsSchema = z
  .object({
    account: z.string().max(120).optional().describe('Profile (account) name or email. Default: the profile of this task.'),
  })
  .strict()

export const listSavedCardsTool: AciraTool<z.infer<typeof listCardsSchema>> = {
  name: 'list_saved_cards',
  description:
    'List the payment cards saved in the user\'s Acira vault: item id, brand, last 4 digits, expired flag. Only on a shop the user named, after a card was already filled in this task, or on a checkout / payment page. You never see card numbers. Use an item id with fill_saved_card. The security code (CVV) is never stored: the user types it.',
  inputSchema: listCardsSchema,
  effect: 'read',
  async facts(ctx, args) {
    const profileId = await profileFor(ctx, args.account)
    // NEW-E: cards are listed only where a payment is happening: on a shop the person named, where a saved card was already filled in this task, or on a checkout / payment page.
    // The page the model is on is the "site" of the listing (so site rules and a cross-profile grant see it).
    const anchor = await anchorTab(ctx)
    const origin = normalizeHttpOrigin(anchor?.url)
    if (!anchor || !origin) throw new CdpToolError('blocked_by_policy', 'Saved cards are only listed on a shop page: open the shop first. If the user did not say where to pay, ask them.')
    if (!(ctx.siteNamed?.(origin) || ctx.cardFilledInRun?.() || looksLikeCheckout(anchor.url))) {
      throw new CdpToolError(
        'blocked_by_policy',
        `Saved cards are only listed on a shop the user named or on a checkout / payment page. ${hostOf(origin) || 'This page'} is neither yet: get to the checkout first, or tell the user the page needs a card and let them decide.`,
      )
    }
    return { ...baseFacts('list_saved_cards', 'meta', 'read'), profileId, origin }
  },
  async run(ctx, args, facts) {
    try {
      const profileId = facts.profileId ?? (await profileFor(ctx, args.account))
      const items = (await ctx.host.vault.list(profileId)).filter((i) => i.kind === 'card').slice(0, 50)
      rememberListed(ctx.runId, items)
      return ok({ items, text: listText('card', items) }, 'done')
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

// ---------------------------------------------------------------------------------------------
// fill_saved_login
// ---------------------------------------------------------------------------------------------

/**
 * VAU-2: when several DIFFERENT saved logins match the page (two accounts on one site), the model must not pick one silently. It may use one only when the person's own words
 * name it: its nickname as a whole word, the e-mail / username it masks (written out in full), or the start of its name ("carol" for car...@x) when that points at one login.
 * Otherwise the call is refused with the options, and the model asks the person in the chat which account to use and waits.
 */
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function namedByPerson(candidate: VaultItemMeta, text: string): boolean {
  const lower = text.toLowerCase()
  for (const raw of text.match(/[^\s<>()"',;]+@[^\s<>()"',;]+/g) ?? []) {
    if (maskUsername(raw.replace(/[.,;:!?]+$/, '')) === candidate.usernameMasked) return true
  }
  const nick = (candidate.nickname ?? '').trim().toLowerCase()
  if (nick.length >= 2 && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(nick)}($|[^\\p{L}\\p{N}])`, 'iu').test(lower)) return true
  const prefix = (candidate.usernameMasked ?? '').split('...')[0] ?? ''
  if (prefix.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(prefix.toLowerCase())}[\\p{L}\\p{N}]*`, 'iu').test(lower)) return true
  return false
}
function assertAccountChosen(ctx: ToolContext, meta: VaultItemMeta, tabUrl: string): void {
  const matching = new Map<string, VaultItemMeta>()
  for (const m of listedOfKind(ctx.runId, 'login')) if (loginOriginMatch(m.origin, tabUrl)) matching.set(`${m.usernameMasked ?? m.itemId}\n${m.nickname ?? ''}`, m)
  if (matching.size < 2) return
  const said = (ctx.userMessages?.() ?? []).join('\n')
  const named = [...matching.values()].filter((m) => namedByPerson(m, said))
  if (named.some((m) => m.itemId === meta.itemId || (m.usernameMasked === meta.usernameMasked && (m.nickname ?? '') === (meta.nickname ?? '')))) return
  const options = [...matching.values()].map((m) => `"${labelFor(m)}"`).join(', ')
  throw new CdpToolError(
    'invalid_args',
    `${matching.size} different saved logins match ${hostOf(tabUrl) || 'this site'}: ${options}. The user has not said which one to use and you must not pick one yourself. Reply to the user now: name these accounts (by their nickname or masked username), ask which one to sign in with, and wait for their answer. Do not try another id.`,
  )
}

const fillLoginSchema = z
  .object({
    tab: tabArg,
    itemId: ITEM_ID.optional().describe('The saved login (id from list_saved_logins). Optional when only one login was listed.'),
    usernameRef: REF.optional().describe('Ref of the username/email field. Omit on a password-only step.'),
    passwordRef: REF.optional().describe('Ref of the password field. Omit on the first page of a two-page sign-in that only asks for the username/email (Google, Microsoft, Amazon, Apple): pass usernameRef alone, click Next yourself, then call this again with passwordRef alone on the password page.'),
  })
  .strict()
  .refine((v) => Boolean(v.usernameRef || v.passwordRef), { message: 'Pass usernameRef, passwordRef, or both.' })

type FillLoginArgs = z.infer<typeof fillLoginSchema>

/**
 * The saved item a fill is about. The model passes the item id from the list result; when it does not (small models skip the id and, worse,
 * ask the PERSON for it: dogfood T4), the ONE item listed in this run is used. Several listed items, or none, is an error that says what to do
 * in the model's own terms: this never reaches the person as a question. The approval is bound to the RESOLVED item (facts.vault.itemId).
 */
function needListed(ctx: ToolContext, itemId: string | undefined, kind: 'login' | 'card'): VaultItemMeta {
  const word = kind === 'login' ? 'login' : 'card'
  let meta: VaultItemMeta | undefined
  if (itemId) {
    meta = recallListed(ctx.runId, itemId)
  } else {
    const listedNow = listedOfKind(ctx.runId, kind)
    if (listedNow.length === 1) meta = listedNow[0]
    else {
      throw new CdpToolError(
        'invalid_args',
        listedNow.length === 0
          ? `No saved ${word} has been listed yet. Call list_saved_${word}s first (do not ask the user for an id: the list shows what is saved), then call this again.`
          : `Several saved ${word}s are listed. Pass itemId: the one from the list_saved_${word}s result that matches the site${kind === 'card' ? ' and the card the user named' : ''}. Do not ask the user for an id.`,
      )
    }
  }
  if (!meta) {
    throw new CdpToolError(
      'invalid_args',
      kind === 'login'
        ? 'Unknown saved login. Call list_saved_logins first and use an item id from its result (never ask the user for an id).'
        : 'Unknown saved card. Call list_saved_cards first and use an item id from its result (never ask the user for an id).',
    )
  }
  if (meta.kind !== kind) {
    throw new CdpToolError('invalid_args', kind === 'login' ? 'That item is a card, not a login.' : 'That item is a login, not a card.')
  }
  return meta
}

async function loginTargets(ctx: ToolContext, tab: TabInfo, args: FillLoginArgs) {
  let password: TargetFacts | undefined
  if (args.passwordRef) {
    password = await resolveTargetFacts(ctx, tab.tabId, args.passwordRef)
    const okPassword =
      password.tagName === 'input' &&
      (password.inputType === 'password' || hasToken(password.autocomplete, 'current-password')) &&
      !password.isOtpField &&
      !password.isPaymentField
    if (!okPassword) {
      throw new CdpToolError(
        'invalid_args',
        password.isOtpField
          ? 'That is a one-time code field. Use fill_saved_totp if the saved login has a 2FA key, otherwise request_user_help.'
          : `Ref ${args.passwordRef} is not a password field. Pass the ref of the password input.`,
      )
    }
  }
  let username: TargetFacts | undefined
  if (args.usernameRef) {
    username = await resolveTargetFacts(ctx, tab.tabId, args.usernameRef)
    const okUser =
      username.tagName === 'input' &&
      LOGIN_TEXT_TYPES.has(username.inputType ?? '') &&
      !username.isPaymentField &&
      !username.isOtpField &&
      username.inputType !== 'password'
    if (!okUser) throw new CdpToolError('invalid_args', `Ref ${args.usernameRef} is not a username or email field.`)
    if (!usernameLooksRight(username)) {
      throw new CdpToolError(
        'invalid_args',
        `Ref ${args.usernameRef} does not look like the username or e-mail box of a sign-in form (the saved login is only typed into a sign-in form's own username field, never a comment, search or sign-up box). Pick the field of the sign-in form, or ask the user to take over.`,
      )
    }
  }
  const topOrigin = originOfUrl(tab.url)
  for (const target of [username, password]) {
    if (!target) continue
    const frameOrigin = originOfUrl(target.frameUrl)
    if (topOrigin && target.frameUrl && frameOrigin !== topOrigin) { // agent review P6: a frame whose address names no web origin (blob:, data:, about:) is a frame too
      throw new CdpToolError('blocked_by_policy', 'Saved logins are only filled on the main page, not inside an embedded frame. Ask the user to take over.')
    }
  }
  return { username, password }
}

/** What the Windows Hello box says it approves: masked text only ("Sign in to accounts.google.com as jo...@gmail.com"). */
function loginDisplay(meta: VaultItemMeta, tabUrl: string, step: 'sign_in' | 'identifier' | 'totp'): string {
  const host = hostOf(tabUrl) || hostOf(meta.origin ?? '') || 'this site'
  const who = `${meta.usernameMasked || 'your saved login'}${meta.nickname ? ` ("${meta.nickname}")` : ''}`
  const via = meta.source ? ` (from ${meta.source})` : ''
  if (step === 'totp') return `Type a 2FA code for ${who} on ${host}${via}`
  if (step === 'identifier') return `Start signing in to ${host} as ${who}${via}`
  return `Sign in to ${host} as ${who}${via}`
}

export const fillSavedLoginTool: AciraTool<FillLoginArgs, { filled: true; text: string; method?: VaultMethod }> = {
  name: 'fill_saved_login',
  description:
    'Fill a saved login into the page\'s username and password fields. Pass the item id from list_saved_logins and the refs of the fields. The vault types the values itself: you only get {filled:true} and never see the password. The user confirms with Windows Hello every time. It does NOT submit the form: once it succeeds the login is filled and the next step is YOURS: click the page\'s own sign-in button yourself, as a separate step. Do not call request_user_help and do not ask the user to sign in or to hand back for this; hand over only if the page then asks for something the vault cannot supply (a code, a robot check). If Windows Hello is cancelled or not answered in time, nothing was filled: say so plainly and try once more only if the user asks. Two-page sign-ins (Google, Microsoft, Amazon, Apple ask for the email first, then the password on the next page): call it with usernameRef only, click Next, then call it again with passwordRef only. Never type passwords or 2FA codes yourself. If several different saved logins match the page, you may use one only when the user named it (its nickname, e-mail or name); otherwise ask the user in your reply which account to use and wait for the answer: never pick one yourself.',
  inputSchema: fillLoginSchema,
  effect: 'write',
  async facts(ctx, args): Promise<VaultActionFacts> {
    const tab = await requireTab(ctx, args.tab)
    const meta = needListed(ctx, args.itemId, 'login')
    if (!loginOriginMatch(meta.origin, tab.url)) {
      throw new CdpToolError(
        'blocked_by_policy',
        `That saved login is for ${hostOf(meta.origin) || 'another website'}, not ${hostOf(tab.url) || 'this page'}. Logins are only filled on their exact website.`,
      )
    }
    assertAccountChosen(ctx, meta, tab.url)
    const { username, password } = await loginTargets(ctx, tab, args)
    const primary = (password ?? username)!
    return {
      ...baseFacts('fill_saved_login', 'vault_fill', 'write', tab),
      ...(await notHttpsFact(ctx, tab.tabId)),
      target: primary,
      fields: [...(username ? [{ target: username, text: '' }] : []), ...(password ? [{ target: password, text: '' }] : [])],
      vault: { itemId: meta.itemId, revision: meta.revision, kind: 'login', label: labelFor(meta), ...(password ? {} : { part: 'identifier' as const }) },
    }
  },
  async run(ctx, args, facts: VaultActionFacts) {
    let started = false
    try {
      const approved = facts.vault
      const tabId = facts.tabId
      const profileId = facts.profileId
      if (!approved || !tabId || !profileId || !facts.target) {
        return err('internal', 'fill_saved_login: facts are incomplete.')
      }
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the vault filled anything.')
      const tab = await requireTab(ctx, tabId)
      if (originOfUrl(tab.url) !== facts.origin || stripFragment(tab.url) !== stripFragment(facts.url ?? tab.url)) {
        return err('target_changed', 'The page changed after you were asked. Nothing was filled.')
      }
      // facts.fields = [username?, password?] in that order.
      const approvedUser = args.usernameRef ? facts.fields?.[0]?.target : undefined
      const approvedPassword = args.passwordRef ? facts.fields?.[args.usernameRef ? 1 : 0]?.target : undefined
      const nowPassword = args.passwordRef ? await resolveTargetFacts(ctx, tabId, args.passwordRef) : undefined
      const nowUser = args.usernameRef ? await resolveTargetFacts(ctx, tabId, args.usernameRef) : undefined
      if (
        (args.passwordRef && (!nowPassword || !approvedPassword || !sameTarget(nowPassword, approvedPassword))) ||
        (args.usernameRef && (!nowUser || !approvedUser || !sameTarget(nowUser, approvedUser)))
      ) {
        return err('target_changed', 'A field moved or was replaced after you were asked. Nothing was filled.')
      }
      const meta = recallListed(ctx.runId, approved.itemId)
      const request: VaultFillRequest = {
        runId: ctx.runId,
        tabId,
        profileId,
        itemId: approved.itemId,
        revision: approved.revision,
        fields: [
          ...(approvedUser ? [{ target: approvedUser, part: 'username' as const }] : []),
          ...(approvedPassword ? [{ target: approvedPassword, part: 'password' as const }] : []),
        ],
        ...(meta ? { display: loginDisplay(meta, tab.url, approvedPassword ? 'sign_in' : 'identifier') } : {}),
      }
      started = true
      const seen = vaultNotes(ctx)
      const result = await fillNoting(ctx, request, seen.notes)
      if (!result.ok) return afterVerifyFailure(result)
      return ok(
        {
          filled: true as const,
          text: approvedPassword
            ? 'The saved login is filled: the username and password are in the fields. The next step is YOURS: click the page\'s own sign-in button yourself, now, as a separate step. Do not call request_user_help and do not ask the user to sign in or to hand back for this. Hand over only if the page then asks for something the vault cannot supply (a code, a robot check).'
            : 'Filled the username only. Click Next / Continue yourself, and when the password page shows, call fill_saved_login again with passwordRef alone (same item id).',
          method: seen.method(), // VAULT1 (A): how this fill was verified (a fixed code for the step record, not text the model needs)
        },
        result.delivery,
      )
    } catch (error) {
      return toToolErr(error, { writes: started ? 1 : 0 })
    }
  },
}

// ---------------------------------------------------------------------------------------------
// fill_saved_totp: the current 2FA code of a saved login, typed by the vault (the model never sees the seed or the code)
// ---------------------------------------------------------------------------------------------

const fillTotpSchema = z
  .object({
    tab: tabArg,
    itemId: ITEM_ID.optional().describe('The saved login (id from list_saved_logins). Optional when only one login was listed.'),
    codeRefs: z.array(REF).min(1).max(8).describe('Ref of the one-time-code field, or (a code split over single-digit boxes) the refs of every box in order.'),
  })
  .strict()

type FillTotpArgs = z.infer<typeof fillTotpSchema>

const OTP_TYPES = new Set(['text', 'tel', 'number', 'password', '', 'search'])

export const fillSavedTotpTool: AciraTool<FillTotpArgs, { filled: true; text: string; method?: VaultMethod }> = {
  name: 'fill_saved_totp',
  description:
    'Type the current 2FA / one-time code of a saved login into the page\'s code field. Pass the item id from list_saved_logins (items marked "2FA code saved") and the ref of the code field, or the refs of every digit box in order. The vault computes and types the code itself: you only get {filled:true} and never see the key or the code. The user confirms with Windows Hello every time. It does NOT click Verify/Continue: do that as a separate step. Only for the site the login was saved for. Codes the user got by SMS or e-mail are typed by the user: use request_user_help.',
  inputSchema: fillTotpSchema,
  effect: 'write',
  async facts(ctx, args): Promise<VaultActionFacts> {
    const tab = await requireTab(ctx, args.tab)
    const meta = needListed(ctx, args.itemId, 'login')
    // A login in a connected password manager may have a 2FA code its list cannot show: let the manager answer at fill time (its refusal is a fixed message).
    if (!meta.hasTotp && !meta.source) {
      throw new CdpToolError('invalid_args', 'That saved login has no 2FA key. The user can add one in Settings > Passwords & cards, or take over with request_user_help.')
    }
    if (!loginOriginMatch(meta.origin, tab.url)) {
      throw new CdpToolError(
        'blocked_by_policy',
        `That saved login is for ${hostOf(meta.origin) || 'another website'}, not ${hostOf(tab.url) || 'this page'}. Codes are only typed on the exact website.`,
      )
    }
    assertAccountChosen(ctx, meta, tab.url)
    const topOrigin = originOfUrl(tab.url)
    const targets: TargetFacts[] = []
    for (const ref of args.codeRefs) {
      const target = await resolveTargetFacts(ctx, tab.tabId, ref)
      if (target.tagName !== 'input' || !OTP_TYPES.has(target.inputType ?? '') || target.isPaymentField === true) {
        throw new CdpToolError('invalid_args', `Ref ${ref} is not a one-time-code field.`)
      }
      const frameOrigin = originOfUrl(target.frameUrl)
      if (topOrigin && target.frameUrl && frameOrigin !== topOrigin) { // agent review P6: a frame whose address names no web origin (blob:, data:, about:) is a frame too
        throw new CdpToolError('blocked_by_policy', '2FA codes are only typed on the main page, not inside an embedded frame. Ask the user to take over.')
      }
      targets.push(target)
    }
    return {
      ...baseFacts('fill_saved_totp', 'vault_fill', 'write', tab),
      ...(await notHttpsFact(ctx, tab.tabId)),
      target: targets[0]!,
      fields: targets.map((target) => ({ target, text: '' })),
      vault: { itemId: meta.itemId, revision: meta.revision, kind: 'login', label: `2FA code for ${labelFor(meta)}`, part: 'totp' },
    }
  },
  async run(ctx, args, facts: VaultActionFacts) {
    let started = false
    try {
      const approved = facts.vault
      const tabId = facts.tabId
      const profileId = facts.profileId
      if (!approved || !tabId || !profileId || !facts.fields?.length) return err('internal', 'fill_saved_totp: facts are incomplete.')
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the vault typed anything.')
      const tab = await requireTab(ctx, tabId)
      if (originOfUrl(tab.url) !== facts.origin || stripFragment(tab.url) !== stripFragment(facts.url ?? tab.url)) {
        return err('target_changed', 'The page changed after you were asked. Nothing was typed.')
      }
      if (args.codeRefs.length !== facts.fields.length) return err('target_changed', 'The code fields changed after you were asked. Nothing was typed.')
      const fields: VaultFillRequest['fields'] = []
      for (const [i, ref] of args.codeRefs.entries()) {
        const now = await resolveTargetFacts(ctx, tabId, ref)
        const approvedTarget = facts.fields[i]!.target
        if (!sameTarget(now, approvedTarget)) return err('target_changed', 'A code field moved or was replaced after you were asked. Nothing was typed.')
        fields.push({ target: approvedTarget, part: 'totp' })
      }
      const meta = recallListed(ctx.runId, approved.itemId)
      const request: VaultFillRequest = {
        runId: ctx.runId,
        tabId,
        profileId,
        itemId: approved.itemId,
        revision: approved.revision,
        fields,
        ...(meta ? { display: loginDisplay(meta, tab.url, 'totp') } : {}),
      }
      started = true
      const seen = vaultNotes(ctx)
      const result = await fillNoting(ctx, request, seen.notes)
      if (!result.ok) return afterVerifyFailure(result)
      return ok({ filled: true as const, text: 'Typed the 2FA code. Click the verify / continue button as a separate step.', method: seen.method() }, result.delivery)
    } catch (error) {
      return toToolErr(error, { writes: started ? 1 : 0 })
    }
  },
}

// ---------------------------------------------------------------------------------------------
// fill_generated_password + save_generated_password: sign-up and password change. The shell makes the password; the model never sees it.
// ---------------------------------------------------------------------------------------------

const generatedSchema = z
  .object({
    tab: tabArg,
    passwordRefs: z.array(REF).min(1).max(2).describe('Ref of the new-password field, and of the "confirm password" field when there is one.'),
  })
  .strict()

type GeneratedArgs = z.infer<typeof generatedSchema>

/** Pseudo item for facts: a generated password has no saved item yet. Never matches a real id (those are 32 hex characters). */
const NEW_ITEM = 'new-password'

export const fillGeneratedPasswordTool: AciraTool<GeneratedArgs, { filled: true; text: string }> = {
  name: 'fill_generated_password',
  description:
    'For a sign-up or "change password" form: the browser makes up a strong password itself and types it into the new-password field (and the confirmation field). Pass the ref of the new-password field and, if there is one, the confirmation field. You never see the password. After the form was submitted and the site accepted it, call save_generated_password so the user keeps it in their vault. Not for logging in (use fill_saved_login) and never for a "current password" field.',
  inputSchema: generatedSchema,
  effect: 'write',
  async facts(ctx, args): Promise<VaultActionFacts> {
    const tab = await requireTab(ctx, args.tab)
    const topOrigin = originOfUrl(tab.url)
    const targets: TargetFacts[] = []
    for (const ref of args.passwordRefs) {
      const target = await resolveTargetFacts(ctx, tab.tabId, ref)
      const isPassword = target.tagName === 'input' && (target.inputType === 'password' || hasToken(target.autocomplete, 'new-password'))
      if (!isPassword || target.isPaymentField === true || target.isOtpField === true || hasToken(target.autocomplete, 'current-password')) {
        throw new CdpToolError('invalid_args', `Ref ${ref} is not a new-password field.`)
      }
      const frameOrigin = originOfUrl(target.frameUrl)
      if (topOrigin && target.frameUrl && frameOrigin !== topOrigin) { // agent review P6: a frame whose address names no web origin (blob:, data:, about:) is a frame too
        throw new CdpToolError('blocked_by_policy', 'A new password is only typed on the main page, not inside an embedded frame. Ask the user to take over.')
      }
      targets.push(target)
    }
    return {
      ...baseFacts('fill_generated_password', 'vault_fill', 'write', tab),
      ...(await notHttpsFact(ctx, tab.tabId)),
      target: targets[0]!,
      fields: targets.map((target) => ({ target, text: '' })),
      vault: { itemId: NEW_ITEM, revision: 0, kind: 'login', label: `a new password on ${hostOf(tab.url) || 'this site'}`, part: 'generate' },
    }
  },
  async run(ctx, args, facts: VaultActionFacts) {
    let started = false
    try {
      const tabId = facts.tabId
      const profileId = facts.profileId
      if (!tabId || !profileId || !facts.fields?.length) return err('internal', 'fill_generated_password: facts are incomplete.')
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before anything was typed.')
      const tab = await requireTab(ctx, tabId)
      if (originOfUrl(tab.url) !== facts.origin || stripFragment(tab.url) !== stripFragment(facts.url ?? tab.url)) {
        return err('target_changed', 'The page changed after you were asked. Nothing was typed.')
      }
      if (args.passwordRefs.length !== facts.fields.length) return err('target_changed', 'The password fields changed after you were asked. Nothing was typed.')
      const fields: VaultFillRequest['fields'] = []
      for (const [i, ref] of args.passwordRefs.entries()) {
        const now = await resolveTargetFacts(ctx, tabId, ref)
        const approvedTarget = facts.fields[i]!.target
        if (!sameTarget(now, approvedTarget)) return err('target_changed', 'A password field moved or was replaced after you were asked. Nothing was typed.')
        fields.push({ target: approvedTarget, part: 'new_password' })
      }
      const request: VaultFillRequest = { runId: ctx.runId, tabId, profileId, fields }
      started = true
      const result = await fillNoting(ctx, request)
      if (!result.ok) return result
      return ok({ filled: true as const, text: 'Typed a new strong password (not shown). Submit the form yourself as a separate step; after the site accepts it, call save_generated_password.' }, result.delivery)
    } catch (error) {
      return toToolErr(error, { writes: started ? 1 : 0 })
    }
  },
}

const saveGeneratedSchema = z
  .object({
    tab: tabArg,
    username: z.string().min(1).max(300).optional().describe('The username or e-mail the sign-up used. Optional: Acira reads it from the sign-up form; pass it only if the save says it could not tell.'),
    replaceItemId: ITEM_ID.optional().describe('For a password CHANGE: the saved login (item id from list_saved_logins) to update instead of adding a new one.'),
  })
  .strict()

type SaveGeneratedArgs = z.infer<typeof saveGeneratedSchema>

export const saveGeneratedPasswordTool: AciraTool<SaveGeneratedArgs, { filled: true; saved: true; itemId: string; text: string }> = {
  name: 'save_generated_password',
  description:
    'After a sign-up or password change that used fill_generated_password has WORKED (the form was submitted and the site accepted it), save that password in the user\'s vault: a new saved login for this site (the username comes from the form), or an update of an existing saved login (replaceItemId). Acira usually offers this to the user by itself right after a successful sign-up; the user confirms with one click and Windows Hello. It refuses while the form is still showing. You never see the password.',
  inputSchema: saveGeneratedSchema,
  effect: 'write',
  async facts(ctx, args): Promise<VaultActionFacts> {
    const tab = await requireTab(ctx, args.tab)
    // The sign-up must be visibly done BEFORE anyone is asked: the shell checks the page (no Windows Hello, nothing saved).
    const checked = await ctx.host.vault.fill({ runId: ctx.runId, tabId: tab.tabId, profileId: tab.profileId, fields: [], op: 'check_generated', ...(args.username ? { username: args.username } : {}) }, ctx.signal)
    if (!checked.ok) throw new CdpToolError(checked.code === 'invalid_args' ? 'invalid_args' : 'blocked_by_policy', checked.message)
    const known = (checked.data ?? {}) as { host?: string; usernameMasked?: string; replaces?: boolean }
    let label = `Save the new password for ${known.host || hostOf(tab.url) || 'this site'}`
    if (args.replaceItemId) {
      const meta = recallListed(ctx.runId, args.replaceItemId)
      if (!meta || meta.kind !== 'login') throw new CdpToolError('invalid_args', 'Unknown saved login. Call list_saved_logins first and use an item id from its result.')
      if (!loginOriginMatch(meta.origin, tab.url)) throw new CdpToolError('blocked_by_policy', 'That saved login is for another website.')
      label = `This will REPLACE your saved password for ${labelFor(meta)}`
    } else if (args.username || known.usernameMasked) {
      const who = args.username ? maskUsername(args.username) : known.usernameMasked
      // SEC-V9: a saved login for the same site and user exists: say it plainly on the card (the old password stays in the item's history).
      label = known.replaces ? `This will REPLACE your saved password for ${who} on ${known.host || hostOf(tab.url) || 'this site'}` : `${label} as ${who}`
    }
    return {
      ...baseFacts('save_generated_password', 'vault_fill', 'write', tab),
      ...(await notHttpsFact(ctx, tab.tabId)),
      vault: { itemId: args.replaceItemId ?? NEW_ITEM, revision: 0, kind: 'login', label, part: 'save' },
    }
  },
  async run(ctx, args, facts: VaultActionFacts) {
    let started = false
    try {
      const tabId = facts.tabId
      const profileId = facts.profileId
      if (!tabId || !profileId) return err('internal', 'save_generated_password: facts are incomplete.')
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before anything was saved.')
      const request: VaultFillRequest = {
        runId: ctx.runId,
        tabId,
        profileId,
        fields: [],
        op: 'save_generated',
        ...(args.username ? { username: args.username } : {}),
        ...(args.replaceItemId ? { replaceItemId: args.replaceItemId } : {}),
      }
      started = true
      const result = await fillNoting(ctx, request)
      if (!result.ok) return result
      const data = (result.data ?? {}) as { itemId?: string }
      return ok({ filled: true as const, saved: true as const, itemId: data.itemId ?? '', text: 'Saved the new password in the vault.' }, result.delivery)
    } catch (error) {
      return toToolErr(error, { writes: started ? 1 : 0 })
    }
  },
}

// ---------------------------------------------------------------------------------------------
// fill_saved_card
// ---------------------------------------------------------------------------------------------

const fillCardSchema = z
  .object({
    tab: tabArg,
    itemId: ITEM_ID.optional().describe('The saved card (id from list_saved_cards). Optional when only one card was listed: you never need to ask the user for it.'),
    numberRef: REF.describe('Ref of the card number field (autocomplete cc-number). May be inside a payment iframe.'),
    expRef: REF.optional().describe('Ref of a combined expiry field (cc-exp, e.g. MM/YY).'),
    expMonthRef: REF.optional().describe('Ref of a separate expiry month field (cc-exp-month).'),
    expYearRef: REF.optional().describe('Ref of a separate expiry year field (cc-exp-year).'),
    nameRef: REF.optional().describe('Ref of the name on card field (cc-name).'),
  })
  .strict()
  .refine((v) => !(v.expRef && (v.expMonthRef || v.expYearRef)), { message: 'Use expRef alone, or expMonthRef with expYearRef.' })

type FillCardArgs = z.infer<typeof fillCardSchema>

function cardRefs(args: FillCardArgs): Array<{ ref: string; part: CardPart }> {
  const refs: Array<{ ref: string; part: CardPart }> = [{ ref: args.numberRef, part: 'card_number' }]
  if (args.nameRef) refs.push({ ref: args.nameRef, part: 'card_name' })
  if (args.expRef) refs.push({ ref: args.expRef, part: 'card_exp' })
  if (args.expMonthRef) refs.push({ ref: args.expMonthRef, part: 'card_exp_month' })
  if (args.expYearRef) refs.push({ ref: args.expYearRef, part: 'card_exp_year' })
  return refs
}

/**
 * The field must be the card field the call says it is: marked `autocomplete="cc-*"` for that part, or (hosted payment fields often are not)
 * named for it by its own label, and a payment field by A's classifier. A security-code field is refused whatever part was asked for.
 */
function checkCardTarget(ref: string, part: CardPart, target: TargetFacts): void {
  const selectOk = (part === 'card_exp_month' || part === 'card_exp_year') && target.tagName === 'select'
  const inputOk = target.tagName === 'input' && CARD_TEXT_TYPES.has(target.inputType ?? '')
  if (!selectOk && !inputOk) throw new CdpToolError('invalid_args', `Ref ${ref} is not a card form field.`)
  const c = classifyCardField({ autocomplete: target.autocomplete, texts: [target.name] })
  if (c.part === 'csc') {
    throw new CdpToolError('blocked_by_policy', `Ref ${ref} is a security code (CVV) field. The vault never fills it: the user types it: call request_security_code with the ref of that field (the vault never fills it).`)
  }
  // A field the page does not mark and whose accessibility name says nothing (a placeholder of bullets, a name attribute only) is left to the live check in
  // the vault (it reads the element's own aria-label, placeholder, name, id and data attributes) when A already sees it as a payment field. A field whose
  // label names another card part, is ambiguous, or says "gift card" / "coupon" is refused here.
  const unknownButPayment = c.part === null && !c.ambiguous && !c.excluded && target.isPaymentField === true
  // The card NUMBER is the anchor: named only by its label, it also has to be a payment field for A. The expiry and the name are tied to it by the
  // frame-origin check (checkCardFrames), and A's classifier misses some real labels there ("Expiration", "MM/YY" with no "card" next to it).
  if (!unknownButPayment && (c.part !== part || (c.how === 'hints' && part === 'card_number' && !target.isPaymentField))) {
    throw new CdpToolError(
      'invalid_args',
      `Ref ${ref} is not clearly the card's ${PART_LABEL[part]} field: the page does not mark it autocomplete="cc-${part === 'card_number' ? 'number' : part === 'card_name' ? 'name' : part.replace('card_', '').replace('_', '-')}" and ${c.ambiguous ? 'its label is ambiguous' : c.excluded ? 'its label says it is not a payment card field' : 'its label does not say so'}. The vault only fills fields it can identify as the right card field. The security code (CVV) is typed by the user: call request_security_code with that field's ref.`,
    )
  }
}

/** All number/expiry fields in the same frame origin; the name may also be in the top page. */
function checkCardFrames(resolved: Array<{ target: TargetFacts; part: CardPart }>, topOrigin: string | undefined): void {
  const origins: Partial<Record<CardPart, string | undefined>> = {}
  for (const { target, part } of resolved) origins[part] = originOfUrl(target.frameUrl) ?? topOrigin
  const problem = frameOriginProblem(origins, topOrigin)
  if (problem) throw new CdpToolError('blocked_by_policy', problem)
}

export const fillSavedCardTool: AciraTool<FillCardArgs, { filled: true; text: string; method?: VaultMethod }> = {
  name: 'fill_saved_card',
  description:
    'Fill a saved payment card into the checkout form (including a payment iframe). Pass the item id from list_saved_cards and the refs of the card number, optional name and expiry fields. The vault types the values itself: you only get {filled:true} and never see the card number. The user confirms with Windows Hello every time. The security code (CVV) is never stored or filled: the user types it, after you call request_security_code with the ref of its field. It does NOT submit or pay: that is a separate step.',
  inputSchema: fillCardSchema,
  effect: 'write',
  async facts(ctx, args): Promise<VaultActionFacts> {
    const tab = await requireTab(ctx, args.tab)
    const meta = needListed(ctx, args.itemId, 'card')
    if (meta.expired) throw new CdpToolError('blocked_by_policy', 'That saved card has expired.')
    const resolved: Array<{ target: TargetFacts; part: CardPart }> = []
    for (const { ref, part } of cardRefs(args)) {
      const target = await resolveTargetFacts(ctx, tab.tabId, ref)
      checkCardTarget(ref, part, target)
      resolved.push({ target, part })
    }
    const number = resolved[0]!.target
    const topOrigin = originOfUrl(tab.url)
    checkCardFrames(resolved, topOrigin)
    const frameOrigin = originOfUrl(number.frameUrl)
    // VAULT3 card guard, at the question: a card field the person could not see is never filled; the shop, the frame, the person's own limits and the one-shop rule are checked BEFORE they are asked
    // (no point asking for a purchase that a limit refuses), and the order total as the page writes it goes into the question and is bound for the fill.
    if (resolved.some((r) => fieldIsHidden(r.target))) throw new CdpToolError('blocked_by_policy', 'A card field on this page is not visible, so the card was not filled. Call request_user_help so the user can pay themselves.')
    const order = await readOrder(ctx, tab, number)
    const guard = guardCardFill({ runId: ctx.runId, page: order, frameOrigin: frameOrigin ?? topOrigin ?? '', topOrigin: topOrigin ?? '' })
    if (!guard.result.ok) throw new CdpToolError('blocked_by_policy', `${cardGuardText(guard.result.reason, order.merchant)} Call request_user_help so the user can pay themselves.`)
    return {
      ...baseFacts('fill_saved_card', 'vault_fill', 'write', tab),
      ...(await notHttpsFact(ctx, tab.tabId)),
      target: number,
      fields: resolved.map((r) => ({ target: r.target, text: '' })),
      vault: {
        itemId: meta.itemId,
        revision: meta.revision,
        kind: 'card',
        label: labelFor(meta),
        ...(frameOrigin && frameOrigin !== topOrigin ? { frameOrigin } : {}),
        ...(order.totalMinor !== undefined && order.currency && order.display ? { order: { merchant: order.merchant, totalMinor: order.totalMinor, currency: order.currency, display: order.display } } : {}),
      },
    }
  },
  async run(ctx, args, facts: VaultActionFacts) {
    let started = false
    try {
      const approved = facts.vault
      const tabId = facts.tabId
      const profileId = facts.profileId
      if (!approved || !tabId || !profileId || !facts.fields?.length) {
        return err('internal', 'fill_saved_card: facts are incomplete.')
      }
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the vault filled anything.')
      const tab = await requireTab(ctx, tabId)
      if (originOfUrl(tab.url) !== facts.origin || stripFragment(tab.url) !== stripFragment(facts.url ?? tab.url)) {
        return err('target_changed', 'The page changed after you were asked. Nothing was filled.')
      }
      const refs = cardRefs(args)
      if (refs.length !== facts.fields.length) return err('target_changed', 'The card fields changed after you were asked. Nothing was filled.')
      const fields: VaultFillRequest['fields'] = []
      const nowTargets: TargetFacts[] = []
      for (const [i, { ref, part }] of refs.entries()) {
        const now = await resolveTargetFacts(ctx, tabId, ref)
        const approvedTarget = facts.fields[i]!.target
        if (!sameTarget(now, approvedTarget)) {
          return err('target_changed', 'A card field moved or was replaced after you were asked. Nothing was filled.')
        }
        fields.push({ target: approvedTarget, part })
        nowTargets.push(now)
      }
      // VAULT3 card guard, at the fill: read the order again. The shop, the total and the currency must still be what the person was asked about (a higher total, another currency, an unreadable
      // total or another shop = one plain sentence and a NEW question with the new facts), the frame must still be the shop's or a payment company's, the limits and the one-shop rule must hold.
      // VAULT4: a card field the person could not see is never filled, at the fill as at the question (a page can hide the form AFTER the answer; the person's answer was about a form they could see)
      if (nowTargets.some((t) => fieldIsHidden(t))) return err('blocked_by_policy', 'A card field on this page is not visible, so the card was not filled. Call request_user_help so the user can pay themselves.')
      const orderNow = await readOrder(ctx, tab, nowTargets[0]!)
      const numberFrame = originOfUrl(nowTargets[0]!.frameUrl)
      const guard = guardCardFill({
        runId: ctx.runId,
        approved: { merchant: approved.order?.merchant ?? merchantOf(facts.url ?? tab.url), ...(approved.order ? { totalMinor: approved.order.totalMinor, currency: approved.order.currency } : {}) },
        page: orderNow,
        frameOrigin: numberFrame ?? originOfUrl(tab.url) ?? '',
        topOrigin: originOfUrl(tab.url) ?? '',
      })
      if (!guard.result.ok) {
        const again = guard.result.kind === 'ask_again' ? ' Call fill_saved_card again: the user will be asked again with the new facts.' : ' Call request_user_help so the user can pay themselves.'
        return err('blocked_by_policy', `${cardGuardText(guard.result.reason, orderNow.merchant)}${again}`)
      }
      const cardMeta = recallListed(ctx.runId, approved.itemId)
      const request: VaultFillRequest = {
        runId: ctx.runId,
        tabId,
        profileId,
        itemId: approved.itemId,
        revision: approved.revision,
        fields,
        ...(cardMeta ? { display: `Pay with ${labelFor(cardMeta)} on ${hostOf(tab.url) || 'this site'}${orderNow.display ? ` for ${orderNow.display}` : ''}` } : {}),
      }
      started = true
      const seen = vaultNotes(ctx)
      const result = await fillNoting(ctx, request, seen.notes)
      if (!result.ok) return afterVerifyFailure(result)
      // the ledger of what the vault filled a card for (shop, total, currency, task; never the number): the per-day limit and the one-shop rule read it
      recordCardUse({ runId: ctx.runId, merchant: orderNow.merchant, ...(orderNow.totalMinor !== undefined ? { amountMinor: orderNow.totalMinor } : {}), ...(orderNow.currency ? { currency: orderNow.currency } : {}) })
      return ok({ filled: true as const, text: 'Filled the saved card. The security code is typed by the user: call request_security_code with the ref of its field. Paying is a separate step.', method: seen.method() }, result.delivery)
    } catch (error) {
      return toToolErr(error, { writes: started ? 1 : 0 })
    }
  },
}

// ---------------------------------------------------------------------------------------------
// request_file
// ---------------------------------------------------------------------------------------------

const requestFileSchema = z.object({ multiple: z.boolean().optional().describe('Allow choosing several files.') }).strict()

export const requestFileTool: AciraTool<z.infer<typeof requestFileSchema>> = {
  name: 'request_file',
  description:
    'Ask the user to choose a file on their computer (for example to attach to an upload form). Opens the browser\'s own file picker. Returns the chosen path(s); only files chosen this way can be passed to upload. If the user cancels you get an empty list.',
  inputSchema: requestFileSchema,
  effect: 'read',
  async facts() {
    return { tool: 'request_file', kind: 'meta', effect: 'read' } satisfies ActionFacts
  },
  async run(ctx, args) {
    try {
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before the file picker opened.')
      const paths = (await ctx.host.openFileDialog({ title: 'Choose a file for Acira', multiple: args.multiple === true })).slice(0, 10)
      recordPickedFiles(ctx.runId, paths)
      const files = paths.map((path) => ({ path, name: path.split(/[\\/]/).pop() ?? path }))
      const text = files.length ? `The user chose: ${files.map((f) => f.path).join(', ')}` : 'The user did not choose a file.'
      return ok({ files, text }, 'done')
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}

// ---------------------------------------------------------------------------------------------

/** The five vault tools for R's registry (fresh array). */
export function createVaultTools(): AciraTool[] {
  return [listSavedLoginsTool, listSavedCardsTool, fillSavedLoginTool, fillSavedTotpTool, fillSavedCardTool, fillGeneratedPasswordTool, saveGeneratedPasswordTool, requestFileTool, fillMailedCodeTool, openMailedLinkTool]
}

export const vaultTools: AciraTool[] = createVaultTools()
