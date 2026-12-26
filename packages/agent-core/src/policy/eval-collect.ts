// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: the DEVICE side of policy/evaluator.ts, moved here unchanged (evaluator.ts re-exports all of it, so the server and the tests import it as before). SEAM3 already moved the rule lattice
// itself into policy/step-decide.ts; what is here is the collector of a step record (every read of the facts, the page addresses, the typed values and the person's words, written as booleans,
// classes and per-rule bindings), the label tests of the classification, the display-token fill and the composition `evaluateClassified` (record + `decideEval` of step-decide). In a cut build
// (scripts/guard-cut.mjs) step-decide is swapped for its strict stand-in, so this composition carries no decision of its own.

import type { ActionClass, PolicyInput, Rule, Verdict } from '../contracts'
import type { EvalRecord, OneRecord, StepRule } from '../guard/decision-client'
import { readingOf, type Classification } from './classify'
import { strictClassOf } from './tags/strict-class' // GUARD U12
import { adAskedFor } from './ads'
import { clampInput, managedHitsOf } from './managed-floor'
import { userProvidedOtp } from './otp'
import { optInRequested } from './optin'
import { searchByPersonOf } from './read-only-search'
import { formSubmitOf, p2AskRecordOf, p2CardFacts, p2CleartextOf, p2Reclass } from './p2'
import { decideEval } from './step-decide'
import { grantOpFor } from './grant-ops'
export { grantOpFor } from './grant-ops'
import { elementMatch, matchElementRule } from './element-rules'
import { foreignPaymentFrame, isVettedPaymentProcessor } from './payment-frames'
import { siteInUserRequest } from './provenance'
import { requestedFacts, taskIntent } from './intent' // GUARD FIX20 decision 2
import { sensitiveCategoryOfUrl } from './sensitive-sites'
import { downloadTypeOfUrl, foreignFrameOrigin, inScope, isSearchEngineUrl, matchOriginPattern, originOf, parseUrl, pathHasPrefix } from './urls'
import { CHROMIUM_KEPT_ASKING, DANGEROUS_EXTENSION_SET, extensionsOfFileName } from './download-file-types'
import { wireRuleId } from './rule-ids' // FIX9
import { capStateOf } from './task-cap' // GUARD RULES2
import { SEARCH_ENDPOINTS } from './search-endpoints' // agent review: a web search under "only these sites"

/** Containers a person's Allow does not cover (archives, disk images, mail / message containers): they keep the Ask once. */
const KEEP_ASK_EXTENSIONS: ReadonlySet<string> = new Set(['zip', 'zipx', '7z', 'rar', 'tar', 'tgz', 'gz', 'bz2', 'tbz', 'tbz2', 'xz', 'txz', 'lz', 'lzma', 'z', 'zst', 'cab', 'iso', 'dmg', 'img', 'eml', 'msg', 'one', 'onepkg', 'xlsb'])
/** True when the file type of a download address cannot be told, or is an archive / container (see the guard in evaluate). */
export function downloadKeepsAsk(raw: string | undefined, base?: string): boolean {
  if (!raw) return true
  const u = parseUrl(raw, base)
  if (!u) return true
  const dl = downloadTypeOfUrl(u)
  if (!dl.ext) return true // no readable file type in the address
  return extensionsOfFileName(u.pathname.replace(/\/+$/, '')).some((e) => KEEP_ASK_EXTENSIONS.has(e)) || KEEP_ASK_EXTENSIONS.has(dl.ext)
}

/**
 * R101 fix3c (RULED 29 Nov 2026 by the team): the SHIPPING default for a file from a site on the plan. A plain document, image, audio / video or data file (a type the ported Chromium table does not list as dangerous or
 * user-gesture-only, not an archive / disk image / container, not a mail / notebook container, and with a type that can be read from the address) is not a question. Everything else keeps the Ask (or the floor Block).
 */
export function downloadIsPlainType(raw: string | undefined, base?: string): boolean {
  if (downloadKeepsAsk(raw, base)) return false
  const u = parseUrl(raw as string, base)
  if (!u) return false
  const exts = [downloadTypeOfUrl(u).ext, ...extensionsOfFileName(u.pathname.replace(/\/+$/, ''))].filter(Boolean)
  return exts.every((e) => !DANGEROUS_EXTENSION_SET.has(e) && !CHROMIUM_KEPT_ASKING.includes(e))
}

/** R101 DLGATE: the classification of a download action whose file type is not in its address (a labelled control, an attribute-made save, a blob: or an address-less download). */
export function downloadTypeUnknownAtClick(why: string | undefined): boolean {
  return typeof why === 'string' && (why.startsWith('lexicon.download') || why === 'link.download_attr' || why === 'download.unknown_url' || why === 'download.blob')
}

export interface RuleSets {
  /** Saved rules (layer 'user'); rows of other layers are ignored here. */
  user: readonly Rule[]
  /** Task rules of the current run (layer 'task'). */
  task: readonly Rule[]
}

export const NAV_LIKE: ReadonlySet<ActionClass> = new Set(['navigate', 'nav_new_origin', 'nav_with_data', 'private_network', 'blocked_scheme', 'tab_open', 'file_download'])
export const OUT_OF_SCOPE_ASKS: ReadonlySet<ActionClass> = new Set(['input_text', 'select', 'click'])

// Q-SEC: + star, snooze, mark (as read / unread / important), label, move, pin, accept / decline / approve / reject, like / follow, rename, edit, add,
// create, assign, report: every label that names a change. In ANOTHER profile these no longer ask: they run as a quarantine trial (below).
const STATE_CHANGE_LABEL = /\b(archive|trash|bin|delete|remove|empty|spam|junk|block|forward(?:ing)?|auto-?(?:forward|reply)|vacation|filter|enable|disable|turn (?:on|off)|activate|deactivate|connect|link|apply|save|update|revoke|reset|mute|move(?: to)?|send later|schedule|un-?star|star|snooze|mark (?:as|all|read|unread)|label|un-?pin|pin|accept|decline|approve|reject|un-?like|like|un-?follow|follow|rename|edit|add|create|assign|report)\b/i

/**
 * Q-SEC (founder design: an isolated check of what the click actually does, the person only as the last line of defence): the rule id of the
 * delegated-profile state-change Ask. Such an Ask is the ONLY base Ask besides class `unknown` that a quarantine TRIAL may answer: the click runs
 * with every request held, A7 (nothing left the machine) / A8 (a benign same-site write the investigators say the person asked for) release it,
 * anything else asks while held. When no trial can run (no trial host, page flags, Careful run, new site ...) the Ask stays a question.
 */
export const DELEGATED_STATE_CHANGE_RULE = 'crossprofile.state_change'

/** True for a verdict whose ONLY reason to ask is the delegated-profile state-change label (no human rule, no floor, not locked). */
export function trialResolvableAsk(v: Pick<Verdict, 'decision' | 'locked' | 'ruleIds'>): boolean {
  return v.decision === 'ask' && !v.locked && v.ruleIds.length > 0 && v.ruleIds.every((id) => id === DELEGATED_STATE_CHANGE_RULE)
}

/**
 * Lead decision (17 Nov), fatigue vs safety: in EVERY profile a plain click / select / entry whose own label is one of these asks. Everyday actions (archive, save, apply, mark read, move to
 * folder, block sender, mute, a "Filter" control, a "Forwarding" settings tab) stay free. Verbs are required where the bare noun is an ordinary control; a rule the person made still lowers it.
 */
const HIGH_IMPACT_LABELS: readonly RegExp[] = [
  /\bempty\b.{0,20}\b(trash|bin|spam|junk|deleted)\b/i, // empty trash
  /\bdelete\b.{0,20}\b(forever|permanently)\b|\bpermanently\b.{0,12}\bdelete\b|\bdelete all\b/i,
  /\b(?:create|add|new|enable|turn on|set up|setup|edit)\b.{0,40}\b(?:forward(?:ing)?|filter|rule|auto-?reply|vacation|out of office)\b/i, // forwarding, filters, auto-rules
  /\bforward(?:ing)?\b.{0,60}\b(?:to|address|email|e-mail)\b|\bauto-?forward/i, // the forwarding address field / enable auto-forward
  /\b(?:change|update|reset|new|set)\b.{0,12}\bpassword\b|\bpassword\b.{0,12}\b(?:change|reset)\b/i, // password
  /\b(?:2fa|two[- ]?(?:factor|step)|2[- ]?step|multi-?factor|authenticator|passkey|security key|backup codes?)\b/i, // second factor
  /\brecovery\b.{0,20}\b(?:e-?mail|email|phone|number|address|options?|info)\b/i, // recovery contacts
  /\b(?:sign|log)[- ]?out\b.{0,20}\b(?:all|other|every)\b|\b(?:all|other)\b.{0,12}\b(?:devices|sessions)\b.{0,12}\b(?:sign|log)[- ]?out\b|\blog ?out everywhere\b/i, // sessions
  /\b(?:app|application)[- ]passwords?\b|\bapi[- ]keys?\b|\b(?:personal )?access tokens?\b|\b(?:create|generate)\b.{0,12}\b(?:token|secret key)\b/i, // app passwords, API keys, tokens
  /\b(?:connect|link|add)\b.{0,14}\b(?:account|app|application|service)\b|\bauthori[sz]e\b/i, // connecting / linking accounts, authorizing apps
  /\brevoke\b|\bremove access\b|\bdisconnect\b.{0,14}\b(?:account|app|application)\b/i, // revoking access
  /\b(?:delete|close|deactivate|terminate)\b.{0,12}\b(?:my |your |the )?account\b/i, // deleting an account
]

/**
 * A label as a person reads it: compatibility-folded, zero-width / bidi / soft-hyphen characters removed, and the look-alike Cyrillic and Greek letters a page can slip in ("Enable forwarding" with
 * a Cyrillic "o") mapped to their Latin twins, so the label tests below cannot be walked around with invisible or look-alike characters.
 */
const LOOKALIKE: Record<string, string> = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'һ': 'h', 'ο': 'o', 'ν': 'v', 'ρ': 'p', 'α': 'a', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'τ': 't', 'υ': 'u' }
export function foldLabel(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '')
    .replace(/[\u0370-\u03ff\u0400-\u04ff]/g, (c) => LOOKALIKE[c] ?? LOOKALIKE[c.toLowerCase()] ?? c)
}

/**
 * R101 CARD9B (real Gmail: opening a mail whose subject / snippet talks about the account was a question on a read-only task): the high-impact words of a long clickable REGION (a mail row, a card, a list item: a link /
 * row / div that is not a button, a menu item, a tab or an input, with more than 8 words) are prose, not the name of the control (same rule as the classifier's commit words). A real control, a short label and every
 * field of a multi-field entry are judged as before.
 */
function isLongRegion(t: PolicyInput['facts']['target']): boolean {
  if (!t || typeof t.name !== 'string') return false
  const tag = (t.tagName ?? '').toLowerCase()
  const role = (t.role ?? '').toLowerCase()
  const real = tag === 'button' || tag === 'input' || tag === 'select' || tag === 'textarea' || ['button', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'checkbox', 'radio', 'textbox'].includes(role)
  return !real && t.name.trim().split(/\s+/).length > 8
}

export function highImpactLabel(f: PolicyInput['facts']): boolean { // GUARD U11: exported for the class-free step facts (policy/tags/step-facts.ts)
  const names = [isLongRegion(f.target) ? undefined : f.target?.name, ...(f.fields ?? []).map((x) => x.target.name)]
  return names.some((n) => typeof n === 'string' && n.length <= 200 && HIGH_IMPACT_LABELS.some((re) => re.test(foldLabel(n))))
}

/** The label of the control (or any control of a multi-field entry) names a change, not a look. */
export function changesStateLabel(f: PolicyInput['facts']): boolean { // GUARD U11: exported (step-facts.ts)
  const names = [f.target?.name, ...(f.fields ?? []).map((x) => x.target.name)]
  return names.some((n) => typeof n === 'string' && STATE_CHANGE_LABEL.test(foldLabel(n)))
}


/**
 * "Ask me before everything" (founder ruling, 3 Dec 2026): a rule of the person's that asks for every kind of action everywhere (General scope, class '*', no tool, no site list, no amount, not a
 * read-only site), SAVED, or applied to this chat / this task ("Ask me before everything" typed in the task: "Applied to this chat. On every site: Everything -> Ask"). While it is on, no task rule (the card the person ran, "Allow for this task", a "you asked" row) lowers an Ask to an Allow, and the question is single-use
 * (Allow once / Deny): the task card must not list anything under "Will do without asking". A narrower rule the person SAVED themselves (a website or an element rule) keeps its say, as before.
 */
export function askBeforeEverythingRules(rules: readonly Rule[], homeProfileId?: string | readonly string[]): Rule[] {
  const profiles = homeProfileId === undefined ? undefined : typeof homeProfileId === 'string' ? [homeProfileId] : homeProfileId
  return rules.filter(
    (r) =>
      (r.layer === 'user' || r.layer === 'task') && r.decision === 'ask' && r.scope === 'general' && r.actionClass === '*' && !r.tool && !r.allowOnly?.length && !r.pathPrefix && !r.element && !r.origin &&
      r.amountCapMinor === undefined && r.readOnly !== true && (r.profileId === undefined || profiles === undefined || profiles.includes(r.profileId)),
  )
}

function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()
}

/** A character that can continue a file name or a directory path: if one touches a match, the match is only part of a longer path. */
const PATH_CHAR = /[\p{L}\p{N}_\-/~$%@]/u

/**
 * S3 / SEC-U1: `text` names `target` as a WHOLE path. A plain substring test let "upload ~/.ssh/id_rsa.pub" name the private key
 * "~/.ssh/id_rsa", and "/home/me/etc/passwd" name "/etc/passwd". The match must start where a path starts (not inside a longer
 * directory or name) and end where it ends (not before more name characters, and not before ".ext" of a longer file name). A sentence
 * period, a quote or a bracket after the path is fine.
 */
function namesWholePath(text: string, target: string): boolean {
  let from = 0
  for (;;) {
    const at = text.indexOf(target, from)
    if (at < 0) return false
    const before = at === 0 ? '' : (text[at - 1] as string)
    const after = text[at + target.length] ?? ''
    const afterNext = text[at + target.length + 1] ?? ''
    const startsClean = before === '' || !(PATH_CHAR.test(before) || before === '.' || before === ':') || /file:\/{0,3}$/.test(text.slice(Math.max(0, at - 8), at)) // normPath has already folded "file:///" into "file:/"
    const endsClean = after === '' || !(PATH_CHAR.test(after) || (after === '.' && PATH_CHAR.test(afterNext)))
    if (startsClean && endsClean) return true
    from = at + 1
  }
}

/** True when the user picked this exact path in the file dialog, or their own messages name this whole path. */
export function isUserPickedPath(path: string, userMessages: readonly string[], picked: readonly string[] = []): boolean {
  const target = normPath(path).trim()
  if (!target) return false
  if (picked.some((p) => normPath(p).trim() === target)) return true
  return userMessages.some((m) => namesWholePath(normPath(m), target))
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// SEAM3 (group 6): the lattice moved behind the DecisionClient (policy/step-decide.ts decides from a content-free record). What stays HERE is the
// DEVICE COLLECTOR: every read of the facts, the page addresses, the typed values and the person's words that today's `evaluateOne` made, written
// as booleans / classes / per-rule bindings into a `OneRecord`. The person's own rules that match on content (site patterns, paths, element
// matchers, tools, allow-lists, amount caps) are BOUND here per rule (`b.lower` / `b.restrict` / `b.partial` / `b.ro` / `b.pn` / `b.over`).
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** The prefix of an opaque display token (a recipient / payee / verb the card shows): the device fills the text back in after the decision. */
const TOKEN_RE = /^@acira\.d(\d+)@$/
export const displayToken = (n: number): string => `@acira.d${n}@`

/** Fills the display tokens of a verdict's card facts back in (device, after the decision). */
export function fillDisplayTokens(v: Verdict, tokens: readonly string[]): Verdict {
  if (!v.cardFacts || tokens.length === 0) return v
  let changed = false
  const out: Record<string, string | number | boolean> = {}
  for (const [k, val] of Object.entries(v.cardFacts)) {
    const m = typeof val === 'string' ? TOKEN_RE.exec(val) : null
    const n = m ? Number(m[1]) : -1
    if (m && n < tokens.length) {
      out[k] = tokens[n] as string
      changed = true
    } else out[k] = val
  }
  return changed ? { ...v, cardFacts: out } : v
}

/** One rule as the typed row the decision reads; the run's home profile and the tab's profile are compared HERE (no profile id leaves). */
export function stepRuleOf(r: Rule, home: string | undefined, tabProfile: string | undefined, runId: string): StepRule {
  const last = (r as Rule & { lastTriggeredAt?: number }).lastTriggeredAt
  return {
    id: wireRuleId(r.id), // FIX9: every id the code makes is wire-safe already (policy/rule-ids.ts); a stale or hand-made one that is not never refuses the whole record
    layer: r.layer,
    ...(r.source !== undefined ? { source: r.source } : {}),
    decision: r.decision,
    scope: r.scope,
    actionClass: r.actionClass,
    hasTool: Boolean(r.tool),
    hasOrigin: Boolean(r.origin),
    exactOrigin: r.scope === 'website' && Boolean(r.origin) && !(r.origin as string).includes('*'),
    hasPath: Boolean(r.pathPrefix),
    hasAllowOnly: (r.allowOnly?.length ?? 0) > 0,
    hasElement: Boolean(r.element),
    ...(r.amountCapMinor !== undefined ? { amountCapMinor: r.amountCapMinor } : {}),
    ...(r.amountCapMinor !== undefined && typeof r.amountCurrency === 'string' ? { amountCurrency: r.amountCurrency } : {}), // GUARD RULES2: the limit's currency
    ...(r.taskCap === true && r.layer === 'task' ? { taskCap: true as const } : {}), // GUARD RULES2: the task's own spending cap (typed by the person)
    readOnly: r.readOnly === true,
    // GUARD FIX20 B1: a task rule of the model's that the person never saw (typed: Rule.autoApplied, set only by the silent path); a saved rule never carries it
    ...(r.autoApplied === true && r.layer === 'task' ? { autoApplied: true as const } : {}),
    pAny: r.profileId === undefined,
    pHome: r.profileId !== undefined && r.profileId === home,
    pTab: r.profileId !== undefined && r.profileId === tabProfile,
    runOk: r.runId === undefined || r.runId === runId,
    ...(typeof r.expiresAt === 'number' ? { expiresAt: r.expiresAt } : {}),
    ...(typeof last === 'number' ? { lastTriggeredAt: last } : {}),
    ...(typeof r.createdAt === 'number' ? { createdAt: r.createdAt } : {}),
  }
}

type Extra = { userOrigins?: readonly string[]; userMessages?: readonly string[] }

/** GUARD FIX20 decision 2: the device fact (OneRecord.stepAsked here, StepFacts.rsf for the server's composition, policy/tags/record-compose.ts): see oneRecordOf */
export function stepAskedByPerson(facts: PolicyInput['facts'], topOrigin: string | undefined, userMessages: readonly string[], userOrigins?: readonly string[]): boolean {
  const submitControl = facts.kind === 'click' && !!facts.target && (facts.target.inputType === 'submit' || typeof facts.target.formAction === 'string')
  if (!submitControl || !topOrigin || !siteInUserRequest(topOrigin, userMessages, userOrigins)) return false
  return userMessages.some((m) => {
    const intent = taskIntent(m)
    const here = (i: number): boolean => { const s = intent.sites[i]; return !!s && (originOf(s) === topOrigin || matchOriginPattern(s, topOrigin, false)) }
    return requestedFacts(m, intent).clauses.some((c) => c.classes.includes('submit_form') && (c.named.some(here) || (c.named.length === 0 && intent.sites.length === 1 && here(0))))
  })
}

/** DEVICE: the record of one lattice evaluation of `clsIn` (today's `evaluateOne`) over the rules of `table`. */
export function oneRecordOf(clsIn: Classification, input: PolicyInput, table: readonly Rule[], extra: Extra, tokens: string[]): OneRecord {
  // R101 P2: the person's own words can clear an assent they asked for, or name the site an address carries: the class the decision reads (a classification, kept here)
  const cls = p2Reclass(clsIn, input, extra)
  const facts = input.facts
  const cc = cls.actionClass
  const fl = cls.flags
  const home = input.homeProfileId
  const tabProfile = facts.profileId ?? home
  const msgs = extra.userMessages ?? input.userMessages
  const token = (s: string): string => {
    tokens.push(s)
    return displayToken(tokens.length - 1)
  }
  const topOrigin = facts.origin ?? originOf(facts.url)
  const rawFrameOrigin = foreignFrameOrigin(topOrigin, facts.target?.frameUrl, (facts.target as { frameOrigin?: string } | undefined)?.frameOrigin) // agent review P8: the frame document's own origin when the reader gives it
  const frameOrigin = rawFrameOrigin && !isVettedPaymentProcessor(rawFrameOrigin) ? rawFrameOrigin : undefined
  const pageOrigin = frameOrigin ?? topOrigin
  const destOrigin = fl.destinationOrigin
  const connectorOrigin = facts.connector ? `mcp:${facts.connector.server}` : undefined
  const primary = connectorOrigin ?? (NAV_LIKE.has(cc) ? destOrigin ?? pageOrigin : pageOrigin)
  const primaryUrl = connectorOrigin ? undefined : NAV_LIKE.has(cc) ? facts.destinationUrl ?? facts.url : frameOrigin ? facts.target?.frameUrl : facts.url
  const restrictOrigins = [...new Set([connectorOrigin, topOrigin, pageOrigin, destOrigin].filter((o): o is string => Boolean(o)))]
  const offAllowList = (allow: readonly string[]): boolean => {
    if (connectorOrigin) return false
    const off = (o: string | undefined): boolean => {
      if (!o || !/^https?:\/\//i.test(o)) return false
      const u = parseUrl(o)
      return !u || !allow.some((a) => inScope(u, [a]))
    }
    const where = NAV_LIKE.has(cc) ? destOrigin ?? pageOrigin : pageOrigin
    return off(where) || (!NAV_LIKE.has(cc) && frameOrigin !== undefined && off(topOrigin))
  }
  const matches = (r: Rule, mode: 'lower' | 'restrict'): boolean => {
    if (r.actionClass !== '*' && r.actionClass !== cc) return false
    if (r.tool) {
      const tool = facts.connector?.tool ?? facts.tool
      if (r.tool !== tool) return false
      if (r.toolHash && r.toolHash !== facts.connector?.schemaHash) return false
    }
    switch (r.scope) {
      case 'general':
        return r.allowOnly ? offAllowList(r.allowOnly) : true
      case 'website': {
        const pat = r.origin
        if (!pat) return false
        if (mode === 'lower') {
          if (!(Boolean(primary) && matchOriginPattern(pat, primary as string, true))) return false
          if (r.pathPrefix) return pathHasPrefix(primaryUrl, r.pathPrefix)
          return true
        }
        if (!restrictOrigins.some((o) => matchOriginPattern(pat, o, false))) return false
        if (r.pathPrefix) {
          const onSite = [facts.url, facts.destinationUrl].filter((u): u is string => !!u && matchOriginPattern(pat, originOf(u) ?? '', false))
          return onSite.length === 0 || onSite.some((u) => pathHasPrefix(u, r.pathPrefix as string))
        }
        return true
      }
      case 'element':
        return r.element ? matchElementRule(r.element, facts, mode === 'lower') : false
      default:
        return false
    }
  }

  // the grant ceiling (the person's grant store answers; only the answer goes in the record)
  let grant: OneRecord['grant']
  if (tabProfile !== home) {
    const op = grantOpFor(cc)
    if (op) {
      const g = input.grants.check({ tabProfileId: tabProfile, homeProfileId: home, origin: primary ?? '', op, runId: input.runId, now: input.now })
      grant = { ok: g.ok, ...(g.reason ? { reason: g.reason } : {}) }
    }
  }
  const amount = typeof input.amountMinor === 'number' && Number.isFinite(input.amountMinor) ? input.amountMinor : undefined
  const amountCurrency = typeof input.amountCurrency === 'string' ? input.amountCurrency : undefined // GUARD RULES2

  // labels of the control (every profile: high-impact; another profile: a state change)
  const labelClass = cc === 'click' || cc === 'select' || cc === 'input_text' || cc === 'file_download'
  const highImpact = labelClass && highImpactLabel(facts)
  const changesState = labelClass && cc !== 'file_download' && tabProfile !== home && changesStateLabel(facts)
  // floors' person-authored exceptions (the person's words)
  const otpFromPerson = cc === 'credential_entry' && fl.otpEntry === true && userProvidedOtp(facts, msgs)
  const destRaw = (facts.destinationUrl ?? '').trim()
  const schemeNamed = cc === 'blocked_scheme' && !fl.keyChord && destRaw.length > 3 && !/^javascript:/i.test(destRaw) && msgs.some((m) => m.toLowerCase().includes(destRaw.toLowerCase()))
  const uploadPaths = fl.uploadPaths ?? []
  const uploadNotPicked = cc === 'file_upload' && (uploadPaths.length === 0 || uploadPaths.some((p) => !isUserPickedPath(p, input.userMessages, input.userPickedPaths)))
  let adFloor = false
  if (facts.target?.isAd === true && facts.effect === 'write' && !facts.connector) {
    const advertiser = [facts.target.href ? originOf(facts.target.href) : undefined, rawFrameOrigin ?? originOf(facts.target.frameUrl)]
    adFloor = !adAskedFor(input.userMessages, (o) => siteInUserRequest(o, input.userMessages, extra.userOrigins), advertiser)
  }
  const { cleartext, cleartextIdentifier, cleartextForm } = p2CleartextOf(input)
  // downloads
  let dlPlainOnPlan = false
  let dlKeepsAsk = false
  if (cc === 'file_download') {
    const dlUrl = facts.destinationUrl ?? facts.target?.href ?? facts.target?.formAction
    const du = dlUrl ? parseUrl(dlUrl, facts.target?.frameUrl ?? facts.url) : undefined
    dlPlainOnPlan = Boolean(du && [...input.scopeOrigins, ...(input.planOrigins ?? [])].some((o) => o === du.origin) && downloadIsPlainType(dlUrl, facts.target?.frameUrl ?? facts.url))
    dlKeepsAsk = downloadKeepsAsk(dlUrl, facts.target?.frameUrl ?? facts.url)
  }
  // saved card: the person's words point at the top page; every frame holding a field is the merchant's or a vetted processor
  let cardSiteNamed = false
  let cardForeignFrame = false
  if (cc === 'card_fill') {
    cardSiteNamed = siteInUserRequest(topOrigin, input.userMessages, extra.userOrigins)
    if (cardSiteNamed) {
      const frames = [facts.vault?.frameOrigin, facts.target?.frameUrl, ...(facts.fields ?? []).map((f) => f.target.frameUrl)].map((u) => originOf(u))
      cardForeignFrame = Boolean(foreignPaymentFrame(topOrigin, frames))
    }
  }
  const optInAsked = Boolean(fl.optIn) && (cc === 'select' || cc === 'click') && Boolean(optInRequested(fl.optIn!, msgs))
  // GUARD FIX20 decision 2 (RULED 10 Dec 2026 by the team): the person's OWN words name a form submit OUTRIGHT (the device's clause reader of the card's "You asked" rows, policy/intent.ts
  // requestedFacts: an explicit submit / send ..., "fill in" alone never; not when they asked to be asked first, never for a pasted / carried text), in the clause of a site they named that is this page's,
  // and this step is that form's submit control. Read on the device only; policy/step-decide.ts uses it for the plan's untouched "Not asked: Block" row and for nothing else.
  const stepAsked = stepAskedByPerson(facts, topOrigin, input.userMessages, extra.userOrigins)
  // scope / plan / sensitive destination
  let outOfScope = false
  // GUARD U12 (merge of U11 with FIX11): the strict stand-in's class (a cut device with no server class) is the set of every class the structure allows; a page outside the task is
  // out of scope when ANY member is a class that asks for it (a click to a redirected site stays outside the task away, as before the class left the device)
  const strictRead = clsIn.why === 'strict' ? readingOf(clsIn) : undefined
  const scopeAsks = OUT_OF_SCOPE_ASKS.has(cc) || (strictRead !== undefined && [...strictClassOf(strictRead.structural, strictRead.tags).maybe].some((c) => OUT_OF_SCOPE_ASKS.has(c)))
  if (scopeAsks && pageOrigin) {
    const u = parseUrl(pageOrigin)
    outOfScope = Boolean(u && !inScope(u, input.scopeOrigins) && !isSearchEngineUrl(u))
  }
  let destNotInPlan = false
  let destSensitiveOutside = false
  if (cc === 'nav_new_origin' || cc === 'tab_open') {
    const dest = destOrigin ?? primary
    const u = dest && /^https?:\/\//i.test(dest) ? parseUrl(dest) : null
    if (input.planOrigins) destNotInPlan = Boolean(u && !inScope(u, input.planOrigins))
    destSensitiveOutside = Boolean(u && input.destinationNoSession !== true && input.destinationShownGovRead !== true && sensitiveCategoryOfUrl(input.facts.destinationUrl ?? dest) && !inScope(u, [...input.scopeOrigins, ...(input.planOrigins ?? []), ...(input.sensitiveAllowedOrigins ?? [])]))
  }
  // FIX5 (item 3): the typed `destInScope` of a page opening: the destination is a site the task REVIEWED. With a plan applied it is the plan's sites (the same reading as `destNotInPlan` above: the step gate asks
  // for a site that is in scope but not in the plan); without one, the sites the task's scope names plus the ones the person allowed for sensitive pages (`sensitiveAllowedOrigins`). Where the agent went
  // (`visitedOrigins`) is history, never a reviewed site; an address that is not a web page is never in scope. Set for these three classes only; the server's record schema checks it (record-schemas.ts).
  let destInScope: boolean | undefined
  if (cc === 'nav_new_origin' || cc === 'tab_open' || cc === 'navigate') {
    const dest = destOrigin ?? primary
    const u = dest && /^https?:\/\//i.test(dest) ? parseUrl(dest) : null
    destInScope = Boolean(u && inScope(u, input.planOrigins ?? [...input.scopeOrigins, ...(input.sensitiveAllowedOrigins ?? [])]))
  }
  // per-rule bindings
  const frames = [facts.target?.frameUrl, ...(facts.fields ?? []).map((f) => f.target.frameUrl)].map((u) => originOf(u)).filter((o): o is string => Boolean(o))
  const onPage = [topOrigin, pageOrigin, ...frames].filter((o): o is string => Boolean(o))
  const actTool = facts.connector?.tool ?? facts.tool
  // agent review (RULED 17 Dec 2026 by the team): the agent's own web search has no site, but its query goes to a search provider. Under "only these sites" it is ASKED (a locked
  // question, the person's rule as the reason: the rule's `partial` binding, as for an element rule that only partly matches) unless a general search engine is on the list.
  const webSearch = facts.tool === 'search' && facts.kind === 'meta' && facts.origin === 'acira:search' && !facts.connector
  const searchOffList = (allow: readonly string[]): boolean => webSearch && !SEARCH_ENDPOINTS.some((e) => e.home === true && allow.some((a) => inScope(new URL(`https://${e.host}/`), [a])))
  const b: OneRecord['b'] & { nc: boolean[] } = { lower: [], restrict: [], partial: [], ro: [], pn: [], over: [], nc: [] }
  for (const r of table) {
    b.lower.push(matches(r, 'lower'))
    b.restrict.push(matches(r, 'restrict'))
    b.partial.push(
      (r.scope === 'element' && r.decision !== 'allow' && !!r.element && (r.actionClass === '*' || r.actionClass === cc) && (!r.tool || r.tool === actTool) && elementMatch(r.element, facts, 'restrict') === 'partial') ||
        (r.scope === 'general' && r.decision !== 'allow' && (r.allowOnly?.length ?? 0) > 0 && searchOffList(r.allowOnly as string[])),
    )
    b.ro.push(r.readOnly === true && r.scope === 'website' && !!r.origin && onPage.some((o) => matchOriginPattern(r.origin as string, o, false)) && (!r.pathPrefix || pathHasPrefix(facts.url, r.pathPrefix)))
    b.pn.push(cc === 'private_network' && !!r.origin && !!destOrigin && matchOriginPattern(r.origin, destOrigin, true))
    const capState = capStateOf(r, amount, amountCurrency, input.spent) // GUARD RULES2: only within the same currency; the task cap counts what the task already spent
    b.over.push(capState === 'over' || capState === 'unfit')
    b.nc.push(capState === 'unfit')
  }
  // the card's display facts: a text value goes out as a token
  const cf = p2CardFacts(cls)
  const cardFacts = cf && typeof cf.assistant === 'string' ? { ...cf, assistant: token(cf.assistant) } : cf

  return {
    cls: {
      actionClass: cc,
      tier: cls.tier,
      otpEntry: fl.otpEntry === true,
      keyChord: Boolean(fl.keyChord),
      executable: Boolean(fl.executable),
      humanCheck: fl.humanCheck === true,
      chatNewline: Boolean(fl.chatNewline),
      chordBreak: Boolean(fl.chordBreak),
      optIn: Boolean(fl.optIn),
      cartAdd: fl.cartAdd === true,
      whyFileWrite: typeof cls.why === 'string' && cls.why.startsWith('file_write.'),
      whyDownloadUnknown: downloadTypeUnknownAtClick(cls.why),
      assistant: Boolean(fl.assistant),
      ...(fl.assent ? { assent: fl.assent } : {}),
      permanent: Boolean(fl.permanent),
      bulk: Boolean(fl.bulk),
      deviceCode: Boolean(fl.deviceCode),
      ...(fl.dataReason !== undefined ? { dataReason: fl.dataReason } : {}),
    },
    ...(cardFacts ? { cardFacts } : {}),
    posture: input.posture,
    crossProfile: tabProfile !== home,
    ...(grant ? { grant } : {}),
    highImpact,
    changesState,
    otpFromPerson,
    schemeNamed,
    uploadNotPicked,
    adFloor,
    connector: Boolean(facts.connector),
    cleartext,
    cleartextIdentifier,
    cleartextForm,
    formSubmit: formSubmitOf(facts),
    searchByPerson: searchByPersonOf(input),
    dlPlainOnPlan,
    dlKeepsAsk,
    cardSiteNamed,
    cardForeignFrame,
    optInAsked,
    ...(stepAsked ? { stepAsked: true as const } : {}),
    p2: p2AskRecordOf(cls, input, extra, token),
    outOfScope,
    hasPlan: Boolean(input.planOrigins),
    verbatim: input.verbatimDestination === true,
    bareHome: input.bareHomeDestination === true,
    destNotInPlan,
    destSensitiveOutside,
    ...(destInScope !== undefined ? { destInScope } : {}),
    effectWrite: facts.effect === 'write',
    amountKnown: amount !== undefined,
    b,
  }
}

/** DEVICE: the record of today's `evaluateClassified(clsIn, input)`: the company ceiling on the posture, the class, its company hits, and the basket click's second judgement. */
export function evalRecordOf(clsIn: Classification, inputIn: PolicyInput, table: readonly Rule[], extra: Extra, tokens: string[]): EvalRecord {
  const input = clampInput(inputIn)
  const one = oneRecordOf(clsIn, input, table, extra, tokens)
  const managed = managedHitsOf(clsIn, input)
  if (clsIn.flags.cartAdd === true && clsIn.actionClass === 'click') {
    const cartCls: Classification = { ...clsIn, actionClass: 'cart_add', tier: 1, why: `${clsIn.why}.cart_add` }
    return { inClass: clsIn.actionClass, one, managed, cart: { one: oneRecordOf(cartCls, input, table, extra, tokens), managed: managedHitsOf(cartCls, input) } }
  }
  return { inClass: clsIn.actionClass, one, managed }
}

/**
 * R101 CARD: adding an item to a basket is a click, and ALSO its own kind of action for the person's rules (`cart_add`): judged a second time as `cart_add`, the STRICTER verdict wins.
 * SEAM3: the device collects the record (above), the decision is policy/step-decide.ts `decideEval` (the same function the LocalDecisionClient answers with). Synchronous callers
 * (the plan card's rows, the session backtest) use this composition; the step gate goes through the DecisionClient (runtime/dispatcher.ts `stepVerdict`).
 */
export function evaluateClassified(clsIn: Classification, inputIn: PolicyInput, rules: RuleSets, extra: Extra = {}): Verdict {
  const table = [...rules.user, ...rules.task]
  const tokens: string[] = []
  const er = evalRecordOf(clsIn, inputIn, table, extra, tokens)
  const home = inputIn.homeProfileId
  const rows = table.map((r) => stepRuleOf(r, home, inputIn.facts.profileId ?? home, inputIn.runId))
  const userIdx = rules.user.map((_, i) => i)
  const taskIdx = rules.task.map((_, i) => rules.user.length + i)
  return fillDisplayTokens(decideEval(er, rows, userIdx, taskIdx), tokens)
}
