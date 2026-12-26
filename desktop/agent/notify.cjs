'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// OS notifications for the agent (approval waiting, run finished) and the toolbar badge state.
// Notification text is rendered by the runtime from templates (never page or model text). A click brings the panel to the front.
//
// Audit 99 (B10): what Settings > Acira > Behaviour says is read here, at the moment a notice is raised (a flipped row works at once, no restart):
//   behaviour.notifyNeedsMe  "Tell me when a task needs me"     (a wait: approval, sign-in, grant, lease)
//   behaviour.notifyFinished "Tell me when a task finishes"     (tag `finished:<runId>`)
//   behaviour.sound          "Play a sound with a notification" (an OS notification is silent unless it is on)
// `behaviour` is a synchronous getter (key -> value, e.g. `key => require('./behaviour.cjs').read(store.settings, key)`); without one every row reads as its default
// (tell me: on, sound: off). The in-browser toast (NTF-1) is the chrome's own (it reads the same rows there), so nothing here raises it.
//
// NOTIF1 (RULED 16 Dec 2026, founder: "it keeps spamming notifications randomly"): any Acira window in front = no Windows notification at all (the tab, the group and the chat list already show the state);
// at most ONE notice of ours on screen: a newer one replaces the older, notices raised within 10 s of each other become one ("3 tasks are done"), coming back to Acira clears it (focusGained).
// `focused()` says whether one of Acira's windows is in front; `now` is the clock (tests).
const MERGE_MS=10000;
const DEFAULTS = Object.freeze({'behaviour.notifyNeedsMe': true, 'behaviour.notifyFinished': true, 'behaviour.sound': false});
function createNotifier({electron,onOpen=()=>{},pushState=null,log=()=>{},behaviour=null,iconFile=null,focused=()=>false,now=Date.now}){
 const {Notification}=electron||{};
 let slot=null; // the ONE notice on screen: {notification, entries:[{kind,title,body,tag,chatId,runId,at}]}
 const supported=()=>{try{return Boolean(Notification&&Notification.isSupported());}catch{return false;}};
 const row=key=>{try{const value=typeof behaviour==='function'?behaviour(key):undefined;return typeof value==='boolean'?value:DEFAULTS[key];}catch{return DEFAULTS[key];}};
 const kindOf=tag=>typeof tag==='string'&&tag.startsWith('finished:')?'finished':'needs';
 const inFront=()=>{try{return Boolean(focused());}catch{return false;}};
 const closeSlot=()=>{const old=slot;slot=null;if(old){try{old.notification.close();}catch{/* already closed */}}};
 /** What the entries say together: one entry says itself; several say how many ("3 tasks are done", "3 things need you"). */
 const textOf=entries=>{
  if(entries.length===1)return{title:entries[0].title,body:entries[0].body};
  const n=entries.length,needs=entries.filter(e=>e.kind!=='finished').length,done=n-needs;
  if(done===n)return{title:'The agent finished',body:`${n} tasks are done`};
  if(needs===n)return{title:`${n} things need you`,body:'Open Acira to see them'};
  return{title:'Acira has news',body:`${needs} ${needs===1?'needs':'need'} you, ${done} done`};
 };
 let last={running:0,awaiting:0};
 return{
  supported,
  notify(options){
   const {title,body,tag,chatId,runId,sticky}=options||{};
   if(typeof title!=='string'||!title)return false;
   const kind=kindOf(tag);
   if(!row(kind==='finished'?'behaviour.notifyFinished':'behaviour.notifyNeedsMe'))return false; // the person asked not to be told
   const text=typeof body==='string'?body.slice(0,300):'';
   if(!supported())return false;
   if(inFront())return false; // NOTIF1: an Acira window is in front: the tab, the group and the chat list already show it
   try{
    const at=now(),shortTitle=title.slice(0,120);
    // the same text under the same tag is already on screen (the shell and the panel both announced a finished run): show it once
    if(tag&&slot&&slot.entries.some(e=>e.tag===tag&&e.title===shortTitle&&e.body===text))return true;
    // what is already on screen from the last 10 s joins this one (a newer notice with the same tag replaces its older one); a question still open (the caller says `sticky`: waits.cjs closes it when it is settled)
    // stays whatever its age, so a later "done" never wipes it from the screen (SEC-R88). A one-shot (no end event) ages out like a result (SEC-R89).
    const entries=(slot?slot.entries.filter(e=>(at-e.at<=MERGE_MS||e.sticky)&&!(tag&&e.tag===tag)):[]).concat({kind,sticky:sticky===true&&Boolean(tag),title:shortTitle,body:text,tag,chatId:typeof chatId==='string'?chatId:undefined,runId:typeof runId==='string'?runId:undefined,at});
    const said=textOf(entries);
    closeSlot(); // at most ONE notice of ours on screen: the newer one replaces the older
    const notification=new Notification({title:said.title.slice(0,120),body:said.body,silent:!row('behaviour.sound'),...(iconFile?{icon:iconFile}:{})}); // ICON: Windows toasts carry Acira's picture, not the program's own
    const mine={notification,entries};
    notification.on('click',()=>{if(slot===mine)slot=null;const target=[...mine.entries].reverse().find(e=>e.kind!=='finished')||mine.entries[mine.entries.length-1];try{onOpen({chatId:target.chatId,runId:target.runId,tag:target.tag});}catch(error){log('notification click failed',error&&error.message);}});
    notification.on('close',()=>{if(slot===mine)slot=null;});
    slot=mine;
    notification.show();
    return true;
   }catch(error){log('notification failed',error&&error.message);return false;}
  },
  /** Closes the notification with this tag (the wait it announced has been settled). When others joined it, only its own line leaves. */
  close(tag){
   if(!tag||!slot)return;
   const left=slot.entries.filter(e=>e.tag!==tag);
   if(left.length===slot.entries.length)return;
   if(left.length===0)closeSlot();else slot.entries=left;
  },
  /** NOTIF1: the person is back in Acira: nothing of ours stays on screen. */
  focusGained(){closeSlot();},
  /** Toolbar badge: how many runs work and how many wait for the person. Forwarded to the browser's `acira:agentic-state` push when the lead provides it. */
  setState(state){
   const next={running:Math.max(0,Number(state&&state.running)||0),awaiting:Math.max(0,Number(state&&state.awaiting)||0)};
   if(next.running===last.running&&next.awaiting===last.awaiting)return;
   last=next;
   try{if(typeof pushState==='function')pushState({...next});}catch(error){log('agentic-state push failed',error&&error.message);}
  },
  state:()=>({...last}),
  dispose(){closeSlot();},
 };
}
/**
 * NOTIF2: is one of Acira's windows in front? The browser's windows are BaseWindows (desktop/composition.cjs: "BaseWindow focus is not forwarded to app events"), which BrowserWindow.getFocusedWindow() never
 * returns, so the question is asked of every window of both kinds. A destroyed, hidden (a helper's) or unreadable window is not in front.
 */
function windowInFront(electron){
 try{
  for(const kind of [electron&&electron.BaseWindow,electron&&electron.BrowserWindow]){
   if(!kind||typeof kind.getAllWindows!=='function')continue;
   for(const win of kind.getAllWindows()){try{if(win&&!win.isDestroyed()&&(typeof win.isVisible!=='function'||win.isVisible())&&win.isFocused())return true;}catch{/* an unreadable window is not in front */}}
  }
 }catch{/* no windows to ask */}
 return false;
}
/**
 * NOTIF2 (RULED 16 Dec 2026): what a PANEL may ask the shell to show (channel shell.notify). The text is cleaned (control characters out, cut) and the ids checked.
 * A finished-task tag ("finished:<runId>") is refused: waits.cjs (60 s / needed you / left Acira, once per run) is the ONLY voice for finished tasks; an old panel that still announces
 * every finished run itself would put the spam back. Returns {notice} for the notifier, {invalid:true} (no title) or {refused:'finished'}.
 */
function panelNotice(payload){
 const p=payload&&typeof payload==='object'?payload:null;
 const text=(value,max)=>typeof value==='string'?Array.from(value,ch=>{const c=ch.charCodeAt(0);return c<32||c===127?' ':ch;}).join('').trim().slice(0,max):'';
 const ident=value=>typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,80}$/.test(value)?value:undefined;
 const title=p?text(p.title,120):'';
 if(!title)return{invalid:true};
 const tag=ident(p.tag);
 if(typeof p.tag==='string'&&p.tag.trim().toLowerCase().startsWith('finished:'))return{refused:'finished'};
 return{notice:{title,body:text(p.body,300),tag,chatId:ident(p.chatId),runId:ident(p.runId)}};
}
module.exports={createNotifier,windowInFront,panelNotice};
