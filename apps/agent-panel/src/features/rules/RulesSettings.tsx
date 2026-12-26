// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Rules: General | Websites | Elements. A row is its scope, a plain action label, an inline segmented
// Allow | Ask | Block (lock + reason on locked rows), the source, and when it last fired. Edits are live with an Undo toast
// (no drafts). Per-rule revision history with Revert, "Reset to defaults", and "Pick an element on a page" (the in-page
// picker runs in main; the result becomes an Element rule only when the person confirms it here).
import { HowItWorks } from '../../settings/HowItWorks'
import type { ActionClass, Decision } from '@contracts'
import { Check, ChevronDown, Clock, Lock, Trash2 } from '@/ui/icons'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { SiteContentRows } from './SiteContent'
import { LearnedRows } from './Learned'
import { deleteRule, pickElement, resetRules, revertRule, ruleRevisions, toastUndo, upsertRule } from './api'
import {
  allowedDecisions,
  allowOnlyOf,
  classLabel,
  DECISION_WORD,
  DECISIONS,
  decisionLabel,
  decisionsForRule,
  elementLabel,
  formatMinor,
  GENERAL_TAB_CLASSES,
  hostOf,
  lastAskedWords,
  unusedDays,
  lockedReasonFor,
  onlyWords,
  type PickedElement,
  matcherForPick,
  pickIsIdentifiable,
  type RuleDefaultInfo,
  type RuleInput,
  type RuleRevisionInfo,
  ruleWarning,
  scopeLabel,
  sourceLabel,
  type StoredRule,
  timeAgo,
  toRuleInput,
} from './model'
import { tr, trRich, useTr } from '../../ui/tr'
import { groupOf, GROUPS } from './planModel'
import { Glide } from '../../ui/motion/Glide'
import { usePresence } from '../../ui/usePresence'
import { pickSide } from '../../ui/pickSide'
import { clearShieldTarget, offerShieldTarget, useApp } from '../../state/app'
import { AddRule } from './AddRule'
import { type DraftFx, RuleDraft, UNKNOWN_EFFECT_WAIT } from './RuleDraft'
import type { EffectRule } from './RuleEffect'
import { REVIEW_HOW, ReviewSettings } from './ReviewSettings'
import { useRulesData } from './useRules'
import './rules.css'
import { ManagedRows } from '../enterprise/ManagedRows'
import { plainError } from '../../approvals/plainError'

type Tab = 'general' | 'websites' | 'elements'
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'general', label: tr("pn.rules.RulesSettings.general") },
  { id: 'websites', label: tr("pn.rules.RulesSettings.websites") },
  { id: 'elements', label: tr("pn.rules.RulesSettings.elements") },
]

const errMessage = (e: unknown, fallback: string): string => plainError(e, fallback)

/** 90 r1 review: a rule's decision is a compact menu button showing the value (Allow fg-2, Ask accent ink, Block ink +
 *  lock) that opens its choices as a radio group in the browser's panel material. The radios stay in the DOM while the
 *  menu is closed (hidden by CSS), so assistive tech, tests and journeys keep reading and setting them. */
export function Segmented({ value, options, label, locked, lockedReason, onPick }: { value: Decision; options: readonly Decision[]; label: string; locked?: boolean; lockedReason?: string; /** the click that chose it comes along: a control that changes what Acira may do acts only on a real one (ui/trusted.ts) */ onPick: (d: Decision, event: MouseEvent<HTMLButtonElement>) => void }) {
  const [open, setOpen] = useState(false)
  // the choices open above the row where they do not fit under it: the page ends at the bar of unsaved changes while that is there
  const [side, setSide] = useState<'up' | 'down'>('down')
  const press = (trigger: HTMLElement) => {
    const floor = document.querySelector('.rl-unsaved-bar:not([data-closing])')?.getBoundingClientRect().top ?? document.documentElement.clientHeight
    if (!open) setSide(pickSide(trigger.getBoundingClientRect(), floor, options.length))
    setOpen(!open)
  }
  const word = (d: Decision) => (locked && d === 'ask' ? tr("downloads.askEachTime") : DECISION_WORD[d])
  return (
    <div className="rl-menu" data-open={open || undefined} data-side={side} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false) }} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }}>
      <button type="button" className="rl-menu__trigger" data-decision={value} aria-haspopup="true" aria-expanded={open} aria-label={`${label}: ${word(value)}`} onClick={(e) => press(e.currentTarget)}>
        {/* as on the panel's rules card: a floor shows its 12px lock before the plain value word */}
        {locked && <span className="rl-item__lock" title={lockedReason || 'Acira always asks for this; it cannot be changed.'}><Lock size={12} aria-hidden /></span>}
        <span>{DECISION_WORD[value]}</span><ChevronDown size={12} className="rl-menu__chev" />
      </button>
      <div className="rl-menu__list acira-panel" role="radiogroup" aria-label={label}>
        {options.map((d) => (
          <button key={d} type="button" role="radio" className="acira-menu-row" aria-checked={value === d} data-active={value === d || undefined} onClick={(e) => { setOpen(false); if (value !== d) onPick(d, e) }}>
            <span />
            <span className="acira-menu-title">{word(d)}</span>
            {value === d ? <Check size={16} className="acira-menu-check" /> : <span />}
          </button>
        ))}
      </div>
    </div>
  )
}

/** The column of the three words is as wide as the longest of them, in every row of every group, so the words stand in one straight line and do not shift when one is chosen (a CJK letter is two wide). */
const WORD_COLUMN = `${Math.max(...DECISIONS.map((d) => [...DECISION_WORD[d]].reduce((n, c) => n + (/[\u1100-\uffdc]/.test(c) ? 2 : 1), 0)))}ch`

/** One change is saved in its own row (Cancel, Save rule). From the second on, the bar offers to save or drop them all. */
const BAR_FROM = 2
/** The bar's way in and its way out, the same played back (rules.css, rl-bar-in and rl-bar-out). */
const BAR_MS = 240
/** How far over the foot of the page the bar stands (rules.css, .ap-settings__over: bottom). */
export const BAR_FOOT = 16
/** Where it stands over the foot of the page (rules.css, .ap-settings__over), and the room a focused control keeps to it. */
const BAR_UP = 16, CLEAR = 12

function UnsavedBar({ count, loosens, waiting, onDiscard, onSave }: { count: number; loosens: boolean; waiting: boolean; onDiscard: () => void; onSave: () => void }) {
  const tr = useTr()
  const show = count >= BAR_FROM
  const { mounted, closing } = usePresence(show, BAR_MS)
  // while it leaves it keeps the words it had
  const last = useRef({ count, loosens })
  if (show) last.current = { count, loosens }
  // The bar has a strip of its own: while it is there the page's list ends above it (rules.css reads the room from <html>), so no word lies under it and on glass it is glass, not a slab in one
  // colour. The room is the bar's own height (it wraps to two lines in a narrow page) and the 16 px it stands over the foot; without the mark the bar keeps its solid plate.
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = bar.current, root = document.documentElement
    if (!el) return
    // while it leaves, the room goes back to nothing with it (rules.css moves it on the bar's own time and curve; the mark says which way), and the mark itself goes only when the bar is gone
    const room = () => { root.style.setProperty('--rl-bar-room', closing ? '0px' : `${Math.ceil(el.offsetHeight) + BAR_FOOT}px`); root.setAttribute('data-rl-bar', closing ? 'out' : '') }
    room()
    const watch = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(room) : undefined
    watch?.observe(el)
    return () => { watch?.disconnect(); root.style.removeProperty('--rl-bar-room'); root.removeAttribute('data-rl-bar') }
  }, [mounted, closing])
  if (!mounted) return null
  const press = (fn: () => void) => () => { if (!closing) fn() }
  return (
    <div ref={bar} className="rl-unsaved-bar" data-testid="rules-unsaved-bar" data-closing={closing || undefined}>
      <span role="status">{tr("pn.rules.RulesSettings.changesNotSaved", { n: last.current.count })}</span>
      <div className="rl-unsaved-bar__keys">
        <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={press(onDiscard)}>{tr("pn.rules.RulesSettings.discardChanges")}</button>
        <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary ap-btn--sm" disabled={waiting} aria-busy={waiting || undefined} onClick={press(onSave)}>{last.current.loosens ? tr('rl.draft.saveAnyway') : tr("pn.rules.RulesSettings.saveChanges")}</button>
      </div>
    </div>
  )
}

export function RulesSettings() {
  const t = useTr()
  const { rules, defaults, loaded, error, refresh, unavailable } = useRulesData() // CUT4: unavailable = the cut panel has no delivered default rows
  const [tab, setTab] = useState<Tab>('general')
  const [query, setQuery] = useState('')
  const [history, setHistory] = useState<string | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const [picked, setPicked] = useState<PickedElement | undefined>()
  const [picking, setPicking] = useState(false)
  useEffect(() => { if (picked) setTab('elements') }, [picked])
  const [adding, setAdding] = useState(false)
  // R101 UI-5: a change to an existing rule is a draft until Save: "Effect on past actions" is shown first (never blocks Save; a loosening rule says "Save anyway")
  // GUARD RULES1: every changed row is its own draft (a second change never drops the first); none is in force until saved, and the page says so (row marker, the bar, the leave guard)
  type DraftEntry = { key: string; decision: Decision; /** what is in force until it is saved: a General row stays in its group that long */ from?: Decision; rule: EffectRule; save: () => Promise<void> }
  const [drafts, setDrafts] = useState<Record<string, DraftEntry>>({})
  const putDraft = (d: DraftEntry) => setDrafts((cur) => ({ ...cur, [d.key]: d }))
  const dropDraft = (key: string) => setDrafts((cur) => { if (!(key in cur)) return cur; const { [key]: _gone, ...rest } = cur; return rest })
  const draftCount = Object.keys(drafts).length
  // RULES10: what each unsaved change's effect check says (reported by its own draft); the bar's Save follows the same rule as the row's: nothing that loosens is saved by a press made before its warning was shown
  const [fxs, setFxs] = useState<Record<string, DraftFx>>({})
  const reportFx = (key: string, s: DraftFx) => setFxs((cur) => (cur[key]?.known === s.known && cur[key]?.loosens === s.loosens ? cur : { ...cur, [key]: s }))
  const liveFx = Object.keys(drafts).map((k) => fxs[k] ?? { known: false, loosens: false })
  const [barWaiting, setBarWaiting] = useState(false)
  const [barTimedOut, setBarTimedOut] = useState(false) // RULES11: a check that never comes back is unknown = may loosen, after the same bound as the row's
  const barPending = liveFx.some((s) => !s.known)
  const barUnknown = barPending && !barTimedOut
  const barLoosens = liveFx.some((s) => s.loosens) || (barPending && barTimedOut)
  useEffect(() => {
    if (!barPending) { setBarTimedOut(false); return }
    if (!barWaiting) return
    const id = window.setTimeout(() => setBarTimedOut(true), UNKNOWN_EFFECT_WAIT.ms)
    return () => window.clearTimeout(id)
  }, [barPending, barWaiting])
  const barShown = draftCount >= BAR_FROM
  useEffect(() => {
    if (!barShown) { setBarWaiting(false); return } // the bar is gone (one change left, or none): its waiting press goes with it
    if (!barWaiting || barUnknown) return
    setBarWaiting(false)
    if (!barLoosens) void saveAll() // a loosening batch is held whole: the bar now reads Save anyway and the second press saves it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [barShown, barWaiting, barUnknown, barLoosens])
  // the bar lies over the foot of the page (the Settings frame's own place for it), so it never moves a row under the pointer and never covers the title
  const [over, setOver] = useState<Element | null>(null)
  const findOver = useCallback((node: HTMLDivElement | null) => { if (node) setOver(node.closest('.ap-settings__frame')?.querySelector('.ap-settings__over') ?? null) }, [])
  // a control reached with the keyboard comes clear of the bar. The scroller's scroll-padding does that only for one that was out of view: Chromium leaves a control where it is when it is in view behind the bar.
  useEffect(() => {
    const page = over?.parentElement?.querySelector('.bs-main')
    if (!page || !barShown) return
    const clear = (e: Event) => {
      const at = e.target as Element, bar = over?.querySelector('.rl-unsaved-bar')
      if (!bar || !at.matches(':focus-visible')) return
      const under = at.getBoundingClientRect().bottom + CLEAR - (document.documentElement.clientHeight - BAR_UP - bar.clientHeight)
      if (under > 0) page.scrollTop += under
    }
    page.addEventListener('focusin', clear)
    return () => page.removeEventListener('focusin', clear)
  }, [over, barShown])
  useEffect(() => {
    if (draftCount === 0) return
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [draftCount])
  const q = query.trim().toLowerCase()

  // RU-1: an element picked through the browser's shield menu arrives here prefilled, exactly like one picked from this page.
  const shieldTarget = useApp((s) => s.shieldTarget)
  useEffect(() => {
    if (!shieldTarget) return
    setPicked({ origin: shieldTarget.origin, role: shieldTarget.role, name: shieldTarget.name, ...(shieldTarget.urlPath ? { urlPath: shieldTarget.urlPath } : {}), ...(shieldTarget.attrs ? { attrs: shieldTarget.attrs } : {}), ...(shieldTarget.identifiable === false ? { identifiable: false } : {}) })
    setTab('elements')
    clearShieldTarget()
  }, [shieldTarget])

  const run = async (fn: () => Promise<void>) => {
    setProblem(undefined)
    try {
      await fn()
    } catch (e) {
      setProblem(errMessage(e, tr("pn.rules.RuleChangeCard.couldNotChangeThatRule")))
    }
  }

  const general = useMemo(() => {
    const byClass = new Map<string, StoredRule>()
    for (const r of rules) if (r.scope === 'general' && !r.profileId && r.actionClass !== '*') byClass.set(r.actionClass, r)
    return GENERAL_TAB_CLASSES.map((c) => defaults.find((d) => d.actionClass === c)).filter((d): d is RuleDefaultInfo => Boolean(d)).map((info) => ({ info, saved: byClass.get(info.actionClass) }))
  }, [rules, defaults])
  const limits = rules.filter((r) => !!allowOnlyOf(r))
  const websites = rules.filter((r) => r.scope === 'website')
  const elements = rules.filter((r) => r.scope === 'element')

  const matches = (text: string) => !q || text.toLowerCase().includes(q)

  /** The row's name in the person's language: main delivers the rows with the core's English label. */
  const nameOf = (info: RuleDefaultInfo): string => classLabel(info.actionClass, defaults)
  const applyGeneral = (info: RuleDefaultInfo, saved: StoredRule | undefined, d: Decision) =>
    run(async () => {
      if (d === info.ask_first) {
        // back to the shipped default: remove the saved row
        if (saved) {
          const out = await deleteRule(saved.id)
          toastUndo(`${nameOf(info)}: ${decisionLabel(d, info.locked)}`, out.undo, () => void refresh())
        }
      } else {
        const out = await upsertRule({ ...(saved ? { id: saved.id } : {}), scope: 'general', actionClass: info.actionClass, decision: d })
        toastUndo(`${nameOf(info)}: ${decisionLabel(d, info.locked)}`, out.undo, () => void refresh())
      }
      await refresh()
    })

  const applySaved = (rule: StoredRule, decision: Decision) =>
    run(async () => {
      const out = await upsertRule(toRuleInput(rule, { decision }))
      toastUndo(tr("al.d.ruleChanged"), out.undo, () => void refresh())
      await refresh()
    })

  /** A different decision for a General row: a draft with its effect on past actions; the same as now clears it. */
  const setGeneral = (info: RuleDefaultInfo, saved: StoredRule | undefined, d: Decision) => {
    const key = `g:${info.actionClass}`
    if (d === (saved?.decision ?? info.ask_first)) { dropDraft(key); return }
    putDraft({ key, decision: d, from: saved?.decision ?? info.ask_first, rule: { ...(saved ? { id: saved.id } : {}), scope: 'general', actionClass: info.actionClass, decision: d }, save: () => applyGeneral(info, saved, d) })
  }
  /** The same for a saved website or element rule. */
  const changeSaved = (rule: StoredRule, decision: Decision) => {
    const key = `r:${rule.id}`
    if (decision === rule.decision) { dropDraft(key); return }
    const pathPrefix = (rule as { pathPrefix?: string }).pathPrefix
    putDraft({ key, decision, rule: { ...(toRuleInput(rule, { decision }) as EffectRule), ...(pathPrefix ? { pathPrefix } : {}) }, save: () => applySaved(rule, decision) })
  }
  const saveDraft = async (key: string) => {
    const d = drafts[key]
    if (!d) return
    await d.save()
    setDrafts((cur) => { if (cur[key] !== d) return cur; const { [key]: _gone, ...rest } = cur; return rest })
  }
  /** the bar's Save: every changed row, one after the other, each as its own deliberate save */
  const saveAll = async () => { for (const key of Object.keys(drafts)) await saveDraft(key) }

  const removeSaved = (rule: StoredRule) =>
    run(async () => {
      const out = await deleteRule(rule.id)
      toastUndo(tr("pn.rules.RulesSettings.ruleRemoved"), out.undo, () => void refresh())
      if (history === rule.id) setHistory(undefined)
      await refresh()
    })

  const reset = () =>
    run(async () => {
      const out = await resetRules('general')
      toastUndo(out.removed ? tr("pn.rules.RulesSettings.backToAciraSDefaults") : tr("pn.rules.RulesSettings.alreadyUsingAciraSDefaults"), out.removed ? out.undo : undefined, () => void refresh())
      await refresh()
    })

  const startPick = () =>
    run(async () => {
      setPicking(true)
      try {
        const el = await pickElement()
        // handed over like a pick from the Shields menu: the pick runs on a page tab, and when Settings comes back this page is drawn again, so the result waits in the app state and is shown wherever Rules is
        if (el) offerShieldTarget(el)
      } finally {
        setPicking(false)
      }
    })

  const saveElementRule = (decision: 'ask' | 'block') =>
    run(async () => {
      if (!picked) return
      // S2 (RU-2): never a role-wide rule; the page's name is glob-escaped; stable attributes go along so a relabel still matches
      if (!pickIsIdentifiable(picked)) return
      const input: RuleInput = {
        scope: 'element',
        element: matcherForPick(picked),
        actionClass: '*',
        decision,
      }
      const out = await upsertRule(input)
      setPicked(undefined)
      toastUndo(decision === 'block' ? tr("pn.rules.RulesSettings.aciraWillNeverClickThis") : tr("pn.rules.RulesSettings.aciraWillAskBeforeThis"), out.undo, () => void refresh())
      await refresh()
    })

  const addWebsite = (input: RuleInput) =>
    run(async () => {
      const out = await upsertRule(input)
      setAdding(false)
      toastUndo(tr("pn.rules.RulesSettings.websiteRuleAdded"), out.undo, () => void refresh())
      await refresh()
    })

  // three groups, the words of a chat's rules (Will do without asking / Will ask you first / Won't do): a row stands with what is in force, and changes its place when the change is saved
  const inForce = (info: RuleDefaultInfo, saved: StoredRule | undefined): Decision => drafts[`g:${info.actionClass}`]?.from ?? saved?.decision ?? info.ask_first
  const groupsNow = general.map(({ info, saved }) => `${info.actionClass}:${groupOf(inForce(info, saved))}`).join(' ')
  const generalRow = ({ info, saved }: { info: RuleDefaultInfo; saved: StoredRule | undefined }) => {
    const key = `g:${info.actionClass}`
    const value: Decision = drafts[key]?.decision ?? (saved?.decision ?? info.ask_first)
    const label = nameOf(info)
    return (
      <li key={info.actionClass} className="rl-item" data-glide={info.actionClass} data-testid="general-row" data-class={info.actionClass} data-locked={info.locked || undefined}>
        <div className="rl-item__top">
          <span className="rl-item__name">{label}</span>
          {drafts[key] && <span className="rl-item__unsaved" data-testid="rule-unsaved">{tr("pn.rules.RulesSettings.notSavedYet")}</span>}
        </div>
        <Segmented value={value} options={allowedDecisions(info)} locked={info.locked} lockedReason={info.locked ? lockedReasonFor(info.actionClass, info.ask_first) : undefined} label={tr("pn.rules.RuleRow.decisionFor", { label: label })} onPick={(d) => void setGeneral(info, saved, d)} />
        {/* a sub only when the person changed it (90 r1 review); the locked reason is the lock's tooltip */}
        {saved && (
          <p className="rl-item__sub ap-muted">
            {sourceLabel(saved)} · {lastAskedWords(saved.lastTriggeredAt)}
            {unusedDays(saved) !== undefined && <span data-testid="rule-unused"> · {t('rl.unused', { n: unusedDays(saved)! })}</span>}
          </p>
        )}
        {drafts[key] && <RuleDraft rule={drafts[key].rule} quiet={barShown} onFx={(s) => reportFx(key, s)} onCancel={() => dropDraft(key)} onSave={() => void saveDraft(key)} />}
      </li>
    )
  }

  const bar = (
    <UnsavedBar
      count={draftCount}
      loosens={barLoosens}
      waiting={barWaiting}
      onDiscard={() => { setBarWaiting(false); setDrafts({}) }}
      onSave={() => { if (barUnknown) { setBarWaiting(true); return } void saveAll() }}
    />
  )

  return (
    <div className="rl-settings" data-testid="rules-settings" ref={findOver}>
      <ManagedRows />
      {over ? createPortal(bar, over) : bar}
      <HowItWorks>
      <p className="ap-muted">{tr("pn.rules.RulesSettings.blockBeatsAskAndAsk")}</p>
      {REVIEW_HOW.map((text) => <p key={text} className="ap-muted">{text}</p>)}
      </HowItWorks>
      <div className="rl-tabs" role="tablist" aria-label={tr("pn.rules.RulesSettings.ruleTypes")}>
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`rl-tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`rl-panel-${t.id}`} data-active={tab === t.id || undefined} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id !== 'general' && (t.id === 'websites' ? websites.length : elements.length) > 0 && <span className="rl-count">{t.id === 'websites' ? websites.length : elements.length}</span>}
          </button>
        ))}
      </div>
      <input className="ap-input rl-search" type="search" placeholder={tr("pn.rules.RulesSettings.searchRules")} aria-label={tr("pn.rules.RulesSettings.searchRules")} value={query} onChange={(e) => setQuery(e.target.value)} />
      {(problem || error) && <p className="rl-error" role="alert">{problem ?? error}</p>}

      {tab === 'general' && (
        <div role="tabpanel" id="rl-panel-general" aria-labelledby="rl-tab-general">
          {/* R101 W-RULES C: a saved site allow-list ("only use wikipedia.org") is a General Block on everything except those sites; it has no row among the kinds of action, so it is listed first, in its own words */}
          {limits.length > 0 && (
            <ul className="rl-list" aria-label={tr("pn.rules.RulesSettings.siteLimits")} data-testid="site-limits">
              {limits.map((r) => (
                <SavedRuleItem key={r.id} rule={r} defaults={defaults} draft={undefined} onCancelDraft={() => undefined} onSaveDraft={() => undefined} historyOpen={history === r.id} onToggleHistory={() => setHistory(history === r.id ? undefined : r.id)} onChange={(d) => void changeSaved(r, d)} onRemove={() => void removeSaved(r)} onReverted={() => void refresh()} onError={setProblem} />
              ))}
            </ul>
          )}
          {loaded && unavailable && <p className="ap-muted rs-none" data-testid="defaults-unavailable">{t('pn.guard.defaultsOffline')}</p> /* CUT4 */}
          <Glide className="rl-groups" watch={groupsNow} style={{ ['--rl-word' as string]: WORD_COLUMN }}>
            {GROUPS.map((group) => {
              const rows = general.filter(({ info, saved }) => groupOf(inForce(info, saved)) === group && matches(`${nameOf(info)} ${info.actionClass}`))
              return rows.length > 0 && (
                <section key={group} className="rl-group" data-testid={`rules-${group}`} aria-labelledby={`rl-group-${group}`}>
                  <h3 id={`rl-group-${group}`} className="rl-group__head" data-glide={`head-${group}`}>{t(`rs.group.${group}`)} <span className="rl-count">{rows.length}</span></h3>
                  <ul className="rl-list">{rows.map(generalRow)}</ul>
                </section>
              )
            })}
          </Glide>
          <button type="button" className="ap-btn acira-button acira-button-secondary rl-reset" onClick={() => void reset()}>{tr("pn.rules.RulesSettings.resetToDefaults")}</button>
        </div>
      )}

      {tab === 'websites' && (
        <div role="tabpanel" id="rl-panel-websites" aria-labelledby="rl-tab-websites">
          <ul className="rl-list">
            {websites
              .filter((r) => matches(`${scopeLabel(r)} ${classLabel(r.actionClass, defaults)} ${r.tool ?? ''}`))
              .map((r) => (
                <SavedRuleItem key={r.id} rule={r} defaults={defaults} draft={drafts[`r:${r.id}`]} quiet={barShown} onFx={(s) => reportFx(`r:${r.id}`, s)} onCancelDraft={() => dropDraft(`r:${r.id}`)} onSaveDraft={() => void saveDraft(`r:${r.id}`)} historyOpen={history === r.id} onToggleHistory={() => setHistory(history === r.id ? undefined : r.id)} onChange={(d) => void changeSaved(r, d)} onRemove={() => void removeSaved(r)} onReverted={() => void refresh()} onError={setProblem} />
              ))}
          </ul>
          {loaded && websites.length === 0 && <p className="rl-empty ap-muted">{tr("pn.rules.RulesSettings.noWebsiteRulesYetThey")}</p>}
          {adding ? (
            <AddRule defaults={defaults} rules={rules} onCancel={() => setAdding(false)} onSaveList={(input) => void addWebsite(input)} onSaved={() => { setAdding(false); void refresh() }} />
          ) : (
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => setAdding(true)}>
              {tr("bt.addRule")}
            </button>
          )}
        </div>
      )}

      {tab === 'elements' && (
        <div role="tabpanel" id="rl-panel-elements" aria-labelledby="rl-tab-elements">
          <div className="rl-actions">
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={picking} onClick={() => void startPick()}>
              {picking ? tr("pn.rules.RulesSettings.pickOnThePage") : tr("pn.rules.RulesSettings.pickAnElementOnA")}
            </button>
          </div>
          {picked && (
            <section className="rl-pick" aria-label={tr("pn.rules.RulesSettings.pickedElement")} data-testid="picked-element">
              <p>
                <strong>{elementLabel({ origin: picked.origin, role: picked.role, namePattern: picked.name })}</strong> <span className="ap-muted">on {hostOf(picked.origin)}</span>
              </p>
              {pickIsIdentifiable(picked) ? (
                <div className="ap-row">
                  <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => void saveElementRule('ask')}>{tr("pn.rules.RulesSettings.alwaysAskBeforeThis")}</button>
                  <button type="button" className="ap-btn acira-button acira-button-danger ap-btn--sm ap-btn--danger" onClick={() => void saveElementRule('block')}>{tr("pn.rules.RulesSettings.neverLetAciraClickThis")}</button>
                  <button type="button" className="ap-link-btn" onClick={() => setPicked(undefined)}>{tr("dialog.cancel")}</button>
                </div>
              ) : (
                <div className="ap-row">
                  {/* S2 (RU-2): an icon-only element with nothing stable would turn into a rule for every element of its kind */}
                  <p className="rl-error" role="alert" data-testid="pick-unidentifiable">{trRich("pn.rules.RulesSettings.thisElementHasNoLabel", { element: picked.role || 'element', origin: hostOf(picked.origin) })}</p>
                  <button type="button" className="ap-link-btn" onClick={() => setPicked(undefined)}>{tr("dialog.cancel")}</button>
                </div>
              )}
            </section>
          )}
          <ul className="rl-list">
            {elements
              .filter((r) => matches(`${elementLabel(r.element)} ${scopeLabel(r)}`))
              .map((r) => (
                <SavedRuleItem key={r.id} rule={r} defaults={defaults} draft={drafts[`r:${r.id}`]} quiet={barShown} onFx={(s) => reportFx(`r:${r.id}`, s)} onCancelDraft={() => dropDraft(`r:${r.id}`)} onSaveDraft={() => void saveDraft(`r:${r.id}`)} historyOpen={history === r.id} onToggleHistory={() => setHistory(history === r.id ? undefined : r.id)} onChange={(d) => void changeSaved(r, d)} onRemove={() => void removeSaved(r)} onReverted={() => void refresh()} onError={setProblem} />
              ))}
          </ul>
          {loaded && elements.length === 0 && !picked && <p className="rl-empty ap-muted">{tr("pn.rules.RulesSettings.noElementRulesYetUse")}</p>}
        </div>
      )}
      {/* R101 W-GAPS-B2: where page content goes, per site (the answers of the question "Let <model> read pages from <site>?"), removable */}
      <SiteContentRows />
      {/* R101 LEARN: what Acira learned from the person's answers (Forget one / all, the switch) */}
      <LearnedRows />
      {/* the rules come first; the two options about how Acira asks come after them (UX pass FC, U3-22) */}
      <ReviewSettings />
    </div>
  )
}

function SavedRuleItem({ rule, defaults, draft, quiet, onCancelDraft, onSaveDraft, onFx, historyOpen, onToggleHistory, onChange, onRemove, onReverted, onError }: {
  rule: StoredRule
  onFx?: (s: DraftFx) => void
  /** the bar carries the page's one solid key: this row's Save is a quiet one */
  quiet?: boolean
  defaults: readonly RuleDefaultInfo[]
  /** The change being reviewed (its decision shows in the menu, its effect on past actions under the row). */
  draft?: { decision: Decision; rule: EffectRule }
  onCancelDraft: () => void
  onSaveDraft: () => void
  historyOpen: boolean
  onToggleHistory: () => void
  onChange: (d: Decision) => void
  onRemove: () => void
  onReverted: () => void
  onError: (m: string | undefined) => void
}) {
  const t = useTr()
  // S2: a read-only site is its own state (read, scroll and navigate; every change asks), not an Allow / Ask / Block choice
  const readOnly = (rule as { readOnly?: boolean }).readOnly === true
  const only = allowOnlyOf(rule)
  const label = only ? onlyWords(only) : readOnly ? tr("rl.f.readOnly") : rule.scope === 'element' ? elementLabel(rule.element) : classLabel(rule.actionClass, defaults) + (rule.tool ? ` (${rule.tool})` : '')
  const warning = ruleWarning(rule)
  const options = rule.scope === 'element' ? DECISIONS : decisionsForRule(rule, defaults)
  return (
    <li className="rl-item" data-testid="saved-rule-row" data-rule-id={rule.id}>
      <div className="rl-item__top">
        <span className="rl-item__name">{label}</span>
        {draft && <span className="rl-item__unsaved" data-testid="rule-unsaved">{tr("pn.rules.RulesSettings.notSavedYet")}</span>}
        {only ? <span className="rl-item__scope ap-muted" /> : <span className="rl-item__scope ap-muted">{scopeLabel(rule)}</span>}
        <button type="button" className="ap-icon-btn" aria-label={tr("pn.rules.RulesSettings.history", { label: label })} title={tr("pn.rules.RulesSettings.historyOfThisRule")} aria-expanded={historyOpen} onClick={onToggleHistory}>
          <Clock size={12} />
        </button>
        <button type="button" className="ap-icon-btn" aria-label={tr("pn.rules.RulesSettings.removeRule", { label: label })} title={tr("pn.rules.RulesSettings.removeThisRule")} onClick={onRemove}>
          <Trash2 size={12} />
        </button>
      </div>
      {only ? null : readOnly ? (
        <p className="rl-item__sub" data-testid="read-only-site">{tr("pn.rules.RulesSettings.readOnlyAciraCanRead")}</p>
      ) : (
        <Segmented value={draft?.decision ?? rule.decision} options={options} label={tr("pn.rules.RuleRow.decisionFor", { label: label })} onPick={onChange} />
      )}
      {warning && <p className="rl-warning" role="note">{warning}</p>}
      <p className="rl-item__sub ap-muted">
        {sourceLabel(rule)} · {lastAskedWords(rule.lastTriggeredAt)}
        {unusedDays(rule) !== undefined && <span data-testid="rule-unused"> · {t('rl.unused', { n: unusedDays(rule)! })}</span>}
      </p>
      {draft && !readOnly && <RuleDraft rule={draft.rule} checkable={rule.scope !== 'element'} quiet={quiet} onFx={onFx} onCancel={onCancelDraft} onSave={onSaveDraft} />}
      {historyOpen && <RevisionDrawer ruleId={rule.id} currentRevision={rule.revision} onReverted={onReverted} onError={onError} />}
    </li>
  )
}

const changeWord = (c: RuleRevisionInfo['change']): string => tr(`rs.rev.${c}`)
const byWord = (b: RuleRevisionInfo['by']): string => tr(`rs.rev.by.${b}`)

function RevisionDrawer({ ruleId, currentRevision, onReverted, onError }: { ruleId: string; currentRevision: number; onReverted: () => void; onError: (m: string | undefined) => void }) {
  const [revs, setRevs] = useState<RuleRevisionInfo[] | undefined>()
  useEffect(() => {
    let alive = true
    setRevs(undefined)
    ruleRevisions(ruleId)
      .then((r) => {
        if (alive) setRevs(r)
      })
      .catch((e) => alive && onError(errMessage(e, tr("pn.rules.RulesSettings.couldNotLoadTheHistory"))))
    return () => {
      alive = false
    }
    // reload when the rule changes (a new revision was written)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ruleId, currentRevision])
  const revert = async (rev: RuleRevisionInfo) => {
    onError(undefined)
    try {
      const out = await revertRule(ruleId, rev.revision)
      toastUndo(tr("pn.rules.RulesSettings.ruleRestored"), out.undo, onReverted)
      onReverted()
    } catch (e) {
      onError(errMessage(e, tr("pn.rules.RulesSettings.couldNotRestoreThatVersion")))
    }
  }
  return (
    <div className="rl-history" role="region" aria-label={tr("pn.rules.RulesSettings.revisionHistory")} data-testid="revision-drawer">
      {!revs && <p className="ap-muted">{tr("pn.chats.ScheduledList.loading")}</p>}
      {revs?.length === 0 && <p className="ap-muted">{tr("pn.rules.RulesSettings.noEarlierVersions")}</p>}
      <ol>
        {revs?.map((rev) => (
          <li key={rev.id} data-revision={rev.revision}>
            <span>
              {tr("rs.rev.line", { change: changeWord(rev.change), who: byWord(rev.by) })} · {timeAgo(rev.at)}{rev.revision === currentRevision ? tr("pn.rules.RulesSettings.now") : ''}
              {rev.rule && <> · {DECISION_WORD[rev.rule.decision]}{rev.rule.amountCapMinor ? ` up to ${formatMinor(rev.rule.amountCapMinor, (rev.rule as { amountCurrency?: string }).amountCurrency)}` : ''}</>}
            </span>
            {rev.rule && rev.revision !== currentRevision && (
              <button type="button" className="ap-link-btn" onClick={() => void revert(rev)}>
                {tr("pn.rules.RulesSettings.restoreThisVersion")}
              </button>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}
