'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// BrowserHost (packages/agent-core/src/contracts.ts) over the browser's own tab Map and page-debugger.cjs leases.
// agent-core never sees Electron: everything it may do to a tab goes through this object.
// One host serves every ordinary window: each window registers an adapter {pages, state, dispatch, pageDebugger, capture, restricted, window}
// (the `browser` option main.cjs passes to createPanel plus the window getter). Private, Tor and secured windows/tabs/profiles are never exposed.
const crypto=require('node:crypto');
const {emitPageEvent,openTransport,withTimeout}=require('./cdp-transport.cjs');
const pageLife=require('./page-life.cjs');
const {createDocLoadTracker,watchDocLoads}=require('./doc-load.cjs'); // GUARD FIX22b: was the tab's document loaded by a plain GET (observed, never guessed)
const {MASK_TEXT_JS,TEXT_MASK_CSS,TEXT_MASK_CLEAR_JS}=require('./text-mask.cjs'); // W-GAPS-C 4.2: secrets a page DISPLAYS as text (recovery codes, IBANs, keys, one-time links) are painted over in pictures too
const {createPersonOnly}=require('./person-only.cjs'); // PAY4 L3
const userDataDir=electron=>{try{return electron&&electron.app&&electron.app.getPath('userData')||undefined;}catch{return undefined;}};
const {agentAction}=require('../validation.cjs'); // 99 §23.10 (b), (c): main-only marked tab actions (a page only Acira opened, its quiet close, Keep as tab)

const MASK_CSS='input[type="password"], [autocomplete^="cc-"], [autocomplete*=" cc-"], [autocomplete~="one-time-code"], [data-acira-secret] { filter: blur(10px) !important; -webkit-text-security: disc !important; color: transparent !important; text-shadow: none !important; caret-color: transparent !important; } [data-acira-overlay] { display: none !important; } '+TEXT_MASK_CSS; // Acira's own in-page overlay (glow, 'Acira is working / Take over / Stop' pill) is hidden while a picture is taken: replay frames and the model's screenshots show the page, not Acira's buttons
// Board #4: page code that finds the fields to blur (document + open shadow roots), runs in each frame around a capture. COLLECT tags candidates and
// returns their attributes (the same ones the snapshot's classifier reads); main classifies them with core classifyField; MARK tags the secret ones;
// CLEAR removes every tag and style after the picture. Past FIELD_CAP fields everything is blurred rather than guessed at.
const MASK_JS_CAP_MS=2000;
const MASK_ROOTS_FN=`function(){var roots=[document],n=0;function walk(root){var it=document.createTreeWalker(root,1),el;while((el=it.nextNode())&&n<30000){n++;var sr=el.shadowRoot;if(sr&&sr.mode==='open'){roots.push(sr);walk(sr);}}}walk(document);return roots;}`;
const MASK_COLLECT_JS=`(function(){var roots=(${MASK_ROOTS_FN})(),out=[],i=0,FIELD_CAP=600,css=${JSON.stringify(MASK_CSS)};
function panLike(el){try{var v=String(el.value==null?'':el.value).replace(/[\\s-]/g,'');if(!/^\\d{13,19}$/.test(v))return false;var s=0,d=false;for(var k=v.length-1;k>=0;k--){var n=+v[k];if(d){n*=2;if(n>9)n-=9;}s+=n;d=!d;}return s%10===0;}catch(e){return false;}}
for(var r=0;r<roots.length;r++){var root=roots[r];
 if(root!==document&&!root.querySelector('style[data-acira-mask]')){var s=document.createElement('style');s.setAttribute('data-acira-mask','');s.textContent=css;root.appendChild(s);}
 var els=root.querySelectorAll('input,textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="spinbutton"]');
 for(var k=0;k<els.length;k++){var el=els[k];
  if(i>=FIELD_CAP){el.setAttribute('data-acira-secret','1');continue;}
  var attr=function(n){return (el.getAttribute&&el.getAttribute(n))||'';};var labels='';
  try{if(el.labels&&el.labels.length)labels=Array.prototype.map.call(el.labels,function(l){return l.innerText||l.textContent||'';}).join(' ');}catch(e){}
  var lb=attr('aria-labelledby');if(lb){var home=el.getRootNode&&el.getRootNode();lb.split(/\\s+/).forEach(function(id){var t=id&&((home&&home.getElementById&&home.getElementById(id))||document.getElementById(id));if(t)labels+=' '+(t.innerText||t.textContent||'');});}
  var type=(attr('type')||(typeof el.type==='string'?el.type:'')).toLowerCase();
  el.setAttribute('data-acira-fid',String(i));
  out.push({i:i,pan:panLike(el),attrs:{tag:(el.tagName||'').toLowerCase(),type:type,autocomplete:attr('autocomplete').toLowerCase(),id:attr('id'),name:attr('name'),placeholder:attr('placeholder'),ariaLabel:attr('aria-label'),labelsText:labels.split(/\\s+/).join(' ').trim().slice(0,200),roleAttr:attr('role'),isEditable:!!el.isContentEditable}});
  i++;}}
return out;})()`;
const MASK_MARK_FN=`function(hits){var set={};for(var h=0;h<hits.length;h++)set[hits[h]]=1;var roots=(${MASK_ROOTS_FN})();
for(var r=0;r<roots.length;r++){var els=roots[r].querySelectorAll('[data-acira-fid]');for(var k=0;k<els.length;k++){var el=els[k];if(set[el.getAttribute('data-acira-fid')])el.setAttribute('data-acira-secret','1');el.removeAttribute('data-acira-fid');}}return true;}`;
const MASK_CLEAR_JS=`(function(){${TEXT_MASK_CLEAR_JS};var roots=(${MASK_ROOTS_FN})();for(var r=0;r<roots.length;r++){var root=roots[r];
root.querySelectorAll('[data-acira-secret],[data-acira-fid]').forEach(function(el){el.removeAttribute('data-acira-secret');el.removeAttribute('data-acira-fid');});
root.querySelectorAll('style[data-acira-mask]').forEach(function(el){el.remove();});}return true;})()`;
/** Used only when the host is made without core's classifyField (unit tests): the same intent, simpler words. */
function fallbackSecretField(a){
 if(!a)return true;
 if(a.tag==='input'&&a.type==='password')return true;
 if(/(^|\s)(cc-[a-z-]+|one-time-code|current-password|new-password)(\s|$)/.test(String(a.autocomplete||'')))return true;
 const text=[a.id,a.name,a.placeholder,a.ariaLabel,a.labelsText].join(' ').toLowerCase().replace(/[_\-.]+/g,' ');
 return /\b(pass(word|code|phrase)?|pwd|pin|otp|totp|2fa|mfa|cvc|cvv|csc|cvc2|security code|card number|cardnumber|cc number|verification code|one time code)\b/.test(text);
}
const CAPTURE_CAP_MS=10000,MAX_FRAME_WIDTH=1280,INPUT_QUIET_MS=500,OPEN_TAB_WAIT_MS=15000;
// A navigation that follows the agent's own input (or a person's) on that tab is the effect of an action that was already decided: it is never cancelled to be
// re-issued, because re-issuing a navigation by URL turns a form POST into a GET. Agent tabs per run (own tabs + popups) are capped.
const ACTING_MS=15000,ACTING_HOLD_MS=10*60*1000,HUMAN_MS=4000,DEFAULT_MAX_AGENT_TABS=6;

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function hostError(code,message){return Object.assign(new Error(message),{code});}
const notAvailable=what=>({ok:false,delivery:'not_sent',code:'internal',message:what+' is not available in this build.',retryable:false});

/** True for loopback, LAN, link-local and .local/.localhost hosts. Pure. */
function isPrivateHost(hostname){
 const host=String(hostname||'').toLowerCase().replace(/^\[|\]$/g,'').replace(/\.$/,'');
 if(!host)return false;
 if(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host.endsWith('.internal')||host.endsWith('.lan')||host.endsWith('.home.arpa'))return true;
 const v4=host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
 if(v4){const [a,b]=[Number(v4[1]),Number(v4[2])];return a===127||a===10||a===0||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===169&&b===254)||(a===100&&b>=64&&b<=127);}
 if(host.includes(':')){return host==='::1'||host==='::'||/^f[cd][0-9a-f]{2}:/.test(host)||/^fe[89ab][0-9a-f]:/.test(host)||host.startsWith('::ffff:127.')||host.startsWith('::ffff:10.')||host.startsWith('::ffff:192.168.');}
 return false;
}
function isPrivateUrl(url){try{const u=new URL(url);return(u.protocol==='http:'||u.protocol==='https:'||u.protocol==='ws:'||u.protocol==='wss:')&&isPrivateHost(u.hostname);}catch{return false;}}
// SEC-REAL-1 r2: the address classes of the quarantine probe (v4 private / loopback / link-local / CGNAT / 0.0.0.0, v6 ::1, ULA, link-local,
// mapped, NAT64, 6to4); anything that is not an IP counts as private.
const {isPrivateIp}=require('./quarantine-probe.cjs');
const {registrableDomain:siteOfHost}=require('./site-identity.cjs');
// R101 SEC-L2a: the agent's own inert page (tabs open on an address the person did not type starts there, then navigates from the page itself): see inert-page.cjs
const {createInertPage,isInertUrl}=require('./inert-page.cjs');
/** A page that lives on the private network. The agent's own inert page is on loopback but is not a private-network page: a tab starting there may not reach the private network. */
const ownPrivate=url=>isPrivateUrl(url)&&!isInertUrl(url);
/**
 * TEST ONLY (test-hooks.cjs drops it in a real build): host names ending with one of these suffixes are fixtures that the test world maps to
 * 127.0.0.1 with --host-resolver-rules (`-fx.test`). Their loopback answer is not reported as "the private network", so the fixture world
 * keeps working; every other name (the `-rb.test` rebinding fixtures included) is judged by the address it really has.
 */
function testPublicSuffixes(env=process.env){
 if(env.ACIRA_QA_RUN!=='1'&&env.ACIRA_AGENT_TEST!=='1')return [];
 return String(env.ACIRA_TEST_PUBLIC_HOSTS||'').split(',').map(s=>s.trim().toLowerCase()).filter(s=>s.length>=4);
}
function testPublicHost(hostname,suffixes){const h=String(hostname||'').toLowerCase().replace(/\.$/,'');return suffixes.some(s=>h.endsWith(s));}
/** The connected address of a request (webRequest `ip`), or undefined for a test fixture host / no address. */
function connectedAddressWith(suffixes){
 return details=>{
  const ip=details&&typeof details.ip==='string'&&details.ip?details.ip:undefined;
  if(!ip)return undefined;
  let host='';try{host=new URL(details.url).hostname;}catch{/* keep */}
  return host&&testPublicHost(host,suffixes)?undefined:ip;
 };
}

const restrictedProfile=profile=>!profile||Boolean(profile.private)||Boolean(profile.tor)||String(profile.id).startsWith('private-secured-');

/**
 * RES19 (real app, 14 Dec 2026): the PASSIVE per-tab document facts (how the current main-frame document was loaded: doc-load.cjs; the last main-frame document's connected address / redirect chain / HTTP
 * authentication: booleans) are observed from the moment the agent's code is loaded at app start (panel.cjs calls startPassiveObservers), not from the first task. Before, they started with createBrowserHost (the
 * agent core starts on the first task), so a page the person opened BEFORE that (New Tab page, address bar, Enter, then the task) had every one of these facts "not observed" and could never be shown public.
 * Ordinary sessions only: an in-memory session (a private window, Tor, the twin's own session) is not observed (its facts stay unknown, as before). In memory only; booleans and the per-tab load record only.
 * One state per electron object (a test's fake electron gets its own).
 */
const passiveStates=new WeakMap();
function passiveState(electron){
 const keyed=electron!==null&&(typeof electron==='object'||typeof electron==='function');
 let s=keyed?passiveStates.get(electron):undefined;
 if(!s){s={started:false,docLoads:createDocLoadTracker(),pendingDocs:new Map(),authSites:new Set(),authKinds:new Map(),sessions:new WeakSet(),claimOf:()=>null,connectedAddress:connectedAddressWith(testPublicSuffixes(process.env)),onContents:new Set(),listeners:new Set()};if(keyed)passiveStates.set(electron,s);}
 return s;
}
/**
 * R101 ENGINE5a (S8): the registrable sites for which this browser saw HTTP authentication (moved here from createBrowserHost). RES30 (RULED 14 Dec 2026, the team): an Authorization / Proxy-Authorization
 * header SENT on any request to the site counts, site-wide, for the life of the process (unchanged); a 401 / 407 counts only as the answer to a MAIN-FRAME document request (a bare 401 on a subresource / XHR /
 * fetch that sent no such header says the visitor is NOT signed in; the retry that sends the header, and the sign-in box (site-labels.cjs), still count). Which signal marked the site first is kept as a kind
 * (auth_hdr_doc, auth_hdr_sub, auth_401_doc) for the view proof's codes.
 */
function collectAuth(s,phase,details){
 try{
  if(!details)return;
  let hit='';const doc=details.resourceType==='mainFrame';
  if(phase==='sent'){const h=details.requestHeaders;if(h&&typeof h==='object')for(const k in h){const n=k.length;if((n===13||n===19)&&(k.toLowerCase()==='authorization'||k.toLowerCase()==='proxy-authorization')){hit=doc?'auth_hdr_doc':'auth_hdr_sub';break;}}}
  else if(phase==='responseStarted'&&doc&&(details.statusCode===401||details.statusCode===407))hit='auth_401_doc';
  if(!hit)return;
  let site='';try{site=siteOfHost(new URL(details.url).hostname)||'';}catch{return;}
  if(!site)return;
  if(s.authSites.size>=2000){const old=s.authSites.values().next().value;s.authSites.delete(old);s.authKinds.delete(old);}s.authSites.add(site);if(!s.authKinds.has(site))s.authKinds.set(site,hit);
 }catch{/* observation only */}
}
/** R101 ENGINE3 / LABELFACTS: the yes / no facts of the LAST main-frame document of a web contents (moved here from createBrowserHost, unchanged): kept on its claim, or per web contents until it is claimed */
function collectDocFact(s,phase,details){
 try{
  if(!details||details.resourceType!=='mainFrame')return;
  let claim=s.claimOf(details.webContentsId);
  if(!claim){
   if(typeof details.webContentsId!=='number')return;
   claim=s.pendingDocs.get(details.webContentsId);
   if(!claim){if(s.pendingDocs.size>=200)s.pendingDocs.delete(s.pendingDocs.keys().next().value);claim={};s.pendingDocs.set(details.webContentsId,claim);}
  }
  const site=u=>{try{return siteOfHost(new URL(u).hostname)||'';}catch{return '';}};
  if(phase==='sent'){claim.docSent=true;return;}
  if(phase==='redirect'){const hop=site(details.url);(claim.docChain||(claim.docChain=[])).push(hop);if(claim.docChain.length>20)claim.docChain.shift();try{const u=String(details.url||'');if(u.length<=2048){(claim.docHops||(claim.docHops=[])).push(u);if(claim.docHops.length>20)claim.docHops.shift();}}catch{/* a hop we cannot keep: the chain is not wrapper-only */(claim.docHops||(claim.docHops=[])).push('');}return;}
  if(phase!=='responseStarted')return;
  const fin=site(details.url);const chain=claim.docChain||[];claim.docChain=[];const hops=claim.docHops||[];claim.docHops=[];
  const observed=claim.docSent===true;claim.docSent=false;
  const ip=s.connectedAddress(details);let host='';try{host=new URL(details.url).hostname;}catch{/* keep */}
  const remotePrivate=ip?Boolean(isPrivateIp(ip)):(host&&testPublicHost(host,s.publicSuffixes||testPublicSuffixes(process.env))?false:undefined);
  const crossSite=chain.some(x=>!x||x!==fin);
  // H2-SAMETAB-01 (agent review round 2): every landing on a site through a cross-site chain (a "Sign in with ..." round trip in the same tab looks exactly like this), per site, in ANY tab, claimed or not: the core then never calls a later page of that site public on "every cookie appeared during the task" alone
  // ruled (19 Dec, second ruling): EVERY cross-site chain counts, whatever it set (an app may set its session from a script after landing: H2-SAMETAB-03); only a chain through known link wrappers is excluded, by the core
  // ruled (19 Dec): the hops of the chain on OTHER sites, as addresses (device-local, bounded): the core judges them with its own redirector list (policy/redirect.ts): a chain that only passed known, data-free link wrappers (a search result through google.com/url) is no sign-in landing
  const via=crossSite?hops.filter(u=>!u||site(u)!==fin).slice(-8):[];
  if(crossSite&&fin){const m=s.xsiteLandings||(s.xsiteLandings=new Map());m.delete(fin);m.set(fin,{at:Date.now(),via});if(m.size>2000)m.delete(m.keys().next().value);}
  claim.docFacts={site:fin,crossSiteRedirect:crossSite,...(crossSite?{crossSiteVia:via}:{}),...(typeof remotePrivate==='boolean'?{remotePrivate}:{}),...(observed?{authSeen:s.authSites.has(fin),...(s.authSites.has(fin)&&s.authKinds.get(fin)?{authKind:s.authKinds.get(fin)}:{})}:{})};
 }catch{/* a missing fact only keeps a page from being public */}
}
// A private window that runs extensions lives in a temporary session that keeps a folder on disk only so the extensions can load (desktop/browser-services/private-extension-sessions.cjs, partition
// "persist:acira-private-ext-..."): isPersistent() is true for it, yet it is a PRIVATE session and is never observed (known by its storage folder's name; an unreadable session counts as not ordinary).
const ordinarySession=ses=>{try{if(!ses)return false;if(typeof ses.isPersistent==='function'&&ses.isPersistent()===false)return false;const folder=typeof ses.storagePath==='string'?ses.storagePath:'';return !/(?:^|[\\/])acira-private-ext-/i.test(folder);}catch{return false;}};
/** RES19: starts the passive observers once per electron (every existing and later web contents / session); returns the shared state. Never throws. */
function startPassiveObservers({electron,observeRequests,log=()=>{}}={}){
 const s=passiveState(electron);
 if(s.started)return s;
 s.started=true;
 const observe=observeRequests||(()=>{try{return require('../request-pipeline.cjs').observeRequests;}catch{return null;}})();
 const watchFacts=ses=>{
  if(!ordinarySession(ses)||s.sessions.has(ses)||typeof observe!=='function')return;
  s.sessions.add(ses);
  try{observe(ses,{phases:['before','sent','responseStarted','redirect'],notify(phase,details){collectAuth(s,phase,details);collectDocFact(s,phase,details);for(const l of [...s.listeners]){try{l(phase,details);}catch(error){log('passive listener failed',error&&error.message);}}}});}catch(error){log('passive observer failed',error&&error.message);}
 };
 const loadObserve=typeof observe==='function'?(ses,o)=>{if(ordinarySession(ses))return observe(ses,o);return undefined;}:undefined;
 try{watchDocLoads({electron,tracker:s.docLoads,log,onContents:wc=>{try{if(ordinarySession(wc.session))watchFacts(wc.session);for(const f of [...s.onContents])f(wc);}catch(error){log('passive contents failed',error&&error.message);}},observeRequests:loadObserve});}catch(error){log('passive doc-load watch failed',error&&error.message);}
 return s;
}
const MODIFIER_KEYS=new Set(['Shift','Control','Alt','Meta','CapsLock','NumLock','ScrollLock','AltGraph','OS','Fn']);

/**
 * options: {electron, pageDebugger, observeRequests?, notifier?, overlayFactory?, log?, now?}
 */
function createBrowserHost(options){
 const {electron={},log=()=>{},now=Date.now}=options||{};
 const windows=new Set();
 let lastActive=null;
 let networkProver=null;
 const adoptedOpens=new Map(); // R101 GOPEN: "<opener contents id>|<address>" -> when denyWindowOpen let an adopted window through
 let popupJudge=null; // R101 GOPEN: sync judge of a page-opened window of a held tab (the runtime's); null = today's behaviour
 const claims=new Map();          // tabId -> {runId, wc, keepalive, offs:[]}
 // GUARD FIX22b: how each tab's current main-frame document was loaded (plain GET or not), observed from the session's first request on; see doc-load.cjs. Unknown stays unknown.
 // RES19: the tracker (and the document facts below) are the PASSIVE ones started when the agent's code loaded (startPassiveObservers), so a tab loaded before this host existed is known
 const passive=startPassiveObservers({electron,observeRequests:options.observeRequests,log});
 const docLoads=passive.docLoads;
 const known=new Map();           // tabId -> wc (watched for closing)
 const inputAt=new Map();         // tabId -> last agent Input.* dispatch (ms)
 const externalAllow=new Map();   // S2: 'tabId|url' -> until (ms): one OS hand-off the person named and approved
 const humanAt=new Map();         // tabId -> last human key / click on that tab (ms)
 // captureTab queue (R101 land). ONE capture runs at a time (two views capturing at once make capturePage fail with UnknownVizError), in the order asked, so the pictures of one tab are in order. But
 // a capture is never allowed to stall the ones behind it: the old single tail promise waited for every capture to SETTLE, so one that never did (a hidden, discarded or closing tab whose insertCSS /
 // executeJavaScript / capturePage never answers) held every later capture, recording frame and approval picture for the rest of the run. Now each capture is cut off as a whole after
 // CAPTURE_RUN_CAP_MS and answers with the typed `capture_withheld` ("not captured right now"), which every caller already treats as "no picture" (an approval is still asked, with the element's description);
 // a capture that waits longer than CAPTURE_WAIT_CAP_MS in the queue answers the same; a tab that is gone is dropped from the queue and a running capture of it ends at once. Test seams: options.captureRunCapMs / captureWaitCapMs.
 const capMs=(value,fallback)=>Number.isFinite(value)&&value>=20?value:fallback;
 const CAPTURE_RUN_CAP_MS=capMs(options&&options.captureRunCapMs,15000),CAPTURE_WAIT_CAP_MS=capMs(options&&options.captureWaitCapMs,45000);
 const captureQueue=[];let capturePumping=false;
 const captureWithheld=()=>hostError('capture_withheld','This page is not captured right now.');
 const settleCapture=(item,how,value)=>{if(item.settled)return;item.settled=true;clearTimeout(item.timer);item[how](value);};
 async function runCapture(item){
  let cap,watch;
  const cut=new Promise((_,reject)=>{
   cap=setTimeout(()=>reject(captureWithheld()),CAPTURE_RUN_CAP_MS);
   watch=setInterval(()=>{const loc=locate(item.tabId);if(!loc||!liveContentsOf(loc.entry))reject(tabGone());},200);
   cap.unref?.();watch.unref?.();
  });
  const work=captureNow(item.tabId,item.opts);
  work.catch(()=>{}); // a capture that was cut off and fails later is nobody's business
  try{return await Promise.race([work,cut]);}finally{clearTimeout(cap);clearInterval(watch);}
 }
 async function pumpCaptures(){
  if(capturePumping)return;
  capturePumping=true;
  try{
   while(captureQueue.length){
    const item=captureQueue.shift();
    if(item.settled)continue; // its caller gave up while it waited
    const loc=locate(item.tabId);
    if(!loc||!liveContentsOf(loc.entry)){settleCapture(item,'reject',tabGone());continue;} // a tab that is gone is never captured
    try{settleCapture(item,'resolve',await runCapture(item));}catch(error){settleCapture(item,'reject',error);}
   }
  }finally{capturePumping=false;}
 }
 /** The agent's Page.handleJavaScriptDialog for a dialog held by holdDialog: true when it was ours (the page's reply is released). */
 function answerDialog(wc,params){
  const held=heldDialogs.get(wc);
  if(!held)return false;
  heldDialogs.delete(wc);clearTimeout(held.timer);
  const accept=Boolean(params&&params.accept===true),text=params&&typeof params.promptText==='string'?params.promptText:undefined;
  try{emitPageEvent(wc,'Page.javascriptDialogClosed',{result:accept,userInput:text||''});}catch{/* a subscriber */}
  held.resolve({accept,...(text!==undefined?{text}:{})});
  return true;
 }
 /* 14.10: a dialog held for the agent is let go (dismissed) when its tab is released or the agent shuts down: nothing else answered it, and the page stayed frozen, with no dialog on screen, for up to 45 s */
 function releaseHeld(wc){const held=heldDialogs.get(wc);if(!held)return;heldDialogs.delete(wc);clearTimeout(held.timer);try{emitPageEvent(wc,'Page.javascriptDialogClosed',{result:false,userInput:''});}catch{/* a subscriber */}held.resolve({accept:false});}
 let maxAgentTabs=Number.isInteger(options.maxAgentTabs)&&options.maxAgentTabs>0?options.maxAgentTabs:DEFAULT_MAX_AGENT_TABS;
 let capTimer=null;
 let captureGuard=null;
 const userPicked=new Set();      // absolute paths chosen through openFileDialog
 let clipboardBorrow=null;        // SHEETS1: the guarded clipboard session (clipboard-guard.cjs), made on first use
 const heldDialogs=new Map();      // wc -> {resolve, timer}: a confirm()/prompt() the browser holds for the agent (see holdDialog)
 const inputHandlers=new Set(),closedHandlers=new Set(),addressHandlers=new Set(),navHandlers=new Set(),privateHandlers=new Set(),promptHandlers=new Set(),networkHandlers=new Set();
 const networkObservers=new WeakMap(); // session -> {observer}
 const pendingDocs=passive.pendingDocs; // R101 LABELFACTS: webContentsId -> {docSent, docChain, docFacts} of a tab not claimed yet (trackDocument)
 // GUARD FIX22b: the document-load observers on every session (see doc-load.cjs). GUARD FIX26 (item 2): started HERE (after the maps the network observer writes into exist), and the same early moment attaches the PASSIVE document-fact
 // observer (HTTP authentication, connected address, redirect chain) to the session of every web contents, existing and created later. Before, it attached when an agent task opened or claimed a tab, so a page the person had open
 // BEFORE the first task had "not observed" for every one of those facts (the label could never be public: real app, E2E7a A1c / A1w). Observation only: nothing is blocked or changed; a request costs one map write at most.
 // RES19: every web contents the passive watcher sees (now and later) also gets this host's own observer (the private-network part); the passive one already keeps the document facts
 const passiveHook=wc=>{try{ensureNetworkObserver(wc.session);}catch(error){log('document-fact observer failed',error&&error.message);}};passive.onContents.add(passiveHook);
 try{const all=electron&&electron.webContents&&typeof electron.webContents.getAllWebContents==='function'?electron.webContents.getAllWebContents():[];for(const wc of all)passiveHook(wc);}catch(error){log('doc-load watch failed',error&&error.message);}
 let sweeper=null,disposed=false;
 const inertPage=createInertPage();
 let vaultImpl=null,importsImpl=null,overlay=null,glow=null;
 const indicators=new Map(); // tabId -> the last indicator a run set (the pill shows "Waiting for you" from the run's state on top of it)
 const getPageDebugger=adapter=>(adapter&&adapter.pageDebugger)||options.pageDebugger;
 const publicSuffixes=testPublicSuffixes(options.env||process.env),connectedAddress=connectedAddressWith(publicSuffixes);
 // RES19: the passive document facts use this host's view of the claims and of the test-host suffixes from now on
 passive.connectedAddress=connectedAddress;passive.publicSuffixes=publicSuffixes;
 passive.claimOf=wcId=>{for(const [,c] of claims){if(!c.wc.isDestroyed()&&c.wc.id===wcId)return c;}return null;};

 // ---- windows and lookup ------------------------------------------------------------------------------------------------------------
 const alive=adapter=>{try{const w=adapter.window&&adapter.window();return Boolean(w)&&!w.isDestroyed();}catch{return false;}};
 const usable=adapter=>{try{return alive(adapter)&&!adapter.restricted();}catch{return false;}};
 /** GH1: the sign-in tabs personTabs.open made and that are still open: the only tabs personTabs.state / navigate answer for (a page, an agent page or the person's own tab is never reachable through them). */
 const signInTabIds=new Set();
 function activeAdapter(){
  const list=[...windows].filter(usable);
  return list.find(a=>{try{return a.window().isFocused();}catch{return false;}})||(lastActive&&usable(lastActive)?lastActive:null)||list[0]||null;
 }
 const profileIn=(st,id)=>st.browserProfiles&&st.browserProfiles.find(p=>p.id===id);
 /** PAY4 L3: what personTabs.open made (and what follows from it, person-only.cjs) is never the agent's. Every path to a tab goes through `exposable` (locate, the lists, the active tab, run families). */
 const personOnly=createPersonOnly({dir:userDataDir(options.electron),log});
 function exposable(adapter,st,tab){return usable(adapter)&&!tab.privacy&&tab.contentKind==='web'&&!restrictedProfile(profileIn(st,tab.browserProfileId))&&!isPersons(adapter,st,tab);}
 /** A tab whose payment or sign-in flow is over is still the person's while the page in it can go Back into the flow (an extension's New Tab page, a page the browser brought back with its list). */
 function isPersons(adapter,st,tab){return personOnly.has(tab,st.tabs,()=>{const wc=contentsOf(adapter.pages().get(tab.id));if(!wc)return undefined;try{return wc.navigationHistory.getAllEntries().map(item=>item.url);}catch{return null;}});}
 function locate(tabId){
  if(typeof tabId!=='string')return null;
  for(const adapter of windows){
   if(!usable(adapter))continue;
   const st=adapter.state(),tab=st.tabs.find(t=>t.id===tabId);
   if(tab&&exposable(adapter,st,tab))return{adapter,st,tab,entry:adapter.pages().get(tabId)||null};
  }
  return null;
 }
 const contentsOf=entry=>{const wc=entry&&entry.view&&entry.view.webContents;return wc&&!wc.isDestroyed()?wc:null;};
 /** The page's contents for anything that attaches a debugger to it, injects into it or captures it: null for a page that is going away (see page-life.cjs). */
 const liveContentsOf=entry=>{const wc=contentsOf(entry);return wc&&!pageLife.isGoing(wc)?wc:null;};
 const tabGone=()=>hostError('page_not_in_task','That tab was closed.');
 const HIDDEN_CAPTURE_CAP_MS=3000;
 const MIN_PICTURE_W=64,MIN_PICTURE_H=48; // a capture smaller than this is not a picture of a page
 function windowVisible(adapter){try{const w=adapter.window();return Boolean(w)&&!w.isDestroyed()&&w.isVisible()&&!w.isMinimized();}catch{return false;}}
 function infoOf(loc){
  const wc=contentsOf(loc.entry);
  const url=(wc&&wc.getURL())||loc.tab.url||'',title=(wc&&wc.getTitle())||loc.tab.title||'';
  // R101 GOPEN: the browser's own tab model says which tab opened this one (popups.ts attributes a page-opened tab by it); it never crosses the host boundary otherwise
  const out={tabId:loc.tab.id,profileId:loc.tab.browserProfileId,url,title,visible:loc.st.activeTabId===loc.tab.id&&windowVisible(loc.adapter)};
  if(loc.tab.openerId&&loc.tab.openerId!==loc.tab.id)out.openerTabId=loc.tab.openerId;
  return out;
 }

 // ---- closing detection --------------------------------------------------------------------------------------------------------------
 function emitClosed(tabId){
  if(!known.delete(tabId))return;
  markClosed(tabId); // 99 §26.4: an Acira page stays listed in its chat (Reopen)
  inputAt.delete(tabId);humanAt.delete(tabId);helperTabs.delete(tabId);
  dropClaim(tabId);
  // 14.10 (architecture review): what was kept per tab goes with it: a load tracker (its listeners and the page it watched; a waiter is told the page is gone first),
  // the pill's last theme and the guard's request count; each held a dead page's webContents (or its id) for the rest of the session
  {const tr=loadTrackers.get(tabId);if(tr){tr.gone=true;for(const w of [...tr.watchers]){try{w.check();}catch{/* a waiter of its own */}}try{tr.off();}catch{/* destroyed */}loadTrackers.delete(tabId);}}
  pillThemes.delete(tabId);guardRequests.delete(tabId);
  for(const handler of [...closedHandlers]){try{handler(tabId);}catch(error){log('onTabClosed handler failed',error&&error.message);}}
  if(!known.size&&sweeper){clearInterval(sweeper);sweeper=null;}
 }
 /** R101 P3 (V14): a pop-up window an agent-held page opens gets no window.opener (the pop-up could otherwise move the agent's own tab to a look-alike page), except for the known sign-in and payment hosts whose flow needs it. */
 const openerSevered=new WeakSet();
 let opener=null;
 function severPopupOpeners(wc){
  if(openerSevered.has(wc))return;openerSevered.add(wc);
  try{wc.on('did-create-window',(win,details)=>{
   try{
    if(!claimOfContents(wc))return; // the person's own use of a tab nobody holds is untouched
    // R101 GOPEN: the window the run adopted a moment ago (denyWindowOpen) is attributed to its opener's trial from its first request
    {const key=wc.id+'|'+String(details&&details.url||''),at=adoptedOpens.get(key);adoptedOpens.delete(key);if(at&&now()-at<5000&&win&&win.webContents&&options.trial&&typeof options.trial.adoptWindow==='function')options.trial.adoptWindow(wc,win.webContents);}
    opener=opener||require('./popup-opener.cjs');
    // OFFICE-A cause 4: the opener's own address is passed too, so a pop-up of the page's own site keeps its opener (Notion's popup-blocker check page said "your browser is blocking popups" because it lost it); a pop-up that starts blank is judged at the first page it loads
    const openerUrl=(()=>{try{return wc.getURL();}catch{return '';}})(),firstUrl=details&&details.url;
    if(firstUrl&&firstUrl!=='about:blank'&&opener.keepsOpener(firstUrl,openerUrl))return;
    const child=win&&win.webContents;if(!child||child.isDestroyed())return;
    const sever=()=>{try{if(!child.isDestroyed())child.executeJavaScript('try{window.opener=null}catch(e){}').catch(()=>{});}catch{/* gone */}};
    if(firstUrl&&firstUrl!=='about:blank')sever();child.on('dom-ready',()=>{const shown=(()=>{try{return child.getURL();}catch{return '';}})();if(!shown||shown==='about:blank'||!opener.keepsOpener(shown,openerUrl))sever();});
   }catch{/* never blocks the pop-up */}
  });}catch{/* gone */}
 }
 function watchTab(tabId,wc){
  if(known.get(tabId)===wc)return;
  known.set(tabId,wc);
  severPopupOpeners(wc);
  wc.once('destroyed',()=>{if(known.get(tabId)===wc)emitClosed(tabId);});
  if(!sweeper){sweeper=setInterval(()=>{for(const tabId of [...known.keys()])if(!locate(tabId))emitClosed(tabId);},1500);sweeper.unref?.();}
 }

 // ---- TABLOAD: did the page of this tab really LOAD? ----------------------------------------------------------------------------------
 // Real runs opened a page whose first navigation never committed (no title, no navigation event, loading for 90 s) and the open "succeeded" at the tool's cap. The truth comes from the browser's own events
 // (nothing polls the page): a main-frame navigation COMMITTED (did-navigate / did-navigate-in-page on a real address), or a main-frame load FAILED (did-fail-load with its code), or nothing happened in the time asked.
 // `armLoad` (BrowserHost) hands the core a watch; the lines `[acira-tab]` (QA runs: ACIRA_QA_RUN=1, or options.tabLog) say what the tab did, with ms since the tracker started. No page content, no query string: host names only.
 const tabLogOn=()=>typeof options.tabLog==='function'||((options.env||process.env).ACIRA_QA_RUN==='1');
 const tabLogOut=typeof options.tabLog==='function'?options.tabLog:(line)=>{try{console.log(line);}catch{/* no console */}};
 const loadTrackers=new Map();    // tabId -> {wc, t0, committed, failed, gone, watchers, off}
 const guardRequests=new Map();   // tabId -> requests the request guard has seen (diagnostics only)
 const hostOfUrl=(url)=>{try{return new URL(String(url)).host;}catch{return '-';}};
 const blankish=(url)=>{const u=String(url||'');if(!u||u==='about:blank'||/^chrome-error:/i.test(u))return true;try{return Boolean(inertPage.is(u));}catch{return false;}};
 const BLOCKED_BY_ACIRA='BLOCKED_BY_ACIRA';
 function tabLine(tabId,what,extra,since){
  if(!tabLogOn())return;
  const tr=loadTrackers.get(tabId);
  if(!(agentPages.has(tabId)||claims.has(tabId)||(tr&&tr.armed)))return; // the person's own tabs are not logged
  tabLogOut('[acira-tab] '+String(tabId).replace(/^tab-/,'').slice(0,8)+' +'+(now()-(since!==undefined?since:(tr?tr.t0:now())))+'ms '+what+(extra?' '+extra:''));
 }
 function windowState(loc){
  try{
   const win=loc&&loc.adapter&&loc.adapter.window&&loc.adapter.window();
   if(!win||(typeof win.isDestroyed==='function'&&win.isDestroyed()))return 'window=none';
   const bits=['minimised='+Boolean(typeof win.isMinimized==='function'&&win.isMinimized()),'visible='+Boolean(typeof win.isVisible!=='function'||win.isVisible()),'focused='+Boolean(typeof win.isFocused==='function'&&win.isFocused())];
   bits.push('active-tab='+Boolean(loc.adapter.state().activeTabId===loc.tab.id),'occluded=n/a');
   return bits.join(' ');
  }catch{return 'window=?';}
 }
 function trackLoad(tabId,wc){
  const old=loadTrackers.get(tabId);
  if(old&&old.wc===wc)return old;
  if(old)old.off();
  const tr={wc,t0:now(),committed:false,failed:null,gone:false,watchers:new Set(),lastUrl:'',lastHost:'',off:()=>{}};
  try{if(!blankish(wc.getURL()))tr.committed=true;}catch{/* a stand-in */}
  const tell=()=>{for(const w of [...tr.watchers])w.check();};
  const commit=()=>{tr.committed=true;tr.failed=null;for(const w of tr.watchers){w.committed=true;w.failed=null;}tell();};
  const fail=(code,name)=>{const error={code:Number(code)||0,name:String(name||'').replace(/^net::/,'')||('ERR_'+Math.abs(Number(code)||0))};tr.failed=error;for(const w of tr.watchers)if(!w.committed)w.failed=error;tell();};
  const handlers={
   'did-start-loading':()=>tabLine(tabId,'did-start-loading'),
   'did-start-navigation':(event,url,inPlace,main)=>{const m=event&&event.isMainFrame!==undefined?event.isMainFrame:main;if(m===false)return;const u=String((event&&event.url)||url||'');if(!blankish(u)){tr.lastUrl=u;tr.lastHost=hostOfUrl(u);}tabLine(tabId,'did-start-navigation',hostOfUrl(u));},
   'did-fail-load':(event,code,desc,url,main)=>{if(main===false)return;tabLine(tabId,'did-fail-load',code+' '+String(desc||'').replace(/^net::/,'')+' '+hostOfUrl(url));if(Number(code)!==-3)fail(code,desc);},
   'did-navigate':(event,url)=>{if(event&&event.isMainFrame===false)return;tabLine(tabId,'did-navigate',hostOfUrl(url)+(blankish(url)?' (blank)':''));if(!blankish(url))commit();},
   'did-navigate-in-page':(event,url,main)=>{if((event&&event.isMainFrame===false)||main===false)return;tabLine(tabId,'did-navigate-in-page',hostOfUrl(url));if(!blankish(url))commit();},
   'dom-ready':()=>tabLine(tabId,'dom-ready'),
   'did-stop-loading':()=>tabLine(tabId,'did-stop-loading'),
   'unresponsive':()=>tabLine(tabId,'unresponsive'),
   'render-process-gone':(event,details)=>{tabLine(tabId,'render-process-gone','reason='+String(details&&details.reason||'?'));fail(0,'RENDER_PROCESS_GONE');},
  };
  for(const [name,fn] of Object.entries(handlers)){try{wc.on(name,fn);}catch{/* a stand-in */}}
  const onDestroyed=()=>{tr.gone=true;tell();};
  try{wc.once('destroyed',onDestroyed);}catch{/* a stand-in */}
  tr.off=()=>{for(const [name,fn] of Object.entries(handlers)){try{wc.removeListener(name,fn);}catch{/* destroyed */}}try{wc.removeListener('destroyed',onDestroyed);}catch{/* destroyed */}};
  tr.blocked=()=>fail(0,BLOCKED_BY_ACIRA);
  loadTrackers.set(tabId,tr);
  tabLine(tabId,'tracking',hostOfUrl((()=>{try{return wc.getURL();}catch{return '';}})()),tr.t0);
  return tr;
 }
 async function diagnoseNoCommit(tabId,tr){
  if(!tabLogOn())return;
  try{
   const wc=tr.wc,loc=locate(tabId);
   let url='';try{url=String(wc.getURL()||'');}catch{/* gone */}
   const bits=['nothing-committed','isLoading='+(typeof wc.isLoading==='function'?wc.isLoading():'?'),'requests-seen='+(guardRequests.get(tabId)||0),windowState(loc)];
   try{if(typeof wc.isCrashed==='function')bits.push('crashed='+wc.isCrashed());}catch{/* no */}
   const host=tr.lastHost&&tr.lastHost!=='-'?tr.lastHost:hostOfUrl(url);
   try{
    if(wc.session&&typeof wc.session.resolveProxy==='function'){const proxy=await withTimeout(Promise.resolve(wc.session.resolveProxy(tr.lastUrl||url||'https://'+host+'/')),2000,'resolveProxy');bits.push('proxy='+String(proxy||'?').replace(/\s+/g,' ').slice(0,48));}
   }catch{bits.push('proxy=error');}
   try{
    const t=now(),dns=require('node:dns');await withTimeout(dns.promises.lookup(String(host).replace(/:\d+$/,'')),3000,'dns');bits.push('dns='+(now()-t)+'ms');
   }catch(error){bits.push('dns=failed:'+String(error&&error.code||error&&error.message||'?').slice(0,24));}
   tabLine(tabId,bits.join(' '));
  }catch(error){log('tab diagnostics failed',error&&error.message);}
 }
 function armLoadFor(tabId,opts){
  const loc=locate(tabId),wc=loc&&contentsOf(loc.entry);
  if(!wc)return undefined;
  const tr=trackLoad(tabId,wc);
  tr.armed=true;
  const w={committed:Boolean(opts&&opts.fresh&&tr.committed),failed:null,check:()=>{}};
  tr.watchers.add(w);
  return{
   wait(ms,signal){
    return new Promise(resolve=>{
     let settled=false,timer=null;
     const finish=(result)=>{if(settled)return;settled=true;if(timer)clearTimeout(timer);if(signal)signal.removeEventListener('abort',onAbort);w.check=()=>{};resolve(result);};
     const onAbort=()=>finish({state:'aborted'});
     w.check=()=>{if(tr.gone)finish({state:'gone'});else if(w.committed)finish({state:'committed'});else if(w.failed)finish({state:'failed',error:w.failed});};
     if(signal){if(signal.aborted)return finish({state:'aborted'});signal.addEventListener('abort',onAbort,{once:true});}
     timer=setTimeout(()=>{if(settled)return;finish({state:'timeout'});diagnoseNoCommit(tabId,tr);},Math.max(1,ms));
     if(timer.unref)timer.unref();
     w.check();
    });
   },
   dispose(){tr.watchers.delete(w);w.check=()=>{};},
  };
 }

 // ---- per-claim listeners ------------------------------------------------------------------------------------------------------------
 function listenInput(wc,tabId){
  const human=()=>{
   if(!inputHandlers.size)return;
   const loc=locate(tabId);if(!loc||loc.st.activeTabId!==tabId)return;                 // tab visible and active
   try{const win=loc.adapter.window();if(!win||win.isDestroyed()||!win.isFocused())return;}catch{return;} // window focused
   if(now()-(inputAt.get(tabId)||0)<INPUT_QUIET_MS)return;                              // not the agent's own dispatch
   for(const handler of [...inputHandlers]){try{handler(tabId);}catch(error){log('onUserInput handler failed',error&&error.message);}}
  };
  const noteHuman=()=>{if(now()-(inputAt.get(tabId)||0)>=INPUT_QUIET_MS)humanAt.set(tabId,now());};
  const onKey=(_event,input)=>{
   if(!input||input.type!=='keyDown'||MODIFIER_KEYS.has(input.key))return;
   if(glow&&glow.guarded(tabId))return; // the input guard holds the key (glow-window.cjs): the person is told how to take over, it is not a takeover
   if((input.control||input.meta||input.alt)&&!/^[vx]$/i.test(String(input.key)))return; // browser shortcuts are not typing
   noteHuman();human();
  };
  const onMouse=(_event,mouse)=>{if(glow&&glow.guarded(tabId))return;/* under the guard only the pill gets the mouse: its buttons speak for themselves */if(mouse&&(mouse.type==='mouseDown'||mouse.type==='touchStart')){noteHuman();human();}};
  wc.on('before-input-event',onKey);
  try{wc.on('before-mouse-event',onMouse);}catch{/* older Electron */}
  return()=>{try{wc.removeListener('before-input-event',onKey);wc.removeListener('before-mouse-event',onMouse);}catch{/* destroyed */}};
 }
 /** A late "no" for a navigation we let through: stop it, and go back when it already committed. */
 function undoNavigation(wc,url){
  try{wc.stop();}catch{/* gone */}
  try{
   const history=wc.navigationHistory;
   if(wc.getURL()===url){if(history&&typeof history.canGoBack==='function'&&history.canGoBack())history.goBack();else if(typeof wc.canGoBack==='function'&&wc.canGoBack())wc.goBack();}
  }catch{/* gone */}
 }
 /**
  * A navigation the floor cancelled on the spot (a web page sending the tab to the private network, or to a scheme that is not http/https) never reaches the run's gate by itself, so the core
  * would record nothing and the person would see nothing. The handlers hear about it anyway, after the fact: {tabId, url, kind, cancelled:true}. Their answer is ignored (it is already
  * cancelled); the core records it the way it records any refused navigation (a blocked step, and notice.navigation_cancelled). Once per tab and address a second.
  */
 const reported=new Map();
 function reportCancelled(tabId,kind,url){
  const key=tabId+'|'+url,t=now();
  try{const tr=loadTrackers.get(tabId);if(tr&&kind==='navigate')tr.blocked();}catch{/* never blocks the report */}
  if(t-(reported.get(key)||0)<1000)return;
  reported.set(key,t);if(reported.size>200)for(const [k,at] of reported)if(t-at>5000)reported.delete(k);
  for(const handler of [...navHandlers]){
   try{const result=handler({tabId,url,kind,cancelled:true});if(result&&typeof result.then==='function')result.catch(error=>log('page navigation report failed',error&&error.message));}
   catch(error){log('page navigation report failed',error&&error.message);}
  }
 }
 function listenNavigation(wc,tabId){
  const decide=(kind,event,url,mainFrame,sameDocument)=>{
   if(!navHandlers.size||mainFrame===false||sameDocument===true)return;
   // Floors that need no policy and no waiting: only web pages, and a public page cannot send the tab to the private network.
   let parsed=null;try{parsed=new URL(url);}catch{/* not a URL */}
   const web=parsed&&(parsed.protocol==='http:'||parsed.protocol==='https:'||url==='about:blank');
   if(!web||(isPrivateUrl(url)&&!ownPrivate(wc.getURL()))){event.preventDefault();reportCancelled(tabId,kind,url);return;}
   let deny=false;const pending=[];
   // WP-A (SC-10): the handlers hear whether the navigation follows the agent's own input (acting) or a person's (human), so a page-initiated one can be told apart
   // from the effect of an action that was already decided.
   const t=now();
   const acting=t-(inputAt.get(tabId)||0)<ACTING_MS,human=t-(humanAt.get(tabId)||0)<HUMAN_MS;
   // FIX28 (R8-02): the request's method is known only when it reaches the pipeline (the trial parks it there and tells it): the handlers get a promise of it, undefined = never learned
   let saw;const methodP=new Promise(r=>{saw=r;setTimeout(r,1500,undefined).unref();});
   for(const handler of [...navHandlers]){
    let result;try{result=handler({tabId,url,kind,acting,human,pageInitiated:true,methodOf:()=>methodP});}catch{result=false;}
    if(result&&typeof result.then==='function')pending.push(result);else if(result===false)deny=true;
   }
   if(deny){event.preventDefault();return;}
   if(!pending.length)return;
   // WP-A: with the egress hold available, the navigation REQUEST waits in the request pipeline for the gate's answer instead of leaving first and being undone later (or being
   // re-issued by address, which turned a form POST into a GET). A "no" stops the page (old document intact) and cancels the parked request; a "yes" resumes the original request.
   if(options.trial&&!(human&&!acting&&kind!=='redirect')){
    const claim=claims.get(tabId),decision=Promise.allSettled(pending).then(settled=>!pageLife.isGoing(wc)&&settled.every(r=>r.status==='fulfilled'&&r.value!==false));
    try{if(options.trial.holdNavigation(wc,event.url||url,tabId,claim&&claim.runId,decision,{onMethod:saw}))return;}catch(error){log('navigation hold failed',error&&error.message);}
   }
   if(kind==='redirect'||acting||human){
    // The agent's own action (already decided), a person typing, or a redirect that continues a navigation that was allowed: leave the request untouched, so a POST
    // stays a POST with its body. An asynchronous "no" that comes later stops the page.
    Promise.allSettled(pending).then(settled=>{if(!pageLife.isGoing(wc)&&settled.some(r=>r.status==='rejected'||r.value===false))undoNavigation(wc,url);});
    return;
   }
   // A page navigating by itself, with nobody acting: wait for the decision. The request is not available here, so an allowed navigation is re-issued by address (a GET);
   // a page that submits a form on its own long after the agent's last input is the one case this cannot keep as a POST.
   event.preventDefault();
   Promise.allSettled(pending).then(settled=>{if(settled.every(r=>r.status==='fulfilled'&&r.value!==false)&&!pageLife.isGoing(wc))wc.loadURL(url).catch(()=>{});});
  };
  const onNavigate=(event,url,inPlace,mainFrame)=>decide('navigate',event,event.url||url,event.isMainFrame??mainFrame,event.isSameDocument??inPlace);
  const onRedirect=(event,url,inPlace,mainFrame)=>decide('redirect',event,event.url||url,event.isMainFrame??mainFrame,event.isSameDocument??inPlace);
  wc.on('will-navigate',onNavigate);wc.on('will-redirect',onRedirect);
  // PAY15A review: a tab whose payment flow was over can become the person's again under a run, in the same page (a sign-in Acira takes up again there, Back from an extension's New Tab page). The tab says so before the
  // load starts, and the run lets go of the page here: the sweeper alone would leave it the debugger for up to 1.5 s of the person's page.
  const onStart=(event,url,inPlace,mainFrame)=>{if((event&&event.isMainFrame)??mainFrame)if(!locate(tabId))emitClosed(tabId);};
  wc.on('did-start-navigation',onStart);
  // R101 SEC-L2a (item 2): a sub-frame going to data: / blob: right after the agent's input is judged like a request that input caused (quarantine-trial gate.frameNavigation); anything else is untouched
  const onFrame=(event)=>{
   if(!event||event.isMainFrame!==false||!options.trial||!options.trial.gate||typeof options.trial.gate.frameNavigation!=='function')return;
   const verdict=options.trial.gate.frameNavigation(wc,String(event.url||''));
   if(verdict&&verdict.deny){event.preventDefault();reportCancelled(tabId,'navigate',verdict.shown||'');}
  };
  wc.on('will-frame-navigate',onFrame);
  // FOLLOW2 (the panel's "Working on <site>" line named the first site after the SAME tab moved to a second): the tab list the panel keeps is read on tab claim / release / working events, and a tab that stays
  // the working tab and only changes address raises none of them. So the address of a tab the agent holds is pushed when it COMMITS (did-navigate: every step of a redirect chain commits in order, the last is the
  // final site) and when its title settles (page-title-updated). Event-driven, nothing polls. A same-document change (a #hash, pushState) and a sub-frame are not a move of the page: they raise nothing
  // unless the part before the hash or the title differs from what was last told.
  let told='';
  const tellAddress=()=>{
   if(!addressHandlers.size)return;
   let url='',title='';try{url=String(wc.getURL()||'');title=String(wc.getTitle()||'');}catch{return;}
   const key=url.split('#')[0]+'\0'+title;if(key===told)return;told=key;
   const claim=claims.get(tabId);
   for(const handler of [...addressHandlers]){try{handler({tabId,url,title,runId:claim&&claim.runId});}catch(error){log('tab address handler failed',error&&error.message);}}
  };
  const onCommitted=(event)=>{if(event&&event.isMainFrame===false)return;tellAddress();};
  const onInPage=(event,url,isMainFrame)=>{if((event&&event.isMainFrame===false)||isMainFrame===false)return;tellAddress();};
  const onTitle=()=>tellAddress();
  wc.on('did-navigate',onCommitted);wc.on('did-navigate-in-page',onInPage);wc.on('page-title-updated',onTitle);
  return()=>{try{wc.removeListener('did-start-navigation',onStart);wc.removeListener('will-navigate',onNavigate);wc.removeListener('will-redirect',onRedirect);wc.removeListener('will-frame-navigate',onFrame);wc.removeListener('did-navigate',onCommitted);wc.removeListener('did-navigate-in-page',onInPage);wc.removeListener('page-title-updated',onTitle);}catch{/* destroyed */}};
 }
 /**
  * R101 ENGINE3 (reviewer S1 / S2): per claimed tab, two yes / no facts about the LAST main-frame document: did the browser connect to a private address for it (Chromium's own answer), and did its load
  * chain pass through another registrable domain (a redirect through a sign-in host). Only booleans leave (documentFacts); no address string, no cookie, no header.
  */
 // RES19: the document facts and the HTTP-authentication sites are kept by the PASSIVE observers (startPassiveObservers, module level): the same code, moved; these names stay for the callers below
 function trackDocument(phase,details){collectDocFact(passive,phase,details);}
 const authSites=passive.authSites;
 function noteAuth(phase,details){collectAuth(passive,phase,details);}
 function ensureNetworkObserver(session){
  if(!session||networkObservers.has(session))return;
  // RES19: a session the passive observers watch (every ordinary session, from app start) already has the request observer that keeps the document facts: this host listens through it (one observer per session, as before)
  if(passive.sessions.has(session)){passive.listeners.add(hostNotify);networkObservers.set(session,{observer:null});return;}
  const observe=options.observeRequests||(()=>{try{return require('../request-pipeline.cjs').observeRequests;}catch{return null;}})();
  if(typeof observe!=='function')return;
  const observer=observe(session,{phases:['before','sent','responseStarted','redirect'],notify(phase,details){noteAuth(phase,details);trackDocument(phase,details);hostNotify(phase,details);}});
  networkObservers.set(session,{observer});
 }
 /** the private-network part of the request observer (claimed tabs only) */
 function hostNotify(phase,details){
  const tell=(event)=>{for(const handler of [...privateHandlers]){try{handler(event);}catch(error){log('observePrivateNetwork handler failed',error&&error.message);}}};
  {
   if(phase==='sent')return;
   if(!privateHandlers.size||!details||isInertUrl(details.url))return;
   let found=null;
   for(const [tabId,claim] of claims){if(!claim.wc.isDestroyed()&&claim.wc.id===details.webContentsId){found=[tabId,claim];break;}}
   if(!found)return;
   const [tabId,claim]=found;
   if(phase==='before'){
    if(!isPrivateUrl(details.url))return;
    if(ownPrivate(claim.wc.getURL())||claim.mainPrivate)return; // a page that already lives on the private network may talk to it
    tell({tabId,url:details.url});
    return;
   }
   // SEC-REAL-1 r2: the address the request CONNECTED to (Chromium's own answer: host rules, hosts file, DNS, a rebinding name). Every
   // main-frame response says where the page came from (the core closes the tab to the agent when it is private and not allowed); every
   // redirect hop of a main frame that answered from a private address counts the same; any other request that connected private is told.
   const ip=connectedAddress(details);
   const main=details.resourceType==='mainFrame';
   if(main&&phase==='responseStarted'){
    claim.mainPrivate=Boolean(ip&&isPrivateIp(ip));
    tell(ip?{tabId,url:details.url,ip,mainFrame:true}:{tabId,url:details.url,mainFrame:true});
    return;
   }
   if(!ip||!isPrivateIp(ip))return;
   if(main){tell({tabId,url:details.url,ip,mainFrame:true});return;}
   if(ownPrivate(claim.wc.getURL())||claim.mainPrivate)return;
   tell({tabId,url:details.url,ip});
  }
 }
 function dropClaim(tabId){
  const claim=claims.get(tabId);if(!claim)return;
  claims.delete(tabId);hostWhy.delete(tabId);
  syncCapTimer();
  try{options.trial&&options.trial.unwatchTab(tabId);}catch{/* the sentinel never blocks releasing a tab */}
  for(const off of claim.offs){try{off();}catch{/* gone */}}
  try{if(claim.wc)releaseHeld(claim.wc);}catch{/* gone */}
  // the guard script is taken off the page BEFORE the lease is let go: remove() sends its command synchronously, so it is on its way before release() (a lease that is over cannot send it)
  claim.dropped=true;
  try{if(claim.guardHandle)void claim.guardHandle.remove();}catch{/* gone */}
  try{claim.keepalive&&claim.keepalive.release();}catch{/* gone */}
  try{overlay&&overlay.clear&&overlay.clear(tabId);}catch{/* gone */}
  try{indicators.delete(tabId);glow&&glow.set(tabId,{mode:'off'});}catch{/* gone */}
  const held=deferred.get(tabId);if(held){clearTimeout(held.timer);deferred.delete(tabId);}
 }

 // ---- capture -----------------------------------------------------------------------------------------------------------------------
 // Board #4: the picture hides what the text snapshot hides. Besides MASK_CSS (password type, cc-* / one-time-code autocomplete), every text field the
 // snapshot's own classifier (core classifyField: type, autocomplete tokens, id, name, placeholder, aria-label, label text) calls a password, OTP / PIN,
 // card number, expiry or CVC is tagged data-acira-secret and blurred: a password revealed with the eye toggle, an OTP or CVC box without autocomplete,
 // "billing cc-number", and fields inside open shadow roots (a <style> goes into each such root, since page CSS does not reach into it).
 const classify=typeof options.classifyField==='function'?options.classifyField:fallbackSecretField;
 const isSecretField=a=>{try{const c=classify(a);return typeof c==='boolean'?c:Boolean(c&&(c.isCredentialField||c.isPaymentField||c.isOtpField));}catch{return true;}};
 const maskIn=async(target,code)=>withTimeout(Promise.resolve(target.executeJavaScript(code)),MASK_JS_CAP_MS,'mask');
 async function tagSecretFields(target){
  const found=await maskIn(target,MASK_COLLECT_JS);
  const list=Array.isArray(found)?found:[];
  // R101 W-REC (founder Y): a field the classifier does not know (custom widget, no label) is still blurred when what it HOLDS is a card number (13-19 digits, Luhn-valid): `pan`, read by the page code
  const hits=list.filter(item=>item&&item.attrs&&(item.pan===true||isSecretField(item.attrs))).map(item=>item.i).filter(Number.isInteger);
  await maskIn(target,`(${MASK_MARK_FN})(${JSON.stringify(hits)})`);
  // W-GAPS-C 4.2: text that SHOWS a secret (not a field): painted over by its own text range; best effort (a page that does not answer in time keeps its fields masked, the text is not)
  try{await maskIn(target,MASK_TEXT_JS);}catch{/* the fields above are masked; this layer is best effort */}
  return hits.length;
 }
 async function applyMask(wc){
  let key=null;
  try{key=await wc.insertCSS(MASK_CSS);}catch(error){throw hostError('internal','Could not mask sensitive fields: '+(error&&error.message));}
  const injected=[];
  const restore=async()=>{
   try{if(!pageLife.isGoing(wc))await wc.removeInsertedCSS(key);}catch{/* page gone */}
   for(const target of injected){try{await maskIn(target,MASK_CLEAR_JS);}catch{/* frame gone */}}
  };
  // the main document: tagging must work, or there is no picture (fail closed, like the CSS above)
  const main=wc.mainFrame&&typeof wc.mainFrame.executeJavaScript==='function'?wc.mainFrame:wc;
  if(typeof main.executeJavaScript==='function'){
   try{injected.push(main);await tagSecretFields(main);}
   catch(error){await restore();throw hostError('internal','Could not mask sensitive fields: '+(error&&error.message));}
  }
  try{
   const frames=wc.mainFrame?wc.mainFrame.framesInSubtree.filter(frame=>frame!==wc.mainFrame):[];
   const code=`(()=>{const s=document.createElement('style');s.setAttribute('data-acira-mask','');s.textContent=${JSON.stringify(MASK_CSS)};(document.head||document.documentElement).appendChild(s);return true;})()`;
   for(const frame of frames){try{await frame.executeJavaScript(code);injected.push(frame);await tagSecretFields(frame);}catch{/* a frame that went away */}}
  }catch{/* no frame API */}
  await sleep(60);
  return restore;
 }
 // Board #2: a document that commits during the capture (any frame) was never masked (insertCSS and the tags belong to the old document), and the page
 // may now be a bank: such a picture is dropped. The URLs before / after travel with the bytes so the recorder can decide "protected" from both.
 function watchCommits(wc){
  let committed=false;const on=()=>{committed=true;};const events=['did-navigate','did-frame-navigate'];
  for(const name of events){try{wc.on(name,on);}catch{/* a stand-in without events */}}
  const urlNow=()=>{try{return String(wc.getURL()||'');}catch{return '';}};
  const before=urlNow();let off=false;
  return{stop(){if(!off){off=true;for(const name of events){try{wc.removeListener(name,on);}catch{/* gone */}}}return{before,after:urlNow(),navigated:committed};}};
 }
 // The encoded picture and its final pixel size (AP-1: a highlight box must be mapped into THIS picture, which is downscaled to MAX_FRAME_WIDTH).
 function encodeSized(image,quality,format){
  let picture=image;
  const size=picture.getSize();
  if(size.width>MAX_FRAME_WIDTH)picture=picture.resize({width:MAX_FRAME_WIDTH,quality:'good'});
  const out=picture.getSize();
  return{buffer:format==='png'?picture.toPNG():picture.toJPEG(quality),width:out.width,height:out.height};
 }
 const encode=(image,quality,format)=>encodeSized(image,quality,format).buffer;
 /** The CSS viewport of a page (what getBoundingClientRect is measured in) with its scroll and zoom; null when the page does not answer in time. */
 async function viewportMetrics(wc){
  try{
   const value=await withTimeout(wc.executeJavaScript('(()=>{const v=window.visualViewport;return{w:window.innerWidth,h:window.innerHeight,dpr:window.devicePixelRatio,sx:window.scrollX,sy:window.scrollY,scale:v?v.scale:1}})()',false),1500,'viewport metrics');
   if(!value||!Number.isFinite(value.w)||!Number.isFinite(value.h)||value.w<=0||value.h<=0)return null;
   return value;
  }catch{return null;}
 }
 /** What is needed to map a CSS-pixel box onto the picture: the picture's size, the CSS viewport it shows, the display scale, and whether the page held still while it was taken. */
 function captureMeta(before,after,size){
  // Always an object when it was asked for: "unknown" is stable:false (no box is drawn), never a missing field that would let a CSS-pixel box through.
  if(!before||!after||!size)return{imageW:size?size.width:0,imageH:size?size.height:0,cssW:after?after.w:0,cssH:after?after.h:0,dpr:after?after.dpr:1,scrollX:0,scrollY:0,stable:false};
  const same=before.w===after.w&&before.h===after.h&&before.sx===after.sx&&before.sy===after.sy&&before.dpr===after.dpr;
  const pinch=Math.abs((after.scale||1)-1)>0.001; // a pinch-zoomed visual viewport shows a different part of the page than the layout viewport the box was measured in
  return{imageW:size.width,imageH:size.height,cssW:after.w,cssH:after.h,dpr:after.dpr,scrollX:after.sx,scrollY:after.sy,stable:same&&!pinch};
 }
 async function cdpScreenshot(loc,wc,quality,format,sizeOut){
  if(pageLife.isGoing(wc))throw tabGone(); // never attach to a page that is being closed
  const pd=getPageDebugger(loc.adapter);
  const lease=pd.acquire(wc,'acira-agent');
  if(!lease)throw hostError('debugger_unavailable','This tab is being inspected by another tool.');
  const claimed=claims.has(loc.tab.id);
  try{
   if(!claimed)await lease.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
   const shot=await withTimeout(lease.sendCommand('Page.captureScreenshot',format==='png'?{format:'png'}:{format:'jpeg',quality}),CAPTURE_CAP_MS,'Page.captureScreenshot');
   const buffer=Buffer.from(shot.data,'base64');
   const nativeImage=electron.nativeImage;
   if(nativeImage){
    const image=nativeImage.createFromBuffer(buffer);
    if(!image.isEmpty()){
     if(image.getSize().width<MIN_PICTURE_W||image.getSize().height<MIN_PICTURE_H)throw hostError('capture_withheld','This page is not captured right now.'); // MINWIN: never a few-pixel image presented as the page
     if(image.getSize().width>MAX_FRAME_WIDTH){const sized=encodeSized(image,quality,format);if(sizeOut)sizeOut.size={width:sized.width,height:sized.height};return sized.buffer;}
     if(sizeOut)sizeOut.size=image.getSize();
    }
   }
   return buffer;
  }finally{
   if(!claimed)await lease.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:false}).catch(()=>{});
   lease.release();
  }
 }
 /**
  * AP-4: solid black boxes painted into the pixels of a capture, in the main process, before it is resized or encoded. `rects` are viewport CSS px, `m` the viewport
  * they were measured in. Returns a NEW image; throws capture_withheld when the picture cannot be covered (nothing leaves the host then).
  */
 function paintCovers(image,rects,m){
  const cannot=()=>hostError('capture_withheld','This page is not captured right now.');
  if(!image||typeof image.toBitmap!=='function'||!electron.nativeImage||typeof electron.nativeImage.createFromBitmap!=='function')throw cannot();
  const size=image.getSize(1),w=size.width,h=size.height;
  if(!(w>0&&h>0)||!(m&&m.w>0&&m.h>0))throw cannot();
  const bitmap=image.toBitmap({scaleFactor:1});
  if(!bitmap||bitmap.length<w*h*4)throw cannot();
  const px=Buffer.from(bitmap); // our own copy: the source image is never modified
  const sx=w/m.w,sy=h/m.h;
  for(const r of rects){
   if(!r||![r.x,r.y,r.width,r.height].every(Number.isFinite))throw cannot();
   const x0=Math.max(0,Math.floor(r.x*sx)),y0=Math.max(0,Math.floor(r.y*sy)),x1=Math.min(w,Math.ceil((r.x+r.width)*sx)),y1=Math.min(h,Math.ceil((r.y+r.height)*sy));
   for(let y=y0;y<y1;y++){let o=(y*w+x0)*4;for(let x=x0;x<x1;x++){px[o]=0;px[o+1]=0;px[o+2]=0;px[o+3]=255;o+=4;}}
  }
  const out=electron.nativeImage.createFromBitmap(px,{width:w,height:h,scaleFactor:1});
  if(!out||out.isEmpty())throw cannot();
  return out;
 }
 async function captureNow(tabId,opts){
  // Board #2: watch for a document commit from before the mask until after the picture; one retry, then no picture (fail closed)
  for(let attempt=0;attempt<2;attempt++){
   const loc=locate(tabId),wc=loc&&liveContentsOf(loc.entry);
   if(!wc)throw hostError('page_not_in_task','That tab is not available.');
   const watch=watchCommits(wc);
   let buffer,seen;
   try{buffer=await captureOnce(tabId,opts);}finally{seen=watch.stop();}
   if(seen.navigated)continue;
   try{Object.defineProperty(buffer,'captureUrls',{value:seen,enumerable:false,configurable:true});}catch{/* a frozen buffer */}
   return buffer;
  }
  throw hostError('capture_withheld','This page is not captured right now.');
 }
 async function captureOnce(tabId,opts){
  const loc=locate(tabId),wc=loc&&liveContentsOf(loc.entry);
  if(!wc)throw hostError('page_not_in_task','That tab is not available.');
  // AP-4: a withheld tab (a vault fill is on screen) is captured only with boxes painted over the filled fields, from the same viewport they were measured in
  const paint=opts&&opts.paint&&Array.isArray(opts.paint.rects)&&opts.paint.viewport?opts.paint:null;
  try{if(captureGuard&&captureGuard(tabId)&&!paint)throw hostError('capture_withheld','This page is not captured right now.');}
  catch(error){if(error&&error.code==='capture_withheld')throw error;/* a failing guard must not allow the capture */throw hostError('capture_withheld','This page is not captured right now.');}
  const quality=Math.max(1,Math.min(100,Math.trunc(opts&&opts.quality||70)));
  const mask=!(opts&&opts.mask===false);
  const format=opts&&opts.format==='png'?'png':'jpeg'; // png: lossless, for annotated screenshots (A); same masking, freshness and serialisation
  const unmask=mask?await applyMask(wc):null;
  const wantMeta=Boolean(opts&&opts.meta)||Boolean(paint); // AP-1: a frame that carries a highlight box also carries how to map CSS pixels onto the picture (buffer.captureMeta)
  try{
   if(pageLife.isGoing(wc))throw tabGone(); // the page was closed while the mask went on
   // A hidden-but-attached view can keep serving an old surface to capturePage() for seconds after the DOM changed (measured: stale in 2 of 4 trials);
   // invalidate() right before the capture makes it fresh in ~20 ms.
   try{wc.invalidate();}catch{/* a stand-in without invalidate */}
   const before=wantMeta?await viewportMetrics(wc):null;
   if(paint){
    const v=paint.viewport;
    if(!before||before.w!==v.w||before.h!==v.h||before.sx!==v.sx||before.sy!==v.sy||Math.abs((before.scale||1)-1)>0.001)throw hostError('capture_withheld','This page is not captured right now.'); // the page moved since the boxes were measured
   }
   const withMeta=async(buffer,size,painted)=>{
    if(!wantMeta)return buffer;
    const meta=captureMeta(before,await viewportMetrics(wc),size);
    if(paint&&!(meta&&meta.stable))throw hostError('capture_withheld','This page is not captured right now.'); // it moved while the picture was taken: the boxes may be off
    if(meta){if(typeof painted==='number')meta.painted=painted;try{Object.defineProperty(buffer,'captureMeta',{value:meta,enumerable:false,configurable:true});}catch{/* a frozen buffer */}}
    return buffer;
   };
   try{
    // MINWIN: with the window hidden or minimised wc.capturePage() answers in ~20 ms for a page that was drawn before (and is current: invalidate() above), but never for a page whose window was hidden before it was made (measured: 10 s, every time): there it is cut off after 3 s and the CDP capture below takes over
    const image=await withTimeout(Promise.resolve(loc.adapter.capture?loc.adapter.capture(loc.entry):undefined).then(r=>r||wc.capturePage()),windowVisible(loc.adapter)?CAPTURE_CAP_MS:HIDDEN_CAPTURE_CAP_MS,'capturePage');
    // MINWIN: the surface of a view a minimised window collapsed is a few pixels: that is not a picture of the page (it would be shown as one), so the CDP capture below takes over
    const tiny=image&&!image.isEmpty()&&(image.getSize().width<MIN_PICTURE_W||image.getSize().height<MIN_PICTURE_H);
    if(image&&!image.isEmpty()&&!tiny){
     const shown=paint?paintCovers(image,paint.rects,before):image;
     const sized=encodeSized(shown,quality,format);
     return await withMeta(sized.buffer,{width:sized.width,height:sized.height},paint?paint.rects.length:undefined);
    }
   }catch(error){
    if(paint)throw error&&error.code==='capture_withheld'?error:hostError('capture_withheld','This page is not captured right now.'); // never the unpainted CDP path
    log('capturePage failed, using CDP',tabId,error&&error.message);
    tabLine(tabId,'capture-failed',windowState(loc)+' '+String(error&&error.message||'').replace(/[^\w .:-]/g,'').slice(0,40));
   }
   if(paint)throw hostError('capture_withheld','This page is not captured right now.');
   const out={};
   const buffer=await cdpScreenshot(loc,wc,quality,format,out);
   return await withMeta(buffer,out.size);
  }finally{if(unmask)await unmask();}
 }

 // ---- the host ----------------------------------------------------------------------------------------------------------------------
 async function waitForTab(tabId){
  const deadline=now()+OPEN_TAB_WAIT_MS;
  while(now()<deadline&&!disposed){
   const loc=locate(tabId);
   if(loc&&contentsOf(loc.entry))return infoOf(loc);
   await sleep(50);
  }
  throw hostError('navigation_failed','The tab did not open in time.');
 }


 /** Tabs of one run: the tabs it holds plus the popups they opened (tab.openerId), oldest first. */
 function runTabs(runId){
  const held=[...claims].filter(([,claim])=>claim.runId===runId).map(([id])=>id);
  const heldSet=new Set(held),popups=[];
  for(const adapter of windows){
   if(!usable(adapter))continue;
   const st=adapter.state();
   // the popups of the run's tabs, and the popups those opened in turn (a chain of window.open calls must not slip past the cap)
   const family=new Set(heldSet);let grew=true;
   while(grew){grew=false;for(const tab of st.tabs)if(tab.openerId&&family.has(tab.openerId)&&!family.has(tab.id)){family.add(tab.id);grew=true;if(exposable(adapter,st,tab))popups.push({adapter,id:tab.id});}}
  }
  return{held,popups};
 }
 const recentGrants=new Map(); // runId -> timestamps of window.open requests let through a moment ago (the tab list may not show them yet)
 /** The claimed tab (or the claimed ancestor of a popup chain) that this page belongs to, with its run. */
 function claimOfContents(wc){
  for(const claim of claims.values())if(claim.wc===wc)return claim;
  for(const adapter of windows){
   if(!usable(adapter))continue;
   const st=adapter.state();
   for(const [id,entry] of adapter.pages()){
    if(contentsOf(entry)!==wc)continue;
    let tab=st.tabs.find(t=>t.id===id);
    for(let depth=0;tab&&depth<6;depth++){
     if(isPersons(adapter,st,tab))return null; // Payments P1: a payment or sign-in tab Acira opened for the person, and what it opened, belongs to no run
     if(!tab.openerId)break;
     const claim=claims.get(tab.openerId);
     if(claim)return claim;
     tab=st.tabs.find(t=>t.id===tab.openerId);
    }
   }
  }
  return null;
 }
 function notePromptDismissed(wc,kind,url){
  try{
   const claim=claimOfContents(wc);if(!claim)return false;
   let tabId=null;for(const [id,c] of claims)if(c===claim){tabId=id;break;}
   if(!tabId)return false;
   let page=String(url||'');if(!page){try{page=wc.getURL();}catch{page='';}}
   const event={tabId,kind:String(kind),url:page.slice(0,300)};
   for(const handler of [...promptHandlers]){try{handler(event);}catch(error){log('onPromptDismissed handler failed',error&&error.message);}}
   return true;
  }catch{return false;}
 }
 /** A page that opens popups in a loop must not grow the run past its tab cap: the newest popups beyond it are closed. */
 function enforceTabCap(){
  const runs=new Set([...claims.values()].map(claim=>claim.runId));
  for(const runId of runs){
   const {held,popups}=runTabs(runId);
   const room=Math.max(0,maxAgentTabs-held.length);
   for(const popup of popups.slice(room)){
    try{popup.adapter.dispatch({type:'tab.close',id:popup.id});log('closed a popup beyond the tab cap',maxAgentTabs);}catch(error){log('tab cap close failed',error&&error.message);}
   }
  }
 }
 function syncCapTimer(){
  if(claims.size&&!capTimer){capTimer=setInterval(enforceTabCap,400);capTimer.unref?.();}
  else if(!claims.size&&capTimer){clearInterval(capTimer);capTimer=null;}
 }
 const focusedContents=()=>{try{return electron.webContents&&typeof electron.webContents.getFocusedWebContents==='function'?electron.webContents.getFocusedWebContents():null;}catch{return null;}};
 /** Until the new tab has loaded (plus a moment), whenever the keyboard focus sits on that hidden tab or nowhere, hand it back to `keep`. Never focuses an agent tab. */
 function guardFocus(keep,id){
  if(!keep||(keep.isDestroyed&&keep.isDestroyed()))return null;
  let stopped=false,loadedAt=0;
  const stop=()=>{if(stopped)return;stopped=true;clearInterval(timer);clearTimeout(limit);};
  const tick=()=>{
   if(stopped||keep.isDestroyed()){stop();return;}
   const fresh=contentsOf((locate(id)||{}).entry),now=focusedContents();
   if(now!==keep&&(now===null||(fresh&&now===fresh))){try{keep.focus();}catch{/* closing */}}
   if(fresh&&!fresh.isLoading()){if(!loadedAt)loadedAt=Date.now();else if(Date.now()-loadedAt>400)stop();}
  };
  const timer=setInterval(tick,25);timer.unref?.();
  const limit=setTimeout(stop,10000);limit.unref?.();
  return{stop};
 }

 function makeOverlay(){
  if(!options.overlayFactory)return null;
  try{return options.overlayFactory({host,locate,contentsOf:liveContentsOf,pageDebugger:options.pageDebugger,log,onPillRect:(tabId,rect)=>{try{glow&&glow.pillRect(tabId,rect);}catch{/* gone */}}});}catch(error){log('overlay unavailable',error&&error.message);return null;}
 }
 /** The agent's glow, cursor and input guard, drawn by the browser above the page (glow-window.cjs). */
 function makeGlow(){
  if(glow||!options.glowFactory||disposed)return glow;
  try{glow=options.glowFactory({electron:options.electron,locate,claimRunId:tabId=>{const claim=claims.get(tabId);return claim?claim.runId:undefined;},log});}catch(error){log('glow unavailable',error&&error.message);glow=null;}
  return glow;
 }
 const NEEDS_YOU=new Set(['awaiting_approval','awaiting_rules']);
 /** What the pill is told: the run's indicator, the browser's theme, and "Waiting for you" while the run waits on the person. */
 function pillState(tabId,state,runState){
  const out={...state};
  try{const loc=locate(tabId),s=loc&&loc.st&&loc.st.settings||{};const nt=options.electron&&options.electron.nativeTheme;out.theme=s.appearance==='dark'||(s.appearance!=='light'&&Boolean(nt&&nt.shouldUseDarkColors))?'dark':'light';}catch{/* light */}
  if(state&&state.mode==='working'&&NEEDS_YOU.has(runState))out.needs=true;
  try{const s=locate(tabId)&&locate(tabId).st.settings||{};if(typeof s.accentColor==='string')out.accent=s.accentColor;}catch{/* the default accent */}
  // EDGES: the part of the page the side panel lies over (CSS px of the page), so the pill and the takeover bar keep to what is seen
  try{const loc=locate(tabId),wc=loc&&liveContentsOf(loc.entry),z=wc&&!wc.isDestroyed()?wc.getZoomFactor()||1:1,c=require('./glow-window.cjs').coverOf(loc);out.cover=c?Math.round(c/z):0;}catch{out.cover=0;}
  pillThemes.set(tabId,out.theme);pillCovers.set(tabId,out.cover);
  return out;
 }
 /** What the in-page overlay shows: with the glow window up, Acira's pill is drawn there (never in the page, so never in a capture, the
  * recording or an approval crop); the page keeps only the takeover bar (its note box needs the keyboard) and the teach-by-showing pill. */
 function inPageState(tabId,state,runState){
  if(glow&&process.env.ACIRA_AGENT_PILL!=='page'&&state&&(state.mode==='working'||state.mode==='checking'))return{mode:'off'};
  return pillState(tabId,state,runState);
 }
 const runStateOf=new Map(); // runId -> state (agent-main's run.state events)
 const pillThemes=new Map(); // tabId -> the theme the pill was last drawn in (it follows the browser's appearance)
 const pillCovers=new Map(),coverTimers=new Map(),COVER_SETTLE_MS=140; // tabId -> the width (CSS px) of the page the side panel lay over when the pill was last drawn
 const runStateHandlers=new Set();
 const workingHandlers=new Set(); // FOLLOW: panel.cjs moves a side panel along with the person when the agent's working tab changes

 // ---- 99 §26.4 (One Acira tab): Acira's own pages --------------------------------------------------------------------------------------
 // They stay real tabs (only tabs can be found, leased, captured and driven), in ONE grey group per window named "Acira" (100 section 5: the Acira chat tab beside it already says Acira, so "Acira · Acira 1" read twice; a fixed, model-free name, never a page's or the model's text; grey, the browser's neutral), right after the Acira tab, opened in the
 // background, muted until the person first looks at them, and kept folded: after the agent adds or selects a page the group is folded again, but only once the
 // person's active tab is outside it (never under their eyes). The person's own tabs are never put in it. Which run and worker owns a page stays in core's tab
 // registry (Stop, the sweep and "Close Acira's pages" act on these records, never on group membership); this keeps the browser facts: seen (active, or shown
 // beside the chat, for TIMING.seenMs), kept ("Keep as tab"), address and title, and a closed page's last address for Reopen.
 // Round 101 (I3, spec 105 §2.13, §4.1): ONE group PER CHAT, not one grey "Acira" group per window. Made when the agent opens its first page for the chat (a plain answer never makes one); the chat's tab moves in as the FIRST tab; the name IS the
 // chat's title (the cleaned one the lists show: addresses as hosts), cut at a word boundary to about 20 characters with an ellipsis; the colour is one of the browser's palette colours that follows what is open in the group (UI-8, below; founder, 21 Nov:
 // red reads as an error, so it is never one), and "needs you" is the glyph turning accent, never the group colour. Only levers the browser's group already has: name, colour, members.
 // The browser merges groups by NAME in a profile and workspace, so a name is made unique ("... 2") only when two would collide: never another chat's, never a group of the person's own (their group is never joined, never touched).
 // UI-8 (founder, 21 Nov evening): the colour of an agent group is one of the browser's palette colours that follows what is open in the group (the renderer writes it: ui/useAgentGroupColors.ts, rules in ui/agentGroupColor.ts);
 // main only gives it its first one: the stable colour seeded by the chat id (FNV-1a over the id, the same function as ui/agentGroupColor.ts seedHash; a test keeps them equal), made with `auto:true` ("Automatic").
 // The palette leaves out red and pink (read as an error), blue (the accent of "needs you") and grey (the neutral).
 const GROUP_COLORS=['orange','yellow','green','cyan','purple'];
 const seedHash=text=>{let hash=0x811c9dc5;for(let i=0;i<text.length;i++){hash^=text.charCodeAt(i);hash=Math.imul(hash,0x01000193);}return hash>>>0;};
 const GROUP_NAME_MAX=19,GROUP_CROWDED=20;
 const OPEN_ENDING=new Set(['a','an','the','and','or','but','of','on','in','at','to','for','from','with','by','about','as','into','onto','over','under','than','then']);
 /** The chat's title as a group name: the first words up to 19 characters on a word boundary, never ending on an open word ("and", "the", "for"...), then an ellipsis when something was cut; a window with 20 or more tabs gets the first word only (the browser cannot hold an empty name). */
 function groupShortName(title,crowded,reserve=0){
  const words=String(title||'').replace(/[\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().split(' ').filter(Boolean);
  if(!words.length)return 'Chat';
  const max=Math.max(3,(crowded?8:GROUP_NAME_MAX)-reserve);let out=[],complete=true;
  for(const word of words){const next=[...out,word].join(' ');if(next.length>max){if(!out.length)out=[word.slice(0,max)];complete=false;break;}out.push(word);if(crowded){complete=out.length===words.length;break;}}
  while(out.length>1&&OPEN_ENDING.has(out[out.length-1].toLowerCase().replace(/[^a-z']/g,'')))out.pop();
  // R101 final (QA P1 #6): the ellipsis marks words that were LEFT OUT because of the length. A title that fit whole ("Buy the item on", the request's address having been dropped from it) is not cut: its dangling "on" is tidied away, nothing else is missing.
  const cut=!complete;
  const name=out.join(' ').replace(/[\s:;,.!?\u2013\u2014-]+$/,'');
  return name?name+(cut?'\u2026':''):'Chat';
 }
 const chatGroups=new Map();  // chat key (the chat id, else 'run:'+runId) -> {name,color,groupId}: decided once, when the chat's first page opened
 const ownedGroups=new Set(); // ids of the groups this host made: the only groups it ever moves, folds, closes the pages of, or ungroups
 const runKeys=new Map();     // runId -> chat key (a run's later pages are placed by it)
 const chatJoined=new Set();   // 'tabId|chatId' of the chat tabs already put in their chat's group (once)
 const chatTabSources=new Set(); // panel.cjs: () => [{tabId, chatId}] of one window's chat page tabs
 const chatTabMakers=new Set();  // TABCHAT1, panel.cjs: (chatId, {adapter, afterTabId, profileId, workspaceId}) => the id of the chat page tab it made for that chat in that window (in the background), or null
 // ---- PAR-U2 (parallel helpers in one chat): ONE queue per chat for making or finding its group, and the tabs of a HELPER ----------------------------------------------------------------------
 // Queue: the per-key promise chain of BrowserOS's ConversationTabGroups (apps/server/src/api/services/mcp/conversation-tab-groups.ts, Copyright 2025 BrowserOS, AGPL-3.0-or-later, ported for Acira:
 // `queues` / `enqueue`: the next job of a key starts when the one before it has ended, a failed job never blocks the next, the tail removes itself). Check, create and remember of a chat's group are one job,
 // so helpers that open tabs at the same moment can never make two groups for one chat.
 // Helper tabs: a worker that is not the lead (`workerId` other than 'root', passed by the core on the existing calls) works in the BACKGROUND: its tab is never selected or focused by any path of this host (the
 // lead's tab behaviour is unchanged), it sits in the chat's one group, and when the helper ends the tab closes if nothing was changed on it (helperPageIsClean), else it stays in the group for the person to check.
 const groupQueues=new Map(); // chat key -> tail promise of that chat's group jobs
 function enqueueGroup(key,work){
  const previous=groupQueues.get(key)||Promise.resolve();
  const queued=previous.catch(()=>undefined).then(work);
  groupQueues.set(key,queued);
  const clear=()=>{if(groupQueues.get(key)===queued)groupQueues.delete(key);};
  queued.then(clear,clear);
  return queued;
 }
 const helperTabs=new Map();   // tabId -> {runId, workerId, opened, touched}: the tabs a helper holds (opened: this host opened it for the helper; touched: the agent clicked or typed in it)
 const workerOf=opts=>opts&&typeof opts.workerId==='string'&&opts.workerId?opts.workerId:'';
 const isHelperWorker=id=>typeof id==='string'&&id!==''&&id!=='root';
 function noteHelperTab(tabId,runId,workerId,extra){
  if(typeof tabId!=='string'||!tabId)return null;
  if(!isHelperWorker(workerId)){if(workerId==='root')helperTabs.delete(tabId);return null;} // the lead holds it now (or no worker is named: an older caller, nothing changes)
  let rec=helperTabs.get(tabId);
  if(!rec){rec={runId:runId||'',workerId,opened:false,touched:false};helperTabs.set(tabId,rec);if(helperTabs.size>400)helperTabs.delete(helperTabs.keys().next().value);}
  else{rec.workerId=workerId;if(runId)rec.runId=runId;}
  if(extra)Object.assign(rec,extra);
  return rec;
 }
 /** The helper record of a tab at the moment a worker's claim ends: what the host knows from before, else the worker the core names. */
 function helperOf(tabId,opts){
  const id=workerOf(opts);
  if(id==='root'){helperTabs.delete(tabId);return null;} // the core says the lead holds it: an ordinary tab of the lead
  const known=helperTabs.get(tabId);if(known)return known;
  return isHelperWorker(id)?{runId:'',workerId:id,opened:false,touched:false}:null;
 }
 /** Is this call on behalf of a helper (the core names one, or the tab is one a helper holds) rather than the lead? */
 const helperCall=(tabId,opts)=>{const id=workerOf(opts);return id==='root'?false:isHelperWorker(id)||helperTabs.has(tabId);};
 /** A click or typing of the agent in a helper's tab (a scroll, a hover, a plain arrow key is not): the host's own record that something may have been changed there, used only when the core does not say. */
 const NAV_KEYS=new Set(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','PageUp','PageDown','Home','End','Tab','Escape','Shift','Control','Alt','Meta']);
 function noteHelperInput(tabId,method,params){
  const rec=helperTabs.get(tabId);if(!rec||rec.touched)return;
  const p=params&&typeof params==='object'?params:{};
  if(method==='Input.insertText'||method==='Input.dispatchDragEvent'||(method==='Input.dispatchMouseEvent'&&p.type==='mousePressed')||(method==='Input.dispatchTouchEvent'&&p.type==='touchStart')
   ||(method==='Input.dispatchKeyEvent'&&['keyDown','rawKeyDown','char'].includes(p.type)&&!NAV_KEYS.has(p.key)))rec.touched=true;
 }
 /** May the page of a helper whose claim ends be closed now? Only a page Acira opened (the person's own tabs never), nothing changed on it, and the person has had nothing to do with it. */
 function helperPageIsClean(tabId,helper,opts){
  const loc=locate(tabId);if(!loc)return false;
  const page=agentPages.get(tabId);
  if(!helper.opened&&!(page&&!page.closedAt))return false;               // not one of Acira's own pages: the person's tab
  if(page&&(page.kept||page.seen))return false;                           // "Keep as tab", or the person looked at it
  if(opts&&opts.takenOver===true)return false;                            // the person has the tab
  if(humanAt.has(tabId))return false;                                      // the person typed or clicked in it
  const split=loc.st.windowUi&&loc.st.windowUi.split;
  if(loc.st.activeTabId===tabId||(split&&Array.isArray(split.tabIds)&&split.tabIds.includes(tabId)))return false; // the person is on it (or beside the chat with it) right now
  if(typeof opts?.changed==='boolean'){if(opts.changed)return false;}     // the core's record of write effects is the word
  else if(helper.touched)return false;                                     // the core said nothing: the agent clicked or typed there, so it may have changed something
  if(behaviourRead('behaviour.pagesAfterTask')==='keep')return false;     // Settings: Acira's pages stay when a task ends
  return true;
 }
 const chatTabOfChat=(chatId,adapter,st)=>{
  if(!chatId)return null;
  for(const source of chatTabSources){let list=[];try{list=source()||[];}catch{list=[];}for(const row of list)if(row&&row.chatId===chatId){const tab=st.tabs.find(t=>t.id===row.tabId&&/^acira:\/\/chat(?:[/?#]|$)/i.test(String(t.url||'')));if(tab)return tab;}}
  return null;
 }
 function groupColorFor(st,key){return GROUP_COLORS[seedHash(String(key))%GROUP_COLORS.length];}
 function groupNameFor(st,key,title,scope){
  const base=groupShortName(title,st.tabs.length>=GROUP_CROWDED),taken=new Set((st.tabGroups||[]).filter(g=>g.browserProfileId===scope.browserProfileId&&(g.workspaceId??'')===(scope.workspaceId??'')&&!(chatGroups.get(key)&&chatGroups.get(key).groupId===g.id)).map(g=>g.name));
  for(const [other,spec] of chatGroups)if(other!==key)taken.add(spec.name);
  // A second group with the same name is told apart as "Read docs-fx.test… · 2": the title is cut a little earlier to make room for the tag (the tag may overrun the 19 characters by two), and the tag
  // is set off by a middle dot so it never reads as a second tab count beside the browser's own count ("Read docs-fx.test… 2  2" read as a doubled count, founder 21 Nov).
  let name=base;for(let n=2;taken.has(name)&&n<100;n++){const tag=' · '+n;name=groupShortName(title,st.tabs.length>=GROUP_CROWDED,tag.length-2)+tag;}
  return name;
 }
 /** TABCHAT1 (founder, 16 Dec; replaces UX3 b5 of 14 Dec: "it doesn't open like an agentic chat inside of the group that it creates"): a chat's own tab (its full-page chat, acira://chat) is the FIRST tab of its chat's group.
  *  When the group is made (the task's first page) and the window has no tab for that chat, the panel of that window makes one IN THE BACKGROUND (nothing is selected or focused, the person's New Tab and its side panel stay as they are);
  *  a chat page the person already has open joins as that tab. One tab per chat and window: a second one is never made. It is Acira's own page (not a web page): locate() never finds it, so no lease, claim, page count or
  *  "Tabs used" ever includes it and the agent can never read, drive or close it. Closing it closes a view, never a chat or the task; the panel does not make it again for that chat (it remembers the chat had one). */
 const groupOwner=group=>{ // the chat a group is the group of: the one this host made it for, else the mark it carries (a group restored with the session)
  for(const [key,spec] of chatGroups)if(spec.groupId===group.id||(spec.scopes&&[...spec.scopes.values()].includes(group.id)))return key;
  return group.agent&&typeof group.agent.chatId==='string'?group.agent.chatId:'';
 };
 /** TABCHAT-REAL: after a restart the host's own memory of which group is whose is empty; the browser brought the group back with its mark (main-only). The group a chat owns by that mark, in the tab's profile and workspace: the chat's first page after the restart joins it instead of making a second group, and its chat tab can join it again. */
 const restoredGroupOf=(st,chatId,scopeTab)=>chatId&&scopeTab?((st.tabGroups||[]).find(g=>g.agent&&g.agent.chatId===chatId&&g.browserProfileId===scopeTab.browserProfileId&&(g.workspaceId??'')===(scopeTab.workspaceId??''))||null):null;
 /** The tab showed ANOTHER chat after it joined the group of the chat it showed before (the Acira tab was switched in place): it leaves that group, so it can join the group of the chat it shows now. Only the agent's own groups are ever touched. */
 function leaveStaleGroup(adapter,chat,chatId){
  if(!chat.group)return;
  const group=(adapter.state().tabGroups||[]).find(g=>inGroup(chat,g));if(!group)return;
  const owner=groupOwner(group);
  if(!owner||owner===chatId)return; // the person's own folder, or the chat's own group
  adapter.dispatch({type:'tab.group.assign',tabIds:[chat.id],groupId:null});
  chatJoined.delete(chat.id+'|'+group.id);
 }
 /** The chat's tab goes in front of the group's other tabs, once (the person may move it afterwards): never a pinned tab, never one the person put in a folder of their own, never across profiles or workspaces.
  *  A group the person had folded stays folded. */
 function placeChatTab(adapter,chatId,group,chat){
  if(!chat||chat.pinned||chat.privacy||chat.browserProfileId!==group.browserProfileId||(chat.workspaceId??'')!==(group.workspaceId??''))return;
  const once=chat.id+'|'+group.id;if(chatJoined.has(once))return;
  const st=adapter.state();
  if(chat.group&&!inGroup(chat,group)){
   const old=(st.tabGroups||[]).find(g=>inGroup(chat,g));
   if(!old||groupOwner(old)!==chatId)return; // a folder of the person's own, or another chat's group: it stays where it is
  }
  chatJoined.add(once);if(chatJoined.size>400)chatJoined.delete(chatJoined.values().next().value);
  if(inGroup(chat,group))return;
  const first=st.tabs.find(t=>t.id!==chat.id&&inGroup(t,group)),fresh=(st.tabGroups||[]).find(g=>g.id===group.id),wasFolded=Boolean(fresh&&fresh.collapsed===true);
  adapter.dispatch(first?{type:'tab.drop',from:chat.id,to:first.id,groupId:group.id,position:'before'}:{type:'tab.group.assign',tabIds:[chat.id],groupId:group.id});
  if(wasFolded){const after=adapter.state(),active=after.tabs.find(t=>t.id===after.activeTabId);if(!(active&&inGroup(active,group)))adapter.dispatch({type:'tab.group.update',id:group.id,patch:{collapsed:true},keepActive:true});}
 }
 function joinChatTab(adapter,chatId,group,anchorTabId){
  if(!chatId||!group)return;
  const st=adapter.state();
  let chat=chatTabOfChat(chatId,adapter,st);
  if(!chat){
   const first=st.tabs.find(t=>inGroup(t,group));
   for(const make of chatTabMakers){
    let id=null;
    try{id=make(chatId,{adapter,afterTabId:first?first.id:anchorTabId,profileId:group.browserProfileId,workspaceId:group.workspaceId});}catch(error){log('chat tab not made',error&&error.message);}
    if(typeof id==='string'&&id){chat=adapter.state().tabs.find(t=>t.id===id)||null;break;}
   }
   if(!chat)return;
  }
  placeChatTab(adapter,chatId,group,chat);
 }
 /** A fork's chat tab is a chat tab like any other (its own chat, its own group when it has pages): it never joins its parent's group. */
 function joinForkTabs(){}
 /** THE timing block is desktop/agent/behaviour.cjs TIMING (B8, Settings > Behaviour); options.pageTiming overrides it in tests. */
 const pageTiming=()=>{
  let t={};try{t=require('./behaviour.cjs').TIMING||{};}catch{t={};}
  // tests: options.pageTiming; the isolated test build (ACIRA_AGENT_TEST=1 only) may also set ACIRA_PAGE_TIMING='{"seenMs":..,"afterReadMs":..}' at run time
  let env={};if(process.env.ACIRA_AGENT_TEST==='1'&&process.env.ACIRA_PAGE_TIMING){try{env=JSON.parse(process.env.ACIRA_PAGE_TIMING)||{};}catch{env={};}}
  const o={...env,...(options.pageTiming||{})},pick=(...v)=>v.find(x=>Number.isFinite(x)&&x>=0);
  // the literal numbers are only the fallback for a build without behaviour.cjs
  return{seenMs:pick(o.seenMs,t.seenMs,2000),afterReadMs:pick(o.afterReadMs,t.closeUnopenedAfterMs,3600000),unreadMs:pick(o.unreadMs,t.unreadCapMs,86400000),reopenableMs:pick(o.reopenableMs,t.keepReopenableMs,86400000),leftMs:pick(o.leftMs,t.leftCloseMs,60000)};
 };
 let behaviourSettings=null; // the agent store's settings (panel.cjs hands it over): behaviour.* rows are read live, at the moment of each decision
 const behaviourRead=key=>{try{return require('./behaviour.cjs').read(behaviourSettings,key);}catch{return undefined;}};
 /** Agent review round 2 (RT17): tab ids the agent's OWN open tool created (openTab), with when: never a pop-up or a tab a page opened (those become agent pages too, through a claim). Bounded. */
 const toolOpened=new Map();
 const agentPages=new Map();   // tabId -> {tabId, runId, url, title, openedAt, seen, kept, lookMs, mutedByUs, closedAt, adapter}
 const foldWanted=new Set();   // windows whose Acira group the agent opened (a page added, a page selected): folded again once the person is elsewhere
 const viewers=new Set();      // panel.cjs: () => the chat id a visible, focused Acira view shows right now, or null
 const readWatch=new Set(),readHandlers=new Set();
 const deferred=new Map();     // SIDE-7: tabId -> {state, shown, timer}: a borrowed tab's glow and pill, shown only while the agent acts on it
 let pageTimer=null,pageTickAt=0;
 const sameScope=(tab,group)=>tab.browserProfileId===group.browserProfileId&&(tab.workspaceId??'')===(group.workspaceId??'');
 /** The Acira groups of a window that hold at least one of Acira's pages. */
 function agentGroups(st){
  const out=[];
  for(const group of st.tabGroups||[]){
   if(!ownedGroups.has(group.id))continue;
   if(st.tabs.some(t=>t.group===group.name&&sameScope(t,group)&&agentPages.has(t.id)&&!agentPages.get(t.id).kept&&!agentPages.get(t.id).closedAt))out.push(group);
  }
  return out;
 }
 const inGroup=(tab,group)=>Boolean(tab&&group&&tab.group===group.name&&sameScope(tab,group));
 function notePage(tabId,runId,loc){
  let page=agentPages.get(tabId);
  if(!page){
   page={tabId,runId,profileId:loc.tab.browserProfileId,url:loc.tab.url||'',title:loc.tab.title||'',openedAt:now(),seen:false,kept:false,lookMs:0,mutedByUs:false,closedAt:0,adapter:loc.adapter,inChip:false,chipGroupId:null,splitOut:false};agentPages.set(tabId,page);
   // Audit 99 F4 (D3 b): a page that becomes one of Acira's after it opened (a popup a run claimed from a page the person lent) never counts toward the New Tab's tiles either, nor do the visits it already made
   if(!loc.tab.agentOnly){try{loc.adapter.dispatch(agentAction('agentMark',{type:'tab.agentMark',id:tabId}));}catch(error){log('page mark failed',error&&error.message);}}
  }
  else if(runId)page.runId=runId;
  // 26.4 events: audio or video is held until the person first looks at the page (kept pages play normally)
  if(!page.seen&&!page.kept&&!page.mutedByUs&&loc.tab.muted!==true){try{loc.adapter.dispatch({type:'tab.mute',id:tabId,muted:true});page.mutedByUs=true;}catch(error){log('page mute failed',error&&error.message);}}
  syncPageTimer();
  return page;
 }
 /** The page is the person's from now on: never closed by Acira, plays sound, and counts toward the New Tab's tiles. Where it sits is not touched here. */
 function markKept(page,adapter){
  page.kept=true;page.seen=true;
  unmute(page,adapter);
  try{adapter.dispatch(agentAction('agentKeep',{type:'tab.agentKeep',id:page.tabId}));}catch(error){log('keep: top sites flag failed',error&&error.message);}
  syncPageTimer();scheduleTidy();
 }
 function unmute(page,adapter){if(!page.mutedByUs)return;page.mutedByUs=false;try{const st=adapter.state(),tab=st.tabs.find(t=>t.id===page.tabId);if(tab&&tab.muted===true)adapter.dispatch({type:'tab.mute',id:page.tabId,muted:false});}catch(error){log('page unmute failed',error&&error.message);}}
 /** A task of this group's pages is still working (its run has a live state: not done, stopped, errored or interrupted). */
 function groupWorking(st,group){return st.tabs.some(t=>inGroup(t,group)&&agentPages.has(t.id)&&!agentPages.get(t.id).closedAt&&runStateOf.has(agentPages.get(t.id).runId));}
 /** Fold the Acira groups the agent opened, wherever the person's active tab (and the chat's split pane) is outside them. */
 function foldPass(){
  for(const adapter of [...foldWanted]){
   if(!usable(adapter)){foldWanted.delete(adapter);continue;}
   const st=adapter.state(),active=st.tabs.find(t=>t.id===st.activeTabId),split=st.windowUi&&st.windowUi.split,panes=split&&Array.isArray(split.tabIds)?split.tabIds:[];
   if(st.settings&&st.settings.verticalTabs===true){foldWanted.delete(adapter);continue;} // TABCHAT1: in the sidebar Acira never folds a chat's group by itself (working or after); a group the person folded stays folded
   let waiting=false;
   for(const group of agentGroups(st)){
    if(group.collapsed)continue;
    if(groupWorking(st,group)){waiting=true;continue;} // TABCHAT1: a group stays open while its task works; the fold waits for the end of the task and for the person to be elsewhere
    const shown=inGroup(active,group)||panes.some(id=>inGroup(st.tabs.find(t=>t.id===id),group));
    if(shown){waiting=true;continue;} // never under the person's eyes
    try{adapter.dispatch({type:'tab.group.update',id:group.id,patch:{collapsed:true},keepActive:true});}catch(error){log('fold failed',error&&error.message);}
   }
   if(!waiting)foldWanted.delete(adapter);
  }
 }
 /** Seen: active in a visible window, or shown as a pane of the active split (beside the chat), for seenMs in a row. Also keeps address and title fresh. */
 function seenPass(dt){
  const t=pageTiming();
  for(const adapter of windows){
   if(!usable(adapter))continue;
   const st=adapter.state(),visible=windowVisible(adapter),split=st.windowUi&&st.windowUi.split,panes=split&&Array.isArray(split.tabIds)&&split.tabIds.includes(st.activeTabId)?split.tabIds:[];
   const shown=new Set(visible?[st.activeTabId,...panes]:[]);
   for(const tab of st.tabs){
    const page=agentPages.get(tab.id);if(!page||page.closedAt)continue;
    page.adapter=adapter;if(tab.url&&/^https?:/i.test(tab.url))page.url=tab.url;if(typeof tab.title==='string'&&tab.title)page.title=tab.title;
    if(page.seen)continue;
    if(shown.has(tab.id)){page.lookMs+=dt;if(page.lookMs>=t.seenMs){page.seen=true;unmute(page,adapter);}}else page.lookMs=0;
   }
  }
 }
 /** Audit 99 F4 (D3 a), where Acira's pages sit against the Acira group. The browser's split makes every pane share the home pane's group, so "Watch beside" takes the page out of the Acira group, and
  *  when the split ends by any way (Chat only, the pane's x, the split closing, the chat tab closing) the browser leaves it loose. Looking at a page is not keeping it: while no split holds it the page goes
  *  back under the folded chip (the fold rule still waits for the person to be elsewhere). A page that leaves the group with no split involved was dragged out (or ungrouped) by the person: it is theirs, "Keep as tab". */
 const CHAT_URL=/^acira:\/\/chat(?:[/?#]|$)/i;
 const chatSplitAt=new Map(); // TABCHAT-REAL: chat tab id -> when a split of the browser last held it (the split takes the tab out of its group and the browser leaves it loose when the split ends)
 function groupPass(){
  const seenTabs=new Set();
  for(const adapter of windows){
   if(!usable(adapter))continue;
   const st=adapter.state(),groups=st.tabGroups||[],ui=st.windowUi||{},active=ui.split&&Array.isArray(ui.split.tabIds)?ui.split.tabIds:[],saved=Array.isArray(ui.splitGroups)?ui.splitGroups:[];
   for(const t of st.tabs)seenTabs.add(t.id);
   for(const tab of st.tabs){
    if(CHAT_URL.test(String(tab.url||''))){
     // TABCHAT-REAL: a chat tab a split took out of its group goes back in front of its group once the split no longer holds it (never when the person moved it some other way: only within 30 s of a split)
     if(active.includes(tab.id))chatSplitAt.set(tab.id,now());
     else if(chatSplitAt.has(tab.id)){
      const at=chatSplitAt.get(tab.id);
      if(tab.group||now()-at>30000)chatSplitAt.delete(tab.id);
      else{
       chatSplitAt.delete(tab.id);
       const chatId=chatIdOfTab(tab.id);
       if(chatId){for(const key of [...chatJoined])if(key.startsWith(tab.id+'|'))chatJoined.delete(key);try{host.groupChatTab(chatId);}catch(error){log('chat tab not regrouped after the split',error&&error.message);}}
      }
     }
     continue;
    }
    const page=agentPages.get(tab.id);if(!page||page.closedAt||page.kept)continue;
    const group=tab.group?groups.find(g=>g.name===tab.group&&sameScope(tab,g)):null;
    if(group&&ownedGroups.has(group.id)){page.inChip=true;page.chipGroupId=group.id;page.splitOut=false;continue;}
    const held=active.includes(tab.id)||saved.some(g=>g&&Array.isArray(g.tabIds)&&g.tabIds.includes(tab.id));
    if(page.inChip){
     page.inChip=false;
     if(group&&group.id===page.chipGroupId)continue; // the person renamed the chip: its pages stay Acira's, where they are
     if(held||(page.splitAt&&now()-page.splitAt<10000))page.splitOut=true; // the split took it out of the group (panel.cjs noted the split it opened, in case it ended again before this pass saw it)
     else{markKept(page,adapter);continue;} // dragged out or ungrouped by the person: their tab now, wherever they put it (it is not moved again)
    }
    if(!page.splitOut||active.includes(tab.id))continue; // beside the chat right now: it goes back when the split ends
    // a split Acira made (the chat page and this one page) that the browser kept as a saved split when it closed: it ends with the page going back; a split of the person's own making is left alone
    const own=saved.find(g=>g&&Array.isArray(g.tabIds)&&g.tabIds.includes(tab.id));
    if(own){
     const others=own.tabIds.filter(id=>id!==tab.id),mate=others.length===1?st.tabs.find(t=>t.id===others[0]):null;
     if(!(mate&&CHAT_URL.test(String(mate.url||''))))continue;
     try{adapter.dispatch({type:'split.unsplit',groupId:own.id});}catch(error){log('ending the saved split failed',error&&error.message);continue;}
    }
    page.splitOut=false;
    try{host.regroupPage(tab.id);}catch(error){log('regroup failed',error&&error.message);}
   }
  }
  for(const id of [...chatSplitAt.keys()])if(!seenTabs.has(id))chatSplitAt.delete(id); // a chat tab closed while a split held it
 }
 /** Audit 99 F4 (D3 a): "Watch beside" ends with the task. The run ended: if the browser's split still holds the chat page and one of that run's pages (not kept), the split closes (the pane's x: the page leaves the split, the chat stays),
  *  and groupPass puts the page back under the folded chip. The answer card carries the result page (Keep as tab), "Pages Acira used" has Switch to / Watch beside again. A split with anything else in it is the person's own and stays. */
 /** UX3 a1: the visible tab follows the agent at most once per FOLLOW_MS per run; one record per run. */
 const FOLLOW_MS=Number.isFinite(options&&options.followMs)?options.followMs:2000;
 const followOf=new Map(); // runId -> {at, watching, target, timer, adapter}
 function followNow(runId,follow){
  const tabId=follow.target,adapter=follow.adapter;follow.target=null;
  if(disposed||!tabId||!adapter)return;
  const loc=locate(tabId);if(!loc)return;
  let active;try{active=loc.adapter.state().activeTabId;}catch{return;}
  if(!active||active===tabId||(active!==follow.watching))return; // the person left the tab they were watching while the change waited
  if(runStateOf.get(runId)==='user_control'||helperTabs.has(tabId))return;
  for(const handler of [...workingHandlers]){try{handler({runId,chatId:runKeys.get(runId)||'',tabId,fromTabId:active});}catch(error){log('working-tab handler failed',error&&error.message);}}
  try{loc.adapter.dispatch({type:'tab.select',id:tabId});follow.at=now();follow.watching=tabId;if(agentPages.has(tabId)){foldWanted.add(loc.adapter);syncPageTimer();}}catch(error){log('following the agent failed',error&&error.message);}
 }
 const TASK_END=new Set(['done','stopped','error','interrupted']);
/** UX3 b1 (ruled 14 Dec): after Stop and after the end the person stays exactly where they are. Stop leaves the split as it is (and the person's tab). At the end of a run (done / error / interrupted) the split closes only once
  *  it is no longer in front of the person (another tab is active, or the window is hidden): `endPending` holds the runs waiting for that, checked by the page tick. Nothing here ever selects a tab. */
 const endPending=new Set(); // runIds whose "Watch beside" ends when it is no longer shown
 function endWatch(runId,state){
  if(state==='stopped'){endPending.delete(runId);return;}
  let waiting=false;
  for(const adapter of windows){
   if(!usable(adapter))continue;
   const st=adapter.state(),split=st.windowUi&&st.windowUi.split,ids=split&&Array.isArray(split.tabIds)?split.tabIds:[];
   if(ids.length!==2)continue;
   const chat=ids.map(id=>st.tabs.find(t=>t.id===id)).find(t=>t&&CHAT_URL.test(String(t.url||''))),site=chat?ids.find(id=>id!==chat.id):null,page=site?agentPages.get(site):null;
   if(!page||page.runId!==runId||page.closedAt||page.kept)continue;
   if(windowVisible(adapter)&&ids.includes(st.activeTabId)){waiting=true;continue;} // the person is looking at it: it stays
   page.splitAt=now();
   try{adapter.dispatch({type:'split.remove',tabId:site});}catch(error){log('ending the watch failed',error&&error.message);}
  }
  if(waiting){endPending.add(runId);syncPageTimer();}else endPending.delete(runId);
 }
 function endPass(){for(const runId of [...endPending])endWatch(runId,'done');}
 function shownChats(){const out=new Set();for(const view of viewers){try{const id=view();if(typeof id==='string'&&id)out.add(id);}catch{/* a closing window */}}return out;}
 function readPass(){
  if(!readWatch.size||!viewers.size)return;
  const shown=shownChats();
  for(const chatId of [...readWatch]){
   if(!shown.has(chatId))continue;
   readWatch.delete(chatId);
   for(const handler of [...readHandlers]){try{handler(chatId);}catch(error){log('chat read handler failed',error&&error.message);}}
  }
 }
 function pageTick(){
  const t=now(),dt=pageTickAt?Math.min(2000,Math.max(0,t-pageTickAt)):0;pageTickAt=t;
  try{seenPass(dt);}catch(error){log('seen pass failed',error&&error.message);}
  try{groupPass();}catch(error){log('group pass failed',error&&error.message);}
  try{foldPass();}catch(error){log('fold pass failed',error&&error.message);}
  try{endPass();}catch(error){log('end pass failed',error&&error.message);}
  try{readPass();}catch(error){log('read pass failed',error&&error.message);}
  // closed pages stay listed (Reopen) for reopenableMs
  const keep=pageTiming().reopenableMs;for(const [id,page] of agentPages)if(page.closedAt&&t-page.closedAt>keep)agentPages.delete(id);
  syncPageTimer();
 }
 function syncPageTimer(){
  const busy=foldWanted.size>0||endPending.size>0||readWatch.size>0||[...agentPages.values()].some(p=>!p.closedAt&&!p.kept); // F4: an open page the person has not kept is watched (never looked at yet, or its place against the Acira group and the splits)
  if(busy&&!pageTimer&&!disposed){pageTickAt=now();pageTimer=setInterval(pageTick,250);pageTimer.unref?.();}
  else if(!busy&&pageTimer){clearInterval(pageTimer);pageTimer=null;pageTickAt=0;}
 }
 const markClosed=tabId=>{const page=agentPages.get(tabId);if(page&&!page.closedAt){page.closedAt=now();syncPageTimer();scheduleTidy();}};
 /** Round 101 (I3, End): when a chat's group holds only the chat's own tab (its pages were closed, kept, or dragged out) the group goes away; only a group this host made, and only that one tab in it, are ever touched. */
 let tidyTimer=null;
 function scheduleTidy(){if(tidyTimer||disposed)return;tidyTimer=setTimeout(()=>{tidyTimer=null;try{tidyPass();}catch(error){log('tidy failed',error&&error.message);}},400);if(tidyTimer.unref)tidyTimer.unref();}
 function tidyPass(){
  for(const adapter of windows){
   if(!usable(adapter))continue;
   const st=adapter.state();
   for(const group of st.tabGroups||[]){
    if(!ownedGroups.has(group.id))continue;
    const members=st.tabs.filter(t=>inGroup(t,group));
    // PAR-U2: a group of ours with no tab left at all (the chat's tab sits elsewhere and the last page, a helper's, closed) goes too; never while that chat's group is being made
    const empty=members.length===0&&![...chatGroups].some(([key,spec])=>(spec.groupId===group.id||(spec.scopes&&[...spec.scopes.values()].includes(group.id)))&&(groupQueues.has(key)||spec.settling));
    // TABCHAT1: the chat's tab is in its group, so a group with nothing but chat tabs (its pages were closed, kept or dragged out) goes too; the chat tab stays where it is, in the strip
    const onlyChats=members.length>0&&members.every(t=>CHAT_URL.test(String(t.url||''))&&!agentPages.has(t.id));
    if(!empty&&!onlyChats)continue;
    try{adapter.dispatch({type:'tab.group.remove',id:group.id});}catch(error){log('ungrouping the chat tab failed',error&&error.message);continue;}
    ownedGroups.delete(group.id);for(const spec of chatGroups.values()){if(spec.groupId===group.id)spec.groupId=null;if(spec.scopes)for(const [scope,id] of spec.scopes)if(id===group.id)spec.scopes.delete(scope);}
   }
  }
 }
 /** SIDE-7: the agent sent input to a tab whose glow waits for it: show it now, and take it down again ACTING_MS after the last input. */
 function actingOn(tabId){
  const held=deferred.get(tabId);if(!held)return;
  if(!held.shown){held.shown=true;hostNote(tabId,'indicator:shown_on_agent_work');void applyIndicator(tabId,held.state).catch(error=>log('glow failed',error&&error.message));}
  clearTimeout(held.timer);
  held.timer=setTimeout(()=>{const now_=deferred.get(tabId);if(now_!==held||indicators.get(tabId)!==held.state)return;held.shown=false;hostNote(tabId,'indicator:off_idle_after_work');void applyIndicator(tabId,{mode:'off'}).catch(()=>{});},ACTING_HOLD_MS); // WORK2: held for the whole of the agent's work on the page (core turns it off when the worker leaves the tab or the task ends); the old 15 s after the last click hid it between a slow model's steps
  held.timer.unref?.();
 }
 /* WORK2 diagnostic (content-free): one line per change of what the host did with a tab's indicator, a reason code only (see glow-window.cjs 'glow-why'). */
 const hostWhy=new Map();
 function hostNote(tabId,code){if(hostWhy.get(tabId)===code)return;hostWhy.set(tabId,code);try{log('glow-why',tabId,code);}catch{/* a log never blocks */}}
 async function applyIndicator(tabId,state){
  // Audit 99 PRF-3: turning off a tab that shows nothing (a borrowed tab the agent never acted on, SIDE-7) costs no round trip into the page
  if((!state||state.mode==='off')&&!indicators.has(tabId)&&!deferred.has(tabId)&&!pillThemes.has(tabId))return;
  if(!overlay)overlay=makeOverlay();
  const g=makeGlow();
  hostNote(tabId,'indicator:'+(state&&state.mode||'off')+(g?':glow':':no_glow_factory')+(overlay?':overlay':':no_overlay')+(g&&process.env.ACIRA_AGENT_PILL!=='page'?':pill_in_glow_window':':pill_in_page'));
  if(state&&state.mode&&state.mode!=='off')indicators.set(tabId,state);else indicators.delete(tabId);
  try{if(g)g.set(tabId,state);}catch(error){log('glow failed',error&&error.message);}
  const claim=claims.get(tabId);
  if(overlay)await overlay.set(tabId,inPageState(tabId,state,claim&&runStateOf.get(claim.runId)));
 }
 /** The window's Acira tab to anchor Acira's pages after (the active one if it is one, else the first). */
 function chatIdOfTab(tabId){for(const source of chatTabSources){let list=[];try{list=source()||[];}catch{list=[];}for(const row of list)if(row&&row.tabId===tabId&&typeof row.chatId==='string')return row.chatId;}return '';}
 function chatTabOf(st){const chat=t=>/^acira:\/\/chat(?:[/?#]|$)/i.test(String(t.url||''));const active=st.tabs.find(t=>t.id===st.activeTabId);return active&&chat(active)?active:st.tabs.find(chat)||null;}

 const host={
  /** Windows that may be driven. Returns the remover. */
  addWindow(adapter){windows.add(adapter);lastActive=lastActive||adapter;return()=>{windows.delete(adapter);if(lastActive===adapter)lastActive=null;};},
  /** The window whose panel was used last (tie-breaker when no window is focused). */
  markActive(adapter){if(windows.has(adapter))lastActive=adapter;},
  windowCount:()=>windows.size,
  /** Extra: the per-run tab cap (own tabs + popups); default 6. Popups beyond it are closed, openTab anchored on a run's tab is refused (budget_exceeded). */
  /**
   * Synchronous, called from the browser's window-open handler BEFORE the tab exists: true when this page belongs to an agent run (it is a claimed tab, or a popup of one) that is already at
   * its tab cap, so the request is denied and never reaches the server. The 400 ms sweep stays as the safety net. An allowed request is remembered for a moment, because the tab list
   * only shows the new tab after the handler returns (50 window.open calls in one script tick must not all pass).
   */
  /**
   * S2 (scheme allowlist): synchronous, called first by the shell's external-protocol hand-off (mailto:, tel:, ms-settings:, zoommtg:, any app scheme).
   * A tab the agent is acting on (claimed by a run, agent input within ACTING_MS) never hands a link to the OS, unless the person named and approved
   * exactly that address in this run (allowExternalProtocolOnce, a few seconds). The refusal is reported like a cancelled navigation (the run's
   * ledger shows "Blocked a page from going to ..."). The person's own clicks (no recent agent input) are not affected.
   */
  allowExternalProtocolOnce(tabId,url){
   if(typeof tabId!=='string'||typeof url!=='string')return;
   externalAllow.set(tabId+'|'+url,now()+8000);
  },
  denyExternalProtocol(wc,url){
   try{
    const claim=claimOfContents(wc);
    if(!claim)return false;
    const entry=[...claims].find(([,c])=>c===claim),tabId=entry?entry[0]:undefined;
    if(!tabId)return false;
    const key=tabId+'|'+String(url||''),until=externalAllow.get(key);
    if(until!==undefined){externalAllow.delete(key);if(until>=now())return false;}
    if(now()-(inputAt.get(tabId)||0)>=ACTING_MS)return false; // the person's own click on a tab the agent is not driving right now
    reportCancelled(tabId,'navigate',String(url||''));
    return true;
   }catch(error){log('external protocol gate failed',error&&error.message);return false;}
  },
  /** Extra (A2, campaign RLB-1): the browser replaces a page's alert / confirm / prompt with its own card (browser-services/js-dialogs.cjs), so Chromium never reports them to the agent
   *  (Page.javascriptDialogOpening) and the agent's click froze behind a card only the person could answer. While a run drives this page (it holds the tab and sent input within ACTING_MS) the
   *  dialog is raised to the agent's CDP subscribers instead, exactly like the native one: the agent's dialog gate holds it (accepting asks the person, a dismissal answers confirmed:false)
   *  and its Page.handleJavaScriptDialog answer ends up in answerDialog. Resolves {accept, text}; null when no run drives the page (the browser's card is shown as before). */
  holdDialog(wc,payload){
   try{
    const claim=claimOfContents(wc);
    if(!claim)return null;
    const entry=[...claims].find(([,c])=>c===claim),tabId=entry?entry[0]:undefined;
    if(!tabId||now()-(inputAt.get(tabId)||0)>=ACTING_MS)return null;
    const kind=payload&&payload.kind;
    const event={type:kind,message:String(payload.message||'').slice(0,2000),url:'',hasBrowserHandler:false,...(kind==='prompt'?{defaultPrompt:String(payload.initial||'')}:{})};
    if(!emitPageEvent(wc,'Page.javascriptDialogOpening',event))return null; // the agent is not listening on this page
    if(kind==='alert')return Promise.resolve({accept:true}); // an alert has no choice: reported to the agent, the page continues at once
    const previous=heldDialogs.get(wc);
    if(previous){clearTimeout(previous.timer);previous.resolve({accept:false});}
    return new Promise(settle=>{
     // 14.10 (architecture review): the page's 'destroyed' listener goes with its dialog, however it is answered (one was added for every held dialog and never removed)
     let onGone=null;
     const resolve=value=>{if(onGone){try{wc.removeListener('destroyed',onGone);}catch{/* gone */}onGone=null;}settle(value);};
     // the agent's gate dismisses after 30 s or on Stop; this is only the backstop if nobody ever answers (the page must not stay frozen)
     const timer=setTimeout(()=>{if(heldDialogs.get(wc)===held){heldDialogs.delete(wc);try{emitPageEvent(wc,'Page.javascriptDialogClosed',{result:false,userInput:''});}catch{}resolve({accept:false});}},45000);
     if(typeof timer.unref==='function')timer.unref();
     const held={resolve,timer};
     heldDialogs.set(wc,held);
     onGone=()=>{onGone=null;if(heldDialogs.get(wc)===held){heldDialogs.delete(wc);clearTimeout(timer);settle({accept:false});}};
     try{wc.once('destroyed',onGone);}catch{onGone=null;/* gone */}
    });
   }catch(error){log('holdDialog failed',error&&error.message);return null;}
  },
  /** Beta 14 page-frames: a tab an agent run holds never lets its frame go while hidden (its captures must keep drawing). */
  holdsContents(wc){try{return Boolean(claimOfContents(wc));}catch{return false;}},
  /** W-GAPS-C2: a browser prompt (client certificate, passkey, print dialog, payment sheet) was refused in a tab (or pop-up) a run holds: the run tells the person once per task. browser-prompts.cjs and page-guard.cjs call this. */
  notePromptDismissed:(wc,kind,url)=>notePromptDismissed(wc,kind,url),
  onPromptDismissed(handler){promptHandlers.add(handler);return()=>promptHandlers.delete(handler);},
  /** R101 DEMO-E (network-recovery.cjs): the browser's network service restarted; core marks every live run's tabs as needing a fresh look. */
  onNetworkRestart(handler){networkHandlers.add(handler);return()=>networkHandlers.delete(handler);},
  networkRestarted(){for(const handler of [...networkHandlers]){try{handler('restarted');}catch(error){log('onNetworkRestart handler failed',error&&error.message);}}},
  /** R101 NETRECOVER: the shell proved its interception sees requests again: the paused runs go on. */
  networkProven(detail){for(const handler of [...networkHandlers]){try{handler('proven',detail);}catch(error){log('onNetworkRestart handler failed',error&&error.message);}}},
  /** R101 NETRECOVER fix 1: the dispatcher door re-runs the proof while the last one stays failed (agent-main wires network-recovery.cjs reprove() here; no prover = false). */
  setNetworkProver(fn){networkProver=typeof fn==='function'?fn:null;},
  setPopupJudge(fn){popupJudge=typeof fn==='function'?fn:null;},
  proveNetwork(){try{return networkProver?Promise.resolve(networkProver()).then(Boolean,()=>false):Promise.resolve(false);}catch{return Promise.resolve(false);}},
  /** R101 NETRECOVER fixes 3 and 6: ids of the web contents the agent holds; whether a browser session also serves tabs of the PERSON; the load-stop of the agent's tabs; the sessions a new agent tab would use when none is held yet. */
  agentContentsIds(){const ids=new Set();for(const claim of claims.values()){try{if(claim.wc&&!claim.wc.isDestroyed())ids.add(claim.wc.id);}catch{/* gone */}}return ids;},
  sessionShared(session){try{const ids=this.agentContentsIds();return (electron.webContents&&electron.webContents.getAllWebContents?electron.webContents.getAllWebContents():[]).some(wc=>{try{return !wc.isDestroyed()&&wc.session===session&&!ids.has(wc.id);}catch{return false;}});}catch{return true;}},
  stopAgentLoads(){for(const claim of claims.values()){try{if(claim.wc&&!claim.wc.isDestroyed())claim.wc.stop();}catch{/* gone */}}},
  provingSessions(){const out=new Set();try{if(electron.session&&electron.session.defaultSession)out.add(electron.session.defaultSession);}catch{/* none */}try{const adapter=activeAdapter();for(const p of (adapter&&adapter.state().browserProfiles)||[]){if(restrictedProfile(p)||!p.partition)continue;try{out.add(electron.session.fromPartition(p.partition));}catch{/* not available */}}}catch{/* none */}return [...out].filter(Boolean);},
  /** R101 NETRECOVER: it could not: every run is stopped with its own reason. */
  networkUnproven(){for(const handler of [...networkHandlers]){try{handler('unproven');}catch(error){log('onNetworkRestart handler failed',error&&error.message);}}},
  /** The browser sessions of the tabs the agent holds now (what network-recovery.cjs proves its interception on after a restart). */
  agentSessions(){const out=new Set();for(const tabId of claims.keys()){try{const loc=locate(tabId),wc=loc&&contentsOf(loc.entry);if(wc&&!wc.isDestroyed()&&wc.session)out.add(wc.session);}catch{/* a tab going away */}}return [...out];},
  denyWindowOpen(wc,details){
   try{
    const claim=claimOfContents(wc);
    if(!claim)return false;
    const trial=options.trial,url=details&&typeof details.url==='string'?details.url:'';
    const claimTab=trial?[...claims].find(([,c])=>c===claim):null,claimTabId=claimTab?claimTab[0]:undefined;
    // WP-A: while a quarantine trial is armed on the run's tab every popup is denied and recorded (nothing opens, nothing is requested), and outside a trial the popup meets the same
    // floors and the same navigation gate as a navigation does (SC-10): never a non-web scheme, never from a public page to the private network.
    if(trial){
     // R101 GOPEN: a window the page opens inside an allowed agent step may be one the run adopts (plan site, clean address, one per step): it then opens and is recorded as adopted, not as a side effect
     let adopt=false;try{adopt=Boolean(popupJudge&&url&&popupJudge({tabId:claimTabId,url,openerUrl:wc.getURL(),acting:now()-(inputAt.get(claimTabId)||0)<ACTING_MS})===true);}catch{adopt=false;}
     // The agent's own key press reaches the page through the debugger, which the browser's pop-up gate (a real click or key press just before) does not see for KEYS (mouse clicks it does): an adopted window is the agent's own gesture, told to the gate as a key press that no shortcut knows ("Unidentified")
     if(adopt){adoptedOpens.set(wc.id+'|'+url,now());if(adoptedOpens.size>32)adoptedOpens.delete(adoptedOpens.keys().next().value);}
     if(adopt){try{wc.emit('before-input-event',{preventDefault(){}},{type:'keyDown',key:'Unidentified',code:'',control:false,shift:false,alt:false,meta:false,isAutoRepeat:false});}catch{/* the gate then decides as before */}}
     if(trial.onWindowOpen(wc,details,adopt)==='deny')return true;
     if(url){
      let parsed=null;try{parsed=new URL(url);}catch{/* not a URL */}
      const web=parsed&&(parsed.protocol==='http:'||parsed.protocol==='https:'||url==='about:blank');
      if(!web||(isPrivateUrl(url)&&!ownPrivate(wc.getURL()))){reportCancelled(claimTabId,'popup',url);return true;}
     }
    }
    const {held,popups}=runTabs(claim.runId);
    const t=now(),grants=(recentGrants.get(claim.runId)||[]).filter(at=>t-at<2000);
    if(held.length+Math.max(popups.length,grants.length)>=maxAgentTabs){recentGrants.set(claim.runId,grants);return true;}
    if(trial&&url&&url!=='about:blank'&&navHandlers.size){
     // The popup opens, but its first request waits in the request pipeline for the gate's answer; a "no" closes the popup and cancels that request.
     const pending=[];let deny=false;
     for(const handler of [...navHandlers]){
      let result;try{result=handler({tabId:claimTabId,url,kind:'popup',acting:now()-(inputAt.get(claimTabId)||0)<ACTING_MS,human:false,pageInitiated:true});}catch{result=false;}
      if(result&&typeof result.then==='function')pending.push(result);else if(result===false)deny=true;
     }
     if(deny)return true;
     if(pending.length){try{trial.holdNavigation(wc,url,claimTabId,claim.runId,Promise.allSettled(pending).then(settled=>settled.every(r=>r.status==='fulfilled'&&r.value!==false)),{popup:true});}catch(error){log('popup hold failed',error&&error.message);}}
    }
    grants.push(t);recentGrants.set(claim.runId,grants);
    return false;
   }catch{return false;}
  },
  setMaxAgentTabs(n){if(Number.isInteger(n)&&n>0)maxAgentTabs=n;},
  maxAgentTabs:()=>maxAgentTabs,
  /** Extras for the composition (vault passwords service, dialogs): the adapter / BaseWindow of the window in use. */
  activeAdapter,
  activeWindow:()=>{const adapter=activeAdapter();return adapter?adapter.window():null;},
  /** A browser window a page of the agent's could open in. On a Mac the app can be running with none: a due schedule is then recorded as missed instead of started. */
  hasUsableWindow:()=>[...windows].some(usable),

  async listProfiles(){
   const out=new Map();
   for(const adapter of windows){
    if(!usable(adapter))continue;
    const st=adapter.state();
    for(const p of st.browserProfiles||[]){
     if(restrictedProfile(p)||out.has(p.id))continue;
     out.set(p.id,{profileId:p.id,name:String(p.name||''),color:p.color,email:typeof p.email==='string'?p.email:undefined,isDefault:st.settings&&st.settings.defaultProfileId===p.id,restricted:false});
    }
   }
   const list=[...out.values()];
   if(list.length&&!list.some(p=>p.isDefault))list[0].isDefault=true;
   return list;
  },
  async activeProfileId(){
   const adapter=activeAdapter();
   if(!adapter)throw hostError('internal','No ordinary browser window is available.');
   return adapter.state().activeBrowserProfileId;
  },
  async listTabs(){
   const out=[];
   for(const adapter of windows){
    if(!usable(adapter))continue;
    const st=adapter.state(),pages=adapter.pages();
    for(const tab of st.tabs){if(exposable(adapter,st,tab))out.push(infoOf({adapter,st,tab,entry:pages.get(tab.id)||null}));}
   }
   return out;
  },
  async getTab(tabId){const loc=locate(tabId);return loc?infoOf(loc):undefined;},
  /** R101 ENGINE3: yes / no facts about the tab's current main-frame document (see trackDocument), only when they describe the registrable site of `url`; {} when unknown. */
  documentFacts(tabId,url){
   let site='';try{site=siteOfHost(new URL(url).hostname)||'';}catch{return{};}
   const c=claims.get(tabId);const f=c&&c.docFacts;
   const out=site&&f&&f.site===site?{crossSiteRedirect:f.crossSiteRedirect===true,...(Array.isArray(f.crossSiteVia)?{crossSiteVia:f.crossSiteVia.slice()}:{}),...(typeof f.remotePrivate==='boolean'?{remotePrivate:f.remotePrivate}:{}),...(typeof f.authSeen==='boolean'?{authSeen:f.authSeen}:{}),...(f.authSeen===true&&typeof f.authKind==='string'?{authKind:f.authKind}:{})}:{};
   // H2-SAMETAB-01: the last time a document of this site arrived through a cross-site chain (any tab), ms; left out when never (an older core ignores it)
   try{const l=site&&passive.xsiteLandings?passive.xsiteLandings.get(site):undefined;if(l&&typeof l.at==='number'){out.crossSiteLandingAt=l.at;if(Array.isArray(l.via))out.crossSiteLandingVia=l.via.slice();}}catch{/* unknown: left out */}
   // GUARD FIX22b (RULED 11 Dec 2026): how the tab's CURRENT document was loaded: yes / no only, and only when the load was observed and is the one on screen (doc-load.cjs); a tab nobody claimed is read by its live view
   try{
    let wc=c&&c.wc&&!c.wc.isDestroyed()?c.wc:null;
    if(!wc){const loc=locate(tabId);const w=loc&&loc.entry&&loc.entry.view&&loc.entry.view.webContents;if(w&&!w.isDestroyed())wc=w;}
    const load=wc?docLoads.get(wc.id,url):undefined;
    if(load){out.loadedByGet=load.loadedByGet;out.inPage=load.inPage;}
   }catch{/* unknown: left out */}
   return out;
  },
  /** Synchronous {tabId, profileId, url} of an exposable tab right now (live URL), or undefined: lets a fill end the moment the page navigates. */
  peekTab(tabId){
   const loc=locate(tabId);if(!loc)return undefined;
   const wc=contentsOf(loc.entry);
   return{tabId:loc.tab.id,profileId:loc.tab.browserProfileId,url:(wc&&wc.getURL())||loc.tab.url||''};
  },
  /** Extra: a predicate(tabId) -> true while a tab's document must not be captured (a vault fill is showing a secret); captureTab then refuses. */
  setCaptureGuard(guard){captureGuard=typeof guard==='function'?guard:null;},
  async activeTab(){
   const adapter=activeAdapter();if(!adapter)return undefined;
   const st=adapter.state(),tab=st.tabs.find(t=>t.id===st.activeTabId);
   return tab&&exposable(adapter,st,tab)?infoOf({adapter,st,tab,entry:adapter.pages().get(tab.id)||null}):undefined;
  },
  /** PAGE1: the ordinary web tabs of the ONE window in use (the focused one, else the last used), most recently in front first (the browser stamps `usedAt` on every change of tab). Only what `exposable` allows (web page, not private / Tor / secured, not a restricted profile), never a page Acira opened for a task (`agentOnly`) or one a run holds. Other windows are never listed. For a chat started from the New Tab page, where activeTab() is the chat itself. */
  async windowTabs(){
   const adapter=activeAdapter();if(!adapter)return[];
   const st=adapter.state(),pages=adapter.pages();
   return st.tabs.filter(t=>exposable(adapter,st,t)&&!t.agentOnly&&!claims.has(t.id))
    .map((t,i)=>({t,i})).sort((a,b)=>((b.t.usedAt||0)-(a.t.usedAt||0))||(a.i-b.i)).map(({t})=>infoOf({adapter,st,tab:t,entry:pages.get(t.id)||null}));
  },
  /** TABLOAD (BrowserHost.armLoad): a watch on whether the tab's page really loads (a main-frame navigation commits), from the browser's own events. */
  async armLoad(tabId,opts){return armLoadFor(tabId,opts);},
  /** TABLOAD: stops the load in progress (webContents.stop). */
  /** R101 amzfix: the tab started on the holding page and was then navigated browser-initiated (Page.navigate adds an entry): the holding page leaves the history (entries BEFORE the active one only; Back never lands on it). */
  async dropHoldingPage(tabId){const loc=locate(tabId),wc=loc&&contentsOf(loc.entry);if(!wc)return;try{const nh=wc.navigationHistory;if(!nh)return;const list=nh.getAllEntries(),active=nh.getActiveIndex();for(let i=Math.min(active,list.length)-1;i>=0;i--){if(isInertUrl(list[i]&&list[i].url))nh.removeEntryAtIndex(i);}}catch{/* history stays as it is */}},
  async stopLoading(tabId){const loc=locate(tabId),wc=loc&&contentsOf(loc.entry);if(wc){try{wc.__aciraAgentStoppedAt=Date.now();wc.stop();}catch{/* gone */}}},
  /** TABLOAD: one QA log line about what the tool did with a page that did not commit: retry | retried_ok | gave_up. */
  noteLoad(tabId,what,detail){tabLine(tabId,'tool-'+what,detail?String(detail).slice(0,60):'');},
  /** TABLOAD: the request guard saw one more request of this tab (diagnostics only). */
  noteGuardRequest(tabId){guardRequests.set(tabId,(guardRequests.get(tabId)||0)+1);},
  /** PAR-U2: `workerId` (optional) is the worker the tab is opened for. A helper's tab (or one opened from a helper's tab) always opens in the BACKGROUND, whatever `background` says; the lead's tabs open as asked. */
  async openTab({url,profileId,background,afterTabId,workerId}){
   const helperWorker=isHelperWorker(workerId)?workerId:(afterTabId&&helperTabs.has(afterTabId)?helperTabs.get(afterTabId).workerId:'');
   if(helperWorker)background=true;
   background=true; // UX3 b4 (ruled 14 Dec): no tab the agent opens (a sign-in page included) is brought to the front by us: it opens behind, with the attention marks (lights, pill, notification) when it needs the person; their own click brings it forward
   let owner=null;
   for(const adapter of windows){if(!usable(adapter))continue;const profile=profileIn(adapter.state(),profileId);if(profile&&!restrictedProfile(profile)){owner=adapter;break;}}
   if(!owner)throw hostError('invalid_args','That browser profile is not available to the agent.');
   const anchor=afterTabId?locate(afterTabId):null;
   const anchorClaim=afterTabId?claims.get(afterTabId):null;
   if(anchorClaim){const {held,popups}=runTabs(anchorClaim.runId);if(held.length+popups.length>=maxAgentTabs)throw hostError('budget_exceeded','This task already has '+(held.length+popups.length)+' tabs open (the limit is '+maxAgentTabs+').');}
   const active=activeAdapter();
   const adapter=anchor?anchor.adapter:(active&&profileIn(active.state(),profileId)?active:owner);
   const id='tab-'+crypto.randomUUID();
   toolOpened.set(id,now());if(toolOpened.size>2000)toolOpened.delete(toolOpened.keys().next().value); // RT17: before the tab exists, so its first commit is already known as the agent's own
   // A hidden-but-attached view steals keyboard focus from the person's page when it first loads (E, S-2c): remember who had it and give it back.
   const guard=background?guardFocus(focusedContents(),id):null;
   // R101 SEC-L2a: a blank start (the core asks for about:blank when the address is not one the person typed) is the agent's own inert page: the browser's tab.new has no blank web tab
   let openUrl=url;
   if(url==='about:blank'){try{openUrl=await inertPage.url();}catch(error){if(guard)guard.stop();log('inert page unavailable',error&&error.message);throw hostError('navigation_failed','No blank page is available to start the tab from.');}}
   const action={type:'tab.new',id,url:openUrl,background:Boolean(background),browserProfileId:profileId};
   if(anchor&&anchor.adapter===adapter)action.afterId=anchor.tab.id;
   else{
    // 99 §26.4: Acira's pages sit right after the Acira tab: after the last page of the window's Acira group, else after its Acira tab
    // Round 101: ...after the last tab of the chat's own group (the chat tab is in it), else after the chat tab
    try{const st=adapter.state(),chat=chatTabOf(st),spec=chat?chatGroups.get(chatIdOfTab(chat.id)||''):null,group=spec&&spec.groupId?(st.tabGroups||[]).find(g=>ownedGroups.has(g.id)&&g.id===spec.groupId):null,members=group?st.tabs.filter(t=>inGroup(t,group)):[],after=members.length?members[members.length-1]:chat; // UX3 b5: the chat tab is not in its group: the group's last page, else right after the chat tab
    if(after&&after.browserProfileId===profileId)action.afterId=after.id;}catch{/* the end of the strip */}
   }
   // 99 §26.4 (b): a page only Acira opened (main-only marker): its visits never count toward the New Tab's top sites
   action.agentOnly=true;
   // R101 LABELFACTS: the profile's network observer is listening BEFORE the new tab's first request (the first tab of a session used to load before any observer existed: its facts were unknown)
   try{const p=profileIn(adapter.state(),profileId);if(p&&p.partition&&electron&&electron.session&&typeof electron.session.fromPartition==='function')ensureNetworkObserver(electron.session.fromPartition(p.partition));}catch{/* the facts of this document then stay unknown: never public */}
   try{adapter.dispatch(agentAction('agentPage',action));}catch(error){if(guard)guard.stop();throw hostError('navigation_failed',String(error&&error.message||'The address cannot be opened.'));}
   let info;
   try{info=await waitForTab(id);}catch(error){if(guard)guard.stop();throw error;}
   // An unknown profile id silently falls back to the ACTIVE profile in the browser's reducer: never hand the agent a tab in another account.
   if(info.profileId!==profileId){
    try{adapter.dispatch({type:'tab.close',id});}catch{/* already gone */}
    for(let i=0;i<20&&locate(id);i++)await sleep(50);
    if(guard)guard.stop();
    throw hostError('invalid_args','The tab opened in a different browser profile than requested and was closed.');
   }
   if(openUrl!==url){
    // the inert page must be fully loaded before the tab is claimed (its main-frame response must never reach the private-network observer after the claim)
    let loaded=false;
    for(let i=0;i<125&&!disposed;i++){const at=locate(id),wc=at&&contentsOf(at.entry);if(wc&&inertPage.is(wc.getURL())&&!(typeof wc.isLoading==='function'&&wc.isLoading())){loaded=true;break;}await sleep(40);}
    if(!loaded){try{adapter.dispatch({type:'tab.close',id});}catch{/* already gone */}if(guard)guard.stop();throw hostError('navigation_failed','The blank page did not load in time.');}
   }
   const loc=locate(id);if(loc&&contentsOf(loc.entry))watchTab(id,contentsOf(loc.entry));
   if(helperWorker)noteHelperTab(id,anchorClaim?anchorClaim.runId:'',helperWorker,{opened:true});
   log('host.openTab profile='+profileId+' opened='+info.profileId+' partition='+(loc&&loc.entry&&loc.entry.profile?loc.entry.profile.partition:'?'));
   return info;
  },
  /** opts.quiet (99 §26.4 (c), the sweep only): an Acira page the person never looked at closes without "Tab closed · Undo" and stays out of the Reopen list; its chat still lists it. */
  async closeTab(tabId,opts){
   const loc=locate(tabId);if(!loc)return;
   // R101 UI-12 (S20): EVERY close the agent makes of a page it opened is quiet (its end-of-task sweep, a page it closes with its tabs tool, Stop's clean-up, a sign-in tab it opened): no "Tab closed · Undo" notice (three closed pages were three notices over the page), not in the Reopen list; the chat still lists the page.
   // Only a page the person made theirs (kept) is closed as any tab; a tab the PERSON closes, and "Close Acira's pages" (closeAgentPages), are ordinary closes, as in beta 14.
   const page=agentPages.get(tabId),quiet=Boolean(page&&!page.kept);void opts;
   loc.adapter.dispatch(quiet?agentAction('quietClose',{type:'tab.close',id:tabId}):{type:'tab.close',id:tabId});
   for(let i=0;i<20&&locate(tabId);i++)await sleep(50);
   emitClosed(tabId);
  },
  /** W-SIGNIN: a provider's sign-in page is the PERSON's tab, not an agent page: an ordinary tab next to the one they are on (no agentOnly mark, no chat group, no claim, no debugger, no injected script, never swept),
   *  opened through the browser's own tab.new. Only its existence is watched (the browser's tab list), and it closes quietly only when WE close it after the sign-in ended; a close by the person is an ordinary close. */
  personTabs:{
   async open({url,afterTabId}){
    const adapter=activeAdapter();
    if(!adapter)throw hostError('internal','No ordinary browser window is available.');
    const st=adapter.state(),profileId=st.activeBrowserProfileId,profile=profileIn(st,profileId);
    if(profile&&restrictedProfile(profile))throw hostError('invalid_args','That browser profile is not available.');
    const id='tab-'+crypto.randomUUID(),action={type:'tab.new',id,url,background:false,browserProfileId:profileId};
    if(afterTabId&&st.tabs.some(t=>t.id===afterTabId))action.afterId=afterTabId;
    personOnly.mark(id,url); // before the tab exists: there is no moment in which the agent could see it
    try{adapter.dispatch(agentAction('personPage',action));}catch(error){throw hostError('navigation_failed',String(error&&error.message||'The address cannot be opened.'));} // PAY9: the tab carries the mark, so each visit in it is recorded as the person's alone
    const deadline=now()+OPEN_TAB_WAIT_MS;
    while(now()<deadline&&!disposed){if(adapter.state().tabs.some(t=>t.id===id)){signInTabIds.add(id);return{tabId:id};}await sleep(50);}
    throw hostError('navigation_failed','The tab did not open in time.');
   },
   async current(){const adapter=activeAdapter();return adapter?adapter.state().activeTabId:undefined;},
   /** GH1: where a sign-in tab is now, only its address and whether it is still loading (the browser's own tab list; nothing is read from the page). Any other tab answers null. */
   async state(tabId){
    if(!signInTabIds.has(tabId))return null;
    for(const adapter of windows){
     if(!usable(adapter))continue;
     let tab;try{tab=adapter.state().tabs.find(t=>t.id===tabId);}catch{continue;}
     if(tab)return{url:String(tab.url||''),loading:Boolean(tab.loading)};
    }
    return null;
   },
   /** GH2: is the sign-in page still waiting for the person (a code, a device check, a field to fill), and how long has the person been quiet in it? One fixed read-only function of ours runs in the tab in an
    *  isolated world (desktop/agent/signin-probe.cjs) and answers three facts: needsPerson, quietMs, ready. No page text, address or field value. Unknown (no page, no answer, an error, a slow page) is null:
    *  the safety net then does nothing. Only a tab this object opened answers. */
   async probe(tabId){
    if(!signInTabIds.has(tabId))return null;
    const {PROBE_SOURCE,PROBE_WORLD,readAnswer}=require('./signin-probe.cjs');
    for(const adapter of windows){
     if(!usable(adapter))continue;
     let entry;try{entry=adapter.pages().get(tabId);}catch{continue;}
     const wc=contentsOf(entry);
     if(!wc||typeof wc.executeJavaScriptInIsolatedWorld!=='function')continue;
     let timer;
     try{
      const slow=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1500);timer.unref?.();});
      return readAnswer(await Promise.race([Promise.resolve(wc.executeJavaScriptInIsolatedWorld(PROBE_WORLD,[{code:PROBE_SOURCE}],false)),slow]));
     }catch{return null;}finally{clearTimeout(timer);}
    }
    return null;
   },
   /** GH1: load an address in a sign-in tab (the safety net that resumes the authorize step once). Only a tab this object opened, only https or an address on this computer; a page cannot reach it. */
   async navigate(tabId,url){
    if(!signInTabIds.has(tabId))throw hostError('invalid_args','That tab is not a sign-in tab.');
    let target;try{target=new URL(String(url));}catch{throw hostError('invalid_args','That address is not valid.');}
    if(!(target.protocol==='https:'||(target.protocol==='http:'&&(target.hostname==='127.0.0.1'||target.hostname==='localhost'||target.hostname==='[::1]'))))throw hostError('invalid_args','Only secure addresses open here.');
    for(const adapter of windows){
     if(!usable(adapter))continue;
     if(!adapter.state().tabs.some(t=>t.id===tabId))continue;
     personOnly.mark(tabId,target.toString()); // as `open`: the person's before the address is there, also in a tab they had put on a New Tab page
     adapter.dispatch(agentAction('personPage',{type:'tab.navigate',url:target.toString(),tabId}));
     return;
    }
    throw hostError('navigation_failed','That tab is gone.');
   },
   async select(tabId){
    for(const adapter of windows){
     if(!usable(adapter))continue;
     if(!adapter.state().tabs.some(t=>t.id===tabId))continue;
     adapter.dispatch({type:'tab.select',id:tabId});
     try{const win=adapter.window();if(win&&!win.isDestroyed()){if(typeof win.isMinimized==='function'&&win.isMinimized())win.restore();if(typeof win.isVisible==='function'&&!win.isVisible())win.show();if(typeof win.isFocused==='function'&&!win.isFocused())win.focus();}}catch{/* the window is going away */}
     return;
    }
   },
   async close(tabId){
    for(const adapter of windows){
     if(!usable(adapter))continue;
     if(!adapter.state().tabs.some(t=>t.id===tabId))continue;
     signInTabIds.delete(tabId);
     adapter.dispatch(agentAction('quietClose',{type:'tab.close',id:tabId})); // the sign-in ended: no "Tab closed · Undo" for a page the person did not close
     return;
    }
   },
   onClosed(tabId,cb){
    const timer=setInterval(()=>{
     let found=false;
     for(const adapter of windows){try{if(adapter.state().tabs.some(t=>t.id===tabId)){found=true;break;}}catch{/* a window going away */}}
     if(!found){clearInterval(timer);signInTabIds.delete(tabId);try{cb();}catch(error){log('sign-in tab closed handler failed',error&&error.message);}}
    },500);
    timer.unref?.();
    return()=>clearInterval(timer);
   },
  },
  /** Selects the tab (the browser's own tab.select also switches to the tab's profile) and, HUM-1, brings its window and the keyboard focus to the person: "Watch", "Show me" and a sign-in/CAPTCHA/2FA hand-off all land on the exact tab.
   *  98 ruling 1: the hand-off the CORE asks for (the person has the tab: the run is in `user_control`; the core passes no options) reveals only where `options.mayReveal` says yes (that window focused AND the person on that run's chat or
   *  a tab it holds, agent-main.cjs); anywhere else it is passive (presence, pill, notification). `opts.user` (the person's own Watch / Show me click) and every other caller always reveal. */
  async activateTab(tabId,opts){
   const loc=locate(tabId);if(!loc)throw hostError('page_not_in_task','That tab is not available.');
   // PAR-U2: a helper works in the background, whatever asks (a hand-off, a "switch", a follow): its tab is never brought to the front and the keyboard focus is never taken from the person's tab. Only the
   // person's own click (`opts.user`: Watch, Show me, the group's chip) brings it forward. The lead's tabs are unchanged.
   if(!(opts&&opts.user)&&helperCall(tabId,opts)){log('helper tab not brought forward');return;}
   const held=claims.get(tabId);
   if(!(opts&&opts.user)&&held&&runStateOf.get(held.runId)==='user_control'){
    // Settings > Behaviour "Switch to Acira's tab when it needs me to take over": only if I am on that task (UX3 b4: the person's own click, or always) / never
    const rule=behaviourRead('behaviour.switchOnTakeOver');
    // UX3 b4 (ruled 14 Dec): the hand-over tab is never brought to the front by us (the person's own click, `opts.user`, does it); only the person's standing choice "always" in Settings keeps the old switch
    if(rule!=='always'){log('hand-over tab not brought forward (attention marks only)');return;}
   }
   loc.adapter.dispatch({type:'tab.select',id:tabId});
   if(agentPages.has(tabId)){foldWanted.add(loc.adapter);syncPageTimer();} // selecting opened its group: folded again once the person is elsewhere
   try{const win=loc.adapter.window();if(win&&!win.isDestroyed()){if(typeof win.isMinimized==='function'&&win.isMinimized())win.restore();if(typeof win.isVisible==='function'&&!win.isVisible())win.show();if(typeof win.isFocused==='function'&&!win.isFocused())win.focus();}}catch{/* the window is going away */}
   const timer=setTimeout(()=>{try{const now=locate(tabId),wc=now&&contentsOf(now.entry);if(wc&&typeof wc.focus==='function'&&now.adapter.state().activeTabId===tabId)wc.focus();}catch{/* closing */}},80);
   timer.unref?.();
  },

  async acquireCdp(tabId,owner,opts){
   const loc=locate(tabId),wc=loc&&liveContentsOf(loc.entry);
   if(!wc)return null;
   watchTab(tabId,wc);
   // WP-A: the claim-time channel query of an attached tab (what is already open in it) finishes before the transport applies its own claim: both use the page's auto-attach (bounded wait)
   try{if(options.trial)await options.trial.beforeTransport(tabId);}catch{/* never blocks the claim */}
   // The agent's own lease is 'acira-agent'; another stream may take a short lease of its own ('acira-vault'). The claim is shared and ref-counted per page.
   const leaseOwner=typeof owner==='string'&&/^acira-[a-z][a-z-]{0,30}$/.test(owner)?owner:'acira-agent';
   return openTransport({wc,pageDebugger:getPageDebugger(loc.adapter),tabId,owner:leaseOwner,observeOnly:Boolean(opts&&opts.observeOnly),log,viewSize:()=>{const now=locate(tabId),view=now&&now.entry&&now.entry.view;return view&&typeof view.getBounds==='function'?view.getBounds():null;},fallbackViewSize:()=>{const now=locate(tabId),win=now&&now.adapter&&now.adapter.window();if(!win||win.isDestroyed())return null;const b=typeof win.getNormalBounds==='function'?win.getNormalBounds():win.getBounds();return{width:b.width,height:b.height-72};},onAgentWork:id=>{try{actingOn(id);}catch{/* WORK2 decoration */}},onAgentInput:(id,method,params,sessionId)=>{try{noteHelperInput(id,method,params);}catch{/* PAR-U2: only a record of "clicked or typed" */}try{actingOn(id);}catch{/* SIDE-7 decoration */}try{glow&&glow.cursor(id,method,params,sessionId);}catch{/* the cursor is decoration */}inputAt.set(id,now());try{options.trial&&options.trial.noteAgentInput(id);}catch{/* the sentinel is best effort */}},onLost:id=>log('debugger session lost',id),dialogs:{answer:answerDialog}});
  },
  /** R1-WEBLANG: the browser's own download of a web address in this tab's session (profile, cookies, filters): a PDF or an image opened as an address is shown, not saved. The browser's download manager (and the
   *  gates of an agent's tab: executables, a held quarantine trial) decide as for any download; this only starts it and reports the file name once it has begun, or why not. */
  async downloadUrl(tabId,url,opts){
   const loc=locate(tabId),wc=loc&&liveContentsOf(loc.entry);
   if(!wc||typeof wc.downloadURL!=='function'||!wc.session)return{ok:false,why:'no_page'};
   let href;try{const u=new URL(String(url));if(u.protocol!=='http:'&&u.protocol!=='https:')return{ok:false,why:'bad_url'};href=u.href;}catch{return{ok:false,why:'bad_url'};}
   const ses=wc.session,same=item=>{try{/* DL5 (N1): the tool's own item is the one whose FIRST address is the requested one, never a page item whose redirect chain merely contains it */const chain=typeof item.getURLChain==='function'?item.getURLChain():[];const u=chain&&chain.length?chain[0]:item.getURL();return new URL(u).href===href;}catch{return false;}};
   return await new Promise(resolve=>{
    let settled=false,timer=null,cancelExpect=null;
    const finish=result=>{if(settled)return;settled=true;clearTimeout(timer);try{cancelExpect&&cancelExpect();}catch{/* gone */}try{ses.removeListener('will-download',onItem);}catch{/* gone */}resolve(result);};
    // registered after the download engine's own listener: a gate that refused the item (event.preventDefault) has already said so when this runs
    const t0=Date.now(),onItem=(event,item)=>{if(!same(item))return;/* DL5 (N2): a twin the page started BEFORE this start is not this call's item */try{const st=Number(item.getStartTime());if(Number.isFinite(st)&&st>0&&st*1000<t0-250)return;}catch{/* unknown */}if(event&&event.defaultPrevented){/* DL2: held for a question about this very file: the tool waits for the answer (ask) instead of reporting a refusal */let ask=null;try{ask=options.trial&&options.trial.gate&&typeof options.trial.gate.askFor==='function'?options.trial.gate.askFor(tabId,href):null;}catch{ask=null;}finish(ask?{ok:false,why:'asked',ask}:{ok:false,why:'blocked'});return;}let filename='';try{filename=String(item.getFilename()||'');}catch{/* unnamed */}finish({ok:true,...(filename?{filename}:{})});};
    timer=setTimeout(()=>finish({ok:false,why:'not_started'}),8000);timer.unref?.();
    ses.on('will-download',onItem);
    // DL1/DL2: this is the agent's own start of a file the person asked for: the tab's download gate must count THIS address as started by the agent, or it drops the file as "nobody started it" with no
    // question (tester row B9). Bound to the address (an item whose first address equals it, once, 12 s): a download the page starts for another file in the same seconds gets no credit, and no tab-wide
    // "the agent just acted" window is opened. The file is then judged by its real name and site like any other; a dangerous kind is held as before.
    try{const g=options.trial&&options.trial.gate;if(g&&typeof g.expectAgentDownload==='function')cancelExpect=g.expectAgentDownload({tabId,url:href,strict:true,noAsk:Boolean(opts&&opts.noAsk)});}catch{/* the sentinel is best effort */}
    try{wc.downloadURL(href);}catch{finish({ok:false,why:'not_started'});}
   });
  },
  /** EXEC5a item 5: REPORT the downloads this tab's page starts from now on (armed before the click / address that may start one). It only reads what the browser's own download manager does: the
   *  engine's listener (registered first) has already applied its gates (executables, a held quarantine trial) by the time this one runs, so `event.defaultPrevented` says "blocked". Nothing is saved,
   *  cancelled or moved here; the file name, the size and the end state (finished / failed / cancelled) are what the model is told. */
  async armDownloads(tabId,opts){
   const loc=locate(tabId),wc=loc&&liveContentsOf(loc.entry);
   if(!wc||!wc.session||typeof wc.session.on!=='function')return undefined;
   const ses=wc.session,items=[];let disposed=false,cancelExpect=null;
   // DL3: the agent's own click: only the element's own target (or the first item the click creates) is credited as the agent's while this watch lives; any other download of the tab is the page's own and is dropped
   try{const g=options.trial&&options.trial.gate;if(opts&&opts.strict&&g&&typeof g.expectAgentDownload==='function')cancelExpect=g.expectAgentDownload({tabId,url:opts.expectUrl||null,strict:true,ttlMs:20000});}catch{/* the sentinel is best effort */}
   const onItem=(event,item,contents)=>{
    if(disposed)return;
    try{if(contents&&contents!==wc)return;}catch{/* compare failed: still count it */}
    let filename='';try{filename=String(item.getFilename()||'');}catch{/* unnamed */}
    const rec={filename,size:undefined,state:'started'};
    if(event&&event.defaultPrevented){rec.state='blocked';/* DL3: held for a question about this file: the step waits for the answer */try{const g=options.trial&&options.trial.gate,u=item.getURL(),c=typeof item.getURLChain==='function'?item.getURLChain():[];rec.url=String(u||'');const ask=g&&typeof g.askFor==='function'?(g.askFor(tabId,c&&c.length?c[0]:u)||g.askFor(tabId,u)):null;if(ask)rec.ask=ask;}catch{/* no question */}items.push(rec);return;}
    items.push(rec);
    const total=()=>{try{const t=item.getTotalBytes();return t>0?t:undefined;}catch{return undefined;}};
    rec.size=total();
    try{item.on('updated',(_e,st)=>{rec.size=total()??rec.size;if(st==='interrupted'&&rec.state==='started')rec.state='failed';});}catch{/* progress is optional */}
    try{item.once('done',(_e,st)=>{let got;try{got=item.getReceivedBytes();}catch{/* gone */}rec.size=got>0?got:total()??rec.size;rec.state=st==='completed'?'finished':st==='cancelled'?'cancelled':'failed';});}catch{/* the end state stays "started" */}
   };
   // registered after the download engine's own listener, like downloadUrl above
   ses.on('will-download',onItem);
   return{
    async report(waitMs){
     const until=Date.now()+Math.max(0,Number(waitMs)||0);
     while(Date.now()<until&&items.some(i=>i.state==='started'))await new Promise(r=>setTimeout(r,100));
     return items.map(i=>({filename:i.filename,...(i.size!==undefined?{size:i.size}:{}),state:i.state,...(i.ask?{ask:i.ask,url:i.url}:{})}));
    },
    dispose(){disposed=true;try{cancelExpect&&cancelExpect();}catch{/* gone */}try{ses.removeListener('will-download',onItem);}catch{/* gone */}},
   };
  },
  /** One capture at a time across ALL tabs: two views capturing at once made capturePage fail with UnknownVizError (and left later captures of the other view stale). Each capture is bounded
   *  (see the queue above): one that never settles ends with the typed `capture_withheld` and the next one runs. */
  describesCaptures:true, // HL1: every capture asked with `meta` carries its description (captureMeta); a box is never placed on one that lacks it
  captureTab(tabId,opts){
   return new Promise((resolve,reject)=>{
    const item={tabId,opts,resolve,reject,settled:false,timer:null};
    item.timer=setTimeout(()=>settleCapture(item,'reject',captureWithheld()),CAPTURE_WAIT_CAP_MS);
    item.timer.unref?.();
    captureQueue.push(item);
    void pumpCaptures();
   });
  },
  /** PAR-U2: `opts.workerId` (optional, the worker that claims the tab: 'root' for the lead, a helper's id otherwise) marks the tab as a helper's, see helperTabs; an older caller passes none and nothing changes. */
  async prepareAgentTab(tabId,runId,opts){
   const loc=locate(tabId),wc=loc&&liveContentsOf(loc.entry);
   if(!wc)throw hostError('page_not_in_task','That tab is not available.');
   noteHelperTab(tabId,runId,workerOf(opts));
   const existing=claims.get(tabId);
   if(existing){existing.runId=runId;try{options.trial&&options.trial.watchTab(tabId,wc,runId);}catch{/* the sentinel is best effort here: the trial gate refuses when it is not live */}return;}
   // A held lease keeps tab sleep away ("inspecting") for the whole run; null means a foreign debugger holds the page (acquireCdp then reports page_busy).
   const keepalive=getPageDebugger(loc.adapter).acquire(wc,'acira-agent');
   const claim={runId,wc,keepalive,offs:[]};
   if(keepalive)keepalive.onDetach(()=>{claim.keepalive=null;});
   claim.offs.push(listenInput(wc,tabId),listenNavigation(wc,tabId));
   // R101 LABELFACTS: what was observed of this tab's document before the claim (a tab the agent just opened) belongs to it now
   try{const pend=pendingDocs.get(wc.id);if(pend){pendingDocs.delete(wc.id);if(pend.docFacts)claim.docFacts=pend.docFacts;if(pend.docChain)claim.docChain=pend.docChain;if(pend.docSent)claim.docSent=pend.docSent;}}catch{/* nothing kept: the facts stay unknown */}
   claims.set(tabId,claim);
   // W-GAPS-C: a page cannot open the print dialog or the Payment Request sheet in a tab the agent holds (nothing can answer them and they wedge the tab): dismissed, never answered
   if(keepalive)require('./page-guard.cjs').installPageGuard(keepalive,{onDismissed:kind=>notePromptDismissed(wc,kind)}).then(g=>{claim.guardHandle=g;if(claim.dropped)void g.remove();}).catch(()=>{});
   syncCapTimer();
   watchTab(tabId,wc);
   ensureNetworkObserver(wc.session);
   // WP-A (SC-38): the always-on egress sentinel watches every tab an agent run owns, trial or not (same-site traffic passes untouched).
   try{options.trial&&options.trial.watchTab(tabId,wc,runId);}catch(error){log('egress sentinel unavailable',error&&error.message);}
   // 15.1, web HID: a page of this tab that had a keyboard or an audio device open loses it before the agent's first step (browser-services/device-access.cjs); null for every ordinary tab
   try{await globalThis[Symbol.for('acira.device-access-v1')]?.agentTook?.(wc);}catch{/* the grants are refused while the tab is held anyway */}
  },
  /** PAR-U2: `opts` (all optional; the lead and every older caller pass none, and then nothing below applies): `workerId` (the worker whose claim ends), `changed` (the core's record: did a write effect happen on this
   *  tab; true keeps it, false allows the close, absent = the host's own watch of the agent's clicks and typing), `takenOver` (the person has the tab). A HELPER's page that nothing changed on closes now, quietly;
   *  a changed one stays in the chat's group. A page the person touched, looked at, kept, or is on right now is never closed here, and neither is a tab Acira did not open (the person's own). */
  async releaseAgentTab(tabId,opts){
   const helper=helperOf(tabId,opts);
   dropClaim(tabId);
   if(!helper)return;
   helperTabs.delete(tabId);
   if(!helperPageIsClean(tabId,helper,opts))return;
   // Closed a moment later, not inside this call: the core finishes its release (it records the page as let go) after this returns, and a close seen before that would leave a record of a page that is gone.
   // Decided again at that moment (the person may have touched it, another claim may hold it now); "quiet" like every close of a page Acira opened.
   const timer=setTimeout(()=>{
    try{
     if(disposed||claims.has(tabId)||!helperPageIsClean(tabId,helper,opts))return;
     if(!agentPages.has(tabId)){const loc=locate(tabId);if(loc)notePage(tabId,helper.runId,loc);} // a page opened for the helper and not grouped yet is still Acira's: its close is quiet too
     host.closeTab(tabId,{quiet:true}).catch(error=>log('closing a clean helper page failed',error&&error.message));
    }catch(error){log('closing a clean helper page failed',error&&error.message);}
   },0);
   if(timer.unref)timer.unref();
  },
  /** 99 §26.4, round 101 (I3): Acira's own pages (owned tabs, called by core's tab registry) join THEIR CHAT'S group: made with the first page, named after the chat (`title`, shortened; `opts.chatId` says which chat),
   *  coloured by a hash of the chat id, with the chat's tab moved in as its first tab; muted until first looked at; the group folds again once the person is elsewhere.
   *  PAR-U2: every call of one chat runs through that chat's queue (one group, however many helpers open tabs at once); `opts.workerId` (optional) marks the tabs as a helper's. */
  async groupTabs(runId,tabIds,title,opts){
   const chatId=opts&&typeof opts.chatId==='string'&&opts.chatId?opts.chatId:'',key=chatId||'run:'+runId;
   runKeys.set(runId,key);if(runKeys.size>200)runKeys.delete(runKeys.keys().next().value);
   const worker=workerOf(opts);
   // PAR-U2: check, create and remember of this chat's group is ONE job in the chat's queue: helpers that open tabs at the same moment (their tabs reach this call together) can never make two groups.
   // A helper's tab joins the chat's one group like any page of the chat; nothing here selects or focuses a tab.
   return enqueueGroup(key,async()=>{
   const made=new Set();
   for(const tabId of tabIds){
    const loc=locate(tabId);if(!loc)continue;
    const page=notePage(tabId,runId,loc);page.chatKey=key;
    noteHelperTab(tabId,runId,worker);
    try{
     const st=loc.adapter.state(),spec=chatGroups.get(key)||{name:'',color:'blue',groupId:null};
     // one group per chat AND per profile scope (a group lives in one profile and workspace): a helper working in another profile never makes the lead's profile a second group, and back
     const scope=loc.tab.browserProfileId+'\u0000'+(loc.tab.workspaceId??''),byId=id=>id?(st.tabGroups||[]).find(g=>g.id===id):null;
     if(!spec.scopes)spec.scopes=new Map();
     let home=byId(spec.scopes.get(scope));if(home&&!sameScope(loc.tab,home))home=null;
     if(!home){home=byId(spec.groupId);if(home&&!sameScope(loc.tab,home))home=null;}
     if(!home&&chatId&&!chatGroups.has(key)){home=restoredGroupOf(st,chatId,loc.tab);if(home){spec.name=home.name;spec.color=home.color;spec.groupId=home.id;chatGroups.set(key,spec);if(chatGroups.size>200)chatGroups.delete(chatGroups.keys().next().value);}} // the group the browser brought back with this chat's mark
     if(home)loc.adapter.dispatch({type:'tab.group.assign',tabIds:[tabId],groupId:home.id});
     else{
      spec.name=groupNameFor(st,key,title,loc.tab);spec.color=groupColorFor(st,key,loc.tab);spec.groupId=null;chatGroups.set(key,spec);
      if(chatGroups.size>200)chatGroups.delete(chatGroups.keys().next().value);
      loc.adapter.dispatch({type:'tab.group.create',tabId,name:spec.name,color:spec.color,auto:true});made.add(tabId);
     }
     const find=()=>(loc.adapter.state().tabGroups||[]).find(g=>g.name===(home?home.name:spec.name)&&sameScope(loc.tab,g));
     let group=find();
     // a browser that applies the action a moment later (neither the group nor the tab's membership shows yet): wait, bounded to 250 ms, before the next job of this chat starts, so the next one finds the group instead of making another. The browser's own adapter applies it at once: no wait.
     const applied=()=>{const t=loc.adapter.state().tabs.find(x=>x.id===tabId);return Boolean(t&&t.group===(home?home.name:spec.name));};
     if(!group&&!home&&!applied()){spec.settling=true;try{for(let i=0;i<10&&!disposed;i++){await sleep(25);group=find();if(group||applied())break;}}finally{spec.settling=false;}if(!group)group=find();}
     if(group){
      spec.groupId=group.id;spec.scopes.set(scope,group.id);ownedGroups.add(group.id);
      // spec 105 §4.1: the browser draws the agent's lights on this group's chip (and a neutral tray) from this one main-only mark; the groups the person makes never have it
      if(chatId&&spec.marked!==group.id){spec.marked=group.id;try{loc.adapter.dispatch(agentAction('agentGroup',{type:'tab.agentGroup',id:group.id,chatId}));}catch(error){log('marking the chat group failed',error&&error.message);}}
      joinChatTab(loc.adapter,chatId,group,tabId);joinForkTabs(chatId);
     }
    }catch(error){log('groupTabs failed',error&&error.message);}
    // UX3 b5: a page added to a group that already exists does not fold it again (the group opens and folds by itself only when the agent made it or selected a page in it)
    if(made.has(tabId))foldWanted.add(loc.adapter);
   }
   syncPageTimer();
   try{foldPass();}catch(error){log('fold failed',error&&error.message);}
   });
  },
  /** TABCHAT1: a chat page the person has open (or that took this chat just now) joins the chat's group as its first tab, once; a tab that now shows ANOTHER chat leaves the group of the chat it showed before.
   *  panel.cjs calls it when a tab takes a chat and with every state push. Returns whether the chat's tab is in the chat's group now. Never makes a tab (only groupTabs does, when the group is made). */
  groupChatTab(chatId){
   if(typeof chatId!=='string'||!chatId)return false;
   for(const adapter of windows){
    if(!usable(adapter))continue;
    const chat=chatTabOfChat(chatId,adapter,adapter.state());if(!chat)continue;
    try{
     leaveStaleGroup(adapter,chat,chatId);
     const spec=chatGroups.get(chatId),scope=chat.browserProfileId+'\u0000'+(chat.workspaceId??''),id=spec?((spec.scopes&&spec.scopes.get(scope))||spec.groupId):null;
     const group=(id&&(adapter.state().tabGroups||[]).find(g=>g.id===id))||restoredGroupOf(adapter.state(),chatId,chat);if(!group)return false;
     placeChatTab(adapter,chatId,group,chatTabOfChat(chatId,adapter,adapter.state())||chat);
     const tab=chatTabOfChat(chatId,adapter,adapter.state());return Boolean(tab&&inGroup(tab,group));
    }catch(error){log('chat tab not grouped',error&&error.message);return false;}
   }
   return false;
  },
  /** A fork's chat tab never joins its parent's group any more (TABCHAT1: a chat has its own group and its own tab). Kept as a call panel.cjs may still make: it answers false and moves nothing. */
  groupForkTab(tabId,parentChatId){void tabId;void parentChatId;return false;},
  /** TABCHAT1, panel.cjs: how a window makes the chat tab of a chat whose group was just made there. Returns the way out. */
  addChatTabMaker(fn){if(typeof fn!=='function')return()=>{};chatTabMakers.add(fn);return()=>{chatTabMakers.delete(fn);};},
  /** panel.cjs: () => [{tabId, chatId}], the chat page tabs of one window (the host cannot tell which tab holds which chat). Returns the way out. */
  addChatTabs(fn){if(typeof fn!=='function')return()=>{};chatTabSources.add(fn);return()=>{chatTabSources.delete(fn);};},
  async setWorkingIndicator(tabId,state){
   const held=deferred.get(tabId);if(held){clearTimeout(held.timer);deferred.delete(tabId);} // core sets this tab's indicator itself from now on
   return applyIndicator(tabId,state);
  },
  /** CLICKMARK (founder, 10 Dec): what the agent is about to click, type into or select (the element's box, page CSS px), for the pointer overlay. Decoration only: never throws. */
  showAgentTarget(tabId,mark){try{glow&&glow.target(tabId,mark);}catch{/* the mark is decoration */}},
  /** Extra (99 SIDE-7, core's tab registry): a borrowed tab's glow, pill and input guard, shown only while the agent acts on it (from its first input, until ACTING_MS after the last). */
  deferWorkingIndicator(tabId,state){
   if(typeof tabId!=='string'||!state||state.mode!=='working')return;
   const old=deferred.get(tabId);if(old)clearTimeout(old.timer);
   hostNote(tabId,'indicator:deferred_until_agent_input');
   deferred.set(tabId,{state,shown:false,timer:null});
  },
  /** Extra (agent-main): a run's state reaches the glow (Acira needs you, Stop) and the pill ("Waiting for you"). */
  runState(runId,state){
   if(typeof runId!=='string')return;
   for(const handler of [...runStateHandlers]){try{handler(runId,state);}catch(error){log('run state handler failed',error&&error.message);}}
   const before=runStateOf.get(runId);
   if(!state||['done','stopped','error','interrupted','idle'].includes(state))runStateOf.delete(runId);else runStateOf.set(runId,state);
   if(TASK_END.has(state)){const fl=followOf.get(runId);if(fl){if(fl.timer)clearTimeout(fl.timer);followOf.delete(runId);}try{endWatch(runId,state);}catch(error){log('end of watch failed',error&&error.message);}}
   try{const g=makeGlow();if(g)g.runState(runId,state);}catch(error){log('glow failed',error&&error.message);}
   if(NEEDS_YOU.has(before)===NEEDS_YOU.has(state)||!overlay)return;
   for(const [tabId,claim] of claims){
    const indicator=indicators.get(tabId);
    if(claim.runId!==runId||!indicator||indicator.mode!=='working'||glow)continue; // the glow window's pill follows the run state itself
    overlay.set(tabId,pillState(tabId,indicator,state)).catch(error=>log('pill update failed',error&&error.message));
   }
  },
  /** FOLLOW (founder, 23 Nov; UX3 a1, ruled 14 Dec): core's tab registry says a worker's working tab changed from `fromTabId` to `tabId`. The visible tab follows ONLY when the person is, at that moment, looking at that same chat's previous
   *  working tab (the tab in front IS `fromTabId`, or the tab the last follow took them to), never to a helper's tab, never when they are on any other tab (the chat page included) or have the tab (user_control), and not more often than
   *  once every FOLLOW_MS per run (a change inside the interval waits, the latest target wins). In every other case the new working tab stays in the background (the strip's working mark and the pill say where the agent is).
   *  Never raises the window, never takes keyboard focus. */
  workingTab(runId,tabId,fromTabId){
   if(disposed||typeof runId!=='string'||typeof tabId!=='string'||!fromTabId||fromTabId===tabId)return;
   if(helperTabs.has(tabId)||helperTabs.has(fromTabId))return; // PAR-U2: nobody is taken along to, or from, a helper's background tab
   const loc=locate(tabId);if(!loc)return;
   let active;
   try{active=loc.adapter.state().activeTabId;}catch{return;}
   const follow=followOf.get(runId)||{at:0,watching:'',target:null,timer:null,adapter:null};
   followOf.set(runId,follow);if(followOf.size>200)followOf.delete(followOf.keys().next().value);
   // watching = in front is the tab the agent just left, or the tab a follow took them to that the agent has left since (a change waiting out the interval)
   const watching=active===fromTabId||(Boolean(follow.timer)&&active===follow.watching);
   if(!active||active===tabId||!watching||runStateOf.get(runId)==='user_control'){ // elsewhere, or already there: a waiting change is dropped too (they left)
    if(follow.timer&&!watching){clearTimeout(follow.timer);follow.timer=null;follow.target=null;}
    return;
   }
   if(!follow.timer)follow.watching=fromTabId;
   follow.target=tabId;follow.adapter=loc.adapter;
   const wait=follow.at+FOLLOW_MS-now();
   if(wait<=0&&!follow.timer){followNow(runId,follow);return;}
   if(follow.timer)return; // the latest target is kept; the timer takes it
   follow.timer=setTimeout(()=>{follow.timer=null;try{followNow(runId,follow);}catch(error){log('following the agent failed',error&&error.message);}},Math.max(0,wait));
   if(follow.timer.unref)follow.timer.unref();
  },
  /** FOLLOW: panel.cjs: ({runId, chatId, tabId, fromTabId}) -> void, called just before the person is taken along (the side panel bound to the old tab moves to the new one). Returns the way out. */
  onWorkingTab(handler){if(typeof handler!=='function')return()=>{};workingHandlers.add(handler);return()=>{workingHandlers.delete(handler);};},
  /** FOLLOW2: panel.cjs: ({tabId, url, title, runId}) -> void, once for every committed address (and settled title) of a tab the agent holds; a #hash change or a sub-frame is not one. Returns the way out. */
  onTabAddress(handler){if(typeof handler!=='function')return()=>{};addressHandlers.add(handler);return()=>{addressHandlers.delete(handler);};},
  /** Test hook: the glow mode of a tab (off | working | needs | control | stopped). */
  glowModeOf(tabId){try{return glow?glow.mode(tabId):'off';}catch{return 'off';}},
  /** Extra (the layout pass, through agent-main): the glow follows the page view's bounds. */
  placeGlow(opts){
   try{if(glow)glow.place(opts);}catch(error){log('glow place failed',error&&error.message);}
   // the pill follows the browser's light / dark (a layout pass follows every appearance change)
   if(!overlay)return;
   for(const [tabId,indicator] of indicators){
    const was=pillThemes.get(tabId),wasCover=pillCovers.get(tabId),claim=claims.get(tabId),next=inPageState(tabId,indicator,claim&&runStateOf.get(claim.runId));
    if(next.mode==='off')continue;
    if(next.theme!==was){clearTimeout(coverTimers.get(tabId));coverTimers.delete(tabId);overlay.set(tabId,next).catch(error=>log('pill update failed',error&&error.message));continue;}
    // EDGES: the panel lying over the page changes its width in every frame of a slide: the page's bar is told once that has settled
    if((next.cover||0)!==(wasCover||0)){pillCovers.set(tabId,wasCover);clearTimeout(coverTimers.get(tabId));const t=setTimeout(()=>{coverTimers.delete(tabId);if(!indicators.has(tabId))return;const c=claims.get(tabId),now=inPageState(tabId,indicators.get(tabId),c&&runStateOf.get(c.runId));if(now.mode!=='off')overlay.set(tabId,now).catch(error=>log('pill update failed',error&&error.message));},COVER_SETTLE_MS);if(t.unref)t.unref();coverTimers.set(tabId,t);}
   }
  },
  /** Extra (tests, diagnostics): the glow controller. */
  get glow(){return glow;},
  async notify(opts){if(opts&&typeof opts.tag==='string'&&opts.tag.trim().toLowerCase().startsWith('finished:'))return;/* NOTIF2: waits.cjs is the one voice for finished tasks */if(options.notifier)options.notifier.notify(opts);},
  /** A2 (AC-18): read-only history / bookmarks search for ONE (non-restricted) profile; see browser-data.cjs. */
  browserData:require('./browser-data.cjs').createBrowserData({windows,usable,restrictedProfile,hidden:url=>personOnly.hasAddress(url)}),
  async openFileDialog({title,multiple}){
   const adapter=activeAdapter(),dialog=electron.dialog;
   if(!dialog)return[];
   const result=await dialog.showOpenDialog(adapter?adapter.window():undefined,{title:String(title||'Choose a file').slice(0,120),properties:['openFile',...(multiple?['multiSelections']:[])]});
   if(result.canceled)return[];
   for(const file of result.filePaths)userPicked.add(file);
   return result.filePaths.slice();
  },
  /** SHEETS1 (contract: BrowserHost.clipboardSession): the one guarded use of the person's clipboard by the agent (a paste into / a copy out of a grid editor); see clipboard-guard.cjs. */
  clipboardSession(opts,fn){if(!clipboardBorrow)clipboardBorrow=require('./clipboard-guard.cjs').createClipboardBorrow({clipboard:options.clipboard});return clipboardBorrow(opts,fn);},
  /** Extra (not in the contract): true when the path was chosen through openFileDialog (upload_path_class 'user_picked'). */
  isUserPickedFile:path=>userPicked.has(path),
  onUserInput(handler){inputHandlers.add(handler);return()=>inputHandlers.delete(handler);},
  onTabClosed(handler){closedHandlers.add(handler);return()=>closedHandlers.delete(handler);},
  onPageNavigation(handler){navHandlers.add(handler);return()=>navHandlers.delete(handler);},
  observePrivateNetwork(handler){privateHandlers.add(handler);return()=>privateHandlers.delete(handler);},
  /**
   * SEC-REAL-1 r2: the addresses a host name resolves to through Chromium's own resolver (the same answer a navigation gets: host rules, the
   * hosts file, DNS), so the core decides on the address and not on the name. A test fixture host answers [] (see testPublicSuffixes).
   */
  /** R101 LABELTWIN: the credential-less twin's resolver pre-check. Like resolveHost, but a QA fixture host (testPublicSuffixes: test runs only) answers null = no resolver, so the twin is judged by the address it really connects to (site-labels.cjs). */
  async twinResolveHost(hostname){const h=String(hostname||'').toLowerCase();if(h&&testPublicHost(h,publicSuffixes))return null;return this.resolveHost(hostname);},
  async resolveHost(hostname){
   const host=String(hostname||'').toLowerCase();
   if(!host||testPublicHost(host,publicSuffixes))return [];
   const electron=options.electron||(()=>{try{return require('electron');}catch{return null;}})();
   const ses=options.resolverSession||(electron&&electron.session&&electron.session.defaultSession);
   if(ses&&typeof ses.resolveHost==='function'){
    try{const r=await ses.resolveHost(host);return((r&&r.endpoints)||[]).map(e=>String(e.address||'')).filter(Boolean);}catch{/* fall back to the system resolver */}
   }
   try{const dns=require('node:dns');return (await dns.promises.lookup(host,{all:true})).map(a=>a.address);}catch{return [];}
  },
  /** Extra: the in-page buttons (overlay) report here: handler({tabId, runId?, mode, action:'stop'|'takeover'|'handback', note?}). mode 'recording' (teach-by-showing) has no run and only 'stop'. */
  onIndicatorAction(handler){
   if(!overlay)overlay=makeOverlay();
   const g=makeGlow();
   const offs=[overlay&&overlay.onAction?overlay.onAction(handler):null,g&&g.onAction?g.onAction(handler):null].filter(Boolean); // the guard toast's Take over takes the same route
   return()=>{for(const off of offs)off();};
  },
  /** Extra (G): start the browser at login so schedules can run. Packaged builds only. */
  setLoginItem(enabled){
   const app=electron.app;
   if(!app||!app.isPackaged)return false;
   try{app.setLoginItemSettings({openAtLogin:Boolean(enabled),path:process.execPath,args:['--acira-agent-login']});return true;}catch{return false;}
  },
  // ---- 99 §26.4 extras: Acira's own pages (core's tab registry reads the facts; panel.cjs drives the person's actions) ----
  /** {seen, kept} of one of Acira's pages, or undefined for any other tab. */
  agentPageInfo(tabId){const page=agentPages.get(tabId);return page?{seen:page.seen,kept:page.kept}:undefined;},
  /** An open Acira page the person has not kept. */
  isAgentPage(tabId){const page=agentPages.get(tabId);return Boolean(page&&!page.closedAt&&!page.kept);},
  /** The sweep's rule and timings, read at the moment of the decision (Settings > Behaviour "Acira's pages when a task ends"; behaviour.cjs TIMING). */
  pagesConfig(){const t=pageTiming(),policy=behaviourRead('behaviour.pagesAfterTask');return{policy:['closeUnopened','closeAll','keep'].includes(policy)?policy:'closeUnopened',afterReadMs:t.afterReadMs,unreadMs:t.unreadMs,leftMs:t.leftMs};},
  /** A Behaviour row's current value (behaviour.cjs; its default until panel.cjs has handed over the settings). */
  behaviour(key){return behaviourRead(key);},
  setSettings(settings){behaviourSettings=settings&&typeof settings.get==='function'?settings:null;},
  /** panel.cjs: fn() -> the chat a visible, focused Acira view of that window shows right now, or null. "Read" = shown there. */
  addViewer(fn){if(typeof fn!=='function')return()=>{};viewers.add(fn);return()=>{viewers.delete(fn);};},
  chatViewed(chatId){return typeof chatId==='string'&&Boolean(chatId)&&shownChats().has(chatId);},
  watchChatRead(chatId){if(typeof chatId==='string'&&chatId){readWatch.add(chatId);if(readWatch.size>500)readWatch.delete(readWatch.values().next().value);syncPageTimer();}},
  onChatRead(handler){if(typeof handler!=='function')return()=>{};readHandlers.add(handler);return()=>{readHandlers.delete(handler);};},
  onRunState(handler){if(typeof handler!=='function')return()=>{};runStateHandlers.add(handler);return()=>{runStateHandlers.delete(handler);};},
  /** The state of the run that holds this tab (agent-main's run.state), or undefined. */
  runStateOfTab(tabId){const claim=claims.get(tabId);return claim?runStateOf.get(claim.runId):undefined;},
  /** "Keep as tab" (the live card, the chat's list, the page's tab menu): it leaves the Acira group and sits right after it, plays sound again, counts toward top sites, and Acira never closes it. */
  keepPage(tabId){
   const page=agentPages.get(tabId),loc=locate(tabId);
   if(!page||page.closedAt||!loc)return false;
   if(page.kept)return true;
   page.kept=true;page.seen=true;
   const {adapter,st,tab}=loc;
   try{
    const group=tab.group?(st.tabGroups||[]).find(g=>inGroup(tab,g)):null;
    const others=group?st.tabs.filter(t=>t.id!==tabId&&inGroup(t,group)):[];
    if(others.length)adapter.dispatch({type:'tab.drop',from:tabId,to:others[others.length-1].id,groupId:null,position:'after'});
    else if(tab.group)adapter.dispatch({type:'tab.group.assign',tabIds:[tabId],groupId:null});
   }catch(error){log('keep: leaving the group failed',error&&error.message);}
   unmute(page,adapter);
   try{adapter.dispatch(agentAction('agentKeep',{type:'tab.agentKeep',id:tabId}));}catch(error){log('keep: top sites flag failed',error&&error.message);}
   syncPageTimer();scheduleTidy();
   return true;
  },
  /** The agent was switched off: every page it opened stays as an ordinary tab of the person's (the same as "Keep as tab": out of the Acira group, sound back, never closed by Acira). Returns how many. */
  keepAllPages(){let n=0;for(const tabId of [...agentPages.keys()]){try{if(this.keepPage(tabId))n+=1;}catch(error){log('keep all: keeping a page failed',error&&error.message);}}return n;},
  /** panel.cjs: the browser's split was just opened with this page as a pane (Watch beside, the split following the run): the split takes the page out of its group, and a split that ends again quickly must not look like a drag out (the person's). */
  noteSplit(tabId){const page=agentPages.get(tabId);if(page&&!page.closedAt&&!page.kept)page.splitAt=now();},
  /** "Chat only" after Watch beside: the browser's split took the page out of its group; an Acira page (not kept) goes back under the folded chip. */
  regroupPage(tabId){
   const page=agentPages.get(tabId),loc=locate(tabId);
   if(!page||page.closedAt||page.kept||!loc)return false;
   const spec=chatGroups.get(page.chatKey||''),home=spec&&spec.groupId?(loc.st.tabGroups||[]).find(g=>g.id===spec.groupId):null;
   if(!spec)return false;
   if(spec.settling||groupQueues.has(page.chatKey||'')){page.splitOut=true;return false;} // PAR-U2: the chat's group is being made: the next pass puts the page back (never a second group)
   if(!home||loc.tab.group!==home.name){
    try{
     if(home)loc.adapter.dispatch({type:'tab.group.assign',tabIds:[tabId],groupId:home.id});
     else{
      loc.adapter.dispatch({type:'tab.group.create',tabId,name:spec.name,color:spec.color,auto:true});
      const made=(loc.adapter.state().tabGroups||[]).find(g=>g.name===spec.name&&sameScope(loc.tab,g));if(made){spec.groupId=made.id;ownedGroups.add(made.id);}
     }
    }catch(error){log('regroup failed',error&&error.message);return false;}
   }
   foldWanted.add(loc.adapter);syncPageTimer();
   return true;
  },
  /** "Close Acira's pages" (the group's menu, the chat's list): every open page Acira opened and the person did not keep, of one window (`adapter`) and/or some runs.
   *  The person asked for it: an ordinary close (the browser's own single "N tabs closed · Undo"). Returns how many. */
  closeAgentPages(opts){
   const o=opts||{},runs=Array.isArray(o.runIds)?new Set(o.runIds):null;let closed=0;
   for(const page of [...agentPages.values()]){
    if(page.closedAt||page.kept||(runs&&!runs.has(page.runId)))continue;
    const loc=locate(page.tabId);if(!loc||(o.adapter&&loc.adapter!==o.adapter))continue;
    // round 101: one group per chat, so a group's own "Close Acira's pages" closes the pages of THAT group only
    if(typeof o.groupId==='string'&&o.groupId){const group=(loc.st.tabGroups||[]).find(g=>g.id===o.groupId);if(!group||!ownedGroups.has(group.id)||!inGroup(loc.tab,group))continue;}
    try{loc.adapter.dispatch({type:'tab.close',id:page.tabId});closed++;}catch(error){log('close Acira page failed',error&&error.message);}
   }
   return closed;
  },
  /** "Pages Acira used" of some runs, oldest first: address, title, seen, kept, open (closed ones stay listed for TIMING.keepReopenableMs). */
  pagesOf(runIds){
   const runs=new Set(Array.isArray(runIds)?runIds.filter(id=>typeof id==='string'):[]);
   return [...agentPages.values()].filter(p=>runs.has(p.runId)&&/^https?:\/\//i.test(p.url)).sort((a,b)=>a.openedAt-b.openedAt)
    .map(p=>({tabId:p.tabId,runId:p.runId,url:p.url,title:p.title,seen:p.seen,kept:p.kept,open:!p.closedAt&&Boolean(locate(p.tabId))}));
  },
  /** Reopen a closed page of the list in `adapter`'s window, as the person's own tab (selected). */
  reopenPage(tabId,adapter){
   const page=agentPages.get(tabId);if(!page||!/^https?:\/\//i.test(page.url))return false;
   const target=adapter&&usable(adapter)?adapter:activeAdapter();if(!target)return false;
   try{const st=target.state(),profile=profileIn(st,page.profileId);target.dispatch({type:'tab.new',url:page.url,...(profile&&!restrictedProfile(profile)?{browserProfileId:page.profileId}:{})});return true;}
   catch(error){log('reopen failed',error&&error.message);return false;}
  },
  /** The chrome's hooks (tab menu "Keep as tab", group menu "Close Acira's pages"): this window's open, unkept Acira pages, and its Acira group. */
  agentPagesIn(adapter){const out=[];for(const page of agentPages.values()){if(out.length>=48)break;if(page.closedAt||page.kept)continue;const loc=locate(page.tabId);if(loc&&loc.adapter===adapter)out.push(page.tabId);}return out;},
  agentGroupIn(adapter){try{if(!usable(adapter))return null;const st=adapter.state(),groups=agentGroups(st);const g=groups.find(x=>x.browserProfileId===st.activeBrowserProfileId)||groups[0];return g?g.id:null;}catch{return null;}},
  /** Round 101: every group of this window that holds Acira pages (one per chat): each gets "Close Acira's pages" on its own chip menu. */
  agentGroupsIn(adapter){try{if(!usable(adapter))return[];return agentGroups(adapter.state()).map(g=>g.id).slice(0,24);}catch{return[];}},
  /** The live page card's picture: one of Acira's pages or a tab a run holds, masked like every capture (secret fields blurred, a vault fill withheld), small. Null when it cannot be taken. */
  async pageCapture(tabId){
   const page=agentPages.get(tabId);
   if(!(page&&!page.closedAt)&&!claims.has(tabId))return null;
   try{
    let bytes=Buffer.from(await host.captureTab(tabId,{quality:60}));
    const nativeImage=electron.nativeImage;
    if(nativeImage&&typeof nativeImage.createFromBuffer==='function'){const image=nativeImage.createFromBuffer(bytes);if(!image.isEmpty()){const size=image.getSize();bytes=(size.width>560?image.resize({width:560,quality:'good'}):image).toJPEG(72);}}
    return 'data:image/jpeg;base64,'+bytes.toString('base64');
   }catch{return null;}
  },
  /** Extra: diagnostics for the self-check of a claimed tab. */
  isClaimed:tabId=>claims.has(tabId),
  claimRunId:tabId=>{const claim=claims.get(tabId);return claim?claim.runId:undefined;},
  claimedTabs:()=>[...claims.keys()],
  /** LABELTAB: is this web contents a tab the agent holds right now (its address events come through onTabAddress)? */
  isClaimedContents:wc=>{for(const c of claims.values()){if(c&&c.wc===wc)return true;}return false;},
  /** R101 QUITFIX Q1: true for a page the agent opened itself (owned), false for a tab the person lent to it (borrowed) or any other. */
  isAgentOpened:tabId=>agentPages.has(tabId),
  /** Agent review round 2 (RT17): the tab was created by the agent's own open tool (not a pop-up, not a page's new tab); `openedAt` ms, or undefined. */
  toolOpenedAt:tabId=>toolOpened.get(String(tabId)),
  /** RT17: the tab id of a web contents the agent's own open tool created (the person-tab watcher sees contents, not tab ids), or undefined. */
  toolOpenedTabOf:wc=>{try{for(const id of toolOpened.keys()){const loc=locate(id);if(loc&&contentsOf(loc.entry)===wc)return id;}}catch{/* unknown = not the agent's */}return undefined;},
  /** The BrowserWindow that shows this tab (null when it is gone or not exposable): notifications and "Show me" go to the window a run lives in. */
  windowOfTab:tabId=>{const loc=locate(tabId);try{return loc?loc.adapter.window():null;}catch{return null;}},
  vault:{
   list:(...args)=>vaultImpl&&vaultImpl.list?vaultImpl.list(...args):Promise.resolve([]),
   fill:(...args)=>vaultImpl&&vaultImpl.fill?vaultImpl.fill(...args):Promise.resolve(notAvailable('Saved-login filling')),
  },
  imports:{
   sources:()=>importsImpl&&importsImpl.sources?importsImpl.sources():Promise.resolve([]),
   runBrowserImport:(...args)=>importsImpl&&importsImpl.runBrowserImport?importsImpl.runBrowserImport(...args):Promise.reject(hostError('internal','Importing is not available in this build.')),
   passwordsCsv:(...args)=>importsImpl&&importsImpl.passwordsCsv?importsImpl.passwordsCsv(...args):Promise.reject(hostError('internal','Importing is not available in this build.')),
  },
  /** V's modules plug in here (agent-main wires them when their files exist). */
  setVault(impl){vaultImpl=impl;},
  /** Mail codes: the Electron session of one ordinary (not private, not secured) profile, for the trusted mail reader's hidden page. Never handed to a tool or the model. */
  profileSession(profileId){const adapter=activeAdapter();if(!adapter||typeof profileId!=='string')return null;let p;try{p=profileIn(adapter.state(),profileId);}catch{return null;}if(restrictedProfile(p)||!p.partition)return null;try{return electron.session.fromPartition(p.partition);}catch{return null;}},
  setImports(impl){importsImpl=impl;},
  dispose(){
   disposed=true;try{inertPage.close();}catch{/* gone */}
   try{passive.onContents.delete(passiveHook);passive.listeners.delete(hostNotify);}catch{/* RES19: the passive observers stay (they belong to the app, not to this host) */}
   for(const tabId of [...claims.keys()])dropClaim(tabId);
   for(const wc of [...heldDialogs.keys()])releaseHeld(wc);
   /* 14.10: the load trackers' ten listeners per tab stayed on the person's live tabs after a shut-down (nothing could close them once `known` was cleared) and held this host: more with each OFF and ON */
   for(const tr of loadTrackers.values()){tr.gone=true;for(const w of [...tr.watchers]){try{w.check();}catch{/* a waiter */}}try{tr.off();}catch{/* gone */}}loadTrackers.clear();
   if(sweeper){clearInterval(sweeper);sweeper=null;}
   if(capTimer){clearInterval(capTimer);capTimer=null;}
   if(pageTimer){clearInterval(pageTimer);pageTimer=null;}
   if(tidyTimer){clearTimeout(tidyTimer);tidyTimer=null;}
   for(const held of deferred.values())clearTimeout(held.timer);
   deferred.clear();for(const fl of followOf.values())if(fl.timer)clearTimeout(fl.timer);followOf.clear();endPending.clear();foldWanted.clear();viewers.clear();readWatch.clear();readHandlers.clear();runStateHandlers.clear();
   known.clear();windows.clear();inputHandlers.clear();closedHandlers.clear();addressHandlers.clear();navHandlers.clear();privateHandlers.clear();
   try{overlay&&overlay.dispose&&overlay.dispose();}catch{/* gone */}
   try{glow&&glow.dispose();}catch{/* gone */}
  },
  /** WP-A: the quarantine trial host (agent/quarantine-trial.cjs), or undefined when this build has none (then every quarantine case takes the existing pre-click path). */
  trial:options.trial||undefined,
  /** The shell expects the quarantine trial in this build: with it missing the core refuses every task and says so (runtime/run-manager.ts assertNotPaused). */
  quarantineRequired:options.quarantineRequired===true,
  /** R101 P3 (H4): the address the browser's safety lists made the shell cancel on this agent-held tab (once), for the tool that was heading there. */
  takeFlaggedNavigation(tabId){try{return options.trial&&options.trial.gate&&options.trial.gate.takeFlagged?options.trial.gate.takeFlagged(tabId):undefined;}catch{return undefined;}},
 };
 // WP-A: what the trial needs from this host (tab and claim lookups, the tab's request pipeline, a debugger lease). Nothing here widens what the agent may reach.
 if(options.trial){
  const tabIdOf=wc=>{for(const adapter of windows){if(!usable(adapter))continue;for(const [id,entry] of adapter.pages())if(contentsOf(entry)===wc)return id;}return null;};
  options.trial.bind({
   claimOfContents,
   contentsOfTab:tabId=>{const loc=locate(tabId);return loc?liveContentsOf(loc.entry):null;},
   tabIdOfContents:tabIdOf,
   profileIdOfTab:tabId=>{const loc=locate(tabId);return loc?loc.tab.browserProfileId:undefined;},
   leaseHealthy:tabId=>{const claim=claims.get(tabId);return Boolean(claim&&claim.keepalive&&!claim.keepalive.over);},
   getPipeline:(session,tabId)=>{
    const loc=locate(tabId);
    try{const own=loc&&loc.adapter.pipeline&&loc.adapter.pipeline(session,loc.tab.browserProfileId);if(own)return own;}catch{/* fall back to the session's own */}
    try{return require('../request-pipeline.cjs').pipelineOf(session);}catch{return undefined;}
   },
   acquireLease:(tabId,owner)=>{const loc=locate(tabId),wc=loc&&liveContentsOf(loc.entry);return wc?getPageDebugger(loc.adapter).acquire(wc,owner):null;},
   closeContents:wc=>{const id=tabIdOf(wc);if(!id)return;for(const adapter of windows){if(usable(adapter)&&adapter.pages().has(id)){adapter.dispatch({type:'tab.close',id});return;}}},
  });
 }
 return host;
}

module.exports={createBrowserHost,isPrivateHost,isPrivateUrl,restrictedProfile,MASK_CSS,startPassiveObservers};
