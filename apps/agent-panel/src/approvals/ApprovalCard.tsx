// SPDX-License-Identifier: AGPL-3.0-only
// S6 approval card, pinned above the composer while pending. Allow once is the primary button, last in tab order after Deny (audit 99 KBD-2: the
// first stop is the card itself, never Allow). Esc never approves (it is Stop, handled at panel level). Nothing is claimed as allowed until main
// reports approval.resolved: the card only collapses to its record then. Buttons are inert for 300 ms after the card appears so a stray Enter or
// click aimed at the composer cannot answer it.
// Look (DI-1, audit 99 APR-2/3): one surface with one unbroken border (cards.css): Acira's kicker with the time left, the action as the title, the
// page it is on, the highlighted screenshot, label/value facts (the text to be typed in a quoted box with a pencil), why in plain words, then
// More · Deny · Allow once (ink, right).
import { useBoxOver } from '../chat/boxState'
import { noteStop } from '../chat/useAgentChat'
import type { ApprovalChoice, ApprovalRequest, PermissionCard } from '@contracts'
import { AskCard } from './AskCard'
import { useBoxLeave } from './boxMove'
import { faceOf } from './shape'
import { Icon } from '../../../../src/features/agent-ui/icons'
import { IconButton, Item, Key, Slide, TextButton } from '../../../../src/features/agent-ui/Parts'
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { getRegistry } from '../app/registry'
import { ipc } from '../ipc/client'
import { ConnectorLogo } from '../features/connectors/ConnectorLogo'
import type { ApprovalAnswerResult } from '../ipc/types'
import { actionTitle, CHOICE_LABEL } from '../run/labels'
import { activeTab, appStore, openRulesSheet, patchPrefs, prefsOf, useApp } from '../state/app'
import { isTerminal, runsStore, type ApprovalView } from '../state/runs'
import { useStore } from '../state/store'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { ProfileBadge } from '../ui/ProfileBadge'
import { CardDetails } from '../features/quarantine/CardDetails'
import { syncFade } from '../ui/scrollers'
import { stripInvisible } from '../ui/safeText'
import { tr, trRich, sayText, useTr } from '../ui/tr'
import { Frame } from './Frame'
import { useArmed } from './arming'
import { draftOf, keepDraft } from './drafts'
import { stepIn, type Leaving } from './questionStep'
import { useRestoreComposerFocus, userIsTyping } from './focus'
import { clock12, pageOrigin, setSiteDecision, undoApprovalRule, undoRuleChange } from './ruleActions'
import { RuleEffect } from '../features/rules/RuleEffect'
import { denyNoteOf, rememberDenyNote } from './denyNote'
import { askedClass, loginSiteOf } from './askedClass'
import { answeredVia, hostOf, privateSourceLine, renderApproval, renderWhy, sentPreview, type RenderedApproval } from './templates'
import { kindWhy } from './kinds'
import { plainError } from './plainError'
import { disarmEsc, useEscArmed } from '../app/keyboard'
import { useAiName } from '../features/model/aiIdentity'
import { tellInsteadWords } from './tellWords'
import { foldAway } from '../ui/motion/b-fold'
import { useAskingReport } from './asking'

const NBSP = String.fromCharCode(160)
/** A long label cut at `max`, marked as cut, never inside a bracket ("name@host (1Pas" would leave a dangling "("): the cut falls before an opened bracket. */
export function cutLabel(s: string, max: number): string {
  if (s.length <= max) return s
  let cut = s.slice(0, max)
  const open = cut.lastIndexOf('(')
  if (open > cut.lastIndexOf(')')) cut = cut.slice(0, open)
  return `${cut.trimEnd()}…`
}
/** 90 §6: no technical tokens in the facts: an address reads as its host, a redaction marker as "hidden". */
const factText = <T,>(v: T): T | string => (typeof v === 'string' ? v.replace(/https?:\/\/([^/:\s]+)(:\d+)?[^\s,]*/gi, '$1').replace(/\[REDACTED:[a-z_]+\]/gi, 'hidden') : v)
/** 90 §5: one caution line per kind of action, naming the fact that was not in the person's message (none for a plain click). */
const NOT_IN_REQUEST_LINE: Partial<Record<string, string>> = {
  purchase: tr("pn.approvals.ApprovalCard.theAmountWasnTIn"), subscribe: tr("pn.approvals.ApprovalCard.thePlanWasnTIn"), transfer: tr("pn.approvals.ApprovalCard.theAmountOrTheRecipient"),
  payment_entry: tr("pn.approvals.ApprovalCard.theCardOrTheAmount"), send_message: tr("pn.approvals.ApprovalCard.theRecipientWasnTIn"), post_public: tr("pn.approvals.ApprovalCard.whatItPostsWasnT"),
  submit_form: tr("pn.approvals.ApprovalCard.whatItSendsWasnT"), file_upload: tr("pn.approvals.ApprovalCard.theFileWasnTIn"), nav_with_data: tr("pn.approvals.ApprovalCard.whatItSendsWasnT"),
  delete: tr("pn.approvals.ApprovalCard.whatItDeletesWasnT"), account_change: tr("pn.approvals.ApprovalCard.theChangeWasnTIn"), connector_write: tr("pn.approvals.ApprovalCard.whatItSendsWasnT"),
}
/** 90 §5: the why line, one line per kind of action (the engine's full reason stays for screen readers and in Details). */
/** RA-1 (c): reasons the card says itself from the catalogs, in the person's language, instead of the case's English line (the checker being down is not about the page). */
const OWN_WHY: ReadonlySet<string> = new Set(['c1.investigator_failed'])

const WHY_LINE: Partial<Record<string, string>> = {
  purchase: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforePlacing"), payment_entry: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforePaying"), subscribe: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforePaying"), card_fill: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforePaying"),
  transfer: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforeMoving"), send_message: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforeSending"), post_public: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforePosting"),
  delete: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforeDeleting"), credential_fill: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforeSigning"), oauth_consent: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforeSigning"), legal_assent: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforeAgreeing"),
  account_switch: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforeSigning"), account_change: tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforeChanging"),
  submit_form: tr("pn.approvals.ApprovalCard.aciraAsksBeforeSubmittingA"), file_upload: tr("pn.approvals.ApprovalCard.aciraAsksBeforeUploadingFiles"),
}
/** Curly quotes in what the person reads (“Go”). */
const curly = (t: string): string => t.replace(/"([^"]+)"/g, '“$1”')
const NOT_IN_REQUEST_FACTS: Partial<Record<string, string>> = {
  purchase: tr('pn.approvals.facts.purchase'),
  subscribe: tr('pn.approvals.facts.subscribe'),
  transfer: tr('pn.approvals.facts.transfer'),
  payment_entry: tr('pn.approvals.facts.payment_entry'),
  send_message: tr('pn.approvals.facts.send_message'),
  post_public: tr('pn.approvals.facts.post_public'),
  submit_form: tr('pn.approvals.facts.submit_form'),
  file_upload: tr('pn.approvals.facts.file_upload'),
  nav_with_data: tr('pn.approvals.facts.submit_form'),
  delete: tr('pn.approvals.facts.delete'),
  account_change: tr('pn.approvals.facts.account_change'),
  connector_write: tr('pn.approvals.facts.connector_write'),
}
export function notInRequestText(actionClass?: string): string {
  const facts = actionClass ? NOT_IN_REQUEST_FACTS[actionClass] : undefined
  return facts ? tr("pn.approvals.ApprovalCard.someDetailsAreNotIn", { facts: facts }) : tr("pn.approvals.ApprovalCard.someDetailsOfThisStep")
}
/** The quiet line above the answers (frost-preview .op-review-actions > span). One clock: the absolute time is the kicker's hover text. */
const FOOT = (a: ApprovalRequest): string => tr("pn.approvals.ApprovalCard.nothingHappensUntilYouAnswer", { expiresAt: a.expiresAt ? tr("pn.approvals.ApprovalCard.thisQuestionExpiresAt", { expiresAt: clock12(a.expiresAt) }) : '' })

/** S2 (RU-7): "Always allow ..." names exactly the kind of action it saves for the site. */
const ALWAYS_PHRASE: Record<string, string> = {
  submit_form: tr("pn.approvals.always.submit_form"), send_message: tr("pn.approvals.always.send_message"), post_public: tr("pn.approvals.always.post_public"), subscribe: tr("pn.approvals.always.subscribe"),
  file_upload: tr("pn.approvals.always.file_upload"), file_download: tr("pn.approvals.always.file_download"), nav_with_data: tr("pn.approvals.always.nav_with_data"),
  nav_new_origin: tr("pn.approvals.always.nav_new_origin"), navigate: tr("pn.approvals.always.navigate"), tab_open: tr("pn.approvals.always.tab_open"), connector_write: tr("pn.approvals.always.connector_write"),
  connector_read: tr("pn.approvals.always.connector_read"), click: tr("pn.approvals.always.click"), input_text: tr("pn.approvals.always.input_text"), select: tr("pn.approvals.always.select"),
  dialog_accept: tr("pn.approvals.always.dialog_accept"), unknown: tr("pn.approvals.ApprovalCard.usingControlsAciraCanT"),
}
export const alwaysLabel = (site: string, actionClass?: string): string =>
  tr("pn.approvals.ApprovalCard.alwaysAllowOn", { this: (actionClass && ALWAYS_PHRASE[actionClass]) || (actionClass ? `"${actionTitle(actionClass as never)}"` : 'this'), site: site || 'this site' })

/** APQ-7: the permanent choices are worded by what they apply to: a button or a field. */
export type TargetKind = 'button' | 'field'
export const targetKindOf = (a: Pick<ApprovalRequest, 'actionClass' | 'values'>): TargetKind => (a.actionClass === 'input_text' || a.actionClass === 'select' || ['type', 'fill', 'select'].includes(String(a.values.kind)) ? 'field' : 'button')

export const MORE_LABEL: Partial<Record<ApprovalChoice, (site: string, actionClass?: string, target?: TargetKind, ai?: string) => string>> = {
  allow_task: () => tr("pn.approvals.ApprovalCard.allowForThisTask"),
  always_site: (site, actionClass) => alwaysLabel(site, actionClass),
  edit: () => tr("pn.approvals.ApprovalCard.editWhatItTypes"),
  deny_note: (_s, _c, _t, ai) => tellInsteadWords(ai ?? ''),
  ask_element: (_s, _c, t) => (t === 'field' ? tr("pn.approvals.ApprovalCard.alwaysAskBeforeTypingIn") : tr("pn.approvals.ApprovalCard.alwaysAskBeforeThisButton")),
  never_element: (_s, _c, t) => (t === 'field' ? tr("pn.approvals.ApprovalCard.neverLetAciraTypeHere") : tr("pn.rules.RulesSettings.neverLetAciraClickThis")),
}
/** What goes in the top part of More (this time only) and what is saved ("Remember this"). */
const MORE_NOW: ApprovalChoice[] = ['allow_task', 'edit', 'deny_note']
const MORE_REMEMBER: ApprovalChoice[] = ['always_site', 'ask_element', 'never_element']
/** The floors always ask: "always ask before this button" would promise nothing new there (APQ-7). */
const FLOOR_CLASSES = new Set(['purchase', 'transfer', 'delete', 'account_change', 'oauth_consent', 'account_switch', 'dialog_accept', 'credential_fill', 'card_fill', 'subscribe', 'payment_entry', 'legal_assent'])

export interface ApprovalCardProps {
  approval: ApprovalRequest
  /** "Worker 2" etc. when the run has several workers. */
  workerLabel?: string
  /** Position when several approvals wait. */
  queue?: { index: number; total: number }
  /** WRK-2: previous / next question when several wait (shown in the kicker as "‹ 1 of 2 ›"). */
  onQueueStep?: (delta: 1 | -1, card: HTMLElement | null) => void
  /** The question the person stepped away from to get here: this one comes in beside it (questionStep.ts). */
  from?: Leaving
  /** Focus the card on mount unless the user is typing somewhere. */
  autoFocus?: boolean
  /** The same action class on the same site was allowed once twice already in this task: offer "for the rest of this task" (never for floors). */
  repeatHint?: boolean
  /** The chat the approval waits in: its reply box ("Tell Acira what to do instead") travels with Deny as the note (U2-01). */
  chatId?: string
}

/** D6: the answers that let the step run. While the person holds the tab these are off (Deny, the rule choices that only ask or block, and Stop stay). */
const ALLOWING: ReadonlySet<ApprovalChoice> = new Set<ApprovalChoice>(['allow_once', 'allow_task', 'always_site', 'edit', 'repeat_once'])

/** D6: the person took the tab ("You have the tab"): the run is in the person's hands until they hand it back. UI only: the engine is unchanged. */
function useHeldByPerson(runId: string): boolean {
  return useStore(runsStore, s => { const r = s.runs[runId]; return !!r && (r.state === 'user_control' || r.takeover?.state === 'user_control') })
}

/** R101 ENGINE8H: the "Will send" block of a Send question: beginning, the marked gap, end; "Show all" opens the whole carried text. */
function SentMessage({ sent, open, onToggle }: { sent: NonNullable<RenderedApproval['sent']>; open: boolean; onToggle: () => void }) {
  const p = sentPreview(sent, open)
  return (
    <dl className="ap-approval__typed" data-testid="sent-message">
      <div className="ac-fact" data-block>
        <dt>{tr('pn.approvals.ApprovalCard.willSend')}</dt>
        <dd>
          {sent.secret || sent.unread ? (
            <span className="ap-approval__says ap-muted" data-testid="sent-note">{sent.secret ? tr('pn.approvals.ApprovalCard.messageSecret') : tr('pn.approvals.ApprovalCard.messageUnread')}</span>
          ) : (
            <span className="ap-approval__quote-box" data-open="">
              <q className="ap-approval__quote" dir="auto" data-open="" data-testid="sent-text">
                {p.head}
                {p.gap > 0 && <span className="ap-approval__gap" data-testid="sent-gap">{tr('pn.approvals.ApprovalCard.messageGap', { n: p.gap.toLocaleString() })}</span>}
                {p.end}
              </q>
              {(p.folded || open) && <button type="button" className="ap-link-btn ap-approval__quote-more" aria-expanded={open} onClick={onToggle}>{open ? tr('pn.approvals.ApprovalCard.showLess') : tr('sidebar.favoritesShowAll')}</button>}
            </span>
          )}
        </dd>
      </div>
    </dl>
  )
}

/** One value the step types or sends, in the quoted box: a few lines, then "Show all" for the whole of it. */
function QuotedValue({ text, masked }: { text: string; masked?: boolean }) {
  const tr = useTr()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLQuoteElement>(null)
  const clamped = useClamped(ref, open, text)
  return (
    <span className="ap-approval__quote-box" data-open={open || undefined}>
      <q ref={ref} className="ap-approval__quote" data-masked={masked || undefined} data-open={open || undefined} data-clamped={clamped || undefined}>{text}</q>
      {(clamped || open) && <button type="button" className="ap-link-btn ap-approval__quote-more" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? tr("pn.approvals.ApprovalCard.showLess") : tr("sidebar.favoritesShowAll")}</button>}
    </span>
  )
}

/** A row that is a short form of what the step sends: "Show all" opens every part of it, as it is. */
function ExpandableValue({ short, full }: { short: ReactNode; full: string }) {
  const tr = useTr()
  const [open, setOpen] = useState(false)
  return (
    <>
      {open ? <span className="ap-approval__quote" data-open="" data-testid="row-full">{full}</span> : short}{' '}
      <button type="button" className="ap-link-btn" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? tr("pn.approvals.ApprovalCard.showLess") : tr("sidebar.favoritesShowAll")}</button>
    </>
  )
}

/** A long typed text shows a few lines and "Show all" (the whole text is one click away, never lost). */
function useClamped(ref: React.RefObject<HTMLElement | null>, open: boolean, text: string): boolean {
  const [clamped, setClamped] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => { if (!open) setClamped(el.scrollHeight > el.clientHeight + 1) }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, open, text])
  return clamped
}

/** "9 min left" for the kicker (90 §5): relative, refreshed every 20 s. */
function useMinutesLeft(expiresAt?: number): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { if (!expiresAt) return; const t = setInterval(() => setNow(Date.now()), 20_000); return () => clearInterval(t) }, [expiresAt])
  if (!expiresAt) return ''
  const min = Math.max(0, Math.ceil((expiresAt - now) / 60_000))
  // non-breaking inside, so a wrapped kicker never leaves "min left" alone on a line
  return tr("pn.approvals.ApprovalCard.minLeft", { min: Math.max(1, min), NBSP: NBSP, NBSP2: NBSP })
}

/** What the vault fills, in words (VLT-1): the person sees which fields, not a count. */
function vaultFills(a: ApprovalRequest): string {
  const part = typeof a.values.vaultPart === 'string' ? a.values.vaultPart : ''
  if (a.actionClass === 'mail_code_fill') return part === 'maillink' ? tr("pn.approvals.ApprovalCard.theLinkFromYourMail") : tr("pn.approvals.ApprovalCard.theCodeFromYourMail")
  if (a.actionClass === 'card_fill') return part === 'csc' ? tr("pn.approvals.ApprovalCard.theCardSSecurityCode") : tr("pn.approvals.ApprovalCard.cardNumberExpiryAndName")
  if (part === 'identifier') return tr("pn.approvals.vault.identifier")
  if (part === 'totp') return tr("pn.approvals.vault.totp")
  if (part === 'generate') return tr("pn.approvals.vault.generate")
  if (part === 'save') return tr("pn.approvals.vault.save")
  return tr("pn.approvals.vault.both")
}

/** The tab this approval is about, for "Show the page" (the run's tab for the asking worker). */
function tabOf(a: ApprovalRequest): string | undefined {
  const run = runsStore.get().runs[a.runId]
  if (!run) return undefined
  const tabs = Object.values(run.tabs)
  return (tabs.find(t => t.workerId === a.workerId) ?? tabs[0])?.tabId
}

/** QUA-1: for a quarantine trial `approval.origin` is where the HELD request would go, so the page the button is on comes from the run's own tab. */
function pageHostFor(a: ApprovalRequest): string {
  const named = typeof a.values.site === 'string' ? a.values.site : typeof a.values.page === 'string' ? a.values.page : ''
  if (named) return hostOf(named)
  const tabId = tabOf(a)
  const url = tabId ? appStore.get().tabs.find(t => t.tabId === tabId)?.url : undefined
  try { return url ? new URL(url).hostname.replace(/^www\./, '') : '' } catch { return '' }
}

type Mode = 'idle' | 'edit' | 'note' | 'confirm'
const CONFIRM_ACTION: Partial<Record<ApprovalChoice, string>> = { always_site: tr("pn.approvals.ApprovalCard.alwaysAllow"), never_element: tr("rs.d.block") }

/** APR-3: "Change rule" edits in place: Allow / Ask / Block for this kind of action on this site. A floor can only be Ask or Block (main clamps it too). */
function RuleQuickEdit({ approval, site }: { approval: ApprovalRequest; site: string }) {
  const [saved, setSaved] = useState<{ decision: string; undo?: string } | undefined>()
  const [error, setError] = useState<string | undefined>()
  const floor = FLOOR_CLASSES.has(approval.actionClass)
  const set = async (decision: 'allow' | 'ask' | 'block') => {
    setError(undefined)
    try {
      const r = await setSiteDecision(approval, decision)
      if (r.ok) setSaved({ decision, undo: r.undo })
      else setError(tr("pn.approvals.ApprovalCard.thatRuleCouldNotBe"))
    } catch { setError(tr("pn.approvals.ApprovalCard.thatRuleCouldNotBe")) }
  }
  const undo = async () => { if (saved?.undo) { try { await undoRuleChange(saved.undo) } catch { /* nothing to undo */ } } setSaved(undefined) }
  return (
    <div className="ap-approval__rule" data-testid="rule-quick-edit">
      <span className="ap-approval__rule-label">{floor ? tr("pn.approvals.ApprovalCard.askedEveryTimeOn") : tr("pn.approvals.ApprovalCard.forThisKindOfAction")} {site || 'this site'}</span>
      <span className="boundary-seg ap-approval__seg" role="radiogroup" aria-label={tr("pn.approvals.ApprovalCard.ruleFor", { site: site || 'this site' })}>
        {(['allow', 'ask', 'block'] as const).filter(d => !(floor && d === 'allow')).map(d => (
          <button key={d} type="button" role="radio" aria-checked={saved?.decision === d} data-active={saved?.decision === d || undefined} onClick={() => void set(d)}>{d === 'allow' ? tr("permission.allow") : d === 'ask' ? tr("rs.d.ask") : tr("permission.block")}</button>
        ))}
      </span>
      {saved && <span className="ap-approval__rule-done" role="status">{trRich("pn.approvals.ApprovalCard.saved", { null: saved.undo ? <button type="button" className="ap-link-btn" onClick={() => void undo()}>{tr("toast.undo")}</button> : null })}</span>}
      {error && <span className="ap-approval__error" role="alert">{error}</span>}
    </div>
  )
}

/** PLAN-ONE: the kinds of action the plan card itself says still ask after Run (paying, signing in, deleting, account changes, consent, uploads): their question is the plan's own, never a "new step". */
const PLAN_STOPS: ReadonlySet<string> = new Set(['purchase', 'subscribe', 'transfer', 'payment_entry', 'credential_entry', 'credential_fill', 'card_fill', 'mail_code_fill', 'delete', 'account_change', 'oauth_consent', 'legal_assent', 'file_upload', 'account_switch'])

/**
 * PLAN-ONE: the task card the person ran for this run, or undefined (no card ran: Act freely, a schedule, a rule-change card only). The core sends no event when Run is pressed: the card keeps
 * its draft state in the panel and stops being answerable once the run leaves awaiting_rules (run/RunBlock.tsx), so a draft task card of a run that has moved on is the card that ran.
 */
function ranPlanOf(cards: Record<string, PermissionCard> | undefined, runState: string | undefined): PermissionCard | undefined {
  const ran = (c: PermissionCard): boolean => c.state === 'applied' || (c.state === 'draft' && !!runState && runState !== 'awaiting_rules')
  return Object.values(cards ?? {}).filter(c => ran(c) && c.target !== 'saved' && !c.cardId.startsWith('rulechange_')).at(-1)
}

/**
 * PLAN-ONE: how a question of a run whose plan card ran relates to that plan. 'new': a step the plan did not cover (a site outside it, or a kind of action no row turned on, never one of the
 * plan's own stops); 'held': a step held because a page of the run carried instructions for the AI (Acira cannot tell which later steps they steer); undefined: the plan's own question.
 */
export function planMarkOf(a: Pick<ApprovalRequest, 'actionClass' | 'whyTpl' | 'ruleIds'>, card: Pick<PermissionCard, 'rows'>): 'new' | 'held' | undefined {
  const cls = String(a.actionClass ?? '')
  const why = String(a.whyTpl ?? '')
  const ids = a.ruleIds ?? []
  if (why === 'why.site_not_in_plan' || why.startsWith('why.scope.') || ids.some(i => i.startsWith('scope.not_in_plan'))) return 'new'
  if (!cls || PLAN_STOPS.has(cls)) return undefined
  if (ids.some(i => i.startsWith('integrity.')) || why.startsWith('why.integrity')) return 'held'
  return card.rows.some(r => r.rule.actionClass === cls && r.rule.decision === 'allow' && !r.suggested) ? undefined : 'new'
}

/** PLAN-ONE: a step the ran plan did not cover. */
export function outsidePlan(a: Pick<ApprovalRequest, 'actionClass' | 'whyTpl' | 'ruleIds'>, card: Pick<PermissionCard, 'rows'>): boolean {
  return planMarkOf(a, card) === 'new'
}

export function ApprovalCard({ approval, workerLabel, queue, onQueueStep, from, autoFocus = true, repeatHint = false, chatId }: ApprovalCardProps) {
  const tr = useTr() // W-GAPS-C 7.1: the one fixed line every card carries
  const ranPlan = useStore(runsStore, s => ranPlanOf(s.runs[approval.runId]?.cards, s.runs[approval.runId]?.state))
  // PLAN-ONE: the plan's steps as the card showed them; a card that carried none (the engine's own card) is the task the person ran, as its chat names it
  const planChat = useStore(runsStore, s => s.runs[approval.runId]?.chatId) ?? chatId
  const planTask = useApp(s => s.chats.find(c => c.id === planChat)?.title)
  const planLines = ranPlan?.plan?.length ? ranPlan.plan : planTask && planTask !== 'New chat' ? [planTask] : [] // i18n-ignore: compared with the stored default title
  const ai = useAiName(chatId) // premium pass: the connected AI is who speaks on the card ("Claude says:"), never "Agent"
  const r = renderApproval(approval)
  const reg = getRegistry()
  const root = useRef<HTMLDivElement>(null)
  // MOTION-B row 6: once the answer is recorded and this card leaves, an inert picture of it folds into its record (ui/motion/b-fold.ts; it decides nothing and waits for nothing)
  useLayoutEffect(() => { const el = root.current; const id = approval.id; return () => foldAway(el, id) }, [approval.id])
  // it leaves the box with its words, like the plan (boxMove.tsx); one that still waits only steps aside for another
  useBoxLeave(root, 'question', { goes: () => { const run = runsStore.get().runs[approval.runId], view = run?.approvals[approval.id]; return !run || !view || !!view.resolved || isTerminal(run.state) } })
  // a question that is stepped to is not answered while it still moves: its 300 ms begin when it stands
  const [moving, setMoving] = useState(!!from)
  useLayoutEffect(() => (from && root.current ? stepIn(root.current, from, () => setMoving(false)) : undefined), []) // eslint-disable-line react-hooks/exhaustive-deps
  const stood = useArmed(moving ? `${approval.id} moving` : approval.id), armed = stood && !moving
  const [busy, setBusy] = useState<ApprovalChoice | null>(null)
  const [view, setView] = useState<'main' | 'scope' | 'why'>('main')
  // what opens grows out of the key that was pressed and goes back into it: where it was pressed (in the card), and the short moment while it closes
  const [origin, setOrigin] = useState<{ x: number; y: number; w: number; h: number } | undefined>()
  const [scope, setScope] = useState<'time' | 'task' | 'always'>(() => (approval.tpl === 'approval.content_site' ? 'always' : 'time'))
  // the words the person had begun here before they looked at another question: the card opens on them again
  const says = JSON.stringify([r.editableText ?? '', approval.origin, approval.tpl, approval.values])
  const begun = useRef(draftOf(approval.id, says)).current
  const [mode, setMode] = useState<Mode>(begun?.mode ?? 'idle')
  const [confirmChoice, setConfirmChoice] = useState<ApprovalChoice | null>(null)
  const [edited, setEdited] = useState(begun?.edited ?? r.editableText ?? '')
  const [note, setNote] = useState(begun?.note ?? '')
  // kept only while the field is open: Back shows the question's own text again, and that is what Allow sends then
  useEffect(() => { keepDraft(approval.id, approval.runId, mode === 'edit' || mode === 'note' ? { mode, edited, note, base: says } : undefined) }, [approval.id, approval.runId, mode, edited, note, says])
  const [error, setError] = useState<string | undefined>()
  const [confirmRepeat, setConfirmRepeat] = useState(false)
  const [ruleOpen, setRuleOpen] = useState(false)
  // 90 §5: "Make this a rule" lives in More; picking it shows the case's rule preview in the card (and only when a rule can be suggested: APQ-5)
  const [makeRule, setMakeRule] = useState(false)
  const [canRule, setCanRule] = useState(false)
  // D6: while the person holds the tab every answer that lets the step run is off; the card says what to do instead
  const held = useHeldByPerson(approval.runId)
  const [quoteOpen, setQuoteOpen] = useState(false)
  const [sentOpen, setSentOpen] = useState(false)
  const quoteRef = useRef<HTMLQuoteElement>(null)
  const quoteClamped = useClamped(quoteRef, quoteOpen, r.typed?.text ?? '')
  // the page the action is on (for a quarantine trial `approval.origin` is where the HELD request goes: QUA-1)
  const site = approval.trial ? pageHostFor(approval) : r.site || hostOf(approval.origin)
  const left = useMinutesLeft(approval.expiresAt)
  useRestoreComposerFocus()
  // 90 §5: the profile is named only when the step acts as a different profile than this window's
  const home = useApp(s => activeTab(s)?.profileId)
  const otherProfile = !!approval.profile && ((!!home && approval.profile.profileId !== home) || approval.whyTpl === 'approval.why.account_mismatch')
  // 90 §6: an escalated quarantine case uses the same card with its own words
  const checking = !!approval.trial || (!!approval.caseId && (approval.actionClass === 'click' || approval.actionClass === 'unknown'))
  // R101 W-EFFECTS: a typing / choosing / key / drag step that turned out to send something (held): the card says what the input did, not "a button"
  const effectCard = !!approval.trial && typeof approval.whyTpl === 'string' && approval.whyTpl.startsWith('why.effect.')
  const effectInput = ({ type: tr('pn.approvals.effect.typing'), fill: tr('pn.approvals.effect.typing'), select: tr("pn.approvals.ApprovalCard.choosingAnOption"), check: tr("pn.approvals.ApprovalCard.tickingThisBox"), uncheck: tr("pn.approvals.ApprovalCard.untickingThisBox"), press: tr("pn.approvals.ApprovalCard.pressingThatKey"), drag: tr('pn.approvals.effect.dragging') } as Record<string, string>)[String(approval.values.kind ?? '')] ?? tr("pn.run.WorkLog.thisStep")
  const effectField = typeof approval.values.name === 'string' ? stripInvisible(approval.values.name).slice(0, 60) : ''
  const pressWords = checking && (approval.actionClass === 'click' || approval.actionClass === 'unknown')
  // ASK1 (RULED 12 Dec 2026, the team: wording only, decision unchanged): the held request of a page after a press says what happened (the page tried to send something to <host> that Acira could not check) and what Allow / Deny mean, not "can't tell what this button does"
  // ASK5: the question is about letting a REQUEST go, so the buttons say send / don't send (not press), and the sentence in the card names the very same words as the buttons; the host is its registrable site (the raw host is in Details)
  const heldHost = approval.tpl === 'approval.egress_held' && approval.actionClass === 'unknown' && !!approval.trial && !effectCard ? (typeof approval.values.hostSite === 'string' && approval.values.hostSite ? stripInvisible(approval.values.hostSite).slice(0, 80) : r.sendsTo ?? '') : ''
  const heldSendLabel = tr("pn.approvals.ApprovalCard.heldSendOnce")
  // SENDONCE1: the person already said yes for this press and is asked again: what is different this time
  const saidYesTo = typeof approval.values.saidYesTo === 'string' ? stripInvisible(approval.values.saidYesTo).slice(0, 80) : ''
  const heldAgain = !heldHost ? '' : approval.values.again === 'same' ? tr("pn.approvals.ApprovalCard.heldAgainSame") : approval.values.again === 'more' ? tr("pn.approvals.ApprovalCard.heldAgainMore", { host: heldHost }) : approval.values.again === 'site' && saidYesTo ? tr("pn.approvals.ApprovalCard.heldAgainSite", { before: saidYesTo, host: heldHost }) : ''
  const heldKeepLabel = tr("pn.approvals.ApprovalCard.heldDontSend")
  const heldName = typeof approval.values.label === 'string' ? stripInvisible(approval.values.label).slice(0, 60) : ''
  // 90 §8: a vault fill (password, card, code) is a hand-off: from your vault, the AI never sees it; no screenshot
  const vault = approval.actionClass === 'credential_fill' || approval.actionClass === 'card_fill' || approval.actionClass === 'mail_code_fill'
  const vaultLabel = typeof approval.values.label === 'string' ? cutLabel(stripInvisible(approval.values.label), 80) : ''
  const buttonName = typeof approval.values.label === 'string' ? stripInvisible(approval.values.label).slice(0, 60) : typeof approval.values.name === 'string' ? stripInvisible(approval.values.name).slice(0, 60) : ''
  const target = targetKindOf(approval)
  const vaultTitle = approval.actionClass === 'mail_code_fill'
    ? approval.values.vaultPart === 'maillink' ? tr("pn.approvals.openMailLink", { site: site || 'the site' }) : tr("pn.approvals.fillMailCode", { site: site || 'the site' })
    : approval.actionClass === 'card_fill'
    ? tr("pn.approvals.ApprovalCard.fillYour", { card: vaultLabel && /card|visa|master|amex|ending/i.test(vaultLabel) ? vaultLabel.replace(/\s+on\s+\S+$/, '') : 'saved card', site: site ? ` on ${site}` : '' })
    : (() => { const account = vaultLabel ? vaultLabel.replace(/\s*\([^)]*\)\s*$/, '') : ''; return site && account ? tr("pn.approvals.signInToAs", { site, account }) : site ? tr("pn.approvals.signInTo", { site }) : account ? tr("pn.approvals.signInAs", { account }) : tr("pn.approvals.signIn") })()
  const signInYourself = () => void ipc().invoke('takeover.start', { runId: approval.runId }).catch(() => undefined)
  const typedEditable = approval.choices.includes('edit') && !!r.editableText
  // U2-01: words typed in the reply box under this card are the reason for Deny: they are sent with it (and the box says so), never left behind to be queued
  const replyDraft = useApp(s => (chatId ? prefsOf(s, chatId).draft : '')).trim()
  const denyWithNote = replyDraft.length > 0 && approval.choices.includes('deny_note')

  // Never steal focus while the user is typing; otherwise land on the card (its own ring shows it): Tab then reaches More, Deny, Allow once in the order they are drawn.
  useEffect(() => {
    if (autoFocus && !userIsTyping()) root.current?.focus({ preventScroll: true })
  }, [approval.id, autoFocus])

  // APQ-5: "Make this a rule" is offered only when a rule preview exists (asked once, when More first opens)
  useEffect(() => {
    if (view !== 'why' || !approval.caseId || canRule) return
    let alive = true
    void ipc().invoke<{ ok?: boolean; lint?: { errors?: Array<{ code: string }> } } | undefined>('quarantine.makeRule', { caseId: approval.caseId, save: false })
      .then(d => { if (alive) setCanRule(!!d && (d.ok === true || !!d.lint?.errors?.some(e => e.code === 'weakens_floor_unconfirmed'))) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [view, approval.caseId, canRule])

  const handBack = () => { void ipc().invoke('takeover.handback', { runId: approval.runId, tabId: runsStore.get().runs[approval.runId]?.takeover?.tabId ?? tabOf(approval) }).catch(() => undefined) }
  const answer = async (choice: ApprovalChoice, extra: { editedText?: string; note?: string } = {}) => {
    if (!armed || busy) return
    if (held && ALLOWING.has(choice)) return // D6 (defence in depth: the buttons are off too)
    setBusy(choice)
    setError(undefined)
    try {
      if (choice === 'deny_note' && extra.note?.trim()) rememberDenyNote(approval.id, extra.note)
      const res = await ipc().invoke<ApprovalAnswerResult | undefined>('approval.answer', { id: approval.id, choice, via: 'panel', ...extra })
      if (choice === 'deny_note' && chatId && extra.note && (!res || res.ok !== false) && extra.note.trim() === prefsOf(appStore.get(), chatId).draft.trim()) patchPrefs(chatId, { draft: '' })
      if (res && res.ok === false) {
        setError(res.status === 'expired' ? tr("pn.approvals.ApprovalCard.thisQuestionExpiredSoNothing") : res.status === 'stale' || res.status === 'already_answered' ? tr("pn.approvals.ApprovalCard.thisRequestIsNoLonger") : res.message ?? tr("pn.approvals.ApprovalCard.thatAnswerWasNotAccepted"))
        setBusy(null)
      }
      // On success the card stays (disabled) until approval.resolved collapses it to a record.
    } catch (e) {
      setError(plainError(e, tr("pn.approvals.ApprovalCard.couldNotSendYourAnswer")))
      setBusy(null)
    }
  }

  // R101 W-GAPS-B (council 111): the questions about the task as a whole (a limit passed, two risky steps in a row, where a site's pages go): no reason line, no "more" menu, their own answers
  // RA-1 (f): the ask budget is a question about the task, not about one action: its title is the whole sentence (no second '?') and no action-class reason line
  const isTaskQuestion = approval.tpl === 'approval.effect_limit' || approval.tpl === 'approval.sequence' || approval.tpl === 'approval.content_site' || approval.tpl === 'approval.ask_budget' || approval.tpl === 'approval.plan_sites' || approval.tpl === 'approval.rule_change' || approval.tpl === 'approval.guard_away_pause' // AWAY1
  const isContentQuestion = approval.tpl === 'approval.content_site'
  // PLAN-ONE (the founder, 20 Dec 2026: "if it needs something outside the plan, show the plan again with the new step marked, never a run of single questions"): a step of a run whose plan card
  // the person ran, that the plan did not cover, is shown as that plan with this step added and marked New. A privacy stop the plan itself said asks (pay, sign in, delete ...) is not "new".
  const planMark = !isTaskQuestion && !vault && ranPlan ? planMarkOf(approval, ranPlan) : undefined
  // PLAN-ONE (wording): a typing or post question held for private text of another site says which site, on the card's face
  const privateLine = privateSourceLine(approval)
  const Why = reg.WhyAskedRow as ComponentType<{ caseId: string; runId?: string; trailing?: ReactNode }> | undefined
  const disabled = !armed || !!busy
  // the first few facts; a row that carries what the step types or sends is never left out (an order card shows its own facts, plus those rows)
  const shownRows = r.rows.filter((row, i) => !!row.whole || !!row.full || !!row.keep || (!r.order && i < (r.typed ? 4 : 5)))
  const loginTo = askedClass(approval.actionClass, approval.values) === 'login_send' ? loginSiteOf(approval.values) : undefined
  const whyLine = loginTo ? tr("pn.approvals.ApprovalCard.aciraAlwaysAsksBeforeSendingYourLogin", { site: loginTo }) : approval.whyTpl === 'why.private_reply' ? renderWhy(approval) : kindWhy(approval.values.controlKind) ?? WHY_LINE[approval.actionClass ?? ''] ?? renderWhy(approval) // PLAN-ONE (PO-1a): the private value's site, never the generic line
  const changeRule = <button type="button" className="ap-link-btn acira-link" aria-expanded={ruleOpen} onClick={() => setRuleOpen(o => !o)}>{tr("qn.changeRule")}</button>
  const showWhy = !isTaskQuestion && !r.searchWords
  const title = vault ? vaultTitle : heldHost ? tr("pn.approvals.ApprovalCard.heldAfterPressTitle", { host: heldHost }) : pressWords && buttonName ? tr("pn.approvals.ApprovalCard.pressTitle", { name: buttonName }) : curly(r.title)
  const rememberAnswer = (c: ApprovalChoice) => { if (CONFIRM_ACTION[c]) { setConfirmChoice(c); setMode('confirm'); setView('main') } else void answer(c) }
  const kickerText = vault
    ? tr("pn.approvals.ApprovalCard.fromYourVaultTheAi", { left: left })
    : `${approval.principal?.kind === 'mcp' ? tr("pn.approvals.ApprovalCard.needsYourOk", { value: stripInvisible(approval.principal.client).slice(0, 40) }) : effectCard ? tr("pn.approvals.ApprovalCard.heldNothingHasLeftYet") : checking ? tr("pn.approvals.ApprovalCard.aciraCouldnTVerifyThis") : tr("pn.agents.LeaseCard.needsYourOk")}${left}`
  const showPage = () => { const t = tabOf(approval); if (t) void ipc().invoke('tabs.activate', { tabId: t }).catch(() => undefined) }

  // DSNB13c (the real-AI tester, live61, 320 px: "a Details button exists at y 614 but lies under Deny: a press there hits Deny"): Details was the last block of the scrolling card, the answers a sticky row at its foot, so in a card taller
  // than its box Details scrolled to a place under the sticky row and could not be seen or pressed. Details is now the FIRST line of the answers row itself (one sticky stack: Details, then the answers, in the card's own plate, the fade
  // above both): it can never be covered, and when there is no room the facts above it scroll. In a mode that has no answers row (telling Acira what to do instead, a repeat that asks nothing) it stays where it was.
  const ch = (c: ApprovalChoice) => approval.choices.includes(c)
  // what the "This time" sheet may offer is exactly what the engine offers today: Allow once, Allow for this task, Always allow here (Block: Deny, and never let it click this)
  const offers = { time: isContentQuestion ? ch('allow_once') : true, task: ch('allow_task') && !isTaskQuestion || (isContentQuestion && ch('allow_task')), always: ch('always_site') && (!isTaskQuestion || isContentQuestion) }
  const scoped = !vault && !heldHost && approval.tpl !== 'approval.plan_sites' && approval.tpl !== 'approval.rule_change' && [offers.time, offers.task, offers.always].filter(Boolean).length > 1 && (!isTaskQuestion || isContentQuestion)
  const scopeNow = scoped && (scope === 'always' ? offers.always : scope === 'task' ? offers.task : offers.time) ? scope : offers.time ? 'time' : offers.task ? 'task' : 'always'
  // the question about where a site's pages go has its own three answers, in their own words (Allow once / Use a local model / Allow for this site)
  const scopeWords: Record<'time' | 'task' | 'always', string> = isContentQuestion
    ? { time: tr('pn.approvals.ApprovalCard.allowOnce'), task: sayText({ id: 'say.content.local' }, tr('say.content.local')), always: sayText({ id: 'say.content.allow' }, tr('say.content.allow')) }
    : { time: tr('pn.ac.thisTime'), task: tr('pn.ac.thisTask'), always: tr('pn.ac.alwaysHere') }
  const allowNow = () => {
    if (!scoped || scopeNow === 'time') { void answer(isContentQuestion && !offers.time ? 'always_site' : isContentQuestion ? 'allow_once' : 'allow_once'); return }
    if (scopeNow === 'task') { void answer('allow_task'); return }
    if (isContentQuestion) void answer('always_site'); else rememberAnswer('always_site')
  }
  const blockNow = () => {
    if (scoped && scopeNow === 'always' && ch('never_element') && !isContentQuestion) { rememberAnswer('never_element'); return }
    void (denyWithNote ? answer('deny_note', { note: replyDraft }) : answer('deny'))
  }
  const isDelete = approval.actionClass === 'delete'
  // a page asked for it (held after a press, or steered by the page): the safe answer is the main key; deleting has no main key at all
  const pageAsked = planMark === 'held' || !!approval.ruleIds?.some(i => i.startsWith('integrity.')) || String(approval.whyTpl ?? '').startsWith('why.integrity') || effectCard || !!heldHost || (checking && !vault)
  const blockMain = pageAsked
  // a page asked for it and nothing else says more (not a held request with its own words, not a check): "Skip it" is the main key; sending says Send / Don't send
  const denied = pageAsked && !heldHost && !effectCard && !checking && !vault
  const sending = !pageAsked && (approval.actionClass === 'send_message' || approval.actionClass === 'post_public')
  // paying and sending have their own shape (shape.ts). A question a page steered, or one with several actions in it, keeps every fact in sight.
  const shaped = !pageAsked && !vault && !isTaskQuestion && approval.tpl !== 'approval.sample_continue' && !(approval.group && approval.group.items.length > 1) ? faceOf(approval, r, site) : undefined
  useAskingReport(planChat, shaped?.title ?? title) // the browser's notice says what this card asks
  const paying = shaped?.shape === 'pay' || shaped?.shape === 'money'
  const allowKind: 'main' | 'quiet' | 'delete' = isDelete && !pageAsked ? 'delete' : pageAsked ? 'quiet' : 'main'
  const blockLabel = busy === 'deny' || busy === 'deny_note' ? tr("report.sending") : denyWithNote ? tr("pn.ac.blockSend") : approval.tpl === 'approval.plan_sites' ? sayText({ id: 'say.plan_sites.deny' }, tr("say.plan_sites.deny")) : approval.tpl === 'approval.rule_change' ? tr("pn.approvals.ruleChange.keep") : approval.tpl === 'approval.guard_away_pause' ? tr("pn.guard.pause.pause") : approval.tpl === 'approval.ask_budget' || approval.tpl === 'approval.effect_limit' || approval.tpl === 'approval.sequence' ? sayText({ id: 'say.ask_budget.stop' }, tr("say.ask_budget.stop")) : isContentQuestion ? sayText({ id: 'say.content.notnow' }, tr("rating.notNow")) : approval.tpl === 'approval.sample_continue' ? tr("say.ask_budget.stop") : heldHost ? heldKeepLabel : pressWords ? tr("pn.approvals.ApprovalCard.donTPress") : denied ? tr('pn.ac.skipIt') : paying ? tr('rating.notNow') : shaped?.shape === 'post' ? tr('pn.ac.dontPost') : isDelete ? tr('pn.ac.keepIt') : sending ? tr('pn.ac.dontSend') : tr("permission.block")
  const allowBusy = (busy === 'allow_once' || busy === 'allow_task' || busy === 'always_site') ? tr("report.sending") : ''
  const allowLabel = allowBusy || (approval.tpl === 'approval.sample_continue' ? tr("pn.approvals.ApprovalCard.continueWithTheRest") : approval.tpl === 'approval.plan_sites' || approval.tpl === 'approval.rule_change' ? sayText({ id: 'say.plan_sites.allow' }, tr("say.plan_sites.allow")) : approval.tpl === 'approval.ask_budget' || approval.tpl === 'approval.effect_limit' || approval.tpl === 'approval.sequence' || approval.tpl === 'approval.guard_away_pause' ? sayText({ id: 'say.ask_budget.keep' }, tr("transfer.stop.keep")) : isContentQuestion ? scopeWords[scopeNow] : vault ? tr("pn.ac.signIn") : heldHost ? heldSendLabel : pressWords ? tr("pn.approvals.ApprovalCard.pressOnce") : denied ? tr('pn.ac.doIt') : paying ? (shaped!.shape === 'pay' ? (shaped!.amount ? tr('pn.ac.payNow', { amount: shaped!.amount }) : tr('pn.ac.pay')) : shaped!.amount ? tr('pn.ac.sendAmount', { amount: shaped!.amount }) : tr('pn.ac.send')) : shaped?.shape === 'post' ? tr('pn.ac.post') : sending ? tr('pn.ac.send') : approval.group && approval.group.items.length > 1 ? tr("pn.approvals.ApprovalCard.allowAll", { count: approval.group.items.length }) : isDelete ? tr("pn.ac.delete") : tr("permission.allow"))
  const toggleView = (v: 'scope' | 'why', event?: { currentTarget: HTMLElement }) => {
    const card = root.current?.getBoundingClientRect(), key = event?.currentTarget.getBoundingClientRect()
    if (card && key) setOrigin({ x: key.left - card.left, y: key.top - card.top, w: key.width, h: key.height })
    setView(cur => (cur === v ? 'main' : v))
  }
  /** back into the key it grew out of (the card animates it: AskCard.tsx) */
  const backToMain = () => setView('main')
  // REVIEW L2: Escape never counts toward stopping a task while a card asks, and never allows anything.
  //  - on the confirm card ("Always allow ...") it presses Cancel and brings the question back;
  //  - on the question itself the first Escape says what a second would do, in the card (the message box that says it is folded away while a question waits).
  const escArmed = useEscArmed()
  useEffect(() => {
    if (mode !== 'confirm' || !confirmChoice || view !== 'main') return
    // only an Escape that belongs to THIS card (its target or the focus is inside it), and not while the choice is being saved (security review L-1, L-3)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || busy) return
      const at = e.target instanceof Node && e.target !== document.body && e.target !== document.documentElement ? e.target : document.activeElement
      const nowhere = !at || at === document.body || at === document.documentElement
      // focus inside this card: ours; inside another card, a sheet or an open menu: let it pass; nowhere (the page body): ours when it is the only card being confirmed or changed
      if (nowhere ? !(document.querySelectorAll('.au-plan__view[data-changing], [data-testid="confirm-actions"]').length === 1 && root.current?.matches('[data-testid="confirm-actions"]')) : !root.current?.contains(at)) return
      e.preventDefault(); e.stopPropagation(); disarmEsc(); setConfirmChoice(null); setMode('idle')
    }
    window.addEventListener('keydown', onKey, true); return () => window.removeEventListener('keydown', onKey, true)
  }, [mode, confirmChoice, view, busy])
  const unsure = held || undefined
  useBoxOver(view !== 'main') // a window open in the question: the chat behind it dims and rides up, as for every menu of the box
  // Stop is not drawn beside the field while a question waits; it stays one press of Escape twice away, and a reader hears it
  const stopTask = () => { noteStop(approval.principal?.kind === 'agent' ? approval.principal.chatId : chatId ?? ''); void ipc().invoke('stop', { runId: approval.runId, chatId: approval.principal?.kind === 'agent' ? approval.principal.chatId : chatId }).catch(() => undefined) }
  const stopKey = <TextButton className="ac-stop" title={tr('pn.ac.stopHint')} aria-label={`${tr('app.stop')}. ${tr('pn.ac.stopHint')}`} onClick={stopTask}>{tr('app.stop')}</TextButton>

  const drawRow = (row: (typeof r.rows)[number]) => (<div className="ac-fact" key={row.label}><dt>{row.label}</dt><dd title={row.title}>{typeof approval.values.connectorName === 'string' && (row.label === tr('say.connector.affects') || row.label === 'Tool') && <span className="ap-approval__logo" data-testid="approval-logo"><ConnectorLogo name={String(approval.values.connectorName)} {...(typeof approval.values.connectorCatalogId === 'string' ? { catalogId: approval.values.connectorCatalogId } : {})} /> </span>}{row.whole ? <QuotedValue text={row.value} /> : row.full ? <ExpandableValue short={factText(row.value)} full={row.full} /> : factText(row.value)}</dd></div>)
  const warnings = (<>
      {approval.notInRequest && NOT_IN_REQUEST_LINE[approval.actionClass ?? ''] && (
        <p className="ac-warn" role="note" data-testid="not-in-request"><Icon name="info" size={18} /><span>{NOT_IN_REQUEST_LINE[approval.actionClass ?? '']}<span className="ap-sr-only"> {notInRequestText(approval.actionClass)}</span></span></p>
      )}
      {typeof approval.values.hiddenWarning === 'string' && approval.values.hiddenWarning && (
        <p className="ac-warn" role="note" data-testid="hidden-characters"><Icon name="info" size={18} /><span>{stripInvisible(approval.values.hiddenWarning).slice(0, 300)}</span></p>
      )}
      {approval.changedSinceApproval && (
        <p className="ac-warn" role="note" data-testid="changed-since"><Icon name="info" size={18} /><span>{trRich("pn.approvals.ApprovalCard.changedSinceYouAnsweredNothing", { alertTriangle: '', value: stripInvisible(approval.changedSinceApproval).slice(0, 400) })}</span></p>
      )}
      {heldAgain && <p className="ac-warn" role="note" data-testid="held-again"><Icon name="info" size={18} /><span>{heldAgain}</span></p>}
      {approval.repeatOf && (
        <p className="ac-warn" role="note" data-testid="repeat-of"><Icon name="info" size={18} /><span>{trRich("pn.approvals.ApprovalCard.thisLooksLikeItWas", { alertTriangle: '', at: clock12(approval.repeatOf.at), through: approval.repeatOf.state === 'done' ? 'done' : tr("pn.approvals.ApprovalCard.unknownItMayHaveGone") })}</span></p>
      )}
      {(approval.whyTpl === 'approval.why.account_mismatch' || approval.ruleIds?.includes('account.mismatch')) && typeof approval.values.signedInAs === 'string' && typeof approval.values.askedFor === 'string' && (
        <p className="ac-warn" role="note" data-testid="account-mismatch"><Icon name="info" size={18} /><span>{trRich("pn.approvals.ApprovalCard.thisPageIsSignedIn", { strong: <strong>{stripInvisible(approval.values.signedInAs).slice(0, 80)}</strong>, strong2: <strong>{stripInvisible(approval.values.askedFor).slice(0, 80)}</strong> })}</span></p>
      )}
      {(approval.whyTpl === 'approval.why.account_unread' || approval.ruleIds?.includes('account.unread')) && typeof approval.values.askedFor === 'string' && (
        <p className="ac-warn" role="note" data-testid="account-unread"><Icon name="info" size={18} /><span>{tr('agent.card.account_unread', { askedFor: stripInvisible(approval.values.askedFor).slice(0, 80) })}</span></p>
      )}
  </>)
  // the reason line under the title already says that this site is not in the plan: the plan then stands as it is, to compare with, and nothing is said twice more.
  // Only those two reasons say it, and only the card's own face has that line: "Always allow?", the note and the edit have none, so there the step keeps its row, marked New
  const lineSaysPlan = mode === 'idle' && planMark === 'new' && !vault && !shaped && !isTaskQuestion && !checking && !heldHost && !effectCard && (approval.whyTpl === 'why.site_not_in_plan' || approval.whyTpl === 'why.scope.out_of_scope') && whyLine === renderWhy(approval)
  // a question without a picture has its way to the page among the quiet words at the foot, not as a big key of its own over Block and Allow
  const pageInFoot = !vault && !shaped && !approval.repeatOf && mode === 'idle' && view === 'main' && approval.frameSeq === undefined && approval.frameNote !== 'sensitive' && approval.frameNote !== 'withheld' && !!tabOf(approval)
  const planBlock = (<>
      {planMark && ranPlan && (
        <div className="ac-well ap-plan ap-approval__plan" data-testid="approval-plan" data-mark={planMark} role="group" aria-label={tr(planMark === 'new' ? 'pn.approvals.ApprovalCard.planNewHead' : 'pc.plan.head')}>
          <small className="ap-plan__head">{tr('pc.plan.head')}</small>
          <ol className="ap-plan__list">
            {planLines.slice(0, 6).map((line, i) => <li key={i} dir="auto"><span>{stripInvisible(line).slice(0, 200)}</span></li>)}
            {!lineSaysPlan && <li data-new dir="auto" data-testid="approval-plan-new"><span>{curly(r.title)}</span><span className="ap-plan__new">{tr(planMark === 'new' ? 'pn.approvals.ApprovalCard.planNew' : 'pn.approvals.ApprovalCard.planHeld')}</span></li>}
          </ol>
        </div>
      )}
  </>)
  const pictureBlock = (<>
      {vault && approval.frameNote !== 'withheld'
        ? <p className="ac-note" data-testid="vault-nopicture">{tr("pn.approvals.ApprovalCard.noPictureShownPasswordsAre")}</p>
        : pageInFoot ? null : <div className="ac-frame"><Frame runId={approval.runId} seq={vault ? undefined : approval.frameSeq} box={approval.box} note={approval.frameNote} alt={tr("pn.approvals.ApprovalCard.screenshotOfBeforeTheAction", { page: site || 'the page' })} onShowPage={tabOf(approval) ? showPage : undefined} caption={effectCard ? 'The page when Acira asked; what it tried to send is held.' : approval.trial ? tr("pn.approvals.ApprovalCard.whatThePageDidWhen") : undefined} /></div>}
  </>)
  const extraBlocks = (<>
      {reg.approvalExtras.map((Extra, i) => { const E = Extra as ComponentType<{ approval: ApprovalRequest; detailsOpen?: boolean; pageHost?: string }>; return <ErrorBoundary key={i} label={tr("qn.details")}><E approval={approval} pageHost={approval.trial ? site : undefined} /></ErrorBoundary> })}
  </>)
  const spoken = (<>
      <p id={`appr-s-${approval.id}`} className="ap-approval__summary ap-sr-only">{r.summary}</p>
      <span className="ap-approval__foot ap-sr-only">{FOOT(approval)}</span>
  </>)
  const answers = (<>
      {mode === 'note' && (
        <div className="ap-approval__form">
          <label className="ac-note" htmlFor={`appr-n-${approval.id}`}>{tr("pn.approvals.ApprovalCard.whatShouldAciraDoInstead")}</label>
          <textarea id={`appr-n-${approval.id}`} className="ac-quote" value={note} onChange={e => setNote(e.target.value)} rows={3} autoFocus />
        </div>
      )}
      {mode === 'confirm' && confirmChoice === 'always_site' && !approval.repeatOf && <RuleEffect variant="inline" checkedAs="approval" rule={{ scope: 'website', origin: pageOrigin(approval), actionClass: approval.actionClass, decision: 'allow' }} />}
      {held && mode !== 'note' && (
        <p className="ac-warn" role="status" data-testid="held-by-person"><Icon name="hand" size={18} /><span>{tr("pn.approvals.ApprovalCard.handBackToAciraTo")} <TextButton onClick={handBack}>{tr("pn.approvals.ApprovalCard.handBack")}</TextButton></span></p>
      )}
      {error && <p className="ac-error" role="alert">{error}</p>}
  </>)
  // ── paying and sending: what it costs or says, large; then only what is known; a warning right above the keys; every other fact under "Why am I asked?" ──
  const face = shaped && (<>
      {otherProfile && <ProfileBadge profile={approval.profile} />}
      {spoken}
      {paying && (shaped.amount ? <p className="ac-amount tnum" data-testid="ask-amount">{shaped.amount}</p> : <p className="ac-warn" role="note" data-testid="no-total"><Icon name="info" size={18} /><span>{tr('pn.ac.noTotal')}</span></p>)}
      {(shaped.unit || shaped.card) && <ul className="ac-known">
        {shaped.unit && <li data-testid="ask-unit"><Icon name="again" size={20} /><span>{tr('pn.ac.charged', { unit: shaped.unit })}</span></li>}
        {shaped.card && <li data-testid="ask-card"><Icon name="card" size={20} /><span>{shaped.card}</span></li>}
      </ul>}
      {r.order?.notes?.map((note, i) => <p key={i} className="ac-note" dir="auto" data-testid="order-note">{note}</p>)}
      {r.sent && !r.typed && !vault && <SentMessage sent={r.sent} open={sentOpen} onToggle={() => setSentOpen(o => !o)} />}
      {shaped.face.length > 0 && <dl className="ap-approval__rows">{shaped.face.map(drawRow)}</dl>}
      {privateLine && <p className="ac-note" dir="auto" data-testid="private-reply-line">{privateLine}</p>}
      {extraBlocks}
      {warnings}
      {answers}
    </>)
  // ── what the person decides on: always in sight, never behind a press ──
  const detail = shaped ? face : (
    <>
      {otherProfile && <ProfileBadge profile={approval.profile} />}
      {warnings}
      {approval.group && approval.group.items.length > 1 && (
        <div className="ac-well" data-testid="group-items">
          <small>{trRich("pn.approvals.ApprovalCard.actionsOfTheSameKind", { count: approval.group.items.length, site: site ? ` on ${site}` : '' })}</small>
          <ol className="ap-approval__group-list">
            {approval.group.items.slice(0, 25).map((it, i) => <li key={`${i}-${it.digest.slice(0, 8)}`}>{stripInvisible(it.label).slice(0, 120)}</li>)}
          </ol>
        </div>
      )}
      {planBlock}
      {pictureBlock}
      {extraBlocks}
      {spoken}
      {privateLine && <p className="ac-note" dir="auto" data-testid="private-reply-line">{privateLine}</p>}
      {isTaskQuestion && !!r.summary && <p className="ac-note" dir="auto" aria-hidden="true" data-testid="task-question-line">{r.summary}</p>}
      {(approval.tpl === 'approval.plan_sites' || approval.tpl === 'approval.rule_change') && ch('allow_task') && <p className="ac-note" dir="auto" data-testid="plan-sites-all-line">{tr("pn.approvals.ApprovalCard.siteAllChatLine")}</p>}
      {approval.tpl === 'approval.rule_change' && !!chatId && <p className="ac-note"><TextButton onClick={() => openRulesSheet(chatId)} data-testid="rule-change-more">{tr("pn.approvals.ruleChange.more")}</TextButton></p>}
      {r.order?.notes?.map((note, i) => <p key={i} className="ac-note" dir="auto" data-testid="order-note">{note}</p>)}
      {r.order && (
        <dl className="ap-approval__order op-review-facts" data-testid="order-summary" aria-label={tr("pn.approvals.ApprovalCard.theOrder")}>
          {r.order.merchant && <div className="ac-fact" data-same={r.order.merchant === site || undefined}><dt>{tr("pn.approvals.ApprovalCard.store")}</dt><dd>{r.order.merchant}</dd></div>}
          {r.order.amount && <div className="ac-fact" data-emphasis><dt>{r.order.amountLabel}</dt><dd><strong>{r.order.amount}</strong></dd></div>}
          {r.order.card && <div className="ac-fact"><dt>{tr("pn.approvals.ApprovalCard.payWith")}</dt><dd>{r.order.card}</dd></div>}
          {r.order.button && <div className="ac-fact"><dt>{tr("pn.approvals.ApprovalCard.button")}</dt><dd>&ldquo;{r.order.button}&rdquo;</dd></div>}
        </dl>
      )}
      {/* what Acira will type: pressed to be edited, in place */}
      {r.typed && !vault && (
        <dl className="ap-approval__typed" data-testid="typed-text">
          <div className="ac-fact" data-block><dt>{tr("pn.approvals.ApprovalCard.willType")}</dt><dd>
            {mode === 'edit'
              ? <textarea id={`appr-e-${approval.id}`} className="ac-quote ap-approval__edit" aria-label={tr("pn.approvals.ApprovalCard.textAciraWillUse")} value={edited} onChange={e => setEdited(e.target.value)} rows={2} autoFocus />
              : typedEditable
                ? <button type="button" className="ac-quote" data-masked={r.typed.masked || undefined} disabled={disabled} aria-label={tr("pn.approvals.ApprovalCard.editWhatItTypes")} title={tr("pn.approvals.ApprovalCard.editWhatItTypes")} onClick={() => { setEdited(r.editableText ?? ''); setMode('edit') }}><q>{r.typed.text}</q><Icon name="pen" size={16} /></button>
                : <q className="ac-quote" data-masked={r.typed.masked || undefined}>{r.typed.text}</q>}
          </dd></div>
          {r.typed.field && <div className="ac-fact"><dt>{tr("pn.approvals.ApprovalCard.inField")}</dt><dd>{r.typed.field}</dd></div>}
        </dl>
      )}
      {r.typedFields && !vault && (
        <dl className="ap-approval__typed" data-testid="typed-fields">
          {r.typedFields.flatMap((f, i) => [
            <div className="ac-fact" data-block key={`v${i}`}><dt>{tr("pn.approvals.ApprovalCard.willType")}</dt><dd><QuotedValue text={f.text} masked={f.masked} /></dd></div>,
            ...(f.field ? [<div className="ac-fact" key={`f${i}`}><dt>{tr("pn.approvals.ApprovalCard.inField")}</dt><dd>{f.field}</dd></div>] : []),
          ])}
        </dl>
      )}
      {r.sent && !r.typed && !vault && <SentMessage sent={r.sent} open={sentOpen} onToggle={() => setSentOpen(o => !o)} />}
      {shownRows.length > 0 && !vault && (
        <dl className="ap-approval__rows" data-stack={approval.tpl === 'approval.rule_change' || undefined}>
          {shownRows.map(drawRow)}
        </dl>
      )}
      {vault && (
        <dl className="ap-approval__rows" data-testid="vault-rows">
          {vaultLabel && <div className="ac-fact"><dt>{approval.actionClass === 'card_fill' ? tr("vaultui.network.unknown") : tr("al.dr.account")}</dt><dd>{vaultLabel}</dd></div>}
          {approval.actionClass === 'card_fill' && r.rows.filter(row => typeof approval.values.orderTotal === 'string' && row.value === approval.values.orderTotal).slice(0, 1).map(row => <div className="ac-fact" key="order-total" data-testid="order-total"><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
          <div className="ac-fact"><dt>{tr("pn.approvals.ApprovalCard.fills")}</dt><dd>{vaultFills(approval)}</dd></div>
        </dl>
      )}
      {mode === 'edit' && !r.typed && (
        <div className="ap-approval__form">
          <label className="ac-note" htmlFor={`appr-e-${approval.id}`}>{tr("pn.approvals.ApprovalCard.textAciraWillUse")}</label>
          <textarea id={`appr-e-${approval.id}`} className="ac-quote" value={edited} onChange={e => setEdited(e.target.value)} rows={3} autoFocus />
        </div>
      )}
      {answers}
    </>
  )

  // ── "Why am I asked?": the reason, the safety check, the expiry, and every other way to answer ──
  const whyBody = (
    <>
      <div className="ac-well" data-testid="approval-details-body">
        {approval.caseId && <ErrorBoundary label={tr("qn.details")}><CardDetails approval={approval} /></ErrorBoundary>}
        {showWhy && (Why && approval.caseId && !WHY_LINE[approval.actionClass ?? ''] && !loginTo && !String(approval.whyTpl ?? '').startsWith('why.scope.') && !OWN_WHY.has(String(approval.whyTpl ?? ''))
          ? <ErrorBoundary label={tr("pn.approvals.ApprovalCard.theReason")} message="reason"><Why caseId={approval.caseId} runId={approval.runId} trailing={changeRule} /></ErrorBoundary>
          : (
            <p data-testid="approval-why">
              <span aria-hidden={renderWhy(approval) !== whyLine || undefined}>{whyLine}</span>{' '}
              {renderWhy(approval) !== whyLine && <span className="ap-sr-only">{trRich("pn.approvals.ApprovalCard.whyYouReAsked", { approval: renderWhy(approval) })}</span>}
              {changeRule}
            </p>
          ))}
        {showWhy && ruleOpen && <RuleQuickEdit approval={approval} site={site} />}
        {approval.agentSays && <p className="ap-approval__says"><small>{ai ? tr("pn.approvals.ApprovalCard.aiSays", { ai }) : tr("pn.approvals.ApprovalCard.agentSays")} </small><span className="ap-approval__quote" dir="auto">"{stripInvisible(approval.agentSays).slice(0, 200)}"</span></p>}
        <small role="note" data-testid="never-in-page">{tr('agent.card.never_in_page')}</small>
      </div>
      {shaped && (<>
        {planBlock}
        {(r.order || shaped.more.length > 0) && <dl className="ap-approval__rows ac-more" data-testid="ask-facts">
          {r.order?.merchant && <div className="ac-fact"><dt>{tr("pn.approvals.ApprovalCard.store")}</dt><dd>{r.order.merchant}</dd></div>}
          {(r.order?.button || buttonName) && <div className="ac-fact"><dt>{tr("pn.approvals.ApprovalCard.button")}</dt><dd>&ldquo;{r.order?.button || buttonName}&rdquo;</dd></div>}
          {shaped.more.map(drawRow)}
        </dl>}
        {pictureBlock}
      </>)}
      {site && <Item icon="globe" value={site}>{tr('pn.ac.goesTo')}</Item>}
      {approval.expiresAt && <Item icon="clock" value={clock12(approval.expiresAt)}>{tr('pn.ac.expires')}</Item>}
      {repeatHint && approval.choices.includes('allow_task') && (
        <Item icon="again" data-testid="two-strike" disabled={disabled || held} onClick={() => void answer('allow_task')}>{trRich("pn.approvals.ApprovalCard.stopAskingForThisOn", { site: site || 'this site' })}</Item>
      )}
      {approval.choices.includes('deny_note') && <Item icon="pen" more disabled={disabled} onClick={() => { setMode('note'); setView('main') }}>{tellInsteadWords(ai)}</Item>}
      {approval.caseId && canRule && <Item icon="list" disabled={disabled} onClick={() => { setView('main'); setMakeRule(true); setTimeout(() => root.current?.querySelector<HTMLButtonElement>('[data-testid="q-approval-extra"] button')?.click(), 0) }}>{tr("qn.m.make")}</Item>}
      {!isTaskQuestion && ch('ask_element') && !FLOOR_CLASSES.has(approval.actionClass) && <Item icon="shield" data-choice-item="ask_element" disabled={disabled || held} onClick={() => rememberAnswer('ask_element')}>{MORE_LABEL.ask_element!(site, approval.actionClass, target, ai)}</Item>}
      {/* 14.11's More: "Never let it click / type here", on every card the engine offers it on (pay, delete, a page-steered or cut card, a changed connector tool), whatever else it offers; confirmed in words first */}
      {!isTaskQuestion && ch('never_element') && <Item icon="lock" data-choice-item="never_element" data-testid="never-element" disabled={disabled} onClick={() => rememberAnswer('never_element')}>{MORE_LABEL.never_element!(site, approval.actionClass, target, ai)}</Item>}
    </>
  )

  const queueBeside = !vault && queue && queue.total > 1 ? (
    onQueueStep
      ? <span className="ap-approval__queue" role="group" aria-label={tr("pn.approvals.ApprovalCard.waitingQuestions")}>
          <IconButton className="ap-approval__qstep ap-approval__qstep--prev" aria-label={tr("pn.approvals.ApprovalCard.previousQuestion")} onClick={() => onQueueStep(-1, root.current)}><Icon name="left" size={16} flip /></IconButton>
          <span className="tnum" aria-live="polite">{tr("setup.counter", { n: queue.index + 1, total: queue.total })}</span>
          <IconButton className="ap-approval__qstep" aria-label={tr("pn.approvals.ApprovalCard.nextQuestion")} onClick={() => onQueueStep(1, root.current)}><Icon name="right" size={16} flip /></IconButton>
        </span>
      : <span>{tr("setup.counter", { n: queue.index + 1, total: queue.total })}</span>
  ) : null
  const timeBeside = left ? <span className="ap-approval__asks ap-approval__kicker" title={approval.expiresAt ? tr("pn.approvals.ApprovalCard.thisQuestionExpiresAt", { expiresAt: clock12(approval.expiresAt) }).trim() : undefined}>{left.replace(/^[\s·]+/, '')}</span> : null // the words start with the dot that joins them to a line before; here they stand alone
  // H31: Acira's own agent (the panel's, a schedule's) is "The agent"; an outside one keeps its own name: an MCP client, or the coding agent (Claude Code, Codex ...) the person chose as this chat's AI (principal.via)
  const outsideAgent = approval.principal?.kind === 'mcp' ? approval.principal.client : approval.principal?.kind === 'agent' && approval.principal.via ? approval.principal.via : undefined
  const kickerNeeds = approval.principal?.kind === 'mcp' ? tr("pn.approvals.ApprovalCard.needsYourOk", { value: stripInvisible(approval.principal.client).slice(0, 40) }) : vault ? tr("pn.approvals.ApprovalCard.fromYourVaultTheAi", { left: '' }).replace(/\s*[·.]?\s*$/, '') : ''
  const headline = (
    <span className="ap-approval__headline">
      <span className="ap-approval__title"><span className="ap-sr-only">{outsideAgent ? trRich("pn.approvals.ApprovalCard.wantsToNamed", { name: <span data-testid="approval-agent">&quot;{stripInvisible(outsideAgent).slice(0, 40)}&quot;</span> }) : tr("pn.approvals.ApprovalCard.wantsTo")}</span>{vault ? <span className="ap-sr-only">{r.title}</span> : shaped ? shaped.title : title}</span>
      {vault ? <span aria-hidden="true">{title}</span> : null}
      {vault || heldHost || shaped ? '' : `${r.order?.amount ? ` ${tr("pn.approvals.ApprovalCard.forAmount", { amount: r.order.amount })}` : checking && site ? ` ${tr("pn.approvals.ApprovalCard.onSite", { site })}` : ''}${isTaskQuestion ? '' : '?'}`}
    </span>
  )
  // the one line of reason: what is the case for the odd kinds of question, the reason for the others
  const oneLine = vault ? (site ? tr("pn.approvals.ApprovalCard.onSite", { site }) : '') : effectCard ? tr('pn.approvals.effect.alsoSends', { input: effectField ? tr('pn.approvals.effect.inField', { input: effectInput, name: effectField }) : effectInput, site: site || tr('pn.approvals.effect.theWebsite') }) : heldHost ? `${heldName ? tr("pn.approvals.ApprovalCard.heldAfterPress", { name: heldName, host: heldHost }) : tr("pn.approvals.ApprovalCard.heldNoPress", { host: heldHost })} ${tr("pn.approvals.ApprovalCard.heldMeaning", { allow: heldSendLabel, deny: heldKeepLabel })}` : checking ? tr("pn.approvals.ApprovalCard.aciraCanTTellWhat") : `${site && r.where.startsWith(site) ? tr("pn.approvals.ApprovalCard.onSite", { site: r.where }) : r.where}${workerLabel ? ` · ${workerLabel}` : ''}`
  const whyPart = vault ? '' : (isTaskQuestion || checking || heldHost || effectCard ? '' : whyLine)
  const lineText = shaped ? [kickerNeeds, shaped.line, workerLabel].filter(Boolean).join(' · ') || undefined : (kickerNeeds || oneLine || whyPart) ? <>{kickerNeeds && <span>{kickerNeeds} · </span>}{oneLine && <span className="ap-approval__where">{oneLine}</span>}{oneLine && whyPart ? ' · ' : ''}{whyPart}</> : undefined
  const common = { ref: root, role: 'alertdialog' as const, 'aria-labelledby': `appr-t-${approval.id}`, 'aria-describedby': `appr-s-${approval.id}`, tabIndex: -1, 'data-approval-id': approval.id, 'data-tpl': approval.tpl, 'data-make-rule': makeRule || undefined, 'data-shape': shaped?.shape, 'data-typing': r.typed || r.typedFields ? '' : undefined, titleId: `appr-t-${approval.id}`, className: 'ap-approval-card' }

  // ── the sheets: one card, its inside changes ──
  if (view === 'scope') {
    const opts = ([['time', offers.time, 'clock', scopeWords.time, tr('pn.ac.thisTimeNote')], ['task', offers.task, 'layers', scopeWords.task, isContentQuestion ? '' : tr('pn.ac.thisTaskNote')], ['always', offers.always, 'home', scopeWords.always, ch('never_element') || isContentQuestion ? tr('pn.ac.alwaysHereNote', { site: site || '' }) : tr('pn.ac.alwaysHereAllowOnly', { site: site || '' })]] as const).filter(o => o[1])
    return <AskCard {...common} origin={origin} sheet={{ title: tr('pn.ac.forHowLong'), note: tr('pn.ac.countsBoth'), back: tr('app.back'), onBack: backToMain,
      body: <Slide label={tr('pn.ac.forHowLong')} value={scopeNow} onPick={id => { setScope(id); window.setTimeout(backToMain, 260 * Math.min(1, Number(getComputedStyle(document.documentElement).getPropertyValue('--motion-scale')) || 1)) }} options={opts.map(o => ({ id: o[0], icon: o[2] as never, title: o[3], note: o[4] }))} /> }} />
  }
  if (view === 'why') {
    return <AskCard {...common} origin={origin} sheet={{ title: tr('pn.ac.whyAsked'), back: tr('app.back'), onBack: backToMain, body: whyBody }} />
  }
  if (mode === 'note') {
    return <AskCard {...common} title={tr("pn.approvals.ApprovalCard.whatShouldAciraDoInstead")} beside={queueBeside} keys={<>
      <Key onClick={() => setMode('idle')}>{tr("app.back")}</Key>
      <Key kind="main" disabled={disabled || !note.trim()} busy={busy === 'deny_note'} onClick={() => answer('deny_note', { note })}>{tr("pn.ac.blockSend")}</Key></>}>{detail}</AskCard>
  }
  if (mode === 'edit' && !approval.repeatOf) {
    return <AskCard {...common} data-testid="edit-actions" title={headline} beside={queueBeside} titleId={`appr-t-${approval.id}`} keys={<>
      <Key onClick={() => setMode('idle')}>{tr("app.back")}</Key>
      <Key kind="main" disabled={disabled || held || !edited.trim()} onClick={() => answer('edit', { editedText: edited })}>{tr("pn.approvals.ApprovalCard.allowWithThisText")}</Key></>}>{detail}</AskCard>
  }
  if (mode === 'confirm' && confirmChoice && !approval.repeatOf) {
    // a permanent choice is confirmed in the card, in words, before it is answered (APQ-6)
    return <AskCard {...common} data-testid="confirm-actions" role="alertdialog" title={confirmChoice === 'never_element' ? tr("pn.approvals.ApprovalCard.alwaysBlockOn", { button: buttonName ? `“${buttonName}”` : target === 'field' ? 'this field' : 'this button', site: site || 'this site' }) : `${alwaysLabel(site, approval.actionClass)}?`} keys={<>
      <Key autoFocus onClick={() => { setConfirmChoice(null); setMode('idle') }}>{tr("dialog.cancel")}</Key>
      <Key kind="main" disabled={disabled || (held && ALLOWING.has(confirmChoice))} busy={busy === confirmChoice} onClick={() => answer(confirmChoice)}>{CONFIRM_ACTION[confirmChoice]}</Key></>}>{detail}</AskCard>
  }
  if (approval.repeatOf) {
    // the safe answer is the main one; running it again takes a second, explicit press
    return <AskCard {...common} title={headline} beside={timeBeside} line={lineText} keys={<>
      {approval.choices.includes('repeat_once') && (confirmRepeat
        ? <Key kind="delete" disabled={disabled || held} data-choice="repeat_once" onClick={() => answer('repeat_once')}>{busy === 'repeat_once' ? tr("report.sending") : tr("pn.approvals.ApprovalCard.yesRunItAgain")}</Key>
        : <Key disabled={disabled || held} data-testid="repeat-ask" onClick={() => setConfirmRepeat(true)}>{tr("pn.approvals.ApprovalCard.runItAgain")}</Key>)}
      <Key kind="main" disabled={disabled} data-choice="deny" onClick={() => answer('deny')}>{busy === 'deny' ? tr("report.sending") : tr("pn.approvals.ApprovalCard.donTRunItAgain")}</Key></>}
      foot={<><span>{approval.choices.includes('deny_note') ? <TextButton onClick={() => setMode('note')}>{tellInsteadWords(ai)}</TextButton> : null}</span><TextButton onClick={e => toggleView('why', e)}>{tr('pn.ac.whyAsked')}</TextButton></>}>{detail}</AskCard>
  }

  // ── the first look: one sentence, one line, at most two keys ──
  const allowKey = (isContentQuestion || ch('allow_once') || vault)
    ? <Key kind={allowKind} disabled={disabled || held} aria-disabled={disabled || held} data-arming={!armed || undefined} data-held={unsure && ''} title={held ? tr("pn.approvals.ApprovalCard.youHaveTheTabHand") : undefined} data-choice={isContentQuestion ? scopeNow === 'always' ? 'always_site' : scopeNow === 'task' ? 'allow_task' : 'allow_once' : scopeNow === 'task' ? 'allow_task' : scopeNow === 'always' ? 'always_site' : 'allow_once'} busy={!!allowBusy} onClick={allowNow}>{allowLabel}</Key>
    : null
  const blockKey = vault
    ? <Key className="ap-approval__yourself" title={tr("pn.approvals.ApprovalCard.aciraWaitsWhileYouType")} onClick={signInYourself}>{tr("pn.approvals.ApprovalCard.signInMyself")}</Key>
    : <Key kind={blockMain ? 'main' : 'quiet'} disabled={disabled} data-choice="deny" title={denyWithNote ? tr("pn.approvals.ApprovalCard.deniesThisStepAndTells") : undefined} busy={busy === 'deny' || busy === 'deny_note'} onClick={blockNow}>{blockLabel}</Key>
  const footLeft = vault
    ? <TextButton disabled={disabled} data-choice="deny" onClick={() => answer('deny')}>{busy === 'deny' ? tr("report.sending") : tr("pn.approvals.ApprovalCard.donTFill")}</TextButton>
    : (approval.tpl === 'approval.plan_sites' || approval.tpl === 'approval.rule_change') && ch('allow_task')
      ? <TextButton disabled={disabled || held} data-choice="allow_task" data-testid="plan-sites-all" onClick={() => answer('allow_task')}>{busy === 'allow_task' ? tr("report.sending") : tr("pn.approvals.ApprovalCard.siteAllChat")}</TextButton>
      : scoped
        ? <TextButton icon="clock" aria-label={`${tr('pn.ac.forHowLong')} ${scopeWords[scopeNow]}`} aria-expanded={false} aria-haspopup="menu" data-testid="scope-open" disabled={disabled} onClick={e => toggleView('scope', e)}><span className="ac-scopelabel">{scopeWords[scopeNow]}<Icon name="down" size={14} /></span></TextButton>
        : pageInFoot ? null : <span />
  return (
    <AskCard {...common} origin={origin} title={headline} beside={<>{queueBeside}{timeBeside}</>} line={lineText} tone={allowKind === 'delete' ? 'danger' : 'plain'}
      keys={<>{blockMain || allowKind === 'delete' || !allowKey ? <>{blockKey}{allowKey}</> : <>{blockKey}{allowKey}</>}</>}
      foot={<>{footLeft}{pageInFoot && <TextButton data-testid="approval-show-page" onClick={showPage}>{tr("pn.approvals.Frame.showThePage")}</TextButton>}<TextButton data-testid="approval-details-toggle" aria-haspopup="menu" aria-expanded={false} onClick={e => toggleView('why', e)}>{tr('pn.ac.whyAsked')}</TextButton>{escArmed && <span className="ac-esc-hint" role="status" data-testid="esc-hint">{tr("pn.chat.Composer.pressEscAgainToStop")}</span>}{stopKey}</>}>
      {detail}
    </AskCard>
  )
}

/** S2: after a question expired nothing was done; one click asks Acira to try that step again in the same chat (a new, fresh question).
 *  B2: the sentence is FIXED. It goes into the chat as the person's own message, so it holds nothing a page or the model wrote (a card's title can hold a button's label, a file name or the
 *  host of a request the page made: sent as the person's words, a host would count as one the person named). The expired step is the one just above in the chat. */
export const ASK_AGAIN_TEXT = (): string => tr("pn.approvals.ApprovalCard.pleaseTryThatAgainI", { title: tr("pn.run.WorkLog.thisStep") })

function AskAgain({ approval }: { approval: ApprovalView }) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')
  const p = approval.request.principal
  const chatId = p && p.kind === 'agent' ? p.chatId : undefined
  if (!chatId) return <span> {tr("pn.approvals.ApprovalCard.nothingWasDone2")}</span>
  const send = async () => {
    setState('sending')
    try {
      await ipc().invoke('send', { chatId, text: ASK_AGAIN_TEXT() })
      setState('sent')
    } catch {
      setState('failed')
    }
  }
  return (
    <span className="ap-record__again"> {trRich("pn.approvals.ApprovalCard.nothingWasDone", { button: <button type="button" className="ap-link-btn" data-testid="ask-again" disabled={state === 'sending' || state === 'sent'} onClick={() => void send()}>
        {state === 'sent' ? tr("pn.approvals.ApprovalCard.askedAgain") : state === 'failed' ? tr("pn.approvals.ApprovalCard.couldNotSendTryAgain") : tr("pn.run.RunBlock.askAgain")}
      </button> })}</span>
  )
}

/** The words for what a saved choice does, from what the approval was about: "this button" / "this field", with the control's name. */
function rememberWords(a: ApprovalRequest): { name: string; thing: string; typing: boolean } {
  const typing = targetKindOf(a) === 'field'
  const raw = typeof a.values.label === 'string' ? a.values.label : typeof a.values.name === 'string' ? a.values.name : ''
  const name = stripInvisible(raw).slice(0, 60)
  return { name, typing, thing: name ? `${typing ? 'the field' : ''} “${name}”`.trim() : typing ? 'this field' : 'this button' }
}

/** The collapsed record after an answer: "Allowed once . Place an order . answered on this computer 2:14 PM". One row per decision (APQ-6 / APQ-12). */
export function AnsweredRecord({ approval }: { approval: ApprovalView }) {
  const r = renderApproval(approval.request)
  const res = approval.resolved
  const [undone, setUndone] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  const denied = !res || ['deny', 'deny_note', 'ask_element', 'never_element', 'cancelled_by_stop', 'expired', 'stale'].includes(res.choice)
  const site = r.site || hostOf(approval.request.origin)
  const at = res ? ` · ${res.via === 'panel' || res.via === 'tab' ? '' : `${answeredVia(res.via)} `}${clock12(res.at)}` : ''
  const pageClosed = res?.choice === 'withdrawn' && res.via === 'tab'
  const saved = res && (res.via === 'panel' || res.via === 'phone') && (res.choice === 'ask_element' || res.choice === 'never_element' || res.choice === 'always_site') ? res.choice : undefined
  const undo = async () => {
    if (!saved) return
    setUndone('busy')
    try { setUndone((await undoApprovalRule(approval.request, saved)) ? 'done' : 'failed') } catch { setUndone('failed') }
  }
  let body: ReactNode
  if (saved) {
    const w = rememberWords(approval.request)
    const sentence = undone === 'done'
      ? `Undone: ${saved === 'ask_element' ? tr("pn.approvals.ApprovalCard.aciraWillNotAskEvery", { thing: w.thing }) : saved === 'never_element' ? `${w.thing} is no longer blocked` : `${alwaysLabel(site, approval.request.actionClass)} is no longer saved`}`
      : saved === 'ask_element' ? tr("pn.approvals.ApprovalCard.youSaidNotNowAcira", { thing: w.typing ? `typing in ${w.thing}` : w.thing })
        : saved === 'never_element' ? tr("pn.approvals.ApprovalCard.ruleAddedNever", { click: w.typing ? 'type in' : 'click', thing: w.thing, site: site ? ` on ${site}` : '' })
          : tr("pn.approvals.ApprovalCard.ruleAdded", { allow: alwaysLabel(site, approval.request.actionClass).replace(/^Always allow/, 'always allow') })
    body = <>{sentence}{at}{undone !== 'done' && <span className="ap-record__undo"> · <button type="button" className="ap-link-btn" data-testid="undo-rule" disabled={undone === 'busy'} onClick={() => void undo()}>{undone === 'failed' ? tr("pn.approvals.ApprovalCard.couldNotUndoTryAgain") : tr("toast.undo")}</button></span>}</>
  } else if (res && (res.via === 'panel' || res.via === 'phone')) {
    const said = res.choice === 'deny_note' ? denyNoteOf(approval.request.id) : undefined
    body = <>{trRich("pn.approvals.ApprovalCard.you", { value: CHOICE_LABEL[res.choice].charAt(0).toLowerCase() + CHOICE_LABEL[res.choice].slice(1), title: r.title, at: at, null: said ? <span className="ap-record__note"> {trRich("pn.approvals.ApprovalCard.youToldAcira", { span: <span dir="auto">“{said}”</span> })}</span> : null })}</>
  } else {
    body = <><strong>{pageClosed ? tr("pn.approvals.pageClosedNothingDone") : res ? CHOICE_LABEL[res.choice] : tr("pn.approvals.ApprovalCard.waitingForYourDecision")}</strong>{' · '}{r.title}{at}</>
  }
  return (
    <p className="ap-record" data-tone={denied ? 'denied' : res?.choice === 'withdrawn' ? 'neutral' : 'ok'} data-approval-record={approval.request.id}>
      {body}
      {res?.choice === 'expired' ? <AskAgain approval={approval} /> : null}
    </p>
  )
}

