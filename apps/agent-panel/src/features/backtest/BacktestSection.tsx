// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Backtest (R101 UI-9, spec 105 §2.24). One question: "Would my rules have handled this session differently?" One screen per step:
//   1 Pick     one or more sessions (the Audit log's rows with a pick box)
//   2 Actions  what Acira did in them, exactly as it happened, with the decision each got
//   3 Test     against "My rules as they are now" or "A change" (a draft: rules and a posture; nothing is saved)
//   4 Result   the same actions after a re-check: a before and after on every row that would go differently, a plain summary, then "Apply this change to my rules" or "Discard"
// Nothing is run again and no site is contacted: the core re-checks the recorded actions with its real rule engine (rules.backtest). Apply is the only thing that writes, through the
// Rules page's own save path, and a change that lets Acira do more asks first. The four steps are one progress element in the browser's segmented styling: finished steps go back, the
// current one is marked (aria-current), the ones ahead are quiet. Every word is a catalog message (ui/tr.ts).
import '@browser/features/library.css'
import { Segmented } from '@browser/components/Segmented'
import { Spinner } from '@browser/components/Spinner'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AlertTriangle, ArrowLeft, History, Search, X } from '../../ui/icons'
import { showToast } from '../../state/app'
import { useSettingsPageWords } from '../../settings/pageWords'
import { listFacts, useTr } from '../../ui/tr'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { listSessions } from '../audit/api'
import { PageGlyph } from '../audit/glyphs'
import { useBarHeight, useDebounced, useListKeys } from '../audit/hooks'
import { takeBacktestFocus, type BacktestFocus } from '../audit/handoff'
import { actionsWord, NO_FILTERS, sessionsWord, type AuditSession } from '../audit/model'
import { SessionRows } from '../audit/SessionRows'
import { listRules } from '../rules/api'
import type { RuleDefaultInfo, StoredRule } from '../rules/model'
import { ActionRows } from './ActionRows'
import { applyDraft, runBacktest } from './api'
import { DraftEditor } from './DraftEditor'
import { draftEmpty, draftLoosens, draftSignature, EMPTY_DRAFT, refusalText, summarize, type BacktestResult, type Draft } from './model'
import '../activity/activity.css'
import '../audit/audit.css'
import './backtest.css'

type Step = 1 | 2 | 3 | 4
type Source = 'now' | 'change'
const STEPS = [[1, 'bt.s.pick'], [2, 'bt.s.actions'], [3, 'bt.s.test'], [4, 'bt.s.result']] as const
const RECENT = 10

export function BacktestSection() {
  const tr = useTr()
  const words = useSettingsPageWords()
  const [step, setStep] = useState<Step>(1)
  const [picked, setPicked] = useState<string[]>([])
  const [sessions, setSessions] = useState<AuditSession[] | undefined>()
  const [query, setQuery] = useState('')
  const [loadError, setLoadError] = useState(false)
  const [base, setBase] = useState<BacktestResult | undefined>()
  const [source, setSource] = useState<Source>('now')
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [result, setResult] = useState<BacktestResult | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [onlyChanges, setOnlyChanges] = useState(true)
  const [confirming, setConfirming] = useState(false)
  /** The draft as it was when Run was pressed: Apply saves exactly this and nothing else. */
  const [tested, setTested] = useState<string | undefined>()
  const [applied, setApplied] = useState<{ count: number; undo: () => Promise<void> } | undefined>()
  const [saved, setSaved] = useState<StoredRule[]>([])
  const [defaults, setDefaults] = useState<RuleDefaultInfo[]>([])
  const root = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const debounced = useDebounced(query, 200)
  useBarHeight(root, bar)

  /** "41 actions in 2 sessions: 31 allowed, 8 asked you, 2 blocked". */
  const happened = (r: BacktestResult): string => {
    const c = { allow: 0, ask: 0, block: 0 }
    for (const row of r.rows) c[row.was]++
    const parts = [c.allow ? tr('bt.h.allowed', { count: c.allow }) : '', c.ask ? tr('bt.h.asked', { count: c.ask }) : '', c.block ? tr('bt.h.blocked', { count: c.block }) : ''].filter(Boolean)
    const head = tr('bt.h.base', { actions: actionsWord(r.total), sessions: sessionsWord(r.sessions.length) })
    return parts.length ? tr('bt.h.withParts', { base: head, parts: listFacts(parts) }) : head
  }

  // the sessions to pick from, and the rules the draft can change
  const loadSessions = useCallback(async () => {
    try {
      const out = await listSessions({ query: debounced, filters: NO_FILTERS })
      setSessions(out.sessions.filter((s) => s.actions > 0 || debounced === ''))
      setLoadError(false)
    } catch {
      setLoadError(true)
      setSessions((prev) => prev ?? [])
    }
  }, [debounced])
  useEffect(() => { void loadSessions() }, [loadSessions])
  useEffect(() => {
    let alive = true
    listRules().then((r) => { if (alive) { setSaved(r.rules); setDefaults(r.defaults) } }, () => undefined)
    return () => { alive = false }
  }, [])

  const check = useCallback(async (ids: readonly string[], d: Draft | undefined): Promise<BacktestResult | undefined> => {
    const id = ++request.current
    setBusy(true)
    setError(undefined)
    try {
      const out = await runBacktest(ids, d)
      return id === request.current ? out : undefined
    } catch (e) {
      if (id === request.current) setError(refusalText(e))
      return undefined
    } finally {
      if (id === request.current) setBusy(false)
    }
  }, [])

  // step 2: what happened (the sessions re-checked against the rules as they are now; step 2 only shows what each decision was)
  const toActions = useCallback(async (ids: readonly string[]) => {
    setStep(2)
    setBase(undefined)
    setResult(undefined)
    const out = await check(ids, undefined)
    if (out) setBase(out)
  }, [check])

  // a hand-off: "Backtest this session" (sessions picked, step 2) or "See the full backtest" (a draft loaded, run on the latest sessions, step 4)
  useEffect(() => {
    let alive = true
    const take = () => void takeBacktestFocus().then(async (focus: BacktestFocus | undefined) => {
      if (!alive || !focus) return
      if (focus.draft) {
        const d: Draft = { rules: (focus.draft.rules ?? []).map((o) => (o.op === 'add' ? { op: 'add' as const, rule: o.rule as never } : o.op === 'edit' ? { op: 'edit' as const, id: String(o.id), rule: (o.rule ?? {}) as never } : { op: 'remove' as const, id: String(o.id) })), ...(focus.draft.posture ? { posture: focus.draft.posture } : {}) }
        const recent = (await listSessions({ query: '', filters: NO_FILTERS }).catch(() => undefined))?.sessions.filter((s) => s.actions > 0).slice(0, RECENT).map((s) => s.runId) ?? []
        if (!alive || recent.length === 0) return
        setPicked(recent)
        setSource('change')
        setDraft(d)
        setStep(4)
        const out = await check(recent, d)
        if (alive && out) setResult(out)
        return
      }
      if (focus.runIds?.length) {
        setPicked(focus.runIds)
        void toActions(focus.runIds)
      }
    })
    take()
    window.addEventListener('focus', take)
    return () => { alive = false; window.removeEventListener('focus', take) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const run = async () => {
    setConfirming(false)
    setApplied(undefined)
    const sig = draftSignature(source === 'change' ? draft : EMPTY_DRAFT)
    const out = await check(picked, source === 'change' ? draft : undefined)
    if (out) {
      setTested(sig)
      setResult(out)
      setOnlyChanges(out.changed > 0)
      setStep(4)
    }
  }
  const toggle = (s: AuditSession) => setPicked((p) => (p.includes(s.runId) ? p.filter((x) => x !== s.runId) : p.length >= 20 ? p : [...p, s.runId]))
  const goTo = (n: Step) => { setConfirming(false); setStep(n) }
  const startOver = () => { setStep(1); setPicked([]); setBase(undefined); setResult(undefined); setDraft(EMPTY_DRAFT); setTested(undefined); setSource('now'); setError(undefined); setApplied(undefined); setConfirming(false) }

  const apply = async () => {
    if (!result || draftEmpty(draft) || busy || stale) return
    // anything in the draft that lets Acira do more is confirmed here, whatever the backtest found in the recorded steps
    if ((result.loosens || draftLoosens(draft, saved)) && !confirming) { setConfirming(true); return }
    setBusy(true)
    try {
      const out = await applyDraft(draft, saved)
      setApplied(out)
      setConfirming(false)
      void listRules().then((r) => { setSaved(r.rules); setDefaults(r.defaults) }, () => undefined)
      showToast(tr('bt.applied'), { label: tr('toast.undo'), run: () => void out.undo().then(() => { setApplied(undefined); void listRules().then((r) => setSaved(r.rules), () => undefined); showToast(tr('bt.undone')) }) })
    } catch (e) {
      setError(refusalText(e))
    } finally {
      setBusy(false)
    }
  }
  const discard = () => { setDraft(EMPTY_DRAFT); setResult(undefined); setTested(undefined); setConfirming(false); setApplied(undefined); setStep(3) }

  const walk = useListKeys(root, search)
  const summary = result ? summarize(result) : undefined
  const shownRows = useMemo(() => (result ? (onlyChanges && result.changed > 0 ? result.rows.filter((r) => r.changed) : result.rows) : []), [result, onlyChanges])
  const stale = source === 'change' && tested !== undefined && tested !== draftSignature(draft)
  const canRun = source === 'now' || !draftEmpty(draft)

  // the progress element: the browser's segmented track and thumb, the four steps in it; a finished step is a button back, the current one is marked, the ones ahead are quiet
  const stepLine = (
    <nav className="acira-seg ap-bt__steps" aria-label={tr('bt.steps')} data-testid="backtest-steps" style={{ '--seg-count': STEPS.length, '--seg-index': step - 1 } as CSSProperties}>
      <span className="acira-seg-thumb" aria-hidden="true" />
      <ol>
        {STEPS.map(([n, id]) => {
          const label = <><span className="ap-bt__n">{n}</span>{tr(id)}</>
          return (
            <li key={id}>
              {n < step && !busy
                ? <button type="button" className="ap-bt__st" data-state="done" onClick={() => goTo(n)}>{label}</button>
                : <span className="ap-bt__st" data-state={n < step ? 'done' : n === step ? 'current' : 'next'} aria-current={n === step ? 'step' : undefined}>{label}</span>}
            </li>
          )
        })}
      </ol>
    </nav>
  )

  const head = (
    <header className="lib-head">
      <div><h1 className="ap-page-title">{words.title || tr('aciraSettings.backtest')}</h1><p className="ap-page-lede">{words.lede || tr('aciraSettings.lede.backtest')}</p></div>
    </header>
  )
  const fixed = <p className="ap-bt__fixed">{tr('bt.fixed')}</p>

  return (
    <div ref={root} className="ap-activity ap-audit ap-bt lib" data-testid="backtest-page" data-step={step} onKeyDown={walk}>
      {head}
      {stepLine}

      {step === 1 && (
        <>
          <div className="lib-toolbar" ref={bar}>
            <label className="lib-search">
              <Search size={14} />
              <input ref={search} className="ab-input" aria-label={tr('bt.search')} placeholder={tr('bt.search')} value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') } }} />
              {query ? <button type="button" className="lib-icon" aria-label={tr('lib.clearSearch')} onClick={() => { setQuery(''); search.current?.focus({ preventScroll: true }) }}><X size={14} /></button> : <kbd>/</kbd>}
            </label>
          </div>
          <h2 className="ap-bt__ask">{tr('bt.pickAsk')}</h2>
          {loadError && <p className="ap-activity__error" role="alert">{tr('bt.loadErr')} <button type="button" className="ap-link-btn" data-testid="bt-retry" onClick={() => void loadSessions()}>{tr('error.tryAgain')}</button></p>}
          {!sessions && !loadError && <ListSkeleton rows={3} />}
          {sessions && sessions.length === 0 && !loadError && (
            debounced.trim() ? (
              <div className="lib-empty" data-testid="backtest-nomatch"><h2>{tr('al.nomatch.q', { query: debounced.trim() })}</h2><p>{tr('bt.nomatchTry')}</p><div className="lib-empty-actions"><button type="button" className="acira-button acira-button-secondary" onClick={() => setQuery('')}>{tr('lib.clearSearch')}</button></div></div>
            ) : (
              <div className="ap-activity__empty" role="status" data-testid="backtest-empty">
                <PageGlyph name="FlaskConical" />
                <b>{tr('bt.emptyTitle')}</b>
                <small>{tr('bt.emptyLine')}</small>
              </div>
            )
          )}
          {sessions && sessions.length > 0 && <SessionRows sessions={sessions} mode="pick" picked={new Set(picked)} onToggle={toggle} />}
          {sessions && sessions.length > 0 && (
          <div className="ap-bt__bar" data-testid="backtest-bar">
            <span className="ap-bt__bar-note" role="status">{picked.length === 0 ? tr('bt.barNone') : tr('bt.picked', { count: picked.length })}</span>
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={picked.length === 0} onClick={() => void toActions(picked)}>{tr('bt.next')}</button>
          </div>
          )}
        </>
      )}

      {step === 2 && (
        <>
          <h2 className="ap-bt__ask">{tr('bt.whatDid')}</h2>
          {busy && !base && <p className="ap-activity__loading" role="status"><Spinner size={14} /> {tr('bt.looking', { sessions: sessionsWord(picked.length) })}</p>}
          {error && !base && <p className="ap-activity__error" role="alert">{error}</p>}
          {base && (
            <>
              <p className="ap-bt__lede" data-testid="backtest-happened">{happened(base)}</p>
              {base.total === 0 ? (
                <div className="ap-activity__empty" role="status"><PageGlyph name="FlaskConical" /><b>{tr('bt.noActionsTitle')}</b><small>{tr('bt.noActionsLine')}</small></div>
              ) : (
                <ActionRows rows={base.rows} sessions={base.sessions} mode="was" />
              )}
            </>
          )}
          <div className="ap-bt__bar">
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => goTo(1)}><ArrowLeft size={14} />{tr('app.back')}</button>
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={!base || base.total === 0} onClick={() => goTo(3)}>{tr('bt.nextTest')}</button>
          </div>
        </>
      )}

      {step === 3 && (
        <>
          <h2 className="ap-bt__ask">{tr('bt.testAsk')}</h2>
          <div className="ap-bt__choices" role="radiogroup" aria-label={tr('bt.testAria')}>
            {([['now', 'bt.src.now', 'bt.src.nowHint'], ['change', 'bt.src.change', 'bt.src.changeHint']] as const).map(([id, title, hint]) => (
              <button key={id} type="button" role="radio" aria-checked={source === id} className="ap-bt__choice" data-testid={`backtest-source-${id}`} onClick={() => setSource(id)}>
                <span className="ap-bt__radio" aria-hidden="true" />
                <span className="ap-bt__choice-text"><b>{tr(title)}</b><small>{tr(hint)}</small></span>
              </button>
            ))}
          </div>
          {source === 'change' && <DraftEditor draft={draft} onChange={setDraft} saved={saved} defaults={defaults} runIds={picked} locked={busy} />}
          {error && <p className="ap-activity__error" role="alert">{error}</p>}
          {fixed}
          <div className="ap-bt__bar">
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => goTo(2)}><ArrowLeft size={14} />{tr('app.back')}</button>
            <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={!canRun || busy} onClick={() => void run()}>{busy ? tr('bt.running') : tr('bt.run')}</button>
          </div>
        </>
      )}

      {step === 4 && (
        <>
          {busy && !result && <p className="ap-activity__loading" role="status"><Spinner size={14} /> {tr('bt.rechecking', { actions: base ? actionsWord(base.total) : sessionsWord(picked.length) })}</p>}
          {error && !result && <p className="ap-activity__error" role="alert">{error}</p>}
          {result && summary && (
            <>
              <section className="ap-bt__summary" data-tone={summary.looser ? 'danger' : undefined} aria-label={tr('bt.resultLabel')} role="status" data-testid="backtest-summary">
                <span className="ap-bt__summary-icon">{summary.looser ? <AlertTriangle size={16} /> : <History size={16} />}</span>
                <div className="ap-bt__summary-body">
                  <p>{summary.lead && <b>{summary.lead} </b>}{summary.text}</p>
                  {summary.second && <p className="ap-bt__summary-sub">{summary.second}</p>}
                  {result.truncated && <p className="ap-bt__summary-sub">{tr('bt.sum.trunc', { count: result.rows.length })}</p>}
                </div>
              </section>
              {result.total > 0 && (
                <div className="ap-bt__filter">
                  <Segmented<'all' | 'changes'> label={tr('bt.filter.aria')} value={onlyChanges && result.changed > 0 ? 'changes' : 'all'} options={[['all', tr('bt.filter.all')], ['changes', tr('bt.filter.changes')]]} onChange={(v) => setOnlyChanges(v === 'changes')} />
                  <span className="ap-bt__filter-note" role="status">{shownRows.length === result.rows.length ? actionsWord(shownRows.length) : tr('bt.countOf', { shown: shownRows.length, actions: actionsWord(result.rows.length) })}</span>
                </div>
              )}
              <ActionRows rows={shownRows} sessions={result.sessions} mode="result" />
              {fixed}
              {error && <p className="ap-activity__error" role="alert">{error}</p>}
              {stale && <p className="ap-activity__error" role="status" data-testid="backtest-stale">{tr('bt.stale')}</p>}
              {applied && <p className="ap-bt__applied" role="status" data-testid="backtest-applied">{tr('bt.applied')}</p>}
              {confirming && (
                <div className="ap-bt__confirm" role="alertdialog" aria-label={tr('bt.confirm.label')} data-testid="backtest-confirm">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span><b>{tr('bt.confirm.lead')}</b> {tr('bt.confirm.q')}</span>
                  <span className="ap-bt__confirm-acts">
                    <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setConfirming(false)}>{tr('dialog.cancel')}</button>
                    <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy} onClick={() => void apply()}>{tr('bt.applyAnyway')}</button>
                  </span>
                </div>
              )}
              <div className="ap-bt__bar">
                {source === 'change' && !draftEmpty(draft) && !applied ? (
                  <>
                    <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={discard}>{tr('bt.discard')}</button>
                    <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" disabled={busy || confirming || stale} onClick={() => void apply()}>{tr('bt.apply')}</button>
                  </>
                ) : (
                  <>
                    <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => goTo(3)}><ArrowLeft size={14} />{tr('bt.elsewhere')}</button>
                    <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary" onClick={startOver}>{tr('bt.backToSessions')}</button>
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
