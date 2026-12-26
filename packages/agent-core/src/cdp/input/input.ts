// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/input/input.ts, AGPL-3.0-or-later; modified for Acira.
//
// Differences from BrowserOS: (1) refs only — every coordinate-only variant (click_at, type_at,
// hover_at, drag_at) is removed so a model can never aim at pixels instead of an element the policy
// layer saw; (2) pre-click hit-test guard (element_not_interactable when something else would receive
// the click); (3) post-type value verification; (4) every effectful dispatch goes through a WriteGate so
// Stop takes effect before the next CDP write; (5) per-tab PagePort instead of PageManager + pageId.

import { CdpToolError, type WriteGate } from '../errors'
import type { Observer } from '../observer/observer'
import { waitActionable } from '../actionability'
import { armClickProbe, CLICK_GRACE_MS } from './click-probe'
import { armPressGuard, PRESS_CHANGED_MESSAGE, type PressGuard } from './press-guard'
import type { PagePort, TargetMark } from '../page-port'
import type { ProtocolApi } from '../protocol'
import {
  callOnElement,
  boxOfQuad,
  type ElementBox,
  focusElement,
  getElementCenter,
  getElementTarget,
  getInputValue,
  hitTestIsTarget,
  resolveObjectId,
  scrollIntoView,
} from './geometry'
import { detectEditor, writeEditorText } from './editors'
import { clearField, hasLineBreak, LINE_BREAK_REFUSAL, pressCombo, typeText } from './keyboard'
import {
  normalizeTemporalValue,
  TEMPORAL_FORMATS,
  TEMPORAL_TYPES,
  type TemporalType,
} from './temporal'
import {
  dispatchClick,
  dispatchDrag,
  dispatchHover,
  dispatchScroll,
  type MouseButton,
} from './mouse'

export interface ActionOptions {
  gate?: WriteGate
}

export interface ClickOptions extends ActionOptions {
  button?: MouseButton | string
  clickCount?: number
}

export interface ClickOutcome {
  /** 'mouse' = trusted Input.dispatchMouseEvent at the hit-tested center; 'js' = element has no geometry. */
  method: 'mouse' | 'js'
  point?: { x: number; y: number }
  /** The first mouse event was not seen by the page, so the click was dispatched once more (click-probe.ts). */
  retried?: boolean
  /** With `retried`: whether the page saw a mouse event after the second dispatch. false = the click may not have reached the page. */
  landed?: boolean
}

export interface TypeOutcome {
  /** True when the field now holds exactly what was typed (ignoring formatting whitespace/dashes). */
  verified: boolean
  expectedLength: number
  actualLength: number
  /** The field's value after typing. Callers must not surface it for credential/payment fields. */
  actual: string
  /** EXEC4 C3: the keys went to the overlay input a combobox moved focus to; the value read back is THAT input's */
  overlay?: boolean
  /** Rich-text path only (editors.ts): which editor family took the text, how it went in, and a plain-words note when delivery is unconfirmed. */
  editor?: string
  editorLabel?: string
  method?: 'insertText' | 'insertText+shift-enter' | 'keys' | 'arrows' | 'setter'
  /** BU2 (slider / colour): what the control holds after the step (read back), and what was asked. Never set for a secret field. */
  held?: string
  asked?: string
  note?: string
  /** The editor emptied itself after the text went in: it may have SENT it. act reports delivery 'unknown'. */
  cleared?: boolean
}

export interface DragResult {
  from: { x: number; y: number }
  to: { x: number; y: number }
}

export type ScrollDirection = 'up' | 'down' | 'left' | 'right'

export interface ScrollOutcome {
  scrolled: boolean
  before?: { x: number; y: number }
  after?: { x: number; y: number }
}

/**
 * TRUE TARGET: the viewport in CSS px (Page.getLayoutMetrics cssLayoutViewport; the deprecated layoutViewport is in device px, so it is divided by the device scale factor
 * when it is all a browser gives).
 */
export async function cssViewport(session: ProtocolApi): Promise<{ width: number; height: number }> {
  const m = (await session.Page.getLayoutMetrics()) as unknown as {
    cssLayoutViewport?: { clientWidth: number; clientHeight: number }
    layoutViewport: { clientWidth: number; clientHeight: number }
  }
  if (m.cssLayoutViewport && m.cssLayoutViewport.clientWidth > 0) return { width: m.cssLayoutViewport.clientWidth, height: m.cssLayoutViewport.clientHeight }
  const dpr = Number((await session.Runtime.evaluate({ expression: 'devicePixelRatio', returnByValue: true }).catch(() => undefined))?.result?.value) || 1
  return { width: m.layoutViewport.clientWidth / dpr, height: m.layoutViewport.clientHeight / dpr }
}

/** TRUE TARGET: the middle of the part of `box` inside the viewport (2 px in from its edges), or undefined when none of it is. */
export function visibleCentre(box: ElementBox, view: { width: number; height: number }): { x: number; y: number } | undefined {
  const x0 = Math.max(box.x, 2), y0 = Math.max(box.y, 2), x1 = Math.min(box.x + box.width, view.width - 2), y1 = Math.min(box.y + box.height, view.height - 2)
  return x1 > x0 && y1 > y0 ? { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } : undefined
}

/** The plain sentence the model gets when the element it chose cannot be seen on the page (not a page-written word in it). */
const NOT_VISIBLE_MESSAGE =
  'That element is not visible on the page (it is hidden, see-through, too small or gone), so Acira did not click it. Take a fresh snapshot: if the control you need is not there yet, wait a moment and read the page again.'

/** Runs with `this` = a checkbox / radio input: its first label a person could see, or null. */
const VISIBLE_LABEL_FN = `function(){
  var t=this;
  if(!t||(t.tagName||'')!=='INPUT')return null;
  var ty=String(t.type||'').toLowerCase();
  if(ty!=='checkbox'&&ty!=='radio')return null;
  var labels=t.labels?Array.prototype.slice.call(t.labels):[];
  function seen(el){
    if(!el||!el.isConnected)return false;
    var r=el.getBoundingClientRect();
    if(r.width<4||r.height<4)return false;
    var o=1;
    for(var n=el;n;n=n.parentNode||n.host){
      if(n.nodeType!==1)continue;
      var cs=getComputedStyle(n);
      if(cs.visibility==='hidden'||cs.display==='none')return false;
      var v=parseFloat(cs.opacity);if(!isNaN(v))o*=v;
    }
    return o>=0.05;
  }
  for(var i=0;i<labels.length;i++)if(seen(labels[i]))return labels[i];
  return null;
}`

/**
 * R101 SEECLICK. Runs with `this` = a see-through control. True only for the common styled-button pattern: a NATIVE button-like control (button, input submit / button / image, a[href]),
 * enabled, at least 4 px each way, that receives the pointer at its centre, has a non-empty accessible name (aria-labelledby, aria-label, value / alt, own text; never `title`), and
 * has a VISIBLE element in its own wrapper chain (3 ancestors up and everything below) whose painted text (and the box that text really occupies) EQUALS that name (NFKC, whitespace collapsed, case-insensitive) and whose box
 * and the control's box cover 80 % of one another one way or the other. What the person sees is then what is pressed. Anything else (other tags, a cross-origin frame, names that differ,
 * a face that is itself see-through / tiny / clipped / transparent text) is false. No site, vendor or word list.
 */
export const SEE_THROUGH_FACE_FN = `function(){
  var el=this, doc=el.ownerDocument, win=doc.defaultView;
  function norm(s){return String(s==null?'':s).normalize('NFKC').replace(/\\s+/g,' ').trim().toLowerCase()}
  if(!el.isConnected||!win) return false;
  try{ if(win!==win.top) void win.parent.location.href }catch(e){ return false }
  var tag=(el.tagName||'').toLowerCase(), ty=String(el.type||'').toLowerCase();
  var btn=tag==='button'||(tag==='input'&&(ty==='submit'||ty==='button'||ty==='image'))||(tag==='a'&&el.hasAttribute('href'));
  if(!btn) return false;
  if((el.matches&&el.matches(':disabled'))||(el.closest&&el.closest('[aria-disabled="true"]'))) return false;
  var cs=getComputedStyle(el), r=el.getBoundingClientRect();
  if(cs.visibility==='hidden'||cs.display==='none'||r.width<4||r.height<4) return false;
  var hit=doc.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
  if(!hit||!(hit===el||el.contains(hit))) return false;
  function text(n){return n?(n.textContent||''):''}
  var name='', lb=el.getAttribute('aria-labelledby');
  if(lb) name=norm(lb.split(/\\s+/).map(function(id){return text(doc.getElementById(id))}).join(' '));
  if(!name) name=norm(el.getAttribute('aria-label'));
  if(!name) name=norm(tag==='input'?(ty==='image'?(el.getAttribute('alt')||el.value):el.value):text(el));
  if(!name) return false;
  // A control whose own words say something else than the name a person would hear (aria-label "Read more" on a button that says "Pay now") is a disguise, not a styled button.
  var own=norm(tag==='input'?(ty==='image'?el.getAttribute('alt'):el.value):text(el));
  if(own&&own!==name) return false;
  function opaque(n){var o=1;for(;n;n=n.parentNode||n.host){if(n.nodeType!==1)continue;var v=parseFloat(getComputedStyle(n).opacity);if(!isNaN(v))o*=v;if(o<0.05)return false}return true}
  function alpha(c){c=String(c).trim();var m=/^rgba\\(.*,\\s*([0-9.]+)\\s*\\)$/.exec(c)||/\\/\\s*([0-9.]+)%?\\s*\\)$/.exec(c);return m?parseFloat(m[1]):1}
  // The part of a box a person can still see: cut by every clipping ancestor (overflow other than visible, the element itself included); null for clip-path or nothing left.
  function shown(q,n){
    var L=q.left, T=q.top, R=q.right, B=q.bottom;
    for(var a=n;a&&a.nodeType===1;a=a.parentNode||a.host){
      var s=getComputedStyle(a);
      if(s.clipPath&&s.clipPath!=='none') return null;
      if(a!==doc.documentElement&&a!==doc.body&&(s.overflowX!=='visible'||s.overflowY!=='visible')){
        var p=a.getBoundingClientRect();
        L=Math.max(L,p.left);T=Math.max(T,p.top);R=Math.min(R,p.right);B=Math.min(B,p.bottom);
      }
    }
    return R-L>=4&&B-T>=4?{left:L,top:T,right:R,bottom:B}:null;
  }
  function paints(p){
    var s=getComputedStyle(p);
    if(s.visibility!=='visible'||s.display==='none'||!(parseFloat(s.fontSize)>0)) return false;
    if(alpha(s.color)<0.05||alpha(s.webkitTextFillColor)<0.05) return false;
    return opaque(p);
  }
  // The text a person can read inside c (never the control's own), and the box that text really occupies.
  function painted(c){
    var out='', box=null, w=doc.createTreeWalker(c,4), n, k=0, rg=doc.createRange();
    while((n=w.nextNode())&&k++<400){
      var p=n.parentElement;
      if(!p||el.contains(p)||!n.nodeValue.trim()||!paints(p)) continue;
      rg.selectNodeContents(n);
      var b=shown(rg.getBoundingClientRect(),p);
      if(!b) continue;
      out+=n.nodeValue;
      box=box?{left:Math.min(box.left,b.left),top:Math.min(box.top,b.top),right:Math.max(box.right,b.right),bottom:Math.max(box.bottom,b.bottom)}:b;
    }
    return {text:out,box:box};
  }
  var top=el;
  for(var i=0;i<3&&top.parentElement;i++) top=top.parentElement;
  var cands=[top].concat(Array.prototype.slice.call(top.querySelectorAll('*'),0,600)), ca=r.width*r.height;
  for(var j=0;j<cands.length;j++){
    var c=cands[j];
    if(c===el||el.contains(c)) continue;
    var f=painted(c);
    if(!f.box||norm(f.text)!==name) continue;
    var w2=Math.min(f.box.right,r.right)-Math.max(f.box.left,r.left), h2=Math.min(f.box.bottom,r.bottom)-Math.max(f.box.top,r.top);
    if(w2<=0||h2<=0) continue;
    var inter=w2*h2;
    if(inter>=0.8*ca||inter>=0.8*(f.box.right-f.box.left)*(f.box.bottom-f.box.top)) return true;
  }
  return false;
}`

// EXEC4 C1: ported from browser-use browser_use/ax.py SELECT_JS (MIT, Copyright (c) 2024 Gregor Zunic): a disabled option is never chosen; the label or value matches case-insensitively (whitespace
// collapsed), else a UNIQUE prefix of a label; several prefix matches or none is an error that lists the available options (at most 40, labels only). Our change: the option is picked by index, and
// the error comes back as data so the caller can word it. The read-back after the page had time to react is SELECT_READ_FN (nanobrowser core/tools/text.ts setSelect: read back AFTER settle).
const SELECT_OPTION_FN = `function(want){
  var n=function(s){return String(s).replace(/\\s+/g,' ').trim().toLowerCase()};
  var all=Array.prototype.slice.call(this.options), opts=all.filter(function(o){return !o.disabled});
  var w=n(want);
  var pre=opts.filter(function(o){return n(o.label||o.textContent).indexOf(w)===0});
  var o=opts.filter(function(o){return n(o.label||o.textContent)===w||n(o.value)===w})[0]||(pre.length===1?pre[0]:undefined);
  if(!o) return {ok:false,several:pre.length>1,options:(pre.length>1?pre:opts).slice(0,40).map(function(x){return (x.label||x.textContent).trim()}),count:opts.length};
  this.selectedIndex=all.indexOf(o);
  this.dispatchEvent(new Event('input',{bubbles:true}));
  this.dispatchEvent(new Event('change',{bubbles:true}));
  return {ok:true,label:(o.label||o.textContent).trim(),value:o.value,index:all.indexOf(o)};
}`
// BU1 (R101): what a native <select> offers, for a click on it (browser-use tools/service.py 736-748: a click on a select answers with its options): labels only, at most 40, the chosen one marked.
const SELECT_LIST_FN = `function(){var all=Array.prototype.slice.call(this.options),opts=all.filter(function(o){return !o.disabled});var cur=this.options[this.selectedIndex];return {count:opts.length,options:opts.slice(0,40).map(function(x){return (x.label||x.textContent).trim()}),current:cur?(cur.label||cur.textContent).trim():'',multiple:!!this.multiple}}`
const SELECT_READ_FN = `function(){var o=this.options[this.selectedIndex];return o?{index:this.selectedIndex,label:(o.label||o.textContent).trim(),value:o.value}:null}`

// EXEC4 C3: ported from browser-use browser_use/ax.py MOVED_JS / ACTIVE_VALUE_JS (MIT, Copyright (c) 2024 Gregor Zunic): a click on a combobox often moves focus to its own overlay input; the keys go
// there, so the value is read from THAT input (not the hidden original, which would be reported as a length mismatch). Our typeText already sends every character as a real key event.
const MOVED_FN = `function(){var e=this.nodeType===1?this:this.parentElement;var a=document.activeElement;while(a&&a.shadowRoot&&a.shadowRoot.activeElement)a=a.shadowRoot.activeElement;return !!a&&a!==e&&!e.contains(a)&&(['INPUT','TEXTAREA'].indexOf(a.tagName)>=0||a.isContentEditable)}`
const ACTIVE_VALUE_EXPR = `(function(){var a=document.activeElement;while(a&&a.shadowRoot&&a.shadowRoot.activeElement)a=a.shadowRoot.activeElement;if(!a)return null;return a.isContentEditable?a.innerText:(typeof a.value==='string'?a.value:null)})()`
/**
 * Agent review F4 (17 Dec 2026): `type` appends, but the field is focused with a click at its centre and the caret stays where that click landed: "unsaved words" + " more" became
 * "unsaved wo morerds". The caret is put after the field's last character; true when that worked (email / number inputs have no selection API: the caller presses End then).
 */
const CARET_TO_END_FN = `function(){try{var n=String(this.value||'').length;this.setSelectionRange(n,n);return this.selectionStart===n&&this.selectionEnd===n}catch(e){return false}}`

const SET_TEMPORAL_FN = `function(v){
  var d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
  d.set.call(this,v);
  this.dispatchEvent(new Event('input',{bubbles:true}));
  this.dispatchEvent(new Event('change',{bubbles:true}));
  return this.value;
}`

/** BU2: the arrow-key path of a slider is used for at most this many steps; further away (or to min / max by Home / End) the keys are one or the setter is used. */
const MAX_ARROWS = 40
const RANGE_INFO_FN = `function(){return {value:String(this.value),min:this.getAttribute('min')||'',max:this.getAttribute('max')||'',step:this.getAttribute('step')||''}}`

const READ_VALUE_FN =`function(){
  if(this.isContentEditable) return this.innerText;
  if(this.value!==undefined&&this.value!==null) return String(this.value);
  return this.textContent||'';
}`

const READ_CHECKED_FN = `function(){
  if('checked' in this && this.type!==undefined) return !!this.checked;
  return this.getAttribute('aria-checked')==='true';
}`

const ELEMENT_STATE_FN = `function(){
  return {
    tag:(this.tagName||'').toLowerCase(),
    type:this.type||'',
    disabled:!!this.disabled||this.getAttribute('aria-disabled')==='true',
    readOnly:!!this.readOnly,
    editable:!!this.isContentEditable,
    role:((this.getAttribute&&this.getAttribute('role'))||'').toLowerCase(),
    popup:!!(this.getAttribute&&(this.getAttribute('aria-haspopup')||this.getAttribute('aria-autocomplete')||this.getAttribute('list'))),
  };
}`

export interface ResolvedInputTarget {
  session: ProtocolApi
  backendNodeId: number
}

/**
 * The action layer over a page's refs. Mouse/scroll dispatch on the element's (frame) session
 * in that session's coordinates; keyboard dispatches on the page session against whatever the
 * focus moved to — the asymmetry CDP requires for OOPIFs (a no-op on the main frame).
 */
export class Input {
  constructor(
    private readonly observer: Observer,
    private readonly page: PagePort,
  ) {}

  async click(ref: string, opts: ClickOptions = {}): Promise<ClickOutcome> {
    const target = await this.observer.resolveRef(ref)
    return this.clickNode(target.session, target.backendNodeId, opts)
  }

  /** Click a node already resolved by the caller (the custom-combobox helper finds options in the page, not by ref). */
  async clickResolved(target: ResolvedInputTarget, opts: ClickOptions = {}): Promise<ClickOutcome> {
    return this.clickNode(target.session, target.backendNodeId, opts)
  }

  private async clickNode(
    session: ProtocolApi,
    backendNodeId: number,
    opts: ClickOptions = {},
  ): Promise<ClickOutcome> {
    // Parity #6: wait (<= 1.5 s) for the target to be visible, enabled, stable and uncovered; the checks below still run after.
    const readiness = await waitActionable(session, backendNodeId, { gate: opts.gate })
    // R101 W-GAPS-A (gap 2.2): what a person cannot see (hidden, see-through, under 4 px, gone) is never clicked, and never by script. A checkbox / radio whose own input is
    // hidden is pressed through its VISIBLE label (the press is still bound to the input: it must land on that label).
    if (!readiness.actionable && (readiness.reason === 'hidden' || readiness.reason === 'detached')) {
      return this.clickHidden(session, backendNodeId, opts)
    }
    await this.assertEnabled(session, backendNodeId)
    opts.gate?.('check')
    await scrollIntoView(session, backendNodeId)
    let target: { x: number; y: number; box: ElementBox } | undefined
    try {
      target = await getElementTarget(session, backendNodeId)
    } catch {
      target = undefined
    }
    // No geometry (hidden / zero-size / display:none right after the snapshot): never a scripted .click() on a node nobody can see.
    if (!target) throw new CdpToolError('target_changed', NOT_VISIBLE_MESSAGE)
    return this.pressNode(session, backendNodeId, { x: target.x, y: target.y }, opts, undefined, target.box)
  }

  /**
   * CLICKMARK (founder, 10 Dec): tells the browser's pointer overlay what is about to be clicked, typed into or selected, so the person sees WHERE and WHAT. Decoration only: never
   * awaited and never thrown. Without a box (a select or a value set by script measures nothing), ONE content-quads read is started and not waited for.
   */
  private mark(session: ProtocolApi, backendNodeId: number, kind: TargetMark['kind'], box?: ElementBox): void {
    const page = this.page
    if (typeof page.showTarget !== 'function') return
    const show = (b?: ElementBox): void => {
      try {
        page.showTarget?.(session, b ? { kind, box: b } : { kind })
      } catch {
        // decoration
      }
    }
    if (box || kind === 'end') return show(box)
    try {
      void Promise.resolve(session.DOM.getContentQuads({ backendNodeId })).then(
        (r) => {
          const q = r?.quads?.[0] as unknown as number[] | undefined
          if (q && q.length >= 8) show(boxOfQuad(q))
        },
        () => undefined,
      )
    } catch {
      // decoration
    }
  }

  /** The press itself: hit test at the centre, the delivery probe, the press guard, a re-check after the pointer arrived, the press. `boundId` is what was checked and approved. */
  private async pressNode(
    session: ProtocolApi,
    backendNodeId: number,
    center: { x: number; y: number },
    opts: ClickOptions,
    recheck?: () => Promise<void>,
    box?: ElementBox,
  ): Promise<ClickOutcome> {
    await this.assertHit(session, backendNodeId, center)
    // Delivery check: a hidden window can swallow the first CDP mouse event (the harness saw it). A probe armed BEFORE the click says
    // whether any trusted mouse event reached the page; only when none did is the click dispatched ONE more time (never when it landed,
    // never twice more), and a probe that cannot be read (navigation, dialog, gone node) counts as landed. See click-probe.ts.
    const probe = await armClickProbe(session, backendNodeId)
    // R101 W-GAPS-A (gaps 2.1 / N3): the press must hit what was checked. Armed AFTER the probe (it must see the event the guard may stop).
    const guard = await armPressGuard(session, backendNodeId, 'strict')
    const dispatch = (): Promise<void> =>
      dispatchClick(session, center.x, center.y, mouseButton(opts.button), opts.clickCount ?? 1, 0, opts.gate, async () => {
        await this.assertPressTarget(session, backendNodeId, center, 'strict')
        await recheck?.()
      })
    try {
      this.mark(session, backendNodeId, 'click', box)
      await dispatch()
      await this.assertPressLanded(guard)
      if (!probe) return { method: 'mouse', point: center }
      let state = await probe.read(CLICK_GRACE_MS, false)
      if (state !== 'missed') return { method: 'mouse', point: center }
      // Not seen. Still the same target under the same point? (The page may have changed while the event was lost.)
      await this.assertHit(session, backendNodeId, center)
      await dispatch() // the gate inside is the Stop check: a stopped run never gets the second click
      await this.assertPressLanded(guard)
      state = await probe.read(CLICK_GRACE_MS, true)
      return { method: 'mouse', point: center, retried: true, landed: state !== 'missed' }
    } finally {
      await probe?.dispose()
      guard?.dispose()
    }
  }

  /** A press at a point to focus a field (typing): same guard, but a transparent wrapper may take the focusing click; a button or link that is not the field never may. */
  private async pressPoint(
    session: ProtocolApi,
    backendNodeId: number,
    point: { x: number; y: number },
    clickCount: number,
    gate: WriteGate | undefined,
  ): Promise<void> {
    const guard = await armPressGuard(session, backendNodeId, 'activating')
    try {
      await dispatchClick(session, point.x, point.y, 'left', clickCount, 0, gate, () => this.assertPressTarget(session, backendNodeId, point, 'activating'))
      await this.assertPressLanded(guard)
    } finally {
      guard?.dispose()
    }
  }

  /** After the pointer arrived and before the press: the point must still hit the checked element (strict) or at least not a button / link of something else (activating). */
  private async assertPressTarget(
    session: ProtocolApi,
    backendNodeId: number,
    point: { x: number; y: number },
    mode: 'strict' | 'activating',
  ): Promise<void> {
    const hit = await hitTestIsTarget(session, backendNodeId, point.x, point.y)
    if (!hit.ok && (mode === 'strict' || hit.activating)) throw new CdpToolError('target_changed', PRESS_CHANGED_MESSAGE)
  }

  /** The press guard's verdict: a press that landed on something else was cancelled in the page; the click is refused as changed. */
  private async assertPressLanded(guard: PressGuard | undefined): Promise<void> {
    const state = await guard?.read(false)
    if (state && state.wrong > 0) throw new CdpToolError('target_changed', PRESS_CHANGED_MESSAGE)
  }

  /** The target is not visible. A checkbox / radio with a hidden input and a visible label is pressed through that label; anything else is refused (nothing is pressed, nothing scripted). */
  private async clickHidden(session: ProtocolApi, backendNodeId: number, opts: ClickOptions): Promise<ClickOutcome> {
    const label = await this.visibleLabelOf(session, backendNodeId)
    if (label !== undefined) {
      opts.gate?.('check')
      await scrollIntoView(session, label)
      const on = await getElementTarget(session, label).catch(() => undefined)
      if (on) return this.pressNode(session, backendNodeId, { x: on.x, y: on.y }, opts, undefined, on.box)
    } else if (await this.seeThroughFaceHolds(session, backendNodeId, true)) {
      // R101 SEECLICK: a see-through native button laid over a visible face with the same words: the person presses exactly this control. Same press path, same node,
      // and the face is looked at again after the pointer arrived (a page that rewrites the face in between gets target_changed).
      const on = await getElementTarget(session, backendNodeId).catch(() => undefined)
      if (on) return this.pressNode(session, backendNodeId, { x: on.x, y: on.y }, opts, async () => {
        if (!(await this.seeThroughFaceHolds(session, backendNodeId, false))) throw new CdpToolError('target_changed', PRESS_CHANGED_MESSAGE)
      }, on.box)
    }
    throw new CdpToolError('target_changed', NOT_VISIBLE_MESSAGE)
  }

  /** The page-side verdict of SEE_THROUGH_FACE_FN for this node (false when the page cannot answer). */
  private async seeThroughFaceHolds(session: ProtocolApi, backendNodeId: number, scroll: boolean): Promise<boolean> {
    try {
      if (scroll) await scrollIntoView(session, backendNodeId)
      const objectId = await resolveObjectId(session, backendNodeId)
      const out = (await session.Runtime.callFunctionOn({ functionDeclaration: SEE_THROUGH_FACE_FN, objectId, returnByValue: true })) as { result?: { value?: unknown } } | undefined
      return out?.result?.value === true
    } catch {
      return false
    }
  }

  /** The visible <label> of a checkbox / radio input (backend node id), or undefined. */
  private async visibleLabelOf(session: ProtocolApi, backendNodeId: number): Promise<number | undefined> {
    try {
      const objectId = await resolveObjectId(session, backendNodeId)
      const found = await session.Runtime.callFunctionOn({ functionDeclaration: VISIBLE_LABEL_FN, objectId })
      const labelObject = found?.result?.objectId as string | undefined
      if (!labelObject) return undefined
      const described = await session.DOM.describeNode({ objectId: labelObject })
      const id = described?.node?.backendNodeId
      return typeof id === 'number' ? id : undefined
    } catch {
      return undefined
    }
  }

  async hover(ref: string, opts: ActionOptions = {}): Promise<void> {
    const { session, backendNodeId } = await this.observer.resolveRef(ref)
    opts.gate?.('check')
    await scrollIntoView(session, backendNodeId)
    const { x, y } = await getElementCenter(session, backendNodeId)
    await dispatchHover(session, x, y, opts.gate)
  }

  /**
   * Replace (default) or append to a field's value, then verify what the page actually holds.
   * Focus comes from a real, hit-tested click so shadow-DOM/custom inputs behave like a user's.
   */
  async fill(
    ref: string,
    value: string,
    opts: ActionOptions & { clear?: boolean } = {},
  ): Promise<TypeOutcome> {
    const { session, backendNodeId } = await this.observer.resolveRef(ref)
    return this.fillNode(session, backendNodeId, value, opts)
  }

  private async fillNode(
    session: ProtocolApi,
    backendNodeId: number,
    value: string,
    opts: ActionOptions & { clear?: boolean } = {},
  ): Promise<TypeOutcome> {
    try {
      return await this.fillMarked(session, backendNodeId, value, opts)
    } finally {
      // CLICKMARK: the text is in (or the fill stopped): the overlay lets the field's mark go
      this.mark(session, backendNodeId, 'end')
    }
  }

  private async fillMarked(
    session: ProtocolApi,
    backendNodeId: number,
    value: string,
    opts: ActionOptions & { clear?: boolean } = {},
  ): Promise<TypeOutcome> {
    const readiness = await waitActionable(session, backendNodeId, { gate: opts.gate })
    // R101 W-GAPS-A (gap 2.2): typing goes only into a field a person could see
    if (!readiness.actionable && (readiness.reason === 'hidden' || readiness.reason === 'detached')) {
      throw new CdpToolError('target_changed', NOT_VISIBLE_MESSAGE)
    }
    const state = await this.assertEnabled(session, backendNodeId)
    if (state.tag === 'select') {
      throw new CdpToolError(
        'invalid_args',
        'This element is a <select>; use act kind "select" with an option label or value.',
      )
    }
    if (isNonTextInput(state)) {
      throw new CdpToolError(
        'invalid_args',
        `This element is an <input type="${state.type}">; use check/uncheck/click instead of typing into it.`,
      )
    }
    // BU2: a read-only field takes no typing (a native date / slider / colour set by script would also get around the lock). A read-only box that is a picker (combobox, popup, list) is left to the old path.
    if (state.tag === 'input' && state.readOnly && !state.popup && state.role !== 'combobox') {
      throw new CdpToolError('element_not_interactable', 'The field is read-only: the page does not accept typed text here. Nothing was changed.')
    }
    if (state.tag === 'input' && (state.type === 'range' || state.type === 'color')) {
      return this.fillValueControl(session, backendNodeId, state.type, value, opts)
    }
    // Which editor is this (textarea, contenteditable, Gmail, Notion, Slack, Docs ...)? One page-side read. A single-line <input> is
    // never a rich-text editor, so it skips the read.
    const editor =
      state.tag === 'input' ? undefined : await detectEditor(session, backendNodeId).catch(() => undefined)
    // SEC fix (16 Nov): fill / type only go into something that takes text. Focusing is done with a real mouse click, so a button, link or
    // menu item here would be PRESSED (an e-mail was deleted that way). Refused before any input, with nothing sent.
    if (!isTypable(state, editor)) {
      throw new CdpToolError('invalid_args', notATextField(state))
    }
    // A line break is typed as text into a textarea / editable region and refused everywhere else: in a single-line control it
    // would be an Enter (submit / send). Refused before the click and the clear, so nothing on the page is touched.
    const multiline = state.tag === 'textarea' || state.editable || (editor !== undefined && editor.kind !== 'input')
    if (hasLineBreak(value) && !multiline) {
      throw new CdpToolError('invalid_args', LINE_BREAK_REFUSAL)
    }
    if (state.tag === 'input' && TEMPORAL_TYPES.has(state.type)) {
      return this.fillTemporal(session, backendNodeId, state.type as TemporalType, value, opts)
    }
    const replace = opts.clear !== false
    const before = replace ? '' : await getInputValue(session, backendNodeId)

    opts.gate?.('check')
    await scrollIntoView(session, backendNodeId)

    // A real click is the most reliable way to focus shadow-DOM/custom inputs.
    let coords: { x: number; y: number } | undefined
    let box: ElementBox | undefined
    try {
      const at = await getElementTarget(session, backendNodeId)
      coords = { x: at.x, y: at.y }
      box = at.box
    } catch {
      coords = undefined
    }
    // CLICKMARK: the field is marked for the person while the text goes in
    this.mark(session, backendNodeId, 'type', box)
    if (coords) {
      // Only a button / link at the click point changes anything (a Send button inside a composer, or on top of the field): a click would PRESS it,
      // so the field is focused by script instead. Anything else (the field itself, a label, a styled wrapper, a transparent overlay) is clicked as
      // before: refusing a covered centre here turned working fills on real pages into errors.
      const hit = await hitTestIsTarget(session, backendNodeId, coords.x, coords.y)
      if (hit.activating) {
        coords = undefined
        opts.gate?.()
        await focusElement(session, backendNodeId)
      } else {
        await this.pressPoint(session, backendNodeId, coords, 1, opts.gate)
      }
    } else {
      opts.gate?.()
      await focusElement(session, backendNodeId)
    }

    const keys = await this.pageSession()
    if (editor && editor.kind !== 'input') {
      // Rich-text path (editors.ts): clear editor-safely, one Input.insertText per paragraph (breaks as text, never Enter), verify the
      // editor's own text, fall back to the other break style and then to keys; Google Docs is typed and reported unverified.
      return writeEditorText({ session, keys, backendNodeId, editor, text: value, replace, gate: opts.gate })
    }
    // a combobox that moved focus to an overlay input: type there and read THAT input back
    const moved = (await callOnElement(session, backendNodeId, MOVED_FN).catch(() => false)) === true
    const overlayBefore = moved ? String(((await session.Runtime.evaluate({ expression: ACTIVE_VALUE_EXPR, returnByValue: true }).catch(() => undefined)) as { result?: { value?: unknown } } | undefined)?.result?.value ?? '') : ''
    if (replace) {
      await clearField(keys, opts.gate)
      if (!moved && coords && (await getInputValue(session, backendNodeId))) {
        // Still populated — triple-click to select all, then overwrite.
        await this.pressPoint(session, backendNodeId, coords, 3, opts.gate)
        await clearField(keys, opts.gate)
      }
    } else if (!moved && before) {
      // F4: append after what the field holds, never at the point the focusing click happened to land on
      const placed = (await callOnElement(session, backendNodeId, CARET_TO_END_FN).catch(() => false)) === true
      if (!placed) await pressCombo(keys, 'End', opts.gate)
    }
    await typeText(keys, value, opts.gate, { multiline })
    if (moved) {
      const read = (await session.Runtime.evaluate({ expression: ACTIVE_VALUE_EXPR, returnByValue: true }).catch(() => undefined)) as { result?: { value?: unknown } } | undefined
      const actual = String(read?.result?.value ?? '')
      const expected = replace ? value : overlayBefore + value
      return { verified: sameValue(actual, expected), expectedLength: expected.length, actualLength: actual.length, actual, overlay: true }
    }
    return this.verifyValue(session, backendNodeId, before, value, replace)
  }

  /**
   * <input type=date|time|datetime-local|month|week>: focus the host (trusted DOM focus), then set the value through
   * the native setter and fire input + change, which is what frameworks (React included) listen to. Typing digits into
   * the locale-ordered segments is unreliable. The value is read back and verified; the browser sanitises values it
   * cannot parse to "" so a wrong format shows up as verified:false rather than a silent no-op.
   */
  private async fillTemporal(
    session: ProtocolApi,
    backendNodeId: number,
    type: TemporalType,
    value: string,
    opts: ActionOptions,
  ): Promise<TypeOutcome> {
    const normalized = normalizeTemporalValue(type, value)
    if (normalized === undefined) {
      throw new CdpToolError(
        'invalid_args',
        `"${value.slice(0, 40)}" is not a valid value for <input type="${type}">. Use ${TEMPORAL_FORMATS[type]}.`,
      )
    }
    opts.gate?.('check')
    await scrollIntoView(session, backendNodeId)
    this.mark(session, backendNodeId, 'type')
    opts.gate?.()
    await focusElement(session, backendNodeId).catch(() => {})
    const actual = String(
      (await callOnElement(session, backendNodeId, SET_TEMPORAL_FN, [normalized])) ?? '',
    )
    return {
      verified: actual === normalized,
      expectedLength: normalized.length,
      actualLength: actual.length,
      actual,
    }
  }

  /**
   * BU2 (R101): <input type=range|color> take a VALUE through fill / type. Ported in idea from browser-use 0.13 (MIT) browser_use/browser/watchdogs/default_action_watchdog.py
   * lines 1620-1757 (`_requires_direct_value_assignment` lists range and color; `_set_value_directly` sets them with the native value setter and dispatches input + change, React
   * included). Changed: a RANGE is first moved the way a person moves it (focus, then arrow keys / Home / End through the trusted keyboard path, so the page's own handlers and
   * a React-controlled slider see real key events); only when the distance is long (more than MAX_ARROWS steps), the step is "any", or the keys did not land, the native setter is used
   * with input + change. A COLOUR has no keyboard path (its picker is a native dialog), so it is always the setter. Every path reads the value back; the result says what the control now holds.
   */
  private async fillValueControl(
    session: ProtocolApi,
    backendNodeId: number,
    type: 'range' | 'color',
    value: string,
    opts: ActionOptions,
  ): Promise<TypeOutcome> {
    const asked = value.trim()
    let wanted: string
    if (type === 'color') {
      const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(asked)
      if (!m) throw new CdpToolError('invalid_args', `"${asked.slice(0, 40)}" is not a colour value for <input type="color">. Use #RRGGBB (e.g. #ff8800).`)
      const hex = (m[1] as string).toLowerCase()
      wanted = `#${hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex}`
    } else {
      if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(asked)) throw new CdpToolError('invalid_args', `"${asked.slice(0, 40)}" is not a number for <input type="range">. Use a plain number inside its min / max.`)
      wanted = String(Number(asked))
    }
    opts.gate?.('check')
    await scrollIntoView(session, backendNodeId)
    this.mark(session, backendNodeId, 'type')
    let method: TypeOutcome['method'] = 'setter'
    let note: string | undefined
    if (type === 'range') {
      const info = (await callOnElement(session, backendNodeId, RANGE_INFO_FN)) as { value: string; min: string; max: string; step: string }
      const cur = Number(info.value)
      const min = info.min === '' ? 0 : Number(info.min)
      const max = info.max === '' ? 100 : Number(info.max)
      const step = info.step === '' ? 1 : info.step === 'any' ? 0 : Number(info.step)
      const target = Math.min(max, Math.max(min, Number(wanted)))
      const n = step > 0 && Number.isFinite(cur) && Number.isFinite(step) ? Math.round((target - cur) / step) : NaN
      const useKeys = Number.isFinite(n) && (Math.abs(n) <= MAX_ARROWS || target === min || target === max)
      if (useKeys) {
        opts.gate?.()
        await focusElement(session, backendNodeId).catch(() => {})
        const keys = await this.pageSession()
        if (n !== 0) {
          if (target === min && n < 0) await pressCombo(keys, 'Home', opts.gate)
          else if (target === max && n > 0) await pressCombo(keys, 'End', opts.gate)
          else for (let i = 0; i < Math.abs(n); i++) await pressCombo(keys, n > 0 ? 'ArrowRight' : 'ArrowLeft', opts.gate)
        }
        const after = String((await callOnElement(session, backendNodeId, READ_VALUE_FN)) ?? '')
        if (Number(after) === Number(wanted)) {
          return { verified: true, expectedLength: wanted.length, actualLength: after.length, actual: after, held: after, asked, method: 'arrows' }
        }
        // the keys did not land on it (the page rewrote the value, or the asked number is off the step grid): the setter below says what the control ends up holding
        note = 'The arrow keys did not reach the value; it was set directly.'
      }
    }
    opts.gate?.()
    await focusElement(session, backendNodeId).catch(() => {})
    const actual = String((await callOnElement(session, backendNodeId, SET_TEMPORAL_FN, [wanted])) ?? '')
    const verified = type === 'color' ? actual.toLowerCase() === wanted : Number(actual) === Number(wanted)
    return { verified, expectedLength: wanted.length, actualLength: actual.length, actual, held: actual, asked, method, ...(note ? { note } : {}) }
  }

  async focus(ref: string, opts: ActionOptions = {}): Promise<void> {
    const { session, backendNodeId } = await this.observer.resolveRef(ref)
    opts.gate?.('check')
    await scrollIntoView(session, backendNodeId)
    // CLICKMARK: a field focused by script (and the key a ref'd press sends to it): no mouse moves, so the pointer is led there and the field ringed, as for a select
    this.mark(session, backendNodeId, 'select')
    opts.gate?.()
    await focusElement(session, backendNodeId)
  }

  /** Types into the element (appending): focus by hit-tested click, then per-char key events. */
  async type(
    ref: string,
    text: string,
    opts: ActionOptions & { clear?: boolean } = {},
  ): Promise<TypeOutcome> {
    return this.fill(ref, text, { ...opts, clear: opts.clear === true })
  }

  /** Presses a key or combo on the page session; with a ref, focuses that element first. */
  async press(
    key: string,
    ref?: string,
    opts: ActionOptions = {},
  ): Promise<void> {
    if (ref) await this.focus(ref, opts)
    const session = await this.pageSession()
    await pressCombo(session, key, opts.gate)
  }

  /** The options of a native <select> (BU1): read only, nothing is clicked or changed. */
  async listSelectOptions(ref: string): Promise<{ options: string[]; count: number; current: string; multiple: boolean }> {
    const { session, backendNodeId } = await this.observer.resolveRef(ref)
    const listed = (await callOnElement(session, backendNodeId, SELECT_LIST_FN)) as { options: string[]; count: number; current: string; multiple: boolean } | null
    return listed ?? { options: [], count: 0, current: '', multiple: false }
  }

  async selectOption(
    ref: string,
    value: string,
    opts: ActionOptions & { hideValues?: boolean } = {},
  ): Promise<{ label: string; value: string }> {
    // EXEC5a (nanobrowser text.ts setSelect, Apache-2.0): the options of a sensitive select (saved cards, accounts) are never printed, in an error or in the read-back
    const hide = opts.hideValues === true
    const { session, backendNodeId } = await this.observer.resolveRef(ref)
    const state = await this.assertEnabled(session, backendNodeId)
    if (state.tag !== 'select') {
      throw new CdpToolError(
        'invalid_args',
        'select only works on <select> elements. Use click for custom dropdowns.',
      )
    }
    opts.gate?.()
    // CLICKMARK: a native select is set by script (nothing moves the pointer): the overlay still shows the person which field changes
    this.mark(session, backendNodeId, 'select')
    const picked = (await callOnElement(session, backendNodeId, SELECT_OPTION_FN, [value])) as
      | { ok: true; label: string; value: string; index: number }
      | { ok: false; several: boolean; options: string[]; count: number }
      | null
    if (!picked || picked.ok === false) {
      const list = !hide && picked && picked.options.length ? ` Options: ${picked.options.map((o) => JSON.stringify(o.slice(0, 80))).join(' | ')}${picked.count > picked.options.length && !picked.several ? ' | ...' : ''}` : ''
      throw new CdpToolError(
        'element_not_found',
        `${picked?.several ? 'Several options start with' : 'No option matches'} "${hide ? '(masked)' : value.slice(0, 120)}" (by value or label, case-insensitive, or a unique start of a label).${list}`,
      )
    }
    // read back AFTER the page had a moment to react: a framework-controlled select that resets itself must not be reported as chosen
    await new Promise((resolve) => setTimeout(resolve, 120))
    const now = (await callOnElement(session, backendNodeId, SELECT_READ_FN).catch(() => undefined)) as { index: number; label: string; value: string } | null | undefined
    if (now && now.index !== picked.index) {
      throw new CdpToolError('element_not_found', hide ? 'The page changed the selection back (the options of this field are not shown). Nothing else was changed.' : `The page changed the selection back: the select now shows "${now.label.slice(0, 80)}", not "${picked.label.slice(0, 80)}". Nothing else was changed.`)
    }
    return { label: picked.label, value: picked.value }
  }

  async check(ref: string, opts: ActionOptions = {}): Promise<boolean> {
    return this.setChecked(ref, true, opts)
  }

  async uncheck(ref: string, opts: ActionOptions = {}): Promise<boolean> {
    return this.setChecked(ref, false, opts)
  }

  /** R101 RA-3: the state of a checkbox / radio / switch right now (read-only); undefined when the element is not one. */
  async readToggle(ref: string): Promise<boolean | undefined> {
    const { session, backendNodeId } = await this.observer.resolveRef(ref)
    if ((await callOnElement(session, backendNodeId, READ_TOGGLE_FN)) !== true) return undefined
    return Boolean(await callOnElement(session, backendNodeId, READ_CHECKED_FN))
  }

  private async setChecked(
    ref: string,
    desired: boolean,
    opts: ActionOptions,
  ): Promise<boolean> {
    const { session, backendNodeId } = await this.observer.resolveRef(ref)
    // SEC fix (16 Nov): check / uncheck CLICK the element, so they only go to a checkbox / radio / switch, never a button or link.
    if ((await callOnElement(session, backendNodeId, READ_TOGGLE_FN)) !== true) {
      throw new CdpToolError('invalid_args', 'That element is not a checkbox, radio button or switch, so check / uncheck would only click it. Use act click to press a button or link.')
    }
    const current = await callOnElement(session, backendNodeId, READ_CHECKED_FN)
    if (Boolean(current) !== desired) {
      await this.clickNode(session, backendNodeId, opts)
    }
    const after = await callOnElement(session, backendNodeId, READ_CHECKED_FN)
    if (Boolean(after) !== desired) {
      throw new CdpToolError(
        'element_not_interactable',
        `Clicking did not ${desired ? 'check' : 'uncheck'} the element; its state is still ${
          after ? 'checked' : 'unchecked'
        }.`,
      )
    }
    return desired
  }

  async uploadFile(
    ref: string,
    files: string[],
    opts: ActionOptions = {},
  ): Promise<void> {
    const { session, backendNodeId } = await this.observer.resolveRef(ref)
    opts.gate?.()
    this.mark(session, backendNodeId, 'select') // CLICKMARK: the file field (a hidden one has no box and is not marked)
    await session.DOM.setFileInputFiles({ files, backendNodeId })
  }

  async drag(
    sourceRef: string,
    targetRef: string,
    opts: ActionOptions = {},
  ): Promise<DragResult> {
    const source = await this.observer.resolveRef(sourceRef)
    const target = await this.observer.resolveRef(targetRef)
    if (source.session !== target.session) {
      throw new CdpToolError(
        'invalid_args',
        'Drag across frame sessions is not supported.',
      )
    }
    opts.gate?.('check')
    await scrollIntoView(source.session, source.backendNodeId)
    await scrollIntoView(target.session, target.backendNodeId)
    const from = await getElementCenter(source.session, source.backendNodeId)
    const to = await getElementCenter(target.session, target.backendNodeId)
    await this.assertHit(source.session, source.backendNodeId, from)
    await dispatchDrag(source.session, from, to, opts.gate)
    return { from, to }
  }

  async scroll(
    direction: ScrollDirection,
    amount = 3,
    ref?: string,
    opts: ActionOptions = {},
  ): Promise<ScrollOutcome> {
    const pixels = amount * 120
    const deltaX =
      direction === 'left' ? -pixels : direction === 'right' ? pixels : 0
    const deltaY =
      direction === 'up' ? -pixels : direction === 'down' ? pixels : 0
    if (deltaX === 0 && deltaY === 0) return { scrolled: false }

    if (ref) {
      const { session, backendNodeId } = await this.observer.resolveRef(ref)
      // TRUE TARGET: the wheel goes to the middle of the part of the container a person can see (a container taller than the screen or partly below it had its
      // centre off the page: the wheel scrolled nothing and the pointer glided out of the page); nothing of it on screen: it is scrolled into view first
      const view = await cssViewport(session)
      let at = await getElementTarget(session, backendNodeId)
      let point = visibleCentre(at.box, view)
      if (!point) {
        await scrollIntoView(session, backendNodeId)
        at = await getElementTarget(session, backendNodeId)
        point = visibleCentre(at.box, view) ?? { x: at.x, y: at.y }
      }
      await dispatchScroll(session, point.x, point.y, deltaX, deltaY, opts.gate)
      return { scrolled: true }
    }

    const session = await this.pageSession()
    // TRUE TARGET: the middle of the page in CSS px (the old layoutViewport is in DEVICE px: on a 2x screen its half is the bottom-right corner, where the wheel then went)
    const view = await cssViewport(session)
    const x = view.width / 2
    const y = view.height / 2
    const before = await getWindowScrollPosition(session)
    // Primary: scroll the window directly (instant, applied synchronously). On a background tab with an
    // out-of-process iframe a wheel event can take ~0.4 s+ to take effect (harness), and a wheel is only
    // needed when the window itself does not move because an inner container owns the scrolling.
    opts.gate?.()
    await fallbackWindowScroll(session, deltaX, deltaY)
    let after = await pollScrollPosition(session, before, deltaX, deltaY, 90)
    if (!didScrollInExpectedDirection(before, after, deltaX, deltaY)) {
      // Window did not move: the scrollable thing is a container under the viewport center, which a wheel reaches.
      await dispatchScroll(session, x, y, deltaX, deltaY, opts.gate)
      after = await pollScrollPosition(session, before, deltaX, deltaY, 300)
    }
    return {
      scrolled: after.x !== before.x || after.y !== before.y,
      before,
      after,
    }
  }

  private async pageSession(): Promise<ProtocolApi> {
    return (await this.page.getSession()).session
  }

  private async assertEnabled(
    session: ProtocolApi,
    backendNodeId: number,
  ): Promise<ElementState> {
    const state = (await callOnElement(
      session,
      backendNodeId,
      ELEMENT_STATE_FN,
    )) as ElementState
    if (state.disabled) {
      throw new CdpToolError(
        'element_not_interactable',
        'The element is disabled.',
      )
    }
    return state
  }

  private async assertHit(
    session: ProtocolApi,
    backendNodeId: number,
    point: { x: number; y: number },
  ): Promise<void> {
    const hit = await hitTestIsTarget(session, backendNodeId, point.x, point.y)
    if (!hit.ok) {
      throw new CdpToolError(
        'element_not_interactable',
        `The target is not clickable at its center: ${hit.coveredBy ?? 'another element'} is on top of it. Scroll, close the overlay, or pick another element.`,
      )
    }
  }

  private async verifyValue(
    session: ProtocolApi,
    backendNodeId: number,
    before: string,
    typed: string,
    replaced: boolean,
  ): Promise<TypeOutcome> {
    const expected = replaced ? typed : before + typed
    let actual = ''
    try {
      actual = String(
        (await callOnElement(session, backendNodeId, READ_VALUE_FN)) ?? '',
      )
    } catch {
      return {
        verified: false,
        expectedLength: expected.length,
        actualLength: 0,
        actual: '',
      }
    }
    return {
      verified: sameValue(actual, expected),
      expectedLength: expected.length,
      actualLength: actual.length,
      actual,
    }
  }
}

interface ElementState {
  tag: string
  type: string
  disabled: boolean
  readOnly: boolean
  editable: boolean
  role?: string
  /** aria-haspopup / aria-autocomplete / list: a read-only box of this kind is a picker that opens something (typing goes to what it opens) */
  popup?: boolean
}

// BU2: 'range' and 'color' are no longer here: they take a value through fillValueControl (the refusal that left a price slider unsettable is gone)
const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'image',
  'file',
])

function isNonTextInput(state: ElementState): boolean {
  return state.tag === 'input' && NON_TEXT_INPUT_TYPES.has(state.type)
}

const ACTIVATING_ROLE_ATTRS = new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'treeitem', 'option'])
const TEXT_ROLE_ATTRS = new Set(['textbox', 'searchbox', 'spinbutton'])

/** Does the element take typed text? (a button / link never does, even inside a contenteditable region) */
function isTypable(state: ElementState, _editor: { kind: string } | undefined): boolean {
  const role = state.role ?? ''
  // Only what is POSITIVELY a press control is refused (a button, link, summary, or an element with a press role, unless it is an editable
  // text role). A label, wrapper <div>, custom or styled input is not known to be one: it is clicked to focus and typed into, as before.
  // (a <button> / link inside a contenteditable region reports isContentEditable too: it is still a button)
  if (state.tag === 'button' || state.tag === 'a' || state.tag === 'summary') return false
  if (state.tag === 'input' || state.tag === 'textarea' || state.editable || TEXT_ROLE_ATTRS.has(role)) return true
  return !ACTIVATING_ROLE_ATTRS.has(role)
}

/** Plain words only: the message is not enveloped as page text, so no element name goes into it. */
function notATextField(state: ElementState): string {
  const what = state.tag === 'button' || state.role === 'button' ? 'a button' : state.tag === 'a' || state.role === 'link' ? 'a link' : 'not a text field'
  return `That element is ${what === 'not a text field' ? 'not a text field' : `${what}, not a text field`}: typing into it would press it. Use act click to press a button or link.`
}

/** Whether check / uncheck may click this element: a checkbox, radio button or switch (native or ARIA), or a custom control of plain elements; never a button, link or press role. */
const READ_TOGGLE_FN = `function(){
  var t=(this.tagName||'').toLowerCase();
  var r=((this.getAttribute&&this.getAttribute('role'))||'').toLowerCase();
  if(t==='input'){var ty=String(this.type||'').toLowerCase();if(ty==='checkbox'||ty==='radio')return true;return !(ty==='submit'||ty==='button'||ty==='image'||ty==='reset'||ty==='file'||ty==='range'||ty==='color')}
  if(r==='checkbox'||r==='switch'||r==='radio'||r==='menuitemcheckbox'||r==='menuitemradio'||!!(this.hasAttribute&&this.hasAttribute('aria-checked')))return true;
  // a button, link, summary or press role is refused; a custom control made of plain elements (styled label, div, icon) is toggled by clicking it
  return !(t==='button'||t==='a'||t==='summary'||r==='button'||r==='link'||r==='menuitem'||r==='tab');
}`

/** Whitespace and dashes are ignored: card/phone inputs reformat what was typed. */
function sameValue(actual: string, expected: string): boolean {
  if (actual === expected) return true
  const normalize = (s: string) => s.replace(/[\s-]/g, '')
  return normalize(actual) === normalize(expected)
}

function mouseButton(button: ClickOptions['button']): MouseButton {
  if (button === 'middle' || button === 'right') return button
  return 'left'
}

/** Reads the window scroll offset every 30 ms until it moved in the expected direction or `maxMs` passed. */
async function pollScrollPosition(
  session: ProtocolApi,
  before: { x: number; y: number },
  deltaX: number,
  deltaY: number,
  maxMs: number,
): Promise<{ x: number; y: number }> {
  const deadline = Date.now() + maxMs
  let position = await getWindowScrollPosition(session)
  while (
    !didScrollInExpectedDirection(before, position, deltaX, deltaY) &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 30))
    position = await getWindowScrollPosition(session)
  }
  return position
}

async function getWindowScrollPosition(
  session: ProtocolApi,
): Promise<{ x: number; y: number }> {
  const result = await session.Runtime.evaluate({
    expression:
      '({ x: window.scrollX ?? window.pageXOffset ?? 0, y: window.scrollY ?? window.pageYOffset ?? 0 })',
    returnByValue: true,
  })
  const value = (result.result?.value ?? {}) as { x?: number; y?: number }
  return {
    x: typeof value.x === 'number' ? value.x : 0,
    y: typeof value.y === 'number' ? value.y : 0,
  }
}

function didScrollInExpectedDirection(
  before: { x: number; y: number },
  after: { x: number; y: number },
  deltaX: number,
  deltaY: number,
): boolean {
  if (deltaX > 0 && after.x > before.x) return true
  if (deltaX < 0 && after.x < before.x) return true
  if (deltaY > 0 && after.y > before.y) return true
  if (deltaY < 0 && after.y < before.y) return true
  return false
}

async function fallbackWindowScroll(
  session: ProtocolApi,
  deltaX: number,
  deltaY: number,
): Promise<void> {
  await session.Runtime.evaluate({
    expression: `window.scrollBy({left:${deltaX},top:${deltaY},behavior:'instant'})`,
    returnByValue: true,
  })
}
