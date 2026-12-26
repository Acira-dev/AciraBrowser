// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Audit log (R101 UI-9, spec 105 §2.23): the complete record of what Acira's agent did, session by session. One page, two views in the same column: the sessions
// (the browser's History anatomy, one row per run) and one session's ordered steps (windowed rows, search, filters, a detail card on demand). Where a session has a recording, a row
// shows "Watch at 0:42" on hover or focus, which opens that chat's replay at that moment (inert: watching never runs anything). Read-only: it lists what the ledger recorded. A typed value
// is always "•••". Every word is a catalog message (ui/tr.ts); the model is shown by its display name, never as provider/model ids.
import '@browser/features/library.css'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Play, Search, X } from '../../ui/icons'
import { Segmented } from '@browser/components/Segmented'
import { ipc } from '../../ipc/client'
import { openSettings, showToast } from '../../state/app'
import { useSettingsPageWords } from '../../settings/pageWords'
import { tr, useTr } from '../../ui/tr'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { watchFromHere } from '../activity/seeIn'
import { AuditExport, type ExportChoice } from './AuditExport'
import { AuditFilters } from './AuditFilters'
import { listSessions, listSteps, SESSIONS_PAGE, STEPS_MAX } from './api'
import { AuditGlyph, PageGlyph } from './glyphs'
import { useBarHeight, useDebounced, useListKeys } from './hooks'
import { openBacktest, takeAuditFocus } from './handoff'
import { RecordingsView, RECORDINGS_ANCHOR } from './RecordingsView'
import { StepDrawer } from './StepDrawer'
import { SessionRows } from './SessionRows'
import { WindowedList } from './WindowedList'
import { durationWord, filtersActive, isRunning, NO_FILTERS, offsetOf, postureWord, rowSub, rowText, rowWord, rowsWord, sessionsWord, stepsWord, timeOf, whenWord, type AuditFilterState, type AuditIntegrity, type AuditRow, type AuditSession, type SessionsResult, type StepsResult } from './model'
import { modelLabel, modelWithLevel } from '../../run/WorkLog'
import '../activity/activity.css'
import './audit.css'

type AuditView = 'sessions' | 'recordings'

/** Sessions | Recordings: the one segmented control, on the page's left edge under the head (R101 W-REC). */
function AuditTabs({ view, onChange }: { view: AuditView; onChange: (v: AuditView) => void }) {
  const tr = useTr()
  return (
    <div className="ap-audit__views" data-testid="audit-views">
      <Segmented<AuditView> label={tr('al.tabs.label')} value={view} options={[['sessions', tr('al.tabs.sessions')], ['recordings', tr('al.tabs.recordings')]]} onChange={onChange} />
    </div>
  )
}

export function AuditSection() {
  const [runId, setRunId] = useState<string | undefined>()
  const [view, setView] = useState<AuditView>('sessions')
  const [chatFocus, setChatFocus] = useState<string | undefined>()
  // a Settings search result for "Recordings" names this section: the Recordings view opens
  const { anchor } = useSettingsPageWords()
  useEffect(() => { if (anchor === RECORDINGS_ANCHOR) { setRunId(undefined); setView('recordings') } }, [anchor])
  // "See in Audit log" (a task's Details, an Activity entry) asked for this session, "Review and delete recordings" (Privacy & recording) for the Recordings view: open it (once)
  useEffect(() => {
    let alive = true
    const take = () => void takeAuditFocus().then((focus) => {
      if (!alive || !focus) return
      if (focus.runId) setRunId(focus.runId)
      else if (focus.chatId) { setRunId(undefined); setView('sessions'); setChatFocus(focus.chatId) }
      else if (focus.view === 'recordings') { setRunId(undefined); setView('recordings') }
    })
    take()
    window.addEventListener('focus', take)
    return () => { alive = false; window.removeEventListener('focus', take) }
  }, [])
  const tabs = <AuditTabs view={view} onChange={setView} />
  if (runId) return <SessionView key={runId} runId={runId} onBack={() => setRunId(undefined)} />
  return view === 'recordings' ? <RecordingsView tabs={tabs} /> : <SessionsView key={chatFocus ?? ''} initialChat={chatFocus} onOpen={(s) => setRunId(s.runId)} tabs={tabs} />
}

const openChat = (s: { chatId: string }) => {
  if (!s.chatId) return
  void ipc().invoke<{ ok?: boolean } | undefined>('shell.expand', { showChat: s.chatId }).then((r) => { if (r && r.ok === false) showToast(tr('al.chatFail')) }, () => showToast(tr('al.chatFail')))
}
const watch = (s: AuditSession, step: number) => { void watchFromHere({ chatId: s.chatId, runId: s.runId, step }).then((ok) => { if (!ok) showToast(tr('al.replayFail')) }) }

/** The retention line with its one link: the sentence is one catalog message with a {link} slot, so a language can put the link where its grammar wants it. */
const LINK = '\u0001'
const Retention = () => {
  const tr = useTr()
  const [before, after = ''] = tr('al.retention', { link: LINK }).split(LINK)
  return (
    <p className="ap-audit__note" data-testid="audit-retention">
      {before}<button type="button" className="ap-activity__fact-link" onClick={() => openSettings('privacy')}>{tr('aciraSettings.privacy')}</button>{after}
    </p>
  )
}

/** R101 S2 (R2): the one status line about the history's hash chain: quiet when nothing was changed, a caution line (never the error tone: nothing the person just tried failed) when it was. Nothing while no session is covered yet. */
const Integrity = ({ value }: { value?: AuditIntegrity }) => {
  const tr = useTr()
  if (!value || value.state === 'none') return null
  // SEC-L2b: the seal kept outside the database found a shorter or different history and no session could be named: the same caution line, worded without a count
  return value.state === 'broken'
    ? <p className="ap-audit__note ap-audit__integrity" data-state="broken" role="alert" data-testid="audit-integrity">{value.tail && value.brokenCount === 0 ? tr('al.chainTail') : tr('al.chainBroken', { sessions: sessionsWord(value.brokenCount) })}</p>
    : <p className="ap-audit__note ap-audit__integrity" data-state="ok" role="status" data-testid="audit-integrity">{tr('al.chainOk')}</p>
}

/** The quiet line under a session's title: when, how long, how many steps, the model's display name, the posture, who started it. */
function sessionMeta(s: AuditSession): string {
  return [
    whenWord(s.startedAt),
    isRunning(s) ? tr('al.running') : durationWord(s.durationMs),
    stepsWord(s.steps),
    s.model ? modelWithLevel(modelLabel(s.model), s.effort) : '',
    s.posture ? postureWord(s.posture) : '',
    s.by === 'schedule' ? tr('al.startedSchedule') : s.by === 'agent' ? tr('al.startedBy', { name: s.byName || tr('al.anotherAgent') }) : '',
  ].filter(Boolean).join(' · ')
}

// ---- the sessions ----------------------------------------------------------------------------------------------------

function SessionsView({ onOpen, tabs, initialChat }: { onOpen: (s: AuditSession) => void; tabs: ReactNode; initialChat?: string }) {
  const tr = useTr()
  const words = useSettingsPageWords()
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<AuditFilterState>(initialChat ? { ...NO_FILTERS, chats: [initialChat] } : NO_FILTERS)
  const [rows, setRows] = useState<AuditSession[] | undefined>()
  const [total, setTotal] = useState(0)
  const [cursor, setCursor] = useState<string | undefined>()
  const [facets, setFacets] = useState<SessionsResult['facets']>()
  const [integrity, setIntegrity] = useState<AuditIntegrity | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [more, setMore] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const debounced = useDebounced(query, 200)
  useBarHeight(root, bar)

  const load = useCallback(async (opts: { append?: boolean } = {}) => {
    const id = ++request.current
    try {
      const out = await listSessions({ query: debounced, filters, ...(opts.append && cursor ? { cursor } : {}), ...(opts.append ? {} : { facets: true }) })
      if (id !== request.current) return
      setError(undefined)
      setRows((prev) => (opts.append && prev ? [...prev, ...out.sessions.filter((e) => !prev.some((p) => p.runId === e.runId))] : out.sessions))
      setTotal(out.total)
      setCursor(out.nextCursor)
      if (out.facets) setFacets(out.facets)
      setIntegrity(out.integrity)
    } catch {
      if (id !== request.current) return
      setError(tr('al.error'))
      setRows((prev) => prev ?? [])
    } finally {
      if (id === request.current) setMore(false)
    }
  }, [debounced, filters, cursor, tr])
  useEffect(() => { void load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [debounced, filters])
  // new sessions arrive while the page is open elsewhere: look again when it is shown or focused (only while the person is still at the top)
  useEffect(() => {
    const again = () => { if (document.visibilityState !== 'hidden' && (rows?.length ?? 0) <= SESSIONS_PAGE) void load() }
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again) }
  })

  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = end.current
    if (!el || !cursor || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting) && !more) { setMore(true); void load({ append: true }) } }, { rootMargin: '240px' })
    io.observe(el)
    return () => io.disconnect()
  }, [cursor, rows, more, load])

  const walk = useListKeys(root, search)
  const loaded = rows !== undefined
  const none = loaded && rows.length === 0
  const word = debounced.trim()
  const filtered = filtersActive(filters) || word !== ''
  // nothing to export from an empty history
  const choices: ExportChoice[] = !loaded || (none && !filtered) ? [] : [
    ...(filtered && rows && rows.length ? [{ id: 'shown', label: tr('al.x.sessionsShown', { sessions: sessionsWord(rows.length) }), scope: { runIds: rows.slice(0, 200).map((s) => s.runId) } }] : []),
    { id: 'all', label: tr('al.x.everything'), scope: { all: true as const } },
  ]

  return (
    <div ref={root} className="ap-activity ap-audit lib" data-testid="audit-page" data-view="sessions" onKeyDown={walk}>
      <header className="lib-head">
        <div><h1 className="ap-page-title">{words.title || tr('aciraSettings.auditlog')}</h1><p className="ap-page-lede">{words.lede || tr('aciraSettings.lede.auditlog')}</p></div>
        <div className="lib-head-actions"><AuditExport choices={choices} /></div>
      </header>
      {tabs}
      <div className="lib-toolbar" ref={bar}>
        <label className="lib-search">
          <Search size={14} />
          <input ref={search} className="ab-input" aria-label={tr('al.search')} placeholder={tr('al.search')} value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') } }} />
          {query ? <button type="button" className="lib-icon" aria-label={tr('lib.clearSearch')} onClick={() => { setQuery(''); search.current?.focus({ preventScroll: true }) }}><X size={14} /></button> : <kbd>/</kbd>}
        </label>
        <AuditFilters value={filters} onChange={setFilters} facets={facets} chats />
      </div>

      {error && <p className="ap-activity__error" role="alert">{error}</p>}
      <Integrity value={integrity} />
      {!loaded && !error && <ListSkeleton />}
      {none && !error && (
        filtered ? (
          <div className="lib-empty" data-testid="audit-nomatch">
            <h2>{word ? tr('al.nomatch.q', { query: word }) : tr('al.nomatch.filters')}</h2>
            <p>{word ? tr('al.nomatch.word') : tr('al.nomatch.fewer')}</p>
            <div className="lib-empty-actions"><button type="button" className="acira-button acira-button-secondary" onClick={() => { setQuery(''); setFilters(NO_FILTERS); search.current?.focus({ preventScroll: true }) }}>{word ? tr('lib.clearSearch') : tr('al.clearFilters')}</button></div>
          </div>
        ) : (
          <div className="ap-activity__empty" role="status" data-testid="audit-empty">
            <PageGlyph name="ClipboardCheck" />
            <b>{tr('al.empty.title')}</b>
            <small>{tr('al.empty.line')}</small>
          </div>
        )
      )}
      {loaded && rows.length > 0 && (
        <>
          <SessionRows sessions={rows} mode="open" onOpen={onOpen} onOpenChat={openChat} onWatch={(s) => watch(s, 0)} />
          <div ref={end} aria-hidden="true" />
          {cursor && (
            <div className="ap-activity__more">
              <button type="button" className="acira-button acira-button-secondary" disabled={more} onClick={() => { setMore(true); void load({ append: true }) }}>{more ? tr('webApps.loading') : tr('al.more', { count: Math.max(0, total - rows.length) })}</button>
            </div>
          )}
          <Retention />
        </>
      )}
    </div>
  )
}

// ---- one session -----------------------------------------------------------------------------------------------------

function SessionView({ runId, onBack }: { runId: string; onBack: () => void }) {
  const tr = useTr()
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<AuditFilterState>(NO_FILTERS)
  const [quiet, setQuiet] = useState(true)
  const [session, setSession] = useState<AuditSession | undefined>()
  const [rows, setRows] = useState<AuditRow[] | undefined>()
  const [total, setTotal] = useState(0)
  const [facets, setFacets] = useState<StepsResult['facets']>()
  const [error, setError] = useState<string | undefined>()
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const lastSelected = useRef<AuditRow | undefined>(undefined)
  const root = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const debounced = useDebounced(query, 200)
  useBarHeight(root, bar)

  const load = useCallback(async () => {
    const id = ++request.current
    try {
      let cursor: string | undefined
      const all: AuditRow[] = []
      for (let page = 0; page < 12; page++) {
        const out = await listSteps({ runId, query: debounced, filters, quiet, ...(cursor ? { cursor } : {}) })
        if (id !== request.current) return
        all.push(...out.rows)
        if (page === 0) { setSession(out.session); setFacets(out.facets); setTotal(out.total) }
        setRows([...all])
        cursor = out.nextCursor
        if (!cursor || all.length >= STEPS_MAX) break
      }
      setError(undefined)
    } catch {
      if (id !== request.current) return
      setError(tr('al.error'))
      setRows((prev) => prev ?? [])
    }
  }, [runId, debounced, filters, quiet, tr])
  useEffect(() => { void load() }, [load])
  // a session that is still running keeps filling: look again when the page is shown or focused
  useEffect(() => {
    const again = () => { if (document.visibilityState !== 'hidden' && session && isRunning(session)) void load() }
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again) }
  })

  const selected = rows?.find((r) => r.id === selectedId)
  if (selected) lastSelected.current = selected
  const walk = useListKeys(root, search)
  const loaded = rows !== undefined
  const word = debounced.trim()
  const filtered = filtersActive(filters) || word !== '' || !quiet
  const none = loaded && rows.length === 0

  const choices = useMemo<ExportChoice[]>(
    () => [
      { id: 'session', label: tr('al.x.session'), scope: { runIds: [runId] } },
      ...(filtered ? [{ id: 'shown', label: tr('al.x.shown', { rows: rowsWord(total) }), scope: { run: { runId, query: debounced, filters, quiet } } }] : []),
      { id: 'all', label: tr('al.x.everything'), scope: { all: true as const } },
    ],
    [runId, filtered, total, debounced, filters, quiet, tr],
  )

  const stepRow = (r: AuditRow) => {
    const decision = rowWord(r)
    const on = r.id === selectedId
    const sub = rowSub(r)
    const text = rowText(r, session?.by)
    const canWatch = !!session?.hasRecording && r.seq > 0
    const at = offsetOf(r.offsetMs)
    return (
      <div className="lib-row ap-audit__step" data-selected={on || undefined} data-testid="audit-step" data-kind={r.kind} data-group={r.group} data-decision={r.decision}>
        <button type="button" className="lib-open" data-lib-stop aria-pressed={on} title={sub ? `${text} · ${sub}` : text} onClick={() => setSelectedId(on ? undefined : r.id)}>
          <time className="ap-audit__off" dateTime={new Date(r.at).toISOString()} title={timeOf(r.at)}>{at}</time>
          <AuditGlyph kind={r.kind} className="lib-site" />
          <span className="lib-text"><span className="lib-title" dir="auto">{text}</span>{sub && <span className="lib-host">{sub}</span>}</span>
        </button>
        <span className="lib-trail">
          <span className="ap-audit__end" data-watch={canWatch || undefined}>
            {decision && <span className="ap-activity__decision" data-tone={decision.tone}>{decision.text}</span>}
            {canWatch && session && (
              <button type="button" className="ap-audit__watchbtn" aria-label={tr('al.watchAtAria', { time: at })} onClick={() => watch(session, r.seq)}><Play size={14} aria-hidden="true" />{tr('al.watchAt', { time: at })}</button>
            )}
          </span>
        </span>
      </div>
    )
  }

  const s = session
  const meta = s ? sessionMeta(s) : ''

  return (
    <div ref={root} className="ap-activity ap-audit lib" data-testid="audit-page" data-view="session" data-drawer={!!selected || undefined} onKeyDown={walk}>
      <header className="lib-head ap-audit__head">
        <div className="ap-audit__title">
          <button type="button" className="ap-audit__back" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" />{tr('al.allSessions')}</button>
          <h1 title={s?.chatTitle}>{s?.chatTitle ?? tr('al.sessionFallback')}</h1>
          <p>{meta || ' '}{s && !s.hasRecording && <>{meta ? ' · ' : ''}<span data-testid="audit-no-recording">{tr('al.noRecording')}</span></>}</p>
          <div className="ap-audit__acts">
            {s && <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => openChat(s)}>{tr('al.openChat')}</button>}
            <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void openBacktest({ runIds: [runId] })}>{tr('al.backtestThis')}</button>
            <AuditExport choices={choices} />
          </div>
        </div>
      </header>
      <div className="lib-toolbar" ref={bar}>
        <label className="lib-search">
          <Search size={14} />
          <input ref={search} className="ab-input" aria-label={tr('al.searchSession')} placeholder={tr('al.searchSession')} value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') } }} />
          {query ? <button type="button" className="lib-icon" aria-label={tr('lib.clearSearch')} onClick={() => { setQuery(''); search.current?.focus({ preventScroll: true }) }}><X size={14} /></button> : <kbd>/</kbd>}
        </label>
        <AuditFilters value={filters} onChange={setFilters} facets={facets} quiet={{ on: quiet, onChange: setQuiet }} />
      </div>

      {error && <p className="ap-activity__error" role="alert">{error}</p>}
      {!loaded && !error && <ListSkeleton rows={4} />}
      {none && !error && (
        <div className="lib-empty" data-testid="audit-nomatch">
          <h2>{word ? tr('al.nomatch.q', { query: word }) : filtered ? tr('al.nomatch.filters') : tr('al.noSteps')}</h2>
          {filtered && <p>{word ? tr('al.nomatch.word') : tr('al.nomatch.fewer')}</p>}
          {filtered && <div className="lib-empty-actions"><button type="button" className="acira-button acira-button-secondary" onClick={() => { setQuery(''); setFilters(NO_FILTERS); setQuiet(true); search.current?.focus({ preventScroll: true }) }}>{tr('al.clearFilters')}</button></div>}
        </div>
      )}
      {loaded && rows.length > 0 && (
        <>
          <p className="ap-audit__count" role="status">{total === rows.length && !filtered ? tr('al.stepsInOrder', { steps: stepsWord(total) }) : tr('al.stepsMatch', { count: total })}</p>
          <WindowedList items={rows} keyOf={(r) => r.id} row={stepRow} label={tr('al.stepsLabel')} testId="audit-steps" />
          <Retention />
        </>
      )}
      {s && <StepDrawer row={selected} session={s} onClose={() => setSelectedId(undefined)} onWatch={(r) => watch(s, r.seq)} onOpenRule={() => openSettings('rules')} />}
    </div>
  )
}
