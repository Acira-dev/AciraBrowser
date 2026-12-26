// SPDX-License-Identifier: AGPL-3.0-or-later
// The adapter between our tools and the vendored page script (vendor/skyvern-dom, Skyvern, AGPL-3.0: see its README and PATCH.md).
//
// The vendored script is placed unchanged (apart from its listed patch) and runs in an ISOLATED WORLD of the page (Page.createIsolatedWorld): its globals, its mutation observer and its
// registry of element ids are invisible to the page, and with `_acira.noStamp` set it writes no attribute into the page. This module is the only place that knows its function names.
// It exposes a fixed list of READ-ONLY operations: the new-element observer after a click (begin / read / pick / reset / scroll / end), the interactable rules over the page, the
// dropdown-trigger test, and the element tree. It never calls a function of the script that clicks, types or scrolls the page; input stays in cdp/input behind the policy gate.
//
// What leaves this module is plain data: option texts and counts (the callers clip, scrub and wrap them as untrusted page text), backend node ids of elements, and a reduced element tree
// in which no input value, no password / card / one-time-code field text and no attribute value except a short allow-list is ever present.

import { DOM_PROBE_INSTALL } from './dom-probe-source'
import type { ProtocolApi } from './protocol'

const WORLD_NAME = 'acira-dom-probe'
const CALL_TIMEOUT_MS = 4_000
const WATCH_GROUP = 'acira-listwatch'

export interface TreeNode {
  /** an id local to this reading (never written into the page) */
  id: string
  tag: string
  /** short visible text (empty for a sensitive field); callers scrub it */
  text: string
  role: string
  /** aria-label, placeholder or name (empty for a sensitive field) */
  label: string
  /** the input type, never a value */
  type: string
  /** the script's interactable rules say a person can act on it */
  interactable: boolean
  /** it is a select / custom dropdown / date picker */
  selectable: boolean
  /** revealed only on hover of a parent */
  hoverOnly: boolean
  children: TreeNode[]
}

export interface TreeReading {
  nodes: TreeNode[]
  /** elements the script counted */
  count: number
  /** the tree was cut at `maxNodes` */
  truncated: boolean
}

function bounded<T>(p: Promise<T>, ms = CALL_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out')), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

type Remote = { exceptionDetails?: { text?: string; exception?: { description?: string } }; result?: { value?: unknown; objectId?: string } }

/** The shapes the script's own detectors call a custom dropdown / date picker trigger (the same list its element objects call `isSelectable`, plus the Kendo value trigger). */
const TRIGGER_SHAPE_FN = `function aciraTriggerShape(el){
  try { return !!(isDropdownButton(el) || isDivComboboxDropdown(el) || isSelect2Dropdown(el) || isSelect2MultiChoice(el) || isReadonlyInputDropdown(el) || isAngularDropdown(el) || isAngularMaterialDatePicker(el) || isDatePickerSelector(el) || isKendoDropdownValueTrigger(el)) } catch (x) { return false }
}`

/** Locates the list a control opened among the NEW elements the script's observer reports (the 100 px rule of Skyvern's `locate_dropdown_menu`, rebuilt here: that part is Python upstream). */
const WATCH_READ_FN = `async function(MAXROWS, DIST){
  var el = this, A = globalThis._acira, st = A.watch || (A.watch = { list: null, opts: [] });
  var cs = function(n){ try { return getComputedStyle(n); } catch (x) { return null; } };
  var tree = []; try { tree = (await getIncrementElements(false))[1] || []; } catch (x) { tree = []; }
  var nodes = [], seen = new Set();
  for (var t = 0; t < tree.length && nodes.length < 40; t++) { var dn = A.byId.get(tree[t].id); if (dn && dn.isConnected && !seen.has(dn)) { seen.add(dn); nodes.push(dn); } }
  var norm = function(s){ return String(s == null ? '' : s).replace(/\\s+/g, ' ').trim(); };
  var visible = function(n){
    if (!n.isConnected) return false;
    var s = cs(n);
    if (s && (s.display === 'none' || s.visibility === 'hidden')) return false;
    var r = n.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  var a = el.getBoundingClientRect();
  var ids = []; ['aria-controls', 'aria-owns'].forEach(function(k){ var v = el.getAttribute(k); if (v) ids = ids.concat(v.split(/\\s+/)); });
  var ROW = '[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=treeitem],option,li,[class*=select2-result],[class*=k-list-item],[class*=dropdown-item],[class*=ui-menu-item],[class*=suggest],[class*=option]';
  var best = null;
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (!visible(n) || n.contains(el) || n === el) continue;
    var b = n.getBoundingClientRect();
    var dx = Math.max(0, Math.max(a.left - b.right, b.left - a.right)), dy = Math.max(0, Math.max(a.top - b.bottom, b.top - a.bottom));
    var linked = !!(n.id && ids.indexOf(n.id) >= 0);
    if (!linked && (dx > DIST || dy > DIST)) continue;
    var all = [].slice.call(n.querySelectorAll(ROW));
    if (n.matches && n.matches(ROW)) all.unshift(n);
    var rows = all.filter(function(r){ return visible(r) && !all.some(function(o){ return o !== r && r.contains(o); }); });
    var cls = (n.className && n.className.toString ? n.className.toString() : '') + ' ' + ((n.getAttribute('role') || ''));
    var picker = /datepicker|calendar|flatpickr|\\brdt|k-calendar|pika-|picker/i.test(cls) || !!n.querySelector('[role=grid],table.ui-datepicker-calendar,.flatpickr-days,.rdtDays');
    var listy = n.matches && n.matches('ul,[role=listbox],[role=menu]') || !!n.querySelector('ul,[role=listbox],[role=menu]');
    if (!rows.length && !picker && !listy) continue;
    var score = rows.length * 2 + (linked ? 3 : 0) + (picker ? 1 : 0);
    if (!best || score > best.score) best = { n: n, rows: rows, picker: picker, score: score };
  }
  if (!best) { st.list = null; st.opts = []; return { texts: [], moreRows: 0, picker: false, empty: false, none: true }; }
  st.list = best.n; st.opts = best.rows.slice(0, MAXROWS);
  var texts = st.opts.map(function(r){ var t = norm(r.getAttribute('aria-label') || r.innerText || r.textContent); return t.length > 80 ? t.slice(0, 79) + '\\u2026' : t; });
  return { texts: texts, moreRows: Math.max(0, best.rows.length - st.opts.length), picker: best.picker, empty: best.rows.length === 0 && !best.picker, none: false };
}`

const WATCH_BEGIN_FN = `async function(){ await startGlobalIncrementalObserver(this); globalThis._acira.watch = { list: null, opts: [] }; return true; }`

/** The script's own stop waits for its parse jobs without a bound; this closes the observation the same way (observer off, session closed so a late job lands nowhere) and forgets the ids. */
const WATCH_END_FN = `function(){
  try { window.globalObserverForDOMIncrement.disconnect(); window.globalObserverForDOMIncrement.takeRecords(); } catch (x) {}
  try { closeIncrementalSession(); } catch (x) {}
  window.globalListnerFlag = false; window.globalOneTimeIncrementElements = []; window.globalIncrementalJobCount = 0;
  try { window.globalParsedElementCounter = new SafeCounter(); } catch (x) {}
  try { removeAllUniqueIds(); } catch (x) {}
  globalThis._acira.watch = null;
  return true;
}`

const WATCH_PICK_FN = `function(i){ var s = globalThis._acira.watch; return (s && s.opts && s.opts[i]) || null; }`
const WATCH_LIST_FN = `function(){ var s = globalThis._acira.watch; return (s && s.list) || null; }`
const WATCH_SCROLL_FN = `function(){
  var s = globalThis._acira.watch || {}, first = s.opts && s.opts[0], p = first ? first.parentElement : s.list;
  for (; p; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight + 4) {
      var o = getComputedStyle(p);
      if (o && /(auto|scroll)/.test(o.overflowY)) { var before = p.scrollTop; p.scrollTop = before + Math.max(40, Math.floor(p.clientHeight * 0.9)); return p.scrollTop !== before; }
    }
    if (p === s.list) break;
  }
  return false;
}`

/**
 * Every element of the page the script's rules call interactable although the accessibility tree shows it as a plain generic, with a short reason. Only tags where the script has special
 * rules (menu rows, table cells, spans and divs of widget libraries, anchors without href) are asked; the reason words are ours, the decision is the script's.
 */
const WIDGET_SCAN_FN = `async function(){
  ${TRIGGER_SHAPE_FN}
  var A = globalThis._acira, hover = window.globalHoverStylesMap;
  try { if (!hover || A.hoverSheets !== document.styleSheets.length) { hover = await getHoverStylesMap(); A.hoverSheets = document.styleSheets.length; } } catch (x) { hover = hover || new Map(); }
  var TAGS = { li: 1, th: 1, td: 1, div: 1, span: 1, a: 1 };
  var interactiveRoles = new Set(['button','link','textbox','checkbox','radio','combobox','listbox','menuitem','menuitemcheckbox','menuitemradio','option','searchbox','slider','spinbutton','switch','tab','treeitem']);
  var all = document.body ? document.body.querySelectorAll('*') : [], els = [], reasons = [];
  for (var i = 0; i < all.length; i++) {
    var el = all[i], tg = el.tagName.toLowerCase();
    if (!TAGS[tg]) continue;
    if (tg === 'a' && el.hasAttribute('href')) continue;
    var role = el.getAttribute('role');
    if (role && interactiveRoles.has(role.toLowerCase())) continue;
    var why = '';
    try {
      if (isDatepickerNavigationElement(el)) why = 'date picker navigation';
      else if (isDataTablesSelectCheckboxCell(el)) why = 'table selection cell';
      else if (aciraTriggerShape(el)) why = 'dropdown trigger';
      else if (isInteractable(el, hover)) {
        var cn = String(el.className && el.className.toString ? el.className.toString() : '');
        if (tg === 'li') why = 'menu row';
        else if (tg === 'div' && cn.indexOf('pac-item') >= 0) why = 'place suggestion';
        else if (tg === 'span' && el.closest && el.closest('div[id*="dropdown-container"]')) why = 'dropdown row';
        else if (tg === 'div' && el.hasAttribute('data-selectable')) why = 'selectable';
        else if (tg === 'div' && (el.getAttribute('aria-disabled') || '').toLowerCase() === 'false') why = 'aria-enabled control';
      }
    } catch (x) { why = ''; }
    if (why) { els.push(el); reasons.push(why); }
  }
  return { els: els, reasons: reasons };
}`

const TRIGGER_FN = `function(){ ${TRIGGER_SHAPE_FN}; return aciraTriggerShape(this); }`

/** The element tree of the whole page by the script's rules, reduced: no attribute values, no value of any field, no text of a sensitive field. */
const TREE_FN = `async function(MAXNODES){
  var count = 0, cut = false;
  var SENSITIVE = /(^|[^a-z])(pass(word|wd)?|pwd|otp|one-time-code|cc-|card|cvv|cvc|iban|ssn)([^a-z]|$)/i;
  var clip = function(s, n){ s = String(s == null ? '' : s).replace(/\\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '\\u2026' : s; };
  try {
    var built = await buildTreeFromBody('main.frame', undefined, [], false);
    var roots = built[1] || [];
    count = (built[0] || []).length;
    var left = MAXNODES;
    var reduce = function(n){
      if (left <= 0) { cut = true; return null; }
      left--;
      var at = n.attributes || {}, tag = n.tagName || '', type = String(at.type || '').toLowerCase();
      var hint = [at.type, at.name, at.id, at.autocomplete, at['aria-label'], at.placeholder].join(' ');
      var secret = (tag === 'input' || tag === 'textarea') && (type === 'password' || SENSITIVE.test(hint));
      var node = { id: String(n.id), tag: tag, text: secret ? '' : clip(n.text, 120), role: clip(at.role, 30), label: secret ? '' : clip(at['aria-label'] || at.placeholder || at.name, 80), type: type,
        interactable: !!n.interactable, selectable: !!n.isSelectable, hoverOnly: !!n.hoverOnly, children: [] };
      var kids = n.children || [];
      for (var i = 0; i < kids.length; i++) { var c = reduce(kids[i]); if (c) node.children.push(c); }
      return node;
    };
    var out = [];
    for (var r = 0; r < roots.length; r++) { var x = reduce(roots[r]); if (x) out.push(x); }
    return { nodes: out, count: count, truncated: cut };
  } finally {
    try { removeAllUniqueIds(); } catch (x) {}
  }
}`

/**
 * The script waits for the next animation frame between its parse steps; a page in a hidden tab never delivers one, and its parse would stand still. In THIS world only (the page keeps
 * its own `requestAnimationFrame`) the wait is a short timer.
 */
const FRAME_TIMER_FALLBACK = 'window.requestAnimationFrame = function(cb){ return setTimeout(function(){ cb(performance.now()) }, 16) };'

/** A page's isolated world (one per frame), created on first use and again after a navigation destroyed it. */
export class DomProbe {
  private static readonly byApi = new WeakMap<object, DomProbe>()
  static for(session: ProtocolApi): DomProbe {
    let probe = DomProbe.byApi.get(session)
    if (!probe) {
      probe = new DomProbe(session)
      DomProbe.byApi.set(session, probe)
    }
    return probe
  }

  private readonly contexts = new Map<string, number>()
  private lastFrame: string | undefined
  private constructor(private readonly session: ProtocolApi) {}

  /** Forgets the cached worlds (a navigation destroys them); the next call creates them again. */
  invalidate(): void {
    this.contexts.clear()
  }

  private async frameIds(): Promise<string[]> {
    const t = (await bounded(this.session.Page.getFrameTree({}))) as { frameTree?: { frame?: { id?: string }; childFrames?: unknown[] } }
    const out: string[] = []
    const walk = (n: { frame?: { id?: string }; childFrames?: unknown[] } | undefined): void => {
      if (!n) return
      if (n.frame?.id) out.push(n.frame.id)
      for (const c of n.childFrames ?? []) walk(c as never)
    }
    walk(t?.frameTree)
    if (this.lastFrame && out.includes(this.lastFrame)) return [this.lastFrame, ...out.filter((f) => f !== this.lastFrame)]
    return out
  }

  private async world(frameId: string): Promise<number> {
    const known = this.contexts.get(frameId)
    if (known !== undefined) return known
    const w = (await bounded(this.session.Page.createIsolatedWorld({ frameId, worldName: WORLD_NAME, grantUniveralAccess: false }))) as { executionContextId?: number }
    const contextId = w?.executionContextId
    if (typeof contextId !== 'number') throw new Error('no isolated world')
    const have = (await bounded(this.session.Runtime.evaluate({ expression: "typeof globalThis._acira === 'object'", contextId, returnByValue: true }))) as Remote
    if (have.result?.value !== true) {
      const r = (await bounded(this.session.Runtime.evaluate({ expression: `${DOM_PROBE_INSTALL}\nglobalThis._acira.noStamp = true;
${FRAME_TIMER_FALLBACK}`, contextId, returnByValue: true }), 15_000)) as Remote
      if (r.exceptionDetails) throw new Error(`the page script did not install: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? ''}`)
    }
    this.contexts.set(frameId, contextId)
    return contextId
  }

  /** The world of the main frame (the first frame of the tree). */
  private async mainWorld(): Promise<number> {
    const frames = await this.frameIds()
    if (!frames[0]) throw new Error('no frame')
    return await this.world(frames[0])
  }

  /** Runs `fn` with `this` = the node, in the isolated world of the frame that holds it. Returns the raw result (value or object id). */
  private async resolve(backendNodeId: number, objectGroup: string): Promise<string> {
    let lastError: unknown
    for (const frameId of await this.frameIds()) {
      try {
        const contextId = await this.world(frameId)
        const r = (await bounded(this.session.DOM.resolveNode({ backendNodeId, executionContextId: contextId, objectGroup }))) as { object?: { objectId?: string } }
        if (r?.object?.objectId) {
          this.lastFrame = frameId
          return r.object.objectId
        }
      } catch (e) {
        lastError = e
      }
    }
    throw lastError instanceof Error ? lastError : new Error('the node is not in any frame')
  }

  private async callOn(objectId: string, fn: string, args: unknown[] = [], byValue = true, ms = CALL_TIMEOUT_MS): Promise<unknown> {
    const r = (await bounded(
      this.session.Runtime.callFunctionOn({ functionDeclaration: fn, objectId, arguments: args.map((value) => ({ value })), returnByValue: byValue, awaitPromise: true }),
      ms,
    )) as Remote
    if (r?.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'page script failed'))
    return byValue ? r?.result?.value : r?.result?.objectId
  }

  private async callInMain(fn: string, args: unknown[] = [], byValue = true, ms = CALL_TIMEOUT_MS): Promise<unknown> {
    const contextId = await this.mainWorld()
    const r = (await bounded(this.session.Runtime.callFunctionOn({ functionDeclaration: fn, executionContextId: contextId, arguments: args.map((value) => ({ value })), returnByValue: byValue, awaitPromise: true }), ms)) as Remote
    if (r?.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'page script failed'))
    return byValue ? r?.result?.value : r?.result?.objectId
  }

  private async withRetry<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op()
    } catch (e) {
      if (!/context|destroyed|Cannot find|not found|No node/i.test(String((e as Error)?.message))) throw e
      this.invalidate()
      return await op()
    }
  }

  private async backendId(target: { backendNodeId: number } | { objectId: string }): Promise<number> {
    if ('backendNodeId' in target) return target.backendNodeId
    const d = (await bounded(this.session.DOM.describeNode({ objectId: target.objectId }))) as { node?: { backendNodeId?: number } }
    if (typeof d?.node?.backendNodeId !== 'number') throw new Error('the node is gone')
    return d.node.backendNodeId
  }

  // ---- the new-element observer (what a click or typing made appear) ---------------------------------------------------------------------------------------------------------

  /** Starts the script's observer from `target` (an element of the page); returns a handle for the other watch operations. */
  async beginWatch(target: { backendNodeId: number } | { objectId: string }): Promise<WatchHandle> {
    const backendNodeId = await this.backendId(target)
    return await this.withRetry(async () => {
      const objectId = await this.resolve(backendNodeId, WATCH_GROUP)
      await this.callOn(objectId, WATCH_BEGIN_FN, [], true, 8_000)
      return new WatchHandle(this, objectId)
    })
  }

  /** @internal used by WatchHandle */
  async watchCall(objectId: string, op: 'read' | 'pick' | 'list' | 'reset' | 'scroll' | 'end', arg: number | undefined, params: { maxRows: number; maxDistance: number }): Promise<unknown> {
    switch (op) {
      case 'read':
        return await this.callOn(objectId, WATCH_READ_FN, [params.maxRows, params.maxDistance])
      case 'pick':
        return await this.callOn(objectId, WATCH_PICK_FN, [arg ?? 0], false)
      case 'list':
        return await this.callOn(objectId, WATCH_LIST_FN, [], false)
      case 'reset':
        return await this.callOn(objectId, WATCH_BEGIN_FN, [], true, 8_000)
      case 'scroll':
        return await this.callOn(objectId, WATCH_SCROLL_FN)
      case 'end': {
        const r = await this.callOn(objectId, WATCH_END_FN)
        void this.session.Runtime.releaseObjectGroup({ objectGroup: WATCH_GROUP }).catch(() => undefined)
        return r
      }
    }
  }

  // ---- reads over the whole page ---------------------------------------------------------------------------------------------------------------------------------------------

  /** Elements a click does something on although the accessibility tree shows a plain generic (backend node id to reason). Best effort: an empty map when the page cannot answer. */
  async widgetHits(): Promise<Map<number, string[]>> {
    const hits = new Map<number, string[]>()
    const group = 'acira-widget-scan'
    try {
      const scanId = (await this.withRetry(() => this.callInMain(WIDGET_SCAN_FN, [], false, 6_000))) as string | undefined
      if (!scanId) return hits
      const [reasons, arrayId] = await Promise.all([this.callOn(scanId, 'function(){return this.reasons}') as Promise<string[]>, this.callOn(scanId, 'function(){return this.els}', [], false) as Promise<string | undefined>])
      if (!arrayId || !reasons?.length) return hits
      const props = (await bounded(this.session.Runtime.getProperties({ objectId: arrayId, ownProperties: true }))) as { result?: Array<{ name: string; value?: { objectId?: string } }> }
      await Promise.all(
        (props.result ?? []).map(async (p) => {
          if (!/^[0-9]+$/.test(p.name) || !p.value?.objectId) return
          try {
            const d = (await this.session.DOM.describeNode({ objectId: p.value.objectId })) as { node?: { backendNodeId?: number } }
            if (typeof d?.node?.backendNodeId === 'number') hits.set(d.node.backendNodeId, [reasons[Number(p.name)] ?? 'interactive'])
          } catch {
            /* the element vanished */
          }
        }),
      )
    } catch {
      /* the page could not answer: no extra hits */
    } finally {
      void this.session.Runtime.releaseObjectGroup({ objectGroup: group }).catch(() => undefined)
    }
    return hits
  }

  /** Whether the script's detectors call the element a custom dropdown / date picker trigger (it may carry no ARIA role). */
  async isDropdownTrigger(target: { backendNodeId: number } | { objectId: string }): Promise<boolean> {
    try {
      const backendNodeId = await this.backendId(target)
      return await this.withRetry(async () => (await this.callOn(await this.resolve(backendNodeId, 'acira-trigger'), TRIGGER_FN)) === true)
    } catch {
      return false
    } finally {
      void this.session.Runtime.releaseObjectGroup({ objectGroup: 'acira-trigger' }).catch(() => undefined)
    }
  }

  /** The reduced element tree of the page by the script's interactable rules; `scrub` is applied to every string that came from the page. */
  async elementTree(opts: { maxNodes?: number; scrub?: (text: string) => string } = {}): Promise<TreeReading> {
    const raw = (await this.withRetry(() => this.callInMain(TREE_FN, [opts.maxNodes ?? 3000], true, 30_000))) as TreeReading
    const scrub = opts.scrub
    if (!scrub) return raw
    const walk = (n: TreeNode): TreeNode => ({ ...n, text: scrub(n.text), label: scrub(n.label), role: scrub(n.role), children: n.children.map(walk) })
    return { ...raw, nodes: raw.nodes.map(walk) }
  }
}

/** One running observation: created by `DomProbe.beginWatch`, closed by `end`. */
export class WatchHandle {
  constructor(
    private readonly probe: DomProbe,
    private readonly objectId: string,
  ) {}
  call(op: 'read' | 'pick' | 'list' | 'reset' | 'scroll' | 'end', arg: number | undefined, params: { maxRows: number; maxDistance: number }): Promise<unknown> {
    return this.probe.watchCall(this.objectId, op, arg, params)
  }
}
