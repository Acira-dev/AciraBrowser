'use strict';
// Per-window glue: turns the browser's own knowledge (which tab a message came from, that tab's committed URL, its bounds) into
// the plain facts the page bridge needs, owns the native prompt frame, and registers the page script on profile sessions.
// Nothing in a message from a page is trusted for identity: tab, profile and origin all come from here.
const path=require('node:path');
const {createPageBridge,CHANNELS}=require('./page-bridge.cjs');
const {createPromptFrame}=require('./prompt-frame.cjs');
const PRELOAD=path.join(__dirname,'page-preload.cjs');
const attached=new WeakSet();
const AGENT_GATE=Symbol.for('acira.agent-egress-gate-v1');// the agent shell's deny-and-record hooks (agent/quarantine-trial.cjs); absent while no agent runs

/**
 * Where the address field is, in window DIPs: read from Acira's own interface (a constant script, never page content). The interface may
 * be scaled, so CSS pixels are multiplied by its factor. null when the field isn't on screen (focus mode, hidden toolbar).
 */
const ADDRESS_SCRIPT="(()=>{const e=document.querySelector('.address-field');if(!e)return null;const b=e.getBoundingClientRect();return b.width>0&&b.height>0?{x:b.left,y:b.top,width:b.width,height:b.height}:null;})()";
async function readAddressRect({contents,scale=1}){
 if(!contents||contents.isDestroyed())return null;
 const r=await contents.executeJavaScript(ADDRESS_SCRIPT);
 if(!r||![r.x,r.y,r.width,r.height].every(n=>typeof n==='number'&&Number.isFinite(n)))return null;
 const f=scale>0?scale:1;return {x:r.x*f,y:r.y*f,width:r.width*f,height:r.height*f};
}

/**
 * Which frames may use the saved-login list at all (14.9): an https frame directly inside the page, whose engine origin is the origin of its address (a sandboxed frame has no
 * origin of its own: refused), inside a top page that is http or https (never Acira's own pages, files or extension pages), and not of the page's own origin. Blank, srcdoc, data and blob frames have no https address.
 * Facts come from the engine's own records of the frame (WebFrameMain), never from a message. Asked again when a choice is made.
 */
function frameEligible({frame,main}){
 try{
  if(!frame||!main||frame===main||frame.parent!==main)return false;
  if(frame.detached||frame.isDestroyed?.())return false;
  const url=new URL(frame.url);if(url.protocol!=='https:'||url.username||url.password)return false;
  if(frame.origin!==url.origin)return false;
  const top=new URL(main.url);
  // A frame of the page's own origin is left as it always was (not served): another preload of the page runs in such a frame's window and the list was not shown reliably there; the tester's case is a frame of ANOTHER site.
  if(frame.origin===top.origin)return false;
  return top.protocol==='http:'||top.protocol==='https:';
 }catch{return false;}
}
/** Where a frame's content box is in the page (the page around it answers by the engine's frame identity; see page-preload.cjs 'acira:pw-frame-box'): a promise of the box, or null. */
/** While a saved-login list is up (or being placed): a press or wheel turn that reaches the tab's page or the interface closes it, and so does the page leaving its
 *  document or its renderer stopping (14.10: after a reload, Back or a typed address the list stayed at the old field's place over the next page, whose own presses could
 *  not close it). A same-document change (a hash, pushState) keeps it, as the page is the same. Returns the stop function. */
function watchListOwner({page,chrome,onPress}){
 const targets=[];for(const wc of [page,chrome])if(wc&&!wc.isDestroyed()&&!targets.includes(wc))targets.push(wc);
 const handler=(_event,mouse)=>{if(mouse&&(mouse.type==='mouseDown'||mouse.type==='mouseWheel'))onPress();};
 const left=(event,_url,inPlace,isMainFrame)=>{if((event?.isMainFrame??isMainFrame)&&!(event?.isSameDocument??inPlace))onPress();},gone=()=>onPress();
 for(const wc of targets)try{wc.on('before-mouse-event',handler);}catch{}
 const own=page&&targets.includes(page)?page:null;
 if(own)try{own.on('did-start-navigation',left);own.on('render-process-gone',gone);}catch{}
 return()=>{for(const wc of targets)try{if(!wc.isDestroyed())wc.off('before-mouse-event',handler);}catch{}if(own)try{if(!own.isDestroyed()){own.off('did-start-navigation',left);own.off('render-process-gone',gone);}}catch{}};
}
function createFrameBoxes({setTimeoutFn=setTimeout,clearTimeoutFn=clearTimeout,waitMs=1500}={}){
 const waiting=new Map();let next=1;
 const num=n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<1e6;
 const okBox=box=>box&&typeof box==='object'&&['x','y','width','height'].every(key=>num(box[key]))&&box.clip&&['x','y','width','height'].every(key=>num(box.clip[key]));
 return {
  ask(contents,frame){
   return new Promise(resolve=>{
    try{
     if(!contents||contents.isDestroyed()||!frame)return resolve(null);
     // The frame is named by its place among the page's own child frames in the ENGINE's frame tree (a frame of another site has its own process, so its routing id means
     // nothing to the page around it); the page maps that place to the <iframe> element through window.frames, and refuses when the counts differ.
     const children=contents.mainFrame.frames,index=children.findIndex(child=>child===frame||(child.processId===frame.processId&&child.routingId===frame.routingId));
     if(index<0)return resolve(null);
     const id=next++,timer=setTimeoutFn(()=>{waiting.delete(id);resolve(null);},waitMs);
     waiting.set(id,{contents,resolve:box=>{clearTimeoutFn(timer);resolve(box);}});
     contents.mainFrame.send('acira:pw-frame-box',{id,index,count:children.length});
    }catch{resolve(null);}
   });
  },
  /** The page's answer: only from that tab's own main frame. */
  answer(event,payload){
   try{
    const entry=payload&&waiting.get(payload.id);
    if(!entry||event.sender!==entry.contents||event.senderFrame!==entry.contents.mainFrame)return;
    waiting.delete(payload.id);entry.resolve(okBox(payload.box)?{x:payload.box.x,y:payload.box.y,width:payload.box.width,height:payload.box.height,clip:{...payload.box.clip}}:null);
   }catch{}
  },
 };
}

function createWindowPasswords({service,WebContentsView,getWindow,getState,pages,pageOwner,viewBounds,dispatch,isDark,reducedMotion,privateMode,agentOn=()=>require('../agent-gate.cjs').on(),chromeContents=()=>null,uiScale=()=>1,filled=()=>{},ask=null}){
 const boxes=createFrameBoxes();
 let bridge=null,frame=null,profileId=getState()?.activeBrowserProfileId??null;
 function ensure(){
  if(bridge)return bridge;
  frame=createPromptFrame({WebContentsView,getWindow,
   boundsOf:viewBounds,
   zoomOf:tabId=>{try{return pages.get(tabId)?.view.webContents.getZoomFactor()||1;}catch{return 1;}},
   onChoose:index=>bridge.choose(index),onAction:name=>bridge.action(name),onDismiss:()=>bridge.hide(),
   isDark,reducedMotion,anchorOf:()=>readAddressRect({contents:chromeContents(),scale:uiScale()}),
   /* Beta 14 AK: the Save / Update password prompt is the interface's frosted glass (the site prompt's question); this window's view keeps the suggestion list */
   ask,contentsOf:tabId=>{try{return pages.get(tabId)?.view.webContents||null;}catch{return null;}}});
  bridge=createPageBridge({
   service:service(),
   ownerOf:event=>{
    const wc=event.sender,from=event.senderFrame;if(!wc||wc.isDestroyed()||!from)return null;
    // The page itself, or a frame directly inside it (Apple's sign-in on icloud.com). A frame is judged by ITS address, never by the page around it; deeper frames are ignored.
    const inFrame=from!==wc.mainFrame;if(inFrame&&!frameEligible({frame:from,main:wc.mainFrame}))return null;
    const id=pageOwner(pages,wc),state=getState(),tab=state.tabs.find(t=>t.id===id);
    if(!tab||tab.contentKind!=='web')return null;
    return {tabId:tab.id,profileId:tab.browserProfileId,private:privateMode||Boolean(tab.privacy),url:from.url,active:state.activeTabId===tab.id,...(inFrame?{frame:from}:{})};
   },
   ui:frame,
   page:{
    send:(tabId,channel,payload)=>{try{const wc=pages.get(tabId)?.view.webContents;if(wc&&!wc.isDestroyed())wc.mainFrame.send(channel,payload);}catch{}},
    sendFrame:(frame,channel,payload)=>{try{if(frame&&!frame.isDestroyed?.()&&!frame.detached)frame.send(channel,payload);}catch{}},
    frameBox:(tabId,frame)=>boxes.ask(pages.get(tabId)?.view.webContents,frame),
    /** Presses (mouse down) and wheel turns that reach the tab's page or the interface while a list is up; the list's own view is neither. Returns the stop function. */
    watchPresses:(tabId,onPress)=>watchListOwner({page:pages.get(tabId)?.view.webContents,chrome:chromeContents(),onPress}),
    frameOk:(tabId,frame)=>{try{const wc=pages.get(tabId)?.view.webContents;return Boolean(wc)&&!wc.isDestroyed()&&frameEligible({frame,main:wc.mainFrame});}catch{return false;}},// the tab's CURRENT main frame
    url:tabId=>{try{return pages.get(tabId)?.view.webContents.getURL()||'';}catch{return '';}},
    focus:tabId=>{try{pages.get(tabId)?.view.webContents.focus();}catch{}},
   },
   /* R101 W-GAPS-A: the browser's saved-login list belongs to the person; a tab an agent run holds (or a popup of one) never gets it (agent/quarantine-trial.cjs gate.holdsContents, the same gate the permission engine asks) */
   agentHolds:tabId=>{try{const wc=pages.get(tabId)?.view.webContents;if(!wc||wc.isDestroyed())return false;return globalThis[AGENT_GATE]?.holdsContents?.(wc)===true;}catch{return false;}},
   notify:text=>dispatch({type:'toast',text}),
   /* Acira Agentic MVP: Save on a locked vault opens it with the OS check (the same unlock as Settings › Passwords), then saves */
   unlock:async profileId=>{try{const out=await service().handle({type:'passwords.unlock'},{profileId,privateMode,window:getWindow()});return out?.passwords?.unlocked===true;}catch{return false;}},
   filled,
  });
  return bridge;
 }
 return {
  channels:[...CHANNELS,'acira:pw-frame-box'],
  message:(channel,event,payload)=>{if(privateMode)return;if(channel==='acira:pw-frame-box')return boxes.answer(event,payload);ensure().message(channel,event,payload);},
  onState:state=>{if(privateMode)return;if(profileId&&profileId!==state.activeBrowserProfileId&&agentOn())void service().lock?.();profileId=state.activeBrowserProfileId;bridge?.onState(state);},
  relayout:()=>{frame?.relayout();},
  /** Registers the page script on a profile's session once (private windows never get it). */
  attachSession:session=>{
   if(privateMode||!session||attached.has(session))return;attached.add(session);
   try{session.registerPreloadScript({type:'frame',id:'acira-passwords',filePath:PRELOAD});}catch{attached.delete(session);}
  },
  dispose:()=>{bridge?.dispose?.();frame?.dispose();bridge=null;frame=null;},
 };
}
module.exports={createWindowPasswords,readAddressRect,frameEligible,createFrameBoxes,watchListOwner};
