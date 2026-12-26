// SPDX-License-Identifier: AGPL-3.0-only
// R101 receipt: does the control being clicked submit the very form that holds the field(s) Acira's vault filled the saved login into, and do those fields still hold a value?
// Read-only (Runtime.callFunctionOn on the resolved nodes). The answer is YES only when the page proves it: if the reader cannot tell which form a control submits, or any field
// is gone, moved to another form, in another frame, or empty, the answer is no. Display words only: no decision, digest or rule reads it.

import type { ActionFacts, ToolContext } from '../contracts'
import { pageSessionsFor } from './page-sessions'

/** The page side: `this` = the clicked control, `field` = a field the vault filled. Same form element, still connected, still holding a value. */
export const SAME_FORM_FN = `function(field){
  var a=null,b=null;
  try{a=this.form||(this.closest?this.closest('form'):null)}catch(e){}
  try{b=field.form||(field.closest?field.closest('form'):null)}catch(e){}
  if(!a||!b||a!==b)return false;
  if(!field.isConnected||!this.isConnected)return false;
  return String(field.value||'').length>0;
}`

export interface FilledField { backendNodeId: number; frameId?: string }

export async function clickSubmitsFilledForm(ctx: ToolContext, facts: ActionFacts, fields: readonly FilledField[]): Promise<boolean> {
  const target = facts.target
  if (!facts.tabId || !target || fields.length === 0) return false
  if (fields.some((f) => (f.frameId ?? '') !== (target.frameId ?? ''))) return false // another frame: not the same form
  const page = await pageSessionsFor(ctx.host).get(facts.tabId)
  const { session } = page.frames.resolveFrameTarget(target.frameId)
  const group = 'acira-login-form'
  try {
    const control = await session.DOM.resolveNode({ backendNodeId: target.backendNodeId, objectGroup: group }).catch(() => undefined)
    const controlId = control?.object?.objectId
    if (!controlId) return false
    for (const f of fields) {
      const node = await session.DOM.resolveNode({ backendNodeId: f.backendNodeId, objectGroup: group }).catch(() => undefined)
      const fieldId = node?.object?.objectId
      if (!fieldId) return false
      const res = await session.Runtime.callFunctionOn({ functionDeclaration: SAME_FORM_FN, objectId: controlId, arguments: [{ objectId: fieldId }], returnByValue: true })
      if (res.exceptionDetails || res.result?.value !== true) return false
    }
    return true
  } catch {
    return false
  } finally {
    void session.Runtime.releaseObjectGroup({ objectGroup: group }).catch(() => {})
  }
}
