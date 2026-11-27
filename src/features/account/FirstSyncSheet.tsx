import {useEffect,useId,useRef,useState} from 'react';
import type {KeyboardEvent} from 'react';
import {t} from '../../i18n';
import {EditorGlyph} from '../../components/EditorGlyph';
import {syncAct,type FirstMode,type SyncRequest,type SyncResult,type SyncView} from '../../runtime/sync';
import {allTicked,firstRows,runConfirm,runNotNow} from './firstSyncFlow';
import '../../styles/neutral-primary.css';
import '../website-auth.css';
import '../transfer/transfer.css';
import './sync-rows.css';

/* The first-sync sheet: shown by the Account page exactly while the first choice is pending (the person turned Sync on and has not yet chosen). It is the app's own sheet (website-auth.css: backdrop, card, buttons) with the transfer
   sheet's two-card choice and tick rows (transfer.css); no new kind of control. Two cards: "Add this computer's things" (suggested, the default) and "Use only the account"; a tick for each kind the engine really syncs with how many
   items of it are on this computer; the one plain line that nothing is deleted. "Start syncing" sends ONE message with the ticked kinds and the mode (nothing ticked sends nothing); "Not now" (and Escape) turns the pending switch
   off again. Nothing is sent before one of them is pressed. */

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
  else if(event.key==='Tab'){
   const controls=[...(panel.current?.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled)')??[])],first=controls[0],last=controls.at(-1);
   if(!first){event.preventDefault();panel.current?.focus();}
   else if(event.shiftKey&&(document.activeElement===first||document.activeElement===panel.current)){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  }
 };
 const card=(value:FirstMode,icon:'Plus'|'ArrowDownToLine',title:string,detail:string,suggested=false)=>
  <button type="button" role="radio" aria-checked={mode===value} className="tx-card first-sync-card" disabled={working} data-initial-focus={value==='add'?'true':undefined} onClick={()=>setMode(value)}>
   {suggested&&<span className="first-sync-suggested">{t('sync.first.add.suggested')}</span>}
   <EditorGlyph name={icon} className="tx-card-icon" /><b className="tx-card-name">{title}</b><span className="tx-card-desc">{detail}</span>
  </button>;
 return <div className="website-auth-backdrop" data-first-sync-sheet="">
  <div className="website-auth-dialog first-sync" role="dialog" aria-modal="true" aria-busy={working} aria-labelledby={label+'-title'} aria-describedby={label+'-detail'} tabIndex={-1} ref={panel} onKeyDown={keyDown}>
   <header><h2 id={label+'-title'}>{t('sync.first.title')}</h2></header>
   <p id={label+'-detail'}>{t('sync.first.detail')}</p>
   <div className="tx">
    <div className="tx-cards" role="radiogroup" aria-label={t('sync.first.mode')}>
     {card('add','Plus',t('sync.first.add.title'),t('sync.first.add.detail'),true)}
     {card('account-only','ArrowDownToLine',t('sync.first.account.title'),t('sync.first.account.detail'))}
    </div>
    <div className="first-sync-heading">{t('sync.first.include')}</div>
    <div className="tx-list">
     {rows.map(({section,title,count})=>
      <label key={section} className="tx-item" data-row={section} data-off={ticks[section]===true?undefined:''}>
       <input type="checkbox" className="tx-check" checked={ticks[section]===true} disabled={working} onChange={event=>setTicks({...ticks,[section]:event.target.checked})} />
       <span className="nm">{t(title)}</span>
       {count!==null&&<span className="ct tx-count">{t('sync.first.count',{count})}</span>}
      </label>)}
    </div>
    <p className="tx-lock"><EditorGlyph name="LockKeyhole" className="tx-lock-icon" /><span>{t('sync.first.safe')}</span></p>
   </div>
   {error&&<p role="alert" className="website-auth-warning">{error}</p>}
   <footer>
    <button type="button" className="acira-button acira-button-secondary acira-button-prominent" disabled={working} onClick={()=>void notNow()}>{t('sync.first.notNow')}</button>
    <button type="button" className="acira-button acira-button-primary acira-button-prominent" disabled={working||ticked===0} onClick={()=>void confirm()}>{t('sync.first.start')}</button>
   </footer>
  </div>
 </div>;
}
