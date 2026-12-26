// SPDX-License-Identifier: AGPL-3.0-only
// S2 (AP-2 / SC-08): the whole-form summary an approval card shows and binds ("Ship to: 1 Main St, Quantity: 2"): the visible fields
// of the form the target belongs to, with their current values. Secrets never leave the page: password, card, CVC, one-time-code and
// similar fields are reported only as filled / empty. Read-only (Runtime.callFunctionOn on the resolved node); page-derived, untrusted.

import type { ActionFacts, ToolContext } from '../contracts'
import { pageSessionsFor } from './page-sessions'

export interface FormSummaryField {
  label: string
  value: string
  /** R101 ENGINE8H: a multi-line text box (the message of a send): its value is read in full */
  long?: boolean
}

const FORM_FN = `function(maxFields){
  var el=this;
  var form=null;
  try{form=el.form||(el.closest?el.closest('form'):null)}catch(e){}
  if(!form)return null;
  var doc=el.ownerDocument||document;
  function txt(s){return String(s||'').replace(/\\s+/g,' ').trim()}
  function labelOf(f){
    var l='';
    try{if(f.labels&&f.labels.length)l=txt(f.labels[0].innerText||f.labels[0].textContent)}catch(e){}
    if(!l){var lb=f.getAttribute('aria-labelledby');if(lb){lb.split(/\\s+/).forEach(function(id){var n=doc.getElementById(id);if(n)l+=' '+txt(n.innerText||n.textContent)})}}
    if(!l)l=txt(f.getAttribute('aria-label'))||txt(f.getAttribute('placeholder'))||txt(f.getAttribute('name'))||txt(f.id);
    return txt(l).slice(0,60);
  }
  var SECRET=/pass|pwd|cvc|cvv|csc|card|cc-|ccnum|security.?code|otp|one-time|2fa|mfa|pin|ssn|iban|routing|account.?number/i;
  function secret(f,tp){
    if(tp==='password')return true;
    var ac=(f.getAttribute('autocomplete')||'').toLowerCase();
    if(ac.indexOf('cc-')===0||ac==='one-time-code'||ac==='current-password'||ac==='new-password')return true;
    return SECRET.test((f.name||'')+' '+(f.id||'')+' '+ac);
  }
  function hidden(f){
    try{var s=getComputedStyle(f);if(s.display==='none'||s.visibility==='hidden')return true;var r=f.getBoundingClientRect();if(r.width===0&&r.height===0)return true}catch(e){}
    return false;
  }
  var out=[];var cut=false;var CAP=1000000;
  var els=form.elements||[];
  for(var i=0;i<els.length&&out.length<maxFields;i++){
    var f=els[i];
    var tp=(f.type||f.tagName||'').toString().toLowerCase();
    if(tp==='hidden'||tp==='submit'||tp==='button'||tp==='reset'||tp==='image'||tp==='fieldset'||tp==='file')continue;
    if(hidden(f))continue;
    var label=labelOf(f)||tp;
    var value='';
    if(tp==='checkbox')value=f.checked?'checked':'not checked';
    else if(tp==='radio'){if(!f.checked)continue;value=txt(f.value)||'selected'}
    else if(f.tagName==='SELECT'){var o=f.options&&f.selectedIndex>=0?f.options[f.selectedIndex]:null;value=o?txt(o.text):''}
    else if(secret(f,tp))value=String(f.value||'').length?'(filled, hidden)':'(empty)';
    else if(f.tagName==='TEXTAREA'){var tv=txt(f.value);if(tv.length>CAP){tv=tv.slice(0,CAP);cut=true}value=tv||'(empty)';out.push({label:label,value:value,long:1});continue}
    else{var iv=txt(f.value);if(iv.length>CAP){iv=iv.slice(0,CAP);cut=true}value=iv||'(empty)'}
    out.push({label:label,value:value});
  }
  if(i<els.length)cut=true;
  var action='';try{action=new URL(form.getAttribute('action')||doc.URL,doc.baseURI).origin}catch(e){}
  return {fields:out,cut:cut,method:(form.getAttribute('method')||'get').toLowerCase(),actionOrigin:action};
}`

/** The form around the target (masked), or undefined when the target is not in a form or the page cannot be reached. */
export async function readFormSummary(ctx: ToolContext, facts: ActionFacts): Promise<{ fields: FormSummaryField[]; method?: string; actionOrigin?: string } | undefined> {
  const target = facts.target
  if (!facts.tabId || !target) return undefined
  const page = await pageSessionsFor(ctx.host).get(facts.tabId)
  const { session } = page.frames.resolveFrameTarget(target.frameId)
  const node = await session.DOM.resolveNode({ backendNodeId: target.backendNodeId, objectGroup: 'acira-form-summary' }).catch(() => undefined)
  const objectId = node?.object?.objectId
  if (!objectId) return undefined
  try {
    const res = await session.Runtime.callFunctionOn({ functionDeclaration: FORM_FN, objectId, arguments: [{ value: 2000 }], returnByValue: true })
    if (res.exceptionDetails) return undefined
    const v = res.result?.value as { fields?: FormSummaryField[]; cut?: boolean; method?: string; actionOrigin?: string } | null | undefined
    if (!v || !Array.isArray(v.fields)) return undefined
    // R101 finishc (REVIEW8 SB-1/SB-2): EVERY field and the FULL text are read: the card clips what it DISPLAYS (material.ts), the digest that binds the card to the click covers it all. A form too large to read in full
    // (more fields than the cap, a value beyond the per-field cap) adds a field no later read can reproduce (a fresh nonce), so the card never binds it: the click asks again or is refused, it is never sent unbound.
    const fields: FormSummaryField[] = v.fields.filter((f) => f && typeof f.label === 'string' && typeof f.value === 'string').map((f) => (f.long ? { label: f.label.slice(0, 60), value: f.value, long: true } : { label: f.label.slice(0, 60), value: f.value }))
    if (v.cut === true) fields.push({ label: '(form not read in full)', value: `unbound-${Math.random().toString(36).slice(2)}-${Date.now()}` })
    return {
      fields,
      ...(typeof v.method === 'string' ? { method: v.method } : {}),
      ...(typeof v.actionOrigin === 'string' && v.actionOrigin ? { actionOrigin: v.actionOrigin } : {}),
    }
  } finally {
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-form-summary' }).catch(() => {})
  }
}
