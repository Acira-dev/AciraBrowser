// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/input/geometry.ts, AGPL-3.0-or-later; modified for Acira.
import type { ProtocolApi } from '../protocol'

function quadCenter(q: number[]): { x: number; y: number } {
  const x = ((q[0] ?? 0) + (q[2] ?? 0) + (q[4] ?? 0) + (q[6] ?? 0)) / 4
  const y = ((q[1] ?? 0) + (q[3] ?? 0) + (q[5] ?? 0) + (q[7] ?? 0)) / 4
  return { x, y }
}

/** The box around a content quad (CLICKMARK: the pointer overlay outlines it). */
export function boxOfQuad(q: number[]): ElementBox {
  const xs = [q[0] ?? 0, q[2] ?? 0, q[4] ?? 0, q[6] ?? 0], ys = [q[1] ?? 0, q[3] ?? 0, q[5] ?? 0, q[7] ?? 0]
  const x = Math.min(...xs), y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** An element's box in the coordinate basis of its session (viewport CSS px). */
export interface ElementBox { x: number; y: number; width: number; height: number }

/**
 * Click point for an element and the box it was taken from, in the coordinate basis of `session`. Three-tier fallback:
 * getContentQuads -> getBoxModel -> getBoundingClientRect. The caller dispatches input on the
 * same session, so OOPIF coordinates resolve correctly without a manual transform. The box costs nothing more: it is the
 * same read (the agent's pointer overlay outlines it, CLICKMARK 10 Dec).
 */
export async function getElementTarget(
  session: ProtocolApi,
  backendNodeId: number,
): Promise<{ x: number; y: number; box: ElementBox }> {
  try {
    const quads = await session.DOM.getContentQuads({ backendNodeId })
    const q = quads.quads?.[0] as unknown as number[] | undefined
    if (q && q.length >= 8) return { ...quadCenter(q), box: boxOfQuad(q) }
  } catch {
    // fall through
  }

  try {
    const box = await session.DOM.getBoxModel({ backendNodeId })
    const content = box.model?.content as unknown as number[] | undefined
    if (content && content.length >= 8) return { ...quadCenter(content), box: boxOfQuad(content) }
  } catch {
    // fall through
  }

  const objectId = await resolveObjectId(session, backendNodeId)
  const bounds = await session.Runtime.callFunctionOn({
    functionDeclaration:
      'function(){var r=this.getBoundingClientRect();return{x:r.left,y:r.top,w:r.width,h:r.height}}',
    objectId,
    returnByValue: true,
  })
  const rect = bounds.result?.value as
    | { x: number; y: number; w: number; h: number }
    | undefined
  if (!rect || (rect.w === 0 && rect.h === 0)) {
    throw new Error('Could not get element bounds.')
  }
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, box: { x: rect.x, y: rect.y, width: rect.w, height: rect.h } }
}

/** Click point for an element (getElementTarget without the box). */
export async function getElementCenter(
  session: ProtocolApi,
  backendNodeId: number,
): Promise<{ x: number; y: number }> {
  const { x, y } = await getElementTarget(session, backendNodeId)
  return { x, y }
}

export async function scrollIntoView(
  session: ProtocolApi,
  backendNodeId: number,
): Promise<void> {
  const before = await getElementCenter(session, backendNodeId).catch(
    () => undefined,
  )
  try {
    await session.DOM.scrollIntoViewIfNeeded({ backendNodeId })
  } catch {
    // best-effort
    return
  }
  // Acira addition: with `scroll-behavior: smooth` the scroll animates, so geometry read straight away is mid-flight.
  // If the element moved, wait until two consecutive readings agree (<= ~250 ms); no wait when it did not move.
  let last = await getElementCenter(session, backendNodeId).catch(
    () => undefined,
  )
  if (!before || !last || (before.x === last.x && before.y === last.y)) return
  for (let i = 0; i < 8; i++) {
    await new Promise((resolve) => setTimeout(resolve, 30))
    const next = await getElementCenter(session, backendNodeId).catch(
      () => undefined,
    )
    if (!next) return
    if (next.x === last.x && next.y === last.y) return
    last = next
  }
}

export async function focusElement(
  session: ProtocolApi,
  backendNodeId: number,
): Promise<void> {
  // DOM.focus accepts a backendNodeId directly; pushing to a frontend nodeId first needs DOM.getDocument and
  // silently yields nodeId 0 otherwise, which is how BrowserOS' version left focus where it was.
  await session.DOM.focus({ backendNodeId })
}

export async function jsClick(
  session: ProtocolApi,
  backendNodeId: number,
): Promise<void> {
  const objectId = await resolveObjectId(session, backendNodeId)
  await session.Runtime.callFunctionOn({
    functionDeclaration: 'function(){this.click()}',
    objectId,
  })
}

export async function resolveObjectId(
  session: ProtocolApi,
  backendNodeId: number,
): Promise<string> {
  const resolved = await session.DOM.resolveNode({ backendNodeId })
  const objectId = resolved.object?.objectId
  if (!objectId)
    throw new Error('Element not found in DOM. Take a new snapshot.')
  return objectId
}

export async function getInputValue(
  session: ProtocolApi,
  backendNodeId: number,
): Promise<string> {
  try {
    const value = await callOnElement(
      session,
      backendNodeId,
      'function(){return this.value??this.textContent??""}',
    )
    return (value as string) ?? ''
  } catch {
    return ''
  }
}

export async function callOnElement(
  session: ProtocolApi,
  backendNodeId: number,
  fn: string,
  args?: unknown[],
): Promise<unknown> {
  const objectId = await resolveObjectId(session, backendNodeId)
  const result = await session.Runtime.callFunctionOn({
    functionDeclaration: fn,
    objectId,
    returnByValue: true,
    ...(args && { arguments: args.map((value) => ({ value })) }),
  })
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text ??
        'Page function threw',
    )
  }
  return result.result?.value
}

export interface HitTestResult {
  ok: boolean
  /** Short description of what is actually under the point when it is not the target. */
  coveredBy?: string
  /** ok, but a button / link sits between the element under the point and the target: clicking there would press it. */
  activating?: boolean
}

/**
 * Runs with `this` = the target element. (x, y) are viewport CSS pixels in the target's session, the same space
 * Input.dispatchMouseEvent uses. Descends through same-process iframes and open shadow roots to the element that
 * would actually receive the click, then checks it is the target, a descendant of it, or the label controlling it.
 */
const HIT_TEST_FN = `function(x,y){
  var self=this;
  var doc=self.ownerDocument;
  var win=doc&&doc.defaultView;
  var lx=x,ly=y;
  try{
    // Quads of an element inside a same-process iframe are in main-frame coordinates; make the point local to its document.
    var fx=0,fy=0;
    for(var w=win;w&&w.frameElement;w=w.parent){var fe=w.frameElement,fr=fe.getBoundingClientRect();fx+=fr.left+fe.clientLeft;fy+=fr.top+fe.clientTop}
    lx=x-fx;ly=y-fy;
  }catch(e){}
  var el=doc.elementFromPoint(lx,ly);
  if(!el)return {ok:false,desc:'nothing at the click point (outside the viewport?)'};
  for(var guard=0;guard<12;guard++){
    var inner=null;
    if(el.shadowRoot&&el.shadowRoot.elementFromPoint){inner=el.shadowRoot.elementFromPoint(lx,ly)}
    else if((el.tagName==='IFRAME'||el.tagName==='FRAME')&&el.contentDocument){
      var r=el.getBoundingClientRect();
      lx-=r.left+el.clientLeft;ly-=r.top+el.clientTop;
      inner=el.contentDocument.elementFromPoint(lx,ly);
    }
    if(!inner||inner===el)break;
    el=inner;
  }
  // activating: a button / link / menu item / tab sits between the hit element and the target (a Send button inside a composer): a click here would press it.
  var act=false;
  for(var n=el;n;n=n.parentNode||n.host){
    if(n===self)return {ok:true,activating:act};
    if(n.nodeType===1){
      var tg=(n.tagName||'').toLowerCase();
      var rl=((n.getAttribute&&n.getAttribute('role'))||'').toLowerCase();
      if(tg==='button'||tg==='a'||tg==='summary'||rl==='button'||rl==='link'||rl==='menuitem'||rl==='tab'||(tg==='input'&&/^(submit|button|image|reset)$/i.test(String(n.type||''))))act=true;
    }
  }
  var l=el.closest?el.closest('label'):null;
  if(l&&l.control===self)return {ok:true};
  // covered by something else: say whether that something is a button / link / menu item / tab (the caller must never click through it)
  var cov=false;
  for(var m=el;m;m=m.parentNode||m.host){
    if(m.nodeType!==1)continue;
    var mt=(m.tagName||'').toLowerCase();
    var mr=((m.getAttribute&&m.getAttribute('role'))||'').toLowerCase();
    if(mt==='button'||mt==='a'||mt==='summary'||mr==='button'||mr==='link'||mr==='menuitem'||mr==='tab'||(mt==='input'&&/^(submit|button|image|reset)$/i.test(String(m.type||'')))){cov=true;break}
  }
  return {ok:false,activating:cov,tag:String(el.tagName||'node').toLowerCase(),id:String(el.id||'').slice(0,60)};
}`

/**
 * Acira addition (not in BrowserOS): before a mouse click, confirm the element that would receive it at (x, y)
 * is the target, one of its descendants (shadow roots included), or the label that controls it. Anything else
 * means an overlay/modal/other element would get the click. Uses elementFromPoint rather than
 * DOM.getNodeForLocation: the latter resolved scrolled pages against the wrong offset in Electron 44 (harness:
 * a checkbox scrolled into view was reported as <body>), while elementFromPoint shares Input.dispatchMouseEvent's
 * viewport coordinate space exactly.
 */
export async function hitTestIsTarget(
  session: ProtocolApi,
  backendNodeId: number,
  x: number,
  y: number,
): Promise<HitTestResult> {
  const objectId = await resolveObjectId(session, backendNodeId)
  const result = await session.Runtime.callFunctionOn({
    functionDeclaration: HIT_TEST_FN,
    objectId,
    arguments: [{ value: x }, { value: y }],
    returnByValue: true,
  })
  if (result.exceptionDetails) {
    return { ok: false, coveredBy: 'the hit test itself failed' }
  }
  const value = result.result?.value as
    | { ok: boolean; desc?: string; tag?: string; id?: string; activating?: boolean }
    | undefined
  if (value?.ok) return { ok: true, ...(value.activating ? { activating: true } : {}) }
  return { ok: false, coveredBy: describeCover(value), ...(value?.activating ? { activating: true } : {}) }
}

/**
 * What covers the target, for an error message. The message is NOT enveloped as untrusted page text, so nothing page-written gets in
 * beyond a plain tag name (a custom element's name collapses) and a short id made of [A-Za-z0-9_-]; never the element's text.
 */
export function describeCover(value: { desc?: unknown; tag?: unknown; id?: unknown } | undefined): string {
  if (typeof value?.tag === 'string') {
    const tag = /^[a-z][a-z0-9]{0,15}$/.test(value.tag) ? value.tag : value.tag.includes('-') ? 'custom-element' : 'element'
    const id = typeof value.id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(value.id) ? `#${value.id}` : ''
    return `<${tag}${id}>`
  }
  // The page-side function's own fixed phrases ("nothing at the click point ...").
  return value?.desc === 'nothing at the click point (outside the viewport?)' ? value.desc : 'another element'
}
