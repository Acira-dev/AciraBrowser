// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD21 (fix 2): the SHAPE of the checkout page a step-like button sits on, read from the live DOM over CDP (never model text, never the page's own claims about the button): is there a visible payment-card field
// (in the button's own form or anywhere on the page, a payment provider's card frame included), is a saved payment method chosen, is an order total with an amount shown, and does a step indicator say that more steps
// follow. The policy (policy/classify.ts, stepAdjust) uses it to tell moving THROUGH a checkout ("Proceed to Checkout", "Continue to payment", a bare "Continue") from the control that commits the order: the shape can
// only ever stop a purchase from being read as a step; missing facts, a card field, or a chosen method with a total and no further step all leave the control a purchase.
//
// The idea (a generic confirm label is a payment only when the page shows money next to it; the form and its default button decide what a submission does) follows nanobrowser's sensitivity classifier
// (src/browser-control/core/interaction/classify.ts, Apache-2.0), written independently: the amount pattern (a currency sign before a number, a code or word after it) is the same idea as its probe's findMoney.
//
// The read is one page-function call and only runs for a control whose own label looks like a checkout step or a confirm word (SHAPE_HINT); every other click pays nothing.

import type { PageShapeFacts } from '../contracts'
import type { ProtocolApi } from './protocol'

/** Words of a label that make the page shape worth reading (a step, a confirm word, a payment word). Kept wide: a read that finds nothing costs one call, a missing read keeps the control a purchase. */
export const SHAPE_HINT = /check.?out|continue|next|proceed|payment|\bpay|place|order|submit|confirm|complete|review|purchase|buy|finish|done|shipping|delivery|billing|kasse|caisse|caja|cassa|weiter|suivant|siguiente|avanti|continuer|continuar|continua/i

export const PAGE_SHAPE_FN = String.raw`function(){
  var el=this, doc=el.ownerDocument||document, win=doc.defaultView;
  var out={card:false,formCard:false,saved:false,total:false,more:false};
  function vis(n){try{if(!n||n.type==='hidden')return false;var cs=win.getComputedStyle(n);if(cs.display==='none'||cs.visibility==='hidden')return false;var r=n.getBoundingClientRect();return r.width>0&&r.height>0}catch(e){return false}}
  var form=null;try{form=el.form||(el.closest?el.closest('form'):null)}catch(e){}
  var CARD=/cc-(?:number|csc|exp)|card[ _-]?number|cardnumber|\bcvv\b|\bcvc\b|security[ _-]?code|card[ _-]?expir|expir(?:y|ation)[ _-]?(?:date|month|year)|credit[ _-]?card|debit[ _-]?card|\bcardholder|card[ _-]?holder/i;
  var PAYFRAME=/stripe|adyen|braintree|checkout\.com|hosted[ _-]?field|card[ _-]?(?:number|frame|element)|secure[ _-]?(?:card|payment)|payment[ _-]?(?:frame|element|iframe)|recurly|worldpay|cybersource|authorize\.net|squareup|card-fields/i;
  try{
    var nodes=doc.querySelectorAll('input,select,iframe');
    var lim=Math.min(nodes.length,600);
    for(var i=0;i<lim;i++){
      var n=nodes[i], tag=(n.tagName||'').toLowerCase(), s;
      if(tag==='iframe'){
        s=[n.getAttribute('src'),n.getAttribute('name'),n.getAttribute('title'),n.id,n.className&&String(n.className)].join(' ');
        if(PAYFRAME.test(s)&&vis(n)){out.card=true;if(form&&form.contains(n))out.formCard=true}
        else if(form&&form.contains(n)&&vis(n)){var fd=null;try{fd=n.contentDocument}catch(e){} if(!fd)out.card=true} /* ORDER1: a frame the page cannot read (cross-origin) inside the form this control submits: whatever it holds, it may take payment: card evidence by structure */
        continue;
      }
      if(tag==='input'&&(n.type==='hidden'||n.type==='submit'||n.type==='button'||n.type==='image'))continue;
      s=[n.getAttribute('autocomplete'),n.getAttribute('name'),n.id,n.getAttribute('placeholder'),n.getAttribute('aria-label'),n.getAttribute('data-elements-stable-field-name'),n.getAttribute('data-braintree-name')].join(' ');
      if(CARD.test(s)&&vis(n)){out.card=true;if(form&&form.contains(n))out.formCard=true}
    }
  }catch(e){out.card=true}
  var text='';
  try{text=String((doc.body&&doc.body.innerText)||'').slice(0,60000)}catch(e){}
  var PAYDESC=/\b(?:visa|mastercard|master card|amex|american express|discover|diners|jcb|unionpay|paypal|apple pay|google pay|shop pay|klarna|affirm|afterpay|venmo|saved card|card ending|ending in|ending with)\b|(?:•|\*|x){2,}\s?\d{4}\b/i;
  try{
    var rs=doc.querySelectorAll('input[type=radio]:checked,input[type=checkbox]:checked,[role=radio][aria-checked=true],select');
    for(var j=0;j<Math.min(rs.length,200)&&!out.saved;j++){
      var r=rs[j], lab='', par=null;
      try{lab=(r.labels&&r.labels[0]?r.labels[0].innerText:'')||''}catch(e){}
      try{par=r.closest?r.closest('label,li,tr,div'):null}catch(e){}
      var txt=lab+' '+(par?String(par.innerText||'').slice(0,200):'')+' '+((r.tagName==='SELECT'&&r.selectedOptions&&r.selectedOptions[0])?r.selectedOptions[0].text:'');
      if(PAYDESC.test(txt)&&vis(r.tagName==='INPUT'&&r.type==='radio'?(par||r):r))out.saved=true;
    }
    if(!out.saved&&/\b(?:payment(?: method)?|paying with|pay with|card)\b[^\n]{0,60}(?:visa|mastercard|master card|amex|american express|paypal|apple pay|google pay|ending in \d{4}|(?:•|\*){2,}\s?\d{4})/i.test(text))out.saved=true;
    if(!out.saved&&/\bending in \d{4}\b/i.test(text))out.saved=true;
  }catch(e){}
  try{
    out.total=/\b(?:order total|grand total|total(?: (?:due|amount|price|payable|to pay))?|amount due|to pay|you pay|estimated total|balance due)\b[^\n\d$€£¥₹]{0,25}(?:[$€£¥₹]\s?\d|\d[\d.,]*\s?(?:usd|eur|gbp|jpy)\b|\d[\d.,]*)/i.test(text);
    /* ORDER1: ANY price on the page is evidence of money too (it keeps a bare "Submit order" a purchase): a currency sign or an ISO code on either side of a number, with a decimal point or comma, in the page text, its open shadow roots and its same-origin frames. It only ever adds to total, so it can only make a step MORE of a commit. Images and cross-origin frames cannot be read: a cross-origin frame inside the control's own form counts as card evidence above. */
    if(!out.total){
      var SYM='[$€£¥₹₩₺₽₪฿]', COD='(?:usd|eur|gbp|jpy|chf|cad|aud|nzd|inr|sek|nok|dkk|pln|czk|huf|brl|mxn|cny|rub|zł|kr|kč)';
      var MONEY=new RegExp(SYM+'\\s?\\d|\\d[\\d.,   ]*\\s?(?:'+SYM+'|'+COD+'(?![a-z]))|(?:^|[^a-z])'+COD+'\\s?\\d','i');
      var mt=text;
      function more(d,depth){
        try{
          var all=d.querySelectorAll('*');
          for(var e=0;e<Math.min(all.length,3000)&&mt.length<200000;e++){
            var sr=all[e].shadowRoot; if(sr){try{mt+=' '+String(sr.textContent||'').slice(0,20000)}catch(x){}}
            if(depth<2&&all[e].tagName==='IFRAME'){try{var cd=all[e].contentDocument; if(cd&&cd.body){mt+=' '+String(cd.body.innerText||'').slice(0,20000);more(cd,depth+1)}}catch(x){}}
          }
        }catch(x){}
      }
      more(doc,0);
      out.total=MONEY.test(mt);
    }
  }catch(e){}
  try{
    var ac=doc.querySelectorAll('[aria-current="step"]');
    for(var a=0;a<Math.min(ac.length,20)&&!out.more;a++){if(vis(ac[a]))out.more=true}
    var m=/step\s+(\d+)\s*(?:of|\/)\s*(\d+)/i.exec(text);
    if(m&&Number(m[1])<Number(m[2]))out.more=true;
    if(!out.more){
      var cs=doc.querySelectorAll('ol,ul,nav,[class*=step i],[class*=progress i],[class*=wizard i],[class*=breadcrumb i],[id*=step i]');
      var ACT=/(?:^|[\s_-])(?:active|current|is-active|selected|in-progress|is-current)(?:$|[\s_-])/i;
      for(var k=0;k<Math.min(cs.length,60)&&!out.more;k++){
        if(!vis(cs[k]))continue;
        var kids=cs[k].children;
        if(!kids||kids.length<3||kids.length>12)continue;
        var at=-1;
        for(var q=0;q<kids.length;q++){var kc=String(kids[q].className||'');if(ACT.test(kc)||kids[q].getAttribute('aria-current')){at=q;break}}
        if(at>=0&&at<kids.length-1&&/step|progress|wizard|checkout|breadcrumb|stepper/i.test(String(cs[k].className||'')+' '+String(cs[k].id||'')+' '+String(cs[k].getAttribute('aria-label')||'')))out.more=true;
      }
    }
  }catch(e){}
  return out;
}`

/** The shape of the page the element sits on, or undefined when it could not be read (then the control stays what its label and context say: a purchase when they say so). */
export async function readPageShape(session: ProtocolApi, objectId: string): Promise<PageShapeFacts | undefined> {
  try {
    const r = await session.Runtime.callFunctionOn({ functionDeclaration: PAGE_SHAPE_FN, objectId, returnByValue: true })
    return normalizePageShape(r.result?.value)
  } catch {
    return undefined
  }
}

export function normalizePageShape(raw: unknown): PageShapeFacts | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const b = (k: string): boolean => o[k] === true
  if (typeof o.card !== 'boolean') return undefined
  return { card: b('card'), formCard: b('formCard'), saved: b('saved'), total: b('total'), more: b('more') }
}
