// SPDX-License-Identifier: AGPL-3.0-only
// GUARD RULES3 (a rule the person set by hand must win, ONE mechanism): the reader gives a step ONE class, and for a step whose DESTINATION decides that class (a local address, another website, a sending
// page, a download, a page that carries data) the class of the ACTION itself (press, type, submit a form, download, follow a link, open a tab) is replaced: the person's own rule for that action class
// (General, Website, Element) was never read for it, and an exception the person saved for the destination (a local address) outranked their Block for the action. The law is deny precedence: the verdict is
// the strictest of the destination class's verdict and every Ask / Block that a rule of the person's or of the task says for any ACTION class the step is or MAY be.
// Each such class is judged as one more evaluation of the step (`also`), counted only when a RULE (never Acira's own default row, a floor or a plan check) says Ask or Block
// (policy/step-decide.ts `decideStepRow`): it can only make a step stricter, never ask where nothing the person or the task set would ask, never lift anything.
// A step that may submit (Enter in a field, a typed line break, a control of a form that is not named, a script-driven button) counts as one that submits: stricter under doubt, but only where such a rule exists.
// Pure; reads structural facts (kind, the control's own attributes, the destination's origin), never a word, so the device and the deciding side reach the same answer from the step's wire tags.

import type { ActionClass, ActionFacts } from '../contracts'
import { parseUrl } from './urls'
import { type Classification, TIER_OF } from './tags/rules-types'

/** the closed reading code of the extra judgements: the classifier's own code of a plain form post (it is on the wire's closed list) */
export const ACTION_ALSO_WHY = 'form.post'

/** the classes an extra judgement can carry (the action's own classes; the step-decide check counts them rule-only when the main class is another one) */
export const ACTION_ALSO_CLASSES: ReadonlySet<string> = new Set<ActionClass>(['submit_form', 'click', 'file_download', 'nav_new_origin', 'nav_with_data', 'tab_open'])

/** The structural shape of a step that decides which action classes it may be: kind and the control's own attributes, never a word. */
export interface ActionShape {
  kind: string
  keys?: string
  /** typed text (any field) carries a line break */
  lineBreak: boolean
  /** the page the step happens on */
  origin?: string
  target?: { tagName?: string; inputType?: string; role?: string; hasFormAction?: boolean; navigableHref?: boolean; downloadAttr?: boolean; formOrigin?: string }
}

const originOfUrl = (u: string | undefined, base: string | undefined): string | undefined => parseUrl(u, base)?.origin
const lineBreakOf = (t: string | undefined): boolean => /[\r\n]/.test(t ?? '')

/** The shape of the action's own facts (device). */
export const actionShapeOf = (f: ActionFacts): ActionShape => ({
  kind: f.kind,
  ...(f.keys !== undefined ? { keys: f.keys } : {}),
  lineBreak: lineBreakOf(f.text) || (f.fields ?? []).some((x) => lineBreakOf(x.text)),
  ...(f.origin !== undefined ? { origin: f.origin } : {}), // the same field the wire tags carry (`so`): no address fallback, so the device and the deciding side read one origin
  ...(f.target
    ? { target: { tagName: f.target.tagName, inputType: f.target.inputType, role: f.target.role, hasFormAction: f.target.formAction !== undefined, navigableHref: typeof f.target.href === 'string' && f.target.href !== '' && !f.target.href.startsWith('#') && !/^javascript:/i.test(f.target.href), downloadAttr: f.target.downloadAttr === true, ...(originOfUrl(f.target.formAction, f.target.frameUrl ?? f.url) !== undefined ? { formOrigin: originOfUrl(f.target.formAction, f.target.frameUrl ?? f.url) } : {}) } }
    : {}),
})

const lower = (s: string | undefined): string => (s ?? '').toLowerCase()
const DEST = new Set<string>(['private_network', 'blocked_scheme', 'send_message', 'nav_with_data', 'nav_new_origin', 'navigate', 'file_download', 'tab_open'])

const CLICK_ON_LINK = new Set<string>(['navigate', 'tab_open', 'private_network', 'blocked_scheme', 'send_message', 'nav_with_data', 'nav_new_origin'])

function mayEnter(keys: string | undefined): boolean {
  const last = lower(keys).split('+').map((p) => p.trim()).filter(Boolean).pop()
  return last === 'enter' || last === 'return' || last === 'numpadenter'
}

/** Every extra action class of the step (empty when the main class is the step's only action). Pure. */
export function actionAlso(s: ActionShape, base: Classification): Classification[] {
  const out: ActionClass[] = []
  const main = base.actionClass
  const t = s.target
  const tag = lower(t?.tagName)
  const type = lower(t?.inputType)
  const role = lower(t?.role)
  // submit a form: a control of a form (a button of any name, GET or POST), Enter in a field, a typed line break in a field
  const submitControl = s.kind === 'click' && t?.hasFormAction === true && ((tag === 'input' && (type === 'submit' || type === 'image' || type === 'button')) || tag === 'button' || role === 'button')
  const inField = tag === 'input' || tag === 'select'
  const enterSubmit = s.kind === 'press' && mayEnter(s.keys) && inField
  const breakSubmit = (s.kind === 'type' || s.kind === 'fill') && s.lineBreak && inField
  if ((submitControl || enterSubmit || breakSubmit) && main !== 'submit_form') out.push('submit_form')
  // the data of a form (GET: in the address; POST: in the body) leaves for another site: "Send data to another site", whatever the method
  if ((submitControl || enterSubmit || breakSubmit) && main !== 'nav_with_data' && t?.formOrigin !== undefined && t.formOrigin !== s.origin) out.push('nav_with_data')
  // opening another website (a navigation, a new tab, a link) whose class is its destination's
  const link = (s.kind === 'click' || s.kind === 'tab_open') && t !== undefined && (tag === 'a' || role === 'link' || t.navigableHref === true)
  const dest = base.flags.destinationOrigin
  // the press itself on a link whose class is its destination's
  // (a press on a link to another page of the task's own site is a read, class `navigate`: it is also "Click buttons and links" for the person's / the task's rules only, so with none set it stays a read)
  if (link && CLICK_ON_LINK.has(main)) out.push('click')
  if ((s.kind === 'navigate' || s.kind === 'tab_open' || link) && DEST.has(main) && main !== 'nav_new_origin' && main !== 'navigate' && (dest === undefined || dest !== s.origin)) out.push('nav_new_origin')
  if (s.kind === 'tab_open' && main !== 'tab_open') out.push('tab_open')
  // a download (direct, or a link that carries one)
  if ((s.kind === 'download' || t?.downloadAttr === true) && main !== 'file_download') out.push('file_download')
  return out.map((actionClass) => ({ actionClass, tier: TIER_OF[actionClass], why: ACTION_ALSO_WHY, flags: {} }))
}

/** An extra evaluation is put on the step's record only when a rule of the person's or the task's, or the organisation's floor / limit / mask, could say Ask or Block for its class: with none, the record is exactly the one without the extras (nothing downstream sees a difference). */
export function keepWatched<E extends { inClass: string; managed: { floor?: { decision: string }; limit?: { decision: string }; mask?: { decision: string } } }>(extras: E[], rules: ReadonlyArray<{ actionClass: string; decision: string; layer?: string; source?: string }>): E[] {
  return extras.filter((e) => [e.managed.floor, e.managed.limit, e.managed.mask].some((h) => h !== undefined && h.decision !== 'allow') || rules.some((r) => r.decision !== 'allow' && r.source !== 'acira_default' && (r.layer === 'user' || r.layer === 'task') && (r.actionClass === e.inClass || r.actionClass === '*')))
}
