import {useEffect,useId,useRef,useState} from 'react';
import type {ClipboardEvent,FormEvent,KeyboardEvent,ReactNode} from 'react';
import {t} from '../../i18n';
import {accountAct,type AccountRequest,type AccountResult} from '../../runtime/account';
import {isOverElsewhere,afterWords,CODE_LENGTH,CODE_SHEETS,errorLine,nextSheet,PASSWORD_ONLY,runResend,runSheet,spreadDigits,type NextSheet,type SheetData,type SheetKind} from './accountFlow';
import {Question} from '../settings/look/Question';
import {TwoWindows,nowDark} from '../settings/look/Window';
import {Key} from '../agent-ui/Parts';
import {Copy} from '../../components/AppIcons';
import {Seal} from '../feedback/Seal';
import {Field,trapTab} from './fields';

/* The Account sheets: create, the mailed code, sign in, "no synced copy yet", forgotten password (address, then code and new password; round 4 adds the optional recovery key and, for an account with two-step, its code), sign out, change password, delete,
   and the security sheets of round 4: the authenticator code at sign-in, the password asked again (screen 7c), the scan with its six boxes (7a), the twelve recovery words shown once (8a) and three of them asked back (8b). It is the
   page's own box, turned into the question (settings/look/Question.tsx), with the fields of fields.tsx (the six code boxes are the same field, narrow). The password and code fields are UNCONTROLLED: what is
   typed lives only in the field. It is read once, when the button is pressed, handed to the one call, and the fields are emptied when the call returns and again when the sheet closes. No React state,
   store, log or URL ever holds it; the only state is "is a call running", the one line to show, and plain true/false. The email address is not secret: the next sheet is handed it. */

export interface AccountSheetProps{
 kind:SheetKind;
 /** The profile this sheet was opened for: every call carries it, and main refuses it when the window has moved on to another profile. */profileId:string;
 /** The address the sheet is about: shown on the code sheets, and put in the email field when there is one. */email?:string;
 /** From the account view: every button is disabled while main is busy. */busy?:boolean;
 /** From the account view: someone is signed in. A sheet that waits for a code is then over (it was typed in another window of this profile) and closes. */signedIn?:boolean;
 onClose:()=>void;
 /** The call went through (the sheet is closing), with main's answer. */onDone?:(kind:SheetKind,result?:AccountResult,/** a password was added to an account that had none */added?:boolean)=>void;
 /** Another sheet takes this one's place (the code after a create, the forgotten-password steps, "no synced copy yet"). */onNext?:(next:NextSheet)=>void;
 /** What the previous sheet hands this one (round 4): the secret and QR picture of a scan, the recovery words and the asked positions. Never a password or a code. */data?:SheetData;
 /** New profile: the profile is made when this sheet is through. */forNew?:boolean;/** Sign out: the pass, card and points here came with the account and go with it. */passLeaves?:boolean;/** 15.1, from the account view: the account has no Acira password. Deleting it and "use for both" then ask for none, and the forgotten-password sheets are "Add a password" for its own address. */passwordless?:boolean;/** The account is on another profile of this computer already. */onElsewhere?:(email:string,profileId:string)=>void;
 /** The one place a request leaves this sheet: tests replace it. */call?:(request:AccountRequest)=>Promise<AccountResult>;
}

const titleOf=(kind:SheetKind)=>({'create':t('account.create.title'),'code':t('account.sheet.code.title'),'sign-in':t('account.signIn.title'),'key-missing':t('account.sheet.keyMissing.title'),'forgot-start':t('account.sheet.forgot.title'),'forgot-finish':t('account.sheet.forgotFinish.title'),'sign-out':t('account.sheet.signOut.title'),'change-password':t('account.changePassword.title'),'delete':t('account.sheet.delete.title'),
 'second-step':t('account.sheet.second.title'),'two-step-on':t('account.sheet.password.title'),'two-step-add':t('account.sheet.password.title'),'two-step-scan':t('account.sheet.scan.title'),'two-step-off':t('account.sheet.twoStepOff.title'),'recovery-start':t('account.sheet.password.title'),'recovery-words':t('account.sheet.words.title'),'recovery-confirm':t('account.sheet.check.title'),'recovery-remove':t('account.sheet.recoveryRemove.title'),'agent-use-mine':t('account.agentOther.mine.title'),'agent-use-theirs':t('account.agentOther.theirs.title')})[kind];
const detailOf=(kind:SheetKind,email:string)=>({'create':t('account.sheet.create.detail'),'code':email?t('account.sheet.code.detail',{email}):t('account.sheet.code.detailNoEmail'),'sign-in':t('account.sheet.signIn.detail'),'key-missing':t('account.sheet.keyMissing.detail'),'forgot-start':t('account.sheet.forgot.detail'),'forgot-finish':email?t('account.sheet.forgotFinish.detail',{email}):t('account.sheet.forgotFinish.detailNoEmail'),'sign-out':t('account.sheet.signOut.detail'),'change-password':t('account.changePassword.detail'),'delete':t('account.sheet.delete.detail'),
 'second-step':t('account.sheet.second.detail'),'two-step-on':t('account.sheet.twoStepOn.detail'),'two-step-add':t('account.sheet.twoStepAdd.detail'),'two-step-scan':t('account.sheet.scan.detail'),'two-step-off':t('account.sheet.twoStepOff.detail'),'recovery-start':t('account.sheet.recoveryStart.detail'),'recovery-words':t('account.sheet.words.detail'),'recovery-confirm':t('account.sheet.check.detail'),'recovery-remove':t('account.sheet.recoveryRemove.detail'),'agent-use-mine':t('account.agentOther.mine.detail'),'agent-use-theirs':t('account.agentOther.theirs.detail')})[kind];
const submitOf=(kind:SheetKind)=>({'create':t('account.sheet.create.submit'),'code':t('account.sheet.create.submit'),'sign-in':t('account.signIn.title'),'key-missing':t('account.sheet.keyMissing.submit'),'forgot-start':t('account.sheet.forgot.submit'),'forgot-finish':t('account.changePassword.title'),'sign-out':t('account.signOut'),'change-password':t('account.changePassword.title'),'delete':t('account.delete.title'),
 'second-step':t('account.sheet.second.submit'),'two-step-on':t('account.sheet.second.submit'),'two-step-add':t('account.sheet.second.submit'),'two-step-scan':t('account.sheet.scan.submit'),'two-step-off':t('account.sheet.twoStepOff.submit'),'recovery-start':t('account.sheet.second.submit'),'recovery-words':t('account.sheet.words.submit'),'recovery-confirm':t('account.sheet.check.submit'),'recovery-remove':t('account.sheet.recoveryRemove.submit'),'agent-use-mine':t('account.agentOther.mine.submit'),'agent-use-theirs':t('account.agentOther.theirs.submit')})[kind];
/** The secret an authenticator app takes by hand, in groups of four (the service gives it in one piece). */
const grouped=(secret:string)=>secret.replace(/\s+/g,'').match(/.{1,4}/g)?.join(' ')??secret;

export function AccountSheet({kind,profileId,email:known='',busy=false,signedIn=false,onClose,onDone,onNext,data,forNew=false,passLeaves=false,passwordless=false,onElsewhere,call=accountAct}:AccountSheetProps){
 const label=useId(),panel=useRef<HTMLDivElement>(null),email=useRef<HTMLInputElement>(null),current=useRef<HTMLInputElement>(null),password=useRef<HTMLInputElement>(null),again=useRef<HTMLInputElement>(null);
 const boxes=useRef<(HTMLInputElement|null)[]>([]),answers=useRef<(HTMLInputElement|null)[]>([]),recovery=useRef<HTMLInputElement>(null),second=useRef<HTMLInputElement>(null);
 const alive=useRef(true);
 const [working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[keyOpen,setKeyOpen]=useState(false),[askSecond,setAskSecond]=useState(false),[losing,setLosing]=useState(false);
 const reset=kind==='forgot-start'||kind==='forgot-finish',adding=useRef(passwordless&&reset).current;   // as it was when the sheet opened: the answer that sets the password must not turn its words
 const withEmail=kind==='create'||kind==='sign-in'||(kind==='forgot-start'&&!adding),withCurrent=kind==='change-password',withCode=CODE_SHEETS.includes(kind);
 const withPassword=kind==='create'||kind==='sign-in'||kind==='key-missing'||kind==='forgot-finish'||kind==='change-password'||((kind==='delete'||PASSWORD_ONLY.includes(kind))&&!passwordless)||kind==='recovery-confirm';
 const asked=kind==='recovery-confirm'?(data?.ask??[]):[];
 const withAgain=kind==='create'||kind==='change-password'||kind==='forgot-finish';
 const clear=()=>{for(const field of [current.current,password.current,again.current,recovery.current,second.current,...boxes.current,...answers.current])if(field)field.value='';};
 const readCode=()=>Array.from({length:CODE_LENGTH},(_,index)=>boxes.current[index]?.value??'').join('');
 useEffect(()=>{
  alive.current=true;
  /* a sheet with no field (Sign out, the twelve words) takes focus itself, so Escape and Tab work in it */
  const frame=requestAnimationFrame(()=>(email.current??current.current??boxes.current[0]??answers.current[0]??password.current??panel.current)?.focus());
  return()=>{alive.current=false;cancelAnimationFrame(frame);clear();};   // the sheet closes: nothing typed stays in the page
 },[]);
 useEffect(()=>{if(losing)panel.current?.querySelector<HTMLElement>('[data-safe]')?.focus();},[losing]);
 // The code was typed in another window of this profile: nothing waits for it here any more. While this sheet's own call runs it stays, and its own answer closes it.
 useEffect(()=>{if(isOverElsewhere(kind,signedIn,working))onClose();},[kind,signedIn,working]);
 const disabled=busy||working;
 const submit=async(event?:FormEvent)=>{
  event?.preventDefault();
  if(disabled)return;
  setError('');setNotice('');
  setWorking(true);
  const address=email.current?.value??known;
  let answer:AccountResult|undefined;
  const spy=async(request:AccountRequest)=>{answer=await call(request);return answer;};
  // The twelve words are only shown on their sheet: "I wrote them down" asks three of them back, and nothing is sent.
  if(kind==='recovery-words'){setWorking(false);const following=afterWords(data,address);if(following)onNext?.(following);return;}
  // Forgotten password on an account with two-step: the sheet then asks for the authenticator code. That answer is not a wrong guess, so what the person typed (the mailed code, the new password, the recovery words) stays and only the authenticator field is emptied: nothing has to be typed twice.
  const clearAfter=()=>{const failure=answer&&answer.ok!==true?answer.error:undefined;if(kind==='forgot-finish'&&failure==='loses_copy')return;   // nothing was changed: what was typed waits behind the warning
   if(kind==='forgot-finish'&&(failure==='second_step'||failure==='wrong_second')){if(second.current)second.current.value='';return;}clear();};
  const outcome=await runSheet(kind,{email:address,password:password.current?.value??'',again:again.current?.value??'',current:current.current?.value??'',code:readCode(),answers:answers.current.map(box=>box?.value??'').join(' '),recovery:recovery.current?.value??'',second:second.current?.value??'',forNew,lose:losing},spy,clearAfter,profileId);
  if(!alive.current)return;
  setWorking(false);
  const next=nextSheet(kind,outcome,address.trim(),answer);
  if(next){onNext?.(next);return;}
  if(answer?.error==='elsewhere'&&answer.elsewhere){onElsewhere?.(address.trim(),answer.elsewhere);return;}
  if(answer?.error==='loses_copy'){setLosing(true);return;}
  setLosing(false);
  if('blocked' in outcome)setError(errorLine(kind,outcome.blocked));
  else if(outcome.ok){onDone?.(kind,answer,adding&&kind==='forgot-finish');onClose();}
  else{
   setError(errorLine(kind,outcome.error));
   // An account with two-step asks for its code on the forgotten-password sheet (the mailed code is kept for a few minutes); wrong recovery words keep the field open.
   if(kind==='forgot-finish'&&(outcome.error==='second_step'||outcome.error==='wrong_second'))setAskSecond(true);
   if(kind==='forgot-finish'&&outcome.error==='wrong_recovery')setKeyOpen(true);
   if(withCode&&kind!=='forgot-finish')boxes.current[0]?.focus();else if(withCode&&outcome.error==='wrong_code')boxes.current[0]?.focus();
  }
 };
 const resend=async()=>{
  if(disabled)return;
  setError('');setNotice('');
  setWorking(true);
  const outcome=await runResend(call,clear,profileId);
  if(!alive.current)return;
  setWorking(false);
  if('ok' in outcome&&outcome.ok)setNotice(t('account.code.resent'));
  else if('error' in outcome)setError(errorLine(kind,outcome.error));
  boxes.current[0]?.focus();
 };
 const copySecret=()=>{try{void navigator.clipboard?.writeText((data?.secret??'').replace(/\s+/g,'')).then(()=>setNotice(t('account.twoStep.copied')),()=>{});}catch{/* no clipboard here */}};
 const again2=()=>{if(!disabled&&data)onNext?.({kind:'recovery-words',email:known,data});};
 const forgot=()=>{if(!disabled)onNext?.({kind:'forgot-start',email:(email.current?.value??known).trim()});};
 const spread=(from:number,typed:string)=>{
  const next=spreadDigits(boxes.current.map(box=>box?.value??''),from,typed);
  next.forEach((digit,index)=>{const box=boxes.current[index];if(box)box.value=digit;});
  boxes.current[Math.min(from+typed.replace(/\D/g,'').length,CODE_LENGTH-1)]?.focus();
 };
 const digitInput=(index:number)=>(event:FormEvent<HTMLInputElement>)=>{
  const field=event.currentTarget,typed=field.value.replace(/\D/g,'');
  if(typed.length<=1){field.value=typed;if(typed&&index<CODE_LENGTH-1)boxes.current[index+1]?.focus();}
  else spread(index,typed);   // several digits at once (autofill from the mail): they fill the boxes from here
 };
 const digitPaste=(index:number)=>(event:ClipboardEvent<HTMLInputElement>)=>{event.preventDefault();spread(index,event.clipboardData.getData('text'));};
 const digitKey=(index:number)=>(event:KeyboardEvent<HTMLInputElement>)=>{
  if(event.key==='Backspace'&&!event.currentTarget.value&&index>0){event.preventDefault();const before=boxes.current[index-1];if(before){before.value='';before.focus();}}
  else if(event.key==='ArrowLeft'&&index>0){event.preventDefault();boxes.current[index-1]?.focus();}
  else if(event.key==='ArrowRight'&&index<CODE_LENGTH-1){event.preventDefault();boxes.current[index+1]?.focus();}
 };
 const keyDown=(event:KeyboardEvent<HTMLDivElement>)=>{
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!disabled)leave();}
  else trapTab(event,panel.current);
 };
 /** Leaving a reset that waits at the warning ends the session its mailed code gave. */
 const leave=()=>{if(kind==='forgot-finish')void call({type:'account.forgot-cancel',profileId});onClose();};
 const danger=kind==='delete',destructive=danger||kind==='two-step-off'||kind==='recovery-remove';
 const text=(key:'forgot'|'key'|'again'|'resend',words:string,act:()=>void)=><button key={key} type="button" className="sx-text" disabled={disabled} onClick={act}>{words}</button>;
 const small=(words:string,id?:string)=><p className="sx-small" id={id} data-row="">{words}</p>,fact=(sign:ReactNode,words:string)=><li className="sx-facts__one">{sign}<span className="sx-facts__words">{words}</span></li>;
 const code=<div className="sx-code" role="group" aria-labelledby={label+'-detail'} data-bad={!!error||undefined} data-row="">
  {Array.from({length:CODE_LENGTH},(_,index)=><input key={index} className="sx-code__digit" ref={box=>{boxes.current[index]=box;}} type="text" inputMode="numeric" pattern="[0-9]*" disabled={disabled}
   autoComplete={index===0?'one-time-code':'off'} aria-label={t('account.code.digit',{number:index+1})} onInput={digitInput(index)} onPaste={digitPaste(index)} onKeyDown={digitKey(index)} onFocus={event=>event.currentTarget.select()}/>)}
 </div>;
 const said=kind==='sign-out'&&passLeaves?t('account.sheet.signOut.pass'):adding&&kind==='forgot-start'?t('account.password.addDetail',{email:known}):kind==='agent-use-mine'&&passwordless?t('account.agentOther.mine.detailPlain'):detailOf(kind,known);
 const title=!adding?titleOf(kind):t(kind==='forgot-start'?'account.password.addTitle':'account.password.chooseTitle'),press=adding&&kind==='forgot-finish'?t('account.password.addTitle'):submitOf(kind);
 return <Question id={label} step={losing?kind+'-loses':kind} title={losing?t('account.lose.title'):title} art={kind==='create'?<TwoWindows profileId={profileId} dark={nowDark()}/>:undefined} busy={disabled} panel={panel} onKeyDown={keyDown} marks={{'data-account-sheet':kind}}>
  {kind==='sign-out'?<ul className="sx-facts" id={label+'-detail'} data-row="">{fact(passLeaves?<Seal kind="insider" size={24}/>:null,said)}</ul>
   :<p className="sx-lead" id={label+'-detail'} data-row="">{losing?t('account.lose.home'):said}</p>}
  {/* Deleting ends a paid plan at once. Always said: no answer this sheet has tells "no paid plan" from "not heard yet" (main's plan answer says 'free' for both). */}
  {(losing||danger)&&<ul className="sx-facts" data-row="">{losing?fact(null,t('account.lose.what')):<>{fact(null,t('account.sheet.delete.plan'))}{fact(null,t('account.sheet.delete.stays'))}</>}</ul>}
  {kind==='recovery-words'&&<>
   <ol className="sx-words" aria-label={t('account.sheet.words.title')} data-row="">
    {(data?.words??[]).map((word,index)=><li key={index} className="sx-words__one"><span className="sx-words__n" aria-hidden="true">{index+1}</span> <bdi dir="ltr">{word}</bdi></li>)}
   </ol>
   {small(t('account.sheet.words.warn'))}
  </>}
  {kind==='two-step-scan'&&<div className="sx-scan" data-row="">
   {data?.qr&&<img className="sx-scan__qr" src={data.qr} alt={t('account.twoStep.qrAlt')} width={160} height={160} />}
   <div className="sx-scan__words">{t('account.twoStep.secretLabel')}
    <p className="sx-scan__secret" dir="ltr">{grouped(data?.secret??'')}</p>
    <button type="button" className="au-tb" disabled={disabled} onClick={copySecret}><Copy size={16}/><span className="au-tb__word">{t('account.twoStep.copy')}</span></button>
   </div>
  </div>}
  <form className="sx-form" onSubmit={event=>void submit(event)} autoComplete="off" noValidate>
   <div hidden={losing}>
   {withEmail&&<Field id={label+'-email'} name={t('account.field.email')} field={email} type="email" start={known} maxLength={320} disabled={disabled}/>}
   {withCode&&code}
   {kind==='code'&&small(t('account.code.noCode'))}
   {(kind==='second-step'||kind==='two-step-scan')&&small(t('account.twoStep.changes'))}
   {kind==='two-step-scan'&&small(t('account.twoStep.endsOthers'))}
   {kind==='recovery-confirm'&&asked.map((position,index)=><Field key={position} id={`${label}-word-${index}`} name={t('account.recovery.word',{number:position})} field={box=>{answers.current[index]=box;}} maxLength={40} disabled={disabled} ltr/>)}
   {withCurrent&&<Field id={label+'-current'} name={t('account.field.current')} field={current} type="password" maxLength={4096} disabled={disabled}/>}
   {withPassword&&<Field id={label+'-password'} name={kind==='change-password'||kind==='forgot-finish'?t('account.field.newPassword'):t('account.field.password')} field={password} type="password" maxLength={4096} disabled={disabled} hint={withAgain?t('account.hint.length'):undefined}/>}
   {withAgain&&<Field id={label+'-again'} name={t('account.field.again')} field={again} type="password" maxLength={4096} disabled={disabled}/>}
   {(kind==='create'||(adding&&kind==='forgot-finish'))&&small(t('account.hint.forget'))}
   {kind==='forgot-finish'&&<>
    {keyOpen?<Field id={label+'-recovery'} name={t('account.field.recovery')} field={recovery} maxLength={600} disabled={disabled} hint={t('account.forgot.keyDetail')} ltr/>:null}
    {askSecond&&<Field id={label+'-second'} name={t('account.field.second')} field={second} maxLength={8} disabled={disabled} digits ltr/>}
   </>}
   </div>
   {notice&&<p role="status" className="sx-small">{notice}</p>}
   {error&&<p role="alert" className="sx-bad">{error}</p>}
   <div className="au-keys" data-row="">{losing?<>
    <Key type="submit" kind="delete" disabled={disabled}>{t('account.lose.anyway')}</Key>
    <Key kind="main" data-safe="" disabled={disabled} onClick={leave}>{t('account.lose.notNow')}</Key>
   </>:<>
    <Key disabled={disabled} onClick={leave}>{t('main.cancel')}</Key>
    <Key type="submit" kind={destructive?'delete':'main'} disabled={busy&&!working} busy={working}>{press}</Key>
   </>}</div>
   {!losing&&<div className="sx-others">
    {kind==='code'&&text('resend',t('account.code.resend'),()=>void resend())}
    {(kind==='sign-in'||kind==='change-password')&&text('forgot',t('account.signIn.forgot'),forgot)}
    {kind==='forgot-finish'&&!adding&&text('key',t(keyOpen?'account.forgot.noKey':'account.forgot.haveKey'),()=>{if(keyOpen&&recovery.current)recovery.current.value='';setKeyOpen(open=>!open);})}
    {kind==='recovery-confirm'&&text('again',t('account.recovery.showAgain'),again2)}
   </div>}
  </form>
 </Question>;
}
