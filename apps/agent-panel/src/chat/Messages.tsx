// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS ChatMessages.tsx @ a7e536e (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Modified for Acira:
// a turn is user bubble -> run block (progress, work log, cards) -> assistant text -> control receipt.
// Long chats: turns are memoized (a streaming chunk re-renders only the turn it belongs to) and, past 200 turns, only the
// tail is rendered with "Show earlier messages".
// Audit 99 (B3): THR-1 the answer is the bubble itself while the model writes it; THR-5 the answer's actions follow hover and focus of
// the whole turn; THR-7 "Run again" is a divider, not a second bubble; ERR-1 a limit stop is a card where the answer would be;
// OUT-2 a long answer lands at its first line, with a "Jump to latest" chip; OUT-7 a long message of the person's folds.
import type { UIMessage } from 'ai'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePresence } from '../ui/usePresence'
import { DUR, EZ, moves, pace } from '@browser/features/agent-ui/motion'
import { carry, makeRoom, placesOf, ridesUp, toEnd } from './rise'
import { ResultFooter, RunBlock } from '../run/RunBlock'
import { playFlip, playSiblings, snapshotFlip, snapshotSiblings } from './flip'
import { LimitCard } from '../run/LimitCard'
import { answeredBy } from '../run/MoreMenu'
import { ForkedFrom } from '../chats/ForkMark'
import { PlainFooter } from './PlainFooter'
import { limitAnswered, limitStopOf } from '../run/endState'
import { CONTINUE_TEXT } from '../run/StatusLine'
import { shortfallOf } from './ChatError'
import { prefsOf, useApp } from '../state/app'
import { agentRan } from '../features/model/modelChoice'
import { ModelNotice } from './ModelNotice'
import { modelLabel } from '../run/WorkLog'
import { isBlockedOnPerson, isTerminal, runsStore, useChatRunIds, useRun, type RunView } from '../state/runs'
import { useStore } from '../state/store'
import { editSendingStore } from './editSending'
import { useTail } from '../ui/useTail'
import { UserAttachments } from './AttachmentChips'
import { getMessageSegments } from './getMessageSegments'
import { heldFrom, isAnswerLike, relate, repeats, type Relation } from './heldAnswer'
import { ResultCard } from './ResultCard'
import { Markdown } from './markdown'
import { copyAnswerChecked, copyPlain, MessageCopy, useBubbleCopy } from './copyMessage'
import '../ui/motion/d-align.css' // ALIGN-D: the one grid
import '../ui/motion/d-compact.css' // ALIGN 21
import '../ui/motion/d-smooth.css' // SMOOTH-LIST rows owned by D
import { ArrowRight } from '../ui/icons'
import { AgentLights } from '../ui/Lights'
import { takeFlight } from './sendFly'
import { useStartingWords } from './StartingLine'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { Follow, peekAbove } from './follow'
import { currentLocale, tr, trRich } from '../ui/tr'
import type { PendingNote } from './deliveries'
import { fromOutsideAgent } from './outsideAgent'
import { beginMessageEdit, MessageEditButton } from './editMessage'
import { principalOfRun } from '../run/principal'

export interface Turn { key: string; user?: UIMessage; assistants: UIMessage[]; runId?: string; /** 14.12 clarity (CE-1): the run holds more than one message of the person (one typed while the answer streamed): no Edit on its turns */ sharedRun?: true; /** R101 plat r2: bubbles the person's words handed to the run after its answer (a stop phrase): drawn before the run's closing lines ("Stopped"), not as a turn of their own. */ extraUsers?: UIMessage[]; /** 14.11: the person's words that no assistant message holds yet (typed at the plan card, or while the task waits): drawn last in the turn, under its card, with their quiet line. */ tailUsers?: UIMessage[] }

/** The quiet line under a message of the person that the agent has not read yet (or that never goes to it). */
const PENDING_KEYS = {
  plan: 'pn.chat.pending.plan',
  notSent: 'pn.chat.pending.notSent',
  start: 'pn.chat.pending.start',
  step: 'pn.chat.pending.step',
  answer: 'pn.chat.pending.answer',
} as const satisfies Record<PendingNote, string>
const pendingTail = (m: UIMessage): boolean => (m.metadata as { tail?: boolean } | undefined)?.tail === true
const pendingNoteOf = (m: UIMessage): PendingNote | undefined => (m.metadata as { pendingNote?: PendingNote } | undefined)?.pendingNote
const runIdOf = (m: UIMessage): string | undefined => (m.metadata as { runId?: string } | undefined)?.runId

/** D1: below this height the thread is only a sliver (a decision card holds the pane): "Jump to latest" would sit on its words, so it is not offered. */
const JUMP_MIN_HEIGHT = 120
/** Where the person was in each chat they left (this session only; the last 40 chats). */
const placeMemory = new Map<string, { top: number; stick: boolean }>()
export function forgetPlacesForTests(): void { placeMemory.clear() }
function rememberPlace(chatId: string, top: number, stick: boolean): void {
  placeMemory.delete(chatId)
  placeMemory.set(chatId, { top: Math.round(top), stick })
  if (placeMemory.size > 40) placeMemory.delete(placeMemory.keys().next().value as string)
}

/** How much of the thread the person sees: the box at the foot lies over it (Box.tsx says how much it covers), but while a plan card's answers stick to the
 *  thread's foot the thread ends at the box (ui/look.css). */
export const paneOf = (el: HTMLElement): number => Math.max(0, el.clientHeight - (Number.parseFloat(el.closest<HTMLElement>('.ap-chat')?.style.getPropertyValue('--au-dock') ?? '') || 0))

/** The thread follows the newest words to its end. (A plan that waits for Run is what the box shows now, never a card in the thread.) */
export function settleScroll(el: HTMLElement): void { toEnd(el) }
/** The follow rule of each thread, for the turn that ends in it to ask (TurnView is a child and does not hold it). */
const followOf = new WeakMap<HTMLElement, Follow>()
/** DSNB13c (REAL51): the height the work block's folds are still to give up: the outermost folded parts of the turn, at the frame they start to close (their layout is final 260 ms later). */
export function pendingFold(turn: HTMLElement): number {
  let sum = 0
  for (const f of turn.querySelectorAll<HTMLElement>('.ap-fold[data-folded="true"]')) if (!f.parentElement?.closest('.ap-fold[data-folded="true"]')) sum += f.getBoundingClientRect().height
  return sum
}
/** DSNB13c (REAL51): how far an untouched anchored view must move down for the answer to be in view in the layout the end of the task is moving to (the folds closed): the same rule as DSNB8's reveal, read from where the answer WILL stand. */
export function endRevealBy(el: HTMLElement, turn: HTMLElement): number {
  const reply = turn.querySelector<HTMLElement>('.ap-bubble--agent')
  if (!reply || el.clientHeight <= 0 || !reply.textContent?.trim()) return 0
  const pending = pendingFold(turn)
  const box = reply.getBoundingClientRect()
  const row = turn.querySelector<HTMLElement>('.ap-result')
  const whole = (row ? row.getBoundingClientRect().bottom : box.bottom) - box.top
  const need = whole <= paneOf(el) - 24 ? whole : Math.min(reply.offsetHeight, ANSWER_LINES_PX)
  const by = box.top - pending - el.getBoundingClientRect().top + need + 12 - paneOf(el)
  const room = el.scrollHeight - pending - el.clientHeight - el.scrollTop // never past where the thread will end
  return Math.max(0, Math.min(by, room))
}
/** DSNB13c (REAL51): the task of this (newest) turn just ended: the view goes NOW to the place it will settle in once the folds have closed (the parts of the thread glide from where they stood: flip.ts), so the fold and the view's move
 *  are one movement and nothing moves the view a second time later. An untouched anchored view reveals the answer (DSNB8's rule); a thread that follows the newest words ends at its bottom (OUT-2). Returns whether the view moved. */
export function revealAtEnd(turn: HTMLElement | null): boolean {
  const el = turn?.closest<HTMLElement>('.ap-messages')
  const follow = el ? followOf.get(el) : undefined
  if (!turn || !el || !follow || turn !== el.querySelector('.ap-turn:last-of-type')) return false
  if (follow.escaped) return follow.reveal(el, endRevealBy(el, turn))
  const pending = pendingFold(turn)
  const final = Math.max(0, el.scrollHeight - pending - el.clientHeight)
  const answer = turn.querySelector<HTMLElement>('.ap-bubble--agent')
  let to = final
  if (answer && answer.offsetHeight > paneOf(el) - 48) to = Math.min(final, Math.max(0, answer.getBoundingClientRect().top - pending - el.getBoundingClientRect().top + el.scrollTop - 12))
  return follow.run(el, () => { el.scrollTop = to })
}
/** DSNB8: is there anything of the conversation below the view? The newest turn is as tall as the pane (thread.css) so that a message just sent has room at the top; that empty room is not "more to read":
 *  the "jump to latest" arrow sat over the last line of an answer that was fully in view. Without a layout (a test) it says yes, as before. */
export function moreBelow(el: HTMLElement): boolean {
  const pane = el.getBoundingClientRect()
  if (!(pane.height > 0)) return true
  let node: HTMLElement | null = el.querySelector<HTMLElement>('.ap-turn:last-of-type') ?? (el.lastElementChild as HTMLElement | null)
  while (node) {
    const kids: HTMLElement[] = [...node.children].filter((k): k is HTMLElement => k instanceof HTMLElement && k.getBoundingClientRect().height > 0)
    if (kids.length === 0) break
    node = kids[kids.length - 1]!
  }
  return !node || node.getBoundingClientRect().bottom > pane.bottom - (el.clientHeight - paneOf(el)) + 4 // 25 Dec 2026: the chat runs on under the box, so what stands there is not in view (it was measured to the end of the whole pane)
}
/** Whether "Jump to latest" is offered: something stands below what is in view, and the thread does not go there by itself. A thread that follows is on its way to the end; one that does not (a long answer stands at its first line, the
 *  person scrolled up) says so from the first line that is under the box, not only once 70 px are. */
export function offersEnd(el: HTMLElement, follow: Pick<Follow, 'distance' | 'isNear' | 'escaped'>): boolean {
  return (!follow.isNear(el) || (follow.escaped && follow.distance(el) > 4)) && moreBelow(el)
}
/** DSNB8: how much of an answer's first lines (4 lines of 22 px) must be in view once it has words. */
export const ANSWER_LINES_PX = 88

/** OUT-2: the newest turn's answer when it is longer than the pane (it is put at its first line), else undefined. */
function longAnswerOf(el: HTMLElement): HTMLElement | undefined {
  const answer = el.querySelector<HTMLElement>('.ap-turn:last-of-type .ap-bubble--agent')
  // 14.10: a pane with no height yet (hidden, or not laid out) has no long answer: every answer was 'longer than the pane' there, so it landed at once and the thread stopped following for good
  return answer && el.clientHeight > 0 && answer.offsetHeight > paneOf(el) - 48 ? answer : undefined
}
/** OUT-2: the view's place with that answer's first line at the top (never past the thread's end). */
const firstLineTop = (el: HTMLElement, answer: HTMLElement): number => Math.min(el.scrollHeight - el.clientHeight, Math.max(0, answer.offsetTop - 12))
/** B1410 (founder, 15 Dec 2026: "when I scroll, it never ends in the agent ... it's like a infinite scroll"): the turns whose long answer was put at its first line, or that the person
 *  brought to the bottom themselves while their answer was already long (their scroll, "Jump to latest"). A turn is put at its first line once: it used to be done again each time the
 *  person reached the end (reaching it turns following back on, and the next render threw the view back to the answer's first line, with "Jump to latest" up again). */
const landedTurns = new WeakSet<Element>()
/** The person brought the thread to its bottom themselves: the answer they were reading is not put back at its first line. */
function seenToEnd(el: HTMLElement): void {
  const turn = longAnswerOf(el)?.closest('.ap-turn')
  if (turn) landedTurns.add(turn)
}

/** Render counters for the long-chat test (a streaming chunk must not re-render old turns). */
export const perfCounters = { turnRenders: 0 }

export function buildTurns(messages: UIMessage[], runIds: string[], runByMessage: Record<string, string>): Turn[] {
  const turns: Turn[] = []
  for (const m of messages) {
    if (m.role === 'user' && pendingTail(m) && turns.length > 0) { (turns[turns.length - 1]!.tailUsers ??= []).push(m); continue }
    if (m.role === 'user' || turns.length === 0) turns.push({ key: m.id, user: m.role === 'user' ? m : undefined, assistants: m.role === 'user' ? [] : [m] })
    else turns[turns.length - 1]!.assistants.push(m)
  }
  const used = new Set<string>()
  for (const t of turns) {
    const explicit = [...t.assistants.map(a => runIdOf(a) ?? runByMessage[a.id]), t.user ? (runByMessage[t.user.id] ?? (t.assistants.length === 0 ? runIdOf(t.user) : undefined)) : undefined].find(Boolean)
    if (explicit && runIds.includes(explicit)) { t.runId = explicit; used.add(explicit) }
  }
  // Turns without an assistant message yet (run planning, awaiting rules or approval) pair with runs in order.
  const free = runIds.filter(id => !used.has(id))
  // R101 UI-6: a run no message names yet is the NEWEST one, so it belongs to the newest turns that have no run. The copied conversation of a forked chat (and an older chat
  // whose runs were removed) has turns with no run at all, and pairing from the start would hang the new task's card under the oldest of them.
  const open = turns.filter(t => !t.runId)
  const skip = free.length <= open.length ? open.length - free.length : 0
  for (const t of open.slice(skip)) if (free.length > 0) t.runId = free.shift()
  for (const id of free) turns.push({ key: `run-${id}`, assistants: [], runId: id })
  // R101 plat r2: a message of the SAME run with no answer of its own after it ("stop please") belongs before that run's closing lines, in the same turn
  const merged: Turn[] = []
  for (const t of turns) {
    const prev = merged.at(-1)
    if (prev && t.user && t.assistants.length === 0 && t.runId && prev.runId === t.runId && prev.assistants.length > 0) (prev.extraUsers ??= []).push(t.user)
    else merged.push(t)
  }
  // CE-1 (security review, 23 Dec): a message typed while the answer streamed joins the same run (a turn of its own once it has an answer, or a bubble of the turn before): an edit folds by run,
  // so it would hide the earlier question too. Such a run's turns offer no Edit.
  const perRun = new Map<string, number>()
  for (const t of merged) if (t.runId) perRun.set(t.runId, (perRun.get(t.runId) ?? 0) + (t.user ? 1 : 0) + (t.extraUsers?.length ?? 0) + (t.tailUsers?.length ?? 0))
  for (const t of merged) if (t.runId && (perRun.get(t.runId) ?? 0) > 1) t.sharedRun = true
  return merged
}

/** 14.10: a turn drawn under one key keeps it when the same conversation comes back with new message ids (the stored copy after a run): same place, same words of the person
 *  (or, with no message of theirs, the same run). A new key would make React drop the turn and draw it again: every fade of it ran a second time, the rows that load their facts
 *  ("Tabs ... used") were gone for a frame so the answer jumped, and the answer's land-once memory (it is kept per element) was lost. `alias` keeps the mapping for the next renders. */
export function keepTurnKeys(next: Turn[], shown: Turn[], alias: Map<string, string>): Turn[] {
  return next.map((t, i) => {
    const known = alias.get(t.key)
    if (known) return { ...t, key: known }
    const was = shown[i]
    if (!was || was.key === t.key || next.some(x => x.key === was.key)) return t
    const same = t.user && was.user ? t.user.role === was.user.role && textOf(t.user) === textOf(was.user) : !t.user && !was.user && !!t.runId && t.runId === was.runId
    if (!same) return t
    alias.set(t.key, was.key)
    return { ...t, key: was.key }
  })
}

function textOf(m: UIMessage): string {
  return m.parts.map(p => (p.type === 'text' ? p.text : '')).join('').trim()
}

/** THR-7: "Run again" on a stopped or failed task sends the same words. That turn is drawn as a small divider, not a second bubble.
 *  Only after a run that did NOT finish: the same sentence sent again after a finished answer is a real second question. */
export function rerunKeysOf(turns: Turn[], runs: Record<string, RunView>): string[] {
  const out: string[] = []
  for (let i = 1; i < turns.length; i++) {
    const cur = turns[i]!
    const prev = turns[i - 1]!
    if (!cur.user || !prev.user || !prev.runId) continue
    const prevState = runs[prev.runId]?.state
    if (prevState !== 'stopped' && prevState !== 'error' && prevState !== 'interrupted') continue
    if (textOf(cur.user) === textOf(prev.user) && textOf(cur.user) !== '' && textOf(cur.user) !== CONTINUE_TEXT) out.push(cur.key)
  }
  return out
}

/** MDL-1: the model that answered a turn (its display name), known once the run has its receipt. */
// U1-12: the AI by its own name ("Opus 5.5", "Qwen3 8B"), never the kind of provider or a raw id ("Custom (OpenAI-compatible) qa-model")
// 26 Dec 2026: a coding agent by its name and model, without the thinking level and Fast; `model` is '' while the agent had not said which one it runs on
const ranOn = (run: RunView | undefined): { name: string; agent?: string; model?: string } | undefined => {
  const raw = String(run?.receipt?.leaves?.model.provider ?? '').trim()
  // 14.12 clarity (found in the schedules walk): a turn answered without any AI (typed words that pause a schedule, a rule-only message) has no model: it never draws "Model changed to unknown"
  if (!raw || /(^|\/)unknown$/i.test(raw)) return undefined
  if (run?.timeline.some((t) => t.kind === 'event' && t.event.type === 'notice' && (t.event.tpl === 'notice.schedule_words' || t.event.tpl === 'notice.agent_words'))) return undefined
  const name = answeredBy(raw)?.name || modelLabel(raw)
  if (!name) return undefined
  if (name !== raw) return { name }
  const { agent, model } = agentRan(raw)
  return { name: model ? `${agent} · ${model}` : agent, agent, model }
}
const sameRan = (a: NonNullable<ReturnType<typeof ranOn>>, b: NonNullable<ReturnType<typeof ranOn>>): boolean => a.name === b.name || (!!a.agent && a.agent === b.agent && (!a.model || !b.model))

/** MDL-1: the turns in which the person's model differs from the one before ("Now using ..."): between runs, never inside one. */
export function modelSwitchKeysOf(turns: Turn[], runs: Record<string, RunView>): string[] {
  const out: string[] = []
  let prev: ReturnType<typeof ranOn>
  for (const t of turns) {
    const now = t.runId ? ranOn(runs[t.runId]) : undefined
    if (!now) continue
    if (prev && sameRan(prev, now)) { if (now.model) prev = now; continue }
    if (prev) out.push(`${t.key}@@${now.name}`)
    prev = now
  }
  return out
}

export const clockText = (at: number): string => new Date(at).toLocaleTimeString(currentLocale(), { hour: 'numeric', minute: '2-digit' })

function RerunDivider({ at }: { at?: number }) {
  return (
    <div className="ap-rerun" role="separator" data-testid="rerun-divider">
      <span className="ap-rerun__text">{at ? tr("pn.chat.Messages.ranAgain2", { at: clockText(at) }) : tr("pn.chat.Messages.ranAgain")}</span>
    </div>
  )
}

/** OUT-7: a long message of the person's shows 8 lines and "Show more". */
function UserBubble({ message, onEdit }: { message: UIMessage; /** 14.12 clarity (C1): Edit on the latest message (absent where it is not offered) */ onEdit?: () => void }) {
  const note = pendingNoteOf(message)
  const [expanded, setExpanded] = useState(false)
  const [clipped, setClipped] = useState(false)
  const ref = useRef<HTMLParagraphElement>(null)
  const text = textOf(message)
  // U1-16: measured again whenever the bubble's width changes (the hand-off glide starts it narrow: a one-line message must not keep a "Show more" from that moment)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => { if (!expanded) setClipped(el.scrollHeight > el.clientHeight + 1) }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text, expanded])
  // 17 Dec (founder): one Copy icon under the person's message, and the right-click menu's "Copy message" is the same copy: the whole text, also when the bubble shows only its first 8 lines
  const bubble = useRef<HTMLDivElement>(null)
  const copy = () => copyPlain(text)
  useBubbleCopy(bubble, copy)
  const chatId = useApp(s => s.chatId)
  useLayoutEffect(() => { queueMicrotask(() => takeFlight(bubble.current, chatId, text)) }, []) // the words that were just sent land here from the box (sendFly.ts), measured once the chat stands for them (the anchor below), before the frame is drawn
  return (
    <>
      <div ref={bubble} className="ap-bubble ap-bubble--user" data-flip="user" data-pending={note ? message.id : undefined} data-clipped={clipped || undefined} data-expanded={expanded || undefined}>
        <UserAttachments message={message} />
        <p ref={ref} className="ap-bubble__text" dir="auto">{text}</p>
        {(clipped || expanded) && <button type="button" className="ap-link-btn ap-bubble__more" aria-expanded={expanded} onClick={() => setExpanded(e => !e)}>{expanded ? tr("pn.approvals.ApprovalCard.showLess") : tr("pn.chat.Messages.showMore")}</button>}
        {text && <div className="ap-mine" data-testid="message-actions">{onEdit && <MessageEditButton onEdit={onEdit} />}<MessageCopy label={tr("pn.app.copyMessage")} onCopy={copy} /></div>}
      </div>
      {note && <p className="ap-pending-note" data-testid="pending-note" data-note={note} role="status">{tr(PENDING_KEYS[note])}</p>}
    </>
  )
}

/** How long a bubble that lost a line keeps its room. */
const HOLD_MS = 900
/** 17 Dec: the agent's words as one bubble. The right-click menu's "Copy answer" asks the bubble for its copy: the answer's own text (not the words of its buttons), checked by the engine like the icon under it,
 *  and nothing while the task still writes it (the engine has not looked at it yet). */
function AnswerBubble({ copy, className, children, seen, hold, ...rest }: { copy: (() => Promise<void>) | undefined; className: string; children: ReactNode; /** 14.11: told the bubble's height whenever it has one (the turn keeps it while the next sentence is on its way) */ seen?: (height: number) => void; /** 14.11: the task works: when one of the bubble's pieces of words is gone (the line moved up into the live line) the bubble keeps its height until the next words come */ hold?: boolean }) {
  const el = useRef<HTMLDivElement>(null)
  useBubbleCopy(el, copy)
  const base = useRef<{ h: number; n: number; w: number } | null>(null)
  const letGo = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(letGo.current), [])
  useLayoutEffect(() => {
    const node = el.current
    if (!node) return
    if (!hold) { node.style.minHeight = ''; base.current = null; return }
    // the height the words have by themselves (the held height is not measured: clearing it for a moment would let the thread clamp its view)
    const r = node.getBoundingClientRect()
    const last = node.lastElementChild
    const cs = getComputedStyle(node)
    const natural = last ? last.getBoundingClientRect().bottom - r.top + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderBottomWidth) || 0) : r.height
    if (!(r.height > 0) || !(natural > 0)) return
    const was = base.current
    const n = node.children.length
    if (was && Math.abs(was.w - r.width) < 1 && n < was.n && natural < was.h) {
      node.style.minHeight = `${was.h}px`
      // the next sentence usually comes at once; when it does not, the empty line is given back and the chat comes down in one glide (rise.ts)
      if (letGo.current === undefined) letGo.current = window.setTimeout(() => { letGo.current = undefined; node.style.minHeight = ''; base.current = null }, HOLD_MS)
      return
    }
    window.clearTimeout(letGo.current); letGo.current = undefined
    node.style.minHeight = ''
    base.current = { h: natural, n, w: r.width }
  })
  useLayoutEffect(() => {
    const node = el.current
    if (!node || !seen) return
    const read = (): void => { const h = node.getBoundingClientRect().height; if (h > 0) seen(h) }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(node)
    return () => ro.disconnect()
  }, [seen])
  return <div ref={el} className={className} {...rest}>{children}</div>
}

/** 14.11 (review, nav-heavy run): while a task works, the words it said before a step move up into the live line and the thread's line for them is gone until the next sentence arrives (a frame with the stand-in
 *  model, seconds with a real one): everything under it jumped up one line and down again, at every step. The place of a bubble that has gone stays (the same height, nothing drawn) until its next words come or the task ends. */
function useKeptRoom(live: boolean): { seen: (mi: number) => (height: number) => void; room: (mi: number) => number | undefined } {
  const heights = useRef(new Map<number, number>())
  const seenFor = useRef(new Map<number, (height: number) => void>())
  const liveNow = useRef(live)
  liveNow.current = live
  if (!live) heights.current.clear()
  return {
    seen: mi => { let f = seenFor.current.get(mi); if (!f) { f = h => { if (liveNow.current) heights.current.set(mi, h) }; seenFor.current.set(mi, f) } return f },
    room: mi => (live ? heights.current.get(mi) : undefined),
  }
}

interface TurnViewProps { chatId: string; user?: UIMessage; assistants: UIMessage[]; extraUsers?: UIMessage[]; tailUsers?: UIMessage[]; runId?: string; sharedRun?: true; isLast: boolean; streaming: boolean; rerun: boolean; /** MDL-1: the model this turn switched to ("Now using ...") */ nowUsing?: string; /** R101 UI-6: this chat can be forked (it is saved and not an imported archive): the answer's More offers "Fork from here" */ forkable: boolean; onRunAgain: (text: string) => void; /** RULED 14 Dec 2026: this turn's message is sent and the task has not started yet */ pending?: boolean; /** DSNB2: …and the safety check is taking a moment: the line says so (the words, under the message) */ starting?: boolean }

const sameList = (a: UIMessage[], b: UIMessage[]) => a.length === b.length && a.every((m, i) => m === b[i])

const TurnView = memo(function TurnView({ chatId, user, assistants, extraUsers, tailUsers, runId, sharedRun, isLast, streaming, rerun, nowUsing, forkable, pending, starting, onRunAgain }: TurnViewProps) {
  perfCounters.turnRenders += 1
  // 90 §9: once the run is over the answer is the model's last words; its narration on the way ("Opening the page.") is not
  // printed as the answer (the work log above already tells what it did).
  const run = useRun(runId)
  const runState = run?.state
  const live = !!run && !isTerminal(run.state)
  // the run is over the moment it is terminal: the chat's chunk stream closes a moment later (400 ms grace), and the answer must not blink out in between
  const over = !!runId && !!runState && isTerminal(runState)
  const room = useKeptRoom(live && !over)
  const stopped = runState === 'stopped' || runState === 'interrupted'
  // DSNB13c (REAL51): the words' keys do not hold the message's id: the chat replaces it when the run's second turn starts in the same stream (and again when the saved messages arrive), and a changed key drew the answer again from its first word (the narration kept
  // at the top was dropped with it, and the 'first sight' of the text restarted). A message is named by its place in the turn, as its bubble already is.
  const segs = assistants.map((m, mi) => getMessageSegments(m.id === `a${mi}` ? m : { ...m, id: `a${mi}` }, isLast && mi === assistants.length - 1, streaming))
  const texts = segs.flat().filter(seg => seg.type === 'text')
  const lastText = texts[texts.length - 1] as { key: string; text: string; done: boolean } | undefined
  // THR-1: the text the model is writing now is the ANSWER (full ink, in the thread) unless a step follows it: words said before a step
  // are a preamble ("Opening the checkout page."), which feed the live line. The step count when the text first appeared tells which.
  const first = useRef<{ key: string; steps: number } | undefined>(undefined)
  if (lastText && first.current?.key !== lastText.key) first.current = { key: lastText.key, steps: run?.steps ?? 0 }
  const answering0 = !!run && live && isLast && streaming && (runState === 'running' || runState === 'planning') && !!lastText && lastText.text.trim().length > 0
    && run.steps === first.current?.steps && !isBlockedOnPerson(run)
  // ERR-1: a task that stopped at a limit shows the card where the answer would be; the model's last words are a preamble, not an answer
  const limit = run ? limitStopOf(run) : undefined
  // no run yet (an imported or older chat): every text is shown as before; with a run only the last text is the answer
  const showAll = !runId || !run
  // (a failed run is the same: the card says what happened, and the model's last words were a preamble, not an answer)
  // (R101 RA-3: except a task that stopped because fewer pages were opened than asked: its answer stays, with the card under it saying what was not opened)
  // (LONGRUN3: except a limit whose wrap-up step wrote its answer: core marks the notice `answered`; that answer is shown, with the card under it)
  const answerGate = (!limit || (!!run && limitAnswered(run))) && (runState !== 'error' || (!!run && !!shortfallOf(run)))
  // DSNB13c (REAL53, RULED by the team): a text the person has started to read never disappears. The answer the model writes before a step (a list of the prices) stays where it is when the step lands; a later text of the run
  // that repeats or continues it (the chat's second turn writes the list again, a message that starts with a copy of the first one's parts) takes its place in the SAME node, which never gets shorter on the way; a really different
  // one waits, and the held text becomes a quiet note of the work block when the run ends. One node from the first word to the finished turn: it sits in the bubble where it began (chat/heldAnswer.ts has the rules).
  const held = useRef<{ key: string; text: string; mi: number; /** the words still being written when last seen (they may end in the middle of a mark) */ cut: boolean } | undefined>(undefined)
  const lastMi = lastText ? segs.findIndex(s => s.some(x => (x as unknown) === lastText)) : -1
  let later: Relation = 'undecided'
  if (!showAll && live && !over && lastText) {
    const h = held.current
    if (!h) { if (answering0 && isAnswerLike(lastText.text)) held.current = { key: lastText.key, text: lastText.text, mi: Math.max(0, lastMi), cut: !lastText.done } }
    else if (lastText.key === h.key) { h.text = lastText.text; h.cut = !lastText.done }
    // a later text that repeats or continues it: while it is written the interim words and their height stay (the longer of the two); the moment it is complete EXACTLY its words stand there, shorter or with a corrected number
    else { later = relate(h.text, lastText.text, lastText.done); if (later === 'same' && (lastText.done || lastText.text.length > h.text.length)) { h.text = lastText.text; h.cut = !lastText.done } }
  }
  const answering = answering0 && later !== 'different'
  const heldNow = !showAll && live && !over ? held.current : undefined
  const holding = !!heldNow && !answering // the held answer stays on screen although a step, or a different text, follows it
  // SMOOTH 3 (ruled 13 Dec 2026): the first narration bubble stays where it appeared while the run works (it is never removed at the first tool call), and the live line is rendered BELOW it
  const kept = useRef<string | undefined>(undefined)
  if (live && !over && answering && lastText && kept.current === undefined) kept.current = lastText.key
  const keptNow = live && !over ? kept.current : undefined
  // the words on screen: with a run the model's last text is the answer (the held one while the run works), the first narration stays above it; without one (an imported chat) every text is shown
  let answerKey: string | undefined, answerText = '', answerMi = Math.max(0, lastMi)
  // Stop or an error (or a limit) while a held answer was on screen: it stays, quietly marked, as the words the person read; it is not the final answer (no Copy of it, nothing is offered as the result)
  // a turn opened after its end (the chat opened again, the panel started again) never saw the run live: the answer that was held is found again from the saved text parts, by the same rules, so the saved turn shows what the live one showed
  const reopened = !held.current && !showAll && over ? heldFrom(texts as Array<{ key: string; text: string; done: boolean }>) : undefined
  const heldAny = held.current ?? (reopened ? { key: reopened.seg.key, text: reopened.text, cut: reopened.cut, mi: Math.max(0, segs.findIndex(sg => sg.some(x => (x as unknown) === reopened.seg))) } : undefined)
  const stayHeld = stopped || !answerGate ? heldAny : undefined
  const interimStay = !showAll && over && !!stayHeld && (stopped || !answerGate)
  if (interimStay && stayHeld) { answerKey = stayHeld.key; answerText = stayHeld.text; answerMi = stayHeld.mi < assistants.length ? stayHeld.mi : Math.max(0, lastMi) }
  else if (!showAll && answerGate) {
    if (over && lastText) { answerKey = held.current?.key ?? lastText.key; answerText = lastText.text; answerMi = held.current && held.current.mi < assistants.length ? held.current.mi : Math.max(0, lastMi) }
    else if (heldNow && (answering || holding)) { answerKey = heldNow.key; answerText = heldNow.text; answerMi = heldNow.mi }
    else if (answering && lastText) { answerKey = lastText.key; answerText = lastText.text }
  }
  const keptAt = keptNow !== undefined && keptNow !== answerKey ? segs.flatMap((sg, mi) => sg.map(seg => ({ seg, mi }))).find(x => x.seg.type === 'text' && x.seg.key === keptNow) : undefined
  interface Shown { mi: number; key: string; text: string; streaming: boolean; /** DSNB13g (REAL57): the words stand cut off after a Stop or an error: a half-written mark at their very end is not shown as raw marks (display only) */ cut?: boolean }
  const lastAt = assistants.length - 1
  const items: Shown[] = showAll
    ? segs.flatMap((sg, mi) => sg.filter(seg => seg.type === 'text').map(seg => ({ mi, key: seg.key, text: (seg as { text: string }).text, streaming: streaming && isLast && mi === lastAt })))
    : [
      ...(keptAt ? [{ mi: keptAt.mi, key: keptAt.seg.key, text: (keptAt.seg as { text: string }).text, streaming: streaming && isLast && keptAt.mi === lastAt }] : []),
      ...(answerKey !== undefined ? [{ mi: answerMi, key: answerKey, text: answerText, streaming: streaming && isLast && (over || answering), ...(interimStay && stayHeld && (stayHeld.cut || stayHeld.text === lastText?.text) ? { cut: true } : {}) }] : []),
    ]
  // the held text of a run that ended with another text: it is the quiet note of the work block (the finished turn shows the final text only)
  const interim = over && answerGate && !interimStay && heldAny && lastText && lastText.key !== heldAny.key && !repeats(heldAny.text, lastText.text) ? heldAny.text : undefined
  const above = keptNow !== undefined || (live && !over && (answering || holding)) // the words so far sit above the live line while the run works; the finished answer sits under the work log
  // DSNB13: when the answer changes sides of the work block (the end of a task) each part glides to its new place instead of stepping there in one frame
  const turnEl = useRef<HTMLElement>(null)
  // DSNB13c (REAL51): and when the task ENDS the view moves too (the answer is brought into view in the very frame the work block starts to fold: the move used to come ~300 ms later, in ONE frame, when the chat's stream closed): the thread's
  // other parts are remembered as well and glide with the fold, so the fold and the move are ONE movement
  const flipSide = useRef({ above, over })
  const flipBefore = useRef<{ parts: Map<string, number>; others: Array<[HTMLElement, number]>; ended: boolean } | undefined>(undefined)
  if (flipSide.current.above !== above || flipSide.current.over !== over) {
    const ended = over && !flipSide.current.over
    flipSide.current = { above, over }
    flipBefore.current = { parts: snapshotFlip(turnEl.current), others: snapshotSiblings(turnEl.current), ended }
  }
  useLayoutEffect(() => {
    const b = flipBefore.current
    if (!b) return
    flipBefore.current = undefined
    if (b.ended) revealAtEnd(turnEl.current)
    carry(turnEl.current, b.parts) // the chat rides that way as one; what is left of it is each part's own
    playFlip(turnEl.current, b.parts)
    playSiblings(b.others)
  })
  const answer = showAll ? assistants.map(textOf).filter(Boolean).join('\n\n') : (answerKey !== undefined && !interimStay ? answerText.trim() : '')
  const narration = over || answering || (holding && lastText?.key === heldNow?.key) ? undefined : lastText?.text
  // Run again / Ask again send the turn's words as the person's own: never offered for words an outside agent wrote
  const sendable = user && !fromOutsideAgent(user) ? user : undefined
  // PENCIL1: the person edited this task on its plan card before it ran; the edited words are the message that stands after this turn, so this turn is one quiet line (the audit and the history keep both)
  // (after a reload the core's own mark on the old message says the same: it is set only when that run really did nothing)
  // REAL53: and from the save on, while the edit is on its way (even when this turn is still the last one): it was not "stopped before it did anything", it was changed
  const editing = useStore(editSendingStore, s => !!runId && s[chatId] === runId)
  const editedHere = useApp(s => !isLast && !!runId && (prefsOf(s, chatId).editedRuns ?? []).includes(runId))
  const replaced = editing || editedHere || (!isLast && (user?.metadata as { replacedBy?: unknown } | undefined)?.replacedBy === true)
  // 14.12 clarity (C1): the latest message's Edit is open in the box (read before any early return: hooks keep their order)
  const editOpen = useApp(s => !!runId && prefsOf(s, chatId).editing?.runId === runId)
  // 14.12 clarity (C1): a turn that was answered and then edited says so in the person's words; the plan card's edit (nothing ran) keeps its own line
  if (replaced) return <article ref={turnEl} className="ap-turn"><div className="ap-rerun" role="separator" data-testid="edited-divider"><span className="ap-rerun__text">{tr(runState === 'done' ? 'pn.chat.edit.replaced' : 'pc.edit.replaced')}</span></div>{editing && isLast && <PendingLine starting />}</article>
  // 14.12 clarity (C1): Edit on the latest message, as in other AI chats: only while nothing works, never on words an outside agent or a schedule wrote, and only when this turn took no step on a page
  // CE-1 (security review, 23 Dec): a run that holds more than one message of the person (one typed while the answer streamed joined it) has no Edit: the fold goes by run and would hide the earlier question
  const onEdit = isLast && over && !!runId && !!user && !!run && run.steps === 0 && !fromOutsideAgent(user) && principalOfRun(run)?.kind !== 'schedule' && textOf(user).trim().length > 0 && !editOpen && !sharedRun
    ? () => beginMessageEdit(chatId, runId, textOf(user)) : undefined
  const answerBlock = (
    <>
      {/* 22 Dec 2026 (the drawing): no byline over the answer; the AI is named on its own button in the box */}
      {(!stopped || interimStay) && assistants.map((m, mi) => (!items.some(i => i.mi === mi) ? (room.room(mi) && mi > Math.max(-1, ...items.map(i => i.mi)) ? <div key={`a${mi}`} className="ap-bubble-room" aria-hidden="true" data-testid="bubble-room" style={{ height: room.room(mi) }} /> : null) : (
        <AnswerBubble key={`a${mi}`} seen={room.seen(mi)} hold={live && !over} className="ap-bubble ap-bubble--agent" copy={run && !over ? undefined : () => copyAnswerChecked(items.filter(i => i.mi === mi).map(i => i.text).join('\n\n').trim(), run?.receipt?.answerCheck?.commands)} data-flip={`a${mi}`} data-interim={(interimStay && items.some(i => i.mi === mi)) || undefined} data-streaming={(streaming && isLast && mi === assistants.length - 1) || items.some(i => i.mi === mi && i.streaming) || undefined}>
          {items.filter(i => i.mi === mi).map(i => <Markdown key={i.key} text={i.text} streaming={i.streaming} cut={i.cut} noCopy={run && !over ? 'all' : run?.receipt?.answerCheck?.commands} />)}
        </AnswerBubble>
      )))}
    </>
  )
  // DSNB13c (REAL53): the answer and the work block are keyed siblings of one list: when the task ends the answer moves under the block (a move of the same element), it is not drawn again
  const answerEl = <ErrorBoundary key="answer" label="turn.answer">{answerBlock}</ErrorBoundary>
  const runEl = runId ? <ErrorBoundary key="run" label="turn.run" watch={run?.timeline.length}><RunBlock runId={runId} narration={narration} answering={answering} onResume={() => onRunAgain(CONTINUE_TEXT)} onRunAgain={sendable ? () => onRunAgain(textOf(sendable)) : undefined} task={user ? textOf(user) : undefined} isLast={isLast} interim={interim} wrote={interimStay} /></ErrorBoundary> : null
  return (
    <article ref={turnEl} className="ap-turn" data-latest={isLast || undefined} data-answering={answering || undefined}>
      {nowUsing && <ModelNotice label={nowUsing} />}
      {rerun ? <RerunDivider at={run?.startedAt} /> : user && <UserBubble message={user} {...(onEdit ? { onEdit } : {})} />}
      {extraUsers?.map(u => <UserBubble key={u.id} message={u} />)}
      {pending && !runId && <PendingLine starting={starting} />}
      {/* 22 Dec 2026 (the drawing): the answer first, then the one line of everything it did, then the small keys under it */}{[answerEl, ...(runId && over && runState === 'done' && !replaced ? [<ErrorBoundary key="result" label="turn.result"><ResultCard runId={runId} /></ErrorBoundary>] : []), runEl]}
      {run && limit && !stopped && <ErrorBoundary label="turn.limit"><LimitCard run={run} limit={limit} onContinue={() => onRunAgain(CONTINUE_TEXT)} /></ErrorBoundary>}
      {tailUsers?.map(u => <UserBubble key={u.id} message={u} />)}
      {runId && <ErrorBoundary label="turn.footer"><ResultFooter runId={runId} answer={stopped ? '' : answer} isLast={isLast} onRunAgain={sendable ? () => onRunAgain(textOf(sendable)) : undefined} forkAt={forkable ? (assistants.at(-1)?.id ?? user?.id) : undefined} /></ErrorBoundary>}
      {/* R101 UI-6: the turns a fork was made with have no run of their own (the run stayed with the parent): their answer still copies and can be forked from */}
      {!runId && forkable && !(streaming && isLast) && assistants.length > 0 && <PlainFooter chatId={chatId} answer={answer} forkAt={assistants.at(-1)!.id} />}
    </article>
  )
}, (a, b) => a.chatId === b.chatId && a.user === b.user && a.runId === b.runId && a.sharedRun === b.sharedRun && a.isLast === b.isLast && a.rerun === b.rerun && a.nowUsing === b.nowUsing && a.forkable === b.forkable && a.pending === b.pending && a.starting === b.starting && (!a.isLast || a.streaming === b.streaming) && sameList(a.assistants, b.assistants) && sameList(a.extraUsers ?? [], b.extraUsers ?? []) && sameList(a.tailUsers ?? [], b.tailUsers ?? []))

/** RULED 14 Dec 2026 (founder: "when I send the task to the agent, it doesn't automatically start the work"): from the moment a message is sent the work shows: the one live line (the moving mark and a plain word) sits under the message,
 *  before the task's first event and whatever the safety check takes. It is the same line the task's own live line continues, and it is gone in the same frame the task starts or fails. */
function PendingLine({ starting }: { starting?: boolean }) {
  // DSNB2: ONE row, the same element all the way: the plain word first, then (where the build has an account and the check takes a moment) the words of the safety check; the text changes in place, nothing is added or moved
  const words = useStartingWords(starting === true)
  return (
    <div className="ap-live ap-live--pending" data-testid="pending-line" role="status">
      <AgentLights state="working" size={16} />
      {words ? <span className="ap-live__text" data-testid="starting-line">{words}</span> : <span className="ap-live__text">{tr("nt.boxThinking")}</span>}
    </div>
  )
}

/** The id of the newest message the person SENT (not one the agent read from the tray: those are in `delivered`). */
export function newestSentId(messages: UIMessage[], delivered: ReadonlyArray<{ id: string; mine?: boolean }> | undefined): string | undefined {
  const handed = new Set((delivered ?? []).filter(d => !d.mine).map(d => d.id))
  for (let i = messages.length - 1; i >= 0; i--) { const m = messages[i]!; if (m.role === 'user' && !handed.has(m.id)) return m.id }
  return undefined
}

export function Messages({ chatId, messages, streaming, pending, starting, onRunAgain }: { chatId: string; messages: UIMessage[]; streaming: boolean; /** a message was sent and no task has started yet: the last turn shows the live line at once */ pending?: boolean; /** …and the check with Acira's safety server is taking a moment: that line says so */ starting?: boolean; onRunAgain: (text: string) => void }) {
  const runIds = useChatRunIds(chatId)
  const runByMessage = useStore(runsStore, s => s.runByMessage)
  // R101 UI-6: only a chat the core has saved can be forked (a new chat has nothing stored yet), and never an imported archive
  const forkable = useApp(s => { const c = s.chats.find(x => x.id === chatId); return !!c && c.readOnly !== true })
  // R101 E5: another AI from here on is told once, under the last turn; written by the person's own pick or by the message that goes to it (features/model/modelChoice.ts), never by a setting that finishes loading
  const modelNotices = useApp(s => prefsOf(s, chatId).modelNotices)
  const scroller = useRef<HTMLDivElement>(null)
  // where the person was reading when they left this chat (kept for the session): a chat left in the middle comes back in the middle, one left at its bottom at its bottom
  const place = useRef(placeMemory.get(chatId))
  // the follow rule (follow.ts, ported from use-stick-to-bottom): the thread follows new content only while the person is at the bottom
  const follow = useRef<Follow>(null as unknown as Follow)
  if (!follow.current) follow.current = new Follow(place.current ? !place.current.stick : false)
  const anchor = useRef<number | null>(null)
  useLayoutEffect(() => { const el = scroller.current; if (!el) return undefined; followOf.set(el, follow.current); return () => { followOf.delete(el) } }, [])
  const runAgainRef = useRef(onRunAgain)
  runAgainRef.current = onRunAgain
  const stableRunAgain = useCallback((text: string) => runAgainRef.current(text), [])
  // 14.10: the stored copy that replaces the conversation after a run (useAgentChat, 350 ms after it ends) gives the same messages other ids: the turn keeps its key (no remount, no second fade, no empty row)
  const shownTurns = useRef<{ chatId: string; turns: Turn[]; alias: Map<string, string> }>({ chatId, turns: [], alias: new Map() })
  if (shownTurns.current.chatId !== chatId) shownTurns.current = { chatId, turns: [], alias: new Map() }
  const turns = keepTurnKeys(buildTurns(messages, runIds, runByMessage), shownTurns.current.turns, shownTurns.current.alias)
  // DSNB13c (REAL51): a turn keeps ONE key from its first sight to the end of its run. Its first message changes id when the chat stores it (the sent words get their saved id about 300 ms after the end of a task), and a key made of that id
  // threw the whole turn away and drew it again (the work block, the answer, the tabs row, every fold and the person's open rows) in the middle of the end of the task. The run is the turn's lasting name.
  const turnKeys = useRef(new Map<string, string>())
  const taken = new Set<string>()
  for (const t of turns) {
    const kept = t.runId ? turnKeys.current.get(t.runId) : undefined
    if (kept && !taken.has(kept) && !turns.some(o => o !== t && o.key === kept)) t.key = kept
    else if (t.runId && !turnKeys.current.has(t.runId)) turnKeys.current.set(t.runId, t.key)
    taken.add(t.key)
  }
  shownTurns.current.turns = turns
  const tail = useTail(turns)
  // THR-7: which turns are a "Ran again" (a primitive, so the selector stays stable)
  const rerunKey = useStore(runsStore, s => rerunKeysOf(turns, s.runs).join('|'))
  const reruns = new Set(rerunKey ? rerunKey.split('|') : [])
  // MDL-1: "Now using <model>" where the model changed between two runs (a primitive string, so the selector stays stable)
  const switchKey = useStore(runsStore, s => modelSwitchKeysOf(turns, s.runs).join('|'))
  // 26 Dec 2026: a turn that was drawn before its run had ended never gets the line from its receipt: it would be pushed in above a message the person is looking at
  const drawnLive = useRef(new Set<string>())
  const runStates = useStore(runsStore, s => turns.map(t => (t.runId && s.runs[t.runId] && isTerminal(s.runs[t.runId]!.state) ? '1' : '0')).join(''))
  turns.forEach((t, i) => { if (runStates[i] === '0') { drawnLive.current.add(t.key); if (t.runId) drawnLive.current.add(t.runId) } })
  const switches = new Map(switchKey ? switchKey.split('|').map(x => x.split('@@') as [string, string]) : [])
  const [away, setAway] = useState(false)
  // RULED 14 Dec 2026 (founder: "when I send the task ... it glitches up and moves up completely"): the person's own new message is ANCHORED near the top of the view at once (before the next paint), the live line under it, also when they had
  // scrolled up to read; the answer then grows below it without moving it (the follow is off until they come back to the bottom or press "Jump to latest": follow.ts). A message handed to the agent while it worked (a delivered one) and the
  // saved messages arriving as a chat opens are not a send; a chat that mounts with a send still pending (the first message of a new chat) is one.
  const delivered = useApp(s => prefsOf(s, chatId).delivered)
  const sentId = newestSentId(messages, delivered)
  // DSNB13c (REAL51): the sent words get their SAVED id about 300 ms after the end of a task. That is the same message, not a send: the view was put back at the top of the person's message (the anchor ran again) in the middle of the end.
  // A message that was handed over before ("delivered") is not counted; a real send always adds one.
  const handedIds = new Set((delivered ?? []).filter(d => !d.mine).map(d => d.id))
  const sentUsers = messages.filter(m => m.role === 'user' && !handedIds.has(m.id))
  const sentCount = sentUsers.length
  const sentText = sentUsers.length > 0 ? textOf(sentUsers[sentUsers.length - 1]!) : ''
  const seenCount = useRef(sentCount)
  const seenText = useRef(sentText)
  const seenSent = useRef(sentId)
  const mountedPending = useRef(!!pending)
  /** where the turns stand right before a send is drawn: it takes them from there. (They were noted when the chat itself was drawn, and the box, the pane or the person's scroll had moved them since.) */
  const places = useRef<ReadonlyMap<Element, number>>(new Map())
  if (sentId !== seenSent.current && scroller.current) places.current = placesOf(scroller.current)
  useLayoutEffect(() => {
    const atMount = mountedPending.current
    mountedPending.current = false
    if (sentId === seenSent.current && !atMount) return
    if (!atMount && seenSent.current !== undefined && sentId !== undefined && sentCount === seenCount.current && sentText === seenText.current && !messages.some(m => m.id === seenSent.current)) { seenSent.current = sentId; return } // the saved id of the same words
    seenCount.current = sentCount; seenText.current = sentText
    const arrived = seenSent.current === undefined && !atMount // the saved messages arrived as the chat opened: not a send
    seenSent.current = sentId
    if (arrived || !sentId) return
    const el = scroller.current
    if (!el || (place.current && !place.current.stick)) return // the place the person left this chat at is still being put back
    // 14.11: a message handed to the agent from the box is a send of the person's: the bubble it has in the thread (with its quiet line) is the one brought into view
    const mineEl = [...el.querySelectorAll<HTMLElement>('[data-pending]')].find(n => n.dataset.pending === sentId)
    const turn = mineEl?.closest<HTMLElement>('.ap-turn') ?? [...el.querySelectorAll<HTMLElement>('.ap-turn')].at(-1)
    if (!turn) return
    for (const t of el.querySelectorAll('.ap-turn[data-anchored]')) t.removeAttribute('data-anchored')
    turn.setAttribute('data-anchored', '') // the newest turn is as tall as the pane (thread.css), so there is room to put its message at the top
    el.style.setProperty('--ap-room', `${paneOf(el)}px`)
    const bubble = mineEl ?? turn.querySelector<HTMLElement>('.ap-bubble--user') ?? turn
    // DSNB2: the end of the previous turn stays in view above the message (it is obvious the conversation is there, one scroll up); the anchored turn is that much shorter so the pane still ends on it (thread.css)
    const peek = peekAbove(el, bubble)
    el.style.setProperty('--ap-peek', `${peek}px`)
    follow.current.note(el)
    follow.current.anchor(el, bubble, performance.now(), peek)
    follow.current.resume() // 21 Dec 2026: the chat stands on the box: what comes after the message pushes it up, and the newest line is always the one over the box (an answer longer than the pane still opens at its first line)
    makeRoom(el, turn, places.current)
    setAway(offersEnd(el, follow.current))
  }, [sentId])
  // U2-23: a plan card waiting for Run opens at its own top, so "Jump to latest" would only sit on it
  const lastRunId = turns[turns.length - 1]?.runId
  const awaitingRules = useStore(runsStore, s => !!lastRunId && s.runs[lastRunId]?.state === 'awaiting_rules')
  const ended = useStore(runsStore, s => { const st = lastRunId ? s.runs[lastRunId]?.state : undefined; return !!st && isTerminal(st) })

  // OUT-2: follow the newest words only while the person is at the bottom, and never past the first line of an answer that is longer than the pane.
  // B1410: that first line is where the view lands ONCE per answer, and the follow is then off (as after a send: the answer grows below without moving the view) until the
  // person comes back to the bottom; from then on the thread follows the newest words there. Until the person moves the view, it keeps holding that first line (while
  // the first line is still on its way up to the top, and when the run's work log is drawn above the answer as it ends), as it did before.
  const hold = useRef<{ turn: Element; top: number } | undefined>(undefined)
  useEffect(() => {
    const el = scroller.current
    // the place the person left: put it back as soon as the thread is tall enough to hold it (the messages may arrive a moment after the chat opens); never past where they were, and focus is never taken
    if (el && place.current) {
      if (place.current.stick) place.current = undefined // left at the bottom: nothing to put back (and the place is remembered again from now on)
      else {
        if (el.scrollHeight - el.clientHeight >= place.current.top - 1) { el.scrollTop = place.current.top; follow.current.markOwn(el); follow.current.escape(); place.current = undefined; setAway(true) }
        return
      }
    }
    if (!el) return
    follow.current.note(el)
    const held = hold.current, heldAnswer = held && follow.current.escaped && Math.abs(el.scrollTop - held.top) <= 1 ? longAnswerOf(el) : undefined
    if (held && heldAnswer?.closest('.ap-turn') === held.turn) { el.scrollTop = firstLineTop(el, heldAnswer); follow.current.markOwn(el); held.top = el.scrollTop }
    else hold.current = undefined // the person moved the view (or came back to the bottom, or another answer is the newest): it is theirs
    follow.current.run(el, () => {
      const answer = longAnswerOf(el)
      const turn = answer?.closest('.ap-turn')
      if (answer && turn && !landedTurns.has(turn)) {
        landedTurns.add(turn)
        el.scrollTop = firstLineTop(el, answer)
        follow.current.escape()
        hold.current = { turn, top: el.scrollTop }
      } else settleScroll(el)
    })
    // DSNB8 (the answer gets the space): a message just sent is anchored at the top and the answer grows below it with the follow off; where the rows above the answer fill a narrow or low pane the answer began under the fold.
    // While the person has not scrolled, the view moves down just far enough for the first lines of the answer (ANSWER_LINES_PX) to be in view; it never moves up, and never after the person has scrolled.
    const reply = el.querySelector<HTMLElement>('.ap-turn:last-of-type .ap-bubble--agent')
    if (reply && el.clientHeight > 0 && reply.textContent?.trim()) {
      // the whole answer (its words and the result row with its actions under them) when it fits the pane, otherwise the first lines of the words
      const top = reply.getBoundingClientRect().top
      const row = reply.closest('.ap-turn')?.querySelector<HTMLElement>('.ap-result')
      const whole = (row ? row.getBoundingClientRect().bottom : reply.getBoundingClientRect().bottom) - top
      const need = whole <= paneOf(el) - 24 ? whole : Math.min(reply.offsetHeight, ANSWER_LINES_PX)
      const by = top - el.getBoundingClientRect().top + need + 12 - paneOf(el)
      // DSNB13c (REAL51): a part that arrives after the end (the receipt row under the answer) brings the view down with a glide, not in one frame
      if (ended) follow.current.revealSmooth(el, by)
      else follow.current.reveal(el, by)
    }
    const far = offersEnd(el, follow.current)
    setAway(a => (a === far ? a : far))
  })
  // "Show earlier" prepends content: keep what the person was reading where it is.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && anchor.current !== null) {
      el.scrollTop += el.scrollHeight - anchor.current
      anchor.current = null
    }
  })
  // the line that says another AI answers from here on stands under the last turn: at the end of the thread it is brought into view (the box lies over what is below), and the chat glides the few pixels up
  const noticeCount = modelNotices?.length ?? 0, noticesWere = useRef(noticeCount)
  useLayoutEffect(() => {
    const el = scroller.current, more = noticeCount > noticesWere.current, line = el?.lastElementChild as HTMLElement | null; noticesWere.current = noticeCount
    if (!el || !more || !line) return
    const by = el.scrollHeight - el.clientHeight - el.scrollTop
    if (by < 1 || by > line.offsetHeight + 60) return
    el.scrollTop += by; follow.current.markOwn(el)
    if (moves()) el.closest('.ap-messages-wrap')?.animate([{ translate: `0 ${by}px` }, { translate: 'none' }], { duration: DUR * pace(), easing: EZ })
  }, [noticeCount])
  // the newest turn grows at the foot of the chat: it rides up in one glide while the thread follows (rise.ts)
  const turnCount = turns.length
  useLayoutEffect(() => {
    const el = scroller.current, turn = [...(el?.querySelectorAll<HTMLElement>('.ap-turn') ?? [])].at(-1)
    if (!el || !turn) return undefined
    return ridesUp(el, turn, () => follow.current.following && !place.current, () => { if (longAnswerOf(el)) return; follow.current.note(el); settleScroll(el); follow.current.markOwn(el) })
  }, [turnCount, sentId])
  const jump = () => { const el = scroller.current; if (!el) return; follow.current.resume(); seenToEnd(el); el.scrollTop = el.scrollHeight; follow.current.markOwn(el); setAway(false) }
  // FIX-3 (and the follow rule of follow.ts): a scroll event that follows no input of the person's (the content grew under a thread that was following the newest words: a preview picture arriving, a step line, the dock
  // above it growing for a card) is the layout moving, not the person leaving the bottom. The person's own inputs (wheel up, keys, a finger, a held scrollbar button, a selection) leave the bottom at once.
  useEffect(() => {
    const inside = (e: Event): boolean => { const el = scroller.current; return !!el && e.target instanceof Node && el.contains(e.target) }
    // DSNB12: pressing an expander inside the thread (a fold, the card's Options, "Rules · N", Show more) pins the view where it is: what opens grows BELOW the pressed row and nothing re-settles the thread
    // under the person's hand (a re-render while the thread follows used to drag it to its bottom: the row left the pointer by the growth). Scrolling back to the bottom (or "Jump to latest") follows again.
    const pressesExpander = (e: Event): boolean => { const el = scroller.current; return !!el && e.target instanceof Element && el.contains(e.target) && !!e.target.closest('summary, [aria-expanded], [data-pin]') }
    const note = (e: Event) => {
      const f = follow.current, el = scroller.current
      if (e.type === 'pointermove' && !(e as PointerEvent).buttons) return
      if (e.type === 'pointerdown') { f.pointer(true); if (!((e as PointerEvent).button > 0) && pressesExpander(e)) f.pin() }
      else if (e.type === 'pointerup' || e.type === 'pointercancel') f.pointer(false)
      else if (e.type === 'wheel') { if (el && inside(e)) f.wheel(el, (e as WheelEvent).deltaY); else f.input() }
      else if (e.type === 'keydown') { if (inside(e)) { f.key((e as KeyboardEvent).key); if (((e as KeyboardEvent).key === 'Enter' || (e as KeyboardEvent).key === ' ') && pressesExpander(e)) f.pin() } else f.input() }
      else if (e.type === 'click') { if (pressesExpander(e)) f.pin() } // an expander opened without a pointer press (assistive technology, a script, a synthesized click) is pinned the same
      else if (e.type === 'touchstart') { const y = (e as TouchEvent).touches[0]?.clientY; if (inside(e) && y !== undefined) f.touchStart(y); else f.input() }
      else if (e.type === 'touchmove') { const y = (e as TouchEvent).touches[0]?.clientY; if (inside(e) && y !== undefined) f.touchMove(y); else f.input() }
      else f.input()
    }
    const types = ['wheel', 'keydown', 'click', 'pointerdown', 'pointerup', 'pointercancel', 'pointermove', 'touchstart', 'touchmove'] as const
    for (const t of types) window.addEventListener(t, note, { capture: true, passive: true })
    return () => { for (const t of types) window.removeEventListener(t, note, { capture: true }) }
  }, [])
  // D1: when the dock above/below grows (an approval, an error, the composer) the thread gets shorter without a scroll event: a thread that was
  // following the newest words keeps following them, so "Jump to latest" is never offered for a thread that never left the bottom
  const [room, setRoom] = useState(true)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      // 14.11 (review): the room of the newest sent turn is set FIRST (the thread's new height), then the view settles: the other way round it was settled to the bottom of the OLD room (a frame at the end of the thread: the
      // first-run note above the composer, or the composer changing its height, moved the whole view 52 px for one frame) and then clamped back when the room shrank
      el.style.setProperty('--ap-room', `${paneOf(el)}px`) // the newest sent turn is as tall as the pane (thread.css)
      follow.current.note(el)
      follow.current.restore(el)
      follow.current.run(el, () => settleScroll(el))
      setRoom(paneOf(el) >= JUMP_MIN_HEIGHT)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // B1410 (founder, 16 Dec, picture 20): while "Jump to latest" floats over the thread, the thread's bottom fade grows to the arrow's height (r101-edges.css 6), so no word is ever drawn under it
  const jumpShown = away && room && !awaitingRules
  const jumpLeaves = usePresence(jumpShown, 140) // review B29: the arrow has a way out (it shrinks away, r101-wait.css), not gone at once
  return (
    <div className="ap-messages-wrap">
      <div
        ref={scroller}
        className="ap-messages"
        data-jump={jumpShown ? '' : undefined}
        role="log"
        aria-label={tr("pn.chat.Messages.conversation")}
        aria-live="off"
        tabIndex={0}
        onScroll={e => {
          const el = e.currentTarget
          const was = follow.current.escaped
          const far = follow.current.scroll(el)
          el.style.setProperty('--ap-room', `${paneOf(el)}px`)
          follow.current.restore(el) // the pane grew before the content caught up: the view goes back to where it was
          if (was && follow.current.following) seenToEnd(el) // B1410: they came back to the bottom themselves
          if (!place.current) rememberPlace(chatId, el.scrollTop, !far)
          const more = offersEnd(el, follow.current)
          setAway(a => (a === more ? a : more))
        }}
      >
        <ForkedFrom chatId={chatId} />
        {tail.hidden > 0 && (
          <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-earlier" onClick={() => { anchor.current = scroller.current?.scrollHeight ?? null; follow.current.escape(); tail.showEarlier() }}>
            {trRich("pn.chat.Messages.showEarlierMessages", { hidden: tail.hidden })}</button>
        )}
        {tail.visible.map((t, ti) => {
          // the notices told when the AI was switched sit after the last turn of the run they were made in; the older "the receipt says another AI answered" line steps aside when one is already there
          const after = (modelNotices ?? []).filter(n => n.runId && t.runId === n.runId && !tail.visible.slice(ti + 1).some(x => x.runId === n.runId))
          const before = tail.visible[ti - 1]
          const told = !!before && (modelNotices ?? []).some(n => n.runId && before.runId === n.runId)
          return (
            <Fragment key={t.key}>
              <ErrorBoundary label="chat.turn"><TurnView chatId={chatId} user={t.user} assistants={t.assistants} extraUsers={t.extraUsers} tailUsers={t.tailUsers} runId={t.runId} {...(t.sharedRun ? { sharedRun: true as const } : {})} isLast={ti === tail.visible.length - 1} streaming={streaming} rerun={reruns.has(t.key)} nowUsing={told || drawnLive.current.has(t.key) || (!!t.runId && drawnLive.current.has(t.runId)) ? undefined : switches.get(t.key)} forkable={forkable} pending={(pending && ti === tail.visible.length - 1 && !t.runId) || undefined} starting={(starting && ti === tail.visible.length - 1 && !t.runId) || undefined} onRunAgain={stableRunAgain} /></ErrorBoundary>
              {after.map(n => <ModelNotice key={n.id} label={n.label} />)}
            </Fragment>
          )
        })}
      </div>
      {/* R101 W-UX (W14): round, arrow-only, frosted; the words are its name and tooltip */}
      {jumpLeaves.mounted && <button type="button" className="ap-jump" data-closing={jumpLeaves.closing || undefined} inert={jumpLeaves.closing || undefined} data-testid="jump-latest" aria-label={tr('ap.jumpLatest')} title={tr('ap.jumpLatest')} onClick={jump}><ArrowRight size={16} /></button>}
    </div>
  )
}
