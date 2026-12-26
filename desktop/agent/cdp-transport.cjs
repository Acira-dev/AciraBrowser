'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// CdpTransport (contracts.ts) over a page-debugger.cjs lease, with the spike-verified background-tab claim recipe (.scratch/council/30-spikes.md §2.3):
//   acquire lease 'acira-agent' (null => page_busy) -> Emulation.setFocusEmulationEnabled{true} FIRST -> Page.setWebLifecycleState{active} ->
//   clear leftover device-metrics override -> enable Page/DOM/Accessibility/Runtime -> Target.setAutoAttach{flatten} -> self-check (visible + rAF within 500 ms).
// Never setBackgroundThrottling(false). Emulation.setDeviceMetricsOverride is used for ONE thing only (see the viewport guard below): a tab whose real view has collapsed to a
// few pixels (the browser window is minimised: the window then has no client area, and a page laid out in it has no size, so nothing can be found, hit or typed into).
//
// The claim is REF-COUNTED PER PAGE. Several transports may be open on one page at once (the agent's 'acira-agent', a short 'acira-vault' lease for a
// fill, ...) and they share one debugger session, so focus emulation and auto-attach are session-wide: the first transport applies the claim, every
// other transport just takes its own lease, and only the LAST transport to release undoes auto-attach and focus emulation. A transport that tries to
// switch either off while others are open (the page session of agent-core does that when it tears a tab down) is answered with an empty result.
// Events: one lease listener ('message') routes every CDP event to the handlers registered with on(); handlers get (params, sessionId), '' for the page.
// Epoch: starts at 1 and increments when the debugger session under the lease ends; the next send() takes a fresh lease and re-applies the claim.

const CLAIM_DOMAINS=['Page','DOM','Accessibility','Runtime'];
const AUTO_ATTACH={autoAttach:true,waitForDebuggerOnStart:false,flatten:true};
const SELF_CHECK_MS=500;
const CLAIM_COMMAND_MS=15000; // one claim command (core's own per-command deadline after the claim is 8-20 s)
// MINWIN viewport guard: a view smaller than this is 'collapsed'. A page in it is given the size it had (or the window's restored size) for as long as the agent holds it, and ONLY then.
const MIN_VIEW_W=120,MIN_VIEW_H=80,DEFAULT_VIEW={width:1280,height:720},VIEW_WATCH_MS=500;

function withTimeout(promise,ms,label){
 let timer;
 const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error(label+' did not answer within '+ms+' ms'),{code:'timeout'})),ms);timer.unref?.();});
 return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));
}

/** The claim steps, in the order the spike verified. `lease.sendCommand` is the page-debugger lease. */
async function applyClaim(lease){
 // R101 DEMO-E: each claim command is bounded. A page whose renderer is stuck behind a crashed network service never answers a debugger command, and acquireCdp (awaited by core with no limit of its own) then hung for 12 minutes.
 const send=(method,params)=>withTimeout(lease.sendCommand(method,params),CLAIM_COMMAND_MS,method);
 await send('Emulation.setFocusEmulationEnabled',{enabled:true});          // before anything else: hidden tabs hang input/rAF without it
 await send('Page.setWebLifecycleState',{state:'active'}).catch(()=>{});   // a tab that tab-sleep froze
 await send('Emulation.clearDeviceMetricsOverride').catch(()=>{});          // an override outlives the lease and can resize a user's tab
 for(const domain of CLAIM_DOMAINS)await send(domain+'.enable');
 await send('Target.setAutoAttach',AUTO_ATTACH);                            // cross-origin iframes (OOPIF) get their own flattened session
}

/** visibilityState must be 'visible' and one animation frame must arrive within 500 ms. */
async function selfCheck(lease,ms=SELF_CHECK_MS){
 const expression='new Promise(resolve=>{const v=document.visibilityState,s=performance.now();requestAnimationFrame(()=>resolve({v,d:Math.round(performance.now()-s)}));})';
 try{
  const result=await withTimeout(lease.sendCommand('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true}),ms,'Self-check');
  const value=result&&result.result&&result.result.value;
  const visible=Boolean(value)&&value.v==='visible',rafMs=value&&typeof value.d==='number'?value.d:null;
  return{visible,rafMs,ok:visible&&rafMs!==null};
 }catch{return{visible:false,rafMs:null,ok:false};}
}

async function undoClaim(lease,{viewOverride=false}={}){
 const send=(method,params)=>withTimeout(lease.sendCommand(method,params),1500,method).catch(()=>{});
 await send('Target.setAutoAttach',{autoAttach:false,waitForDebuggerOnStart:false,flatten:true});
 if(viewOverride)await send('Emulation.clearDeviceMetricsOverride');       // the size given to a collapsed view goes with the lease
 await send('Emulation.setFocusEmulationEnabled',{enabled:false});
}

/** What an observe-only lease must never do: act on the page, change how it renders, or change the shared claim. */
const pageLife=require('./page-life.cjs');
const ACTING=/^(Input\.|Emulation\.|Page\.(navigate|reload|setWebLifecycleState|stopLoading|handleJavaScriptDialog|goToNavigationHistoryEntry|bringToFront|close)|Target\.(setAutoAttach|closeTarget|activateTarget|createTarget|setDiscoverTargets)|Browser\.|DOM\.setFileInputFiles|Network\.(emulate|setExtraHTTPHeaders|setUserAgent|setBlockedURLs|setCookie|deleteCookies|clearBrowser)|Fetch\.|Security\.|Debugger\.|Overlay\.)/;

/** Per-page state shared by every transport on that page. */
const sharedByPage=new WeakMap();
function sharedFor(wc){
 let state=sharedByPage.get(wc);
 if(!state){state={refs:0,applied:false,applying:null,health:{visible:false,rafMs:null,ok:false},children:new Map(),emitters:new Set()};sharedByPage.set(wc,state);}
 return state;
}

/**
 * Opens a transport for one page. Resolves null when the debugger is not ours to take (page gone or a foreign debugger: page_busy).
 * options: {wc, pageDebugger, tabId, owner='acira-agent', observeOnly=false, onLost(tabId), onAgentInput(tabId, method, params, sessionId), log(...),
 * viewSize() -> {width,height} the page view's real size (omitted: no viewport guard), fallbackViewSize() -> the size for a view that collapsed before it was ever seen at a real size}
 * observeOnly (teach-by-showing: the person is using the tab): the lease only enables Page and Runtime. It never applies, counts in or undoes the agent claim (no focus
 * emulation, no lifecycle override, no auto-attach), and it refuses every call that would act on the page (Input.*, Emulation.*, navigation, Target changes).
 * The returned object is a contracts.CdpTransport plus `health()` (the claim self-check result), `lost()` and `owner`.
 */
async function openTransport(options){
 const {wc,pageDebugger,tabId,owner='acira-agent',observeOnly=false,settleMs,onLost=()=>{},onAgentInput=()=>{},onAgentWork=()=>{},log=()=>{},dialogs=null,viewSize=null,fallbackViewSize=null}=options;
 const life=settleMs===undefined?{}:{settleMs};
 const shared=sharedFor(wc);
 const state={lease:null,epoch:1,lost:false,released:false,counted:false,children:null,listeners:new Set(),reclaiming:null,viewTimer:null};

 function deliver(entry,params,sessionId){
  if(entry.event==='Target.attachedToTarget'){const id=params&&params.sessionId;if(id){if(entry.seen.has(id))return;entry.seen.add(id);}}
  try{entry.handler(params,sessionId||'');}catch(error){log('cdp handler failed',entry.event,error&&error.message);}
 }
 function onMessage(_event,method,params,sessionId){
  if(state.released)return;
  if(method==='Target.attachedToTarget'&&params&&params.sessionId)shared.children.set(params.sessionId,params);
  else if(method==='Target.detachedFromTarget'&&params&&params.sessionId){shared.children.delete(params.sessionId);for(const entry of state.listeners)entry.seen.delete(params.sessionId);}
  for(const entry of [...state.listeners])if(entry.event===method)deliver(entry,params,sessionId);
 }
 // The browser's own page events (a JS dialog it holds for the agent, see browser-services/js-dialogs.cjs) reach this transport's subscribers like the debugger's:
 // emitPageEvent(wc, method, params) below. Removed again when the transport is released.
 const emitter=(method,params)=>onMessage(null,method,params,'');
 shared.emitters.add(emitter);
 function handleLost(){
  if(state.released||state.lost)return;
  state.lost=true;state.epoch++;
  shared.applied=false;shared.children.clear(); // the session ended: emulation and auto-attach went with it
  shared.viewOverride=null;stopViewWatch();
  try{state.lease&&state.lease.removeListener('message',onMessage);}catch{/* gone */}
  for(const entry of [...state.listeners])if(entry.event==='Inspector.detached')deliver(entry,{reason:'target_closed'},'');
  try{onLost(tabId);}catch{/* a caller's handler */}
 }
 /** MINWIN: the page view's real size, or null when it cannot be told (then nothing is done). */
 function readView(){
  if(typeof viewSize!=='function')return null;
  try{const size=viewSize();return size&&Number.isFinite(size.width)&&Number.isFinite(size.height)?size:null;}catch{return null;}
 }
 function stopViewWatch(){if(state.viewTimer){clearInterval(state.viewTimer);state.viewTimer=null;}}
 /** While a collapsed view is held at a made-up size, the window coming back (restore, show) gives the page its real size again: the made-up size is taken off at once, not at the next command. */
 function startViewWatch(){
  if(state.viewTimer||state.released)return;
  state.viewTimer=setInterval(()=>{if(state.released||!shared.viewOverride){stopViewWatch();return;}void guardViewport();},VIEW_WATCH_MS);
  state.viewTimer.unref?.();
 }
 async function setViewOverride(size){
  shared.viewOverride={width:size.width,height:size.height};
  try{await state.lease.sendCommand('Emulation.setDeviceMetricsOverride',{width:size.width,height:size.height,deviceScaleFactor:0,mobile:false});}
  catch(error){shared.viewOverride=null;throw error;}
 }
 async function clearViewOverride(){
  shared.viewOverride=null;
  try{await state.lease.sendCommand('Emulation.clearDeviceMetricsOverride');}catch{/* the session ended: the override went with it */}
 }
 /**
  * The viewport guard. A tab the agent holds whose view has collapsed (the window is minimised: Windows gives the window no client area, the browser then lays the page view out at 1x1)
  * has no layout size, so the agent could neither find, hit nor type into anything. For as long as the view is collapsed the page gets the size it last had (or the restored window's);
  * the moment the view has a real size again, or the claim ends, the override is taken off. A view that never collapsed is never touched.
  */
 async function guardViewport(){
  if(observeOnly||state.released||typeof viewSize!=='function')return;
  if(shared.viewBusy){await shared.viewBusy;}
  const size=readView();
  if(!size)return;
  const collapsed=size.width<MIN_VIEW_W||size.height<MIN_VIEW_H;
  if(!collapsed){
   shared.goodView={width:Math.round(size.width),height:Math.round(size.height)};
   if(shared.viewOverride&&state.lease){shared.viewBusy=clearViewOverride().finally(()=>{shared.viewBusy=null;});await shared.viewBusy;}
   return;
  }
  if(shared.viewOverride){startViewWatch();return;}
  if(!state.lease)return;
  let want=shared.goodView;
  if(!want&&typeof fallbackViewSize==='function'){try{want=fallbackViewSize();}catch{want=null;}}
  if(!want||!(want.width>=MIN_VIEW_W)||!(want.height>=MIN_VIEW_H))want=DEFAULT_VIEW;
  shared.viewBusy=setViewOverride({width:Math.round(want.width),height:Math.round(want.height)}).finally(()=>{shared.viewBusy=null;});
  try{await shared.viewBusy;startViewWatch();log('viewport guard: view collapsed, page held at',tabId,want.width+'x'+want.height);}
  catch(error){log('viewport guard failed',tabId,error&&error.message);}
 }
 /** Applies the claim once for everyone: a second caller waits for the first and then finds it applied. */
 async function ensureClaim(lease){
  if(shared.applied)return;
  if(!shared.applying){
   shared.applying=(async()=>{
    await applyClaim(lease);
    let health=await selfCheck(lease);
    if(!health.ok){await lease.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true}).catch(()=>{});health=await selfCheck(lease);}
    shared.health=health;shared.applied=true;
    if(!health.ok)log('claim self-check failed',tabId,JSON.stringify(health));
   })().finally(()=>{shared.applying=null;});
  }
  await shared.applying;
 }
 async function attach(first){
  if(pageLife.isGoing(wc,life))return false; // never attach to a page that is being closed
  const lease=pageDebugger.acquire(wc,owner);
  if(!lease)return false;
  lease.onDetach(handleLost);
  lease.on('message',onMessage);
  try{
   if(observeOnly){await lease.sendCommand('Page.enable');await lease.sendCommand('Runtime.enable');}
   else await ensureClaim(lease);
  }catch(error){
   try{lease.removeListener('message',onMessage);}catch{/* gone */}
   try{lease.release();}catch{/* gone */}
   throw error;
  }
  state.lease=lease;state.lost=false;
  if(first&&!observeOnly&&!state.counted){shared.refs++;state.counted=true;}
  if(!observeOnly)await guardViewport();
  return true;
 }
 function closedError(){return Object.assign(new Error('The debugger session ended: the tab was closed.'),{code:'tab_closed'});}
 /**
  * Takes the session again after it ended. NEVER on a page that is going away: a closing page is destroyed a moment after its session ends, and attaching to it (or sending it the
  * claim) crashes the browser. So: wait while the page is still "closing"; if it was destroyed the tab is gone (error), if it outlived the settle window it is alive and is claimed again.
  */
 function reclaim(){
  if(!state.reclaiming){
   state.reclaiming=(async()=>{
    if(await pageLife.settle(wc,life))throw closedError();
    const ok=await attach(false);
    if(!ok)throw new Error('debugger is not attached');
   })().finally(()=>{state.reclaiming=null;});
  }
  return state.reclaiming;
 }

 if(!await attach(true))return null;

 return{
  owner,
  async send(method,params,sessionId){
   if(state.released)throw new Error('The debugger session ended.');
   if(observeOnly&&(typeof method!=='string'||ACTING.test(method)))throw Object.assign(new Error('An observe-only lease cannot call '+method+'.'),{code:'observe_only'});
   // Undoing the claim on a session that already ended has nothing to undo, and must not re-attach a debugger just to switch emulation off (a page that was closed under the run).
   if(state.lost&&!sessionId&&((method==='Emulation.setFocusEmulationEnabled'&&params&&params.enabled===false)||(method==='Target.setAutoAttach'&&params&&params.autoAttach===false)))return{};
   if(state.lost)await reclaim();
   // Switching the session-wide claim off while another transport still works on this page would break that one (OOPIF sessions, hidden-tab input).
   if(shared.refs>1&&!sessionId&&((method==='Emulation.setFocusEmulationEnabled'&&params&&params.enabled===false)||(method==='Target.setAutoAttach'&&params&&params.autoAttach===false)))return{};
   // R101 P3: a navigation the agent starts from the page's own document (core cdp/navigation.ts AGENT_NAVIGATION_MARK) is the agent's own action too, so the page-navigation gate does not judge it again as a page navigating by itself
   if(typeof method==='string'&&(method.startsWith('Input.')||(method==='Runtime.evaluate'&&params&&typeof params.expression==='string'&&params.expression.startsWith('/*acira:agent-navigation*/'))))onAgentInput(tabId,method,params,sessionId); // the host notes the agent's own input (and the glow's cursor follows its mouse)
   // WORK2: the agent works on this page with ANY real command (a navigation, a read of the page, a screenshot), not only with input: the host shows its glow and pill from the first one (a borrowed tab used to wait for a click, so a page the agent only read or navigated never glowed)
   if(!observeOnly&&!sessionId&&typeof method==='string'&&!/^(Emulation\.|Target\.|Inspector\.)/.test(method)&&!/\.(enable|disable)$/.test(method)){try{onAgentWork(tabId,method);}catch{/* decoration */}}
   // A dialog the browser holds for the agent (its in-page card is bypassed, the page waits for this answer) is answered here, not by Chromium (which has no dialog showing).
   if(method==='Page.handleJavaScriptDialog'&&!sessionId&&dialogs&&dialogs.answer(wc,params))return{};
   if(!observeOnly&&!sessionId&&typeof method==='string'&&!/^(Emulation\.|Target\.|Inspector\.)/.test(method))await guardViewport();
   return state.lease.sendCommand(method,params,sessionId);
  },
  on(event,handler){
   if(typeof handler!=='function')throw new Error('A handler is required');
   const entry={event,handler,seen:new Set()};
   state.listeners.add(entry);
   // Frames that attached before this subscription (during the claim, or for an earlier transport) are replayed once; a later re-announcement is deduplicated.
   if(event==='Target.attachedToTarget')for(const params of [...shared.children.values()])queueMicrotask(()=>{if(state.listeners.has(entry))deliver(entry,params,'');});
   return()=>{state.listeners.delete(entry);};
  },
  epoch:()=>state.epoch,
  release(){
   if(state.released)return;
   state.released=true;
   shared.emitters.delete(emitter);
   const lease=state.lease;state.listeners.clear();
   const last=state.counted&&--shared.refs<=0;
   state.counted=false;
   stopViewWatch();
   const viewOverride=Boolean(shared.viewOverride);
   if(last){shared.refs=0;shared.applied=false;shared.children.clear();shared.viewOverride=null;}
   if(!lease)return;
   if(lease.over){try{lease.removeListener('message',onMessage);}catch{/* gone */}return;}
   void(async()=>{
    try{if(last)await undoClaim(lease,{viewOverride});} // only the last transport on the page switches the shared claim off
    finally{try{lease.removeListener('message',onMessage);}catch{/* gone */}try{lease.release();}catch{/* gone */}}
   })();
  },
  /** {visible, rafMs, ok} from the claim self-check. ok=false means input may hang: the caller (run manager) can foreground the tab. */
  health:()=>({...shared.health}),
  lost:()=>state.lost,
 };
}

/** Delivers a page event the browser itself raised to every transport open on this page. False when nobody listens. */
function emitPageEvent(wc,method,params){
 const shared=sharedByPage.get(wc);
 if(!shared||shared.emitters.size===0)return false;
 for(const emit of [...shared.emitters]){try{emit(method,params);}catch{/* a subscriber */}}
 return true;
}

module.exports={emitPageEvent,openTransport,applyClaim,selfCheck,undoClaim,withTimeout,CLAIM_DOMAINS,AUTO_ATTACH};
