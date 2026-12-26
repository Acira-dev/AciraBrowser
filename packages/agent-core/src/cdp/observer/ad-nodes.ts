// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-A (founder ruling on ads): which nodes of a document are advertisements, found from the code underneath (policy/ads.ts), for the snapshot to mark. One cheap page read per
// document; empty (and free of CDP round trips beyond that read) when the page has none. Never throws: a page that cannot answer leaves nothing marked, which is how it behaved before
// (the dispatcher still refuses the click on an ad at action time).

import { AD_LABELS, AD_SLOT_SELECTORS, isAdHost } from '../../policy/ads'
import type { ProtocolApi } from '../protocol'

const GROUP = 'acira-ads'
const MAX_ADS = 40

/** The page-side search: elements an ad network marks, elements labelled "Advertisement" / "Sponsored" ..., sponsored links, iframes titled as ads. Returns an array of elements. */
const FIND_EXPR = `(function(){
  var SEL=${JSON.stringify(AD_SLOT_SELECTORS)}, LAB=${JSON.stringify(AD_LABELS)}, out=[];
  function lab(v){return String(v||'').replace(/\\s+/g,' ').trim().toLowerCase()}
  try{
    var all=document.querySelectorAll(SEL.join(',')+',[aria-label],[aria-roledescription],iframe[title],a[rel~="sponsored"]');
    for(var i=0;i<all.length&&out.length<${MAX_ADS};i++){
      var n=all[i],keep=false;
      try{for(var s=0;s<SEL.length&&!keep;s++)if(n.matches(SEL[s]))keep=true}catch(e){}
      if(!keep&&n.matches('a[rel~="sponsored"]'))keep=true;
      if(!keep){var l=lab(n.getAttribute('aria-label'));if(l&&LAB.indexOf(l)>=0)keep=true}
      if(!keep){var r=lab(n.getAttribute('aria-roledescription'));if(r&&LAB.indexOf(r)>=0)keep=true}
      if(!keep&&n.tagName==='IFRAME'){var t=lab(n.getAttribute('title'));if(t&&LAB.indexOf(t)>=0)keep=true}
      if(keep)out.push(n);
    }
  }catch(e){}
  return out;
})()`

/** backendNodeIds of the advertisement containers in `session`'s main document. */
export async function findAdNodeIds(session: ProtocolApi): Promise<Set<number>> {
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

/** Is this iframe element an ad by its address (an ad host, or the browser's own engine)? Read from the element's src; a blank / srcdoc frame is judged by its slot instead. */
export async function iframeSrcIsAd(session: ProtocolApi, backendNodeId: number, listed?: (url: string) => boolean): Promise<boolean> {
  try {
    const resolved = await session.DOM.resolveNode({ backendNodeId, objectGroup: GROUP })
    const objectId = resolved?.object?.objectId as string | undefined
    if (!objectId) return false
    const answer = await session.Runtime.callFunctionOn({ functionDeclaration: 'function(){try{return String(this.src||"")}catch(e){return ""}}', objectId, returnByValue: true })
    const src = String(answer?.result?.value ?? '')
    if (!/^https?:/i.test(src)) return false
    let host = ''
    try {
      host = new URL(src).hostname
    } catch {
      return false
    }
    return isAdHost(host) || Boolean(listed?.(src))
  } catch {
    return false
  } finally {
    try {
      void session.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => undefined)
    } catch {
      // nothing to release
    }
  }
}
