import {useEffect,useId,useRef,useState} from 'react';
import type {FormEvent,KeyboardEvent} from 'react';
import {t} from '../../i18n';
import {accountAct,type AccountRequest,type AccountResult,type AccountView,type Provider} from '../../runtime/account';
import {agentOtherLine,errorLine} from './accountFlow';
import {providerLine,signInStep} from './signInFlow';
import {github,google,microsoft} from './providerMarks';
import {Question} from '../settings/look/Question';
import {TwoWindows,nowDark} from '../settings/look/Window';
import {Key} from '../agent-ui/Parts';
import {Field,trapTab} from './fields';

/* The one sign-in sheet of the browser (Settings › Profiles, New profile, the profile menu, the main menu and Account and sync all open this one): Google, Microsoft, GitHub, or e-mail and password. It signs in to an account that
   exists. Which step it shows is main's word (`view.provider`), so it is right again after the person was away in the provider's tab: the tab is open ('waiting'), the Acira password is asked ('unlock': the one the account has,
   'choose': a first one), nothing more is asked and the sheet finishes by itself ('ready', 15.1: an account that needs no password), the account holds nothing yet ('empty'), or it is on another profile of this computer ('elsewhere'). It is one box that turns into the next step (settings/look/Question.tsx). E-mail first: the password's
   field is in the page and reachable from the start (Tab, a password manager, autofill), and opens as soon as something goes to it or fills it, or Continue is pressed; one form, one request, as before. The password fields are uncontrolled, read once and emptied, as in AccountSheet.tsx. */
export const PROVIDERS:Record<Provider,{name:string;mark:string}>={google:{name:'Google',mark:google},microsoft:{name:'Microsoft',mark:microsoft},github:{name:'GitHub',mark:github}};

export interface SignInSheetProps{
 profileId:string;view:AccountView;/** New profile: the profile is made when the sign-in is through, so Cancel leaves nothing behind. */forNew?:boolean;/** The address to start with. */email?:string;/** Opens on "already on this computer" (another sheet found that out). */here?:{email:string;profileId:string};
 /** The name of another profile, for "already on this computer". */nameOf:(profileId:string)=>string;
 onClose:()=>void;/** Signed in (the sheet is closing). */onDone:(result:AccountResult)=>void;
 onForgot:(email:string)=>void;/** The account has a second step: its code is asked next. */onSecond:()=>void;/** An account with no synced copy yet (e-mail and password). */onKeyMissing:(email:string)=>void;
 onOpenProfile:(profileId:string)=>void;/** Stay on the choices ("Use another account"): the page keeps the sheet open once main has dropped the attempt. */onAgain:()=>void;call?:(request:AccountRequest)=>Promise<AccountResult>;
}
export function SignInSheet({profileId,view,forNew=false,email:known='',here:found,nameOf,onClose,onDone,onForgot,onSecond,onKeyMissing,onOpenProfile,onAgain,call=accountAct}:SignInSheetProps){
 const label=useId(),panel=useRef<HTMLDivElement>(null),email=useRef<HTMLInputElement>(null),password=useRef<HTMLInputElement>(null),again=useRef<HTMLInputElement>(null),alive=useRef(true);
 const [working,setWorking]=useState(false),[error,setError]=useState(''),[here,setHere]=useState<{email:string;profileId:string}|null>(found??null);
 const [open,setOpen]=useState(false);   // the password's field is shown (looks only)
 const agentAsked=useRef<string|null>(null);   // Beta 15: the address the question about the agent's other account was asked for; the next press with it goes on
 const attempt=view.provider,step=signInStep(attempt,here),provider=attempt?PROVIDERS[attempt.provider].name:'',address=here?.email??attempt?.email??'';
 const clear=()=>{for(const field of [password.current,again.current])if(field)field.value='';};
 useEffect(()=>{alive.current=true;setError('');const frame=requestAnimationFrame(()=>(email.current??password.current??panel.current?.querySelector<HTMLElement>('[data-initial-focus]')??panel.current)?.focus());return()=>{alive.current=false;cancelAnimationFrame(frame);clear();};},[step]);
 /** One request; its error line, or what comes next. */
 const run=async(request:AccountRequest)=>{
  setError('');setWorking(true);
  const result=await call(request);
  clear();
  if(!alive.current&&!result.ok)return;
  setWorking(false);
  if(result.ok&&result.step==='second'){onSecond();return;}
  if(result.ok){onDone(result);return;}
  if(result.error==='elsewhere'&&result.elsewhere)setHere({email:email.current?.value.trim()||attempt?.email||'',profileId:result.elsewhere});
  else if(result.error==='key_missing')onKeyMissing(email.current?.value.trim()??'');
  else if(result.error==='agent_other'){agentAsked.current=(email.current?.value??'').trim().toLowerCase();setError(agentOtherLine(result.agent));}
  else if(result.error==='unfinished')setError(t('account.unfinished.detail',{email:email.current?.value.trim()??''})); // 15.1: choosing the password was cut short; Forgot password beside it ends it
  else setError(errorLine('sign-in',result.error));
 };
 /** 15.1: an account that needs no Acira password: nothing is asked, so the sheet goes on by itself; after a failure (no connection) the person tries again. */
 const finish=()=>void run({type:'account.provider-finish',profileId});
 useEffect(()=>{if(step==='ready')finish();},[step]);
 const submit=(event:FormEvent)=>{
  event.preventDefault();
  if(working)return;
  const typed=password.current?.value??'';
  if(step==='start'){const address=(email.current?.value??'').trim();void run({type:'account.sign-in',email:address,password:typed,profileId,...(forNew?{forNew:true}:{}),...(agentAsked.current&&agentAsked.current===address.toLowerCase()?{agentSwitch:true}:{})});}
  else if(step==='choose'&&typed!==again.current?.value)setError(errorLine('create','mismatch'));
  else void run({type:'account.provider-finish',password:typed,profileId});
 };
 const start=async(name:Provider)=>{setError('');setHere(null);const result=await call({type:'account.provider-start',provider:name,profileId,...(forNew?{forNew:true}:{})});if(alive.current&&!result.ok)setError(errorLine('sign-in',result.error));};
 /** Back to the choices, or out: the provider's session is ended, nothing is kept. */
 const drop=async()=>{setHere(null);if(attempt)await call({type:'account.provider-cancel',profileId});};
 const leave=()=>{if(working)return;void drop();onClose();};
 const keyDown=(event:KeyboardEvent<HTMLDivElement>)=>{
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();leave();}
  else trapTab(event,panel.current);
 };
 const other=here?.profileId??attempt?.elsewhere??'',title={start:t('profiles.signIn.title'),waiting:t('profiles.signIn.title'),choose:t('profiles.signIn.lock.title'),unlock:t('profiles.signIn.unlock.title'),ready:error?t('profiles.signIn.title'):t('profiles.signIn.ready.title'),empty:t('profiles.signIn.empty.title'),elsewhere:t('profiles.signIn.elsewhere.title')}[step];
 const detail={start:forNew?t('profiles.signIn.detailNew'):t('profiles.signIn.detail'),waiting:t('profiles.signIn.waiting',{provider}),choose:t('profiles.signIn.lock.detail'),unlock:t('profiles.signIn.unlock.detail'),ready:'',empty:t('profiles.signIn.empty.detail'),elsewhere:t('profiles.signIn.elsewhere.detail',{email:address,name:nameOf(other)})}[step];
 const said=error||(step==='start'&&attempt?.stage==='ended'?providerLine(attempt.error,provider):''),line=said&&<p role="alert" className="sx-bad" data-row="">{said}</p>;
 const away=<Key disabled={working} onClick={leave}>{t('main.cancel')}</Key>,sign=(id:Provider,big=false)=><span className="sx-mark" data-big={big||undefined} data-f={'mark-'+id} aria-hidden="true" dangerouslySetInnerHTML={{__html:PROVIDERS[id].mark.replace('<svg ','<svg class="sx-mark__svg" ')}}/>;
 const small=<p className="sx-small" id={label+'-detail'} data-row="">{detail}</p>,folded=step==='start'&&!open&&!said;
 /** The address is there and the password still waits: Continue (and Enter) opens it; nothing is sent. */
 const unfold=()=>{setOpen(true);requestAnimationFrame(()=>(email.current?.value.trim()?password.current:email.current)?.focus({preventScroll:true}));};
 const whose=(step==='choose'||step==='unlock'||step==='ready'||step==='empty')&&attempt&&<div className="sx-who" id={label+'-address'} data-row=""><span className="sx-who__words"><bdi>{t('account.agent.title',{email:address})}</bdi></span>{sign(attempt.provider)}</div>;
 return <Question id={label} step={step==='start'&&!folded?'password':step} title={title} art={step==='start'?<TwoWindows profileId={profileId} dark={nowDark()}/>:undefined} describedBy={`${label}-address ${label}-detail`} busy={working} panel={panel} onKeyDown={keyDown} marks={{'data-sign-in-sheet':step}}>
  {whose}
  {step==='waiting'?<><div className="sx-between" data-row="">{sign(attempt!.provider,true)}</div><p className="sx-lead" style={{textAlign:'center'}} id={label+'-detail'} data-row="">{detail}</p>{line}
    <div className="au-keys" data-row="">{away}<Key kind="main" data-initial-focus="" disabled={working} onClick={()=>void call({type:'account.provider-focus',profileId})}>{t('profiles.signIn.toTab')}</Key></div><button type="button" className="sx-text" disabled={working} onClick={()=>void start(attempt!.provider)}>{t('profiles.signIn.restart')}</button></>
   :step==='elsewhere'?<><p className="sx-lead" id={label+'-detail'} data-row="">{detail}</p><div className="au-keys" data-row="">{away}<Key kind="main" data-initial-focus="" disabled={working} onClick={()=>{void drop();onOpenProfile(other);onClose();}}>{t('profiles.signIn.elsewhere.open',{name:nameOf(other)})}</Key></div></>
   :step==='ready'?<>{line}<div className="au-keys" data-row="">{away}<Key kind="main" data-initial-focus="" busy={!error} onClick={finish}>{t(error?'error.tryAgain':'profiles.signIn.finish')}</Key></div></>
   :step==='empty'?<>{small}{line}<div className="au-keys" data-row=""><Key disabled={working} onClick={()=>void run({type:'account.provider-keep',profileId})}>{t('profiles.signIn.empty.keep')}</Key><Key kind="main" data-initial-focus="" disabled={working} onClick={()=>{onAgain();void drop();}}>{t('profiles.signIn.empty.other')}</Key></div></>
   :<form className="sx-form" onSubmit={event=>{if(folded&&!password.current?.value){event.preventDefault();unfold();}else submit(event);}} autoComplete="off" noValidate>
    {step==='start'&&<><Field id={label+'-email'} name={t('account.field.email')} field={email} type="email" start={known} maxLength={320} disabled={working}/>
     <div className="sx-fold" data-open={!folded||undefined}><div className="sx-fold__in"><Field id={label+'-password'} name={t('account.field.password')} field={password} type="password" bad={!!error} disabled={working} onFocus={()=>setOpen(true)} onInput={()=>setOpen(true)}/></div></div></>}
    {step==='choose'&&<><Field id={label+'-password'} name={t('profiles.signIn.lock.field')} field={password} type="password" hint={t('account.hint.length')} disabled={working}/><Field id={label+'-again'} name={t('account.field.again')} field={again} type="password" disabled={working}/></>}
    {step==='unlock'&&<Field id={label+'-password'} name={t('profiles.signIn.lock.field')} field={password} type="password" bad={!!error} disabled={working}/>}
    {line}
    {small}
    {step==='choose'&&<p className="sx-small" data-row="">{t('account.hint.forget')}</p>}
    <div className="au-keys" data-row="">{away}<Key kind="main" type="submit" busy={working}>{folded?t('account.sheet.second.submit'):step==='start'?t('account.signIn.title'):t('profiles.signIn.finish')}</Key></div>
    {folded?(view.providers??[]).length>0&&<div className="sx-ways" role="group" aria-label={t('profiles.signIn.or')} data-row="">
     {(view.providers??[]).map(id=><button key={id} type="button" className="sx-way" data-provider={id} aria-label={t('profiles.signIn.with',{provider:PROVIDERS[id].name})} disabled={working} onClick={()=>void start(id)}>{sign(id)}<span>{PROVIDERS[id].name}</span></button>)}
    </div>:step!=='choose'&&<button type="button" className="sx-text" disabled={working} onClick={()=>onForgot((email.current?.value??address).trim())}>{t('account.signIn.forgot')}</button>}
   </form>}
 </Question>;
}
