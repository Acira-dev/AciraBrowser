import {useEffect,useId,useRef,useState} from 'react';
import type {KeyboardEvent} from 'react';
import {t} from '../../i18n';
import {syncAct,type SyncRequest,type SyncResult,type SyncView} from '../../runtime/sync';
import {defaultKeep,identityCards,keepLabel,runKeep,type Keep} from './identityChoiceFlow';
import {Question} from '../settings/look/Question';
import {Key} from '../agent-ui/Parts';
import {Seal} from '../feedback/Seal';
import {trapTab} from './fields';

/* The identity choice sheet ("Which points should your account keep?"): shown by the Account page exactly while the engine says a choice is needed: this computer and the account each have their own points, rank and card.
   Two big coins, the page's own box turned into the question (settings/look/Question.tsx). The suggested card (a card first, then more points) is chosen as it opens; one button follows the chosen card
   ("Keep this computer's" / "Keep the account's"). There is NO way out without choosing (founder's picture Q5, A: they choose once, now). The set not kept stays on this computer, set aside, not deleted; the choice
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
  trapTab(event,panel.current);
 };
 return <Question id={label} step="identity" title={t('sync.identity.title')} busy={working} panel={panel} onKeyDown={keyDown} marks={{'data-identity-choice-sheet':''}}>
  <div className="sx-two" role="radiogroup" aria-label={t('sync.identity.mode')} data-row="">
   {cards.map(card=>
    <button key={card.keep} type="button" role="radio" aria-checked={keep===card.keep} className="sx-pick" disabled={working} data-card={card.keep} data-initial-focus={card.keep===keep?'true':undefined} onClick={()=>setKeep(card.keep)}>
     {card.side.hasCard?<Seal kind="insider" size={104}/>:<span className="sx-circle" data-big="" aria-hidden="true">{card.side.points}</span>}<span className="sx-pick__name">{t(card.title)}</span>
     <span>{t('identity.points',{count:card.side.points})}</span><span>{card.side.hasCard?t('sync.identity.card'):t('sync.identity.noCard')}</span>
     {card.suggested&&<span className="sx-pick__hint">{t('sync.identity.suggested')}</span>}
    </button>)}
  </div>
  <p className="sx-small" id={label+'-detail'} data-row="">{t('sync.identity.detail')} {t('sync.identity.safe')}</p>
  {error&&<p role="alert" className="sx-bad">{error}</p>}
  <div className="au-keys" data-row=""><Key kind="main" busy={working} onClick={()=>void confirm()}>{t(keepLabel(keep))}</Key></div>
 </Question>;
}
