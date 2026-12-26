// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Audit log > Recordings (R101 W-REC, founder W5): every recorded run of every chat in one place, newest first, in the Audit log's own page family (History's rows, the quiet chips,
// the same search). Watch opens that chat's replay (inert: nothing runs), Open chat goes to the conversation, Delete removes the pictures of a run from this computer (asks first; the steps stay in
// the Audit log and the chat stays until it is deleted). A header line says how much room the recordings take and when they are deleted by themselves (the Privacy & recording choice).
// Select several rows to delete them together; "Delete all recordings…" asks once for everything. A run that is still going is never deleted.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Search, X } from '../../ui/icons'
import { ipc } from '../../ipc/client'
import { openSettings, showToast, useApp } from '../../state/app'
import { useSettingsPageWords } from '../../settings/pageWords'
import { tr, useTr } from '../../ui/tr'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { watchFromHere } from '../activity/seeIn'
import { AuditFilters } from './AuditFilters'
import { deleteAllRecordings, deleteRecordings, listRecordings, recordingsUsage, SESSIONS_PAGE } from './api'
import { PageGlyph } from './glyphs'
import { useBarHeight, useDebounced, useListKeys } from './hooks'
import { filtersActive, NO_FILTERS, sizeWord, type AuditFilterState, type RecordingRow, type RecordingsDeleted, type RecordingsResult, type RecordingsUsage } from './model'
import { RecordingRows } from './RecordingRows'

/** The id a Settings search result for "Recordings" scrolls to (SettingsSheet scrolls to a `settings-section-` anchor); the Audit log opens this view for it. */
export const RECORDINGS_ANCHOR = 'settings-section-auditlog-recordings'

type Ask = { kind: 'one'; ids: string[] } | { kind: 'many'; ids: string[] } | { kind: 'all' }

const openChat = (r: { chatId: string }) => {
  if (!r.chatId) return
  void ipc().invoke<{ ok?: boolean } | undefined>('shell.expand', { showChat: r.chatId }).then((out) => { if (out && out.ok === false) showToast(tr('al.chatFail')) }, () => showToast(tr('al.chatFail')))
}
const watch = (r: RecordingRow) => { void watchFromHere({ chatId: r.chatId, runId: r.runId, step: 0 }).then((ok) => { if (!ok) showToast(tr('al.replayFail')) }) }

/** The retention line with its one link: one catalog message with a {link} slot, so a language puts the link where its grammar wants it. */
const LINK = '\u0001'
function Retention({ days }: { days: number }) {
  const tr = useTr()
  const [before, after = ''] = tr('rec.retention', { days, link: LINK }).split(LINK)
  return (
    <p className="ap-audit__note ap-rec__retention" data-testid="recordings-retention">
      {before}<button type="button" className="ap-activity__fact-link" onClick={() => openSettings('privacy')}>{tr('rec.change')}</button>{after}
    </p>
  )
}

export function RecordingsView({ tabs }: { tabs: ReactNode }) {
  const tr = useTr()
  const words = useSettingsPageWords()
  const recordingOn = useApp((st) => st.settings.recordingEnabled === true)
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<AuditFilterState>(NO_FILTERS)
  const [rows, setRows] = useState<RecordingRow[] | undefined>()
  const [total, setTotal] = useState(0)
  const [cursor, setCursor] = useState<string | undefined>()
  const [facets, setFacets] = useState<RecordingsResult['facets']>()
  const [usage, setUsage] = useState<RecordingsUsage | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [more, setMore] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set())
  const [ask, setAsk] = useState<Ask | undefined>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const debounced = useDebounced(query, 200)
  useBarHeight(root, bar)

  const refreshUsage = useCallback(() => { void recordingsUsage().then(setUsage, () => undefined) }, [])
  const load = useCallback(async (opts: { append?: boolean } = {}) => {
    const id = ++request.current
    try {
      const out = await listRecordings({ query: debounced, filters, ...(opts.append && cursor ? { cursor } : {}), ...(opts.append ? {} : { facets: true }) })
      if (id !== request.current) return
      setError(undefined)
      setRows((prev) => (opts.append && prev ? [...prev, ...out.recordings.filter((e) => !prev.some((p) => p.runId === e.runId))] : out.recordings))
      setTotal(out.total)
      setCursor(out.nextCursor)
      if (out.facets) setFacets(out.facets)
    } catch {
      if (id !== request.current) return
      setError(tr('al.error'))
      setRows((prev) => prev ?? [])
    } finally {
      if (id === request.current) setMore(false)
    }
  }, [debounced, filters, cursor, tr])
  useEffect(() => { void load(); refreshUsage() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [debounced, filters])
  // a run finishes (or another window deletes) while the page is open elsewhere: look again when it is shown or focused, while the person is still at the top
  useEffect(() => {
    const again = () => { if (document.visibilityState !== 'hidden' && !ask && (rows?.length ?? 0) <= SESSIONS_PAGE) { void load(); refreshUsage() } }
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
  const deletable = useMemo(() => (rows ?? []).filter((r) => !r.live), [rows])
  const chosen = useMemo(() => [...picked].filter((id) => rows?.some((r) => r.runId === id && !r.live)), [picked, rows])

  const toggle = (r: RecordingRow) => setPicked((prev) => { const next = new Set(prev); if (next.has(r.runId)) next.delete(r.runId); else next.add(r.runId); return next })
  const confirm = async () => {
    if (!ask) return
    setBusy(true)
    setFailed(false)
    try {
      const out: RecordingsDeleted = ask.kind === 'all' ? await deleteAllRecordings() : await deleteRecordings(ask.ids)
      const kept = out.skipped.filter((s) => s.reason === 'busy').length
      showToast([tr('rec.deleted', { count: out.runs, size: sizeWord(out.bytes) }), kept ? tr('rec.kept', { count: kept }) : ''].filter(Boolean).join(' · '))
      setAsk(undefined)
      setPicked(new Set())
      setUsage(out.usage)
      void load()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const askLine = ask?.kind === 'one' ? tr('rec.confirmOne') : ask?.kind === 'many' ? tr('rec.confirmMany', { count: ask.ids.length }) : ask ? tr('rec.confirmAll') : ''
  const askButton = ask?.kind === 'one' ? tr('rec.confirmOneBtn') : ask?.kind === 'many' ? tr('rec.confirmManyBtn', { count: ask.ids.length }) : tr('rec.confirmAllBtn')
  const days = usage?.retentionDays ?? 14

  return (
    <div ref={root} id={RECORDINGS_ANCHOR} className="ap-activity ap-audit ap-rec lib" data-testid="recordings-page" data-view="recordings" onKeyDown={walk}>
      <header className="lib-head">
        <div><h1 className="ap-page-title">{words.title || tr('aciraSettings.auditlog')}</h1><p className="ap-page-lede">{words.lede || tr('aciraSettings.lede.auditlog')}</p></div>
      </header>
      {tabs}
      <div className="lib-toolbar" ref={bar}>
        <label className="lib-search">
          <Search size={14} />
          <input ref={search} className="ab-input" aria-label={tr('rec.search')} placeholder={tr('rec.search')} value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') } }} />
          {query ? <button type="button" className="lib-icon" aria-label={tr('lib.clearSearch')} onClick={() => { setQuery(''); search.current?.focus({ preventScroll: true }) }}><X size={14} /></button> : <kbd>/</kbd>}
        </label>
        <AuditFilters value={filters} onChange={setFilters} facets={facets} chats recordings />
      </div>

      {ask ? (
        <div className="ap-rec__bar ap-rec__confirm" role="alertdialog" aria-label={askButton} data-testid="recordings-confirm">
          <p>{askLine}</p>
          <div className="ap-rec__bar-actions">
            <button type="button" className="ap-btn acira-button acira-button-danger ap-btn--danger" disabled={busy} onClick={() => void confirm()}>{askButton}</button>
            <button type="button" className="ap-btn acira-button acira-button-secondary" disabled={busy} onClick={() => { setAsk(undefined); setFailed(false) }}>{tr('dialog.cancel')}</button>
          </div>
          {failed && <p className="ap-activity__error" role="alert">{tr('rec.deleteFail')}</p>}
        </div>
      ) : chosen.length > 0 ? (
        <div className="ap-rec__bar ap-rec__selection" data-testid="recordings-selection">
          <p><b>{tr('rec.selected', { count: chosen.length })}</b></p>
          <div className="ap-rec__bar-actions">
            {chosen.length < deletable.length && <button type="button" className="ap-btn acira-button acira-button-quiet" onClick={() => setPicked(new Set(deletable.map((r) => r.runId)))}>{tr('rec.selectAll')}</button>}
            <button type="button" className="ap-btn acira-button acira-button-quiet" onClick={() => setPicked(new Set())}>{tr('rec.clearSelection')}</button>
            <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger" onClick={() => setAsk({ kind: 'many', ids: chosen })}>{tr('rec.deleteSelected')}</button>
          </div>
        </div>
      ) : (usage ? usage.frames > 0 || (rows?.length ?? 0) > 0 : false) ? (
        <div className="ap-rec__bar" data-testid="recordings-summary">
          <div className="ap-rec__sum">
            <p><b>{tr('rec.summary', { count: usage?.runs ?? 0, size: sizeWord(usage?.bytes ?? 0) })}</b></p>
            <Retention days={days} />
          </div>
          <div className="ap-rec__bar-actions">
            <button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger" disabled={!usage || usage.frames === 0} onClick={() => setAsk({ kind: 'all' })}>{tr('rec.deleteAll')}</button>
          </div>
        </div>
      ) : null}

      {error && <p className="ap-activity__error" role="alert">{error}</p>}
      {!loaded && !error && <ListSkeleton rows={4} />}
      {none && !error && (
        filtered ? (
          <div className="lib-empty" data-testid="recordings-nomatch">
            <h2>{word ? tr('al.nomatch.q', { query: word }) : tr('al.nomatch.filters')}</h2>
            <p>{word ? tr('al.nomatch.word') : tr('al.nomatch.fewer')}</p>
            <div className="lib-empty-actions"><button type="button" className="acira-button acira-button-secondary" onClick={() => { setQuery(''); setFilters(NO_FILTERS); search.current?.focus({ preventScroll: true }) }}>{word ? tr('lib.clearSearch') : tr('al.clearFilters')}</button></div>
          </div>
        ) : (
          <div className="ap-activity__empty" role="status" data-testid="recordings-empty">
            <PageGlyph name="Video" />
            <b>{tr('rec.empty.title')}</b>
            <small>{recordingOn ? tr('rec.empty.on') : tr('rec.empty.off')}</small>
            {!recordingOn && <div className="lib-empty-actions"><button type="button" className="acira-button acira-button-secondary" onClick={() => openSettings('privacy')}>{tr('rec.empty.settings')}</button></div>}
          </div>
        )
      )}
      {loaded && rows.length > 0 && (
        <>
          <RecordingRows recordings={rows} picked={picked} onToggle={toggle} onWatch={watch} onOpenChat={openChat} onDelete={(r) => setAsk({ kind: 'one', ids: [r.runId] })} />
          <div ref={end} aria-hidden="true" />
          {cursor && (
            <div className="ap-activity__more">
              <button type="button" className="acira-button acira-button-secondary" disabled={more} onClick={() => { setMore(true); void load({ append: true }) }}>{more ? tr('webApps.loading') : tr('al.more', { count: Math.max(0, total - rows.length) })}</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
