// SPDX-License-Identifier: AGPL-3.0-only
// The pre-delivery verifier: one structured check of the final answer against the task's own parts, before it is delivered.
//
// Re-implemented for Acira from three proven designs (no file copied):
//   - Skyvern (AGPL-3.0-or-later) `forge/sdk/workflow/models/block.py` + `forge/agent.py` `complete_verify`: a task is complete only when every REQUIRED sub-goal
//     is met; otherwise the agent is told what is still missing and continues;
//   - browser-use (MIT) `agent/judge.py`: a final answer is judged against the task before it is returned;
//   - Hermes Agent (MIT, Nous Research) `hermes_cli/goals.py` (judge verdicts done / continue, a hard turn limit, fail-open) and Aside's completion checklist
//     ("empty or narrow results are retried another way before 'none found'").
// Unlike those, the judge here is deterministic code, not a model: it reads the answer as untrusted data, has no tools and no network, costs no model call, and nothing a page
// said can decide anything (only the answer's own words, the task list and the engine's own record are compared). It never adds a question for the person: a failed check
// is one note to the MODEL (what is missing) and the model fixes it or says plainly why it cannot; after MAX_VERIFIER_ASKS the answer is delivered anyway, labelled.

import type { LedgerItem } from './task-ledger'

export const MAX_VERIFIER_ASKS = 2

export interface VerifyInput {
  /** What the person reads: the run's final assistant text. */
  answer: string
  /** The person's latest request. */
  request: string
  /** The task list (parts) with their status, as the ledger holds it. */
  items: readonly Pick<LedgerItem, 'text' | 'status' | 'result' | 'reason'>[]
  /** The tally store's own gap line (expected pages without a row), when it has one. */
  tallyGap?: string | undefined
  /** Files the engine recorded as written in this run (not what the model says). */
  filesWritten: number
  /** EXEC4 E: the engine itself produces the document the request names from the answer, so a missing file is not the model's to fix */
  engineMakesFiles?: boolean
  /** Pages read + searches made in this run (the engine's record). */
  attempts: number
  /** EXEC5b: steps that acted (clicked, typed, selected ...) in this run, from the engine's own record. Undefined = not known: the claim check is skipped. */
  actions?: number | undefined
}

export interface Problem {
  kind: 'placeholder' | 'part_missing' | 'part_failed_unreported' | 'number_missing' | 'file_missing' | 'tally_gap' | 'empty_too_early' | 'count_short' | 'count_over' | 'state_unbacked'
  text: string
}

const PLACEHOLDER = /\b(?:TBD|TBC|TODO|to be (?:determined|confirmed|added|filled)|lorem ipsum|placeholder|coming soon)\b|\[\s*(?:insert|add|fill|your|name|value|number|price|date)[^\]\n]{0,40}\]|<\s*(?:insert|value|name|number|price)[^>\n]{0,30}>|\bX{3,}\b|\?\?\?|\[\s*\.\.\.\s*\]/i
const NOT_DONE = /\b(?:could not|couldn'?t|unable|not able|cannot|can'?t|failed|did not|didn'?t|not (?:done|found|available|possible|checked|completed)|no (?:result|data|information)|blocked|skipped|nicht|impossible|no pude|n'ai pas pu|non è stato possibile|não foi possível)\b/i
const NONE_FOUND = /\b(?:nothing (?:was )?found|no results?(?: were| was)? found|found (?:nothing|no results?)|none found|could(?:n'?t| not) find (?:any|anything)|there (?:are|were) no (?:results|matches|listings))\b/i
const ASKS_NUMBER = /\b(?:how (?:many|much|long|old|far|tall|big)|what(?:'s| is) the (?:number|count|total|price|cost|average)|number of|count (?:of|the)|combien|wie viele|wie viel|cu[aá]nto|quanti)\b/i
const ASKS_FILE = /\b(?:create|make|generate|export|save|write|produce|build)\b[^.\n]{0,60}\b(?:file|document|spreadsheet|excel|word|pdf|csv|presentation|slides|report|docx|xlsx|pptx)\b/i
const FILE_CLAIM = /\b(?:created|saved|exported|generated|wrote|written|attached|prepared)\b[^.\n]{0,80}\b(?:file|document|spreadsheet|pdf|csv|docx|xlsx|pptx|report|presentation)\b/i
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'which', 'your', 'have', 'then', 'into', 'page', 'check', 'find', 'open', 'read', 'item', 'list', 'about', 'their', 'them', 'where'])

// ---- EXEC5b item 5: count and state-claim rules (skyvern forge/prompts/skyvern/task_v2_check_completion.j2, AGPL-3.0: "exactly N / top N / the N best" is not satisfied by the wrong
// count; a goal is achieved only when every required part is satisfied with evidence). Deterministic: no model judge, never a question for the person. ----

const WORD_NUMBERS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, fifty: 50 }
const NUM = '(\\d{1,3}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|fifty)'
const COUNT_ASKS: Array<{ re: RegExp; mode: 'exact' | 'all' }> = [
  { re: new RegExp(`\\bexactly\\s+${NUM}\\b`, 'i'), mode: 'exact' },
  { re: new RegExp(`\\btop[\\s-]+${NUM}\\b`, 'i'), mode: 'exact' },
  { re: new RegExp(`\\bthe\\s+${NUM}\\s+(?:best|strongest|cheapest|latest|newest|oldest|largest|biggest|highest|lowest|most)\\b`, 'i'), mode: 'exact' },
  { re: new RegExp(`\\ball\\s+${NUM}\\b`, 'i'), mode: 'all' },
  { re: new RegExp(`\\beach\\s+of\\s+the\\s+${NUM}\\b`, 'i'), mode: 'all' },
]

/** The count the request names ("exactly 5", "top 10", "all 12", "each of the 3"), or undefined. */
export function countAsked(request: string): { n: number; mode: 'exact' | 'all' } | undefined {
  for (const { re, mode } of COUNT_ASKS) {
    const m = re.exec(request)
    if (!m) continue
    const raw = m[1]!.toLowerCase()
    const n = /^\d+$/.test(raw) ? Number(raw) : (WORD_NUMBERS[raw] ?? 0)
    if (n >= 2 && n <= 200) return { n, mode }
  }
  return undefined
}

/** How many items the answer lists: the rows of a pipe table, else the numbered lines, else the bullet lines; undefined when it lists fewer than two (prose: not decidable). */
export function itemsListed(answer: string): number | undefined {
  const lines = answer.split('\n').map((l) => l.trim())
  const rows = lines.filter((l) => l.startsWith('|') && l.endsWith('|'))
  if (rows.length >= 3 && /^\|[\s:|-]+\|$/.test(rows[1] ?? '')) {
    const body = rows.slice(2).filter((r) => !/^\|\s*(?:\*\*)?(?:total|sum|average|mean)\b/i.test(r))
    return body.length >= 2 ? body.length : undefined
  }
  const numbered = lines.filter((l) => /^\d{1,3}[.)]\s+\S/.test(l)).length
  if (numbered >= 2) return numbered
  const bullets = lines.filter((l) => /^[-*\u2022]\s+\S/.test(l)).length
  return bullets >= 2 ? bullets : undefined
}

const SHORT_OK = /\b(?:only|missing|remaining|so far|partial|partially|not all|could(?:n'?t| not) find|did(?:n'?t| not) find|not found|unable|fewer than|the other)\b/i
/** The answer claims it DID something to a page (submitted, clicked, selected, signed in ...). */
const STATE_CLAIM = /\b(?:i(?:'ve| have)?\s+(?:successfully\s+)?(?:submitted|clicked|selected|ticked|filled(?: in| out)?|logged in|signed in|booked|ordered|checked out|subscribed)|(?:has|have) been\s+(?:successfully\s+)?(?:submitted|booked|ordered)|is now\s+(?:selected|checked|ticked|submitted))\b/i

/** Words of a part that identify it (4+ letters, not a filler word). */
function keywords(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]{3,}/gu) ?? []).filter((w) => !STOP.has(w)))].slice(0, 8)
}
const mentions = (answer: string, part: string): boolean => {
  const a = answer.toLowerCase()
  const ks = keywords(part)
  return ks.length === 0 || ks.some((k) => a.includes(k))
}

/** An empty cell in a body row of a pipe table whose header row has none (a value that was asked for and is missing). */
function emptyTableCells(answer: string): boolean {
  const rows = answer.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('|') && l.endsWith('|'))
  if (rows.length < 3 || !/^\|[\s:|-]+\|$/.test(rows[1] ?? '')) return false
  const cells = (l: string): string[] => l.slice(1, -1).split('|').map((c) => c.trim())
  if (cells(rows[0]!).some((c) => c === '')) return false
  return rows.slice(2).some((r) => cells(r).some((c) => c === '' || /^(?:-|–|—|n\/a|\?)$/i.test(c)))
}

/** Pure. `[]` = nothing to say. Never throws. */
export function verifyAnswer(i: VerifyInput): Problem[] {
  const problems: Problem[] = []
  try {
    const answer = i.answer.trim()
    if (!answer) return problems
    const ph = PLACEHOLDER.exec(answer)
    if (ph) problems.push({ kind: 'placeholder', text: `the answer still contains a placeholder ("${ph[0].slice(0, 30)}"): give the real value, or say plainly that you could not find it` })
    else if (emptyTableCells(answer)) problems.push({ kind: 'placeholder', text: 'a table in the answer has empty cells: fill them with the values you found, or write plainly in the cell that it was not found' })

    // every part of the task is answered, or reported as not done with the reason
    const parts = i.items.length >= 2 ? i.items : []
    const missing = parts.filter((p) => p.status === 'done' && !mentions(answer, p.text.slice(0, 200)))
    if (missing.length > 0) problems.push({ kind: 'part_missing', text: `these parts of your task list are done but not visible in the answer: ${missing.slice(0, 4).map((p) => `"${p.text.slice(0, 60)}"`).join('; ')}` })
    const unreported = parts.filter((p) => p.status === 'failed' && !(mentions(answer, p.text) && NOT_DONE.test(answer)))
    if (unreported.length > 0) problems.push({ kind: 'part_failed_unreported', text: `these parts could not be done and the answer does not say so: ${unreported.slice(0, 4).map((p) => `"${p.text.slice(0, 60)}"${p.reason ? ` (${p.reason.slice(0, 60)})` : ''}`).join('; ')}` })

    if (ASKS_NUMBER.test(i.request) && !/\d/.test(answer) && !NOT_DONE.test(answer)) problems.push({ kind: 'number_missing', text: 'the person asked for a number and the answer contains none: give the number, or say plainly that it could not be found' })

    // a file the task asked for exists: the engine's record, not the model's claim
    // EXEC4 E: when the PRODUCT itself makes the document from the answer (the request names a format the engine produces), the model is not asked for a file the engine will write
    if (i.filesWritten === 0 && !i.engineMakesFiles && !NOT_DONE.test(answer) && (ASKS_FILE.test(i.request) || FILE_CLAIM.test(answer))) {
      problems.push({ kind: 'file_missing', text: 'no file was written in this run (the engine recorded none): create it with create_file now, or say plainly that no file was made' })
    }

    if (i.tallyGap && !NOT_DONE.test(answer) && !/\b(?:partial|incomplete|only|not all|missing|so far)\b/i.test(answer)) problems.push({ kind: 'tally_gap', text: 'the counts you collected still miss some pages: collect them, or say plainly which pages are missing' })

    // EXEC5b item 5: the number the request names ("exactly N", "top N", "all N", "each of the N") is the number of items the answer carries, or the answer says which are missing
    const asked = countAsked(i.request)
    if (asked) {
      const listed = itemsListed(answer)
      if (listed !== undefined && listed < asked.n && !SHORT_OK.test(answer) && !NOT_DONE.test(answer)) {
        problems.push({ kind: 'count_short', text: `the request names ${asked.n} items and the answer lists ${listed}: find the missing ${asked.n - listed}, or say plainly which ones are missing and why` })
      } else if (listed !== undefined && listed > asked.n && asked.mode === 'exact') {
        problems.push({ kind: 'count_over', text: `the request names exactly ${asked.n} items and the answer lists ${listed}: give exactly ${asked.n}` })
      }
    }

    // EXEC5b item 5: "I submitted / clicked / selected ..." about a page needs a step the engine recorded as acting. With none on record the claim has nothing behind it.
    if (i.actions === 0 && STATE_CLAIM.test(answer) && !NOT_DONE.test(answer)) {
      problems.push({ kind: 'state_unbacked', text: 'the answer says something was done on a page, but the engine recorded no step that acted: do it now and show what the page then says (quote the line), or say plainly that it was not done' })
    }

    // an empty result means try another way once, then report
    if (NONE_FOUND.test(answer) && i.attempts < 3) problems.push({ kind: 'empty_too_early', text: `the answer says nothing was found after only ${i.attempts} look${i.attempts === 1 ? '' : 's'}: try once another way (a different query, the site's own search, another source), then report what you found or did not find` })
  } catch {
    return [] // a fault in the check never blocks the answer
  }
  return problems
}

/** The one note for the model. Engine text plus the check's own findings (which quote the model's own task list, never a page). */
export function verifierNote(problems: readonly Problem[]): string {
  return `[Acira] Before your answer is delivered it was checked against your task and found incomplete: ${problems.slice(0, 4).map((p) => p.text).join('. ')}. Fix this now with the tools, or say plainly in your final answer what could not be done and why. Do not ask the person a question. Do not repeat actions that already succeeded. Give the COMPLETE final answer again.`
}
