// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Acira > Activity (R101 UI-5, spec 105 §2.21, board 15): everything Acira's agent did, across tasks, and why. It is the browser's own History page in
// anatomy (head with a button, search, sticky day sections, 40px rows, hover actions, History's empty and no-match states) with quiet filter chips, a detail card and an
// export. Read-only: it lists what the ledger recorded; it never runs, retries or changes anything. Passwords, card numbers and typed values are never in it.
import '@browser/features/library.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Globe, Play, Search, X } from '../../ui/icons'
import { openSettings, showToast } from '../../state/app'
import { ipc } from '../../ipc/client'
import { tr, sayText, useTr } from '../../ui/tr'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { useSettingsPageWords } from '../../settings/pageWords'
import { ActivityDrawer } from './ActivityDrawer'
import { ActivityFilters } from './ActivityFilters'
import { ExportMenu } from './ExportMenu'
import { ActivityGlyph } from './icons'
import { listActivity, PAGE_SIZE } from './api'
import { takeActivityFocus, watchFromHere } from './seeIn'
import { DECISION_TONE, DECISION_WORD, entryForStep, filtersActive, groupByDay, NO_FILTERS, rowSub, timeOf, type ActivityEntry, type ActivityFilterState, type ActivityListResult } from './model'
import './activity.css'

const TITLE = 'Activity'
const LEDE = tr("aciraSettings.lede.activity")
/** The page view is at least this wide: the card docks beside the list (the page slides left); narrower, it is a sheet over the list. */
const DOCK_FROM = 1216

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return v
}

const viewWidth = (): number => (typeof document === 'undefined' ? 0 : document.documentElement.clientWidth || window.innerWidth)

export function ActivitySection() {
  useTr() // re-renders when the browser language changes
  const words = useSettingsPageWords()
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<ActivityFilterState>(NO_FILTERS)
  const [rows, setRows] = useState<ActivityEntry[] | undefined>()
  const [total, setTotal] = useState(0)
  const [cursor, setCursor] = useState<string | undefined>()
  const [facets, setFacets] = useState<ActivityListResult['facets']>()
  const [error, setError] = useState<string | undefined>()
  const [more, setMore] = useState(false)
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const lastSelected = useRef<ActivityEntry | undefined>(undefined)
  const pendingEntry = useRef<{ chatId: string; runId: string; step: number } | undefined>(undefined)
  const scrollToSelected = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const debounced = useDebounced(query, 200)

  const load = useCallback(async (opts: { append?: boolean } = {}) => {
    const id = ++request.current
    try {
      const out = await listActivity({ query: debounced, filters, ...(opts.append && cursor ? { cursor } : {}), ...(opts.append ? {} : { facets: true }) })
      if (id !== request.current) return
      setError(undefined)
      // a replay row's link: this is the list of its task (the focus filter is the one this load ran with), so its entry is in it or there is none
      const want = pendingEntry.current
      if (want && !opts.append && filters.tasks.includes(want.chatId)) {
        pendingEntry.current = undefined
        const hit = entryForStep(out.entries, want.runId, want.step)
        if (hit) { setSelectedId(hit.id); scrollToSelected.current = true }
      }
      setRows((prev) => (opts.append && prev ? [...prev, ...out.entries.filter((e) => !prev.some((p) => p.id === e.id))] : out.entries))
      setTotal(out.total)
      setCursor(out.nextCursor)
      if (out.facets) setFacets(out.facets)
    } catch {
      if (id !== request.current) return
      setError(tr("pn.activity.ActivitySection.couldnTLoadTheActivity"))
      setRows((prev) => prev ?? [])
    } finally {
      if (id === request.current) setMore(false)
    }
  }, [debounced, filters, cursor])

  // a new search or filter starts again from the newest entry
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, filters])
  // "See in Activity" on a task's Details asked for this task: filter to it (once)
  useEffect(() => {
    let alive = true
    const take = () => void takeActivityFocus().then((focus) => {
      if (!alive || !focus) return
      // a replay step row asked for ONE entry: it is picked as soon as the task's own list has arrived (load, below)
      pendingEntry.current = focus.runId !== undefined && focus.step !== undefined ? { chatId: focus.chatId, runId: focus.runId, step: focus.step } : undefined
      setFilters({ ...NO_FILTERS, tasks: [focus.chatId] })
      setQuery('')
    })
    take()
    window.addEventListener('focus', take)
    return () => { alive = false; window.removeEventListener('focus', take) }
  }, [])
  // new activity arrives while the page is open elsewhere: the page looks again when it is shown or focused (only while the person is still at the top)
  useEffect(() => {
    const again = () => { if (document.visibilityState !== 'hidden' && (rows?.length ?? 0) <= PAGE_SIZE) void load() }
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again) }
  })

  const days = useMemo(() => groupByDay(rows ?? []), [rows])
  // the entry a replay row linked to comes into view (once; the list is the one that scrolls)
  useEffect(() => {
    if (!scrollToSelected.current || !selectedId || !rows?.some((e) => e.id === selectedId)) return
    scrollToSelected.current = false
    root.current?.querySelector<HTMLElement>('.lib-row[data-selected]')?.scrollIntoView?.({ block: 'center' })
  }, [selectedId, rows])
  const selected = rows?.find((e) => e.id === selectedId)
  if (selected) lastSelected.current = selected

  // the day headings stick under the toolbar: its real height is the offset
  useLayoutEffect(() => {
    const el = bar.current, host = root.current
    if (!el || !host) return
    const set = () => host.style.setProperty('--ap-act-bar', `${el.offsetHeight}px`)
    set()
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(set)
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])

  // room beside the list: the page slides left and the card docks (never over a row); otherwise the card is a sheet
  const [width, setWidth] = useState(viewWidth)
  useEffect(() => {
    const on = () => setWidth(viewWidth())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  const dock = !!selected && width >= DOCK_FROM
  const shift = Math.max(0, Math.min(792 - width / 2, (width - 800) / 2 - 16))

  // load more when the end of the list comes into view
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = end.current
    if (!el || !cursor || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting) && !more) { setMore(true); void load({ append: true }) } }, { rootMargin: '240px' })
    io.observe(el)
    return () => io.disconnect()
  }, [cursor, rows, more, load])

  const walk = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === '/' && document.activeElement !== search.current && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName)) { e.preventDefault(); search.current?.focus({ preventScroll: true }); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const t = e.target as HTMLElement
    if (t.tagName === 'INPUT') { if (e.key === 'ArrowDown') { const first = root.current?.querySelector<HTMLElement>('[data-lib-stop]'); if (first) { e.preventDefault(); first.focus() } } return }
    const stops = [...(root.current?.querySelectorAll<HTMLElement>('[data-lib-stop]') ?? [])]
    const at = stops.indexOf(t)
    if (at < 0) return
    e.preventDefault()
    const next = stops[at + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next) next.focus(); else if (e.key === 'ArrowUp') search.current?.focus({ preventScroll: true })
  }

  // Settings is another surface than the chat: the browser opens the task's own tab (a chat that has one is selected, never a second tab), and the replay opens there at the step
  const openTask = (e: ActivityEntry) => {
    if (!e.chatId) return
    void ipc().invoke<{ ok?: boolean } | undefined>('shell.expand', { showChat: e.chatId }).then((r) => { if (r && r.ok === false) showToast(tr("pn.activity.ActivitySection.thatTaskCouldNotBe")) }, () => showToast(tr("pn.activity.ActivitySection.thatTaskCouldNotBe")))
  }
  const watch = (e: ActivityEntry) => { if (e.runId) void watchFromHere(e).then((ok) => { if (!ok) showToast(tr("al.replayFail")) }) }
  const loaded = rows !== undefined
  const none = loaded && rows.length === 0
  const filtered = filtersActive(filters) || debounced.trim() !== ''

  const rowFor = (e: ActivityEntry) => (
    <div className="lib-row" key={e.id} data-selected={e.id === selectedId || undefined} data-testid="activity-row" data-decision={e.decision}>
      <button type="button" className="lib-open" data-lib-stop aria-pressed={e.id === selectedId} title={`${sayText(e.say, e.sentence)} · ${rowSub(e)}`} onClick={() => setSelectedId(e.id === selectedId ? undefined : e.id)}>
        <Globe size={16} className="lib-site" aria-hidden="true" />
        <span className="lib-text"><span className="lib-title">{sayText(e.say, e.sentence)}</span><span className="lib-host">{rowSub(e)}</span></span>
      </button>
      <span className="lib-trail">
        <span className="ap-activity__decision" data-tone={DECISION_TONE[e.decision]}>{DECISION_WORD[e.decision]}</span>
        <span className="ap-activity__when">
          <time className="lib-time" dateTime={new Date(e.at).toISOString()}>{timeOf(e.at)}</time>
          {e.runId && (
            <span className="lib-actions">
              <button type="button" className="lib-icon" aria-label={tr("pn.activity.ActivitySection.openTheTask", { taskTitle: e.taskTitle })} title={tr("pn.activity.ActivityDrawer.openTask")} onClick={() => openTask(e)}><ArrowUpRight size={14} /></button>
              <button type="button" className="lib-icon" aria-label={tr("pn.activity.ActivitySection.watchTheReplayFromThis")} title={tr("pn.activity.ActivityDrawer.watchFromHere")} onClick={() => watch(e)}><Play size={14} /></button>
            </span>
          )}
        </span>
      </span>
    </div>
  )

  return (
    <div ref={root} className="ap-activity lib" data-testid="activity-page" data-dock={dock || undefined} data-drawer={!!selected || undefined} style={{ ['--ap-act-shift' as string]: `${shift}px` }} onKeyDown={walk}>
      <header className="lib-head">
        <div><h1 className="ap-page-title">{words.title || TITLE}</h1><p className="ap-page-lede">{words.lede || LEDE}</p></div>
        <div className="lib-head-actions"><ExportMenu {...(selected && selected.runId ? { task: { runId: selected.runId, title: selected.taskTitle || 'this task' } } : {})} /></div>
      </header>
      <div className="lib-toolbar" ref={bar}>
        <label className="lib-search">
          <Search size={14} />
          <input ref={search} className="ab-input" aria-label={tr("pn.activity.ActivitySection.searchActivity")} placeholder={tr("pn.activity.ActivitySection.searchActivity")} value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') } }} />
          {query ? <button type="button" className="lib-icon" aria-label={tr("shortcuts.clearSearch")} onClick={() => { setQuery(''); search.current?.focus({ preventScroll: true }) }}><X size={14} /></button> : <kbd>/</kbd>}
        </label>
        <ActivityFilters value={filters} onChange={setFilters} facets={facets} />
      </div>

      {error && <p className="ap-activity__error" role="alert">{error}</p>}
      {!loaded && !error && <ListSkeleton />}
      {none && !error && (
        filtered ? (
          <div className="lib-empty" data-testid="activity-nomatch">
            <h2>{debounced.trim() ? tr("pn.activity.ActivitySection.nothingMatches", { trim: debounced.trim() }) : tr("al.nomatch.filters")}</h2>
            <p>{debounced.trim() ? tr("al.nomatch.word") : tr("al.nomatch.fewer")}</p>
            <div className="lib-empty-actions"><button type="button" className="acira-button acira-button-secondary" onClick={() => { setQuery(''); setFilters(NO_FILTERS); search.current?.focus({ preventScroll: true }) }}>{debounced.trim() ? tr("shortcuts.clearSearch") : tr("al.clearFilters")}</button></div>
          </div>
        ) : (
          <div className="ap-activity__empty" role="status" data-testid="activity-empty">
            <ActivityGlyph size={20} />
            <b>{tr("pn.activity.ActivitySection.noActivityYet")}</b>
            <small>{tr("pn.activity.ActivitySection.whenAciraDoesATask")}</small>
          </div>
        )
      )}
      {loaded && rows.length > 0 && (
        <div className="lib-days">
          {days.map((g, i) => (
            <section key={g.key} className="lib-section" aria-label={g.label} data-day data-lead={i === 0 || undefined}>
              <header className="lib-section-head"><h2>{g.label}</h2><span className="lib-section-count">{g.items.length}</span></header>
              <div className="lib-list">{g.items.map(rowFor)}</div>
            </section>
          ))}
          <div ref={end} aria-hidden="true" />
          {cursor && (
            <div className="ap-activity__more">
              <button type="button" className="acira-button acira-button-secondary" disabled={more} onClick={() => { setMore(true); void load({ append: true }) }}>{more ? tr("webApps.loading") : tr("pn.activity.ActivitySection.showEarlierActivityMore", { count: Math.max(0, total - rows.length) })}</button>
            </div>
          )}
        </div>
      )}

      <ActivityDrawer entry={selected} onClose={() => setSelectedId(undefined)} onOpenTask={openTask} onWatch={watch} onOpenRule={() => openSettings('rules')} />
    </div>
  )
}
