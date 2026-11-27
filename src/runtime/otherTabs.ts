import {useEffect,useState,useSyncExternalStore} from 'react';

/* Tabs on your other computers (round 4, S2; plan 5.4). Each computer uploads only its own list of open tabs (desktop/sync/sections/tabs.cjs); this is the interface's read-only side of it: ask main for the other
   computers' lists (`sync.other-tabs`, over the feedback request the sync page already uses), keep them for the page that shows them, and the person's one switch for the tab viewer. Nothing here opens, closes or changes
   a tab by itself: a list row is opened only by a click, as a new tab on this computer (the page that draws the row does it). While the engine is off, or the kind is off or not built, main answers an empty list, nothing is drawn
   and nothing is asked again until something changes. The lists are untrusted (they come from another computer): only web addresses are kept, and every text is cut. No tab is logged. */

export type OtherPlatform='darwin'|'win32'|'linux';
export interface OtherTab{title:string;url:string;workspace:string;pinned:boolean}
export interface OtherComputer{part:string;name:string;platform:OtherPlatform;/** When that computer last uploaded (ms), 0 when the server did not say. */updatedAt:number;tabs:OtherTab[]}
export const MAX_OTHER_TABS=500;

const isRecord=(value:unknown):value is Record<string,unknown>=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const clip=(value:unknown,max:number)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
/** An http(s) address without a sign-in in it, or null. */
export function webAddress(value:unknown):string|null{
 if(typeof value!=='string'||!value||value.length>4096)return null;
 try{const url=new URL(value);return (url.protocol==='http:'||url.protocol==='https:')&&url.hostname&&!url.username&&!url.password?url.href:null;}catch{return null;}
}

/** Reads main's answer into rows the page can draw; anything that is not a plain list of computers with web-address tabs reads as nothing. */
export function readOtherComputers(raw:unknown):OtherComputer[]{
 if(!Array.isArray(raw))return [];
 const out:OtherComputer[]=[];
 for(const entry of raw.slice(0,20)){
  if(!isRecord(entry)||!Array.isArray(entry.tabs))continue;
  const tabs:OtherTab[]=[];
  for(const item of entry.tabs){
   if(tabs.length>=MAX_OTHER_TABS)break;
   if(!isRecord(item))continue;
   const url=webAddress(item.url);if(!url)continue;
   tabs.push({title:clip(item.title,200)||url,url,workspace:clip(item.workspace,60),pinned:item.pinned===true});
  }
  if(!tabs.length)continue;
  out.push({part:clip(entry.part,80),name:clip(entry.name,60),platform:entry.platform==='darwin'||entry.platform==='win32'?entry.platform:'linux',updatedAt:typeof entry.updatedAt==='number'&&Number.isFinite(entry.updatedAt)&&entry.updatedAt>0?entry.updatedAt:0,tabs});
 }
 return out;
}

interface Bridge{feedback?:(request:unknown)=>Promise<unknown>;subscribeBrowser?:(listener:(event:{type:string;profileId?:string})=>void)=>()=>void}
const bridge=():Bridge|undefined=>(typeof window==='undefined'?undefined:(window as unknown as {acira?:Bridge}).acira);

/** One question to main. Without the desktop bridge (a browser preview), or with an answer that cannot be read, there is nothing to show; it never throws. */
export async function otherTabsCall(profileId:string):Promise<OtherComputer[]>{
 const api=bridge();
 if(!api?.feedback||!profileId)return [];
 try{
  const reply=await api.feedback({type:'sync.other-tabs',profileId}) as ({sync?:unknown}&Record<string,unknown>)|null|undefined;
  const body=reply&&typeof reply==='object'?(reply.sync??reply):null;
  return isRecord(body)&&body.ok===true?readOtherComputers(body.computers):[];
 }catch{return [];}
}

/** The other computers' tabs for the profile the page is about: asked when the page opens and again when main says the account's sync finished a round (`account-changed`). `enabled` false asks nothing. */
export function useOtherComputers(profileId:string|undefined,enabled=true):OtherComputer[]{
 const [computers,setComputers]=useState<OtherComputer[]>([]);
 useEffect(()=>{
  if(!enabled||!profileId){setComputers([]);return;}
  let live=true,asking=false,again=false;
  const load=()=>{
   if(asking){again=true;return;}
   asking=true;
   void otherTabsCall(profileId).then(next=>{if(live)setComputers(old=>JSON.stringify(old)===JSON.stringify(next)?old:next);}).finally(()=>{asking=false;if(again&&live){again=false;load();}});
  };
  load();
  let off:()=>void=()=>{};
  try{off=bridge()?.subscribeBrowser?.(event=>{if(event.type==='account-changed'&&(!event.profileId||event.profileId===profileId))load();})??off;}catch{/* a preview has no events */}
  return()=>{live=false;off();};
 },[profileId,enabled]);
 return computers;
}

// --- the tab viewer's own switch (Settings > Account > Tabs from your computers): on by default, per profile, kept on this computer ----------------------------------------------------------------
const VIEWER_KEY='acira-other-tabs-viewer:',VIEWER_EVENT='acira-other-tabs-viewer';
export function readTabViewerSwitch(profileId:string):boolean{try{return localStorage.getItem(VIEWER_KEY+profileId)!=='off';}catch{return true;}}
export function setTabViewerSwitch(profileId:string,on:boolean){
 try{if(on)localStorage.removeItem(VIEWER_KEY+profileId);else localStorage.setItem(VIEWER_KEY+profileId,'off');}catch{/* storage unavailable: the choice lasts until the page closes */}
 try{window.dispatchEvent(new Event(VIEWER_EVENT));}catch{/* no window */}
}
const subscribe=(listener:()=>void)=>{window.addEventListener(VIEWER_EVENT,listener);window.addEventListener('storage',listener);return()=>{window.removeEventListener(VIEWER_EVENT,listener);window.removeEventListener('storage',listener);};};
export function useTabViewerSwitch(profileId:string):boolean{return useSyncExternalStore(subscribe,()=>readTabViewerSwitch(profileId),()=>true);}
