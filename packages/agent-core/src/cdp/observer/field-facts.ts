// SPDX-License-Identifier: AGPL-3.0-only
// BU2 (R101): what each form control ACCEPTS, printed on its line of the page view so a model does not guess a date format or type letters into a number field.
//
// Ported from browser-use 0.13 (MIT, Copyright (c) 2024 Gregor Zunic, https://github.com/browser-use/browser-use):
//   browser_use/dom/views.py            lines 18-82     the list of attributes shown (type, placeholder, pattern, min, max, minlength, maxlength, step, accept, multiple, inputmode,
//                                                       autocomplete, aria-autocomplete, list, data-mask, data-inputmask, format ...): the subset that tells what a field ACCEPTS is kept;
//                                                       id / name / title / role / aria-* state are left to the accessibility tree this product already prints
//   browser_use/dom/serializer/serializer.py lines 1203-1406 _build_attributes_string: the date / time `format` hint (1218-1255), the datepicker rules for text inputs (1259-1292),
//                                                       the de-duplication of equal values longer than 5 characters (1346-1365), a placeholder equal to the control's own text is dropped
//                                                       (1389-1392), `required=false` is dropped (1380-1383), every value is cut at 100 characters (1398, utils.py cap_text_length)
// Changed (REBUILT where stated):
//   * the original reads attributes from its own DOM tree; here ONE page read per document (a fixed script of ours) returns the raw attributes and Node-side code does the rest;
//   * SECRETS (ours, not theirs): a password / one-time-code / card / CVV field prints its KIND and STATE only (never a value, placeholder, pattern, length, range or autocomplete token). The test
//     is the same classifier that fills TargetFacts (target-facts.ts classifyField), the one findSensitiveValueNodes uses for the value masking;
//   * `type=text` and the types a role already says (checkbox, radio) are not printed (size); the original prints `type=text`;
//   * the original's invented `placeholder=123-456-7890` for a telephone field is NOT ported: it states a format the page never gave;
//   * this file never reads a field's value.
import type { ProtocolApi } from '../protocol'
import { classifyField, type RawElementInfo } from '../target-facts'

/** One control's facts, in print order. */
export type FieldFacts = Array<[key: string, value: string]>

export interface RawFieldFacts {
  tag: string
  type: string
  autocomplete: string
  id: string
  name: string
  placeholder: string
  ariaLabel: string
  labelsText: string
  roleAttr: string
  isEditable: boolean
  pattern: string
  min: string
  max: string
  step: string
  minlength: string
  maxlength: string
  accept: string
  inputmode: string
  ariaAutocomplete: string
  list: string
  dataMask: string
  dataInputmask: string
  dataDateFormat: string
  hasDatepickerAttr: boolean
  classAttr: string
  uibFormat: string
  multiple: boolean
  readOnly: boolean
  /** the CURRENT value, sent by the page only for a range slider and a colour field (their AX node carries none); never for any other control */
  value?: string
  /** <select>: number of options; undefined for everything else */
  options?: number
}

const MAX_VALUE_CHARS = 100
/** attributes the original never removes as duplicates of another one (serializer.py 1354) */
const PROTECTED = new Set(['format', 'placeholder', 'value'])

/** serializer.py 1232-1238 */
export const TEMPORAL_FORMAT_HINT: Readonly<Record<string, string>> = {
  date: 'YYYY-MM-DD',
  time: 'HH:MM',
  'datetime-local': 'YYYY-MM-DDTHH:MM',
  month: 'YYYY-MM',
  week: 'YYYY-W##',
}

/** What kind of secret field this is, or undefined. Same test as the value masking (field-redact.ts). */
export function secretKind(raw: RawFieldFacts): 'password' | 'one-time-code' | 'card' | undefined {
  const cls = classifyField(raw as Pick<RawElementInfo, 'tag' | 'type' | 'autocomplete' | 'id' | 'name' | 'placeholder' | 'ariaLabel' | 'labelsText' | 'roleAttr' | 'isEditable'>)
  if (cls.isOtpField) return 'one-time-code'
  if (cls.isPaymentField) return 'card'
  if (cls.isCredentialField) return 'password'
  return undefined
}

const SECRET_INPUT_TYPES = new Set(['password'])

/** The facts of one control, in print order. Empty when there is nothing worth saying. */
export function fieldFactPairs(raw: RawFieldFacts): FieldFacts {
  const out: FieldFacts = []
  const kind = secretKind(raw)
  if (kind !== undefined || SECRET_INPUT_TYPES.has(raw.type)) {
    // a secret field: its kind and state, nothing else (a pattern, a length or a placeholder of a card / password field says too much)
    out.push(['kind', kind ?? 'password'])
    if (raw.readOnly) out.push(['readonly', 'true'])
    return out
  }
  const isInput = raw.tag === 'input'
  const add = (key: string, value: string | undefined): void => {
    const v = (value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    if (v !== '') out.push([key, v])
  }

  // type (views.py 21): printed for an <input> unless the role or the default already says it
  const type = raw.type
  if (isInput && type !== '' && type !== 'text' && type !== 'checkbox' && type !== 'radio' && type !== 'submit' && type !== 'button' && type !== 'reset' && type !== 'image') add('type', type)

  // date / time format hint (serializer.py 1226-1241): the string the field expects
  if (isInput && TEMPORAL_FORMAT_HINT[type]) add('format', TEMPORAL_FORMAT_HINT[type])
  else if (isInput && (type === 'text' || type === '')) {
    // datepickers on a plain text input (serializer.py 1259-1292); the uib attribute wins, then the class names, then data-datepicker
    const cls = raw.classAttr.toLowerCase()
    if (raw.uibFormat !== '') add('format', raw.uibFormat)
    else if (['datepicker', 'datetimepicker', 'daterangepicker'].some((w) => cls.includes(w)) || raw.hasDatepickerAttr) add('format', raw.dataDateFormat || 'mm/dd/yyyy')
  }

  add('placeholder', raw.placeholder)
  add('pattern', raw.pattern)
  add('min', raw.min)
  add('max', raw.max)
  add('minlength', raw.minlength)
  add('maxlength', raw.maxlength)
  add('step', raw.step)
  add('accept', raw.accept)
  if (raw.multiple && (isInput || raw.tag === 'select')) add('multiple', 'true')
  add('inputmode', raw.inputmode)
  const ac = raw.autocomplete.trim()
  if (ac !== '' && ac !== 'on' && ac !== 'off') add('autocomplete', ac)
  add('aria-autocomplete', raw.ariaAutocomplete)
  add('list', raw.list)
  add('data-mask', raw.dataMask)
  add('data-inputmask', raw.dataInputmask)
  if (raw.readOnly) add('readonly', 'true')
  if (raw.options !== undefined) add('options', String(raw.options))
  if (raw.value !== undefined && (type === 'range' || type === 'color')) add('value', raw.value)

  // the original's de-duplication: a value longer than 5 characters equal to an earlier one is dropped (not for the protected ones)
  const seen = new Set<string>()
  return out.filter(([key, value]) => {
    if (value.length > 5) {
      if (seen.has(value) && !PROTECTED.has(key)) return false
      seen.add(value)
    }
    return true
  })
}

const BARE_VALUE = /^[\w.:+/#@%-]+$/

/** Page text sits on a line that also carries "[ref=eN]" markers: a page cannot print a fake one. */
const neutraliseMarker = (s: string): string => s.replace(/\[\s*ref\s*=/gi, '[ ref=')

/**
 * `(type=tel pattern="[0-9]{3}" maxlength=8)` for the end of a control's outline line, or ''. `name` is the control's own text: a placeholder equal to it is dropped
 * (serializer.py 1389-1392). Every value is cut at 100 characters (1398).
 */
export function formatFieldFacts(pairs: FieldFacts | undefined, name = ''): string {
  if (!pairs || pairs.length === 0) return ''
  const own = name.trim().toLowerCase()
  const parts: string[] = []
  for (const [key, rawValue] of pairs) {
    if (key === 'placeholder' && own !== '' && rawValue.trim().toLowerCase() === own) continue
    const value = rawValue.length > MAX_VALUE_CHARS ? `${rawValue.slice(0, MAX_VALUE_CHARS)}...` : rawValue
    parts.push(BARE_VALUE.test(value) ? `${key}=${value}` : `${key}=${neutraliseMarker(JSON.stringify(value))}`)
  }
  return parts.length ? ` (${parts.join(' ')})` : ''
}

// ------------------------------------------------------------------------------------------------------------------ page side

const GROUP = 'acira-fieldfacts'
const MAX_SCANNED = 150
const MAX_WITH_FACTS = 80
const BUDGET_MS = 60

/** Fixed code of ours. Reads attributes only (never a value). Returns { els, raw } in the same order. */
const FACTS_EXPR = `(function(){
  var els=[],raw=[],t0=Date.now();
  function a(el,n){return (el.getAttribute&&el.getAttribute(n))||''}
  try{
    var list=document.querySelectorAll('input,textarea,select,[role=slider],[role=spinbutton],[contenteditable=""],[contenteditable=true]');
    for(var i=0;i<list.length&&els.length<${MAX_SCANNED}&&Date.now()-t0<${BUDGET_MS};i++){
      var el=list[i],tag=(el.tagName||'').toLowerCase();
      var type=(a(el,'type')||(typeof el.type==='string'&&tag==='input'?el.type:'')).toLowerCase();
      if(tag==='input'&&(type==='hidden'))continue;
      var labels='';
      try{if(el.labels&&el.labels.length)labels=Array.prototype.map.call(el.labels,function(l){return l.innerText||l.textContent||''}).join(' ')}catch(e){}
      var lb=a(el,'aria-labelledby');
      if(lb){var d=el.ownerDocument;lb.split(' ').forEach(function(id){var n=id&&d.getElementById(id);if(n)labels+=' '+(n.innerText||n.textContent||'')})}
      var custom=tag!=='input'&&tag!=='textarea'&&tag!=='select';
      var uib='';if(el.hasAttribute&&el.hasAttribute('uib-datepicker-popup'))uib=a(el,'uib-datepicker-popup');
      els.push(el);
      raw.push({tag:tag,type:type,autocomplete:a(el,'autocomplete').toLowerCase(),id:a(el,'id'),name:a(el,'name'),placeholder:a(el,'placeholder'),ariaLabel:a(el,'aria-label'),
        labelsText:labels.split(/\\s+/).join(' ').trim().slice(0,200),roleAttr:a(el,'role'),isEditable:!!el.isContentEditable,
        pattern:a(el,'pattern'),min:a(el,'min')||(custom?a(el,'aria-valuemin'):''),max:a(el,'max')||(custom?a(el,'aria-valuemax'):''),step:a(el,'step'),
        minlength:a(el,'minlength'),maxlength:a(el,'maxlength'),accept:a(el,'accept'),inputmode:a(el,'inputmode'),ariaAutocomplete:a(el,'aria-autocomplete'),list:a(el,'list'),
        dataMask:a(el,'data-mask'),dataInputmask:a(el,'data-inputmask'),dataDateFormat:a(el,'data-date-format'),hasDatepickerAttr:!!(el.hasAttribute&&el.hasAttribute('data-datepicker')),
        classAttr:a(el,'class'),uibFormat:uib,multiple:!!el.multiple,readOnly:!!el.readOnly||a(el,'aria-readonly')==='true',
        options:tag==='select'&&el.options?el.options.length:undefined,value:(type==='range'||type==='color')?String(el.value):undefined});
    }
  }catch(e){}
  return {els:els,raw:raw};
})()`

/**
 * backendNodeId -> facts for the controls of `session`'s main document that have something to say. Never throws: a page that cannot answer shows no facts (as before this existed).
 * Same-process child frames and open shadow roots are not read (the page script sees its own document only).
 */
export async function findFieldFacts(session: ProtocolApi): Promise<Map<number, FieldFacts>> {
  const out = new Map<number, FieldFacts>()
  if (process.env.ACIRA_FIELD_FACTS === '0') return out
  try {
    const holder = await session.Runtime.evaluate({ expression: FACTS_EXPR, objectGroup: GROUP, returnByValue: false })
    const holderId = holder?.result?.objectId as string | undefined
    if (!holderId) return out
    const rawRes = await session.Runtime.callFunctionOn({ objectId: holderId, functionDeclaration: 'function(){return this.raw}', returnByValue: true })
    const raws = (rawRes?.result?.value ?? []) as RawFieldFacts[]
    const wanted: Array<{ index: number; pairs: FieldFacts }> = []
    raws.forEach((raw, index) => {
      const pairs = fieldFactPairs(raw)
      if (pairs.length > 0 && wanted.length < MAX_WITH_FACTS) wanted.push({ index, pairs })
    })
    if (wanted.length === 0) return out
    const elsRes = await session.Runtime.callFunctionOn({ objectId: holderId, functionDeclaration: 'function(){return this.els}', returnByValue: false })
    const arrayId = elsRes?.result?.objectId as string | undefined
    if (!arrayId) return out
    const props = await session.Runtime.getProperties({ objectId: arrayId, ownProperties: true })
    const byIndex = new Map<number, string>()
    for (const p of (props?.result ?? []) as Array<{ name?: string; value?: { objectId?: string } }>) {
      if (/^\d+$/.test(String(p.name)) && p.value?.objectId) byIndex.set(Number(p.name), p.value.objectId)
    }
    await Promise.all(
      wanted.map(async ({ index, pairs }) => {
        const objectId = byIndex.get(index)
        if (!objectId) return
        try {
          const described = await session.DOM.describeNode({ objectId, depth: 0 })
          const id = described?.node?.backendNodeId
          if (typeof id === 'number') out.set(id, pairs)
        } catch {
          // this control shows no facts
        }
      }),
    )
  } catch {
    // no facts
  } finally {
    try {
      void session.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => undefined)
    } catch {
      // a session without that call
    }
  }
  return out
}
