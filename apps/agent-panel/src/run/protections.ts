// SPDX-License-Identifier: AGPL-3.0-only
// What Acira's own protections did in a run, read from data the run already carries: nothing here decides anything, it only names what happened.
// A step is a use of the vault when the engine marked it so (its kind `vault_fill`, or one of the vault's tools); a hand-over when its tool is the card-code request;
// a safety-check stop when `decidedBy` is the quarantine engine. Never by matching a sentence. The vault items are the MASKED labels the step's own sentence parameters carry.
import type { ActionClass, StepEvent } from '@contracts'
import type { RunView } from '../state/runs'
import { askedClass, loginSiteOf } from '../approvals/askedClass'

const VAULT_TOOLS = new Set(['fill_saved_login', 'fill_saved_totp', 'fill_saved_card', 'fill_mailed_code', 'open_mailed_link', 'save_generated_password'])

/** The icon a step row leads with: the vault, a hand-over to the person, a stop by the safety check, or none. */
export type StepProtection = 'vault' | 'hand' | 'shield-alert'

export const isVaultStep = (s: Pick<StepFacts, 'kind' | 'tool'>): boolean => s.kind === 'vault_fill' || VAULT_TOOLS.has(s.tool)
export const isCardCodeStep = (s: Pick<StepEvent, 'tool'>): boolean => s.tool === 'request_security_code'

/** what the classifier reads of a step (a chat step, or a replay plan's step row): the same facts, so both say the same thing */
export type StepFacts = { kind: string; tool: string; delivery: StepEvent['delivery']; decidedBy?: StepEvent['decidedBy']; say?: StepEvent['say'] }
export function stepProtection(s: StepFacts): StepProtection | undefined {
  if (s.delivery === 'not_sent') return s.decidedBy === 'quarantine_engine' ? 'shield-alert' : undefined
  if (isCardCodeStep(s)) return 'hand'
  if (isVaultStep(s)) return 'vault'
  return undefined
}

export type VaultKind = 'login' | 'totp' | 'card' | 'mailcode' | 'maillink' | 'password'
export interface VaultItem { kind: VaultKind; /** the masked account or card label the step itself shows; never a secret */ label?: string }

const param = (s: Pick<StepEvent, 'say'>, name: string): string | undefined => {
  const v = s.say?.p?.[name]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

/** What one finished vault step used (null when it is not a vault use, or did not go through). */
export function vaultItem(s: StepFacts): VaultItem | null {
  if (s.delivery !== 'done' || !isVaultStep(s) || isCardCodeStep(s)) return null
  const id = s.say?.id ?? ''
  const part = id.replace(/^say\.step\.vault\./, '').replace(/_(l|site|order)$/, '')
  const label = param(s, 'label')
  if (s.tool === 'fill_saved_totp' || part === 'totp') return { kind: 'totp' }
  if (s.tool === 'fill_mailed_code' || part === 'mailcode') return { kind: 'mailcode' }
  if (s.tool === 'open_mailed_link' || part === 'maillink') return { kind: 'maillink' }
  if (s.tool === 'save_generated_password' || part === 'generate' || part === 'save') return { kind: 'password' }
  if (s.tool === 'fill_saved_card' || part === 'card') return { kind: 'card', ...(label ? { label: label.split(', ')[0] } : {}) }
  const account = param(s, 'account') ?? label
  return { kind: 'login', ...(account ? { label: account } : {}) }
}

export interface Protections {
  vault: VaultItem[]
  cleared: number
  /**
   * FIX14: steps the AGENT itself tried and the safety check refused (summary.source === 'agent', decided by the engine). Never the page's own held requests, never the person's own "no" or a Stop.
   * A record from before the field existed (no `source`) is NOT counted event by event: its origin is unknown (see `blockedUnknown`). For such a run (R6-03) the number is the receipt's `blocked` (blocked STEPS).
   * ONLY `source: 'agent'` (a step the agent tried) feeds this and so the line "N blocked: it went beyond what you asked". A request to another site held inside an agent action's window is `effectHeld`, never this.
   */
  blocked: number
  /** FIX14 (three values): requests to other sites held or refused INSIDE an agent action's window, or not attributable (summary.source === 'effect'): its own quiet row of the run's details, never the "went beyond" line, never "the page's own doing". */
  effectHeld: number
  /** FIX14: blocks of records written before `source` existed: shown nowhere (the agent line would be a guess); kept so the choice is testable. */
  blockedUnknown: number
  /** FIX14: requests a PAGE made by itself to other sites that the safety check held back (summary.source === 'page'): a different fact from `blocked`, shown only in the run's details. */
  pageHeld: number
  careful: boolean
  /** Questions the person was asked, by the plain word for what was asked (see `beforeKey`), in order, each once. */
  askedCount: number
  askedClasses: Array<{ key: string; /** the site a saved login would be sent to (only for `us.before.login`) */ site?: string }>
  /** The person typed the card's security code themselves. */
  typedCode: boolean
  /** R101 LEARN: steps a learned answer of the person's answered (not asked again), each record once: the plain kind of step (the Rules page's own words) and the site. */
  learned: Array<{ id: string; what: 'form' | 'control' | 'field' | 'nav'; site: string }>
  /** R101 LEARN3: records this run taught (the engine's notice.learned), each once, so the receipt can say it and offer Undo after the run's fold is closed. */
  learnedNow: Array<{ id: string; site: string }>
}

/** The catalog message for "before …" per action class (several classes share one phrase). */
export function beforeKey(actionClass: ActionClass | string | undefined): string {
  switch (actionClass) {
    case 'credential_fill': case 'mail_code_fill': return 'us.before.signin'
    // FIX23: the words of the question the person saw (labels.ts ACTION_TITLE: "Place an order", "Subscribe", "Type a card number"), not one shared "paying" for the whole family
    case 'purchase': return 'us.before.order'
    case 'subscribe': return 'us.before.subscribe'
    case 'payment_entry': return 'us.before.cardnumber'
    case 'card_fill': return 'us.before.pay'
    case 'transfer': return 'us.before.transfer'
    case 'send_message': return 'us.before.send'
    case 'post_public': return 'us.before.post'
    case 'login_send': return 'us.before.login'
    case 'submit_form': return 'us.before.submit'
    case 'delete': return 'us.before.delete'
    case 'account_change': return 'us.before.account'
    case 'oauth_consent': return 'us.before.oauth'
    case 'legal_assent': return 'us.before.agree'
    case 'file_upload': return 'us.before.upload'
    case 'file_download': return 'us.before.download'
    case 'account_switch': return 'us.before.switch'
    default: return 'us.before.other'
  }
}

/** the Rules page's plain words for a learned step, from the step's action class (the record's own shape is not in the step) */
export function learnedWhat(c: ActionClass | undefined): 'form' | 'control' | 'field' | 'nav' {
  return c === 'submit_form' ? 'form' : c === 'input_text' ? 'field' : c === 'navigate' || c === 'read' || c === 'tab_open' ? 'nav' : 'control'
}

export function protectionsUsed(run: RunView): Protections {
  const vault: VaultItem[] = []
  const seen = new Set<string>()
  let cleared = 0, blocked = 0, blockedUnknown = 0, pageHeld = 0, effectHeld = 0, careful = false, typedCode = false
  const learned: Protections['learned'] = []
  const learnedNow: Protections['learnedNow'] = []
  for (const t of run.timeline) {
    if (t.kind === 'step') {
      const item = vaultItem(t.step)
      if (t.step.learned && !learned.some(l => l.id === t.step.learned!.id)) learned.push({ id: t.step.learned.id, what: learnedWhat(t.step.actionClass), site: t.step.learned.site })
      if (item) { const key = `${item.kind}:${item.label ?? ''}`; if (!seen.has(key)) { seen.add(key); vault.push(item) } }
    } else if (t.kind === 'event') {
      const e = t.event
      if (e.type === 'quarantine.decided') {
        const s = e.summary
        if (s.decision.outcome === 'allow') cleared++
        else if (s.decision.outcome === 'block') {
          // FIX14 (RULED 10 Dec 2026 by the team: the agent's blocked count never includes the page's own held requests): who made the thing that was held decides which fact it is
          if (s.source === 'page') pageHeld++
          else if (s.source === 'effect') effectHeld++
          else if (s.source === 'agent') { if (s.decidedBy === 'engine') blocked++ } // the person's own "no" and a Stop are not "the safety check refused it"
          else blockedUnknown++
        }
      }
      else if (e.type === 'notice' && e.tpl === 'notice.learned' && typeof e.values?.id === 'string') { const id = e.values.id; if (!learnedNow.some(l => l.id === id)) learnedNow.push({ id, site: String(e.values.site ?? '') }) }
      else if (e.type === 'notice' && (e.tpl === 'notice.careful' || e.tpl === 'safety.injection_suspected')) careful = true
      else if (e.type === 'takeover' && e.reason === 'card_code' && e.state !== 'requested') typedCode = true
    }
  }
  const asked = Object.values(run.approvals).filter(a => a.resolved?.choice !== 'withdrawn')
  const askedClasses: Protections['askedClasses'] = []
  for (const a of asked) {
    const cls = askedClass(a.request.actionClass, a.request.values)
    const key = beforeKey(cls)
    const site = cls === 'login_send' ? loginSiteOf(a.request.values) : undefined
    if (!askedClasses.some(x => x.key === key && x.site === site)) askedClasses.push({ key, ...(site ? { site } : {}) })
  }
  // R6-03: records written before `source` existed cannot say whose request each block was, so their event count is never shown (it was the inflated one). The run's own number of BLOCKED STEPS is: the receipt's
  // `blocked` (the steps the agent tried and that were refused: the ledger counts steps only, never a page's requests). A run with no such records is left exactly as counted above.
  if (blockedUnknown > 0) blocked = Math.max(blocked, run.receipt?.blocked ?? 0)
  return { vault, cleared, blocked, effectHeld, blockedUnknown, pageHeld, careful, askedCount: asked.length, askedClasses, typedCode, learned, learnedNow }
}
