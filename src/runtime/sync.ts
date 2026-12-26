import {useEffect,useSyncExternalStore} from 'react';

/* Sync, the interface's side (the Sync group of Settings > Account). Like account.ts, the interface holds nothing of its own: it asks main over the SAME bridge function (window.acira.feedback) with a typed
   `sync.*` message and shows what main's `view` says. The answer is read from the `sync` bag of the reply ({sync:{ok,error,view}}); a flat reply is accepted too. Every request names the profile its page was
   opened for (main refuses one that is not the window's active profile). The engine ships on (password sync excepted); until its view says `available`, nothing about sync is drawn, and while the person's switch is off nothing but the
   switch itself (and a plain state question) is ever sent. No secret, key or token passes through here. */

/** The account quota the server starts with (desktop/sync/sync-service.cjs STORAGE_LIMIT): the limit of the storage line when the view gives none. */
export const SYNC_LIMIT=16*1024*1024;

export interface SyncSection{
 on:boolean;
 /** How many items of this kind are kept in sync here; null while no round has counted them. */count:number|null;
 /** The section's last round result ('synced', 'waiting', 'off', 'error:failed', 'unavailable'...). */status?:string|null;
 /** False: the engine does not build this section yet (no row is drawn). */available?:boolean;
 /** True: off until the person turns this row on, never part of the first choice (saved passwords). */optIn?:boolean;
}
export interface SyncView{
 /** Signed in, but the profile holds no Insider pass: sync is not offered here (and only the identity choice can still be asked). */needsPass?:boolean;
 /** False while sync is not offered in this build or profile, or nobody is signed in: then no Sync group is drawn at all. */available:boolean;
 /** The person's switch for this profile (off until they turn it on). */on:boolean;
 lastSyncAt:number|null;
 /** The last round's failure ('offline', 'signed-out', 'failed', ...), null when it went well. */lastError:string|null;
 /** How many kinds have changes from another computer that wait for "Sync now". */waiting:number;waitingSections:string[];
 /** A round is running now. */running:boolean;
 sections:Record<string,SyncSection>;
 storage:{used:number;limit:number};
 /** The first choice (the sheet of the first sync): `needed` until the person has confirmed it for this profile. While needed and `on`, the switch is only pending: nothing is sent, every kind reads as off. `sections` lists only the real kinds,
  *  with how many items of each are on this computer (null: not counted) and whether the kind can be chosen. */
 firstChoice:{needed:boolean;sections:Record<string,{count:number|null;eligible:boolean}>};
 /** The one-time identity choice (points, rank and card): `needed` only when this computer and the account each have their own. `suggest` is the engine's suggestion (the one with a card, then more points). Nothing about identity is sent before the person chooses. */
 identityChoice:IdentityChoice;
}
export interface IdentitySide{hasCard:boolean;points:number}
export type IdentityChoice={needed:false}|{needed:true;mine:IdentitySide;account:IdentitySide;suggest:'mine'|'account'};
export const NO_SYNC:SyncView={available:false,on:false,lastSyncAt:null,lastError:null,waiting:0,waitingSections:[],running:false,sections:{},storage:{used:0,limit:SYNC_LIMIT},firstChoice:{needed:false,sections:{}},identityChoice:{needed:false}};

/** How the first choice treats what is only on this computer: 'add' puts it in the account too (the ordinary first sync), 'account-only' never does. Nothing is deleted either way. */
export type FirstMode='add'|'account-only';

/** One message of the engine's table, without the profile id. */
export type SyncBody=
 |{type:'sync.state'|'sync.now'}
 |{type:'sync.set-section';section:string;on:boolean}
 |{type:'sync.set-on';on:boolean}
 |{type:'sync.first-choice';sections:string[];mode:FirstMode}
 |{type:'sync.first-choice-cancel'}
 |{type:'sync.identity-choice';keep:'mine'|'account'};
export type SyncRequest=SyncBody&{profileId:string};
export interface SyncResult{ok?:boolean;error?:string;view?:SyncView}

const isRecord=(value:unknown):value is Record<string,unknown>=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const count=(value:unknown):number=>typeof value==='number'&&Number.isFinite(value)&&value>0?value:0;

const side=(value:unknown):IdentitySide|null=>{
 if(!isRecord(value))return null;
 return {hasCard:value.hasCard===true,points:typeof value.points==='number'&&Number.isInteger(value.points)&&value.points>=0?value.points:0};
};
function readIdentityChoice(raw:unknown):IdentityChoice{
 if(!isRecord(raw)||raw.needed!==true)return {needed:false};
 const mine=side(raw.mine),account=side(raw.account);
 return mine&&account?{needed:true,mine,account,suggest:raw.suggest==='account'?'account':'mine'}:{needed:false};
}

/** Reads the engine's view into the shape the page uses. Anything that is not an available view reads as "not offered", so a half-understood answer never draws a half page. */
export function readSyncView(raw:unknown):SyncView{
 if(isRecord(raw)&&raw.available===false&&raw.needsPass===true)return {...NO_SYNC,needsPass:true,identityChoice:readIdentityChoice(raw.identityChoice)};
 if(!isRecord(raw)||raw.available!==true)return NO_SYNC;
 const sections:Record<string,SyncSection>={};
 if(isRecord(raw.sections))for(const [name,value] of Object.entries(raw.sections)){
  if(!isRecord(value))continue;
  sections[name]={on:value.on===true,count:typeof value.count==='number'&&Number.isInteger(value.count)&&value.count>=0?value.count:null,status:typeof value.status==='string'?value.status:null,...(value.available===false?{available:false}:{}),...(value.optIn===true?{optIn:true}:{})};
 }
 const storage=isRecord(raw.storage)?raw.storage:{};
 const choice=isRecord(raw.firstChoice)?raw.firstChoice:{},first:Record<string,{count:number|null;eligible:boolean}>={};
 if(choice.needed===true&&isRecord(choice.sections))for(const [name,value] of Object.entries(choice.sections)){
  if(!isRecord(value)||value.eligible!==true)continue;
  first[name]={count:typeof value.count==='number'&&Number.isInteger(value.count)&&value.count>=0?value.count:null,eligible:true};
 }
 return {
  available:true,on:raw.on===true,
  lastSyncAt:typeof raw.lastSyncAt==='number'&&Number.isFinite(raw.lastSyncAt)&&raw.lastSyncAt>0?raw.lastSyncAt:null,
  lastError:typeof raw.lastError==='string'&&raw.lastError?raw.lastError:null,
  waiting:count(raw.waiting),waitingSections:Array.isArray(raw.waitingSections)?raw.waitingSections.filter((name):name is string=>typeof name==='string'):[],
  running:raw.running===true,sections,
  storage:{used:count(storage.used),limit:count(storage.limit)||SYNC_LIMIT},
  firstChoice:{needed:choice.needed===true,sections:first},identityChoice:readIdentityChoice(raw.identityChoice),
 };
}

interface Bridge{feedback?:(request:SyncRequest)=>Promise<unknown>;subscribeBrowser?:(listener:(event:{type:string;profileId?:string})=>void)=>()=>void}
const bridge=():Bridge|undefined=>(typeof window==='undefined'?undefined:(window as unknown as {acira?:Bridge}).acira);

/** One request to main. Without the desktop bridge (a browser preview), or with an answer that cannot be read, sync is "not available" and the call is a plain failure; it never throws. */
export async function syncCall(request:SyncRequest):Promise<SyncResult>{
 const api=bridge();
 if(!api?.feedback)return {ok:false,error:'failed',view:NO_SYNC};
 try{
  const reply=await api.feedback(request) as ({sync?:unknown}&Record<string,unknown>)|null|undefined;
  const body=reply&&typeof reply==='object'?(reply.sync??reply):null;
  if(!isRecord(body))return {ok:false,error:'failed',view:NO_SYNC};
  return {ok:body.ok===true,...(typeof body.error==='string'?{error:body.error}:{}),view:readSyncView(body.view)};
 }catch{return {ok:false,error:'failed',view:NO_SYNC};}
}

// --- the view, shared by everything on the page --------------------------------------------------------------------------------------------------
interface Snapshot{view:SyncView;busy:boolean}
let snapshot:Snapshot={view:NO_SYNC,busy:false},inFlight=0,loading=false,wired=false,shownFor='';
const listeners=new Set<()=>void>();
const publish=(next:Partial<Snapshot>)=>{snapshot={...snapshot,...next};for(const listener of [...listeners])listener();};
export const peekSyncView=():SyncView=>snapshot.view;
/** Test hook: forgets everything (the profile, the view, a running call). */
export function resetSync(){inFlight=0;loading=false;shownFor='';snapshot={view:NO_SYNC,busy:false};}

/** Asks main for the sync state of the profile the page is about (when the signed-in Account page opens, and after an 'account-changed' event). Without a profile nothing is asked. */
export function reloadSync(profileId:string|undefined=shownFor||undefined){
 if(!profileId){publish({view:NO_SYNC});return;}
 if(shownFor!==profileId){shownFor=profileId;publish({view:NO_SYNC});}
 if(loading)return;loading=true;
 void syncCall({type:'sync.state',profileId}).then(result=>{if(result.view&&shownFor===profileId)publish({view:result.view});}).catch(()=>{}).finally(()=>{loading=false;if(shownFor!==profileId)reloadSync();});
}
function wire(){
 if(wired)return;wired=true;
 try{bridge()?.subscribeBrowser?.(event=>{if(event.type==='account-changed'&&shownFor&&(!event.profileId||event.profileId===shownFor))reloadSync();});}catch{/* a preview has no events */}
}

/** Runs a request and shows the view that comes back with it. While the person's switch is off, "Sync now" and a section switch are never sent (the answer is a plain 'off' and nothing leaves); only the main
 *  switch and the state question may be. Two calls never run at once. */
export async function syncAct(request:SyncRequest):Promise<SyncResult>{
 const ask=request.type==='sync.set-on'||request.type==='sync.state';
 if(!ask&&!snapshot.view.on)return {ok:false,error:'off',view:snapshot.view};
 if(request.type!=='sync.state'&&inFlight>0)return {ok:false,error:'busy',view:snapshot.view};
 inFlight+=1;publish({busy:true});
 try{
  const result=await syncCall(request);
  if(result.view&&shownFor===request.profileId)publish({view:result.view});
  return result;
 }finally{inFlight-=1;if(inFlight===0)publish({busy:false});}
}

/** The current view and whether a call is running; `enabled` false (nobody signed in, or no account service) reads as "not available" and asks nothing. `profileId` is the window's active profile. */
export function useSyncView(enabled:boolean,profileId?:string):Snapshot{
 useEffect(()=>{if(!enabled||!profileId)return;wire();reloadSync(profileId);},[enabled,profileId]);
 const current=useSyncExternalStore(listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};},()=>snapshot,()=>snapshot);
 return enabled&&profileId&&shownFor===profileId?current:{view:NO_SYNC,busy:false};
}
