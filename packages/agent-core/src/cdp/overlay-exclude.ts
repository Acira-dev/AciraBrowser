// SPDX-License-Identifier: AGPL-3.0-only
// Acira's own in-page overlay (the "Acira is working  [Take over] [Stop]" pill, the takeover bar, the recording indicator) is a host
// element marked data-acira-overlay with a closed shadow root. It is the person's UI, not part of the page: whatever it says must never
// reach the model, the quarantine investigator or a detector (it once put a wrong order amount in front of the model). Every reader of
// the page therefore leaves it out:
//   - the accessibility outline (snapshot, diff, grep over "ax", evidence): the host's AX nodes and everything inside its shadow trees
//     are dropped before rendering, so no ref is ever minted for the overlay's buttons (`findOverlayNodeIds`, used by the observer);
//   - DOM text readers (read, grep over "content", evidence text, human-check, login-wall): OVERLAY_TEXT_JS gives them the text of a root
//     without the overlay's hosts.
// A host only counts when the BROWSER (CDP, not page script) confirms it carries the attribute and a shadow root; only its host element
// and its shadow trees are excluded, never light-DOM children, so a page cannot use the attribute to hide ordinary content.

import type { ProtocolApi } from './protocol'

export const OVERLAY_ATTRIBUTE = 'data-acira-overlay'
const MAX_OVERLAY_HOSTS = 4
const GROUP = 'acira-overlay-scan'

/** Page-side: the candidate hosts, direct children of <html> or <body> (where the overlay mounts). Read-only. */
const HOSTS_EXPR = `(function(){
  var out=[], root=document.documentElement;
  if(!root) return out;
  var lists=[root.children, document.body?document.body.children:[]];
  for(var l=0;l<lists.length;l++){ for(var i=0;i<lists[l].length&&out.length<${MAX_OVERLAY_HOSTS};i++){ var e=lists[l][i]; if(e.hasAttribute&&e.hasAttribute('${OVERLAY_ATTRIBUTE}')) out.push(e) } }
  return out;
})()`

interface DomNode {
  backendNodeId?: number
  nodeName?: string
  attributes?: string[]
  children?: DomNode[]
  shadowRoots?: DomNode[]
  contentDocument?: DomNode
}

function collect(node: DomNode | undefined, into: Set<number>): void {
  if (!node) return
  if (typeof node.backendNodeId === 'number') into.add(node.backendNodeId)
  for (const child of node.children ?? []) collect(child, into)
  for (const root of node.shadowRoots ?? []) collect(root, into)
  collect(node.contentDocument, into)
}

const hasAttribute = (attributes: string[] | undefined, name: string): boolean => {
  if (!attributes) return false
  for (let i = 0; i < attributes.length; i += 2) if (String(attributes[i]).toLowerCase() === name) return true
  return false
}

/**
 * backendNodeIds of the overlay hosts in `session`'s main document and of every node inside their shadow trees. Empty (one cheap page
 * read) when the page has no overlay, which is the case for every agent-less tab and for the first moments of a task. Never throws.
 */
export async function findOverlayNodeIds(session: ProtocolApi): Promise<Set<number>> {
  const ids = new Set<number>()
  try {
    const list = await session.Runtime.evaluate({ expression: HOSTS_EXPR, objectGroup: GROUP, returnByValue: false })
    const arrayId = list?.result?.objectId as string | undefined
    if (!arrayId) return ids
    const props = await session.Runtime.getProperties({ objectId: arrayId, ownProperties: true })
    const hosts = ((props?.result ?? []) as Array<{ name?: string; value?: { objectId?: string } }>).filter((p) => /^\d+$/.test(String(p.name)) && p.value?.objectId)
    for (const host of hosts) {
      const described = await session.DOM.describeNode({ objectId: host.value?.objectId, depth: -1, pierce: true })
      const node = described?.node as DomNode | undefined
      // Browser truth, not page script: the attribute AND a shadow root. Light-DOM children are not part of the exclusion.
      if (!node || !hasAttribute(node.attributes, OVERLAY_ATTRIBUTE) || !node.shadowRoots?.length) continue
      if (typeof node.backendNodeId === 'number') ids.add(node.backendNodeId)
      for (const root of node.shadowRoots) collect(root, ids)
    }
  } catch {
    // A page that cannot answer: nothing is excluded, which is how it behaved before.
  } finally {
    try {
      void session.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => undefined)
    } catch {
      // a session without that call: nothing to release
    }
  }
  return ids
}

/**
 * Page-side helper for DOM text readers, as source to embed in their functions: `acText(root)` is `root.innerText` unless an overlay
 * host sits inside `root`, in which case the text before and after the host(s) is joined (a Range over the rest: not laid-out text,
 * but never the overlay). The overlay normally lives under <html> next to <body>, so for a body-rooted read this is just innerText.
 */
export const OVERLAY_TEXT_JS = `
function acText(root){
  try{
    var hosts=root.querySelectorAll?root.querySelectorAll('[${OVERLAY_ATTRIBUTE}]'):[];
    if(!hosts.length) return String(root.innerText||'');
    var doc=root.ownerDocument||document, parts=[], prev=null;
    for(var i=0;i<hosts.length;i++){
      var r=doc.createRange();
      if(prev) r.setStartAfter(prev); else r.setStart(root,0);
      r.setEndBefore(hosts[i]); parts.push(r.toString()); prev=hosts[i];
    }
    var tail=doc.createRange(); tail.setStartAfter(prev); tail.setEnd(root,root.childNodes.length); parts.push(tail.toString());
    return parts.join('\\n');
  }catch(e){ return String(root.innerText||'') }
}`
