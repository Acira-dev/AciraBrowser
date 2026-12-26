// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-1 r2 (founder: "open each of the 5 stories": a weak model read 1 page, wrote 5 summaries and the run said Done). Engine-made,
// from the run's own steps (never from the model's words):
//  - the evidence of an answer: the pages the run actually read (origin + path), the actions it carried out, the steps that did not happen;
//  - the factual ledger the model gets on its one check turn before a run may end as Done;
//  - the one explainable shortfall check: the person's request names a number of things ("the top 5 stories") and the run read fewer
//    distinct pages than that (pages the person gave themselves not counted): the run ends unfinished with Resume, not Done.
// Nothing here can allow, grant or run anything.

import type { Evidence, RunEvent, StepEvent } from '../contracts'
import { say, sayEnglish, type Say } from '../say'
import { etldPlusOne, sanitizeValue } from './util'
import { debtOfTimeline, timelineOf, type TimelineItem } from './step-verdicts'

export type { Evidence } from '../contracts'
export type EvidencePage = Evidence['pages'][number]

const READ_KINDS = new Set(['snapshot', 'read', 'grep', 'screenshot', 'diff'])
const NAV_KINDS = new Set(['navigate', 'tab_open'])
const ACT_KINDS = new Set(['click', 'type', 'fill', 'select', 'press', 'check', 'uncheck', 'drag', 'upload', 'download', 'file_write', 'vault_fill', 'connector', 'hover', 'focus'])
const MAX_PAGES = 12
/** JOB0 T3 (nanobrowser completion.test.ts:125 "ends as partial after two refusals in a row"): the engine asks the model to look at an unobserved step twice, then the answer is delivered as it is, with the line that says it was not verified. */
export const MAX_VERIFY_ASKS = 2

// EXEC2 port B (verification debt), VENDOR2: a run may not end as a plain success while the outcome of a state-changing step of its own was never seen. The rules are nanobrowser's own
// src/agent/completion.ts (Apache-2.0), placed as a file under vendor/nanobrowser-agent and called through runtime/step-verdicts.ts: `createsDebt` (a page action that may have partly run, that
// failed after delivery, whose page state could not be read, that left a dialog waiting, that showed no effect or an unattributable one, or whose own expectation was not met) and `clearsDebt`
// (a completed look at the same tab, a later step on it whose page showed a newer state, a wait that ended on its condition, a met expectation). A debt on a tab that the browser then
// closed is unverifiable: it can never be checked and the answer says so. Pure, from the lead's own step record (never the model's words); nothing here allows, grants or runs anything.

/** Pure: the open verification debts of the lead's steps, newest last (a label per debt: the kind and the tab). */
export function unobservedOf(steps: ReadonlyArray<StepEvent>): string[] {
  return debtOfTimeline(steps.map((step) => ({ step }))).open
}

/** The engine's one note for the model when the run is about to end with a state-changing step whose outcome was never observed. Runtime text only. */
export function verifyNote(open: ReadonlyArray<string>): string {
  return `Before this task ends: Acira recorded that you never looked at the result of your last ${open.length === 1 ? 'step' : 'steps'} (${open.slice(0, 3).join('; ')}). Look at the page now (snapshot or read), then give your final answer from what you see. If it did not work or you cannot tell, say so plainly: do not describe it as done.`
}

const pageKey = (p: EvidencePage): string => `${p.origin}${p.path ?? '/'}`

/** Pure: the evidence of a run from its step events. */
export function evidenceOfSteps(steps: ReadonlyArray<StepEvent>): Evidence {
  return evidenceOfTimeline(steps.map((step) => ({ step })))
}

/** Pure: the evidence of a run from its steps and the tabs the browser reported closed, in order. */
/** `refused` (SHOP1): the sites that refused this task (refusedSites). Opening a page of one is not reading it: its text was withheld from the model, so the answer is not "based on" it. A page of it that was read stays. */
export function evidenceOfTimeline(items: ReadonlyArray<TimelineItem>, refused?: ReadonlySet<string>): Evidence {
  const pages: EvidencePage[] = []
  const seen = new Set<string>()
  let actions = 0
  let notDone = 0
  let files = 0
  // R101 RA-3: checkboxes / switches the run acted on, read back from the page after each step (the last read-back per control)
  const toggles = new Map<string, { name: string; on: boolean; changed: boolean; everOn: boolean }>()
  const addPage = (origin: string | undefined, path: string | undefined): void => {
    if (!origin || !/^https?:\/\//.test(origin)) return
    const p: EvidencePage = { origin, ...(path ? { path } : {}) }
    const k = pageKey(p)
    if (seen.has(k)) return
    seen.add(k)
    pages.push(p)
  }
  for (const it of items) {
    if (!('step' in it)) continue
    const s = it.step
    if (s.kind === 'meta') continue
    if (s.delivery === 'not_sent') {
      notDone++
      continue
    }
    if (s.toggle && s.target?.name) {
      const key = `${s.tabId ?? ''}|${s.target.name}`
      const prev = toggles.get(key)
      toggles.set(key, { name: s.target.name, on: s.toggle.on, changed: s.toggle.changed, everOn: (prev?.everOn ?? false) || s.toggle.on })
    }
    if (READ_KINDS.has(s.kind)) addPage(s.origin, s.path)
    else if (NAV_KINDS.has(s.kind)) { if (!refused?.has(etldPlusOne(s.dest ?? s.origin))) addPage(s.dest ?? s.origin, s.dest ? s.destPath : s.path) }
    else if (ACT_KINDS.has(s.kind)) {
      actions++
      if (s.kind === 'file_write') files++
    }
  }
  const says: Say[] = []
  // R101 W-UX: the line under an answer names the SITES it read, readable at a glance ("wikipedia.org"), not every address joined by ";"
  // ("www.wikipedia.org; www.wikipedia.org/wiki/Lyon; en.wikipedia.org/wiki/Lyon"); one page keeps its path. The full list stays in `pages`
  // (Details, the record). One string (a list parameter is read joined by a space): data, separated the same way in every language.
  const hostOf = (p: EvidencePage): string => p.origin.replace(/^https?:\/\//, '').replace(/^(?:www|en|m)\./, '')
  const shown = pages.length === 1
    ? [sanitizeValue(`${hostOf(pages[0]!)}${pages[0]!.path && pages[0]!.path !== '/' ? decodeURIComponentSafe(pages[0]!.path) : ''}`, 90)]
    : [...new Set(pages.slice(0, MAX_PAGES).map((p) => sanitizeValue(hostOf(p), 60)))]
  const list = shown.join(', ')
  if (pages.length === 1) says.push(say('say.evidence.pages_1', { pages: list }))
  else if (pages.length > 1) says.push(say('say.evidence.pages_n', { n: pages.length, pages: list }))
  else says.push(say('say.evidence.pages_0'))
  if (actions === 1) says.push(say('say.evidence.actions_1'))
  else if (actions > 1) says.push(say('say.evidence.actions_n', { n: actions }))
  if (notDone > 0) says.push(say('say.evidence.not_done', { n: notDone }))
  // the page's own state contradicts what a "done" would say: the last click on the control changed nothing, or it ended unticked after having been ticked
  for (const t of [...toggles.values()].filter((x) => !x.changed || (x.everOn && !x.on)).slice(0, 3)) says.push(say(t.on ? 'say.evidence.state_on' : 'say.evidence.state_off', { el: sanitizeValue(t.name, 60) }))
  // EXEC2 port B: a state-changing step of the lead whose outcome nobody looked at is said plainly under the answer (partial, not success)
  const debt = debtOfTimeline(items)
  const unobserved = debt.open.length
  if (unobserved > 0) says.push(say('say.evidence.unverified'))
  // VENDOR2 (nanobrowser completion.ts `unverifiedLines`: "not verified, the tab closed"): a step whose tab closed before anyone looked can never be checked; the answer says so
  const unverifiable = debt.lostLines.length
  if (unverifiable > 0) says.push(say('say.evidence.unverified_closed'))
  return { pages, actions, notDone, files, says, ...(unobserved > 0 ? { unobserved } : {}), ...(unverifiable > 0 ? { unverifiable } : {}) }
}

/** Pure: the evidence of a run from its events. */
/** TABLOAD2: the site of the last page of this run that never loaded (the tab notice), when there is one. */
export function neverLoadedSite(events: ReadonlyArray<RunEvent>): string | undefined {
  return neverLoadedNotice(events)?.site
}

/** The last page of the run that never loaded: its site, and the reason and HTTP status the core gave (tools/tab-load.ts reportNeverLoaded; absent in a chat from before). */
export function neverLoadedNotice(events: ReadonlyArray<RunEvent>): { site: string; reason?: string; status?: number } | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const x = events[i]!
    if (x.type === 'notice' && x.tpl === 'notice.page_never_loaded' && typeof x.values?.site === 'string') {
      const v = x.values as Record<string, unknown>
      const status = v.status
      return {
        site: sanitizeValue(x.values.site, 80),
        ...(typeof v.reason === 'string' ? { reason: v.reason } : v.reason !== undefined ? { reason: 'unknown' } : {}),
        ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}),
      }
    }
  }
  return undefined
}

/**
 * The evidence line of a run whose page never loaded, worded by the SAME reason as the chat line above it (apps/agent-panel/src/run/WorkLog.tsx neverLoadedLine): "did not answer"
 * for the time-out and for a chat from before (no reason); a reason this core does not know reads as "could not be loaded".
 */
export function neverLoadedEvidence(n: { site: string; reason?: string; status?: number }): Say {
  const site = n.site
  switch (n.reason ?? '') {
    case '':
    case 'no_answer': return say('say.evidence.pages_0_never', { site })
    case 'redirect_loop': return say('say.evidence.pages_0_never_redirects', { site })
    case 'error_page': return say('say.evidence.pages_0_never_error_page', { site, status: n.status !== undefined ? ` (${n.status})` : '' })
    case 'empty': return say('say.evidence.pages_0_never_empty', { site })
    case 'refused': return say('say.evidence.pages_0_never_refused', { site })
    case 'broken_off': return say('say.evidence.pages_0_never_broken_off', { site })
    case 'not_found': return say('say.evidence.pages_0_never_not_found', { site })
    case 'offline': return say('say.evidence.pages_0_never_offline', { site })
    case 'insecure': return say('say.evidence.pages_0_never_insecure', { site })
    case 'blocked': return say('say.evidence.pages_0_never_blocked', { site })
    case 'crashed': return say('say.evidence.pages_0_never_crashed', { site })
    default: return say('say.evidence.pages_0_never_failed', { site })
  }
}

/** SHOP1: every site that refused this run (its notice.site_refusing), for evidenceOfTimeline. */
export function refusedSites(events: ReadonlyArray<RunEvent>): Set<string> {
  const out = new Set<string>()
  for (const x of events) if (x.type === 'notice' && x.tpl === 'notice.site_refusing' && typeof x.values?.site === 'string') out.add(x.values.site)
  return out
}

/** SHOP1: the site of the last site of this run that refused it (the task's own notice: its own redirect was not allowed, its answer was a refusal, its robot check was not done), when there is one. */
export function refusedSite(events: ReadonlyArray<RunEvent>): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const x = events[i]!
    if (x.type === 'notice' && x.tpl === 'notice.site_refusing' && typeof x.values?.site === 'string') return sanitizeValue(x.values.site, 80)
  }
  return undefined
}

/**
 * SHOP6: the pages of this run that a site's refusal or robot check was (the page the run was on when the task's own notice.site_refusing said the site did not let it in): for each such notice, the last page of that
 * site the run read or opened before it, and any page of that site read after it until the person's own Hand back. A page of that site read BEFORE the refusal (real content), or after a Hand back, is not among them.
 * Pure, from the run's own events; nothing here allows or runs anything.
 */
export function refusalPageKeys(events: ReadonlyArray<RunEvent>): Set<string> {
  const keys = new Set<string>()
  const last = new Map<string, string>() // host -> the key of the last page of that host read or opened so far
  const refused = new Set<string>() // the sites whose refusal stands (no Hand back since)
  const handed = new Set<string>() // the sites whose refusal the person then handed back: what is read there afterwards is read for real, even at the same address
  const hostOfOrigin = (origin: string): string => { try { return new URL(origin).hostname.replace(/^www\./, '') } catch { return '' } }
  for (const e of events) {
    if (e.type === 'step') {
      const s = e.step
      if (s.kind === 'meta' || s.delivery === 'not_sent') continue
      const origin = READ_KINDS.has(s.kind) ? s.origin : NAV_KINDS.has(s.kind) ? (s.dest ?? s.origin) : undefined
      const path = READ_KINDS.has(s.kind) ? s.path : NAV_KINDS.has(s.kind) ? (s.dest ? s.destPath : s.path) : undefined
      if (origin && /^https?:\/\//.test(origin)) {
        const host = hostOfOrigin(origin), key = `${origin}${path ?? '/'}`
        const on = (sites: Set<string>): boolean => [...sites].some((site) => host === site || host.endsWith(`.${site}`))
        last.set(host, key)
        if (on(refused)) keys.add(key)
        else if (on(handed)) keys.delete(key)
      }
    } else if (e.type === 'takeover' && e.state === 'handed_back') {
      for (const site of refused) handed.add(site)
      refused.clear()
    } else if (e.type === 'notice' && e.tpl === 'notice.site_refusing' && typeof e.values?.site === 'string' && e.values.why !== 'hop_denied') {
      const site = e.values.site.replace(/^www\./, '')
      refused.add(site)
      handed.delete(site)
      for (const [host, key] of last) if (host === site || host.endsWith(`.${site}`)) keys.add(key)
    }
  }
  return keys
}

/** TABLOAD2: a run that read no page BECAUSE its page never loaded says that, instead of the generic "read no page" (the model's own answer already says it could not read it). */
export function evidenceWithLoadFailure(ev: Evidence, events: ReadonlyArray<RunEvent>): Evidence {
  // SHOP6: the only page the run read was the page of a site's check or refusal: nothing was learned from it, so the answer does not say "Based on 1 page it read: that site"
  if (ev.pages.length > 0) {
    const walls = refusalPageKeys(events)
    if (walls.size > 0 && ev.pages.every((p) => walls.has(pageKey(p)))) return { ...ev, says: ev.says.filter((s) => s.id !== 'say.evidence.pages_1' && s.id !== 'say.evidence.pages_n') }
    return ev
  }
  const never = neverLoadedNotice(events)
  if (!never) return ev
  return { ...ev, says: ev.says.map((s) => (s.id === 'say.evidence.pages_0' ? neverLoadedEvidence(never) : s)) }
}

export function evidenceOf(events: ReadonlyArray<RunEvent>): Evidence {
  const ev = evidenceWithLoadFailure(evidenceOfTimeline(timelineOf(events), refusedSites(events)), events)
  // R101 H: "asked you N times": every question Acira put to the person in this run (approvals, safety asks, a site outside the plan), counted from the record, never the model's words
  const asks = new Set(events.filter((e): e is Extract<RunEvent, { type: 'approval.requested' }> => e.type === 'approval.requested').map((e) => e.approval.id)).size
  return asks > 0 ? { ...ev, asks, says: [...ev.says, say(asks === 1 ? 'say.evidence.asked_1' : 'say.evidence.asked_n', { n: asks })] } : ev
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

const NUMBER_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20 }
const ITEM_NOUNS = 'stories|story|pages|articles|posts|items|products|results|links|sites|websites|books|quotes|reviews|listings|entries|headlines|news|videos|papers|repos|repositories|profiles|jobs|offers|hotels|flights|recipes|tabs'
const N = '(\\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty)'
const PATTERNS = [new RegExp(`\\b(?:top|first|last|each of the|all|the)\\s+${N}\\b`, 'i'), new RegExp(`\\b${N}\\s+(?:[a-z-]+\\s+){0,2}(?:${ITEM_NOUNS})\\b`, 'i')]

/**
 * Pure: the number of things the person's request plainly enumerates ("the top 5 stories", "each of the three pages", "4 products"), or
 * undefined. Only 2 to 20; a year, a price or a page number is not a count of things to open.
 */
export function enumeratedCount(request: string): number | undefined {
  const text = String(request ?? '').replace(/https?:\/\/\S+/g, ' ')
  for (const re of PATTERNS) {
    const m = re.exec(text)
    if (!m) continue
    const raw = m[1].toLowerCase()
    const n = /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw]
    if (n !== undefined && n >= 2 && n <= 20) return n
  }
  return undefined
}

/** Pages the run read, not counting the addresses the person gave in their own request (the list page they pointed at). */
export function pagesBeyondRequest(ev: Evidence, request: string): number {
  const given = new Set<string>()
  for (const m of String(request ?? '').match(/https?:\/\/[^\s<>"')\]]+/g) ?? []) {
    try {
      const u = new URL(m.replace(/[.,;:!?]+$/, ''))
      given.add(`${u.origin}${u.pathname || '/'}`)
    } catch {
      /* not a URL */
    }
  }
  return ev.pages.filter((p) => !given.has(pageKey(p))).length
}

// R101 RA-3: a request asks for the PAGES of N things when the person says to open / visit / click into them ("open each of the top 5 stories", "visit the first
// three results", "click through the top 4 products"), the verb governing the count within a few plain words. "list", "show", "find", "tell me", "what are",
// "summarise" or "and" in between means the items are read off one page, not opened one by one: five items on ONE page is not a shortfall.
const OPEN_VERB = '(?:open|visit|click(?:\\s+(?:into|through|on))?|go\\s+(?:into|through)|check\\s+out|look\\s+into|follow)'
const FILLER = "(?:(?!(?:and|then|list|show|find|tell|give|get|name|what|which|summari[sz]e|compare|count|total)\\b)[a-z0-9'-]+\\s+){0,3}"
const OPENS_EACH = new RegExp(`\\b${OPEN_VERB}\\s+${FILLER}(?:each|every|all|(?:the\\s+)?(?:top|first|last)\\s+${N}|${N})\\b`, 'i')

/** Pure: the person's own words ask for each of N things to be OPENED (see above). */
export function asksToOpenEach(request: string): boolean {
  return OPENS_EACH.test(String(request ?? '').replace(/https?:\/\/\S+/g, ' '))
}

/**
 * The shortfall the run may not end Done with, or undefined: only when the person asked for N pages to be opened and the engine's own record shows fewer
 * were. A request to list or find N things never makes the claim (the answer is read off one page); when unsure, nothing is said.
 */
export function shortfallOf(ev: Evidence, request: string): { asked: number; read: number } | undefined {
  const asked = enumeratedCount(request)
  if (asked === undefined || !asksToOpenEach(request)) return undefined
  // the person gave as many addresses as things to open: those addresses ARE the pages, so every page read counts (LONGRUN: "open these six pages" was reported as "opened 0")
  const given = new Set(String(request ?? '').match(/https?:\/\/[^\s<>"')\]]+/g) ?? []).size
  const read = given >= asked ? ev.pages.length : pagesBeyondRequest(ev, request)
  return read < asked ? { asked, read } : undefined
}

/** LONGRUN (long1 baseline: the check turn's reply was a one-line confirmation and the table written before it vanished from the thread): the note must say the next message IS the answer. */
export const FULL_ANSWER_LINE = "The person reads only your NEXT message as the answer: it must hold the COMPLETE final answer (every row, table, list and number), never a confirmation that points at an earlier message."

/** The engine's own note for the model's one check turn: the facts of the ledger and the person's request. Runtime text only. */
export function checkTurnNote(ev: Evidence, request: string): string {
  const list = ev.pages.slice(0, MAX_PAGES).map((p, i) => `${i + 1}. ${p.origin}${p.path ?? ''}`).join('; ')
  const req = sanitizeValue(request, 400)
  const short = shortfallOf(ev, request)
  return [
    `Before this task ends, check your answer against what Acira recorded in this task (facts, not your words):`,
    `pages actually read: ${ev.pages.length}${list ? ` (${list})` : ''}; actions carried out: ${ev.actions}; steps that did not happen: ${ev.notDone}; files saved: ${ev.files}.`,
    `The person asked: "${req}".`,
    short ? `They asked for ${short.asked} pages to be opened and only ${short.read} such pages were read beyond the one they gave.` : '',
    `If something they asked for is missing, continue now and do it (use the tools). Otherwise give your final answer, and say plainly what you did NOT do or could not check. Never describe a page you did not read. ${FULL_ANSWER_LINE}`,
  ]
    .filter(Boolean)
    .join(' ')
}

/** The reason a run ends unfinished on a shortfall. It names no button (the card has its own); the panel words the same sentence in the person's language (say.shortfall.reason). */
export function shortfallReason(s: { asked: number; read: number }): string {
  return sayEnglish(say('say.shortfall.reason', { asked: s.asked, read: s.read }))
}
