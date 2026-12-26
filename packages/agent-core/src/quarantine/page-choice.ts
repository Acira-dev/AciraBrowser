// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U12 (dispatcher rows 21 and 26, CUT10.md): the device's side of two decisions that left it. Both ride in the triggers call the step already makes (no extra round trip):
//   - what the PAGE chose (paid extras it ticked, a send to a crowd, a recipient list not read to the end, a hidden recipient field): the record carries COUNTS and booleans (`pc`), never the
//     extras' labels, the addresses or the field's name; the server answers which question applies (policy/page-extras.ts `pageChoiceOfRecord`);
//   - whether the person's approval of the plan card covers a Send (runtime/send-plan.ts on the server): the record carries booleans and counts (`sp`, runtime/send-facts.ts), never an address.
// The answer (closed kinds only) is kept here per DFacts object, with the class it was decided for, for the dispatcher to read at its point; the cut stand-ins (guard/cut/page-extras.cut.ts,
// guard/cut/send-plan.cut.ts) read it, and are strict when there is none (the server away, an older server, a malformed answer, or a class that changed since the call).
import type { DFacts, SendFacts } from '../contracts'

/** The page's choices as counts (quarantine/d-facts.ts collects them): extras the page ticked (at most 4 are read), recipients the page shows, a list not read to the end, a hidden recipient field. */
export interface PageChoiceFacts {
  ex?: number
  rc?: number
  ru?: true
  hr?: true
}
export type PageChoiceKind = 'extras' | 'many' | 'unknown' | 'hidden'

/** A plan card's Send row and the form of the Send step, as booleans and counts (declared in contracts.ts). */
export type { SendFacts } from '../contracts'

/** What the server answered for one triggers record, besides the triggers. */
export interface TriggerExtras {
  page?: PageChoiceKind
  hidden?: true
  send?: true
}

/** The page-choice counts of a step's DFacts, or undefined when the page chose nothing (the record then carries no `pc`). */
export function pageChoiceFactsOf(d: Pick<DFacts, 'page_extras' | 'recipient_count' | 'recipients_unknown' | 'hidden_recipient_field'> | undefined): PageChoiceFacts | undefined {
  if (!d) return undefined
  const ex = Math.min(d.page_extras?.length ?? 0, 4)
  const f: PageChoiceFacts = {
    ...(ex > 0 ? { ex } : {}),
    ...(typeof d.recipient_count === 'number' && d.recipient_count > 0 ? { rc: Math.min(Math.floor(d.recipient_count), 100_000) } : {}),
    ...(d.recipients_unknown === true ? { ru: true as const } : {}),
    ...(d.hidden_recipient_field ? { hr: true as const } : {}),
  }
  return Object.keys(f).length > 0 ? f : undefined
}

const ANSWERS = new WeakMap<object, { cls: string; send?: SendFacts; a: TriggerExtras }>()
/** The gate keeps the server's answer for this step's DFacts (the class and the Send facts it was decided for go with it). */
export function noteTriggerExtras(d: DFacts, cls: string, send: SendFacts | undefined, a: TriggerExtras): void {
  ANSWERS.set(d, { cls, ...(send ? { send } : {}), a })
}
/** The server's answer for this DFacts, when it was decided for this class. */
export function triggerExtrasOf(d: DFacts | undefined, cls: string): { send?: SendFacts; a: TriggerExtras } | undefined {
  const r = d ? ANSWERS.get(d) : undefined
  return r && r.cls === cls ? r : undefined
}
/** Same Send facts (the answer covers exactly what the dispatcher holds at the Send point). */
export const sameSendFacts = (a: SendFacts | undefined, b: SendFacts | undefined): boolean =>
  !!a && !!b && a.pr === b.pr && a.st === b.st && a.mk === b.mk && a.full === b.full && a.unk === b.unk && a.n === b.n && a.rc === b.rc && a.miss === b.miss
