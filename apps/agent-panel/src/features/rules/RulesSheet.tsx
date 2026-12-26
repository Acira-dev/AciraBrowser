// SPDX-License-Identifier: AGPL-3.0-only
// The Rules sheet of a chat (R101 W-RULES B, spec 108 M7): a sheet over the chat, opened from the composer's Rules button and the chat's ... menu. Three parts, in this order:
//   This chat          what the task card agreed (sites as chips with remove and an "Add a site" field; the rows in three groups: Will do without asking (folded), Will ask you first, Won't do;
//                      each unlocked row has Allow / Ask / Block), plus the chat's allow-list ("Only these sites: ...") and the sites taken away earlier
//   Always             the saved rules that apply to this chat's sites, editable through the same control, "Open all rules"
//   Never changeable   what can never change (the floors), locked, with why
// Every edit is a draft until Save and shows its effect on past actions first (RuleEffect, the same check as the Rules page); an edit that lets Acira do more says so and Save reads "Save anyway";
// a locked row has no control. Save sends the person's own plan.apply (and rules.upsert / rules.delete for the saved rules, the doors Settings uses): a change that tightens reaches the running task at
// once (its tab on a removed site closes, waiting questions are withdrawn, the model is told once), and the sheet says in plain words what happened, including what the core refused.
// Nothing here decides anything: every change is re-validated by the core, and a synthetic click or key event does nothing (ui/trusted.ts).
import type { Decision, PlanRowView, PlanView } from '@contracts'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import { closeRulesSheet, openSettings, useApp } from '../../state/app'
import { useActiveRun } from '../../state/runs'
import { ChevronRight, Globe, Lock, RotateCcw, X } from '../../ui/icons'
import { ErrorBoundary } from '../../ui/ErrorBoundary'
import { useTr, type MessageId } from '../../ui/tr'
import { realInput } from '../../ui/trusted'
import { useHeadMenu } from '../../ui/stepBack'
import { useSheetFocus } from '../../ui/useSheetFocus'
import { LEAVE_MS, closeInto, openFrom } from '../../ui/topMenu'
import { usePresence } from '../../ui/usePresence'
import { rectOf } from '@browser/features/agent-ui/motion'
import { applyPlan, deleteRule, getPlan, upsertRule } from './api'
import { DECISIONS, decisionsForRule, hostOf, onlyWords, toRuleInput, unusedDays, type StoredRule } from './model'
import {
  decisionWord,
  draftIsEmpty,
  effectRuleOfRow,
  emptyDraft,
  GROUPS,
  groupRows,
  hasPlanChange,
  loosensDraft,
  floorWhy,
  lockedSentence,
  reportWords,
  rowKey,
  rowName,
  siteFromInput,
  siteGroups,
  stagedRows,
  toChange,
  toggle,
  whatOf,
  withRow,
  withSaved,
  type Draft,
  type Group,
  type SaveWords,
} from './planModel'
import { RuleEffect, type EffectRule } from './RuleEffect'
import { Segmented } from './RulesSettings'
import { SiteContentRows } from './SiteContent'
import { LearnedRows } from './Learned'
import { useRulesData } from './useRules'
import './rulesSheet.css'
import '../../ui/dateTimeField.css' // the house's field (.ap-field)
import { Key } from '@browser/features/agent-ui/Parts'

/** How many changed rows are checked against past actions (the sheet stays one sheet; a longer edit is checked for its first rows). */
const MAX_CHECKED = 3

const LOG_LABEL = 'The Rules sheet' // i18n-ignore: the name of this part in the log when it fails, never shown

/** The gate mounted in the panel: the sheet exists while a chat's Rules are open, and while it goes back into the key that opened it. */
export function RulesSheet() {
  const chatId = useApp((s) => s.rulesSheetChatId)
  const shown = usePresence(!!chatId, LEAVE_MS)
  useHeadMenu('menu', !!chatId) // A2-02: under the open sheet the chat, its box and the line of another chat go to nothing and are not live, and come back while the sheet goes into its key
  const last = useRef(chatId)
  if (chatId) last.current = chatId
  if (!shown.mounted || !last.current) return null
  return (
    <ErrorBoundary label={LOG_LABEL} fill>
      <RulesSheetView key={last.current} chatId={last.current} onClose={closeRulesSheet} closing={shown.closing} />
    </ErrorBoundary>
  )
}

/** From 600 px up the sheet stands over the chat just above its message box, centred on it (the Rules key lives in the box), never in the middle of the window over a dark layer. */
function placeOverBox(node: HTMLElement | null): void {
  if (!node) return
  const vw = document.documentElement.clientWidth || window.innerWidth, vh = document.documentElement.clientHeight || window.innerHeight
  if (vw < 600) { for (const k of ['--rs-x', '--rs-bottom', '--rs-shift']) node.style.removeProperty(k); return }
  const box = [...document.querySelectorAll<HTMLElement>('.au-box')].find((b) => b.getClientRects().length > 0)?.getBoundingClientRect()
  if (!box) return
  const half = Math.min(560, vw - 32) / 2, x = Math.max(16 + half, Math.min(vw - 16 - half, box.left + box.width / 2))
  node.style.setProperty('--rs-x', `${Math.round(x)}px`)
  node.style.setProperty('--rs-bottom', `${Math.round(Math.max(16, vh - box.top + 8))}px`)
  node.style.setProperty('--rs-shift', '0px')
}

export function RulesSheetView({ chatId, onClose, closing = false }: { chatId: string; onClose: () => void; closing?: boolean }) {
  const t = useTr()
  const root = useRef<HTMLDivElement>(null)
  // review D37 ("the thing you press becomes the surface, and goes back into it"): the sheet opens out of the key that opened it (the Rules key in the message box) and goes back into it on the
  // menus' curve (ui/topMenu.ts); with that key gone, out of the message box it lived in. No dark layer; a press outside leaves it, as the layer did.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  // the Rules key lives in the message box's + sheet, which closes as it is pressed: then the sheet comes out of the box itself (and goes back into it)
  const openerRect = () => { if (opener?.isConnected && opener.getClientRects().length) return rectOf(opener); const box = [...document.querySelectorAll<HTMLElement>('.au-box')].find((b) => b.getClientRects().length > 0); return box ? rectOf(box) : null }
  useLayoutEffect(() => { placeOverBox(root.current); openFrom(root.current, openerRect()) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (closing) closeInto(root.current, openerRect()) }, [closing]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (closing) return
    const again = () => placeOverBox(root.current)
    const onDown = (e: PointerEvent) => { const at = e.target as Element | null; if (!at?.closest || at.closest('.ap-rules-sheet, .ap-pop, [role=menu], [role=listbox]') || (opener && opener.contains(at))) return; onClose() }
    // the box settles after the press (its + sheet closes and it grows shorter): the sheet keeps standing just above it
    const box = [...document.querySelectorAll<HTMLElement>('.au-box')].find((b) => b.getClientRects().length > 0)
    const watch = box && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(again) : undefined
    if (box) watch?.observe(box)
    window.addEventListener('resize', again)
    document.addEventListener('pointerdown', onDown)
    return () => { watch?.disconnect(); window.removeEventListener('resize', again); document.removeEventListener('pointerdown', onDown) }
  }, [closing, onClose, opener])
  useSheetFocus(root)
  // Esc closes the sheet (it is something the person opened); an open decision menu takes the key first
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if ((e.target as Element | null)?.closest?.('.rl-menu[data-open]')) return
      e.stopPropagation()
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const [view, setView] = useState<PlanView | null | undefined>(undefined) // undefined: loading, null: main could not answer
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [words, setWords] = useState<SaveWords | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [siteText, setSiteText] = useState('')
  const [siteError, setSiteError] = useState(false)
  const [freeOpen, setFreeOpen] = useState(false)
  const [floorsOpen, setFloorsOpen] = useState(false)
  const saved = useRulesData()
  const run = useActiveRun(chatId)
  const alive = useRef(true)

  const load = useCallback(async () => {
    try {
      const v = await getPlan(chatId)
      if (alive.current) setView(v)
    } catch {
      if (alive.current) setView(null)
    }
  }, [chatId])
  useEffect(() => {
    alive.current = true
    void load()
    return () => { alive.current = false }
  }, [load])
  // a change made in words while the sheet is open (a card applied, a notice) shows up here too: the plan is read again when the task's record grows
  const tick = run?.timeline.length ?? 0
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    void load()
  }, [tick, load])

  const dirty = !draftIsEmpty(draft)
  const loose = view ? loosensDraft(view, draft, saved.rules) : false
  const showFoot = dirty || !!words
  const edit = (change: (d: Draft) => Draft) => { setWords(undefined); setError(undefined); setDraft(change) }

  // ---- the person's edits (drafts until Save) -------------------------------------------------------------------------------------------------------------------
  const pickRow = (row: PlanRowView) => (decision: Decision, event: MouseEvent) => { if (realInput(event)) edit((d) => withRow(d, row, decision)) }
  // a site can be listed under more than one origin (as the task card saw it, as a tab opened it): removing or giving it back moves them all
  const removeSite = (origins: readonly string[], gone: boolean) => edit((d) => ({ ...d, removeSites: gone ? d.removeSites.filter((o) => !origins.includes(o)) : [...d.removeSites.filter((o) => !origins.includes(o)), ...origins] }))
  const addBack = (origins: readonly string[], event: MouseEvent) => { if (realInput(event)) edit((d) => { const back = origins.every((o) => d.addSites.includes(o)); return { ...d, addSites: back ? d.addSites.filter((o) => !origins.includes(o)) : [...d.addSites.filter((o) => !origins.includes(o)), ...origins] } }) }
  // LABEL1: "Allow relevant sites for this chat" is a grant, so taking it away is one click and applies at once (a tightening needs no Save): the running task and the chat's next run stop opening sites it was not given
  const dropAny = async (event: MouseEvent) => {
    if (!realInput(event) || busy) return
    setBusy(true)
    try {
      const report = await applyPlan(chatId, { dropAnySites: true })
      if (alive.current) setView(report.view)
    } catch {
      if (alive.current) { setError(t('rs.saveFailed')); void load() }
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const unstageAdd = (site: string) => edit((d) => ({ ...d, addSites: d.addSites.filter((s) => s !== site) }))
  const liftLimit = (event: MouseEvent) => { if (realInput(event)) edit((d) => ({ ...d, liftOnly: !d.liftOnly })) }
  const dropSaved = (id: string, event: MouseEvent) => { if (realInput(event)) edit((d) => ({ ...d, dropSaved: toggle(d.dropSaved, id) })) }
  const pickSaved = (rule: StoredRule) => (decision: Decision, event: MouseEvent) => { if (realInput(event)) edit((d) => withSaved(d, rule.id, rule.decision, decision)) }
  const addSite = (event: FormEvent) => {
    event.preventDefault()
    if (!realInput(event)) return
    const host = siteFromInput(siteText)
    if (!host) { setSiteError(true); return }
    setSiteError(false)
    setSiteText('')
    if (view?.sites.some((s) => hostOf(s) === host)) return // already one of the chat's sites
    edit((d) => (d.addSites.includes(host) ? d : { ...d, addSites: [...d.addSites, host] }))
  }

  // ---- Save ----------------------------------------------------------------------------------------------------------------------------------------------------
  const save = async (event: MouseEvent) => {
    if (!realInput(event) || busy || !view || !dirty) return
    setBusy(true)
    setError(undefined)
    try {
      const change = toChange(view, draft)
      const report = hasPlanChange(change) ? await applyPlan(chatId, change) : undefined
      let wrote = false
      for (const [id, decision] of Object.entries(draft.saved)) {
        const rule = saved.rules.find((r) => r.id === id)
        if (rule) { await upsertRule(toRuleInput(rule, { decision })); wrote = true }
      }
      for (const id of draft.dropSaved) { await deleteRule(id); wrote = true }
      if (wrote) await saved.refresh()
      const next = report?.view ?? (await getPlan(chatId))
      if (alive.current) {
        setView(next)
        setWords(report ? reportWords(report) : { done: [t('rs.rep.saved')], refused: [] })
        setDraft(emptyDraft())
      }
    } catch {
      if (alive.current) { setError(t('rs.saveFailed')); void load() }
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  // ---- what the edits would have changed among past actions (the same check as the Rules page), under the rows that changed ------------------------------------------
  const checked = new Map<string, EffectRule>()
  if (view) {
    for (const s of stagedRows(view, draft)) if (checked.size < MAX_CHECKED) checked.set(`p:${rowKey(s.row)}`, effectRuleOfRow(s.row, s.after))
    for (const [id, decision] of Object.entries(draft.saved)) {
      const rule = saved.rules.find((r) => r.id === id)
      if (rule && checked.size < MAX_CHECKED) {
        const pathPrefix = (rule as { pathPrefix?: string }).pathPrefix
        checked.set(`s:${id}`, { ...(toRuleInput(rule, { decision }) as EffectRule), ...(pathPrefix ? { pathPrefix } : {}) })
      }
    }
  }

  const groups = view ? groupRows(view.rows) : undefined
  const freeId = useId()
  const floorsId = useId()

  // what the Only-use-these-sites button would limit the chat to: its sites (the ones taken away left out) and the ones the person adds
  const plannedOnly = view ? siteGroups([...view.sites.filter((s) => !draft.removeSites.includes(s)), ...draft.addSites]).map((g) => g.label) : []
  return (
    <>
    <div ref={root} className="ap-sheet ap-rules-sheet" role="dialog" aria-label={t('rs.title')} tabIndex={-1} data-testid="rules-sheet" inert={closing || undefined}>
      <header className="ap-sheet__head">
        <h2>{t('rs.title')}</h2>
        <button type="button" className="ap-icon-btn rs-close" aria-label={t('rs.close')} title={t('rs.close')} onClick={onClose}><X size={15} /></button>
      </header>
      <div className="ap-sheet__body rs-body">
        {view === undefined && <p className="ap-muted rs-state">{t('rs.loading')}</p>}
        {view === null && (
          <p className="rl-error rs-state" role="alert">
            {t('rs.loadFailed')} <button type="button" className="ap-link-btn" onClick={() => { setView(undefined); void load() }}>{t('rs.retry')}</button>
          </p>
        )}
        {view && groups && (
          <>
            <p className="ap-muted rs-live" data-live={view.live || undefined} data-testid="rs-live">{t(view.live ? 'rs.liveNow' : 'rs.liveNext')}</p>

            {/* ---- This chat ---- */}
            <section className="ap-section rs-section" aria-label={t('rs.sec.chat')} data-section="chat">
              <h3>{t('rs.sec.chat')}</h3>
              <div className="rs-block" data-testid="plan-sites">
                <p className="rs-label">{t('rs.sites')}</p>
                <div className="rs-chips">
                  {siteGroups(view.sites).map((g) => {
                    const gone = g.origins.every((o) => draft.removeSites.includes(o))
                    return (
                      <span key={g.key} className="ap-tabchip rs-chip" data-removed={gone || undefined} data-testid="site-chip">
                        <Globe size={12} aria-hidden="true" />
                        <span className="ap-tabchip__title" title={g.label}>{g.label}</span>
                        <button type="button" className="ap-icon-btn" aria-label={t(gone ? 'rs.siteKeep' : 'rs.siteRemove', { site: g.label })} title={t(gone ? 'rs.siteKeep' : 'rs.siteRemove', { site: g.label })} onClick={() => removeSite(g.origins, gone)}>
                          {gone ? <RotateCcw size={12} /> : <X size={12} />}
                        </button>
                      </span>
                    )
                  })}
                  {draft.addSites.filter((s) => !view.removed.includes(s)).map((site) => (
                    <span key={`add:${site}`} className="ap-tabchip rs-chip" data-added data-testid="site-chip-added">
                      <Globe size={12} aria-hidden="true" />
                      <span className="ap-tabchip__title" title={hostOf(site)}>{hostOf(site)}</span>
                      <button type="button" className="ap-icon-btn" aria-label={t('rs.siteUnadd', { site: hostOf(site) })} title={t('rs.siteUnadd', { site: hostOf(site) })} onClick={() => unstageAdd(site)}><X size={12} /></button>
                    </span>
                  ))}
                </div>
                {view.anySites && (
                  <p className="rs-only" data-testid="plan-any-sites">
                    <span className="rs-only__text">{t('pn.approvals.ApprovalCard.siteAllChat')}<span className="ap-muted"> {t('pn.approvals.ApprovalCard.siteAllChatLine')}</span></span>
                    <button type="button" className="ap-link-btn" disabled={busy} onClick={dropAny} data-testid="plan-any-sites-remove">{t('rs.anySitesRemove')}</button>
                  </p>
                )}
                {view.sites.length === 0 && draft.addSites.length === 0 && !view.only && <p className="ap-muted rs-none">{t('rs.siteNone')}</p>}
                <form className="rs-add" onSubmit={addSite}>
                  <input className="ap-field" value={siteText} placeholder={t('rs.siteAddPh')} aria-label={t('rs.siteAdd')} aria-invalid={siteError || undefined} autoComplete="off" spellCheck={false} onChange={(e) => { setSiteText(e.target.value); setSiteError(false) }} />
                  <Key type="submit" disabled={!siteText.trim()}>{t('rs.siteAddBtn')}</Key>
                </form>
                {siteError && <p className="rl-error" role="alert">{t('rs.siteAddInvalid')}</p>}
                {!view.only && !draft.liftOnly && (draft.setOnly ? (
                  <p className="rs-only" data-staged data-testid="plan-only-staged">
                    <span className="rs-only__text">{onlyWords(plannedOnly)}</span>
                    <button type="button" className="ap-link-btn" onClick={() => edit((d) => ({ ...d, setOnly: false }))}>{t('toast.undo')}</button>
                  </p>
                ) : (
                  <button type="button" className="ap-link-btn rs-only-make" disabled={plannedOnly.length === 0} onClick={(e) => { if (realInput(e)) edit((d) => ({ ...d, setOnly: true })) }}>{t('rs.onlyMake')}</button>
                ))}
                {view.only && (
                  <p className="rs-only" data-removed={draft.liftOnly || undefined} data-testid="plan-only">
                    <span className="rs-only__text">{onlyWords(view.only)}</span>
                    <button type="button" className="ap-link-btn" onClick={liftLimit}>{t(draft.liftOnly ? 'toast.undo' : 'rs.onlyLift')}</button>
                  </p>
                )}
                {view.removed.length > 0 && (
                  <ul className="rs-removed" data-testid="plan-removed">
                    {siteGroups(view.removed).map((g) => (
                      <li key={g.key}>
                        <span className="rs-removed__site">{t('rs.removedSite', { site: g.label })}</span>
                        <button type="button" className="ap-link-btn" onClick={(e) => addBack(g.origins, e)}>{t(g.origins.every((o) => draft.addSites.includes(o)) ? 'toast.undo' : 'rs.addBack')}</button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {view.rows.length === 0 ? (
                // only when there is nothing at all; with sites in the plan the sentence says what applies there (never "no rules" under a list of sites)
                <p className="ap-muted rs-none">{t(view.sites.length > 0 || view.removed.length > 0 || view.only ? 'rs.defaultsApply' : 'rs.rowsNone')}</p>
              ) : (
                GROUPS.filter((g) => groups[g].length > 0).map((g) => (
                  <GroupBlock key={g} group={g} count={groups[g].length} open={g === 'free' ? freeOpen : true} onToggle={g === 'free' ? () => setFreeOpen((o) => !o) : undefined} listId={g === 'free' ? freeId : undefined}>
                    {groups[g].map((row) => {
                      const after = draft.rows[rowKey(row)]
                      const fx = checked.get(`p:${rowKey(row)}`)
                      return (
                        <li key={row.id} className="rl-item rs-row" data-testid="plan-row" data-class={row.actionClass} data-locked={row.locked || undefined} data-changed={after ? true : undefined}>
                          <span className="rs-row__name">{rowName(row)}</span>
                          <span className="rs-row__arrow" aria-hidden="true">→</span>
                          {row.locked ? (
                            <span className="rs-row__locked" title={lockedSentence(row.actionClass)}><Lock size={12} aria-hidden="true" />{decisionWord(row.decision)}</span>
                          ) : (
                            <Segmented value={after ?? row.decision} options={DECISIONS} label={rowName(row)} onPick={pickRow(row)} />
                          )}
                          {row.locked && <p className="rs-row__why ap-muted" data-testid="plan-row-why">{floorWhy(row.actionClass)}</p>}
                          {after && <p className="rs-row__was ap-muted">{t('rs.was', { decision: decisionWord(row.decision) })}</p>}
                          {fx && <RuleEffect rule={fx} variant="inline" checkedAs="rules-sheet" />}
                        </li>
                      )
                    })}
                  </GroupBlock>
                ))
              )}
            </section>

            {/* ---- Always ---- */}
            <section className="ap-section rs-section" aria-label={t('rs.sec.always')} data-section="always">
              <h3>{t('rs.sec.always')}</h3>
              {view.saved.length === 0 ? (
                <p className="ap-muted rs-none">{t('rs.savedNone')}</p>
              ) : (
                <ul className="rl-list" data-testid="saved-rules">
                  {view.saved.map((s) => {
                    const rule = saved.rules.find((r) => r.id === s.id)
                    if (s.allowOnly?.length) {
                      const gone = draft.dropSaved.includes(s.id)
                      return (
                        <li key={s.id} className="rl-item rs-row rs-row--limit" data-testid="saved-limit" data-removed={gone || undefined}>
                          <span className="rs-row__name">{onlyWords(s.allowOnly)}</span>
                          <button type="button" className="ap-link-btn" onClick={(e) => dropSaved(s.id, e)}>{t(gone ? 'toast.undo' : 'rs.onlyLift')}</button>
                        </li>
                      )
                    }
                    const decision = draft.saved[s.id] ?? s.decision
                    const fx = checked.get(`s:${s.id}`)
                    const name = rowName({ actionClass: s.actionClass, label: '', ...(s.site ? { site: s.site } : {}) })
                    return (
                      <li key={s.id} className="rl-item rs-row" data-testid="saved-row" data-changed={draft.saved[s.id] ? true : undefined}>
                        <span className="rs-row__name">{name}</span>
                        <span className="rs-row__arrow" aria-hidden="true">→</span>
                        {rule ? <Segmented value={decision} options={decisionsForRule(rule, saved.defaults)} label={name} onPick={pickSaved(rule)} /> : <span className="rs-row__locked">{decisionWord(s.decision)}</span>}
                        {draft.saved[s.id] && <p className="rs-row__was ap-muted">{t('rs.was', { decision: decisionWord(s.decision) })}</p>}
                        {unusedDays(rule) !== undefined && <p className="rs-row__was ap-muted" data-testid="rule-unused">{t('rl.unused', { n: unusedDays(rule)! })}</p>}
                        {fx && <RuleEffect rule={fx} variant="inline" checkedAs="rules-sheet" />}
                      </li>
                    )
                  })}
                </ul>
              )}
              {/* R101 W-GAPS-B2: where page content goes, per site: "a model in the cloud may read pages from <site>" / "stays on this computer", removable */}
              <SiteContentRows />
              {/* R101 LEARN: what Acira learned from the person's answers */}
              <LearnedRows houseSwitch />
              <button type="button" className="ap-link-btn rs-open-all" onClick={() => { onClose(); openSettings('rules') }}>{t('rs.openAll')}</button>
            </section>

            {/* ---- Never changeable ---- */}
            <section className="ap-section rs-section" aria-label={t('rs.sec.never')} data-section="never">
              <h3>{t('rs.sec.never')}</h3>
              <p className="ap-muted rs-none">{t('rs.neverNote')}</p>
              <button type="button" className="rs-group__head rs-group__head--fold" aria-expanded={floorsOpen} aria-controls={floorsId} onClick={() => setFloorsOpen((o) => !o)}>
                <ChevronRight size={12} className="ap-act__chev" aria-hidden="true" />
                <span>{t('rs.neverFold', { count: view.floors.length })}</span>
              </button>
              <div className="rs-fold" data-open={floorsOpen || undefined}>
                <ul id={floorsId} className="rl-list" data-testid="floors" inert={!floorsOpen || undefined}>
                  {view.floors.map((f) => (
                    <li key={f.actionClass} className="rl-item rs-row rs-row--floor" data-locked data-class={f.actionClass}>
                      <span className="rs-row__name">{whatOf({ actionClass: f.actionClass, label: f.label })}</span>
                      <span className="rs-row__arrow" aria-hidden="true">→</span>
                      <span className="rs-row__locked"><Lock size={12} aria-hidden="true" />{t(f.decision === 'block' ? 'rs.floor.block' : 'rs.floor.ask')}</span>
                      <p className="rs-row__why ap-muted" data-testid="floor-why">{floorWhy(f.actionClass)}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          </>
        )}
      </div>

      {/* the Save bar (while there are edits) or what Save did (after it): one strip at the foot of the sheet, opened and closed on the sheet's own curve */}
      <div className="rs-foot" data-open={showFoot || undefined} inert={!showFoot || undefined}>
        <div className="rs-foot__in">
          {dirty ? (
            <>
              {loose && <p className="rl-warning" role="note" data-testid="rs-loosens">{t('rs.loosenLead')}</p>}
              {error && <p className="rl-error" role="alert">{error}</p>}
              <div className="rs-foot__row">
                <span className="ap-muted">{t('rs.nothing')}</span>
                <span className="ap-row">
                  <button type="button" className="ap-link-btn" disabled={busy} onClick={() => setDraft(emptyDraft())}>{t('rs.discard')}</button>
                  <Key kind="main" data-tone={loose ? 'caution' : undefined} disabled={busy} onClick={(e) => void save(e)}>{busy ? t('rs.saving') : t(loose ? 'rs.saveAnyway' : 'rs.save')}</Key>
                </span>
              </div>
            </>
          ) : words ? (
            <div className="rs-report" role="status" data-testid="rs-report">
              {words.done.map((l, i) => <p key={`d${i}`}>{l}</p>)}
              {words.refused.map((l, i) => <p key={`r${i}`} data-refused="">{l}</p>)}
              <button type="button" className="ap-link-btn" onClick={() => setWords(undefined)}>{t('rs.ok')}</button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
    </>
  )
}

/** A group of rows (Will do without asking / Will ask you first / Won't do): a heading with its count; the first group is folded and opens on the sheet's own curve. */
function GroupBlock({ group, count, open, onToggle, listId, children }: { group: Group; count: number; open: boolean; onToggle?: () => void; listId?: string; children: ReactNode }) {
  const t = useTr()
  const title = t(`rs.group.${group}` as MessageId)
  return (
    <div className="rs-group" data-group={group} data-testid={`group-${group}`}>
      {onToggle ? (
        <button type="button" className="rs-group__head rs-group__head--fold" aria-expanded={open} aria-controls={listId} onClick={onToggle}>
          <ChevronRight size={12} className="ap-act__chev" aria-hidden="true" />
          <span>{title}</span>
          <span className="rs-count">{count}</span>
        </button>
      ) : (
        <p className="rs-group__head"><span>{title}</span><span className="rs-count">{count}</span></p>
      )}
      <div className="rs-fold" data-open={open || undefined}>
        <ul id={listId} className="rl-list" inert={!open || undefined}>{children}</ul>
      </div>
    </div>
  )
}
