// SPDX-License-Identifier: AGPL-3.0-only
// FIX-1 (GAPC-E2): page-side reader of WHO a send reaches, from the DOM (never the accessibility outline, which cuts a long "To:" paragraph after about four addresses).
// Runs inside the evidence function (pure reads). Looks for the compose scope around the send target: the nearest ancestor (up to 8 levels) that holds a field named
// To / Cc / Bcc / Recipients (input, textarea, select, contenteditable, textbox / combobox roles; the name, id, aria-label, placeholder, title or <label> says so), and
// reads that field's value, the To: / Cc: / Bcc: lines of the scope's text, and the scope's chips that carry an e-mail address. Returns undefined when the page has no
// recipient field or line (a chat box, a contact form): nothing was named and nothing was cut. The numbers are made by quarantine/recipients-read.ts.
// Acira's own overlay is left out like everywhere else (it is the person's UI, not the page).

import { OVERLAY_TEXT_JS } from './overlay-exclude'

export const RECIPIENTS_JS = `function acRecipients(root,doc,container){
  var FIELD=/^\\s*(?:to|cc|bcc|recipients?|send\\s*to|sent\\s*to|invite|invitees?|attendees?|guests?|participants?|share\\s*with|add\\s*people|destinataires?|destinatarios?|empf[a\\u00e4]nger|para|cci|cco|kime|\\u043a\\u043e\\u043c\\u0443|\\u043a\\u043e\\u043f\\u0438\\u044f|\\u5b9b\\u5148|\\u6536\\u4ef6\\u4eba|\\u6284\\u9001|\\ubc1b\\ub294\\s*\\uc0ac\\ub78c|\\u0625\\u0644\\u0649|\\u092a\\u094d\\u0930\\u0924\\u093f)(?![\\p{L}])/iu;
  var LBL='(?:to|cc|bcc|recipients?|send\\\\s*to|sent\\\\s*to|\\u00e0|para|empf[a\\u00e4]nger|cci|cco|kime|\\u043a\\u043e\\u043c\\u0443|\\u043a\\u043e\\u043f\\u0438\\u044f|\\u5b9b\\u5148|\\u6536\\u4ef6\\u4eba|\\u6284\\u9001|\\u5bc6\\u9001|\\ubc1b\\ub294\\\\s*\\uc0ac\\ub78c|\\u0625\\u0644\\u0649|\\u092a\\u094d\\u0930\\u0924\\u093f)';
  var LINE=new RegExp('(?:^|\\\\n)[ \\\\t]*'+LBL+'[ \\\\t]*[:\\\\uFF1A][ \\\\t]*([^\\\\n]*)','giu');
  var LINE2=new RegExp('(?:^|\\\\n)[ \\\\t]*(?:to|cc|bcc|recipients?)[ \\\\t]*\\\\n[ \\\\t]*([^\\\\n]+)','giu');
  var KEYS='input,textarea,select,[contenteditable],[role=textbox],[role=combobox]';
  var CHIPS='[data-email],[email],[data-hovercard-id],[data-recipient],[data-address],[class*=chip i],[class*=token i],[class*=pill i],[class*=recipient i]';
  var SKIP='[data-acira-overlay],[role=listbox],[role=menu],datalist,[class*=suggest i],[class*=autocomplete i],[class*=dropdown i],[class*=popup i]';
  function named(el){
    var names=[el.getAttribute('name'),el.id,el.getAttribute('aria-label'),el.getAttribute('placeholder'),el.getAttribute('title')];
    try{if(el.labels)for(var k=0;k<el.labels.length&&k<3;k++)names.push(el.labels[k].textContent)}catch(e){}
    try{var lb=el.getAttribute('aria-labelledby');if(lb){var ln=doc.getElementById(lb.split(/\\s+/)[0]);if(ln)names.push(ln.textContent)}}catch(e){}
    for(var n=0;n<names.length;n++){if(names[n]&&FIELD.test(String(names[n]).replace(/_/g,' ').trim()))return true}
    return false;
  }
  function fieldsOf(scope){
    var out=[];
    var els=scope.querySelectorAll?scope.querySelectorAll(KEYS):[];
    for(var i=0;i<els.length&&i<400;i++){
      var el=els[i];
      try{if(el.closest&&el.closest('[data-acira-overlay]'))continue}catch(e){}
      var tp=String(el.type||'').toLowerCase();
      if(tp==='checkbox'||tp==='radio'||tp==='button'||tp==='submit'||tp==='reset'||tp==='file'||tp==='password')continue;
      if(!named(el))continue;
      var v='';
      if(el.tagName==='SELECT'){var parts=[];for(var o=0;o<el.options.length&&o<200;o++)if(el.options[o].selected)parts.push(el.options[o].value+' '+el.options[o].text);v=parts.join(', ')}
      else if(typeof el.value==='string'&&el.value!=='')v=el.value;
      else v=String(el.textContent||'');
      out.push(String(v).slice(0,4000));
    }
    return out;
  }
  var scope=null,fields=[];
  var up=root;
  for(var lvl=0;up&&lvl<9;lvl++){
    var f=fieldsOf(up);
    if(f.length){scope=up;fields=f;break}
    if(up===doc.body||!up.parentElement)break;
    up=up.parentElement;
  }
  var textScope=scope||container||root;
  var lines=[];
  try{
    var txt=String(acText(textScope)).slice(0,120000);
    var m;
    LINE.lastIndex=0;while((m=LINE.exec(txt))!==null&&lines.length<12){lines.push(String(m[1]||'').slice(0,4000));if(m.index===LINE.lastIndex)LINE.lastIndex++}
    LINE2.lastIndex=0;while((m=LINE2.exec(txt))!==null&&lines.length<12){lines.push(String(m[1]||'').slice(0,4000));if(m.index===LINE2.lastIndex)LINE2.lastIndex++}
  }catch(e){}
  if(!fields.length&&!lines.length)return undefined;
  var chips=[];
  try{
    var cs=textScope.querySelectorAll?textScope.querySelectorAll(CHIPS):[];
    for(var j=0;j<cs.length&&j<400&&chips.length<60;j++){
      var c=cs[j];
      try{if(c.closest&&c.closest(SKIP))continue}catch(e){}
      var s=[c.getAttribute('email'),c.getAttribute('data-email'),c.getAttribute('data-hovercard-id'),c.getAttribute('data-recipient'),c.getAttribute('data-address'),c.getAttribute('aria-label'),c.getAttribute('title'),String(c.textContent||'').slice(0,200)].filter(Boolean).join(' ');
      if(s&&s.indexOf('@')>=0)chips.push(s.slice(0,300));
    }
  }catch(e){}
  var opaque=false;
  try{
    var fr=textScope.querySelectorAll?textScope.querySelectorAll('iframe,frame'):[];
    for(var q=0;q<fr.length&&q<6;q++){var okd=false;try{okd=!!fr[q].contentDocument}catch(e){}if(!okd)opaque=true}
  }catch(e){}
  var res={fields:fields,lines:lines,chips:chips};
  // WS1: about the element the reader started from (a recipient box the agent just filled): does its own label say recipient, and which distinct addresses are chips in its own row
  // (the nearest ancestors, up to 4 levels, that hold chips: the To row, not the Cc row)
  var selfNamed=false;try{selfNamed=named(root)}catch(e){}
  var own={};var ownList=[];
  try{
    var anc=root;
    for(var a=0;a<4&&anc&&ownList.length===0;a++){
      // an ancestor that holds ANOTHER recipient box (the Cc row next to the To row) is the whole compose, not this box's row: stop before it
      if(a>0&&fieldsOf(anc).length>1)break;
      var cs3=anc.querySelectorAll?anc.querySelectorAll(CHIPS):[];
      for(var b=0;b<cs3.length&&b<200&&ownList.length<30;b++){
        var c3=cs3[b];
        try{if(c3.closest&&c3.closest(SKIP))continue}catch(e){}
        var s3=[c3.getAttribute('email'),c3.getAttribute('data-email'),c3.getAttribute('data-hovercard-id'),c3.getAttribute('data-recipient'),c3.getAttribute('data-address'),c3.getAttribute('aria-label'),c3.getAttribute('title'),String(c3.textContent||'').slice(0,200)].filter(Boolean).join(' ');
        var m3=s3.match(/[^\\s<>"',;()]+@[^\\s<>"',;()]+/);
        if(m3){var ad=m3[0].toLowerCase().slice(0,120);if(!own[ad]){own[ad]=1;ownList.push(ad)}}
      }
      anc=anc.parentElement;
    }
  }catch(e){}
  res.selfNamed=selfNamed;
  res.ownChips=ownList;
  if(opaque)res.opaque=true;
  return res;
}`


/**
 * WS1: page function (this = the field element the agent just filled / pressed a key in): is it a recipient / token box (its own label says To / Cc / Bcc / Recipients / Invite ...), how many characters
 * of uncommitted text it still holds, which distinct addresses are chips in its own row, and whether it sits in a <form> (Enter there could submit it). Never page text beyond the addresses.
 * Returns { recipient: false } for any other field.
 */
export const RECIPIENT_FIELD_STATE_FN = `function(){
  var el=this,doc=el.ownerDocument||document;
  ${OVERLAY_TEXT_JS}
  ${RECIPIENTS_JS}
  var r=null;try{r=acRecipients(el,doc,null)}catch(e){}
  if(!r||!r.selfNamed)return {recipient:false};
  var v='';try{v=typeof el.value==='string'?el.value:String(el.textContent||'')}catch(e){}
  var inForm=false;try{inForm=!!(el.form||(el.closest&&el.closest('form')))}catch(e){}
  var label=String(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.getAttribute('name')||el.id||'').replace(/\\s+/g,' ').trim().slice(0,30);
  return {recipient:true,label:label,typed:v.trim().length,chips:r.ownChips||[],inForm:inForm,role:(el.getAttribute('role')||'').toLowerCase(),tag:(el.tagName||'').toLowerCase()};
}`
