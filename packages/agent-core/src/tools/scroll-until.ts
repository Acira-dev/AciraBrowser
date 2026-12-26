// SPDX-License-Identifier: AGPL-3.0-only
// act scroll {until} (parity audit #6): scroll until some text shows up. Long and virtualized lists (inboxes, search results,
// feeds, tables) only render the rows near the viewport, so the model cannot "see" an item three screens down and used to
// guess scroll amounts and re-snapshot after every notch. This scrolls in steps, looks for the text after each step in
// what the page has rendered, and stops at the first hit (the element is centered), at the end of the content, or after
// `maxScrolls` steps. It reports whether the text was found, never the surrounding page text; the model takes a snapshot to
// get a ref for the item.

import type { WriteGate } from '../cdp/errors'
import { callOnElement } from '../cdp/input/geometry'
import type { PageSession } from '../cdp/page-sessions'
import { waitForQuiet } from '../cdp/settle'

export const DEFAULT_MAX_SCROLLS = 25
export const MAX_SCROLLS = 100
const STALL_LIMIT = 2
const TIME_BUDGET_MS = 15_000
const WHEEL_NOTCH_PX = 120

/**
 * Runs with `this` = the scope (document or an element). Finds the first visible element showing `want` and, unless `commit` is
 * false, centers it. `commit:false` is the look-only pass used while a secret scrubber is registered (see scrollUntil): the page must
 * not move for a match that turns out to be (part of) a secret.
 */
const LOOK_FN = `function(want,commit){
  function norm(s){return String(s||'').replace(/\\s+/g,' ').trim().toLowerCase()}
  var w=norm(want); if(!w) return {found:false};
  var scope=this, doc=scope.ownerDocument||scope;
  var root=scope.nodeType===9?(scope.body||scope.documentElement):scope;
  var text=''; try{ text=norm(root.innerText) }catch(e){ text='' }
  var hit=text.indexOf(w)>=0;
  var target=null;
  if(hit){
    var walker=doc.createTreeWalker(root,NodeFilter.SHOW_TEXT,null), n, seen=0;
    while((n=walker.nextNode())&&seen<40000){
      seen++;
      if(norm(n.nodeValue).indexOf(w)>=0){
        var p=n.parentElement;
        if(p&&p.getClientRects().length>0&&getComputedStyle(p).visibility!=='hidden'){ target=p; break }
      }
    }
    if(!target){
      // The text spans several elements: the deepest element whose rendered text contains it.
      var all=root.querySelectorAll('*'), best=null;
      for(var i=0;i<all.length&&i<6000;i++){
        var e=all[i]; if(!e.getClientRects().length) continue;
        var t=''; try{ t=norm(e.innerText) }catch(x){ continue }
        if(t.indexOf(w)>=0&&(!best||best.contains(e))) best=e;
      }
      target=best;
    }
  }
  if(!target){
    var attrs=root.querySelectorAll('[aria-label],[title],[alt],[placeholder]');
    for(var j=0;j<attrs.length&&j<6000;j++){
      var a=attrs[j];
      if(a.getClientRects().length&&(norm(a.getAttribute('aria-label')).indexOf(w)>=0||norm(a.getAttribute('title')).indexOf(w)>=0||norm(a.getAttribute('alt')).indexOf(w)>=0||norm(a.getAttribute('placeholder')).indexOf(w)>=0)){ target=a; break }
    }
  }
  if(!target) return {found:false};
  if(commit!==false){ try{ target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}) }catch(e){} }
  return {found:true};
}`

/** Runs with `this` = the scope. The text LOOK_FN searches (rendered text + the attributes it also matches), for the scrubbed re-check. */
const TEXT_FN = `function(){
  var scope=this, root=scope.nodeType===9?(scope.body||scope.documentElement):scope, out='';
  try{ out=String(root.innerText||'').slice(0,2000000) }catch(e){}
  try{
    var attrs=root.querySelectorAll('[aria-label],[title],[alt],[placeholder]');
    for(var j=0;j<attrs.length&&j<6000&&out.length<2500000;j++){
      var a=attrs[j]; if(!a.getClientRects().length) continue;
      out+=' | '+(a.getAttribute('aria-label')||'')+' | '+(a.getAttribute('title')||'')+' | '+(a.getAttribute('alt')||'')+' | '+(a.getAttribute('placeholder')||'');
    }
  }catch(e){}
  return out;
}`

export interface ScrollUntilArgs {
  direction: 'up' | 'down' | 'left' | 'right'
  amount?: number
  ref?: string
  until: string
  maxScrolls?: number
}

export interface ScrollUntilOptions {
  /**
   * The host's secret scrubber (secrets.ts), when one is registered. Without it, "found" would be a search oracle for a secret the page
   * echoes in text ("does the page contain hunt..."): a match is only believed when the needle is still in the SCRUBBED page text,
   * the same guarantee grep gives.
   */
  scrub?: (text: string) => string
}

export interface ScrollUntilResult {
  text: string
  extra: Record<string, unknown>
}

/**
 * Scrolls the page (or the element `ref`) until `until` is on screen. Every step goes through the normal scroll path
 * (page scroll, or a wheel over the element) with the write gate, so Stop is honoured between steps.
 */
export async function scrollUntil(
  page: PageSession,
  args: ScrollUntilArgs,
  gate: WriteGate,
  describe: (ref: string) => string,
  options: ScrollUntilOptions = {},
): Promise<ScrollUntilResult> {
  const { session } = await page.getSession()
  const needle = args.until
  const max = Math.min(MAX_SCROLLS, Math.max(1, args.maxScrolls ?? DEFAULT_MAX_SCROLLS))
  const scope = args.ref ? await page.observer.resolveRef(args.ref) : undefined

  /** Runs `fn` (`this` = the scope: the ref'd element or the document) and returns its by-value result. */
  const onScope = async (fn: string, fnArgs: unknown[]): Promise<any> => {
    if (scope) return callOnElement(scope.session, scope.backendNodeId, fn, fnArgs)
    const doc = await session.Runtime.evaluate({ expression: 'document', objectGroup: 'acira-scroll-until' })
    const objectId = doc.result?.objectId as string | undefined
    if (!objectId) return undefined
    try {
      const res = await session.Runtime.callFunctionOn({
        functionDeclaration: fn,
        objectId,
        arguments: fnArgs.map((value) => ({ value })),
        returnByValue: true,
      })
      return res?.result?.value
    } finally {
      void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-scroll-until' }).catch(() => undefined)
    }
  }
  const lookOnce = async (commit: boolean): Promise<boolean> => Boolean(((await onScope(LOOK_FN, commit ? [needle] : [needle, false])) as { found?: boolean } | undefined)?.found)
  const squash = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()
  const look = async (): Promise<boolean> => {
    if (!options.scrub) return lookOnce(true)
    // A scrubber is registered: look without moving the page, believe the match only if the needle survives scrubbing, then center it.
    if (!(await lookOnce(false))) return false
    const pageText = String((await onScope(TEXT_FN, [])) ?? '')
    if (!squash(options.scrub(pageText)).includes(squash(needle))) return false
    return lookOnce(true)
  }

  // A virtualized list only renders the rows near the viewport: a step taller than the viewport can jump OVER the row that is
  // looked for. Every step is therefore at most ~90% of the visible height (the caller's "amount" can only make it smaller).
  const visiblePx = await (scope
    ? (callOnElement(scope.session, scope.backendNodeId, 'function(){return this.clientHeight||window.innerHeight}') as Promise<number>)
    : session.Runtime.evaluate({ expression: 'window.innerHeight', returnByValue: true }).then((r: any) => Number(r?.result?.value)))
    .catch(() => 600)
  const safeNotches = Math.max(1, Math.floor((0.9 * (Number.isFinite(visiblePx) && visiblePx > 0 ? visiblePx : 600)) / WHEEL_NOTCH_PX))
  const notches = Math.min(args.amount ?? safeNotches, safeNotches)

  const where = `${args.direction}${args.ref ? ` inside ${describe(args.ref)}` : ''}`
  if (await look()) {
    return { text: `"${needle.slice(0, 80)}" is already on screen (centered). Take a snapshot to get its ref.`, extra: { found: true, scrolls: 0 } }
  }
  let scrolls = 0
  let stalls = 0
  const budgetEnd = Date.now() + TIME_BUDGET_MS
  for (let i = 0; i < max && Date.now() < budgetEnd; i++) {
    gate('check')
    const out = await page.input.scroll(args.direction, notches, args.ref, { gate })
    scrolls++
    // Virtual lists render on the scroll event / next frame: give them a moment.
    await waitForQuiet(session, { quietMs: 60, maxMs: 250 })
    if (await look()) {
      return {
        text: `Scrolled ${where} ${scrolls} time${scrolls === 1 ? '' : 's'} and found "${needle.slice(0, 80)}" (it is centered now). Take a snapshot to get its ref.`,
        extra: { found: true, scrolls },
      }
    }
    if (out.scrolled) stalls = 0
    else if (++stalls >= STALL_LIMIT) {
      return {
        text: `Scrolled ${where} ${scrolls} time${scrolls === 1 ? '' : 's'} to the end of the content and did not find "${needle.slice(0, 80)}".`,
        extra: { found: false, scrolls, reachedEnd: true },
      }
    }
  }
  return {
    text: `Scrolled ${where} ${scrolls} times (the limit for one call) and did not find "${needle.slice(0, 80)}". Call again to keep going, or use grep / read.`,
    extra: { found: false, scrolls, reachedEnd: false },
  }
}
