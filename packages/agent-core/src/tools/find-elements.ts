// SPDX-License-Identifier: AGPL-3.0-only
// BU6: `find_elements`: count and list the elements of the page that match a CSS selector, with chosen attributes and trimmed text. Read-only, the same policy class and gate as `read`
// (facts.kind 'read': the dispatcher envelopes and masks the text exactly like a read). The model sends a selector and attribute NAMES as data; the code that runs in the page is fixed.
//
// PORTED from browser-use 0.13.14 (https://github.com/browser-use/browser-use, MIT, Copyright 2024 Gregor Zunic): browser_use/tools/service.py
//   278-319  `_FIND_ELEMENTS_JS_BODY` (querySelectorAll, total, limited list, tag, text cut, attributes with the resolved src / href, children count),
//   342-355  `_build_find_elements_js` (parameters injected as JSON data),
//   384-422  `_format_find_results` (the text the model gets: "Found N elements matching ...", one line per element, "Showing M of N"),
//   1344-1377 the action (invalid selector = a clear error, no match = a plain message, not an error).
// Acira changes: (1) form fields: an element that is a password / card / one-time-code field gives nothing but its tag (the same classifier as the snapshot, cdp/target-facts classifyField),
// the `value` of any input / textarea / select and the text of a textarea / select are never returned, and the text of an element never includes what is typed into a field inside it;
// (2) a selector that tests the VALUE of a field (`[value...`, `:autofill`) is refused, so the count cannot be used as an oracle for a hidden value; (3) the selector and the attribute
// names are validated (length, shape) before anything runs; (4) the text goes through the host's secret scrubber like every read.

import { z } from 'zod'
import { classifyField } from '../cdp/target-facts'
import type { AciraTool } from '../contracts'
import { scrubFor } from './secrets'
import { LINK_BESIDE_JS, linkTail } from './link-beside' // IDLINK1
import { baseFacts, err, ok, requirePage, requireTab, toToolErr } from './common'

export const FIND_SELECTOR_MAX = 300
export const FIND_LIMIT_DEFAULT = 20
export const FIND_LIMIT_MAX = 100
const TEXT_MAX = 160
const ATTR_MAX = 300

const schema = z
  .object({
    tab: z.string().optional().describe('Tab id from the tabs tool. Optional when the task has exactly one tab.'),
    selector: z.string().min(1).max(FIND_SELECTOR_MAX).describe('A CSS selector, e.g. "table.results tr", "a.product", "ul.list > li".'),
    attributes: z
      .array(z.string().regex(/^[A-Za-z_:][-A-Za-z0-9_:.]{0,39}$/))
      .max(8)
      .optional()
      .describe('Attribute names to return for each match, e.g. ["href", "data-id"]. href and src come back as full addresses.'),
    limit: z.number().int().min(1).max(FIND_LIMIT_MAX).optional().describe(`How many matches to list (default ${FIND_LIMIT_DEFAULT}, at most ${FIND_LIMIT_MAX}). The count is always the full count.`),
  })
  .strict()

/** A selector that looks at the VALUE of a field would let the count tell a hidden value apart: refused. */
const VALUE_PROBE = /\[\s*value\b|:-?(?:webkit-)?autofill|:placeholder-shown|:user-valid|:user-invalid/i

/**
 * The code that runs in the page. FIXED text: the selector, the attribute names and the limit are JSON values placed in front of it, never part of it.
 * Returns {error} for an invalid selector, else {total, items}; `field` is filled for every form control so that the Node side decides what may be shown.
 */
const FIND_BODY = `${LINK_BESIDE_JS}
var els;
try { els = document.querySelectorAll(SEL); } catch (e) { return {error: String(e && e.message || e).slice(0, 160)}; }
var total = els.length, n = Math.min(total, LIMIT), items = [];
function attr(el, k) { try { return el.getAttribute(k) || ''; } catch (e) { return ''; } }
function textOf(el) {
  try {
    var t = el.tagName;
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || t === 'SCRIPT' || t === 'STYLE') return '';
    var c = el.cloneNode(true);
    var rm = c.querySelectorAll('script,style,noscript,template,textarea,select,input');
    for (var k = 0; k < rm.length; k++) rm[k].remove();
    return (c.textContent || '').replace(/\\s+/g, ' ').trim();
  } catch (e) { return ''; }
}
for (var i = 0; i < n; i++) {
  var el = els[i];
  var tag = (el.tagName || '').toLowerCase();
  var role = attr(el, 'role');
  var isField = tag === 'input' || tag === 'textarea' || tag === 'select' || !!el.isContentEditable || role === 'textbox' || role === 'combobox' || role === 'spinbutton';
  var item = {i: i, tag: tag, children: el.children ? el.children.length : 0};
  if (isField) {
    var labels = '';
    try { if (el.labels && el.labels.length) labels = Array.prototype.map.call(el.labels, function (l) { return l.innerText || l.textContent || ''; }).join(' '); } catch (e) {}
    item.field = {tag: tag, type: (attr(el, 'type') || (typeof el.type === 'string' ? el.type : '')).toLowerCase(), autocomplete: attr(el, 'autocomplete').toLowerCase(), id: attr(el, 'id'), name: attr(el, 'name'),
      placeholder: attr(el, 'placeholder'), ariaLabel: attr(el, 'aria-label'), labelsText: labels.split(/\\s+/).join(' ').trim().slice(0, 200), roleAttr: role, isEditable: !!el.isContentEditable};
  }
  item.text = textOf(el).slice(0, TEXT_MAX);
  item.attrs = {};
  for (var j = 0; j < ATTRS.length; j++) {
    var name = ATTRS[j], val;
    if ((name === 'src' || name === 'href') && typeof el[name] === 'string' && el[name] !== '') val = el[name];
    else val = el.getAttribute(name);
    if (val !== null && val !== undefined) item.attrs[name] = String(val).slice(0, ATTR_MAX);
  }
  if (!isField) { var lk = acLinkBeside(el); if (lk) item.link = lk; } // IDLINK1: the address of the link this match is, is inside, or holds
  items.push(item);
}
return {total: total, items: items};
`

/** The expression for one query: the parameters as JSON data, then the fixed body. Exported for tests. */
export function findExpression(selector: string, attributes: readonly string[], limit: number): string {
  return `(function(){var SEL=${JSON.stringify(selector)};var ATTRS=${JSON.stringify(attributes)};var LIMIT=${JSON.stringify(limit)};var TEXT_MAX=${TEXT_MAX};var ATTR_MAX=${ATTR_MAX};${FIND_BODY}})()`
}

interface FieldInfo {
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
}
interface RawItem {
  i: number
  tag: string
  children: number
  text: string
  attrs: Record<string, string>
  /** IDLINK1: the visible http(s) address of the link this element is, is inside of, or holds (page side) */
  link?: string
  field?: FieldInfo
}
interface RawResult {
  error?: string
  total?: number
  items?: RawItem[]
}

const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}...` : t
}

/** What the model is shown for one match. A hidden field is its tag and nothing else. */
export function formatFound(selector: string, data: RawResult): string {
  const total = data.total ?? 0
  const items = data.items ?? []
  if (total === 0) return `No elements found matching "${selector}".`
  const lines = [`Found ${total} element${total === 1 ? '' : 's'} matching "${selector}":`, '']
  const linkAt = new Map<string, string>() // IDLINK1: where each address was first printed in this result
  for (const it of items) {
    const f = it.field
    const hidden = f ? (() => {
      const c = classifyField(f)
      return c.isCredentialField || c.isPaymentField || c.isOtpField
    })() : false
    if (hidden) {
      lines.push(`[${it.i}] <${it.tag}> [hidden: a password, card or code field; its value is never shown]`)
      continue
    }
    const parts = [`[${it.i}] <${it.tag}>`]
    const text = f ? '' : oneLine(it.text, 120)
    if (text) parts.push(`"${text}"`)
    const attrs = Object.entries(it.attrs).filter(([k]) => !(f && k.toLowerCase() === 'value'))
    if (attrs.length) parts.push(`{${attrs.map(([k, v]) => `${k}="${v}"`).join(', ')}}`)
    const omitted = f && Object.keys(it.attrs).some((k) => k.toLowerCase() === 'value')
    if (it.link && !f) {
      const first = linkAt.get(it.link)
      if (Object.values(it.attrs).includes(it.link)) linkAt.set(it.link, linkAt.get(it.link) ?? `[${it.i}]`) // already printed in full as an attribute
      else {
        if (first === undefined) linkAt.set(it.link, `[${it.i}]`)
        parts.push(linkTail(it.link, first).trim())
      }
    }
    parts.push(`(${it.children} children)`)
    if (omitted) parts.push('[the value of a form field is not shown]')
    lines.push(parts.join(' '))
  }
  if (items.length < total) lines.push('', `Showing ${items.length} of ${total} total elements. Raise limit to see more.`)
  return lines.join('\n')
}

export const findElementsTool: AciraTool<z.infer<typeof schema>> = {
  name: 'find_elements',
  description:
    'Count and list the elements that match a CSS selector, with chosen attributes and short text: use it to count rows, check that a list is complete, or read one attribute (href, data-id) of many elements. Read-only; values of form fields are never returned.',
  inputSchema: schema,
  effect: 'read',
  async facts(ctx, args) {
    const tab = await requireTab(ctx, args.tab)
    return baseFacts('find_elements', 'read', 'read', tab)
  },
  async run(ctx, args) {
    if (VALUE_PROBE.test(args.selector)) {
      return err('invalid_args', 'find_elements: a selector may not test the value of a field ([value...], :autofill). Values of form fields are never shown; select the elements and read their attributes instead.')
    }
    try {
      const { tab, page } = await requirePage(ctx, args.tab)
      const limit = args.limit ?? FIND_LIMIT_DEFAULT
      const result = await page.api.Runtime.evaluate({ expression: findExpression(args.selector, args.attributes ?? [], limit), returnByValue: true })
      if (result.exceptionDetails) return err('invalid_args', `find_elements: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`, 'not_sent')
      const data = result.result?.value as RawResult | undefined
      if (!data || typeof data !== 'object') return err('internal', 'find_elements: the page returned no result.', 'not_sent', true)
      if (data.error) return err('invalid_args', `find_elements: invalid CSS selector (${data.error}).`, 'not_sent')
      const text = scrubFor(ctx.host, formatFound(args.selector, data))
      return ok({ text, tab: tab.tabId, ...(tab.title ? { title: tab.title } : {}), count: data.total ?? 0 })
    } catch (error) {
      return toToolErr(error, { effect: 'read' })
    }
  },
}
