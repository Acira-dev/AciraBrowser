// SPDX-License-Identifier: AGPL-3.0-or-later
// EXEC5a item 1: choosing from a list that was found by the new elements that appeared (cdp/list-watch.ts), the multi-level cascade, and the time-budgeted date-picker walk.
//
// Ported for Acira from Skyvern (https://github.com/Skyvern-AI/skyvern, AGPL-3.0), skyvern/webeye/actions/handler.py:
//   - 11429-11583 `select_option` for a custom select (click, wait 0.5 s for the animation, read the new elements, ArrowDown when none, FAILURE CLEANUP: Escape),
//   - 14049-14295 `sequentially_select_from_dropdown` (levels: 3 for a cascade, 30 for a date picker bounded by a time budget; wait 0.5 s after every level; when the walk runs out
//     the date is TYPED directly: `_give_up_date_walk`),
//   - 690-760 option matching (see tools/option-match.ts).
// REBUILT (reasons): the originals ask a language model which option to click and whether the mini goal is finished; here the match is deterministic (option-match.ts), a cascade is
// an explicit path "A > B > C" in the `text` the model passes, and the date walk reads the picker's own month caption and clicks its own prev / next / day cells. The date picker's
// month and year come from the picker's text, never from a model. Every click goes through the same trusted, hit-tested input path as any act click; the node the page-side picker
// returns is verified with the browser's own DOM (DOM.describeNode) and refused when it is a link or a submit control (the approval was for "select", not for a navigation).

import { CdpToolError, type WriteGate } from '../cdp/errors'
import { callOnElement } from '../cdp/input/geometry'
import type { PageSession } from '../cdp/page-sessions'
import type { ProtocolApi } from '../cdp/protocol'
import { delay } from '../cdp/protocol'
import { ListWatch, type ListReading } from '../cdp/list-watch'
import { classifyOptionMatch, isNotAChoice, otherRow } from './option-match'

const LIST_WAIT_MS = 1_200
const LEVEL_WAIT_MS = 500
const MAX_SCROLLS = 30
const SCROLL_BUDGET_MS = 6_000
export const MAX_CASCADE_LEVELS = 4
export const DATE_WALK_BUDGET_MS = 8_000
const MAX_DATE_STEPS = 30

/** Read-only. Is this node (or something inside / around it) a link or a submit control? Shared with the combobox pick. */
export const OPTION_RISK_FN = `function(){
  var optionRisk=1, el=this;
  function submits(n){ if(!n) return false; var t=(n.tagName||'').toLowerCase();
    if(t==='input') return /^(submit|image)$/.test(n.type||'');
    if(t==='button') return n.type==='submit'&&!!n.form;
    return false }
  var link=!!(el.closest&&el.closest('a[href],area[href]'))||!!(el.querySelector&&el.querySelector('a[href],area[href]'));
  var submit=submits(el)||submits(el.closest&&el.closest('button,input'))||!!(el.querySelectorAll&&[].slice.call(el.querySelectorAll('button,input')).some(submits));
  return {link:link,submit:submit};
}`

const LABEL_FN = `function(){ return String(this.getAttribute('aria-label')||this.innerText||this.textContent||'').replace(/\\s+/g,' ').trim().slice(0,120) }`

/** A node a list row can be: option / menu roles, an li, or a div / span / td whose class says it is a row. Decided from the browser's DOM, not from page script. */
export function rowLike(nodeName: string, attrs: string[]): boolean {
  const n = nodeName.toLowerCase()
  const get = (k: string): string => {
    for (let i = 0; i + 1 < attrs.length; i += 2) if (String(attrs[i]).toLowerCase() === k) return String(attrs[i + 1]).trim().toLowerCase()
    return ''
  }
  const role = get('role').split(' ')[0] ?? ''
  if (n === 'option' || n === 'li') return true
  if (/^(option|menuitem|menuitemradio|menuitemcheckbox|treeitem|listitem|gridcell|cell)$/.test(role)) return true
  return /^(div|span|td|p)$/.test(n) && /(option|item|result|suggest|choice|row|cell|day)/.test(get('class'))
}

/** Verifies the page-picked node with the browser's own DOM, refuses links / submit controls, clicks it with the trusted path. Returns the row's label. */
async function clickRow(page: PageSession, session: ProtocolApi, objectId: string, gate: WriteGate, what: string): Promise<string> {
  const described = await session.DOM.describeNode({ objectId })
  const nodeId = described?.node?.backendNodeId as number | undefined
  if (!nodeId) throw new CdpToolError('stale_ref', `The ${what} could not be resolved. Take a snapshot and try again.`)
  const risk = (await callOnElement(session, nodeId, OPTION_RISK_FN).catch(() => undefined)) as { link?: boolean; submit?: boolean } | undefined
  if (!risk) throw new CdpToolError('stale_ref', `The ${what} could not be checked before clicking it. Take a snapshot and try again.`)
  if (risk.link || risk.submit) {
    throw new CdpToolError('invalid_args', `The matching ${what} is a link or a submit button, not a plain list row, so select does not click it. Take a snapshot and click it by its ref, so the click is checked like any other.`)
  }
  const nodeName = typeof described?.node?.nodeName === 'string' ? described.node.nodeName : ''
  const navigation = what === 'month button' && /^(button|th|span|div|i|a|td)$/i.test(nodeName)
  if (nodeName && !navigation && !rowLike(nodeName, (described?.node?.attributes as string[] | undefined) ?? [])) {
    throw new CdpToolError('stale_ref', `The element picked from the list is not a list ${what} any more. Take a snapshot and try again.`)
  }
  const label = String(((await session.Runtime.callFunctionOn({ functionDeclaration: LABEL_FN, objectId, returnByValue: true })) as { result?: { value?: unknown } })?.result?.value ?? '')
  gate('check')
  await page.input.clickResolved({ session, backendNodeId: nodeId }, { gate })
  return label
}

export interface WatchedPick {
  label: string
  usedOther: boolean
  kind: string
}

const isChoice = (t: string): boolean => !isNotAChoice(t)

/**
 * Picks `text` from the list `watch` found. Placeholder and loading rows are never matched; a unique exact / stem / containing match is clicked; the list is scrolled (virtualized
 * lists) until it shows; when the text is not there at all and the list has exactly one "Other / None of the above" row, that row is taken only when `allowOther` (the result says so).
 * Throws CdpToolError (nothing is clicked) when the list never showed rows, nothing matched, or two rows matched equally.
 */
export async function selectFromWatched(o: { page: PageSession; session: ProtocolApi; watch: ListWatch; text: string; gate: WriteGate; allowOther: boolean; signal?: AbortSignal }): Promise<WatchedPick> {
  const { page, session, watch, text, gate } = o
  let reading: ListReading | undefined = await watch.readStable(LIST_WAIT_MS, isChoice, o.signal)
  if (!reading || reading.texts.filter(isChoice).length === 0) {
    throw new CdpToolError('element_not_interactable', 'The dropdown did not show any options. Take a snapshot to see its current state.', true)
  }
  const deadline = Date.now() + SCROLL_BUDGET_MS
  let match = classifyOptionMatch(text, reading.texts)
  for (let step = 0; step < MAX_SCROLLS && match.index === null && !match.ambiguous && Date.now() < deadline; step++) {
    gate('check')
    if (!(await watch.scroll())) break
    await delay(60)
    reading = (await watch.read()) ?? reading
    match = classifyOptionMatch(text, reading.texts)
  }
  if (match.ambiguous) throw new CdpToolError('invalid_args', `More than one option matches "${text.slice(0, 80)}". The list is closed: click the control again (the result lists its options) and use the full option name.`)
  let usedOther = false
  let index = match.kind === 'overlap' ? null : match.index
  if (index === null) {
    const other = o.allowOther ? otherRow(reading.texts) : null
    if (other === null) throw new CdpToolError('element_not_found', `No option matches "${text.slice(0, 80)}". The list is closed: click the control again (the result lists its options) and choose one of them.`)
    index = other
    usedOther = true
  }
  const objectId = await watch.pick(index)
  if (!objectId) throw new CdpToolError('stale_ref', 'The option disappeared before it could be clicked. Take a snapshot and try again.')
  const label = await clickRow(page, session, objectId, gate, 'option')
  return { label, usedOther, kind: usedOther ? 'other' : match.kind }
}

/** Closes a list a failed step left open (Skyvern handler.py 11573-11583: Escape). Best effort; through the same trusted key path. */
export async function closeOpenList(page: PageSession, ref: string, gate: WriteGate): Promise<void> {
  try {
    await page.input.press('Escape', ref, { gate })
  } catch {
    /* nothing to close, or the page went away */
  }
}

// ---- date picker walk ------------------------------------------------------------------------------------------------------------------------------------------------------

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

export interface YMD {
  y: number
  m: number
  d: number
}

/** A date the model wrote: 2027-03-05, "5 March 2027", "March 5, 2027" (month names in English, full or 3 letters). Undefined for anything else (never guessed). */
export function parseDate(text: string): YMD | undefined {
  const t = text.trim().replace(/\s+/g, ' ')
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t)
  const ok = (y: number, mo: number, d: number): YMD | undefined => (y >= 1900 && y <= 2200 && mo >= 0 && mo < 12 && d >= 1 && d <= 31 ? { y, m: mo, d } : undefined)
  if (m) return ok(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const monthIndex = (name: string): number => MONTHS.findIndex((x) => x === name.toLowerCase() || x.slice(0, 3) === name.toLowerCase().replace(/\.$/, ''))
  m = /^(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]{3,9})\.?,? (\d{4})$/.exec(t)
  if (m && monthIndex(m[2]!) >= 0) return ok(Number(m[3]), monthIndex(m[2]!), Number(m[1]))
  m = /^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(t)
  if (m && monthIndex(m[1]!) >= 0) return ok(Number(m[3]), monthIndex(m[1]!), Number(m[2]))
  return undefined
}

const PICKER_CAPTION_FN = `function(){
  var months=${JSON.stringify(MONTHS)};
  var txt=String(this.innerText||this.textContent||'').replace(/\\s+/g,' ').slice(0,600).toLowerCase();
  var re=new RegExp('('+months.map(function(m){return m+'|'+m.slice(0,3)}).join('|')+')[a-z]*\\\\.?,?\\\\s+(\\\\d{4})');
  var f=re.exec(txt); if(f){ for(var i=0;i<12;i++){ if(months[i]===f[1]||months[i].slice(0,3)===f[1]) return {y:Number(f[2]),m:i} } }
  var sel=this.querySelector('select[class*=month],select[aria-label*=month i]'), ys=this.querySelector('select[class*=year],select[aria-label*=year i]');
  if(sel&&ys&&sel.selectedIndex>=0&&ys.value) return {y:Number(ys.value),m:sel.selectedIndex%12};
  return null;
}`

const PICKER_NAV_FN = `function(dir){
  var sel=dir==='prev'
    ?['th.prev','.ui-datepicker-prev','.flatpickr-prev-month','.rdtPrev','.react-datepicker__navigation--previous','[class*=k-nav-prev]','[aria-label*="previous" i]','[aria-label*="prev" i]','[title*="previous" i]','[class*=prev]']
    :['th.next','.ui-datepicker-next','.flatpickr-next-month','.rdtNext','.react-datepicker__navigation--next','[class*=k-nav-next]','[aria-label*="next" i]','[title*="next" i]','[class*=next]'];
  for(var i=0;i<sel.length;i++){
    var all=[].slice.call(this.querySelectorAll(sel[i]));
    for(var j=0;j<all.length;j++){ var n=all[j];
      var disabled=n.disabled||n.getAttribute('aria-disabled')==='true'||/disabled/i.test(String(n.className));
      if(!disabled&&n.getClientRects().length>0) return n; }
  }
  return null;
}`

const PICKER_DAY_FN = `function(day){
  var bad=/(outside|other-?month|\\bold\\b|\\bnew\\b|muted|disabled|prev-?month|next-?month|rdtOld|rdtNew|rdtDisabled|ui-state-disabled|is-disabled|unavailable|hidden)/i;
  var cells=[].slice.call(this.querySelectorAll('td,button,[role=gridcell],[role=button],a,span,div')).filter(function(n){
    if(n.getClientRects().length===0) return false;
    if(String(n.innerText||n.textContent||'').trim()!==String(day)) return false;
    if(n.children.length>0&&[].some.call(n.children,function(c){return String(c.innerText||c.textContent||'').trim()===String(day)})) return false;
    var p=n; for(var d=0;p&&d<3;d++,p=p.parentElement){ if(bad.test(String(p.className&&p.className.toString?p.className.toString():''))||p.getAttribute('aria-disabled')==='true') return false }
    return true;
  });
  return cells.length>=1?cells[0]:null;
}`

async function pickerObject(session: ProtocolApi, watch: ListWatch): Promise<string | undefined> {
  return watch.listObject()
}

async function call<T>(session: ProtocolApi, objectId: string, fn: string, args: unknown[] = [], byValue = true): Promise<T | undefined> {
  const r = (await session.Runtime.callFunctionOn({ functionDeclaration: fn, objectId, arguments: args.map((value) => ({ value })), returnByValue: byValue })) as { result?: { value?: T; objectId?: string }; exceptionDetails?: unknown }
  if (r?.exceptionDetails) return undefined
  return (byValue ? r?.result?.value : (r?.result?.objectId as unknown as T)) ?? undefined
}

export interface DateWalk {
  how: 'picked' | 'typed'
  steps: number
}

/**
 * Walks an open date picker to `target`: reads the month the picker shows, clicks its own prev / next until it matches (bounded by DATE_WALK_BUDGET_MS and MAX_DATE_STEPS), then
 * clicks the day. When the walk cannot finish (no caption, no navigation, budget) and `typeInto` is given, the date is typed into the field directly as the originals do
 * (`_give_up_date_walk`). Throws CdpToolError when neither works. Nothing about the field's value is read back to the model.
 */
export async function walkDatePicker(o: {
  page: PageSession
  session: ProtocolApi
  watch: ListWatch
  target: YMD
  gate: WriteGate
  typeInto?: { ref: string; text: string }
  signal?: AbortSignal
}): Promise<DateWalk> {
  const { page, session, watch, target, gate } = o
  const deadline = Date.now() + DATE_WALK_BUDGET_MS
  let steps = 0
  const giveUp = async (why: string): Promise<DateWalk> => {
    if (o.typeInto) {
      await closeOpenList(page, o.typeInto.ref, gate)
      gate('check')
      await page.input.fill(o.typeInto.ref, o.typeInto.text, { gate })
      return { how: 'typed', steps }
    }
    throw new CdpToolError('element_not_interactable', `The date picker could not be walked to that date (${why}). Take a snapshot and click its cells.`, true)
  }
  for (; steps <= MAX_DATE_STEPS && Date.now() < deadline && !o.signal?.aborted; ) {
    await watch.read() // refresh the picker node (the page re-renders it every month)
    const picker = await pickerObject(session, watch)
    if (!picker) return giveUp('no picker is open')
    const shown = await call<{ y: number; m: number }>(session, picker, PICKER_CAPTION_FN)
    if (!shown) return giveUp('its month could not be read')
    const diff = target.y * 12 + target.m - (shown.y * 12 + shown.m)
    if (diff === 0) {
      const day = await call<string>(session, picker, PICKER_DAY_FN, [target.d], false)
      if (!day) return giveUp('the day is not offered in that month')
      await clickRow(page, session, day, gate, 'day')
      await delay(LEVEL_WAIT_MS / 2)
      return { how: 'picked', steps }
    }
    const nav = await call<string>(session, picker, PICKER_NAV_FN, [diff < 0 ? 'prev' : 'next'], false)
    if (!nav) return giveUp('it has no way to move to that month')
    await clickRow(page, session, nav, gate, 'month button')
    steps++
    await delay(LEVEL_WAIT_MS / 2) // the animation between months (Skyvern waits 0.5 s after each level)
  }
  return giveUp('it took too long')
}

/** The cascade path: "Electronics > Phones > Android" (at most MAX_CASCADE_LEVELS). A text with no ">" is a single level. */
export function cascadeLevels(text: string): string[] {
  const parts = text.split(/\s+>\s+|\s*›\s*|\s*»\s*/).map((s) => s.trim()).filter(Boolean)
  return parts.length > 1 ? parts.slice(0, MAX_CASCADE_LEVELS + 1) : [text]
}

export { LEVEL_WAIT_MS }
