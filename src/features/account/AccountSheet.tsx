import {useEffect,useId,useRef,useState} from 'react';
import type {ClipboardEvent,FormEvent,KeyboardEvent} from 'react';
import {t} from '../../i18n';
import {accountAct,type AccountRequest,type AccountResult} from '../../runtime/account';
import {afterWords,CODE_LENGTH,CODE_SHEETS,errorLine,nextSheet,PASSWORD_ONLY,runResend,runSheet,spreadDigits,type NextSheet,type SheetData,type SheetKind} from './accountFlow';
import '../../styles/neutral-primary.css';
import '../website-auth.css';
import './account-sheet.css';

/* The Account sheets: create, the mailed code, sign in, "no synced copy yet", forgotten password (address, then code and new password; round 4 adds the optional recovery key and, for an account with two-step, its code), sign out, change password, delete,
   and the security sheets of round 4: the authenticator code at sign-in, the password asked again (screen 7c), the scan with its six boxes (7a), the twelve recovery words shown once (8a) and three of them asked back (8b). The card is the app's own
   sign-in sheet (website-auth.css: its backdrop, card, fields and buttons); no new kind of control (the six code boxes are the same field, narrow). The password and code fields are UNCONTROLLED: what is
   typed lives only in the field. It is read once, when the button is pressed, handed to the one call, and the fields are emptied when the call returns and again when the sheet closes. No React state,
   store, log or URL ever holds it; the only state is "is a call running", the one line to show, and plain true/false. The email address is not secret: the next sheet is handed it. */

export interface AccountSheetProps{
 kind:SheetKind;
 /** The profile this sheet was opened for: every call carries it, and main refuses it when the window has moved on to another profile. */profileId:string;
 /** The address the sheet is about: shown on the code sheets, and put in the email field when there is one. */email?:string;
 /** From the account view: every button is disabled while main is busy. */busy?:boolean;
 onClose:()=>void;
 /** The call went through (the sheet is closing), with main's answer. */onDone?:(kind:SheetKind,result?:AccountResult)=>void;
 /** Another sheet takes this one's place (the code after a create, the forgotten-password steps, "no synced copy yet"). */onNext?:(next:NextSheet)=>void;
 /** What the previous sheet hands this one (round 4): the secret and QR picture of a scan, the recovery words and the asked positions. Never a password or a code. */data?:SheetData;
 /** The one place a request leaves this sheet: tests replace it. */call?:(request:AccountRequest)=>Promise<AccountResult>;
}

const titleOf=(kind:SheetKind)=>({'create':t('account.create.title'),'code':t('account.sheet.code.title'),'sign-in':t('account.signIn.title'),'key-missing':t('account.sheet.keyMissing.title'),'forgot-start':t('account.sheet.forgot.title'),'forgot-finish':t('account.sheet.forgotFinish.title'),'sign-out':t('account.sheet.signOut.title'),'change-password':t('account.changePassword.title'),'delete':t('account.sheet.delete.title'),
 'second-step':t('account.sheet.second.title'),'two-step-on':t('account.sheet.password.title'),'two-step-add':t('account.sheet.password.title'),'two-step-scan':t('account.sheet.scan.title'),'two-step-off':t('account.sheet.twoStepOff.title'),'recovery-start':t('account.sheet.password.title'),'recovery-words':t('account.sheet.words.title'),'recovery-confirm':t('account.sheet.check.title'),'recovery-remove':t('account.sheet.recoveryRemove.title')})[kind];
const detailOf=(kind:SheetKind,email:string)=>({'create':t('account.sheet.create.detail'),'code':email?t('account.sheet.code.detail',{email}):t('account.sheet.code.detailNoEmail'),'sign-in':t('account.sheet.signIn.detail'),'key-missing':t('account.sheet.keyMissing.detail'),'forgot-start':t('account.sheet.forgot.detail'),'forgot-finish':email?t('account.sheet.forgotFinish.detail',{email}):t('account.sheet.forgotFinish.detailNoEmail'),'sign-out':t('account.sheet.signOut.detail'),'change-password':t('account.changePassword.detail'),'delete':t('account.sheet.delete.detail'),
 'second-step':t('account.sheet.second.detail'),'two-step-on':t('account.sheet.twoStepOn.detail'),'two-step-add':t('account.sheet.twoStepAdd.detail'),'two-step-scan':t('account.sheet.scan.detail'),'two-step-off':t('account.sheet.twoStepOff.detail'),'recovery-start':t('account.sheet.recoveryStart.detail'),'recovery-words':t('account.sheet.words.detail'),'recovery-confirm':t('account.sheet.check.detail'),'recovery-remove':t('account.sheet.recoveryRemove.detail')})[kind];
const submitOf=(kind:SheetKind)=>({'create':t('account.sheet.create.submit'),'code':t('account.sheet.create.submit'),'sign-in':t('account.signIn.title'),'key-missing':t('account.sheet.keyMissing.submit'),'forgot-start':t('account.sheet.forgot.submit'),'forgot-finish':t('account.changePassword.title'),'sign-out':t('account.signOut'),'change-password':t('account.changePassword.title'),'delete':t('account.delete.title'),
 'second-step':t('account.sheet.second.submit'),'two-step-on':t('account.sheet.second.submit'),'two-step-add':t('account.sheet.second.submit'),'two-step-scan':t('account.sheet.scan.submit'),'two-step-off':t('account.sheet.twoStepOff.submit'),'recovery-start':t('account.sheet.second.submit'),'recovery-words':t('account.sheet.words.submit'),'recovery-confirm':t('account.sheet.check.submit'),'recovery-remove':t('account.sheet.recoveryRemove.submit')})[kind];
/** The secret an authenticator app takes by hand, in groups of four (the service gives it in one piece). */
const grouped=(secret:string)=>secret.replace(/\s+/g,'').match(/.{1,4}/g)?.join(' ')??secret;

export function AccountSheet({kind,profileId,email:known='',busy=false,onClose,onDone,onNext,data,call=accountAct}:AccountSheetProps){
 const label=useId(),panel=useRef<HTMLDivElement>(null),email=useRef<HTMLInputElement>(null),current=useRef<HTMLInputElement>(null),password=useRef<HTMLInputElement>(null),again=useRef<HTMLInputElement>(null);
 const boxes=useRef<(HTMLInputElement|null)[]>([]),answers=useRef<(HTMLInputElement|null)[]>([]),recovery=useRef<HTMLInputElement>(null),second=useRef<HTMLInputElement>(null);
 const alive=useRef(true);
 const [working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[keyOpen,setKeyOpen]=useState(false),[askSecond,setAskSecond]=useState(false);
 const withEmail=kind==='create'||kind==='sign-in'||kind==='forgot-start',withCurrent=kind==='change-password',withCode=CODE_SHEETS.includes(kind);
 const withPassword=kind==='create'||kind==='sign-in'||kind==='key-missing'||kind==='forgot-finish'||kind==='change-password'||kind==='delete'||PASSWORD_ONLY.includes(kind)||kind==='recovery-confirm';
 const asked=kind==='recovery-confirm'?(data?.ask??[]):[];
 const withAgain=kind==='create'||kind==='change-password'||kind==='forgot-finish';
 const clear=()=>{for(const field of [current.current,password.current,again.current,recovery.current,second.current,...boxes.current,...answers.current])if(field)field.value='';};
 const readCode=()=>Array.from({length:CODE_LENGTH},(_,index)=>boxes.current[index]?.value??'').join('');
 useEffect(()=>{
  alive.current=true;
  const frame=requestAnimationFrame(()=>(email.current??current.current??boxes.current[0]??answers.current[0]??password.current)?.focus());
  return()=>{alive.current=false;cancelAnimationFrame(frame);clear();};   // the sheet closes: nothing typed stays in the page
 },[]);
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
  const outcome=await runSheet(kind,{email:address,password:password.current?.value??'',again:again.current?.value??'',current:current.current?.value??'',code:readCode(),answers:answers.current.map(box=>box?.value??'').join(' '),recovery:recovery.current?.value??'',second:second.current?.value??''},spy,clear,profileId);
  if(!alive.current)return;
  setWorking(false);
  const next=nextSheet(kind,outcome,address.trim(),answer);
  if(next){onNext?.(next);return;}
  if('blocked' in outcome)setError(errorLine(kind,outcome.blocked));
  else if(outcome.ok){onDone?.(kind,answer);onClose();}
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
 const forgot=()=>{if(!disabled)onNext?.({kind:'forgot-start',email:(email.current?.value??'').trim()});};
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
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!disabled)onClose();}
  else if(event.key==='Tab'){
   const controls=[...(panel.current?.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled)')??[])],first=controls[0],last=controls.at(-1);
   if(!first){event.preventDefault();panel.current?.focus();}
   else if(event.shiftKey&&(document.activeElement===first||document.activeElement===panel.current)){event.preventDefault();last?.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  }
 };
 const danger=kind==='delete',destructive=danger||kind==='two-step-off'||kind==='recovery-remove';
 return <div className="website-auth-backdrop" data-account-sheet={kind}>
  <div className="website-auth-dialog" role="dialog" aria-modal="true" aria-busy={disabled} aria-labelledby={label+'-title'} aria-describedby={label+'-detail'} tabIndex={-1} ref={panel} onKeyDown={keyDown}>
   <header><h2 id={label+'-title'}>{titleOf(kind)}</h2></header>
   <p id={label+'-detail'}>{detailOf(kind,known)}</p>
   {danger&&<p className="website-auth-warning">{t('account.sheet.delete.stays')}</p>}
   {kind==='recovery-words'&&<>
    <ol className="account-words" aria-label={t('account.sheet.words.title')}>
     {(data?.words??[]).map((word,index)=><li key={index} className="account-word"><span className="account-word-n" aria-hidden="true">{index+1}</span> <bdi dir="ltr">{word}</bdi></li>)}
    </ol>
    <p className="website-auth-warning">{t('account.sheet.words.warn')}</p>
   </>}
   {kind==='two-step-scan'&&<div className="account-scan">
    {data?.qr&&<img className="account-qr" src={data.qr} alt={t('account.twoStep.qrAlt')} width={160} height={160} />}
    <div className="account-secret">
     <p className="account-hint">{t('account.twoStep.secretLabel')}</p>
     <p className="account-secret-text" dir="ltr">{grouped(data?.secret??'')}</p>
     <button type="button" className="acira-button acira-button-secondary" disabled={disabled} onClick={copySecret}>{t('account.twoStep.copy')}</button>
    </div>
   </div>}
   <form onSubmit={event=>void submit(event)} autoComplete="off" noValidate>
    {withEmail&&<>
     <label htmlFor={label+'-email'}>{t('account.field.email')}</label>
     <input className="ab-input" id={label+'-email'} type="email" ref={email} disabled={disabled} maxLength={320} autoComplete="off" autoCapitalize="none" spellCheck={false} defaultValue={known}/>
    </>}
    {withCode&&<div className="account-code" role="group" aria-labelledby={label+'-detail'}>
     {Array.from({length:CODE_LENGTH},(_,index)=><input key={index} className="ab-input account-digit" ref={box=>{boxes.current[index]=box;}} type="text" inputMode="numeric" pattern="[0-9]*" disabled={disabled}
      autoComplete={index===0?'one-time-code':'off'} aria-label={t('account.code.digit',{number:index+1})} onInput={digitInput(index)} onPaste={digitPaste(index)} onKeyDown={digitKey(index)} onFocus={event=>event.currentTarget.select()}/>)}
    </div>}
    {kind==='code'&&<p className="account-hint">{t('account.code.noCode')}</p>}
    {(kind==='second-step'||kind==='two-step-scan')&&<p className="account-hint">{t('account.twoStep.changes')}</p>}
    {kind==='two-step-scan'&&<p className="account-hint">{t('account.twoStep.endsOthers')}</p>}
    {kind==='recovery-confirm'&&asked.map((position,index)=><div key={position} className="account-ask">
     <label htmlFor={`${label}-word-${index}`}>{t('account.recovery.word',{number:position})}</label>
     <input className="ab-input" id={`${label}-word-${index}`} ref={box=>{answers.current[index]=box;}} type="text" disabled={disabled} maxLength={40} autoComplete="off" autoCapitalize="none" spellCheck={false} dir="ltr"/>
    </div>)}
    {withCurrent&&<>
     <label htmlFor={label+'-current'}>{t('account.field.current')}</label>
     <input className="ab-input" id={label+'-current'} type="password" ref={current} disabled={disabled} maxLength={4096} autoComplete="off"/>
    </>}
    {withPassword&&<>
     <label htmlFor={label+'-password'}>{kind==='change-password'||kind==='forgot-finish'?t('account.field.newPassword'):t('account.field.password')}</label>
     <input className="ab-input" id={label+'-password'} type="password" ref={password} disabled={disabled} maxLength={4096} autoComplete="off" aria-describedby={withAgain?label+'-hint':undefined}/>
     {withAgain&&<p className="account-hint" id={label+'-hint'}>{t('account.hint.length')}</p>}
    </>}
    {withAgain&&<>
     <label htmlFor={label+'-again'}>{t('account.field.again')}</label>
     <input className="ab-input" id={label+'-again'} type="password" ref={again} disabled={disabled} maxLength={4096} autoComplete="off"/>
    </>}
    {kind==='create'&&<p className="account-hint account-forget">{t('account.hint.forget')}</p>}
    {kind==='forgot-finish'&&<>
     {keyOpen
      ?<>
       <label htmlFor={label+'-recovery'}>{t('account.field.recovery')}</label>
       <input className="ab-input" id={label+'-recovery'} ref={recovery} type="text" disabled={disabled} maxLength={600} autoComplete="off" autoCapitalize="none" spellCheck={false} dir="ltr" aria-describedby={label+'-keyhint'}/>
       <p className="account-hint" id={label+'-keyhint'}>{t('account.forgot.keyDetail')}</p>
      </>
      :null}
     {askSecond&&<>
      <label htmlFor={label+'-second'}>{t('account.field.second')}</label>
      <input className="ab-input" id={label+'-second'} ref={second} type="text" inputMode="numeric" pattern="[0-9]*" disabled={disabled} maxLength={8} autoComplete="off" dir="ltr"/>
     </>}
    </>}
    {notice&&<p role="status" className="account-hint">{notice}</p>}
    {error&&<p role="alert" className="website-auth-warning">{error}</p>}
    <footer>
     {kind==='sign-in'&&<button type="button" className="acira-button acira-button-quiet acira-button-prominent account-forgot" disabled={disabled} onClick={forgot}>{t('account.signIn.forgot')}</button>}
     {kind==='forgot-finish'&&<button type="button" className="acira-button acira-button-quiet acira-button-prominent account-forgot" disabled={disabled} onClick={()=>{if(keyOpen&&recovery.current)recovery.current.value='';setKeyOpen(open=>!open);}}>{keyOpen?t('account.forgot.noKey'):t('account.forgot.haveKey')}</button>}
     {kind==='recovery-confirm'&&<button type="button" className="acira-button acira-button-quiet acira-button-prominent account-forgot" disabled={disabled} onClick={again2}>{t('account.recovery.showAgain')}</button>}
     <button type="button" className="acira-button acira-button-secondary acira-button-prominent" disabled={disabled} onClick={onClose}>{t('main.cancel')}</button>
     {kind==='code'&&<button type="button" className="acira-button acira-button-secondary acira-button-prominent" disabled={disabled} onClick={()=>void resend()}>{t('account.code.resend')}</button>}
     <button type="submit" className={'acira-button acira-button-prominent '+(destructive?'acira-button-secondary acira-button-danger':'acira-button-primary')} disabled={disabled}>{submitOf(kind)}</button>
    </footer>
   </form>
  </div>
 </div>;
}
