'use strict';
// Whether the page a tab shows is probably an article, for the Reader button in the address field. Asked once per navigation, after the load,
// when the page is idle; nothing is parsed, copied or changed (Reader itself still extracts only when asked: reader.cjs).
const WORLD=998;
/** reader.cjs's rule, written again here: requiring reader.cjs reads Readability and DOMPurify from disk, which a tab must not pay for before Reader is used (tests/reader-button.test.ts holds the two equal). */
function pageURL(value){try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}}
/** After a navigation inside one document (history.pushState), the time the page gets to draw the new view before it is judged. */
const IN_PAGE_SETTLE_MS=700;

// Runs in an isolated world with the page's DOM. The scoring is Mozilla Readability's isProbablyReaderable (Readability-readerable.js,
// Apache-2.0, vendor/readability/LICENSE.md), with its defaults (minContentLength 140, minScore 20); the two size limits are Reader's own
// (reader.cjs extractArticle), so the button is never offered for a page Reader would refuse for its size.
function judgeReadable(){
 const unlikely=/-ad-|ai2html|banner|breadcrumbs|combx|comment|community|cover-wrap|disqus|extra|footer|gdpr|header|legends|menu|related|remark|replies|rss|shoutbox|sidebar|skyscraper|social|sponsor|supplemental|ad-break|agegate|pagination|pager|popup|yom-remote/i,maybe=/and|article|body|column|content|main|shadow/i;
 if(!document.body||document.getElementsByTagName('*').length>50000)return false;
 const nodes=new Set(document.querySelectorAll('p, pre, article'));
 for(const br of document.querySelectorAll('div > br'))nodes.add(br.parentNode);
 let score=0;
 for(const node of nodes){
  const hidden=node.style?.display==='none'||node.hasAttribute('hidden')||node.getAttribute('aria-hidden')==='true'&&!String(node.getAttribute('class')||'').includes('fallback-image');
  if(hidden)continue;
  const names=(node.getAttribute('class')||'')+' '+(node.id||'');
  if(unlikely.test(names)&&!maybe.test(names)||node.matches('li p'))continue;
  const length=node.textContent.trim().length;
  if(length<140)continue;
  score+=Math.sqrt(length-140);
  if(score>20)return document.body.textContent.length<=1000000;
 }
 return false;
}
const judgeWhenIdle=judge=>new Promise(done=>{const look=()=>{try{done(judge()===true);}catch{done(false);}};if(typeof requestIdleCallback==='function')requestIdleCallback(look,{timeout:3000});else setTimeout(look,200);});
const CODE=`(${judgeWhenIdle.toString()})(${judgeReadable.toString()})`;

/** The address to ask about, or null: web pages only (what Reader takes), and never a site's front page, whose teasers read like text (Firefox's rule). */
function candidate(value){const href=pageURL(value);if(!href)return null;const url=new URL(href);return url.pathname==='/'&&!url.search&&!/^#[!/]/.test(url.hash)?null:href;}
/** One document, one answer: a plain #anchor is the same page; a #/route or #!route is another. */
const documentKey=value=>/#(?![!/])/.test(value)?value.slice(0,value.indexOf('#')):value;

/** Watches one page. `report(url)` says the document at `url` is readable; `report(null)` says the tab's page is not (or not known yet). */
function watchReadable(wc,{report,enabled=()=>true,settleMs=IN_PAGE_SETTLE_MS,setTimer=setTimeout,clearTimer=clearTimeout}){
 // `asked` is the document already asked about since the last navigation began; `version` drops an answer that arrives after another navigation.
 let asked=null,answer=false,version=0,timer=null;
 const stop=()=>{if(timer!==null){clearTimer(timer);timer=null;}};
 async function ask(){
  if(wc.isDestroyed()||wc.isLoadingMainFrame()||!enabled())return;
  const shown=wc.getURL(),key=documentKey(shown);
  if(key===asked){report(answer?pageURL(shown):null);return;}
  const url=candidate(shown),mine=++version;asked=key;answer=false;
  if(!url){report(null);return;}
  let found=false;
  try{found=await wc.executeJavaScriptInIsolatedWorld(WORLD,[{code:CODE}],false)===true;}catch{}
  if(mine!==version||wc.isDestroyed()||documentKey(wc.getURL())!==key)return;
  answer=found;report(found?pageURL(wc.getURL()):null);
 }
 wc.on('did-start-navigation',details=>{if(!details.isMainFrame||details.isSameDocument)return;stop();version++;asked=null;answer=false;report(null);});
 // Both ends of a load: onload, and the end of loading (a stopped load, a page restored by Back, a navigation that became a download and left the page as it was). The second one of the two asks nothing.
 wc.on('did-finish-load',()=>{void ask();});
 wc.on('did-stop-loading',()=>{void ask();});
 wc.on('did-navigate-in-page',(_event,url,isMainFrame)=>{if(!isMainFrame)return;stop();if(documentKey(url)===asked){report(answer?pageURL(url):null);return;}version++;asked=null;answer=false;report(null);timer=setTimer(()=>{timer=null;void ask();},settleMs);});
 wc.once('destroyed',()=>{stop();version++;});
}
module.exports={watchReadable,judgeReadable,candidate,documentKey,pageURL,IN_PAGE_SETTLE_MS,CODE};
