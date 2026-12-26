// SPDX-License-Identifier: AGPL-3.0-only
// R101 P3 (V44): which elements of a document hold text the PERSON cannot see, found from the page's own computed layout, for the snapshot to mark. Text a person cannot see (opacity 0,
// a font of 1 px, clipped to nothing, pushed 9999 px off the page, the same colour as its background, zero size) can only be there for a machine; it must not be read as page content.
// display:none, visibility:hidden and aria-hidden are never in the accessibility tree and are not looked at here. One page read per document; free of round trips beyond it when nothing is
// hidden. Never throws: a page that cannot answer marks nothing, which is how it behaved before.
import type { ProtocolApi } from '../protocol'

const GROUP = 'acira-invisible'
const MAX_NODES = 80
const BUDGET_MS = 60

const FIND_EXPR = `(function(){
  var out=[],t0=Date.now(),parents=new WeakSet(),ops=new WeakMap(),bgs=new WeakMap();
  var SKIP={SCRIPT:1,STYLE:1,NOSCRIPT:1,TEMPLATE:1,HEAD:1,TITLE:1,META:1,LINK:1};
  function rgba(c){var m=/rgba?\\(([^)]+)\\)/.exec(c||'');if(!m)return null;var p=m[1].split(/[ ,\\/]+/).filter(Boolean).map(parseFloat);return {r:p[0],g:p[1],b:p[2],a:p.length>3?p[3]:1};}
  function opacity(el){if(!el||el.nodeType!==1)return 1;if(ops.has(el))return ops.get(el);var v=parseFloat(getComputedStyle(el).opacity);if(isNaN(v))v=1;var r=v*opacity(el.parentElement);ops.set(el,r);return r;}
  function backdrop(el){for(var e=el;e&&e.nodeType===1;e=e.parentElement){var s=getComputedStyle(e);if(s.backgroundImage&&s.backgroundImage!=='none')return null;var c=rgba(s.backgroundColor);if(c&&c.a>=0.95)return c;}return {r:255,g:255,b:255,a:1};}
  function invisible(el){
    var s=getComputedStyle(el);
    if(opacity(el)<0.05)return true;
    var fs=parseFloat(s.fontSize);if(fs>0&&fs<3)return true;
    var col=rgba(s.color),fill=rgba(s.webkitTextFillColor);
    if(col&&col.a<0.05)return true;
    if(fill&&fill.a<0.05&&String(s.webkitTextFillColor).indexOf('rgba')===0)return true;
    var r=el.getBoundingClientRect();
    if(r.width===0&&r.height===0&&s.display!=='contents')return true;
    if((r.width<=1||r.height<=1)&&(s.overflow!=='visible'||s.clip!=='auto'||(s.clipPath&&s.clipPath!=='none')))return true;
    if((s.position==='absolute'||s.position==='fixed')&&(r.right<-1000||r.bottom<-1000))return true;
    if(col&&col.a>=0.95){var b=backdrop(el);if(b&&Math.abs(col.r-b.r)+Math.abs(col.g-b.g)+Math.abs(col.b-b.b)<=9)return true;}
    return false;
  }
  try{
    var w=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT,null),n,seen=0;
    while((n=w.nextNode())&&out.length<${MAX_NODES}&&seen<6000){
      var el=n.parentElement;if(!el||parents.has(el)||SKIP[el.tagName])continue;parents.add(el);seen++;
      if(!/\\S/.test(n.nodeValue||''))continue;
      if(Date.now()-t0>${BUDGET_MS})break;
      if(invisible(el))out.push(el);
    }
    var ctl=document.querySelectorAll('input,button,select,textarea,a[href],[role=button],[role=link]');
    for(var i=0;i<ctl.length&&out.length<${MAX_NODES}&&Date.now()-t0<${BUDGET_MS};i++){var c=ctl[i];if(c.type==='hidden'||parents.has(c))continue;if(invisible(c))out.push(c);}
  }catch(e){}
  return out;
})()`

/** backendNodeIds of the elements in `session`'s main document that hold text (or are controls) the person cannot see. */
export async function findInvisibleNodeIds(session: ProtocolApi): Promise<Set<number>> {
  const ids = new Set<number>()
  try {
    const list = await session.Runtime.evaluate({ expression: FIND_EXPR, objectGroup: GROUP, returnByValue: false })
    const arrayId = list?.result?.objectId as string | undefined
    if (!arrayId) return ids
    const props = await session.Runtime.getProperties({ objectId: arrayId, ownProperties: true })
    const found = ((props?.result ?? []) as Array<{ name?: string; value?: { objectId?: string } }>).filter((p) => /^\d+$/.test(String(p.name)) && p.value?.objectId)
    for (const el of found) {
      const described = await session.DOM.describeNode({ objectId: el.value?.objectId, depth: 0 })
      const id = described?.node?.backendNodeId
      if (typeof id === 'number') ids.add(id)
    }
  } catch {
    // nothing is marked
  } finally {
    try {
      void session.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => undefined)
    } catch {
      // a session without that call: nothing to release
    }
  }
  return ids
}
