// SPDX-License-Identifier: AGPL-3.0-only
// act select on custom dropdowns (parity audit #6). A native <select> is one CDP call; almost every other dropdown on the
// web (Material / Radix / Headless UI / Ant / react-select / hand-rolled) is an ARIA combobox or listbox: click it open, find
// the option by its name, click the option. A model doing that by hand burns 3-5 round trips and gets the timing wrong
// (options render after the click, popups are portalled to <body>, long lists are virtualized). This does it in one call:
//   1. the target is a native <select>  -> returns undefined (the caller keeps its fast path)
//   2. a combobox (or button/div with aria-haspopup) -> open it with a real, hit-tested click
//   3. find the option: the list named by aria-controls / aria-owns, else any visible role=listbox (portals)
//      - an editable combobox that offers no match yet is typed into (autocomplete lists fill on input)
//      - a long list is scrolled in steps until the option renders (virtualized lists)
//   4. the option is matched by its accessible name: exact, then prefix, then substring; two equally good matches are
//      refused rather than guessed (nothing is clicked)
//   5. the option is clicked with the normal trusted path, and the result says whether the combobox shows it now.
// Option names are page text: they appear only in the (enveloped) result data, never in an error message.

import { CdpToolError, type WriteGate } from '../cdp/errors'
import { callOnElement, resolveObjectId } from '../cdp/input/geometry'
import type { ResolvedInputTarget } from '../cdp/input/input'
import type { PageSession } from '../cdp/page-sessions'
import { delay } from '../cdp/protocol'
import { DomProbe } from '../cdp/dom-probe'
import { NOT_A_CHOICE_SOURCE, OTHER_ROW_SOURCE } from './option-match'
import { ListWatch } from '../cdp/list-watch'
import { fieldIsEmpty, readFieldValue, tweakLadder } from './autocomplete'
import { cascadeLevels, closeOpenList, LEVEL_WAIT_MS, OPTION_RISK_FN, parseDate, selectFromWatched, walkDatePicker, type YMD } from './dropdown-watch'

const OPEN_WAIT_MS = 1_200
const TYPE_WAIT_MS = 1_500
const MAX_LIST_SCROLLS = 80
const LIST_SCROLL_BUDGET_MS = 10_000

interface ComboInfo {
  tag: string
  role: string
  expanded: boolean
  /** aria-expanded is declared at all (then its value, not the presence of options, says whether the list is open). */
  expandedAttr: boolean
  editable: boolean
  popup: boolean
  hasDatalist: boolean
  disabled: boolean
  /** a readonly field is never typed into (Skyvern: InputToReadonlyElement) */
  readonly: boolean
  /** a custom dropdown / date picker trigger that carries no ARIA role (the vendored page script's detectors, cdp/dom-probe.ts `isDropdownTrigger`) */
  widget: boolean
}

const INSPECT_FN = `function(){
  var el=this, tag=(el.tagName||'').toLowerCase(), role=(el.getAttribute('role')||'').toLowerCase();
  var popup=el.getAttribute('aria-haspopup');
  return {
    tag:tag, role:role,
    expanded:el.getAttribute('aria-expanded')==='true',
    expandedAttr:el.hasAttribute('aria-expanded'),
    editable:(tag==='input'&&!/^(button|submit|checkbox|radio|range|color|file|image|reset)$/.test(el.type||''))||tag==='textarea'||!!el.isContentEditable,
    popup:popup==='listbox'||popup==='true',
    hasDatalist:tag==='input'&&!!el.list,
    disabled:!!el.disabled||el.getAttribute('aria-disabled')==='true',
    readonly:!!el.readOnly||el.getAttribute('aria-readonly')==='true',
    widget:false
  };
}`

/** Shared by the find / pick / scroll functions: the options belonging to the combobox `el`, in document order. */
const COLLECT = `
  function norm(s){return String(s||'').toLowerCase().replace(/['\\u2018\\u2019\`\\u00b4]/g,'').replace(/\\s+/g,' ').trim()}
  function stem(s){return s.split(' ').map(function(w){return w.length>1&&w.slice(-1)==='s'&&w.slice(-2)!=='ss'?w.slice(0,-1):w}).join(' ')}
  var NOT_A_CHOICE=new RegExp(${JSON.stringify(NOT_A_CHOICE_SOURCE)},'i'), OTHER_ROW=new RegExp(${JSON.stringify(OTHER_ROW_SOURCE)},'i');
  function shown(n){ try{ return n.getClientRects().length>0 && n.getAttribute('aria-hidden')!=='true' }catch(e){ return false } }
  function lists(el){
    var doc=el.ownerDocument, out=[], ids=[];
    ['aria-controls','aria-owns'].forEach(function(a){ var v=el.getAttribute(a); if(v) ids=ids.concat(v.split(/\\s+/)) });
    ids.forEach(function(id){ var n=doc.getElementById(id); if(n) out.push(n) });
    if(out.length) return out;
    if((el.getAttribute('role')||'')==='listbox') return [el];
    // No explicit link (popups are portalled to <body>): the visible listbox nearest to the combobox is its popup.
    var vis=[].slice.call(doc.querySelectorAll('[role=listbox]')).filter(shown);
    if(vis.length<=1) return vis;
    var r=el.getBoundingClientRect(), pick=null, bestD=1e9;
    vis.forEach(function(l){ var b=l.getBoundingClientRect();
      var dx=Math.max(0,Math.max(r.left-b.right,b.left-r.right)), dy=Math.max(0,Math.max(r.top-b.bottom,b.top-r.bottom));
      var d=Math.sqrt(dx*dx+dy*dy); if(d<bestD){ bestD=d; pick=l } });
    return pick?[pick]:[];
  }
  function options(el){
    var out=[];
    lists(el).forEach(function(l){
      if((l.getAttribute('role')||'')==='option'){ out.push(l); return }
      [].slice.call(l.querySelectorAll('[role=option],option')).forEach(function(o){ if(shown(o)) out.push(o) });
    });
    // placeholder / loading / empty-result rows are not choices (Skyvern custom-select.j2: never the placeholder, ignore "loading more results")
    return out.filter(function(o){ return !NOT_A_CHOICE.test(String(o.getAttribute('aria-label')||o.textContent||'').replace(/\\s+/g,' ').trim()) });
  }
  function nameOf(o){ return norm(o.getAttribute('aria-label')||o.textContent) }
  function best(el,want){
    var w=norm(want), ws=stem(w), opts=options(el);
    var exact=[],stm=[],prefix=[],sub=[],oth=[];
    opts.forEach(function(o,i){ var n=nameOf(o); if(OTHER_ROW.test(n)) oth.push(i); if(n===w) exact.push(i); else if(stem(n)===ws) stm.push(i); else if(n.indexOf(w)===0) prefix.push(i); else if(n.indexOf(w)>=0) sub.push(i) });
    var tier=exact.length?exact:stm.length?stm:prefix.length?prefix:sub;
    return {count:opts.length, tier:tier, kind:exact.length?'exact':stm.length?'stem':prefix.length?'prefix':sub.length?'substring':'none', other:oth.length===1?oth[0]:-1};
  }
`

const FIND_FN = `function(want){${COLLECT}
  var b=best(this,want);
  return {count:b.count, matches:b.tier.length, index:b.tier.length===1?b.tier[0]:-1, kind:b.kind, other:b.other};
}`

const PICK_FN = `function(index){${COLLECT}
  var o=options(this)[index];
  if(!o) return null;
  try{ o.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'}) }catch(e){}
  return o;
}`

/** Reads the picked option's label and, after the click, whether the combobox shows it. */
const LABEL_FN = `function(){ return String(this.getAttribute('aria-label')||this.textContent||'').replace(/\\s+/g,' ').trim().slice(0,120) }`

const VERIFY_FN = `function(label){
  function norm(s){return String(s||'').replace(/\\s+/g,' ').trim().toLowerCase()}
  var el=this, want=norm(label);
  var shownText=norm((el.value!==undefined&&el.value!==null&&el.value!==''?el.value:'')+' '+(el.textContent||''));
  var inner=el.querySelector?el.querySelector('input'):null;
  if(inner&&inner.value) shownText+=' '+norm(inner.value);
  return {
    showsLabel: want.length>0&&shownText.indexOf(want)>=0,
    closed: el.getAttribute('aria-expanded')!=='true'
  };
}`

/** Scrolls the list that holds the options (the nearest scrollable ancestor of the first option). Returns whether it moved. */
const SCROLL_LIST_FN = `function(){${COLLECT}
  var opts=options(this), first=opts[0];
  if(!first) return {moved:false,has:false};
  for(var p=first.parentElement;p;p=p.parentElement){
    if(p.scrollHeight>p.clientHeight+4){
      var cs=getComputedStyle(p);
      if(/(auto|scroll)/.test(cs.overflowY)||p===p.ownerDocument.scrollingElement){
        var before=p.scrollTop;
        p.scrollTop=before+Math.max(40,Math.floor(p.clientHeight*0.9));
        return {moved:p.scrollTop!==before,has:true};
      }
    }
  }
  return {moved:false,has:true};
}`

const SET_FROM_DATALIST_FN = `function(want){
  function norm(s){return String(s||'').replace(/\\s+/g,' ').trim().toLowerCase()}
  var w=norm(want), opts=[].slice.call(this.list?this.list.options:[]);
  var exact=opts.filter(function(o){return norm(o.value)===w||norm(o.label)===w});
  var any=exact.length?exact:opts.filter(function(o){return norm(o.value).indexOf(w)>=0||norm(o.label).indexOf(w)>=0});
  return any.length===1?any[0].value:(any.length?null:'');
}`

interface Found {
  count: number
  matches: number
  index: number
  kind: 'exact' | 'stem' | 'prefix' | 'substring' | 'none'
  /** the one "Other / None of the above" row of the list, or -1 */
  other: number
}

async function find(target: ResolvedInputTarget, text: string): Promise<Found> {
  return (await callOnElement(target.session, target.backendNodeId, FIND_FN, [text])) as Found
}

async function pollFor(
  target: ResolvedInputTarget,
  text: string,
  withinMs: number,
  gate: WriteGate,
  until: (f: Found) => boolean,
): Promise<Found> {
  const deadline = Date.now() + withinMs
  let last = await find(target, text)
  let steady = 0
  while (!until(last) && Date.now() < deadline) {
    gate('check')
    await delay(60)
    const next = await find(target, text)
    // Options are there and stopped changing: waiting longer will not produce a match (the scroll step takes over).
    steady = next.count > 0 && next.count === last.count ? steady + 1 : 0
    last = next
    if (steady >= 4) break
  }
  return last
}

export interface CustomSelectResult {
  text: string
  extra: Record<string, unknown>
}

/**
 * Selects `text` in the custom dropdown `ref`. Returns undefined when the element is a native <select> (the caller then runs
 * its own path). Throws CdpToolError: invalid_args (not a dropdown / disabled), element_not_found (no such option),
 * element_not_interactable (the options never appeared).
 */
export async function selectCustom(
  page: PageSession,
  ref: string,
  text: string,
  gate: WriteGate,
  describe: (ref: string) => string,
): Promise<CustomSelectResult | undefined> {
  const target = await page.observer.resolveRef(ref)
  const info = (await callOnElement(target.session, target.backendNodeId, INSPECT_FN)) as ComboInfo
  if (info.tag === 'select') return undefined
  info.widget = await DomProbe.for(target.session).isDropdownTrigger({ backendNodeId: target.backendNodeId })
  const dropdown = info.role === 'combobox' || info.role === 'listbox' || info.popup || info.hasDatalist || info.widget
  if (!dropdown) {
    // EXEC5a 1: a date ("2027-03-05", "5 March 2027") aimed at a plain field or button that opens a date picker: walk the picker (bounded), type the date when it cannot be walked
    const date = parseDate(text)
    if (date && !info.disabled && (info.tag === 'input' || info.tag === 'button' || info.role === 'button')) return await selectDate(page, ref, text, date, target, info, gate, describe)
    throw new CdpToolError(
      'invalid_args',
      'select works on <select> elements and on ARIA comboboxes / listboxes. For other widgets click the control, then click the option.',
    )
  }
  if (info.disabled) throw new CdpToolError('element_not_interactable', 'The dropdown is disabled.')
  const resolved: ResolvedInputTarget = { session: target.session, backendNodeId: target.backendNodeId }

  if (info.hasDatalist && info.role !== 'listbox') {
    const value = (await callOnElement(target.session, target.backendNodeId, SET_FROM_DATALIST_FN, [text])) as string | null
    if (value === null) {
      throw new CdpToolError('invalid_args', 'More than one suggestion matches; use the full suggestion text.')
    }
    gate('check')
    const out = await page.input.fill(ref, value === '' ? text : value, { gate })
    return {
      text: `Entered ${describe(ref)} from its suggestions (${out.actualLength} characters${out.verified ? ', verified' : ''}).`,
      extra: { verified: out.verified, via: 'datalist' },
    }
  }

  gate('check')
  // EXEC5a 1: the new elements the page shows from now on are watched, for lists that carry no listbox role (select2, Kendo, jQuery UI, hand-made menus) and for cascades
  const watch = await ListWatch.begin(target.session, { backendNodeId: target.backendNodeId })
  try {
    return await chooseFromCombobox({ page, ref, text, gate, describe, target, info, resolved, watch })
  } finally {
    watch?.dispose()
  }
}

interface ComboRun {
  page: PageSession
  ref: string
  text: string
  gate: WriteGate
  describe: (ref: string) => string
  target: { session: import('../cdp/protocol').ProtocolApi; backendNodeId: number }
  info: ComboInfo
  resolved: ResolvedInputTarget
  watch: ListWatch | undefined
}

/** The watched pick is verified like the aria pick: the control shows the label, or closed. */
async function verifyShown(c: ComboRun, label: string, isListbox: boolean): Promise<boolean> {
  try {
    const v = (await callOnElement(c.target.session, c.target.backendNodeId, VERIFY_FN, [label])) as { showsLabel: boolean; closed: boolean }
    return Boolean(v?.showsLabel) || (Boolean(v?.closed) && !isListbox)
  } catch {
    return false
  }
}

/** A date aimed at a field or button: open its picker, walk it, or type the date (EXEC5a 1; Skyvern handler.py 14049-14295). */
async function selectDate(page: PageSession, ref: string, text: string, date: YMD, target: ComboRun['target'], info: ComboInfo, gate: WriteGate, describe: (ref: string) => string): Promise<CustomSelectResult> {
  const resolved: ResolvedInputTarget = { session: target.session, backendNodeId: target.backendNodeId }
  const watch = await ListWatch.begin(target.session, { backendNodeId: target.backendNodeId })
  const typeInto = info.tag === 'input' && info.editable && !info.readonly ? { ref, text } : undefined
  try {
    gate('check')
    await page.input.clickResolved(resolved, { gate })
    if (watch) {
      await watch.readStable(LIST_WAIT_MS_DATE, () => true)
      const walked = await walkDatePicker({ page, session: target.session, watch, target: date, gate, typeInto })
      return {
        text: walked.how === 'picked' ? `Picked the date in the date picker of ${describe(ref)} (${walked.steps} month${walked.steps === 1 ? '' : 's'} moved).` : `The date picker could not be walked, so the date was typed into ${describe(ref)} directly.`,
        extra: { via: walked.how === 'picked' ? 'date-picker' : 'typed-date', steps: walked.steps },
      }
    }
    if (typeInto) {
      await page.input.fill(ref, text, { gate })
      return { text: `Typed the date into ${describe(ref)} directly.`, extra: { via: 'typed-date' } }
    }
    throw new CdpToolError('invalid_args', 'No date picker could be watched on that control. Click it and pick the day by its ref.')
  } catch (error) {
    await closeOpenList(page, ref, gate)
    throw error
  } finally {
    watch?.dispose()
  }
}

async function chooseFromCombobox(c: ComboRun): Promise<CustomSelectResult> {
  const { page, ref, text, gate, describe, target, info, resolved, watch } = c
  const levels = cascadeLevels(text)
  if (levels.length > 1) return await cascadeSelect(c, levels)
  const isListbox = info.role === 'listbox'
  let found = await find(resolved, text)
  let opened = false

  // 2. Open it. aria-expanded=false says it is closed even when another listbox on the page already shows options.
  const needOpen = !isListbox && (info.expandedAttr ? !info.expanded : found.count === 0)
  if (needOpen) {
    opened = true
    await page.input.clickResolved(resolved, { gate })
    found = await pollFor(resolved, text, OPEN_WAIT_MS, gate, (f) => f.matches > 0)
    if (found.count === 0 && info.editable) {
      // Some comboboxes open on the arrow key, not on the click.
      await page.input.press('ArrowDown', ref, { gate }).catch(() => undefined)
      found = await pollFor(resolved, text, 600, gate, (f) => f.count > 0)
    }
  }

  // 3. Autocomplete: an editable combobox that has no match yet fills its list as the text is typed. EXEC5a 2: the text first, then shorter forms of it (tools/autocomplete.ts,
  // Skyvern handler.py 13607-13800), each read for a unique suggestion; the old value is kept ONLY to be put back when nothing matched
  let oldValue: string | undefined
  let typedForm: string | undefined
  if (found.matches === 0 && info.editable && !isListbox && !info.readonly) {
    oldValue = await readFieldValue(target.session, target.backendNodeId)
    const ladderEnds = Date.now() + AUTOCOMPLETE_LADDER_MS
    for (const candidate of tweakLadder(text)) {
      gate('check')
      await page.input.fill(ref, candidate, { gate })
      typedForm = candidate
      found = await pollFor(resolved, candidate, TYPE_WAIT_MS, gate, (f) => f.matches > 0)
      if (found.matches > 0 || Date.now() >= ladderEnds) break
    }
  }

  // 4. Virtualized / long list: scroll it until the option renders.
  const scrollDeadline = Date.now() + LIST_SCROLL_BUDGET_MS
  for (let step = 0; step < MAX_LIST_SCROLLS && found.matches === 0 && found.count > 0 && Date.now() < scrollDeadline; step++) {
    gate('check')
    const moved = (await callOnElement(target.session, target.backendNodeId, SCROLL_LIST_FN)) as { moved: boolean }
    if (!moved?.moved) break
    await delay(40)
    found = await find(resolved, text)
  }

  // A failure leaves the page as the step found it: a list the step opened is closed again (Skyvern handler.py 11573-11583), so the next step does not start under an open menu.
  const putBack = async (): Promise<boolean> => {
    // what the field held before is typed back (an autocomplete that found nothing must not keep half a place name)
    if (typedForm === undefined || oldValue === undefined) return false
    try {
      gate('check')
      await page.input.fill(ref, oldValue, { gate })
      return true
    } catch {
      return false
    }
  }
  const fail = async (error: CdpToolError): Promise<never> => {
    if (opened) await closeOpenList(page, ref, gate)
    if (typedForm !== undefined) error.message += (await putBack()) ? ' The field was put back to what it held before.' : ' The field could not be put back: check what it holds.'
    throw error
  }
  if (found.count === 0) {
    // EXEC5a 1: no aria listbox showed: the list may carry no role at all (select2, Kendo, jQuery UI, hand-made menus): choose from the elements that appeared
    if (watch) {
      try {
        const pick = await selectFromWatched({ page, session: target.session, watch, text, gate, allowOther: true })
        const verified = await verifyShown(c, pick.label, isListbox)
        return {
          text: `Selected "${pick.label}" in ${describe(ref)}${pick.usedOther ? ` (no option matches "${text.slice(0, 60)}": the list's "Other" row was chosen, check that this is right)` : ''}${verified ? '' : ' (the control may not show it yet: check with a snapshot)'}.`,
          extra: { verified, via: 'watched-list', match: pick.kind, ...(pick.usedOther ? { usedOther: true } : {}) },
        }
      } catch (error) {
        if (error instanceof CdpToolError) return await fail(error)
        throw error
      }
    }
    return await fail(
      new CdpToolError(
        'element_not_interactable',
        'The dropdown did not show any options. Take a snapshot to see its current state.',
        true,
      ),
    )
  }
  let usedOther = false
  if (found.matches === 0 && found.other >= 0) {
    // the text is not in the list at all and the list has exactly one "Other / None of the above" row (Skyvern custom-select.j2): that row, and the result says so
    found = { ...found, matches: 1, index: found.other }
    usedOther = true
  }
  if (found.matches === 0) {
    return await fail(
      new CdpToolError(
        'element_not_found',
        `No option matches "${text.slice(0, 80)}". The list is closed: click the control again (the result lists its options) and choose one of them.`,
      ),
    )
  }
  if (found.matches > 1) {
    return await fail(
      new CdpToolError(
        'invalid_args',
        `More than one option matches "${text.slice(0, 80)}". The list is closed: click the control again (the result lists its options) and use the full option name.`,
      ),
    )
  }

  // 5. Pick it with a trusted, hit-tested click.
  const picked = await target.session.Runtime.callFunctionOn({
    functionDeclaration: PICK_FN,
    objectId: await resolveObjectId(target.session, target.backendNodeId),
    arguments: [{ value: found.index }],
    returnByValue: false,
  })
  const optionObjectId = picked?.result?.objectId as string | undefined
  if (!optionObjectId) {
    throw new CdpToolError('stale_ref', 'The option disappeared before it could be clicked. Take a snapshot and try again.')
  }
  const described = await target.session.DOM.describeNode({ objectId: optionObjectId })
  const optionNode = described?.node?.backendNodeId as number | undefined
  if (!optionNode) throw new CdpToolError('stale_ref', 'The option could not be resolved. Take a snapshot and try again.')
  // The approval (and the policy verdict) was for "select in this combobox", not for whatever the page put in its list. An option
  // that is, or wraps, a link or a submit button navigates / submits when clicked: that click needs its own facts, so it is refused
  // here and the model clicks it by ref like any other control.
  const risk = (await callOnElement(target.session, optionNode, OPTION_RISK_FN).catch(() => undefined)) as { link?: boolean; submit?: boolean } | undefined
  if (!risk) throw new CdpToolError('stale_ref', 'The option could not be checked before clicking it. Take a snapshot and try again.')
  if (risk.link || risk.submit) {
    throw new CdpToolError(
      'invalid_args',
      'The matching option is a link or a submit button, not a plain list option, so select does not click it. Take a snapshot and click it by its ref, so the click is checked like any other.',
    )
  }
  // The element the page-side picker returned is page-script output (it runs in the page's own world and can be tampered with):
  // confirm from the browser's own DOM (CDP DOM.describeNode, which page scripts cannot intercept) that it really is an <option> or
  // carries an option-like role before a trusted click goes to it. (Not the accessibility tree: a row a virtualized list has just
  // rendered is still reported as role "none" there.)
  const nodeName = typeof described?.node?.nodeName === 'string' ? described.node.nodeName.toLowerCase() : ''
  if (nodeName) {
    const attrs = (described?.node?.attributes as string[] | undefined) ?? []
    let roleAttr = ''
    for (let i = 0; i + 1 < attrs.length; i += 2) if (String(attrs[i]).toLowerCase() === 'role') roleAttr = String(attrs[i + 1]).trim().toLowerCase().split(' ')[0] ?? ''
    if (nodeName !== 'option' && !/^(option|menuitem|menuitemradio|menuitemcheckbox|treeitem|listitem)$/.test(roleAttr)) {
      throw new CdpToolError('stale_ref', 'The element picked from the list is not a list option any more. Take a snapshot and try again.')
    }
  }
  const labelRes = await target.session.Runtime.callFunctionOn({
    functionDeclaration: LABEL_FN,
    objectId: optionObjectId,
    returnByValue: true,
  })
  const label = String(labelRes?.result?.value ?? text)
  await page.input.clickResolved({ session: target.session, backendNodeId: optionNode }, { gate })
  await delay(80)
  if (typedForm !== undefined) {
    // EXEC5a 2 (Skyvern _press_autocomplete_commit_tab / _autocomplete_left_field_empty): Tab commits the suggestion; a field that is EMPTY afterwards had its value rejected: put the old one back and say so
    await page.input.press('Tab', ref, { gate }).catch(() => undefined)
    await delay(120)
    if (await fieldIsEmpty(target.session, target.backendNodeId)) {
      const back = await putBack()
      throw new CdpToolError('element_not_found', `The suggestion was clicked but the field was left empty (the page did not keep it). ${back ? 'The field was put back to what it held before.' : 'The field could not be put back: check what it holds.'} Try a fuller or different text.`)
    }
  }

  let verified = false
  try {
    const v = (await callOnElement(target.session, target.backendNodeId, VERIFY_FN, [label])) as { showsLabel: boolean; closed: boolean }
    verified = Boolean(v?.showsLabel) || (Boolean(v?.closed) && !isListbox)
  } catch {
    verified = false
  }
  return {
    text: `Selected "${label}" in ${describe(ref)}${typedForm !== undefined && typedForm !== text ? ' (a shortened form of the text was typed to find the suggestion: check it is the right one)' : ''}${usedOther ? ` (no option matches "${text.slice(0, 60)}": the list's "Other" row was chosen, check that this is right)` : ''}${verified ? '' : ' (the control may not show it yet: check with a snapshot)'}.`,
    extra: { verified, via: 'combobox', ...(usedOther ? { usedOther: true } : {}) },
  }
}

const LIST_WAIT_MS_DATE = 800
/** The whole ladder of autocomplete values may take this long (Skyvern: AUTO_COMPLETION_LADDER_BUDGET_SECONDS, shortened). */
const AUTOCOMPLETE_LADDER_MS = 10_000

/** "A > B > C": each level is picked from the list that appeared after the previous pick (3 levels in the originals; MAX_CASCADE_LEVELS here). */
async function cascadeSelect(c: ComboRun, levels: string[]): Promise<CustomSelectResult> {
  const { page, ref, gate, describe, target, info, resolved, watch } = c
  if (!watch) throw new CdpToolError('invalid_args', 'A path with ">" needs the page to be watched, and it could not be. Click the control and then each option.')
  const isListbox = info.role === 'listbox'
  const open = !isListbox && !(info.expandedAttr && info.expanded)
  let opened = false
  try {
    if (open) {
      opened = true
      await page.input.clickResolved(resolved, { gate })
    }
    const picked: string[] = []
    for (const [i, level] of levels.entries()) {
      const pick = await selectFromWatched({ page, session: target.session, watch, text: level, gate, allowOther: false })
      picked.push(pick.label)
      if (i < levels.length - 1) {
        await watch.reset()
        await delay(LEVEL_WAIT_MS) // the animation between levels
      }
    }
    await delay(80)
    const verified = await verifyShown(c, picked[picked.length - 1] ?? '', isListbox)
    return {
      text: `Selected ${picked.map((p) => `"${p}"`).join(' > ')} in ${describe(ref)}${verified ? '' : ' (the control may not show it yet: check with a snapshot)'}.`,
      extra: { verified, via: 'cascade', levels: picked.length },
    }
  } catch (error) {
    if (opened) await closeOpenList(page, ref, gate)
    throw error
  }
}
