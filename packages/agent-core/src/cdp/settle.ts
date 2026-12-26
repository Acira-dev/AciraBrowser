// SPDX-License-Identifier: AGPL-3.0-only
// Adaptive "let the page react" wait used after actions, replacing a fixed 250 ms sleep: resolve as soon as the DOM has
// been quiet for `quietMs` (typically ~100 ms), never longer than `maxMs`.

import type { ProtocolApi } from './protocol'
import { LOADING_INDICATOR_EXPRESSION } from './dom-probe-source'

export interface QuietOptions {
  /** Resolve once no DOM mutation happened for this long. */
  quietMs: number
  /** Hard cap. */
  maxMs: number
}

/** Presets by what the action can cause. */
export const QUIET_AFTER_CLICK: QuietOptions = { quietMs: 100, maxMs: 700 }
export const QUIET_AFTER_INPUT: QuietOptions = { quietMs: 80, maxMs: 500 }
export const QUIET_AFTER_LIGHT: QuietOptions = { quietMs: 30, maxMs: 150 }

/**
 * JOB0 T2 (browser-use browser_use/ax.py `settle` 408-450, PROBE_JS idle clock): the page keeps ONE observer that was attached BEFORE the action (armQuiet) and notes the time of the last mutation; the quiet
 * window is measured from the later of that time and the START of the action (`since`): quiet must be seen after the action began, and a burst that ended before we looked is not waited for again.
 */
const ARM_FN = `function(){
  var w=window; if(w.__acQuiet) return true;
  var s=w.__acQuiet={last:Date.now()};
  try{ new MutationObserver(function(){s.last=Date.now()}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true}) }catch(e){}
  return true;
}`

const QUIET_FN = `function(quiet,max,since){
  return new Promise(function(resolve){
    var start=Date.now(), s=window.__acQuiet, local=start;
    var mo=null;
    if(!s){ try{ mo=new MutationObserver(function(){local=Date.now()}); mo.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true}) }catch(e){} }
    (function tick(){
      var now=Date.now(), last=Math.max(since||0, s?s.last:local);
      if(now-last>=quiet||now-start>=max){ if(mo) mo.disconnect(); resolve(now-start) } else setTimeout(tick,15);
    })();
  });
}`

/** Attach the page's quiet observer BEFORE the action is dispatched. Never throws; a page that cannot be reached is simply not armed (waitForQuiet then attaches its own, as before). */
export async function armQuiet(session: ProtocolApi): Promise<void> {
  try {
    const doc = await session.Runtime.evaluate({ expression: 'document', objectGroup: 'acira-quiet-arm' })
    const objectId = doc.result?.objectId as string | undefined
    if (objectId) await session.Runtime.callFunctionOn({ functionDeclaration: ARM_FN, objectId, returnByValue: true })
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-quiet-arm' }).catch(() => {})
  } catch {
    /* not armed */
  }
}

/** STOP2: resolves when `signal` aborts (at once when it already has); the page function that is running is not waited for (it ends by its own cap in the page). */
function whenAborted(signal: AbortSignal | undefined): { promise: Promise<void>; off: () => void } {
  if (!signal) return { promise: new Promise<void>(() => undefined), off: () => undefined }
  if (signal.aborted) return { promise: Promise.resolve(), off: () => undefined }
  let on: (() => void) | undefined
  const promise = new Promise<void>((resolve) => {
    on = () => resolve()
    signal.addEventListener('abort', on, { once: true })
  })
  return { promise, off: () => { if (on) signal.removeEventListener('abort', on) } }
}

/**
 * Waits for DOM quiet in the page. Returns false when the page context disappeared (a navigation started), in which
 * case the caller should wait for the load instead. Read-only: a MutationObserver is attached and removed.
 */
export async function waitForQuiet(
  session: ProtocolApi,
  opts: QuietOptions,
  signal?: AbortSignal,
  /** Date.now() when the action began: quiet is counted from the later of this and the last mutation the armed observer saw. */
  since?: number,
): Promise<boolean> {
  if (signal?.aborted) return true
  try {
    const doc = await session.Runtime.evaluate({
      expression: 'document',
      objectGroup: 'acira-quiet',
    })
    const objectId = doc.result?.objectId as string | undefined
    if (!objectId) return false
    const hardCap = new Promise<void>((resolve) => setTimeout(resolve, opts.maxMs + 400))
    const stopped = whenAborted(signal) // STOP2: Stop ends the wait now, not at the page function's own cap
    try {
      await Promise.race([
        session.Runtime.callFunctionOn({
          functionDeclaration: QUIET_FN,
          objectId,
          arguments: [{ value: opts.quietMs }, { value: opts.maxMs }, { value: since ?? 0 }],
          awaitPromise: true,
          returnByValue: true,
        }),
        hardCap,
        stopped.promise,
      ])
    } finally {
      stopped.off()
    }
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-quiet' }).catch(() => {})
    return true
  } catch {
    return false
  }
}

/** Polls `predicate` every 25 ms until it is true or `timeoutMs` passes; returns the final value. */
export async function waitUntil(
  predicate: () => boolean,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    if (signal?.aborted) return predicate()
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return predicate()
}

// ---- loading indicators and animations ------------------------------------------------------------------------------------------------------------------------------------
// The indicator probe is the vendored page script (vendor/skyvern-dom/skyvern/webeye/utils/loadingIndicatorProbe.js, AGPL-3.0, see its header and the vendor README): fifteen selectors of
// spinners, loaders, skeletons, shimmer, progress bars and aria-busy regions, the visibility test, the inert-anchor exception, the animated test. It is run as it is; only the shaping of
// its descriptor into a small fixed reading is ours, and so is the animation count: animations that never end (infinite iterations: a spinner's own loop) do not count as "not finished",
// and a decoration that is still there after one full wait (a reading-progress bar, a permanent skeleton) is remembered per session so the next read does not pay the wait again. The wait
// is part of the settle path, bounded, read-only (it only evaluates).

export const LOADING_PROBE_JS = `(function(){
  var d = ${LOADING_INDICATOR_EXPRESSION};
  var anim=0;
  try{anim=document.getAnimations().filter(function(a){if(a.playState!=='running')return false;try{var t=a.effect&&a.effect.getComputedTiming?a.effect.getComputedTiming():null;return !t||t.iterations!==Infinity}catch(e){return true}}).length}catch(e){}
  return {n:d?d.n:0,ident:d?(d.sel+':'+d.tag+':'+(d.ident?d.ident.join(','):'')):null,anim:anim};
})()`

export interface LoadingReading {
  n: number
  ident: string | null
  anim: number
}

export interface LoadingWait {
  /** a loading indicator (or a finite animation) was still there when the wait ended */
  busy: boolean
  waitedMs: number
}

const stuckIndicator = new WeakMap<object, string>()

/**
 * Waits (bounded by `capMs`) until no visible loading indicator and no running finite animation is left. An indicator that survived one full wait is remembered for this session
 * object, so a permanent decoration costs the wait once. Never throws; a page that cannot answer is "not busy".
 */
export async function waitForLoadingDone(session: ProtocolApi, capMs: number, signal?: AbortSignal, key: object = session): Promise<LoadingWait> {
  const start = Date.now()
  let last: LoadingReading | undefined
  while (!signal?.aborted) {
    try {
      const r = (await session.Runtime.evaluate({ expression: LOADING_PROBE_JS, returnByValue: true })) as { result?: { value?: LoadingReading } }
      last = r?.result?.value
    } catch {
      return { busy: false, waitedMs: Date.now() - start }
    }
    if (!last || (last.n === 0 && last.anim === 0)) return { busy: false, waitedMs: Date.now() - start }
    if (last.n > 0 && last.ident && stuckIndicator.get(key) === last.ident && last.anim === 0) return { busy: false, waitedMs: Date.now() - start }
    if (Date.now() - start >= capMs) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  if (last && last.n > 0 && last.ident) stuckIndicator.set(key, last.ident)
  return { busy: Boolean(last && (last.n > 0 || last.anim > 0)), waitedMs: Date.now() - start }
}

export const STILL_BUSY_NOTE = 'The page still shows a loading indicator or an animation in progress: what is on screen may not be final. Wait (the wait tool, text or element) and read again before relying on it.'

// ---- text stability (SPEED1) -----------------------------------------------------------------------------------------------------------------------------------------------
// A busy shop page keeps mutating its DOM (carousels, ads, beacons writing attributes): "the DOM went quiet" never comes, and the quiet wait ran to its cap on every page of a read-only walk. What the
// reader needs is that the page's TEXT has stopped changing. One page-side loop, read-only (it only reads document.body.innerText), bounded by `maxMs`; the page's text is compared as its length plus its
// first and last 300 characters (a cheap signature: text that changed in the middle only changes the length, a swap of equal length at the ends changes the ends).
const TEXT_STABLE_FN = `function(stable,max){
  return new Promise(function(resolve){
    var start=Date.now(), last='', since=start;
    (function tick(){
      var t=''; try{ var b=document.body; t=b?String(b.innerText||''):'' }catch(e){}
      var sig=t.length+':'+t.slice(0,300)+':'+t.slice(-300), now=Date.now();
      if(sig!==last){ last=sig; since=now }
      if((t.length>0 && now-since>=stable) || now-start>=max){ resolve({ waited: now-start, empty: t.length===0 }) } else setTimeout(tick,80);
    })();
  });
}`

export interface TextStableOptions {
  /** The text must be unchanged this long. */
  stableMs: number
  /** Hard cap. */
  maxMs: number
}

/**
 * Waits until the page's text has been unchanged for `stableMs` (and is not empty), or `maxMs` passes. Returns the milliseconds waited, or undefined when this could not be measured (the page context vanished
 * or the session cannot run a page function): the caller then uses its other waits. Never throws.
 */
export async function waitForTextStable(session: ProtocolApi, opts: TextStableOptions, signal?: AbortSignal): Promise<number | undefined> {
  if (signal?.aborted) return 0
  try {
    const doc = await session.Runtime.evaluate({ expression: 'document', objectGroup: 'acira-text-stable' })
    const objectId = doc.result?.objectId as string | undefined
    if (!objectId) return undefined
    const hardCap = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), opts.maxMs + 400))
    const stopped = whenAborted(signal)
    type Out = { result?: { value?: { waited?: number; empty?: boolean } } } | undefined
    let out: Out
    try {
      const got = (await Promise.race([
        session.Runtime.callFunctionOn({ functionDeclaration: TEXT_STABLE_FN, objectId, arguments: [{ value: opts.stableMs }, { value: opts.maxMs }], awaitPromise: true, returnByValue: true }),
        hardCap,
        stopped.promise.then(() => 'stopped' as const),
      ])) as Out | 'stopped'
      if (got === 'stopped') return 0 // STOP2: Stop ends the wait now
      out = got
    } finally {
      stopped.off()
    }
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-text-stable' }).catch(() => {})
    const v = out?.result?.value
    // an empty body after the whole cap is not "stable": the caller keeps its own waits for a page that has nothing to show yet
    if (out !== undefined && v?.empty === true) return undefined
    return typeof v?.waited === 'number' ? v.waited : out === undefined ? opts.maxMs : undefined
  } catch {
    return undefined
  }
}
