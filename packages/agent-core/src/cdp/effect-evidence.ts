// SPDX-License-Identifier: AGPL-3.0-only
// EXEC4 slice B: what an act step did to ITS target, not to the page as a whole.
//
// Ported for Acira (adapted to our CDP object model, our fixed effect vocabulary and our masking) from:
//   - nanobrowser src/browser-control/probe/source.ts (Apache-2.0, https://github.com/nanobrowser/nanobrowser): `state` (visible / enabled / checked / value), `watchBlock` and
//     `blockMutations` (mutations of the target's enclosing block), `pageFacts` (alert and live-region text, validation messages, open dialogs / modal layers), `describe`, `shownText`,
//     `hasText`; the BLOCKS selector list;
//   - nanobrowser src/browser-control/core/interaction/evidence.ts (Apache-2.0): `Evidence.#signals` (value / checked / shown / enabled / removed, mutations, requests with
//     "(pending)"), the strong / weak split, `#keepsChanging` (volatility: a page that keeps changing by itself is not this action), `requestUrl` and `checkExpectation`
//     (the `expect` argument: url, text, textGone, value, checked, gone);
//   - browser-use browser_use/ax.py `settle` (MIT, Copyright (c) 2024 Gregor Zunic): an in-flight request younger than 1.5 s holds the wait; WebSocket / EventSource / media do not.
// The page-side function is rebuilt as ONE self-contained function string (our objects are evaluated in the page's own world with an object group, there is no isolated probe world).
// What changed from the originals: the verdict is mapped to the fixed words of tools/act-evidence.ts by the caller (JOB0 W1: unattributable is the word `unclear`, never "no change"); a value is never printed
// unless the caller says it may be (masked targets, vault-filled values, scrubbed secrets, card-looking numbers); alert and validation text is clipped, scrubbed and never taken as
// an instruction. Nothing here clicks, types or presses: it only reads, and counts mutations.

import type { ProtocolApi } from './protocol'
import type { NetworkWatch, WatchedRequest } from './interactive-wait'
import { REQUEST_FRESH_MS } from './interactive-wait'

/** nanobrowser evidence.ts POLL_MS / CAP_MS: the poll interval and the longest the evidence is waited for to settle. */
const POLL_MS = 100
const STABLE_CAP_MS = 1_500

const CALL_TIMEOUT_MS = 1_500
const GROUP = 'acira-evidence'
/** How long a still-changing region is watched to tell a page that changes by itself from an action's effect (nanobrowser VOLATILITY_MS). */
const VOLATILITY_MS = 350

export interface Expectation {
  url?: string
  text?: string
  textGone?: string
  value?: string
  checked?: boolean
  gone?: boolean
}

interface PageState {
  connected: boolean
  visible: boolean
  enabled: boolean
  checked: boolean | 'mixed' | null
  value: string | null
  aria: string
  open: boolean | null
  tag: string
}
interface Facts {
  alerts: string[]
  invalid: string[]
  layers: string[]
}
interface Reading {
  state: PageState | null
  own: number
  block: number
  doc: number
  facts: Facts
  focus: string
  blockDesc: string
}

/** The one function that runs in the page. `this` is the target element. ops: begin | read | keeps | hasText | state | end. */
const PROBE_FN = String.raw`function(op, token, arg){
  var el = this, W = window, KEY = '__acev_' + token;
  var clip = function(s, n){ s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  var UNQ = {SELECT:1, TEXTAREA:1, DATALIST:1, OPTION:1, OPTGROUP:1, SCRIPT:1, STYLE:1, TEMPLATE:1};
  var unq = function(e){ return !!UNQ[e.tagName] || e.getAttribute('role') === 'option'; };
  var shown = function(e, max){
    if (unq(e)) return '';
    var w = document.createTreeWalker(e, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode: function(n){
      return n.nodeType !== 1 ? NodeFilter.FILTER_ACCEPT : (unq(n) || (n.checkVisibility && n.checkVisibility() === false) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP);
    } });
    var out = '';
    for (var n = w.nextNode(); n && out.length <= max * 2; n = w.nextNode()) out += ' ' + (n.nodeValue || '');
    return clip(out, max);
  };
  var vis = function(e){ try { return e.checkVisibility ? e.checkVisibility({visibilityProperty:true, checkVisibilityCSS:true}) : true; } catch (x) { return true; } };
  var disabledBy = function(e){
    for (var n = e; n && n.nodeType === 1; n = (n.parentNode instanceof ShadowRoot ? n.parentNode.host : n.parentNode)) {
      if (n.inert || n.getAttribute('aria-disabled') === 'true' || n.disabled === true) return true;
    }
    return false;
  };
  var stateOf = function(e){
    if (!e || e.nodeType !== 1) return null;
    var tag = e.tagName.toLowerCase(), type = tag === 'input' ? (e.type || 'text').toLowerCase() : '';
    var ce = e.isContentEditable === true, checked = null, value = null;
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) checked = e.indeterminate ? 'mixed' : e.checked;
    else if (e.hasAttribute('aria-checked')) { var a = e.getAttribute('aria-checked'); checked = a === 'mixed' ? 'mixed' : a === 'true'; }
    if (tag === 'input' || tag === 'textarea' || tag === 'select') value = e.value; else if (ce) value = e.innerText;
    var aria = ['aria-expanded','aria-pressed','aria-selected','aria-current','aria-busy','aria-invalid'].map(function(k){ return k + '=' + (e.getAttribute(k) || ''); }).join(';');
    return { connected: e.isConnected, visible: vis(e), enabled: !disabledBy(e), checked: checked, value: value, aria: aria, open: e.open === true ? true : (e.open === false ? false : null), tag: tag };
  };
  var visible = function(e){ return e.getClientRects().length > 0; };
  var factsNow = function(){
    var alerts = [].slice.call(document.querySelectorAll('[role=alert], [role=status], [aria-live=assertive], [aria-live=polite], output')).filter(visible).map(function(e){ return shown(e, 120); }).filter(Boolean).slice(0, 12);
    // EXEC5a 6 (skyvern domUtils.js 2006-2041 enrichValidationState + resolveErrorText): WHICH field is invalid (its label), its validation message, or the page's own error text (aria-errormessage /
    // aria-describedby of a field marked aria-invalid); a password or one-time-code field gives no message text (only that it is invalid), as in the original
    var fieldName = function(e){
      var l = e.getAttribute('aria-label') || (e.labels && e.labels[0] ? shown(e.labels[0], 40) : '') || e.getAttribute('placeholder') || e.getAttribute('name') || e.id || e.tagName.toLowerCase();
      return clip(l, 40);
    };
    var secretField = function(e){ var t = (e.type || '').toLowerCase(), ac = (e.getAttribute('autocomplete') || '').toLowerCase(); return t === 'password' || ac === 'one-time-code' || ac.indexOf('current-password') >= 0 || ac.indexOf('new-password') >= 0; };
    var errorText = function(e){
      var ids = String(e.getAttribute('aria-errormessage') || e.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean), out = '';
      for (var i = 0; i < ids.length && out.length < 120; i++) { var n = document.getElementById(ids[i]); if (n && visible(n)) out += ' ' + shown(n, 100); }
      return clip(out, 100);
    };
    var invalid = [].slice.call(document.querySelectorAll(':invalid, [aria-invalid=true], [aria-invalid=grammar], [aria-invalid=spelling]')).filter(function(e){
      return e.tagName !== 'FORM' && e.tagName !== 'FIELDSET' && (e.checkVisibility ? e.checkVisibility() : true);
    }).map(function(e){
      var msg = secretField(e) ? '' : (('validationMessage' in e && e.validationMessage) ? clip(e.validationMessage, 100) : '') || (e.getAttribute('aria-invalid') && e.getAttribute('aria-invalid') !== 'false' ? errorText(e) : '');
      return fieldName(e) + ': ' + (msg || 'invalid');
    }).slice(0, 12);
    var layers = [].slice.call(document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]')).filter(visible).map(function(e){ return (e.getAttribute('role') || e.tagName.toLowerCase()) + ' "' + clip(e.getAttribute('aria-label') || shown(e, 60), 60) + '"'; }).slice(0, 6);
    return { alerts: alerts, invalid: invalid, layers: layers };
  };
  var focusNow = function(){
    var a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    if (!a || a === document.body || a === document.documentElement) return '';
    if (a === el || (el && el.contains && el.contains(a))) return 'the target';
    var tag = a.tagName.toLowerCase(), role = a.getAttribute('role');
    var label = a.getAttribute('aria-label') || (a.labels && a.labels[0] ? a.labels[0].textContent : '') || a.getAttribute('placeholder') || a.getAttribute('title') || '';
    return tag + (tag === 'input' ? '[' + (a.type || 'text') + ']' : '') + (role ? '[role=' + role + ']' : '') + (label ? ' "' + clip(label, 40) + '"' : '');
  };
  var reading = function(rec){
    return { state: stateOf(el), own: rec ? rec.own : 0, block: rec ? rec.block : 0, doc: rec ? rec.doc : 0, facts: factsNow(), focus: focusNow(), blockDesc: rec ? rec.desc : '' };
  };
  var rec = W[KEY];
  if (op === 'begin') {
    if (rec && rec.obs) for (var i = 0; i < rec.obs.length; i++) try { rec.obs[i].disconnect(); } catch (x) {}
    var BLOCKS = 'form, dialog, [role=dialog], [role=alertdialog], [role=menu], [role=listbox], article, section, li, tr, table, main, nav';
    var block = el.closest(BLOCKS);
    if (!block) { var root = el.getRootNode(); block = root instanceof ShadowRoot ? root.host : document.body; }
    var r = { own: 0, block: 0, doc: 0, obs: [], desc: block ? (block.tagName.toLowerCase() + (block.getAttribute('role') ? '[role=' + block.getAttribute('role') + ']' : '')) : '' };
    var opts = { subtree: true, childList: true, attributes: true, characterData: true };
    var watch = function(node, key){ try { var o = new MutationObserver(function(recs){ r[key] += recs.length; }); o.observe(node, opts); r.obs.push(o); } catch (x) {} };
    watch(el, 'own'); watch(block || document.documentElement, 'block'); watch(document.documentElement, 'doc');
    Object.defineProperty(W, KEY, { value: r, configurable: true, enumerable: false, writable: true });
    return reading(r);
  }
  if (op === 'read') return reading(rec);
  if (op === 'state') return { state: stateOf(el), facts: null, focus: '', own: 0, block: 0, doc: 0, blockDesc: '' };
  if (op === 'keeps') {
    return new Promise(function(resolve){
      var b0 = rec ? rec.block : 0, d0 = rec ? rec.doc : 0;
      setTimeout(function(){ resolve({ block: (rec ? rec.block : 0) - b0, doc: (rec ? rec.doc : 0) - d0 }); }, arg || 350);
    });
  }
  if (op === 'hasText') {
    var norm = function(t){ return String(t).replace(/\s+/g, ' ').trim(); };
    return norm((document.body && document.body.innerText) || '').indexOf(norm(arg)) >= 0;
  }
  if (op === 'end') {
    if (rec && rec.obs) for (var j = 0; j < rec.obs.length; j++) try { rec.obs[j].disconnect(); } catch (x) {}
    try { delete W[KEY]; } catch (x) {}
    return true;
  }
  return null;
}`

/**
 * A request's address as evidence prints it: its path, and its origin when that differs from the page's, without user information, query or fragment, and only the scheme of a URL
 * that is not http or https. A page's background request can carry what was typed into a masked field in its query: that a request was made is the evidence.
 * (nanobrowser evidence.ts `requestUrl`, Apache-2.0.)
 */
export function requestUrl(url: string, base: string): string {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return `${u.protocol}…`
    const sameOrigin = u.origin === new URL(base).origin
    return `${sameOrigin ? '' : `${u.protocol}//${u.host}`}${u.pathname}${u.search ? '?…' : ''}`
  } catch {
    return '(unreadable URL)'
  }
}

const CARD_LOOKING = /\d(?:[ -]?\d){12,18}/
const q = (s: string, n = 80): string => `"${s.length > n ? `${s.slice(0, n - 1)}…` : s}"`

export interface EvidenceOptions {
  /** the target is a password / card / one-time-code field, or the run holds vault-filled values: its value is never printed, only that it changed */
  masked: boolean
  /** the host's scrubber of registered secrets: page text it would change is not shown */
  scrub?: (text: string) => string
}

export interface EvidenceOutcome {
  verdict: 'changed' | 'none' | 'unattributable'
  /** fixed engine words plus clipped, scrubbed page words (alert / validation text, a control's label); never a typed value of a masked field */
  signals: string[]
  /** facts that do not decide the verdict: fields that were already invalid and still are (the step changed nothing, this is why) */
  notes?: string[]
  expect?: { status: 'met' | 'unmet' | 'not_checked'; detail?: string }
}

/** A step's target and region, watched from before the step to after it. Create with `beginTargetEvidence`; always `dispose()`. */
export class TargetEvidence {
  private disposed = false
  private constructor(
    private readonly session: ProtocolApi,
    private readonly objectId: string,
    private readonly token: string,
    private readonly before: Reading,
    private readonly opts: EvidenceOptions,
  ) {}

  /** Resolves the node, installs the counters and reads the baseline. Undefined when the node cannot be evaluated (the caller falls back to the page-wide diff). */
  static async begin(session: ProtocolApi, target: { backendNodeId: number } | { objectId: string }, opts: EvidenceOptions): Promise<TargetEvidence | undefined> {
    try {
      let objectId = 'objectId' in target ? target.objectId : undefined
      if (!objectId) {
        const node = (await bounded(session.DOM.resolveNode({ backendNodeId: (target as { backendNodeId: number }).backendNodeId, objectGroup: GROUP }))) as { object?: { objectId?: string } }
        objectId = node?.object?.objectId as string | undefined
      }
      if (!objectId) return undefined
      const token = Math.random().toString(36).slice(2, 10)
      const before = await callProbe<Reading>(session, objectId, 'begin', token)
      if (!before?.state) return undefined
      return new TargetEvidence(session, objectId, token, before, opts)
    } catch {
      return undefined
    }
  }

  /**
   * Reads the target and its region again and says what changed. `requests` are the page's own requests started since the step began (NetworkWatch); `pageDiffChanged` is the
   * page-wide diff (the fallback for a change outside the target's region on a quiet page). Never throws.
   */
  async finish(o: { requests?: WatchedRequest[]; pageUrl: string; pageDiffChanged?: boolean; expect?: Expectation; liveUrl?: () => Promise<string | undefined> }): Promise<EvidenceOutcome> {
    const scrub = (t: string): string => {
      const s = this.opts.scrub ? this.opts.scrub(t) : t
      return CARD_LOOKING.test(s) || s !== t ? '(text hidden)' : s
    }
    const strong: string[] = []
    const weak: string[] = []
    let after: Reading | undefined
    await this.pollStable(o.requests)
    try {
      after = await callProbe<Reading>(this.session, this.objectId, 'read', this.token)
    } catch {
      after = undefined
    }
    const b = this.before
    if (after) {
      const bs = b.state
      const as = after.state
      if (!as || !as.connected) strong.push('target removed')
      else if (bs) {
        if (as.value !== bs.value) strong.push(this.opts.masked ? 'target value changed (masked)' : valueSignal(as.value, scrub))
        if (as.checked !== bs.checked) strong.push(`target ${as.checked === 'mixed' ? 'mixed' : as.checked ? 'checked' : 'unchecked'}`)
        if (as.visible !== bs.visible) strong.push(`target ${as.visible ? 'shown' : 'hidden'}`)
        if (as.enabled !== bs.enabled) strong.push(`target ${as.enabled ? 'enabled' : 'disabled'}`)
        if (as.aria !== bs.aria) strong.push('target state changed (aria)')
        if (as.open !== bs.open && as.open !== null) strong.push(`target ${as.open ? 'opened' : 'closed'}`)
      }
      const own = after.own - b.own
      if (own > 0) strong.push(`${own} mutation${own === 1 ? '' : 's'} in the target`)
      const block = after.block - b.block
      if (block > own && block > 0) weak.push(`${block} mutation${block === 1 ? '' : 's'} in ${after.blockDesc || 'the enclosing block'}`)
      if (after.facts && b.facts) {
        for (const a of after.facts.alerts) if (!b.facts.alerts.includes(a)) strong.push(`alert ${q(scrub(a))}`)
        for (const v of after.facts.invalid) if (!b.facts.invalid.includes(v)) strong.push(`validation ${q(scrub(v))}`)
        const layers = after.facts.layers.filter((l) => !b.facts.layers.includes(l))
        if (layers.length) strong.push(`+${layers.length} top-level layer: ${layers.map((l) => q(scrub(l), 80)).join(', ')}`)
      }
      if (after.focus && after.focus !== b.focus && after.focus !== 'the target') strong.push(`focus moved to ${scrub(after.focus)}`)
    }
    const requests = o.requests ?? []
    for (const r of requests.slice(0, 3)) strong.push(`request: ${r.method} ${requestUrl(r.url, o.pageUrl)}${r.done ? '' : ' (pending)'}`)
    if (requests.length > 3) strong.push(`${requests.length - 3} more requests`)

    let verdict: EvidenceOutcome['verdict'] = strong.length ? 'changed' : weak.length ? 'changed' : 'none'
    if (!strong.length) {
      // only mutations of the region, or nothing: a page that keeps changing by itself is not this step (nanobrowser `#keepsChanging`)
      if (weak.length) {
        if (await this.keepsChanging('block')) {
          verdict = 'unattributable'
          weak.push('the page changes by itself')
        }
      } else if (o.pageDiffChanged === true) {
        // the page-wide diff saw a change, the target and its region did not: on a quiet page that is a change elsewhere caused by the step (a list re-rendered), on a page that keeps changing by itself it is noise
        if (await this.keepsChanging('doc')) {
          verdict = 'unattributable'
          weak.push('the page changes by itself')
        } else {
          verdict = 'changed'
          weak.push('the page changed elsewhere')
        }
      }
    }
    const outcome: EvidenceOutcome = { verdict, signals: [...strong, ...weak] }
    if (!strong.some((s) => s.startsWith('validation')) && after?.facts && b.facts) {
      // EXEC5a 6: a submit that the page's own validation stopped changes nothing; the fields that are invalid (before and after) say why
      const still = after.facts.invalid.filter((v) => b.facts.invalid.includes(v)).slice(0, 3)
      if (still.length) outcome.notes = still.map((v) => `still invalid ${q(scrub(v))}`)
    }
    if (o.expect) outcome.expect = await this.check(o.expect, o.liveUrl)
    return outcome
  }

  /**
   * JOB0 T2 (nanobrowser interaction/evidence.ts `settle` 239-269): the evidence is read again every POLL_MS until it is the same on two reads in a row AND no request the step started is still
   * open, or STABLE_CAP_MS. Before this the target was read ONCE after the step's own wait, so a render that came a moment later (a timer, a slow XHR answer) was missed and the step said "no change".
   * The enclosing-block counter (`block`, weak ambient evidence) is left out of the stability key: a ticker elsewhere in the block must not hold every step for the whole cap. Never throws; finish() reads once more after this.
   */
  private async pollStable(requests: WatchedRequest[] | undefined): Promise<void> {
    const start = Date.now()
    let previous: string | undefined
    for (;;) {
      let key: string
      try {
        const r = await callProbe<Reading>(this.session, this.objectId, 'read', this.token)
        key = JSON.stringify([r.state, r.own, r.facts?.alerts, r.facts?.invalid, r.facts?.layers, r.focus])
      } catch {
        return
      }
      const pending = (requests ?? []).some((x) => !x.done)
      if (key === previous && !pending) return
      if (Date.now() - start >= STABLE_CAP_MS) return
      previous = key
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
  }

  private async keepsChanging(what: 'block' | 'doc'): Promise<boolean> {
    try {
      const r = await callProbe<{ block: number; doc: number }>(this.session, this.objectId, 'keeps', this.token, VOLATILITY_MS)
      return (what === 'block' ? r.block : r.doc) > 0
    } catch {
      return false
    }
  }

  /** The `expect` argument (nanobrowser `checkExpectation`): met, unmet with the live reading (masked for a hidden field), or not checked. */
  async check(expect: Expectation, liveUrl?: () => Promise<string | undefined>): Promise<NonNullable<EvidenceOutcome['expect']>> {
    const failures: string[] = []
    try {
      if (expect.url !== undefined) {
        const url = (await liveUrl?.()) ?? ''
        if (!url.includes(expect.url)) failures.push(`URL is ${q(safeUrl(url), 120)}`)
      }
      if (expect.text !== undefined && !(await callProbe<boolean>(this.session, this.objectId, 'hasText', this.token, expect.text))) failures.push(`${q(expect.text)} is not on the page`)
      if (expect.textGone !== undefined && (await callProbe<boolean>(this.session, this.objectId, 'hasText', this.token, expect.textGone))) failures.push(`${q(expect.textGone)} is still on the page`)
      if (expect.value !== undefined || expect.checked !== undefined || expect.gone !== undefined) {
        const r = await callProbe<Reading>(this.session, this.objectId, 'state', this.token).catch(() => undefined)
        const st = r?.state ?? null
        const gone = !st || !st.connected || !st.visible
        if (expect.gone !== undefined && gone !== expect.gone) failures.push(gone ? 'the target is gone' : 'the target is still there')
        if (expect.value !== undefined && st?.value !== expect.value) failures.push(this.opts.masked ? 'value differs (masked)' : valueSignal(st?.value ?? '', this.opts.scrub ?? ((t) => t)).replace('target value → ', 'value is '))
        if (expect.checked !== undefined && st?.checked !== expect.checked) failures.push(`checked is ${String(st?.checked)}`)
      }
    } catch (error) {
      return { status: 'not_checked', detail: error instanceof Error ? error.message.slice(0, 80) : 'the page could not be read' }
    }
    return failures.length ? { status: 'unmet', detail: failures.join('; ') } : { status: 'met' }
  }

  /** Stops the counters. Not awaited by callers that may face a frozen page (a dialog): it only schedules the release. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    void this.session.Runtime.callFunctionOn({ functionDeclaration: PROBE_FN, objectId: this.objectId, arguments: [{ value: 'end' }, { value: this.token }, { value: null }], returnByValue: true }).catch(() => undefined)
    void this.session.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => undefined)
  }
}

const safeUrl = (url: string): string => {
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}${u.search ? '?…' : ''}`
  } catch {
    return url.slice(0, 80)
  }
}

function valueSignal(value: string | null, scrub: (t: string) => string): string {
  if (value === null || value === undefined) return 'target value changed'
  if (value === '') return 'target value → empty'
  const shown = value.replace(/\s+/g, ' ').trim()
  const s = scrub(shown)
  if (s !== shown || CARD_LOOKING.test(shown)) return 'target value changed (hidden)'
  return `target value → ${q(shown, 80)}`
}

/** Calls the page-side function with a deadline: a page frozen by a dialog must not hold the step. */
async function callProbe<T>(session: ProtocolApi, objectId: string, op: string, token: string, arg?: unknown): Promise<T> {
  const r = (await bounded(
    session.Runtime.callFunctionOn({ functionDeclaration: PROBE_FN, objectId, arguments: [{ value: op }, { value: token }, { value: arg ?? null }], returnByValue: true, awaitPromise: true }),
    op === 'keeps' ? CALL_TIMEOUT_MS + VOLATILITY_MS : CALL_TIMEOUT_MS,
  )) as { exceptionDetails?: { text?: string }; result?: { value?: unknown } }
  if (r?.exceptionDetails) throw new Error(String(r.exceptionDetails.text ?? 'probe failed'))
  return r?.result?.value as T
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

/**
 * After a click or key: wait (bounded) for the page's own requests it started to finish, then let the page render the answer. A request younger than 1.5 s holds the wait; older ones
 * (long polls, hung beacons) and anything that is not a document / XHR / fetch do not (nanobrowser evidence.ts settle: poll 100 ms, cap 1.5 s; browser-use ax.py settle).
 * Returns how long it waited and whether requests were still pending at the cap.
 */
export async function waitForRequestsIdle(watch: NetworkWatch | undefined, capMs: number, signal?: AbortSignal): Promise<{ waitedMs: number; pending: number }> {
  const start = Date.now()
  if (!watch) return { waitedMs: 0, pending: 0 }
  while (Date.now() - start < capMs && !signal?.aborted) {
    if (watch.pendingInPage() === 0) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return { waitedMs: Date.now() - start, pending: watch.pendingInPage() }
}

export { REQUEST_FRESH_MS }
