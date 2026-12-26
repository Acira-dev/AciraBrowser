import {useEffect,useId,useRef,useState} from 'react';
import type {KeyboardEvent} from 'react';
import {t} from '../../i18n';
import {syncAct,type FirstMode,type SyncRequest,type SyncResult,type SyncView} from '../../runtime/sync';
import {allTicked,firstRows,runConfirm,runNotNow} from './firstSyncFlow';
import {Question} from '../settings/look/Question';
import {Picks} from '../settings/look/Look';
import {Segmented} from '../../components/Segmented';
import {Key} from '../agent-ui/Parts';
import {trapTab} from './fields';

/* The first sync: shown exactly while the first choice is pending (the person turned Sync on and has not yet chosen). A check box for each kind the engine really syncs, with how many of it are on this computer; under them the one choice, "Add this
   computer's things" (suggested, the default) or "Use only the account"; and the plain line that nothing is deleted. "Start syncing" sends ONE message with the ticked kinds and the mode (nothing ticked sends nothing); "Not now" (and Escape) turns
   the pending switch off again. Nothing is sent before one of them is pressed. */

export interface FirstSyncSheetProps{
 /** The engine's view while the first choice is pending: the kinds and their counts come from it. */view:SyncView;
 /** The profile this sheet was opened for: every call carries it, and main refuses it when the window has moved on to another profile. */profileId:string;
 /** The one place a request leaves this sheet: tests replace it. */call?:(request:SyncRequest)=>Promise<SyncResult>;
}

export function FirstSyncSheet({view,profileId,call=syncAct}:FirstSyncSheetProps){
 const label=useId(),panel=useRef<HTMLDivElement>(null),alive=useRef(true);
 const rows=firstRows(view);
 const [mode,setMode]=useState<FirstMode>('add'),[ticks,setTicks]=useState<Record<string,boolean>>(()=>allTicked(rows)),[working,setWorking]=useState(false),[error,setError]=useState('');
 useEffect(()=>{
  alive.current=true;
  const frame=requestAnimationFrame(()=>panel.current?.querySelector<HTMLElement>('[data-initial-focus]')?.focus());
  return()=>{alive.current=false;cancelAnimationFrame(frame);};
 },[]);
 const ticked=rows.filter(({section})=>ticks[section]===true).length;
 const confirm=async()=>{
  if(working)return;
  setError('');
  if(!ticked){setError(t('sync.first.empty'));return;}   // nothing ticked: nothing is sent
  setWorking(true);
  const outcome=await runConfirm(rows,ticks,mode,call,profileId);
  if(!alive.current)return;
  setWorking(false);
  if('blocked' in outcome)setError(t('sync.first.empty'));
  else if(!outcome.ok)setError(t('sync.first.failed'));   // on success the view says the choice is made and the page closes the sheet
 };
 const notNow=async()=>{
  if(working)return;
  setError('');setWorking(true);
  const outcome=await runNotNow(call,profileId);
  if(!alive.current)return;
  setWorking(false);
  if(!outcome.ok)setError(t('sync.first.failed'));
 };
 const keyDown=(event:KeyboardEvent<HTMLDivElement>)=>{
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();void notNow();}
  else trapTab(event,panel.current);
 };
 return <Question id={label} step="first-sync" title={t('sync.first.title')} describedBy={label+'-detail'} busy={working} wide panel={panel} onKeyDown={keyDown} marks={{'data-first-sync-sheet':''}}>
  <div data-row=""><Picks label={t('sync.first.include')} picks={rows.map(({section,title,count})=>({id:'first-'+section,title:t(title),note:count!==null?t('sync.first.count',{count}):undefined,on:ticks[section]===true,disabled:working,onChange:(on:boolean)=>setTicks({...ticks,[section]:on})}))} /></div>
  <div className="sx-mode" data-row=""><Segmented label={t('sync.first.mode')} value={mode} options={[['add',t('sync.first.add.title')],['account-only',t('sync.first.account.title')]] as const} onChange={setMode} /></div>
  <p className="sx-small" id={label+'-detail'} data-row="" aria-live="polite">{mode==='add'?t('sync.first.add.detail'):t('sync.first.account.detail')} {t('sync.first.safe')}</p>
  {error&&<p role="alert" className="sx-bad">{error}</p>}
  <div className="au-keys" data-row=""><Key disabled={working} onClick={()=>void notNow()}>{t('sync.first.notNow')}</Key><Key kind="main" data-initial-focus="" busy={working} disabled={ticked===0} onClick={()=>void confirm()}>{t('sync.first.start')}</Key></div>
 </Question>;
}
