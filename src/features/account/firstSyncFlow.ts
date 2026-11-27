import type {MessageId} from '../../i18n';
import type {FirstMode,SyncRequest,SyncResult,SyncView} from '../../runtime/sync';
import {SYNC_SECTIONS} from './syncFlow';

/* The logic of the first-sync sheet, kept apart from the drawing so it can be run without a page: when the sheet is shown, which kinds it lists, what is checked before anything is sent, and the one call each button makes.
   Nothing here talks to main except through the `call` it is handed (the page hands syncAct, the tests a recorder). */

/** The kinds whose count on this computer means something to the person (items one by one). Look and settings are a handful of values: they show no count. */
const COUNTED=new Set(['bookmarks','spaces','extensions','permissions','history']);

/** The first choice is waiting: the switch is on for this profile, but the person has not confirmed what to sync, so nothing runs. The sheet is shown exactly while this holds. */
export const isFirstChoicePending=(view:SyncView):boolean=>view.available&&view.on&&view.firstChoice.needed;

export interface FirstRow{section:string;title:MessageId;count:number|null}
/** One row per kind the engine really syncs and offers for the choice, in the page's order. A kind the engine marks not available, or does not list, gets none, and a kind the page has no words for gets none. */
export const firstRows=(view:SyncView):FirstRow[]=>SYNC_SECTIONS.filter(({section})=>{
 const offered=view.firstChoice.sections[section],entry=view.sections[section];
 return Boolean(offered)&&offered.eligible===true&&Boolean(entry)&&entry.available!==false&&entry.status!=='unavailable'&&entry.optIn!==true;   // an opt-in kind (passwords) is never in the first choice
}).map(({section,title})=>{
 const count=view.firstChoice.sections[section].count;
 return {section,title,count:COUNTED.has(section)&&count!==null?count:null};
});

/** Every row ticked, as the sheet opens. */
export const allTicked=(rows:readonly FirstRow[]):Record<string,boolean>=>Object.fromEntries(rows.map(({section})=>[section,true]));
export const tickedNames=(rows:readonly FirstRow[],ticks:Readonly<Record<string,boolean>>):string[]=>rows.filter(({section})=>ticks[section]===true).map(({section})=>section);

export type FirstOutcome={blocked:'empty'}|{ok:true}|{ok:false;error:string};
type Call=(request:SyncRequest)=>Promise<SyncResult>;

/** "Start syncing": nothing ticked sends nothing (blocked); otherwise ONE message with the ticked kinds and the mode, for the profile the page was opened for. */
export async function runConfirm(rows:readonly FirstRow[],ticks:Readonly<Record<string,boolean>>,mode:FirstMode,call:Call,profileId:string):Promise<FirstOutcome>{
 const sections=tickedNames(rows,ticks);
 if(!sections.length)return {blocked:'empty'};
 try{
  const result=await call({type:'sync.first-choice',sections,mode,profileId});
  return result.ok?{ok:true}:{ok:false,error:result.error??'failed'};
 }catch{return {ok:false,error:'failed'};}
}

/** "Not now": the pending switch goes off again; nothing was sent and nothing changes on this computer. */
export async function runNotNow(call:Call,profileId:string):Promise<{ok:true}|{ok:false;error:string}>{
 try{
  const result=await call({type:'sync.first-choice-cancel',profileId});
  return result.ok?{ok:true}:{ok:false,error:result.error??'failed'};
 }catch{return {ok:false,error:'failed'};}
}
