// SPDX-License-Identifier: AGPL-3.0-only
// Template-rendered one-line summaries for the work log (StepEvent.summary). Built from gate facts and fixed verbs;
// typed text and model reasoning are never included. Element names come from the page's accessibility tree, so they
// are sanitized (control/bidi characters stripped, 40 chars) and shown quoted as data.
// R101 UI-9 ("say"): each summary is a sentence id plus parameters (`stepSay`, src/say.ts); `stepSummary` is its English, written beside it as StepEvent.summary so stored history, exports and
// external agents read the same text as before. The panel renders the id in the person's language.

import { isQuarantineCode } from '../quarantine/q-codes' // SRV3 item B
import type { ActionFacts, OverLimit, StepEvent } from '../contracts'
import { say, sayEnglish, sayId, type Say, type SayId, type SayValue } from '../say'
import { verifyFailureSay } from '../vault/verify-say'
import { heldByNoCheck, UNATTENDED_RULE } from './unattended'
import { sanitizeValue } from './util'

const WEB_ORIGIN = /^(?:https?:\/\/|mcp:)/i

function pathOf(url: string | undefined): string | undefined {
  if (!url || !/^https?:\/\//i.test(url)) return undefined
  try {
    const p = new URL(url).pathname
    return p && p !== '/' ? sanitizeValue(p, 120) : undefined
  } catch {
    return undefined
  }
}

function webOrigin(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const o = new URL(url).origin
    return WEB_ORIGIN.test(o) ? o : undefined
  } catch {
    return undefined
  }
}

/**
 * Where a step happened and to what (R101 UI-9: the audit log shows it, and the session backtest re-checks the action from it): the page's origin and path
 * (never the query or hash, which can carry tokens), where a navigation went, and the control acted on (role and label, bounded, page-derived: shown as data).
 * No typed value, key or text is ever read here.
 */
export function stepWhere(f: ActionFacts): Pick<StepEvent, 'origin' | 'path' | 'dest' | 'destPath' | 'target' | 'fieldCount'> {
  const origin = f.connector ? `mcp:${sanitizeValue(f.connector.server, 60)}` : (webOrigin(f.url) ?? (f.origin && WEB_ORIGIN.test(f.origin) ? sanitizeValue(f.origin, 120) : undefined))
  const path = f.connector ? undefined : pathOf(f.url)
  // a click or key press has no destination of its own (the page decides where it goes); a navigation does
  const viaClick = f.kind === 'click' || f.kind === 'press'
  const dest = viaClick || f.connector ? undefined : webOrigin(f.destinationUrl)
  const destPath = viaClick || f.connector ? undefined : pathOf(f.destinationUrl)
  const t = f.target ?? f.fields?.[0]?.target
  const clip = (v: string | undefined): string | undefined => (v ? sanitizeValue(v, 80) || undefined : undefined)
  const a = t?.attrs
  const attrs = a ? Object.fromEntries(Object.entries({ id: clip(a.id), nameAttr: clip(a.nameAttr), testId: clip(a.testId), ariaLabel: clip(a.ariaLabel), formAction: clip(a.formAction) }).filter(([, v]) => v !== undefined)) : undefined
  return {
    ...(origin ? { origin } : {}),
    ...(path ? { path } : {}),
    ...(dest ? { dest } : {}),
    ...(destPath ? { destPath } : {}),
    ...(t ? { target: { role: sanitizeValue(t.role, 30), name: sanitizeValue(t.name, 60), ...(attrs && Object.keys(attrs).length ? { attrs } : {}) } } : {}),
    ...(f.fields && f.fields.length > 1 ? { fieldCount: Math.min(f.fields.length, 99) } : {}),
  }
}

function host(url: string | undefined): SayValue {
  if (!url) return say('say.a_page')
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return say('say.a_page')
  }
}

/** The control a step acted on: its role and its label as data ("button “Pay now”"), or the role, or "an element". */
/** 17 Dec (founder: "Did not click generic"): the accessibility roles that are no word for a person (a plain <div> or <span>, an element marked as layout only). */
const NO_WORD_ROLES: ReadonlySet<string> = new Set(['generic', 'none', 'presentation', 'unknown'])
export const roleHasWord = (role: string | undefined): boolean => !!role && !NO_WORD_ROLES.has(role.trim().toLowerCase())
function element(f: ActionFacts): SayValue {
  const t = f.target ?? f.fields?.[0]?.target
  if (!t) return say('say.el.an_element')
  const name = sanitizeValue(t.name, 40)
  const role = roleHasWord(t.role) ? t.role : undefined
  if (name) return say('say.el.named', { role: role || say('say.el.generic'), name })
  if (role) return say('say.el.role', { role })
  return t.role ? say('say.el.on_page') : say('say.el.an_element') // a role with no word: "an element on the page"
}

/** POLISH: a field's own label alone ("“Your name”"): after "Filled" the role word ("textbox") adds nothing. A control with no label keeps the role / "an element" of `element`. */
function elementLabel(f: ActionFacts): SayValue {
  const t = f.target ?? f.fields?.[0]?.target
  const name = t ? sanitizeValue(t.name, 40) : ''
  return name ? say('say.el.name_only', { name }) : element(f)
}

/** The sentence of a step: an id and its parameters (a host, a control's label, a count: data, never a typed value). */
export function stepSay(f: ActionFacts): Say {
  switch (f.kind) {
    case 'tabs':
      return say('say.step.tabs')
    case 'tab_open':
      return say('say.step.tab_open', { host: host(f.destinationUrl) })
    case 'tab_close':
      return say('say.step.tab_close')
    case 'tab_switch':
      return say('say.step.tab_switch')
    case 'navigate':
      return say('say.step.navigate', { host: host(f.destinationUrl ?? f.url) })
    case 'snapshot':
      return say('say.step.snapshot')
    case 'diff':
      return say('say.step.diff')
    case 'read':
      return say('say.step.read')
    case 'grep':
      return say('say.step.grep')
    case 'screenshot':
      return say('say.step.screenshot')
    case 'wait':
      return say('say.step.wait')
    case 'click':
      if (f.tool === 'dismiss_consent') return say('say.step.click_consent')
      if (f.tool === 'handle_dialog') return say('say.step.click_dialog')
      return say('say.step.click', { el: element(f) })
    case 'type':
      return say('say.step.type', { el: element(f) })
    case 'fill':
      return f.fields && f.fields.length > 1 ? say('say.step.fill_n', { n: f.fields.length }) : say('say.step.fill', { el: elementLabel(f) })
    case 'select':
      return say('say.step.select', { el: element(f) })
    case 'press':
      return say('say.step.press', { key: f.keys == null ? say('say.a_key') : sanitizeValue(f.keys, 24) })
    case 'scroll':
      return say('say.step.scroll')
    case 'hover':
      return say('say.step.hover', { el: element(f) })
    case 'check':
      return say('say.step.check', { el: element(f) })
    case 'uncheck':
      return say('say.step.uncheck', { el: element(f) })
    case 'focus':
      return say('say.step.focus', { el: element(f) })
    case 'drag':
      return say('say.step.drag', { el: element(f) })
    case 'upload':
      return say('say.step.upload')
    case 'download':
      return say('say.step.download')
    case 'file_write':
      return say('say.step.file_write', { name: f.fileWrite?.fileName == null ? say('say.a_file') : sanitizeValue(f.fileWrite.fileName, 80) })
    case 'vault_fill': {
      // "o...@x on host (\"nickname\") (from Chrome)" (labelFor) -> the masked account and the host (kept with its port when the port is not the scheme's default: URL.host drops the default one)
      const loginSay = (lab: string, plain: 'say.step.vault.login' | 'say.step.vault.totp'): Say => {
        const m = /^(\S+) on (\S+?)(?: \("[^"]*"\))?(?: (\(from [^)]*\)))?$/.exec(lab)
        const account = m?.[1]
        // a login that comes from a connected password manager keeps saying so ("on site (from 1Password)")
        const host = m?.[2] ?? (/^[^\s()]+/.exec(lab)?.[0] || undefined)
        const site = host && m?.[3] ? `${host} ${m[3]}` : host
        if (!site) return say(plain)
        if (!account) return say(`${plain}_site` as 'say.step.vault.totp_site', { site })
        return say(`${plain}_l` as 'say.step.vault.totp_l', { account, site })
      }
      // The audit line for every vault use. It names the masked login or card and what was done, never a code, password or number.
      const v = f.vault
      // a card's nickname is already in brackets ("Visa ending 4242 (Fixture Visa)") and the sentence puts the label in brackets: one pair only
      const rawLabel = sanitizeValue(v?.label ?? '', 80)
      const label = rawLabel.replace(/ \(([^()]*)\)$/, ', $1')
      const withLabel = (plain: 'say.step.vault.mailcode' | 'say.step.vault.maillink' | 'say.step.vault.totp' | 'say.step.vault.csc' | 'say.step.vault.identifier' | 'say.step.vault.save' | 'say.step.vault.fill' | 'say.step.vault.card'): Say => (label ? say(`${plain}_l` as 'say.step.vault.totp_l', { label }) : say(plain))
      // VAULT3: a card fill names the shop and the total the person was asked about (never the number)
      if (v?.kind === 'card' && v.order) return say('say.step.vault.card_order', { label: label || 'card', merchant: sanitizeValue(v.order.merchant, 80), amount: sanitizeValue(v.order.display, 40) })
      if (v?.part === 'mailcode') return withLabel('say.step.vault.mailcode')
      if (v?.part === 'maillink') return withLabel('say.step.vault.maillink')
      // R101 WORDING: a login or a one-time code names the account and the site apart ("The vault filled your saved login (o...@x) on site"), never one sentence for a login and a card
      if (v?.part === 'totp') return loginSay(rawLabel.replace(/^2FA code for /, ''), 'say.step.vault.totp')
      if (v?.part === 'csc') return withLabel('say.step.vault.csc')
      if (v?.part === 'identifier') return withLabel('say.step.vault.identifier')
      if (v?.part === 'generate') return say('say.step.vault.generate')
      if (v?.part === 'save') return withLabel('say.step.vault.save')
      if (v?.kind === 'login') return loginSay(rawLabel, 'say.step.vault.login')
      if (v?.kind === 'card') return withLabel('say.step.vault.card')
      return withLabel('say.step.vault.fill')
    }
    case 'connector': {
      // SEC-REAL-2: the audit line names the tool too ("Used notes: create note"): two different calls of one connector were both "Used notes". The tool name is the server's own text: clipped, plain words only.
      // (R101 land: worded through UI-9's sentence ids, `say.step.connector_tool`, so it is read in the person's language on every surface)
      const server = f.connector?.server == null ? say('say.a_connector') : sanitizeValue(f.connector.server, 30)
      const tool = sanitizeValue((f.connector?.tool ?? '').replace(/[^A-Za-z0-9 _.-]/g, ' ').replace(/[_.-]+/g, ' ').replace(/\s+/g, ' ').trim(), 40)
      return tool ? say('say.step.connector_tool', { server, tool }) : say('say.step.connector', { server })
    }
    case 'meta': {
      // Q-UX: never "Ran an internal step". Every meta tool has its own line (say.meta.*); one added later without a line still names itself.
      const known = sayId('say.meta.', f.tool)
      return known ? say(known) : say('say.step.meta_other', { tool: sanitizeValue(f.tool.replace(/_/g, ' '), 40) })
    }
    default:
      return say('say.step.default')
  }
}

/** SEC-REAL-1 r2: what the step would have done, as a phrase for "Tried to … / Asked to … / Did not …" (say.do.*). */
export function stepDoSay(f: ActionFacts): Say {
  switch (f.kind) {
    case 'tabs':
      return say('say.do.tabs')
    case 'tab_open':
      return say('say.do.tab_open', { host: host(f.destinationUrl) })
    case 'tab_close':
      return say('say.do.tab_close')
    case 'tab_switch':
      return say('say.do.tab_switch')
    case 'navigate':
      return say('say.do.navigate', { host: host(f.destinationUrl ?? f.url) })
    case 'snapshot':
      return say('say.do.snapshot')
    case 'read':
      return say('say.do.read')
    case 'grep':
      return say('say.do.grep')
    case 'screenshot':
      return say('say.do.screenshot')
    case 'click':
      return say('say.do.click', { el: element(f) })
    case 'type':
      return say('say.do.type', { el: element(f) })
    case 'fill':
      return f.fields && f.fields.length > 1 ? say('say.do.fill_n', { n: f.fields.length }) : say('say.do.fill', { el: element(f) })
    case 'select':
      return say('say.do.select', { el: element(f) })
    case 'press':
      return say('say.do.press', { key: f.keys == null ? say('say.a_key') : sanitizeValue(f.keys, 24) })
    case 'check':
      return say('say.do.check', { el: element(f) })
    case 'uncheck':
      return say('say.do.uncheck', { el: element(f) })
    case 'drag':
      return say('say.do.drag', { el: element(f) })
    case 'upload':
      return say('say.do.upload')
    case 'download':
      return say('say.do.download')
    case 'file_write':
      return say('say.do.file_write', { name: f.fileWrite?.fileName == null ? say('say.a_file') : sanitizeValue(f.fileWrite.fileName, 80) })
    case 'vault_fill':
      return f.vault?.part === 'mailcode' ? say('say.do.vault_mailcode') : f.vault?.part === 'maillink' ? say('say.do.vault_maillink') : f.vault?.part === 'totp' ? say('say.do.vault_totp') : say('say.do.vault_fill')
    case 'connector':
      return say('say.do.connector', { server: f.connector?.server == null ? say('say.a_connector') : sanitizeValue(f.connector.server, 30) })
    case 'meta':
      return f.tool === 'search' ? say('say.do.search') : say('say.do.default') // FIX13: the web search is the one meta tool that sends something out: a refused one is named
    default:
      return say('say.do.default')
  }
}

/** SEC-REAL-1 r2: why a step that did not happen did not happen, from the refusal code (never page or model text). */
export function whySay(code: string | undefined): Say {
  switch (code) {
    case 'page_not_in_task':
      return say('say.step.why.not_in_task')
    case 'cancelled':
    case 'run_not_running':
      return say('say.step.why.stopped')
    case 'budget_exceeded':
      return say('say.step.why.budget')
    case 'rules_needed':
      return say('say.step.why.rules_needed')
    case 'target_changed':
    case 'stale_ref':
    case 'material_changed':
      return say('say.step.why.page_changed')
    case 'user_has_control':
      return say('say.step.why.user_control')
    case 'approval_stale': // 17 Dec: the step could not be done in its time (an expired clearance, a hold that could not be re-armed); notDoneSay says "your OK came too late" when the person had answered
      return say('say.step.why.not_in_time')
    default:
      return say('say.step.why.not_possible')
  }
}

/**
 * R101 ENGINE8a (design 4): a rule id the PERSON made (a saved rule, a task-card row, a plan-card Block of a flow or an app, their own limit such as "do not search the web").
 * Every id the engine makes is Acira's: the defaults and floors, the data rules (egress., taint., integrity.), accounts and grants (grant., profile., lease., worker.), tab / page / effect / network guards
 * (tab., batch., effect., fence., guard., net., link., signin., attachment., vault., stub., careful.), the plan gate's own (plan., ask.) and the quarantine engine's rule codes (E1b, B4, ...).
 */
const ENGINE_RULE_PREFIXES = ['default.', 'floor.', 'acira.', 'egress.', 'taint.', 'integrity.', 'grant.', 'profile.', 'lease.', 'worker.', 'tab.', 'batch.', 'effect.', 'fence.', 'guard.', 'net.', 'link.', 'signin.', 'attachment.', 'vault.', 'stub.', 'careful.', 'plan.', 'ask.', 'learned.']
/**
 * GUARD FIX20 B3, RULED 10 Dec 2026 by the team: rows the person did not make: the task plan's own rows ("Pay or buy: Not asked, Block", the sign-in hand-over: policy/card.ts
 * PLAN_ID) and the model's rows applied without a card (policy/propose-rules-tool.ts). The sentence says "an Acira rule" (the card's own footer: "Set by Acira's rules"), never "your rule".
 */
const NOT_PERSON_ROW = [':plan:risk:', ':plan:handover:', ':model_block:', ':model_tighten:']
export function isPersonRuleId(id: string): boolean {
  if (ENGINE_RULE_PREFIXES.some((p) => id.startsWith(p))) return false
  if (NOT_PERSON_ROW.some((m) => id.includes(m))) return false
  return !/^[A-Z][0-9A-Za-z]{0,4}$/.test(id) && !isQuarantineCode(id) // a quarantine engine rule code
}

/**
 * SEC-REAL-1 r2: the sentence of a step that was NOT carried out (delivery not_sent), so no surface (work log, Activity, Audit log, Backtest,
 * exports) reads it as done ("Went to settings" for a blocked navigation). undefined when the step happened (or may have: unknown).
 */
/** ASK1: the refusing gate (StepEvent.gate) -> the plain reason sentence. A gate with no entry (policy_rule, quarantine) keeps the rule sentences below. */
const GATE_WHY: Readonly<Record<string, SayId>> = { private_tab: 'say.step.why.private_network', tab_read_only: 'say.step.why.tab_read_only', user_page: 'say.step.why.user_page', lease_origin: 'say.step.why.lease_origin', egress_budget: 'say.step.why.data_cap', site_removed: 'say.step.why.site_removed', site_refusing: 'say.step.why.not_possible' }
export function notDoneSay(f: ActionFacts, o: { delivery: string; verdict?: string; ruleIds?: readonly string[]; ruleWhere?: 'general' | 'website' | 'element' | 'task'; actionClass?: string; code?: string; message?: string; decidedBy?: string; noPlan?: boolean; overLimit?: OverLimit; gate?: string; diagnostic?: string }): Say | undefined {
  // FIX13: a meta tool is not an action of the page and never reads "not done", EXCEPT the web search when Acira refused it (a blocked search read "Searched the web": E2E3 part C, the person saw it as done)
  // REVIEW (review F4): and EXCEPT a web search that did not go through (no engine answered: delivery not_sent, code navigation_failed): it read "Searched the web" too
  if (o.delivery !== 'not_sent' || (f.kind === 'meta' && !(f.tool === 'search' && (o.verdict === 'block' || o.code === 'navigation_failed')))) return undefined
  const what = stepDoSay(f)
  // VAULT1 (C): the OS check of a saved-login fill ended without an answer, or the person cancelled it: each says so, in the person's language, with the verifier's own name (the shell's fixed code, never a sentence)
  const osVerify = f.kind === 'vault_fill' && o.diagnostic ? /^os_verify:(timeout|cancelled):(windows|mac|system)$/.exec(o.diagnostic) : null
  if (osVerify) {
    return verifyFailureSay(osVerify[1] as 'timeout' | 'cancelled', osVerify[2] as 'windows' | 'mac' | 'system')
  }
  if (o.code === 'denied_by_user') {
    if (o.message && /already declined/.test(o.message)) return say('say.step.out.refused', { do: what, why: say('say.step.why.declined_before') })
    return say('say.step.out.denied', { do: what })
  }
  // RULED 25 Dec 2026 (R2, F12): a step of a run nobody watched that needed the person's OK: that is the reason, never "blocked by your rule (Type into a field)" (no rule of theirs blocked it)
  if ((o.ruleIds ?? []).includes(UNATTENDED_RULE)) return say('say.step.out.refused', { do: what, why: say(heldByNoCheck(o.ruleIds) ? 'say.step.why.no_check' /* review round, finding 11 */ : 'say.step.why.needs_you') })
  // R101 ENGINE8a (design 1): the step waited for the plan card and the person closed it: it says why it was not sent
  if ((o.ruleIds ?? []).includes('plan.not_answered')) return say('say.step.out.refused', { do: what, why: say('say.step.why.plan_closed') })
  // Section 5 (the founder's run, 14.10: "Tried to close a tab: blocked by an Acira rule (Open a tab)" while that rule allowed it): the step's rule ALLOWED it and the tool itself declined
  // (a tab the agent did not open is never closed by it): no rule is named; a close says it is the person's tab, any other step that it could not be done
  if (o.code === 'blocked_by_policy' && o.verdict === 'allow') return say('say.step.out.refused', { do: what, why: say(f.kind === 'tab_close' ? 'say.step.why.user_page' : 'say.step.why.not_possible') })
  if (o.verdict === 'block' || o.code === 'blocked_by_policy') {
    // ASK1 (RULED 12 Dec 2026, the team: wording only, decision unchanged): the refusing gate's own plain reason, where one exists
    const gateWhy = o.gate ? GATE_WHY[o.gate] : undefined
    if (gateWhy) return say('say.step.out.refused', { do: what, why: say(gateWhy) })
    // REVIEW (review X1): the floor that keeps the agent off this computer's and the local network's addresses says what was refused and why, and where the person can allow one
    if ((o.ruleIds ?? []).includes('floor.private_network') || (o.verdict === 'block' && o.actionClass === 'private_network')) return say('say.step.out.refused', { do: what, why: say('say.step.why.local_address') })
    if (o.message && /private network/.test(o.message) && o.verdict !== 'block') return say('say.step.out.refused', { do: what, why: say('say.step.why.private_network') })
    // R101 WORDING: the isolated safety check stopped it (no rule of the person's or of the plan card did): it says so, and names no rule
    if (o.decidedBy === 'quarantine_engine') return say('say.step.out.blocked_check', { do: what })
    // GUARD SENT1: a payment over a spending limit says the two numbers and where the limit came from (never "your rule (Pay or buy)")
    if (o.overLimit) {
      const ol = o.overLimit
      if (ol.scope === 'task') return ol.spent ? say('say.step.out.over_limit_task_more', { total: ol.total, spent: ol.spent, limit: ol.limit }) : say('say.step.out.over_limit_task', { total: ol.total, limit: ol.limit })
      return say(ol.scope === 'site' ? 'say.step.out.over_limit_site' : 'say.step.out.over_limit_rule', { total: ol.total, limit: ol.limit })
    }
    const cls = o.actionClass ? sayId('say.class.', o.actionClass) : undefined
    const clsSay = say(cls ?? 'say.class.unknown')
    // R101 ENGINE8a (design 4): the engine's data rule (egress private_data / cap: private information to a site not on the plan) is Acira's, never "your rule": it says what happened and what the person can do
    if ((o.ruleIds ?? []).some((id) => id === 'egress.private_data' || id === 'egress.cap')) return say(o.noPlan ? 'say.step.out.held_private_open' : 'say.step.out.held_private', { do: what }) // UX1 D: a task with no plan (no rules card was answered) has no "plan" to add a site to
    const yours = (o.ruleIds ?? []).some(isPersonRuleId)
    // GUARD RULES1: a block by the person's own rule names the rule and where it lives ("Blocked by your rule: Submit a form (Rules > General)"); without the place it keeps the older sentence
    if (yours && o.ruleWhere && o.ruleWhere !== 'task') return say('say.step.out.blocked_yours_where', { do: what, cls: clsSay, where: say(`say.step.where.${o.ruleWhere}`) })
    return say(yours ? 'say.step.out.blocked_yours' : 'say.step.out.blocked_acira', { do: what, cls: clsSay })
  }
  // 17 Dec (founder's real run, then the security review): a step the person allowed that still could not be sent says why in their terms: their OK came after the held step had expired, or the
  // task's mode changed while it waited; where nobody answered (an engine clearance expired, a check could not be re-armed) the sentence is neutral
  if (o.code === 'approval_stale') {
    const why = o.message && /mode changed/.test(o.message) ? 'say.step.why.mode_changed' : o.decidedBy === 'user' || o.decidedBy === 'phone' ? 'say.step.why.ok_too_late' : 'say.step.why.not_in_time'
    return say('say.step.out.refused', { do: what, why: say(why) })
  }
  // a search that did not go through is not "not possible on this page": it says what happened
  if (f.kind === 'meta' && f.tool === 'search' && o.code === 'navigation_failed') return say('say.step.out.refused', { do: what, why: say('say.step.why.search_failed') })
  return say('say.step.out.refused', { do: what, why: whySay(o.code) })
}

/** The English of a step's sentence: StepEvent.summary. */
export function stepSummary(f: ActionFacts): string {
  return sayEnglish(stepSay(f))
}
