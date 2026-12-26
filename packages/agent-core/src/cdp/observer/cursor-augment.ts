// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/core/observer/cursor-augment.ts, AGPL-3.0-or-later; modified for Acira.
import type { ProtocolApi } from '../protocol'
import { DomProbe } from '../dom-probe'

// EXEC5a item 4 (additions to the BrowserOS scan below):
//   - Skyvern (https://github.com/Skyvern-AI/skyvern, AGPL-3.0) skyvern/webeye/scraper/domUtils.js (`isInteractable` and the widget detectors), run as the vendored file (vendor/skyvern-dom) in an
//     isolated world through cdp/dom-probe.ts (`widgetHits`), merged below;
//   - nanobrowser (https://github.com/nanobrowser/nanobrowser, Apache-2.0) src/browser-control/core/perception/layout.ts `layoutSignal` (an element with a REAL click listener, a scrollable
//     container) and enrich.ts (a native checkbox / radio that is not rendered is acted on through its visible label).
//   REBUILT (reason): nanobrowser reads isClickable / scrollRects from DOMSnapshot, which this core does not use; the same facts come from the DevTools console API `getEventListeners`
//   (Runtime.evaluate with includeCommandLineAPI, read-only: it returns the page's own registered listeners) and from computed styles / scroll sizes. Nothing is written to the page.

// Finds elements that behave as interactive but carry no ARIA role (cursor:pointer divs, onclick
// handlers, tabindex, contenteditable) — the SPA pattern the accessibility tree misses. Returns each
// match as the element itself (no attribute is ever written to the page: a page could observe that, and a
// screenshot/snapshot must leave the DOM untouched), so each backendNodeId is read straight off its remote object.
const CURSOR_SCAN_JS = `(function(){
  var canListen=typeof getEventListeners==='function', listenerBudget=4000, scrollBudget=30, vw=window.innerWidth||1, vh=window.innerHeight||1;
  var seen=new Set();
  var interactiveTags=new Set(['a','button','input','select','textarea','details','summary']);
  var interactiveRoles=new Set(['button','link','textbox','checkbox','radio','combobox','listbox',
    'menuitem','menuitemcheckbox','menuitemradio','option','searchbox','slider','spinbutton','switch','tab','treeitem']);
  var els=[],allReasons=[];
  var all=document.body?document.body.querySelectorAll('*'):[];
  for(var i=0;i<all.length;i++){
    var el=all[i];
    var tgn=el.tagName.toLowerCase();
    if(interactiveTags.has(tgn)&&!(tgn==='a'&&!el.hasAttribute('href')))continue; // an anchor with no href is not a link (select2-shaped triggers)
    var role=el.getAttribute('role');
    if(role&&interactiveRoles.has(role.toLowerCase()))continue;
    var style=getComputedStyle(el);
    var hasCursor=style.cursor==='pointer';
    var hasOnClick=el.hasAttribute('onclick')||el.onclick!==null;
    var tabIdx=el.getAttribute('tabindex');
    var hasTabIndex=tabIdx!==null&&tabIdx!=='-1';
    var editable=el.isContentEditable;
    var listener=false,scrollable=false;
    if(canListen&&listenerBudget>0){listenerBudget--;try{var evs=getEventListeners(el);listener=!!(evs&&((evs.click&&evs.click.length)||(evs.mousedown&&evs.mousedown.length)||(evs.pointerdown&&evs.pointerdown.length)))}catch(e){}}
    if(scrollBudget>0&&(style.overflowY==='auto'||style.overflowY==='scroll')&&el.scrollHeight>el.clientHeight+4&&el.clientHeight>=40&&el.clientWidth>=80&&el.tagName!=='BODY'&&el.tagName!=='HTML'){scrollable=true}
    if(listener&&!hasCursor&&!hasOnClick&&!hasTabIndex){
      // a real listener on a big container is page-level delegation, not a control: only a compact element that shows something counts
      var lr=el.getBoundingClientRect();
      if(lr.width*lr.height>0.4*vw*vh||el.children.length>30||!String(el.innerText||el.getAttribute('aria-label')||'').trim())listener=false;
    }
    if(!hasCursor&&!hasOnClick&&!hasTabIndex&&!editable&&!listener&&!scrollable)continue;
    if(scrollable)scrollBudget--;
    if(hasCursor&&!hasOnClick&&!hasTabIndex&&!editable&&!listener&&!scrollable){
      var p=el.parentElement;
      if(p&&getComputedStyle(p).cursor==='pointer')continue;
    }
    var rect=el.getBoundingClientRect();
    if(rect.width===0||rect.height===0)continue;
    var reasons=[];
    if(hasCursor)reasons.push('cursor:pointer');
    if(hasOnClick)reasons.push('onclick');
    if(hasTabIndex)reasons.push('tabindex');
    if(editable)reasons.push('contenteditable');
    if(listener)reasons.push('click listener');
    if(scrollable)reasons.push('scrollable');
    seen.add(el);
    els.push(el);
    allReasons.push(reasons);
  }
  // a native checkbox / radio that is not rendered (display none, zero size, transparent) is toggled through its visible label (nanobrowser enrich.ts)
  var boxes=document.querySelectorAll('input[type=checkbox],input[type=radio]');
  for(var b=0;b<boxes.length&&b<400;b++){
    var inp=boxes[b],ir=inp.getBoundingClientRect(),is=getComputedStyle(inp);
    if(!(ir.width<2||ir.height<2||is.display==='none'||is.visibility==='hidden'||is.opacity==='0'))continue;
    var labs=inp.labels?[].slice.call(inp.labels):[];
    for(var k=0;k<labs.length;k++){var lb=labs[k];if(seen.has(lb)||lb.getClientRects().length===0||lb.getBoundingClientRect().width<2)continue;seen.add(lb);els.push(lb);allReasons.push(['toggle label']);break}
  }
  return {els:els,reasons:allReasons};
})()`


/** backendNodeId → reasons for cursor-interactive elements in this frame (the page scan below) plus the widget markers the vendored interactable rules find. Best-effort; read-only on the page. */
export async function findCursorHits(session: ProtocolApi): Promise<Map<number, string[]>> {
  const [hits, widgets] = await Promise.all([findPageScanHits(session), DomProbe.for(session).widgetHits().catch(() => new Map<number, string[]>())])
  for (const [id, reasons] of widgets) hits.set(id, [...new Set([...(hits.get(id) ?? []), ...reasons])])
  return hits
}

async function findPageScanHits(
  session: ProtocolApi,
): Promise<Map<number, string[]>> {
  const hits = new Map<number, string[]>()
  const group = 'acira-cursor-scan'
  try {
    const scan = await session.Runtime.evaluate({
      expression: CURSOR_SCAN_JS,
      includeCommandLineAPI: true,
      returnByValue: false,
      objectGroup: group,
    })
    const rootId = scan.result?.objectId as string | undefined
    if (!rootId) return hits
    const [reasonsResult, elementsResult] = await Promise.all([
      session.Runtime.callFunctionOn({
        objectId: rootId,
        functionDeclaration: 'function(){return this.reasons}',
        returnByValue: true,
      }),
      session.Runtime.callFunctionOn({
        objectId: rootId,
        functionDeclaration: 'function(){return this.els}',
        returnByValue: false,
      }),
    ])
    const reasons = (reasonsResult.result?.value as string[][] | undefined) ?? []
    const arrayId = elementsResult.result?.objectId as string | undefined
    if (!arrayId || reasons.length === 0) return hits
    const props = await session.Runtime.getProperties({
      objectId: arrayId,
      ownProperties: true,
    })
    const elements: Array<{ index: number; objectId: string }> = []
    for (const prop of (props.result as Array<{ name: string; value?: { objectId?: string } }>) ?? []) {
      if (/^[0-9]+$/.test(prop.name) && prop.value?.objectId) {
        elements.push({ index: Number(prop.name), objectId: prop.value.objectId })
      }
    }
    await Promise.all(
      elements.map(async ({ index, objectId }) => {
        try {
          const described = await session.DOM.describeNode({ objectId })
          const backendNodeId = described.node?.backendNodeId
          if (backendNodeId !== undefined) hits.set(backendNodeId, reasons[index] ?? [])
        } catch {
          // element vanished between scan and resolve
        }
      }),
    )
  } catch {
    return hits
  } finally {
    void session.Runtime.releaseObjectGroup({ objectGroup: group }).catch(() => {})
  }
  return hits
}
