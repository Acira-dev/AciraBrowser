// SPDX-License-Identifier: AGPL-3.0-only
// S4 permission card shell. Rendering it never starts anything: the run waits in 'awaiting_rules' until Run.
// The policy engine (stream C) clamps every edit: the panel only proposes changes through card.edit and shows what
// comes back, so a locked floor or a saved Block can never be loosened from here.
// R101 F2/F3 (spec 2.10, board 07): the card shows ALL its rules at once (the engine's `groups`: the card's sites first, then other sites, then "All websites"),
// each with where it comes from; one row layout (CardRule); the decision is a fixed 72px control that opens a menu. The card grows with the thread (no inner
// scroll, nothing overlays a row) and its footer is sticky, so Run is reachable at every scroll position. The footer says who made the card:
// the rules engine from the person's words, or the AI (checked by Acira).
import type { CardGroup, CardRow, Decision, PermissionCard as PermissionCardData } from '@contracts'
import { ChevronRight, ShieldCheck } from '@/ui/icons'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { disarmEsc } from '../app/keyboard'
import { createPortal } from 'react-dom'
import { Icon } from '@browser/features/agent-ui/icons'
import { before, boxOf, closed, comes, leaves, moves, opened, rectOf, type Before, type Rect } from '@browser/features/agent-ui/motion'
import { Head, IconButton, Item, Key, Switch, TextButton } from '@browser/features/agent-ui/Parts'
import { useBoxOver, usePlanPlace } from '../chat/boxState'
import { ipc } from '../ipc/client'
import type { CardEdit } from '../ipc/types'
import { formatEstimate } from '../run/format'
import { openSettings, prefsOf, useApp } from '../state/app'
import { openPostureMenu } from '../chat/ChipRow'
import { editLoses, sendEditedTask, stopChat } from '../chat/useAgentChat'
import { typedEdit } from '../chat/typedInput'
import { wasTypedSend } from '../chat/typedSends'
import { runsStore } from '../state/runs'
import { restoreComposerFocus } from '../approvals/focus'
import { attachTitleEdit, closeTitleEdit, markTitleSaved, openTitleEdit, patchTitleEdit, reopenTitleEdit, runEditBusy, titleEditOf, useTitleEdit } from './titleEdit'
import { plainError } from '../approvals/plainError'
import { CORE_CUT_FROM, humanTitle } from '../chats/humanTitle'
import { tr, trRich, listOf, sayText, useTr, listFacts } from '../ui/tr'
import { plainModelName } from '../features/model/modelChoice'
import { CardRule } from './CardRule'
import { CardAppRow } from './CardAppRow'
import { CardFlowRow } from './CardFlowRow'
import { resolveRows } from './cardRows'
import { useAiName } from '../features/model/aiIdentity'
import { stepIcon } from './stepIcon'

/** PRECARD2: how long Run waits for the model's check of the sites; after it Run is enabled with what is known (the runtime's own check gives up at 6 s: this is the card's honest upper bound). */
export const CHECK_CAP_MS = 8000
const hostLabel = (o: string): string => { try { return new URL(o.replace('://*.', '://wildcard.')).hostname.replace(/^www\./, '').replace(/^wildcard\./, '*.') } catch { return o } }

/** The task's words for the card's title: an address reads as its host (90 §4: no scheme, port or path in titles). */
/** D12: the core's own cut mark ("…" at 40 characters) and the half-cut word before it are not part of the title: the row cuts by width (humanTitle, the chats' rule). */
export const humanize = (t: string): string => humanTitle(t)
/** "It asks before paying, submitting or signing in." */
const GERUND: Record<string, string> = {
  purchase: tr("pn.permissions.gerund.purchase"), payment_entry: tr("pn.permissions.gerund.payment_entry"), transfer: tr("pn.permissions.gerund.transfer"), subscribe: tr("pn.permissions.gerund.subscribe"), submit_form: tr("pn.permissions.gerund.submit_form"),
  send_message: tr("pn.permissions.gerund.send_message"), post_public: tr("pn.permissions.gerund.post_public"), delete: tr("pn.permissions.gerund.delete"), account_change: tr("pn.permissions.gerund.account_change"), oauth_consent: tr("pn.permissions.gerund.oauth_consent"), legal_assent: tr("pn.permissions.gerund.legal_assent"),
  credential_fill: tr("pn.permissions.gerund.credential_fill"), credential_entry: tr("pn.permissions.gerund.credential_entry"), card_fill: tr("pn.permissions.gerund.card_fill"), file_upload: tr("pn.permissions.gerund.file_upload"),
  file_download: tr("pn.permissions.gerund.file_download"), connector_write: tr("pn.permissions.gerund.connector_write"), nav_new_origin: tr("pn.permissions.gerund.nav_new_origin"), nav_with_data: tr("pn.permissions.gerund.nav_with_data"),
  click: tr("pn.permissions.gerund.click"), input_text: tr("pn.permissions.gerund.input_text"), select: tr("pn.permissions.gerund.select"), dialog_accept: tr("pn.permissions.gerund.dialog_accept"), account_switch: tr("pn.permissions.gerund.account_switch"),
  private_network: tr("pn.permissions.gerund.private_network"), unknown: tr("pn.permissions.PermissionCard.usingControlsItCanT"),
}
const joinAnd = (xs: string[]): string => listOf(xs) // the language's own "a, b and c"

/** One block of the card: a site (or every site) and its rules, strictest first. */
export interface RuleGroup { key: string; site?: string; label: string; rows: CardRow[] }

/** The site a rule belongs to ("" = every site), the same facts the engine's `groups` are made of. */
const siteOfRow = (r: CardRow): string => r.site ?? (r.rule.scope === 'element' ? r.rule.element?.origin : r.rule.scope === 'website' ? r.rule.origin : undefined) ?? ''
const RANK = { block: 0, ask: 1, allow: 2 } as const

/**
 * Every row of the card in the engine's order. The core sends `groups` (R101 F2); a card without them (an older core, a test) is grouped here the same way: the card's
 * own sites first, then any other site, then the rules for every site; inside a group Block, Ask, Allow. A row the groups do not name is never dropped: it goes last.
 */
export function cardGroups(card: PermissionCardData): RuleGroup[] {
  const byId = new Map(card.rows.map(r => [r.rule.id, r] as const))
  const out: RuleGroup[] = []
  const used = new Set<string>()
  const labelOf = (g: CardGroup): string => (g.site ? hostLabel(g.site) : g.label || tr("pn.permissions.PermissionCard.allWebsites"))
  if (card.groups && card.groups.length > 0) {
    for (const g of card.groups) {
      const rows = g.ruleIds.map(id => byId.get(id)).filter((r): r is CardRow => !!r)
      rows.forEach(r => used.add(r.rule.id))
      if (rows.length > 0) out.push({ key: g.site ?? '*', ...(g.site ? { site: g.site } : {}), label: labelOf(g), rows })
    }
    const rest = card.rows.filter(r => !used.has(r.rule.id))
    if (rest.length > 0) out.push({ key: '~rest', label: tr("pn.permissions.PermissionCard.moreRules"), rows: rest })
    return out
  }
  const sites = new Map<string, CardRow[]>()
  for (const r of card.rows) { const s = siteOfRow(r); sites.set(s, [...(sites.get(s) ?? []), r]) }
  const order = [...card.sites, ...[...sites.keys()].filter(s => s !== '' && !card.sites.includes(s)), '']
  for (const s of order) {
    const rows = sites.get(s)
    if (!rows) continue
    out.push({ key: s || '*', ...(s ? { site: s } : {}), label: s ? hostLabel(s) : tr("pn.permissions.PermissionCard.allWebsites"), rows: [...rows].sort((a, b) => RANK[a.rule.decision] - RANK[b.rule.decision]) })
  }
  return out
}

/** One of the card's three groups (spec 108 M3): what it will do without asking, what it asks first, what it won't do. */
export interface DecisionGroup { key: 'allow' | 'ask' | 'block'; label: string; rows: Array<{ row: CardRow; site?: string; elsewhere?: Decision }> }
const DECISION_GROUP_LABEL: Record<DecisionGroup['key'], string> = { allow: tr("rs.group.free"), ask: tr("rs.group.ask"), block: tr("rs.group.never") }

/**
 * FIX-4: for a kind of action the person asked for on a NAMED site ("You asked", Allow, a website rule), the general row of the same kind that says something else ("Default · Ask") is not a
 * second thing to read: it is what happens everywhere else, and it reads as a contradiction next to the first row. It is said once, on the quiet second line of the "You asked" row
 * ("Elsewhere: asks first"), and its own row is not drawn. Display only: the general rule stays in the card's data, nothing is edited or enforced differently, and it stays in Settings > Rules.
 */
export function foldElsewhere(rows: readonly CardRow[], skip?: ReadonlySet<string>): { elsewhereOf: Map<string, Decision>; folded: Set<string> } {
  const elsewhereOf = new Map<string, Decision>()
  const folded = new Set<string>()
  for (const asked of rows) {
    if (skip?.has(asked.rule.id) || asked.source !== 'your_request' || asked.suggested || asked.rule.layer !== 'task' || asked.rule.scope !== 'website' || asked.rule.decision !== 'allow') continue
    const general = rows.find(r => !r.suggested && r.rule.scope === 'general' && r.rule.layer !== 'task' && r.rule.actionClass === asked.rule.actionClass && (r.rule.tool ?? '') === (asked.rule.tool ?? '') && r.rule.decision !== asked.rule.decision)
    if (!general) continue
    elsewhereOf.set(asked.rule.id, general.rule.decision)
    folded.add(general.rule.id)
  }
  return { elsewhereOf, folded }
}

/**
 * R101 W-UX (108 package D): the same rows as `cardGroups`, regrouped by what they MEAN for the person, in that order: allowed, asked, blocked. A site rule carries its
 * site on the row ("on shop.example"), so nothing the site groups said is lost. Every row is still shown at once (founder F2) and still editable on its own;
 * changing a row's decision moves it to the group that says so. Empty groups are left out.
 */
export function decisionGroups(card: PermissionCardData): DecisionGroup[] {
  const by: Record<DecisionGroup['key'], DecisionGroup['rows']> = { allow: [], ask: [], block: [] }
  // RA-2: a kind of action another row of the card overrides for every site is not drawn a second time (the core names those rows: policy/card.ts shadowedRowIds)
  const shadowed = new Set(card.shadowed ?? [])
  // FIX-4 + RA-2: a "You asked" row that is itself hidden as shadowed folds nothing away (the row that wins stays drawn, so no kind of action is lost); a general row that is shadowed is not drawn either way and still gives the "Elsewhere" line
  const { elsewhereOf, folded } = foldElsewhere(card.rows, shadowed)
  // the site is said on the row only when it adds something: a task on ONE site already names it under the title
  const onlySite = card.sites.length === 1 ? hostLabel(card.sites[0]!) : undefined
  for (const g of cardGroups(card)) for (const row of g.rows) {
    // R101 CARD: the WHERE row ("Other websites") is drawn in its own block above the groups, never inside one
    if (shadowed.has(row.rule.id) || folded.has(row.rule.id) || row.role === 'where') continue
    const where = g.site ? hostLabel(g.site) : undefined
    const elsewhere = elsewhereOf.get(row.rule.id)
    by[row.rule.decision].push({ row, ...(where && where !== onlySite ? { site: where } : {}), ...(elsewhere ? { elsewhere } : {}) })
  }
  return (['allow', 'ask', 'block'] as const).filter(k => by[k].length > 0).map(k => ({ key: k, label: DECISION_GROUP_LABEL[k], rows: by[k] }))
}

export interface PermissionCardProps {
  card: PermissionCardData
  chatId: string
  /** What the person asked in this turn. A later task in an older chat is named by its own words, not by the chat's title (the first task keeps the chat's title and its pencil). */
  task?: string
  /** The latest revision and the run is still waiting for Run. */
  interactive: boolean
  /** Q-UX: the run is over (a draft card can then say it was never used; before that it keeps its Run footer, greyed). */
  ended?: boolean
}

/** DSNB13: a card that is leaving (Not now pressed) but is still on the screen this long after the stop was sent is shown again (never a decision: the person can press again). */
const LEAVE_BACK_MS = 6000

export function PermissionCard({ card: initial, chatId, task, interactive, ended }: PermissionCardProps) {
  const tr = useTr()
  const ai = useAiName(chatId)
  const [card, setCard] = useState(initial)
  const [dontShow, setDontShow] = useState(false)
  const [busy, setBusy] = useState(false)
  // DSNB13 / SEC-R101: the FIRST press of Run or Not now decides, in the press itself (a ref, so two presses before React renders cannot both act; state, so everything on the card is disabled and the card is hidden at once).
  // No timer ever carries a decision. A leaving card whose stop did not take it away comes back after LEAVE_BACK_MS (nothing was decided by that: the person can press again).
  // PENCIL1: 'edit' = the person changed the task's words: this proposal is over (a new message with a new card replaces it); nothing brings this card back but a failed Stop (saveTitle)
  const decided = useRef<{ kind: 'run' | 'leave' | 'edit'; cardId: string } | undefined>(undefined)
  const [leavingId, setLeavingId] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  // item 6: the model's short plan (editable here; not enforced) and "run on the first N first" for a bulk task
  const [plan, setPlan] = useState<string[]>(initial.plan ?? [])
  /** "What it may do": the plan's rules, opened inside the box out of their line and closed back into it (agent-ui/motion.ts); kept while the plan lives */
  const [optionsOpen, setOptionsOpen] = useState(false)
  /** the step of the plan that is being rewritten */
  const [step, setStep] = useState<number | undefined>()
  /** 22 Dec 2026 (the drawing): the plan's first look is its steps and two keys, "Change it" and "Run"; "Change it" opens the plan that can be changed (each step pressed to rewrite it, "Add a step",
   *  what the task only reads, "What it may do", "Not now") in the same box. Nothing is decided by opening it. */
  const [changingNow, setChangingNow] = useState(false)
  // the plan that can be changed opens out of the key that was pressed, inside the box (MOTION.md): the same window as "What it may do", never a swap in one frame (film, 22 Dec)
  const changeFrom = useRef<{ was: Before; from: Rect | null } | null>(null)
  const setChanging = (on: boolean, from?: Element | null) => {
    const box = boxOf(cardEl.current)
    changeFrom.current = box && moves() ? { was: before(box, [cardEl.current?.querySelector<HTMLElement>('.au-plan__view')]), from: from ? rectOf(from) : null } : null
    setChangingNow(on)
  }
  useLayoutEffect(() => {
    const kept = changeFrom.current, box = boxOf(cardEl.current), view = cardEl.current?.querySelector<HTMLElement>('.au-plan__view'); changeFrom.current = null
    if (kept && box && changingNow) opened(box, kept.was, kept.from, [view])
  }, [changingNow])
  const cardEl = useRef<HTMLElement>(null), held = useRef<{ was: Before; from: Rect | null } | null>(null)
  const turn = (open: boolean, from?: Element | null) => {
    const box = boxOf(cardEl.current)
    held.current = box && moves() ? { was: before(box, [cardEl.current?.querySelector<HTMLElement>('.au-plan__view')]), from: from ? rectOf(from) : null } : null
    setOptionsOpen(open)
  }
  useLayoutEffect(() => {
    const kept = held.current, box = boxOf(cardEl.current), view = cardEl.current?.querySelector<HTMLElement>('.au-plan__view'); held.current = null
    if (kept && box) { if (optionsOpen) opened(box, kept.was, kept.from, [view]); else closed(box, kept.was, cardEl.current?.querySelector<HTMLElement>('[data-testid="card-options-toggle"]'), [view]) }
    if (kept) cardEl.current?.querySelector<HTMLElement>(optionsOpen ? '[data-back]' : '[data-testid="card-options-toggle"]')?.focus({ preventScroll: true })
  }, [optionsOpen])
  const [sample, setSample] = useState(false)
  const [reopen, setReopen] = useState(false)
  // PLAN-1: the task line is editable in place (its pencil): it names the chat, which is the plan the person is approving
  // PENCIL2: the edit belongs to the RUN (permissions/titleEdit.ts), not to this card: a revision of the card is a new card with a new id and the field, the words and the focus go on in it
  const te = useTitleEdit(initial.runId)
  const editingTitle = !!te?.open
  const titleDraft = te?.draft ?? ''
  // REVIEW L3: "Change it" has a way back. Escape backs out: the plan's lines, the task's words and the limits of "What it may do" return to what they were when the edit was opened (remembered on opening).
  // Its own key again is "done": it keeps what is on screen. Neither answers anything; only Not now refuses.
  const decisionsOf = (c: PermissionCardData): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const r of c.rows) out[r.rule.id] = r.rule.decision
    for (const a of c.apps ?? []) out[a.id] = (a as { decision: string }).decision
    for (const f of c.flows ?? []) out[f.id] = (f as { decision: string }).decision
    return out
  }
  const editStart = useRef<{ plan: string[]; limits: Record<string, string> } | null>(null)
  /** the limits the PERSON changed in this edit: the value they had, the value they set (a revision of the card that changed a row is not theirs and is never put back: security review L-2) */
  const mine = useRef<Record<string, { from: string | undefined; to: string }>>({})
  /** card.edit calls that have not come back, and the restores Escape sent that failed: Run stays off until every one has answered and none failed (the engine's own state decides what runs) */
  const [pending, setPending] = useState(0)
  /** the limits Escape asked to put back (id -> the value they had): Run stays off until the card itself holds that value again, however the answer came (refused, or overtaken by a revision) */
  const [restoreOpen, setRestoreOpen] = useState<Record<string, string>>({})
  const restoreHeld = Object.keys(restoreOpen).length > 0
  const runHeld = useRef(false); runHeld.current = pending > 0 || restoreHeld
  const inflight = useRef<Set<Promise<boolean>>>(new Set())
  const cardNow = useRef(card); cardNow.current = card
  const editNow = useRef<((ruleId: string, patch: Omit<CardEdit, 'ruleId'>) => Promise<boolean>) | null>(null)
  const planNow = useRef(plan); planNow.current = plan
  /** the edit is opened (the Change it key, a step pressed): remember what is now, once */
  const startChange = (from?: Element | null) => { setRestoreOpen({}); if (!editStart.current) editStart.current = { plan: [...planNow.current], limits: decisionsOf(cardNow.current) }; setChanging(true, from) }
  /** done: keep what is on screen (an empty new line goes) */
  const finishChange = () => { editStart.current = null; mine.current = {}; setStep(undefined); setPlan(p => p.filter(l => l.trim())); setChanging(false) }
  /** back out: the lines, the words and the limits as they were when the edit was opened */
  const backOutOfChange = () => {
    const was = editStart.current; editStart.current = null
    setStep(undefined); if (titleEditOf(initial.runId)?.open) closeTitleEdit(initial.runId)
    if (was) {
      setPlan(was.plan)
      // only the rows the person edited, put back against what they LAST ASKED for (an edit that has not come back yet is waited for first), and only while the row still holds their value:
      // a row a revision changed stays. Run stays off until every one has answered; a restore that fails keeps it off with the plain error.
      const mineNow = mine.current, waits = [...inflight.current]
      void (async () => {
        await Promise.allSettled(waits)
        const now = decisionsOf(cardNow.current)
        for (const [id, m] of Object.entries(mineNow)) {
          if (m.from === undefined || m.from === m.to || now[id] !== m.to) continue
          setRestoreOpen(r => ({ ...r, [id]: m.from! }))
          const ok = await (editNow.current?.(id, { decision: m.from as never }) ?? Promise.resolve(true))
          if (!ok) setError(tr('pc.limit.notPutBack'))
        }
      })()
    }
    mine.current = {}
    setChanging(false)
  }
  const backOutRef = useRef(backOutOfChange); backOutRef.current = backOutOfChange
  useEffect(() => { setRestoreOpen(r => { const now = decisionsOf(card), keep = Object.entries(r).filter(([id, from]) => now[id] !== undefined && now[id] !== from); return keep.length === Object.keys(r).length ? r : Object.fromEntries(keep) }) }, [card])
  useEffect(() => {
    if (!changingNow || step !== undefined || editingTitle || optionsOpen) return // "What it may do" is a window over the plan: its own Escape closes it first
    // capture phase: the keyboard's Esc (arming Stop) never sees this one; nothing is answered by it
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || busy) return
      // only an Escape that belongs to THIS card (its target or the focus is inside it): another card's sheet, a second question or the header menu keep theirs (security review L-3)
      const at = e.target instanceof Node && e.target !== document.body && e.target !== document.documentElement ? e.target : document.activeElement
      const nowhere = !at || at === document.body || at === document.documentElement
      // focus inside this card: ours; inside another card, a sheet or an open menu: let it pass; nowhere (the page body): ours when it is the only card being changed or confirmed
      if (nowhere ? !(document.querySelectorAll('.au-plan__view[data-changing], [data-testid="confirm-actions"]').length === 1 && cardEl.current?.querySelector('.au-plan__view[data-changing]')) : !cardEl.current?.contains(at)) return
      e.preventDefault(); e.stopPropagation(); disarmEsc(); backOutRef.current()
    }
    window.addEventListener('keydown', onKey, true); return () => window.removeEventListener('keydown', onKey, true)
  }, [changingNow, step, editingTitle, optionsOpen, busy])
  // PENCIL2 (SEC-R108): leaving the field sends nothing: only Enter in it, or Run with changed words, sends the words; Esc and Not now close it
  // the field takes focus when it is drawn (the pencil, or the new card of the run after a revision), never again while it lives: a person who clicked elsewhere keeps their focus
  const fieldRef = useCallback((el: HTMLTextAreaElement | null) => {
    const e = titleEditOf(initial.runId)
    if (!el || !e || e.focused === false || document.activeElement === el) return
    el.focus({ preventScroll: true })
    const n = el.value.length
    el.setSelectionRange(Math.min(e.selStart, n), Math.min(e.selEnd, n))
  }, [initial.runId])
  const lostNote = !!te?.lost
  const chatTitle = useApp(s => s.chats.find(c => c.id === chatId)?.title)
  // R101 final (founder question: why Ask first / Act freely if the card appears anyway?): the posture is what decides that this card shows (Ask first: the plan and its rules before it acts; Act freely: no plan card), so the card says so, once and quietly.
  // A hook, so it stays up here with the others: the early returns below (covered, superseded, applied) must never change how many hooks run.
  const onAskFirst = useApp(s => prefsOf(s, s.chatId).posture === 'ask_first')
  // DSNB13c (the real-AI tester, live61: "the plan card goes -283 while a new div arrives +295, one frame apart"): the local copy of the card follows the card it is given WHILE RENDERING, not in an effect. In an effect the first committed
  // frame still drew the old card (a replaced card, now 'superseded', stood beside its successor for one frame: the thread jumped away and back). Nothing about what the card decides changes: only when the copy is refreshed.
  const [given, setGiven] = useState(initial)
  if (given !== initial) { setGiven(initial); setCard(initial); setPlan(initial.plan ?? []) }
  const site = card.sites[0] ? hostLabel(card.sites[0]) : undefined
  // PENCIL1: a proposal the person's edited words replaced is over for every revision of it (a revision that arrives after the save is not a card to run), and it is not shown again by a timer
  const replaced = !!te?.saved
  const settled = () => decided.current?.cardId === card.cardId || replaced
  // the card the person sees now: an answer to an edit of an earlier card (it arrives after a newer card is shown) is not drawn over it
  const shownId = useRef(card.cardId)
  shownId.current = card.cardId
  const leaving = leavingId === card.cardId || replaced
  const draft = card.state === 'draft' && interactive && !leaving
  const place = usePlanPlace()
  useBoxOver(draft && optionsOpen && !!place)
  useEffect(() => {
    if (!leaving || replaced) return undefined
    const t = window.setTimeout(() => { if (decided.current?.kind === 'leave') decided.current = undefined; setLeavingId(undefined) }, LEAVE_BACK_MS)
    return () => window.clearTimeout(t)
  }, [leaving, replaced])
  useEffect(() => attachTitleEdit(initial.runId), [initial.runId])
  // PENCIL2: the edit follows the run through every revision of its card; it ends with the proposal (the card was applied or covered, or the run no longer waits on its rules), so a stale field never comes back on a later card of the run
  useEffect(() => {
    if (te?.open && (card.state === 'applied' || card.state === 'covered' || !interactive)) closeTitleEdit(card.runId)
  }, [te?.open, card.state, interactive, card.runId])
  // PRECARD2 (RULED 14 Dec 2026, founder): the ONE card of a task waits for the model's own check of the sites (they are added to this same card): Run is disabled while it "checks", for at most CHECK_CAP_MS; after that Run
  // is enabled with what is known and the line says so (the check may still add its sites; a check that answers after Run changes nothing: the runtime raises a card for any site it names that this one did not cover)
  const checkingNow = draft && card.proposal?.state === 'checking'
  const [capped, setCapped] = useState(false)
  useEffect(() => {
    if (!checkingNow) return
    const t = setTimeout(() => setCapped(true), CHECK_CAP_MS)
    return () => clearTimeout(t)
  }, [checkingNow])
  const runBlocked = checkingNow && !capped

  // UX pass FB (U3-17 / U2-08): the count the collapsed and applied lines give is the rules in force (one per kind of action), so it agrees with the Rules page
  const resolved = useMemo(() => resolveRows(card.rows, card.sites), [card.rows, card.sites])
  const groups = useMemo(() => decisionGroups(card), [card])
  // the rows keep the place they had when the plan was first shown (what it asks about first, then what it does by itself, then what it never does): a change moves the marker of its row and nothing else
  const places = useRef<{ card: string; ids: string[] }>({ card: '', ids: [] })
  const rows = useMemo(() => {
    const all = (['ask', 'allow', 'block'] as const).flatMap(k => groups.find(g => g.key === k)?.rows ?? [])
    if (places.current.card !== initial.runId) places.current = { card: initial.runId, ids: [] }
    const ids = places.current.ids; for (const x of all) if (!ids.includes(x.row.rule.id)) ids.push(x.row.rule.id)
    return [...all].sort((a, b) => ids.indexOf(a.row.rule.id) - ids.indexOf(b.row.rule.id))
  }, [groups, initial.runId])
  // R101 CARD: where the task may go: the bounds are a row ("Stay on amazon.com" over "Other websites: Ask first"), not only a chip
  const whereRows = card.rows.filter(r => r.role === 'where')
  const whereTitle = card.sites.length > 0 ? tr('pc.where.stay', { site: listOf(card.sites.map(hostLabel)) }) : tr('pc.where.open')

  if (card.state === 'covered') return <p className="ap-cardline">{tr("pn.permissions.PermissionCard.usingYourSavedRules")}</p>
  if (card.state === 'superseded') return null
  if (card.state === 'applied') {
    // 90 §4: after Run the card is one Acira line
    return <p className="ap-acira-line" data-testid="card-applied"><ShieldCheck size={16} className="ap-acira-line__icon" /><span>{trRich("pn.permissions.PermissionCard.rulesForThisTaskApplied", { count: resolved.inForce.length, join: card.sites.length ? ` ${tr("pn.permissions.PermissionCard.forSites", { sites: listFacts(card.sites.map(hostLabel)) })}` : '' })}</span></p>
  }

  const edit = (ruleId: string, patch: Omit<CardEdit, 'ruleId'>): Promise<boolean> => {
    const p = editOne(ruleId, patch); inflight.current.add(p); setPending(n => n + 1)
    void p.finally(() => { inflight.current.delete(p); setPending(n => Math.max(0, n - 1)) })
    return p
  }
  /** one card.edit: true when it came back and the card is the newest, false when it was refused or never sent */
  const editOne = async (ruleId: string, patch: Omit<CardEdit, 'ruleId'>): Promise<boolean> => {
    if (settled()) return false // Run or Not now was pressed (or the words were edited): the card is not edited any more
    const asked = card.cardId
    if (editStart.current && patch.decision) { const was = decisionsOf(card)[ruleId]; mine.current[ruleId] = { from: mine.current[ruleId]?.from ?? was, to: patch.decision } }
    setError(undefined)
    try {
      const next = await ipc().invoke<PermissionCardData | { card?: PermissionCardData } | undefined>('card.edit', { cardId: asked, edits: [{ ruleId, ...patch }] satisfies CardEdit[] })
      if (shownId.current !== asked) return true // the answer comes after a newer card is shown (a later revision, the successor): the card in view stays; it is the core's newest one
      const updated = next && 'cardId' in next ? next : next?.card
      if (updated) setCard(updated)
      return true
    } catch (e) {
      if (shownId.current !== asked) return false // a refusal for a card that is no longer the one in view ("That card is no longer open") is not said over the card that is
      setError(plainError(e, tr("pn.rules.RuleChangeCard.couldNotChangeThatRule")))
      return false
    }
  }

  editNow.current = edit
  const run = async () => {
    if (settled()) return // the first press wins (a second Run, or Not now already pressed, or the task's words edited)
    if (runHeld.current) return // a limit is still being changed or put back, or one could not be put back: what runs is the engine's own state
    // PENCIL2: a card of this run is never started from under the person's words, whichever card of the run this is. The words in an open field are the task (what a click away does): changed words are sent as the new task and this press
    // starts nothing; unchanged ones just close the field and Run goes on. A save already on its way (or a field the words of which were just sent) starts nothing.
    const open = titleEditOf(card.runId)
    if (open?.open) {
      const words = open.draft.replace(/\s+/g, ' ').trim()
      if (words && words !== open.from) { saveTitle(); return }
      closeTitleEdit(card.runId)
    }
    if (runEditBusy(card.runId)) return
    decided.current = { kind: 'run', cardId: card.cardId }
    setBusy(true)
    setError(undefined)
    try {
      const cleanPlan = plan.map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, PLAN_MAX)
      await ipc().invoke('card.apply', {
        cardId: card.cardId,
        dontShowFor: dontShow && site ? card.sites.map(hostLabel) : [],
        ...(card.plan?.length ? { plan: cleanPlan } : {}),
        ...(card.bulk && sample ? { sample: true } : {}),
      })
      restoreComposerFocus() // KBD-5
    } catch (e) {
      setError(plainError(e, tr("pn.permissions.PermissionCard.couldNotStartTheTask")))
      decided.current = undefined
      setBusy(false)
    }
  }

  const shown = resolved.inForce.length
  // R101 land2: the subtitle is THIS task. The chat's title names the chat by its first message (or by the person): a follow-up task, or a renamed chat, is shown by its own words, and then the line is not the chat's name to edit
  const squash = (s: string) => s.replace(/(?:…|\.{3})\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase()
  const taskWords = task?.replace(/\s+/g, ' ').trim().slice(0, 140)
  const ownTask = Boolean(taskWords) && Boolean(chatTitle) && chatTitle !== 'New chat' && !squash(taskWords!).startsWith(squash(chatTitle!)) // i18n-ignore: compared with the stored default title
  const rawTitle = ownTask ? taskWords! : chatTitle && chatTitle !== 'New chat' ? chatTitle : site ? tr("pn.permissions.PermissionCard.workOn", { site: site }) : tr("pn.chat.Dock.thisTask")
  // the core cuts a first message at about 40 characters and ends it with its own mark; humanTitle drops the mark and the half-cut word, which would leave the line ending
  // mid-phrase with nothing to say so: a title the core cut ends in "…" here (a title that is too wide for the card is cut by width with the same mark: CSS text-overflow)
  // 14.10: the core now cuts a long first message at a word boundary WITHOUT a mark (runtime/chat-title.ts, 56 characters). Since DSNB8 P12 the title has two lines, so such a title
  // fitted whole and read as the whole task ("Open the shop, find the braided USB-C cable of two"): when the chat's name is the start of this task's own longer words, it ends in "…" too
  const cutOfTask = !ownTask && rawTitle === chatTitle && rawTitle.length >= CORE_CUT_FROM && !!taskWords && squash(taskWords).length > squash(rawTitle).length && squash(taskWords).startsWith(squash(rawTitle))
  const coreCut = (rawTitle.length >= CORE_CUT_FROM && /(?:…|\.{3})\s*$/.test(rawTitle)) || cutOfTask
  const title = humanize(rawTitle)
  const shownTitle = coreCut ? `${title}…` : title
  // DL3: under Ask first the engine does NOT ask for an ordinary file of a site on the plan (policy/step-decide.ts: the default row is lifted for a plain document type there; archives, untyped files and other sites ask, programs are blocked).
  // So the default "Download a file: Ask" row is not read as "asks before downloading files": the line says what the engine does. A rule the person or the plan SET (layer task / user) keeps the plain "asks before".
  const liftedDownload = (r: CardRow): boolean => onAskFirst && r.rule.actionClass === 'file_download' && r.rule.decision === 'ask' && r.rule.layer === 'default' && !r.rule.locked
  const savesFiles = resolved.inForce.some(liftedDownload)
  const shortAsks = joinAnd([...new Set(resolved.inForce.filter(r => r.rule.decision === 'ask' && !liftedDownload(r)).map(r => GERUND[r.rule.actionClass ?? '']).filter(Boolean) as string[])].slice(0, 2))
  // the state of "What it may do" in a few words: the first thing it asks before, and how many more there are
  const asks = [...new Set(resolved.inForce.filter(r => r.rule.decision === 'ask' && !liftedDownload(r)).map(r => GERUND[r.rule.actionClass ?? '']).filter(Boolean) as string[])]
  const mayState = asks.length > 0 ? tr("pn.permissions.PermissionCard.asksBefore2", { shortAsks: asks[0]! }) + (asks.length > 1 ? ` +${asks.length - 1}` : '') : savesFiles ? tr("pn.permissions.PermissionCard.savesOrdinaryFiles2") : undefined
  const savesTail = savesFiles ? tr("pn.permissions.PermissionCard.savesOrdinaryFiles") : ''
  const lineTitle = shortAsks ? tr("pn.permissions.PermissionCard.asksBefore2", { shortAsks: shortAsks }) + savesTail : savesFiles ? tr("pn.permissions.PermissionCard.savesOrdinaryFiles2") : tr("pn.permissions.PermissionCard.theDefaults")
  // DSNB13 / SEC-R101 ("Not now" is a decision, never a timer): the press stops the chat FIRST, in the press itself, and marks the card as leaving (everything on it is disabled, it is hidden at once). What the person
  // sees leave the box is only an inert picture of that decision (agent-ui/motion.ts): if the panel closes or reloads during it, the stop was already sent. The first press wins: after Run, Not now does nothing.
  const notNow = () => {
    if (settled()) return
    decided.current = { kind: 'leave', cardId: card.cardId }
    closeTitleEdit(card.runId) // the words in an open field are dropped: nothing is sent, the proposal is left
    void stopChat(chatId)
    setLeavingId(card.cardId)
    restoreComposerFocus()
  }
  // PENCIL1 (the real-AI tester, live61: the edited words renamed the chat and the ORIGINAL message ran): the words on the card are the task. A save that changes them ends THIS proposal (its sites and rules were made for the old
  // words; nothing has run) and sends the new words as a new message of the chat, which brings its own card, in its full length (no cut: the composer's limit). From the save on this card cannot be run, edited or left again.
  // An unchanged save, an emptied field and Esc change nothing.
  const saveTitle = () => {
    // PENCIL2: read from the run's edit, not from this render: a key press and a revision of the card can come in the same moment, and the words the person typed last are the ones that count
    const cur = titleEditOf(card.runId)
    if (!cur?.open) return // no field is open (the second call of an Enter and its blur)
    if (settled()) { closeTitleEdit(card.runId); return } // Run or Not now was pressed: nothing is sent any more
    const next = cur.draft.replace(/\s+/g, ' ').trim()
    if (!next || next === cur.from) { closeTitleEdit(card.runId); return }
    decided.current = { kind: 'edit', cardId: card.cardId }
    markTitleSaved(card.runId) // from here every card of this run is over: a revision that arrives after this is not a card to run
    const back = () => { // the proposal's run did not end (still waiting on its card): the field is back, on the card that is shown, with the words the person wrote; nothing was sent
      decided.current = undefined
      setLeavingId(undefined)
      reopenTitleEdit(card.runId, next, true)
    }
    // 'stopped': the person pressed Stop after the save: nothing is sent, the edit stays closed, no field comes back, the chat stays stopped (the proposal is over, its card gone)
    // agent review: the edit keeps the typed fact only when the field saw nothing but typing AND the words it opened with went out typed (chat/typedSends.ts)
    void (cur.typedOnly && wasTypedSend(chatId, cur.from) ? sendEditedTask(chatId, next, card.runId, true) : sendEditedTask(chatId, next, card.runId)).then(res => { if (res === 'sent') restoreComposerFocus(); else if (res === 'failed') back() }, back)
  }

  // 90 §4: after Run (or once the run is over) the card is one Acira line; its chevron opens the rules read-only
  if (!interactive && !reopen) {
    if (shown === 0) return null // a count of nothing is no line
    const count = tr("pn.permissions.PermissionCard.rulesForThisTask", { shown: shown, span: '' })
    return (
      <button type="button" className="ap-log__toggle ap-permcard__line" data-testid="card-collapsed" aria-expanded={false} aria-label={`${count}. ${lineTitle}`} title={lineTitle} onClick={() => setReopen(true)}>
        {/* D13: one disclosure row for the whole thread ("Worked for", "Rules for this task", "Pages Acira used"): the chevron in the 16px column on the left, the count in the words */}
        <ShieldCheck size={18} className="ap-log__done" />
        {/* RULED 25 Dec 2026 (review round, small d): what the rules come to is the line's name (and its title), a sentence of its own: it was hidden text that started with a comma */}
        <span>{count}</span>
        <ChevronRight size={16} className="ap-log__chev" />
      </button>
    )
  }

  const byEngine = card.raisedBy === 'engine'
  // R101 PLAN2: a question is only ever the card the run is waiting on. Once the person answered it (the run moved on) or the run is over, the card is a record: it opens read-only under the title
  // "Rules for this task" with no Run / Not now (a greyed "Starting…" under "Before Acira starts" read as a second question: real runs, showcase-quote 00:19.8, with an approval open beside it at 01:09)
  const rulesBody = (
    <>
      {whereRows.length > 0 && (
        <ul className="au-rules" role="group" aria-label={whereTitle} data-testid="card-where">
          <li className="au-rules__name" title={whereTitle}>{whereTitle}</li>
          {whereRows.map(row => <CardRule key={row.rule.id} row={row} editable={draft} onChange={patch => edit(row.rule.id, patch)} />)}
        </ul>
      )}
      {(card.apps?.length ?? 0) > 0 && (
        <ul className="au-rules" role="group" aria-label={tr('say.app.title')} data-testid="card-apps">
          <li className="au-rules__name">{tr('say.app.title')}</li>
          {card.apps!.map(a => <CardAppRow key={a.id} app={a} editable={draft} onChange={decision => edit(a.id, { decision })} />)}
        </ul>
      )}
      {(card.flows?.length ?? 0) > 0 && (
        <ul className="au-rules" role="group" aria-label={tr('say.flow.title')} data-testid="card-flows">
          <li className="au-rules__name">{tr('say.flow.title')}</li>
          {card.flows!.map(f => <CardFlowRow key={f.id} flow={f} editable={draft} onChange={decision => edit(f.id, { decision })} />)}
        </ul>
      )}
      <ul className="au-rules" data-testid="card-rules">
        {rows.map(({ row, site: where, elsewhere }) => <CardRule key={row.rule.id} row={row} where={where} elsewhere={elsewhere} ofTask={whereRows.some(r => r.what === 'other_sites')} editable={draft} onChange={patch => edit(row.rule.id, patch)} />)}
      </ul>
    </>
  )
  const extras = draft ? (
    <div className="au-sheet au-plan__extras">
      {site && <Item icon="again" role="menuitemcheckbox" aria-checked={dontShow} trail={<Switch on={dontShow} />} onClick={() => setDontShow(v => !v)}>{trRich("pn.permissions.PermissionCard.skipThisReviewNextTime", { site: site })}</Item>}
      <Item icon="gear" more {...(card.hiddenDefaults > 0 ? { 'aria-label': tr("pn.permissions.PermissionCard.editDefaultsInSettingsMore", { hiddenDefaults: card.hiddenDefaults }) } : {})} onClick={() => openSettings('rules')}>{tr("pn.permissions.PermissionCard.editDefaultsInSettings")}</Item>
    </div>
  ) : null
  const seen = card.seenBy ? (() => {
    const model = plainModelName(card.seenBy.model) || (card.seenBy.local ? 'a local model' : tr("pn.permissions.PermissionCard.theAiModel"))
    const stays = card.seenBy.stays ?? []
    const line = card.seenBy.local
      ? sayText({ id: 'say.seenby.local', p: { model } }, tr("say.seenby.local", { model: model }))
      : sayText({ id: 'say.seenby.cloud', p: { model } }, tr("say.seenby.cloud", { model: model }))
    const more = stays.length > 0 ? ` ${sayText({ id: 'say.seenby.stays', p: { sites: listOf(stays.map(hostLabel)) } }, tr("pn.permissions.PermissionCard.pagesFromStayOnThis", { hostLabel: listOf(stays.map(hostLabel)) }))}` : ''
    return { node: <p className="au-plan__note" data-testid="card-seen-by">{line}{more}</p>, quiet: card.seenBy.local && stays.length === 0 }
  })() : null
  const suggestions = byEngine && card.proposal?.state === 'done' && card.proposal.count > 0
  const provText = byEngine ? (suggestions ? tr('pc.foot.suggestions', { count: card.proposal!.count, model: plainModelName(card.proposal!.model ?? '') || tr("pn.permissions.PermissionCard.theAiModel") }) : tr("pn.permissions.PermissionCard.setByAciraSRules")) : tr("pn.permissions.PermissionCard.suggestedByTheAiChecked")
  const provQuiet = byEngine && !suggestions // "Set by Acira's rules" says nothing the person decides on: a row of Options
  const editTitle = () => { const from = task?.replace(/\s+/g, ' ').trim() || title; openTitleEdit(card.runId, from, editLoses(chatId)) }
  // a site is said once: under the assistant's proposals when it is one
  const offered = new Set((card.proposedSites ?? []).map(hostLabel)), sitesNamed = card.sites.map(hostLabel).filter(h => !offered.has(h))
  const showSites = whereRows.length === 0 || draft
  const lines = plan.length > 0 || (card.plan?.length ?? 0) > 0
  // the plan that can be changed: opened by "Change it" or by pressing a step, and always while words are being rewritten (the task line's field, a step's field) or a proposed site waits for a choice
  const changing = changingNow || editingTitle || step !== undefined
  const setLine = (i: number, words: string) => setPlan(p => p.map((l, j) => (j === i ? words : l)))
  const doneStep = () => { setStep(undefined); setPlan(p => p.filter(l => l.trim())) }
  const estimate = card.estimate && card.estimate.basis === 'history' ? (() => { const t = formatEstimate(card.estimate!); return <span className="ap-sr-only" data-testid="card-estimate">{t.line}. {t.basis}</span> })() : null
  const proposed = (card.proposedSites?.length ?? 0) > 0 && (
    /* DEMO-A2: the sites the assistant proposes for what the person asked (a mail, a sheet) that their words did not name: marked as the assistant's, removable until Run */
    <div className="au-plan__proposed" data-testid="card-proposed-sites" role="group" aria-label={tr('pc.site.proposed')}>
      <p className="au-plan__note">{tr('pc.site.proposed')}</p>
      {card.proposedSites!.map(s => (
        <div key={s} className="au-plan__fact"><Icon name="globe" size={20} /><span className="au-plan__words" title={hostLabel(s)}>{hostLabel(s)}</span>{draft && <IconButton icon="x" aria-label={tr('pc.site.remove', { site: hostLabel(s) })} title={tr('pc.site.remove', { site: hostLabel(s) })} onClick={() => edit('site:' + hostLabel(s), { remove: true })} />}</div>
      ))}
    </div>
  )
  // Run or Not now was pressed, or the words were changed: from that press on there is nothing of this plan to see or to press, whatever the engine still sends about it
  if (interactive && !draft) return <section ref={cardEl} className="au-plan" hidden inert data-card-id={card.cardId} data-revision={card.revision} data-leaving={leaving || undefined} />
  // an answered plan is a record in the thread: its rules, read-only, under their own line
  if (!draft) return (
    <section ref={cardEl} className="ap-permcard au-record" aria-label={tr("pn.rules.RulesChipPopover.rulesForThisTask")} data-card-id={card.cardId} data-revision={card.revision} data-leaving={leaving || undefined} data-raised-by={card.raisedBy ?? 'model'} data-answered={interactive ? undefined : ''}>
      {!interactive && <button type="button" className="ap-log__toggle ap-permcard__line" aria-expanded={true} aria-label={tr("pn.permissions.PermissionCard.foldTheRules")} onClick={() => setReopen(false)}><ShieldCheck size={18} className="ap-log__done" /><span>{tr("pn.rules.RulesChipPopover.rulesForThisTask")}</span><ChevronRight size={16} className="ap-log__chev" /></button>}
      {estimate}
      {card.sites.length > 0 && showSites && <p className="au-plan__fact" data-testid="card-sites"><Icon name="globe" size={20} /><span className="au-plan__words">{listFacts(card.sites.map(hostLabel))}</span></p>}
      {proposed}
      {rulesBody}
      {seen && seen.node}
      {provText && <p className="au-plan__note" data-testid="card-provenance">{provText}</p>}
    </section>
  )
  // PENCIL1 / UX audit (22 Dec 2026): the task's own words can be rewritten from the plan always, with or without steps (14.11's pencil); the field stands where the words stood
  const titleField = (
    <div className="au-plan__edit"><Icon name="pen" size={20} />
                <textarea ref={fieldRef} rows={1} className="au-plan__input" dir="auto" aria-label={tr("pn.permissions.PermissionCard.whatAciraWillDo")} value={titleDraft}
                  onChange={e => { const draft = e.target.value.replace(/[\r\n]+/g, ' '); const typed = typedEdit(titleEditOf(card.runId)?.draft ?? '', draft, e.nativeEvent as InputEvent); patchTitleEdit(card.runId, { draft, selStart: e.target.selectionStart, selEnd: e.target.selectionEnd, ...(typed ? {} : { typedOnly: false }) }) }}
                  onPaste={() => patchTitleEdit(card.runId, { typedOnly: false })}
                  onSelect={e => patchTitleEdit(card.runId, { selStart: e.currentTarget.selectionStart, selEnd: e.currentTarget.selectionEnd })}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); saveTitle() } else if (e.key === 'Escape') { e.stopPropagation(); closeTitleEdit(card.runId) } }}
                  onFocus={() => patchTitleEdit(card.runId, { focused: true })}
                  onBlur={() => { if (runsStore.get().runs[card.runId]?.cards[card.cardId]?.state !== 'superseded') patchTitleEdit(card.runId, { focused: false }) }} /></div>
  )
  const view = (
    <PlanFrame hostRef={cardEl} key={initial.runId} aria-label={tr("pn.rules.RulesChipPopover.rulesForThisTask")} data-card-id={card.cardId} data-revision={card.revision} data-draft="true" data-raised-by={card.raisedBy ?? 'model'} data-waiting="">
      {optionsOpen ? (
        <div className="au-plan__view" key="may" data-testid="card-options-body" onKeyDown={e => { if (e.key !== 'Escape') return; e.stopPropagation(); turn(false) }} data-escape-back="">
          <Head title={tr('pn.au.may')} note={tr("pn.permissions.CardRule.onlyThisTask")} back={tr('mm.back')} onBack={() => turn(false)} />
          <div className="au-sheet au-plan__rules">
            {lines && <p className="au-plan__note au-plan__lead">{ai ? tr('pc.plan.hintAi', { ai }) : tr('pc.plan.hint')}</p>}
            {rulesBody}
            {extras}
            <div className="au-plan__notes" data-testid="card-notes">
              {seen && seen.quiet && seen.node}
              {onAskFirst && <p className="au-plan__note" data-testid="card-because">{trRich("pn.permissions.PermissionCard.youSeeThisBecauseYou", { button: <button type="button" className="au-link" onClick={() => { if (!openPostureMenu()) openSettings('behaviour') }}>{tr("setup.care.askFirst")}</button> })}</p>}
              <p className="au-plan__note" data-testid="never-in-page">{tr('agent.card.never_in_page')}</p>
              {provQuiet && <p className="au-plan__note" data-testid="card-provenance" title={tr("pn.permissions.PermissionCard.untilYouPressRunAcira")}>{provText}</p>}
            </div>
          </div>
        </div>
      ) : (
        <div className="au-plan__view" key={changing ? 'change' : 'plan'} data-changing={changing || undefined}>
          <header className="au-ask">
            <h3 className="au-ask__title">{tr('pn.au.plan')}{lines && !ownTask && !editingTitle && <IconButton icon="pen" className="au-plan__pencil" data-testid="card-pencil" aria-label={tr("pn.permissions.PermissionCard.editWhatAciraWillDo")} title={tr("pn.permissions.PermissionCard.editWhatAciraWillDo")} onClick={editTitle} />}</h3>
            {changing && lines && <p className="au-ask__line">{tr('pn.au.pressStep')}</p>}
            {/* S2 (NG-9): a follow-up turn that goes beyond the rules reviewed earlier in this chat: only what is new is shown */}
            {card.followUp && <p className="au-ask__line" data-testid="card-followup">{trRich("pn.permissions.PermissionCard.theRulesYouReviewedEarlier", { join: card.followUp.reviewedSites.length ? ` ${tr("pn.permissions.PermissionCard.forSites", { sites: listFacts(card.followUp.reviewedSites.map(hostLabel)) })}` : '' })}</p>}
          </header>
          <div className="au-sheet au-plan__steps">
            {/* the AI's own steps, when it gave some: each is rewritten where it stands, taken out or added; they are words for the AI, never a permission (the rules are what counts) */}
            {lines && editingTitle && titleField}
            {lines ? (
              <div data-testid="card-plan" role="group" aria-label={tr('pc.plan.head')}>
                {plan.map((line, i) => (step === i
                  ? <div key={i} className="au-plan__edit"><Icon name="pen" size={20} />
                      <input className="au-plan__input" autoFocus dir="auto" aria-label={tr("pn.permissions.PermissionCard.planStep", { value: i + 1 })} value={line} maxLength={200} onChange={e => setLine(i, e.target.value)} onBlur={e => { if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest('.au-plan__edit'))) doneStep() }} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); doneStep() } else if (e.key === 'Escape') { e.stopPropagation(); doneStep() } }} />
                      <IconButton icon="bin" aria-label={tr("pn.permissions.PermissionCard.deletePlanStep", { value: i + 1 })} title={tr("pn.permissions.PermissionCard.deletePlanStep", { value: i + 1 })} onClick={() => { setStep(undefined); setPlan(p => p.filter((_, j) => j !== i)) }} /></div>
                  : <Item key={i} icon={stepIcon(line)} className="au-plan__step" title={line} onClick={e => { startChange(e.currentTarget); setStep(i) }}><span dir="auto">{line}</span></Item>))}
                {changing && plan.length < PLAN_MAX && step === undefined && <Item icon="plus" className="au-plan__add" onClick={() => { setPlan(p => [...p, '']); setStep(plan.length) }}>{tr('pn.au.addStep')}</Item>}
              </div>
            ) : editingTitle ? (
              titleField
            ) : ownTask
              ? <div className="au-plan__fact"><Icon name="list" size={20} /><span className="au-plan__words" dir="auto" title={shownTitle} data-testid="card-task">{shownTitle}</span></div>
              : <Item icon="list" className="au-plan__step" data-pin aria-label={tr("pn.permissions.PermissionCard.editWhatAciraWillDo")} title={tr("pn.permissions.PermissionCard.editWhatAciraWillDo")} onClick={editTitle} trail={<Icon name="pen" size={17} className="au-item__more" />}><span dir="auto" data-testid="card-task">{shownTitle}</span></Item>}
            {/* PENCIL1: something of the original message cannot be sent again (a file the core did not keep, a selection no longer known): said before the save */}
            {editingTitle && lostNote && <p className="au-plan__note" role="note" data-testid="card-edit-lost">{tr('pc.edit.lost')}</p>}
            {estimate}
            {changing && sitesNamed.length > 0 && <div className="au-plan__fact" data-testid="card-sites"><Icon name="globe" size={20} /><span className="au-plan__words">{listFacts(sitesNamed)}</span></div>}
            {/* PLAN-FIRST (the founder, 19 Dec 2026): a task that only reads says where it will go (a web search when it names no site) and that it only reads */}
            {changing && card.reading && card.sites.length === 0 && <div className="au-plan__fact" data-testid="card-reading-web"><Icon name="search" size={20} /><span className="au-plan__words">{tr('pc.read.web')}</span></div>}
            {changing && card.reading && <div className="au-plan__fact" data-testid="card-reading-only"><Icon name="eye" size={20} /><span className="au-plan__words">{tr('pc.read.only')}</span></div>}
            {proposed}
            {changing && card.bulk && <Item icon="list" role="menuitemcheckbox" aria-checked={sample} data-testid="card-sample" trail={<Switch on={sample} />} onClick={() => setSample(v => !v)}>{trRich("pn.permissions.PermissionCard.runOnTheFirstFirst", { input: '', sample: card.bulk.sample, items: card.bulk.noun ?? tr('pn.n.itemsWord'), rest: Math.max(0, card.bulk.items - card.bulk.sample) })}</Item>}
          </div>
          {changing && <Item icon="shield" more className="au-plan__may" data-testid="card-options-toggle" aria-expanded={false} aria-label={`${tr('pn.au.may')}. ${lineTitle}`} value={mayState} title={lineTitle} onClick={e => turn(true, e.currentTarget)}>{tr('pn.au.may')}</Item>}
          <div className="au-plan__notes">
            {/* R101 CARD (Layer B): the AI's own check of what else this task needs runs next to the plan; the line goes when it is done (or after a few seconds) */}
            {card.proposal?.state === 'checking' && <p className="au-plan__note" role="status" data-testid="card-checking">{capped ? tr('pn.permissions.PermissionCard.checkingLate') : tr('pc.checking')}</p>}
            {(error || (te?.open && te.failed)) && <p className="au-plan__note" data-kind="error" role="alert">{error ?? tr("pn.permissions.PermissionCard.couldNotStartTheTask")}</p>}
            {/* R101 W-GAPS-B: who reads this task's pages, when it matters (the model's company reads, or a site stays on this computer) */}
            {seen && !seen.quiet && seen.node}
            {card.noAsk && <p className="au-plan__note" data-testid="card-no-ask">{tr('pc.noask.short')}</p>}
            {/* PLAN-ONE (the founder, 20 Dec 2026): in Ask first the plan is the one approval; what still stops after Run is said up front, in one short line (a reading task acts on nothing) */}
            {changing && onAskFirst && !card.reading && <p className="au-plan__note" data-testid="card-still-checks">{tr('pc.still.checks')}</p>}
            {changing && !provQuiet && <p className="au-plan__note" data-testid="card-provenance" title={tr("pn.permissions.PermissionCard.untilYouPressRunAcira")}>{provText}</p>}
          </div>
          <div className="au-keys">
            {changing
              ? <Key data-pin data-testid="card-change-open" aria-pressed="true" disabled={busy} onClick={finishChange}>{tr('pn.au.changeIt')}</Key>
              : <Key data-pin data-testid="card-change" disabled={busy} onClick={e => startChange(e.currentTarget)}>{tr('pn.au.changeIt')}</Key>}
            <Key kind="main" data-pc-run disabled={runBlocked || pending > 0 || restoreHeld} busy={busy} data-checking={runBlocked || undefined} onClick={run}>{busy ? tr("aciraSettings.starting") : tr("routinespage.run")}</Key>
          </div>
          {/* UX audit (22 Dec 2026): 14.11's Not now stays one press away on the first look, as a quiet link (the drawing keeps two keys) */}
          <div className="au-plan__foot"><TextButton data-pin data-testid="card-notnow" disabled={busy} onClick={notNow}>{tr("rating.notNow")}</TextButton></div>
        </div>
      )}
    </PlanFrame>
  )
  // the plan is what the box shows; without a box on screen it stands where it is
  return place ? createPortal(view, place) : view
}

/** How many steps the engine keeps (run-manager.ts setPlan). */
const PLAN_MAX = 8
let swap: { done: boolean } | null = null
/** The plan's own element: it comes into the box out of what was pressed, and is cut away where the next thing opens (agent-ui/motion.ts). */
function PlanFrame({ hostRef, children, ...rest }: { hostRef: React.RefObject<HTMLElement | null>; children: ReactNode } & React.HTMLAttributes<HTMLElement> & { [data: `data-${string}`]: string | number | boolean | undefined }) {
  // a newer revision of the same plan takes its place in the same frame: that is no coming and no going, only what differs has changed
  useLayoutEffect(() => {
    const n = hostRef.current
    if (swap) swap.done = true; else comes(n)
    return () => { const mine = { done: false }; swap = mine; leaves(n, () => mine.done); queueMicrotask(() => { if (swap === mine) swap = null }) }
  }, [hostRef])
  return <section ref={hostRef} className="au-plan" {...rest}>{children}</section>
}
