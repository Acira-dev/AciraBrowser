// SPDX-License-Identifier: AGPL-3.0-only
// AUTO1: the MARK of a hand-over. When the agent hands a tab to the person for a check or a sign-in, the runtime records WHY (the kind the agent gave) and a content-free MARK of the thing that blocks:
// the document's address without query or fragment, and the element or frame the agent itself pointed at (its outline reference, validated against the page the agent saw). No page text, no vendor,
// no site list: the mark is whatever the agent pointed at. A passive watcher (takeover.ts) later asks "is the marked thing gone?"; this file answers it from the page, read-only. It never clicks, types,
// scrolls, reloads or solves anything: it only resolves one reference and reads one box.

import type { BrowserHost, TabId } from '../contracts'
import { CdpToolError } from '../cdp/errors'
import { pageSessionsFor } from '../cdp/page-sessions'

/** What the agent pointed at, as the page's outline knew it. Ids only. */
export interface MarkRef {
  /** The outline reference the agent gave (e.g. "e12"). */
  ref: string
  frameId?: string
  documentId?: string
}

export interface HandoverMark {
  /** The main document's address without query and fragment (`origin + path`). '' when the tab had none. */
  url: string
  /** The blocking element or frame the agent pointed at; absent when the agent gave none (or the reference was not in the page's outline). */
  point?: MarkRef
}

/** The document's address without query and fragment: what "the page moved to another address" is measured against. */
export function markUrl(url: string | undefined): string {
  if (!url) return ''
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return `${u.protocol}${u.host ? '//' + u.host : ''}`
    return `${u.origin}${u.pathname}`
  } catch {
    return ''
  }
}

/** Is the element there and drawn? Runs in the page, reads only. */
const PRESENT_FN = `function(){
  if(!this||this.isConnected===false)return false;
  for(var p=this;p;p=p.parentElement||(p.getRootNode&&p.getRootNode().host)){
    var s=getComputedStyle(p);
    if(s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse'||s.opacity==='0')return false;
  }
  var r=this.getBoundingClientRect();
  return r.width>0&&r.height>0;
}`

/**
 * Take the reference the agent gave and check it against the page's outline: it must be a ref the tab's last snapshot minted, and it must resolve to a live element now. Anything else (no ref, an unknown
 * ref, another tab's ref, a stale one) gives no point: the mark is then the address alone, and the hand-over is judged by the address and by the detector that already looks at the wall.
 */
export async function pointOut(host: BrowserHost, tabId: TabId, ref: string | undefined): Promise<MarkRef | undefined> {
  const text = typeof ref === 'string' ? ref.trim() : ''
  if (!/^e\d{1,9}$/.test(text)) return undefined
  try {
    const page = await pageSessionsFor(host).get(tabId)
    const resolved = await page.observer.resolveRef(text)
    return { ref: text, ...(resolved.entry.frameId !== undefined ? { frameId: resolved.entry.frameId } : {}), ...(resolved.documentId !== undefined ? { documentId: resolved.documentId } : {}) }
  } catch {
    return undefined
  }
}

/**
 * Is the marked element or frame still there? 'gone' = the page no longer has it (a navigation or reload replaced the document, the node left the document, or it is not drawn any more); 'present' = it is
 * there and drawn; undefined = cannot tell (no reference, the tab is busy, an error): never read as gone.
 */
export async function lookAtPoint(host: BrowserHost, tabId: TabId, point: MarkRef | undefined): Promise<'present' | 'gone' | undefined> {
  if (!point) return undefined
  try {
    const page = await pageSessionsFor(host).get(tabId)
    // an outline that no longer knows the reference at all (the debugger re-attached, the observer was rebuilt) cannot say the element is gone: that is "cannot tell", never "gone"
    if (!page.observer.lastRefs.get(point.ref)) return undefined
    let resolved
    try {
      resolved = await page.observer.resolveRef(point.ref)
    } catch (error) {
      // the outline's own words for "that element is gone" / "that page has since navigated"
      if (error instanceof CdpToolError && error.code === 'stale_ref') return 'gone'
      return undefined
    }
    const node = await resolved.session.DOM.resolveNode({ backendNodeId: resolved.backendNodeId })
    const objectId = node.object?.objectId
    if (!objectId) return 'gone'
    try {
      const out = await resolved.session.Runtime.callFunctionOn({ objectId, functionDeclaration: PRESENT_FN, returnByValue: true })
      if (out?.result?.value === true) return 'present'
      if (out?.result?.value === false) return 'gone'
      return undefined
    } finally {
      await resolved.session.Runtime.releaseObject({ objectId }).catch(() => undefined)
    }
  } catch {
    return undefined
  }
}
