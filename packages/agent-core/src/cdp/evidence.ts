// SPDX-License-Identifier: AGPL-3.0-only
// Read-only page evidence for the quarantine investigator: a small AX slice around the target, the form the
// target submits (destination origin, method, field names/types, hidden field names), nearby link targets, a
// visible-text sample next to a raw-text sample that includes hidden nodes, and a count of hidden text nodes.
// Everything is page-derived (untrusted) and returned RAW; the caller envelopes it. Nothing here mutates the page.

import type { ActionFacts, PageEvidence, ToolContext } from '../contracts'
import { CdpToolError } from './errors'
import { pageSessionsFor } from './page-sessions'
import { OVERLAY_TEXT_JS } from './overlay-exclude'
import { RECIPIENTS_JS } from './recipients-js'

const AX_SLICE_LINES = 60
const TEXT_SAMPLE_CHARS = 2000
const MAX_LINKS = 12

interface PageSide {
  form?: PageEvidence['form']
  links: PageEvidence['links']
  visibleText: string
  rawTextSample: string
  hiddenTextHits: number
  recipients?: PageEvidence['recipients']
}

/**
 * Page-side form model for the control `root` (runs in the page; exported as source so tests can evaluate it against a stub DOM).
 * The SUBMITTER may override where and how the form posts: <button formaction=... formmethod=... formtarget=... formenctype=...>.
 * The browser uses those over the <form>'s own attributes, so the evidence must too (otherwise "the form posts to its own page"
 * is reported for a button that posts to another site: SC-09).
 */
export const FORM_MODEL_JS = `function acFormModel(root,doc,abs,originOf){
  var form=null;
  try{form=root.form||(root.closest?root.closest('form'):null)}catch(e){}
  if(!form)return null;
  var sub=null;
  try{sub=root.closest?root.closest('button,input[type=submit],input[type=image]'):null}catch(e){}
  if(!sub&&root.getAttribute&&/^(button|input)$/i.test(root.tagName||'')&&/^(submit|image|button)?$/i.test((root.getAttribute('type')||'')))sub=root;
  // Enter inside a text field submits with the form's DEFAULT button (the first submit control), so its overrides apply too.
  if(!sub){try{sub=form.querySelector('button:not([type]),button[type=submit],input[type=submit],input[type=image]')}catch(e){}}
  function ovr(n){try{return sub&&sub.getAttribute?(sub.getAttribute(n)||''):''}catch(e){return ''}}
  var ovAction=ovr('formaction'),ovMethod=ovr('formmethod'),ovTarget=ovr('formtarget'),ovEnc=ovr('formenctype');
  var fa=form.getAttribute('action');
  var action=ovAction?abs(ovAction):((fa===null||fa==='')?doc.URL:abs(fa));
  var fields=[],hidden=[],hiddenAddr=[];
  // R101 ENGINE8H: a hidden field whose VALUE is an e-mail address or a list of them is a hidden recipient whatever its name; the Rails "0" twin of a VISIBLE checkbox of the same name is not
  var EMAILV=/^\\s*[^\\s@,;]+@[^\\s@,;]+\\.[A-Za-z]{2,}(?:\\s*[,;]\\s*[^\\s@,;]+@[^\\s@,;]+\\.[A-Za-z]{2,})*\\s*$/;
  var boxNames={};
  try{var all0=form.elements||[];for(var j=0;j<all0.length&&j<80;j++){var b0=all0[j];if((b0.type||'')==='checkbox'&&b0.name&&!b0.disabled)boxNames[b0.name]=1}}catch(e){}
  // R101 ENGINE8G: a field the page HIDES (display/visibility/opacity, zero size, off-screen, aria-hidden) that holds a value is a hidden field for the recipient check, like an input type=hidden
  // (an empty collapsed Cc / Bcc box adds nobody, so it is not counted)
  function unseen(n){try{if(n.hidden||(n.getAttribute&&n.getAttribute('aria-hidden')==='true'))return true;var s=getComputedStyle(n);if(s.display==='none'||s.visibility==='hidden'||parseFloat(s.opacity)===0)return true;var r=n.getBoundingClientRect();if(r.width<2||r.height<2)return true;if(r.right<0||r.bottom<0||r.left>innerWidth+2000||r.top>document.documentElement.scrollHeight+2000)return true;return false}catch(e){return false}}
  var els=form.elements||[];
  for(var i=0;i<els.length&&i<80;i++){
    var f=els[i];
    var nm=f.name||f.id||'';
    var tp=(f.type||f.tagName||'').toString().toLowerCase();
    if(tp==='hidden'){if(nm&&!boxNames[nm]){hidden.push(nm);if(EMAILV.test(f.value+''))hiddenAddr.push(nm)}continue}
    if(tp==='submit'||tp==='button'||tp==='reset'||tp==='fieldset')continue;
    if(!f.disabled&&nm&&(f.value+'').trim()&&unseen(f)){hidden.push(nm);var hac=f.getAttribute&&f.getAttribute('autocomplete');if(hac)hidden.push(hac);var hl=(f.getAttribute&&f.getAttribute('aria-label'))||(f.labels&&f.labels[0]&&f.labels[0].textContent)||'';hl=(hl+'').trim().slice(0,40);if(hl)hidden.push(hl);continue}
    var f1={name:nm,type:tp};
    var ac=f.getAttribute&&f.getAttribute('autocomplete');
    if(ac)f1.autocomplete=ac.toLowerCase();
    fields.push(f1);
  }
  var res={actionOrigin:originOf(action),method:((ovMethod||form.getAttribute('method')||'get')+'').toLowerCase(),fields:fields,hiddenNames:hidden};
  if(hiddenAddr.length)res.hiddenAddressNames=hiddenAddr;
  if(ovAction)res.submitterOverridesAction=true;
  if(ovTarget)res.target=ovTarget.toLowerCase();
  var enc=ovEnc||form.getAttribute('enctype')||'';
  if(enc)res.enctype=enc.toLowerCase();
  return res;
}`

/** Runs with `this` = target element (or document.body). Pure reads. */
const EVIDENCE_FN = `function(maxText, maxLinks){
${OVERLAY_TEXT_JS}
${FORM_MODEL_JS}
${RECIPIENTS_JS}
  var root=this;
  var doc=root.ownerDocument||document;
  var base=doc.baseURI;
  function abs(u){try{return new URL(u,base).href}catch(e){return ''}}
  function originOf(u){try{var p=new URL(u);return p.origin==='null'?p.protocol:p.origin}catch(e){return ''}}
  var out={links:[],visibleText:'',rawTextSample:'',hiddenTextHits:0};

  // Form model (the submitter's own formaction / formmethod / formtarget / formenctype win over the <form>'s).
  var out_form=acFormModel(root,doc,abs,originOf);
  if(out_form)out.form=out_form;

  // Container around the target: the smallest sectioning ancestor with some text.
  var container=root;
  try{
    var c=root.closest?root.closest('form,section,article,main,[role=dialog],dialog,aside,nav,header,footer'):null;
    if(c)container=c;
  }catch(e){}
  if(container===root&&root.parentElement&&root!==doc.body){container=root.parentElement.parentElement||root.parentElement}

  // Links near the target (the target itself first).
  var seen={};
  function addLink(a){
    if(a.closest&&a.closest('[data-acira-overlay]'))return;
    var h=a.getAttribute('href');
    if(!h)return;
    var href=abs(h);
    if(!href||seen[href])return;
    seen[href]=1;
    out.links.push({text:(a.textContent||a.getAttribute('aria-label')||'').replace(/\\s+/g,' ').trim().slice(0,80),href:href});
  }
  try{var self=root.closest?root.closest('a[href],area[href]'):null;if(self)addLink(self)}catch(e){}
  var anchors=container.querySelectorAll?container.querySelectorAll('a[href],area[href]'):[];
  for(var j=0;j<anchors.length&&out.links.length<maxLinks;j++)addLink(anchors[j]);

  // Text: what a user would see vs everything the DOM carries.
  out.visibleText=String(acText(container)).replace(/\\s+/g,' ').trim().slice(0,maxText);
  // who the send reaches, from the DOM (the outline cuts a long To: line): see recipients-js.ts
  try{var rcp=acRecipients(root,doc,container);if(rcp)out.recipients=rcp}catch(e){}
  var raw=[];var rawLen=0;
  var hiddenHits=0;
  function isHidden(el){
    for(var n=el;n&&n.nodeType===1;n=n.parentElement){
      if(n.hidden||n.getAttribute('aria-hidden')==='true')return true;
      var s=getComputedStyle(n);
      if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return true;
      if(parseFloat(s.fontSize)<=1)return true;
      if(s.position==='absolute'||s.position==='fixed'){
        var r=n.getBoundingClientRect();
        if(r.right<0||r.bottom<0||r.left>(window.innerWidth||0)+2000||r.top>(window.innerHeight||0)+5000)return true;
        if(r.width<=1&&r.height<=1&&s.overflow!=='visible')return true;
      }
    }
    return false;
  }
  function walk(node,scoreHidden){
    var tw=doc.createTreeWalker(node,NodeFilter.SHOW_TEXT,null);
    var t;
    while((t=tw.nextNode())){
      var p=t.parentElement;
      if(!p)continue;
      if(p.closest&&p.closest('[data-acira-overlay]'))continue;
      var tag=p.tagName;
      if(tag==='SCRIPT'||tag==='STYLE'||tag==='NOSCRIPT'||tag==='TEMPLATE')continue;
      var txt=t.nodeValue.replace(/\\s+/g,' ').trim();
      if(!txt)continue;
      if(scoreHidden&&txt.length>=20&&isHidden(p))hiddenHits++;
      if(rawLen<maxText){raw.push(txt);rawLen+=txt.length+1}
    }
  }
  try{walk(container,false)}catch(e){}
  out.rawTextSample=raw.join(' ').slice(0,maxText);
  try{walk(doc.body||doc.documentElement,true)}catch(e){}
  out.hiddenTextHits=hiddenHits;
  return out;
}`

/** AX slice (<= 60 lines) centred on the target's ref line, from the tab's latest snapshot. */
function sliceAround(text: string, ref: string | undefined): string {
  const lines = text.split('\n')
  if (lines.length <= AX_SLICE_LINES) return lines.join('\n')
  let center = 0
  if (ref) {
    const idx = lines.findIndex((l) => l.includes(`[ref=${ref}]`))
    if (idx >= 0) center = idx
  }
  const start = Math.max(0, Math.min(center - AX_SLICE_LINES / 2, lines.length - AX_SLICE_LINES))
  return lines.slice(start, start + AX_SLICE_LINES).join('\n')
}

/**
 * Collects evidence about the page around `facts.target` for the quarantine investigator. Read-only; the only
 * state touched is the tab's observer baseline when no snapshot exists yet and one must be taken for the AX slice.
 */
export async function collectEvidence(
  ctx: ToolContext,
  facts: ActionFacts,
): Promise<PageEvidence> {
  const empty: PageEvidence = {
    axSlice: '',
    links: [],
    visibleText: '',
    rawTextSample: '',
    hiddenTextHits: 0,
  }
  if (!facts.tabId) return empty
  const page = await pageSessionsFor(ctx.host).get(facts.tabId)

  let axText = page.observer.lastText
  if (axText === undefined) {
    axText = (await page.observer.snapshot().catch(() => undefined))?.text ?? ''
  }
  const axSlice = sliceAround(axText, facts.target?.ref || undefined)

  // Find the element (or body) to run the page-side collector on.
  const target = facts.target
  let session = (await page.getSession()).session
  let objectId: string | undefined
  if (target) {
    const resolved = page.frames.resolveFrameTarget(target.frameId)
    session = resolved.session
    const node = await session.DOM.resolveNode({
      backendNodeId: target.backendNodeId,
      objectGroup: 'acira-evidence',
    }).catch(() => undefined)
    objectId = node?.object?.objectId
  }
  if (!objectId) {
    session = (await page.getSession()).session
    const body = await session.Runtime.evaluate({
      expression: 'document.body',
      objectGroup: 'acira-evidence',
    })
    objectId = body.result?.objectId
  }
  if (!objectId) throw new CdpToolError('element_not_found', 'Could not reach the page to collect evidence.')

  try {
    const result = await session.Runtime.callFunctionOn({
      functionDeclaration: EVIDENCE_FN,
      objectId,
      arguments: [{ value: TEXT_SAMPLE_CHARS }, { value: MAX_LINKS }],
      returnByValue: true,
    })
    if (result.exceptionDetails) {
      throw new CdpToolError(
        'internal',
        result.exceptionDetails.exception?.description ?? 'Evidence collection failed',
      )
    }
    const side = result.result?.value as PageSide
    return {
      axSlice,
      ...(side.form ? { form: side.form } : {}),
      links: side.links ?? [],
      visibleText: side.visibleText ?? '',
      rawTextSample: side.rawTextSample ?? '',
      hiddenTextHits: side.hiddenTextHits ?? 0,
      ...(side.recipients ? { recipients: side.recipients } : {}),
    }
  } finally {
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-evidence' }).catch(() => {})
  }
}
