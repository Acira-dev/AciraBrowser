import {useEffect,useId,useRef,useState} from 'react';
import type {KeyboardEvent} from 'react';
import {t} from '../../i18n';
import {EditorGlyph} from '../../components/EditorGlyph';
import {syncAct,type SyncRequest,type SyncResult,type SyncView} from '../../runtime/sync';
import {defaultKeep,identityCards,keepLabel,runKeep,type Keep} from './identityChoiceFlow';
import '../../styles/neutral-primary.css';
import '../website-auth.css';
import '../transfer/transfer.css';
import './sync-rows.css';

/* The identity choice sheet ("Which points should your account keep?"): shown by the Account page exactly while the engine says a choice is needed: this computer and the account each have their own points, rank and card.
   It is the app's own sheet (website-auth.css) with the transfer sheet's two cards, like the first-sync sheet. The suggested card (a card first, then more points) is chosen as it opens; one button follows the chosen card
   ("Keep this computer's" / "Keep the account's"). There is NO way out without choosing (decided: they choose once, now). The set not kept stays on this computer, set aside, not deleted; the choice
   is not sent to Acira. Nothing is sent before the button is pressed. */

export interface IdentityChoiceSheetProps{
 /** The engine's view while a choice is needed: the two sides' points and cards come from it. */view:SyncView;
 /** The profile this sheet was opened for: the call carries it, and main refuses it when the window has moved on to another profile. */profileId:string;
 /** The one place a request leaves this sheet: tests replace it. */call?:(request:SyncRequest)=>Promise<SyncResult>;
}

export function IdentityChoiceSheet({view,profileId,call=syncAct}:IdentityChoiceSheetProps){
 const label=useId(),panel=useRef<HTMLDivElement>(null),alive=useRef(true);
 const cards=identityCards(view);
 const [keep,setKeep]=useState<Keep>(()=>defaultKeep(view)),[working,setWorking]=useState(false),[error,setError]=useState('');
 useEffect(()=>{
  alive.current=true;
  const frame=requestAnimationFrame(()=>panel.current?.querySelector<HTMLElement>('[data-initial-focus]')?.focus());
  return()=>{alive.current=false;cancelAnimationFrame(frame);};
 },[]);
 const confirm=async()=>{
  if(working)return;
  setError('');setWorking(true);
  const outcome=await runKeep(keep,call,profileId);
  if(!alive.current)return;
  setWorking(false);
  if(!outcome.ok)setError(t('sync.identity.failed'));   // on success the view says no choice is needed and the page closes the sheet
 };
 const keyDown=(event:KeyboardEvent<HTMLDivElement>)=>{
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();return;}   // no way out without choosing
  if(event.key==='Tab'){
   const controls=[...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled)')??[])],first=controls[0],last=controls.at(-1);
   if(!first){event.preventDefault();panel.current?.focus();}
   else if(event.shiftKey&&(document.activeElement===first||document.activeElement===panel.current)){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  }
 };
 return <div className="website-auth-backdrop" data-identity-choice-sheet="">
  <div className="website-auth-dialog first-sync" role="dialog" aria-modal="true" aria-busy={working} aria-labelledby={label+'-title'} aria-describedby={label+'-detail'} tabIndex={-1} ref={panel} onKeyDown={keyDown}>
   <header><h2 id={label+'-title'}>{t('sync.identity.title')}</h2></header>
   <p id={label+'-detail'}>{t('sync.identity.detail')}</p>
   <div className="tx">
    <div className="tx-cards" role="radiogroup" aria-label={t('sync.identity.mode')}>
     {cards.map(card=>
      <button key={card.keep} type="button" role="radio" aria-checked={keep===card.keep} className="tx-card first-sync-card" disabled={working} data-card={card.keep} data-initial-focus={card.keep===keep?'true':undefined} onClick={()=>setKeep(card.keep)}>
       {card.suggested&&<span className="first-sync-suggested">{t('sync.identity.suggested')}</span>}
       <EditorGlyph name={card.icon} className="tx-card-icon" /><b className="tx-card-name">{t(card.title)}</b>
       <span className="tx-card-desc">{t('identity.points',{count:card.side.points})}{' · '}{card.side.hasCard?t('sync.identity.card'):t('sync.identity.noCard')}</span>
      </button>)}
    </div>
    <p className="tx-lock"><EditorGlyph name="LockKeyhole" className="tx-lock-icon" /><span>{t('sync.identity.safe')}</span></p>
   </div>
   {error&&<p role="alert" className="website-auth-warning">{error}</p>}
   <footer>
    <button type="button" className="acira-button acira-button-primary acira-button-prominent" disabled={working} onClick={()=>void confirm()}>{t(keepLabel(keep))}</button>
   </footer>
  </div>
 </div>;
}
