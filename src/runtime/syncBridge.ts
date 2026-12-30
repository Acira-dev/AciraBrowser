import {applyCustomizePlan,applyFavoriteIconsPlan,applyFavoritesPlan,readCustomizeItems,readFavoriteIconItems,readFavoritesItems,type SyncItem,type SyncPlan} from '../ui/syncPrefs';

/* Sync, round 4 (S2): the interface's half of the renderer bridge (main's half is desktop/sync/renderer-bridge.cjs). Favorites and Customize layouts live in this page's own storage, so when the sync engine needs them, main
   sends a browser event, {type:'sync-bridge', id, op:'read'|'apply', kind:'favorites'|'favorite-icons'|'customize', profileId, value?}, and this module answers over the feedback request the interface already uses,
   {type:'sync.bridge-answer', profileId, id, ok, value?}. It uses the two channels that exist (subscribeBrowser, feedback) and adds none. It only ever answers an event main sent; it asks main for nothing and sends
   nothing of its own accord, so with sync off (main never asks) it is silent. Installed once by the window's own interface view (main.tsx), never by a popup layer. No value is logged. */

const KINDS={favorites:{read:readFavoritesItems,apply:applyFavoritesPlan},'favorite-icons':{read:readFavoriteIconItems,apply:applyFavoriteIconsPlan},customize:{read:readCustomizeItems,apply:applyCustomizePlan}} as const;
type Kind=keyof typeof KINDS;
const isKind=(value:unknown):value is Kind=>typeof value==='string'&&Object.hasOwn(KINDS,value);
export interface BridgeEvent{type:'sync-bridge';id:string;op:'read'|'apply';kind:Kind;profileId:string;value?:unknown}
export interface BridgeAnswer{ok:boolean;value?:unknown}

const isRecord=(value:unknown):value is Record<string,unknown>=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const ids=(value:unknown):string[]=>Array.isArray(value)?value.filter((entry):entry is string=>typeof entry==='string'):[];
const ID=/^[a-f0-9]{32}$/;

/** Is this event one main sent to the bridge, in the shape main sends it? Anything else is not answered at all. */
export function readBridgeEvent(raw:unknown):BridgeEvent|null{
 if(!isRecord(raw)||raw.type!=='sync-bridge')return null;
 if(typeof raw.id!=='string'||!ID.test(raw.id)||(raw.op!=='read'&&raw.op!=='apply')||!isKind(raw.kind)||typeof raw.profileId!=='string'||!raw.profileId)return null;
 return {type:'sync-bridge',id:raw.id,op:raw.op,kind:raw.kind,profileId:raw.profileId,...(raw.value!==undefined?{value:raw.value}:{})};
}

/** The plan main sends with an apply: the whole merged list, the ids to write, the ids to take away. */
function readPlan(value:unknown):SyncPlan|null{
 if(!isRecord(value)||!Array.isArray(value.items))return null;
 const items=value.items.filter((item):item is SyncItem=>isRecord(item)&&typeof item.id==='string');
 return {items,changed:ids(value.changed),remove:ids(value.remove)};
}

/** What the interface answers to one ask. Never throws: a failure is `ok: false`, which main reads as "waiting". */
export function answerBridge(event:BridgeEvent):BridgeAnswer{
 try{
  if(event.op==='read')return {ok:true,value:KINDS[event.kind].read(event.profileId)};
  const plan=readPlan(event.value);
  if(!plan)return {ok:false};
  return {ok:true,value:{skipped:KINDS[event.kind].apply(event.profileId,plan)}};
 }catch{return {ok:false};}
}

interface Bridge{feedback?:(request:unknown)=>Promise<unknown>;subscribeBrowser?:(listener:(event:unknown)=>void)=>()=>void}
const bridge=():Bridge|undefined=>(typeof window==='undefined'?undefined:(window as unknown as {acira?:Bridge}).acira);

/** Starts answering main's asks. Returns the function that stops. Without the desktop bridge (a browser preview) nothing is installed. */
export function installSyncBridge():()=>void{
 const api=bridge();
 if(!api?.subscribeBrowser||!api.feedback)return()=>{};
 try{
  return api.subscribeBrowser(raw=>{
   const event=readBridgeEvent(raw);if(!event)return;
   const answer=answerBridge(event);
   void Promise.resolve(api.feedback?.({type:'sync.bridge-answer',profileId:event.profileId,id:event.id,ok:answer.ok,...(answer.ok?{value:answer.value}:{})})).catch(()=>{});
  });
 }catch{return()=>{};}
}
