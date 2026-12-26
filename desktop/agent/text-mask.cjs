// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C (4.2 / N10): secrets a page DISPLAYS as text are painted over before a screenshot, a replay frame or an approval picture is taken, not only password / card FIELDS (browser-host.cjs
// MASK_COLLECT_JS). Page side: every text node whose text holds a secret shape (card number with a Luhn check, API key / token / JWT / private key, IBAN with its mod-97 check, a credential value in
// a link, a recovery / backup code under a "recovery codes" label) has exactly that text covered: with the CSS Custom Highlight API in the document (a range, nothing in the page changes), and in an
// open shadow root (highlights do not cross it) by blanking the smallest element holding the text (data-acira-secret, the same blur the field mask uses). Cleared again with the other tags after the picture.
// The same shapes as packages/agent-core/src/policy/{redaction,displayed-secrets}.ts (a test keeps them in step). What this cannot cover: text that is pixels (an image, a canvas, a video), text in a
// closed shadow root or a cross-origin frame this process cannot script, and a secret split across several text nodes with no label (an OTP typed digit by digit into boxes is a FIELD, handled above).
'use strict';

/** Self-contained (no outside names): it is stringified into the page. Returns [{start,end,kind}] for one text node's text. */
function findSecretSpans(text) {
  var out = [];
  if (!text || text.length < 8 || text.length > 20000) return out;
  function add(s, e, k) { out.push({ start: s, end: e, kind: k }); }
  function luhn(d) { var sum = 0, alt = false; for (var i = d.length - 1; i >= 0; i--) { var n = d.charCodeAt(i) - 48; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; } return sum % 10 === 0; }
  function iban(raw) {
    var s = raw.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
    var r = s.slice(4) + s.slice(0, 4), rem = 0;
    for (var i = 0; i < r.length; i++) { var c = r.charAt(i), v = c >= 'A' ? c.charCodeAt(0) - 55 : c.charCodeAt(0) - 48; rem = (v > 9 ? rem * 100 + v : rem * 10 + v) % 97; }
    return rem === 1;
  }
  var m, re;
  re = /(?<![\d])(?:\d[ -]?){12,18}\d(?![\d])/g;
  while ((m = re.exec(text))) { var d = m[0].replace(/[ -]/g, ''); if (d.length >= 13 && d.length <= 19 && luhn(d)) add(m.index, m.index + m[0].length, 'card'); }
  var keys = [/\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{16,}\b/g, /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, /\bAIza[0-9A-Za-z_-]{35}\b/g, /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, /\b(?:rk|sk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, /\bBearer\s+[A-Za-z0-9._~+\/=-]{24,}/g, /\b(?:api|key|token|secret)[-_][A-Za-z0-9]{16,}\b/gi, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/g];
  for (var k = 0; k < keys.length; k++) { keys[k].lastIndex = 0; while ((m = keys[k].exec(text))) add(m.index, m.index + m[0].length, 'key'); }
  re = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g;
  while ((m = re.exec(text))) { if (iban(m[0])) add(m.index, m.index + m[0].length, 'iban'); }
  var links = [/([?&](?:token|access_token|id_token|refresh_token|otp|magic|magic_link|magiclink|auth|session|sid|jwt|apikey|api_key|secret|password|pwd|reset|verify|verification|ticket|login_token|invite)=)([A-Za-z0-9_\-.~%+\/=]{16,})/gi, /([?&](?:code|key|sig|signature|hash)=)([A-Za-z0-9_\-.~%+\/=]{24,})/gi, /(\/(?:reset|verify|confirm|activate|magic|invite|recover|unsubscribe)[-_a-z]*\/)([A-Za-z0-9_-]{24,})/gi];
  for (var l = 0; l < links.length; l++) { links[l].lastIndex = 0; while ((m = links[l].exec(text))) add(m.index + m[1].length, m.index + m[0].length, 'link'); }
  // a recovery code on its own line / node is judged with its surroundings by the caller (see `recoveryNode` below); inside one text a label followed by codes is handled here
  var lab = /\b(?:recovery|backup|reset|emergency|rescue)[ -]?(?:codes?|keys?)\b/gi, codeRe = /\b(?=[A-Za-z0-9-]*\d)[A-Za-z0-9]{4,6}(?:[- ][A-Za-z0-9]{4,6}){1,2}\b|\b\d{8,10}\b/g, lm;
  while ((lm = lab.exec(text))) {
    var from = lm.index + lm[0].length, win = text.slice(from, from + 800), cm;
    codeRe.lastIndex = 0;
    while ((cm = codeRe.exec(win))) add(from + cm.index, from + cm.index + cm[0].length, 'recovery');
  }
  return out;
}

/** A text node that is a recovery / backup code ON ITS OWN (a list item): the whole trimmed text has the code shape. The caller checks the surroundings for the label. */
function isCodeShaped(trimmed) {
  return /^(?=[A-Za-z0-9-]*\d)[A-Za-z0-9]{4,6}(?:[- ][A-Za-z0-9]{4,6}){1,2}$/.test(trimmed) || /^\d{8,10}$/.test(trimmed);
}

/** Runs in the page (each frame, document + open shadow roots). Returns { ranges, elements, scanned, capped }. */
const MASK_TEXT_JS = '(function(){var find=' + findSecretSpans.toString() + ',isCode=' + isCodeShaped.toString() + ';'
  + 'var out={ranges:0,elements:0,scanned:0,capped:false};var start=Date.now();var NODE_CAP=20000,TIME_CAP=700;var ranges=[];var useHi=typeof Highlight==="function"&&typeof CSS!=="undefined"&&CSS.highlights;'
  + 'var LABEL=/\\b(?:recovery|backup|reset|emergency|rescue)[ -]?(?:codes?|keys?)\\b/i;'
  + 'function ctxHasLabel(n){var el=n.parentElement,depth=0;while(el&&depth<4){var t="";try{t=(el.innerText||el.textContent||"").slice(0,3000);}catch(e){}if(LABEL.test(t))return true;el=el.parentElement;depth++;}return false;}'
  + 'function roots(){var rs=[document],n=0;(function walk(root){var it=document.createTreeWalker(root,1),el;while((el=it.nextNode())&&n<30000){n++;var sr=el.shadowRoot;if(sr&&sr.mode==="open"){rs.push(sr);walk(sr);}}})(document);return rs;}'
  + 'var rs=roots();for(var r=0;r<rs.length;r++){var root=rs[r],inDoc=root===document;'
  + ' var tw=document.createTreeWalker(root,4),node;'
  + ' while((node=tw.nextNode())){'
  + '  if(++out.scanned>NODE_CAP||Date.now()-start>TIME_CAP){out.capped=true;break;}'
  + '  var par=node.parentElement;if(par&&/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|INPUT)$/.test(par.tagName))continue;'
  + '  var v=node.nodeValue;if(!v||v.length<8&&!isCode(v.trim()))continue;'
  + '  var spans=find(v);'
  + '  if(!spans.length){var tr=v.trim();if(tr&&isCode(tr)&&ctxHasLabel(node))spans=[{start:v.indexOf(tr),end:v.indexOf(tr)+tr.length,kind:"recovery"}];}'
  + '  for(var s=0;s<spans.length;s++){'
  + '   if(inDoc&&useHi){try{var rg=document.createRange();rg.setStart(node,spans[s].start);rg.setEnd(node,spans[s].end);ranges.push(rg);out.ranges++;continue;}catch(e){}}'
  + '   if(par&&par!==document.body&&par!==document.documentElement){par.setAttribute("data-acira-secret","1");out.elements++;}'
  + '  }'
  + ' }'
  + '}'
  + 'if(useHi){try{CSS.highlights.delete("acira-secret");if(ranges.length)CSS.highlights.set("acira-secret",new Highlight(...ranges));}catch(e){}}'
  + 'return out;})()';

/** The CSS that paints a highlight range solid (the browser's highlight pseudo-element; no DOM change). Added to the mask style. */
const TEXT_MASK_CSS = '::highlight(acira-secret) { background-color: #1b1b1f; color: #1b1b1f; }';
/** Removes the highlight again (run with the other mask clean-up). */
const TEXT_MASK_CLEAR_JS = '(function(){try{if(typeof CSS!=="undefined"&&CSS.highlights)CSS.highlights.delete("acira-secret");}catch(e){}return true;})()';

module.exports = { findSecretSpans, isCodeShaped, MASK_TEXT_JS, TEXT_MASK_CSS, TEXT_MASK_CLEAR_JS };
