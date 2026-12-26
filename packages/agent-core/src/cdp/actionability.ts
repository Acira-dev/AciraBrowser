// SPDX-License-Identifier: AGPL-3.0-only
// Auto-wait before click / type (parity audit #6). A button that is disabled for 600 ms while a form validates, a modal
// that is still sliding in, a spinner overlay that fades out: today each of these is an instant failure the model has to
// diagnose and retry. A person simply waits a moment. This waits, in the page, until the target is actionable:
//   visible  (has a box, not display:none / visibility:hidden)
//   enabled  (not :disabled, not inside a disabled fieldset, no aria-disabled="true" on it or an ancestor)
//   stable   (same box in two consecutive animation frames: not mid-animation or mid-scroll)
//   receives events (the element at its centre is the target, a descendant, or its label: nothing covers it)
// R101 W-GAPS-A: "visible" also means a person could see it: not see-through (opacity, own and inherited) and at least 4 px each way. A caller that gets "hidden" never clicks
// the node by script; it refuses (or, for a checkbox / radio whose own input is hidden, goes through its visible label).
// The element is scrolled into view first. It never gives up early on a transient state and never waits for long on a
// permanent one: not visible at all is given 300 ms (a late render), everything else 1.5 s; after that the caller's own
// assertions run and report the usual error. One in-page promise per slice, so Stop (the gate) is honoured every 500 ms.

import type { WriteGate } from './errors'
import { resolveObjectId } from './input/geometry'
import type { ProtocolApi } from './protocol'

export const ACTIONABLE_TIMEOUT_MS = 1_500
export const HIDDEN_GRACE_MS = 300
const SLICE_MS = 500
/** How long past its own slice the in-page wait may take before Node stops waiting for it. */
const SLICE_GRACE_MS = 400
const REASONS: ReadonlySet<string> = new Set(['detached', 'hidden', 'disabled', 'moving', 'covered', 'unknown'])

/** A tag name that is safe to put in a message: lowercase letters/digits only, hyphenated (custom) names collapse to one word. */
export function safeTag(tag: string): string {
  if (/^[a-z][a-z0-9]{0,15}$/.test(tag)) return tag
  return tag.includes('-') ? 'custom-element' : 'element'
}

export type NotActionable = 'detached' | 'hidden' | 'disabled' | 'moving' | 'covered' | 'unknown'

export interface ActionableResult {
  actionable: boolean
  waitedMs: number
  /** Why the last check failed (only when `actionable` is false). */
  reason?: NotActionable
  /** Tag name of what covers the target (only for reason "covered"; a tag, never page text). */
  coveredBy?: string
}

/** Runs with `this` = the element. Resolves { ok, reason, coveredBy, waited } and never rejects. */
export const WAIT_ACTIONABLE_FN = `function(sliceMs, graceMs, totalWaited){
  var el=this, start=Date.now(), prev=null, reason='', covered='', centred=false;
  function frame(){
    return new Promise(function(resolve){
      var done=false;
      function fin(){ if(!done){done=true;resolve()} }
      try{ requestAnimationFrame(fin) }catch(e){}
      setTimeout(fin,40);
    });
  }
  function sameBox(a,b){ return Math.abs(a.left-b.left)<=0.5&&Math.abs(a.top-b.top)<=0.5&&Math.abs(a.width-b.width)<=0.5&&Math.abs(a.height-b.height)<=0.5 }
  function hitTag(cx,cy){
    var doc=el.ownerDocument, lx=cx, ly=cy, t=doc.elementFromPoint(lx,ly);
    if(!t) return 'nothing';
    for(var g=0;g<12;g++){
      var inner=null;
      if(t.shadowRoot&&t.shadowRoot.elementFromPoint){ inner=t.shadowRoot.elementFromPoint(lx,ly) }
      else if((t.tagName==='IFRAME'||t.tagName==='FRAME')&&t.contentDocument){
        var fr=t.getBoundingClientRect(); lx-=fr.left+t.clientLeft; ly-=fr.top+t.clientTop;
        inner=t.contentDocument.elementFromPoint(lx,ly);
      }
      if(!inner||inner===t) break;
      t=inner;
    }
    for(var n=t;n;n=n.parentNode||n.host){ if(n===el) return '' }
    var l=t.closest?t.closest('label'):null;
    if(l&&l.control===el) return '';
    return (t.tagName||'node').toLowerCase();
  }
  function seeThrough(){
    var o=1;
    for(var n=el;n;n=n.parentNode||n.host){
      if(n.nodeType!==1) continue;
      var v=parseFloat(getComputedStyle(n).opacity);
      if(!isNaN(v)) o*=v;
      if(o<0.05) return true;
    }
    return false;
  }
  function check(){
    if(!el.isConnected) return 'detached';
    var cs=getComputedStyle(el), r=el.getBoundingClientRect();
    if(cs.visibility==='hidden'||cs.display==='none'||!(r.width>0&&r.height>0)) return 'hidden';
    // R101 W-GAPS-A: what a person cannot see is not clickable by the agent: see-through (own opacity times every ancestor's under 5 %), or smaller than 4 px either way.
    if(r.width<4||r.height<4||seeThrough()) return 'hidden';
    if((el.matches&&el.matches(':disabled'))||(el.closest&&el.closest('[aria-disabled="true"]'))) return 'disabled';
    var vw=el.ownerDocument.defaultView||window;
    if(r.bottom<=0||r.right<=0||r.top>=vw.innerHeight||r.left>=vw.innerWidth){
      try{ el.scrollIntoView({block:'center',inline:'center',behavior:'instant'}) }catch(e){}
      r=el.getBoundingClientRect();
    }
    var box={left:r.left,top:r.top,width:r.width,height:r.height};
    var wasPrev=prev; prev=box;
    if(!wasPrev||!sameBox(wasPrev,box)) return 'moving';
    covered=hitTag(r.left+r.width/2,r.top+r.height/2);
    // EXEC4 C2 (browser-use ax.py _point: scrollIntoViewIfNeeded leaves a target that counts as visible at the viewport edge, where a sticky header / cookie bar covers it; centred it is usually clear):
    // a covered target is scrolled to the centre ONCE and re-checked before it counts as covered.
    if(covered&&!centred){
      centred=true;
      try{ el.scrollIntoView({block:'center',inline:'center',behavior:'instant'}) }catch(e){}
      r=el.getBoundingClientRect();
      prev={left:r.left,top:r.top,width:r.width,height:r.height};
      covered=hitTag(r.left+r.width/2,r.top+r.height/2);
    }
    if(covered) return 'covered';
    return '';
  }
  return (async function(){
    for(;;){
      var elapsed=totalWaited+(Date.now()-start);
      try{ reason=check() }catch(e){ return {ok:true,waited:elapsed,reason:'unknown'} }
      if(!reason) return {ok:true,waited:elapsed};
      if(reason==='detached') return {ok:false,reason:reason,waited:elapsed,final:true};
      if(reason==='hidden'&&elapsed>=graceMs) return {ok:false,reason:reason,waited:elapsed,final:true};
      if(Date.now()-start>=sliceMs) return {ok:false,reason:reason,coveredBy:covered||undefined,waited:elapsed};
      await frame();
    }
  })();
}`

/**
 * Waits for the element to become actionable (see the file header). Never throws for a page that cannot answer: the result
 * says what was seen and the caller's existing assertions still run. Throws only what `gate` throws (Stop).
 */
export async function waitActionable(
  session: ProtocolApi,
  backendNodeId: number,
  opts: { gate?: WriteGate; timeoutMs?: number; hiddenGraceMs?: number } = {},
): Promise<ActionableResult> {
  const timeoutMs = opts.timeoutMs ?? ACTIONABLE_TIMEOUT_MS
  const graceMs = opts.hiddenGraceMs ?? HIDDEN_GRACE_MS
  const started = Date.now()
  let last: ActionableResult = { actionable: false, waitedMs: 0, reason: 'unknown' }
  while (Date.now() - started < timeoutMs) {
    opts.gate?.('check')
    const slice = Math.max(100, Math.min(SLICE_MS, timeoutMs - (Date.now() - started)))
    let value: { ok?: boolean; reason?: NotActionable; coveredBy?: string; final?: boolean } | undefined
    try {
      const objectId = await resolveObjectId(session, backendNodeId)
      // The in-page loop runs in the page's own world, so a page that freezes or fakes its clock (a stubbed Date.now / timers) could
      // keep it from ever ending: a Node-side cap per slice makes the wait bounded whatever the page does (as settle.ts does).
      let capTimer: ReturnType<typeof setTimeout> | undefined
      const cap = new Promise<undefined>((resolve) => {
        capTimer = setTimeout(() => resolve(undefined), slice + SLICE_GRACE_MS)
      })
      let result: any
      try {
        result = await Promise.race([
          session.Runtime.callFunctionOn({
            functionDeclaration: WAIT_ACTIONABLE_FN,
            objectId,
            arguments: [{ value: slice }, { value: graceMs }, { value: Date.now() - started }],
            awaitPromise: true,
            returnByValue: true,
          }),
          cap,
        ])
      } finally {
        if (capTimer) clearTimeout(capTimer)
      }
      if (result === undefined) return { actionable: false, waitedMs: Date.now() - started, reason: 'unknown' }
      if (result?.exceptionDetails) return { actionable: false, waitedMs: Date.now() - started, reason: 'unknown' }
      value = result?.result?.value
    } catch {
      // Node gone, page navigating, a transport without these calls: the caller's own checks take over.
      return { actionable: false, waitedMs: Date.now() - started, reason: 'unknown' }
    }
    // Not our answer shape (a transport that does not run page functions): nothing to wait for.
    if (!value || typeof value !== 'object' || typeof value.ok !== 'boolean') return { actionable: true, waitedMs: Date.now() - started }
    if (value.ok) return { actionable: true, waitedMs: Date.now() - started }
    // Everything below came from the page: only known reason codes and a plain HTML tag name get through (a custom element's name is
    // page-chosen text, so it is reported as "custom-element").
    const reason = REASONS.has(String(value.reason)) ? (value.reason as NotActionable) : undefined
    const coveredBy = typeof value.coveredBy === 'string' ? safeTag(value.coveredBy) : undefined
    last = {
      actionable: false,
      waitedMs: Date.now() - started,
      ...(reason ? { reason } : {}),
      ...(coveredBy ? { coveredBy } : {}),
    }
    if (value.final) return last
  }
  return last
}
