// SPDX-License-Identifier: AGPL-3.0-only
// Which fields in an accessibility tree hold a value the model must never read back? Password, card, one-time-code (and
// CVC) fields, decided from the live element's attributes with the same classifier that fills TargetFacts. The result feeds
// renderSnapshot({hiddenValues}), so snapshot, diff and grep(over "ax") all show "[hidden]" instead of the value. Without
// this a vault-filled card number sits in the AX tree as `textbox "Card number": "4111..."` and grep can be used as an oracle
// ("is there a field matching ^41"), even though the model never saw the value.

import type { AXNode } from './snapshot/ax-types'
import { VALUE_ROLES } from './snapshot/roles'
import type { ProtocolApi } from './protocol'
import { classifyField, type RawElementInfo } from './target-facts'

type FieldAttrs = Pick<
  RawElementInfo,
  'tag' | 'type' | 'autocomplete' | 'id' | 'name' | 'placeholder' | 'ariaLabel' | 'labelsText' | 'roleAttr' | 'isEditable'
>

const MAX_CHECKED = 80
const GROUP = 'acira-redact'

const FIELD_ATTRS_FN = `function(){
  var el=this;
  function attr(n){return (el.getAttribute&&el.getAttribute(n))||''}
  var labels='';
  try{if(el.labels&&el.labels.length)labels=Array.prototype.map.call(el.labels,function(l){return l.innerText||l.textContent||''}).join(' ')}catch(e){}
  var lb=attr('aria-labelledby');
  if(lb){var d=el.ownerDocument;lb.split(' ').forEach(function(id){var n=id&&d.getElementById(id);if(n)labels+=' '+(n.innerText||n.textContent||'')})}
  var type=(attr('type')||(typeof el.type==='string'?el.type:'')).toLowerCase();
  return {tag:(el.tagName||'').toLowerCase(),type:type,autocomplete:attr('autocomplete').toLowerCase(),id:attr('id'),name:attr('name'),
    placeholder:attr('placeholder'),ariaLabel:attr('aria-label'),labelsText:labels.split(/\\s+/).join(' ').trim().slice(0,200),roleAttr:attr('role'),isEditable:!!el.isContentEditable};
}`

const valueOf = (node: AXNode): string => (typeof node.value?.value === 'string' ? node.value.value : '')
const roleOf = (node: AXNode): string => (typeof node.role?.value === 'string' ? node.role.value : '')

/** backendNodeIds (in this session's DOM) of value-bearing fields whose value must be hidden. Fails closed per field: an element that cannot be inspected is hidden. */
export async function findSensitiveValueNodes(
  session: ProtocolApi,
  nodes: AXNode[],
): Promise<Set<number>> {
  const hidden = new Set<number>()
  const candidates = nodes.filter(
    (n) => !n.ignored && VALUE_ROLES.has(roleOf(n)) && valueOf(n) !== '' && n.backendDOMNodeId !== undefined,
  )
  if (candidates.length === 0) return hidden
  await Promise.all(
    candidates.slice(0, MAX_CHECKED).map(async (node) => {
      const backendNodeId = node.backendDOMNodeId as number
      try {
        const resolved = await session.DOM.resolveNode({ backendNodeId, objectGroup: GROUP })
        const objectId = resolved.object?.objectId as string | undefined
        if (!objectId) throw new Error('unresolvable')
        const result = await session.Runtime.callFunctionOn({
          functionDeclaration: FIELD_ATTRS_FN,
          objectId,
          returnByValue: true,
        })
        const attrs = result.result?.value as FieldAttrs | undefined
        if (!attrs) throw new Error('no attributes')
        const cls = classifyField(attrs)
        if (cls.isCredentialField || cls.isPaymentField || cls.isOtpField) hidden.add(backendNodeId)
      } catch {
        hidden.add(backendNodeId)
      }
    }),
  )
  // Past the cap everything with a value is hidden rather than guessed at.
  for (const node of candidates.slice(MAX_CHECKED)) hidden.add(node.backendDOMNodeId as number)
  void session.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => {})
  return hidden
}
