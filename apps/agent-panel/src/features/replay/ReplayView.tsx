// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS apps/claw-app/screens/replay/ReplayPanel.tsx @ a7e536e (Copyright 2025 BrowserOS, AGPL-3.0-or-later).
// Modified for Acira: the recording is the flight recorder's JPEG frames (acira-agent://frames/...), not an rrweb session.
// Watching never re-runs anything: this view only reads frames and events that were saved while the agent worked.
import { saveEvidence } from '../../run/audit'
import { humanTitle } from '../../chats/humanTitle'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { ProfileRef } from '@contracts'
import { ArrowDown, ArrowDownToLine, ArrowLeft, ArrowUpRight, Ban, Check, CheckCircle2, ChevronRight, Clock, Ellipsis, Eye, FileCheck2, Film, Globe, Hand, KeyRound, Lock, LockOpen, Pencil, Plus, Search, ShieldCheck, X, type LucideIcon } from '@/ui/icons'
import { ipc } from '../../ipc/client'
import { boxStyle } from '../../approvals/Frame'
import { frameUrl } from '../../ipc/frames'
import { seeInActivity } from '../activity/seeIn'
import { takeReplayStep } from '../activity/watchFrom'
import { newChat, openSettings, useApp } from '../../state/app'
import { PrincipalChip } from '../../ui/PrincipalChip'
import { SensitiveTile } from '../../ui/SensitiveTile'
import { tr, trRich, currentLocale, sayText } from '../../ui/tr'
import { ProfileBadge } from '../../ui/ProfileBadge'
import { PlaybackTransport } from './PlaybackTransport'
import { answeredRequests, marksBySource, replayMarks, type MarkKind, type ReplayMark } from './marks'
import { MARK_ICON } from './markIcons'
import { buildTimeline, describeMarker, formatTime, normalizePlan, startOf, stateAt, tabHostAt, type MarkerTone, type ReplayFrameRef, type ReplayMarker, type ReplayPlan, type ReplayStep } from './plan'
import { pointerAt } from './pointer'
import { stepSpeed } from './speedPref'
import { usePlayback } from './use-playback'
import { closeLargePicture, LARGE_CLOSED_EVENT, openLargePicture } from '../../approvals/lightboxOpen'
import './replay.css'

export const REPLAY_NOTE = tr("pn.replay.ReplayView.snapshotsFromTheRealRun")

type Load = { status: 'loading' } | { status: 'error' } | { status: 'ready'; plan: ReplayPlan }

const kindWords = (kind: string): string => (/pre/.test(kind) ? tr("pn.replay.ReplayView.beforeTheAction") : /post/.test(kind) ? tr("pn.replay.ReplayView.afterTheAction") : /final/.test(kind) ? tr("pn.replay.ReplayView.finalPage") : 'Snapshot')

const MARKER_ICON: Partial<Record<ReplayMarker['kind'], LucideIcon>> = { approval: CheckCircle2, block: Ban, quarantine: ShieldCheck, takeover: Hand, grant: KeyRound, stop: Ban, wait: Clock }

type Row = { type: 'step'; at: number; step: ReplayStep; key: string } | { type: 'marker'; at: number; marker: ReplayMarker; key: string } | { type: 'checks'; at: number; key: string; rows: Array<Extract<Row, { type: 'marker' }>> }

/** REP-3: consecutive safety-check rows are one row ("Safety check x4") that opens to show them. */
function foldChecks(all: Array<Extract<Row, { type: 'step' | 'marker' }>>): Row[] {
  const out: Row[] = []
  for (const r of all) {
    const prev = out[out.length - 1]
    if (r.type === 'marker' && r.marker.kind === 'quarantine') {
      if (prev && prev.type === 'checks') { prev.rows.push(r); continue }
      if (prev && prev.type === 'marker' && prev.marker.kind === 'quarantine') { out[out.length - 1] = { type: 'checks', at: prev.at, key: `c${prev.key}`, rows: [prev, r] }; continue }
    }
    out.push(r)
  }
  return out
}

/** REP-3: a step that did not go through never reads as done ("Clicked button X" -> "Did not click X"), and says why when the person said no. */
export function stepWords(step: ReplayStep, afterDeny: boolean, trialClick = false): string {
  // the click a safety check makes in its sandbox while the question waits is logged as a click: when it happened as the question was raised and the answer was no, it reads as the trial it was
  if (afterDeny && trialClick && step.delivery === 'done' && step.kind === 'click') {
    const target = /['‘“"]([^'’”"]{1,60})['’”"]/.exec(step.summary)?.[0]
    return tr("pn.replay.ReplayView.triedInASandboxYou", { button: target ?? tr('say.el.on_page') })
  }
  if (step.delivery !== 'not_sent') return step.summary
  const suffix = afterDeny ? ` (${tr("pn.replay.ReplayView.suffixDenied")})` : step.verdict === 'block' ? ` (${tr("pn.replay.ReplayView.suffixBlocked")})` : ''
  const s = step.summary
  // in another language the sentence the core sent is said whole ("Nicht ausgeführt: ..."): the English verb below has no place in it
  if (currentLocale() !== 'en') return `${tr("pn.replay.ReplayView.notDone", { s: sayText(step.say, s) })}${suffix}`
  const m = /^(Clicked|Typed|Pressed|Selected|Opened|Filled|Submitted|Uploaded)\s+(.*)$/i.exec(s)
  const verb: Record<string, string> = { clicked: 'click', typed: 'type', pressed: 'press', selected: 'select', opened: 'open', filled: 'fill', submitted: 'submit', uploaded: 'upload' }
  // 17 Dec (founder: "Did not click generic"): a step recorded before the core said "an element on the page" still names the accessibility role of an element without a name
  const what = m ? (/^(?:generic|none|presentation|unknown)$/i.test(m[2]!) ? tr('say.el.on_page') : m[2]!.replace(/^(?:generic|none|presentation|unknown)(?= “)/i, tr('say.el.generic'))) : ''
  const base = m ? tr("pn.replay.ReplayView.didNot", { toLowerCase: verb[m[1]!.toLowerCase()], value: what }) : tr("pn.replay.ReplayView.notDone", { s: s })
  return `${base}${suffix}`
}

export function ReplayView({ runId, onClose, movedNote }: { runId: string; onClose?: () => void; movedNote?: { text: string; actionLabel: string; onAction: () => void } }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  // REP-6 (B1): while a replay is open it spans both panes of a split (it replaces the live site, the browser's ribbons stay); closing or unmounting gives them back
  useEffect(() => {
    void ipc().invoke('shell.expand', { replay: true }).catch(() => undefined)
    return () => { void ipc().invoke('shell.expand', { replay: false }).catch(() => undefined) }
  }, [])

  useEffect(() => {
    let live = true
    setLoad({ status: 'loading' })
    ipc().invoke('replay.get', { runId }).then((result) => {
      if (!live) return
      const plan = normalizePlan(result)
      setLoad(plan ? { status: 'ready', plan } : { status: 'error' })
    }, () => { if (live) setLoad({ status: 'error' }) })
    return () => { live = false }
  }, [runId, attempt])

  const protectedCount = load.status === 'ready' ? load.plan.frames.filter((f) => f.protected).length : 0
  const [exportAsk, setExportAsk] = useState(false)
  const save = (includeProtected: boolean) => { setExportAsk(false); void saveEvidence(runId, includeProtected ? { includeProtected: true } : {}) }
  const [more, setMore] = useState(false)
  // 90 §10: the replay replaces the thread under one header - Back, the chat's title, and `…` (Save evidence)
  const title = useApp(st => st.chats.find(c => c.id === st.chatId)?.title)
  const surface = useApp(st => st.surface)

  return (
    <section className="rp" aria-label={tr("pn.app.replay")}>
      <header className="ap-sheet__head rp-head">
        {onClose && <button type="button" className="ap-icon-btn" onClick={onClose} aria-label={tr("pn.replay.ReplayView.closeReplay")} title={tr("pn.chats.AllChats.backToTheChat")}><ArrowLeft size={16} /></button>}
        <h2 className="rp-title" dir="auto" title={title}>{title ? <><span className="ap-sr-only">{tr("pn.replay.ReplayView.replay")} </span>{humanTitle(title)}</> : tr("pn.app.replay")}</h2>
        {/* FIX3: a replay is never a dead end. The chat's own "New chat" (the same button as the chat head's: labelled on a page, the plus beside a site) is here too; the replay closes by itself when the other chat comes up (ReplaySheet) */}
        {onClose && (surface === 'page'
          ? <button type="button" className="ap-hbtn ap-pagehead__new" title={tr("agent.chats.newChat")} onClick={() => newChat()}><Plus size={16} /> {tr("agent.chats.newChat")}</button>
          : <button type="button" className="ap-icon-btn" aria-label={tr("agent.chats.newChat")} title={tr("agent.chats.newChat")} onClick={() => newChat()}><Plus size={16} /></button>)}
        <button type="button" className="ap-icon-btn" aria-label={tr("pn.replay.ReplayView.moreForThisReplay")} title={tr("pn.app.more")} aria-haspopup="true" aria-expanded={more} onClick={() => setMore((v) => !v)}><Ellipsis size={16} /></button>
        <div className="rp-more acira-panel" data-open={more || undefined} role="group" aria-label={tr("pn.replay.ReplayView.replayActions")}>
          <button type="button" className="acira-menu-row" onClick={() => { setMore(false); if (protectedCount) setExportAsk((v) => !v); else save(false) }} aria-expanded={protectedCount ? exportAsk : undefined} title={tr("pn.replay.ReplayView.onePageWithTheTranscript")}><FileCheck2 size={16} className="acira-menu-icon" /><span className="acira-menu-title">{tr("pn.replay.ReplayView.saveEvidence")}</span><span /></button>
        </div>
      </header>
      <div className="rp-body">
        {exportAsk && protectedCount > 0 && (
          <div className="rp-export" role="group" aria-label={tr("pn.replay.ReplayView.protectedScreenshotsInTheEvidence")} data-testid="replay-export-ask">
            <p>{trRich("pn.replay.ReplayView.thisRunHasProtectedScreenshot", { protectedCount: protectedCount })}</p>
            <div className="rp-export-actions">
              <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => save(false)}>{tr("pn.replay.ReplayView.saveWithoutThem")}</button>
              <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--sm ap-btn--primary" onClick={() => save(true)}>{tr("pn.replay.ReplayView.verifyAndIncludeThem")}</button>
            </div>
          </div>
        )}
        {movedNote && <p className="rp-moved" data-testid="replay-moved" role="status">{movedNote.text} <button type="button" className="ap-link-btn" onClick={movedNote.onAction}>{movedNote.actionLabel}</button></p>}
        {/* REP-6: it says, in words anyone can see, that this is a recording and nothing is running */}
        <p className="rp-banner" data-testid="replay-banner">
          {trRich("pn.replay.ReplayView.replayNothingIsRunning", { span: <span className="rp-banner__dot" aria-hidden="true" />, digit: load.status === 'ready' && load.plan.clock.startAt > 0 ? ` · recorded ${new Date(load.plan.clock.startAt).toLocaleString(currentLocale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : '' })}</p>
        <p className="ap-sr-only rp-note">{REPLAY_NOTE}</p>
        {load.status === 'loading' && <p className="rp-status" role="status">{tr("pn.replay.ReplayView.loadingTheReplay")}</p>}
        {load.status === 'error' && (
          <div className="rp-status" role="alert">
            <p>{tr("pn.replay.ReplayView.theReplayCouldNotBe")}</p>
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={() => setAttempt((n) => n + 1)}>{tr("error.tryAgain")}</button>
          </div>
        )}
        {load.status === 'ready' && <Player runId={runId} plan={load.plan} onClose={onClose} />}
      </div>
    </section>
  )
}

/** The verb icon of a step (16px, from the panel's one icon set): what kind of thing the agent did, read from the tool and the words. */
function iconFor(step: ReplayStep): LucideIcon {
  const s = `${step.tool} ${step.kind}`.toLowerCase(), w = step.summary.toLowerCase()
  if (/^(opened|opening|navigated|went to|visited)\b/.test(w) || /navigate|goto|open_tab/.test(s)) return Globe
  if (/^search/.test(w) && !/the page$/.test(w)) return Search
  if (/click|press|tap|select/.test(s) || /^(clicked|pressed|selected|did not click)/.test(w)) return ArrowUpRight
  if (/type|fill|input|form|upload/.test(s) || /^(typed|filled|uploaded|did not (type|fill))/.test(w)) return Pencil
  if (/download/.test(s) || /^downloaded/.test(w)) return ArrowDownToLine
  if (/wait|sleep/.test(s) || /^waited/.test(w)) return Clock
  if (/scroll/.test(s)) return ArrowDown
  return Eye
}
const isRead = (words: string): boolean => /^(read|looked at|scanned|searched the page|took a snapshot)\b/i.test(words)

/** What the list draws: one row per thing that happened. `seqs` are the steps behind it (a run of the same sentence is ONE row: consecutive reads fold into "Read 4 pages"). */
interface ViewRow {
  key: string; at: number; kind: 'step' | 'marker' | 'checks'; tone: MarkerTone; Icon: LucideIcon; words: string
  /** the ledger event this row opens in Activity (spec 105 2.21: replay step rows link to their entry): a step's own seq, a marker's; none for a folded safety-check row */
  link?: number
  /** the marked moment this row is (its icon and words are the mark's) */
  mark?: MarkKind
  seqs: number[]; count: number; base?: string; note?: { text: string; tone: 'amber' | 'danger' }; undone?: boolean; profile?: ProfileRef | null; who: boolean
  /** REPLAY1: a run of safety checks that all cleared: one quiet line, never highlighted as the thing to watch */
  quiet?: boolean
  subs?: Array<{ key: string; at: number; label: string }>
}

/** REP-3: did the person say no just before row i (the markers right above it, back to the previous step)? */
function denyBefore(rows: Row[], i: number): { deny: boolean; near: boolean } {
  const here = rows[i]
  for (let k = i - 1; k >= 0; k--) {
    const r = rows[k]!
    if (r.type === 'step') return { deny: false, near: false }
    if (r.type === 'checks') continue
    if ((r.marker.kind === 'approval' || r.marker.kind === 'wait') && describeMarker(r.marker).tone === 'coral') return { deny: true, near: !!here && here.at - r.marker.tMs <= 2500 }
  }
  return { deny: false, near: false }
}

function viewOf(rows: Row[], marks: ReturnType<typeof marksBySource>): ViewRow[] {
  const out: ViewRow[] = []
  let lastProfile: string | undefined
  rows.forEach((row, i) => {
    if (row.type === 'checks') {
      // a folded run of safety-check rows is marked as the check it ended in: a warning shield when one of them stopped something, else the cleared one
      const found = row.rows.map((sub) => marks.marker.get(sub.marker.id)?.kind).filter((k): k is MarkKind => !!k)
      const checkMark: MarkKind | undefined = found.includes('shield-alert') ? 'shield-alert' : found.includes('shield-ok') ? 'shield-ok' : undefined
      // REPLAY1: a run of checks that all cleared is ONE quiet line saying what it is ("134 safety checks ran in the background"), counted as cases (an opened and a decided row are one check)
      const quiet = checkMark !== 'shield-alert'
      const cases = row.rows.filter((r) => r.marker.tpl === 'replay.quarantine.decided').length || row.rows.length
      out.push({ key: row.key, at: row.at, kind: 'checks', tone: checkMark === 'shield-alert' ? 'coral' : 'shield', Icon: checkMark ? MARK_ICON[checkMark] : ShieldCheck, ...(checkMark ? { mark: checkMark } : {}), ...(quiet ? { quiet } : {}), words: quiet ? tr("pn.replay.ReplayView.checksQuiet", { count: cases }) : tr("pn.replay.ReplayView.checksStopped", { count: cases, blocked: Math.max(1, found.filter((k) => k === 'shield-alert').length) }), seqs: [], count: 1, who: false, subs: row.rows.map((sub) => ({ key: sub.key, at: sub.at, label: marks.marker.get(sub.marker.id)?.label ?? describeMarker(sub.marker).label })) })
      return
    }
    if (row.type === 'marker') {
      const meta = describeMarker(row.marker)
      const mk = marks.marker.get(row.marker.id)
      if (mk) { out.push({ key: row.key, at: row.at, kind: 'marker', tone: mk.tone, Icon: MARK_ICON[mk.kind], words: mk.label, mark: mk.kind, link: row.marker.eventSeq, seqs: [], count: 1, who: false }); return }
      // REP-3: no tick on a denied or a waiting row; a denied approval is a cross, a wait is a clock
      const Icon = row.marker.kind === 'approval' ? (meta.tone === 'coral' ? Ban : meta.tone === 'amber' ? Clock : ShieldCheck) : MARKER_ICON[row.marker.kind] ?? Check
      out.push({ key: row.key, at: row.at, kind: 'marker', tone: meta.tone, Icon, words: meta.label, link: row.marker.eventSeq, seqs: [], count: 1, who: false })
      return
    }
    const sm = marks.step.get(row.step.eventSeq)
    if (sm) { out.push({ key: row.key, at: row.at, kind: 'step', tone: sm.tone, Icon: MARK_ICON[sm.kind], words: sm.label, mark: sm.kind, link: row.step.eventSeq, seqs: [row.step.eventSeq], count: 1, undone: row.step.delivery === 'not_sent', profile: row.step.profile, who: false }); return }
    const d = denyBefore(rows, i), words = stepWords(row.step, d.deny, d.near), profileId = row.step.profile?.profileId
    const prev = out[out.length - 1]
    if (prev && prev.kind === 'step' && !prev.mark && prev.base === words && prev.profile?.profileId === profileId && prev.undone === (row.step.delivery === 'not_sent')) {
      prev.seqs.push(row.step.eventSeq); prev.count += 1
      prev.words = isRead(words) ? tr("pn.replay.ReplayView.readPages", { count: prev.count }) : `${words} · ${tr("pn.units.times", { count: prev.count })}`
      return
    }
    const note = row.step.delivery === 'unknown' ? { text: tr("pn.replay.ReplayView.outcomeNotConfirmed"), tone: 'amber' as const } : undefined
    const made: ViewRow = { key: row.key, at: row.at, kind: 'step', tone: 'muted', Icon: iconFor(row.step), words, base: words, link: row.step.eventSeq, seqs: [row.step.eventSeq], count: 1, ...(note ? { note } : {}), undone: row.step.delivery === 'not_sent', profile: row.step.profile, who: profileId !== lastProfile }
    lastProfile = profileId
    out.push(made)
  })
  return out
}

function Player({ runId, plan, onClose }: { runId: string; plan: ReplayPlan; onClose?: () => void }) {
  const timeline = useMemo(() => buildTimeline(plan), [plan])
  const profileId = useApp(st => st.profileId) // the speed is remembered per browser profile (speedPref.ts)
  const playback = usePlayback(timeline.totalDisplayMs, profileId)
  const [pinnedTab, setPinnedTab] = useState<string | null>(null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const recordingOn = useApp(st => st.settings.recordingEnabled === true) // off: an empty replay says the run was not recorded and where to turn recording on
  const root = useRef<HTMLDivElement>(null), list = useRef<HTMLOListElement>(null)

  const realNow = timeline.toReal(playback.time)
  const state = useMemo(() => stateAt(plan, realNow, pinnedTab), [plan, realNow, pinnedTab])
  const step = state.stepIndex >= 0 ? plan.steps[state.stepIndex] : undefined
  const frame = state.frame
  const locked = useProtectedFrames(runId, plan, frame)

  // Warm the next few frames of the visible tab so playback does not flicker (protected ones are fetched by useProtectedFrames once unlocked).
  useEffect(() => {
    if (!frame || typeof Image === 'undefined') return
    const upcoming = plan.frames.filter((f) => f.tabId === frame.tabId && f.seq > frame.seq && !f.protected).slice(0, 3)
    for (const f of upcoming) { const img = new Image(); img.src = frameUrl(runId, f.seq) }
  }, [plan, runId, frame])
  const protectedSrc = frame?.protected ? locked.pictures.get(frame.seq) : undefined
  // the picture: a sealed frame only as the in-memory data: URL main handed over while unlocked, else the frames protocol (RT-249)
  const src = frame ? protectedSrc ?? frameUrl(runId, frame.seq) : undefined
  // J1: the box NEVER resizes: a recorded page of any shape is letter-boxed inside it (the ratio only shapes the picture, replay.css .rp-shot); until a picture has loaded, the last known ratio stays
  const knownRatio = useRef<{ w: number; h: number } | null>(null)
  if (natural) knownRatio.current = natural
  // the box takes the shape of the RECORDING (its first picture) once and keeps it for every step: the bands above and below the picture stay minimal, and the box never changes size between steps
  const boxRatio = useRef<{ w: number; h: number } | null>(null)
  if (natural && !boxRatio.current && natural.w > 0 && natural.h > 0) boxRatio.current = natural

  const seekReal = useCallback((realMs: number) => { playback.seek(timeline.toDisplay(realMs)) }, [playback, timeline])
  // R101 UI-5: Activity's "Watch from here" opens the replay at the step the person chose (once); the replay stays inert
  useEffect(() => {
    const seq = takeReplayStep(runId)
    if (seq === undefined) return
    // the first moment of the replay (a step or a marker such as a question) at or after the chosen event: the Audit log's rows include questions and safety checks, which are markers here
    const at = [...plan.steps, ...plan.markers].filter((x) => x.eventSeq >= seq).sort((a, b) => a.eventSeq - b.eventSeq)[0]?.tMs
    if (at !== undefined) seekReal(at)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId])
  const answered = useMemo(() => answeredRequests(plan.markers), [plan.markers])
  const rows = useMemo<Row[]>(() => {
    const all: Array<Extract<Row, { type: 'step' | 'marker' }>> = [
      ...plan.steps.map((s): Extract<Row, { type: 'step' }> => ({ type: 'step', at: startOf(s), step: s, key: `s${s.eventSeq}` })),
      ...plan.markers.filter((m) => m.kind !== 'step' && !answered.has(m.id)).map((m): Extract<Row, { type: 'marker' }> => ({ type: 'marker', at: m.tMs, marker: m, key: `m${m.id}` })),
    ]
    // at the same moment a question or a block comes BEFORE the step it was about (it was asked first)
    return foldChecks(all.sort((a, b) => a.at - b.at || (a.type === 'marker' ? 0 : 1) - (b.type === 'marker' ? 0 : 1)))
  }, [plan, answered])
  const marks = useMemo(() => replayMarks(plan, (s) => stepWords(s, false)), [plan])
  const bySource = useMemo(() => marksBySource(marks), [marks])
  const view = useMemo(() => viewOf(rows, bySource), [rows, bySource])
  const [openChecks, setOpenChecks] = useState<Set<string>>(() => new Set())
  const [zoom, setZoom] = useState(false)
  // 14.11: the full-size snapshot opens in the middle of the browser window, drawn by main (desktop/agent/lightbox.cjs), when it is a recorded frame; a sealed frame (an in-memory data: URL) is drawn in the pane as before
  const [zoomOutside, setZoomOutside] = useState(false)
  const shotBtn = useRef<HTMLButtonElement>(null)
  // REP-4/5: the counter counts the rows the person sees
  // REPLAY1: the row of THIS moment: the last real row (a step, a question, a block; never a quiet run of safety checks) that has begun, so the list follows the playback whatever kind of row the moment is
  const current = useMemo(() => { let c = -1; for (let i = 0; i < view.length; i++) { const r = view[i]!; if (r.kind !== 'checks' && r.at <= realNow) c = i } return c }, [view, realNow])
  const currentKey = current >= 0 ? view[current]!.key : null
  const frameBySeq = useMemo(() => new Map(plan.frames.map((f) => [f.seq, f] as const)), [plan.frames])
  const stepBySeq = useMemo(() => new Map(plan.steps.map((s) => [s.eventSeq, s] as const)), [plan.steps])
  // REPLAY1: one plain line under the picture for this moment (the list's own words); a step with no picture of its own says the last one stays
  const caption = useMemo(() => {
    const row = current >= 0 ? view[current]! : undefined
    if (!row) return { words: tr("pn.replay.ReplayView.captionStart"), note: '' }
    const own = row.kind !== 'step' || row.seqs.some((seq) => {
      const s = stepBySeq.get(seq)
      if (!s) return false
      if (s.actSeq !== undefined) return true
      const f = s.frameSeq !== undefined ? frameBySeq.get(s.frameSeq) : undefined
      return f?.kind === 'post' || f?.kind === 'act' || f?.kind === 'pre'
    })
    return { words: row.words, note: own ? '' : tr("pn.replay.ReplayView.captionSamePicture") }
  }, [current, view, stepBySeq, frameBySeq])
  const pointer = useMemo(() => pointerAt(plan.frames, state.tabId, playback.time, timeline.toDisplay), [plan.frames, state.tabId, playback.time, timeline])
  const nothing = plan.frames.length === 0 && plan.steps.length === 0
  const scrubMarkers = useMemo(() => plan.markers.filter((marker) => !bySource.marker.has(marker.id) && !answered.has(marker.id)).map((marker) => ({ marker, displayMs: timeline.toDisplay(marker.tMs) })), [plan.markers, timeline, bySource, answered])
  const railMarks = useMemo(() => marks.map((mark: ReplayMark) => ({ mark, displayMs: timeline.toDisplay(mark.tMs) })), [marks, timeline])

  // HL1: the same test as the approval card's picture (approvals/Frame boxStyle): a box that does not fit the picture is not drawn, never moved or shrunk to fit
  const box = frame?.box && natural && natural.w > 0 && natural.h > 0 && boxStyle(frame.box, natural) ? frame.box : null
  const openFull = () => {
    setZoom(true)
    if (!src || !src.startsWith('acira-agent://frames/') || !shotBtn.current) return
    setZoomOutside(true)
    void openLargePicture({ url: src, alt: tr("pn.replay.ReplayView.snapshotOfThePageAt", { realNow: formatTime(realNow) }), box, from: shotBtn.current, label: tr("pn.replay.ReplayView.snapshotFullSize"), closeLabel: tr("pn.replay.ReplayView.closeFullSize") }).then((ok) => { if (!ok) setZoomOutside(false) })
  }
  const closeFull = () => { if (zoomOutside) closeLargePicture(false); setZoom(false); setZoomOutside(false) }
  useEffect(() => {
    const onClosed = () => { setZoom(false); setZoomOutside(false); shotBtn.current?.focus({ preventScroll: true }) }
    window.addEventListener(LARGE_CLOSED_EVENT, onClosed)
    return () => window.removeEventListener(LARGE_CLOSED_EVENT, onClosed)
  }, [])
  const ratio = natural ?? knownRatio.current

  // J3: the list keeps the current row in view by scrolling the LIST only (never the page, never an ancestor)
  useEffect(() => {
    const node = list.current, row = node?.querySelector<HTMLElement>('[aria-current="step"]')
    if (!node || !row) return
    // REPLAY1: measured from the list's own box: the row sits in a positioned <li>, so its offsetTop is 0 and the list never followed the playback
    const nodeBox = node.getBoundingClientRect(), rowBox = row.getBoundingClientRect()
    const top = rowBox.top - nodeBox.top + node.scrollTop, bottom = top + rowBox.height
    if (top < node.scrollTop + 8) node.scrollTop = Math.max(0, top - 8)
    else if (bottom > node.scrollTop + node.clientHeight - 8) node.scrollTop = bottom - node.clientHeight + 8
  }, [currentKey])
  useEffect(() => { root.current?.focus({ preventScroll: true }) }, [])

  // the arrows move by MOMENT (rows that share a moment are one stop), so Right then Left always comes back to the same row
  const go = (delta: number) => {
    if (!view.length) return
    setPinnedTab(null)
    const here = current >= 0 ? view[current]!.at : realNow
    const target = delta > 0 ? view.find((r) => r.at > Math.max(here, realNow)) ?? view[view.length - 1]! : [...view].reverse().find((r) => r.at < here) ?? view[0]!
    seekReal(target.at)
  }
  const faster = (up: boolean) => { const next = stepSpeed(playback.speed, up); if (next !== undefined) playback.setSpeed(next) }
  // J4: Space plays and pauses, the arrows step, < and > change the speed (R101 W-REC: shown in the speed menu), F opens the picture full size, Esc leaves (it only closes the full-size picture first)
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || nothing) return
    const target = event.target as HTMLElement, onButton = target.tagName === 'BUTTON'
    if (event.key === ' ' && !onButton) { event.preventDefault(); playback.togglePlay() }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); go(-1) }
    else if (event.key === 'ArrowRight') { event.preventDefault(); go(1) }
    else if (event.key === '<') faster(false)
    else if (event.key === '>') faster(true)
    else if (event.key === 'f' || event.key === 'F') { if (!onButton || (target.getAttribute('role') !== 'radio' && target.getAttribute('role') !== 'menuitemradio')) (zoom ? closeFull() : openFull()) }
    else if (event.key === 'Escape' && !zoom) { event.stopPropagation(); onClose?.() }
  }

  // J1/J2: a fixed grid that fills its host and never scrolls: the picture box, the transport row, the list (which scrolls inside itself)
  return (
    <div className="rp-player" ref={root} tabIndex={-1} onKeyDown={onKey}>
      {plan.tabs.length > 1 && (
        <div className="rp-tabs" role="tablist" aria-label={tr("pn.replay.ReplayView.tabsInThisRun")}>
          {plan.tabs.map((tab, index) => {
            const selected = state.tabId === tab.tabId
            // REPLAY1: the chip names the SITE the tab shows at this moment ("amazon.com"), "Tab 2" only when the recording never named one
            const host = tabHostAt(plan, tab.tabId, realNow)
            return (
              <button type="button" role="tab" key={tab.tabId} aria-selected={selected} className="rp-tab" data-host={host || undefined} title={host || undefined} onClick={() => setPinnedTab(tab.tabId)}>
                {host ? <><Globe size={12} aria-hidden="true" /><span className="rp-tab__host">{host}</span>{tab.profile && <ProfileBadge profile={tab.profile} />}</> : trRich("pn.replay.ReplayView.tab", { value: index + 1, profile: tab.profile && <ProfileBadge profile={tab.profile} /> })}</button>
            )
          })}
          {pinnedTab && <button type="button" className="ap-link-btn rp-follow" onClick={() => setPinnedTab(null)}>{tr("pn.replay.ReplayView.followTheAgent")}</button>}
        </div>
      )}
      {locked.unlocked && (
        <p className="rp-unlocked" role="status" data-testid="replay-unlocked">
          {trRich("pn.replay.ReplayView.sensitivePagesAreUnlockedFor", { lockOpen: <LockOpen size={12} aria-hidden="true" />, remainingMs: formatTime(locked.remainingMs), button: <button type="button" className="ap-link-btn" onClick={locked.lockNow}>{tr("workspaces.lockNow")}</button> })}</p>
      )}
      <div className="rp-viewport" data-empty={frame ? undefined : ''} style={ratio && ratio.w > 0 && ratio.h > 0 ? ({ '--rp-wh': ratio.w / ratio.h, ...(boxRatio.current ? { '--rp-box-wh': boxRatio.current.w / boxRatio.current.h } : {}) } as CSSProperties) : undefined}>
        {frame?.protected && !protectedSrc ? (
          // R101 W-REC (founder Y): the same Sensitive tile as the Recordings list, at full size; the unlock is the device sign-in the vault uses ("Verify it's you")
          <div className="rp-locked" data-testid="replay-locked" data-seq={frame.seq}>
            <SensitiveTile kind="full" label={`${frame.protected.label || 'sensitive site'} · ${kindWords(frame.kind)} · ${formatTime(frame.tMs)}`}>
              {locked.unlocked && <p className="ap-muted">{tr("pn.replay.ReplayView.opening")}</p>}
              {!locked.unlocked && (
                <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary" disabled={locked.busy} onClick={() => void locked.verify()} data-testid="replay-verify">
                  {locked.busy ? tr("pn.replay.ReplayView.waitingForWindows") : tr('rec.unlock')}
                </button>
              )}
              {locked.error && <p className="ap-muted" role="status" data-testid="replay-verify-error">{locked.error}</p>}
            </SensitiveTile>
          </div>
        ) : frame ? (
          // the picture and its target ring share one box the picture's own size, so the ring stays on the target however the frame is fitted
          <div className="rp-shot">
            <button ref={shotBtn} type="button" className="rp-shotbtn" onClick={openFull} aria-label={tr("pn.replay.ReplayView.openThisSnapshotFullSize")} title={tr("pn.replay.ReplayView.openFullSize")}>
              <img className="rp-frame" key={frame.seq} src={src} alt={tr("pn.replay.ReplayView.snapshotOfThePageAt2", { realNow: formatTime(realNow) })} data-protected={frame.protected ? '' : undefined} onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
            </button>
            {box && natural && (
              <div
                className="rp-box" data-testid="replay-box" aria-hidden="true"
                style={{ left: `${(box.x / natural.w) * 100}%`, top: `${(box.y / natural.h) * 100}%`, width: `${(box.width / natural.w) * 100}%`, height: `${(box.height / natural.h) * 100}%` }}
              />
            )}
            {pointer && (
              // REPLAY1: where the agent is acting: the recorded point, drawn over the recorded picture (never part of it). It moves between two real points, pulses where a step acted, and rests there a while.
              <span className="rp-pointer" data-testid="replay-pointer" data-phase={pointer.phase} aria-hidden="true" style={{ left: `${pointer.x * 100}%`, top: `${pointer.y * 100}%` }}>
                <svg viewBox="0 0 24 24" width="22" height="22" focusable="false"><path d="M4 2l0 17.5 4.4-4.1 2.8 6.4 2.7-1.2-2.8-6.3 6.1-.2z" /></svg>
              </span>
            )}
          </div>
        ) : (
          <div className="rp-empty">
            {nothing ? (
              // REP-2: a run that never opened a page has nothing to play: one honest line, no player
              <p data-testid="replay-nothing">{tr("pn.replay.ReplayView.nothingWasRecordedBecauseThe")}</p>
            ) : recordingOn ? (
              <>
                <Film size={20} aria-hidden="true" />
                <p>{tr("pn.replay.ReplayView.noSnapshotsWereSavedFor")}</p>
                <p className="ap-muted">{tr("pn.replay.ReplayView.theRunEndedBeforeThe")}</p>
                <button type="button" className="ap-link-btn" onClick={() => openSettings('privacy')}>{tr("pn.replay.ReplayView.privacyRecordingSettings")}</button>
              </>
            ) : (
              <>
                <Film size={20} aria-hidden="true" />
                <p data-testid="replay-not-recorded">{tr("pn.replay.ReplayView.noRecordingForThisTask")}</p>
                <p className="ap-muted">{tr("pn.replay.ReplayView.turnOnKeepARecord")}</p>
                <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary" onClick={() => openSettings('privacy')}>{tr("pn.replay.ReplayView.openPrivacyRecording")}</button>
              </>
            )}
          </div>
        )}
      </div>

      {/* REPLAY1: what the agent is doing at this moment, in one line (the list's own words): changes with the playback */}
      {!nothing && frame && (
        <p className="rp-now" data-testid="replay-caption" role="status" aria-live={playback.isPlaying ? 'off' : 'polite'}>
          <span className="rp-now__words" dir="auto">{caption.words}</span>
          {caption.note && <span className="rp-now__note" data-testid="replay-caption-note">{caption.note}</span>}
        </p>
      )}

      {!nothing && <PlaybackTransport playback={playback} totalDisplayMs={timeline.totalDisplayMs} realNowMs={realNow} realTotalMs={plan.clock.durationMs} markers={scrubMarkers} marks={railMarks} onSeek={playback.seek} onJump={(ms) => { setPinnedTab(null); playback.seek(ms) }} onFullscreen={() => (zoom ? closeFull() : openFull())} disabled={timeline.totalDisplayMs <= 0 || !frame} />}

      <div className="rp-side">
        <div className="rp-listhead">
          <h3 className="rp-listtitle">{tr("pn.replay.ReplayView.whatHappened")}</h3>
          <span className="rp-count" aria-live="polite">{current >= 0 ? tr("pn.replay.ReplayView.stepOf", { value: current + 1, count: view.length }) : view.length ? tr("al.n.step", { count: view.length }) : ''}</span>
        </div>
        <ol className="rp-steps" aria-label={tr("bt.steps")} ref={list}>
          {view.map((row) => {
            const open = openChecks.has(row.key)
            const Mark = row.Icon
            return (
              <li key={row.key} className="rp-item">
                <button
                  type="button" className="rp-row" data-kind={row.kind} data-tone={row.tone} data-mark={row.mark} data-quiet={row.quiet ? '' : undefined} title={row.mark ? row.words : undefined} data-undone={row.undone ? '' : undefined} aria-current={row.key === currentKey ? 'step' : undefined}
                  aria-expanded={row.kind === 'checks' ? open : undefined}
                  onClick={() => { setPinnedTab(null); seekReal(row.at); if (row.kind === 'checks') setOpenChecks((prev) => { const next = new Set(prev); if (next.has(row.key)) next.delete(row.key); else next.add(row.key); return next }) }}
                >
                  <span className="rp-row-time" title={`${formatTime(row.at)} into the recording`}>{formatTime(row.at)}</span>
                  <span className="rp-row-icon" aria-hidden="true"><Mark size={16} /></span>
                  <span className="rp-row-text" title={row.words}>{row.words}</span>
                  {row.note && <span className="rp-row-note" data-tone={row.note.tone}>{row.note.text}</span>}
                  {row.kind === 'step' && row.profile && <span className="rp-who" data-repeat={row.who && view.some((x) => x.kind === 'step' && x.profile?.profileId !== row.profile?.profileId) ? undefined : ''}><ProfileBadge profile={row.profile} /></span>}
                  {row.kind === 'checks' && <ChevronRight size={12} aria-hidden="true" className="rp-row-chev" />}
                </button>
                {row.link !== undefined && plan.chatId && <button type="button" className="rp-row-link" data-testid="replay-see-in-activity" aria-label={tr("pn.replay.ReplayView.seeInActivityStepAt", { at: formatTime(row.at) })} title={tr("pn.replay.ReplayView.seeInActivity")} onClick={() => void seeInActivity(plan.chatId, { runId, step: row.link! })}><ArrowUpRight size={14} /></button>}
                {row.kind === 'checks' && open && row.subs && (
                  <ul className="rp-subrows" aria-label={tr("al.g.safety")}>
                    {row.subs.map((sub) => (
                      <li key={sub.key}><button type="button" className="rp-row" data-kind="marker" data-tone="shield" onClick={() => { setPinnedTab(null); seekReal(sub.at) }}><span className="rp-row-time">{formatTime(sub.at)}</span><span className="rp-row-text">{sub.label}</span></button></li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ol>
        {plan.frames.length > 0 && <RecordedLine runId={runId} startAt={plan.clock.startAt} principal={plan.principal} />}
      </div>
      {zoom && !zoomOutside && frame && src && (
        // REP-1: the snapshot full size, in the pane. Esc or the close button goes back; nothing here can act on the page
        <div className="rp-zoom" role="dialog" aria-label={tr("pn.replay.ReplayView.snapshotFullSize")} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeFull() } }}>
          <button type="button" className="ap-icon-btn rp-zoom__close" aria-label={tr("pn.replay.ReplayView.closeFullSize")} onClick={closeFull} autoFocus><X size={16} /></button>
          <img className="rp-zoom__img" src={src} alt={tr("pn.replay.ReplayView.snapshotOfThePageAt", { realNow: formatTime(realNow) })} />
        </div>
      )}
    </div>
  )
}

/** 90 §10: one quiet meta line under the steps - when and where it was recorded, and Delete (asks first). */
function RecordedLine({ runId, startAt, principal }: { runId: string; startAt: number; principal: ReplayPlan['principal'] }) {
  const [state, setState] = useState<'idle' | 'asking' | 'busy' | 'deleted' | 'failed'>('idle')
  const when = startAt > 0 ? new Date(startAt).toLocaleString(currentLocale(), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''
  const remove = () => {
    setState('busy')
    ipc().invoke('recordings.delete', { runId }).then(() => setState('deleted'), () => setState('failed'))
  }
  if (state === 'deleted') return <p className="rp-meta" role="status">{tr("pn.replay.ReplayView.snapshotsOfThisRunDeleted")}</p>
  if (state === 'asking' || state === 'busy') {
    return (
      <p className="rp-meta" role="group" aria-label={tr("pn.replay.ReplayView.deleteThisRecording")}>
        {trRich("pn.replay.ReplayView.deleteThisRunSSnapshots", { button: <button type="button" className="ap-link-btn rp-meta__danger" disabled={state === 'busy'} onClick={remove}>{tr("workspaces.deleteShort")}</button>, button2: <button type="button" className="ap-link-btn rp-meta__quiet" disabled={state === 'busy'} onClick={() => setState('idle')}>{tr("rewindpage.keep")}</button> })}</p>
    )
  }
  return (
    <p className="rp-meta" title={REPLAY_NOTE}>
      {trRich("pn.replay.ReplayView.onThisComputer", { principalChip: <PrincipalChip principal={principal} />, Recorded: when ? `Recorded ${when} · ` : 'Recorded ', button: <button type="button" className="ap-link-btn rp-meta__quiet" onClick={() => setState('asking')}>{tr("workspaces.deleteShort")}</button>, span: state === 'failed' && <span className="rp-meta__fail"> {tr("pn.replay.ReplayView.couldnTDeleteTheSnapshots")}</span> })}</p>
  )
}

const NOT_VERIFIED = tr("pn.replay.ReplayView.couldnTVerifyItS")

/**
 * RP-2: protected snapshots (sensitive sites). They stay locked placeholders until the person verifies at this PC (main shows the OS prompt). One
 * verification opens them for main's short window; they lock again at its end, on "Lock now", and when this replay or the panel closes. The pictures
 * come from main as data: URLs (never through the frames protocol) and live only in this component's memory.
 */
function useProtectedFrames(runId: string, plan: ReplayPlan, frame: ReplayFrameRef | null) {
  const [until, setUntil] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pictures, setPictures] = useState<Map<number, string>>(() => new Map())
  const opened = useRef(false)
  const unlocked = until > now
  const relock = useCallback(() => { setUntil(0); setPictures(new Map()) }, [])
  const lockNow = useCallback(() => { relock(); opened.current = false; void ipc().invoke('replay.lock').catch(() => undefined) }, [relock])

  // countdown, and the re-lock when the window ends
  useEffect(() => {
    if (!until) return
    const id = setInterval(() => { const t = Date.now(); setNow(t); if (t >= until) relock() }, 1000)
    return () => clearInterval(id)
  }, [until, relock])

  // closing this replay (or the panel) locks at once
  // 14.10: `closed` also covers a check still out when the replay closes: its yes, arriving after, locks again at once instead of leaving main's window open
  const closed = useRef(false)
  useEffect(() => {
    closed.current = false
    const onHide = () => { closed.current = true; if (opened.current) { opened.current = false; void ipc().invoke('replay.lock').catch(() => undefined) } }
    window.addEventListener('pagehide', onHide)
    return () => { window.removeEventListener('pagehide', onHide); onHide() }
  }, [])

  const verify = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await ipc().invoke<{ ok?: boolean; remainingMs?: number; message?: string }>('replay.unlock', { runId })
      if (r?.ok === true) {
        if (closed.current) { void ipc().invoke('replay.lock').catch(() => undefined); return }
        const t = Date.now()
        opened.current = true
        setNow(t)
        setUntil(t + (Number(r.remainingMs) > 0 ? Number(r.remainingMs) : 5 * 60_000))
      } else setError(typeof r?.message === 'string' && r.message ? r.message : NOT_VERIFIED)
    } catch {
      setError(NOT_VERIFIED)
    } finally {
      setBusy(false)
    }
  }, [runId])

  // while open: the visible protected snapshot and the next two of its tab
  useEffect(() => {
    if (!unlocked || !frame) return
    const wanted = [frame, ...plan.frames.filter((f) => f.tabId === frame.tabId && f.seq > frame.seq).slice(0, 2)].filter((f) => f.protected && !pictures.has(f.seq))
    if (!wanted.length) return
    let live = true
    void (async () => {
      for (const f of wanted) {
        try {
          const r = await ipc().invoke<{ ok?: boolean; src?: string; code?: string }>('replay.protectedFrame', { runId, seq: f.seq })
          if (!live) return
          if (r?.ok === true && typeof r.src === 'string' && r.src.startsWith('data:image/')) {
            const src = r.src
            setPictures((prev) => new Map(prev).set(f.seq, src))
          } else if (r?.code === 'locked') {
            relock()
            return
          }
        } catch {
          /* this snapshot stays locked */
        }
      }
    })()
    return () => { live = false }
  }, [unlocked, frame, plan, runId, pictures, relock])

  return { unlocked, remainingMs: Math.max(0, until - now), busy, error, pictures, verify, lockNow }
}
